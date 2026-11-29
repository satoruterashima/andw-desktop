/**
 * Restoring a past version into the document, in the real Electron app. ONLY temporary copies of the fixture are used (never a user's
 * document, never this repository's Git). Driven through the page: no physical mouse / keyboard, no desktop focus needed.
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

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: '作者', GIT_AUTHOR_EMAIL: 'a@example.invalid', GIT_COMMITTER_NAME: '作者', GIT_COMMITTER_EMAIL: 'a@example.invalid' };
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, env: GIT_ENV, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
};
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

let userData: string;
const made: string[] = [];
const article = (p: Page) => p.locator('article.doc-sheet:not(.is-leaving)');
const gh = (p: Page) => p.locator('dialog.gh-dialog');
const df = (p: Page) => p.locator('dialog.df-dialog');
const rs = (p: Page) => p.locator('dialog.rs-dialog');
const bakCount = async (): Promise<number> => (await fs.readdir(path.join(userData, 'restore-backups'), { recursive: true }).catch(() => [] as string[])).filter((n) => n.endsWith('.bak')).length;
const specOf = (dir: string) => path.join(dir, 'docs', 'specification.md');

async function hashTree(dir: string, skip: (rel: string) => boolean = () => false): Promise<Record<string, string>> {
  const res: Record<string, string> = {};
  const walk = async (d: string) => {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p);
      if (skip(rel)) continue;
      if (e.isDirectory()) await walk(p);
      else res[rel] = sha(await fs.readFile(p));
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
async function openDoc(p: Page) {
  await p.locator('.nav-item', { hasText: '表示仕様' }).first().click();
  await expect(article(p).locator('h1').first()).toBeVisible();
}
async function copyFixture(name: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `andw-restore-${name}-`));
  made.push(dir);
  await fs.cp(SRC, dir, { recursive: true });
  return dir;
}

test.beforeAll(async () => {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-restore-ud-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ motion: { mode: 'on', intensity: 'rich', deckPreview: false } }), 'utf8');
  made.push(userData);
});
test.afterAll(async () => {
  await Promise.all(made.map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => undefined)));
});

test('Git version → current document: preview writes nothing, confirmation is required, bytes come back exactly, a backup exists, Git is untouched', async () => {
  const work = await copyFixture('git');
  git(work, 'init', '-q', '-b', 'main');
  const old = Buffer.from(await fs.readFile(specOf(work)));
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'one');
  const c1 = git(work, 'rev-parse', 'HEAD').trim();
  await fs.writeFile(specOf(work), Buffer.concat([old, Buffer.from('\r\nコミットされた追記\r\n')]));
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'two');
  const c2 = git(work, 'rev-parse', 'HEAD').trim();
  const refs = git(work, 'for-each-ref');
  await fs.appendFile(specOf(work), '\n保存していない作業中の追記\n');
  const current = await fs.readFile(specOf(work));
  const others = await hashTree(work, (r) => r.startsWith('.git') || r.endsWith('specification.md'));

  const { app, page } = await launch();
  try {
    await openFolder(app, page, work);
    await openDoc(page);
    await page.getByRole('button', { name: 'この文書のGit履歴' }).click();
    await expect(gh(page).locator('.gh-item')).toHaveCount(2, { timeout: 15_000 });
    // the oldest commit (last row) vs the current document
    await gh(page).locator('.gh-item').nth(1).getByRole('button', { name: /現在の文書と比較/ }).click();
    await expect(df(page).locator('tr.df-row').first()).toBeVisible({ timeout: 15_000 });
    await df(page).getByRole('button', { name: /この版に復元/ }).click();

    // preview: explained, nothing written yet
    await expect(rs(page)).toBeVisible();
    await expect(rs(page).locator('.rs-warn')).toBeVisible({ timeout: 15_000 });
    await expect(rs(page)).toContainText('docs/specification.md');
    await expect(rs(page)).toContainText('暗号化されません');
    await expect(rs(page)).toContainText(path.join(userData, 'restore-backups'));
    const confirmBtn = rs(page).getByRole('button', { name: 'この版で文書を置き換える' });
    await expect(confirmBtn).toBeDisabled();
    expect((await fs.readFile(specOf(work))).equals(current)).toBe(true);
    expect(await fs.access(path.join(userData, 'restore-backups')).then(() => true, () => false)).toBe(false);

    // confirm
    await rs(page).locator('.rs-confirm input').check();
    await confirmBtn.click();
    await expect(rs(page)).toContainText('復元しました', { timeout: 15_000 });
    await expect(rs(page)).toContainText('一致することを確認しました');

    // the file: exactly the old bytes
    const after = await fs.readFile(specOf(work));
    expect(after.equals(old)).toBe(true);
    // the previous file is backed up byte for byte
    const backups = (await fs.readdir(path.join(userData, 'restore-backups'), { recursive: true })).filter((n) => n.endsWith('.bak'));
    expect(backups).toHaveLength(1);
    const bak = await fs.readFile(path.join(userData, 'restore-backups', backups[0]!));
    expect(bak.equals(current)).toBe(true);
    // nothing else changed; Git untouched
    expect(await hashTree(work, (r) => r.startsWith('.git') || r.endsWith('specification.md'))).toEqual(others);
    expect(git(work, 'rev-parse', 'HEAD').trim()).toBe(c2);
    expect(git(work, 'for-each-ref')).toBe(refs);
    expect(c1).not.toBe(c2);
    expect(git(work, 'status', '--porcelain').replace(/\n$/, '')).toBe(' M docs/specification.md');

    // the screen follows: the document view and the comparison are refreshed
    await rs(page).locator('.dialog-foot').getByRole('button', { name: '閉じる' }).click();
    await expect(rs(page)).toBeHidden();
    await expect(df(page)).toContainText('2つの版は同一です', { timeout: 15_000 });
    await expect(article(page)).not.toContainText('保存していない作業中の追記');
  } finally {
    await app.close();
  }
});

test('local snapshot (no Git): restore the older version; a double click restores once; the folder\'s other files are byte-identical', async () => {
  const work = await copyFixture('snap');
  const first = await fs.readFile(specOf(work));
  const { app, page } = await launch();
  try {
    await openFolder(app, page, work);
    await openDoc(page);
    await page.getByRole('button', { name: 'この文書のGit履歴' }).click();
    await expect(gh(page).locator('#gh-tab-local')).toHaveAttribute('aria-selected', 'true', { timeout: 15_000 });
    await gh(page).locator('.snap-check input').check();
    await gh(page).getByRole('button', { name: /ローカル履歴を有効にする/ }).click();
    await expect(gh(page).locator('.gh-item')).toHaveCount(1, { timeout: 15_000 });
    await page.keyboard.press('Escape');
    await expect(gh(page)).toBeHidden();
    // an edit → a second version
    await fs.appendFile(specOf(work), '\nスナップショット後の追記\n');
    await expect.poll(async () => {
      await page.getByRole('button', { name: 'この文書のGit履歴' }).click();
      await expect(gh(page).locator('.snap-usage').first()).toBeVisible({ timeout: 15_000 });
      const n = await gh(page).locator('.gh-item').count();
      await page.keyboard.press('Escape');
      await expect(gh(page)).toBeHidden();
      return n;
    }, { timeout: 40_000, intervals: [1500] }).toBe(2);
    await fs.appendFile(specOf(work), '\nまだ保存されていない現在の追記\n');
    const current = await fs.readFile(specOf(work));
    const others = await hashTree(work, (r) => r.endsWith('specification.md'));

    await page.getByRole('button', { name: 'この文書のGit履歴' }).click();
    await expect(gh(page).locator('.gh-item')).toHaveCount(2, { timeout: 15_000 });
    await gh(page).locator('.gh-item').nth(1).getByRole('button', { name: /現在の文書と比較/ }).click();
    await expect(df(page).locator('tr.df-row').first()).toBeVisible({ timeout: 15_000 });
    await df(page).getByRole('button', { name: /この版に復元/ }).click();
    await expect(rs(page).locator('.rs-warn')).toBeVisible({ timeout: 15_000 });
    await rs(page).locator('.rs-confirm input').check();
    const confirmBtn = rs(page).getByRole('button', { name: 'この版で文書を置き換える' });
    await confirmBtn.dblclick(); // a double click: still ONE restore
    await expect(rs(page)).toContainText('復元しました', { timeout: 15_000 });

    expect((await fs.readFile(specOf(work))).equals(first)).toBe(true);
    const backups = (await fs.readdir(path.join(userData, 'restore-backups'), { recursive: true })).filter((n) => n.endsWith('.bak'));
    const mine = await Promise.all(backups.map((n) => fs.readFile(path.join(userData, 'restore-backups', n))));
    expect(mine.filter((b) => b.equals(current))).toHaveLength(1);
    expect(await hashTree(work, (r) => r.endsWith('specification.md'))).toEqual(others);
  } finally {
    await app.close();
  }
});

test('the document is changed by another program after the preview: the restore is refused, nothing is overwritten, the other change survives', async () => {
  const work = await copyFixture('race');
  git(work, 'init', '-q', '-b', 'main');
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'one');
  await fs.appendFile(specOf(work), '\n二つ目のコミット\n');
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'two');
  const { app, page } = await launch();
  try {
    await openFolder(app, page, work);
    await openDoc(page);
    await page.getByRole('button', { name: 'この文書のGit履歴' }).click();
    await expect(gh(page).locator('.gh-item')).toHaveCount(2, { timeout: 15_000 });
    await gh(page).locator('.gh-item').nth(1).getByRole('button', { name: /現在の文書と比較/ }).click();
    await expect(df(page).locator('tr.df-row').first()).toBeVisible({ timeout: 15_000 });
    await df(page).getByRole('button', { name: /この版に復元/ }).click();
    await expect(rs(page).locator('.rs-warn')).toBeVisible({ timeout: 15_000 });
    await rs(page).locator('.rs-confirm input').check();
    const bakBefore = await bakCount();
    // another program writes between the preview and the click
    await fs.appendFile(specOf(work), '\n他のプログラムが書いた行\n');
    const changed = await fs.readFile(specOf(work));
    await rs(page).getByRole('button', { name: 'この版で文書を置き換える' }).click();
    await expect(rs(page).locator('[role="alert"]')).toContainText('変更されていました', { timeout: 15_000 });
    await expect(rs(page)).not.toContainText('復元しました');
    expect((await fs.readFile(specOf(work))).equals(changed)).toBe(true);
    expect(await bakCount()).toBe(bakBefore); // no backup is made for a restore that did not happen
  } finally {
    await app.close();
  }
});
