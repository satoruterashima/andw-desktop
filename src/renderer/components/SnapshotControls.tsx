import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, ShieldAlert } from 'lucide-react';
import { CLEANUP_FAILED_MESSAGE, type SnapshotInitialResult, type SnapshotStatus } from '../../shared/snapshots';

export const formatBytes = (n: number): string => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/**
 * The workspace's snapshot status (null while loading / when it cannot be read). `reload` re-reads it after an operation.
 * The answer is tied to the folder it was asked for: after switching folders the previous folder's status is never returned, and a late answer for
 * the previous folder is dropped.
 */
export function useSnapshotStatus(rootId: string | null, active: boolean): { status: SnapshotStatus | null; failed: boolean; reload(): void } {
  const [state, setState] = useState<{ rootId: string; status: SnapshotStatus | null; failed: boolean } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active || !rootId) {
      setState(null);
      return;
    }
    let alive = true;
    Promise.resolve()
      .then(() => window.andw.snapshotStatus(rootId))
      .then(
        (s) => {
          if (alive) setState({ rootId, status: s, failed: s === null });
        },
        () => {
          if (alive) setState({ rootId, status: null, failed: true });
        },
      );
    return () => {
      alive = false;
    };
  }, [rootId, active, tick]);
  const own = state && state.rootId === rootId ? state : null;
  return { status: own?.status ?? null, failed: own?.failed ?? false, reload: useCallback(() => setTick((t) => t + 1), []) };
}

/**
 * What the user must understand before local history is turned on (docs/20 §3): where it is kept, how much, that it is NOT encrypted, and that it
 * is not a complete change log. Turning it on needs the checkbox; the document on screen is then saved once as the first version.
 */
/** "On" and "the first version is stored" are different facts: this is what the user is told after turning it on (null = nothing to add). */
export function initialMessage(initial: SnapshotInitialResult | undefined): string | null {
  if (!initial) return null;
  if (!initial.ok) return `ローカル履歴を有効にしました。ただし、表示中の文書の最初の版は保存できませんでした: ${initial.message} 文書を更新するか、「この版を残す」でもう一度保存できます。`;
  return initial.cleanupFailed ? `ローカル履歴を有効にし、最初の版を保存しました。${CLEANUP_FAILED_MESSAGE}` : null;
}

/**
 * True while this component instance is mounted. It is set in the effect SETUP (and cleared in the cleanup), so React StrictMode's
 * setup → cleanup → setup on mount leaves it true; only a real unmount makes it false for good — the instance never comes back, so an
 * answer that arrives afterwards cannot revive anything.
 */
function useMountedFlag(): { current: boolean } {
  const ref = useRef(false);
  useEffect(() => {
    ref.current = true;
    return () => {
      ref.current = false;
    };
  }, []);
  return ref;
}

interface EnableProps { rootId: string; docPath: string | null; status: SnapshotStatus; onChanged(message?: string): void }
/** One instance per folder (`key`): a different folder starts with its own confirmation, and an answer meant for another folder's instance is dropped on unmount. */
export function EnableForm(props: EnableProps) {
  return <EnableFormOf key={props.rootId} {...props} />;
}
function EnableFormOf({ rootId, docPath, status, onChanged }: EnableProps) {
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useMountedFlag();
  const enable = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await window.andw.snapshotConfigure({ rootId, enabled: true, confirm: true, ...(docPath ? { initialPath: docPath } : {}) });
      if (!alive.current) return;
      if (r.ok) onChanged(initialMessage(r.initial) ?? undefined);
      else setError(r.message);
    } catch {
      if (alive.current) setError('有効にできませんでした。');
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return (
    <div className="snap-enable">
      <p className="snap-lead">Gitがなくても、この文書の過去の内容をこのPCに保存して、あとから比較できます。使う前に、次を確認してください。</p>
      <ul className="snap-facts">
        <li>保存先: <code title={status.location}>{status.location}</code>（ANDW専用のデータ領域。あなたの文書のフォルダには何も書き込みません）</li>
        <li>上限: 1文書あたり {status.limits.maxVersionsPerDoc} 版、このフォルダ全体で {formatBytes(status.limits.maxBytes)}。超えると古い自動保存の版から自動で削除します（手動で残した版は削除しません）。</li>
        <li><strong>保存内容は暗号化されません。</strong>文書の本文がそのまま、このPCのユーザーアカウントのフォルダに残ります。機密を含む文書がある場合は有効にしないでください。</li>
        <li>履歴は完全な変更履歴ではありません。ANDWを起動している間に、表示中の文書が変わったことを検知できた場合だけ保存します（検知の取りこぼし、アプリが動いていない間の変更は記録されません）。</li>
        <li>いつでも無効にできます。無効にしても履歴は残り、削除は内容を確認してから行います。</li>
      </ul>
      <label className="snap-check">
        <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
        上記（保存先・上限・暗号化されないこと・完全な履歴ではないこと）を理解しました
      </label>
      <button type="button" className="btn btn-primary" onClick={enable} disabled={!understood || busy}>
        {busy ? <Loader2 aria-hidden="true" className="spin" /> : null}
        ローカル履歴を有効にする{docPath ? '（表示中の文書を1版保存）' : ''}
      </button>
      {error && <p className="gh-hint snap-error" role="alert">{error}</p>}
    </div>
  );
}

type Pending = null | { kind: 'delete-and-disable' | 'clear' };

/** Turning off, deleting. A deletion shows exactly what will go (versions and size) and needs an explicit confirmation of THAT state. */
interface ManageProps { rootId: string; status: SnapshotStatus; onChanged(): void }
export function ManageForm(props: ManageProps) {
  return <ManageFormOf key={props.rootId} {...props} />;
}
function ManageFormOf({ rootId, status, onChanged }: ManageProps) {
  const [pending, setPending] = useState<Pending>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const alive = useMountedFlag();
  const { events, bytes } = status.usage;

  const run = async (job: () => Promise<{ ok: true; text: string } | { ok: false; message: string }>) => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await job();
      if (!alive.current) return;
      if (r.ok) {
        setMessage({ tone: 'ok', text: r.text });
        setPending(null);
        setConfirmed(false);
        onChanged();
      } else setMessage({ tone: 'error', text: r.message });
    } catch {
      if (alive.current) setMessage({ tone: 'error', text: '操作できませんでした。' });
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const disableKeep = () => run(async () => { const r = await window.andw.snapshotConfigure({ rootId, enabled: false }); return r.ok ? { ok: true, text: 'ローカル履歴を無効にしました（保存済みの履歴は残しています）。' } : r; });
  const disableDelete = () => run(async () => { const r = await window.andw.snapshotConfigure({ rootId, enabled: false, deleteHistory: true, expected: { events, bytes } }); return r.ok ? { ok: true, text: `無効にして、履歴 ${r.deleted?.events ?? 0} 版（${formatBytes(r.deleted?.bytes ?? 0)}）を削除しました。` } : r; });
  const clearAll = () => run(async () => { const r = await window.andw.snapshotClear({ rootId, expected: { events, bytes } }); return r.ok ? { ok: true, text: `履歴 ${r.deleted.events} 版（${formatBytes(r.deleted.bytes)}）を削除しました。` } : r; });

  return (
    <div className="snap-manage">
      <p className="snap-usage" role="status">
        {status.enabled ? 'ローカル履歴は有効です。' : 'ローカル履歴は無効です（保存済みの履歴は残っています）。'}
        保存済み: {status.usage.events} 版（{status.usage.docs} 文書、{formatBytes(status.usage.bytes)}／上限 {formatBytes(status.limits.maxBytes)}）。1文書あたり最大 {status.limits.maxVersionsPerDoc} 版。
      </p>
      <p className="gh-hint">保存先: <code title={status.location}>{status.location}</code>　<strong>暗号化されません。</strong></p>
      {status.notice && <p className="gh-notice snap-error" role="alert"><ShieldAlert aria-hidden="true" className="snap-icon" />{status.notice.kind === 'save-failed' ? `最近の自動保存で履歴を保存できませんでした${status.notice.path ? `（${status.notice.path}）` : ''}: ` : ''}{status.notice.message}</p>}
      {status.recovered && <p className="gh-notice" role="status"><ShieldAlert aria-hidden="true" className="snap-icon" />破損した履歴の索引を検出したため、退避して（*.corrupt-*）、その文書の履歴を空から始めました。退避したファイルは「履歴を全て削除」まで残ります。</p>}
      {!pending && (
        <div className="snap-actions">
          {status.enabled && <button type="button" className="btn" onClick={disableKeep} disabled={busy}>無効にする（履歴は残す）</button>}
          {status.enabled && <button type="button" className="btn" onClick={() => setPending({ kind: 'delete-and-disable' })} disabled={busy || events === 0}>無効にして履歴を削除…</button>}
          <button type="button" className="btn" onClick={() => setPending({ kind: 'clear' })} disabled={busy || (events === 0 && !status.recovered)}>履歴を全て削除…</button>
        </div>
      )}
      {pending && (
        <div className="snap-confirm" role="group" aria-label="削除の確認">
          <p>
            このフォルダのローカル履歴 <strong>{events} 版（{formatBytes(bytes)}）</strong>を削除します。元に戻せません。あなたの文書（Markdown・ANDW.md）と、他のフォルダの履歴は削除しません。
            {pending.kind === 'delete-and-disable' ? '同時にローカル履歴を無効にします。' : ''}
          </p>
          <label className="snap-check">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            上記の内容を確認し、削除します
          </label>
          <div className="snap-actions">
            <button type="button" className="btn btn-primary" disabled={!confirmed || busy} onClick={pending.kind === 'clear' ? clearAll : disableDelete}>
              {busy ? <Loader2 aria-hidden="true" className="spin" /> : null}
              削除する
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => { setPending(null); setConfirmed(false); }}>やめる</button>
          </div>
        </div>
      )}
      {message && <p className={`gh-hint${message.tone === 'error' ? ' snap-error' : ''}`} role={message.tone === 'error' ? 'alert' : 'status'}>{message.text}</p>}
    </div>
  );
}
