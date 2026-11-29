/**
 * Static, offline HTML export built from the same PrintDocument the preview / PDF use (docs/07_RENDER_EXPORT.md §5).
 * No script of any kind is emitted, and a CSP meta forbids scripts / network even if one were added by mistake.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import type { Root, Definition } from 'mdast';
import printCss from '../styles/print-doc.css?inline';
import { PrintDocument, type PrintAssets } from './PrintDocument';
import type { OutlineItem } from '../markdown/parse';
import type { PdfOrientation } from '../../shared/export';

export interface PrintPageProps {
  title: string;
  path: string;
  /** Pre-formatted "last updated" text of the source file ('' when unknown). */
  updated: string;
  tree: Root;
  definitions: Map<string, Definition>;
  assets: PrintAssets;
  /** PDF-only extras. Absent for the static HTML export, which never carries a cover or a table of contents. */
  pdf?: PdfExtras;
  /** See PrintDocumentProps.idPrefix: set by the print preview / PDF only. */
  idPrefix?: string;
}

export interface PdfExtras {
  orientation: PdfOrientation;
  cover: { role: string | null; projectName: string | null } | null;
  /** ParsedDocument.outline; the table of contents is omitted when this is empty. */
  toc: OutlineItem[] | null;
}

/** Cover sheet: only facts that exist (title, kind, project, file, last-updated). Nothing is invented; absent facts are left out. */
function Cover({ title, path, updated, role, projectName }: { title: string; path: string; updated: string; role: string | null; projectName: string | null }) {
  const facts: [string, string][] = [];
  if (role) facts.push(['文書種別', role]);
  if (projectName) facts.push(['Project', projectName]);
  facts.push(['ファイル', path]);
  if (updated) facts.push(['更新日時', updated]);
  return (
    <section className="pd-cover" aria-label="表紙">
      <div className="pd-cover-main">
        {role && <p className="pd-cover-kind">{role}</p>}
        <p className={`pd-cover-title pd-cover-title-${title.length > 300 ? 'xs' : title.length > 140 ? 's' : title.length > 80 ? 'm' : title.length > 40 ? 'l' : 'xl'}`}>{title}</p>
      </div>
      <dl className="pd-cover-facts">
        {facts.map(([k, v]) => (
          <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
        ))}
      </dl>
    </section>
  );
}

/** Heading-only table of contents (no page numbers: they cannot be known reliably before printing). Links point at the real heading ids. */
function Toc({ items, idPrefix }: { items: OutlineItem[]; idPrefix: string }) {
  const base = Math.min(...items.map((i) => i.depth));
  return (
    <nav className="pd-toc" aria-label="目次">
      <p className="pd-toc-title">目次</p>
      <ol>
        {items.map((it) => (
          <li key={it.id} className={`pd-toc-l${Math.min(it.depth - base, 2)}`}><a href={`#${idPrefix}${it.id}`}>{it.text}</a></li>
        ))}
      </ol>
    </nav>
  );
}

/** The document as printed: a small source line (path / date) followed by the document body. */
export function PrintPage({ title, path, updated, tree, definitions, assets, pdf, idPrefix = '' }: PrintPageProps) {
  const toc = pdf?.toc && pdf.toc.length > 0 ? pdf.toc : null;
  return (
    <div className={`pd-root${pdf?.orientation === 'landscape' ? ' pd-landscape' : ''}`}>
      {pdf?.cover ? <Cover title={title} path={path} updated={updated} role={pdf.cover.role} projectName={pdf.cover.projectName} /> : <p className="pd-head"><b>{path}</b>{updated ? `　更新 ${updated}` : ''}</p>}
      {toc && <Toc items={toc} idPrefix={idPrefix} />}
      <PrintDocument tree={tree} docPath={path} definitions={definitions} assets={assets} idPrefix={idPrefix} />
    </div>
  );
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const SHELL_CSS = `
html { background: #eef0f3; }
body { margin: 0; }
.pd-page { max-width: 840px; margin: 28px auto; padding: 40px 52px; background: #fff; box-shadow: 0 1px 4px rgba(20, 30, 40, 0.18); }
@media (max-width: 680px) { .pd-page { margin: 0; padding: 20px 16px; box-shadow: none; } }
@page { size: A4; margin: 16mm 14mm; }
@media print { html { background: #fff; } .pd-page { max-width: none; margin: 0; padding: 0; box-shadow: none; } }
`;

export function buildStaticHtml(props: PrintPageProps): string {
  // React 19 hoists <link rel="preload"> for images out of the markup; the file needs neither (and they would carry the assets token).
  const body = renderToStaticMarkup(<main className="pd-page"><PrintPage {...props} /></main>).replace(/<link rel="preload"[^>]*\/>/g, '');
  return [
    '<!doctype html>',
    '<html lang="ja">',
    '<head>',
    '<meta charset="utf-8">',
    // No script, no network, no frames: images / diagrams are local files next to this document.
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src \'self\' data: file:; base-uri \'none\'; form-action \'none\'">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="generator" content="ANDW">',
    `<title>${escapeHtml(props.title)}</title>`,
    `<style>${printCss}${SHELL_CSS}</style>`,
    '</head>',
    '<body>',
    body,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
