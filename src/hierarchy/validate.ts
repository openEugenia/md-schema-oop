/**
 * Hierarchy pass: every document against its type, then what needs the whole tree —
 * references, files, internal links, cardinality of children, and the declarative rules
 * (ancestors, acyclic, unique).
 */
import { stableStringify } from "../digest.ts";
import type { MarkdownObject } from "../objects/markdown-object.ts";
import { dirname, joinPath, normalizePath } from "../paths.ts";
import type { ResolvedRule } from "../schema/registry.ts";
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

function label(o: MarkdownObject): string {
  return o.filePath ?? (o.path || "/");
}

export function validateHierarchy(hierarchy: Hierarchy): ValidationReport {
  const { schema, files } = hierarchy;
  const { module, registry } = schema;
  const diagnostics: Diagnostic[] = [...hierarchy.diagnostics];
  const push = (
    o: MarkdownObject,
    level: Level,
    code: string,
    message: string,
    extra: Partial<Diagnostic> = {},
  ): void => {
    diagnostics.push({ level, code, message, path: label(o), type: o.type.label, ...extra });
  };

  for (const object of hierarchy.objects) {
    // 1. The document itself.
    if (object.form !== "virtual" && object.document) {
      const check = checkDocument(object.type, object.document, module, object.analysis);
      diagnostics.push(...check.diagnostics);
      for (const ref of check.refs) {
        const target = hierarchy.get(ref.value);
        const extra: Partial<Diagnostic> = { field: ref.field };
        if (ref.origin) extra.origin = ref.origin;
        if (!target) {
          push(
            object,
            ref.level,
            "UNKNOWN_REF",
            `"${ref.field}" refers to an unknown document "${ref.value}".`,
            extra,
          );
          continue;
        }
        const accepted = ref.to.map((id) => registry.get(id)).filter((t) => t !== undefined);
        if (accepted.length > 0 && !accepted.some((t) => target.is(t))) {
          push(
            object,
            ref.level,
            "INVALID_REF_TYPE",
            `"${ref.field}" refers to "${target.title}", a "${target.type.label}" (expected ${accepted.map((t) => t.label).join(" or ")}).`,
            extra,
          );
        }
      }
      for (const file of check.files) {
        const path = normalizePath(joinPath(object.dir, file.value));
        if (!files.has(path)) {
          push(
            object,
            file.level,
            "FILE_NOT_FOUND",
            `"${file.field}" names the file "${file.value}", which cannot be found.`,
            { field: file.field },
          );
        }
      }

      // 2. Internal links.
      for (const link of object.links) {
        const target = resolveLink(object.filePath ?? joinPath(object.dir, "index.md"), link.url);
        if (!target) continue;
        const linked = hierarchy.at(target.path);
        const exists = linked !== undefined || files.has(target.path);
        if (!exists) {
          if (module.brokenLinks !== "ignore") {
            push(
              object,
              module.brokenLinks,
              "BROKEN_LINK",
              `Broken link to "${link.url}" (line ${link.line}).`,
            );
          }
          continue;
        }
        if (link.kind === "image") continue;
        for (const rule of object.type.links) {
          if (rule.forbidSelfLink && linked === object) {
            push(
              object,
              rule.level,
              "SELF_LINK_FORBIDDEN",
              rule.message ?? `The document links to itself (line ${link.line}).`,
              { origin: rule.origin },
            );
          }
          if (rule.targetTypes && !(linked && rule.targetTypes.some((t) => linked.is(t)))) {
            push(
              object,
              rule.level,
              "INVALID_LINK_TARGET_TYPE",
              rule.message ??
                `The link to "${link.url}" (line ${link.line}) must point to ${rule.targetTypes.map((t) => t.label).join(" or ")}${linked ? `, not to a "${linked.type.label}"` : ""}.`,
              { origin: rule.origin },
            );
          }
        }
      }
    }

    // 3. Cardinality of the children, per position.
    for (const slot of object.type.children) {
      const count = object.children.filter((c) => c.slot === slot).length;
      const where = `"${slot.pattern}" (${slot.types.map((t) => t.label).join(", ")})`;
      if (slot.minItems !== undefined && count < slot.minItems) {
        push(
          object,
          "error",
          "MIN_CHILDREN_NOT_MET",
          `Expected at least ${slot.minItems} child(ren) at ${where}, found ${count}.`,
          { origin: slot.origin },
        );
      }
      if (slot.maxItems !== undefined && count > slot.maxItems) {
        push(
          object,
          "error",
          "MAX_CHILDREN_EXCEEDED",
          `Expected at most ${slot.maxItems} child(ren) at ${where}, found ${count}.`,
          { origin: slot.origin },
        );
      }
    }

    // 4. Ancestor constraints.
    if (object.form === "virtual") continue;
    for (const rule of object.type.rules) {
      if (rule.rule !== "ancestors") continue;
      if (stableStringify(object.frontmatter[rule.field]) !== stableStringify(rule.when)) continue;
      const offending = object
        .ancestors()
        .reverse()
        .find(
          (a) =>
            a.type.frontmatter.fields[rule.field] &&
            stableStringify(a.get(rule.field)) !== stableStringify(rule.expect),
        );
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
  const groups = new Map<string, { rule: ResolvedRule; objects: MarkdownObject[] }>();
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
        const key = `${scope}|${stableStringify(value)}`;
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
      for (const cycle of findCycles(objects, rule.field)) {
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

/** Cycles of the graph `object → resolve(field)` restricted to `objects` (each reported once). */
export function findCycles(objects: readonly MarkdownObject[], field: string): MarkdownObject[][] {
  const inGraph = new Set(objects);
  const state = new Map<MarkdownObject, "visiting" | "done">();
  const stack: MarkdownObject[] = [];
  const cycles: MarkdownObject[][] = [];
  const visit = (o: MarkdownObject): void => {
    state.set(o, "visiting");
    stack.push(o);
    for (const next of o.resolveAll(field)) {
      if (!inGraph.has(next)) continue;
      const s = state.get(next);
      if (s === "visiting") cycles.push(stack.slice(stack.indexOf(next)));
      else if (s === undefined) visit(next);
    }
    stack.pop();
    state.set(o, "done");
  };
  for (const o of objects) if (!state.has(o)) visit(o);
  return cycles;
}
