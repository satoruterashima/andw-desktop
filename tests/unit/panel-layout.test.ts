import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { MIN_DOC_WIDTH, chromeAllowance, outlineWidth, planPanels, sidebarWidth, sourceTrack, type PanelPlanInput } from '../../src/shared/panel-layout';

const base: PanelPlanInput = { vw: 1600, sourceOpen: true, sourceWidth: 440, outlineWanted: true, rightManual: null, leftManual: null };
const plan = (o: Partial<PanelPlanInput>) => planPanels({ ...base, ...o });
const docWidth = (vw: number, p: { left: boolean; right: boolean }, src = 440) => vw - (p.left ? sidebarWidth(vw) : 0) - sourceTrack(vw, src) - (p.right ? outlineWidth(vw) : 0) - chromeAllowance(vw);

describe('narrow-window panel plan (ADR-044)', () => {
  it('large window: side-by-side layout is kept, nothing is folded', () => {
    expect(plan({ vw: 1920 })).toEqual({ left: true, right: true, autoLeft: false, autoRight: false });
    expect(plan({ vw: 1600 })).toEqual({ left: true, right: true, autoLeft: false, autoRight: false });
  });
  it('source closed: nothing is ever folded, at any width', () => {
    for (const vw of [500, 760, 900, 1100, 1280, 1440]) expect(plan({ vw, sourceOpen: false })).toEqual({ left: true, right: true, autoLeft: false, autoRight: false });
  });
  it('medium window folds the right panel first', () => {
    const p = plan({ vw: 1440 });
    expect(p).toEqual({ left: true, right: false, autoLeft: false, autoRight: true });
    expect(docWidth(1440, p)).toBeGreaterThanOrEqual(MIN_DOC_WIDTH);
  });
  it('narrower window folds the left sidebar too (and measures the real reason: the document needs ≥ 400 px)', () => {
    const p = plan({ vw: 1280 });
    expect(p.left).toBe(false);
    expect(docWidth(1280, { left: true, right: false })).toBeLessThan(MIN_DOC_WIDTH);
    expect(docWidth(1280, p)).toBeGreaterThanOrEqual(MIN_DOC_WIDTH);
  });
  it('the right panel is brought back when folding the left sidebar alone is enough', () => {
    for (let vw = 1100; vw <= 1700; vw += 10) {
      const p = plan({ vw });
      if (p.autoLeft && !p.right) expect(docWidth(vw, { left: false, right: true }), `vw=${vw}: the outline was folded for nothing`).toBeLessThan(MIN_DOC_WIDTH);
      if (p.autoLeft && p.right) expect(docWidth(vw, p)).toBeGreaterThanOrEqual(MIN_DOC_WIDTH);
    }
  });
  it('monotonic in the window width: widening never folds more', () => {
    let prev = 3;
    for (let vw = 500; vw <= 2000; vw += 10) {
      const p = plan({ vw });
      const folded = (p.left ? 0 : 1) + (p.right ? 0 : 1);
      if (vw > 1100) expect(folded, `vw=${vw}`).toBeLessThanOrEqual(prev);
      prev = vw > 1100 ? folded : 3;
    }
  });
  it('a panel the user chose by hand is never folded automatically', () => {
    expect(plan({ vw: 900, leftManual: true }).left).toBe(true);
    expect(plan({ vw: 900, leftManual: true }).autoLeft).toBe(false);
    expect(plan({ vw: 1200, rightManual: true }).right).toBe(true);
    expect(plan({ vw: 1200, rightManual: true }).autoRight).toBe(false);
    expect(plan({ vw: 1900, leftManual: false })).toMatchObject({ left: false, autoLeft: false });
    expect(plan({ vw: 1900, rightManual: false })).toMatchObject({ right: false, autoRight: false });
  });
  it('the persisted outline choice is respected: an outline the user turned off stays off, and is not "folded"', () => {
    expect(plan({ vw: 1900, outlineWanted: false })).toMatchObject({ right: false, autoRight: false });
    expect(plan({ vw: 1280, outlineWanted: false })).toMatchObject({ right: false, autoRight: false, left: false });
  });
  it('at ≤ 1080 px the outline is already hidden by the stylesheet, so only the sidebar can fold', () => {
    expect(outlineWidth(1080)).toBe(0);
    expect(plan({ vw: 1000 })).toMatchObject({ autoRight: false });
  });
  it('is a pure function: same input, same plan (restores by itself when the source closes)', () => {
    const open = plan({ vw: 1280 });
    const closed = plan({ vw: 1280, sourceOpen: false });
    expect(open.left).toBe(false);
    expect(closed).toEqual({ left: true, right: true, autoLeft: false, autoRight: false });
    expect(plan({ vw: 1280 })).toEqual(open);
  });
  it('abnormal sizes never throw', () => {
    for (const vw of [0, 1, 320, 99999]) expect(() => plan({ vw })).not.toThrow();
  });
});

describe('the plan mirrors the stylesheet breakpoints (drift guard)', () => {
  const tokens = readFileSync('src/renderer/styles/tokens.css', 'utf8');
  const app = readFileSync('src/renderer/styles/app.css', 'utf8');
  const codex = readFileSync('src/renderer/styles/codex-ui.css', 'utf8');
  it('widths', () => {
    expect(tokens).toContain('--andw-sidebar-w: 292px');
    expect(tokens).toContain('--andw-outline-w: 264px');
    expect(app).toMatch(/@media \(max-width: 1080px\)\s*\{\s*:root\s*\{\s*--andw-sidebar-w: 256px/);
    expect(app).toMatch(/@media \(max-width: 860px\)\s*\{\s*:root\s*\{\s*--andw-sidebar-w: 228px/);
    expect(app).toMatch(/@media \(max-width: 1240px\)[\s\S]*?232px/);
    expect(codex).toContain('--src-eff: min(var(--source-w, 440px), 42vw)');
    expect(codex).toContain('--src-eff: min(var(--source-w, 440px), 34vw)');
    expect([sidebarWidth(1081), sidebarWidth(1080), sidebarWidth(861), sidebarWidth(860)]).toEqual([292, 256, 256, 228]);
    expect([outlineWidth(1241), outlineWidth(1240), outlineWidth(1081), outlineWidth(1080)]).toEqual([264, 232, 232, 0]);
  });
});
