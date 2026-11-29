/**
 * Read-only change watcher for one opened root (docs/08_FILE_INDEX_HISTORY.md §1).
 * Uses Node's built-in recursive `fs.watch` (no extra dependency). Events are only a hint: they are filtered, merged and
 * debounced here, and the renderer re-reads through the normal root-bounded IPC. Nothing is ever written.
 * No Electron imports (integration-tested).
 *
 *  - only Markdown files (and directories, which may hold Markdown) inside the root are reported;
 *  - the same exclusions as the scanner (.git, node_modules, dist, …, `.env*`);
 *  - anything reached through a symlink / junction is ignored (never followed outside the root);
 *  - trailing debounce with a max wait, so a burst of saves (or an atomic temp-file + rename) becomes ONE notice;
 *  - a watcher error restarts the watcher with back-off and then reports `rescan`, so a missed event can never stick.
 */
import { promises as fs, watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { EXCLUDED_DIRS } from './scan';
import { MARKDOWN_EXTENSIONS } from './safe-fs';

export interface WatchBatch {
  /** Root-relative, `/`-separated Markdown paths that changed (de-duplicated, capped). */
  paths: string[];
  /** True when the set of files/folders may have changed (create / delete / rename / directory) or events were lost. */
  structural: boolean;
  /** True when individual paths cannot be trusted (overflow, watcher restart, resume): treat everything as possibly changed. */
  rescan: boolean;
}

export interface WatcherOptions {
  debounceMs?: number;
  maxWaitMs?: number;
  maxPaths?: number;
  /** Test hook: replaces fs.watch. */
  watchImpl?: typeof watch;
  restartDelayMs?: number;
}

export interface RootWatcher {
  close(): void;
  /** Force a `rescan` batch (sleep resume, window regained focus after a long time…). */
  rescan(): void;
  readonly closed: boolean;
}

const isMarkdown = (name: string) => MARKDOWN_EXTENSIONS.includes(path.extname(name).toLowerCase());

export function startRootWatcher(realRoot: string, onBatch: (batch: WatchBatch) => void, onProblem: (message: string) => void, options: WatcherOptions = {}): RootWatcher {
  const debounceMs = options.debounceMs ?? 250;
  const maxWaitMs = options.maxWaitMs ?? 1000;
  const maxPaths = options.maxPaths ?? 200;
  const watchFn = options.watchImpl ?? watch;
  let closed = false;
  let watcher: FSWatcher | null = null;
  let timer: NodeJS.Timeout | undefined;
  let restartTimer: NodeJS.Timeout | undefined;
  let firstAt = 0;
  let pending = new Map<string, { eventType: string }>();
  let forceRescan = false;
  let restartAttempt = 0;

  async function relevantPaths(items: Map<string, { eventType: string }>): Promise<{ paths: string[]; structural: boolean; truncated: boolean }> {
    const linkCache = new Map<string, boolean>();
    const isLinkDir = async (rel: string): Promise<boolean> => {
      const cached = linkCache.get(rel);
      if (cached !== undefined) return cached;
      let link = false;
      try {
        link = (await fs.lstat(path.join(realRoot, ...rel.split('/')))).isSymbolicLink();
      } catch {
        link = false; // already gone: nothing to follow
      }
      linkCache.set(rel, link);
      return link;
    };
    const out = new Set<string>();
    let structural = false;
    for (const [rel, info] of items) {
      const parts = rel.split('/');
      const last = parts.length - 1;
      if (parts.slice(0, last).some((p) => EXCLUDED_DIRS.has(p.toLowerCase()) || p.startsWith('.env'))) continue;
      if (parts[last]!.startsWith('.env') || EXCLUDED_DIRS.has(parts[last]!.toLowerCase())) continue;
      // never follow a symlink / junction: an event reported through one is ignored
      let viaLink = false;
      for (let i = 1; i < parts.length && !viaLink; i++) viaLink = await isLinkDir(parts.slice(0, i).join('/'));
      if (viaLink) continue;
      const name = parts[parts.length - 1]!;
      if (isMarkdown(name)) {
        out.add(rel);
        if (info.eventType === 'rename') structural = true;
        continue;
      }
      // not a Markdown name: only a directory being created / removed / renamed (it may contain Markdown) matters;
      // a 'change' of a directory just means something inside it changed (reported by its own event)
      if (info.eventType !== 'rename') continue;
      let st;
      try {
        st = await fs.lstat(path.join(realRoot, ...parts));
      } catch {
        st = null;
      }
      if (st?.isSymbolicLink()) continue;
      if (st ? st.isDirectory() : !name.includes('.')) structural = true;
    }
    return { paths: [...out].slice(0, maxPaths), structural, truncated: out.size > maxPaths };
  }

  async function flush(): Promise<void> {
    timer = undefined;
    firstAt = 0;
    const items = pending;
    let rescan = forceRescan;
    pending = new Map();
    forceRescan = false;
    if (closed) return;
    const { paths, structural, truncated } = await relevantPaths(items);
    if (closed) return;
    // When the path list had to be cut, the notice cannot say which files changed - the receiver must rescan (once per batch),
    // otherwise a selected document that fell outside the first maxPaths entries would stay stale.
    if (truncated) rescan = true;
    if (paths.length === 0 && !structural && !rescan) return;
    onBatch({ paths, structural: structural || rescan, rescan });
  }

  function schedule(): void {
    const now = Date.now();
    if (firstAt === 0) firstAt = now;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void flush(), Math.max(0, Math.min(debounceMs, firstAt + maxWaitMs - now)));
  }

  function attach(): void {
    if (closed) return;
    try {
      const w = watchFn(realRoot, { recursive: true, persistent: false }, (eventType, filename) => {
        if (closed) return;
        if (!filename) {
          forceRescan = true; // the platform did not say which file
        } else {
          const rel = String(filename).split(path.sep).join('/').replace(/^\/+/, '');
          if (rel === '' || rel.startsWith('..')) return;
          pending.set(rel, { eventType: eventType === 'rename' || pending.get(rel)?.eventType === 'rename' ? 'rename' : 'change' });
          if (pending.size > 2000) forceRescan = true;
        }
        schedule();
      });
      watcher = w;
      w.on('error', () => { if (watcher === w) problem('フォルダの監視でエラーが発生しました。再接続します。'); });
      w.on('close', () => { if (!closed && watcher === w) problem('フォルダの監視が停止しました。再接続します。'); });
      if (restartAttempt > 0) {
        restartAttempt = 0;
        forceRescan = true; // events may have been missed while it was down
        schedule();
      }
    } catch {
      problem('フォルダの監視を開始できませんでした。再接続します。');
    }
  }

  function problem(message: string): void {
    if (closed) return;
    onProblem(message);
    const dead = watcher;
    watcher = null; // before close(): the 'close' event of the old watcher must not report again
    try {
      dead?.close();
    } catch {
      // already closed
    }
    if (restartTimer) return;
    const delay = Math.min(30000, (options.restartDelayMs ?? 1000) * 2 ** restartAttempt);
    restartAttempt += 1;
    restartTimer = setTimeout(() => {
      restartTimer = undefined;
      attach();
    }, delay);
  }

  attach();
  return {
    get closed() {
      return closed;
    },
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      if (restartTimer) clearTimeout(restartTimer);
      try {
        watcher?.close();
      } catch {
        // ignore
      }
      watcher = null;
      pending.clear();
    },
    rescan() {
      if (closed) return;
      forceRescan = true;
      schedule();
    },
  };
}
