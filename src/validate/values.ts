/**
 * Checks a value against a field contract. References (`ref`) and files (`file`) cannot be
 * checked on a document alone: they are collected for the hierarchy pass.
 */
import { stableStringify } from "../digest.ts";
import type { Diagnostic, FieldSpec, Level } from "../types.ts";

export interface DeferredCheck {
  /** Dotted path of the value (`sources[0].ref`). */
  field: string;
  value: string;
  /** `ref`: accepted target type ids (any when empty). */
  to: readonly string[];
  level: Level;
  origin?: string;
}

export interface ValueCheck {
  diagnostics: Diagnostic[];
  refs: DeferredCheck[];
  files: DeferredCheck[];
}

export function emptyCheck(): ValueCheck {
  return { diagnostics: [], refs: [], files: [] };
}

export interface ValueContext {
  path?: string;
  type?: string;
  origin?: string;
  level?: Level;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i;

function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "a list";
  if (value instanceof Date) return "a date object";
  if (typeof value === "object") return "a mapping";
  return JSON.stringify(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date)
  );
}

function validDate(text: string): boolean {
  const [y, m, d] = text.slice(0, 10).split("-").map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d!));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m! - 1 && date.getUTCDate() === d;
}

/** Scalar text of a value written by YAML (numbers and booleans are read as text). */
export function scalarText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

export function checkValue(
  spec: FieldSpec & { origin?: string },
  value: unknown,
  field: string,
  out: ValueCheck,
  ctx: ValueContext = {},
): void {
  const level: Level = spec.level ?? ctx.level ?? "error";
  const origin = spec.origin ?? ctx.origin;
  const push = (code: string, message: string): void => {
    const d: Diagnostic = { level, code, message, field };
    if (ctx.path) d.path = ctx.path;
    if (ctx.type) d.type = ctx.type;
    if (origin) d.origin = origin;
    out.diagnostics.push(d);
  };
  const wrong = (expected: string): void =>
    push("INVALID_FIELD_TYPE", `"${field}" must be ${expected}, got ${describe(value)}.`);
  const sub: ValueContext = { ...ctx, level };
  if (origin) sub.origin = origin;

  switch (spec.type) {
    case "any":
      return;
    case "string": {
      const text = scalarText(value);
      if (text === undefined) return wrong("a string");
      if (spec.pattern && !new RegExp(spec.pattern, "u").test(text)) {
        push(
          "PATTERN_MISMATCH",
          `"${field}" (${JSON.stringify(text)}) does not match ${spec.pattern}.`,
        );
      }
      if (spec.minLength !== undefined && text.length < spec.minLength) {
        push("INVALID_LENGTH", `"${field}" is shorter than ${spec.minLength} characters.`);
      }
      if (spec.maxLength !== undefined && text.length > spec.maxLength) {
        push("INVALID_LENGTH", `"${field}" is longer than ${spec.maxLength} characters.`);
      }
      return;
    }
    case "number":
    case "integer": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return wrong(spec.type === "integer" ? "an integer" : "a number");
      }
      if (spec.type === "integer" && !Number.isInteger(value)) return wrong("an integer");
      if (spec.min !== undefined && value < spec.min) {
        push("OUT_OF_RANGE", `"${field}" (${value}) is below the minimum ${spec.min}.`);
      }
      if (spec.max !== undefined && value > spec.max) {
        push("OUT_OF_RANGE", `"${field}" (${value}) is above the maximum ${spec.max}.`);
      }
      return;
    }
    case "boolean":
      if (typeof value !== "boolean") wrong("true or false");
      return;
    case "date": {
      if (value instanceof Date) return;
      const text = scalarText(value);
      if (text === undefined || !DATE_RE.test(text) || !validDate(text)) {
        wrong("a date (YYYY-MM-DD)");
      }
      return;
    }
    case "datetime": {
      if (value instanceof Date) return;
      const text = typeof value === "string" ? value : undefined;
      if (
        text === undefined ||
        !DATETIME_RE.test(text) ||
        !validDate(text) ||
        Number.isNaN(Date.parse(text.replace(" ", "T")))
      ) {
        wrong("a date and time (ISO 8601, e.g. 2026-12-07T09:30:00Z)");
      }
      return;
    }
    case "url": {
      const text = typeof value === "string" ? value : undefined;
      let ok = false;
      if (text !== undefined && /^[a-z][a-z0-9+.-]*:/i.test(text)) {
        try {
          new URL(text);
          ok = true;
        } catch {
          ok = false;
        }
      }
      if (!ok) wrong("an absolute URL");
      return;
    }
    case "enum": {
      const allowed = spec.enum ?? [];
      if (!allowed.some((a) => a === value)) {
        push(
          "INVALID_ENUM_VALUE",
          `"${field}" must be one of ${allowed.map((a) => JSON.stringify(a)).join(", ")}, got ${describe(value)}.`,
        );
      }
      return;
    }
    case "list": {
      if (!Array.isArray(value)) return wrong("a list");
      if (spec.minItems !== undefined && value.length < spec.minItems) {
        push(
          "TOO_FEW_ITEMS",
          `"${field}" needs at least ${spec.minItems} item(s), got ${value.length}.`,
        );
      }
      if (spec.maxItems !== undefined && value.length > spec.maxItems) {
        push(
          "TOO_MANY_ITEMS",
          `"${field}" accepts at most ${spec.maxItems} item(s), got ${value.length}.`,
        );
      }
      if (spec.unique) {
        const seen = new Set<string>();
        for (const item of value) {
          const key = stableStringify(item);
          if (seen.has(key)) push("DUPLICATE_ITEM", `"${field}" contains ${describe(item)} twice.`);
          seen.add(key);
        }
      }
      if (spec.items) {
        value.forEach((item, i) => checkValue(spec.items!, item, `${field}[${i}]`, out, sub));
      }
      return;
    }
    case "object": {
      if (!isRecord(value)) return wrong("a mapping");
      for (const name of spec.required ?? []) {
        if (value[name] === undefined || value[name] === null || value[name] === "") {
          push("MISSING_FIELD", `"${field}.${name}" is required.`);
        }
      }
      for (const [key, v] of Object.entries(value)) {
        const f = spec.fields?.[key];
        if (f) checkValue(f, v, `${field}.${key}`, out, sub);
        else if (spec.additional === false)
          push("UNKNOWN_FIELD", `"${field}.${key}" is not allowed.`);
      }
      return;
    }
    case "map": {
      if (!isRecord(value)) return wrong("a mapping");
      if (spec.values) {
        for (const [key, v] of Object.entries(value)) {
          checkValue(spec.values, v, `${field}.${key}`, out, sub);
        }
      }
      return;
    }
    case "ref":
    case "file": {
      const text = scalarText(value)?.trim();
      if (!text) return wrong(spec.type === "ref" ? "an identifier" : "a relative file path");
      const deferred: DeferredCheck = { field, value: text, to: spec.to ?? [], level };
      if (origin) deferred.origin = origin;
      (spec.type === "ref" ? out.refs : out.files).push(deferred);
      return;
    }
  }
}
