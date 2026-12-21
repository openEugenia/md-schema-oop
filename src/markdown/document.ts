/**
 * Markdown documents: YAML frontmatter, then a CommonMark body analysed as an AST (mdast):
 * section headings, lead text, links.
 */
import type { Heading, Nodes, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { parse as parseYaml } from "yaml";

/** A document as given to the validator or the object factory. */
export interface MarkdownDocumentData {
  /** Path of the file, relative to the root of the hierarchy (POSIX). */
  filePath: string;
  frontmatter: Record<string, unknown>;
  /** Markdown body, without the frontmatter. */
  content: string;
}

export interface ParsedMarkdown extends MarkdownDocumentData {
  hasFrontmatter: boolean;
  /** YAML error, if any (the frontmatter is then empty). */
  error?: string;
}

const FRONTMATTER_RE = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

export function parseMarkdownDocument(text: string, filePath = ""): ParsedMarkdown {
  const source = text.replace(/^﻿/, "");
  const match = FRONTMATTER_RE.exec(source);
  if (!match) return { filePath, frontmatter: {}, content: source, hasFrontmatter: false };
  const content = source.slice(match[0].length).replace(/^(?:[ \t]*\r?\n)+/, "");
  try {
    const parsed: unknown = parseYaml(match[1] ?? "");
    if (parsed === null || parsed === undefined) {
      return { filePath, frontmatter: {}, content, hasFrontmatter: true };
    }
    if (typeof parsed === "object" && !Array.isArray(parsed)) {
      return {
        filePath,
        frontmatter: parsed as Record<string, unknown>,
        content,
        hasFrontmatter: true,
      };
    }
    return {
      filePath,
      frontmatter: {},
      content,
      hasFrontmatter: true,
      error: "The frontmatter must be a YAML mapping.",
    };
  } catch (e) {
    const message = e instanceof Error ? e.message.split("\n")[0] : String(e);
    return {
      filePath,
      frontmatter: {},
      content,
      hasFrontmatter: true,
      error: `Invalid YAML frontmatter: ${message}`,
    };
  }
}

export interface HeadingInfo {
  depth: number;
  text: string;
  line: number;
}

export interface LinkInfo {
  kind: "link" | "image" | "definition";
  url: string;
  text: string;
  line: number;
}

/** What the validator and the objects read from a body. */
export interface ContentAnalysis {
  ast: Root;
  headings: HeadingInfo[];
  /** Text before the first section heading, a leading `#` title excluded. */
  lead: string;
  /** Section bodies by heading text (first occurrence), for any depth. */
  sections: Map<string, string>;
  links: LinkInfo[];
}

function textOf(node: Nodes): string {
  if ("value" in node && typeof node.value === "string") return node.value;
  if ("children" in node) return (node.children as Nodes[]).map(textOf).join("");
  return "";
}

/** Plain text of a Markdown fragment (formatting, links and images removed). */
export function markdownToText(markdown: string): string {
  const root = fromMarkdown(markdown);
  return root.children
    .map(textOf)
    .join("\n")
    .replace(/[ \t]+/g, " ")
    .trim();
}

export function analyzeContent(content: string): ContentAnalysis {
  const ast = fromMarkdown(content);
  const headings: HeadingInfo[] = [];
  const links: LinkInfo[] = [];
  const visit = (node: Nodes): void => {
    if (node.type === "heading") {
      headings.push({
        depth: node.depth,
        text: textOf(node).trim(),
        line: node.position?.start.line ?? 0,
      });
    }
    if (node.type === "link" || node.type === "image" || node.type === "definition") {
      links.push({
        kind: node.type,
        url: node.url,
        text: node.type === "image" ? (node.alt ?? "") : textOf(node),
        line: node.position?.start.line ?? 0,
      });
    }
    if ("children" in node) for (const child of node.children as Nodes[]) visit(child);
  };
  visit(ast);

  const offsets = (node: Nodes): [number, number] => [
    node.position?.start.offset ?? 0,
    node.position?.end.offset ?? 0,
  ];
  const blocks = ast.children;
  let start = 0;
  if (blocks[0]?.type === "heading" && blocks[0].depth === 1) start = offsets(blocks[0])[1];
  const firstSection = blocks.find(
    (b, i): b is Heading => b.type === "heading" && !(i === 0 && b.depth === 1),
  );
  const end = firstSection ? offsets(firstSection)[0] : content.length;
  const lead = content.slice(start, Math.max(start, end)).trim();

  const sections = new Map<string, string>();
  blocks.forEach((block, i) => {
    if (block.type !== "heading") return;
    const title = textOf(block).trim();
    if (sections.has(title)) return;
    const next = blocks.slice(i + 1).find((b) => b.type === "heading" && b.depth <= block.depth);
    const from = offsets(block)[1];
    const to = next ? offsets(next)[0] : content.length;
    sections.set(title, content.slice(from, to).trim());
  });

  return { ast, headings, lead, sections, links };
}

/** Parts in bold (`**…**`) of a Markdown fragment: the learning targets of a statement. */
export function boldParts(markdown: string): string[] {
  const out: string[] = [];
  const visit = (node: Nodes): void => {
    if (node.type === "strong") out.push(textOf(node).trim());
    else if ("children" in node) for (const child of node.children as Nodes[]) visit(child);
  };
  visit(fromMarkdown(markdown));
  return out.filter(Boolean);
}

/** Normalized heading for comparisons: no accents, lowercase, single spaces. */
export function normalizeHeading(heading: string): string {
  return heading
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
