#!/usr/bin/env node
/** Command line: validate a hierarchy, print its typed tree, list the types of a schema. */
import { parseArgs } from "node:util";
import { MdHierarchyEngine } from "./engine.ts";
import type { MarkdownObject } from "./objects/markdown-object.ts";
import { fsSource, nodeFetcher, toSchemaUri } from "./node.ts";
import { SchemaError, type Diagnostic } from "./types.ts";

const USAGE = `md-schema-oop — typed hierarchies of Markdown documents

Usage:
  md-schema-oop validate <dir> --schema <file|url> [--type <Type>] [--strict] [--json]
  md-schema-oop tree <dir> --schema <file|url> [--type <Type>]
  md-schema-oop types <file|url>

Options:
  --schema <file|url>  schema module of the hierarchy (its "root" gives the type of <dir>)
  --type <Type>        type of the root folder, if the module names none (or another one)
  --strict             warnings fail the validation too
  --json               machine-readable report
  --cache <dir>        keep remote schemas in <dir> (used when the network fails)
  --offline            remote schemas come from the cache only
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
  console.log(`${"  ".repeat(depth)}${object.type.label}${id} — ${object.title}  ·  ${where}`);
  for (const child of object.children) printTree(child, depth + 1);
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      schema: { type: "string", short: "s" },
      type: { type: "string", short: "t" },
      strict: { type: "boolean" },
      json: { type: "boolean" },
      cache: { type: "string" },
      offline: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, target] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    return command || values.help ? 0 : 2;
  }
  const fetcherOptions: Parameters<typeof nodeFetcher>[0] = {};
  if (values.cache) fetcherOptions.cacheDir = values.cache;
  if (values.offline) fetcherOptions.offline = true;
  const engine = new MdHierarchyEngine({ fetcher: nodeFetcher(fetcherOptions) });

  if (command === "types") {
    if (!target) return usage("types needs a schema.");
    const schema = await engine.resolveSchema(toSchemaUri(target));
    for (const d of schema.diagnostics) console.error(line(d));
    for (const t of schema.registry.types) {
      const kind = t.isInterface ? "interface" : t.isAbstract ? "abstract" : "type";
      const parents = t.ancestry.slice(1).map((a) => a.label);
      const root = t === schema.rootType ? "  (root)" : "";
      console.log(`${kind} ${t.label}${parents.length ? ` : ${parents.join(", ")}` : ""}${root}`);
      if (t.isConcrete)
        console.log(`    discriminator: ${t.discriminator.join(", ")}  ·  layout: ${t.layout}`);
      const fields = Object.keys(t.frontmatter.fields);
      if (fields.length) console.log(`    fields: ${fields.join(", ")}`);
      for (const slot of t.children) {
        const card = `${slot.minItems ?? 0}..${slot.maxItems ?? "*"}`;
        console.log(
          `    children ${slot.pattern} → ${slot.types.map((c) => c.label).join(" | ")} [${card}]`,
        );
      }
      for (const m of Object.values(t.methods)) {
        console.log(`    ${m.kind} ${m.name}()${m.origin !== t.label ? ` from ${m.origin}` : ""}`);
      }
    }
    return 0;
  }

  if (command !== "validate" && command !== "tree") return usage(`unknown command "${command}".`);
  if (!target) return usage(`${command} needs a folder.`);
  if (!values.schema) return usage("--schema is required.");
  const schema = await engine.resolveSchema(toSchemaUri(values.schema));
  const loadOptions = values.type ? { rootType: values.type } : {};
  const { hierarchy, report } = await engine.validate(schema, fsSource(target), loadOptions);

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
    if (error instanceof SchemaError) {
      console.error(error.message);
      for (const d of error.diagnostics.filter((x) => x.level === "warning"))
        console.error(line(d));
    } else {
      console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    }
    process.exit(2);
  },
);
