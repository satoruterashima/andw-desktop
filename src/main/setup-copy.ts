/**
 * Resolves and validates a setup target, then builds the instruction text. Read-only; no Electron imports
 * (integration-tested). The clipboard write itself is injected (`write`) so the gate in front of it can be tested.
 *
 * The renderer only names a target by id and says what it was showing. Everything else is read again here, from the folder the main
 * process itself opened: if ANYTHING the screen showed differs from the fresh read (state, kind, folder, definition path, or the
 * definition bytes / registering Workspace definition via the fingerprint), nothing is copied.
 */
import { loadRoot } from './load-root';
import { MAX_SETUP_TARGETS, type SetupStatus, type SetupTarget, type RootKind } from '../shared/model';
import type { CopySetupResult, SetupExpectation } from '../shared/ipc';
import { buildSetupPrompt, SETUP_MODE_BY_STATUS, type SetupMode } from '../shared/setup-prompt';

export type CopySetupErrorCode = Extract<CopySetupResult, { ok: false }>['code'];
export type PrepareSetupResult =
  | { ok: true; mode: SetupMode; text: string; target: SetupTarget }
  | { ok: false; code: CopySetupErrorCode; message: string; status?: SetupStatus; changed?: string[] };

const TARGET_ID = /^(?:root|project:[a-z0-9](?:[a-z0-9-]{0,126}[a-z0-9])?)$/;
const STATUSES = new Set<SetupStatus>(['configured', 'unconfigured', 'needs-review', 'unavailable']);
const KINDS = new Set<RootKind>(['workspace', 'project', 'quick']);
const FINGERPRINT = /^[0-9a-f]{64}$/;

export const isSetupTargetId = (value: unknown): value is string => typeof value === 'string' && value.length <= 140 && TARGET_ID.test(value);
export const isSetupStatus = (value: unknown): value is SetupStatus => typeof value === 'string' && STATUSES.has(value as SetupStatus);

/** Strict shape check of the untrusted expectation sent by the renderer. */
export function parseExpectation(value: unknown): SetupExpectation | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!isSetupStatus(v.status) || typeof v.kind !== 'string' || !KINDS.has(v.kind as RootKind)) return null;
  if (typeof v.dirPath !== 'string' || v.dirPath.length > 2048 || typeof v.definitionPath !== 'string' || v.definitionPath.length > 2048) return null;
  if (typeof v.fingerprint !== 'string' || !FINGERPRINT.test(v.fingerprint)) return null;
  return { status: v.status, kind: v.kind as RootKind, dirPath: v.dirPath, definitionPath: v.definitionPath, fingerprint: v.fingerprint };
}

const STALE_MESSAGE = '画面の表示後にANDW.mdの設定が変わったため、コピーしていません。表示を更新しました。もう一度確認してください。';

export async function prepareSetupInstructions(realRoot: string | undefined, rootId: string, targetId: unknown, expectedInput: unknown): Promise<PrepareSetupResult> {
  if (!realRoot) return { ok: false, code: 'unknown-root', message: 'このフォルダは開かれていません。フォルダを開き直してください。' };
  const expected = parseExpectation(expectedInput);
  if (!isSetupTargetId(targetId) || !expected) return { ok: false, code: 'invalid-target', message: '対象の指定が正しくありません。' };

  const fresh = await loadRoot({ rootId, realRoot, definitionsOnly: true });
  const target = fresh.setupTargets.find((t) => t.targetId === targetId);
  if (!target) return { ok: false, code: 'target-not-found', message: '対象が見つかりません（定義から外れたか、フォルダが変更されました）。最新の状態を確認してください。' };
  if (target.status === 'unavailable') return { ok: false, code: 'unavailable', message: target.reason ?? 'この対象は参照できないため、指示をコピーできません。', status: target.status };
  const changed: string[] = [];
  if (target.status !== expected.status) changed.push('状態');
  if (target.kind !== expected.kind) changed.push('種別');
  if (target.dirPath !== expected.dirPath) changed.push('フォルダ');
  if (target.definitionPath !== expected.definitionPath) changed.push('ANDW.mdの場所');
  if (target.fingerprint !== expected.fingerprint && changed.length === 0) changed.push('ANDW.mdの内容');
  if (changed.length > 0) return { ok: false, code: 'stale', message: `${STALE_MESSAGE}（変わった点: ${changed.join('・')}）`, status: target.status, changed };
  const mode = SETUP_MODE_BY_STATUS[target.status];
  if (!mode) return { ok: false, code: 'unavailable', message: 'この状態では指示をコピーできません。', status: target.status };
  const projectIds = target.kind === 'workspace' ? fresh.setupTargets.filter((t) => t.targetId !== 'root').map((t) => t.targetId.slice('project:'.length)).slice(0, MAX_SETUP_TARGETS) : undefined;
  let text: string;
  try {
    text = buildSetupPrompt(mode, { kind: target.kind, name: target.name, dirPath: target.dirPath, definitionPath: target.definitionPath, ...(projectIds ? { projectIds } : {}) });
  } catch {
    // a path that is not a safe root-relative path is refused: the instructions are never built from a rewritten path
    return { ok: false, code: 'invalid-target', message: '対象のパスが安全な形式ではないため、指示をコピーできません。' };
  }
  return { ok: true, mode, text, target };
}

export interface GuardedCopyArgs {
  rootId: string;
  realRoot: string | undefined;
  targetId: unknown;
  expected: unknown;
  /**
   * True only while `rootId` is the folder currently shown by the window that asked. Checked BEFORE the (asynchronous) preparation and again
   * IMMEDIATELY before the clipboard write, with no await in between, so a folder switch during the preparation can never reach the clipboard.
   */
  isCurrent(): boolean;
  /** The clipboard write. A throw means "not copied". */
  write(text: string): void;
  /** Injection point for tests (a controllable, suspended preparation). */
  prepare?: typeof prepareSetupInstructions;
}

const SWITCHED: CopySetupResult = { ok: false, code: 'unknown-root', message: 'フォルダが切り替わったため、コピーしていません。' };

export async function copySetupGuarded(a: GuardedCopyArgs): Promise<CopySetupResult> {
  if (!a.isCurrent()) return SWITCHED;
  try {
    const prepared = await (a.prepare ?? prepareSetupInstructions)(a.realRoot, a.rootId, a.targetId, a.expected);
    if (!prepared.ok) return prepared;
    if (!a.isCurrent()) return SWITCHED; // the folder was switched while we were reading: the old folder's text must not be copied
    a.write(prepared.text);
    return { ok: true, mode: prepared.mode };
  } catch {
    return { ok: false, code: 'copy-failed', message: 'コピーできませんでした。' };
  }
}
