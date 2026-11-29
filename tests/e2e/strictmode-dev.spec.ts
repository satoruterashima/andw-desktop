/**
 * Runs only against a *development* React build (StrictMode double-invokes
 * effects, which production builds do not): `npm run test:e2e:strictmode`.
 * Guards the Mermaid first-request regression found in review.
 */
import { _electron as electron, expect, test } from '@playwright/test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
test.skip(process.env.ANDW_DEV_BUILD !== '1', 'requires the development renderer build (npm run test:e2e:strictmode)');

test('dev build (StrictMode): Mermaid and image render on first open, and theme switching still works', async () => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-e2e-dev-'));
  const app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector('.app');
    // Prove this really is the dev React build (dev-only internals present), i.e. StrictMode double-effects are in play.
    const assets = path.join(ROOT, 'dist/renderer/assets');
    const mainBundle = (await fs.readdir(assets)).find((f) => /^main-.*.js$/.test(f))!;
    expect(await fs.readFile(path.join(assets, mainBundle), 'utf8')).toContain('react_stack_bottom_frame');
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [target] })) as typeof dialog.showOpenDialog;
    }, path.join(ROOT, 'tests/fixtures/showcase'));
    await page.keyboard.press('Control+o');
    await page.waitForSelector('.sidebar');
    await page.locator('.nav-item', { hasText: '文書ビューア 表示仕様' }).click();
    await expect(page.locator('[data-andw-document] .md-mermaid')).toHaveAttribute('data-status', 'ready', { timeout: 10_000 });
    await expect(page.locator('[data-andw-document] img.md-image')).toBeVisible();

    // Theme switch re-renders the same diagram under StrictMode.
    await page.keyboard.press('Control+,');
    const settings = page.getByRole('dialog');
    await settings.getByText('Light', { exact: true }).click();
    await page.getByRole('button', { name: '完了' }).click();
    await expect(page.locator('[data-andw-document] .md-mermaid')).toHaveAttribute('data-status', 'ready', { timeout: 10_000 });
  } finally {
    await app.close();
    await fs.rm(userData, { recursive: true, force: true });
  }
});

// The enable form of the local history under StrictMode (dev build): turning it on must finish (busy released, the view switches
// to the "on" state with the first version listed), turning it off / deleting must finish as well. A copy of the fixture, so there is no Git.
test('dev build (StrictMode): local history can be turned on, saves the first version, and can be deleted again', async () => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-e2e-dev-snap-ud-'));
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-e2e-dev-snap-work-'));
  await fs.cp(path.join(ROOT, 'tests/fixtures/showcase'), work, { recursive: true });
  const app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector('.app');
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [target] })) as typeof dialog.showOpenDialog;
    }, work);
    await page.keyboard.press('Control+o');
    await page.waitForSelector('.sidebar');
    await page.locator('.nav-item', { hasText: '表示仕様' }).first().click();
    await page.getByRole('button', { name: 'この文書のGit履歴' }).click();
    const dlg = page.locator('dialog.gh-dialog');
    await expect(dlg.locator('#gh-tab-local')).toHaveAttribute('aria-selected', 'true', { timeout: 15_000 });
    await dlg.locator('.snap-check input').check();
    await dlg.getByRole('button', { name: /ローカル履歴を有効にする/ }).click();
    await expect(dlg.locator('.snap-usage').first()).toContainText('ローカル履歴は有効です', { timeout: 15_000 });
    await expect(dlg.locator('.gh-item')).toHaveCount(1);
    await dlg.locator('summary', { hasText: 'ローカル履歴の管理' }).click();
    await dlg.getByRole('button', { name: /履歴を全て削除/ }).click();
    await dlg.locator('.snap-confirm .snap-check input').check();
    await dlg.getByRole('button', { name: '削除する' }).click();
    await expect(dlg.getByText(/を削除しました/)).toBeVisible({ timeout: 15_000 });
    await expect(dlg.getByRole('button', { name: '削除する' })).toHaveCount(0);
  } finally {
    await app.close();
    await fs.rm(userData, { recursive: true, force: true });
    await fs.rm(work, { recursive: true, force: true });
  }
});
