/**
 * The data model of a schema module (`md-hierarchy/v1`), as parsed from YAML or JSON, and the
 * diagnostics shared by every stage (resolution, validation, method calls).
 */

/** Format identifier written in the `schema` key of a module. */
export const SCHEMA_FORMAT = "md-hierarchy/v1";

export type Level = "error" | "warning";

/** Scalar value kinds of a frontmatter field. */
export type ScalarKind =
  "string" | "number" | "integer" | "boolean" | "date" | "datetime" | "url" | "any";

/**
 * Value kinds of a frontmatter field. `ref` points to another document by its identity key;
 * `file` is a path relative to the document, which must exist in the hierarchy.
 */
export type FieldKind = ScalarKind | "enum" | "list" | "object" | "map" | "ref" | "file";

export const FIELD_KINDS: readonly FieldKind[] = [
  "string",
  "number",
  "integer",
  "boolean",
  "date",
  "datetime",
  "url",
  "any",
  "enum",
  "list",
  "object",
  "map",
  "ref",
  "file",
];

/** Contract of a frontmatter field (or of a method parameter or output). */
export interface FieldSpec {
  type: FieldKind;
  description?: string;
  /** `enum`: allowed values. */
  enum?: readonly (string | number | boolean)[];
  /** `string`: regular expression the value must match. */
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  /** `number`, `integer`: bounds (inclusive). */
  min?: number;
  max?: number;
  /** `list`: contract of each item, cardinality, uniqueness. */
  items?: FieldSpec;
  minItems?: number;
  maxItems?: number;
  unique?: boolean;
  /** `object`: fields, required fields, whether other keys are allowed (default: yes). */
  fields?: Record<string, FieldSpec>;
  required?: readonly string[];
  additional?: boolean;
  /** `map`: contract of each value (keys are free strings). */
  values?: FieldSpec;
  /** `ref`: accepted target types (any type when absent), as written in the schema. */
  to?: readonly string[];
  /** Value used when the document does not declare the field (and nothing is inherited). */
  default?: unknown;
  /** Inherit the effective value of the nearest ancestor whose type declares the field. */
  inherit?: boolean;
  /** Severity of the problems found on this field (default: error). */
  level?: Level;
}

/** Layout of a document: a folder with an `index.md`, a single `.md` file, or either. */
export type Layout = "folder" | "file" | "any";

/** A position where children may appear, relative to the folder of the parent. */
export interface ChildSlot {
  /**
   * Glob of the child path relative to the parent folder, without `.md` nor `/index.md`
   * (`*`, `talks/*`, `_index`). `*` matches one path segment. Names ignored by the module
   * (`_x`, `.x` by default) are only matched by a segment that does not start with a wildcard.
   */
  pattern: string;
  /** Types accepted at this position (their concrete subtypes are accepted too). */
  types: readonly string[];
  /** Type of a child whose frontmatter has no discriminator (default: first concrete type). */
  default?: string;
  minItems?: number;
  maxItems?: number;
  description?: string;
}

/** Constraint on the internal (relative) links of a document. */
export interface LinkRule {
  /** Types a link may point to (any document or file when absent). */
  targetTypes?: readonly string[];
  /** Links from a document to itself are forbidden. */
  forbidSelfLink?: boolean;
  level?: Level;
  message?: string;
}

/** Declarative rules checked on the whole hierarchy (deterministic, "formal"). */
export type RuleDef =
  | {
      /** When the document declares `field: when`, every ancestor declaring the field must have `expect`. */
      rule: "ancestors";
      field: string;
      when: unknown;
      expect: unknown;
      level?: Level;
      message?: string;
    }
  | {
      /** The graph of the `ref` field across all documents of the type has no cycle. */
      rule: "acyclic";
      field: string;
      level?: Level;
      message?: string;
    }
  | {
      /** Values of `field` are unique among the siblings, or in the whole hierarchy. */
      rule: "unique";
      field: string;
      scope?: "siblings" | "global";
      level?: Level;
      message?: string;
    };

export type RuleKind = RuleDef["rule"];

export type MethodKind = "native" | "formal" | "ai";

/** Contract of a method. The schema never carries code: only the declaration. */
export interface MethodDef {
  kind: MethodKind;
  description?: string;
  /** Named parameters, passed in order. */
  params?: Record<string, FieldSpec>;
  /** Contract of the returned value, checked when `validateOutput` is set (always for `ai`). */
  returns?: FieldSpec;
  validateOutput?: boolean;
  /** `formal`: name of the deterministic check to run (`acyclic`, or one registered at runtime). */
  check?: string;
  /** `formal`: field the check reads (e.g. the `ref` field of `acyclic`). */
  field?: string;
  /** `ai`: prompt template (`{{title}}`, `{{fields.x}}`, `{{args.x}}`, `{{lead}}`, `{{content}}`). */
  prompt?: string;
  system?: string;
  /** `ai`: token budget passed to the provider. */
  maxTokens?: number;
  /** `ai`: latency budget in milliseconds. */
  timeoutMs?: number;
  /** Method of the same object called when this one fails or returns an invalid output. */
  fallback?: string;
}

/** Contract of the content (Markdown body, read as an AST). */
export interface ContentSpec {
  /** Text before the first section heading (a leading `#` title is skipped). */
  lead?: { required: boolean; level?: Level; message?: string };
  headings?: {
    /** Section titles that must appear. */
    required: readonly string[];
    /** Other spellings accepted for a required heading (translations, legacy names). */
    aliases: Readonly<Record<string, readonly string[]>>;
    /** Depth of the section headings (default: 2, i.e. `##`). */
    depth: number;
    /** Regular expression every section heading must match. */
    pattern?: string;
    level?: Level;
  };
}

export interface FrontmatterSpec {
  fields: Record<string, FieldSpec>;
  required: readonly string[];
  /** Fields whose absence is reported as a warning. */
  recommended: readonly string[];
  /** Keys not declared in `fields` are allowed (default: yes). */
  additional?: boolean;
}

/** A type (class) or an interface (mixin) of documents, as written in a module. */
export interface TypeDef {
  name: string;
  description?: string;
  /** An interface only contributes properties and methods to the types implementing it. */
  interface: boolean;
  /** An abstract type cannot be the type of a document: only its concrete subtypes can. */
  abstract: boolean;
  extends?: string;
  implements: readonly string[];
  /** Values of the discriminator key (`type: …`) selecting this type. Default: kebab-case name. */
  discriminator: readonly string[];
  layout?: Layout;
  /** Folder layout: whether the `index.md` is required (default) or optional. */
  index?: "required" | "optional";
  frontmatter?: FrontmatterSpec;
  content?: ContentSpec;
  /** Positions of the children; absent: inherited; empty list: no child allowed. */
  children?: readonly ChildSlot[];
  links?: readonly LinkRule[];
  rules?: readonly RuleDef[];
  methods?: Readonly<Record<string, MethodDef>>;
}

/** An import of another module, under an alias (namespace). */
export interface ImportSpec {
  from: string;
  /** Pinned digest of the imported text (`sha256:<hex>`), checked at resolution. */
  digest?: string;
}

/** A schema module: a set of types, its imports, and the conventions of its hierarchies. */
export interface SchemaModule {
  /** Canonical URI the module was fetched from. */
  uri: string;
  name: string;
  version?: string;
  description?: string;
  imports: Readonly<Record<string, ImportSpec>>;
  /** Type of the root folder of a hierarchy described by this module. */
  root?: string;
  /** Frontmatter key holding the identifier of a document (default: `id`). */
  identity: string;
  /** Frontmatter key selecting the type of a document (default: `type`). */
  discriminatorKey: string;
  /** Globs of reserved names, skipped unless a child slot names them (default: `_*`, `.*`). */
  ignore: readonly string[];
  /** Severity of broken internal links (default: warning). */
  brokenLinks: Level | "ignore";
  /**
   * Numeric field ordering the children of each position (then the title, then the path).
   * Without it, children are ordered by path.
   */
  orderBy?: string;
  types: Readonly<Record<string, TypeDef>>;
  /** SHA-256 of the fetched text (`sha256:<hex>`). */
  digest: string;
}

/** A problem found while resolving, loading, validating or running. */
export interface Diagnostic {
  level: Level;
  code: string;
  message: string;
  /** Path of the document (or schema URI) concerned. */
  path?: string;
  /** Type of the document, or type that declared the rule. */
  type?: string;
  field?: string;
  /** Type that declared the property or rule (traceability through inheritance). */
  origin?: string;
}

export interface ValidationReport {
  valid: boolean;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  diagnostics: Diagnostic[];
}

export function report(diagnostics: readonly Diagnostic[]): ValidationReport {
  const errors = diagnostics.filter((d) => d.level === "error");
  const warnings = diagnostics.filter((d) => d.level === "warning");
  return { valid: errors.length === 0, errors, warnings, diagnostics: [...diagnostics] };
}

/** Error carrying diagnostics (schema resolution, method calls). */
export class SchemaError extends Error {
  readonly diagnostics: Diagnostic[];
  constructor(message: string, diagnostics: Diagnostic[] = []) {
    super(message);
    this.name = "SchemaError";
    this.diagnostics = diagnostics;
  }
}
