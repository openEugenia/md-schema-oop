/**
 * Demo of the graph: the three examples (portfolio, conference, Eugenia's demo wiki), loaded in
 * the browser from their Markdown files and validated with their Zod schemas.
 */
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import conference from "../examples/conference/schema.ts";
import eugenia from "../examples/eugenia/schema.ts";
import portfolio from "../examples/portfolio/schema.ts";
import { memorySource, validate, type HierarchyResult, type Schema } from "../src/index.ts";
import { HierarchyGraph } from "../src/react/index.ts";

const files = import.meta.glob("../examples/*/{site,event,demo-wiki}/**/*", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const EXAMPLES: Record<string, { label: string; schema: Schema; dir: string }> = {
  conference: { label: "Conference", schema: conference, dir: "conference/event" },
  portfolio: { label: "Author portfolio", schema: portfolio, dir: "portfolio/site" },
  eugenia: { label: "Eugenia wiki", schema: eugenia, dir: "eugenia/demo-wiki" },
};

function sourceOf(dir: string) {
  const prefix = `../examples/${dir}/`;
  return memorySource(
    Object.fromEntries(
      Object.entries(files)
        .filter(([path]) => path.startsWith(prefix))
        .map(([path, text]) => [path.slice(prefix.length), text]),
    ),
  );
}

function currentExample(): string {
  const name = new URLSearchParams(location.hash.slice(1)).get("example");
  return name && EXAMPLES[name] ? name : "conference";
}

function App() {
  const [name, setName] = useState(currentExample);
  const [result, setResult] = useState<HierarchyResult>();
  const example = EXAMPLES[name]!;

  useEffect(() => {
    let live = true;
    setResult(undefined);
    void validate(example.schema, sourceOf(example.dir)).then((r) => live && setResult(r));
    return () => {
      live = false;
    };
  }, [example]);

  useEffect(() => {
    const onHash = (): void => setName(currentExample());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const choose = (next: string): void => {
    history.replaceState(null, "", `#example=${next}`);
    setName(next);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <header
        style={{
          display: "flex",
          gap: 12,
          alignItems: "center",
          padding: "8px 14px",
          borderBottom: "1px solid #8884",
        }}
      >
        <strong>md-schema-oop</strong>
        <select value={name} onChange={(e) => choose(e.target.value)} aria-label="Example">
          {Object.entries(EXAMPLES).map(([key, e]) => (
            <option key={key} value={key}>
              {e.label}
            </option>
          ))}
        </select>
        {result && (
          <span style={{ opacity: 0.7 }}>
            {result.hierarchy.objects.length} documents · {result.report.errors.length} error(s) ·{" "}
            {result.report.warnings.length} warning(s)
          </span>
        )}
      </header>
      <main style={{ flex: 1, minHeight: 0 }}>
        {result && (
          <HierarchyGraph key={name} hierarchy={result.hierarchy} report={result.report} />
        )}
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
