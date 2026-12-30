/**
 * Hierarchy pass: every document against its type (with references and files resolved), then
 * what needs the whole tree — internal links, cardinality of children, and the declarative
 * rules (ancestors, acyclic, unique).
 */
import type { MarkdownObject } from "../objects/markdown-object.ts";
import { dirname, joinPath, normalizePath } from "../paths.ts";
import type { TypeInfo } from "../schema/define.ts";
import { findCyclesIn, type RuleDef } from "../schema/meta.ts";
import { report, type Diagnostic, type Level, type ValidationReport } from "../types.ts";
import { checkDocument } from "../validate/document.ts";
import type { Hierarchy } from "./load.ts";

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

/** Target of a relative link written in `fromFile`; `null` for external links and anchors. */
export function resolveLink(fromFile: string, url: string): { path: string; hash: string } | null {
  const trimmed = url.trim();
  if (
    !trimmed ||
    SCHEME_RE.test(trimmed) ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("/")
  ) {
    return null;
  }
  const hashAt = trimmed.indexOf("#");
  let pathPart = hashAt >= 0 ? trimmed.slice(0, hashAt) : trimmed;
  const hash = hashAt >= 0 ? trimmed.slice(hashAt) : "";
  const queryAt = pathPart.indexOf("?");
  if (queryAt >= 0) pathPart = pathPart.slice(0, queryAt);
  let decoded = pathPart;
  try {
    decoded = decodeURI(pathPart);
  } catch {
    // keep the raw destination
  }
  const target = normalizePath(joinPath(dirname(fromFile), decoded));
  if (target.startsWith("..")) return null;
  return { path: target, hash };
}

/** Documents an object links to (internal links that resolve to a document). */
export function linkedDocuments(hierarchy: Hierarchy, object: MarkdownObject): MarkdownObject[] {
  const out = new Set<MarkdownObject>();
  for (const link of object.links) {
    const target = resolveLink(object.filePath ?? joinPath(object.dir, "index.md"), link.url);
    const linked = target ? hierarchy.at(target.path) : undefined;
    if (linked && linked !== object) out.add(linked);
  }
  return [...out];
}

function label(o: MarkdownObject): string {
  return o.filePath ?? (o.path || "/");
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function validateHierarchy(hierarchy: Hierarchy): ValidationReport {
  const { schema, files } = hierarchy;
  const diagnostics: Diagnostic[] = [...hierarchy.diagnostics];
  const push = (
    o: MarkdownObject,
    level: Level,
    code: string,
    message: string,
    extra: Partial<Diagnostic> = {},
  ): void => {
    diagnostics.push({ level, code, message, path: label(o), type: o.type.name, ...extra });
  };
  const isA = (o: MarkdownObject, types: readonly TypeInfo[]): boolean =>
    types.some((t) => o.is(t));

  for (const object of hierarchy.objects) {
    // 1. The document itself, with its references and files.
    if (object.form !== "virtual" && object.document) {
      diagnostics.push(
        ...checkDocument(object.type, object.document, schema, object.analysis, {
          lookup: (id) => hierarchy.get(id),
          fileExists: (relative) => files.has(normalizePath(joinPath(object.dir, relative))),
        }),
      );

      // 2. Internal links.
      for (const link of object.links) {
        const target = resolveLink(object.filePath ?? joinPath(object.dir, "index.md"), link.url);
        if (!target) continue;
        const linked = hierarchy.at(target.path);
        if (!linked && !files.has(target.path)) {
          if (schema.brokenLinks !== "ignore") {
            push(
              object,
              schema.brokenLinks,
              "BROKEN_LINK",
              `Broken link to "${link.url}" (line ${link.line}).`,
            );
          }
          continue;
        }
        if (link.kind === "image") continue;
        for (const rule of object.type.links) {
          if (rule.forbidSelf && linked === object) {
            push(
              object,
              rule.level,
              "SELF_LINK_FORBIDDEN",
              rule.message ?? `The document links to itself (line ${link.line}).`,
              { origin: rule.origin },
            );
          }
          if (rule.targets && !(linked && isA(linked, rule.targets))) {
            push(
              object,
              rule.level,
              "INVALID_LINK_TARGET_TYPE",
              rule.message ??
                `The link to "${link.url}" (line ${link.line}) must point to ${rule.targets.map((t) => t.name).join(" or ")}${linked ? `, not to a "${linked.type.name}"` : ""}.`,
              { origin: rule.origin },
            );
          }
        }
      }
    }

    // 3. Cardinality of the children, per position.
    for (const slot of object.type.children) {
      const count = object.children.filter((c) => c.slot === slot).length;
      const where = `"${slot.pattern}" (${slot.types.map((t) => t.name).join(", ")})`;
      if (slot.min !== undefined && count < slot.min) {
        push(
          object,
          "error",
          "MIN_CHILDREN_NOT_MET",
          `Expected at least ${slot.min} child(ren) at ${where}, found ${count}.`,
          { origin: slot.origin },
        );
      }
      if (slot.max !== undefined && count > slot.max) {
        push(
          object,
          "error",
          "MAX_CHILDREN_EXCEEDED",
          `Expected at most ${slot.max} child(ren) at ${where}, found ${count}.`,
          { origin: slot.origin },
        );
      }
    }

    // 4. Ancestor constraints.
    if (object.form === "virtual") continue;
    for (const rule of object.type.rules) {
      if (rule.rule !== "ancestors") continue;
      if (!same(object.frontmatter[rule.field], rule.when)) continue;
      const offending = object
        .ancestors()
        .reverse()
        .find((a) => a.type.fieldNames.has(rule.field) && !same(a.get(rule.field), rule.expect));
      if (offending) {
        push(
          object,
          rule.level ?? "error",
          "ANCESTOR_CONSTRAINT",
          rule.message ??
            `"${object.title}" has ${rule.field} = ${JSON.stringify(rule.when)}, but its ancestor "${offending.title}" has ${rule.field} = ${JSON.stringify(offending.get(rule.field))}.`,
          { field: rule.field, origin: rule.origin },
        );
      }
    }
  }

  // 5. Rules over groups of documents (by declaring type and field).
  const groups = new Map<
    string,
    { rule: RuleDef & { origin: string }; objects: MarkdownObject[] }
  >();
  for (const object of hierarchy.objects) {
    if (object.form === "virtual") continue;
    for (const rule of object.type.rules) {
      if (rule.rule === "ancestors") continue;
      const key = `${rule.rule}|${rule.origin}|${rule.field}|${rule.rule === "unique" ? rule.scope : ""}`;
      const group = groups.get(key) ?? { rule, objects: [] };
      group.objects.push(object);
      groups.set(key, group);
    }
  }
  for (const { rule, objects } of groups.values()) {
    if (rule.rule === "unique") {
      const buckets = new Map<string, MarkdownObject[]>();
      for (const o of objects) {
        const value = o.get(rule.field);
        if (value === undefined || value === null || value === "") continue;
        const scope = rule.scope === "global" ? "" : (o.parent?.path ?? "");
        const key = `${scope}|${JSON.stringify(value)}`;
        buckets.set(key, [...(buckets.get(key) ?? []), o]);
      }
      for (const list of buckets.values()) {
        for (const o of list.slice(1)) {
          push(
            o,
            rule.level ?? "error",
            "NOT_UNIQUE",
            rule.message ??
              `"${rule.field}" = ${JSON.stringify(o.get(rule.field))} is already used by "${label(list[0]!)}".`,
            { field: rule.field, origin: rule.origin },
          );
        }
      }
    } else if (rule.rule === "acyclic") {
      for (const cycle of findCyclesIn(objects, rule.field)) {
        const first = cycle[0]!;
        push(
          first,
          rule.level ?? "error",
          "CYCLE_DETECTED",
          rule.message ??
            `"${rule.field}" forms a cycle: ${[...cycle, first].map((o) => o.title).join(" → ")}.`,
          { field: rule.field, origin: rule.origin },
        );
      }
    }
  }

  return report(diagnostics);
}
