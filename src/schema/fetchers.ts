/** Schema fetchers that work everywhere (browser, Node, workers). See `md-schema-oop/node` for files. */
import type { FetchedSchema, SchemaFetcher } from "./resolver.ts";

/** Schemas held in memory, by URI (tests, bundled schemas, embedded defaults). */
export function memoryFetcher(entries: Record<string, FetchedSchema>): SchemaFetcher {
  return async (uri) => {
    const found = entries[uri];
    if (found === undefined) throw new Error(`No schema registered for "${uri}".`);
    return found;
  };
}

/** HTTP(S) fetcher based on the global `fetch`. */
export function httpFetcher(init?: RequestInit): SchemaFetcher {
  return async (uri) => {
    if (!/^https?:/i.test(uri)) throw new Error(`Not an HTTP URI: ${uri}`);
    const response = await fetch(uri, init);
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${uri}`);
    return response.text();
  };
}

/** Dispatches on the URI scheme (`https:`, `file:`, `memory:`…); `*` is the fallback. */
export function schemeFetcher(routes: Record<string, SchemaFetcher>): SchemaFetcher {
  return async (uri) => {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(uri)?.[1]?.toLowerCase() ?? "";
    const fetcher = routes[scheme] ?? routes["*"];
    if (!fetcher) throw new Error(`No fetcher for the scheme "${scheme}:" (${uri}).`);
    return fetcher(uri);
  };
}

/** Keeps every fetched schema for the lifetime of the fetcher. */
export function cachedFetcher(fetcher: SchemaFetcher): SchemaFetcher {
  const cache = new Map<string, Promise<FetchedSchema>>();
  return (uri) => {
    let entry = cache.get(uri);
    if (!entry) {
      entry = fetcher(uri);
      cache.set(uri, entry);
      entry.catch(() => cache.delete(uri));
    }
    return entry;
  };
}
