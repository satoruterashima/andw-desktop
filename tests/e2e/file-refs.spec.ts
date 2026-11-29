/**
 * File / folder references in Markdown, real Electron, no physical input.
 * 1. Quick View fixture (no ANDW.md): inline-code references, folders, parent/sibling forms, no false positive, missing prose path still warns.
 * 2. The public README.md of this repository: its document links open in the app (back / breadcrumb), non-Markdown links are blocked and open nothing.
 * Evidence: test-results/evidence/link-01/*.png
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const FIXTURE = path.join(ROOT, 'tests/fixtures/ref-links');
const OUT = path.join(ROOT, 'test-results/evidence/link-01');
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

let app: ElectronApplication;
let page: Page;
let userData: string;

async function launch(folder: string): Promise<void> {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-refs-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ motion: { mode: 'off' } }), 'utf8');
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1280, height: 900 });
  await app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, folder);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
}
async function quit(): Promise<void> { await app.close(); await fs.rm(userData, { recursive: true, force: true }); }
const doc = () => page.locator('[data-andw-document]');
const h1 = () => page.locator('[data-andw-document] h1');
const crumbs = () => page.locator('.toolbar .breadcrumb .crumb');
const shot = async (name: string) => { await fs.mkdir(OUT, { recursive: true }); await page.screenshot({ path: path.join(OUT, name + '.png') }); };
const openFile = async (name: string) => { await page.getByRole('tree').getByText(name, { exact: true }).click(); };
/** Wait until the link check has returned (links appear after the main-process check). */
const linked = (text: string) => doc().locator('a.md-link-code', { hasText: text });

test('Quick View (no ANDW.md): inline-code references open files and folders, with history and breadcrumb', async () => {
  await launch(FIXTURE);
  await openFile('README.md');
  await expect(h1()).toHaveText('参照リンクの確認（架空）');
  await expect(linked('CLAUDE.md')).toBeVisible();
  await shot('quickview-readme-after');
  // which inline code is a link and which stays code
  const links = await doc().locator('a.md-link-code code').allTextContents();
  expect(links.sort()).toEqual(['CLAUDE.md', 'docs/01_REQUIREMENTS.md', 'docs/日本語の仕様書.md', 'examples/workspace/', 'prompts/']);
  for (const plain of ['docs/ほぼ無い.md', 'npm run build', '../outside.md']) {
    await expect(doc().locator('code.md-inline-code', { hasText: plain })).toBeVisible();
    await expect(doc().locator('a:has(code.md-inline-code)', { hasText: plain })).toHaveCount(0);
  }
  // the code block is not linked; code text unchanged
  await expect(doc().locator('.md-code a')).toHaveCount(0);
  // natural-language sentence is plain text, not a dead link
  await expect(doc().locator('.md-link-bare-dead', { hasText: 'Workspace/ProjectのANDW.md' })).toHaveCount(0);
  await expect(doc().getByText('Workspace/ProjectのANDW.md使用例')).toBeVisible();
  // a real prose path that does not exist still warns
  const dead = doc().locator('.md-link-bare-dead.is-missing');
  await expect(dead).toHaveCount(1);
  await expect(dead).toHaveText('docs/progress/missing-report.md');
  await expect(doc().locator('.md-link-bare')).toHaveCount(0);

  // file in the root
  await linked('CLAUDE.md').click();
  await expect(h1()).toHaveText('CLAUDE（架空）');
  await expect(crumbs()).toHaveText(['ref-links', 'CLAUDE.md']);
  await expect(page.locator('.tree-row.is-selected, .tree-row[aria-selected="true"]').first()).toContainText('CLAUDE.md');
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(h1()).toHaveText('参照リンクの確認（架空）');
  await page.keyboard.press('Alt+ArrowRight');
  await expect(h1()).toHaveText('CLAUDE（架空）');
  await page.keyboard.press('Alt+ArrowLeft');

  // docs/ file, Japanese name
  await linked('docs/日本語の仕様書.md').click();
  await expect(h1()).toHaveText('日本語の仕様書（架空）');
  await page.keyboard.press('Alt+ArrowLeft');

  // folder → in-app read-only folder view
  await linked('examples/workspace/').click();
  await expect(page.locator('.folder-head h1')).toHaveText('workspace');
  await expect(page.locator('.folder-row', { hasText: 'sample.md' })).toBeVisible();
  await expect(crumbs()).toHaveText(['ref-links', 'examples', 'workspace']);
  await shot('quickview-folder-view');
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(h1()).toHaveText('参照リンクの確認（架空）');

  // docs/01: sibling file, parent README, parent-relative folder, and a missing sibling stays code
  await linked('docs/01_REQUIREMENTS.md').click();
  await expect(h1()).toHaveText('要件（架空）');
  await expect(linked('02_DESIGN.md')).toBeVisible();
  await expect(linked('../README.md')).toBeVisible();
  await expect(linked('../examples/workspace/')).toBeVisible();
  await expect(doc().locator('a:has(code.md-inline-code)', { hasText: 'nothing-here.md' })).toHaveCount(0);
  await shot('quickview-docs-relative');
  await linked('02_DESIGN.md').click();
  await expect(h1()).toHaveText('設計（架空）');
  await linked('01_REQUIREMENTS.md').click();
  await expect(h1()).toHaveText('要件（架空）');
  await linked('../README.md').click();
  await expect(h1()).toHaveText('参照リンクの確認（架空）');
  await quit();
});

test('inline code inside an explicit link / link reference is never linked itself (no nested anchors); standalone code still is', async () => {
  await launch(FIXTURE);
  await openFile('nest.md');
  await expect(h1()).toHaveText('入れ子の確認（架空）');
  // the prose path docs/nest-a.md exists, so the shared check result says "exists" - the case that used to leak into the link labels
  await expect(doc().locator('a.md-link-code')).toHaveCount(3, { timeout: 15_000 }); // standalone paragraph code, table cell, list item
  expect(await doc().locator('a a').count(), 'no anchor inside an anchor anywhere').toBe(0);
  expect(await doc().evaluate((el) => [...el.querySelectorAll('a')].filter((a) => a.querySelector('a')).length)).toBe(0);
  // the three explicit links keep their own targets and their label code is plain code
  const labelled = doc().locator('a:not(.md-link-code) > code.md-inline-code, span.md-link-blocked > code.md-inline-code');
  await expect(labelled).toHaveCount(3);
  await expect(doc().locator('a.md-link-code', { hasText: 'docs/nest-a.md' })).toHaveCount(3);
  // explicit link: opens its real target docs/nest-b.md only (selection, breadcrumb, history)
  await doc().locator('a:not(.md-link-code):has(code.md-inline-code)').first().click();
  await expect(h1()).toHaveText('B（架空）');
  await expect(crumbs()).toHaveText(['ref-links', 'docs', 'nest-b.md']);
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(h1()).toHaveText('入れ子の確認（架空）');
  // link reference: same
  await doc().locator('a:not(.md-link-code):has(code.md-inline-code)').nth(1).click();
  await expect(h1()).toHaveText('B（架空）');
  await expect(crumbs()).toHaveText(['ref-links', 'docs', 'nest-b.md']);
  await page.keyboard.press('Alt+ArrowLeft');
  // blocked explicit link: clicking its label only warns, it opens nothing (neither the blocked target nor the label's file)
  await doc().locator('span.md-link-blocked').click({ force: true }); // aria-disabled by design: the click only shows the warning
  await expect(h1()).toHaveText('入れ子の確認（架空）');
  await expect(crumbs()).toHaveText(['ref-links', 'nest.md']);
  // standalone code (paragraph, table, list) opens the file
  await doc().locator('a.md-link-code').first().click();
  await expect(h1()).toHaveText('A（架空）');
  await quit();
});

test('keyboard: a reference is focusable and opens with Enter; the code text stays selectable and copyable', async () => {
  await launch(FIXTURE);
  await openFile('README.md');
  const a = linked('CLAUDE.md');
  await expect(a).toBeVisible();
  await a.focus();
  await expect(a).toBeFocused();
  expect(await a.evaluate((el) => getComputedStyle(el.querySelector('code')!).userSelect)).not.toBe('none');
  expect(await a.locator('code').textContent()).toBe('CLAUDE.md');
  await page.keyboard.press('Enter');
  await expect(h1()).toHaveText('CLAUDE（架空）');
  await quit();
});

test('safety: nothing outside the root opens; the user files are never written', async () => {
  const before = await fs.readdir(FIXTURE, { recursive: true });
  const stat = async () => Promise.all(before.map((f) => fs.stat(path.join(FIXTURE, String(f))).then((s) => (s.isFile() ? s.mtimeMs + ':' + s.size : '')).catch(() => '')));
  const s0 = await stat();
  await launch(FIXTURE);
  await openFile('README.md');
  await expect(linked('CLAUDE.md')).toBeVisible();
  // an outside path in inline code is plain code; no external window, no navigation
  await expect(doc().locator('a:has(code.md-inline-code)', { hasText: '../outside.md' })).toHaveCount(0);
  const urlBefore = page.url();
  await linked('prompts/').click();
  await expect(page.locator('.folder-head h1')).toHaveText('prompts');
  expect(page.url()).toBe(urlBefore);
  await quit();
  expect(await fs.readdir(FIXTURE, { recursive: true })).toEqual(before);
  expect(await stat()).toEqual(s0);
});

test('the public README.md: its document links open in the app and come back; non-Markdown links are blocked and open nothing', async () => {
  await launch(ROOT);
  // README.md is not a listed document of ANDW.md: reach it through the folder view of the root
  await page.locator('.toolbar .breadcrumb .crumb').first().click();
  await page.locator('.folder-row', { hasText: 'README.md' }).click();
  await expect(h1()).toHaveText('ANDW');
  // every technical document of the public docs is linked from the README table (explicit links: title = resolved path)
  const docs = [
    '01_PRODUCT_REQUIREMENTS', '02_SCOPE_ROADMAP', '03_ARCHITECTURE', '04_VISUAL_DESIGN', '05_THEME_MOTION', '06_ANDW_SPEC', '07_RENDER_EXPORT',
    '08_FILE_INDEX_HISTORY', '09_GOOGLE_DRIVE_FUTURE', '10_SECURITY_PRIVACY', '11_QA_ACCEPTANCE', '12_WORKFLOWS', '14_ADR', '15_AGENT_VISUAL_DOC_STANDARD',
  ];
  for (const name of docs) await expect(doc().locator(`a.md-link[title="docs/${name}.md"]`).first()).toBeVisible({ timeout: 15_000 });
  await shot('public-readme-after');
  // non-Markdown targets (LICENSE, schema, examples/, docs/ ...) are blocked: a visible, explained, inert link
  const blocked = doc().locator('span.md-link-blocked');
  expect(await blocked.count()).toBeGreaterThanOrEqual(4);
  await blocked.first().click({ force: true }); // aria-disabled by design: the click only shows the warning
  await expect(h1()).toHaveText('ANDW');
  await expect(crumbs().last()).toHaveText('README.md');
  // a document link opens in the app, with breadcrumb and history
  await doc().locator('a.md-link[title="docs/01_PRODUCT_REQUIREMENTS.md"]').first().click();
  await expect(crumbs().last()).toHaveText('01_PRODUCT_REQUIREMENTS.md');
  await expect(h1()).toBeVisible();
  await shot('public-readme-docs');
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(h1()).toHaveText('ANDW');
  await doc().locator('a.md-link[title="docs/06_ANDW_SPEC.md"]').first().click();
  await expect(crumbs().last()).toHaveText('06_ANDW_SPEC.md');
  await expect(h1()).toBeVisible();
  await page.keyboard.press('Alt+ArrowLeft');
  // the English README is reachable from the Japanese README
  await doc().locator('a.md-link[title="README.en.md"]').first().click();
  await expect(crumbs().last()).toHaveText('README.en.md');
  await expect(h1()).toBeVisible();
  await quit();
});
