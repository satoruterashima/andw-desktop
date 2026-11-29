/**
 * No unpinned writing outside Windows, and the result must never say "not created" when a file may exist.
 * Written BEFORE the fix: these fail on the previous behavior.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadRoot } from '../../src/main/load-root';
import { SetupCreationService, type SetupContext, type SetupHooks } from '../../src/main/setup-create';
import type { SetupDraft } from '../../src/shared/setup-create';

const WIN = process.platform === 'win32';
let tmp: string;
let counter = 1000;
const nextToken = () => `R1${(++counter).toString().padStart(41, 'T')}`.slice(0, 43);
beforeAll(async () => { tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'andw-setup02r1-'))); });
afterAll(async () => { await fs.rm(tmp, { recursive: true, force: true }); });

async function mk(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(path.join(tmp, 'r-'));
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), text, 'utf8');
  }
  return fs.realpath(root);
}
async function tree(root: string): Promise<string> {
  const out: string[] = [];
  const walk = async (d: string): Promise<void> => {
    for (const e of (await fs.readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) out.push(`L ${path.relative(root, p)}`);
      else if (e.isDirectory()) { out.push(`D ${path.relative(root, p)}`); await walk(p); }
      else { const st = await fs.stat(p); out.push(`F ${path.relative(root, p)} ${st.size} ${st.mtimeMs} ${createHash('sha256').update(await fs.readFile(p)).digest('hex')}`); }
    }
  };
  await walk(root);
  return out.join('\n');
}
const draft: SetupDraft = { kind: 'project', name: 'D', id: 'd', documents: [] };
// The test seam (`unsafeUnpinnedForTests`) is only for hosts that cannot pin (ubuntu CI); it is a constructor option, never reachable from the renderer.
async function env(opts: ConstructorParameters<typeof SetupCreationService>[0] = {}, files: Record<string, string> = { 'README.md': '# R\n' }) {
  const root = await mk(files);
  const svc = new SetupCreationService({ token: nextToken, pinRetryDelayMs: 5, ...(WIN ? {} : { unsafeUnpinnedForTests: true }), ...opts });
  const ctx = (over: Partial<SetupContext> = {}): SetupContext => ({ webContentsId: 1, rootId: 'r', realRoot: root, isCurrent: () => true, ...over });
  const request = async () => {
    const t = (await loadRoot({ rootId: 'r', realRoot: root, definitionsOnly: true })).setupTargets[0]!;
    return { rootId: 'r', targetId: 'root', expected: { status: t.status, kind: t.kind, dirPath: t.dirPath, definitionPath: t.definitionPath, fingerprint: t.fingerprint }, draft };
  };
  const preview = async () => { const r = await svc.prepare(ctx(), await request()); if (!r.ok) throw new Error(r.code); return r.preview; };
  const commit = async (p: { token: string; sha256: string }, over: Partial<SetupContext> = {}) => svc.commit(ctx(over), { rootId: 'r', token: p.token, sha256: p.sha256 });
  return { root, svc, ctx, request, preview, commit };
}

describe('only Windows may write (a host that cannot pin the folder is refused)', () => {
  it.each(['linux', 'darwin', 'freebsd'])('production setting on %s: prepare is refused with "unsupported-os" and nothing is written', async (os_) => {
    const e = await env({ platform: () => os_, unsafeUnpinnedForTests: false });
    const before = await tree(e.root);
    expect(await e.svc.prepare(e.ctx(), await e.request())).toMatchObject({ ok: false, code: 'unsupported-os' });
    expect(await tree(e.root)).toBe(before);
    expect(e.svc.liveCount).toBe(0);
  });

  it('an old token cannot be committed once the host is (or turns out to be) unsupported', async () => {
    let plat = 'win32';
    const e = await env({ platform: () => plat, unsafeUnpinnedForTests: false });
    const p = await e.preview();
    plat = 'linux';
    const before = await tree(e.root);
    expect(await e.commit(p)).toMatchObject({ ok: false, code: 'unsupported-os', created: false });
    expect(await tree(e.root)).toBe(before);
  });

  it('the parent-folder swap that wrote outside the root can no longer happen in production mode: the race hook never even runs, outside gets 0 files', async () => {
    const outside = await mk({});
    let ran = 0;
    const hooks: SetupHooks = { beforeCreate: () => { ran++; } };
    const e = await env({ platform: () => 'linux', unsafeUnpinnedForTests: false, hooks });
    expect(await e.svc.prepare(e.ctx(), await e.request())).toMatchObject({ ok: false, code: 'unsupported-os' });
    expect(ran).toBe(0);
    expect(await fs.readdir(outside)).toEqual([]);
    expect(await fs.readdir(e.root)).toEqual(['README.md']);
  });

  it('Windows is supported by default (the safe path is unchanged)', async () => {
    const e = await env({ platform: () => 'win32' });
    const p = await e.preview();
    expect((await e.commit(p)).ok).toBe(true);
  });
});

describe('the result never says "not created" when a file may exist', () => {
  it('an exception AFTER the file was created (afterWrite): created is true, the real path is returned, the file stays', async () => {
    const hooks: SetupHooks = { afterWrite: () => { throw new Error('boom after write'); } };
    const e = await env({ hooks });
    const res = await e.commit(await e.preview());
    expect(res).toMatchObject({ ok: false, created: true, path: path.join(e.root, 'ANDW.md') });
    expect(await fs.readFile(path.join(e.root, 'ANDW.md'), 'utf8')).toContain('type: project'); // kept, not deleted
    expect(JSON.stringify(res)).not.toMatch(/作られていません|未作成/);
  });

  it('closing the handle fails after a complete write: created is true', async () => {
    const hooks: SetupHooks = { write: async (h, bytes) => { await h.write(bytes, 0, bytes.length, 0); await h.sync(); const close = h.close.bind(h); h.close = async () => { await close(); throw Object.assign(new Error('close failed'), { code: 'EIO' }); }; } };
    const e = await env({ hooks });
    expect(await e.commit(await e.preview())).toMatchObject({ ok: false, created: true, path: path.join(e.root, 'ANDW.md') });
  });

  // The watcher is suspended only when the destination folder itself has to be pinned (an EMPTY folder), so these two cases use one.
  it('the watcher cannot be restarted after a successful, verified creation: the success is NOT lost (a separate warning)', async () => {
    const e = await env({}, {});
    const p = await e.preview();
    const res = await e.commit(p, { quiesce: async (fn) => { const v = await fn(); throw new Error('watcher restart failed'); return v; } });
    expect(res).toMatchObject({ ok: true, path: path.join(e.root, 'ANDW.md') });
    expect(res.ok && res.warnings?.length).toBeGreaterThan(0);
    expect(await fs.readFile(path.join(e.root, 'ANDW.md'), 'utf8')).toBeTruthy();
  });

  it('the watcher cannot be suspended at all: nothing is written and it is reported as not created', async () => {
    const e = await env({}, {});
    const before = await tree(e.root);
    const res = await e.commit(await e.preview(), { quiesce: async () => { throw new Error('cannot suspend'); } });
    expect(res).toMatchObject({ ok: false, created: false });
    expect(await tree(e.root)).toBe(before);
  });

  it('failures BEFORE the file is opened are "created: false"', async () => {
    const e1 = await env({ hooks: { beforeCreate: () => { throw new Error('before open'); } } });
    expect(await e1.commit(await e1.preview())).toMatchObject({ ok: false, created: false });
    expect(await fs.readdir(e1.root)).toEqual(['README.md']);
    const e2 = await env();
    const p = await e2.preview();
    await fs.writeFile(path.join(e2.root, 'ANDW.md'), 'THEIRS', 'utf8');
    expect(await e2.commit(p)).toMatchObject({ ok: false, created: false });
    expect(await fs.readFile(path.join(e2.root, 'ANDW.md'), 'utf8')).toBe('THEIRS');
    const e3 = await env();
    expect(await e3.commit({ token: 'x'.repeat(43), sha256: 'a'.repeat(64) })).toMatchObject({ ok: false, created: false });
  });

  it('opening fails with an unrecognised error: whether a file exists cannot be known -> created "unknown", never "false"', async () => {
    const hooks: SetupHooks = { open: async () => { throw Object.assign(new Error('weird'), { code: 'EIO' }); } };
    const e = await env({ hooks });
    const res = await e.commit(await e.preview());
    expect(res).toMatchObject({ ok: false, created: 'unknown' });
  });

  it('after any error the same token cannot be used again; a fresh preview sees the real file state', async () => {
    const hooks: SetupHooks = { afterWrite: () => { throw new Error('x'); } };
    const e = await env({ hooks });
    const p = await e.preview();
    await e.commit(p);
    expect(await e.commit(p)).toMatchObject({ ok: false, code: 'token-used' });
    expect(await e.svc.prepare(e.ctx(), await e.request())).toMatchObject({ ok: false, code: 'exists' });
  });

  it('every failure path leaves the existing files exactly as they were (nothing deleted or rewritten)', async () => {
    const e = await env({ hooks: { afterWrite: () => { throw new Error('x'); } } }, { 'README.md': '# R\n', 'docs/a.md': '# A\n' });
    const before = await tree(e.root);
    await e.commit(await e.preview());
    const after = (await tree(e.root)).split('\n');
    for (const line of before.split('\n')) expect(after).toContain(line);
    expect(after.filter((l) => !before.split('\n').includes(l)).length).toBe(1); // only the ANDW.md that was created, kept as is
  });
});
