/**
 * Toolbar ⇄ floating dock switching:
 *  - scrolling DOWN past DOCK_THRESHOLD shows the dock (the toolbar collapses);
 *  - once shown, the dock STAYS while the reader is anywhere below the top,
 *    whichever direction they scroll — scrolling up does not retract it;
 *  - it retracts only when the scroll position reaches the very top
 *    (scrollTop within DOCK_TOP_TOLERANCE px of 0), which also restores the toolbar.
 */
export const DOCK_THRESHOLD = 96;
export const DOCK_TOP_TOLERANCE = 4;

export function nextDocked(docked: boolean, previousTop: number, top: number): boolean {
  if (top <= DOCK_TOP_TOLERANCE) return false;
  if (docked) return true;
  return top > DOCK_THRESHOLD && top > previousTop;
}

/** State to apply right after navigation / content swap, when no scroll event may fire (short or freshly loaded page). */
export function dockAfterContentChange(docked: boolean, top: number, scrollable: boolean): boolean {
  return scrollable && top > DOCK_TOP_TOLERANCE ? docked : false;
}
