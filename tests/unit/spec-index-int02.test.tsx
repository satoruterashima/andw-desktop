// @vitest-environment jsdom
/**
 * The V-04 index and the rendered document agree.
 *  8-1 an expectation ("Expected Result: PASS") is not an execution result;
 *  8-2 IDs before the first heading (or in a table-only / list-only document) still get an exact, locatable target;
 *  8-3 a diagram in a footnote is counted where it is rendered (after the body), so a jump never lands on another diagram.
 * The rendered DOM is produced by the real MarkdownView; targets are resolved with the real locateSpecTarget.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { parseMarkdown } from '../../src/renderer/markdown/parse';
import { MarkdownView, type LinkHandlers } from '../../src/renderer/markdown/MarkdownView';
import { actualResultOf, buildSpecIndex, type SpecIndex, type SpecTarget } from '../../src/renderer/markdown/spec-index';
import { locateSpecTarget } from '../../src/renderer/markdown/spec-locate';

const noop: LinkHandlers = { onAnchor() {}, onDocument() {}, onExternal() {}, onBlocked() {}, onFolder() {}, hasFolder: () => false };
const NL = '\n';
const doc = (...lines: string[]) => lines.join(NL) + NL;
const index = (md: string, role: Parameters<typeof buildSpecIndex>[1]): SpecIndex => buildSpecIndex(parseMarkdown(md), role)!;

/** Renders the document with the real MarkdownView into the jsdom document and returns the scroll root (like App's scrollRef). */
function mount(md: string): HTMLElement {
  const parsed = parseMarkdown(md);
  const html = renderToStaticMarkup(createElement(MarkdownView, { tree: parsed.tree, docPath: 'a.md', rootId: 'r', theme: 'codex-ice-dark', links: noop, definitions: parsed.definitions }));
  document.body.innerHTML = `<div id="scroll"><article data-andw-document>${html}</article></div>`;
  return document.getElementById('scroll')!;
}
afterEach(() => {
  document.body.innerHTML = '';
});

describe('8-1 execution results vs expectations', () => {
  it.each([
    ['Expected Result: PASS', null],
    ['Expected result : PASS', null],
    ['expected  Result: FAIL', null],
    ['期待結果: PASS', null],
    ['期待 結果: PASS', null],
    ['想定結果：OK', null],
    ['予定 結果: PASS', null],
    ['Result: FAIL', 'FAIL'],
    ['結果: PASS', 'PASS'],
    ['実行結果：失敗', '失敗'],
    ['(Result: PASS)', 'PASS'],
    ['Actual Result: FAIL', 'FAIL'],
    ['Expected Result: PASS, Result: FAIL', 'FAIL'], // the expectation is skipped, the real result on the same line wins
    ['Result: PASS  Expected Result: FAIL', 'PASS'],
  ])('%s → %s', (line, want) => {
    const got = actualResultOf(line);
    expect(got === null ? null : got.trim()).toBe(want);
  });

  const TESTS = doc(
    '# テスト仕様書',
    '',
    '### TC-001 期待のみ',
    'Expected Result: PASS',
    '',
    '### TC-002 期待と実績が共存',
    'Expected Result: PASS',
    '',
    'Result: FAIL',
    '',
    '### TC-003 実績のみ',
    'Result: PASS',
    '',
    '### TC-004 日本語',
    '期待結果: PASS',
    '',
    '実行結果: 失敗',
    '',
    '### TC-005 想定のみ',
    '想定結果: OK',
  );

  it('counts only recorded execution results: expectation-only cases have no result; a later FAIL beats an earlier expectation', () => {
    const idx = index(TESTS, 'testing');
    if (idx.kind !== 'testing') throw new Error('not a testing index');
    const by = Object.fromEntries(idx.items.map((i) => [i.id, i.resultTone ?? 'none']));
    expect(by).toEqual({ 'TC-001': 'none', 'TC-002': 'fail', 'TC-003': 'pass', 'TC-004': 'fail', 'TC-005': 'none' });
    expect(idx.counts).toMatchObject({ pass: 1, fail: 2, none: 2 });
  });

  it('a table keeps working: "Expected Result" is ignored, "Actual Result" / "Result" are used', () => {
    const idx = index(
      doc('# 試験', '', '| ID | テスト項目 | Expected Result | Actual Result |', '|---|---|---|---|', '| TC-010 | a | PASS | FAIL |', '| TC-011 | b | PASS | |'),
      'testing',
    );
    if (idx.kind !== 'testing') throw new Error('not a testing index');
    const by = Object.fromEntries(idx.items.map((i) => [i.id, i.resultTone ?? 'none']));
    expect(by).toEqual({ 'TC-010': 'fail', 'TC-011': 'none' });
  });
});

describe('8-2 IDs without a preceding heading', () => {
  const exact = (root: HTMLElement, t: SpecTarget | null) => {
    expect(t).not.toBeNull();
    return locateSpecTarget(root, t!);
  };

  it('a document that STARTS with an ID table: every row has an exact target (no fallback heading needed)', () => {
    const md = doc('| ID | 要件 |', '|---|---|', '| REQ-001 | はじめ |', '| REQ-002 | つぎ |', '', '# 見出しは後から', '', '本文');
    const idx = index(md, 'requirements');
    if (idx.kind !== 'requirements') throw new Error('x');
    expect(idx.items.map((i) => i.id)).toEqual(['REQ-001', 'REQ-002']);
    const root = mount(md);
    const rows = idx.items.map((i) => exact(root, i.target));
    expect(rows.every((r) => r?.tagName === 'TR')).toBe(true);
    expect(rows[0]!.textContent).toContain('REQ-001');
    expect(rows[1]!.textContent).toContain('REQ-002');
    expect(idx.items[0]!.target).toMatchObject({ type: 'cell' });
    expect((idx.items[0]!.target as { fallback?: string }).fallback).toBeUndefined();
  });

  it('a table-only document and a list-only document', () => {
    const t = doc('| ID | 要件 |', '|---|---|', '| REQ-100 | x |');
    const ti = index(t, 'requirements');
    if (ti.kind !== 'requirements') throw new Error('x');
    expect(exact(mount(t), ti.items[0]!.target)?.textContent).toContain('REQ-100');

    const l = doc('- REQ-200 最初の項目', '- REQ-201 二つ目');
    const li = index(l, 'requirements');
    if (li.kind !== 'requirements') throw new Error('x');
    expect(li.items.map((i) => i.id)).toEqual(['REQ-200', 'REQ-201']);
    const root = mount(l);
    expect(exact(root, li.items[0]!.target)?.tagName).toBe('LI');
    expect(exact(root, li.items[1]!.target)?.textContent).toContain('REQ-201');
  });

  it('the same ID twice is NOT merged: both entries keep their own (n-th) element; counts are reported as written', () => {
    const md = doc('| ID | 要件 |', '|---|---|', '| REQ-001 | 一つ目 |', '| REQ-001 | 二つ目 |');
    const idx = index(md, 'requirements');
    if (idx.kind !== 'requirements') throw new Error('x');
    expect(idx.items).toHaveLength(2);
    expect(idx.items.every((i) => i.dup === 2)).toBe(true);
    const root = mount(md);
    const [a, b] = idx.items.map((i) => exact(root, i.target));
    expect(a).not.toBe(b);
    expect(a!.textContent).toContain('一つ目');
    expect(b!.textContent).toContain('二つ目');
  });

  it('with a heading present the heading is still recorded as the fallback', () => {
    const idx = index(doc('# T', '', '## 章', '', '| ID | 要件 |', '|---|---|', '| REQ-300 | x |'), 'requirements');
    if (idx.kind !== 'requirements') throw new Error('x');
    expect((idx.items[0]!.target as { fallback?: string }).fallback).toBe('章');
  });
});

describe('8-3 diagrams: index order = rendered order', () => {
  const MD = doc(
    '# 設計書',
    '',
    '## 構成',
    '',
    '```mermaid',
    'flowchart TD',
    '  A --> B',
    '```',
    '',
    '脚注の参照[^n]',
    '',
    '[^n]: 脚注の中の図',
    '',
    '    ```mermaid',
    '    sequenceDiagram',
    '      A->>B: hi',
    '    ```',
    '',
    '## 処理',
    '',
    '```mermaid',
    'pie',
    '  "a" : 1',
    '```',
    '',
    '```mermaid',
    'gantt',
    '  title t',
    '```',
  );

  it('every diagram entry jumps to ITS OWN element (a footnote diagram sits after the body diagrams)', () => {
    const idx = index(MD, 'design');
    if (idx.kind !== 'design') throw new Error('x');
    const root = mount(MD);
    const all = [...root.querySelectorAll('.md-mermaid')];
    expect(all).toHaveLength(4);
    expect(root.querySelectorAll('.md-footnotes .md-mermaid')).toHaveLength(1);
    expect(all[3]!.closest('.md-footnotes')).not.toBeNull(); // rendered last
    const byKind = new Map(idx.diagrams.map((d) => [d.kind, locateSpecTarget(root, d.target!)]));
    expect(byKind.get('フローチャート')).toBe(all[0]);
    expect(byKind.get('円グラフ')).toBe(all[1]);
    expect(byKind.get('ガントチャート')).toBe(all[2]);
    expect(byKind.get('シーケンス図')).toBe(all[3]);
    expect(byKind.get('シーケンス図')!.closest('.md-footnotes')).not.toBeNull();
    expect(new Set(byKind.values()).size).toBe(4); // no two entries share an element
  });

  it('per-section diagram counts do not depend on where the footnote definition was written', () => {
    const early = index(MD, 'design');
    // the same document with the footnote definition moved to the very end of the source
    const lateMd = doc(
      '# 設計書', '', '## 構成', '', '```mermaid', 'flowchart TD', '  A --> B', '```', '', '脚注の参照[^n]', '',
      '## 処理', '', '```mermaid', 'pie', '  "a" : 1', '```', '', '```mermaid', 'gantt', '  title t', '```', '',
      '[^n]: 脚注の中の図', '', '    ```mermaid', '    sequenceDiagram', '      A->>B: hi', '    ```',
    );
    const late = index(lateMd, 'design');
    if (early.kind !== 'design' || late.kind !== 'design') throw new Error('x');
    expect(early.sections.map((s) => [s.text, s.diagrams])).toEqual(late.sections.map((s) => [s.text, s.diagrams]));
    // the footnote diagram is displayed after the last section's own diagrams, so it is counted there (where a reader sees it)
    expect(early.sections.map((s) => s.diagrams)).toEqual([1, 3]);
    expect(early.diagrams.map((d) => d.kind)).toEqual(late.diagrams.map((d) => d.kind));
  });

  it('several diagrams in the body AND several in footnotes: each jump lands in the right place, in order', () => {
    const md = doc(
      '# 設計', '', '## 章', '',
      '```mermaid', 'flowchart TD', '  A-->B', '```', '',
      '参照[^a][^b]', '',
      '[^a]: 一つ目', '', '    ```mermaid', '    pie', '      "x":1', '    ```', '',
      '```mermaid', 'erDiagram', '  A ||--o{ B : has', '```', '',
      '[^b]: 二つ目', '', '    ```mermaid', '    gantt', '      title g', '    ```',
    );
    const idx = index(md, 'design');
    if (idx.kind !== 'design') throw new Error('x');
    const root = mount(md);
    const all = [...root.querySelectorAll('.md-mermaid')];
    expect(all).toHaveLength(4);
    const kinds = idx.diagrams.map((d) => d.kind);
    expect(kinds).toEqual(['フローチャート', 'ER図', '円グラフ', 'ガントチャート']); // rendered order: body, body, footnote a, footnote b
    idx.diagrams.forEach((d, i) => expect(locateSpecTarget(root, d.target!)).toBe(all[i]));
  });
});
