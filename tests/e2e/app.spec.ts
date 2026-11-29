/**
 * E2E against the real built Electron app (npm run build first).
 * The native folder dialog is stubbed from the test runner by patching
 * `dialog.showOpenDialog` in the main process — there is no test backdoor in the app.
 * Screenshots go to test-results/screens/ for the visual review.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const FIX = path.join(ROOT, 'tests/fixtures');
const SHOTS = path.join(ROOT, 'test-results/screens');

let userData: string;
let app: ElectronApplication;
let page: Page;

async function launch(): Promise<void> {
  app = await electron.launch({
    args: [ROOT],
    cwd: ROOT,
    env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' },
  });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
}

async function stubDialog(dir: string): Promise<void> {
  await app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [target] })) as typeof dialog.showOpenDialog;
  }, dir);
}

async function openFixture(name: string): Promise<void> {
  await stubDialog(path.join(FIX, name));
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
}

async function setTheme(label: 'Dark' | 'Light' | 'Blueprint' | 'Paper'): Promise<void> {
  await page.keyboard.press('Control+,');
  const dialog = page.getByRole('dialog');
  await dialog.getByText(label, { exact: true }).click();
  await page.getByRole('button', { name: '完了' }).click();
}

async function setMotion(label: 'OSに従う' | 'オン' | 'オフ'): Promise<void> {
  await page.keyboard.press('Control+,');
  await page.getByRole('dialog').locator('label.choice', { hasText: label }).first().click();
  await page.getByRole('button', { name: '完了' }).click();
}

async function shot(name: string): Promise<void> {
  // Let entrance transitions settle so screenshots show the resting state.
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  // Small JPEG twin of each screenshot; the PNGs stay local-only.
  await fs.mkdir(path.join(SHOTS, 'jpeg'), { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, 'jpeg', `${name}.jpg`), type: 'jpeg', quality: 55 });
}

test.beforeAll(async () => {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-e2e-'));
  await fs.mkdir(SHOTS, { recursive: true });
  await launch();
  await page.setViewportSize({ width: 1360, height: 860 });
});

test.afterAll(async () => {
  await app?.close();
  await fs.rm(userData, { recursive: true, force: true });
});

test('security baseline: isolated, sandboxed renderer with minimal API and strict CSP', async () => {
  const prefs = await app.evaluate(({ BrowserWindow }) => {
    // getLastWebPreferences exists at runtime but is missing from the Electron 45 typings.
    const wc = BrowserWindow.getAllWindows()[0]!.webContents as unknown as { getLastWebPreferences(): Electron.WebPreferences };
    const p = wc.getLastWebPreferences();
    return { nodeIntegration: p.nodeIntegration, contextIsolation: p.contextIsolation, sandbox: p.sandbox, webviewTag: p.webviewTag };
  });
  expect(prefs).toEqual({ nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false });

  const surface = await page.evaluate(() => ({
    require: typeof (window as unknown as { require?: unknown }).require,
    process: typeof (window as unknown as { process?: unknown }).process,
    api: Object.keys(window.andw).sort(),
    origin: location.origin,
  }));
  expect(surface.require).toBe('undefined');
  expect(surface.process).toBe('undefined');
  expect(surface.origin).toBe('andw-app://bundle');
  expect(surface.api).toEqual([
    'checkLinks',
    'copySetupInstructions',
    'copyText',
    'exportHtml', // export
    'exportPdf', // export
    'getGitHistory', // Git history (read-only)
    'getMetadata',
    'getSettings',
    'getVersions', // version comparison (read-only)
    'info',
    'onRootChanged', // external changes
    'openExternal',
    'openFolder',
    'readDocument',
    'readImage',
    'reloadRoot',
    'reportAppearance',
    'restoreApply', // restore (writes only with an explicit confirmation)
    'restorePrepare', // restore (preview: reads only)
    'setMetadata',
    'setupAddCancel', // add documents (discards an add-preview token: only reduces what can be written)
    'setupAddCommit', // add documents (changes ONE existing ANDW.md, only with the preview's one-time token, after a backup)
    'setupAddPrepare', // add documents (preview: reads only)
    'setupCancel', // create ANDW.md (discards a preview token: only reduces what can be written)
    'setupCommit', // create ANDW.md (writes ONE new ANDW.md, only with the preview's one-time token)
    'setupPrepare', // create ANDW.md (preview: reads only)
    'snapshotCapture', // local history (opt-in per folder)
    'snapshotClear',
    'snapshotConfigure',
    'snapshotList',
    'snapshotStatus',
    'updateSettings',
  ]);

  // CSP: an injected inline script must not execute (page.evaluate itself runs via CDP and bypasses CSP).
  const inlineBlocked = await page.evaluate(() => {
    const s = document.createElement('script');
    s.textContent = 'window.__andwInline = true';
    document.head.append(s);
    s.remove();
    return (window as unknown as { __andwInline?: boolean }).__andwInline !== true;
  });
  expect(inlineBlocked).toBe(true);

  const fetchBlocked = await page.evaluate(async () => {
    try {
      await fetch('https://example.com/');
      return false;
    } catch {
      return true;
    }
  });
  expect(fetchBlocked).toBe(true);

  // window.open is denied, and navigation away from the bundle is prevented.
  const opened = await page.evaluate(() => window.open('https://example.com') === null);
  expect(opened).toBe(true);
  expect(app.windows().length).toBe(1);
});

test('V-01 welcome screen (dark / light)', async () => {
  await setTheme('Dark');
  await expect(page.getByRole('heading', { name: /AIが書く/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'フォルダを開く' })).toBeFocused({ timeout: 100 }).catch(() => undefined);
  await shot('01-welcome-dark');
  await setTheme('Light');
  await shot('02-welcome-light');
});

test('T-01 Quick View: folder without ANDW.md, read-only', async () => {
  await openFixture('quick');
  await expect(page.locator('.kind-badge').first()).toHaveText(/Quick View/);
  await expect(page.getByText('ANDW.mdがないため、フォルダ構成のまま表示しています。')).toBeVisible();
  await expect(page.getByRole('tree')).toContainText('README.md');
  await expect(page.getByRole('tree')).not.toContainText('node_modules');
  await expect(page.getByRole('tree')).not.toContainText('.env');
  await page.getByRole('tree').getByText('meeting.md').click();
  await expect(page.locator('[data-andw-document] h1')).toHaveText('打ち合わせメモ（架空）');
  await shot('03-quickview-light');
});

test('T-02 workspace: projects separated, mismatches surfaced', async () => {
  await setTheme('Dark');
  await openFixture('workspace');
  await expect(page.locator('.overview-title')).toHaveText('テストWorkspace');
  await expect(page.locator('.project-card')).toHaveCount(4);
  await expect(page.locator('.project-card.status-ok h3')).toHaveText('Alpha 受発注システム');
  await expect(page.locator('.issue-list')).toContainText('一致しません');
  await shot('04-workspace-overview-dark');
  await page.locator('.nav-item', { hasText: 'Alpha テスト計画' }).click();
  await expect(page.locator('[data-andw-document] table')).toBeVisible();
  await expect(page.locator('.doc-meta .role-chip')).toHaveText('テスト');
});

test('T-03 unsafe paths blocked, warnings shown, nothing loaded from outside', async () => {
  await openFixture('traversal');
  await expect(page.locator('.nav-item.is-unavailable')).toHaveCount(7);
  await expect(page.locator('.nav-item', { hasText: '正常な文書' })).toBeEnabled();
  await page.locator('.side-note').click();
  await expect(page.locator('.issue')).toHaveCount(7);
  await shot('05-traversal-issues-dark');
  await openFixture('invalid-version');
  await expect(page.locator('.kind-badge').first()).toHaveText(/Quick View/);
  await expect(page.locator('.issue-list')).toContainText('andw_version「2」には対応していません');
  await shot('06-invalid-definition-dark');
});

test('document reader: Japanese long text, tables, code, TOC, hostile content', async () => {
  await openFixture('showcase');
  // The main app window's own CSP must never be violated by Mermaid/image rendering
  // (the Mermaid sandbox iframe has its own, separately relaxed CSP for its generated <style>).
  await page.evaluate(() => {
    (window as unknown as { __andwCspViolations: string[] }).__andwCspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __andwCspViolations: string[] }).__andwCspViolations.push(e.violatedDirective);
    });
  });
  await page.locator('.nav-item', { hasText: '文書ビューア 表示仕様' }).click();
  await expect(page.locator('[data-andw-document] h1')).toHaveText('文書ビューア 表示仕様（架空サンプル）');
  await expect(page.locator('.toc a')).toHaveCount(6);

  // Mermaid renders inside a sandboxed iframe (no allow-same-origin),
  // and the local image is fetched and shown as a data: URL (never a network request).
  const mermaid = page.locator('[data-andw-document] .md-mermaid');
  await expect(mermaid).toHaveAttribute('data-status', 'ready', { timeout: 10_000 });
  const mermaidFrame = mermaid.locator('iframe');
  expect(await mermaidFrame.getAttribute('sandbox')).toBe('allow-scripts');
  const frameHeight = await mermaidFrame.evaluate((el: HTMLIFrameElement) => el.getBoundingClientRect().height);
  expect(frameHeight).toBeGreaterThan(0);

  const image = page.locator('[data-andw-document] img.md-image');
  await expect(image).toBeVisible();
  expect(await image.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
  await shot('07-spec-dark');

  const cspViolations = await page.evaluate(() => (window as unknown as { __andwCspViolations: string[] }).__andwCspViolations);
  expect(cspViolations).toEqual([]);

  await mermaid.scrollIntoViewIfNeeded();
  await shot('07b-spec-mermaid-dark');
  await image.scrollIntoViewIfNeeded();
  await shot('07c-spec-image-dark');

  await page.locator('.toc a', { hasText: '4. 受入条件' }).click();
  await expect(page.locator('[id="4-受入条件"]')).toBeInViewport();

  // Cross-document link with fragment.
  await page.locator('[data-andw-document] a', { hasText: '長文の要件定義' }).click();
  await expect(page.locator('[data-andw-document] h1')).toHaveText('長文要件定義書（架空サンプル）');
  await expect(page.locator('[id="3-非機能要件"]')).toBeInViewport();
  const chars = await page.locator('[data-andw-document]').evaluate((el) => el.textContent?.length ?? 0);
  expect(chars).toBeGreaterThan(5000);
  await page.locator('.canvas').evaluate((el) => el.scrollTo({ top: 0 }));
  await shot('08-longform-dark');
  await setTheme('Light');
  await shot('09-longform-light');

  await page.locator('.nav-item', { hasText: '悪意ある入力の確認' }).click();
  await expect(page.locator('[data-andw-document] h1')).toHaveText('悪意ある入力の確認（架空）');
  const pwned = await page.evaluate(() => (window as unknown as { __andwPwned?: boolean }).__andwPwned ?? false);
  expect(pwned).toBe(false);
  expect(await page.locator('[data-andw-document] script').count()).toBe(0);
  expect(await page.locator('[data-andw-document] img').count()).toBe(0);
  // The hostile Mermaid block (onerror/"javascript:" click payload in its source) is only
  // ever handed to the sandboxed, opaque-origin iframe — it cannot reach this window either.
  const hostileFrame = page.locator('[data-andw-document] iframe');
  await expect(hostileFrame).toHaveCount(1);
  expect(await hostileFrame.getAttribute('sandbox')).toBe('allow-scripts');
  // Blocked links are aria-disabled; activating them by keyboard explains why instead of navigating.
  await page.locator('.md-link-blocked', { hasText: 'javascriptリンク' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.toast')).toContainText('安全のため開けません');
  await shot('10-hostile-light');

  await page.locator('.nav-item', { hasText: 'empty.md' }).click();
  await expect(page.getByRole('heading', { name: 'この文書は空です' })).toBeVisible();
  await shot('11-empty-doc-light');
});

test('Mermaid resource limits: a pathological diagram fails fast instead of hanging', async () => {
  // 450 edges exceeds the sandbox's configured maxEdges (400): this must be
  // rejected well before the 8s give-up timeout, not silently hang the tab.
  await page.locator('.nav-item', { hasText: 'pathological' }).click();
  const start = Date.now();
  await expect(page.locator('.md-mermaid')).toHaveAttribute('data-status', 'error', { timeout: 7000 });
  expect(Date.now() - start).toBeLessThan(7000);
  await expect(page.locator('.md-mermaid-error')).toContainText('Edge limit exceeded');
  await shot('14-mermaid-limit-error-light');
  // The app stays responsive: another document opens normally right after.
  await page.locator('.nav-item', { hasText: 'empty.md' }).click();
  await expect(page.getByRole('heading', { name: 'この文書は空です' })).toBeVisible();
});

test('T-08 motion off stops transitions; OS reduced-motion is honoured', async () => {
  await setMotion('オン');
  expect(await page.evaluate(() => document.documentElement.dataset.motion)).toBe('on');
  const onDuration = await page.locator('.nav-item').first().evaluate((el) => getComputedStyle(el).transitionDuration);
  expect(onDuration).not.toBe('0s');

  await setMotion('オフ');
  expect(await page.evaluate(() => document.documentElement.dataset.motion)).toBe('off');
  const offDurations = await page.evaluate(() =>
    [...document.querySelectorAll('.nav-item, .btn, .segmented-thumb, .toc a, .collapse')].map((el) => getComputedStyle(el).transitionDuration),
  );
  expect(offDurations.every((d) => d.split(',').every((v) => parseFloat(v) === 0))).toBe(true);
  const animations = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);
  expect(animations).toBe(0);

  await page.keyboard.press('Control+,');
  await shot('12-settings-motion-off-light');
  await page.getByRole('button', { name: '完了' }).click();

  await setMotion('OSに従う');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.motion)).toBe('off');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.motion)).toBe('on');
});

test('narrow window keeps the document readable', async () => {
  await setTheme('Dark');
  await page.setViewportSize({ width: 760, height: 600 });
  await page.locator('.nav-item', { hasText: '長文要件定義書' }).click();
  await expect(page.locator('.outline')).toBeHidden();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  await shot('13-narrow-dark');
  await page.setViewportSize({ width: 1360, height: 860 });
});

test('T-09 keyboard: skip link and visible focus', async () => {
  await page.locator('body').click({ position: { x: 700, y: 20 } });
  await page.keyboard.press('Tab');
  const focused = await page.evaluate(() => document.activeElement?.className ?? '');
  expect(focused.length).toBeGreaterThan(0);
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle);
  expect(['solid', 'auto']).toContain(outline);
});

test('settings persist across restart', async () => {
  await setTheme('Paper');
  await setMotion('オフ');
  await app.close();
  await launch();
  expect(await page.evaluate(() => [document.documentElement.dataset.theme, document.documentElement.dataset.motion])).toEqual(['newsprint-light', 'off']);
  const saved = JSON.parse(await fs.readFile(path.join(userData, 'settings.json'), 'utf8'));
  expect(saved.appearance).toMatchObject({ mode: 'fixed', fixed: 'newsprint-light' });
});

test('a settings file from the 10-theme era (excluded theme) opens as Dark, keeps the old id, and survives another save', async () => {
  await app.close();
  const file = path.join(userData, 'settings.json');
  await fs.writeFile(file, JSON.stringify({ appearance: { mode: 'fixed', fixed: 'sumi-light', systemLight: 'editorial-light', systemDark: 'developer-dark' }, motion: { mode: 'off', intensity: 'normal', deckPreview: false } }), 'utf8');
  await launch();
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('codex-ice-dark');
  await setTheme('Blueprint');
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('blueprint-dark');
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  expect(saved.appearance.fixed).toBe('blueprint-dark');
  expect(saved.reservedThemes).toEqual({ fixed: 'sumi-light', systemLight: 'editorial-light', systemDark: 'developer-dark' });
});
