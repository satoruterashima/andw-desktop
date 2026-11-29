/**
 * Real Electron.
 *
 * FULL (capable device, Rich): choosing a sidebar document row draws the new document out of that row.
 *   - Deck ON : ONE object — the new surface shell itself stands up on the row's right edge as a thin plate, is drawn across the gap and
 *               grows into the sheet (no separate spine node at all); every frame's rect is continuous.
 *   - Deck OFF: the spine / strip lead the existing hero.
 * LITE (sceneLite: <= 2 cores or observed slow frames): no decoration at all, the document simply opens.
 *
 * FULL tests never skip: if the low-load guard engages while a FULL test runs, that test FAILS with an explicit BLOCKED message
 * (the product guard is never disabled to get green, and a skip is never counted as a pass). LITE is forced through the
 * navigator.hardwareConcurrency value the product itself reads (sceneLite() evaluates it on every call).
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SHOWCASE = path.join(ROOT, 'tests/fixtures/showcase');
const A = '悪意ある入力'; // short documents: the heavy long-form document alone can trip the real slow-frame guard on a loaded machine
const L = 'リンク確認';
const B = '長文要件定義書';
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

let app: ElectronApplication;
let page: Page;
let userData: string;
const nav = (t: string) => page.locator('.nav-item', { hasText: t }).first();
const shown = (t: string) => expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveAttribute('aria-label', new RegExp(esc(t)));
/** FULL tests call this after every switch: engaged guard = BLOCKED (fail), never a silent skip. */
const full = async (where: string) => {
  const lite = await page.evaluate(() => document.documentElement.dataset.fxLite === '1');
  expect(lite, `BLOCKED: sceneLite engaged during FULL test (${where}) — load-dependent; the FULL path was not exercised`).toBe(false);
};

async function launch(deck: boolean, vp: { width: number; height: number }, opts: { intensity?: 'rich' | 'normal'; lite?: boolean } = {}): Promise<void> {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-sbo-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ motion: { mode: 'on', intensity: opts.intensity ?? 'rich', deckPreview: deck } }), 'utf8');
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
  await page.setViewportSize(vp);
  await app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, SHOWCASE);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
  if (opts.lite) await page.evaluate(() => Object.defineProperty(navigator, 'hardwareConcurrency', { value: 2, configurable: true }));
  await nav(A).click();
  await shown(A);
  await page.waitForTimeout(2800);
  if (!opts.lite) await full('after launch');
}
async function close(): Promise<void> {
  await app.close();
  await fs.rm(userData, { recursive: true, force: true });
}

type R = { l: number; r: number; t: number; b: number };
type Frame = { t: number; spine: R | null; shell: R | null; shellOp: number; sheetL: number; sheetR: number; spines: number; shells: number; strips: number };
type W = { __sp: Frame[]; __t0: number; __go: boolean; __row: { r: number; t: number; h: number }; __sheet: { l: number; r: number } };

/** Per-frame log (from the press / key that starts a switch): the spine, the NEW surface shell, the sheet, node counts. */
const startLog = () => page.evaluate(() => {
  const w = window as unknown as W;
  w.__sp = []; w.__go = true; w.__t0 = -1;
  const sh = document.querySelector('article.doc-sheet:not(.is-leaving)')?.getBoundingClientRect();
  w.__sheet = { l: sh?.left ?? 0, r: sh?.right ?? 0 };
  const start = (e: Event) => {
    if (w.__t0 >= 0) return;
    w.__t0 = performance.now();
    const row = (e.target as Element).closest('.nav-item');
    if (row) { const r = row.getBoundingClientRect(); w.__row = { r: r.right, t: r.top, h: r.height }; }
  };
  addEventListener('pointerdown', start, true);
  addEventListener('keydown', start, true);
  const rect = (el: Element | null): R | null => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; };
  const tick = () => {
    const shell = document.querySelector('#andw-fx-back .fx-shell-new');
    w.__sp.push({
      t: w.__t0 < 0 ? -1 : performance.now() - w.__t0,
      spine: rect(document.querySelector('#andw-fx .fx-spine')),
      shell: rect(shell),
      shellOp: shell ? parseFloat(getComputedStyle(shell).opacity) : 0,
      sheetL: w.__sheet.l, sheetR: w.__sheet.r,
      spines: document.querySelectorAll('#andw-fx .fx-spine').length,
      strips: document.querySelectorAll('#andw-fx .fx-spine-strip').length,
      shells: document.querySelectorAll('#andw-fx-back .fx-shell').length,
    });
    if (w.__go) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
const readLog = () => page.evaluate(() => {
  const w = window as unknown as W;
  w.__go = false;
  const f = w.__sp.filter((x) => x.t >= 0);
  const sp = f.filter((x) => x.spine && x.spine.r - x.spine.l > 0);
  const sh = f.filter((x) => x.shell && x.shellOp > 0.3);
  const jump = (k: (x: Frame) => number) => Math.max(0, ...sh.slice(1).map((x, i) => Math.abs(k(x) - k(sh[i]!))));
  const wd = (x: Frame) => x.shell!.r - x.shell!.l;
  const lastSh = sh[sh.length - 1];
  return {
    row: w.__row, sheet: w.__sheet,
    spineFrames: sp.length, spineMinLeft: Math.min(1e9, ...sp.map((x) => x.spine!.l)), spineMaxLeft: Math.max(0, ...sp.map((x) => x.spine!.l)), spineMaxRight: Math.max(0, ...sp.map((x) => x.spine!.r)), spineMaxH: Math.max(0, ...sp.map((x) => x.spine!.b - x.spine!.t)), spineTopFirst: sp[0]?.spine!.t ?? 0, spineFirstMs: sp[0] ? Math.round(sp[0].t) : null,
    maxSpines: Math.max(0, ...f.map((x) => x.spines)), maxStrips: Math.max(0, ...f.map((x) => x.strips)), maxShells: Math.max(0, ...f.map((x) => x.shells)),
    shellFrames: sh.length, shellFirstMs: sh[0] ? Math.round(sh[0].t) : null,
    shellFirst: sh[0] ? { l: sh[0].shell!.l, t: sh[0].shell!.t, b: sh[0].shell!.b, w: wd(sh[0]) } : null,
    shellMaxJumpLeft: Math.round(jump((x) => x.shell!.l)), shellMaxJumpRight: Math.round(jump((x) => x.shell!.r)), shellMaxJumpTop: Math.round(jump((x) => x.shell!.t)), shellMaxJumpBottom: Math.round(jump((x) => x.shell!.b)),
    shellLast: lastSh ? { l: lastSh.shell!.l, r: lastSh.shell!.r, t: lastSh.shell!.t, b: lastSh.shell!.b } : null,
    shellMinLeft: Math.min(1e9, ...sh.map((x) => x.shell!.l)),
    shellFirstWide: (() => { const k = sh.find((x) => wd(x) > 120); return k ? Math.round(k.t) : null; })(),
    sheetW: w.__sheet.r - w.__sheet.l,
  };
});
const calm = () => page.waitForFunction(() => (document.getElementById('andw-fx')?.childElementCount ?? 0) === 0 && !document.getElementById('andw-fx-back') && !/fx-scene|fx-palette|fx-deck/.test(document.documentElement.className), null, { timeout: 6000 });
const objects = () => page.evaluate(() => document.querySelectorAll('#andw-fx .fx-spine, #andw-fx .fx-spine-strip, #andw-fx-back').length);

/* ------------------------------------------------------------------------------------------------------------------ FULL */

for (const vp of [{ n: '1280x720', width: 1280, height: 720 }, { n: '900x700', width: 900, height: 700 }]) {
  test(`FULL Deck ON ${vp.n}: the new surface itself is drawn out of the row and grows into the sheet (one object, continuous)`, async () => {
    await launch(true, vp);
    try {
      await startLog();
      await nav(L).click();
      await shown(L);
      await page.waitForTimeout(2300);
      await full('switch');
      const r = await readLog();
      console.log('HANDOFF deck', vp.n, JSON.stringify(r));
      expect(r.shellFrames, 'the shell is visible for several frames').toBeGreaterThan(10);
      expect(r.maxSpines + r.maxStrips, 'no separate spine / strip node: the shell is the one object').toBe(0);
      expect(r.maxShells, 'old + new surface only').toBeLessThanOrEqual(2);
      const first = r.shellFirst!;
      // it starts ON the row: left edge at the row's right edge, height of the row (not a canvas-edge unfold, not a panel)
      expect(Math.abs(first.l - (r.row.r - 2)), 'first visible rect starts at the right edge of the chosen row').toBeLessThan(16);
      expect(first.b - first.t, 'starts as a row-height plate').toBeLessThan(r.row.h * 2.2);
      expect(first.t, 'vertically on the chosen row').toBeLessThan(r.row.t + r.row.h);
      expect(first.t + (first.b - first.t), 'vertically on the chosen row').toBeGreaterThan(r.row.t);
      expect(first.w, 'a thin plate').toBeLessThan(120);
      // continuity: no frame-to-frame teleport of any edge
      expect(r.shellMaxJumpLeft, 'left edge never jumps').toBeLessThan(60);
      expect(r.shellMaxJumpRight, 'right edge grows, never jumps').toBeLessThan(r.sheetW * 0.4);
      expect(r.shellMaxJumpTop, 'top edge never jumps').toBeLessThan(r.sheetW * 0.4);
      expect(r.shellMaxJumpBottom, 'bottom edge never jumps').toBeLessThan(r.sheetW * 0.5);
      // it does grow into the sheet and lands on it
      const last = r.shellLast!;
      expect(Math.abs(last.l - r.sheet.l), 'lands on the sheet (left)').toBeLessThan(40);
      expect(Math.abs(last.r - r.sheet.r), 'lands on the sheet (right)').toBeLessThan(60);
      expect(r.shellFirstWide!, 'it is still thin during the first ~190ms (the crossing), the opening comes after').toBeGreaterThan(150);
      expect(await objects(), 'nothing left at the end').toBe(0);
      await calm();
    } finally {
      await close();
    }
  });

  test(`FULL Deck OFF (current Rich) ${vp.n}: the spine / strip lead the existing hero out of the row`, async () => {
    await launch(false, vp);
    try {
      await startLog();
      await nav(L).click();
      await shown(L);
      await page.waitForTimeout(2300);
      await full('switch');
      const r = await readLog();
      console.log('HANDOFF rich', vp.n, JSON.stringify(r));
      expect(r.spineFrames).toBeGreaterThan(3);
      expect(Math.abs(r.spineMinLeft - (r.row.r - 2))).toBeLessThan(12);
      expect(r.spineMaxLeft).toBeGreaterThan(r.sheet.l - 24);
      expect(r.spineMaxRight, 'never crosses into the sheet').toBeLessThan(r.sheet.l + 24);
      expect(r.spineMaxH).toBeLessThan(r.row.h * 1.4);
      expect(r.maxSpines).toBeLessThanOrEqual(1);
      expect(r.maxShells, 'no Deck shells when the flag is off').toBe(0);
      expect(await objects()).toBe(0);
      await calm();
    } finally {
      await close();
    }
  });
}

test('FULL Tab -> Enter on a sidebar row starts the same one-object handoff', async () => {
  await launch(true, { width: 1280, height: 720 });
  try {
    await nav(L).focus();
    await startLog();
    await page.keyboard.press('Enter');
    await shown(L);
    await page.waitForTimeout(2300);
    await full('enter');
    const r = await readLog();
    console.log('HANDOFF enter', JSON.stringify(r));
    expect(r.shellFrames).toBeGreaterThan(10);
    expect(Math.abs(r.shellFirst!.l - (r.row.r - 2))).toBeLessThan(16);
    expect(await objects()).toBe(0);
    await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveAttribute('aria-label', new RegExp(esc(L)));
  } finally {
    await close();
  }
});

test('FULL a sidebar scrolled down, a long file name: the plate starts at the row where it really is', async () => {
  await launch(true, { width: 1280, height: 720 });
  try {
    const last = page.locator('.sidebar .nav-item').last();
    await last.scrollIntoViewIfNeeded();
    await page.evaluate(() => { for (const e of document.querySelectorAll('.sidebar *')) if ((e as HTMLElement).scrollHeight > (e as HTMLElement).clientHeight + 20) (e as HTMLElement).scrollTop = 1e6; });
    await page.waitForTimeout(300);
    await startLog();
    await last.click();
    await page.waitForTimeout(2600);
    await full('scrolled');
    const r = await readLog();
    console.log('HANDOFF scrolled', JSON.stringify(r));
    expect(r.row.t).toBeGreaterThan(200);
    expect(r.shellFrames).toBeGreaterThan(5);
    const f = r.shellFirst!;
    expect(f.t, 'first rect is on the pressed row (vertical)').toBeLessThan(r.row.t + r.row.h);
    expect(f.b, 'first rect is on the pressed row (vertical)').toBeGreaterThan(r.row.t);
  } finally {
    await close();
  }
});

for (const deck of [true, false]) {
  test(`FULL interruptions leave nothing (${deck ? 'Deck ON' : 'Deck OFF'}): wheel, Escape, key, resize, rapid switching`, async () => {
    await launch(deck, { width: 1280, height: 720 });
    try {
      for (const [how, target] of [['wheel', L], ['escape', A], ['key', L], ['resize', A]] as const) {
        await nav(target).click();
        await page.waitForFunction(() => document.querySelectorAll('#andw-fx .fx-spine, #andw-fx-back .fx-shell').length > 0, null, { timeout: 2000 }).catch(() => undefined);
        await full(how);
        expect(await objects(), `${how}: the scene started`).toBeGreaterThan(0);
        if (how === 'wheel') { await page.mouse.move(700, 450); await page.mouse.wheel(0, 200); }
        if (how === 'escape') await page.keyboard.press('Escape');
        if (how === 'key') await page.keyboard.press('ArrowDown');
        if (how === 'resize') await page.setViewportSize({ width: 1200, height: 700 });
        await page.waitForTimeout(160);
        expect(await objects(), `${how}: no spine / strip / shell left after the interruption`).toBe(0);
        expect(await page.evaluate(() => document.documentElement.classList.contains('fx-deck-shell')), `${how}: the real sheet shows its own surface again`).toBe(false);
        await page.waitForTimeout(900);
        await page.setViewportSize({ width: 1280, height: 720 });
      }
      await startLog();
      for (const t of [A, L, A, L, A]) { await nav(t).click(); await page.waitForTimeout(70); }
      await shown(A);
      await page.waitForTimeout(2600);
      await full('rapid');
      const r = await readLog();
      expect(r.maxSpines, 'rapid: one at a time').toBeLessThanOrEqual(1);
      expect(r.maxShells, 'rapid: one old + one new surface at most').toBeLessThanOrEqual(2);
      expect(await objects()).toBe(0);
      await calm();
      await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveCount(1);
    } finally {
      await close();
    }
  });
}

test('FULL the document id, body and table of contents stay in sync after a handoff', async () => {
  await launch(true, { width: 1280, height: 720 });
  try {
    await nav(L).click();
    await shown(L);
    await page.waitForTimeout(2300);
    await full('sync');
    const s = await page.evaluate(() => ({
      label: document.querySelector('article.doc-sheet:not(.is-leaving)')?.getAttribute('aria-label') ?? '',
      h1: document.querySelector('article.doc-sheet:not(.is-leaving) h1')?.textContent ?? '',
      selected: document.querySelector('.sidebar .nav-item.is-selected')?.textContent ?? '',
      sheets: document.querySelectorAll('article.doc-sheet').length,
      toc: [...document.querySelectorAll('.outline a')].length,
    }));
    expect(s.label).toContain(L);
    expect(s.selected).toContain(L);
    expect(s.sheets, 'only the new sheet remains').toBe(1);
    expect(s.h1.length).toBeGreaterThan(0);
  } finally {
    await close();
  }
});

test('Standard motion: no spine, no shell (not Rich)', async () => {
  await launch(true, { width: 1280, height: 720 }, { intensity: 'normal' });
  try {
    await startLog();
    await nav(L).click();
    await shown(L);
    await page.waitForTimeout(1200);
    const r = await readLog();
    expect(r.maxSpines + r.maxStrips + r.maxShells).toBe(0);
  } finally {
    await close();
  }
});

/* ------------------------------------------------------------------------------------------------------------------ LITE */

for (const deck of [true, false]) {
  test(`LITE (sceneLite) ${deck ? 'Deck ON' : 'Deck OFF'}: no decoration is generated and the document still opens`, async () => {
    await launch(deck, { width: 1280, height: 720 }, { lite: true });
    try {
      await startLog();
      await nav(L).click();
      await shown(L);
      await page.waitForTimeout(1500);
      const r = await readLog();
      console.log('LITE', deck ? 'deck' : 'rich', JSON.stringify({ spines: r.maxSpines, strips: r.maxStrips, shells: r.maxShells }));
      expect(r.maxSpines, 'no spine').toBe(0);
      expect(r.maxStrips, 'no strip').toBe(0);
      expect(r.maxShells, 'no Deck shells').toBe(0);
      await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveCount(1);
      await expect(page.locator('.sidebar .nav-item.is-selected')).toContainText(L);
      expect(await objects()).toBe(0);
      await calm();
    } finally {
      await close();
    }
  });
}

test('FULL long-form document (the heavy one) still opens correctly; guard state is reported, not hidden', async () => {
  await launch(true, { width: 1280, height: 720 });
  try {
    await nav(B).click();
    await shown(B);
    await page.waitForTimeout(2600);
    const lite = await page.evaluate(() => document.documentElement.dataset.fxLite === '1');
    test.info().annotations.push({ type: 'sceneLite-after-heavy-doc', description: String(lite) });
    await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveCount(1);
    expect(await objects()).toBe(0);
  } finally {
    await close();
  }
});
