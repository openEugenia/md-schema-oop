/** POSIX path and glob utilities with no Node dependency (usable in the browser). */

/** Normalizes a path: drops `.`, resolves `..`, removes extra `/` and backslashes. */
export function normalizePath(path: string): string {
  const out: string[] = [];
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else out.push("..");
      continue;
    }
    out.push(part);
  }
  return out.join("/");
}

export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

export function basename(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? path : path.slice(i + 1);
}

export function extname(path: string): string {
  const base = basename(path);
  const i = base.lastIndexOf(".");
  return i <= 0 ? "" : base.slice(i).toLowerCase();
}

export function joinPath(...parts: string[]): string {
  return normalizePath(parts.filter((p) => p !== "").join("/"));
}

/** True if `path` is `dir` or lies under `dir`. The root `""` contains everything. */
export function isUnder(dir: string, path: string): boolean {
  if (dir === "") return true;
  return path === dir || path.startsWith(dir + "/");
}

/** Path of `path` relative to `dir` (which must contain it). */
export function relativeTo(dir: string, path: string): string {
  if (dir === "") return path;
  return path === dir ? "" : path.slice(dir.length + 1);
}

/** Relative path of `to` as seen from the folder `fromDir`. */
export function relativePath(fromDir: string, to: string): string {
  const a = fromDir === "" ? [] : fromDir.split("/");
  const b = to === "" ? [] : to.split("/");
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const parts = [...new Array<string>(a.length - i).fill(".."), ...b.slice(i)];
  return parts.length === 0 ? "." : parts.join("/");
}

const globCache = new Map<string, RegExp>();

/** Glob of one path segment: `*` (any run of characters), `?` (one character). */
export function segmentGlob(glob: string): RegExp {
  let re = globCache.get(glob);
  if (!re) {
    const body = glob
      .split("")
      .map((c) => (c === "*" ? ".*" : c === "?" ? "." : c.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
      .join("");
    re = new RegExp(`^${body}$`);
    globCache.set(glob, re);
  }
  return re;
}

export function matchSegment(glob: string, name: string): boolean {
  return segmentGlob(glob).test(name);
}

/** True if the name is reserved by one of the `ignore` globs. */
export function isIgnoredName(name: string, ignore: readonly string[]): boolean {
  return ignore.some((g) => matchSegment(g, name));
}

/**
 * Matches a relative path against a child-slot pattern, segment by segment. A reserved name
 * is only matched by a pattern segment that does not start with a wildcard: `*` never selects
 * `_summary`, but `_*` or `_summary` do.
 */
export function matchPattern(pattern: string, rel: string, ignore: readonly string[]): boolean {
  const ps = pattern.split("/").filter(Boolean);
  const rs = rel.split("/").filter(Boolean);
  if (ps.length !== rs.length) return false;
  return ps.every((p, i) => {
    const name = rs[i]!;
    if (!matchSegment(p, name)) return false;
    return !isIgnoredName(name, ignore) || !/^[*?]/.test(p);
  });
}

/** Human title from a file or folder name (`black-moon` → `Black moon`). */
export function humanize(name: string): string {
  const text = name.replace(/\.md$/i, "").replace(/[-_]+/g, " ").trim();
  return text ? text[0]!.toUpperCase() + text.slice(1) : name;
}

/** `ResearchNote` → `research-note`. */
export function kebabCase(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .replace(/[\s_]+/g, "-")
    .toLowerCase();
}

/** Grouped export, for those who prefer `PathUtils.normalizePath(…)`. */
export const PathUtils = {
  normalizePath,
  dirname,
  basename,
  extname,
  joinPath,
  isUnder,
  relativeTo,
  relativePath,
  matchSegment,
  matchPattern,
  isIgnoredName,
  humanize,
  kebabCase,
} as const;
