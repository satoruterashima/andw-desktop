/**
 * IPC handlers. Every handler validates the sender frame and its arguments.
 * The renderer refers to folders only through opaque root ids issued here
 * after the user picked a folder in the native dialog.
 */
import { BrowserWindow, clipboard, dialog, ipcMain, powerMonitor, shell, type IpcMainInvokeEvent } from 'electron';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { startRootWatcher, type RootWatcher } from './root-watcher';
import { IPC, MAX_COPY_TEXT, type RootChangeNotice, type OpenFolderResult, type ReadDocumentResult, type ReadImageResult, type ReloadRootResult, type CopySetupResult, type SetupCommitResult, type SetupPrepareResult, type SetupAddCommitResult, type SetupAddPrepareResult } from '../shared/ipc';
import { THEME_IDS, type ResolvedTheme } from '../shared/settings';
import { APP_ORIGIN } from './app-protocol';
import { loadRoot } from './load-root';
import { checkBareLinks, readErrorMessage, readImageErrorMessage, readImageInsideRoot, readMarkdownInsideRoot } from './safe-fs';
import type { SettingsStore } from './settings-store';
import { MetadataStore, rootKeyOf } from './metadata-store';
import { EMPTY_METADATA } from '../shared/metadata';
import { exportBaseName, isLandscape, type ExportResult, type HtmlExportRequest } from '../shared/export';
import { GIT_UNAVAILABLE_MESSAGES, type GitHistoryResult } from '../shared/git-history';
import { GitHistoryService } from './git-history';
import { VersionService } from './git-versions';
import { SnapshotService } from './snapshot-service';
import { DocumentRestoreService } from './document-restore';
import { RESTORE_MESSAGES, type RestoreApplyResult, type RestorePrepareResult } from '../shared/restore';
import { failure, type SnapshotCaptureResult, type SnapshotClearResult, type SnapshotConfigureResult, type SnapshotListResult, type SnapshotStatus } from '../shared/snapshots';
import type { VersionsResult } from '../shared/versions';
import { assertSafeFileTarget, assetsDirFor, pathExists, planHtmlExport, writeHtmlBundle } from './export-fs';
import path from 'node:path';
import { copySetupGuarded } from './setup-copy';
import { SetupCreationService } from './setup-create';
import { SetupAddService } from './setup-add';

/** rootId → real (symlink-resolved) absolute path of a user-selected folder. */
const roots = new Map<string, string>();
/**
 * Which rootId each window (webContents id) currently shows. Set when that window finishes opening a folder; a rootId that is merely
 * still in `roots` is NOT current. Keyed per sender so a future second window cannot be mistaken for the first.
 */
const currentRootOfSender = new Map<number, string>();
const MAX_ROOTS = 16;
/** Windows (webContents ids) that currently have a folder dialog open. */
const openingWindows = new Set<number>();

/** The one watcher of the currently opened root. Folder switch / window close / eviction dispose it. */
const watchers = new Map<string, { watcher: RootWatcher; generation: number; restart(): void }>();

/** Creating an ANDW.md: previews and their one-time tokens live only here, in main's memory. */
const setupCreation = new SetupCreationService();

/** One git process at a time for the whole app; a newer request (or a folder switch) aborts the older one. */
const gitHistory = new GitHistoryService();
let versionService = new VersionService(gitHistory); // shares the same queue: still one git process at a time
let snapshots: SnapshotService | null = null;

function stopWatching(rootId?: string): void {
  for (const [id, entry] of watchers) {
    if (rootId === undefined || id === rootId) {
      entry.watcher.close();
      watchers.delete(id);
    }
  }
}

function watchRoot(sender: Electron.WebContents, rootId: string, realRoot: string): void {
  stopWatching(); // only the newest root is watched; a notice of an older root can no longer be produced
  const entry = { watcher: null as unknown as RootWatcher, generation: 0, restart: () => undefined as void };
  const send = (partial: Omit<RootChangeNotice, 'rootId' | 'generation'>) => {
    if (sender.isDestroyed() || watchers.get(rootId) !== entry) return;
    entry.generation += 1;
    sender.send(IPC.rootChanged, { rootId, generation: entry.generation, ...partial } satisfies RootChangeNotice);
  };
  entry.restart = () => {
    entry.watcher = startRootWatcher(
      realRoot,
      (batch) => send({ kind: 'changed', paths: batch.paths, structural: batch.structural, rescan: batch.rescan }),
      (message) => send({ kind: 'problem', paths: [], structural: false, rescan: false, message }),
    );
  };
  entry.restart();
  watchers.set(rootId, entry);
  sender.once('destroyed', () => stopWatching(rootId));
}

/** Runs `fn` with the watcher of `rootId` suspended (an exclusive directory handle cannot coexist with the watcher's own handle), then resumes it and asks for a rescan. */
async function withWatcherSuspended<T>(rootId: string, fn: () => Promise<T>): Promise<T> {
  const entry = watchers.get(rootId);
  entry?.watcher.close();
  try {
    return await fn();
  } finally {
    if (entry && watchers.get(rootId) === entry) {
      entry.restart();
      entry.watcher.rescan();
    }
  }
}

function isTrustedSender(event: IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
  const frame = event.senderFrame;
  if (!frame) return false;
  try {
    // Note: Node's URL.origin is "null" for custom schemes, so compare protocol + host.
    const url = new URL(frame.url);
    return `${url.protocol}//${url.host}` === APP_ORIGIN && frame.parent === null;
  } catch {
    return false;
  }
}

function handle<Args extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: Args) => Promise<R> | R): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted IPC sender');
    return fn(event, ...(args as Args));
  });
}

const isRootId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value);

export const TITLEBAR_COLORS: Record<ResolvedTheme, { color: string; symbolColor: string }> = {
  'codex-ice-dark': { color: '#0b1017', symbolColor: '#c9d3df' },
  'codex-ice-light': { color: '#eceff2', symbolColor: '#27323c' },
  'blueprint-dark': { color: '#08203d', symbolColor: '#dcecff' },
  'newsprint-light': { color: '#f0f0ec', symbolColor: '#111111' },
};

export function registerIpc(settings: SettingsStore, metadata: MetadataStore, snapshotService: SnapshotService, restoreBackupDir: string): void {
  snapshots = snapshotService;
  versionService = new VersionService(gitHistory, { snapshots: snapshotService });
  const restore = new DocumentRestoreService(versionService, restoreBackupDir);
  const addService = new SetupAddService({ backupDir: path.join(path.dirname(restoreBackupDir), 'setup-backups') });
  // After sleep / suspend the OS may have dropped events: ask every watcher for a full rescan.
  powerMonitor.on('resume', () => { for (const entry of watchers.values()) entry.watcher.rescan(); });

  handle(IPC.openFolder, async (event): Promise<OpenFolderResult> => {
    const win = BrowserWindow.fromWebContents(event.sender);
    // One folder dialog per window at a time (a second press while it is open is answered "busy" without opening another).
    if (openingWindows.has(event.sender.id)) return { status: 'busy' };
    openingWindows.add(event.sender.id);
    try {
      return await openFolderFlow(event, win);
    } finally {
      openingWindows.delete(event.sender.id);
    }
  });

  /**
   * Cancel and every failure leave the CURRENT project exactly as it is: nothing of it (watcher, previews, tokens, pending history / snapshot work)
   * is touched until the new folder has been read successfully.
   */
  async function openFolderFlow(event: IpcMainInvokeEvent, win: BrowserWindow | null): Promise<OpenFolderResult> {
    const options: Electron.OpenDialogOptions = { title: 'ドキュメントのフォルダを開く', properties: ['openDirectory', 'dontAddToRecent'] };
    const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    const selected = picked.filePaths[0];
    if (picked.canceled || !selected) return { status: 'canceled' };
    let realRoot: string;
    try {
      realRoot = await fs.realpath(selected);
      if (!(await fs.stat(realRoot)).isDirectory()) throw new Error('not a directory');
    } catch {
      return { status: 'error', message: 'フォルダを開けませんでした。アクセス権や接続状態を確認してください。' };
    }
    if (roots.size >= MAX_ROOTS) {
      const oldest = roots.keys().next().value;
      if (oldest) {
        roots.delete(oldest);
        stopWatching(oldest);
      }
    }
    const rootId = randomUUID();
    roots.set(rootId, realRoot);
    try {
      const snapshot = await loadRoot({ rootId, realRoot });
      // The new folder was read: only now is the previous one left.
      setupCreation.revokeWindow(event.sender.id); // a preview of the previous folder can no longer be committed
      addService.revokeWindow(event.sender.id);
      gitHistory.cancel(); // a history lookup of the previous folder must not outlive it
      snapshots?.cancelPending(); // nor an automatic snapshot that was waiting for the previous folder's document
      restore.forgetPlans(); // nor a restore the user had been shown for the previous folder
      watchRoot(event.sender, rootId, realRoot);
      currentRootOfSender.set(event.sender.id, rootId);
      event.sender.once('destroyed', () => {
        setupCreation.revokeWindow(event.sender.id);
        addService.revokeWindow(event.sender.id);
        if (currentRootOfSender.get(event.sender.id) === rootId) currentRootOfSender.delete(event.sender.id);
      });
      return { status: 'opened', snapshot };
    } catch {
      roots.delete(rootId);
      return { status: 'error', message: 'フォルダの読み込み中にエラーが発生しました。' };
    }
  }

  handle(IPC.reloadRoot, async (_event, rootId: unknown): Promise<ReloadRootResult> => {
    const realRoot = isRootId(rootId) ? roots.get(rootId) : undefined;
    if (!isRootId(rootId) || !realRoot) return { ok: false, message: readErrorMessage('unknown-root') };
    try {
      return { ok: true, snapshot: await loadRoot({ rootId, realRoot }) };
    } catch {
      return { ok: false, message: 'フォルダの再読込中にエラーが発生しました。' };
    }
  });

  handle(IPC.readDocument, async (_event, rootId: unknown, relPath: unknown): Promise<ReadDocumentResult> => {
    const path = typeof relPath === 'string' ? relPath.slice(0, 2048) : '';
    const realRoot = isRootId(rootId) ? roots.get(rootId) : undefined;
    if (!realRoot) return { ok: false, path, code: 'unknown-root', message: readErrorMessage('unknown-root') };
    if (typeof relPath !== 'string') return { ok: false, path, code: 'invalid-path', message: readErrorMessage('invalid-path') };
    return readMarkdownInsideRoot(realRoot, relPath);
  });

  handle(IPC.gitHistory, async (_event, request: unknown): Promise<GitHistoryResult> => {
    const r = request && typeof request === 'object' ? (request as { rootId?: unknown; path?: unknown; skip?: unknown; base?: unknown }) : {};
    const realRoot = isRootId(r.rootId) ? roots.get(r.rootId) : undefined;
    if (!realRoot) return { ok: false, reason: 'unknown-root', message: GIT_UNAVAILABLE_MESSAGES['unknown-root'] };
    return gitHistory.history(realRoot, r.path, r.skip, r.base);
  });

  handle(IPC.gitVersions, async (_event, request: unknown): Promise<VersionsResult> => {
    const r = request && typeof request === 'object' ? (request as { rootId?: unknown }) : {};
    const realRoot = isRootId(r.rootId) ? roots.get(r.rootId) : undefined;
    if (!realRoot) return { ok: false, reason: 'unknown-root', message: GIT_UNAVAILABLE_MESSAGES['unknown-root'] };
    return versionService.versions(realRoot, request);
  });

  // ---- local snapshots ----------------------------------------------------------------------------------------------
  const rootOf = (value: unknown): string | undefined => {
    const id = value && typeof value === 'object' ? (value as { rootId?: unknown }).rootId : value;
    return isRootId(id) ? roots.get(id) : undefined;
  };
  handle(IPC.snapshotStatus, async (_event, rootId: unknown): Promise<SnapshotStatus | null> => {
    const realRoot = rootOf(rootId);
    return realRoot && snapshots ? snapshots.status(realRoot) : null;
  });
  handle(IPC.snapshotConfigure, async (_event, request: unknown): Promise<SnapshotConfigureResult> => {
    const realRoot = rootOf(request);
    if (!realRoot || !snapshots) return failure('unknown-root');
    const r = request as { enabled?: unknown; confirm?: unknown; initialPath?: unknown; deleteHistory?: unknown; expected?: { events?: unknown; bytes?: unknown } };
    if (typeof r.enabled !== 'boolean') return failure('unsupported');
    const expected = r.expected && typeof r.expected.events === 'number' && typeof r.expected.bytes === 'number' ? { events: r.expected.events, bytes: r.expected.bytes } : undefined;
    return snapshots.configure(realRoot, {
      rootId: '',
      enabled: r.enabled,
      ...(r.confirm === true ? { confirm: true } : {}),
      ...(typeof r.initialPath === 'string' ? { initialPath: r.initialPath } : {}),
      ...(r.deleteHistory === true ? { deleteHistory: true } : {}),
      ...(expected ? { expected } : {}),
    });
  });
  handle(IPC.snapshotCapture, async (_event, request: unknown): Promise<SnapshotCaptureResult> => {
    const realRoot = rootOf(request);
    if (!realRoot || !snapshots) return failure('unknown-root');
    const r = request as { path?: unknown; manual?: unknown };
    return snapshots.capture(realRoot, typeof r.path === 'string' ? r.path : '', r.manual === true);
  });
  handle(IPC.snapshotList, async (_event, request: unknown): Promise<SnapshotListResult> => {
    const realRoot = rootOf(request);
    if (!realRoot || !snapshots) return failure('unknown-root');
    return snapshots.list(realRoot, typeof (request as { path?: unknown }).path === 'string' ? (request as { path: string }).path : '');
  });
  handle(IPC.snapshotClear, async (_event, request: unknown): Promise<SnapshotClearResult> => {
    const realRoot = rootOf(request);
    if (!realRoot || !snapshots) return failure('unknown-root');
    const e = (request as { expected?: { events?: unknown; bytes?: unknown } }).expected;
    if (!e || typeof e.events !== 'number' || typeof e.bytes !== 'number') return failure('status-changed');
    return snapshots.clear(realRoot, { events: e.events, bytes: e.bytes });
  });

  // ---- restoring a past version ----------------------------------------------------------------------------------------
  handle(IPC.restorePrepare, async (_event, request: unknown): Promise<RestorePrepareResult> => {
    const realRoot = rootOf(request);
    if (!realRoot) return { ok: false, reason: 'unknown-root', message: RESTORE_MESSAGES['unknown-root'] };
    return restore.prepare(realRoot, request);
  });
  handle(IPC.restoreApply, async (_event, request: unknown): Promise<RestoreApplyResult> => {
    const realRoot = rootOf(request);
    if (!realRoot) return { ok: false, reason: 'unknown-root', message: RESTORE_MESSAGES['unknown-root'] };
    return restore.apply(realRoot, request);
  });

  handle(IPC.readImage, async (_event, rootId: unknown, relPath: unknown): Promise<ReadImageResult> => {
    const realRoot = isRootId(rootId) ? roots.get(rootId) : undefined;
    if (!realRoot) return { ok: false, code: 'unknown-root', message: readImageErrorMessage('unknown-root') };
    if (typeof relPath !== 'string') return { ok: false, code: 'invalid-path', message: readImageErrorMessage('invalid-path') };
    return readImageInsideRoot(realRoot, relPath);
  });

  handle(IPC.getMetadata, (_event, rootId: unknown) => {
    const realRoot = isRootId(rootId) ? roots.get(rootId) : undefined;
    return realRoot ? metadata.get(rootKeyOf(realRoot)) : EMPTY_METADATA;
  });

  handle(IPC.setMetadata, (_event, rootId: unknown, value: unknown) => {
    const realRoot = isRootId(rootId) ? roots.get(rootId) : undefined;
    return realRoot ? metadata.set(rootKeyOf(realRoot), value) : EMPTY_METADATA;
  });

  handle(IPC.checkLinks, async (_event, rootId: unknown, docPath: unknown, paths: unknown) => {
    const realRoot = isRootId(rootId) ? roots.get(rootId) : undefined;
    if (!realRoot || typeof docPath !== 'string' || !Array.isArray(paths)) return [];
    return checkBareLinks(realRoot, docPath.slice(0, 2048), paths);
  });

  handle(IPC.exportPdf, async (event, req: unknown): Promise<ExportResult> => {
    const asked = req && typeof req === 'object' ? (req as { suggestedName?: unknown }).suggestedName : undefined;
    const landscape = isLandscape(req && typeof req === 'object' ? (req as { orientation?: unknown }).orientation : undefined);
    const name = typeof asked === 'string' ? exportBaseName(asked) : 'document';
    const win = BrowserWindow.fromWebContents(event.sender);
    // The window's own background (the dark theme colour) would otherwise be painted into the page margins of the PDF.
    const windowBackground = win && !win.isDestroyed() ? win.getBackgroundColor() : null;
    if (win && !win.isDestroyed()) win.setBackgroundColor('#ffffff');
    try {
      // Print first (the preview that is open in this window: print stylesheet, animations off), then ask where to save:
      // a failure or a canceled dialog never leaves a partial file behind.
      const data = await event.sender.printToPDF({
        pageSize: 'A4',
        landscape,
        printBackground: true,
        displayHeaderFooter: true,
        headerTemplate: '<div></div>',
        footerTemplate: '<div style="width:100%;text-align:center;font-size:8px;color:#666;font-family:sans-serif"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
        margins: { top: 0.7, bottom: 0.8, left: 0.65, right: 0.65 },
      });
      const target = await pickSavePath(win, name, 'pdf', 'PDFファイル');
      if (!target) return { status: 'canceled' };
      await assertSafeFileTarget(target); // never write through a symlink / junction / special file
      await fs.writeFile(target, data);
      const pages = (data.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
      return { status: 'saved', path: target, assets: 0, pages };
    } catch (error) {
      return { status: 'error', message: `PDFを出力できませんでした。${error instanceof Error ? error.message.slice(0, 200) : ''}` };
    } finally {
      if (win && !win.isDestroyed() && windowBackground) win.setBackgroundColor(windowBackground);
    }
  });

  handle(IPC.exportHtml, async (event, req: unknown): Promise<ExportResult> => {
    const plan = planHtmlExport(req);
    if (!plan.ok) return { status: 'error', message: plan.message };
    const request = req as HtmlExportRequest;
    const realRoot = isRootId(request.rootId) ? roots.get(request.rootId) : undefined;
    if (!realRoot) return { status: 'error', message: readErrorMessage('unknown-root') };
    const win = BrowserWindow.fromWebContents(event.sender);
    try {
      const target = await pickSavePath(win, exportBaseName(request.suggestedName), 'html', 'HTMLファイル');
      if (!target) return { status: 'canceled' };
      const total = plan.images.length + plan.diagrams.length;
      if (total > 0 && (await pathExists(assetsDirFor(target)))) {
        const options: Electron.MessageBoxOptions = {
          type: 'warning',
          title: 'アセットフォルダが既にあります',
          message: `「${path.basename(assetsDirFor(target))}」は既に存在します。同名の画像・図ファイルだけを上書きして出力しますか？`,
          detail: 'このフォルダ内の他のファイルは変更・削除しません。',
          buttons: ['キャンセル', '上書きして出力'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        };
        const answer = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
        if (answer.response !== 1) return { status: 'canceled' };
      }
      const written = await writeHtmlBundle(realRoot, target, request, plan);
      return { status: 'saved', path: target, assets: written.assets };
    } catch (error) {
      return { status: 'error', message: `HTMLを出力できませんでした。${error instanceof Error ? error.message.slice(0, 200) : ''}` };
    }
  });

  handle(IPC.getSettings, () => settings.get());
  handle(IPC.updateSettings, (_event, patch: unknown) => settings.update(patch));

  handle(IPC.copySetupInstructions, (event, rootId: unknown, targetId: unknown, expected: unknown): Promise<CopySetupResult> => {
    const realRoot = isRootId(rootId) ? roots.get(rootId) : undefined;
    if (!isRootId(rootId) || !realRoot) return Promise.resolve({ ok: false, code: 'unknown-root', message: 'このフォルダは開かれていません。フォルダを開き直してください。' });
    const sender = event.sender.id;
    // An old rootId may still sit in `roots` (several are kept): only the folder THIS window currently shows may be copied from.
    return copySetupGuarded({ rootId, realRoot, targetId, expected, isCurrent: () => currentRootOfSender.get(sender) === rootId && roots.get(rootId) === realRoot, write: (text) => clipboard.writeText(text) });
  });

  // ---- creating a new ANDW.md ---------------------------------------------------------------------------------
  const setupContext = (event: IpcMainInvokeEvent, rootId: unknown) => {
    const realRoot = isRootId(rootId) ? roots.get(rootId) : undefined;
    const sender = event.sender.id;
    return {
      webContentsId: sender,
      rootId: isRootId(rootId) ? rootId : '',
      realRoot,
      isCurrent: () => isRootId(rootId) && currentRootOfSender.get(sender) === rootId && roots.get(rootId) === realRoot,
      quiesce: <T>(fn: () => Promise<T>): Promise<T> => withWatcherSuspended(isRootId(rootId) ? rootId : '', fn),
    };
  };
  handle(IPC.setupPrepare, (event, request: unknown): Promise<SetupPrepareResult> => {
    const rootId = request && typeof request === 'object' ? (request as { rootId?: unknown }).rootId : undefined;
    return setupCreation.prepare(setupContext(event, rootId), request);
  });
  handle(IPC.setupCommit, async (event, request: unknown): Promise<SetupCommitResult> => {
    const rootId = request && typeof request === 'object' ? (request as { rootId?: unknown }).rootId : undefined;
    const ctx = setupContext(event, rootId);
    const result = await setupCreation.commit(ctx, request);
    if (!result.ok || !ctx.realRoot) return result;
    // The file is created and verified. Re-read the folder (the destination is no longer pinned) so the screen can show the real new state.
    try {
      return { ...result, snapshot: await loadRoot({ rootId: ctx.rootId, realRoot: ctx.realRoot }) };
    } catch {
      return result; // created, but the folder could not be re-read: the caller says exactly that
    }
  });
  handle(IPC.setupCancel, (event, token: unknown) => {
    setupCreation.cancel(event.sender.id, token);
  });

  // ---- adding documents to an EXISTING ANDW.md: a separate authority and separate tokens ------------------------
  handle(IPC.setupAddPrepare, (event, request: unknown): Promise<SetupAddPrepareResult> => {
    const rootId = request && typeof request === 'object' ? (request as { rootId?: unknown }).rootId : undefined;
    return addService.prepare(setupContext(event, rootId), request);
  });
  handle(IPC.setupAddCommit, async (event, request: unknown): Promise<SetupAddCommitResult> => {
    const rootId = request && typeof request === 'object' ? (request as { rootId?: unknown }).rootId : undefined;
    const ctx = setupContext(event, rootId);
    const result = await addService.commit(ctx, request);
    if (!result.ok || !ctx.realRoot) return result;
    // ANDW.md was replaced and verified. Re-read the folder so the screen shows the real new state (the entry now exists).
    try {
      return { ...result, snapshot: await loadRoot({ rootId: ctx.rootId, realRoot: ctx.realRoot }) };
    } catch {
      return result;
    }
  });
  handle(IPC.setupAddCancel, (event, token: unknown) => {
    addService.cancel(event.sender.id, token);
  });

  handle(IPC.copyText, (_event, text: unknown) => {
    if (typeof text !== 'string' || text.length > MAX_COPY_TEXT) return false;
    clipboard.writeText(text);
    return true;
  });

  handle(IPC.openExternal, async (event, raw: unknown) => {
    if (typeof raw !== 'string' || raw.length > 2048) return false;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return false;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    const win = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.MessageBoxOptions = {
      type: 'question',
      title: '外部リンクを開く',
      message: '既定のブラウザで外部サイトを開きますか？',
      detail: `${url.toString()}\n\n文書内のリンクは信頼できない場合があります。開く前にアドレスを確認してください。`,
      buttons: ['キャンセル', 'ブラウザで開く'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    const result = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    if (result.response !== 1) return false;
    await shell.openExternal(url.toString());
    return true;
  });

  ipcMain.on(IPC.reportAppearance, (event, theme: unknown) => {
    if (!isTrustedSender(event)) return;
    if (typeof theme !== 'string' || !(THEME_IDS as readonly string[]).includes(theme)) return;
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    try {
      win.setTitleBarOverlay({ ...TITLEBAR_COLORS[theme as ResolvedTheme], height: 40 });
    } catch {
      // Title bar overlay is unavailable on some platforms; nothing to do.
    }
    win.setBackgroundColor(TITLEBAR_COLORS[theme as ResolvedTheme].color);
  });
}

/**
 * Native save dialog for an export. The OS dialog asks before overwriting; when we have to append the extension ourselves
 * the final name was not what the dialog checked, so an existing file of that name is confirmed again.
 */
async function pickSavePath(win: BrowserWindow | null, baseName: string, ext: 'pdf' | 'html', filterName: string): Promise<string | null> {
  const options: Electron.SaveDialogOptions = {
    title: ext === 'pdf' ? 'PDFとして保存' : 'HTMLとして保存',
    defaultPath: `${baseName}.${ext}`,
    filters: [{ name: filterName, extensions: [ext] }],
    properties: ['showOverwriteConfirmation', 'createDirectory'],
  };
  const picked = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
  if (picked.canceled || !picked.filePath) return null;
  let target = picked.filePath;
  if (path.extname(target).toLowerCase() !== `.${ext}`) {
    target = `${target}.${ext}`;
    if (await pathExists(target)) {
      const confirm: Electron.MessageBoxOptions = { type: 'warning', title: '上書きの確認', message: `「${path.basename(target)}」は既に存在します。上書きしますか？`, buttons: ['キャンセル', '上書き'], defaultId: 0, cancelId: 0, noLink: true };
      const answer = win ? await dialog.showMessageBox(win, confirm) : await dialog.showMessageBox(confirm);
      if (answer.response !== 1) return null;
    }
  }
  return target;
}
