import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ai,
  formal,
  instantiate,
  md as meta,
  MethodError,
  ref,
  type AiProvider,
  type AiRequest,
  type MethodTrace,
} from "../src/index.ts";
import { md } from "./helpers.ts";

const Citable = z.object({ title: z.string() }).meta(
  meta({
    name: "Citable",
    interface: true,
    methods: {
      kind: () => "citable",
      cite: (self, style?: "short" | "long") =>
        style === "long" ? `${self.title} (${self.call<string>("kind")})` : self.title,
    },
  }),
);

const plainSummary = (self: { lead: string }) => ({ summary: self.lead });

const Note = z
  .object({
    ...Citable.shape,
    tags: z.array(z.string()).optional(),
    next: z.array(ref("Note")).optional(),
  })
  .meta(
    meta({
      name: "Note",
      implements: [Citable],
      methods: {
        noCycle: formal.acyclic("next"),
        wordCount: formal((self) => ({
          ok: true,
          message: String(self.content.split(/\s+/).filter(Boolean).length),
        })),
        summarize: ai({
          system: (self) => `You summarize ${self.type.name} documents.`,
          prompt: (self, audience: string) =>
            `Summarize ${self.title} (${self.get("tags")}) for ${audience}: ${self.lead}`,
          output: z.object({ summary: z.string().max(20) }),
          maxTokens: 100,
          timeoutMs: 50,
          fallback: plainSummary,
        }),
        strictSummary: ai({
          prompt: (self) => `Summarize ${self.title}`,
          output: z.object({ summary: z.string() }),
        }),
      },
    }),
  );

const Memo = Note.extend({}).meta(
  meta({ name: "Memo", extends: Note, methods: { kind: () => "memo" } }),
);

const note = md("type: note\ntitle: Hello\ntags: [a, b]", "The lead text.\n\n## Details\nMore.");

function provider(
  answer: (request: AiRequest) => unknown,
  name = "fake",
): AiProvider & { requests: AiRequest[] } {
  const requests: AiRequest[] = [];
  return {
    name,
    requests,
    async complete(request) {
      requests.push(request);
      return answer(request);
    },
  };
}

describe("native methods", () => {
  it("dispatches along the ancestry and lets subtypes override", () => {
    const memo = instantiate(Memo, md("type: memo\ntitle: Memo"));
    expect(memo.type.ancestry.map((t) => t.name)).toEqual(["Memo", "Note", "Citable"]);
    expect(memo.call("cite")).toBe("Memo");
    // `cite` comes from the interface and calls `kind`, overridden by Memo (template method).
    expect(memo.call("cite", "long")).toBe("Memo (memo)");
    expect(instantiate(Note, note).call("cite", "long")).toBe("Hello (citable)");
    expect((memo as unknown as { cite(): string }).cite()).toBe("Memo");
    expect(() => memo.call("unknown")).toThrow(MethodError);
  });
});

describe("formal methods", () => {
  it("runs the built-in acyclic check and custom checks", () => {
    const n = instantiate(Note, note);
    expect(n.call("noCycle")).toEqual({ ok: true });
    expect(n.call("wordCount")).toEqual({ ok: true, message: "6" });
  });
});

describe("ai methods", () => {
  it("builds the request, parses and validates the answer", async () => {
    const fake = provider(() => '```json\n{"summary": "Short."}\n```');
    const traces: MethodTrace[] = [];
    const n = instantiate(Note, note, { ai: fake, onTrace: (t) => traces.push(t) });
    await expect(n.call("summarize", "students")).resolves.toEqual({ summary: "Short." });
    expect(fake.requests[0]).toMatchObject({
      method: "Note.summarize",
      system: "You summarize Note documents.",
      prompt: "Summarize Hello (a,b) for students: The lead text.",
      maxTokens: 100,
      object: { title: "Hello" },
      output: { type: "object", properties: { summary: { type: "string", maxLength: 20 } } },
    });
    expect(traces).toMatchObject([{ method: "summarize", kind: "ai", origin: "Note", ok: true }]);
  });

  it("falls back when the answer breaks the contract, the provider is missing or too slow", async () => {
    const traces: MethodTrace[] = [];
    const onTrace = (t: MethodTrace) => traces.push(t);
    const tooLong = instantiate(Note, note, {
      ai: provider(() => ({ summary: "Far too long for twenty characters." })),
      onTrace,
    });
    await expect(tooLong.call("summarize", "students")).resolves.toEqual({
      summary: "The lead text.",
    });
    expect(traces[0]).toMatchObject({ method: "summarize", ok: true });
    expect(traces[0]!.fallback).toMatch(/breaks its contract/);

    const none = instantiate(Note, note, { onTrace });
    await expect(none.call("summarize")).resolves.toEqual({ summary: "The lead text." });
    expect(traces[1]!.fallback).toMatch(/needs an AI provider/);
    await expect(none.call("strictSummary")).rejects.toThrow(/needs an AI provider/);
    expect(traces[2]).toMatchObject({ method: "strictSummary", ok: false });

    const slow = instantiate(Note, note, {
      ai: { complete: () => new Promise((r) => setTimeout(() => r({ summary: "late" }), 500)) },
      onTrace,
    });
    await expect(slow.call("summarize")).resolves.toEqual({ summary: "The lead text." });
    expect(traces[3]!.fallback).toMatch(/budget of 50 ms/);
  });

  it("rejects answers that are not JSON", async () => {
    const n = instantiate(Note, note, { ai: provider(() => "I think it is about greetings.") });
    await expect(n.call("strictSummary")).rejects.toThrow(/breaks its contract/);
  });
});
