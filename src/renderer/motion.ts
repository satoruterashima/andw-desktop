/**
 * Motion helpers. The intensity tokens in tokens.css are the single source of truth for timing; JS that has to
 * wait for an animation (exit of a document, closing of the source pane) reads the same custom property,
 * so "Off" (0ms) and OS reduced motion automatically mean "no waiting".
 */
export function cssDurationMs(name: string): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const n = parseFloat(raw);
  if (!Number.isFinite(n)) return 0;
  return raw.endsWith('ms') ? n : raw.endsWith('s') ? n * 1000 : n;
}

export const motionIsOff = (): boolean => document.documentElement.dataset.motion === 'off';
