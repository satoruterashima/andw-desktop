// @vitest-environment jsdom
/**
 * The scene layer is Rich-only, bounded, cancellable and leaves no state behind.
 * (Visual behaviour is verified in real Electron: tests/e2e/rich-scenes.spec.ts.)
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cancelFx, recordOrigin } from '../../src/renderer/fx/rich';
import { closePaletteFx, installScenes, openPaletteFx, palettePick, resetSceneDegrade, sceneIsClaimed, startDocToDoc } from '../../src/renderer/fx/scenes';

const read = (f: string) => readFileSync(path.resolve(import.meta.dirname, '../..', f), 'utf8').replace(/\r\n/g, '\n');
const root = document.documentElement;

function fakeAnim() {
  const l: Record<string, Array<() => void>> = {};
  return {
    addEventListener: (t: string, f: () => void) => (l[t] ??= []).push(f),
    removeEventListener: () => undefined,
    cancel: () => (l.cancel ?? []).forEach((f) => f()),
    finish: () => (l.finish ?? []).forEach((f) => f()),
  };
}

describe('scenes: tokens and gating (static)', () => {
  const tokens = read('src/renderer/styles/tokens.css');
  const css = read('src/renderer/styles/fx-rich.css');
  const KEYS = ['--fx-scene-a', '--fx-scene-b', '--fx-scene-open', '--fx-scene-close', '--fx-scene-pick'];

  it('every scene duration is zeroed by Motion OFF and defined only in the Rich block', () => {
    const off = tokens.slice(tokens.indexOf(':root[data-motion="off"] {'));
    const richStart = tokens.indexOf(':root[data-motion-intensity="rich"] {');
    const richBlock = tokens.slice(richStart, tokens.indexOf('}', richStart));
    const beforeRich = tokens.slice(0, richStart);
    for (const k of KEYS) {
      expect(off, k).toMatch(new RegExp(`${k}: 0ms`));
      expect(richBlock, k).toContain(k + ':');
      expect(beforeRich, `${k} is not defined for Standard / Subtle`).not.toContain(k + ':');
    }
  });
  it('scene durations are short stage lengths (<= 700ms) — no long dark / blank gap', () => {
    for (const k of KEYS) {
      const m = new RegExp(`${k}: (\\d+)ms`).exec(tokens);
      expect(Number(m?.[1]), k).toBeLessThanOrEqual(700);
    }
  });
  it('the hero is a plain panel in the element / document colours: no accent glow or outline (the UI element leads, not the light)', () => {
    const m = /#andw-fx \.fx-hero \{([^}]*)\}/.exec(css.replace(/\/\*[\s\S]*?\*\//g, ''));
    expect(m).not.toBeNull();
    expect(m![1]).not.toMatch(/accent|glow/);
    expect(css).not.toMatch(/fx-hero\.is-edge/);
  });
  it('scene CSS never loops, never darkens the document (no opacity below .4 on real content) and stays in the Rich gate', () => {
    const scene = css.slice(css.indexOf('G. scenes'));
    expect(scene).not.toMatch(/infinite/);
    expect(css).toMatch(/\.fx-hero/);
    // The document sheet exit/enter budget is unchanged: dims to .4 only.
    expect(css).toMatch(/andw-rich-exit[\s\S]*opacity: 0\.4/);
  });
  it('no flying-title machinery exists anywhere in the scene layer', () => {
    const scenesSrc = read('src/renderer/fx/scenes.ts');
    // Matches only actual declarations/usages, not the historical mention of these names in doc comments.
    expect(scenesSrc).not.toMatch(/function (snapshotText|playFly|flyTarget|restingRect)\(|interface FlySource|\.fly\b|fx-fly-target|fxBox\('fx-text'\)/);
    expect(css).not.toMatch(/fx-fly-target|\.fx-text\b/);
  });
  it('the document entrance/exit never transforms the article (that would drag the real title along); the title gets its own opacity-only rule', () => {
    const a = css.slice(css.indexOf('A. document switch'), css.indexOf('B. click / selection'));
    expect(a).toMatch(/@keyframes andw-rich-enter \{\s*from \{\s*opacity: 0\.5;\s*\}\s*\}/);
    expect(a).toMatch(/@keyframes andw-rich-exit \{\s*to \{\s*opacity: 0\.4;\s*\}\s*\}/);
    expect(a).toMatch(/andw-rich-title-in/);
    expect(a).toMatch(/:is\(h1, h2\)/);
  });
  it('the Deck surface shells live UNDER the document, hold no text / clone, and animate transform + opacity only', () => {
    const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const layer = /#andw-fx-back \{([^}]*)\}/.exec(plain);
    expect(layer).not.toBeNull();
    expect(layer![1]).toMatch(/z-index: 0/); // not the top-layer overlay: it can never cover the content
    expect(layer![1]).toMatch(/perspective:/);
    expect(layer![1]).toMatch(/overflow: hidden/);
    // The face is the sheet's own surface (same tokens), never a tinted / dark plate.
    expect(/#andw-fx-back \.fx-shell-face \{([^}]*)\}/.exec(plain)![1]).toMatch(/background: var\(--andw-doc-bg\);\s*box-shadow: var\(--andw-doc-shadow\);/);
    expect(plain).toMatch(/&\.fx-deck-shell \.doc-sheet:not\(\.doc-sheet-state\) \{\s*background: transparent;\s*box-shadow: none;\s*\}/);
    const scenesSrc = read('src/renderer/fx/scenes.ts');
    const fn = scenesSrc.slice(scenesSrc.indexOf('function makeShell'), scenesSrc.indexOf('export function startDocToDoc'));
    expect(fn, 'no cloned content / text in a shell').not.toMatch(/copyOf|cloneNode|textContent|innerHTML/);
    expect(fn, 'keyframes never animate layout properties').not.toMatch(/\{[^}]*\b(left|top|width|height):[^}]*offset/);
    expect(fn).not.toMatch(/heroFrameDeck/);
  });
  it('the Deck exit is opacity-only (no ancestor transform to drag the old title)', () => {
    expect(css).toMatch(/@keyframes andw-deck-exit \{\s*to \{\s*opacity: 0\.7;\s*\}\s*\}/);
  });
});

describe('scenes: runtime', () => {
  let animated: HTMLElement[];
  beforeEach(() => {
    animated = [];
    (Element.prototype as unknown as { animate: unknown }).animate = function (this: HTMLElement) {
      animated.push(this);
      return fakeAnim();
    };
    Element.prototype.getBoundingClientRect = () => ({ left: 10, top: 60, width: 300, height: 200, right: 310, bottom: 260, x: 10, y: 60, toJSON: () => ({}) }) as DOMRect;
    Element.prototype.getClientRects = (() => [{}]) as unknown as typeof Element.prototype.getClientRects;
    document.body.innerHTML = '<div class="canvas-inner"><article class="doc-sheet"></article></div><button class="tb-search">s</button>';
    root.style.setProperty('--fx-scene-a', '600ms');
    root.style.setProperty('--fx-scene-b', '400ms');
    root.style.setProperty('--fx-scene-open', '400ms');
    root.style.setProperty('--fx-scene-close', '300ms');
    root.style.setProperty('--fx-scene-pick', '500ms');
  });
  afterEach(() => {
    cancelFx();
    document.getElementById('andw-fx')?.remove();
    document.body.innerHTML = '';
    delete root.dataset.motion;
    delete root.dataset.motionIntensity;
    root.className = '';
    delete (Element.prototype as unknown as { animate?: unknown }).animate;
  });
  const rich = () => { root.dataset.motion = 'on'; root.dataset.motionIntensity = 'rich'; };

  it('Standard / Subtle / Off: no entry point creates a node, a class or a claim', () => {
    for (const [m, i] of [['on', 'normal'], ['on', 'subtle'], ['off', 'rich'], ['off', 'normal']] as const) {
      root.dataset.motion = m;
      root.dataset.motionIntensity = i;
      const dlg = document.createElement('dialog') as HTMLDialogElement;
      document.body.append(dlg);
      openPaletteFx(dlg);
      palettePick(document.querySelector('.tb-search'));
      startDocToDoc();
      expect(document.getElementById('andw-fx')?.childElementCount ?? 0, `${m}/${i}`).toBe(0);
      expect(root.className, `${m}/${i}`).toBe('');
      expect(sceneIsClaimed(), `${m}/${i}`).toBe(false);
      dlg.remove();
    }
  });

  it('Rich: choosing a result claims the scene (so B does not add a second hero) and creates a bounded overlay', () => {
    rich();
    palettePick(document.querySelector('.tb-search'));
    expect(sceneIsClaimed()).toBe(true);
    const layer = document.getElementById('andw-fx')!;
    expect(layer.getAttribute('aria-hidden')).toBe('true');
    expect(layer.querySelector('.fx-hero')).not.toBeNull();
    expect(layer.childElementCount).toBeLessThanOrEqual(30);
    // A copy never carries ids or focusable behaviour.
    expect(layer.querySelector('[id]')).toBeNull();
    // Scene C's hero carries no cloned row content at all (cloneContent: false) —
    // the chosen row's (document-title-equivalent) text never moves or fades inside the growing overlay.
    expect(layer.querySelector('.fx-hero')!.childElementCount).toBe(0);
  });

  it('cancelFx (Escape / resize / level change) removes the scene state, the hero and the palette depth class', () => {
    rich();
    root.classList.add('fx-palette-open');
    palettePick(document.querySelector('.tb-search'));
    cancelFx();
    expect(document.getElementById('andw-fx')?.childElementCount ?? 0).toBe(0);
    expect(root.classList.contains('fx-palette-open')).toBe(false);
    expect(sceneIsClaimed()).toBe(false);
  });

  it('Rich palette close without a picked row still closes the dialog (focus return stays native)', () => {
    rich();
    const dlg = document.createElement('dialog') as HTMLDialogElement;
    let closed = false;
    dlg.close = () => { closed = true; };
    Object.defineProperty(dlg, 'open', { value: true });
    document.body.append(dlg);
    closePaletteFx(dlg, () => true);
    // The way back plays first; the fake animation finishing closes it.
    const a = animated.length;
    expect(a).toBeGreaterThan(0);
    expect(closed).toBe(false);
  });

  it('Standard: installScenes ignores a dashboard card click', () => {
    root.dataset.motion = 'on';
    root.dataset.motionIntensity = 'normal';
    document.body.insertAdjacentHTML('beforeend', '<section class="overview"><article class="project-card"><h3>P</h3><button class="card-action">go</button></article></section>');
    const off = installScenes();
    (document.querySelector('.card-action') as HTMLElement).click();
    expect(document.getElementById('andw-fx')?.childElementCount ?? 0).toBe(0);
    off();
  });

  it('Rich: a dashboard card click puts a stand-in on the card at once (the swap is invisible) and sets the scene class', () => {
    rich();
    document.body.insertAdjacentHTML('beforeend', '<section class="overview"><article class="project-card"><h3>P</h3><button class="card-action">go</button></article><article class="project-card"><h3>Q</h3></article></section>');
    const off = installScenes();
    (document.querySelector('.card-action') as HTMLElement).click();
    expect(document.querySelector('#andw-fx .fx-hero h3')?.textContent).toBe('P');
    expect(root.classList.contains('fx-scene-a')).toBe(true);
    off();
  });
});

describe('scenes: Deck preview (Scene B only, default OFF)', () => {
  // sceneLite() (scenes.ts) is `degraded || navigator.hardwareConcurrency <= 2` — degraded is this module's own
  // state (persists across tests in the same file unless reset) and hardwareConcurrency reflects the REAL host
  // under jsdom (12 on a dev machine, 2 on GitHub Actions' standard runners). A Deck test that doesn't pin both
  // passes or fails depending on which machine runs it — this is exactly what made
  // two assertions fail only in CI. Every test below pins hardwareConcurrency explicitly instead of trusting the host.
  // setCores() shadows hardwareConcurrency with an own property on the (shared, global) `navigator` object; the
  // getter itself lives on the prototype and is never touched, so cleanup only has to delete the own-property
  // shadow, not restore anything on the prototype.
  function setCores(n: number): void {
    Object.defineProperty(navigator, 'hardwareConcurrency', { value: n, configurable: true });
  }
  beforeEach(() => {
    (Element.prototype as unknown as { animate: unknown }).animate = function (this: HTMLElement) {
      return fakeAnim();
    };
    Element.prototype.getBoundingClientRect = () => ({ left: 10, top: 60, width: 300, height: 200, right: 310, bottom: 260, x: 10, y: 60, toJSON: () => ({}) }) as DOMRect;
    document.body.innerHTML = '<div class="canvas-inner"><article class="doc-sheet"></article></div><button class="nav-item">row</button>';
    root.style.setProperty('--fx-scene-b', '400ms');
    root.style.setProperty('--fx-scene-b-deck', '600ms');
    root.dataset.motion = 'on';
    root.dataset.motionIntensity = 'rich';
    resetSceneDegrade(); // a slow-frame watch from an earlier test in this file must never leak sceneLite() in here
    setCores(8); // default: a capable device, so FULL Deck is reachable unless a test says otherwise
    // installRichFx's delegated pointerdown listener is not installed in this isolated test, so record the origin
    // directly (same call it would make) on the pressed row.
    recordOrigin(160, 160, document.querySelector('.nav-item'));
  });
  afterEach(() => {
    cancelFx();
    document.getElementById('andw-fx')?.remove();
    document.body.innerHTML = '';
    delete root.dataset.motion;
    delete root.dataset.motionIntensity;
    delete root.dataset.fxDeckPreview;
    root.className = '';
    delete (Element.prototype as unknown as { animate?: unknown }).animate;
    resetSceneDegrade();
    delete (navigator as unknown as { hardwareConcurrency?: number }).hardwareConcurrency; // drop the own-property shadow set by setCores(); the real getter on the prototype shows through again
  });

  it('flag off (default): Scene B still uses the plain hero, never the Deck face', () => {
    delete root.dataset.fxDeckPreview;
    startDocToDoc();
    const layer = document.getElementById('andw-fx')!;
    expect(layer.querySelector('.fx-hero')).not.toBeNull();
    expect(document.getElementById('andw-fx-back')).toBeNull();
    expect(root.classList.contains('fx-scene-b-deck')).toBe(false);
    expect(root.classList.contains('fx-deck-shell')).toBe(false);
  });

  it('flag on, capable device: Scene B plays the two surface shells under the document (not the plain hero) and sets the scene classes', () => {
    setCores(8);
    root.dataset.fxDeckPreview = 'on';
    startDocToDoc();
    const back = document.getElementById('andw-fx-back')!;
    expect(back).not.toBeNull();
    expect(back.getAttribute('aria-hidden')).toBe('true');
    expect(back.hasAttribute('inert')).toBe(true);
    expect(back.querySelectorAll('.fx-shell').length).toBe(2);
    expect(back.querySelector('.fx-shell-old .fx-shell-face')).not.toBeNull();
    expect(back.querySelector('.fx-shell-new .fx-shell-back')).not.toBeNull();
    expect(back.querySelector('.fx-shell-new .fx-deck-rim')).not.toBeNull();
    expect(document.querySelector('#andw-fx .fx-hero'), 'no plain hero on top of the content').toBeNull();
    expect(root.classList.contains('fx-scene-b')).toBe(true);
    expect(root.classList.contains('fx-scene-b-deck')).toBe(true);
    expect(root.classList.contains('fx-deck-shell')).toBe(true);
    // The shells are text-free (no clone of the row, the title or any content) and come before
    // the real content in the DOM (painted under it).
    expect(back.textContent).toBe('');
    expect(back.compareDocumentPosition(document.querySelector('.doc-sheet')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('flag on, low-core device (sceneLite): falls back to the plain hero, not the Deck face', () => {
    setCores(2); // matches a typical 2-vCPU CI runner: sceneLite() must be true here, independent of the real host
    root.dataset.fxDeckPreview = 'on';
    startDocToDoc();
    const layer = document.getElementById('andw-fx')!;
    expect(layer.querySelector('.fx-hero'), 'low-core devices keep the lighter existing treatment').not.toBeNull();
    expect(document.getElementById('andw-fx-back')).toBeNull();
    expect(root.classList.contains('fx-deck-shell')).toBe(false);
    expect(root.classList.contains('fx-scene-b-deck')).toBe(false);
    expect(root.classList.contains('fx-scene-b')).toBe(true); // Scene B itself still plays — only the Deck face is skipped
  });

  it('Standard / Subtle / Off: the Deck flag being on has no effect — no node, no class, no claim', () => {
    for (const [m, i] of [['on', 'normal'], ['on', 'subtle'], ['off', 'rich'], ['off', 'normal']] as const) {
      root.dataset.motion = m;
      root.dataset.motionIntensity = i;
      root.dataset.fxDeckPreview = 'on';
      startDocToDoc();
      expect(document.getElementById('andw-fx')?.childElementCount ?? 0, `${m}/${i}`).toBe(0);
      expect(document.getElementById('andw-fx-back'), `${m}/${i}`).toBeNull();
      expect(root.className, `${m}/${i}`).toBe('');
      expect(sceneIsClaimed(), `${m}/${i}`).toBe(false);
    }
  });

  it('a newer Deck scene replaces the older one: exactly one shell layer, never a pile-up', () => {
    setCores(8);
    root.dataset.fxDeckPreview = 'on';
    startDocToDoc();
    startDocToDoc();
    startDocToDoc();
    expect(document.querySelectorAll('#andw-fx-back').length).toBe(1);
    expect(document.querySelectorAll('.fx-shell').length).toBe(2);
    expect(root.classList.contains('fx-deck-shell')).toBe(true);
  });

  it('cancelFx removes the Deck shells, the lent-surface class and the scene classes at once', () => {
    setCores(8);
    root.dataset.fxDeckPreview = 'on';
    startDocToDoc();
    expect(root.classList.contains('fx-scene-b-deck')).toBe(true);
    cancelFx();
    expect(document.getElementById('andw-fx-back')).toBeNull();
    expect(root.classList.contains('fx-deck-shell')).toBe(false);
    expect(document.getElementById('andw-fx')?.childElementCount ?? 0).toBe(0);
    expect(root.classList.contains('fx-scene-b-deck')).toBe(false);
    expect(root.classList.contains('fx-scene-b')).toBe(false);
  });
});

describe('scenes: Deck preview tokens (static)', () => {
  const tokens = readFileSync(path.resolve(import.meta.dirname, '../..', 'src/renderer/styles/tokens.css'), 'utf8').replace(/\r\n/g, '\n');

  it('--fx-scene-b-deck is zeroed by Motion OFF and defined only in the Rich block', () => {
    const off = tokens.slice(tokens.indexOf(':root[data-motion="off"] {'));
    const richStart = tokens.indexOf(':root[data-motion-intensity="rich"] {');
    const richBlock = tokens.slice(richStart, tokens.indexOf('}', richStart));
    const beforeRich = tokens.slice(0, richStart);
    expect(off).toMatch(/--fx-scene-b-deck: 0ms/);
    expect(richBlock).toContain('--fx-scene-b-deck:');
    expect(beforeRich).not.toContain('--fx-scene-b-deck:');
  });
});

describe('scenes: sidebar origin spine (Scene B only)', () => {
  const rects: Record<string, [number, number, number, number]> = { sidebar: [0, 40, 280, 600], 'nav-item': [8, 200, 264, 44], 'doc-sheet': [320, 60, 600, 500] };
  let calls: { el: HTMLElement; kf: Keyframe[] }[] = [];
  function setup(html: string, flag = false): void {
    calls = [];
    (Element.prototype as unknown as { animate: unknown }).animate = function (this: HTMLElement, kf: Keyframe[]) {
      calls.push({ el: this, kf });
      return fakeAnim();
    };
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const k = Object.keys(rects).find((c) => this.classList.contains(c));
      const [l, t, w, h] = k ? rects[k]! : [0, 0, 1000, 700];
      return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h, x: l, y: t, toJSON: () => ({}) } as DOMRect;
    };
    Element.prototype.getClientRects = (() => [{}]) as unknown as typeof Element.prototype.getClientRects;
    document.body.innerHTML = html;
    root.style.setProperty('--fx-scene-b', '400ms');
    root.style.setProperty('--fx-scene-b-deck', '600ms');
    root.dataset.motion = 'on';
    root.dataset.motionIntensity = 'rich';
    if (flag) root.dataset.fxDeckPreview = 'on'; else delete root.dataset.fxDeckPreview;
    resetSceneDegrade();
    Object.defineProperty(navigator, 'hardwareConcurrency', { value: 8, configurable: true });
  }
  const HTML = '<aside class="sidebar"><button class="nav-item">長い文書名の行</button></aside><div class="canvas"><article class="doc-sheet"></article></div>';
  const press = () => recordOrigin(100, 220, document.querySelector('.nav-item'));
  afterEach(() => {
    cancelFx();
    document.getElementById('andw-fx')?.remove();
    document.body.innerHTML = '';
    delete root.dataset.motion;
    delete root.dataset.motionIntensity;
    delete root.dataset.fxDeckPreview;
    root.className = '';
    delete (Element.prototype as unknown as { animate?: unknown }).animate;
    resetSceneDegrade();
    delete (navigator as unknown as { hardwareConcurrency?: number }).hardwareConcurrency;
  });

  for (const flag of [false]) { // Deck ON has no separate spine any more: the shell itself is the object (next tests)
    it(`Deck ${flag ? 'ON' : 'OFF'}: a text-free spine leaves the row's right edge and stops at the sheet (transform/opacity only)`, () => {
      setup(HTML, flag);
      press();
      startDocToDoc();
      const spine = document.querySelector<HTMLElement>('#andw-fx .fx-spine');
      expect(spine, 'spine exists').not.toBeNull();
      expect(spine!.textContent).toBe('');
      expect(spine!.getAttribute('class')).toBe('fx-spine');
      expect(parseFloat(spine!.style.top)).toBe(200);
      expect(parseFloat(spine!.style.height)).toBe(44);
      expect(parseFloat(spine!.style.left), 'starts at the right edge of the row (272) minus the 2px overlap').toBe(270);
      const kf = calls.find((c) => c.el === spine)!.kf as unknown as { transform: string }[];
      expect(JSON.stringify(kf)).not.toMatch(/"(left|top|width|height)"/);
      // travel = sheet left (320) - 8 - row right (272) = 40px
      expect(kf[2]!.transform).toContain('translate3d(40px');
      expect(document.querySelector('#andw-fx .fx-hero') !== null).toBe(!flag);
      expect(document.getElementById('andw-fx-back') !== null).toBe(flag);
    });
  }

  it('Deck ON + sidebar row: the new surface shell IS the object drawn out of the row (no separate spine), starting on the row edge', () => {
    setup(HTML, true);
    press();
    startDocToDoc();
    expect(document.querySelector('#andw-fx .fx-spine'), 'no separate spine node').toBeNull();
    expect(document.querySelector('#andw-fx .fx-spine-strip')).toBeNull();
    const back = document.getElementById('andw-fx-back')!;
    const shell = back.querySelector<HTMLElement>('.fx-shell-new')!;
    expect(back.textContent).toBe('');
    expect(shell.querySelector('.fx-shell-tint')).not.toBeNull();
    expect(shell.style.transformOrigin, 'anchored on its left edge').toBe('0px 50%');
    expect(parseFloat(back.style.left), 'the layer reaches back over the gap to the row edge').toBeLessThan(280);
    const kf = calls.find((c) => c.el === shell)!.kf as unknown as { transform: string; offset: number }[];
    expect(kf.length).toBe(5);
    expect(kf[1]!.transform, 'stands up at the row right edge (272-2 minus the sheet left 320 = -50px)').toContain('translate3d(-50px');
    expect(kf[4]!.transform).toContain('scale(1, 1)');
    expect(JSON.stringify(kf)).not.toMatch(/"(left|top|width|height)"/);
  });
  it('Deck ON + sidebar row: a user operation (wheel / key / blur) ends the shells at once', () => {
    for (const ev of ['wheel', 'keydown', 'blur']) {
      setup(HTML, true);
      press();
      startDocToDoc();
      expect(document.getElementById('andw-fx-back'), ev).not.toBeNull();
      window.dispatchEvent(new Event(ev));
      expect(document.getElementById('andw-fx-back'), ev).toBeNull();
      expect(root.classList.contains('fx-deck-shell'), ev).toBe(false);
    }
  });
  it('Deck ON but the press is not a sidebar row: the previous canvas-edge unfold is unchanged', () => {
    setup('<button class="nav-item">x</button><div class="canvas"><article class="doc-sheet"></article></div>', true);
    press();
    startDocToDoc();
    const shell = document.querySelector<HTMLElement>('#andw-fx-back .fx-shell-new')!;
    expect(shell.style.transformOrigin).toBe('');
    expect(calls.find((c) => c.el === shell)!.kf.length).toBe(4);
  });

  it('cancelFx / a newer scene leaves no spine, exactly one at a time', () => {
    setup(HTML);
    press();
    startDocToDoc();
    startDocToDoc();
    expect(document.querySelectorAll('#andw-fx .fx-spine').length).toBe(1);
    cancelFx();
    expect(document.querySelectorAll('#andw-fx .fx-spine').length).toBe(0);
  });

  it('wheel / key / blur during the flight removes the spine at once', () => {
    for (const ev of ['wheel', 'keydown', 'blur']) {
      setup(HTML);
      press();
      startDocToDoc();
      expect(document.querySelector('#andw-fx .fx-spine'), ev).not.toBeNull();
      window.dispatchEvent(new Event(ev));
      expect(document.querySelector('#andw-fx .fx-spine'), ev).toBeNull();
      cancelFx();
    }
  });

  it('safe fallbacks: no spine for a non-sidebar press, a hidden / tiny row, no gap, sceneLite, or Standard', () => {
    setup('<button class="nav-item">x</button><div class="canvas"><article class="doc-sheet"></article></div>');
    press();
    startDocToDoc();
    expect(document.querySelector('#andw-fx .fx-spine'), 'not a sidebar row').toBeNull();
    setup(HTML);
    Element.prototype.getClientRects = (() => []) as unknown as typeof Element.prototype.getClientRects;
    recordOrigin(0, 0, null);
    startDocToDoc();
    expect(document.querySelector('#andw-fx .fx-spine'), 'no origin element').toBeNull();
    setup(HTML);
    rects['nav-item'] = [8, 200, 10, 4];
    press();
    startDocToDoc();
    expect(document.querySelector('#andw-fx .fx-spine'), 'tiny row').toBeNull();
    rects['nav-item'] = [8, 200, 264, 44];
    setup(HTML);
    rects['doc-sheet'] = [284, 60, 600, 500]; // sheet flush to the sidebar: nothing to cross
    press();
    startDocToDoc();
    expect(document.querySelector('#andw-fx .fx-spine'), 'no gap').toBeNull();
    rects['doc-sheet'] = [320, 60, 600, 500];
    setup(HTML);
    Object.defineProperty(navigator, 'hardwareConcurrency', { value: 2, configurable: true });
    press();
    startDocToDoc();
    expect(document.querySelector('#andw-fx .fx-spine'), 'sceneLite').toBeNull();
    expect(document.querySelector('#andw-fx .fx-hero'), 'the existing transition still plays').not.toBeNull();
    setup(HTML);
    root.dataset.motionIntensity = 'normal';
    press();
    startDocToDoc();
    expect(document.querySelector('#andw-fx .fx-spine'), 'Standard').toBeNull();
  });
});
