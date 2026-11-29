import { describe, expect, it } from 'vitest';
import { buildSearchItems, searchItems } from '../../src/shared/search';
import { docKey, sanitizeMetadata } from '../../src/shared/metadata';
import type { RootSnapshot } from '../../src/shared/model';

const snapshot = {
  rootId: 'r', folderName: 'f', kind: 'workspace', title: 't', definition: { status: 'valid', issues: [] },
  projects: [{ id: 'p', name: 'P', dirPath: '', status: 'ok', issues: [], documents: [
    { id: 'spec', role: 'specification', path: 'docs/spec.md', declaredPath: 'docs/spec.md', title: '文書ビューア 表示仕様', state: 'ok' },
    { id: 'gone', role: 'design', path: '', declaredPath: 'docs/gone.md', state: 'missing' },
  ] }],
  tree: [{ name: 'docs', path: 'docs', kind: 'dir', children: [{ name: 'spec.md', path: 'docs/spec.md', kind: 'file' }, { name: 'memo.md', path: 'docs/memo.md', kind: 'file' }] }, { name: 'README.md', path: 'README.md', kind: 'file' }],
  markdownFileCount: 3, treeTruncated: false, loadedAt: '',
} as unknown as RootSnapshot;

describe('document search', () => {
  const meta = sanitizeMetadata({ docs: { [docKey('p', 'spec')]: { tags: ['最重要'] } } });
  const items = buildSearchItems(snapshot, meta);

  it('lists registered documents (with titles/tags) first, then other files, without duplicates or missing docs', () => {
    expect(items.map((i) => i.path)).toEqual(['docs/spec.md', 'docs/memo.md', 'README.md']);
    expect(items[0]).toMatchObject({ title: '文書ビューア 表示仕様', tags: ['最重要'], dir: 'docs' });
  });
  it('matches title, tag and path with ranking, and requires every term', () => {
    expect(searchItems(items, '表示仕様')[0]!.path).toBe('docs/spec.md');
    expect(searchItems(items, '最重要').map((i) => i.path)).toEqual(['docs/spec.md']);
    expect(searchItems(items, 'memo').map((i) => i.path)).toEqual(['docs/memo.md']);
    expect(searchItems(items, 'spec 最重要')).toHaveLength(1);
    expect(searchItems(items, 'zzz')).toEqual([]);
    expect(searchItems(items, '')).toHaveLength(3);
  });
});
