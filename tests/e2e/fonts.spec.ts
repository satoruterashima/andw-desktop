/**
 * Bundled fonts (BIZ UDPGothic subset, JetBrains Mono NL) in the real Electron app, four standard themes.
 * Proves with Chromium's own report (CSS.getPlatformFontsForNode → isCustomFont) that the bundled faces are what is painted,
 * that no network request is made, that the PDF embeds them, and records the before/after effect (page count, wrapping, height).
 * "Before" = the same build with the bundled @font-face rules removed at runtime (system-font fallback, NOT the previous Cascadia Mono release; the Cascadia-vs-NL comparison lives in test-results/evidence/font-001 and font-002).
 * Evidence: test-results/evidence/dec-01/fonts/ (fonts-run.json, screenshots). No physical input is used.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findHtmlSafetyViolations } from './helpers/html-safety';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SHOWCASE = path.join(ROOT, 'tests/fixtures/showcase');
const OUT = path.join(ROOT, 'test-results/evidence/dec-01/fonts');
const THEMES = ['codex-ice-dark', 'codex-ice-light', 'blueprint-dark', 'newsprint-light'] as const;
test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

let app: ElectronApplication;
let page: Page;
let userData: string;
const requests: string[] = [];
const consoleIssues: string[] = [];
const record: Record<string, unknown> = {};

async function launch(theme: string): Promise<void> {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-fonts-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ appearance: { mode: 'fixed', fixed: theme }, motion: { mode: 'off' } }), 'utf8');
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  page.on('request', (r) => requests.push(r.url()));
  page.on('console', (m) => { if (/refused|blocked|violat|failed to load/i.test(m.text())) consoleIssues.push(m.text().slice(0, 200)); });
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1280, height: 900 });
  await app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, SHOWCASE);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
  await page.locator('.nav-item', { hasText: '表示仕様' }).first().click();
  await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveAttribute('aria-label', /表示仕様/);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
}
async function quit(): Promise<void> { await app.close(); await fs.rm(userData, { recursive: true, force: true }); }

type Used = { family: string; custom: boolean; glyphs: number };
/** The fonts Chromium really painted the first match of `selector` with. */
async function platformFonts(selector: string): Promise<Used[]> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    if (!nodeId) return [];
    const r = (await cdp.send('CSS.getPlatformFontsForNode', { nodeId })) as { fonts: { familyName: string; isCustomFont: boolean; glyphCount: number }[] };
    return r.fonts.map((f) => ({ family: f.familyName, custom: f.isCustomFont, glyphs: f.glyphCount }));
  } finally { await cdp.detach().catch(() => undefined); }
}
const dropBundledFaces = () => page.evaluate(() => {
  let n = 0;
  for (const sheet of [...document.styleSheets]) {
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; } catch { continue; }
    for (let i = rules.length - 1; i >= 0; i--) if (rules[i] instanceof CSSFontFaceRule) { sheet.deleteRule(i); n++; }
  }
  return n;
});
async function settled(): Promise<void> {
  // Mermaid renders asynchronously: while a diagram is 'loading' the document is shorter (a 48px status line instead of the figure). A 250ms-stable height is not enough on a cold start (it once recorded 2342px instead of 2811px), so wait for the diagrams first.
  await page.waitForFunction(() => !document.querySelector('[data-andw-document] .md-mermaid[data-status="loading"]'), undefined, { timeout: 30_000 });
  let last = -1;
  for (let i = 0; i < 20; i++) {
    const h = await page.evaluate(() => Math.round(document.querySelector('[data-andw-document]')!.getBoundingClientRect().height));
    if (h === last) return;
    last = h;
    await page.waitForTimeout(250);
  }
}
const metrics = () => page.evaluate(() => {
  const doc = document.querySelector('[data-andw-document]')!;
  const canvas = document.querySelector('.canvas')!;
  const lines = (sel: string) => [...doc.querySelectorAll(sel)].slice(0, 12).map((e) => Math.round(e.getBoundingClientRect().height));
  return { docHeight: Math.round(doc.getBoundingClientRect().height), canvasScrollHeight: canvas.scrollHeight, overflowX: document.documentElement.scrollWidth > window.innerWidth, pHeights: lines('p'), h2Heights: lines('h2') };
});
const shot = async (name: string) => { await fs.mkdir(OUT, { recursive: true }); await page.screenshot({ path: path.join(OUT, name + '.png') }); };

test.afterAll(async () => { await fs.mkdir(OUT, { recursive: true }); await fs.writeFile(path.join(OUT, 'fonts-run.json'), JSON.stringify({ note: '"before" in each theme = system-font fallback of the same build (bundled @font-face removed), NOT the previous Cascadia Mono build. Bold: faces loaded only; bold glyph rendering/visual review not covered.', requests: [...new Set(requests)].filter((u) => !u.startsWith('andw-app://')), consoleIssues, ...record }, null, 1), 'utf8'); });

for (const theme of THEMES) {
  test(`${theme}: the painted fonts are the bundled ones (not the system copies) and nothing is fetched`, async () => {
    await launch(theme);
    const faces = await page.evaluate(() => [...document.fonts].map((f) => ({ family: f.family.replace(/"/g, ''), weight: f.weight, status: f.status })));
    // Scope: this proves the Regular (400) and Bold (700) faces are declared and loaded. Painting real bold glyphs (and eyeballing them) is NOT covered here.
    expect(faces.map((f) => `${f.family}/${f.weight}`).sort()).toEqual(['BIZ UDPGothic/400', 'BIZ UDPGothic/700', 'JetBrains Mono NL/400', 'JetBrains Mono NL/700']);
    const body = await platformFonts('[data-andw-document] p');
    const code = await platformFonts('[data-andw-document] pre code, [data-andw-document] .md-code pre');
    const heading = await platformFonts('[data-andw-document] h1');
    const ui = await platformFonts('.nav-item-title');
    // Japanese body text: BIZ UDPGothic, the bundled file.
    expect(body.find((f) => f.family === 'BIZ UDPGothic'), `${theme} body: ${JSON.stringify(body)}`).toMatchObject({ custom: true });
    // Code: JetBrains Mono NL (no ligatures), the bundled file.
    expect(code.find((f) => f.family === 'JetBrains Mono NL'), `${theme} code: ${JSON.stringify(code)}`).toMatchObject({ custom: true });
    // No Windows-only Japanese font is needed for Japanese text any more (Yu Gothic / Meiryo are fallbacks only).
    for (const set of [body, heading, ui]) expect(set.filter((f) => /Yu Gothic|Meiryo|MS Gothic/.test(f.family)), JSON.stringify(set)).toEqual([]);
    // Everything that was fetched came from the app itself.
    expect(requests.filter((u) => /^https?:|^ftp:|^ws/.test(u))).toEqual([]);
    expect(faces.every((f) => f.status === 'loaded'), JSON.stringify(faces)).toBe(true);
    await settled();
    record[theme] = { faces, body, code, heading, ui, metricsAfter: await metrics() };
    await shot(`${theme}-bundled`);
    // "before" = system-font fallback of THIS build (bundled @font-face rules removed). It is not the old Cascadia Mono build, so its heights are not evidence of Cascadia-vs-NL layout parity.
    const removed = await dropBundledFaces();
    expect(removed).toBe(4);
    await page.waitForTimeout(400);
    await settled();
    const bodyBefore = await platformFonts('[data-andw-document] p');
    expect(bodyBefore.some((f) => f.custom), 'after removing the faces nothing is custom').toBe(false);
    (record[theme] as Record<string, unknown>).before = { body: bodyBefore, code: await platformFonts('[data-andw-document] pre code, [data-andw-document] .md-code pre'), metrics: await metrics() };
    await shot(`${theme}-system-before`);
    await quit();
  });
}

test('exported PDF embeds the bundled fonts; page count / wrapping before vs after; exported HTML needs no network', async () => {
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-fonts-pdf-'));
  const pdfs: Record<string, { pages: number; fonts: string[] }> = {};
  for (const variant of ['bundled', 'system'] as const) {
    await launch('codex-ice-light');
    if (variant === 'system') expect(await dropBundledFaces()).toBe(4);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Control+p');
    await expect(page.locator('#andw-print .pd-paper')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    const pdf = path.join(outDir, `${variant}.pdf`);
    await app.evaluate(({ dialog }, t) => { dialog.showSaveDialog = (async () => ({ canceled: false, filePath: t })) as unknown as typeof dialog.showSaveDialog; }, pdf);
    await page.getByRole('button', { name: 'PDFとして保存' }).click();
    await expect(page.locator('.pp-status.is-ok')).toContainText('PDFを保存しました', { timeout: 60_000 });
    if (variant === 'bundled') {
      const html = path.join(outDir, 'spec.html');
      await app.evaluate(({ dialog }, t) => { dialog.showSaveDialog = (async () => ({ canceled: false, filePath: t })) as unknown as typeof dialog.showSaveDialog; }, html);
      await page.getByRole('button', { name: 'HTMLとして保存' }).click();
      await expect(page.locator('.pp-status.is-ok').first()).toBeVisible({ timeout: 60_000 });
      await page.waitForTimeout(500);
      const text = await fs.readFile(html, 'utf8');
      // Structural check (jsdom as a pure parser: nothing is fetched). Positive/negative coverage of the checker itself: tests/unit/html-safety-helper.test.ts.
      // Allowed by the exporter's design: images beside the HTML in `spec_assets/` (local files). External <a href> links are click-only and allowed.
      expect(findHtmlSafetyViolations(text, { localAssetPrefix: 'spec_assets/' }), 'exported HTML has no automatic external loads and no executable / embedding elements or attributes').toEqual([]);
      expect(text).not.toMatch(/@font-face/);
      record.htmlExport = { bytes: Buffer.byteLength(text), embedsFontFaces: /@font-face/.test(text), fontFamilyDeclared: [...new Set(text.match(/font-family:[^;}]*/g) ?? [])].slice(0, 6) };
    }
    await quit();
    const py = spawnSync('python', ['-c', `
import fitz,sys,json
d=fitz.open(sys.argv[1])
fonts=sorted({f[3] for p in d for f in p.get_fonts()})
print(json.dumps({'pages':len(d),'fonts':fonts}))
`, pdf], { encoding: 'utf8' });
    expect(py.status, py.stderr).toBe(0);
    pdfs[variant] = JSON.parse(py.stdout.trim().split('\n').pop()!);
  }
  record.pdf = pdfs;
  const embedded = pdfs.bundled!.fonts.join(' ');
  expect(embedded, 'PDF embeds BIZ UDPGothic').toMatch(/BIZUDPGothic/);
  expect(embedded, 'PDF embeds the bundled code font (JetBrains Mono NL)').toMatch(/JetBrainsMonoNL/);
  expect(embedded, 'no Cascadia / plain JetBrains Mono (ligature build) leaks into the PDF').not.toMatch(/Cascadia|JetBrainsMono-/);
  expect(pdfs.bundled!.pages, 'the PDF is produced').toBeGreaterThan(0);
  await fs.rm(outDir, { recursive: true, force: true });
});
