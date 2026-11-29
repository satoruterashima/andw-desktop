/**
 * The snapshot service (when to save, what is safe to save) and snapshot versions in the compare view — WITHOUT Git.
 * Time is injected (no real waiting); documents are real files in temporary folders.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { GitHistoryService } from '../../src/main/git-history';
import { VersionService } from '../../src/main/git-versions';
import { rootKeyOf } from '../../src/main/metadata-store';
import { SnapshotService } from '../../src/main/snapshot-service';
import { SnapshotStore, nodeStoreFs, type StoreFs } from '../../src/main/snapshot-store';
import { readMarkdownBytesInsideRoot } from '../../src/main/safe-fs';
import type { SnapshotCaptureResult } from '../../src/shared/snapshots';
import type { VersionRef, VersionsResult } from '../../src/shared/versions';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'andw-snapsvc-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let counter = 0;
const fresh = (name: string): string => {
  const dir = path.join(tmp, `${name}-${++counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const real = (p: string): string => realpathSync.native(p);

/** A workspace folder (the "user's folder") and a history folder (ANDW's data), with an injected clock and no real waiting. */
function setup(extra: ConstructorParameters<typeof SnapshotService>[1] = {}, storeOpts: ConstructorParameters<typeof SnapshotStore>[1] = {}) {
  const root = real(fresh('ws'));
  mkdirSync(path.join(root, 'docs'));
  writeFileSync(path.join(root, 'ANDW.md'), '---\nandw_version: 1\ntype: project\nid: p\nname: p\n---\n');
  const history = path.join(fresh('data'), 'history');
  mkdirSync(path.dirname(history), { recursive: true });
  let t = Date.UTC(2026, 0, 1);
  const store = new SnapshotStore(history, { now: () => new Date((t += 1000)), ...storeOpts });
  const slept: number[] = [];
  const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
  const service = new SnapshotService(store, {
    sleep: async (ms) => void slept.push(ms),
    schedule: (fn, ms) => {
      const entry = { fn, ms, cancelled: false };
      timers.push(entry);
      return () => { entry.cancelled = true; };
    },
    ...extra,
  });
  const doc = (name: string, content: string | Buffer) => writeFileSync(path.join(root, 'docs', name), content);
  const fire = async () => {
    for (const t2 of timers.splice(0)) if (!t2.cancelled) t2.fn();
    await service.idle();
  };
  return { root, history, store, service, doc, slept, timers, fire, key: rootKeyOf(root) };
}
const enable = (s: ReturnType<typeof setup>, initialPath?: string) => s.service.configure(s.root, { rootId: 'r', enabled: true, confirm: true, ...(initialPath ? { initialPath } : {}) });
const okc = (r: SnapshotCaptureResult) => {
  if (!r.ok) throw new Error(`capture failed: ${r.reason}`);
  return r;
};
function hashTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(dir)) return out;
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) out[path.relative(dir, p)] = 'link';
      else if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

describe('opt-in: off by default, explicit confirmation to turn on', () => {
  it('nothing is saved and nothing is created while it is off; a manual save says why it was refused', async () => {
    const s = setup();
    s.doc('a.md', '# a\n');
    expect(await s.service.status(s.root)).toMatchObject({ enabled: false, usage: { events: 0, bytes: 0 }, recovered: false });
    expect(await s.service.capture(s.root, 'docs/a.md', false)).toEqual({ ok: true, outcome: 'disabled' });
    expect(await s.service.capture(s.root, 'docs/a.md', true)).toMatchObject({ ok: false, reason: 'disabled' });
    expect(s.timers).toHaveLength(0);
    expect(existsSync(s.history)).toBe(false);
  });

  it('turning it on needs `confirm: true`; with the initial path the document on screen becomes the first version at once', async () => {
    const s = setup();
    s.doc('a.md', '# first\n');
    expect(await s.service.configure(s.root, { rootId: 'r', enabled: true })).toMatchObject({ ok: false, reason: 'confirm-required' });
    expect(await s.service.configure(s.root, { rootId: 'r', enabled: true, confirm: false })).toMatchObject({ ok: false, reason: 'confirm-required' });
    expect((await s.service.status(s.root)).enabled).toBe(false);
    const r = await enable(s, 'docs/a.md');
    expect(r.ok && r.status).toMatchObject({ enabled: true, usage: { docs: 1, events: 1 }, limits: { maxVersionsPerDoc: 20, maxBytes: 100 * 1024 * 1024 } });
    expect(r.ok && r.status.location).toBe(s.history);
    const listed = await s.service.list(s.root, 'docs/a.md');
    expect(listed.ok && listed.events).toHaveLength(1);
  });

  it('the setting survives a restart (a new store / service on the same folder)', async () => {
    const s = setup();
    await enable(s);
    const again = new SnapshotService(new SnapshotStore(s.history));
    expect((await again.status(s.root)).enabled).toBe(true);
    const other = real(fresh('ws-other'));
    expect((await again.status(other)).enabled).toBe(false); // each workspace on its own
  });

  it('turning it off keeps the history (and stops saving); turning it off with deletion needs the counts the user saw', async () => {
    const s = setup();
    s.doc('a.md', 'one');
    await enable(s, 'docs/a.md');
    s.doc('a.md', 'two');
    okc(await s.service.capture(s.root, 'docs/a.md', true));
    const status = await s.service.status(s.root);
    expect(status.usage.events).toBe(2);

    const off = await s.service.configure(s.root, { rootId: 'r', enabled: false });
    expect(off.ok && off.status).toMatchObject({ enabled: false, usage: { events: 2 } }); // kept
    s.doc('a.md', 'three');
    expect(await s.service.capture(s.root, 'docs/a.md', false)).toEqual({ ok: true, outcome: 'disabled' });
    expect((await s.service.list(s.root, 'docs/a.md')).ok && (await s.service.list(s.root, 'docs/a.md'))).toMatchObject({ enabled: false });

    expect(await s.service.configure(s.root, { rootId: 'r', enabled: false, deleteHistory: true })).toMatchObject({ ok: false, reason: 'status-changed' }); // no counts: refused
    expect(await s.service.configure(s.root, { rootId: 'r', enabled: false, deleteHistory: true, expected: { events: 5, bytes: 1 } })).toMatchObject({ ok: false, reason: 'status-changed' });
    expect((await s.service.status(s.root)).usage.events).toBe(2); // still there
    const gone = await s.service.configure(s.root, { rootId: 'r', enabled: false, deleteHistory: true, expected: { events: status.usage.events, bytes: status.usage.bytes } });
    expect(gone.ok && gone.deleted).toEqual({ events: 2, bytes: status.usage.bytes });
    expect((await s.service.status(s.root)).usage).toEqual({ docs: 0, events: 0, blobs: 0, bytes: 0 });
  });

  it('"delete all" shows and checks the counts and removes only this workspace\'s history', async () => {
    const a = setup();
    a.doc('a.md', 'x');
    await enable(a, 'docs/a.md');
    const u = (await a.service.status(a.root)).usage;
    expect(await a.service.clear(a.root, { events: u.events + 1, bytes: u.bytes })).toMatchObject({ ok: false, reason: 'status-changed' });
    const r = await a.service.clear(a.root, { events: u.events, bytes: u.bytes });
    expect(r.ok && r.deleted).toEqual({ events: 1, bytes: u.bytes });
    expect((await a.service.status(a.root)).enabled).toBe(true); // clearing is not turning off
  });
});

describe('automatic saving: debounce, stability, what is never saved', () => {
  it('a burst of change notices becomes ONE save after the quiet period', async () => {
    const s = setup();
    s.doc('a.md', 'v1');
    await enable(s);
    for (let i = 0; i < 5; i++) expect(await s.service.capture(s.root, 'docs/a.md', false)).toEqual({ ok: true, outcome: 'scheduled' });
    expect(s.timers.filter((t) => !t.cancelled)).toHaveLength(1); // the earlier timers were cancelled and replaced
    expect(s.timers.every((t) => t.ms === 800)).toBe(true);
    await s.fire();
    const l = await s.service.list(s.root, 'docs/a.md');
    expect(l.ok && l.events).toHaveLength(1);
  });

  it('the file must read the same twice, a moment apart; a file that keeps changing is not saved', async () => {
    let n = 0;
    const flaky: typeof readMarkdownBytesInsideRoot = async (root, rel, max) => {
      const r = await readMarkdownBytesInsideRoot(root, rel, max);
      return r.ok ? { ...r, bytes: Buffer.concat([r.bytes, Buffer.from(String(n++))]) } : r; // different every time it is read
    };
    const s = setup({ readBytes: flaky });
    s.doc('a.md', 'moving target');
    await enable(s);
    expect(await s.service.capture(s.root, 'docs/a.md', true)).toMatchObject({ ok: false, reason: 'unstable' });
    expect((await s.service.status(s.root)).usage.events).toBe(0);
    expect(s.slept.filter((ms) => ms === 300).length).toBe(3); // it looked three times, waiting the stability interval each time
  });

  it('a file that settles after a first unstable read is saved', async () => {
    let n = 0;
    const settling: typeof readMarkdownBytesInsideRoot = async (root, rel, max) => {
      const r = await readMarkdownBytesInsideRoot(root, rel, max);
      return r.ok && n++ === 0 ? { ...r, bytes: Buffer.concat([r.bytes, Buffer.from('?')]) } : r;
    };
    const s = setup({ readBytes: settling });
    s.doc('a.md', 'settles');
    await enable(s);
    expect(okc(await s.service.capture(s.root, 'docs/a.md', true)).outcome).toBe('created');
  });

  it('a legitimately EMPTY document is saved — but only after it stayed empty for the confirmation wait (a half-finished write also looks empty)', async () => {
    const s = setup();
    s.doc('a.md', 'real content');
    await enable(s);
    s.doc('empty.md', '');
    await s.service.capture(s.root, 'docs/empty.md', false);
    expect(await s.service.list(s.root, 'docs/empty.md')).toMatchObject({ ok: true, events: [] }); // nothing yet: the timer has not fired
    await s.fire();
    const l = await s.service.list(s.root, 'docs/empty.md');
    expect(l.ok && l.events).toHaveLength(1);
    expect(l.ok && l.events[0]!.size).toBe(0);
    expect(s.slept).toContain(2000); // the confirmation wait happened
  });

  it('an empty read that turns into content during the confirmation wait is NOT saved', async () => {
    const s = setup();
    s.doc('a.md', 'x');
    await enable(s);
    const bytesSeen: Buffer[] = [Buffer.alloc(0), Buffer.alloc(0), Buffer.from('content arrived')]; // a, b (stable empty), then the confirmation read
    let i = 0;
    const seam: typeof readMarkdownBytesInsideRoot = async (root, rel, max) => {
      const r = await readMarkdownBytesInsideRoot(root, rel, max);
      const b = bytesSeen[Math.min(i++, bytesSeen.length - 1)]!;
      return r.ok ? { ...r, bytes: b, size: b.length } : r;
    };
    const timers: Array<() => void> = [];
    const svc = new SnapshotService(s.store, { sleep: async () => undefined, schedule: (fn) => { timers.push(fn); return () => undefined; }, readBytes: seam });
    await svc.capture(s.root, 'docs/a.md', false);
    timers.forEach((f) => f());
    await svc.idle();
    expect((await svc.list(s.root, 'docs/a.md')).ok && (await svc.list(s.root, 'docs/a.md'))).toMatchObject({ events: [] });
  });

  it.each([
    ['binary (NUL)', Buffer.from([0x23, 0x00, 0x0a]), 'not-text'],
    ['Shift_JIS', Buffer.from([0x83, 0x65, 0x83, 0x58, 0x83, 0x67]), 'not-text'],
    ['over the size limit', Buffer.alloc(2 * 1024 * 1024 + 1, 0x61), 'too-large'],
  ])('%s is not saved', async (_n, bytes, reason) => {
    const s = setup();
    s.doc('a.md', '# fine\n');
    await enable(s);
    s.doc('bad.md', bytes);
    expect(await s.service.capture(s.root, 'docs/bad.md', true)).toMatchObject({ ok: false, reason });
    expect((await s.service.status(s.root)).usage.events).toBe(0);
  });

  it('files that must never be saved: secrets, excluded folders, paths outside the folder, non-Markdown, missing files, links', async () => {
    const s = setup();
    await enable(s);
    writeFileSync(path.join(s.root, '.env.md'), 'SECRET=1');
    mkdirSync(path.join(s.root, 'node_modules'));
    writeFileSync(path.join(s.root, 'node_modules', 'x.md'), '# x');
    writeFileSync(path.join(s.root, 'notes.txt'), 'text');
    const outside = fresh('outside');
    writeFileSync(path.join(outside, 'o.md'), '# outside');
    let linked = false;
    try {
      symlinkSync(outside, path.join(s.root, 'docs', 'link'), 'junction');
      linked = true;
    } catch {
      // links not permitted here
    }
    for (const p of ['.env.md', 'node_modules/x.md', 'notes.txt', '../outside/o.md', '/etc/passwd.md', 'docs/missing.md', '', 'docs\\a.md', 'docs/../../x.md']) {
      const r = await s.service.capture(s.root, p, true);
      expect(r.ok, p).toBe(false);
    }
    if (linked) expect(await s.service.capture(s.root, 'docs/link/o.md', true)).toMatchObject({ ok: false, reason: 'unreadable' });
    expect((await s.service.status(s.root)).usage.events).toBe(0);
    expect(await s.service.list(s.root, '.env.md')).toMatchObject({ ok: false, reason: 'invalid-path' });
  });

  it('a document that is deleted or turned into a link while waiting is not saved', async () => {
    const s = setup();
    s.doc('a.md', 'x');
    await enable(s);
    await s.service.capture(s.root, 'docs/a.md', false);
    rmSync(path.join(s.root, 'docs', 'a.md')); // deleted before the timer fires
    await s.fire();
    expect((await s.service.status(s.root)).usage.events).toBe(0);
  });

  it('switching it off while a save is pending drops the save', async () => {
    const s = setup();
    s.doc('a.md', 'x');
    await enable(s);
    await s.service.capture(s.root, 'docs/a.md', false);
    await s.service.configure(s.root, { rootId: 'r', enabled: false });
    await s.fire();
    expect((await s.service.status(s.root)).usage.events).toBe(0);
  });

  it('closing / switching the folder (cancelPending) drops pending saves', async () => {
    const s = setup();
    s.doc('a.md', 'x');
    await enable(s);
    await s.service.capture(s.root, 'docs/a.md', false);
    s.service.cancelPending();
    await s.fire();
    expect((await s.service.status(s.root)).usage.events).toBe(0);
  });

  it('manual "keep this version": pinned at once, promotes an identical automatic version, never duplicates the text', async () => {
    const s = setup();
    s.doc('a.md', 'keep');
    await enable(s, 'docs/a.md');
    const m = okc(await s.service.capture(s.root, 'docs/a.md', true));
    expect(m.outcome).toBe('promoted');
    expect(m.event).toMatchObject({ kind: 'manual', pinned: true });
    expect(readdirSync(path.join(s.history, s.key, 'blobs'))).toHaveLength(1);
    s.doc('a.md', 'keep 2');
    expect(okc(await s.service.capture(s.root, 'docs/a.md', true)).outcome).toBe('created');
  });
});

describe('the originals are never written', () => {
  it('every save, prune, disable and delete leaves the documents, ANDW.md and the whole workspace folder byte-identical', async () => {
    const s = setup({}, { limits: { maxBytes: 200, maxVersionBytes: 100 } });
    s.doc('a.md', '# a\n本文\n');
    s.doc('b.md', '# b\n');
    const before = hashTree(s.root);
    await enable(s, 'docs/a.md');
    for (let i = 0; i < 12; i++) okc(await s.service.capture(s.root, 'docs/a.md', i % 3 === 0));
    okc(await s.service.capture(s.root, 'docs/b.md', true));
    await s.service.configure(s.root, { rootId: 'r', enabled: false });
    const u = (await s.service.status(s.root)).usage;
    await s.service.clear(s.root, { events: u.events, bytes: u.bytes });
    expect(hashTree(s.root)).toEqual(before);
  });
});

describe('snapshot versions in the compare view — no Git involved', () => {
  const noGit = { findGit: async () => { throw new Error('git must not be looked up'); } };
  function withVersions() {
    const s = setup();
    const versions = new VersionService(new GitHistoryService(noGit), { snapshots: s.service });
    const snap = (id: string): VersionRef => ({ kind: 'snapshot', id });
    const ask = (from: VersionRef, to: VersionRef, extra: Record<string, unknown> = {}, p = 'docs/a.md'): Promise<VersionsResult> => versions.versions(s.root, { rootId: 'r', path: p, from, to, ...extra });
    return { s, versions, snap, ask };
  }
  const idsOf = async (s: ReturnType<typeof setup>, p = 'docs/a.md') => {
    const l = await s.service.list(s.root, p);
    if (!l.ok) throw new Error('list failed');
    return l.events.map((e) => e.id); // newest first
  };

  it('two snapshots, and a snapshot against the current file, are compared in a folder that has no Git and no base', async () => {
    const { s, snap, ask } = withVersions();
    s.doc('a.md', '# one\n');
    await enable(s, 'docs/a.md');
    s.doc('a.md', '# two\n');
    okc(await s.service.capture(s.root, 'docs/a.md', true));
    s.doc('a.md', '# current, unsaved\n');
    const [newer, older] = await idsOf(s);
    const pair = await ask(snap(older!), snap(newer!));
    expect(pair).toMatchObject({ ok: true, from: { text: '# one\n', path: 'docs/a.md' }, to: { text: '# two\n' } });
    const vsCurrent = await ask(snap(newer!), { kind: 'current' });
    expect(vsCurrent).toMatchObject({ ok: true, from: { text: '# two\n' }, to: { text: '# current, unsaved\n' } });
  });

  it('the base is a Git notion: not needed for local versions, required for Git ones, and validated when given', async () => {
    const { s, snap, ask } = withVersions();
    s.doc('a.md', 'x');
    await enable(s, 'docs/a.md');
    const [id] = await idsOf(s);
    expect((await ask(snap(id!), { kind: 'current' })).ok).toBe(true); // no base at all
    expect(await ask({ kind: 'git', sha: 'a'.repeat(40) }, { kind: 'current' })).toMatchObject({ ok: false, reason: 'invalid-request' }); // a Git version without a base
    expect(await ask(snap(id!), { kind: 'current' }, { base: 'main' })).toMatchObject({ ok: false, reason: 'invalid-request' }); // a bad base is refused even here
    expect((await ask(snap(id!), { kind: 'current' }, { base: 'a'.repeat(40) })).ok).toBe(true); // a well-formed one is simply ignored
  });

  it('another document\'s snapshot, another workspace\'s, malformed ids and unknown ids cannot be fetched', async () => {
    const { s, snap, ask } = withVersions();
    s.doc('a.md', 'doc a');
    s.doc('b.md', 'doc b');
    await enable(s, 'docs/a.md');
    okc(await s.service.capture(s.root, 'docs/b.md', true));
    const [aId] = await idsOf(s, 'docs/a.md');
    const [bId] = await idsOf(s, 'docs/b.md');
    expect(await ask(snap(aId!), { kind: 'current' }, {}, 'docs/b.md')).toMatchObject({ ok: false, reason: 'version-not-found', side: 'from' }); // a's id under b's path
    expect(await ask(snap(bId!), { kind: 'current' }, {}, 'docs/a.md')).toMatchObject({ ok: false, reason: 'version-not-found' });
    // the same path in ANOTHER workspace: its own (empty) history
    const other = real(fresh('ws2'));
    mkdirSync(path.join(other, 'docs'));
    writeFileSync(path.join(other, 'docs', 'a.md'), 'other workspace');
    const versions = new VersionService(new GitHistoryService(noGit), { snapshots: s.service });
    expect(await versions.versions(other, { rootId: 'r', path: 'docs/a.md', from: snap(aId!), to: { kind: 'current' } })).toMatchObject({ ok: false, reason: 'version-not-found' });
    for (const bad of ['', 'zz', '../../../x', 'A'.repeat(32), `${aId}/..`, 'a'.repeat(31), 'a'.repeat(33)]) {
      expect(await ask({ kind: 'snapshot', id: bad }, { kind: 'current' }), bad).toMatchObject({ ok: false, reason: 'invalid-request' });
    }
    expect(await ask(snap('0'.repeat(32)), { kind: 'current' })).toMatchObject({ ok: false, reason: 'version-not-found' });
  });

  it('a damaged stored text is reported as such; reading old versions still works after history was switched off', async () => {
    const { s, snap, ask } = withVersions();
    s.doc('a.md', 'will be damaged');
    await enable(s, 'docs/a.md');
    s.doc('a.md', 'healthy');
    okc(await s.service.capture(s.root, 'docs/a.md', true));
    const l = await s.service.list(s.root, 'docs/a.md');
    const events = l.ok ? l.events : [];
    const damaged = events.find((e) => e.size === Buffer.byteLength('will be damaged'))!;
    const healthy = events.find((e) => e.size === Buffer.byteLength('healthy'))!;
    writeFileSync(path.join(s.history, s.key, 'blobs', damaged.hash), 'WILL BE DAMAGED');
    expect(await ask(snap(damaged.id), snap(healthy.id))).toMatchObject({ ok: false, reason: 'snapshot-corrupt', side: 'from' });
    await s.service.configure(s.root, { rootId: 'r', enabled: false });
    expect((await ask(snap(healthy.id), { kind: 'current' })).ok).toBe(true); // off = no new versions, the old ones stay readable
  });

  it('a snapshot with a BOM, CRLF and Japanese text comes back exactly (BOM reported separately)', async () => {
    const { s, snap, ask } = withVersions();
    const body = '# 日本語\r\n本文 🎉\r\n';
    s.doc('a.md', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body)]));
    await enable(s, 'docs/a.md');
    const [id] = await idsOf(s);
    const r = await ask(snap(id!), { kind: 'current' });
    expect(r).toMatchObject({ ok: true, from: { text: body, bom: true, size: Buffer.byteLength(body) + 3 } });
  });

  it('without a snapshot service a snapshot version is refused as unsupported (it is never invented)', async () => {
    const s = setup();
    const versions = new VersionService(new GitHistoryService(noGit));
    s.doc('a.md', 'x');
    expect(await versions.versions(s.root, { rootId: 'r', path: 'docs/a.md', from: { kind: 'snapshot', id: 'a'.repeat(32) }, to: { kind: 'current' } })).toMatchObject({ ok: false, reason: 'unsupported-ref', side: 'from' });
  });

  it('the current file is still read as raw bytes (invalid UTF-8 is refused) when compared with a snapshot', async () => {
    const { s, snap, ask } = withVersions();
    s.doc('a.md', '# ok\n');
    await enable(s, 'docs/a.md');
    const [id] = await idsOf(s);
    s.doc('a.md', Buffer.from([0x23, 0x20, 0x83, 0x65, 0x0a]));
    expect(await ask(snap(id!), { kind: 'current' })).toMatchObject({ ok: false, reason: 'not-text', side: 'to' });
  });
});

// ---- Failures are told, not swallowed -----------------------------------------------------------------------------------------

/** A file system whose `rename` fails once the test arms it (the nth rename after arming), everything else is real. */
function flaky() {
  let armed = 0;
  let n = 0;
  let code = 'EBUSY';
  const wrap = <K extends keyof StoreFs>(op: K): StoreFs[K] =>
    ((...args: unknown[]) => {
      if (op === 'rename' && armed > 0 && ++n === armed) return Promise.reject(Object.assign(new Error('injected'), { code }));
      return (nodeStoreFs[op] as (...a: unknown[]) => Promise<unknown>)(...args);
    }) as StoreFs[K];
  const fs: StoreFs = { mkdir: wrap('mkdir'), lstat: wrap('lstat'), readdir: wrap('readdir'), readFile: wrap('readFile'), writeFileExclusive: wrap('writeFileExclusive'), rename: wrap('rename'), rm: wrap('rm'), rmdir: wrap('rmdir') };
  return { fs, arm: (nth: number, c = 'EBUSY') => { armed = nth; n = 0; code = c; }, disarm: () => { armed = 0; } };
}

describe('a failed clean-up after a stored version is reported, never shown as a plain success', () => {
  const small = { limits: { maxBytes: 60, maxVersionBytes: 60 } } as const;
  async function twoDocs() {
    const f = flaky();
    const s = setup({}, { ...small, fs: f.fs });
    s.doc('x.md', 'a'.repeat(30));
    s.doc('y.md', 'b'.repeat(30));
    await enable(s, 'docs/x.md');
    okc(await s.service.capture(s.root, 'docs/y.md', true)); // y: pinned (manual) so that only x's automatic version can go
    return { ...s, f };
  }

  it('manual save: the new version is stored AND `cleanupFailed` says the old versions could not be removed; nothing already stored is lost', async () => {
    const s = await twoDocs();
    s.doc('y.md', 'c'.repeat(30)); // needs x's automatic text to go: renames in the save: text, y's index, x's index <- fail this one
    s.f.arm(3);
    const r = okc(await s.service.capture(s.root, 'docs/y.md', true));
    expect(r.outcome).toBe('created');
    expect(r.cleanupFailed).toBe(true);
    s.f.disarm();
    const x = await s.service.list(s.root, 'docs/x.md');
    expect(x.ok && x.events.map((e) => e.status)).toEqual(['ok']); // x's version is still there and intact
    const y = await s.service.list(s.root, 'docs/y.md');
    expect(y.ok && y.events).toHaveLength(2);
    const st = await s.service.status(s.root);
    expect(st.notice).toMatchObject({ kind: 'cleanup-failed' });
    expect(st.notice?.message).toMatch(/整理|削除/);
  });

  it('automatic save: nothing is returned to a caller, so the status carries the failure; it is deduplicated and cleared by the next clean save', async () => {
    const s = await twoDocs();
    s.doc('y.md', 'c'.repeat(30));
    s.f.arm(3);
    await s.service.capture(s.root, 'docs/y.md', false);
    await s.fire();
    s.f.disarm();
    const first = (await s.service.status(s.root)).notice;
    expect(first).toMatchObject({ kind: 'cleanup-failed' });
    s.doc('y.md', 'd'.repeat(30));
    s.f.arm(3);
    await s.service.capture(s.root, 'docs/y.md', false);
    await s.fire();
    s.f.disarm();
    expect((await s.service.status(s.root)).notice).toEqual(first); // the same problem is one notice, not a pile
    s.doc('y.md', 'e'.repeat(30));
    await s.service.capture(s.root, 'docs/y.md', false);
    await s.fire();
    expect((await s.service.status(s.root)).notice).toBeUndefined(); // the next save that completes cleanly clears it
  });

  it('an automatic save that is REFUSED (disk full, not text) is visible in the status; the next good save clears it', async () => {
    const f = flaky();
    const s = setup({}, { ...small, fs: f.fs });
    s.doc('a.md', 'one');
    await enable(s, 'docs/a.md');
    s.doc('a.md', 'two');
    f.arm(1, 'ENOSPC'); // the text cannot be written
    await s.service.capture(s.root, 'docs/a.md', false);
    await s.fire();
    f.disarm();
    expect((await s.service.status(s.root)).notice).toMatchObject({ kind: 'save-failed', reason: 'write-failed', path: 'docs/a.md' });
    s.doc('a.md', 'three');
    await s.service.capture(s.root, 'docs/a.md', false);
    await s.fire();
    expect((await s.service.status(s.root)).notice).toBeUndefined();
    s.doc('a.md', Buffer.from([0x23, 0x20, 0x83, 0x65]));
    await s.service.capture(s.root, 'docs/a.md', false);
    await s.fire();
    expect((await s.service.status(s.root)).notice).toMatchObject({ kind: 'save-failed', reason: 'not-text' });
  });

  it('a failed delete of an unreferenced text is reported too, and the pinned version stays intact', async () => {
    const s = setup({}, { ...small });
    s.doc('x.md', 'a'.repeat(30));
    s.doc('y.md', 'b'.repeat(30));
    await enable(s, 'docs/x.md');
    okc(await s.service.capture(s.root, 'docs/y.md', true));
    s.doc('x.md', 'c'.repeat(30)); // x's OLD automatic text must go to make room
    const rmFail = { ...nodeStoreFs, rm: (p: string) => (p.includes('.tmp-') ? nodeStoreFs.rm(p) : Promise.reject(Object.assign(new Error('injected rm'), { code: 'EPERM' }))) } as StoreFs;
    const svc2 = new SnapshotService(new SnapshotStore(s.history, { ...small, fs: rmFail }), { sleep: async () => undefined, schedule: () => () => undefined });
    const r = okc(await svc2.capture(s.root, 'docs/x.md', true));
    expect(r.outcome).toBe('created');
    expect(r.cleanupFailed).toBe(true);
    const y = await svc2.list(s.root, 'docs/y.md');
    expect(y.ok && y.events[0]).toMatchObject({ kind: 'manual', status: 'ok' });
  });
});

describe('turning it on and saving the first version are two results', () => {
  const initialOf = (r: Awaited<ReturnType<typeof enable>>) => (r.ok ? r.initial : undefined);

  it.each([
    ['a document over 2 MiB', 'big.md', () => Buffer.alloc(2 * 1024 * 1024 + 1, 0x61), 'too-large'],
    ['invalid UTF-8', 'bin.md', () => Buffer.from([0x23, 0x20, 0x83, 0x65]), 'not-text'],
    ['a missing document', 'gone.md', null, 'unreadable'],
  ] as const)('%s: history is on, but the first version was NOT saved — and the answer says so', async (_n, name, make, reason) => {
    const s = setup();
    if (make) s.doc(name, make());
    const r = await enable(s, `docs/${name}`);
    expect(r.ok).toBe(true);
    expect(initialOf(r)).toMatchObject({ ok: false, reason });
    expect(r.ok && r.status.enabled).toBe(true);
    expect(r.ok && r.status.usage.events).toBe(0);
    expect((await s.service.status(s.root)).enabled).toBe(true); // it stays on: the user can save again later
  });

  it('a history that cannot hold the first version (capacity) is an initial failure; nothing is written', async () => {
    const s = setup({}, { limits: { maxBytes: 10, maxVersionBytes: 2 * 1024 * 1024 } });
    s.doc('a.md', 'this text is longer than ten bytes');
    const r = await enable(s, 'docs/a.md');
    expect(initialOf(r)).toMatchObject({ ok: false, reason: 'capacity' });
    expect(r.ok && r.status.usage).toMatchObject({ events: 0, bytes: 0 });
  });

  it('a write failure while saving the first version is reported (history stays on, nothing half-written)', async () => {
    const f = flaky();
    const s = setup({}, { fs: f.fs });
    s.doc('a.md', 'first');
    f.arm(2, 'EACCES'); // writeConfig renames once; the 2nd rename is the stored text
    const r = await enable(s, 'docs/a.md');
    f.disarm();
    expect(r.ok && r.status.enabled).toBe(true);
    expect(initialOf(r)).toMatchObject({ ok: false, reason: 'write-failed' });
    const blobs = path.join(s.history, s.key, 'blobs');
    expect(existsSync(blobs) ? readdirSync(blobs).filter((n) => n.includes('.tmp-')) : []).toEqual([]);
  });

  it('without an initial path enabling is a plain success; a legitimate EMPTY document is saved as the first version', async () => {
    const s = setup();
    const bare = await enable(s);
    expect(bare.ok && bare.initial).toBeUndefined();
    const s2 = setup();
    s2.doc('empty.md', '');
    const r = await enable(s2, 'docs/empty.md');
    expect(initialOf(r)).toMatchObject({ ok: true, outcome: 'created' });
    expect(r.ok && r.status.usage.events).toBe(1);
  });

  it('a successful first version is reported as such', async () => {
    const s = setup();
    s.doc('a.md', 'ok');
    expect(initialOf(await enable(s, 'docs/a.md'))).toMatchObject({ ok: true, outcome: 'created' });
  });
});

// ---- Deleting / disabling while a save is already in progress ----------------------------------------------------------------

describe('a delete or disable is not undone by a save that was already running', () => {
  /** `sleep` blocks until `release()`, so the moment a save is "in the middle of reading the document" is under the test's control. */
  function gated() {
    let waiting: Array<() => void> = [];
    let hold = false;
    const reached: Array<() => void> = [];
    return {
      sleep: (_ms: number) => {
        if (!hold) return Promise.resolve();
        return new Promise<void>((resolve) => {
          waiting.push(resolve);
          for (const r of reached.splice(0)) r();
        });
      },
      hold: () => { hold = true; },
      /** Resolves once a save is blocked inside its stability wait. */
      blocked: () => new Promise<void>((resolve) => (waiting.length > 0 ? resolve() : void reached.push(resolve))),
      release: () => { hold = false; const w = waiting; waiting = []; for (const r of w) r(); },
    };
  }
  const SHOWN = (st: { usage: { events: number; bytes: number } }) => ({ events: st.usage.events, bytes: st.usage.bytes });
  const historyFiles = (s: ReturnType<typeof setup>) => Object.keys(hashTree(path.join(s.history, s.key))).filter((k) => !k.endsWith('config.json'));

  it('automatic save in the middle of reading + "delete all": the history stays empty (nothing is recreated)', async () => {
    const g = gated();
    const s = setup({ sleep: g.sleep });
    s.doc('a.md', 'one');
    await enable(s, 'docs/a.md');
    s.doc('a.md', 'two');
    g.hold();
    await s.service.capture(s.root, 'docs/a.md', false);
    const firing = s.fire(); // the timer fires: the save starts reading and stops in its stability wait
    await g.blocked();
    const st = await s.service.status(s.root);
    const cleared = await s.service.clear(s.root, SHOWN(st));
    expect(cleared.ok).toBe(true);
    g.release();
    await firing;
    expect(historyFiles(s)).toEqual([]); // no index, no text: the pre-delete save did NOT come back
    expect((await s.service.status(s.root)).usage).toMatchObject({ events: 0, bytes: 0 });
  });

  it('manual save in the middle of reading + "delete all": it is refused and nothing is recreated', async () => {
    const g = gated();
    const s = setup({ sleep: g.sleep });
    s.doc('a.md', 'one');
    await enable(s, 'docs/a.md');
    s.doc('a.md', 'two');
    g.hold();
    const manual = s.service.capture(s.root, 'docs/a.md', true);
    await g.blocked();
    const st = await s.service.status(s.root);
    expect((await s.service.clear(s.root, SHOWN(st))).ok).toBe(true);
    g.release();
    const r = await manual;
    expect(r.ok).toBe(false);
    expect(historyFiles(s)).toEqual([]);
  });

  it('disabling with deletion (configure) is covered the same way, and the in-flight save of the OLD history is dropped', async () => {
    const g = gated();
    const s = setup({ sleep: g.sleep });
    s.doc('a.md', 'one');
    await enable(s, 'docs/a.md');
    s.doc('a.md', 'two');
    g.hold();
    await s.service.capture(s.root, 'docs/a.md', false);
    const firing = s.fire();
    await g.blocked();
    const st = await s.service.status(s.root);
    const off = await s.service.configure(s.root, { rootId: 'r', enabled: false, deleteHistory: true, expected: SHOWN(st) });
    expect(off.ok).toBe(true);
    g.release();
    await firing;
    expect(historyFiles(s)).toEqual([]);
    expect((await s.service.status(s.root)).enabled).toBe(false);
  });

  it('disabling WITHOUT deletion keeps the history and an in-flight save is not stored afterwards', async () => {
    const g = gated();
    const s = setup({ sleep: g.sleep });
    s.doc('a.md', 'one');
    await enable(s, 'docs/a.md');
    s.doc('a.md', 'two');
    g.hold();
    await s.service.capture(s.root, 'docs/a.md', false);
    const firing = s.fire();
    await g.blocked();
    await s.service.configure(s.root, { rootId: 'r', enabled: false });
    g.release();
    await firing;
    const listed = await s.service.list(s.root, 'docs/a.md');
    expect(listed.ok && listed.events).toHaveLength(1); // only the first version; 'two' was not added after switching off
  });

  it('a save that starts AFTER the delete is legitimate and is never suppressed; so is one after re-enabling', async () => {
    const g = gated();
    const s = setup({ sleep: g.sleep });
    s.doc('a.md', 'one');
    await enable(s, 'docs/a.md');
    const st = await s.service.status(s.root);
    expect((await s.service.clear(s.root, SHOWN(st))).ok).toBe(true);
    s.doc('a.md', 'three');
    okc(await s.service.capture(s.root, 'docs/a.md', true));
    const listed = await s.service.list(s.root, 'docs/a.md');
    expect(listed.ok && listed.events).toHaveLength(1);
    // automatic one after the delete as well
    s.doc('a.md', 'four');
    await s.service.capture(s.root, 'docs/a.md', false);
    await s.fire();
    const again = await s.service.list(s.root, 'docs/a.md');
    expect(again.ok && again.events).toHaveLength(2);
    // disable → enable again → saves work
    await s.service.configure(s.root, { rootId: 'r', enabled: false });
    await enable(s, 'docs/a.md');
    s.doc('a.md', 'five');
    okc(await s.service.capture(s.root, 'docs/a.md', true));
    const last = await s.service.list(s.root, 'docs/a.md');
    expect(last.ok && last.events.length).toBeGreaterThanOrEqual(3);
  });

  it('only the workspace that was cleared is affected: an in-flight save of ANOTHER workspace completes', async () => {
    const g = gated();
    const a = setup({ sleep: g.sleep });
    a.doc('a.md', 'one');
    await enable(a, 'docs/a.md');
    const root2 = real(fresh('ws2'));
    mkdirSync(path.join(root2, 'docs'));
    writeFileSync(path.join(root2, 'docs', 'b.md'), 'other');
    await a.service.configure(root2, { rootId: 'r2', enabled: true, confirm: true });
    g.hold();
    const other = a.service.capture(root2, 'docs/b.md', true);
    await g.blocked();
    const st = await a.service.status(a.root);
    expect((await a.service.clear(a.root, SHOWN(st))).ok).toBe(true); // clears workspace 1 only
    g.release();
    expect((await other).ok).toBe(true);
    const listed = await a.service.list(root2, 'docs/b.md');
    expect(listed.ok && listed.events).toHaveLength(1);
  });
});
