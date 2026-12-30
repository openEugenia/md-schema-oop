/**
 * The portfolio of one author: their profile (the root index.md), their works and their
 * projects. The profile *is* an author (Portfolio extends people:Author), so the works can cite
 * it as one of their authors.
 */
import { z } from "zod";
import { ai, defineSchema, md, ref, slot, type MarkdownObject } from "../../src/index.ts";
import { biblioTypes, Work } from "../shared/biblio.ts";
import { Author, peopleTypes, slug } from "../shared/people.ts";

function plainPitch(self: MarkdownObject): { tagline: string; summary: string } {
  const works = self.childrenOf(Work).map((w) => w.title);
  const first = self.lead.split(/(?<=\.)\s/)[0] ?? "";
  return {
    tagline: `${self.get("name")}, ${self.get("affiliation") ?? "independent author"}`,
    summary: `${first} Works: ${works.join("; ")}.`.trim(),
  };
}

export const Project = z
  .object({
    id: slug,
    title: z.string().min(1),
    status: z.enum(["active", "completed", "archived"]),
    started: z.iso.date().optional(),
    ended: z.iso.date().optional(),
    repository: z.url().optional(),
    /** Works the project builds on. */
    uses: z.array(ref(() => Work)).optional(),
  })
  .meta(
    md({
      name: "Project",
      layout: "file",
      description: "A project of the author, stored as one file.",
      content: z.object({ lead: z.string().min(1) }),
      links: [
        {
          targets: [Work, "Project", "Portfolio"],
          forbidSelf: true,
          level: "warning",
          message: "A project links to works, other projects or the profile.",
        },
      ],
    }),
  );

export const Portfolio = Author.extend({}).meta(
  md({
    name: "Portfolio",
    extends: Author,
    layout: "folder",
    description: "The profile of the author, with their works, projects and collaborators.",
    content: z.object({ sections: z.object({ Contact: z.string() }) }),
    children: [
      slot("works/*", Work, {
        min: 1,
        description: "Books and articles (any concrete biblio:Work).",
      }),
      slot("projects/*", Project),
      slot("collaborators/*", Author, { description: "Co-authors, so that works can cite them." }),
    ],
    methods: {
      /** BibTeX of every work, newest first. */
      bibliography: (self): string =>
        self
          .childrenOf(Work)
          .sort((a, b) => Number(b.get("year")) - Number(a.get("year")))
          .map((work) => work.call<string>("toBibtex"))
          .join("\n\n"),
      /** Deterministic presentation built from the profile. */
      plainPitch,
      /** Short presentation of the author for an audience, by a model, under contract. */
      pitch: ai({
        system:
          "You write factual presentations from the documents you are given. Never invent a fact.",
        prompt: (self, audience: string) =>
          [
            `Present ${self.get("name")} (${self.get("affiliation")}) to ${audience} in two sentences.`,
            `Biography: ${self.lead}`,
            `Works and projects: ${self.children.map((c) => c.title).join(", ")}`,
            `Answer with JSON: {"tagline": "…", "summary": "…"}`,
          ].join("\n"),
        output: z.strictObject({ tagline: z.string().max(80), summary: z.string().max(400) }),
        maxTokens: 300,
        timeoutMs: 20_000,
        fallback: plainPitch,
      }),
    },
  }),
);

export default defineSchema({
  name: "portfolio",
  version: "1.0.0",
  root: Portfolio,
  types: [...peopleTypes, ...biblioTypes],
});
