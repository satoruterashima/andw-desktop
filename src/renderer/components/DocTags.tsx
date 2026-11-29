import { useEffect, useRef, useState } from 'react';
import { Plus, Tag, TriangleAlert, X } from 'lucide-react';
import { MAX_NAME_LENGTH, MAX_TAGS_PER_DOC, cleanName } from '../../shared/metadata';
import { richFxOn, ripple, shake } from '../fx/rich';

export interface TagEditor {
  tags: string[];
  /** Tags already used elsewhere in this root (suggestions). */
  suggestions: string[];
  /** True when the last save did not reach the disk (so we never claim "saved"). */
  saveFailed: boolean;
  onChange(tags: string[]): void;
}

/** Splits a pasted / typed value ("a, b、c") into clean tag names. */
export function splitTagInput(raw: string): string[] {
  return raw
    .split(/[,、，\n]/)
    .map((t) => cleanName(t))
    .filter(Boolean);
}

/**
 * Tags of the open document, editable right in its header: click a chip's × to remove, "タグを追加" to add
 * several in a row (Enter adds and keeps the field open; Esc / blur closes). Changes go straight to the shared
 * metadata state, so the sidebar, tag counts and search update immediately. Tags live in ANDW's own metadata only.
 */
export function DocTags({ editor }: { editor: TagEditor }) {
  const { tags, suggestions, saveFailed, onChange } = editor;
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [fresh, setFresh] = useState<string[]>([]); // chips added in this session: they pop in
  const [notice, setNotice] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // IME: Enter during composition confirms the conversion; it must never add a tag.
  const composing = useRef(false);
  const full = tags.length >= MAX_TAGS_PER_DOC;

  // Rich only. Success = accent ripple + particles at the new chip; failure = shake + danger ring (visibly different).
  useEffect(() => {
    if (fresh.length === 0 || !richFxOn()) return;
    const id = requestAnimationFrame(() => {
      const chips = rootRef.current?.querySelectorAll('.doc-tag.is-new');
      const chip = chips && chips.length > 0 ? chips[chips.length - 1] : null;
      if (!chip) return;
      const r = chip.getBoundingClientRect();
      ripple(r.left + r.width / 2, r.top + r.height / 2, { size: 84, ms: 440, particles: true });
    });
    return () => cancelAnimationFrame(id);
  }, [fresh]);
  useEffect(() => {
    if (!saveFailed || !richFxOn()) return;
    shake(rootRef.current);
    const err = rootRef.current?.querySelector('.doc-tags-error');
    if (err) {
      const r = err.getBoundingClientRect();
      ripple(r.left + 14, r.top + r.height / 2, { size: 72, ms: 520, tone: 'danger' });
    }
  }, [saveFailed]);

  const commit = (raw: string) => {
    const incoming = splitTagInput(raw);
    if (incoming.length === 0) return;
    const next = [...tags];
    const added: string[] = [];
    for (const t of incoming) {
      if (next.length >= MAX_TAGS_PER_DOC) break;
      if (!next.includes(t)) {
        next.push(t);
        added.push(t);
      }
    }
    if (added.length > 0) {
      onChange(next);
      setFresh((f) => [...f, ...added]);
      setNotice(`タグ「${added.join('」「')}」を追加しました`);
    } else {
      setNotice(next.length >= MAX_TAGS_PER_DOC ? `タグは1文書につき${MAX_TAGS_PER_DOC}個までです` : '同じタグがすでにあります');
    }
    setDraft('');
  };

  const remove = (tag: string) => {
    onChange(tags.filter((t) => t !== tag));
    setNotice(`タグ「${tag}」を外しました`);
  };

  return (
    <div ref={rootRef} className="doc-tags" role="group" aria-label="この文書のタグ">
      <span className="doc-tags-label"><Tag aria-hidden="true" />タグ</span>
      {tags.length === 0 && !adding && <span className="doc-tags-empty">まだありません</span>}
      {tags.map((t) => (
        <span key={t} className={`tag-chip doc-tag${fresh.includes(t) ? ' is-new' : ''}`}>
          {t}
          <button type="button" onClick={() => remove(t)} aria-label={`タグ ${t} を外す`}><X aria-hidden="true" /></button>
        </span>
      ))}
      {adding ? (
        <span className="doc-tag-input">
          <input
            ref={input}
            autoFocus
            type="text"
            value={draft}
            maxLength={MAX_NAME_LENGTH * 4}
            disabled={full}
            placeholder={full ? `上限（${MAX_TAGS_PER_DOC}個）です` : 'タグを入力して Enter（続けて追加できます）'}
            list="doc-tag-suggestions"
            aria-label="タグを追加"
            onChange={(e) => setDraft(e.target.value)}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { window.setTimeout(() => { composing.current = false; }, 0); }}
            onKeyDown={(e) => {
              if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                commit(draft);
              } else if (e.key === 'Escape') {
                e.stopPropagation();
                setDraft('');
                setAdding(false);
              }
            }}
            onBlur={() => {
              if (draft.trim()) commit(draft);
              setAdding(false);
            }}
          />
          <datalist id="doc-tag-suggestions">{suggestions.filter((s) => !tags.includes(s)).map((s) => <option key={s} value={s} />)}</datalist>
          <span className="doc-tag-count" aria-hidden="true">{tags.length}/{MAX_TAGS_PER_DOC}</span>
        </span>
      ) : (
        <button
          type="button"
          className="doc-tag-add"
          disabled={full}
          onClick={() => {
            setNotice('');
            setAdding(true);
          }}
          title={full ? `タグは${MAX_TAGS_PER_DOC}個までです` : 'タグを追加（複数追加できます）'}
        >
          <Plus aria-hidden="true" />
          タグを追加
        </button>
      )}
      {full && !adding && <span className="doc-tag-limit">{tags.length}/{MAX_TAGS_PER_DOC}（上限）</span>}
      <span className="visually-hidden" role="status" aria-live="polite">{notice}</span>
      {saveFailed && (
        <span className="doc-tags-error" role="alert">
          <TriangleAlert aria-hidden="true" />
          保存できませんでした（再起動すると失われます）
        </span>
      )}
    </div>
  );
}
