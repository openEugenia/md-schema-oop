import {
  memorySource,
  validate,
  type Diagnostic,
  type LoadOptions,
  type Schema,
} from "../src/index.ts";

/** Loads and validates files held in memory. */
export function validateFiles(
  schema: Schema,
  files: Record<string, string>,
  options: LoadOptions = {},
) {
  return validate(schema, memorySource(files), options);
}

export function codes(diagnostics: readonly Diagnostic[]): string[] {
  return diagnostics.map((d) => d.code);
}

/** A Markdown document with a YAML frontmatter. */
export function md(frontmatter: string, body = ""): string {
  return `---\n${frontmatter.trim()}\n---\n\n${body}`;
}

/** The error thrown by `run`. */
export function thrown(run: () => unknown): Error & { diagnostics?: Diagnostic[] } {
  try {
    run();
  } catch (error) {
    return error as Error & { diagnostics?: Diagnostic[] };
  }
  throw new Error("Nothing was thrown.");
}
