/**
 * User-owned organisation of documents (ADR-024): categories and tags.
 * Stored ONLY in ANDW's userData — never written into Markdown or ANDW.md.
 *
 * - `role` comes from ANDW.md and is never changed here.
 * - Every document gets an automatic category from its role (`role:<role>`),
 *   unless the user assigns another one (custom `c_…` or `__none__`).
 * - Categories have a user-defined name and order; renaming/reordering the
 *   automatic role categories is stored as an override.
 */
import { DOCUMENT_ROLES, type DocumentEntryView, type DocumentRole, type ProjectView } from './model';

export const UNCATEGORIZED_ID = '__none__';
export const ROLE_CATEGORY_PREFIX = 'role:';

export const MAX_CATEGORIES = 100;
export const MAX_DOC_ENTRIES = 5000;
export const MAX_TAGS_PER_DOC = 20;
export const MAX_NAME_LENGTH = 40;

export interface CategoryDef {
  id: string;
  name: string;
  order: number;
}

export interface DocMeta {
  /** Explicit category; absent = automatic (from role). */
  categoryId?: string;
  tags: string[];
}

export interface RootMetadata {
  schema: 1;
  /** Overrides for role categories + user-defined categories. */
  categories: CategoryDef[];
  /** key: see docKey(). */
  docs: Record<string, DocMeta>;
}

export const EMPTY_METADATA: RootMetadata = { schema: 1, categories: [], docs: {} };

/** Stable key for a document registered in ANDW.md (survives file moves as long as the id stays). */
export function docKey(projectId: string, docId: string): string {
  return `${projectId}\u0000${docId}`;
}

export function cleanName(value: unknown): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_NAME_LENGTH) : '';
}

export function cleanTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const t of value) {
    const tag = cleanName(t);
    if (tag && !out.includes(tag)) out.push(tag);
    if (out.length >= MAX_TAGS_PER_DOC) break;
  }
  return out;
}

const CATEGORY_ID = /^(role:[a-z]+|c_[a-z0-9]{4,24}|__none__)$/;

/** Coerces untrusted data (file contents / IPC payload) into valid metadata. Never throws. */
export function sanitizeMetadata(input: unknown): RootMetadata {
  const obj = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  const categories: CategoryDef[] = [];
  const seen = new Set<string>();
  if (Array.isArray(obj.categories)) {
    for (const raw of obj.categories) {
      if (categories.length >= MAX_CATEGORIES) break;
      const c = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
      const id = typeof c.id === 'string' ? c.id : '';
      const name = cleanName(c.name);
      if (!CATEGORY_ID.test(id) || id === UNCATEGORIZED_ID || seen.has(id) || !name) continue;
      seen.add(id);
      categories.push({ id, name, order: Number.isFinite(c.order) ? Math.trunc(c.order as number) : categories.length });
    }
  }
  const docs: Record<string, DocMeta> = {};
  if (typeof obj.docs === 'object' && obj.docs !== null) {
    let n = 0;
    for (const [key, raw] of Object.entries(obj.docs as Record<string, unknown>)) {
      if (n >= MAX_DOC_ENTRIES) break;
      if (key.length > 300) continue;
      const d = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
      const tags = cleanTags(d.tags);
      let categoryId: string | undefined;
      if (typeof d.categoryId === 'string' && CATEGORY_ID.test(d.categoryId)) {
        // A custom category that does not exist (any more) falls back to automatic.
        if (d.categoryId === UNCATEGORIZED_ID || d.categoryId.startsWith(ROLE_CATEGORY_PREFIX) || seen.has(d.categoryId)) categoryId = d.categoryId;
      }
      if (!categoryId && tags.length === 0) continue; // nothing to remember
      docs[key] = categoryId ? { categoryId, tags } : { tags };
      n++;
    }
  }
  return { schema: 1, categories, docs };
}

export interface Category extends CategoryDef {
  /** True for the automatic role categories (they can be renamed/reordered but not deleted). */
  builtin: boolean;
}

/** All categories in display order: role categories (with overrides) + custom ones + 未分類 (always last). */
export function listCategories(meta: RootMetadata, roleLabels: Record<DocumentRole, string>): Category[] {
  const overrides = new Map(meta.categories.map((c) => [c.id, c]));
  const list: Category[] = DOCUMENT_ROLES.map((role, i) => {
    const id = ROLE_CATEGORY_PREFIX + role;
    const o = overrides.get(id);
    return { id, name: o?.name ?? roleLabels[role], order: o?.order ?? i * 10, builtin: true };
  });
  for (const c of meta.categories) if (!c.id.startsWith(ROLE_CATEGORY_PREFIX)) list.push({ ...c, builtin: false });
  list.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'ja'));
  list.push({ id: UNCATEGORIZED_ID, name: '未分類', order: Number.MAX_SAFE_INTEGER, builtin: true });
  return list;
}

export function categoryOf(entry: DocumentEntryView, projectId: string, meta: RootMetadata): string {
  const explicit = meta.docs[docKey(projectId, entry.id)]?.categoryId;
  return explicit ?? ROLE_CATEGORY_PREFIX + entry.role;
}

export function tagsOf(entry: DocumentEntryView, projectId: string, meta: RootMetadata): string[] {
  return meta.docs[docKey(projectId, entry.id)]?.tags ?? [];
}

export type DocSort = 'title' | 'registered';

export interface NavDoc {
  entry: DocumentEntryView;
  project: ProjectView;
  title: string;
  tags: string[];
}

export interface NavGroup {
  category: Category;
  docs: NavDoc[];
}

/** How several selected tags combine: AND = the document has all of them, OR = at least one. */
export type TagMode = 'and' | 'or';

export interface NavFilter {
  /** Selected tags (several allowed). Empty / undefined = no tag filter. */
  tags?: string[];
  tagMode?: TagMode;
  query?: string;
}

export function matchesTags(docTags: string[], selected: string[] | undefined, mode: TagMode = 'and'): boolean {
  if (!selected || selected.length === 0) return true;
  return mode === 'and' ? selected.every((t) => docTags.includes(t)) : selected.some((t) => docTags.includes(t));
}

export const docTitle = (entry: DocumentEntryView): string => entry.title ?? entry.declaredPath.split('/').pop() ?? entry.declaredPath;

/**
 * Groups documents by category. Sort rule (shown in the UI): categories by
 * their order; documents by title (Japanese collation) or in ANDW.md order.
 * Empty categories are omitted, except while nothing is filtered… they stay hidden: no noise.
 */
export function buildNavGroups(
  projects: ProjectView[],
  meta: RootMetadata,
  roleLabels: Record<DocumentRole, string>,
  sort: DocSort,
  filter: NavFilter = {},
): NavGroup[] {
  const categories = listCategories(meta, roleLabels);
  const known = new Set(categories.map((c) => c.id));
  const buckets = new Map<string, NavDoc[]>(categories.map((c) => [c.id, []]));
  const query = (filter.query ?? '').trim().toLowerCase();
  for (const project of projects) {
    for (const entry of project.documents) {
      const tags = tagsOf(entry, project.id, meta);
      if (!matchesTags(tags, filter.tags, filter.tagMode)) continue;
      const title = docTitle(entry);
      if (query && !`${title}\n${entry.declaredPath}\n${tags.join(' ')}`.toLowerCase().includes(query)) continue;
      let cat = categoryOf(entry, project.id, meta);
      if (!known.has(cat)) cat = UNCATEGORIZED_ID;
      buckets.get(cat)?.push({ entry, project, title, tags });
    }
  }
  const groups: NavGroup[] = [];
  for (const category of categories) {
    const docs = buckets.get(category.id) ?? [];
    if (docs.length === 0) continue;
    if (sort === 'title') docs.sort((a, b) => a.title.localeCompare(b.title, 'ja'));
    groups.push({ category, docs });
  }
  return groups;
}

/** All tags in use with counts (most used first, then name). */
export function collectTags(projects: ProjectView[], meta: RootMetadata): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const project of projects) for (const entry of project.documents) for (const t of tagsOf(entry, project.id, meta)) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ja'));
}

export function newCategoryId(): string {
  return `c_${Math.random().toString(36).slice(2, 10).padEnd(8, '0')}`;
}

export type TagSort = 'name' | 'count';

export interface TagGroup {
  /** null = the documents that have no tag. */
  tag: string | null;
  docs: NavDoc[];
}

/**
 * "Tag" navigation: documents grouped BY tag (a document with several tags appears in each of its groups).
 * Groups are ordered by tag name or by document count (most first); documents without any tag come last as their own group.
 * This is grouping, not sorting: the title/registered order of documents inside a group is unchanged.
 */
export function buildTagGroups(
  projects: ProjectView[],
  meta: RootMetadata,
  sort: TagSort,
  docSort: DocSort,
  filter: NavFilter = {},
): TagGroup[] {
  const query = (filter.query ?? '').trim().toLowerCase();
  const byTag = new Map<string, NavDoc[]>();
  const untagged: NavDoc[] = [];
  for (const project of projects) {
    for (const entry of project.documents) {
      const tags = tagsOf(entry, project.id, meta);
      if (!matchesTags(tags, filter.tags, filter.tagMode)) continue;
      const title = docTitle(entry);
      if (query && !`${title}\n${entry.declaredPath}\n${tags.join(' ')}`.toLowerCase().includes(query)) continue;
      const doc: NavDoc = { entry, project, title, tags };
      if (tags.length === 0) untagged.push(doc);
      else for (const t of tags) byTag.set(t, [...(byTag.get(t) ?? []), doc]);
    }
  }
  const sortDocs = (docs: NavDoc[]) => (docSort === 'title' ? docs.slice().sort((a, b) => a.title.localeCompare(b.title, 'ja')) : docs);
  const groups: TagGroup[] = [...byTag].map(([tag, docs]) => ({ tag, docs: sortDocs(docs) }));
  groups.sort((a, b) => (sort === 'count' ? b.docs.length - a.docs.length || a.tag!.localeCompare(b.tag!, 'ja') : a.tag!.localeCompare(b.tag!, 'ja')));
  if (untagged.length > 0) groups.push({ tag: null, docs: sortDocs(untagged) });
  return groups;
}

/** Returns metadata with this document's tags replaced (cleaned, de-duplicated, capped). Pure; keeps its category. */
export function withDocTags(meta: RootMetadata, projectId: string, docId: string, tags: string[]): RootMetadata {
  const key = docKey(projectId, docId);
  const clean = cleanTags(tags);
  const prev = meta.docs[key];
  const docs = { ...meta.docs };
  if (!prev?.categoryId && clean.length === 0) delete docs[key];
  else docs[key] = prev?.categoryId ? { categoryId: prev.categoryId, tags: clean } : { tags: clean };
  return { ...meta, docs };
}
