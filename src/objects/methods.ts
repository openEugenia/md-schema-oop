/**
 * Runtime of the methods: dispatch along the method resolution order, traces, and the `ai`
 * methods (a prompt built from the document, sent to an injected provider, whose answer is
 * parsed with the Zod contract of the method, with a deterministic fallback).
 */
import { z } from "zod";
import type { AiSpec } from "../schema/meta.ts";
import { SchemaError, type Diagnostic } from "../types.ts";
import type { MarkdownObject } from "./markdown-object.ts";

export interface AiRequest {
  /** `Type.method`, for logs and routing. */
  method: string;
  type: string;
  system?: string;
  prompt: string;
  maxTokens?: number;
  /** JSON Schema of the expected answer (from the Zod contract of the method). */
  output?: Record<string, unknown>;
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
  kind: "native" | "formal" | "ai";
  /** Type that defined the method. */
  origin: string;
  ok: boolean;
  /** Why the fallback of an `ai` method answered instead of the model. */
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

interface Call {
  method: string;
  fallback?: string;
}

/** The call being started (read synchronously by `ai` methods, before any `await`). */
let current: Call | undefined;

export function invoke(self: MarkdownObject, name: string, args: unknown[]): unknown {
  const method = self.type.methods[name];
  if (!method) {
    throw new MethodError("METHOD_NOT_DECLARED", `"${self.type.name}" has no method "${name}".`);
  }
  const started = Date.now();
  const call: Call = { method: `${self.type.name}.${name}` };
  const trace = (ok: boolean, error?: unknown): void => {
    const onTrace = self.context?.onTrace;
    if (!onTrace) return;
    const t: MethodTrace = {
      object: self.filePath ?? self.path,
      type: self.type.name,
      method: name,
      kind: method.kind,
      origin: method.origin,
      ok,
      durationMs: Date.now() - started,
    };
    if (call.fallback) t.fallback = call.fallback;
    if (error !== undefined) t.error = error instanceof Error ? error.message : String(error);
    onTrace(t);
  };
  let result: unknown;
  const previous = current;
  current = call;
  try {
    result = method.fn(self, ...args);
  } catch (error) {
    trace(false, error);
    throw error;
  } finally {
    current = previous;
  }
  if (result instanceof Promise) {
    return result.then(
      (value) => {
        trace(true);
        return value;
      },
      (error: unknown) => {
        trace(false, error);
        throw error;
      },
    );
  }
  trace(true);
  return result;
}

/** Reads the JSON an AI provider answered (possibly inside a code fence). */
export function parseAiOutput(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const text = (fenced ? fenced[1]! : raw).trim();
  try {
    return JSON.parse(text);
  } catch {
    return raw;
  }
}

function jsonSchema(schema: z.ZodType): Record<string, unknown> | undefined {
  try {
    return z.toJSONSchema(schema) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

export async function runAi(
  self: MarkdownObject,
  spec: AiSpec<unknown[], z.ZodType>,
  args: unknown[],
): Promise<unknown> {
  const call = current ?? { method: `${self.type.name}.ai` };
  try {
    return await askProvider(self, spec, args, call.method);
  } catch (error) {
    if (!spec.fallback) throw error;
    call.fallback = error instanceof Error ? error.message : String(error);
    return (spec.fallback as (self: MarkdownObject, ...args: unknown[]) => unknown)(self, ...args);
  }
}

async function askProvider(
  self: MarkdownObject,
  spec: AiSpec<unknown[], z.ZodType>,
  args: unknown[],
  method: string,
): Promise<unknown> {
  const provider = self.context?.ai;
  if (!provider) {
    throw new MethodError(
      "AI_PROVIDER_MISSING",
      `"${method}" needs an AI provider (none is configured).`,
    );
  }
  const request: AiRequest = {
    method,
    type: self.type.name,
    prompt: spec.prompt(self, ...args),
    object: { path: self.filePath ?? self.path, title: self.title },
  };
  if (self.id) request.object.id = self.id;
  if (spec.system)
    request.system = typeof spec.system === "function" ? spec.system(self) : spec.system;
  if (spec.maxTokens !== undefined) request.maxTokens = spec.maxTokens;
  const output = jsonSchema(spec.output);
  if (output) request.output = output;

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = spec.timeoutMs
    ? new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(
            new MethodError(
              "AI_TIMEOUT",
              `"${method}" exceeded its budget of ${spec.timeoutMs} ms.`,
            ),
          );
        }, spec.timeoutMs);
      })
    : undefined;
  try {
    const pending = provider.complete(request, controller.signal);
    const raw = await (timeout ? Promise.race([pending, timeout]) : pending);
    const parsed = spec.output.safeParse(parseAiOutput(raw));
    if (!parsed.success) {
      throw new MethodError(
        "AI_INVALID_OUTPUT",
        `The answer to "${method}" breaks its contract: ${parsed.error.issues
          .map((i) => `${i.path.join(".") || "output"}: ${i.message}`)
          .join("; ")}`,
      );
    }
    return parsed.data;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
