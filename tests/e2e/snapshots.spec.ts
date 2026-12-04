/**
 * Local snapshots in the real Electron app, in a folder WITHOUT Git, against real files. The app's data folder (userData) is a temp
 * folder, so the stored history can be inspected. Everything is driven through the page (no physical mouse / keyboard, no desktop focus needed).
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SRC = path.resolve(ROOT, 'tests/fixtures/showcase');
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

let userData: string;
let work: string; // a copy of the showcase fixture — NOT a Git repository
const made: string[] = [];
const spec = () => path.join(work, 'docs', 'specification.md');
const article = (p: Page) => p.locator('article.doc-sheet:not(.is-leaving)');
const historyDir = () => path.join(userData, 'history');
const rootKeyOf = (dir: string) => createHash('sha256').update(realpathSync.native(dir).toLowerCase()).digest('hex').slice(0, 16);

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
async function openFolder(app: ElectronApplication, p: Page, dir: string): Promise<void> {
  await app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, dir);
  await p.keyboard.press('Control+o');
  await p.waitForSelector('.sidebar');
}
async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  const page = await app.firstWindow();
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1280, height: 800 });
  return { app, page };
}
const historyButton = (p: Page) => p.getByRole('button', { name: 'この文書のGit履歴' });
const dialog = (p: Page) => p.locator('dialog.gh-dialog');
const diffDialog = (p: Page) => p.locator('dialog.df-dialog');
const items = (p: Page) => dialog(p).locator('.gh-item');
async function openDoc(p: Page) {
  await p.locator('.nav-item', { hasText: '表示仕様' }).first().click();
  await expect(article(p).locator('h1').first()).toBeVisible();
}
async function openHistory(p: Page) {
  await historyButton(p).click();
  await expect(dialog(p)).toBeVisible();
  await expect(dialog(p).locator('#gh-tab-local')).toHaveAttribute('aria-selected', 'true', { timeout: 15_000 }); // no Git: the local tab opens by itself
}
const closeHistory = async (p: Page) => { await p.keyboard.press('Escape'); await expect(dialog(p)).toBeHidden(); };
async function countVersions(p: Page): Promise<number> {
  await openHistory(p);
  await expect(dialog(p).locator('.snap-usage, .snap-enable').first()).toBeVisible({ timeout: 15_000 });
  const n = await items(p).count();
  await closeHistory(p);
  return n;
}

test.beforeAll(async () => {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-snap-ud-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ motion: { mode: 'on', intensity: 'rich', deckPreview: false } }), 'utf8');
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-snap-work-'));
  made.push(userData, work);
  await fs.cp(SRC, work, { recursive: true });
});
test.afterAll(async () => {
  await Promise.all(made.map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => undefined)));
});

test('off by default: nothing is stored, nothing is created; turning it on needs the confirmation; the document on screen becomes the first version', async () => {
  const before = await hashTree(work);
  const { app, page } = await launch();
  try {
    await openFolder(app, page, work);
    await openDoc(page);
    await openHistory(page);
    // Git is not usable here: it is explained, and the local tab shows the confirmation instead of a list
    await expect(dialog(page)).toContainText('Gitリポジトリではありません');
    await expect(dialog(page)).toContainText('保存内容は暗号化されません');
    await expect(dialog(page)).toContainText('完全な変更履歴ではありません');
    await expect(dialog(page)).toContainText(historyDir());
    expect(await fs.access(historyDir()).then(() => true, () => false)).toBe(false); // nothing written while it is off
    const enable = dialog(page).getByRole('button', { name: /ローカル履歴を有効にする/ });
    await expect(enable).toBeDisabled();
    await dialog(page).locator('.snap-check input').check();
    await enable.click();
    await expect(items(page)).toHaveCount(1, { timeout: 15_000 }); // the first version
    await expect(dialog(page)).toContainText('ローカル履歴は有効です');
    await expect(dialog(page).locator('.snap-kind').first()).toContainText('自動保存');
    // stored in ANDW's data folder only
    const key = rootKeyOf(work);
    const blobs = await fs.readdir(path.join(historyDir(), key, 'blobs'));
    expect(blobs).toHaveLength(1);
    expect(await hashTree(work)).toEqual(before); // the user's folder is untouched
  } finally {
    await app.close();
  }
});

test('an edit of the document is saved by itself (debounced, stable); "この版を残す" pins; a repeated identical text adds nothing', async () => {
  const { app, page } = await launch();
  try {
    await openFolder(app, page, work);
    await openDoc(page);
    expect(await countVersions(page)).toBe(1); // persisted across the restart: still on, still 1
    await fs.appendFile(spec(), '\n追記した段落（自動保存の確認）\n');
    await expect.poll(() => countVersions(page), { timeout: 40_000, intervals: [1500] }).toBe(2);
    // unchanged text is not saved again
    await page.waitForTimeout(2500);
    expect(await countVersions(page)).toBe(2);
    // manual: keep this version (pinned); the text equals the latest automatic version → promoted, not duplicated
    await openHistory(page);
    await dialog(page).getByRole('button', { name: 'この版を残す' }).click();
    await expect(dialog(page)).toContainText('手動で残す版（ピン止め）にしました');
    await expect(items(page)).toHaveCount(2);
    await expect(dialog(page).locator('.snap-kind.is-pinned')).toHaveCount(1);
    await expect(dialog(page)).toContainText('手動（ピン止め）');
    // the diff view works for two snapshots and for snapshot vs current — no Git, no base
    await items(page).nth(0).locator('input.gh-pick').check();
    await items(page).nth(1).locator('input.gh-pick').check();
    await dialog(page).getByRole('button', { name: '選んだ2版を比較' }).click();
    await expect(diffDialog(page).locator('tr.df-row.is-add').first()).toBeVisible({ timeout: 15_000 });
    await expect(diffDialog(page)).toContainText('追記した段落（自動保存の確認）');
    expect(await diffDialog(page).locator('tr.df-row.is-add .df-mark', { hasText: '+' }).count()).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await fs.appendFile(spec(), '\n保存していない現在の追記\n');
    await items(page).nth(0).getByRole('button', { name: /現在の文書と比較/ }).click();
    await expect(diffDialog(page)).toContainText('保存していない現在の追記', { timeout: 15_000 });
    await page.keyboard.press('Escape');
    await closeHistory(page);
  } finally {
    await app.close();
  }
});

test('turning it off stops saving but keeps the history readable; "delete" shows the counts and needs a confirmation; other folders are not touched', async () => {
  const other = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-snap-other-'));
  made.push(other);
  await fs.cp(path.resolve(ROOT, 'tests/fixtures/quick'), other, { recursive: true });
  const { app, page } = await launch();
  try {
    await openFolder(app, page, work);
    await openDoc(page);
    await openHistory(page);
    // the local list arrives over IPC after the tab is selected: wait for it (a bare count() does not retry and read 0 under load)
    await expect(items(page).first()).toBeVisible({ timeout: 15_000 });
    const kept = await items(page).count();
    expect(kept).toBeGreaterThanOrEqual(2);
    await dialog(page).locator('details.snap-details > summary').click();
    await dialog(page).getByRole('button', { name: '無効にする（履歴は残す）' }).click();
    await expect(dialog(page)).toContainText('ローカル履歴を無効にしました', { timeout: 15_000 });
    await closeHistory(page);
    await fs.appendFile(spec(), '\n無効にした後の編集\n');
    await page.waitForTimeout(3500);
    expect(await countVersions(page)).toBe(kept); // nothing new was saved
    await openHistory(page);
    await expect(dialog(page)).toContainText('ローカル履歴は無効です');
    await expect(dialog(page).getByRole('button', { name: 'この版を残す' })).toBeDisabled();
    // deleting: the counts are shown first and a box must be ticked
    await dialog(page).locator('details.snap-details > summary').click();
    await dialog(page).getByRole('button', { name: '履歴を全て削除…' }).click();
    await expect(dialog(page).locator('.snap-confirm')).toContainText(`${kept} 版`);
    await expect(dialog(page).locator('.snap-confirm')).toContainText('あなたの文書（Markdown・ANDW.md）と、他のフォルダの履歴は削除しません');
    const del = dialog(page).getByRole('button', { name: '削除する' });
    await expect(del).toBeDisabled();
    await dialog(page).locator('.snap-confirm input').check();
    await del.click();
    await expect(dialog(page)).toContainText(`履歴 ${kept} 版`, { timeout: 15_000 });
    await closeHistory(page);
    expect(await countVersions(page)).toBe(0);
    // the user's document is still there with the edit made while it was off
    expect(await fs.readFile(spec(), 'utf8')).toContain('無効にした後の編集');
    // a different folder has its own (off) setting
    await openFolder(app, page, other);
    await page.getByRole('tree').getByText('meeting.md').click();
    await expect(historyButton(page)).toBeEnabled();
    await historyButton(page).click();
    await expect(dialog(page).locator('.snap-enable')).toBeVisible({ timeout: 15_000 });
  } finally {
    await app.close();
  }
});

test('a damaged index is set aside and announced; the settings dialog manages the same history; the originals never change', async () => {
  const before = await hashTree(work);
  const { app, page } = await launch();
  try {
    await openFolder(app, page, work);
    await openDoc(page);
    await openHistory(page);
    await dialog(page).locator('.snap-check input').check();
    await dialog(page).getByRole('button', { name: /ローカル履歴を有効にする/ }).click();
    await expect(items(page)).toHaveCount(1, { timeout: 15_000 });
    await closeHistory(page);
    // damage the index on disk
    const key = rootKeyOf(work);
    const dirs = (await fs.readdir(path.join(historyDir(), key), { withFileTypes: true })).filter((e) => e.isDirectory() && e.name !== 'blobs');
    expect(dirs).toHaveLength(1);
    await fs.writeFile(path.join(historyDir(), key, dirs[0]!.name, 'index.json'), '{ not json at all');
    await openHistory(page);
    await expect(dialog(page)).toContainText('索引が破損していたため退避し', { timeout: 15_000 });
    expect(await items(page).count()).toBe(0);
    const files = await fs.readdir(path.join(historyDir(), key, dirs[0]!.name));
    expect(files.some((f) => f.startsWith('index.json.corrupt-'))).toBe(true); // kept, not overwritten
    await closeHistory(page);
    // the settings dialog shows the same status
    await page.keyboard.press('Control+,');
    const settings = page.locator('dialog', { hasText: 'ローカル履歴（スナップショット）' }).first();
    await expect(settings).toContainText('保存済み:', { timeout: 15_000 });
    await expect(settings).toContainText('暗号化されません');
    await expect(settings).toContainText('破損した履歴の索引を検出したため');
    await page.keyboard.press('Escape');
    // the user's folder is exactly as the earlier tests left it plus nothing from this one
    const after = await hashTree(work);
    expect(after).toEqual(before);
  } finally {
    await app.close();
  }
});
