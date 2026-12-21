/**
 * Entry point: resolves schemas, validates documents and hierarchies, instantiates typed
 * objects and runs their methods.
 */
import {
  loadHierarchy,
  type FileSource,
  type Hierarchy,
  type LoadOptions,
} from "./hierarchy/load.ts";
import { validateHierarchy } from "./hierarchy/validate.ts";
import { parseMarkdownDocument, type MarkdownDocumentData } from "./markdown/document.ts";
import { MarkdownObject, RESERVED_MEMBERS } from "./objects/markdown-object.ts";
import {
  MethodRuntime,
  type AiProvider,
  type FormalCheck,
  type MethodTrace,
  type NativeMethod,
} from "./objects/methods.ts";
import { cachedFetcher, httpFetcher, schemeFetcher } from "./schema/fetchers.ts";
import type { ResolvedType } from "./schema/registry.ts";
import { SchemaResolver, type ResolvedSchema, type SchemaFetcher } from "./schema/resolver.ts";
import { report, SchemaError, type Diagnostic, type ValidationReport } from "./types.ts";
import { checkDocument, type DocumentInput } from "./validate/document.ts";

export interface EngineOptions {
  /** Loads schemas by URI (default: HTTP(S) only; see `nodeFetcher` in `md-schema-oop/node`). */
  fetcher?: SchemaFetcher;
  /** Same as `fetcher` (spelling of the first drafts). */
  fetchSchema?: SchemaFetcher;
  /** Model behind the `ai` methods. */
  ai?: AiProvider;
  /** Receives a trace of every method call (origin schema, implementation, outcome). */
  onTrace?: (trace: MethodTrace) => void;
}

export interface HierarchyResult {
  hierarchy: Hierarchy;
  report: ValidationReport;
}

export class MdHierarchyEngine {
  private readonly resolver: SchemaResolver;
  private readonly runtime: MethodRuntime;

  constructor(options: EngineOptions = {}) {
    const fetcher =
      options.fetcher ??
      options.fetchSchema ??
      schemeFetcher({ http: httpFetcher(), https: httpFetcher() });
    this.resolver = new SchemaResolver(cachedFetcher(fetcher));
    const runtime: ConstructorParameters<typeof MethodRuntime>[0] = {};
    if (options.ai) runtime.ai = options.ai;
    if (options.onTrace) runtime.onTrace = options.onTrace;
    this.runtime = new MethodRuntime(runtime);
  }

  /** Resolves a schema and its imports. Throws a `SchemaError` with diagnostics on errors. */
  resolveSchema(uri: string): Promise<ResolvedSchema> {
    return this.resolver.resolve(uri);
  }

  /** Implementation of a declared `native` method (or override of a `formal`/`ai` one). */
  registerMethod(type: string, method: string, impl: NativeMethod): this {
    this.runtime.register(type, method, impl);
    return this;
  }

  /** Deterministic check usable by `formal` methods (`check: <name>`). */
  registerCheck(name: string, check: FormalCheck): this {
    this.runtime.registerCheck(name, check);
    return this;
  }

  setAiProvider(provider: AiProvider | undefined): this {
    if (provider) this.runtime.ai = provider;
    else delete this.runtime.ai;
    return this;
  }

  /** Type of a single document: the one named, else its discriminator, else the root type. */
  typeOf(schema: ResolvedSchema, doc: MarkdownDocumentData, type?: string): ResolvedType {
    if (type) return schema.type(type);
    const key = schema.module.discriminatorKey;
    const value = doc.frontmatter[key];
    if (typeof value === "string") {
      const found = schema.registry.byDiscriminator(value);
      const local = found.find((t) => t.module === schema.module) ?? found[0];
      if (local) return local;
    }
    if (schema.rootType) return schema.rootType;
    throw new SchemaError(`Cannot tell the type of "${doc.filePath}": pass it explicitly.`);
  }

  /**
   * Validates one document (frontmatter, lead, headings). References and files need the
   * hierarchy: use `validateHierarchy` for them.
   */
  validateDocument(
    schema: ResolvedSchema,
    doc: MarkdownDocumentData | string,
    type?: string,
  ): ValidationReport {
    const input: DocumentInput = typeof doc === "string" ? parseMarkdownDocument(doc) : doc;
    const resolved = this.typeOf(schema, input, type);
    return report(checkDocument(resolved, input, schema.module).diagnostics);
  }

  /** A typed object for one document, outside any hierarchy, with its methods bound. */
  instantiate<T extends object = object>(
    schema: ResolvedSchema,
    doc: MarkdownDocumentData | string,
    type?: string,
  ): MarkdownObject & T {
    const document =
      typeof doc === "string" ? parseMarkdownDocument(doc) : { hasFrontmatter: true, ...doc };
    const object = new MarkdownObject({
      type: this.typeOf(schema, document, type),
      form: "file",
      path: document.filePath,
      filePath: document.filePath,
      document,
      identity: schema.module.identity,
    });
    this.bind(object);
    return object as MarkdownObject & T;
  }

  /** Builds the typed tree of a file source. */
  loadHierarchy(
    schema: ResolvedSchema,
    source: FileSource,
    options: LoadOptions = {},
  ): Promise<Hierarchy> {
    return loadHierarchy(schema, source, options, (o) => this.bind(o));
  }

  validateHierarchy(hierarchy: Hierarchy): ValidationReport {
    return validateHierarchy(hierarchy);
  }

  /** Resolves (if needed), loads and validates in one call. */
  async validate(
    schema: ResolvedSchema | string,
    source: FileSource,
    options: LoadOptions = {},
  ): Promise<HierarchyResult> {
    const resolved = typeof schema === "string" ? await this.resolveSchema(schema) : schema;
    const hierarchy = await this.loadHierarchy(resolved, source, options);
    const result = this.validateHierarchy(hierarchy);
    const warnings: Diagnostic[] = resolved.diagnostics.filter((d) => d.level === "warning");
    return {
      hierarchy,
      report: warnings.length ? report([...warnings, ...result.diagnostics]) : result,
    };
  }

  /** Calls a declared method (native, formal or ai) on an object. */
  invoke(object: MarkdownObject, method: string, args: unknown[] = []): unknown {
    return this.runtime.invoke(object, method, args);
  }

  private bind(object: MarkdownObject): void {
    object.invoker = (self, method, args) => this.runtime.invoke(self, method, args);
    for (const name of Object.keys(object.type.methods)) {
      if (RESERVED_MEMBERS.has(name)) continue;
      Object.defineProperty(object, name, {
        value: (...args: unknown[]) => this.runtime.invoke(object, name, args),
        enumerable: false,
        configurable: true,
      });
    }
  }
}
