/**
 * The Rich low-performance guard — what counts as a slow scene, when it trips, and when it recovers.
 * Frames and the clock are simulated (no real rAF, no timing dependence).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createFrameGuard, GUARD, type FrameGuard } from '../../src/renderer/fx/frame-guard';

let clock = 0;
let queue: Array<(t: number) => void> = [];
let hidden = false;
let changes: boolean[] = [];
let g: FrameGuard;

beforeEach(() => {
  clock = 1000;
  queue = [];
  hidden = false;
  changes = [];
  g = createFrameGuard({ now: () => clock, raf: (cb) => queue.push(cb), hidden: () => hidden, onChange: (v) => changes.push(v) });
});

/** One frame of `dt` ms: advances the clock and runs the frame callbacks queued for it. */
function frame(dt: number): void {
  clock += dt;
  const q = queue.splice(0);
  for (const cb of q) cb(clock);
}
/**
 * Plays one watched scene whose frames are `dts`; the watch length is chosen so the last frame ends it.
 * `commitAfter`: call contentCommitted() after this many frames (a document-swapping scene).
 */
function scene(dts: number[], opts: { content?: boolean; commitAfter?: number } = {}): void {
  const total = dts.reduce((a, b) => a + b, 0);
  // -0.5: the last frame (never an earlier one) ends the watch despite float sums
  g.watch(total - GUARD.tailMs - 0.5, { content: opts.content ?? opts.commitAfter !== undefined });
  dts.forEach((dt, i) => {
    if (opts.commitAfter === i) g.contentCommitted();
    frame(dt);
  });
  // A document-swapping watch may run on after the scene (late / missing commit): finish it with smooth frames.
  for (let i = 0; i < 100 && g.state().watching; i++) frame(16.7);
  expect(g.state().watching, 'the watch ended').toBe(false);
}
const smooth = (n = 30) => Array<number>(n).fill(16.7);
/** A smooth scene with `k` slow (67 ms) frames in it. */
const withSlow = (k: number, ms = 67) => [...smooth(10), ...Array<number>(k).fill(ms), ...smooth(10)];
const idle = (ms: number) => { clock += ms; };

describe('frame guard: threshold', () => {
  it('a frame of exactly 50 ms is not slow; 2 slow frames are not a slow scene; 3 are', () => {
    scene(withSlow(5, 50));
    expect(g.state().slowStreak).toBe(0);
    scene(withSlow(2));
    expect(g.state().slowStreak).toBe(0);
    scene(withSlow(3));
    expect(g.state().slowStreak).toBe(1);
    expect(g.degraded(), 'one slow scene alone does not degrade').toBe(false);
  });

  it('two slow scenes in a row degrade (onChange fires once)', () => {
    scene(withSlow(3));
    scene(withSlow(4));
    expect(g.degraded()).toBe(true);
    expect(changes).toEqual([true]);
    expect(g.state().trips).toBe(1);
  });

  it('a smooth scene between two slow ones breaks the streak', () => {
    scene(withSlow(3));
    scene(smooth());
    scene(withSlow(3));
    expect(g.degraded()).toBe(false);
  });

  it('a single scene with 6 slow frames degrades at once (a really overloaded renderer is protected straight away)', () => {
    scene(withSlow(GUARD.severeFrames));
    expect(g.degraded()).toBe(true);
  });
});

describe('frame guard: the incoming document\'s own render is not scene cost', () => {
  it('slow frames before the commit and the first-paint frame are not counted, even twice in a row', () => {
    // 4 slow frames while the new document is parsed / rendered, the commit, then a slow first paint, then smooth frames.
    const dts = [67, 83, 100, 67, 16.7, 100, ...smooth(25)];
    scene(dts, { commitAfter: 4 }); // commit happens before frame index 4 ends; frame 4 (commit frame) and 5 (paint) are excluded
    scene(dts, { commitAfter: 4 });
    expect(g.state().slowStreak).toBe(0);
    expect(g.degraded()).toBe(false);
  });

  it('slow frames AFTER the new document has painted still count (the scene itself is heavy)', () => {
    const dts = [16.7, 16.7, 16.7, 67, 67, 67, ...smooth(10)];
    scene(dts, { commitAfter: 0 });
    expect(g.state().slowStreak).toBe(1);
    scene(dts, { commitAfter: 0 });
    expect(g.degraded()).toBe(true);
  });

  it('a document-swapping scene whose commit never comes inside the watch counts every frame (no blind spot)', () => {
    scene(withSlow(3), { content: true });
    scene(withSlow(3), { content: true });
    expect(g.degraded()).toBe(true);
  });

  it('a commit reported for a scene that swaps nothing (palette opening) is ignored', () => {
    g.watch(500, { content: false });
    frame(67); frame(67);
    g.contentCommitted();
    for (const dt of [67, ...smooth(40)]) frame(dt);
    expect(g.state().slowStreak).toBe(1);
  });
});

/** Plays frames until the running watch ends (or `max` frames); returns how many frames it took. */
function drain(dt: number, max = 200): number {
  let n = 0;
  while (g.state().watching && n < max) { frame(dt); n++; }
  return n;
}

describe('frame guard: a late document commit still leaves evidence (bounded)', () => {
  // A scene of 420 ms (Scene B) watches 540 ms. Heavy renderer: every frame 67 ms. The commit lands on the frame that
  // would have been the last one of the window.
  function lateCommitScene(): void {
    g.watch(420, { content: true });
    for (let i = 0; i < 7; i++) frame(67); // 469 ms: still inside the 540 ms window
    g.contentCommitted();
    frame(67); // 536 ms (commit frame, excluded)
    frame(67); // 603 ms (first paint, excluded) — the old watch would have ended here with nothing counted
    drain(67);
  }

  it('heavy frames after a commit at the very end of the window are counted (7 slow frames in the extension: at once)', () => {
    lateCommitScene();
    expect(g.degraded(), 'the extension counted the post-paint slow frames').toBe(true);
  });

  it('a late commit with a moderately heavy tail (3 slow frames) is a slow scene; two in a row degrade', () => {
    const scene3 = () => {
      g.watch(420, { content: true });
      for (let i = 0; i < 7; i++) frame(67);
      g.contentCommitted();
      frame(67); frame(67); // excluded
      frame(67); frame(67); frame(67); // counted slow
      drain(16.7);
    };
    scene3();
    expect(g.state().slowStreak).toBe(1);
    expect(g.degraded()).toBe(false);
    scene3();
    expect(g.degraded()).toBe(true);
  });

  it('the extension stops once minFrames frames are counted (no longer than needed)', () => {
    g.watch(420, { content: true });
    for (let i = 0; i < 30; i++) frame(16.7); // 501 ms
    g.contentCommitted();
    const n = drain(16.7);
    expect(n, '2 excluded + 8 counted frames').toBe(2 + GUARD.minFrames);
  });

  it('the extension is capped at extendMs after the commit (slow frames never keep it alive)', () => {
    g.watch(420, { content: true });
    for (let i = 0; i < 30; i++) frame(16.7);
    g.contentCommitted();
    const t = clock;
    drain(200); // 200 ms frames: < 8 frames counted before the cap
    expect(clock - t).toBeLessThanOrEqual(GUARD.extendMs + 200);
    expect(clock - t).toBeGreaterThanOrEqual(GUARD.extendMs);
    expect(queue.length, 'no frame loop left').toBe(0);
  });

  it('a commit that is late but within the wait is honoured; pre-commit cold render is still excluded', () => {
    g.watch(420, { content: true });
    for (let i = 0; i < 10; i++) frame(83); // 830 ms of cold render: past the 540 ms window, within +600 ms
    expect(g.state().watching, 'still waiting for the commit').toBe(true);
    g.contentCommitted();
    drain(16.7);
    expect(g.state().slowStreak).toBe(0);
  });

  it('no commit at all: the watch ends at window + extendMs and counts every frame (conservative)', () => {
    g.watch(420, { content: true });
    const t = clock;
    for (let i = 0; i < 3; i++) frame(67);
    drain(16.7);
    expect(clock - t).toBeGreaterThanOrEqual(420 + GUARD.tailMs + GUARD.extendMs);
    expect(clock - t).toBeLessThan(420 + GUARD.tailMs + GUARD.extendMs + 17);
    expect(g.state().slowStreak, 'the 3 slow frames count without a commit').toBe(1);
  });

  it('a page hidden during the extension discards the watch', () => {
    g.watch(420, { content: true });
    for (let i = 0; i < 7; i++) frame(67);
    g.contentCommitted();
    frame(67); frame(67); // past the window: now in the extension
    expect(g.state().watching).toBe(true);
    hidden = true;
    frame(67);
    hidden = false;
    expect(g.state().watching).toBe(false);
    expect(g.state().slowStreak).toBe(0);
  });

  it('sustained 50+ ms load with late commits still degrades and keeps the lite form', () => {
    lateCommitScene();
    lateCommitScene();
    expect(g.degraded()).toBe(true);
    idle(GUARD.cooldownMaxMs);
    lateCommitScene();
    lateCommitScene();
    expect(g.degraded()).toBe(true);
  });
});

describe('frame guard: cut-short watches and stale commits', () => {
  it('watches replaced before their commit (rapid switching to cold documents) are discarded, never a false degrade', () => {
    for (let i = 0; i < 5; i++) {
      g.watch(420, { content: true });
      frame(83); frame(100); frame(67); frame(67);
    }
    g.watch(420, { content: true });
    expect(g.degraded()).toBe(false);
    expect(g.state().slowStreak).toBe(0);
  });

  it('a discarded watch neither breaks a slow streak nor counts as clean', () => {
    scene(withSlow(3)); // slow #1
    g.watch(420, { content: true }); frame(16.7); frame(16.7); // cut short before commit
    scene(withSlow(3)); // slow #2 — still consecutive
    expect(g.degraded()).toBe(true);
    idle(GUARD.cooldownMs);
    scene(smooth()); // clean #1
    g.watch(420, { content: true }); for (let i = 0; i < 20; i++) frame(16.7); // cut short before commit: no evidence
    scene(smooth()); // clean #2
    expect(g.degraded(), 'the discarded watch did not reset the clean streak either').toBe(false);
  });

  it('a watch replaced AFTER its commit is evaluated on its post-paint frames', () => {
    g.watch(420, { content: true });
    frame(83); g.contentCommitted(); frame(16.7); frame(16.7); frame(67); frame(67); frame(67);
    g.watch(420, { content: false });
    expect(g.state().slowStreak, 'heavy scene after its paint still counts').toBe(1);
  });

  it('a normal finish after commit, then a switch: each scene is evaluated once', () => {
    scene(withSlow(3), { commitAfter: 0 });
    expect(g.state().slowStreak).toBe(1);
    g.watch(420, { content: true }); // nothing to end: the previous watch already ended
    expect(g.state().slowStreak).toBe(1);
  });

  it('continuous load is still caught when the user keeps switching: the scene that completes is evaluated', () => {
    const heavyBurst = () => {
      for (let i = 0; i < 3; i++) { g.watch(420, { content: true }); frame(67); frame(67); } // cut short, discarded
      g.watch(420, { content: true }); frame(67); g.contentCommitted(); drain(67); // completes: post-paint frames slow
    };
    heavyBurst();
    heavyBurst();
    expect(g.degraded()).toBe(true);
  });

  it('only the first commit of a watch is used; a commit with no running watch or for a non-swapping scene is ignored', () => {
    g.contentCommitted(); // nothing running
    g.watch(420, { content: true });
    frame(16.7); g.contentCommitted(); frame(16.7); frame(16.7);
    for (let i = 0; i < 5; i++) frame(67); // counted (post-paint)
    g.contentCommitted(); // a second docEnter cannot move the boundary to hide these
    drain(16.7);
    expect(g.state().slowStreak).toBe(1);
  });

  it('re-entry: a newer watch started from inside the old watch\'s frame cycle leaves exactly one loop', () => {
    g.watch(420, { content: false });
    frame(16.7);
    g.watch(420, { content: false });
    g.watch(420, { content: false });
    frame(16.7);
    expect(queue.length, 'only the newest watch keeps a frame callback').toBe(1);
    drain(16.7);
    expect(queue.length).toBe(0);
  });
});

/** Trip the guard with two slow scenes. */
function trip(): void {
  scene(withSlow(3));
  scene(withSlow(3));
  expect(g.degraded()).toBe(true);
}

describe('frame guard: recovery', () => {
  it('sustained load keeps the lite form: slow lite scenes restart the cooldown, nothing recovers', () => {
    trip();
    for (let i = 0; i < 6; i++) {
      idle(GUARD.cooldownMaxMs);
      scene(withSlow(3));
    }
    scene(smooth());
    expect(g.degraded(), 'one clean scene is not enough').toBe(true);
    expect(changes).toEqual([true]);
  });

  it('temporary load: after the cooldown, two clean scenes in a row bring the full form back', () => {
    trip();
    idle(GUARD.cooldownMs);
    scene(smooth());
    expect(g.degraded()).toBe(true);
    scene(smooth());
    expect(g.degraded()).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it('clean scenes inside the cooldown do not recover; the streak is kept until the cooldown has passed', () => {
    trip();
    scene(smooth());
    scene(smooth());
    scene(smooth());
    expect(g.degraded()).toBe(true);
    idle(GUARD.cooldownMs);
    scene(smooth());
    expect(g.degraded()).toBe(false);
  });

  it('hysteresis: frames between 40 and 50 ms are neither slow nor clean, so they never recover the full form', () => {
    trip();
    idle(GUARD.cooldownMs);
    scene(Array<number>(30).fill(45));
    scene(Array<number>(30).fill(45));
    expect(g.degraded()).toBe(true);
  });

  it('a scene with too few frames is not evidence of stability', () => {
    trip();
    idle(GUARD.cooldownMs);
    scene(smooth(GUARD.minFrames - 1).concat([130])); // ends the watch; 1 long frame makes it non-clean anyway
    scene(smooth(GUARD.minFrames - 1));
    expect(g.degraded()).toBe(true);
  });

  it('re-degrading doubles the cooldown, and after 3 trips the session keeps the lite form (no oscillation)', () => {
    trip();
    idle(GUARD.cooldownMs);
    scene(smooth()); scene(smooth());
    expect(g.degraded()).toBe(false);
    trip(); // second trip: cooldown is now 2x
    idle(GUARD.cooldownMs);
    scene(smooth()); scene(smooth());
    expect(g.degraded(), 'the doubled cooldown has not passed yet').toBe(true);
    idle(GUARD.cooldownMs);
    scene(smooth()); scene(smooth());
    expect(g.degraded()).toBe(false);
    trip(); // third trip
    idle(GUARD.cooldownMaxMs * 2);
    for (let i = 0; i < 5; i++) scene(smooth());
    expect(g.degraded()).toBe(true);
    expect(g.state().trips).toBe(GUARD.maxTrips);
  });
});

describe('frame guard: invalid observations and lifecycle', () => {
  it('a watch that sees the page hidden is discarded (no slow scene, no trip)', () => {
    g.watch(400, {});
    frame(67); frame(67); frame(67);
    hidden = true;
    frame(16.7);
    expect(g.state().watching).toBe(false);
    hidden = false;
    scene(withSlow(3));
    expect(g.degraded(), 'the hidden scene was not evidence').toBe(false);
  });

  it('a frame gap longer than 1 s (suspended renderer) discards the watch', () => {
    g.watch(400, {});
    frame(67); frame(67); frame(GUARD.gapMs + 1);
    expect(g.state().watching).toBe(false);
    expect(g.state().slowStreak).toBe(0);
  });

  it('a newer scene ends the older watch (which is still evaluated) and its pending frame callbacks are ignored', () => {
    g.watch(400, {});
    frame(67); frame(67); frame(67);
    g.watch(400, {}); // rapid switch: the first watch is evaluated now (3 slow frames = a slow scene)
    expect(g.state().slowStreak).toBe(1);
    for (const dt of smooth(40)) frame(dt);
    expect(g.state().watching).toBe(false);
    expect(g.state().slowStreak).toBe(0);
    expect(queue.length, 'no frame loop is left running after the watch').toBe(0);
  });

  it('no frame loop runs when no scene is watched', () => {
    scene(smooth());
    expect(queue.length).toBe(0);
  });

  it('reset() returns to the initial state', () => {
    trip();
    g.reset();
    expect(g.state()).toEqual({ degraded: false, trips: 0, slowStreak: 0, cleanStreak: 0, watching: false });
    expect(changes).toEqual([true, false]);
  });
});
