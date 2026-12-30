/** Node.js adapters: folders on disk as file sources, and schema modules loaded by path. */
import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { FileSource } from "./hierarchy/load.ts";
import { Schema } from "./schema/define.ts";

const IGNORED_DIRS = new Set([".git", "node_modules"]);

/** A folder on disk as a file source (`.git` and `node_modules` are skipped). */
export function fsSource(dir: string): FileSource {
  const root = resolve(dir);
  return {
    async list() {
      const out: string[] = [];
      const walk = async (current: string): Promise<void> => {
        for (const entry of await readdir(current, { withFileTypes: true })) {
          const full = join(current, entry.name);
          if (entry.isDirectory()) {
            if (!IGNORED_DIRS.has(entry.name)) await walk(full);
          } else if (entry.isFile()) {
            out.push(relative(root, full).split(sep).join("/"));
          }
        }
      };
      await walk(root);
      return out.sort();
    },
    read: (path) => readFile(join(root, path), "utf8"),
  };
}

/**
 * Imports a schema module (`.js`, or `.ts` with Node's type stripping) and returns its schema:
 * the export named `exportName`, else the default export, else the first exported schema.
 * A package name (`@site/schemas`) is imported as is.
 */
export async function importSchema(specifier: string, exportName?: string): Promise<Schema> {
  const isPath =
    specifier.startsWith(".") || specifier.startsWith("/") || /\.[cm]?[jt]s$/.test(specifier);
  const module = (await import(
    isPath ? pathToFileURL(resolve(specifier)).href : specifier
  )) as Record<string, unknown>;
  const candidate = exportName
    ? module[exportName]
    : Schema.is(module.default)
      ? module.default
      : Object.values(module).find((v) => Schema.is(v));
  if (!Schema.is(candidate)) {
    throw new Error(
      exportName
        ? `"${specifier}" exports no schema named "${exportName}".`
        : `"${specifier}" exports no schema (made with defineSchema).`,
    );
  }
  return candidate;
}
