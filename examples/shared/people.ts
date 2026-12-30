/**
 * People who write, speak and organize. Shared by the portfolio and the conference examples;
 * published on its own, it would be an npm package (`@typed-docs/people`).
 */
import { z } from "zod";
import { md } from "../../src/index.ts";

/** A stable slug, used as the identifier of people and works. */
export const slug = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Expected a slug (lowercase words joined by -).");

export const Person = z
  .object({
    id: slug,
    name: z.string().min(1),
    affiliation: z.string().optional(),
    website: z.url().optional(),
    orcid: z
      .string()
      .regex(/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/)
      .optional(),
  })
  .meta(
    md({
      name: "people:Person",
      abstract: true,
      description: "Someone identified by a stable slug, introduced by a short biography.",
      content: z.object({
        lead: z.string().min(1, "A person is introduced by a short biography, before any section."),
      }),
      contentLevel: "warning",
    }),
  );

export const Author = Person.extend({
  topics: z.array(z.string()).optional(),
}).meta(
  md({
    name: "people:Author",
    extends: Person,
    description:
      "A person who writes or speaks. Stored as a file, or as a folder (with a portrait…).",
    methods: {
      /** Name and affiliation, for programs and bibliographies. */
      displayName: (self) => {
        const affiliation = self.get("affiliation");
        return affiliation ? `${self.get("name")} (${affiliation})` : String(self.get("name"));
      },
    },
  }),
);

/** The types of the module, to list in the `types` of a schema. */
export const peopleTypes = [Person, Author];
