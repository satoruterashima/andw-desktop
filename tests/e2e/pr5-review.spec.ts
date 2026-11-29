/**
 * Dock, history, search, source pane, Mermaid and sidebar checks (real built Electron app):
 *  - floating dock: appears past the threshold, stays on scroll-up, retracts only at the very top (motion ON and OFF)
 *  - dock never hides the last lines / focused controls
 *  - history restores scrollTop 0, search palette ignores IME composition,
 *    source pane stays inside its grid track
 *  - Mermaid: centred, auto-fitted to the frame width, zoomable, in every theme
 *  - sidebar readability with a many-document workspace
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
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
/** Clicks the nav item and waits until THAT document is on screen (the previous one plays a short exit first). */
async function openDoc(title: string): Promise<void> {
  await page.locator('.nav-item', { hasText: title }).first().click();
  await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveAttribute('aria-label', new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
}
const scrollTo = (top: number) => page.locator('.canvas').evaluate((el, t) => el.scrollTo({ top: t, behavior: 'instant' }), top);
const scrollTop = () => page.locator('.canvas').evaluate((el) => el.scrollTop);
const toolbar = () => page.locator('.toolbar');
const dock = () => page.locator('.dock');
async function setMotion(label: 'オン' | 'オフ'): Promise<void> {
  await page.keyboard.press('Control+,');
  await page.getByRole('dialog').locator('label.choice', { hasText: label }).first().click();
  await page.getByRole('button', { name: '完了' }).click();
}

test.beforeAll(async () => {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-e2e-pr5-'));
  await launch();
  await openDir(SHOWCASE);
});
test.afterAll(async () => {
  await app?.close();
  await fs.rm(userData, { recursive: true, force: true });
});

for (const motion of ['オン', 'オフ'] as const) {
  test(`dock: down → partly up (stays) → very top (retracts) → down again, motion ${motion}`, async () => {
    await setMotion(motion);
    await openDoc('長文要件定義書');
    await expect(toolbar()).not.toHaveClass(/is-docked/);

    await scrollTo(900);
    await expect(dock()).toHaveClass(/is-visible/);
    await expect(toolbar()).toHaveClass(/is-docked/);

    // Scrolling UP does not retract the dock, however far — until the very top.
    for (const top of [600, 300, 120, 40, 6]) {
      await scrollTo(top);
      await page.waitForTimeout(150);
      await expect(dock(), `scrollTop ${top}`).toHaveClass(/is-visible/);
      await expect(toolbar(), `scrollTop ${top}`).toHaveClass(/is-docked/);
    }
    await scrollTo(0);
    await expect(dock()).not.toHaveClass(/is-visible/);
    await expect(toolbar()).not.toHaveClass(/is-docked/);

    await scrollTo(700);
    await expect(dock()).toHaveClass(/is-visible/);
    await shot(`pr5-dock-${motion === 'オン' ? 'motion-on' : 'motion-off'}`);
  });
}

test('dock: "↑ 先頭へ" keeps the dock until the top is reached; navigation, Back/Forward and short pages keep state consistent', async () => {
  await setMotion('オン');
  await openDoc('長文要件定義書');
  await scrollTo(1500);
  await expect(dock()).toHaveClass(/is-visible/);

  // Smooth scroll to the top: the dock is still there part-way, gone at the top.
  await dock().getByRole('button', { name: '先頭へ' }).click();
  await expect.poll(scrollTop).toBeLessThan(4);
  await expect(dock()).not.toHaveClass(/is-visible/);
  await expect(toolbar()).not.toHaveClass(/is-docked/);

  // Document switch while docked → the new document opens at the top with the toolbar.
  await scrollTo(1200);
  await expect(dock()).toHaveClass(/is-visible/);
  await openDoc('悪意ある入力');
  await expect(page.locator('[data-andw-document] h1').first()).toBeVisible();
  await expect.poll(scrollTop).toBeLessThan(5);
  await expect(toolbar()).not.toHaveClass(/is-docked/);
  await expect(dock()).not.toHaveClass(/is-visible/);

  // Back restores the earlier reading position and the dock with it; Forward returns to the top state.
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page.locator('[data-andw-document] h1')).toHaveText('長文要件定義書（架空サンプル）');
  await expect.poll(scrollTop).toBeGreaterThan(900);
  await expect(dock()).toHaveClass(/is-visible/);
  await page.keyboard.press('Alt+ArrowRight');
  await expect(toolbar()).not.toHaveClass(/is-docked/);

  // A page too short to scroll never shows the dock, even if the previous page had it.
  await openDoc('長文要件定義書');
  await scrollTo(800);
  await expect(dock()).toHaveClass(/is-visible/);
  await openDoc('empty.md');
  await expect(page.getByRole('heading', { name: 'この文書は空です' })).toBeVisible();
  await expect(toolbar()).not.toHaveClass(/is-docked/);
  await expect(dock()).not.toHaveClass(/is-visible/);
});

test('dock never covers the last lines or a focused control', async () => {
  await openDoc('文書ビューア 表示仕様');
  await scrollTo(0);
  const padding = await page.locator('.canvas').evaluate((el) => ({ scroll: parseFloat(getComputedStyle(el).scrollPaddingBottom), inner: parseFloat(getComputedStyle(el.querySelector('.canvas-inner')!).paddingBottom) }));
  expect(padding.scroll).toBeGreaterThanOrEqual(96);
  expect(padding.inner).toBeGreaterThanOrEqual(96);

  // Bottom of the document: the last content sits clearly above the dock.
  await scrollTo(100000);
  await expect(dock()).toHaveClass(/is-visible/);
  const gap = await page.evaluate(() => {
    const dockTop = document.querySelector('.dock')!.getBoundingClientRect().top;
    const last = [...document.querySelectorAll('[data-andw-document] > *')].at(-1)!.getBoundingClientRect().bottom;
    return dockTop - last;
  });
  expect(gap).toBeGreaterThanOrEqual(8);
  await shot('pr5-dock-bottom-clearance');

  // Keyboard focus on a control near the bottom edge scrolls it clear of the dock.
  await scrollTo(0);
  await page.evaluate(() => document.querySelector('.canvas')!.scrollTo({ top: 400 }));
  await expect(dock()).toHaveClass(/is-visible/);
  const target = page.locator('[data-andw-document] .md-code pre').last();
  await target.focus();
  await page.waitForTimeout(300);
  const overlap = await page.evaluate(() => {
    const a = document.activeElement!.getBoundingClientRect();
    const d = document.querySelector('.dock')!.getBoundingClientRect();
    return Math.min(a.bottom, d.bottom) - Math.max(a.top, d.top) > 0 && Math.min(a.right, d.right) - Math.max(a.left, d.left) > 0;
  });
  expect(overlap).toBe(false);
});

test('history: a saved scroll position of 0 is restored (not the old anchor)', async () => {
  await openDoc('長文要件定義書');
  await scrollTo(0);
  await page.locator('.toc a', { hasText: '7. 補足' }).click();
  await expect.poll(scrollTop).toBeGreaterThan(1500);
  // Let the smooth anchor scroll finish before the reader scrolls back up themselves.
  let prev = -1;
  await expect.poll(async () => { const cur = await scrollTop(); const stable = cur === prev; prev = cur; return stable; }, { intervals: [150] }).toBe(true);
  await scrollTo(0); // the reader returns to the top on their own
  await page.waitForTimeout(300);
  await expect(toolbar()).not.toHaveClass(/is-docked/);
  await openDoc('悪意ある入力');
  await expect(page.locator('[data-andw-document] h1').first()).toBeVisible();
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page.locator('[data-andw-document] h1')).toHaveText('長文要件定義書（架空サンプル）');
  await page.waitForTimeout(2200); // long enough for a (wrongly) triggered smooth anchor scroll to show up
  expect(await scrollTop()).toBeLessThan(5);
});

test('search palette: Enter/arrows during IME composition do nothing; a normal Enter opens the document', async () => {
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: '文書を検索' });
  const input = palette.getByRole('combobox');
  await input.evaluate((el) => el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await expect(palette).toBeVisible(); // still open: nothing was selected
  await input.evaluate((el) => el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  await page.waitForTimeout(80);
  await page.keyboard.type('悪意');
  await page.keyboard.press('Enter');
  await expect(palette).toBeHidden();
  await expect(page.locator('[data-andw-document] h1').first()).toContainText('悪意ある入力');
});

test('source pane stays inside its grid track at 1360 / 1080 / 760 px', async () => {
  await openDoc('長文要件定義書');
  await page.keyboard.press('Control+Shift+E');
  const pane = page.locator('.source-pane');
  await expect(pane).toBeVisible();
  await pane.getByRole('separator').focus();
  for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowRight'); // ask for the maximum width
  for (const width of [1360, 1080, 760]) {
    await page.setViewportSize({ width, height: 860 });
    await page.waitForTimeout(250);
    const m = await page.evaluate(() => {
      const p = document.querySelector('.source-pane')!.getBoundingClientRect();
      const c = document.querySelector('.canvas')!.getBoundingClientRect();
      const close = document.querySelector('.source-pane button[aria-label="ソースを閉じる"]')!.getBoundingClientRect();
      return { paneRight: p.right, canvasLeft: c.left, canvasWidth: c.width, closeRight: close.right, vw: window.innerWidth, overflow: document.documentElement.scrollWidth > window.innerWidth };
    });
    expect(m.paneRight, `${width}px: source overlaps preview`).toBeLessThanOrEqual(m.canvasLeft + 1);
    expect(m.closeRight, `${width}px: close button outside the pane`).toBeLessThanOrEqual(m.paneRight + 1);
    expect(m.canvasWidth, `${width}px: preview too narrow`).toBeGreaterThan(150);
    expect(m.overflow, `${width}px`).toBe(false);
    await shot(`pr5-source-${width}`);
  }
  await page.setViewportSize({ width: 1360, height: 860 });
  await page.keyboard.press('Control+Shift+E');
});

test('Mermaid is centred and auto-fitted; zoom controls work; wide diagrams fit without clipping', async () => {
  await openDoc('幅の広いフロー図');
  const frameEl = page.locator('.md-mermaid-frame').first();
  await expect(page.locator('.md-mermaid[data-status="ready"]').first()).toBeVisible({ timeout: 20000 });
  const frame = (await frameEl.elementHandle().then((h) => h!.contentFrame()))!;
  const measure = () =>
    frame.evaluate(() => {
      const svg = document.querySelector('svg')!.getBoundingClientRect();
      return { left: svg.left, right: svg.right, cx: svg.left + svg.width / 2, w: svg.width, vw: window.innerWidth, scrollW: document.documentElement.scrollWidth };
    });

  // One sample: the parent's frame box (content width) and the iframe element, then the frame's own layout.
  const sample = async () => {
    const box = await frameEl.evaluate((el) => {
      const sc = el.parentElement!;
      const cs = getComputedStyle(sc);
      return { boxW: sc.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), frameW: el.getBoundingClientRect().width };
    });
    return { ...box, ...(await measure()) };
  };
  // The frame can still be resizing (scrollbar appears, entrance finishes). Wait until its width is final — the iframe
  // fills its box, the frame's own viewport has caught up with it, and nothing changed since the previous sample — and
  // judge exactly that sample. The fit itself is NOT part of the wait, so a diagram that stays wider than the frame fails.
  let fit = await sample();
  await expect.poll(async () => {
    const prev = fit;
    fit = await sample();
    const settled = Math.abs(fit.frameW - fit.boxW) < 1 && Math.abs(fit.vw - fit.frameW) < 1;
    return settled && (['boxW', 'vw', 'scrollW', 'left', 'right', 'w'] as const).every((k) => prev[k] === fit[k]);
  }, { timeout: 4000 }).toBe(true);
  expect(fit.scrollW, 'fit: no horizontal scroll inside the frame').toBeLessThanOrEqual(fit.vw + 1);
  expect(fit.left, 'fit: not clipped on the left').toBeGreaterThanOrEqual(-1);
  expect(fit.right, 'fit: not clipped on the right').toBeLessThanOrEqual(fit.vw + 1);
  expect(Math.abs(fit.cx - fit.vw / 2), 'fit: horizontally centred').toBeLessThanOrEqual(2);

  const diagram = page.locator('.md-mermaid').first();
  await diagram.hover();
  await diagram.getByRole('button', { name: '図を拡大' }).click();
  await diagram.getByRole('button', { name: '図を拡大' }).click();
  await diagram.getByRole('button', { name: '図を拡大' }).click();
  await page.waitForTimeout(200);
  let m = await measure();
  expect(m.scrollW, 'zoomed in: scrolls inside the frame instead of clipping').toBeGreaterThan(m.vw);
  await shot('pr5-mermaid-wide-zoomed');
  await diagram.getByRole('button', { name: '図を幅に合わせる' }).click();
  await page.waitForTimeout(200);
  m = await measure();
  expect(m.scrollW).toBeLessThanOrEqual(m.vw + 1);
  expect(Math.abs(m.cx - m.vw / 2)).toBeLessThanOrEqual(2);
  // The parent's frame height follows the diagram (no big empty band, no cut-off).
  const heights = await page.evaluate(() => ({ frame: document.querySelector<HTMLIFrameElement>('.md-mermaid-frame')!.clientHeight }));
  const inner = await frame.evaluate(() => Math.ceil(document.querySelector('svg')!.getBoundingClientRect().height));
  expect(heights.frame).toBeGreaterThanOrEqual(inner);
  expect(heights.frame - inner).toBeLessThan(40);
  await shot('pr5-mermaid-wide-fit');

  // A short diagram stays centred as well.
  const second = page.locator('.md-mermaid').nth(1);
  await second.scrollIntoViewIfNeeded();
  await expect(second).toHaveAttribute('data-status', 'ready', { timeout: 20000 });
  const frame2 = (await page.locator('.md-mermaid-frame').nth(1).elementHandle().then((h) => h!.contentFrame()))!;
  const m2 = await frame2.evaluate(() => {
    const svg = document.querySelector('svg')!.getBoundingClientRect();
    return { cx: svg.left + svg.width / 2, vw: window.innerWidth };
  });
  expect(Math.abs(m2.cx - m2.vw / 2)).toBeLessThanOrEqual(2);

  // An extremely wide diagram is fitted down to a legibility floor, then scrolls inside its frame: never clipped on the left.
  const third = page.locator('.md-mermaid').nth(2);
  await third.scrollIntoViewIfNeeded();
  await expect(third).toHaveAttribute('data-status', 'ready', { timeout: 20000 });
  const frame3 = (await page.locator('.md-mermaid-frame').nth(2).elementHandle().then((h) => h!.contentFrame()))!;
  const m3 = await frame3.evaluate(() => {
    const svg = document.querySelector('svg')!.getBoundingClientRect();
    return { left: svg.left, w: svg.width, vw: window.innerWidth, scrollW: document.documentElement.scrollWidth, scrollLeft: document.documentElement.scrollLeft };
  });
  expect(m3.left + m3.scrollLeft, 'wide: starts at the left edge, nothing cut off').toBeGreaterThanOrEqual(-1);
  expect(m3.scrollW, 'wide: scrollable').toBeGreaterThan(m3.vw);
  expect(m3.w, 'wide: not shown at full natural size (it was fitted down)').toBeLessThan(m3.scrollW + 1);
  await shot('pr5-mermaid-extra-wide');
});

test('sidebar and document info stay readable with a many-document workspace', async () => {
  const hub = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-devhub-'));
  try {
    const roles = ['requirements', 'architecture', 'design', 'specification', 'workflow', 'api', 'testing', 'manual', 'plan', 'security', 'decision', 'overview'];
    const docs: string[] = [];
    await fs.mkdir(path.join(hub, 'docs'), { recursive: true });
    for (let i = 0; i < 40; i++) {
      const id = `doc${String(i).padStart(2, '0')}`;
      const title = `${['要件定義', '画面設計', 'API仕様', 'テスト計画', '運用手順', 'セキュリティ方針'][i % 6]}（第${i + 1}版・長めの日本語タイトルが折り返されるかを確認する）`;
      await fs.writeFile(path.join(hub, 'docs', `${id}.md`), `# ${title}\n\n## 概要\n\n本文です。docs/doc00.md を参照。\n\n## 詳細\n\n説明が続きます。\n`, 'utf8');
      docs.push(`  - id: ${id}\n    role: ${roles[i % roles.length]}\n    path: docs/${id}.md`);
    }
    await fs.writeFile(path.join(hub, 'ANDW.md'), `---\nandw_version: 1\ntype: project\nid: devhub\nname: SATO Dev Hub（検証用）\ndocuments:\n${docs.join('\n')}\n---\n# SATO Dev Hub\n`, 'utf8');
    await openDir(hub);
    await openDoc('API仕様（第3版');
    await expect(page.locator('[data-andw-document] h1')).toBeVisible();

    const probe = await page.evaluate(() => {
      const size = (sel: string) => {
        const el = document.querySelector(sel);
        return el ? parseFloat(getComputedStyle(el).fontSize) : null;
      };
      const side = document.querySelector('.sidebar-scroll')!;
      return {
        sub: size('.nav-item-sub'), count: size('.nav-count'), head: size('.nav-project-name'), rule: size('.nav-rule'),
        outlineTitle: size('.outline-title'), factsDt: size('.facts dt'), factsCode: size('.facts code'),
        sideOverflow: side.scrollWidth > side.clientWidth + 1,
        groups: document.querySelectorAll('.nav-category').length,
        items: document.querySelectorAll('.nav-item').length,
      };
    });
    expect(probe.items).toBe(40);
    expect(probe.sideOverflow).toBe(false);
    for (const key of ['sub', 'count', 'head', 'rule', 'outlineTitle', 'factsCode'] as const) expect(probe[key], key).toBeGreaterThanOrEqual(11.5);
    expect(probe.factsDt!).toBeGreaterThanOrEqual(12);
    await shot('pr5-sidebar-many-docs-dark');

    await page.keyboard.press('Control+,');
    const dlg = page.getByRole('dialog');
    await dlg.getByText('Light', { exact: true }).click();
    await page.getByRole('button', { name: '完了' }).click();
    await shot('pr5-sidebar-many-docs-light');
    await page.keyboard.press('Control+,');
    await page.getByRole('dialog').getByText('Dark', { exact: true }).click();
    await page.getByRole('button', { name: '完了' }).click();
  } finally {
    await fs.rm(hub, { recursive: true, force: true });
  }
});
