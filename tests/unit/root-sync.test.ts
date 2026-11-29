/**
 * The sync loop behind the automatic reflection of external changes.
 *  7-1: structural notices (e.g. a renamed parent directory) revalidate the selected document.
 *  7-3: work is per root; a pass that finishes after another folder was opened never applies to the new root and never strands its queue.
 * Async completions are controlled explicitly so the ordering is deterministic.
 */
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createSyncLoop } from '../../src/renderer/root-sync';
import { startRootWatcher, type RootWatcher } from '../../src/main/root-watcher';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() {
  for (let i = 0; i < 5; i++) await tick();
}

function harness(initialRoot: string | null, selected: string | null) {
  const state = { root: initialRoot, selected };
  const reloads: string[] = [];
  const applied: string[] = [];
  const refreshed: string[] = [];
  const gates = new Map<string, ReturnType<typeof deferred>[]>();
  let autoGate = false;
  const loop = createSyncLoop<string>({
    currentRootId: () => state.root,
    selectedPath: () => state.selected,
    reload: async (rootId) => {
      reloads.push(rootId);
      if (autoGate) {
        const d = deferred();
        gates.set(rootId, [...(gates.get(rootId) ?? []), d]);
        await d.promise;
      }
      return `snapshot-of-${rootId}`;
    },
    applyReload: (rootId, result) => applied.push(`${rootId}:${result}`),
    refresh: async (rootId, p) => void refreshed.push(`${rootId}:${p}`),
  });
  return {
    state,
    loop,
    reloads,
    applied,
    refreshed,
    gateNext: () => (autoGate = true),
    release: (rootId: string) => gates.get(rootId)?.shift()?.resolve(),
  };
}

describe('sync loop: what is re-read', () => {
  it('re-reads the selection when its path changed, and not when only other files changed', async () => {
    const h = harness('A', 'docs/a.md');
    h.loop.request('A', { paths: ['docs/other.md'] });
    await settle();
    expect(h.reloads).toEqual(['A']);
    expect(h.refreshed).toEqual([]);
    h.loop.request('A', { paths: ['docs/a.md'] });
    await settle();
    expect(h.refreshed).toEqual(['A:docs/a.md']);
  });

  it('7-1: a structural notice WITHOUT the selected path (renamed parent directory) still revalidates the selection', async () => {
    const h = harness('A', 'docs/a.md');
    h.loop.request('A', { paths: ['renamed/a.md'], structural: true });
    await settle();
    expect(h.refreshed).toEqual(['A:docs/a.md']);
  });

  it('a rescan notice (overflow / truncation) re-reads the selection too; nothing selected → nothing to re-read', async () => {
    const h = harness('A', 'docs/a.md');
    h.loop.request('A', { rescan: true });
    await settle();
    expect(h.refreshed).toEqual(['A:docs/a.md']);
    const none = harness('A', null);
    none.loop.request('A', { rescan: true, structural: true });
    await settle();
    expect(none.reloads).toEqual(['A']);
    expect(none.refreshed).toEqual([]);
  });

  it('notices arriving while a pass runs are merged into ONE follow-up pass (no chain, no storm)', async () => {
    const h = harness('A', 'x.md');
    h.gateNext();
    h.loop.request('A', { paths: ['p1.md'] });
    await settle();
    for (let i = 0; i < 25; i++) h.loop.request('A', { paths: [`q${i}.md`] });
    h.release('A');
    await settle();
    h.release('A');
    await settle();
    expect(h.reloads).toEqual(['A', 'A']);
    expect(h.applied).toHaveLength(2);
  });

  it('a failing rescan does not kill the loop; ignored when no root is open or the notice is for another root', async () => {
    let fail = true;
    const state = { root: 'A' as string | null };
    const done: string[] = [];
    const loop = createSyncLoop<string>({
      currentRootId: () => state.root,
      selectedPath: () => null,
      reload: async (r) => {
        if (fail) throw new Error('boom');
        return r;
      },
      applyReload: (r) => void done.push(r),
      refresh: async () => undefined,
    });
    loop.request('A', { rescan: true });
    await settle();
    expect(done).toEqual([]);
    fail = false;
    loop.request('A', { rescan: true });
    await settle();
    expect(done).toEqual(['A']);
    loop.request('B', { rescan: true }); // not the open root
    state.root = null;
    loop.request('A', { rescan: true }); // folder closed
    await settle();
    expect(done).toEqual(['A']);
  });
});

describe('7-3: switching folders while a pass is in flight', () => {
  it('the old root result is dropped, the new root queue is served, and no state is shared between the roots', async () => {
    const h = harness('A', 'shared.md');
    h.gateNext();
    h.loop.request('A', { paths: ['shared.md'], structural: true }); // pass for A is now awaiting its reload
    await settle();
    expect(h.reloads).toEqual(['A']);

    // the user opens folder B (selection of B happens to have the same relative name), and B reports a change meanwhile
    h.state.root = 'B';
    h.state.selected = 'shared.md';
    h.loop.request('B', { paths: ['other.md'] }); // queued: the loop is still busy
    h.release('A'); // …now A's reload completes late
    await settle();
    h.release('B');
    await settle();

    expect(h.applied).toEqual(['B:snapshot-of-B']); // A's snapshot is never applied to B
    expect(h.reloads).toEqual(['A', 'B']); // B's queued notice was not lost
    expect(h.refreshed).toEqual([]); // A's path set / structural flag did not leak into B (B only reported other.md)
  });

  it('completion order is irrelevant: B finishing before A still ends with only B applied', async () => {
    const h = harness('A', null);
    h.gateNext();
    h.loop.request('A', { rescan: true });
    await settle();
    h.state.root = 'B';
    h.loop.request('B', { rescan: true });
    h.release('A');
    await settle();
    h.release('B');
    await settle();
    expect(h.applied).toEqual(['B:snapshot-of-B']);
  });

  it('A → B → A in quick succession: only work for the root that is open at the end is applied', async () => {
    const h = harness('A', 'x.md');
    h.gateNext();
    h.loop.request('A', { paths: ['x.md'] });
    await settle();
    h.state.root = 'B';
    h.state.root = 'A'; // reopened before the first pass finished: A is open again
    h.loop.request('A', { paths: ['x.md'] });
    h.release('A');
    await settle();
    h.release('A');
    await settle();
    expect(h.applied.every((a) => a.startsWith('A:'))).toBe(true);
    expect(h.refreshed.length).toBeGreaterThan(0);
  });

  it('closing the folder while a pass is in flight applies nothing', async () => {
    const h = harness('A', 'x.md');
    h.gateNext();
    h.loop.request('A', { rescan: true });
    await settle();
    h.state.root = null;
    h.release('A');
    await settle();
    expect(h.applied).toEqual([]);
    expect(h.refreshed).toEqual([]);
  });
});

describe('7-1 end to end: a renamed directory with the real watcher', () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'andw-sync-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('the selected document inside a renamed directory is revalidated and found to be gone', async () => {
    mkdirSync(path.join(tmp, 'docs'));
    writeFileSync(path.join(tmp, 'docs', 'a.md'), '# a\n');
    const seen: { path: string; exists: boolean }[] = [];
    const loop = createSyncLoop<null>({
      currentRootId: () => 'R',
      selectedPath: () => 'docs/a.md',
      reload: async () => null,
      applyReload: () => undefined,
      refresh: async (_r, p) => void seen.push({ path: p, exists: existsSync(path.join(tmp, p)) }),
    });
    const batches: { paths: string[]; structural: boolean; rescan: boolean }[] = [];
    let watcher: RootWatcher | undefined;
    try {
      watcher = startRootWatcher(tmp, (b) => { batches.push(b); loop.request('R', b); }, () => undefined, { debounceMs: 60, maxWaitMs: 300 });
      await new Promise((r) => setTimeout(r, 200));
      renameSync(path.join(tmp, 'docs'), path.join(tmp, 'renamed'));
      const end = Date.now() + 4000;
      while (seen.length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
    } finally {
      watcher?.close();
    }
    expect(batches.some((b) => b.structural)).toBe(true);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toEqual({ path: 'docs/a.md', exists: false }); // the old path was re-read (and is gone) instead of being left on screen
  });
});
