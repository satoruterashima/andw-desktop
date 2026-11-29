/**
 * Adding documents to an EXISTING ANDW.md (ADR-049). No Electron imports (integration-tested).
 *
 * A separate authority from `setup-create.ts` (which can never touch an existing file): this one may change exactly ONE existing file - the
 * ANDW.md that main itself resolves from (rootId, targetId) - by appending entries to its `documents`, after the user saw the exact edit and
 * pressed the confirm button.
 *
 *   prepare  read-only. Re-reads the folder, checks the target (a configured Project: never a Workspace), that each document belongs to exactly this
 *            Project, is a real regular .md and is not registered yet, reads the ANDW.md bytes, computes the insert-only edit (`setup-add` in shared)
 *            and verifies it by parsing it back. Returns a preview with a one-time token bound to window, folder, target, destination, the SHA-256
 *            of the ORIGINAL bytes and of the exact new bytes. Writes nothing (not even a temp file).
 *   commit   the token is consumed by the first attempt. Re-checks everything, then:
 *              1. route check, PIN of the destination folder (same Windows pin as the creation), route check again
 *              2. the ANDW.md is read again: its bytes must hash like the original that was shown
 *              3. a BACKUP of the original is written into the app's own data folder (never into the user's folder), read back and hashed
 *              4. the new bytes are written to a temp file in the same folder (exclusive create), flushed, read back and hashed; its access rights
 *                 must equal the original's
 *              5. the ANDW.md is read once more; changed -> temp removed, nothing replaced
 *              6. rename temp -> ANDW.md (atomic replace on one volume); failure -> temp removed, ANDW.md untouched
 *              7. read back: the bytes, the file kind and the parsed definition must be exactly what was previewed
 *            Residual (accepted, like the document restore): another program may still change the file between step 5 and 6 - the window the platform
 *            allows; the backup of the previous version stays.
 */
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ANDW_FILE_NAME, parseAndwDefinition } from '../shared/andw-definition';
import type { RootSnapshot, SetupTarget } from '../shared/model';
import type { SetupAddCommitRequest, SetupAddCommitResult, SetupAddErrorCode, SetupAddPrepareRequest, SetupAddPrepareResult } from '../shared/ipc';
import { MAX_DEFINITION_BYTES, addDocumentsToDefinition, checkAddDocuments, resolveDocumentOwner } from '../shared/setup-add';
import { isSetupCreateSupported, type SetupDraftDocument } from '../shared/setup-create';
import { joinRelative } from '../shared/relative-path';
import { inspectProtection, sameProtection, type InspectProtection } from './file-protection';
import { loadRoot } from './load-root';
import { rootKeyOf } from './metadata-store';
import { docKeyOf } from './snapshot-store';
import { isSetupTargetId, parseExpectation } from './setup-copy';
import { PIN_RETRY_DELAY_MS, TOKEN_TTL_MS, checkDocument, checkRoute, errCode, idOf, pinThroughChild, plainFolderHandle, same, sha256Hex, type Pin, type SetupContext } from './setup-create';

const MAX_LIVE_TOKENS_PER_WINDOW = 4;
const MAX_SPENT_MEMORY = 128;
const KEEP_BACKUPS = 50;
const BACKUP_NAME = /^\d{8}T\d{9}Z-[0-9a-f]{12}-ANDW\.md\.bak$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const SHA256 = /^[0-9a-f]{64}$/;

const MESSAGES: Record<SetupAddErrorCode, string> = {
  'unknown-root': 'このフォルダは開かれていません。フォルダを開き直してください。',
  'root-switched': 'フォルダが切り替わったため、ANDW.mdを変更しませんでした。',
  'unsupported-os': 'このOSでは、既存のANDW.mdのアプリ内編集に未対応です（保存先フォルダを安全に固定できるのはWindowsのみ）。何も書き込んでいません。ANDW.mdを直接編集してください。',
  'invalid-request': '追加の指定が正しくありません。',
  'invalid-document': '文書の指定に問題があります。',
  duplicate: '選んだ文書が、既にANDW.mdに登録されています（IDまたはパスの重複）。何も書き込んでいません。',
  'target-not-found': '対象が見つかりません（定義から外れたか、フォルダが変更されました）。最新の状態を確認してください。',
  unavailable: '追加先のフォルダを参照できないため、追加できません。',
  'not-editable': '追加先のANDW.mdは、文書を追加できる状態（有効なProject）ではありません。',
  'wrong-owner': 'この文書は、選ばれたProjectに属していないため追加できません。',
  stale: '確認した後に状態が変わったため、ANDW.mdを変更しませんでした。表示を更新しました。もう一度確認してください。',
  'unsafe-path': '保存先までの経路にリンク（シンボリックリンク・ジャンクション）があるか、経路・ファイルの種類が変わったため、安全に変更できません。何も書き込んでいません。',
  'pin-failed': '保存先のフォルダを安全に固定できなかったため、変更しませんでした。何も書き込んでいません。もう一度確認できます。',
  'unsupported-format': 'このANDW.mdは、書式を変えずに安全に追記できる形ではありません。',
  'too-large': '追記後のANDW.mdが大きすぎるため、変更しませんでした。',
  'token-invalid': '確認の有効期限が切れたか、無効です。もう一度、内容を確認してください。何も書き込んでいません。',
  'token-used': 'この確認は既に使われました。もう一度、内容を確認してください。',
  'token-expired': '確認の有効期限（10分）が切れました。もう一度、内容を確認してください。何も書き込んでいません。',
  'token-mismatch': 'この確認は、このウィンドウ・フォルダ・対象のものではありません。何も書き込んでいません。',
  'permission-denied': 'ANDW.mdまたはそのフォルダへの書き込み権限がない（または他のプログラムが使用中の）ため、変更できませんでした。ANDW.mdは元のままです。',
  'backup-failed': '変更前のANDW.mdの控えを保存できなかったため、変更しませんでした。ANDW.mdは元のままです。',
  'permissions-differ': '新しいファイルのアクセス権が元のANDW.mdと一致しないため、変更しませんでした。ANDW.mdは元のままです。',
  'write-failed': 'ANDW.mdを変更できませんでした。',
  'verify-failed': 'ANDW.mdを変更しましたが、内容の確認に失敗しました。',
};

type Fail = Extract<SetupAddCommitResult, { ok: false }>;
const fail = (code: SetupAddErrorCode, message?: string, extra: { pointer?: string; changed?: boolean | 'unknown'; backup?: { file: string }; path?: string; diagnostic?: string } = {}): Fail & { pointer?: string } => ({ ok: false, code, message: message ?? MESSAGES[code], changed: false, ...extra });

export interface SetupAddHooks {
  afterRouteCheck?(realDir: string): Promise<void> | void;
  afterPin?(realDir: string): Promise<void> | void;
  afterBackup?(file: string): Promise<void> | void;
  /** After the final read of ANDW.md, immediately before the swap. */
  beforeSwap?(file: string): Promise<void> | void;
  /** Replaces the write of the new bytes into the temp file (to simulate a disk error / a partial write). */
  write?(handle: fs.FileHandle, bytes: Buffer): Promise<void>;
  /** Replaces the rename temp -> ANDW.md (to simulate a failing swap). */
  rename?(from: string, to: string): Promise<void>;
  afterSwap?(file: string): Promise<void> | void;
}
export interface SetupAddOptions {
  backupDir: string;
  now?: () => number;
  ttlMs?: number;
  token?: () => string;
  hooks?: SetupAddHooks;
  platform?: () => string;
  /** TEST SEAM ONLY (constructor only, never reachable from the renderer): lets hosts that cannot pin the folder run the rest of the flow. */
  unsafeUnpinnedForTests?: boolean;
  pinRetryDelayMs?: number;
  inspect?: InspectProtection;
  rand?: () => string;
}

interface Pending {
  windowId: number;
  rootId: string;
  targetId: string;
  realRoot: string;
  dirRel: string;
  realDir: string;
  file: string;
  docs: SetupDraftDocument[];
  projectId: string;
  originalBytes: Buffer;
  originalSha: string;
  newBytes: Buffer;
  newSha: string;
  fingerprint: string;
  expiresAt: number;
}
interface State {
  phase: 'before' | 'swapping' | 'swapped';
  file: string;
  backup?: { file: string };
}

export class SetupAddService {
  private chain: Promise<void> = Promise.resolve();
  private readonly live = new Map<string, Pending>();
  private readonly spent = new Map<string, 'used' | 'expired' | 'revoked'>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly newToken: () => string;
  private readonly hooks: SetupAddHooks;
  private readonly platform: () => string;
  private readonly unsafeUnpinned: boolean;
  private readonly pinDelay: number;
  private readonly inspect: InspectProtection;
  private readonly rand: () => string;
  private readonly backupDir: string;

  constructor(options: SetupAddOptions) {
    this.backupDir = options.backupDir;
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? TOKEN_TTL_MS;
    this.newToken = options.token ?? (() => randomBytes(32).toString('base64url'));
    this.hooks = options.hooks ?? {};
    this.platform = options.platform ?? (() => process.platform);
    this.unsafeUnpinned = options.unsafeUnpinnedForTests === true;
    this.pinDelay = options.pinRetryDelayMs ?? PIN_RETRY_DELAY_MS;
    this.inspect = options.inspect ?? inspectProtection;
    this.rand = options.rand ?? (() => randomBytes(4).toString('hex'));
  }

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
  revokeWindow(windowId: number): void {
    for (const [token, p] of this.live) if (p.windowId === windowId) this.spend(token, 'revoked');
  }
  cancel(windowId: number, token: unknown): void {
    if (typeof token !== 'string') return;
    const p = this.live.get(token);
    if (p && p.windowId === windowId) this.spend(token, 'revoked');
  }

  /** Re-reads the definitions and returns the target when it is still an editable (configured Project) target. */
  private async freshTarget(ctx: SetupContext & { realRoot: string }, targetId: string): Promise<{ ok: true; target: SetupTarget; snapshot: RootSnapshot } | { ok: false; code: SetupAddErrorCode; message?: string }> {
    const snapshot = await loadRoot({ rootId: ctx.rootId, realRoot: ctx.realRoot, definitionsOnly: true });
    const target = snapshot.setupTargets.find((t) => t.targetId === targetId);
    if (!target) return { ok: false, code: 'target-not-found' };
    if (target.status === 'unavailable') return { ok: false, code: 'unavailable' };
    if (target.kind === 'workspace') return { ok: false, code: 'not-editable', message: 'Workspaceには文書を追加しません。文書は、Workspaceに登録されたProjectのANDW.mdに追加します。' };
    if (target.status === 'unconfigured') return { ok: false, code: 'not-editable', message: 'この対象にはANDW.mdがありません。文書の追加ではなく、ANDW.mdの新規作成を使ってください。' };
    if (target.status !== 'configured') return { ok: false, code: 'not-editable', message: `${MESSAGES['not-editable']}（${target.reason ?? '内容の確認が必要です'}）` };
    return { ok: true, target, snapshot };
  }

  /** Every document belongs to exactly this Project and is a real regular .md with no link on the way. */
  private async checkDocs(realRoot: string, snapshot: RootSnapshot, target: SetupTarget, docs: SetupDraftDocument[]): Promise<{ ok: true } | { ok: false; code: SetupAddErrorCode; message: string; pointer?: string }> {
    for (const [i, d] of docs.entries()) {
      const owner = resolveDocumentOwner(snapshot, joinRelative(target.dirPath, d.path));
      if (!owner.ok || owner.target.targetId !== target.targetId) return { ok: false, code: 'wrong-owner', message: owner.ok ? MESSAGES['wrong-owner'] : owner.message, pointer: `documents[${i}].path` };
      if (!(await checkDocument(realRoot, target.dirPath, d.path))) return { ok: false, code: 'invalid-document', message: `「${d.path.slice(0, 120)}」は、このフォルダ内に実在する通常のMarkdownファイルではないため登録できません。`, pointer: `documents[${i}].path` };
    }
    return { ok: true };
  }

  /** The ANDW.md as it is on disk: a regular file (no link), at the expected real place, within the size limit, valid UTF-8. */
  private async readDefinition(file: string, realDir: string): Promise<{ ok: true; bytes: Buffer } | { ok: false; code: SetupAddErrorCode; message?: string }> {
    try {
      const st = await fs.lstat(file);
      if (st.isSymbolicLink() || !st.isFile()) return { ok: false, code: 'unsafe-path' };
      if (!same(await fs.realpath(file), path.join(realDir, ANDW_FILE_NAME))) return { ok: false, code: 'unsafe-path' };
      if (st.size > MAX_DEFINITION_BYTES) return { ok: false, code: 'too-large', message: 'ANDW.mdが大きすぎます（1MBまで）。' };
      const bytes = await fs.readFile(file);
      if (bytes.length > MAX_DEFINITION_BYTES) return { ok: false, code: 'too-large', message: 'ANDW.mdが大きすぎます（1MBまで）。' };
      return { ok: true, bytes };
    } catch (e) {
      const c = errCode(e);
      return { ok: false, code: c === 'ENOENT' ? 'stale' : c === 'EACCES' || c === 'EPERM' ? 'permission-denied' : 'unavailable' };
    }
  }

  async prepare(ctx: SetupContext, request: unknown): Promise<SetupAddPrepareResult> {
    const realRoot = ctx.realRoot;
    if (!this.supported) return fail('unsupported-os');
    if (!realRoot) return fail('unknown-root');
    if (!ctx.isCurrent()) return fail('root-switched');
    if (typeof request !== 'object' || request === null) return fail('invalid-request');
    const r = request as Partial<SetupAddPrepareRequest>;
    const expected = parseExpectation(r.expected);
    if (!isSetupTargetId(r.targetId) || !expected) return fail('invalid-request');
    const checked = checkAddDocuments(r.draft);
    if (!checked.ok) return fail('invalid-document', checked.message, checked.pointer ? { pointer: checked.pointer } : {});
    const docs = checked.documents;

    const fresh = await this.freshTarget({ ...ctx, realRoot }, r.targetId);
    if (!fresh.ok) return fail(fresh.code, fresh.message);
    const { target, snapshot } = fresh;
    if (target.status !== expected.status || target.kind !== expected.kind || target.dirPath !== expected.dirPath || target.definitionPath !== expected.definitionPath || target.fingerprint !== expected.fingerprint) return fail('stale');

    const owned = await this.checkDocs(realRoot, snapshot, target, docs);
    if (!owned.ok) return fail(owned.code, owned.message, owned.pointer ? { pointer: owned.pointer } : {});

    const route = await checkRoute(realRoot, target.dirPath);
    if (!route.ok) return fail(route.code === 'unavailable' ? 'unavailable' : 'unsafe-path');
    const file = path.join(route.realDir, ANDW_FILE_NAME);
    const read = await this.readDefinition(file, route.realDir);
    if (!read.ok) return fail(read.code, read.message);
    const originalBytes = read.bytes;
    const text = originalBytes.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(originalBytes)) return fail('unsupported-format', 'このANDW.mdはUTF-8として読み取れない部分があるため、自動では編集しません。何も書き込んでいません。');
    const parsed = parseAndwDefinition(text);
    if (parsed.status !== 'valid' || parsed.definition.type !== 'project') return fail('not-editable');
    const def = parsed.definition;
    if (target.targetId !== 'root' && target.targetId !== `project:${def.id}`) return fail('stale');
    for (const d of docs) {
      if (def.documents.some((e) => e.id === d.id)) return fail('duplicate', `文書ID「${d.id}」は、既にANDW.mdに登録されています。別のIDにしてください。何も書き込んでいません。`);
      if (def.documents.some((e) => e.path !== null && e.path.toLowerCase() === d.path.toLowerCase())) return fail('duplicate', `「${d.path}」は、既にANDW.mdに登録されています。何も書き込んでいません。`);
    }

    const edit = addDocumentsToDefinition(text, docs);
    if (!edit.ok) return fail(edit.code === 'too-large' ? 'too-large' : edit.code === 'unsupported-format' ? 'unsupported-format' : 'invalid-document', edit.message);
    const newBytes = Buffer.from(edit.text, 'utf8');
    const originalSha = sha256Hex(originalBytes);
    const newSha = sha256Hex(newBytes);

    this.revokeWindow(ctx.webContentsId); // a newer preview replaces the older one of this window
    if ([...this.live.values()].filter((p) => p.windowId === ctx.webContentsId).length >= MAX_LIVE_TOKENS_PER_WINDOW) return fail('invalid-request');
    const token = this.newToken();
    const expiresAt = this.now() + this.ttlMs;
    this.live.set(token, { windowId: ctx.webContentsId, rootId: ctx.rootId, targetId: r.targetId, realRoot, dirRel: target.dirPath, realDir: route.realDir, file, docs, projectId: def.id, originalBytes, originalSha, newBytes, newSha, fingerprint: target.fingerprint, expiresAt });
    return {
      ok: true,
      preview: {
        token,
        absolutePath: file,
        fileName: 'ANDW.md',
        projectId: def.id,
        projectName: def.name,
        existingDocumentCount: def.documents.length,
        addedDocuments: docs,
        originalSha256: originalSha,
        originalByteLength: originalBytes.length,
        text: edit.text,
        sha256: newSha,
        byteLength: newBytes.length,
        diff: { line: edit.line, removed: edit.removed, added: edit.added },
        backupLocation: this.backupLeaf(realRoot, target.dirPath),
        expiresAt: new Date(expiresAt).toISOString(),
      },
    };
  }

  private backupLeaf(realRoot: string, dirRel: string): string {
    return path.join(this.backupDir, rootKeyOf(realRoot), docKeyOf(joinRelative(dirRel, ANDW_FILE_NAME)));
  }

  async commit(ctx: SetupContext, request: unknown): Promise<SetupAddCommitResult> {
    if (!this.supported) return fail('unsupported-os'); // also stops a token issued earlier
    if (typeof request !== 'object' || request === null) return fail('invalid-request');
    const r = request as Partial<SetupAddCommitRequest>;
    if (typeof r.token !== 'string' || !TOKEN.test(r.token) || typeof r.sha256 !== 'string' || !SHA256.test(r.sha256) || typeof r.originalSha256 !== 'string' || !SHA256.test(r.originalSha256)) return fail('invalid-request');
    const pending = this.live.get(r.token);
    if (!pending) {
      const why = this.spent.get(r.token);
      return fail(why === 'used' ? 'token-used' : why === 'expired' ? 'token-expired' : 'token-invalid');
    }
    if (pending.windowId !== ctx.webContentsId || pending.rootId !== ctx.rootId) return fail('token-mismatch'); // another window / folder can neither use nor burn it
    // From here on the token is consumed by this attempt, whatever the outcome.
    this.live.delete(r.token);
    this.spent.set(r.token, 'used');
    if (!ctx.realRoot || !same(ctx.realRoot, pending.realRoot)) return fail('unknown-root');
    if (!ctx.isCurrent()) return fail('root-switched');
    if (this.now() > pending.expiresAt) {
      this.spent.set(r.token, 'expired');
      return fail('token-expired');
    }
    if (r.sha256 !== pending.newSha || sha256Hex(pending.newBytes) !== pending.newSha || r.originalSha256 !== pending.originalSha || sha256Hex(pending.originalBytes) !== pending.originalSha) return fail('token-mismatch', '確認した内容と、書き込む内容が一致しないため、変更しませんでした。');

    const state: State = { phase: 'before', file: pending.file };
    const task = this.chain.then(() => this.apply({ ...ctx, realRoot: pending.realRoot }, pending, state)); // changes never overlap
    this.chain = task.then(() => undefined, () => undefined);
    try {
      return await task;
    } catch {
      return this.unexpected(state);
    }
  }

  private unexpected(state: State): SetupAddCommitResult {
    const backup = state.backup ? { backup: state.backup } : {};
    if (state.phase === 'swapped') return fail('verify-failed', 'ANDW.mdは変更されましたが、その後の処理で予期しないエラーが発生し、内容を確認できませんでした。ANDW.mdの内容を確認してください。変更前の控えは残してあります。', { changed: true, path: state.file, ...backup });
    if (state.phase === 'swapping') return fail('write-failed', '結果不明です。ANDW.mdが変更されたかどうかを確認できませんでした。ANDW.mdの内容を確認してください。変更前の控えは残してあります。', { changed: 'unknown', path: state.file, ...backup });
    return fail('write-failed', 'ANDW.mdの変更の準備中に予期しないエラーが発生しました。ANDW.mdは元のままです。', { changed: false, ...backup });
  }

  private async apply(ctx: SetupContext & { realRoot: string }, p: Pending, state: State): Promise<SetupAddCommitResult> {
    // 1. Exactly what the preview saw, and still editable.
    const fresh = await this.freshTarget(ctx, p.targetId);
    if (!fresh.ok) return fail(fresh.code === 'target-not-found' ? 'stale' : fresh.code, fresh.message);
    if (fresh.target.fingerprint !== p.fingerprint || fresh.target.dirPath !== p.dirRel) return fail('stale');
    const owned = await this.checkDocs(p.realRoot, fresh.snapshot, fresh.target, p.docs);
    if (!owned.ok) return fail('stale', '追加する文書が、確認した後に変更・削除・移動されたため、ANDW.mdを変更しませんでした。');

    // 2. Route, pin, route again.
    const route = await checkRoute(p.realRoot, p.dirRel);
    if (!route.ok) return fail(route.code === 'unavailable' ? 'unavailable' : 'unsafe-path');
    if (!same(route.realDir, p.realDir)) return fail('unsafe-path');
    await this.hooks.afterRouteCheck?.(route.realDir);
    let pin: Pin;
    if (this.unsafeUnpinned) {
      const plain = await plainFolderHandle(route.realDir);
      if (!plain.ok) return fail('pin-failed', undefined, { diagnostic: plain.problem.code });
      pin = plain.pin;
    } else {
      const via = await pinThroughChild(route.realDir, this.pinDelay);
      if (!via.ok) {
        if ('empty' in via) return fail('pin-failed', undefined, { diagnostic: 'EMPTY' });
        const kind = via.problem.kind;
        return fail('pin-failed', kind === 'busy' ? '保存先のフォルダ内の項目が、他のプログラムが使用中のため、安全に固定できず、変更しませんでした。何も書き込んでいません。そのプログラムを閉じてから、もう一度確認してください。' : undefined, { diagnostic: `${via.problem.code} (フォルダ内の項目)` });
      }
      pin = via.pin;
    }
    try {
      return await this.applyPinned(ctx, p, state, pin);
    } finally {
      await pin.handle.close().catch(() => undefined);
    }
  }

  private async applyPinned(ctx: SetupContext & { realRoot: string }, p: Pending, state: State, pin: Pin): Promise<SetupAddCommitResult> {
    await this.hooks.afterPin?.(p.realDir);
    const again = await checkRoute(p.realRoot, p.dirRel);
    if (!again.ok) return fail(again.code === 'unavailable' ? 'unavailable' : 'unsafe-path');
    if (!same(again.realDir, p.realDir)) return fail('unsafe-path');
    const pinnedPath = pin.isFolder ? again.realDir : pin.target;
    if (!pin.isFolder && !same(path.dirname(pin.target), again.realDir)) return fail('unsafe-path');
    const [held, onDisk] = await Promise.all([pin.handle.stat({ bigint: true }), fs.lstat(pinnedPath, { bigint: true })]);
    if (onDisk.isSymbolicLink() || held.isFile() !== onDisk.isFile() || (held.ino !== 0n && idOf(held) !== idOf(onDisk))) return fail('unsafe-path');
    if (pin.isFolder && !held.isDirectory()) return fail('unsafe-path');

    const file = path.join(again.realDir, ANDW_FILE_NAME);
    if (!same(file, p.file)) return fail('unsafe-path');

    // 3. The ANDW.md must still be the original that was shown.
    const current = await this.readDefinition(file, again.realDir);
    if (!current.ok) return fail(current.code, current.message);
    if (!current.bytes.equals(p.originalBytes) || sha256Hex(current.bytes) !== p.originalSha) return fail('stale', 'ANDW.mdが、確認した後に変更されたため、変更しませんでした。表示を更新しました。もう一度確認してください。');
    let original;
    try {
      original = await this.inspect(file);
    } catch {
      return fail('write-failed', 'ANDW.mdのアクセス権を確認できなかったため、変更しませんでした。ANDW.mdは元のままです。');
    }
    if (original.nlink > 1) return fail('unsafe-path', 'ANDW.mdに別名（ハードリンク）があるため、置き換えると別名と内容がずれます。安全のため変更しませんでした。ANDW.mdを直接編集してください。');
    if (original.uid !== undefined && typeof process.getuid === 'function' && original.uid !== process.getuid()) return fail('permission-denied', 'ANDW.mdの所有者が現在のユーザーではないため、変更しませんでした。');

    // 4. Backup of the original (in the app's own data folder). Nothing of the user's folder has been touched yet.
    const backup = await this.writeBackup(p.realRoot, p.dirRel, p.originalBytes, p.originalSha);
    if (!backup) return fail('backup-failed');
    state.backup = { file: backup.file };
    await this.hooks.afterBackup?.(backup.file);

    // 5. The new bytes next to the ANDW.md (exclusive create: a name somebody else holds is never touched).
    const tmp = await this.createTemp(again.realDir, p.newBytes, original.mode);
    if (!tmp.ok) return fail(tmp.denied ? 'permission-denied' : 'write-failed', tmp.denied ? undefined : 'ANDW.mdの新しい内容を一時ファイルに書き込めませんでした。ANDW.mdは元のままです。', { backup: state.backup });
    const tmpFile = tmp.file;
    const drop = async (): Promise<void> => void (await fs.rm(tmpFile, { force: true }).catch(() => undefined));
    try {
      const fresh = await this.inspect(tmpFile);
      if (!sameProtection(original, fresh)) {
        await drop();
        return fail('permissions-differ', undefined, { backup: state.backup });
      }
    } catch {
      await drop();
      return fail('permissions-differ', '新しいファイルのアクセス権を確認できなかったため、変更しませんでした。ANDW.mdは元のままです。', { backup: state.backup });
    }

    // 6. Last look at the ANDW.md, then the swap immediately.
    try {
      const last = await this.readDefinition(file, again.realDir);
      if (!last.ok || !last.bytes.equals(p.originalBytes)) {
        await drop();
        return fail('stale', 'ANDW.mdが、変更の直前に書き換えられたため、変更しませんでした。ANDW.mdは（他のプログラムによる）最新のままです。もう一度確認してください。', { backup: state.backup });
      }
      if (!ctx.isCurrent()) {
        await drop();
        return fail('root-switched', undefined, { backup: state.backup });
      }
      await this.hooks.beforeSwap?.(file);
      state.phase = 'swapping';
      await (this.hooks.rename ? this.hooks.rename(tmpFile, file) : fs.rename(tmpFile, file));
      state.phase = 'swapped';
    } catch (e) {
      await drop();
      state.phase = 'before';
      // The swap is atomic: a failure normally leaves the original. Say so only after looking.
      const after = await fs.readFile(file).catch(() => null);
      const code = errCode(e);
      const denied = code === 'EACCES' || code === 'EPERM' || code === 'EBUSY';
      if (after && after.equals(p.originalBytes)) return fail(denied ? 'permission-denied' : 'write-failed', denied ? undefined : 'ANDW.mdを置き換えられませんでした。ANDW.mdは元のままです。', { backup: state.backup });
      return fail('write-failed', '結果不明です。ANDW.mdの置き換え中にエラーが発生し、状態を確認できませんでした。ANDW.mdの内容を確認してください。変更前の控えは残してあります。', { changed: 'unknown', path: file, backup: state.backup });
    }

    // 7. Read it back.
    await this.hooks.afterSwap?.(file);
    const problem = (message: string): SetupAddCommitResult => fail('verify-failed', `${message} 変更前の控えは残してあります。ANDW.mdの内容を確認してください。`, { changed: true, path: file, backup: state.backup });
    const back = await this.readDefinition(file, again.realDir);
    if (!back.ok) return problem('変更後のANDW.mdを読み直せませんでした。');
    if (!back.bytes.equals(p.newBytes) || sha256Hex(back.bytes) !== p.newSha) return problem('変更後の内容が、確認した内容と一致しません。');
    const parsed = parseAndwDefinition(back.bytes.toString('utf8'));
    if (parsed.status !== 'valid' || parsed.definition.type !== 'project' || parsed.definition.id !== p.projectId || !p.docs.every((d) => parsed.definition.type === 'project' && parsed.definition.documents.some((e) => e.id === d.id && e.path === d.path && e.role === d.role))) return problem('変更後のANDW.mdを、ANDW.md v1として再検証できませんでした。');
    await this.prune(p.realRoot, p.dirRel, backup.file);
    return { ok: true, path: file, originalSha256: p.originalSha, sha256: p.newSha, size: p.newBytes.length, addedCount: p.docs.length, backup: { file: backup.file, sha256: backup.sha256 }, snapshot: null };
  }

  // ---- files this module creates: the temp file next to ANDW.md, and the backup in the app's data folder --------------------------------

  private async createTemp(dir: string, bytes: Buffer, mode: number | undefined): Promise<{ ok: true; file: string } | { ok: false; denied: boolean }> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = path.join(dir, `.andw-setup-${this.rand()}.tmp`);
      let handle: fs.FileHandle;
      try {
        handle = await fs.open(candidate, 'wx', mode ?? 0o666);
      } catch (e) {
        const c = errCode(e);
        if (c === 'EEXIST') continue; // somebody else's file: not touched, another name
        return { ok: false, denied: c === 'EACCES' || c === 'EPERM' || c === 'EROFS' };
      }
      // From here the file is OURS (created by this call): the only file that may be removed again.
      try {
        if (this.hooks.write) await this.hooks.write(handle, bytes);
        else {
          const { bytesWritten } = await handle.write(bytes, 0, bytes.length, 0);
          if (bytesWritten !== bytes.length) throw new Error('short write');
        }
        await handle.sync();
        await handle.close();
        const back = await fs.readFile(candidate);
        if (!back.equals(bytes)) throw new Error('temp mismatch');
        return { ok: true, file: candidate };
      } catch {
        await handle.close().catch(() => undefined);
        await fs.rm(candidate, { force: true }).catch(() => undefined);
        return { ok: false, denied: false };
      }
    }
    return { ok: false, denied: false };
  }

  private async realDir(p: string): Promise<void> {
    let st = await fs.lstat(p).catch(() => null);
    if (!st) {
      await fs.mkdir(p);
      st = await fs.lstat(p);
    }
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('unsafe backup folder');
  }

  private async writeBackup(realRoot: string, dirRel: string, bytes: Buffer, hash: string): Promise<{ file: string; sha256: string } | null> {
    try {
      const rootDir = path.join(this.backupDir, rootKeyOf(realRoot));
      const leaf = this.backupLeaf(realRoot, dirRel);
      await this.realDir(this.backupDir);
      await this.realDir(rootDir);
      await this.realDir(leaf);
      const stamp = new Date(this.now()).toISOString().replace(/[-:.]/g, '');
      const final = path.join(leaf, `${stamp}-${hash.slice(0, 12)}-ANDW.md.bak`);
      if (await fs.lstat(final).catch(() => null)) return null; // never overwrite a backup
      const tmp = `${final}.tmp-${this.rand()}`;
      await fs.writeFile(tmp, bytes, { flag: 'wx', mode: process.platform === 'win32' ? undefined : 0o600 });
      try {
        await fs.rename(tmp, final);
      } catch (e) {
        await fs.rm(tmp, { force: true }).catch(() => undefined);
        throw e;
      }
      const back = await fs.readFile(final);
      if (sha256Hex(back) !== hash) {
        await fs.rm(final, { force: true }).catch(() => undefined);
        return null;
      }
      return { file: final, sha256: hash };
    } catch {
      return null;
    }
  }

  /** Best effort: only this module's own `.bak` files, oldest first, never the one just written. */
  private async prune(realRoot: string, dirRel: string, keep: string): Promise<void> {
    try {
      const leaf = this.backupLeaf(realRoot, dirRel);
      const names = (await fs.readdir(leaf)).filter((n) => BACKUP_NAME.test(n)).sort();
      for (const n of names.slice(0, Math.max(0, names.length - KEEP_BACKUPS))) {
        const f = path.join(leaf, n);
        if (f === keep) continue;
        const st = await fs.lstat(f).catch(() => null);
        if (st && st.isFile() && !st.isSymbolicLink()) await fs.rm(f, { force: true }).catch(() => undefined);
      }
    } catch {
      // housekeeping only
    }
  }
}
