// @vitest-environment jsdom
/**
 * The history dialog (renderer side) with a mocked window.andw.
 * Stale answers are discarded, paging appends, every state is explained, and commit text is rendered as text only.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { GitHistoryDialog } from '../../src/renderer/components/GitHistoryDialog';
import type { GitCommitEntry, GitHistoryRequest, GitHistoryResult } from '../../src/shared/git-history';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  // jsdom has no <dialog> behaviour
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
  Element.prototype.animate = (() => ({ finished: Promise.resolve(), cancel() {}, onfinish: null })) as never;
});

const commit = (n: number, subject = `subject ${n}`): GitCommitEntry => ({ sha: n.toString(16).padStart(40, '0'), short: n.toString(16).padStart(7, '0'), date: '2026-01-02T03:04:05+09:00', author: `author ${n}`, subject });
const BASE = 'b'.repeat(40);
const page = (from: number, count: number, hasMore: boolean, headMoved = false, base = BASE): GitHistoryResult => ({ ok: true, state: 'history', commits: Array.from({ length: count }, (_, i) => commit(from + i)), skip: from, hasMore, base, headMoved });
function deferred<T>() {
  let resolve!: (v: T) => void;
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

function mount(getGitHistory: (r: GitHistoryRequest) => Promise<GitHistoryResult>) {
  (window as unknown as { andw: unknown }).andw = { getGitHistory };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const render = (props: { open: boolean; rootId: string | null; docPath: string | null }) => act(() => root!.render(createElement(GitHistoryDialog, { ...props, onClose() {} })));
  return render;
}
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
const text = () => host!.textContent ?? '';
const items = () => [...host!.querySelectorAll('.gh-item')];

describe('GitHistoryDialog', () => {
  it('does not ask for anything while closed or without a document', async () => {
    const calls: GitHistoryRequest[] = [];
    const render = mount(async (r) => { calls.push(r); return page(0, 1, false); });
    render({ open: false, rootId: 'r', docPath: 'a.md' });
    render({ open: true, rootId: null, docPath: 'a.md' });
    render({ open: true, rootId: 'r', docPath: null });
    await flush();
    expect(calls).toEqual([]);
  });

  it('shows the first page, then appends the next page on demand using the number already shown as skip', async () => {
    const calls: GitHistoryRequest[] = [];
    const render = mount(async (r) => { calls.push(r); return r.skip === 0 ? page(0, 50, true) : page(50, 20, false); });
    render({ open: true, rootId: 'r', docPath: 'docs/a.md' });
    await flush();
    expect(items()).toHaveLength(50);
    expect(text()).not.toContain('新しいコミットが追加されました');
    const more = [...host!.querySelectorAll('button')].find((b) => b.textContent?.includes('さらに50件'))!;
    await act(async () => more.click());
    await flush();
    expect(calls.map((c) => c.skip)).toEqual([0, 50]);
    expect(items()).toHaveLength(70);
    expect([...host!.querySelectorAll('button')].some((b) => b.textContent?.includes('さらに'))).toBe(false);
  });

  const button = (label: string) => [...host!.querySelectorAll('button')].find((b) => b.textContent?.includes(label));

  it('pins the list: the first page sends no base, every later page sends back the base the first page returned', async () => {
    const calls: GitHistoryRequest[] = [];
    const render = mount(async (r) => { calls.push(r); return page(r.skip, 50, r.skip < 100, false, 'c'.repeat(40)); });
    render({ open: true, rootId: 'r', docPath: 'docs/a.md' });
    await flush();
    await act(async () => button('さらに50件')!.click());
    await flush();
    await act(async () => button('さらに50件')!.click());
    await flush();
    expect(calls.map((c) => [c.skip, c.base])).toEqual([[0, undefined], [50, 'c'.repeat(40)], [100, 'c'.repeat(40)]]);
    expect(items()).toHaveLength(150);
  });

  it('tells the user when commits were added after the list was opened, keeps the list consistent, and refreshes from the new HEAD on request', async () => {
    const calls: GitHistoryRequest[] = [];
    const render = mount(async (r) => {
      calls.push(r);
      if (r.base === undefined) return calls.length === 1 ? page(0, 50, true, false, 'a'.repeat(40)) : page(0, 50, false, false, 'd'.repeat(40));
      return page(50, 11, false, true, r.base);
    });
    render({ open: true, rootId: 'r', docPath: 'docs/a.md' });
    await flush();
    expect(text()).not.toContain('新しいコミットが追加されました');
    await act(async () => button('さらに50件')!.click());
    await flush();
    expect(items()).toHaveLength(61);
    expect(text()).toContain('新しいコミットが追加されました');
    expect(new Set(items().map((i) => i.querySelector('.gh-sha')?.getAttribute('title'))).size).toBe(61); // no repeated rows
    await act(async () => button('最新の履歴に更新')!.click());
    await flush();
    expect(calls.at(-1)).toEqual({ rootId: 'r', path: 'docs/a.md', skip: 0 }); // a refresh starts over, without the old base
    expect(items()).toHaveLength(50);
    expect(text()).not.toContain('新しいコミットが追加されました');
  });

  it('a "more" answer that belongs to another base is never appended; a rewritten history offers a refresh', async () => {
    let n = 0;
    const render = mount(async () => (n++ === 0 ? page(0, 50, true, false, 'a'.repeat(40)) : page(50, 5, false, false, 'e'.repeat(40))));
    render({ open: true, rootId: 'r', docPath: 'a.md' });
    await flush();
    await act(async () => button('さらに50件')!.click());
    await flush();
    expect(items()).toHaveLength(50); // the mismatching page was dropped, not mixed in
    expect(text()).toContain('続きを取得できませんでした');

    let m = 0;
    const render2 = mount(async () => (m++ === 0 ? page(0, 50, true, false, 'a'.repeat(40)) : ({ ok: false, reason: 'history-changed', message: '履歴が書き換えられたため、続きを取得できません。最新の履歴に更新してください。' } as GitHistoryResult)));
    act(() => root!.unmount());
    root = createRoot(host!);
    render2({ open: true, rootId: 'r', docPath: 'a.md' });
    await flush();
    await act(async () => button('さらに50件')!.click());
    await flush();
    expect(items()).toHaveLength(50); // what was shown stays
    expect(text()).toContain('履歴が書き換えられたため');
    expect(button('最新の履歴に更新')).toBeTruthy();
    expect(button('さらに50件')).toBeUndefined(); // no endless retry against a base that is gone
  });

  it('discards an answer that arrives after the document changed (or the dialog closed)', async () => {
    const a = deferred<GitHistoryResult>();
    const b = deferred<GitHistoryResult>();
    const answers: Record<string, ReturnType<typeof deferred<GitHistoryResult>>> = { 'a.md': a, 'b.md': b };
    const render = mount((r) => answers[r.path]!.promise);
    render({ open: true, rootId: 'r', docPath: 'a.md' });
    render({ open: true, rootId: 'r', docPath: 'b.md' }); // switched before A answered
    b.resolve({ ok: true, state: 'history', commits: [commit(2, 'B only')], skip: 0, hasMore: false, base: BASE, headMoved: false });
    await flush();
    a.resolve({ ok: true, state: 'history', commits: [commit(1, 'A late')], skip: 0, hasMore: false, base: BASE, headMoved: false });
    await flush();
    expect(text()).toContain('B only');
    expect(text()).not.toContain('A late');

    const c = deferred<GitHistoryResult>();
    const render2 = mount(() => c.promise);
    act(() => root!.unmount());
    root = createRoot(host!);
    render2({ open: true, rootId: 'r', docPath: 'c.md' });
    render2({ open: false, rootId: 'r', docPath: 'c.md' }); // closed while loading
    c.resolve(page(0, 3, false));
    await flush();
    expect(items()).toHaveLength(0);
  });

  it.each([
    [{ ok: true, state: 'untracked' } as GitHistoryResult, 'Gitで追跡されていません'],
    [{ ok: true, state: 'new-uncommitted' } as GitHistoryResult, 'まだコミットされていません'],
    [{ ok: true, state: 'no-commits-yet' } as GitHistoryResult, 'まだコミットがありません'],
    [{ ok: false, reason: 'no-repo', message: 'このフォルダはGitリポジトリではありません' } as GitHistoryResult, 'Gitリポジトリではありません'],
    [{ ok: false, reason: 'git-missing', message: 'Git が見つかりません。' } as GitHistoryResult, 'Git が見つかりません'],
    [{ ok: false, reason: 'timeout', message: '履歴の取得に時間がかかりすぎたため中止しました。' } as GitHistoryResult, '時間がかかりすぎた'],
  ])('explains %j', async (result, expected) => {
    const render = mount(async () => result);
    render({ open: true, rootId: 'r', docPath: 'a.md' });
    await flush();
    expect(text()).toContain(expected);
    expect(items()).toHaveLength(0);
    if (!result.ok) expect(text()).toContain('閲覧・検索・ファイル監視・PDF／HTML出力には影響しません');
  });

  it('a rejected request becomes a normal explained state', async () => {
    const render = mount(() => Promise.reject(new Error('ipc down')));
    render({ open: true, rootId: 'r', docPath: 'a.md' });
    await flush();
    expect(text()).toContain('履歴を取得できませんでした');
  });

  it('a failing "more" request keeps what is shown and offers a retry', async () => {
    let n = 0;
    const render = mount(async () => (n++ === 0 ? page(0, 50, true) : ({ ok: false, reason: 'failed', message: 'x' } as GitHistoryResult)));
    render({ open: true, rootId: 'r', docPath: 'a.md' });
    await flush();
    const more = [...host!.querySelectorAll('button')].find((b) => b.textContent?.includes('さらに50件'))!;
    await act(async () => more.click());
    await flush();
    expect(items()).toHaveLength(50);
    expect(text()).toContain('続きを取得できませんでした');
  });

  it('commit text is data: markup, scripts and links in subjects / authors stay literal text', async () => {
    const evil = '<img src=x onerror="window.__pwned=1"> <script>window.__pwned=2</script> [x](javascript:alert(1)) **b**';
    const render = mount(async () => ({ ok: true, state: 'history', commits: [{ ...commit(1, evil), author: '<b>a</b>' }], skip: 0, hasMore: false, base: BASE, headMoved: false }));
    render({ open: true, rootId: 'r', docPath: 'a.md' });
    await flush();
    expect(host!.querySelector('img, script, a, b')).toBeNull();
    expect(text()).toContain(evil);
    expect(text()).toContain('<b>a</b>');
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it('an unparseable date is shown as unknown, never invented', async () => {
    const render = mount(async () => ({ ok: true, state: 'history', commits: [{ ...commit(1), date: '' }], skip: 0, hasMore: false, base: BASE, headMoved: false }));
    render({ open: true, rootId: 'r', docPath: 'a.md' });
    await flush();
    expect(text()).toContain('日時不明');
  });
});
