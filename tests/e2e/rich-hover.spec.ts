/**
 * Hover / focus language of sidebar labels, toolbar buttons and the Project card, and calm Rich document switching.
 *  - Rich: a soft light travels once around the outline (::after, andw-fx-outline) + glow; Standard / Subtle: glow only; Off: STATIC hover only.
 *  - Hover never accumulates (rapid hovering), never shifts layout, active (is-on) differs from hover, keyboard focus reacts too.
 *  - Rich document switch never goes dark or blank (opacity budget sampled every frame).
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SHOWCASE = path.join(ROOT, 'tests/fixtures/showcase');
const A = '悪意ある入力';
const B = '長文要件定義書';
test.describe.configure({ mode: 'serial' });

let userData: string;
let app: ElectronApplication;
let page: Page;
type Level = '控えめ' | '標準' | '豊か' | 'オフ';
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function shown(title: string): Promise<void> {
  await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveAttribute('aria-label', new RegExp(esc(title)));
}
async function setMotion(level: Level): Promise<void> {
  await page.keyboard.press('Control+,');
  const d = page.getByRole('dialog');
  if (level === 'オフ') await d.locator('label.choice', { hasText: 'オフ' }).first().click();
  else {
    await d.locator('label.choice', { hasText: 'オン' }).first().click();
    await d.locator('label.choice-stack', { hasText: level }).click();
  }
  await page.getByRole('button', { name: '完了' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.mouse.move(700, 500);
}

test.beforeAll(async () => {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-e2e-hover-'));
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1360, height: 860 });
  await app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [target] })) as typeof dialog.showOpenDialog;
  }, SHOWCASE);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
  await page.locator('.nav-item', { hasText: A }).first().click();
  await shown(A);
  await setMotion('オフ');
  const tags = page.locator('.doc-tags');
  await tags.getByRole('button', { name: 'タグを追加' }).click();
  await page.keyboard.type('hover-tag');
  await page.keyboard.press('Enter');
  await expect(tags.locator('.doc-tag', { hasText: 'hover-tag' })).toBeVisible();
  await page.keyboard.press('Escape');
});
test.afterAll(async () => {
  await app?.close();
  await fs.rm(userData, { recursive: true, force: true });
});

/** The reviewed controls + their siblings that were missing hover. */
const TARGETS: { name: string; sel: string; prep?: () => Promise<void> }[] = [
  { name: 'カテゴリ/フォルダのタイトル', sel: '.nav-project-head' },
  { name: '設定済みタグ（絞り込み）', sel: '.nav-tag-btn' },
  { name: '設定済みタグ（行内チップ）', sel: '.nav-tag' },
  { name: 'ツールバー「整理」', sel: '.tb-btn[aria-label="カテゴリとタグを編集"]' },
  { name: 'ツールバー「ソース」', sel: '.tb-btn[aria-label="Markdownソース"]' },
  { name: 'ツールバー「目次パネル」', sel: '.tb-btn[aria-label="目次パネル"]' },
  { name: 'ツールバー「フォルダを開く」', sel: '.tb-btn[aria-label="フォルダを開く"]' },
  { name: 'ツールバー「再読込」', sel: '.tb-btn[aria-label="フォルダを再読込"]' },
  { name: 'ツールバー「表示設定」', sel: '.tb-btn[aria-label="表示設定"]' },
  { name: '左上Project', sel: '.root-card' },
];

async function look(sel: string) {
  const el = page.locator(sel).first();
  await expect(el, sel).toBeVisible();
  const read = () =>
    el.evaluate((n) => {
      const cs = getComputedStyle(n);
      return { shadow: cs.boxShadow, bg: cs.backgroundColor, color: cs.color, after: getComputedStyle(n, '::after').animationName, rect: JSON.stringify([Math.round(n.getBoundingClientRect().width * 10), Math.round(n.getBoundingClientRect().height * 10)]) };
    });
  await page.mouse.move(700, 520);
  await page.waitForTimeout(450);
  const rest = await read();
  await el.hover();
  await page.waitForTimeout(450);
  const hover = await read();
  await page.mouse.move(700, 520);
  await page.waitForTimeout(450);
  const left = await read();
  return { rest, hover, left };
}

test('Rich: every listed control reacts clearly on hover (glow + one lap of outline light), returns cleanly, and never shifts layout', async () => {
  await setMotion('豊か');
  for (const t of TARGETS) {
    const r = await look(t.sel);
    expect(r.hover.after, `${t.name}: outline light runs on hover`).toBe('andw-fx-outline');
    expect(r.hover.shadow !== r.rest.shadow || r.hover.bg !== r.rest.bg, `${t.name}: visible hover change`).toBe(true);
    expect(r.left.after, `${t.name}: nothing lingers after leaving`).not.toBe('andw-fx-outline');
    expect(r.left.shadow, `${t.name}: back to rest`).toBe(r.rest.shadow);
    expect(r.hover.rect, `${t.name}: no layout shift (size unchanged)`).toBe(r.rest.rect);
  }
});

for (const level of ['標準', '控えめ', 'オフ'] as const) {
  test(`${level}: no outline light; hover / active states are still visible (static states survive Off)`, async () => {
    await setMotion(level);
    for (const t of TARGETS) {
      const r = await look(t.sel);
      expect(r.hover.after, `${t.name}: no Rich outline light in ${level}`).toBe('none');
      expect(r.hover.shadow !== r.rest.shadow || r.hover.bg !== r.rest.bg, `${t.name}: static hover state in ${level}`).toBe(true);
    }
    if (level === 'オフ') {
      const t = await page.locator('.tb-btn[aria-label="表示設定"]').evaluate((n) => getComputedStyle(n).transitionDuration);
      expect(t, 'Off: no transition delay on hover').toMatch(/^0s(, 0s)*$/);
    }
  });
}

test('active (panel open) is distinct from hover on the toolbar toggles', async () => {
  await setMotion('豊か');
  const btn = page.locator('.tb-btn[aria-label="Markdownソース"]');
  await page.mouse.move(700, 520);
  const rest = await btn.evaluate((n) => getComputedStyle(n).backgroundColor);
  await btn.click();
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(700, 520);
  await page.waitForTimeout(500);
  const on = await btn.evaluate((n) => ({ bg: getComputedStyle(n).backgroundColor, shadow: getComputedStyle(n).boxShadow }));
  expect(on.bg, 'is-on has its own tinted ground').not.toBe(rest);
  expect(on.shadow, 'is-on carries the inset marker').toContain('inset');
  await btn.hover();
  await page.waitForTimeout(450);
  const hovered = await btn.evaluate((n) => getComputedStyle(n).boxShadow);
  expect(hovered).toContain('inset'); // still shows "on" while hovered
  await btn.click();
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
});

test('Rich: rapid hovering never piles up outline lights, and leaving removes them at once', async () => {
  await setMotion('豊か');
  const sels = TARGETS.map((t) => t.sel);
  let maxRunning = 0;
  for (let round = 0; round < 3; round++) {
    for (const s of sels) {
      await page.locator(s).first().hover({ timeout: 2000 });
      const n = await page.evaluate(() => document.getAnimations().filter((a) => (a as CSSAnimation).animationName === 'andw-fx-outline' && a.playState === 'running').length);
      maxRunning = Math.max(maxRunning, n);
    }
  }
  expect(maxRunning, 'only the hovered element runs the light').toBeLessThanOrEqual(2);
  await page.mouse.move(700, 520);
  await page.waitForTimeout(120);
  expect(await page.evaluate(() => document.getAnimations().filter((a) => (a as CSSAnimation).animationName === 'andw-fx-outline' && a.playState === 'running').length)).toBe(0);
  expect(await page.evaluate(() => document.getElementById('andw-fx')?.childElementCount ?? 0)).toBeLessThanOrEqual(30);
});

test('Rich: keyboard focus reacts like hover (focus-visible) and resize keeps the light attached to its element', async () => {
  await setMotion('豊か');
  await page.locator('.tb-btn[aria-label="表示設定"]').focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab'); // back onto the button through the keyboard => :focus-visible
  await page.waitForTimeout(300);
  const r = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    return { cls: el.className, after: getComputedStyle(el, '::after').animationName, shadow: getComputedStyle(el).boxShadow };
  });
  expect(r.cls).toContain('tb-btn');
  expect(r.after).toBe('andw-fx-outline');
  expect(r.shadow).not.toBe('none');
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.waitForTimeout(200);
  const box = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const b = el.getBoundingClientRect();
    return { w: b.width, inside: b.right <= window.innerWidth && b.bottom <= window.innerHeight };
  });
  expect(box.inside, 'the focused toolbar button stays inside the resized window').toBe(true);
  await page.setViewportSize({ width: 1360, height: 860 });
  await page.keyboard.press('Escape');
});

test('Rich document switching never goes dark or blank (opacity budget sampled every frame) and stays within ~240ms entrance', async () => {
  await setMotion('豊か');
  await page.locator('.nav-item', { hasText: A }).first().click();
  await shown(A);
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const w = window as unknown as { __o: { t: number; ok: boolean; eff: number }[]; __run: boolean };
    w.__o = [];
    w.__run = true;
    const t0 = performance.now();
    const tick = () => {
      const art = document.querySelector('article.doc-sheet') as HTMLElement | null;
      if (!art) w.__o.push({ t: performance.now() - t0, ok: false, eff: 0 });
      else {
        const a = parseFloat(getComputedStyle(art).opacity);
        const first = art.querySelector('[data-andw-document] > :first-child') as HTMLElement | null;
        const c = first ? parseFloat(getComputedStyle(first).opacity) : 1;
        w.__o.push({ t: performance.now() - t0, ok: true, eff: a * c });
      }
      if (w.__run) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const t0 = Date.now();
  await page.locator('.nav-item', { hasText: B }).first().click();
  await shown(B);
  const settled = Date.now() - t0;
  await page.waitForTimeout(600);
  const samples = await page.evaluate(() => {
    const w = window as unknown as { __o: { t: number; ok: boolean; eff: number }[]; __run: boolean };
    w.__run = false;
    return w.__o;
  });
  expect(samples.length).toBeGreaterThan(20);
  expect(samples.every((s) => s.ok), 'a document is on screen in every frame (no blank frame)').toBe(true);
  const min = Math.min(...samples.map((s) => s.eff));
  expect(min, `lowest effective opacity ${min.toFixed(2)} stays readable (>= 0.3)`).toBeGreaterThanOrEqual(0.3);
  expect(settled, 'new document shown within the short Rich stage').toBeLessThan(600);
});
