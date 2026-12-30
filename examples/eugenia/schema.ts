/**
 * The storage format (version 2) of an Eugenia wiki, a personal knowledge wiki on git
 * (https://github.com/openEugenia/eugenia, docs/format.md): a wiki of categories, atomic
 * knowledge items and flashcards; a flat library of sources with their indexes; and the
 * discussions. Every page is a folder holding an index.md; names starting with "_" or "." are
 * reserved for the application.
 */
import { z } from "zod";
import {
  ancestors,
  ai,
  boldParts,
  defineSchema,
  file,
  inherit,
  md,
  ref,
  slot,
  type MarkdownObject,
} from "../../src/index.ts";
import { biblioTypes, Citable } from "../shared/biblio.ts";

const ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, "Expected a ULID.");
const datetime = z.iso.datetime({ offset: true });

/** Public or private, inherited from the parent (private by default). */
export const Visible = z
  .object({
    visibility: inherit(z.enum(["public", "private"]).default("private")),
  })
  .meta(
    md({
      name: "Visible",
      interface: true,
      description: "A public page cannot have a private ancestor.",
      rules: [
        ancestors("visibility", {
          when: "public",
          expect: "public",
          message: "A public page cannot have a private ancestor.",
        }),
      ],
    }),
  );

export const Page = z
  .object({
    ...Visible.shape,
    /** ULID, never changes (renaming a page renames its folder only). */
    id: ulid,
    title: z.string().optional(),
    created: datetime.optional(),
    updated: datetime.optional(),
    tags: z.array(z.string()).optional(),
    /** Order among the siblings, then the title. */
    order: z.number().optional(),
  })
  .meta(
    md({
      name: "Page",
      abstract: true,
      implements: [Visible],
      layout: "folder",
      recommended: ["title"],
      description: "A page of the wiki or of the library: a folder holding an index.md.",
    }),
  );

// ---------------------------------------------------------------------------
// The wiki
// ---------------------------------------------------------------------------

function outline(category: MarkdownObject): string[] {
  return category.children.filter((c) => c.is("Category") || c.is("Knowledge")).map((c) => c.title);
}

function plainDescription(category: MarkdownObject): { description: string } {
  const intro = category.lead.split(/\n\n/)[0]?.replace(/\s+/g, " ").trim();
  const items = outline(category);
  return {
    description: [intro, items.length ? `It covers: ${items.join(", ")}.` : ""]
      .filter(Boolean)
      .join(" "),
  };
}

export const Category = Page.extend({}).meta(
  md({
    name: "Category",
    extends: Page,
    discriminator: ["category", "note"],
    description: "A category (sub-wiki); its body is a free introduction.",
    children: [
      slot("*", ["Category", "Knowledge"], { default: "Category" }),
      slot("_summary", "PrivateSummary", { max: 1 }),
      slot("_summary.public", "PublicSummary", { max: 1 }),
    ],
    methods: {
      /** Titles of the subcategories and knowledge items, in order. */
      outline,
      plainDescription,
      /** Describes the sub-wiki from its children, like Eugenia's descriptions. */
      describe: ai({
        prompt: (self) =>
          [
            `Describe the category "${self.title}" of a personal wiki in at most three sentences,`,
            `from its introduction and its children only.`,
            `Introduction: ${self.lead}`,
            `Children: ${outline(self).join(", ")}`,
            `Answer with JSON: {"description": "…"}`,
          ].join("\n"),
        output: z.object({ description: z.string().max(1200) }),
        maxTokens: 400,
        fallback: plainDescription,
      }),
    },
  }),
);

export const Knowledge = Page.extend({
  sources: z
    .array(
      z.object({
        ref: ref("Source", { level: "warning" }).optional(),
        locator: z.union([z.string(), z.number()]).optional(),
        description: z.string().optional(),
        url: z.url().optional(),
      }),
    )
    .optional(),
  extracted_from: ref(["Source", "Discussion"], { level: "warning" }).optional(),
}).meta(
  md({
    name: "Knowledge",
    extends: Page,
    description:
      "An atomic knowledge item: its body starts with the statement (the bold part is the learning target).",
    recommended: ["sources"],
    content: z.object({ lead: z.string().min(1, "The knowledge item has no statement.") }),
    contentLevel: "warning",
    children: [slot("*", "Flashcard")],
    methods: {
      /** The bold parts of the statement. */
      learningTargets: (self) => boldParts(self.lead),
    },
  }),
);

export const Flashcard = Page.extend({}).meta(
  md({
    name: "Flashcard",
    extends: Page,
    description: "A flashcard testing its parent knowledge item. It has no subpage.",
    children: [],
    content: z.object({
      sections: z.object({ Question: z.string(), "Expected answer": z.string() }),
    }),
    aliases: { "Expected answer": ["Réponse attendue", "Réponse", "Answer"] },
    contentLevel: "warning",
    methods: {
      /** The question and the expected answer. */
      quizItem: (self) => ({
        question: self.section("Question") ?? "",
        answer: self.section("Expected answer") ?? "",
      }),
    },
  }),
);

// ---------------------------------------------------------------------------
// The library
// ---------------------------------------------------------------------------

export const Library = z.object({}).meta(
  md({
    name: "Library",
    layout: "folder",
    index: "optional",
    description: "The library, a flat list of sources. Its folder needs no index.md.",
    children: [slot("*", "Source")],
  }),
);

export const Source = Page.extend({
  ...Citable.shape,
  kind: z.enum(["book", "article", "web", "video", "audio", "document", "other"]).optional(),
  authors: z.array(z.string()).optional(),
  /** Date or year, free text. */
  published: z.union([z.string(), z.number()]).optional(),
  url: z.url().optional(),
  /** Personal file, never published. */
  file: file({ level: "warning" }).optional(),
  category: ref(Category, { level: "warning" }).optional(),
}).meta(
  md({
    name: "Source",
    extends: Page,
    implements: [Citable],
    discriminator: ["source", "note"],
    description: "A source, filed in a category of the wiki by `category` (the root by default).",
    children: [slot("_index", "SourceIndex", { max: 1 })],
    methods: {
      bibtexEntry: (self) =>
        self.get("kind") === "book" ? "book" : self.get("kind") === "article" ? "article" : "misc",
      /** The category the source is filed in, in the common hierarchy. */
      filedIn: (self): MarkdownObject | undefined => {
        const category = self.resolve("category");
        if (category && !Array.isArray(category) && category.is("Category")) return category;
        return self.ancestors()[0]?.childrenOf("Category")[0];
      },
    },
  }),
);

export const IndexNode = z.object({ title: z.string().min(1), order: z.number().optional() }).meta(
  md({
    name: "IndexNode",
    abstract: true,
    layout: "folder",
    description: "A node of the index of a source: a knowledge tree generated by a model.",
    content: z.object({ lead: z.string().min(1, "The node has no description.") }),
    contentLevel: "warning",
    children: [slot("*", "Section")],
  }),
);

export const SourceIndex = IndexNode.extend({
  model: z.string().min(1),
  text_sha: z.string().regex(/^[0-9a-f]{7,40}$/),
  generated: datetime,
}).meta(
  md({
    name: "SourceIndex",
    extends: IndexNode,
    discriminator: "source-index",
    description: "The root of the index (`_index/index.md`), which sums up the source.",
  }),
);

export const Section = IndexNode.extend({}).meta(md({ name: "Section", extends: IndexNode }));

// ---------------------------------------------------------------------------
// Descriptions of the sub-wikis
// ---------------------------------------------------------------------------

export const Summary = z
  .object({
    id: ulid.optional(),
    scope: z.enum(["private", "public"]),
    model: z.string().min(1),
    generated: datetime,
    locked: z.boolean().optional(),
    sources: z.record(z.string(), z.string().regex(/^[0-9a-f]{7}$/)).optional(),
  })
  .meta(
    md({
      name: "Summary",
      abstract: true,
      layout: "file",
      description: "Description of a sub-wiki, by a model.",
    }),
  );

/** `_summary.md`: over all the children. It narrows the scope of its parent type. */
export const PrivateSummary = Summary.extend({ scope: z.literal("private") }).meta(
  md({ name: "PrivateSummary", extends: Summary, discriminator: "summary" }),
);

/** `_summary.public.md`: over the public children only. */
export const PublicSummary = Summary.extend({ scope: z.literal("public") }).meta(
  md({ name: "PublicSummary", extends: Summary, discriminator: "summary" }),
);

// ---------------------------------------------------------------------------
// Discussions and the repository
// ---------------------------------------------------------------------------

export const Discussion = z
  .object({
    ...Visible.shape,
    id: ulid.optional(),
    kind: z.enum(["discussion", "question", "quiz", "note"]).default("discussion"),
    title: z.string().optional(),
    about: ref(Page, { level: "warning" }).optional(),
    scope_node: ref(Page, { level: "warning" }).optional(),
    created: datetime.optional(),
    updated: datetime.optional(),
  })
  .meta(
    md({
      name: "Discussion",
      implements: [Visible],
      layout: "any",
      recommended: ["id", "title"],
      description:
        "A discussion, question, quiz or quick note: one section per message, `## <role> · <timestamp>`.",
      content: z.object({
        headings: z.array(
          z
            .string()
            .regex(
              /^(user|eugenia) · \d{4}-\d{2}-\d{2}T/,
              "A message heading is `<role> · <timestamp>`.",
            ),
        ),
      }),
      contentLevel: "warning",
    }),
  );

export const Repository = z.object({}).meta(
  md({
    name: "Repository",
    layout: "folder",
    index: "optional",
    description: "The root of the repository; `.notes/` (configuration) is reserved.",
    children: [
      slot("wiki", Category, {
        min: 1,
        max: 1,
        description: "The wiki; its root page is the global category.",
      }),
      slot("library", Library, { max: 1 }),
      slot("discussions/*", Discussion),
    ],
  }),
);

export default defineSchema({
  name: "eugenia",
  version: "2.0.0",
  root: Repository,
  types: [
    Knowledge,
    Flashcard,
    Source,
    SourceIndex,
    Section,
    PrivateSummary,
    PublicSummary,
    ...biblioTypes,
  ],
  orderBy: "order",
  brokenLinks: "warning",
});
