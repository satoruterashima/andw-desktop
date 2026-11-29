/**
 * Read-only source pane in a narrow window (ADR-044). Real Electron, no physical input.
 * Evidence: test-results/evidence/dec-01/narrow/*.png, widths.json (measured, written by this run).
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SHOWCASE = path.join(ROOT, 'tests/fixtures/showcase');
const OUT = path.join(ROOT, 'test-results/evidence/dec-01/narrow');
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

let app: ElectronApplication;
let page: Page;
let userData: string;
const widths: Record<string, unknown>[] = [];

async function launch(layout: Record<string, unknown> = {}): Promise<void> {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-narrow-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ motion: { mode: 'off' }, layout: { outlinePanel: true, sourcePane: false, ...layout } }), 'utf8');
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
  await app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, SHOWCASE);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
}
async function quit(): Promise<void> { await app.close(); await fs.rm(userData, { recursive: true, force: true }); }
const open = async (t: string) => { await page.locator('.nav-item', { hasText: t }).first().click(); await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveAttribute('aria-label', new RegExp(t)); };
const size = (w: number, h = 800) => page.setViewportSize({ width: w, height: h });
const settle = () => page.waitForTimeout(350);
const sourceOn = () => page.locator('.app.has-source').count().then((n) => n > 0);
async function setSource(on: boolean): Promise<void> { if ((await sourceOn()) !== on) { await page.keyboard.press('Control+Shift+E'); await settle(); } }
const state = () => page.evaluate(() => {
  const w = (s: string) => { const e = document.querySelector(s); return e ? Math.round(e.getBoundingClientRect().width) : 0; };
  const doc = document.querySelector('[data-andw-document]');
  return {
    vw: window.innerWidth,
    sidebarVisible: !document.querySelector('.sidebar')!.classList.contains('is-folded'),
    sidebarW: w('.sidebar'), sourceW: w('.source-slot'), canvasW: w('.canvas'), outlineW: w('.outline'),
    outline: document.querySelector('.outline:not(.is-folded)') !== null,
    docW: doc ? Math.round(doc.getBoundingClientRect().width) : 0,
    scrollOverflow: document.documentElement.scrollWidth > window.innerWidth,
  };
});
const shot = async (name: string) => { await fs.mkdir(OUT, { recursive: true }); await page.screenshot({ path: path.join(OUT, name + '.png') }); };
const persisted = async () => JSON.parse(await fs.readFile(path.join(userData, 'settings.json'), 'utf8')).layout;

test.afterAll(async () => { await fs.mkdir(OUT, { recursive: true }); await fs.writeFile(path.join(OUT, 'widths.json'), JSON.stringify(widths, null, 1), 'utf8'); });

test('large window: the side-by-side layout is kept (no needless folding)', async () => {
  await launch();
  await size(1920, 900);
  await open('表示仕様');
  await setSource(true);
  const s = await state();
  widths.push({ case: 'large 1920, source open', ...s });
  expect(s.sidebarVisible).toBe(true);
  expect(s.outline).toBe(true);
  expect(s.docW).toBeGreaterThanOrEqual(400);
  await shot('large-1920-source-open');
  await quit();
});

test('medium window: opening the source folds the right panel, closing it restores; settings.json is not touched', async () => {
  await launch();
  await size(1440, 800);
  await open('表示仕様');
  const before = await state();
  expect(before.outline).toBe(true);
  widths.push({ case: 'medium 1440, source closed', ...before });
  await shot('medium-1440-before');
  await setSource(true);
  const s = await state();
  widths.push({ case: 'medium 1440, source open', ...s });
  expect(s.outline, 'right panel folded').toBe(false);
  expect(s.sidebarVisible, 'left kept').toBe(true);
  expect(s.docW).toBeGreaterThanOrEqual(400);
  await shot('medium-1440-source-open');
  expect((await persisted()).outlinePanel, 'the automatic fold is never saved').toBe(true);
  await setSource(false);
  const after = await state();
  expect(after.outline, 'restored').toBe(true);
  expect(after.sidebarVisible).toBe(true);
  expect(after.docW).toBe(before.docW);
  await quit();
});

test('narrow window: both panels fold, keyboard cannot reach the folded sidebar, closing restores both', async () => {
  await launch();
  await size(1280, 800);
  await open('表示仕様');
  const before = await state();
  await setSource(true);
  const s = await state();
  widths.push({ case: 'narrow 1280, source open', ...s });
  expect(s.sidebarVisible).toBe(false);
  expect(s.outline).toBe(false);
  expect(s.sidebarW).toBe(0);
  expect(s.docW).toBeGreaterThanOrEqual(400);
  expect(s.scrollOverflow).toBe(false);
  await shot('narrow-1280-source-open');
  // focus / keyboard: Tab never lands inside the folded (inert) sidebar
  await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('.sidebar')), `Tab #${i + 1} entered the folded sidebar`).toBe(false);
  }
  await setSource(false);
  const after = await state();
  expect(after).toMatchObject({ sidebarVisible: true, outline: true, docW: before.docW });
  await quit();
});

test('760 px (a reported case): source opens with the panels folded; sidebar titles are clipped with a tooltip, not lost', async () => {
  await launch();
  await size(760, 700);
  await open('表示仕様');
  await shot('760-before-source');
  await setSource(true);
  const s = await state();
  widths.push({ case: '760, source open', ...s });
  expect(s.sidebarVisible).toBe(false);
  expect(s.scrollOverflow).toBe(false);
  await shot('760-source-open');
  await setSource(false);
  const rows = await page.evaluate(() => [...document.querySelectorAll('.nav-item')].map((b) => ({ title: b.querySelector('.nav-item-title')!.textContent ?? '', tip: b.getAttribute('title') ?? '', clipped: b.querySelector('.nav-item-title')!.scrollHeight > b.querySelector('.nav-item-title')!.clientHeight + 1 })));
  for (const r of rows) expect(r.tip, 'nothing is lost: the tooltip holds the full title').toContain(r.title);
  widths.push({ case: '760 sidebar rows', total: rows.length, clipped: rows.filter((r) => r.clipped).length });
  await shot('760-after-source-closed');
  await quit();
});

test('manual choices win: show the sidebar beside the source; open the outline; a hand-hidden sidebar stays hidden', async () => {
  await launch();
  await size(1280, 800);
  await open('表示仕様');
  await setSource(true);
  expect((await state()).sidebarVisible).toBe(false);
  await page.getByRole('button', { name: 'サイドバー', exact: true }).click();
  await settle();
  expect((await state()).sidebarVisible, 'manual show wins over the automatic fold').toBe(true);
  await size(1200, 800); await settle(); await size(1280, 800); await settle();
  expect((await state()).sidebarVisible).toBe(true);
  await page.getByRole('button', { name: '目次パネル' }).click();
  await settle();
  expect((await state()).outline, 'manual show of the outline wins').toBe(true);
  await shot('manual-1280-sidebar-and-outline');
  await setSource(false);
  expect(await state()).toMatchObject({ sidebarVisible: true, outline: true });
  await page.getByRole('button', { name: 'サイドバー', exact: true }).click();
  await settle();
  await setSource(true);
  expect((await state()).sidebarVisible).toBe(false);
  await setSource(false);
  expect((await state()).sidebarVisible, 'a hand-hidden sidebar stays hidden after the source closes').toBe(false);
  await quit();
});

test('stress: rapid open/close, resizing across the thresholds, document switching - no errors, layout stays consistent', async () => {
  await launch();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await size(1500, 800);
  await open('表示仕様');
  for (let i = 0; i < 12; i++) { await page.keyboard.press('Control+Shift+E'); await page.waitForTimeout(40); }
  await setSource(true);
  for (const w of [1500, 1300, 1100, 900, 760, 1000, 1280, 1700, 1440, 760, 1920]) {
    await size(w, 800);
    await page.waitForTimeout(150);
    const s = await state();
    expect(s.scrollOverflow, `overflow at ${w}`).toBe(false);
  }
  await open('リンク確認');
  await size(1280, 800); await settle();
  expect(await state()).toMatchObject({ sidebarVisible: false, outline: false });
  await setSource(false);
  await size(1440, 800); await settle();
  expect(await state()).toMatchObject({ sidebarVisible: true, outline: true });
  expect(errors).toEqual([]);
  expect((await persisted()).sourceWidth).toBe(440);
  await quit();
});

test('user files are never written: the showcase folder is unchanged by opening/closing the source', async () => {
  const before = await fs.readdir(SHOWCASE, { recursive: true });
  const stat = async () => Promise.all(before.map((f) => fs.stat(path.join(SHOWCASE, String(f))).then((s) => (s.isFile() ? s.mtimeMs : 0)).catch(() => 0)));
  const m0 = await stat();
  await launch();
  await size(1280, 800);
  await open('表示仕様');
  await setSource(true); await setSource(false);
  await quit();
  expect(await fs.readdir(SHOWCASE, { recursive: true })).toEqual(before);
  expect(await stat()).toEqual(m0);
});
