/**
 * Implementations of the methods declared by the shared modules (`people`, `biblio`).
 * Registered once, they serve every type that inherits the declarations: a conference talk
 * or an Eugenia source gets `toBibtex` by implementing `biblio:Citable`.
 */
import type { MarkdownObject, MdHierarchyEngine } from "../../src/index.ts";

function names(self: MarkdownObject, field: string): string[] {
  const value = self.get(field);
  if (!Array.isArray(value)) return [];
  // References are resolved to their documents; free text (an Eugenia source) is kept.
  return value.map((v) => {
    const target = self.index?.get(String(v));
    return target ? String(target.get("name") ?? target.title) : String(v);
  });
}

function yearOf(self: MarkdownObject): string | undefined {
  for (const field of ["year", "published", "starts"]) {
    const match = /\d{4}/.exec(String(self.get(field) ?? ""));
    if (match) return match[0];
  }
  return undefined;
}

function entryType(self: MarkdownObject): string {
  if (self.is("biblio:Book") || self.get("kind") === "book") return "book";
  if (self.is("biblio:Article") || self.get("kind") === "article") return "article";
  if (self.is("Talk")) return "inproceedings";
  return "misc";
}

export function registerShared(engine: MdHierarchyEngine): void {
  engine.registerMethod("people:Author", "displayName", (self) => {
    const affiliation = self.get("affiliation");
    return affiliation ? `${self.get("name")} (${affiliation})` : String(self.get("name"));
  });

  engine.registerMethod("biblio:Citable", "toBibtex", (self, citeKey?: string) => {
    const authors = names(self, self.is("Talk") ? "speakers" : "authors");
    const lines = [
      `  title = {${self.title}}`,
      authors.length ? `  author = {${authors.join(" and ")}}` : undefined,
      yearOf(self) ? `  year = {${yearOf(self)}}` : undefined,
      self.get("publisher") ? `  publisher = {${self.get("publisher")}}` : undefined,
      self.get("venue") ? `  journal = {${self.get("venue")}}` : undefined,
      self.get("isbn") ? `  isbn = {${self.get("isbn")}}` : undefined,
      self.get("doi") ? `  doi = {${self.get("doi")}}` : undefined,
      self.get("url") ? `  url = {${self.get("url")}}` : undefined,
    ].filter(Boolean);
    return `@${entryType(self)}{${citeKey ?? self.id ?? self.name},\n${lines.join(",\n")}\n}`;
  });

  engine.registerMethod("biblio:Citable", "citation", (self) => {
    const authors = names(self, self.is("Talk") ? "speakers" : "authors");
    return [authors.join(", "), self.title, yearOf(self)].filter(Boolean).join(". ") + ".";
  });
}
