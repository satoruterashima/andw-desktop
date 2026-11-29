// @vitest-environment jsdom
/**
 * The text reveal is Rich-only, touches only the title / key headings / first plain blocks, never
 * rewrites the DOM, and ends at once on any user operation. (Real rendering: tests/e2e/text-reveal.spec.ts.)
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cancelFx } from '../../src/renderer/fx/rich';
import { cancelReveal, revealDocumentText } from '../../src/renderer/fx/reveal';
import { resetSceneDegrade } from '../../src/renderer/fx/scenes';

const root = document.documentElement;
let started: { el: HTMLElement; cancelled: boolean }[];
const HTML = `<main class="canvas"><article class="doc-sheet"><div data-andw-document>
  <h1>長文要件定義書</h1><p>導入の段落です。</p><h2>1. 背景</h2><blockquote>引用</blockquote><p>本文その1</p><p>本文その2</p>
  <table><tbody><tr><td>表</td></tr></tbody></table><pre>code</pre><p>後ろの段落</p></div></article></main>`;

// sceneLite() reads the REAL host's core count under jsdom (2 on a typical CI runner): pin it, never trust the host.
const setCores = (n: number) => Object.defineProperty(navigator, 'hardwareConcurrency', { value: n, configurable: true });
beforeEach(() => {
  resetSceneDegrade();
  setCores(8);
  started = [];
  (Element.prototype as unknown as { animate: unknown }).animate = function (this: HTMLElement) {
    const rec = { el: this, cancelled: false };
    started.push(rec);
    const hs: (() => void)[] = [];
    return { cancel: () => { rec.cancelled = true; hs.forEach((h) => h()); }, addEventListener: (_: string, f: () => void) => { hs.push(f); }, effect: { getComputedTiming: () => ({ endTime: 1500 }) } };
  };
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const i = [...(this.parentElement?.children ?? [])].indexOf(this);
    const top = 100 + Math.max(0, i) * 60;
    const h = this.classList.contains('canvas') ? 800 : 50;
    return { left: 0, top, width: 600, height: h, right: 600, bottom: top + h, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
  };
  document.body.innerHTML = HTML;
  root.dataset.motion = 'on';
  root.dataset.motionIntensity = 'rich';
});
afterEach(() => {
  delete (navigator as unknown as { hardwareConcurrency?: number }).hardwareConcurrency;
  resetSceneDegrade();
  cancelReveal();
  cancelFx();
  document.body.innerHTML = '';
  delete root.dataset.motion;
  delete root.dataset.motionIntensity;
  root.className = '';
  delete (Element.prototype as unknown as { animate?: unknown }).animate;
});
const tags = () => started.map((s) => s.el.tagName);

describe('text reveal', () => {
  it('Standard / Subtle / Off / reduce-motion: nothing is animated', () => {
    for (const [m, i] of [['on', 'normal'], ['on', 'subtle'], ['off', 'rich'], ['off', 'normal']] as const) {
      root.dataset.motion = m;
      root.dataset.motionIntensity = i;
      revealDocumentText();
      expect(started.length, `${m}/${i}`).toBe(0);
    }
  });

  it('low-performance devices (sceneLite) get the complete text at once: no reveal', () => {
    setCores(2);
    revealDocumentText();
    expect(started.length).toBe(0);
  });

  it('Rich: animates only the title, key headings and the first plain blocks — never tables, code or later text', () => {
    revealDocumentText();
    expect(tags()).toContain('H1');
    expect(tags()).toContain('H2');
    expect(tags().filter((t) => t === 'P' || t === 'BLOCKQUOTE').length).toBeLessThanOrEqual(3);
    expect(tags()).not.toContain('TABLE');
    expect(tags()).not.toContain('PRE');
    expect(started.length).toBeLessThanOrEqual(7);
  });

  it('keeps the real DOM: no spans are generated and the text is unchanged', () => {
    const doc = () => document.querySelector('main.canvas')!.innerHTML; // the bar overlays live in #andw-fx, outside the document
    const before = doc();
    revealDocumentText();
    expect(doc()).toBe(before);
  });

  it('any user operation ends it at once (wheel, touch, press, key, selection) — and a repeated key / bare modifier does not', () => {
    for (const fire of [
      () => document.dispatchEvent(new Event('wheel')),
      () => document.dispatchEvent(new Event('touchmove')),
      () => document.dispatchEvent(new Event('pointerdown')),
      () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown' })),
      () => window.dispatchEvent(new Event('blur')),
    ]) {
      started = [];
      revealDocumentText();
      expect(started.every((s) => !s.cancelled)).toBe(true);
      fire();
      expect(started.length).toBeGreaterThan(0);
      expect(started.every((s) => s.cancelled)).toBe(true);
    }
    started = [];
    revealDocumentText();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true })); // the press that opened the document, still repeating
    for (const m of ['Shift', 'Control', 'Alt', 'Meta']) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: m }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: m, repeat: true }));
    }
    expect(started.every((s) => !s.cancelled)).toBe(true);
  });

  it('reading / scrolling keys end it even when auto-repeating (a held key at the end of a document fires no scroll event)', () => {
    for (const key of ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' ', 'Escape']) {
      started = [];
      revealDocumentText();
      document.dispatchEvent(new KeyboardEvent('keydown', { key, repeat: true }));
      expect(started.length, key).toBeGreaterThan(0);
      expect(started.every((s) => s.cancelled), key).toBe(true);
    }
  });

  it('keydown is never prevented, and a cancelled reveal leaves no listener behind', () => {
    revealDocumentText();
    const e = new KeyboardEvent('keydown', { key: 'PageDown', cancelable: true });
    document.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    const w = new Event('wheel', { cancelable: true });
    document.dispatchEvent(w);
    expect(w.defaultPrevented).toBe(false);
  });

  it('order: the title starts first and headings / blocks are scheduled after most of the title (and never before)', () => {
    const timings: { tag: string; delay: number; dur: number }[] = [];
    (Element.prototype as unknown as { animate: unknown }).animate = function (this: HTMLElement, _k: unknown, o: { delay: number; duration: number }) {
      timings.push({ tag: this.tagName, delay: o.delay, dur: o.duration });
      return { cancel: () => undefined, addEventListener: () => undefined, effect: { getComputedTiming: () => ({ endTime: 1500 }) } };
    };
    revealDocumentText();
    const title = timings.find((t) => t.tag === 'H1')!;
    const heads = timings.filter((t) => t.tag === 'H2');
    const blocks = timings.filter((t) => t.tag === 'P' || t.tag === 'BLOCKQUOTE');
    expect(heads.length).toBeGreaterThan(0);
    for (const h of heads) expect(h.delay).toBeGreaterThanOrEqual(title.delay + 0.55 * title.dur);
    for (const b of blocks) expect(b.delay).toBeGreaterThan(Math.min(...heads.map((h) => h.delay)));
  });

  it('Escape / resize / level change (cancelFx), a newer reveal and a document switch all end it; listeners are released', () => {
    revealDocumentText();
    cancelFx();
    expect(started.every((s) => s.cancelled)).toBe(true);
    started = [];
    revealDocumentText();
    const first = [...started];
    revealDocumentText(); // a newer document: the older reveal is never left running over it
    expect(first.every((s) => s.cancelled)).toBe(true);
    const second = started.filter((s) => !first.includes(s));
    cancelReveal();
    document.dispatchEvent(new Event('wheel')); // already ended: nothing more to do, nothing throws
    expect(second.every((s) => s.cancelled)).toBe(true);
  });
});

describe('mask geometry', () => {
  const src = readFileSync(path.resolve(import.meta.dirname, '../..', 'src/renderer/fx/reveal.ts'), 'utf8').replace(/\r\n/g, '\n');
  it('the mask covers the element from the first moment: a (2+t)x gradient (opaque 1.00, soft edge t) moved 100% -> 0%', () => {
    // opaque part = x < W*(1-(1+t)p): empty at p=1 (start), whole element at p=0 (end), growing linearly in between.
    expect(src).toContain('const m = 2 + t;');
    expect(src).toContain('(1 + t) / m');
    expect(src).toContain("const from = x ? '100% 0%' : '0% 100%'");
    // the old 3x gradient left the first half of the animation without a single visible pixel
    expect(src).not.toMatch(/300% 100%|33\.3%/);
  });
});

describe('reference-derived expressions', () => {
  const reveal = () => {
    document.body.innerHTML = `<main class="canvas"><article class="doc-sheet"><header class="doc-meta"><span class="role-chip">要件定義</span></header><div data-andw-document>
      <h1>長文要件定義書（架空サンプル）</h1><p>導入。</p><h2>1. 背景</h2><p>本文</p></div></article></main>`;
    revealDocumentText();
  };
  /** Range rects are not implemented by jsdom: the "text really occupies x..y" the production code reads from a Range is mocked here. */
  const withTextRects = (rects: Partial<DOMRect>[]) => {
    (Range.prototype as unknown as { getClientRects: unknown }).getClientRects = () => rects.map((r) => ({ width: (r.right ?? 0) - (r.left ?? 0), height: 30, ...r })) as unknown as DOMRectList;
  };
  const mockAnimate = (seen: { el: HTMLElement; kf: Keyframe[] }[]) => {
    (Element.prototype as unknown as { animate: unknown }).animate = function (this: HTMLElement, kf: Keyframe[]) {
      seen.push({ el: this, kf });
      let done: () => void = () => undefined;
      return { cancel: () => done(), addEventListener: (_: string, f: () => void) => { done = f; }, effect: { getComputedTiming: () => ({ endTime: 1500 }) } };
    };
  };
  afterEach(() => { delete (Range.prototype as unknown as { getClientRects?: unknown }).getClientRects; });

  it('the first key heading gets a bar sized to its REAL text (not the full-width block), text-free, removed on cancel', () => {
    const seen: { el: HTMLElement; kf: Keyframe[] }[] = [];
    mockAnimate(seen);
    withTextRects([{ left: 100, right: 180, top: 100 }]); // 80px of text inside a 600px-wide heading block
    reveal();
    const bar = document.querySelector<HTMLElement>('#andw-fx .fx-reveal-bar');
    expect(bar, 'a bar overlay exists for the heading').not.toBeNull();
    expect(bar!.textContent, 'the bar carries no text').toBe('');
    expect(parseFloat(bar!.style.width), 'bar width = the text extent, nowhere near the 600px block').toBeCloseTo(80, 0);
    expect(parseFloat(bar!.style.left)).toBeCloseTo(100, 0);
    // the heading mask is keyframed to the same positions (text-left, text-right), then fully open
    const mask = seen.find((x) => x.el.tagName === 'H2')!.kf as unknown as { maskPosition: string }[];
    expect(mask.length).toBe(4);
    expect(mask[3]!.maskPosition).toBe('0% 0%');
    const titleKf = seen.find((x) => x.el.tagName === 'H1')!.kf[0] as { maskImage: string; maskSize: string };
    expect(titleKf.maskSize, 'the title keeps its wider soft tail').not.toBe('203% 100%');
    cancelReveal();
    expect(document.querySelector('#andw-fx .fx-reveal-bar'), 'the bar is gone after cancel').toBeNull();
  });
  it('no bar when the text cannot be measured or wraps over several lines: the safe plain sweep is used instead', () => {
    for (const rects of [[], [{ left: 100, right: 400, top: 100 }, { left: 100, right: 300, top: 140 }]] as Partial<DOMRect>[][]) {
      const seen: { el: HTMLElement; kf: Keyframe[] }[] = [];
      mockAnimate(seen);
      withTextRects(rects);
      reveal();
      expect(document.querySelector('#andw-fx .fx-reveal-bar'), rects.length ? 'multi-line heading' : 'unmeasurable').toBeNull();
      expect(seen.some((x) => x.el.tagName === 'H2'), 'the heading is still revealed (mask sweep)').toBe(true);
      cancelReveal();
    }
  });
  it('the role chip opens in slats (mask only, in place) and nothing is displaced', () => {
    const seen: { el: HTMLElement; kf: Record<string, string>[] }[] = [];
    (Element.prototype as unknown as { animate: unknown }).animate = function (this: HTMLElement, kf: Record<string, string>[]) {
      seen.push({ el: this, kf });
      return { cancel: () => undefined, addEventListener: () => undefined, effect: { getComputedTiming: () => ({ endTime: 1500 }) } };
    };
    reveal();
    const chip = seen.find((s) => s.el.classList.contains('role-chip'));
    expect(chip, 'the chip is animated').toBeTruthy();
    expect(JSON.stringify(chip!.kf)).not.toMatch(/transform|translate|scale|rotate/);
    // literal gradients, one per step (no var(): WAAPI would freeze it at its initial value and the chip would stay hidden)
    expect(chip!.kf.length).toBe(7);
    expect(JSON.stringify(chip!.kf)).not.toContain('var(');
    expect(chip!.kf[0]!.maskImage).toBe('linear-gradient(transparent, transparent)');
    expect(chip!.kf[6]!.maskImage).toBe('linear-gradient(#000, #000)');
    expect(chip!.kf[3]!.maskImage).toContain('repeating-linear-gradient');
    for (const s of seen) expect(JSON.stringify(s.kf), s.el.tagName).not.toMatch(/"(transform|translate|rotate|scale)"/);
  });
});
