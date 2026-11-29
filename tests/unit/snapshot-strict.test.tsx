// @vitest-environment jsdom
/**
 * The enable / manage forms under React StrictMode (effects run setup → cleanup → setup on mount), unmounting, and folder switches.
 * The "alive" guard must (a) not stay false after StrictMode's extra cleanup, (b) stop old answers from touching an unmounted form,
 * (c) stop an answer for folder A from showing up in the form of folder B.
 */
import { StrictMode, act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { EnableForm, ManageForm } from '../../src/renderer/components/SnapshotControls';
import type { SnapshotStatus } from '../../src/shared/snapshots';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STATUS = (over: Partial<SnapshotStatus> = {}): SnapshotStatus => ({
  enabled: true,
  limits: { maxVersionsPerDoc: 20, maxBytes: 100 * 1024 * 1024, maxVersionBytes: 2 * 1024 * 1024 },
  usage: { docs: 1, events: 3, blobs: 3, bytes: 600 },
  location: 'C:\\data\\history',
  recovered: false,
  ...over,
});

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
const mount = (el: () => ReturnType<typeof createElement>, strict: boolean) => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const render = (e: ReturnType<typeof createElement>) => act(() => root!.render(strict ? createElement(StrictMode, null, e) : e));
  render(el());
  return render;
};
/** An API whose answers the test releases by hand. */
function held() {
  const pending: Array<{ name: string; args: unknown[]; resolve: (v: unknown) => void }> = [];
  const call = (name: string) => (...args: unknown[]) => new Promise((resolve) => { pending.push({ name, args, resolve }); });
  (window as unknown as { andw: unknown }).andw = { snapshotConfigure: call('configure'), snapshotClear: call('clear'), info: { version: 'test' } };
  return pending;
}
const tick = (box: string) => act(async () => (host!.querySelector(box) as HTMLInputElement).click());

describe.each([[true], [false]])('StrictMode = %s', (strict) => {
  it('enabling finishes: busy is released, onChanged is called with the first-version message', async () => {
    const pending = held();
    const changed: Array<string | undefined> = [];
    mount(() => createElement(EnableForm, { rootId: 'r1', docPath: 'docs/a.md', status: STATUS({ enabled: false }), onChanged: (m) => void changed.push(m) }), strict);
    await tick('.snap-check input');
    await act(async () => button('ローカル履歴を有効にする')!.click());
    expect(button('ローカル履歴を有効にする')!.disabled).toBe(true); // busy
    await act(async () => pending[0]!.resolve({ ok: true, status: STATUS(), initial: { ok: false, reason: 'too-large', message: '大きすぎます。' } }));
    await flush();
    expect(changed).toHaveLength(1);
    expect(changed[0]).toContain('最初の版は保存できませんでした');
    expect(button('ローカル履歴を有効にする')!.disabled).toBe(false); // busy released
  });

  it('enabling refused: the reason is shown and the button works again', async () => {
    const pending = held();
    mount(() => createElement(EnableForm, { rootId: 'r1', docPath: null, status: STATUS({ enabled: false }), onChanged() {} }), strict);
    await tick('.snap-check input');
    await act(async () => button('ローカル履歴を有効にする')!.click());
    await act(async () => pending[0]!.resolve({ ok: false, reason: 'unsafe-store', message: '想定外のものがあります。' }));
    await flush();
    expect(text()).toContain('想定外のものがあります。');
    expect(button('ローカル履歴を有効にする')!.disabled).toBe(false);
  });

  it('delete: the success message appears, the confirmation closes, busy is released, onChanged runs', async () => {
    const pending = held();
    let changed = 0;
    mount(() => createElement(ManageForm, { rootId: 'r1', status: STATUS(), onChanged: () => void changed++ }), strict);
    await act(async () => button('履歴を全て削除')!.click());
    await tick('.snap-check input');
    await act(async () => button('削除する')!.click());
    await act(async () => pending[0]!.resolve({ ok: true, deleted: { events: 3, bytes: 600 }, status: STATUS() }));
    await flush();
    expect(text()).toContain('履歴 3 版');
    expect(text()).toContain('を削除しました');
    expect(host!.querySelector('.snap-confirm')).toBeNull();
    expect(changed).toBe(1);
  });

  it('a failed delete shows the reason and can be tried again', async () => {
    const pending = held();
    mount(() => createElement(ManageForm, { rootId: 'r1', status: STATUS(), onChanged() {} }), strict);
    await act(async () => button('履歴を全て削除')!.click());
    await tick('.snap-check input');
    await act(async () => button('削除する')!.click());
    await act(async () => pending[0]!.resolve({ ok: false, reason: 'status-changed', message: '内容が変わりました。' }));
    await flush();
    expect(text()).toContain('内容が変わりました。');
    expect(button('削除する')!.disabled).toBe(false);
  });

  it('after a real unmount, a late answer does nothing (no onChanged, no update)', async () => {
    const pending = held();
    let changed = 0;
    mount(() => createElement(ManageForm, { rootId: 'r1', status: STATUS(), onChanged: () => void changed++ }), strict);
    await act(async () => button('履歴を全て削除')!.click());
    await tick('.snap-check input');
    await act(async () => button('削除する')!.click());
    act(() => root!.unmount());
    root = null;
    await act(async () => pending[0]!.resolve({ ok: true, deleted: { events: 3, bytes: 600 }, status: STATUS() }));
    await flush();
    expect(changed).toBe(0);
  });

  it('folder switch: an answer for folder A never reaches the form of folder B (neither message, nor onChanged, nor busy)', async () => {
    const pending = held();
    let changed = 0;
    const render = mount(() => createElement(ManageForm, { rootId: 'A', status: STATUS(), onChanged: () => void changed++ }), strict);
    await act(async () => button('履歴を全て削除')!.click());
    await tick('.snap-check input');
    await act(async () => button('削除する')!.click());
    render(createElement(ManageForm, { rootId: 'B', status: STATUS({ usage: { docs: 1, events: 9, blobs: 1, bytes: 9 } }), onChanged: () => void changed++ }));
    await act(async () => pending[0]!.resolve({ ok: true, deleted: { events: 3, bytes: 600 }, status: STATUS() }));
    await flush();
    expect(text()).not.toContain('を削除しました');
    expect(changed).toBe(0);
    expect(host!.querySelector('.snap-confirm')).toBeNull(); // B starts clean: no pending confirmation inherited from A
    expect(text()).toContain('9 版');
    expect([...host!.querySelectorAll('button')].every((b) => !b.disabled)).toBe(true);
  });

  it('folder switch (enable form): A\'s answer is dropped and B\'s form is usable', async () => {
    const pending = held();
    let changed = 0;
    const render = mount(() => createElement(EnableForm, { rootId: 'A', docPath: 'docs/a.md', status: STATUS({ enabled: false }), onChanged: () => void changed++ }), strict);
    await tick('.snap-check input');
    await act(async () => button('ローカル履歴を有効にする')!.click());
    render(createElement(EnableForm, { rootId: 'B', docPath: 'docs/a.md', status: STATUS({ enabled: false }), onChanged: () => void changed++ }));
    await act(async () => pending[0]!.resolve({ ok: false, reason: 'unsafe-store', message: 'Aの失敗' }));
    await flush();
    expect(changed).toBe(0);
    expect(text()).not.toContain('Aの失敗');
    expect((host!.querySelector('.snap-check input') as HTMLInputElement).checked).toBe(false); // B asks for its own confirmation
  });
});
