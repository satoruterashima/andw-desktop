import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { collectInlineCodePaths, isCodePathCandidate, treeHasDir } from '../../src/shared/code-paths';
import { collectBarePaths, findBarePaths } from '../../src/shared/bare-paths';
import { checkBareLinks } from '../../src/main/safe-fs';
import type { TreeNode } from '../../src/shared/model';

const parse = (md: string) => unified().use(remarkParse).parse(md);

describe('inline-code path candidates: shape test only', () => {
  it('accepts Markdown files and trailing-slash folders, relative to the document', () => {
    for (const v of ['ANDW.md', 'CLAUDE.md', 'docs/01_PRODUCT_REQUIREMENTS.md', '07_RENDER_EXPORT.md', '../README.md', './docs/a.md', '../../x/y.markdown', 'prompts/', 'examples/workspace/', '日本語/仕様書.md', 'a-b_c.d/e.md'])
      expect(isCodePathCandidate(v), v).toBe(true);
  });
  it('leaves ordinary inline code alone', () => {
    for (const v of ['npm run build', 'const x = 1', 'foo()', 'README', 'docs', 'src/main.ts', 'a.txt', '*.md', 'docs/*.md', '<tag>', 'a b.md', '.md', '..md', '../', './', '/', '..', 'x/../y.md?', 'git status', '#heading', 'key: value', ''])
      expect(isCodePathCandidate(v), JSON.stringify(v)).toBe(false);
  });
  it('never accepts URLs, absolute, drive, UNC, home, backslash or scheme forms', () => {
    for (const v of ['https://example.com/a.md', 'file:///x/a.md', '/etc/a.md', '//server/a.md', 'C:/a/b.md', 'C:\\a\\b.md', '\\\\srv\\a.md', '~/a.md', 'javascript:alert(1)//a.md', 'data:text/x.md', 'a\\b.md', '%2e%2e/a.md', 'a/b.md#x', 'a/b.md?x=1'])
      expect(isCodePathCandidate(v), v).toBe(false);
  });
  it('is bounded: very long values are not candidates', () => {
    expect(isCodePathCandidate('a/'.repeat(300) + 'b.md')).toBe(false);
    expect(isCodePathCandidate('a'.repeat(600) + '.md')).toBe(false);
  });
});

describe('collecting inline-code candidates', () => {
  it('takes inline code in prose, tables and lists; not code fences, links, images, html or prose', () => {
    const md = [
      '本文 `docs/a.md` と `npm test` と `examples/workspace/`。',
      '',
      '| 項目 | 場所 |', '|---|---|', '| 仕様 | `docs/06_ANDW_SPEC.md` |', '| 設定 | `ANDW.md` |',
      '',
      '- `../README.md`', '',
      '```', '`docs/fenced.md`', 'docs/fenced2.md', '```', '',
      '[`docs/linked.md`](docs/target.md)', '',
      'prose docs/prose.md here',
    ].join('\n');
    expect(collectInlineCodePaths(parse(md))).toEqual(['docs/a.md', 'examples/workspace/', 'docs/06_ANDW_SPEC.md', 'ANDW.md', '../README.md']);
  });
  it('de-duplicates and caps the number of candidates', () => {
    const md = Array.from({ length: 500 }, (_, i) => `\`d/f${i}.md\` \`d/f${i}.md\``).join('\n\n');
    const found = collectInlineCodePaths(parse(md));
    expect(found.length).toBe(200);
    expect(new Set(found).size).toBe(200);
    expect(collectInlineCodePaths(parse(md), 5)).toHaveLength(5);
  });
  it('is fast on hostile input (thousands of inline spans, very long spans)', () => {
    const md = '`a/b.md` '.repeat(20_000) + '`' + 'x'.repeat(200_000) + '`';
    const tree = parse(md);
    const t = performance.now();
    collectInlineCodePaths(tree);
    expect(performance.now() - t).toBeLessThan(1000);
  });
});

describe('prose false positive: a Japanese sentence with Latin words is not a path', () => {
  it('"Workspace/ProjectのANDW.md使用例" is plain text', () => {
    expect(findBarePaths('Workspace/ProjectのANDW.md使用例')).toEqual([]);
    expect(findBarePaths('| 例 | Workspace/ProjectのANDW.md使用例 |')).toEqual([]);
    expect(collectBarePaths(parse('Workspace/ProjectのANDW.md使用例'))).toEqual([]);
  });
  it('real paths, including Japanese names, still count (and still warn when missing)', () => {
    expect(findBarePaths('docs/progress/issue-007-report.md').map((m) => m.text)).toEqual(['docs/progress/issue-007-report.md']);
    expect(findBarePaths('詳細は docs/仕様書/日本語のメモ.md を参照').map((m) => m.text)).toEqual(['docs/仕様書/日本語のメモ.md']);
    expect(findBarePaths('docs/progress/issue-099-draft.md はまだない').map((m) => m.text)).toEqual(['docs/progress/issue-099-draft.md']);
    expect(findBarePaths('see ./notes/a.md、../up/b.md。').map((m) => m.text)).toEqual(['./notes/a.md', '../up/b.md']);
  });
});

describe('checkBareLinks with files and folders (root-bounded, read-only)', () => {
  let tmp: string;
  let root: string;
  let linked = false;
  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-code-'));
    root = path.join(tmp, 'root');
    await fs.mkdir(path.join(root, 'docs'), { recursive: true });
    await fs.mkdir(path.join(root, 'examples', 'workspace'), { recursive: true });
    await fs.mkdir(path.join(root, '日本語'), { recursive: true });
    await fs.writeFile(path.join(root, 'README.md'), '# r', 'utf8');
    await fs.writeFile(path.join(root, 'ANDW.md'), '# a', 'utf8');
    await fs.writeFile(path.join(root, 'docs', '01_REQ.md'), '# 1', 'utf8');
    await fs.writeFile(path.join(root, 'docs', '07_RENDER.md'), '# 7', 'utf8');
    await fs.writeFile(path.join(root, '日本語', '仕様書.md'), '# j', 'utf8');
    await fs.writeFile(path.join(root, 'docs', 'file.md'), '# f', 'utf8');
    await fs.mkdir(path.join(tmp, 'outside'), { recursive: true });
    await fs.writeFile(path.join(tmp, 'outside', 'secret.md'), '# secret', 'utf8');
    try { await fs.symlink(path.join(tmp, 'outside'), path.join(root, 'escape'), 'junction'); linked = true; } catch { linked = false; }
    root = await fs.realpath(root);
  });
  afterAll(async () => { await fs.rm(tmp, { recursive: true, force: true }); });

  it('README.md: root-level and docs/ references open; sibling and parent forms from docs/ open too', async () => {
    const a = await checkBareLinks(root, 'README.md', ['ANDW.md', 'docs/01_REQ.md', 'examples/workspace/', 'docs/']);
    expect(a.map((r) => [r.state, r.path, r.kind])).toEqual([['ok', 'ANDW.md', undefined], ['ok', 'docs/01_REQ.md', undefined], ['ok', 'examples/workspace', 'folder'], ['ok', 'docs', 'folder']]);
    const b = await checkBareLinks(root, 'docs/06_SPEC.md', ['07_RENDER.md', '../README.md', '../examples/workspace/', '日本語/仕様書.md']);
    expect(b.map((r) => [r.state, r.path])).toEqual([['ok', 'docs/07_RENDER.md'], ['ok', 'README.md'], ['ok', 'examples/workspace'], ['ok', '日本語/仕様書.md']]);
  });
  it('works without an ANDW.md anywhere (Quick View): resolution never reads it', async () => {
    const r = await checkBareLinks(root, 'docs/01_REQ.md', ['07_RENDER.md']);
    expect(r[0]).toMatchObject({ state: 'ok', path: 'docs/07_RENDER.md' });
  });
  it('a file is not a folder and a folder is not a document', async () => {
    const r = await checkBareLinks(root, 'README.md', ['docs/file.md/', 'docs', 'docs/']);
    expect(r[0]!.state).toBe('missing');
    expect(r[1]!.state).toBe('not-document');
    expect(r[2]).toMatchObject({ state: 'ok', kind: 'folder' });
  });
  it('missing files / folders are missing, outside-root is blocked (without revealing existence)', async () => {
    const r = await checkBareLinks(root, 'docs/01_REQ.md', ['nothing.md', 'nowhere/', '../../outside/secret.md', '../../nope.md', '../../outside/']);
    expect(r.map((x) => x.state)).toEqual(['missing', 'missing', 'blocked', 'blocked', 'blocked']);
    expect(r[2]!.reason).toBe(r[3]!.reason);
  });
  it('junction / symlink out of the root is blocked for files and folders', async () => {
    if (!linked) return;
    const r = await checkBareLinks(root, 'README.md', ['escape/secret.md', 'escape/']);
    expect(r.map((x) => x.state)).toEqual(['blocked', 'blocked']);
  });
  it('URLs, schemes, absolute and drive forms are never resolved', async () => {
    const r = await checkBareLinks(root, 'README.md', ['https://x/y.md', 'file:///x.md', '/etc/a.md', 'C:/a.md', 'C:/a/', '\\\\srv\\a.md', '/']);
    for (const x of r) expect(x.state, x.text).not.toBe('ok');
  });
  it('very long paths and many candidates are bounded', async () => {
    const r = await checkBareLinks(root, 'README.md', ['a/'.repeat(400) + 'x.md', ...Array.from({ length: 400 }, (_, i) => `d/${i}.md`)]);
    expect(r.length).toBe(200);
    expect(r[0]!.state).not.toBe('ok');
  });
});

describe('treeHasDir', () => {
  const tree = [{ kind: 'dir', name: 'docs', path: 'docs', children: [{ kind: 'dir', name: 'p', path: 'docs/p', children: [] }] }, { kind: 'file', name: 'a.md', path: 'a.md' }] as unknown as TreeNode[];
  it('finds nested folders only', () => {
    expect(treeHasDir(tree, '')).toBe(true);
    expect(treeHasDir(tree, 'docs')).toBe(true);
    expect(treeHasDir(tree, 'docs/p')).toBe(true);
    expect(treeHasDir(tree, 'docs/q')).toBe(false);
    expect(treeHasDir(tree, 'a.md')).toBe(false);
    expect(treeHasDir(tree, 'doc')).toBe(false);
  });
});
