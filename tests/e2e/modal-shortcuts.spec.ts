/**
 * Global shortcuts vs. modals. While a modal (settings, ANDW.md wizard, search palette) is IN USE nothing behind it reacts to
 * Ctrl+R / F5 / Ctrl+P / Ctrl+K / Ctrl+, / Ctrl+Shift+E / Ctrl+\ / Alt+Left / Alt+Right / Ctrl+O; a dialog that is only playing its closing
 * animation never swallows Ctrl+K pressed right after. Real Electron over CDP (no physical input); temp folders only.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

let app: ElectronApplication;
let page: Page;
let userData: string;
let dir: string;

const project = `---\nandw_version: 1\ntype: project\nid: modal\nname: Modal\ndocuments:\n  - id: one\n    role: overview\n    path: one.md\n  - id: two\n    role: other\n    path: two.md\n---\n\n# Modal\n`;

test.beforeAll(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'andw-modal-')));
  await fs.writeFile(path.join(dir, 'ANDW.md'), project, 'utf8');
  await fs.writeFile(path.join(dir, 'one.md'), '# Doc One\n\nbody one\n', 'utf8');
  await fs.writeFile(path.join(dir, 'two.md'), '# Doc Two\n\nbody two\n', 'utf8');
});
test.afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined); });

async function launch(motion: Record<string, unknown> = { mode: 'off' }): Promise<void> {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-modal-ud-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ appearance: { mode: 'fixed', fixed: 'codex-ice-dark' }, motion }), 'utf8');
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1280, height: 900 });
  await app.evaluate(({ dialog }, t) => {
    const g = globalThis as Record<string, unknown>;
    g.__dialogCalls = 0;
    dialog.showOpenDialog = (async () => { g.__dialogCalls = (g.__dialogCalls as number) + 1; return { canceled: false, filePaths: [t] }; }) as typeof dialog.showOpenDialog;
  }, dir);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
}
async function quit(): Promise<void> { await app.close(); await fs.rm(userData, { recursive: true, force: true }); }
const calls = () => app.evaluate(() => (globalThis as Record<string, unknown>).__dialogCalls as number);
const resetCalls = () => app.evaluate(() => { (globalThis as Record<string, unknown>).__dialogCalls = 0; });
const h1 = () => page.locator('[data-andw-document] h1');

/** Reading doc two after doc one, so "back" would visibly change the screen. */
async function readTwoDocs(): Promise<void> {
  await page.locator('.sidebar').getByText('Doc One').first().click();
  await expect(h1()).toHaveText('Doc One');
  await page.locator('.sidebar').getByText('Doc Two').first().click();
  await expect(h1()).toHaveText('Doc Two');
}
const KEYS = ['Control+r', 'F5', 'Control+p', 'Control+k', 'Control+,', 'Control+Shift+e', 'Control+\\', 'Alt+ArrowLeft', 'Alt+ArrowRight', 'Control+o'];

/** Presses every global shortcut and proves none of them acted on the screen behind the modal. */
async function expectNothingBehind(modal: string): Promise<void> {
  await resetCalls();
  const outlineBefore = await page.evaluate(() => document.querySelector('.app')?.className ?? '');
  for (const k of KEYS) {
    await page.keyboard.press(k);
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(400);
  expect(await calls(), `${modal}: Ctrl+O opened no folder dialog`).toBe(0);
  await expect(page.locator('.toast', { hasText: '最新の内容に更新' }), `${modal}: Ctrl+R / F5 did not reload`).toHaveCount(0);
  await expect(page.locator('.pp-bar'), `${modal}: Ctrl+P did not open the print preview`).toHaveCount(0);
  expect(await page.evaluate(() => document.querySelectorAll('dialog[open]').length), `${modal}: exactly the one modal is open`).toBe(1);
  expect(await page.evaluate(() => document.querySelector('.app')?.className ?? ''), `${modal}: the app layout (source pane / outline classes) did not change`).toBe(outlineBefore);
  expect(await page.evaluate(() => document.querySelector('[data-andw-document] h1')?.textContent), `${modal}: Alt+Left / Alt+Right did not navigate`).toBe('Doc Two');
}

test('settings open: no global shortcut acts behind it; after closing they all work again', async () => {
  await launch();
  await readTwoDocs();
  await page.keyboard.press('Control+,');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expectNothingBehind('settings');
  await page.getByRole('button', { name: '完了' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  // control: the same keys DO work when no modal is in use
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(h1()).toHaveText('Doc One');
  await page.keyboard.press('Control+r');
  await expect(page.locator('.toast', { hasText: '最新の内容に更新' })).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(page.locator('dialog.palette')).toBeVisible();
  await quit();
});

test('ANDW.md wizard open: no global shortcut acts behind it', async () => {
  const bare = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'andw-modal-bare-')));
  try {
    await fs.writeFile(path.join(bare, 'one.md'), '# Doc One\n', 'utf8');
    await fs.writeFile(path.join(bare, 'two.md'), '# Doc Two\n', 'utf8');
    await launch();
    await app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, bare);
    await page.keyboard.press('Control+o'); // the stub counts nothing now; opens the Quick View folder
    await expect(page.locator('.overview-title')).toHaveText(path.basename(bare));
    await page.locator('.sidebar').getByText('one.md').first().click();
    await expect(h1()).toHaveText('Doc One');
    await page.locator('.sidebar').getByText('two.md').first().click();
    await expect(h1()).toHaveText('Doc Two');
    await page.getByRole('button', { name: /概要/ }).first().click(); // back to the Overview, which carries the ANDW.md settings
    await page.locator('.setup-row[data-target="root"]').getByRole('button', { name: 'ANDWで初期設定' }).click();
    await expect(page.locator('dialog.sw-dialog')).toBeVisible(); // the wizard itself (not a stand-in)
    await expect(page.locator('dialog[open]')).toHaveCount(1);
    await app.evaluate(() => { (globalThis as Record<string, unknown>).__dialogCalls = 0; });
    for (const k of ['Control+r', 'F5', 'Control+p', 'Control+k', 'Control+Shift+e', 'Alt+ArrowLeft', 'Control+o']) {
      await page.keyboard.press(k);
      await page.waitForTimeout(60);
    }
    await page.waitForTimeout(300);
    expect(await calls()).toBe(0);
    await expect(page.locator('.pp-bar')).toHaveCount(0);
    await expect(page.locator('dialog[open]')).toHaveCount(1);
    await quit();
  } finally {
    await fs.rm(bare, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('search palette open: Ctrl+, / Ctrl+P / Ctrl+R / Ctrl+O / Alt+Left do nothing behind it', async () => {
  await launch();
  await readTwoDocs();
  await page.keyboard.press('Control+k');
  await expect(page.locator('dialog.palette')).toBeVisible();
  await resetCalls();
  for (const k of ['Control+,', 'Control+p', 'Control+r', 'F5', 'Control+Shift+e', 'Alt+ArrowLeft', 'Control+o']) {
    await page.keyboard.press(k);
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(300);
  expect(await calls()).toBe(0);
  await expect(page.getByRole('dialog', { name: /表示設定|設定/ })).toHaveCount(0);
  await expect(page.locator('.pp-bar')).toHaveCount(0);
  await expect(page.locator('.toast', { hasText: '最新の内容に更新' })).toHaveCount(0);
  expect(await page.evaluate(() => document.querySelector('[data-andw-document] h1')?.textContent)).toBe('Doc Two');
  await quit();
});

test('Rich motion: Ctrl+K pressed while the palette is still closing (animation) re-opens it; Ctrl+O is still held back during that moment', async () => {
  await launch({ mode: 'on', intensity: 'rich' });
  await readTwoDocs();
  let reopened = 0;
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Control+k');
    await expect(page.locator('dialog.palette')).toBeVisible();
    await page.keyboard.type('Doc');
    await page.keyboard.press('Enter'); // picks a result: React state closes at once, the DOM dialog is still open for the way-back animation
    await page.keyboard.press('Control+k'); // immediately
    const open = await page.waitForFunction(() => (document.querySelector('dialog.palette') as HTMLDialogElement | null)?.open === true, undefined, { timeout: 3000 }).then(() => true, () => false);
    if (open) reopened++;
    await page.waitForTimeout(500);
    if (await page.locator('dialog.palette[open]').count()) { await page.keyboard.press('Enter'); await page.waitForTimeout(600); }
  }
  expect(reopened, 'Ctrl+K right after closing re-opened the palette every time').toBe(5);
  await resetCalls();
  await page.keyboard.press('Control+k');
  await expect(page.locator('dialog.palette')).toBeVisible();
  await page.keyboard.type('Doc');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+o'); // while it is closing: still no folder dialog
  await page.waitForTimeout(300);
  expect(await calls()).toBe(0);
  await quit();
});
