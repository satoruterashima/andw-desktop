// @vitest-environment jsdom
/**
 * Rich motion regression guards:
 *  1. Standard (normal) is EXACTLY the former Rich (frozen values) — no silent drift.
 *  2. Subtle / Off are unchanged.
 *  3. Every Rich-only CSS rule and every FX function is gated: Standard / Subtle / Off / OS reduced motion never run them.
 *  4. Rapid use cannot pile up nodes; Escape / mode change cancels everything.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sanitizeSettings, DEFAULT_SETTINGS } from '../../src/shared/settings';
import { afterimage, cancelFx, closeToOrigin, installRichFx, openFromOrigin, richFxOn, ripple, shake, sweepLine, traceRect } from '../../src/renderer/fx/rich';

const read = (p: string) => readFileSync(path.resolve(__dirname, '../../', p), 'utf8').split('\r\n').join('\n');
const tokens = read('src/renderer/styles/tokens.css');

function block(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(selector + ' {');
  expect(start, `block ${selector} exists`).toBeGreaterThanOrEqual(0);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

/** The "Rich" level as it shipped before the Rich motion redesign. Frozen on purpose. */
const LEGACY_RICH = {
  '--andw-dur-hover': '170ms',
  '--andw-dur-tab': '300ms',
  '--andw-dur-panel': '380ms',
  '--andw-dur-page': '520ms',
  '--andw-dur-exit': '220ms',
  '--andw-dur-sheet': '460ms',
  '--andw-enter-distance': '36px',
  '--andw-enter-scale': '0.96',
  '--andw-stagger': '55ms',
  '--andw-ease-enter': 'cubic-bezier(0.18, 1.18, 0.34, 1)',
  '--andw-ease-sheet': 'cubic-bezier(0.2, 1.1, 0.3, 1)',
  '--andw-hover-lift': '-2px',
  '--andw-press-scale': '0.94',
  '--andw-pop-scale': '1.18',
};
const LEGACY_SUBTLE = {
  '--andw-dur-hover': '100ms',
  '--andw-dur-tab': '140ms',
  '--andw-dur-panel': '180ms',
  '--andw-dur-page': '180ms',
  '--andw-dur-exit': '0ms',
  '--andw-dur-sheet': '200ms',
  '--andw-enter-distance': '0px',
  '--andw-enter-scale': '1',
  '--andw-stagger': '0ms',
  '--andw-hover-lift': '0px',
  '--andw-press-scale': '0.985',
  '--andw-pop-scale': '1.02',
};

describe('Standard (normal) equals the former Rich', () => {
  it('token values are identical to the frozen legacy Rich set', () => {
    expect(block(tokens, ':root[data-motion-intensity="normal"]')).toEqual(LEGACY_RICH);
  });

  it('the un-attributed default (:root) motion tokens are the Standard values too', () => {
    const root = block(tokens, ':root');
    for (const [k, v] of Object.entries(LEGACY_RICH)) expect(root[k], k).toBe(v);
  });

  it('the former Rich-only staging rules (stagger, article settle, indicator glow) now live under normal, byte for byte, and none remain under rich', () => {
    const base = read('src/renderer/styles/base.css');
    const ui = read('src/renderer/styles/codex-ui.css');
    expect(base).not.toMatch(/data-motion-intensity="rich"/);
    expect(ui).not.toMatch(/data-motion-intensity="rich"/);
    expect(base).toContain(':root[data-motion-intensity="normal"]:not([data-motion="off"]) .doc-sheet.page-enter:not(.is-leaving) {\n  animation-name: andw-fade-only;');
    for (let i = 1; i <= 6; i++) {
      expect(base).toContain(`[data-andw-document] > :nth-child(${i}) { animation-delay: calc(var(--andw-stagger) * ${i}); }`);
    }
    expect(ui).toContain(':root[data-motion-intensity="normal"]:not([data-motion="off"]) .nav-indicator { box-shadow: 0 0 10px var(--andw-accent); }');
  });

  it('Subtle is unchanged', () => {
    expect(block(tokens, ':root[data-motion-intensity="subtle"]')).toEqual(LEGACY_SUBTLE);
  });

  it('Motion OFF still zeroes every duration and every Rich FX duration', () => {
    const off = block(tokens, ':root[data-motion="off"]');
    for (const k of ['--andw-dur-hover', '--andw-dur-tab', '--andw-dur-panel', '--andw-dur-page', '--andw-dur-exit', '--andw-dur-sheet', '--fx-trace', '--fx-wipe', '--fx-ripple', '--fx-press']) {
      expect(off[k], k).toBe('0ms');
    }
    expect(off['--andw-stagger']).toBe('0ms');
    // Off must come after the Rich block so it wins at equal specificity.
    expect(tokens.indexOf(':root[data-motion="off"] {')).toBeGreaterThan(tokens.indexOf(':root[data-motion-intensity="rich"] {'));
  });

  it('new Rich is a different design, not a stretched Standard (distinct values, own FX tokens, spring easing)', () => {
    const rich = block(tokens, ':root[data-motion-intensity="rich"]');
    expect(rich['--andw-ease-enter']).toMatch(/^linear\(/);
    expect(rich['--fx-wipe']).toBeDefined();
    expect(rich['--andw-dur-page']).not.toBe(LEGACY_RICH['--andw-dur-page']);
    // Per-element timing: a small control is short, a screen stage is long (180-360ms vs 450-850ms).
    expect(parseInt(rich['--fx-press']!)).toBeGreaterThanOrEqual(180);
    expect(parseInt(rich['--fx-press']!)).toBeLessThanOrEqual(360);
    // The document stage is calm and short (entrance 180-240ms, exit <= 160ms) — never a long dark/blank gap.
    expect(parseInt(rich['--fx-wipe']!)).toBeGreaterThanOrEqual(180);
    expect(parseInt(rich['--fx-wipe']!)).toBeLessThanOrEqual(240);
    expect(parseInt(rich['--andw-dur-exit']!)).toBeLessThanOrEqual(160);
  });
});

describe('settings: nothing destructive', () => {
  it('a stored "rich" stays "rich" (now the new Rich), "normal" stays "normal", default is normal', () => {
    expect(sanitizeSettings({ motion: { mode: 'system', intensity: 'rich' } }).motion.intensity).toBe('rich');
    expect(sanitizeSettings({ motion: { mode: 'system', intensity: 'normal' } }).motion.intensity).toBe('normal');
    expect(sanitizeSettings({ motion: { mode: 'off', intensity: 'subtle' } }).motion).toEqual({ mode: 'off', intensity: 'subtle', deckPreview: false });
    expect(DEFAULT_SETTINGS.motion.intensity).toBe('normal');
  });
});

describe('Rich-only CSS is fully gated', () => {
  const css = read('src/renderer/styles/fx-rich.css');
  const GATE = ':root[data-motion-intensity="rich"]:not([data-motion="off"])';

  it('every non-overlay rule sits inside the gated block; keyframes are the only top-level rules besides #andw-fx', () => {
    const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    // Remove gated blocks (balanced braces), keyframes and the overlay layer; nothing else may remain.
    let rest = noComments;
    const strip = (re: RegExp) => {
      for (;;) {
        const m = re.exec(rest);
        if (!m) break;
        let depth = 0;
        let i = rest.indexOf('{', m.index);
        const start = m.index;
        for (; i < rest.length; i++) {
          if (rest[i] === '{') depth++;
          if (rest[i] === '}' && --depth === 0) break;
        }
        rest = rest.slice(0, start) + rest.slice(i + 1);
      }
    };
    strip(new RegExp(GATE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{'));
    strip(/@keyframes\s+[\w-]+\s*\{/);
    strip(/@property\s+[\w-]+\s*\{/);
    strip(/#andw-fx[^{]*\{/);
    expect(rest.trim()).toBe('');
  });

  it('selectors that touch real UI (not the overlay) never appear outside the gate', () => {
    const outside = css.replace(/\/\*[\s\S]*?\*\//g, '').split(GATE)[0]!;
    expect(outside).not.toMatch(/\.doc-sheet|\.project-card|\.source-pane|\.dialog|\.collapse|\.fx-press/);
  });
});

describe('shared hover language (ui-hover.css) and the outline light', () => {
  const hover = read('src/renderer/styles/ui-hover.css');
  const rich = read('src/renderer/styles/fx-rich.css');
  const TARGETS = ['.tb-btn', '.dock-btn', '.nav-project-head', '.nav-tag-btn', '.nav-tag', '.root-card', '.tree-row.is-dir'];
  it('static hover / focus / active states exist for every target and are NOT gated by the motion level (Off keeps them)', () => {
    expect(hover).not.toMatch(/data-motion/);
    for (const t of TARGETS) expect(hover, t).toContain(`${t}:hover`);
    expect(hover).toContain('.tb-btn:active:not(:disabled)');
    expect(hover).toContain('.tb-btn.is-on');
  });
  it('the travelling outline light covers the same targets, runs one lap (never infinite) and only on hover / keyboard focus', () => {
    for (const t of TARGETS) expect(rich, t).toContain(t);
    expect(rich).not.toMatch(/infinite/);
    expect(rich).toMatch(/:is\(:hover, :focus-visible\)::after/);
    expect(rich).toMatch(/andw-fx-outline var\(--fx-outline\)[^;]* 1 both/);
  });
});

describe('FX functions are gated and bounded', () => {
  const root = document.documentElement;
  let animated: HTMLElement[];
  const fakeAnim = () => {
    const l: Record<string, Array<() => void>> = {};
    return {
      addEventListener: (t: string, f: () => void) => (l[t] ??= []).push(f),
      removeEventListener: () => undefined,
      cancel: () => (l.cancel ?? []).forEach((f) => f()),
      finish: () => (l.finish ?? []).forEach((f) => f()),
    };
  };
  beforeEach(() => {
    animated = [];
    (Element.prototype as unknown as { animate: unknown }).animate = function (this: HTMLElement) {
      animated.push(this);
      return fakeAnim();
    };
    Element.prototype.getBoundingClientRect = () => ({ left: 10, top: 10, width: 200, height: 60, right: 210, bottom: 70, x: 10, y: 10, toJSON: () => ({}) }) as DOMRect;
  });
  afterEach(() => {
    cancelFx();
    document.getElementById('andw-fx')?.remove();
    delete root.dataset.motion;
    delete root.dataset.motionIntensity;
    delete (Element.prototype as unknown as { animate?: unknown }).animate;
  });

  const runAll = () => {
    const panel = document.createElement('div');
    document.body.append(panel);
    ripple(50, 50, { particles: true });
    traceRect({ left: 0, top: 0, width: 40, height: 20 }, { left: 10, top: 10, width: 200, height: 100 });
    sweepLine({ left: 0, top: 0, width: 200, height: 100 });
    sweepLine({ left: 0, top: 0, width: 200, height: 2 });
    afterimage({ left: 0, top: 0, width: 100, height: 40 });
    shake(panel);
    openFromOrigin(panel);
    void closeToOrigin(panel);
    panel.remove();
  };

  it.each([
    ['normal', 'on'],
    ['subtle', 'on'],
    ['rich', 'off'], // Motion OFF
    ['normal', 'off'],
    ['subtle', 'off'],
  ])('intensity %s with data-motion=%s: nothing is created, nothing animates', (intensity, motion) => {
    root.dataset.motionIntensity = intensity;
    root.dataset.motion = motion;
    expect(richFxOn()).toBe(false);
    runAll();
    expect(animated).toEqual([]);
    expect(document.getElementById('andw-fx')).toBeNull();
  });

  it('rich + motion on: effects are created inside one aria-hidden, non-interactive layer', () => {
    root.dataset.motionIntensity = 'rich';
    root.dataset.motion = 'on';
    expect(richFxOn()).toBe(true);
    ripple(50, 50, { particles: true });
    const layer = document.getElementById('andw-fx')!;
    expect(layer.getAttribute('aria-hidden')).toBe('true');
    expect(layer.childElementCount).toBe(7); // 1 ring + 6 particles
  });

  it('rapid use is capped (no pile-up) and cancelFx() empties the layer', () => {
    root.dataset.motionIntensity = 'rich';
    root.dataset.motion = 'on';
    for (let i = 0; i < 40; i++) ripple(i, i, { particles: true });
    expect(document.getElementById('andw-fx')!.childElementCount).toBeLessThanOrEqual(30);
    cancelFx();
    expect(document.getElementById('andw-fx')!.childElementCount).toBe(0);
  });

  it('Escape and a switch away from Rich cancel running effects', async () => {
    root.dataset.motionIntensity = 'rich';
    root.dataset.motion = 'on';
    const uninstall = installRichFx();
    ripple(30, 30, { particles: true });
    const layer = document.getElementById('andw-fx')!;
    expect(layer.childElementCount).toBeGreaterThan(0);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(layer.childElementCount).toBe(0);
    ripple(30, 30);
    expect(layer.childElementCount).toBe(1);
    root.dataset.motionIntensity = 'normal'; // switching level: observer cancels
    await new Promise((r) => setTimeout(r, 0));
    expect(layer.childElementCount).toBe(0);
    uninstall();
  });

  it('delegated press FX only fire in Rich: pressing a primary button ripples in Rich and does nothing in Standard', () => {
    const btn = document.createElement('button');
    btn.className = 'btn btn-primary';
    document.body.append(btn);
    const uninstall = installRichFx();
    const press = () => btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 20, clientY: 20 }));
    root.dataset.motionIntensity = 'normal';
    root.dataset.motion = 'on';
    press();
    expect(btn.classList.contains('fx-press')).toBe(false);
    expect(document.getElementById('andw-fx')).toBeNull();
    root.dataset.motionIntensity = 'rich';
    press();
    expect(btn.classList.contains('fx-press')).toBe(true);
    expect(document.getElementById('andw-fx')!.childElementCount).toBeGreaterThan(0);
    root.dataset.motion = 'off';
    btn.classList.remove('fx-press');
    cancelFx();
    press();
    expect(btn.classList.contains('fx-press')).toBe(false);
    uninstall();
    btn.remove();
  });
});

describe('vi sanity', () => {
  it('uses vi', () => expect(vi).toBeDefined());
});
