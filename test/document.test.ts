import { describe, expect, it } from "vitest";
import { z } from "zod";
import { analyzeContent, level, md as meta, validateDocument } from "../src/index.ts";
import { codes, md } from "./helpers.ts";

const Base = z
  .object({ title: z.string().max(40), year: z.number().int().min(1400) })
  .meta(meta({ name: "Base", abstract: true }));

const Note = Base.extend({
  date: z.iso.date(),
  at: z.iso.datetime().optional(),
  status: z.enum(["draft", "final"]).optional(),
  site: z.url().optional(),
  tags: z.array(z.string()).max(3).optional(),
  slug: z
    .string()
    .regex(/^[a-z-]+$/)
    .optional(),
  meta: z.strictObject({ source: z.string(), page: z.number().int().optional() }).optional(),
  draft: level(z.boolean().optional(), "warning"),
}).meta(
  meta({
    name: "Note",
    extends: Base,
    recommended: ["tags"],
    additional: false,
    content: z.object({
      lead: z.string().min(1),
      sections: z.object({ Summary: z.string(), "Expected answer": z.string() }),
    }),
    aliases: { "Expected answer": ["Réponse attendue"] },
  }),
);

const check = (text: string) => validateDocument(Note, text);

describe("frontmatter", () => {
  it("accepts a valid document", () => {
    const report = check(
      md(
        `title: Hello
year: 2026
date: 2026-12-07
at: 2026-12-07T09:30:00Z
status: final
site: https://example.org
tags: [a, b]
slug: hello-world
meta: { source: book, page: 12 }
type: note`,
        "Some lead text.\n\n## Summary\nShort.\n\n## Réponse attendue\nYes.\n",
      ),
    );
    expect(report.diagnostics).toEqual([]);
  });

  it("reports each broken contract once, with the type that declared it", () => {
    const report = check(
      md(
        `title: A title that is far too long for the forty characters allowed
year: 12.5
date: 2026-02-30
status: published
site: example.org
tags: [a, b, c, d]
slug: Not A Slug
meta: { page: x, extra: 1 }
draft: maybe
colour: blue`,
        "## Summary\n",
      ),
    );
    expect(
      report.diagnostics.map((d) => `${d.level}:${d.code}:${d.field ?? ""}:${d.origin}`),
    ).toEqual([
      "error:OUT_OF_RANGE:title:Base",
      "error:INVALID_FIELD_TYPE:year:Base",
      "error:INVALID_FORMAT:date:Note",
      "error:INVALID_VALUE:status:Note",
      "error:INVALID_FORMAT:site:Note",
      "error:OUT_OF_RANGE:tags:Note",
      "error:INVALID_FORMAT:slug:Note",
      "error:MISSING_FIELD:meta.source:Note",
      "error:INVALID_FIELD_TYPE:meta.page:Note",
      "error:UNKNOWN_FIELD:meta:Note",
      "warning:INVALID_FIELD_TYPE:draft:Note",
      "error:UNKNOWN_FIELD:colour:undefined",
      "error:MISSING_LEAD:lead:Note",
      "error:MISSING_SECTION:sections.Expected answer:Note",
    ]);
  });

  it("reports missing and recommended fields", () => {
    const report = check(md("title: Hello", "Lead.\n\n## Summary\n\n## Expected answer\n"));
    expect(report.diagnostics.map((d) => `${d.level}:${d.code}:${d.field}`)).toEqual([
      "error:MISSING_FIELD:year",
      "error:MISSING_FIELD:date",
      "warning:RECOMMENDED_FIELD:tags",
    ]);
    expect(report.diagnostics[0]!.message).toBe('The field "year" is required.');
  });

  it("reports a missing or invalid frontmatter", () => {
    expect(codes(check("No frontmatter.\n").errors)).toEqual([
      "MISSING_FRONTMATTER",
      "MISSING_SECTION",
      "MISSING_SECTION",
    ]);
    expect(codes(check("---\ntitle: [unclosed\n---\nText\n").errors)[0]).toBe(
      "INVALID_FRONTMATTER",
    );
  });

  it("refuses abstract types", () => {
    expect(codes(validateDocument(Base, md("title: x\nyear: 2000")).errors)).toEqual([
      "ABSTRACT_TYPE",
    ]);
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
