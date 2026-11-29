/**
 * The folder pin must coexist with ordinary Windows software (editors, Explorer, agents, indexers, AV) that holds handles
 * on the destination folder, while still blocking a swap of the folder / its ancestors. Windows-only cases are gated with skipIf(!WIN)
 * (the ubuntu CI refuses to create at all; see ADR-047).
 * Written BEFORE the fix: the "coexists" cases failed with pin-failed (EBUSY) because the pin was an exclusive handle on the folder itself.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fs, watch } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadRoot } from '../../src/main/load-root';
import { SetupCreationService, type SetupContext, type SetupHooks } from '../../src/main/setup-create';
import type { SetupDraft } from '../../src/shared/setup-create';

const WIN = process.platform === 'win32';
const EXCLUSIVE = 0x10000000; // libuv UV_FS_O_EXLOCK (share mode 0), only to simulate another program
let tmp: string;
let counter = 5000;
const nextToken = () => `R3${(++counter).toString().padStart(41, 'T')}`.slice(0, 43);
beforeAll(async () => { tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'andw-setup03-'))); });
afterAll(async () => { await fs.rm(tmp, { recursive: true, force: true }); });

async function mk(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(path.join(tmp, 'r-'));
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), text, 'utf8');
  }
  return fs.realpath(root);
}
const names = async (d: string) => (await fs.readdir(d)).sort();
const draft: SetupDraft = { kind: 'project', name: 'D', id: 'd', documents: [] };
async function env(files: Record<string, string>, opts: ConstructorParameters<typeof SetupCreationService>[0] = {}) {
  const root = await mk(files);
  const svc = new SetupCreationService({ token: nextToken, pinRetryDelayMs: 5, ...(WIN ? {} : { unsafeUnpinnedForTests: true }), ...opts });
  const ctx = (over: Partial<SetupContext> = {}): SetupContext => ({ webContentsId: 1, rootId: 'r', realRoot: root, isCurrent: () => true, ...over });
  const preview = async () => {
    const t = (await loadRoot({ rootId: 'r', realRoot: root, definitionsOnly: true })).setupTargets[0]!;
    const r = await svc.prepare(ctx(), { rootId: 'r', targetId: 'root', expected: { status: t.status, kind: t.kind, dirPath: t.dirPath, definitionPath: t.definitionPath, fingerprint: t.fingerprint }, draft });
    if (!r.ok) throw new Error(r.code);
    return r.preview;
  };
  const commit = async (p: { token: string; sha256: string }, over: Partial<SetupContext> = {}) => svc.commit(ctx(over), { rootId: 'r', token: p.token, sha256: p.sha256 });
  return { root, svc, ctx, preview, commit };
}

describe.skipIf(!WIN)('the pin coexists with other programs that hold the folder open (Windows)', () => {
  it('an Explorer/editor-like shared handle on the folder, a recursive watcher on it and a reader on a document: the file is created (was pin-failed / EBUSY)', async () => {
    const e = await env({ 'README.md': '# R\n', 'docs/a.md': '# A\n' });
    const shared = await fs.open(e.root, 'r');
    const w = watch(e.root, { recursive: true, persistent: false }, () => undefined);
    const reader = await fs.open(path.join(e.root, 'README.md'), 'r');
    try {
      const res = await e.commit(await e.preview());
      expect(res).toMatchObject({ ok: true, path: path.join(e.root, 'ANDW.md') });
    } finally {
      await reader.close(); w.close(); await shared.close();
    }
    expect(await names(e.root)).toEqual(['ANDW.md', 'README.md', 'docs']);
  });

  it('with the pin held through a child, the folder, its parent, the root and the child cannot be renamed or deleted while the file is created', async () => {
    const attempts: Record<string, string> = {};
    let dir = '';
    let root = '';
    const hooks: SetupHooks = {
      afterPin: async () => {
        const tryIt = async (n: string, f: () => Promise<unknown>) => { try { await f(); attempts[n] = 'OK'; } catch (er) { attempts[n] = (er as { code?: string }).code ?? 'ERR'; } };
        await tryIt('rename-dest', () => fs.rename(dir, `${dir}-x`));
        await tryIt('rename-parent', () => fs.rename(path.dirname(dir), `${path.dirname(dir)}-x`));
        await tryIt('rename-root', () => fs.rename(root, `${root}-x`));
        await tryIt('delete-tree', () => fs.rm(dir, { recursive: true, force: true }));
      },
    };
    const e = await env({ 'ANDW.md': '---\nandw_version: 1\ntype: workspace\nname: W\nprojects:\n  - id: foo\n    path: apps/foo\n---\n', 'apps/foo/README.md': '# F\n' }, { hooks });
    root = e.root;
    dir = path.join(root, 'apps', 'foo');
    const t = (await loadRoot({ rootId: 'r', realRoot: root, definitionsOnly: true })).setupTargets.find((x) => x.targetId === 'project:foo')!;
    const prep = await e.svc.prepare(e.ctx(), { rootId: 'r', targetId: 'project:foo', expected: { status: t.status, kind: t.kind, dirPath: t.dirPath, definitionPath: t.definitionPath, fingerprint: t.fingerprint }, draft: { ...draft, id: 'foo' } });
    if (!prep.ok) throw new Error(prep.code);
    const res = await e.commit(prep.preview);
    expect(attempts['rename-dest']).toMatch(/EBUSY|EPERM|EACCES/);
    expect(attempts['rename-parent']).toMatch(/EBUSY|EPERM|EACCES/);
    expect(attempts['rename-root']).toMatch(/EBUSY|EPERM|EACCES/);
    expect(attempts['delete-tree']).not.toBe('OK');
    expect(res.ok).toBe(true);
    expect(await names(dir)).toEqual(['ANDW.md', 'README.md']);
  });

  it('every candidate inside the folder is held exclusively by another program: refused (pin-failed) with the real error code, nothing written; works after release', async () => {
    const e = await env({ 'README.md': '# R\n' });
    const held = await fs.open(path.join(e.root, 'README.md'), 0 | EXCLUSIVE);
    let res;
    try {
      res = await e.commit(await e.preview());
    } finally {
      await held.close();
    }
    expect(res).toMatchObject({ ok: false, code: 'pin-failed', created: false });
    expect(!res.ok && res.diagnostic).toMatch(/EBUSY/);
    expect(await names(e.root)).toEqual(['README.md']);
    expect((await e.commit(await e.preview())).ok).toBe(true);
  });

  it('an EMPTY folder cannot be pinned through a child: it is pinned itself (watcher suspended); a shared handle on it then refuses, never writes unpinned', async () => {
    let suspended = 0;
    const quiesce = async <T>(fn: () => Promise<T>): Promise<T> => { suspended++; return fn(); };
    const e = await env({});
    const shared = await fs.open(e.root, 'r');
    let res;
    try { res = await e.commit(await e.preview(), { quiesce }); } finally { await shared.close(); }
    expect(res).toMatchObject({ ok: false, code: 'pin-failed', created: false });
    expect(await names(e.root)).toEqual([]);
    const ok = await e.commit(await e.preview(), { quiesce });
    expect(ok.ok).toBe(true);
    expect(suspended).toBeGreaterThan(0);
  });

  it('a folder WITH entries never suspends the watcher (nothing to restart, no window where events are lost)', async () => {
    let suspended = 0;
    const e = await env({ 'README.md': '# R\n' });
    const res = await e.commit(await e.preview(), { quiesce: async (fn) => { suspended++; return fn(); } });
    expect(res.ok).toBe(true);
    expect(suspended).toBe(0);
  });

  it('two creations at once never overlap (serialized); the second is refused as "exists", the first file is intact', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const hooks: SetupHooks = { afterPin: async () => { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); await new Promise((r) => setTimeout(r, 60)); inFlight--; } };
    const e = await env({ 'README.md': '# R\n' }, { hooks });
    const p1 = await e.preview();
    // a second window's preview of the same folder
    const t = (await loadRoot({ rootId: 'r', realRoot: e.root, definitionsOnly: true })).setupTargets[0]!;
    const second = await e.svc.prepare(e.ctx({ webContentsId: 2 }), { rootId: 'r', targetId: 'root', expected: { status: t.status, kind: t.kind, dirPath: t.dirPath, definitionPath: t.definitionPath, fingerprint: t.fingerprint }, draft: { ...draft, name: 'Other' } });
    if (!second.ok) throw new Error(second.code);
    const [a, b] = await Promise.all([e.commit(p1), e.svc.commit(e.ctx({ webContentsId: 2 }), { rootId: 'r', token: second.preview.token, sha256: second.preview.sha256 })]);
    expect(maxInFlight).toBe(1);
    expect([a.ok, b.ok].filter(Boolean).length).toBe(1);
    const loser = a.ok ? b : a;
    expect(loser).toMatchObject({ ok: false });
    expect(['exists', 'stale']).toContain(!loser.ok && loser.code);
  });
});

describe('failure reasons are told apart (diagnostic carries the real error code; messages do not blame other apps without evidence)', () => {
  it.skipIf(!WIN)('a sharing violation is reported as such (EBUSY), not as a permission problem', async () => {
    const e = await env({ 'README.md': '# R\n' });
    const held = await fs.open(path.join(e.root, 'README.md'), 0 | EXCLUSIVE);
    let res;
    try { res = await e.commit(await e.preview()); } finally { await held.close(); }
    expect(res).toMatchObject({ ok: false, code: 'pin-failed' });
    expect(!res.ok && res.message).toContain('他のプログラムが使用中');
    expect(!res.ok && res.message).not.toContain('権限');
  });
});
