import { useEffect, useMemo, useRef, useState } from 'react';
import { closeDialogFx, openDialogFx } from '../fx/rich';
import { X, Tags, ArrowUp, ArrowDown, Plus, Trash2 } from 'lucide-react';
import type { DocumentEntryView, ProjectView } from '../../shared/model';
import {
  MAX_CATEGORIES, MAX_NAME_LENGTH, MAX_TAGS_PER_DOC, ROLE_CATEGORY_PREFIX, UNCATEGORIZED_ID, categoryOf, cleanName, collectTags, docKey, listCategories, newCategoryId, tagsOf,
  type RootMetadata,
} from '../../shared/metadata';
import { ROLE_LABELS } from '../roles';

interface Props {
  open: boolean;
  onClose(): void;
  projects: ProjectView[];
  entry: { doc: DocumentEntryView; project: ProjectView } | null;
  metadata: RootMetadata;
  onChange(next: RootMetadata): void;
  /** True when the last save did not reach the disk. */
  saveFailed?: boolean;
}

/**
 * Categories and tags are ANDW's own, local organisation (never written into the
 * Markdown or ANDW.md). `role` (document type) is shown but cannot be changed here.
 */
/**
 * Editable category name. It mirrors the *current* saved name: when metadata finishes loading (or changes) after
 * mount, the field updates, and blur only commits a real edit — a stale initial value can never overwrite saved names.
 */
export function CategoryNameInput({ name, onCommit }: { name: string; onCommit(value: string): void }) {
  const [draft, setDraft] = useState(name);
  useEffect(() => setDraft(name), [name]);
  const commit = () => {
    const clean = cleanName(draft);
    if (clean && clean !== name) onCommit(clean);
    else setDraft(name);
  };
  return (
    <input
      type="text"
      value={draft}
      maxLength={MAX_NAME_LENGTH}
      aria-label={`カテゴリ名 ${name}`}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') setDraft(name);
      }}
    />
  );
}

export function OrganizeDialog({ open, onClose, projects, entry, metadata, onChange, saveFailed = false }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const wantOpen = useRef(open);
  const [tagInput, setTagInput] = useState('');
  const [newCategory, setNewCategory] = useState('');

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    wantOpen.current = open;
    if (open) {
      if (!dialog.open) dialog.showModal();
      openDialogFx(dialog); // Rich only: grows out of the pressed control
    } else if (dialog.open) {
      closeDialogFx(dialog, () => !wantOpen.current); // Rich only: returns to the origin first
    }
  }, [open]);

  const categories = useMemo(() => listCategories(metadata, ROLE_LABELS), [metadata]);
  const allTags = useMemo(() => collectTags(projects, metadata), [projects, metadata]);
  const key = entry ? docKey(entry.project.id, entry.doc.id) : null;
  const tags = entry ? tagsOf(entry.doc, entry.project.id, metadata) : [];
  const currentCategory = entry ? categoryOf(entry.doc, entry.project.id, metadata) : null;

  const setDoc = (patch: { categoryId?: string | null; tags?: string[] }) => {
    if (!key || !entry) return;
    const prev = metadata.docs[key] ?? { tags: [] };
    const categoryId = patch.categoryId === undefined ? prev.categoryId : patch.categoryId === null ? undefined : patch.categoryId;
    const nextTags = patch.tags ?? prev.tags;
    const docs = { ...metadata.docs };
    if (!categoryId && nextTags.length === 0) delete docs[key];
    else docs[key] = categoryId ? { categoryId, tags: nextTags } : { tags: nextTags };
    onChange({ ...metadata, docs });
  };

  const addTag = (raw: string) => {
    const tag = cleanName(raw);
    if (!tag || tags.includes(tag) || tags.length >= MAX_TAGS_PER_DOC) return;
    setDoc({ tags: [...tags, tag] });
    setTagInput('');
  };

  /** Persist a full, re-ordered category list (orders renumbered; role categories keep their id). */
  const saveCategories = (list: { id: string; name: string }[]) => {
    onChange({ ...metadata, categories: list.map((c, i) => ({ id: c.id, name: c.name, order: i * 10 })) });
  };
  const editable = categories.filter((c) => c.id !== UNCATEGORIZED_ID);
  const move = (index: number, delta: -1 | 1) => {
    const list = editable.map((c) => ({ id: c.id, name: c.name }));
    const target = index + delta;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target]!, list[index]!];
    saveCategories(list);
  };
  const rename = (id: string, name: string) => {
    const clean = cleanName(name);
    if (!clean) return;
    saveCategories(editable.map((c) => ({ id: c.id, name: c.id === id ? clean : c.name })));
  };
  const remove = (id: string) => {
    // Documents that used it fall back to automatic (sanitizeMetadata drops dangling ids).
    const docs = Object.fromEntries(Object.entries(metadata.docs).map(([k, v]) => [k, v.categoryId === id ? { tags: v.tags } : v]));
    onChange({ ...metadata, docs, categories: metadata.categories.filter((c) => c.id !== id).map((c, i) => ({ ...c, order: i * 10 })) });
  };
  const add = () => {
    const name = cleanName(newCategory);
    if (!name || categories.length >= MAX_CATEGORIES) return;
    saveCategories([...editable.map((c) => ({ id: c.id, name: c.name })), { id: newCategoryId(), name }]);
    setNewCategory('');
  };

  return (
    <dialog ref={ref} className="dialog" aria-labelledby="organize-title" onClose={() => { if (!ref.current?.open) onClose(); }} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="dialog-panel">
        <header className="dialog-head">
          <h2 id="organize-title"><Tags aria-hidden="true" />カテゴリとタグ</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="閉じる"><X aria-hidden="true" /></button>
        </header>
        <div className="dialog-body">
          <p className="field-hint">カテゴリとタグはこのPCのANDW専用フォルダに保存され、Markdown や ANDW.md は書き換えません。role（文書の種類）は ANDW.md の値のままです。</p>

          {entry ? (
            <fieldset className="field">
              <legend>この文書：{entry.doc.title ?? entry.doc.declaredPath}</legend>
              <label className="org-row">
                <span>カテゴリ</span>
                <select value={currentCategory ?? ''} onChange={(e) => setDoc({ categoryId: e.target.value === `${ROLE_CATEGORY_PREFIX}${entry.doc.role}` ? null : e.target.value })}>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}{c.id === `${ROLE_CATEGORY_PREFIX}${entry.doc.role}` ? '（role 既定）' : ''}</option>)}
                </select>
              </label>
              <div className="org-row">
                <span>タグ</span>
                <div className="org-tags">
                  {tags.map((t) => (
                    <span key={t} className="tag-chip">
                      {t}
                      <button type="button" onClick={() => setDoc({ tags: tags.filter((x) => x !== t) })} aria-label={`タグ ${t} を外す`}><X aria-hidden="true" /></button>
                    </span>
                  ))}
                  <input
                    type="text"
                    value={tagInput}
                    maxLength={MAX_NAME_LENGTH}
                    placeholder={tags.length >= MAX_TAGS_PER_DOC ? '上限です' : 'タグを入力して Enter'}
                    disabled={tags.length >= MAX_TAGS_PER_DOC}
                    list="org-tag-suggestions"
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addTag(tagInput); } }}
                    aria-label="タグを追加"
                  />
                  <datalist id="org-tag-suggestions">{allTags.filter((t) => !tags.includes(t.name)).map((t) => <option key={t.name} value={t.name} />)}</datalist>
                </div>
              </div>
            </fieldset>
          ) : (
            <p className="field-hint">文書を開くと、その文書のカテゴリとタグを編集できます。</p>
          )}

          <fieldset className="field">
            <legend>カテゴリの名前と並び順</legend>
            <ol className="org-cats">
              {editable.map((c, i) => (
                <li key={c.id}>
                  <CategoryNameInput name={c.name} onCommit={(value) => rename(c.id, value)} />
                  <button type="button" className="icon-btn" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`${c.name} を上へ`}><ArrowUp aria-hidden="true" /></button>
                  <button type="button" className="icon-btn" onClick={() => move(i, 1)} disabled={i === editable.length - 1} aria-label={`${c.name} を下へ`}><ArrowDown aria-hidden="true" /></button>
                  {c.builtin ? <span className="org-builtin">role</span> : <button type="button" className="icon-btn" onClick={() => remove(c.id)} aria-label={`${c.name} を削除`}><Trash2 aria-hidden="true" /></button>}
                </li>
              ))}
              <li className="org-fixed"><span>未分類</span><span className="org-builtin">常に最後</span></li>
            </ol>
            <div className="org-add">
              <input type="text" value={newCategory} maxLength={MAX_NAME_LENGTH} placeholder="新しいカテゴリ名" aria-label="新しいカテゴリ名" onChange={(e) => setNewCategory(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && add()} />
              <button type="button" className="btn btn-ghost" onClick={add} disabled={!cleanName(newCategory)}><Plus aria-hidden="true" />追加</button>
            </div>
            <p className="field-hint">並び順のルール：カテゴリはここで決めた順、文書はタイトル順（サイドバーで登録順にも切替可）。</p>
          </fieldset>
        </div>
        <footer className="dialog-foot">
          <span className={`dialog-foot-note${saveFailed ? ' is-error' : ''}`} role="status">{saveFailed ? '保存できませんでした。ディスクの空きと権限を確認してください（再起動すると失われます）。' : '変更は自動で保存されます'}</span>
          <button type="button" className="btn btn-primary" onClick={onClose}>完了</button>
        </footer>
      </div>
    </dialog>
  );
}
