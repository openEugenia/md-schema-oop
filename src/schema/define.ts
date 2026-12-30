/**
 * A schema: the set of document types of a hierarchy, resolved. Inheritance (`extends`) and
 * mixins (`implements`) are linked, and the properties merge along the method resolution order
 * (the type, its parent chain, then its interfaces): constraints accumulate, the most specific
 * `children`, layout and methods win.
 */
import { z } from "zod";
import { kebabCase } from "../paths.ts";
import { SchemaError, type Diagnostic, type Layout, type Level } from "../types.ts";
import {
  fieldMeta,
  resolveTypes,
  typeMeta,
  typeName,
  type DocType,
  type MdMeta,
  type Method,
  type MethodKind,
  type RuleDef,
  type TypeRef,
  type TypesRef,
} from "./meta.ts";

export interface ResolvedSlot {
  pattern: string;
  /** Types as declared. */
  types: TypeInfo[];
  /** Concrete types of the schema accepted at this position, in declaration order. */
  candidates: TypeInfo[];
  default?: TypeInfo;
  min?: number;
  max?: number;
  description?: string;
  origin: string;
}

export interface ResolvedLinkRule {
  targets?: TypeInfo[];
  forbidSelf: boolean;
  level: Level;
  message?: string;
  origin: string;
}

export interface ResolvedMethod {
  name: string;
  fn: Method;
  kind: MethodKind;
  arity: number;
  /** Type that defined the method. */
  origin: string;
}

/** A resolved document type. */
export interface TypeInfo {
  schema: DocType;
  meta: MdMeta;
  name: string;
  description?: string;
  isInterface: boolean;
  isAbstract: boolean;
  isConcrete: boolean;
  discriminator: readonly string[];
  parent?: TypeInfo;
  interfaces: TypeInfo[];
  /** Method resolution order: the type, its parent chain, then its interfaces (no duplicates). */
  ancestry: TypeInfo[];
  layout: Layout;
  index: "required" | "optional";
  /** Fields declared by the type or its ancestors. */
  fieldNames: ReadonlySet<string>;
  recommended: { name: string; origin: string }[];
  additional: boolean;
  /** Content contracts, from the most generic to the most specific. */
  content: { schema: z.ZodType; level: Level; origin: string }[];
  aliases: Readonly<Record<string, readonly string[]>>;
  children: ResolvedSlot[];
  links: ResolvedLinkRule[];
  rules: (RuleDef & { origin: string })[];
  methods: Record<string, ResolvedMethod>;
}

export interface SchemaOptions {
  name: string;
  version?: string;
  description?: string;
  /** Type of the root folder of a hierarchy. */
  root?: DocType;
  /**
   * Other types of the schema. Types reachable from the root (parents, interfaces, children,
   * link and reference targets) are included anyway; list here the concrete subtypes that a
   * position accepts through their parent (`slot("works/*", [Work])` needs `Book`, `Article`).
   */
  types?: readonly DocType[];
  /** Frontmatter key holding the identifier of a document (default: `id`). */
  identity?: string;
  /** Frontmatter key selecting the type of a document (default: `type`). */
  discriminatorKey?: string;
  /** Reserved names, skipped unless a position names them (default: `_*`, `.*`). */
  ignore?: readonly string[];
  /** Numeric field ordering the children of each position (then title, then path). */
  orderBy?: string;
  /** Severity of broken internal links (default: warning). */
  brokenLinks?: Level | "ignore";
}

const SCHEMA_BRAND = Symbol.for("md-schema-oop.schema");

export class Schema {
  readonly [SCHEMA_BRAND] = true;
  readonly name: string;
  readonly version?: string;
  readonly description?: string;
  readonly root?: TypeInfo;
  readonly types: TypeInfo[];
  readonly identity: string;
  readonly discriminatorKey: string;
  readonly ignore: readonly string[];
  readonly orderBy?: string;
  readonly brokenLinks: Level | "ignore";
  /** Warnings found while resolving the types (errors are thrown). */
  readonly diagnostics: Diagnostic[];
  private readonly infos: Map<DocType, TypeInfo>;

  constructor(options: SchemaOptions, infos: Map<DocType, TypeInfo>, diagnostics: Diagnostic[]) {
    this.name = options.name;
    if (options.version) this.version = options.version;
    if (options.description) this.description = options.description;
    this.infos = infos;
    this.types = [...infos.values()];
    if (options.root) this.root = infos.get(options.root)!;
    this.identity = options.identity ?? "id";
    this.discriminatorKey = options.discriminatorKey ?? "type";
    this.ignore = options.ignore ?? ["_*", ".*"];
    if (options.orderBy) this.orderBy = options.orderBy;
    this.brokenLinks = options.brokenLinks ?? "warning";
    this.diagnostics = diagnostics;
  }

  static is(value: unknown): value is Schema {
    return typeof value === "object" && value !== null && SCHEMA_BRAND in value;
  }

  /** Type of the schema, by Zod schema or by name. Throws if unknown. */
  type(ref: DocType | string): TypeInfo {
    const found =
      typeof ref === "string" ? this.types.find((t) => t.name === ref) : this.infos.get(ref);
    if (!found) {
      const name = typeof ref === "string" ? ref : (typeMeta(ref)?.name ?? "(unnamed)");
      throw new SchemaError(`The type "${name}" is not part of the schema "${this.name}".`);
    }
    return found;
  }

  has(ref: DocType): boolean {
    return this.infos.has(ref);
  }

  /** Concrete types selected by a discriminator value. */
  byDiscriminator(value: string): TypeInfo[] {
    return this.types.filter((t) => t.isConcrete && t.discriminator.includes(value));
  }

  /** Concrete types that are `type` or inherit from it. */
  concreteSubtypes(type: TypeInfo): TypeInfo[] {
    return this.types.filter((t) => t.isConcrete && t.ancestry.includes(type));
  }

  /** Types that directly extend or implement `type`. */
  directSubtypes(type: TypeInfo): TypeInfo[] {
    return this.types.filter((t) => t.parent === type || t.interfaces.includes(type));
  }
}

// ---------------------------------------------------------------------------
// Walking Zod schemas
// ---------------------------------------------------------------------------

type AnyDef = {
  type: string;
  shape?: Record<string, z.ZodType>;
  element?: z.ZodType;
  innerType?: z.ZodType;
  options?: z.ZodType[];
  in?: z.ZodType;
  getter?: () => z.ZodType;
  valueType?: z.ZodType;
  entries?: Record<string, unknown>;
  values?: unknown[];
  defaultValue?: unknown;
  format?: string;
};

function defOf(schema: z.ZodType | DocType): AnyDef {
  return (schema as unknown as { _zod: { def: AnyDef } })._zod.def;
}

const WRAPPERS = new Set([
  "optional",
  "nullable",
  "default",
  "prefault",
  "readonly",
  "catch",
  "nonoptional",
]);

/** Every schema nested in `schema` (wrappers, objects, arrays, unions, records…), with itself. */
export function nestedSchemas(
  schema: z.ZodType,
  out: z.ZodType[] = [],
  seen = new Set<z.ZodType>(),
): z.ZodType[] {
  if (seen.has(schema)) return out;
  seen.add(schema);
  out.push(schema);
  const def = defOf(schema);
  if (WRAPPERS.has(def.type) && def.innerType) nestedSchemas(def.innerType, out, seen);
  if (def.type === "object" && def.shape)
    for (const s of Object.values(def.shape)) nestedSchemas(s, out, seen);
  if (def.type === "array" && def.element) nestedSchemas(def.element, out, seen);
  if (def.type === "union" && def.options) for (const s of def.options) nestedSchemas(s, out, seen);
  if (def.type === "record" && def.valueType) nestedSchemas(def.valueType, out, seen);
  if (def.type === "pipe" && def.in) nestedSchemas(def.in, out, seen);
  if (def.type === "lazy" && def.getter) nestedSchemas(def.getter(), out, seen);
  return out;
}

/** Identifiers referenced by `value` through the `ref()` fields of `schema`. */
export function collectRefs(
  schema: z.ZodType | DocType,
  value: unknown,
  out: { path: string; id: string }[] = [],
  path = "",
): { path: string; id: string }[] {
  if (value === undefined || value === null) return out;
  const def = defOf(schema as z.ZodType);
  if (fieldMeta(schema as z.ZodType)?.ref !== undefined && typeof value === "string") {
    out.push({ path, id: value });
    return out;
  }
  if (WRAPPERS.has(def.type) && def.innerType) return collectRefs(def.innerType, value, out, path);
  if (def.type === "object" && def.shape && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, s] of Object.entries(def.shape)) {
      collectRefs(s, (value as Record<string, unknown>)[key], out, path ? `${path}.${key}` : key);
    }
  } else if (def.type === "array" && def.element && Array.isArray(value)) {
    value.forEach((item, i) => collectRefs(def.element!, item, out, `${path}[${i}]`));
  } else if (def.type === "union" && def.options) {
    const option = def.options.find((o) => o.safeParse(value).success);
    if (option) collectRefs(option, value, out, path);
  } else if (def.type === "record" && def.valueType && typeof value === "object") {
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      collectRefs(def.valueType, v, out, path ? `${path}.${key}` : key);
    }
  } else if (def.type === "pipe" && def.in) collectRefs(def.in, value, out, path);
  else if (def.type === "lazy" && def.getter) collectRefs(def.getter(), value, out, path);
  return out;
}

/** Short description of a field contract, for tools: `string`, `date?`, `ref<people:Author>[]`… */
export function describeField(schema: z.ZodType): string {
  const def = defOf(schema);
  const meta = fieldMeta(schema);
  if (meta?.ref !== undefined) {
    const names = resolveTypes(meta.ref).map(typeName);
    return names.length ? `ref<${names.join("|")}>` : "ref";
  }
  if (meta?.file) return "file";
  switch (def.type) {
    case "optional":
      return `${describeField(def.innerType!)}?`;
    case "default":
    case "prefault":
      return `${describeField(def.innerType!)} = ${JSON.stringify(def.defaultValue)}`;
    case "nullable":
    case "readonly":
    case "catch":
    case "nonoptional":
      return describeField(def.innerType!);
    case "array":
      return `${describeField(def.element!)}[]`;
    case "enum":
      return Object.keys(def.entries ?? {}).join(" | ");
    case "literal":
      return (def.values ?? []).map((v) => JSON.stringify(v)).join(" | ");
    case "union":
      return (def.options ?? []).map(describeField).join(" | ");
    case "object":
      return (
        "{ " +
        Object.entries(def.shape ?? {})
          .map(([k, s]) => `${k}: ${describeField(s)}`)
          .join(", ") +
        " }"
      );
    case "record":
      return `record<${describeField(def.valueType!)}>`;
    case "pipe":
      return describeField(def.in!);
    case "string":
      return def.format && def.format !== "regex" ? def.format : "string";
    default:
      return def.type;
  }
}

/** Field schemas of a type and its ancestors, the most specific first. */
export function fieldSchemas(type: TypeInfo, field: string): z.ZodType[] {
  return type.ancestry
    .map((t) => (t.schema.shape as Record<string, z.ZodType | undefined>)[field])
    .filter((s): s is z.ZodType => s !== undefined);
}

// ---------------------------------------------------------------------------
// defineSchema
// ---------------------------------------------------------------------------

/** Resolves the types of a hierarchy. Throws a `SchemaError` when the types are inconsistent. */
export function defineSchema(options: SchemaOptions): Schema {
  const diagnostics: Diagnostic[] = [];
  const error = (code: string, message: string, type?: string): void => {
    diagnostics.push({ level: "error", code, message, ...(type ? { type } : {}) });
  };

  // 1. Every reachable type.
  const order: DocType[] = [];
  const seen = new Set<DocType>();
  const pending: DocType[] = [...(options.root ? [options.root] : []), ...(options.types ?? [])];
  const enqueue = (ref: TypesRef | undefined): void => {
    for (const t of resolveTypes(ref)) if (typeof t !== "string" && !seen.has(t)) pending.push(t);
  };
  while (pending.length > 0) {
    const schema = pending.shift()!;
    if (seen.has(schema)) continue;
    seen.add(schema);
    const meta = typeMeta(schema);
    if (!meta?.name) {
      error(
        "MISSING_META",
        `A type of the schema "${options.name}" has no .meta({ md: { name } }) (fields: ${Object.keys(schema.shape ?? {}).join(", ") || "none"}).`,
      );
      continue;
    }
    order.push(schema);
    if (meta.extends) enqueue(meta.extends);
    enqueue(meta.implements as readonly DocType[] | undefined);
    for (const s of meta.children ?? []) {
      enqueue(s.types);
      enqueue(s.default);
    }
    for (const l of meta.links ?? []) enqueue(l.targets);
    for (const field of Object.values(schema.shape as Record<string, z.ZodType>)) {
      for (const nested of nestedSchemas(field)) enqueue(fieldMeta(nested)?.ref);
    }
  }

  // 2. Type shells.
  const infos = new Map<DocType, TypeInfo>();
  const names = new Map<string, DocType>();
  for (const schema of order) {
    const meta = typeMeta(schema)!;
    if (names.has(meta.name)) {
      error("DUPLICATE_TYPE_NAME", `Two different types are named "${meta.name}".`, meta.name);
    }
    names.set(meta.name, schema);
    const discriminator =
      meta.discriminator === undefined
        ? [kebabCase(meta.name.slice(meta.name.lastIndexOf(":") + 1))]
        : typeof meta.discriminator === "string"
          ? [meta.discriminator]
          : [...meta.discriminator];
    const info: TypeInfo = {
      schema,
      meta,
      name: meta.name,
      isInterface: meta.interface === true,
      isAbstract: meta.abstract === true,
      isConcrete: meta.interface !== true && meta.abstract !== true,
      discriminator,
      interfaces: [],
      ancestry: [],
      layout: "any",
      index: "required",
      fieldNames: new Set(),
      recommended: [],
      additional: true,
      content: [],
      aliases: {},
      children: [],
      links: [],
      rules: [],
      methods: {},
    };
    if (meta.description) info.description = meta.description;
    infos.set(schema, info);
  }
  const info = (ref: TypeRef): TypeInfo | undefined => {
    if (typeof ref !== "string") return infos.get(ref);
    const found = names.get(ref);
    if (!found)
      error(
        "UNKNOWN_TYPE_NAME",
        `No type of the schema is named "${ref}": add it to the "types" of the schema.`,
      );
    return found ? infos.get(found) : undefined;
  };

  // 3. Lineage.
  for (const t of infos.values()) {
    const { meta } = t;
    if (meta.extends) {
      const parent = info(meta.extends);
      if (parent?.isInterface && !t.isInterface) {
        error(
          "EXTENDS_INTERFACE",
          `"${t.name}" extends the interface "${parent.name}": use "implements".`,
          t.name,
        );
      } else if (parent && !parent.isInterface && t.isInterface) {
        error(
          "INTERFACE_EXTENDS_TYPE",
          `The interface "${t.name}" can only extend an interface.`,
          t.name,
        );
      } else if (parent) t.parent = parent;
    }
    for (const ref of meta.implements ?? []) {
      const iface = info(ref);
      if (!iface) continue;
      if (!iface.isInterface) {
        error(
          "IMPLEMENTS_NON_INTERFACE",
          `"${t.name}" implements "${iface.name}", which is not an interface: use "extends".`,
          t.name,
        );
      } else t.interfaces.push(iface);
    }
  }
  const mro = (t: TypeInfo, stack: TypeInfo[] = []): TypeInfo[] => {
    if (t.ancestry.length > 0) return t.ancestry;
    if (stack.includes(t)) {
      error("INHERITANCE_CYCLE", `The inheritance of "${t.name}" is cyclic.`, t.name);
      return [t];
    }
    const chain = [
      t,
      ...(t.parent ? mro(t.parent, [...stack, t]) : []),
      ...t.interfaces.flatMap((i) => mro(i, [...stack, t])),
    ];
    t.ancestry = [...new Set(chain)];
    return t.ancestry;
  };
  for (const t of infos.values()) mro(t);

  // 4. Merge, from the most generic to the most specific.
  for (const t of infos.values()) {
    const fields = new Set<string>();
    const aliases: Record<string, string[]> = {};
    for (const a of [...t.ancestry].reverse()) {
      const m = a.meta;
      for (const key of Object.keys(a.schema.shape ?? {})) fields.add(key);
      if (m.layout) t.layout = m.layout;
      if (m.index) t.index = m.index;
      if (m.additional !== undefined) t.additional = m.additional;
      for (const name of m.recommended ?? []) {
        if (!t.recommended.some((r) => r.name === name))
          t.recommended.push({ name, origin: a.name });
      }
      if (m.content)
        t.content.push({ schema: m.content, level: m.contentLevel ?? "error", origin: a.name });
      for (const [heading, spellings] of Object.entries(m.aliases ?? {})) {
        aliases[heading] = [...new Set([...(aliases[heading] ?? []), ...spellings])];
      }
      if (m.children) {
        t.children = m.children.map((s) => {
          const slotTypes = resolveTypes(s.types)
            .map(info)
            .filter((x): x is TypeInfo => x !== undefined);
          const resolved: ResolvedSlot = {
            pattern: s.pattern.replace(/(\/index)?\.md$/, ""),
            types: slotTypes,
            candidates: [],
            origin: a.name,
          };
          const d = resolveTypes(s.default)[0];
          const dInfo = d === undefined ? undefined : info(d);
          if (dInfo) resolved.default = dInfo;
          if (s.min !== undefined) resolved.min = s.min;
          if (s.max !== undefined) resolved.max = s.max;
          if (s.description) resolved.description = s.description;
          return resolved;
        });
      }
      for (const l of m.links ?? []) {
        const rule: ResolvedLinkRule = {
          forbidSelf: l.forbidSelf ?? false,
          level: l.level ?? "error",
          origin: a.name,
        };
        if (l.targets !== undefined)
          rule.targets = resolveTypes(l.targets)
            .map(info)
            .filter((x): x is TypeInfo => x !== undefined);
        if (l.message) rule.message = l.message;
        t.links.push(rule);
      }
      t.rules.push(...(m.rules ?? []).map((r) => ({ ...r, origin: a.name })));
      for (const [name, fn] of Object.entries(m.methods ?? {})) {
        t.methods[name] = {
          name,
          fn,
          kind: fn.kind ?? "native",
          arity: fn.arity ?? Math.max(0, fn.length - 1),
          origin: a.name,
        };
      }
    }
    t.fieldNames = fields;
    t.aliases = aliases;
  }

  // 5. Consistency.
  const all = [...infos.values()];
  for (const t of all) {
    for (const s of t.children) {
      s.candidates = [
        ...new Set(
          s.types.flatMap((x) => all.filter((c) => c.isConcrete && c.ancestry.includes(x))),
        ),
      ];
      if (s.types.length > 0 && s.candidates.length === 0) {
        error(
          "SLOT_WITHOUT_CONCRETE_TYPE",
          `The children "${s.pattern}" of "${t.name}" accept no concrete type: add the concrete subtypes of ${s.types.map((x) => x.name).join(", ")} to the "types" of the schema.`,
          t.name,
        );
      }
      if (s.default && !s.candidates.includes(s.default)) {
        error(
          "INVALID_SLOT_DEFAULT",
          `The default type "${s.default.name}" of the children "${s.pattern}" of "${t.name}" is not accepted there.`,
          t.name,
        );
      }
    }
    for (const r of t.meta.rules ?? []) {
      if (!t.fieldNames.has(r.field)) {
        diagnostics.push({
          level: "warning",
          code: "RULE_UNKNOWN_FIELD",
          message: `The rule "${r.rule}" of "${t.name}" reads "${r.field}", which the type does not declare.`,
          type: t.name,
        });
      }
    }
  }
  if (options.root) {
    const root = info(options.root);
    if (root && !root.isConcrete)
      error(
        "ABSTRACT_ROOT",
        `The root type "${root.name}" is abstract or an interface.`,
        root.name,
      );
  }
  if (diagnostics.some((d) => d.level === "error")) {
    throw new SchemaError(
      `The schema "${options.name}" is inconsistent:\n${diagnostics
        .filter((d) => d.level === "error")
        .map((d) => `  - ${d.message}`)
        .join("\n")}`,
      diagnostics,
    );
  }
  return new Schema(options, infos, diagnostics);
}

const standalone = new WeakMap<DocType, Schema>();

/** A schema made of one type and what it reaches (to validate or instantiate a single document). */
export function schemaOf(type: DocType): Schema {
  let schema = standalone.get(type);
  if (!schema) {
    schema = defineSchema({ name: typeMeta(type)?.name ?? "standalone", types: [type] });
    standalone.set(type, schema);
  }
  return schema;
}
