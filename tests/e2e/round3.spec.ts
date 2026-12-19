/**
 * Dock, header, tag and motion checks (real built Electron app): Dock search never vertical (760/900/1080/1360, long paths, source pane),
 * header update time (+ reload), tag navigation / editing / persistence / failure, motion intensities, staged switching.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SHOWCASE = path.join(ROOT, 'tests/fixtures/showcase');
const QUICK = path.join(ROOT, 'tests/fixtures/quick');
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
async function openDir(dir: string): Promise<void> {
  await app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [target] })) as typeof dialog.showOpenDialog;
  }, dir);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
}
async function shot(name: string): Promise<void> {
  await page.waitForTimeout(500);
  await fs.mkdir(path.join(SHOTS, 'jpeg'), { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  await page.screenshot({ path: path.join(SHOTS, 'jpeg', `${name}.jpg`), type: 'jpeg', quality: 58 });
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
async function openDoc(title: string): Promise<void> {
  await page.locator('.nav-item', { hasText: title }).first().click();
  await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveAttribute('aria-label', new RegExp(esc(title)));
}
const scrollTo = (top: number) => page.locator('.canvas').evaluate((el, t) => el.scrollTo({ top: t, behavior: 'instant' }), top);
const sha = async (file: string) => createHash('sha256').update(await fs.readFile(file)).digest('hex');
async function setMotion(label: 'オフ' | '標準' | '控えめ' | '豊か' | 'オン'): Promise<void> {
  await page.keyboard.press('Control+,');
  const d = page.getByRole('dialog');
  if (label === 'オン' || label === 'オフ') await d.locator('label.choice', { hasText: label }).first().click();
  else {
    await d.locator('label.choice', { hasText: 'オン' }).first().click();
    await d.locator('label.choice-stack', { hasText: label }).click();
  }
  await page.getByRole('button', { name: '完了' }).click();
}

test.beforeAll(async () => {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-e2e-r3-'));
  await launch();
});
test.afterAll(async () => {
  await app?.close();
  await fs.rm(userData, { recursive: true, force: true });
});

/* ------------------------------------------------------------------ 1. Dock search ------------------------------------------------------------------ */
test('Dock: "検索" never wraps; icon-only on narrow windows; long breadcrumb is shortened, not the dock (760/900/1080/1360, with the source pane)', async () => {
  const long = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-long-'));
  try {
    const deep = path.join(long, 'とても長いフォルダ名のプロジェクト資料置き場', 'さらに長いサブフォルダ名の設計ドキュメント集', 'third-level-folder-with-an-extremely-long-english-name');
    await fs.mkdir(deep, { recursive: true });
    const body = Array.from({ length: 80 }, (_, i) => `段落${i + 1}。日本語の本文が続きます。`).join('\n\n');
    await fs.writeFile(path.join(deep, '非常に長いファイル名の要件定義書（第12版・レビュー反映済み）.md'), `# 長いパスの文書\n\n${body}\n`, 'utf8');
    await openDir(long);
    await page.getByRole('tab', { name: 'フォルダ' }).click().catch(() => undefined);
    for (const name of ['さらに長いサブフォルダ名', 'third-level-folder', '非常に長いファイル名']) {
      await page.locator('.tree-row', { hasText: name }).first().click();
    }
    await expect(page.locator('[data-andw-document] h1')).toHaveText('長いパスの文書');

    for (const sourceOpen of [false, true]) {
      if (sourceOpen) {
        await page.keyboard.press('Control+Shift+E');
        await expect(page.locator('.source-pane')).toBeVisible();
      }
      for (const width of [1360, 1080, 900, 760]) {
        await page.setViewportSize({ width, height: 860 });
        await page.waitForTimeout(450);
        await scrollTo(0);
        await scrollTo(900);
        await expect(page.locator('.dock')).toHaveClass(/is-visible/);
        await page.waitForTimeout(450);
        const m = await page.evaluate(() => {
          const dock = document.querySelector('.dock')!.getBoundingClientRect();
          const search = document.querySelector('.dock-search') as HTMLElement;
          const label = search.querySelector('span');
          const sr = search.getBoundingClientRect();
          const buttons = [...document.querySelectorAll('.dock .dock-btn, .dock .dock-search')].map((b) => b.getBoundingClientRect());
          const crumb = document.querySelector('.dock .breadcrumb') as HTMLElement;
          return {
            vw: window.innerWidth,
            dockLeft: dock.left, dockRight: dock.right, dockHeight: dock.height,
            searchH: sr.height, searchW: sr.width,
            labelShown: !!label && getComputedStyle(label).display !== 'none',
            labelH: label ? label.getBoundingClientRect().height : 0,
            writing: getComputedStyle(search).writingMode,
            aria: search.getAttribute('aria-label'),
            buttonsInside: buttons.every((b) => b.left >= dock.left - 1 && b.right <= dock.right + 1 && b.width >= 28 && b.height >= 28),
            crumbOverflow: crumb.scrollWidth > crumb.clientWidth + 1,
            crumbWidth: crumb.clientWidth,
          };
        });
        const tag = `${width}px source=${sourceOpen}`;
        expect(m.dockLeft, `${tag}: dock cut off on the left`).toBeGreaterThanOrEqual(0);
        expect(m.dockRight, `${tag}: dock cut off on the right`).toBeLessThanOrEqual(m.vw);
        expect(m.dockHeight, `${tag}: dock grew taller (something wrapped)`).toBeLessThan(60);
        expect(m.writing, tag).toBe('horizontal-tb');
        expect(m.aria, tag).toBe('文書を検索');
        expect(m.buttonsInside, `${tag}: a control is squeezed or outside the dock`).toBe(true);
        if (width > 900) {
          expect(m.labelShown, `${tag}: label should be visible`).toBe(true);
          expect(m.labelH, `${tag}: "検索" must be one line`).toBeLessThan(24);
          expect(m.searchH, tag).toBeLessThan(40);
        } else {
          expect(m.labelShown, `${tag}: icon only`).toBe(false);
          expect(m.searchW, tag).toBeLessThanOrEqual(40);
        }
        if (sourceOpen === false) await shot(`r3-dock-${width}`);
        else if (width === 760) await shot('r3-dock-760-source');
      }
      // The icon / label button is operable by mouse and keyboard at the narrowest width.
      await page.setViewportSize({ width: 760, height: 860 });
      await page.locator('.dock').getByRole('button', { name: '文書を検索' }).click();
      await expect(page.getByRole('dialog', { name: '文書を検索' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: '文書を検索' })).toBeHidden();
      await page.locator('.dock-search').focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog', { name: '文書を検索' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: '文書を検索' })).toBeHidden();
      if (sourceOpen) await page.keyboard.press('Control+Shift+E');
      await page.setViewportSize({ width: 1360, height: 860 });
    }
  } finally {
    await fs.rm(long, { recursive: true, force: true });
  }
});

// Escape closes a <dialog> at once but its `close` event only arrives with the next frame; a search request made in between
// used to be lost (the React state still said "open").
test('Search opens even when it is requested in the same frame in which the palette was closed', async () => {
  await openDir(QUICK);
  const palette = page.getByRole('dialog', { name: '文書を検索' });
  await page.keyboard.press('Control+k');
  await expect(palette).toBeVisible();
  await page.evaluate(() => {
    document.querySelector<HTMLDialogElement>('dialog.palette')!.close();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
  });
  await page.waitForTimeout(500);
  await expect(palette).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
});

/* ------------------------------------------------------------------ 2. update time ------------------------------------------------------------------ */
test('Header shows the last update (local time) right after the reading time, and a reload picks up a newer file', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-mtime-'));
  try {
    const file = path.join(dir, 'note.md');
    await fs.writeFile(file, `# 更新日時の確認\n\n${'本文です。'.repeat(120)}\n`, 'utf8');
    const t1 = new Date(2026, 10, 7, 18, 30, 0); // local time
    await fs.utimes(file, t1, t1);
    await openDir(dir);
    await page.locator('.tree-row', { hasText: 'note.md' }).click();
    await expect(page.locator('[data-andw-document] h1')).toHaveText('更新日時の確認');

    const facts = page.locator('.doc-meta-facts > span');
    await expect(facts).toHaveCount(3);
    expect(await facts.evaluateAll((els) => els.map((e) => e.className))).toEqual(['fact-reading', 'fact-updated', 'fact-size']);
    const local = (d: Date) => `更新 ${d.toLocaleString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}`;
    await expect(page.locator('.fact-updated')).toHaveText(local(t1));
    await expect(page.locator('.fact-updated')).toHaveText(/更新 2026\/11\/07 18:30/);
    await shot('r3-header-updated');

    // narrow: the facts wrap as whole items (never vertical text)
    await page.setViewportSize({ width: 760, height: 860 });
    const box = await page.locator('.fact-updated').boundingBox();
    expect(box!.height).toBeLessThan(26);
    await page.setViewportSize({ width: 1360, height: 860 });

    // The file changes on disk; Reload shows the new time and content.
    const t2 = new Date(2026, 10, 8, 9, 5, 0);
    await fs.writeFile(file, `# 更新日時の確認（改訂）\n\n${'本文です。'.repeat(120)}\n`, 'utf8');
    await fs.utimes(file, t2, t2);
    await page.keyboard.press('F5');
    await expect(page.locator('[data-andw-document] h1')).toHaveText('更新日時の確認（改訂）');
    await expect(page.locator('.fact-updated')).toHaveText(local(t2));
    await expect(page.locator('.fact-updated')).toHaveText(/更新 2026\/11\/08 09:05/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ 3. tags ------------------------------------------------------------------ */
test('Tags: 3 tabs, edit from the header, instant sync to sidebar / counts / search, multi-tag filter, limit, IME, failure, persistence, files untouched', async () => {
  const spec = path.join(SHOWCASE, 'docs/specification.md');
  const andw = path.join(SHOWCASE, 'ANDW.md');
  const before = [await sha(spec), await sha(andw)];
  await openDir(SHOWCASE);

  await expect(page.getByRole('tab')).toHaveText(['カテゴリ', 'フォルダ', 'タグ']);
  await page.getByRole('tab', { name: 'タグ' }).click();
  await expect(page.locator('.sidebar-scroll .nav-empty')).toContainText('まだタグがありません');

  await page.getByRole('tab', { name: 'カテゴリ' }).click();
  await openDoc('文書ビューア 表示仕様');
  const header = page.locator('.doc-tags');
  await expect(header.locator('.doc-tags-empty')).toBeVisible();

  // Several tags in one go ("a, b、c"), Enter keeps the field open for the next one.
  await header.getByRole('button', { name: 'タグを追加' }).click();
  await page.keyboard.type('最重要, レビュー待ち');
  await page.keyboard.press('Enter');
  await expect(header.locator('.doc-tag')).toHaveText(['最重要', 'レビュー待ち']);
  await expect(header.locator('.doc-tag-input input')).toBeFocused();
  await page.keyboard.type('v2');
  await page.keyboard.press('Enter');
  await expect(header.locator('.doc-tag')).toHaveText(['最重要', 'レビュー待ち', 'v2']);
  await expect(header.locator('.doc-tag-count')).toHaveText('3/20');
  // Duplicate: reported, not added.
  await page.keyboard.type('v2');
  await page.keyboard.press('Enter');
  await expect(header.locator('.doc-tag')).toHaveCount(3);
  await expect(header.locator('[role="status"]')).toContainText('同じタグがすでにあります');
  await page.keyboard.press('Escape');

  // Immediately visible in the sidebar (category tab chips + doc row) and in search.
  await expect(page.locator('.nav-tag-btn', { hasText: '最重要' })).toContainText('1');
  await expect(page.locator('.nav-item[aria-current="page"] .nav-tag')).toHaveCount(3);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('レビュー待ち');
  await expect(page.locator('.palette-item')).toHaveCount(1);
  await page.keyboard.press('Escape');

  // A second document shares one tag.
  await openDoc('長文要件定義書');
  await page.locator('.doc-tags').getByRole('button', { name: 'タグを追加' }).click();
  await page.keyboard.type('v2, 要確認');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');

  // Tag tab: grouped BY tag with counts; untagged documents get their own group; order by count or by name.
  await page.getByRole('tab', { name: 'タグ' }).click();
  const names = page.locator('.nav-category .nav-project-name');
  await expect(names.first()).toHaveText('#v2');
  await expect(page.locator('.nav-category').first().locator('.nav-count')).toHaveText('2');
  await expect(names.last()).toHaveText('タグなし');
  await page.getByRole('button', { name: 'タグ名順' }).click();
  const byName = await names.allTextContents();
  expect(byName.at(-1)).toBe('タグなし');
  expect([...byName.slice(0, -1)]).toEqual([...byName.slice(0, -1)].sort((a, b) => a.localeCompare(b, 'ja')));
  await page.getByRole('button', { name: '件数順' }).click();
  // Multi-document tag appears in each of its groups: the doc with 3 tags shows up 3 times.
  await expect(page.locator('.nav-item', { hasText: '文書ビューア 表示仕様' })).toHaveCount(3);
  await shot('r3-tags-tab');

  // Several tags + an explicit AND / OR condition.
  await page.locator('.nav-tags .nav-tag-btn', { hasText: '最重要' }).click();
  await page.locator('.nav-tags .nav-tag-btn', { hasText: '要確認' }).click();
  await expect(page.locator('.nav-mode')).toContainText('2個のタグを');
  await expect(page.locator('.nav-mode button.is-on')).toHaveText('すべて含む（AND）');
  await expect(page.locator('.nav-item')).toHaveCount(0); // no document has both
  await page.getByRole('button', { name: 'どれか含む（OR）' }).click();
  await expect(page.locator('.nav-item').first()).toBeVisible();
  await page.getByRole('button', { name: 'タグの絞り込みを解除' }).click();

  // Removing a tag from the header updates the counts at once.
  await openDoc('長文要件定義書');
  await page.locator('.doc-tags button[aria-label="タグ 要確認 を外す"]').click();
  await expect(page.locator('.nav-category .nav-project-name', { hasText: '#要確認' })).toHaveCount(0);

  // Limit: 20 per document (25 typed → 19 added on top of the existing one).
  await page.locator('.doc-tags').getByRole('button', { name: 'タグを追加' }).click();
  await page.keyboard.type(Array.from({ length: 25 }, (_, i) => `上限${i}`).join(','));
  await page.keyboard.press('Enter');
  await expect(page.locator('.doc-tags .doc-tag')).toHaveCount(20);
  await expect(page.locator('.doc-tags .doc-tag-limit')).toHaveText('20/20（上限）');
  await expect(page.locator('.doc-tags .doc-tag-add')).toBeDisabled();
  for (let i = 0; i < 18; i++) await page.locator('.doc-tags button[aria-label^="タグ 上限"]').first().click();
  await expect(page.locator('.doc-tags .doc-tag')).toHaveCount(2);

  // IME: composition + Enter must not add a tag.
  const input = page.locator('.doc-tags .doc-tag-input input');
  if ((await input.count()) === 0) await page.locator('.doc-tags').getByRole('button', { name: 'タグを追加' }).click();
  await input.focus();
  await input.evaluate((el) => el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
  await page.keyboard.type('かんじ');
  await page.keyboard.press('Enter');
  await expect(page.locator('.doc-tags .doc-tag')).toHaveCount(2);
  await input.evaluate((el) => el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  await page.waitForTimeout(60);
  await page.keyboard.press('Enter');
  await expect(page.locator('.doc-tags .doc-tag')).toHaveCount(3);
  await page.keyboard.press('Escape');

  // Save failure is shown, never reported as success; the next successful save clears it.
  const metaDir = path.join(userData, 'metadata');
  await fs.rm(metaDir, { recursive: true, force: true });
  await fs.writeFile(metaDir, 'blocked', 'utf8');
  await page.locator('.doc-tags').getByRole('button', { name: 'タグを追加' }).click();
  await page.keyboard.type('保存失敗テスト');
  await page.keyboard.press('Enter');
  await expect(page.locator('.doc-tags-error')).toBeVisible();
  await expect(page.locator('.doc-tags-error')).toContainText('保存できませんでした');
  await shot('r3-tags-save-failed');
  await page.keyboard.press('Escape');
  await fs.rm(metaDir, { force: true });
  await page.locator('.doc-tags').getByRole('button', { name: 'タグを追加' }).click();
  await page.keyboard.type('復旧');
  await page.keyboard.press('Enter');
  await expect(page.locator('.doc-tags-error')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await shot('r3-doc-tags-header');

  // Restart: tags persist; the Markdown files and ANDW.md were never touched.
  await app.close();
  await launch();
  await openDir(SHOWCASE);
  await openDoc('長文要件定義書');
  await expect(page.locator('.doc-tags .doc-tag', { hasText: '復旧' })).toBeVisible();
  await openDoc('文書ビューア 表示仕様');
  await expect(page.locator('.doc-tags .doc-tag')).toHaveText(['最重要', 'レビュー待ち', 'v2']);
  await page.getByRole('tab', { name: 'タグ' }).click();
  await expect(page.locator('.nav-category .nav-project-name', { hasText: '#v2' })).toBeVisible();
  expect([await sha(spec), await sha(andw)]).toEqual(before);
});

test('Quick View: tags are explained as unavailable (no ANDW.md), and the tag tab is not offered', async () => {
  await openDir(QUICK);
  await expect(page.getByRole('tab', { name: 'タグ' })).toHaveCount(0);
  const first = page.locator('.tree-row.is-file').first();
  await first.click();
  await expect(page.locator('.doc-tags-note')).toContainText('Quick View');
  await expect(page.locator('.doc-tags')).toHaveCount(0);
});
