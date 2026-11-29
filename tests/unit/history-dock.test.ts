import { describe, expect, it } from 'vitest';
import { EMPTY_HISTORY, MAX_HISTORY, canGoBack, canGoForward, currentEntry, goBack, goForward, pathSegments, pushPlace, recordScroll, samePlace } from '../../src/shared/history';
import { DOCK_THRESHOLD, DOCK_TOP_TOLERANCE, dockAfterContentChange, nextDocked } from '../../src/shared/dock';

const doc = (path: string, anchor?: string) => ({ kind: 'doc' as const, path, anchor: anchor ?? null });

describe('history (ADR-029)', () => {
  it('starts empty: nothing to go back/forward to', () => {
    expect(canGoBack(EMPTY_HISTORY)).toBe(false);
    expect(canGoForward(EMPTY_HISTORY)).toBe(false);
    expect(goBack(EMPTY_HISTORY)).toBeNull();
  });

  it('records documents, folders and anchor jumps; back/forward walk the stack and restore scroll', () => {
    let h = pushPlace(EMPTY_HISTORY, { kind: 'overview' });
    h = pushPlace(h, doc('docs/a.md'));
    h = recordScroll(h, 640);
    h = pushPlace(h, doc('docs/a.md', 's3')); // outline jump = new entry
    h = pushPlace(h, { kind: 'folder', path: 'docs' });
    expect(h.entries).toHaveLength(4);

    const b1 = goBack(h)!;
    expect(b1.entry.place).toEqual(doc('docs/a.md', 's3'));
    const b2 = goBack(b1.state)!;
    expect(b2.entry).toMatchObject({ place: doc('docs/a.md'), scrollTop: 640 });
    expect(goForward(b2.state)!.entry.place).toEqual(doc('docs/a.md', 's3'));
  });

  it('ignores a repeat of the current place and drops the forward stack on a new navigation', () => {
    let h = pushPlace(pushPlace(EMPTY_HISTORY, doc('a.md')), doc('b.md'));
    expect(pushPlace(h, doc('b.md'))).toBe(h);
    h = goBack(h)!.state;
    expect(canGoForward(h)).toBe(true);
    h = pushPlace(h, doc('c.md'));
    expect(canGoForward(h)).toBe(false);
    expect(h.entries.map((e) => (e.place as { path: string }).path)).toEqual(['a.md', 'c.md']);
  });

  it('is bounded', () => {
    let h = EMPTY_HISTORY;
    for (let i = 0; i < MAX_HISTORY + 30; i++) h = pushPlace(h, doc(`d${i}.md`));
    expect(h.entries).toHaveLength(MAX_HISTORY);
    expect(currentEntry(h)!.place).toEqual(doc(`d${MAX_HISTORY + 29}.md`));
    expect(canGoBack(h)).toBe(true);
  });

  it('compares places and splits breadcrumb paths', () => {
    expect(samePlace({ kind: 'folder', path: 'x' }, { kind: 'folder', path: 'x' })).toBe(true);
    expect(samePlace(doc('a.md'), doc('a.md', 'x'))).toBe(false);
    expect(pathSegments('docs/progress/issue-007-report.md')).toEqual([
      { name: 'docs', path: 'docs' }, { name: 'progress', path: 'docs/progress' }, { name: 'issue-007-report.md', path: 'docs/progress/issue-007-report.md' },
    ]);
  });
});

describe('toolbar ⇄ dock switching (stays until the very top)', () => {
  it('docks on scrolling down past the threshold and not before', () => {
    expect(nextDocked(false, 0, 40)).toBe(false);
    expect(nextDocked(false, 40, DOCK_THRESHOLD)).toBe(false); // the threshold itself is not "past" it
    expect(nextDocked(false, 40, DOCK_THRESHOLD + 1)).toBe(true);
    expect(nextDocked(false, 0, 900)).toBe(true); // jump (anchor / restore)
  });

  it('does NOT retract on scrolling up while below the top', () => {
    let docked = nextDocked(false, 0, 900);
    for (const [from, to] of [[900, 700], [700, 400], [400, 120], [120, 60], [60, 5]] as const) {
      docked = nextDocked(docked, from, to);
      expect(docked, `${from}→${to}`).toBe(true);
    }
  });

  it('retracts only at the very top (scrollTop within 0–4px)', () => {
    expect(nextDocked(true, 5, 4)).toBe(false);
    expect(nextDocked(true, 4, 0)).toBe(false);
    expect(nextDocked(true, 50, 5)).toBe(true);
    expect(nextDocked(true, 900, DOCK_TOP_TOLERANCE)).toBe(false);
  });

  it('docks again after returning to the top and scrolling down (down → partly up → top → down)', () => {
    let d = false;
    d = nextDocked(d, 0, 600);
    expect(d).toBe(true);
    d = nextDocked(d, 600, 250);
    expect(d).toBe(true);
    d = nextDocked(d, 250, 0);
    expect(d).toBe(false);
    d = nextDocked(d, 0, 300);
    expect(d).toBe(true);
  });

  it('jitter above the threshold does not dock, and upward movement while undocked does not dock', () => {
    expect(nextDocked(false, 120, 118)).toBe(false);
    expect(nextDocked(false, 300, 200)).toBe(false);
  });

  it('content change: short pages and the top always show the toolbar; a restored position keeps the state', () => {
    expect(dockAfterContentChange(true, 0, true)).toBe(false);
    expect(dockAfterContentChange(true, 300, false)).toBe(false); // not scrollable
    expect(dockAfterContentChange(true, 300, true)).toBe(true);
    expect(dockAfterContentChange(false, 300, true)).toBe(false); // the scroll event decides
  });
});
