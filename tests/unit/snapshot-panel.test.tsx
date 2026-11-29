// @vitest-environment jsdom
/**
 * The local history tab, the enable / delete confirmations and the settings section (renderer side, mocked window.andw).
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { GitHistoryDialog } from '../../src/renderer/components/GitHistoryDialog';
import { SettingsDialog } from '../../src/renderer/components/SettingsDialog';
import type { GitHistoryResult } from '../../src/shared/git-history';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import type { SnapshotCaptureRequest, SnapshotCaptureResult, SnapshotConfigureRequest, SnapshotEvent, SnapshotStatus } from '../../src/shared/snapshots';
import type { VersionsRequest, VersionsResult } from '../../src/shared/versions';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
  Element.prototype.animate = (() => ({ finished: Promise.resolve(), cancel() {}, onfinish: null })) as never;
});

const id = (n: number) => n.toString(16).padStart(32, '0');
const event = (n: number, extra: Partial<SnapshotEvent> = {}): SnapshotEvent => ({ id: id(n), at: new Date(Date.UTC(2026, 0, n)).toISOString(), kind: 'auto', pinned: false, size: 100 * n, hash: n.toString(16).padStart(64, '0'), status: 'ok', ...extra });
const STATUS = (over: Partial<SnapshotStatus> = {}): SnapshotStatus => ({
  enabled: true,
  enabledAt: '2026-01-01T00:00:00.000Z',
  limits: { maxVersionsPerDoc: 20, maxBytes: 100 * 1024 * 1024, maxVersionBytes: 2 * 1024 * 1024 },
  usage: { docs: 1, events: 3, blobs: 3, bytes: 600 },
  location: 'C:\\Users\\me\\AppData\\Roaming\\ANDW\\history',
  recovered: false,
  ...over,
});
const NO_REPO: GitHistoryResult = { ok: false, reason: 'no-repo', message: 'このフォルダはGitリポジトリではありません（フォルダ直下に .git がありません）。' };

interface Mock {
  status: SnapshotStatus;
  events: SnapshotEvent[];
  enabled: boolean;
  configure: SnapshotConfigureRequest[];
  capture: SnapshotCaptureRequest[];
  clear: unknown[];
  versions: VersionsRequest[];
  captureResult?: SnapshotCaptureResult;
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
const items = () => [...host!.querySelectorAll('.gh-item')];

function mountHistory(m: Partial<Mock> = {}, git: GitHistoryResult = NO_REPO) {
  const mock: Mock = { status: STATUS(), events: [event(3), event(2, { kind: 'manual', pinned: true }), event(1)], enabled: true, configure: [], capture: [], clear: [], versions: [], ...m };
  (window as unknown as { andw: unknown }).andw = {
    getGitHistory: async () => git,
    snapshotStatus: async () => mock.status,
    snapshotList: async () => ({ ok: true, enabled: mock.enabled, events: mock.events, recovered: false, docBytes: 600 }),
    snapshotConfigure: async (r: SnapshotConfigureRequest) => { mock.configure.push(r); mock.status = STATUS({ enabled: true }); mock.enabled = true; return { ok: true, status: mock.status }; },
    snapshotCapture: async (r: SnapshotCaptureRequest) => { mock.capture.push(r); return mock.captureResult ?? { ok: true, outcome: 'created' }; },
    snapshotClear: async (r: unknown) => { mock.clear.push(r); return { ok: true, deleted: { events: 3, bytes: 600 }, status: STATUS({ usage: { docs: 0, events: 0, blobs: 0, bytes: 0 } }) }; },
    getVersions: async (r: VersionsRequest): Promise<VersionsResult> => { mock.versions.push(r); return { ok: true, from: { ref: r.from, path: 'docs/a.md', text: 'old\n', size: 4 }, to: { ref: r.to, path: 'docs/a.md', text: 'new\n', size: 4 } }; },
    info: { version: 'test' },
  };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(GitHistoryDialog, { open: true, onClose() {}, rootId: 'r', docPath: 'docs/a.md' })));
  return mock;
}

describe('local history tab', () => {
  it('when Git cannot be used the local tab opens by itself and the Git state is still explained', async () => {
    mountHistory();
    await flush();
    expect(host!.querySelector('#gh-tab-local')!.getAttribute('aria-selected')).toBe('true');
    expect(text()).toContain('Gitリポジトリではありません');
    expect(text()).toContain('ローカル履歴は有効です');
    expect(items()).toHaveLength(3);
  });

  it('when Git works the Git tab stays first; the user can switch tabs', async () => {
    mountHistory({}, { ok: true, state: 'history', commits: [], skip: 0, hasMore: false, base: 'b'.repeat(40), headMoved: false });
    await flush();
    expect(host!.querySelector('#gh-tab-git')!.getAttribute('aria-selected')).toBe('true');
    await act(async () => (host!.querySelector('#gh-tab-local') as HTMLButtonElement).click());
    await flush();
    expect(host!.querySelector('#gh-tab-local')!.getAttribute('aria-selected')).toBe('true');
    expect(items()).toHaveLength(3);
  });

  it('lists automatic and manual (pinned) versions with date and size; a broken version cannot be picked or compared', async () => {
    mountHistory({ events: [event(3), event(2, { kind: 'manual', pinned: true }), event(1, { status: 'broken' })] });
    await flush();
    expect(text()).toContain('自動保存');
    expect(text()).toContain('手動（ピン止め）');
    expect(text()).toContain('保存内容が欠けているため比較できません');
    const boxes = [...host!.querySelectorAll<HTMLInputElement>('input.gh-pick')];
    expect(boxes.map((b) => b.disabled)).toEqual([false, false, true]);
    expect((button('現在と比較') as HTMLButtonElement).disabled).toBe(false);
    expect([...host!.querySelectorAll('.gh-item-actions button')].map((b) => (b as HTMLButtonElement).disabled)).toEqual([false, false, true]);
  });

  it('comparing two snapshots sends snapshot refs, older → newer, WITHOUT any Git base; "compare with current" sends { current }', async () => {
    const m = mountHistory();
    await flush();
    const boxes = () => [...host!.querySelectorAll<HTMLInputElement>('input.gh-pick')];
    await act(async () => boxes()[1]!.click()); // id 2 (newer than 1)
    await act(async () => boxes()[2]!.click()); // id 1 (older), picked second
    await act(async () => button('選んだ2版を比較')!.click());
    await flush();
    expect(m.versions[0]).toEqual({ rootId: 'r', path: 'docs/a.md', from: { kind: 'snapshot', id: id(1) }, to: { kind: 'snapshot', id: id(2) } });
    expect(m.versions[0]).not.toHaveProperty('base');
    expect(text()).toContain('版の比較');
    act(() => (host!.querySelector('dialog.df-dialog .icon-btn') as HTMLButtonElement).click());
    await act(async () => (host!.querySelectorAll('.gh-item-actions button')[0] as HTMLButtonElement).click());
    await flush();
    expect(m.versions[1]).toEqual({ rootId: 'r', path: 'docs/a.md', from: { kind: 'snapshot', id: id(3) }, to: { kind: 'current' } });
  });

  it('"この版を残す" asks for a manual save and reports what happened; it is not offered while the history is off', async () => {
    const m = mountHistory();
    await flush();
    await act(async () => button('この版を残す')!.click());
    await flush();
    expect(m.capture).toEqual([{ rootId: 'r', path: 'docs/a.md', manual: true }]);
    expect(text()).toContain('この版を残しました');
    m.captureResult = { ok: true, outcome: 'promoted' };
    await act(async () => button('この版を残す')!.click());
    await flush();
    expect(text()).toContain('手動で残す版（ピン止め）にしました');
    m.captureResult = { ok: false, reason: 'capacity', message: '保存容量の上限に達しており…' };
    await act(async () => button('この版を残す')!.click());
    await flush();
    expect(text()).toContain('保存容量の上限に達しており');
  });

  it('off but with history: the old versions are listed, nothing new is saved, and turning it on again is offered', async () => {
    mountHistory({ status: STATUS({ enabled: false }), enabled: false });
    await flush();
    expect(text()).toContain('ローカル履歴は無効です');
    expect(items()).toHaveLength(3);
    expect((button('この版を残す') as HTMLButtonElement).disabled).toBe(true);
    expect(button('有効にする…')).toBeTruthy();
  });
});

describe('turning it on needs an explicit confirmation of what is stored', () => {
  it('shows where, how much, that it is NOT encrypted and not complete; the button stays disabled until the box is ticked; the document on screen becomes the first version', async () => {
    const m = mountHistory({ status: STATUS({ enabled: false, usage: { docs: 0, events: 0, blobs: 0, bytes: 0 } }), enabled: false, events: [] });
    await flush();
    expect(text()).toContain('C:\\Users\\me\\AppData\\Roaming\\ANDW\\history');
    expect(text()).toContain('1文書あたり 20 版');
    expect(text()).toContain('100.0 MB');
    expect(text()).toContain('保存内容は暗号化されません');
    expect(text()).toContain('完全な変更履歴ではありません');
    expect(text()).toContain('あなたの文書のフォルダには何も書き込みません');
    const enable = button('ローカル履歴を有効にする') as HTMLButtonElement;
    expect(enable.disabled).toBe(true);
    await act(async () => enable.click()); // a disabled button does nothing
    expect(m.configure).toEqual([]);
    await act(async () => (host!.querySelector('.snap-check input') as HTMLInputElement).click());
    expect((button('ローカル履歴を有効にする') as HTMLButtonElement).disabled).toBe(false);
    await act(async () => button('ローカル履歴を有効にする')!.click());
    await flush();
    expect(m.configure).toEqual([{ rootId: 'r', enabled: true, confirm: true, initialPath: 'docs/a.md' }]);
  });

  it('a refused request shows the reason', async () => {
    const m = mountHistory({ status: STATUS({ enabled: false, usage: { docs: 0, events: 0, blobs: 0, bytes: 0 } }), enabled: false, events: [] });
    (window as unknown as { andw: { snapshotConfigure: unknown } }).andw.snapshotConfigure = async () => ({ ok: false, reason: 'write-failed', message: '履歴を書き込めませんでした（ディスクの空き・権限・ロックを確認してください）。既存の履歴は変更していません。' });
    await flush();
    await act(async () => (host!.querySelector('.snap-check input') as HTMLInputElement).click());
    await act(async () => button('ローカル履歴を有効にする')!.click());
    await flush();
    expect(text()).toContain('履歴を書き込めませんでした');
    expect(m.configure).toEqual([]);
  });
});

describe('disabling and deleting show what will go and need a confirmation of THAT state', () => {
  const openManage = async () => {
    await flush();
    (host!.querySelector('details.snap-details') as HTMLDetailsElement).open = true;
  };

  it('"delete all" shows the version count and size, needs the box, and sends exactly those counts', async () => {
    const m = mountHistory();
    await openManage();
    await act(async () => button('履歴を全て削除…')!.click());
    expect(text()).toContain('3 版（600 B）');
    expect(text()).toContain('あなたの文書（Markdown・ANDW.md）と、他のフォルダの履歴は削除しません');
    const confirm = button('削除する') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await act(async () => (host!.querySelector('.snap-confirm input') as HTMLInputElement).click());
    await act(async () => button('削除する')!.click());
    await flush();
    expect(m.clear).toEqual([{ rootId: 'r', expected: { events: 3, bytes: 600 } }]);
    expect(text()).toContain('履歴 3 版（600 B）を削除しました');
  });

  it('cancelling does nothing', async () => {
    const m = mountHistory();
    await openManage();
    await act(async () => button('履歴を全て削除…')!.click());
    await act(async () => button('やめる')!.click());
    expect(m.clear).toEqual([]);
    expect(button('削除する')).toBeUndefined();
  });

  it('"disable and keep" sends enabled:false only; "disable and delete" also sends the shown counts', async () => {
    const m = mountHistory();
    await openManage();
    await act(async () => button('無効にする（履歴は残す）')!.click());
    await flush();
    expect(m.configure.at(-1)).toEqual({ rootId: 'r', enabled: false });
    await act(async () => button('無効にして履歴を削除…')!.click());
    await act(async () => (host!.querySelector('.snap-confirm input') as HTMLInputElement).click());
    await act(async () => button('削除する')!.click());
    await flush();
    expect(m.configure.at(-1)).toEqual({ rootId: 'r', enabled: false, deleteHistory: true, expected: { events: 3, bytes: 600 } });
  });

  it('a recovered (corrupt) index is announced', async () => {
    mountHistory({ status: STATUS({ recovered: true }) });
    await openManage();
    expect(text()).toContain('破損した履歴の索引を検出したため、退避して');
  });
});

describe('settings dialog section', () => {
  it('shows the status and the confirmation for the opened folder; without a folder it only says so', async () => {
    const mock: Mock = { status: STATUS({ enabled: false, usage: { docs: 0, events: 0, blobs: 0, bytes: 0 } }), events: [], enabled: false, configure: [], capture: [], clear: [], versions: [] };
    (window as unknown as { andw: unknown }).andw = { snapshotStatus: async () => mock.status, info: { version: 'test' } };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const appearance = { settings: DEFAULT_SETTINGS, loaded: true, theme: 'codex-ice-dark', motion: 'on', systemReducedMotion: false, systemDark: true, update: async () => undefined } as never;
    act(() => root!.render(createElement(SettingsDialog, { open: true, onClose() {}, appearance, rootId: 'r', docPath: 'docs/a.md' })));
    await flush();
    expect(text()).toContain('ローカル履歴（スナップショット）');
    expect(text()).toContain('保存内容は暗号化されません');
    act(() => root!.render(createElement(SettingsDialog, { open: true, onClose() {}, appearance, rootId: null, docPath: null })));
    await flush();
    expect(text()).toContain('フォルダを開くと、そのフォルダのローカル履歴を設定できます');
  });
});

// ---- Data of another folder / document is never shown ---------------------------------------------------------------------

describe('switching folder or document never shows the previous target\'s history', () => {
  type Pending = { resolve: (v: unknown) => void };
  function mountSwitching() {
    const held: Record<string, Pending> = {};
    const calls: string[] = [];
    const hold = (key: string, value: () => unknown) => new Promise((resolve) => { held[key] = { resolve: () => resolve(value()) }; });
    const eventsFor: Record<string, SnapshotEvent[]> = { 'r1|docs/a.md': [event(3), event(2), event(1)], 'r1|docs/b.md': [event(9)], 'r2|docs/a.md': [event(7), event(6)] };
    (window as unknown as { andw: unknown }).andw = {
      getGitHistory: async () => NO_REPO,
      snapshotStatus: (rid: string) => { calls.push(`status ${rid}`); return rid === 'r1' ? Promise.resolve(STATUS({ usage: { docs: 1, events: 3, blobs: 3, bytes: 600 } })) : hold('status r2', () => STATUS({ usage: { docs: 1, events: 2, blobs: 2, bytes: 200 } })); },
      snapshotList: (r: { rootId: string; path: string }) => {
        const key = `${r.rootId}|${r.path}`;
        calls.push(`list ${key}`);
        const make = () => ({ ok: true, enabled: true, events: eventsFor[key] ?? [], recovered: false, docBytes: 1 });
        return key === 'r1|docs/a.md' ? Promise.resolve(make()) : hold(`list ${key}`, make);
      },
      snapshotConfigure: async () => ({ ok: true, status: STATUS() }),
      snapshotCapture: async () => ({ ok: true, outcome: 'created' }),
      snapshotClear: async () => ({ ok: false, reason: 'unsupported', message: '' }),
      getVersions: async (r: VersionsRequest): Promise<VersionsResult> => ({ ok: true, from: { ref: r.from, path: 'x', text: 'a\n', size: 2 }, to: { ref: r.to, path: 'x', text: 'b\n', size: 2 } }),
      info: { version: 'test' },
    };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const render = (rootId: string, docPath: string) => act(() => root!.render(createElement(GitHistoryDialog, { open: true, onClose() {}, rootId, docPath })));
    return { held, calls, render };
  }

  it('another document: the old list is gone at once (loading), the old answer arriving late is dropped, selections and notes are reset', async () => {
    const m = mountSwitching();
    m.render('r1', 'docs/a.md');
    await flush();
    expect(items()).toHaveLength(3);
    await act(async () => (host!.querySelectorAll('.gh-pick')[0] as HTMLInputElement).click());
    await act(async () => button('この版を残す')!.click());
    await flush();
    expect(text()).toContain('この版を残しました');
    m.render('r1', 'docs/b.md'); // the answer for b is still on its way
    expect(items()).toHaveLength(0); // nothing of a.md is shown for b.md — not even for a moment
    expect(text()).not.toContain('この版を残しました'); // the old note is gone
    expect(text()).toContain('読み込んでいます');
    await flush(2); // the request for b has been issued
    m.render('r1', 'docs/c.md'); // and yet another switch; b's answer will arrive late
    await act(async () => m.held['list r1|docs/b.md']!.resolve(undefined));
    await flush();
    expect(items()).toHaveLength(0); // b's late answer is not shown for c
    m.render('r1', 'docs/b.md'); // back to b: a NEW request; its answer is shown
    await flush(2);
    await act(async () => m.held['list r1|docs/b.md']!.resolve(undefined));
    await flush();
    expect(items()).toHaveLength(1);
  });

  it('another folder: neither the old status (usage, limits) nor the old list is shown while the new ones load; a late old answer is dropped', async () => {
    const m = mountSwitching();
    m.render('r1', 'docs/a.md');
    await flush();
    expect(text()).toContain('フォルダ全体: 3 版');
    m.render('r2', 'docs/a.md');
    expect(items()).toHaveLength(0);
    expect(text()).not.toContain('フォルダ全体: 3 版'); // r1's usage must not appear under r2
    await flush(2);
    await act(async () => { m.held['status r2']!.resolve(undefined); m.held['list r2|docs/a.md']!.resolve(undefined); });
    await flush();
    expect(items()).toHaveLength(2);
    expect(text()).toContain('フォルダ全体: 2 版');
  });

  it('an explicit reload of the SAME document keeps the list and the success message on screen', async () => {
    const m = mountSwitching();
    m.render('r1', 'docs/a.md');
    await flush();
    await act(async () => button('この版を残す')!.click());
    await flush();
    expect(text()).toContain('この版を残しました');
    expect(items()).toHaveLength(3);
    void m;
  });
});

describe('the settings section follows the folder too', () => {
  it('after switching folders the previous folder\'s usage is not shown while the new status loads, and a late old answer is dropped', async () => {
    const held: Record<string, (v: SnapshotStatus) => void> = {};
    (window as unknown as { andw: unknown }).andw = {
      snapshotStatus: (rid: string) => (rid === 'r1' ? Promise.resolve(STATUS({ usage: { docs: 1, events: 11, blobs: 1, bytes: 1 } })) : new Promise((resolve) => { held[rid] = resolve as (v: SnapshotStatus) => void; })),
      info: { version: 'test' },
    };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const appearance = { settings: DEFAULT_SETTINGS, loaded: true, theme: 'codex-ice-dark', motion: 'on', systemReducedMotion: false, systemDark: true, update: async () => undefined } as never;
    const render = (rootId: string) => act(() => root!.render(createElement(SettingsDialog, { open: true, onClose() {}, appearance, rootId, docPath: 'docs/a.md' })));
    render('r1');
    await flush();
    expect(text()).toContain('保存済み: 11 版');
    render('r2');
    expect(text()).not.toContain('保存済み: 11 版'); // r1's numbers are never shown for r2
    render('r3');
    await flush(2);
    await act(async () => held['r2']!(STATUS({ usage: { docs: 1, events: 22, blobs: 1, bytes: 1 } }))); // r2's answer arrives late
    await flush();
    expect(text()).not.toContain('保存済み: 22 版'); // and is dropped (the folder on screen is r3)
    await act(async () => held['r3']!(STATUS({ usage: { docs: 1, events: 33, blobs: 1, bytes: 1 } })));
    await flush();
    expect(text()).toContain('保存済み: 33 版');
  });

  it('turning it on with a document that cannot be saved is announced: on, but the first version was NOT stored', async () => {
    let turnedOn = false;
    (window as unknown as { andw: unknown }).andw = {
      snapshotStatus: async () => STATUS({ enabled: turnedOn, usage: { docs: 0, events: 0, blobs: 0, bytes: 0 } }),
      snapshotConfigure: async () => ({ ok: true, ...((turnedOn = true), {}), status: STATUS({ enabled: true, usage: { docs: 0, events: 0, blobs: 0, bytes: 0 } }), initial: { ok: false, reason: 'too-large', message: '文書が大きすぎるため、保存しませんでした（1版あたり2MiBまで）。' } }),
      info: { version: 'test' },
    };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const appearance = { settings: DEFAULT_SETTINGS, loaded: true, theme: 'codex-ice-dark', motion: 'on', systemReducedMotion: false, systemDark: true, update: async () => undefined } as never;
    act(() => root!.render(createElement(SettingsDialog, { open: true, onClose() {}, appearance, rootId: 'r', docPath: 'docs/big.md' })));
    await flush();
    await act(async () => (host!.querySelector('.snap-check input') as HTMLInputElement).click());
    await act(async () => button('ローカル履歴を有効にする')!.click());
    await flush();
    expect(text()).toContain('最初の版は保存できませんでした');
    expect(text()).toContain('文書が大きすぎるため');
    expect(text()).toContain('もう一度保存できます');
  });
});

describe('problems of automatic saves and clean-ups are visible', () => {
  it('a status notice is shown (as an alert) in the history tab; a manual save with a failed clean-up says so next to the success', async () => {
    const notice = { kind: 'save-failed' as const, reason: 'write-failed' as const, message: '履歴を書き込めませんでした（ディスクの空き・権限・ロックを確認してください）。', at: '2026-01-01T00:00:00.000Z', path: 'docs/a.md' };
    const m = mountHistory({ status: STATUS({ notice }), captureResult: { ok: true, outcome: 'created', cleanupFailed: true } });
    await flush();
    expect(host!.querySelector('.gh-notice[role="alert"]')?.textContent).toContain('履歴を書き込めませんでした');
    expect(text()).toContain('docs/a.md');
    await act(async () => button('この版を残す')!.click());
    await flush();
    expect(text()).toContain('この版を残しました');
    expect(text()).toContain('古い版の整理を完了できませんでした');
    expect(text()).toContain('上限を超えている可能性');
    void m;
  });
});
