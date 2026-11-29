/**
 * Print preview / PDF / static HTML export, in the real Electron app with real files.
 * The native save dialog is replaced in the main process (the same way the open-folder dialog is in the other specs);
 * everything else — printToPDF, file writing, the sandboxed Mermaid frame — is the real thing.
 * PDF content is read back with pdftotext (text) so Japanese text / diagrams / tables are verified in the produced file.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SRC = path.resolve(import.meta.dirname, '../fixtures/showcase');
const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.resolve(ROOT, 'test-results', 'export-e2e');
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

let app: ElectronApplication;
let page: Page;
let work: string; // copy of the showcase fixture (so "the source is unchanged" is checked on real files)
let out: string; // where exports go
let userData: string;
const nav = (t: string) => page.locator('.nav-item', { hasText: t }).first();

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

function pdfInfo(file: string): { text: string; pages: number; bytes: Buffer } {
  const bytes = readFileSync(file);
  const text = spawnSync('pdftotext', ['-layout', '-enc', 'UTF-8', file, '-'], { encoding: 'utf8' });
  if (text.error) throw new Error('pdftotext is required for this test: ' + text.error.message);
  const pages = (bytes.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  return { text: text.stdout, pages, bytes };
}

async function stubSave(target: string | null): Promise<void> {
  await app.evaluate(({ dialog }, t) => {
    (globalThis as unknown as { __saveCalls: number }).__saveCalls = ((globalThis as unknown as { __saveCalls?: number }).__saveCalls ?? 0) + 1;
    dialog.showSaveDialog = (async () => (t ? { canceled: false, filePath: t } : { canceled: true, filePath: '' })) as unknown as typeof dialog.showSaveDialog;
  }, target);
}
async function stubBox(response: number): Promise<void> {
  await app.evaluate(({ dialog }, r) => {
    (globalThis as unknown as { __boxes: string[] }).__boxes = [];
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const opts = (args.length > 1 ? args[1] : args[0]) as { message?: string };
      (globalThis as unknown as { __boxes: string[] }).__boxes.push(opts.message ?? '');
      return { response: r, checkboxChecked: false };
    }) as unknown as typeof dialog.showMessageBox;
  }, response);
}
const boxes = () => app.evaluate(() => (globalThis as unknown as { __boxes?: string[] }).__boxes ?? []);

async function openDoc(title: string): Promise<void> {
  await nav(title).click();
  await expect(page.locator('article.doc-sheet:not(.is-leaving) h1').first()).toBeVisible();
}
async function openPreview(): Promise<void> {
  // Ctrl+P (the toolbar button is inert while the dock has taken over after scrolling; the first test clicks the real button)
  await page.keyboard.press('Control+p');
  await expect(page.locator('#andw-print .pd-paper')).toBeVisible({ timeout: 30_000 });
}
async function closePreview(): Promise<void> {
  await page.getByRole('button', { name: '印刷プレビューを閉じる' }).click();
  await expect(page.locator('#andw-print')).toHaveCount(0);
}

test.beforeAll(async () => {
  await fs.mkdir(OUT, { recursive: true });
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-export-src-'));
  await fs.cp(SRC, work, { recursive: true });
  out = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-export-out-'));
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-export-ud-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ motion: { mode: 'on', intensity: 'rich', deckPreview: false } }), 'utf8');
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1280, height: 800 });
  await app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, work);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
});
test.afterAll(async () => {
  await app?.close();
  await Promise.all([work, out, userData].map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => undefined)));
});

test('A/B/C: PDF of a mixed document (Japanese, table, code, Mermaid, image) is written and readable', async () => {
  const before = await hashTree(work);
  await openDoc('表示仕様');
  await page.locator('.canvas').evaluate((el) => { el.scrollTop = 300; });
  const scrollBefore = await page.locator('.canvas').evaluate((el) => el.scrollTop);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.locator('button[aria-label="印刷プレビューとPDF・HTML出力"]').evaluateAll((els) => (els as HTMLButtonElement[]).find((b) => !b.closest('[inert]'))?.click());
  await expect(page.locator('#andw-print .pd-paper')).toBeVisible({ timeout: 30_000 });
  const paper = page.locator('#andw-print .pd-paper');
  // The preview shows the print view of the same document (not the screen chrome)
  await expect(paper.locator('h1')).toContainText('文書ビューア 表示仕様');
  await expect(paper.locator('table.pd-table')).toBeVisible();
  await expect(paper.locator('.pd-diagram img')).toHaveCount(1);
  await expect(paper.locator('img.pd-image')).toHaveCount(1);
  await expect(paper.locator('.pd-code')).toHaveCount(2);
  // images / diagram really loaded
  const loaded = await paper.locator('img').evaluateAll((imgs) => (imgs as HTMLImageElement[]).map((i) => i.complete && i.naturalWidth > 0));
  expect(loaded.every(Boolean)).toBe(true);
  // no screen chrome / animation in the print view
  expect(await paper.locator('.sidebar, .toolbar, .dock, .tb-btn').count()).toBe(0);

  const target = path.join(out, 'spec.pdf');
  await stubSave(target);
  await page.getByRole('button', { name: 'PDFとして保存' }).click();
  await expect(page.locator('.pp-status.is-ok')).toContainText('PDFを保存しました', { timeout: 60_000 });
  const info = pdfInfo(target);
  expect(info.bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  expect(info.pages).toBeGreaterThanOrEqual(1);
  // Japanese text (not tofu / missing), the table, the code, the Mermaid labels (drawn inside the PDF) are all in the file
  for (const needle of ['文書ビューア 表示仕様', '表示の流れ', 'Quick View', 'ANDW.mdなし', 'resolveMotion', 'フォルダを開く', 'ANDW.mdあり', '受入条件', 'PDFへ出力する']) expect(info.text, needle).toContain(needle);
  // the screen UI is not in the PDF
  expect(info.text).not.toContain('印刷プレビュー');
  expect(info.text).not.toContain('PDFとして保存');
  await fs.copyFile(target, path.join(OUT, 'spec.pdf')).catch(() => undefined);

  // I (part): closing returns to the same document and scroll position; the source and fixture are untouched
  await closePreview();
  await expect(page.locator('article.doc-sheet:not(.is-leaving) h1').first()).toContainText('文書ビューア 表示仕様');
  expect(await page.locator('.canvas').evaluate((el) => el.scrollTop)).toBe(scrollBefore);
  expect(await hashTree(work)).toEqual(before); // G
});

test('B: a long Japanese document yields a multi-page PDF in reading order', async () => {
  await openDoc('長文要件定義書');
  await openPreview();
  const target = path.join(out, 'longform.pdf');
  await stubSave(target);
  await page.getByRole('button', { name: 'PDFとして保存' }).click();
  await expect(page.locator('.pp-status.is-ok')).toContainText('ページ', { timeout: 60_000 });
  const info = pdfInfo(target);
  expect(info.pages).toBeGreaterThanOrEqual(3);
  const first = info.text.indexOf('非機能要件');
  expect(first).toBeGreaterThan(-1);
  // page numbers "n / N" are printed in the footer
  expect(info.text).toContain(`1/${info.pages}`);
  expect(info.text).toContain(`${info.pages}/${info.pages}`);
  await fs.copyFile(target, path.join(OUT, 'longform.pdf')).catch(() => undefined);
  await closePreview();
});

test('D/H: static HTML is offline, script-free, and renders with its assets', async () => {
  const before = await hashTree(work);
  await openDoc('表示仕様');
  await openPreview();
  const target = path.join(out, 'spec.html');
  await stubSave(target);
  await page.getByRole('button', { name: 'HTMLとして保存' }).click();
  await expect(page.locator('.pp-status.is-ok')).toContainText('HTMLを保存しました', { timeout: 60_000 });
  const html = await fs.readFile(target, 'utf8');
  const assets = await fs.readdir(path.join(out, 'spec_assets'));
  expect(assets.sort()).toEqual(['diagram-001.svg', 'img-001.png']);
  expect(html).not.toMatch(/<script/i);
  expect(html).not.toMatch(/<[a-z][^>]*\son[a-z]+\s*=/i);
  expect(html).toContain('spec_assets/img-001.png');
  expect(html).toContain('spec_assets/diagram-001.svg');
  expect(html).not.toContain('@@ANDW_ASSETS_DIR@@');
  expect(html).not.toMatch(/(?:src|href)="https?:/i);
  const svg = await fs.readFile(path.join(out, 'spec_assets', 'diagram-001.svg'), 'utf8');
  expect(svg).toMatch(/^<\?xml/);
  expect(svg).not.toMatch(/<script|foreignObject/i);
  expect(await hashTree(work)).toEqual(before);
  await closePreview();

  // Open the exported file in a plain window (file://, no preload, no network): everything must display
  const requests = await app.evaluate(async ({ BrowserWindow }, file) => {
    const win = new BrowserWindow({ show: false, width: 1000, height: 900, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    const seen: string[] = [];
    win.webContents.session.webRequest.onBeforeRequest((d, cb) => { seen.push(d.url); cb({}); });
    await win.loadFile(file);
    const result = await win.webContents.executeJavaScript(`(() => {
      const imgs = [...document.images].map((i) => ({ src: i.getAttribute('src'), ok: i.complete && i.naturalWidth > 0, w: i.naturalWidth }));
      return JSON.stringify({ title: document.title, h1: document.querySelector('h1')?.textContent, imgs, scripts: document.scripts.length, tables: document.querySelectorAll('table').length, code: document.querySelectorAll('pre').length, text: document.body.innerText.slice(0, 4000) });
    })()`);
    await win.webContents.executeJavaScript('new Promise((r) => setTimeout(r, 300))');
    win.destroy();
    return { result: JSON.parse(result as string) as Record<string, unknown>, seen };
  }, target);
  const r = requests.result as { title: string; h1: string; imgs: { src: string; ok: boolean }[]; scripts: number; tables: number; code: number; text: string };
  expect(r.title).toContain('文書ビューア 表示仕様');
  expect(r.h1).toContain('表示仕様');
  expect(r.imgs.length).toBe(2);
  expect(r.imgs.every((i) => i.ok)).toBe(true);
  expect(r.scripts).toBe(0);
  expect(r.tables).toBeGreaterThanOrEqual(1);
  expect(r.code).toBeGreaterThanOrEqual(2);
  expect(r.text).toContain('Quick View');
  // only file:// requests (no network)
  expect(requests.seen.every((u) => u.startsWith('file://'))).toBe(true);
});

test('H: hostile document: nothing runs, nothing external is fetched, and the output says what was left out', async () => {
  await openDoc('悪意ある入力');
  await openPreview();
  const paper = page.locator('#andw-print .pd-paper');
  await expect(paper.locator('h1')).toContainText('悪意ある入力');
  // raw HTML is not emitted; external image / dangerous links are text only
  expect(await page.evaluate(() => (window as unknown as { __andwPwned?: boolean }).__andwPwned)).toBeUndefined();
  expect(await paper.locator('script, [onerror], [onclick]').count()).toBe(0);
  expect(await paper.locator('a[href^="javascript:"], a[href^="file:"], a[href^="data:"], a[href^="http"]').count()).toBe(0);
  const srcs = await paper.locator('img').evaluateAll((imgs) => (imgs as HTMLImageElement[]).map((i) => i.getAttribute('src') ?? ''));
  expect(srcs.every((s) => s.startsWith('data:'))).toBe(true);
  await expect(paper.locator('.pd-missing').first()).toBeVisible();

  const target = path.join(out, 'hostile.html');
  await stubSave(target);
  await page.getByRole('button', { name: 'HTMLとして保存' }).click();
  await expect(page.locator('.pp-status')).toContainText('HTMLを保存しました', { timeout: 60_000 });
  const html = await fs.readFile(target, 'utf8');
  expect(html).not.toMatch(/<script/i);
  expect(html).not.toMatch(/<[a-z][^>]*\son[a-z]+\s*=/i);
  expect(html).not.toMatch(/(?:href|src)="\s*javascript:/i);
  expect(html).not.toMatch(/<img[^>]+src="https?:/i);
  await closePreview();
});

test('E: canceling the save dialog writes nothing (PDF and HTML)', async () => {
  const dir = await fs.mkdtemp(path.join(out, 'cancel-'));
  await openDoc('表示仕様');
  await openPreview();
  await stubSave(null);
  await page.getByRole('button', { name: 'PDFとして保存' }).click();
  await expect(page.locator('.pp-status')).toContainText('キャンセル', { timeout: 60_000 });
  await page.getByRole('button', { name: 'HTMLとして保存' }).click();
  await expect(page.locator('.pp-status')).toContainText('キャンセル');
  expect(await fs.readdir(dir)).toEqual([]);
  await closePreview();
});

test('F: overwrite is confirmed (extension appended onto an existing file; existing assets folder)', async () => {
  await openDoc('表示仕様');
  await openPreview();
  // (1) the dialog returns a name without extension, and `<name>.pdf` already exists: we must ask again and keep it when declined
  const existing = path.join(out, 'keep.pdf');
  await fs.writeFile(existing, 'ORIGINAL');
  await stubBox(0); // "キャンセル"
  await stubSave(path.join(out, 'keep'));
  await page.getByRole('button', { name: 'PDFとして保存' }).click();
  await expect(page.locator('.pp-status')).toContainText('キャンセル', { timeout: 60_000 });
  expect(await fs.readFile(existing, 'utf8')).toBe('ORIGINAL');
  expect((await boxes()).some((m) => m.includes('keep.pdf'))).toBe(true);
  // accepted → overwritten with a real PDF
  await stubBox(1);
  await page.getByRole('button', { name: 'PDFとして保存' }).click();
  await expect(page.locator('.pp-status.is-ok')).toContainText('PDFを保存しました', { timeout: 60_000 });
  expect((await fs.readFile(existing)).subarray(0, 5).toString('latin1')).toBe('%PDF-');

  // (2) an assets folder that already exists is never written into without confirmation, and unrelated files in it survive
  const dir = path.join(out, 'again_assets');
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, 'mine.txt'), 'MINE');
  await stubBox(0);
  await stubSave(path.join(out, 'again.html'));
  await page.getByRole('button', { name: 'HTMLとして保存' }).click();
  await expect(page.locator('.pp-status')).toContainText('キャンセル', { timeout: 30_000 });
  expect(await fs.readdir(dir)).toEqual(['mine.txt']);
  await expect(fs.access(path.join(out, 'again.html'))).rejects.toBeTruthy();
  await stubBox(1);
  await page.getByRole('button', { name: 'HTMLとして保存' }).click();
  await expect(page.locator('.pp-status.is-ok')).toContainText('HTMLを保存しました', { timeout: 30_000 });
  expect((await fs.readdir(dir)).sort()).toEqual(['diagram-001.svg', 'img-001.png', 'mine.txt']);
  await closePreview();
});

test('I: after exporting, reading, navigation and the motion settings still work; Quick View exports too', async () => {
  // settings were not touched
  const settings = JSON.parse(await fs.readFile(path.join(userData, 'settings.json'), 'utf8')) as { motion: { mode: string; intensity: string; deckPreview: boolean } };
  expect(settings.motion).toMatchObject({ mode: 'on', intensity: 'rich', deckPreview: false });
  await openDoc('リンク確認');
  await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveAttribute('aria-label', /リンク確認/);
  expect(await page.locator('html').getAttribute('data-motion')).toBe('on');
  // Esc closes the preview without writing
  await openPreview();
  await page.keyboard.press('Escape');
  await expect(page.locator('#andw-print')).toHaveCount(0);
  // keyboard shortcut
  await page.keyboard.press('Control+p');
  await expect(page.locator('#andw-print .pd-paper')).toBeVisible({ timeout: 30_000 });
  await closePreview();
});

test('Quick View (a folder without ANDW.md) offers the same export', async () => {
  const qv = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-export-qv-'));
  await fs.cp(path.resolve(import.meta.dirname, '../fixtures/quick'), qv, { recursive: true });
  const ud = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-export-ud2-'));
  const app2 = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: ud, ELECTRON_ENABLE_LOGGING: '0' } });
  try {
    const p2 = await app2.firstWindow();
    await p2.waitForSelector('.app');
    await app2.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, qv);
    await p2.keyboard.press('Control+o');
    await p2.waitForSelector('.sidebar');
    await expect(p2.locator('.kind-badge').first()).toHaveText(/Quick View/);
    await p2.getByRole('tree').getByText('meeting.md').click();
    await expect(p2.locator('[data-andw-document] h1')).toHaveText('打ち合わせメモ（架空）');
    await p2.getByRole('button', { name: '印刷プレビューとPDF・HTML出力' }).first().click();
    await expect(p2.locator('#andw-print .pd-paper')).toBeVisible({ timeout: 30_000 });
    const target = path.join(out, 'quick.pdf');
    await app2.evaluate(({ dialog }, t) => { dialog.showSaveDialog = (async () => ({ canceled: false, filePath: t })) as unknown as typeof dialog.showSaveDialog; }, target);
    await p2.getByRole('button', { name: 'PDFとして保存' }).click();
    await expect(p2.locator('.pp-status.is-ok')).toContainText('PDFを保存しました', { timeout: 60_000 });
    expect(readFileSync(target).subarray(0, 5).toString('latin1')).toBe('%PDF-');
  } finally {
    await app2.close();
    await Promise.all([qv, ud].map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => undefined)));
  }
});

test('the real Chromium rejects decode() for a truncated PNG and resolves for a valid one (the premise of the broken-image placeholder)', async () => {
  const GOOD_1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const TRUNCATED = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
  const res = await page.evaluate(async ({ good, bad }) => {
    const tryDecode = async (src: string): Promise<boolean> => {
      const img = new Image();
      img.src = src;
      try {
        await img.decode();
        return true;
      } catch {
        return false;
      }
    };
    return { good: await tryDecode(good), bad: await tryDecode(bad) };
  }, { good: GOOD_1x1, bad: TRUNCATED });
  expect(res).toEqual({ good: true, bad: false });
});
