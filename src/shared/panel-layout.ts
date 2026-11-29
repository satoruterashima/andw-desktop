/**
 * Narrow-window layout plan for the Markdown source pane (ADR-044).
 *
 * Opening the read-only source pane puts a third column beside the sidebar and the document. Measured in the real app
 * (Electron, default source width 440 px), the document column shrank to 401 px at a 1600 px window, to 241 px at 1440 px and
 * to nothing below ~1100 px, so the panels are folded away *only when the document would otherwise be too narrow*:
 *
 *   document width ≈ window − sidebar − source − outline − CHROME   (CHROME = column padding + sheet margins, measured ≈ 203 px
 *   at the 32 px padding used above 860 px, ≈ 130 px at the 20 px padding used at ≤ 860 px)
 *   readable document ⇔ document width ≥ MIN_DOC_WIDTH (400 px: the narrowest the app already accepts without a source pane —
 *   391 px at a 1100 px window with sidebar and outline).
 *
 * Order of folding: the right panel (outline / document info) first, then the left sidebar. A panel the user toggled by hand
 * is never touched. Nothing here is persisted: this is a pure function of the window, so leaving the narrow situation
 * (closing the source, enlarging the window) restores the earlier state by itself.
 */

export const MIN_DOC_WIDTH = 400;

/** Mirrors the CSS breakpoints in tokens.css / app.css / codex-ui.css (a unit test pins them to the stylesheet values). */
export const sidebarWidth = (vw: number): number => (vw > 1080 ? 292 : vw > 860 ? 256 : 228);
export const outlineWidth = (vw: number): number => (vw > 1240 ? 264 : vw > 1080 ? 232 : 0); // 0: hidden by CSS at ≤ 1080
export const sourceTrack = (vw: number, sourceWidth: number): number => Math.round(Math.min(sourceWidth, vw * (vw > 900 ? 0.42 : 0.34)));
export const chromeAllowance = (vw: number): number => (vw > 860 ? 203 : 130);

export interface PanelPlanInput {
  /** window.innerWidth */
  vw: number;
  sourceOpen: boolean;
  sourceWidth: number;
  /** The outline should be shown by the user's own setting (persisted) and a document is open. */
  outlineWanted: boolean;
  /** Manual choice made while the source pane was open (true = shown, false = hidden), else null. */
  rightManual: boolean | null;
  /** Manual choice for the left sidebar (true = shown, false = hidden), else null. */
  leftManual: boolean | null;
}

export interface PanelPlan {
  left: boolean;
  right: boolean;
  /** What was folded automatically (for tests and the indicator): never set for a manually chosen panel. */
  autoLeft: boolean;
  autoRight: boolean;
}

export function planPanels(i: PanelPlanInput): PanelPlan {
  const rightBase = i.rightManual ?? i.outlineWanted;
  const outlineW = outlineWidth(i.vw);
  const src = i.sourceOpen ? sourceTrack(i.vw, i.sourceWidth) : 0;
  const doc = (left: boolean, right: boolean): number => i.vw - (left ? sidebarWidth(i.vw) : 0) - src - (right ? outlineW : 0) - chromeAllowance(i.vw);

  let left = i.leftManual ?? true;
  let right = rightBase;
  let autoLeft = false;
  let autoRight = false;
  if (i.sourceOpen) {
    // 1. fold the right panel first, only if the user did not choose it and it really takes room
    if (i.rightManual === null && right && outlineW > 0 && doc(left, right) < MIN_DOC_WIDTH) { right = false; autoRight = true; }
    // 2. still too narrow: fold the left sidebar (only if the user did not choose it)
    if (i.leftManual === null && left && doc(left, right) < MIN_DOC_WIDTH) { left = false; autoLeft = true; }
    // 3. the right panel folded for nothing (the left fold alone is enough): bring it back, so the least is hidden
    if (autoRight && autoLeft && doc(left, true) >= MIN_DOC_WIDTH) { right = true; autoRight = false; }
  }
  return { left, right, autoLeft, autoRight };
}
