/**
 * Rich-only SCENES: three whole-screen transitions that behave like a game's menu hub.
 *
 *   A  dashboard -> document   the pressed card becomes the document panel (shared element), the other cards stow away,
 *                              the side panels settle in with a delay.
 *   B  document A -> document B  the sidebar indicator follows, the old document recedes into depth, a frame unfolds from the
 *                              pressed row to the new document, the TOC builds up.
 *   C  search -> result -> document  the palette unfolds from the search control, the app steps back (depth), the chosen result row
 *                              becomes the document panel while the palette folds into that row.
 *
 * Principles taken from the references: cause & effect (the pressed thing is the origin of what
 * follows), spatial continuity (shared frame), choreography (one hero, a few supporting moves with delay),
 * mass & depth (spring-like overshoot, scale-back of the previous layer) and tactile feedback.
 *
 * Title position is fixed: the document's own heading never travels,
 * never scales, never gets cloned into a moving overlay — it only ever appears/disappears by opacity at its real,
 * final layout position (see "title-in" entrance and the exit's opacity-only budget below). This rules out a whole
 * category of effects for every scene, not just the obviously text-shaped ones: no flying/cloned title (removed; see
 * git history for `snapshotText`/`playFly`), no ancestor transform that would carry the title along for the ride,
 * and no document-name text duplicated into a growing/zooming overlay (heroFrame's row/result overlays and the Deck surface shells
 * carry no text at all — only Scene A's dashboard-card clone does, and a project card's own label is not a document
 * title).
 *
 * Safety: every entry point starts with richFxOn() (Standard / Subtle / Off / OS reduce-motion never reach this code);
 * overlay nodes are aria-hidden, inert and pointer-events:none (real content, focus and clicks are never touched); everything is a
 * one-shot WAAPI animation that is cancelled by Escape / resize / level change / a newer scene; the number of nodes is capped,
 * and a low-performance guard drops the decorative parts (siblings, depth) first.
 */
import { cssDurationMs } from '../motion';
import { createFrameGuard } from './frame-guard';
import { fxBox, fxMount, fxTrack, lastOrigin, onFxCancel, richFxOn, type FxRect } from './rich';

const px = (n: number) => `${Math.round(n * 10) / 10}px`;
const rectOf = (el: Element): FxRect => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};
const root = () => document.documentElement;

/* ---------------------------------------------------------------------------------------------- low-performance guard */

// The decisions (what counts, when to trip, when to recover) live in frame-guard.ts; this wires it to real frames and the DOM.
const guard = createFrameGuard({
  now: () => performance.now(),
  raf: (cb) => requestAnimationFrame(cb),
  hidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
  onChange: (lite) => {
    if (lite) root().dataset.fxLite = '1';
    else delete root().dataset.fxLite;
  },
});
/** True on a weak device (<= 2 logical cores), or while this session's frame guard holds the lite form (see frame-guard.ts). */
export function sceneLite(): boolean {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 0;
  return guard.degraded() || (cores > 0 && cores <= 2);
}
/** Back to the initial guard state. Tests only: a document switch / folder open never resets the guard (recovery is measured). */
export function resetSceneDegrade(): void {
  guard.reset();
  delete root().dataset.fxLite;
}
/** Watches frame pacing while a scene plays (`content`: the scene swaps the document, whose own first render is not counted). */
function watchFrames(ms: number, content: boolean): void {
  if (typeof requestAnimationFrame !== 'function') return;
  guard.watch(ms, { content });
}

/* ---------------------------------------------------------------------------------------------------- scene bookkeeping */

type Kind = 'A' | 'B' | 'C';
let pending: { kind: Kind; at: number } | null = null;
let pickedRow: { rect: FxRect; at: number; ms: number } | null = null;
const sceneAnims = new Set<Animation>();
const classTimers = new Map<string, number>();
const PENDING_TTL = 1800;

function track(a: Animation, node?: HTMLElement): void {
  sceneAnims.add(a);
  fxTrack(a, node);
  a.addEventListener('finish', () => sceneAnims.delete(a), { once: true });
  a.addEventListener('cancel', () => sceneAnims.delete(a), { once: true });
}
function sceneClass(name: string, ms: number): void {
  const h = root();
  window.clearTimeout(classTimers.get(name));
  h.classList.add(name);
  classTimers.set(name, window.setTimeout(() => { h.classList.remove(name); classTimers.delete(name); }, ms));
}
function clearClass(name: string): void {
  window.clearTimeout(classTimers.get(name));
  classTimers.delete(name);
  root().classList.remove(name);
}
/** A newer scene replaces the older one at once (rapid clicks never stack up). */
function cancelScene(): void {
  for (const a of [...sceneAnims]) a.cancel();
  sceneAnims.clear();
  pending = null;
  clearClass('fx-scene-a');
  clearClass('fx-scene-b');
  clearClass('fx-scene-b-deck');
  clearClass('fx-scene-c');
  deckCleanup();
  dropSpine();
}
onFxCancel(() => {
  sceneAnims.clear();
  pending = null;
  pickedRow = null;
  for (const n of ['fx-scene-a', 'fx-scene-b', 'fx-scene-b-deck', 'fx-scene-c', 'fx-palette-open']) clearClass(n);
  document.querySelectorAll('dialog.fx-picking').forEach((d) => { d.classList.remove('fx-picking'); d.removeAttribute('inert'); });
  document.querySelector('.palette')?.classList.remove('fx-opening');
});

/** True while a scene A / C is already choreographing the next document (B must not add a second hero). */
export function sceneIsClaimed(): boolean {
  return pending !== null && performance.now() - pending.at < PENDING_TTL && pending.kind !== 'B';
}

/* ------------------------------------------------------------------------------------------------------- shared pieces */

/** The area a new document occupies (visible part of the sheet, or the content column when there is no sheet yet). */
export function targetRect(): FxRect | null {
  const el = document.querySelector('.doc-sheet') ?? document.querySelector('.canvas-inner') ?? document.querySelector('.canvas');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const top = Math.max(r.top, 44);
  const bottom = Math.min(r.bottom, window.innerHeight - 8);
  if (bottom - top < 80 || r.width < 120) return null;
  return { left: r.left, top, width: r.width, height: bottom - top };
}

/** A visual copy of a real element, made harmless: no ids, not focusable, inert, fixed to the size it had. */
function copyOf(el: Element, size: FxRect): HTMLElement {
  const c = el.cloneNode(true) as HTMLElement;
  c.removeAttribute('id');
  c.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  for (const n of [c, ...c.querySelectorAll('a, button, input, [tabindex]')]) if (n.matches('a, button, input, [tabindex]')) n.setAttribute('tabindex', '-1');
  c.setAttribute('inert', '');
  c.setAttribute('aria-hidden', 'true');
  c.classList.remove('fx-press');
  c.style.cssText += `;position:absolute;left:0;top:0;width:${px(size.width)};height:${px(size.height)};margin:0;translate:none;scale:none;animation:none;transition:none;pointer-events:none;`;
  return c;
}

const SPRING = 'cubic-bezier(0.16, 1, 0.3, 1.05)';

/** Resolve any CSS colour expression (var(), color-mix()) to the computed colour, so WAAPI can interpolate it. */
function colorOf(css: string): string {
  const probe = document.createElement('div');
  probe.style.cssText = `position:absolute;visibility:hidden;background-color:${css}`;
  document.body.append(probe);
  const c = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return c || 'transparent';
}
const HERO_LIFT = 0.5; // the share of the stage spent moving; the rest is the hero dissolving into the real document

/**
 * The hero: the pressed element itself (a visible copy of the real card / row) turning into the document panel.
 *  - starts exactly on `from` with the element's own look, so swapping the real element for it is invisible;
 *  - its position, size, corner radius AND surface colour change continuously into the document sheet's (shared element);
 *  - a card's content is scaled up with it (the card zooms into the panel, Scene A only — see `cloneContent` below);
 *  - once it has landed it dissolves into the real document that has been entering underneath.
 * It is a panel in the document's own colours (no accent glow / outline): the light never plays the lead.
 * `cloneContent` (default true): Scene A clones the pressed card's own content (its own label, not a document title)
 * because the zoom read depends on it. Scene B / C pass `cloneContent: false` — the row / result row they grow from
 * carries no cloned text into the moving overlay (a document's title must never be
 * duplicated into something that moves or fades mid-flight; the row itself may stay exactly where it is).
 */
function heroFrame(from: FxRect, to: FxRect, ms: number, opts: { clone?: Element | null; fromBg: string; zoom?: boolean; delay?: number; cloneContent?: boolean }): HTMLElement | null {
  if (ms <= 0 || typeof Element.prototype.animate !== 'function') return null;
  const node = fxBox('fx-hero', from);
  node.style.backgroundColor = opts.fromBg;
  const toBg = colorOf('var(--andw-doc-bg)');
  const sheet = document.querySelector('.doc-sheet');
  const r0 = opts.clone ? getComputedStyle(opts.clone).borderTopLeftRadius || '12px' : '12px';
  const r1 = sheet ? getComputedStyle(sheet).borderTopLeftRadius || '16px' : '16px';
  node.style.borderRadius = r0;
  let content: HTMLElement | null = null;
  if (opts.clone && opts.cloneContent !== false) {
    content = copyOf(opts.clone, from);
    content.style.transformOrigin = '0 0';
    node.append(content);
  }
  fxMount(node);
  const geo = (r: FxRect) => ({ left: px(r.left), top: px(r.top), width: px(r.width), height: px(r.height) });
  const delay = opts.delay ?? 0;
  track(
    node.animate(
      [
        { ...geo(from), backgroundColor: opts.fromBg, borderRadius: r0, opacity: 1, offset: 0, easing: SPRING },
        { ...geo(to), backgroundColor: toBg, borderRadius: r1, opacity: 1, offset: HERO_LIFT },
        { ...geo(to), backgroundColor: toBg, borderRadius: r1, opacity: 0, offset: 1 },
      ],
      { duration: ms, delay, fill: 'both' },
    ),
    node,
  );
  if (content && typeof content.animate === 'function') {
    const k = opts.zoom ? Math.min(2.1, Math.max(1, to.width / Math.max(1, from.width))) : 1;
    track(
      content.animate(
        [
          { transform: 'scale(1)', opacity: 1, offset: 0, easing: SPRING },
          { transform: `scale(${k})`, opacity: opts.zoom ? 0.95 : 0.6, offset: HERO_LIFT * 0.55 },
          { transform: `scale(${k})`, opacity: 0, offset: HERO_LIFT },
          { transform: `scale(${k})`, opacity: 0, offset: 1 },
        ],
        { duration: ms, delay, fill: 'both' },
      ),
    );
  }
  return node;
}

/** The other cards leave the stage: each drifts away from the chosen card, shrinks and fades, with a small delay by order. */
function stowAway(chosen: Element, others: Element[]): void {
  const c = rectOf(chosen);
  const cx = c.left + c.width / 2;
  const cy = c.top + c.height / 2;
  others.slice(0, 7).forEach((el, i) => {
    const r = rectOf(el);
    if (r.width < 40 || r.top + r.height < 0) return;
    const dx = r.left + r.width / 2 - cx;
    const dy = r.top + r.height / 2 - cy;
    const len = Math.hypot(dx, dy) || 1;
    const node = fxBox('fx-clone', r);
    node.append(copyOf(el, r));
    fxMount(node);
    const a = node.animate(
      [
        { transform: 'translate3d(0,0,0) scale(1)', opacity: 1 },
        { transform: `translate3d(${(dx / len) * 56}px, ${(dy / len) * 40}px, 0) scale(0.9)`, opacity: 0 },
      ],
      { duration: 300, delay: 40 + i * 32, easing: 'cubic-bezier(0.5, 0, 0.8, 0.4)', fill: 'both' },
    );
    track(a, node);
  });
}

/** Called when a document has just been shown: releases any Scene A / C claim now that the destination is visible.
 *  This used to also land a cloned, flying title (`playFly`/`snapshotText`); that
 *  whole mechanism is removed — the title never travels, so there is nothing left to land. */
export function finishScene(): void {
  pending = null;
  guard.contentCommitted(); // the new document is committed (docEnter's layout effect): its own render is not scene cost
  // Deck: the new document may be a different size than the one the shell was aimed at — re-aim its resting box once
  // (a single layout write, not per frame) so it lands exactly on the real sheet and the hand-over is seamless.
  if (deckState) {
    const box = sheetBox(deckState.host);
    if (box) placeShell(deckState.shell, box, deckState.host);
  }
}

/* ------------------------------------------------------------------------------------------------ Scene A: dashboard -> doc */

function startDashboardToDoc(button: Element): void {
  if (!richFxOn()) return;
  const ms = cssDurationMs('--fx-scene-a');
  if (ms <= 0) return;
  cancelScene();
  const card = button.closest('.project-card') ?? button;
  const from = rectOf(card);
  if (from.width < 40) return;
  const others = [...document.querySelectorAll('.overview .project-card')].filter((c) => c !== card);
  pending = { kind: 'A', at: performance.now() }; // the card itself zooms into the panel (its own label, not a document title)
  // The real card disappears on the next render; its copy is already standing on the same spot, so the swap is invisible.
  const cardBg = getComputedStyle(card).backgroundColor || colorOf('var(--andw-surface)');
  const standIn = fxBox('fx-hero', from);
  standIn.style.backgroundColor = cardBg;
  standIn.style.borderRadius = getComputedStyle(card).borderTopLeftRadius;
  standIn.append(copyOf(card, from));
  fxMount(standIn);
  const lite = sceneLite();
  if (!lite) stowAway(card, others);
  sceneClass('fx-scene-a', ms + 700);
  watchFrames(ms, true);
  // Wait for the document layout (a frame or two), then let the hero grow into it.
  let tries = 0;
  const go = () => {
    const to = targetRect();
    if (!to && ++tries < 8) { requestAnimationFrame(go); return; }
    standIn.remove();
    if (to) heroFrame(from, to, ms, { clone: card, fromBg: cardBg, zoom: true });
  };
  requestAnimationFrame(() => requestAnimationFrame(go));
}

/* ------------------------------------------------------------------------------------------------- Scene B: doc A -> doc B */

/**
 * Deck preview (trial, default OFF): true only when the Scene-B-only "Layered Document Deck"
 * preview flag is on (set on <html data-fx-deck-preview> by useAppearance.ts from motion.deckPreview) AND the device is
 * not already degraded (sceneLite()) — on a weak / overloaded device startDocToDoc quietly keeps the existing plain hero
 * instead, per the "文書が未準備・高負荷の場合は軽量な遷移へ安全に縮退する" requirement. Only ever read after richFxOn()
 * has already passed, so Standard / Subtle / Off / OS Reduced Motion can never reach the Deck code path.
 */
function deckPreviewOn(): boolean {
  return document.documentElement.dataset.fxDeckPreview === 'on' && !sceneLite();
}

/**
 * Deck (Scene B only, flagged): the document's SURFACE moves in depth, its text never does.
 * A .doc-sheet is "text on a surface" (background + radius + shadow). While this scene plays the real sheet lends its
 * surface to two text-free shells in a layer BEHIND the real content (first child of .canvas, clipped to it, with its
 * own perspective): html.fx-deck-shell makes the real sheet's own background/shadow transparent, and
 *   - the OLD shell starts exactly on the sheet and recedes (translateZ back, a slight turn, smaller, dimmer, its
 *     back plate sliding out from under it = visible thickness) until it is gone;
 *   - the NEW shell unfolds from the pressed row's height at the canvas edge, comes forward past the resting plane
 *     and settles onto the sheet's exact rect, its back plate snapping in underneath, one rim pulse on landing.
 * When it has landed the class is dropped and the real sheet shows its own (identical) surface again: nothing is left.
 * The shells hold no text, no clone of any content, and sit under the real document, so they can neither hide it nor
 * carry a title anywhere; the real title/body only ever fade at their final layout position (see fx-rich.css A).
 * Only transform / opacity are animated (compositor friendly; no per-frame left/top/width/height).
 */
let deckGen = 0;
let deckState: { gen: number; layer: HTMLElement; shell: HTMLElement; host: FxRect } | null = null;
function deckCleanup(): void {
  deckState?.layer.remove();
  deckState = null;
  root().classList.remove('fx-deck-shell');
}
onFxCancel(deckCleanup);

/** The sheet's visible box in viewport coordinates (a little beyond the canvas edges, which clip it anyway). */
function sheetBox(host: FxRect): FxRect | null {
  const el = document.querySelector('.doc-sheet:not(.is-leaving)') ?? document.querySelector('.doc-sheet');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const top = Math.max(r.top, host.top - 40);
  const bottom = Math.min(r.bottom, host.top + host.height + 40);
  if (bottom - top < 80 || r.width < 120) return null;
  return { left: r.left, top, width: r.width, height: bottom - top };
}
function placeShell(shell: HTMLElement, box: FxRect, host: FxRect): void {
  shell.style.left = px(box.left - host.left);
  shell.style.top = px(box.top - host.top);
  shell.style.width = px(box.width);
  shell.style.height = px(box.height);
}
function makeShell(kind: 'old' | 'new', radius: string): HTMLElement {
  const shell = fxBox(`fx-shell fx-shell-${kind}`);
  const back = fxBox('fx-shell-back');
  const face = fxBox('fx-shell-face');
  if (kind === 'new') face.append(fxBox('fx-shell-tint'));
  // The edge (a hairline + top highlight) is what makes a plate readable as a plate when the document surface and the
  // canvas behind it are almost the same colour (dark themes); it exists only while the surface is off its resting plane.
  face.append(fxBox('fx-shell-edge'), fxBox(kind === 'old' ? 'fx-shell-dim' : 'fx-deck-rim'));
  shell.append(back, face);
  shell.style.borderRadius = radius;
  return shell;
}

/** Where a Deck switch starts when the press came from a sidebar row: the right edge of that row (see sidebarSpine). */
type RowStart = { x0: number; top: number; height: number };

/** Anything the user does mid-flight (wheel / touch / press / key / blur / hidden tab) calls `fn` once and unhooks. */
function onUserInterrupt(fn: () => void): () => void {
  const evs: [EventTarget, string][] = [[window, 'wheel'], [window, 'touchstart'], [window, 'pointerdown'], [window, 'keydown'], [window, 'blur'], [document, 'visibilitychange']];
  const off = () => { for (const [t, ev] of evs) t.removeEventListener(ev, hit, true); };
  const hit = () => { off(); fn(); };
  for (const [t, ev] of evs) t.addEventListener(ev, hit, { capture: true, passive: true });
  return off;
}

function deckShells(row: FxRect, ms: number, start: RowStart | null = null): boolean {
  if (ms <= 0 || typeof Element.prototype.animate !== 'function') return false;
  const canvas = document.querySelector('.canvas');
  const host: FxRect = canvas ? rectOf(canvas) : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  const box = sheetBox(host);
  if (!box) return false;
  // Sidebar origin: the new surface IS the object drawn out of the row, so its layer reaches back over the gap to the row's right
  // edge (it is still under the document's content and inert; the old surface and everything else are unchanged).
  const lay: FxRect = start && start.x0 - 8 < host.left ? { left: start.x0 - 8, top: host.top, width: host.width + (host.left - (start.x0 - 8)), height: host.height } : host;
  deckCleanup();
  const sheet = document.querySelector('.doc-sheet');
  const radius = sheet ? getComputedStyle(sheet).borderTopLeftRadius || '20px' : '20px';
  const layer = document.createElement('div');
  layer.id = 'andw-fx-back';
  layer.setAttribute('aria-hidden', 'true');
  layer.setAttribute('inert', '');
  Object.assign(layer.style, { left: px(lay.left), top: px(lay.top), width: px(lay.width), height: px(lay.height), perspectiveOrigin: `${px(host.left + host.width / 2 - lay.left)} 40%` });
  const oldShell = makeShell('old', radius);
  const newShell = makeShell('new', radius);
  placeShell(oldShell, box, lay);
  placeShell(newShell, box, lay);
  layer.append(oldShell, newShell);
  (canvas ?? document.body).prepend(layer); // before the real content in paint order: the shells are always UNDER the document
  const gen = ++deckGen;
  deckState = { gen, layer, shell: newShell, host: lay };
  root().classList.add('fx-deck-shell');

  const w = box.width;
  const h = box.height;
  // Old surface: straight back into depth, turning away a little; its back plate slides out (thickness), then it is gone.
  // It leads the scene (fast at first) and drifts AWAY from the pressed row, so it stays visible beside / behind the
  // new surface while that one is still unfolding — that overlap is what reads as two planes at different depths.
  const away = (z: number, k: number) => `translate3d(${px(0.05 * w * k)}, ${px(-0.015 * h * k)}, ${z}px) rotateY(${7 * k}deg) scale(${1 - 0.05 * k})`;
  track(oldShell.animate(
    [
      { transform: away(0, 0), opacity: 1, offset: 0, easing: 'cubic-bezier(0.2, 0.6, 0.3, 1)' },
      { transform: away(-260, 1), opacity: 0.8, offset: 0.5 },
      { transform: away(-340, 1.2), opacity: 0, offset: 1 },
    ],
    { duration: ms, fill: 'both' },
  ));
  track((oldShell.children[0] as HTMLElement).animate(
    [{ transform: 'translate3d(0, 0, 0)', opacity: 0 }, { transform: 'translate3d(14px, 12px, 0)', opacity: 0.9, offset: 0.45 }, { transform: 'translate3d(18px, 16px, 0)', opacity: 0.9 }],
    { duration: ms, fill: 'both' },
  ));
  track((oldShell.querySelector('.fx-shell-dim') as HTMLElement).animate([{ opacity: 0 }, { opacity: 0.3, offset: 0.6 }, { opacity: 0.3 }], { duration: ms, fill: 'both' }));

  if (start) {
    // ONE object: the new document surface itself is what the row gives up. It stands up on the
    // row's right edge as a thin plate (row height, accent-tinted, with its own edge and thickness), is drawn across the gap, and from
    // that same plate its outer edge grows into the sheet's rect — left edge anchored, height and width following one progress value —
    // then comes forward to the resting plane and lands. No separate spine node exists in this path; nothing is handed from one
    // element to another, so position / thickness / colour cannot jump. Timeline shares the scene's own length (no extra wait).
    const P1 = 0.09;
    const P2 = 0.32;
    const LANDX = 0.66;
    const thin = Math.min(30, w * 0.1) / w;
    const rowCy = start.top + start.height / 2;
    const syT = Math.min(1, Math.max(0.04, start.height / h));
    const dyc = rowCy - (box.top + h / 2);
    const T = (left: number, dy: number, z: number, rot: number, kx: number, ky: number) => `translate3d(${px(left - box.left)}, ${px(dy)}, ${z}px) rotateY(${rot}deg) scale(${kx}, ${ky})`;
    newShell.style.transformOrigin = '0 50%';
    const mainH = newShell.animate(
      [
        { transform: T(start.x0 - 2, dyc, -14, 0, thin * 0.25, syT * 0.9), opacity: 0, offset: 0, easing: 'cubic-bezier(0.25, 0.6, 0.3, 1)' },
        { transform: T(start.x0 - 2, dyc, -8, 0, thin, syT), opacity: 1, offset: P1, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
        { transform: T(box.left - 8, dyc, 0, -6, thin * 1.1, Math.min(1, syT * 1.15)), opacity: 1, offset: P2, easing: 'cubic-bezier(0.3, 0, 0.2, 1)' },
        { transform: T(box.left, 0, 34, 0, 1, 1), opacity: 1, offset: LANDX, easing: 'cubic-bezier(0.3, 0, 0.2, 1)' },
        { transform: T(box.left, 0, 0, 0, 1, 1), opacity: 1, offset: 1 },
      ],
      { duration: ms, fill: 'both' },
    );
    const doneH = () => { if (deckState?.gen === gen) deckCleanup(); };
    mainH.addEventListener('finish', doneH, { once: true });
    mainH.addEventListener('cancel', doneH, { once: true });
    track(mainH);
    // thickness (back plate) and the accent tint: the plate is tinted like the selected row while it is thin, and settles to the
    // plain document colour as it grows into the sheet.
    track((newShell.children[0] as HTMLElement).animate(
      [{ transform: 'translate3d(18px, 16px, 0)', opacity: 0.9 }, { transform: 'translate3d(16px, 14px, 0)', opacity: 0.9, offset: LANDX }, { transform: 'translate3d(0, 0, 0)', opacity: 0 }],
      { duration: ms, fill: 'both' },
    ));
    track((newShell.querySelector('.fx-shell-tint') as HTMLElement).animate([{ opacity: 0.85 }, { opacity: 0.85, offset: P2 }, { opacity: 0.3, offset: (P2 + LANDX) / 2 }, { opacity: 0, offset: LANDX }, { opacity: 0 }], { duration: ms, fill: 'both' }));
    track((newShell.querySelector('.fx-shell-edge') as HTMLElement).animate([{ opacity: 1 }, { opacity: 1, offset: LANDX }, { opacity: 0 }], { duration: ms, fill: 'both' }));
    track((oldShell.querySelector('.fx-shell-edge') as HTMLElement).animate([{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1 }], { duration: ms, fill: 'both' }));
    track((newShell.querySelector('.fx-deck-rim') as HTMLElement).animate(
      [{ opacity: 0, offset: 0 }, { opacity: 0, offset: LANDX - 0.1 }, { opacity: 0.85, offset: LANDX }, { opacity: 0, offset: Math.min(1, LANDX + 0.22) }, { opacity: 0, offset: 1 }],
      { duration: ms, fill: 'both' },
    ));
    // a user operation ends the surface at once (the real sheet then shows its own identical surface): never a ghost
    const off = onUserInterrupt(() => { if (deckState?.gen === gen) cancelScene(); });
    mainH.addEventListener('finish', off, { once: true });
    mainH.addEventListener('cancel', off, { once: true });
    return true;
  }

  // New surface: unfolds from the pressed row's height at the near edge of the canvas, passes the resting plane, lands.
  const sx = 0.3;
  const sy = Math.min(1, Math.max(0.12, row.height / h));
  const rowCy = Math.min(host.top + host.height - 20, Math.max(host.top + 20, row.top + row.height / 2));
  const dx = box.left + (w * sx) / 2 - 8 - (box.left + w / 2);
  const dy = rowCy - (box.top + h / 2);
  const LAND = 0.7;
  const done = () => { if (deckState?.gen === gen) deckCleanup(); };
  const main = newShell.animate(
    [
      { transform: `translate3d(${px(dx)}, ${px(dy)}, -60px) rotateY(-12deg) scale(${sx}, ${sy})`, opacity: 0, offset: 0, easing: 'cubic-bezier(0.45, 0, 0.2, 1)' },
      { opacity: 1, offset: 0.08 },
      { transform: 'translate3d(0px, 0px, 34px) rotateY(0deg) scale(1, 1)', opacity: 1, offset: LAND, easing: 'cubic-bezier(0.3, 0, 0.2, 1)' },
      { transform: 'translate3d(0px, 0px, 0px) rotateY(0deg) scale(1, 1)', opacity: 1, offset: 1 },
    ],
    { duration: ms, fill: 'both' },
  );
  main.addEventListener('finish', done, { once: true });
  main.addEventListener('cancel', done, { once: true });
  track(main);
  track((newShell.children[0] as HTMLElement).animate(
    [{ transform: 'translate3d(18px, 16px, 0)', opacity: 0.9 }, { transform: 'translate3d(16px, 14px, 0)', opacity: 0.9, offset: LAND }, { transform: 'translate3d(0, 0, 0)', opacity: 0 }],
    { duration: ms, fill: 'both' },
  ));
  // The edge of the new surface fades out as it reaches the resting plane (the real sheet has none): seamless hand-over.
  track((newShell.querySelector('.fx-shell-edge') as HTMLElement).animate([{ opacity: 1 }, { opacity: 1, offset: LAND }, { opacity: 0 }], { duration: ms, fill: 'both' }));
  track((oldShell.querySelector('.fx-shell-edge') as HTMLElement).animate([{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1 }], { duration: ms, fill: 'both' }));
  // One rim-light pulse right as the surface lands — never left behind (opacity 0 by the end).
  track((newShell.querySelector('.fx-deck-rim') as HTMLElement).animate(
    [{ opacity: 0, offset: 0 }, { opacity: 0, offset: LAND - 0.1 }, { opacity: 0.85, offset: LAND }, { opacity: 0, offset: Math.min(1, LAND + 0.22) }, { opacity: 0, offset: 1 }],
    { duration: ms, fill: 'both' },
  ));
  return true;
}

/**
 * The document is drawn OUT of the sidebar row that was chosen. A text-free "spine" (the edge of a
 * document: a thin face with a hairline, a darker back plate for thickness, a short accent stripe tying it to the selected row)
 * leaves the right edge of that row, crosses the gap between the sidebar and the content (the overlay layer is not clipped by
 * the canvas) and hands over to what already receives it: the Deck's new surface shell (which starts exactly where the spine
 * stops, at the row's height) or the plain hero. Only transform / opacity are animated; the spine never crosses the sheet and
 * carries no text (the sidebar title is never cloned or moved — the title only reveals at its own final position).
 * Returns false (the existing transition simply plays) when there is no usable origin: not a sidebar row, off-screen / hidden
 * / zero-size row, no gap to cross, a degraded device, or no WAAPI.
 */
let spineCleanup: (() => void) | null = null;
function dropSpine(): void {
  spineCleanup?.();
  spineCleanup = null;
}
onFxCancel(dropSpine);

function spineRow(o: { el: Element | null; rect: FxRect | null }): FxRect | null {
  const el = o.el;
  const side = el?.closest('.sidebar');
  if (!el || !side) return null;
  // Re-measure when the row is still there (the sidebar may have scrolled / re-laid out since the press); else the recorded rect.
  const live = el.isConnected && el.getClientRects().length > 0 ? rectOf(el) : o.rect;
  if (!live || live.width < 24 || live.height < 12 || live.height > 160) return null;
  const sb = side.getBoundingClientRect();
  const top = Math.max(live.top, sb.top);
  const bottom = Math.min(live.top + live.height, sb.bottom);
  if (bottom - top < 12 || sb.width < 40 || live.left + live.width < sb.left || live.left > sb.right) return null;
  return { left: live.left, top, width: Math.min(live.width, sb.right - live.left), height: bottom - top };
}

function sidebarSpine(o: { el: Element | null; rect: FxRect | null }, to: FxRect, ms: number): boolean {
  if (ms <= 0 || sceneLite() || typeof Element.prototype.animate !== 'function') return false;
  const row = spineRow(o);
  if (!row) return false;
  const x0 = row.left + row.width;
  const dist = to.left - 8 - x0; // the Deck's new surface starts 8px left of the sheet, at the row's height
  if (dist < 6 || dist > window.innerWidth) return false;
  dropSpine();
  const W = 14;
  // The strip: the document slid out of the row like a drawer — a thin plate of the row's own height whose near end stays on
  // the row and whose far end is the spine. Only scaleX / opacity are animated; it fades once the Deck shell / hero has taken over.
  const strip = fxBox('fx-spine-strip', { left: x0, top: row.top, width: dist + W - 2, height: row.height });
  fxMount(strip);
  const node = fxBox('fx-spine', { left: x0 - 2, top: row.top, width: W, height: row.height });
  node.append(fxBox('fx-spine-back'), fxBox('fx-spine-face'), fxBox('fx-spine-mark'));
  fxMount(node);
  const grow = Math.min(1.18, 1 + 14 / row.height);
  const a = node.animate(
    [
      { transform: 'translate3d(0px, 0px, 0px) scale(0.2, 0.92)', opacity: 0, offset: 0, easing: 'cubic-bezier(0.25, 0.6, 0.3, 1)' },
      { transform: 'translate3d(2px, 0px, 0px) scale(1, 1)', opacity: 1, offset: 0.1, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
      { transform: `translate3d(${px(dist)}, 0px, 0px) scale(1, ${grow})`, opacity: 1, offset: 0.5 },
      { transform: `translate3d(${px(dist + 6)}, 0px, 0px) scale(1, ${grow})`, opacity: 0, offset: 0.64 },
      { transform: `translate3d(${px(dist + 6)}, 0px, 0px) scale(1, ${grow})`, opacity: 0, offset: 1 },
    ],
    { duration: ms, fill: 'both' },
  );
  track(a, node);
  const b = strip.animate(
    [
      { transform: 'scaleX(0.02)', opacity: 0, offset: 0, easing: 'cubic-bezier(0.25, 0.6, 0.3, 1)' },
      { transform: 'scaleX(0.05)', opacity: 0.95, offset: 0.1, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
      { transform: 'scaleX(1)', opacity: 0.95, offset: 0.5 },
      { transform: 'scaleX(1)', opacity: 0, offset: 0.72 },
      { transform: 'scaleX(1)', opacity: 0, offset: 1 },
    ],
    { duration: ms, fill: 'both' },
  );
  track(b, strip);
  // Anything the user does mid-flight ends the spine at once (never a ghost): wheel / touch / press, key, focus loss, hidden tab.
  const off = () => {
    for (const [t, ev] of [[window, 'wheel'], [window, 'pointerdown'], [window, 'touchstart'], [window, 'keydown'], [window, 'blur'], [document, 'visibilitychange']] as const) t.removeEventListener(ev, stop, true);
    if (spineCleanup === stop) spineCleanup = null;
  };
  const stop = () => { off(); for (const x of [a, b]) if (x.playState !== 'finished') x.cancel(); };
  for (const [t, ev] of [[window, 'wheel'], [window, 'pointerdown'], [window, 'touchstart'], [window, 'keydown'], [window, 'blur'], [document, 'visibilitychange']] as const) t.addEventListener(ev, stop, { capture: true, passive: true });
  a.addEventListener('finish', off, { once: true });
  a.addEventListener('cancel', off, { once: true });
  spineCleanup = stop;
  return true;
}

/** Called at the start of a document switch (Rich only). Scenes A / C have already prepared their own hero; B is for row presses. */
export function startDocToDoc(): void {
  if (!richFxOn() || sceneIsClaimed()) return;
  const deck = deckPreviewOn();
  const ms = cssDurationMs(deck ? '--fx-scene-b-deck' : '--fx-scene-b');
  const to = targetRect();
  const o = lastOrigin(900);
  if (ms <= 0 || !to || !o?.rect) return;
  cancelScene();
  pending = { kind: 'B', at: performance.now() };
  // The pressed row itself becomes the new document panel. No flying title either way (the real heading reveals at its
  // own final position with the rest of the document) and no cloned row content (the row carries no document-title text
  // into the moving overlay — it may simply stay exactly where it is).
  // Deck: the surface shells (deckShells) play instead of the hero; if they cannot (no sheet yet), the plain hero does.
  // Sidebar origin + Deck: the surface shell itself is drawn out of the row (one object); otherwise the spine / strip lead the hero.
  const sr = deck ? spineRow(o) : null;
  const gapOk = !!sr && to.left - 8 - (sr.left + sr.width) >= 6;
  const shells = deck && deckShells(o.rect, ms, sr && gapOk ? { x0: sr.left + sr.width, top: sr.top, height: sr.height } : null);
  if (!shells) heroFrame(o.rect, to, ms, { clone: o.el, fromBg: colorOf('color-mix(in srgb, var(--andw-accent) 16%, var(--andw-surface-raised))'), cloneContent: false });
  if (!shells) sidebarSpine(o, to, ms);
  sceneClass('fx-scene-b', ms + 600);
  if (shells) sceneClass('fx-scene-b-deck', ms + 600);
  watchFrames(ms, true);
}

/* ------------------------------------------------------------------------------------------------------- Scene C: search */

function searchControlRect(): FxRect | null {
  for (const el of document.querySelectorAll('.tb-search, .dock-search')) {
    const r = el.getBoundingClientRect();
    if (el.getClientRects().length > 0 && r.width > 8 && r.bottom > 0 && r.top < window.innerHeight) return rectOf(el);
  }
  return null;
}
function insetFrom(panel: DOMRect, r: FxRect, radius: number): string {
  const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max));
  const t = clamp(r.top - panel.top, panel.height * 0.9);
  const l = clamp(r.left - panel.left, panel.width * 0.9);
  const rt = clamp(panel.right - (r.left + r.width), panel.width * 0.9);
  const b = clamp(panel.bottom - (r.top + r.height), panel.height * 0.9);
  return `inset(${px(t)} ${px(rt)} ${px(b)} ${px(l)} round ${radius}px)`;
}
function dropHeld(el: Element): void {
  if (typeof el.getAnimations !== 'function') return;
  for (const a of el.getAnimations()) a.cancel();
}

/** Search opens out of the search control: the palette unfolds from that control, the app steps back, results build up in order. */
export function openPaletteFx(dialog: HTMLDialogElement): void {
  dropHeld(dialog);
  dialog.classList.remove('fx-opening');
  if (!richFxOn()) return;
  const ms = cssDurationMs('--fx-scene-open');
  if (ms <= 0) return;
  const o = lastOrigin(1200);
  const fromEl = o?.el?.closest('.tb-search, .dock-search');
  const src = fromEl ? rectOf(fromEl) : searchControlRect();
  requestAnimationFrame(() => {
    const pr = dialog.getBoundingClientRect();
    if (pr.width < 40) return;
    const lite = sceneLite();
    const from = src ?? { left: pr.left + pr.width / 2 - 60, top: pr.top, width: 120, height: 28 };
    const a = dialog.animate(
      [
        { clipPath: insetFrom(pr, from, 10), opacity: 0.55, transform: 'translate3d(0, -14px, 0)' },
        { clipPath: 'inset(0px 0px 0px 0px round 18px)', opacity: 1, transform: 'none' },
      ],
      { duration: ms, easing: SPRING },
    );
    fxTrack(a);
    const end = () => { dialog.style.clipPath = ''; };
    a.addEventListener('finish', end, { once: true });
    a.addEventListener('cancel', end, { once: true });
    if (!lite) {
      root().classList.add('fx-palette-open'); // the app steps back (depth) while the palette is in front
      dialog.classList.add('fx-opening');
      window.setTimeout(() => dialog.classList.remove('fx-opening'), ms + 500);
    }
    watchFrames(ms, false); // no document swap: every frame of the palette opening counts
  });
}

/** The user chose a result: its row becomes the document panel; the palette will fold into that row (see closePaletteFx). */
export function palettePick(row: Element | null): void {
  if (!row || !richFxOn()) return;
  const ms = cssDurationMs('--fx-scene-pick');
  const to = targetRect();
  const from = rectOf(row);
  if (ms <= 0 || !to || from.width < 40) return;
  cancelScene();
  pending = { kind: 'C', at: performance.now() };
  // The chosen row lifts out of the palette and becomes the document panel; the other rows step aside; the palette closes after it
  // lands. No flying title, and the growing overlay carries no cloned row content (the row itself stays visible where it is —
  // A document's title is never duplicated into something that moves).
  const dlg = row.closest('dialog');
  dlg?.classList.add('fx-picking');
  dlg?.setAttribute('inert', '');
  sceneClass('fx-scene-c', ms + 700);
  pickedRow = { rect: from, at: performance.now(), ms };
  heroFrame(from, to, ms, { clone: row, fromBg: colorOf('color-mix(in srgb, var(--andw-accent) 16%, var(--andw-surface-raised))'), cloneContent: false });
  watchFrames(ms, true);
}

/**
 * Closing. After a pick the palette stays until the chosen row has landed as the document panel (the cause stays visible), then it
 * steps back and fades. Esc / click outside fold it back into the search control.
 */
export function closePaletteFx(dialog: HTMLDialogElement, stillClosing: () => boolean): void {
  const ms = cssDurationMs('--fx-scene-close');
  const finishClose = () => {
    if (stillClosing() && dialog.open) dialog.close();
    dialog.classList.remove('fx-picking');
    dialog.removeAttribute('inert');
    dropHeld(dialog);
  };
  if (!richFxOn() || ms <= 0) {
    dialog.close();
    clearClass('fx-palette-open');
    return;
  }
  clearClass('fx-palette-open'); // the app comes back forward
  const picked = pickedRow && performance.now() - pickedRow.at < 2000 ? pickedRow : null;
  pickedRow = null;
  const pr = dialog.getBoundingClientRect();
  const run = () => {
    if (!stillClosing() || !dialog.open) { finishClose(); return; }
    const keyframes: Keyframe[] = picked
      ? [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.97)' }]
      : [
          { clipPath: 'inset(0px 0px 0px 0px round 18px)', opacity: 1, transform: 'none' },
          { clipPath: insetFrom(pr, searchControlRect() ?? { left: pr.left + pr.width / 2 - 60, top: pr.top, width: 120, height: 28 }, 10), opacity: 0, transform: 'translate3d(0, -10px, 0)' },
        ];
    const a = dialog.animate(keyframes, { duration: picked ? ms * 0.8 : ms, easing: 'cubic-bezier(0.5, 0, 0.85, 0.4)', fill: 'forwards' });
    fxTrack(a);
    a.addEventListener('finish', finishClose, { once: true });
    a.addEventListener('cancel', finishClose, { once: true });
  };
  if (picked) {
    let off = () => undefined as void;
    const hold = window.setTimeout(() => { off(); run(); }, Math.round(picked.ms * HERO_LIFT));
    off = onFxCancel(() => { off(); window.clearTimeout(hold); finishClose(); }); // Escape / resize / level change: close at once
  } else run();
}

/* ------------------------------------------------------------------------------------------------------------ install */

/** Scene A is started by a click (or Enter, which also arrives as a click) on a dashboard card's open button. Installed once. */
export function installScenes(): () => void {
  const onClick = (e: MouseEvent) => {
    if (!richFxOn() || !(e.target instanceof Element)) return;
    const btn = e.target.closest('.overview .card-action, .overview .callout-actions .btn-primary');
    if (btn && !(btn as HTMLButtonElement).disabled) startDashboardToDoc(btn);
  };
  document.addEventListener('click', onClick, true);
  return () => {
    document.removeEventListener('click', onClick, true);
    cancelScene();
  };
}
