/**
 * Citable works. `Citable` is an interface (a mixin): any type can implement it — a book, a
 * conference talk, an Eugenia library source — and get `toBibtex()` and `citation()`. These
 * are template methods: a type overrides `bibtexEntry()` or `citedAuthors()` to adapt them.
 */
import { z } from "zod";
import { md, ref, unique, type MarkdownObject } from "../../src/index.ts";
import { Author, slug } from "./people.ts";

const year = z.number().int().min(1400).max(2100);

function yearOf(self: MarkdownObject): string | undefined {
  for (const field of ["year", "published", "starts"]) {
    const match = /\d{4}/.exec(String(self.get(field) ?? ""));
    if (match) return match[0];
  }
  return undefined;
}

export const Citable = z
  .object({
    title: z.string().min(1),
    year: year.optional(),
  })
  .meta(
    md({
      name: "biblio:Citable",
      interface: true,
      description: "Anything that can be cited.",
      methods: {
        /** BibTeX entry type (`misc` unless a type says otherwise). */
        bibtexEntry: () => "misc",
        /** Names of the authors: referenced people are resolved, free text is kept. */
        citedAuthors: (self): string[] => {
          const value = self.get("authors");
          if (!Array.isArray(value)) return [];
          return value.map((v) => {
            const person = self.context?.get(String(v));
            return person ? String(person.get("name") ?? person.title) : String(v);
          });
        },
        toBibtex: (self, citeKey?: string): string => {
          const authors = self.call<string[]>("citedAuthors");
          const lines = [
            `  title = {${self.title}}`,
            authors.length ? `  author = {${authors.join(" and ")}}` : undefined,
            yearOf(self) ? `  year = {${yearOf(self)}}` : undefined,
            ...(["publisher", "isbn", "doi", "url"] as const).map((k) =>
              self.get(k) ? `  ${k} = {${self.get(k)}}` : undefined,
            ),
            self.get("venue") ? `  journal = {${self.get("venue")}}` : undefined,
          ].filter(Boolean);
          const key = citeKey ?? self.id ?? self.name;
          return `@${self.call<string>("bibtexEntry")}{${key},\n${lines.join(",\n")}\n}`;
        },
        /** One-line citation: authors, title, year. */
        citation: (self): string =>
          [self.call<string[]>("citedAuthors").join(", "), self.title, yearOf(self)]
            .filter(Boolean)
            .join(". ") + ".",
      },
    }),
  );

export const Work = z
  .object({
    ...Citable.shape,
    id: slug,
    year,
    authors: z.array(ref(() => Author)).min(1),
    url: z.url().optional(),
    tags: z.array(z.string()).optional(),
  })
  .meta(
    md({
      name: "biblio:Work",
      abstract: true,
      implements: [Citable],
      layout: "file",
      description: "A published work, stored as one Markdown file whose lead is its abstract.",
      recommended: ["url"],
      content: z.object({ lead: z.string().min(1, "A work starts with its abstract.") }),
      links: [{ forbidSelf: true }],
      rules: [
        unique("title", {
          scope: "global",
          level: "warning",
          message: "Another work has the same title.",
        }),
      ],
    }),
  );

export const Book = Work.extend({
  publisher: z.string().min(1),
  isbn: z
    .string()
    .regex(/^97[89]-?\d{1,5}-?\d+-?\d+-?[\dX]$/)
    .optional(),
  pages: z.number().int().min(1).optional(),
}).meta(md({ name: "biblio:Book", extends: Work, methods: { bibtexEntry: () => "book" } }));

export const Article = Work.extend({
  venue: z.string().min(1),
  doi: z
    .string()
    .regex(/^10\.\d{4,9}\/\S+$/)
    .optional(),
}).meta(md({ name: "biblio:Article", extends: Work, methods: { bibtexEntry: () => "article" } }));

/** The types of the module, to list in the `types` of a schema. */
export const biblioTypes = [Citable, Work, Book, Article];
