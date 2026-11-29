/**
 * Creating a NEW ANDW.md (ADR-047). No Electron imports (integration-tested).
 *
 * The only write ANDW makes into a user's folder besides the confirmed document restore: ONE new file named ANDW.md, in the folder main itself
 * resolves from (rootId, targetId), after the user saw the destination and the full text and pressed the confirm button.
 *
 *   prepare  read-only. Re-reads the folder, validates the draft, generates the text, parses it back, checks the route and every registered
 *            document, and returns a preview with a one-time token. The token (held ONLY in main's memory) is bound to the window, folder,
 *            target, real destination, the SHA-256 of the exact bytes and the fingerprint of the target's definition state.
 *   commit   needs the token (consumed by the first attempt, success or not). Re-checks everything, then:
 *              1. checks the route (no link/junction at any level, real path == expected path)
 *              2. PINS the destination folder (Windows: an exclusive directory handle, which also stops a rename / delete / replacement of that
 *                 folder and of every ancestor for as long as it is held)
 *              3. checks the route and the folder identity AGAIN while pinned
 *              4. creates `ANDW.md` with exclusive creation ('wx': fails if anything of that name exists) and writes the held bytes
 *              5. reads it back and compares bytes, identity and the real location
 *            Nothing existing is ever overwritten, deleted, renamed or repaired - not even a half-written file of our own.
 */
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs, constants as fsc, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { ANDW_FILE_NAME, parseAndwDefinition } from '../shared/andw-definition';
import { MAX_SETUP_FILE_BYTES, checkDraft, isMarkdownDocPath, isSetupCreateSupported, renderAndwMd, type SetupDraft } from '../shared/setup-create';
import type { RootSnapshot, SetupTarget } from '../shared/model';
import { joinRelative } from '../shared/relative-path';
import type { SetupCommitRequest, SetupCommitResult, SetupErrorCode, SetupPrepareRequest, SetupPrepareResult } from '../shared/ipc';
import { loadRoot } from './load-root';
import { isSetupTargetId, parseExpectation } from './setup-copy';

/** libuv UV_FS_O_EXLOCK (Windows): open with share mode 0. Node does not export it, the value is part of libuv's stable Windows ABI. */
export const WIN_EXCLUSIVE_OPEN = 0x10000000;
export const TOKEN_TTL_MS = 10 * 60 * 1000;
const MAX_LIVE_TOKENS_PER_WINDOW = 4;
const MAX_SPENT_MEMORY = 128;
const PIN_RETRIES = 4;
export const PIN_RETRY_DELAY_MS = 120;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const SHA256 = /^[0-9a-f]{64}$/;

const MESSAGES: Record<SetupErrorCode, string> = {
  'unknown-root': 'このフォルダは開かれていません。フォルダを開き直してください。',
  'root-switched': 'フォルダが切り替わったため、作成しませんでした。',
  'unsupported-os': 'このOSでは、ANDW.mdのアプリ内作成に未対応です（保存先フォルダを安全に固定できるのはWindowsのみ）。何も書き込んでいません。閲覧・ANDW.mdの読込み・AIへの指示のコピーは使えます。',
  'invalid-request': '作成の指定が正しくありません。',
  'invalid-definition': '入力に問題があります。',
  'invalid-document': '文書の登録に問題があります。',
  'target-not-found': '対象が見つかりません（定義から外れたか、フォルダが変更されました）。最新の状態を確認してください。',
  unavailable: 'この対象のフォルダは参照できないため、作成できません。',
  'not-creatable': 'この対象はANDW.mdが未設定の状態ではないため、新規作成できません。',
  exists: 'ANDW.mdという名前のファイル・フォルダが既にあります。既存のものは（壊れていても、読めなくても）上書きしません。何も書き込んでいません。',
  stale: '確認した後に状態が変わったため、作成しませんでした。表示を更新しました。もう一度確認してください。',
  'unsafe-path': '保存先までの経路にリンク（シンボリックリンク・ジャンクション）があるか、経路が変わったため、安全に作成できません。何も書き込んでいません。',
  'pin-failed': '保存先のフォルダを安全に固定できなかったため、作成しませんでした。何も書き込んでいません。もう一度確認できます。',
  'token-invalid': '確認の有効期限が切れたか、無効です。もう一度、内容を確認してください。何も書き込んでいません。',
  'token-used': 'この確認は既に使われました。もう一度、内容を確認してください。',
  'token-expired': '確認の有効期限（10分）が切れました。もう一度、内容を確認してください。何も書き込んでいません。',
  'token-mismatch': 'この確認は、このウィンドウ・フォルダ・対象のものではありません。何も書き込んでいません。',
  'permission-denied': 'このフォルダに書き込む権限がないため、作成できませんでした。ANDW.mdは作られていません。',
  'write-failed': 'ANDW.mdを書き込めませんでした。',
  'verify-failed': 'ANDW.mdを書き込みましたが、内容の確認に失敗しました。',
};
const fail = (code: SetupErrorCode, message?: string, extra: { pointer?: string; created?: boolean | 'unknown'; path?: string; diagnostic?: string } = {}): { ok: false; code: SetupErrorCode; message: string; pointer?: string; created: boolean | 'unknown'; path?: string; diagnostic?: string } => ({ ok: false, code, message: message ?? MESSAGES[code], created: false, ...extra });

function pinFailure(p: PinProblem): ReturnType<typeof fail> {
  const diagnostic = `${p.code} (${p.stage === 'child' ? 'フォルダ内の項目' : 'フォルダ自体'})`;
  const message =
    p.kind === 'busy'
      ? '保存先のフォルダ内の項目（または空のフォルダ自体）が、他のプログラムが使用中のため、安全に固定できず、作成しませんでした。何も書き込んでいません。そのプログラムを閉じてから、もう一度確認してください。'
      : p.kind === 'denied'
        ? '保存先のフォルダ（内の項目）へのアクセス権の問題で、安全に固定できず、作成しませんでした。何も書き込んでいません。'
        : `保存先のフォルダを安全に固定できませんでした（原因コード: ${p.code}）。何も書き込んでいません。もう一度確認できます。`;
  return fail('pin-failed', message, { diagnostic });
}

export const sha256Hex = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
export const same = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
export const errCode = (e: unknown): string => (e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '');

export interface SetupContext {
  /** webContents id of the asking window. */
  webContentsId: number;
  rootId: string;
  /** The real path main issued for `rootId` (undefined = unknown rootId). */
  realRoot: string | undefined;
  /** True only while `rootId` is the folder this window shows. Checked again immediately before the file is created. */
  isCurrent(): boolean;
  /** Runs `fn` with the folder's own watcher suspended (an exclusive directory handle cannot coexist with another handle on the same folder). */
  quiesce?<T>(fn: () => Promise<T>): Promise<T>;
}

/** Test seams: deterministic barriers inside the one race window, injected failures, and the platform policy. */
export interface SetupHooks {
  /** After the first route check, before the folder is pinned. */
  afterRouteCheck?(realDir: string): Promise<void> | void;
  /** After the folder is pinned, before the second route check. */
  afterPin?(realDir: string): Promise<void> | void;
  /** After the final pre-create checks, immediately before the file is created. */
  beforeCreate?(file: string): Promise<void> | void;
  /** Replaces the write of the held bytes into the created file (to simulate a disk error / a partial write). */
  write?(handle: fs.FileHandle, bytes: Buffer): Promise<void>;
  /** After the file was written and closed, before it is read back. */
  afterWrite?(file: string): Promise<void> | void;
  /** Replaces `fs.open(file, 'wx')` (to simulate an unrecognised error while opening). */
  open?(file: string): Promise<fs.FileHandle>;
}
export interface SetupServiceOptions {
  now?: () => number;
  ttlMs?: number;
  token?: () => string;
  hooks?: SetupHooks;
  /** Host platform used for the support gate (default `process.platform`). Constructor only: never reachable from the renderer. */
  platform?: () => string;
  /**
   * TEST SEAM ONLY. Lets hosts that cannot pin the folder (the ubuntu CI) exercise the rest of the flow, and lets a test show the danger of an
   * unpinned write. The product never sets it; without it a non-Windows host is refused (`unsupported-os`).
   */
  unsafeUnpinnedForTests?: boolean;
  pinRetryDelayMs?: number;
}

interface Pending {
  windowId: number;
  rootId: string;
  targetId: string;
  realRoot: string;
  dirRel: string;
  realDir: string;
  file: string;
  bytes: Buffer;
  sha256: string;
  fingerprint: string;
  kind: 'project' | 'workspace';
  docs: string[];
  expiresAt: number;
}

/** How far the creation got: decides what an unexpected exception may honestly claim. */
interface CreateState {
  phase: 'before' | 'opening' | 'opened';
  file: string;
}
function unexpected(state: CreateState): SetupCommitResult {
  if (state.phase === 'opened') return fail('write-failed', 'ANDW.mdを作成しましたが、その後の処理で予期しないエラーが発生しました。作られたANDW.mdは自動では削除していません。内容を確認してください。', { created: true, path: state.file });
  if (state.phase === 'opening') return fail('write-failed', '結果不明です。ANDW.mdが作られたかどうかを確認できませんでした。対象のフォルダのANDW.mdを確認してください（自動では何も削除していません）。', { created: 'unknown', path: state.file });
  return fail('write-failed', 'ANDW.mdの作成の準備中に予期しないエラーが発生しました。ANDW.mdは作られていません。', { created: false });
}

export type RouteResult = { ok: true; realDir: string } | { ok: false; code: SetupErrorCode };

/** Every level from the opened folder down to the destination must be a real directory, never a link, and the real path must be the expected one. */
export async function checkRoute(realRoot: string, dirRel: string): Promise<RouteResult> {
  try {
    if (!same(await fs.realpath(realRoot), realRoot)) return { ok: false, code: 'unsafe-path' };
    let current = realRoot;
    const rootStat = await fs.lstat(realRoot);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return { ok: false, code: 'unsafe-path' };
    for (const segment of dirRel === '' ? [] : dirRel.split('/')) {
      current = path.join(current, segment);
      const st = await fs.lstat(current);
      if (st.isSymbolicLink()) return { ok: false, code: 'unsafe-path' };
      if (!st.isDirectory()) return { ok: false, code: 'unavailable' };
    }
    if (!same(await fs.realpath(current), current)) return { ok: false, code: 'unsafe-path' };
    return { ok: true, realDir: current };
  } catch (e) {
    return { ok: false, code: errCode(e) === 'ENOENT' || errCode(e) === 'ENOTDIR' ? 'unavailable' : 'unsafe-path' };
  }
}

/** A registered document must be a real regular .md file under the definition directory with no link on the way. Read-only. */
export async function checkDocument(realRoot: string, dirRel: string, docPath: string): Promise<boolean> {
  if (!isMarkdownDocPath(docPath)) return false;
  try {
    let current = realRoot;
    const segments = joinRelative(dirRel, docPath).split('/');
    for (const [i, segment] of segments.entries()) {
      current = path.join(current, segment);
      const st = await fs.lstat(current);
      if (st.isSymbolicLink()) return false;
      if (i < segments.length - 1 ? !st.isDirectory() : !st.isFile()) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Why the folder could not be pinned: the real error code (never file contents or paths), and which kind of problem it is. */
export interface PinProblem {
  code: string;
  kind: 'busy' | 'denied' | 'other';
  stage: 'child' | 'folder';
}
export interface Pin {
  handle: fs.FileHandle;
  /** The pinned thing: a child of the destination folder, or the folder itself. */
  target: string;
  /** True when the handle is the destination folder itself (it must then also be a directory). */
  isFolder: boolean;
}
type PinResult = { ok: true; pin: Pin } | { ok: false; problem: PinProblem };
type PinOutcome = PinResult | { ok: false; empty: true };

const problemKind = (code: string): PinProblem['kind'] => (code === 'EBUSY' ? 'busy' : code === 'EACCES' || code === 'EPERM' ? 'denied' : 'other');
const MAX_PIN_CANDIDATES = 12;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One exclusive (share mode 0) open, retried a few times (bounded) while another program briefly holds the entry. */
async function openExclusive(target: string, delayMs: number): Promise<{ handle: fs.FileHandle } | { code: string }> {
  let last = 'UNKNOWN';
  for (let attempt = 0; attempt < PIN_RETRIES; attempt++) {
    try {
      return { handle: await fs.open(target, fsc.O_RDONLY | WIN_EXCLUSIVE_OPEN) };
    } catch (e) {
      last = errCode(e) || 'UNKNOWN';
      if (last !== 'EBUSY') break; // only a sharing violation can be transient; anything else will not change by waiting
      await sleep(delayMs);
    }
  }
  return { code: last };
}

/**
 * Windows pin THROUGH A CHILD of the destination folder. An exclusive handle on the folder itself fails with EBUSY as soon as ANY other
 * program has the folder open (editors, Explorer, agents, indexers, antivirus), which is the normal state of a project folder. An exclusive handle
 * on an entry INSIDE the folder coexists with all of them, and (measured on NTFS) still blocks renaming / deleting / replacing that entry, the
 * destination folder and every ancestor. 'empty' = the folder has no usable entry: the caller pins the folder itself instead.
 */
export async function pinThroughChild(realDir: string, delayMs: number): Promise<PinOutcome> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(realDir, { withFileTypes: true });
  } catch (e) {
    const code = errCode(e) || 'UNKNOWN';
    return { ok: false, problem: { code, kind: problemKind(code), stage: 'child' } };
  }
  const usable = entries.filter((d) => !d.isSymbolicLink() && (d.isFile() || d.isDirectory()) && d.name.toLowerCase() !== ANDW_FILE_NAME.toLowerCase());
  const candidates = [...usable.filter((d) => d.isFile()), ...usable.filter((d) => d.isDirectory())].slice(0, MAX_PIN_CANDIDATES);
  if (candidates.length === 0) return { ok: false, empty: true };
  let last: PinProblem = { code: 'UNKNOWN', kind: 'other', stage: 'child' };
  for (const d of candidates) {
    const target = path.join(realDir, d.name);
    const opened = await openExclusive(target, delayMs);
    if ('code' in opened) {
      last = { code: opened.code, kind: problemKind(opened.code), stage: 'child' };
      continue; // another candidate may be free
    }
    try {
      const [held, onDisk] = await Promise.all([opened.handle.stat({ bigint: true }), fs.lstat(target, { bigint: true })]);
      if (!onDisk.isSymbolicLink() && held.isFile() === onDisk.isFile() && (held.ino === 0n || idOf(held) === idOf(onDisk))) return { ok: true, pin: { handle: opened.handle, target, isFolder: false } };
    } catch {
      // fall through: not the entry we meant
    }
    await opened.handle.close().catch(() => undefined);
    last = { code: 'CHANGED', kind: 'other', stage: 'child' };
  }
  return { ok: false, problem: last };
}

/** Pins the destination folder itself (empty folders only). Fails when anything else has it open: then nothing is written. */
export async function pinFolderItself(realDir: string, delayMs: number): Promise<PinResult> {
  const opened = await openExclusive(realDir, delayMs);
  if ('code' in opened) return { ok: false, problem: { code: opened.code, kind: problemKind(opened.code), stage: 'folder' } };
  return { ok: true, pin: { handle: opened.handle, target: realDir, isFolder: true } };
}

/** The unpinned handle of the test seam (never used in production). */
export async function plainFolderHandle(realDir: string): Promise<PinResult> {
  try {
    return { ok: true, pin: { handle: await fs.open(realDir, fsc.O_RDONLY), target: realDir, isFolder: true } };
  } catch (e) {
    const code = errCode(e) || 'UNKNOWN';
    return { ok: false, problem: { code, kind: problemKind(code), stage: 'folder' } };
  }
}

export const idOf = (s: BigIntStats): string => `${s.dev}:${s.ino}`;

export class SetupCreationService {
  private chain: Promise<void> = Promise.resolve();
  private readonly live = new Map<string, Pending>();
  private readonly spent = new Map<string, 'used' | 'expired' | 'revoked'>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly newToken: () => string;
  private readonly hooks: SetupHooks;
  private readonly platform: () => string;
  private readonly unsafeUnpinned: boolean;
  private readonly pinDelay: number;

  constructor(options: SetupServiceOptions = {}) {
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? TOKEN_TTL_MS;
    this.newToken = options.token ?? (() => randomBytes(32).toString('base64url'));
    this.hooks = options.hooks ?? {};
    this.platform = options.platform ?? (() => process.platform);
    this.unsafeUnpinned = options.unsafeUnpinnedForTests === true;
    this.pinDelay = options.pinRetryDelayMs ?? PIN_RETRY_DELAY_MS;
  }

  /** Number of previews that could still be committed (tests / diagnostics). */
  private get supported(): boolean {
    return this.unsafeUnpinned || isSetupCreateSupported(this.platform());
  }

  get liveCount(): number {
    return this.live.size;
  }

  private spend(token: string, why: 'used' | 'expired' | 'revoked'): void {
    this.live.delete(token);
    this.spent.set(token, why);
    if (this.spent.size > MAX_SPENT_MEMORY) this.spent.delete(this.spent.keys().next().value as string);
  }

  /** Folder switch / window closed / a newer preview: every preview of that window stops working. */
  revokeWindow(windowId: number): void {
    for (const [token, p] of this.live) if (p.windowId === windowId) this.spend(token, 'revoked');
  }

  cancel(windowId: number, token: unknown): void {
    if (typeof token !== 'string') return;
    const p = this.live.get(token);
    if (p && p.windowId === windowId) this.spend(token, 'revoked');
  }

  /** Reads the folder again (definitions only) and returns the target if it is still exactly what the screen showed and may be created. */
  private async freshTarget(ctx: SetupContext & { realRoot: string }, targetId: string): Promise<{ ok: true; target: SetupTarget; snapshot: RootSnapshot } | { ok: false; code: SetupErrorCode }> {
    const snapshot = await loadRoot({ rootId: ctx.rootId, realRoot: ctx.realRoot, definitionsOnly: true });
    const target = snapshot.setupTargets.find((t) => t.targetId === targetId);
    if (!target) return { ok: false, code: 'target-not-found' };
    if (target.status === 'unavailable') return { ok: false, code: 'unavailable' };
    if (target.status !== 'unconfigured') return { ok: false, code: target.status === 'configured' || target.status === 'needs-review' ? 'exists' : 'not-creatable' };
    return { ok: true, target, snapshot };
  }

  async prepare(ctx: SetupContext, request: unknown): Promise<SetupPrepareResult> {
    const realRoot = ctx.realRoot;
    if (!this.supported) return fail('unsupported-os');
    if (!realRoot) return fail('unknown-root');
    if (!ctx.isCurrent()) return fail('root-switched');
    if (typeof request !== 'object' || request === null) return fail('invalid-request');
    const r = request as Partial<SetupPrepareRequest>;
    const expected = parseExpectation(r.expected);
    if (!isSetupTargetId(r.targetId) || !expected) return fail('invalid-request');
    const checked = checkDraft(r.draft);
    if (!checked.ok) return fail(checked.code, checked.message, checked.pointer ? { pointer: checked.pointer } : {});
    const draft: SetupDraft = checked.draft;

    const fresh = await this.freshTarget({ ...ctx, realRoot }, r.targetId);
    if (!fresh.ok) return fail(fresh.code);
    const { target } = fresh;
    const changed = target.status !== expected.status || target.kind !== expected.kind || target.dirPath !== expected.dirPath || target.definitionPath !== expected.definitionPath || target.fingerprint !== expected.fingerprint;
    if (changed) return fail('stale');

    // What the target is allowed to become.
    if (target.kind === 'project') {
      if (draft.kind !== 'project') return fail('invalid-definition', 'Workspaceに登録されたProjectは、type: projectで作成します。', { pointer: 'kind' });
      if (draft.id !== r.targetId.slice('project:'.length)) return fail('invalid-definition', `Project IDは、Workspaceに登録済みのID「${r.targetId.slice('project:'.length)}」と一致させてください。`, { pointer: 'id' });
    } else if (target.kind !== 'quick') {
      return fail('not-creatable');
    }

    const route = await checkRoute(realRoot, target.dirPath);
    if (!route.ok) return fail(route.code);
    const file = path.join(route.realDir, ANDW_FILE_NAME);
    try {
      await fs.lstat(file);
      return fail('exists');
    } catch (e) {
      if (errCode(e) !== 'ENOENT') return fail(errCode(e) === 'EACCES' || errCode(e) === 'EPERM' ? 'permission-denied' : 'unavailable');
    }

    for (const [i, d] of draft.documents.entries()) {
      if (!(await checkDocument(realRoot, target.dirPath, d.path))) return fail('invalid-document', `「${d.path.slice(0, 120)}」は、このフォルダ内に実在する通常のMarkdownファイルではないため登録できません。`, { pointer: `documents[${i}].path` });
    }

    const rendered = renderAndwMd(draft);
    if (!rendered.ok) return fail('invalid-definition', rendered.message);
    const bytes = Buffer.from(rendered.text, 'utf8');
    if (bytes.length > MAX_SETUP_FILE_BYTES) return fail('invalid-definition', '生成するANDW.mdが大きすぎます。');
    const hash = sha256Hex(bytes);

    this.revokeWindow(ctx.webContentsId); // a newer preview replaces the older one of this window
    if ([...this.live.values()].filter((p) => p.windowId === ctx.webContentsId).length >= MAX_LIVE_TOKENS_PER_WINDOW) return fail('invalid-request');
    const token = this.newToken();
    const expiresAt = this.now() + this.ttlMs;
    this.live.set(token, { windowId: ctx.webContentsId, rootId: ctx.rootId, targetId: r.targetId, realRoot, dirRel: target.dirPath, realDir: route.realDir, file, bytes, sha256: hash, fingerprint: target.fingerprint, kind: draft.kind, docs: draft.documents.map((d) => d.path), expiresAt });
    return { ok: true, preview: { token, absolutePath: file, fileName: 'ANDW.md', text: rendered.text, sha256: hash, byteLength: bytes.length, kind: draft.kind, name: draft.name, ...(draft.id ? { id: draft.id } : {}), documentCount: draft.documents.length, expiresAt: new Date(expiresAt).toISOString() } };
  }

  async commit(ctx: SetupContext, request: unknown): Promise<SetupCommitResult> {
    if (!this.supported) return fail('unsupported-os'); // also stops a token issued earlier
    if (typeof request !== 'object' || request === null) return fail('invalid-request');
    const r = request as Partial<SetupCommitRequest>;
    if (typeof r.token !== 'string' || !TOKEN.test(r.token) || typeof r.sha256 !== 'string' || !SHA256.test(r.sha256)) return fail('invalid-request');
    const pending = this.live.get(r.token);
    if (!pending) {
      const why = this.spent.get(r.token);
      return fail(why === 'used' ? 'token-used' : why === 'expired' ? 'token-expired' : 'token-invalid');
    }
    // Another window / folder cannot use (nor burn) this token.
    if (pending.windowId !== ctx.webContentsId || pending.rootId !== ctx.rootId) return fail('token-mismatch');
    // From here on the token is consumed by this attempt, whatever the outcome: every failure after this point needs a new preview.
    this.live.delete(r.token);
    this.spent.set(r.token, 'used');
    if (!ctx.realRoot || !same(ctx.realRoot, pending.realRoot)) return fail('unknown-root');
    if (!ctx.isCurrent()) return fail('root-switched');
    if (this.now() > pending.expiresAt) {
      this.spent.set(r.token, 'expired');
      return fail('token-expired');
    }
    if (r.sha256 !== pending.sha256 || sha256Hex(pending.bytes) !== pending.sha256) return fail('token-mismatch', '確認した内容と、書き込む内容が一致しないため、作成しませんでした。');

    const state: CreateState = { phase: 'before', file: pending.file };
    // Creations are serialized: two commits never pin / create at the same time (also keeps a watcher suspension and a creation from interleaving).
    const task = this.chain.then(() => this.createFile({ ...ctx, realRoot: pending.realRoot }, pending, state));
    this.chain = task.then(() => undefined, () => undefined);
    try {
      return await task;
    } catch {
      return unexpected(state);
    }
  }

  /** The watcher of the destination is suspended only for the rare case that the folder itself has to be pinned. A failure to resume never changes a finished creation. */
  private async withQuiesce(ctx: SetupContext, work: () => Promise<SetupCommitResult>): Promise<SetupCommitResult> {
    if (!ctx.quiesce) return work();
    let done: SetupCommitResult | null = null;
    try {
      return await ctx.quiesce(async () => (done = await work()));
    } catch (e) {
      const finished = done as SetupCommitResult | null;
      if (!finished) throw e; // it never got as far as the creation (e.g. the watcher could not be suspended): the caller reports "not created"
      const warning = 'フォルダの変更監視を再開できませんでした。画面の「再読込」で最新の状態にしてください。';
      return finished.ok ? { ...finished, warnings: [...(finished.warnings ?? []), warning] } : finished;
    }
  }

  private async createFile(ctx: SetupContext & { realRoot: string }, p: Pending, state: CreateState): Promise<SetupCommitResult> {
    // 1. The state is exactly what the preview saw (definitions, registering Workspace, referenced path) and still creatable.
    const fresh = await this.freshTarget(ctx, p.targetId);
    if (!fresh.ok) return fail(fresh.code === 'target-not-found' ? 'stale' : fresh.code);
    if (fresh.target.fingerprint !== p.fingerprint || fresh.target.dirPath !== p.dirRel) return fail('stale');
    for (const d of p.docs) if (!(await checkDocument(p.realRoot, p.dirRel, d))) return fail('stale', '登録する文書が、確認した後に変更・削除されたため、作成しませんでした。');

    // 2. Route check, then pin, then the route check again (the only window left is closed by the pin).
    const route = await checkRoute(p.realRoot, p.dirRel);
    if (!route.ok) return fail(route.code);
    if (!same(route.realDir, p.realDir)) return fail('unsafe-path');
    await this.hooks.afterRouteCheck?.(route.realDir);

    if (this.unsafeUnpinned) {
      // test seam only: same shape as production (an empty folder is the only case that suspends the watcher), without a real pin
      const run = async () => {
        const plain = await plainFolderHandle(route.realDir);
        return plain.ok ? this.createPinned(ctx, p, state, plain.pin) : pinFailure(plain.problem);
      };
      const entries = await fs.readdir(route.realDir, { withFileTypes: true }).catch(() => []);
      const hasEntry = entries.some((d) => !d.isSymbolicLink() && d.name.toLowerCase() !== ANDW_FILE_NAME.toLowerCase());
      return hasEntry ? run() : this.withQuiesce(ctx, run);
    }
    const viaChild = await pinThroughChild(route.realDir, this.pinDelay);
    if (viaChild.ok) return this.createPinned(ctx, p, state, viaChild.pin);
    if (!('empty' in viaChild)) return pinFailure(viaChild.problem);
    // An empty folder: the folder itself has to be pinned, which cannot coexist with the folder watcher's own handle: suspend it for this creation only.
    return this.withQuiesce(ctx, async () => {
      const own = await pinFolderItself(route.realDir, this.pinDelay);
      return own.ok ? this.createPinned(ctx, p, state, own.pin) : pinFailure(own.problem);
    });
  }

  /** Everything after the pin is held: re-check the route and the pinned entry, create ANDW.md exclusively, read it back. */
  private async createPinned(ctx: SetupContext & { realRoot: string }, p: Pending, state: CreateState, pin: Pin): Promise<SetupCommitResult> {
    try {
      await this.hooks.afterPin?.(p.realDir);
      const again = await checkRoute(p.realRoot, p.dirRel);
      if (!again.ok) return fail(again.code);
      if (!same(again.realDir, p.realDir)) return fail('unsafe-path');
      // the pinned handle really is the entry (child) / folder the route leads to
      const pinnedPath = pin.isFolder ? again.realDir : pin.target;
      if (!pin.isFolder && !same(path.dirname(pin.target), again.realDir)) return fail('unsafe-path');
      const [held, onDisk] = await Promise.all([pin.handle.stat({ bigint: true }), fs.lstat(pinnedPath, { bigint: true })]);
      if (onDisk.isSymbolicLink() || held.isFile() !== onDisk.isFile() || (held.ino !== 0n && idOf(held) !== idOf(onDisk))) return fail('unsafe-path');
      if (pin.isFolder && !held.isDirectory()) return fail('unsafe-path');

      const file = path.join(again.realDir, ANDW_FILE_NAME);
      if (!same(file, p.file)) return fail('unsafe-path');
      try {
        await fs.lstat(file);
        return fail('exists');
      } catch (e) {
        if (errCode(e) !== 'ENOENT') return fail(errCode(e) === 'EACCES' || errCode(e) === 'EPERM' ? 'permission-denied' : 'unavailable');
      }
      await this.hooks.beforeCreate?.(file);

      // 3. Exclusive creation: if anything named ANDW.md exists (even created a moment ago by someone else) this fails and nothing is touched.
      if (!ctx.isCurrent()) return fail('root-switched');
      let handle: fs.FileHandle;
      state.phase = 'opening';
      try {
        handle = await (this.hooks.open ? this.hooks.open(file) : fs.open(file, 'wx', 0o666));
      } catch (e) {
        const code = errCode(e);
        if (code === 'EEXIST') return fail('exists');
        if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return fail('permission-denied');
        if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') return fail('write-failed', 'ANDW.mdを作成できませんでした。ANDW.mdは作られていません。', { created: false });
        // Anything else: the open may or may not have created the file. Never claim either.
        return fail('write-failed', '結果不明です。ANDW.mdの作成中にエラーが発生し、作られたかどうかを確認できませんでした。対象のフォルダのANDW.mdを確認してください（自動では何も削除していません）。', { created: 'unknown', path: file });
      }
      state.phase = 'opened';
      try {
        if (this.hooks.write) await this.hooks.write(handle, p.bytes);
        else {
          const { bytesWritten } = await handle.write(p.bytes, 0, p.bytes.length, 0);
          if (bytesWritten !== p.bytes.length) throw new Error('short write');
        }
        await handle.sync();
      } catch {
        await handle.close().catch(() => undefined);
        // Not deleted: whatever is there is reported, never removed behind the user's back.
        return fail('write-failed', 'ANDW.mdの書き込みの途中でエラーが発生しました。作られたANDW.mdは内容が不完全な可能性があります。自動では削除していません。内容を確認して、不要なら削除してください。', { created: true, path: file });
      }
      try {
        await handle.close();
        await this.hooks.afterWrite?.(file);
      } catch {
        return fail('write-failed', 'ANDW.mdを作成しましたが、書き込み後の処理でエラーが発生し、内容を確認できませんでした。作られたANDW.mdは自動では削除していません。内容を確認してください。', { created: true, path: file });
      }

      // 4. Read it back: same bytes, still a regular file in the expected place, valid ANDW.md.
      return await this.verify(file, again.realDir, p);
    } finally {
      await pin.handle.close().catch(() => undefined);
    }
  }

  private async verify(file: string, realDir: string, p: Pending): Promise<SetupCommitResult> {
    const problem = (message: string): SetupCommitResult => fail('verify-failed', `${message} 作られたANDW.mdは自動では削除していません。内容を確認してください。`, { created: true, path: file });
    try {
      const st = await fs.lstat(file);
      if (st.isSymbolicLink() || !st.isFile()) return problem('作成したANDW.mdが通常のファイルではありません。');
      if (!same(await fs.realpath(file), path.join(realDir, ANDW_FILE_NAME))) return problem('作成したANDW.mdの場所が、確認した保存先と一致しません。');
      const back = await fs.readFile(file);
      if (!back.equals(p.bytes) || sha256Hex(back) !== p.sha256) return problem('書き込んだ内容が、確認した内容と一致しません。');
      const parsed = parseAndwDefinition(back.toString('utf8'));
      if (parsed.status !== 'valid' || parsed.definition.type !== p.kind) return problem('作成したANDW.mdを、ANDW.md v1として再検証できませんでした。');
    } catch {
      return problem('作成したANDW.mdを読み直せませんでした。');
    }
    return { ok: true, path: file, sha256: p.sha256, size: p.bytes.length, kind: p.kind, snapshot: null };
  }
}
