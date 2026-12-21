import { describe, expect, it } from "vitest";
import {
  MethodError,
  renderTemplate,
  type AiProvider,
  type AiRequest,
  type MethodTrace,
} from "../src/index.ts";
import { md, setup } from "./helpers.ts";

const schemas = {
  "main.yaml": `
name: main
types:
  Citable:
    interface: true
    methods:
      cite:
        kind: native
        params: { style: { enum: [short, long] } }
        returns: { type: string, minLength: 3 }
        validateOutput: true
  Note:
    implements: [Citable]
    frontmatter: { fields: { title: string, tags: "string[]", next: "ref<Note>[]" } }
    methods:
      noCycle: { kind: formal, check: acyclic, field: next, returns: boolean }
      wordCount: { kind: formal, check: word-count }
      missing: { kind: native }
      summarize:
        kind: ai
        system: "You summarize {{type}} documents."
        prompt: "Summarize {{title}} ({{fields.tags}}) for {{args.audience}}: {{lead}}"
        params: { audience: string }
        returns: { type: object, required: [summary], fields: { summary: { type: string, maxLength: 20 } } }
        maxTokens: 100
        timeoutMs: 50
        fallback: plainSummary
      strictSummary:
        kind: ai
        prompt: "Summarize {{title}}"
        returns: { type: object, required: [summary], fields: { summary: string } }
      plainSummary: { kind: native, returns: { type: object, fields: { summary: string } } }
  Memo:
    extends: Note
`,
};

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
  it("dispatches along the ancestry and lets subtypes override", async () => {
    const { engine, schema } = await setup(schemas);
    engine.registerMethod("Citable", "cite", (self, style?: string) =>
      style === "long" ? `${self.title} (${self.type.label})` : self.title,
    );
    const memo = engine.instantiate<{ cite(style?: string): string }>(
      schema,
      md("type: memo\ntitle: Memo"),
    );
    expect(memo.type.label).toBe("Memo");
    expect(memo.cite()).toBe("Memo");
    expect(memo.cite("long")).toBe("Memo (Memo)");
    engine.registerMethod("Memo", "cite", () => "overridden");
    expect(memo.call("cite")).toBe("overridden");
  });

  it("checks arguments, outputs and declarations", async () => {
    const { engine, schema } = await setup(schemas);
    engine.registerMethod("Citable", "cite", () => "no");
    const n = engine.instantiate(schema, note);
    expect(() => n.call("cite", "medium")).toThrow(/Invalid argument/);
    expect(() => n.call("cite")).toThrow(MethodError);
    expect(() => n.call("cite")).toThrow(/breaks its contract/);
    expect(() => n.call("missing")).toThrow(/No implementation is registered/);
    expect(() => n.call("unknown")).toThrow(/declares no method "unknown"/);
  });
});

describe("formal methods", () => {
  it("runs the built-in acyclic check and registered checks", async () => {
    const { engine, schema } = await setup(schemas);
    engine.registerCheck("word-count", (self) => ({
      ok: true,
      words: self.content.split(/\s+/).filter(Boolean).length,
    }));
    const n = engine.instantiate(schema, note);
    expect(n.call("noCycle")).toBe(true);
    expect(n.call("wordCount")).toEqual({ ok: true, words: 6 });
  });
});

describe("ai methods", () => {
  it("renders the prompt, parses and validates the output", async () => {
    const ai = provider(() => '```json\n{"summary": "Short."}\n```');
    const traces: MethodTrace[] = [];
    const { engine, schema } = await setup(schemas, undefined, {
      ai,
      onTrace: (t) => traces.push(t),
    });
    const n = engine.instantiate(schema, note);
    await expect(n.call("summarize", "students")).resolves.toEqual({ summary: "Short." });
    expect(ai.requests[0]).toMatchObject({
      method: "Note.summarize",
      system: "You summarize Note documents.",
      prompt: "Summarize Hello (a, b) for students: The lead text.",
      maxTokens: 100,
      object: { title: "Hello" },
    });
    expect(traces).toMatchObject([
      { method: "summarize", kind: "ai", implementation: "fake", ok: true },
    ]);
  });

  it("falls back when the output breaks the contract, the provider is missing or too slow", async () => {
    const traces: MethodTrace[] = [];
    const { engine, schema } = await setup(schemas, undefined, {
      ai: provider(() => ({ summary: "Far too long for twenty characters." })),
      onTrace: (t) => traces.push(t),
    });
    engine.registerMethod("Note", "plainSummary", (self) => ({ summary: self.lead }));
    const n = engine.instantiate(schema, note);
    await expect(n.call("summarize", "students")).resolves.toEqual({ summary: "The lead text." });
    expect(traces.map((t) => `${t.method}:${t.ok}:${t.fallback ?? ""}`)).toEqual([
      "summarize:false:",
      "plainSummary:true:summarize",
    ]);
    expect(traces[0]!.error).toMatch(/breaks its contract/);

    engine.setAiProvider(undefined);
    await expect(n.call("summarize")).resolves.toEqual({ summary: "The lead text." });
    await expect(n.call("strictSummary")).rejects.toThrow(/needs an AI provider/);

    engine.setAiProvider({
      complete: () => new Promise((r) => setTimeout(() => r({ summary: "late" }), 500)),
    });
    await expect(n.call("summarize")).resolves.toEqual({ summary: "The lead text." });
    expect(traces.at(-2)!.error).toMatch(/budget of 50 ms/);
  });

  it("rejects answers that are not JSON", async () => {
    const { engine, schema } = await setup(schemas, undefined, {
      ai: provider(() => "I think it is about greetings."),
    });
    await expect(engine.instantiate(schema, note).call("strictSummary")).rejects.toThrow(
      /did not answer with JSON/,
    );
  });
});

describe("templates", () => {
  it("renders fields, arguments, children and references", async () => {
    const { engine, schema } = await setup(schemas);
    const n = engine.instantiate(schema, note);
    expect(
      renderTemplate("{{title}}|{{tags}}|{{audience}}|{{missing}}|{{content}}", n, {
        audience: "all",
      }),
    ).toBe("Hello|a, b|all||The lead text.\n\n## Details\nMore.");
  });
});
