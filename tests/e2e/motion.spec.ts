/**
 * Motion: Subtle / Standard / Rich are visibly and measurably different, Off is immediate,
 * OS reduced motion is honoured, document switching is staged without stale frames, reading stays still,
 * and nothing regresses (rapid switching, Mermaid, focus, keyboard, scroll restoration).
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SHOWCASE = path.join(ROOT, 'tests/fixtures/showcase');

test.describe.configure({ mode: 'serial' });

let userData: string;
let app: ElectronApplication;
let page: Page;

type Level = '控えめ' | '標準' | '豊か' | 'オフ';
const EXPECT: Record<Exclude<Level, 'オフ'>, { page: number; exit: number; distance: number; stagger: number; scale: number }> = {
  控えめ: { page: 180, exit: 0, distance: 0, stagger: 0, scale: 1 },
  // 標準 = the former 豊か (frozen, see tests/unit/rich-motion.test.ts). 豊か = the new game-UI level (own FX layer).
  標準: { page: 520, exit: 220, distance: 36, stagger: 55, scale: 0.96 },
  豊か: { page: 620, exit: 140, distance: 28, stagger: 24, scale: 0.985 },
};

async function launch(extra: Record<string, unknown> = {}): Promise<void> {
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' }, ...extra });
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
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
async function shown(title: string): Promise<void> {
  await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveAttribute('aria-label', new RegExp(esc(title)));
}
async function openDoc(title: string): Promise<void> {
  await page.locator('.nav-item', { hasText: title }).first().click();
  await shown(title);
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
}
const tokens = () =>
  page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    const ms = (n: string) => { const v = cs.getPropertyValue(n).trim(); return v.endsWith('ms') ? parseFloat(v) : v.endsWith('s') ? parseFloat(v) * 1000 : parseFloat(v); };
    return { page: ms('--andw-dur-page'), exit: ms('--andw-dur-exit'), sheet: ms('--andw-dur-sheet'), distance: parseFloat(cs.getPropertyValue('--andw-enter-distance')), stagger: ms('--andw-stagger'), scale: parseFloat(cs.getPropertyValue('--andw-enter-scale')), motion: document.documentElement.dataset.motion, intensity: document.documentElement.dataset.motionIntensity };
  });

test.beforeAll(async () => {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-e2e-motion-'));
  await launch();
  await openShowcase();
  await openDoc('長文要件定義書');
});
test.afterAll(async () => {
  await app?.close();
  await fs.rm(userData, { recursive: true, force: true });
});

test('Subtle / Standard / Rich differ in timing, distance, scale, exit and stagger; Off zeroes everything', async () => {
  const seen: Record<string, Awaited<ReturnType<typeof tokens>>> = {};
  for (const level of ['控えめ', '標準', '豊か'] as const) {
    await setMotion(level);
    const t = await tokens();
    seen[level] = t;
    const e = EXPECT[level];
    expect(t.motion).toBe('on');
    expect([t.page, t.exit, t.distance, t.stagger, t.scale], level).toEqual([e.page, e.exit, e.distance, e.stagger, e.scale]);
  }
  // Subtle is the quietest; Standard (the former Rich) and Rich (new) are both staged, with Rich's stage the longest.
  expect(seen['控えめ']!.page).toBeLessThan(seen['標準']!.page);
  expect(seen['標準']!.page).toBeLessThan(seen['豊か']!.page);
  expect(seen['控えめ']!.exit).toBe(0);
  expect(seen['豊か']!.exit).toBeGreaterThan(0);

  await setMotion('オフ');
  const off = await tokens();
  expect(off.motion).toBe('off');
  expect([off.page, off.exit, off.sheet, off.distance, off.stagger]).toEqual([0, 0, 0, 0, 0]);
  expect(off.scale).toBe(1);
});

test('document entrance uses the intensity (duration / stagger); exit only for Standard and Rich; Off swaps at once', async () => {
  const titles = ['悪意ある入力', '長文要件定義書'];
  let next = 0;
  for (const level of ['控えめ', '標準', '豊か', 'オフ'] as const) {
    await setMotion(level);
    const target = titles[next++ % 2]!;
    // Observe the page from inside: record the old article getting is-leaving, and the new article's animations.
    await page.evaluate(() => {
      const w = window as unknown as { __m: { leaving: boolean; start: number; firstShown: number; anims: { name: string; dur: number; delays: number[] } | null } };
      w.__m = { leaving: false, start: performance.now(), firstShown: 0, anims: null };
      new MutationObserver(() => {
        const old = document.querySelector('article.doc-sheet.is-leaving');
        if (old) w.__m.leaving = true;
      }).observe(document.querySelector('.canvas')!, { subtree: true, attributes: true, childList: true });
    });
    await page.locator('.nav-item', { hasText: target }).first().click();
    await shown(target);
    const m = await page.evaluate(() => {
      const w = window as unknown as { __m: { leaving: boolean; start: number } };
      const art = document.querySelector('article.doc-sheet')!;
      // The Rich text reveal (fx/reveal.ts, tested in text-reveal.spec.ts) is script-driven WAAPI, not a CSS entrance animation.
      const anims = art.getAnimations({ subtree: true }).filter((a) => a instanceof CSSAnimation).map((a) => {
        const t = (a.effect as KeyframeEffect).getTiming();
        return { name: (a as CSSAnimation).animationName, dur: Number(t.duration), delay: Number(t.delay) };
      });
      const sceneDelay = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--fx-scene-delay')) || 0; // Rich scene B holds the content back a little
      return { leaving: w.__m.leaving, elapsed: performance.now() - w.__m.start, anims, sceneDelay };
    });
    const e = level === 'オフ' ? null : EXPECT[level];
    if (level === '標準' || level === '豊か') expect(m.leaving, `${level}: the old document plays an exit`).toBe(true);
    else expect(m.leaving, `${level}: no exit`).toBe(false);
    if (level === 'オフ') {
      expect(m.anims, 'Off: nothing animates').toEqual([]);
      expect(m.elapsed, 'Off: new document appears at once').toBeLessThan(400);
    } else {
      const staggered = m.anims.map((a) => a.delay - m.sceneDelay).filter((d) => d > 0);
      if (level === '豊か') {
        // New Rich: diagonal mask wipe + depth (header far, blocks near), blocks staggered; none of the Standard animation names.
        expect(m.anims.find((x) => x.name === 'andw-rich-enter')!.dur, 'Rich: calm entrance runs for --fx-wipe (240ms)').toBe(240);
        expect(m.anims.find((x) => x.name === 'andw-rich-far'), 'Rich: header depth layer').toBeTruthy();
        expect(m.anims.filter((x) => x.name === 'andw-rich-near').length, 'Rich: first blocks arrive in depth').toBeGreaterThan(2);
        expect(m.anims.find((x) => x.name === 'andw-fade-only'), 'Rich does not reuse the Standard staging').toBeUndefined();
        expect(staggered.map((d) => Math.round(d)).sort((a, b) => a - b).slice(0, 4), 'Rich: header then blocks one after another').toEqual([24, 48, 72, 96]);
      } else {
        const slide = m.anims.find((x) => x.name === 'andw-enter');
        expect(slide, `${level}: entrance animation present`).toBeTruthy();
        expect(slide!.dur, level).toBe(e!.page);
        if (level === '標準') expect(m.anims.find((x) => x.name === 'andw-fade-only')!.dur, 'Standard (former Rich): the article itself only settles quickly').toBeCloseTo(e!.page * 0.4, 0);
        if (level === '標準') expect(staggered.sort((a, b) => a - b).slice(0, 3), 'Standard (former Rich): first blocks arrive one after another').toEqual([55, 110, 165]);
        else expect(staggered, `${level}: no stagger`).toEqual([]);
        expect(m.anims.find((x) => x.name.startsWith('andw-rich-')), `${level}: no Rich-only animation`).toBeUndefined();
      }
    }
  }
});

test('rapid switching never reveals an intermediate or stale document', async () => {
  await setMotion('豊か');
  await openDoc('長文要件定義書');
  const order = ['悪意ある入力', '文書ビューア 表示仕様', 'リンク確認ノート', 'empty.md', '長文要件定義書', '悪意ある入力'];
  await page.evaluate(() => {
    const labels = new Set<string>();
    (window as unknown as { __labels: Set<string> }).__labels = labels;
    const tick = () => {
      document.querySelectorAll('article.doc-sheet').forEach((a) => labels.add(a.getAttribute('aria-label') ?? ''));
      requestAnimationFrame(tick);
    };
    tick();
  });
  for (const title of order) await page.locator('.nav-item', { hasText: title }).first().click({ noWaitAfter: true, delay: 0 });
  await shown('悪意ある入力');
  await page.waitForTimeout(700);
  const result = await page.evaluate(() => ({
    labels: [...(window as unknown as { __labels: Set<string> }).__labels],
    articles: document.querySelectorAll('article.doc-sheet').length,
    leaving: document.querySelectorAll('.is-leaving').length,
  }));
  expect(result.articles).toBe(1);
  expect(result.leaving).toBe(0);
  // Only the document we started on and the last one we asked for were ever on screen.
  for (const label of result.labels) expect(label, 'an intermediate document was shown').toMatch(/長文要件定義書|悪意ある入力/);
});

test('selection indicator glides to the selected row (transform only) and follows the tab', async () => {
  await setMotion('標準');
  await openDoc('悪意ある入力');
  const y = async () =>
    page.evaluate(() => {
      const ind = document.querySelector('.nav-indicator') as HTMLElement;
      const sel = document.querySelector('.nav-item[aria-current="page"]') as HTMLElement;
      const inner = document.querySelector('.nav-inner') as HTMLElement;
      const m = new DOMMatrix(getComputedStyle(ind).transform);
      return { ty: m.m42, expected: sel.getBoundingClientRect().top - inner.getBoundingClientRect().top, opacity: getComputedStyle(ind).opacity, prop: getComputedStyle(ind).transitionProperty };
    });
  await page.waitForTimeout(500);
  const a = await y();
  expect(a.opacity).toBe('1');
  expect(Math.abs(a.ty - a.expected)).toBeLessThan(3);
  expect(a.prop).toContain('transform');
  await openDoc('長文要件定義書');
  await page.waitForTimeout(500);
  const b = await y();
  expect(Math.abs(b.ty - b.expected)).toBeLessThan(3);
  expect(Math.abs(b.ty - a.ty)).toBeGreaterThan(10); // it actually moved

  // Tabs: thumb slides, panel enters from the side.
  await page.getByRole('tab', { name: 'タグ' }).click();
  await expect(page.locator('.segmented-thumb')).toHaveAttribute('data-pos', '2');
  const panel = await page.locator('.tab-panel').evaluate((el) => ({ anim: getComputedStyle(el).animationName, dur: getComputedStyle(el).animationDuration }));
  expect(panel.anim).toBe('andw-slide-in');
  expect(parseFloat(panel.dur) * 1000).toBe(300); // Standard = former Rich tab duration
  await page.getByRole('tab', { name: 'カテゴリ' }).click();
});

test('source pane: the grid track animates open/closed, the pane exits before it unmounts; Off is immediate', async () => {
  const sample = () =>
    page.evaluate(
      () =>
        new Promise<{ t: number; w: number; closing: boolean; mounted: boolean }[]>((resolve) => {
          const out: { t: number; w: number; closing: boolean; mounted: boolean }[] = [];
          const t0 = performance.now();
          const tick = () => {
            const slot = document.querySelector('.source-slot') as HTMLElement;
            out.push({ t: performance.now() - t0, w: slot.getBoundingClientRect().width, closing: !!document.querySelector('.source-pane.is-closing'), mounted: !!document.querySelector('.source-pane') });
            if (performance.now() - t0 < 900) requestAnimationFrame(tick);
            else resolve(out);
          };
          requestAnimationFrame(tick);
          (document.querySelector('button[aria-label="Markdownソース"]') as HTMLElement).click();
        }),
    );

  for (const level of ['標準', '豊か'] as const) {
    await setMotion(level);
    const open = await sample();
    const final = open.at(-1)!.w;
    expect(final, `${level}: final width`).toBeGreaterThan(250);
    const mid = open.filter((s) => s.w > 8 && s.w < final - 8);
    expect(mid.length, `${level}: intermediate widths = the track really animates`).toBeGreaterThan(2);
    const close = await sample();
    expect(close.some((s) => s.closing && s.mounted), `${level}: pane plays an exit`).toBe(true);
    expect(close.at(-1)!.mounted, `${level}: unmounted after the exit`).toBe(false);
    expect(close.at(-1)!.w).toBeLessThan(2);
  }
  await setMotion('オフ');
  const offOpen = await sample();
  expect(offOpen.filter((s) => s.t < 120).every((s) => s.w < 2 || s.w > 250)).toBe(true); // jumps straight to the end
  expect(offOpen.at(-1)!.w).toBeGreaterThan(250);
  const offClose = await sample();
  expect(offClose.some((s) => s.closing)).toBe(false);
  expect(offClose.at(-1)!.mounted).toBe(false);
});

test('theme change cross-fades (view transition) unless Off; no document re-parse is needed', async () => {
  const probe = (to: string) =>
    page.evaluate(
      (value) =>
        new Promise<{ viewTransition: boolean; theme: string | undefined }>((resolve) => {
          let seen = false;
          const t0 = performance.now();
          const tick = () => {
            const anims = document.documentElement.getAnimations({ subtree: true });
            if (anims.some((a) => String((a.effect as KeyframeEffect | null)?.pseudoElement ?? '').startsWith('::view-transition'))) seen = true;
            if (performance.now() - t0 < 700) requestAnimationFrame(tick);
            else resolve({ viewTransition: seen, theme: document.documentElement.dataset.theme });
          };
          requestAnimationFrame(tick);
          (document.querySelector(`input[name="theme-fixed"][value="${value}"]`) as HTMLInputElement).click();
        }),
      to,
    );
  await setMotion('標準');
  await page.keyboard.press('Control+,');
  const withMotion = await probe('codex-ice-light');
  expect(withMotion.theme).toBe('codex-ice-light');
  expect(withMotion.viewTransition, 'cross-fade ran').toBe(true);
  await page.getByRole('button', { name: '完了' }).click();

  await setMotion('オフ');
  await page.keyboard.press('Control+,');
  const without = await probe('codex-ice-dark');
  expect(without.theme).toBe('codex-ice-dark');
  expect(without.viewTransition, 'Off: no transition').toBe(false);
  await page.getByRole('button', { name: '完了' }).click();
});

test('reading is still: no running animation while a document is on screen (Rich included)', async () => {
  await setMotion('豊か');
  await openDoc('文書ビューア 表示仕様');
  await expect(page.locator('.md-mermaid[data-status="ready"]').first()).toBeVisible({ timeout: 20000 });
  await page.mouse.move(700, 520); // hover lights (one-shot, ~1.5s) belong to the pointer, not to the reading surface
  await page.waitForTimeout(1900);
  const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').map((a) => (a as CSSAnimation).animationName ?? a.constructor.name));
  expect(running, `still running: ${running.join(', ')}`).toEqual([]);
  // Scrolling adds none either.
  await page.locator('.canvas').evaluate((el) => el.scrollTo({ top: 800, behavior: 'instant' }));
  await page.waitForTimeout(700);
  const afterScroll = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);
  expect(afterScroll).toBe(0);
});

test('OS reduced motion: instant swap, no exit, no animations', async () => {
  await setMotion('豊か');
  await page.keyboard.press('Control+,');
  await page.getByRole('dialog').locator('label.choice', { hasText: 'OSに従う' }).first().click();
  await page.getByRole('button', { name: '完了' }).click();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.motion)).toBe('off');
  const t0 = Date.now();
  await page.locator('.nav-item', { hasText: '悪意ある入力' }).first().click();
  await shown('悪意ある入力');
  expect(Date.now() - t0).toBeLessThan(600);
  expect(await page.evaluate(() => document.querySelectorAll('.is-leaving').length)).toBe(0);
  expect(await page.evaluate(() => document.querySelector('article.doc-sheet')!.getAnimations({ subtree: true }).length)).toBe(0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.motion)).toBe('on');
});

test('regressions under Rich: Mermaid after a switch, keyboard open keeps focus, Back/Forward and scroll restore', async () => {
  await setMotion('豊か');
  // Keyboard: focus a nav item and open it with Enter; focus stays where the user is.
  const item = page.locator('.nav-item', { hasText: '長文要件定義書' }).first();
  await item.focus();
  await page.keyboard.press('Enter');
  await shown('長文要件定義書');
  expect(await page.evaluate(() => document.activeElement?.classList.contains('nav-item'))).toBe(true);
  await page.locator('.canvas').evaluate((el) => el.scrollTo({ top: 1500, behavior: 'instant' }));
  await page.waitForTimeout(250);

  await openDoc('文書ビューア 表示仕様');
  await expect(page.locator('.md-mermaid[data-status="ready"]').first()).toBeVisible({ timeout: 20000 });
  await page.keyboard.press('Alt+ArrowLeft');
  await shown('長文要件定義書');
  await expect.poll(() => page.locator('.canvas').evaluate((el) => el.scrollTop)).toBeGreaterThan(1300);
  await page.keyboard.press('Alt+ArrowRight');
  await shown('文書ビューア 表示仕様');
  await expect(page.locator('.md-mermaid[data-status="ready"]').first()).toBeVisible({ timeout: 20000 });
});
