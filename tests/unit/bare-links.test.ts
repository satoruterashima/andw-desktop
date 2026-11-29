import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { collectBarePaths, findBarePaths } from '../../src/shared/bare-paths';
import { checkBareLinks } from '../../src/main/safe-fs';

describe('bare relative path detection (ADR-028)', () => {
  it('finds docs-style paths in prose, incl. next to Japanese text and punctuation', () => {
    const t = '詳細は docs/progress/issue-007-report.md を参照。また(./notes/a.md)と、../up/b.md。';
    expect(findBarePaths(t).map((m) => m.text)).toEqual(['docs/progress/issue-007-report.md', './notes/a.md', '../up/b.md']);
  });

  it('never treats URLs, absolute or Windows paths, bare file names or other extensions as candidates', () => {
    for (const t of ['https://example.com/docs/a.md', '/etc/docs/a.md', 'C:\\docs\\a.md', 'README.md', 'docs/a.txt', 'a@b/c.md', 'file:///x/y.md']) {
      expect(findBarePaths(t), t).toEqual([]);
    }
  });

  it('skips code, inline code, links and images when scanning a document', () => {
    const md = ['本文 docs/a.md です。', '', '`docs/inline.md`', '', '```', 'docs/fenced.md', '```', '', '[リンク docs/linked.md](docs/target.md)', '', '![docs/img.md](x.png)'].join('\n');
    const tree = unified().use(remarkParse).parse(md);
    expect(collectBarePaths(tree)).toEqual(['docs/a.md']);
  });
});

describe('checkBareLinks (root-bounded, read-only)', () => {
  let tmp: string;
  let root: string;
  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-bare-'));
    root = path.join(tmp, 'root');
    await fs.mkdir(path.join(root, 'docs', 'progress'), { recursive: true });
    await fs.writeFile(path.join(root, 'docs', 'progress', 'issue-007-report.md'), '# r', 'utf8');
    await fs.writeFile(path.join(root, 'docs', 'spec.md'), '# s', 'utf8');
    await fs.writeFile(path.join(tmp, 'secret.md'), '# secret', 'utf8');
    root = await fs.realpath(root);
  });
  afterAll(async () => { await fs.rm(tmp, { recursive: true, force: true }); });

  it('resolves root-relative and document-relative paths, reports missing and blocked with reasons', async () => {
    const r = await checkBareLinks(root, 'README.md', ['docs/progress/issue-007-report.md', 'docs/progress/issue-099-draft.md', '../secret.md']);
    expect(r[0]).toMatchObject({ state: 'ok', path: 'docs/progress/issue-007-report.md' });
    expect(r[1]).toMatchObject({ state: 'missing' });
    expect(r[1]!.reason).toContain('issue-099-draft.md');
    expect(r[2]).toMatchObject({ state: 'blocked' });
    const fromDocs = await checkBareLinks(root, 'docs/spec.md', ['progress/issue-007-report.md']);
    expect(fromDocs[0]).toMatchObject({ state: 'ok', path: 'docs/progress/issue-007-report.md' });
  });

  it('does not leak whether files outside the root exist, and rejects non-strings / non-markdown', async () => {
    const r = await checkBareLinks(root, 'docs/spec.md', ['../../secret.md', '../../nope.md', 42, 'docs/a.txt']);
    expect(r[0]!.state).toBe('blocked');
    expect(r[1]!.state).toBe('blocked');
    expect(r[0]!.reason).toBe(r[1]!.reason);
    expect(r[2]!.state).toBe('not-document');
    expect(r[3]!.state).toBe('not-document');
  });
});

describe('bare path scanning is linear time', () => {
  const time = (fn: () => void) => {
    const t = performance.now();
    fn();
    return performance.now() - t;
  };

  it('50,000 uninterrupted Japanese characters (was ~6.8 s) scan in well under a second', () => {
    const text = 'あ'.repeat(50_000);
    let result: unknown[] = [];
    const ms = time(() => { result = findBarePaths(text); });
    expect(result).toEqual([]);
    expect(ms).toBeLessThan(250);
  });

  it('other worst-case shapes stay fast: dots, slashes, long Japanese runs ending in a real path', () => {
    for (const text of ['a.'.repeat(40_000), 'a/'.repeat(40_000), '日本語の長文'.repeat(8_000) + 'docs/a.md', '-'.repeat(90_000), 'x/y.md, '.repeat(12_000)]) {
      const ms = time(() => findBarePaths(text));
      expect(ms, text.slice(0, 12)).toBeLessThan(500);
    }
  });

  it('still finds every path in a long run of adjacent matches and keeps results identical to before for normal prose', () => {
    expect(findBarePaths('x/y.md, '.repeat(3)).map((m) => m.text)).toEqual(['x/y.md', 'x/y.md', 'x/y.md']);
    expect(findBarePaths('詳細は docs/progress/issue-007-report.md を参照。').map((m) => m.text)).toEqual(['docs/progress/issue-007-report.md']);
  });
});
