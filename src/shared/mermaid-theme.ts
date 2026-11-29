/**
 * Theme → Mermaid `themeVariables` (ADR-027). Mermaid renders inside a
 * sandboxed, opaque-origin iframe that cannot see the app's CSS, so the parent
 * sends a small, validated set of solid hex colours with each render request.
 * Values mirror the --andw-* tokens of each theme (tests/unit/mermaid-theme.test.ts
 * fails if they drift from tokens.css). Nothing but `#rrggbb` ever crosses the boundary.
 */
import type { ThemeId } from './settings';

export const MERMAID_VAR_KEYS = ['background', 'node', 'border', 'text', 'line', 'secondary', 'tertiary', 'labelBackground'] as const;
export type MermaidVarKey = (typeof MERMAID_VAR_KEYS)[number];
export type MermaidVars = Record<MermaidVarKey, string>;

export const MERMAID_VARS: Record<ThemeId, MermaidVars> = {
  'codex-ice-dark': { background: '#0a0f15', node: '#161f2a', border: '#6cc0dc', text: '#e6ebf0', line: '#8497ab', secondary: '#1c2340', tertiary: '#111821', labelBackground: '#0a0f15' },
  'codex-ice-light': { background: '#f0f3f6', node: '#ffffff', border: '#1b6f8a', text: '#121b24', line: '#46535f', secondary: '#e8ecf8', tertiary: '#f7f8fa', labelBackground: '#f0f3f6' },
  'blueprint-dark': { background: '#08203d', node: '#123456', border: '#dcecff', text: '#dcecff', line: '#9cc0e8', secondary: '#1d4a76', tertiary: '#0d2a4a', labelBackground: '#08203d' },
  'newsprint-light': { background: '#ffffff', node: '#ffffff', border: '#111111', text: '#111111', line: '#111111', secondary: '#ffe3df', tertiary: '#f6f6f3', labelBackground: '#ffffff' },
};

/**
 * PDF/HTML export always renders diagrams on a light, paper-like page, independent of the screen theme.
 * These values are the former `editorial-light` ones, kept unchanged so exported files do not change when that theme left the MVP.
 */
export const PRINT_MERMAID_VARS: MermaidVars = { background: '#f5f2ec', node: '#ffffff', border: '#1c7462', text: '#1e242c', line: '#545e6b', secondary: '#e3efe9', tertiary: '#f6f4ef', labelBackground: '#f5f2ec' };

const HEX = /^#[0-9a-fA-F]{6}$/;

/** All-or-nothing validation of untrusted input (used inside the sandbox). */
export function sanitizeMermaidVars(input: unknown): MermaidVars | null {
  if (typeof input !== 'object' || input === null) return null;
  const obj = input as Record<string, unknown>;
  const out: Partial<MermaidVars> = {};
  for (const key of MERMAID_VAR_KEYS) {
    const value = obj[key];
    if (typeof value !== 'string' || !HEX.test(value)) return null;
    out[key] = value;
  }
  return out as MermaidVars;
}

export function toMermaidThemeVariables(v: MermaidVars): Record<string, string> {
  return {
    background: v.background,
    mainBkg: v.node,
    primaryColor: v.node,
    primaryBorderColor: v.border,
    primaryTextColor: v.text,
    nodeBorder: v.border,
    nodeTextColor: v.text,
    textColor: v.text,
    lineColor: v.line,
    secondaryColor: v.secondary,
    secondaryBorderColor: v.border,
    secondaryTextColor: v.text,
    tertiaryColor: v.tertiary,
    tertiaryBorderColor: v.line,
    tertiaryTextColor: v.text,
    clusterBkg: v.tertiary,
    clusterBorder: v.line,
    edgeLabelBackground: v.labelBackground,
    titleColor: v.text,
    noteBkgColor: v.secondary,
    noteTextColor: v.text,
    noteBorderColor: v.line,
    actorBkg: v.node,
    actorBorder: v.border,
    actorTextColor: v.text,
    signalColor: v.line,
    signalTextColor: v.text,
  };
}
