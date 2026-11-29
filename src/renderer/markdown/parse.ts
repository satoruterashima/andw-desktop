/**
 * Markdown → mdast (single document AST, docs/07_RENDER_EXPORT.md).
 * Raw HTML nodes are kept in the tree but never rendered as HTML.
 */
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { Root, Heading, PhrasingContent, RootContent, Definition } from 'mdast';
import { stripFrontmatter } from '../../shared/andw-definition';

export interface OutlineItem {
  id: string;
  depth: number;
  text: string;
}

export interface ParsedDocument {
  tree: Root;
  outline: OutlineItem[];
  title: string | null;
  definitions: Map<string, Definition>;
  /** Number of characters of visible text (approximate, for reading time). */
  textLength: number;
}

const processor = unified().use(remarkParse).use(remarkGfm);

export function plainText(nodes: readonly (PhrasingContent | RootContent)[]): string {
  let out = '';
  for (const node of nodes) {
    if ('value' in node && typeof node.value === 'string' && node.type !== 'html') out += node.value;
    else if ('children' in node) out += plainText(node.children as RootContent[]);
    else if (node.type === 'break') out += ' ';
  }
  return out;
}

/** GitHub-like slug that keeps Japanese characters. */
export function slugify(text: string): string {
  return (
    text
      .trim()
      .toLowerCase()
      .replace(/[\s　]+/g, '-')
      .replace(/[^\p{L}\p{N}\-_]/gu, '')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'section'
  );
}

export function parseMarkdown(source: string): ParsedDocument {
  const tree = processor.parse(stripFrontmatter(source)) as Root;
  const outline: OutlineItem[] = [];
  const used = new Map<string, number>();
  const definitions = new Map<string, Definition>();
  let title: string | null = null;
  let textLength = 0;

  const visit = (node: Root | RootContent): void => {
    if (node.type === 'heading') {
      const heading = node as Heading;
      const text = plainText(heading.children).trim();
      const base = slugify(text);
      const count = used.get(base) ?? 0;
      used.set(base, count + 1);
      const id = count === 0 ? base : `${base}-${count}`;
      heading.data = { ...heading.data, hProperties: { id } };
      if (heading.depth === 1 && title === null) title = text;
      if (heading.depth >= 1 && heading.depth <= 3) outline.push({ id, depth: heading.depth, text });
    } else if (node.type === 'definition') {
      definitions.set(node.identifier.toLowerCase(), node);
    } else if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code') {
      textLength += node.value.length;
    }
    if ('children' in node) for (const child of node.children) visit(child as RootContent);
  };
  visit(tree);

  // Drop the H1 from the outline when it is the single document title.
  const h1s = outline.filter((o) => o.depth === 1);
  const filteredOutline = h1s.length === 1 ? outline.filter((o) => o.depth !== 1) : outline;
  return { tree, outline: filteredOutline, title, definitions, textLength };
}
