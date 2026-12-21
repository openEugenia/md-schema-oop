/**
 * Resolution of a schema and of its imports (local or remote URIs), with digest pinning and
 * cycle detection, into a registry of types.
 */
import { digestMatches, digestOf, stableStringify } from "../digest.ts";
import { dirname, joinPath } from "../paths.ts";
import { SchemaError, type Diagnostic, type SchemaModule } from "../types.ts";
import { parseSchemaModule, readSchemaText } from "./parse.ts";
import { SchemaRegistry, type ResolvedType } from "./registry.ts";

/** A schema as returned by a fetcher: its text (YAML or JSON), or already parsed data. */
export type FetchedSchema = string | Record<string, unknown>;

/** Loads a schema by URI (HTTP, file system, memory, IPFS…). */
export type SchemaFetcher = (uri: string) => Promise<FetchedSchema>;

export interface ResolvedSchema {
  uri: string;
  /** The root module. */
  module: SchemaModule;
  modules: SchemaModule[];
  registry: SchemaRegistry;
  /** Type of the root folder of a hierarchy, if the module names one. */
  rootType?: ResolvedType;
  /** Warnings of the resolution (errors are thrown). */
  diagnostics: Diagnostic[];
  /** Type by name (`Book`, `biblio:Book`); throws if unknown. */
  type(ref: string): ResolvedType;
}

const SCHEME_RE = /^([a-z][a-z0-9+.-]*:)(.*)$/i;

/** Resolves a (possibly relative) import against the URI of the importing module. */
export function resolveUri(base: string, ref: string): string {
  if (SCHEME_RE.test(ref) && !/^[a-z]:[\\/]/i.test(ref)) return ref;
  try {
    return new URL(ref, base).href;
  } catch {
    const m = SCHEME_RE.exec(base);
    if (m) return m[1] + joinPath(dirname(m[2]!), ref);
    return joinPath(dirname(base), ref);
  }
}

export class SchemaResolver {
  private readonly fetcher: SchemaFetcher;

  constructor(fetcher: SchemaFetcher) {
    this.fetcher = fetcher;
  }

  async resolve(uri: string): Promise<ResolvedSchema> {
    const modules = new Map<string, SchemaModule>();
    const importsOf = new Map<string, Map<string, string>>();
    const diagnostics: Diagnostic[] = [];
    const visiting: string[] = [];

    const load = async (target: string, pin?: string, from?: string): Promise<void> => {
      if (visiting.includes(target)) {
        diagnostics.push({
          level: "warning",
          code: "SCHEMA_IMPORT_CYCLE",
          message: `Import cycle: ${[...visiting.slice(visiting.indexOf(target)), target].join(" → ")}.`,
          path: from ?? target,
        });
        return;
      }
      const known = modules.get(target);
      if (known) {
        if (pin && !digestMatches(pin, known.digest)) mismatch(target, pin, known.digest, from);
        return;
      }
      let fetched: FetchedSchema;
      try {
        fetched = await this.fetcher(target);
      } catch (e) {
        diagnostics.push({
          level: "error",
          code: "SCHEMA_FETCH_FAILED",
          message: `Cannot load the schema "${target}"${from ? ` (imported by "${from}")` : ""}: ${e instanceof Error ? e.message : String(e)}`,
          path: target,
        });
        return;
      }
      let data: unknown = fetched;
      let digest: string;
      if (typeof fetched === "string") {
        digest = await digestOf(fetched);
        const read = readSchemaText(fetched, target);
        if (read.error) {
          diagnostics.push(read.error);
          return;
        }
        data = read.data;
      } else {
        digest = await digestOf(stableStringify(fetched));
      }
      if (pin && !digestMatches(pin, digest)) mismatch(target, pin, digest, from);
      const parsed = parseSchemaModule(data, target, digest);
      diagnostics.push(...parsed.diagnostics);
      if (!parsed.module) return;
      modules.set(target, parsed.module);
      const aliases = new Map<string, string>();
      importsOf.set(target, aliases);
      visiting.push(target);
      for (const [alias, spec] of Object.entries(parsed.module.imports)) {
        const dep = resolveUri(target, spec.from);
        aliases.set(alias, dep);
        await load(dep, spec.digest, target);
      }
      visiting.pop();
    };

    const mismatch = (target: string, pin: string, actual: string, from?: string): void => {
      diagnostics.push({
        level: "error",
        code: "SCHEMA_DIGEST_MISMATCH",
        message: `The schema "${target}" does not match the digest pinned by "${from}": expected ${pin}, got ${actual}.`,
        path: from ?? target,
      });
    };

    await load(uri);
    const fail = (): never => {
      const errors = diagnostics.filter((d) => d.level === "error");
      throw new SchemaError(
        `The schema "${uri}" cannot be resolved:\n${errors.map((d) => `  - ${d.message}`).join("\n")}`,
        diagnostics,
      );
    };
    if (diagnostics.some((d) => d.level === "error") || !modules.has(uri)) fail();

    const registry = new SchemaRegistry([...modules.values()], importsOf, uri);
    diagnostics.push(...registry.diagnostics);
    const module = modules.get(uri)!;
    const rootType = module.root ? registry.lookup(uri, module.root, "root") : undefined;
    if (rootType && !rootType.isConcrete) {
      diagnostics.push({
        level: "error",
        code: "ABSTRACT_ROOT",
        message: `The root type "${rootType.label}" is abstract or an interface.`,
        path: uri,
      });
    }
    diagnostics.push(...registry.diagnostics.filter((d) => !diagnostics.includes(d)));
    if (diagnostics.some((d) => d.level === "error")) fail();

    const result: ResolvedSchema = {
      uri,
      module,
      modules: [...modules.values()],
      registry,
      diagnostics,
      type(ref: string): ResolvedType {
        const type = registry.find(ref);
        if (!type) throw new SchemaError(`Unknown type "${ref}" in the schema "${uri}".`);
        return type;
      },
    };
    if (rootType) result.rootType = rootType;
    return result;
  }
}
