/** SHA-256 digests of schema texts (Web Crypto: browser and Node ≥ 20). */

export async function sha256(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Digest in the `sha256:<hex>` notation used by schemas. */
export async function digestOf(text: string): Promise<string> {
  return `sha256:${await sha256(text)}`;
}

/** Compares a pinned digest with an actual one (case-insensitive hex, `sha256:` prefix optional). */
export function digestMatches(pinned: string, actual: string): boolean {
  const norm = (d: string): string =>
    d
      .trim()
      .toLowerCase()
      .replace(/^sha256:/, "");
  return norm(pinned) === norm(actual);
}

/** JSON with sorted keys, so that a schema given as an object has a stable digest. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
