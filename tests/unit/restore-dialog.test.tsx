// @vitest-environment jsdom
/**
 * The restore dialog (renderer side), mocked window.andw. A preview writes nothing; the confirmed button is the only way to write;
 * it cannot fire twice; answers for another folder / document / version are dropped (but a write that happened is always reported to the caller);
 * failures are explained. Runs with StrictMode on and off.
 */
import { StrictMode, act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { RestoreDialog } from '../../src/renderer/components/RestoreDialog';
import type { DiffTarget } from '../../src/renderer/components/DiffDialog';
import type { RestoreApplyRequest, RestoreApplyResult, RestorePlan, RestorePrepareRequest, RestorePrepareResult } from '../../src/shared/restore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
  Element.prototype.animate = (() => ({ finished: Promise.resolve(), cancel() {}, onfinish: null })) as never;
});

const SHA = 'a'.repeat(40);
const H1 = '1'.repeat(64);
const H2 = '2'.repeat(64);
const plan = (over: Partial<RestorePlan> = {}): RestorePlan => ({
  planId: 'plan1',
  path: 'docs/a.md',
  source: { kind: 'git', sha: SHA },
  from: { path: 'docs/a.md', text: '# 旧版\n本文\n', size: 20, hash: H1 },
  to: { path: 'docs/a.md', text: '# 現在\n', size: 10, hash: H2 },
  identical: false,
  backup: { location: 'C:\\data\\restore-backups\\k\\d', keepPerDoc: 20, maxBytes: 100 * 1024 * 1024 },
  ...over,
});
const OK: RestoreApplyResult = { ok: true, path: 'docs/a.md', hash: H1, size: 20, backup: { file: 'C:\\data\\restore-backups\\k\\d\\x.bak', hash: H2, size: 10 } };
const target = (sha = SHA): DiffTarget => ({ ref: { kind: 'git', sha }, title: `${sha.slice(0, 7)} 一つ前の版` });

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  delete (window as unknown as { andw?: unknown }).andw;
});
const flush = async (n = 4) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const text = () => host!.textContent ?? '';
const button = (label: string) => [...host!.querySelectorAll('button')].find((b) => b.textContent?.includes(label)) as HTMLButtonElement | undefined;

function setup(strict: boolean, prepare: (r: RestorePrepareRequest) => Promise<RestorePrepareResult>, apply: (r: RestoreApplyRequest) => Promise<RestoreApplyResult>) {
  const log = { prepare: [] as RestorePrepareRequest[], apply: [] as RestoreApplyRequest[], restored: [] as string[] };
  (window as unknown as { andw: unknown }).andw = {
    restorePrepare: (r: RestorePrepareRequest) => { log.prepare.push(r); return prepare(r); },
    restoreApply: (r: RestoreApplyRequest) => { log.apply.push(r); return apply(r); },
  };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const render = (props: { open?: boolean; rootId?: string | null; docPath?: string | null; base?: string | null; source?: DiffTarget | null }) => {
    const el = createElement(RestoreDialog, { open: true, rootId: 'r1', docPath: 'docs/a.md', base: 'b'.repeat(40), source: target(), ...props, onClose() {}, onRestored: (p: string) => void log.restored.push(p) });
    act(() => root!.render(strict ? createElement(StrictMode, null, el) : el));
  };
  return { log, render };
}
const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => (resolve = r)); return { promise, resolve }; };
const tick = () => act(async () => (host!.querySelector('.rs-confirm input') as HTMLInputElement).click());

describe.each([[true], [false]])('RestoreDialog (StrictMode = %s)', (strict) => {
  it('asks only for a PREVIEW when it opens: the apply call is never made without the confirmed button', async () => {
    const s = setup(strict, async () => ({ ok: true, plan: plan() }), async () => OK);
    s.render({});
    await flush();
    expect(s.log.prepare.length).toBeGreaterThanOrEqual(1);
    expect(s.log.prepare[0]).toMatchObject({ rootId: 'r1', path: 'docs/a.md', source: { kind: 'git', sha: SHA }, base: 'b'.repeat(40) });
    expect(s.log.apply).toEqual([]);
    // what the user needs to decide is on screen
    expect(text()).toContain('docs/a.md');
    expect(text()).toContain('暗号化されません');
    expect(text()).toContain('C:\\data\\restore-backups\\k\\d');
    expect(text()).toContain('退避');
    expect(text()).toContain('現在 → 復元後');
    expect(button('この版で文書を置き換える')!.disabled).toBe(true); // not confirmed yet
    await act(async () => button('この版で文書を置き換える')!.click());
    expect(s.log.apply).toEqual([]);
  });

  it('local snapshots need no base; the request names the snapshot', async () => {
    const s = setup(strict, async () => ({ ok: true, plan: plan({ source: { kind: 'snapshot', id: 'f'.repeat(32) } }) }), async () => OK);
    s.render({ base: null, source: { ref: { kind: 'snapshot', id: 'f'.repeat(32) }, title: '2026/1/1 自動' } });
    await flush();
    expect(s.log.prepare[0]).toEqual({ rootId: 'r1', path: 'docs/a.md', source: { kind: 'snapshot', id: 'f'.repeat(32) } });
  });

  it('confirmed: ONE apply call with confirm:true and the hashes the user saw; the result (verified hash, backup place) is shown; the caller is told once', async () => {
    const s = setup(strict, async () => ({ ok: true, plan: plan() }), async () => OK);
    s.render({});
    await flush();
    await tick();
    await act(async () => button('この版で文書を置き換える')!.click());
    await flush();
    expect(s.log.apply).toEqual([{ rootId: 'r1', planId: 'plan1', confirm: true, expected: { sourceHash: H1, currentHash: H2 } }]);
    expect(text()).toContain('復元しました');
    expect(text()).toContain('一致することを確認しました');
    expect(text()).toContain('x.bak');
    expect(s.log.restored).toEqual(['docs/a.md']);
  });

  it('a double click (two clicks before the answer) sends one apply call', async () => {
    const d = deferred<RestoreApplyResult>();
    const s = setup(strict, async () => ({ ok: true, plan: plan() }), () => d.promise);
    s.render({});
    await flush();
    await tick();
    const b = button('この版で文書を置き換える')!;
    await act(async () => { b.click(); b.click(); b.click(); });
    expect(s.log.apply).toHaveLength(1);
    expect(text()).toContain('書き込み中');
    expect(button('閉じる')!.disabled).toBe(true); // cannot be closed while writing
    await act(async () => d.resolve(OK));
    await flush();
    expect(s.log.restored).toEqual(['docs/a.md']);
  });

  it('a late answer for ANOTHER document is not shown there, but the write that happened is still reported to the caller', async () => {
    const d = deferred<RestoreApplyResult>();
    const prepB = deferred<RestorePrepareResult>();
    const s = setup(strict, (r) => (r.path === 'docs/b.md' ? prepB.promise : Promise.resolve({ ok: true, plan: plan({ path: r.path }) })), () => d.promise);
    s.render({});
    await flush();
    await tick();
    await act(async () => button('この版で文書を置き換える')!.click());
    s.render({ docPath: 'docs/b.md' }); // the user moved on; b's preview is still on its way
    await act(async () => d.resolve(OK));
    await flush();
    expect(text()).not.toContain('復元しました'); // a's result is NOT drawn into b's dialog
    expect(text()).not.toContain('x.bak');
    expect(s.log.restored).toEqual(['docs/a.md']); // ...but the caller is told the file changed
    await act(async () => prepB.resolve({ ok: true, plan: plan({ planId: 'plan-b', path: 'docs/b.md' }) }));
    await flush();
    // and the other document starts from a clean, unconfirmed preview
    expect((host!.querySelector('.rs-confirm input') as HTMLInputElement).checked).toBe(false);
    expect(button('この版で文書を置き換える')!.disabled).toBe(true);
    expect(text()).toContain('docs/b.md');
  });

  it('a late PREVIEW of the previous version is dropped', async () => {
    const first = deferred<RestorePrepareResult>();
    let n = 0;
    const s = setup(strict, () => (++n === 1 || (strict && n === 2) ? first.promise : Promise.resolve({ ok: true, plan: plan({ planId: 'plan-new', source: { kind: 'git', sha: 'c'.repeat(40) } }) })), async () => OK);
    s.render({});
    s.render({ source: target('c'.repeat(40)) });
    await flush();
    await act(async () => first.resolve({ ok: true, plan: plan({ planId: 'plan-old' }) }));
    await flush();
    await tick();
    await act(async () => button('この版で文書を置き換える')!.click());
    await flush();
    expect(s.log.apply[0]?.planId).toBe('plan-new');
  });

  it('failures are explained in Japanese with what to do and where the backup is; no success is shown', async () => {
    const s = setup(strict, async () => ({ ok: true, plan: plan() }), async () => ({ ok: false, reason: 'write-failed', message: '文書を書き換えられませんでした。', backup: { file: 'C:\\b\\y.bak', hash: H2, size: 10 } }));
    s.render({});
    await flush();
    await tick();
    await act(async () => button('この版で文書を置き換える')!.click());
    await flush();
    expect(text()).toContain('文書を書き換えられませんでした。');
    expect(text()).toContain('他のアプリを閉じる');
    expect(text()).toContain('y.bak');
    expect(text()).not.toContain('復元しました');
    expect(s.log.restored).toEqual([]);
  });

  it('current-changed: tells the user nothing was written and what to do', async () => {
    const s = setup(strict, async () => ({ ok: true, plan: plan() }), async () => ({ ok: false, reason: 'current-changed', message: '現在の文書が、確認した時点から変更されていました。何も書き込んでいません。' }));
    s.render({});
    await flush();
    await tick();
    await act(async () => button('この版で文書を置き換える')!.click());
    await flush();
    expect(text()).toContain('何も書き込んでいません');
    expect(text()).toContain('もう一度');
    expect(s.log.restored).toEqual([]);
  });

  it('identical versions: no confirm button at all', async () => {
    const s = setup(strict, async () => ({ ok: true, plan: plan({ identical: true }) }), async () => OK);
    s.render({});
    await flush();
    expect(text()).toContain('完全に同じ内容');
    expect(button('この版で文書を置き換える')).toBeUndefined();
  });

  it('an unavailable version (e.g. not valid UTF-8) shows the reason and "nothing was written"; no confirm button', async () => {
    const s = setup(strict, async () => ({ ok: false, reason: 'not-text', message: 'この版はUTF-8のテキストではないため比較できません。', side: 'from' }), async () => OK);
    s.render({});
    await flush();
    expect(text()).toContain('UTF-8');
    expect(text()).toContain('何も書き込んでいません');
    expect(button('この版で文書を置き換える')).toBeUndefined();
  });

  it('closed or without a document: nothing is requested', async () => {
    const s = setup(strict, async () => ({ ok: true, plan: plan() }), async () => OK);
    s.render({ open: false });
    s.render({ rootId: null });
    s.render({ source: { ref: { kind: 'current' }, title: '現在' } });
    await flush();
    expect(s.log.prepare).toEqual([]);
  });
});

describe('RestoreDialog: the race that cannot be closed is disclosed (P2, not claimed as solved)', () => {
  it('warns accurately, asks to stop other programs, and the confirmation text carries the risk; no absolute promise remains', async () => {
    const s = setup(false, async () => ({ ok: true, plan: plan() }), async () => OK);
    s.render({});
    await flush();
    const warn = host!.querySelector('.rs-warn')!.textContent ?? '';
    expect(warn).toContain('止めてから');
    expect(warn).toContain('検出できず、失われる場合があります');
    expect(warn).toContain('退避されるのは確認した時点の版');
    expect(warn).not.toContain('上書きせずに中止します。</');
    expect(warn).not.toMatch(/変更された場合は、上書きせずに中止します。$/);
    const label = host!.querySelector('.rs-confirm')!.textContent ?? '';
    expect(label).toContain('他のエディタ・AI・同期アプリを止めた');
    expect(label).toContain('失われ得ること');
    // still required before anything can be written
    expect(button('この版で文書を置き換える')!.disabled).toBe(true);
    expect(s.log.apply).toEqual([]);
    await tick();
    expect(button('この版で文書を置き換える')!.disabled).toBe(false);
  });
});
