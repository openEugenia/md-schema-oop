/**
 * The vocabulary of a schema. A document type is a Zod object carrying `md` metadata:
 *
 * ```ts
 * const Book = Work.extend({ publisher: z.string() }).meta({
 *   md: { name: "biblio:Book", extends: Work, layout: "file" },
 * });
 * ```
 *
 * Fields are plain Zod, plus a few helpers: `ref()` (a reference to another document), `file()`
 * (a file next to the document), `inherit()` (value inherited from the ancestors) and `level()`.
 */
import { z } from "zod";
import type { MarkdownObject } from "../objects/markdown-object.ts";
import { runAi } from "../objects/methods.ts";
import type { Layout, Level } from "../types.ts";
import { activeContext } from "./context.ts";

/**
 * A document type: a Zod object schema (`z.object({…})`) with `md` metadata. Declared
 * structurally, so that the library never instantiates the deep generic types of Zod.
 */
export interface DocType {
  readonly shape: Readonly<Record<string, unknown>>;
}

/** The same value, seen as a Zod schema. */
export function asZod(type: DocType): z.ZodType {
  return type as unknown as z.ZodType;
}

/**
 * A type, by value or by name. A name (`"Talk"`) refers to a type of the schema: use it for a
 * type defined later, or for the type being defined (TypeScript cannot infer a value that
 * refers to itself).
 */
export type TypeRef = DocType | string;

/** One type, several, or a thunk returning them. */
export type TypesRef = TypeRef | readonly TypeRef[] | (() => TypeRef | readonly TypeRef[]);

export function resolveTypes(ref: TypesRef | undefined): TypeRef[] {
  if (ref === undefined) return [];
  const value = typeof ref === "function" ? ref() : ref;
  return Array.isArray(value) ? [...(value as readonly TypeRef[])] : [value as TypeRef];
}

export function typeName(ref: TypeRef): string {
  return typeof ref === "string" ? ref : (typeMeta(ref)?.name ?? "(unnamed)");
}

// ---------------------------------------------------------------------------
// Children, links, rules
// ---------------------------------------------------------------------------

/** A position where children appear, relative to the folder of the parent. */
export interface SlotDef {
  /**
   * Glob of the child path, without `.md` nor `/index.md` (`*`, `talks/*`, `_index`). `*` matches
   * one segment; reserved names (`_x`, `.x`) only match a segment that does not start with a
   * wildcard.
   */
  pattern: string;
  /** Accepted types (their concrete subtypes in the schema are accepted too). */
  types: TypesRef;
  /** Type of a child without discriminator (default: the first concrete type). */
  default?: TypesRef;
  min?: number;
  max?: number;
  description?: string;
}

export function slot(
  pattern: string,
  types: TypesRef,
  options: Omit<SlotDef, "pattern" | "types"> = {},
): SlotDef {
  return { pattern, types, ...options };
}

/** Constraint on the internal links of a document (images are exempt). */
export interface LinkRuleDef {
  /** Types a link may point to (any document or file when absent). */
  targets?: TypesRef;
  forbidSelf?: boolean;
  level?: Level;
  message?: string;
}

interface RuleOptions {
  level?: Level;
  message?: string;
}

export type RuleDef =
  | ({ rule: "ancestors"; field: string; when: unknown; expect: unknown } & RuleOptions)
  | ({ rule: "acyclic"; field: string } & RuleOptions)
  | ({ rule: "unique"; field: string; scope: "siblings" | "global" } & RuleOptions);

/** When the document declares `field: when`, every ancestor declaring the field must have `expect`. */
export function ancestors(
  field: string,
  options: { when: unknown; expect: unknown } & RuleOptions,
): RuleDef {
  return { rule: "ancestors", field, ...options };
}

/** The graph of the `ref` field, over all the documents of the type, has no cycle. */
export function acyclic(field: string, options: RuleOptions = {}): RuleDef {
  return { rule: "acyclic", field, ...options };
}

/** Values of `field` are unique among the siblings (default) or in the whole hierarchy. */
export function unique(
  field: string,
  options: { scope?: "siblings" | "global" } & RuleOptions = {},
): RuleDef {
  return { rule: "unique", field, ...options, scope: options.scope ?? "siblings" };
}

// ---------------------------------------------------------------------------
// Methods
// ---------------------------------------------------------------------------

export type MethodKind = "native" | "formal" | "ai";

/** A method: a function of the document (`self`) and its arguments. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Method = ((self: MarkdownObject, ...args: any[]) => unknown) & {
  kind?: MethodKind;
  /** Number of arguments after `self` (0: the method can run without input). */
  arity?: number;
};

/** Verdict of a formal check, with the documents (paths) that witness a failure. */
export interface FormalResult {
  ok: boolean;
  message?: string;
  witnesses?: string[][];
}

function mark<F extends Method>(fn: F, kind: MethodKind, arity: number): F {
  return Object.assign(fn, { kind, arity });
}

/** A deterministic check: same documents, same verdict, no side effect. */
export function formal<A extends unknown[]>(
  check: (self: MarkdownObject, ...args: A) => FormalResult | boolean,
): Method {
  return mark(
    (self: MarkdownObject, ...args: unknown[]) => check(self, ...(args as A)),
    "formal",
    Math.max(0, check.length - 1),
  );
}

/** Built-in formal check: no cycle in the `ref` graph of `field`, over the object and its descendants. */
formal.acyclic = (field: string): Method =>
  formal((self) => {
    const scope = [self, ...self.descendants()].filter((o) => o.type.fieldNames.has(field));
    const cycles = findCyclesIn(scope, field);
    const result: FormalResult = { ok: cycles.length === 0 };
    if (cycles.length > 0) {
      result.witnesses = cycles.map((c) => c.map((o) => o.filePath ?? o.path));
      result.message = cycles.map((c) => [...c, c[0]!].map((o) => o.title).join(" → ")).join("; ");
    }
    return result;
  });

/** Cycles of the graph `object → resolve(field)` restricted to `objects` (each reported once). */
export function findCyclesIn(
  objects: readonly MarkdownObject[],
  field: string,
): MarkdownObject[][] {
  const inGraph = new Set(objects);
  const state = new Map<MarkdownObject, "visiting" | "done">();
  const stack: MarkdownObject[] = [];
  const cycles: MarkdownObject[][] = [];
  const visit = (o: MarkdownObject): void => {
    state.set(o, "visiting");
    stack.push(o);
    for (const next of o.resolveAll(field)) {
      if (!inGraph.has(next)) continue;
      const s = state.get(next);
      if (s === "visiting") cycles.push(stack.slice(stack.indexOf(next)));
      else if (s === undefined) visit(next);
    }
    stack.pop();
    state.set(o, "done");
  };
  for (const o of objects) if (!state.has(o)) visit(o);
  return cycles;
}

export interface AiSpec<A extends unknown[], O extends z.ZodType> {
  system?: string | ((self: MarkdownObject) => string);
  prompt: (self: MarkdownObject, ...args: A) => string;
  /** Contract of the answer: the provider receives it as JSON Schema, the answer is parsed with it. */
  output: O;
  /** Token budget passed to the provider. */
  maxTokens?: number;
  /** Latency budget, in milliseconds. */
  timeoutMs?: number;
  /**
   * Deterministic answer when the provider is missing, fails, is too slow or breaks the
   * contract. It receives the same arguments as `prompt`.
   */
  fallback?: (self: MarkdownObject, ...args: never[]) => z.output<O> | Promise<z.output<O>>;
}

/** A method answered by a language model (the injected `AiProvider`), under contract. */
export function ai<A extends unknown[], O extends z.ZodType>(spec: AiSpec<A, O>): Method {
  return mark(
    (self: MarkdownObject, ...args: unknown[]) =>
      runAi(self, spec as unknown as AiSpec<unknown[], z.ZodType>, args),
    "ai",
    Math.max(0, spec.prompt.length - 1),
  );
}

// ---------------------------------------------------------------------------
// Type metadata
// ---------------------------------------------------------------------------

export interface MdMeta {
  /** Label of the type; imported types carry their namespace by convention (`biblio:Book`). */
  name: string;
  description?: string;
  /** Parent type (its fields come with `Parent.extend({…})`; this declares the lineage). */
  extends?: DocType;
  /** Interfaces (mixins) whose fields, rules and methods the type takes. */
  implements?: readonly DocType[];
  abstract?: boolean;
  interface?: boolean;
  /** Values of the discriminator key (`type: …`) selecting the type. Default: kebab-case name. */
  discriminator?: string | readonly string[];
  layout?: Layout;
  /** Folder layout: whether the `index.md` is required (default) or optional. */
  index?: "required" | "optional";
  /** Fields whose absence is a warning. */
  recommended?: readonly string[];
  /** Frontmatter keys not declared by the type or its ancestors are allowed (default: yes). */
  additional?: boolean;
  /**
   * Contract of the body, checked against `{ lead, headings, sections, text }`: the text before
   * the first section, the `##` headings, the `##` sections by heading, the whole body.
   */
  content?: z.ZodType;
  /** Other spellings of a section heading (translations, legacy names). */
  aliases?: Readonly<Record<string, readonly string[]>>;
  /** Severity of the content problems (default: error). */
  contentLevel?: Level;
  /** Positions of the children; absent: inherited; empty: no child. */
  children?: readonly SlotDef[];
  links?: readonly LinkRuleDef[];
  rules?: readonly RuleDef[];
  methods?: Readonly<Record<string, Method>>;
}

/** Metadata of a field schema, set by the helpers below. */
export interface FieldMeta {
  inherit?: boolean;
  level?: Level;
  ref?: TypesRef;
  file?: boolean;
}

/**
 * Typed metadata of a document type: `Talk = Work.extend({…}).meta(md({ name: "Talk", … }))`.
 * (`.meta({ md: {…} })` works too, without type checking of the metadata.)
 */
export function md(meta: MdMeta): { md: MdMeta } {
  return { md: meta };
}

interface StoredMeta {
  md?: MdMeta;
  mdField?: FieldMeta;
  [key: string]: unknown;
}

function stored(schema: unknown): StoredMeta | undefined {
  return z.globalRegistry.get(schema as z.ZodType) as StoredMeta | undefined;
}

export function typeMeta(schema: DocType | z.ZodType): MdMeta | undefined {
  return stored(schema)?.md;
}

export function fieldMeta(schema: z.ZodType): FieldMeta | undefined {
  return stored(schema)?.mdField;
}

function withField<T extends z.ZodType>(schema: T, meta: FieldMeta): T {
  const previous = stored(schema) ?? {};
  return (schema as z.ZodType).meta({
    ...previous,
    mdField: { ...previous.mdField, ...meta },
  }) as T;
}

/**
 * A reference to another document, by its identifier. Checked when the hierarchy is validated:
 * the target exists (`UNKNOWN_REF`) and is one of the accepted types (`INVALID_REF_TYPE`).
 */
export function ref(to?: TypesRef, options: { level?: Level } = {}): z.ZodString {
  const base = z
    .string()
    .min(1)
    .superRefine((value, ctx) => {
      const context = activeContext();
      if (!context) return;
      const level = options.level ?? "error";
      const target = context.lookup(value);
      if (!target) {
        ctx.addIssue({
          code: "custom",
          message: `refers to an unknown document "${value}".`,
          params: { mdCode: "UNKNOWN_REF", level },
        });
        return;
      }
      const accepted = resolveTypes(to);
      if (accepted.length > 0 && !accepted.some((t) => target.is(t))) {
        const names = accepted.map(typeName).join(" or ");
        ctx.addIssue({
          code: "custom",
          message: `refers to "${target.title}", a "${target.type.name}" (expected ${names}).`,
          params: { mdCode: "INVALID_REF_TYPE", level },
        });
      }
    });
  return withField(base, { ref: to ?? [], ...(options.level ? { level: options.level } : {}) });
}

/** A file path relative to the document, which must exist in the hierarchy (`FILE_NOT_FOUND`). */
export function file(options: { level?: Level } = {}): z.ZodString {
  const base = z
    .string()
    .min(1)
    .superRefine((value, ctx) => {
      const context = activeContext();
      if (context && !context.fileExists(value)) {
        ctx.addIssue({
          code: "custom",
          message: `names the file "${value}", which cannot be found.`,
          params: { mdCode: "FILE_NOT_FOUND", level: options.level ?? "error" },
        });
      }
    });
  return withField(base, { file: true, ...(options.level ? { level: options.level } : {}) });
}

/** When absent, the field takes the effective value of the nearest ancestor that declares it. */
export function inherit<T extends z.ZodType>(schema: T): T {
  return withField(schema, { inherit: true });
}

/** Severity of the problems of a field (default: error). */
export function level<T extends z.ZodType>(schema: T, value: Level): T {
  return withField(schema, { level: value });
}
