/**
 * WCAG contrast of the token pairs people actually read (sidebar and document-info text were too faint).
 * Parses tokens.css, so a theme edit that makes text unreadable fails here.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { THEME_IDS } from '../../src/shared/settings';

const css = readFileSync('src/renderer/styles/tokens.css', 'utf8');

function tokens(theme: string): Record<string, string> {
  const start = css.indexOf(`:root[data-theme="${theme}"] {`);
  expect(start, theme).toBeGreaterThan(-1);
  const body = css.slice(start, css.indexOf('\n}', start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--andw-[a-z0-9-]+):\s*(#[0-9a-fA-F]{6});/g)) out[m[1]!] = m[2]!;
  return out;
}

const lum = (hex: string): number => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
export const contrast = (a: string, b: string): number => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

/** [foreground token, background token, minimum ratio, what it is] */
const PAIRS: [string, string, number, string][] = [
  ['--andw-text', '--andw-bg', 7, '本文以外の主要テキスト'],
  ['--andw-text-muted', '--andw-chrome', 4.5, 'サイドバーの補助テキスト（文書の種類・パス）'],
  ['--andw-text-muted', '--andw-surface', 4.5, 'パネル上の補助テキスト'],
  ['--andw-text-subtle', '--andw-chrome', 4.5, 'サイドバーの小さな注記（件数・並び順ルール・文書情報の見出し）'],
  ['--andw-text-subtle', '--andw-surface', 4.5, 'パネル上の小さな注記'],
  ['--andw-doc-text', '--andw-doc-bg', 7, '文書本文'],
  ['--andw-doc-muted', '--andw-doc-bg', 4.5, '文書内の補助テキスト'],
  ['--andw-doc-link', '--andw-doc-bg', 4.5, '文書内リンク'],
  ['--andw-doc-code-text', '--andw-doc-code-bg', 7, 'コード'],
  ['--andw-on-accent', '--andw-accent', 4.5, 'アクセント面の文字（章チップ・言語バッジ）'],
  ['--andw-accent-strong', '--andw-bg', 4.5, '選択中の項目・強調テキスト'],
];

describe('theme contrast (WCAG AA for the text people read)', () => {
  for (const id of THEME_IDS) {
    it(id, () => {
      const t = tokens(id);
      const failures: string[] = [];
      for (const [fg, bg, min, what] of PAIRS) {
        const f = t[fg];
        const b = t[bg];
        if (!f || !b) { failures.push(`${fg}/${bg} が未定義`); continue; }
        const ratio = contrast(f, b);
        if (ratio < min) failures.push(`${what}: ${fg} ${f} on ${bg} ${b} = ${ratio.toFixed(2)} (< ${min})`);
      }
      expect(failures, failures.join('\n')).toEqual([]);
    });
  }
});
