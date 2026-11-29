/**
 * Document versions that can be compared. One vocabulary for every source:
 *  - `git`      a past version of the document in a commit,
 *  - `current`  the document as it is on disk now,
 *  - `snapshot` a locally kept version (local history); refused with `unsupported-ref` when no snapshot service is attached.
 * The comparison itself (`text-diff.ts`) only ever sees text, so a new source needs a reader in the main process and nothing else.
 */
import type { GitHistoryUnavailable } from './git-history';

export type VersionRef =
  | { kind: 'git'; /** Full object name of the commit. */ sha: string }
  | { kind: 'current' }
  | { kind: 'snapshot'; id: string };

export interface VersionsRequest {
  rootId: string;
  /** Root-relative path of the document on screen (its CURRENT path). */
  path: string;
  /** Git versions only: the `base` of the history list the commits were picked from; not needed (and not invented) for local snapshots and the current file; the file name at each commit is resolved from it, never taken from the caller. */
  base?: string;
  from: VersionRef;
  to: VersionRef;
}

export interface FetchedVersion {
  ref: VersionRef;
  /** Root-relative path the text was read from. Differs from the current path when the document was renamed in between. */
  path: string;
  text: string;
  /** Bytes. */
  size: number;
  /** The bytes began with a UTF-8 byte order mark (it is not part of `text`). Lets the view tell "only the BOM differs" from "identical". */
  bom?: boolean;
}

export type VersionsUnavailable =
  | GitHistoryUnavailable
  | 'invalid-request'
  /** The kind of version is not available here (e.g. a local snapshot when no snapshot service is attached). */
  | 'unsupported-ref'
  /** The commit is not part of this document's followed history (history changed, or not a commit of the document). */
  | 'version-not-found'
  /** The commit exists but the document does not exist in it (before it was created, or after it was removed). */
  | 'missing-at-commit'
  /** The entry is not a regular file (a symbolic link, a submodule, a folder …) or its name is not a document name that is safe to read. */
  | 'not-a-document'
  /** Binary data or not valid UTF-8. */
  | 'not-text'
  | 'version-too-large'
  /** The current file changed while it was being read. */
  | 'changed-during-read'
  /** The stored text of a local snapshot is missing or fails its checksum. */
  | 'snapshot-corrupt'
  | 'current-unavailable';

export type VersionsResult =
  | { ok: true; from: FetchedVersion; to: FetchedVersion }
  | { ok: false; reason: VersionsUnavailable; message: string; /** Which side the problem is on, when it is one of them. */ side?: 'from' | 'to' };

export const VERSION_MESSAGES: Record<Exclude<VersionsUnavailable, GitHistoryUnavailable>, string> = {
  'invalid-request': '比較の指定が正しくありません。',
  'unsupported-ref': 'この種類の版はまだ比較できません。',
  'version-not-found': 'この版は、この文書の履歴に見つかりません。履歴が変わった可能性があります。履歴を更新してください。',
  'missing-at-commit': 'この版には、この文書がありません（作成前、または削除後のコミットです）。',
  'not-a-document': 'この版の該当ファイルは、通常のMarkdown文書ではないため読み取れません（リンク・サブモジュール・フォルダなど）。',
  'not-text': 'この版はUTF-8のテキストではないため比較できません。',
  'version-too-large': 'この版は大きすぎるため比較できません（1版あたり2MiBまで）。',
  'changed-during-read': '現在の文書が読み取り中に変更されました。もう一度お試しください。',
  'snapshot-corrupt': 'このスナップショットの保存内容が欠けているか壊れているため、比較できません。',
  'current-unavailable': '現在の文書を読み取れません（削除・移動された可能性があります）。',
};

export const isGitRef = (ref: VersionRef): ref is Extract<VersionRef, { kind: 'git' }> => ref.kind === 'git';
