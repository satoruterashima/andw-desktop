/**
 * PDF output boundary verification: a multi-page table of contents, extreme cover content and — above all — the PDF's own
 * internal link annotations and destinations, read back from the real PDF structure with PyMuPDF (tests/tools/pdf_inspect.py).
 * HTML hrefs alone are not accepted as proof: a link whose destination is missing from the PDF looks fine in the HTML and is dead in a viewer.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.resolve(ROOT, 'test-results', 'pdf-boundary-e2e');
const EVIDENCE = path.resolve(ROOT, 'test-results', 'evidence', 'p1-02');
const TOP_MARGIN_PT = 50.4; // 0.7in page top margin: Chromium writes link destinations without it (a constant offset, see the evidence note)
test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

interface PdfLink { from: number; ok: boolean; kind: number | null; text?: string; to_page?: number; to_y_top?: number; label_ys?: number[]; name?: string | null }
interface PdfPage { w: number; h: number; text: string; bbox: [number, number, number, number] }
interface Inspect { pages: PdfPage[]; links: PdfLink[] }

let app: ElectronApplication;
let page: Page;
let work: string;
let out: string;
let userData: string;

const inspect = (file: string): Inspect => {
  const r = spawnSync('python', [path.join(ROOT, 'tests', 'tools', 'pdf_inspect.py'), file], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('pdf_inspect failed (PyMuPDF required): ' + r.stderr.slice(0, 400));
  return JSON.parse(r.stdout) as Inspect;
};
const body = (p: PdfPage) => p.text.replace(/\n?\d+ \/ \d+\s*$/, '').trim(); // page text without the "n / N" footer
const compact = (s: string) => s.replace(/\s+/g, '');

const N = 70;
const sections = Array.from({ length: N }, (_, i) => '## 第' + (i + 1) + '章 要件見出し' + (i + 1) + '\n\n本文' + (i + 1) + 'の段落。これは長文確認用の日本語です。要件と設計の説明が続きます。\n\n### ' + (i + 1) + '.1 補足項目' + (i + 1) + '\n\n補足' + (i + 1) + 'の段落。').join('\n\n');
const MANY = '# 多数の見出しを持つ提出資料\n\n導入段落です。ここから本文が始まります。\n\n' + sections + '\n';

const LONG_TITLE = '極めて長い題名の提出用要件定義書'.repeat(9) + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' + '0123456789'.repeat(6);
const LONG_PROJECT = '非常に長い名前の案件を表す文字列であるProject名'.repeat(3);
const DIR = 'とても長いディレクトリ名その';
const LONG_REL = ['docs', ...[1, 2, 3, 4, 5].map((i) => DIR + i)].join('/') + '/' + '長いファイル名の要件定義書'.repeat(3) + '.md';
const LONG_DOC = '# ' + LONG_TITLE + '\n\n長い題名の文書の本文。\n\n## 節\n\n内容。\n\n## 次の節\n\n内容。\n';

const ANCHOR = '# アンカー確認\n\n導入。 [目的へ](#目的) 脚注[^1]\n\n## 概要\n\n本文。\n\n## 目的\n\n目的の本文。\n\n[^1]: 脚注の本文です\n';

async function stubSave(target: string): Promise<void> {
  await app.evaluate(({ dialog }, t) => { dialog.showSaveDialog = (async () => ({ canceled: false, filePath: t })) as unknown as typeof dialog.showSaveDialog; }, target);
}
async function openDoc(label: string): Promise<void> {
  await page.locator('.nav-item', { hasText: label }).first().click();
  await expect(page.locator('article.doc-sheet:not(.is-leaving) h1').first()).toBeVisible();
}
async function preview(opts: { landscape: boolean; cover: boolean; toc: boolean }): Promise<void> {
  await page.keyboard.press('Control+p');
  await expect(page.locator('#andw-print .pd-paper')).toBeVisible({ timeout: 30_000 });
  if (opts.landscape) await page.getByRole('radio', { name: 'A4横' }).check();
  if (opts.cover) await page.getByRole('checkbox', { name: '表紙' }).check();
  if (opts.toc) await page.getByRole('checkbox', { name: /目次/ }).check();
}
async function savePdf(name: string): Promise<string> {
  const target = path.join(out, name);
  await stubSave(target);
  await page.getByRole('button', { name: 'PDFとして保存' }).click();
  await expect(page.locator('.pp-status.is-ok')).toContainText('PDFを保存しました', { timeout: 120_000 });
  await fs.copyFile(target, path.join(OUT, name)).catch(() => undefined);
  return target;
}
async function close(): Promise<void> {
  await page.getByRole('button', { name: '印刷プレビューを閉じる' }).click();
  await expect(page.locator('#andw-print')).toHaveCount(0);
}

test('preview TOC navigation stays inside the portal and does not move the reader', async () => {
  await openDoc('アンカー確認');
  const readerBefore = await page.locator('.canvas').evaluate((element) => { element.scrollTop = 37; return element.scrollTop; });
  await preview({ landscape: false, cover: false, toc: true });
  const previewScroll = page.locator('#andw-print .pp-scroll');
  const before = await previewScroll.evaluate((element) => element.scrollTop);
  await page.locator('#andw-print').getByRole('link', { name: '目的', exact: true }).click();
  await expect.poll(() => previewScroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(before);
  expect(await page.locator('.canvas').evaluate((element) => element.scrollTop)).toBe(readerBefore);
  await close();
});

test.beforeAll(async () => {
  await fs.mkdir(OUT, { recursive: true });
  await fs.mkdir(EVIDENCE, { recursive: true });
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-pdfb-'));
  const files: Record<string, string> = {
    'ANDW.md': '---\nandw_version: 1\ntype: project\nid: pdfb\nname: ' + LONG_PROJECT + '\ndocuments:\n  - { id: many, role: requirements, path: docs/many.md }\n  - { id: long, role: requirements, path: ' + LONG_REL + ' }\n  - { id: anc, role: manual, path: docs/anchors.md }\n---\n# x\n',
    'docs/many.md': MANY,
    [LONG_REL]: LONG_DOC,
    'docs/anchors.md': ANCHOR,
  };
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(work, rel)), { recursive: true });
    await fs.writeFile(path.join(work, rel), text, 'utf8');
  }
  out = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-pdfb-out-'));
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-pdfb-ud-'));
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

for (const landscape of [false, true]) {
  const tag = landscape ? 'landscape' : 'portrait';

  test('1/3 [' + tag + '] a table of contents longer than one page: page breaks, body start, and every PDF link destination', async () => {
    await openDoc('多数の見出し');
    await preview({ landscape, cover: true, toc: true });
    const file = await savePdf('many-' + tag + '.pdf');
    const info = inspect(file);
    const pages = info.pages;
    const bodyStart = pages.findIndex((p) => p.text.includes('導入段落です'));
    expect(bodyStart, 'body start page').toBeGreaterThan(2); // cover (0) + at least 2 toc pages
    const tocPages = bodyStart - 1;
    expect(tocPages).toBeGreaterThanOrEqual(2);
    // cover -> toc -> body, each on its own page, with no blank page anywhere
    expect(body(pages[0]!)).toContain('多数の見出しを持つ提出資料');
    expect(body(pages[0]!)).not.toContain('目次');
    expect(body(pages[1]!)).toMatch(/^目次/);
    for (let i = 1; i <= tocPages; i++) { expect(body(pages[i]!)).toContain('第'); expect(body(pages[i]!)).not.toContain('導入段落'); }
    expect(body(pages[bodyStart]!).startsWith('多数の見出しを持つ提出資料')).toBe(true); // the body starts at the top of a fresh page
    pages.forEach((p, i) => expect(body(p).length, 'page ' + (i + 1) + ' is blank').toBeGreaterThan(0));
    const expectW = landscape ? 842 : 595;
    pages.forEach((p) => expect(Math.abs(p.w - expectW)).toBeLessThanOrEqual(2));
    // every toc entry (N chapters + N sub-sections) is present in the toc pages
    const tocText = compact(pages.slice(1, bodyStart).map(body).join('\n'));
    for (let i = 1; i <= N; i++) { expect(tocText).toContain(compact('第' + i + '章要件見出し' + i)); expect(tocText).toContain(compact(i + '.1補足項目' + i)); }

    // PDF link annotations: one per toc entry, each a resolvable destination on the page that really holds the heading, at the heading's position
    const links = info.links.filter((l) => l.from >= 1 && l.from <= tocPages);
    expect(links.length).toBe(N * 2);
    expect(links.every((l) => l.ok), JSON.stringify(links.filter((l) => !l.ok).slice(0, 3))).toBe(true);
    let last = -1;
    for (const l of links) {
      expect(l.to_page!, l.text + ' lands in the body').toBeGreaterThanOrEqual(bodyStart);
      expect(l.label_ys!.length, l.text + ' is found as a heading line on its destination page').toBeGreaterThan(0);
      const nearest = Math.min(...l.label_ys!.map((y) => Math.abs(l.to_y_top! + TOP_MARGIN_PT - y)));
      expect(nearest, l.text + ': destination y vs heading y').toBeLessThanOrEqual(8);
      const pos = l.to_page! * 10000 + l.to_y_top!;
      expect(pos, 'destinations follow document order').toBeGreaterThan(last);
      last = pos;
    }
    const sample = links.filter((_, i) => i % 20 === 0).map((l) => ({ toc: l.text, fromPage: l.from + 1, toPage: l.to_page! + 1, destYTop: l.to_y_top, headingY: l.label_ys }));
    await fs.writeFile(path.join(EVIDENCE, 'links-many-' + tag + '.json'), JSON.stringify({ pages: pages.length, tocPages, bodyStartPage: bodyStart + 1, links: links.length, sample }, null, 1));
    await close();
  });

  test('2/3 [' + tag + '] extreme title / path / project name: the cover stays on one page, inside the sheet, with no blank page', async () => {
    await openDoc('極めて長い題名');
    await preview({ landscape, cover: true, toc: true });
    const { pages } = inspect(await savePdf('extreme-' + tag + '.pdf'));
    const cover = pages[0]!;
    for (const needle of [LONG_TITLE, LONG_PROJECT, LONG_REL]) expect(compact(cover.text), needle.slice(0, 20)).toContain(compact(needle));
    expect(cover.text).toContain('更新日時'); // the last fact is still on the cover page, not pushed onto a second page
    expect(cover.bbox[0]).toBeGreaterThanOrEqual(0);
    expect(cover.bbox[2]).toBeLessThanOrEqual(cover.w);
    expect(cover.bbox[3]).toBeLessThanOrEqual(cover.h);
    expect(body(pages[1]!)).toMatch(/^目次/); // the page after the cover is the toc, not a spill-over / blank page
    pages.forEach((p, i) => { expect(body(p).length, 'page ' + (i + 1) + ' is blank').toBeGreaterThan(0); expect(p.bbox[2], 'page ' + (i + 1) + ' right edge').toBeLessThanOrEqual(p.w); });
    await fs.writeFile(path.join(EVIDENCE, 'cover-extreme-' + tag + '.json'), JSON.stringify({ pages: pages.length, coverBBox: cover.bbox, pageSize: [cover.w, cover.h] }, null, 1));
    await close();

    // cover without a toc: the body follows directly (no blank page between)
    await openDoc('極めて長い題名');
    await preview({ landscape, cover: true, toc: false });
    const plain = inspect(await savePdf('extreme-cover-only-' + tag + '.pdf'));
    expect(compact(plain.pages[0]!.text)).toContain(compact(LONG_TITLE));
    expect(compact(body(plain.pages[1]!))).toContain(compact('長い題名の文書の本文'));
    plain.pages.forEach((p, i) => expect(body(p).length, 'page ' + (i + 1) + ' is blank').toBeGreaterThan(0));
    await close();
  });
}

test('3/3 in-document links and footnotes also resolve to real destinations in the PDF (cover + toc, portrait)', async () => {
  await openDoc('アンカー確認');
  await preview({ landscape: false, cover: true, toc: true });
  const info = inspect(await savePdf('anchors.pdf'));
  const bodyStart = info.pages.findIndex((p) => p.text.includes('導入。'));
  expect(bodyStart).toBeGreaterThanOrEqual(2);
  expect(info.links.length).toBeGreaterThanOrEqual(4); // 2 toc entries + the body anchor + the footnote reference
  expect(info.links.every((l) => l.ok), JSON.stringify(info.links.filter((l) => !l.ok))).toBe(true);
  const target = info.links.find((l) => l.text === '目的へ')!;
  expect(target.ok).toBe(true);
  expect(info.pages[target.to_page!]!.text).toContain('目的の本文');
  const fn = info.links.find((l) => l.from === bodyStart && l.text !== '目的へ')!;
  expect(info.pages[fn.to_page!]!.text).toContain('脚注の本文です');
  await close();
});

// ---- In-preview link navigation + HTML export stays prefix-free -------------------------------------------------

async function hashTree(dir: string): Promise<Record<string, string>> {
  const { createHash } = await import('node:crypto');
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

test('preview: toc, in-document link, footnote and keyboard navigation scroll only the preview; no hash / history / reader change; missing targets are inert', async () => {
  const errors: string[] = [];
  const onError = (e: Error) => errors.push(e.message);
  page.on('pageerror', onError);
  const before = await hashTree(work);
  await openDoc('アンカー確認');
  const readerTop = await page.locator('.canvas').evaluate((el) => { (el as HTMLElement).scrollTop = 41; return (el as HTMLElement).scrollTop; });
  const nav0 = await page.evaluate(() => ({ hash: location.hash, href: location.href, len: history.length }));
  await preview({ landscape: false, cover: false, toc: true });
  const scroller = page.locator('#andw-print .pp-scroll');
  const top = () => scroller.evaluate((el) => el.scrollTop);
  const reset = () => scroller.evaluate((el) => { el.scrollTop = 0; });
  const active = () => page.evaluate(() => document.activeElement?.id ?? '');

  // toc entry (Japanese id) -> the real heading inside the preview
  await reset();
  await page.locator('#andw-print .pd-toc').getByRole('link', { name: '目的', exact: true }).click();
  await expect.poll(top).toBeGreaterThan(0);
  expect(await active()).toBe('pdf-目的');
  // in-document body link
  await reset();
  await page.locator('#andw-print .pd-paper p').getByRole('link', { name: '目的へ' }).click();
  await expect.poll(top).toBeGreaterThan(0);
  expect(await active()).toBe('pdf-目的');
  // footnote reference -> the footnote
  await reset();
  await page.locator('#andw-print sup.pd-fn-ref a').click();
  await expect.poll(top).toBeGreaterThan(0);
  expect(await active()).toBe('pdf-fn-1');
  // keyboard only: focus the toc link and press Enter
  await reset();
  await page.locator('#andw-print .pd-toc').getByRole('link', { name: '概要', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => active()).toBe('pdf-概要');
  // a fragment with no target neither scrolls, throws nor navigates
  await page.waitForTimeout(600); // let the previous smooth scroll finish
  await reset();
  await page.locator('#andw-print .pd-paper').evaluate((el) => { const a = document.createElement('a'); a.href = '#nope'; a.id = 'dead-link'; a.textContent = 'dead'; el.prepend(a); });
  await page.locator('#dead-link').dispatchEvent('click'); // dispatchEvent: Playwright's own click would scroll the link into view
  await page.waitForTimeout(300);
  expect(await top()).toBe(0);

  // nothing leaked to the page behind
  expect(await page.evaluate(() => ({ hash: location.hash, href: location.href, len: history.length }))).toEqual(nav0);
  expect(await page.locator('.canvas').evaluate((el) => (el as HTMLElement).scrollTop)).toBe(readerTop);
  expect(errors).toEqual([]);
  await close();
  // closing leaves no preview ids / focus targets behind and the reader is as it was
  expect(await page.evaluate(() => document.querySelectorAll('[id^="pdf-"]').length)).toBe(0);
  expect(await page.locator('.canvas').evaluate((el) => (el as HTMLElement).scrollTop)).toBe(readerTop);
  expect(await hashTree(work)).toEqual(before);
  page.off('pageerror', onError);
});

test('HTML export: no pdf- prefix, no cover / toc / orientation, internal links still resolve; cancel writes nothing', async () => {
  const before = await hashTree(work);
  await openDoc('アンカー確認');
  await preview({ landscape: true, cover: true, toc: true });
  const html = path.join(out, 'anchors.html');
  await stubSave(html);
  await page.getByRole('button', { name: 'HTMLとして保存' }).click();
  await expect(page.locator('.pp-status.is-ok')).toContainText('HTMLを保存しました', { timeout: 60_000 });
  const text = await fs.readFile(html, 'utf8');
  expect(text).not.toMatch(/\bid="pdf-/);
  expect(text).not.toMatch(/href="#pdf-/);
  expect(text).not.toContain('<section class="pd-cover"');
  expect(text).not.toContain('<nav class="pd-toc"');
  expect(text).not.toContain('pd-root pd-landscape');
  const ids = new Set([...text.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const hrefs = [...text.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]!);
  expect(hrefs.length).toBeGreaterThanOrEqual(2); // 目的へ + the footnote reference
  for (const h of hrefs) expect(ids.has(h), 'href #' + h + ' has a target').toBe(true);

  const canceled = path.join(out, 'canceled.pdf');
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = (async () => ({ canceled: true, filePath: '' })) as unknown as typeof dialog.showSaveDialog; });
  await page.getByRole('button', { name: 'PDFとして保存' }).click();
  await expect(page.locator('.pp-status.is-warn')).toContainText('キャンセル', { timeout: 60_000 });
  expect(await fs.access(canceled).then(() => true, () => false)).toBe(false);
  await close();
  expect(await hashTree(work)).toEqual(before);
});
