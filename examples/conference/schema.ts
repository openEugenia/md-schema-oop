/**
 * A conference and its composition: speakers (people:Author), a program of sessions holding
 * talks, and the books presented there (biblio:Book). Talks implement biblio:Citable, so they
 * are cited like any work.
 */
import { z } from "zod";
import {
  acyclic,
  ai,
  defineSchema,
  formal,
  inherit,
  md,
  ref,
  slot,
  unique,
  type FormalResult,
  type MarkdownObject,
} from "../../src/index.ts";
import { biblioTypes, Book, Citable } from "../shared/biblio.ts";
import { Author, peopleTypes, slug } from "../shared/people.ts";

const language = z.enum(["en", "fr"]);
const time = (o: MarkdownObject, field: string): number => Date.parse(String(o.get(field)));
const byStart = (a: MarkdownObject, b: MarkdownObject): number =>
  time(a, "starts") - time(b, "starts");

export const Talk = z
  .object({
    ...Citable.shape,
    id: slug,
    speakers: z.array(ref(() => Author)).min(1),
    format: z.enum(["keynote", "talk", "workshop", "panel", "lightning"]),
    starts: z.iso.datetime({ offset: true }),
    /** Minutes. */
    duration: z.number().int().min(5).max(240),
    level: z.enum(["beginner", "intermediate", "advanced"]).default("intermediate"),
    language: inherit(language.optional()),
    prerequisites: z.array(ref("Talk")).optional(),
    books: z.array(ref(() => Book)).optional(),
    slides: z.string().optional(),
  })
  .meta(
    md({
      name: "Talk",
      implements: [Citable],
      layout: "file",
      description: "A talk; its lead is its abstract.",
      content: z.object({ lead: z.string().min(1, "A talk starts with its abstract.") }),
      links: [{ targets: ["Talk", "Session", Author, Book], forbidSelf: true }],
      rules: [
        acyclic("prerequisites"),
        unique("starts", {
          level: "warning",
          message: "Two talks of the session start at the same time.",
        }),
      ],
      methods: {
        bibtexEntry: () => "inproceedings",
        citedAuthors: (self) => self.resolveAll("speakers").map((s) => s.title),
        /** The abstract as written. */
        originalAbstract: (self) => ({ abstract: self.lead }),
        /** The abstract rewritten for an audience by a model, without adding facts. */
        abstractFor: ai({
          prompt: (self, audience: "students" | "practitioners" | "managers") =>
            [
              `Rewrite the abstract of the talk "${self.title}" by ${self.call<string[]>("citedAuthors").join(", ")}`,
              `for ${audience}, in at most 60 words, without adding any fact.`,
              `Abstract: ${self.lead}`,
              `Answer with JSON: {"abstract": "…"}`,
            ].join("\n"),
          output: z.strictObject({ abstract: z.string().max(500) }),
          maxTokens: 200,
          fallback: (self) => ({ abstract: self.lead }),
        }),
      },
    }),
  );

export const Session = z
  .object({
    title: z.string().min(1),
    starts: z.iso.datetime({ offset: true }),
    ends: z.iso.datetime({ offset: true }),
    room: z.string().min(1),
    chair: ref(() => Author).optional(),
    language: inherit(language.optional()),
  })
  .meta(
    md({
      name: "Session",
      layout: "folder",
      description: "A slot of the program (a folder), holding its talks (files).",
      children: [slot("*", Talk, { min: 1, max: 6 })],
      methods: {
        /** The talks follow one another inside the session, without overlapping. */
        checkSchedule: formal((session): FormalResult => {
          const talks = session.childrenOf(Talk).sort(byStart);
          const problems: string[] = [];
          const witnesses: string[][] = [];
          talks.forEach((talk, i) => {
            const start = time(talk, "starts");
            const end = start + Number(talk.get("duration")) * 60_000;
            if (start < time(session, "starts") || end > time(session, "ends")) {
              problems.push(`"${talk.title}" is outside the session`);
              witnesses.push([talk.filePath!]);
            }
            const next = talks[i + 1];
            if (next && time(next, "starts") < end) {
              problems.push(`"${talk.title}" overlaps "${next.title}"`);
              witnesses.push([talk.filePath!, next.filePath!]);
            }
          });
          return problems.length
            ? { ok: false, message: problems.join("; "), witnesses }
            : { ok: true };
        }),
      },
    }),
  );

export const Conference = z
  .object({
    id: slug,
    title: z.string().min(1),
    edition: z.number().int().min(1).optional(),
    starts: z.iso.date(),
    ends: z.iso.date(),
    venue: z.string().min(1),
    url: z.url().optional(),
    organizers: z.array(ref(() => Author)).min(1),
    language: language.default("en"),
  })
  .meta(
    md({
      name: "Conference",
      layout: "folder",
      description: "The conference itself (the root index.md).",
      content: z.object({
        lead: z.string().min(1),
        sections: z.object({ "Call for papers": z.string(), Venue: z.string() }),
      }),
      aliases: { "Call for papers": ["Appel à communications"] },
      children: [
        slot("speakers/*", Author, { min: 1 }),
        slot("program/*", Session, { min: 1 }),
        slot("books/*", Book),
      ],
      methods: {
        /** The prerequisites of the talks form no cycle. */
        checkPrerequisites: formal.acyclic("prerequisites"),
        /** Every session takes place between the first and the last day of the conference. */
        checkDates: formal((conference) => {
          const first = String(conference.get("starts"));
          const last = String(conference.get("ends"));
          const outside = conference.childrenOf(Session, true).filter((s) => {
            const day = (field: string): string => String(s.get(field)).slice(0, 10);
            return day("starts") < first || day("ends") > last;
          });
          return outside.length === 0
            ? { ok: true }
            : {
                ok: false,
                message: `Sessions outside ${first}…${last}: ${outside.map((s) => s.title).join(", ")}.`,
                witnesses: outside.map((s) => [s.filePath ?? s.path]),
              };
        }),
        /** The program as text, session by session. */
        program: (conference): string =>
          conference
            .childrenOf(Session)
            .map((session) => {
              const talks = session
                .childrenOf(Talk)
                .sort(byStart)
                .map((talk) => {
                  const at = String(talk.get("starts")).slice(11, 16);
                  const speakers = talk.call<string[]>("citedAuthors").join(", ");
                  return `  ${at}  ${talk.title} — ${speakers} (${talk.get("format")}, ${talk.get("language")})`;
                });
              return [`${session.title} · ${session.get("room")}`, ...talks].join("\n");
            })
            .join("\n\n"),
      },
    }),
  );

export default defineSchema({
  name: "conference",
  version: "1.0.0",
  root: Conference,
  types: [...peopleTypes, ...biblioTypes],
});
