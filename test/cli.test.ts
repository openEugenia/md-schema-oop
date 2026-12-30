/** The command line, run from the sources with Node's type stripping. */
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));

async function cli(...args: string[]): Promise<{ code: number; stdout: string }> {
  try {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--experimental-strip-types", "--no-warnings", "src/cli.ts", ...args],
      { cwd: root },
    );
    return { code: 0, stdout };
  } catch (error) {
    const e = error as { code: number; stdout: string };
    return { code: e.code, stdout: e.stdout };
  }
}

describe("cli", () => {
  it("validates a hierarchy", async () => {
    const result = await cli(
      "validate",
      "examples/portfolio/site",
      "--schema",
      "examples/portfolio/schema.ts",
    );
    expect(result).toEqual({ code: 0, stdout: "✓ 5 document(s), 0 error(s), 0 warning(s)\n" });
  });

  it("fails on warnings with --strict, and reports as JSON", async () => {
    const args = [
      "validate",
      "examples/eugenia/demo-wiki",
      "--schema",
      "examples/eugenia/schema.ts",
    ];
    expect((await cli(...args)).code).toBe(0);
    const strict = await cli(...args, "--strict", "--json");
    expect(strict.code).toBe(1);
    const report = JSON.parse(strict.stdout) as {
      valid: boolean;
      documents: number;
      warnings: { code: string }[];
    };
    expect(report).toMatchObject({ valid: false, documents: 46 });
    expect(report.warnings.map((w) => w.code)).toEqual(["RECOMMENDED_FIELD"]);
  });

  it("prints the typed tree and the types", async () => {
    const tree = await cli(
      "tree",
      "examples/conference/event",
      "--schema",
      "examples/conference/schema.ts",
    );
    expect(tree.stdout.split("\n")[0]).toBe(
      "Conference #typed-docs-summit-2027 — Typed Docs Summit 2027  ·  index.md",
    );
    const types = await cli("types", "--schema", "examples/portfolio/schema.ts");
    expect(types.stdout).toContain("type Portfolio : people:Author, people:Person  (root)");
    expect(types.stdout).toContain("    children works/* → biblio:Work [1..*]");
    expect(types.stdout).toContain("repository: url?, uses: ref<biblio:Work>[]?");
  });

  it("exits with 2 on usage errors and unknown schemas", async () => {
    expect((await cli("validate", "examples/portfolio/site")).code).toBe(2);
    expect((await cli("validate", ".", "--schema", "nowhere.ts")).code).toBe(2);
  });
});
