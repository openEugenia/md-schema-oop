/**
 * The context of a validation in progress. Zod parses synchronously: while the hierarchy pass
 * parses a document, `ref()` and `file()` read this context to resolve identifiers and files.
 * Outside it (a single document), they only check the shape of the value.
 */
import type { MarkdownObject } from "../objects/markdown-object.ts";

export interface CheckContext {
  lookup(id: string): MarkdownObject | undefined;
  /** True if a path relative to the document being parsed exists. */
  fileExists(relative: string): boolean;
}

let active: CheckContext | undefined;

export function activeContext(): CheckContext | undefined {
  return active;
}

export function withContext<T>(context: CheckContext, run: () => T): T {
  const previous = active;
  active = context;
  try {
    return run();
  } finally {
    active = previous;
  }
}
