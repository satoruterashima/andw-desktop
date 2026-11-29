import { useEffect, useRef, useState } from 'react';
import { ArchiveRestore, CheckCircle2, Loader2, ShieldAlert, X } from 'lucide-react';
import { closeDialogFx, openDialogFx } from '../fx/rich';
import { DiffPanel } from './DiffPanel';
import type { RestoreApplyResult, RestorePlan, RestoreSource } from '../../shared/restore';
import type { DiffTarget } from './DiffDialog';

interface Props {
  open: boolean;
  onClose(): void;
  rootId: string | null;
  /** Root-relative path of the document on screen: the file that would be rewritten. */
  docPath: string | null;
  /** The pinned `base` of the Git history list (Git versions only). */
  base: string | null;
  /** The version to restore (never "current"). */
  source: DiffTarget | null;
  /** Called once after the document was rewritten and verified (even if this dialog was closed meanwhile): the caller refreshes the document, history and diff. */
  onRestored(path: string): void;
}

type View =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'unavailable'; message: string; side?: 'from' | 'to' }
  | { kind: 'ready'; plan: RestorePlan }
  | { kind: 'applying'; plan: RestorePlan }
  | { kind: 'failed'; plan: RestorePlan; result: Extract<RestoreApplyResult, { ok: false }> }
  | { kind: 'done'; plan: RestorePlan; result: Extract<RestoreApplyResult, { ok: true }> };

const asSource = (t: DiffTarget | null): RestoreSource | null => (t && (t.ref.kind === 'git' || t.ref.kind === 'snapshot') ? t.ref : null);
const key = (rootId: string | null, docPath: string | null, source: RestoreSource | null, base: string | null): string => (!rootId || !docPath || !source ? '' : `${rootId}\n${docPath}\n${source.kind === 'git' ? source.sha : source.id}\n${base ?? ''}`);
const short = (hash: string): string => hash.slice(0, 12);
const fmtBytes = (n: number): string => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1024 / 1024).toFixed(1)} MiB`);
const GUIDANCE: Partial<Record<string, string>> = {
  'current-changed': '文書を開き直して内容を確認し、必要ならもう一度「この版に復元…」を選んでください。',
  'source-changed': '履歴を更新してから、もう一度版を選んでください。',
  'backup-failed': '空き容量・アクセス権・ウイルス対策ソフトによる制限を確認し、もう一度お試しください。文書は変更されていません。',
  'write-failed': '文書を開いている他のアプリを閉じるか、アクセス権を確認して、もう一度お試しください。',
  'permissions-differ': 'ANDWは、個別のアクセス権を保てない文書の復元は行いません。必要なら履歴の内容を表示して手動でコピーしてください。',
  'unsupported-file': 'この文書は別の方法（エディタ等）で復元してください。',
  'verify-failed': '退避ファイルに復元前の内容が残っています。文書の内容を確認してください。',
};

/**
 * Restore a past version into the document on disk. Two steps: the preview below writes NOTHING; only the confirmed button does.
 * What the user sees (versions, hashes) is what the main process re-checks byte for byte right before writing.
 * Answers for another folder / document / version are dropped; the button cannot be pressed twice; the dialog cannot be closed while writing.
 */
export function RestoreDialog({ open, onClose, rootId, docPath, base, source, onRestored }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const wantOpen = useRef(open);
  const [view, setView] = useState<View>({ kind: 'idle' });
  const [understood, setUnderstood] = useState(false);
  const target = key(rootId, docPath, asSource(source), base);
  const targetRef = useRef(target);
  targetRef.current = target;
  const busy = useRef(false);
  const onRestoredRef = useRef(onRestored);
  onRestoredRef.current = onRestored;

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

  // Preview: whenever the dialog opens for a (folder, document, version). Nothing is written here.
  useEffect(() => {
    setUnderstood(false);
    const src = asSource(source);
    if (!open || !rootId || !docPath || !src || (src.kind === 'git' && !base)) {
      setView({ kind: 'idle' });
      return;
    }
    let alive = true;
    setView({ kind: 'loading' });
    Promise.resolve()
      .then(() => window.andw.restorePrepare({ rootId, path: docPath, ...(src.kind === 'git' && base ? { base } : {}), source: src }))
      .then(
        (res) => {
          if (!alive) return;
          setView(res.ok ? { kind: 'ready', plan: res.plan } : { kind: 'unavailable', message: res.message, ...(res.side ? { side: res.side } : {}) });
        },
        () => alive && setView({ kind: 'unavailable', message: '復元の内容を確認できませんでした。何も書き込んでいません。' }),
      );
    return () => {
      alive = false;
    };
  }, [open, target]); // eslint-disable-line react-hooks/exhaustive-deps

  const apply = async () => {
    if (view.kind !== 'ready' || !understood || busy.current || !rootId) return;
    const plan = view.plan;
    const mine = target;
    busy.current = true; // synchronous: a second click in the same frame cannot start a second write
    setView({ kind: 'applying', plan });
    let result: RestoreApplyResult;
    try {
      result = await window.andw.restoreApply({ rootId, planId: plan.planId, confirm: true, expected: { sourceHash: plan.from.hash, currentHash: plan.to.hash } });
    } catch {
      result = { ok: false, reason: 'failed', message: '復元の結果を受け取れませんでした。文書を開き直して内容を確認してください（退避ファイルが作られている場合があります）。' };
    }
    busy.current = false;
    if (result.ok) onRestoredRef.current(result.path); // the file DID change: refresh even if the user has moved on
    if (targetRef.current !== mine) return; // another folder / document / version is on screen now: this answer is not for it
    setView(result.ok ? { kind: 'done', plan, result } : { kind: 'failed', plan, result });
  };

  const writing = view.kind === 'applying';
  const close = () => {
    if (!writing) onClose();
  };
  const plan = view.kind === 'ready' || view.kind === 'applying' || view.kind === 'failed' || view.kind === 'done' ? view.plan : null;

  return (
    <dialog
      ref={ref}
      className="dialog rs-dialog"
      aria-labelledby="rs-title"
      onCancel={(e) => { if (writing) e.preventDefault(); }}
      onClose={() => { if (!ref.current?.open) onClose(); }}
      onClick={(e) => { if (e.target === ref.current) close(); }}
    >
      <div className="dialog-panel">
        <header className="dialog-head">
          <h2 id="rs-title"><ArchiveRestore aria-hidden="true" />この版に復元</h2>
          <button type="button" className="icon-btn" onClick={close} disabled={writing} aria-label="閉じる"><X aria-hidden="true" /></button>
        </header>
        <div className="dialog-body df-body">
          {view.kind === 'loading' && <p className="gh-state" role="status"><Loader2 aria-hidden="true" className="spin" />復元する内容を確認しています…（まだ何も書き込んでいません）</p>}

          {view.kind === 'unavailable' && (
            <div className="gh-state gh-unavailable" role="status">
              <p>{view.side === 'from' ? '【選んだ版】' : view.side === 'to' ? '【現在の文書】' : ''}{view.message}</p>
              <p className="gh-hint">何も書き込んでいません。文書は変更されていません。</p>
            </div>
          )}

          {plan && (
            <>
              <dl className="rs-facts">
                <dt>書き換える文書</dt>
                <dd><code>{plan.path}</code>（開いているフォルダ内）</dd>
                <dt>復元する版</dt>
                <dd>{source?.title ?? ''}（{fmtBytes(plan.from.size)}・SHA-256 <code title={plan.from.hash}>{short(plan.from.hash)}</code>）</dd>
                <dt>現在の文書</dt>
                <dd>{fmtBytes(plan.to.size)}・SHA-256 <code title={plan.to.hash}>{short(plan.to.hash)}</code></dd>
              </dl>

              {view.kind !== 'done' && plan.identical && <p className="gh-state" role="status">選んだ版は現在の文書と完全に同じ内容です。復元は不要です。</p>}

              {view.kind !== 'done' && !plan.identical && (
                <>
                  <h3 className="rs-h">復元で変わる内容（現在 → 復元後）</h3>
                  <DiffPanel oldText={plan.to.text} {...(plan.to.bom ? { oldBom: true } : {})} newText={plan.from.text} {...(plan.from.bom ? { newBom: true } : {})} />
                  <div className="rs-warn" role="note">
                    <p><ShieldAlert aria-hidden="true" className="rs-icon" /><strong>復元すると、文書ファイルが選んだ版の内容に置き換わります。</strong>Gitのコミットや履歴は変更しません。</p>
                    <ul>
                      <li>置き換える前の現在の文書は、次の場所に<strong>退避</strong>します（<strong>暗号化されません</strong>）。退避できなかった場合、文書は変更しません。<br /><code className="rs-path">{plan.backup.location}</code></li>
                      <li>退避は文書ごとに新しい{plan.backup.keepPerDoc}件、フォルダごとに{Math.round(plan.backup.maxBytes / 1024 / 1024)}MiBまで残し、古いものから自動で削除します。不要になったら、上のフォルダをエクスプローラーで削除できます。</li>
                      <li><strong>他のエディタ・AIエージェント・同期アプリを止めてから</strong>復元してください。書き込みの直前に文書をもう一度確認し、変わっていれば中止します。ただし、その確認から置き換えまでのごく短い間に行われた他者の書き込みは検出できず、失われる場合があります。退避されるのは確認した時点の版で、その間の変更は退避に残りません。</li>
                      <li>書き込み後に内容（SHA-256）を照合し、結果をお知らせします。</li>
                    </ul>
                  </div>
                </>
              )}

              {view.kind === 'failed' && (
                <div className="gh-state gh-unavailable" role="alert">
                  <p>{view.result.message}</p>
                  {GUIDANCE[view.result.reason] && <p className="gh-hint">{GUIDANCE[view.result.reason]}</p>}
                  {view.result.backup && <p className="gh-hint">復元前の文書の退避: <code className="rs-path">{view.result.backup.file}</code></p>}
                </div>
              )}

              {view.kind === 'done' && (
                <div className="gh-notice rs-done" role="status">
                  <p><CheckCircle2 aria-hidden="true" className="rs-icon" /><strong>復元しました。</strong>書き込み後の内容（SHA-256 <code title={view.result.hash}>{short(view.result.hash)}</code>・{fmtBytes(view.result.size)}）が、選んだ版と一致することを確認しました。</p>
                  <p>復元前の文書の退避（暗号化されていません）: <code className="rs-path">{view.result.backup.file}</code></p>
                  {view.result.pruneFailed && <p className="gh-hint">古い退避ファイルの一部を削除できませんでした。容量が増える場合は、退避フォルダを手動で整理してください。</p>}
                </div>
              )}
            </>
          )}
        </div>
        <footer className="dialog-foot rs-foot">
          {view.kind === 'ready' && !view.plan.identical ? (
            <>
              <label className="snap-check rs-confirm">
                <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
                <span>上の内容を確認しました。他のエディタ・AI・同期アプリを止めたこと、置き換えの直前の極めて短い間に行われた他者の変更は失われ得ることを理解したうえで、現在の文書を退避し、選んだ版に置き換えます。</span>
              </label>
              <button type="button" className="btn" onClick={close}>キャンセル</button>
              <button type="button" className="btn btn-primary" onClick={apply} disabled={!understood}>この版で文書を置き換える</button>
            </>
          ) : (
            <>
              <span className="dialog-foot-note">{writing ? '書き込み中です。閉じずにお待ちください…' : '確認するだけでは、何も書き込みません。'}</span>
              {writing && <Loader2 aria-hidden="true" className="spin" />}
              <button type="button" className="btn btn-primary" onClick={close} disabled={writing}>閉じる</button>
            </>
          )}
        </footer>
      </div>
    </dialog>
  );
}
