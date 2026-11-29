/** Git history of the selected document (read-only). Shared between main (producer) and renderer (display). */

/** One page of the list. */
export const GIT_HISTORY_PAGE = 50;
/** Hard cap on how far back the list can be paged (50 per page, 500 in total). */
export const GIT_HISTORY_MAX = 500;

export interface GitHistoryRequest {
  rootId: string;
  /** Root-relative, `/`-separated path of the Markdown document. */
  path: string;
  /** How many commits to skip (0, 50, 100 … below GIT_HISTORY_MAX). */
  skip: number;
  /**
   * The `base` returned with the first page: later pages continue from exactly that commit, so a commit added meanwhile cannot shift or
   * duplicate entries. Only a full object name is accepted (never a ref name or free text); omit it to start from the current HEAD.
   */
  base?: string;
}

export interface GitCommitEntry {
  /** Full object name (hex). */
  sha: string;
  short: string;
  /** ISO 8601 author date, or '' when git printed something unexpected. */
  date: string;
  author: string;
  subject: string;
}

/** Why the history cannot be shown. Each one is a normal, explained state — never a crash. */
export type GitHistoryUnavailable =
  | 'unknown-root'
  | 'invalid-path'
  /** The opened folder has no `.git` directory of its own. */
  | 'no-repo'
  /** The `git` program is not installed / not found. */
  | 'git-missing'
  /** A repository layout that cannot be read safely (gitfile, worktree, alternates, include, core.worktree, partial clone …). */
  | 'unsupported-repo'
  /** The repository's object / ref folders are too large to be verified safe within the inspection limits. */
  | 'repo-too-large'
  /** Git refuses the repository because it belongs to another user ("dubious ownership"). */
  | 'unsafe-owner'
  /** The pinned `base` of a list can no longer be walked (history rewritten / objects removed): start again. */
  | 'history-changed'
  | 'timeout'
  | 'too-large'
  | 'failed';

export type GitHistoryResult =
  | {
      ok: true;
      state: 'history';
      commits: GitCommitEntry[];
      skip: number;
      hasMore: boolean;
      /** The commit this list was walked from (the HEAD at the first page). Send it back to continue. */
      base: string;
      /** HEAD is no longer `base`: commits were added after the list was opened (the list itself is still consistent). */
      headMoved: boolean;
    }
  /** The repository exists but the file is not tracked (and was never committed). */
  | { ok: true; state: 'untracked' }
  /** Added to the index, not committed yet. */
  | { ok: true; state: 'new-uncommitted' }
  /** The repository has no commits at all. */
  | { ok: true; state: 'no-commits-yet' }
  | { ok: false; reason: GitHistoryUnavailable; message: string };

export const GIT_UNAVAILABLE_MESSAGES: Record<GitHistoryUnavailable, string> = {
  'unknown-root': 'このフォルダはもう開かれていません。フォルダを開き直してください。',
  'invalid-path': 'この文書のパスは履歴の取得に使えません。',
  'no-repo': 'このフォルダはGitリポジトリではありません（フォルダ直下に .git がありません）。',
  'git-missing': 'Git が見つかりません。Git をインストールすると履歴を表示できます。',
  'unsupported-repo': 'このGitリポジトリの構成は安全に読み取れないため、履歴を表示しません（worktree・外部オブジェクト参照・設定のinclude など）。',
  'repo-too-large': 'このGitリポジトリは大きく、安全性を確認できる範囲（ファイル数・時間の上限）を超えたため、履歴を表示しません。',
  'unsafe-owner': 'Git がこのフォルダの所有者を安全でないと判断したため、履歴を表示できません。ANDW は Git の設定を変更しません。',
  'history-changed': '履歴が書き換えられたため、続きを取得できません。最新の履歴に更新してください。',
  timeout: '履歴の取得に時間がかかりすぎたため中止しました。',
  'too-large': '履歴の出力が大きすぎるため中止しました。',
  failed: '履歴を取得できませんでした。',
};
