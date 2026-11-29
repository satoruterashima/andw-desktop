/**
 * Back/forward history (ADR-029). Pure and immutable.
 * An entry is a *place* (library overview, a document, or a folder listing)
 * plus the scroll position to restore. Scrolling inside one document is not an
 * entry; jumping to an outline anchor is (the anchor is part of the place).
 */
export type Place =
  | { kind: 'overview' }
  | { kind: 'folder'; path: string }
  | { kind: 'doc'; path: string; anchor?: string | null };

export interface HistoryEntry {
  place: Place;
  scrollTop: number;
}

export interface HistoryState {
  entries: HistoryEntry[];
  index: number;
}

export const MAX_HISTORY = 100;
export const EMPTY_HISTORY: HistoryState = { entries: [], index: -1 };

export function samePlace(a: Place, b: Place): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'overview') return true;
  if (a.kind === 'folder' && b.kind === 'folder') return a.path === b.path;
  if (a.kind === 'doc' && b.kind === 'doc') return a.path === b.path && (a.anchor ?? null) === (b.anchor ?? null);
  return false;
}

export const currentEntry = (h: HistoryState): HistoryEntry | null => h.entries[h.index] ?? null;
export const canGoBack = (h: HistoryState): boolean => h.index > 0;
export const canGoForward = (h: HistoryState): boolean => h.index >= 0 && h.index < h.entries.length - 1;

/** Remember where the reader is scrolled in the current entry (call before leaving it). */
export function recordScroll(h: HistoryState, scrollTop: number): HistoryState {
  const cur = h.entries[h.index];
  if (!cur || cur.scrollTop === scrollTop) return h;
  const entries = h.entries.slice();
  entries[h.index] = { ...cur, scrollTop: Math.max(0, Math.round(scrollTop)) };
  return { ...h, entries };
}

/** Navigate to a new place: drops the forward stack; a repeat of the current place is a no-op. */
export function pushPlace(h: HistoryState, place: Place): HistoryState {
  const cur = currentEntry(h);
  if (cur && samePlace(cur.place, place)) return h;
  const entries = [...h.entries.slice(0, h.index + 1), { place, scrollTop: 0 }];
  const overflow = Math.max(0, entries.length - MAX_HISTORY);
  return { entries: entries.slice(overflow), index: entries.length - overflow - 1 };
}

export function goBack(h: HistoryState): { state: HistoryState; entry: HistoryEntry } | null {
  if (!canGoBack(h)) return null;
  const state = { ...h, index: h.index - 1 };
  return { state, entry: state.entries[state.index]! };
}

export function goForward(h: HistoryState): { state: HistoryState; entry: HistoryEntry } | null {
  if (!canGoForward(h)) return null;
  const state = { ...h, index: h.index + 1 };
  return { state, entry: state.entries[state.index]! };
}

/** The place's path breadcrumb segments (for display): folders are clickable, the last one is the file. */
export function pathSegments(path: string): { name: string; path: string }[] {
  const parts = path.split('/').filter(Boolean);
  return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') }));
}
