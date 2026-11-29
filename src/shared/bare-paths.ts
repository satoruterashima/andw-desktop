/**
 * Detects bare relative Markdown paths in prose (ADR-028), e.g.
 * `docs/progress/issue-007-report.md`, so they can be offered as in-root links.
 *
 * Deliberately conservative: the candidate must contain at least one "/" and
 * end in .md/.markdown; absolute paths, URLs and Windows paths are never
 * candidates. Code, inline code and existing links are never scanned.
 *
 * Performance: untrusted documents are scanned
 * synchronously in the renderer, so the scan must be linear. The text is cut
 * into maximal "runs" of path characters (one pass), and the anchored matcher is
 * tried only at the start of a run (and right after a previous match inside the
 * same run) — never at every character. 50,000 repeated Japanese characters
 * therefore cost one failed attempt, not 50,000.
 */
import type { Root } from 'mdast';
import { MAX_LINK_CHECKS } from './ipc';

export interface BareMatch {
  start: number;
  end: number;
  text: string;
}

const SEG = String.raw`[A-Za-z0-9_\-.぀-ヿ㐀-鿿]+`;
/** Maximal run of characters that can be part of a candidate. */
const RUN = new RegExp(String.raw`[A-Za-z0-9_\-./぀-ヿ㐀-鿿]+`, 'gu');
/** Sticky: matches only at `lastIndex` (no scanning, no slicing). */
const ANCHORED = new RegExp(String.raw`((?:\.{1,2}/)*${SEG}(?:/${SEG})+\.(?:md|markdown))(?![\w/\-])`, 'iuy');
/** A run that directly follows one of these is part of a URL / absolute / Windows path / e-mail etc. */
const FORBIDDEN_BEFORE = new Set(['\\', ':', '~', '@', '%', '#', '?', '=', '&']);

/**
 * Latin-hiragana-Latin inside one candidate ("Workspace/ProjectのANDW.md使用例") is a Japanese sentence with Latin words in it,
 * not a file name. Japanese file names themselves stay allowed: they do not sandwich a hiragana run between
 * Latin letters. A real path with such a name is still reachable as a Markdown link or in inline code.
 */
const LOOKS_LIKE_SENTENCE = /[A-Za-z0-9][぀-ゟ]+[A-Za-z0-9]/u;

const MAX_TEXT = 100_000;
const MAX_CANDIDATE = 512;

export function findBarePaths(text: string): BareMatch[] {
  if (text.length > MAX_TEXT) return [];
  const out: BareMatch[] = [];
  for (const run of text.matchAll(RUN)) {
    const base = run.index;
    if (base === undefined) continue;
    const before = base > 0 ? text[base - 1] : '';
    if (before && FORBIDDEN_BEFORE.has(before)) continue;
    let offset = 0;
    const value = run[0];
    while (offset < value.length) {
      ANCHORED.lastIndex = offset;
      const m = ANCHORED.exec(value);
      if (!m || !m[1]) break; // nothing in the rest of this run can start a candidate at its head → next run
      if (m[1].length <= MAX_CANDIDATE && !LOOKS_LIKE_SENTENCE.test(m[1])) out.push({ start: base + offset, end: base + offset + m[1].length, text: m[1] });
      offset += m[1].length;
    }
  }
  return out;
}

const SKIP = new Set(['code', 'inlineCode', 'link', 'linkReference', 'definition', 'html', 'image', 'imageReference', 'footnoteDefinition']);

/** Unique candidates in document order (capped), scanning prose text nodes only. */
export function collectBarePaths(tree: Root): string[] {
  const found = new Set<string>();
  const visit = (node: { type: string; value?: unknown; children?: unknown[] }): void => {
    if (found.size >= MAX_LINK_CHECKS || SKIP.has(node.type)) return;
    if (node.type === 'text' && typeof node.value === 'string') {
      for (const m of findBarePaths(node.value)) if (found.size < MAX_LINK_CHECKS) found.add(m.text);
    }
    if (Array.isArray(node.children)) for (const child of node.children) visit(child as typeof node);
  };
  visit(tree);
  return [...found];
}
