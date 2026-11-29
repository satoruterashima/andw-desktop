// @vitest-environment jsdom
/**
 * When the change of an existing ANDW.md fails AFTER the backup was made, the screen keeps and shows the REAL backup file
 * Main reported, says exactly what is known (changed / unknown / unchanged), and never claims a backup it does not have. The real SetupWizard is
 * driven with a mocked window.andw (no Electron, no files).
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SetupWizard } from '../../src/renderer/components/SetupWizard';
import type { RootSnapshot } from '../../src/shared/model';
import type { SetupAddCommitResult, SetupAddPreview } from '../../src/shared/ipc';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
  Element.prototype.animate = (() => ({ finished: Promise.resolve(), cancel() {}, onfinish: null })) as never;
});

const ANDW = 'C:\\Users\\長い名前のユーザー\\Documents\\とても長いフォルダ名\\さらに深い階層\\project\\ANDW.md';
const BACKUP_DIR = 'C:\\Users\\長い名前のユーザー\\AppData\\Roaming\\ANDW\\setup-backups\\93e19a139cd7b080\\eeb6815f8b725a712a6b5349c13b4d0848474ac7aaf476a99d269a21af5bece0';
const BACKUP_FILE = `${BACKUP_DIR}\\20261118T050000123Z-e6e016b6ca53-ANDW.md.bak`;

const snapshot: RootSnapshot = {
  rootId: '11111111-1111-1111-1111-111111111111', folderName: 'project', kind: 'project', title: 'demo', definition: { status: 'valid', issues: [] },
  projects: [{ id: 'demo', name: 'demo', dirPath: '', status: 'ok', issues: [], documents: [{ id: 'readme', role: 'overview', path: 'README.md', declaredPath: 'README.md', state: 'ok' }] }],
  setupTargets: [{ targetId: 'root', kind: 'project', name: 'demo', dirPath: '', definitionPath: 'ANDW.md', status: 'configured', fingerprint: 'a'.repeat(64), reason: null }],
  setupTruncated: false,
  tree: [{ name: 'README.md', path: 'README.md', kind: 'file' }, { name: 'new.md', path: 'new.md', kind: 'file' }],
  markdownFileCount: 2, treeTruncated: false, loadedAt: '',
};
const preview: SetupAddPreview = {
  token: 'T'.repeat(43), absolutePath: ANDW, fileName: 'ANDW.md', projectId: 'demo', projectName: 'demo', existingDocumentCount: 1,
  addedDocuments: [{ id: 'new', role: 'other', path: 'new.md' }], originalSha256: 'a'.repeat(64), originalByteLength: 10, text: '---\n---\n', sha256: 'b'.repeat(64), byteLength: 8,
  diff: { line: 9, removed: '', added: '\n  - id: new' }, backupLocation: BACKUP_DIR, expiresAt: '2099-01-01T00:00:00Z',
};

let root: Root | null = null;
let host: HTMLElement | null = null;
const copied: string[] = [];
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  delete (window as unknown as { andw?: unknown }).andw;
  copied.length = 0;
});
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const press = (el: Element | null | undefined) => act(() => { (el as HTMLElement).click(); });
const q = (id: string) => host!.querySelector(`[data-testid="${id}"]`);

/** Opens the wizard in add mode, goes to the last step and presses "ANDW.mdに追加"; `commit` decides what Main answers (or throws). */
async function runCommit(commit: () => Promise<SetupAddCommitResult>, mode: 'add' | 'create' = 'add'): Promise<void> {
  (window as unknown as { andw: unknown }).andw = {
    info: { platform: 'win32', version: 'x' },
    setupAddPrepare: async () => ({ ok: true, preview }),
    setupAddCommit: commit,
    setupAddCancel: async () => undefined,
    setupCancel: async () => undefined,
    setupPrepare: async () => ({ ok: true, preview: { token: 'C'.repeat(43), absolutePath: ANDW, fileName: 'ANDW.md', text: '---\n---\n', sha256: 'c'.repeat(64), byteLength: 8, kind: 'project', name: 'demo', id: 'demo', documentCount: 1, expiresAt: '2099-01-01T00:00:00Z' } }),
    setupCommit: async () => ({ ok: false, code: 'write-failed', message: 'ANDW.mdの書き込みの途中でエラーが発生しました。', created: true, path: ANDW }),
    copyText: async (t: string) => { copied.push(t); return true; },
  };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const target = snapshot.setupTargets[0]!;
  const snap = mode === 'create' ? { ...snapshot, kind: 'quick' as const, definition: { status: 'absent' as const, issues: [] }, projects: [], setupTargets: [{ ...target, kind: 'quick' as const, status: 'unconfigured' as const }] } : snapshot;
  act(() => root!.render(createElement(SetupWizard, { snapshot: snap, target: snap.setupTargets[0]!, mode, preselect: 'new.md', onClose: () => undefined, onCreated: () => undefined, onRefresh: () => undefined })));
  const next = () => [...host!.querySelectorAll('button')].find((b) => /次へ/.test(b.textContent ?? ''));
  press(next()); // ① → ②
  await flush();
  press(next()); // ② → ③ (asks main for the preview)
  await flush();
  press(q('sw-create'));
  await flush();
}
const text = () => host!.textContent ?? '';

describe('add mode: a failed change keeps the REAL backup file and tells the truth', () => {
  it('changed:true (replaced, verification failed) + backup: says it IS changed, shows the ANDW.md path, the exact backup file, and how to recover', async () => {
    await runCommit(async () => ({ ok: false, code: 'verify-failed', message: 'ANDW.mdを変更しましたが、内容の確認に失敗しました。', changed: true, path: ANDW, backup: { file: BACKUP_FILE } }));
    expect(q('sw-created-state')!.textContent).toContain('変更されています');
    expect(q('sw-failed-path')!.textContent).toBe(ANDW);
    expect(q('sw-backup-path')!.textContent).toBe(BACKUP_FILE); // the file itself, not the folder of the preview
    expect(q('sw-backup-path')!.textContent).not.toBe(BACKUP_DIR);
    expect(q('sw-backup-failed')!.textContent).toContain('復旧するには');
    expect(q('sw-no-backup')).toBeNull();
    expect(text()).not.toContain('元のままです');
  });

  it("changed:'unknown' + backup: no claim about whether it changed; says to check the original; shows the exact backup", async () => {
    await runCommit(async () => ({ ok: false, code: 'write-failed', message: '結果不明です。', changed: 'unknown', path: ANDW, backup: { file: BACKUP_FILE } }));
    const state = q('sw-created-state')!.textContent!;
    expect(state).toContain('結果不明');
    expect(state).toContain('確認してください');
    expect(state).not.toContain('変更されています');
    expect(state).not.toContain('変更されていません');
    expect(q('sw-failed-path')!.textContent).toBe(ANDW);
    expect(q('sw-backup-path')!.textContent).toBe(BACKUP_FILE);
    expect(q('sw-backup-failed')!.textContent).toContain('復旧するには');
  });

  it('changed:false + backup: says the original is untouched and shows the backup path (it exists)', async () => {
    await runCommit(async () => ({ ok: false, code: 'permission-denied', message: '書き込み権限がありません。', changed: false, backup: { file: BACKUP_FILE } }));
    expect(q('sw-created-state')!.textContent).toContain('変更されていません');
    expect(q('sw-backup-path')!.textContent).toBe(BACKUP_FILE);
    expect(q('sw-backup-failed')!.textContent).not.toContain('復旧するには'); // nothing to recover: the original was not changed
  });

  it('changed:false, no backup (refused before one was made): untouched, and NO backup is mentioned', async () => {
    await runCommit(async () => ({ ok: false, code: 'stale', message: '確認した後に状態が変わりました。', changed: false }));
    expect(q('sw-created-state')!.textContent).toContain('変更されていません');
    expect(q('sw-backup-path')).toBeNull();
    expect(q('sw-backup-failed')).toBeNull();
    expect(q('sw-no-backup')).toBeNull();
    expect(text()).not.toContain('控え（実際のファイル）');
  });

  it('IPC exception (no answer at all): result unknown, the ANDW.md path to check, and NO claim that a backup exists; the preview folder is never shown as a backup file', async () => {
    await runCommit(async () => { throw new Error('ipc closed'); });
    const state = q('sw-created-state')!.textContent!;
    expect(state).toContain('結果不明');
    expect(q('sw-failed-path')!.textContent).toBe(ANDW);
    expect(q('sw-backup-path')).toBeNull();
    expect(q('sw-no-backup')!.textContent).toContain('断言できない');
    expect(text()).not.toContain('控えは残してあります');
    expect(text()).not.toContain(BACKUP_DIR);
  });

  it('the paths are selectable (select-all) and copyable, and a long Windows path wraps instead of breaking the layout', async () => {
    await runCommit(async () => ({ ok: false, code: 'verify-failed', message: 'x', changed: true, path: ANDW, backup: { file: BACKUP_FILE } }));
    const code = q('sw-backup-path') as HTMLElement;
    expect(code.className).toContain('sw-abs'); // .sw-abs: user-select: all; overflow-wrap + word-break (app.css)
    const copy = [...host!.querySelectorAll('button')].filter((b) => b.textContent === 'パスをコピー');
    expect(copy).toHaveLength(2);
    press(copy[1]);
    press(copy[0]);
    expect(copied).toEqual([BACKUP_FILE, ANDW]);
  });
});

describe('create mode keeps its own failure display', () => {
  it('a failed creation still says the file was created (never deleted), shows its path, and has no add-mode backup UI', async () => {
    await runCommit(async () => { throw new Error('unused in create mode'); }, 'create');
    expect(q('sw-created-state')!.textContent).toContain('ANDW.mdが作られています');
    expect(q('sw-failed-path')!.textContent).toBe(ANDW);
    expect(q('sw-backup-path')).toBeNull();
    expect(q('sw-backup-failed')).toBeNull();
    expect(q('sw-no-backup')).toBeNull();
    expect(text()).not.toContain('控え');
  });
});
