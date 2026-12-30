/** Styles of the graph component, injected once (no CSS file to bundle). */
export const GRAPH_CSS = `
.msg-root {
  --msg-bg: #f7f7f5; --msg-card: #ffffff; --msg-text: #1d1d1f; --msg-muted: #6b6b70;
  --msg-line: #d9d9de; --msg-edge: #b8b8c0; --msg-error: #c62828; --msg-warning: #b26a00;
  --msg-ok: #2e7d32; --msg-focus: #3a6df0; --msg-shadow: 0 1px 2px rgba(0,0,0,.06), 0 4px 14px rgba(0,0,0,.06);
  position: relative; width: 100%; height: 100%; background: var(--msg-bg); color: var(--msg-text);
  font: 13px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; outline: none;
}
@media (prefers-color-scheme: dark) {
  .msg-root {
    --msg-bg: #16161a; --msg-card: #212126; --msg-text: #ececf1; --msg-muted: #9a9aa3;
    --msg-line: #34343b; --msg-edge: #4a4a54; --msg-error: #ef6b6b; --msg-warning: #e0a030;
    --msg-ok: #6cc070; --msg-focus: #7d9bff; --msg-shadow: 0 1px 2px rgba(0,0,0,.4);
  }
}
.msg-root .react-flow__node { cursor: pointer; }
.msg-root .react-flow__handle { opacity: 0; pointer-events: none; }
.msg-card {
  box-sizing: border-box; height: 100%; background: var(--msg-card); border: 1px solid var(--msg-line);
  border-left: 4px solid var(--tone); border-radius: 10px; box-shadow: var(--msg-shadow);
  padding: 8px 10px; overflow: hidden; transition: opacity .2s;
}
.msg-card:hover { border-color: var(--tone); }
.msg-card.is-dim { opacity: .35; }
.msg-card .msg-type { font-size: 11px; font-weight: 600; color: var(--tone); text-transform: none; letter-spacing: .01em; }
.msg-card .msg-title { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.msg-card .msg-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.msg-card .msg-row > .msg-title { flex: 1; }
.msg-card .msg-count { color: var(--msg-muted); font-size: 11px; }
.msg-badge { font-size: 10.5px; font-weight: 700; border-radius: 999px; padding: 0 6px; color: #fff; }
.msg-badge.error { background: var(--msg-error); }
.msg-badge.warning { background: var(--msg-warning); }
.msg-group {
  box-sizing: border-box; height: 100%; display: flex; align-items: center; gap: 8px; padding: 0 12px;
  border: 1px dashed var(--msg-edge); border-radius: 999px; background: var(--msg-card); color: var(--msg-muted);
}
.msg-group.is-open { border-style: solid; color: var(--msg-text); }
.msg-group .msg-key { margin-left: auto; font-size: 10px; border: 1px solid var(--msg-line); border-radius: 4px; padding: 0 4px; }
.msg-active { cursor: default; border-width: 1px 1px 1px 6px; box-shadow: 0 0 0 2px var(--msg-focus), var(--msg-shadow); padding: 12px 14px; }
.msg-active .msg-scroll { height: calc(100% - 4px); overflow: auto; }
.msg-active .msg-title { font-size: 16px; white-space: normal; }
.msg-active .msg-sub { color: var(--msg-muted); font-size: 11.5px; word-break: break-all; }
.msg-active h4 { margin: 12px 0 4px; font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: var(--msg-muted); }
.msg-active ul { margin: 0; padding: 0; list-style: none; }
.msg-facts li { color: var(--msg-muted); font-size: 12px; }
.msg-fields { width: 100%; border-collapse: collapse; font-size: 12px; }
.msg-fields td { padding: 2px 0; vertical-align: top; }
.msg-fields td:first-child { color: var(--msg-muted); padding-right: 10px; white-space: nowrap; }
.msg-fields td:last-child { word-break: break-word; }
.msg-fields .inherited td:last-child { font-style: italic; }
.msg-fields .inherited td:last-child::after { content: " ↑ inherited"; color: var(--msg-muted); font-style: normal; font-size: 10.5px; }
.msg-fields .default td:last-child { color: var(--msg-muted); }
.msg-fields .default td:last-child::after { content: " · default"; font-size: 10.5px; }
.msg-excerpt { margin: 0; color: var(--msg-text); font-size: 12.5px; }
.msg-methods li { display: flex; align-items: center; gap: 6px; padding: 3px 0; flex-wrap: wrap; }
.msg-methods code { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
.msg-kind { font-size: 10px; border-radius: 4px; padding: 0 5px; border: 1px solid var(--msg-line); color: var(--msg-muted); }
.msg-kind.ai { border-color: #8e5cd9; color: #8e5cd9; }
.msg-kind.formal { border-color: var(--msg-ok); color: var(--msg-ok); }
.msg-origin { font-size: 10.5px; color: var(--msg-muted); }
.msg-run { margin-left: auto; font: inherit; font-size: 11px; padding: 1px 8px; border-radius: 6px; border: 1px solid var(--msg-line); background: transparent; color: inherit; cursor: pointer; }
.msg-run:hover { border-color: var(--msg-focus); }
.msg-result { flex-basis: 100%; margin: 2px 0 4px; padding: 6px 8px; border-radius: 6px; background: var(--msg-bg); font: 11.5px/1.35 ui-monospace, Menlo, monospace; white-space: pre-wrap; word-break: break-word; max-height: 140px; overflow: auto; }
.msg-result.ok-false, .msg-result.error { color: var(--msg-error); }
.msg-result .msg-note { display: block; color: var(--msg-warning); font-family: inherit; }
.msg-diags li { display: flex; gap: 6px; padding: 3px 0; font-size: 12px; }
.msg-diags .error { color: var(--msg-error); }
.msg-diags .warning { color: var(--msg-warning); }
.msg-diags small { color: var(--msg-muted); }
.msg-panel { display: flex; flex-direction: column; gap: 6px; width: 320px; }
.msg-bar { display: flex; gap: 6px; align-items: center; }
.msg-tabs { display: inline-flex; border: 1px solid var(--msg-line); border-radius: 8px; overflow: hidden; background: var(--msg-card); }
.msg-tabs button, .msg-button { font: inherit; border: 0; background: transparent; color: var(--msg-muted); padding: 5px 10px; cursor: pointer; }
.msg-tabs button.is-on { background: var(--msg-focus); color: #fff; }
.msg-button { border: 1px solid var(--msg-line); border-radius: 8px; background: var(--msg-card); }
.msg-button.is-on { border-color: var(--msg-focus); color: var(--msg-text); }
.msg-search { flex: 1; font: inherit; padding: 5px 10px; border-radius: 8px; border: 1px solid var(--msg-line); background: var(--msg-card); color: inherit; min-width: 0; }
.msg-list { background: var(--msg-card); border: 1px solid var(--msg-line); border-radius: 10px; box-shadow: var(--msg-shadow); max-height: 50vh; overflow: auto; }
.msg-list button { display: flex; width: 100%; gap: 8px; align-items: baseline; text-align: left; font: inherit; color: inherit; border: 0; background: transparent; padding: 6px 10px; cursor: pointer; }
.msg-list button:hover, .msg-list button.is-on { background: var(--msg-bg); }
.msg-list small { color: var(--msg-muted); margin-left: auto; white-space: nowrap; }
.msg-crumbs { color: var(--msg-muted); font-size: 11.5px; }
.msg-crumbs button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
.msg-crumbs button:hover { color: var(--msg-text); text-decoration: underline; }
.msg-help { color: var(--msg-muted); font-size: 11px; background: var(--msg-card); border: 1px solid var(--msg-line); border-radius: 8px; padding: 4px 8px; }
.msg-help kbd { font: 10.5px ui-monospace, monospace; border: 1px solid var(--msg-line); border-radius: 3px; padding: 0 3px; }
`;

const PALETTE = [210, 155, 28, 280, 340, 190, 95, 250, 5, 45];

/** A stable colour for a type name. */
export function toneOf(name: string): string {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `hsl(${PALETTE[h % PALETTE.length]} 62% 46%)`;
}
