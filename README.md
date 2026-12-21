
# md-schema-oop

> **Model, federate and run hierarchies of Markdown documents as typed objects.**

`md-schema-oop` is a *local-first* TypeScript library that brings the mechanisms of
**object-oriented programming** to trees of Markdown files. Each document or folder is
described by a declarative schema, importable and composable from other sites, which defines
its **properties** (frontmatter, AST, tree, links) and its **methods** (run by native code,
formal checks or language models under contract).

It is extracted from [Eugenia](https://github.com/openEugenia/eugenia), a personal knowledge
wiki on git, whose storage format is hard-coded in its `packages/core`. Here that format
becomes [one schema among others](#from-eugenia-to-md-schema-oop), next to a
[portfolio](#a-simple-author-portfolio) and a [conference](#the-composition-of-a-conference).

**Status: 0.1, working draft.** The format (`md-hierarchy/v1`), the engine, the CLI and the three
examples work and are tested. The API may still change: see the
[design decisions](#design-decisions-v01) and the [open questions](#open-questions).

---

## Table of contents

1. [Motivation and philosophy](#motivation-and-philosophy)
2. [Key concepts](#key-concepts)
3. [Architecture](#architecture)
4. [Installation](#installation)
5. [Quick start](#quick-start)
6. [Schema format](#schema-format-md-hierarchyv1)
7. [Markdown objects and methods (AI and formal tools)](#markdown-objects-and-methods-ai-and-formal-tools)
8. [Tree and link validation](#tree-and-link-validation)
9. [Federation, versioning and security](#federation-versioning-and-security)
10. [Examples](#examples)
11. [From Eugenia to md-schema-oop](#from-eugenia-to-md-schema-oop)
12. [API reference](#api-reference)
13. [CLI and CI integration](#cli-and-ci-integration)
14. [Design decisions (v0.1)](#design-decisions-v01)
15. [Open questions](#open-questions)
16. [Known limits and roadmap](#known-limits-and-roadmap)
17. [Development](#development)

---

## Motivation and philosophy

Modern document bases (courses, research notes, knowledge graphs, specifications) often rely
on implicit conventions: folder names, frontmatter keys, expected headings, relative links. As
soon as several repositories or sites have to cooperate, these conventions become fragile.

`md-schema-oop` treats a Markdown hierarchy as a **federated type system**:

* **Contracts reusable across sites**: a schema can import, extend (`extends`) or implement
  (`implements`) schemas published elsewhere.
* **Separation of contract and execution**: the schema describes shapes and signatures; the
  runtime binds safe, typed implementations to them.
* **AI + formal hybridization**: a method can delegate to a deterministic checker (constraints,
  graphs) or to an AI (summary, extraction, suggestion), and its output is always validated
  against its contract.
* **Data sovereignty (*local-first*)**: the Markdown files remain the source of truth. Remote
  schemas are resolved with digests and an offline cache.

---

## Key concepts

* **Types and interfaces.** A *type* (a class) describes documents; an *interface* (a mixin)
  contributes properties and methods to the types that implement it (`Citable`, `Visible`). An
  *abstract* type is only a base for other types.
* **Properties.** What a type says about its documents:
  * *frontmatter*: fields, their value contracts, required and recommended fields;
  * *content* (read as an AST): lead text, required section headings and their aliases;
  * *tree* (`children`): the positions where children appear, their types and cardinality;
  * *graph*: references between documents (`ref` fields), files (`file` fields), internal links.
* **Inheritance.** `extends` specializes a type and `implements` composes interfaces. Properties
  merge along the *method resolution order*: the type itself, then its parent chain, then its
  interfaces.
* **Typing by position and frontmatter.** A document's position in its parent's `children`
  decides which types are accepted there. Its `type:` key then picks one of them, or the
  position's default applies.
* **Namespaces.** Imports are aliased (`people:Author`, `biblio:Citable`), so names from
  different sites never collide.
* **Methods.** Methods are declared in the schema with their kind (`native`, `formal`, `ai`),
  their parameters and their output contract. The code is registered at runtime and never read
  from the schema.
* **Markdown objects.** Every document is hydrated into a `MarkdownObject`. It exposes its
  effective fields (declared, inherited or default), its AST, parent, children and resolved
  references, and its declared methods.

---

## Architecture

```text
Local / remote schemas (URI + pinned digest)
                │
                ▼
      ┌───────────────────┐
      │  SchemaResolver   │  fetch, imports, namespaces, digests, import cycles
      └─────────┬─────────┘
                ▼
      ┌───────────────────┐
      │  SchemaRegistry   │  extends / implements, merge along the MRO, consistency
      └─────────┬─────────┘
                ▼
      ┌───────────────────┐
      │  loadHierarchy    │  files → typed tree (position + discriminator), attachments
      └─────────┬─────────┘
                ▼
      ┌───────────────────┐
      │ validateHierarchy │  documents (frontmatter, AST), refs, files, links,
      │                   │  cardinality, rules (ancestors, acyclic, unique)
      └─────────┬─────────┘
                ▼
      ┌───────────────────┐
      │  MarkdownObject   │  effective fields, AST, refs + bound methods
      └─────────┬─────────┘
                │  MethodRuntime
       ┌────────┼─────────────────┐
       ▼        ▼                 ▼
    native    formal             ai
  (TS code) (checks: acyclic, (injected AiProvider,
            your own)          output contract, fallback)
```

| Module | Role |
| --- | --- |
| `src/schema/parse.ts` | Reads a module (YAML/JSON) and checks the shape of the schema itself |
| `src/schema/resolver.ts` | Resolves URIs and imports, verifies pinned digests, detects import cycles |
| `src/schema/registry.ts` | Links types, detects inheritance cycles, merges properties, checks slots and fallbacks |
| `src/hierarchy/load.ts` | Builds the typed tree from a `FileSource` (disk, memory, git tree…) |
| `src/validate/*.ts`, `src/hierarchy/validate.ts` | Document pass and hierarchy pass |
| `src/objects/*.ts` | `MarkdownObject` and the method runtime (native, formal, ai) |
| `src/engine.ts` | `MdHierarchyEngine`, the entry point |
| `src/node.ts` | Node adapters: `fsSource`, `nodeFetcher` (files, HTTP, offline cache) |
| `src/cli.ts` | `md-schema-oop validate / tree / types` |

The main entry (`md-schema-oop`) has no Node dependency and runs in the browser.
`md-schema-oop/node` adds the file system.

---

## Installation

```bash
npm install md-schema-oop
# or
pnpm add md-schema-oop
```

The package is not on npm yet. Until it is, add this repository as a git dependency or a git
submodule.

Requirements: Node.js >= 20 (or any ESM runtime with `fetch` and Web Crypto) for the built
package. Development runs the TypeScript sources directly and needs Node.js >= 22.6.

---

## Quick start

Two modules: `notes` imports `base` under the `base` namespace. Its `ResearchNote` extends
`base:Document` and implements `base:Citable`. This program is
[`examples/quickstart.ts`](examples/quickstart.ts), run by the tests.

```ts
import { MdHierarchyEngine, memoryFetcher, memorySource, type MarkdownObject } from "md-schema-oop";

const engine = new MdHierarchyEngine({
  fetcher: memoryFetcher({
    "memory:/base.yaml": `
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
`,
    "memory:/notes.yaml": `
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
`,
  }),
});

// The code of a method is registered at runtime: a schema never carries code.
engine.registerMethod("base:Citable", "toBibtex", (doc, citeKey: string) =>
  `@misc{${citeKey},\n  title = {${doc.title}},\n  year = {${String(doc.get("date")).slice(0, 4)}}\n}`);

const schema = await engine.resolveSchema("memory:/notes.yaml");
const { hierarchy, report } = await engine.validate(schema, memorySource({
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

const note = hierarchy.get("neuro-symbolic") as MarkdownObject & { toBibtex(k: string): string };
console.log(note.toBibtex("hybrid2026"));
// @misc{hybrid2026,
//   title = {Neuro-symbolic hybridization},
//   year = {2026}
// }
```

On disk, use `fsSource(dir)` and `nodeFetcher()` from `md-schema-oop/node`, or the
[CLI](#cli-and-ci-integration).

---

## Schema format (`md-hierarchy/v1`)

A schema is a **module**: YAML or JSON data that defines types and the conventions of the
hierarchies it describes.

### Module

```yaml
schema: md-hierarchy/v1        # format (optional, checked when present)
name: conference               # module name: imported types are labelled `<name>:<Type>`
version: 1.0.0
description: …
imports:                       # alias → URI, relative to this module, or { from, digest }
  people: ../shared/people.schema.yaml
  biblio:
    from: https://schemas.example.org/biblio/v1.yaml
    digest: sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
root: Conference               # type of the root folder of a hierarchy
identity: id                   # frontmatter key of identifiers (default: id)
discriminatorKey: type         # frontmatter key selecting the type (default: type)
ignore: ["_*", ".*"]           # reserved names (default), skipped unless a pattern names them
orderBy: order                 # numeric field ordering children (default: by path)
links:
  broken: warning              # error | warning (default) | ignore
types:
  Conference: { … }
```

A module without `types` but with type keys (`frontmatter`, `extends`, `children`…) is a
**single-type module**: its type is named after the module, and it is the root.

### Types

```yaml
Talk:
  description: A talk; its lead is its abstract.
  extends: Presentation          # one parent (a type)
  implements: [biblio:Citable]   # interfaces (mixins)
  abstract: false                # true: only a base for other types
  interface: false               # true: a mixin, implemented by types
  discriminator: [talk]          # values of `type:` selecting it (default: kebab-case of the name)
  layout: file                   # folder (<dir>/index.md) | file (<name>.md) | any (default)
  index: required                # folder layout: index.md required (default) or optional
  frontmatter:
    required: [id, speakers]
    recommended: [slides]        # absence = warning
    additional: true             # undeclared keys allowed (default)
    fields: { … }
  content:
    lead: required               # text before the first section (a leading `# title` is skipped)
    headings:
      required: [Abstract]
      aliases: { Abstract: [Résumé] }
      depth: 2                   # `##` (default)
      pattern: "^[A-Z]"          # every section heading must match
      level: warning
  children: [ … ]                # positions of the children (absent: inherited; []: none)
  links: [ … ]                   # constraints on internal links
  rules: [ … ]                   # constraints over the hierarchy
  methods: { … }                 # declarations of methods
```

### Fields

A field is a type name, shorthand included, or a mapping:

| Type | Accepts | Constraints |
| --- | --- | --- |
| `string` | text (YAML numbers and booleans are read as text) | `pattern`, `minLength`, `maxLength` |
| `number`, `integer` | numbers | `min`, `max` |
| `boolean` | `true` / `false` | |
| `date` | `YYYY-MM-DD` (checked as a real date) | |
| `datetime` | ISO 8601 (`2027-06-14T09:00:00+02:00`) | |
| `url` | absolute URL | |
| `enum` | one of `enum: […]` | |
| `list` | YAML sequence | `items`, `minItems`, `maxItems`, `unique` |
| `object` | YAML mapping | `fields`, `required`, `additional` |
| `map` | mapping with free keys | `values` |
| `ref` | identifier of another document | `to: [Types]`, checked in the hierarchy pass |
| `file` | path relative to the document | must exist in the hierarchy |
| `any` | anything | |

Shorthands: `string[]`, `ref<Author>`, `ref<people:Author|Editor>[]`. With `type: x[]`, item
constraints (`pattern`, `enum`, `to`…) apply to the items and list constraints (`minItems`,
`unique`…) to the list. Every field also accepts `description`, `default`, `level` (severity of
its problems) and **`inherit: true`**. An inherited field takes, when absent, the effective value
of the nearest ancestor whose type declares it; Eugenia's visibility works this way.

### Children: typing by position and frontmatter

```yaml
children:
  - pattern: "program/*"      # path relative to the parent folder, without .md / index.md
    types: [Session]          # accepted types (their concrete subtypes too)
    default: Session          # type of a child without `type:` (default: first concrete type)
    minItems: 1
    maxItems: 10
  - pattern: _index           # a reserved name, selected explicitly
    types: [SourceIndex]
    maxItems: 1
```

For each position, in order, the loader takes the entries under the parent folder whose path
matches the pattern: a folder with an `index.md`, a `.md` file, or a folder without index that
holds documents. `*` matches one path segment, and `talks/*` reaches into an intermediate
folder. A reserved name (`_summary`, `.notes`) only matches a pattern segment that does not
start with a wildcard. A position only takes entries whose form fits the layout of one of its
types.

The type of the child is then:

1. without `type:` in its frontmatter, the position's `default`;
2. with `type: x`, the type accepted at the position whose `discriminator` contains `x`. A
   subtype of an accepted type counts, so `types: [biblio:Work]` accepts a `book` and an
   `article`. Two types may share a discriminator and be told apart by their position
   (Eugenia's private and public summaries);
3. with a type known elsewhere but not accepted here: `INVALID_CHILD_TYPE`. With an unknown
   type: `UNKNOWN_TYPE`, and the child is read with the default.

A folder that no position accepts is reported (`UNEXPECTED_CHILD`) but still loaded when its
type is known. The other files are **attachments** of the nearest document.

### Links

```yaml
links:
  - targetTypes: [Talk, people:Author, biblio:Work]  # what internal links may point to
    forbidSelfLink: true
    level: warning
    message: …
```

Internal links are the relative destinations of links, images and definitions. Every one must
point to an existing file or document (`BROKEN_LINK`, at the severity of `links.broken`). The
rules apply to links and definitions; images are exempt.

### Rules

```yaml
rules:
  - rule: ancestors     # when this document declares visibility: public,
    field: visibility   # every ancestor declaring the field must be public
    when: public
    expect: public
  - rule: acyclic       # the graph of this ref field has no cycle
    field: prerequisites
  - rule: unique        # unique among siblings (default) or in the whole hierarchy
    field: title
    scope: global
    level: warning
```

### Methods

```yaml
methods:
  toBibtex:
    kind: native                       # TypeScript function registered at runtime
    params: { citeKey: string }        # positional, checked before the call
    returns: string
    validateOutput: true               # check the returned value against `returns`
  checkPrerequisites:
    kind: formal
    check: acyclic                     # built-in, or registered with engine.registerCheck
    field: prerequisites
    returns: boolean                   # a boolean method gets the verdict (`ok`) of the check
  abstractFor:
    kind: ai
    system: You write factual texts.
    prompt: |                          # {{title}} {{id}} {{type}} {{path}} {{lead}} {{content}}
      Rewrite "{{title}}" for {{args.audience}}: {{lead}}   # {{children}} {{fields.x}} {{refs.x}}
    params: { audience: { enum: [students, practitioners] } }
    returns: { type: object, required: [abstract], fields: { abstract: { type: string, maxLength: 500 } } }
    maxTokens: 200                     # token budget passed to the provider
    timeoutMs: 20000                   # latency budget
    fallback: originalAbstract         # deterministic method of the same object, on failure
```

---

## Markdown objects and methods (AI and formal tools)

The engine hydrates every document into a `MarkdownObject`:

```ts
talk.type.label             // "Talk"; imported types: "people:Author"
talk.id, talk.title, talk.path, talk.filePath, talk.form   // "folder" | "file" | "virtual"
talk.get("language")        // effective value: declared, inherited (inherit: true) or default
talk.fields                 // all effective values
talk.resolve("speakers")    // referenced documents (MarkdownObject[])
talk.lead, talk.headings, talk.links, talk.section("Question")   // the AST
talk.parent, talk.children, talk.childrenOf("Talk", true), talk.ancestors(), talk.attachments
talk.is("biblio:Citable")   // true: Talk implements it
talk.toBibtex("key")        // declared methods are bound to the object…
talk.call("abstractFor", "students")   // …and callable by name
```

A method is never run from the text of a schema. It is declared there, and its implementation
is bound at runtime:

* **`native`**: `engine.registerMethod(type, name, (self, ...args) => …)`. An implementation
  registered for an interface or an ancestor serves every subtype. A subtype may register its
  own, and the most specific one in the MRO wins. `toBibtex` is written once for
  `biblio:Citable` and serves books, articles, conference talks and Eugenia sources.
* **`formal`**: a deterministic check, `engine.registerCheck(name, (self, ctx) => FormalResult)`.
  It returns `{ ok, message?, witnesses? }`, so its verdict can be traced. `acyclic` is built
  in; the conference registers `within-dates` and `no-overlap`.
* **`ai`**: the engine renders the prompt from the document and calls the injected provider:

  ```ts
  const engine = new MdHierarchyEngine({
    ai: {
      name: "my-model",
      async complete({ system, prompt, maxTokens, output }, signal) {
        return callYourModel({ system, prompt, maxTokens, signal }); // text or JSON
      },
    },
  });
  ```

  The answer is parsed as JSON (inside a code fence if needed) and checked against `returns`.
  If the provider is missing, fails, exceeds `timeoutMs` or breaks the contract, the
  deterministic `fallback` method answers instead. Without a fallback, the call rejects with a
  `MethodError` (`AI_PROVIDER_MISSING`, `AI_INVALID_OUTPUT`, `AI_TIMEOUT`). The library depends
  on no model or SDK.

Every call is traced (`onTrace`): object, type, method, kind, declaring type (`origin`),
implementation (registered type, `check:<name>` or provider name), outcome, fallback, duration.

---

## Tree and link validation

Validation runs in two complementary passes, plus the typing of the tree:

1. **Typing** (`loadHierarchy`): `UNKNOWN_TYPE`, `INVALID_CHILD_TYPE`, `UNEXPECTED_CHILD`,
   `INVALID_LAYOUT`, `MISSING_INDEX`, `DUPLICATE_ID`.
2. **Document pass** (`validateDocument`, also usable on a single document): `INVALID_FRONTMATTER`,
   `MISSING_FRONTMATTER`, `MISSING_FIELD`, `RECOMMENDED_FIELD`, `UNKNOWN_FIELD`,
   `INVALID_FIELD_TYPE`, `INVALID_ENUM_VALUE`, `PATTERN_MISMATCH`, `INVALID_LENGTH`,
   `OUT_OF_RANGE`, `TOO_FEW_ITEMS`, `TOO_MANY_ITEMS`, `DUPLICATE_ITEM`, `MISSING_LEAD`,
   `MISSING_HEADING`, `HEADING_PATTERN`, `ABSTRACT_TYPE`.
3. **Graph and hierarchy pass** (`validateHierarchy`):
   * references: `UNKNOWN_REF`, `INVALID_REF_TYPE`; files: `FILE_NOT_FOUND`;
   * links, with relative paths normalized (`./`, `../`): `BROKEN_LINK`,
     `INVALID_LINK_TARGET_TYPE`, `SELF_LINK_FORBIDDEN`;
   * children: `MIN_CHILDREN_NOT_MET`, `MAX_CHILDREN_EXCEEDED`;
   * rules: `ANCESTOR_CONSTRAINT`, `CYCLE_DETECTED`, `NOT_UNIQUE`.

Each diagnostic carries `level`, `code`, `message`, `path`, `type`, `field` and **`origin`**:
the type that declared the property or rule, even through inheritance. A report is
`{ valid, errors, warnings, diagnostics }`.

Schemas are validated too. Problems in a schema are reported with their location
(`types.Talk.frontmatter.fields.duration`): `SCHEMA_INVALID`, `SCHEMA_UNKNOWN_KEY`,
`SCHEMA_UNSAFE`, `UNKNOWN_SCHEMA_TYPE`, `AMBIGUOUS_TYPE`, `INHERITANCE_CYCLE`,
`EXTENDS_INTERFACE`, `IMPLEMENTS_NON_INTERFACE`, `SLOT_WITHOUT_CONCRETE_TYPE`,
`INVALID_SLOT_DEFAULT`, `UNKNOWN_FALLBACK`…

---

## Federation, versioning and security

* **Namespaces.** `imports` give each imported module an alias. `alias:Type` is always
  unambiguous. A bare name is looked up locally, then in the imports, and must be unique
  (`AMBIGUOUS_TYPE` otherwise). Imported types are labelled with the *module's own name*
  (`people:Author`), whatever alias the importer chose.
* **Versioning.** Prefer immutable URIs, or URIs anchored on a major version (`…/biblio/v1.yaml`).
  The importer pins what it trusts: `{ from, digest: sha256:… }`. A mismatch is a fatal
  `SCHEMA_DIGEST_MISMATCH`. A module does not pin its own digest.
* **Offline cache.** `nodeFetcher({ cacheDir })` keeps remote schemas and reads them back when
  the network fails. `offline: true` never uses the network. CI and *local-first* use stay
  reproducible.
* **Sandboxing.** Schemas are data, so nothing in them is executed. A method declaration that
  carries code (`code`, `script`, `implementation`) is refused (`SCHEMA_UNSAFE`). Every rule and
  every method call records the type that declared it (`origin`).
* **Import cycles** between modules are allowed (warning `SCHEMA_IMPORT_CYCLE`), since types of
  two sites may reference each other. Inheritance cycles are errors.

---

## Examples

Three schemas share two modules from [`examples/shared/`](examples/shared/):

* [`people`](examples/shared/people.schema.yaml): `Person` (abstract) and `Author`;
* [`biblio`](examples/shared/biblio.schema.yaml): the interface `Citable` (with `toBibtex` and
  `citation`), the abstract `Work` and the concrete `Book` and `Article`.

Their runtimes, the code of the declared methods, sit next to the schemas
(`examples/*/runtime.ts`). Run `pnpm examples` to validate the three hierarchies.

### A simple author portfolio

[`examples/portfolio/`](examples/portfolio/): one author's profile (`index.md`), works,
projects and collaborators.

```text
Portfolio #camille-durand — Camille Durand  ·  index.md
  biblio:Article #federated-schemas — Federated Schemas for Documents  ·  works/federated-schemas.md
  biblio:Book #typed-markdown — Typed Markdown: Documents as Objects  ·  works/typed-markdown.md
  Project #md-schema-oop — md-schema-oop  ·  projects/md-schema-oop.md
  people:Author #ines-garcia — Inès Garcia  ·  collaborators/ines-garcia.md
```

It demonstrates:

* **Inheritance across sites**: `Portfolio extends people:Author`, so a work can cite the
  profile as its author.
* **Polymorphism**: `works/*` accepts any `biblio:Work`, and the `type:` of each file picks
  `Book` or `Article`.
* **Methods**: `bibliography()` (native), and `pitch(audience)` (ai) with an output contract,
  a budget and the `plainPitch()` fallback.

### The composition of a conference

[`examples/conference/`](examples/conference/): a conference with its speakers, a program of
sessions holding talks, and the books presented there.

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

It demonstrates:

* **Composition**: speakers are `people:Author` sub-objects, either a file or a folder with a
  portrait attachment. Sessions are folders and talks are files inside them (between 1 and 6).
* **Typed references**: `speakers`, `chair`, `organizers`, `prerequisites` and `books`.
* **Inherited values**: a talk's `language` comes from its session, whose value comes from the
  conference.
* **Rules**: `acyclic` on prerequisites, and talks of a session with distinct `starts`.
* **Formal methods**: `checkPrerequisites()` (built-in `acyclic`), `checkDates()` (registered
  `within-dates`), and `Session.checkSchedule()` (registered `no-overlap`, which returns the
  overlapping talks).
* **Interfaces**: talks implement `biblio:Citable` and get `toBibtex()`.
* **AI methods**: `abstractFor(audience)`, with the deterministic fallback `originalAbstract()`.

### Eugenia

[`examples/eugenia/`](examples/eugenia/): the storage format of an Eugenia wiki
([`eugenia.schema.yaml`](examples/eugenia/eugenia.schema.yaml)), validated against a copy of
Eugenia's own demo wiki. It finds 46 documents and one intended warning: a knowledge item that
"needs a source". The mapping is described [below](#from-eugenia-to-md-schema-oop).

---

## From Eugenia to md-schema-oop

The behaviour of Eugenia's hierarchy (its `docs/format.md` and `packages/core`: `tree.ts`,
`pages.ts`, `validate.ts`, `visibility.ts`, `hierarchy.ts`) maps onto the schema as follows.

| Eugenia | In `eugenia.schema.yaml` |
| --- | --- |
| Three spaces: `wiki/`, `library/`, `discussions/` | Root type `Repository` with the positions `wiki` (1..1), `library` (0..1), `discussions/*` |
| Every page is a folder holding an `index.md` | Abstract type `Page`, `layout: folder` |
| `type: category \| knowledge \| flashcard \| source`; without `type`, a category in the wiki and a source in the library; legacy `note` | Discriminators `[category, note]` and `[source, note]`, plus the `default` of each position |
| A category holds categories and knowledge; a knowledge item only flashcards; a flashcard nothing (misplaced pages reported) | `children` of `Category`, `Knowledge`, and `children: []` on `Flashcard`; `INVALID_CHILD_TYPE` / `UNEXPECTED_CHILD` |
| A folder without `index.md` holding pages is shown as a category (reported) | Virtual document typed by the default, `MISSING_INDEX` |
| The library is flat and needs no `index.md` | `Library` with `index: optional`; `Source` only accepts `_index`, so a nested source is unexpected |
| Names starting with `_` or `.` are reserved | `ignore: ["_*", ".*"]`, and explicit positions `_summary`, `_summary.public`, `_index` |
| `_summary.md` has scope `private`, `_summary.public.md` scope `public` | `PrivateSummary` and `PublicSummary` specialize `Summary` by narrowing `scope`; they share the discriminator `summary` and their position tells them apart |
| Index of a source: `_index/`, one folder per node | `SourceIndex` and `Section` extend the abstract `IndexNode` |
| Stable ULID `id`, unique | `identity: id`, a ULID `pattern`, `DUPLICATE_ID` |
| `sources[].ref` must name a library source | `ref` to `Source`, at `level: warning` (`UNKNOWN_REF`, `INVALID_REF_TYPE`) |
| A source is filed in a category by `category` (the root by default) | `ref<Category>`, plus the native method `filedIn()` for the common hierarchy |
| Personal file of a source (`file`) | `type: file` (`FILE_NOT_FOUND`) |
| Statement of a knowledge item; "needs a source" | `content.lead` required (warning); `recommended: [sources]` |
| Flashcard sections, French headings read too | `headings.required: [Question, Expected answer]` with `aliases` |
| Visibility inherited, private by default; a public page cannot have a private ancestor | Interface `Visible`: `inherit: true`, `default: private`, rule `ancestors` |
| Each library source has its own visibility | `Library` does not implement `Visible`, so inheritance and the rule stop there |
| Children ordered by `order`, then title | `orderBy: order` |
| Discussions: one file each, `## <role> · <timestamp>` sections, `about` / `scope_node` | `Discussion` (`layout: any`), `headings.pattern`, `ref<Page>` |
| Bold part of a statement = learning target | Method `learningTargets()` (native) |
| Sub-wiki descriptions written by a model | Method `describe()` (ai), with fallback `plainDescription()` |
| A source as a bibliographic record | `Source implements biblio:Citable`, so it gets `toBibtex()` (federation with the shared module) |

**What stays in Eugenia's code** (outside the scope of a schema, for now): SHA fingerprints and
staleness of descriptions, indexes and embeddings; mastery computed from quizzes; publication
of the public repository; embeddings stored as JSON; message metadata in HTML comments;
conversation folders with one file per message; folder names derived from titles;
configurable space names (`.notes/config.yml`); detection of the format-1 layout. See the
[open questions](#open-questions).

---

## API reference

| Symbol | Role |
| --- | --- |
| `MdHierarchyEngine` | Entry point: `resolveSchema`, `validateDocument`, `instantiate`, `loadHierarchy`, `validateHierarchy`, `validate`, `registerMethod`, `registerCheck`, `setAiProvider`, `invoke` |
| `MarkdownObject` | A typed document: effective fields, AST, tree, references, bound methods |
| `Hierarchy` | The typed tree: `root`, `objects`, `get(id)`, `at(path)`, `ofType(type)`, `files` |
| `SchemaResolver`, `ResolvedSchema` | Resolution of a module and its imports; `schema.type("biblio:Book")` |
| `SchemaRegistry`, `ResolvedType` | Merged types: `ancestry`, `frontmatter`, `content`, `children`, `links`, `rules`, `methods` |
| `SchemaFetcher` | `(uri) => Promise<string \| object>`: `memoryFetcher`, `httpFetcher`, `schemeFetcher`, `cachedFetcher`; in `/node`: `fileFetcher`, `nodeFetcher` |
| `FileSource` | `{ list(), read(path) }`: `memorySource`; in `/node`: `fsSource(dir)` |
| `AiProvider`, `AiRequest`, `MethodTrace`, `FormalResult`, `MethodError` | Method runtime |
| `validateHierarchy`, `checkDocument`, `checkValue`, `findCycles`, `resolveLink` | The validators, usable alone |
| `parseMarkdownDocument`, `analyzeContent`, `markdownToText`, `boldParts` | Markdown reading |
| `PathUtils` | Path normalization, relative resolution, segment globs |

---

## CLI and CI integration

```bash
md-schema-oop validate ./event --schema ./conference.schema.yaml           # text report
md-schema-oop validate ./wiki --schema https://… --cache .md-schema-cache  # remote schema, cached
md-schema-oop validate ./wiki --schema ./eugenia.schema.yaml --strict --json
md-schema-oop tree ./event --schema ./conference.schema.yaml               # the typed tree
md-schema-oop types ./conference.schema.yaml                               # merged types, methods
```

Exit codes: `0` valid, `1` errors (or warnings with `--strict`), `2` usage or schema errors.
In GitHub Actions:

```yaml
- run: npx md-schema-oop validate docs --schema docs/docs.schema.yaml --cache .md-schema-cache --strict
```

---

## Design decisions (v0.1)

The decisions taken while extracting the project from Eugenia:

1. **A standalone library.** Eugenia's code is left as is. Its format is described as one
   example schema and validated against its demo wiki. Eugenia may depend on this library later
   (see the open questions).
2. **Typing by frontmatter and position.** As in Eugenia, the `type:` key picks a type among
   those its parent's type accepts at that position, with a default for documents without one.
3. **Three kinds of methods, injected providers.** `native`, `formal` (a built-in `acyclic`
   check plus registered checks) and `ai` (an injected `AiProvider`, output contract, budgets,
   fallback). The library depends on no model or SDK.
4. **Everything in English** (code, messages, documentation), with TypeScript ESM, pnpm,
   vitest, `yaml` and `mdast-util-from-markdown`, like Eugenia.
5. **Schemas are data**, and code is bound at runtime. Remote schemas never bring behaviour.
6. **Lenient where YAML is**: `string` accepts YAML numbers and booleans (`published: 2019`),
   and dates are strings (YAML 1.2 core schema).
7. **Merge order**: own declarations, then the parent chain, then interfaces. Constraint lists
   accumulate; `children` is replaced by the most specific declaration.
8. **Sources runnable without a build**: erasable TypeScript only, so Node's type stripping and
   bundlers can load `src/` directly.

---

## Open questions

Questions to settle for the next versions, Eugenia's needs first:

1. **Should Eugenia depend on md-schema-oop?** It could first use it for `eugenia validate`,
   then for building its tree. The conditions would be performance on large wikis (thousands of
   pages, in the browser) and bundle size.
2. **Parameterized schemas.** Eugenia lets a user rename `wiki/`, `library/` and `discussions/`
   in `.notes/config.yml`. Should a module take parameters (`{{root}}` in patterns), or should
   the application generate its schema from the configuration?
3. **Non-Markdown documents.** Should JSON or YAML files (embeddings, configuration) become
   typed documents, and attachments get typed patterns (`attachments: [{ pattern: "*.pdf" }]`)?
4. **References beyond identifiers.** Resolve references by relative path or by slug, and
   across hierarchies (a conference citing a work of a portfolio on another site:
   `portfolio:typed-markdown`)?
5. **Substitutability.** May a subtype narrow a field (as `PrivateSummary` narrows `scope`)
   but not widen it? Should the registry check overrides (Liskov), as it does not today?
6. **Richer contracts.** Union types (`string | number`) and conditional requirements
   (`isbn` required when `kind: book`), or a bridge to JSON Schema for fields?
7. **The write side.** Eugenia renames folders, rewrites incoming links and moves descriptions
   in one commit. Should the library offer operations (create, move, rename) that keep the
   schema's invariants?
8. **Locking federated schemas.** Keep digest pins in imports, or add a lock file
   (`md-schema.lock`) written by the CLI?
9. **Typed methods in TypeScript.** Generate `.d.ts` interfaces from a resolved schema, so that
   `talk.abstractFor("students")` is typed?
10. **Localized diagnostics.** Eugenia's interface is in French and English. Should messages be
    keyed by code and translatable?
11. **Publication.** Release on npm as `md-schema-oop` or under a scope
    (`@openeugenia/md-schema-oop`)? Publish the shared schemas (`people`, `biblio`) at stable
    URLs?

---

## Known limits and roadmap

* **Symbolic indexing**: links by `id` or slug, in addition to relative paths.
* **Cycle reports**: dedicated reports for cycles of schema imports and of document links (today:
  `acyclic` on `ref` fields and import-cycle warnings).
* **Type generation**: `.d.ts` interfaces emitted from a resolved schema.
* **Incremental validation**: reload only the documents that changed (needed for editors and
  for Eugenia's app).
* **Patterns**: `**` (any depth) is not supported yet; `*` matches one segment.
* **Ordering**: one numeric field (`orderBy`) for the whole module; no per-position order.
* **Field overrides** are not checked for compatibility (see open question 5).

---

## Development

```bash
pnpm install
pnpm test          # vitest: schema, documents, hierarchy, methods, examples, CLI
pnpm typecheck
pnpm build         # dist/ (ESM + .d.ts)
pnpm examples      # validates the three example hierarchies
pnpm cli tree examples/conference/event --schema examples/conference/conference.schema.yaml
```

Inside a checkout of Eugenia, this project is the `md-schema-oop/` submodule. It is its own pnpm
workspace, independent from Eugenia's.

## License

MIT
