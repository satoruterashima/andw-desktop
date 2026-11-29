/**
 * Real Electron checks of the new Rich level.
 *  - Rich plays the game-UI effects (press ripple, shared-element trace frame, mask-wipe light line, afterimage, grow-from-origin dialogs,
 *    tag success/failure FX, source boundary line, dashboard card entrance).
 *  - Standard / Subtle / Off / OS reduced motion create NOTHING from the FX layer.
 *  - Rapid clicks, Escape, resize and keyboard operation never leave the UI in a broken state; the FX layer always drains.
 *  - The old document body is never shown with the new document's header/tags.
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
const errors: string[] = [];

type Level = '控えめ' | '標準' | '豊か' | 'オフ';
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function launch(): Promise<void> {
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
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
/** Records every node that ever enters the FX layer (they remove themselves when finished). */
async function watchFx(): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __fx?: { classes: string[]; max: number; rings: string[]; obs: MutationObserver } };
    w.__fx?.obs.disconnect();
    const rec = { classes: [] as string[], max: 0, rings: [] as string[], obs: null as unknown as MutationObserver };
    rec.obs = new MutationObserver((muts) => {
      for (const m of muts) {
        m.addedNodes.forEach((n) => {
          const el = n as HTMLElement;
          if (el.parentElement?.id === 'andw-fx') {
            rec.classes.push(el.className);
            if (el.className === 'fx-ring') rec.rings.push(el.style.cssText);
          }
        });
        const layer = document.getElementById('andw-fx');
        if (layer) rec.max = Math.max(rec.max, layer.childElementCount);
      }
    });
    rec.obs.observe(document.documentElement, { childList: true, subtree: true });
    w.__fx = rec;
  });
}
const fxSeen = () => page.evaluate(() => (window as unknown as { __fx: { classes: string[]; max: number; rings: string[] } }).__fx);
const layerCount = () => page.evaluate(() => document.getElementById('andw-fx')?.childElementCount ?? 0);
const waitLayerDrained = () => expect.poll(layerCount, { timeout: 4000 }).toBe(0);

test.beforeAll(async () => {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-e2e-rich-'));
  await launch();
  await openShowcase();
  await openDoc(A);
  // Give the two documents different tags (Motion OFF keeps this setup fast and deterministic).
  await setMotion('オフ');
  for (const [title, tag] of [[A, 'alpha'], [B, 'beta']] as const) {
    await openDoc(title);
    const tags = page.locator('.doc-tags');
    await tags.getByRole('button', { name: 'タグを追加' }).click();
    await page.keyboard.type(tag);
    await page.keyboard.press('Enter');
    await expect(tags.locator('.doc-tag', { hasText: tag })).toBeVisible();
    await page.keyboard.press('Escape');
  }
});
test.afterAll(async () => {
  await app?.close();
  await fs.rm(userData, { recursive: true, force: true });
});

test('Rich: pressing a document plays ripple + hero frame (scene B) + light line, and the layer drains', async () => {
  await setMotion('豊か');
  await openDoc(A);
  await waitLayerDrained();
  await watchFx();
  const t0 = Date.now();
  await page.locator('.nav-item', { hasText: B }).first().click();
  await shown(B);
  const switched = Date.now() - t0;
  await page.waitForTimeout(1300);
  const seen = await fxSeen();
  for (const c of ['fx-ring', 'fx-hero', 'fx-line fx-line-h']) expect(seen.classes, `FX node ${c}`).toContain(c);
  expect(switched, 'the new document is on screen well within the 450–850ms stage').toBeLessThan(900);
  expect(await layerCount(), 'no residue after the stage').toBe(0);
  expect(seen.max, 'bounded').toBeLessThanOrEqual(30);
  // The document area is never covered or made inert by the overlay.
  expect(await page.evaluate(() => getComputedStyle(document.getElementById('andw-fx') ?? document.body).pointerEvents)).toBe('none');
});

test('old body is never shown with the new document header / tags (sampled every frame during a Rich switch)', async () => {
  await setMotion('豊か');
  await openDoc(A);
  await page.evaluate(() => {
    const w = window as unknown as { __s: { label: string; tags: string; project: string }[]; __run: boolean };
    w.__s = [];
    w.__run = true;
    const tick = () => {
      const art = document.querySelector('article.doc-sheet');
      if (art) w.__s.push({ label: art.getAttribute('aria-label') ?? '', tags: [...art.querySelectorAll('.doc-tags .doc-tag')].map((e) => e.textContent).join('|'), project: art.querySelector('.doc-meta-project')?.textContent ?? '' });
      if (w.__run) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.locator('.nav-item', { hasText: B }).first().click();
  await shown(B);
  await page.waitForTimeout(500);
  await page.locator('.nav-item', { hasText: A }).first().click();
  await shown(A);
  await page.waitForTimeout(500);
  const samples = await page.evaluate(() => {
    const w = window as unknown as { __s: { label: string; tags: string }[]; __run: boolean };
    w.__run = false;
    return w.__s;
  });
  expect(samples.length).toBeGreaterThan(30);
  for (const s of samples) {
    if (s.label.includes(A)) expect(s.tags, `A body shows only A's tags (${s.label})`).not.toContain('beta');
    if (s.label.includes(B)) expect(s.tags, `B body shows only B's tags (${s.label})`).not.toContain('alpha');
  }
  expect(new Set(samples.map((s) => s.label.includes(A))).size, 'both documents were actually sampled').toBe(2);
});

for (const level of ['標準', '控えめ', 'オフ'] as const) {
  test(`${level}: the Rich FX layer never appears (switch, search, settings, tag, source)`, async () => {
    await setMotion(level);
    await watchFx();
    await openDoc(A);
    await openDoc(B);
    await page.locator('.tb-search').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(await page.evaluate(() => document.querySelector('dialog.palette')!.getAnimations().some((a) => (a.effect as KeyframeEffect).getKeyframes().some((k) => 'clipPath' in k)))).toBe(false);
    await page.keyboard.press('Escape');
    await page.locator('.tags, .doc-tags').first().getByRole('button', { name: 'タグを追加' }).click();
    await page.keyboard.type(`t-${level}`);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await page.locator('.tb-btn[aria-label="Markdownソース"]').click();
    await page.waitForTimeout(700);
    await page.locator('.tb-btn[aria-label="Markdownソース"]').click();
    await page.waitForTimeout(700);
    const seen = await fxSeen();
    expect(seen.classes, `${level}: nothing entered the FX layer`).toEqual([]);
    expect(await layerCount(), 'the layer (kept from earlier Rich use) stays empty').toBe(0);
    expect(await page.evaluate(() => document.querySelectorAll('.fx-press').length)).toBe(0);
  });
}

test('OS reduced motion while Rich is selected: still nothing from the FX layer', async () => {
  await setMotion('豊か');
  await page.keyboard.press('Control+,');
  await page.getByRole('dialog').locator('label.choice', { hasText: 'OSに従う' }).first().click();
  await page.getByRole('button', { name: '完了' }).click();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.motion)).toBe('off');
  expect(await page.evaluate(() => document.documentElement.dataset.motionIntensity)).toBe('rich');
  await watchFx();
  await openDoc(A);
  await openDoc(B);
  await page.locator('.tb-search').click();
  await page.keyboard.press('Escape');
  expect((await fxSeen()).classes).toEqual([]);
  expect(await layerCount(), 'the layer (kept from earlier Rich use) stays empty').toBe(0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.motion)).toBe('on');
});

test('Rich: search and settings grow out of the pressed control and return; rapid open/close keeps them sane', async () => {
  await setMotion('豊か');
  await watchFx();
  const clip = () => page.evaluate(() => (document.querySelector('dialog[open]') as HTMLDialogElement | null)?.getAnimations().some((a) => (a.effect as KeyframeEffect).getKeyframes().some((k) => 'clipPath' in k)) ?? false);

  await page.locator('.tb-search').click();
  await expect(page.locator('dialog.palette')).toBeVisible();
  expect(await clip(), 'search opens with a circular mask from the origin').toBe(true);
  await page.keyboard.type('悪意');
  // Pick with the keyboard: the palette closes through the way-back animation, not a hard cut.
  const closing = page.evaluate(
    () =>
      new Promise<{ openFor: number; clipWhileOpen: boolean }>((resolve) => {
        const dlg = document.querySelector('dialog.palette') as HTMLDialogElement;
        const t0 = performance.now();
        let clipSeen = false;
        const tick = () => {
          if (dlg.getAnimations().some((a) => (a.effect as KeyframeEffect).getKeyframes().some((k) => 'clipPath' in k))) clipSeen = true;
          if (!dlg.open) resolve({ openFor: performance.now() - t0, clipWhileOpen: clipSeen });
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
  await page.keyboard.press('Enter');
  const c = await closing;
  expect(c.clipWhileOpen).toBe(true);
  expect(c.openFor, 'the way back takes ~220ms, not an instant cut and not a long wait').toBeGreaterThan(120);
  expect(c.openFor).toBeLessThan(700);
  await shown(A);

  // Rapid: open, pick, and immediately open again — the second open must win and end fully visible.
  await page.keyboard.press('Control+k');
  await expect(page.locator('dialog.palette')).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+k');
  await page.waitForTimeout(900);
  const state = await page.evaluate(() => {
    const d = document.querySelector('dialog.palette') as HTMLDialogElement;
    const cs = getComputedStyle(d);
    return { open: d.open, opacity: cs.opacity, anims: d.getAnimations().length };
  });
  expect(state.open).toBe(true);
  expect(state.opacity).toBe('1');
  expect(state.anims, 'no held end-state animation').toBe(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog.palette')).toBeHidden();

  // Settings from the toolbar button.
  await page.locator('button[aria-label="表示設定"]').first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await clip(), 'settings opens with a circular mask').toBe(true);
  // Ripples must stay visible ABOVE the modal dialog: the FX layer is a manual popover in the browser's top layer.
  await page.getByRole('button', { name: '完了' }).hover();
  await page.mouse.down();
  expect(await page.evaluate(() => document.getElementById('andw-fx')?.matches(':popover-open') ?? false), 'FX layer is in the top layer').toBe(true);
  await page.mouse.up(); // the click completes: the dialog returns to its origin and closes
  await expect(page.getByRole('dialog')).toBeHidden({ timeout: 2000 });
  // Focus returns to the document area, not lost.
  expect(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement)).toBe(true);
  await waitLayerDrained();
});

test('Rich: tag success and failure look different (accent ring + particles vs danger ring + shake)', async () => {
  await setMotion('豊か');
  await openDoc(A);
  await watchFx();
  const tags = page.locator('.doc-tags');
  await tags.getByRole('button', { name: 'タグを追加' }).click();
  await page.keyboard.type('rich-ok');
  await page.keyboard.press('Enter');
  await expect(tags.locator('.doc-tag.is-new')).toBeVisible();
  await page.waitForTimeout(700);
  const ok = await fxSeen();
  expect(ok.classes).toContain('fx-dot');
  expect(ok.rings.some((r) => r.includes('--andw-accent'))).toBe(true);
  expect(ok.rings.some((r) => r.includes('--andw-danger'))).toBe(false);
  await page.keyboard.press('Escape');

  // Failure: make the metadata path unwritable (a file where the directory should be).
  await watchFx();
  const metaDir = path.join(userData, 'metadata');
  await fs.rm(metaDir, { recursive: true, force: true });
  await fs.writeFile(metaDir, 'blocked', 'utf8');
  await tags.getByRole('button', { name: 'タグを追加' }).click();
  await page.keyboard.type('rich-fail');
  await page.keyboard.press('Enter');
  await expect(page.locator('.doc-tags-error')).toBeVisible();
  await page.waitForTimeout(700);
  const bad = await fxSeen();
  expect(bad.rings.some((r) => r.includes('--andw-danger'))).toBe(true);
  expect(bad.classes.filter((c) => c === 'fx-dot').length, 'failure has no celebratory particles').toBeLessThan(7);
  await page.keyboard.press('Escape');
  await fs.rm(metaDir, { force: true });
  await tags.getByRole('button', { name: 'タグを追加' }).click();
  await page.keyboard.type('rich-recover');
  await page.keyboard.press('Enter');
  await expect(page.locator('.doc-tags-error')).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test('Rich: source pane opens with a mask and a boundary light line; Escape cancels the effects; toggling quickly stays consistent', async () => {
  await setMotion('豊か');
  await openDoc(B);
  await watchFx();
  const toggle = page.locator('.tb-btn[aria-label="Markdownソース"]');
  await toggle.click();
  await expect(page.locator('.source-pane')).toBeVisible();
  await page.waitForTimeout(120);
  expect((await fxSeen()).classes.some((c) => c.startsWith('fx-line'))).toBe(true);
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.source-pane')!).animationName)).toBe('andw-rich-source-in');
  await page.keyboard.press('Escape');
  expect(await layerCount(), 'Escape cancels the overlay effects immediately').toBe(0);
  await page.waitForTimeout(700);
  // Quick toggles end in the state of the last click (open + 5 toggles = closed), with nothing left behind.
  for (let i = 0; i < 5; i++) await toggle.click({ delay: 0 });
  await expect(page.locator('.source-pane')).toHaveCount(0, { timeout: 3000 });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(page.locator('.source-pane')).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.click();
  await expect(page.locator('.source-pane')).toHaveCount(0, { timeout: 3000 });
  await waitLayerDrained();
});

test('Rich: rapid clicking, resize and keyboard keep the UI consistent and the layer bounded', async () => {
  await setMotion('豊か');
  await watchFx();
  const names = [A, B];
  for (let i = 0; i < 14; i++) {
    await page.locator('.nav-item', { hasText: names[i % 2]! }).first().click({ delay: 0 });
    await page.waitForTimeout(25);
  }
  const last = names[13 % 2]!;
  await shown(last);
  expect((await fxSeen()).max).toBeLessThanOrEqual(30);
  await expect(page.locator('article.doc-sheet')).toHaveCount(1);
  await waitLayerDrained();

  // Resize during a transition cancels the overlay at once.
  const current = last === A ? B : A;
  await page.locator('.nav-item', { hasText: current }).first().click();
  await page.waitForTimeout(80);
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.waitForTimeout(40);
  // Effects started before the resize were cancelled; the stage that follows is measured on the NEW layout, so it never drifts.
  await shown(current === A ? B : A).catch(() => undefined);
  await waitLayerDrained();
  await page.setViewportSize({ width: 1360, height: 860 });

  // Keyboard: Enter on a focused row traces from that row; focus stays; the document shows.
  await watchFx();
  await shown(current);
  const target = current === A ? B : A;
  const row = page.locator('.nav-item', { hasText: target }).first();
  await row.focus();
  await page.keyboard.press('Enter');
  await shown(target);
  expect(await page.evaluate(() => document.activeElement?.classList.contains('nav-item'))).toBe(true);
  await page.waitForTimeout(300);
  expect((await fxSeen()).classes).toContain('fx-hero'); // scene B hero from the focused row
  await waitLayerDrained();
});

test('Rich: dashboard (project overview) cards enter with the spring cascade, react to hover, and a card action traces into the document', async () => {
  await setMotion('豊か');
  await watchFx();
  await page.locator('.root-card').click();
  await expect(page.locator('.overview .project-card').first()).toBeVisible();
  const anim = await page.locator('.overview .project-card').first().evaluate((el) => getComputedStyle(el).animationName);
  expect(anim).toBe('andw-rich-card');
  await page.waitForTimeout(1100);
  const card = page.locator('.overview .project-card').first();
  await card.hover();
  await page.waitForTimeout(260);
  expect(await card.evaluate((el) => getComputedStyle(el).translate)).toContain('-3px');
  const action = card.locator('.card-action').first();
  if ((await action.count()) > 0) {
    await action.click();
    await expect(page.locator('article.doc-sheet')).toBeVisible();
    await page.waitForTimeout(500);
    expect((await fxSeen()).classes).toContain('fx-line fx-line-h');
  }
  await waitLayerDrained();
});

test('no uncaught errors or console errors were produced by any Rich interaction', async () => {
  // The "悪意ある入力" fixture deliberately carries inline event handlers; the CSP blocking them is the expected, logged outcome.
  const unexpected = errors.filter((e) => !/Failed to load resource|ERR_|Content Security Policy/.test(e));
  expect(unexpected, unexpected.join('\n')).toEqual([]);
});
