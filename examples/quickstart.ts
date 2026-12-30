/**
 * The quick start of the README, runnable as is: a notebook of research notes. `ResearchNote`
 * extends `Document` and implements the `Citable` interface, whose method it inherits.
 */
import { z } from "zod";
import { defineSchema, md, memorySource, slot, validate } from "../src/index.ts";

const Document = z
  .object({ id: z.string(), title: z.string().min(1) })
  .meta(md({ name: "Document", abstract: true }));

const Citable = z.object({ date: z.iso.date(), authors: z.array(z.string()).optional() }).meta(
  md({
    name: "Citable",
    interface: true,
    methods: {
      toBibtex: (doc, citeKey: string) =>
        `@misc{${citeKey},\n  title = {${doc.title}},\n  year = {${String(doc.get("date")).slice(0, 4)}}\n}`,
    },
  }),
);

const ResearchNote = Document.extend({
  ...Citable.shape,
  tags: z.array(z.string()).min(1),
}).meta(
  md({
    name: "ResearchNote",
    extends: Document,
    implements: [Citable],
    layout: "file",
    content: z.object({ sections: z.object({ Summary: z.string() }) }),
  }),
);

const Notebook = z.object({}).meta(
  md({
    name: "Notebook",
    layout: "folder",
    index: "optional",
    children: [slot("*", ResearchNote)],
  }),
);

const notes = defineSchema({ name: "notes", root: Notebook });

const note = `---
type: research-note
id: neuro-symbolic
title: Neuro-symbolic hybridization
date: 2026-12-07
tags: [ai, logic]
---

Hybrid systems combine learning and reasoning.

## Summary

Hybrid systems.
`;

export async function quickstart(): Promise<string> {
  const { hierarchy, report } = await validate(notes, memorySource({ "neuro-symbolic.md": note }));
  if (!report.valid) throw new Error(JSON.stringify(report.errors, null, 2));
  const doc = hierarchy.get("neuro-symbolic")!.as(ResearchNote);
  console.assert(doc.fields.tags.includes("ai")); // the fields are typed: string[]
  return doc.call<string>("toBibtex", "hybrid2026");
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(await quickstart());
