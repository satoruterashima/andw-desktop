/**
 * Real-pixel timing of the title.
 * WAAPI `currentTime >= delay` only says that an animation has started; it says nothing about whether any glyph is
 * actually on screen (a mask can still hide everything). This records Chromium screencast frames (PNG, wall-clock
 * timestamps) while `act` runs, then looks at the REAL pixels inside the final h1 box:
 *   - the "glyph mask" is the set of pixels that are text in the final frame (far brighter / darker than the box's background);
 *   - per frame, coverage = share of those glyph pixels that are already drawn (>= 35% of the text contrast);
 *   - first visible glyph = earliest frame from which coverage stays >= 2% until the end (a sustained glyph, not
 *     one frame of noise); complete = first frame >= 97%.
 * Decorative lines / meta text sit outside the h1 box and the mask only contains the final glyph pixels, so neither can
 * be mistaken for text. Times are ms from just before the press. Frame times are screencast timestamps (typically one
 * frame per ~16ms while something moves), which is NOT the 25fps of the recorded mp4 and NOT the rAF pacing numbers.
 */
import type { Page } from '@playwright/test';
import { jpegjs as jpeg } from 'playwright-core/lib/utilsBundle';

export interface GlyphTiming {
  firstGlyphMs: number;
  completeMs: number;
  frames: number;
  glyphPixels: number;
  waapiStartedMs: number;
  waapiPastDelayMs: number;
  titleDriftPx: number;
  lite: boolean;
  curve: { t: number; cov: number }[];
}

// JPEG screencast keeps the capture overhead low (a PNG screencast slows frames enough to trip sceneLite(), which then skips the reveal).
const decode = (b64: string) => jpeg.decode(Buffer.from(b64, 'base64'), { useTArray: true });

export async function measureGlyphTiming(page: Page, act: () => Promise<void>, settleMs = 2600): Promise<GlyphTiming> {
  const cdp = await page.context().newCDPSession(page);
  const frames: { ts: number; data: string }[] = [];
  cdp.on('Page.screencastFrame', (e: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
    frames.push({ ts: e.metadata.timestamp ?? Date.now() / 1000, data: e.data });
    void cdp.send('Page.screencastFrameAck', { sessionId: e.sessionId }).catch(() => undefined);
  });
  await page.evaluate((limit) => {
    const w = window as unknown as { __g: { t: number; a: number | null; d: number | null; lab: string; l: number; top: number }[]; __go: boolean };
    w.__g = []; w.__go = true;
    document.addEventListener('pointerdown', (e) => {
      const t0 = e.timeStamp;
      const tick = (now: number) => {
        const art = document.querySelector('article.doc-sheet:not(.is-leaving)');
        const h = art?.querySelector('[data-andw-document] h1, [data-andw-document] h2');
        const a = h?.getAnimations().find((x) => !(x instanceof CSSAnimation));
        const r = h?.getBoundingClientRect();
        w.__g.push({ t: now - t0, a: a ? Number(a.currentTime) : null, d: a ? Number(a.effect!.getTiming().delay) : null, lab: art?.getAttribute('aria-label') ?? '', l: r?.left ?? 0, top: r?.top ?? 0 });
        if (w.__go && now - t0 < limit) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, { capture: true, once: true });
  }, settleMs + 1500); // passed in: a closure variable is NOT visible inside page.evaluate
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 70, everyNthFrame: 1 });
  await page.waitForTimeout(250);
  const tClick = Date.now() / 1000;
  await act();
  await page.waitForTimeout(settleMs);
  await cdp.send('Page.stopScreencast');
  const rect = await page.evaluate(() => {
    const h = document.querySelector('article.doc-sheet:not(.is-leaving) [data-andw-document] h1, article.doc-sheet:not(.is-leaving) [data-andw-document] h2') as HTMLElement;
    const r = h.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height, vw: window.innerWidth };
  });
  const g = await page.evaluate(() => {
    const w = window as unknown as { __g: { t: number; a: number | null; d: number | null; lab: string; l: number; top: number }[]; __go: boolean };
    w.__go = false;
    return w.__g;
  });
  await cdp.detach();

  const pngs = frames.map((f) => ({ ts: f.ts, png: decode(f.data) }));
  const last = pngs[pngs.length - 1]!.png;
  const k = last.width / rect.vw;
  const x0 = Math.max(0, Math.floor(rect.x * k));
  const y0 = Math.max(0, Math.floor(rect.y * k));
  const x1 = Math.min(last.width, Math.ceil((rect.x + rect.w) * k));
  const y1 = Math.min(last.height, Math.ceil((rect.y + rect.h) * k));
  const luma = (png: { data: Uint8Array; width: number }, x: number, y: number) => {
    const i = (y * png.width + x) * 4;
    return 0.299 * png.data[i]! + 0.587 * png.data[i + 1]! + 0.114 * png.data[i + 2]!;
  };
  const region: number[] = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) region.push(luma(last, x, y));
  const sorted = [...region].sort((a, b) => a - b);
  const bg = sorted[Math.floor(sorted.length / 2)]!;
  const hi = sorted[Math.floor(sorted.length * 0.995)]!;
  const lo = sorted[Math.floor(sorted.length * 0.005)]!;
  const light = Math.abs(hi - bg) >= Math.abs(lo - bg); // light text on a dark page, or the reverse
  const contrast = light ? hi - bg : lo - bg;
  const drawn = (v: number) => (light ? v - bg >= 0.35 * contrast : v - bg <= 0.35 * contrast);
  const final = (v: number) => (light ? v - bg >= 0.6 * contrast : v - bg <= 0.6 * contrast);
  // The old document's title sits in the same place: only pixels that are NOT already drawn before the press count as the new title.
  const before = [...pngs].reverse().find((f) => f.ts <= tClick - 0.02)?.png ?? pngs[0]!.png;
  const mask: [number, number][] = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (final(luma(last, x, y)) && !drawn(luma(before, x, y))) mask.push([x, y]);

  const curve = pngs.map(({ ts, png }) => {
    let n = 0;
    for (const [x, y] of mask) if (drawn(luma(png, x, y))) n++;
    return { t: Math.round((ts - tClick) * 1000), cov: mask.length ? n / mask.length : 0 };
  }).filter((c) => c.t >= -50);
  // Sustained: the earliest frame from which coverage never drops below 2% again until the end (a fading old title or one
  // noisy frame cannot qualify; a glyph that is drawn and stays can).
  let first = -1;
  for (let i = curve.length - 1; i >= 0 && curve[i]!.cov >= 0.02; i--) first = curve[i]!.t;
  const complete = curve.find((c) => c.cov >= 0.97)?.t ?? -1;
  const lite = await page.evaluate(() => document.documentElement.dataset.fxLite === '1');
  const labLast = g[g.length - 1]?.lab;
  const s = g.filter((p) => p.lab === labLast);
  const drift = s.length ? Math.max(...s.map((p) => Math.max(Math.abs(p.l - s[0]!.l), Math.abs(p.top - s[0]!.top)))) : -1;
  return {
    firstGlyphMs: first,
    completeMs: complete,
    frames: curve.length,
    glyphPixels: mask.length,
    waapiStartedMs: Math.round(g.find((p) => p.a !== null)?.t ?? -1),
    waapiPastDelayMs: Math.round(g.find((p) => p.a !== null && p.d !== null && p.a >= p.d)?.t ?? -1),
    titleDriftPx: Math.round(drift * 100) / 100,
    lite,
    curve: curve.filter((_, i) => i % 3 === 0).slice(0, 60),
  };
}

export interface RevealCurve {
  curve: { t: number; cov: number }[];
  intermediateLevels: number;
  finalCoverage: number;
  maskPixels: number;
  rect: { x: number; y: number; w: number; h: number };
  rectDriftPx: number;
}

/**
 * Real-pixel progress of ANY element's reveal (used for the role chip's slats). The mask is the set of pixels inside the
 * element's final box whose luma differs from the frame just before the press; a frame's coverage is the share of those
 * pixels that is already closer to the final image than to the pre-press one. "intermediateLevels" counts the distinct
 * coverage levels (rounded to 10%) strictly between 10% and 90% — a stepped / progressive opening must show several.
 */
export async function measureElementReveal(page: Page, selector: string, act: () => Promise<void>, settleMs = 2200): Promise<RevealCurve> {
  const cdp = await page.context().newCDPSession(page);
  const frames: { ts: number; data: string }[] = [];
  cdp.on('Page.screencastFrame', (e: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
    frames.push({ ts: e.metadata.timestamp ?? Date.now() / 1000, data: e.data });
    void cdp.send('Page.screencastFrameAck', { sessionId: e.sessionId }).catch(() => undefined);
  });
  await page.evaluate((sel) => {
    const w = window as unknown as { __er: { l: number; t: number }[]; __ego: boolean };
    w.__er = []; w.__ego = true;
    const tick = () => { const el = document.querySelector('article.doc-sheet:not(.is-leaving) ' + sel); if (el) { const r = el.getBoundingClientRect(); w.__er.push({ l: r.left, t: r.top }); } if (w.__ego) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }, selector);
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 80, everyNthFrame: 1 });
  await page.waitForTimeout(250);
  const tClick = Date.now() / 1000;
  await act();
  await page.waitForTimeout(settleMs);
  await cdp.send('Page.stopScreencast');
  const info = await page.evaluate((sel) => {
    const w = window as unknown as { __er: { l: number; t: number }[]; __ego: boolean };
    w.__ego = false;
    const el = document.querySelector('article.doc-sheet:not(.is-leaving) ' + sel) as HTMLElement;
    const r = el.getBoundingClientRect();
    // only the last stretch (the new document's element): drift of the settled element
    const tail = w.__er.slice(-60);
    const drift = Math.max(...tail.map((p) => Math.max(Math.abs(p.l - tail[0]!.l), Math.abs(p.t - tail[0]!.t))));
    return { x: r.left, y: r.top, w: r.width, h: r.height, vw: window.innerWidth, drift };
  }, selector);
  await cdp.detach();
  const pngs = frames.map((f) => ({ ts: f.ts, png: jpeg.decode(Buffer.from(f.data, 'base64'), { useTArray: true }) }));
  const last = pngs[pngs.length - 1]!.png;
  const k = last.width / info.vw;
  const x0 = Math.max(0, Math.floor(info.x * k)), y0 = Math.max(0, Math.floor(info.y * k));
  const x1 = Math.min(last.width, Math.ceil((info.x + info.w) * k)), y1 = Math.min(last.height, Math.ceil((info.y + info.h) * k));
  const luma = (png: { data: Uint8Array; width: number }, x: number, y: number) => { const i = (y * png.width + x) * 4; return 0.299 * png.data[i]! + 0.587 * png.data[i + 1]! + 0.114 * png.data[i + 2]!; };
  const before = [...pngs].reverse().find((f) => f.ts <= tClick - 0.02)?.png ?? pngs[0]!.png;
  const mask: { x: number; y: number; fin: number; bef: number }[] = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const fin = luma(last, x, y), bef = luma(before, x, y); if (Math.abs(fin - bef) > 20) mask.push({ x, y, fin, bef }); }
  const curve = pngs.map(({ ts, png }) => {
    let n = 0;
    for (const m of mask) if (Math.abs(luma(png, m.x, m.y) - m.fin) < 0.5 * Math.abs(m.bef - m.fin)) n++;
    return { t: Math.round((ts - tClick) * 1000), cov: mask.length ? n / mask.length : 0 };
  }).filter((c) => c.t >= 0);
  const levels = new Set(curve.filter((c) => c.cov > 0.1 && c.cov < 0.9).map((c) => Math.round(c.cov * 10)));
  return { curve: curve.filter((_, i) => i % 2 === 0), intermediateLevels: levels.size, finalCoverage: curve[curve.length - 1]?.cov ?? 0, maskPixels: mask.length, rect: { x: info.x, y: info.y, w: info.w, h: info.h }, rectDriftPx: Math.round(info.drift * 100) / 100 };
}
