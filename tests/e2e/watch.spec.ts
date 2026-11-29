/**
 * Automatic reflection of external changes, in the real Electron app against a real temp folder that this test
 * edits from the outside (the way Claude Code / Codex / an editor would). The app itself must never write to the folder.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SRC = path.resolve(ROOT, 'tests/fixtures/showcase');
test.describe.configure({ mode: 'serial' });
test.setTimeout(90_000);

let app: ElectronApplication;
let page: Page;
let work: string;
let userData: string;
const nav = (t: string) => page.locator('.nav-item', { hasText: t }).first();
const article = () => page.locator('article.doc-sheet:not(.is-leaving)');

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
async function openFolder(app_: ElectronApplication, p: Page, dir: string): Promise<void> {
  await app_.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, dir);
  await p.keyboard.press('Control+o');
  await p.waitForSelector('.sidebar');
}
const spec = () => path.join(work, 'docs', 'specification.md');

test.beforeAll(async () => {
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-watch-src-'));
  await fs.cp(SRC, work, { recursive: true });
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-watch-ud-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ motion: { mode: 'on', intensity: 'rich', deckPreview: false } }), 'utf8');
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFolder(app, page, work);
});
test.afterAll(async () => {
  await app?.close();
  await Promise.all([work, userData].map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => undefined)));
});

test('I: the app itself never writes to the opened folder (nothing changes while it reads, selects, scrolls)', async () => {
  const before = await hashTree(work);
  const listing = async () => (await fs.readdir(work, { recursive: true })).sort();
  const names = await listing();
  await nav('表示仕様').click();
  await expect(article().locator('h1').first()).toBeVisible();
  await page.locator('.canvas').evaluate((el) => { el.scrollTop = 300; });
  await nav('長文要件定義書').click();
  await expect(article()).toHaveAttribute('aria-label', /長文/);
  await page.waitForTimeout(1500);
  expect(await hashTree(work)).toEqual(before);
  expect(await listing()).toEqual(names);
});

test('A: an external rewrite of the open document appears by itself; scroll, selection and the DOM node are kept', async () => {
  await nav('表示仕様').click();
  await expect(article().locator('h1').first()).toBeVisible();
  await page.waitForTimeout(2200); // let the entrance finish
  await page.locator('.canvas').evaluate((el) => { el.scrollTop = 400; });
  const top = await page.locator('.canvas').evaluate((el) => el.scrollTop);
  await article().evaluate((el) => el.setAttribute('data-keep', 'same-node'));
  await fs.appendFile(spec(), '\n\n## 外部から追記された節\n\nClaude Codeが書き足した段落です。\n');
  await expect(article().getByText('Claude Codeが書き足した段落です。')).toBeVisible({ timeout: 8000 });
  await expect(article()).toHaveAttribute('data-keep', 'same-node'); // swapped in place: no remount, no document-switch animation
  expect(await page.locator('.canvas').evaluate((el) => el.scrollTop)).toBe(top);
  await expect(nav('表示仕様')).toHaveClass(/is-active|active|selected/);
  expect(await page.locator('#andw-fx .fx-hero, #andw-fx-back .fx-shell').count()).toBe(0);
});

test('B: a new Markdown file appears in the sidebar (folder tree) without any manual reload', async () => {
  await fs.writeFile(path.join(work, 'docs', 'fresh-note.md'), '# 新着メモ\n\n外部で作成。\n');
  await page.getByRole('tab', { name: /フォルダ/ }).click();
  await expect(page.locator('.sidebar')).toContainText('fresh-note.md', { timeout: 8000 });
  await page.getByRole('tab', { name: /カテゴリ/ }).click();
});

test('C: rename and delete of the shown file: a clear state, the list follows, and nothing stale is passed off as current', async () => {
  await page.getByRole('tab', { name: /フォルダ/ }).click();
  await page.locator('.sidebar').getByText('fresh-note.md').first().click();
  await expect(article().locator('h1').first()).toContainText('新着メモ');
  await fs.rename(path.join(work, 'docs', 'fresh-note.md'), path.join(work, 'docs', 'renamed-note.md'));
  await expect(page.locator('.sidebar')).toContainText('renamed-note.md', { timeout: 8000 });
  await expect(page.locator('.sidebar')).not.toContainText('fresh-note.md');
  await expect(page.getByRole('alert').filter({ hasText: '文書を表示できません' })).toBeVisible({ timeout: 8000 });
  await expect(page.locator('.doc-sheet').first()).not.toContainText('外部で作成');
  await page.locator('.sidebar').getByText('renamed-note.md').first().click();
  await expect(article().locator('h1').first()).toContainText('新着メモ');
  await fs.rm(path.join(work, 'docs', 'renamed-note.md'));
  await expect(page.locator('.sidebar')).not.toContainText('renamed-note.md', { timeout: 8000 });
  await expect(page.getByRole('alert').filter({ hasText: '文書を表示できません' })).toBeVisible();
  await page.getByRole('tab', { name: /カテゴリ/ }).click();
});

test('K: renaming the DIRECTORY that contains the shown document: nothing stale is left on screen, the tree follows', async () => {
  const dir = path.join(work, 'docs', 'dir-before');
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, 'inside.md'), '# 階層内の文書\n\nディレクトリ改名前の本文\n');
  await page.getByRole('tab', { name: /フォルダ/ }).click();
  await expect(page.locator('.sidebar')).toContainText('dir-before', { timeout: 8000 });
  await page.locator('.sidebar').getByText('dir-before').first().click(); // expand the folder
  await page.locator('.sidebar').getByText('inside.md').first().click();
  await expect(article().locator('h1').first()).toContainText('階層内の文書');
  await fs.rename(dir, path.join(work, 'docs', 'dir-after'));
  // the old content is not passed off as current, and the user is told
  await expect(page.getByRole('alert').filter({ hasText: '文書を表示できません' })).toBeVisible({ timeout: 8000 });
  await expect(page.locator('.doc-sheet').first()).not.toContainText('ディレクトリ改名前の本文');
  await expect(page.locator('.sidebar')).toContainText('dir-after', { timeout: 8000 });
  await expect(page.locator('.sidebar')).not.toContainText('dir-before');
  // opening it at the new location works
  await page.locator('.sidebar').getByText('dir-after').first().click();
  await page.locator('.sidebar').getByText('inside.md').first().click();
  await expect(article().locator('h1').first()).toContainText('階層内の文書');
  await fs.rm(path.join(work, 'docs', 'dir-after'), { recursive: true });
  await page.getByRole('tab', { name: /カテゴリ/ }).click();
});

test('D: ANDW.md is re-parsed (project name and a newly declared document)', async () => {
  await fs.writeFile(path.join(work, 'docs', 'declared.md'), '# 宣言された文書\n\n本文\n');
  const andw = path.join(work, 'ANDW.md');
  const text = (await fs.readFile(andw, 'utf8')).replace('name: 表示品質ショーケース', 'name: 再解析されたプロジェクト').replace(/documents:\r?\n/, 'documents:\n  - id: declared\n    role: plan\n    path: docs/declared.md\n');
  await fs.writeFile(andw, text);
  await expect(page.locator('.sidebar')).toContainText('再解析されたプロジェクト', { timeout: 8000 });
  await expect(page.locator('.sidebar')).toContainText('宣言された文書');
});

test('E/F: rapid saves end on the final content; an atomic save (temp file + rename) is not missed', async () => {
  await nav('表示仕様').click();
  await expect(article().locator('h1').first()).toBeVisible();
  for (let i = 0; i < 8; i++) { await fs.writeFile(spec(), `# 連続保存\n\nバージョン${i}\n`); await new Promise((r) => setTimeout(r, 30)); }
  await expect(article().getByText('バージョン7')).toBeVisible({ timeout: 8000 });
  await page.waitForTimeout(800);
  await expect(article().getByText('バージョン7')).toBeVisible(); // and it stays (no later chain reverts it)
  const tmpFile = path.join(work, 'docs', 'specification.md.tmp9');
  await fs.writeFile(tmpFile, '# 原子保存\n\nrename置換で保存された内容\n');
  await fs.rename(tmpFile, spec());
  await expect(article().getByText('rename置換で保存された内容')).toBeVisible({ timeout: 8000 });
});

test('G: a save in progress (empty file / file briefly missing) never blanks the document; the final content arrives', async () => {
  await fs.writeFile(spec(), '# 安定\n\n正常な内容です。\n');
  await expect(article().getByText('正常な内容です。')).toBeVisible({ timeout: 8000 });
  // sample the DOM during the whole episode: the good text must be on screen the entire time
  await page.evaluate(() => {
    const w = window as unknown as { __blank: number; __go: boolean };
    w.__blank = 0; w.__go = true;
    const tick = () => { if (!document.body.innerText.includes('正常な内容です。') && !document.body.innerText.includes('保存完了後の内容') ) w.__blank++; if (w.__go) requestAnimationFrame(tick); };
    tick();
  });
  await fs.writeFile(spec(), ''); // truncated, as many editors do first
  await page.waitForTimeout(400);
  await fs.rm(spec()); // then briefly gone
  await page.waitForTimeout(300);
  await fs.writeFile(spec(), '# 安定\n\n保存完了後の内容です。\n');
  await expect(article().getByText('保存完了後の内容です。')).toBeVisible({ timeout: 10_000 });
  const blank = await page.evaluate(() => { const w = window as unknown as { __blank: number; __go: boolean }; w.__go = false; return w.__blank; });
  expect(blank).toBe(0);
  await expect(page.getByRole('alert').filter({ hasText: '文書を表示できません' })).toHaveCount(0);
});

test('J: PDF/HTML export and the text reveal still work; an open print preview keeps its snapshot', async () => {
  await nav('長文要件定義書').click();
  // the Rich text reveal still plays on a real document switch (an in-place auto-update must not have disturbed it)
  expect(await page.waitForFunction(() => document.querySelector('article.doc-sheet:not(.is-leaving) [data-andw-document] h1')?.getAnimations().some((x) => !(x instanceof CSSAnimation)) === true, null, { timeout: 3000 }).then(() => true, () => false)).toBe(true);
  await nav('安定').click(); // the sidebar title follows the rewritten H1
  await expect(article().getByText('保存完了後の内容です。')).toBeVisible();
  await page.keyboard.press('Control+p');
  const paper = page.locator('#andw-print .pd-paper');
  await expect(paper).toContainText('保存完了後の内容です。', { timeout: 30_000 });
  await fs.writeFile(spec(), '# 安定\n\nプレビュー中に外部更新された内容。\n');
  await expect(page.locator('#root article.doc-sheet')).toContainText('プレビュー中に外部更新された内容。', { timeout: 8000 }); // the app behind follows…
  await expect(paper).toContainText('保存完了後の内容です。'); // …but the preview / export snapshot is not swapped
  await expect(paper).not.toContainText('プレビュー中に外部更新された内容。');
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-watch-out-'));
  const target = path.join(out, 'w.pdf');
  await app.evaluate(({ dialog }, t) => { dialog.showSaveDialog = (async () => ({ canceled: false, filePath: t })) as unknown as typeof dialog.showSaveDialog; }, target);
  await page.getByRole('button', { name: 'PDFとして保存' }).click();
  await expect(page.locator('.pp-status.is-ok')).toContainText('PDFを保存しました', { timeout: 60_000 });
  expect((await fs.readFile(target)).subarray(0, 5).toString('latin1')).toBe('%PDF-');
  await page.getByRole('button', { name: '印刷プレビューを閉じる' }).click();
  await fs.rm(out, { recursive: true, force: true });
});

test('H: after another folder is opened, changes in the old folder are ignored', async () => {
  const other = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-watch-other-'));
  await fs.cp(path.resolve(ROOT, 'tests/fixtures/quick'), other, { recursive: true });
  await openFolder(app, page, other);
  await expect(page.locator('.kind-badge').first()).toHaveText(/Quick View/);
  const before = await page.locator('.sidebar').innerText();
  await fs.writeFile(path.join(work, 'docs', 'late-arrival.md'), '# 旧フォルダの新着\n');
  await fs.appendFile(spec(), '\n旧フォルダの変更\n');
  await page.waitForTimeout(2000);
  expect(await page.locator('.sidebar').innerText()).toBe(before);
  await expect(page.locator('.sidebar')).not.toContainText('late-arrival');
  // and the new folder IS watched
  await fs.writeFile(path.join(other, 'brand-new.md'), '# 新フォルダの新着\n');
  await expect(page.locator('.sidebar')).toContainText('brand-new.md', { timeout: 8000 });
  await fs.rm(other, { recursive: true, force: true });
});
