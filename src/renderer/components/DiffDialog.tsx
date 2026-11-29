import { useEffect, useMemo, useRef, useState } from 'react';
import { ArchiveRestore, ArrowRight, FileDiff, Loader2, X } from 'lucide-react';
import { closeDialogFx, openDialogFx } from '../fx/rich';
import { DIFF_LIMITS, diffLines, newlineDifference, planRows, splitText, toBlocks, type DiffBlock, type DiffFailure, type SplitText } from '../../shared/text-diff';
import type { FetchedVersion, VersionRef } from '../../shared/versions';

export interface DiffTarget {
  ref: VersionRef;
  /** Short human label ("abc1234 件名" / "現在の文書"). Shown as text only. */
  title: string;
}

interface Props {
  open: boolean;
  onClose(): void;
  rootId: string | null;
  /** Current path of the document. */
  docPath: string | null;
  /** The pinned `base` of the history list the versions were picked from. */
  base: string | null;
  from: DiffTarget | null;
  to: DiffTarget | null;
  /** Bumped by the parent after the document was rewritten: the comparison is read again. */
  refreshKey?: number;
  /** Offers "restore this version" (only when an old Git / local version is compared with the current document). */
  onRestore?: (source: DiffTarget) => void;
}

const refKey = (ref: VersionRef | undefined): string => (!ref ? '' : ref.kind === 'git' ? `git:${ref.sha}` : ref.kind === 'snapshot' ? `snapshot:${ref.id}` : 'current');

type Shown = { a: SplitText; b: SplitText; fromV: FetchedVersion; toV: FetchedVersion };
type View =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'computing' }
  | { kind: 'unavailable'; message: string; side?: 'from' | 'to' }
  | { kind: 'failed'; reason: DiffFailure; shown: Shown }
  | { kind: 'ready'; shown: Shown; blocks: DiffBlock[]; added: number; removed: number; equal: number; identical: boolean };

const FAILURES: Record<Exclude<DiffFailure, 'aborted'>, string> = {
  'too-many-lines': `行数が多すぎるため、差分を表示できません（1版あたり${DIFF_LIMITS.maxLines.toLocaleString('ja-JP')}行まで）。`,
  'too-different': '2つの版の違いが大きすぎるため、差分を表示できません（不完全な差分は表示しません）。',
  timeout: `差分の計算に時間がかかりすぎたため中止しました（${DIFF_LIMITS.timeMs / 1000}秒まで）。不完全な差分は表示しません。`,
};

/**
 * Read-only line diff of two versions of the document. The texts come from the main process (Git objects / the current file); the
 * diff is computed here by `shared/text-diff.ts`, which hands control back to the UI every few milliseconds and stops when the dialog closes.
 * Every line is rendered as a plain text node — never as Markdown or HTML. A result that arrives after the dialog was closed or retargeted is dropped.
 */
export function DiffDialog({ open, onClose, rootId, docPath, base, from, to, refreshKey = 0, onRestore }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const wantOpen = useRef(open);
  const [view, setView] = useState<View>({ kind: 'idle' });
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const [limit, setLimit] = useState<number>(DIFF_LIMITS.maxRenderRows);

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

  useEffect(() => {
    setExpanded(new Set());
    setLimit(DIFF_LIMITS.maxRenderRows);
    // The pinned `base` is a Git notion: only Git versions need it (local snapshots and the current file never do).
    const needsBase = from?.ref.kind === 'git' || to?.ref.kind === 'git';
    if (!open || !rootId || !docPath || !from || !to || (needsBase && !base)) {
      setView({ kind: 'idle' });
      return;
    }
    const controller = new AbortController();
    let alive = true;
    setView({ kind: 'loading' });
    (async () => {
      let res;
      try {
        res = await window.andw.getVersions({ rootId, path: docPath, ...(needsBase && base ? { base } : {}), from: from.ref, to: to.ref });
      } catch {
        if (alive) setView({ kind: 'unavailable', message: '版を取得できませんでした。' });
        return;
      }
      if (!alive) return;
      if (!res.ok) {
        setView({ kind: 'unavailable', message: res.message, ...(res.side ? { side: res.side } : {}) });
        return;
      }
      setView({ kind: 'computing' });
      const a = splitText(res.from.text);
      const b = splitText(res.to.text);
      const outcome = await diffLines(a.lines, b.lines, { signal: controller.signal });
      if (!alive) return;
      const shown: Shown = { a, b, fromV: res.from, toV: res.to };
      if (!outcome.ok) {
        if (outcome.reason !== 'aborted') setView({ kind: 'failed', reason: outcome.reason, shown });
        return;
      }
      setView({ kind: 'ready', shown, blocks: toBlocks(outcome.ops, a.lines, b.lines), added: outcome.added, removed: outcome.removed, equal: outcome.equal, identical: outcome.identical });
    })();
    return () => {
      alive = false;
      controller.abort();
    };
    // `from` / `to` are objects the parent recreates; their identity (ref) is what matters
  }, [open, rootId, docPath, base, refKey(from?.ref), refKey(to?.ref), refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // What to draw (see planRows): at most `limit` rows; the "show N unchanged lines" controls are not part of that budget.
  const rendered = useMemo(() => (view.kind === 'ready' ? planRows(view.blocks, view.shown.a.lines, expanded, limit) : null), [view, expanded, limit]);

  /** Why the two versions are not byte-identical although their lines are (or what else differs besides the lines). */
  const newlineNote = (v: Extract<View, { kind: 'ready' }>): string | null => newlineDifference(v.shown.a, v.shown.b, v.identical);
  const bomDiffers = (v: Extract<View, { kind: 'ready' }>): boolean => Boolean(v.shown.fromV.bom) !== Boolean(v.shown.toV.bom);

  const pathNote = (v: FetchedVersion): string | null => (docPath && v.path !== docPath ? `この版でのパス: ${v.path}` : null);

  return (
    <dialog ref={ref} className="dialog df-dialog" aria-labelledby="df-title" onClose={() => { if (!ref.current?.open) onClose(); }} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="dialog-panel">
        <header className="dialog-head">
          <h2 id="df-title"><FileDiff aria-hidden="true" />版の比較</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="閉じる"><X aria-hidden="true" /></button>
        </header>
        <div className="dialog-body df-body">
          {from && to && (
            <p className="df-versions">
              <span className="df-ver"><span className="df-ver-tag">古い版</span> {from.title}</span>
              <ArrowRight aria-hidden="true" className="df-arrow" />
              <span className="df-ver"><span className="df-ver-tag">新しい版</span> {to.title}</span>
            </p>
          )}

          {view.kind === 'loading' && <p className="gh-state" role="status"><Loader2 aria-hidden="true" className="spin" />版を読み込んでいます…</p>}
          {view.kind === 'computing' && <p className="gh-state" role="status"><Loader2 aria-hidden="true" className="spin" />差分を計算しています…</p>}

          {view.kind === 'unavailable' && (
            <div className="gh-state gh-unavailable" role="status">
              <p>{view.side === 'from' ? '【古い版】' : view.side === 'to' ? '【新しい版】' : ''}{view.message}</p>
              <p className="gh-hint">文書の閲覧・検索・ファイル監視・PDF／HTML出力には影響しません。</p>
            </div>
          )}

          {view.kind === 'failed' && (
            <div className="gh-state gh-unavailable" role="status">
              <p>{view.reason === 'aborted' ? '' : FAILURES[view.reason]}</p>
              <p className="gh-hint">古い版 {view.shown.a.lines.length.toLocaleString('ja-JP')} 行 ／ 新しい版 {view.shown.b.lines.length.toLocaleString('ja-JP')} 行</p>
            </div>
          )}

          {view.kind === 'ready' && rendered && (
            <>
              <p className="df-stats" role="status">
                <span className="df-stat is-add"><span aria-hidden="true">+</span>{view.added.toLocaleString('ja-JP')} 行追加</span>
                <span className="df-stat is-del"><span aria-hidden="true">−</span>{view.removed.toLocaleString('ja-JP')} 行削除</span>
                <span className="df-stat">{view.equal.toLocaleString('ja-JP')} 行は同じ</span>
              </p>
              {[pathNote(view.shown.fromV), pathNote(view.shown.toV)].filter(Boolean).map((t) => <p key={t} className="gh-hint">{t}</p>)}
              {to?.ref.kind === 'current' && !view.identical && <p className="gh-notice" role="status">現在の文書に、この版との差分があります。（文書ファイルの内容の比較です。Gitの作業ツリー全体の状態ではありません。）</p>}
              {view.identical && (
                <p className="gh-state" role="status">
                  {newlineNote(view)
                    ? `行の内容は同じですが、改行コードが異なります（${newlineNote(view)}）。改行コードの違いは追加・削除の行としては数えません。${bomDiffers(view) ? '先頭のBOM（UTF-8の印）の有無も異なります。' : ''}`
                    : bomDiffers(view)
                      ? '本文（行と改行）は同じですが、先頭のBOM（UTF-8の印）の有無が異なります。'
                      : '2つの版は同一です。'}
                </p>
              )}
              {!view.identical && newlineNote(view) && <p className="gh-hint">改行コードや末尾の改行の違い（{newlineNote(view)}）は、行の差分としては数えません。</p>}
              {!view.identical && bomDiffers(view) && <p className="gh-hint">先頭のBOM（UTF-8の印）の有無も異なります（行の差分としては数えません）。</p>}

              {rendered.items.length > 0 && !view.identical && (
                <div className="df-scroll" tabIndex={0} role="region" aria-label="差分">
                  <table className="df-table">
                    <caption className="visually-hidden">行単位の差分。行頭の＋は追加、－は削除。</caption>
                    <tbody>
                      {rendered.items.map((item) =>
                        item.type === 'gap' ? (
                          <tr key={`g${item.index}`} className="df-gap">
                            <td colSpan={4}>
                              <button type="button" className="btn df-expand" onClick={() => setExpanded((prev) => new Set(prev).add(item.index))}>
                                変更のない {item.count.toLocaleString('ja-JP')} 行を表示
                              </button>
                            </td>
                          </tr>
                        ) : (
                          <tr key={`${item.row.oldNo ?? 'x'}-${item.row.newNo ?? 'x'}-${item.row.kind}`} className={`df-row is-${item.row.kind}`}>
                            <td className="df-no" aria-hidden="true">{item.row.oldNo ?? ''}</td>
                            <td className="df-no" aria-hidden="true">{item.row.newNo ?? ''}</td>
                            <td className="df-mark"><span aria-hidden="true">{item.row.kind === 'add' ? '+' : item.row.kind === 'del' ? '−' : ' '}</span><span className="visually-hidden">{item.row.kind === 'add' ? '追加: ' : item.row.kind === 'del' ? '削除: ' : ''}</span></td>
                            <td className="df-text">{item.row.text === '' ? '\u200b' : item.row.text}</td>
                          </tr>
                        ),
                      )}
                    </tbody>
                  </table>
                </div>
              )}
              {rendered.drawn < rendered.total && (
                <button type="button" className="btn gh-more" onClick={() => setLimit((l) => l + DIFF_LIMITS.maxRenderRows)}>
                  さらに{DIFF_LIMITS.maxRenderRows.toLocaleString('ja-JP')}行を表示（{rendered.drawn.toLocaleString('ja-JP')} / {rendered.total.toLocaleString('ja-JP')}行）
                </button>
              )}
            </>
          )}
        </div>
        <footer className="dialog-foot">
          <span className="dialog-foot-note">読み取り専用です。版の内容は文字列として表示し、実行や描画はしません。</span>
          {onRestore && from && to && (from.ref.kind === 'git' || from.ref.kind === 'snapshot') && to.ref.kind === 'current' && (
            <button type="button" className="btn" onClick={() => onRestore(from)} disabled={view.kind !== 'ready'}><ArchiveRestore aria-hidden="true" />この版に復元…</button>
          )}
          <button type="button" className="btn btn-primary" onClick={onClose}>閉じる</button>
        </footer>
      </div>
    </dialog>
  );
}
