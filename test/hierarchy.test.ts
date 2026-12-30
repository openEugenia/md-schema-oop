import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  acyclic,
  ancestors,
  defineSchema,
  file,
  inherit,
  loadHierarchy,
  matchPattern,
  md as meta,
  memorySource,
  ref,
  slot,
  unique,
  type MarkdownObject,
} from "../src/index.ts";
import { codes, md, validateFiles } from "./helpers.ts";

const Visible = z
  .object({ visibility: inherit(z.enum(["public", "private"]).default("private")) })
  .meta(
    meta({
      name: "Visible",
      interface: true,
      rules: [ancestors("visibility", { when: "public", expect: "public" })],
    }),
  );

const Person = z
  .object({ id: z.string(), name: z.string() })
  .meta(meta({ name: "Person", layout: "file" }));

const Page = z
  .object({
    ...Visible.shape,
    id: z.string(),
    title: z.string().optional(),
    order: z.number().optional(),
    author: ref(Person).optional(),
    related: z.array(ref("Page")).optional(),
    attachment: file().optional(),
    next: z.array(ref("Page")).optional(),
  })
  .meta(
    meta({
      name: "Page",
      abstract: true,
      implements: [Visible],
      rules: [acyclic("next"), unique("title")],
      links: [{ forbidSelf: true, targets: ["Page", Person] }],
    }),
  );

const Article = Page.extend({}).meta(
  meta({
    name: "Article",
    extends: Page,
    layout: "folder",
    children: [slot("*", ["Article", "Note"])],
  }),
);
const Note = Page.extend({}).meta(meta({ name: "Note", extends: Page, layout: "file" }));
const Meta = z.object({}).meta(meta({ name: "Meta", layout: "file" }));

const Site = z.object({}).meta(
  meta({
    name: "Site",
    layout: "folder",
    index: "optional",
    children: [
      slot("pages/*", Page, { default: Article, min: 1 }),
      slot("people/*", Person, { max: 2 }),
      slot("_meta", Meta),
    ],
  }),
);

const schema = defineSchema({ name: "site", root: Site, types: [Article, Note], orderBy: "order" });

const site = {
  "README.md": "# Site\n",
  "_meta.md": md("type: meta"),
  "_private/notes.md": md("type: note\nid: hidden"),
  "people/ada.md": md("type: person\nid: ada\nname: Ada"),
  "pages/intro/index.md": md(
    "id: intro\ntitle: Intro\nvisibility: public\norder: 2",
    "See [basics](../basics/index.md) and ![a picture](image.png).",
  ),
  "pages/intro/image.png": "binary",
  "pages/intro/detail.md": md(
    "type: note\nid: detail\ntitle: Detail\nauthor: ada\nattachment: image.png",
  ),
  "pages/basics/index.md": md(
    "type: article\nid: basics\ntitle: Basics\norder: 1",
    "Back to [the intro](../intro/index.md), by [Ada](../../people/ada.md).",
  ),
};

function tree(o: MarkdownObject, depth = 0): string[] {
  return [
    `${"  ".repeat(depth)}${o.type.name} ${o.path || "/"}`,
    ...o.children.flatMap((c) => tree(c, depth + 1)),
  ];
}

describe("typing by position and discriminator", () => {
  it("builds the typed tree", async () => {
    const { report, hierarchy } = await validateFiles(schema, site);
    expect(report.diagnostics).toEqual([]);
    expect(tree(hierarchy.root)).toEqual([
      "Site /",
      "  Article pages/basics",
      "  Article pages/intro",
      "    Note pages/intro/detail.md",
      "  Person people/ada.md",
      "  Meta _meta.md",
    ]);
    expect(hierarchy.root.attachments).toEqual(["README.md"]);
    expect(hierarchy.get("intro")!.attachments).toEqual(["pages/intro/image.png"]);
    expect(hierarchy.get("hidden")).toBeUndefined();
  });

  it("inherits values, uses defaults, resolves references and types the fields", async () => {
    const { hierarchy } = await validateFiles(schema, site);
    const detail = hierarchy.get("detail")!;
    expect(detail.get("visibility")).toBe("public");
    expect(hierarchy.get("basics")!.get("visibility")).toBe("private");
    expect(detail.resolve("author")).toBe(hierarchy.get("ada"));
    expect(detail.references().map((r) => `${r.path}→${r.target?.id}`)).toEqual(["author→ada"]);
    expect(detail.is(Visible)).toBe(true);
    expect(detail.is("Page")).toBe(true);
    const typed = detail.as(Note);
    expect(typed.fields.author).toBe("ada");
    expect(() => detail.as(Article)).toThrow(/is a "Note"/);
    expect(hierarchy.at("pages/intro/index.md")).toBe(hierarchy.get("intro"));
    expect(hierarchy.ofType(Page).map((o) => o.id)).toEqual(["basics", "intro", "detail"]);
  });

  it("reports wrong, unknown and unexpected types", async () => {
    const { report, hierarchy } = await validateFiles(schema, {
      ...site,
      "pages/x/index.md": md("type: person\nid: x\nname: X"),
      "pages/y/index.md": md("type: unicorn\nid: y"),
      "pages/z/w/index.md": md("id: w"),
      "drafts/index.md": md("type: article\nid: draft"),
    });
    expect(codes(report.diagnostics)).toEqual([
      "INVALID_CHILD_TYPE",
      "INVALID_LAYOUT",
      "UNKNOWN_TYPE",
      "MISSING_INDEX",
      "UNEXPECTED_CHILD",
    ]);
    expect(hierarchy.get("y")!.type.name).toBe("Article");
    expect(hierarchy.at("pages/z")!.form).toBe("virtual");
    expect(hierarchy.get("w")!.parent!.path).toBe("pages/z");
    expect(hierarchy.get("draft")!.slot).toBeUndefined();
  });

  it("checks the cardinality of children", async () => {
    const { report } = await validateFiles(schema, {
      "people/a.md": md("type: person\nid: a\nname: A"),
      "people/b.md": md("type: person\nid: b\nname: B"),
      "people/c.md": md("type: person\nid: c\nname: C"),
    });
    expect(codes(report.errors)).toEqual(["MIN_CHILDREN_NOT_MET", "MAX_CHILDREN_EXCEEDED"]);
  });
});

describe("graph checks", () => {
  it("checks references, files and links", async () => {
    const { report } = await validateFiles(schema, {
      ...site,
      "pages/intro/detail.md": md(
        "type: note\nid: detail\nauthor: nobody\nrelated: [ada]\nattachment: missing.pdf",
        "[Myself](detail.md), [nowhere](../gone/index.md), [the readme](../../README.md), [web](https://example.org).",
      ),
    });
    expect(report.diagnostics.map((d) => `${d.level}:${d.code}:${d.field ?? ""}`)).toEqual([
      "error:UNKNOWN_REF:author",
      "error:INVALID_REF_TYPE:related[0]",
      "error:FILE_NOT_FOUND:attachment",
      "error:SELF_LINK_FORBIDDEN:",
      "warning:BROKEN_LINK:",
      "error:INVALID_LINK_TARGET_TYPE:",
    ]);
    expect(report.diagnostics[0]!.message).toBe('"author" refers to an unknown document "nobody".');
  });

  it("checks ancestors, uniqueness, cycles and identifiers", async () => {
    const { report } = await validateFiles(schema, {
      "pages/secret/index.md": md("id: secret\ntitle: Secret\nvisibility: private\nnext: [leak]"),
      "pages/secret/leak.md": md(
        "type: note\nid: leak\ntitle: Leak\nvisibility: public\nnext: [other]",
      ),
      "pages/secret/other.md": md("type: note\nid: other\ntitle: Leak\nnext: [secret]"),
      "pages/copy-1/index.md": md("id: copy\ntitle: Copy 1"),
      "pages/copy-2/index.md": md("id: copy\ntitle: Copy 2"),
    });
    expect(codes(report.diagnostics)).toEqual([
      "DUPLICATE_ID",
      "ANCESTOR_CONSTRAINT",
      "CYCLE_DETECTED",
      "NOT_UNIQUE",
    ]);
    expect(report.diagnostics.find((d) => d.code === "ANCESTOR_CONSTRAINT")!.origin).toBe(
      "Visible",
    );
    expect(report.diagnostics.find((d) => d.code === "CYCLE_DETECTED")!.message).toBe(
      '"next" forms a cycle: Secret → Leak → Leak → Secret.',
    );
  });
});

describe("loading", () => {
  it("loads a subfolder of a source and an explicit root type", async () => {
    const hierarchy = await loadHierarchy(
      schema,
      memorySource({ "site/pages/a/index.md": md("id: a"), "other/x.md": "x" }),
      { root: "site" },
    );
    expect(hierarchy.objects.map((o) => o.path)).toEqual(["", "pages/a"]);
    const article = await loadHierarchy(schema, memorySource({ "index.md": md("id: top") }), {
      rootType: Article,
    });
    expect(article.root.type.name).toBe("Article");
    expect(article.root.id).toBe("top");
  });

  it("matches reserved names only explicitly", () => {
    const ignore = ["_*", ".*"];
    expect(matchPattern("*", "_summary", ignore)).toBe(false);
    expect(matchPattern("_*", "_summary", ignore)).toBe(true);
    expect(matchPattern("_summary.public", "_summary.public", ignore)).toBe(true);
    expect(matchPattern("talks/*", "talks/keynote", ignore)).toBe(true);
    expect(matchPattern("talks/*", "talks/a/b", ignore)).toBe(false);
  });
});
