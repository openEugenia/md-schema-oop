import { describe, expect, it } from "vitest";
import { matchPattern, memorySource, type MarkdownObject } from "../src/index.ts";
import { codes, md, setup, validateFiles } from "./helpers.ts";

const schemas = {
  "main.yaml": `
name: main
root: Site
orderBy: order
types:
  Site:
    layout: folder
    index: optional
    children:
      - { pattern: "pages/*", types: [Page], default: Article, minItems: 1 }
      - { pattern: "people/*", types: [Person], maxItems: 2 }
      - { pattern: _meta, types: [Meta] }
  Visible:
    interface: true
    frontmatter:
      fields: { visibility: { enum: [public, private], inherit: true, default: private } }
    rules:
      - { rule: ancestors, field: visibility, when: public, expect: public }
  Page:
    abstract: true
    implements: [Visible]
    frontmatter:
      required: [id]
      fields:
        id: string
        title: string
        order: number
        author: ref<Person>
        related: "ref<Page>[]"
        attachment: file
        next: "ref<Page>[]"
    rules:
      - { rule: acyclic, field: next }
      - { rule: unique, field: title, scope: siblings }
    links:
      - { forbidSelfLink: true, targetTypes: [Page, Person] }
  Article:
    extends: Page
    layout: folder
    children: [{ types: [Article, Note] }]
  Note:
    extends: Page
    layout: file
  Person:
    layout: file
    frontmatter: { required: [id, name], fields: { id: string, name: string } }
  Meta:
    layout: file
`,
};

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
    `${"  ".repeat(depth)}${o.type.label} ${o.path || "/"}`,
    ...o.children.flatMap((c) => tree(c, depth + 1)),
  ];
}

describe("typing by position and discriminator", () => {
  it("builds the typed tree", async () => {
    const { report, hierarchy } = await validateFiles(schemas, site);
    expect(report.diagnostics).toEqual([]);
    expect(tree(hierarchy.root)).toEqual([
      "Site /",
      "  Article pages/basics", // order: 1
      "  Article pages/intro", // order: 2
      "    Note pages/intro/detail.md",
      "  Person people/ada.md",
      "  Meta _meta.md", // a reserved name, selected by an explicit pattern
    ]);
    expect(hierarchy.root.attachments).toEqual(["README.md"]);
    expect(hierarchy.get("intro")!.attachments).toEqual(["pages/intro/image.png"]);
    expect(hierarchy.get("hidden")).toBeUndefined();
  });

  it("inherits values from the ancestors and uses defaults", async () => {
    const { hierarchy } = await validateFiles(schemas, site);
    expect(hierarchy.get("detail")!.get("visibility")).toBe("public");
    expect(hierarchy.get("basics")!.get("visibility")).toBe("private");
    expect(hierarchy.get("detail")!.resolve("author")).toBe(hierarchy.get("ada"));
    expect(hierarchy.get("detail")!.is("Visible")).toBe(true);
    expect(hierarchy.at("pages/intro/index.md")).toBe(hierarchy.get("intro"));
    expect(hierarchy.ofType("Page").map((o) => o.id)).toEqual(["basics", "intro", "detail"]);
  });

  it("reports wrong, unknown and unexpected types", async () => {
    const { report, hierarchy } = await validateFiles(schemas, {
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
    expect(hierarchy.get("y")!.type.label).toBe("Article");
    expect(hierarchy.at("pages/z")!.form).toBe("virtual");
    expect(hierarchy.get("w")!.parent!.path).toBe("pages/z");
    expect(hierarchy.get("draft")!.slot).toBeUndefined();
  });

  it("checks the cardinality of children", async () => {
    const { report } = await validateFiles(schemas, {
      "people/a.md": md("type: person\nid: a\nname: A"),
      "people/b.md": md("type: person\nid: b\nname: B"),
      "people/c.md": md("type: person\nid: c\nname: C"),
    });
    expect(codes(report.errors)).toEqual(["MIN_CHILDREN_NOT_MET", "MAX_CHILDREN_EXCEEDED"]);
  });
});

describe("graph checks", () => {
  it("checks references, files and links", async () => {
    const { report } = await validateFiles(schemas, {
      ...site,
      "pages/intro/detail.md": md(
        "type: note\nid: detail\nauthor: nobody\nrelated: [ada]\nattachment: missing.pdf",
        "[Myself](detail.md), [nowhere](../gone/index.md), [the readme](../../README.md), [web](https://example.org).",
      ),
    });
    expect(report.diagnostics.map((d) => `${d.level}:${d.code}`)).toEqual([
      "error:UNKNOWN_REF",
      "error:INVALID_REF_TYPE",
      "error:FILE_NOT_FOUND",
      "error:SELF_LINK_FORBIDDEN",
      "warning:BROKEN_LINK",
      "error:INVALID_LINK_TARGET_TYPE",
    ]);
  });

  it("checks ancestors, uniqueness, cycles and identifiers", async () => {
    const { report } = await validateFiles(schemas, {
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
    const { engine, schema } = await setup(schemas);
    const hierarchy = await engine.loadHierarchy(
      schema,
      memorySource({ "site/pages/a/index.md": md("id: a"), "other/x.md": "x" }),
      { root: "site" },
    );
    expect(hierarchy.objects.map((o) => o.path)).toEqual(["", "pages/a"]);
    const article = await engine.loadHierarchy(
      schema,
      memorySource({ "index.md": md("id: top") }),
      {
        rootType: "Article",
      },
    );
    expect(article.root.type.label).toBe("Article");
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
