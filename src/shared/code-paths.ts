/**
 * File / folder references written as inline code, e.g. `docs/01_PRODUCT_REQUIREMENTS.md`, `../README.md`,
 * `ANDW.md`, `examples/workspace/`.
 *
 * Inline code stays code. It becomes clickable ONLY when (a) its text has the unmistakable shape of a root-relative Markdown file or a
 * folder with a trailing "/", and (b) main confirms through the existing symlink/junction-safe check that it exists inside the root.
 * A candidate that fails either test is left exactly as it is (no warning: inline code is often an example, not a promise).
 * Prose paths keep their own contract (bare-paths.ts: missing / blocked are explained).
 */
import type { Root } from 'mdast';
import type { TreeNode } from './model';
import { MAX_LINK_CHECKS } from './ipc';

const MAX_LEN = 512;
/** Path segments: ASCII word characters, "-", ".", kana, kanji — the same alphabet as bare paths in prose. */
const SEG = String.raw`[A-Za-z0-9_\-.぀-ヿ㐀-鿿]+`;
const FILE = new RegExp(String.raw`^(?:\.{1,2}/)*(?:${SEG}/)*${SEG}\.(?:md|markdown)$`, 'iu');
const FOLDER = new RegExp(String.raw`^(?:\.{1,2}/)*(?:${SEG}/)+$`, 'u');

/** Shape test only (no I/O). Whitespace, wildcards, URLs, drive letters, backslashes, absolute and "~" paths never qualify. */
export function isCodePathCandidate(value: string): boolean {
  if (value.length === 0 || value.length > MAX_LEN) return false;
  if (!FILE.test(value) && !FOLDER.test(value)) return false;
  const last = value.replace(/\/$/, '').split('/').pop() ?? '';
  const stem = last.replace(/\.(md|markdown)$/i, '');
  return /[^.]/.test(stem); // a name made only of dots ("..md", "..") is not a file or folder
}

const SKIP = new Set(['code', 'link', 'linkReference', 'definition', 'html', 'image', 'imageReference']);

/** Unique inline-code candidates in document order, capped (never inside links, so no anchor is nested in an anchor). */
export function collectInlineCodePaths(tree: Root, limit: number = MAX_LINK_CHECKS): string[] {
  const found = new Set<string>();
  const visit = (node: { type: string; value?: unknown; children?: unknown[] }): void => {
    if (found.size >= limit || SKIP.has(node.type)) return;
    if (node.type === 'inlineCode' && typeof node.value === 'string' && isCodePathCandidate(node.value)) found.add(node.value);
    if (Array.isArray(node.children)) for (const child of node.children) visit(child as typeof node);
  };
  visit(tree);
  return [...found];
}

/** True when the scanned tree has a folder at this root-relative path ('' = the root). */
export function treeHasDir(nodes: TreeNode[], path: string): boolean {
  if (path === '') return true;
  for (const n of nodes) {
    if (n.kind !== 'dir') continue;
    if (n.path === path) return true;
    if (path.startsWith(`${n.path}/`) && n.children && treeHasDir(n.children, path)) return true;
  }
  return false;
}
