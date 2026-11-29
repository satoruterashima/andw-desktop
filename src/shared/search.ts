/** Document search used by the command palette / dock (Ctrl+K). Pure; matches title, path and tags. */
import type { DocumentRole, RootSnapshot, TreeNode } from './model';
import { docTitle, tagsOf, type RootMetadata } from './metadata';

export interface SearchItem {
  path: string;
  title: string;
  /** Folder part of the path ('' for the root). */
  dir: string;
  tags: string[];
  role?: DocumentRole;
}

function flattenFiles(nodes: TreeNode[], out: TreeNode[] = []): TreeNode[] {
  for (const n of nodes) {
    if (n.kind === 'file') out.push(n);
    else if (n.children) flattenFiles(n.children, out);
  }
  return out;
}

const dirOf = (path: string): string => path.split('/').slice(0, -1).join('/');

/** ANDW.md documents first (with title/role/tags), then every other Markdown file in the tree. */
export function buildSearchItems(snapshot: RootSnapshot, meta: RootMetadata): SearchItem[] {
  const items: SearchItem[] = [];
  const seen = new Set<string>();
  for (const project of snapshot.projects) {
    for (const doc of project.documents) {
      if (doc.state !== 'ok' || !doc.path || seen.has(doc.path)) continue;
      seen.add(doc.path);
      items.push({ path: doc.path, title: docTitle(doc), dir: dirOf(doc.path), tags: tagsOf(doc, project.id, meta), role: doc.role });
    }
  }
  for (const file of flattenFiles(snapshot.tree)) {
    if (seen.has(file.path)) continue;
    seen.add(file.path);
    items.push({ path: file.path, title: file.name, dir: dirOf(file.path), tags: [] });
  }
  return items;
}

/** Ranked results: title match > tag match > path match; empty query returns the first `limit` items. */
export function searchItems(items: SearchItem[], query: string, limit = 30): SearchItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.slice(0, limit);
  const terms = q.split(/\s+/);
  const scored: { item: SearchItem; score: number }[] = [];
  for (const item of items) {
    const title = item.title.toLowerCase();
    const path = item.path.toLowerCase();
    const tags = item.tags.map((t) => t.toLowerCase());
    let score = 0;
    let all = true;
    for (const t of terms) {
      if (title.startsWith(t)) score += 12;
      else if (title.includes(t)) score += 8;
      else if (tags.some((x) => x.includes(t))) score += 5;
      else if (path.includes(t)) score += 2;
      else {
        all = false;
        break;
      }
    }
    if (all) scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title, 'ja'));
  return scored.slice(0, limit).map((s) => s.item);
}
