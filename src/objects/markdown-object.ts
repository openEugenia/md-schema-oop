/**
 * A typed Markdown document: its properties (frontmatter with inherited and default values,
 * AST, children, links) and the methods its type declares.
 */
import {
  analyzeContent,
  type ContentAnalysis,
  type HeadingInfo,
  type LinkInfo,
  type ParsedMarkdown,
} from "../markdown/document.ts";
import { basename, humanize } from "../paths.ts";
import type { ResolvedSlot, ResolvedType } from "../schema/registry.ts";

/** How a document is stored: a folder with an `index.md`, a `.md` file, or a folder without index. */
export type DocumentForm = "folder" | "file" | "virtual";

/** What an object needs from its hierarchy: identifiers and the conventions of the module. */
export interface ObjectIndex {
  get(id: string): MarkdownObject | undefined;
  readonly identity: string;
}

/** Calls a method declared by the type of an object (bound by the engine). */
export type MethodInvoker = (self: MarkdownObject, method: string, args: unknown[]) => unknown;

export interface MarkdownObjectInit {
  type: ResolvedType;
  form: DocumentForm;
  /** Folder (folder and virtual forms) or file path (file form), relative to the hierarchy root. */
  path: string;
  /** The Markdown file: `<folder>/index.md` or `<file>.md`; absent for a virtual document. */
  filePath?: string;
  document?: ParsedMarkdown;
  identity?: string;
}

export class MarkdownObject {
  readonly type: ResolvedType;
  readonly form: DocumentForm;
  readonly path: string;
  readonly filePath?: string;
  /** Folder against which relative links and `file` fields resolve. */
  readonly dir: string;
  /** Last segment of the path, without `.md`. */
  readonly name: string;
  readonly frontmatter: Readonly<Record<string, unknown>>;
  readonly content: string;
  readonly document?: ParsedMarkdown;
  parent?: MarkdownObject;
  /** Position of the parent this object occupies (absent: unexpected child, or the root). */
  slot?: ResolvedSlot;
  readonly children: MarkdownObject[] = [];
  /** Files of the document that are not documents themselves (images, PDF…). */
  readonly attachments: string[] = [];
  index?: ObjectIndex;
  invoker?: MethodInvoker;
  private readonly identityKey: string;
  private analysisCache?: ContentAnalysis;

  constructor(init: MarkdownObjectInit) {
    this.type = init.type;
    this.form = init.form;
    this.path = init.path;
    if (init.filePath !== undefined) this.filePath = init.filePath;
    this.dir = init.form === "file" ? init.path.split("/").slice(0, -1).join("/") : init.path;
    this.name = basename(init.path).replace(/\.md$/i, "");
    this.frontmatter = init.document?.frontmatter ?? {};
    this.content = init.document?.content ?? "";
    if (init.document) this.document = init.document;
    this.identityKey = init.identity ?? "id";
  }

  /** Identifier (identity key of the module, `id` by default). */
  get id(): string | undefined {
    const value = this.frontmatter[this.index?.identity ?? this.identityKey];
    return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
  }

  get title(): string {
    const title = this.get("title") ?? this.get("name");
    return typeof title === "string" && title.trim() ? title.trim() : humanize(this.name || "root");
  }

  get analysis(): ContentAnalysis {
    this.analysisCache ??= analyzeContent(this.content);
    return this.analysisCache;
  }

  get headings(): HeadingInfo[] {
    return this.analysis.headings;
  }

  /** Text before the first section (the statement, abstract or summary of the document). */
  get lead(): string {
    return this.analysis.lead;
  }

  get links(): LinkInfo[] {
    return this.analysis.links;
  }

  /** Body of a section, by heading (or one of its aliases declared by the type). */
  section(heading: string): string | undefined {
    const direct = this.analysis.sections.get(heading);
    if (direct !== undefined) return direct;
    const declared = this.type.content.headings.required.find(
      (h) => h.heading === heading || h.aliases.includes(heading),
    );
    for (const name of declared ? [declared.heading, ...declared.aliases] : []) {
      const body = this.analysis.sections.get(name);
      if (body !== undefined) return body;
    }
    return undefined;
  }

  /**
   * Effective value of a field: the declared value, else (for an `inherit` field) the value of
   * the nearest ancestor whose type declares the field, else the default of the contract.
   */
  get(field: string): unknown {
    const value = this.frontmatter[field];
    if (value !== undefined && value !== null) return value;
    const spec = this.type.frontmatter.fields[field];
    if (spec?.inherit) {
      for (let p = this.parent; p; p = p.parent) {
        if (p.type.frontmatter.fields[field]) return p.get(field);
      }
    }
    return spec?.default;
  }

  /** Effective values of the declared fields, plus the other frontmatter keys. */
  get fields(): Record<string, unknown> {
    const out: Record<string, unknown> = { ...this.frontmatter };
    for (const name of Object.keys(this.type.frontmatter.fields)) {
      const value = this.get(name);
      if (value !== undefined) out[name] = value;
    }
    return out;
  }

  /** Documents named by a `ref` field (a list for a list of references). */
  resolve(field: string): MarkdownObject | MarkdownObject[] | undefined {
    const value = this.get(field);
    const lookup = (v: unknown): MarkdownObject | undefined =>
      typeof v === "string" || typeof v === "number" ? this.index?.get(String(v)) : undefined;
    if (Array.isArray(value)) {
      return value.map(lookup).filter((o): o is MarkdownObject => o !== undefined);
    }
    return lookup(value);
  }

  /** Same as `resolve`, always as a list. */
  resolveAll(field: string): MarkdownObject[] {
    const r = this.resolve(field);
    return r === undefined ? [] : Array.isArray(r) ? r : [r];
  }

  /** True if the type is `type` or inherits from it (`extends` or `implements`). */
  is(type: string | ResolvedType): boolean {
    return this.type.ancestry.some((t) =>
      typeof type === "string"
        ? t.label === type ||
          t.name === type ||
          t.id === type ||
          `${t.module.name}:${t.name}` === type
        : t === type,
    );
  }

  /** Ancestors from the root down to the parent. */
  ancestors(): MarkdownObject[] {
    const out: MarkdownObject[] = [];
    for (let p = this.parent; p; p = p.parent) out.unshift(p);
    return out;
  }

  /** Descendants, depth first (pre-order). */
  descendants(): MarkdownObject[] {
    return this.children.flatMap((c) => [c, ...c.descendants()]);
  }

  /** Children (or descendants with `deep`) of a type. */
  childrenOf(type: string, deep = false): MarkdownObject[] {
    return (deep ? this.descendants() : this.children).filter((c) => c.is(type));
  }

  /** Calls a method declared by the type (or one of its ancestors). */
  call<R = unknown>(method: string, ...args: unknown[]): R {
    if (!this.invoker) {
      throw new Error(
        `"${this.path || "/"}" is not bound to an engine: create it with MdHierarchyEngine.`,
      );
    }
    return this.invoker(this, method, args) as R;
  }

  /** Names of the methods declared by the type. */
  get methods(): string[] {
    return Object.keys(this.type.methods);
  }

  toJSON(): Record<string, unknown> {
    return {
      type: this.type.label,
      path: this.path,
      form: this.form,
      id: this.id,
      title: this.title,
      fields: this.fields,
      children: this.children.map((c) => c.toJSON()),
    };
  }
}

/** Members of `MarkdownObject` that a declared method cannot shadow. */
export const RESERVED_MEMBERS: ReadonlySet<string> = new Set([
  ...Object.getOwnPropertyNames(MarkdownObject.prototype),
  "type",
  "form",
  "path",
  "filePath",
  "dir",
  "name",
  "frontmatter",
  "content",
  "document",
  "parent",
  "slot",
  "children",
  "attachments",
  "index",
  "invoker",
  "identityKey",
  "analysisCache",
]);
