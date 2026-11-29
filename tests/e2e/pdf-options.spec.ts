/**
 * PDF output options (A4 portrait / landscape, cover page, printed table of contents) in the real Electron app.
 * The native save dialog is stubbed in the main process; printToPDF, file writing and the Mermaid sandbox are real.
 * The produced PDFs are read back: page boxes (MediaBox), page count and text (pdftotext) are checked.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SHOWCASE = path.resolve(import.meta.dirname, '../fixtures/showcase');
const OUT = path.resolve(ROOT, 'test-results', 'pdf-options-e2e');
const EVIDENCE = path.resolve(ROOT, 'test-results', 'evidence', 'p1-02');
test.describe.configure({ mode: 'serial' });
test.setTimeout(150_000);

let app: ElectronApplication;
let page: Page;
let work: string;
let quick: string;
let out: string;
let userData: string;
const nav = (t: string) => page.locator('.nav-item', { hasText: t }).first();

const filler = (n: number) => Array.from({ length: n }, (_, i) => `段落${i + 1}。これは長文確認用の本文で、複数ページに渡るように十分な長さの日本語を並べています。要件と設計の説明が続きます。`).join('\n\n');

const FULL = `# 提出用要件定義書

${filler(3)}

## 概要

概要の本文です。 [目的へ](#目的)

### 背景

背景の説明。

## 目的

目的の本文。

| 項目 | 内容 | 備考 |
|---|---|---|
| FR-01 | ログインできる | 横向きでも表が欠落しない確認用のやや長い備考文です。横幅の広い表がA4横の紙面内に収まることを確認します。 |
| FR-02 | 履歴を見られる | - |

\`\`\`ts
const veryLongLine = "コードの内容は無言で削除されない: " + "x".repeat(60);
\`\`\`

\`\`\`mermaid
flowchart LR
  A[クライアント] --> B[サーバー] --> C[データベース]
\`\`\`

![構成図](images/diagram.png)

## 詳細

${filler(30)}

### 末尾の節

最後の本文。
`;

const FILES: Record<string, string> = {
  'ANDW.md': `---
andw_version: 1
type: project
id: p102
name: 提出案件
documents:
  - { id: req, role: requirements, path: docs/req.md }
  - { id: flat, role: manual, path: docs/flat.md }
---
# 提出案件
`,
  'docs/req.md': FULL,
  'docs/flat.md': '# 見出しだけの文書\n\n本文だけで、下位の見出しはありません。\n',
};

function pdf(file: string): { text: string; pages: number; boxes: [number, number][]; links: number; bytes: Buffer } {
  const bytes = readFileSync(file);
  const text = spawnSync('pdftotext', ['-layout', '-enc', 'UTF-8', file, '-'], { encoding: 'utf8' });
  if (text.error) throw new Error('pdftotext is required: ' + text.error.message);
  const raw = bytes.toString('latin1');
  const pages = (raw.match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  const boxes = [...raw.matchAll(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g)].map((m) => [Math.round(Number(m[1])), Math.round(Number(m[2]))] as [number, number]);
  const links = (raw.match(/\/Subtype\s*\/Link/g) ?? []).length;
  return { text: text.stdout, pages, boxes, links, bytes };
}
const pageTexts = (file: string): string[] => pdf(file).text.split('\f');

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

async function stubSave(target: string | null): Promise<void> {
  await app.evaluate(({ dialog }, t) => {
    (globalThis as unknown as { __saveCalls: number }).__saveCalls = ((globalThis as unknown as { __saveCalls?: number }).__saveCalls ?? 0) + 1;
    dialog.showSaveDialog = (async () => (t ? { canceled: false, filePath: t } : { canceled: true, filePath: '' })) as unknown as typeof dialog.showSaveDialog;
  }, target);
}
async function openFolder(dir: string): Promise<void> {
  await app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, dir);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
}
async function openDoc(title: string): Promise<void> {
  await nav(title).click();
  await expect(page.locator('article.doc-sheet:not(.is-leaving) h1').first()).toBeVisible();
}
async function openPreview(): Promise<void> {
  await page.keyboard.press('Control+p');
  await expect(page.locator('#andw-print .pd-paper')).toBeVisible({ timeout: 30_000 });
}
async function closePreview(): Promise<void> {
  await page.getByRole('button', { name: '印刷プレビューを閉じる' }).click();
  await expect(page.locator('#andw-print')).toHaveCount(0);
}
async function save(name: string): Promise<string> {
  const target = path.join(out, name);
  await stubSave(target);
  await page.getByRole('button', { name: 'PDFとして保存' }).click();
  await expect(page.locator('.pp-status.is-ok')).toContainText('PDFを保存しました', { timeout: 90_000 });
  await fs.copyFile(target, path.join(OUT, name)).catch(() => undefined);
  return target;
}
const orient = (v: '縦' | '横') => page.getByRole('radio', { name: `A4${v}` });

test.beforeAll(async () => {
  await fs.mkdir(OUT, { recursive: true });
  await fs.mkdir(EVIDENCE, { recursive: true });
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-pdfopt-src-'));
  for (const [rel, body] of Object.entries(FILES)) {
    await fs.mkdir(path.dirname(path.join(work, rel)), { recursive: true });
    await fs.writeFile(path.join(work, rel), body, 'utf8');
  }
  await fs.mkdir(path.join(work, 'docs', 'images'), { recursive: true });
  await fs.copyFile(path.join(SHOWCASE, 'docs', 'images', 'diagram.png'), path.join(work, 'docs', 'images', 'diagram.png'));
  quick = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-pdfopt-quick-'));
  await fs.writeFile(path.join(quick, 'メモ.md'), `# 打合せメモ\n\n## 議題\n\n本文です。\n\n## 決定事項\n\n- 決定\n`, 'utf8');
  out = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-pdfopt-out-'));
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-pdfopt-ud-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ motion: { mode: 'on', intensity: 'rich', deckPreview: false } }), 'utf8');
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFolder(work);
});
test.afterAll(async () => {
  await app?.close();
  await Promise.all([work, quick, out, userData].map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => undefined)));
});

test('A/6: defaults reproduce the plain A4 portrait PDF (no cover, no table of contents)', async () => {
  const before = await hashTree(work);
  await openDoc('提出用要件定義書');
  await openPreview();
  await expect(orient('縦')).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '表紙' })).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: /目次/ })).not.toBeChecked();
  await expect(page.locator('#andw-print .pd-cover, #andw-print .pd-toc')).toHaveCount(0);
  const file = await save('portrait-plain.pdf');
  const info = pdf(file);
  expect(info.boxes.every(([w, h]) => Math.abs(w - 595) <= 2 && Math.abs(h - 842) <= 2), JSON.stringify(info.boxes)).toBe(true);
  expect(info.pages).toBeGreaterThanOrEqual(3);
  expect(pageTexts(file)[0]).toContain('提出用要件定義書'); // the body starts on page 1
  expect(info.text).not.toContain('表紙');
  expect(info.text).not.toMatch(/^\s*目次\s*$/m);
  await closePreview();
  expect(await hashTree(work)).toEqual(before);
});

test('C/D/E: cover + table of contents + body, in that order, with real facts only', async () => {
  await openDoc('提出用要件定義書');
  await openPreview();
  await page.getByRole('checkbox', { name: '表紙' }).check();
  await page.getByRole('checkbox', { name: /目次/ }).check();
  const paper = page.locator('#andw-print .pd-paper');
  // the preview reflects the choice immediately, in the order cover → toc → body
  await expect(paper.locator('.pd-cover')).toBeVisible();
  await expect(paper.locator('.pd-toc')).toBeVisible();
  const order = await paper.locator('.pd-root > *').evaluateAll((els) => els.map((e) => e.className.split(' ')[0] || e.tagName));
  expect(order.slice(0, 2)).toEqual(['pd-cover', 'pd-toc']);
  await expect(paper.locator('.pd-cover')).toContainText('要件定義書'); // role label
  await expect(paper.locator('.pd-cover')).toContainText('提出案件'); // Project name
  await expect(paper.locator('.pd-cover')).toContainText('docs/req.md');
  await expect(paper.locator('.pd-cover')).toContainText('更新日時');
  // nothing invented: no author / version rows
  await expect(paper.locator('.pd-cover')).not.toContainText(/作成者|作者|バージョン|Version/);
  // toc lists H2/H3 of the outline (the single H1 is the title), with hierarchy and in-document links
  const items = await paper.locator('.pd-toc li').allTextContents();
  expect(items).toEqual(['概要', '背景', '目的', '詳細', '末尾の節']);
  const classes = await paper.locator('.pd-toc li').evaluateAll((els) => els.map((e) => e.className));
  expect(classes).toEqual(['pd-toc-l0', 'pd-toc-l1', 'pd-toc-l0', 'pd-toc-l0', 'pd-toc-l1']);
  const hrefs = await paper.locator('.pd-toc a').evaluateAll((els) => els.map((e) => e.getAttribute('href')!.slice(1)));
  for (const id of hrefs) await expect(paper.locator(`[id="${id}"]`)).toHaveCount(1); // every link targets a real heading id

  await paper.locator('.pd-cover').screenshot({ path: path.join(EVIDENCE, 'portrait-cover.png') });
  await paper.locator('.pd-toc').screenshot({ path: path.join(EVIDENCE, 'portrait-toc.png') });
  const file = await save('portrait-cover-toc.pdf');
  const info = pdf(file);
  const pages = pageTexts(file);
  expect(pages[0]).toContain('提出用要件定義書');
  expect(pages[0]).toContain('提出案件');
  expect(pages[0]).not.toContain('概要の本文です'); // the cover page holds only the cover
  expect(pages[1]).toContain('目次');
  for (const h of ['概要', '背景', '目的', '詳細', '末尾の節']) expect(pages[1]).toContain(h);
  expect(pages[1]).not.toContain('概要の本文です');
  expect(pages[2]).toContain('段落1。'); // the body starts after the toc
  expect(info.text.indexOf('目次')).toBeLessThan(info.text.indexOf('概要の本文です'));
  expect(info.links).toBeGreaterThan(0); // in-PDF links exist (toc entries / the in-document link)
  expect(info.pages).toBeGreaterThanOrEqual(5);
  await closePreview();
});

test('B/F/G: landscape A4 keeps Japanese, table, code, Mermaid and the local image on the page, and every page of a long body', async () => {
  await openDoc('提出用要件定義書');
  await openPreview();
  await orient('横').check();
  await expect(page.locator('#andw-print .pd-paper')).toHaveAttribute('data-orientation', 'landscape');
  const width = await page.locator('#andw-print .pd-paper').evaluate((el) => el.getBoundingClientRect().width);
  expect(width).toBeGreaterThan(1000); // 297mm wide sheet
  await page.getByRole('checkbox', { name: '表紙' }).check();
  await page.getByRole('checkbox', { name: /目次/ }).check();
  await page.locator('#andw-print .pd-landscape .pd-cover').screenshot({ path: path.join(EVIDENCE, 'landscape-cover.png') });
  await page.locator('#andw-print .pd-landscape .pd-table').scrollIntoViewIfNeeded();
  await page.locator('#andw-print .pd-landscape .pd-table').screenshot({ path: path.join(EVIDENCE, 'landscape-table.png') });
  const file = await save('landscape-full.pdf');
  const info = pdf(file);
  expect(info.boxes.length).toBeGreaterThan(0);
  expect(info.boxes.every(([w, h]) => Math.abs(w - 842) <= 2 && Math.abs(h - 595) <= 2), JSON.stringify(info.boxes)).toBe(true);
  for (const needle of ['提出用要件定義書', 'ログインできる', '履歴を見られる', '無言で削除されない', '末尾の節', '最後の本文', 'クライアント', 'データベース']) expect(info.text, needle).toContain(needle);
  // the long body is complete: first and last numbered paragraphs both present
  expect(info.text).toContain('段落30。');
  expect(info.pages).toBeGreaterThanOrEqual(5);
  const first = pageTexts(file)[0];
  expect(first).toContain('提出用要件定義書');
  // wide table / code must not be cut off on the right: the long remark text is complete
  expect(info.text.replace(/\s+/g, '')).toContain('横幅の広い表がA4横の紙面内に収まることを確認します');
  await closePreview();
});

test('H: Quick View (no project, no role) prints a cover without invented facts; flat document has no empty toc', async () => {
  await openFolder(quick);
  await page.getByRole('tree').getByText('メモ.md').click();
  await expect(page.locator('article.doc-sheet:not(.is-leaving) h1').first()).toBeVisible();
  await openPreview();
  await page.getByRole('checkbox', { name: '表紙' }).check();
  await page.getByRole('checkbox', { name: /目次/ }).check();
  const cover = page.locator('#andw-print .pd-cover');
  await expect(cover).toBeVisible();
  await expect(cover).toContainText('打合せメモ');
  await expect(cover).not.toContainText('Project');
  await expect(cover).not.toContainText('文書種別');
  const file = await save('quick-cover-toc.pdf');
  const pages = pageTexts(file);
  expect(pages[0]).toContain('打合せメモ');
  expect(pages[1]).toContain('目次');
  expect(pages[1]).toContain('議題');
  await closePreview();

  // project with a single-H1 document: toc requested but there are no headings → no empty toc page
  await openFolder(work);
  await openDoc('見出しだけの文書');
  await openPreview();
  await expect(page.getByRole('checkbox', { name: /目次/ })).toBeEnabled();
  await page.getByRole('checkbox', { name: /目次/ }).check();
  await page.getByRole('checkbox', { name: '表紙' }).check();
  await expect(page.locator('#andw-print .pd-toc')).toHaveCount(0);
  const flat = await save('flat-cover.pdf');
  const flatPages = pageTexts(flat);
  expect(flat && pdf(flat).pages).toBe(2); // cover + body, no empty toc page
  expect(flatPages[1]).toContain('本文だけで');
  expect(pdf(flat).text).not.toMatch(/^\s*目次\s*$/m);
  await closePreview();
});

test('J/I: static HTML never carries the cover or the toc; canceling the save leaves no file and the source untouched', async () => {
  const before = await hashTree(work);
  await openDoc('提出用要件定義書');
  await openPreview();
  await page.getByRole('checkbox', { name: '表紙' }).check();
  await page.getByRole('checkbox', { name: /目次/ }).check();
  await orient('横').check();
  const html = path.join(out, 'req.html');
  await stubSave(html);
  await page.getByRole('button', { name: 'HTMLとして保存' }).click();
  await expect(page.locator('.pp-status.is-ok')).toContainText('HTMLを保存しました', { timeout: 60_000 });
  const text = await fs.readFile(html, 'utf8');
  expect(text).not.toContain('<section class="pd-cover"');
  expect(text).not.toContain('<nav class="pd-toc"');
  expect(text).not.toContain('pd-root pd-landscape');
  expect(text).toContain('提出用要件定義書');

  const canceled = path.join(out, 'canceled.pdf');
  await stubSave(null);
  await page.getByRole('button', { name: 'PDFとして保存' }).click();
  await expect(page.locator('.pp-status.is-warn')).toContainText('キャンセル', { timeout: 60_000 });
  await expect.poll(() => fs.access(canceled).then(() => true, () => false)).toBe(false);
  expect((await fs.readdir(out)).filter((f) => f.endsWith('.pdf')).sort()).toEqual(['flat-cover.pdf', 'landscape-full.pdf', 'portrait-cover-toc.pdf', 'portrait-plain.pdf', 'quick-cover-toc.pdf']);
  await closePreview();
  expect(await hashTree(work)).toEqual(before);
});
