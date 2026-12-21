/** Node.js adapters: folders on disk as file sources, `file:` URIs and an offline schema cache. */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FileSource } from "./hierarchy/load.ts";
import { httpFetcher, schemeFetcher } from "./schema/fetchers.ts";
import type { FetchedSchema, SchemaFetcher } from "./schema/resolver.ts";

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

/** `file:` URI of a path (relative paths are resolved against the working directory). */
export function toSchemaUri(pathOrUri: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(pathOrUri) && !/^[a-z]:[\\/]/i.test(pathOrUri)) return pathOrUri;
  return pathToFileURL(isAbsolute(pathOrUri) ? pathOrUri : resolve(pathOrUri)).href;
}

/** Reads `file:` URIs. */
export function fileFetcher(): SchemaFetcher {
  return async (uri) => readFile(fileURLToPath(uri), "utf8");
}

export interface NodeFetcherOptions {
  /**
   * Folder where remote schemas are kept: they are read from it when the network fails, so
   * that validation stays reproducible offline and in CI.
   */
  cacheDir?: string;
  /** Never use the network: remote schemas come from the cache only. */
  offline?: boolean;
}

/** `file:`, `http:` and `https:` schemas, with an optional offline cache of remote ones. */
export function nodeFetcher(options: NodeFetcherOptions = {}): SchemaFetcher {
  const http = httpFetcher();
  const remote: SchemaFetcher = async (uri) => {
    const cacheFile = options.cacheDir
      ? join(options.cacheDir, `${createHash("sha256").update(uri).digest("hex")}.schema`)
      : undefined;
    const fromCache = async (): Promise<FetchedSchema> => {
      if (!cacheFile) throw new Error(`Offline, and no cache for ${uri}.`);
      return readFile(cacheFile, "utf8");
    };
    if (options.offline) return fromCache();
    try {
      const text = (await http(uri)) as string;
      if (cacheFile) {
        await mkdir(options.cacheDir!, { recursive: true });
        await writeFile(cacheFile, text, "utf8");
      }
      return text;
    } catch (error) {
      if (cacheFile) return fromCache().catch(() => Promise.reject(error));
      throw error;
    }
  };
  return schemeFetcher({ file: fileFetcher(), http: remote, https: remote });
}
