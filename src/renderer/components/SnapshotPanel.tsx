import { useEffect, useRef, useState } from 'react';
import { FileDiff, Loader2, Pin } from 'lucide-react';
import { CLEANUP_FAILED_MESSAGE, type SnapshotEvent } from '../../shared/snapshots';
import type { DiffTarget } from './DiffDialog';
import { EnableForm, ManageForm, formatBytes, useSnapshotStatus } from './SnapshotControls';

interface Props {
  rootId: string | null;
  /** Root-relative path of the document on screen. */
  docPath: string | null;
  /** Only the visible tab loads anything. */
  active: boolean;
  /** Why Git is not used here (shown as a note), or null. */
  gitNote: string | null;
  /** Changes when the document was rewritten by a restore: the list is read again. */
  refreshKey?: number;
  onCompare(from: DiffTarget, to: DiffTarget): void;
}

const formatDate = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '日時不明';
  return new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'medium' }).format(d);
};
const kindLabel = (e: SnapshotEvent): string => (e.kind === 'manual' ? '手動（ピン止め）' : '自動保存');
const titleOf = (e: SnapshotEvent): string => `${formatDate(e.at)} ${e.kind === 'manual' ? '手動' : '自動'}`;

/** Every piece of state below belongs to ONE target (folder + document): state of another target is never shown. */
type List = { key: string | null; kind: 'loading' } | { key: string | null; kind: 'ready'; events: SnapshotEvent[]; enabled: boolean; recovered: boolean; docBytes: number } | { key: string | null; kind: 'error'; message: string };
interface Ui {
  key: string | null;
  picked: string[];
  note: string | null;
  showEnable: boolean;
}
const freshUi = (key: string | null): Ui => ({ key, picked: [], note: null, showEnable: false });

/**
 * The "local history" tab of the history dialog: snapshots of this document kept by ANDW itself, usable without Git.
 * Local versions are listed on their own — nothing here is mixed into the Git list and no commit is ever invented.
 */
export function SnapshotPanel({ rootId, docPath, active, gitNote, refreshKey = 0, onCompare }: Props) {
  const { status, failed, reload } = useSnapshotStatus(rootId, active);
  const target = rootId && docPath ? `${rootId}
${docPath}` : null;
  const targetRef = useRef(target);
  targetRef.current = target;
  const [listState, setList] = useState<List>({ key: null, kind: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const [uiState, setUi] = useState<Ui>(freshUi(null));
  const [saving, setSaving] = useState(false);
  // What was loaded / chosen for another folder or document is not this one's: it reads as "not loaded yet" (nothing stale is drawn, not even for a frame).
  const list: List = listState.key === target ? listState : { key: target, kind: 'loading' };
  const ui: Ui = uiState.key === target ? uiState : freshUi(target);
  const { picked, note, showEnable } = ui;
  /** Updates the UI state of `key`; ignored when the user has moved on to another target meanwhile (a late answer must not land on the new one). */
  const patch = (key: string | null, p: Partial<Ui>) => {
    if (targetRef.current !== key) return;
    setUi((prev) => ({ ...(prev.key === key ? prev : freshUi(key)), ...p, key }));
  };

  useEffect(() => {
    setSaving(false);
  }, [target]);

  useEffect(() => {
    if (!active || !rootId || !docPath) return;
    let alive = true;
    const key = `${rootId}
${docPath}`;
    patch(key, { picked: [] });
    // a refresh of the SAME target keeps what is on screen until the new list arrives; another target starts from "loading"
    setList((prev) => (prev.kind === 'ready' && prev.key === key ? prev : { key, kind: 'loading' }));
    Promise.resolve()
      .then(() => window.andw.snapshotList({ rootId, path: docPath }))
      .then(
        (r) => {
          if (!alive) return;
          setList(r.ok ? { key, kind: 'ready', events: r.events, enabled: r.enabled, recovered: r.recovered, docBytes: r.docBytes } : { key, kind: 'error', message: r.message });
        },
        () => alive && setList({ key, kind: 'error', message: 'ローカル履歴を取得できませんでした。' }),
      );
    return () => {
      alive = false;
    };
  }, [active, rootId, docPath, reloadKey, refreshKey]);

  const refresh = () => {
    reload();
    setReloadKey((k) => k + 1);
  };

  if (!active) return null;
  if (failed || list.kind === 'error') return <p className="gh-state gh-unavailable" role="status">{list.kind === 'error' ? list.message : 'ローカル履歴の状態を取得できませんでした。'}</p>;
  if (!status || list.kind === 'loading') return <p className="gh-state" role="status"><Loader2 aria-hidden="true" className="spin" />ローカル履歴を読み込んでいます…</p>;
  if (!rootId) return null;

  const events = list.events;
  const noHistoryYet = !status.enabled && events.length === 0;

  const togglePick = (id: string) => patch(target, { picked: picked.includes(id) ? picked.filter((x) => x !== id) : picked.length >= 2 ? [picked[1]!, id] : [...picked, id] });
  const comparePicked = () => {
    if (picked.length !== 2) return;
    const idx = (id: string) => events.findIndex((e) => e.id === id); // newest first
    const [older, newer] = idx(picked[0]!) > idx(picked[1]!) ? [picked[0]!, picked[1]!] : [picked[1]!, picked[0]!];
    const o = events.find((e) => e.id === older);
    const n = events.find((e) => e.id === newer);
    if (o && n) onCompare({ ref: { kind: 'snapshot', id: o.id }, title: titleOf(o) }, { ref: { kind: 'snapshot', id: n.id }, title: titleOf(n) });
  };
  const compareWithCurrent = (e: SnapshotEvent) => onCompare({ ref: { kind: 'snapshot', id: e.id }, title: titleOf(e) }, { ref: { kind: 'current' }, title: '現在の文書' });
  const keep = async () => {
    if (!docPath) return;
    const key = target;
    setSaving(true);
    patch(key, { note: null });
    try {
      const r = await window.andw.snapshotCapture({ rootId, path: docPath, manual: true });
      const done = r.ok ? (r.outcome === 'unchanged' ? 'この内容は既に手動で残してあります。' : r.outcome === 'promoted' ? '直前の自動保存の版を、手動で残す版（ピン止め）にしました。' : 'この版を残しました（ピン止め）。') : r.message;
      patch(key, { note: r.ok && r.cleanupFailed ? `${done} ${CLEANUP_FAILED_MESSAGE}` : done });
      if (targetRef.current === key) refresh();
    } catch {
      patch(key, { note: '保存できませんでした。' });
    } finally {
      if (targetRef.current === key) setSaving(false);
    }
  };

  return (
    <div className="snap-panel">
      {gitNote && <p className="gh-hint">Gitの履歴: {gitNote}</p>}
      {(list.recovered || status.recovered) && <p className="gh-notice" role="status">履歴の索引が破損していたため退避し（*.corrupt-*）、その文書の履歴を空から始めました。</p>}

      {noHistoryYet || showEnable ? (
        <EnableForm rootId={rootId} docPath={docPath} status={status} onChanged={(message) => { patch(target, { showEnable: false, note: message ?? null }); refresh(); }} />
      ) : (
        <>
          <p className="snap-usage" role="status">
            {status.enabled ? 'ローカル履歴は有効です。' : 'ローカル履歴は無効です（新しい版は保存されません）。'}
            この文書: {events.length} 版（{formatBytes(list.docBytes)}）。フォルダ全体: {status.usage.events} 版・{formatBytes(status.usage.bytes)} / {formatBytes(status.limits.maxBytes)}。
          </p>
          <p className="gh-compare-bar">
            <button type="button" className="btn" onClick={keep} disabled={!status.enabled || saving || !docPath}>
              {saving ? <Loader2 aria-hidden="true" className="spin" /> : <Pin aria-hidden="true" />}この版を残す
            </button>
            <button type="button" className="btn" onClick={comparePicked} disabled={picked.length !== 2}><FileDiff aria-hidden="true" />選んだ2版を比較</button>
            {!status.enabled && <button type="button" className="btn" onClick={() => patch(target, { showEnable: true })}>有効にする…</button>}
            <span className="gh-hint">{picked.length === 2 ? '2つの版を選びました。' : `比較する版を2つ選ぶか、各行の「現在と比較」を押してください（選択中: ${picked.length}）。`}</span>
          </p>
          {note && <p className="gh-hint" role="status">{note}</p>}
          {events.length === 0 ? (
            <p className="gh-state" role="status">この文書には、まだ保存された版がありません。文書が更新されると自動で保存されます（または「この版を残す」）。</p>
          ) : (
            <ol className="gh-list" aria-label={`ローカル履歴 ${events.length}版`}>
              {events.map((e) => (
                <li key={e.id} className="gh-item">
                  <div className="gh-item-head">
                    <input type="checkbox" className="gh-pick" checked={picked.includes(e.id)} disabled={e.status === 'broken'} onChange={() => togglePick(e.id)} aria-label={`比較に選ぶ: ${titleOf(e)}`} />
                    <div className="gh-item-body">
                      <span className="gh-subject">{formatDate(e.at)}</span>
                      <span className="gh-meta">
                        <span className={`snap-kind${e.pinned ? ' is-pinned' : ''}`}>{e.pinned ? <Pin aria-hidden="true" className="snap-icon" /> : null}{kindLabel(e)}</span>
                        <span>{formatBytes(e.size)}</span>
                        {e.status === 'broken' && <span className="snap-broken">保存内容が欠けているため比較できません</span>}
                      </span>
                    </div>
                    <span className="gh-item-actions">
                      <button type="button" className="btn" disabled={e.status === 'broken'} onClick={() => compareWithCurrent(e)} aria-label={`現在の文書と比較: ${titleOf(e)}`}>現在と比較</button>
                    </span>
                  </div>
                </li>
              ))}
            </ol>
          )}
          <details className="snap-details">
            <summary>ローカル履歴の管理（容量・無効化・削除）</summary>
            <ManageForm rootId={rootId} status={status} onChanged={refresh} />
          </details>
        </>
      )}
    </div>
  );
}
