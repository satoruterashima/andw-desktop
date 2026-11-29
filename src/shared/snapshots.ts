/**
 * Local snapshots — shared vocabulary between the storage (main) and the UI (renderer).
 *
 * A snapshot is a copy of a Markdown document's text taken by ANDW, kept in ANDW's own data folder (never in the user's folder), opt-in per
 * workspace (folder). It works without Git. It is NOT encrypted and it is NOT a complete change log (the file watcher can miss changes, and
 * ANDW only sees a document while the app runs).
 */

export const SNAPSHOT_LIMITS = {
  /** Versions kept per document (observation events; the same text may appear in several). */
  maxVersionsPerDoc: 20,
  /** Distinct stored text per workspace, in bytes. */
  maxBytes: 100 * 1024 * 1024,
  /** One version. Same as the diff view (2 MiB). */
  maxVersionBytes: 2 * 1024 * 1024,
  /** Documents with a snapshot folder per workspace. */
  maxDocs: 2000,
} as const;

export type SnapshotKind = 'auto' | 'manual';

/** One observation of a document's text. Several events can point at the same stored text. */
export interface SnapshotEvent {
  /** Random, 32 hex characters. Only meaningful together with the document it belongs to. */
  id: string;
  /** ISO time the text was observed. Returning to an earlier text creates a NEW event (the time point is kept). */
  at: string;
  kind: SnapshotKind;
  /** Manual versions are pinned: never deleted automatically. */
  pinned: boolean;
  size: number;
  /** SHA-256 of the stored bytes. */
  hash: string;
  /** `broken`: the stored text is missing or fails its checksum — listed, never offered for comparison. */
  status: 'ok' | 'broken';
}

export interface SnapshotUsage {
  docs: number;
  events: number;
  /** Distinct stored texts (identical texts are stored once). */
  blobs: number;
  /** Bytes of the distinct stored texts. */
  bytes: number;
}

export interface SnapshotStatus {
  enabled: boolean;
  enabledAt?: string;
  limits: { maxVersionsPerDoc: number; maxBytes: number; maxVersionBytes: number };
  usage: SnapshotUsage;
  /** Where the data lives (shown to the user). */
  location: string;
  /** An unreadable index was set aside (kept as `*.corrupt-*`) and the document started with an empty history. */
  recovered: boolean;
  /** The latest problem of an automatic save or clean-up (kept in memory until a save completes cleanly or the history is cleared). */
  notice?: SnapshotNotice;
}

export interface SnapshotNotice {
  /** `save-failed`: a version was NOT stored. `cleanup-failed`: the new version is stored, but old versions could not be removed (the limits may be exceeded). */
  kind: 'save-failed' | 'cleanup-failed';
  reason?: SnapshotFailure;
  message: string;
  at: string;
  /** The document the problem was seen with. */
  path?: string;
}

export const CLEANUP_FAILED_MESSAGE =
  '新しい版は保存しましたが、古い版の整理を完了できませんでした（ディスクの空き・権限・ロックを確認してください）。保存容量が上限を超えている可能性があります。既存の版（手動で残した版を含む）は削除・変更していません。原因を解消して文書を更新するか、不要な履歴を「履歴を全て削除」で整理してください。';

export type SnapshotFailure =
  | 'unknown-root'
  | 'invalid-path'
  /** Snapshots are off for this workspace. */
  | 'disabled'
  /** Turning snapshots on needs the user's explicit confirmation (`confirm: true`). */
  | 'confirm-required'
  /** The document cannot be read safely right now (missing, link, outside the folder, locked). */
  | 'unreadable'
  | 'not-text'
  | 'too-large'
  /** The file kept changing while it was read, or looks half-written. */
  | 'unstable'
  /** The workspace limit would be exceeded and only pinned versions could be removed. */
  | 'capacity'
  /** The document already holds the maximum of pinned versions. */
  | 'doc-limit'
  | 'too-many-docs'
  /** The history folder contains a link or something unexpected: nothing was written or removed. */
  | 'unsafe-store'
  | 'write-failed'
  /** A stored text fails its checksum (or length): it is not reused and nothing was changed. */
  | 'blob-corrupt'
  /** What the user confirmed (counts / bytes) no longer matches: look again before deleting. */
  | 'status-changed'
  | 'unsupported';

export const SNAPSHOT_MESSAGES: Record<SnapshotFailure, string> = {
  'unknown-root': 'このフォルダはもう開かれていません。フォルダを開き直してください。',
  'invalid-path': 'この文書のパスはスナップショットに使えません。',
  disabled: 'このフォルダのローカル履歴は有効になっていません。',
  'confirm-required': '有効にするには、保存先・上限・非暗号化についての確認が必要です。',
  unreadable: '文書を安全に読み取れないため、保存しませんでした（削除・移動・リンク・ロックの可能性）。',
  'not-text': '文書がUTF-8のテキストではないため、保存しませんでした。',
  'too-large': '文書が大きすぎるため、保存しませんでした（1版あたり2MiBまで）。',
  unstable: '文書が書き込み中の可能性があるため、保存しませんでした（内容が安定していません）。',
  capacity: '保存容量の上限に達しており、削除できる自動保存の版がないため、新しい版を保存しませんでした（既存の版は削除していません）。',
  'doc-limit': 'この文書の版数が上限に達しており、削除できる自動保存の版がないため、保存しませんでした。',
  'too-many-docs': '履歴を持つ文書の数が上限に達しているため、保存しませんでした。',
  'unsafe-store': '履歴の保存領域に想定外のもの（リンクなど）があるため、何も書き込まず、何も削除しませんでした。',
  'write-failed': '履歴を書き込めませんでした（ディスクの空き・権限・ロックを確認してください）。既存の履歴は変更していません。',
  'blob-corrupt': '保存済みの本文が壊れている（チェックサムが一致しない）ため、保存しませんでした。既存の履歴は変更していません。「履歴を全て削除」で履歴を作り直すと、再び保存できます。',
  'status-changed': '確認した内容と現在の状態が違います。もう一度内容を確認してください。',
  unsupported: 'この操作には対応していません。',
};

export type SnapshotFailureResult = { ok: false; reason: SnapshotFailure; message: string };

// ---- IPC -------------------------------------------------------------------------------------------------------------------------

export interface SnapshotConfigureRequest {
  rootId: string;
  enabled: boolean;
  /** Must be `true` when enabling: the user saw where, how much, and that it is not encrypted. */
  confirm?: boolean;
  /** Enabling: the document on screen is saved once right away. */
  initialPath?: string;
  /** Disabling: also delete the stored history (only with `expected`). */
  deleteHistory?: boolean;
  /** What the user was shown before deleting; must still match. */
  expected?: { events: number; bytes: number };
}

/** Enabling with `initialPath`: whether the first version was stored (separate from "history is on"). */
export type SnapshotInitialResult = { ok: true; outcome: 'created' | 'unchanged' | 'promoted' | 'disabled'; cleanupFailed?: boolean } | SnapshotFailureResult;

export type SnapshotConfigureResult = { ok: true; status: SnapshotStatus; deleted?: { events: number; bytes: number }; initial?: SnapshotInitialResult } | SnapshotFailureResult;

export interface SnapshotCaptureRequest {
  rootId: string;
  path: string;
  /** "この版を残す": saved at once and pinned. Without it the save is automatic (debounced, may be dropped). */
  manual?: boolean;
}

export type SnapshotCaptureResult =
  | { ok: true; outcome: 'scheduled' | 'disabled' | 'created' | 'unchanged' | 'promoted'; event?: SnapshotEvent; pruned?: number; recovered?: boolean; /** The version is stored, but removing old versions failed. */ cleanupFailed?: boolean }
  | SnapshotFailureResult;

export interface SnapshotListRequest {
  rootId: string;
  path: string;
}

export type SnapshotListResult = { ok: true; enabled: boolean; events: SnapshotEvent[]; recovered: boolean; docBytes: number } | SnapshotFailureResult;

export interface SnapshotClearRequest {
  rootId: string;
  /** What the user was shown. */
  expected: { events: number; bytes: number };
}

export type SnapshotClearResult = { ok: true; deleted: { events: number; bytes: number }; status: SnapshotStatus } | SnapshotFailureResult;

export const failure = (reason: SnapshotFailure): SnapshotFailureResult => ({ ok: false, reason, message: SNAPSHOT_MESSAGES[reason] });
