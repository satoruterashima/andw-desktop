/**
 * Print preview: the document laid out for A4 portrait, built from the same mdast tree as the on-screen view.
 * The PDF is this very view printed with the print stylesheet (screen chrome and animation off); the HTML is the same
 * PrintDocument rendered to static markup. Nothing here writes to the Markdown source.
 */
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { FileCode, FileDown, Loader2, Printer, TriangleAlert, X } from 'lucide-react';
import type { ParsedDocument } from '../markdown/parse';
import { DEFAULT_PDF_LAYOUT, exportBaseName, type ExportResult, type PdfLayoutOptions } from '../../shared/export';
import { fileAssets, inlineAssets, prepareAssets, type Prepared } from '../print/prepare';
import { PrintPage, buildStaticHtml } from '../print/static-html';
import { previewSmoothScroll, scrollPrintPreviewToFragment } from '../print/preview-nav';
import { formatDate } from './DocumentPane';

export interface PrintTarget {
  path: string;
  modifiedAt: string;
  parsed: ParsedDocument;
}

type Phase = { kind: 'preparing' } | { kind: 'ready'; prepared: Prepared } | { kind: 'failed'; message: string };
type Status = { tone: 'busy' | 'ok' | 'warn' | 'error'; text: string } | null;

const baseOf = (path: string) => (path.split('/').pop() ?? path).replace(/\.(md|markdown)$/i, '');

function describe(result: ExportResult, what: 'PDF' | 'HTML'): Status {
  if (result.status === 'canceled') return { tone: 'warn', text: `${what}の保存をキャンセルしました。ファイルは作成していません。` };
  if (result.status === 'error') return { tone: 'error', text: result.message };
  const detail = what === 'PDF' ? (result.pages ? `（${result.pages}ページ）` : '') : result.assets > 0 ? `（画像・図 ${result.assets} 件を別フォルダに保存）` : '';
  return { tone: 'ok', text: `${what}を保存しました：${result.path}${detail}` };
}

export function PrintPreview({ target, role, projectName, rootId, onClose, onNotify }: { target: PrintTarget; role: string | null; projectName: string | null; rootId: string; onClose(): void; onNotify(tone: 'success' | 'warning', text: string): void }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'preparing' });
  const [busy, setBusy] = useState<'pdf' | 'html' | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [layout, setLayout] = useState<PdfLayoutOptions>(DEFAULT_PDF_LAYOUT);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const { parsed } = target;
  const title = parsed.title ?? baseOf(target.path);
  const updated = formatDate(target.modifiedAt);

  // Collect images + render diagrams once for this document.
  useEffect(() => {
    let alive = true;
    prepareAssets(parsed.tree, target.path, rootId, parsed.definitions, () => !alive).then(
      (prepared) => alive && setPhase({ kind: 'ready', prepared }),
      () => alive && setPhase({ kind: 'failed', message: '出力用の準備に失敗しました。もう一度お試しください。' }),
    );
    return () => {
      alive = false;
    };
  }, [parsed, target.path, rootId]);

  // Modal: the app behind is inert, focus goes to the dialog, Esc closes (never while a file is being written).
  useEffect(() => {
    const app = document.getElementById('root');
    app?.setAttribute('inert', '');
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => {
      app?.removeAttribute('inert');
      previous?.focus?.();
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [busy, onClose]);

  const hasToc = parsed.outline.length > 0;
  const pdf = useMemo(() => ({ orientation: layout.orientation, cover: layout.cover ? { role, projectName } : null, toc: layout.toc ? parsed.outline : null }), [layout, role, projectName, parsed.outline]);
  const prepared = phase.kind === 'ready' ? phase.prepared : null;
  const inline = useMemo(() => (prepared ? inlineAssets(prepared) : null), [prepared]);

  const onPreviewClick = (event: MouseEvent<HTMLDivElement>) => {
    const link = event.target instanceof Element ? event.target.closest('a[href^="#"]') : null;
    const root = rootRef.current;
    const scrollContainer = scrollRef.current;
    if (!link || !root || !scrollContainer || !root.contains(link)) return;
    event.preventDefault();
    scrollPrintPreviewToFragment(root, scrollContainer, link.getAttribute('href') ?? '#', { smooth: previewSmoothScroll() });
  };

  const finish = (result: ExportResult, what: 'PDF' | 'HTML') => {
    const next = describe(result, what);
    const missing = prepared?.warnings.length ?? 0;
    setStatus(next && next.tone === 'ok' && missing > 0 ? { tone: 'warn', text: `${next.text}　ただし ${missing} 件は出力できませんでした（上の一覧を確認してください）。` } : next);
    if (result.status === 'saved') onNotify(missing > 0 ? 'warning' : 'success', `${what}を保存しました。`);
  };

  const savePdf = async () => {
    if (!prepared || busy) return;
    setBusy('pdf');
    setStatus({ tone: 'busy', text: 'PDFを作成しています…' });
    try {
      // Everything must be on the page before printing: fonts and every image / diagram decoded.
      await document.fonts?.ready;
      const imgs = Array.from(rootRef.current?.querySelectorAll('img') ?? []);
      const undecoded: string[] = [];
      await Promise.all(imgs.map((img) => img.decode().catch(() => { undecoded.push(img.alt || img.getAttribute('src')?.slice(0, 40) || '画像'); })));
      if (undecoded.length > 0) {
        // Never save a PDF that is silently missing pictures. Images that cannot be decoded are normally turned into
        // placeholders while preparing; this is the last line of defence for anything that still fails at print time.
        setStatus({ tone: 'error', text: `画像を表示できないため、PDFを保存しませんでした：${undecoded.slice(0, 5).join('、')}${undecoded.length > 5 ? ` ほか${undecoded.length - 5}件` : ''}` });
        return;
      }
      finish(await window.andw.exportPdf({ suggestedName: exportBaseName(title), orientation: layout.orientation }), 'PDF');
    } catch {
      setStatus({ tone: 'error', text: 'PDFを出力できませんでした。もう一度お試しください。' });
    } finally {
      setBusy(null);
    }
  };

  const saveHtml = async () => {
    if (!prepared || busy) return;
    setBusy('html');
    setStatus({ tone: 'busy', text: 'HTMLを作成しています…' });
    try {
      const built = fileAssets(prepared);
      const html = buildStaticHtml({ title, path: target.path, updated, tree: parsed.tree, definitions: parsed.definitions, assets: built.assets });
      finish(await window.andw.exportHtml({ suggestedName: exportBaseName(title), rootId, html, images: built.images, diagrams: built.diagrams }), 'HTML');
    } catch {
      setStatus({ tone: 'error', text: 'HTMLを出力できませんでした。もう一度お試しください。' });
    } finally {
      setBusy(null);
    }
  };

  const ready = phase.kind === 'ready';
  return createPortal(
    <div id="andw-print" className="print-preview" role="dialog" aria-modal="true" aria-label="印刷プレビュー" ref={rootRef} onClick={onPreviewClick}>
      <div className="pp-bar">
        <span className="pp-title"><Printer aria-hidden="true" />印刷プレビュー</span>
        <span className="pp-meta">A4{layout.orientation === 'landscape' ? '横' : '縦'}・標準余白・アニメーションなし</span>
        <fieldset className="pp-options" aria-label="PDFの出力設定" disabled={busy !== null}>
          <span className="pp-seg" role="radiogroup" aria-label="用紙の向き">
            <label><input type="radio" name="pp-orient" checked={layout.orientation === 'portrait'} onChange={() => setLayout((l) => ({ ...l, orientation: 'portrait' }))} />A4縦</label>
            <label><input type="radio" name="pp-orient" checked={layout.orientation === 'landscape'} onChange={() => setLayout((l) => ({ ...l, orientation: 'landscape' }))} />A4横</label>
          </span>
          <label className="pp-check"><input type="checkbox" checked={layout.cover} onChange={(e) => setLayout((l) => ({ ...l, cover: e.target.checked }))} />表紙</label>
          <label className="pp-check" title={hasToc ? undefined : '見出し（H2・H3）がないため目次は出力されません'}><input type="checkbox" checked={layout.toc} onChange={(e) => setLayout((l) => ({ ...l, toc: e.target.checked }))} />目次{!hasToc && <span className="pp-hint">（見出しなし）</span>}</label>
        </fieldset>
        <span className="pp-spacer" />
        <button type="button" className="btn btn-primary" onClick={savePdf} disabled={!ready || busy !== null}>
          {busy === 'pdf' ? <Loader2 aria-hidden="true" className="spin" /> : <FileDown aria-hidden="true" />}
          PDFとして保存
        </button>
        <button type="button" className="btn btn-ghost" onClick={saveHtml} disabled={!ready || busy !== null}>
          {busy === 'html' ? <Loader2 aria-hidden="true" className="spin" /> : <FileCode aria-hidden="true" />}
          HTMLとして保存
        </button>
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy !== null} ref={closeRef} aria-label="印刷プレビューを閉じる" title="閉じる（Esc）">
          <X aria-hidden="true" />
          閉じる
        </button>
      </div>
      {status && (
        <p className={`pp-status is-${status.tone}`} role={status.tone === 'error' ? 'alert' : 'status'}>
          {status.tone === 'busy' && <Loader2 aria-hidden="true" className="spin" />}
          {status.text}
        </p>
      )}
      {prepared && prepared.warnings.length > 0 && (
        <div className="pp-warn" role="note">
          <p><TriangleAlert aria-hidden="true" />次の項目は出力に含められません（原因を併記）。</p>
          <ul>{prepared.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        </div>
      )}
      <div className="pp-scroll" ref={scrollRef}>
        {phase.kind === 'preparing' && <p className="pp-loading" role="status"><Loader2 aria-hidden="true" className="spin" />画像と図を読み込んでいます…</p>}
        {phase.kind === 'failed' && <p className="pp-status is-error" role="alert">{phase.message}</p>}
        {ready && inline && (
          <div className={`pd-paper${layout.orientation === 'landscape' ? ' is-landscape' : ''}`} data-orientation={layout.orientation}>
            <PrintPage title={title} path={target.path} updated={updated} tree={parsed.tree} definitions={parsed.definitions} assets={inline} pdf={pdf} idPrefix="pdf-" />
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
