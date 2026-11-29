/**
 * Integration: real file system, real fixtures (T-01/T-02/T-03).
 * Also verifies that loading never writes to the opened folder.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadRoot } from '../../src/main/load-root';
import { readImageInsideRoot, readMarkdownInsideRoot, resolveInsideRoot } from '../../src/main/safe-fs';

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

const FIXTURES = path.resolve(__dirname, '../fixtures');
const EXAMPLES = path.resolve(__dirname, '../../examples');
const open = async (dir: string) => loadRoot({ rootId: '00000000-0000-0000-0000-000000000000', realRoot: await fs.realpath(dir) });

async function snapshotTree(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (d: string) => {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else {
        const s = await fs.stat(p);
        out.push(`${path.relative(dir, p)}|${s.size}|${s.mtimeMs}`);
      }
    }
  };
  await walk(dir);
  return out.sort();
}

describe('loadRoot', () => {
  it('T-01: Quick View without ANDW.md, excluded dirs and .env hidden, nothing written', async () => {
    const dir = path.join(FIXTURES, 'quick');
    const before = await snapshotTree(dir);
    const snap = await open(dir);
    expect(snap.kind).toBe('quick');
    expect(snap.definition.status).toBe('absent');
    const paths = JSON.stringify(snap.tree);
    expect(paths).toContain('README.md');
    expect(paths).toContain('notes/meeting.md');
    expect(paths).not.toContain('node_modules');
    expect(paths).not.toContain('.git');
    expect(paths).not.toContain('.env');
    expect(paths).not.toContain('data.txt');
    expect(snap.markdownFileCount).toBe(2);
    expect(await snapshotTree(dir)).toEqual(before);
  });

  it('T-02: workspace keeps documents separated per project and reports mismatches', async () => {
    const snap = await open(path.join(FIXTURES, 'workspace'));
    expect(snap.kind).toBe('workspace');
    expect(snap.title).toBe('テストWorkspace');
    const byId = Object.fromEntries(snap.projects.map((p) => [p.id, p]));
    expect(byId.alpha?.status).toBe('ok');
    expect(byId.alpha?.documents.map((d) => d.path)).toEqual(['alpha/docs/requirements.md', 'alpha/docs/tests.md']);
    expect(byId.alpha?.documents[0]?.title).toBe('Alpha 要件定義書');
    expect(byId.beta?.status).toBe('error');
    expect(byId.beta?.issues[0]?.code).toBe('project-id-mismatch');
    expect(byId.beta?.documents).toEqual([]);
    expect(byId.gamma?.issues[0]?.code).toBe('project-dir-missing');
    expect(byId.nested?.issues[0]?.code).toBe('project-type-mismatch');
  });

  it('T-03: unsafe and missing paths are blocked with warnings, safe docs stay usable', async () => {
    const snap = await open(path.join(FIXTURES, 'traversal'));
    expect(snap.kind).toBe('project');
    const docs = snap.projects[0]!.documents;
    const state = Object.fromEntries(docs.map((d) => [d.id, d.state]));
    expect(state).toEqual({ ok: 'ok', parent: 'blocked', absolute: 'blocked', unc: 'blocked', backslash: 'blocked', url: 'blocked', missing: 'missing', device: 'blocked' });
    expect(snap.projects[0]!.status).toBe('warning');
    expect(JSON.stringify(snap)).not.toContain('# outside');
  });

  it('T-03: invalid definitions fall back to Quick View with issues', async () => {
    const v2 = await open(path.join(FIXTURES, 'invalid-version'));
    expect(v2.kind).toBe('quick');
    expect(v2.definition.status).toBe('invalid');
    expect(v2.definition.issues[0]?.code).toBe('version-unsupported');
    expect(v2.markdownFileCount).toBe(2);

    const broken = await open(path.join(FIXTURES, 'invalid-yaml'));
    expect(broken.kind).toBe('quick');
    expect(broken.definition.issues.map((i) => i.code)).toEqual(expect.arrayContaining(['id-format', 'role-invalid']));
  });

  it('reads the repository examples (examples/workspace)', async () => {
    const snap = await open(path.join(EXAMPLES, 'workspace'));
    expect(snap.kind).toBe('workspace');
    const project = snap.projects.find((p) => p.id === 'example-project');
    expect(project?.status).toBe('ok');
    expect(project?.documents.map((d) => d.role)).toEqual(['requirements', 'workflow']);
  });

  it('reports the known path issue in examples/ANDW.md (docs are not under examples/)', async () => {
    const snap = await open(EXAMPLES);
    expect(snap.kind).toBe('project');
    expect(snap.projects[0]!.documents.every((d) => d.state === 'missing')).toBe(true);
  });
});

describe('symlink / junction escape', () => {
  let tmp: string;
  let linked = false;
  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-test-'));
    await fs.mkdir(path.join(tmp, 'root', 'docs'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'secret'), { recursive: true });
    await fs.writeFile(path.join(tmp, 'secret', 'leak.md'), '# leaked');
    await fs.writeFile(path.join(tmp, 'root', 'docs', 'ok.md'), '# ok');
    await fs.writeFile(path.join(tmp, 'root', 'docs', 'pic.png'), PNG_1X1);
    await fs.writeFile(path.join(tmp, 'secret', 'leak.png'), PNG_1X1);
    await fs.writeFile(
      path.join(tmp, 'root', 'ANDW.md'),
      '---\nandw_version: 1\ntype: project\nid: link\nname: Link\ndocuments:\n  - id: ok\n    role: other\n    path: docs/ok.md\n  - id: leak\n    role: other\n    path: escape/leak.md\n---\n',
    );
    try {
      // Junctions need no admin rights on Windows; on other OSes this is a dir symlink.
      await fs.symlink(path.join(tmp, 'secret'), path.join(tmp, 'root', 'escape'), 'junction');
      linked = true;
    } catch {
      linked = false;
    }
  });
  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('refuses documents whose real path is outside the root', async () => {
    if (!linked) return expect.soft(linked, 'junction could not be created (NOT_RUN)').toBe(true);
    const realRoot = await fs.realpath(path.join(tmp, 'root'));
    const snap = await loadRoot({ rootId: '00000000-0000-0000-0000-000000000000', realRoot });
    const leak = snap.projects[0]!.documents.find((d) => d.id === 'leak');
    expect(leak?.state).toBe('blocked');
    expect(JSON.stringify(snap.tree)).not.toContain('leak.md');
    const read = await readMarkdownInsideRoot(realRoot, 'escape/leak.md');
    expect(read).toMatchObject({ ok: false, code: 'outside-root' });
    expect(await resolveInsideRoot(realRoot, 'docs/ok.md')).toMatchObject({ ok: true });
  });

  it('readMarkdownInsideRoot rejects traversal, non-markdown and missing files', async () => {
    const realRoot = await fs.realpath(path.join(tmp, 'root'));
    expect(await readMarkdownInsideRoot(realRoot, '../secret/leak.md')).toMatchObject({ ok: false, code: 'invalid-path' });
    expect(await readMarkdownInsideRoot(realRoot, 'C:/Windows/win.ini')).toMatchObject({ ok: false, code: 'invalid-path' });
    expect(await readMarkdownInsideRoot(realRoot, 'ANDW.md')).toMatchObject({ ok: true });
    expect(await readMarkdownInsideRoot(realRoot, 'docs/none.md')).toMatchObject({ ok: false, code: 'not-found' });
    await fs.writeFile(path.join(tmp, 'root', 'x.txt'), 'x');
    expect(await readMarkdownInsideRoot(realRoot, 'x.txt')).toMatchObject({ ok: false, code: 'not-markdown' });
  });

  it('readImageInsideRoot serves local images and refuses traversal, escapes and unsupported formats', async () => {
    const realRoot = await fs.realpath(path.join(tmp, 'root'));
    const ok = await readImageInsideRoot(realRoot, 'docs/pic.png');
    expect(ok).toMatchObject({ ok: true });
    if (ok.ok) expect(ok.dataUrl).toBe(`data:image/png;base64,${PNG_1X1.toString('base64')}`);

    expect(await readImageInsideRoot(realRoot, '../secret/leak.png')).toMatchObject({ ok: false, code: 'invalid-path' });
    expect(await readImageInsideRoot(realRoot, 'docs/none.png')).toMatchObject({ ok: false, code: 'not-found' });
    expect(await readImageInsideRoot(realRoot, 'ANDW.md')).toMatchObject({ ok: false, code: 'not-supported' });
    if (linked) expect(await readImageInsideRoot(realRoot, 'escape/leak.png')).toMatchObject({ ok: false, code: 'outside-root' });
  });

  it('readImageInsideRoot rejects unsupported formats and oversized files, and reads several images independently', async () => {
    const realRoot = await fs.realpath(path.join(tmp, 'root'));

    // Unsupported formats, including SVG (deliberately out of scope — it can
    // carry <script>/event-handler payloads; see docs/14_ADR.md ADR-020).
    await fs.writeFile(path.join(tmp, 'root', 'docs', 'vector.svg'), '<svg onload="x"/>');
    await fs.writeFile(path.join(tmp, 'root', 'docs', 'bitmap.bmp'), Buffer.from([0x42, 0x4d]));
    expect(await readImageInsideRoot(realRoot, 'docs/vector.svg')).toMatchObject({ ok: false, code: 'not-supported' });
    expect(await readImageInsideRoot(realRoot, 'docs/bitmap.bmp')).toMatchObject({ ok: false, code: 'not-supported' });

    // A file over MAX_IMAGE_BYTES (8MB) is refused by its size alone — the
    // check happens on `stat()` before the bytes are even read into memory.
    const oversized = Buffer.alloc(8 * 1024 * 1024 + 1);
    await fs.writeFile(path.join(tmp, 'root', 'docs', 'huge.png'), oversized);
    expect(await readImageInsideRoot(realRoot, 'docs/huge.png')).toMatchObject({ ok: false, code: 'too-large' });

    // Several distinct, near-the-limit images read concurrently must each
    // come back with exactly their own bytes — no cross-contamination from
    // sharing a root or from overlapping in-flight reads.
    const imageA = Buffer.alloc(4 * 1024 * 1024, 0xaa);
    const imageB = Buffer.alloc(4 * 1024 * 1024, 0xbb);
    await fs.writeFile(path.join(tmp, 'root', 'docs', 'a.png'), imageA);
    await fs.writeFile(path.join(tmp, 'root', 'docs', 'b.png'), imageB);
    const [resultA, resultB] = await Promise.all([readImageInsideRoot(realRoot, 'docs/a.png'), readImageInsideRoot(realRoot, 'docs/b.png')]);
    expect(resultA).toMatchObject({ ok: true, dataUrl: `data:image/png;base64,${imageA.toString('base64')}` });
    expect(resultB).toMatchObject({ ok: true, dataUrl: `data:image/png;base64,${imageB.toString('base64')}` });
  });
});
