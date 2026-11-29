import { useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { DIFF_LIMITS, diffLines, newlineDifference, planRows, splitText, toBlocks, type DiffBlock, type DiffFailure, type SplitText } from '../../shared/text-diff';

interface Props {
  /** The text that is on disk now. */
  oldText: string;
  oldBom?: boolean;
  /** The text that would be written. */
  newText: string;
  newBom?: boolean;
}

type State =
  | { kind: 'computing' }
  | { kind: 'failed'; reason: Exclude<DiffFailure, 'aborted'> }
  | { kind: 'ready'; a: SplitText; b: SplitText; blocks: DiffBlock[]; added: number; removed: number; equal: number; identical: boolean };

const FAILURES: Record<Exclude<DiffFailure, 'aborted'>, string> = {
  'too-many-lines': `行数が多すぎるため、差分を表示できません（1版あたり${DIFF_LIMITS.maxLines.toLocaleString('ja-JP')}行まで）。`,
  'too-different': '2つの版の違いが大きすぎるため、差分を表示できません（不完全な差分は表示しません）。',
  timeout: `差分の計算に時間がかかりすぎたため中止しました（${DIFF_LIMITS.timeMs / 1000}秒まで）。不完全な差分は表示しません。`,
};

/** The line diff "what is on disk now → what would be written" (the restore preview). Every line is a plain text node; nothing is executed or rendered as Markdown. */
export function DiffPanel({ oldText, oldBom, newText, newBom }: Props) {
  const [state, setState] = useState<State>({ kind: 'computing' });
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const [limit, setLimit] = useState<number>(DIFF_LIMITS.maxRenderRows);

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    setState({ kind: 'computing' });
    setExpanded(new Set());
    setLimit(DIFF_LIMITS.maxRenderRows);
    const a = splitText(oldText);
    const b = splitText(newText);
    void diffLines(a.lines, b.lines, { signal: controller.signal }).then((outcome) => {
      if (!alive) return;
      if (!outcome.ok) {
        if (outcome.reason !== 'aborted') setState({ kind: 'failed', reason: outcome.reason });
        return;
      }
      setState({ kind: 'ready', a, b, blocks: toBlocks(outcome.ops, a.lines, b.lines), added: outcome.added, removed: outcome.removed, equal: outcome.equal, identical: outcome.identical });
    });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [oldText, newText]);

  const rendered = useMemo(() => (state.kind === 'ready' ? planRows(state.blocks, state.a.lines, expanded, limit) : null), [state, expanded, limit]);

  if (state.kind === 'computing') return <p className="gh-state" role="status"><Loader2 aria-hidden="true" className="spin" />差分を計算しています…</p>;
  if (state.kind === 'failed') return <p className="gh-state gh-unavailable" role="status">{FAILURES[state.reason]}</p>;
  if (!rendered) return null;
  const nl = newlineDifference(state.a, state.b, state.identical);
  const bomDiffers = Boolean(oldBom) !== Boolean(newBom);
  return (
    <>
      <p className="df-stats" role="status">
        <span className="df-stat is-add"><span aria-hidden="true">+</span>{state.added.toLocaleString('ja-JP')} 行が追加されます</span>
        <span className="df-stat is-del"><span aria-hidden="true">−</span>{state.removed.toLocaleString('ja-JP')} 行が失われます</span>
        <span className="df-stat">{state.equal.toLocaleString('ja-JP')} 行は同じ</span>
      </p>
      {nl && <p className="gh-hint">改行コードや末尾の改行の違い（{nl}）があります。復元では、選んだ版の改行コードがそのまま書き込まれます。</p>}
      {bomDiffers && <p className="gh-hint">先頭のBOM（UTF-8の印）の有無が変わります。選んだ版の通りに書き込まれます。</p>}
      {state.identical && !nl && !bomDiffers && <p className="gh-state" role="status">本文に差分はありません。</p>}
      {rendered.items.length > 0 && !state.identical && (
        <div className="df-scroll" tabIndex={0} role="region" aria-label="復元で変わる内容の差分">
          <table className="df-table">
            <caption className="visually-hidden">現在の文書から復元後への行単位の差分。行頭の＋は追加、－は失われる行。</caption>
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
                    <td className="df-mark"><span aria-hidden="true">{item.row.kind === 'add' ? '+' : item.row.kind === 'del' ? '−' : ' '}</span><span className="visually-hidden">{item.row.kind === 'add' ? '追加: ' : item.row.kind === 'del' ? '失われる: ' : ''}</span></td>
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
  );
}
