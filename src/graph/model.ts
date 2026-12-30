/**
 * The graph model, with no React dependency: two trees (the documents of a hierarchy, the
 * types of a schema) and the layout of the focus view, after the graph of Eugenia.
 *
 * Around the active card, only its branch from the root, its siblings and its children are
 * shown; the layout is computed (a tree from left to right), never dragged, and the branch of
 * the active card lies on one straight line. Each card has two folded groups: above, what it
 * refers to (documents: references and links; types: parent and interfaces); below, what
 * refers to it (documents: backlinks; types: subtypes and the types that use it).
 */
import type { Hierarchy } from "../hierarchy/load.ts";
import { linkedDocuments } from "../hierarchy/validate.ts";
import { markdownToText } from "../markdown/document.ts";
import type { MarkdownObject } from "../objects/markdown-object.ts";
import {
  describeField,
  fieldSchemas,
  nestedSchemas,
  type Schema,
  type TypeInfo,
} from "../schema/define.ts";
import { fieldMeta, resolveTypes, type MethodKind } from "../schema/meta.ts";
import type { Diagnostic, ValidationReport } from "../types.ts";

export type GraphView = "documents" | "types";

export interface GraphField {
  name: string;
  value: string;
  /** Where the value comes from: written in the document, inherited from an ancestor, a default. */
  source: "declared" | "inherited" | "default";
  /** Types view: the type that declared the field. */
  origin?: string;
}

export interface GraphMethod {
  name: string;
  kind: MethodKind;
  origin: string;
  arity: number;
}

export interface GraphGroup {
  label: string;
  ids: string[];
}

export interface GraphNode {
  id: string;
  title: string;
  /** Type of the document, or kind of the type. */
  subtitle: string;
  /** Name of the type, for colours. */
  tone: string;
  parentId: string | null;
  childIds: string[];
  above: GraphGroup;
  below: GraphGroup;
  errors: number;
  warnings: number;
  diagnostics: Diagnostic[];
  fields: GraphField[];
  excerpt?: string;
  methods: GraphMethod[];
  /** Short facts: path, layout, positions of children, rules… */
  facts: string[];
  /** Documents view: the object, to run its methods. */
  object?: MarkdownObject;
  /** Types view: the type. */
  type?: TypeInfo;
  /** Lowercase text searched by `searchNodes`. */
  search: string;
}

export interface GraphSource {
  view: GraphView;
  rootId: string;
  nodes: Map<string, GraphNode>;
}

function short(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

function show(value: unknown): string {
  if (Array.isArray(value)) return value.map(show).join(", ");
  if (value && typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function methodsOf(type: TypeInfo): GraphMethod[] {
  return Object.values(type.methods).map((m) => ({
    name: m.name,
    kind: m.kind,
    origin: m.origin,
    arity: m.arity,
  }));
}

function counts(diagnostics: readonly Diagnostic[]): { errors: number; warnings: number } {
  return {
    errors: diagnostics.filter((d) => d.level === "error").length,
    warnings: diagnostics.filter((d) => d.level === "warning").length,
  };
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

/** Identifier of a document in the graph: its path (`/` for the root). */
export function documentId(object: MarkdownObject): string {
  return object.path || "/";
}

export function documentGraph(hierarchy: Hierarchy, report?: ValidationReport): GraphSource {
  const nodes = new Map<string, GraphNode>();
  const byPath = new Map<string, Diagnostic[]>();
  for (const d of report?.diagnostics ?? hierarchy.diagnostics) {
    if (!d.path) continue;
    byPath.set(d.path, [...(byPath.get(d.path) ?? []), d]);
  }
  const outgoing = new Map<MarkdownObject, MarkdownObject[]>();
  const incoming = new Map<MarkdownObject, MarkdownObject[]>();
  for (const o of hierarchy.objects) {
    const targets = [
      ...o.references().flatMap((r) => (r.target ? [r.target] : [])),
      ...linkedDocuments(hierarchy, o),
    ].filter((t, i, all) => t !== o && all.indexOf(t) === i);
    outgoing.set(o, targets);
    for (const t of targets) incoming.set(t, [...(incoming.get(t) ?? []), o]);
  }
  const skip = new Set([hierarchy.schema.discriminatorKey]);
  for (const o of hierarchy.objects) {
    const diagnostics = [
      ...(byPath.get(o.filePath ?? "") ?? []),
      ...(o.form === "virtual" ? (byPath.get(o.path) ?? []) : []),
    ];
    const fields: GraphField[] = [];
    for (const name of o.type.fieldNames) {
      const value = o.get(name);
      if (value === undefined || value === null) continue;
      const declared = o.frontmatter[name] !== undefined && o.frontmatter[name] !== null;
      const inherits = fieldSchemas(o.type, name).some((s) => fieldMeta(s)?.inherit);
      fields.push({
        name,
        value: short(show(value), 120),
        source: declared
          ? "declared"
          : inherits && o.ancestors().some((a) => a.frontmatter[name] !== undefined)
            ? "inherited"
            : "default",
      });
    }
    for (const [name, value] of Object.entries(o.frontmatter)) {
      if (o.type.fieldNames.has(name) || skip.has(name) || value === undefined) continue;
      fields.push({ name, value: short(show(value), 120), source: "declared" });
    }
    const facts = [
      o.form === "virtual" ? `${o.path || "/"} (folder without index.md)` : (o.filePath ?? o.path),
      ...(o.children.length ? [`${o.children.length} child document(s)`] : []),
      ...(o.attachments.length
        ? [
            `${o.attachments.length} attachment(s): ${o.attachments.map((a) => a.split("/").pop()).join(", ")}`,
          ]
        : []),
    ];
    const excerpt = o.lead ? short(markdownToText(o.lead), 320) : undefined;
    const node: GraphNode = {
      id: documentId(o),
      title: o.title,
      subtitle: o.type.name,
      tone: o.type.name,
      parentId: o.parent ? documentId(o.parent) : null,
      childIds: o.children.map(documentId),
      above: { label: "References", ids: (outgoing.get(o) ?? []).map(documentId) },
      below: { label: "Cited by", ids: (incoming.get(o) ?? []).map(documentId) },
      ...counts(diagnostics),
      diagnostics,
      fields,
      methods: methodsOf(o.type),
      facts,
      object: o,
      search: `${o.title} ${o.id ?? ""} ${o.type.name} ${o.path}`.toLowerCase(),
    };
    if (excerpt) node.excerpt = excerpt;
    nodes.set(node.id, node);
  }
  return { view: "documents", rootId: documentId(hierarchy.root), nodes };
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export function typeId(type: TypeInfo): string {
  return `type:${type.name}`;
}

/**
 * The types of a schema as a tree: the composition from the root type (the types each type
 * accepts as children; an abstract type or an interface holds its subtypes), then the types
 * reached no other way under the schema itself.
 */
export function typeGraph(schema: Schema): GraphSource {
  const nodes = new Map<string, GraphNode>();
  const rootId = `schema:${schema.name}`;
  const placed = new Map<TypeInfo, string | null>();
  const children = new Map<string, string[]>();
  const place = (t: TypeInfo, parent: string): void => {
    placed.set(t, parent);
    children.set(parent, [...(children.get(parent) ?? []), typeId(t)]);
  };
  const queue: TypeInfo[] = [];
  if (schema.root) {
    place(schema.root, rootId);
    queue.push(schema.root);
  }
  while (queue.length > 0) {
    const t = queue.shift()!;
    const next = [
      ...t.children.flatMap((s) => s.types),
      ...(t.isConcrete ? [] : schema.directSubtypes(t)),
    ];
    for (const c of next) {
      if (placed.has(c)) continue;
      place(c, typeId(t));
      queue.push(c);
    }
  }
  for (const t of schema.types) {
    if (!placed.has(t)) {
      place(t, rootId);
      queue.push(t);
      while (queue.length > 0) {
        const u = queue.shift()!;
        for (const c of u.isConcrete ? [] : schema.directSubtypes(u)) {
          if (placed.has(c)) continue;
          place(c, typeId(u));
          queue.push(c);
        }
      }
    }
  }

  // Who uses a type: positions of children, references, link targets.
  const users = new Map<TypeInfo, Set<TypeInfo>>();
  const use = (user: TypeInfo, used: TypeInfo | undefined): void => {
    if (!used || used === user) return;
    users.set(used, (users.get(used) ?? new Set()).add(user));
  };
  for (const t of schema.types) {
    for (const s of t.children) for (const c of s.types) use(t, c);
    for (const name of t.fieldNames) {
      for (const f of fieldSchemas(t, name).flatMap((s) => nestedSchemas(s))) {
        const refs = fieldMeta(f)?.ref;
        for (const r of resolveTypes(refs))
          use(
            t,
            typeof r === "string"
              ? schema.types.find((x) => x.name === r)
              : schema.has(r)
                ? schema.type(r)
                : undefined,
          );
      }
    }
  }

  nodes.set(rootId, {
    id: rootId,
    title: schema.name,
    subtitle: `schema${schema.version ? ` ${schema.version}` : ""}`,
    tone: "schema",
    parentId: null,
    childIds: children.get(rootId) ?? [],
    above: { label: "", ids: [] },
    below: { label: "", ids: [] },
    ...counts(schema.diagnostics),
    diagnostics: schema.diagnostics,
    fields: [],
    methods: [],
    facts: [
      `${schema.types.length} type(s)`,
      ...(schema.root ? [`root: ${schema.root.name}`] : []),
      `identity: ${schema.identity} · discriminator: ${schema.discriminatorKey}`,
      ...(schema.orderBy ? [`children ordered by ${schema.orderBy}`] : []),
    ],
    search: schema.name.toLowerCase(),
  });
  for (const t of schema.types) {
    // A field copied by `.extend()` is the same schema: it belongs to the type that declared it,
    // unless a subtype redefines it.
    const fields = new Map<string, GraphField>();
    const declaredBy = new Map<string, unknown>();
    for (const a of [...t.ancestry].reverse()) {
      for (const [name, s] of Object.entries(a.schema.shape as Record<string, never>)) {
        if (declaredBy.get(name) === s) continue;
        declaredBy.set(name, s);
        fields.set(name, {
          name,
          value: describeField(s),
          source: a === t ? "declared" : "inherited",
          origin: a.name,
        });
      }
    }
    const kind = t.isInterface ? "interface" : t.isAbstract ? "abstract type" : "type";
    const facts = [
      t.isConcrete
        ? `discriminator: ${t.discriminator.join(", ")} · layout: ${t.layout}${t.layout !== "file" && t.index === "optional" ? " (index optional)" : ""}`
        : kind,
      ...t.children.map(
        (s) =>
          `children ${s.pattern} → ${s.types.map((x) => x.name).join(" | ")} [${s.min ?? 0}..${s.max ?? "*"}]`,
      ),
      ...t.rules.map(
        (r) => `rule ${r.rule}(${r.field})${r.origin !== t.name ? ` from ${r.origin}` : ""}`,
      ),
      ...(t.recommended.length
        ? [`recommended: ${t.recommended.map((r) => r.name).join(", ")}`]
        : []),
      ...(t.content.length ? [`content: ${t.content.map((c) => c.origin).join(", ")}`] : []),
    ];
    const diagnostics = schema.diagnostics.filter((d) => d.type === t.name);
    const node: GraphNode = {
      id: typeId(t),
      title: t.name,
      subtitle: kind,
      tone: t.name,
      parentId: placed.get(t) ?? rootId,
      childIds: children.get(typeId(t)) ?? [],
      above: {
        label: "Supertypes",
        ids: [...(t.parent ? [t.parent] : []), ...t.interfaces].map(typeId),
      },
      below: {
        label: "Subtypes, users",
        ids: [...new Set([...schema.directSubtypes(t), ...(users.get(t) ?? [])])].map(typeId),
      },
      ...counts(diagnostics),
      diagnostics,
      fields: [...fields.values()],
      methods: methodsOf(t),
      facts,
      type: t,
      search: `${t.name} ${kind} ${t.discriminator.join(" ")}`.toLowerCase(),
    };
    if (t.description) node.excerpt = t.description;
    nodes.set(node.id, node);
  }
  return { view: "types", rootId, nodes };
}

// ---------------------------------------------------------------------------
// Focus view
// ---------------------------------------------------------------------------

export interface FocusState {
  active: string;
  /** The group above the active card is unfolded. */
  above: boolean;
  /** The group below the active card is unfolded. */
  below: boolean;
}

export type CardRole = "branch" | "active" | "sibling" | "child" | "group" | "member";

export interface PlacedCard {
  /** Unique key of the card on screen (a node can appear twice, e.g. in a group). */
  key: string;
  nodeId: string;
  role: CardRole;
  group?: "above" | "below";
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlacedEdge {
  id: string;
  source: string;
  target: string;
  dashed: boolean;
}

export interface Sizes {
  card: { width: number; height: number };
  group: { width: number; height: number };
  activeWidth: number;
  gapX: number;
  gapY: number;
}

export const DEFAULT_SIZES: Sizes = {
  card: { width: 240, height: 68 },
  group: { width: 200, height: 40 },
  activeWidth: 380,
  gapX: 72,
  gapY: 14,
};

/** Height of the active card, from what it shows (the component renders it at this size). */
export function activeHeight(node: GraphNode): number {
  const h =
    96 +
    node.facts.length * 18 +
    (node.fields.length ? 28 + Math.min(node.fields.length, 12) * 21 : 0) +
    (node.excerpt ? 30 + Math.min(4, Math.ceil(node.excerpt.length / 52)) * 18 : 0) +
    (node.methods.length ? 28 + Math.min(node.methods.length, 8) * 26 : 0) +
    // The formal checks of a document run on their own: room for their verdict.
    (node.object
      ? node.methods.filter((m) => m.kind === "formal" && m.arity === 0).length * 30
      : 0) +
    (node.diagnostics.length ? 28 + Math.min(node.diagnostics.length, 5) * 34 : 0);
  return Math.min(h, 640);
}

function chain(source: GraphSource, id: string): string[] {
  const out: string[] = [];
  for (let n = source.nodes.get(id); n; n = n.parentId ? source.nodes.get(n.parentId) : undefined)
    out.unshift(n.id);
  return out;
}

export function focusLayout(
  source: GraphSource,
  state: FocusState,
  sizes: Sizes = DEFAULT_SIZES,
): { cards: PlacedCard[]; edges: PlacedEdge[] } {
  const activeId = source.nodes.has(state.active) ? state.active : source.rootId;
  const active = source.nodes.get(activeId)!;
  const branch = chain(source, activeId);
  const cards: PlacedCard[] = [];
  const edges: PlacedEdge[] = [];
  const depth = branch.length - 1;
  const colWidth = (col: number): number =>
    col === depth
      ? sizes.activeWidth
      : col === depth + 1
        ? Math.max(sizes.card.width, sizes.group.width)
        : sizes.card.width;
  const colX: number[] = [0];
  for (let c = 1; c <= depth + 2; c++) colX[c] = colX[c - 1]! + colWidth(c - 1) + sizes.gapX;
  const place = (
    key: string,
    nodeId: string,
    role: CardRole,
    col: number,
    centerY: number,
    width: number,
    height: number,
    group?: "above" | "below",
  ): PlacedCard => {
    const card: PlacedCard = {
      key,
      nodeId,
      role,
      x: colX[col]! + (colWidth(col) - width) / 2,
      y: centerY - height / 2,
      width,
      height,
    };
    if (group) card.group = group;
    cards.push(card);
    return card;
  };
  const edge = (from: string, to: string, dashed = false): void => {
    edges.push({ id: `${from}->${to}`, source: from, target: to, dashed });
  };

  // The branch, on one straight line.
  const activeH = activeHeight(active);
  branch.forEach((id, i) => {
    const isActive = i === depth;
    place(
      isActive ? `active:${id}` : `branch:${id}`,
      id,
      isActive ? "active" : "branch",
      i,
      0,
      isActive ? sizes.activeWidth : sizes.card.width,
      isActive ? activeH : sizes.card.height,
    );
    if (i > 0) edge(`branch:${branch[i - 1]}`, isActive ? `active:${id}` : `branch:${id}`);
  });

  // Siblings of the active card, above and below it.
  if (active.parentId) {
    const siblings = source.nodes.get(active.parentId)!.childIds;
    const at = siblings.indexOf(activeId);
    const step = sizes.card.height + sizes.gapY;
    let y = -activeH / 2 - sizes.gapY - sizes.card.height / 2;
    for (let i = at - 1; i >= 0; i--, y -= step) {
      place(
        `sibling:${siblings[i]}`,
        siblings[i]!,
        "sibling",
        depth,
        y,
        sizes.card.width,
        sizes.card.height,
      );
      edge(`branch:${active.parentId}`, `sibling:${siblings[i]}`);
    }
    y = activeH / 2 + sizes.gapY + sizes.card.height / 2;
    for (let i = at + 1; i < siblings.length; i++, y += step) {
      place(
        `sibling:${siblings[i]}`,
        siblings[i]!,
        "sibling",
        depth,
        y,
        sizes.card.width,
        sizes.card.height,
      );
      edge(`branch:${active.parentId}`, `sibling:${siblings[i]}`);
    }
  }

  // Children of the active card, between its two groups.
  const column: {
    key: string;
    nodeId: string;
    role: CardRole;
    height: number;
    width: number;
    group?: "above" | "below";
  }[] = [];
  if (active.above.ids.length)
    column.push({
      key: `group:above`,
      nodeId: activeId,
      role: "group",
      height: sizes.group.height,
      width: sizes.group.width,
      group: "above",
    });
  for (const id of active.childIds)
    column.push({
      key: `child:${id}`,
      nodeId: id,
      role: "child",
      height: sizes.card.height,
      width: sizes.card.width,
    });
  if (active.below.ids.length)
    column.push({
      key: `group:below`,
      nodeId: activeId,
      role: "group",
      height: sizes.group.height,
      width: sizes.group.width,
      group: "below",
    });
  const total =
    column.reduce((sum, c) => sum + c.height, 0) + Math.max(0, column.length - 1) * sizes.gapY;
  let top = -total / 2;
  const activeKey = `active:${activeId}`;
  for (const c of column) {
    const card = place(
      c.key,
      c.nodeId,
      c.role,
      depth + 1,
      top + c.height / 2,
      c.width,
      c.height,
      c.group,
    );
    edge(activeKey, c.key, c.role === "group");
    top += c.height + sizes.gapY;

    // An unfolded group shows its members on its right.
    if (c.role === "group" && c.group && state[c.group]) {
      const ids = active[c.group].ids;
      const step = sizes.card.height + sizes.gapY;
      const start = card.y + card.height / 2 - ((ids.length - 1) * step) / 2;
      ids.forEach((id, i) => {
        const key = `member:${c.group}:${id}`;
        place(
          key,
          id,
          "member",
          depth + 2,
          start + i * step,
          sizes.card.width,
          sizes.card.height,
          c.group,
        );
        edge(c.key, key, true);
      });
    }
  }
  return { cards, edges };
}

/** The card reached from the active one with an arrow key. */
export function navigate(
  source: GraphSource,
  activeId: string,
  direction: "parent" | "child" | "previous" | "next",
): string {
  const node = source.nodes.get(activeId);
  if (!node) return source.rootId;
  if (direction === "parent") return node.parentId ?? node.id;
  if (direction === "child") return node.childIds[0] ?? node.id;
  const siblings = node.parentId ? source.nodes.get(node.parentId)!.childIds : [node.id];
  const at = siblings.indexOf(node.id);
  const next = direction === "previous" ? at - 1 : at + 1;
  return siblings[Math.max(0, Math.min(siblings.length - 1, next))]!;
}

/** Nodes whose title, identifier, type or path contain every word of the query. */
export function searchNodes(source: GraphSource, query: string, limit = 12): GraphNode[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const found = [...source.nodes.values()].filter((n) => words.every((w) => n.search.includes(w)));
  const first = words[0]!;
  return found
    .sort(
      (a, b) =>
        Number(b.title.toLowerCase().startsWith(first)) -
          Number(a.title.toLowerCase().startsWith(first)) || a.title.localeCompare(b.title),
    )
    .slice(0, limit);
}

/** Nodes with problems, the most errors first. */
export function problemNodes(source: GraphSource): GraphNode[] {
  return [...source.nodes.values()]
    .filter((n) => n.errors + n.warnings > 0)
    .sort(
      (a, b) => b.errors - a.errors || b.warnings - a.warnings || a.title.localeCompare(b.title),
    );
}

/** Path from the root to a node (titles), for breadcrumbs. */
export function breadcrumb(source: GraphSource, id: string): GraphNode[] {
  return chain(source, id).map((n) => source.nodes.get(n)!);
}
