/**
 * Real Electron checks for the three Rich-only scenes:
 *   A dashboard -> document, B document A -> document B, C search -> result -> document.
 * Standard / Subtle / Off must create none of it. Cause & effect (the hero starts exactly on the pressed element and ends on the
 * document area), cancellation, rapid input, keyboard / IME / focus, header-tag integrity and a throttled-CPU run are checked.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SHOWCASE = path.join(ROOT, 'tests/fixtures/showcase');
const A = '悪意ある入力';
const B = '長文要件定義書';
test.describe.configure({ mode: 'serial' });

let userData: string;
let app: ElectronApplication;
let page: Page;
type Level = '控えめ' | '標準' | '豊か' | 'オフ';
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function shown(title: string): Promise<void> {
  await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveAttribute('aria-label', new RegExp(esc(title)));
}
async function setMotion(level: Level): Promise<void> {
  await page.keyboard.press('Control+,');
  const d = page.getByRole('dialog');
  if (level === 'オフ') await d.locator('label.choice', { hasText: 'オフ' }).first().click();
  else {
    await d.locator('label.choice', { hasText: 'オン' }).first().click();
    await d.locator('label.choice-stack', { hasText: level }).click();
  }
  await page.getByRole('button', { name: '完了' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.mouse.move(700, 520);
  await page.waitForTimeout(500);
}
const calm = () => page.waitForFunction(() => (document.getElementById('andw-fx')?.childElementCount ?? 0) === 0 && !document.getElementById('andw-fx-back') && !/fx-scene|fx-palette|fx-deck/.test(document.documentElement.className), null, { timeout: 4000 });

test.beforeAll(async () => {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-e2e-scenes-'));
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1360, height: 860 });
  await app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [target] })) as typeof dialog.showOpenDialog;
  }, SHOWCASE);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
  await page.locator('.nav-item', { hasText: A }).first().click();
  await shown(A);
});
test.afterAll(async () => {
  await app?.close();
  await fs.rm(userData, { recursive: true, force: true });
});

/**
 * Records the overlay's hero frames (its geometry over time) while `action` runs, AND —
 * the real document title's (h1/h2) on-screen rect, so every Scene B/C test can assert the fixed-title-
 * position requirement (max drift <= 1px from the first frame it is visible in) for free, with no separate pass.
 */
async function recordHero(action: () => Promise<void>, ms = 1200): Promise<{ first: { l: number; t: number; w: number; h: number } | null; last: { l: number; t: number; w: number; h: number } | null; heroSeen: number; zoomSeen: boolean; maxNodes: number; titleMaxDriftPx: number; titleSamples: number; flyingTextSeen: boolean }> {
  await page.evaluate(() => {
    const w = window as unknown as { __h: { l: number; t: number; w: number; h: number }[]; __zoom: boolean; __max: number; __run: boolean; __tt: { label: string; l: number; t: number }[]; __fly: boolean };
    w.__h = [];
    w.__zoom = false;
    w.__max = 0;
    w.__run = true;
    w.__tt = [];
    w.__fly = false;
    const tick = () => {
      const layer = document.getElementById('andw-fx');
      if (layer) {
        w.__max = Math.max(w.__max, layer.childElementCount);
        const hero = layer.querySelector('.fx-hero, .fx-deck-face');
        if (hero) {
          const r = hero.getBoundingClientRect();
          w.__h.push({ l: r.left, t: r.top, w: r.width, h: r.height });
        }
        // A "flying title" would be a text-bearing clone (anything with its own textContent) inside the moving overlay.
        if ([...layer.querySelectorAll('.fx-hero *, .fx-deck-face *')].some((n) => (n.textContent ?? '').trim().length > 0)) w.__fly = true;
        const inner = hero?.firstElementChild;
        if (inner) {
          const t = getComputedStyle(inner).transform;
          if (t !== 'none' && new DOMMatrix(t).a > 1.25) w.__zoom = true;
        }
      }
      // Keyed by the article's own aria-label: a real document switch means a DIFFERENT title at a possibly
      // different layout position — that is not "drift", it is simply two different titles. Drift only means
      // something within the SAME (settled) document's title moving after it is first visible.
      const art = document.querySelector('article.doc-sheet:not(.is-leaving)');
      const h = art?.querySelector<HTMLElement>('[data-andw-document] h1') ?? art?.querySelector<HTMLElement>('[data-andw-document] h2');
      if (art && h) { const r = h.getBoundingClientRect(); if (r.width > 0) w.__tt.push({ label: art.getAttribute('aria-label') ?? '', l: r.left, t: r.top }); }
      if (w.__run) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await action();
  await page.waitForTimeout(ms);
  return page.evaluate(() => {
    const w = window as unknown as { __h: { l: number; t: number; w: number; h: number }[]; __zoom: boolean; __max: number; __run: boolean; __tt: { label: string; l: number; t: number }[]; __fly: boolean };
    w.__run = false;
    const lastLabel = w.__tt[w.__tt.length - 1]?.label;
    const settled = w.__tt.filter((p) => p.label === lastLabel);
    const t0 = settled[0];
    const titleMaxDriftPx = t0 ? Math.max(0, ...settled.map((p) => Math.max(Math.abs(p.l - t0.l), Math.abs(p.t - t0.t)))) : -1;
    return { first: w.__h[0] ?? null, last: w.__h[w.__h.length - 1] ?? null, heroSeen: w.__h.length, zoomSeen: w.__zoom, maxNodes: w.__max, titleMaxDriftPx, titleSamples: settled.length, flyingTextSeen: w.__fly };
  });
}

test('Scene A (Rich): the pressed card is the origin of the document panel (shared frame), siblings stow away, side panels settle in later', async () => {
  await setMotion('豊か');
  await page.locator('.root-card').click();
  await expect(page.locator('.overview .project-card').first()).toBeVisible();
  await calm();
  const card = page.locator('.overview .project-card').first();
  const cardBox = (await card.boundingBox())!;
  // The card's rect AT THE MOMENT OF THE PRESS. Playwright's click first scrolls a card that is not fully in view into view (here ~109px), so the
  // rect measured before the click is stale; the product (correctly) starts the hero on the card as it is when pressed.
  await page.evaluate(() => {
    const w = window as unknown as { __cardAtPress?: { x: number; y: number }; __cardPressOff?: () => void };
    w.__cardPressOff?.(); // a listener of an earlier run never lingers
    w.__cardAtPress = undefined; // the recorded value is reset every time
    const onDown = (e: Event) => {
      const pressedCard = (e.target as Element | null)?.closest?.('.overview .project-card'); // only a press INSIDE a project card is recorded
      if (!pressedCard) return;
      const r = pressedCard.getBoundingClientRect();
      w.__cardAtPress = { x: r.left, y: r.top };
      document.removeEventListener('pointerdown', onDown, true);
    };
    document.addEventListener('pointerdown', onDown, true);
    w.__cardPressOff = () => document.removeEventListener('pointerdown', onDown, true);
  });
  const r = await recordHero(async () => {
    await card.locator('.card-action').first().click();
  }, 1500);
  const pressed = (await page.evaluate(() => (window as unknown as { __cardAtPress?: { x: number; y: number } }).__cardAtPress))!;
  expect(pressed, 'the press on the card was observed').toBeTruthy();
  await page.evaluate(() => (window as unknown as { __cardPressOff?: () => void }).__cardPressOff?.());
  expect(r.heroSeen, 'a hero frame exists while the scene plays').toBeGreaterThan(5);
  // Spatial continuity: the first hero frame sits on the card (within a few px), the last is on the document area.
  expect(Math.abs(r.first!.l - pressed.x)).toBeLessThan(12);
  expect(Math.abs(r.first!.t - pressed.y)).toBeLessThan(12); // same tolerance as before; only the reference moved to the pressed card's real position
  expect(r.last!.w, 'the hero grew into a much larger panel').toBeGreaterThan(cardBox.width * 1.5);
  expect(r.zoomSeen, 'the card itself (its content) zooms into the panel instead of a separate light frame').toBe(true);
  // Scene A's hero legitimately clones the card's own content (its own label, a project/card name — not a document
  // title), so `flyingTextSeen` is expected here (unlike Scene B/C, which never clone any content at all; see below).
  expect(r.maxNodes).toBeLessThanOrEqual(30);
  await expect(page.locator('article.doc-sheet:not(.is-leaving) .doc-meta-project')).toBeVisible();
  await calm();
  // The real project name in the header is visible again after the flight (not left hidden).
  expect(await page.locator('.doc-meta-project').first().evaluate((n) => getComputedStyle(n).color)).not.toBe('rgba(0, 0, 0, 0)');
});

test('Scene A: Standard / Subtle / Off create no hero, no copies and no scene class', async () => {
  for (const level of ['標準', '控えめ', 'オフ'] as const) {
    await setMotion(level);
    await page.locator('.root-card').click();
    await expect(page.locator('.overview .project-card').first()).toBeVisible();
    const r = await recordHero(async () => {
      await page.locator('.overview .project-card').first().locator('.card-action').first().click();
    }, 900);
    expect(r.heroSeen, `${level}: no hero`).toBe(0);
    expect(await page.evaluate(() => /fx-scene|fx-palette/.test(document.documentElement.className) || document.querySelector('.fx-clone, .fx-hero, .fx-deck-face') !== null), `${level}: nothing left`).toBe(false);
  }
});

test('Scene B (Rich): the pressed row is the origin of the new document frame, the title never flies or moves, header and body never mix', async () => {
  await setMotion('豊か');
  await page.locator('.nav-item', { hasText: A }).first().click();
  await shown(A);
  await calm();
  const row = page.locator('.nav-item', { hasText: B }).first();
  const rowBox = (await row.boundingBox())!;
  const seen: string[] = [];
  const watch = setInterval(() => {
    void page.evaluate(() => {
      const art = document.querySelector('article.doc-sheet');
      return art ? `${art.getAttribute('aria-label')}|${art.querySelector('.doc-meta-path')?.textContent ?? ''}|${art.querySelector('[data-andw-document] h1')?.textContent ?? ''}` : '';
    }).then((v) => seen.push(v)).catch(() => undefined);
  }, 30);
  const r = await recordHero(async () => {
    await row.click();
    await shown(B);
  }, 1000);
  clearInterval(watch);
  expect(r.heroSeen).toBeGreaterThan(4);
  // The first sampled frame is a few ms after the press, so the frame has already started to move: allow a small drift.
  expect(Math.abs(r.first!.l - rowBox.x)).toBeLessThan(40);
  expect(Math.abs(r.first!.t - rowBox.y)).toBeLessThan(40);
  expect(r.last!.w).toBeGreaterThan(rowBox.width * 1.5);
  // Fixed title position: no flying/cloned title, and the real
  // title's on-screen rect never moves by more than 1px once the new document has settled.
  expect(r.flyingTextSeen, 'no text-bearing clone inside the growing overlay (the row is never duplicated into it)').toBe(false);
  expect(r.titleSamples, 'the title was actually sampled while settled').toBeGreaterThan(2);
  expect(r.titleMaxDriftPx, 'the settled title never moves by more than 1px').toBeLessThanOrEqual(1);
  // Integrity: whenever a sheet is on screen its aria-label, path and heading belong to the same document.
  for (const s of seen) {
    if (!s) continue;
    const [label, p, h1] = s.split('|');
    if (label!.includes(B)) {
      expect(p, 'path of the new document').not.toContain('hostile');
      if (h1) expect(h1).not.toContain('悪意');
    }
    if (label!.includes('悪意')) expect(h1 ?? '').not.toContain('長文');
  }
  await calm();
  // Not dark, not blank: the nav indicator followed the selection.
  await expect(page.locator('.nav-item[aria-current="page"]', { hasText: B })).toHaveCount(1);
});

test('Scene B (Rich): rapid clicking replaces the scene (no pile-up), ends on the last target and leaves nothing behind', async () => {
  await setMotion('豊か');
  const r = await recordHero(async () => {
    for (let i = 0; i < 10; i++) {
      await page.locator('.nav-item', { hasText: i % 2 ? B : A }).first().click({ delay: 0 });
      await page.waitForTimeout(70);
    }
  }, 1500);
  expect(r.maxNodes, 'bounded overlay').toBeLessThanOrEqual(30);
  await shown(B); // the 10th (last) click targets B
  await calm();
  // The real title is never hidden/transparent as a side effect of anything (no flying-title mechanism exists to leave it stuck).
  expect(await page.locator('article.doc-sheet:not(.is-leaving) [data-andw-document] h1, article.doc-sheet:not(.is-leaving) [data-andw-document] h2').first().evaluate((n) => getComputedStyle(n).color)).not.toBe('rgba(0, 0, 0, 0)');
});

test('Scene B: Escape cancels a running scene at once', async () => {
  await setMotion('豊か');
  await page.locator('.nav-item', { hasText: B }).first().click();
  await page.waitForTimeout(120);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(80);
  expect(await page.evaluate(() => document.getElementById('andw-fx')?.childElementCount ?? 0)).toBe(0);
  expect(await page.evaluate(() => /fx-scene/.test(document.documentElement.className))).toBe(false);
  await shown(B);
});

/**
 * Scene B only, default OFF (src/shared/settings.ts `motion.deckPreview`).
 * There is no Settings-UI control for this trial flag yet: tests set the DOM attribute that useAppearance.ts would set
 * from the persisted setting (`document.documentElement.dataset.fxDeckPreview`), the exact same contract fx/scenes.ts
 * reads (unit-tested at the settings/useAppearance mapping level in tests/unit/rich-motion.test.ts and rich-scenes.test.ts).
 * Placed before the CPU-throttled "Low performance" test below: once slow scenes are observed the session is marked
 * degraded (sceneLite()) and only recovers after a cooldown and clean scenes (src/renderer/fx/frame-guard.ts), and the
 * Deck treatment intentionally steps aside under sceneLite() — running after that test in the same long-lived Electron
 * page could make the Deck assertions here see the fallback.
 */
async function setDeckPreview(on: boolean): Promise<void> {
  await page.evaluate((v) => { document.documentElement.dataset.fxDeckPreview = v ? 'on' : 'off'; }, on);
}
/**
 * Like recordHero, but for the Deck face/rim. Fixed-title-position additions:
 * `faceMaxOpacity` (must stay well under 1 — the face is a thin edge, never a filled panel that hides real content),
 * `flyingTextSeen` (must stay false — no cloned row/document-title text inside the face) and the same title-rect
 * drift tracking as recordHero (keyed by the settled article's own aria-label).
 */
async function recordDeck(action: () => Promise<void>, ms = 1200): Promise<{ first: { l: number; t: number; w: number; h: number } | null; last: { l: number; t: number; w: number; h: number } | null; faceSeen: number; rimPulseSeen: boolean; heroSeen: number; maxNodes: number; faceMaxOpacity: number; flyingTextSeen: boolean; titleMaxDriftPx: number; titleSamples: number; oldShellShrink: number; sheetOpaqueDuringShells: boolean }> {
  await page.evaluate(() => {
    const w = window as unknown as { __f: { l: number; t: number; w: number; h: number }[]; __rim: boolean; __hero: number; __max: number; __run: boolean; __op: number; __fly: boolean; __tt: { label: string; l: number; t: number }[]; __oldMinW?: number; __oldMaxW?: number; __opaqueSheet?: boolean };
    w.__oldMinW = undefined;
    w.__oldMaxW = undefined;
    w.__opaqueSheet = false;
    w.__f = [];
    w.__rim = false;
    w.__hero = 0;
    w.__max = 0;
    w.__run = true;
    w.__op = 0;
    w.__fly = false;
    w.__tt = [];
    const tick = () => {
      const layer = document.getElementById('andw-fx');
      if (layer) {
        w.__max = Math.max(w.__max, layer.childElementCount);
        if (layer.querySelector('.fx-hero')) w.__hero++;
      }
      // The surface shells live in their own layer UNDER the document.
      const back = document.getElementById('andw-fx-back');
      const face = back?.querySelector('.fx-shell-new');
      if (back && face) {
        const r = face.getBoundingClientRect();
        w.__f.push({ l: r.left, t: r.top, w: r.width, h: r.height });
        if ((back.textContent ?? '').trim().length > 0) w.__fly = true;
        const rim = face.querySelector('.fx-deck-rim');
        if (rim && +getComputedStyle(rim).opacity > 0.3) w.__rim = true;
        const old = back.querySelector('.fx-shell-old');
        if (old) {
          const o = old.getBoundingClientRect();
          w.__oldMinW = Math.min(w.__oldMinW ?? Infinity, o.width);
          w.__oldMaxW = Math.max(w.__oldMaxW ?? 0, o.width);
        }
        // Is the real document ABOVE the shells? (hit-test at the title: must be the title, never something of the layer.)
        const sheetEl = document.querySelector('article.doc-sheet');
        if (sheetEl) {
          const z = getComputedStyle(back).zIndex;
          if (z !== '0') w.__op = 1; // misuse of the old "opacity" slot is avoided: __op now flags "layer not under content"
          if (!(back.compareDocumentPosition(sheetEl) & Node.DOCUMENT_POSITION_FOLLOWING)) w.__op = 1;
          if (getComputedStyle(sheetEl).backgroundColor !== 'rgba(0, 0, 0, 0)') w.__opaqueSheet = true;
        }
      }
      const art = document.querySelector('article.doc-sheet:not(.is-leaving)');
      const h = art?.querySelector<HTMLElement>('[data-andw-document] h1') ?? art?.querySelector<HTMLElement>('[data-andw-document] h2');
      if (art && h) { const r = h.getBoundingClientRect(); if (r.width > 0) w.__tt.push({ label: art.getAttribute('aria-label') ?? '', l: r.left, t: r.top }); }
      if (w.__run) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await action();
  await page.waitForTimeout(ms);
  return page.evaluate(() => {
    const w = window as unknown as { __f: { l: number; t: number; w: number; h: number }[]; __rim: boolean; __hero: number; __max: number; __run: boolean; __op: number; __fly: boolean; __tt: { label: string; l: number; t: number }[]; __oldMinW?: number; __oldMaxW?: number; __opaqueSheet?: boolean };
    w.__run = false;
    const lastLabel = w.__tt[w.__tt.length - 1]?.label;
    const settled = w.__tt.filter((p) => p.label === lastLabel);
    const t0 = settled[0];
    const titleMaxDriftPx = t0 ? Math.max(0, ...settled.map((p) => Math.max(Math.abs(p.l - t0.l), Math.abs(p.t - t0.t)))) : -1;
    return { first: w.__f[0] ?? null, last: w.__f[w.__f.length - 1] ?? null, faceSeen: w.__f.length, rimPulseSeen: w.__rim, heroSeen: w.__hero, maxNodes: w.__max, faceMaxOpacity: w.__op, flyingTextSeen: w.__fly, titleMaxDriftPx, titleSamples: settled.length, oldShellShrink: w.__oldMaxW ? (w.__oldMinW ?? 0) / w.__oldMaxW : 1, sheetOpaqueDuringShells: !!w.__opaqueSheet };
  });
}

test.describe('Deck preview (Scene B only, flagged, default OFF)', () => {
  test.afterEach(async () => {
    await setDeckPreview(false);
  });

  test('Deck on: a direct click uses the Deck face (not the plain hero), pulses the rim once on landing, and lands on the document area', async () => {
    await setMotion('豊か');
    await page.locator('.nav-item', { hasText: A }).first().click();
    await shown(A);
    await calm();
    await setDeckPreview(true);
    const row = page.locator('.nav-item', { hasText: B }).first();
    const rowBox = (await row.boundingBox())!;
    const r = await recordDeck(async () => {
      await row.click();
      await shown(B);
    }, 1200);
    expect(r.faceSeen, 'the Deck face exists while the scene plays').toBeGreaterThan(4);
    expect(r.heroSeen, 'the plain hero must not also appear').toBe(0);
    // The new surface starts small at the pressed row's height (near edge of the canvas) and
    // lands on the sheet's rect; the old surface visibly recedes (its projected width shrinks) behind it.
    const sheetBox = (await page.locator('article.doc-sheet:not(.is-leaving)').boundingBox())!;
    expect(r.first!.w, 'the new surface starts as a small plate').toBeLessThan(sheetBox.width * 0.6);
    expect(Math.abs(r.first!.t + r.first!.h / 2 - (rowBox.y + rowBox.height / 2)), 'at the height of the pressed row').toBeLessThan(90);
    expect(Math.abs(r.last!.w - sheetBox.width), 'and lands on the real sheet (width)').toBeLessThan(sheetBox.width * 0.06);
    expect(Math.abs(r.last!.l - sheetBox.x), 'and lands on the real sheet (left)').toBeLessThan(sheetBox.width * 0.04);
    expect(r.oldShellShrink, 'the old surface recedes into depth (perspective makes it smaller)').toBeLessThan(0.9);
    expect(r.rimPulseSeen, 'a single rim-light pulse plays as the face lands').toBe(true);
    expect(r.maxNodes).toBeLessThanOrEqual(30);
    // Still fixed: no text in any shell, the shells are UNDER the real document, the title never moves.
    expect(r.flyingTextSeen, 'no text inside the surface shells').toBe(false);
    expect(r.faceMaxOpacity, 'the shell layer is below the document in paint order (z-index 0, earlier in the DOM)').toBe(0);
    expect(r.sheetOpaqueDuringShells, 'the real sheet lends its surface while the shells play (no double plate)').toBe(false);
    expect(r.titleSamples).toBeGreaterThan(2);
    expect(r.titleMaxDriftPx, 'the settled title never moves by more than 1px').toBeLessThanOrEqual(1);
    await calm();
    expect(await page.evaluate(() => document.querySelector('#andw-fx-back, .fx-shell, .fx-deck-rim, .fx-hero') !== null || document.documentElement.classList.contains('fx-deck-shell')), 'nothing left behind once settled').toBe(false);
    // Reading state: the real sheet has its own surface back and nothing animates.
    expect(await page.locator('article.doc-sheet:not(.is-leaving)').evaluate((n) => getComputedStyle(n).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
    await expect(page.locator('.nav-item[aria-current="page"]', { hasText: B })).toHaveCount(1);
  });

  test('Deck on: keyboard activation (Tab + Enter on a focused row) also uses the Deck face', async () => {
    await setMotion('豊か');
    await page.locator('.nav-item', { hasText: A }).first().click();
    await shown(A);
    await calm();
    await setDeckPreview(true);
    const row = page.locator('.nav-item', { hasText: B }).first();
    await row.focus();
    const r = await recordDeck(async () => {
      await page.keyboard.press('Enter');
      await shown(B);
    }, 1200);
    expect(r.faceSeen, 'keyboard activation also plays the Deck face').toBeGreaterThan(4);
    expect(r.heroSeen).toBe(0);
    await calm();
  });

  test('Deck on: header and body never mix between the old and the new document while the face is landing', async () => {
    await setMotion('豊か');
    await page.locator('.nav-item', { hasText: A }).first().click();
    await shown(A);
    await calm();
    await setDeckPreview(true);
    const seen: string[] = [];
    const watch = setInterval(() => {
      void page.evaluate(() => {
        const art = document.querySelector('article.doc-sheet');
        return art ? `${art.getAttribute('aria-label')}|${art.querySelector('.doc-meta-path')?.textContent ?? ''}|${art.querySelector('[data-andw-document] h1')?.textContent ?? ''}` : '';
      }).then((v) => seen.push(v)).catch(() => undefined);
    }, 30);
    await page.locator('.nav-item', { hasText: B }).first().click();
    await shown(B);
    await page.waitForTimeout(900);
    clearInterval(watch);
    for (const s of seen) {
      if (!s) continue;
      const [label, p, h1] = s.split('|');
      if (label!.includes(B)) {
        expect(p, 'path of the new document').not.toContain('hostile');
        if (h1) expect(h1).not.toContain('悪意');
      }
      if (label!.includes('悪意')) expect(h1 ?? '').not.toContain('長文');
    }
    await calm();
    // TOC still rebuilds for the new document (Deck does not disturb the existing A/B outline-sync CSS).
    await expect(page.locator('.outline .toc-item').first()).toBeVisible();
  });

  test('Deck on: rapid clicking never piles up and ends on the last target with nothing left behind', async () => {
    await setMotion('豊か');
    await setDeckPreview(true);
    const r = await recordDeck(async () => {
      for (let i = 0; i < 10; i++) {
        await page.locator('.nav-item', { hasText: i % 2 ? B : A }).first().click({ delay: 0 });
        await page.waitForTimeout(70);
      }
    }, 1500);
    expect(r.maxNodes, 'bounded overlay').toBeLessThanOrEqual(30);
    await shown(B);
    await calm();
    expect(await page.evaluate(() => document.querySelector('#andw-fx-back, .fx-shell') !== null || document.documentElement.classList.contains('fx-deck-shell'))).toBe(false);
  });

  test('Deck on: Escape cancels a running scene at once, removing the face and the scene classes', async () => {
    await setMotion('豊か');
    await setDeckPreview(true);
    await page.locator('.nav-item', { hasText: B }).first().click();
    await page.waitForTimeout(150);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(80);
    expect(await page.evaluate(() => document.getElementById('andw-fx')?.childElementCount ?? 0)).toBe(0);
    expect(await page.evaluate(() => /fx-scene|fx-deck/.test(document.documentElement.className) || document.getElementById('andw-fx-back') !== null)).toBe(false);
    await shown(B);
    expect(await page.locator('article.doc-sheet:not(.is-leaving)').evaluate((n) => getComputedStyle(n).backgroundColor), 'the sheet has its own surface back').not.toBe('rgba(0, 0, 0, 0)');
  });

  test('Deck on: Standard / Subtle / Off ignore the flag entirely (no face, no hero, no class, no claim)', async () => {
    for (const level of ['標準', '控えめ', 'オフ'] as const) {
      await setMotion(level);
      await setDeckPreview(true);
      const r = await recordDeck(async () => {
        await page.locator('.nav-item', { hasText: A }).first().click();
        await shown(A);
      }, 800);
      expect(r.faceSeen, `${level}: no Deck face`).toBe(0);
      expect(r.heroSeen, `${level}: no plain hero either`).toBe(0);
      expect(await page.evaluate(() => /fx-scene|fx-deck/.test(document.documentElement.className) || document.getElementById('andw-fx-back') !== null), `${level}: no scene class, no shell layer`).toBe(false);
    }
  });

  test('Deck on: a table/code document and a Mermaid/no-H1 document switch cleanly (no stale diagram, no empty panel)', async () => {
    await setMotion('豊か');
    await setDeckPreview(true);
    await page.locator('.nav-item', { hasText: A }).first().click();
    await shown(A);
    await calm();
    // specification.md: has tables and code blocks.
    await page.locator('.nav-item', { hasText: '文書ビューア 表示仕様' }).first().click();
    await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveAttribute('aria-label', /表示仕様/, { timeout: 4000 });
    await calm();
    await expect(page.locator('[data-andw-document] table').first()).toBeVisible();
    await expect(page.locator('[data-andw-document] pre code').first()).toBeVisible();
    // pathological.md: starts with an H2 (no H1) and a Mermaid diagram — must not leave an empty stage.
    await page.locator('.nav-item', { hasText: 'pathological' }).first().click();
    await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveAttribute('aria-label', /病的入力|pathological/i, { timeout: 4000 });
    await calm();
    await expect(page.locator('[data-andw-document]')).toBeVisible();
    const box = await page.locator('article.doc-sheet:not(.is-leaving)').boundingBox();
    expect(box && box.width > 200 && box.height > 100, 'the stage is never left empty/collapsed').toBe(true);
  });

  test('Deck on: narrow viewport (sidebar + stage) keeps the selected row label visible and the face inside the stage', async () => {
    await page.setViewportSize({ width: 860, height: 700 });
    await setMotion('豊か');
    await setDeckPreview(true);
    await page.locator('.nav-item', { hasText: A }).first().click();
    await shown(A);
    await calm();
    const row = page.locator('.nav-item', { hasText: B }).first();
    await row.click();
    await page.waitForTimeout(150); // mid-flight
    await expect(row).toBeVisible();
    expect(await row.evaluate((el) => getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).opacity !== '0')).toBe(true);
    await shown(B);
    await calm();
    await page.setViewportSize({ width: 1360, height: 860 });
  });
});

test('Scene C (Rich): search unfolds from the search control, the app steps back, input keeps focus; Esc folds back and returns focus', async () => {
  await setMotion('豊か');
  await page.locator('.nav-item', { hasText: A }).first().click();
  await shown(A);
  await calm();
  const btn = page.locator('.tb-search').first();
  const bb = (await btn.boundingBox())!;
  await page.evaluate(() => {
    const w = window as unknown as { __clip: string[] };
    w.__clip = [];
    const orig = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, kf: Keyframe[] | PropertyIndexedKeyframes | null, o?: number | KeyframeAnimationOptions) {
      if (this.matches('dialog.palette') && Array.isArray(kf) && typeof kf[0]?.clipPath === 'string') w.__clip.push(String(kf[0].clipPath) + '|' + JSON.stringify(this.getBoundingClientRect()));
      return orig.call(this, kf as Keyframe[], o);
    };
  });
  const r = await recordHero(async () => {
    await btn.click();
    await expect(page.locator('dialog.palette')).toBeVisible();
  }, 900);
  expect(r.heroSeen, 'no extra glow frame: the palette itself unfolds from the control').toBe(0);
  // The palette's own clip-path starts on the search control's rectangle (spatial continuity of the real element).
  const clip = await page.evaluate(() => (window as unknown as { __clip: string[] }).__clip[0] ?? '');
  const m = /inset\(([\d.]+)px ([\d.]+)px ([\d.]+)px ([\d.]+)px/.exec(clip);
  expect(m, 'open animation starts as an inset on the control').not.toBeNull();
  const box = JSON.parse(clip.split('|')[1]!) as { left: number; top: number };
  const leftInset = Number(m![4]);
  expect(Math.abs(box.left + leftInset - bb.x), 'the visible start window sits on the search control (left edge)').toBeLessThan(6);
  expect(await page.evaluate(() => document.documentElement.classList.contains('fx-palette-open')), 'the app steps back (depth)').toBe(true);
  expect(await page.evaluate(() => document.activeElement?.tagName), 'the input has focus').toBe('INPUT');
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog.palette')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.classList.contains('fx-palette-open')), 'depth is released').toBe(false);
  await calm();
});

test('Scene C (Rich): the chosen result row becomes the document panel; the palette folds into the row; keyboard (Ctrl+K, arrows, Enter) works', async () => {
  await setMotion('豊か');
  await page.locator('.nav-item', { hasText: A }).first().click();
  await shown(A);
  await calm();
  await page.keyboard.press('Control+k');
  await expect(page.locator('dialog.palette')).toBeVisible();
  await page.locator('.palette-input input').fill('要件');
  await expect(page.locator('.palette-item').first()).toContainText('長文'); // the filtered result, not the unfiltered list
  const r = await recordHero(async () => {
    await page.keyboard.press('Enter');
    await shown(B);
  }, 1200);
  expect(r.heroSeen).toBeGreaterThan(4);
  expect(r.last!.w, 'the row grew into the document panel').toBeGreaterThan(500);
  // No flying/cloned title here either, and the real title never moves once settled.
  expect(r.flyingTextSeen, 'no text-bearing clone inside the growing overlay').toBe(false);
  expect(r.titleSamples).toBeGreaterThan(2);
  expect(r.titleMaxDriftPx, 'the settled title never moves by more than 1px').toBeLessThanOrEqual(1);
  await expect(page.locator('dialog.palette')).toBeHidden();
  await calm();
});

test('Scene C: IME composition keeps Enter for the IME (no result is picked, no scene starts)', async () => {
  await setMotion('豊か');
  await page.keyboard.press('Control+k');
  await expect(page.locator('dialog.palette')).toBeVisible();
  const input = page.locator('.palette-input input');
  await page.waitForFunction(() => (document.getElementById('andw-fx')?.childElementCount ?? 0) === 0); // the opening frame has finished
  await input.evaluate((el) => {
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    (window as unknown as { __open: number }).__open = 1;
  });
  const before = await page.locator('article.doc-sheet').getAttribute('aria-label');
  await input.evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true })));
  await page.waitForTimeout(300);
  await expect(page.locator('dialog.palette')).toBeVisible();
  expect(await page.locator('article.doc-sheet').getAttribute('aria-label')).toBe(before);
  expect(await page.evaluate(() => document.querySelector('.fx-hero') !== null)).toBe(false);
  await input.evaluate((el) => el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  await page.waitForTimeout(120); // the composition is over: Enter belongs to the palette again
  await page.keyboard.type('悪意');
  await expect(page.locator('.palette-item').first()).toContainText('悪意');
  await page.keyboard.press('Enter');
  await expect(page.locator('dialog.palette')).toBeHidden();
  await shown(A);
});

test('Scene C: Standard / Subtle / Off open and pick without any scene node, class or clip-path morph', async () => {
  for (const level of ['標準', '控えめ', 'オフ'] as const) {
    await setMotion(level);
    await page.locator('.nav-item', { hasText: A }).first().click();
    await shown(A);
    const r = await recordHero(async () => {
      await page.mouse.move(20, 700); // keep the pointer off the result list: hovering a row would make it the active one
      await page.keyboard.press('Control+k');
      await expect(page.locator('dialog.palette')).toBeVisible();
      await expect(page.locator('.palette-input input')).toBeFocused();
      await page.locator('.palette-input input').fill('要件');
      await expect(page.locator('.palette-item').first()).toContainText('長文'); // the filtered result, not the unfiltered list
      await page.keyboard.press('Enter');
      await expect(page.locator('article.doc-sheet:not(.is-leaving)'), `level ${level}`).toHaveAttribute('aria-label', /長文要件定義書/);
    }, 700);
    expect(r.heroSeen, `${level}: no hero`).toBe(0);
    expect(await page.evaluate(() => /fx-palette/.test(document.documentElement.className)), `${level}: app does not step back`).toBe(false);
  }
});

test('Low performance: with the CPU throttled 6x all three scenes still finish, show the right document and clean up', async () => {
  await setMotion('豊か');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  try {
    await page.locator('.nav-item', { hasText: A }).first().click();
    await shown(A);
    await page.locator('.nav-item', { hasText: B }).first().click();
    await shown(B);
    await page.keyboard.press('Control+k');
    await expect(page.locator('dialog.palette')).toBeVisible();
    await page.keyboard.type('悪意');
    await page.keyboard.press('Enter');
    await shown(A);
    await page.locator('.root-card').click();
    await expect(page.locator('.overview .project-card').first()).toBeVisible();
    await page.locator('.overview .project-card').first().locator('.card-action').first().click();
    await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toBeVisible({ timeout: 8000 });
    await calm();
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  }
});

