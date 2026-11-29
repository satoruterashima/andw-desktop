/**
 * Restores a past version (Git commit or local snapshot) into the Markdown document on disk. No Electron imports.
 *
 * Order of operations (ADR-043). Every step that can fail happens BEFORE the document is touched, except the last rename:
 *   prepare  1. read both sides (raw bytes) through the version readers; 2. remember the plan (hashes) in memory — nothing is written.
 *   apply    1. the plan must exist (one use only) and the user's confirmation must be literally `true`;
 *            2. the source version is read again and must hash like the one shown; the current file is read again and must hash like the one shown;
 *            3. BACKUP of the current bytes into <userData>/restore-backups/…, written atomically and READ BACK + hashed — failure here stops everything;
 *            4. the new bytes are written to a temporary file in the SAME folder (exclusive create, flushed), read back and hashed;
 *            5. the current file is read once more (last check before the swap); changed → temp removed, nothing replaced;
 *            6. rename temp → document (atomic replace on one volume); failure → temp removed, the document is untouched;
 *            7. the document is read back: its SHA-256 must equal the restored version's. Mismatch is REPORTED (no automatic roll-back: a second
 *               overwrite could destroy someone else's concurrent change); the backup of the previous version stays.
 *   8. old backups beyond the limits are removed (best effort; only this module's own `.bak` files, never the one just written).
 * The user's other files, ANDW.md, .git and anything outside the opened folder are never written. Git is only READ (the readers of git-versions.ts).
 */
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { isSafeDocPath, documentIsPlainFile } from './git-history';
import { docKeyOf, nodeStoreFs, type StoreFs } from './snapshot-store';
import { rootKeyOf } from './metadata-store';
import { readMarkdownBytesInsideRoot } from './safe-fs';
import { inspectProtection, sameProtection, type InspectProtection } from './file-protection';
import type { RawVersion, VersionService } from './git-versions';
import { RESTORE_BACKUP_LIMITS, RESTORE_MESSAGES, type RestoreApplyResult, type RestoreBackupInfo, type RestoreFailureReason, type RestorePlan, type RestorePrepareResult, type RestoreSource } from '../shared/restore';
import { DIFF_LIMITS } from '../shared/text-diff';
import { VERSION_MESSAGES, type VersionsUnavailable } from '../shared/versions';
import { GIT_UNAVAILABLE_MESSAGES } from '../shared/git-history';

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const BACKUP_NAME = /^\d{8}T\d{9}Z-[0-9a-f]{12}-[\w.-]{1,40}\.bak$/;
const PLAN_TTL_MS = 15 * 60 * 1000;
const MAX_PLANS = 8;

/** Documents that must never be a restore target, even though they are Markdown inside the folder. */
export function isRestorableDocPath(rel: string): boolean {
  if (!isSafeDocPath(rel)) return false;
  const segments = rel.split('/');
  if (segments.some((s) => s.startsWith('.'))) return false; // hidden files / folders (.git, .claude, .env …)
  return segments[segments.length - 1]!.toLowerCase() !== 'andw.md';
}

const messageOf = (reason: RestoreFailureReason): string =>
  reason in RESTORE_MESSAGES ? RESTORE_MESSAGES[reason as keyof typeof RESTORE_MESSAGES] : reason in VERSION_MESSAGES ? VERSION_MESSAGES[reason as keyof typeof VERSION_MESSAGES] : GIT_UNAVAILABLE_MESSAGES[reason as keyof typeof GIT_UNAVAILABLE_MESSAGES];
const fail = (reason: RestoreFailureReason, extra: { side?: 'from' | 'to'; backup?: RestoreBackupInfo } = {}): { ok: false; reason: RestoreFailureReason; message: string; side?: 'from' | 'to'; backup?: RestoreBackupInfo } => ({ ok: false, reason, message: messageOf(reason), ...extra });

interface StoredPlan {
  rootKey: string;
  realRoot: string;
  path: string;
  base?: string;
  source: RestoreSource;
  sourceHash: string;
  currentHash: string;
  createdAt: number;
}

export interface RestoreOptions {
  /** Test seams. */
  fs?: StoreFs;
  now?: () => number;
  rand?: () => string;
  readBytes?: typeof readMarkdownBytesInsideRoot;
  maxDocBytes?: number;
  /** Test seam: how the access rights of a file are read (default: file-protection.ts). */
  inspect?: InspectProtection;
  limits?: { keepPerDoc?: number; maxBytes?: number };
}

const side = (v: RawVersion) => ({ path: v.path, text: v.text, size: v.size, ...(v.bom ? { bom: true } : {}), hash: sha256(v.bytes) });

export class DocumentRestoreService {
  private readonly plans = new Map<string, StoredPlan>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly fs: StoreFs;
  private readonly now: () => number;
  private readonly rand: () => string;
  private readonly readBytes: typeof readMarkdownBytesInsideRoot;
  private readonly maxDocBytes: number;
  private readonly inspect: InspectProtection;
  private readonly keepPerDoc: number;
  private readonly maxBackupBytes: number;

  constructor(
    private readonly versions: VersionService,
    private readonly backupDir: string,
    options: RestoreOptions = {},
  ) {
    this.fs = options.fs ?? nodeStoreFs;
    this.now = options.now ?? Date.now;
    this.rand = options.rand ?? (() => randomBytes(4).toString('hex'));
    this.readBytes = options.readBytes ?? readMarkdownBytesInsideRoot;
    this.inspect = options.inspect ?? inspectProtection;
    this.maxDocBytes = options.maxDocBytes ?? Math.min(DIFF_LIMITS.maxBytes, RESTORE_BACKUP_LIMITS.maxDocBytes);
    this.keepPerDoc = options.limits?.keepPerDoc ?? RESTORE_BACKUP_LIMITS.keepPerDoc;
    this.maxBackupBytes = options.limits?.maxBytes ?? RESTORE_BACKUP_LIMITS.maxBytes;
  }

  /** Plans belong to the opened folder: a folder switch or close drops them all. */
  forgetPlans(): void {
    this.plans.clear();
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private backupLocation(realRoot: string, rel: string): string {
    return path.join(this.backupDir, rootKeyOf(realRoot), docKeyOf(rel));
  }

  // ---- prepare ------------------------------------------------------------------------------------------------------------------------

  /** Reads both sides and remembers what is about to be confirmed. Writes NOTHING. */
  prepare(realRoot: string, requestIn: unknown): Promise<RestorePrepareResult> {
    return this.exclusive(async () => {
      try {
        const r = requestIn && typeof requestIn === 'object' ? (requestIn as { path?: unknown; base?: unknown; source?: unknown }) : {};
        const source = parseSource(r.source);
        if (typeof r.path !== 'string' || !source) return fail('invalid-request');
        if (!isRestorableDocPath(r.path)) return fail('protected-path');
        if (!(await documentIsPlainFile(realRoot, r.path))) return fail('not-a-document', { side: 'to' });
        const fetched = await this.fetch(realRoot, r.path, r.base, source);
        if (!fetched.ok) return fetched;
        const { from, to } = fetched;
        if (from.size > this.maxDocBytes || to.size > this.maxDocBytes) return fail('version-too-large');
        const f = side(from);
        const t = side(to);
        this.dropExpired();
        while (this.plans.size >= MAX_PLANS) this.plans.delete(this.plans.keys().next().value as string);
        const planId = randomBytes(16).toString('hex');
        this.plans.set(planId, { rootKey: rootKeyOf(realRoot), realRoot, path: r.path, ...(typeof r.base === 'string' ? { base: r.base } : {}), source, sourceHash: f.hash, currentHash: t.hash, createdAt: this.now() });
        const plan: RestorePlan = {
          planId,
          path: r.path,
          source,
          from: f,
          to: t,
          identical: f.hash === t.hash,
          backup: { location: this.backupLocation(realRoot, r.path), keepPerDoc: this.keepPerDoc, maxBytes: this.maxBackupBytes },
        };
        return { ok: true, plan };
      } catch {
        return fail('failed');
      }
    });
  }

  private dropExpired(): void {
    const limit = this.now() - PLAN_TTL_MS;
    for (const [id, p] of this.plans) if (p.createdAt < limit) this.plans.delete(id);
  }

  private async fetch(realRoot: string, rel: string, base: unknown, source: RestoreSource): Promise<{ ok: true; from: RawVersion; to: RawVersion } | ReturnType<typeof fail>> {
    const res = await this.versions.fetchRaw(realRoot, { rootId: '-', path: rel, ...(typeof base === 'string' ? { base } : {}), from: source, to: { kind: 'current' } });
    if (!res.ok) return fail(res.reason as VersionsUnavailable, res.side ? { side: res.side } : {});
    return res;
  }

  // ---- apply --------------------------------------------------------------------------------------------------------------------------

  apply(realRoot: string, requestIn: unknown): Promise<RestoreApplyResult> {
    // The plan is taken (and thereby spent) SYNCHRONOUSLY: a second click / a second call for the same plan cannot start a second write.
    const r = requestIn && typeof requestIn === 'object' ? (requestIn as { planId?: unknown; confirm?: unknown; expected?: { sourceHash?: unknown; currentHash?: unknown } }) : {};
    if (r.confirm !== true) return Promise.resolve(fail('not-confirmed')); // an unconfirmed call spends nothing and writes nothing
    const plan = typeof r.planId === 'string' ? this.plans.get(r.planId) : undefined;
    if (!plan || plan.rootKey !== rootKeyOf(realRoot) || plan.createdAt < this.now() - PLAN_TTL_MS) {
      if (typeof r.planId === 'string') this.plans.delete(r.planId);
      return Promise.resolve(fail('plan-not-found'));
    }
    this.plans.delete(r.planId as string);
    if (r.expected?.sourceHash !== plan.sourceHash || r.expected?.currentHash !== plan.currentHash) return Promise.resolve(fail('plan-not-found'));
    return this.exclusive(async () => {
      try {
        return await this.applyNow(realRoot, plan);
      } catch {
        return fail('failed');
      }
    });
  }

  private async applyNow(realRoot: string, plan: StoredPlan): Promise<RestoreApplyResult> {
    const rel = plan.path;
    if (!isRestorableDocPath(rel)) return fail('protected-path');
    // 2. Both sides again, from the original sources.
    if (!(await documentIsPlainFile(realRoot, rel))) return fail('not-a-document', { side: 'to' });
    const fetched = await this.fetch(realRoot, rel, plan.base, plan.source);
    if (!fetched.ok) return fetched;
    if (sha256(fetched.from.bytes) !== plan.sourceHash) return fail('source-changed');
    if (sha256(fetched.to.bytes) !== plan.currentHash) return fail('current-changed');
    if (plan.sourceHash === plan.currentHash) return fail('identical');
    const sourceBytes = fetched.from.bytes;
    const currentBytes = fetched.to.bytes;

    // 3. Access rights and names of the document (read only). A replacement by rename carries none of them over by itself.
    const target = path.join(realRoot, ...rel.split('/'));
    let original;
    try {
      original = await this.inspect(target);
    } catch {
      return fail('permissions-unverifiable');
    }
    if (original.nlink > 1) return fail('unsupported-file');
    if (original.uid !== undefined && typeof process.getuid === 'function' && original.uid !== process.getuid()) return fail('unsupported-file');

    // 4. Back up the current file. Nothing of the document has been touched yet.
    const backup = await this.writeBackup(realRoot, rel, currentBytes);
    if (!backup) return fail('backup-failed');

    // 5. New bytes next to the document, with the original's mode. `created` is true only for a file THIS code created: a failure while creating
    //    (EEXIST: somebody else's file) never leads to a delete.
    let tmp: string | null = null;
    try {
      tmp = await this.createTemp((suffix) => path.join(path.dirname(target), `.andw-restore-${suffix}.tmp`), sourceBytes, original.mode);
      const written = await this.fs.readFile(tmp);
      if (sha256(written) !== plan.sourceHash) throw new Error('temp mismatch');
    } catch {
      if (tmp) await this.fs.rm(tmp).catch(() => undefined);
      return fail('write-failed', { backup });
    }

    // 6. The new file must be protected exactly like the document, or nothing is replaced.
    try {
      const fresh = await this.inspect(tmp);
      if (!sameProtection(original, fresh)) {
        await this.fs.rm(tmp).catch(() => undefined);
        return fail('permissions-differ', { backup });
      }
    } catch {
      await this.fs.rm(tmp).catch(() => undefined);
      return fail('permissions-unverifiable', { backup });
    }

    // 7. Last look at the current file, then the swap immediately (no other await in between): this is the smallest window the platform allows.
    try {
      const again = await this.readCurrent(realRoot, rel);
      if (!again || sha256(again) !== plan.currentHash) {
        await this.fs.rm(tmp).catch(() => undefined);
        return fail('current-changed', { backup });
      }
      await this.fs.rename(tmp, target);
    } catch {
      await this.fs.rm(tmp).catch(() => undefined);
      return fail('write-failed', { backup });
    }

    // 8. Read back.
    const after = await this.readCurrent(realRoot, rel);
    if (!after || sha256(after) !== plan.sourceHash) return fail('verify-failed', { backup });

    // 9. Housekeeping.
    const pruned = await this.prune(realRoot, rel, backup.file);
    return { ok: true, path: rel, hash: plan.sourceHash, size: after.length, backup, ...(pruned ? {} : { pruneFailed: true }) };
  }

  private async readCurrent(realRoot: string, rel: string): Promise<Buffer | null> {
    if (!(await documentIsPlainFile(realRoot, rel))) return null;
    const read = await this.readBytes(realRoot, rel, this.maxDocBytes);
    return read.ok ? read.bytes : null;
  }

  // ---- backups ------------------------------------------------------------------------------------------------------------------------

  /**
   * Creates a NEW file with a random name (exclusive create) and returns its path. A name that is already taken (EEXIST) is somebody else's file: it is
   * not touched, another name is tried (a few times). Any other failure: the seam has already removed what it created; nothing is deleted here.
   */
  private async createTemp(nameFor: (suffix: string) => string, data: Buffer, mode?: number): Promise<string> {
    let last: unknown;
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = nameFor(this.rand());
      try {
        await this.fs.writeFileExclusive(candidate, data, mode);
        return candidate;
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
        last = error;
      }
    }
    throw last;
  }

  /** A real folder (never a link) at every level. */
  private async safeDir(p: string): Promise<void> {
    let st = await this.fs.lstat(p);
    if (!st) {
      await this.fs.mkdir(p);
      st = await this.fs.lstat(p);
    }
    if (!st || st.isSymbolicLink() || !st.isDirectory()) throw new Error('unsafe backup folder');
  }

  private async writeBackup(realRoot: string, rel: string, bytes: Buffer): Promise<RestoreBackupInfo | null> {
    try {
      const rootDir = path.join(this.backupDir, rootKeyOf(realRoot));
      const dir = this.backupLocation(realRoot, rel);
      await this.safeDir(this.backupDir);
      await this.safeDir(rootDir);
      await this.safeDir(dir);
      const hash = sha256(bytes);
      const stamp = new Date(this.now()).toISOString().replace(/[-:.]/g, '');
      const base = path.basename(rel).replace(/[^\w.-]/g, '_').slice(-40);
      const name = `${stamp}-${hash.slice(0, 12)}-${base}.bak`;
      const final = path.join(dir, name);
      if (await this.fs.lstat(final)) return null; // never overwrite a backup
      const tmp = await this.createTemp((suffix) => `${final}.tmp-${suffix}`, bytes, process.platform === 'win32' ? undefined : 0o600); // private on POSIX
      try {
        await this.fs.rename(tmp, final);
      } catch (error) {
        await this.fs.rm(tmp).catch(() => undefined);
        throw error;
      }
      const back = await this.fs.readFile(final);
      if (sha256(back) !== hash) {
        await this.fs.rm(final).catch(() => undefined);
        return null;
      }
      return { file: final, hash, size: bytes.length };
    } catch {
      return null;
    }
  }

  /** Oldest backups first: per document beyond `keepPerDoc`, then per folder beyond the byte limit. Returns false when something could not be removed. */
  private async prune(realRoot: string, rel: string, keep: string): Promise<boolean> {
    let ok = true;
    try {
      const rootDir = path.join(this.backupDir, rootKeyOf(realRoot));
      await this.safeDir(this.backupDir);
      await this.safeDir(rootDir); // never list or delete through a link
      const all: { file: string; dir: string; name: string; size: number }[] = [];
      for (const d of await this.fs.readdir(rootDir)) {
        if (!d.isDirectory() || !/^[0-9a-f]{64}$/.test(d.name)) continue;
        const dir = path.join(rootDir, d.name);
        const dst = await this.fs.lstat(dir);
        if (!dst || dst.isSymbolicLink() || !dst.isDirectory()) continue;
        for (const f of await this.fs.readdir(dir)) {
          if (!f.isFile() || !BACKUP_NAME.test(f.name)) continue;
          const st = await this.fs.lstat(path.join(dir, f.name));
          if (st && !st.isSymbolicLink() && st.isFile()) all.push({ file: path.join(dir, f.name), dir: d.name, name: f.name, size: st.size });
        }
      }
      const order = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      const remove = async (e: { file: string }) => {
        try {
          await this.fs.rm(e.file);
          all.splice(all.indexOf(e as (typeof all)[number]), 1);
        } catch {
          ok = false;
        }
      };
      const own = all.filter((e) => e.dir === docKeyOf(rel)).sort(order);
      for (const e of own.slice(0, Math.max(0, own.length - this.keepPerDoc))) if (e.file !== keep) await remove(e);
      let total = all.reduce((n, e) => n + e.size, 0);
      for (const e of [...all].sort(order)) {
        if (total <= this.maxBackupBytes) break;
        if (e.file === keep) continue;
        const before = all.length;
        await remove(e);
        if (all.length < before) total -= e.size;
      }
    } catch {
      ok = false;
    }
    return ok;
  }
}

function parseSource(value: unknown): RestoreSource | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as { kind?: unknown; sha?: unknown; id?: unknown };
  if (v.kind === 'git' && typeof v.sha === 'string' && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(v.sha)) return { kind: 'git', sha: v.sha };
  if (v.kind === 'snapshot' && typeof v.id === 'string' && /^[0-9a-f]{32}$/.test(v.id)) return { kind: 'snapshot', id: v.id };
  return null;
}
