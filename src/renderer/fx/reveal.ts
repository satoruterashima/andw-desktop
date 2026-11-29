/**
 * Rich-only TEXT REVEAL: the real heading / first blocks of a freshly shown document resolve in
 * place, then everything is still.
 *
 * Three expressions taken from a reference collection of game UI animation (gameanimation.info, verified by playing its videos
 * / GIFs in a browser):
 *   title            "letters come in one by one with a dim trailing tail" (2711 / 00_1_1.mp4, tile 1): a per-character step whose
 *                    leading edge is a soft multi-character ramp, so the newest letters are visibly dimmer than the settled ones
 *   key headings     "bar wipe" (2711 / 00_2_1.mp4, tile 3): a bar grows across the heading's box, then retracts to the right and
 *                    the text is revealed behind its trailing edge (the bar is a separate overlay without any text)
 *   short strong text (the role chip next to the title)  "sliced reveal" (2148 GIF 10, with 2711's blind slats): horizontal
 *                    slats of the label open in a stagger, in place (no displacement)
 *   first blocks     a line-by-line wipe (steps() ~ one step per line), staggered
 *   everything else  complete from the first frame (long text, tables, code, Mermaid, images, links are never animated)
 *
 * Fixed rules: the real DOM is kept as is (no per-character spans, no text rewriting, copy / selection / search /
 * screen readers see the full text from the first frame); nothing moves — only a mask over the element's own box
 * (mask-position) and a tiny blur change; the title's layout position is fixed. Nothing is ever rewound: cancelling just
 * drops the animations, which leaves the full, final text.
 *
 * "Operate = complete at once": any user operation (wheel, touch, pointer press incl. the scrollbar, any key, a real
 * scroll, a text selection, window blur / hidden), Escape / resize / level change (cancelFx), a newer document or a newer
 * reveal ends everything immediately. Listeners are passive and never prevent the user's action.
 */
import { fxBox, fxMount, fxTrack, onFxCancel, richFxOn } from './rich';
import { sceneLite } from './scenes';

interface Run {
  anims: Animation[];
  timers: number[];
  off: () => void;
}
let run: Run | null = null;

/** Ends the running reveal now: the text is simply complete (animations dropped, nothing left on any element). */
export function cancelReveal(): void {
  const r = run;
  run = null;
  if (!r) return;
  r.off();
  for (const t of r.timers) window.clearTimeout(t);
  for (const a of r.anims) {
    try { a.cancel(); } catch { /* already gone */ }
  }
}
onFxCancel(cancelReveal);

const READING_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Spacebar', 'Escape', 'Tab']);
/**
 * The mask is a gradient (2 + t) times the element's size: opaque for the first 1.00 of it, a soft edge of t, then transparent.
 * Its position goes from 100% to 0%. With W = the element's width the mask's left edge sits at -(1 + t) * W * p, so the opaque
 * part covers x < W * (1 - (1 + t) * p) and the soft edge the next t * W: nothing at p = 1 (start), the whole element at
 * p = 0 (end) and — the point of this geometry — the covered width grows linearly from the very first moment. (The first
 * version used a 3x gradient that only started to cover the element when p < 0.5: half the animation drew no pixel. Measured
 * on real screen pixels, first glyph at ~550-790ms instead of ~300-370ms.) t = 0.03 gives a crisp edge; a title uses a
 * wider t (about three characters) so the newest letters are dimmer than the settled ones (the reference's trailing tail).
 */
const maskOf = (axis: 'x' | 'y', t: number) => {
  const m = 2 + t;
  const a = `${(100 / m).toFixed(2)}%`;
  const bEdge = `${(((1 + t) / m) * 100).toFixed(2)}%`;
  return { image: `linear-gradient(${axis === 'x' ? 90 : 180}deg, #000 ${a}, transparent ${bEdge})`, size: axis === 'x' ? `${(m * 100).toFixed(1)}% 100%` : `100% ${(m * 100).toFixed(1)}%` };
};

function sweep(el: HTMLElement, axis: 'x' | 'y', ms: number, delay: number, steps: number, blur: number, tail = 0.03, ease?: string): Animation | null {
  if (typeof el.animate !== 'function') return null;
  const x = axis === 'x';
  const mk = maskOf(axis, tail);
  const from = x ? '100% 0%' : '0% 100%';
  const to = '0% 0%';
  const frame = (pos: string, b: number) => ({
    maskImage: mk.image,
    webkitMaskImage: mk.image,
    maskSize: mk.size,
    webkitMaskSize: mk.size,
    maskRepeat: 'no-repeat',
    webkitMaskRepeat: 'no-repeat',
    maskPosition: pos,
    webkitMaskPosition: pos,
    filter: b > 0 ? `blur(${b}px)` : 'none',
  });
  return el.animate([frame(from, blur), frame(to, 0)], {
    duration: ms,
    delay,
    fill: 'both',
    // 'start': the first step is taken at t=0, so the first characters are visible the instant the sweep begins.
    easing: ease ?? (steps > 1 ? `steps(${steps}, start)` : 'cubic-bezier(0.22, 0.8, 0.3, 1)'),
  });
}

/**
 * The box the heading's TEXT really occupies: a heading element is a full-width
 * block, so its own rect is far wider than a short heading's glyphs (the first bar drawn from that rect ran hundreds of
 * px into empty space and looked like a loading placeholder). A Range over its text nodes yields one client rect per
 * line box; their union's left/right is the text extent, and a pseudo-element label (the "CH 01" chip) is not text, so it
 * is not covered. Returns null when it cannot be measured (no Range rects, e.g. jsdom, or a zero-size result).
 */
function textBox(h: HTMLElement): { left: number; right: number; top: number; height: number; lines: number } | null {
  if (typeof document.createRange !== 'function') return null;
  const range = document.createRange();
  range.selectNodeContents(h);
  const rects = typeof range.getClientRects === 'function' ? [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1) : [];
  if (rects.length === 0) return null;
  const first = rects[0]!;
  const lineTops: number[] = [];
  for (const r of rects) if (!lineTops.some((t) => Math.abs(t - r.top) < first.height * 0.6)) lineTops.push(r.top);
  const sameLine = rects.filter((r) => Math.abs(r.top - first.top) < first.height * 0.6);
  return { left: Math.min(...sameLine.map((r) => r.left)), right: Math.max(...sameLine.map((r) => r.right)), top: first.top, height: first.height, lines: lineTops.length };
}

/**
 * "Bar wipe" for the FIRST key heading only (one large bar is enough; the others use a plain sweep): a text-free bar (a
 * separate overlay) grows across exactly the text's extent, then retracts to the right while the real text opens behind its
 * trailing edge. The heading's mask is keyframed to the same positions, so the edge of the text and the edge of the bar
 * are the same line: [0 .. grow] mask edge 0 -> text-left (the label before the text opens as the bar grows),
 * [grow .. end] mask edge text-left -> text-right with the bar's trailing edge, then the box is fully open.
 */
function barWipe(h: HTMLElement, tb: { left: number; right: number; top: number; height: number }, delay: number, growMs: number, outMs: number): Animation[] {
  const box = h.getBoundingClientRect();
  if (box.width < 8 || typeof Element.prototype.animate !== 'function') return [];
  const x0 = Math.max(0, tb.left - box.left);
  const x1 = Math.min(box.width, tb.right - box.left);
  if (x1 - x0 < 8) return [];
  const bar = fxBox('fx-reveal-bar', { left: tb.left, top: tb.top + tb.height * 0.1, width: x1 - x0, height: tb.height * 0.8 });
  fxMount(bar);
  const total = growMs + outMs;
  const g = growMs / total;
  const easeIn = 'cubic-bezier(0.3, 0, 0.2, 1)';
  const easeOut = 'cubic-bezier(0.4, 0, 0.2, 1)';
  const barAnim = bar.animate(
    [
      { clipPath: 'inset(0 100% 0 0)', offset: 0, easing: easeIn },
      { clipPath: 'inset(0 0% 0 0)', offset: g, easing: easeOut },
      { clipPath: 'inset(0 0 0 100%)', offset: 1 },
    ],
    { duration: total, delay, fill: 'both' },
  );
  fxTrack(barAnim, bar); // removed on finish / cancel (and cancelled by cancelFx)
  // mask position for "the text is open up to x" (see maskOf: opaque covers x < W * (1 - (1 + t) * p), t = 0.03)
  const mk = maskOf('x', 0.03);
  const pos = (x: number) => `${Math.max(0, (1 - x / box.width) / 1.03 * 100).toFixed(2)}% 0%`;
  const frame = (p: string, offset: number, easing?: string) => ({ maskImage: mk.image, webkitMaskImage: mk.image, maskSize: mk.size, webkitMaskSize: mk.size, maskRepeat: 'no-repeat', webkitMaskRepeat: 'no-repeat', maskPosition: p, webkitMaskPosition: p, offset, ...(easing ? { easing } : {}) });
  const maskAnim = h.animate(
    [frame('100% 0%', 0, easeIn), frame(pos(x0), g, easeOut), frame(pos(x1), 0.985), frame('0% 0%', 1)],
    { duration: total, delay, fill: 'both' },
  );
  return [barAnim, maskAnim];
}

/**
 * "Sliced reveal": horizontal slats (blinds, 6px period) of a short label open step by step, in place (mask only, nothing
 * displaced). Each step is a LITERAL gradient held until the next keyframe (steps(1)): an earlier version animated a registered
 * custom property inside `var()` in the mask — WAAPI resolved the var() once, when the keyframes were built (0px), so the
 * mask stayed fully transparent for the whole animation (the chip was invisible until it was cancelled). Real-pixel checks
 * (tests/e2e/text-reveal.spec.ts "role chip slats") now guard this.
 */
const SLAT = 6;
function sliceReveal(el: HTMLElement, ms: number, delay: number): Animation | null {
  if (typeof el.animate !== 'function') return null;
  const step = (k: number) => (k <= 0 ? 'linear-gradient(transparent, transparent)' : k >= SLAT ? 'linear-gradient(#000, #000)' : `repeating-linear-gradient(180deg, #000 0px, #000 ${k}px, transparent ${k}px, transparent ${SLAT}px)`);
  const frames = Array.from({ length: SLAT + 1 }, (_, k) => ({ maskImage: step(k), webkitMaskImage: step(k), maskSize: `100% ${SLAT}px`, webkitMaskSize: `100% ${SLAT}px`, offset: k / SLAT, easing: 'steps(1, end)' }));
  return el.animate(frames, { duration: ms, delay, fill: 'both' });
}

/** Delay (ms after the new document is shown) before the text starts, so it never floats outside a still-small surface. */
function startDelay(): number {
  const c = document.documentElement.classList;
  // Measured in real Electron: the new document is shown ~120ms after the press (the old one's exit), the Deck surface
  // then needs ~330ms more to land. Three separate moments: press feedback (immediate, scenes.ts), document identity
  // (this delay -> the title's first characters) and the full reveal. The title may start while the surface is still
  // unfolding because it is fixed in place and the surface sits UNDER it; only a longer wait would leave a blank screen.
  if (c.contains('fx-scene-b-deck')) return 110;
  if (c.contains('fx-scene-a')) return 150;
  if (c.contains('fx-scene-c')) return 70;
  if (c.contains('fx-scene-b')) return 40;
  return 0;
}

/** The elements worth animating: title, up to 3 key headings and up to 3 plain text blocks, all inside the first screen. */
function pickTargets(): { title: HTMLElement | null; heads: HTMLElement[]; blocks: HTMLElement[] } {
  const none = { title: null, heads: [], blocks: [] };
  const doc = document.querySelector<HTMLElement>('.doc-sheet:not(.is-leaving) [data-andw-document]');
  const canvas = document.querySelector<HTMLElement>('.canvas');
  if (!doc) return none;
  const bottom = canvas ? canvas.getBoundingClientRect().bottom : window.innerHeight;
  const kids = [...doc.children].slice(0, 14) as HTMLElement[];
  const inView = (el: HTMLElement) => el.getBoundingClientRect().top < bottom - 40;
  let title: HTMLElement | null = null;
  const heads: HTMLElement[] = [];
  const blocks: HTMLElement[] = [];
  for (const el of kids) {
    if (!inView(el)) break;
    const tag = el.tagName;
    if (!title && (tag === 'H1' || tag === 'H2') && kids.indexOf(el) < 6) { title = el; continue; }
    if (/^H[1-4]$/.test(tag)) { if (heads.length < 3) heads.push(el); continue; }
    const plain = /^(P|BLOCKQUOTE|UL|OL)$/.test(tag) && !el.querySelector('img, pre, table, iframe, svg, canvas') && el.getBoundingClientRect().height < 320;
    if (plain && blocks.length < 3) blocks.push(el);
  }
  return { title, heads, blocks };
}

/** Starts the reveal for the document that has just been shown (Rich only; a no-op in Standard / Subtle / Off / reduce-motion). */
export function revealDocumentText(): void {
  cancelReveal();
  if (!richFxOn() || typeof requestAnimationFrame !== 'function') return;
  // Low-performance protection (same guard as the scenes): a weak device, or a session that already saw slow frames, gets the
  // complete text at once instead of a mask repaint on top of everything else.
  if (sceneLite()) return;
  const { title, heads, blocks } = pickTargets();
  if (!title && heads.length === 0 && blocks.length === 0) return;
  const d = startDelay();
  const anims: Animation[] = [];
  const add = (a: Animation | null) => { if (a) anims.push(a); };

  const linesOf = (el: HTMLElement) => {
    const cs = getComputedStyle(el);
    const lh = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 16) * 1.5;
    return Math.min(8, Math.max(1, Math.round(el.getBoundingClientRect().height / lh)));
  };
  // Order: 1 the title is recognisable at its final place and decodes, 2 key headings follow once it is mostly
  // done (never before), 3 the first blocks complete and reading begins. Phases overlap a little on purpose.
  const TITLE_MS = 950;
  const HEAD_AT = d + Math.round(TITLE_MS * 0.6);
  if (title) {
    const lines = linesOf(title);
    const chars = (title.textContent ?? '').trim().length;
    // A one-line title decodes character by character; a wrapped one decodes line by line (a column sweep over several
    // lines would show the start of every line at once).
    // Soft multi-character tail (about 3 characters wide) on a one-line title: the newest letters are dimmer than the settled ones.
    const tail = Math.min(0.3, Math.max(0.05, 3 / Math.max(6, chars)));
    add(lines > 1 ? sweep(title, 'y', TITLE_MS, d, lines, 2) : sweep(title, 'x', TITLE_MS, d, Math.min(28, Math.max(6, chars)), 2, tail));
  }
  // Headings: the FIRST key heading gets the bar wipe, sized to its real text (one large bar is enough). The others, and any
  // heading whose text cannot be measured or wraps over several lines, use a plain sweep (the safe, modest fallback).
  heads.forEach((h, i) => {
    const at = HEAD_AT + i * 140;
    const tb = i === 0 ? textBox(h) : null;
    const bar = tb && tb.lines === 1 ? barWipe(h, tb, at, 160, 300) : [];
    if (bar.length) for (const a of bar) add(a);
    else add(sweep(h, linesOf(h) > 1 ? 'y' : 'x', 380, at, linesOf(h) > 1 ? linesOf(h) : 1, 1.5));
  });
  // Short strong text: the role chip next to the title opens in slats as the title starts (identity first, never before it).
  for (const chip of document.querySelectorAll<HTMLElement>('.doc-sheet:not(.is-leaving) .role-chip')) add(sliceReveal(chip, 420, d));
  blocks.forEach((b, i) => add(sweep(b, 'y', 500, HEAD_AT + 280 + i * 130, linesOf(b), 0)));
  if (anims.length === 0) return;

  const canvas = document.querySelector<HTMLElement>('.canvas');
  const t0 = performance.now();
  let baseline = canvas?.scrollTop ?? 0;
  const stop = () => cancelReveal();
  const onKey = (e: KeyboardEvent) => {
    // Reading / scrolling keys end it even while auto-repeating (held ArrowDown at the end of a document fires no scroll event).
    // A bare modifier never does; any other key that is merely repeating is (usually) the press that opened this document.
    if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'NumLock', 'ScrollLock'].includes(e.key)) return;
    if (e.repeat && !READING_KEYS.has(e.key)) return;
    stop();
  };
  const onScroll = () => {
    const now = performance.now();
    if (now - t0 < 120) { baseline = canvas?.scrollTop ?? 0; return; } // the app's own scroll restoration right after mount
    if (Math.abs((canvas?.scrollTop ?? 0) - baseline) > 1) stop();
  };
  const onSelection = () => { if (!(window.getSelection()?.isCollapsed ?? true)) stop(); };
  const onVisibility = () => { if (document.hidden) stop(); };
  const opts = { capture: true, passive: true } as const;
  const ev: [EventTarget, string, EventListener][] = [
    [document, 'wheel', stop], [document, 'touchstart', stop], [document, 'touchmove', stop], [document, 'pointerdown', stop],
    [document, 'keydown', onKey as EventListener], [document, 'selectionchange', onSelection], [document, 'visibilitychange', onVisibility],
    [window, 'blur', stop], [window, 'popstate', stop],
  ];
  if (canvas) ev.push([canvas, 'scroll', onScroll]);
  for (const [t, n, f] of ev) t.addEventListener(n, f, opts);

  const timers: number[] = [];
  const end = Math.max(...anims.map((a) => Number(a.effect?.getComputedTiming().endTime ?? 0)));
  // Natural end: drop the (finished, held) animations so no mask / filter remains on any element.
  timers.push(window.setTimeout(cancelReveal, end + 60));
  run = { anims, timers, off: () => { for (const [t, n, f] of ev) t.removeEventListener(n, f, opts); } };
}
