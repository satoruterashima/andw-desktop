/**
 * V-04: the role-specific index is a pure read-only analysis of the parsed document.
 * Rules: docs/07_RENDER_EXPORT.md §6.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { parseMarkdown } from '../../src/renderer/markdown/parse';
import { buildSpecIndex, diagramKind, isSpecIndexEmpty, resultTone, type SpecIndex } from '../../src/renderer/markdown/spec-index';
import { SpecIndexPanel } from '../../src/renderer/components/SpecIndexPanel';
import { MarkdownView, type LinkHandlers } from '../../src/renderer/markdown/MarkdownView';

const index = (md: string, role: Parameters<typeof buildSpecIndex>[1]): SpecIndex | null => buildSpecIndex(parseMarkdown(md), role);
const headingIds = (md: string): Set<string> => {
  const ids = new Set<string>();
  const walk = (n: { type: string; children?: unknown[]; data?: { hProperties?: { id?: string } } }): void => {
    if (n.type === 'heading' && n.data?.hProperties?.id) ids.add(n.data.hProperties.id);
    for (const c of (n.children ?? []) as never[]) walk(c);
  };
  walk(parseMarkdown(md).tree as never);
  return ids;
};
const noop: LinkHandlers = { onAnchor() {}, onDocument() {}, onExternal() {}, onBlocked() {}, onFolder() {}, hasFolder: () => false };

const REQ = `# 要件定義書

## 1. 機能要件

### REQ-001 ログインできる
重要度: 高

受入条件: 正しい資格情報でホームへ遷移する

#### 受入条件
- 3回失敗でロック

### REQ-002: 履歴を見られる
優先度: 中

## 2. 一覧

| 要件ID | 要件 | 優先度 | 受入条件 |
|---|---|---|---|
| FR-10 | 検索 | Must | 1秒以内に結果 |
| FR-11 | 出力 | Should | - |

- NFR-01 応答は2秒以内 (重要度: 高)
- UTF-8 で保存する
`;

describe('requirements', () => {
  it('extracts explicit IDs from headings, tables and list items, with explicitly written priority / acceptance', () => {
    const idx = index(REQ, 'requirements');
    expect(idx?.kind).toBe('requirements');
    if (idx?.kind !== 'requirements') return;
    expect(idx.items.map((i) => i.id)).toEqual(['REQ-001', 'REQ-002', 'FR-10', 'FR-11', 'NFR-01']);
    const [r1, r2, f10, f11, n1] = idx.items;
    expect(r1).toMatchObject({ title: 'ログインできる', priority: '高', acceptance: '正しい資格情報でホームへ遷移する' });
    expect(r1!.acceptanceTarget).toMatchObject({ type: 'heading' });
    expect(r2).toMatchObject({ title: '履歴を見られる', priority: '中' });
    expect(r2!.acceptance).toBeUndefined(); // nothing is invented
    expect(f10).toMatchObject({ title: '検索', priority: 'Must', acceptance: '1秒以内に結果' });
    expect(f11!.acceptance).toBeUndefined(); // "-" is not an acceptance condition
    expect(n1).toMatchObject({ priority: '高' });
    expect(idx.items.some((i) => i.id.startsWith('UTF'))).toBe(false); // encodings / standards are not IDs
  });

  it('every heading target resolves to a real heading id of the document; table / list items carry a real fallback heading', () => {
    const ids = headingIds(REQ);
    const idx = index(REQ, 'requirements');
    if (idx?.kind !== 'requirements') throw new Error('x');
    for (const item of idx.items) {
      const t = item.target!;
      const id = t.type === 'heading' ? t.id : t.fallback;
      expect(ids.has(id!)).toBe(true);
    }
    expect(idx.items[0]!.target).toEqual({ type: 'heading', id: 'req-001-ログインできる' });
  });

  it('reports a duplicated ID as a collision and never merges the items', () => {
    const idx = index('## 要件\n\n### REQ-001 A\n\n### REQ-001 B\n\n### REQ-002 C\n', 'requirements');
    if (idx?.kind !== 'requirements') throw new Error('x');
    expect(idx.items).toHaveLength(3);
    expect(idx.duplicates).toEqual(['REQ-001']);
    expect(idx.items.filter((i) => i.id === 'REQ-001').every((i) => i.dup === 2)).toBe(true);
    expect(idx.items[2]!.dup).toBe(1);
  });

  it('a document without explicit IDs yields an empty index (plain reading) and invents nothing', () => {
    const idx = index('# 要件\n\n## 背景\n\nログインは重要です。\n\n- 速いこと\n', 'requirements');
    expect(idx && isSpecIndexEmpty(idx)).toBe(true);
    const html = renderToStaticMarkup(createElement(SpecIndexPanel, { index: idx!, onJump() {} }));
    expect(html).toContain('要件IDの記載が見つかりません');
    expect(html).not.toContain('spec-items');
  });

  it('unknown notations are left alone (lower case, no number, prose mentions)', () => {
    const idx = index('## 要件\n\n### req-001 lower\n\n### REQ 001 spaced\n\n### 要件REQ-003 prose\n\n段落 REQ-004 は文中。\n', 'requirements');
    expect(idx && isSpecIndexEmpty(idx)).toBe(true);
  });
});

const DESIGN = `# 設計書

## 全体構成

\`\`\`mermaid
%%{init: {"theme":"dark"}}%%
flowchart LR
  A --> B
\`\`\`

詳細は [コンポーネント](#コンポーネント) と [データ設計](#データ設計) を参照。

## コンポーネント

### 認証サービス
### 通知サービス

## データ設計

\`\`\`mermaid
---
title: ER
---
erDiagram
  A ||--o{ B : has
\`\`\`

\`\`\`mermaid
sequenceDiagram
  A->>B: hi
\`\`\`

\`\`\`mermaid
foo bar
\`\`\`
`;

describe('architecture / design', () => {
  it('lists diagrams in document order with their type and section, and counts them per main section', () => {
    const idx = index(DESIGN, 'architecture');
    if (idx?.kind !== 'design') throw new Error('x');
    expect(idx.diagrams.map((d) => [d.index, d.kind, d.section])).toEqual([
      [0, 'フローチャート', '全体構成'],
      [1, 'ER図', 'データ設計'],
      [2, 'シーケンス図', 'データ設計'],
      [3, '図', 'データ設計'], // unknown type: honest generic label
    ]);
    expect(idx.diagrams[1]!.target).toMatchObject({ type: 'diagram', index: 1, fallback: 'データ設計' });
    expect(idx.sections.map((s) => [s.text, s.diagrams])).toEqual([['全体構成', 1], ['コンポーネント', 0], ['データ設計', 3]]);
  });

  it('components are the sub-headings of a コンポーネント section; related sections are in-document links that resolve', () => {
    const idx = index(DESIGN + '\n[無い](#nowhere)\n', 'design');
    if (idx?.kind !== 'design') throw new Error('x');
    expect(idx.components.map((c) => c.text)).toEqual(['認証サービス', '通知サービス']);
    expect(idx.related.map((r) => r.id)).toEqual(['コンポーネント', 'データ設計']); // "#nowhere" does not resolve → not listed
  });

  it('diagram kinds: frontmatter / comments / init directives are skipped', () => {
    expect(diagramKind('---\ntitle: x\n---\n%% c\nstateDiagram-v2\n a-->b')).toBe('状態遷移図');
    expect(diagramKind('graph TD\nA-->B')).toBe('フローチャート');
    expect(diagramKind('')).toBe('図');
  });

  it('a design document without diagrams or components still lists its sections; a bare one is empty', () => {
    const idx = index('# T\n\n## 概要\n\n本文\n', 'design');
    if (idx?.kind !== 'design') throw new Error('x');
    expect(idx.diagrams).toEqual([]);
    expect(idx.sections.map((s) => s.text)).toEqual(['概要']);
    expect(isSpecIndexEmpty(index('本文だけ\n', 'design')!)).toBe(true);
  });
});

const API = `# API

## GET /users
一覧。

\`\`\`http
GET /users HTTP/1.1
\`\`\`

## 作成

\`POST /users\` でユーザーを作る。

- PATCH /users/{id} 更新
- \`DELETE /users/{id}\` 削除

| メソッド | パス | 説明 |
|---|---|---|
| PUT | /users/{id} | 置換 |
| get | /health | 稼働確認 |
| GET | not-a-path | 無視される |

## 重複

### GET /users
`;

describe('api / specification', () => {
  it('extracts only explicit METHOD + path notations and collapses a heading + its sample in the same section', () => {
    const idx = index(API, 'api');
    if (idx?.kind !== 'api') throw new Error('x');
    expect(idx.endpoints.map((e) => `${e.method} ${e.path}`)).toEqual([
      'GET /users', // heading + http sample of the same section = one entry
      'POST /users',
      'PATCH /users/{id}',
      'DELETE /users/{id}',
      'PUT /users/{id}',
      'GET /health',
      'GET /users', // second section → listed again and flagged
    ]);
    expect(idx.endpoints[0]!.dup).toBe(2);
    expect(idx.endpoints[6]!.dup).toBe(2);
    expect(idx.endpoints[4]!.summary).toBe('置換');
    expect(idx.methods).toEqual({ GET: 3, POST: 1, PATCH: 1, DELETE: 1, PUT: 1 });
    expect(idx.endpoints[0]!.target).toEqual({ type: 'heading', id: 'get-users' });
  });

  it('works for the specification role too, and renders one distinguishable badge per method', () => {
    const idx = index(API, 'specification')!;
    const html = renderToStaticMarkup(createElement(SpecIndexPanel, { index: idx, onJump() {} }));
    for (const m of ['m-get', 'm-post', 'm-put', 'm-patch', 'm-delete']) expect(html).toContain(m);
    expect(html).toContain('>PATCH<'); // the method is written out, not shown by colour alone
    expect(html).toContain('重複記載');
  });

  it('prose that merely mentions HTTP and non-HTTP specifications falls back to the generic view (empty index)', () => {
    const idx = index('# 仕様\n\nHTTP と get の話。 GET してはいけない /not。\n\n| 項目 | 値 |\n|---|---|\n| 速度 | 1 |\n', 'specification');
    expect(idx && isSpecIndexEmpty(idx)).toBe(true);
    const html = renderToStaticMarkup(createElement(SpecIndexPanel, { index: idx!, onJump() {} }));
    expect(html).toContain('通常の仕様書として表示');
  });
});

const TEST = `# テスト仕様

## 認証

### TC-001 ログイン成功
結果: PASS

### TC-002 ロック
Result: FAIL

### TC-003 リセット

## 一覧

| ID | テスト項目 | 結果 |
|---|---|---|
| TC-010 | 検索 | SKIP |
| TC-011 | 出力 | 未実施 |
| TC-012 | 印刷 | 要確認 |
| TC-013 | 他 |  |
`;

describe('testing', () => {
  it('shows only results the document states; no result is inferred for the others', () => {
    const idx = index(TEST, 'testing');
    if (idx?.kind !== 'testing') throw new Error('x');
    expect(idx.items.map((i) => [i.id, i.result ?? null, i.resultTone ?? null])).toEqual([
      ['TC-001', 'PASS', 'pass'],
      ['TC-002', 'FAIL', 'fail'],
      ['TC-003', null, null],
      ['TC-010', 'SKIP', 'skip'],
      ['TC-011', '未実施', 'skip'],
      ['TC-012', '要確認', 'other'],
      ['TC-013', null, null],
    ]);
    expect(idx.counts).toEqual({ pass: 1, fail: 1, skip: 2, other: 1, none: 2 });
    expect(resultTone('Passed')).toBe('pass');
    expect(resultTone('完了')).toBe('other');
  });

  it('a test-case ID found twice is a collision', () => {
    const idx = index('## a\n\n### TC-001 x\n\n## b\n\n### TC-001 y\n', 'testing');
    if (idx?.kind !== 'testing') throw new Error('x');
    expect(idx.duplicates).toEqual(['TC-001']);
  });

  it('the rendered panel states the counts of what the document wrote', () => {
    const html = renderToStaticMarkup(createElement(SpecIndexPanel, { index: index(TEST, 'testing')!, onJump() {} }));
    expect(html).toContain('<strong>7</strong>');
    expect(html).toContain('PASS系 1');
    expect(html).toContain('記載なし 2');
  });
});

describe('roles without a dedicated view, extension point and safety', () => {
  it('Quick View (no role) and other roles keep the generic reader', () => {
    for (const role of [null, undefined, 'overview', 'workflow', 'manual', 'plan', 'security', 'decision', 'other'] as const) {
      expect(index(REQ, role as never)).toBeNull();
    }
  });

  it('does not mutate the document or its rendering: the body renders identically with and without the index', () => {
    const parsed = parseMarkdown(REQ);
    const render = () => renderToStaticMarkup(createElement(MarkdownView, { tree: parsed.tree, docPath: 'a.md', rootId: 'r', theme: 'codex-ice-dark', links: noop, definitions: parsed.definitions }));
    const before = render();
    buildSpecIndex(parsed, 'requirements');
    buildSpecIndex(parsed, 'api');
    expect(render()).toBe(before);
  });

  it('is robust against hostile / odd input', () => {
    const odd = '### REQ-001 <script>alert(1)</script>\n\n| ID |\n|---|\n| REQ-002 |\n\n- REQ-003\n\n```mermaid\n```\n';
    const idx = index(odd, 'requirements');
    if (idx?.kind !== 'requirements') throw new Error('x');
    expect(idx.items.map((i) => i.id)).toEqual(['REQ-001', 'REQ-002', 'REQ-003']);
    const html = renderToStaticMarkup(createElement(SpecIndexPanel, { index: idx, onJump() {} }));
    expect(html).not.toMatch(/<script/i);
  });
});
