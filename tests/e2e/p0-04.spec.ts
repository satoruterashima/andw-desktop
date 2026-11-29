/**
 * E2E (real built Electron app): Codex Ice themes, category/tag navigation (local metadata),
 * history + breadcrumb, bare-path links, search, toolbar⇄dock, read-only source pane.
 * Serial: each test continues from the previous state, like a user session.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SHOWCASE = path.join(ROOT, 'tests/fixtures/showcase');
const SHOTS = path.join(ROOT, 'test-results/screens');

test.describe.configure({ mode: 'serial' });

let userData: string;
let app: ElectronApplication;
let page: Page;

async function launch(): Promise<void> {
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1360, height: 860 });
}

async function openShowcase(): Promise<void> {
  await app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [target] })) as typeof dialog.showOpenDialog;
  }, SHOWCASE);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
}

async function shot(name: string): Promise<void> {
  await page.waitForTimeout(500);
  await fs.mkdir(path.join(SHOTS, 'jpeg'), { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  await page.screenshot({ path: path.join(SHOTS, 'jpeg', `${name}.jpg`), type: 'jpeg', quality: 58 });
}

const sha = async (file: string) => createHash('sha256').update(await fs.readFile(file)).digest('hex');
const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
/** Clicks the nav item and waits until THAT document is on screen (the previous one plays a short exit first). */
async function openDoc(title: string): Promise<void> {
  await page.locator('.nav-item', { hasText: title }).first().click();
  await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveAttribute('aria-label', new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
}

test.beforeAll(async () => {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-e2e-p004-'));
  await launch();
});
test.afterAll(async () => {
  await app?.close();
  await fs.rm(userData, { recursive: true, force: true });
});

test('default is Codex Ice Dark (fixed); OS-following is a mode, not a theme', async () => {
  expect(await theme()).toBe('codex-ice-dark');
  await page.keyboard.press('Control+,');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Dark', { exact: true })).toBeVisible();
  // The old fake theme entry is gone: nothing called "システムに従う" competes with real themes.
  await expect(dialog.getByText('システムに従う', { exact: true })).toHaveCount(0);

  await dialog.locator('label.choice', { hasText: 'OSの明暗に合わせる' }).click();
  await expect(dialog.getByText('ライトのとき使うテーマ')).toBeVisible();
  await expect(dialog.getByText('ダークのとき使うテーマ')).toBeVisible();
  await shot('p004-01-settings-os-mode');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(theme).toBe('codex-ice-light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(theme).toBe('codex-ice-dark');

  await dialog.locator('label.choice', { hasText: 'テーマを固定' }).click();
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForTimeout(150);
  expect(await theme()).toBe('codex-ice-dark'); // fixed ignores the OS
  await page.emulateMedia({ colorScheme: null });
  await page.getByRole('button', { name: '完了' }).click();
});

test('categories: role-derived groups in a stated order, foldable, tag filter and search', async () => {
  await openShowcase();
  const heads = page.locator('.nav-category .nav-project-name');
  await expect(heads).toHaveText(['要件定義', '仕様', 'ワークフロー', '計画', 'セキュリティ', 'その他']);
  await expect(page.locator('.nav-rule')).toContainText('カテゴリはあなたが決めた順');
  // Fold the first group, then unfold.
  const first = page.locator('.nav-category').first();
  await first.locator('.nav-project-head').click();
  await expect(first.locator('.collapse')).toHaveAttribute('data-open', 'false');
  await first.locator('.nav-project-head').click();
  await expect(first.locator('.collapse')).toHaveAttribute('data-open', 'true');
  // Free-text filter narrows the list and unfolds matches.
  await page.getByLabel('文書を絞り込む').fill('悪意');
  await expect(page.locator('.nav-item')).toHaveCount(1);
  await page.getByLabel('文書を絞り込む').fill('');
  await shot('p004-02-categories-dark');
});

test('user categories/tags are stored locally, survive restart, and never touch the Markdown files', async () => {
  const specFile = path.join(SHOWCASE, 'docs/specification.md');
  const andwFile = path.join(SHOWCASE, 'ANDW.md');
  const before = [await sha(specFile), await sha(andwFile)];

  await openDoc('文書ビューア 表示仕様');
  await page.getByRole('button', { name: 'カテゴリとタグを編集' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'カテゴリとタグ' });
  await dialog.getByLabel('タグを追加').fill('最重要');
  await page.keyboard.press('Enter');
  await dialog.getByLabel('タグを追加').fill('v2');
  await page.keyboard.press('Enter');
  await dialog.getByLabel('新しいカテゴリ名').fill('レビュー待ち');
  await dialog.getByRole('button', { name: '追加' }).click();
  await dialog.locator('select').selectOption({ label: 'レビュー待ち' });
  await shot('p004-03-organize-dialog');
  await dialog.getByRole('button', { name: '完了' }).click();

  // Custom category appears (user-defined name), the document moved there, tags are filterable.
  await expect(page.locator('.nav-category .nav-project-name', { hasText: 'レビュー待ち' })).toBeVisible();
  await page.locator('.nav-tag-btn', { hasText: '最重要' }).click();
  await expect(page.locator('.nav-item')).toHaveCount(1);
  await page.locator('.nav-tag-btn', { hasText: '最重要' }).click();

  // Restart ("再起動後も保持").
  await app.close();
  await launch();
  await openShowcase();
  await expect(page.locator('.nav-category .nav-project-name', { hasText: 'レビュー待ち' })).toBeVisible();
  await expect(page.locator('.nav-tag-btn', { hasText: 'v2' })).toBeVisible();

  const metaFiles = await fs.readdir(path.join(userData, 'metadata'));
  expect(metaFiles.filter((f) => f.endsWith('.json'))).toHaveLength(1);
  expect([await sha(specFile), await sha(andwFile)]).toEqual(before); // source Markdown / ANDW.md untouched
});

test('history: back/forward with disabled ends, shortcuts, and scroll restoration', async () => {
  // Fresh state after restart: only the overview entry exists.
  await expect(page.getByRole('button', { name: '戻る' }).first()).toBeDisabled();
  await openDoc('長文要件定義書');
  await expect(page.locator('[data-andw-document] h1')).toHaveText('長文要件定義書（架空サンプル）');
  await page.locator('.canvas').evaluate((el) => el.scrollTo({ top: 1400 }));
  await page.waitForTimeout(200);
  await openDoc('悪意ある入力');
  await expect(page.locator('[data-andw-document] h1').first()).toBeVisible();

  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page.locator('[data-andw-document] h1')).toHaveText('長文要件定義書（架空サンプル）');
  await expect.poll(() => page.locator('.canvas').evaluate((el) => el.scrollTop)).toBeGreaterThan(1000);
  await expect(page.getByRole('button', { name: '進む' }).first()).toBeEnabled();
  await page.keyboard.press('Alt+ArrowRight');
  await expect(page.locator('[data-andw-document] h1').first()).not.toHaveText('長文要件定義書（架空サンプル）');
  await expect(page.getByRole('button', { name: '進む' }).first()).toBeDisabled();
});

test('breadcrumb shows the real folder path; folders open an in-app listing (no OS file manager)', async () => {
  await page.getByRole('tab', { name: 'フォルダ' }).click();
  await page.locator('.tree-row', { hasText: 'progress' }).first().click();
  await page.locator('.tree-row', { hasText: 'issue-007-report.md' }).click();
  await expect(page.locator('[data-andw-document] h1')).toHaveText('Issue 007 完了報告（架空）');
  const crumbs = page.locator('.toolbar .breadcrumb .crumb');
  await expect(crumbs).toHaveText(['表示品質ショーケース', 'docs', 'progress', 'issue-007-report.md']);
  await shot('p004-04-breadcrumb');

  await page.locator('.toolbar .breadcrumb .crumb', { hasText: 'progress' }).click();
  await expect(page.locator('.folder-head h1')).toHaveText('progress');
  await page.locator('.toolbar .breadcrumb .crumb', { hasText: 'docs' }).click();
  await expect(page.locator('.folder-row', { hasText: 'links.md' })).toBeVisible();
  await expect(page.locator('.folder-row.is-dir', { hasText: 'progress' })).toBeVisible();
  await shot('p004-05-folder-view');
  await page.keyboard.press('Alt+ArrowLeft'); // back to the progress folder listing
  await expect(page.locator('.folder-head h1')).toHaveText('progress');
});

test('bare relative paths: openable when present, explained on hover when missing/blocked, never inside code', async () => {
  await page.getByRole('tab', { name: 'カテゴリ' }).click();
  await openDoc('リンク確認ノート');
  const doc = page.locator('[data-andw-document]');
  await expect(doc.locator('.md-link-bare:not(.md-link-code)')).toHaveCount(1);
  await expect(doc.locator('.md-link-bare-dead.is-missing')).toHaveCount(1);
  await expect(doc.locator('.md-link-bare-dead.is-blocked')).toHaveCount(1);
  // Fenced code is never auto-linked. Inline code is linked ONLY when it names an existing Markdown file / folder;
  // a missing one and ordinary code stay plain code, with no warning.
  await expect(doc.locator('.md-code a')).toHaveCount(0);
  await expect(doc.locator('a.md-link-code')).toHaveCount(1);
  await expect(doc.locator('a.md-link-code code.md-inline-code')).toHaveText('docs/progress/issue-007-report.md');
  await expect(doc.locator('code.md-inline-code', { hasText: 'docs/progress/not-there.md' })).toBeVisible();
  await expect(doc.locator('a:has(code.md-inline-code)', { hasText: 'not-there' })).toHaveCount(0);

  const missing = doc.locator('.md-link-bare-dead.is-missing');
  await missing.hover();
  await expect.poll(() => missing.evaluate((el) => getComputedStyle(el, '::after').opacity)).toBe('1');
  expect(await missing.getAttribute('data-tip')).toContain('見つかりません');
  expect(await missing.getAttribute('data-tip')).toContain('issue-099-draft.md');
  await shot('p004-06-bare-link-missing');

  const blocked = doc.locator('.md-link-bare-dead.is-blocked');
  expect(await blocked.getAttribute('data-tip')).toContain('外');

  await doc.locator('.md-link-bare:not(.md-link-code)').click();
  await expect(page.locator('[data-andw-document] h1')).toHaveText('Issue 007 完了報告（架空）');
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page.locator('[data-andw-document] h1')).toHaveText('リンク確認ノート（架空）');
});

test('search palette (Ctrl+K): title / path / tag, keyboard operable', async () => {
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: '文書を検索' });
  await expect(palette).toBeVisible();
  await page.keyboard.type('最重要');
  await expect(palette.locator('.palette-item')).toHaveCount(1);
  await expect(palette.locator('.palette-item')).toContainText('文書ビューア 表示仕様');
  await shot('p004-07-search');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-andw-document] h1')).toHaveText('文書ビューア 表示仕様（架空サンプル）');
  await page.keyboard.press('Control+k');
  await page.keyboard.type('zzzz-no-match');
  await expect(palette.locator('.palette-empty')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
});

test('toolbar hands over to the floating dock on scroll down and returns only at the very top', async () => {
  await openDoc('長文要件定義書');
  const toolbar = page.locator('.toolbar');
  const dock = page.locator('.dock');
  await expect(toolbar).not.toHaveClass(/is-docked/);
  await expect(dock).not.toHaveClass(/is-visible/);

  await page.locator('.canvas').evaluate((el) => el.scrollTo({ top: 900 }));
  await expect(toolbar).toHaveClass(/is-docked/);
  await expect(dock).toHaveClass(/is-visible/);
  await expect(dock.getByRole('button', { name: '文書を検索' })).toBeVisible(); // search lives in the dock
  await shot('p004-08-dock');

  // A scroll UP of 300px does NOT retract the dock: only the very top does.
  await page.locator('.canvas').evaluate((el) => el.scrollTo({ top: 600 }));
  await page.waitForTimeout(200);
  await expect(toolbar).toHaveClass(/is-docked/);
  await expect(dock).toHaveClass(/is-visible/);
  await page.locator('.canvas').evaluate((el) => el.scrollTo({ top: 0 }));
  await expect(toolbar).not.toHaveClass(/is-docked/);
  await expect(dock).not.toHaveClass(/is-visible/);

  // Dock search works.
  await page.locator('.canvas').evaluate((el) => el.scrollTo({ top: 1500 }));
  await expect(dock).toHaveClass(/is-visible/);
  await dock.getByRole('button', { name: '文書を検索' }).click();
  await expect(page.getByRole('dialog', { name: '文書を検索' })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('read-only source pane: toggle, resize by keyboard, no editing surface', async () => {
  await page.locator('.canvas').evaluate((el) => el.scrollTo({ top: 0 }));
  await page.keyboard.press('Control+Shift+E');
  const pane = page.locator('.source-pane');
  await expect(pane).toBeVisible();
  await expect(pane.locator('.source-ro')).toHaveText('読み取り専用');
  await expect(pane.locator('.sl-h').first()).toContainText('# 長文要件定義書');
  await expect(pane.locator('textarea, [contenteditable="true"], input')).toHaveCount(0);
  const w0 = (await pane.boundingBox())!.width;
  await pane.getByRole('separator').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await pane.boundingBox())!.width).toBeGreaterThan(w0 + 30);
  await shot('p004-09-source-pane');
  await page.keyboard.press('Control+Shift+E');
  await expect(pane).toHaveCount(0);
});

test('Codex Ice Light renders Mermaid with the app palette (no white-card diagram)', async () => {
  await page.keyboard.press('Control+,');
  await page.getByRole('dialog').getByText('Light', { exact: true }).click();
  await page.getByRole('button', { name: '完了' }).click();
  expect(await theme()).toBe('codex-ice-light');
  await openDoc('文書ビューア 表示仕様');
  await expect(page.locator('.md-mermaid[data-status="ready"]')).toBeVisible({ timeout: 15000 });
  await page.locator('.md-mermaid').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await shot('p004-10-ice-light-mermaid');

  await page.keyboard.press('Control+,');
  await page.getByRole('dialog').getByText('Dark', { exact: true }).click();
  await page.getByRole('button', { name: '完了' }).click();
  await expect(page.locator('.md-mermaid[data-status="ready"]')).toBeVisible({ timeout: 15000 });
  await page.locator('.md-mermaid').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await shot('p004-11-ice-dark-mermaid');
});

test('no console errors surfaced as page errors during the session', async () => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openDoc('文書ビューア 表示仕様');
  await page.waitForTimeout(500);
  expect(errors).toEqual([]);
});

const ALL_THEMES: { id: string; label: string; heading: boolean }[] = [
  { id: 'codex-ice-dark', label: 'Dark', heading: true },
  { id: 'codex-ice-light', label: 'Light', heading: true },
  { id: 'blueprint-dark', label: 'Blueprint', heading: true },
  { id: 'newsprint-light', label: 'Paper', heading: true },
];

test('the four standard themes: only these are offered, selectable, readable, no overflow, Mermaid follows the theme', async () => {
  await openDoc('文書ビューア 表示仕様');
  await page.keyboard.press('Control+,');
  const dlg = page.getByRole('dialog');
  // MVP: exactly four theme choices (no gallery, none of the six reserved themes).
  await expect(dlg.locator('summary', { hasText: 'ギャラリーを開く' })).toHaveCount(0);
  await expect(dlg.locator('input[name="theme-fixed"]')).toHaveCount(4);
  await expect(dlg.locator('.theme-option-label')).toHaveText(['Dark', 'Light', 'Blueprint', 'Paper']);
  for (const old of ['Developer Dark', 'Editorial Light', 'Sumi', 'Ember', 'Lichen', 'Studio']) await expect(dlg).not.toContainText(old);
  await shot('p004-12-theme-gallery');
  await page.getByRole('button', { name: '完了' }).click();

  const seen = new Set<string>();
  for (const t of ALL_THEMES) {
    await page.keyboard.press('Control+,');
    const d = page.getByRole('dialog');
    await d.getByText(t.label, { exact: true }).click();
    await page.getByRole('button', { name: '完了' }).click();
    expect(await theme()).toBe(t.id);
    await expect(page.locator('.md-mermaid[data-status="ready"]')).toBeVisible({ timeout: 15000 });
    await page.locator('.md-mermaid').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(250);

    const probe = await page.evaluate(() => {
      const h2 = document.querySelector('[data-andw-document] h2')!;
      const doc = document.querySelector('[data-andw-document]')!;
      return {
        chip: getComputedStyle(h2, '::before').content,
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        bg: getComputedStyle(document.body).backgroundColor,
        text: getComputedStyle(doc).color,
        accent: getComputedStyle(document.documentElement).getPropertyValue('--andw-accent').trim(),
      };
    });
    // The diagram is centred in its frame in every theme (inside the sandboxed iframe).
    const frame = (await page.locator('.md-mermaid-frame').first().elementHandle().then((h) => h!.contentFrame()))!;
    const centre = await frame.evaluate(() => {
      const r = document.querySelector('svg')!.getBoundingClientRect();
      return { cx: r.left + r.width / 2, vw: window.innerWidth, scrollW: document.documentElement.scrollWidth };
    });
    expect(Math.abs(centre.cx - centre.vw / 2), `${t.id}: diagram not centred`).toBeLessThanOrEqual(2);
    expect(centre.scrollW, t.id).toBeLessThanOrEqual(centre.vw + 1);
    expect(probe.overflow, t.id).toBe(false);
    expect(probe.text, `${t.id}: text must differ from page background`).not.toBe(probe.bg);
    if (t.heading) expect(probe.chip, t.id).not.toBe('none');
    seen.add(`${probe.bg}|${probe.text}|${probe.accent}`);
    await shot(`p004-theme-${t.id}`);
  }
  // Not just recoloured twins: four different page/text/accent combinations.
  expect(seen.size).toBe(4);

  // Restore the product default for any following test.
  await page.keyboard.press('Control+,');
  await page.getByRole('dialog').getByText('Dark', { exact: true }).click();
  await page.getByRole('button', { name: '完了' }).click();
});
