import { ChevronRight, Folder } from 'lucide-react';
import { pathSegments } from '../../shared/history';

interface Props {
  rootTitle: string;
  /** Root-relative path of the open document or folder ('' = root). */
  path: string;
  /** True when `path` is a file (its last segment is the current page, not a link). */
  isFile: boolean;
  onFolder(path: string): void;
  compact?: boolean;
}

/** Real folder hierarchy: each folder opens that folder's listing inside the root (never the OS file manager). */
export function Breadcrumb({ rootTitle, path, isFile, onFolder, compact = false }: Props) {
  const segments = pathSegments(path);
  const items = [{ name: rootTitle, path: '', isRoot: true, current: segments.length === 0 }, ...segments.map((s, i) => ({ ...s, isRoot: false, current: i === segments.length - 1 }))];
  // Long paths: keep the root, the last two segments, and collapse the middle into "…".
  const keep = compact ? 2 : 4;
  const collapsed = items.length > keep + 1;
  const visible = collapsed ? [items[0]!, ...items.slice(items.length - keep)] : items;
  const hidden = collapsed ? items.slice(1, items.length - keep) : [];
  const fullLabel = [rootTitle, ...segments.map((s) => s.name)].join(' / ');

  return (
    <nav className={`breadcrumb${compact ? ' is-compact' : ''}`} aria-label={`現在の位置: ${fullLabel}`}>
      <ol>
        {visible.map((item, i) => (
          <li key={item.path || 'root'}>
            {i > 0 && <ChevronRight aria-hidden="true" className="crumb-sep" />}
            {i === 1 && collapsed && (
              <>
                <span className="crumb crumb-ellipsis" title={hidden.map((h) => h.name).join(' / ')} aria-hidden="true">…</span>
                <ChevronRight aria-hidden="true" className="crumb-sep" />
              </>
            )}
            {item.current && isFile && !item.isRoot ? (
              <span className="crumb crumb-current" aria-current="page" title={item.name}>{item.name}</span>
            ) : (
              <button type="button" className={`crumb crumb-link${item.current ? ' crumb-current' : ''}`} onClick={() => onFolder(item.path)} title={item.isRoot ? 'フォルダの一覧へ' : `${item.path} の一覧へ`}>
                {item.isRoot && <Folder aria-hidden="true" />}
                <span>{item.name}</span>
              </button>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
