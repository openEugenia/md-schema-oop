import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import conference from "../examples/conference/schema.ts";
import portfolio from "../examples/portfolio/schema.ts";
import {
  documentGraph,
  focusLayout,
  navigate,
  problemNodes,
  searchNodes,
  typeGraph,
  DEFAULT_SIZES,
} from "../src/graph/model.ts";
import { validate } from "../src/index.ts";
import { fsSource } from "../src/node.ts";

const examples = fileURLToPath(new URL("../examples/", import.meta.url));
const load = () => validate(conference, fsSource(`${examples}conference/event`));

describe("documents graph", () => {
  it("builds the tree with references, backlinks and effective fields", async () => {
    const { hierarchy, report } = await load();
    const graph = documentGraph(hierarchy, report);
    expect(graph.rootId).toBe("/");
    const root = graph.nodes.get("/")!;
    expect(root.childIds).toEqual([
      "speakers/camille-durand",
      "speakers/lea-moreau.md",
      "speakers/noah-bernard.md",
      "program/opening",
      "program/workshops",
      "books/typed-markdown.md",
    ]);
    const ci = graph.nodes.get("program/opening/schemas-in-ci.md")!;
    expect(ci.subtitle).toBe("Talk");
    expect(ci.above.ids).toEqual([
      "speakers/noah-bernard.md",
      "program/opening/keynote-typed-markdown.md",
    ]);
    expect(graph.nodes.get("program/opening/keynote-typed-markdown.md")!.below.ids).toEqual([
      "program/opening/schemas-in-ci.md",
    ]);
    expect(ci.fields.find((f) => f.name === "language")).toEqual({
      name: "language",
      value: "en",
      source: "inherited",
    });
    expect(ci.fields.find((f) => f.name === "level")).toEqual({
      name: "level",
      value: "intermediate",
      source: "default",
    });
    expect(ci.methods.map((m) => `${m.kind}:${m.name}:${m.arity}`)).toContain("ai:abstractFor:1");
    expect(ci.excerpt).toMatch(/^Validating thousands of documents/);
  });

  it("lays out the focus: the branch on a line, siblings around, children and groups on the right", async () => {
    const { hierarchy, report } = await load();
    const graph = documentGraph(hierarchy, report);
    const active = "program/opening/schemas-in-ci.md";
    const { cards, edges } = focusLayout(graph, { active, above: true, below: false });
    const role = (r: string) => cards.filter((c) => c.role === r).map((c) => c.nodeId);
    expect(role("branch")).toEqual(["/", "program/opening"]);
    expect(role("active")).toEqual([active]);
    expect(role("sibling")).toEqual(["program/opening/keynote-typed-markdown.md"]);
    // Both groups: what the talk refers to (above), the talks that require it (below).
    expect(cards.filter((c) => c.role === "group").map((c) => c.group)).toEqual(["above", "below"]);
    expect(role("member")).toEqual([
      "speakers/noah-bernard.md",
      "program/opening/keynote-typed-markdown.md",
    ]);
    // The branch lies on one line: every card of it is centred on y = 0.
    for (const c of cards.filter((c) => c.role === "branch" || c.role === "active"))
      expect(c.y + c.height / 2).toBe(0);
    const sibling = cards.find((c) => c.role === "sibling")!;
    const activeCard = cards.find((c) => c.role === "active")!;
    expect(sibling.y + sibling.height).toBeLessThan(activeCard.y);
    expect(sibling.x).toBe(
      activeCard.x + (DEFAULT_SIZES.activeWidth - DEFAULT_SIZES.card.width) / 2,
    );
    expect(edges.filter((e) => e.dashed)).toHaveLength(4);
  });

  it("navigates, searches and lists the problems", async () => {
    const { hierarchy, report } = await load();
    const graph = documentGraph(hierarchy, report);
    expect(navigate(graph, "program/opening", "parent")).toBe("/");
    expect(navigate(graph, "program/opening", "child")).toBe(
      "program/opening/keynote-typed-markdown.md",
    );
    expect(navigate(graph, "program/opening", "next")).toBe("program/workshops");
    expect(navigate(graph, "program/opening", "previous")).toBe("speakers/noah-bernard.md");
    expect(searchNodes(graph, "federation").map((n) => n.title)).toEqual([
      "Hands-on Schema Federation",
    ]);
    expect(searchNodes(graph, "talk ai").map((n) => n.id)).toEqual([
      "program/workshops/ai-methods-under-contract.md",
    ]);
    expect(problemNodes(graph)).toEqual([]);
  });

  it("counts the diagnostics of each document", async () => {
    const { hierarchy, report } = await load();
    const broken = {
      ...report,
      diagnostics: [
        ...report.diagnostics,
        { level: "error" as const, code: "X", message: "x", path: "index.md" },
      ],
    };
    const graph = documentGraph(hierarchy, broken);
    expect(problemNodes(graph).map((n) => `${n.id}:${n.errors}`)).toEqual(["/:1"]);
  });
});

describe("types graph", () => {
  it("builds the composition tree with supertypes, subtypes and users", () => {
    const graph = typeGraph(portfolio);
    const titles = (ids: string[]) => ids.map((id) => graph.nodes.get(id)!.title);
    expect(graph.rootId).toBe("schema:portfolio");
    const root = graph.nodes.get(graph.rootId)!;
    expect(titles(root.childIds)).toEqual(["Portfolio", "people:Person", "biblio:Citable"]);
    expect(titles(graph.nodes.get("type:Portfolio")!.childIds)).toEqual([
      "biblio:Work",
      "Project",
      "people:Author",
    ]);
    expect(titles(graph.nodes.get("type:biblio:Work")!.childIds)).toEqual([
      "biblio:Book",
      "biblio:Article",
    ]);
    const work = graph.nodes.get("type:biblio:Work")!;
    expect(titles(work.above.ids)).toEqual(["biblio:Citable"]);
    expect(titles(work.below.ids)).toEqual([
      "biblio:Book",
      "biblio:Article",
      "Portfolio",
      "Project",
    ]);
    const book = graph.nodes.get("type:biblio:Book")!;
    expect(book.fields.find((f) => f.name === "authors")).toEqual({
      name: "authors",
      value: "ref<people:Author>[]",
      source: "inherited",
      origin: "biblio:Work",
    });
    expect(book.facts[0]).toBe("discriminator: book · layout: file");
  });
});
