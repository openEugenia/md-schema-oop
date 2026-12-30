# md-schema-oop

> **Hierarchies of Markdown documents as typed objects, with Zod.**

`md-schema-oop` is a *local-first* TypeScript library that brings the mechanisms of
**object-oriented programming** to trees of Markdown files:

* a **document type** is a [Zod](https://zod.dev) object schema with `md` metadata;
* types **inherit** from each other (`extends`) and **implement** interfaces (mixins), and a
  document is validated against its type *and every ancestor*;
* a document's **position** in the tree, together with its frontmatter `type:`, decides its type;
* documents **reference** each other, and **rules** constrain the whole tree;
* every document becomes a **`MarkdownObject`** with **methods**: plain functions, deterministic
  formal checks, or language models under a Zod contract;
* a **graph component** (React, xyflow) unfolds the hierarchy around the active card, after the
  graph of Eugenia.

It is extracted from [Eugenia](https://github.com/openEugenia/eugenia), a personal knowledge
wiki on git. Eugenia's storage format is [one of the examples](#eugenia).

**Status: 0.2, working draft.** Version 0.1 described schemas in YAML. 0.2 rewrites them in Zod,
which removes the custom schema language and gives typed fields; see
[design decisions](#design-decisions-v02) and [open questions](#open-questions).

![The documents view: a talk of the conference example, its branch, its sibling, and its two groups unfolded](docs/graph-documents.png)

---

## Table of contents

1. [Quick start](#quick-start)
2. [Concepts](#concepts)
3. [Type metadata](#type-metadata)
4. [Schema options](#schema-options)
5. [Typed Markdown objects and methods](#typed-markdown-objects-and-methods)
6. [Validation and diagnostics](#validation-and-diagnostics)
7. [The graph view](#the-graph-view)
8. [Examples](#examples)
9. [From Eugenia to md-schema-oop](#from-eugenia-to-md-schema-oop)
10. [Sharing and extending schemas](#sharing-and-extending-schemas)
11. [API reference](#api-reference)
12. [CLI and CI](#cli-and-ci)
13. [Design decisions (v0.2)](#design-decisions-v02)
14. [Open questions](#open-questions)
15. [Known limits and roadmap](#known-limits-and-roadmap)
16. [Development](#development)

---

## Quick start

```bash
pnpm add md-schema-oop zod      # not on npm yet: use this repository as a git dependency
```

A notebook of research notes. `ResearchNote` extends `Document` and implements the `Citable`
interface, whose method it inherits. This is [`examples/quickstart.ts`](examples/quickstart.ts),
run by the tests.

```ts
import { z } from "zod";
import { defineSchema, md, memorySource, slot, validate } from "md-schema-oop";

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

const ResearchNote = Document.extend({ ...Citable.shape, tags: z.array(z.string()).min(1) }).meta(
  md({
    name: "ResearchNote",
    extends: Document,
    implements: [Citable],
    layout: "file",
    content: z.object({ sections: z.object({ Summary: z.string() }) }),
  }),
);

const Notebook = z.object({}).meta(
  md({ name: "Notebook", layout: "folder", index: "optional", children: [slot("*", ResearchNote)] }),
);

const notes = defineSchema({ name: "notes", root: Notebook });

const { hierarchy, report } = await validate(notes, memorySource({
  "neuro-symbolic.md": `---
type: research-note
id: neuro-symbolic
title: Neuro-symbolic hybridization
date: 2026-12-07
tags: [ai, logic]
---

Hybrid systems combine learning and reasoning.

## Summary

Hybrid systems.
`,
}));
if (!report.valid) throw new Error(JSON.stringify(report.errors, null, 2));

const note = hierarchy.get("neuro-symbolic")!.as(ResearchNote);
note.fields.tags;                     // string[]: the fields are typed by Zod
console.log(note.call("toBibtex", "hybrid2026"));
// @misc{hybrid2026,
//   title = {Neuro-symbolic hybridization},
//   year = {2026}
// }
```

On disk, use `fsSource(dir)` from `md-schema-oop/node`, or the [CLI](#cli-and-ci).

---

## Concepts

### A document type is a Zod object with metadata

```ts
export const Book = Work.extend({
  publisher: z.string().min(1),
  isbn: z.string().regex(/^97[89]-?\d{1,5}-?\d+-?\d+-?[\dX]$/).optional(),
}).meta(md({ name: "biblio:Book", extends: Work, methods: { bibtexEntry: () => "book" } }));
```

The fields are plain Zod: `z.iso.date()`, `z.url()`, `z.enum([…])`, `z.array(…).min(1)`, unions,
nested objects, refinements, custom messages. Four helpers add what Markdown hierarchies need:

| Helper | Meaning |
| --- | --- |
| `ref(Author)`, `ref("Talk")`, `ref([Source, "Discussion"], { level: "warning" })` | The identifier of another document. The hierarchy pass checks that it exists (`UNKNOWN_REF`) and has one of the accepted types (`INVALID_REF_TYPE`). |
| `file()` | A path relative to the document, which must exist (`FILE_NOT_FOUND`). |
| `inherit(schema)` | When absent, the field takes the value of the nearest ancestor that declares it. Eugenia's visibility and the language of a talk work this way. |
| `level(schema, "warning")` | The problems of this field are warnings. |

`md({…})` is a typed helper for `.meta({ md: {…} })`; both spellings work.

### Inheritance and interfaces

* `extends: Parent` declares the lineage, and `Parent.extend({…})` brings the parent's fields.
* `implements: [Interface]` composes mixins, and `{ ...Interface.shape, … }` brings their
  fields. An interface (`interface: true`) or an abstract type (`abstract: true`) is never the
  type of a document.
* A document is validated against **its type and all its ancestors**. A subtype can therefore
  narrow a field (Eugenia's `PrivateSummary` fixes `scope: z.literal("private")`) but never
  widen it. Anything valid for the subtype is valid for its parents.
* Everything else merges along the **method resolution order**: the type, its parent chain, then
  its interfaces. Rules, link rules, content contracts and recommended fields accumulate. The
  most specific `children`, layout and methods win. So a method of an interface can call a
  method that a subtype overrides (template method): `biblio:Citable.toBibtex()` asks
  `bibtexEntry()`, which `Book`, `Article`, `Talk` and Eugenia's `Source` redefine.

### Typing by position and frontmatter

```ts
children: [
  slot("speakers/*", Author, { min: 1 }),      // file or folder, any concrete people:Author
  slot("program/*", Session, { min: 1 }),
  slot("_index", "SourceIndex", { max: 1 }),   // a reserved name, selected explicitly
]
```

For each position, the loader takes the entries under the parent folder whose path matches the
pattern. An entry is a folder with an `index.md`, a `.md` file, or a folder without index that
holds documents. `*` matches one segment. A reserved name (`_x`, `.x`) only matches a pattern
segment that does not start with a wildcard.

A child then gets its type:

1. without `type:`, the type is the position's `default`;
2. with `type: x`, it is the accepted type whose discriminator contains `x`. Concrete
   subtypes count, so `slot("works/*", Work)` accepts a `book` and an `article`. Two types may
   share a discriminator when their positions tell them apart;
3. a type known elsewhere gives `INVALID_CHILD_TYPE`, and an unknown one gives `UNKNOWN_TYPE`.

A folder no position accepts is reported (`UNEXPECTED_CHILD`). Other files are **attachments**
of the nearest document.

### Content

`content` is a Zod schema checked against what the body says:

```ts
content: z.object({
  lead: z.string().min(1, "A talk starts with its abstract."),         // text before the first ##
  sections: z.object({ Question: z.string(), "Expected answer": z.string() }), // ## sections
  headings: z.array(z.string().regex(/^(user|eugenia) · /)),          // every ## heading
}),
aliases: { "Expected answer": ["Réponse attendue"] },                   // other spellings
contentLevel: "warning",
```

### Rules and links

```ts
rules: [
  ancestors("visibility", { when: "public", expect: "public" }), // no public page under a private one
  acyclic("prerequisites"),                                      // no cycle in this ref graph
  unique("starts", { scope: "siblings", level: "warning" }),     // or scope: "global"
],
links: [{ targets: ["Talk", Session, Author], forbidSelf: true }],
```

Every internal link must point to an existing file or document (`BROKEN_LINK`). Link rules apply
to links, not to images.

### Methods

```ts
methods: {
  program: (conference) => …,                                  // native: a plain function
  checkSchedule: formal((session) => ({ ok, message, witnesses })), // deterministic check
  checkPrerequisites: formal.acyclic("prerequisites"),         // built-in formal check
  abstractFor: ai({                                            // a model under contract
    prompt: (talk, audience: "students" | "practitioners") => `Rewrite … ${talk.lead}`,
    output: z.strictObject({ abstract: z.string().max(500) }),
    maxTokens: 200,
    timeoutMs: 20_000,
    fallback: (talk) => ({ abstract: talk.lead }),
  }),
}
```

* **`ai`** methods call the **`AiProvider`** given to `validate` / `loadHierarchy` /
  `instantiate`. The provider receives the prompt and the output contract as JSON Schema; its
  answer is parsed (inside a code fence if needed) and checked by the Zod contract. If the
  provider is missing, fails, exceeds `timeoutMs` or breaks the contract, the deterministic
  `fallback` answers instead. The library depends on no model or SDK.
* Every call can be traced (`onTrace`): object, type, method, kind, defining type (`origin`),
  outcome, fallback reason, duration.

---

## Type metadata

| Key | Meaning |
| --- | --- |
| `name` | Label of the type; shared types carry their namespace by convention (`biblio:Book`) |
| `description` | Free text (shown in the graph) |
| `extends`, `implements` | Parent type, interfaces |
| `abstract`, `interface` | Not the type of a document |
| `discriminator` | Values of `type:` selecting it (default: kebab-case of the name) |
| `layout`, `index` | `folder` (`<dir>/index.md`), `file` (`<name>.md`) or `any`; whether the index is `required` |
| `recommended` | Fields whose absence is a warning |
| `additional` | `false`: frontmatter keys declared by no ancestor are errors |
| `content`, `aliases`, `contentLevel` | Contract of the body |
| `children` | Positions: `slot(pattern, types, { default, min, max })`; `[]`: no child |
| `links`, `rules` | Constraints on links and over the hierarchy |
| `methods` | Functions, `formal(…)`, `ai({…})` |

A type defined later, or the type being defined, is referred to **by name** (`ref("Talk")`,
`slot("*", ["Category", "Knowledge"])`). TypeScript cannot infer a value that refers to itself.

## Schema options

```ts
export default defineSchema({
  name: "conference",
  version: "1.0.0",
  root: Conference,                          // type of the root folder
  types: [...peopleTypes, ...biblioTypes],   // concrete subtypes reached through a parent, shared types
  identity: "id",                            // frontmatter key of identifiers
  discriminatorKey: "type",                  // frontmatter key selecting the type
  ignore: ["_*", ".*"],                      // reserved names
  orderBy: "order",                          // numeric field ordering children
  brokenLinks: "warning",                    // or "error", "ignore"
});
```

`defineSchema` collects the types reachable from the root (parents, interfaces, children, link and
reference targets) and checks them. It throws a `SchemaError` when they are inconsistent:
`MISSING_META`, `DUPLICATE_TYPE_NAME`, `UNKNOWN_TYPE_NAME`, `EXTENDS_INTERFACE`,
`IMPLEMENTS_NON_INTERFACE`, `INTERFACE_EXTENDS_TYPE`, `INHERITANCE_CYCLE`,
`SLOT_WITHOUT_CONCRETE_TYPE` (add the concrete subtypes to `types`), `INVALID_SLOT_DEFAULT`, or
`ABSTRACT_ROOT`.

---

## Typed Markdown objects and methods

```ts
talk.type.name              // "Talk"
talk.id, talk.title, talk.path, talk.filePath, talk.form   // "folder" | "file" | "virtual"
talk.get("language")        // effective value: declared, inherited (inherit()) or Zod default
talk.fields                 // every effective value
talk.as(Talk).fields.speakers  // typed by Zod: string[]
talk.resolve("speakers")    // referenced documents
talk.references()           // every reference of the frontmatter, nested ones included
talk.lead, talk.headings, talk.links, talk.section("Question")   // the body, read as an AST
talk.parent, talk.children, talk.childrenOf(Talk, true), talk.ancestors(), talk.attachments
talk.is(Citable), talk.is("biblio:Citable")
talk.call("toBibtex", "key")     // or talk.toBibtex("key"): methods are bound to the object
```

---

## Validation and diagnostics

`validate(schema, source)` loads and validates. Every diagnostic carries `level`, `code`,
`message`, `path`, `type`, `field`, and **`origin`**: the type that declared the property or rule,
even through inheritance.

| Stage | Codes |
| --- | --- |
| Typing the tree | `UNKNOWN_TYPE`, `INVALID_CHILD_TYPE`, `UNEXPECTED_CHILD`, `INVALID_LAYOUT`, `MISSING_INDEX`, `DUPLICATE_ID` |
| Frontmatter (Zod issues) | `MISSING_FIELD`, `INVALID_FIELD_TYPE`, `INVALID_VALUE`, `INVALID_FORMAT`, `OUT_OF_RANGE`, `UNKNOWN_FIELD`, `INVALID_FIELD`, `RECOMMENDED_FIELD`, `INVALID_FRONTMATTER`, `MISSING_FRONTMATTER`, `ABSTRACT_TYPE` |
| Content | `MISSING_LEAD`, `MISSING_SECTION`, `HEADING_PATTERN`, `INVALID_CONTENT` |
| Graph | `UNKNOWN_REF`, `INVALID_REF_TYPE`, `FILE_NOT_FOUND`, `BROKEN_LINK`, `SELF_LINK_FORBIDDEN`, `INVALID_LINK_TARGET_TYPE` |
| Tree and rules | `MIN_CHILDREN_NOT_MET`, `MAX_CHILDREN_EXCEEDED`, `ANCESTOR_CONSTRAINT`, `CYCLE_DETECTED`, `NOT_UNIQUE` |
| Methods (`MethodError`) | `METHOD_NOT_DECLARED`, `AI_PROVIDER_MISSING`, `AI_INVALID_OUTPUT`, `AI_TIMEOUT` |

`validateDocument(Type, text)` checks a single document (frontmatter and content). References and
files need the hierarchy.

---

## The graph view

```tsx
import { HierarchyGraph } from "md-schema-oop/react";   // peer deps: react, react-dom, @xyflow/react

<HierarchyGraph hierarchy={hierarchy} report={report} />   // documents view + types view
```

The graph works like Eugenia's:

* **One tree, unfolded around the active card.** Only the branch from the root (on one straight
  line), the active card's siblings (above and below it) and its children (on the right) are
  shown. The layout is computed, never dragged, and the active card is brought to the centre.
* **Two folded groups** sit beside the children of the active card. *Above*: what it refers to
  (references and links; for a type, its supertypes). *Below*: what refers to it (backlinks; for
  a type, its subtypes and the types that use it). A click or the keys **A** and **B** unfold
  them, and their members open on the right.
* **The active card** shows the type, title and identifier, the text, the effective fields
  (marked *inherited* or *default*), the methods (formal checks run on their own, others have a
  *Run* button, with the fallback shown when a model did not answer) and the diagnostics.
* **Diagnostics** appear as badges on every card. **P** lists the documents with problems and
  dims the others.
* **Search** (**/**) by title, identifier, type or path. The **arrows** move along the tree, **T**
  switches between documents and types.
* **Shareable links**: the view and the active card are in the address (`#view=documents&at=…`).

![The types view: biblio:Book, its inherited fields, and its supertype unfolded](docs/graph-types.png)

The graph model is plain TypeScript in `md-schema-oop/graph` (`documentGraph`, `typeGraph`,
`focusLayout`, `navigate`, `searchNodes`, `problemNodes`). It has no React dependency, so another
renderer, or Eugenia's app, can reuse it.

**Demo:** `pnpm demo` serves the three examples, loaded in the browser and validated by their Zod
schemas.

---

## Examples

Three schemas share two modules from [`examples/shared/`](examples/shared/), which would be npm
packages once published:

* [`people`](examples/shared/people.ts): `people:Person` (abstract) and `people:Author`;
* [`biblio`](examples/shared/biblio.ts): the interface `biblio:Citable` (`toBibtex`, `citation`,
  and the hooks `bibtexEntry` and `citedAuthors`), the abstract `biblio:Work`, and
  `biblio:Book` and `biblio:Article`.

### A simple author portfolio

[`examples/portfolio/`](examples/portfolio/): one author's profile, works, projects and
collaborators.

```text
Portfolio #camille-durand — Camille Durand  ·  index.md
  biblio:Article #federated-schemas — Federated Schemas for Documents  ·  works/federated-schemas.md
  biblio:Book #typed-markdown — Typed Markdown: Documents as Objects  ·  works/typed-markdown.md
  Project #md-schema-oop — md-schema-oop  ·  projects/md-schema-oop.md
  people:Author #ines-garcia — Inès Garcia  ·  collaborators/ines-garcia.md
```

* `Portfolio extends people:Author`, so the works can cite the profile as their author.
* `works/*` accepts any `biblio:Work` (polymorphism).
* `bibliography()` is native, and `pitch(audience)` is an AI method with the `plainPitch` fallback.

### The composition of a conference

[`examples/conference/`](examples/conference/): speakers, a program of sessions holding talks, and
books.

```text
Conference #typed-docs-summit-2027 — Typed Docs Summit 2027  ·  index.md
  people:Author #camille-durand — Camille Durand  ·  speakers/camille-durand/index.md
  people:Author #lea-moreau — Léa Moreau  ·  speakers/lea-moreau.md
  people:Author #noah-bernard — Noah Bernard  ·  speakers/noah-bernard.md
  Session — Opening  ·  program/opening/index.md
    Talk #keynote-typed-markdown — Documents Are Objects  ·  program/opening/keynote-typed-markdown.md
    Talk #schemas-in-ci — Schemas in Continuous Integration  ·  program/opening/schemas-in-ci.md
  Session — Workshops  ·  program/workshops/index.md
    Talk #ai-methods-under-contract — AI Methods Under Contract  ·  program/workshops/ai-methods-under-contract.md
    Talk #hands-on-federation — Hands-on Schema Federation  ·  program/workshops/hands-on-federation.md
  biblio:Book #typed-markdown — Typed Markdown: Documents as Objects  ·  books/typed-markdown.md
```

* **Composition**: authors are sub-objects stored as files or folders, sessions are folders, and
  talks are files inside them.
* **References**: speakers, chair, organizers, prerequisites and books.
* **Inherited language**: from the conference to its sessions to their talks.
* **Rules and formal checks**: `acyclic` and `unique` rules; the methods `checkPrerequisites`,
  `checkDates` and `Session.checkSchedule` (which returns the overlapping talks).
* **Methods**: talks implement `biblio:Citable` (`toBibtex` gives `@inproceedings`), and
  `abstractFor(audience)` is an AI method with a fallback.

### Eugenia

[`examples/eugenia/schema.ts`](examples/eugenia/schema.ts): the storage format of an Eugenia
wiki, validated against a copy of Eugenia's demo wiki. It finds 46 documents and one intended
warning: a knowledge item that "needs a source".

---

## From Eugenia to md-schema-oop

| Eugenia (`docs/format.md`, `packages/core`) | In `examples/eugenia/schema.ts` |
| --- | --- |
| Three spaces: `wiki/`, `library/`, `discussions/` | `Repository` with `slot("wiki", Category, { min: 1, max: 1 })`, `slot("library", Library)`, `slot("discussions/*", Discussion)` |
| Every page is a folder holding an `index.md`, with a stable ULID | Abstract `Page`, `layout: "folder"`, `id: ulid` |
| `type: category \| knowledge \| flashcard \| source`; none: a category or a source; legacy `note` | Discriminators `["category", "note"]` and `["source", "note"]`, plus the `default` of each position |
| A category holds categories and knowledge; knowledge holds flashcards; a flashcard nothing | `children` of `Category` and `Knowledge`, and `children: []` on `Flashcard` |
| The library is flat and needs no `index.md` | `Library` with `index: "optional"`; `Source` only accepts `_index` |
| `_summary.md` / `_summary.public.md`, with scopes `private` / `public` | `PrivateSummary` and `PublicSummary` narrow `Summary.scope` with `z.literal`; they share the discriminator `summary`, and their position tells them apart |
| Index of a source, one folder per node | `SourceIndex` and `Section` extend the abstract `IndexNode` |
| `sources[].ref`, `category`, `about`, `scope_node`, `extracted_from` | `ref("Source", { level: "warning" })`, `ref(Category)`, `ref(Page)`… |
| Personal file of a source | `file({ level: "warning" })` |
| Statement of a knowledge item; "needs a source" | `content: z.object({ lead: z.string().min(1) })`; `recommended: ["sources"]` |
| Flashcard sections, French headings read too | `sections: z.object({ Question, "Expected answer" })` with `aliases` |
| Inherited visibility, private by default; no public page under a private one | Interface `Visible`: `inherit(z.enum([…]).default("private"))` and `ancestors("visibility", …)` |
| Sources have their own visibility | `Library` does not implement `Visible`, so inheritance stops there |
| Children ordered by `order`, then title | `orderBy: "order"` |
| Discussions, `## <role> · <timestamp>` | `Discussion` (`layout: "any"`) with a `headings` contract |
| Learning targets, quiz items, filing of a source, sub-wiki descriptions | Methods `learningTargets`, `quizItem`, `filedIn` (native) and `describe` (ai, with a fallback) |

**What stays in Eugenia's code**: SHA fingerprints and staleness, mastery, publication,
embeddings (JSON), message metadata, conversation folders, folder naming, configurable space
names, and detection of the format-1 layout.

---

## Sharing and extending schemas

Schemas are TypeScript modules and are shared as **npm packages**. npm already handles versions,
integrity (the lock file) and names. A package exports its types and a list of them:

```ts
import { Author, peopleTypes } from "@typed-docs/people";
import { Book, biblioTypes } from "@typed-docs/biblio";

export const Workshop = Talk.extend({ capacity: z.number().int().max(40) }).meta(
  md({ name: "Workshop", extends: Talk, discriminator: "workshop" }),
);

export default defineSchema({ name: "my-conference", root: Conference, types: [...peopleTypes, ...biblioTypes, Workshop] });
```

* **Reuse** a type by importing it.
* **Extend** it with `.extend()` and `extends`: the subtype may narrow the parent's contracts
  but never widen them.
* **Override** a method by redefining it in the subtype; the parent's methods that call it use
  the new one.
* `zod` is a peer dependency, so every package shares the application's Zod instance (and its
  metadata registry).

---

## API reference

| Entry | Symbols |
| --- | --- |
| `md-schema-oop` | `defineSchema`, `Schema`, `md`, `slot`, `ref`, `file`, `inherit`, `level`, `ancestors`, `acyclic`, `unique`, `formal`, `ai`; `validate`, `loadHierarchy`, `validateHierarchy`, `validateDocument`, `instantiate`; `Hierarchy`, `MarkdownObject`, `memorySource`, `FileSource`; `AiProvider`, `AiRequest`, `MethodTrace`, `FormalResult`, `MethodError`, `SchemaError`; `parseMarkdownDocument`, `analyzeContent`, `markdownToText`, `boldParts`, `describeField`, `PathUtils` |
| `md-schema-oop/node` | `fsSource(dir)`, `importSchema(module, exportName?)` |
| `md-schema-oop/graph` | `documentGraph`, `typeGraph`, `focusLayout`, `navigate`, `searchNodes`, `problemNodes`, `breadcrumb` |
| `md-schema-oop/react` | `HierarchyGraph` (`hierarchy`, `report`, `schema`, `view`, `syncHash`) |

---

## CLI and CI

```bash
md-schema-oop validate ./event --schema ./schema.ts               # text report
md-schema-oop validate ./wiki --schema @site/schemas --strict --json
md-schema-oop tree ./event --schema ./schema.ts                   # the typed tree
md-schema-oop types --schema ./schema.ts                          # merged types, fields, methods
```

`--schema` is a module exporting a schema: a `.js` file, a package, or a `.ts` file. A `.ts` file
needs Node's type stripping: on by default since Node 23.6, `--experimental-strip-types` from
22.6. `--export` picks a named export.

Exit codes: `0` valid, `1` errors (or warnings with `--strict`), `2` usage or schema errors.

---

## Design decisions (v0.2)

These decisions were taken when moving from YAML to Zod:

1. **Pure Zod with metadata.** A type is `z.object({…}).meta(md({…}))`. Inheritance is declared
   (`extends`, `implements`), because Zod's `.extend()` copies fields but keeps no lineage.
2. **Sharing through npm only.** There is no schema format, no URL resolver and no digests. The
   Zod contracts of AI methods are still passed to providers as JSON Schema.
3. **Methods and helpers**: native functions, `formal(…)` and `formal.acyclic`, and `ai({…})`
   with an injected provider, a Zod contract, budgets and a fallback.
4. **Rewritten in place**: the YAML version is gone.
5. **The graph**: documents and types views, as a React (xyflow) component. It provides focus
   on the active card, folded groups, diagnostics, search and shareable links, with typed summary
   cards.

And while implementing them:

6. **Conjunction semantics.** A document is checked by every schema of its ancestry, and
   duplicate issues are reported once, by the type that declared them.
7. **References by name** (`ref("Talk")`) for types defined later or for the type being defined.
   TypeScript cannot infer a value that refers to itself.
8. **`md()` instead of augmenting Zod's `GlobalMeta`.** Zod re-maps metadata types
   recursively, which explodes on objects that reference documents.
9. **Concrete subtypes are listed** in `types`. A parent cannot know its subtypes, and Zod's
   registry cannot be enumerated.
10. **Erasable TypeScript only**: the sources run with Node's type stripping and in the browser.

---

## Open questions

1. **Should Eugenia depend on md-schema-oop?** It could start with `eugenia validate`, then build
   its tree with it. Eugenia already uses Zod (`packages/ai`). What matters is the browser bundle
   size (Zod, mdast, yaml) and performance on large wikis.
2. **Configurable space names.** Eugenia lets a user rename `wiki/`, `library/` and
   `discussions/` in `.notes/config.yml`. With code schemas, a function `eugeniaSchema(config)`
   can build the schema. Is that the way?
3. **Writing schemas without TypeScript.** Sharing only through npm means only developers can
   create types. Is a no-code path needed (a form, or YAML generating Zod)?
4. **Typed method calls.** `call<R>(name)` is not checked. Should `md()` infer the methods so
   that `talk.as(Talk).abstractFor("students")` is typed?
5. **The graph in Eugenia.** Should Eugenia's graph view reuse `md-schema-oop/graph`? Large
   hierarchies would need virtualized columns and lazy loading.
6. **The write side.** Should the library offer operations (create, move, rename with link
   rewriting) that keep the invariants, from code or from the graph?
7. **Messages.** Should messages be localized (Zod has locales; the library's own messages
   would need keys)?
8. **Publication.** Release as `md-schema-oop` or `@openeugenia/md-schema-oop`? Publish
   `people` and `biblio` as packages?

---

## Known limits and roadmap

* Patterns: `*` matches one segment; `**` is not supported yet.
* Ordering: one numeric field for the whole schema (`orderBy`).
* Validation is not incremental: everything is reloaded.
* The graph estimates the height of the active card, whose content scrolls beyond it. A column
  of thousands of children is not virtualized.
* References use identifiers only, not paths or slugs.

---

## Development

```bash
pnpm install
pnpm test          # vitest: schema, documents, hierarchy, methods, graph model, examples, CLI
pnpm typecheck
pnpm build         # dist/ (ESM + .d.ts)
pnpm examples      # validates the three example hierarchies with the CLI
pnpm demo          # the graph of the examples, on http://localhost:5173
pnpm cli tree examples/conference/event --schema examples/conference/schema.ts
```

Development needs Node.js ≥ 22.6, which runs the TypeScript sources. The built package runs on
Node.js ≥ 20 and in browsers. Inside a checkout of Eugenia, this project is the `md-schema-oop/`
submodule and its own pnpm workspace.

## License

MIT
