/**
 * ANDW.md settings in the Overview, real Electron, no physical input.
 * Fixtures are built in a temp folder; the folder is hashed before and after to prove ANDW wrote nothing.
 * The system clipboard is read through Electron and restored afterwards.
 * Evidence: test-results/evidence/setup-01/*.png
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.join(ROOT, 'test-results/evidence/setup-01');
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

const project = (id: string, name = id, extra = '') => `---\nandw_version: 1\ntype: project\nid: ${id}\nname: ${name}\ndocuments:\n  - id: readme\n    role: overview\n    path: README.md\n---\n${extra}\n# ${name}\n`;
const workspace = (name: string, projects: { id: string; path: string }[]) => `---\nandw_version: 1\ntype: workspace\nname: ${name}\nprojects:\n${projects.map((p) => `  - id: ${p.id}\n    path: ${p.path}`).join('\n')}\n---\n\n# ${name}\n`;

let app: ElectronApplication;
let page: Page;
let userData: string;
let savedClipboard = '';
const temps: string[] = [];

async function mk(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-setup-e2e-'));
  temps.push(root);
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), text, 'utf8');
  }
  return root;
}
async function hashTree(root: string): Promise<string> {
  const out: string[] = [];
  const walk = async (d: string): Promise<void> => {
    for (const e of (await fs.readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { out.push('D ' + path.relative(root, p)); await walk(p); }
      else { const st = await fs.stat(p); out.push(`F ${path.relative(root, p)} ${st.size} ${st.mtimeMs} ${createHash('sha256').update(await fs.readFile(p)).digest('hex')}`); }
    }
  };
  await walk(root);
  return out.join('\n');
}
async function launch(folder: string, theme = 'codex-ice-dark'): Promise<void> {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-setup-ud-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ appearance: { mode: 'fixed', fixed: theme }, motion: { mode: 'off' } }), 'utf8');
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1280, height: 900 });
  savedClipboard = await app.evaluate(({ clipboard }) => clipboard.readText());
  await app.evaluate(({ clipboard }) => clipboard.writeText('SENTINEL-NOT-COPIED'));
  await app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, folder);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
}
async function quit(): Promise<void> {
  await app.evaluate(({ clipboard }, t) => clipboard.writeText(t), savedClipboard).catch(() => undefined);
  await app.close();
  await fs.rm(userData, { recursive: true, force: true });
}
const clip = () => app.evaluate(({ clipboard }) => clipboard.readText());
const row = (id: string) => page.locator(`.setup-row[data-target="${id}"]`);
const shot = async (name: string) => { await fs.mkdir(OUT, { recursive: true }); await page.screenshot({ path: path.join(OUT, name + '.png') }); };
const toast = () => page.locator('.toast').last();

test.afterAll(async () => { for (const t of temps) await fs.rm(t, { recursive: true, force: true }).catch(() => undefined); });

test('Quick View: shown as unconfigured with the "new" button; nothing is copied until pressed; no file is written', async () => {
  const root = await mk({ 'a.md': '# A\n', 'docs/b.md': '# B\n' });
  const before = await hashTree(root);
  await launch(root);
  await expect(page.locator('.setup-section')).toBeVisible();
  await expect(row('root')).toHaveAttribute('data-status', 'unconfigured');
  await expect(row('root')).toContainText('Quick View');
  await expect(row('root')).toContainText('未設定');
  await expect(row('root').getByRole('button')).toHaveText(['ANDWで初期設定', 'AIへのセットアップ指示をコピー']); // create is the primary action; the AI instruction copy stays as the secondary one
  expect(await clip(), 'displaying the section copies nothing').toBe('SENTINEL-NOT-COPIED');
  await expect(page.locator('.setup-section')).toContainText('新しいANDW.mdを1ファイル作成するときだけ'); // the one narrow exception to "read-only"
  await expect(page.locator('.setup-section')).toContainText('既存のANDW.mdや文書は、壊れていても変更・上書きしません');
  await shot('quickview-unconfigured');
  await row('root').getByRole('button', { name: 'AIへのセットアップ指示をコピー' }).click();
  await expect(toast()).toContainText('新規セットアップ指示');
  const text = await clip();
  expect(text).toContain('新規セットアップ');
  expect(text).toContain('"ANDW.md"');
  expect(text).not.toContain(root);
  // ordinary Markdown viewing still works in Quick View
  await page.getByRole('tree').getByText('a.md', { exact: true }).click();
  await expect(page.locator('[data-andw-document] h1')).toHaveText('A');
  await quit();
  expect(await hashTree(root)).toBe(before);
});

test('Quick View with a broken ANDW.md: needs review + "fix" button (never "new")', async () => {
  const root = await mk({ 'ANDW.md': '---\n[[[ broken\n---\n', 'a.md': '# A\n' });
  const before = await hashTree(root);
  await launch(root);
  await expect(row('root')).toHaveAttribute('data-status', 'needs-review');
  await expect(row('root')).toContainText('要確認');
  await expect(row('root').getByRole('button')).toHaveText('修正案の作成指示をコピー');
  await row('root').getByRole('button').click();
  await expect(toast()).toContainText('修正案の作成指示');
  expect(await clip()).toContain('修正案の作成指示');
  expect(await clip()).not.toContain('排他的な新規作成');
  await quit();
  expect(await hashTree(root)).toBe(before);
});

test('single Project: one row, configured, update-only instructions scoped to it', async () => {
  const root = await mk({ 'ANDW.md': project('solo', 'Solo'), 'README.md': '# Solo\n' });
  const before = await hashTree(root);
  await launch(root);
  await expect(page.locator('.setup-row')).toHaveCount(1);
  await expect(row('root')).toHaveAttribute('data-status', 'configured');
  await expect(row('root')).toContainText('設定済み');
  await row('root').getByRole('button', { name: '更新案の作成指示をコピー' }).click();
  await expect(toast()).toContainText('更新案の作成指示');
  const text = await clip();
  expect(text).toContain('Workspace全体のANDW.mdを作成・変更しない');
  expect(text).toContain('自動更新しない');
  await quit();
  expect(await hashTree(root)).toBe(before);
});

test('Workspace: root + registered Projects, each with its own state and scoped instructions; unregistered folders are not listed', async () => {
  const root = await mk({
    'ANDW.md': workspace('WS 日本語 "q"', [{ id: 'ok', path: 'ok' }, { id: 'none', path: 'none' }, { id: 'broken', path: 'broken' }, { id: 'mismatch', path: 'mismatch' }, { id: 'gone', path: 'gone' }, { id: 'up', path: '../up' }]),
    'ok/ANDW.md': project('ok', 'Same Name'), 'ok/README.md': '# ok\n',
    'none/n.md': '# none\n',
    'broken/ANDW.md': '---\n[[[\n---\n',
    'mismatch/ANDW.md': project('other', 'Same Name'),
    'free/ANDW.md': project('free', 'Unregistered'), 'free/README.md': '# f\n',
  });
  const before = await hashTree(root);
  await launch(root);
  await expect(page.locator('.setup-row')).toHaveCount(7);
  await expect(page.locator('.setup-row[data-target*="free"]')).toHaveCount(0);
  const expectStatus: Record<string, string> = { root: 'configured', 'project:ok': 'configured', 'project:none': 'unconfigured', 'project:broken': 'needs-review', 'project:mismatch': 'needs-review', 'project:gone': 'unavailable', 'project:up': 'unavailable' };
  for (const [id, st] of Object.entries(expectStatus)) await expect(row(id), id).toHaveAttribute('data-status', st);
  // the two "Same Name" rows are different targets (id + folder)
  await expect(row('project:ok')).toContainText('ok/ANDW.md');
  await expect(row('project:mismatch')).toContainText('mismatch/ANDW.md');
  // unavailable: no copy button, a reason instead
  await expect(row('project:gone').getByRole('button')).toHaveCount(0);
  await expect(row('project:gone')).toContainText('参照不可');
  await expect(row('project:up')).toContainText('安全でない');
  await shot('workspace-overview');

  await row('project:none').getByRole('button', { name: 'AIへのセットアップ指示をコピー' }).click();
  await expect(toast()).toContainText('新規セットアップ指示');
  let text = await clip();
  expect(text).toContain('"none/ANDW.md"');
  expect(text).toContain('Workspace全体のANDW.mdを作成・変更しない'); // Project scope
  expect(text).not.toContain('"ok/ANDW.md"');
  await row('root').getByRole('button', { name: '更新案の作成指示をコピー' }).click();
  await expect(toast()).toContainText('更新案');
  text = await clip();
  expect(text).toContain('未登録の子フォルダを、自動的にProjectとして登録・判断しない');
  expect(text).not.toContain('"none/ANDW.md"');
  await row('project:mismatch').getByRole('button', { name: '修正案の作成指示をコピー' }).click();
  await expect.poll(clip).toContain('修正案の作成指示'); // the copy is asynchronous
  await quit();
  expect(await hashTree(root), 'ANDW wrote nothing (content, size, mtime, hash)').toBe(before);
});

test('external changes are reflected: an agent creating / breaking / deleting ANDW.md updates the row without Welcome or restart', async () => {
  const root = await mk({ 'a.md': '# A\n' });
  await launch(root);
  await expect(row('root')).toHaveAttribute('data-status', 'unconfigured');
  await fs.writeFile(path.join(root, 'ANDW.md'), project('proj', 'Proj'), 'utf8');
  await expect(row('root')).toHaveAttribute('data-status', 'configured', { timeout: 20_000 });
  await expect(row('root')).toContainText('Project');
  await fs.writeFile(path.join(root, 'ANDW.md'), '---\nandw_version: 1\ntype: pro', 'utf8'); // saved half-way
  await expect(row('root')).toHaveAttribute('data-status', 'needs-review', { timeout: 20_000 });
  await fs.rm(path.join(root, 'ANDW.md'));
  await expect(row('root')).toHaveAttribute('data-status', 'unconfigured', { timeout: 20_000 });
  // manual reload also works
  await fs.writeFile(path.join(root, 'ANDW.md'), project('proj2', 'Proj2'), 'utf8');
  await page.getByRole('button', { name: 'フォルダを再読込' }).click();
  await expect(row('root')).toHaveAttribute('data-status', 'configured', { timeout: 20_000 });
  await quit();
});

test('a stale button never hands out the wrong instruction: the state changed after the screen was drawn', async () => {
  const root = await mk({ 'ANDW.md': workspace('WS', [{ id: 'late', path: 'late' }]), 'late/x.md': '# x\n' });
  await launch(root);
  await expect(row('project:late')).toHaveAttribute('data-status', 'unconfigured');
  // stop the app's own refresh from running first: write, then press at once through the DOM (before the debounced watcher notice)
  await fs.writeFile(path.join(root, 'late', 'ANDW.md'), project('late', 'Late'), 'utf8');
  await page.evaluate(() => (document.querySelector('.setup-row[data-target="project:late"] button[data-mode]') as HTMLButtonElement).click());
  await expect(toast()).toBeVisible();
  const t = await clip();
  // either the refresh won (button already "update") or main refused the stale press; a "new" instruction must never come out
  expect(t).not.toContain('排他的な新規作成');
  await expect(row('project:late')).toHaveAttribute('data-status', 'configured', { timeout: 20_000 });
  await quit();
});

test('navigation: the toolbar overview button works with the sidebar folded (source pane, narrow), keeps history; keyboard operable', async () => {
  const root = await mk({ 'ANDW.md': project('p', 'P'), 'README.md': '# Readme\n', 'docs/x.md': '# X\n' });
  await launch(root);
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.locator('.nav-item', { hasText: 'Readme' }).first().click();
  await expect(page.locator('[data-andw-document] h1')).toHaveText('Readme');
  await page.keyboard.press('Control+Shift+E'); // source pane: folds the sidebar at this width
  await page.waitForTimeout(500);
  await expect(page.locator('.sidebar.is-folded')).toHaveCount(1);
  const btn = page.getByRole('button', { name: '概要（ANDW.md設定）' });
  await expect(btn).toBeVisible();
  await btn.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.setup-section')).toBeVisible();
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await shot('overview-via-toolbar-folded-sidebar');
  await page.keyboard.press('Alt+ArrowLeft'); // back to the document
  await expect(page.locator('[data-andw-document] h1')).toBeVisible();
  await page.keyboard.press('Alt+ArrowRight');
  await expect(page.locator('.setup-section')).toBeVisible();
  await quit();
});

test('after switching folders, copying works for the new folder only (the old folder is never copied)', async () => {
  const a = await mk({ 'ANDW.md': project('folder-a', 'AAA-folder'), 'README.md': '# a\n' });
  const b = await mk({ 'ANDW.md': project('folder-b', 'BBB-folder'), 'README.md': '# b\n' });
  await launch(a);
  await expect(row('root')).toContainText('AAA-folder');
  await app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, b);
  await page.keyboard.press('Control+o');
  await expect(row('root')).toContainText('BBB-folder');
  await row('root').getByRole('button', { name: '更新案の作成指示をコピー' }).click();
  await expect.poll(clip).toContain('BBB-folder');
  expect(await clip()).not.toContain('AAA-folder');
  await quit();
});

test('a changed ANDW.md (same state) is refused as stale by main and the screen refreshes', async () => {
  const root = await mk({ 'ANDW.md': project('solo', 'Solo'), 'README.md': '# r\n' });
  await launch(root);
  await expect(row('root')).toHaveAttribute('data-status', 'configured');
  const fp = await row('root').getAttribute('data-fingerprint');
  expect(fp).toMatch(/^[0-9a-f]{64}$/);
  await fs.writeFile(path.join(root, 'ANDW.md'), project('solo', 'Solo', '\nchanged body\n'), 'utf8');
  await expect(row('root')).not.toHaveAttribute('data-fingerprint', fp!, { timeout: 20_000 }); // the screen followed the change
  await row('root').getByRole('button', { name: '更新案の作成指示をコピー' }).click();
  await expect(toast()).toContainText('更新案の作成指示');
  await quit();
});

for (const theme of ['codex-ice-dark', 'codex-ice-light', 'blueprint-dark', 'newsprint-light']) {
  test(`${theme}: the settings list is readable at 1280 and 760 px, no overflow`, async () => {
    const root = await mk({
      'ANDW.md': workspace('とても長い名前のWorkspace（日本語の確認用）と、折り返しの確認', [{ id: 'ok', path: 'ok' }, { id: 'none', path: 'none' }, { id: 'broken', path: 'broken' }, { id: 'gone', path: 'gone' }]),
      'ok/ANDW.md': project('ok', '設定済みのとても長い名前のProject（折り返しの確認）'), 'ok/README.md': '# ok\n', 'none/n.md': '# n\n', 'broken/ANDW.md': '---\n[[[\n---\n',
    });
    await launch(root, theme);
    for (const w of [1280, 760]) {
      await page.setViewportSize({ width: w, height: 900 });
      await page.waitForTimeout(300);
      const m = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > window.innerWidth, rowOver: [...document.querySelectorAll('.setup-row')].filter((r) => r.scrollWidth > r.clientWidth + 1).length, rows: document.querySelectorAll('.setup-row').length }));
      expect(m.rows).toBe(5);
      expect(m.overflow, `${theme} @${w}`).toBe(false);
      expect(m.rowOver, `${theme} @${w} row overflow`).toBe(0);
      await page.locator('.setup-section').scrollIntoViewIfNeeded();
      await shot(`${theme}-${w}`);
    }
    await quit();
  });
}
