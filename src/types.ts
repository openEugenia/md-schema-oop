/** Diagnostics shared by every stage: schema definition, loading, validation, method calls. */

export type Level = "error" | "warning";

/** Layout of a document: a folder with an `index.md`, a single `.md` file, or either. */
export type Layout = "folder" | "file" | "any";

/** A problem found while defining a schema, loading, validating or running. */
export interface Diagnostic {
  level: Level;
  code: string;
  message: string;
  /** Path of the document concerned. */
  path?: string;
  /** Type of the document. */
  type?: string;
  /** Field (dotted path) or section concerned. */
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

/** Error carrying diagnostics (schema definition, method calls). */
export class SchemaError extends Error {
  readonly diagnostics: Diagnostic[];
  constructor(message: string, diagnostics: Diagnostic[] = []) {
    super(message);
    this.name = "SchemaError";
    this.diagnostics = diagnostics;
  }
}
