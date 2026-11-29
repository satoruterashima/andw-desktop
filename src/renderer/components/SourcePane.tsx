import { useMemo, useRef } from 'react';
import { PanelLeftClose } from 'lucide-react';
import { SOURCE_WIDTH_MAX, SOURCE_WIDTH_MIN } from '../../shared/settings';

interface Props {
  /** Raw Markdown of the open document (null while loading / when none is open). */
  content: string | null;
  path: string | null;
  width: number;
  onResize(width: number): void;
  onClose(): void;
  /** True while the pane plays its exit (it is unmounted right after). */
  closing?: boolean;
}

const MAX_RENDER_LINES = 5000;

/** Read-only Markdown source beside the preview. There is no editing and no save path. */
export function SourcePane({ content, path, width, onResize, onClose, closing = false }: Props) {
  const rootRef = useRef<HTMLElement>(null);
  const lines = useMemo(() => (content === null ? [] : content.split(/\r?\n/)), [content]);
  const shown = lines.slice(0, MAX_RENDER_LINES);
  const clamp = (w: number) => Math.round(Math.min(SOURCE_WIDTH_MAX, Math.max(SOURCE_WIDTH_MIN, w, 0)));

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const left = rootRef.current?.getBoundingClientRect().left ?? 0;
    e.currentTarget.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => onResize(clamp(ev.clientX - left));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  let inFence = false;
  return (
    <aside ref={rootRef} className={`source-pane${closing ? ' is-closing' : ''}`} aria-hidden={closing || undefined} inert={closing || undefined} aria-label="Markdownソース（読み取り専用）">
      <header className="source-head">
        <span className="source-title">SOURCE</span>
        <span className="source-ro">読み取り専用</span>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="ソースを閉じる" title="ソースを閉じる（Ctrl+Shift+E）">
          <PanelLeftClose aria-hidden="true" />
        </button>
      </header>
      <div className="source-body" tabIndex={0} role="region" aria-label={path ? `${path} のソース` : 'ソース'}>
        {content === null ? (
          <p className="source-empty">文書を開くとソースが表示されます。</p>
        ) : (
          <>
            {shown.map((line, i) => {
              const fence = /^\s*(```|~~~)/.test(line);
              let cls = 'sl';
              if (fence) { cls += ' sl-fence'; inFence = !inFence; }
              else if (inFence) cls += ' sl-code';
              else if (/^#{1,6}\s/.test(line)) cls += ' sl-h';
              else if (/^>/.test(line)) cls += ' sl-q';
              return (
                <div key={i} className={cls}>
                  <i aria-hidden="true">{i + 1}</i>
                  <span>{line === '' ? ' ' : line}</span>
                </div>
              );
            })}
            {lines.length > MAX_RENDER_LINES && <p className="source-empty">長いため先頭 {MAX_RENDER_LINES.toLocaleString('ja-JP')} 行のみ表示しています。</p>}
          </>
        )}
      </div>
      <div
        className="source-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="ソースの幅（←→で調整）"
        aria-valuemin={SOURCE_WIDTH_MIN}
        aria-valuemax={SOURCE_WIDTH_MAX}
        aria-valuenow={width}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') { e.preventDefault(); onResize(clamp(width - 24)); }
          if (e.key === 'ArrowRight') { e.preventDefault(); onResize(clamp(width + 24)); }
        }}
      />
    </aside>
  );
}
