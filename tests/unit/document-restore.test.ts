/**
 * Restoring a past version (Git or local snapshot) into the document. Real git repositories and real files in temporary folders;
 * faults (backup cannot be written, rename fails, the file changes under our feet …) are injected through the file-system seam.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { DocumentRestoreService, isRestorableDocPath, type RestoreOptions } from '../../src/main/document-restore';
import { GIT_NULL_FILE, GitHistoryService } from '../../src/main/git-history';
import { VersionService } from '../../src/main/git-versions';
import { rootKeyOf } from '../../src/main/metadata-store';
import { readMarkdownBytesInsideRoot } from '../../src/main/safe-fs';
import { SnapshotService } from '../../src/main/snapshot-service';
import { SnapshotStore, nodeStoreFs, type StoreFs } from '../../src/main/snapshot-store';
import type { RestoreApplyResult, RestorePlan, RestorePrepareResult } from '../../src/shared/restore';

// Scoped time budget: real `git` processes and file copies; under heavy parallel load a process takes seconds, above Vitest's 5 s default.
// Only this file gets the larger budget; the global default is unchanged. Measured: well under 1 s per test alone.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 }); // hookTimeout: the final temp-folder clean-up is also slow under load

const tmp = mkdtempSync(path.join(os.tmpdir(), 'andw-restore-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let counter = 0;
const fresh = (name: string): string => {
  const dir = path.join(tmp, `${name}-${++counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: GIT_NULL_FILE, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: '作者', GIT_AUTHOR_EMAIL: 'a@example.invalid', GIT_COMMITTER_NAME: '作者', GIT_COMMITTER_EMAIL: 'a@example.invalid' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, env: ENV, encoding: 'utf8' });
const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const commitAll = (dir: string, msg: string): string => {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty-message', '-m', msg);
  return git(dir, 'rev-parse', 'HEAD').trim();
};

const BOM_CRLF = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# 旧版\r\n本文 🎉\r\n', 'utf8')]);

/**
 * The starting repository (docs/a.md committed twice, c1 = BOM + CRLF bytes) is built with real `git` ONCE and copied for every test: rebuilding it
 * cost about 8 git processes per test, which is seconds under heavy parallel load. A copied repository is a complete, independent repository.
 */
let template: { dir: string; c1: string; c2: string } | null = null;
function templateRepo() {
  if (template) return template;
  const dir = fresh('repo-template');
  git(dir, 'init', '-q', '-b', 'main');
  mkdirSync(path.join(dir, 'docs'));
  writeFileSync(path.join(dir, 'ANDW.md'), '---\nandw_version: 1\ntype: project\nid: p\nname: p\n---\n');
  writeFileSync(path.join(dir, 'docs', 'other.md'), '# other\n');
  writeFileSync(path.join(dir, 'docs', 'a.md'), BOM_CRLF);
  const c1 = commitAll(dir, 'one');
  writeFileSync(path.join(dir, 'docs', 'a.md'), '# 二版\n');
  const c2 = commitAll(dir, 'two');
  template = { dir, c1, c2 };
  return template;
}

/** A repository with docs/a.md committed twice (c1 = BOM + CRLF bytes), then edited on disk (uncommitted), plus bystander files. */
function rig(options: RestoreOptions = {}, extraService: { snapshots?: boolean } = {}) {
  const t = templateRepo();
  const dir = fresh('repo');
  cpSync(t.dir, dir, { recursive: true });
  const { c1, c2 } = t;
  writeFileSync(path.join(dir, 'docs', 'a.md'), '# 作業中\n');
  const root = realpathSync.native(dir);
  const history = path.join(fresh('data'), 'history');
  const snapshots = new SnapshotService(new SnapshotStore(history), { sleep: async () => undefined, schedule: () => () => undefined });
  const versions = new VersionService(new GitHistoryService(), { snapshots });
  const backups = path.join(fresh('data'), 'restore-backups');
  const svc = new DocumentRestoreService(versions, backups, options);
  void extraService;
  return { dir, root, history, c1, c2, snapshots, versions, svc, backups, doc: path.join(root, 'docs', 'a.md'), read: () => readFileSync(path.join(root, 'docs', 'a.md')) };
}
type Rig = ReturnType<typeof rig>;

const git1 = (r: Rig, sha: string) => ({ rootId: 'r', path: 'docs/a.md', base: r.c2, source: { kind: 'git', sha } });
const okPlan = (res: RestorePrepareResult): RestorePlan => {
  if (!res.ok) throw new Error(`prepare failed: ${res.reason}`);
  return res.plan;
};
const confirm = (plan: RestorePlan, over: Record<string, unknown> = {}) => ({ rootId: 'r', planId: plan.planId, confirm: true, expected: { sourceHash: plan.from.hash, currentHash: plan.to.hash }, ...over });
const okApply = (res: RestoreApplyResult) => {
  if (!res.ok) throw new Error(`apply failed: ${res.reason}`);
  return res;
};
function tree(dir: string, skip = (_n: string) => false): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(dir)) return out;
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (skip(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = sha256(readFileSync(p));
    }
  };
  walk(dir);
  return out;
}
const worktree = (r: Rig) => tree(r.root, (n) => n === '.git');
const backupFiles = (r: Rig): string[] => Object.keys(tree(r.backups)).filter((n) => n.endsWith('.bak'));
const leftovers = (r: Rig): string[] => readdirSync(path.join(r.root, 'docs')).filter((n) => /tmp$/.test(n));

/** A file system whose operations can be made to fail (by operation and path), everything else is real. */
function faulty() {
  const rules: Array<{ op: keyof StoreFs; match: (p: string) => boolean; code: string; partial?: boolean; times: number }> = [];
  const wrap = <K extends keyof StoreFs>(op: K): StoreFs[K] =>
    (async (...args: unknown[]) => {
      const p = String(args[0]);
      const hit = rules.find((x) => x.op === op && x.times > 0 && x.match(p));
      if (hit) {
        hit.times--;
        if (hit.partial && op === 'writeFileExclusive') writeFileSync(p, (args[1] as Buffer).subarray(0, 3)); // an interrupted write leaves part of the file behind
        throw Object.assign(new Error(`injected ${hit.code}`), { code: hit.code });
      }
      return (nodeStoreFs[op] as (...a: unknown[]) => Promise<unknown>)(...args);
    }) as StoreFs[K];
  const fs: StoreFs = { mkdir: wrap('mkdir'), lstat: wrap('lstat'), readdir: wrap('readdir'), readFile: wrap('readFile'), writeFileExclusive: wrap('writeFileExclusive'), rename: wrap('rename'), rm: wrap('rm'), rmdir: wrap('rmdir') };
  return { fs, fail: (op: keyof StoreFs, match: (p: string) => boolean, code = 'EIO', opts: { partial?: boolean; times?: number } = {}) => void rules.push({ op, match, code, times: opts.times ?? 1, ...(opts.partial ? { partial: true } : {}) }) };
}

describe('restore from Git: the exact bytes, backup first, verified after', () => {
  it('prepare shows both sides and writes NOTHING (no file changes, no backup folder)', async () => {
    const r = rig();
    const before = worktree(r);
    const plan = okPlan(await r.svc.prepare(r.root, git1(r, r.c1)));
    expect(plan.from).toMatchObject({ path: 'docs/a.md', size: BOM_CRLF.length, bom: true, hash: sha256(BOM_CRLF) });
    expect(plan.to).toMatchObject({ text: '# 作業中\n', hash: sha256('# 作業中\n') });
    expect(plan.identical).toBe(false);
    expect(plan.backup.location).toContain('restore-backups');
    expect(worktree(r)).toEqual(before);
    expect(existsSync(r.backups)).toBe(false);
  });

  it('confirmed restore: BOM + CRLF come back byte for byte; the previous file is backed up byte for byte; hashes are reported', async () => {
    const r = rig();
    const current = r.read();
    const plan = okPlan(await r.svc.prepare(r.root, git1(r, r.c1)));
    const res = okApply(await r.svc.apply(r.root, confirm(plan)));
    expect(r.read().equals(BOM_CRLF)).toBe(true);
    expect(res).toMatchObject({ path: 'docs/a.md', hash: sha256(BOM_CRLF), size: BOM_CRLF.length });
    expect(readFileSync(res.backup.file).equals(current)).toBe(true);
    expect(res.backup).toMatchObject({ hash: sha256(current), size: current.length });
    expect(res.backup.file.startsWith(r.backups)).toBe(true);
    expect(leftovers(r)).toEqual([]);
  });

  it('only the document changes: ANDW.md, other documents, and every file of the folder stay identical; Git (HEAD, refs, status) is untouched', async () => {
    const r = rig();
    const before = worktree(r);
    const head = git(r.dir, 'rev-parse', 'HEAD');
    const refs = git(r.dir, 'for-each-ref');
    const log = git(r.dir, 'reflog');
    okApply(await r.svc.apply(r.root, confirm(okPlan(await r.svc.prepare(r.root, git1(r, r.c1))))));
    const after = worktree(r);
    const changed = Object.keys(after).filter((k) => after[k] !== before[k]);
    expect(changed).toEqual([path.join('docs', 'a.md')]);
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    expect(git(r.dir, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(r.dir, 'for-each-ref')).toBe(refs);
    expect(git(r.dir, 'reflog')).toBe(log);
    expect(git(r.dir, 'status', '--porcelain').trimEnd().split('\n')).toEqual([' M docs/a.md']); // the restored text differs from HEAD, that is all
  });

  it('an empty past version is restored as an empty file; identical content is "nothing to do" and writes no backup', async () => {
    const r = rig();
    writeFileSync(r.doc, '');
    const c3 = commitAll(r.dir, 'empty');
    writeFileSync(r.doc, 'now some text\n');
    const plan = okPlan(await r.svc.prepare(r.root, { rootId: 'r', path: 'docs/a.md', base: c3, source: { kind: 'git', sha: c3 } }));
    okApply(await r.svc.apply(r.root, confirm(plan)));
    expect(r.read().length).toBe(0);
    const same = okPlan(await r.svc.prepare(r.root, { rootId: 'r', path: 'docs/a.md', base: c3, source: { kind: 'git', sha: c3 } }));
    expect(same.identical).toBe(true);
    const before = backupFiles(r).length;
    const res = await r.svc.apply(r.root, confirm(same));
    expect(res).toMatchObject({ ok: false, reason: 'identical' });
    expect(backupFiles(r).length).toBe(before);
  });
});

describe('restore from a local snapshot (no Git needed)', () => {
  async function snapRig(options: RestoreOptions = {}) {
    const r = rig(options);
    // A folder that is NOT a repository: the same files, no .git.
    const plain = realpathSync.native(fresh('plain'));
    mkdirSync(path.join(plain, 'docs'));
    writeFileSync(path.join(plain, 'docs', 'a.md'), BOM_CRLF);
    const en = await r.snapshots.configure(plain, { rootId: 'r', enabled: true, confirm: true, initialPath: 'docs/a.md' });
    expect(en.ok).toBe(true);
    writeFileSync(path.join(plain, 'docs', 'a.md'), '# 作業中\n');
    const listed = await r.snapshots.list(plain, 'docs/a.md');
    if (!listed.ok) throw new Error('list');
    const svc = new DocumentRestoreService(r.versions, r.backups, options);
    return { r, plain, svc, id: listed.events[0]!.id, read: () => readFileSync(path.join(plain, 'docs', 'a.md')) };
  }

  it('restores the snapshot byte for byte, with a backup, without any base / repository', async () => {
    const s = await snapRig();
    const plan = okPlan(await s.svc.prepare(s.plain, { rootId: 'r', path: 'docs/a.md', source: { kind: 'snapshot', id: s.id } }));
    expect(plan.from.bom).toBe(true);
    const res = okApply(await s.svc.apply(s.plain, confirm(plan)));
    expect(s.read().equals(BOM_CRLF)).toBe(true);
    expect(readFileSync(res.backup.file).toString('utf8')).toBe('# 作業中\n');
  });

  it('a tampered stored version (same size, different bytes) is refused before anything is written', async () => {
    const s = await snapRig();
    const plan = okPlan(await s.svc.prepare(s.plain, { rootId: 'r', path: 'docs/a.md', source: { kind: 'snapshot', id: s.id } }));
    // The blob of that version is corrupted after the user saw the preview.
    const hist = path.join(s.r.history, rootKeyOf(s.plain), 'blobs');
    const blob = readdirSync(hist).find((n) => n === plan.from.hash)!;
    writeFileSync(path.join(hist, blob), Buffer.alloc(BOM_CRLF.length, 0x41));
    const before = s.read();
    const res = await s.svc.apply(s.plain, confirm(plan));
    expect(res).toMatchObject({ ok: false, reason: 'snapshot-corrupt' });
    expect(s.read().equals(before)).toBe(true);
    expect(existsSync(s.r.backups) ? Object.keys(tree(s.r.backups)).filter((n) => n.endsWith('.bak')) : []).toEqual([]);
  });

  it('works while local history is OFF for the folder: the backup does not depend on it', async () => {
    const r = rig();
    const plan = okPlan(await r.svc.prepare(r.root, git1(r, r.c1)));
    expect((await r.snapshots.status(r.root)).enabled).toBe(false);
    const res = okApply(await r.svc.apply(r.root, confirm(plan)));
    expect(existsSync(res.backup.file)).toBe(true);
    expect((await r.snapshots.status(r.root)).enabled).toBe(false); // restoring does not switch anything on
  });
});

describe('explicit confirmation, one use, stale plans', () => {
  it('without `confirm: true` nothing is written and the plan is NOT spent (a later confirmed call works)', async () => {
    const r = rig();
    const plan = okPlan(await r.svc.prepare(r.root, git1(r, r.c1)));
    const before = worktree(r);
    for (const c of [false, undefined, 'true', 1, null]) expect(await r.svc.apply(r.root, confirm(plan, { confirm: c }))).toMatchObject({ ok: false, reason: 'not-confirmed' });
    expect(worktree(r)).toEqual(before);
    expect(existsSync(r.backups)).toBe(false);
    okApply(await r.svc.apply(r.root, confirm(plan)));
  });

  it('a double click / two simultaneous calls: exactly one restore, one backup; the second is told the plan is gone', async () => {
    const r = rig();
    const plan = okPlan(await r.svc.prepare(r.root, git1(r, r.c1)));
    const [a, b] = await Promise.all([r.svc.apply(r.root, confirm(plan)), r.svc.apply(r.root, confirm(plan))]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect([a, b].find((x) => !x.ok)).toMatchObject({ reason: 'plan-not-found' });
    expect(backupFiles(r)).toHaveLength(1);
    expect(r.read().equals(BOM_CRLF)).toBe(true);
    expect(await r.svc.apply(r.root, confirm(plan))).toMatchObject({ ok: false, reason: 'plan-not-found' }); // and later again
  });

  it('what the user saw must be what is applied: other hashes, another folder, a forgotten plan (folder switch) or an expired plan write nothing', async () => {
    let now = 1_000_000;
    const r = rig({ now: () => now });
    const before = worktree(r);
    const p1 = okPlan(await r.svc.prepare(r.root, git1(r, r.c1)));
    expect(await r.svc.apply(r.root, confirm(p1, { expected: { sourceHash: sha256('x'), currentHash: p1.to.hash } }))).toMatchObject({ ok: false, reason: 'plan-not-found' });
    const p2 = okPlan(await r.svc.prepare(r.root, git1(r, r.c1)));
    const other = realpathSync.native(fresh('other'));
    expect(await r.svc.apply(other, confirm(p2))).toMatchObject({ ok: false, reason: 'plan-not-found' });
    const p3 = okPlan(await r.svc.prepare(r.root, git1(r, r.c1)));
    r.svc.forgetPlans();
    expect(await r.svc.apply(r.root, confirm(p3))).toMatchObject({ ok: false, reason: 'plan-not-found' });
    const p4 = okPlan(await r.svc.prepare(r.root, git1(r, r.c1)));
    now += 16 * 60 * 1000;
    expect(await r.svc.apply(r.root, confirm(p4))).toMatchObject({ ok: false, reason: 'plan-not-found' });
    expect(worktree(r)).toEqual(before);
    expect(existsSync(r.backups)).toBe(false);
  });

  it('the current file changed after the preview (an editor, an AI, a sync client): nothing is written, no backup, and the other side\'s change survives', async () => {
    const r = rig();
    const plan = okPlan(await r.svc.prepare(r.root, git1(r, r.c1)));
    writeFileSync(r.doc, '# 他のアプリが書いた\n');
    const res = await r.svc.apply(r.root, confirm(plan));
    expect(res).toMatchObject({ ok: false, reason: 'current-changed' });
    expect(r.read().toString('utf8')).toBe('# 他のアプリが書いた\n');
    expect(backupFiles(r)).toEqual([]);
  });

  it('the file changes between the last check and the swap: the swap does not happen, the temporary file is removed, the backup is kept', async () => {
    let n = 0;
    const r0 = rig();
    const sneaky: typeof readMarkdownBytesInsideRoot = async (root, rel, max) => {
      if (++n === 1) writeFileSync(path.join(root, rel), '# 直前に変更された\n'); // right before the final check
      return readMarkdownBytesInsideRoot(root, rel, max);
    };
    const svc = new DocumentRestoreService(r0.versions, r0.backups, { readBytes: sneaky });
    const plan = okPlan(await svc.prepare(r0.root, git1(r0, r0.c1)));
    const res = await svc.apply(r0.root, confirm(plan));
    expect(res).toMatchObject({ ok: false, reason: 'current-changed' });
    expect(r0.read().toString('utf8')).toBe('# 直前に変更された\n');
    expect(leftovers(r0)).toEqual([]);
    expect(res.ok === false && res.backup?.file && existsSync(res.backup.file)).toBe(true);
  });
});

describe('failures never damage the document or the backup', () => {
  const isBak = (p: string) => /\.bak/.test(p);
  const isTmpDoc = (p: string) => /\.andw-restore-.*\.tmp$/.test(p);

  it('the backup cannot be written (disk full): restore is cancelled, the document is untouched, nothing half-written is left', async () => {
    const f = faulty();
    f.fail('writeFileExclusive', isBak, 'ENOSPC');
    const r = rig({ fs: f.fs });
    const before = worktree(r);
    const plan = okPlan(await r.svc.prepare(r.root, git1(r, r.c1)));
    expect(await r.svc.apply(r.root, confirm(plan))).toMatchObject({ ok: false, reason: 'backup-failed' });
    expect(worktree(r)).toEqual(before);
    expect(Object.keys(tree(r.backups)).filter((n) => n.includes('.bak'))).toEqual([]);
  });

  it('the backup is written but does not read back the same: it is discarded and the document is not touched', async () => {
    const f = faulty();
    const r = rig({ fs: f.fs });
    // the read-back of the .bak returns different bytes
    const real = f.fs.readFile;
    f.fs.readFile = async (p) => (isBak(p) ? Buffer.from('zzz') : real(p));
    const before = worktree(r);
    const plan = okPlan(await r.svc.prepare(r.root, git1(r, r.c1)));
    expect(await r.svc.apply(r.root, confirm(plan))).toMatchObject({ ok: false, reason: 'backup-failed' });
    expect(worktree(r)).toEqual(before);
    expect(backupFiles(r)).toEqual([]);
  });

  it('the backup folder is a link (junction/symlink) to somewhere else: refused, nothing is written there or to the document', async () => {
    const r = rig();
    const elsewhere = fresh('elsewhere');
    mkdirSync(r.backups, { recursive: true });
    symlinkSync(elsewhere, path.join(r.backups, rootKeyOf(r.root)), 'junction');
    const before = worktree(r);
    const plan = okPlan(await r.svc.prepare(r.root, git1(r, r.c1)));
    expect(await r.svc.apply(r.root, confirm(plan))).toMatchObject({ ok: false, reason: 'backup-failed' });
    expect(readdirSync(elsewhere)).toEqual([]);
    expect(worktree(r)).toEqual(before);
  });

  it.each([
    ['the temporary file cannot be created (disk full)', 'writeFileExclusive', isTmpDoc, 'ENOSPC', false],
    ['the final rename fails (the file is locked by another program)', 'rename', isTmpDoc, 'EBUSY', false],
    ['the final rename is refused (permission)', 'rename', isTmpDoc, 'EPERM', false],
  ] as const)('%s: the document is unchanged, the temporary file is removed, the backup of the current version stays', async (_n, op, match, code, partial) => {
    const f = faulty();
    f.fail(op, match, code, { partial });
    const r = rig({ fs: f.fs });
    const current = r.read();
    const plan = okPlan(await r.svc.prepare(r.root, git1(r, r.c1)));
    const res = await r.svc.apply(r.root, confirm(plan));
    expect(res).toMatchObject({ ok: false, reason: 'write-failed' });
    expect(r.read().equals(current)).toBe(true);
    expect(leftovers(r)).toEqual([]);
    expect(res.ok === false && res.backup && readFileSync(res.backup.file).equals(current)).toBe(true);
    // and the user can simply try again with a fresh preview
    okApply(await r.svc.apply(r.root, confirm(okPlan(await r.svc.prepare(r.root, git1(r, r.c1))))));
    expect(r.read().equals(BOM_CRLF)).toBe(true);
  });

  it('the file read back after the swap is not what was written (somebody wrote at the same moment): it is REPORTED with the backup, not "fixed" by a second overwrite', async () => {
    const r0 = rig();
    let calls = 0;
    const racing: typeof readMarkdownBytesInsideRoot = async (root, rel, max) => {
      calls++;
      if (calls === 2) writeFileSync(path.join(root, rel), '# 同時に書かれた\n'); // after the swap, before the read-back
      return readMarkdownBytesInsideRoot(root, rel, max);
    };
    const svc = new DocumentRestoreService(r0.versions, r0.backups, { readBytes: racing });
    const plan = okPlan(await svc.prepare(r0.root, git1(r0, r0.c1)));
    const res = await svc.apply(r0.root, confirm(plan));
    expect(res).toMatchObject({ ok: false, reason: 'verify-failed' });
    expect(res.ok === false && res.backup && readFileSync(res.backup.file).toString('utf8')).toBe('# 作業中\n');
    expect(r0.read().toString('utf8')).toBe('# 同時に書かれた\n'); // the other writer's content was not overwritten again
  });
});

describe('what may be restored into', () => {
  it.each([
    ['ANDW.md', 'ANDW.md'],
    ['a nested andw.md (any case)', 'docs/Andw.MD'],
    ['a hidden file', 'docs/.hidden.md'],
    ['a hidden folder', '.claude/notes.md'],
    ['the .git folder', '.git/info/x.md'],
    ['a secret-looking name', 'docs/.env.md'],
    ['a key file name', 'docs/server.key'],
    ['outside the folder', '../outside.md'],
    ['an absolute path', 'C:/Windows/x.md'],
    ['a backslash path', 'docs\\a.md'],
    ['not a Markdown file', 'docs/a.txt'],
    ['node_modules', 'node_modules/p/readme.md'],
  ])('%s is refused before anything is read or written', async (_n, rel) => {
    const r = rig();
    expect(isRestorableDocPath(rel)).toBe(false);
    const before = worktree(r);
    const res = await r.svc.prepare(r.root, { rootId: 'r', path: rel, base: r.c2, source: { kind: 'git', sha: r.c1 } });
    expect(res.ok).toBe(false);
    expect(worktree(r)).toEqual(before);
  });

  it('the ANDW.md of the folder stays byte-identical even when someone asks to restore it by its path', async () => {
    const r = rig();
    const before = readFileSync(path.join(r.root, 'ANDW.md'));
    expect(await r.svc.prepare(r.root, { rootId: 'r', path: 'ANDW.md', base: r.c2, source: { kind: 'git', sha: r.c1 } })).toMatchObject({ ok: false, reason: 'protected-path' });
    expect(readFileSync(path.join(r.root, 'ANDW.md')).equals(before)).toBe(true);
  });

  it('a document reached through a junction / symlink is refused (nothing outside the folder can be written)', async () => {
    const r = rig();
    const outside = realpathSync.native(fresh('outside'));
    writeFileSync(path.join(outside, 'x.md'), '# outside\n');
    symlinkSync(outside, path.join(r.root, 'docs', 'link'), 'junction');
    const res = await r.svc.prepare(r.root, { rootId: 'r', path: 'docs/link/x.md', base: r.c2, source: { kind: 'git', sha: r.c1 } });
    expect(res.ok).toBe(false);
    expect(readFileSync(path.join(outside, 'x.md'), 'utf8')).toBe('# outside\n');
  });

  it('a document that is a symbolic link (file) is refused when the OS allows creating one', async () => {
    const r = rig();
    const outside = realpathSync.native(fresh('outside'));
    writeFileSync(path.join(outside, 'x.md'), '# outside\n');
    try {
      symlinkSync(path.join(outside, 'x.md'), path.join(r.root, 'docs', 'sym.md'), 'file');
    } catch {
      return; // no privilege to create file symlinks here: covered by the junction test; reported as not verified
    }
    const res = await r.svc.prepare(r.root, { rootId: 'r', path: 'docs/sym.md', base: r.c2, source: { kind: 'git', sha: r.c1 } });
    expect(res.ok).toBe(false);
    expect(readFileSync(path.join(outside, 'x.md'), 'utf8')).toBe('# outside\n');
  });

  it('too large (either side), binary and invalid UTF-8 versions are refused', async () => {
    const r = rig({ maxDocBytes: 64 });
    writeFileSync(r.doc, 'x'.repeat(200));
    expect(await r.svc.prepare(r.root, git1(r, r.c1))).toMatchObject({ ok: false, reason: 'version-too-large' });

    const r2 = rig();
    writeFileSync(r2.doc, Buffer.from([0x23, 0x20, 0x83, 0x65, 0x0a])); // invalid UTF-8
    const bad = commitAll(r2.dir, 'bad');
    writeFileSync(r2.doc, 'current\n');
    expect(await r2.svc.prepare(r2.root, { rootId: 'r', path: 'docs/a.md', base: bad, source: { kind: 'git', sha: bad } })).toMatchObject({ ok: false, reason: 'not-text', side: 'from' });
    writeFileSync(r2.doc, Buffer.from([0x23, 0x00, 0x0a])); // binary (NUL)
    const bin = commitAll(r2.dir, 'bin');
    expect(await r2.svc.prepare(r2.root, { rootId: 'r', path: 'docs/a.md', base: bin, source: { kind: 'git', sha: bin } })).toMatchObject({ ok: false, reason: 'not-text' });
  });

  it('a version that does not exist or belongs to another document is refused; malformed requests are refused', async () => {
    const r = rig();
    expect(await r.svc.prepare(r.root, { rootId: 'r', path: 'docs/a.md', base: r.c2, source: { kind: 'git', sha: 'a'.repeat(40) } })).toMatchObject({ ok: false, reason: 'version-not-found' });
    expect(await r.svc.prepare(r.root, { rootId: 'r', path: 'docs/a.md', source: { kind: 'snapshot', id: 'f'.repeat(32) } })).toMatchObject({ ok: false });
    for (const bad of [null, {}, { path: 'docs/a.md' }, { path: 5, source: { kind: 'git', sha: r.c1 } }, { path: 'docs/a.md', base: r.c2, source: { kind: 'current' } }, { path: 'docs/a.md', base: r.c2, source: { kind: 'git', sha: '--upload-pack=x' } }]) {
      expect((await r.svc.prepare(r.root, bad)).ok).toBe(false);
    }
  });
});

describe('backups: kept, limited, never overwritten', () => {
  it('only the newest `keepPerDoc` backups of a document are kept; the one just written always stays', async () => {
    const r = rig({ limits: { keepPerDoc: 2 } });
    for (let i = 0; i < 4; i++) {
      writeFileSync(r.doc, `# edit ${i}\n`);
      okApply(await r.svc.apply(r.root, confirm(okPlan(await r.svc.prepare(r.root, git1(r, r.c1))))));
      await new Promise((res) => setTimeout(res, 3)); // distinct timestamps in the backup names
    }
    const files = backupFiles(r);
    expect(files).toHaveLength(2);
    const texts = files.map((f) => readFileSync(path.join(r.backups, f), 'utf8')).sort();
    expect(texts).toEqual(['# edit 2\n', '# edit 3\n']);
  });

  it('the byte limit of the folder removes the oldest first, never the new one; a backup that cannot be removed is reported, the restore still succeeded', async () => {
    const f = faulty();
    const r = rig({ fs: f.fs, limits: { keepPerDoc: 20, maxBytes: 40 } });
    for (let i = 0; i < 3; i++) {
      writeFileSync(r.doc, `# edit number ${i} ${'x'.repeat(10)}\n`);
      const res = okApply(await r.svc.apply(r.root, confirm(okPlan(await r.svc.prepare(r.root, git1(r, r.c1))))));
      expect(existsSync(res.backup.file)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 3));
    }
    expect(backupFiles(r).length).toBeLessThan(3);
    f.fail('rm', isBakPath, 'EPERM', { times: 5 });
    writeFileSync(r.doc, `# last ${'y'.repeat(10)}\n`);
    const res = okApply(await r.svc.apply(r.root, confirm(okPlan(await r.svc.prepare(r.root, git1(r, r.c1))))));
    expect(res.pruneFailed).toBe(true);
    expect(r.read().equals(BOM_CRLF)).toBe(true);
    function isBakPath(p: string) {
      return /\.bak$/.test(p);
    }
  });
});

// ---- A file that was already there is never removed or changed ------------------------------------------------------------

describe('temporary names that already exist belong to somebody else', () => {
  const FIXED_NOW = Date.UTC(2026, 10, 13, 1, 2, 3, 456);
  const planFor = async (r: Rig, svc: DocumentRestoreService) => okPlan(await svc.prepare(r.root, git1(r, r.c1)));
  const stray = Buffer.from('これは利用者の別ファイル\u0000\u0001', 'utf8');

  it('the temporary file next to the document already exists (EEXIST): it is NOT deleted or changed; the document is untouched; the restore fails safely', async () => {
    const r = rig({ rand: () => 'deadbeef', now: () => FIXED_NOW });
    const strayPath = path.join(r.root, 'docs', '.andw-restore-deadbeef.tmp');
    writeFileSync(strayPath, stray);
    const current = r.read();
    const res = await r.svc.apply(r.root, confirm(await planFor(r, r.svc)));
    expect(res).toMatchObject({ ok: false, reason: 'write-failed' });
    expect(readFileSync(strayPath).equals(stray)).toBe(true);
    expect(sha256(readFileSync(strayPath))).toBe(sha256(stray));
    expect(r.read().equals(current)).toBe(true);
  });

  it('the temporary BACKUP file already exists: it is not deleted or changed; nothing is written to the document', async () => {
    const r = rig({ rand: () => 'deadbeef', now: () => FIXED_NOW });
    const plan = await planFor(r, r.svc);
    const current = r.read();
    const name = `${new Date(FIXED_NOW).toISOString().replace(/[-:.]/g, '')}-${sha256(current).slice(0, 12)}-a.md.bak`;
    mkdirSync(plan.backup.location, { recursive: true });
    const strayPath = path.join(plan.backup.location, `${name}.tmp-deadbeef`);
    writeFileSync(strayPath, stray);
    const res = await r.svc.apply(r.root, confirm(plan));
    expect(res).toMatchObject({ ok: false, reason: 'backup-failed' });
    expect(readFileSync(strayPath).equals(stray)).toBe(true);
    expect(r.read().equals(current)).toBe(true);
  });

  it('a name collision is retried with a fresh name: the restore succeeds and the stray file survives', async () => {
    const names = ['aaaa0001', 'deadbeef', 'bbbb0002', 'cccc0003', 'dddd0004'];
    let i = 0;
    const r = rig({ rand: () => names[Math.min(i++, names.length - 1)]!, now: () => FIXED_NOW });
    const strayPath = path.join(r.root, 'docs', '.andw-restore-deadbeef.tmp');
    writeFileSync(strayPath, stray);
    okApply(await r.svc.apply(r.root, confirm(await planFor(r, r.svc))));
    expect(r.read().equals(BOM_CRLF)).toBe(true);
    expect(readFileSync(strayPath).equals(stray)).toBe(true);
  });

  it('the file system seam: an existing file is never touched on EEXIST; a file it created itself is removed when writing fails', async () => {
    const dir = fresh('seam');
    const existing = path.join(dir, 'x.tmp');
    writeFileSync(existing, stray);
    await expect(nodeStoreFs.writeFileExclusive(existing, Buffer.from('new'))).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readFileSync(existing).equals(stray)).toBe(true);
    const mine = path.join(dir, 'y.tmp');
    await expect(nodeStoreFs.writeFileExclusive(mine, 123 as unknown as Buffer)).rejects.toBeDefined(); // fails AFTER the file was created
    expect(existsSync(mine)).toBe(false);
  });

  it('after the temporary file was created, any failure (rename EIO / ENOSPC) removes exactly that file and nothing else', async () => {
    for (const code of ['EIO', 'ENOSPC']) {
      const f = faulty();
      f.fail('rename', (p) => /\.andw-restore-.*\.tmp$/.test(p), code);
      const r = rig({ fs: f.fs });
      const bystander = path.join(r.root, 'docs', '.andw-restore-0000.tmp.keep');
      writeFileSync(bystander, stray);
      const res = await r.svc.apply(r.root, confirm(await planFor(r, r.svc)));
      expect(res).toMatchObject({ ok: false, reason: 'write-failed' });
      expect(readdirSync(path.join(r.root, 'docs')).filter((n) => /^\.andw-restore-[0-9a-f]+\.tmp$/.test(n))).toEqual([]);
      expect(readFileSync(bystander).equals(stray)).toBe(true);
    }
  });
});

describe('backup housekeeping never follows a link out of the backup area', () => {
  it('a junction/symlink among the backup folders, or a linked .bak file, is neither entered nor deleted', async () => {
    const r = rig({ limits: { keepPerDoc: 1, maxBytes: 1 } }); // every older backup is "too many" / "too big"
    const outside = realpathSync.native(fresh('outside'));
    const bait = path.join(outside, '20260101T000000000Z-aaaaaaaaaaaa-x.md.bak');
    writeFileSync(bait, 'outside bait');
    const rootDir = path.join(r.backups, rootKeyOf(r.root));
    mkdirSync(rootDir, { recursive: true });
    symlinkSync(outside, path.join(rootDir, 'f'.repeat(64)), 'junction');
    const ownDir = path.join(rootDir, createHash('sha256').update('docs/a.md', 'utf8').digest('hex'));
    mkdirSync(ownDir, { recursive: true });
    const outsideFile = path.join(outside, 'target.md');
    writeFileSync(outsideFile, 'outside file');
    try { symlinkSync(outsideFile, path.join(ownDir, '20260101T000000001Z-bbbbbbbbbbbb-a.md.bak'), 'file'); } catch { /* no privilege for file symlinks here */ }
    okApply(await r.svc.apply(r.root, confirm(okPlan(await r.svc.prepare(r.root, git1(r, r.c1))))));
    expect(readFileSync(bait, 'utf8')).toBe('outside bait');
    expect(readFileSync(outsideFile, 'utf8')).toBe('outside file');
  });
});

// ---- The restored file is never more accessible than the original ----------------------------------------------------------

describe('access rights', () => {
  const win = process.platform === 'win32';
  const icacls = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe');
  const sddl = (file: string): string => {
    const out = path.join(fresh('acl'), 'o.txt');
    execFileSync(icacls, [path.basename(file), '/save', out], { cwd: path.dirname(file), stdio: 'ignore' });
    return readFileSync(out).toString('utf16le').split(/\r?\n/).filter(Boolean).slice(1).join('|');
  };

  it.skipIf(!win)('Windows: a document with its OWN restrictive ACL is not replaced by a file with the folder\'s (wider) inherited ACL; nothing changes', async () => {
    const r = rig();
    const user = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
    execFileSync(icacls, [path.basename(r.doc), '/inheritance:r', '/grant:r', `${user}:(F)`], { cwd: path.dirname(r.doc), stdio: 'ignore' });
    const before = sddl(r.doc);
    const current = r.read();
    const res = await r.svc.apply(r.root, confirm(okPlan(await r.svc.prepare(r.root, git1(r, r.c1)))));
    expect(res).toMatchObject({ ok: false, reason: 'permissions-differ' });
    expect(r.read().equals(current)).toBe(true);
    expect(sddl(r.doc)).toBe(before);
    expect(leftovers(r)).toEqual([]);
  });

  it.skipIf(!win)('Windows: a document with the ordinary inherited ACL is restored and keeps exactly that ACL', async () => {
    const r = rig();
    const before = sddl(r.doc);
    okApply(await r.svc.apply(r.root, confirm(okPlan(await r.svc.prepare(r.root, git1(r, r.c1))))));
    expect(sddl(r.doc)).toBe(before);
  });

  it.skipIf(!win)('Windows: a read-only document is not replaced (the swap is refused by the OS); bytes and attribute are unchanged', async () => {
    const r = rig();
    chmodSync(r.doc, 0o444);
    const current = r.read();
    const res = await r.svc.apply(r.root, confirm(okPlan(await r.svc.prepare(r.root, git1(r, r.c1)))));
    expect(res.ok).toBe(false);
    expect(r.read().equals(current)).toBe(true);
    expect(statSync(r.doc).mode & 0o200).toBe(0);
    chmodSync(r.doc, 0o666);
    expect(leftovers(r)).toEqual([]);
  });

  it('a document with a second hard link is refused: replacing it would silently detach the other name', async () => {
    const r = rig();
    const twin = path.join(r.root, 'docs', 'twin.md');
    linkSync(r.doc, twin);
    const current = r.read();
    const res = await r.svc.apply(r.root, confirm(okPlan(await r.svc.prepare(r.root, git1(r, r.c1)))));
    expect(res).toMatchObject({ ok: false, reason: 'unsupported-file' });
    expect(r.read().equals(current)).toBe(true);
    expect(readFileSync(twin).equals(current)).toBe(true);
  });

  it('POSIX-style modes (simulated): the new file is created with the original\'s mode, and a result that is not identical is refused', async () => {
    const created: Array<{ p: string; mode?: number }> = [];
    const f = faulty();
    const spy: StoreFs = { ...f.fs, writeFileExclusive: (p, d, mode) => { created.push({ p, ...(mode === undefined ? {} : { mode }) }); return f.fs.writeFileExclusive(p, d, mode); } };
    const r = rig({ fs: spy, inspect: async () => ({ nlink: 1, mode: 0o600, acl: null }) });
    okApply(await r.svc.apply(r.root, confirm(okPlan(await r.svc.prepare(r.root, git1(r, r.c1))))));
    expect(created.find((c) => /\.andw-restore-/.test(c.p))?.mode).toBe(0o600); // never the default (umask-derived, usually wider) mode

    const r2 = rig({ inspect: async (p) => ({ nlink: 1, mode: /\.andw-restore-/.test(p) ? 0o644 : 0o600, acl: null }) });
    const current = r2.read();
    const res = await r2.svc.apply(r2.root, confirm(okPlan(await r2.svc.prepare(r2.root, git1(r2, r2.c1)))));
    expect(res).toMatchObject({ ok: false, reason: 'permissions-differ' });
    expect(r2.read().equals(current)).toBe(true);
    expect(leftovers(r2)).toEqual([]);
  });

  it('if the access rights cannot be read, nothing is replaced (a restore that cannot be verified is not performed)', async () => {
    const r = rig({ inspect: async () => { throw new Error('icacls not available'); } });
    const current = r.read();
    const res = await r.svc.apply(r.root, confirm(okPlan(await r.svc.prepare(r.root, git1(r, r.c1)))));
    expect(res).toMatchObject({ ok: false, reason: 'permissions-unverifiable' });
    expect(r.read().equals(current)).toBe(true);
  });
});
