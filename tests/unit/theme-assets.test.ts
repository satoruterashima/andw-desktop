import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { RESERVED_THEME_IDS, THEME_IDS } from '../../src/shared/settings';

const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = path.join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const norm = (p: string) => p.split(path.sep).join('/');

describe('theme assets (ADR-044): MVP bundle carries only the four standard themes; the other six are kept, unimported', () => {
  const styles = walk('src/renderer/styles').filter((f) => f.endsWith('.css'));
  it('no stylesheet in the app bundle styles any reserved theme', () => {
    for (const f of styles) {
      const css = readFileSync(f, 'utf8');
      for (const id of RESERVED_THEME_IDS) expect(css.includes(`"${id}"`) || css.includes(`preview-${id}`), `${norm(f)} mentions ${id}`).toBe(false);
    }
  });
  it('every standard theme still has its token block', () => {
    const tokens = readFileSync('src/renderer/styles/tokens.css', 'utf8');
    for (const id of THEME_IDS) expect(tokens).toContain(`:root[data-theme="${id}"] {`);
  });
  it('the reserved assets exist (not discarded) and hold every reserved token block', () => {
    const reserved = readFileSync('src/renderer/themes-reserved/tokens.reserved.css', 'utf8');
    for (const id of RESERVED_THEME_IDS) expect(reserved).toContain(`:root[data-theme="${id}"] {`);
  });
  it('nothing in the app imports the reserved folder', () => {
    const sources = walk('src').filter((f) => /\.(tsx?|css|html)$/.test(f) && !norm(f).includes('themes-reserved'));
    for (const f of sources) expect(readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''), norm(f)).not.toMatch(/themes-reserved|\.reserved\.css/);
  });
  it('the reserved ids appear in app source only in the settings schema (never as a selectable/applied theme)', () => {
    const offenders: string[] = [];
    for (const f of walk('src').filter((x) => /\.(tsx?|html)$/.test(x) && !norm(x).includes('themes-reserved') && !norm(x).endsWith('shared/settings.ts'))) {
      const text = readFileSync(f, 'utf8');
      for (const id of RESERVED_THEME_IDS) if (text.includes(`'${id}'`) || text.includes(`"${id}"`)) offenders.push(`${norm(f)}:${id}`);
    }
    expect(offenders).toEqual([]);
  });
});
