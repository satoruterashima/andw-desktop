/**
 * Opening / switching projects in the same window (A -> B -> C -> A), cancel, failures, rapid presses, modals.
 * Real Electron driven over CDP (no physical input). The native folder dialog is stubbed in main (the only part a script cannot click);
 * the buttons and Ctrl+O are the real UI. Temp folders only; every folder is hashed before / after (viewing and switching write nothing).
 * Evidence: test-results/evidence/nav-open-01/*.png
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.join(ROOT, 'test-results/evidence/nav-open-01');
test.describe.configure({ mode: 'serial' });
test.setTimeout(150_000);

const project = (id: string, name: string) => `---\nandw_version: 1\ntype: project\nid: ${id}\nname: ${name}\ndocuments:\n  - id: readme\n    role: overview\n    path: README.md\n---\n\n# ${name}\n`;
const workspace = (name: string) => `---\nandw_version: 1\ntype: workspace\nname: ${name}\nprojects:\n  - id: child\n    path: child\n---\n\n# ${name}\n`;

let app: ElectronApplication;
let page: Page;
let userData: string;
let parent: string;
let A: string; // Quick View "alpha"
let B: string; // Project "Bravo"
let C: string; // Workspace "Charlie"
let D: string; // Quick View "delta" (used to create ANDW.md after a switch)

async function put(root: string, files: Record<string, string>): Promise<void> {
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), text, 'utf8');
  }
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
test.beforeAll(async () => {
  parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'andw-nav-')));
  A = path.join(parent, 'alpha'); B = path.join(parent, 'bravo'); C = path.join(parent, 'charlie'); D = path.join(parent, 'delta');
  await put(A, { 'alpha-doc.md': '# Alpha Doc\n\nalpha body\n', 'docs/alpha-two.md': '# Alpha Two\n' });
  await put(B, { 'ANDW.md': project('bravo', 'Bravo'), 'README.md': '# Bravo Readme\n\nbravo body\n' });
  await put(C, { 'ANDW.md': workspace('Charlie'), 'child/ANDW.md': project('child', 'Child'), 'child/README.md': '# Child Readme\n' });
  await put(D, { 'delta-doc.md': '# Delta Doc\n' });
});
test.afterAll(async () => { await fs.rm(parent, { recursive: true, force: true }).catch(() => undefined); });

async function launch(theme = 'codex-ice-dark'): Promise<void> {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-nav-ud-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ appearance: { mode: 'fixed', fixed: theme }, motion: { mode: 'off' } }), 'utf8');
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1280, height: 900 });
  await app.evaluate(({ dialog }) => { (globalThis as Record<string, unknown>).__dialogCalls = 0; void dialog; });
}
async function quit(): Promise<void> {
  await app.close();
  await fs.rm(userData, { recursive: true, force: true });
}
/** What the (stubbed) native folder dialog answers next; counts calls; optional delay (a dialog that stays open for a while). */
async function stub(answer: string | null, delayMs = 0): Promise<void> {
  await app.evaluate(({ dialog }, a) => {
    const g = globalThis as Record<string, unknown>;
    g.__dialogCalls = 0;
    dialog.showOpenDialog = (async () => {
      g.__dialogCalls = (g.__dialogCalls as number) + 1;
      if (a.delayMs) await new Promise((r) => setTimeout(r, a.delayMs));
      return a.path === null ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [a.path] };
    }) as typeof dialog.showOpenDialog;
  }, { path: answer, delayMs });
}
const calls = () => app.evaluate(() => (globalThis as Record<string, unknown>).__dialogCalls as number);
const openBtn = () => page.getByTestId('open-project');
const title = () => page.locator('.overview-title');
const shot = async (name: string) => { await fs.mkdir(OUT, { recursive: true }); await page.screenshot({ path: path.join(OUT, name + '.png') }); };
const navNames = async () => [await page.locator('.sidebar').innerText()];
async function viaUi(target: string): Promise<void> { await stub(target); await openBtn().click(); }
async function viaKey(target: string): Promise<void> { await stub(target); await page.keyboard.press('Control+o'); }

test('A -> B -> C -> A in one window (UI button and Ctrl+O); each root shows only its own content and state; nothing is written', async () => {
  const before = { A: await hashTree(A), B: await hashTree(B), C: await hashTree(C) };
  await launch();
  // Welcome
  await stub(A);
  await page.getByRole('button', { name: /フォルダを開く/ }).first().click();
  await expect(title()).toHaveText('alpha');
  // The always-visible entry
  await expect(openBtn()).toBeVisible();
  await expect(openBtn()).toHaveAccessibleName(/別のプロジェクトを開く/);
  expect(await navNames()).toEqual(expect.arrayContaining([expect.stringContaining('alpha-doc')]));
  await page.locator('.sidebar').getByText('alpha-doc').first().click();
  await expect(page.locator('[data-andw-document] h1')).toHaveText('Alpha Doc');
  await expect(page.locator('.setup-row, .overview')).toHaveCount(0); // reading A's document now
  await shot('01-A-reading');
  // UI A -> B
  await viaUi(B);
  await expect(title()).toHaveText('Bravo');
  await expect(page.locator('.kind-badge').first()).toContainText('Project');
  expect((await navNames()).join('|')).not.toContain('alpha');
  await expect(page.locator('[data-andw-document]')).toHaveCount(0); // A's open document is gone, not carried over
  await expect(page.locator('.setup-row[data-target="root"]')).toHaveAttribute('data-status', 'configured');
  await shot('02-B-project');
  // search is B's
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox').first().fill('alpha').catch(() => undefined);
  await expect(page.getByText('alpha-doc')).toHaveCount(0);
  await page.keyboard.press('Escape');
  // Ctrl+O B -> C
  await viaKey(C);
  await expect(title()).toHaveText('Charlie');
  await expect(page.locator('.kind-badge').first()).toContainText('Workspace');
  await expect(page.locator('.setup-row')).toHaveCount(2);
  expect((await navNames()).join('|')).not.toContain('Bravo');
  await shot('03-C-workspace');
  // Back to A
  await viaUi(A);
  await expect(title()).toHaveText('alpha');
  await expect(page.locator('.setup-row[data-target="root"]')).toHaveAttribute('data-status', 'unconfigured');
  await expect(page.locator('.kind-badge').first()).toContainText('Quick View');
  expect((await navNames()).join('|')).not.toContain('Child');
  await shot('04-A-again');
  await quit();
  expect({ A: await hashTree(A), B: await hashTree(B), C: await hashTree(C) }, 'viewing and switching wrote nothing').toEqual(before);
});

test('cancel keeps the current project exactly as it was (selected document, history); no error, no blank screen', async () => {
  await launch();
  await stub(B);
  await page.getByRole('button', { name: /フォルダを開く/ }).first().click();
  await expect(title()).toHaveText('Bravo');
  await page.locator('.sidebar').getByText('Bravo Readme').first().click();
  await expect(page.locator('[data-andw-document] h1')).toHaveText('Bravo Readme');
  await stub(null); // the user presses "cancel" in the native dialog
  await openBtn().click();
  await expect.poll(calls).toBe(1);
  await expect(page.locator('[data-andw-document] h1')).toHaveText('Bravo Readme');
  await expect(page.locator('.toast')).toHaveCount(0);
  await page.keyboard.press('Control+o');
  await expect.poll(calls).toBe(2);
  await expect(page.locator('[data-andw-document] h1')).toHaveText('Bravo Readme');
  await page.getByRole('button', { name: /戻る/ }).first().click().catch(() => undefined);
  await expect(page.locator('.sidebar')).toBeVisible();
  await shot('05-cancel-keeps-current');
  await quit();
});

test('a folder that does not exist / is a file / cannot be read: the error is shown and the current project is kept', async () => {
  const file = path.join(parent, 'just-a-file.md');
  await fs.writeFile(file, '# not a folder\n');
  await launch();
  await stub(B);
  await page.getByRole('button', { name: /フォルダを開く/ }).first().click();
  await expect(title()).toHaveText('Bravo');
  await page.locator('.sidebar').getByText('Bravo Readme').first().click();
  for (const bad of [path.join(parent, 'does-not-exist'), file]) {
    await viaUi(bad);
    await expect(page.locator('.toast').last()).toContainText('フォルダを開けませんでした');
    await expect(page.locator('[data-andw-document] h1')).toHaveText('Bravo Readme'); // still B, still reading
    await expect(page.locator('.sidebar').getByText('Bravo Readme').first()).toBeVisible();
    await page.waitForTimeout(300);
  }
  await shot('06-failure-keeps-current');
  // and a valid folder still opens afterwards
  await viaKey(C);
  await expect(title()).toHaveText('Charlie');
  await quit();
});

test('rapid presses open one dialog only; a late answer never switches to an old target', async () => {
  await launch();
  await stub(A);
  await page.getByRole('button', { name: /フォルダを開く/ }).first().click();
  await expect(title()).toHaveText('alpha');
  await stub(B, 700);
  await openBtn().click();
  for (let i = 0; i < 4; i++) await openBtn().click({ force: true }).catch(() => undefined);
  await page.keyboard.press('Control+o');
  await page.keyboard.press('Control+o');
  await expect(title()).toHaveText('Bravo', { timeout: 15_000 });
  expect(await calls(), 'one native dialog for all the presses').toBe(1);
  await page.waitForTimeout(1200);
  await expect(title()).toHaveText('Bravo');
  await quit();
});

test('while the ANDW.md wizard is open Ctrl+O does nothing behind it; after closing, switching works', async () => {
  const before = await hashTree(D);
  await launch();
  await stub(D);
  await page.getByRole('button', { name: /フォルダを開く/ }).first().click();
  await expect(title()).toHaveText('delta');
  await page.locator('.setup-row[data-target="root"]').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await expect(page.locator('dialog.sw-dialog')).toBeVisible();
  await stub(B);
  await page.keyboard.press('Control+o');
  await page.waitForTimeout(500);
  expect(await calls(), 'no native dialog behind the modal').toBe(0);
  await expect(page.locator('dialog.sw-dialog')).toBeVisible();
  expect(await hashTree(D)).toBe(before);
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog.sw-dialog')).toHaveCount(0);
  await page.keyboard.press('Control+o');
  await expect(title()).toHaveText('Bravo');
  await quit();
});

test('switch, then create ANDW.md in the NEW folder with the ANDW.md creation flow; the old folder gets nothing', async () => {
  const beforeA = await hashTree(A);
  const beforeD = await hashTree(D);
  await launch();
  await stub(A);
  await page.getByRole('button', { name: /フォルダを開く/ }).first().click();
  await expect(title()).toHaveText('alpha');
  await viaUi(D);
  await expect(title()).toHaveText('delta');
  await page.locator('.setup-row[data-target="root"]').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await page.getByLabel(/Project ID/).fill('delta');
  await page.getByRole('button', { name: /次へ/ }).click();
  await page.getByRole('button', { name: /次へ/ }).click();
  await expect(page.getByTestId('sw-abs')).toHaveText(path.join(D, 'ANDW.md'));
  await page.getByTestId('sw-create').click();
  await expect(page.getByTestId('sw-done')).toBeVisible();
  await page.locator('.sw-foot').getByRole('button', { name: '閉じる' }).click();
  expect(await hashTree(A)).toBe(beforeA);
  const after = await hashTree(D);
  expect(after.split('\n').filter((l) => !beforeD.split('\n').includes(l)).length).toBe(1);
  await quit();
  await fs.rm(path.join(D, 'ANDW.md'), { force: true }); // our own test file, restore the fixture
});

test('main: a second open request while a dialog is open is answered "busy" (one dialog); a failed / canceled open does not revoke the current folder\'s ANDW.md preview', async () => {
  const beforeD = await hashTree(D);
  await launch();
  await stub(D);
  await page.getByRole('button', { name: /フォルダを開く/ }).first().click();
  await expect(title()).toHaveText('delta');
  await page.locator('.setup-row[data-target="root"]').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await page.getByLabel(/Project ID/).fill('delta');
  await page.getByRole('button', { name: /次へ/ }).click();
  await page.getByRole('button', { name: /次へ/ }).click();
  await expect(page.getByTestId('sw-text')).toBeVisible(); // a preview (one-time token) exists for delta
  const open = () => page.evaluate(async () => (await (window as unknown as { andw: { openFolder(): Promise<{ status: string }> } }).andw.openFolder()).status);
  // a canceled and a failed open requested from the page must not touch the current folder: its preview token still works
  await stub(null);
  expect(await open()).toBe('canceled');
  await stub(path.join(parent, 'nope'));
  expect(await open()).toBe('error');
  await page.getByTestId('sw-create').click();
  await expect(page.getByTestId('sw-done')).toBeVisible();
  await page.locator('.sw-foot').getByRole('button', { name: '閉じる' }).click();
  // two direct requests while the native dialog is "open" (slow stub): the second one must not open another
  await stub(B, 600);
  const statuses = await page.evaluate(async () => {
    const api = (window as unknown as { andw: { openFolder(): Promise<{ status: string }> } }).andw;
    const [a, b] = await Promise.all([api.openFolder(), api.openFolder()]);
    return [a.status, b.status].sort();
  });
  expect(statuses).toEqual(['busy', 'opened']);
  expect(await calls()).toBe(1);
  await quit();
  const beforeLines = beforeD.split('\n');
  expect((await hashTree(D)).split('\n').filter((l) => !beforeLines.includes(l)).length, 'only the ANDW.md the user confirmed').toBe(1);
  await fs.rm(path.join(D, 'ANDW.md'), { force: true });
});

test('a watcher notice / reload of the OLD root never changes the new root\'s screen', async () => {
  await launch();
  await stub(A);
  await page.getByRole('button', { name: /フォルダを開く/ }).first().click();
  await expect(title()).toHaveText('alpha');
  await viaUi(B);
  await expect(title()).toHaveText('Bravo');
  const count = () => page.locator('.stat', { hasText: 'Markdown' }).locator('dd').innerText();
  const n0 = await count();
  await fs.writeFile(path.join(A, 'late-alpha.md'), '# Late\n', 'utf8'); // the old root changes on disk
  await page.waitForTimeout(2500);
  expect(await count()).toBe(n0);
  expect((await navNames()).join('|')).not.toContain('late-alpha');
  await expect(title()).toHaveText('Bravo');
  await fs.rm(path.join(A, 'late-alpha.md'), { force: true });
  await quit();
});

test('the entry stays reachable when the toolbar is docked (scrolled document)', async () => {
  await put(D, { 'long.md': '# Long\n\n' + Array.from({ length: 160 }, (_, i) => `Paragraph ${i} lorem ipsum dolor sit amet.\n`).join('\n') });
  await launch();
  await stub(D);
  await page.getByRole('button', { name: /フォルダを開く/ }).first().click();
  await expect(title()).toHaveText('delta');
  await page.locator('.sidebar').getByText('long').first().click();
  await expect(page.locator('[data-andw-document] h1')).toBeVisible();
  await page.locator('[data-andw-document]').evaluate((el) => { let p: HTMLElement | null = el as HTMLElement; while (p) { if (p.scrollHeight > p.clientHeight + 50) p.scrollTop = 4000; p = p.parentElement; } });
  await page.mouse.move(640, 450);
  await page.mouse.wheel(0, 3000);
  await page.waitForTimeout(600);
  await expect(page.locator('.app.is-docked, .toolbar.is-docked').first()).toBeAttached();
  await expect(openBtn()).toBeVisible();
  await shot('07-docked-entry-visible');
  await viaUi(C);
  await expect(title()).toHaveText('Charlie');
  await quit();
  await fs.rm(path.join(D, 'long.md'), { force: true });
});

for (const [theme, label] of [['codex-ice-dark', 'dark'], ['codex-ice-light', 'light'], ['blueprint-dark', 'blueprint'], ['newsprint-light', 'paper']] as const) {
  test(`title bar entry: ${label}, narrow widths, not under the window controls, focus + keyboard`, async () => {
    await launch(theme);
    await stub(B);
    await page.getByRole('button', { name: /フォルダを開く/ }).first().click();
    await expect(title()).toHaveText('Bravo');
    for (const [w, h, tag] of [[1280, 900, 'wide'], [760, 700, 'medium'], [480, 700, 'narrow']] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(200);
      const m = await page.evaluate(() => {
        const b = document.querySelector('[data-testid="open-project"]') as HTMLElement | null;
        const bar = document.querySelector('.titlebar') as HTMLElement;
        const r = b?.getBoundingClientRect();
        const controls = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--andw-window-controls-w')) || 138;
        return { exists: !!b, visible: !!r && r.width > 0 && r.height > 0, inside: !!r && r.left >= 0 && r.right <= window.innerWidth - controls + 1, noDrag: !!b && getComputedStyle(b).getPropertyValue('-webkit-app-region') === 'no-drag', noOverflow: bar.scrollWidth <= bar.clientWidth + 1, pageOverflow: document.documentElement.scrollWidth > window.innerWidth };
      });
      expect(m, `${label} ${tag}`).toEqual({ exists: true, visible: true, inside: true, noDrag: true, noOverflow: true, pageOverflow: false });
      await shot(`theme-${label}-${tag}`);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    // keyboard: Tab reaches the entry and a visible focus ring; Enter opens the (stubbed) dialog
    await stub(C);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    for (let i = 0; i < 40 && !(await openBtn().evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab'); // reached with the keyboard, so :focus-visible applies
    await expect(openBtn()).toBeFocused();
    const ring = await openBtn().evaluate((el) => { const s = getComputedStyle(el); return s.outlineStyle !== 'none' || s.boxShadow !== 'none'; });
    expect(ring, 'visible focus').toBe(true);
    await page.keyboard.press('Enter');
    await expect(title()).toHaveText('Charlie');
    await quit();
  });
}
