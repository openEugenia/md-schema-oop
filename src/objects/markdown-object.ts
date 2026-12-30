/**
 * A typed Markdown document: its properties (frontmatter with inherited and default values,
 * AST, children, references) and the methods of its type.
 */
import type { z } from "zod";
import {
  analyzeContent,
  type ContentAnalysis,
  type HeadingInfo,
  type LinkInfo,
  type ParsedMarkdown,
} from "../markdown/document.ts";
import { basename, humanize } from "../paths.ts";
import { collectRefs, fieldSchemas, type ResolvedSlot, type TypeInfo } from "../schema/define.ts";
import { fieldMeta, type DocType } from "../schema/meta.ts";
import { invoke, type AiProvider, type MethodTrace } from "./methods.ts";

/** How a document is stored: a folder with an `index.md`, a `.md` file, or a folder without index. */
export type DocumentForm = "folder" | "file" | "virtual";

/** What an object needs from its surroundings: identifiers, conventions, method runtime. */
export interface ObjectContext {
  get(id: string): MarkdownObject | undefined;
  readonly identity: string;
  readonly ai?: AiProvider;
  readonly onTrace?: (trace: MethodTrace) => void;
}

export interface MarkdownObjectInit {
  type: TypeInfo;
  form: DocumentForm;
  /** Folder (folder and virtual forms) or file path (file form), relative to the hierarchy root. */
  path: string;
  /** The Markdown file: `<folder>/index.md` or `<file>.md`; absent for a virtual document. */
  filePath?: string;
  document?: ParsedMarkdown;
  context?: ObjectContext;
}

export class MarkdownObject<F = Record<string, unknown>> {
  readonly type: TypeInfo;
  readonly form: DocumentForm;
  readonly path: string;
  readonly filePath?: string;
  /** Folder against which relative links and `file()` fields resolve. */
  readonly dir: string;
  /** Last segment of the path, without `.md`. */
  readonly name: string;
  readonly frontmatter: Readonly<Record<string, unknown>>;
  readonly content: string;
  readonly document?: ParsedMarkdown;
  parent?: MarkdownObject;
  /** Position of the parent this object occupies (absent: unexpected child, or the root). */
  slot?: ResolvedSlot;
  readonly children: MarkdownObject[] = [];
  /** Files of the document that are not documents themselves (images, PDF…). */
  readonly attachments: string[] = [];
  context?: ObjectContext;
  private analysisCache?: ContentAnalysis;

  constructor(init: MarkdownObjectInit) {
    this.type = init.type;
    this.form = init.form;
    this.path = init.path;
    if (init.filePath !== undefined) this.filePath = init.filePath;
    this.dir = init.form === "file" ? init.path.split("/").slice(0, -1).join("/") : init.path;
    this.name = basename(init.path).replace(/\.md$/i, "");
    this.frontmatter = init.document?.frontmatter ?? {};
    this.content = init.document?.content ?? "";
    if (init.document) this.document = init.document;
    if (init.context) this.context = init.context;
  }

  /** Identifier (identity key of the schema, `id` by default). */
  get id(): string | undefined {
    const value = this.frontmatter[this.context?.identity ?? "id"];
    return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
  }

  get title(): string {
    const title = this.get("title") ?? this.get("name");
    return typeof title === "string" && title.trim() ? title.trim() : humanize(this.name || "root");
  }

  get analysis(): ContentAnalysis {
    this.analysisCache ??= analyzeContent(this.content);
    return this.analysisCache;
  }

  get headings(): HeadingInfo[] {
    return this.analysis.headings;
  }

  /** Text before the first section (the statement, abstract or summary of the document). */
  get lead(): string {
    return this.analysis.lead;
  }

  get links(): LinkInfo[] {
    return this.analysis.links;
  }

  /** Body of a section, by heading or by one of the aliases the type declares. */
  section(heading: string): string | undefined {
    const direct = this.analysis.sections.get(heading);
    if (direct !== undefined) return direct;
    for (const [main, spellings] of Object.entries(this.type.aliases)) {
      const names = [main, ...spellings];
      if (!names.includes(heading)) continue;
      for (const name of names) {
        const body = this.analysis.sections.get(name);
        if (body !== undefined) return body;
      }
    }
    return undefined;
  }

  /**
   * Effective value of a field: the declared value, else (for an `inherit()` field) the value of
   * the nearest ancestor whose type declares the field, else the Zod default of the field.
   */
  get<K extends keyof F & string>(field: K): F[K];
  get(field: string): unknown;
  get(field: string): unknown {
    const value = this.frontmatter[field];
    if (value !== undefined && value !== null) return value;
    const schemas = fieldSchemas(this.type, field);
    if (schemas.some((s) => fieldMeta(s)?.inherit)) {
      for (let p = this.parent; p; p = p.parent) {
        if (p.type.fieldNames.has(field)) return p.get(field);
      }
    }
    const fallback = schemas[0]?.safeParse(undefined);
    return fallback?.success ? fallback.data : undefined;
  }

  /** Effective values of the declared fields, plus the other frontmatter keys. */
  get fields(): F {
    const out: Record<string, unknown> = { ...this.frontmatter };
    for (const name of this.type.fieldNames) {
      const value = this.get(name);
      if (value !== undefined) out[name] = value;
    }
    return out as F;
  }

  /** Documents named by a `ref()` field (a list for a list of references). */
  resolve(field: string): MarkdownObject | MarkdownObject[] | undefined {
    const value = this.get(field);
    const lookup = (v: unknown): MarkdownObject | undefined =>
      typeof v === "string" || typeof v === "number" ? this.context?.get(String(v)) : undefined;
    if (Array.isArray(value)) {
      return value.map(lookup).filter((o): o is MarkdownObject => o !== undefined);
    }
    return lookup(value);
  }

  /** Same as `resolve`, always as a list. */
  resolveAll(field: string): MarkdownObject[] {
    const r = this.resolve(field);
    return r === undefined ? [] : Array.isArray(r) ? r : [r];
  }

  /** Every reference of the frontmatter (all `ref()` fields, nested ones included). */
  references(): { path: string; id: string; target?: MarkdownObject }[] {
    const seen = new Set<string>();
    const out: { path: string; id: string; target?: MarkdownObject }[] = [];
    for (const t of this.type.ancestry) {
      for (const r of collectRefs(t.schema, this.frontmatter)) {
        if (seen.has(r.path)) continue;
        seen.add(r.path);
        const target = this.context?.get(r.id);
        out.push(target ? { ...r, target } : r);
      }
    }
    return out;
  }

  /** True if the type is `type` or inherits from it (`extends` or `implements`). */
  is(type: DocType | TypeInfo | string): boolean {
    return this.type.ancestry.some((t) =>
      typeof type === "string"
        ? t.name === type
        : "schema" in type && "ancestry" in type
          ? t === type
          : t.schema === type,
    );
  }

  /** The same object, typed with the fields of `type` (throws if it is not one). */
  as<T extends DocType>(type: T): MarkdownObject<z.infer<T>> {
    if (!this.is(type))
      throw new Error(`"${this.filePath ?? this.path}" is a "${this.type.name}".`);
    return this as unknown as MarkdownObject<z.infer<T>>;
  }

  /** Ancestors from the root down to the parent. */
  ancestors(): MarkdownObject[] {
    const out: MarkdownObject[] = [];
    for (let p = this.parent; p; p = p.parent) out.unshift(p);
    return out;
  }

  /** Descendants, depth first (pre-order). */
  descendants(): MarkdownObject[] {
    return this.children.flatMap((c) => [c, ...c.descendants()]);
  }

  /** Children (or descendants with `deep`) of a type. */
  childrenOf(type: DocType | string, deep = false): MarkdownObject[] {
    return (deep ? this.descendants() : this.children).filter((c) => c.is(type));
  }

  /** Calls a method of the type (or of one of its ancestors). */
  call<R = unknown>(method: string, ...args: unknown[]): R {
    return invoke(this as MarkdownObject, method, args) as R;
  }

  /** Names of the methods of the type. */
  get methods(): string[] {
    return Object.keys(this.type.methods);
  }

  toJSON(): Record<string, unknown> {
    return {
      type: this.type.name,
      path: this.path,
      form: this.form,
      id: this.id,
      title: this.title,
      fields: this.fields,
      children: this.children.map((c) => c.toJSON()),
    };
  }
}

/** Members of `MarkdownObject` that a method cannot shadow. */
export const RESERVED_MEMBERS: ReadonlySet<string> = new Set([
  ...Object.getOwnPropertyNames(MarkdownObject.prototype),
  "type",
  "form",
  "path",
  "filePath",
  "dir",
  "name",
  "frontmatter",
  "content",
  "document",
  "parent",
  "slot",
  "children",
  "attachments",
  "context",
  "analysisCache",
]);

/** Binds the methods of the type as properties of the object (`talk.toBibtex()`). */
export function bindMethods(object: MarkdownObject): void {
  for (const name of Object.keys(object.type.methods)) {
    if (RESERVED_MEMBERS.has(name)) continue;
    Object.defineProperty(object, name, {
      value: (...args: unknown[]) => invoke(object, name, args),
      enumerable: false,
      configurable: true,
    });
  }
}
