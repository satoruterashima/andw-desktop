/**
 * Git history of the selected document, in the real Electron app against real temporary repositories.
 * Checks the list, the explained non-history states (untracked / not a repository / git not installed / unsupported layout),
 * paging, untrusted commit text, that reading / search / export keep working, and that the folder is byte-identical afterwards.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SRC = path.resolve(ROOT, 'tests/fixtures/showcase');
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: '作者 太郎', GIT_AUTHOR_EMAIL: 'a@example.invalid', GIT_COMMITTER_NAME: '作者 太郎', GIT_COMMITTER_EMAIL: 'a@example.invalid' };
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, env: GIT_ENV, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
};

let userData: string;
let work: string; // a git repository (copy of the showcase fixture)
let plain: string; // the same documents, no repository
const made: string[] = [];
const article = (p: Page) => p.locator('article.doc-sheet:not(.is-leaving)');

async function hashTree(dir: string, skip: (rel: string) => boolean = () => false): Promise<Record<string, string>> {
  const res: Record<string, string> = {};
  const walk = async (d: string) => {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p);
      if (skip(rel)) continue;
      if (e.isDirectory()) await walk(p);
      else res[rel] = createHash('sha256').update(await fs.readFile(p)).digest('hex');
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
async function launch(env: Record<string, string> = {}): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0', ...env } });
  const page = await app.firstWindow();
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1280, height: 800 });
  return { app, page };
}
const historyButton = (p: Page) => p.getByRole('button', { name: 'この文書のGit履歴' });
const dialog = (p: Page) => p.locator('dialog.gh-dialog');
async function select(p: Page, title: string) {
  await p.locator('.nav-item', { hasText: title }).first().click();
  await expect(article(p).locator('h1').first()).toBeVisible();
}

/** Folder tree: expand the folder only when the file is not visible yet (folders may already be open). */
async function openInTree(p: Page, folder: string, file: string) {
  const sidebar = p.locator('.sidebar');
  if ((await sidebar.getByText(file, { exact: true }).count()) === 0) await sidebar.getByText(folder, { exact: true }).first().click();
  await sidebar.getByText(file, { exact: true }).first().click();
}

test.beforeAll(async () => {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-git-ud-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ motion: { mode: 'on', intensity: 'rich', deckPreview: false } }), 'utf8');
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-git-work-'));
  plain = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-git-plain-'));
  made.push(userData, work, plain);
  await fs.cp(SRC, work, { recursive: true });
  await fs.cp(SRC, plain, { recursive: true });
  git(work, 'init', '-q', '-b', 'main');
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', '初回コミット：表示品質ショーケース');
  await fs.appendFile(path.join(work, 'docs', 'specification.md'), '\n追記1\n');
  git(work, 'commit', '-qam', '仕様を追記 <img src=x onerror="window.__pwned=1"> **太字** [リンク](javascript:alert(1))');
  await fs.appendFile(path.join(work, 'docs', 'specification.md'), '\n追記2\n');
  git(work, 'commit', '-qam', '二度目の追記 | pipe "quote"');
});
test.afterAll(async () => {
  await Promise.all(made.map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => undefined)));
});

test('history list: real commits, untrusted subjects shown as plain text, folder unchanged, reading still works', async () => {
  await fs.appendFile(path.join(work, 'docs', 'specification.md'), '\n未コミットの追記\n');
  const before = await hashTree(work);
  const { app, page } = await launch();
  try {
    await openFolder(app, page, work);
    await select(page, '表示仕様');
    await historyButton(page).click();
    await expect(dialog(page)).toBeVisible();
    const items = dialog(page).locator('.gh-item');
    await expect(items).toHaveCount(3, { timeout: 15_000 });
    await expect(items.nth(0)).toContainText('二度目の追記 | pipe "quote"');
    await expect(items.nth(1)).toContainText('<img src=x onerror="window.__pwned=1"> **太字**'); // literal text
    await expect(items.nth(2)).toContainText('初回コミット：表示品質ショーケース');
    await expect(items.nth(0).locator('.gh-sha')).toHaveText(/^[0-9a-f]{7,}$/);
    await expect(items.nth(0)).toContainText('作者 太郎');
    // the document has an uncommitted edit; no working-tree comparison exists any more (it would run the repository's clean filters)
    await expect(dialog(page)).not.toContainText('コミットされていない');
    expect(await dialog(page).locator('img, script, a').count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
    await expect(dialog(page)).toContainText('読み取り専用');
    // close with Esc, then the reader / search / export are unaffected
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
    await expect(article(page).locator('h1').first()).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('dialog').or(page.locator('dialog[open]')).first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /印刷プレビューとPDF/ })).toBeEnabled();
    // the original documents, ANDW.md and the whole repository (index, objects, refs) are byte-identical
    expect(await hashTree(work)).toEqual(before);
  } finally {
    await app.close();
  }
});

test('untracked and new documents get an explanation, not a fake history', async () => {
  await fs.writeFile(path.join(work, 'docs', 'brand-new.md'), '# 新規メモ\n\n本文\n');
  const { app, page } = await launch();
  try {
    await openFolder(app, page, work);
    await page.getByRole('tab', { name: /フォルダ/ }).click();
    await openInTree(page, 'docs', 'brand-new.md');
    await expect(article(page).locator('h1').first()).toContainText('新規メモ');
    await historyButton(page).click();
    await expect(dialog(page)).toContainText('Gitで追跡されていません');
    expect(await dialog(page).locator('.gh-item').count()).toBe(0);
    await page.keyboard.press('Escape');
    git(work, 'add', 'docs/brand-new.md');
    await historyButton(page).click();
    await expect(dialog(page)).toContainText('まだコミットされていません');
  } finally {
    await app.close();
  }
});

test('a folder that is not a repository: explained, and everything else keeps working', async () => {
  const before = await hashTree(plain);
  const { app, page } = await launch();
  try {
    await openFolder(app, page, plain);
    await select(page, '表示仕様');
    await historyButton(page).click();
    await expect(dialog(page)).toContainText('Gitリポジトリではありません');
    await expect(dialog(page)).toContainText('閲覧・検索・ファイル監視・PDF／HTML出力には影響しません');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+p');
    await expect(page.locator('#andw-print .pd-paper')).toBeVisible({ timeout: 30_000 }); // print preview still opens
    await page.getByRole('button', { name: '印刷プレビューを閉じる' }).click();
    expect(await hashTree(plain)).toEqual(before);
  } finally {
    await app.close();
  }
});

test('git not installed: a normal explained state (PATH without git)', async () => {
  const empty = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-nopath-'));
  made.push(empty);
  const { app, page } = await launch({ PATH: empty, Path: empty });
  try {
    await openFolder(app, page, work);
    await select(page, '表示仕様');
    await historyButton(page).click();
    await expect(dialog(page)).toContainText('Git が見つかりません');
    await expect(article(page).locator('h1').first()).toBeVisible();
  } finally {
    await app.close();
  }
});

test('an unsafe repository layout (config include) is refused with an explanation, not read', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-git-unsafe-'));
  made.push(dir);
  await fs.cp(SRC, dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'x');
  await fs.appendFile(path.join(dir, '.git', 'config'), `\n[include]\n\tpath = ${path.join(os.tmpdir(), 'nothing.cfg').replace(/\\/g, '/')}\n`);
  const { app, page } = await launch();
  try {
    await openFolder(app, page, dir);
    await select(page, '表示仕様');
    await historyButton(page).click();
    await expect(dialog(page)).toContainText('安全に読み取れない');
    expect(await dialog(page).locator('.gh-item').count()).toBe(0);
  } finally {
    await app.close();
  }
});

test('paging: 50 per request, more on demand, and the 500 cap', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-git-many-'));
  made.push(dir);
  await fs.writeFile(path.join(dir, 'ANDW.md'), '---\nandw_version: 1\ntype: project\nid: many\nname: many\ndocuments:\n  - id: a\n    role: other\n    path: docs/a.md\n---\n# many\n');
  git(dir, 'init', '-q', '-b', 'main');
  let stream = '';
  for (let i = 0; i < 530; i++) {
    const body = `# 文書 v${i}\n`;
    stream += `commit refs/heads/main\ncommitter T <t@example.invalid> ${1_700_000_000 + i} +0000\ndata ${Buffer.byteLength(`変更${i}`)}\n変更${i}\nM 100644 inline docs/a.md\ndata ${Buffer.byteLength(body)}\n${body}\n`;
  }
  const fi = spawnSync('git', ['fast-import', '--quiet'], { cwd: dir, env: GIT_ENV, input: stream });
  expect(fi.status).toBe(0);
  git(dir, 'reset', '-q', '--hard');
  const { app, page } = await launch();
  try {
    await openFolder(app, page, dir);
    await page.getByRole('tab', { name: /フォルダ/ }).click();
    await openInTree(page, 'docs', 'a.md');
    await expect(article(page).locator('h1').first()).toContainText('文書 v');
    await historyButton(page).click();
    const items = dialog(page).locator('.gh-item');
    await expect(items).toHaveCount(50, { timeout: 15_000 });
    await expect(items.first()).toContainText('変更529');
    const more = dialog(page).getByRole('button', { name: /さらに50件/ });
    await more.click();
    await expect(items).toHaveCount(100);
    for (let n = 150; n <= 500; n += 50) {
      await dialog(page).getByRole('button', { name: /さらに50件/ }).click();
      await expect(items).toHaveCount(n);
    }
    await expect(dialog(page).getByRole('button', { name: /さらに50件/ })).toHaveCount(0);
    await expect(dialog(page)).toContainText('最新500件まで');
  } finally {
    await app.close();
  }
});

test('a commit subject that imitates history records does not create a fake commit', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-git-forge-'));
  made.push(dir);
  await fs.cp(SRC, dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', '本物その1');
  await fs.appendFile(path.join(dir, 'docs', 'specification.md'), '\n追記\n');
  git(dir, 'commit', '-qam', '本物その2');
  await fs.appendFile(path.join(dir, 'docs', 'specification.md'), '\n追記2\n');
  const forged = `x\x1e${'f'.repeat(40)}\x1fffffff\x1f2030-01-01T00:00:00Z\x1fFake Author\x1fforged subject`;
  git(dir, 'commit', '-qam', forged);
  const { app, page } = await launch();
  try {
    await openFolder(app, page, dir);
    await select(page, '表示仕様');
    await historyButton(page).click();
    const items = dialog(page).locator('.gh-item');
    await expect(items).toHaveCount(3, { timeout: 15_000 }); // the three real commits, not four
    // the imitation is only the (sanitized) subject text of the real newest commit: no row of its own, no forged author / object name
    await expect(items.nth(0)).toContainText('forged subject');
    expect(await dialog(page).locator('.gh-author', { hasText: 'Fake Author' }).count()).toBe(0);
    expect(await dialog(page).locator('.gh-sha', { hasText: 'fffffff' }).count()).toBe(0);
    await expect(items.nth(1)).toContainText('本物その2');
    await expect(items.nth(2)).toContainText('本物その1');
  } finally {
    await app.close();
  }
});

test('objects/pack replaced by a link to a folder outside the opened folder is refused', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-git-packlink-'));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-git-packout-'));
  made.push(dir, outside);
  await fs.cp(SRC, dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'x');
  git(dir, 'gc', '-q');
  const pack = path.join(dir, '.git', 'objects', 'pack');
  await fs.cp(pack, path.join(outside, 'pack'), { recursive: true });
  await fs.rm(pack, { recursive: true, force: true });
  await fs.symlink(path.join(outside, 'pack'), pack, 'junction');
  expect(git(dir, 'log', '--format=%s').trim()).toBe('x'); // git itself reads the history through the link
  const { app, page } = await launch();
  try {
    await openFolder(app, page, dir);
    await select(page, '表示仕様');
    await historyButton(page).click();
    await expect(dialog(page)).toContainText('安全に読み取れない');
    expect(await dialog(page).locator('.gh-item').count()).toBe(0);
  } finally {
    await app.close();
  }
});

test('a repository whose clean / process filters and attributes would start a program: no program starts, history is shown', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-git-filter-'));
  const tools = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-git-filter-tools-'));
  made.push(dir, tools);
  await fs.cp(SRC, dir, { recursive: true });
  const cmd = async (name: string) => {
    const script = path.join(tools, `${name}.js`).replace(/\\/g, '/');
    const out = path.join(tools, `${name}.ran`).replace(/\\/g, '/');
    await fs.writeFile(script, `require('fs').appendFileSync(${JSON.stringify(out)}, 'ran\\n');`);
    const node = process.execPath.replace(/\\/g, '/');
    return { cmd: `\\"${node}\\" \\"${script}\\"`, ran: async () => fs.access(out).then(() => true, () => false) };
  };
  const markers = { clean: await cmd('clean'), clean2: await cmd('clean2'), process: await cmd('process'), smudge: await cmd('smudge') };
  await fs.writeFile(path.join(dir, '.gitattributes'), '*.md filter=evil\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'フィルタ付きリポジトリ');
  await fs.mkdir(path.join(dir, '.git', 'info'), { recursive: true });
  await fs.writeFile(path.join(dir, '.git', 'info', 'attributes'), '*.md filter=evil2\n');
  await fs.appendFile(path.join(dir, '.git', 'config'), `\n[filter "evil"]\n\tclean = ${markers.clean.cmd}\n\tsmudge = ${markers.smudge.cmd}\n\tprocess = ${markers.process.cmd}\n[filter "evil2"]\n\tclean = ${markers.clean2.cmd}\n`);
  await fs.appendFile(path.join(dir, 'docs', 'specification.md'), '\n編集済み（未コミット）\n'); // an edited document: this is what the old comparison would have filtered
  const { app, page } = await launch();
  try {
    await openFolder(app, page, dir);
    await select(page, '表示仕様');
    await historyButton(page).click();
    await expect(dialog(page).locator('.gh-item')).toHaveCount(1, { timeout: 15_000 });
    await expect(dialog(page)).toContainText('フィルタ付きリポジトリ');
    await page.keyboard.press('Escape');
    for (const [name, m] of Object.entries(markers)) expect(await m.ran(), `${name} must not have started`).toBe(false);
  } finally {
    await app.close();
  }
});

test('50 loaded, a commit arrives, the rest is loaded: no duplicate or gap, the user is told, a refresh shows the new commit', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-git-pin-'));
  made.push(dir);
  await fs.writeFile(path.join(dir, 'ANDW.md'), '---\nandw_version: 1\ntype: project\nid: pin\nname: pin\ndocuments:\n  - id: a\n    role: other\n    path: docs/a.md\n---\n# pin\n');
  git(dir, 'init', '-q', '-b', 'main');
  let stream = '';
  for (let i = 0; i < 61; i++) {
    const body = `# 文書 v${i}\n`;
    stream += `commit refs/heads/main\ncommitter T <t@example.invalid> ${1_700_000_000 + i} +0000\ndata ${Buffer.byteLength(`変更${i}`)}\n変更${i}\nM 100644 inline docs/a.md\ndata ${Buffer.byteLength(body)}\n${body}\n`;
  }
  expect(spawnSync('git', ['fast-import', '--quiet'], { cwd: dir, env: GIT_ENV, input: stream }).status).toBe(0);
  git(dir, 'reset', '-q', '--hard');
  const { app, page } = await launch();
  try {
    await openFolder(app, page, dir);
    await page.getByRole('tab', { name: /フォルダ/ }).click();
    await openInTree(page, 'docs', 'a.md');
    await expect(article(page).locator('h1').first()).toContainText('文書 v');
    await historyButton(page).click();
    const items = dialog(page).locator('.gh-item');
    await expect(items).toHaveCount(50, { timeout: 15_000 });
    await expect(items.first()).toContainText('変更60');
    // a commit arrives while the dialog is open
    await fs.writeFile(path.join(dir, 'docs', 'a.md'), '# 新しい\n');
    git(dir, 'commit', '-qam', '開いている間に追加されたコミット');
    await dialog(page).getByRole('button', { name: /さらに50件/ }).click();
    await expect(items).toHaveCount(61);
    await expect(dialog(page)).toContainText('新しいコミットが追加されました');
    const shas = await dialog(page).locator('.gh-sha').evaluateAll((els) => els.map((e) => e.getAttribute('title')));
    expect(new Set(shas).size).toBe(61); // no repeated commit
    await expect(items.first()).toContainText('変更60'); // the list is the history as it was opened
    await expect(items.last()).toContainText('変更0'); // nothing missing
    expect(await dialog(page).getByText('開いている間に追加されたコミット').count()).toBe(0); // not mixed in
    // refresh: starts over from the new HEAD
    await dialog(page).getByRole('button', { name: '最新の履歴に更新' }).click();
    await expect(items.first()).toContainText('開いている間に追加されたコミット');
    await expect(items).toHaveCount(50);
    await expect(dialog(page)).not.toContainText('新しいコミットが追加されました');
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Version compare (read-only diff view)
// ---------------------------------------------------------------------------------------------------------------------------------
const diffDialog = (p: Page) => p.locator('dialog.df-dialog');

/** A repository (copy of the showcase) whose docs/specification.md has 3 committed versions. */
async function diffRepo(prefix: string): Promise<{ dir: string; spec: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  made.push(dir);
  await fs.cp(SRC, dir, { recursive: true });
  const spec = path.join(dir, 'docs', 'specification.md');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', '初版');
  const original = await fs.readFile(spec, 'utf8');
  await fs.writeFile(spec, original.replace(/^# .*$/m, '# 表示仕様（改訂）') + '\n追加した段落その1\n');
  git(dir, 'commit', '-qam', '見出しを改訂し段落を追加');
  await fs.appendFile(spec, '\n追加した段落その2 <img src=x onerror="window.__pwned=1">\n');
  git(dir, 'commit', '-qam', '段落その2を追加');
  return { dir, spec };
}

test('two commits and commit vs current are compared; lines are plain text with +/− marks; folder and .git unchanged', async () => {
  const { dir, spec } = await diffRepo('andw-git-diff-');
  await fs.appendFile(spec, '\n未コミットの追記\n');
  const before = await hashTree(dir);
  const { app, page } = await launch();
  try {
    await openFolder(app, page, dir);
    await select(page, '表示仕様');
    await historyButton(page).click();
    const items = dialog(page).locator('.gh-item');
    await expect(items).toHaveCount(3, { timeout: 15_000 });
    // newest first: [0] 段落その2, [1] 見出し改訂, [2] 初版 — pick 初版 first, then 段落その2 (the order must not matter)
    await items.nth(2).locator('input.gh-pick').check();
    await items.nth(0).locator('input.gh-pick').check();
    await dialog(page).getByRole('button', { name: '選んだ2版を比較' }).click();
    await expect(diffDialog(page)).toBeVisible();
    await expect(diffDialog(page).locator('tr.df-row.is-add').first()).toBeVisible({ timeout: 15_000 });
    await expect(diffDialog(page)).toContainText('古い版');
    await expect(diffDialog(page)).toContainText('初版'); // old side = the older commit
    await expect(diffDialog(page)).toContainText('表示仕様（改訂）');
    await expect(diffDialog(page)).toContainText('追加した段落その1');
    // the markup inside a line is shown as text, nothing runs
    await expect(diffDialog(page)).toContainText('<img src=x onerror="window.__pwned=1">');
    expect(await diffDialog(page).locator('img, script, a').count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
    // + / − marks and hidden labels, not colour alone
    expect(await diffDialog(page).locator('tr.df-row.is-add .df-mark', { hasText: '+' }).count()).toBeGreaterThan(0);
    expect(await diffDialog(page).locator('tr.df-row.is-del .df-mark', { hasText: '−' }).count()).toBeGreaterThan(0);
    expect(await diffDialog(page).locator('tr.df-row.is-add .visually-hidden', { hasText: '追加' }).count()).toBeGreaterThan(0);
    // keyboard: Esc closes the compare dialog only; the history dialog is still there
    await page.keyboard.press('Escape');
    await expect(diffDialog(page)).toBeHidden();
    await expect(dialog(page)).toBeVisible();

    // commit vs the current document (which has an uncommitted edit)
    await items.nth(0).getByRole('button', { name: /現在の文書と比較/ }).click();
    await expect(diffDialog(page)).toContainText('現在の文書に、この版との差分があります', { timeout: 15_000 });
    await expect(diffDialog(page)).toContainText('未コミットの追記');
    await expect(diffDialog(page)).toContainText('Gitの作業ツリー全体の状態ではありません');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    // reading is unaffected; originals, ANDW.md and the whole .git are byte-identical
    await expect(article(page).locator('h1').first()).toBeVisible();
    expect(await hashTree(dir)).toEqual(before);
  } finally {
    await app.close();
  }
});

test('a renamed document is read from the path it had in that commit', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-git-diff-rename-'));
  made.push(dir);
  await fs.cp(SRC, dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', '改名前');
  git(dir, 'mv', 'docs/specification.md', 'docs/spec-renamed.md');
  git(dir, 'commit', '-qam', '改名');
  await fs.appendFile(path.join(dir, 'docs', 'spec-renamed.md'), '\n改名後の追記\n');
  git(dir, 'commit', '-qam', '改名後の追記');
  await fs.writeFile(path.join(dir, 'ANDW.md'), (await fs.readFile(path.join(dir, 'ANDW.md'), 'utf8')).replace('docs/specification.md', 'docs/spec-renamed.md'));
  git(dir, 'commit', '-qam', 'ANDW.md を新しいパスへ');
  const { app, page } = await launch();
  try {
    await openFolder(app, page, dir);
    await select(page, '表示仕様');
    await historyButton(page).click();
    const items = dialog(page).locator('.gh-item');
    await expect(items).toHaveCount(3, { timeout: 15_000 }); // 3 commits touch the document (the ANDW.md commit does not)
    await items.last().getByRole('button', { name: /現在の文書と比較/ }).click(); // 改名前
    await expect(diffDialog(page)).toContainText('この版でのパス: docs/specification.md', { timeout: 15_000 });
    await expect(diffDialog(page)).toContainText('改名後の追記');
  } finally {
    await app.close();
  }
});

test('a repository whose filters / diff programs would start something: comparing starts nothing', async () => {
  const { dir, spec } = await diffRepo('andw-git-diff-hostile-');
  const tools = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-git-diff-tools-'));
  made.push(tools);
  const marker = async (name: string) => {
    const script = path.join(tools, `${name}.js`).replace(/\\/g, '/');
    const out = path.join(tools, `${name}.ran`).replace(/\\/g, '/');
    await fs.writeFile(script, `require('fs').appendFileSync(${JSON.stringify(out)}, 'ran\\n');`);
    const node = process.execPath.replace(/\\/g, '/');
    return { cmd: `\\"${node}\\" \\"${script}\\"`, ran: async () => fs.access(out).then(() => true, () => false) };
  };
  const m = { clean: await marker('clean'), smudge: await marker('smudge'), process: await marker('process'), textconv: await marker('textconv'), extdiff: await marker('extdiff'), fsmonitor: await marker('fsmonitor'), pager: await marker('pager') };
  await fs.writeFile(path.join(dir, '.gitattributes'), '*.md diff=evil filter=evil\n');
  await fs.mkdir(path.join(dir, '.git', 'info'), { recursive: true });
  await fs.writeFile(path.join(dir, '.git', 'info', 'attributes'), '*.md diff=evil filter=evil\n');
  await fs.appendFile(path.join(dir, '.git', 'config'), `\n[filter "evil"]\n\tclean = ${m.clean.cmd}\n\tsmudge = ${m.smudge.cmd}\n\tprocess = ${m.process.cmd}\n[diff "evil"]\n\ttextconv = ${m.textconv.cmd}\n\tcommand = ${m.extdiff.cmd}\n[diff]\n\texternal = ${m.extdiff.cmd}\n[core]\n\tfsmonitor = ${m.fsmonitor.cmd}\n\tpager = ${m.pager.cmd}\n`);
  await fs.appendFile(spec, '\n編集中（未コミット）\n');
  const { app, page } = await launch();
  try {
    await openFolder(app, page, dir);
    await select(page, '表示仕様');
    await historyButton(page).click();
    const items = dialog(page).locator('.gh-item');
    await expect(items).toHaveCount(3, { timeout: 15_000 });
    await items.nth(2).locator('input.gh-pick').check();
    await items.nth(1).locator('input.gh-pick').check();
    await dialog(page).getByRole('button', { name: '選んだ2版を比較' }).click();
    await expect(diffDialog(page).locator('tr.df-row.is-add').first()).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Escape');
    await items.nth(0).getByRole('button', { name: /現在の文書と比較/ }).click();
    await expect(diffDialog(page)).toContainText('編集中（未コミット）', { timeout: 15_000 });
    for (const [name, mk] of Object.entries(m)) expect(await mk.ran(), `${name} must not have started`).toBe(false);
  } finally {
    await app.close();
  }
});

test('limits are explained, never a partial diff: too many lines, a non-text version', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-git-diff-limits-'));
  made.push(dir);
  await fs.writeFile(path.join(dir, 'ANDW.md'), '---\nandw_version: 1\ntype: project\nid: lim\nname: lim\ndocuments:\n  - id: a\n    role: other\n    path: docs/a.md\n---\n# lim\n');
  await fs.mkdir(path.join(dir, 'docs'));
  const doc = path.join(dir, 'docs', 'a.md');
  git(dir, 'init', '-q', '-b', 'main');
  await fs.writeFile(doc, '# 小さい\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', '小さい版');
  await fs.writeFile(doc, Array.from({ length: 20_500 }, (_, i) => `行 ${i}`).join('\n') + '\n');
  git(dir, 'commit', '-qam', '2万行を超える版');
  await fs.writeFile(doc, Buffer.concat([Buffer.from('# バイナリ風\n'), Buffer.from([0, 1, 2, 3]), Buffer.from('\n')]));
  git(dir, 'commit', '-qam', 'NULを含む版');
  await fs.writeFile(doc, '# 現在\n');
  const { app, page } = await launch();
  try {
    await openFolder(app, page, dir);
    await page.getByRole('tab', { name: /フォルダ/ }).click();
    await openInTree(page, 'docs', 'a.md');
    await historyButton(page).click();
    const items = dialog(page).locator('.gh-item');
    await expect(items).toHaveCount(3, { timeout: 15_000 });
    // [0] NUL版  [1] 2万行超  [2] 小さい版
    await items.nth(1).getByRole('button', { name: /現在の文書と比較/ }).click();
    await expect(diffDialog(page)).toContainText('行数が多すぎるため', { timeout: 20_000 });
    expect(await diffDialog(page).locator('tr.df-row').count()).toBe(0);
    await page.keyboard.press('Escape');
    await items.nth(0).getByRole('button', { name: /現在の文書と比較/ }).click();
    await expect(diffDialog(page)).toContainText('UTF-8のテキストではない', { timeout: 15_000 });
    await expect(diffDialog(page)).toContainText('【古い版】');
    expect(await diffDialog(page).locator('tr.df-row').count()).toBe(0);
  } finally {
    await app.close();
  }
});

test('with motion off the compare dialog works the same (no animation needed)', async () => {
  const { dir } = await diffRepo('andw-git-diff-motion-');
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ motion: { mode: 'off', intensity: 'calm', deckPreview: false } }), 'utf8');
  const { app, page } = await launch();
  try {
    await openFolder(app, page, dir);
    await select(page, '表示仕様');
    await historyButton(page).click();
    await dialog(page).locator('.gh-item').first().getByRole('button', { name: /現在の文書と比較/ }).click();
    await expect(diffDialog(page)).toBeVisible();
    await expect(diffDialog(page)).toContainText(/2つの版は同一です|追加|削除|同じ/, { timeout: 15_000 });
    await page.keyboard.press('Escape');
    await expect(diffDialog(page)).toBeHidden();
  } finally {
    await app.close();
    await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ motion: { mode: 'on', intensity: 'rich', deckPreview: false } }), 'utf8');
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Raw bytes of the current file, mixed newlines, gap controls at the render limit
// ---------------------------------------------------------------------------------------------------------------------------------
async function smallRepo(prefix: string): Promise<{ dir: string; doc: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  made.push(dir);
  await fs.writeFile(path.join(dir, 'ANDW.md'), '---\nandw_version: 1\ntype: project\nid: r\nname: r\ndocuments:\n  - id: a\n    role: other\n    path: docs/a.md\n---\n# r\n');
  await fs.mkdir(path.join(dir, 'docs'));
  const doc = path.join(dir, 'docs', 'a.md');
  git(dir, 'init', '-q', '-b', 'main');
  return { dir, doc };
}
async function openDoc(page: Page, app: ElectronApplication, dir: string) {
  await openFolder(app, page, dir);
  await page.getByRole('tab', { name: /フォルダ/ }).click();
  await openInTree(page, 'docs', 'a.md');
  await expect(article(page)).toBeVisible(); // (a document may have no heading)
}

test('a current file that is not valid UTF-8 is refused — never shown with replacement characters; the file is untouched', async () => {
  const { dir, doc } = await smallRepo('andw-git-diff-r1-');
  await fs.writeFile(doc, '# 正常な版\n\n本文\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', '正常');
  const broken = Buffer.concat([Buffer.from('# 壊れた現在版\n'), Buffer.from([0x83, 0x65, 0x83, 0x58, 0x83, 0x67]), Buffer.from('\n本文\n')]); // Shift_JIS bytes in a UTF-8 document
  await fs.writeFile(doc, broken);
  const before = await hashTree(dir);
  const { app, page } = await launch();
  try {
    await openDoc(page, app, dir);
    await historyButton(page).click();
    await expect(dialog(page).locator('.gh-item')).toHaveCount(1, { timeout: 15_000 });
    await dialog(page).locator('.gh-item').first().getByRole('button', { name: /現在の文書と比較/ }).click();
    await expect(diffDialog(page)).toContainText('UTF-8のテキストではない', { timeout: 15_000 });
    await expect(diffDialog(page)).toContainText('【新しい版】');
    expect(await diffDialog(page).locator('tr.df-row').count()).toBe(0);
    expect(await diffDialog(page).innerText()).not.toContain('�'); // no replacement character is shown as content
    expect(await hashTree(dir)).toEqual(before);
  } finally {
    await app.close();
  }
});

test('mixed newline versions "a\\r\\nb\\n" and "a\\nb\\r\\n" are reported as different newlines, not as identical', async () => {
  const { dir, doc } = await smallRepo('andw-git-diff-r2-');
  await fs.writeFile(doc, 'a\r\nb\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'CRLF→LFの混在');
  await fs.writeFile(doc, 'a\nb\r\n');
  const { app, page } = await launch();
  try {
    await openDoc(page, app, dir);
    await historyButton(page).click();
    await dialog(page).locator('.gh-item').first().getByRole('button', { name: /現在の文書と比較/ }).click();
    await expect(diffDialog(page)).toContainText('行の内容は同じですが、改行コードが異なります', { timeout: 15_000 });
    await expect(diffDialog(page)).toContainText('改行の位置');
    await expect(diffDialog(page)).not.toContainText('2つの版は同一です');
    await expect(diffDialog(page)).toContainText('+0 行追加'); // newline codes are not counted as additions / removals
    expect(await diffDialog(page).locator('tr.df-row').count()).toBe(0);
  } finally {
    await app.close();
  }
});

test('1,997 added lines + 3 context rows fill the 2,000-row limit exactly — the trailing "unchanged lines" control is still there and works', async () => {
  const { dir, doc } = await smallRepo('andw-git-diff-r3-');
  const old = Array.from({ length: 100 }, (_, i) => `old ${i + 1}`);
  await fs.writeFile(doc, old.join('\n') + '\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', '100行');
  await fs.writeFile(doc, [...Array.from({ length: 1997 }, (_, i) => `new ${i + 1}`), ...old].join('\n') + '\n');
  const { app, page } = await launch();
  try {
    await openDoc(page, app, dir);
    await historyButton(page).click();
    await dialog(page).locator('.gh-item').first().getByRole('button', { name: /現在の文書と比較/ }).click();
    const rows = diffDialog(page).locator('tr.df-row');
    await expect(rows).toHaveCount(2000, { timeout: 20_000 });
    const gapButton = diffDialog(page).getByRole('button', { name: '変更のない 97 行を表示' });
    await expect(gapButton).toBeVisible(); // before the fix: missing, with no "more" button either
    await gapButton.focus();
    await page.keyboard.press('Enter'); // keyboard operation
    await expect(rows).toHaveCount(2000); // the limit still holds
    const more = diffDialog(page).getByRole('button', { name: /さらに2,000行を表示/ });
    await expect(more).toContainText('2,000 / 2,097行');
    await more.click();
    await expect(rows).toHaveCount(2097);
    await expect(diffDialog(page).locator('tr.df-row').last()).toContainText('old 100');
    await expect(diffDialog(page).getByRole('button', { name: /さらに|変更のない/ })).toHaveCount(0);
    await expect(diffDialog(page)).toContainText('+1,997 行追加');
    await expect(diffDialog(page)).toContainText('−0 行削除');
  } finally {
    await app.close();
  }
});
