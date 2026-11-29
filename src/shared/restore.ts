/**
 * Restoring a past version (Git or local snapshot) into the document on disk. One explicit, two-step operation:
 *   prepare  → reads both versions, shows them, remembers (in the main process) what the user is about to confirm;
 *   apply    → only with the user's explicit confirmation: backs up the current file, writes atomically, verifies the bytes.
 * Nothing is written by `prepare`. Git is never written (docs/20, ADR-043).
 */
import type { VersionRef, VersionsUnavailable, FetchedVersion } from './versions';

export type RestoreSource = Extract<VersionRef, { kind: 'git' | 'snapshot' }>;

export interface RestorePrepareRequest {
  rootId: string;
  /** Root-relative path of the document on screen. */
  path: string;
  /** Git only: the `base` of the history list the commit was picked from (same meaning as in `VersionsRequest`). */
  base?: string;
  source: RestoreSource;
}

/** What the user is shown: exactly the two sides that will be compared again, byte for byte, before anything is written. */
export interface RestoreSide extends Omit<FetchedVersion, 'ref'> {
  /** SHA-256 (hex) of the RAW bytes. */
  hash: string;
}

export const RESTORE_BACKUP_LIMITS = {
  /** Backups kept per document (oldest are removed after a successful restore). */
  keepPerDoc: 20,
  /** Backups kept per opened folder, in bytes. */
  maxBytes: 100 * 1024 * 1024,
  /** A document larger than this is neither restored nor backed up. */
  maxDocBytes: 2 * 1024 * 1024,
} as const;

export interface RestorePlan {
  planId: string;
  path: string;
  source: RestoreSource;
  from: RestoreSide;
  to: RestoreSide;
  /** The restored text would not change a single byte: nothing to do. */
  identical: boolean;
  backup: {
    /** Folder (on this computer, NOT encrypted) where the current file is copied to before it is replaced. */
    location: string;
    keepPerDoc: number;
    maxBytes: number;
  };
}

export type RestoreFailureReason =
  | VersionsUnavailable
  | 'unknown-root'
  | 'protected-path'
  /** The plan the user confirmed no longer exists (used, expired, or the folder was switched). */
  | 'plan-not-found'
  | 'source-changed'
  | 'current-changed'
  | 'identical'
  | 'backup-failed'
  | 'write-failed'
  | 'verify-failed'
  | 'not-confirmed'
  /** The document has more than one name (hard link) or belongs to another user: replacing it would not be faithful. */
  | 'unsupported-file'
  /** The new file would not have the same access rights as the document. */
  | 'permissions-differ'
  | 'permissions-unverifiable';

export type RestorePrepareResult = { ok: true; plan: RestorePlan } | { ok: false; reason: RestoreFailureReason; message: string; side?: 'from' | 'to' };

export interface RestoreApplyRequest {
  rootId: string;
  planId: string;
  /** The user's explicit confirmation. Anything but literal `true` writes nothing. */
  confirm: boolean;
  /** The hashes the user saw in the preview; they must still be the ones the plan holds. */
  expected: { sourceHash: string; currentHash: string };
}

export interface RestoreBackupInfo {
  /** Full path of the backup file. */
  file: string;
  hash: string;
  size: number;
}

export type RestoreApplyResult =
  | {
      ok: true;
      path: string;
      /** SHA-256 of the file as it is now (equals the restored version's hash: it was read back and compared). */
      hash: string;
      size: number;
      backup: RestoreBackupInfo;
      /** Old backups that could not be removed (the restore itself succeeded). */
      pruneFailed?: boolean;
    }
  | { ok: false; reason: RestoreFailureReason; message: string; side?: 'from' | 'to'; /** The current file was backed up before the failure; where. */ backup?: RestoreBackupInfo };

export const RESTORE_MESSAGES: Record<'unknown-root' | 'protected-path' | 'plan-not-found' | 'source-changed' | 'current-changed' | 'identical' | 'backup-failed' | 'write-failed' | 'verify-failed' | 'not-confirmed' | 'unsupported-file' | 'permissions-differ' | 'permissions-unverifiable', string> = {
  'unknown-root': 'このフォルダはもう開かれていません。フォルダを開き直してください。',
  'protected-path': 'この文書には復元できません（ANDW.md・隠しファイル・秘密情報らしい名前・除外フォルダは対象外です）。',
  'plan-not-found': '復元の確認内容が見つかりません（実行済み・時間切れ・フォルダや文書の切り替え）。もう一度、版を選んで内容を確認してください。',
  'source-changed': '選んだ版の内容が、確認した時点と変わっていました。何も書き込んでいません。もう一度、版を選び直してください。',
  'current-changed': '現在の文書が、確認した時点から変更されていました（他のアプリ・AI・同期など）。上書きを防ぐため何も書き込んでいません。内容を確認し直してください。',
  identical: '選んだ版は現在の文書と同じ内容です。復元は不要です。',
  'backup-failed': '現在の文書の退避に失敗したため、復元を中止しました。文書は変更していません。空き容量と権限を確認してください。',
  'write-failed': '文書を書き換えられませんでした。他のアプリがファイルを開いている、または書き込み権限がない可能性があります。文書は変更されていません（退避した現在版は残っています）。',
  'verify-failed': '書き込み後の確認で内容が一致しませんでした。他のアプリが同時に変更した可能性があります。文書を確認し、必要なら退避した版から戻してください。',
  'not-confirmed': '復元の確認がされていないため、何も書き込んでいません。',
  'unsupported-file': 'この文書は復元できません（別名のハードリンクがある、または他のユーザーが所有しているため、置き換えると別名や所有者が失われます）。何も書き込んでいません。',
  'permissions-differ': 'この文書には個別のアクセス権（読み取り制限など）が設定されているため、復元後に権限が変わる恐れがあり、中止しました。文書は変更していません。権限を保てない復元は行いません。',
  'permissions-unverifiable': '文書のアクセス権を確認できなかったため、復元を中止しました。文書は変更していません。',
};
