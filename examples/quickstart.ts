/**
 * The quick start of the README, runnable as is: two schema modules held in memory (one
 * imports the other under a namespace), a notebook of one note, a native method.
 */
import {
  MdHierarchyEngine,
  memoryFetcher,
  memorySource,
  type MarkdownObject,
} from "../src/index.ts";

const base = `
schema: md-hierarchy/v1
name: base
types:
  Document:
    abstract: true
    frontmatter:
      required: [id, title]
      fields: { id: string, title: string }
  Citable:
    interface: true
    frontmatter:
      fields: { date: date, authors: "string[]" }
    methods:
      toBibtex: { kind: native, params: { citeKey: string }, returns: string }
`;

const notes = `
schema: md-hierarchy/v1
name: notes
imports:
  base: ./base.yaml
root: Notebook
types:
  Notebook:
    layout: folder
    index: optional
    children:
      - { pattern: "*", types: [ResearchNote] }
  ResearchNote:
    extends: base:Document
    implements: [base:Citable]
    layout: file
    frontmatter:
      required: [date, tags]
      fields: { tags: "string[]" }
    content:
      headings: [Summary]
`;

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
  const engine = new MdHierarchyEngine({
    fetcher: memoryFetcher({ "memory:/base.yaml": base, "memory:/notes.yaml": notes }),
  });

  // The code of a method is registered at runtime: a schema never carries code.
  engine.registerMethod(
    "base:Citable",
    "toBibtex",
    (doc, citeKey: string) =>
      `@misc{${citeKey},\n  title = {${doc.title}},\n  year = {${String(doc.get("date")).slice(0, 4)}}\n}`,
  );

  const schema = await engine.resolveSchema("memory:/notes.yaml");
  const { hierarchy, report } = await engine.validate(
    schema,
    memorySource({ "neuro-symbolic.md": note }),
  );
  if (!report.valid) throw new Error(JSON.stringify(report.errors, null, 2));

  const doc = hierarchy.get("neuro-symbolic") as MarkdownObject & {
    toBibtex(citeKey: string): string;
  };
  return doc.toBibtex("hybrid2026");
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(await quickstart());
