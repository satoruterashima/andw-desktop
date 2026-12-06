import { useEffect, useMemo, useRef, useState } from 'react';
import { closePaletteFx, openPaletteFx, palettePick } from '../fx/scenes';
import { FileText, Search } from 'lucide-react';
import { searchItems, type SearchItem } from '../../shared/search';
import { ROLE_META } from '../roles';

interface Props {
  open: boolean;
  items: SearchItem[];
  onClose(): void;
  onPick(path: string): void;
}

/** Ctrl+K palette: title / tag / path search over the open root. Keyboard: ↑↓ Enter Esc. */
export function SearchPalette({ open, items, onClose, onPick }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const wantOpen = useRef(open);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  // IME: Enter/arrows during composition belong to the IME (candidate confirm/select), never to the palette.
  const composing = useRef(false);
  // Each time the palette opens it starts empty. Adjusted during render (React's pattern for state that follows a prop),
  // so the reset is committed together with the open state, before the effect below shows and focuses the dialog.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery('');
      setActive(0);
    }
  }
  const results = useMemo(() => searchItems(items, query), [items, query]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    wantOpen.current = open;
    if (open) {
      if (!dialog.open) {
        // The query was already reset during the render that opened the palette (see `wasOpen` above), so the dialog is
        // shown — and focused — with an empty input. Resetting here instead (setQuery('') in this effect) was applied by a
        // later render: for a moment the reopened palette showed the previous query, and typing in that moment was wiped.
        dialog.showModal();
        requestAnimationFrame(() => input.current?.focus());
      }
      openPaletteFx(dialog); // Rich only (scene C): unfolds out of the search control
    } else if (dialog.open) {
      closePaletteFx(dialog, () => !wantOpen.current); // Rich only: folds into the chosen row / the search control first
    }
  }, [open]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    ref.current?.querySelector(`[data-idx="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const pick = (item: SearchItem | undefined) => {
    if (!item) return;
    palettePick(ref.current?.querySelector(`[data-idx="${results.indexOf(item)}"]`) ?? null); // Rich only: the chosen row becomes the document
    onPick(item.path);
    onClose();
  };

  return (
    <dialog
      ref={ref}
      className="dialog palette"
      aria-label="文書を検索"
      onClose={() => { if (!ref.current?.open) onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
    >
      <div className="palette-panel">
        <label className="palette-input">
          <Search aria-hidden="true" />
          <input
            ref={input}
            type="text"
            value={query}
            placeholder="文書名・パス・タグで検索"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={results[active] ? `palette-opt-${active}` : undefined}
            onChange={(e) => setQuery(e.target.value)}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { window.setTimeout(() => { composing.current = false; }, 0); }}
            onKeyDown={(e) => {
              if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(results.length - 1, a + 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
              else if (e.key === 'Enter') { e.preventDefault(); pick(results[active]); }
            }}
          />
          <kbd>Esc</kbd>
        </label>
        <ul id="palette-list" role="listbox" className="palette-list" aria-label="検索結果">
          {results.length === 0 && <li className="palette-empty" role="presentation">「{query}」に一致する文書はありません。</li>}
          {results.map((item, i) => {
            const meta = item.role ? ROLE_META[item.role] : null;
            return (
              <li key={item.path} id={`palette-opt-${i}`} data-idx={i} role="option" aria-selected={i === active} className={`palette-item${i === active ? ' is-active' : ''}`} onMouseMove={() => setActive(i)} onClick={() => pick(item)}>
                <FileText aria-hidden="true" />
                <span className="palette-text">
                  <span className="palette-title">{item.title}</span>
                  <span className="palette-path">{item.path}</span>
                </span>
                {meta && <span className="palette-role">{meta.label}</span>}
                {item.tags.slice(0, 3).map((t) => <span key={t} className="palette-tag">{t}</span>)}
              </li>
            );
          })}
        </ul>
        <footer className="palette-foot"><span>↑↓ 選択</span><span>Enter 開く</span><span>Esc 閉じる</span></footer>
      </div>
    </dialog>
  );
}
