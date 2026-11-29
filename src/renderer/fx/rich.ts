/**
 * Rich-only FX layer.
 *
 * Everything in this file is the "game-UI" direction of the 豊か (rich) level. It is reachable ONLY when
 * `richFxOn()` is true, i.e. motion is not off (Motion OFF and the OS "reduce motion" setting both set data-motion="off")
 * AND the intensity is "rich". Standard / Subtle / Off never create a node, a listener-side effect, or a timer from here.
 *
 * Design rules:
 *  - Overlay nodes live in one fixed, pointer-events:none layer (`#andw-fx`, aria-hidden) so content, focus and clicks are never blocked.
 *  - Only transform / opacity are animated (compositor friendly). Nothing loops; every effect is a one-shot ≤ 760ms.
 *  - Effects are cancelled on Escape, window resize, motion/intensity change, and are capped (rapid clicks cannot pile up).
 *  - No external assets, no network, no eval — plain DOM + Web Animations API.
 */

export interface FxRect {
  left: number;
  top: number;
  width: number;
  height: number;
}
export interface Origin {
  x: number;
  y: number;
  rect: FxRect | null;
  /** The element that was pressed (kept so a scene can read its label / look). May be detached by the time it is used. */
  el: Element | null;
  at: number;
}

/** The single JS gate for every Rich-only effect. */
export function richFxOn(): boolean {
  const d = document.documentElement.dataset;
  return d.motion !== 'off' && d.motionIntensity === 'rich';
}

const MAX_NODES = 30;
const live = new Set<Animation>();
let layer: HTMLElement | null = null;

function getLayer(): HTMLElement {
  if (layer && layer.isConnected) return layer;
  const el = document.createElement('div');
  el.id = 'andw-fx';
  el.setAttribute('aria-hidden', 'true');
  // A manual popover lives in the browser's top layer, so ripples stay visible above a modal <dialog> (settings / search).
  el.setAttribute('popover', 'manual');
  document.body.append(el);
  layer = el;
  raiseLayer(el);
  return el;
}

/** (Re)open the popover so the layer is the last thing in the top layer. Only done while the layer is empty (nothing mid-flight). */
function raiseLayer(el: HTMLElement): void {
  try {
    if (typeof el.showPopover !== 'function') return;
    if (el.matches(':popover-open')) el.hidePopover();
    el.showPopover();
  } catch {
    /* unsupported: the layer still works below modal dialogs */
  }
}

const toRect = (r: DOMRect | FxRect): FxRect => ({ left: r.left, top: r.top, width: r.width, height: r.height });

/** Append a node to the overlay layer (capped). Used by scenes that start their animation a frame later. */
export function fxMount(node: HTMLElement): void {
  const host = getLayer();
  if (host.childElementCount === 0 && document.querySelector('dialog[open]')) raiseLayer(host);
  while (host.childElementCount >= MAX_NODES) host.firstElementChild?.remove();
  host.append(node);
}

/** Register an animation so Escape / resize / level change cancel it; `node` (if given) is removed when it ends. */
export function fxTrack(anim: Animation, node?: HTMLElement): void {
  live.add(anim);
  const done = () => {
    live.delete(anim);
    node?.remove();
  };
  anim.addEventListener('finish', done, { once: true });
  anim.addEventListener('cancel', done, { once: true });
}

const cancelHooks = new Set<() => void>();
/** Run `fn` whenever everything is cancelled (scenes use it to drop their html classes / state). Returns the unsubscribe. */
export function onFxCancel(fn: () => void): () => void {
  cancelHooks.add(fn);
  return () => cancelHooks.delete(fn);
}

/** Mount a node in the layer, play it once, and remove it when finished or cancelled. */
function play(node: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions): Animation | null {
  if (!richFxOn() || typeof node.animate !== 'function') return null;
  fxMount(node);
  const anim = node.animate(keyframes, { fill: 'both', ...options });
  live.add(anim);
  const done = () => {
    live.delete(anim);
    node.remove();
  };
  anim.addEventListener('finish', done, { once: true });
  anim.addEventListener('cancel', done, { once: true });
  return anim;
}

export function fxBox(cls: string, rect?: FxRect): HTMLElement {
  const n = document.createElement('div');
  n.className = cls;
  if (rect) {
    n.style.left = `${rect.left}px`;
    n.style.top = `${rect.top}px`;
    n.style.width = `${rect.width}px`;
    n.style.height = `${rect.height}px`;
  }
  return n;
}

/** Cancel everything now (Escape, resize, mode change). Safe to call any time. */
export function cancelFx(): void {
  for (const a of [...live]) a.cancel();
  live.clear();
  if (layer) layer.replaceChildren();
  for (const h of [...cancelHooks]) h();
}

const reduce = (ms: number): number => Math.max(0, Math.round(ms));

/* ------------------------------------------------------------------------------------------------ origin tracking */

let origin: Origin | null = null;
export function lastOrigin(maxAgeMs = 900): Origin | null {
  return origin && performance.now() - origin.at <= maxAgeMs ? origin : null;
}
export function recordOrigin(x: number, y: number, el: Element | null): void {
  origin = { x, y, rect: el ? toRect(el.getBoundingClientRect()) : null, el, at: performance.now() };
}

/* -------------------------------------------------------------------------------------------------- effects */

/**
 * Ripple at the press position: a ring that expands + (optionally) a handful of short particles.
 * Reference principle: "Button-to-modal" (the press point is the origin of what follows) + game-UI particle accents.
 * `tone` separates success (accent) from failure (danger).
 */
export function ripple(x: number, y: number, opts: { size?: number; particles?: boolean; tone?: 'accent' | 'danger'; ms?: number } = {}): void {
  if (!richFxOn()) return;
  const size = opts.size ?? 120;
  const ms = reduce(opts.ms ?? 460);
  const color = opts.tone === 'danger' ? 'var(--andw-danger)' : 'var(--andw-accent)';
  const ring = fxBox('fx-ring');
  ring.style.cssText += `left:${x - size / 2}px;top:${y - size / 2}px;width:${size}px;height:${size}px;--fx-c:${color}`;
  play(ring, [{ transform: 'scale(0.12)', opacity: 0.85 }, { transform: 'scale(1)', opacity: 0 }], { duration: ms, easing: 'cubic-bezier(0.16, 0.8, 0.3, 1)' });
  if (opts.particles) {
    const n = 6;
    for (let i = 0; i < n; i++) {
      const a = (Math.PI * 2 * i) / n + (i % 2 ? 0.3 : -0.2);
      const d = 26 + (i % 3) * 8;
      const dot = fxBox('fx-dot');
      dot.style.cssText += `left:${x - 2}px;top:${y - 2}px;--fx-c:${color}`;
      play(dot, [{ transform: 'translate(0,0) scale(1)', opacity: 1 }, { transform: `translate(${Math.cos(a) * d}px,${Math.sin(a) * d}px) scale(0.2)`, opacity: 0 }], { duration: reduce(ms * 0.8), easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)' });
    }
  }
}

/**
 * Shared-element trace: a thin glowing frame starts at the pressed element and travels / grows into the target area,
 * so the button the user pressed and the screen that follows are visually connected.
 * Reference principle: "transaction list with view transitions" (position continuity) — implemented with plain WAAPI.
 */
export function traceRect(from: FxRect, to: FxRect, ms?: number): void {
  if (!richFxOn() || to.width < 8 || to.height < 8) return;
  const frame = fxBox('fx-frame', to);
  const sx = Math.max(0.02, from.width / to.width);
  const sy = Math.max(0.02, from.height / to.height);
  const dx = from.left - to.left;
  const dy = from.top - to.top;
  const start = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
  play(
    frame,
    [
      { transform: start, opacity: 0, offset: 0 },
      { transform: start, opacity: 0.7, offset: 0.12 },
      { transform: 'none', opacity: 0.55, offset: 0.7 },
      { transform: 'none', opacity: 0, offset: 1 },
    ],
    { duration: reduce(ms ?? 420), easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
  );
}

/** A narrow light line crossing a rectangle (the leading edge of a mask wipe, or a button highlight). */
export function sweepLine(rect: FxRect, opts: { ms?: number; vertical?: boolean; delay?: number; reverse?: boolean } = {}): void {
  if (!richFxOn()) return;
  const ms = reduce(opts.ms ?? 520);
  if (rect.height <= 4) {
    // Edge pass: a short bright segment travels along a thin edge (hover on a card / row).
    const w = Math.min(56, rect.width * 0.4);
    const seg = fxBox('fx-line fx-line-h', { left: rect.left, top: rect.top, width: w, height: 2 });
    play(seg, [{ transform: 'translateX(0)', opacity: 0 }, { opacity: 1, offset: 0.25 }, { transform: `translateX(${Math.max(0, rect.width - w)}px)`, opacity: 0 }], { duration: ms, easing: 'cubic-bezier(0.3, 0.7, 0.2, 1)' });
    return;
  }
  if (opts.vertical) {
    const line = fxBox('fx-line fx-line-h', { left: rect.left, top: rect.top, width: rect.width, height: 3 });
    play(line, [{ transform: `translateY(${opts.reverse ? rect.height : 0}px)`, opacity: 0 }, { opacity: 1, offset: 0.2 }, { transform: `translateY(${opts.reverse ? 0 : rect.height}px)`, opacity: 0 }], { duration: ms, delay: opts.delay ?? 0, easing: 'cubic-bezier(0.3, 0.7, 0.2, 1)' });
    return;
  }
  const line = fxBox('fx-line fx-line-v', { left: rect.left, top: rect.top, width: 3, height: rect.height });
  const to = rect.width;
  play(line, [{ transform: `translateX(${opts.reverse ? to : 0}px) skewX(-10deg)`, opacity: 0 }, { opacity: 1, offset: 0.18 }, { transform: `translateX(${opts.reverse ? 0 : to}px) skewX(-10deg)`, opacity: 0 }], { duration: ms, delay: opts.delay ?? 0, easing: 'cubic-bezier(0.3, 0.7, 0.2, 1)' });
}

/** Short afterimage: a tinted copy of a rectangle that lingers briefly while the real thing moves on. */
export function afterimage(rect: FxRect, opts: { dx?: number; dy?: number; ms?: number } = {}): void {
  if (!richFxOn()) return;
  const ghost = fxBox('fx-ghost', rect);
  play(ghost, [{ transform: 'translate(0,0)', opacity: 0.5 }, { transform: `translate(${opts.dx ?? 0}px, ${opts.dy ?? 0}px)`, opacity: 0 }], { duration: reduce(opts.ms ?? 300), easing: 'ease-out' });
}

/** Failure feedback: a short horizontal shake of the element itself (not the overlay). Distinct from the success pop. */
export function shake(el: Element | null): void {
  if (!richFxOn() || !el || typeof (el as HTMLElement).animate !== 'function') return;
  const a = (el as HTMLElement).animate(
    [{ translate: '0 0' }, { translate: '-6px 0' }, { translate: '5px 0' }, { translate: '-3px 0' }, { translate: '0 0' }],
    { duration: 340, easing: 'ease-out' },
  );
  live.add(a);
  a.addEventListener('finish', () => live.delete(a), { once: true });
  a.addEventListener('cancel', () => live.delete(a), { once: true });
}

/**
 * A panel (dialog, palette) opens FROM the pressed point: a circular mask grows from the origin while the panel springs
 * from a smaller scale. Returns a function that plays the way back to the origin and resolves when it is done.
 * Reference principle: "Button-to-modal GSAP" — the surface grows out of the button that was pressed.
 */
export function openFromOrigin(panel: HTMLElement, rectOverride?: FxRect): void {
  if (!richFxOn() || typeof panel.animate !== 'function') return;
  const o = lastOrigin(1200);
  const pr = panel.getBoundingClientRect();
  const ox = (rectOverride ? rectOverride.left + rectOverride.width / 2 : o?.x ?? pr.left + pr.width / 2) - pr.left;
  const oy = (rectOverride ? rectOverride.top + rectOverride.height / 2 : o?.y ?? pr.top) - pr.top;
  const r = Math.hypot(Math.max(ox, pr.width - ox), Math.max(oy, pr.height - oy)) + 8;
  const a = panel.animate(
    [
      { clipPath: `circle(18px at ${ox}px ${oy}px)`, opacity: 0.4, transform: 'scale(0.9)' },
      { clipPath: `circle(${r}px at ${ox}px ${oy}px)`, opacity: 1, transform: 'scale(1)' },
    ],
    { duration: 480, easing: 'cubic-bezier(0.16, 0.9, 0.24, 1)' },
  );
  live.add(a);
  const end = () => {
    live.delete(a);
    panel.style.clipPath = '';
  };
  a.addEventListener('finish', end, { once: true });
  a.addEventListener('cancel', end, { once: true });
}

/** Way back: shrink to the origin (short — closing is simpler than opening). Resolves when finished or cancelled. */
export function closeToOrigin(panel: HTMLElement): Promise<void> {
  if (!richFxOn() || typeof panel.animate !== 'function') return Promise.resolve();
  const o = lastOrigin(60_000);
  const pr = panel.getBoundingClientRect();
  const ox = (o?.x ?? pr.left + pr.width / 2) - pr.left;
  const oy = (o?.y ?? pr.top) - pr.top;
  const r = Math.hypot(Math.max(ox, pr.width - ox), Math.max(oy, pr.height - oy)) + 8;
  const a = panel.animate(
    [
      { clipPath: `circle(${r}px at ${ox}px ${oy}px)`, opacity: 1, transform: 'scale(1)' },
      { clipPath: `circle(16px at ${ox}px ${oy}px)`, opacity: 0, transform: 'scale(0.94)' },
    ],
    { duration: 220, easing: 'cubic-bezier(0.5, 0, 0.9, 0.4)', fill: 'forwards' },
  );
  live.add(a);
  return new Promise((resolve) => {
    const end = () => {
      live.delete(a);
      resolve();
    };
    a.addEventListener('finish', end, { once: true });
    a.addEventListener('cancel', end, { once: true });
  });
}

/* ------------------------------------------------------------------------------------------ delegated input FX */

/** Important controls get ripple + press + (primary buttons / cards) a short particle burst. Plain buttons get the press only. */
const IMPORTANT = '.btn-primary, .dock-search, .tb-search, .nav-item, .nav-project-head, .tree-row, .project-card, .root-card, .palette-item, .nav-tag-btn, .segmented-item';
const PRESSABLE = `${IMPORTANT}, .btn, .dock-btn, .tb-btn, .icon-btn, .tag-chip, .doc-tag-add`;
const BURST = '.btn-primary, .project-card';
// Labels / toolbar / Dock use the CSS outline light (fx-rich.css §F); rows and cards keep this edge pass.
const HOVER_TRACE = '.nav-item, .tree-row:not(.is-dir), .project-card, .btn-primary';
const ORIGIN_TARGET = `${PRESSABLE}, button, a, [role="option"]`;

function isDisabled(el: Element): boolean {
  return (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true';
}

const hoverAt = new WeakMap<Element, number>();

/** Install the delegated listeners once. Every handler re-checks richFxOn(), so switching level needs no re-install. */
export function installRichFx(): () => void {
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || !(e.target instanceof Element)) return;
    const target = e.target.closest(ORIGIN_TARGET);
    recordOrigin(e.clientX, e.clientY, target);
    if (!richFxOn() || !target || isDisabled(target)) return;
    const pressable = target.closest(PRESSABLE);
    if (pressable) pulse(pressable as HTMLElement, 'fx-press');
    if (target.closest(IMPORTANT)) ripple(e.clientX, e.clientY, { size: 96, ms: 420, particles: !!target.closest(BURST) });
  };
  const onClick = (e: MouseEvent) => {
    // Keyboard activation (Enter / Space on a focused button) arrives as a click with detail 0: give it a focus-ring pulse
    // and make its element the origin of whatever opens next.
    if (e.detail !== 0 || !(e.target instanceof Element)) return;
    const target = e.target.closest(ORIGIN_TARGET);
    if (!target) return;
    const r = target.getBoundingClientRect();
    recordOrigin(r.left + r.width / 2, r.top + r.height / 2, target);
    if (richFxOn() && !isDisabled(target)) pulse(target as HTMLElement, 'fx-press');
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') cancelFx();
  };
  const onOver = (e: PointerEvent) => {
    if (!richFxOn() || !(e.target instanceof Element)) return;
    const el = e.target.closest(HOVER_TRACE);
    if (!el || isDisabled(el) || (e.relatedTarget instanceof Node && el.contains(e.relatedTarget))) return;
    const now = performance.now();
    if (now - (hoverAt.get(el) ?? 0) < 900) return;
    hoverAt.set(el, now);
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 16) return;
    // The light passes along the top edge once (the "boundary follows the pointer" feel) — one short line, no loop.
    sweepLine({ left: r.left, top: r.top, width: r.width, height: 2 }, { ms: 420 });
  };
  const onResize = () => cancelFx();
  const mo = new MutationObserver(() => {
    if (!richFxOn()) cancelFx();
  });
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion', 'data-motion-intensity'] });
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('pointerover', onOver, true);
  window.addEventListener('resize', onResize);
  return () => {
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('pointerover', onOver, true);
    window.removeEventListener('resize', onResize);
    mo.disconnect();
    cancelFx();
  };
}

/** Re-triggerable one-shot CSS class (removed on animationend, so rapid presses restart it cleanly). */
function pulse(el: HTMLElement, cls: string): void {
  el.classList.remove(cls);
  void el.offsetWidth; // restart the animation
  el.classList.add(cls);
  const off = (ev: AnimationEvent) => {
    if (ev.target !== el) return;
    el.classList.remove(cls);
    el.removeEventListener('animationend', off);
  };
  el.addEventListener('animationend', off);
}

/** Close a native <dialog> with the way-back animation (Rich) or immediately (everything else). Reopening during the animation wins. */
export function closeDialogFx(dialog: HTMLDialogElement, stillClosing: () => boolean): void {
  if (!richFxOn()) {
    dialog.close();
    return;
  }
  void closeToOrigin(dialog).then(() => {
    const go = stillClosing();
    if (go && dialog.open) dialog.close();
    cancelAnimationsOf(dialog); // drop the held end-state so a later open starts clean
  });
}

/** Called when a dialog (re)opens: removes any held end-state and plays the grow-from-origin entrance (Rich only). */
export function openDialogFx(dialog: HTMLDialogElement): void {
  cancelAnimationsOf(dialog);
  if (!richFxOn()) return;
  requestAnimationFrame(() => openFromOrigin(dialog));
}

/** getAnimations() is missing in some environments (jsdom); a missing API simply means there is nothing to cancel. */
function cancelAnimationsOf(el: Element): void {
  if (typeof el.getAnimations !== 'function') return;
  for (const a of el.getAnimations()) a.cancel();
}
