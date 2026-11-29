import { ArrowLeft, ArrowRight, ArrowUp, PanelLeft, Search, SlidersHorizontal, Printer } from 'lucide-react';
import { Breadcrumb } from './Breadcrumb';
import type { NavActions } from './Toolbar';

interface Props extends NavActions {
  visible: boolean;
  rootTitle: string;
  path: string;
  isFile: boolean;
  progress: number;
  sourceOpen: boolean;
  canPrint: boolean;
  onFolder(path: string): void;
  onToggleSource(): void;
  onSettings(): void;
  onPrint(): void;
  onTop(): void;
}

/** Floating dock shown instead of the toolbar while the reader scrolls down. Scrolling up restores the toolbar. */
export function Dock(p: Props) {
  return (
    <div className={`dock${p.visible ? ' is-visible' : ''}`} role="toolbar" aria-label="ナビゲーション（ドック）" aria-hidden={!p.visible || undefined} inert={!p.visible || undefined}>
      <button type="button" className="dock-btn" onClick={p.onBack} disabled={!p.canBack} title="戻る（Alt+←）" aria-label="戻る">
        <ArrowLeft aria-hidden="true" />
      </button>
      <button type="button" className="dock-btn" onClick={p.onForward} disabled={!p.canForward} title="進む（Alt+→）" aria-label="進む">
        <ArrowRight aria-hidden="true" />
      </button>
      <span className="dock-sep" aria-hidden="true" />
      <Breadcrumb rootTitle={p.rootTitle} path={p.path} isFile={p.isFile} onFolder={p.onFolder} compact />
      <span className="dock-sep" aria-hidden="true" />
      <button type="button" className="dock-search" onClick={p.onSearch} title="文書を検索（Ctrl+K）" aria-label="文書を検索">
        <Search aria-hidden="true" />
        <span>検索</span>
      </button>
      <button type="button" className={`dock-btn${p.sourceOpen ? ' is-on' : ''}`} onClick={p.onToggleSource} aria-pressed={p.sourceOpen} title="Markdownソース" aria-label="Markdownソース">
        <PanelLeft aria-hidden="true" />
      </button>
      <button type="button" className="dock-btn" onClick={p.onPrint} disabled={!p.canPrint} title="印刷プレビュー・PDF / HTML出力（Ctrl+P）" aria-label="印刷プレビューとPDF・HTML出力">
        <Printer aria-hidden="true" />
      </button>
      <button type="button" className="dock-btn" onClick={p.onSettings} title="表示設定（Ctrl+,）" aria-label="表示設定">
        <SlidersHorizontal aria-hidden="true" />
      </button>
      <button type="button" className="dock-btn" onClick={p.onTop} title="先頭へ" aria-label="先頭へ">
        <ArrowUp aria-hidden="true" />
      </button>
      <span className="dock-progress" style={{ width: `${Math.round(p.progress * 100)}%` }} aria-hidden="true" />
    </div>
  );
}
