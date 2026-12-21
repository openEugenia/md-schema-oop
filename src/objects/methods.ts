/**
 * Runtime of the methods declared by schemas. A schema only declares a method (its kind,
 * intent and contract); the code is registered at runtime, never read from the schema:
 *
 * - `native`: a TypeScript function registered for a type (or an interface, or an ancestor);
 * - `formal`: a deterministic check (`acyclic` is built in; others are registered by name);
 * - `ai`: a prompt rendered from the document, sent to an injected provider, whose output is
 *   validated against the declared contract, with an optional deterministic fallback.
 */
import { findCycles } from "../hierarchy/validate.ts";
import type { ResolvedMethod, ResolvedType } from "../schema/registry.ts";
import { SchemaError, type Diagnostic, type FieldSpec, type MethodKind } from "../types.ts";
import { checkValue, emptyCheck } from "../validate/values.ts";
import type { MarkdownObject } from "./markdown-object.ts";

export type NativeMethod = (self: MarkdownObject, ...args: any[]) => unknown;

export interface FormalContext {
  method: ResolvedMethod;
  args: unknown[];
}

/** Deterministic check: same input, same output, no side effect. */
export type FormalCheck = (self: MarkdownObject, context: FormalContext) => unknown;

/** Result of the built-in formal checks. */
export interface FormalResult {
  ok: boolean;
  message?: string;
  /** Documents (paths) that witness the failure. */
  witnesses?: string[][];
}

export interface AiRequest {
  /** `Type.method`, for logs and routing. */
  method: string;
  type: string;
  system?: string;
  prompt: string;
  maxTokens?: number;
  /** Expected output contract: the provider should answer with JSON matching it. */
  output?: FieldSpec;
  object: { path: string; id?: string; title: string };
}

/** A model behind the `ai` methods (local or remote LLM, agent…), injected by the application. */
export interface AiProvider {
  name?: string;
  complete(request: AiRequest, signal?: AbortSignal): Promise<unknown>;
}

export interface MethodTrace {
  object: string;
  type: string;
  method: string;
  kind: MethodKind;
  /** Type that declared the method in a schema. */
  origin: string;
  /** Type the implementation was registered for, check name, or provider name. */
  implementation?: string;
  ok: boolean;
  /** Fallback method called after a failure. */
  fallback?: string;
  durationMs: number;
  error?: string;
}

export class MethodError extends SchemaError {
  readonly code: string;
  constructor(code: string, message: string, diagnostics: Diagnostic[] = []) {
    super(message, diagnostics);
    this.name = "MethodError";
    this.code = code;
  }
}

/** Built-in formal checks. */
export const BUILTIN_CHECKS: Readonly<Record<string, FormalCheck>> = {
  /**
   * No cycle in the `ref` graph of `field`, over the object and its descendants that declare
   * the field (for a container: the graph of its content; for a document: from it).
   */
  acyclic(self, { method }) {
    const field = method.field;
    if (!field)
      throw new MethodError(
        "INVALID_METHOD",
        `"${method.name}": the acyclic check needs a "field".`,
      );
    const scope = [self, ...self.descendants()].filter((o) => o.type.frontmatter.fields[field]);
    const cycles = findCycles(scope, field);
    const result: FormalResult = { ok: cycles.length === 0 };
    if (cycles.length > 0) {
      result.witnesses = cycles.map((c) => c.map((o) => o.filePath ?? o.path));
      result.message = cycles.map((c) => [...c, c[0]!].map((o) => o.title).join(" → ")).join("; ");
    }
    return result;
  },
};

// ---------------------------------------------------------------------------
// Prompt templates
// ---------------------------------------------------------------------------

function show(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.map(show).join(", ");
  if (typeof value === "object") {
    if ("title" in value && "type" in value && "path" in value)
      return String((value as MarkdownObject).title);
    return JSON.stringify(value);
  }
  return String(value);
}

/**
 * Renders `{{name}}` placeholders: `title`, `id`, `type`, `path`, `lead`, `content`,
 * `children` (titles), `fields.<name>` (dotted paths), `args.<name>`, `refs.<field>` (titles
 * of the referenced documents); a bare name is an argument, then a field.
 */
export function renderTemplate(
  template: string,
  self: MarkdownObject,
  args: Record<string, unknown> = {},
): string {
  return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, key: string) => {
    const [head, ...rest] = key.split(".");
    const dig = (value: unknown, path: string[]): unknown =>
      path.reduce<unknown>(
        (v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined),
        value,
      );
    switch (head) {
      case "title":
        return self.title;
      case "id":
        return self.id ?? "";
      case "type":
        return self.type.label;
      case "path":
        return self.filePath ?? self.path;
      case "lead":
        return self.lead;
      case "content":
        return self.content.trim();
      case "children":
        return self.children.map((c) => c.title).join(", ");
      case "fields":
        return show(dig(self.fields, rest));
      case "args":
        return show(dig(args, rest));
      case "refs":
        return show(self.resolveAll(rest.join(".")).map((o) => o.title));
      default:
        return show(
          head! in args ? dig(args, [head!, ...rest]) : dig(self.fields, [head!, ...rest]),
        );
    }
  });
}

/** Reads the JSON an AI provider answered (possibly inside a code fence). */
export function parseAiOutput(raw: unknown, spec: FieldSpec | undefined): unknown {
  if (typeof raw !== "string" || !spec || spec.type === "string" || spec.type === "any") return raw;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const text = (fenced ? fenced[1]! : raw).trim();
  try {
    return JSON.parse(text);
  } catch {
    throw new MethodError("AI_INVALID_OUTPUT", "The provider did not answer with JSON.");
  }
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

function typeMatches(ref: string, t: ResolvedType): boolean {
  return ref === t.id || ref === t.label || ref === t.name || ref === `${t.module.name}:${t.name}`;
}

export interface MethodRuntimeOptions {
  ai?: AiProvider;
  onTrace?: (trace: MethodTrace) => void;
}

export class MethodRuntime {
  private readonly natives: { type: string; method: string; impl: NativeMethod }[] = [];
  private readonly checks = new Map<string, FormalCheck>(Object.entries(BUILTIN_CHECKS));
  ai?: AiProvider;
  onTrace?: (trace: MethodTrace) => void;

  constructor(options: MethodRuntimeOptions = {}) {
    if (options.ai) this.ai = options.ai;
    if (options.onTrace) this.onTrace = options.onTrace;
  }

  /**
   * Registers the implementation of a declared method for a type, named as in the schema
   * (`Citable`, `biblio:Citable`). Subtypes inherit it; a subtype may register its own.
   */
  register(type: string, method: string, impl: NativeMethod): void {
    this.natives.unshift({ type, method, impl });
  }

  registerCheck(name: string, check: FormalCheck): void {
    this.checks.set(name, check);
  }

  /** Implementation of a method for an object: the most specific type of its ancestry. */
  implementation(
    self: MarkdownObject,
    method: string,
  ): { impl: NativeMethod; type: ResolvedType } | undefined {
    for (const t of self.type.ancestry) {
      const found = this.natives.find((n) => n.method === method && typeMatches(n.type, t));
      if (found) return { impl: found.impl, type: t };
    }
    return undefined;
  }

  invoke(self: MarkdownObject, name: string, args: unknown[], fallbackOf?: string): unknown {
    const method = self.type.methods[name];
    if (!method) {
      throw new MethodError(
        "METHOD_NOT_DECLARED",
        `"${self.type.label}" declares no method "${name}".`,
      );
    }
    this.checkArgs(self, method, args);
    const started = Date.now();
    const trace = (ok: boolean, implementation?: string, error?: unknown): void => {
      const t: MethodTrace = {
        object: self.filePath ?? self.path,
        type: self.type.label,
        method: name,
        kind: method.kind,
        origin: method.origin,
        ok,
        durationMs: Date.now() - started,
      };
      if (implementation) t.implementation = implementation;
      if (fallbackOf) t.fallback = fallbackOf;
      if (error !== undefined) t.error = error instanceof Error ? error.message : String(error);
      this.onTrace?.(t);
    };
    const withFallback = (error: unknown): unknown => {
      if (!method.fallback) throw error;
      return this.invoke(self, method.fallback, args, name);
    };

    const registered = this.implementation(self, name);
    if (method.kind === "ai" && !registered) {
      return this.invokeAi(self, method, args).then(
        (value) => {
          trace(true, this.ai?.name ?? "ai");
          return value;
        },
        (error: unknown) => {
          trace(false, this.ai?.name ?? "ai", error);
          return withFallback(error);
        },
      );
    }

    let implementation: string;
    let run: () => unknown;
    if (registered) {
      implementation = registered.type.label;
      run = () => registered.impl(self, ...args);
    } else if (method.kind === "formal" && method.check && this.checks.has(method.check)) {
      implementation = `check:${method.check}`;
      const check = this.checks.get(method.check)!;
      run = () => {
        const result = check(self, { method, args });
        // A formal method declared as returning a boolean gets the verdict of the check.
        if (
          method.returns?.type === "boolean" &&
          result &&
          typeof result === "object" &&
          "ok" in result
        ) {
          return Boolean((result as FormalResult).ok);
        }
        return result;
      };
    } else {
      const error = new MethodError(
        "METHOD_NOT_IMPLEMENTED",
        method.kind === "formal"
          ? `No check "${method.check}" is registered for "${self.type.label}.${name}".`
          : `No implementation is registered for "${self.type.label}.${name}" (declared by "${method.origin}").`,
      );
      trace(false, undefined, error);
      return withFallback(error);
    }

    const validate = (value: unknown): unknown => {
      if (method.returns && (method.validateOutput || method.kind === "ai")) {
        this.checkOutput(self, method, value);
      }
      return value;
    };
    let result: unknown;
    try {
      result = run();
    } catch (error) {
      trace(false, implementation, error);
      return withFallback(error);
    }
    if (result instanceof Promise) {
      return result.then(
        (value) => {
          const checked = validate(value);
          trace(true, implementation);
          return checked;
        },
        (error: unknown) => {
          trace(false, implementation, error);
          return withFallback(error);
        },
      );
    }
    try {
      validate(result);
    } catch (error) {
      trace(false, implementation, error);
      return withFallback(error);
    }
    trace(true, implementation);
    return result;
  }

  private namedArgs(method: ResolvedMethod, args: unknown[]): Record<string, unknown> {
    const names = Object.keys(method.params ?? {});
    return Object.fromEntries(names.map((n, i) => [n, args[i]]).filter(([, v]) => v !== undefined));
  }

  private checkArgs(self: MarkdownObject, method: ResolvedMethod, args: unknown[]): void {
    const specs = Object.entries(method.params ?? {});
    const out = emptyCheck();
    specs.forEach(([name, spec], i) => {
      if (args[i] !== undefined) checkValue(spec, args[i], name, out, { type: self.type.label });
    });
    const errors = out.diagnostics.filter((d) => d.level === "error");
    if (errors.length > 0) {
      throw new MethodError(
        "INVALID_ARGUMENT",
        `Invalid argument(s) for "${self.type.label}.${method.name}": ${errors.map((d) => d.message).join(" ")}`,
        errors,
      );
    }
  }

  private checkOutput(self: MarkdownObject, method: ResolvedMethod, value: unknown): void {
    const out = emptyCheck();
    checkValue(method.returns!, value, "output", out, { type: self.type.label });
    const errors = out.diagnostics.filter((d) => d.level === "error");
    if (errors.length > 0) {
      throw new MethodError(
        method.kind === "ai" ? "AI_INVALID_OUTPUT" : "INVALID_OUTPUT",
        `The output of "${self.type.label}.${method.name}" breaks its contract: ${errors.map((d) => d.message).join(" ")}`,
        errors,
      );
    }
  }

  private async invokeAi(
    self: MarkdownObject,
    method: ResolvedMethod,
    args: unknown[],
  ): Promise<unknown> {
    const provider = this.ai;
    if (!provider) {
      throw new MethodError(
        "AI_PROVIDER_MISSING",
        `"${self.type.label}.${method.name}" needs an AI provider (none is configured).`,
      );
    }
    const named = this.namedArgs(method, args);
    const request: AiRequest = {
      method: `${self.type.label}.${method.name}`,
      type: self.type.label,
      prompt: renderTemplate(method.prompt ?? method.description ?? "", self, named),
      object: { path: self.filePath ?? self.path, title: self.title },
    };
    if (self.id) request.object.id = self.id;
    if (method.system) request.system = renderTemplate(method.system, self, named);
    if (method.maxTokens !== undefined) request.maxTokens = method.maxTokens;
    if (method.returns) request.output = method.returns;

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = method.timeoutMs
      ? new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(
              new MethodError(
                "AI_TIMEOUT",
                `"${request.method}" exceeded its budget of ${method.timeoutMs} ms.`,
              ),
            );
          }, method.timeoutMs);
        })
      : undefined;
    try {
      const pending = provider.complete(request, controller.signal);
      const raw = await (timeout ? Promise.race([pending, timeout]) : pending);
      const value = parseAiOutput(raw, method.returns);
      if (method.returns) this.checkOutput(self, method, value);
      return value;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
