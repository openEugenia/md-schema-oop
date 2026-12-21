import { describe, expect, it } from "vitest";
import {
  digestOf,
  parseFieldShorthand,
  parseSchemaModule,
  resolveUri,
  SchemaError,
} from "../src/index.ts";
import { codes, setup } from "./helpers.ts";

describe("field shorthand", () => {
  it("reads scalars, references and lists", () => {
    expect(parseFieldShorthand("date")).toEqual({ type: "date" });
    expect(parseFieldShorthand("ref<Author>")).toEqual({ type: "ref", to: ["Author"] });
    expect(parseFieldShorthand("ref<people:Author|Editor>[]")).toEqual({
      type: "list",
      items: { type: "ref", to: ["people:Author", "Editor"] },
    });
    expect(parseFieldShorthand("string[][]")).toEqual({
      type: "list",
      items: { type: "list", items: { type: "string" } },
    });
    expect(parseFieldShorthand("color")).toBeNull();
  });
});

describe("module parsing", () => {
  it("reads a single-type module (the type is named after the module)", () => {
    const { module, diagnostics } = parseSchemaModule(
      {
        name: "ResearchNote",
        extends: "base:Document",
        frontmatter: { required: ["title", "date"], fields: { date: "date" } },
        content: { headings: ["Summary"] },
      },
      "memory:/note.yaml",
      "sha256:0",
    );
    expect(diagnostics).toEqual([]);
    expect(module?.root).toBe("ResearchNote");
    const type = module!.types.ResearchNote!;
    expect(type.extends).toBe("base:Document");
    expect(type.discriminator).toEqual(["research-note"]);
    expect(type.content?.headings?.required).toEqual(["Summary"]);
  });

  it("pushes item constraints of a `x[]` shorthand down to the items", () => {
    const { module } = parseSchemaModule(
      {
        name: "m",
        types: {
          A: {
            frontmatter: {
              fields: { tags: { type: "string[]", pattern: "^[a-z]+$", minItems: 1 } },
            },
          },
        },
      },
      "memory:/m.yaml",
      "sha256:0",
    );
    expect(module!.types.A!.frontmatter!.fields.tags).toEqual({
      type: "list",
      minItems: 1,
      items: { type: "string", pattern: "^[a-z]+$" },
    });
  });

  it("refuses code in a schema and reports unknown keys", () => {
    const { diagnostics } = parseSchemaModule(
      {
        name: "m",
        colour: "blue",
        types: { A: { methods: { run: { kind: "native", code: "process.exit()" } } } },
      },
      "memory:/m.yaml",
      "sha256:0",
    );
    expect(codes(diagnostics)).toEqual([
      "SCHEMA_UNKNOWN_KEY",
      "SCHEMA_UNKNOWN_KEY",
      "SCHEMA_UNSAFE",
    ]);
  });

  it("checks the declarations of methods", () => {
    const { diagnostics } = parseSchemaModule(
      {
        name: "m",
        types: {
          A: { methods: { f: { kind: "formal" }, g: { kind: "ai" }, h: { kind: "magic" } } },
        },
      },
      "memory:/m.yaml",
      "sha256:0",
    );
    expect(diagnostics.map((d) => d.message)).toEqual([
      'types.A.methods.f: a formal method names its deterministic "check".',
      'types.A.methods.g: an ai method needs a "prompt" (or at least a "description").',
      'types.A.methods.h.kind: expected "native", "formal" or "ai".',
    ]);
  });
});

describe("resolution", () => {
  const people = `
name: people
types:
  Person:
    abstract: true
    frontmatter: { required: [name], fields: { name: string } }
  Author:
    extends: Person
    frontmatter: { fields: { orcid: string } }
`;

  it("resolves relative imports and namespaces", async () => {
    const { schema } = await setup(
      {
        "shared/people.yaml": people,
        "site/main.yaml": `
name: site
imports: { people: ../shared/people.yaml }
root: Site
types:
  Site:
    children: [{ pattern: "authors/*", types: [people:Author] }]
`,
      },
      "memory:/site/main.yaml",
    );
    expect(schema.modules.map((m) => m.name)).toEqual(["site", "people"]);
    const site = schema.type("Site");
    expect(site.children[0]!.types[0]!.label).toBe("people:Author");
    expect(schema.type("people:Author").ancestry.map((t) => t.label)).toEqual([
      "people:Author",
      "people:Person",
    ]);
  });

  it("finds an unqualified type in the imports when it is unique", async () => {
    const { schema } = await setup({
      "people.yaml": people,
      "main.yaml":
        "name: main\nimports: { p: ./people.yaml }\ntypes:\n  Speaker: { extends: Author }",
    });
    expect(schema.type("Speaker").parent?.label).toBe("people:Author");
  });

  it("reports ambiguous and unknown types", async () => {
    const other = "name: other\ntypes:\n  Author: {}";
    const failure = setup({
      "people.yaml": people,
      "other.yaml": other,
      "main.yaml":
        "name: main\nimports: { p: ./people.yaml, o: ./other.yaml }\ntypes:\n  A: { extends: Author }\n  B: { extends: Nobody }",
    });
    await expect(failure).rejects.toThrow(SchemaError);
    const error = (await failure.catch((e: unknown) => e)) as SchemaError;
    expect(codes(error.diagnostics)).toEqual(["AMBIGUOUS_TYPE", "UNKNOWN_SCHEMA_TYPE"]);
  });

  it("checks digests pinned by the importer", async () => {
    const digest = await digestOf(people);
    const pinned = (d: string) => ({
      "people.yaml": people,
      "main.yaml": `name: main\nimports:\n  people: { from: ./people.yaml, digest: "${d}" }\ntypes: {}`,
    });
    await expect(setup(pinned(digest))).resolves.toBeDefined();
    const error = (await setup(pinned("sha256:" + "0".repeat(64))).catch(
      (e: unknown) => e,
    )) as SchemaError;
    expect(codes(error.diagnostics)).toEqual(["SCHEMA_DIGEST_MISMATCH"]);
  });

  it("warns about import cycles and fails on inheritance cycles", async () => {
    const { schema } = await setup(
      {
        "a.yaml":
          "name: a\nimports: { b: ./b.yaml }\ntypes:\n  A: { frontmatter: { fields: { b: ref<b:B> } } }",
        "b.yaml":
          "name: b\nimports: { a: ./a.yaml }\ntypes:\n  B: { frontmatter: { fields: { a: ref<a:A> } } }",
      },
      "memory:/a.yaml",
    );
    expect(codes(schema.diagnostics)).toEqual(["SCHEMA_IMPORT_CYCLE"]);

    const error = (await setup({
      "main.yaml": "name: m\ntypes:\n  A: { extends: B }\n  B: { extends: A }",
    }).catch((e: unknown) => e)) as SchemaError;
    expect(codes(error.diagnostics)).toContain("INHERITANCE_CYCLE");
  });

  it("reports schemas that cannot be fetched", async () => {
    const error = (await setup({
      "main.yaml": "name: m\nimports: { x: ./missing.yaml }\ntypes: {}",
    }).catch((e: unknown) => e)) as SchemaError;
    expect(codes(error.diagnostics)).toEqual(["SCHEMA_FETCH_FAILED"]);
  });

  it("resolves URIs against their base", () => {
    expect(resolveUri("https://schemas.example.org/a/b.yaml", "../c.yaml")).toBe(
      "https://schemas.example.org/c.yaml",
    );
    expect(resolveUri("file:///x/y.yaml", "https://h/z.yaml")).toBe("https://h/z.yaml");
    expect(resolveUri("memory:a/b.yaml", "c.yaml")).toBe("memory:a/c.yaml");
  });
});

describe("inheritance and mixins", () => {
  const schemas = {
    "main.yaml": `
name: main
types:
  Versioned:
    interface: true
    frontmatter: { required: [version], fields: { version: string, title: { type: string, maxLength: 10 } } }
    methods: { bump: { kind: native } }
  Document:
    abstract: true
    frontmatter: { required: [title], fields: { title: string } }
    content: { headings: { required: [Summary], aliases: { Summary: [Résumé] } } }
    children: [Note]
    methods: { describe: { kind: native } }
  Note:
    extends: Document
    implements: [Versioned]
    frontmatter: { required: [date], fields: { date: date } }
    content: { headings: { required: [Sources] } }
    children: []
    methods: { describe: { kind: native, returns: string } }
`,
  };

  it("merges along the method resolution order", async () => {
    const { schema } = await setup(schemas);
    const note = schema.type("Note");
    expect(note.ancestry.map((t) => t.name)).toEqual(["Note", "Document", "Versioned"]);
    expect(note.frontmatter.required.map((r) => `${r.name}<${r.origin}`)).toEqual([
      "version<Versioned",
      "title<Document",
      "date<Note",
    ]);
    // The parent chain wins over the interfaces: `title` comes from Document, without maxLength.
    expect(note.frontmatter.fields.title).toEqual({ type: "string", origin: "Document" });
    expect(note.content.headings.required.map((h) => h.heading)).toEqual(["Summary", "Sources"]);
    expect(note.content.headings.required[0]!.aliases).toEqual(["Résumé"]);
    expect(note.children).toEqual([]);
    expect(Object.values(note.methods).map((m) => `${m.name}<${m.origin}`)).toEqual([
      "bump<Versioned",
      "describe<Note",
    ]);
    expect(schema.registry.concreteSubtypes(schema.type("Document")).map((t) => t.name)).toEqual([
      "Note",
    ]);
  });

  it("refuses to extend an interface or implement a class", async () => {
    const error = (await setup({
      "main.yaml":
        "name: m\ntypes:\n  I: { interface: true }\n  C: {}\n  A: { extends: I }\n  B: { implements: [C] }",
    }).catch((e: unknown) => e)) as SchemaError;
    expect(codes(error.diagnostics)).toEqual(["EXTENDS_INTERFACE", "IMPLEMENTS_NON_INTERFACE"]);
  });

  it("checks slots and fallbacks", async () => {
    const error = (await setup({
      "main.yaml": `
name: m
types:
  I: { interface: true }
  A:
    children: [{ types: [I] }, { types: [A], default: B }]
    methods: { f: { kind: native, fallback: g } }
  B: {}
`,
    }).catch((e: unknown) => e)) as SchemaError;
    expect(codes(error.diagnostics)).toEqual([
      "SLOT_WITHOUT_CONCRETE_TYPE",
      "INVALID_SLOT_DEFAULT",
      "UNKNOWN_FALLBACK",
    ]);
  });
});
