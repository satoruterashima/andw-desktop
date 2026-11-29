/**
 * Specification index (V-04): a pure, read-only analysis of one parsed document (mdast) that yields a role-specific
 * navigation index — requirement IDs, diagrams, HTTP endpoints, test cases. The extraction rules are documented in
 * docs/07_RENDER_EXPORT.md §6 (rules version SPEC_RULES_VERSION) and are deliberately conservative:
 *  - only what the document states explicitly is extracted; nothing is inferred, counted up or judged (no progress, no PASS/FAIL guesses);
 *  - ambiguous notations are ignored, never interpreted by force;
 *  - the same ID found twice is reported as a collision, never merged;
 *  - every item carries a target that resolves to a real heading id of the rendered document.
 * The document body, the ANDW.md schema and the files on disk are never touched. New roles / notations are added by registering an extractor.
 */
import type { Root, RootContent, Heading, Table, ListItem, Code, InlineCode } from 'mdast';
import type { DocumentRole } from '../../shared/model';
import { plainText, type ParsedDocument } from './parse';

export const SPEC_RULES_VERSION = 1;

export type SpecKind = 'requirements' | 'design' | 'api' | 'testing';

/** Where an index entry jumps to. Every target carries the id of a heading as a safe fallback. */
export type SpecTarget =
  | { type: 'heading'; id: string }
  | { type: 'diagram'; index: number; fallback?: string }
  | { type: 'cell'; col: number; text: string; nth: number; fallback?: string }
  | { type: 'item'; text: string; nth: number; fallback?: string };

export type ResultTone = 'pass' | 'fail' | 'skip' | 'other';

export interface IdItem {
  id: string;
  title: string;
  target: SpecTarget | null;
  /** Explicitly written value of 重要度 / 優先度 / Priority (shown as written). */
  priority?: string;
  /** Explicitly written 受入条件 text (shortened). */
  acceptance?: string;
  /** A sub-heading called 受入条件 inside the requirement's section. */
  acceptanceTarget?: SpecTarget;
  /** Explicitly written result (testing only), as written, plus its colour class. */
  result?: string;
  resultTone?: ResultTone;
  /** How many items share this ID (1 = unique). */
  dup: number;
}

export interface Endpoint {
  method: string;
  path: string;
  target: SpecTarget | null;
  /** Title of the section it was found in. */
  section?: string;
  summary?: string;
  dup: number;
}

export interface DesignSection { id: string; text: string; diagrams: number }
export interface DiagramEntry { index: number; kind: string; label: string; section?: string; target: SpecTarget }
export interface LinkEntry { id: string; text: string }

export type SpecIndex =
  | { kind: 'requirements'; items: IdItem[]; duplicates: string[] }
  | { kind: 'testing'; items: IdItem[]; duplicates: string[]; counts: Record<ResultTone | 'none', number> }
  | { kind: 'api'; endpoints: Endpoint[]; methods: Record<string, number> }
  | { kind: 'design'; sections: DesignSection[]; diagrams: DiagramEntry[]; components: LinkEntry[]; related: LinkEntry[] };

export function isSpecIndexEmpty(index: SpecIndex): boolean {
  switch (index.kind) {
    case 'requirements':
    case 'testing':
      return index.items.length === 0;
    case 'api':
      return index.endpoints.length === 0;
    case 'design':
      return index.diagrams.length === 0 && index.components.length === 0 && index.related.length === 0 && index.sections.length === 0;
  }
}

// ---- rules ----------------------------------------------------------------------------------------------------------------------

/** An explicit ID: upper-case letters/digits segments ending in a number — REQ-001, FR-12, NFR-03, US-03, TC-AUTH-01, E2E-007. */
const ID_START = /^\[?([A-Z][A-Z0-9]{0,7}(?:-[A-Z][A-Z0-9]{0,7})*-\d{1,4})\]?(?![A-Za-z0-9_-])/;
const ID_WHOLE = /^\[?([A-Z][A-Z0-9]{0,7}(?:-[A-Z][A-Z0-9]{0,7})*-\d{1,4})\]?$/;
/** Look like IDs but are standards / encodings. */
const NOT_AN_ID = /^(UTF|ISO|SHA|MD|RFC|HTTP|HTTPS|TLS|SSL|IPV|AES|RSA|JIS|WCAG|EUC|CP|ECMA|IEEE|IEC|DIN|JSX|ES)-\d+$/;

const ENDPOINT = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/[^\s`'"<>)）]*|https?:\/\/[^\s`'"<>)）]+)/;
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

const COL = {
  id: /^(id|no\.?|#|番号|要件id|要件番号|テストid|テストケースid|ケースid|項目id|tc)$/i,
  title: /^(要件|要件名|名称|タイトル|件名|項目|テスト項目|テスト名|テストケース|概要|内容|説明|title|name|description|summary)$/i,
  priority: /^(重要度|優先度|優先順位|priority|severity|moscow)$/i,
  acceptance: /^(受入条件|受け入れ条件|受入基準|受け入れ基準|acceptance( criteria)?)$/i,
  result: /^(結果|テスト結果|実行結果|実際の結果|判定|result|actual result|status|ステータス)$/i,
  method: /^(メソッド|http ?メソッド|method|verb)$/i,
  path: /^(パス|path|エンドポイント|endpoint|url|uri|ルート|route)$/i,
  summary: /^(説明|概要|内容|description|summary|用途)$/i,
};

const LABEL = {
  priority: /(?:^|[\s(（[【])(?:重要度|優先度|優先順位|Priority|Severity)\s*[:：]\s*([^\n,，、;；)）\]】|]{1,40})/i,
  acceptance: /(?:^|[\s(（[【])(?:受入条件|受け入れ条件|受入基準|受け入れ基準|Acceptance(?: Criteria)?)\s*[:：]\s*([^\n]{1,200})/i,
};
/**
 * An EXECUTION result label. "Expected Result: PASS" / "期待 結果: ..." / "想定結果 ..." is the expectation, never the
 * outcome, so a label that directly follows an expectation word is skipped (the next real "Result: ..." on the line, or in a later
 * paragraph, is used instead).
 */
const RESULT_LABEL = /(?:^|[\s(（[【])(?:テスト結果|実行結果|実際の結果|結果|判定|Actual Result|Result)\s*[:：]\s*([^\n,，、;；)）\]】|]{1,24})/gi;
const EXPECTATION_BEFORE = /(?:expected|expectation|期待値?|想定|予定|予期|目標)[\s_-]*$/i;
export function actualResultOf(line: string): string | null {
  for (const m of line.matchAll(RESULT_LABEL)) {
    if (EXPECTATION_BEFORE.test(line.slice(0, m.index ?? 0))) continue;
    // the captured value may run on into the next label on the same line ("PASS  Expected Result: FAIL"): keep the value only
    return (m[1] ?? '').split(/\s{2,}/)[0]!.replace(/\s+(?:expected|expectation|期待|想定|予定|予期).*$/i, '');
  }
  return null;
}
const ACCEPTANCE_HEADING = /受入条件|受け入れ条件|受入基準|受け入れ基準|acceptance/i;
const COMPONENT_HEADING = /コンポーネント|構成要素|^components?\b/i;

const RESULT_TONE: Array<[RegExp, ResultTone]> = [
  [/^(pass(ed)?|ok|合格|成功)$/i, 'pass'],
  [/^(fail(ed)?|ng|不合格|失敗)$/i, 'fail'],
  [/^(skip(ped)?|blocked|n\/?a|未実施|スキップ|保留|対象外)$/i, 'skip'],
];
export function resultTone(value: string): ResultTone {
  const v = value.trim();
  for (const [re, tone] of RESULT_TONE) if (re.test(v)) return tone;
  return 'other';
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();
const empty = (s: string): boolean => s === '' || /^[-–—ー－]+$/.test(s);

const DIAGRAM_TYPES: Array<[RegExp, string]> = [
  [/^(flowchart|graph)\b/, 'フローチャート'],
  [/^sequenceDiagram\b/, 'シーケンス図'],
  [/^classDiagram\b/, 'クラス図'],
  [/^stateDiagram(-v2)?\b/, '状態遷移図'],
  [/^erDiagram\b/, 'ER図'],
  [/^gantt\b/, 'ガントチャート'],
  [/^pie\b/, '円グラフ'],
  [/^journey\b/, 'ユーザージャーニー'],
  [/^gitGraph\b/, 'Gitグラフ'],
  [/^mindmap\b/, 'マインドマップ'],
  [/^timeline\b/, 'タイムライン'],
  [/^C4(Context|Container|Component|Dynamic|Deployment)\b/, 'C4図'],
  [/^quadrantChart\b/, '象限図'],
  [/^requirementDiagram\b/, '要求図'],
  [/^(xychart-beta|sankey-beta)\b/, 'チャート'],
  [/^block-beta\b/, 'ブロック図'],
  [/^architecture-beta\b/, 'アーキテクチャ図'],
];

/** The diagram type is the first meaningful line of the Mermaid source (frontmatter, %% comments and init directives skipped). */
export function diagramKind(source: string): string {
  const lines = source.split(/\r?\n/);
  let i = 0;
  if (lines[0]?.trim() === '---') {
    i = lines.findIndex((l, n) => n > 0 && l.trim() === '---') + 1;
    if (i === 0) i = lines.length;
  }
  for (; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line === '' || line.startsWith('%%')) continue;
    for (const [re, label] of DIAGRAM_TYPES) if (re.test(line)) return label;
    return '図';
  }
  return '図';
}

/**
 * The order in which MarkdownView puts top-level nodes on screen: the body first, footnote definitions LAST (they are
 * collected at the end of the document). Positional DOM lookups (the n-th diagram / cell / item) must count in this order, not in source order.
 */
export function renderOrder(children: readonly RootContent[]): RootContent[] {
  return [...children.filter((n) => n.type !== 'footnoteDefinition'), ...children.filter((n) => n.type === 'footnoteDefinition')];
}

// ---- extraction -----------------------------------------------------------------------------------------------------------------

interface Cursor {
  headingId?: string;
  headingText?: string;
}

function headingIdOf(node: Heading): string | undefined {
  const props = (node.data as { hProperties?: { id?: unknown } } | undefined)?.hProperties;
  return typeof props?.id === 'string' ? props.id : undefined;
}

function idFrom(text: string, pattern: RegExp): string | null {
  const m = pattern.exec(text.trim());
  if (!m || NOT_AN_ID.test(m[1]!)) return null;
  return m[1]!;
}

/** Requirement IDs and test-case IDs share one extractor: they are both "an ID, a title and a few explicitly labelled values". */
function extractIdItems(tree: Root, mode: 'requirements' | 'testing'): IdItem[] {
  const items: IdItem[] = [];
  const seen = new Map<string, number>(); // `${type}:${text}` → occurrences so far (for the DOM lookup "nth")
  const nthOf = (type: string, text: string): number => {
    const key = `${type}:${text}`;
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return n;
  };
  const cursor: Cursor = {};
  let scope: { item: IdItem; depth: number } | null = null; // heading-based item: stays open until a heading of the same / higher level
  let inline: IdItem | null = null; // list-item-based item: open while visiting that list item

  const fill = (item: IdItem, text: string): void => {
    for (const line of text.split('\n')) {
      if (item.priority === undefined) {
        const p = LABEL.priority.exec(line);
        if (p && !empty(clean(p[1]!))) item.priority = clean(p[1]!);
      }
      if (item.acceptance === undefined) {
        const a = LABEL.acceptance.exec(line);
        if (a && !empty(clean(a[1]!))) item.acceptance = clip(clean(a[1]!), 90);
      }
      if (mode === 'testing' && item.result === undefined) {
        const r = actualResultOf(line);
        if (r && !empty(clean(r))) {
          item.result = clean(r);
          item.resultTone = resultTone(item.result);
        }
      }
    }
  };

  const fromTable = (table: Table): void => {
    const rows = table.children;
    if (rows.length < 2) return;
    const head = rows[0]!.children.map((c) => clean(plainText(c.children)));
    const find = (re: RegExp): number => head.findIndex((h) => re.test(h));
    let idCol = find(COL.id);
    if (idCol < 0) idCol = 0;
    const priorityCol = find(COL.priority);
    const acceptCol = find(COL.acceptance);
    const resultCol = mode === 'testing' ? find(COL.result) : -1;
    let titleCol = find(COL.title);
    if (titleCol < 0 || titleCol === idCol) titleCol = head.findIndex((_, i) => ![idCol, priorityCol, acceptCol, resultCol].includes(i));
    for (const row of rows.slice(1)) {
      const cells = row.children.map((c) => clean(plainText(c.children)));
      const cell = cells[idCol] ?? '';
      const m = ID_WHOLE.exec(cell);
      if (!m || NOT_AN_ID.test(m[1]!)) continue;
      const id = m[1]!;
      const item: IdItem = {
        id,
        title: titleCol >= 0 && cells[titleCol] ? clip(cells[titleCol]!, 90) : id,
        // 8-2: the exact cell is locatable without any heading; the heading is only an optional fallback
        target: { type: 'cell', col: idCol, text: cell, nth: nthOf(`cell${idCol}`, cell), ...(cursor.headingId ? { fallback: cursor.headingId } : {}) },
        dup: 1,
      };
      const take = (col: number): string | undefined => {
        const v = col >= 0 ? cells[col] : undefined;
        return v && !empty(v) ? v : undefined;
      };
      const pr = take(priorityCol);
      if (pr) item.priority = clip(pr, 40);
      const ac = take(acceptCol);
      if (ac) item.acceptance = clip(ac, 90);
      const rs = take(resultCol);
      if (rs) {
        item.result = clip(rs, 24);
        item.resultTone = resultTone(rs);
      }
      items.push(item);
    }
  };

  const visit = (node: RootContent): void => {
    switch (node.type) {
      case 'heading': {
        const heading = node as Heading;
        const text = clean(plainText(heading.children));
        const hid = headingIdOf(heading);
        if (scope && heading.depth > scope.depth && ACCEPTANCE_HEADING.test(text) && hid) scope.item.acceptanceTarget ??= { type: 'heading', id: hid };
        if (scope && heading.depth <= scope.depth) scope = null;
        cursor.headingId = hid;
        cursor.headingText = text;
        const id = idFrom(text, ID_START);
        if (id && hid) {
          const rest = text.slice(text.indexOf(id) + id.length).replace(/^[\]\s:：.\-–—)）]+/, '');
          const item: IdItem = { id, title: rest ? clip(rest, 90) : id, target: { type: 'heading', id: hid }, dup: 1 };
          items.push(item);
          scope = { item, depth: heading.depth };
        }
        return;
      }
      case 'table':
        fromTable(node as Table);
        return;
      case 'listItem': {
        const li = node as ListItem;
        const first = li.children[0];
        const text = first && first.type === 'paragraph' ? clean(plainText(first.children)) : '';
        const id = idFrom(text, ID_START);
        const previous = inline;
        if (id) {
          const rest = text.slice(text.indexOf(id) + id.length).replace(/^[\]\s:：.\-–—)）]+/, '');
          const item: IdItem = {
            id,
            title: rest ? clip(rest.replace(LABEL.priority, '').trim() || rest, 90) : id,
            target: { type: 'item', text: id, nth: nthOf('item', id), ...(cursor.headingId ? { fallback: cursor.headingId } : {}) },
            dup: 1,
          };
          items.push(item);
          inline = item;
        }
        for (const child of li.children) visit(child);
        inline = previous;
        return;
      }
      case 'paragraph': {
        const target = inline ?? scope?.item;
        if (target) fill(target, plainText(node.children));
        return;
      }
      default:
        if ('children' in node) for (const child of node.children as RootContent[]) visit(child);
    }
  };
  for (const node of renderOrder(tree.children)) visit(node);

  const count = new Map<string, number>();
  for (const it of items) count.set(it.id, (count.get(it.id) ?? 0) + 1);
  for (const it of items) it.dup = count.get(it.id)!;
  return items;
}

function extractEndpoints(tree: Root): Endpoint[] {
  const out: Endpoint[] = [];
  const seen = new Set<string>();
  const cursor: Cursor = {};

  const add = (method: string, rawPath: string, extra: { target?: SpecTarget | null; summary?: string } = {}): void => {
    const path = rawPath.replace(/[.,;:、。]+$/, '');
    const anchor = cursor.headingId;
    const key = `${method} ${path} @${anchor ?? ''}`;
    if (seen.has(key)) return; // the same endpoint written twice in one section (heading + sample) is one entry
    seen.add(key);
    let target: SpecTarget | null = extra.target ?? null;
    if (!target && anchor) target = { type: 'heading', id: anchor };
    out.push({ method, path, target, section: cursor.headingText, summary: extra.summary, dup: 1 });
  };
  const fromText = (text: string, extra?: { target?: SpecTarget | null; summary?: string }): boolean => {
    const m = ENDPOINT.exec(text.trim());
    if (!m) return false;
    add(m[1]!, m[2]!, extra);
    return true;
  };

  const fromTable = (table: Table): void => {
    const rows = table.children;
    if (rows.length < 2) return;
    const head = rows[0]!.children.map((c) => clean(plainText(c.children)));
    const methodCol = head.findIndex((h) => COL.method.test(h));
    const pathCol = head.findIndex((h) => COL.path.test(h));
    const sumCol = head.findIndex((h) => COL.summary.test(h));
    for (const row of rows.slice(1)) {
      const cells = row.children.map((c) => clean(plainText(c.children)));
      const summary = sumCol >= 0 && cells[sumCol] && !empty(cells[sumCol]!) ? clip(cells[sumCol]!, 80) : undefined;
      let matched = false;
      if (methodCol >= 0 && pathCol >= 0) {
        const method = (cells[methodCol] ?? '').toUpperCase();
        const path = cells[pathCol] ?? '';
        if (METHODS.has(method) && /^(\/|https?:\/\/)/.test(path) && !/\s/.test(path)) {
          add(method, path, { summary });
          matched = true;
        }
      }
      if (!matched) for (const cell of cells) if (fromText(cell, { summary })) break;
    }
  };

  const visit = (node: RootContent): void => {
    switch (node.type) {
      case 'heading': {
        cursor.headingId = headingIdOf(node as Heading);
        cursor.headingText = clean(plainText((node as Heading).children));
        fromText(cursor.headingText);
        return;
      }
      case 'table':
        fromTable(node as Table);
        return;
      case 'inlineCode':
        fromText((node as InlineCode).value);
        return;
      case 'code': {
        const code = node as Code;
        if ((code.lang ?? '').toLowerCase() === 'http') for (const line of code.value.split(/\r?\n/)) fromText(line);
        return;
      }
      case 'paragraph': {
        // A paragraph / list item that *starts* with "METHOD /path" (inline code inside it is handled by the inlineCode case).
        fromText(plainText(node.children));
        for (const child of node.children) visit(child as RootContent);
        return;
      }
      default:
        if ('children' in node) for (const child of node.children as RootContent[]) visit(child);
    }
  };
  for (const node of renderOrder(tree.children)) visit(node);

  const count = new Map<string, number>();
  for (const e of out) count.set(`${e.method} ${e.path}`, (count.get(`${e.method} ${e.path}`) ?? 0) + 1);
  for (const e of out) e.dup = count.get(`${e.method} ${e.path}`)!;
  return out;
}

function extractDesign(parsed: ParsedDocument): Extract<SpecIndex, { kind: 'design' }> {
  const headings: Array<{ id: string; depth: number; text: string }> = [];
  const diagrams: DiagramEntry[] = [];
  const links: Array<{ id: string; text: string }> = [];
  const cursor: Cursor = {};
  let diagramIndex = 0;

  const visit = (node: RootContent): void => {
    if (node.type === 'heading') {
      const id = headingIdOf(node as Heading);
      const text = clean(plainText((node as Heading).children));
      cursor.headingId = id;
      cursor.headingText = text;
      if (id) headings.push({ id, depth: (node as Heading).depth, text });
      return;
    }
    if (node.type === 'code') {
      const code = node as Code;
      if ((code.lang ?? '').toLowerCase() === 'mermaid') {
        const kind = diagramKind(code.value);
        const index = diagramIndex++;
        diagrams.push({
          index,
          kind,
          label: `図${index + 1} ${kind}`,
          section: cursor.headingText,
          target: { type: 'diagram', index, fallback: cursor.headingId },
        });
      }
      return;
    }
    if (node.type === 'link') {
      const url = (node as { url: string }).url;
      if (url.startsWith('#') && url.length > 1) {
        let id = url.slice(1);
        try { id = decodeURIComponent(id); } catch { /* keep as written */ }
        links.push({ id, text: clean(plainText((node as { children: RootContent[] }).children)) });
      }
    }
    if ('children' in node) for (const child of node.children as RootContent[]) visit(child);
  };
  for (const node of renderOrder(parsed.tree.children)) visit(node);

  const ids = new Set(headings.map((h) => h.id));
  const topDepth = headings.some((x) => x.depth === 2) ? 2 : 3;
  const top = headings.filter((h) => h.depth === topDepth);
  // diagrams per main section = diagrams whose nearest preceding heading is that section or one of its sub-sections
  const sections: DesignSection[] = top.map((s) => ({ id: s.id, text: s.text, diagrams: 0 }));
  if (sections.length > 0) {
    let current = -1;
    const order: Array<{ type: 'h'; id: string } | { type: 'd' }> = [];
    const collect = (node: RootContent): void => {
      if (node.type === 'heading') order.push({ type: 'h', id: headingIdOf(node as Heading) ?? '' });
      else if (node.type === 'code' && ((node as Code).lang ?? '').toLowerCase() === 'mermaid') order.push({ type: 'd' });
      else if ('children' in node) for (const child of node.children as RootContent[]) collect(child);
    };
    for (const node of renderOrder(parsed.tree.children)) collect(node);
    const topIds = new Map(sections.map((s, i) => [s.id, i]));
    const depthOf = new Map(headings.map((h) => [h.id, h.depth]));
    const topDepth = headings.some((x) => x.depth === 2) ? 2 : 3;
    for (const o of order) {
      if (o.type === 'h') {
        if (topIds.has(o.id)) current = topIds.get(o.id)!;
        else if ((depthOf.get(o.id) ?? 9) < topDepth) current = -1;
      } else {
        if (current >= 0) sections[current]!.diagrams += 1;
      }
    }
  }

  // components: the sub-headings (one level down) of a heading called コンポーネント / 構成要素 / Components
  const components: LinkEntry[] = [];
  headings.forEach((h, i) => {
    if (!COMPONENT_HEADING.test(h.text)) return;
    for (let j = i + 1; j < headings.length && headings[j]!.depth > h.depth; j++) {
      if (headings[j]!.depth === h.depth + 1) components.push({ id: headings[j]!.id, text: headings[j]!.text });
    }
  });

  // related sections: in-document links that resolve to a heading of this very document
  const related: LinkEntry[] = [];
  const seenRelated = new Set<string>();
  const byId = new Map(headings.map((h) => [h.id, h.text]));
  for (const l of links) {
    if (!ids.has(l.id) || seenRelated.has(l.id)) continue;
    seenRelated.add(l.id);
    related.push({ id: l.id, text: byId.get(l.id) ?? l.text });
    if (related.length >= 20) break;
  }
  return { kind: 'design', sections, diagrams, components, related };
}

// ---- registry (extension point) -------------------------------------------------------------------------------------------------

type Extractor = (parsed: ParsedDocument) => SpecIndex;

function summarizeIds(kind: 'requirements' | 'testing', parsed: ParsedDocument): SpecIndex {
  const items = extractIdItems(parsed.tree, kind);
  const duplicates = [...new Set(items.filter((i) => i.dup > 1).map((i) => i.id))];
  if (kind === 'requirements') return { kind, items, duplicates };
  const counts: Record<ResultTone | 'none', number> = { pass: 0, fail: 0, skip: 0, other: 0, none: 0 };
  for (const it of items) counts[it.resultTone ?? 'none'] += 1;
  return { kind, items, duplicates, counts };
}

function apiIndex(parsed: ParsedDocument): SpecIndex {
  const endpoints = extractEndpoints(parsed.tree);
  const methods: Record<string, number> = {};
  for (const e of endpoints) methods[e.method] = (methods[e.method] ?? 0) + 1;
  return { kind: 'api', endpoints, methods };
}

/** To support a new role or notation, add an entry here (and document the rule in docs/07_RENDER_EXPORT.md §6). */
const EXTRACTORS: Partial<Record<DocumentRole, Extractor>> = {
  requirements: (p) => summarizeIds('requirements', p),
  testing: (p) => summarizeIds('testing', p),
  architecture: extractDesign,
  design: extractDesign,
  api: apiIndex,
  specification: apiIndex,
};

/** `null` for every role without a dedicated view (and for Quick View documents) — those keep the generic reader. */
export function buildSpecIndex(parsed: ParsedDocument, role: DocumentRole | null | undefined): SpecIndex | null {
  if (!role) return null;
  const extract = EXTRACTORS[role];
  return extract ? extract(parsed) : null;
}
