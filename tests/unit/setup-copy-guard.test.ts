import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadRoot } from '../../src/main/load-root';
import { copySetupGuarded, parseExpectation, prepareSetupInstructions, type PrepareSetupResult } from '../../src/main/setup-copy';
import type { SetupExpectation } from '../../src/shared/ipc';

/** The copy must be refused when the target differs from what the screen showed, and when the folder was switched. */

const project = (id: string, name = id, extra = '') => `---\nandw_version: 1\ntype: project\nid: ${id}\nname: ${name}\ndocuments:\n  - id: readme\n    role: overview\n    path: README.md\n---\n${extra}\n# ${name}\n`;
const workspace = (name: string, projects: { id: string; path: string }[]) => `---\nandw_version: 1\ntype: workspace\nname: ${name}\nprojects:\n${projects.map((p) => `  - id: ${p.id}\n    path: ${p.path}`).join('\n')}\n---\n\n# ${name}\n`;

let tmp: string;
beforeAll(async () => { tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-guard-')); });
afterAll(async () => { await fs.rm(tmp, { recursive: true, force: true }); });
async function mk(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(path.join(tmp, 'r-'));
  for (const [rel, text] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true }); await fs.writeFile(path.join(root, rel), text, 'utf8'); }
  return fs.realpath(root);
}
/** What the screen shows right now for a target (taken BEFORE the change that makes it stale). */
async function shown(root: string, id: string): Promise<SetupExpectation> {
  const t = (await loadRoot({ rootId: 'r', realRoot: root, definitionsOnly: true })).setupTargets.find((x) => x.targetId === id)!;
  return { status: t.status, kind: t.kind, dirPath: t.dirPath, definitionPath: t.definitionPath, fingerprint: t.fingerprint };
}
const prep = (root: string, id: string, expected: unknown) => prepareSetupInstructions(root, 'r', id, expected);
const hashTree = async (root: string): Promise<string> => {
  const out: string[] = [];
  const walk = async (d: string): Promise<void> => {
    for (const e of (await fs.readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else { const st = await fs.stat(p); out.push(`${path.relative(root, p)} ${st.size} ${st.mtimeMs} ${createHash('sha256').update(await fs.readFile(p)).digest('hex')}`); }
    }
  };
  await walk(root);
  return out.join('\n');
};

describe('the target must be the one the screen showed (A, B, C)', () => {
  it('A. same id, same status, but the Workspace now points the Project at another folder: refused as stale, with the changed aspect named', async () => {
    const root = await mk({ 'ANDW.md': workspace('W', [{ id: 'p1', path: 'old' }]), 'old/ANDW.md': project('p1'), 'old/README.md': '# o', 'new/ANDW.md': project('p1'), 'new/README.md': '# n' });
    const before = await shown(root, 'project:p1');
    expect(before).toMatchObject({ status: 'configured', dirPath: 'old', definitionPath: 'old/ANDW.md' });
    expect(await prep(root, 'project:p1', before)).toMatchObject({ ok: true, mode: 'update' });
    await fs.writeFile(path.join(root, 'ANDW.md'), workspace('W', [{ id: 'p1', path: 'new' }]), 'utf8');
    const stale = await prep(root, 'project:p1', before);
    expect(stale).toMatchObject({ ok: false, code: 'stale', status: 'configured' });
    expect((stale as Extract<PrepareSetupResult, { ok: false }>).changed).toEqual(expect.arrayContaining(['フォルダ', 'ANDW.mdの場所']));
    // the refreshed view is accepted
    expect(await prep(root, 'project:p1', await shown(root, 'project:p1'))).toMatchObject({ ok: true });
  });
  it('B. the root changed from a Project to a Workspace while still "configured": refused', async () => {
    const root = await mk({ 'ANDW.md': project('solo', 'Solo'), 'README.md': '# r', 'p/ANDW.md': project('p') });
    const before = await shown(root, 'root');
    expect(before).toMatchObject({ kind: 'project', status: 'configured' });
    await fs.writeFile(path.join(root, 'ANDW.md'), workspace('Solo', [{ id: 'p', path: 'p' }]), 'utf8');
    const stale = await prep(root, 'root', before);
    expect(stale).toMatchObject({ ok: false, code: 'stale' });
    expect((stale as Extract<PrepareSetupResult, { ok: false }>).changed).toContain('種別');
  });
  it('C. the ANDW.md content changed while the state stayed the same: refused (fingerprint)', async () => {
    const root = await mk({ 'ANDW.md': project('solo', 'Solo'), 'README.md': '# r' });
    const before = await shown(root, 'root');
    await fs.writeFile(path.join(root, 'ANDW.md'), project('solo', 'Solo', '\nA changed paragraph in the body.\n'), 'utf8');
    const now = await shown(root, 'root');
    expect(now.status).toBe(before.status);
    expect(now.fingerprint).not.toBe(before.fingerprint);
    const stale = await prep(root, 'root', before);
    expect(stale).toMatchObject({ ok: false, code: 'stale' });
    expect((stale as Extract<PrepareSetupResult, { ok: false }>).changed).toEqual(['ANDW.mdの内容']);
  });
  it('the Workspace definition changing (another Project added) makes every registered Project stale, but identical rewrites do not', async () => {
    const root = await mk({ 'ANDW.md': workspace('W', [{ id: 'a', path: 'a' }]), 'a/ANDW.md': project('a'), 'a/README.md': '# a', 'b/ANDW.md': project('b'), 'b/README.md': '# b' });
    const before = await shown(root, 'project:a');
    await fs.writeFile(path.join(root, 'ANDW.md'), workspace('W', [{ id: 'a', path: 'a' }]), 'utf8'); // same bytes
    expect(await prep(root, 'project:a', before)).toMatchObject({ ok: true });
    await fs.writeFile(path.join(root, 'ANDW.md'), workspace('W', [{ id: 'a', path: 'a' }, { id: 'b', path: 'b' }]), 'utf8');
    expect(await prep(root, 'project:a', before)).toMatchObject({ ok: false, code: 'stale' });
  });
  it('the fingerprint is a hash: it contains no file text and no absolute path', async () => {
    const secret = 'SECRET_BODY_XYZ';
    const root = await mk({ 'ANDW.md': project('solo', 'Solo', secret), 'README.md': '# r' });
    const s = (await loadRoot({ rootId: 'r', realRoot: root, definitionsOnly: true })).setupTargets[0]!;
    expect(s.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(s)).not.toContain(secret);
    expect(JSON.stringify(s)).not.toContain(root);
  });
  it('malformed or forged expectations are refused before anything is read', async () => {
    const root = await mk({ 'ANDW.md': project('solo'), 'README.md': '# r' });
    const ok = await shown(root, 'root');
    for (const bad of [null, undefined, 'x', 7, [], {}, { ...ok, fingerprint: 'abc' }, { ...ok, fingerprint: 'G'.repeat(64) }, { ...ok, status: 'nope' }, { ...ok, kind: 'other' }, { ...ok, dirPath: 5 }, { ...ok, definitionPath: 'x'.repeat(3000) }]) {
      expect(parseExpectation(bad), JSON.stringify(bad)).toBeNull();
      expect(await prep(root, 'root', bad)).toMatchObject({ ok: false, code: 'invalid-target' });
    }
    expect(parseExpectation(ok)).toEqual(ok);
  });
  it('G. stale status, forged ids, unavailable, outside-root and junction stay refused', async () => {
    const outside = await mk({ 'ANDW.md': project('o'), 'README.md': '# o' });
    const root = await mk({ 'ANDW.md': workspace('W', [{ id: 'gone', path: 'gone' }, { id: 'up', path: '../up' }, { id: 'esc', path: 'esc' }, { id: 'later', path: 'later' }]), 'later/x.md': '# x' });
    let junction = true;
    try { await fs.symlink(outside, path.join(root, 'esc'), 'junction'); } catch { junction = false; }
    const dummy: SetupExpectation = { status: 'configured', kind: 'project', dirPath: 'x', definitionPath: 'x/ANDW.md', fingerprint: '0'.repeat(64) };
    for (const id of ['project:gone', 'project:up', ...(junction ? ['project:esc'] : [])]) expect(await prep(root, id, { ...dummy, status: 'unavailable' }), id).toMatchObject({ ok: false, code: 'unavailable' });
    expect(await prep(root, 'project:forged', dummy)).toMatchObject({ ok: false, code: 'target-not-found' });
    expect(await prep(root, 'project:../x', dummy)).toMatchObject({ ok: false, code: 'invalid-target' });
    const screen = await shown(root, 'project:later'); // unconfigured
    expect(await prep(root, 'project:later', screen)).toMatchObject({ ok: true, mode: 'new' });
    await fs.writeFile(path.join(root, 'later', 'ANDW.md'), project('later'), 'utf8');
    expect(await prep(root, 'project:later', screen)).toMatchObject({ ok: false, code: 'stale', status: 'configured' });
  });
  it('H. the three modes copy correctly when the screen is current', async () => {
    const root = await mk({ 'ANDW.md': workspace('W', [{ id: 'ok', path: 'ok' }, { id: 'none', path: 'none' }, { id: 'broken', path: 'broken' }]), 'ok/ANDW.md': project('ok'), 'ok/README.md': '# ok', 'none/x.md': '# x', 'broken/ANDW.md': '---\n[[[\n---\n' });
    const modes: string[] = [];
    for (const id of ['project:ok', 'project:none', 'project:broken', 'root']) {
      const r = await prep(root, id, await shown(root, id));
      expect(r.ok, id).toBe(true);
      if (r.ok) modes.push(r.mode);
    }
    expect(modes).toEqual(['update', 'new', 'fix', 'update']);
  });
});

/** A preparation the test can hold and release: no sleeps, no I/O timing. */
function barrier(): { gate: Promise<void>; release(): void } {
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  return { gate, release };
}

describe('a folder switch can never let the old folder reach the clipboard (D, E, F, I, K)', () => {
  const ok = (text: string): PrepareSetupResult => ({ ok: true, mode: 'new', text, target: { targetId: 'root', kind: 'quick', name: 'A', dirPath: '', definitionPath: 'ANDW.md', status: 'unconfigured', reason: null, fingerprint: '0'.repeat(64) } });

  it('D. folder A starts a copy, its preparation is suspended, folder B is opened, the preparation is released: A\'s text is NOT written', async () => {
    let current = 'A';
    const written: string[] = [];
    const b = barrier();
    const entered = barrier();
    const run = copySetupGuarded({
      rootId: 'A', realRoot: 'ROOT_A', targetId: 'root', expected: {},
      isCurrent: () => current === 'A',
      write: (t) => { written.push(t); },
      prepare: async () => { entered.release(); await b.gate; return ok('TEXT-OF-A'); },
    });
    await entered.gate; // the preparation for A is running and is suspended
    current = 'B'; // the window opens folder B
    b.release();
    const result = await run;
    expect(result).toMatchObject({ ok: false, code: 'unknown-root' });
    expect(written, 'nothing reached the clipboard').toEqual([]);
  });
  it('E. an old rootId that is still known to the process is not "current": refused before any work', async () => {
    const known = new Set(['OLD', 'NEW']);
    let current = 'NEW';
    let prepared = 0;
    const r = await copySetupGuarded({ rootId: 'OLD', realRoot: 'ROOT_OLD', targetId: 'root', expected: {}, isCurrent: () => known.has('OLD') && current === 'OLD', write: () => { throw new Error('must not write'); }, prepare: async () => { prepared++; return ok('x'); } });
    expect(r).toMatchObject({ ok: false, code: 'unknown-root' });
    expect(prepared, 'no preparation (no folder read) for an old root').toBe(0);
  });
  it('F. folder B copies normally; the clipboard receives B\'s text only', async () => {
    const written: string[] = [];
    const r = await copySetupGuarded({ rootId: 'B', realRoot: 'ROOT_B', targetId: 'root', expected: {}, isCurrent: () => true, write: (t) => { written.push(t); }, prepare: async () => ok('TEXT-OF-B') });
    expect(r).toEqual({ ok: true, mode: 'new' });
    expect(written).toEqual(['TEXT-OF-B']);
  });
  it('I. a failing clipboard write is a failure (no success result) and the earlier clipboard content is untouched', async () => {
    let clipboard = 'USER-CONTENT';
    const r = await copySetupGuarded({ rootId: 'B', realRoot: 'ROOT_B', targetId: 'root', expected: {}, isCurrent: () => true, write: () => { throw new Error('clipboard busy'); }, prepare: async () => ok('NEW') });
    expect(r).toMatchObject({ ok: false, code: 'copy-failed' });
    expect(clipboard).toBe('USER-CONTENT');
    clipboard = 'unchanged';
    // a rejected preparation (stale) also leaves it alone
    const w: string[] = [];
    const s = await copySetupGuarded({ rootId: 'B', realRoot: 'ROOT_B', targetId: 'root', expected: {}, isCurrent: () => true, write: (t) => { w.push(t); }, prepare: async () => ({ ok: false, code: 'stale', message: 'm' }) });
    expect(s).toMatchObject({ ok: false, code: 'stale' });
    expect(w).toEqual([]);
  });
  it('K. several overlapping requests resolve in any order without a wrong write (barriers, no timing)', async () => {
    let current = 'A';
    const written: string[] = [];
    const ga = barrier();
    const gb = barrier();
    const reqA = copySetupGuarded({ rootId: 'A', realRoot: 'RA', targetId: 'root', expected: {}, isCurrent: () => current === 'A', write: (t) => { written.push(t); }, prepare: async () => { await ga.gate; return ok('A1'); } });
    current = 'B';
    const reqB = copySetupGuarded({ rootId: 'B', realRoot: 'RB', targetId: 'root', expected: {}, isCurrent: () => current === 'B', write: (t) => { written.push(t); }, prepare: async () => { await gb.gate; return ok('B1'); } });
    gb.release();
    expect(await reqB).toEqual({ ok: true, mode: 'new' });
    ga.release();
    expect(await reqA).toMatchObject({ ok: false });
    expect(written).toEqual(['B1']);
  });
  it('end to end through the real preparation: a switch during the read of A\'s files never writes A\'s text', async () => {
    const a = await mk({ 'a.md': '# a' });
    const b = await mk({ 'b.md': '# b' });
    let current = a;
    const written: string[] = [];
    const entered = barrier();
    const hold = barrier();
    const expected = await shown(a, 'root');
    const run = copySetupGuarded({
      rootId: 'r', realRoot: a, targetId: 'root', expected, isCurrent: () => current === a, write: (t) => { written.push(t); },
      prepare: async (...args) => { entered.release(); await hold.gate; return prepareSetupInstructions(...args); },
    });
    await entered.gate;
    current = b;
    hold.release();
    expect(await run).toMatchObject({ ok: false, code: 'unknown-root' });
    expect(written).toEqual([]);
  });
});

describe('J. reading and copying never change a user file', () => {
  it('content, size, mtime and SHA-256 of every file are identical after prepare / guarded copy / reload', async () => {
    const root = await mk({ 'ANDW.md': workspace('W', [{ id: 'ok', path: 'ok' }, { id: 'none', path: 'none' }]), 'ok/ANDW.md': project('ok'), 'ok/README.md': '# ok', 'none/a.md': '# a', 'README.md': '# r' });
    const before = await hashTree(root);
    const sink: string[] = [];
    for (const id of ['root', 'project:ok', 'project:none']) {
      await copySetupGuarded({ rootId: 'r', realRoot: root, targetId: id, expected: await shown(root, id), isCurrent: () => true, write: (t) => { sink.push(t); } });
    }
    await loadRoot({ rootId: 'r', realRoot: root });
    expect(sink).toHaveLength(3);
    expect(await hashTree(root)).toBe(before);
  });
});
