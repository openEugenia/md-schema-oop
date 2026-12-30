#!/usr/bin/env node
/** Command line: validate a hierarchy, print its typed tree, list the types of a schema. */
import { parseArgs } from "node:util";
import { validate } from "./api.ts";
import { importSchema, fsSource } from "./node.ts";
import type { MarkdownObject } from "./objects/markdown-object.ts";
import { describeField } from "./schema/define.ts";
import { SchemaError, type Diagnostic } from "./types.ts";

const USAGE = `md-schema-oop — typed hierarchies of Markdown documents

Usage:
  md-schema-oop validate <dir> --schema <module> [--export <name>] [--type <Type>] [--strict] [--json]
  md-schema-oop tree <dir> --schema <module> [--export <name>] [--type <Type>]
  md-schema-oop types --schema <module> [--export <name>]

Options:
  --schema <module>  module exporting a schema made with defineSchema (a .js file, a .ts file
                     with Node's type stripping, or a package name)
  --export <name>    export holding the schema (default: the default export, else the first schema)
  --type <Type>      type of the root folder, if the schema names none (or another one)
  --strict           warnings fail the validation too
  --json             machine-readable report
`;

function line(d: Diagnostic): string {
  const where = d.path ? `${d.path}: ` : "";
  const origin = d.origin && d.origin !== d.type ? ` [from ${d.origin}]` : "";
  return `${d.level === "error" ? "error  " : "warning"} ${where}${d.message} (${d.code})${origin}`;
}

function printTree(object: MarkdownObject, depth = 0): void {
  const id = object.id ? ` #${object.id}` : "";
  const where =
    object.form === "virtual"
      ? `${object.path || "/"} (no index)`
      : (object.filePath ?? object.path);
  console.log(`${"  ".repeat(depth)}${object.type.name}${id} — ${object.title}  ·  ${where}`);
  for (const child of object.children) printTree(child, depth + 1);
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      schema: { type: "string", short: "s" },
      export: { type: "string" },
      type: { type: "string", short: "t" },
      strict: { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, target] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    return command || values.help ? 0 : 2;
  }
  if (!["validate", "tree", "types"].includes(command))
    return usage(`unknown command "${command}".`);
  if (!values.schema) return usage("--schema is required.");
  const schema = await importSchema(values.schema, values.export);

  if (command === "types") {
    for (const d of schema.diagnostics) console.error(line(d));
    for (const t of schema.types) {
      const kind = t.isInterface ? "interface" : t.isAbstract ? "abstract" : "type";
      const parents = t.ancestry.slice(1).map((a) => a.name);
      const root = t === schema.root ? "  (root)" : "";
      console.log(`${kind} ${t.name}${parents.length ? ` : ${parents.join(", ")}` : ""}${root}`);
      if (t.isConcrete)
        console.log(`    discriminator: ${t.discriminator.join(", ")}  ·  layout: ${t.layout}`);
      const own = Object.entries(t.schema.shape as Record<string, never>);
      if (own.length)
        console.log(`    fields: ${own.map(([k, s]) => `${k}: ${describeField(s)}`).join(", ")}`);
      for (const slot of t.children) {
        const card = `${slot.min ?? 0}..${slot.max ?? "*"}`;
        console.log(
          `    children ${slot.pattern} → ${slot.types.map((c) => c.name).join(" | ")} [${card}]`,
        );
      }
      for (const m of Object.values(t.methods)) {
        console.log(`    ${m.kind} ${m.name}()${m.origin !== t.name ? ` from ${m.origin}` : ""}`);
      }
    }
    return 0;
  }

  if (!target) return usage(`${command} needs a folder.`);
  const { hierarchy, report } = await validate(
    schema,
    fsSource(target),
    values.type ? { rootType: values.type } : {},
  );
  if (command === "tree") {
    printTree(hierarchy.root);
    return 0;
  }
  const failed = !report.valid || (values.strict === true && report.warnings.length > 0);
  if (values.json) {
    console.log(
      JSON.stringify({ ...report, valid: !failed, documents: hierarchy.objects.length }, null, 2),
    );
  } else {
    for (const d of report.diagnostics) console.log(line(d));
    const summary = `${hierarchy.objects.length} document(s), ${report.errors.length} error(s), ${report.warnings.length} warning(s)`;
    console.log(failed ? `✗ ${summary}` : `✓ ${summary}`);
  }
  return failed ? 1 : 0;
}

function usage(message: string): number {
  console.error(`md-schema-oop: ${message}\n\n${USAGE}`);
  return 2;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    if (error instanceof SchemaError) console.error(error.message);
    else console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exit(2);
  },
);
