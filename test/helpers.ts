import {
  MdHierarchyEngine,
  memoryFetcher,
  memorySource,
  type Diagnostic,
  type EngineOptions,
} from "../src/index.ts";

/** An engine over schemas held in memory (`memory:/<name>`), and the resolved entry schema. */
export async function setup(
  schemas: Record<string, string>,
  entry = "memory:/main.yaml",
  options: EngineOptions = {},
) {
  const fetcher = memoryFetcher(
    Object.fromEntries(
      Object.entries(schemas).map(([k, v]) => [k.startsWith("memory:") ? k : `memory:/${k}`, v]),
    ),
  );
  const engine = new MdHierarchyEngine({ ...options, fetcher });
  const schema = await engine.resolveSchema(entry);
  return { engine, schema };
}

/** Loads and validates files held in memory. */
export async function validateFiles(
  schemas: Record<string, string>,
  files: Record<string, string>,
  options: EngineOptions = {},
) {
  const { engine, schema } = await setup(schemas, "memory:/main.yaml", options);
  const { hierarchy, report } = await engine.validate(schema, memorySource(files));
  return { engine, schema, hierarchy, report };
}

export function codes(diagnostics: readonly Diagnostic[]): string[] {
  return diagnostics.map((d) => d.code);
}

/** A Markdown document with a YAML frontmatter. */
export function md(frontmatter: string, body = ""): string {
  return `---\n${frontmatter.trim()}\n---\n\n${body}`;
}
