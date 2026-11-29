/**
 * High-DPI check (device scale factor 1.5 and 2.0), four standard themes, real Electron.
 *
 * HOW the condition is produced: Chromium's `--force-device-scale-factor` command-line switch, passed to Electron at launch. It changes the
 * window's device scale factor (devicePixelRatio) without touching the Windows desktop, the display settings or the user's mouse/keyboard.
 * LESSON (measured): `page.setViewportSize()` resets devicePixelRatio to 1, so the window is resized with BrowserWindow.setContentSize instead.
 * HOW it is PROVEN (never taken on trust): window.devicePixelRatio, matchMedia('(resolution)'), and the real pixel size of the captured image
 * (webContents.capturePage) must match css size × scale factor, or the test fails.
 * WHAT it is NOT: this is an emulation of the device scale factor. Windows' own display scaling (Settings > Display > Scale 150% / 200%)
 * was NOT exercised: that needs a real display change and is reported as NOT_RUN.
 * Evidence: test-results/evidence/dec-01/highdpi/ (JPEG per theme / scale, highdpi-run.json).
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SHOWCASE = path.join(ROOT, 'tests/fixtures/showcase');
const OUT = path.join(ROOT, 'test-results/evidence/dec-01/highdpi');
const THEMES = ['codex-ice-dark', 'codex-ice-light', 'blueprint-dark', 'newsprint-light'] as const;
const SCALES = [1.5, 2] as const;
test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

let app: ElectronApplication;
let page: Page;
let userData: string;
let sizeNote = '';
const record: Record<string, unknown> = {};

async function launch(theme: string, scale: number): Promise<void> {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-dpi-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ appearance: { mode: 'fixed', fixed: theme }, motion: { mode: 'off' } }), 'utf8');
  app = await electron.launch({ args: [`--force-device-scale-factor=${scale}`, ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
  // NOT page.setViewportSize(): Playwright applies a device-metrics override with scale factor 1 and silently cancels the switch
  // (measured: devicePixelRatio 1.5 at launch, 1.0000000298 right after setViewportSize). The window is sized through Electron instead.
  // Ask for 1100 x 760 CSS px. (measured: with a forced scale factor Electron's display is physical/scale, but a window may exceed it; content width
  // can come out 1 px short, hence the tolerance. The size actually obtained is recorded in the evidence.)
  const want = await app.evaluate(({ BrowserWindow, screen }) => {
    const d = screen.getPrimaryDisplay();
    BrowserWindow.getAllWindows()[0]!.setContentSize(1100, 760);
    return { display: `${d.size.width}x${d.size.height} CSS px @${d.scaleFactor}` };
  });
  await page.waitForFunction(() => Math.abs(window.innerWidth - 1100) <= 2 && Math.abs(window.innerHeight - 760) <= 2, undefined, { timeout: 15_000 });
  sizeNote = `${await page.evaluate(() => `${innerWidth}x${innerHeight}`)} CSS px; Electron display ${want.display}`;
  await app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, SHOWCASE);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
}
async function quit(): Promise<void> { await app.close(); await fs.rm(userData, { recursive: true, force: true }); }
const open = async (t: string) => { await page.locator('.nav-item', { hasText: t }).first().click(); await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveAttribute('aria-label', new RegExp(t)); };

/** The scale factor as the page, the media query and the real captured pixels see it. */
async function proveScale(scale: number): Promise<Record<string, unknown>> {
  const inPage = await page.evaluate(() => ({ dpr: window.devicePixelRatio, mq: matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).matches, innerW: window.innerWidth, innerH: window.innerHeight }));
  // capturePage() can answer "UnknownVizError" while the compositor is still starting: retry a few times (a real failure still fails).
  let shot: { pxW: number; pxH: number } | null = null;
  for (let attempt = 0; attempt < 8 && !shot; attempt++) {
    shot = await app.evaluate(async ({ BrowserWindow }) => {
      try {
        const img = await BrowserWindow.getAllWindows()[0]!.webContents.capturePage();
        return { pxW: img.getSize().width, pxH: img.getSize().height };
      } catch { return null; }
    });
    if (!shot) await page.waitForTimeout(400);
  }
  if (!shot) throw new Error('capturePage never produced an image: the real pixel size could not be measured');
  expect(inPage.dpr, 'devicePixelRatio is the requested scale').toBe(scale);
  expect(inPage.mq, '(resolution) media query agrees').toBe(true);
  // The captured image is in physical pixels: css size x scale (+-1 px rounding).
  expect(Math.abs(shot.pxW - inPage.innerW * scale), `captured width ${shot.pxW} vs ${inPage.innerW}x${scale}`).toBeLessThanOrEqual(2);
  expect(Math.abs(shot.pxH - inPage.innerH * scale), `captured height ${shot.pxH} vs ${inPage.innerH}x${scale}`).toBeLessThanOrEqual(2);
  return { ...inPage, capturedPx: `${shot.pxW}x${shot.pxH}` };
}

/** Layout health of what is on screen: overflow, overlapping or clipped controls, text cut off. */
const health = () => page.evaluate(() => {
  const vis = (e: Element) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  // What the user can actually reach: an open modal (dialog / print preview) covers the rest of the window.
  const layer = document.querySelector('dialog[open]') ?? (document.querySelector('.pp-bar') ? document.querySelector('.print-preview, .pp-root, [class*="print-preview"]') ?? document.querySelector('.pp-bar')!.parentElement : null);
  const controls = [...(layer ? layer.querySelectorAll('button') : document.querySelectorAll('.toolbar button, .tb-btn, .app.is-docked .dock button'))].filter(vis)
    // a docked toolbar is slid up behind the title bar but is inert + aria-hidden (unreachable); only what the user can actually reach counts
    .filter((e) => !e.closest('[inert], [aria-hidden="true"]'));
  const rects = controls.map((e) => ({ e, r: e.getBoundingClientRect() }));
  const overlaps: string[] = [];
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const a = rects[i]!.r; const b = rects[j]!.r;
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left); const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (w > 2 && h > 2 && !rects[i]!.e.contains(rects[j]!.e) && !rects[j]!.e.contains(rects[i]!.e)) overlaps.push(`${(rects[i]!.e.getAttribute('aria-label') ?? rects[i]!.e.textContent ?? '').trim().slice(0, 16)} x ${(rects[j]!.e.getAttribute('aria-label') ?? rects[j]!.e.textContent ?? '').trim().slice(0, 16)}`);
  }
  const clippedText = [...document.querySelectorAll('button, .nav-item-title, .theme-option-label, h1, h2, label, summary')].filter(vis).filter((e) => {
    const cs = getComputedStyle(e);
    if (cs.textOverflow === 'ellipsis' || cs.webkitLineClamp !== 'none' && cs.webkitLineClamp !== '') return false; // clipping by design (ellipsis / line clamp, full text on tooltip)
    return e.scrollWidth > e.clientWidth + 2 && cs.overflowX !== 'visible';
  }).map((e) => (e.textContent ?? '').trim().slice(0, 20));
  const offscreen = controls.filter((e) => { const r = e.getBoundingClientRect(); return r.right > window.innerWidth + 1 || r.bottom > window.innerHeight + 1 || r.left < -1; }).map((e) => e.getAttribute('aria-label') ?? (e.textContent ?? '').trim().slice(0, 16));
  return { overflowX: document.documentElement.scrollWidth > window.innerWidth + 1, overlaps, clippedText, offscreen, controls: controls.length };
});
const shot = async (name: string) => { await fs.mkdir(OUT, { recursive: true }); await page.screenshot({ path: path.join(OUT, name + '.jpg'), type: 'jpeg', quality: 62 }); };

test.afterAll(async () => { await fs.mkdir(OUT, { recursive: true }); await fs.writeFile(path.join(OUT, 'highdpi-run.json'), JSON.stringify({ method: 'Chromium --force-device-scale-factor (emulation of the device scale factor; Windows display scaling itself NOT exercised)', ...record }, null, 1), 'utf8'); });

for (const scale of SCALES) {
  for (const theme of THEMES) {
    test(`${theme} @${scale}x: navigation, document (long text, code, Mermaid), source pane, settings dialog, print preview, scrolling`, async () => {
      await launch(theme, scale);
      const key = `${theme}@${scale}`;
      const rec: Record<string, unknown> = { window: sizeNote, scale: await proveScale(scale) };
      record[key] = rec;
      // navigation + document with code and a Mermaid diagram
      await open('表示仕様');
      await expect(page.locator('.md-mermaid[data-status="ready"]').first()).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(500);
      const doc = await health();
      rec.document = doc;
      expect(doc.overflowX, `${key} page overflows`).toBe(false);
      expect(doc.overlaps, `${key} overlapping buttons`).toEqual([]);
      expect(doc.clippedText, `${key} clipped text`).toEqual([]);
      expect(doc.offscreen, `${key} controls off screen`).toEqual([]);
      await shot(`${key}-document`);
      // the diagram is crisp vector content and fits its frame
      const frame = await (await page.locator('.md-mermaid').first().locator('iframe').elementHandle())!.contentFrame();
      const svgFit = await frame!.evaluate(() => { const s = document.querySelector('svg')!.getBoundingClientRect(); return { svgW: Math.round(s.width), frameW: window.innerWidth, scrollW: document.documentElement.scrollWidth }; });
      expect(svgFit.scrollW, `${key} diagram overflows its frame`).toBeLessThanOrEqual(svgFit.frameW + 1);
      rec.mermaid = svgFit;
      // code block: monospace, not clipped (it scrolls by design)
      const code = await page.evaluate(() => { const pre = document.querySelector('[data-andw-document] pre'); if (!pre) return null; const r = pre.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), inView: r.right <= window.innerWidth + 1 }; });
      expect(code, `${key} code block present`).not.toBeNull();
      expect(code!.inView).toBe(true);
      // long text: the canvas scrolls
      await open('長文要件定義書');
      const scrolled = await page.locator('.canvas').evaluate(async (el) => { el.scrollTo({ top: 900 }); await new Promise((r) => setTimeout(r, 400)); return { top: el.scrollTop, max: el.scrollHeight - el.clientHeight }; });
      expect(scrolled.max, `${key} long document is taller than the view`).toBeGreaterThan(900);
      expect(scrolled.top, `${key} scrolling works`).toBeGreaterThan(300);
      const dock = await health();
      expect(dock.overlaps, `${key} dock overlaps`).toEqual([]);
      await page.locator('.canvas').evaluate((el) => el.scrollTo({ top: 0 }));
      // source pane (the narrow-window plan is active at this width)
      await page.keyboard.press('Control+Shift+E');
      await page.waitForTimeout(600);
      const withSource = await health();
      rec.sourcePane = withSource;
      expect(withSource.overflowX, `${key} source pane overflows`).toBe(false);
      expect(withSource.overlaps).toEqual([]);
      const srcW = await page.evaluate(() => Math.round(document.querySelector('.source-pane')!.getBoundingClientRect().width));
      expect(srcW, `${key} source pane has width`).toBeGreaterThan(200);
      await shot(`${key}-source-pane`);
      await page.keyboard.press('Control+Shift+E');
      await page.waitForTimeout(500);
      // settings dialog
      await page.keyboard.press('Control+,');
      const dlg = page.getByRole('dialog');
      await expect(dlg).toBeVisible();
      await page.waitForTimeout(400);
      const dbox = await dlg.boundingBox();
      const vp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
      expect(dbox!.x, `${key} dialog left`).toBeGreaterThanOrEqual(0);
      expect(dbox!.y + dbox!.height, `${key} dialog bottom`).toBeLessThanOrEqual(vp.h + 1);
      expect(dbox!.x + dbox!.width, `${key} dialog right`).toBeLessThanOrEqual(vp.w + 1);
      const dh = await health();
      rec.settingsDialog = dh;
      expect(dh.overlaps, `${key} dialog buttons overlap`).toEqual([]);
      expect(dh.clippedText, `${key} dialog clipped text`).toEqual([]);
      await expect(page.getByRole('button', { name: '完了' })).toBeVisible();
      await shot(`${key}-settings`);
      await page.getByRole('button', { name: '完了' }).click();
      // print preview
      await open('表示仕様');
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.press('Control+p');
      await expect(page.locator('#andw-print .pd-paper')).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(800);
      const pp = await health();
      rec.printPreview = pp;
      expect(pp.overlaps, `${key} print preview buttons overlap`).toEqual([]);
      expect(pp.offscreen, `${key} print preview controls off screen`).toEqual([]);
      await shot(`${key}-print-preview`);
      await quit();
    });
  }
}
