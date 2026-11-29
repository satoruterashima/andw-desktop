import { useEffect, useMemo, useState, type RefObject } from 'react';
import { ListTree, Info } from 'lucide-react';
import type { DocState } from './DocumentPane';
import { formatBytes, formatDate } from './DocumentPane';
import type { DocumentEntryView, ProjectView } from '../../shared/model';
import { ROLE_META } from '../roles';
import { buildSpecIndex, type SpecTarget } from '../markdown/spec-index';
import { SpecIndexPanel } from './SpecIndexPanel';

interface Props {
  state: DocState | null;
  entry: { doc: DocumentEntryView; project: ProjectView } | null;
  /** True when the opened folder has no usable ANDW.md (Quick View). A document that no entry covers is then "Quick View", otherwise it is just not registered. */
  quick?: boolean;
  scrollRef: RefObject<HTMLElement | null>;
  onJump(id: string): void;
  onJumpSpec(target: SpecTarget): void;
  /** Folded by the narrow-window plan: its grid column is 0 px wide (kept, so the source pane's column animation still runs) and it is inert. */
  folded?: boolean;
}

/** Right panel: table of contents + document info. */
export function Outline({ state, entry, quick = true, scrollRef, onJump, onJumpSpec, folded = false }: Props) {
  const outline = state?.status === 'ready' ? state.parsed.outline : [];
  // Role-specific index (V-04): derived from the parsed document of the shown file, so a document switch or an automatic reload refreshes it.
  const parsed = state?.status === 'ready' ? state.parsed : null;
  const role = entry?.doc.role ?? null;
  const specIndex = useMemo(() => (parsed ? buildSpecIndex(parsed, role) : null), [parsed, role]);
  const [active, setActive] = useState<string | null>(null);

  useEffect(() => {
    setActive(null);
    const root = scrollRef.current;
    if (!root || outline.length === 0) return;
    const headings = outline.map((o) => document.getElementById(o.id)).filter((el): el is HTMLElement => el !== null);
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { root, rootMargin: '0px 0px -70% 0px', threshold: 0 },
    );
    headings.forEach((h) => observer.observe(h));
    return () => observer.disconnect();
  }, [outline, scrollRef]);

  return (
    <aside className={`outline${folded ? ' is-folded' : ''}`} aria-label="目次と文書情報" aria-hidden={folded || undefined} inert={folded || undefined}>
      {specIndex && <SpecIndexPanel key={state?.status === 'ready' ? state.path : ''} index={specIndex} onJump={onJumpSpec} />}
      <section className="outline-section">
        <h2 className="outline-title"><ListTree aria-hidden="true" />目次</h2>
        {state?.status === 'ready' && outline.length > 0 ? (
          <nav aria-label="目次">
            <ol className="toc" key={state.path}>
              {outline.map((item) => (
                <li key={item.id} className={`toc-item depth-${item.depth}`}>
                  <a
                    href={`#${item.id}`}
                    className={active === item.id ? 'is-active' : undefined}
                    aria-current={active === item.id ? 'location' : undefined}
                    onClick={(e) => {
                      e.preventDefault();
                      onJump(item.id);
                    }}
                  >
                    {item.text}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        ) : (
          <p className="outline-empty">{state?.status === 'loading' ? '読み込み中…' : '見出しがありません。'}</p>
        )}
      </section>
      {state?.status === 'ready' && (
        <section className="outline-section">
          <h2 className="outline-title"><Info aria-hidden="true" />文書情報</h2>
          <dl className="facts">
            <div><dt>役割</dt><dd>{entry ? ROLE_META[entry.doc.role].label : quick ? '未分類（Quick View）' : '未登録（ANDW.mdに載っていません）'}</dd></div>
            {entry && <div><dt>Project</dt><dd>{entry.project.name}</dd></div>}
            {entry && <div><dt>文書ID</dt><dd><code>{entry.doc.id}</code></dd></div>}
            <div><dt>パス</dt><dd className="break"><code>{state.result.path}</code></dd></div>
            <div><dt>更新</dt><dd>{formatDate(state.result.modifiedAt)}</dd></div>
            <div><dt>サイズ</dt><dd>{formatBytes(state.result.size)}</dd></div>
          </dl>
        </section>
      )}
    </aside>
  );
}
