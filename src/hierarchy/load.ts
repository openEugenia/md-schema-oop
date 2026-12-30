/**
 * Builds the typed hierarchy of a file tree. The type of a document comes from its position
 * (the child slots of its parent's type) and from its frontmatter discriminator (`type: …`),
 * which selects one of the types accepted at that position.
 */
import { parseMarkdownDocument, type ParsedMarkdown } from "../markdown/document.ts";
import {
  bindMethods,
  MarkdownObject,
  type DocumentForm,
  type MarkdownObjectInit,
  type ObjectContext,
} from "../objects/markdown-object.ts";
import type { AiProvider, MethodTrace } from "../objects/methods.ts";
import {
  basename,
  dirname,
  isIgnoredName,
  isUnder,
  joinPath,
  matchPattern,
  normalizePath,
  relativeTo,
} from "../paths.ts";
import type { ResolvedSlot, Schema, TypeInfo } from "../schema/define.ts";
import type { DocType } from "../schema/meta.ts";
import { SchemaError, type Diagnostic, type Layout } from "../types.ts";

/** A tree of files: a folder on disk, a git tree, an archive, memory… */
export interface FileSource {
  /** Every file, as POSIX paths relative to the root. */
  list(): Promise<string[]>;
  read(path: string): Promise<string>;
}

/** Files held in memory, by path. */
export function memorySource(files: Record<string, string>): FileSource {
  const entries = new Map(Object.entries(files).map(([p, c]) => [normalizePath(p), c]));
  return {
    list: async () => [...entries.keys()],
    read: async (path) => {
      const text = entries.get(normalizePath(path));
      if (text === undefined) throw new Error(`File not found: ${path}`);
      return text;
    },
  };
}

export interface LoadOptions {
  /** Type of the root folder (default: the `root` of the schema). */
  rootType?: DocType | string;
  /** Subfolder of the source to load as the root (default: the whole source). */
  root?: string;
  /** Model behind the `ai` methods. */
  ai?: AiProvider;
  /** Receives a trace of every method call. */
  onTrace?: (trace: MethodTrace) => void;
}

export class Hierarchy implements ObjectContext {
  readonly byId = new Map<string, MarkdownObject>();
  /** Objects by folder path, file path and `index.md` path. */
  readonly byPath = new Map<string, MarkdownObject>();
  readonly objects: MarkdownObject[] = [];
  readonly identity: string;
  readonly schema: Schema;
  readonly root: MarkdownObject;
  /** Every file of the hierarchy (paths relative to its root). */
  readonly files: ReadonlySet<string>;
  /** Problems found while typing the tree. */
  readonly diagnostics: Diagnostic[];
  ai?: AiProvider;
  onTrace?: (trace: MethodTrace) => void;

  constructor(
    schema: Schema,
    root: MarkdownObject,
    files: ReadonlySet<string>,
    diagnostics: Diagnostic[],
  ) {
    this.schema = schema;
    this.root = root;
    this.files = files;
    this.diagnostics = diagnostics;
    this.identity = schema.identity;
  }

  get(id: string): MarkdownObject | undefined {
    return this.byId.get(id);
  }

  /** Document at a path: its folder, its file, or its `index.md`. */
  at(path: string): MarkdownObject | undefined {
    const p = normalizePath(path);
    return (
      this.byPath.get(p) ?? (basename(p) === "index.md" ? this.byPath.get(dirname(p)) : undefined)
    );
  }

  /** Documents of a type (subtypes included). */
  ofType(type: DocType | string): MarkdownObject[] {
    return this.objects.filter((o) => o.is(type));
  }

  find(predicate: (o: MarkdownObject) => boolean): MarkdownObject | undefined {
    return this.objects.find(predicate);
  }
}

interface Candidate {
  /** Path relative to the parent folder, without `.md` / `/index.md`. */
  rel: string;
  form: DocumentForm;
  /** Full path of the Markdown file (folder: `index.md`; file: `.md`). */
  file?: string;
}

function formLayout(form: DocumentForm): Exclude<Layout, "any"> {
  return form === "file" ? "file" : "folder";
}

function accepts(type: TypeInfo, form: DocumentForm): boolean {
  return type.layout === "any" || type.layout === formLayout(form);
}

/** Paths of a sorted list that start with `prefix` (contiguous in lexicographic order). */
function withPrefix(sorted: readonly string[], prefix: string): string[] {
  if (prefix === "") return [...sorted];
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]! < prefix) lo = mid + 1;
    else hi = mid;
  }
  const out: string[] = [];
  for (let i = lo; i < sorted.length && sorted[i]!.startsWith(prefix); i++) out.push(sorted[i]!);
  return out;
}

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/** Orders the children of each position by a numeric field, then by title and path. */
function sortChildren(parent: MarkdownObject, field: string): void {
  const slots = parent.type.children;
  const rank = (o: MarkdownObject): number => (o.slot ? slots.indexOf(o.slot) : slots.length);
  const key = (o: MarkdownObject): number => {
    const v = o.frontmatter[field];
    return typeof v === "number" && Number.isFinite(v) ? v : Number.POSITIVE_INFINITY;
  };
  parent.children.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (key(a) === key(b) ? 0 : key(a) < key(b) ? -1 : 1) ||
      collator.compare(a.title, b.title) ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
}

export async function loadHierarchy(
  schema: Schema,
  source: FileSource,
  options: LoadOptions = {},
): Promise<Hierarchy> {
  const rootDir = normalizePath(options.root ?? "");
  const rootType = options.rootType ? schema.type(options.rootType) : schema.root;
  if (!rootType) {
    throw new SchemaError(
      `The schema "${schema.name}" names no root type: set "root" or pass rootType.`,
    );
  }
  const listed = (await source.list()).map(normalizePath).filter((p) => p !== "");
  const all = listed
    .filter((p) => isUnder(rootDir, p) && p !== rootDir)
    .map((p) => relativeTo(rootDir, p))
    .sort();
  const files = new Set(all);
  const indexDirs = new Set(all.filter((p) => basename(p) === "index.md").map((p) => dirname(p)));
  const ignore = schema.ignore;
  const diagnostics: Diagnostic[] = [];
  const read = (path: string): Promise<string> => source.read(joinPath(rootDir, path));

  const readDocument = async (file: string | undefined): Promise<ParsedMarkdown | undefined> =>
    file ? parseMarkdownDocument(await read(file), file) : undefined;

  const build = (
    type: TypeInfo,
    form: DocumentForm,
    path: string,
    file?: string,
    document?: ParsedMarkdown,
  ): MarkdownObject => {
    const init: MarkdownObjectInit = { type, form, path };
    if (file) init.filePath = file;
    if (document) init.document = document;
    return new MarkdownObject(init);
  };

  const discriminatorOf = (doc: {
    frontmatter: Readonly<Record<string, unknown>>;
  }): string | undefined => {
    const value = doc.frontmatter[schema.discriminatorKey];
    return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  };

  const rootForm: DocumentForm = indexDirs.has("") ? "folder" : "virtual";
  const rootFile = rootForm === "folder" ? "index.md" : undefined;
  const root = build(rootType, rootForm, "", rootFile, await readDocument(rootFile));
  if (rootForm === "virtual" && rootType.index === "required" && rootType.layout !== "file") {
    diagnostics.push({
      level: "warning",
      code: "MISSING_INDEX",
      message: `The root folder has no index.md (required by "${rootType.name}").`,
      path: "index.md",
      type: rootType.name,
    });
  }

  /** Type of a document found at a slot, from its frontmatter discriminator. */
  const typeAt = (
    slot: ResolvedSlot,
    form: DocumentForm,
    discriminator: string | undefined,
    path: string,
  ): TypeInfo => {
    const fits = slot.candidates.filter((t) => accepts(t, form));
    const fallback =
      (slot.default && accepts(slot.default, form) ? slot.default : undefined) ??
      fits[0] ??
      slot.candidates[0]!;
    if (discriminator === undefined) return fallback;
    const matching = slot.candidates.filter((t) => t.discriminator.includes(discriminator));
    const best = matching.find((t) => accepts(t, form)) ?? matching[0];
    if (best) return best;
    const elsewhere = schema.byDiscriminator(discriminator);
    if (elsewhere[0]) {
      diagnostics.push({
        level: "error",
        code: "INVALID_CHILD_TYPE",
        message: `"${path}" is a "${elsewhere[0].name}", which is not accepted here (expected ${slot.types.map((t) => t.name).join(" or ")}).`,
        path,
        type: elsewhere[0].name,
      });
      return elsewhere[0];
    }
    diagnostics.push({
      level: "error",
      code: "UNKNOWN_TYPE",
      message: `"${path}" declares the unknown type "${discriminator}": it is read as a "${fallback.name}".`,
      path,
      type: fallback.name,
    });
    return fallback;
  };

  const attach = (parent: MarkdownObject, child: MarkdownObject): void => {
    child.parent = parent;
    parent.children.push(child);
  };

  const process = async (parent: MarkdownObject): Promise<void> => {
    if (parent.form === "file") return;
    const dir = parent.path;
    const prefix = dir === "" ? "" : `${dir}/`;
    const inside = withPrefix(all, prefix).map((p) => p.slice(prefix.length));

    // Candidates: folders with an index.md, .md files, folders without index holding Markdown.
    const candidates = new Map<string, Candidate>();
    for (const rel of inside) {
      const segments = rel.split("/");
      if (segments.length >= 2 && segments.at(-1) === "index.md") {
        const folder = segments.slice(0, -1).join("/");
        candidates.set(`${folder}|folder`, {
          rel: folder,
          form: "folder",
          file: joinPath(dir, rel),
        });
      } else if (rel.endsWith(".md") && rel !== "index.md") {
        const doc = rel.slice(0, -3);
        candidates.set(`${doc}|file`, { rel: doc, form: "file", file: joinPath(dir, rel) });
      } else continue;
      for (let k = 1; k < segments.length - 1; k++) {
        const folder = segments.slice(0, k).join("/");
        if (!indexDirs.has(joinPath(dir, folder)) && !candidates.has(`${folder}|virtual`)) {
          candidates.set(`${folder}|virtual`, { rel: folder, form: "virtual" });
        }
      }
    }
    const ordered = [...candidates.values()].sort((a, b) =>
      a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0,
    );

    const claimedFolders: string[] = [];
    const claimedFiles = new Set<string>();
    const consumed = new Set<string>();
    const insideClaimed = (rel: string): boolean =>
      claimedFolders.some((f) => rel !== f && isUnder(f, rel));

    for (const slot of parent.type.children) {
      for (const candidate of ordered) {
        if (
          candidate.form === "file"
            ? claimedFiles.has(candidate.rel)
            : claimedFolders.includes(candidate.rel)
        ) {
          continue;
        }
        if (insideClaimed(candidate.rel)) continue;
        if (!matchPattern(slot.pattern, candidate.rel, ignore)) continue;
        if (!slot.candidates.some((t) => accepts(t, candidate.form))) continue;
        const path = joinPath(dir, candidate.rel) + (candidate.form === "file" ? ".md" : "");
        const document = await readDocument(candidate.file);
        const discriminator = document ? discriminatorOf(document) : undefined;
        const type = typeAt(slot, candidate.form, discriminator, candidate.file ?? path);
        const child = build(type, candidate.form, path, candidate.file, document);
        child.slot = slot;
        attach(parent, child);
        if (candidate.form === "file") claimedFiles.add(candidate.rel);
        else claimedFolders.push(candidate.rel);
        const segments = candidate.rel.split("/");
        for (let k = 1; k < segments.length; k++) consumed.add(segments.slice(0, k).join("/"));
        if (!accepts(type, candidate.form)) {
          diagnostics.push({
            level: "warning",
            code: "INVALID_LAYOUT",
            message: `"${path}" is stored as a ${candidate.form === "file" ? "file" : "folder"}, but a "${type.name}" is a ${type.layout}.`,
            path,
            type: type.name,
          });
        }
        if (candidate.form === "virtual" && type.index === "required") {
          diagnostics.push({
            level: "warning",
            code: "MISSING_INDEX",
            message: `The folder "${path}" contains documents but no index.md.`,
            path,
            type: type.name,
          });
        }
      }
    }

    // Folders that no slot accepts: still documents when their type is known, and reported.
    for (const candidate of ordered) {
      if (candidate.form === "file" || candidate.rel.includes("/")) continue;
      if (claimedFolders.includes(candidate.rel) || consumed.has(candidate.rel)) continue;
      if (isIgnoredName(candidate.rel, ignore)) continue;
      const path = joinPath(dir, candidate.rel);
      const probe = await readDocument(candidate.file);
      const discriminator = probe ? discriminatorOf(probe) : undefined;
      const type = discriminator ? schema.byDiscriminator(discriminator)[0] : undefined;
      diagnostics.push({
        level: "warning",
        code: "UNEXPECTED_CHILD",
        message:
          parent.type.children.length === 0
            ? `"${path}" is stored under "${parent.filePath ?? (parent.path || "/")}", a "${parent.type.name}", which has no children.`
            : `"${path}" is not at a position "${parent.type.name}" declares for its children (${parent.type.children.map((s) => s.pattern).join(", ")}).`,
        path,
        type: parent.type.name,
      });
      if (type && candidate.form === "folder") {
        attach(parent, build(type, "folder", path, candidate.file, probe));
        claimedFolders.push(candidate.rel);
      }
    }

    // Attachments: the other files, outside reserved names and child documents.
    for (const rel of inside) {
      if (rel === "index.md") continue;
      if (rel.split("/").some((s) => isIgnoredName(s, ignore))) continue;
      const doc = rel.endsWith(".md") ? rel.slice(0, -3) : undefined;
      if (doc !== undefined && claimedFiles.has(doc)) continue;
      if (claimedFolders.some((f) => isUnder(f, rel))) continue;
      parent.attachments.push(joinPath(dir, rel));
    }

    if (schema.orderBy) sortChildren(parent, schema.orderBy);
    for (const child of parent.children) await process(child);
  };

  await process(root);

  const hierarchy = new Hierarchy(schema, root, files, diagnostics);
  if (options.ai) hierarchy.ai = options.ai;
  if (options.onTrace) hierarchy.onTrace = options.onTrace;
  const register = (object: MarkdownObject): void => {
    object.context = hierarchy;
    bindMethods(object);
    hierarchy.objects.push(object);
    hierarchy.byPath.set(object.path, object);
    if (object.filePath) hierarchy.byPath.set(object.filePath, object);
    const id = object.form === "virtual" ? undefined : object.id;
    if (id !== undefined) {
      const other = hierarchy.byId.get(id);
      if (other) {
        diagnostics.push({
          level: "error",
          code: "DUPLICATE_ID",
          message: `The identifier "${id}" is used by "${other.filePath}" and "${object.filePath}".`,
          path: object.filePath ?? object.path,
          type: object.type.name,
          field: schema.identity,
        });
      } else hierarchy.byId.set(id, object);
    }
    for (const child of object.children) register(child);
  };
  register(root);
  return hierarchy;
}
