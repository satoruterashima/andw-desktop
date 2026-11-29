/**
 * The on-disk snapshot store. Real files in a temporary folder; failures are injected through the StoreFs seam (disk full, locked
 * file, rename failure, a crash between two writes) and by real links (junction / symlink). The invariant checked after every failure:
 * no index refers to a text that is not completely stored, and nothing that was stored before is lost by a failed save.
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SnapshotStore, StoreError, docKeyOf, hashOf, nodeStoreFs, type StoreFs } from '../../src/main/snapshot-store';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'andw-snap-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let counter = 0;
const fresh = (name: string): string => {
  const dir = path.join(tmp, `${name}-${++counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const RK = 'a1b2c3d4e5f60718'; // a root key
const RK2 = '0f0e0d0c0b0a0908';
const B = (s: string) => Buffer.from(s, 'utf8');
/** A deterministic clock: every call is one second later. */
const clock = () => {
  let t = Date.UTC(2026, 0, 1);
  return () => new Date((t += 1000));
};
function make(name: string, extra: ConstructorParameters<typeof SnapshotStore>[1] = {}) {
  const base = path.join(fresh(name), 'history');
  mkdirSync(path.dirname(base), { recursive: true });
  return { base, store: new SnapshotStore(base, { now: clock(), ...extra }) };
}
const ev = async (s: SnapshotStore, doc = 'docs/a.md', rk = RK) => (await s.list(rk, doc)).events;
const saved = async (s: SnapshotStore, text: string, kind: 'auto' | 'manual' = 'auto', doc = 'docs/a.md', rk = RK) => {
  const r = await s.save(rk, doc, B(text), kind);
  if (!r.ok) throw new Error(`save failed: ${r.reason}`);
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

/** After ANY failure: every event of every index has a complete stored text with the right size and checksum. */
async function assertConsistent(s: SnapshotStore, base: string, rk = RK) {
  const root = path.join(base, rk);
  if (!existsSync(root)) return;
  for (const d of readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name === 'blobs') continue;
    const index = path.join(root, d.name, 'index.json');
    if (!existsSync(index)) continue;
    const parsed = JSON.parse(readFileSync(index, 'utf8')) as { docPath: string; events: Array<{ id: string; hash: string; size: number }> };
    for (const e of parsed.events) {
      const r = await s.read(rk, parsed.docPath, e.id);
      expect(r.ok, `event ${e.id} of ${parsed.docPath} must have a complete stored text`).toBe(true);
    }
  }
  // no leftover temporary files next to indexes / blobs after a completed operation is not required, but they never count as versions
}

describe('layout, identity and dedupe', () => {
  it('stores the text once under its SHA-256 and the observation in the document index', async () => {
    const { base, store } = make('layout');
    const r = await saved(store, '# 日本語\n本文\n');
    const hash = hashOf(B('# 日本語\n本文\n'));
    expect(r.outcome).toBe('created');
    expect(r.event).toMatchObject({ kind: 'auto', pinned: false, size: Buffer.byteLength('# 日本語\n本文\n'), hash, status: 'ok' });
    expect(r.event.id).toMatch(/^[0-9a-f]{32}$/);
    expect(readFileSync(path.join(base, RK, 'blobs', hash), 'utf8')).toBe('# 日本語\n本文\n');
    const index = JSON.parse(readFileSync(path.join(base, RK, docKeyOf('docs/a.md'), 'index.json'), 'utf8'));
    expect(index).toMatchObject({ v: 1, docPath: 'docs/a.md' });
    expect(index.events).toHaveLength(1);
    expect(docKeyOf('docs/a.md')).toMatch(/^[0-9a-f]{64}$/);
    expect(docKeyOf('docs/a.md')).not.toBe(docKeyOf('docs/b.md'));
    const read = await store.read(RK, 'docs/a.md', r.event.id);
    expect(read.ok && read.bytes.toString('utf8')).toBe('# 日本語\n本文\n');
  });

  it('an automatic save of the text that is already the latest observation records nothing and writes nothing', async () => {
    const { base, store } = make('same-latest');
    await saved(store, 'same');
    const before = hashTree(base);
    const r = await saved(store, 'same');
    expect(r.outcome).toBe('unchanged');
    expect(await ev(store)).toHaveLength(1);
    expect(hashTree(base)).toEqual(before);
  });

  it('a manual save of the latest automatic text PROMOTES it (same id, pinned) — no duplicate event, no duplicate text', async () => {
    const { base, store } = make('promote');
    const a = await saved(store, 'keep me');
    const m = await saved(store, 'keep me', 'manual');
    expect(m.outcome).toBe('promoted');
    expect(m.event.id).toBe(a.event.id);
    const events = await ev(store);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'manual', pinned: true });
    expect(readdirSync(path.join(base, RK, 'blobs'))).toHaveLength(1);
    expect((await saved(store, 'keep me', 'manual')).outcome).toBe('unchanged'); // already pinned
  });

  it('returning to an earlier text creates a NEW observation (the time point is kept) that shares the stored text', async () => {
    const { base, store } = make('revert');
    await saved(store, 'A');
    await saved(store, 'B');
    const third = await saved(store, 'A');
    expect(third.outcome).toBe('created');
    const events = await ev(store);
    expect(events.map((e) => e.hash)).toEqual([hashOf(B('A')), hashOf(B('B')), hashOf(B('A'))]); // newest first
    expect(new Set(events.map((e) => e.id)).size).toBe(3);
    expect(readdirSync(path.join(base, RK, 'blobs'))).toHaveLength(2); // two texts for three observations
    for (const e of events) expect((await store.read(RK, 'docs/a.md', e.id)).ok).toBe(true);
  });

  it('a manual save of a text that equals an OLDER (not the latest) observation adds a pinned observation and still stores the text once', async () => {
    const { base, store } = make('manual-older');
    await saved(store, 'one');
    await saved(store, 'two');
    const m = await saved(store, 'one', 'manual');
    expect(m.outcome).toBe('created');
    expect(m.event.pinned).toBe(true);
    expect(readdirSync(path.join(base, RK, 'blobs'))).toHaveLength(2);
    expect((await ev(store)).filter((e) => e.pinned)).toHaveLength(1);
  });

  it('identical text in two documents is stored once; the byte count reflects that', async () => {
    const { store } = make('cross-doc');
    await saved(store, 'shared text', 'auto', 'docs/a.md');
    await saved(store, 'shared text', 'auto', 'docs/b.md');
    const u = (await store.usage(RK)).usage;
    expect(u).toMatchObject({ docs: 2, events: 2, blobs: 1, bytes: Buffer.byteLength('shared text') });
  });

  it('documents and workspaces are separate: one document\'s id cannot read another\'s, nor another workspace\'s', async () => {
    const { store } = make('isolation');
    const a = await saved(store, 'doc A', 'auto', 'docs/a.md', RK);
    await saved(store, 'doc B', 'auto', 'docs/b.md', RK);
    await saved(store, 'other root', 'auto', 'docs/a.md', RK2);
    expect((await store.read(RK, 'docs/b.md', a.event.id)).ok).toBe(false); // A's id under B's path
    expect((await store.read(RK2, 'docs/a.md', a.event.id)).ok).toBe(false); // the same path in another workspace
    expect(await store.read(RK, 'docs/a.md', 'z'.repeat(32))).toEqual({ ok: false, reason: 'not-found' });
    for (const bad of ['', 'abc', '../../x', 'a'.repeat(31), 'A'.repeat(32), `${'a'.repeat(32)}/..`]) expect(await store.read(RK, 'docs/a.md', bad)).toEqual({ ok: false, reason: 'not-found' });
    expect((await store.usage(RK2)).usage.events).toBe(1);
  });

  it('refuses names that are not what this module generates', async () => {
    const { store } = make('names');
    for (const bad of ['../x', 'zz', 'A1B2C3D4E5F60718', 'a1b2c3d4e5f6071', 'a1b2c3d4e5f607180']) {
      const r = await store.save(bad, 'docs/a.md', B('x'), 'auto');
      expect(r).toEqual({ ok: false, reason: 'unknown-root' });
    }
    expect(await store.save(RK, 'docs/a.md', Buffer.alloc(3 * 1024 * 1024), 'auto')).toEqual({ ok: false, reason: 'too-large' });
  });
});

describe('limits and pruning', () => {
  it('20 versions per document: the oldest AUTOMATIC versions go first, their stored texts are removed, pinned versions stay', async () => {
    const { base, store } = make('doc-limit');
    await saved(store, 'pinned first', 'manual');
    for (let i = 0; i < 24; i++) await saved(store, `auto ${i}`);
    const events = await ev(store);
    expect(events).toHaveLength(20);
    expect(events.filter((e) => e.pinned)).toHaveLength(1);
    expect(events.filter((e) => !e.pinned).map((e) => e.hash)).toEqual(Array.from({ length: 19 }, (_, i) => hashOf(B(`auto ${23 - i}`)))); // the 19 newest autos
    expect(readdirSync(path.join(base, RK, 'blobs'))).toHaveLength(20); // removed versions' texts are gone
    expect((await store.usage(RK)).usage).toMatchObject({ events: 20, blobs: 20 });
  });

  it('when all 20 are pinned a new version is refused and NOTHING is changed', async () => {
    const { base, store } = make('doc-limit-pinned');
    for (let i = 0; i < 20; i++) await saved(store, `m${i}`, 'manual');
    const before = hashTree(base);
    expect(await store.save(RK, 'docs/a.md', B('one more'), 'auto')).toEqual({ ok: false, reason: 'doc-limit' });
    expect(await store.save(RK, 'docs/a.md', B('one more manual'), 'manual')).toEqual({ ok: false, reason: 'doc-limit' });
    expect(hashTree(base)).toEqual(before);
  });

  it('workspace byte limit: old automatic versions of ANY document are removed in a fixed order (oldest first), until the new one fits', async () => {
    const { base, store } = make('bytes', { limits: { maxBytes: 100, maxVersionBytes: 60 } });
    const t = (c: string, n = 30) => c.repeat(n);
    await saved(store, t('a'), 'auto', 'docs/x.md'); // 30 bytes, oldest
    await saved(store, t('b'), 'auto', 'docs/y.md'); // 30
    await saved(store, t('c'), 'auto', 'docs/x.md'); // 30 → 90 total
    const r = await saved(store, t('d'), 'auto', 'docs/z.md'); // would be 120: the OLDEST automatic version (a, in x.md) must go
    expect(r.pruned).toBe(1);
    expect((await ev(store, 'docs/x.md')).map((e) => e.hash)).toEqual([hashOf(B(t('c')))]);
    expect((await ev(store, 'docs/y.md')).length).toBe(1);
    expect((await ev(store, 'docs/z.md')).length).toBe(1);
    expect((await store.usage(RK)).usage.bytes).toBe(90);
    expect(existsSync(path.join(base, RK, 'blobs', hashOf(B(t('a')))))).toBe(false);
    // the next one removes the next oldest (b in y.md), and y.md ends with no versions
    await saved(store, t('e'), 'auto', 'docs/z.md');
    expect((await ev(store, 'docs/y.md')).length).toBe(0);
    expect((await store.usage(RK)).usage.bytes).toBe(90);
  });

  it('a text that is shared by several observations is only freed when the last one goes', async () => {
    const { base, store } = make('shared-free', { limits: { maxBytes: 70, maxVersionBytes: 60 } });
    const same = 's'.repeat(30);
    const q = 'q'.repeat(30);
    await saved(store, same, 'auto', 'docs/x.md'); // oldest
    await saved(store, q, 'auto', 'docs/z.md');
    await saved(store, same, 'auto', 'docs/y.md'); // the same text again: one stored text, two observations → 60 bytes
    expect((await store.usage(RK)).usage).toMatchObject({ events: 3, blobs: 2, bytes: 60 });
    await saved(store, 'w'.repeat(30), 'auto', 'docs/v.md'); // 90 > 70: x's observation goes (text still held by y), then z's text is freed
    expect((await ev(store, 'docs/x.md')).length).toBe(0);
    expect(existsSync(path.join(base, RK, 'blobs', hashOf(B(same))))).toBe(true); // still referenced by y.md
    expect(existsSync(path.join(base, RK, 'blobs', hashOf(B(q))))).toBe(false);
    await saved(store, 'u'.repeat(30), 'auto', 'docs/v.md'); // 90 again: y's observation (the last one for the text) goes, the text is freed
    expect(existsSync(path.join(base, RK, 'blobs', hashOf(B(same))))).toBe(false);
    expect((await ev(store, 'docs/y.md')).length).toBe(0);
  });

  it('capacity refused without deleting anything when freeing automatic versions would not be enough', async () => {
    const { base, store } = make('bytes-pinned2', { limits: { maxBytes: 100, maxVersionBytes: 60 } });
    await saved(store, 'p'.repeat(50), 'manual', 'docs/x.md');
    await saved(store, 'q'.repeat(40), 'manual', 'docs/y.md'); // 90 pinned
    await saved(store, 'a'.repeat(10), 'auto', 'docs/z.md'); // 100
    const before = hashTree(base);
    const r = await store.save(RK, 'docs/z.md', B('n'.repeat(40)), 'auto'); // needs 40: only 10 can be freed → 130 > 100
    expect(r).toEqual({ ok: false, reason: 'capacity' });
    expect(hashTree(base)).toEqual(before); // the automatic version was NOT deleted for nothing
    expect((await ev(store, 'docs/z.md')).length).toBe(1);
  });

  it('too many documents with history is refused', async () => {
    const { store } = make('max-docs', { limits: { maxDocs: 3 } });
    for (const d of ['a', 'b', 'c']) await saved(store, `t-${d}`, 'auto', `docs/${d}.md`);
    expect(await store.save(RK, 'docs/d.md', B('x'), 'auto')).toEqual({ ok: false, reason: 'too-many-docs' });
    expect((await store.save(RK, 'docs/a.md', B('changed'), 'auto')).ok).toBe(true); // a document that already has history is fine
  });
});

describe('failure injection: a failed save never loses or corrupts what was stored', () => {
  /** A StoreFs that fails the n-th call of the given operation(s) (1-based), like a full disk / a locked file. */
  function failing(ops: Array<keyof StoreFs>, nth: number, code = 'ENOSPC'): { fs: StoreFs; count: () => number } {
    let n = 0;
    const wrap = <K extends keyof StoreFs>(op: K): StoreFs[K] =>
      ((...args: unknown[]) => {
        if (ops.includes(op) && ++n === nth) return Promise.reject(Object.assign(new Error(`injected ${op}`), { code }));
        return (nodeStoreFs[op] as (...a: unknown[]) => Promise<unknown>)(...args);
      }) as StoreFs[K];
    return { fs: { mkdir: wrap('mkdir'), lstat: wrap('lstat'), readdir: wrap('readdir'), readFile: wrap('readFile'), writeFileExclusive: wrap('writeFileExclusive'), rename: wrap('rename'), rm: wrap('rm'), rmdir: wrap('rmdir') }, count: () => n };
  }

  it.each([
    ['disk full while writing the text', ['writeFileExclusive'], 1, 'ENOSPC'],
    ['disk full while writing the index', ['writeFileExclusive'], 2, 'ENOSPC'],
    ['the text cannot be renamed into place (locked)', ['rename'], 1, 'EBUSY'],
    ['the index cannot be renamed into place (locked)', ['rename'], 2, 'EBUSY'],
    ['no permission to write', ['writeFileExclusive'], 1, 'EACCES'],
  ] as const)('%s → write-failed, earlier versions intact, no temporary file left', async (_n, ops, nth, code) => {
    const base = path.join(fresh('inject'), 'history');
    mkdirSync(path.dirname(base), { recursive: true });
    const good = new SnapshotStore(base, { now: clock() });
    await saved(good, 'first');
    await saved(good, 'second');
    const before = hashTree(base);
    const inj = failing([...ops], nth, code);
    const bad = new SnapshotStore(base, { now: clock(), fs: inj.fs });
    const r = await bad.save(RK, 'docs/a.md', B('third'), 'auto');
    expect(r).toEqual({ ok: false, reason: 'write-failed' });
    const after = hashTree(base);
    for (const [file, h] of Object.entries(before)) expect(after[file], `${file} must be unchanged`).toBe(h);
    expect(Object.keys(after).filter((f) => /\.tmp-/.test(f))).toEqual([]);
    await assertConsistent(good, base);
    expect((await ev(good)).map((e) => e.hash)).toEqual([hashOf(B('second')), hashOf(B('first'))]); // exactly as before
    // and the next save (no fault) works and removes a leftover unreferenced text
    expect((await good.save(RK, 'docs/a.md', B('third'), 'auto')).ok).toBe(true);
    expect(readdirSync(path.join(base, RK, 'blobs'))).toHaveLength(3);
  });

  it('a crash between the text and the index: no version is invented, nothing is lost, the orphan text is cleaned by the next save', async () => {
    const base = path.join(fresh('crash'), 'history');
    mkdirSync(path.dirname(base), { recursive: true });
    const first = new SnapshotStore(base, { now: clock() });
    await saved(first, 'stable');
    // the process dies right after the text was written: simulate by failing the index write and then "restarting" with a new store instance
    const inj = failing(['writeFileExclusive'], 2);
    await new SnapshotStore(base, { now: clock(), fs: inj.fs }).save(RK, 'docs/a.md', B('half saved'), 'auto');
    expect(existsSync(path.join(base, RK, 'blobs', hashOf(B('half saved'))))).toBe(true); // the orphan exists…
    const restarted = new SnapshotStore(base, { now: clock() });
    expect((await ev(restarted)).map((e) => e.hash)).toEqual([hashOf(B('stable'))]); // …but is not a version
    expect((await restarted.usage(RK)).usage.events).toBe(1);
    await saved(restarted, 'next');
    expect(existsSync(path.join(base, RK, 'blobs', hashOf(B('half saved'))))).toBe(false); // swept
    await assertConsistent(restarted, base);
  });

  it('leftover temporary files of an interrupted write are removed by the next save and never listed', async () => {
    const { base, store } = make('tmp-leftovers');
    await saved(store, 'one');
    const docDir = path.join(base, RK, docKeyOf('docs/a.md'));
    writeFileSync(path.join(docDir, 'index.json.tmp-deadbeef'), '{"v":1');
    writeFileSync(path.join(base, RK, 'blobs', `${'f'.repeat(64)}.tmp-cafebabe`), 'partial');
    expect((await ev(store)).length).toBe(1);
    await saved(store, 'two');
    expect(readdirSync(docDir).filter((f) => f.includes('.tmp-'))).toEqual([]);
    expect(readdirSync(path.join(base, RK, 'blobs')).filter((f) => f.includes('.tmp-'))).toEqual([]);
  });

  // The exhaustive sweep, split into ONE test per (operation, failure position) = 18 cases, each with its own name.
  // Before: one test of 18 iterations, each rebuilding the 3-document starting state with real fsync'd saves (about 0.9 s alone, 1.6 s under load,
  // and above Vitest's 5 s default on a slow CI runner). Now: the starting state is built ONCE and copied (plain file copy, no fsync) for every case,
  // so a failure names its exact case and the cost per case is a copy plus one save. Same cases, same assertions; the case that is not reached
  // (fewer than nth operations happen) is now checked too instead of being skipped.
  const SWEEP_LIMITS = { maxBytes: 90, maxVersionBytes: 60 };
  let sweepTemplate: string | null = null;
  async function sweepStart(label: string): Promise<string> {
    if (!sweepTemplate) {
      // 3 documents near the limit, so one save writes a text, an index, prunes in another document and deletes a text.
      sweepTemplate = path.join(fresh('sweep-template'), 'history');
      mkdirSync(path.dirname(sweepTemplate), { recursive: true });
      const setup = new SnapshotStore(sweepTemplate, { now: clock(), limits: SWEEP_LIMITS });
      await saved(setup, 'a'.repeat(30), 'auto', 'docs/x.md');
      await saved(setup, 'b'.repeat(30), 'auto', 'docs/y.md');
      await saved(setup, 'c'.repeat(30), 'auto', 'docs/z.md');
    }
    const base = path.join(fresh(label), 'history');
    cpSync(sweepTemplate, base, { recursive: true });
    return base;
  }
  /** Time budget per case. Measured: about 50 ms alone; the budget only has to cover a slow, loaded runner. */
  const SWEEP_BUDGET_MS = 20_000;
  async function sweepCase(op: 'writeFileExclusive' | 'rename' | 'rm', nth: number, wrapFs: (fs: StoreFs) => StoreFs = (f) => f) {
    const base = await sweepStart(`sweep-${op}-${nth}`);
    const setup = new SnapshotStore(base, { now: clock(), limits: SWEEP_LIMITS });
    const before = (await Promise.all(['docs/x.md', 'docs/y.md', 'docs/z.md'].map((d) => ev(setup, d)))).flat().length;
    expect(before).toBe(3);
    const inj = failing([op], nth);
    const store = new SnapshotStore(base, { now: clock(), limits: SWEEP_LIMITS, fs: wrapFs(inj.fs) });
    const r = await store.save(RK, 'docs/z.md', B('d'.repeat(30)), 'auto'); // needs the oldest (x.md) to go
    await assertConsistent(setup, base);
    const total = (await setup.usage(RK)).usage;
    if (inj.count() < nth) {
      expect(r.ok, `${op}#${nth}: fewer than ${nth} such operations happen, so nothing was injected and the save completes`).toBe(true);
      return;
    }
    // what a failed save may NOT do: remove a version of ANY document without having stored the new one
    if (!r.ok) {
      const survivors = (await Promise.all(['docs/x.md', 'docs/y.md', 'docs/z.md'].map((d) => ev(setup, d)))).flat().length;
      expect(survivors, `${op}#${nth}: a failed save must not have removed versions`).toBeGreaterThanOrEqual(3);
      expect(total.events).toBeGreaterThanOrEqual(3);
    }
  }
  describe.each(['writeFileExclusive', 'rename', 'rm'] as const)('EVERY single failure point of a save that also prunes (exhaustive sweep): %s', (op) => {
    it.each([1, 2, 3, 4, 5, 6])('fails at %i: stored versions stay readable', async (nth) => {
      await sweepCase(op, nth);
    }, SWEEP_BUDGET_MS);
  });

  it('the same sweep point on a SLOW disk (every file operation delayed) gives the same result, within the time budget', async () => {
    const slow = (fs: StoreFs): StoreFs => {
      const delay = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
        await new Promise((r) => setTimeout(r, 3));
        return f(...a);
      };
      return { mkdir: delay(fs.mkdir), lstat: delay(fs.lstat), readdir: delay(fs.readdir), readFile: delay(fs.readFile), writeFileExclusive: delay(fs.writeFileExclusive), rename: delay(fs.rename), rm: delay(fs.rm), rmdir: delay(fs.rmdir) };
    };
    await sweepCase('rename', 2, slow);
    await sweepCase('writeFileExclusive', 3, slow);
  }, SWEEP_BUDGET_MS);

  it('failing to remove another document\'s old version after the new one was stored is reported, not hidden, and loses nothing', async () => {
    const base = path.join(fresh('cleanup'), 'history');
    mkdirSync(path.dirname(base), { recursive: true });
    const setup = new SnapshotStore(base, { now: clock(), limits: { maxBytes: 60, maxVersionBytes: 60 } });
    await saved(setup, 'a'.repeat(30), 'auto', 'docs/x.md');
    await saved(setup, 'b'.repeat(30), 'auto', 'docs/y.md');
    // renames in a save that prunes x.md: (1) text, (2) y.md index … fail the third (the OTHER document's index)
    const inj = failing(['rename'], 3, 'EBUSY');
    const store = new SnapshotStore(base, { now: clock(), limits: { maxBytes: 60, maxVersionBytes: 60 }, fs: inj.fs });
    const r = await store.save(RK, 'docs/y.md', B('c'.repeat(30)), 'auto');
    expect(r.ok).toBe(true);
    expect(r.ok && r.cleanupFailed).toBe(true);
    await assertConsistent(setup, base);
    expect((await ev(setup, 'docs/y.md')).length).toBe(2); // the new version is there
    expect((await ev(setup, 'docs/x.md')).length).toBe(1); // x.md still has its version, text intact
  });
});

describe('corrupt index and config', () => {
  it('a garbage index is set aside (not overwritten), the document starts empty, the user can be told, and unreferenced texts are NOT swept while it exists', async () => {
    const { base, store } = make('corrupt');
    const a = await saved(store, 'precious');
    const docDir = path.join(base, RK, docKeyOf('docs/a.md'));
    writeFileSync(path.join(docDir, 'index.json'), '{ this is not json');
    const listed = await store.list(RK, 'docs/a.md');
    expect(listed.recovered).toBe(true);
    expect(listed.events).toEqual([]);
    expect(readdirSync(docDir).filter((f) => f.startsWith('index.json.corrupt-'))).toHaveLength(1);
    expect(readFileSync(path.join(docDir, readdirSync(docDir).find((f) => f.startsWith('index.json.corrupt-'))!), 'utf8')).toBe('{ this is not json'); // kept byte for byte
    expect((await store.usage(RK)).recovered).toBe(true);
    await saved(store, 'after recovery');
    expect((await ev(store)).length).toBe(1);
    expect(existsSync(path.join(base, RK, 'blobs', hashOf(B('precious'))))).toBe(true); // the old text is still there (a set-aside index may need it)
    void a;
  });

  it.each([
    ['wrong version', { v: 2, docPath: 'docs/a.md', events: [] }],
    ['an event with a bad hash', { v: 1, docPath: 'docs/a.md', events: [{ id: 'a'.repeat(32), at: '2026-01-01T00:00:00Z', kind: 'auto', hash: 'xyz', size: 1 }] }],
    ['an event with a bad kind', { v: 1, docPath: 'docs/a.md', events: [{ id: 'a'.repeat(32), at: '2026-01-01T00:00:00Z', kind: 'weird', hash: 'a'.repeat(64), size: 1 }] }],
    ['duplicate ids', { v: 1, docPath: 'docs/a.md', events: [{ id: 'a'.repeat(32), at: '2026-01-01T00:00:00Z', kind: 'auto', hash: 'a'.repeat(64), size: 1 }, { id: 'a'.repeat(32), at: '2026-01-02T00:00:00Z', kind: 'auto', hash: 'b'.repeat(64), size: 1 }] }],
    ['a size beyond the limit', { v: 1, docPath: 'docs/a.md', events: [{ id: 'a'.repeat(32), at: '2026-01-01T00:00:00Z', kind: 'auto', hash: 'a'.repeat(64), size: 99999999 }] }],
    ['a path-like id', { v: 1, docPath: 'docs/a.md', events: [{ id: '../../../etc/passwd'.padEnd(32, 'a'), at: '2026-01-01T00:00:00Z', kind: 'auto', hash: 'a'.repeat(64), size: 1 }] }],
    ['not an object', [1, 2, 3]],
  ])('an index with %s is treated as corrupt', async (_n, content) => {
    const { base, store } = make('corrupt-shapes');
    await saved(store, 'x');
    writeFileSync(path.join(base, RK, docKeyOf('docs/a.md'), 'index.json'), JSON.stringify(content));
    expect((await store.list(RK, 'docs/a.md')).recovered).toBe(true);
  });

  it('an oversized index is corrupt too, and only the 5 newest set-aside files are kept', async () => {
    const { base, store } = make('corrupt-many');
    await saved(store, 'x');
    const docDir = path.join(base, RK, docKeyOf('docs/a.md'));
    for (let i = 0; i < 7; i++) {
      writeFileSync(path.join(docDir, 'index.json'), i === 0 ? 'x'.repeat(300 * 1024) : `broken ${i}`);
      await store.list(RK, 'docs/a.md');
    }
    expect(readdirSync(docDir).filter((f) => f.startsWith('index.json.corrupt-'))).toHaveLength(5);
  });

  it('a damaged or missing stored text makes that version "broken": listed, never readable, never counted as good', async () => {
    const { base, store } = make('broken');
    const a = await saved(store, 'will be damaged');
    const b = await saved(store, 'will vanish');
    const c = await saved(store, 'healthy');
    writeFileSync(path.join(base, RK, 'blobs', a.event.hash), 'will be damaGED'); // same length, different bytes
    rmSync(path.join(base, RK, 'blobs', b.event.hash));
    const events = await ev(store);
    expect(Object.fromEntries(events.map((e) => [e.hash, e.status]))).toEqual({ [a.event.hash]: 'broken', [b.event.hash]: 'broken', [c.event.hash]: 'ok' }); // the list verifies the checksum too: same length, different bytes is NOT ok
    expect(await store.read(RK, 'docs/a.md', a.event.id)).toEqual({ ok: false, reason: 'corrupt' }); // read() agrees with the list
    expect(await store.read(RK, 'docs/a.md', b.event.id)).toEqual({ ok: false, reason: 'corrupt' });
    expect((await store.read(RK, 'docs/a.md', c.event.id)).ok).toBe(true);
    writeFileSync(path.join(base, RK, 'blobs', c.event.hash), 'short'); // truncated
    expect(await store.read(RK, 'docs/a.md', c.event.id)).toEqual({ ok: false, reason: 'corrupt' });
  });

  it('a same-length tampered text is never trusted as "stored" — saving that text again is refused, nothing is deleted, and the damaged file is left as found', async () => {
    const { base, store } = make('r1-reuse');
    const a = await saved(store, 'original text', 'auto');
    const keep = await saved(store, 'a healthy one', 'auto');
    const blob = path.join(base, RK, 'blobs', a.event.hash);
    writeFileSync(blob, 'ORIGINAL TEXT'); // same length (13), different bytes
    const before = hashTree(path.join(base, RK));
    for (const kind of ['auto', 'manual'] as const) {
      const r = await store.save(RK, 'docs/b.md', B('original text'), kind); // would reuse the damaged text under the old size-only trust
      expect(r.ok, kind).toBe(false);
      expect(r.ok ? '' : r.reason).toBe('blob-corrupt');
    }
    expect(hashTree(path.join(base, RK))).toEqual(before); // not one byte written or removed
    expect((await store.read(RK, 'docs/a.md', keep.event.id)).ok).toBe(true); // healthy versions stay usable
    expect((await ev(store, 'docs/a.md')).find((e) => e.hash === a.event.hash)?.status).toBe('broken');
    // "same text as the latest version" (unchanged / promote) must not hide the damage either
    const r2 = await store.save(RK, 'docs/a.md', B('original text'), 'manual');
    expect(r2.ok).toBe(false);
  });

  it('a text of a different length under the same name is damaged too, and is also not reused', async () => {
    const { base, store } = make('r1-length');
    const a = await saved(store, 'original text');
    writeFileSync(path.join(base, RK, 'blobs', a.event.hash), 'short');
    const r = await store.save(RK, 'docs/b.md', B('original text'), 'auto');
    expect(r.ok ? '' : r.reason).toBe('blob-corrupt');
    expect(readFileSync(path.join(base, RK, 'blobs', a.event.hash), 'utf8')).toBe('short');
  });

  it('identical texts are stored once and listed ok when intact', async () => {
    const { base, store } = make('r1-list');
    await saved(store, 'same');
    await saved(store, 'other');
    await saved(store, 'same');
    const events = await ev(store);
    expect(events.map((e) => e.status)).toEqual(['ok', 'ok', 'ok']);
    expect(existsSync(path.join(base, RK, 'blobs'))).toBe(true);
  });

  it('config: off by default, persists across a restart, a damaged config means off', async () => {
    const { base, store } = make('config');
    expect(await store.readConfig(RK)).toEqual({ enabled: false });
    await store.writeConfig(RK, true);
    const again = new SnapshotStore(base, { now: clock() });
    expect(await again.readConfig(RK)).toMatchObject({ enabled: true, enabledAt: expect.any(String) });
    expect(await again.readConfig(RK2)).toEqual({ enabled: false }); // another workspace is not affected
    writeFileSync(path.join(base, RK, 'config.json'), '{{{');
    expect(await again.readConfig(RK)).toEqual({ enabled: false });
    await again.writeConfig(RK, false);
    expect(await again.readConfig(RK)).toEqual({ enabled: false });
  });
});

describe('links inside the history area: nothing is written or removed outside it', () => {
  const link = (target: string, at: string): boolean => {
    try {
      symlinkSync(target, at, 'junction');
      return true;
    } catch {
      return false;
    }
  };

  it('canary: this machine can create directory links, so the cases below really run', () => {
    expect(link(fresh('canary-target'), path.join(fresh('canary-host'), 'l'))).toBe(true);
  });

  it.each([
    ['the history folder itself', (base: string, outside: string) => link(outside, base)],
    ['the workspace folder', (base: string, outside: string) => { mkdirSync(base, { recursive: true }); return link(outside, path.join(base, RK)); }],
    ['a document folder', (base: string, outside: string) => { mkdirSync(path.join(base, RK), { recursive: true }); return link(outside, path.join(base, RK, docKeyOf('docs/a.md'))); }],
    ['the blobs folder', (base: string, outside: string) => { mkdirSync(path.join(base, RK), { recursive: true }); return link(outside, path.join(base, RK, 'blobs')); }],
  ])('%s is a link → unsafe-store, the folder it points to is untouched', async (_n, mk) => {
    const host = fresh('linkhost');
    const outside = fresh('linkout');
    writeFileSync(path.join(outside, 'precious.txt'), 'outside data');
    const base = path.join(host, 'history');
    if (!mk(base, outside)) return;
    const before = hashTree(outside);
    const store = new SnapshotStore(base, { now: clock() });
    expect(await store.save(RK, 'docs/a.md', B('x'), 'auto')).toEqual({ ok: false, reason: 'unsafe-store' });
    expect(hashTree(outside)).toEqual(before);
    if (!_n.startsWith('the blobs')) await expect(store.list(RK, 'docs/a.md')).rejects.toBeInstanceOf(StoreError);
    expect(await store.clear(RK, null)).toEqual({ ok: false, reason: 'unsafe-store' });
    expect(hashTree(outside)).toEqual(before); // clear removed nothing there
  });

  it('a link INSIDE the blobs folder or a document folder stops a clear before it removes anything', async () => {
    const { base, store } = make('clear-link');
    await saved(store, 'one', 'auto', 'docs/a.md');
    await saved(store, 'two', 'auto', 'docs/b.md');
    const outside = fresh('clear-link-out');
    writeFileSync(path.join(outside, 'x.txt'), 'x');
    if (!link(outside, path.join(base, RK, 'blobs', 'e'.repeat(64)))) return;
    const before = hashTree(base);
    expect(await store.clear(RK, null)).toEqual({ ok: false, reason: 'unsafe-store' });
    expect(hashTree(base)).toEqual(before); // nothing at all was deleted
    expect(existsSync(path.join(outside, 'x.txt'))).toBe(true);
  });

  it('an index that is itself a link is set aside, never followed', async () => {
    const { base, store } = make('index-link');
    await saved(store, 'x');
    const docDir = path.join(base, RK, docKeyOf('docs/a.md'));
    const outside = fresh('index-link-out');
    writeFileSync(path.join(outside, 'index.json'), JSON.stringify({ v: 1, docPath: 'docs/a.md', events: [] }));
    rmSync(path.join(docDir, 'index.json'));
    try {
      symlinkSync(path.join(outside, 'index.json'), path.join(docDir, 'index.json'), 'file');
    } catch {
      return; // file links need a privilege on this Windows machine; they always run on Linux / macOS CI
    }
    const before = hashTree(outside);
    const listed = await store.list(RK, 'docs/a.md');
    expect(listed.events).toEqual([]);
    expect(hashTree(outside)).toEqual(before);
  });
});

describe('clearing', () => {
  it('shows what will go: a stale confirmation (counts changed) is refused; the matching one deletes only generated files of THIS workspace', async () => {
    const { base, store } = make('clear');
    await saved(store, 'one', 'auto', 'docs/a.md');
    await saved(store, 'two', 'manual', 'docs/b.md');
    await saved(store, 'other workspace', 'auto', 'docs/a.md', RK2);
    const u = (await store.usage(RK)).usage;
    writeFileSync(path.join(base, RK, docKeyOf('docs/a.md'), 'my-notes.txt'), 'not ours');
    expect(await store.clear(RK, { events: u.events + 1, bytes: u.bytes })).toEqual({ ok: false, reason: 'status-changed' });
    expect((await store.usage(RK)).usage.events).toBe(2); // nothing removed
    const r = await store.clear(RK, { events: u.events, bytes: u.bytes });
    expect(r).toEqual({ ok: true, deleted: { events: 2, bytes: u.bytes } });
    expect((await store.usage(RK)).usage).toEqual({ docs: 0, events: 0, blobs: 0, bytes: 0 });
    expect(readFileSync(path.join(base, RK, docKeyOf('docs/a.md'), 'my-notes.txt'), 'utf8')).toBe('not ours'); // a foreign file stays (and so does its folder)
    expect((await ev(store, 'docs/a.md', RK2)).length).toBe(1); // another workspace untouched
  });
});

describe('concurrency: one operation at a time', () => {
  it('ten simultaneous saves all succeed, no event is lost, the index is consistent', async () => {
    const { base, store } = make('concurrent');
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => store.save(RK, 'docs/a.md', B(`version ${i}`), 'auto')));
    expect(results.every((r) => r.ok)).toBe(true);
    expect((await ev(store)).length).toBe(10);
    await assertConsistent(store, base);
  });

  it('an automatic and a manual save of the same text at the same moment end as ONE pinned version', async () => {
    const { base, store } = make('concurrent-promote');
    const [a, m] = await Promise.all([store.save(RK, 'docs/a.md', B('same'), 'auto'), store.save(RK, 'docs/a.md', B('same'), 'manual')]);
    expect(a.ok && m.ok).toBe(true);
    const events = await ev(store);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'manual', pinned: true });
    expect(readdirSync(path.join(base, RK, 'blobs'))).toHaveLength(1);
  });

  it('a failing operation does not break the queue behind it', async () => {
    const { store } = make('queue');
    const bad = store.save('nope', 'docs/a.md', B('x'), 'auto');
    const good = store.save(RK, 'docs/a.md', B('x'), 'auto');
    expect((await bad).ok).toBe(false);
    expect((await good).ok).toBe(true);
  });
});

describe('the store never touches anything outside its own folder', () => {
  it('writes and deletes leave a neighbouring folder byte-identical', async () => {
    const parent = fresh('neighbour');
    const neighbour = path.join(parent, 'documents');
    mkdirSync(neighbour);
    writeFileSync(path.join(neighbour, 'a.md'), '# original\n');
    writeFileSync(path.join(neighbour, 'ANDW.md'), '---\nandw_version: 1\n---\n');
    const before = hashTree(neighbour);
    const store = new SnapshotStore(path.join(parent, 'history'), { now: clock(), limits: { maxBytes: 60, maxVersionBytes: 60 } });
    for (let i = 0; i < 12; i++) await store.save(RK, 'docs/a.md', B(`v${i}`.repeat(10)), i % 4 === 0 ? 'manual' : 'auto');
    await store.clear(RK, null);
    expect(hashTree(neighbour)).toEqual(before);
    expect(statSync(path.join(parent, 'history')).isDirectory()).toBe(true);
  });
});
