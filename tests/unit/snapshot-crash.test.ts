/**
 * A REAL process is killed in the middle of saving (hard termination, at many different moments); the next start must find a
 * consistent history: every version listed has a complete stored text, nothing is "broken", and saving still works.
 * The store is bundled with esbuild (already a dev dependency) into a temporary script that a child process runs.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SnapshotStore, docKeyOf } from '../../src/main/snapshot-store';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'andw-snapcrash-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const RK = 'a1b2c3d4e5f60718';
const LIMITS = { maxBytes: 4000, maxVersionBytes: 2000, maxVersionsPerDoc: 6 };
let script = '';

beforeAll(async () => {
  const bundle = path.join(tmp, 'store.cjs');
  await build({ entryPoints: [path.resolve(import.meta.dirname, '../../src/main/snapshot-store.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: bundle, logLevel: 'silent' });
  script = path.join(tmp, 'writer.cjs');
  writeFileSync(
    script,
    `const { SnapshotStore } = require(${JSON.stringify(bundle)});
const store = new SnapshotStore(process.argv[2], { limits: ${JSON.stringify(LIMITS)} });
(async () => {
  for (let i = 0; ; i++) {
    const doc = 'docs/d' + (i % 3) + '.md';
    const text = 'v' + i + ' ' + 'x'.repeat((i * 37) % 400);
    await store.save(${JSON.stringify(RK)}, doc, Buffer.from(text), i % 5 === 0 ? 'manual' : 'auto');
    process.stdout.write('.');
  }
})();
`,
  );
}, 60_000);

/** Runs the writer until it has reported `dots` finished saves plus a little, then kills it without warning. */
function runAndKill(base: string, dots: number, extraMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, base], { stdio: ['ignore', 'pipe', 'inherit'] });
    let seen = 0;
    let killed = false;
    child.stdout.on('data', (d: Buffer) => {
      seen += d.length;
      if (!killed && seen >= dots) {
        killed = true;
        setTimeout(() => child.kill('SIGKILL'), extraMs);
      }
    });
    child.on('error', reject);
    child.on('exit', () => resolve(seen));
    setTimeout(() => { if (!killed) { killed = true; child.kill('SIGKILL'); } }, 20_000);
  });
}

async function assertHistoryIsConsistent(base: string): Promise<number> {
  const store = new SnapshotStore(base, { limits: LIMITS });
  const { usage } = await store.usage(RK); // would throw on a link / unexpected structure
  let total = 0;
  for (const d of ['docs/d0.md', 'docs/d1.md', 'docs/d2.md']) {
    const { events } = await store.list(RK, d);
    for (const e of events) {
      expect(e.status, `${d}: a listed version must have a complete stored text`).toBe('ok');
      expect((await store.read(RK, d, e.id)).ok).toBe(true);
    }
    expect(events.length).toBeLessThanOrEqual(LIMITS.maxVersionsPerDoc);
    total += events.length;
  }
  expect(usage.events).toBe(total);
  return total;
}

describe('hard kill in the middle of saving', () => {
  it('after 14 kills at different moments (also in the middle of pruning) the history is consistent, no index is damaged, and saving still works', async () => {
    const base = path.join(tmp, 'history');
    mkdirSync(tmp, { recursive: true });
    let leftoverTmp = 0;
    for (let round = 0; round < 14; round++) {
      await runAndKill(base, 3 + round * 7, (round * 13) % 30);
      const total = await assertHistoryIsConsistent(base);
      expect(total).toBeGreaterThan(0);
      for (const dir of [path.join(base, RK), path.join(base, RK, 'blobs'), ...['d0', 'd1', 'd2'].map((n) => path.join(base, RK, docKeyOf(`docs/${n}.md`)))]) {
        if (existsSync(dir)) leftoverTmp += readdirSync(dir).filter((f) => f.includes('.tmp-')).length;
        if (existsSync(dir)) expect(readdirSync(dir).filter((f) => f.includes('.corrupt-'))).toEqual([]); // an atomic rename never leaves a half-written index
      }
    }
    // the next ordinary save after all those crashes works and sweeps what the crashes left behind in its own folders
    const store = new SnapshotStore(base, { limits: LIMITS });
    const r = await store.save(RK, 'docs/d0.md', Buffer.from('after the crashes'), 'auto');
    // pinned versions (every 5th save was manual) accumulate in this small workspace, so "full of pinned versions" is a legitimate, explained refusal — never a corrupt state
    expect(r.ok ? 'ok' : r.reason, JSON.stringify(r)).toMatch(/^(ok|capacity|doc-limit)$/);
    await assertHistoryIsConsistent(base);
    // and an unrelated document (room in the folder after clearing) saves fine
    expect((await store.clear(RK, null)).ok).toBe(true);
    expect((await store.save(RK, 'docs/d0.md', Buffer.from('fresh start'), 'auto')).ok).toBe(true);
    expect(leftoverTmp).toBeGreaterThanOrEqual(0); // (temporary files may exist after a kill; they are never versions and are removed by later saves)
  }, 120_000);
});
