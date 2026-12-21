/** The three example hierarchies of `examples/`, on disk, with their runtimes. */
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { registerConference } from "../examples/conference/runtime.ts";
import { registerEugenia } from "../examples/eugenia/runtime.ts";
import { registerPortfolio } from "../examples/portfolio/runtime.ts";
import { MdHierarchyEngine, type AiProvider, type MarkdownObject } from "../src/index.ts";
import { fsSource, nodeFetcher, toSchemaUri } from "../src/node.ts";
import { codes } from "./helpers.ts";

const examples = fileURLToPath(new URL("../examples/", import.meta.url));
const temps: string[] = [];
afterAll(() => Promise.all(temps.map((d) => rm(d, { recursive: true, force: true }))));

async function load(
  name: string,
  content: string,
  schema: string,
  options: { ai?: AiProvider; dir?: string } = {},
) {
  const engine = new MdHierarchyEngine({
    fetcher: nodeFetcher(),
    ...(options.ai ? { ai: options.ai } : {}),
  });
  if (name === "portfolio") registerPortfolio(engine);
  if (name === "conference") registerConference(engine);
  if (name === "eugenia") registerEugenia(engine);
  const resolved = await engine.resolveSchema(toSchemaUri(join(examples, name, schema)));
  const { hierarchy, report } = await engine.validate(
    resolved,
    fsSource(options.dir ?? join(examples, name, content)),
  );
  return { engine, hierarchy, report };
}

/** A writable copy of an example, to break it. */
async function copy(name: string, content: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "md-schema-oop-"));
  temps.push(dir);
  await cp(join(examples, name, content), dir, { recursive: true });
  return dir;
}

async function write(dir: string, path: string, text: string): Promise<void> {
  await mkdir(dirname(join(dir, path)), { recursive: true });
  await writeFile(join(dir, path), text);
}

async function edit(dir: string, path: string, change: (text: string) => string): Promise<void> {
  const file = join(dir, path);
  await writeFile(file, change(await readFile(file, "utf8")));
}

describe("portfolio", () => {
  it("validates, with polymorphic works and federated types", async () => {
    const { report, hierarchy } = await load("portfolio", "site", "portfolio.schema.yaml");
    expect(report.diagnostics).toEqual([]);
    const root = hierarchy.root;
    expect(root.type.ancestry.map((t) => t.label)).toEqual([
      "Portfolio",
      "people:Author",
      "people:Person",
    ]);
    expect(root.childrenOf("biblio:Work").map((w) => w.type.label)).toEqual([
      "biblio:Article",
      "biblio:Book",
    ]);
    // The works cite the profile itself: a Portfolio is a people:Author.
    expect(hierarchy.get("typed-markdown")!.resolve("authors")).toEqual([root]);
  });

  it("runs native and AI methods", async () => {
    const ai: AiProvider = {
      name: "fake",
      async complete(request) {
        expect(request.prompt).toContain("Present Camille Durand (Lumen Lab) to students");
        return { tagline: "Typed documents", summary: "Camille Durand studies typed Markdown." };
      },
    };
    const { hierarchy } = await load("portfolio", "site", "portfolio.schema.yaml", { ai });
    const root = hierarchy.root;
    const bibliography = root.call<string>("bibliography");
    expect(bibliography.startsWith("@book{typed-markdown,")).toBe(true);
    expect(bibliography).toContain("author = {Camille Durand and Inès Garcia}");
    await expect(root.call("pitch", "students")).resolves.toEqual({
      tagline: "Typed documents",
      summary: "Camille Durand studies typed Markdown.",
    });
  });

  it("reports a work citing an unknown author", async () => {
    const dir = await copy("portfolio", "site");
    await edit(dir, "works/federated-schemas.md", (t) => t.replace("ines-garcia", "nobody"));
    const { report } = await load("portfolio", "site", "portfolio.schema.yaml", { dir });
    expect(codes(report.errors)).toEqual(["UNKNOWN_REF"]);
  });
});

describe("conference", () => {
  it("validates its composition", async () => {
    const { report, hierarchy } = await load("conference", "event", "conference.schema.yaml");
    expect(report.diagnostics).toEqual([]);
    const conference = hierarchy.root;
    expect(conference.childrenOf("Session").map((s) => s.title)).toEqual(["Opening", "Workshops"]);
    expect(conference.childrenOf("Talk", true)).toHaveLength(4);
    // Talks inherit the language of their session, which inherits the conference's.
    expect(hierarchy.get("schemas-in-ci")!.get("language")).toBe("en");
    expect(hierarchy.get("hands-on-federation")!.get("language")).toBe("fr");
    expect(hierarchy.get("camille-durand")!.attachments).toEqual([
      "speakers/camille-durand/portrait.svg",
    ]);
  });

  it("runs the formal checks and the native methods", async () => {
    const { hierarchy } = await load("conference", "event", "conference.schema.yaml");
    const conference = hierarchy.root;
    expect(conference.call("checkPrerequisites")).toBe(true);
    expect(conference.call("checkDates")).toEqual({ ok: true });
    for (const session of conference.childrenOf("Session"))
      expect(session.call("checkSchedule")).toEqual({ ok: true });
    expect(conference.call<string>("program").split("\n").slice(0, 3)).toEqual([
      "Opening · Auditorium",
      "  09:00  Documents Are Objects — Camille Durand (keynote, en)",
      "  10:00  Schemas in Continuous Integration — Noah Bernard (talk, en)",
    ]);
    const talk = hierarchy.get("keynote-typed-markdown")!;
    expect(talk.call<string>("toBibtex")).toContain("@inproceedings{keynote-typed-markdown,");
    // No AI provider: the deterministic fallback answers.
    await expect(talk.call("abstractFor", "students")).resolves.toEqual({ abstract: talk.lead });
  });

  it("detects overlapping talks and cyclic prerequisites", async () => {
    const dir = await copy("conference", "event");
    await edit(dir, "program/opening/schemas-in-ci.md", (t) => t.replace("T10:00:00", "T09:45:00"));
    await edit(dir, "program/opening/keynote-typed-markdown.md", (t) =>
      t.replace(
        "books: [typed-markdown]",
        "books: [typed-markdown]\nprerequisites: [hands-on-federation]",
      ),
    );
    const { report, hierarchy } = await load("conference", "event", "conference.schema.yaml", {
      dir,
    });
    expect(codes(report.errors)).toEqual(["CYCLE_DETECTED"]);
    expect(hierarchy.root.call("checkPrerequisites")).toBe(false);
    const opening = hierarchy.root.childrenOf("Session")[0]!;
    expect(opening.call("checkSchedule")).toMatchObject({
      ok: false,
      message: '"Documents Are Objects" overlaps "Schemas in Continuous Integration"',
    });
  });
});

describe("eugenia", () => {
  it("validates the demo wiki of eugenia", async () => {
    const { report, hierarchy } = await load("eugenia", "demo-wiki", "eugenia.schema.yaml");
    // The demo wiki has a knowledge item that "needs a source", on purpose.
    expect(report.diagnostics.map((d) => `${d.code} ${d.path}`)).toEqual([
      "RECOMMENDED_FIELD wiki/science/astronomy/first-exoplanet/index.md",
    ]);
    const count = (type: string) => hierarchy.ofType(type).length;
    expect([
      count("Category"),
      count("Knowledge"),
      count("Flashcard"),
      count("Source"),
      count("Section"),
    ]).toEqual([6, 6, 7, 4, 4]);
    expect(hierarchy.ofType("Discussion")).toHaveLength(4);
    // Categories are ordered by `order`, then title.
    const wiki = hierarchy.root.children[0]!;
    expect(wiki.childrenOf("Category").map((c) => c.title)).toEqual([
      "Religion and beliefs",
      "Science",
      "Philosophy and thought",
      "History",
    ]);
  });

  it("brings the behaviour of the data model as methods", async () => {
    const { hierarchy } = await load("eugenia", "demo-wiki", "eugenia.schema.yaml");
    const blackMoon = hierarchy.get("01M6GA4610GKWKVM8WDX8DG6R2")!;
    expect(blackMoon.call("learningTargets")).toEqual(["Black Moon"]);
    const card = blackMoon.children[0]!;
    expect(card.call("quizItem")).toEqual({
      question:
        "What is the name of the apogee of the lunar orbit, which astrologers also call Lilith?",
      answer: "The Black Moon",
    });
    // Visibility is inherited: the flashcard declares none, its knowledge item is public.
    expect(card.get("visibility")).toBe("public");
    const article = hierarchy.get("01M6BK4140P9T3R69AH4Y8K1PA")!;
    expect((article.call("filedIn") as MarkdownObject).title).toBe("Religion and beliefs");
    expect(article.call<string>("toBibtex")).toBe(
      "@article{01M6BK4140P9T3R69AH4Y8K1PA,\n  title = {Article on Lilith},\n  author = {Jane Doe},\n  year = {2019},\n  url = {https://example.org/lilith}\n}",
    );
    const science = hierarchy.get("01M6BPHWR00VX9TQG7VPS616CF")!;
    await expect(science.call("describe")).resolves.toEqual({
      description: "It covers: Astronomy.",
    });
  });

  it("reports a public page under a private one, a misplaced page and a wrong summary", async () => {
    const dir = await copy("eugenia", "demo-wiki");
    await edit(dir, "wiki/history/index.md", (t) =>
      t.replace(/visibility: \w+/, "visibility: private"),
    );
    await write(
      dir,
      "wiki/history/napoleon/index.md",
      "---\nid: 01M6ZZZZZZZZZZZZZZZZZZZZZZ\ntype: knowledge\ntitle: Napoleon\nvisibility: public\n---\n\n**Napoleon** was crowned in 1804.\n",
    );
    await write(
      dir,
      "wiki/science/astronomy/apogee/what-is-the-name-of-the-point-of/sub/index.md",
      "---\nid: 01M6YYYYYYYYYYYYYYYYYYYYYY\ntype: flashcard\ntitle: Nested\n---\n",
    );
    await edit(dir, "wiki/science/_summary.md", (t) =>
      t.replace("scope: private", "scope: public"),
    );
    const { report } = await load("eugenia", "demo-wiki", "eugenia.schema.yaml", { dir });
    expect(report.diagnostics.map((d) => d.code).sort()).toEqual(
      [
        "ANCESTOR_CONSTRAINT",
        "INVALID_ENUM_VALUE",
        "MISSING_HEADING",
        "MISSING_HEADING",
        "RECOMMENDED_FIELD",
        "RECOMMENDED_FIELD",
        "UNEXPECTED_CHILD",
      ].sort(),
    );
  });
});
