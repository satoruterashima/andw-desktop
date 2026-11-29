/**
 * Creating a new ANDW.md from the Overview, real Electron, no physical input (Playwright drives the page over CDP).
 * Fixtures live in temp folders ONLY (never a user's project); every folder is hashed (content, size, mtime, SHA-256) before and after.
 * Evidence: test-results/evidence/setup-02/*.png
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.join(ROOT, 'test-results/evidence/setup-02');
const WIN = process.platform === 'win32';
test.describe.configure({ mode: 'serial' });
test.setTimeout(150_000);

const project = (id: string, name = id) => `---\nandw_version: 1\ntype: project\nid: ${id}\nname: ${name}\ndocuments:\n  - id: readme\n    role: overview\n    path: README.md\n---\n\n# ${name}\n`;
const workspace = (name: string, projects: { id: string; path: string }[]) => `---\nandw_version: 1\ntype: workspace\nname: ${name}\nprojects:\n${projects.map((p) => `  - id: ${p.id}\n    path: ${p.path}`).join('\n')}\n---\n\n# ${name}\n`;

let app: ElectronApplication;
let page: Page;
let userData: string;
const temps: string[] = [];

async function mk(files: Record<string, string>): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'andw-setup02-e2e-')));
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
const fileNames = async (root: string): Promise<string[]> => (await hashTree(root)).split('\n').filter(Boolean).map((l) => l.split(' ')[1] ?? '').sort();

async function launch(folder: string, theme = 'codex-ice-dark', extraArgs: string[] = []): Promise<void> {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-setup02-ud-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ appearance: { mode: 'fixed', fixed: theme }, motion: { mode: 'off' } }), 'utf8');
  app = await electron.launch({ args: [...extraArgs, ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
  if (extraArgs.length === 0) await page.setViewportSize({ width: 1280, height: 900 });
  else await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 900)); // setViewportSize would reset devicePixelRatio to 1
  await pickFolder(folder);
}
async function pickFolder(folder: string): Promise<void> {
  await app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, folder);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
}
async function quit(): Promise<void> {
  await app.close();
  await fs.rm(userData, { recursive: true, force: true });
}
const row = (id: string) => page.locator(`.setup-row[data-target="${id}"]`);
const wizard = () => page.locator('dialog.sw-dialog');
const shot = async (name: string) => { await fs.mkdir(OUT, { recursive: true }); await page.screenshot({ path: path.join(OUT, name + '.png') }); };
const next = () => wizard().getByRole('button', { name: /次へ/ }).click();
const toast = () => page.locator('.toast').last();

test.afterAll(async () => { for (const t of temps) { if (WIN) await fs.chmod(t, 0o777).catch(() => undefined); await fs.rm(t, { recursive: true, force: true }).catch(() => undefined); } });

test('Welcome: the generic copy button is gone; the flow points to Overview', async () => {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-setup02-ud-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ motion: { mode: 'off' } }), 'utf8');
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.welcome');
  await expect(page.getByRole('button', { name: /セットアップ指示をコピー/ })).toHaveCount(0);
  await expect(page.locator('.welcome')).toContainText('ANDWで初期設定');
  await expect(page.locator('.welcome')).toContainText('ボタンを押すまで何も書き込みません');
  await shot('welcome');
  await quit();
});

test('Quick View: wizard → preview shows the real destination and full text, nothing is written until the confirm button → exactly one new file', async () => {
  const root = await mk({ 'README.md': '# Readme\n', 'docs/設計 メモ.md': '# 設計\n', 'notes.txt': 'not markdown', 'node_modules/x/y.md': '# no\n' });
  const before = await hashTree(root);
  await launch(root);
  await expect(row('root')).toHaveAttribute('data-status', 'unconfigured');
  await shot('01-overview-unconfigured');
  await row('root').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await expect(wizard()).toBeVisible();
  // ① basic info
  await expect(wizard().locator('#sw-h1')).toBeVisible();
  await expect(wizard().getByLabel('表示名')).toHaveValue(path.basename(root));
  await wizard().getByLabel('表示名').fill('デモ プロジェクト');
  await wizard().getByLabel(/Project ID/).fill('Bad_ID');
  await expect(wizard().getByRole('button', { name: /次へ/ })).toBeDisabled(); // an invalid id is refused, never converted
  await expect(wizard().locator('#sw-id-err')).toContainText('英小文字');
  await wizard().getByLabel(/Project ID/).fill('demo-project');
  await shot('02-step1');
  await next();
  // ② documents: only real .md files are offered; selection is explicit; role defaults to "other"
  await expect(wizard().locator('.sw-doc-path')).toHaveText(['README.md', 'docs/設計 メモ.md']);
  await expect(wizard().locator('.sw-doc input[type=checkbox]:checked')).toHaveCount(0);
  await wizard().locator('.sw-doc', { hasText: 'README.md' }).getByRole('checkbox').check();
  await expect(wizard().locator('.sw-doc', { hasText: 'README.md' }).getByRole('combobox')).toHaveValue('overview'); // README.md is proposed as "overview" from its file name (the user can change it)
  await shot('03-step2');
  await next();
  // ③ final confirmation (read-only so far)
  await expect(wizard().getByTestId('sw-abs')).toHaveText(path.join(root, 'ANDW.md'));
  const text = await wizard().getByTestId('sw-text').innerText();
  expect(text).toContain('type: project');
  expect(text).toContain('id: demo-project');
  expect(text).toContain('path: README.md');
  await expect(wizard()).toContainText('作成するファイル');
  await expect(wizard()).toContainText('1件');
  await expect(wizard()).toContainText('変更・削除・移動しません');
  await shot('04-step3-preview');
  expect(await hashTree(root), 'the preview wrote nothing').toBe(before);
  // confirm
  await wizard().getByTestId('sw-create').click();
  await expect(wizard().getByTestId('sw-done')).toBeVisible();
  await shot('05-done');
  await wizard().locator('.sw-foot').getByRole('button', { name: '閉じる' }).click();
  await expect(wizard()).toHaveCount(0);
  const after = await hashTree(root);
  const added = after.split('\n').filter((l) => !before.split('\n').includes(l));
  expect(added.length, 'exactly one new file').toBe(1);
  expect(added[0]).toMatch(/^F ANDW\.md /);
  for (const l of before.split('\n')) expect(after.split('\n'), 'existing files unchanged (content, size, mtime, hash)').toContain(l);
  expect(await fs.readFile(path.join(root, 'ANDW.md'), 'utf8')).toBe(text.replace(/\r\n/g, '\n').replace(/\n$/, '') + '\n'.repeat(text.endsWith('\n') ? 1 : 1));
  // the screen switched to the Project without a restart
  await expect(row('root')).toHaveAttribute('data-status', 'configured');
  await expect(page.locator('.kind-badge').first()).toContainText('Project');
  await expect(row('root').getByRole('button', { name: 'ANDWで初期設定' })).toHaveCount(0); // configured: no create button
  await expect(row('root').getByRole('button', { name: '更新案の作成指示をコピー' })).toBeVisible();
  await shot('06-overview-configured');
  await quit();
});

test('cancel and Escape write nothing; a broken/valid existing ANDW.md has no create button', async () => {
  const root = await mk({ 'README.md': '# R\n' });
  const before = await hashTree(root);
  await launch(root);
  await row('root').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await wizard().getByLabel(/Project ID/).fill('x1');
  await next();
  await next();
  await expect(wizard().getByTestId('sw-text')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(wizard()).toHaveCount(0);
  expect(await hashTree(root)).toBe(before);
  await row('root').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await next(); await next();
  await wizard().getByRole('button', { name: 'キャンセル' }).click();
  await expect(wizard()).toHaveCount(0);
  expect(await hashTree(root)).toBe(before);
  await quit();

  const broken = await mk({ 'ANDW.md': '---\n[[[ broken\n---\n', 'README.md': '# R\n' });
  const bBefore = await hashTree(broken);
  await launch(broken);
  await expect(row('root')).toHaveAttribute('data-status', 'needs-review');
  await expect(row('root').getByRole('button', { name: 'ANDWで初期設定' })).toHaveCount(0);
  await expect(row('root')).toContainText('上書き・修復は行いません');
  await shot('07-needs-review-no-create');
  await quit();
  expect(await hashTree(broken)).toBe(bBefore);
});

test('Workspace: only a registered, unconfigured Project can be created; kind and id are fixed; written into that folder only', async () => {
  const root = await mk({ 'ANDW.md': workspace('WS', [{ id: 'foo', path: 'apps/foo' }]), 'apps/foo/README.md': '# Foo\n', 'apps/foo/guide.md': '# G\n', 'apps/stray/README.md': '# stray\n' });
  const before = await hashTree(root);
  await launch(root);
  await expect(page.locator('.setup-row')).toHaveCount(2);
  await expect(row('root')).toHaveAttribute('data-status', 'configured');
  await expect(row('project:foo')).toHaveAttribute('data-status', 'unconfigured');
  await row('project:foo').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await expect(wizard().getByLabel(/Project ID/)).toHaveValue('foo');
  await expect(wizard().getByLabel(/Project ID/)).toHaveAttribute('readonly', '');
  await expect(wizard().getByRole('radio')).toHaveCount(1); // only "Project": cannot become a Workspace
  await next();
  await expect(wizard().locator('.sw-doc-path')).toHaveText(['README.md', 'guide.md']); // relative to the Project folder
  await wizard().locator('.sw-doc', { hasText: 'guide.md' }).getByRole('checkbox').check();
  await next();
  await expect(wizard().getByTestId('sw-abs')).toHaveText(path.join(root, 'apps', 'foo', 'ANDW.md'));
  await shot('08-workspace-child-preview');
  await wizard().getByTestId('sw-create').click();
  await expect(wizard().getByTestId('sw-done')).toBeVisible();
  await wizard().locator('.sw-foot').getByRole('button', { name: '閉じる' }).click();
  const after = await hashTree(root);
  const added = after.split('\n').filter((l) => !before.split('\n').includes(l));
  expect(added.length).toBe(1);
  expect(added[0]).toMatch(/^F apps[\\/]foo[\\/]ANDW\.md /);
  await expect(row('project:foo')).toHaveAttribute('data-status', 'configured');
  await expect(page.locator('.setup-row')).toHaveCount(2); // the stray folder was not turned into a Project
  await quit();
});

test('Workspace type: projects: [] is stated and no documents are offered', async () => {
  const root = await mk({ 'a/README.md': '# A\n', 'top.md': '# T\n' });
  await launch(root);
  await row('root').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await wizard().getByRole('radio', { name: /Workspace/ }).check();
  await expect(wizard().getByLabel(/Project ID/)).toHaveCount(0);
  await next();
  await expect(wizard().getByTestId('sw-workspace-note')).toContainText('projects: []');
  await expect(wizard().locator('.sw-doc')).toHaveCount(0);
  await next();
  expect(await wizard().getByTestId('sw-text').innerText()).toContain('projects: []');
  await shot('09-workspace-preview');
  await wizard().getByTestId('sw-create').click();
  await expect(wizard().getByTestId('sw-done')).toBeVisible();
  await wizard().locator('.sw-foot').getByRole('button', { name: '閉じる' }).click();
  await expect(page.locator('.kind-badge').first()).toContainText('Workspace');
  await quit();
});

test('Workspace edited while a child wizard is open: the retry uses the refreshed target and recovers', async () => {
  const root = await mk({ 'ANDW.md': workspace('WS', [{ id: 'foo', path: 'foo' }]), 'foo/README.md': '# Foo\n', 'bar/x.md': '# B\n' });
  await launch(root);
  await row('project:foo').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await next(); await next();
  await expect(wizard().getByTestId('sw-text')).toBeVisible();
  // an unrelated edit of the registering Workspace: the child stays unconfigured at the same path, but its fingerprint changes
  await fs.writeFile(path.join(root, 'ANDW.md'), workspace('WS', [{ id: 'foo', path: 'foo' }, { id: 'bar', path: 'bar' }]), 'utf8');
  await wizard().getByTestId('sw-create').click();
  await expect(wizard().getByRole('button', { name: 'もう一度確認する' })).toBeVisible();
  await expect(await fileNames(path.join(root, 'foo'))).toEqual(['README.md']); // nothing written by the stale attempt
  await wizard().getByRole('button', { name: 'もう一度確認する' }).click();
  await expect(wizard().getByTestId('sw-create')).toBeVisible({ timeout: 15_000 });
  await wizard().getByTestId('sw-create').click();
  await expect(wizard().getByTestId('sw-done')).toBeVisible();
  expect(await fileNames(path.join(root, 'foo'))).toEqual(['ANDW.md', 'README.md']);
  await quit();
});

test('the registered Project is re-pointed to another folder while its wizard is open: the retry is refused, nothing is written anywhere; re-selecting from the Overview works', async () => {
  const root = await mk({ 'ANDW.md': workspace('WS', [{ id: 'foo', path: 'apps/foo' }]), 'apps/foo/README.md': '# Foo\n', 'apps/bar/README.md': '# Bar\n' });
  await launch(root);
  const before = await hashTree(root);
  await row('project:foo').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await next();
  await wizard().locator('.sw-doc', { hasText: 'README.md' }).getByRole('checkbox').check(); // the old selection must not move to the other folder
  await next();
  await expect(wizard().getByTestId('sw-abs')).toHaveText(path.join(root, 'apps', 'foo', 'ANDW.md'));
  await fs.writeFile(path.join(root, 'ANDW.md'), workspace('WS', [{ id: 'foo', path: 'apps/bar' }]), 'utf8'); // same id, another folder
  const after = await hashTree(root);
  await wizard().getByTestId('sw-create').click();
  await expect(wizard().getByRole('button', { name: 'もう一度確認する' })).toBeVisible();
  await wizard().getByRole('button', { name: 'もう一度確認する' }).click();
  await expect(wizard().locator('[role=alert]').first()).toContainText('対象のフォルダが変わりました');
  await expect(wizard().getByTestId('sw-create')).toHaveCount(0); // no preview, no create button for the other folder
  await expect(wizard().getByTestId('sw-abs')).toHaveCount(0);
  expect(await fileNames(path.join(root, 'apps', 'foo'))).toEqual(['README.md']);
  expect(await fileNames(path.join(root, 'apps', 'bar'))).toEqual(['README.md']);
  expect(await hashTree(root), 'only the Workspace edit differs; nothing was created').toBe(after);
  expect(after).not.toBe(before);
  // close, then re-select the Project from the Overview (new folder, fresh wizard state)
  await wizard().locator('.sw-foot').getByRole('button', { name: 'キャンセル' }).click();
  await expect(row('project:foo')).toContainText('apps/bar');
  await row('project:foo').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await next();
  await expect(wizard().locator('.sw-doc input[type=checkbox]:checked')).toHaveCount(0); // nothing carried over from the old wizard
  await next();
  await expect(wizard().getByTestId('sw-abs')).toHaveText(path.join(root, 'apps', 'bar', 'ANDW.md'));
  await wizard().getByTestId('sw-create').click();
  await expect(wizard().getByTestId('sw-done')).toBeVisible();
  expect(await fileNames(path.join(root, 'apps', 'bar'))).toEqual(['ANDW.md', 'README.md']);
  expect(await fileNames(path.join(root, 'apps', 'foo'))).toEqual(['README.md']);
  await quit();
});

test('someone creates ANDW.md after the preview: refused, theirs is untouched, the screen refreshes', async () => {
  const root = await mk({ 'README.md': '# R\n' });
  await launch(root);
  await row('root').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await wizard().getByLabel(/Project ID/).fill('late');
  await next(); await next();
  await expect(wizard().getByTestId('sw-text')).toBeVisible();
  await fs.writeFile(path.join(root, 'ANDW.md'), 'THEIRS', 'utf8');
  const theirs = await hashTree(root);
  await wizard().getByTestId('sw-create').click();
  await expect(wizard().locator('[role=alert]').first()).toContainText(/上書きしません|変わった|既に/);
  await expect(page.locator('.toast', { hasText: '作成しました' })).toHaveCount(0); // no success on failure
  await shot('10-refused-exists');
  expect(await hashTree(root)).toBe(theirs);
  expect(await fs.readFile(path.join(root, 'ANDW.md'), 'utf8')).toBe('THEIRS');
  await quit();
});

test('folder switch with a preview open: the old preview cannot be committed; forged requests from the page are refused', async () => {
  const a = await mk({ 'README.md': '# A\n' });
  const b = await mk({ 'B.md': '# B\n' });
  const aBefore = await hashTree(a);
  await launch(a);
  // 1. a real preview is open; then calls a malicious page could make by itself
  await row('root').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await wizard().getByLabel(/Project ID/).fill('old');
  await next(); await next();
  await expect(wizard().getByTestId('sw-text')).toBeVisible();
  // the token is only in main; the page could only get one by asking for a preview itself:
  const forged = await page.evaluate(async () => {
    const fp = (document.querySelector('.setup-row') as HTMLElement).getAttribute('data-fingerprint') ?? '';
    const api = (window as unknown as { andw: { setupCommit(r: unknown): Promise<{ ok: boolean; code?: string }>; setupPrepare(r: unknown): Promise<{ ok: boolean; code?: string }> } }).andw;
    return {
      badToken: await api.setupCommit({ rootId: '00000000-0000-0000-0000-000000000000', token: 'A'.repeat(43), sha256: 'a'.repeat(64) }),
      absPath: await api.setupPrepare({ rootId: '00000000-0000-0000-0000-000000000000', targetId: 'root', expected: { status: 'unconfigured', kind: 'quick', dirPath: '', definitionPath: 'ANDW.md', fingerprint: fp }, draft: { kind: 'project', name: 'x', id: 'x', documents: [], path: 'C:\\Windows\\ANDW.md', content: 'pwn' } }),
    };
  });
  expect(forged.badToken.ok).toBe(false);
  expect(forged.absPath.ok).toBe(false);
  // 2. the window switches to folder B (through main, as if another path had opened it) while the preview of A is still on screen:
  //    the confirm button must be refused by main, and neither A nor B gets any file.
  await app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, b);
  const switched = await page.evaluate(async () => (await (window as unknown as { andw: { openFolder(): Promise<{ status: string }> } }).andw.openFolder()).status);
  expect(switched).toBe('opened');
  await wizard().getByTestId('sw-create').click();
  await expect(wizard().locator('[role=alert]').first()).toContainText(/切り替わ|無効|開かれていません|有効期限/);
  await expect(page.locator('.toast', { hasText: '作成しました' })).toHaveCount(0);
  expect(await hashTree(a)).toBe(aBefore);
  expect(await fileNames(b)).toEqual(['B.md']);
  // 3. an ordinary switch from the screen (Ctrl+O while the wizard is open) must not carry the wizard over to the new folder
  await page.keyboard.press('Escape');
  await expect(wizard()).toHaveCount(0);
  await row('root').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await expect(wizard()).toBeVisible();
  await pickFolder(a); // Ctrl+O is ignored while a modal wizard is open (it cannot fire behind it), so nothing is carried over
  await expect(wizard()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(wizard()).toHaveCount(0);
  await pickFolder(a); // closed: the switch works and no wizard of the old target appears
  await expect(wizard()).toHaveCount(0);
  await expect(page.locator('.overview-path')).toContainText(path.basename(a));
  expect(await hashTree(a)).toBe(aBefore);
  await quit();
});

test('no permission to write: failure is shown, no success toast, no file', async () => {
  test.skip(!WIN, 'uses icacls (Windows); the same case is covered by the unit test on other platforms');
  const root = await mk({ 'README.md': '# R\n' });
  await launch(root);
  await row('root').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await wizard().getByLabel(/Project ID/).fill('denied');
  await next(); await next();
  await expect(wizard().getByTestId('sw-text')).toBeVisible();
  execFileSync('icacls', [root, '/deny', '*S-1-1-0:(OI)(CI)(WD,AD)'], { stdio: 'ignore' });
  try {
    await wizard().getByTestId('sw-create').click();
    await expect(wizard().locator('[role=alert]').first()).toContainText('権限');
    await expect(page.locator('.toast', { hasText: '作成しました' })).toHaveCount(0);
    await shot('11-permission-denied');
  } finally {
    execFileSync('icacls', [root, '/remove:d', '*S-1-1-0'], { stdio: 'ignore' });
  }
  expect(await fileNames(root)).toEqual(['README.md']);
  await quit();
});

for (const [theme, label] of [['codex-ice-dark', 'dark'], ['codex-ice-light', 'light'], ['blueprint-dark', 'blueprint'], ['newsprint-light', 'paper']] as const) {
  test(`4 themes / narrow widths / keyboard: ${label}`, async () => {
    const root = await mk({ 'README.md': '# R\n', 'docs/a.md': '# A\n', 'docs/very-long-file-name-for-wrapping-check-in-narrow-windows-0123456789.md': '# L\n' });
    const before = await hashTree(root);
    await launch(root, theme);
    await row('root').getByRole('button', { name: 'ANDWで初期設定' }).focus();
    await page.keyboard.press('Enter'); // keyboard only
    await expect(wizard()).toBeVisible();
    await expect(wizard().getByLabel('表示名')).toBeFocused(); // initial focus
    await wizard().getByLabel(/Project ID/).fill('themed');
    await page.keyboard.press('Tab');
    await next();
    await wizard().locator('.sw-doc').first().getByRole('checkbox').check();
    await next();
    await expect(wizard().getByTestId('sw-text')).toBeVisible();
    for (const [w, h, tag] of [[1280, 900, 'wide'], [820, 760, 'medium'], [560, 720, 'narrow']] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(150);
      const m = await page.evaluate(() => {
        const d = document.querySelector('dialog.sw-dialog') as HTMLElement;
        const r = d.getBoundingClientRect();
        return { overflowX: document.documentElement.scrollWidth > window.innerWidth, dialogFits: r.left >= -1 && r.right <= window.innerWidth + 1, footVisible: (document.querySelector('.sw-foot') as HTMLElement).getBoundingClientRect().bottom <= window.innerHeight + 1, innerOverflow: d.scrollWidth > d.clientWidth + 1 };
      });
      expect(m, `${label} ${tag}`).toEqual({ overflowX: false, dialogFits: true, footVisible: true, innerOverflow: false });
      await shot(`theme-${label}-${tag}`);
    }
    // focus is trapped inside the modal dialog while tabbing around
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('dialog.sw-dialog'))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(wizard()).toHaveCount(0);
    expect(await hashTree(root)).toBe(before);
    await quit();
  });
}

test('high DPI (device scale factor 2.0 by Chromium switch; Windows display scaling itself NOT exercised)', async () => {
  const root = await mk({ 'README.md': '# R\n' });
  await launch(root, 'codex-ice-dark', ['--force-device-scale-factor=2']);
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  expect(dpr).toBe(2);
  expect(await page.evaluate(() => matchMedia('(min-resolution: 2dppx)').matches)).toBe(true);
  await row('root').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await wizard().getByLabel(/Project ID/).fill('dpi');
  await next(); await next();
  await expect(wizard().getByTestId('sw-text')).toBeVisible();
  await shot('highdpi-2x-step3');
  const m = await page.evaluate(() => { const d = document.querySelector('dialog.sw-dialog') as HTMLElement; const r = d.getBoundingClientRect(); return { dpr: window.devicePixelRatio, fits: r.left >= 0 && r.right <= window.innerWidth, overflowX: document.documentElement.scrollWidth > window.innerWidth }; });
  expect(m).toEqual({ dpr: 2, fits: true, overflowX: false });
  await quit();
});
