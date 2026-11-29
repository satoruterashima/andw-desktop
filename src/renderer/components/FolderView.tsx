import { ChevronRight, CornerLeftUp, FileText, Folder } from 'lucide-react';
import type { RootSnapshot, TreeNode } from '../../shared/model';

function findDir(nodes: TreeNode[], path: string): TreeNode[] | null {
  if (path === '') return nodes;
  for (const n of nodes) {
    if (n.kind !== 'dir') continue;
    if (n.path === path) return n.children ?? [];
    if (path.startsWith(`${n.path}/`) && n.children) {
      const found = findDir(n.children, path);
      if (found) return found;
    }
  }
  return null;
}

/** Listing of one folder inside the root (opened from a breadcrumb segment). Read-only; never opens the OS file manager. */
export function FolderView({ snapshot, path, onFolder, onDocument }: { snapshot: RootSnapshot; path: string; onFolder(path: string): void; onDocument(path: string): void }) {
  const children = findDir(snapshot.tree, path);
  const parent = path.includes('/') ? path.split('/').slice(0, -1).join('/') : '';
  const title = path === '' ? snapshot.title : path.split('/').pop();
  return (
    <section className="folder-view page-enter" aria-label={`フォルダ ${path || snapshot.title}`}>
      <header className="folder-head">
        <span className="folder-kicker">FOLDER</span>
        <h1>{title}</h1>
        <p className="folder-path">{path === '' ? '（開いているフォルダ）' : path}</p>
      </header>
      {children === null ? (
        <p className="nav-empty">このフォルダは見つかりません（移動・削除された可能性があります）。</p>
      ) : children.length === 0 ? (
        <p className="nav-empty">このフォルダにはMarkdownファイルがありません。</p>
      ) : (
        <ul className="folder-list">
          {path !== '' && (
            <li>
              <button type="button" className="folder-row is-up" onClick={() => onFolder(parent)}>
                <CornerLeftUp aria-hidden="true" />
                <span className="folder-name">上のフォルダへ</span>
              </button>
            </li>
          )}
          {children.map((node) => (
            <li key={node.path}>
              <button type="button" className={`folder-row${node.kind === 'dir' ? ' is-dir' : ''}`} onClick={() => (node.kind === 'dir' ? onFolder(node.path) : onDocument(node.path))}>
                {node.kind === 'dir' ? <Folder aria-hidden="true" /> : <FileText aria-hidden="true" />}
                <span className="folder-name">{node.name}</span>
                {node.kind === 'dir' && <ChevronRight aria-hidden="true" className="folder-go" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
