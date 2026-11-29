import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EMPTY_METADATA, UNCATEGORIZED_ID, buildNavGroups, buildTagGroups, collectTags, docKey, listCategories, matchesTags, sanitizeMetadata, withDocTags, type RootMetadata,
} from '../../src/shared/metadata';
import type { DocumentEntryView, DocumentRole, ProjectView } from '../../src/shared/model';
import { MetadataStore, rootKeyOf } from '../../src/main/metadata-store';

const labels = Object.fromEntries(
  ['overview', 'requirements', 'architecture', 'design', 'specification', 'workflow', 'api', 'testing', 'manual', 'plan', 'security', 'decision', 'other'].map((r) => [r, r.toUpperCase()]),
) as Record<DocumentRole, string>;

const doc = (id: string, role: DocumentRole, title: string): DocumentEntryView => ({ id, role, path: `docs/${id}.md`, declaredPath: `docs/${id}.md`, title, state: 'ok' });
const project = (docs: DocumentEntryView[]): ProjectView => ({ id: 'p1', name: 'P', dirPath: '', status: 'ok', issues: [], documents: docs });

describe('metadata model (ADR-024)', () => {
  const projects = [project([doc('a', 'design', 'ベータ'), doc('b', 'design', 'アルファ'), doc('c', 'security', 'Sec'), doc('d', 'other', 'メモ')])];

  it('groups by role category by default, sorted by title, role categories in role order', () => {
    const groups = buildNavGroups(projects, EMPTY_METADATA, labels, 'title');
    expect(groups.map((g) => g.category.name)).toEqual(['DESIGN', 'SECURITY', 'OTHER']);
    expect(groups[0]!.docs.map((d) => d.title)).toEqual(['アルファ', 'ベータ']);
  });

  it('keeps ANDW.md registration order when asked', () => {
    const groups = buildNavGroups(projects, EMPTY_METADATA, labels, 'registered');
    expect(groups[0]!.docs.map((d) => d.title)).toEqual(['ベータ', 'アルファ']);
  });

  it('honours a user category (custom name/order), tags, and uncategorised without touching role', () => {
    const meta: RootMetadata = sanitizeMetadata({
      schema: 1,
      categories: [{ id: 'c_review01', name: 'レビュー待ち', order: -5 }, { id: 'role:design', name: '設計書', order: 100 }],
      docs: { [docKey('p1', 'a')]: { categoryId: 'c_review01', tags: ['最重要', '最重要', 'v2'] }, [docKey('p1', 'd')]: { categoryId: UNCATEGORIZED_ID, tags: [] } },
    });
    const groups = buildNavGroups(projects, meta, labels, 'title');
    expect(groups.map((g) => g.category.name)).toEqual(['レビュー待ち', 'SECURITY', '設計書', '未分類']);
    expect(groups[0]!.docs[0]!.tags).toEqual(['最重要', 'v2']);
    expect(projects[0]!.documents[0]!.role).toBe('design');
    expect(collectTags(projects, meta)).toEqual([{ name: 'v2', count: 1 }, { name: '最重要', count: 1 }]);
  });

  it('filters by tag and by free text (title, path, tag)', () => {
    const meta = sanitizeMetadata({ docs: { [docKey('p1', 'c')]: { tags: ['監査'] } } });
    expect(buildNavGroups(projects, meta, labels, 'title', { tags: ['監査'] }).flatMap((g) => g.docs.map((d) => d.title))).toEqual(['Sec']);
    expect(buildNavGroups(projects, meta, labels, 'title', { query: 'アルファ' }).flatMap((g) => g.docs.map((d) => d.title))).toEqual(['アルファ']);
    expect(buildNavGroups(projects, meta, labels, 'title', { query: 'docs/d.md' }).flatMap((g) => g.docs.map((d) => d.title))).toEqual(['メモ']);
  });

  it('drops a dangling custom category (falls back to automatic) and keeps 未分類 last', () => {
    const meta = sanitizeMetadata({ docs: { [docKey('p1', 'a')]: { categoryId: 'c_gone0000', tags: ['x'] } } });
    expect(meta.docs[docKey('p1', 'a')]).toEqual({ tags: ['x'] });
    expect(listCategories(meta, labels).at(-1)!.id).toBe(UNCATEGORIZED_ID);
  });

  it('sanitizes hostile / oversized input without throwing', () => {
    expect(sanitizeMetadata('x')).toEqual(EMPTY_METADATA);
    const tags = Array.from({ length: 50 }, (_, i) => `t${i}`);
    const m = sanitizeMetadata({ categories: [{ id: '../evil', name: 'x' }, { id: 'c_ok000000', name: 'a'.repeat(200) }], docs: { k: { tags, categoryId: 5 } } });
    expect(m.categories).toHaveLength(1);
    expect(m.categories[0]!.name).toHaveLength(40);
    expect(m.docs.k!.tags).toHaveLength(20);
  });
});

describe('MetadataStore (userData, atomic, per-root)', () => {
  let dir: string;
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-meta-')); });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('persists across store instances (restart) and isolates roots', async () => {
    const a = rootKeyOf('E:\\work\\a');
    const b = rootKeyOf('E:\\work\\b');
    expect(a).not.toBe(b);
    await new MetadataStore(dir).set(a, { docs: { k: { tags: ['最重要'] } } });
    expect((await new MetadataStore(dir).get(a)).docs.k!.tags).toEqual(['最重要']);
    expect(await new MetadataStore(dir).get(b)).toEqual(EMPTY_METADATA);
  });

  it('recovers from a corrupt file and rejects a malformed root key', async () => {
    const store = new MetadataStore(dir);
    const k = rootKeyOf('E:\\x');
    await fs.writeFile(path.join(dir, `${k}.json`), '{not json', 'utf8');
    expect(await store.get(k)).toEqual(EMPTY_METADATA);
    await expect(store.get('../../etc/passwd')).rejects.toThrow();
  });
});

describe('MetadataStore write failures', () => {
  let tmp: string;
  beforeEach(async () => { tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-meta-fail-')); });
  afterEach(async () => { await fs.rm(tmp, { recursive: true, force: true }); });

  it('rejects the failing save (so the UI can warn) and keeps the write queue usable afterwards', async () => {
    const dir = path.join(tmp, 'metadata');
    await fs.writeFile(dir, 'not a directory', 'utf8'); // mkdir/write into it must fail
    const store = new MetadataStore(dir);
    const key = rootKeyOf('E:\fail');
    await expect(store.set(key, { docs: { k: { tags: ['x'] } } })).rejects.toThrow();
    expect(await store.get(key)).toEqual(EMPTY_METADATA); // nothing claims to be saved

    await fs.rm(dir);
    const saved = await store.set(key, { docs: { k: { tags: ['recovered'] } } }); // queue is not poisoned
    expect(saved.docs.k!.tags).toEqual(['recovered']);
    expect((await new MetadataStore(dir).get(key)).docs.k!.tags).toEqual(['recovered']);
  });
});

describe('tag navigation (tags must be usable once set)', () => {
  const projects = [project([doc('a', 'design', 'ベータ'), doc('b', 'design', 'アルファ'), doc('c', 'security', 'Sec'), doc('d', 'other', 'メモ')])];
  const meta = sanitizeMetadata({
    docs: {
      [docKey('p1', 'a')]: { tags: ['最重要', 'v2'] },
      [docKey('p1', 'b')]: { tags: ['v2'] },
      [docKey('p1', 'c')]: { tags: ['最重要', '監査', 'v2'] },
    },
  });

  it('groups documents BY tag (multi-tag documents appear in each group) with counts, and the untagged group last', () => {
    const g = buildTagGroups(projects, meta, 'count', 'title');
    expect(g.map((x) => [x.tag, x.docs.length])).toEqual([['v2', 3], ['最重要', 2], ['監査', 1], [null, 1]]);
    expect(g[0]!.docs.map((d) => d.title)).toEqual(['Sec', 'アルファ', 'ベータ']);
    expect(g.at(-1)!.docs.map((d) => d.title)).toEqual(['メモ']);
  });

  it('orders tag groups by name or by count', () => {
    expect(buildTagGroups(projects, meta, 'name', 'title').map((x) => x.tag)).toEqual(['v2', '監査', '最重要', null]);
    expect(buildTagGroups(projects, meta, 'count', 'title').map((x) => x.tag)).toEqual(['v2', '最重要', '監査', null]);
    const more = withDocTags(meta, 'p1', 'd', ['監査', '監査']);
    expect(buildTagGroups(projects, more, 'count', 'title').map((x) => [x.tag, x.docs.length])).toEqual([['v2', 3], ['監査', 2], ['最重要', 2]]);
  });

  it('filters by several tags with an explicit AND / OR condition, in both views', () => {
    expect(matchesTags(['a', 'b'], ['a', 'b'], 'and')).toBe(true);
    expect(matchesTags(['a'], ['a', 'b'], 'and')).toBe(false);
    expect(matchesTags(['a'], ['a', 'b'], 'or')).toBe(true);
    expect(matchesTags([], [], 'and')).toBe(true);
    const and = buildNavGroups(projects, meta, labels, 'title', { tags: ['最重要', 'v2'], tagMode: 'and' }).flatMap((g) => g.docs.map((d) => d.title));
    expect(and.sort()).toEqual(['Sec', 'ベータ'].sort());
    const or = buildNavGroups(projects, meta, labels, 'title', { tags: ['監査', '最重要'], tagMode: 'or' }).flatMap((g) => g.docs.map((d) => d.title));
    expect(or.sort()).toEqual(['Sec', 'ベータ'].sort());
    expect(buildTagGroups(projects, meta, 'name', 'title', { tags: ['監査'], tagMode: 'or' }).map((x) => x.tag)).toEqual(['v2', '監査', '最重要']);
  });

  it('withDocTags replaces, de-duplicates and caps tags, keeps the category, and removes empty entries', () => {
    const withCat = sanitizeMetadata({ categories: [{ id: 'c_cat00001', name: 'X', order: 1 }], docs: { [docKey('p1', 'a')]: { categoryId: 'c_cat00001', tags: ['x'] } } });
    const next = withDocTags(withCat, 'p1', 'a', ['y', 'y', ' z ']);
    expect(next.docs[docKey('p1', 'a')]).toEqual({ categoryId: 'c_cat00001', tags: ['y', 'z'] });
    expect(withDocTags(EMPTY_METADATA, 'p1', 'a', []).docs).toEqual({});
    const many = withDocTags(EMPTY_METADATA, 'p1', 'a', Array.from({ length: 40 }, (_, i) => 't' + i));
    expect(many.docs[docKey('p1', 'a')]!.tags).toHaveLength(20);
  });
});
