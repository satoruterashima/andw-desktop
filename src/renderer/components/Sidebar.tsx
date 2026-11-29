import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight, Folder, FolderOpen, FileText, CircleAlert, TriangleAlert, ShieldAlert, FileQuestion,
  LayoutGrid, FolderTree, Info, FilePlus2, Layers, Boxes, Eye, Search, ArrowDownAZ, ListOrdered, Tags, Tag, X, ArrowDown01,
} from 'lucide-react';
import type { DocumentEntryView, RootSnapshot, TreeNode } from '../../shared/model';
import { buildNavGroups, buildTagGroups, collectTags, type DocSort, type NavDoc, type RootMetadata, type TagMode, type TagSort } from '../../shared/metadata';
import { ROLE_META, ROLE_LABELS } from '../roles';
import { afterimage, richFxOn } from '../fx/rich';

type Tab = 'roles' | 'folders' | 'tags';
const TAB_ORDER: Tab[] = ['roles', 'folders', 'tags'];

interface Props {
  snapshot: RootSnapshot;
  selectedPath: string | null;
  onSelect(path: string): void;
  onShowOverview(): void;
  overviewActive: boolean;
  metadata: RootMetadata;
  onOrganize(): void;
  /** Folded away by the narrow-window plan or by the user: kept mounted (scroll, folds) but out of sight and out of the tab order. */
  hidden?: boolean;
}

export const KIND_LABEL = { workspace: 'Workspace', project: 'Project', quick: 'Quick View' } as const;
const KIND_ICON = { workspace: Boxes, project: Layers, quick: Eye } as const;

function DocItem({ doc, selected, onSelect, tags = [], project }: { doc: DocumentEntryView; selected: boolean; onSelect(path: string): void; tags?: string[]; project?: string }) {
  const meta = ROLE_META[doc.role];
  const Icon = meta.icon;
  const name = doc.title ?? doc.declaredPath.split('/').pop() ?? doc.declaredPath;
  const unavailable = doc.state !== 'ok';
  return (
    <li>
      <button
        type="button"
        className={`nav-item tone-${meta.tone}${selected ? ' is-selected' : ''}${unavailable ? ' is-unavailable' : ''}`}
        aria-current={selected ? 'page' : undefined}
        disabled={unavailable}
        onClick={() => onSelect(doc.path)}
        title={name === doc.declaredPath ? name : `${name}
${doc.declaredPath}`}
      >
        <span className="nav-item-icon"><Icon aria-hidden="true" /></span>
        <span className="nav-item-text">
          <span className="nav-item-title">{name}</span>
          <span className="nav-item-sub">
            {project ? `${project} · ` : ''}{meta.label}
            {doc.state === 'missing' && <span className="nav-state nav-state-missing"><FileQuestion aria-hidden="true" />見つかりません</span>}
            {doc.state === 'blocked' && <span className="nav-state nav-state-blocked"><ShieldAlert aria-hidden="true" />読み込み拒否</span>}
          </span>
          {tags.length > 0 && <span className="nav-item-tags">{tags.slice(0, 3).map((t) => <span key={t} className="nav-tag">{t}</span>)}</span>}
        </span>
      </button>
    </li>
  );
}

function CategoryGroup({ title, count, open, onToggle, children }: { title: string; count: number; open: boolean; onToggle(): void; children: React.ReactNode }) {
  return (
    <section className="nav-project nav-category">
      <button type="button" className="nav-project-head" aria-expanded={open} onClick={onToggle}>
        <ChevronRight aria-hidden="true" className="chevron" />
        <span className="nav-project-name">{title}</span>
        <span className="nav-count">{count}</span>
      </button>
      <div className="collapse" data-open={open}>
        <div className="collapse-inner">
          <ul className="nav-list">{children}</ul>
        </div>
      </div>
    </section>
  );
}

function ancestorsOf(path: string | null): string[] {
  if (!path) return [];
  const parts = path.split('/');
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
}

function TreeLevel({ nodes, depth, expanded, toggle, selectedPath, onSelect }: {
  nodes: TreeNode[]; depth: number; expanded: Set<string>; toggle(path: string): void; selectedPath: string | null; onSelect(path: string): void;
}) {
  return (
    <ul className="tree" role={depth === 0 ? 'tree' : 'group'} aria-label={depth === 0 ? 'フォルダ内のMarkdown' : undefined}>
      {nodes.map((node) => {
        if (node.kind === 'file') {
          const selected = node.path === selectedPath;
          return (
            <li key={node.path} role="treeitem" aria-selected={selected}>
              <button type="button" className={`tree-row is-file${selected ? ' is-selected' : ''}`} data-depth={Math.min(depth, 12)} onClick={() => onSelect(node.path)} title={node.path}>
                <FileText aria-hidden="true" className="tree-icon" />
                <span className="tree-label">{node.name}</span>
              </button>
            </li>
          );
        }
        const open = expanded.has(node.path);
        return (
          <li key={node.path} role="treeitem" aria-expanded={open} aria-selected={false}>
            <button type="button" className="tree-row is-dir" data-depth={Math.min(depth, 12)} onClick={() => toggle(node.path)} title={node.path}>
              <ChevronRight aria-hidden="true" className="chevron" />
              {open ? <FolderOpen aria-hidden="true" className="tree-icon" /> : <Folder aria-hidden="true" className="tree-icon" />}
              <span className="tree-label">{node.name}</span>
            </button>
            {open && node.children && (
              <TreeLevel nodes={node.children} depth={depth + 1} expanded={expanded} toggle={toggle} selectedPath={selectedPath} onSelect={onSelect} />
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * One accent bar that glides to the selected row (transform only). It is measured from the DOM, follows
 * folds/unfolds through a ResizeObserver, and is hidden while the selected row is not visible.
 */
function useNavIndicator(inner: React.RefObject<HTMLDivElement | null>, deps: unknown[]) {
  const [pos, setPos] = useState<{ y: number; h: number } | null>(null);
  const [ready, setReady] = useState(false);
  const measure = () => {
    const el = inner.current;
    if (!el) return;
    const sel = el.querySelector<HTMLElement>('.nav-item[aria-current="page"], .tree-row.is-selected');
    const box = sel?.getBoundingClientRect();
    if (!sel || !box || box.height < 4 || sel.closest('[data-open="false"]')) {
      setPos((p) => (p === null ? p : null));
      return;
    }
    const y = Math.round(box.top - el.getBoundingClientRect().top);
    const h = Math.round(box.height);
    setPos((p) => (p && p.y === y && p.h === h ? p : { y, h }));
  };
  useLayoutEffect(measure, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = inner.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Rich only: the indicator leaves a short afterimage at the row it just left (selection feels like it travels).
  const prevPos = useRef(pos);
  useEffect(() => {
    const before = prevPos.current;
    prevPos.current = pos;
    if (!before || !pos || before.y === pos.y || !ready || !richFxOn()) return;
    const host = inner.current;
    const ind = host?.querySelector('.nav-indicator');
    if (!host || !ind) return;
    const hr = host.getBoundingClientRect();
    afterimage({ left: hr.left, top: hr.top + before.y, width: hr.width, height: before.h }, { dy: pos.y > before.y ? 10 : -10, ms: 320 });
  }, [pos]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (pos && !ready) {
      const id = requestAnimationFrame(() => setReady(true)); // no glide from the top on the very first placement
      return () => cancelAnimationFrame(id);
    }
  }, [pos, ready]);
  return { pos, ready };
}

export function Sidebar({ snapshot, selectedPath, onSelect, onShowOverview, overviewActive, metadata, onOrganize, hidden }: Props) {
  const isQuick = snapshot.kind === 'quick';
  const [tab, setTab] = useState<Tab>(isQuick ? 'folders' : 'roles');
  const [tabDir, setTabDir] = useState(1);
  const [query, setQuery] = useState('');
  const [selTags, setSelTags] = useState<string[]>([]);
  const [tagMode, setTagMode] = useState<TagMode>('and');
  const [sort, setSort] = useState<DocSort>('title');
  const [tagSort, setTagSort] = useState<TagSort>('count');
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const filter = useMemo(() => ({ tags: selTags, tagMode, query }), [selTags, tagMode, query]);
  const groups = useMemo(() => buildNavGroups(snapshot.projects, metadata, ROLE_LABELS, sort, filter), [snapshot.projects, metadata, sort, filter]);
  const tagGroups = useMemo(() => buildTagGroups(snapshot.projects, metadata, tagSort, sort, filter), [snapshot.projects, metadata, tagSort, sort, filter]);
  const tags = useMemo(() => collectTags(snapshot.projects, metadata), [snapshot.projects, metadata]);
  const untaggedCount = useMemo(() => snapshot.projects.reduce((n, p) => n + p.documents.filter((d) => (metadata.docs[`${p.id}\u0000${d.id}`]?.tags.length ?? 0) === 0).length, 0), [snapshot.projects, metadata]);
  const filtering = query.trim() !== '' || selTags.length > 0;
  const multiProject = snapshot.projects.length > 1;
  const toggleGroup = (id: string) => setClosed((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const toggleTag = (name: string) => setSelTags((prev) => (prev.includes(name) ? prev.filter((t) => t !== name) : [...prev, name]));
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(snapshot.tree.filter((n) => n.kind === 'dir').map((n) => n.path)));
  const innerRef = useRef<HTMLDivElement>(null);

  const selectTab = (next: Tab) => {
    if (next === tab) return;
    setTabDir(TAB_ORDER.indexOf(next) > TAB_ORDER.indexOf(tab) ? 1 : -1);
    setTab(next);
  };

  useEffect(() => {
    setTab(snapshot.kind === 'quick' ? 'folders' : 'roles');
  }, [snapshot.rootId, snapshot.kind]);

  // Reveal the selected file in the folder tree.
  useEffect(() => {
    const ancestors = ancestorsOf(selectedPath);
    if (ancestors.length === 0) return;
    setExpanded((prev) => (ancestors.every((a) => prev.has(a)) ? prev : new Set([...prev, ...ancestors])));
  }, [selectedPath]);

  const toggle = (path: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const issueCount = useMemo(
    () => snapshot.definition.issues.length + snapshot.projects.reduce((n, p) => n + p.issues.length, 0),
    [snapshot],
  );
  const KindIcon = KIND_ICON[snapshot.kind];
  const { pos: indicator, ready: indicatorReady } = useNavIndicator(innerRef, [selectedPath, tab, groups, tagGroups, expanded, closed]);

  const tagFilter = (
    <>
      {tags.length > 0 && (
        <div className="nav-tags" role="group" aria-label="タグで絞り込む（複数選択できます）">
          {tags.map((t) => (
            <button key={t.name} type="button" className={`nav-tag-btn${selTags.includes(t.name) ? ' is-on' : ''}`} aria-pressed={selTags.includes(t.name)} onClick={() => toggleTag(t.name)}>
              {t.name}<small>{t.count}</small>
            </button>
          ))}
          {selTags.length > 0 && <button type="button" className="nav-tag-clear" onClick={() => setSelTags([])} aria-label="タグの絞り込みを解除"><X aria-hidden="true" /></button>}
        </div>
      )}
      {selTags.length > 1 && (
        <div className="nav-mode" role="group" aria-label="複数タグの条件">
          <span>{selTags.length}個のタグを</span>
          <button type="button" className={tagMode === 'and' ? 'is-on' : ''} aria-pressed={tagMode === 'and'} onClick={() => setTagMode('and')} title="選んだタグをすべて持つ文書">すべて含む（AND）</button>
          <button type="button" className={tagMode === 'or' ? 'is-on' : ''} aria-pressed={tagMode === 'or'} onClick={() => setTagMode('or')} title="選んだタグのどれかを持つ文書">どれか含む（OR）</button>
        </div>
      )}
    </>
  );
  const searchBox = (
    <label className="nav-search">
      <Search aria-hidden="true" />
      <input type="search" value={query} placeholder="絞り込み（名前・パス・タグ）" aria-label="文書を絞り込む" onChange={(e) => setQuery(e.target.value)} />
    </label>
  );
  const docSortButtons = (
    <div className="nav-sort" role="group" aria-label="文書の並び順">
      <button type="button" className={sort === 'title' ? 'is-on' : ''} aria-pressed={sort === 'title'} onClick={() => setSort('title')} title="文書をタイトル順に並べる"><ArrowDownAZ aria-hidden="true" />タイトル順</button>
      <button type="button" className={sort === 'registered' ? 'is-on' : ''} aria-pressed={sort === 'registered'} onClick={() => setSort('registered')} title="ANDW.mdの登録順に並べる"><ListOrdered aria-hidden="true" />登録順</button>
    </div>
  );
  const renderDocs = (docs: NavDoc[]) =>
    docs.map((d) => (
      <DocItem key={d.project.id + d.entry.id} doc={d.entry} selected={d.entry.path !== '' && d.entry.path === selectedPath} onSelect={onSelect} tags={d.tags} project={multiProject ? d.project.name : undefined} />
    ));

  return (
    <aside className={`sidebar${hidden ? ' is-folded' : ''}`} aria-label="文書ナビゲーション" aria-hidden={hidden || undefined} inert={hidden || undefined}>
      <header className="sidebar-head">
        <button type="button" className={`root-card${overviewActive ? ' is-active' : ''}`} onClick={onShowOverview} aria-current={overviewActive ? 'page' : undefined}>
          <span className={`kind-badge kind-${snapshot.kind}`}>
            <KindIcon aria-hidden="true" />
            {KIND_LABEL[snapshot.kind]}
          </span>
          <span className="root-title">{snapshot.title}</span>
          <span className="root-folder">
            <Folder aria-hidden="true" />
            <span>{snapshot.folderName}</span>
          </span>
        </button>
      </header>

      {snapshot.definition.status === 'absent' && (
        <div className="side-note tone-info">
          <Info aria-hidden="true" />
          <div>
            <p>ANDW.mdがないため、フォルダ構成のまま表示しています。</p>
            <button type="button" className="link-btn" onClick={onShowOverview}>
              <FilePlus2 aria-hidden="true" />
              概要で「ANDWで初期設定」
            </button>
          </div>
        </div>
      )}
      {snapshot.definition.status === 'invalid' && (
        <button type="button" className="side-note tone-danger as-button" onClick={onShowOverview}>
          <CircleAlert aria-hidden="true" />
          <span>ANDW.mdに問題があるため、Quick Viewで表示しています。<strong>詳細を見る</strong></span>
        </button>
      )}
      {snapshot.definition.status === 'valid' && issueCount > 0 && (
        <button type="button" className="side-note tone-warning as-button" onClick={onShowOverview}>
          <TriangleAlert aria-hidden="true" />
          <span>定義に{issueCount}件の注意点があります。<strong>確認する</strong></span>
        </button>
      )}

      {!isQuick && (
        <div className="segmented" data-n="3" role="tablist" aria-label="表示の切り替え">
          <button type="button" role="tab" id="tab-roles" aria-controls="panel-roles" aria-selected={tab === 'roles'} className="segmented-item" onClick={() => selectTab('roles')}>
            <LayoutGrid aria-hidden="true" />
            カテゴリ
          </button>
          <button type="button" role="tab" id="tab-folders" aria-controls="panel-folders" aria-selected={tab === 'folders'} className="segmented-item" onClick={() => selectTab('folders')}>
            <FolderTree aria-hidden="true" />
            フォルダ
          </button>
          <button type="button" role="tab" id="tab-tags" aria-controls="panel-tags" aria-selected={tab === 'tags'} className="segmented-item" onClick={() => selectTab('tags')}>
            <Tag aria-hidden="true" />
            タグ
          </button>
          <span className="segmented-thumb" data-pos={TAB_ORDER.indexOf(tab)} aria-hidden="true" />
        </div>
      )}

      <div className={`sidebar-scroll${indicator ? ' has-indicator' : ''}`}>
        <div className="nav-inner" ref={innerRef} style={{ ['--tab-dir' as string]: tabDir }}>
          <span
            className={`nav-indicator${indicator && indicatorReady ? ' is-ready' : ''}`}
            aria-hidden="true"
            style={indicator ? { ['--y' as string]: `${indicator.y}px`, ['--s' as string]: indicator.h / 100, opacity: 1 } : { opacity: 0 }}
          />
          {tab === 'roles' && !isQuick ? (
            <div role="tabpanel" id="panel-roles" aria-labelledby="tab-roles" className="tab-panel" key="roles">
              <div className="nav-tools">
                {searchBox}
                <div className="nav-tools-row">
                  {docSortButtons}
                  <button type="button" className="nav-organize" onClick={onOrganize} title="カテゴリとタグを編集"><Tags aria-hidden="true" />整理</button>
                </div>
                {tagFilter}
                <p className="nav-rule">カテゴリはあなたが決めた順、文書は{sort === 'title' ? 'タイトル順' : 'ANDW.mdの登録順'}。</p>
              </div>
              {snapshot.projects.length === 0 ? (
                <p className="nav-empty">登録されたProjectはありません。</p>
              ) : groups.length === 0 ? (
                <p className="nav-empty">{filtering ? '条件に一致する文書はありません。' : '登録された文書はありません。'}</p>
              ) : (
                groups.map((g) => (
                  <CategoryGroup key={g.category.id} title={g.category.name} count={g.docs.length} open={filtering || !closed.has(`c:${g.category.id}`)} onToggle={() => toggleGroup(`c:${g.category.id}`)}>
                    {renderDocs(g.docs)}
                  </CategoryGroup>
                ))
              )}
            </div>
          ) : tab === 'tags' && !isQuick ? (
            <div role="tabpanel" id="panel-tags" aria-labelledby="tab-tags" className="tab-panel" key="tags">
              <div className="nav-tools">
                {searchBox}
                <div className="nav-tools-row">
                  <div className="nav-sort" role="group" aria-label="タググループの並び順">
                    <button type="button" className={tagSort === 'count' ? 'is-on' : ''} aria-pressed={tagSort === 'count'} onClick={() => setTagSort('count')} title="文書の多いタグから並べる"><ArrowDown01 aria-hidden="true" />件数順</button>
                    <button type="button" className={tagSort === 'name' ? 'is-on' : ''} aria-pressed={tagSort === 'name'} onClick={() => setTagSort('name')} title="タグ名の五十音・ABC順に並べる"><ArrowDownAZ aria-hidden="true" />タグ名順</button>
                  </div>
                  <button type="button" className="nav-organize" onClick={onOrganize} title="カテゴリとタグを編集"><Tags aria-hidden="true" />整理</button>
                </div>
                <div className="nav-tools-row">{docSortButtons}</div>
                {tagFilter}
                <p className="nav-rule">タグごとに文書をまとめて表示します。複数のタグを持つ文書は、そのすべてのグループに出ます。タグなしの文書（{untaggedCount}件）は最後にまとまります。</p>
              </div>
              {tags.length === 0 && <p className="nav-empty">まだタグがありません。文書の見出しの「タグを追加」から付けられます。</p>}
              {tagGroups.length === 0 ? (
                <p className="nav-empty">{filtering ? '条件に一致する文書はありません。' : 'タグを付けた文書がありません。文書の見出しの「タグを追加」から付けられます。'}</p>
              ) : (
                tagGroups.map((g) => {
                  const id = `t:${g.tag ?? '\u0000none'}`;
                  return (
                    <CategoryGroup key={id} title={g.tag === null ? 'タグなし' : `#${g.tag}`} count={g.docs.length} open={filtering || !closed.has(id)} onToggle={() => toggleGroup(id)}>
                      {renderDocs(g.docs)}
                    </CategoryGroup>
                  );
                })
              )}
            </div>
          ) : (
            <div role={isQuick ? undefined : 'tabpanel'} id="panel-folders" aria-labelledby={isQuick ? undefined : 'tab-folders'} className="tab-panel" key="folders">
              {snapshot.tree.length === 0 ? (
                <p className="nav-empty">このフォルダにはMarkdownファイルがありません。</p>
              ) : (
                <TreeLevel nodes={snapshot.tree} depth={0} expanded={expanded} toggle={toggle} selectedPath={selectedPath} onSelect={onSelect} />
              )}
            </div>
          )}
        </div>
      </div>

      <footer className="sidebar-foot">
        <span>Markdown {snapshot.markdownFileCount.toLocaleString('ja-JP')}件</span>
        {snapshot.treeTruncated && <span className="foot-warn" title="安全のため走査件数・深さに上限があります">一部のみ表示</span>}
      </footer>
    </aside>
  );
}
