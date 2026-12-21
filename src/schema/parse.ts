/**
 * Parsing of schema modules (`md-hierarchy/v1`, YAML or JSON) into the typed model, with
 * diagnostics on the shape of the schema itself. Schemas are data only: nothing in them is
 * ever executed.
 */
import { parse as parseYaml } from "yaml";
import { kebabCase } from "../paths.ts";
import {
  FIELD_KINDS,
  SCHEMA_FORMAT,
  type ChildSlot,
  type ContentSpec,
  type Diagnostic,
  type FieldKind,
  type FieldSpec,
  type FrontmatterSpec,
  type ImportSpec,
  type Layout,
  type Level,
  type LinkRule,
  type MethodDef,
  type RuleDef,
  type SchemaModule,
  type TypeDef,
} from "../types.ts";

type Raw = Record<string, unknown>;

class Ctx {
  readonly diagnostics: Diagnostic[] = [];
  readonly uri: string;
  constructor(uri: string) {
    this.uri = uri;
  }
  error(where: string, message: string, code = "SCHEMA_INVALID"): void {
    this.diagnostics.push({
      level: "error",
      code,
      message: `${where}: ${message}`,
      path: this.uri,
    });
  }
  warn(where: string, message: string, code = "SCHEMA_UNKNOWN_KEY"): void {
    this.diagnostics.push({
      level: "warning",
      code,
      message: `${where}: ${message}`,
      path: this.uri,
    });
  }
}

function isRecord(value: unknown): value is Raw {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function checkKeys(ctx: Ctx, where: string, raw: Raw, allowed: readonly string[]): void {
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) ctx.warn(where, `unknown key "${key}" (ignored).`);
  }
}

function str(ctx: Ctx, where: string, value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  ctx.error(where, "expected a string.");
  return undefined;
}

function strList(ctx: Ctx, where: string, value: unknown): string[] {
  if (value === undefined) return [];
  if (typeof value === "string") return [value];
  if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value as string[];
  ctx.error(where, "expected a string or a list of strings.");
  return [];
}

function num(ctx: Ctx, where: string, value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  ctx.error(where, "expected a number.");
  return undefined;
}

function bool(ctx: Ctx, where: string, value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "boolean") return value;
  ctx.error(where, "expected true or false.");
  return undefined;
}

function level(ctx: Ctx, where: string, value: unknown): Level | undefined {
  if (value === undefined) return undefined;
  if (value === "error" || value === "warning") return value;
  ctx.error(where, `"level" must be "error" or "warning".`);
  return undefined;
}

function regex(ctx: Ctx, where: string, value: unknown): string | undefined {
  const s = str(ctx, where, value);
  if (s === undefined) return undefined;
  try {
    new RegExp(s, "u");
    return s;
  } catch {
    ctx.error(where, `invalid regular expression ${JSON.stringify(s)}.`);
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------

/**
 * Shorthand notation of a field type: `string`, `date`, `url`, `file`, `ref<Author>`,
 * `ref<Book|Article>`, and `[]` suffixes for lists (`string[]`, `ref<people:Author>[]`).
 */
export function parseFieldShorthand(text: string): FieldSpec | null {
  let t = text.trim();
  let depth = 0;
  while (t.endsWith("[]")) {
    t = t.slice(0, -2).trim();
    depth++;
  }
  let spec: FieldSpec;
  const ref = /^ref\s*(?:<([^>]*)>)?$/.exec(t);
  if (ref) {
    const to = (ref[1] ?? "")
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);
    spec = to.length > 0 ? { type: "ref", to } : { type: "ref" };
  } else if ((FIELD_KINDS as readonly string[]).includes(t)) {
    spec = { type: t as FieldKind };
  } else {
    return null;
  }
  for (let i = 0; i < depth; i++) spec = { type: "list", items: spec };
  return spec;
}

const FIELD_KEYS = [
  "type",
  "description",
  "enum",
  "pattern",
  "minLength",
  "maxLength",
  "min",
  "max",
  "items",
  "minItems",
  "maxItems",
  "unique",
  "fields",
  "required",
  "additional",
  "values",
  "to",
  "default",
  "inherit",
  "level",
] as const;

/** Keys that constrain the list itself; the others go to its items with a `x[]` shorthand. */
const LIST_KEYS = new Set([
  "type",
  "description",
  "items",
  "minItems",
  "maxItems",
  "unique",
  "default",
  "inherit",
  "level",
]);

export function parseFieldSpec(ctx: Ctx, where: string, raw: unknown): FieldSpec | undefined {
  if (typeof raw === "string") {
    const spec = parseFieldShorthand(raw);
    if (!spec) ctx.error(where, `unknown field type "${raw}".`);
    return spec ?? undefined;
  }
  if (!isRecord(raw)) {
    ctx.error(where, "expected a type name or a field definition.");
    return undefined;
  }
  checkKeys(ctx, where, raw, FIELD_KEYS);
  let spec: FieldSpec;
  let fromShorthandList = false;
  if (raw.type !== undefined) {
    const parsed = typeof raw.type === "string" ? parseFieldShorthand(raw.type) : null;
    if (!parsed) {
      ctx.error(where, `unknown field type ${JSON.stringify(raw.type)}.`);
      return undefined;
    }
    spec = parsed;
    fromShorthandList = parsed.type === "list" && parsed.items !== undefined;
  } else if (raw.enum !== undefined) spec = { type: "enum" };
  else if (raw.fields !== undefined) spec = { type: "object" };
  else if (raw.items !== undefined) spec = { type: "list" };
  else if (raw.to !== undefined) spec = { type: "ref" };
  else if (raw.values !== undefined) spec = { type: "map" };
  else spec = { type: "any" };

  // With `type: x[]`, item constraints (enum, pattern, to…) apply to the innermost items.
  let target: FieldSpec = spec;
  const itemTarget = (): FieldSpec => {
    let t = spec;
    while (t.type === "list" && t.items) t = t.items;
    return t;
  };
  for (const key of Object.keys(raw)) {
    if (key === "type") continue;
    target = fromShorthandList && !LIST_KEYS.has(key) ? itemTarget() : spec;
    const value = raw[key];
    const w = `${where}.${key}`;
    switch (key) {
      case "description":
        target.description = str(ctx, w, value);
        break;
      case "enum":
        if (
          Array.isArray(value) &&
          value.every((v) => ["string", "number", "boolean"].includes(typeof v))
        ) {
          target.enum = value as (string | number | boolean)[];
          if (target.type === "any") target.type = "enum";
        } else ctx.error(w, "expected a list of scalar values.");
        break;
      case "pattern":
        target.pattern = regex(ctx, w, value);
        break;
      case "minLength":
      case "maxLength":
      case "min":
      case "max":
      case "minItems":
      case "maxItems":
        target[key] = num(ctx, w, value);
        break;
      case "unique":
      case "additional":
      case "inherit":
        target[key] = bool(ctx, w, value);
        break;
      case "items":
        target.items = parseFieldSpec(ctx, w, value);
        break;
      case "values":
        target.values = parseFieldSpec(ctx, w, value);
        break;
      case "fields":
        target.fields = parseFields(ctx, w, value);
        break;
      case "required":
        target.required = strList(ctx, w, value);
        break;
      case "to":
        target.to = strList(ctx, w, value);
        break;
      case "default":
        target.default = value;
        break;
      case "level":
        target.level = level(ctx, w, value);
        break;
    }
  }
  return stripUndefined(spec);
}

function stripUndefined<T extends object>(o: T): T {
  for (const key of Object.keys(o) as (keyof T)[]) if (o[key] === undefined) delete o[key];
  return o;
}

function parseFields(ctx: Ctx, where: string, raw: unknown): Record<string, FieldSpec> {
  if (raw === undefined) return {};
  if (!isRecord(raw)) {
    ctx.error(where, "expected a mapping of field names to definitions.");
    return {};
  }
  const out: Record<string, FieldSpec> = {};
  for (const [name, def] of Object.entries(raw)) {
    const spec = parseFieldSpec(ctx, `${where}.${name}`, def);
    if (spec) out[name] = spec;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

const TYPE_KEYS = [
  "description",
  "interface",
  "abstract",
  "extends",
  "implements",
  "discriminator",
  "layout",
  "index",
  "frontmatter",
  "content",
  "properties",
  "children",
  "links",
  "rules",
  "methods",
] as const;

function parseFrontmatter(ctx: Ctx, where: string, raw: unknown): FrontmatterSpec | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    ctx.error(where, "expected a mapping (fields, required, recommended, additional).");
    return undefined;
  }
  checkKeys(ctx, where, raw, ["fields", "types", "required", "recommended", "additional"]);
  const spec: FrontmatterSpec = {
    // `types` is the spelling of the first drafts of the format.
    fields: parseFields(ctx, `${where}.fields`, raw.fields ?? raw.types),
    required: strList(ctx, `${where}.required`, raw.required),
    recommended: strList(ctx, `${where}.recommended`, raw.recommended),
  };
  const additional = bool(ctx, `${where}.additional`, raw.additional);
  if (additional !== undefined) spec.additional = additional;
  return spec;
}

function parseContent(ctx: Ctx, where: string, raw: unknown): ContentSpec | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    ctx.error(where, "expected a mapping (lead, headings).");
    return undefined;
  }
  checkKeys(ctx, where, raw, ["lead", "headings"]);
  const spec: ContentSpec = {};
  const lead = raw.lead;
  if (lead === "required" || lead === true) spec.lead = { required: true };
  else if (lead === "optional" || lead === false) spec.lead = { required: false };
  else if (isRecord(lead)) {
    checkKeys(ctx, `${where}.lead`, lead, ["required", "level", "message"]);
    spec.lead = stripUndefined({
      required: bool(ctx, `${where}.lead.required`, lead.required) ?? true,
      level: level(ctx, `${where}.lead.level`, lead.level),
      message: str(ctx, `${where}.lead.message`, lead.message),
    });
  } else if (lead !== undefined) {
    ctx.error(`${where}.lead`, `expected "required", "optional" or a mapping.`);
  }
  const headings = raw.headings;
  if (Array.isArray(headings)) {
    spec.headings = {
      required: strList(ctx, `${where}.headings`, headings),
      aliases: {},
      depth: 2,
    };
  } else if (isRecord(headings)) {
    const w = `${where}.headings`;
    checkKeys(ctx, w, headings, ["required", "aliases", "depth", "pattern", "level"]);
    const aliases: Record<string, string[]> = {};
    if (isRecord(headings.aliases)) {
      for (const [k, v] of Object.entries(headings.aliases)) {
        aliases[k] = strList(ctx, `${w}.aliases.${k}`, v);
      }
    } else if (headings.aliases !== undefined) ctx.error(`${w}.aliases`, "expected a mapping.");
    spec.headings = stripUndefined({
      required: strList(ctx, `${w}.required`, headings.required),
      aliases,
      depth: num(ctx, `${w}.depth`, headings.depth) ?? 2,
      pattern: regex(ctx, `${w}.pattern`, headings.pattern),
      level: level(ctx, `${w}.level`, headings.level),
    });
  } else if (headings !== undefined) {
    ctx.error(`${where}.headings`, "expected a list of headings or a mapping.");
  }
  return spec;
}

function parseChildren(ctx: Ctx, where: string, raw: unknown): ChildSlot[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    ctx.error(where, "expected a list of child positions.");
    return undefined;
  }
  const out: ChildSlot[] = [];
  raw.forEach((item, i) => {
    const w = `${where}[${i}]`;
    if (typeof item === "string") {
      out.push({ pattern: "*", types: [item] });
      return;
    }
    if (!isRecord(item)) {
      ctx.error(w, "expected a type name or a mapping.");
      return;
    }
    checkKeys(ctx, w, item, [
      "pattern",
      "type",
      "types",
      "expectedType",
      "default",
      "minItems",
      "maxItems",
      "description",
    ]);
    const types = [
      ...strList(ctx, `${w}.type`, item.type),
      ...strList(ctx, `${w}.types`, item.types),
      ...strList(ctx, `${w}.expectedType`, item.expectedType),
    ];
    if (types.length === 0) ctx.error(w, "a child position needs at least one type.");
    // `exercices/*.md` (first drafts): the extension is implied.
    const pattern = (str(ctx, `${w}.pattern`, item.pattern) ?? "*").replace(/(\/index)?\.md$/, "");
    out.push(
      stripUndefined({
        pattern,
        types,
        default: str(ctx, `${w}.default`, item.default),
        minItems: num(ctx, `${w}.minItems`, item.minItems),
        maxItems: num(ctx, `${w}.maxItems`, item.maxItems),
        description: str(ctx, `${w}.description`, item.description),
      }),
    );
  });
  return out;
}

function parseLinks(ctx: Ctx, where: string, raw: unknown): LinkRule[] | undefined {
  if (raw === undefined) return undefined;
  const list = Array.isArray(raw) ? raw : [raw];
  const out: LinkRule[] = [];
  list.forEach((item, i) => {
    const w = `${where}[${i}]`;
    if (!isRecord(item)) {
      ctx.error(w, "expected a mapping.");
      return;
    }
    checkKeys(ctx, w, item, [
      "scope",
      "targetType",
      "targetTypes",
      "forbidSelfLink",
      "level",
      "message",
    ]);
    if (item.scope !== undefined && item.scope !== "internal") {
      ctx.warn(w, `only internal links are checked (scope "${String(item.scope)}" ignored).`);
    }
    const targets = [
      ...strList(ctx, `${w}.targetType`, item.targetType),
      ...strList(ctx, `${w}.targetTypes`, item.targetTypes),
    ];
    out.push(
      stripUndefined({
        targetTypes: targets.length > 0 ? targets : undefined,
        forbidSelfLink: bool(ctx, `${w}.forbidSelfLink`, item.forbidSelfLink),
        level: level(ctx, `${w}.level`, item.level),
        message: str(ctx, `${w}.message`, item.message),
      }),
    );
  });
  return out;
}

function parseRules(ctx: Ctx, where: string, raw: unknown): RuleDef[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    ctx.error(where, "expected a list of rules.");
    return undefined;
  }
  const out: RuleDef[] = [];
  raw.forEach((item, i) => {
    const w = `${where}[${i}]`;
    if (!isRecord(item) || typeof item.field !== "string") {
      ctx.error(w, `expected a mapping with "rule" and "field".`);
      return;
    }
    const common = {
      field: item.field,
      level: level(ctx, `${w}.level`, item.level),
      message: str(ctx, `${w}.message`, item.message),
    };
    switch (item.rule) {
      case "ancestors":
        checkKeys(ctx, w, item, ["rule", "field", "when", "expect", "level", "message"]);
        if (!("when" in item) || !("expect" in item)) {
          ctx.error(w, `the "ancestors" rule needs "when" and "expect".`);
          return;
        }
        out.push(
          stripUndefined({ rule: "ancestors", ...common, when: item.when, expect: item.expect }),
        );
        break;
      case "acyclic":
        checkKeys(ctx, w, item, ["rule", "field", "level", "message"]);
        out.push(stripUndefined({ rule: "acyclic", ...common }));
        break;
      case "unique": {
        checkKeys(ctx, w, item, ["rule", "field", "scope", "level", "message"]);
        const scope = item.scope ?? "siblings";
        if (scope !== "siblings" && scope !== "global") {
          ctx.error(`${w}.scope`, `expected "siblings" or "global".`);
          return;
        }
        out.push(stripUndefined({ rule: "unique", ...common, scope }));
        break;
      }
      default:
        ctx.error(w, `unknown rule ${JSON.stringify(item.rule)} (ancestors, acyclic, unique).`);
    }
  });
  return out;
}

const METHOD_KEYS = [
  "kind",
  "description",
  "params",
  "returns",
  "validateOutput",
  "check",
  "field",
  "prompt",
  "system",
  "output",
  "maxTokens",
  "timeoutMs",
  "fallback",
] as const;

function parseMethods(
  ctx: Ctx,
  where: string,
  raw: unknown,
): Record<string, MethodDef> | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    ctx.error(where, "expected a mapping of method names to declarations.");
    return undefined;
  }
  const out: Record<string, MethodDef> = {};
  for (const [name, def] of Object.entries(raw)) {
    const w = `${where}.${name}`;
    if (!isRecord(def)) {
      ctx.error(w, "expected a mapping.");
      continue;
    }
    checkKeys(ctx, w, def, METHOD_KEYS);
    if (
      "code" in def ||
      "script" in def ||
      "implementation" in def ||
      typeof def.function === "string"
    ) {
      ctx.error(w, "a schema declares methods but never carries their code.", "SCHEMA_UNSAFE");
    }
    const kind = def.kind ?? "native";
    if (kind !== "native" && kind !== "formal" && kind !== "ai") {
      ctx.error(`${w}.kind`, `expected "native", "formal" or "ai".`);
      continue;
    }
    let params: Record<string, FieldSpec> | undefined;
    if (def.params !== undefined) params = parseFields(ctx, `${w}.params`, def.params);
    const returnsRaw = def.returns ?? def.output;
    const method: MethodDef = stripUndefined({
      kind,
      description: str(ctx, `${w}.description`, def.description),
      params,
      returns:
        returnsRaw === undefined ? undefined : parseFieldSpec(ctx, `${w}.returns`, returnsRaw),
      validateOutput: bool(ctx, `${w}.validateOutput`, def.validateOutput),
      check: str(ctx, `${w}.check`, def.check),
      field: str(ctx, `${w}.field`, def.field),
      prompt: str(ctx, `${w}.prompt`, def.prompt),
      system: str(ctx, `${w}.system`, def.system),
      maxTokens: num(ctx, `${w}.maxTokens`, def.maxTokens),
      timeoutMs: num(ctx, `${w}.timeoutMs`, def.timeoutMs),
      fallback: str(ctx, `${w}.fallback`, def.fallback),
    });
    if (kind === "formal" && !method.check) {
      ctx.error(w, `a formal method names its deterministic "check".`);
    }
    if (kind === "ai" && !method.prompt && !method.description) {
      ctx.error(w, `an ai method needs a "prompt" (or at least a "description").`);
    }
    out[name] = method;
  }
  return out;
}

function parseType(ctx: Ctx, name: string, raw: unknown): TypeDef | undefined {
  const where = `types.${name}`;
  if (!/^[A-Za-z_][\w-]*$/.test(name)) {
    ctx.error(where, "a type name is an identifier (letters, digits, _ and -).");
  }
  if (!isRecord(raw)) {
    ctx.error(where, "expected a mapping.");
    return undefined;
  }
  checkKeys(ctx, where, raw, TYPE_KEYS);
  // `properties` (first drafts) groups the frontmatter and the headings.
  const props = isRecord(raw.properties) ? raw.properties : {};
  if (raw.properties !== undefined) {
    checkKeys(ctx, `${where}.properties`, props, ["frontmatter", "content", "headings"]);
  }
  const layout = raw.layout;
  if (layout !== undefined && layout !== "folder" && layout !== "file" && layout !== "any") {
    ctx.error(`${where}.layout`, `expected "folder", "file" or "any".`);
  }
  const index = raw.index;
  if (index !== undefined && index !== "required" && index !== "optional") {
    ctx.error(`${where}.index`, `expected "required" or "optional".`);
  }
  const content =
    parseContent(ctx, `${where}.content`, raw.content ?? props.content) ??
    (props.headings !== undefined
      ? parseContent(ctx, `${where}.properties`, { headings: props.headings })
      : undefined);
  const discriminator = strList(ctx, `${where}.discriminator`, raw.discriminator);
  return stripUndefined({
    name,
    description: str(ctx, `${where}.description`, raw.description),
    interface: bool(ctx, `${where}.interface`, raw.interface) ?? false,
    abstract: bool(ctx, `${where}.abstract`, raw.abstract) ?? false,
    extends: str(ctx, `${where}.extends`, raw.extends),
    implements: strList(ctx, `${where}.implements`, raw.implements),
    discriminator: discriminator.length > 0 ? discriminator : [kebabCase(name)],
    layout: layout as Layout | undefined,
    index: index as "required" | "optional" | undefined,
    frontmatter: parseFrontmatter(
      ctx,
      `${where}.frontmatter`,
      raw.frontmatter ?? props.frontmatter,
    ),
    content,
    children: parseChildren(ctx, `${where}.children`, raw.children),
    links: parseLinks(ctx, `${where}.links`, raw.links),
    rules: parseRules(ctx, `${where}.rules`, raw.rules),
    methods: parseMethods(ctx, `${where}.methods`, raw.methods),
  });
}

// ---------------------------------------------------------------------------
// Modules
// ---------------------------------------------------------------------------

const MODULE_KEYS = [
  "schema",
  "name",
  "version",
  "description",
  "imports",
  "root",
  "identity",
  "discriminatorKey",
  "ignore",
  "links",
  "orderBy",
  "types",
  "digest",
] as const;

export interface ParsedModule {
  module?: SchemaModule;
  diagnostics: Diagnostic[];
}

/** Reads the text of a schema (YAML, or JSON which is valid YAML). */
export function readSchemaText(text: string, uri: string): { data?: unknown; error?: Diagnostic } {
  try {
    return { data: parseYaml(text) };
  } catch (e) {
    return {
      error: {
        level: "error",
        code: "SCHEMA_SYNTAX",
        message: `Invalid YAML/JSON: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`,
        path: uri,
      },
    };
  }
}

/**
 * Builds a module from its data. A module without `types` but with type keys (`frontmatter`,
 * `extends`, `children`…) is a single-type module: the type is named after the module.
 */
export function parseSchemaModule(data: unknown, uri: string, digest: string): ParsedModule {
  const ctx = new Ctx(uri);
  if (!isRecord(data)) {
    ctx.error("schema", "a schema is a mapping.");
    return { diagnostics: ctx.diagnostics };
  }
  const single =
    data.types === undefined && TYPE_KEYS.some((k) => k in data && k !== "description");
  const allowed: readonly string[] = single ? [...MODULE_KEYS, ...TYPE_KEYS] : MODULE_KEYS;
  checkKeys(ctx, "schema", data, allowed);
  if (data.schema !== undefined && data.schema !== SCHEMA_FORMAT) {
    ctx.error(
      "schema",
      `unsupported format ${JSON.stringify(data.schema)} (expected "${SCHEMA_FORMAT}").`,
    );
  }
  const name = str(ctx, "name", data.name);
  if (!name) ctx.error("schema", `a module needs a "name".`);

  const imports: Record<string, ImportSpec> = {};
  if (isRecord(data.imports)) {
    for (const [alias, spec] of Object.entries(data.imports)) {
      const w = `imports.${alias}`;
      if (typeof spec === "string") imports[alias] = { from: spec };
      else if (isRecord(spec) && typeof spec.from === "string") {
        checkKeys(ctx, w, spec, ["from", "digest"]);
        imports[alias] = stripUndefined({
          from: spec.from,
          digest: str(ctx, `${w}.digest`, spec.digest),
        });
      } else ctx.error(w, `expected a URI or { from, digest }.`);
    }
  } else if (data.imports !== undefined) ctx.error("imports", "expected a mapping alias → URI.");

  const types: Record<string, TypeDef> = {};
  if (single && name) {
    const type = parseType(ctx, name, Object.fromEntries(TYPE_KEYS.map((k) => [k, data[k]])));
    if (type) types[name] = stripUndefined(type);
  } else if (isRecord(data.types)) {
    for (const [typeName, def] of Object.entries(data.types)) {
      const type = parseType(ctx, typeName, def);
      if (type) types[typeName] = type;
    }
  } else if (data.types !== undefined) ctx.error("types", "expected a mapping of type names.");

  let brokenLinks: SchemaModule["brokenLinks"] = "warning";
  if (isRecord(data.links)) {
    checkKeys(ctx, "links", data.links, ["broken"]);
    const b = data.links.broken;
    if (b === "error" || b === "warning" || b === "ignore") brokenLinks = b;
    else if (b !== undefined) ctx.error("links.broken", `expected "error", "warning" or "ignore".`);
  } else if (data.links !== undefined && !single) ctx.error("links", "expected { broken }.");

  if (data.digest !== undefined) {
    ctx.warn(
      "digest",
      "a module does not pin its own digest: pin it where it is imported ({ from, digest }).",
      "SCHEMA_SELF_DIGEST",
    );
  }

  const module: SchemaModule = stripUndefined({
    uri,
    name: name ?? "anonymous",
    version: str(ctx, "version", data.version),
    description: single ? undefined : str(ctx, "description", data.description),
    imports,
    root: str(ctx, "root", data.root) ?? (single ? name : undefined),
    identity: str(ctx, "identity", data.identity) ?? "id",
    discriminatorKey: str(ctx, "discriminatorKey", data.discriminatorKey) ?? "type",
    ignore: data.ignore === undefined ? ["_*", ".*"] : strList(ctx, "ignore", data.ignore),
    brokenLinks,
    orderBy: str(ctx, "orderBy", data.orderBy),
    types,
    digest,
  });
  if (module.root && !types[module.root] && !module.root.includes(":")) {
    ctx.error("root", `the root type "${module.root}" is not defined in this module.`);
  }
  return { module, diagnostics: ctx.diagnostics };
}
