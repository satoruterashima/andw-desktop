/**
 * The on-disk store of local snapshots. No Electron imports; the file system is injectable so every step can be made to fail in tests.
 *
 * Layout (all under `<userData>/history`, never inside the user's folder):
 *   <rootKey>/config.json            { v:1, enabled, enabledAt }
 *   <rootKey>/blobs/<sha256>         the stored bytes of one text, shared by every observation of that text (identical texts are stored once)
 *   <rootKey>/<docKey>/index.json    { v:1, docPath, events:[{id, at, kind, hash, size}] }   (docKey = SHA-256 of the root-relative path)
 *
 * Integrity rules:
 *  - every file is written under a temporary name (flag `wx`, fsynced) and renamed into place; nothing is ever written in place;
 *  - a save writes the TEXT first and the INDEX second, so an index never refers to a text that was not completely written; a crash in between
 *    leaves an unreferenced text that the next save removes. An index entry whose text is missing / fails its checksum is `broken`: listed, never
 *    offered, never counted as a good version;
 *  - an unreadable index is moved aside (`index.json.corrupt-*`, at most 5 kept) — never overwritten — and the document starts with an empty
 *    history; while any such file exists, unreferenced texts are NOT removed (they may belong to the set-aside index);
 *  - every folder on the way is checked with lstat: a link / junction anywhere in the history area stops the operation (`unsafe-store`) before anything is
 *    written or removed, and removal only ever deletes files whose names this module generates (never a recursive delete);
 *  - all operations run one at a time (a queue), so an automatic and a manual save cannot interleave.
 * Failure of a save changes nothing that was already stored; there is no retry loop.
 */
import { createHash, randomBytes } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { SNAPSHOT_LIMITS, type SnapshotEvent, type SnapshotFailure, type SnapshotKind, type SnapshotUsage } from '../shared/snapshots';

export class StoreError extends Error {
  constructor(public readonly reason: SnapshotFailure) {
    super(reason);
  }
}

// ---- file system seam ----------------------------------------------------------------------------------------------------------------

export interface StatLike {
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
  size: number;
}
export interface DirentLike {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}
export interface StoreFs {
  /** Creates ONE folder level (no recursion); an existing folder is fine. */
  mkdir(p: string): Promise<void>;
  /** `null` when nothing is there. Never follows links. */
  lstat(p: string): Promise<StatLike | null>;
  readdir(p: string): Promise<DirentLike[]>;
  readFile(p: string): Promise<Buffer>;
  /**
   * Creates the file (fails with EEXIST if anything is there — and then NEVER touches what is there), writes everything and flushes it to disk.
   * Ownership contract: if this rejects, the file it may have created is already removed by the implementation, so the caller must
   * not remove `p` after a failure (it could be somebody else's file). Only after it resolved is `p` the caller's own file. `mode`: permission bits of the new file.
   */
  writeFileExclusive(p: string, data: Buffer, mode?: number): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** Removes one FILE (or link); a missing file is fine. */
  rm(p: string): Promise<void>;
  /** Removes one EMPTY folder. */
  rmdir(p: string): Promise<void>;
}

export const nodeStoreFs: StoreFs = {
  mkdir: async (p) => {
    try {
      await fsp.mkdir(p);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  },
  lstat: async (p) => {
    try {
      return await fsp.lstat(p);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  },
  readdir: (p) => fsp.readdir(p, { withFileTypes: true }),
  readFile: (p) => fsp.readFile(p),
  writeFileExclusive: async (p, data, mode) => {
    const handle = await fsp.open(p, 'wx', mode); // EEXIST here: nothing was created, nothing is removed
    try {
      if (mode !== undefined) await handle.chmod(mode); // the umask may only have REMOVED bits; make it exactly the requested mode
      await handle.writeFile(data);
      await handle.sync();
    } catch (error) {
      await handle.close().catch(() => undefined);
      await fsp.rm(p, { force: true }).catch(() => undefined); // we created it a moment ago: remove our own partial file
      throw error;
    }
    await handle.close();
  },
  rename: (a, b) => fsp.rename(a, b),
  rm: (p) => fsp.rm(p, { force: true }),
  rmdir: (p) => fsp.rmdir(p),
};

// ---- naming ----------------------------------------------------------------------------------------------------------------------

const ROOT_KEY = /^[0-9a-f]{16}$/;
const DOC_KEY = /^[0-9a-f]{64}$/;
const HASH = /^[0-9a-f]{64}$/;
const EVENT_ID = /^[0-9a-f]{32}$/;
const TMP = /\.tmp-[0-9a-f]{8}$/;
const CORRUPT = /^index\.json\.corrupt-[0-9a-z-]+$/;
const MAX_INDEX_BYTES = 256 * 1024;
const MAX_CORRUPT_KEPT = 5;

export const docKeyOf = (docPath: string): string => createHash('sha256').update(docPath, 'utf8').digest('hex');
export const hashOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

interface StoredEvent {
  id: string;
  at: string;
  kind: SnapshotKind;
  hash: string;
  size: number;
}
interface DocState {
  docKey: string;
  docPath: string | null;
  events: StoredEvent[];
}

/** Strict parse: anything unexpected makes the whole index "corrupt" (it is then set aside, not repaired by guessing). */
function parseIndex(text: string): { docPath: string; events: StoredEvent[] } | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { v?: unknown; docPath?: unknown; events?: unknown };
  if (o.v !== 1 || typeof o.docPath !== 'string' || o.docPath.length > 2048 || !Array.isArray(o.events) || o.events.length > 200) return null;
  const seen = new Set<string>();
  const events: StoredEvent[] = [];
  for (const e of o.events) {
    if (!e || typeof e !== 'object') return null;
    const x = e as Record<string, unknown>;
    if (typeof x.id !== 'string' || !EVENT_ID.test(x.id) || seen.has(x.id)) return null;
    if (typeof x.hash !== 'string' || !HASH.test(x.hash)) return null;
    if (typeof x.size !== 'number' || !Number.isInteger(x.size) || x.size < 0 || x.size > SNAPSHOT_LIMITS.maxVersionBytes) return null;
    if (typeof x.at !== 'string' || Number.isNaN(Date.parse(x.at))) return null;
    if (x.kind !== 'auto' && x.kind !== 'manual') return null;
    seen.add(x.id);
    events.push({ id: x.id, at: x.at, kind: x.kind, hash: x.hash, size: x.size });
  }
  return { docPath: o.docPath, events };
}

export interface StoreOptions {
  fs?: StoreFs;
  now?: () => Date;
  randomHex?: (bytes: number) => string;
  limits?: Partial<{ maxVersionsPerDoc: number; maxBytes: number; maxVersionBytes: number; maxDocs: number }>;
}

export type SaveResult =
  | { ok: true; outcome: 'created' | 'unchanged' | 'promoted'; event: SnapshotEvent; pruned: number; recovered: boolean; /** Removing other documents' old versions failed after the new version was stored. */ cleanupFailed: boolean }
  | { ok: false; reason: SnapshotFailure };

export class SnapshotStore {
  private readonly fs: StoreFs;
  private readonly now: () => Date;
  private readonly rand: (bytes: number) => string;
  private readonly limits: { maxVersionsPerDoc: number; maxBytes: number; maxVersionBytes: number; maxDocs: number };
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    readonly baseDir: string,
    options: StoreOptions = {},
  ) {
    this.fs = options.fs ?? nodeStoreFs;
    this.now = options.now ?? (() => new Date());
    this.rand = options.randomHex ?? ((n) => randomBytes(n).toString('hex'));
    this.limits = { ...SNAPSHOT_LIMITS, ...options.limits };
  }

  get effectiveLimits() {
    return this.limits;
  }

  /** Runs `job` after every earlier operation; a failing job does not break the queue. */
  private exclusive<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job);
    this.queue = run.catch(() => undefined);
    return run;
  }

  // ---- paths and safe folders ----------------------------------------------------------------------------------------------------

  private rootDir(rootKey: string): string {
    if (!ROOT_KEY.test(rootKey)) throw new StoreError('unknown-root');
    return path.join(this.baseDir, rootKey);
  }
  private docDir(rootKey: string, docKey: string): string {
    if (!DOC_KEY.test(docKey)) throw new StoreError('invalid-path');
    return path.join(this.rootDir(rootKey), docKey);
  }
  private blobDir(rootKey: string): string {
    return path.join(this.rootDir(rootKey), 'blobs');
  }

  /** The folder must be a real folder (not a link). `create`: make it when missing. Returns false when it does not exist (and was not created). */
  private async safeDir(p: string, create: boolean): Promise<boolean> {
    let st = await this.fs.lstat(p);
    if (!st && create) {
      await this.fs.mkdir(p);
      st = await this.fs.lstat(p);
    }
    if (!st) return false;
    if (st.isSymbolicLink() || !st.isDirectory()) throw new StoreError('unsafe-store');
    return true;
  }
  private async safeRoot(rootKey: string, create: boolean): Promise<boolean> {
    if (!(await this.safeDir(this.baseDir, create))) return false;
    return this.safeDir(this.rootDir(rootKey), create);
  }
  private async readSmall(p: string, maxBytes: number): Promise<Buffer | null> {
    const st = await this.fs.lstat(p);
    if (!st) return null;
    if (st.isSymbolicLink() || !st.isFile()) throw new StoreError('unsafe-store');
    if (st.size > maxBytes) throw new StoreError('unsafe-store');
    return this.fs.readFile(p);
  }

  /** Temporary name → write → rename. On any failure the temporary file is removed and the target is untouched. */
  private async writeAtomic(dir: string, name: string, data: Buffer): Promise<void> {
    const final = path.join(dir, name);
    const tmp = `${final}.tmp-${this.rand(4)}`;
    await this.fs.writeFileExclusive(tmp, data); // on failure it removed its own file; a pre-existing one (EEXIST) is never touched
    try {
      await this.fs.rename(tmp, final);
    } catch (error) {
      await this.fs.rm(tmp).catch(() => undefined);
      throw error;
    }
  }

  // ---- workspace config ---------------------------------------------------------------------------------------------------------------

  readConfig(rootKey: string): Promise<{ enabled: boolean; enabledAt?: string }> {
    return this.exclusive(() => this.readConfigNow(rootKey));
  }
  private async readConfigNow(rootKey: string): Promise<{ enabled: boolean; enabledAt?: string }> {
    if (!(await this.safeRoot(rootKey, false))) return { enabled: false };
    const bytes = await this.readSmall(path.join(this.rootDir(rootKey), 'config.json'), 4096);
    if (!bytes) return { enabled: false };
    try {
      const o = JSON.parse(bytes.toString('utf8')) as { v?: unknown; enabled?: unknown; enabledAt?: unknown };
      if (o.v === 1 && o.enabled === true) return { enabled: true, ...(typeof o.enabledAt === 'string' ? { enabledAt: o.enabledAt } : {}) };
    } catch {
      // unreadable config: stay off (the safe default)
    }
    return { enabled: false };
  }
  writeConfig(rootKey: string, enabled: boolean): Promise<void> {
    return this.exclusive(async () => {
      await this.safeRoot(rootKey, true);
      const body = Buffer.from(JSON.stringify({ v: 1, enabled, ...(enabled ? { enabledAt: this.now().toISOString() } : {}) }, null, 2), 'utf8');
      try {
        await this.writeAtomic(this.rootDir(rootKey), 'config.json', body);
      } catch (error) {
        if (error instanceof StoreError) throw error;
        throw new StoreError('write-failed');
      }
    });
  }

  // ---- reading the workspace ---------------------------------------------------------------------------------------------------------

  private async loadDoc(rootKey: string, docKey: string): Promise<{ state: DocState; recovered: boolean }> {
    const dir = this.docDir(rootKey, docKey);
    const state: DocState = { docKey, docPath: null, events: [] };
    if (!(await this.safeRoot(rootKey, false))) return { state, recovered: false }; // the history folder and the workspace folder must be real folders too
    if (!(await this.safeDir(dir, false))) return { state, recovered: false };
    const file = path.join(dir, 'index.json');
    const bytes = await this.readSmall(file, MAX_INDEX_BYTES).catch((error) => {
      if (error instanceof StoreError) return 'corrupt' as const; // oversized / link: set aside below (a link is only renamed, never followed)
      throw error;
    });
    if (bytes === null) return { state, recovered: false };
    const parsed = bytes === 'corrupt' ? null : parseIndex(bytes.toString('utf8'));
    if (parsed) return { state: { docKey, docPath: parsed.docPath, events: parsed.events }, recovered: false };
    // Unreadable: keep it (renamed), start empty.
    try {
      await this.fs.rename(file, path.join(dir, `index.json.corrupt-${this.now().getTime().toString(36)}-${this.rand(3)}`));
      await this.trimCorrupt(dir);
    } catch {
      throw new StoreError('write-failed');
    }
    return { state, recovered: true };
  }

  private async trimCorrupt(dir: string): Promise<void> {
    const names = (await this.fs.readdir(dir)).filter((e) => CORRUPT.test(e.name) && !e.isSymbolicLink()).map((e) => e.name).sort();
    for (const old of names.slice(0, Math.max(0, names.length - MAX_CORRUPT_KEPT))) await this.fs.rm(path.join(dir, old));
  }

  /** Every document of the workspace plus the stored texts (name → real size). */
  private async scan(rootKey: string): Promise<{ docs: Map<string, DocState>; blobs: Map<string, number>; hadCorrupt: boolean; recovered: boolean }> {
    const docs = new Map<string, DocState>();
    const blobs = new Map<string, number>();
    let hadCorrupt = false;
    let recovered = false;
    if (!(await this.safeRoot(rootKey, false))) return { docs, blobs, hadCorrupt, recovered };
    const rootDir = this.rootDir(rootKey);
    for (const entry of await this.fs.readdir(rootDir)) {
      if (entry.isSymbolicLink()) throw new StoreError('unsafe-store');
      if (entry.name === 'blobs') {
        if (!entry.isDirectory()) throw new StoreError('unsafe-store');
        for (const b of await this.fs.readdir(this.blobDir(rootKey))) {
          if (b.isSymbolicLink() || b.isDirectory()) throw new StoreError('unsafe-store');
          if (HASH.test(b.name) && b.isFile()) blobs.set(b.name, (await this.fs.lstat(path.join(this.blobDir(rootKey), b.name)))?.size ?? 0);
        }
      } else if (DOC_KEY.test(entry.name)) {
        if (!entry.isDirectory()) throw new StoreError('unsafe-store');
        const loaded = await this.loadDoc(rootKey, entry.name);
        if (loaded.recovered) recovered = true;
        docs.set(entry.name, loaded.state);
        if ((await this.fs.readdir(path.join(rootDir, entry.name))).some((e) => CORRUPT.test(e.name))) hadCorrupt = true;
      }
    }
    return { docs, blobs, hadCorrupt: hadCorrupt || recovered, recovered: hadCorrupt || recovered };
  }

  private usageOf(docs: Map<string, DocState>, blobs: Map<string, number>): SnapshotUsage {
    let events = 0;
    let withEvents = 0;
    for (const d of docs.values()) {
      events += d.events.length;
      if (d.events.length > 0) withEvents++;
    }
    let bytes = 0;
    for (const size of blobs.values()) bytes += size;
    return { docs: withEvents, events, blobs: blobs.size, bytes };
  }

  usage(rootKey: string): Promise<{ usage: SnapshotUsage; recovered: boolean }> {
    return this.exclusive(async () => {
      const s = await this.scan(rootKey);
      return { usage: this.usageOf(s.docs, s.blobs), recovered: s.recovered };
    });
  }

  private toEvent(e: StoredEvent, ok: boolean): SnapshotEvent {
    return { id: e.id, at: e.at, kind: e.kind, pinned: e.kind === 'manual', size: e.size, hash: e.hash, status: ok ? 'ok' : 'broken' };
  }

  /**
   * Is the stored text really the text its name says? Length AND SHA-256 (a same-length overwrite must not pass as "stored").
   * A text is at most `maxVersionBytes` (2 MiB; larger files are refused before reading), a document keeps at most `maxVersionsPerDoc` versions,
   * so one listing reads and hashes at most ~40 MB (~0.1 s) — inside the store's single queue, one distinct text once.
   * A link / non-file in place of the text is refused (`unsafe-store`); any other read failure counts as not intact.
   */
  private async blobIntact(rootKey: string, hash: string, size: number): Promise<boolean> {
    try {
      const bytes = await this.readSmall(path.join(this.blobDir(rootKey), hash), this.limits.maxVersionBytes + 1);
      return !!bytes && bytes.length === size && hashOf(bytes) === hash;
    } catch (error) {
      if (error instanceof StoreError) throw error;
      return false;
    }
  }

  list(rootKey: string, docPath: string): Promise<{ events: SnapshotEvent[]; recovered: boolean; docBytes: number }> {
    return this.exclusive(async () => {
      const docKey = docKeyOf(docPath);
      const { state, recovered } = await this.loadDoc(rootKey, docKey);
      const blobs = new Map<string, number>();
      if (state.events.length > 0 && (await this.safeDir(this.blobDir(rootKey), false))) {
        for (const b of await this.fs.readdir(this.blobDir(rootKey))) {
          if (b.isSymbolicLink()) throw new StoreError('unsafe-store');
          if (HASH.test(b.name) && b.isFile()) blobs.set(b.name, (await this.fs.lstat(path.join(this.blobDir(rootKey), b.name)))?.size ?? -1);
        }
      }
      const verified = new Map<string, boolean>();
      for (const e of state.events) {
        const key = `${e.hash}:${e.size}`;
        if (!verified.has(key)) verified.set(key, blobs.get(e.hash) === e.size && (await this.blobIntact(rootKey, e.hash, e.size)));
      }
      const events = state.events.map((e) => this.toEvent(e, verified.get(`${e.hash}:${e.size}`) === true)).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1)); // newest first
      const distinct = new Map<string, number>();
      for (const e of events) if (e.status === 'ok') distinct.set(e.hash, e.size);
      return { events, recovered, docBytes: [...distinct.values()].reduce((a, b) => a + b, 0) };
    });
  }

  /** The stored bytes of one version of one document (checksum verified). */
  read(rootKey: string, docPath: string, id: string): Promise<{ ok: true; bytes: Buffer; event: SnapshotEvent } | { ok: false; reason: 'not-found' | 'corrupt' }> {
    return this.exclusive(async () => {
      if (!EVENT_ID.test(id)) return { ok: false as const, reason: 'not-found' as const };
      const { state } = await this.loadDoc(rootKey, docKeyOf(docPath));
      const e = state.events.find((x) => x.id === id);
      if (!e) return { ok: false as const, reason: 'not-found' as const }; // another document's id is simply not here
      const file = path.join(this.blobDir(rootKey), e.hash);
      let bytes: Buffer | null;
      try {
        bytes = await this.readSmall(file, this.limits.maxVersionBytes + 1);
      } catch (error) {
        if (error instanceof StoreError) return { ok: false as const, reason: 'corrupt' as const };
        throw error;
      }
      if (!bytes || bytes.length !== e.size || hashOf(bytes) !== e.hash) return { ok: false as const, reason: 'corrupt' as const };
      return { ok: true as const, bytes, event: { id: e.id, at: e.at, kind: e.kind, pinned: e.kind === 'manual', size: e.size, hash: e.hash, status: 'ok' as const } };
    });
  }

  // ---- saving --------------------------------------------------------------------------------------------------------------------------

  save(rootKey: string, docPath: string, bytes: Buffer, kind: SnapshotKind): Promise<SaveResult> {
    return this.exclusive(async () => {
      try {
        return await this.saveNow(rootKey, docPath, bytes, kind);
      } catch (error) {
        if (error instanceof StoreError) return { ok: false as const, reason: error.reason };
        return { ok: false as const, reason: 'write-failed' as const };
      }
    });
  }

  private async saveNow(rootKey: string, docPath: string, bytes: Buffer, kind: SnapshotKind): Promise<SaveResult> {
    if (bytes.length > this.limits.maxVersionBytes) return { ok: false, reason: 'too-large' };
    const docKey = docKeyOf(docPath);
    const hash = hashOf(bytes);
    await this.safeRoot(rootKey, true);
    const scan = await this.scan(rootKey);
    const own: DocState = scan.docs.get(docKey) ?? { docKey, docPath, events: [] };
    const ownEvents = [...own.events].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1));
    const latest = ownEvents.at(-1);

    // 0. A text that is already stored under this name is only reused when it really IS this text (length and checksum): a damaged one is not
    //    trusted, not replaced and not deleted — the save is refused and the user is told (clear the history to start over).
    const stored = scan.blobs.has(hash);
    if (stored && !(scan.blobs.get(hash) === bytes.length && (await this.blobIntact(rootKey, hash, bytes.length)))) return { ok: false, reason: 'blob-corrupt' };

    // 1. Same text as the latest observation: nothing new to record (an automatic save), or the user keeps it (a manual save promotes it).
    if (latest && latest.hash === hash && scan.blobs.get(hash) === bytes.length) {
      if (kind === 'auto' || latest.kind === 'manual') return { ok: true, outcome: 'unchanged', event: this.toEvent(latest, true), pruned: 0, recovered: scan.recovered, cleanupFailed: false };
      const promoted = ownEvents.map((e) => (e.id === latest.id ? { ...e, kind: 'manual' as const } : e));
      await this.writeIndex(rootKey, docKey, docPath, promoted);
      return { ok: true, outcome: 'promoted', event: this.toEvent({ ...latest, kind: 'manual' }, true), pruned: 0, recovered: scan.recovered, cleanupFailed: false };
    }

    if (!scan.docs.has(docKey) || own.events.length === 0) {
      let withHistory = 0;
      for (const d of scan.docs.values()) if (d.events.length > 0) withHistory++;
      if (own.events.length === 0 && withHistory >= this.limits.maxDocs) return { ok: false, reason: 'too-many-docs' };
    }

    // 2. Plan (in memory only): which old automatic versions must go so that the limits hold after adding the new one.
    const event: StoredEvent = { id: this.rand(16), at: this.now().toISOString(), kind, hash, size: bytes.length };
    const docsAfter = new Map<string, StoredEvent[]>();
    for (const [k, d] of scan.docs) docsAfter.set(k, [...d.events]);
    docsAfter.set(docKey, [...ownEvents, event]);
    const removed = new Map<string, Set<string>>(); // docKey -> event ids
    const remove = (dk: string, id: string) => {
      if (!removed.has(dk)) removed.set(dk, new Set());
      removed.get(dk)!.add(id);
    };
    const alive = (dk: string) => (docsAfter.get(dk) ?? []).filter((e) => !removed.get(dk)?.has(e.id));

    // 2a. versions per document
    while (alive(docKey).length > this.limits.maxVersionsPerDoc) {
      const victim = alive(docKey).filter((e) => e.kind === 'auto' && e.id !== event.id).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1))[0];
      if (!victim) return { ok: false, reason: 'doc-limit' };
      remove(docKey, victim.id);
    }
    // 2b. bytes in the workspace (real size of every stored text, orphans included; the new text counts when it is not stored yet)
    const refs = (): Map<string, number> => {
      const m = new Map<string, number>();
      for (const dk of docsAfter.keys()) for (const e of alive(dk)) m.set(e.hash, (m.get(e.hash) ?? 0) + 1);
      return m;
    };
    const sizeOf = new Map(scan.blobs);
    if (!sizeOf.has(hash)) sizeOf.set(hash, bytes.length);
    const total = (): number => {
      let sum = 0;
      for (const s of sizeOf.values()) sum += s;
      return sum;
    };
    let freedHashes = new Set<string>();
    const recompute = () => {
      const r = refs();
      freedHashes = new Set();
      let sum = 0;
      for (const [h, s] of sizeOf) {
        if (!r.has(h) && !scan.hadCorrupt) freedHashes.add(h); // unreferenced texts are removed (unless a set-aside index might still need them)
        else sum += s;
      }
      return sum;
    };
    let used = recompute();
    if (used > this.limits.maxBytes) {
      const candidates: Array<{ dk: string; e: StoredEvent; rank: number }> = [];
      for (const dk of docsAfter.keys()) for (const e of alive(dk)) if (e.kind === 'auto' && e.id !== event.id) candidates.push({ dk, e, rank: scan.blobs.has(e.hash) ? 1 : 0 });
      candidates.sort((a, b) => a.rank - b.rank || (a.e.at < b.e.at ? -1 : a.e.at > b.e.at ? 1 : a.dk < b.dk ? -1 : a.dk > b.dk ? 1 : a.e.id < b.e.id ? -1 : 1));
      for (const c of candidates) {
        if (used <= this.limits.maxBytes) break;
        remove(c.dk, c.e.id);
        used = recompute();
      }
      if (used > this.limits.maxBytes) return { ok: false, reason: 'capacity' }; // only pinned versions are left: nothing was changed
    }
    void total;

    // 3. Apply: the text, then this document's index, then the other documents' indexes, then the unreferenced texts.
    const blobsDir = this.blobDir(rootKey);
    await this.safeDir(blobsDir, true);
    await this.removeTemp(blobsDir);
    await this.removeTemp(this.docDir(rootKey, docKey), true);
    if (scan.blobs.get(hash) !== bytes.length) {
      try {
        await this.writeAtomic(blobsDir, hash, bytes);
      } catch {
        return { ok: false, reason: 'write-failed' };
      }
    }
    const nextOwn = alive(docKey);
    await this.safeDir(this.docDir(rootKey, docKey), true);
    try {
      await this.writeIndex(rootKey, docKey, docPath, nextOwn);
    } catch {
      return { ok: false, reason: 'write-failed' };
    }
    let cleanupFailed = false;
    let pruned = (docsAfter.get(docKey)!.length - nextOwn.length);
    for (const [dk, ids] of removed) {
      if (dk === docKey) continue;
      const d = scan.docs.get(dk)!;
      try {
        await this.writeIndex(rootKey, dk, d.docPath ?? '', d.events.filter((e) => !ids.has(e.id)));
        pruned += ids.size;
      } catch {
        cleanupFailed = true;
      }
    }
    if (!cleanupFailed) {
      for (const h of freedHashes) {
        try {
          await this.fs.rm(path.join(blobsDir, h));
        } catch {
          cleanupFailed = true;
        }
      }
    }
    return { ok: true, outcome: 'created', event: { id: event.id, at: event.at, kind, pinned: kind === 'manual', size: event.size, hash, status: 'ok' }, pruned, recovered: scan.recovered, cleanupFailed };
  }

  private async writeIndex(rootKey: string, docKey: string, docPath: string, events: StoredEvent[]): Promise<void> {
    const dir = this.docDir(rootKey, docKey);
    await this.safeDir(dir, true);
    const sorted = [...events].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1));
    await this.writeAtomic(dir, 'index.json', Buffer.from(JSON.stringify({ v: 1, docPath, events: sorted }, null, 2), 'utf8'));
  }

  /** Leftover temporary files of an interrupted write (our own names only). */
  private async removeTemp(dir: string, indexOnly = false): Promise<void> {
    try {
      for (const e of await this.fs.readdir(dir)) if (TMP.test(e.name) && e.isFile() && (!indexOnly || e.name.startsWith('index.json.'))) await this.fs.rm(path.join(dir, e.name));
    } catch {
      // best effort: a leftover temporary file is harmless
    }
  }

  // ---- deleting ------------------------------------------------------------------------------------------------------------------------

  /** Deletes the whole history of a workspace (files by their generated names only). `expected` must match what the user was shown. */
  clear(rootKey: string, expected: { events: number; bytes: number } | null): Promise<{ ok: true; deleted: { events: number; bytes: number } } | { ok: false; reason: SnapshotFailure }> {
    return this.exclusive(async () => {
      try {
        const s = await this.scan(rootKey);
        const usage = this.usageOf(s.docs, s.blobs);
        if (expected && (expected.events !== usage.events || expected.bytes !== usage.bytes)) return { ok: false as const, reason: 'status-changed' as const };
        const rootDir = this.rootDir(rootKey);
        // every folder is checked BEFORE anything is removed
        const plan: string[] = [];
        const dirs: string[] = [];
        for (const entry of s.docs.keys()) {
          const dir = path.join(rootDir, entry);
          for (const f of await this.fs.readdir(dir)) {
            if (f.isSymbolicLink() || f.isDirectory()) throw new StoreError('unsafe-store');
            if (f.name === 'index.json' || CORRUPT.test(f.name) || TMP.test(f.name)) plan.push(path.join(dir, f.name));
          }
          dirs.push(dir);
        }
        const blobsDir = this.blobDir(rootKey);
        if (await this.safeDir(blobsDir, false)) {
          for (const f of await this.fs.readdir(blobsDir)) {
            if (f.isSymbolicLink() || f.isDirectory()) throw new StoreError('unsafe-store');
            if (HASH.test(f.name) || TMP.test(f.name)) plan.push(path.join(blobsDir, f.name));
          }
          dirs.push(blobsDir);
        }
        for (const file of plan) await this.fs.rm(file);
        for (const dir of dirs) await this.fs.rmdir(dir).catch(() => undefined); // only when empty
        return { ok: true as const, deleted: { events: usage.events, bytes: usage.bytes } };
      } catch (error) {
        return { ok: false as const, reason: error instanceof StoreError ? error.reason : ('write-failed' as const) };
      }
    });
  }
}
