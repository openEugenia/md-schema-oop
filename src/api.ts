/** The entry points: validate a hierarchy or a document, instantiate a document as an object. */
import type { z } from "zod";
import {
  loadHierarchy,
  type FileSource,
  type Hierarchy,
  type LoadOptions,
} from "./hierarchy/load.ts";
import { validateHierarchy } from "./hierarchy/validate.ts";
import { parseMarkdownDocument, type MarkdownDocumentData } from "./markdown/document.ts";
import { bindMethods, MarkdownObject } from "./objects/markdown-object.ts";
import type { AiProvider, MethodTrace } from "./objects/methods.ts";
import { schemaOf, type Schema } from "./schema/define.ts";
import type { DocType } from "./schema/meta.ts";
import { report, type ValidationReport } from "./types.ts";
import { checkDocument, type DocumentInput } from "./validate/document.ts";

export interface HierarchyResult {
  hierarchy: Hierarchy;
  report: ValidationReport;
}

/** Loads a file source with a schema, then validates it. */
export async function validate(
  schema: Schema,
  source: FileSource,
  options: LoadOptions = {},
): Promise<HierarchyResult> {
  const hierarchy = await loadHierarchy(schema, source, options);
  const result = validateHierarchy(hierarchy);
  return {
    hierarchy,
    report: schema.diagnostics.length
      ? report([...schema.diagnostics, ...result.diagnostics])
      : result,
  };
}

function input(doc: MarkdownDocumentData | string): DocumentInput {
  return typeof doc === "string" ? parseMarkdownDocument(doc) : doc;
}

/**
 * Validates one document against a type (frontmatter and content). References and files need
 * the hierarchy: `validate` checks them.
 */
export function validateDocument(
  type: DocType,
  doc: MarkdownDocumentData | string,
  schema?: Schema,
): ValidationReport {
  const s = schema ?? schemaOf(type);
  return report(checkDocument(s.type(type), input(doc), s));
}

export interface InstantiateOptions {
  schema?: Schema;
  ai?: AiProvider;
  onTrace?: (trace: MethodTrace) => void;
}

/** A typed object for one document, outside any hierarchy, with its methods bound. */
export function instantiate<T extends DocType>(
  type: T,
  doc: MarkdownDocumentData | string,
  options: InstantiateOptions = {},
): MarkdownObject<z.infer<T>> {
  const schema = options.schema ?? schemaOf(type);
  const document =
    typeof doc === "string" ? parseMarkdownDocument(doc) : { hasFrontmatter: true, ...doc };
  const object = new MarkdownObject({
    type: schema.type(type),
    form: "file",
    path: document.filePath,
    filePath: document.filePath,
    document,
    context: {
      get: () => undefined,
      identity: schema.identity,
      ...(options.ai ? { ai: options.ai } : {}),
      ...(options.onTrace ? { onTrace: options.onTrace } : {}),
    },
  });
  bindMethods(object);
  return object as MarkdownObject<z.infer<T>>;
}
