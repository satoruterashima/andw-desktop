/**
 * ANDW-DEV-029: two layout defects seen in the installed 0.1.2 RC1, in all four themes. Real Electron, real window
 * size (BrowserWindow.setSize, not setViewportSize), no physical input.
 *   UI-1: at the minimum window width the sidebar's sort / organize labels wrapped and were cut in half.
 *   UI-2: the Mermaid zoom buttons lay on top of the diagram (a sequence diagram's right-hand participant).
 * Evidence: test-results/evidence/dev-029/*.png, measurements.json (measured, written by this run).
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.join(ROOT, 'test-results/evidence/dev-029');
const THEMES = ['codex-ice-dark', 'codex-ice-light', 'blueprint-dark', 'newsprint-light'] as const;
const SIZES = [[720, 520], [1024, 700], [1360, 860]] as const;
const SEQUENCE = `# シーケンス図の確認（架空）

\`\`\`mermaid
sequenceDiagram
  participant U as 利用者
  participant A as ANDWの画面
  participant M as メインプロセス
  participant F as ローカルフォルダ
  U->>A: フォルダを開く
  A->>M: 読み込みを依頼
  M->>F: ANDW.mdを読む
  F-->>M: 定義
  M-->>A: 文書一覧
\`\`\`
`;
test.setTimeout(180_000);

const measurements: Record<string, unknown>[] = [];
let project: string;

test.beforeAll(async () => {
  project = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-dev029-project-'));
  await fs.cp(path.join(ROOT, 'tests/fixtures/showcase'), project, { recursive: true });
  await fs.writeFile(path.join(project, 'docs/sequence.md'), SEQUENCE, 'utf8');
  const manifest = await fs.readFile(path.join(project, 'ANDW.md'), 'utf8');
  const withSequence = manifest.replace(/^documents:(\r?\n)/m, (m, nl: string) => `documents:${nl}  - id: seq${nl}    role: workflow${nl}    path: docs/sequence.md${nl}`);
  expect(withSequence).not.toBe(manifest);
  await fs.writeFile(path.join(project, 'ANDW.md'), withSequence, 'utf8');
});

test.afterAll(async () => {
  await fs.mkdir(OUT, { recursive: true });
  await fs.writeFile(path.join(OUT, 'measurements.json'), JSON.stringify(measurements, null, 1), 'utf8');
  await fs.rm(project, { recursive: true, force: true });
});

async function launch(theme: string): Promise<{ app: ElectronApplication; page: Page; userData: string }> {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-dev029-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ motion: { mode: 'off' }, appearance: { mode: 'fixed', fixed: theme } }), 'utf8');
  const app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  const page = await app.firstWindow();
  await page.waitForSelector('.app');
  await app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, project);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
  return { app, page, userData };
}

/** Every label of the sidebar's tool row and tabs: on one line, nothing cut, inside the sidebar. */
const sidebarLabels = (page: Page) => page.evaluate(() => {
  const sidebar = document.querySelector('.sidebar')!.getBoundingClientRect();
  return [...document.querySelectorAll<HTMLElement>('.sidebar .nav-sort button, .sidebar .nav-organize, .sidebar .segmented-item')].map((button) => {
    const box = button.getBoundingClientRect();
    const range = document.createRange();
    const text = [...button.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
    const lines = text.flatMap((n) => { range.selectNodeContents(n); return [...range.getClientRects()]; });
    return {
      label: button.textContent!.trim(),
      lines: new Set(lines.map((r) => Math.round(r.top))).size,
      cut: button.scrollHeight > button.clientHeight + 1 || button.scrollWidth > button.clientWidth + 1
        || lines.some((r) => r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5 || r.left < box.left - 0.5 || r.right > box.right + 0.5),
      outside: box.right > sidebar.right + 0.5 || box.left < sidebar.left - 0.5,
    };
  });
});

/**
 * The toolbar, the frame and the scroll box, read in ONE script call once the layout has stopped moving.
 * Scrolling a diagram into view makes the app fold its top toolbar into the Dock, which moves the document up (42px);
 * three separate boundingBox() calls could straddle that move and compare positions from different layouts
 * (ANDW-DEV-033-R5).
 */
async function mermaidBoxes(page: Page) {
  return page.evaluate(async () => {
    const read = () => {
      const box = (selector: string) => {
        const r = document.querySelector(selector)!.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      };
      return { tools: box('.md-mermaid-tools'), frame: box('.md-mermaid-frame'), scroll: box('.md-mermaid-scroll') };
    };
    const frames = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    let last = JSON.stringify(read());
    let since = performance.now();
    const deadline = since + 5000;
    while (performance.now() < deadline) {
      await frames();
      const now = JSON.stringify(read());
      if (now !== last) { last = now; since = performance.now(); }
      else if (performance.now() - since >= 300) return read();
    }
    throw new Error('the Mermaid layout did not settle within 5 s');
  });
}

for (const theme of THEMES) {
  test(`${theme}: sidebar labels and Mermaid tools`, async () => {
    const { app, page, userData } = await launch(theme);
    try {
      await page.locator('.nav-item', { hasText: 'シーケンス図' }).first().click();
      await expect(page.locator('.md-mermaid[data-status="ready"]')).toHaveCount(1, { timeout: 30_000 });
      for (const [w, h] of SIZES) {
        await app.evaluate(({ BrowserWindow }, [width, height]) => { BrowserWindow.getAllWindows()[0]!.setSize(width!, height!); }, [w, h]);
        await page.waitForTimeout(500);
        const sidebarShown = await page.locator('.sidebar:not(.is-folded)').count() > 0;
        const labels = sidebarShown ? await sidebarLabels(page) : [];
        await page.locator('.md-mermaid').scrollIntoViewIfNeeded();
        const b = await mermaidBoxes(page);
        measurements.push({ theme, window: [w, h], sidebarShown, labels, mermaid: b });
        await fs.mkdir(OUT, { recursive: true });
        await page.screenshot({ path: path.join(OUT, `${theme}-${w}.png`) });

        expect.soft(labels.filter((l) => l.lines > 1 || l.cut || l.outside), `UI-1 ${w}px`).toEqual([]);
        if (sidebarShown) expect(labels.map((l) => l.label)).toEqual(expect.arrayContaining(['タイトル順', '登録順', '整理']));
        expect.soft(b.tools.y + b.tools.height, `UI-2 ${w}px: tools above the diagram`).toBeLessThanOrEqual(b.frame.y);
        expect.soft(b.tools.y, `UI-2 ${w}px: tools inside the frame`).toBeGreaterThanOrEqual(b.scroll.y);
      }
      // The zoom buttons still work, by keyboard, with a visible focus ring.
      const zoomIn = page.getByRole('button', { name: '図を拡大' });
      await zoomIn.focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      await expect(zoomIn).toBeFocused();
      expect(await zoomIn.evaluate((e) => getComputedStyle(e).outlineStyle)).not.toBe('none');
      await expect(page.locator('.md-mermaid-tools')).toHaveCSS('opacity', '1');
    } finally {
      await app.close();
      await fs.rm(userData, { recursive: true, force: true });
    }
  });
}
