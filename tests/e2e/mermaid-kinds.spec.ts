/**
 * T-05 — Mermaid: flowchart, sequenceDiagram, classDiagram in the real Electron app, four standard themes.
 * A diagram only counts when the sandboxed frame holds a Mermaid SVG of the right kind with the document's own labels (source code
 * shown as a fallback does NOT count). Also: readability (WCAG contrast of every label against what it sits on), fit / zoom,
 * no clipped text, Japanese + very long labels, broken diagrams of each kind fall back to the source, no network.
 * Evidence: test-results/evidence/dec-01/mermaid/ (JPEG per theme and kind, mermaid-run.json). No physical input is used.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Frame, type Page } from '@playwright/test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const FIXTURE = path.join(ROOT, 'tests/fixtures/mermaid-kinds');
const OUT = path.join(ROOT, 'test-results/evidence/dec-01/mermaid');
const THEMES = ['codex-ice-dark', 'codex-ice-light', 'blueprint-dark', 'newsprint-light'] as const;
const KINDS = [
  { id: 'flowchart', index: 0, role: /^flowchart/, label: 'フォルダを開く', long: '本文をMarkdownから描画し' },
  { id: 'sequence', index: 1, role: /^sequence/, label: '利用者', long: '変更は利用者の明示操作だけで行う' },
  { id: 'class', index: 2, role: /^class/, label: '文書', long: '長い名前のクラスの例_ドキュメントレンダリング設定' },
] as const;
test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

let app: ElectronApplication;
let page: Page;
let userData: string;
const requests: string[] = [];
const consoleIssues: string[] = [];
const record: Record<string, unknown> = {};

async function launch(theme: string): Promise<void> {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-mmd-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ appearance: { mode: 'fixed', fixed: theme }, motion: { mode: 'off' } }), 'utf8');
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  page.on('request', (r) => requests.push(r.url()));
  page.on('console', (m) => { if (/refused|violat|content security/i.test(m.text())) consoleIssues.push(m.text().slice(0, 200)); });
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1280, height: 1000 });
  await app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, FIXTURE);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
}
async function quit(): Promise<void> { await app.close(); await fs.rm(userData, { recursive: true, force: true }); }
/** Quick View (no ANDW.md): the folder tree lists files by name. */
const openDoc = async (file: string, title: RegExp) => {
  await page.getByRole('tree').getByText(file, { exact: true }).click();
  await expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveAttribute('aria-label', title);
};
/** The first non-transparent background behind the figure in the app page. */
const surfaceBehind = (index: number) => page.locator('.md-mermaid').nth(index).evaluate((el) => {
  for (let e: Element | null = el; e; e = e.parentElement) {
    const c = getComputedStyle(e).backgroundColor;
    const m = /rgba?\(([^)]+)\)/.exec(c);
    const p = m ? m[1]!.split(/[ ,/]+/).map(Number) : [];
    if (p.length >= 3 && (p[3] ?? 1) > 0.5) return c;
  }
  return 'rgb(255,255,255)';
});
const frameOf = async (index: number): Promise<Frame> => {
  const handle = await page.locator('.md-mermaid').nth(index).locator('iframe').elementHandle();
  return (await handle!.contentFrame())!;
};

test.afterAll(async () => { await fs.mkdir(OUT, { recursive: true }); await fs.writeFile(path.join(OUT, 'mermaid-run.json'), JSON.stringify({ requests: [...new Set(requests)].filter((u) => !u.startsWith('andw-app://')), consoleIssues, ...record }, null, 1), 'utf8'); });

/** Runs inside the sandboxed diagram frame. */
const inspect = (frame: Frame, long: string, frameBg: string) => frame.evaluate(([longText, frameBgCss]) => {
  const svg = document.querySelector('svg');
  if (!svg) return null;
  const parse = (c: string): [number, number, number, number] | null => {
    const m = /rgba?\(([^)]+)\)/.exec(c);
    if (!m) return null;
    const p = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number);
    return [p[0]!, p[1]!, p[2]!, p[3] ?? 1];
  };
  const lum = (c: number[]) => { const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!); };
  const ratio = (a: number[], b: number[]) => { const x = lum(a); const y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const page = parse(getComputedStyle(document.body).backgroundColor);
  // The frame page is transparent: the diagram sits on the document's own surface (measured in the parent and passed in).
  const pageBg = page && page[3] > 0 ? page : parse(frameBgCss!);
  const shapes = [...svg.querySelectorAll('rect, polygon, circle, ellipse, path')].map((s) => {
    const cs = getComputedStyle(s);
    const fill = parse(cs.fill);
    const r = s.getBoundingClientRect();
    return fill && fill[3] > 0.5 && r.width > 4 && r.height > 4 && cs.fill !== 'none' ? { fill, r, area: r.width * r.height } : null;
  }).filter(Boolean) as { fill: number[]; r: DOMRect; area: number }[];
  const labels: { text: string; ratio: number; fg: string; bg: string }[] = [];
  const clipped: string[] = [];
  const overflowsBox: string[] = [];
  const sr = svg.getBoundingClientRect();
  const els = [...svg.querySelectorAll('text, foreignObject span, foreignObject p, foreignObject div')].filter((e) => (e.tagName.toLowerCase() === 'text' || !e.querySelector('span, p, div')) && (e.textContent ?? '').trim().length > 0);
  for (const e of els) {
    const r = e.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const cs = getComputedStyle(e);
    const isSvgText = e.tagName.toLowerCase() === 'text' || e.closest('text') !== null;
    // Mermaid colours the tspan, not the <text> (e.g. `.actor` fills the text with the box colour, `text.actor > tspan` re-colours it).
    const painted = isSvgText ? getComputedStyle(e.querySelector('tspan') ?? e) : cs;
    const fg = parse(isSvgText ? painted.fill : cs.color);
    if (!fg) continue;
    const cx = r.left + r.width / 2; const cy = r.top + r.height / 2;
    const under = shapes.filter((s) => cx >= s.r.left && cx <= s.r.right && cy >= s.r.top && cy <= s.r.bottom).sort((a, b) => a.area - b.area)[0];
    const bg = under ? under.fill : (pageBg ?? [255, 255, 255, 1]);
    labels.push({ text: (e.textContent ?? '').trim().slice(0, 24), ratio: Math.round(ratio(fg, bg) * 100) / 100, fg: isSvgText ? painted.fill : cs.color, bg: `rgb(${bg.slice(0, 3).join(',')})` });
    // A label that belongs to a box (node / actor / note) must fit inside that box.
    const own = e.closest('g');
    const boxed = (e.classList.contains('noteText') || e.classList.contains('actor') || e.closest('.node, .noteText, .actor') !== null) && under;
    if (boxed && (r.left < under!.r.left - 3 || r.right > under!.r.right + 3)) overflowsBox.push((e.textContent ?? '').trim().slice(0, 30));
    void own;
    if (r.left < sr.left - 2 || r.right > sr.right + 2 || r.top < sr.top - 2 || r.bottom > sr.bottom + 2) clipped.push((e.textContent ?? '').trim().slice(0, 30));
  }
  const all = els.map((e) => e.textContent ?? '').join(' '); // the labels only (not the <style> inside the svg)
  return {
    role: svg.getAttribute('aria-roledescription') ?? '',
    texts: labels.length,
    minRatio: labels.length ? Math.min(...labels.map((l) => l.ratio)) : 0,
    worst: labels.sort((a, b) => a.ratio - b.ratio).slice(0, 3),
    clipped,
    overflowsBox,
    hasLong: all.replace(/\s+/g, '').includes(longText.replace(/\s+/g, '')),
    textSample: all.replace(/\s+/g, ' ').trim().slice(0, 600),
    hasPre: document.querySelector('pre') !== null,
    svgW: Math.round(sr.width), svgH: Math.round(sr.height),
    frameScrollW: document.documentElement.scrollWidth, frameInnerW: window.innerWidth,
  };
}, [long, frameBg] as const);

for (const theme of THEMES) {
  test(`${theme}: flowchart / sequenceDiagram / classDiagram render as real diagrams; readable; fit & zoom; broken ones fall back to the source`, async () => {
    await launch(theme);
    await openDoc('diagrams.md', /Mermaid 3種/);
    await expect(page.locator('.md-mermaid[data-status="ready"]')).toHaveCount(3, { timeout: 30_000 });
    await expect(page.locator('.md-mermaid[data-status="error"]')).toHaveCount(3, { timeout: 30_000 });
    await fs.mkdir(OUT, { recursive: true });
    const per: Record<string, unknown> = {};
    for (const k of KINDS) {
      const fig = page.locator('.md-mermaid').nth(k.index);
      await fig.scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      const frame = await frameOf(k.index);
      const bgCss = await surfaceBehind(k.index);
      const r = (await inspect(frame, k.long, bgCss))!;
      per[k.id] = r;
      expect(r.role, `${theme}/${k.id}: a real diagram of this kind`).toMatch(k.role);
      expect(r.hasPre, `${theme}/${k.id}: not a code listing`).toBe(false);
      expect(r.textSample, `${theme}/${k.id}`).toContain(k.label);
      expect(r.hasLong, `${theme}/${k.id}: the very long label is complete: ${r.textSample}`).toBe(true);
      expect(r.texts, `${theme}/${k.id}: has labels`).toBeGreaterThan(3);
      expect(r.clipped, `${theme}/${k.id}: no clipped label`).toEqual([]);
      expect(r.overflowsBox, `${theme}/${k.id}: a label runs past its own box`).toEqual([]);
      expect(r.minRatio, `${theme}/${k.id}: label contrast, worst ${JSON.stringify(r.worst)}`).toBeGreaterThanOrEqual(4.5);
      // fit: nothing sticks out of the frame; zoom in grows, fit returns
      expect(r.frameScrollW, `${theme}/${k.id}: fit mode overflows`).toBeLessThanOrEqual(r.frameInnerW + 1);
      await fig.getByRole('button', { name: '図を拡大' }).click();
      await page.waitForTimeout(250);
      const zoomed = (await inspect(frame, k.long, bgCss))!;
      expect(zoomed.svgW, `${theme}/${k.id}: zoom in`).toBeGreaterThan(r.svgW);
      await fig.getByRole('button', { name: '図を幅に合わせる' }).click();
      await page.waitForTimeout(250);
      const back = (await inspect(frame, k.long, bgCss))!;
      expect(Math.abs(back.svgW - r.svgW), `${theme}/${k.id}: fit restores`).toBeLessThanOrEqual(2);
      await fig.screenshot({ path: path.join(OUT, `${theme}-${k.id}.jpg`), type: 'jpeg', quality: 70 });
    }
    // broken diagrams: an alert and the original source, one per kind
    const errors = page.locator('.md-mermaid[data-status="error"]');
    for (let i = 0; i < 3; i++) {
      const e = errors.nth(i);
      await expect(e.getByRole('alert')).toBeVisible();
      await e.locator('summary', { hasText: '元のコードを表示' }).click();
      await expect(e.locator('pre code')).toContainText(['flowchart TD', 'sequenceDiagram', 'classDiagram'][i]!);
    }
    await errors.first().scrollIntoViewIfNeeded();
    await errors.first().screenshot({ path: path.join(OUT, `${theme}-fallback.jpg`), type: 'jpeg', quality: 70 });
    // the page itself does not overflow
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
    record[theme] = per;
    expect(requests.filter((u) => /^https?:|^ftp:|^ws/.test(u))).toEqual([]);
    await quit();
  });
}

test('other rendering is unaffected: a document without diagrams still renders paragraphs, table and code', async () => {
  await launch('codex-ice-light');
  await openDoc('plain.md', /図のない文書/);
  const doc = page.locator('[data-andw-document]');
  await expect(doc.locator('table')).toBeVisible();
  await expect(doc.locator('.md-code, pre').first()).toContainText('const x: number = 1;');
  await expect(page.locator('.md-mermaid')).toHaveCount(0);
  await quit();
});
