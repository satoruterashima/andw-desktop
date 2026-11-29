/**
 * Low-performance guard for the Rich scenes: decides when later scenes switch to the lite form
 * (hero frame only, no Deck / spine / text reveal) and when they may come back. Pure logic: the clock, the frame
 * callback and the visibility check are injected, so the decisions are unit-testable without real frames.
 *
 * What a frame watch measures: the frame pacing of ONE scene, from its start until its length plus a short tail.
 * A frame slower than `slowMs` is a slow frame; a scene with `slowFrames` or more slow frames is a slow scene.
 *
 * 1. The incoming document's own first render is not counted as scene cost. A scene that swaps the document
 *    (A / B / C-pick) is told when the new document has been committed (`contentCommitted`, from docEnter's layout
 *    effect). Frames before that commit (the document being parsed / rendered) and the one frame that paints it are
 *    content cost, which the lite form would not remove either; only the frames after them count. This is an event
 *    (the commit), not a fixed delay.
 *    - Late commit: so a commit near the end of the scene still leaves evidence, the watch runs on after the commit
 *      until `minFrames` frames are counted, at most `extendMs` after the commit; a commit that has not come by the end
 *      of the window is waited for at most `extendMs`. If it never comes, every frame counts (the scene showed no new
 *      document at all, so no document render can be in it… except an extremely slow one; see Limits).
 *    - Cut short: a newer scene that starts before this scene's document was committed discards this watch (it
 *      holds only the incoming document's render, never a finished scene). Each watch is evaluated exactly once.
 *    - Limits: frames before the commit are not evidence, so animation cost that occurs ONLY while a document is still
 *      being rendered, and is gone once it has painted, is not detected here. On a renderer that is really overloaded
 *      the frames after the paint stay slow (the text reveal and the scene tail still run there), the palette opening
 *      counts every frame, and a scene with no commit within the window + `extendMs` counts every frame.
 * 2. One slow scene is not enough on its own (a cold first render, a background hiccup): the guard trips after
 *    `slowScenesToTrip` slow scenes in a row, or at once when a single scene shows `severeFrames` slow frames
 *    (a renderer that is really overloaded keeps being protected straight away).
 * 3. Recovery with hysteresis. While degraded, the (lite) scenes keep being watched. Lite comes off only after
 *    `cleanScenesToRecover` clean scenes in a row (enough counted frames, none slower than `stableMs`, which is well
 *    below `slowMs`) AND a cooldown since the trip that doubles with every further trip. A slow scene while degraded
 *    restarts the cooldown (sustained load keeps the lite form). After `maxTrips` trips the session keeps the lite form.
 *
 * Scope: one renderer session (this module's state lives as long as the window's page; it is never persisted and it is
 * not per document). Opening a folder or switching documents never resets it; only a clean measurement does. A watch
 * whose page was hidden, or which saw a frame gap longer than `gapMs` (a suspended renderer), is discarded: no evidence
 * either way. Measurement happens only while a scene plays (no idle frame loop, no timers).
 */

export const GUARD = {
  /** A frame slower than this is a slow frame (unchanged from the original guard). */
  slowMs: 50,
  /** This many slow frames make a slow scene (unchanged). */
  slowFrames: 3,
  /** This many slow frames in ONE scene degrade at once. */
  severeFrames: 6,
  /** Otherwise this many slow scenes in a row degrade. */
  slowScenesToTrip: 2,
  /** The watch runs for the scene length plus this tail (unchanged). */
  tailMs: 120,
  /** Recovery: every counted frame of a clean scene is at most this long (hysteresis below slowMs). */
  stableMs: 40,
  /** Recovery: a clean scene must have shown at least this many counted frames. */
  minFrames: 8,
  /** Recovery: this many clean scenes in a row. */
  cleanScenesToRecover: 2,
  /** Recovery is not considered sooner than this after the (latest) trip or slow scene; doubles with every further trip. */
  cooldownMs: 5000,
  cooldownMaxMs: 60000,
  /** After this many trips the session keeps the lite form (no oscillation). */
  maxTrips: 3,
  /** A frame gap longer than this means the renderer was suspended / hidden: the watch is discarded. */
  gapMs: 1000,
  /**
   * Late commit: after the new document's commit the watch keeps running until `minFrames` frames have been
   * counted, but never longer than this after the commit. A document-swapping scene whose commit has not come by the
   * end of its window also waits for it at most this long. 600 ms is about one scene length (420–640 ms) and holds
   * 2 excluded + 8 counted frames at 60 Hz, or 2 excluded + 3 slow frames even at 67 ms per frame.
   */
  extendMs: 600,
} as const;

export interface FrameGuardDeps {
  now: () => number;
  raf: (cb: (t: number) => void) => unknown;
  hidden?: () => boolean;
  /** Called when the degraded state actually changes. */
  onChange?: (degraded: boolean) => void;
}

export interface FrameGuardState {
  degraded: boolean;
  trips: number;
  slowStreak: number;
  cleanStreak: number;
  watching: boolean;
}

export interface FrameGuard {
  /** Start watching a scene of `ms` (a newer watch ends the older one, which is still evaluated). */
  watch(ms: number, opts?: { content?: boolean }): void;
  /** The incoming document of the watched scene has just been committed (before its first paint). */
  contentCommitted(): void;
  degraded(): boolean;
  /** Back to the initial state (tests; never called by a document switch or a folder open). */
  reset(): void;
  state(): FrameGuardState;
}

type Frame = { dt: number; afterContent: boolean };
type Watch = {
  t0: number;
  until: number;
  content: boolean;
  committed: boolean;
  committedAt: number;
  ticksSinceCommit: number;
  last: number;
  frames: Frame[];
  discarded: boolean;
  ended: boolean;
};
const countedFrames = (w: Watch): number => w.frames.reduce((n, f) => n + (f.afterContent ? 1 : 0), 0);

export function createFrameGuard(deps: FrameGuardDeps): FrameGuard {
  let degraded = false;
  let trips = 0;
  let degradedAt = 0;
  let slowStreak = 0;
  let cleanStreak = 0;
  let cur: Watch | null = null;

  const setDegraded = (v: boolean): void => {
    if (degraded === v) return;
    degraded = v;
    deps.onChange?.(v);
  };
  const cooldown = (): number => Math.min(GUARD.cooldownMaxMs, GUARD.cooldownMs * 2 ** Math.max(0, trips - 1));

  function evaluate(w: Watch): void {
    if (w.discarded) return;
    // Only frames after the new document's commit + first paint count when the scene swapped a document and the commit was seen.
    const counted = w.content && w.committed ? w.frames.filter((f) => f.afterContent) : w.frames;
    const slow = counted.filter((f) => f.dt > GUARD.slowMs).length;
    if (slow >= GUARD.slowFrames) {
      cleanStreak = 0;
      if (degraded) {
        degradedAt = deps.now(); // still overloaded: the cooldown starts again
        return;
      }
      slowStreak++;
      if (slow >= GUARD.severeFrames || slowStreak >= GUARD.slowScenesToTrip) {
        slowStreak = 0;
        trips++;
        degradedAt = deps.now();
        setDegraded(true);
      }
      return;
    }
    slowStreak = 0;
    if (!degraded) return;
    const clean = counted.length >= GUARD.minFrames && counted.every((f) => f.dt <= GUARD.stableMs);
    cleanStreak = clean ? cleanStreak + 1 : 0;
    if (trips >= GUARD.maxTrips) return;
    if (cleanStreak >= GUARD.cleanScenesToRecover && deps.now() - degradedAt >= cooldown()) {
      cleanStreak = 0;
      setDegraded(false);
    }
  }

  function end(w: Watch): void {
    if (w.ended) return; // evaluated exactly once, whoever ends it (its own last frame, a newer scene, hidden, gap)
    w.ended = true;
    if (cur === w) cur = null;
    evaluate(w);
  }

  /** Should the watch keep running after the frame that ended at `now`? */
  function keepGoing(w: Watch, now: number): boolean {
    if (now - w.t0 < w.until) return true;
    if (!w.content) return false;
    // The scene's own window is over. A document-swapping scene still needs its post-commit evidence:
    if (!w.committed) return now - w.t0 < w.until + GUARD.extendMs; // wait (bounded) for a late commit
    return countedFrames(w) < GUARD.minFrames && now - w.committedAt < GUARD.extendMs;
  }

  return {
    watch(ms, opts = {}) {
      if (cur) {
        // A document-swapping watch cut short by a newer scene before its document was committed holds only the
        // incoming document's render (no post-commit evidence): it is discarded, not evaluated as a finished scene.
        if (cur.content && !cur.committed) cur.discarded = true;
        end(cur);
      }
      const t0 = deps.now();
      const w: Watch = { t0, until: ms + GUARD.tailMs, content: !!opts.content, committed: false, committedAt: 0, ticksSinceCommit: 0, last: t0, frames: [], discarded: false, ended: false };
      cur = w;
      const tick = (now: number): void => {
        if (cur !== w) return; // replaced (and already evaluated) by a newer watch
        if (deps.hidden?.()) {
          w.discarded = true;
          end(w);
          return;
        }
        const dt = now - w.last;
        w.last = now;
        if (dt > GUARD.gapMs) {
          w.discarded = true;
          end(w);
          return;
        }
        // The frame that just ended counts as "after the content" only if it started after the first post-commit frame had
        // begun, i.e. it is neither the commit frame nor the one that paints the new document.
        if (dt > 0) w.frames.push({ dt, afterContent: w.committed && w.ticksSinceCommit >= 2 });
        if (w.committed) w.ticksSinceCommit++;
        if (keepGoing(w, now)) deps.raf(tick);
        else end(w);
      };
      deps.raf(tick);
    },
    contentCommitted() {
      // Only the running document-swapping watch, and only its first commit (a later docEnter cannot move the boundary).
      if (cur && cur.content && !cur.committed) {
        cur.committed = true;
        cur.committedAt = deps.now();
        cur.ticksSinceCommit = 0;
      }
    },
    degraded: () => degraded,
    reset() {
      cur = null;
      trips = 0;
      degradedAt = 0;
      slowStreak = 0;
      cleanStreak = 0;
      setDegraded(false);
    },
    state: () => ({ degraded, trips, slowStreak, cleanStreak, watching: cur !== null }),
  };
}
