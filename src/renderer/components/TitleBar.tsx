import { FolderOpen, FolderSync, Loader2, SlidersHorizontal } from 'lucide-react';
import { Wordmark } from './Logo';

interface Props {
  hasRoot: boolean;
  /** Folder name of the open project (never the full path); shown so it is always clear what is open. */
  rootName?: string;
  /** A folder dialog / load is in progress: the entry stays visible but cannot be pressed again. */
  opening: boolean;
  onOpen(): void;
  onSettings(): void;
}

/**
 * Window title bar: drag region + wordmark + the ALWAYS-visible way to open a folder (Windows draws the window controls via titleBarOverlay).
 * Before a folder is open it also carries the display settings; afterwards the Toolbar does.
 */
export function TitleBar({ hasRoot, rootName, opening, onOpen, onSettings }: Props) {
  const label = hasRoot ? '別のプロジェクトを開く' : 'フォルダを開く';
  const Icon = opening ? Loader2 : hasRoot ? FolderSync : FolderOpen;
  return (
    <header className="titlebar">
      <Wordmark />
      {hasRoot && rootName && <span className="titlebar-root" title={rootName}>{rootName}</span>}
      <div className="titlebar-spacer" />
      <div className="titlebar-actions">
        <button type="button" className="tb-btn" data-testid="open-project" onClick={onOpen} aria-disabled={opening || undefined} aria-busy={opening || undefined} title={`${label}（Ctrl+O）`} aria-label={label} aria-keyshortcuts="Control+O">
          <Icon aria-hidden="true" className={opening ? 'spin' : undefined} />
          <span className="tb-label">{hasRoot ? '別のプロジェクトを開く' : '開く'}</span>
        </button>
        {!hasRoot && (
          <button type="button" className="tb-btn" onClick={onSettings} title="表示設定（Ctrl+,）" aria-label="表示設定" aria-keyshortcuts="Control+Comma">
            <SlidersHorizontal aria-hidden="true" />
          </button>
        )}
      </div>
    </header>
  );
}
