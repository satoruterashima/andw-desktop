/**
 * Smoke test of the PACKAGED app (electron-builder output), for the cases that work in `electron .` but can break once
 * the app is packed: app.asar paths of main / preload / renderer, the andw-app:// protocol serving files out of
 * app.asar, the Mermaid sandbox page, bundled fonts / images, CSP, PDF / HTML export, Quick View / Project / Workspace.
 *
 * Runs only when ANDW_PACKAGED_EXE points at a packaged ANDW.exe; skipped otherwise (so `npm run test:e2e` is unchanged).
 * The shipped ANDW.exe has the nodeCliInspect fuse DISABLED, which Playwright needs to drive the main process, so the
 * test is run against a COPY of release/win-unpacked whose only difference is that one fuse
 * (docs/installer/BUILD_AND_PACKAGE.md §4 explains how the copy is made and verified).
 * User data goes to a temporary folder (ANDW_USER_DATA_DIR); the fixtures are copied, and checked unchanged afterwards.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EXE = process.env.ANDW_PACKAGED_EXE ?? '';
const FIX = path.resolve(import.meta.dirname, '../fixtures');
const EXPECTED_VERSION = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../package.json'), 'utf8')).version as string;

test.skip(!EXE, 'packaged smoke only (set ANDW_PACKAGED_EXE to a packaged ANDW.exe)');
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

let app: ElectronApplication;
let page: Page;
let userData: string;
let work: string;
let out: string;
const consoleErrors: string[] = [];

async function hashTree(dir: string): Promise<Record<string, string>> {
  const res: Record<string, string> = {};
  const walk = async (d: string) => {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else res[path.relative(dir, p)] = createHash('sha256').update(await fs.readFile(p)).digest('hex');
    }
  };
  await walk(dir);
  return res;
}

async function openFolder(dir: string): Promise<void> {
  await app.evaluate(({ dialog }, t) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog;
  }, dir);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
}
async function stubSave(target: string): Promise<void> {
  await app.evaluate(({ dialog }, t) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: t })) as unknown as typeof dialog.showSaveDialog;
  }, target);
}
const nav = (t: string) => page.locator('.nav-item', { hasText: t }).first();
async function openDoc(title: string): Promise<void> {
  await nav(title).click();
  await expect(page.locator('article.doc-sheet:not(.is-leaving) h1').first()).toBeVisible();
}

test.beforeAll(async () => {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-pkg-ud-'));
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-pkg-src-'));
  out = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-pkg-out-'));
  for (const name of ['showcase', 'quick', 'workspace']) await fs.cp(path.join(FIX, name), path.join(work, name), { recursive: true });
  // Motion off keeps the smoke run deterministic; the motion modes are switched explicitly below.
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ motion: { mode: 'off' } }), 'utf8');
  app = await electron.launch({ executablePath: EXE, args: [], env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1280, height: 800 });
});
test.afterAll(async () => {
  await app?.close();
  await Promise.all([userData, work, out].map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => undefined)));
});

test('P1 packaged runtime: app.asar, andw-app:// entry, CSP header, name / version, userData override', async () => {
  const info = await app.evaluate(({ app: a }) => ({
    isPackaged: a.isPackaged,
    name: a.getName(),
    version: a.getVersion(),
    appPath: a.getAppPath(),
    userData: a.getPath('userData'),
    appData: a.getPath('appData'),
  }));
  expect(info.isPackaged).toBe(true);
  expect(info.name).toBe('ANDW');
  expect(info.version).toBe(EXPECTED_VERSION);
  expect(info.appPath.toLowerCase()).toMatch(/resources[\\/]app\.asar$/);
  expect(path.resolve(info.userData)).toBe(path.resolve(userData));
  // Without the override, userData would be <appData>\ANDW — the same folder name as `npm start` uses (productName "ANDW").
  expect(path.basename(path.join(info.appData, info.name))).toBe('ANDW');
  expect(page.url()).toBe('andw-app://bundle/index.html');
  // The CSP header is read through the main process (the page itself may not fetch anything: connect-src 'none').
  const head = await app.evaluate(async ({ net }) => {
    const r = await net.fetch('andw-app://bundle/index.html');
    return { status: r.status, csp: r.headers.get('content-security-policy'), type: r.headers.get('content-type') };
  });
  expect(head.status).toBe(200);
  expect(head.type).toContain('text/html');
  expect(head.csp).toContain("default-src 'none'");
  expect(head.csp).toContain("connect-src 'none'");
  // A file outside dist/renderer is not served even though it is inside app.asar (package.json sits next to dist/).
  const outside = await app.evaluate(async ({ net }) => (await net.fetch('andw-app://bundle/../package.json')).status);
  expect(outside).toBe(404);
  // the settings dialog shows the packaged version (preload __ANDW_VERSION__)
  await page.keyboard.press('Control+,');
  await expect(page.getByRole('dialog')).toContainText(`ANDW ${EXPECTED_VERSION}`);
  await page.getByRole('button', { name: '完了' }).click();
});

test('P2 Project: Japanese, table, code, Mermaid (sandbox from app.asar), image, bundled fonts', async () => {
  await openFolder(path.join(work, 'showcase'));
  await openDoc('表示仕様');
  const sheet = page.locator('article.doc-sheet:not(.is-leaving)');
  await expect(sheet.locator('h1').first()).toContainText('文書ビューア 表示仕様');
  await expect(sheet.locator('table').first()).toBeVisible();
  await expect(sheet.locator('pre').first()).toBeVisible();
  await expect(page.locator('.md-mermaid[data-status="ready"]').first()).toBeVisible({ timeout: 30_000 });
  const frame = await page.locator('.md-mermaid[data-status="ready"]').first().locator('iframe').elementHandle();
  const svgCount = await (await frame?.contentFrame())?.locator('svg').count();
  expect(svgCount ?? 0).toBeGreaterThan(0);
  const image = page.locator('[data-andw-document] img.md-image').first();
  await expect(image).toBeVisible();
  expect(await image.evaluate((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0)).toBe(true);
  await page.evaluate(() => document.fonts.ready);
  const faces = await page.evaluate(() => [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/"/g, '')));
  expect(faces).toContain('BIZ UDPGothic');
});

test('P3 themes (Dark / Light / Blueprint / Paper) and motion modes (on / off) switch in the packaged app', async () => {
  for (const label of ['Dark', 'Light', 'Blueprint', 'Paper']) {
    await page.keyboard.press('Control+,');
    await page.getByRole('dialog').getByText(label, { exact: true }).click();
    await page.getByRole('button', { name: '完了' }).click();
    await expect(page.locator('article.doc-sheet:not(.is-leaving) h1').first()).toBeVisible();
  }
  for (const label of ['オン', 'オフ']) {
    await page.keyboard.press('Control+,');
    await page.getByRole('dialog').locator('label.choice', { hasText: label }).first().click();
    await page.getByRole('button', { name: '完了' }).click();
  }
  const saved = JSON.parse(await fs.readFile(path.join(userData, 'settings.json'), 'utf8'));
  expect(saved.motion.mode).toBe('off');
});

test('P4 PDF and HTML export from the packaged app; the source folder is unchanged', async () => {
  const before = await hashTree(path.join(work, 'showcase'));
  await openDoc('表示仕様');
  await page.keyboard.press('Control+p');
  await expect(page.locator('#andw-print .pd-paper')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#andw-print .pd-paper .pd-diagram img')).toHaveCount(1);
  const pdf = path.join(out, 'spec.pdf');
  await stubSave(pdf);
  await page.getByRole('button', { name: 'PDFとして保存' }).click();
  await expect(page.locator('.pp-status.is-ok')).toContainText('PDFを保存しました', { timeout: 60_000 });
  const bytes = await fs.readFile(pdf);
  expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  const text = spawnSync('pdftotext', ['-layout', '-enc', 'UTF-8', pdf, '-'], { encoding: 'utf8' });
  if (!text.error) expect(text.stdout).toContain('文書ビューア 表示仕様');
  const html = path.join(out, 'spec.html');
  await stubSave(html);
  await page.getByRole('button', { name: 'HTMLとして保存' }).click();
  await expect(page.locator('.pp-status.is-ok')).toContainText('HTMLを保存しました', { timeout: 60_000 });
  const doc = await fs.readFile(html, 'utf8');
  expect(doc).not.toMatch(/<script/i);
  expect((await fs.readdir(path.join(out, 'spec_assets'))).sort()).toEqual(['diagram-001.svg', 'img-001.png']);
  await page.getByRole('button', { name: '印刷プレビューを閉じる' }).click();
  expect(await hashTree(path.join(work, 'showcase'))).toEqual(before);
});

test('P5 Quick View and Workspace open in the packaged app', async () => {
  await openFolder(path.join(work, 'quick'));
  await expect(page.locator('.kind-badge').first()).toHaveText(/Quick View/);
  await openFolder(path.join(work, 'workspace'));
  await expect(page.locator('.kind-badge').first()).toHaveText(/Workspace/);
});

test('P6 no console errors or uncaught page errors during the run (CSP violations would show here)', async () => {
  expect(consoleErrors).toEqual([]);
});
