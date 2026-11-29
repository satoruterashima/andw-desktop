/**
 * Synchronisation of the opened folder with what Main's watcher reports.
 *
 * One loop, no chains: notices are merged into a queue that is KEYED BY ROOT, then drained one pass at a time:
 *   re-scan the tree → apply it → re-read the selected document when it may have changed.
 *
 *  - 7-3: work belongs to the root it was queued for. When another folder is opened while a pass is awaiting `reload`, that pass's
 *    result is discarded (never applied to the new root, and the old root's paths never leak into it) and the loop continues with the
 *    NEW root's queue instead of stopping with work still pending.
 *  - 7-1: a structural notice (create / delete / rename, including a renamed parent directory whose old file path is not in `paths`)
 *    revalidates the selected document, so a moved / deleted file is never left on screen (and exportable) as if it were current.
 *
 * Pure (no React / window): exercised directly by tests with deterministic, re-ordered async completions.
 */
export interface SyncRequest {
  /** Root-relative Markdown paths that changed. */
  paths?: readonly string[];
  /** Individual paths cannot be trusted: re-read the selection. */
  rescan?: boolean;
  /** Files or folders were created / removed / renamed: re-validate the selection. */
  structural?: boolean;
}

export interface SyncDeps<R> {
  currentRootId(): string | null;
  selectedPath(): string | null;
  reload(rootId: string): Promise<R>;
  /** Called only while `rootId` is still the open root. */
  applyReload(rootId: string, result: R): void;
  refresh(rootId: string, path: string): Promise<void>;
}

export interface SyncLoop {
  /** Queue work for `rootId` (ignored when it is not the open root) and make sure a pass is running. */
  request(rootId: string, req: SyncRequest): void;
}

interface Pending {
  paths: Set<string>;
  rescan: boolean;
  structural: boolean;
}

export function createSyncLoop<R>(deps: SyncDeps<R>): SyncLoop {
  const queue = new Map<string, Pending>();
  let running = false;

  async function run(): Promise<void> {
    if (running) return; // the running loop re-reads the queue after every pass
    running = true;
    try {
      for (;;) {
        const rootId = deps.currentRootId();
        // Anything queued for a folder that is no longer open must not touch the current one.
        for (const key of [...queue.keys()]) if (key !== rootId) queue.delete(key);
        if (!rootId) return;
        const work = queue.get(rootId);
        if (!work) return;
        queue.delete(rootId);
        let result: R;
        try {
          result = await deps.reload(rootId);
        } catch {
          continue; // a failed rescan is skipped; later notices still run
        }
        if (deps.currentRootId() !== rootId) continue; // another folder was opened meanwhile: drop this result, serve the new root's queue
        deps.applyReload(rootId, result);
        const selected = deps.selectedPath();
        if (selected && (work.rescan || work.structural || work.paths.has(selected))) await deps.refresh(rootId, selected);
      }
    } finally {
      running = false;
    }
  }

  return {
    request(rootId, req) {
      if (rootId !== deps.currentRootId()) return;
      const work = queue.get(rootId) ?? { paths: new Set<string>(), rescan: false, structural: false };
      for (const p of req.paths ?? []) work.paths.add(p);
      if (req.rescan) work.rescan = true;
      if (req.structural) work.structural = true;
      queue.set(rootId, work);
      void run();
    },
  };
}
