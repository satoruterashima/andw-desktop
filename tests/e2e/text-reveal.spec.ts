/**
 * Real Electron: the title / key headings / first blocks resolve in place (Rich only) and ANY
 * user operation completes the whole text at once. The DOM is never rewritten, nothing moves, nothing is left behind.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { measureElementReveal, measureGlyphTiming } from './helpers/glyph-timing';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SRC_SHOWCASE = path.join(ROOT, 'tests/fixtures/showcase');
let SHOWCASE = SRC_SHOWCASE; // replaced by a temp copy that adds a very long Japanese title (see beforeAll)
const LONG = '超長文題名';
const A = '悪意ある入力';
const B = '長文要件定義書';
const SPEC = '文書ビューア 表示仕様';
test.describe.configure({ mode: 'serial' });

let userData: string;
let app: ElectronApplication;
let page: Page;
type Level = '控えめ' | '標準' | '豊か' | 'オフ';
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const shown = (t: string) => expect(page.locator('article.doc-sheet:not(.is-leaving)')).toHaveAttribute('aria-label', new RegExp(esc(t)));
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
  await page.mouse.move(700, 520);
  await page.waitForTimeout(500);
}
const setDeck = (on: boolean) => page.evaluate((v) => { document.documentElement.dataset.fxDeckPreview = v ? 'on' : 'off'; }, on);
const calm = () => page.waitForFunction(() => (document.getElementById('andw-fx')?.childElementCount ?? 0) === 0 && !document.getElementById('andw-fx-back') && !/fx-scene|fx-palette|fx-deck/.test(document.documentElement.className), null, { timeout: 5000 });
const nav = (t: string) => page.locator('.nav-item', { hasText: t }).first();

/** Running reveal animations (the WAAPI mask sweeps) and any mask / blur left on the document's elements. */
const probe = () => page.evaluate(() => {
  const els = [...document.querySelectorAll('article.doc-sheet:not(.is-leaving) [data-andw-document] *')] as HTMLElement[];
  const running = els.filter((e) => e.getAnimations().some((a) => !(a instanceof CSSAnimation)));
  const masked = els.filter((e) => { const c = getComputedStyle(e); return (c.maskImage && c.maskImage !== 'none') || c.filter !== 'none'; });
  return { running: running.length, masked: masked.length, runningTags: running.map((e) => e.tagName) };
});

test.beforeAll(async () => {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-e2e-reveal-'));
  // The shared showcase fixture is not touched: a temp copy gets one more document whose H1 wraps to ~3 lines.
  SHOWCASE = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-showcase-'));
  await fs.cp(SRC_SHOWCASE, SHOWCASE, { recursive: true });
  const manifest = (await fs.readFile(path.join(SHOWCASE, 'ANDW.md'), 'utf8')).replace(/\r\n/g, '\n');
  const extra = ['hvshort', 'hvlong', 'hvmulti'].map((id) => `\n  - id: ${id}\n    role: other\n    path: docs/${id}.md`).join('');
  await fs.writeFile(path.join(SHOWCASE, 'ANDW.md'), manifest.replace('\n---\n#', '\n  - id: longtitle\n    role: other\n    path: docs/long-title.md' + extra + '\n---\n#'), 'utf8');
  // Heading variants (first key heading: short / long single line / wrapping over several lines)
  const hv = (title: string, head: string) => `# ${title}\n\n導入の段落です。\n\n## ${head}\n\n本文の段落その1。\n\n本文の段落その2。\n`;
  await fs.writeFile(path.join(SHOWCASE, 'docs/hvshort.md'), hv('見出し検証アルファ', '1. 背景'), 'utf8');
  await fs.writeFile(path.join(SHOWCASE, 'docs/hvlong.md'), hv('見出し検証ブラボー', '2. 要件と範囲を整理する長めの見出し'), 'utf8');
  await fs.writeFile(path.join(SHOWCASE, 'docs/hvmulti.md'), hv('見出し検証チャーリー', '3. 複数行に折り返される非常に長い見出しであり幅の狭い画面では確実に二行以上になるようにさらに文章を続けて長くしておくための検証用の見出し文章です'), 'utf8');
  await fs.writeFile(path.join(SHOWCASE, 'docs/long-title.md'), `# ${LONG}：文書ビューアにおける日本語の長い見出しが三行程度に折り返された場合でも表示位置が一切動かず、文字の出現演出が最後まで破綻せずに終えることを確かめるための検証用の非常に長い文書名（架空）\n\n導入の段落です。この文書は長いタイトルの折り返しを確認するための架空のデータです。\n\n## 1. 概要\n\n本文の段落その1。\n\n本文の段落その2。\n`, 'utf8');
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1360, height: 860 });
  await app.evaluate(({ dialog }, target) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [target] })) as typeof dialog.showOpenDialog; }, SHOWCASE);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
  await setMotion('豊か');
  await nav(A).click();
  await shown(A);
  await calm();
});
test.afterAll(async () => {
  await app?.close();
  await fs.rm(userData, { recursive: true, force: true });
  await fs.rm(SHOWCASE, { recursive: true, force: true });
});

for (const deck of [false, true]) {
  test(`normal completion (${deck ? 'Deck ON' : 'current Rich'}): the heading resolves in place, then everything is still and complete`, async () => {
    await setDeck(deck);
    await nav(A).click();
    await shown(A);
    await calm();
    // the title's own markup and rect, sampled the whole way
    await page.evaluate(() => {
      const w = window as unknown as { __r: { l: number; t: number; label: string }[]; __run: boolean };
      w.__r = []; w.__run = true;
      const tick = () => {
        const art = document.querySelector('article.doc-sheet:not(.is-leaving)');
        const h = art?.querySelector('[data-andw-document] h1, [data-andw-document] h2');
        if (art && h) { const r = h.getBoundingClientRect(); w.__r.push({ l: r.left, t: r.top, label: art.getAttribute('aria-label') ?? '' }); }
        if (w.__run) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await nav(B).click();
    await shown(B);
    const mid = await page.waitForFunction(() => document.querySelector('article.doc-sheet:not(.is-leaving) [data-andw-document] h1')?.getAnimations().some((a) => !(a instanceof CSSAnimation)) === true, null, { timeout: 2000 }).then(() => true, () => false);
    expect(mid, 'the title is revealing (a mask sweep is running on the real h1)').toBe(true);
    const during = await page.evaluate(() => {
      const h = document.querySelector('article.doc-sheet:not(.is-leaving) [data-andw-document] h1')!;
      return { html: h.innerHTML, text: h.textContent, spans: h.querySelectorAll('span').length, mask: getComputedStyle(h).maskImage };
    });
    expect(during.mask, 'a mask over the element, not a rewritten DOM').not.toBe('none');
    await page.waitForTimeout(2300);
    const end = await page.evaluate(() => {
      const w = window as unknown as { __r: { l: number; t: number; label: string }[]; __run: boolean };
      w.__run = false;
      const h = document.querySelector('article.doc-sheet:not(.is-leaving) [data-andw-document] h1')!;
      const last = w.__r[w.__r.length - 1]!.label;
      const s = w.__r.filter((p) => p.label === last);
      const drift = Math.max(...s.map((p) => Math.max(Math.abs(p.l - s[0]!.l), Math.abs(p.t - s[0]!.t))));
      return { html: h.innerHTML, drift, samples: s.length };
    });
    expect(end.html, 'identical markup before and after: no per-character spans, no rewrite').toBe(during.html);
    expect(during.spans).toBe(0);
    expect(end.samples).toBeGreaterThan(30);
    expect(end.drift, 'the title never moves (<= 1 CSS px)').toBeLessThanOrEqual(1);
    const rest = await probe();
    expect(rest, 'complete and still: no animation, no mask, no blur left').toMatchObject({ running: 0, masked: 0 });
    await setDeck(false);
  });
}

test('only the title, key headings and first plain blocks are animated: tables / code / the long rest are complete from the start', async () => {
  await nav(A).click();
  await shown(A);
  await calm();
  await nav(SPEC).click();
  await shown(SPEC);
  await page.waitForTimeout(250);
  const p = await probe();
  expect(p.running).toBeGreaterThan(0);
  expect(p.running, 'a handful of elements, never the whole document').toBeLessThanOrEqual(8);
  expect(p.runningTags.every((t) => /^(H[1-4]|P|BLOCKQUOTE|UL|OL)$/.test(t))).toBe(true);
  const total = await page.locator('article.doc-sheet:not(.is-leaving) [data-andw-document] > *').count();
  expect(total).toBeGreaterThan(p.running);
  await page.waitForTimeout(2200);
});

const interactions: { name: string; at: number; act: () => Promise<void> }[] = [
  { name: 'mouse wheel right after the start', at: 120, act: async () => { await page.mouse.move(700, 450); await page.mouse.wheel(0, 240); } },
  { name: 'mouse wheel mid-way', at: 700, act: async () => { await page.mouse.move(700, 450); await page.mouse.wheel(0, 240); } },
  { name: 'mouse wheel just before the end', at: 1300, act: async () => { await page.mouse.move(700, 450); await page.mouse.wheel(0, 240); } },
  { name: 'PageDown', at: 500, act: () => page.keyboard.press('PageDown') },
  { name: 'ArrowDown', at: 500, act: () => page.keyboard.press('ArrowDown') },
  { name: 'Space', at: 500, act: () => page.keyboard.press('Space') },
  { name: 'End', at: 500, act: () => page.keyboard.press('End') },
  { name: 'Escape', at: 500, act: () => page.keyboard.press('Escape') },
  { name: 'a press on the scrollbar / canvas', at: 500, act: async () => { const b = (await page.locator('main.canvas').boundingBox())!; await page.mouse.click(b.x + b.width - 4, b.y + b.height / 2); } },
  { name: 'a table-of-contents jump', at: 500, act: async () => { await page.locator('.outline .toc-item a').nth(2).click(); } },
  { name: 'opening search (Ctrl+K)', at: 500, act: () => page.keyboard.press('Control+k') },
  { name: 'a text selection', at: 500, act: async () => { const h = (await page.locator('article.doc-sheet:not(.is-leaving) [data-andw-document] p').first().boundingBox())!; await page.mouse.move(h.x + 4, h.y + 6); await page.mouse.down(); await page.mouse.move(h.x + 120, h.y + 6); await page.mouse.up(); } },
];
for (const it of interactions) {
  test(`operation completes the text at once: ${it.name}`, async () => {
    await nav(A).click();
    await shown(A);
    await calm();
    await page.keyboard.press('Escape').catch(() => undefined);
    await nav(B).click();
    await shown(B);
    await page.waitForTimeout(it.at);
    const before = await probe();
    expect(before.running, 'still revealing when the operation happens').toBeGreaterThan(0);
    const t0 = Date.now();
    await it.act();
    await page.waitForFunction(() => {
      const els = [...document.querySelectorAll('article.doc-sheet:not(.is-leaving) [data-andw-document] *')] as HTMLElement[];
      return els.every((e) => e.getAnimations().every((a) => a instanceof CSSAnimation));
    }, null, { timeout: 600 });
    expect(Date.now() - t0, 'ended at once, without waiting for the remaining reveal').toBeLessThan(600);
    const after = await probe();
    expect(after, 'complete: no sweep, no mask, no blur left').toMatchObject({ running: 0, masked: 0 });
    // the full text is there (nothing was rewound or removed) and selectable / copyable
    const text = await page.locator('article.doc-sheet:not(.is-leaving) [data-andw-document] h1').first().innerText();
    expect(text.length).toBeGreaterThan(3);
    if (await page.locator('dialog.palette').isVisible()) await page.keyboard.press('Escape');
    await calm();
  });
}

test('the operation is never blocked: the wheel really scrolls the document', async () => {
  await nav(A).click();
  await shown(A);
  await calm();
  await nav(B).click();
  await shown(B);
  await page.waitForTimeout(400);
  const top0 = await page.locator('main.canvas').evaluate((n) => n.scrollTop);
  await page.mouse.move(700, 450); // the wheel scrolls what is under the pointer
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(300);
  expect(await page.locator('main.canvas').evaluate((n) => n.scrollTop)).toBeGreaterThan(top0 + 50);
});

test('rapid switching never applies an old reveal to a new document and leaves nothing behind', async () => {
  for (let i = 0; i < 8; i++) {
    await nav(i % 2 ? B : A).click({ delay: 0 });
    await page.waitForTimeout(90);
  }
  await shown(A.length ? (7 % 2 ? B : A) : A);
  await calm();
  await page.waitForTimeout(2300);
  expect(await probe()).toMatchObject({ running: 0, masked: 0 });
  expect(await page.evaluate(() => document.querySelectorAll('[style*="mask"]').length)).toBe(0);
});

test('Standard / Subtle / Off: no text reveal at all', async () => {
  for (const level of ['標準', '控えめ', 'オフ'] as const) {
    await setMotion(level);
    await nav(A).click();
    await shown(A);
    await page.waitForTimeout(300);
    await nav(B).click();
    await shown(B);
    await page.waitForTimeout(150);
    const p = await probe();
    expect(p.running, `${level}: no WAAPI mask sweep`).toBe(0);
    expect(p.masked, `${level}: no mask`).toBe(0);
    await page.waitForTimeout(600);
  }
  await setMotion('豊か');
});

test('narrow window and a long title: the reveal runs and completes cleanly', async () => {
  await page.setViewportSize({ width: 900, height: 700 });
  await nav(A).click();
  await shown(A);
  await calm();
  await nav(B).click();
  await shown(B);
  await page.waitForTimeout(300);
  expect((await probe()).running).toBeGreaterThan(0);
  await page.waitForTimeout(2300);
  expect(await probe()).toMatchObject({ running: 0, masked: 0 });
  await page.setViewportSize({ width: 1360, height: 860 });
});

/** Per-frame timeline from the press: when the title's first characters are visible, the heading / blocks order, the end. */
async function timeline(act: () => Promise<void>) {
  await page.evaluate(() => {
    const w = window as unknown as { __tl: { t: number; h1: [number, number, number] | null; h2: [number, number, number] | null; p: [number, number, number] | null }[]; __go: boolean };
    w.__tl = []; w.__go = true;
    document.addEventListener('pointerdown', (e) => {
      const t0 = e.timeStamp;
      const tick = (now: number) => {
        const art = document.querySelector('article.doc-sheet:not(.is-leaving)');
        const q = (sel: string): [number, number, number] | null => {
          const a = art?.querySelector(sel)?.getAnimations().find((x) => !(x instanceof CSSAnimation));
          return a ? [Number(a.currentTime), Number(a.effect!.getTiming().delay), Number(a.effect!.getTiming().duration)] : null;
        };
        w.__tl.push({ t: now - t0, h1: q('[data-andw-document] h1'), h2: q('[data-andw-document] h2'), p: q('[data-andw-document] > p') });
        if (w.__go && now - t0 < 3600) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, { capture: true, once: true });
  });
  await act();
  await page.waitForTimeout(3700);
  return page.evaluate(() => {
    const w = window as unknown as { __tl: { t: number; h1: [number, number, number] | null; h2: [number, number, number] | null; p: [number, number, number] | null }[]; __go: boolean };
    w.__go = false;
    const tl = w.__tl;
    const firstChar = tl.find((f) => f.h1 && f.h1[0] >= f.h1[1])?.t ?? -1; // jump-start: the first characters are visible at once
    const lastRunning = [...tl].reverse().find((f) => f.h1 || f.h2 || f.p)?.t ?? -1;
    const first = tl.find((f) => f.h1);
    // ordering violations: a heading (or block) that has started sweeping while the title is still below 50%
    const bad = tl.filter((f) => ((f.h2 && f.h2[0] > f.h2[1]) || (f.p && f.p[0] > f.p[1])) && f.h1 && f.h1[0] < f.h1[1] + 0.5 * f.h1[2]).length;
    return { firstChar, end: lastRunning, started: first?.t ?? -1, timing: first ? { title: first.h1, head: first.h2, block: first.p } : null, bad };
  });
}

for (const deck of [true, false]) {
  test(`order and timing (${deck ? 'Deck ON' : 'current Rich'}): title first, headings after it, first characters visible early, all done in ~2s`, async () => {
    await setDeck(deck);
    await nav(A).click();
    await shown(A);
    await calm();
    const r = await timeline(async () => { await nav(B).click(); await shown(B); });
    expect(r.started, 'the reveal started').toBeGreaterThan(0);
    expect(r.firstChar, 'the title is readable (first characters) soon after the press').toBeGreaterThan(0);
    expect(r.firstChar, 'not a long blank: first characters well before 400ms').toBeLessThan(400);
    expect(r.end, 'finished (all animations gone) within ~2s of the press').toBeLessThan(2300);
    expect(r.bad, 'no heading / block is ahead of the title').toBe(0);
    const t = r.timing!;
    expect(t.head![1], 'headings are scheduled after most of the title').toBeGreaterThanOrEqual(t.title![1] + 0.55 * t.title![2]);
    expect(t.block![1], 'blocks come after the first heading starts').toBeGreaterThan(t.head![1]);
    await setDeck(false);
  });
}

test('held reading keys complete the text even while auto-repeating — including where nothing can scroll', async () => {
  const held: { name: string; keys: string[] }[] = [
    { name: 'ArrowDown held', keys: ['ArrowDown', 'ArrowDown', 'ArrowDown'] },
    { name: 'PageDown held', keys: ['PageDown', 'PageDown'] },
    { name: 'Space held', keys: ['Space', 'Space'] },
    { name: 'ArrowUp at the top (no scroll event possible)', keys: ['ArrowUp'] },
    { name: 'Home at the top (no scroll event possible)', keys: ['Home'] },
    { name: 'PageUp at the top (no scroll event possible)', keys: ['PageUp'] },
  ];
  for (const h of held) {
    await nav(A).click();
    await shown(A);
    await calm();
    await nav(B).click();
    await shown(B);
    await page.waitForTimeout(450);
    expect((await probe()).running, `${h.name}: running`).toBeGreaterThan(0);
    await page.evaluate(() => { document.querySelector('main.canvas')!.scrollTop = 0; });
    // keyboard.down() twice on the same key makes the second one an auto-repeat (repeat=true), like a held key
    for (const k of h.keys) await page.keyboard.down(k);
    await page.keyboard.up(h.keys[h.keys.length - 1]!);
    await page.waitForFunction(() => [...document.querySelectorAll('article.doc-sheet:not(.is-leaving) [data-andw-document] *')].every((e) => (e as HTMLElement).getAnimations().every((a) => a instanceof CSSAnimation)), null, { timeout: 500 });
    expect(await probe(), `${h.name}: complete, nothing left`).toMatchObject({ running: 0, masked: 0 });
    await calm();
  }
});

test('a bare Shift / Control / Alt / Meta press does not interrupt the reveal', async () => {
  await nav(A).click();
  await shown(A);
  await calm();
  await nav(B).click();
  await shown(B);
  await page.waitForTimeout(400);
  for (const k of ['Shift', 'Control', 'Alt', 'Meta']) {
    await page.keyboard.down(k);
    await page.keyboard.down(k); // auto-repeat of the modifier
    await page.keyboard.up(k);
  }
  expect((await probe()).running, 'still revealing').toBeGreaterThan(0);
  await page.waitForTimeout(2300);
  expect(await probe()).toMatchObject({ running: 0, masked: 0 });
});

for (const vp of [{ width: 1360, height: 860 }, { width: 900, height: 700 }]) {
  test(`a very long Japanese title (${vp.width}x${vp.height}): wraps to several lines, never moves, reveals line by line and completes cleanly`, async () => {
    await page.setViewportSize(vp);
    await nav(A).click();
    await shown(A);
    await calm();
    await page.evaluate(() => {
      const w = window as unknown as { __r: { l: number; t: number; label: string }[]; __go: boolean };
      w.__r = []; w.__go = true;
      const tick = () => {
        const art = document.querySelector('article.doc-sheet:not(.is-leaving)');
        const h = art?.querySelector('[data-andw-document] h1');
        if (art && h) { const r = h.getBoundingClientRect(); w.__r.push({ l: r.left, t: r.top, label: art.getAttribute('aria-label') ?? '' }); }
        if (w.__go) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await nav(LONG).click();
    await shown(LONG);
    await page.waitForTimeout(350);
    const h = await page.evaluate(() => {
      const el = document.querySelector('article.doc-sheet:not(.is-leaving) [data-andw-document] h1') as HTMLElement;
      const lh = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.3;
      return { lines: Math.round(el.getBoundingClientRect().height / lh), running: el.getAnimations().some((a) => !(a instanceof CSSAnimation)), html: el.innerHTML, spans: el.querySelectorAll('span').length };
    });
    expect(h.lines, 'the title wraps to about three lines or more').toBeGreaterThanOrEqual(3);
    expect(h.running, 'and is being revealed').toBe(true);
    await page.waitForTimeout(2300);
    const e = await page.evaluate(() => {
      const w = window as unknown as { __r: { l: number; t: number; label: string }[]; __go: boolean };
      w.__go = false;
      const el = document.querySelector('article.doc-sheet:not(.is-leaving) [data-andw-document] h1') as HTMLElement;
      const last = w.__r[w.__r.length - 1]!.label;
      const s = w.__r.filter((p) => p.label === last);
      const sel = (() => { const r = document.createRange(); r.selectNodeContents(el); const g = window.getSelection()!; g.removeAllRanges(); g.addRange(r); return g.toString().replace(/\s+/g, ''); })();
      return { html: el.innerHTML, drift: Math.max(...s.map((p) => Math.max(Math.abs(p.l - s[0]!.l), Math.abs(p.t - s[0]!.t)))), samples: s.length, sel, text: (el.textContent ?? '').replace(/\s+/g, '') };
    });
    expect(e.html, 'markup unchanged').toBe(h.html);
    expect(h.spans).toBe(0);
    expect(e.samples).toBeGreaterThan(30);
    expect(e.drift, 'title never moves (<= 1 CSS px)').toBeLessThanOrEqual(1);
    expect(e.sel, 'the whole title can be selected / copied').toBe(e.text);
    expect(await probe()).toMatchObject({ running: 0, masked: 0 });
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await page.setViewportSize({ width: 1360, height: 860 });
  });
}

test('tables, code, links and Mermaid are untouched: the real DOM is identical before and after the reveal', async () => {
  for (const doc of [SPEC, 'リンク確認ノート']) {
    await nav(A).click();
    await shown(A);
    await calm();
    await nav(doc).click();
    await shown(doc);
    await page.waitForTimeout(300);
    const snap = () => page.evaluate(() => {
      const d = document.querySelector('article.doc-sheet:not(.is-leaving) [data-andw-document]')!;
      return { html: d.innerHTML, links: [...d.querySelectorAll('a')].map((a) => a.getAttribute('href')).join('|'), tables: d.querySelectorAll('table').length, pre: d.querySelectorAll('pre').length };
    });
    const during = await snap();
    await page.waitForTimeout(2400);
    const after = await snap();
    expect(after.html, `${doc}: identical markup`).toBe(during.html);
    expect(after.links).toBe(during.links);
    expect(after.tables + after.pre + after.links.length, 'the fixture really has table / code / links').toBeGreaterThan(0);
  }
  await nav(A).click();
  await shown(A);
  await calm();
  await nav('pathological').click();
  await shown('pathological');
  await page.waitForTimeout(2600);
  expect(await page.locator('article.doc-sheet:not(.is-leaving) [data-andw-document] iframe').count(), 'Mermaid still renders in its sandboxed frame').toBeGreaterThan(0);
});

/**
 * REAL screen pixels (not WAAPI currentTime). The first sustained title glyph must be on
 * screen soon after the press, for the short and the ~3-line title, in both layouts, Deck ON and current Rich.
 * (An earlier mask geometry started its WAAPI animation on time but drew no pixel for the first half of it.)
 */
for (const deck of [true, false]) {
  for (const vp of [{ width: 1360, height: 860 }, { width: 900, height: 700 }]) {
    test(`real pixels (${deck ? 'Deck ON' : 'current Rich'}, ${vp.width}x${vp.height}): the first sustained glyph appears early, the title completes, nothing is left`, async () => {
      await page.setViewportSize(vp);
      await setDeck(deck);
      for (const target of [B, LONG]) {
        await nav(A).click();
        await shown(A);
        await calm();
        await page.waitForTimeout(800);
        const r = await measureGlyphTiming(page, async () => { await nav(target).click(); await shown(target); });
        const tag = `${target === B ? 'short' : 'long'} title`;
        if (r.lite || r.waapiStartedMs < 0) test.info().annotations.push({ type: 'note', description: `${tag}: no reveal ran (sceneLite tripped or interrupted by the environment), timing skipped` });
        else {
          expect(r.glyphPixels, `${tag}: the glyph mask is real`).toBeGreaterThan(200);
          expect(r.firstGlyphMs, `${tag}: a sustained glyph is on screen`).toBeGreaterThan(0);
          expect(r.firstGlyphMs, `${tag}: first real glyph soon after the press (target ~350-400ms, bound 480ms)`).toBeLessThan(480);
          expect(r.completeMs, `${tag}: the title is complete`).toBeGreaterThan(r.firstGlyphMs);
          expect(r.completeMs, `${tag}: and complete well inside ~1.5s`).toBeLessThan(1500);
        }
        expect(r.titleDriftPx, `${tag}: still fixed`).toBeLessThanOrEqual(1);
        await page.waitForTimeout(1200);
        expect(await probe(), `${tag}: nothing left`).toMatchObject({ running: 0, masked: 0 });
      }
      await setDeck(false);
      await page.setViewportSize({ width: 1360, height: 860 });
    });
  }
}

/**
 * The heading bar must match the heading's REAL text, never the full-width block.
 * Per frame, the bar overlay's rect is compared with the Range rect of the heading's text.
 */
async function barVsText(act: () => Promise<void>) {
  await page.evaluate(() => {
    const w = window as unknown as { __bt: { bars: { l: number; w: number }[]; text: { l: number; r: number; w: number } | null; box: number }[]; __go: boolean };
    w.__bt = []; w.__go = true;
    const tick = () => {
      const bars = [...document.querySelectorAll('#andw-fx .fx-reveal-bar')].map((b) => { const r = b.getBoundingClientRect(); return { l: r.left, w: r.width }; });
      const h = document.querySelector('article.doc-sheet:not(.is-leaving) [data-andw-document] h2') as HTMLElement | null;
      let text: { l: number; r: number; w: number } | null = null;
      if (h) { const rg = document.createRange(); rg.selectNodeContents(h); const rs = [...rg.getClientRects()]; if (rs.length) text = { l: Math.min(...rs.map((r) => r.left)), r: Math.max(...rs.map((r) => r.right)), w: 0 }; }
      w.__bt.push({ bars, text, box: h ? h.getBoundingClientRect().width : 0 });
      if (w.__go) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await act();
  await page.waitForTimeout(2400);
  return page.evaluate(() => {
    const w = window as unknown as { __bt: { bars: { l: number; w: number }[]; text: { l: number; r: number; w: number } | null; box: number }[]; __go: boolean };
    w.__go = false;
    const seen = w.__bt.filter((f) => f.bars.length > 0 && f.text);
    const last = w.__bt.filter((f) => f.text).pop();
    return {
      barFrames: seen.length,
      maxBarWidth: Math.max(0, ...seen.flatMap((f) => f.bars.map((b) => b.w))),
      maxOverhangPx: Math.max(0, ...seen.flatMap((f) => f.bars.map((b) => Math.max(f.text!.l - b.l, b.l + b.w - f.text!.r)))),
      textWidth: last ? last.text!.r - last.text!.l : 0,
      boxWidth: last?.box ?? 0,
    };
  });
}

for (const vp of [{ width: 1360, height: 860 }, { width: 900, height: 700 }]) {
  for (const deck of [true, false]) {
    test(`heading bar matches the real text (${deck ? 'Deck ON' : 'current Rich'}, ${vp.width}x${vp.height}): short, long single-line, multi-line`, async () => {
      await page.setViewportSize(vp);
      await setDeck(deck);
      for (const [name, target] of [['short', '見出し検証アルファ'], ['long', '見出し検証ブラボー'], ['multi', '見出し検証チャーリー']] as const) {
        await nav(A).click();
        await shown(A);
        await calm();
        await page.waitForTimeout(600);
        const r = await barVsText(async () => { await nav(target).click(); await shown(target); });
        if (name === 'multi' || r.boxWidth === 0) {
          // wraps over several lines (or cannot be measured): the safe plain sweep, no bar at all
          if (name === 'multi') expect(r.barFrames, 'multi-line heading: no bar').toBe(0);
        } else if (r.barFrames === 0) {
          test.info().annotations.push({ type: 'note', description: `${name}: no bar drawn (the heading wrapped at this width, or the reveal did not run)` });
        } else {
          expect(r.maxBarWidth, `${name}: the bar is no wider than the text (plus 2px)`).toBeLessThanOrEqual(r.textWidth + 2);
          expect(r.maxOverhangPx, `${name}: the bar never extends beyond the text on either side`).toBeLessThanOrEqual(2);
          expect(r.maxBarWidth, `${name}: never a long bar across the empty block`).toBeLessThan(Math.max(r.boxWidth * 0.85, 40));
        }
        await page.waitForTimeout(800);
        expect(await page.evaluate(() => document.querySelectorAll('#andw-fx .fx-reveal-bar').length), `${name}: no bar left`).toBe(0);
      }
      await setDeck(false);
      await page.setViewportSize({ width: 1360, height: 860 });
    });
  }
}

for (const vp of [{ width: 1360, height: 860 }, { width: 900, height: 700 }]) {
  test(`role chip slats open progressively in REAL pixels, in place (${vp.width}x${vp.height})`, async () => {
    await page.setViewportSize(vp);
    await setDeck(true);
    await nav(A).click();
    await shown(A);
    await calm();
    await page.waitForTimeout(800);
    const r = await measureElementReveal(page, '.role-chip', async () => { await nav(B).click(); await shown(B); });
    await setDeck(false);
    expect(r.maskPixels, 'the chip has real pixels to compare').toBeGreaterThan(150);
    expect(r.intermediateLevels, 'a stepped opening: several distinct partial coverage levels are seen on screen').toBeGreaterThanOrEqual(3);
    expect(r.finalCoverage, 'and it is completely visible at the end (the "chip disappears" bug must not return)').toBeGreaterThan(0.97);
    expect(r.rectDriftPx, 'the chip never moves').toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => { const c = document.querySelector('article.doc-sheet:not(.is-leaving) .role-chip') as HTMLElement; const s = getComputedStyle(c); return [s.maskImage, s.opacity, c.getAnimations().length].join('|'); })).toBe('none|1|0');
    await page.setViewportSize({ width: 1360, height: 860 });
  });
}

test('interruptions also complete the chip and remove the bars: wheel, PageDown, Esc, a newer document, rapid switching', async () => {
  await setDeck(true);
  const acts: { name: string; at: number; act: () => Promise<void> }[] = [
    { name: 'wheel', at: 650, act: async () => { await page.mouse.move(700, 450); await page.mouse.wheel(0, 200); } },
    { name: 'PageDown', at: 650, act: () => page.keyboard.press('PageDown') },
    { name: 'Esc', at: 650, act: () => page.keyboard.press('Escape') },
    { name: 'a newer document', at: 650, act: async () => { await nav(A).click(); } },
  ];
  for (const a of acts) {
    await nav(A).click();
    await shown(A);
    await calm();
    await nav(B).click();
    await shown(B);
    await page.waitForTimeout(a.at);
    await a.act();
    // A newer document starts ITS OWN reveal (its chip is legitimately mid-opening): judge it after it has settled.
    await page.waitForTimeout(a.name === 'a newer document' ? 2400 : 250);
    const st = await page.evaluate(() => {
      const c = document.querySelector('article.doc-sheet:not(.is-leaving) .role-chip') as HTMLElement | null;
      return { chip: c ? [getComputedStyle(c).maskImage, c.getAnimations().filter((x) => !(x instanceof CSSAnimation)).length].join('|') : 'none|0', bars: document.querySelectorAll('#andw-fx .fx-reveal-bar').length };
    });
    expect(st.chip, `${a.name}: the chip is complete (no mask, no animation)`).toBe('none|0');
    expect(st.bars, `${a.name}: no bar left`).toBe(0);
    await calm();
  }
  for (let i = 0; i < 8; i++) { await nav(i % 2 ? B : A).click({ delay: 0 }); await page.waitForTimeout(90); }
  await page.waitForTimeout(2300);
  expect(await page.evaluate(() => document.querySelectorAll('#andw-fx .fx-reveal-bar').length)).toBe(0);
  await setDeck(false);
});
