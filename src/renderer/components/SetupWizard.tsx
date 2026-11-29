import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, CircleAlert, FilePlus2, Loader2, ShieldCheck, TriangleAlert, X } from 'lucide-react';
import { DOCUMENT_ROLES, type DocumentRole, type RootSnapshot, type SetupTarget, type TreeNode } from '../../shared/model';
import type { SetupAddCommitResult, SetupAddPreview, SetupCommitResult, SetupPreview } from '../../shared/ipc';
import { addTargetProblem, limitCandidates, relativeTo, resolveDocumentOwner } from '../../shared/setup-add';
import { joinRelative } from '../../shared/relative-path';
import { MAX_SETUP_DOCUMENTS, checkDraft, checkId, checkName, suggestId, suggestRole, targetIdentityProblem, type SetupDraft } from '../../shared/setup-create';
import { ROLE_META } from '../roles';
import { openDialogFx } from '../fx/rich';

type Created = Extract<SetupCommitResult, { ok: true }>;
type AddCreated = Extract<SetupAddCommitResult, { ok: true }>;
interface Props {
  /** `create` = a new ANDW.md. `add` = append documents to the EXISTING ANDW.md of a configured Project. Fixed at open time. */
  mode?: 'create' | 'add';
  /** Root-relative path of the document the wizard was opened from: selected as a candidate (never anything else). */
  preselect?: string;
  snapshot: RootSnapshot;
  target: SetupTarget;
  onClose(): void;
  /** The file was created / changed and verified. Called once (even if the dialog was closed meanwhile). */
  onCreated(rootId: string, result: Created | AddCreated): void;
  /** The state shown is out of date (a file appeared / changed): the caller refreshes the folder quietly. */
  onRefresh(rootId: string): void;
}
interface Candidate {
  /** Relative to the folder that will hold the ANDW.md. */
  path: string;
  checked: boolean;
  id: string;
  role: DocumentRole;
  /** The role proposed from the file name (never read from the file). The badge shows only while the role still is that proposal. */
  suggested: DocumentRole;
}
type Step = 1 | 2 | 3;
type View =
  | { kind: 'form' }
  | { kind: 'loading' }
  | { kind: 'ready'; preview: SetupPreview | SetupAddPreview }
  | { kind: 'creating'; preview: SetupPreview | SetupAddPreview }
  | { kind: 'refused'; code: string; message: string }
  | { kind: 'failed'; message: string; code: string; created: boolean | 'unknown'; path?: string; /** The REAL backup file Main reported (never the preview's folder). Absent = none known. */ backup?: string }
  | { kind: 'done'; result: Created | AddCreated };

const STEP_LABEL: Record<Step, string> = { 1: '基本情報', 2: '文書の登録', 3: '最終確認' };
const RETRYABLE = new Set(['stale', 'token-invalid', 'token-used', 'token-expired', 'pin-failed', 'token-mismatch', 'write-failed', 'backup-failed']);
const isAddPreview = (p: SetupPreview | SetupAddPreview): p is SetupAddPreview => 'originalSha256' in p;
const fmtBytes = (n: number): string => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KiB`);

/** The one edit as `-` / `+` lines (an empty `[]` that is replaced shows as removed). */
function diffText(p: SetupAddPreview): string {
  const del = p.diff.removed === '' ? [] : [`- ${p.diff.removed.replace(/^[ \t]+/, '')}`];
  const add = p.diff.added.replace(/^\r?\n/, '').split(/\r?\n/).map((l) => `+ ${l}`);
  return [...del, ...add].join('\n');
}

/** Markdown files (.md) of the tree under `dir`, relative to it. Symlinks are never in the tree; the main process checks every one again. */
function collect(tree: TreeNode[], dir: string): string[] {
  const prefix = dir === '' ? '' : `${dir}/`;
  const out: string[] = [];
  const walk = (nodes: TreeNode[]): void => {
    for (const n of nodes) {
      if (n.kind === 'dir') {
        if (n.children) walk(n.children);
      } else if (n.path.startsWith(prefix) && /\.md$/i.test(n.path)) {
        const rel = n.path.slice(prefix.length);
        if (rel.toLowerCase() !== 'andw.md') out.push(rel);
      }
    }
  };
  walk(tree);
  return out;
}

function uniqueIds(paths: string[], taken: string[] = []): string[] {
  const used = new Set<string>(taken);
  return paths.map((p) => {
    const base = suggestId((p.split('/').pop() ?? p).replace(/\.md$/i, ''), 'doc');
    let id = base;
    for (let i = 2; used.has(id); i++) id = `${base.slice(0, 120)}-${i}`;
    used.add(id);
    return id;
  });
}

/**
 * New ANDW.md in three screens. Nothing is written before the last screen's confirm button; "確認" only asks main for a
 * preview (read-only). The destination and the file text shown are produced by main; this screen never sends a path or file text to write.
 */
export function SetupWizard({ snapshot, target, mode = 'create', preselect, onClose, onCreated, onRefresh }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const rootId = snapshot.rootId;
  const snapRef = useRef(snapshot);
  snapRef.current = snapshot;
  const usedFingerprint = useRef(target.fingerprint);
  const prepSeq = useRef(0);
  // The target this wizard was opened for, fixed here: a retry may only ever use THIS folder, whatever the refreshed snapshot now says.
  const opened = useRef({ targetId: target.targetId, kind: target.kind, name: target.name, dirPath: target.dirPath, definitionPath: target.definitionPath });
  const rootIdRef = useRef(rootId);
  rootIdRef.current = snapshot.rootId;
  const mountedRoot = useRef(rootId);
  const onCreatedRef = useRef(onCreated);
  onCreatedRef.current = onCreated;
  const alive = useRef(true);
  const busy = useRef(false);
  const tokenRef = useRef<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const firstStep = useRef(true);

  const adding = mode === 'add';
  const fixedProject = target.kind === 'project';
  // add mode: the Project whose ANDW.md is extended, and what it already registers (kept exactly as it is)
  const addProject = adding ? snapshot.projects.find((p) => p.dirPath === target.dirPath) : undefined;
  const existingIds = useMemo(() => (addProject ? addProject.documents.map((d) => d.id) : []), [addProject]);
  const folderLabel = target.dirPath === '' ? snapshot.folderName : target.dirPath;
  const [step, setStep] = useState<Step>(1);
  const [view, setView] = useState<View>({ kind: 'form' });
  const [kind, setKind] = useState<'project' | 'workspace'>('project');
  const [name, setName] = useState(fixedProject ? target.name : snapshot.folderName);
  const [id, setId] = useState(fixedProject ? target.targetId.slice('project:'.length) : suggestId(snapshot.folderName, 'project'));
  const candidatePaths = useMemo(() => {
    const all = collect(snapshot.tree, target.dirPath);
    if (!adding) return all;
    // add mode: only Markdown that is not registered yet AND belongs to exactly this Project (the main process checks both again)
    const registered = new Set((addProject?.documents ?? []).map((d) => d.path.toLowerCase()));
    return all.filter((rel) => {
      const full = joinRelative(target.dirPath, rel);
      if (registered.has(full.toLowerCase())) return false;
      const owner = resolveDocumentOwner(snapshot, full);
      return owner.ok && owner.target.targetId === target.targetId;
    });
  }, [snapshot, target.dirPath, target.targetId, adding, addProject]);
  const preRel = preselect !== undefined ? relativeTo(preselect, target.dirPath) : undefined;
  const [rows, setRows] = useState<Candidate[]>(() => {
    const paths = limitCandidates(candidatePaths, MAX_SETUP_DOCUMENTS, preRel); // the cap stays; the document that was clicked is never cut off by it
    const ids = uniqueIds(paths, existingIds);
    return paths.map((path, i) => { const suggested = suggestRole(path); return { path, checked: preRel !== undefined && path.toLowerCase() === preRel.toLowerCase(), id: ids[i] ?? 'doc', role: suggested, suggested }; });
  });
  const moreCandidates = candidatePaths.length > MAX_SETUP_DOCUMENTS;

  const discardToken = useCallback(() => {
    const t = tokenRef.current;
    tokenRef.current = null;
    if (t) void Promise.resolve(adding ? window.andw.setupAddCancel(t) : window.andw.setupCancel(t)).catch(() => undefined);
  }, [adding]);

  useEffect(() => {
    const dialog = ref.current;
    alive.current = true;
    if (dialog && !dialog.open) dialog.showModal();
    if (dialog) openDialogFx(dialog);
    (nameRef.current ?? bodyRef.current?.querySelector<HTMLElement>('.sw-h'))?.focus(); // `autoFocus` runs before the dialog is open: focus the first field (add mode: the step heading) explicitly
    return () => {
      alive.current = false;
      discardToken(); // closing / switching folders makes any preview useless
    };
  }, [discardToken]);

  useEffect(() => {
    if (snapshot.rootId !== mountedRoot.current) onClose(); // another folder: this dialog is about the old one
  }, [snapshot.rootId, onClose]);

  // After a step change, keyboard / screen-reader focus moves to the new step's heading.
  useEffect(() => {
    if (firstStep.current) {
      firstStep.current = false;
      return;
    }
    bodyRef.current?.querySelector<HTMLElement>('.sw-h')?.focus();
  }, [step]);

  const draft: SetupDraft = useMemo(
    () => ({ kind, name, ...(kind === 'project' ? { id } : {}), documents: kind === 'project' ? rows.filter((r) => r.checked).map((r) => ({ id: r.id, role: r.role, path: r.path })) : [] }),
    [kind, name, id, rows],
  );
  const nameProblem = checkName(name);
  const idProblem = kind === 'project' ? checkId(id, 'Project ID') : null;
  const rowProblems = useMemo(() => {
    const seen = new Map<string, number>();
    for (const r of rows) if (r.checked) seen.set(r.id, (seen.get(r.id) ?? 0) + 1);
    return rows.map((r) => (!r.checked ? null : checkId(r.id, '文書ID') ?? ((seen.get(r.id) ?? 0) > 1 ? '文書IDが重複しています。' : existingIds.includes(r.id) ? 'この文書IDは、既にANDW.mdで使われています。別のIDにしてください。' : null)));
  }, [rows, existingIds]);
  const selectedCount = rows.filter((r) => r.checked).length;
  const allRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (allRef.current) allRef.current.indeterminate = selectedCount > 0 && selectedCount < rows.length;
  }, [selectedCount, rows.length]);
  const step1Ok = adding || (!nameProblem && !idProblem);
  const step2Ok = rowProblems.every((p) => p === null) && selectedCount <= MAX_SETUP_DOCUMENTS && (!adding || selectedCount >= 1);

  const writing = view.kind === 'creating';
  const close = () => {
    if (!writing) onClose();
  };

  /**
   * `afterStale`: the previous attempt was refused as out of date. Ask for a refresh and wait (briefly) until the screen's own state of this
   * target has changed, then use THAT state: the target captured when the wizard opened is never reused once it is known to be old.
   */
  const prepare = useCallback(async (afterStale = false) => {
    const mine = rootIdRef.current;
    const find = () => snapRef.current.setupTargets.find((t) => t.targetId === target.targetId);
    if (afterStale) {
      onRefresh(mine);
      const started = Date.now();
      while (alive.current && Date.now() - started < 6000 && find()?.fingerprint === usedFingerprint.current) await new Promise((r) => setTimeout(r, 150));
      if (!alive.current || rootIdRef.current !== mine) return;
    }
    const live = find();
    const problem = adding ? addTargetProblem(opened.current, live) : targetIdentityProblem(opened.current, live);
    if (problem || !live) {
      discardToken();
      setView({ kind: 'refused', code: 'target-changed', message: problem ?? '' });
      return;
    }
    usedFingerprint.current = live.fingerprint;
    const checked = adding ? ({ ok: true as const, draft }) : checkDraft(draft);
    if (!checked.ok) {
      setView({ kind: 'refused', code: checked.code, message: checked.message });
      return;
    }
    discardToken();
    const mySeq = ++prepSeq.current;
    setView({ kind: 'loading' });
    const expected = { status: live.status, kind: live.kind, dirPath: live.dirPath, definitionPath: live.definitionPath, fingerprint: live.fingerprint };
    let res: { ok: true; preview: SetupPreview | SetupAddPreview } | { ok: false; code: string; message: string };
    try {
      res = adding
        ? await window.andw.setupAddPrepare({ rootId: mine, targetId: target.targetId, expected, draft: { documents: draft.documents } })
        : await window.andw.setupPrepare({ rootId: mine, targetId: target.targetId, expected, draft: checked.draft });
    } catch {
      res = { ok: false, code: 'invalid-request', message: '内容を確認できませんでした。何も書き込んでいません。' };
    }
    if (!alive.current || rootIdRef.current !== mine || mySeq !== prepSeq.current) { // closed / another folder / a newer request: this answer is not for the screen
      if (res.ok) void Promise.resolve(adding ? window.andw.setupAddCancel(res.preview.token) : window.andw.setupCancel(res.preview.token)).catch(() => undefined);
      return;
    }
    if (res.ok) {
      tokenRef.current = res.preview.token;
      setView({ kind: 'ready', preview: res.preview });
    } else {
      setView({ kind: 'refused', code: res.code, message: res.message });
      if (res.code === 'stale' || res.code === 'exists' || res.code === 'target-not-found' || res.code === 'unavailable') onRefresh(mine);
    }
  }, [draft, target.targetId, discardToken, onRefresh, adding]);

  const goStep = (next: Step) => {
    if (writing || busy.current) return;
    if (next < 3) {
      discardToken();
      setView({ kind: 'form' });
    }
    setStep(next);
    if (next === 3) void prepare();
  };

  const commit = async () => {
    if (view.kind !== 'ready' || busy.current) return;
    const preview = view.preview;
    const mine = rootIdRef.current;
    busy.current = true; // synchronous: a second click in the same frame cannot start a second write
    tokenRef.current = null; // the token is consumed by this attempt
    setView({ kind: 'creating', preview });
    type Outcome = { ok: true; result: Created | AddCreated } | { ok: false; message: string; code: string; created: boolean | 'unknown'; path?: string; backup?: string };
    let out: Outcome;
    try {
      if (isAddPreview(preview)) {
        const r = await window.andw.setupAddCommit({ rootId: mine, token: preview.token, sha256: preview.sha256, originalSha256: preview.originalSha256 });
        out = r.ok ? { ok: true, result: r } : { ok: false, message: r.message, code: r.code, created: r.changed, path: r.path ?? (r.changed === false ? undefined : preview.absolutePath), ...(r.backup?.file ? { backup: r.backup.file } : {}) };
      } else {
        const r = await window.andw.setupCommit({ rootId: mine, token: preview.token, sha256: preview.sha256 });
        out = r.ok ? { ok: true, result: r } : { ok: false, message: r.message, code: r.code, created: r.created, ...(r.path ? { path: r.path } : {}) };
      }
    } catch {
      out = { ok: false, code: 'write-failed', message: '結果不明です。結果を受け取れませんでした。対象のフォルダのANDW.mdを確認してください。', created: 'unknown', ...(isAddPreview(preview) ? { path: preview.absolutePath } : {}) };
    }
    busy.current = false;
    if (out.ok) onCreatedRef.current(mine, out.result); // the file DID get created / changed: tell the app even if this dialog was closed
    if (!alive.current || rootIdRef.current !== mine) return;
    if (out.ok) setView({ kind: 'done', result: out.result });
    else {
      setView({ kind: 'failed', message: out.message, code: out.code, created: out.created, ...(out.path ? { path: out.path } : {}), ...(out.backup ? { backup: out.backup } : {}) });
      onRefresh(mine);
    }
  };

  /** Select / deselect every candidate that is LISTED. Ids and roles the user edited are never reset. */
  const setAll = (checked: boolean) => setRows((prev) => prev.map((r) => (r.checked === checked ? r : { ...r, checked })));
  const setRow = (index: number, patch: Partial<Candidate>) => setRows((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  const finished = view.kind === 'done';
  const anyPreview = view.kind === 'ready' || view.kind === 'creating' ? view.preview : null;
  const preview = anyPreview && !isAddPreview(anyPreview) ? anyPreview : null;
  const addPreview = anyPreview && isAddPreview(anyPreview) ? anyPreview : null;
  const labels: Record<Step, string> = adding ? { 1: '対象の確認', 2: '文書の選択', 3: '最終確認' } : STEP_LABEL;

  return (
    <dialog
      ref={ref}
      className="dialog sw-dialog"
      aria-labelledby="sw-title"
      onCancel={(e) => { e.preventDefault(); close(); }}
      onClose={() => { if (!ref.current?.open) onClose(); }}
      onClick={(e) => { if (e.target === ref.current) close(); }}
    >
      <div className="dialog-panel">
        <header className="dialog-head">
          <h2 id="sw-title"><FilePlus2 aria-hidden="true" />{adding ? 'ANDW.mdに文書を追加' : 'ANDWで初期設定'}</h2>
          <button type="button" className="icon-btn" onClick={close} disabled={writing} aria-label="閉じる"><X aria-hidden="true" /></button>
        </header>

        <ol className="sw-steps" aria-label="手順">
          {([1, 2, 3] as Step[]).map((s) => (
            <li key={s} className={`sw-step${step === s ? ' is-current' : ''}${s < step || finished ? ' is-done' : ''}`} {...(step === s ? { 'aria-current': 'step' as const } : {})}>
              <span className="sw-step-no">{s}</span>{labels[s]}
            </li>
          ))}
        </ol>

        <div className="dialog-body sw-body" ref={bodyRef}>
          {step === 1 && (
            <section aria-labelledby="sw-h1" className="sw-section">
              <h3 id="sw-h1" className="sw-h" tabIndex={-1}>{adding ? '① 対象の確認' : '① 基本情報'}</h3>
              {adding && (
                <>
                  <dl className="sw-facts" data-testid="sw-add-facts">
                    <dt>対象のフォルダ</dt>
                    <dd><code>{folderLabel}</code>（{fixedProject && snapshot.kind === 'workspace' ? 'Workspaceに登録されたProject' : '開いているProject'}）</dd>
                    <dt>Project</dt>
                    <dd>{target.name}（<code>{target.targetId === 'root' ? (addProject?.id ?? '') : target.targetId.slice('project:'.length)}</code>）</dd>
                    <dt>既存のANDW.md</dt>
                    <dd>あります。<strong>名前・ID・登録済みの文書（{addProject?.documents.length ?? 0}件）はそのまま</strong>で、<code>documents</code>に新しい文書だけを追記します</dd>
                  </dl>
                  <p className="sw-note">ANDW.mdのコメント・並び順・本文は変更しません。最後の確認画面で、変更前との差分と、変更後のANDW.md全文を確認できます。確認するだけでは何も書き込みません。</p>
                </>
              )}
              {!adding && (<>
              <dl className="sw-facts">
                <dt>対象のフォルダ</dt>
                <dd><code>{folderLabel}</code>（{fixedProject ? 'Workspaceに登録されたProject' : snapshot.kind === 'quick' ? '開いているフォルダ' : '開いているフォルダ'}）</dd>
                <dt>既存のANDW.md</dt>
                <dd>ありません（<strong>既存のANDW.mdは上書きしません</strong>）</dd>
              </dl>
              <fieldset className="sw-field" disabled={fixedProject}>
                <legend>種類</legend>
                <label className="sw-radio"><input type="radio" name="sw-kind" checked={kind === 'project'} onChange={() => setKind('project')} />Project（文書の一覧を持つ）</label>
                {!fixedProject && <label className="sw-radio"><input type="radio" name="sw-kind" checked={kind === 'workspace'} onChange={() => setKind('workspace')} />Workspace（複数のProjectをまとめる。projectsは空で作成）</label>}
                {fixedProject && <p className="sw-note">Workspaceに登録されたProjectは、type: project・登録済みのIDで固定です。</p>}
              </fieldset>
              <label className="sw-field">
                <span>表示名</span>
                <input ref={nameRef} className="sw-input" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={nameProblem !== null} aria-describedby="sw-name-err" maxLength={400} />
                <span id="sw-name-err" className="sw-err" role={nameProblem ? 'alert' : undefined}>{nameProblem}</span>
              </label>
              {kind === 'project' && (
                <label className="sw-field">
                  <span>Project ID <small>（英小文字・数字・ハイフン。自動では変換しません）</small></span>
                  <input className="sw-input sw-mono" value={id} onChange={(e) => setId(e.target.value)} readOnly={fixedProject} aria-invalid={idProblem !== null} aria-describedby="sw-id-err" maxLength={200} spellCheck={false} />
                  <span id="sw-id-err" className="sw-err" role={idProblem ? 'alert' : undefined}>{idProblem}</span>
                </label>
              )}
              </>)}
            </section>
          )}

          {step === 2 && (
            <section aria-labelledby="sw-h2" className="sw-section">
              <h3 id="sw-h2" className="sw-h" tabIndex={-1}>{adding ? '② 追加する文書' : '② 文書の登録'}</h3>
              {!adding && kind === 'workspace' ? (
                <p className="sw-note" data-testid="sw-workspace-note">Workspaceには文書を登録しません。<code>projects: []</code>（空）で作成します。Projectは、各フォルダでANDWの初期設定をしたあと、Workspaceに登録してください（ANDWは未登録のフォルダを自動でProjectにしません）。</p>
              ) : (
                <>
                  {adding
                    ? <p className="sw-note">まだ登録されていないMarkdown（.md）だけが候補です。<strong>選んだものだけ</strong>が、既存の<code>documents</code>の末尾に追加されます。文書IDと役割は、ここで確認・変更できます（Markdownファイル自体は変更されません）。</p>
                    : <p className="sw-note">ANDW.mdの<code>documents</code>に登録するMarkdown（.md）を選びます。<strong>選んだものだけ</strong>が登録され、ファイル自体は変更されません。何も選ばなければ <code>documents: []</code> で作成します。</p>}
                  {snapshot.treeTruncated && <p className="sw-warn" role="status"><TriangleAlert aria-hidden="true" />フォルダが大きいため、一覧は途中までです（すべてのMarkdownを確認したわけではありません）。</p>}
                  {moreCandidates && <p className="sw-warn" role="status"><TriangleAlert aria-hidden="true" />候補が多いため、先頭{MAX_SETUP_DOCUMENTS}件だけを表示しています。</p>}
                  {rows.length === 0 ? (
                    <p className="empty-inline">{adding ? '追加できる未登録のMarkdown（.md）はありません。' : <>このフォルダに登録できるMarkdown（.md）はありません。<code>documents: []</code> で作成されます。</>}</p>
                  ) : (
                    <>
                    <div className="sw-all">
                      <label className="sw-doc-check">
                        <input ref={allRef} type="checkbox" data-testid="sw-select-all" checked={rows.length > 0 && selectedCount === rows.length} onChange={(e) => setAll(e.target.checked)} />
                        <span>すべて選択・解除（表示中の{rows.length}件）</span>
                      </label>
                      {(moreCandidates || snapshot.treeTruncated) && <span className="sw-hint">一覧に表示されている候補だけが対象です（表示されていない候補は選択されません）。</span>}
                    </div>
                    <ul className="sw-docs" aria-label="登録するMarkdown">
                      {rows.map((r, i) => (
                        <li key={r.path} className={`sw-doc${r.checked ? ' is-checked' : ''}`}>
                          <label className="sw-doc-check">
                            <input type="checkbox" checked={r.checked} onChange={(e) => setRow(i, { checked: e.target.checked })} />
                            <code className="sw-doc-path">{r.path}</code>
                          </label>
                          {r.checked && (
                            <div className="sw-doc-edit">
                              <label>文書ID<input className="sw-input sw-mono" value={r.id} onChange={(e) => setRow(i, { id: e.target.value })} aria-invalid={rowProblems[i] !== null} spellCheck={false} /></label>
                              <label>役割
                                <select className="sw-input" value={r.role} onChange={(e) => setRow(i, { role: e.target.value as DocumentRole })} aria-describedby={r.suggested !== 'other' && r.role === r.suggested ? `sw-sug-${i}` : undefined}>
                                  {DOCUMENT_ROLES.map((role) => <option key={role} value={role}>{ROLE_META[role].label}</option>)}
                                </select>
                              </label>
                              {r.suggested !== 'other' && r.role === r.suggested && <span id={`sw-sug-${i}`} className="sw-hint" data-testid="sw-suggested">ファイル名からの候補です（内容は読んでいません）。変更できます。</span>}
                              {rowProblems[i] && <span className="sw-err" role="alert">{rowProblems[i]}</span>}
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                    <p className="sw-hint" data-testid="sw-role-note">役割の候補は、<strong>ファイル名だけ</strong>から判断したものです（文書の内容を読んだ結果ではありません）。明確でないものは「その他」です。自由に変更できます。</p>
                    </>
                  )}
                  <p className="sw-note">{adding ? '追加' : '登録'}: <strong>{selectedCount}</strong> 件 ／ 候補: {rows.length} 件</p>
                </>
              )}
            </section>
          )}

          {step === 3 && (
            <section aria-labelledby="sw-h3" className="sw-section">
              <h3 id="sw-h3" className="sw-h" tabIndex={-1}>③ 最終確認</h3>
              {view.kind === 'loading' && <p className="gh-state" role="status"><Loader2 aria-hidden="true" className="spin" />保存先と内容を確認しています…（まだ何も書き込んでいません）</p>}

              {view.kind === 'refused' && (
                <div className="gh-state gh-unavailable" role="alert">
                  <p>{view.message}</p>
                  <p className="gh-hint">何も書き込んでいません。{RETRYABLE.has(view.code) ? 'もう一度確認できます。' : '入力を見直すか、閉じてください。'}</p>
                </div>
              )}

              {preview && (
                <>
                  <dl className="sw-facts">
                    <dt>保存先（実際の場所）</dt>
                    <dd><code className="sw-abs" data-testid="sw-abs">{preview.absolutePath}</code></dd>
                    <dt>ファイル名</dt>
                    <dd><code>ANDW.md</code>（固定）</dd>
                    <dt>作成するファイル</dt>
                    <dd><strong>1件</strong>（種類: {preview.kind === 'project' ? 'Project' : 'Workspace'}・登録文書 {preview.documentCount} 件・{fmtBytes(preview.byteLength)}）</dd>
                    <dt>SHA-256</dt>
                    <dd><code title={preview.sha256}>{preview.sha256.slice(0, 16)}…</code></dd>
                  </dl>
                  <h4 className="sw-h4">作成されるANDW.mdの全文</h4>
                  <pre className="sw-preview" tabIndex={0} aria-label="作成されるANDW.mdの全文" data-testid="sw-text">{preview.text}</pre>
                  <div className="sw-assure" role="note">
                    <p><ShieldCheck aria-hidden="true" /><strong>書き込むのは、上のANDW.md 1ファイルだけです。</strong></p>
                    <ul>
                      <li>既存のファイル（README・仕様書・ソースなど）は<strong>変更・削除・移動しません</strong>。</li>
                      <li>同名のANDW.mdが既にあれば、壊れていても<strong>上書きせず</strong>、何も書き込みません。</li>
                      <li>下の「ANDW.mdを作成」を押すまで、何も書き込みません。作成後は内容を読み直して確認します。</li>
                    </ul>
                  </div>
                </>
              )}

              {addPreview && (
                <>
                  <dl className="sw-facts">
                    <dt>変更するファイル（実際の場所）</dt>
                    <dd><code className="sw-abs" data-testid="sw-abs">{addPreview.absolutePath}</code>（既存のANDW.md・<strong>1ファイルだけ</strong>）</dd>
                    <dt>Project</dt>
                    <dd>{addPreview.projectName}（<code>{addPreview.projectId}</code>）・登録済み {addPreview.existingDocumentCount} 件はそのまま</dd>
                    <dt>追加する文書</dt>
                    <dd data-testid="sw-add-list">{addPreview.addedDocuments.map((d) => <span key={d.id} className="sw-add-item"><code>{d.path}</code>（ID <code>{d.id}</code>・{ROLE_META[d.role].label}）</span>)}</dd>
                    <dt>変更前（原本）</dt>
                    <dd><code title={addPreview.originalSha256} data-testid="sw-orig-sha">{addPreview.originalSha256.slice(0, 16)}…</code>・{fmtBytes(addPreview.originalByteLength)}</dd>
                    <dt>変更後</dt>
                    <dd><code title={addPreview.sha256}>{addPreview.sha256.slice(0, 16)}…</code>・{fmtBytes(addPreview.byteLength)}</dd>
                    <dt>変更前の控えの保存先</dt>
                    <dd><code className="sw-abs" data-testid="sw-backup-loc">{addPreview.backupLocation}</code>（このアプリの保存領域。あなたのフォルダには作りません）</dd>
                  </dl>
                  <h4 className="sw-h4">変更前との差分（{addPreview.diff.line}行目から）</h4>
                  <pre className="sw-preview sw-diff" tabIndex={0} aria-label="変更前との差分" data-testid="sw-diff">{diffText(addPreview)}</pre>
                  <h4 className="sw-h4">変更後のANDW.mdの全文</h4>
                  <pre className="sw-preview" tabIndex={0} aria-label="変更後のANDW.mdの全文" data-testid="sw-text">{addPreview.text}</pre>
                  <div className="sw-assure" role="note">
                    <p><ShieldCheck aria-hidden="true" /><strong>変更するのは、上のANDW.md 1ファイルだけです。</strong></p>
                    <ul>
                      <li>書き換えるのは<code>documents</code>への追記だけです。既存の登録・コメント・本文・Markdown文書は<strong>変更しません</strong>。</li>
                      <li>変更の直前に、元のANDW.mdを上の場所へ保存し、内容を確認します。確認した後にANDW.mdが変わっていたら、<strong>何も変更しません</strong>。</li>
                      <li>下の「ANDW.mdに追加」を押すまで、何も書き込みません。変更後は読み直して、確認した内容と一致することを確かめます。</li>
                    </ul>
                  </div>
                </>
              )}

              {view.kind === 'failed' && (
                <div className="gh-state gh-unavailable" role="alert">
                  <p>{view.message}</p>
                  {view.path && <p className="gh-hint">場所: <code className="sw-abs" data-testid="sw-failed-path">{view.path}</code> <button type="button" className="btn btn-ghost sw-copy" onClick={() => void window.andw.copyText(view.path ?? '')}>パスをコピー</button></p>}
                  <p className="gh-hint" data-testid="sw-created-state">{adding
                    ? (view.created === true ? 'ANDW.mdは変更されています（置換済みで、書き込み後の確認に失敗しました）。このANDW.mdの内容を確認してください。この確認の再利用はできません。' : view.created === 'unknown' ? '結果不明: ANDW.mdが変更されたかどうか確認できませんでした。まず、このANDW.mdが元の内容のままか、追加後の内容かを確認してください。この確認の再利用はできません。' : 'ANDW.mdは変更されていません（元のままです）。')
                    : (view.created === true ? 'ANDW.mdが作られています（自動では削除しません）。フォルダで内容を確認してください。この確認の再利用はできません。' : view.created === 'unknown' ? '結果不明: ANDW.mdが作られたかどうか確認できませんでした。対象のフォルダのANDW.mdを確認してください（この確認の再利用はできません）。' : 'ANDW.mdは作られていません。')}{RETRYABLE.has(view.code) && view.created === false ? ' もう一度確認できます。' : ''}</p>
                  {adding && view.backup && (
                    <div className="gh-hint" data-testid="sw-backup-failed">
                      <p>変更前のANDW.mdの控え（実際のファイル）: <code className="sw-abs" data-testid="sw-backup-path">{view.backup}</code> <button type="button" className="btn btn-ghost sw-copy" onClick={() => void window.andw.copyText(view.backup ?? '')}>パスをコピー</button></p>
                      {view.created !== false && <p>復旧するには: ANDW.mdを閉じているエディターなどで開き直して内容を確認し、元に戻したい場合は、この控えの内容をANDW.mdへコピーして上書き保存してください（控えは自動では削除しません）。</p>}
                    </div>
                  )}
                  {adding && !view.backup && view.created !== false && <p className="gh-hint" data-testid="sw-no-backup">変更前の控えがあるかどうかは、確認できませんでした。控えの有無を断言できないため、ANDW.mdの内容（と、Gitなどの履歴）を確認してください。</p>}
                </div>
              )}

              {view.kind === 'done' && (
                <div className="gh-notice sw-done" role="status" data-testid="sw-done">
                  <p><CheckCircle2 aria-hidden="true" /><strong>{'addedCount' in view.result ? `ANDW.mdに${view.result.addedCount}件の文書を追加しました。` : 'ANDW.mdを作成しました。'}</strong>書き込んだ内容を読み直し、確認した内容（SHA-256 <code title={view.result.sha256}>{view.result.sha256.slice(0, 12)}</code>・{fmtBytes(view.result.size)}）と一致することを確かめました。</p>
                  {'addedCount' in view.result && <p className="gh-hint" data-testid="sw-backup-done">変更前のANDW.mdの控え: <code className="sw-abs">{view.result.backup.file}</code>。カテゴリ・タグは、文書画面の上部、または「整理」から付けられます。</p>}
                  <p><code className="sw-abs">{view.result.path}</code></p>
                  {view.result.warnings?.map((w) => <p key={w} className="gh-hint" role="status"><TriangleAlert aria-hidden="true" />{w}</p>)}
                  {view.result.snapshot === null && <p className="gh-hint"><CircleAlert aria-hidden="true" />作成は完了していますが、フォルダの再読込に失敗しました。画面の右上の「再読込」で最新の状態にしてください。</p>}
                </div>
              )}
            </section>
          )}
        </div>

        <footer className="dialog-foot sw-foot">
          {finished ? (
            <button type="button" className="btn btn-primary" onClick={onClose}>閉じる</button>
          ) : (
            <>
              <span className="dialog-foot-note">{writing ? (adding ? '変更中です。閉じずにお待ちください…' : '作成中です。閉じずにお待ちください…') : step === 3 ? '確認するだけでは、何も書き込みません。' : 'この画面では、まだ何も書き込みません。'}</span>
              {writing && <Loader2 aria-hidden="true" className="spin" />}
              <button type="button" className="btn" onClick={close} disabled={writing}>キャンセル</button>
              {step > 1 && <button type="button" className="btn" onClick={() => goStep((step - 1) as Step)} disabled={writing}><ArrowLeft aria-hidden="true" />戻る</button>}
              {step < 3 && <button type="button" className="btn btn-primary" onClick={() => goStep((step + 1) as Step)} disabled={step === 1 ? !step1Ok : !step2Ok}>次へ<ArrowRight aria-hidden="true" /></button>}
              {step === 3 && (view.kind === 'refused' || view.kind === 'failed') && RETRYABLE.has(view.code) && !(view.kind === 'failed' && view.created !== false) && <button type="button" className="btn btn-primary" onClick={() => void prepare(true)}>もう一度確認する</button>}
              {step === 3 && view.kind === 'failed' && view.created !== false && <button type="button" className="btn btn-primary" onClick={() => onRefresh(rootIdRef.current)}>フォルダの状態を更新</button>}
              {step === 3 && (view.kind === 'ready' || view.kind === 'creating') && (
                <button type="button" className="btn btn-primary" onClick={() => void commit()} disabled={view.kind !== 'ready'} data-testid="sw-create">
                  {view.kind === 'creating' ? <Loader2 aria-hidden="true" className="spin" /> : <FilePlus2 aria-hidden="true" />}{adding ? 'ANDW.mdに追加' : 'ANDW.mdを作成'}
                </button>
              )}
            </>
          )}
        </footer>
      </div>
    </dialog>
  );
}
