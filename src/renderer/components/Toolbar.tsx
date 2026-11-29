import { ArrowLeft, ArrowRight, FolderOpen, RotateCw, PanelRight, PanelLeft, Search, SlidersHorizontal, Loader2, Tags, Printer, GitCommitHorizontal, Menu, LayoutDashboard } from 'lucide-react';
import { Breadcrumb } from './Breadcrumb';

export interface NavActions {
  canBack: boolean;
  canForward: boolean;
  onBack(): void;
  onForward(): void;
  onSearch(): void;
}

interface Props extends NavActions {
  rootTitle: string;
  path: string;
  isFile: boolean;
  docked: boolean;
  reloading: boolean;
  outlineOpen: boolean;
  sidebarOpen: boolean;
  overviewActive: boolean;
  sourceOpen: boolean;
  canOrganize: boolean;
  canPrint: boolean;
  canHistory: boolean;
  onFolder(path: string): void;
  onOpen(): void;
  onReload(): void;
  onToggleSidebar(): void;
  onOverview(): void;
  onToggleOutline(): void;
  onToggleSource(): void;
  onOrganize(): void;
  onPrint(): void;
  onHistory(): void;
  onSettings(): void;
}

/** Second bar under the window title bar. While the reader scrolls down it collapses and the floating dock takes over. */
export function Toolbar(p: Props) {
  return (
    <div className={`toolbar${p.docked ? ' is-docked' : ''}`} role="toolbar" aria-label="ナビゲーション" aria-hidden={p.docked || undefined} inert={p.docked || undefined}>
      <div className="toolbar-inner">
        <div className="tb-group">
          <button type="button" className="tb-btn tb-icon" onClick={p.onBack} disabled={!p.canBack} title="戻る（Alt+←）" aria-label="戻る" aria-keyshortcuts="Alt+ArrowLeft">
            <ArrowLeft aria-hidden="true" />
          </button>
          <button type="button" className="tb-btn tb-icon" onClick={p.onForward} disabled={!p.canForward} title="進む（Alt+→）" aria-label="進む" aria-keyshortcuts="Alt+ArrowRight">
            <ArrowRight aria-hidden="true" />
          </button>
          <button type="button" className={`tb-btn tb-icon${p.overviewActive ? ' is-on' : ''}`} onClick={p.onOverview} aria-pressed={p.overviewActive} title="概要（ANDW.md設定を含む）" aria-label="概要（ANDW.md設定）">
            <LayoutDashboard aria-hidden="true" />
          </button>
        </div>
        <Breadcrumb rootTitle={p.rootTitle} path={p.path} isFile={p.isFile} onFolder={p.onFolder} />
        <button type="button" className="tb-search" onClick={p.onSearch} aria-keyshortcuts="Control+K" title="文書を検索（Ctrl+K）">
          <Search aria-hidden="true" />
          <span>文書・タグを検索</span>
          <kbd>Ctrl K</kbd>
        </button>
        <div className="tb-group">
          {p.canOrganize && (
            <button type="button" className="tb-btn" onClick={p.onOrganize} title="カテゴリとタグ" aria-label="カテゴリとタグを編集">
              <Tags aria-hidden="true" />
              <span className="tb-label">整理</span>
            </button>
          )}
          <button type="button" className="tb-btn" onClick={p.onHistory} disabled={!p.canHistory} title="この文書のGit履歴（読み取り専用）" aria-label="この文書のGit履歴">
            <GitCommitHorizontal aria-hidden="true" />
            <span className="tb-label">履歴</span>
          </button>
          <button type="button" className="tb-btn" onClick={p.onPrint} disabled={!p.canPrint} title="印刷プレビュー・PDF / HTML出力（Ctrl+P）" aria-label="印刷プレビューとPDF・HTML出力" aria-keyshortcuts="Control+P">
            <Printer aria-hidden="true" />
            <span className="tb-label">出力</span>
          </button>
          <button type="button" className={`tb-btn${p.sourceOpen ? ' is-on' : ''}`} onClick={p.onToggleSource} aria-pressed={p.sourceOpen} title="Markdownソース（Ctrl+Shift+E）" aria-label="Markdownソース">
            <PanelLeft aria-hidden="true" />
            <span className="tb-label">ソース</span>
          </button>
          <button type="button" className={`tb-btn tb-icon${p.sidebarOpen ? ' is-on' : ''}`} onClick={p.onToggleSidebar} aria-pressed={p.sidebarOpen} title="サイドバー（文書一覧）" aria-label="サイドバー">
            <Menu aria-hidden="true" />
          </button>
          <button type="button" className={`tb-btn tb-icon${p.outlineOpen ? ' is-on' : ''}`} onClick={p.onToggleOutline} aria-pressed={p.outlineOpen} title="目次パネル（Ctrl+\）" aria-label="目次パネル">
            <PanelRight aria-hidden="true" />
          </button>
          <button type="button" className="tb-btn tb-icon" onClick={p.onOpen} title="フォルダを開く（Ctrl+O）" aria-label="フォルダを開く">
            <FolderOpen aria-hidden="true" />
          </button>
          <button type="button" className="tb-btn tb-icon" onClick={p.onReload} disabled={p.reloading} title="再読込（F5）" aria-label="フォルダを再読込">
            {p.reloading ? <Loader2 aria-hidden="true" className="spin" /> : <RotateCw aria-hidden="true" />}
          </button>
          <button type="button" className="tb-btn tb-icon" onClick={p.onSettings} title="表示設定（Ctrl+,）" aria-label="表示設定">
            <SlidersHorizontal aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
