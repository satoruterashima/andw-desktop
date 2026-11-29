import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { MERMAID_VARS, MERMAID_VAR_KEYS, sanitizeMermaidVars, toMermaidThemeVariables } from '../../src/shared/mermaid-theme';
import { THEME_IDS } from '../../src/shared/settings';

const tokens = readFileSync('src/renderer/styles/tokens.css', 'utf8');

function block(theme: string): string {
  const start = tokens.indexOf(`:root[data-theme="${theme}"] {`);
  expect(start).toBeGreaterThan(-1);
  return tokens.slice(start, tokens.indexOf('\n}', start));
}
const tokenOf = (css: string, name: string) => new RegExp(name + String.raw`:\s*(#[0-9a-fA-F]{6})`).exec(css)?.[1]?.toLowerCase();

describe('mermaid theme variables (ADR-027)', () => {
  it('defines solid hex vars for every theme', () => {
    for (const id of THEME_IDS) {
      expect(sanitizeMermaidVars(MERMAID_VARS[id])).not.toBeNull();
      expect(Object.keys(MERMAID_VARS[id]).sort()).toEqual([...MERMAID_VAR_KEYS].sort());
    }
  });
  it('stays in sync with the --andw tokens (drift guard)', () => {
    for (const id of THEME_IDS) {
      const css = block(id);
      const v = MERMAID_VARS[id];
      expect(v.background).toBe(tokenOf(css, '--andw-doc-code-bg'));
      expect(v.node).toBe(tokenOf(css, '--andw-surface-raised'));
      // Line-art themes (Sumi / Blueprint / Newsprint) draw node borders in ink, the others in the accent.
      expect([tokenOf(css, '--andw-accent'), tokenOf(css, '--andw-text')]).toContain(v.border);
      expect(v.text).toBe(tokenOf(css, '--andw-text'));
    }
  });
  it('rejects anything that is not a full set of #rrggbb colours (no CSS injection across the sandbox boundary)', () => {
    expect(sanitizeMermaidVars(null)).toBeNull();
    expect(sanitizeMermaidVars({ ...MERMAID_VARS['codex-ice-dark'], text: 'red; } body { display:none' })).toBeNull();
    expect(sanitizeMermaidVars({ ...MERMAID_VARS['codex-ice-dark'], line: 'url(http://x)' })).toBeNull();
    const { text: _t, ...partial } = MERMAID_VARS['codex-ice-dark'];
    expect(sanitizeMermaidVars(partial)).toBeNull();
  });
  it('maps to Mermaid themeVariables', () => {
    const tv = toMermaidThemeVariables(MERMAID_VARS['codex-ice-dark']);
    expect(tv.primaryColor).toBe('#161f2a');
    expect(tv.lineColor).toBe('#8497ab');
    expect(tv.edgeLabelBackground).toBe('#0a0f15');
  });
});
