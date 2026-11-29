import { useCallback, useEffect, useRef, useState } from 'react';
import { FileDiff, GitCommitHorizontal, Loader2, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { closeDialogFx, openDialogFx } from '../fx/rich';
import { DiffDialog, type DiffTarget } from './DiffDialog';
import { RestoreDialog } from './RestoreDialog';
import { SnapshotPanel } from './SnapshotPanel';
import { GIT_HISTORY_MAX, GIT_HISTORY_PAGE, type GitCommitEntry, type GitHistoryResult } from '../../shared/git-history';

interface Props {
  open: boolean;
  onClose(): void;
  rootId: string | null;
  /** Root-relative path of the document on screen. */
  docPath: string | null;
  /** The document on disk was replaced by a restored version: the caller reloads it. */
  onRestored?(path: string): void;
}

type View =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | {
      kind: 'history';
      commits: GitCommitEntry[];
      hasMore: boolean;
      /** The commit every page of this list is walked from (returned with the first page). */
      base: string;
      /** Commits were added after the list was opened. */
      headMoved: boolean;
      loadingMore: boolean;
      /** The next page could not be fetched: a plain error, or the history was rewritten under the pinned commit. */
      moreFailed: false | 'error' | 'changed';
    }
  | { kind: 'note'; text: string }
  | { kind: 'unavailable'; message: string; reason: string };

const NOTES: Record<'untracked' | 'new-uncommitted' | 'no-commits-yet', string> = {
  untracked: 'この文書はGitで追跡されていません。コミット履歴はありません。',
  'new-uncommitted': 'この文書はGitに追加されていますが、まだコミットされていません。コミット履歴はありません。',
  'no-commits-yet': 'このリポジトリにはまだコミットがありません。',
};

const formatDate = (iso: string): string => {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '日時不明';
  return new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'short' }).format(d);
};

/**
 * Git commit history of the document on screen. Read-only: the repository is never changed and nothing is fetched.
 * Commit authors / subjects are untrusted text and are only ever rendered as React text nodes.
 * A result that arrives after the document or folder changed (or the dialog closed) is discarded.
 * Paging is pinned: the first page returns the commit the list was walked from, and "more" continues from exactly that commit, so a commit
 * added while the dialog is open can never duplicate / drop / reorder entries — the user is told instead and can refresh.
 */
export function GitHistoryDialog({ open, onClose, rootId, docPath, onRestored }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const wantOpen = useRef(open);
  const [view, setView] = useState<View>({ kind: 'idle' });
  const [reloadKey, setReloadKey] = useState(0);
  // Versions picked for a comparison (full object names, in the order picked, at most two) and the comparison being shown.
  const [picked, setPicked] = useState<string[]>([]);
  /** The tab the user chose; until then: Git when it is usable, the local history when Git is not. */
  const [userTab, setUserTab] = useState<'git' | 'local' | null>(null);
  const [compare, setCompare] = useState<{ from: DiffTarget; to: DiffTarget } | null>(null);
  /** The version the user is about to restore, and a counter that makes the lists / the comparison read again after a restore. */
  const [restoreSource, setRestoreSource] = useState<DiffTarget | null>(null);
  const [restoredTick, setRestoredTick] = useState(0);
  const ticket = useRef(0); // generation of the current request; older answers are ignored

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    wantOpen.current = open;
    if (open) {
      if (!dialog.open) dialog.showModal();
      openDialogFx(dialog);
    } else if (dialog.open) {
      closeDialogFx(dialog, () => !wantOpen.current);
    }
  }, [open]);

  const apply = useCallback((result: GitHistoryResult, previous: GitCommitEntry[]) => {
    if (!result.ok) {
      setView({ kind: 'unavailable', message: result.message, reason: result.reason });
    } else if (result.state === 'history') {
      setView({ kind: 'history', commits: [...previous, ...result.commits], hasMore: result.hasMore, base: result.base, headMoved: result.headMoved, loadingMore: false, moreFailed: false });
    } else {
      setView({ kind: 'note', text: NOTES[result.state] });
    }
  }, []);

  // First page: whenever the dialog is open for a (folder, document) — or the user asks for a refresh. Closing or switching invalidates anything in flight.
  useEffect(() => {
    const mine = ++ticket.current;
    setPicked([]);
    setCompare(null);
    setRestoreSource(null);
    setUserTab(null);
    if (!open || !rootId || !docPath) {
      setView({ kind: 'idle' });
      return;
    }
    setView({ kind: 'loading' });
    window.andw.getGitHistory({ rootId, path: docPath, skip: 0 }).then(
      (result) => {
        if (ticket.current === mine) apply(result, []);
      },
      () => {
        if (ticket.current === mine) setView({ kind: 'unavailable', message: '履歴を取得できませんでした。', reason: 'failed' });
      },
    );
    return () => {
      ticket.current += 1;
    };
  }, [open, rootId, docPath, reloadKey, apply]);

  const loadMore = () => {
    if (view.kind !== 'history' || !view.hasMore || view.loadingMore || !rootId || !docPath) return;
    const mine = ++ticket.current;
    const { commits: previous, base } = view;
    setView({ ...view, loadingMore: true, moreFailed: false });
    const failed = (kind: 'error' | 'changed') => setView({ kind: 'history', commits: previous, hasMore: kind === 'error', base, headMoved: view.headMoved, loadingMore: false, moreFailed: kind });
    window.andw.getGitHistory({ rootId, path: docPath, skip: previous.length, base }).then(
      (result) => {
        if (ticket.current !== mine) return;
        if (result.ok && result.state === 'history' && result.base === base) apply(result, previous);
        else failed(!result.ok && result.reason === 'history-changed' ? 'changed' : 'error');
      },
      () => {
        if (ticket.current === mine) failed('error');
      },
    );
  };

  const refresh = () => setReloadKey((k) => k + 1);
  const gitUnusable = view.kind === 'unavailable' && ['no-repo', 'git-missing', 'unsupported-repo', 'unsafe-owner', 'repo-too-large'].includes(view.reason);
  const tab: 'git' | 'local' = userTab ?? (gitUnusable ? 'local' : 'git');

  const titleOf = (c: GitCommitEntry): string => `${c.short} ${c.subject || '（件名なし）'}`;
  const togglePick = (sha: string) => setPicked((prev) => (prev.includes(sha) ? prev.filter((x) => x !== sha) : prev.length >= 2 ? [prev[1]!, sha] : [...prev, sha]));
  /** Compare two commits (the older one is the "old" side: the list is newest first) or one commit with the current document. */
  const comparePicked = () => {
    if (view.kind !== 'history' || picked.length !== 2) return;
    const index = (sha: string) => view.commits.findIndex((c) => c.sha === sha);
    const [older, newer] = index(picked[0]!) > index(picked[1]!) ? [picked[0]!, picked[1]!] : [picked[1]!, picked[0]!];
    const find = (sha: string) => view.commits.find((c) => c.sha === sha);
    const o = find(older);
    const n = find(newer);
    if (o && n) setCompare({ from: { ref: { kind: 'git', sha: o.sha }, title: titleOf(o) }, to: { ref: { kind: 'git', sha: n.sha }, title: titleOf(n) } });
  };
  const compareWithCurrent = (c: GitCommitEntry) => setCompare({ from: { ref: { kind: 'git', sha: c.sha }, title: titleOf(c) }, to: { ref: { kind: 'current' }, title: '現在の文書' } });

  return (
    <>
    <dialog ref={ref} className="dialog gh-dialog" aria-labelledby="gh-title" onClose={() => { if (!ref.current?.open) onClose(); }} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="dialog-panel">
        <header className="dialog-head">
          <h2 id="gh-title"><GitCommitHorizontal aria-hidden="true" />文書の履歴</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="閉じる"><X aria-hidden="true" /></button>
        </header>
        <div className="dialog-body gh-body">
          {docPath && <p className="gh-path" title={docPath}>{docPath}</p>}

          <div className="gh-tabs" role="tablist" aria-label="履歴の種類">
            <button type="button" role="tab" id="gh-tab-git" aria-selected={tab === 'git'} aria-controls="gh-panel" className={`gh-tab${tab === 'git' ? ' is-on' : ''}`} onClick={() => setUserTab('git')}>Git</button>
            <button type="button" role="tab" id="gh-tab-local" aria-selected={tab === 'local'} aria-controls="gh-panel" className={`gh-tab${tab === 'local' ? ' is-on' : ''}`} onClick={() => setUserTab('local')}>ローカル履歴（スナップショット）</button>
          </div>

          {tab === 'git' && (
            <>
          {view.kind === 'loading' && (
            <p className="gh-state" role="status"><Loader2 aria-hidden="true" className="spin" />履歴を読み込んでいます…</p>
          )}

          {view.kind === 'note' && <p className="gh-state" role="status">{view.text}</p>}

            </>
          )}

          {view.kind === 'unavailable' && (
            <div className="gh-state gh-unavailable" role="status">
              <p>{view.message}</p>
              {view.reason === 'history-changed' && <button type="button" className="btn" onClick={refresh}><RefreshCw aria-hidden="true" />最新の履歴に更新</button>}
              <p className="gh-hint">文書の閲覧・検索・ファイル監視・PDF／HTML出力には影響しません。</p>
            </div>
          )}

          {tab === 'git' && view.kind === 'history' && (
            <>
              {(view.headMoved || view.moreFailed === 'changed') && (
                <p className="gh-notice" role="status">
                  {view.moreFailed === 'changed'
                    ? '履歴が書き換えられたため、続きを取得できません。'
                    : 'この一覧を開いたあとに、新しいコミットが追加されました。表示中の一覧は開いた時点の履歴です。'}
                  <button type="button" className="btn gh-refresh" onClick={refresh}><RefreshCw aria-hidden="true" />最新の履歴に更新</button>
                </p>
              )}
              <p className="gh-compare-bar">
                <button type="button" className="btn" onClick={comparePicked} disabled={picked.length !== 2}><FileDiff aria-hidden="true" />選んだ2版を比較</button>
                <span className="gh-hint">{picked.length === 2 ? '2つの版を選びました。' : `比較する版を2つ選ぶか、各行の「現在と比較」を押してください（選択中: ${picked.length}）。`}</span>
              </p>
              <ol className="gh-list" aria-label={`コミット履歴 ${view.commits.length}件`}>
                {view.commits.map((c) => (
                  <li key={c.sha} className="gh-item">
                    <div className="gh-item-head">
                      <input type="checkbox" className="gh-pick" checked={picked.includes(c.sha)} onChange={() => togglePick(c.sha)} aria-label={`比較に選ぶ: ${titleOf(c)}`} />
                      <div className="gh-item-body">
                        <span className="gh-subject">{c.subject || '（件名なし）'}</span>
                        <span className="gh-meta">
                          <code className="gh-sha" title={c.sha}>{c.short}</code>
                          <span>{formatDate(c.date)}</span>
                          <span className="gh-author">{c.author || '作者不明'}</span>
                        </span>
                      </div>
                      <span className="gh-item-actions">
                        <button type="button" className="btn" onClick={() => compareWithCurrent(c)} aria-label={`現在の文書と比較: ${titleOf(c)}`}>現在と比較</button>
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
              {view.moreFailed === 'error' && <p className="gh-hint" role="status">続きを取得できませんでした。もう一度お試しください。</p>}
              {view.hasMore ? (
                <button type="button" className="btn gh-more" onClick={loadMore} disabled={view.loadingMore}>
                  {view.loadingMore ? <Loader2 aria-hidden="true" className="spin" /> : null}
                  さらに{GIT_HISTORY_PAGE}件を読み込む（現在{view.commits.length}件）
                </button>
              ) : (
                view.commits.length >= GIT_HISTORY_MAX && <p className="gh-hint">表示できるのは最新{GIT_HISTORY_MAX}件までです。</p>
              )}
            </>
          )}

          <div id="gh-panel" role="tabpanel" aria-labelledby={tab === 'git' ? 'gh-tab-git' : 'gh-tab-local'}>
            <SnapshotPanel active={tab === 'local'} rootId={rootId} docPath={docPath} gitNote={null} refreshKey={restoredTick} onCompare={(from, to) => setCompare({ from, to })} />
          </div>
        </div>
        <footer className="dialog-foot">
          <span className="dialog-foot-note"><ShieldCheck aria-hidden="true" className="gh-shield" />読み取り専用です。ANDWはGitを変更せず、通信もしません。ローカル履歴は暗号化されません。</span>
          <button type="button" className="btn btn-primary" onClick={onClose}>閉じる</button>
        </footer>
      </div>
    </dialog>
    <DiffDialog
      open={compare !== null}
      onClose={() => setCompare(null)}
      rootId={rootId}
      docPath={docPath}
      base={view.kind === 'history' ? view.base : null}
      from={compare?.from ?? null}
      to={compare?.to ?? null}
      refreshKey={restoredTick}
      onRestore={(source) => setRestoreSource(source)}
    />
    <RestoreDialog
      open={restoreSource !== null}
      onClose={() => setRestoreSource(null)}
      rootId={rootId}
      docPath={docPath}
      base={view.kind === 'history' ? view.base : null}
      source={restoreSource}
      onRestored={(path) => {
        setRestoredTick((n) => n + 1);
        onRestored?.(path);
      }}
    />
    </>
  );
}
