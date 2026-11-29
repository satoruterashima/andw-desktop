/**
 * The root watcher.
 *  - "deterministic": a fake `watchImpl` and a fake clock (setTimeout / Date). Batching rules are asserted EXACTLY (1 batch, 2 batches, maxWait at the
 *    millisecond). No real waiting, no OS event delivery.
 *  - "OS integration": the real `fs.watch` against a real temp folder. It checks properties (nothing is missed, nothing outside is reported, links are
 *    not followed). The NUMBER of notices the OS delivers is not asserted: it depends on I/O load, which is what made the old burst test flaky.
 */
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { promises as fsPromises } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startRootWatcher, type RootWatcher, type WatchBatch } from '../../src/main/root-watcher';

const tmp = mkdtempSync(path.join(tmpdir(), 'andw-watch-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const open: RootWatcher[] = [];
afterEach(() => { while (open.length) open.pop()!.close(); });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function fresh(name: string): string {
  const dir = path.join(tmp, name);
  mkdirSync(path.join(dir, 'docs'), { recursive: true });
  writeFileSync(path.join(dir, 'docs', 'a.md'), '# a\n');
  writeFileSync(path.join(dir, 'ANDW.md'), '---\ntype: project\n---\n');
  return dir;
}
function watch(root: string, opts: Parameters<typeof startRootWatcher>[3] = {}) {
  const batches: WatchBatch[] = [];
  const problems: string[] = [];
  const w = startRootWatcher(root, (b) => batches.push(b), (m) => problems.push(m), { debounceMs: 60, maxWaitMs: 300, restartDelayMs: 50, ...opts });
  open.push(w);
  return { w, batches, problems };
}
const all = (batches: WatchBatch[]) => new Set(batches.flatMap((b) => b.paths));
async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await sleep(25);
}

describe('startRootWatcher: OS integration (real fs.watch)', () => {
  it('reports an in-place edit of a Markdown file (relative, / separated)', async () => {
    const root = fresh('edit');
    const { batches } = watch(root);
    await sleep(150);
    appendFileSync(path.join(root, 'docs', 'a.md'), 'more\n');
    await until(() => all(batches).has('docs/a.md'));
    expect(all(batches).has('docs/a.md')).toBe(true);
  });

  it('a burst of real saves is reported, only for that file, and coalesced at least somewhat (the exact batch count is OS/IO dependent: see the deterministic tests)', async () => {
    const root = fresh('burst');
    const { batches } = watch(root);
    await sleep(150);
    for (let i = 0; i < 12; i++) { writeFileSync(path.join(root, 'docs', 'a.md'), `# v${i}
`); await sleep(10); }
    await until(() => batches.length > 0);
    await sleep(400);
    expect(batches.length).toBeGreaterThanOrEqual(1);
    expect(batches.length).toBeLessThan(12); // not one notice per write
    expect(batches.every((b) => b.paths.length === 1 && b.paths[0] === 'docs/a.md')).toBe(true);
  });

  it('does not miss an atomic save (temp file, then rename over the target)', async () => {
    const root = fresh('atomic');
    const { batches } = watch(root);
    await sleep(150);
    const tmpFile = path.join(root, 'docs', 'a.md.tmp123');
    writeFileSync(tmpFile, '# atomic\n');
    renameSync(tmpFile, path.join(root, 'docs', 'a.md'));
    await until(() => all(batches).has('docs/a.md'));
    expect(all(batches).has('docs/a.md')).toBe(true);
    expect([...all(batches)].some((p) => p.includes('.tmp'))).toBe(false); // the temp name itself is never reported
  });

  it('marks create / delete / rename as structural', async () => {
    const root = fresh('struct');
    const { batches } = watch(root);
    await sleep(150);
    writeFileSync(path.join(root, 'docs', 'new.md'), '# new\n');
    await until(() => all(batches).has('docs/new.md'));
    expect(batches.some((b) => b.structural && b.paths.includes('docs/new.md'))).toBe(true);
    batches.length = 0;
    renameSync(path.join(root, 'docs', 'new.md'), path.join(root, 'docs', 'renamed.md'));
    await until(() => all(batches).has('docs/renamed.md') && all(batches).has('docs/new.md'));
    expect(all(batches)).toEqual(new Set(['docs/new.md', 'docs/renamed.md']));
    batches.length = 0;
    rmSync(path.join(root, 'docs', 'renamed.md'));
    await until(() => batches.length > 0);
    expect(batches.every((b) => b.structural)).toBe(true);
  });

  it('reports a new directory (it may contain Markdown) as structural', async () => {
    const root = fresh('dir');
    const { batches } = watch(root);
    await sleep(150);
    mkdirSync(path.join(root, 'newdir'));
    await until(() => batches.length > 0);
    expect(batches.some((b) => b.structural)).toBe(true);
  });

  it('ignores excluded folders, .env files and non-Markdown files', async () => {
    const root = fresh('ignore');
    mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    mkdirSync(path.join(root, '.git'));
    const { batches } = watch(root);
    await sleep(150);
    writeFileSync(path.join(root, 'node_modules', 'pkg', 'readme.md'), 'x');
    writeFileSync(path.join(root, '.git', 'info.md'), 'x');
    writeFileSync(path.join(root, '.env.md'), 'SECRET');
    writeFileSync(path.join(root, 'docs', 'data.txt'), 'x');
    writeFileSync(path.join(root, 'docs', 'a.md.swp'), 'x');
    await sleep(500);
    expect(batches).toEqual([]);
  });

  it('never follows a junction / symlink out of the root', async () => {
    const root = fresh('link');
    const outside = path.join(tmp, 'link-outside'); mkdirSync(outside); writeFileSync(path.join(outside, 'x.md'), 'x');
    symlinkSync(outside, path.join(root, 'linked'), 'junction');
    const { batches } = watch(root);
    await sleep(200);
    appendFileSync(path.join(outside, 'x.md'), 'changed');
    await sleep(600);
    expect([...all(batches)].filter((p) => p.startsWith('linked'))).toEqual([]);
  });

  it('rescan() produces a rescan batch; close() stops everything', async () => {
    const root = fresh('rescan');
    const { w, batches } = watch(root);
    await sleep(100);
    w.rescan();
    await until(() => batches.length > 0);
    expect(batches[0]).toMatchObject({ rescan: true, structural: true });
    w.close();
    expect(w.closed).toBe(true);
    batches.length = 0;
    appendFileSync(path.join(root, 'docs', 'a.md'), 'after close');
    await sleep(400);
    expect(batches).toEqual([]);
  });

  it('recovers from a watcher error: reports the problem, restarts, then asks for a rescan', async () => {
    const root = fresh('recover');
    const real = (await import('node:fs')).watch;
    let created = 0;
    let first: import('node:fs').FSWatcher | null = null;
    const watchImpl = ((...args: Parameters<typeof real>) => {
      const w = real(...args);
      if (++created === 1) first = w;
      return w;
    }) as typeof real;
    const { batches, problems } = watch(root, { watchImpl });
    await sleep(150);
    first!.emit('error', new Error('boom'));
    await until(() => created >= 2 && batches.some((b) => b.rescan));
    expect(problems.length).toBeGreaterThan(0);
    expect(created).toBeGreaterThanOrEqual(2);
    expect(batches.some((b) => b.rescan)).toBe(true);
    // and it works again afterwards
    batches.length = 0;
    appendFileSync(path.join(root, 'docs', 'a.md'), 'again');
    await until(() => all(batches).has('docs/a.md'));
    expect(all(batches).has('docs/a.md')).toBe(true);
  });
});


// ---- deterministic: fake watcher + fake clock ---------------------------------------------------------------------------------------------

describe('startRootWatcher: deterministic (fake events, fake clock)', () => {
  // Start the fake clock at a NON-ZERO time: the watcher uses `firstAt === 0` as "no burst started yet", which a real clock never is.
  const T0 = 1_000_000;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); // setImmediate stays real: used to let real file-system promises finish
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * Lets pending REAL promises (lstat of a parent folder, …) settle: until `done()` holds, or — when there is nothing to wait for — for a short real
   * grace period. The deadline is a failure bound only (a slow disk makes it take longer, never fail); it uses `performance.now`, which is not faked.
   */
  async function drain(done?: () => boolean, graceMs = 40, limitMs = 15_000): Promise<void> {
    const start = performance.now();
    while (done ? !done() && performance.now() - start < limitMs : performance.now() - start < graceMs) await new Promise<void>((r) => setImmediate(r));
  }
  /** Moves the fake clock by `ms` and lets everything that became due run. */
  const tick = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); };

  interface FakeWatcher extends EventEmitter { closeCalls: number; close(): void }
  function rig(options: Parameters<typeof startRootWatcher>[3] = {}, failCreates = 0) {
    const created: Array<{ w: FakeWatcher; cb: (eventType: string, filename: string | null) => void }> = [];
    let attempts = 0;
    const impl = ((_dir: string, _opts: unknown, cb: (eventType: string, filename: string | null) => void) => {
      attempts++;
      if (attempts <= failCreates) throw new Error('cannot watch');
      const w = Object.assign(new EventEmitter(), {
        closeCalls: 0,
        close(this: FakeWatcher) { this.closeCalls++; this.emit('close'); },
      }) as FakeWatcher;
      created.push({ w, cb });
      return w;
    }) as unknown as typeof import('node:fs').watch;
    const root = fresh(`det-${Math.random().toString(36).slice(2, 8)}`);
    const batches: WatchBatch[] = [];
    const problems: string[] = [];
    const w = startRootWatcher(root, (b) => batches.push(b), (m) => problems.push(m), { debounceMs: 100, maxWaitMs: 350, restartDelayMs: 1000, ...options, watchImpl: impl });
    open.push(w);
    const emit = (name: string, type = 'change') => created[created.length - 1]!.cb(type, name.split('/').join(path.sep));
    return { root, w, batches, problems, created, emit, attempts: () => attempts };
  }

  it('events inside one debounce window become EXACTLY one batch, delivered when the window after the LAST event has passed', async () => {
    const r = rig();
    for (let i = 0; i < 12; i++) { r.emit('a.md'); await tick(10); } // 12 saves, 10 ms apart; the last at +110
    await tick(89); // 99 ms after the last event: still quiet
    expect(r.batches).toHaveLength(0);
    await tick(1); // 100 ms after the last event
    await drain(() => r.batches.length > 0);
    expect(r.batches).toEqual([{ paths: ['a.md'], structural: false, rescan: false }]);
    await tick(5000);
    await drain();
    expect(r.batches).toHaveLength(1); // nothing else follows
  });

  it('an event after the window has passed is a SEPARATE batch (two batches, in order)', async () => {
    const r = rig();
    r.emit('a.md');
    await tick(100);
    await drain(() => r.batches.length === 1);
    expect(r.batches).toHaveLength(1);
    await tick(100); // quiet gap
    r.emit('b.md');
    await tick(100);
    await drain(() => r.batches.length === 2);
    expect(r.batches.map((b) => b.paths)).toEqual([['a.md'], ['b.md']]);
  });

  it('a burst that never goes quiet is flushed at maxWait (first event + 350 ms), exactly; the next burst starts a fresh window', async () => {
    const r = rig(); // debounce 100, maxWait 350
    for (let t = 0; t <= 300; t += 50) { r.emit('a.md'); if (t < 300) await tick(50); } // events at +0, +50 … +300, each restarting the 100 ms debounce
    await tick(49); // +349
    expect(r.batches).toHaveLength(0);
    await tick(1); // +350 = first event + maxWait: the limit cuts the debounce short (it would otherwise wait until +400)
    await drain(() => r.batches.length > 0);
    expect(r.batches).toHaveLength(1);
    expect(r.batches[0]).toMatchObject({ paths: ['a.md'], rescan: false });
    // the burst goes on: a new window begins with the next event (not counted from the old first event)
    r.emit('b.md');
    await tick(99);
    expect(r.batches).toHaveLength(1);
    await tick(1);
    await drain(() => r.batches.length === 2);
    expect(r.batches[1]!.paths).toEqual(['b.md']);
  });

  it('the maxWait limit is measured from the FIRST event of the burst (an early event is not forgotten by later ones)', async () => {
    const r = rig({ debounceMs: 200, maxWaitMs: 300 });
    r.emit('a.md'); // +0
    await tick(150);
    r.emit('b.md'); // +150: debounce alone would wait until +350
    await tick(149); // +299
    expect(r.batches).toHaveLength(0);
    await tick(1); // +300
    await drain(() => r.batches.length > 0);
    expect(r.batches[0]!.paths.sort()).toEqual(['a.md', 'b.md']);
  });

  it('the same path reported many times is ONE path; different paths are all reported', async () => {
    const r = rig();
    for (let i = 0; i < 5; i++) r.emit('a.md');
    r.emit('b.markdown');
    r.emit('A.MD');
    await tick(100);
    await drain(() => r.batches.length > 0);
    expect(r.batches[0]!.paths.sort()).toEqual(['A.MD', 'a.md', 'b.markdown']);
  });

  it('rename vs change: a change alone is not structural; a rename makes the batch structural, in either order (the rename is not forgotten)', async () => {
    const change = rig();
    change.emit('a.md', 'change');
    await tick(100);
    await drain(() => change.batches.length > 0);
    expect(change.batches[0]).toEqual({ paths: ['a.md'], structural: false, rescan: false });

    const renameFirst = rig();
    renameFirst.emit('a.md', 'rename');
    renameFirst.emit('a.md', 'change'); // a later change must not downgrade the rename
    await tick(100);
    await drain(() => renameFirst.batches.length > 0);
    expect(renameFirst.batches[0]).toEqual({ paths: ['a.md'], structural: true, rescan: false });

    const changeFirst = rig();
    changeFirst.emit('a.md', 'change');
    changeFirst.emit('a.md', 'rename');
    await tick(100);
    await drain(() => changeFirst.batches.length > 0);
    expect(changeFirst.batches[0]).toEqual({ paths: ['a.md'], structural: true, rescan: false });

    const mixed = rig(); // one renamed, one changed file in the same batch: structural for the batch, both listed
    mixed.emit('a.md', 'change');
    mixed.emit('b.md', 'rename');
    await tick(100);
    await drain(() => mixed.batches.length > 0);
    expect(mixed.batches[0]!.structural).toBe(true);
    expect(mixed.batches[0]!.paths.sort()).toEqual(['a.md', 'b.md']);
  });

  it('a renamed folder (a name without extension that is gone) is structural; a changed folder alone is not', async () => {
    const gone = rig();
    gone.emit('olddir', 'rename'); // does not exist on disk any more → it was a folder that disappeared
    await tick(100);
    await drain(() => gone.batches.length > 0);
    expect(gone.batches[0]).toEqual({ paths: [], structural: true, rescan: false });

    const changed = rig();
    changed.emit('docs', 'change'); // "something inside changed": reported by its own event, nothing to say about the folder itself
    await tick(100);
    await drain();
    expect(changed.batches).toEqual([]);
  });

  it('excluded folders, .env files and non-Markdown names produce no batch at all', async () => {
    const r = rig();
    for (const n of ['node_modules/pkg/readme.md', '.git/info.md', '.env.md', 'docs/.env/x.md', 'dist/a.md', 'data.txt', 'a.md.swp']) r.emit(n, 'change');
    await tick(100);
    await drain();
    expect(r.batches).toEqual([]);
  });

  it('close(): a pending batch is dropped, later events are ignored, no timer is left running', async () => {
    const r = rig();
    r.emit('a.md');
    await tick(50);
    r.w.close();
    expect(r.w.closed).toBe(true);
    expect(r.created[0]!.w.closeCalls).toBe(1);
    await tick(1000);
    await drain();
    expect(r.batches).toEqual([]);
    r.emit('b.md');
    r.w.rescan();
    await tick(1000);
    await drain();
    expect(r.batches).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  /**
   * Holds the watcher's `lstat` calls until `release()`: the batch is then provably "in flight" (its timer has fired, `flush()` has started and is
   * waiting for the file system) for as long as the test wants, however fast the real disk is.
   * `release()` does not return before every released call has REALLY finished (optionally after a real `delayMs`, to model a slow disk) and the
   * promise continuations that follow have run, so a later "nothing was delivered" check cannot pass just because the file system was still busy.
   */
  function holdLstat(delayMs = 0) {
    const real = fsPromises.lstat.bind(fsPromises);
    const waiting: Array<() => Promise<void>> = [];
    let completed = 0;
    const spy = vi.spyOn(fsPromises, 'lstat').mockImplementation(((...args: Parameters<typeof real>) => new Promise((resolve, reject) => {
      waiting.push(async () => {
        const start = performance.now(); // real time (performance is not faked): a slow disk
        while (performance.now() - start < delayMs) await new Promise<void>((r) => setImmediate(r));
        try { resolve(await real(...args)); } catch (error) { reject(error); } finally { completed++; }
      });
    })) as never);
    return {
      calls: () => spy.mock.calls.length,
      pending: () => waiting.length,
      completed: () => completed,
      /** Releases everything held (including calls issued by the flush while it continues) and waits until all of it has finished. */
      async release(): Promise<void> {
        while (waiting.length) {
          await Promise.all(waiting.splice(0).map((run) => run()));
          await new Promise<void>((r) => setImmediate(r)); // microtasks (the awaiting flush) run before this macrotask
        }
      },
      restore: () => spy.mockRestore(),
    };
  }

  it.each([[0], [100]])('close() while a batch is already being worked out (timer fired, flush() waits for a file system that takes %i ms): nothing is delivered', async (delayMs) => {
    const held = holdLstat(delayMs);
    try {
      // control: the same situation WITHOUT close() does deliver the batch once the file system answers — so "nothing delivered" below can only come from close()
      const control = rig();
      control.emit('docs/a.md'); // needs an lstat of "docs" before it can be reported
      vi.advanceTimersByTime(100); // synchronous: the debounce timer's callback runs now, flush() starts and stops at its first await
      expect(vi.getTimerCount()).toBe(0); // the timer has fired (this is not a "close before the timer" test)
      expect(held.calls()).toBeGreaterThan(0); // flush() is in flight: it asked the file system and is waiting
      expect(control.batches).toEqual([]);
      await held.release();
      expect(held.completed()).toBe(held.calls()); // every held lstat really finished
      await drain(() => control.batches.length > 0);
      expect(control.batches).toEqual([{ paths: ['docs/a.md'], structural: false, rescan: false }]);

      // the test: close() while it is in flight
      const callsBefore = held.calls();
      const completedBefore = held.completed();
      const r = rig();
      r.emit('docs/a.md');
      vi.advanceTimersByTime(100);
      expect(vi.getTimerCount()).toBe(0);
      expect(held.calls()).toBeGreaterThan(callsBefore); // this flush is in flight too
      expect(held.pending()).toBeGreaterThan(0); // …and its lstat has not been answered
      r.w.close();
      await held.release(); // the file system answers late: this returns only after the held lstat REALLY completed and flush() could continue
      expect(held.completed()).toBeGreaterThan(completedBefore); // the cancelled flush's own lstat finished
      expect(held.completed()).toBe(held.calls());
      expect(held.pending()).toBe(0);
      expect(r.batches).toEqual([]);
      expect(r.created[0]!.w.closeCalls).toBe(1);
    } finally {
      held.restore();
    }
  });

  it('rescan(): one rescan batch (structural, no paths) after the debounce; merged with pending events into ONE batch', async () => {
    const lone = rig();
    lone.w.rescan();
    await tick(99);
    expect(lone.batches).toHaveLength(0);
    await tick(1);
    await drain(() => lone.batches.length > 0);
    expect(lone.batches).toEqual([{ paths: [], structural: true, rescan: true }]);

    const merged = rig();
    merged.emit('a.md');
    merged.w.rescan();
    await tick(100);
    await drain(() => merged.batches.length > 0);
    expect(merged.batches).toEqual([{ paths: ['a.md'], structural: true, rescan: true }]);
    await tick(1000);
    await drain();
    expect(merged.batches).toHaveLength(1); // the flag is consumed, not repeated
  });

  it('an event without a file name means "something changed, unknown what": a rescan batch', async () => {
    const r = rig();
    r.created[0]!.cb('change', null);
    await tick(100);
    await drain(() => r.batches.length > 0);
    expect(r.batches).toEqual([{ paths: [], structural: true, rescan: true }]);
  });

  it('a watcher error: one problem report, the dead watcher is closed once, a new one is created after restartDelay (not before), then a rescan batch', async () => {
    const r = rig();
    r.emit('a.md'); // pending when the error strikes: it must not be lost
    r.created[0]!.w.emit('error', new Error('boom'));
    expect(r.problems).toHaveLength(1);
    expect(r.created[0]!.w.closeCalls).toBe(1); // its 'close' event must not report a second problem
    expect(r.problems).toHaveLength(1);
    await tick(100); // the pending event is NOT lost while the watcher is down: its own debounce still delivers it
    await drain(() => r.batches.length === 1);
    expect(r.batches[0]).toEqual({ paths: ['a.md'], structural: false, rescan: false });
    await tick(898); // +998
    expect(r.created).toHaveLength(1); // not restarted yet
    await tick(2); // +1000 = restartDelay
    expect(r.created).toHaveLength(2);
    await tick(100); // the debounce after the restart
    await drain(() => r.batches.length > 1);
    expect(r.batches).toHaveLength(2);
    expect(r.batches[1]).toEqual({ paths: [], structural: true, rescan: true }); // events may have been missed while it was down
    // it works again
    r.emit('b.md');
    await tick(100);
    await drain(() => r.batches.length === 3);
    expect(r.batches[2]).toEqual({ paths: ['b.md'], structural: false, rescan: false });
  });

  it('repeated failures back off exponentially (1 s, 2 s, 4 s) and report each problem once; a pending restart is not duplicated', async () => {
    const r = rig({}, 3); // the first 3 attempts to watch throw
    expect(r.attempts()).toBe(1);
    expect(r.problems).toHaveLength(1);
    await tick(999);
    expect(r.attempts()).toBe(1);
    await tick(1); // +1000
    expect(r.attempts()).toBe(2);
    expect(r.problems).toHaveLength(2);
    await tick(1999);
    expect(r.attempts()).toBe(2);
    await tick(1); // +3000 (1 s + 2 s)
    expect(r.attempts()).toBe(3);
    expect(r.problems).toHaveLength(3);
    await tick(3999);
    expect(r.attempts()).toBe(3);
    await tick(1); // +7000 (… + 4 s): this one succeeds
    expect(r.attempts()).toBe(4);
    expect(r.created).toHaveLength(1);
    expect(r.problems).toHaveLength(3);
    // a second error while the restart is pending does not schedule a second restart
    r.created[0]!.w.emit('error', new Error('again'));
    r.created[0]!.w.emit('error', new Error('again'));
    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1);
    await tick(2000);
    await drain();
    expect(r.created).toHaveLength(2);
  });

  it('close() cancels a pending restart', async () => {
    const r = rig();
    r.created[0]!.w.emit('error', new Error('boom'));
    r.w.close();
    await tick(60_000);
    expect(r.created).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('startRootWatcher: truncated path lists request a rescan, deterministic', () => {
  const T0 = 5_000_000;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  async function burst(n: number, opts: Parameters<typeof startRootWatcher>[3] = {}) {
    let listener: ((eventType: string, filename: string | null) => void) | undefined;
    const impl = ((_d: string, _o: unknown, cb: (eventType: string, filename: string | null) => void) => {
      listener = cb;
      return Object.assign(new EventEmitter(), { close() {} });
    }) as unknown as typeof import('node:fs').watch;
    const root = fresh(`syn-${n}-${Math.random().toString(36).slice(2, 6)}`);
    const batches: WatchBatch[] = [];
    open.push(startRootWatcher(root, (b) => batches.push(b), () => {}, { debounceMs: 80, maxWaitMs: 2000, watchImpl: impl, ...opts }));
    for (let i = 0; i < n; i++) listener!('change', `docs${path.sep}bulk${path.sep}f${i}.md`);
    await vi.advanceTimersByTimeAsync(80);
    const start = performance.now();
    while (batches.length === 0 && performance.now() - start < 15_000) await new Promise<void>((r) => setImmediate(r)); // wait for the file system, not for time
    await vi.advanceTimersByTimeAsync(5000); // nothing else may follow
    const grace = performance.now();
    while (performance.now() - grace < 40) await new Promise<void>((r) => setImmediate(r));
    return batches;
  }

  it.each([
    [199, false],
    [200, false],
    [201, true],
    [500, true],
    [2000, true],
    [2001, true],
  ])('%i changed Markdown files in one batch → rescan=%s, one batch, list stays bounded (no storm)', async (n, rescan) => {
    const batches = await burst(n);
    expect(batches).toHaveLength(1);
    expect(batches[0]!.rescan).toBe(rescan);
    expect(batches[0]!.paths.length).toBe(Math.min(n, 200));
    if (rescan) expect(batches[0]!.structural).toBe(true);
  });

  it('honours a custom limit: at the limit no rescan, one over the limit a rescan', async () => {
    expect((await burst(20, { maxPaths: 20 }))[0]!.rescan).toBe(false);
    const over = (await burst(21, { maxPaths: 20 }))[0]!;
    expect(over.rescan).toBe(true);
    expect(over.paths).toHaveLength(20);
  });

  it('a selected document that fell outside the first maxPaths entries is still covered by the rescan flag', async () => {
    const batches = await burst(9, { maxPaths: 5 }); // 9 > 5: the tail (like a "selected" document) is cut off…
    expect(batches[0]!.paths).toHaveLength(5);
    expect(batches[0]!.rescan).toBe(true); // …but the receiver rescans (App re-reads the selection when rescan is true)
  });
});
