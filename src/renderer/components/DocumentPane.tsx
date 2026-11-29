import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CircleAlert, RotateCw, FileText, Clock, HardDrive, FileX2, RefreshCw, FilePlus2 } from 'lucide-react';
import type { DocumentEntryView, ProjectView } from '../../shared/model';
import type { ReadDocumentResult } from '../../shared/ipc';
import type { RegistrationOffer } from '../../shared/setup-add';
import type { ResolvedTheme } from '../../shared/settings';
import type { ParsedDocument } from '../markdown/parse';
import { MarkdownView, type LinkHandlers } from '../markdown/MarkdownView';
import { ROLE_META } from '../roles';
import { DocTags, type TagEditor } from './DocTags';
import { cssDurationMs } from '../motion';
import { docEnter, docLeave } from '../fx/doc';

export type DocState =
  | { status: 'loading'; path: string }
  | { status: 'error'; path: string; result: Extract<ReadDocumentResult, { ok: false }> }
  | { status: 'ready'; path: string; result: Extract<ReadDocumentResult, { ok: true }>; parsed: ParsedDocument };

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function readingMinutes(chars: number): number {
  return Math.max(1, Math.round(chars / 500));
}

/**
 * The note shown for a document that no ANDW.md entry covers (so it cannot carry a category or tags). What it says depends on the REAL state:
 * no ANDW.md at all / a valid ANDW.md that does not list this file / a definition that cannot be used. When registering is possible it is a button.
 */
function RegistrationNote({ offer, onRegister }: { offer: RegistrationOffer | null; onRegister(offer: Exclude<RegistrationOffer, { mode: 'none' }>): void }) {
  if (offer === null) return <p className="doc-tags-note">この文書はANDW.mdに登録されていないため、カテゴリ・タグを付けられません。</p>;
  if (offer.mode === 'none') return <p className="doc-tags-note" data-testid="doc-register-none">この文書はANDW.mdに登録されていないため、カテゴリ・タグを付けられません。{offer.message}</p>;
  const create = offer.mode === 'create';
  return (
    <p className="doc-tags-note">
      <button type="button" className="doc-register" data-testid="doc-register" data-mode={offer.mode} onClick={() => onRegister(offer)}>
        <FilePlus2 aria-hidden="true" />
        {create
          ? 'ANDW.mdがないQuick Viewの文書です。クリックして、この文書を登録するANDW.mdを作成する（カテゴリ・タグを付けられるようになります）'
          : `この文書は、ANDW.md（Project「${offer.target.name}」）に未登録です。クリックして追加する（カテゴリ・タグを付けられるようになります）`}
      </button>
    </p>
  );
}

function Skeleton() {
  return (
    <div className="doc-skeleton" aria-hidden="true">
      <span className="sk sk-chip" />
      <span className="sk sk-title" />
      <span className="sk sk-line" />
      <span className="sk sk-line" />
      <span className="sk sk-line short" />
      <span className="sk sk-block" />
      <span className="sk sk-line" />
      <span className="sk sk-line short" />
    </div>
  );
}

/**
 * Staged document switching: the old document plays a short exit, then the newest target enters.
 *  - Rapid switches never show an intermediate/stale document: when the exit ends we show whatever is *latest*.
 *  - A reload of the same file keeps the current content on screen (no skeleton flash) and updates in place.
 *  - With Motion off (or Subtle: exit 0) the swap is immediate, exactly like before.
 */
export function useStagedDoc(state: DocState): { shown: DocState; leaving: boolean } {
  const [shown, setShown] = useState<DocState>(state);
  const [leaving, setLeaving] = useState(false);
  const latest = useRef(state);
  latest.current = state;
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const timer = useRef<number | undefined>(undefined);
  const slow = useRef<number | undefined>(undefined);
  const exitStart = useRef(0);
  const plannedEnd = useRef(0);

  const commit = () => {
    timer.current = undefined;
    setLeaving(false);
    setShown(latest.current);
  };

  useEffect(() => {
    const cur = shownRef.current;
    if (state === cur) return;
    const now = performance.now();
    const ms = cssDurationMs('--andw-dur-exit');
    if (timer.current !== undefined) {
      // A newer target arrived while the old document is leaving (rapid clicking): wait until the clicks settle
      // (70ms of quiet) so an intermediate document is never revealed — but never hold the screen longer than a cap.
      const cap = exitStart.current + Math.max(400, ms * 2);
      const end = Math.min(cap, Math.max(plannedEnd.current, now + 70));
      if (end > plannedEnd.current) {
        window.clearTimeout(timer.current);
        plannedEnd.current = end;
        timer.current = window.setTimeout(commit, Math.max(0, end - now));
      }
      return;
    }
    const samePath = state.path === cur.path;
    if (samePath && state.status === 'loading' && cur.status === 'ready') return; // reload: keep showing the current content
    const switching = !samePath && cur.status === 'ready';
    if (switching && ms > 0) {
      window.clearTimeout(slow.current);
      slow.current = undefined;
      setLeaving(true);
      docLeave(); // Rich only (self-gated): frame from the pressed element to the document area + afterimage
      // The entrance starts a little before the exit has fully faded, so there is no empty gap between the two.
      exitStart.current = now;
      plannedEnd.current = now + Math.round(ms * 0.8);
      timer.current = window.setTimeout(commit, Math.round(ms * 0.8));
      return;
    }
    if (switching && state.status === 'loading') {
      // No exit (Off / Subtle): keep the old document until the new one is ready — no skeleton flash.
      // Only a slow load (> 250ms) falls back to the skeleton so the user sees that something is happening.
      if (slow.current === undefined) {
        slow.current = window.setTimeout(() => {
          slow.current = undefined;
          if (latest.current.status === 'loading') setShown(latest.current);
        }, 250);
      }
      return;
    }
    window.clearTimeout(slow.current);
    slow.current = undefined;
    setShown(state);
    setLeaving(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      window.clearTimeout(slow.current);
    },
    [],
  );
  return { shown, leaving };
}

interface Props {
  state: DocState;
  /** Resolves the entry for the path that is actually on screen (not the newest target) so header and body never mix. */
  entryFor(path: string): { doc: DocumentEntryView; project: ProjectView } | null;
  rootId: string;
  theme: ResolvedTheme;
  links: LinkHandlers;
  onRetry(): void;
  /** Called after a document is actually on screen (use it for scroll / anchor restoration). */
  onShown?(state: DocState): void;
  /** Editing handle for this document's tags (absent in Quick View, which has no ANDW.md entry). */
  tagEditorFor?(path: string): TagEditor | null;
  /** What to offer for a document no ANDW.md entry covers. Absent = the plain Quick View note. */
  registrationFor?(path: string): RegistrationOffer | null;
  /** The user pressed the offer. `rootId` / `docPath` are the ones this very document was shown for. */
  onRegister?(offer: Exclude<RegistrationOffer, { mode: 'none' }>, rootId: string): void;
}

export function DocumentPane({ state, onShown, ...rest }: Props) {
  const { shown, leaving } = useStagedDoc(state);
  useEffect(() => {
    onShown?.(shown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);
  // Layout effect: the text reveal must start before the first paint of the new document (no one-frame flash of full text).
  useLayoutEffect(() => {
    if (shown.status === 'ready') docEnter(); // Rich only (self-gated): light line riding the mask wipe
  }, [shown.path, shown.status]); // eslint-disable-line react-hooks/exhaustive-deps
  return <DocumentContent state={shown} leaving={leaving} {...rest} />;
}

function DocumentContent({ state, leaving, entryFor, rootId, theme, links, onRetry, tagEditorFor, registrationFor, onRegister }: Omit<Props, 'onShown'> & { leaving: boolean }) {
  const leave = leaving ? ' is-leaving' : '';
  const entry = entryFor(state.path);
  const tagEditor = tagEditorFor?.(state.path) ?? null;
  if (state.status === 'loading') {
    return (
      <div className={`doc-sheet${leave}`} aria-busy="true">
        <p className="visually-hidden" role="status">文書を読み込み中…</p>
        <Skeleton />
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <div className={`doc-sheet doc-sheet-state page-enter${leave}`}>
        <div className="state-card tone-danger" role="alert">
          <span className="state-icon"><CircleAlert aria-hidden="true" /></span>
          <h1>文書を表示できません</h1>
          <p>{state.result.message}</p>
          <p className="state-path"><code>{state.path}</code></p>
          <button type="button" className="btn btn-ghost" onClick={onRetry}>
            <RotateCw aria-hidden="true" />
            もう一度読み込む
          </button>
        </div>
      </div>
    );
  }

  const { result, parsed } = state;
  const meta = entry ? ROLE_META[entry.doc.role] : null;
  const RoleIcon = meta?.icon ?? FileText;
  const isEmpty = parsed.tree.children.length === 0;
  const updated = formatDate(result.modifiedAt); // local time (the OS time zone); '' when the date is invalid

  return (
    <article className={`doc-sheet page-enter${leave}`} key={state.path} aria-label={parsed.title ?? result.path}>
      <header className="doc-meta">
        <span className={`role-chip tone-${meta?.tone ?? 'slate'}`}>
          <RoleIcon aria-hidden="true" />
          {meta?.label ?? '未分類'}
        </span>
        {entry && <span className="doc-meta-project">{entry.project.name}</span>}
        <span className="doc-meta-path" title={result.path}>{result.path}</span>
        <span className="doc-meta-facts">
          {!isEmpty && <span className="fact-reading"><Clock aria-hidden="true" />約{readingMinutes(parsed.textLength)}分</span>}
          <span className="fact-updated" title="ファイルの最終更新日時（この端末の時刻）"><RefreshCw aria-hidden="true" />{updated ? `更新 ${updated}` : '更新日不明'}</span>
          <span className="fact-size"><HardDrive aria-hidden="true" />{formatBytes(result.size)}</span>
        </span>
        {tagEditor ? (
          <DocTags editor={tagEditor} />
        ) : (
          <RegistrationNote offer={registrationFor?.(state.path) ?? null} onRegister={(o) => onRegister?.(o, rootId)} />
        )}
      </header>
      {isEmpty ? (
        <div className="state-card tone-neutral">
          <span className="state-icon"><FileX2 aria-hidden="true" /></span>
          <h1>この文書は空です</h1>
          <p>ファイルに本文がありません。AIエージェントやエディタで内容を書き込むと表示されます。</p>
        </div>
      ) : (
        <div className="andw-document" data-andw-document="" data-role={entry?.doc.role ?? 'other'}>
          <MarkdownView tree={parsed.tree} docPath={result.path} rootId={rootId} theme={theme} links={links} definitions={parsed.definitions} />
        </div>
      )}
    </article>
  );
}
