/**
 * Local snapshots for the opened folders — when to save, what is safe to save, and the operations the UI offers.
 * No Electron imports. Storage details (atomic files, limits, pruning) live in snapshot-store.ts.
 *
 * What this does and does not promise (shown to the user, docs/20 §3):
 *  - Only while ANDW runs, only for the document that is shown, only when it is a safe Markdown document of the opened folder.
 *  - The file watcher can miss changes (buffer overflow, sleep, folder replaced), so the history is NOT a complete change log.
 *  - A file that is still being written (content changes while it is read, or an empty file that does not stay empty) is not saved.
 *  - Nothing is saved while the workspace's history is off. The user's Markdown files are only ever READ.
 */
import { CLEANUP_FAILED_MESSAGE, SNAPSHOT_LIMITS, SNAPSHOT_MESSAGES, failure, type SnapshotCaptureResult, type SnapshotInitialResult, type SnapshotNotice, type SnapshotConfigureRequest, type SnapshotConfigureResult, type SnapshotClearResult, type SnapshotFailure, type SnapshotKind, type SnapshotListResult, type SnapshotStatus } from '../shared/snapshots';
import { decodeText } from './git-versions';
import { documentIsPlainFile, isSafeDocPath } from './git-history';
import { rootKeyOf } from './metadata-store';
import { readMarkdownBytesInsideRoot } from './safe-fs';
import { SnapshotStore, StoreError } from './snapshot-store';

export interface SnapshotServiceOptions {
  /** Quiet time after the last change notice before the document is read (default 800 ms). */
  debounceMs?: number;
  /** The file must read the same twice, this far apart (default 300 ms). */
  stableMs?: number;
  /** An EMPTY document is only saved if it is still empty this much later (default 2000 ms): empty is also what a half-finished save looks like. */
  emptyConfirmMs?: number;
  /** Test seams (deterministic time). */
  sleep?: (ms: number) => Promise<void>;
  schedule?: (fn: () => void, ms: number) => () => void;
  readBytes?: typeof readMarkdownBytesInsideRoot;
}

type Stable = { ok: true; bytes: Buffer } | { ok: false; reason: SnapshotFailure };

export class SnapshotService {
  private readonly debounceMs: number;
  private readonly stableMs: number;
  private readonly emptyConfirmMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly schedule: (fn: () => void, ms: number) => () => void;
  private readonly readBytes: typeof readMarkdownBytesInsideRoot;
  private readonly timers = new Map<string, () => void>();
  private readonly inFlight = new Set<Promise<unknown>>();
  /** The latest problem per workspace, for the status (memory only). One slot: the same problem is one notice. */
  private readonly notices = new Map<string, SnapshotNotice>();
  /**
   * Generation per workspace, raised (synchronously) by every delete / disable. A save remembers the generation it started in and, right before it
   * is handed to the store, checks it is still current — otherwise it belongs to a history that has been deleted and is dropped. The store runs
   * operations in one queue, so a save handed over before a delete is simply deleted by it; a save started after it has the new generation and is
   * never suppressed. (Cheaper and safer than waiting for running saves: a barrier would block the delete behind a slow read.)
   */
  private readonly generations = new Map<string, number>();
  private generationOf(rootKey: string): number {
    return this.generations.get(rootKey) ?? 0;
  }
  private bumpGeneration(rootKey: string): void {
    this.generations.set(rootKey, this.generationOf(rootKey) + 1);
  }

  constructor(
    private readonly store: SnapshotStore,
    options: SnapshotServiceOptions = {},
  ) {
    this.debounceMs = options.debounceMs ?? 800;
    this.stableMs = options.stableMs ?? 300;
    this.emptyConfirmMs = options.emptyConfirmMs ?? 2000;
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.schedule =
      options.schedule ??
      ((fn, ms) => {
        const t = setTimeout(fn, ms);
        return () => clearTimeout(t);
      });
    this.readBytes = options.readBytes ?? readMarkdownBytesInsideRoot;
  }

  /** Waits for automatic saves that are already running (tests). */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight]);
  }

  /** Drops every pending automatic save (folder closed / switched). */
  cancelPending(): void {
    for (const cancel of this.timers.values()) cancel();
    this.timers.clear();
  }

  // ---- status / configuration --------------------------------------------------------------------------------------------------------

  async status(realRoot: string): Promise<SnapshotStatus> {
    const rootKey = rootKeyOf(realRoot);
    const config = await this.store.readConfig(rootKey);
    let usage = { docs: 0, events: 0, blobs: 0, bytes: 0 };
    let recovered = false;
    try {
      const u = await this.store.usage(rootKey);
      usage = u.usage;
      recovered = u.recovered;
    } catch {
      // an unsafe / unreadable history area is reported as empty here; every write operation reports it properly
    }
    const l = this.store.effectiveLimits;
    const notice = this.notices.get(rootKey);
    return { enabled: config.enabled, ...(notice ? { notice } : {}), ...(config.enabledAt ? { enabledAt: config.enabledAt } : {}), limits: { maxVersionsPerDoc: l.maxVersionsPerDoc, maxBytes: l.maxBytes, maxVersionBytes: l.maxVersionBytes }, usage, location: `${this.store.baseDir}`, recovered };
  }

  async configure(realRoot: string, request: SnapshotConfigureRequest): Promise<SnapshotConfigureResult> {
    const rootKey = rootKeyOf(realRoot);
    try {
      if (request.enabled) {
        if (request.confirm !== true) return failure('confirm-required');
        await this.store.writeConfig(rootKey, true);
        // The first version (the document on screen) is a separate result: "history is on" is true either way, and a failed first save is never hidden.
        let initial: SnapshotInitialResult | undefined;
        if (typeof request.initialPath === 'string') {
          try {
            const first = await this.captureNow(realRoot, request.initialPath, 'auto', { confirmEmpty: false });
            initial = first.ok ? { ok: true, outcome: first.outcome === 'scheduled' ? 'disabled' : first.outcome, ...(first.cleanupFailed ? { cleanupFailed: true } : {}) } : first;
          } catch (error) {
            initial = failure(error instanceof StoreError ? error.reason : 'write-failed');
          }
        }
        return { ok: true, status: await this.status(realRoot), ...(initial ? { initial } : {}) };
      }
      this.notices.delete(rootKey);
      this.bumpGeneration(rootKey);
      this.cancelPending();
      await this.store.writeConfig(rootKey, false);
      if (request.deleteHistory === true) {
        if (!request.expected) return failure('status-changed');
        const cleared = await this.store.clear(rootKey, request.expected);
        if (!cleared.ok) return failure(cleared.reason);
        return { ok: true, status: await this.status(realRoot), deleted: cleared.deleted };
      }
      return { ok: true, status: await this.status(realRoot) };
    } catch (error) {
      return failure(error instanceof StoreError ? error.reason : 'write-failed');
    }
  }

  async clear(realRoot: string, expected: { events: number; bytes: number }): Promise<SnapshotClearResult> {
    this.cancelPending();
    this.notices.delete(rootKeyOf(realRoot));
    this.bumpGeneration(rootKeyOf(realRoot));
    const cleared = await this.store.clear(rootKeyOf(realRoot), expected);
    if (!cleared.ok) return failure(cleared.reason);
    return { ok: true, deleted: cleared.deleted, status: await this.status(realRoot) };
  }

  // ---- reading the document safely ---------------------------------------------------------------------------------------------------

  private async readStable(realRoot: string, rel: string, confirmEmpty: boolean): Promise<Stable> {
    if (!isSafeDocPath(rel)) return { ok: false, reason: 'invalid-path' };
    if (!(await documentIsPlainFile(realRoot, rel))) return { ok: false, reason: 'unreadable' };
    const max = this.store.effectiveLimits.maxVersionBytes;
    let stable: Buffer | null = null;
    for (let attempt = 0; attempt < 3 && !stable; attempt++) {
      const a = await this.readBytes(realRoot, rel, max);
      if (!a.ok) return { ok: false, reason: a.code === 'too-large' ? 'too-large' : 'unreadable' };
      await this.sleep(this.stableMs);
      const b = await this.readBytes(realRoot, rel, max);
      if (!b.ok) return { ok: false, reason: b.code === 'too-large' ? 'too-large' : 'unreadable' };
      if (a.bytes.equals(b.bytes) && a.mtimeMs === b.mtimeMs && a.size === b.size) stable = a.bytes;
    }
    if (!stable) return { ok: false, reason: 'unstable' };
    if (decodeText(stable) === null) return { ok: false, reason: 'not-text' };
    if (stable.length === 0 && confirmEmpty) {
      // A legitimate empty document and a half-written save look the same for an instant: it must still be empty a while later.
      await this.sleep(this.emptyConfirmMs);
      const c = await this.readBytes(realRoot, rel, max);
      if (!c.ok || c.bytes.length !== 0) return { ok: false, reason: 'unstable' };
    }
    if (!(await documentIsPlainFile(realRoot, rel))) return { ok: false, reason: 'unreadable' }; // turned into a link meanwhile
    return { ok: true, bytes: stable };
  }

  private async captureNow(realRoot: string, rel: string, kind: SnapshotKind, opts: { confirmEmpty: boolean }): Promise<SnapshotCaptureResult> {
    const rootKey = rootKeyOf(realRoot);
    const generation = this.generationOf(rootKey);
    const config = await this.store.readConfig(rootKey);
    if (!config.enabled) return kind === 'manual' ? failure('disabled') : { ok: true, outcome: 'disabled' };
    const read = await this.readStable(realRoot, rel, opts.confirmEmpty);
    if (!read.ok) {
      if (kind === 'auto') this.noteFailure(rootKey, rel, read.reason);
      return failure(read.reason);
    }
    // The setting may have been switched off while the document was being read: re-check, then save.
    if (!(await this.store.readConfig(rootKey)).enabled) return kind === 'manual' ? failure('disabled') : { ok: true, outcome: 'disabled' };
    // The history may have been deleted / switched off while the document was being read: that save belongs to the old history. No `await` between
    // this check and handing the save to the store (which queues it).
    if (this.generationOf(rootKey) !== generation) return kind === 'manual' ? failure('status-changed') : { ok: true, outcome: 'disabled' };
    const saved = await this.store.save(rootKey, rel, read.bytes, kind);
    if (!saved.ok) {
      if (kind === 'auto') this.noteFailure(rootKey, rel, saved.reason);
      return failure(saved.reason);
    }
    if (saved.cleanupFailed) this.setNotice(rootKey, { kind: 'cleanup-failed', message: CLEANUP_FAILED_MESSAGE, at: new Date().toISOString(), path: rel });
    else this.notices.delete(rootKey); // a save that completed cleanly: the earlier problem is over
    return { ok: true, outcome: saved.outcome, event: saved.event, pruned: saved.pruned, recovered: saved.recovered, ...(saved.cleanupFailed ? { cleanupFailed: true } : {}) };
  }

  private setNotice(rootKey: string, n: SnapshotNotice): void {
    const old = this.notices.get(rootKey);
    // the same problem again keeps the first notice (no pile, no flicker)
    if (old && old.kind === n.kind && old.reason === n.reason && old.path === n.path) return;
    this.notices.set(rootKey, n);
  }

  /** Automatic saves have no caller to tell: a refusal that matters is kept for the status. Routine skips (unstable, unreadable) are not problems. */
  private noteFailure(rootKey: string, rel: string, reason: SnapshotFailure): void {
    if (reason === 'unstable' || reason === 'unreadable' || reason === 'invalid-path' || reason === 'disabled') return;
    this.setNotice(rootKey, { kind: 'save-failed', reason, message: SNAPSHOT_MESSAGES[reason], at: new Date().toISOString(), path: rel });
  }

  /**
   * Manual ("この版を残す"): read, check and save now, pinned. Automatic: debounced per document; the answer is only "scheduled" (the result of the
   * save itself is not reported — a skipped save is normal, see readStable).
   */
  async capture(realRoot: string, rel: string, manual: boolean): Promise<SnapshotCaptureResult> {
    if (typeof rel !== 'string' || !isSafeDocPath(rel)) return failure('invalid-path');
    if (manual) return this.captureNow(realRoot, rel, 'manual', { confirmEmpty: false });
    const rootKey = rootKeyOf(realRoot);
    if (!(await this.store.readConfig(rootKey)).enabled) return { ok: true, outcome: 'disabled' };
    const key = `${rootKey}:${rel}`;
    this.timers.get(key)?.();
    const cancel = this.schedule(() => {
      this.timers.delete(key);
      const job = this.captureNow(realRoot, rel, 'auto', { confirmEmpty: true }).catch((error) => this.noteFailure(rootKey, rel, error instanceof StoreError ? error.reason : 'write-failed'));
      this.inFlight.add(job);
      void job.finally(() => this.inFlight.delete(job));
    }, this.debounceMs);
    this.timers.set(key, cancel);
    return { ok: true, outcome: 'scheduled' };
  }

  async list(realRoot: string, rel: string): Promise<SnapshotListResult> {
    if (typeof rel !== 'string' || !isSafeDocPath(rel)) return failure('invalid-path');
    const rootKey = rootKeyOf(realRoot);
    try {
      const config = await this.store.readConfig(rootKey);
      const { events, recovered, docBytes } = await this.store.list(rootKey, rel);
      return { ok: true, enabled: config.enabled, events, recovered, docBytes };
    } catch (error) {
      return failure(error instanceof StoreError ? error.reason : 'write-failed');
    }
  }

  /** The text of one stored version of THIS document (for the diff view). The id is only looked up in this document's own index. */
  async readVersion(realRoot: string, rel: string, id: string): Promise<{ ok: true; text: string; size: number; bom: boolean; at: string; bytes: Buffer } | { ok: false; reason: 'version-not-found' | 'snapshot-corrupt' | 'not-text' | 'invalid-path' }> {
    if (!isSafeDocPath(rel)) return { ok: false, reason: 'invalid-path' };
    try {
      const r = await this.store.read(rootKeyOf(realRoot), rel, id);
      if (!r.ok) return { ok: false, reason: r.reason === 'not-found' ? 'version-not-found' : 'snapshot-corrupt' };
      const text = decodeText(r.bytes);
      if (text === null) return { ok: false, reason: 'not-text' };
      const bom = r.bytes.length >= 3 && r.bytes[0] === 0xef && r.bytes[1] === 0xbb && r.bytes[2] === 0xbf;
      return { ok: true, text, size: r.bytes.length, bom, at: r.event.at, bytes: r.bytes };
    } catch {
      return { ok: false, reason: 'snapshot-corrupt' };
    }
  }
}

export { SNAPSHOT_LIMITS, SNAPSHOT_MESSAGES };
