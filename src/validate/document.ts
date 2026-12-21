/** Document pass: frontmatter, lead text and section headings of one document. */
import {
  analyzeContent,
  normalizeHeading,
  type ContentAnalysis,
  type MarkdownDocumentData,
} from "../markdown/document.ts";
import type { ResolvedType } from "../schema/registry.ts";
import type { Diagnostic, Level, SchemaModule } from "../types.ts";
import { checkValue, emptyCheck, type ValueCheck } from "./values.ts";

export interface DocumentInput extends MarkdownDocumentData {
  hasFrontmatter?: boolean;
  error?: string;
}

export interface DocumentCheck extends ValueCheck {
  analysis: ContentAnalysis;
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

/**
 * Checks a document against its (merged) type. `module` gives the conventions of the
 * hierarchy: the discriminator and identity keys are always allowed in the frontmatter.
 */
export function checkDocument(
  type: ResolvedType,
  doc: DocumentInput,
  module: Pick<SchemaModule, "discriminatorKey" | "identity">,
  analysis: ContentAnalysis = analyzeContent(doc.content),
): DocumentCheck {
  const out: DocumentCheck = { ...emptyCheck(), analysis };
  const path = doc.filePath;
  const push = (
    level: Level,
    code: string,
    message: string,
    extra: Partial<Diagnostic> = {},
  ): void => {
    out.diagnostics.push({ level, code, message, path, type: type.label, ...extra });
  };

  if (!type.isConcrete) {
    push(
      "error",
      "ABSTRACT_TYPE",
      `"${type.label}" is ${type.isInterface ? "an interface" : "abstract"}: a document must have a concrete type.`,
    );
  }
  const fm = type.frontmatter;
  if (doc.error) {
    push("error", "INVALID_FRONTMATTER", doc.error);
  } else if (doc.hasFrontmatter === false && fm.required.length > 0) {
    push(
      "error",
      "MISSING_FRONTMATTER",
      `The document has no YAML frontmatter (${fm.required.map((r) => r.name).join(", ")} required).`,
    );
  } else {
    for (const { name, origin } of fm.required) {
      if (isEmpty(doc.frontmatter[name])) {
        push(
          fm.fields[name]?.level ?? "error",
          "MISSING_FIELD",
          `The field "${name}" is required.`,
          { field: name, origin },
        );
      }
    }
    for (const { name, origin } of fm.recommended) {
      if (isEmpty(doc.frontmatter[name])) {
        push("warning", "RECOMMENDED_FIELD", `The field "${name}" is recommended.`, {
          field: name,
          origin,
        });
      }
    }
  }
  for (const [key, value] of Object.entries(doc.frontmatter)) {
    const spec = fm.fields[key];
    if (spec) {
      if (value === null || value === undefined) continue;
      checkValue(spec, value, key, out, { path, type: type.label });
    } else if (!fm.additional && key !== module.discriminatorKey && key !== module.identity) {
      push("error", "UNKNOWN_FIELD", `The field "${key}" is not declared by "${type.label}".`, {
        field: key,
      });
    }
  }

  const { lead, headings } = type.content;
  if (lead?.required && analysis.lead.trim() === "") {
    push(
      lead.level ?? "error",
      "MISSING_LEAD",
      lead.message ?? "The document has no lead text before its first section.",
      { origin: lead.origin },
    );
  }
  const sectionHeadings = analysis.headings.filter((h) => h.depth === headings.depth);
  const present = new Set(sectionHeadings.map((h) => normalizeHeading(h.text)));
  for (const { heading, aliases, origin } of headings.required) {
    const names = [heading, ...aliases].map(normalizeHeading);
    if (!names.some((n) => present.has(n))) {
      push(
        headings.level ?? "error",
        "MISSING_HEADING",
        `The section "${"#".repeat(headings.depth)} ${heading}" is missing.`,
        { origin },
      );
    }
  }
  if (headings.pattern) {
    const re = new RegExp(headings.pattern, "u");
    for (const h of sectionHeadings) {
      if (!re.test(h.text)) {
        push(
          headings.level ?? "error",
          "HEADING_PATTERN",
          `The section "${h.text}" (line ${h.line}) does not match ${headings.pattern}.`,
          headings.origin ? { origin: headings.origin } : {},
        );
      }
    }
  }
  return out;
}
