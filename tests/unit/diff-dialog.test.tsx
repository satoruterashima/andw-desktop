// @vitest-environment jsdom
/**
 * The compare dialog and the selection UI in the history dialog (renderer side), with a mocked window.andw.
 * Rows are plain text, every state is explained, stale answers are dropped, rendering is capped and expandable.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DiffDialog, type DiffTarget } from '../../src/renderer/components/DiffDialog';
import { GitHistoryDialog } from '../../src/renderer/components/GitHistoryDialog';
import type { GitCommitEntry, GitHistoryRequest, GitHistoryResult } from '../../src/shared/git-history';
import type { FetchedVersion, VersionsRequest, VersionsResult } from '../../src/shared/versions';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
  Element.prototype.animate = (() => ({ finished: Promise.resolve(), cancel() {}, onfinish: null })) as never;
});

const BASE = 'b'.repeat(40);
const sha = (n: number) => n.toString(16).padStart(40, '0');
const commit = (n: number, subject = `subject ${n}`): GitCommitEntry => ({ sha: sha(n), short: n.toString(16).padStart(7, '0'), date: '2026-01-02T03:04:05+09:00', author: `author ${n}`, subject });
const v = (text: string, ref: FetchedVersion['ref'] = { kind: 'git', sha: sha(1) }, p = 'docs/a.md'): FetchedVersion => ({ ref, path: p, text, size: Buffer.byteLength(text) });
const ok = (from: string, to: string, extra: Partial<VersionsResult & { ok: true }> = {}): VersionsResult => ({ ok: true, from: v(from, { kind: 'git', sha: sha(1) }), to: v(to, { kind: 'git', sha: sha(2) }), ...extra }) as VersionsResult;
function deferred<T>() {
  let resolve!: (x: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  delete (window as unknown as { andw?: unknown }).andw;
});
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const text = () => host!.textContent ?? '';
const button = (label: string) => [...host!.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
const rows = () => [...host!.querySelectorAll('tr.df-row')];

const FROM: DiffTarget = { ref: { kind: 'git', sha: sha(1) }, title: 'aaaaaaa 古い版' };
const TO: DiffTarget = { ref: { kind: 'git', sha: sha(2) }, title: 'bbbbbbb 新しい版' };

function mountDiff(getVersions: (r: VersionsRequest) => Promise<VersionsResult>) {
  (window as unknown as { andw: unknown }).andw = { getVersions };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  return (props: Partial<Parameters<typeof DiffDialog>[0]> = {}) =>
    act(() => root!.render(createElement(DiffDialog, { open: true, onClose() {}, rootId: 'r', docPath: 'docs/a.md', base: BASE, from: FROM, to: TO, ...props })));
}

describe('DiffDialog', () => {
  it('asks the main process for exactly the two versions (current path, pinned base, both refs) and shows a line diff with marks and numbers', async () => {
    const calls: VersionsRequest[] = [];
    const render = mountDiff(async (r) => { calls.push(r); return ok('a\nb\nc\n', 'a\nB\nc\nd\n'); });
    render();
    await flush();
    expect(calls).toEqual([{ rootId: 'r', path: 'docs/a.md', base: BASE, from: FROM.ref, to: TO.ref }]);
    expect(text()).toContain('+2 行追加');
    expect(text()).toContain('−1 行削除');
    expect(text()).toContain('2 行は同じ'); // a and c are unchanged
    const cells = rows().map((tr) => [...tr.querySelectorAll('td')]);
    expect(cells.map((c) => [c[0]!.textContent, c[1]!.textContent, c[3]!.textContent])).toEqual([
      ['1', '1', 'a'],
      ['2', '', 'b'],
      ['', '2', 'B'],
      ['3', '3', 'c'],
      ['', '4', 'd'],
    ]);
    // kinds, in order: eq, del, add, eq?, add
    const kinds = rows().map((tr) => [...tr.classList].find((c) => c.startsWith('is-')));
    expect(kinds).toEqual(['is-eq', 'is-del', 'is-add', 'is-eq', 'is-add']);
    // a mark and a hidden word, not colour alone
    expect(rows()[1]!.querySelector('.df-mark')!.textContent).toContain('−');
    expect(rows()[1]!.querySelector('.visually-hidden')!.textContent).toContain('削除');
    expect(rows()[2]!.querySelector('.df-mark')!.textContent).toContain('+');
    expect(rows()[2]!.querySelector('.visually-hidden')!.textContent).toContain('追加');
  });

  it('shows the titles of both versions and the path a version had when the document was renamed', async () => {
    const render = mountDiff(async () => ({ ok: true, from: v('a\n', FROM.ref, 'docs/old.md'), to: v('b\n', TO.ref) }));
    render();
    await flush();
    expect(text()).toContain('aaaaaaa 古い版');
    expect(text()).toContain('bbbbbbb 新しい版');
    expect(text()).toContain('この版でのパス: docs/old.md');
  });

  it('collapses long unchanged stretches (3 lines of context) and expands them on request', async () => {
    const body = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
    const changed = [...body];
    changed[19] = 'CHANGED';
    const render = mountDiff(async () => ok(body.join('\n') + '\n', changed.join('\n') + '\n'));
    render();
    await flush();
    expect(rows().length).toBe(3 + 1 + 1 + 3);
    expect(button('変更のない 16 行を表示')).toBeTruthy();
    expect(button('変更のない 17 行を表示')).toBeTruthy();
    await act(async () => button('変更のない 16 行を表示')!.click());
    expect(rows().length).toBe(3 + 1 + 1 + 3 + 16);
    expect(button('変更のない 16 行を表示')).toBeUndefined();
  });

  it('renders line text as plain text: markup, scripts and links stay literal', async () => {
    const evil = '<img src=x onerror="window.__pwned=1"> <script>window.__pwned=2</script> [x](javascript:alert(1)) **b** <b>t</b>';
    const render = mountDiff(async () => ok('# ok\n', `# ok\n${evil}\n`));
    render();
    await flush();
    expect(host!.querySelector('.df-table img, .df-table script, .df-table a, .df-table b')).toBeNull();
    expect(text()).toContain(evil);
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it('identical versions, and versions that differ only in line endings / the final newline, say so', async () => {
    const same = mountDiff(async () => ok('a\nb\n', 'a\nb\n'));
    same();
    await flush();
    expect(text()).toContain('2つの版は同一です');
    expect(rows()).toHaveLength(0);

    act(() => root!.unmount());
    root = createRoot(host!);
    const eol = mountDiff(async () => ok('a\r\nb\r\n', 'a\nb\n'));
    eol();
    await flush();
    expect(text()).toContain('行の内容は同じです');
    expect(text()).toContain('改行コード（CRLF → LF）');

    act(() => root!.unmount());
    root = createRoot(host!);
    const fin = mountDiff(async () => ok('a\nb', 'a\nb\n'));
    fin();
    await flush();
    expect(text()).toContain('末尾の改行の有無');
  });

  it('comparing with the current document says so, without claiming anything about the Git working tree', async () => {
    const render = mountDiff(async () => ({ ok: true, from: v('a\n'), to: v('b\n', { kind: 'current' }) }));
    render({ to: { ref: { kind: 'current' }, title: '現在の文書' } });
    await flush();
    expect(text()).toContain('現在の文書に、この版との差分があります');
    expect(text()).toContain('Gitの作業ツリー全体の状態ではありません');
  });

  it.each([
    [{ ok: false, reason: 'missing-at-commit', message: 'この版には、この文書がありません。', side: 'from' } as VersionsResult, '【古い版】この版には、この文書がありません。'],
    [{ ok: false, reason: 'not-text', message: 'この版はUTF-8のテキストではないため比較できません。', side: 'to' } as VersionsResult, '【新しい版】この版はUTF-8'],
    [{ ok: false, reason: 'history-changed', message: '履歴が書き換えられたため、続きを取得できません。' } as VersionsResult, '履歴が書き換えられた'],
    [{ ok: false, reason: 'no-repo', message: 'このフォルダはGitリポジトリではありません。' } as VersionsResult, 'Gitリポジトリではありません'],
  ])('explains an unavailable version: %j', async (result, expected) => {
    const render = mountDiff(async () => result);
    render();
    await flush();
    expect(text()).toContain(expected);
    expect(text()).toContain('閲覧・検索・ファイル監視・PDF／HTML出力には影響しません');
    expect(rows()).toHaveLength(0);
  });

  it('a rejected request is an explained state', async () => {
    const render = mountDiff(() => Promise.reject(new Error('ipc down')));
    render();
    await flush();
    expect(text()).toContain('版を取得できませんでした');
  });

  it('too many lines / too different: an explicit reason and NO partial diff', async () => {
    const many = Array.from({ length: 20_001 }, (_, i) => `l${i}`).join('\n');
    const a = mountDiff(async () => ok(many, 'x\n'));
    a();
    await flush(10);
    expect(text()).toContain('行数が多すぎるため');
    expect(rows()).toHaveLength(0);

    act(() => root!.unmount());
    root = createRoot(host!);
    const left = Array.from({ length: 1600 }, (_, i) => `left ${i}`).join('\n');
    const right = Array.from({ length: 1600 }, (_, i) => `right ${i}`).join('\n');
    const b = mountDiff(async () => ok(left, right));
    b();
    await flush(40);
    expect(text()).toContain('違いが大きすぎる');
    expect(rows()).toHaveLength(0);
  }, 20_000);

  it('draws at most 2,000 rows and shows the rest on request', async () => {
    const added = Array.from({ length: 4500 }, (_, i) => `new ${i}`).join('\n') + '\n';
    const render = mountDiff(async () => ok('', added));
    render();
    await flush(10);
    expect(rows()).toHaveLength(2000);
    expect(button('さらに2,000行を表示（2,000 / 4,500行）')).toBeTruthy();
    await act(async () => button('さらに2,000行を表示')!.click());
    expect(rows()).toHaveLength(4000);
    await act(async () => button('さらに2,000行を表示')!.click());
    expect(rows()).toHaveLength(4500);
    expect(button('さらに2,000行を表示')).toBeUndefined();
  }, 20_000);

  it('drops an answer that belongs to a version pair that is no longer shown (retargeted or closed)', async () => {
    const first = deferred<VersionsResult>();
    const second = deferred<VersionsResult>();
    const answers = [first, second];
    let n = 0;
    const render = mountDiff(() => answers[n++]!.promise);
    render();
    render({ to: { ref: { kind: 'git', sha: sha(3) }, title: 'ccccccc 別の版' } }); // retargeted before the first answered
    second.resolve(ok('x\n', 'second answer\n'));
    await flush();
    first.resolve(ok('x\n', 'FIRST ANSWER\n'));
    await flush();
    expect(text()).toContain('second answer');
    expect(text()).not.toContain('FIRST ANSWER');

    act(() => root!.unmount());
    root = createRoot(host!);
    const late = deferred<VersionsResult>();
    const r2 = mountDiff(() => late.promise);
    r2();
    r2({ open: false });
    late.resolve(ok('x\n', 'late\n'));
    await flush();
    expect(rows()).toHaveLength(0);
    expect(text()).not.toContain('late');
  });

  it('asks for nothing while closed or without a base', async () => {
    const calls: VersionsRequest[] = [];
    const render = mountDiff(async (r) => { calls.push(r); return ok('a\n', 'b\n'); });
    render({ open: false });
    render({ base: null });
    render({ from: null });
    await flush();
    expect(calls).toEqual([]);
  });
});

describe('selecting versions in the history dialog', () => {
  function mountHistory(versions: (r: VersionsRequest) => Promise<VersionsResult>, commits = [commit(5), commit(4), commit(3), commit(2), commit(1)]) {
    const history: GitHistoryRequest[] = [];
    (window as unknown as { andw: unknown }).andw = {
      getGitHistory: async (r: GitHistoryRequest): Promise<GitHistoryResult> => { history.push(r); return { ok: true, state: 'history', commits, skip: 0, hasMore: false, base: BASE, headMoved: false }; },
      getVersions: versions,
    };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(GitHistoryDialog, { open: true, onClose() {}, rootId: 'r', docPath: 'docs/a.md' })));
    return history;
  }
  const picks = () => [...host!.querySelectorAll<HTMLInputElement>('input.gh-pick')];

  it('two picked commits are compared old → new regardless of the order they were picked in, using the history list\'s pinned base', async () => {
    const calls: VersionsRequest[] = [];
    mountHistory(async (r) => { calls.push(r); return ok('a\n', 'b\n'); });
    await flush();
    expect(button('選んだ2版を比較')!.hasAttribute('disabled')).toBe(true);
    await act(async () => picks()[1]!.click()); // commit 4 (newer)
    await act(async () => picks()[3]!.click()); // commit 2 (older), picked second
    expect(button('選んだ2版を比較')!.hasAttribute('disabled')).toBe(false);
    await act(async () => button('選んだ2版を比較')!.click());
    await flush();
    expect(calls).toEqual([{ rootId: 'r', path: 'docs/a.md', base: BASE, from: { kind: 'git', sha: sha(2) }, to: { kind: 'git', sha: sha(4) } }]);
    expect(text()).toContain('版の比較');
    expect(text()).toContain('0000002 subject 2');
  });

  it('at most two can be picked (a third replaces the oldest pick)', async () => {
    mountHistory(async () => ok('a\n', 'b\n'));
    await flush();
    for (const i of [0, 1, 2]) await act(async () => picks()[i]!.click());
    expect(picks().map((p) => p.checked)).toEqual([false, true, true, false, false]);
  });

  it('"compare with the current document" sends the commit against { kind: "current" }', async () => {
    const calls: VersionsRequest[] = [];
    mountHistory(async (r) => { calls.push(r); return { ok: true, from: v('old\n'), to: v('new\n', { kind: 'current' }) }; });
    await flush();
    await act(async () => button('現在と比較')!.click());
    await flush();
    expect(calls[0]).toMatchObject({ path: 'docs/a.md', base: BASE, from: { kind: 'git', sha: sha(5) }, to: { kind: 'current' } });
    expect(text()).toContain('現在の文書');
  });

  it('selection is cleared when the list is refreshed', async () => {
    mountHistory(async () => ok('a\n', 'b\n'));
    await flush();
    await act(async () => picks()[0]!.click());
    expect(picks()[0]!.checked).toBe(true);
    // re-render for another document: the list reloads and nothing stays selected
    act(() => root!.render(createElement(GitHistoryDialog, { open: true, onClose() {}, rootId: 'r', docPath: 'docs/b.md' })));
    await flush();
    expect(picks().every((p) => !p.checked)).toBe(true);
  });
});

describe('mixed newlines and gap controls', () => {
  it('two mixed-EOL versions whose newlines sit in different places are NOT reported as identical', async () => {
    const render = mountDiff(async () => ok('a\r\nb\n', 'a\nb\r\n'));
    render();
    await flush();
    expect(text()).not.toContain('2つの版は同一です');
    expect(text()).toContain('行の内容は同じですが、改行コードが異なります');
    expect(text()).toContain('改行の位置');
    expect(rows()).toHaveLength(0); // no changed lines: newline codes are not counted as additions / removals
    expect(text()).toContain('+0 行追加'); // the newline difference is not counted as an addition
    expect(text()).toContain('−0 行削除');
  });

  it.each([
    ['LF vs CRLF', 'a\nb\n', 'a\r\nb\r\n', '改行コード（LF → CRLF）'],
    ['LF vs CR', 'a\nb\n', 'a\rb\r', '改行コード（LF → CR）'],
    ['CRLF vs mixed', 'a\r\nb\r\n', 'a\r\nb\n', '改行'],
    ['mixed in another order', 'a\nb\r\nc\r', 'a\r\nb\nc\r', '改行の位置'],
    ['final newline present vs absent', 'a\nb\n', 'a\nb', '末尾の改行の有無'],
    ['one line, with vs without a newline', 'a\n', 'a', '末尾の改行の有無'],
    ['LF → CRLF and no final newline', 'a\nb', 'a\r\nb\r\n', '改行'],
  ])('%s → "same lines, newline codes differ", never "identical"', async (_n, a, b, expected) => {
    const render = mountDiff(async () => ok(a, b));
    render();
    await flush();
    expect(text()).toContain('行の内容は同じですが、改行コードが異なります');
    expect(text()).toContain(expected);
    expect(text()).not.toContain('2つの版は同一です');
  });

  it('byte-identical versions are the only ones reported as identical; empty files and one-line files too', async () => {
    for (const [a, b] of [['a\r\nb\n', 'a\r\nb\n'], ['', ''], ['x', 'x'], ['a\n', 'a\n'], ['a\rb', 'a\rb']] as const) {
      act(() => root?.unmount());
      host?.remove();
      const render = mountDiff(async () => ok(a, b));
      render();
      await flush();
      expect(text(), JSON.stringify([a, b])).toContain('2つの版は同一です');
    }
  });

  it('a text change AND a newline change: the change is shown, the newline difference is noted, only the text change is counted', async () => {
    const render = mountDiff(async () => ok('a\r\nb\r\nc\r\n', 'a\nB\nc\n'));
    render();
    await flush();
    expect(text()).toContain('+1 行追加');
    expect(text()).toContain('−1 行削除');
    expect(text()).toContain('改行コード（CRLF → LF）');
    expect(rows().filter((r) => r.classList.contains('is-add'))).toHaveLength(1);
  });

  it('a BOM that differs is reported separately from newline codes and from "identical"', async () => {
    const render = mountDiff(async () => ({ ok: true, from: { ...v('a\n'), bom: true }, to: { ...v('a\n', TO.ref), bom: false } }));
    render();
    await flush();
    expect(text()).toContain('BOM');
    expect(text()).not.toContain('2つの版は同一です');
    expect(text()).not.toContain('改行コードが異なります');
  });

  /** old = 100 unchanged lines, new = `added` lines in front of them (so the 100 unchanged lines collapse into one trailing gap after 3 context lines). */
  const frontInsert = (added: number) => {
    const old = Array.from({ length: 100 }, (_, i) => `old ${i + 1}`);
    const fresh = [...Array.from({ length: added }, (_, i) => `new ${i + 1}`), ...old];
    return ok(old.join('\n') + '\n', fresh.join('\n') + '\n');
  };

  it('1,997 added lines + 3 context rows exactly fill the limit — the trailing gap can still be opened', async () => {
    const render = mountDiff(async () => frontInsert(1997));
    render();
    await flush(10);
    expect(rows()).toHaveLength(2000);
    expect(button('変更のない 97 行を表示')).toBeTruthy(); // before the fix this button was missing
    await act(async () => button('変更のない 97 行を表示')!.click());
    expect(rows()).toHaveLength(2000); // the limit still holds…
    expect(button('さらに2,000行を表示（2,000 / 2,097行）')).toBeTruthy(); // …and the rest is available
    await act(async () => button('さらに2,000行を表示')!.click());
    expect(rows()).toHaveLength(2097);
    expect(button('さらに')).toBeUndefined();
    expect(button('変更のない')).toBeUndefined();
    const last = rows().at(-1)!.querySelectorAll('td');
    expect([last[0]!.textContent, last[1]!.textContent, last[3]!.textContent]).toEqual(['100', '2097', 'old 100']);
  }, 30_000);

  it.each([1996, 1997, 1998, 1999, 2000])('boundary: %i added lines in front of a 97-line gap — the gap is always reachable and every line is eventually shown once', async (added) => {
    const render = mountDiff(async () => frontInsert(added));
    render();
    await flush(10);
    expect(rows().length).toBe(Math.min(2000, added + 3));
    if (added + 3 > 2000) {
      expect(button('変更のない 97 行を表示')).toBeUndefined(); // not reachable until the rows before it are drawn
      await act(async () => button('さらに2,000行を表示')!.click());
    }
    expect(button('変更のない 97 行を表示')).toBeTruthy();
    await act(async () => button('変更のない 97 行を表示')!.click());
    while (button('さらに2,000行を表示')) await act(async () => button('さらに2,000行を表示')!.click());
    expect(rows()).toHaveLength(added + 100);
    const keys = rows().map((r) => `${r.querySelectorAll('td')[0]!.textContent}|${r.querySelectorAll('td')[1]!.textContent}`);
    expect(new Set(keys).size).toBe(keys.length); // no row twice
  }, 40_000);

  it('a leading gap, several gaps, and expanding them one after another', async () => {
    const old = Array.from({ length: 300 }, (_, i) => `l${i + 1}`);
    const fresh = [...old];
    fresh[49] = 'CHANGED A';
    fresh[149] = 'CHANGED B';
    fresh[249] = 'CHANGED C';
    const render = mountDiff(async () => ok(old.join('\n') + '\n', fresh.join('\n') + '\n'));
    render();
    await flush(10);
    const gaps = () => [...host!.querySelectorAll('tr.df-gap button')].map((b) => b.textContent);
    expect(gaps()).toEqual(['変更のない 46 行を表示', '変更のない 93 行を表示', '変更のない 93 行を表示', '変更のない 47 行を表示']); // leading, two middle, trailing
    await act(async () => (host!.querySelectorAll('tr.df-gap button')[3] as HTMLButtonElement).click()); // trailing first
    await act(async () => (host!.querySelectorAll('tr.df-gap button')[0] as HTMLButtonElement).click()); // then the leading one
    expect(gaps()).toEqual(['変更のない 93 行を表示', '変更のない 93 行を表示']);
    expect(rows().at(0)!.querySelectorAll('td')[0]!.textContent).toBe('1'); // the leading gap opened above the first change
    expect(rows().at(-1)!.querySelectorAll('td')[3]!.textContent).toBe('l300'); // the trailing gap opened below the last
    const numbers = rows().map((r) => Number(r.querySelectorAll('td')[1]!.textContent || r.querySelectorAll('td')[0]!.textContent));
    expect(numbers.every((n, i) => i === 0 || n >= numbers[i - 1]!)).toBe(true); // still in order
  }, 30_000);

  it('a gap right after exactly 2,000 rows of mixed additions and deletions', async () => {
    const old = [...Array.from({ length: 1000 }, (_, i) => `gone ${i}`), ...Array.from({ length: 50 }, (_, i) => `keep ${i}`)];
    const fresh = [...Array.from({ length: 997 }, (_, i) => `born ${i}`), ...Array.from({ length: 50 }, (_, i) => `keep ${i}`)];
    const render = mountDiff(async () => ok(old.join('\n') + '\n', fresh.join('\n') + '\n'));
    render();
    await flush(10);
    expect(rows()).toHaveLength(2000); // 1000 del + 997 add + 3 context
    expect(button('変更のない 47 行を表示')).toBeTruthy();
    expect(text()).toContain('+997 行追加');
    expect(text()).toContain('−1,000 行削除');
  }, 30_000);
});
