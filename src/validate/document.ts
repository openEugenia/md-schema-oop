/**
 * Document pass: the frontmatter against the Zod schemas of the type and of all its ancestors
 * (a subtype narrows its parents, never widens them), then the content contracts.
 */
import type { z } from "zod";
import {
  analyzeContent,
  type ContentAnalysis,
  type MarkdownDocumentData,
} from "../markdown/document.ts";
import { withContext, type CheckContext } from "../schema/context.ts";
import { fieldSchemas, type Schema, type TypeInfo } from "../schema/define.ts";
import { asZod, fieldMeta } from "../schema/meta.ts";
import type { Diagnostic, Level } from "../types.ts";

export interface DocumentInput extends MarkdownDocumentData {
  hasFrontmatter?: boolean;
  error?: string;
}

/** What a content contract (`md.content`) is checked against. */
export interface ContentView {
  /** Text before the first section (a leading `#` title is skipped). */
  lead: string;
  /** Texts of the `##` headings, in order. */
  headings: string[];
  /** Bodies of the `##` sections by heading; aliases are filled under their main heading. */
  sections: Record<string, string>;
  /** The whole body. */
  text: string;
}

export function contentView(
  analysis: ContentAnalysis,
  text: string,
  aliases: Readonly<Record<string, readonly string[]>> = {},
): ContentView {
  const headings = analysis.headings.filter((h) => h.depth === 2).map((h) => h.text);
  const sections: Record<string, string> = {};
  for (const heading of headings) {
    if (!(heading in sections)) sections[heading] = analysis.sections.get(heading) ?? "";
  }
  for (const [main, spellings] of Object.entries(aliases)) {
    if (main in sections) continue;
    const found = spellings.find((s) => s in sections);
    if (found) sections[main] = sections[found]!;
  }
  return { lead: analysis.lead, headings, sections, text };
}

function formatPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>(
    (out, key) =>
      typeof key === "number" ? `${out}[${key}]` : out ? `${out}.${String(key)}` : String(key),
    "",
  );
}

function valueAt(value: unknown, path: readonly PropertyKey[]): unknown {
  return path.reduce<unknown>(
    (v, key) => (v && typeof v === "object" ? (v as Record<PropertyKey, unknown>)[key] : undefined),
    value,
  );
}

const DEFAULT_MESSAGE = /^(Invalid input|Too small|Too big|Invalid option|Invalid string)/;

/** Diagnostic of a Zod issue on the frontmatter. */
function fieldDiagnostic(
  issue: z.core.$ZodIssue,
  frontmatter: Record<string, unknown>,
  type: TypeInfo,
  origin: string,
  path: string,
): Diagnostic {
  const field = formatPath(issue.path);
  const params = (issue as { params?: { mdCode?: string; level?: Level } }).params;
  const top = typeof issue.path[0] === "string" ? issue.path[0] : undefined;
  const fieldLevel = top
    ? fieldSchemas(type, top)
        .map((s) => fieldMeta(s)?.level)
        .find(Boolean)
    : undefined;
  const level: Level = params?.level ?? fieldLevel ?? "error";
  let code: string;
  let message: string;
  if (params?.mdCode) {
    code = params.mdCode;
    message = `"${field}" ${issue.message}`;
  } else if (issue.code === "invalid_type" && valueAt(frontmatter, issue.path) === undefined) {
    code = "MISSING_FIELD";
    message = `The field "${field}" is required.`;
  } else {
    code =
      issue.code === "invalid_type" || issue.code === "invalid_union"
        ? "INVALID_FIELD_TYPE"
        : issue.code === "invalid_value"
          ? "INVALID_VALUE"
          : issue.code === "invalid_format"
            ? "INVALID_FORMAT"
            : issue.code === "too_small" || issue.code === "too_big"
              ? "OUT_OF_RANGE"
              : issue.code === "unrecognized_keys"
                ? "UNKNOWN_FIELD"
                : "INVALID_FIELD";
    message = field ? `"${field}": ${issue.message}` : issue.message;
  }
  const d: Diagnostic = { level, code, message, path, type: type.name, origin };
  if (field) d.field = field;
  return d;
}

/** Diagnostic of a Zod issue on the content view. */
function contentDiagnostic(
  issue: z.core.$ZodIssue,
  view: ContentView,
  type: TypeInfo,
  origin: string,
  level: Level,
  path: string,
): Diagnostic {
  const [area, key] = issue.path;
  const custom = !DEFAULT_MESSAGE.test(issue.message);
  let code = "INVALID_CONTENT";
  let message = issue.message;
  if (area === "lead") {
    code = "MISSING_LEAD";
    if (!custom)
      message = view.lead
        ? `The lead text: ${issue.message}`
        : "The document has no lead text before its first section.";
  } else if (area === "sections" && typeof key === "string") {
    if (view.sections[key] === undefined) {
      code = "MISSING_SECTION";
      message = custom ? issue.message : `The section "## ${key}" is missing.`;
    } else message = `The section "## ${key}": ${issue.message}`;
  } else if (area === "headings" && typeof key === "number") {
    code = "HEADING_PATTERN";
    message = `The section "${view.headings[key]}": ${issue.message}`;
  }
  const d: Diagnostic = { level, code, message, path, type: type.name, origin };
  const field = formatPath(issue.path);
  if (field) d.field = field;
  return d;
}

/**
 * Checks a document against its type. With a context (the hierarchy pass), `ref()` and
 * `file()` fields are resolved too.
 */
export function checkDocument(
  type: TypeInfo,
  doc: DocumentInput,
  schema: Pick<Schema, "identity" | "discriminatorKey">,
  analysis: ContentAnalysis = analyzeContent(doc.content),
  context?: CheckContext,
): Diagnostic[] {
  const out: Diagnostic[] = [];
  const path = doc.filePath;
  const push = (
    level: Level,
    code: string,
    message: string,
    extra: Partial<Diagnostic> = {},
  ): void => {
    out.push({ level, code, message, path, type: type.name, ...extra });
  };
  if (!type.isConcrete) {
    push(
      "error",
      "ABSTRACT_TYPE",
      `"${type.name}" is ${type.isInterface ? "an interface" : "abstract"}: a document must have a concrete type.`,
    );
  }
  const generic = [...type.ancestry].reverse();
  const parse = (s: { safeParse(v: unknown): z.ZodSafeParseResult<unknown> }, value: unknown) =>
    context ? withContext(context, () => s.safeParse(value)) : s.safeParse(value);

  if (doc.error) {
    push("error", "INVALID_FRONTMATTER", doc.error);
  } else if (
    doc.hasFrontmatter === false &&
    generic.some((t) => !asZod(t.schema).safeParse({}).success)
  ) {
    push("error", "MISSING_FRONTMATTER", "The document has no YAML frontmatter.");
  } else {
    const seen = new Set<string>();
    for (const t of generic) {
      const result = parse(asZod(t.schema), doc.frontmatter);
      if (result.success) continue;
      for (const issue of result.error.issues) {
        const d = fieldDiagnostic(issue, doc.frontmatter, type, t.name, path);
        const key = `${d.field}|${d.code}|${issue.message}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(d);
      }
    }
    for (const { name, origin } of type.recommended) {
      const value = doc.frontmatter[name];
      if (
        value === undefined ||
        value === null ||
        value === "" ||
        (Array.isArray(value) && value.length === 0)
      ) {
        push("warning", "RECOMMENDED_FIELD", `The field "${name}" is recommended.`, {
          field: name,
          origin,
        });
      }
    }
    if (!type.additional) {
      for (const key of Object.keys(doc.frontmatter)) {
        if (
          !type.fieldNames.has(key) &&
          key !== schema.discriminatorKey &&
          key !== schema.identity
        ) {
          push("error", "UNKNOWN_FIELD", `The field "${key}" is not declared by "${type.name}".`, {
            field: key,
          });
        }
      }
    }
  }

  if (type.content.length > 0) {
    const view = contentView(analysis, doc.content, type.aliases);
    const seen = new Set<string>();
    for (const c of type.content) {
      const result = parse(c.schema, view);
      if (result.success) continue;
      for (const issue of result.error.issues) {
        const d = contentDiagnostic(issue, view, type, c.origin, c.level, path);
        const key = `${d.field}|${d.code}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(d);
      }
    }
  }
  return out;
}
