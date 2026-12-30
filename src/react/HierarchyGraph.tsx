/**
 * The graph of a hierarchy, after the graph of Eugenia: one tree from the root, unfolded around
 * the active card — its branch from the root on one straight line, its siblings above and below,
 * its children on the right between two folded groups (above: what it refers to; below: what
 * refers to it). The layout is computed, never dragged; the active card is brought to the
 * centre and shows its effective fields, its text, its methods (formal checks run on their own)
 * and its diagnostics. Two views: the documents, and the types of the schema.
 *
 * Keys: arrows move along the tree, A and B unfold the groups, / searches, T switches the view,
 * P lists the problems, Escape closes. The view and the active card are in the address
 * (`#view=…&at=…`), so a link to a card can be shared.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import {
  Background,
  BackgroundVariant,
  Handle,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import {
  breadcrumb,
  documentGraph,
  focusLayout,
  navigate,
  problemNodes,
  searchNodes,
  typeGraph,
  type GraphMethod,
  type GraphNode,
  type GraphSource,
  type GraphView,
  type PlacedCard,
} from "../graph/model.ts";
import type { Hierarchy } from "../hierarchy/load.ts";
import { MarkdownObject } from "../objects/markdown-object.ts";
import type { MethodTrace } from "../objects/methods.ts";
import type { Schema } from "../schema/define.ts";
import type { ValidationReport } from "../types.ts";
import { GRAPH_CSS, toneOf } from "./styles.ts";

export interface HierarchyGraphProps {
  /** The documents (the documents view needs it). */
  hierarchy?: Hierarchy;
  /** Its validation report, for the diagnostics of the cards. */
  report?: ValidationReport;
  /** The schema of the types view (default: the schema of the hierarchy). */
  schema?: Schema;
  /** Initial view (default: documents when there is a hierarchy). */
  view?: GraphView;
  /** Keep the view and the active card in the address (default: true). */
  syncHash?: boolean;
  className?: string;
  style?: CSSProperties;
}

interface MethodResult {
  status: "running" | "ok" | "error";
  text: string;
  failed?: boolean;
  fallback?: string;
}

interface GraphActions {
  select(nodeId: string): void;
  toggle(group: "above" | "below"): void;
  run(node: GraphNode, method: GraphMethod): void;
  results: Record<string, MethodResult>;
  dim: boolean;
  groupsOpen: { above: boolean; below: boolean };
}

const Actions = createContext<GraphActions | null>(null);

type CardData = { card: PlacedCard; node: GraphNode };
type CardNode = Node<CardData, "card">;

function useActions(): GraphActions {
  const actions = useContext(Actions);
  if (!actions) throw new Error("Graph card outside its graph.");
  return actions;
}

function Badges({ node }: { node: GraphNode }) {
  return (
    <>
      {node.errors > 0 && (
        <span className="msg-badge error" title="errors">
          {node.errors}
        </span>
      )}
      {node.warnings > 0 && (
        <span className="msg-badge warning" title="warnings">
          {node.warnings}
        </span>
      )}
    </>
  );
}

function format(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "(nothing)";
  if (value && typeof value === "object" && "ok" in value && typeof value.ok === "boolean") {
    const result = value as { ok: boolean; message?: string; witnesses?: string[][] };
    if (result.ok) return "✓ ok";
    return [
      `✕ ${result.message ?? "failed"}`,
      ...(result.witnesses ?? []).map((w) => `  ${w.join(" ↔ ")}`),
    ].join("\n");
  }
  if (typeof value === "boolean") return value ? "✓ true" : "✕ false";
  return JSON.stringify(
    value,
    (_, v: unknown) => (v instanceof MarkdownObject ? `${v.type.name}: ${v.title}` : v),
    2,
  );
}

function ActiveCard({ node }: { node: GraphNode }) {
  const { results, run } = useActions();
  const runnable = node.object !== undefined;
  return (
    <div
      className="msg-card msg-active nowheel"
      style={{ "--tone": toneOf(node.tone) } as CSSProperties}
    >
      <div className="msg-scroll nowheel">
        <div className="msg-row">
          <span className="msg-type">{node.subtitle}</span>
          <Badges node={node} />
        </div>
        <div className="msg-title">{node.title}</div>
        {node.object?.id && <div className="msg-sub">#{node.object.id}</div>}
        {node.facts.length > 0 && (
          <ul className="msg-facts">
            {node.facts.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        )}
        {node.excerpt && (
          <>
            <h4>{node.object ? "Text" : "Description"}</h4>
            <p className="msg-excerpt">{node.excerpt}</p>
          </>
        )}
        {node.fields.length > 0 && (
          <>
            <h4>Fields</h4>
            <table className="msg-fields">
              <tbody>
                {node.fields.map((f) => (
                  <tr
                    key={f.name}
                    className={f.source}
                    title={f.origin ? `declared by ${f.origin}` : undefined}
                  >
                    <td>{f.name}</td>
                    <td>{f.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {node.methods.length > 0 && (
          <>
            <h4>Methods</h4>
            <ul className="msg-methods">
              {node.methods.map((m) => {
                const result = results[`${node.id}#${m.name}`];
                return (
                  <li key={m.name}>
                    <code>
                      {m.name}({m.arity > 0 ? "…" : ""})
                    </code>
                    <span className={`msg-kind ${m.kind}`}>{m.kind}</span>
                    {m.origin !== node.title && m.origin !== node.subtitle && (
                      <span className="msg-origin">from {m.origin}</span>
                    )}
                    {runnable && m.arity === 0 && (
                      <button
                        className="msg-run nodrag"
                        onClick={() => run(node, m)}
                        disabled={result?.status === "running"}
                      >
                        {result?.status === "running" ? "…" : "Run"}
                      </button>
                    )}
                    {result && result.status !== "running" && (
                      <div
                        className={`msg-result ${result.status}${result.failed ? " ok-false" : ""}`}
                      >
                        {result.fallback && (
                          <span className="msg-note">fallback: {result.fallback}</span>
                        )}
                        {result.text}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {node.diagnostics.length > 0 && (
          <>
            <h4>Diagnostics</h4>
            <ul className="msg-diags">
              {node.diagnostics.map((d, i) => (
                <li key={i} className={d.level}>
                  <span>{d.level === "error" ? "✕" : "!"}</span>
                  <span>
                    {d.message}{" "}
                    <small>
                      {d.code}
                      {d.origin && d.origin !== d.type ? ` · from ${d.origin}` : ""}
                    </small>
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

function CardView({ data }: NodeProps<CardNode>) {
  const { card, node } = data;
  const { toggle, dim, groupsOpen } = useActions();
  let body;
  if (card.role === "active") body = <ActiveCard node={node} />;
  else if (card.role === "group") {
    const group = card.group!;
    const open = groupsOpen[group];
    body = (
      <div className={`msg-group nodrag${open ? " is-open" : ""}`} onClick={() => toggle(group)}>
        <span>{open ? "▾" : "▸"}</span>
        <span>{node[group].label}</span>
        <strong>{node[group].ids.length}</strong>
        <span className="msg-key">{group === "above" ? "A" : "B"}</span>
      </div>
    );
  } else {
    const faded = dim && node.errors + node.warnings === 0;
    body = (
      <div
        className={`msg-card${faded ? " is-dim" : ""}`}
        style={{ "--tone": toneOf(node.tone) } as CSSProperties}
        title={node.title}
      >
        <div className="msg-row">
          <span className="msg-type">{node.subtitle}</span>
          <Badges node={node} />
        </div>
        <div className="msg-row">
          <span className="msg-title">{node.title}</span>
          {node.childIds.length > 0 && <span className="msg-count">{node.childIds.length} ▸</span>}
        </div>
      </div>
    );
  }
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      {body}
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </>
  );
}

const nodeTypes = { card: CardView };

function readHash(): URLSearchParams {
  return new URLSearchParams(typeof location === "undefined" ? "" : location.hash.slice(1));
}

function Graph({
  hierarchy,
  report,
  schema,
  view: initialView,
  syncHash = true,
}: HierarchyGraphProps) {
  const documents = useMemo<GraphSource | undefined>(
    () => (hierarchy ? documentGraph(hierarchy, report) : undefined),
    [hierarchy, report],
  );
  const typesSchema = schema ?? hierarchy?.schema;
  const types = useMemo<GraphSource | undefined>(
    () => (typesSchema ? typeGraph(typesSchema) : undefined),
    [typesSchema],
  );
  const sources: Partial<Record<GraphView, GraphSource>> = {
    ...(documents ? { documents } : {}),
    ...(types ? { types } : {}),
  };

  const fromHash = syncHash ? readHash() : new URLSearchParams();
  const hashView = fromHash.get("view") as GraphView | null;
  const [view, setView] = useState<GraphView>(
    hashView && sources[hashView] ? hashView : (initialView ?? (documents ? "documents" : "types")),
  );
  const source = sources[view] ?? (documents ?? types)!;
  const [active, setActive] = useState<Record<GraphView, string>>(() => {
    const at = fromHash.get("at");
    const initial = { documents: documents?.rootId ?? "/", types: types?.rootId ?? "" };
    if (at && sources[view]?.nodes.has(at)) initial[view] = at;
    return initial;
  });
  const activeId = source.nodes.has(active[view]) ? active[view] : source.rootId;
  const [groups, setGroups] = useState({ above: false, below: false });
  const [results, setResults] = useState<Record<string, MethodResult>>({});
  const [query, setQuery] = useState("");
  const [problems, setProblems] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const flow = useReactFlow();

  const select = useCallback(
    (nodeId: string) => {
      setActive((a) => ({ ...a, [view]: nodeId }));
      setGroups({ above: false, below: false });
    },
    [view],
  );
  const toggle = useCallback(
    (group: "above" | "below") => setGroups((g) => ({ ...g, [group]: !g[group] })),
    [],
  );

  const run = useCallback(async (node: GraphNode, method: GraphMethod) => {
    const object = node.object;
    if (!object) return;
    const key = `${node.id}#${method.name}`;
    setResults((r) => ({ ...r, [key]: { status: "running", text: "" } }));
    const context = object.context as { onTrace?: (t: MethodTrace) => void } | undefined;
    const previous = context?.onTrace;
    let fallback: string | undefined;
    if (context) {
      context.onTrace = (t) => {
        if (t.method === method.name && t.fallback) fallback = t.fallback;
        previous?.(t);
      };
    }
    try {
      const value: unknown = await object.call(method.name);
      const failed =
        typeof value === "object" && value !== null && "ok" in value && value.ok === false;
      setResults((r) => ({
        ...r,
        [key]: { status: "ok", text: format(value), failed, ...(fallback ? { fallback } : {}) },
      }));
    } catch (error) {
      setResults((r) => ({
        ...r,
        [key]: { status: "error", text: error instanceof Error ? error.message : String(error) },
      }));
    } finally {
      if (context) context.onTrace = previous;
    }
  }, []);

  // The formal checks of the active document run on their own.
  const activeNode = source.nodes.get(activeId)!;
  useEffect(() => {
    for (const m of activeNode.methods) {
      if (
        m.kind === "formal" &&
        m.arity === 0 &&
        activeNode.object &&
        !results[`${activeNode.id}#${m.name}`]
      ) {
        void run(activeNode, m);
      }
    }
  }, [activeNode, results, run]);

  const layout = useMemo(
    () => focusLayout(source, { active: activeId, ...groups }),
    [source, activeId, groups],
  );
  const nodes = useMemo<CardNode[]>(
    () =>
      layout.cards.map((card) => ({
        id: card.key,
        type: "card",
        position: { x: card.x, y: card.y },
        data: { card, node: source.nodes.get(card.nodeId)! },
        draggable: false,
        selectable: false,
        width: card.width,
        height: card.height,
        style: { width: card.width, height: card.height },
      })),
    [layout, source],
  );
  const edges = useMemo<Edge[]>(
    () =>
      layout.edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        type: "smoothstep",
        style: {
          stroke: "var(--msg-edge)",
          strokeWidth: 1.5,
          ...(e.dashed ? { strokeDasharray: "5 4" } : {}),
        },
      })),
    [layout],
  );

  // Bring the active card to the centre.
  useEffect(() => {
    const card = layout.cards.find((c) => c.role === "active");
    if (card)
      void flow.setCenter(card.x + card.width / 2, card.y + card.height / 2, {
        zoom: Math.max(flow.getZoom(), 0.9),
        duration: 320,
      });
  }, [layout, flow]);

  // The address follows the view and the active card.
  useEffect(() => {
    if (!syncHash || typeof history === "undefined") return;
    const params = readHash();
    params.set("view", view);
    params.set("at", activeId);
    history.replaceState(null, "", `#${params.toString()}`);
  }, [syncHash, view, activeId]);

  // A link pasted in the address (or Back / Forward) moves the graph.
  useEffect(() => {
    if (!syncHash || typeof window === "undefined") return;
    const onHash = (): void => {
      const params = readHash();
      const nextView = params.get("view") as GraphView | null;
      const target = nextView && sources[nextView] ? nextView : view;
      const at = params.get("at");
      if (target !== view) setView(target);
      if (at && sources[target]?.nodes.has(at)) {
        setActive((a) => ({ ...a, [target]: at }));
        setGroups({ above: false, below: false });
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  });

  const switchView = (next: GraphView): void => {
    if (!sources[next]) return;
    setView(next);
    setGroups({ above: false, below: false });
    setQuery("");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.target instanceof HTMLInputElement) {
      if (event.key === "Escape") {
        setQuery("");
        rootRef.current?.focus();
      }
      return;
    }
    const moves: Record<string, "parent" | "child" | "previous" | "next"> = {
      ArrowLeft: "parent",
      ArrowRight: "child",
      ArrowUp: "previous",
      ArrowDown: "next",
    };
    const move = moves[event.key];
    if (move) select(navigate(source, activeId, move));
    else if (event.key === "a") toggle("above");
    else if (event.key === "b") toggle("below");
    else if (event.key === "t") switchView(view === "documents" ? "types" : "documents");
    else if (event.key === "p") setProblems((p) => !p);
    else if (event.key === "/") searchRef.current?.focus();
    else if (event.key === "Escape") {
      setGroups({ above: false, below: false });
      setProblems(false);
    } else return;
    event.preventDefault();
  };

  const matches = searchNodes(source, query);
  const issues = problemNodes(source);
  const actions: GraphActions = { select, toggle, run, results, dim: problems, groupsOpen: groups };

  return (
    <Actions.Provider value={actions}>
      <div className="msg-root" ref={rootRef} tabIndex={0} onKeyDown={onKeyDown}>
        <style>{GRAPH_CSS}</style>
        <ReactFlow<CardNode>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          onNodeClick={(_, n) => {
            const card = n.data.card;
            if (card.role !== "group" && card.role !== "active") select(card.nodeId);
          }}
          minZoom={0.2}
          maxZoom={1.6}
          defaultViewport={{ x: 0, y: 0, zoom: 1 }}
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--msg-line)" />
          <Panel position="top-left">
            <div className="msg-panel">
              <div className="msg-bar">
                <div className="msg-tabs">
                  {(["documents", "types"] as const).map((v) => (
                    <button
                      key={v}
                      className={view === v ? "is-on" : ""}
                      disabled={!sources[v]}
                      onClick={() => switchView(v)}
                    >
                      {v === "documents" ? "Documents" : "Types"}
                    </button>
                  ))}
                </div>
                <button
                  className={`msg-button${problems ? " is-on" : ""}`}
                  onClick={() => setProblems((p) => !p)}
                  title="Problems (P)"
                >
                  {issues.length ? `⚠ ${issues.length}` : "✓ no problem"}
                </button>
              </div>
              <input
                ref={searchRef}
                className="msg-search"
                placeholder={view === "documents" ? "Search a document (/)" : "Search a type (/)"}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && matches[0]) {
                    select(matches[0].id);
                    setQuery("");
                    rootRef.current?.focus();
                  }
                }}
              />
              {query && (
                <div className="msg-list">
                  {matches.length === 0 && <button disabled>No match</button>}
                  {matches.map((n) => (
                    <button
                      key={n.id}
                      onClick={() => {
                        select(n.id);
                        setQuery("");
                        rootRef.current?.focus();
                      }}
                    >
                      <span>{n.title}</span>
                      <small>{n.subtitle}</small>
                    </button>
                  ))}
                </div>
              )}
              {problems && !query && issues.length > 0 && (
                <div className="msg-list">
                  {issues.map((n) => (
                    <button
                      key={n.id}
                      className={n.id === activeId ? "is-on" : ""}
                      onClick={() => select(n.id)}
                    >
                      <span>{n.title}</span>
                      <small>
                        {n.errors ? `${n.errors} error(s)` : ""}{" "}
                        {n.warnings ? `${n.warnings} warning(s)` : ""}
                      </small>
                    </button>
                  ))}
                </div>
              )}
              <div className="msg-crumbs">
                {breadcrumb(source, activeId).map((n, i, all) => (
                  <span key={n.id}>
                    <button onClick={() => select(n.id)}>{n.title}</button>
                    {i < all.length - 1 ? " › " : ""}
                  </span>
                ))}
              </div>
            </div>
          </Panel>
          <Panel position="bottom-left">
            <div className="msg-help">
              <kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd> move · <kbd>A</kbd> <kbd>B</kbd>{" "}
              groups · <kbd>/</kbd> search · <kbd>T</kbd> view · <kbd>P</kbd> problems
            </div>
          </Panel>
        </ReactFlow>
      </div>
    </Actions.Provider>
  );
}

/** The graph of a hierarchy (documents view) and of its schema (types view). */
export function HierarchyGraph(props: HierarchyGraphProps) {
  return (
    <div className={props.className} style={{ width: "100%", height: "100%", ...props.style }}>
      <ReactFlowProvider>
        <Graph {...props} />
      </ReactFlowProvider>
    </div>
  );
}
