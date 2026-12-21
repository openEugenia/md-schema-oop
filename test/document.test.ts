import { describe, expect, it } from "vitest";
import { analyzeContent, parseMarkdownDocument } from "../src/index.ts";
import { codes, md, setup } from "./helpers.ts";

const schemas = {
  "main.yaml": `
name: main
types:
  Abstract: { abstract: true }
  Note:
    frontmatter:
      required: [title, date]
      recommended: [tags]
      additional: false
      fields:
        title: { type: string, maxLength: 40 }
        date: date
        at: datetime
        status: { enum: [draft, final] }
        stars: { type: integer, min: 0, max: 5 }
        site: url
        tags: { type: "string[]", unique: true, maxItems: 3 }
        slug: { type: string, pattern: "^[a-z-]+$" }
        meta:
          type: object
          required: [source]
          additional: false
          fields: { source: string, page: integer }
        sizes: { type: map, values: number }
        author: ref<Note>
    content:
      lead: required
      headings:
        required: [Summary, Expected answer]
        aliases: { Expected answer: [Réponse attendue] }
`,
};

async function check(text: string, type = "Note") {
  const { engine, schema } = await setup(schemas);
  return engine.validateDocument(schema, parseMarkdownDocument(text, "note.md"), type);
}

describe("frontmatter", () => {
  it("accepts a valid document", async () => {
    const report = await check(
      md(
        `title: Hello
date: 2026-12-07
at: 2026-12-07T09:30:00Z
status: final
stars: 4
site: https://example.org
tags: [a, b]
slug: hello-world
meta: { source: book, page: 12 }
sizes: { small: 1, large: 3.5 }
author: other-note
type: note`,
        "Some lead text.\n\n## Summary\nShort.\n\n## Réponse attendue\nYes.\n",
      ),
    );
    expect(report.diagnostics).toEqual([]);
    expect(report.valid).toBe(true);
  });

  it("reports each broken contract", async () => {
    const report = await check(
      md(
        `title: A title that is far too long for the forty characters allowed
date: 2026-02-30
at: tomorrow
status: published
stars: 4.5
site: example.org
tags: [a, a, b, c]
slug: Not A Slug
meta: { page: x, extra: 1 }
sizes: { small: big }
colour: blue`,
        "## Summary\n",
      ),
    );
    expect(report.valid).toBe(false);
    expect(codes(report.diagnostics)).toEqual([
      "INVALID_LENGTH",
      "INVALID_FIELD_TYPE",
      "INVALID_FIELD_TYPE",
      "INVALID_ENUM_VALUE",
      "INVALID_FIELD_TYPE",
      "INVALID_FIELD_TYPE",
      "TOO_MANY_ITEMS",
      "DUPLICATE_ITEM",
      "PATTERN_MISMATCH",
      "MISSING_FIELD",
      "INVALID_FIELD_TYPE",
      "UNKNOWN_FIELD",
      "INVALID_FIELD_TYPE",
      "UNKNOWN_FIELD",
      "MISSING_LEAD",
      "MISSING_HEADING",
    ]);
    const fields = report.diagnostics.map((d) => d.field).filter(Boolean);
    expect(fields).toContain("meta.page");
    expect(fields).toContain("sizes.small");
  });

  it("reports missing and recommended fields", async () => {
    const report = await check(md("title: Hello"));
    expect(report.diagnostics.map((d) => `${d.level}:${d.code}:${d.field ?? ""}`)).toEqual([
      "error:MISSING_FIELD:date",
      "warning:RECOMMENDED_FIELD:tags",
      "error:MISSING_LEAD:",
      "error:MISSING_HEADING:",
      "error:MISSING_HEADING:",
    ]);
  });

  it("reports a missing or invalid frontmatter", async () => {
    expect(codes((await check("No frontmatter.\n")).errors)).toEqual([
      "MISSING_FRONTMATTER",
      "MISSING_HEADING",
      "MISSING_HEADING",
    ]);
    expect(codes((await check("---\ntitle: [unclosed\n---\nText\n")).errors)[0]).toBe(
      "INVALID_FRONTMATTER",
    );
  });

  it("refuses abstract types", async () => {
    expect(codes((await check(md("title: x"), "Abstract")).errors)).toEqual(["ABSTRACT_TYPE"]);
  });
});

describe("content analysis", () => {
  it("reads the lead, headings, sections and links", () => {
    const analysis = analyzeContent(
      "# Title\n\nThe **lead**, with [a link](../a/index.md).\n\n## First\nBody ![img](i.png)\n\n### Sub\nMore\n\n## Second\n[ref]: https://example.org\n",
    );
    expect(analysis.lead).toBe("The **lead**, with [a link](../a/index.md).");
    expect(analysis.headings.map((h) => `${h.depth}:${h.text}`)).toEqual([
      "1:Title",
      "2:First",
      "3:Sub",
      "2:Second",
    ]);
    expect(analysis.sections.get("First")).toBe("Body ![img](i.png)\n\n### Sub\nMore");
    expect(analysis.links.map((l) => `${l.kind}:${l.url}`)).toEqual([
      "link:../a/index.md",
      "image:i.png",
      "definition:https://example.org",
    ]);
  });
});
