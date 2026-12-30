import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineSchema, describeField, file, inherit, md, ref, slot } from "../src/index.ts";
import { codes, thrown } from "./helpers.ts";

const Versioned = z
  .object({ version: z.string(), title: z.string().max(10) })
  .meta(md({ name: "Versioned", interface: true, methods: { bump: () => "bumped" } }));

const Document = z.object({ title: z.string() }).meta(
  md({
    name: "Document",
    abstract: true,
    content: z.object({ sections: z.object({ Summary: z.string() }) }),
    aliases: { Summary: ["Résumé"] },
    recommended: ["title"],
    children: [slot("*", "Note")],
    methods: { describe: () => "a document" },
  }),
);

const Note = Document.extend({ ...Versioned.shape, date: z.iso.date() }).meta(
  md({
    name: "Note",
    extends: Document,
    implements: [Versioned],
    content: z.object({ sections: z.object({ Sources: z.string() }) }),
    children: [],
    methods: { describe: () => "a note" },
  }),
);

describe("defineSchema", () => {
  it("collects the reachable types and merges along the method resolution order", () => {
    const schema = defineSchema({ name: "notes", root: Note });
    expect(schema.types.map((t) => t.name)).toEqual(["Note", "Document", "Versioned"]);
    const note = schema.type(Note);
    expect(note.ancestry.map((t) => t.name)).toEqual(["Note", "Document", "Versioned"]);
    expect(note.discriminator).toEqual(["note"]);
    expect([...note.fieldNames].sort()).toEqual(["date", "title", "version"]);
    expect(note.content.map((c) => c.origin)).toEqual(["Document", "Note"]);
    expect(note.aliases).toEqual({ Summary: ["Résumé"] });
    expect(note.children).toEqual([]);
    expect(Object.values(note.methods).map((m) => `${m.name}<${m.origin}`)).toEqual([
      "bump<Versioned",
      "describe<Note",
    ]);
    expect(schema.concreteSubtypes(schema.type(Document)).map((t) => t.name)).toEqual(["Note"]);
  });

  it("refuses inconsistent types", () => {
    const I = z.object({}).meta(md({ name: "I", interface: true }));
    const C = z.object({}).meta(md({ name: "C" }));
    const A = z.object({}).meta(md({ name: "A", extends: I, children: [slot("*", "Nobody")] }));
    const B = z
      .object({})
      .meta(
        md({ name: "B", implements: [C], children: [slot("*", I), slot("x", C, { default: A })] }),
      );
    const Unnamed = z.object({ x: z.string() });
    const error = thrown(() => defineSchema({ name: "bad", types: [A, B, Unnamed] }));
    expect(codes(error.diagnostics!)).toEqual([
      "MISSING_META",
      "EXTENDS_INTERFACE",
      "IMPLEMENTS_NON_INTERFACE",
      "UNKNOWN_TYPE_NAME",
      "SLOT_WITHOUT_CONCRETE_TYPE",
      "INVALID_SLOT_DEFAULT",
    ]);
  });

  it("asks for the concrete subtypes a position accepts through their parent", () => {
    const Work = z.object({}).meta(md({ name: "Work", abstract: true }));
    const Book = Work.extend({}).meta(md({ name: "Book", extends: Work }));
    const Shelf = z.object({}).meta(md({ name: "Shelf", children: [slot("*", Work)] }));
    expect(codes(thrown(() => defineSchema({ name: "s", root: Shelf })).diagnostics!)).toEqual([
      "SLOT_WITHOUT_CONCRETE_TYPE",
    ]);
    const schema = defineSchema({ name: "s", root: Shelf, types: [Book] });
    expect(schema.type(Shelf).children[0]!.candidates.map((t) => t.name)).toEqual(["Book"]);
  });

  it("refuses an abstract root and duplicate names", () => {
    const A = z.object({}).meta(md({ name: "A", abstract: true }));
    const B1 = z.object({}).meta(md({ name: "B" }));
    const B2 = z.object({}).meta(md({ name: "B" }));
    expect(
      codes(thrown(() => defineSchema({ name: "s", root: A, types: [B1, B2] })).diagnostics!),
    ).toEqual(["DUPLICATE_TYPE_NAME", "ABSTRACT_ROOT"]);
  });
});

describe("fields", () => {
  it("describes field contracts", () => {
    const Person = z.object({ id: z.string() }).meta(md({ name: "people:Person" }));
    expect(describeField(z.array(ref(Person)).min(1))).toBe("ref<people:Person>[]");
    expect(describeField(ref("Talk").optional())).toBe("ref<Talk>?");
    expect(describeField(file())).toBe("file");
    expect(describeField(inherit(z.enum(["public", "private"]).default("private")))).toBe(
      'public | private = "private"',
    );
    expect(describeField(z.iso.date())).toBe("date");
    expect(describeField(z.object({ a: z.number() }))).toBe("{ a: number }");
  });
});
