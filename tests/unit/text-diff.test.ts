/**
 * The line diff engine (pure). Known results, a property check against a brute-force LCS, limits, EOL handling and display rows.
 */
import { describe, expect, it } from 'vitest';
import { DIFF_LIMITS, diffLines, newlineDifference, opsAreConsistent, planRows, rowsOfGap, splitText, toBlocks, type DiffOp, type RenderPlan } from '../../src/shared/text-diff';

const lines = (s: string): string[] => splitText(s).lines;
const run = async (a: string, b: string, o = {}) => diffLines(lines(a), lines(b), o);
const okOps = async (a: string, b: string): Promise<DiffOp[]> => {
  const r = await run(a, b);
  if (!r.ok) throw new Error(`diff failed: ${r.reason}`);
  return r.ops;
};

/** Reference: length of a longest common subsequence (O(nm) DP). A minimal edit script has N + M - 2·LCS edits. */
function lcs(a: string[], b: string[]): number {
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i]![j] = a[i - 1] === b[j - 1] ? dp[i - 1]![j - 1]! + 1 : Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!);
  return dp[a.length]![b.length]!;
}
/** Small deterministic PRNG so a failure can be reproduced from the seed. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('splitText', () => {
  it.each([
    ['', [], 'none', false],
    ['a', ['a'], 'none', false],
    ['a\n', ['a'], 'lf', true],
    ['a\nb', ['a', 'b'], 'lf', false],
    ['a\r\nb\r\n', ['a', 'b'], 'crlf', true],
    ['a\rb', ['a', 'b'], 'cr', false],
    ['a\r\nb\nc', ['a', 'b', 'c'], 'mixed', false],
    ['\n', [''], 'lf', true],
    ['\n\n', ['', ''], 'lf', true],
    ['a\n\nb', ['a', '', 'b'], 'lf', false],
    ['日本語\n🎉 emoji\n', ['日本語', '🎉 emoji'], 'lf', true],
  ] as const)('%j', (text, want, eol, finalNewline) => {
    const s = splitText(text);
    expect(s.lines).toEqual(want);
    expect(s.eol).toBe(eol);
    expect(s.finalNewline).toBe(finalNewline);
  });
});

describe('diffLines: known results', () => {
  it('identical, empty and one-sided inputs', async () => {
    expect(await run('a\nb\n', 'a\nb\n')).toMatchObject({ ok: true, identical: true, added: 0, removed: 0, equal: 2 });
    expect(await run('', '')).toMatchObject({ ok: true, identical: true, equal: 0 });
    expect(await okOps('', 'a\nb\n')).toEqual([{ t: 'add', n: 2 }]);
    expect(await okOps('a\nb\n', '')).toEqual([{ t: 'del', n: 2 }]);
  });

  it('classic examples', async () => {
    expect(await okOps('a\nb\nc\n', 'a\nx\nc\n')).toEqual([{ t: 'eq', n: 1 }, { t: 'del', n: 1 }, { t: 'add', n: 1 }, { t: 'eq', n: 1 }]);
    expect(await okOps('a\nb\nc\n', 'a\nb\nc\nd\n')).toEqual([{ t: 'eq', n: 3 }, { t: 'add', n: 1 }]);
    expect(await okOps('x\na\nb\n', 'a\nb\n')).toEqual([{ t: 'del', n: 1 }, { t: 'eq', n: 2 }]);
    const r = await run('A\nB\nC\nA\nB\nB\nA\n', 'C\nB\nA\nB\nA\nC\n'); // the example of Myers' paper: shortest script has 5 edits
    expect(r).toMatchObject({ ok: true });
    if (r.ok) expect(r.added + r.removed).toBe(5);
  });

  it('a moved block is a removal plus an addition (this is a line diff, not a move detector)', async () => {
    const r = await run('a\nb\nc\nd\n', 'c\nd\na\nb\n');
    expect(r.ok && r.added + r.removed).toBe(4);
  });

  it('long unchanged stretches stay cheap (prefix / suffix trimming)', async () => {
    const big = Array.from({ length: 20_000 }, (_, i) => `line ${i}`);
    const changed = [...big];
    changed[10_000] = 'CHANGED';
    const r = await diffLines(big, changed);
    expect(r).toMatchObject({ ok: true, added: 1, removed: 1, equal: 19_999 });
  });

  it('repeated lines, blank lines, whitespace-only differences and Unicode', async () => {
    expect(await okOps('a\n\n\nb\n', 'a\n\nb\n')).toEqual([{ t: 'eq', n: 2 }, { t: 'del', n: 1 }, { t: 'eq', n: 1 }]);
    const ws = await run('x \ny\n', 'x\ny\n'); // trailing space is a change
    expect(ws).toMatchObject({ ok: true, added: 1, removed: 1 });
    expect(await run('日本語の行\n同じ\n', '日本語の行\n違う\n')).toMatchObject({ ok: true, added: 1, removed: 1, equal: 1 });
    expect(await run('😀\n', '😃\n')).toMatchObject({ ok: true, added: 1, removed: 1 });
  });

  it('CRLF and LF compare equal line by line; a final-newline difference is not a line difference', async () => {
    expect(await run('a\r\nb\r\n', 'a\nb\n')).toMatchObject({ ok: true, identical: true });
    expect(await run('a\nb', 'a\nb\n')).toMatchObject({ ok: true, identical: true });
    expect(splitText('a\nb').finalNewline).not.toBe(splitText('a\nb\n').finalNewline); // reported separately
    expect(splitText('a\r\nb\r\n').eol).not.toBe(splitText('a\nb\n').eol);
  });

  it('very long lines are fine', async () => {
    const long = 'あ'.repeat(200_000);
    expect(await diffLines([long, 'x'], [long + 'い', 'x'])).toMatchObject({ ok: true, added: 1, removed: 1, equal: 1 });
  });
});

describe('diffLines: properties against a brute-force reference', () => {
  it('on 400 random small inputs the script is consistent and minimal (N + M − 2·LCS edits)', async () => {
    const rand = rng(20260101);
    for (let n = 0; n < 400; n++) {
      const alphabet = 1 + Math.floor(rand() * 5);
      const mk = () => Array.from({ length: Math.floor(rand() * 14) }, () => `l${Math.floor(rand() * alphabet)}`);
      const a = mk();
      const b = mk();
      const r = await diffLines(a, b);
      if (!r.ok) throw new Error(`seed case ${n}: ${r.reason}`);
      expect(opsAreConsistent(a, b, r.ops), `case ${n}: ${JSON.stringify([a, b])}`).toBe(true);
      expect(r.added + r.removed, `case ${n} minimal: ${JSON.stringify([a, b])}`).toBe(a.length + b.length - 2 * lcs(a, b));
      expect(r.equal).toBe(lcs(a, b));
    }
  });

  it('mutating a file a few times: the script is consistent and found quickly', async () => {
    const rand = rng(7);
    const base = Array.from({ length: 3_000 }, (_, i) => `row ${i % 700}`);
    for (let n = 0; n < 20; n++) {
      const b = [...base];
      for (let m = 0; m < 25; m++) {
        const at = Math.floor(rand() * b.length);
        const kind = Math.floor(rand() * 3);
        if (kind === 0) b.splice(at, 1);
        else if (kind === 1) b.splice(at, 0, `new ${Math.floor(rand() * 1000)}`);
        else b[at] = `edited ${Math.floor(rand() * 1000)}`;
      }
      const r = await diffLines(base, b);
      expect(r.ok).toBe(true);
      if (r.ok) expect(opsAreConsistent(base, b, r.ops)).toBe(true);
    }
  });

  it('opsAreConsistent rejects scripts that do not match the inputs', () => {
    expect(opsAreConsistent(['a'], ['a'], [{ t: 'eq', n: 1 }])).toBe(true);
    expect(opsAreConsistent(['a'], ['b'], [{ t: 'eq', n: 1 }])).toBe(false);
    expect(opsAreConsistent(['a', 'b'], ['a'], [{ t: 'eq', n: 1 }])).toBe(false); // does not consume all of a
    expect(opsAreConsistent(['a'], ['a'], [{ t: 'eq', n: 2 }])).toBe(false);
  });
});

describe('diffLines: limits are explicit failures, never a partial result', () => {
  it('too many lines in either input', async () => {
    const many = Array.from({ length: DIFF_LIMITS.maxLines + 1 }, (_, i) => `l${i}`);
    expect(await diffLines(many, [])).toEqual({ ok: false, reason: 'too-many-lines' });
    expect(await diffLines([], many)).toEqual({ ok: false, reason: 'too-many-lines' });
    const exactly = Array.from({ length: DIFF_LIMITS.maxLines }, (_, i) => `l${i}`);
    expect((await diffLines(exactly, [])).ok).toBe(true);
  });

  it('too different: the edit distance cap is honoured', async () => {
    const a = Array.from({ length: 300 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 300 }, (_, i) => `b${i}`);
    expect(await diffLines(a, b, { maxEdit: 100 })).toEqual({ ok: false, reason: 'too-different' });
    expect((await diffLines(a, b, { maxEdit: 600 })).ok).toBe(true);
  });

  it('the default cap makes two completely different 20,000-line files a clear failure (not a hang)', async () => {
    const a = Array.from({ length: 20_000 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 20_000 }, (_, i) => `b${i}`);
    const started = Date.now();
    const r = await diffLines(a, b);
    expect(r).toEqual({ ok: false, reason: expect.stringMatching(/^(too-different|timeout)$/) });
    expect(Date.now() - started).toBeLessThan(DIFF_LIMITS.timeMs + 1500);
  }, 15_000);

  it('the time budget is enforced (clock injected)', async () => {
    let t = 0;
    const a = Array.from({ length: 50 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 50 }, (_, i) => `b${i}`);
    const r = await diffLines(a, b, { now: () => (t += 100), timeMs: 250, yieldToUi: async () => undefined });
    expect(r).toEqual({ ok: false, reason: 'timeout' });
  });

  it('aborting stops the search', async () => {
    const c = new AbortController();
    const a = Array.from({ length: 3000 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 3000 }, (_, i) => `b${i}`);
    let yields = 0;
    const r = await diffLines(a, b, { signal: c.signal, sliceMs: 0, now: (() => { let t = 0; return () => (t += 1); })(), yieldToUi: async () => { if (++yields === 3) c.abort(); }, maxEdit: 5000, timeMs: 1e9 });
    expect(r).toEqual({ ok: false, reason: 'aborted' });
    expect(await diffLines(['a'], ['b'], { signal: AbortSignal.abort() })).toEqual({ ok: false, reason: 'aborted' });
  });

  it('it hands control back regularly (the UI stays responsive)', async () => {
    let yields = 0;
    let t = 0;
    const a = Array.from({ length: 400 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 400 }, (_, i) => `b${i}`);
    await diffLines(a, b, { now: () => (t += 3), sliceMs: 8, timeMs: 1e9, maxEdit: 2000, yieldToUi: async () => void yields++ });
    expect(yields).toBeGreaterThan(10);
  });
});

describe('toBlocks / rowsOfGap', () => {
  const sample = async (a: string, b: string) => {
    const A = lines(a);
    const B = lines(b);
    const r = await diffLines(A, B);
    if (!r.ok) throw new Error(r.reason);
    return { A, B, blocks: toBlocks(r.ops, A, B) };
  };

  it('shows each change with 3 lines of context, numbers both sides, and collapses long unchanged stretches', async () => {
    const a = Array.from({ length: 30 }, (_, i) => `l${i + 1}`).join('\n') + '\n';
    const b = a.replace('l15\n', 'CHANGED\n');
    const { A, blocks } = await sample(a, b);
    expect(blocks.map((x) => x.type)).toEqual(['gap', 'rows', 'gap']);
    const rows = blocks.find((x) => x.type === 'rows')!;
    if (rows.type !== 'rows') throw new Error('x');
    expect(rows.rows.map((r) => `${r.kind}:${r.oldNo ?? '-'}:${r.newNo ?? '-'}:${r.text}`)).toEqual([
      'eq:12:12:l12', 'eq:13:13:l13', 'eq:14:14:l14', 'del:15:-:l15', 'add:-:15:CHANGED', 'eq:16:16:l16', 'eq:17:17:l17', 'eq:18:18:l18',
    ]);
    const gaps = blocks.filter((x) => x.type === 'gap');
    expect(gaps.map((g) => (g.type === 'gap' ? g.count : 0))).toEqual([11, 12]); // lines 1-11 and 19-30
    const first = gaps[0]!;
    if (first.type !== 'gap') throw new Error('x');
    expect(rowsOfGap(first, A).map((r) => r.text)).toEqual(Array.from({ length: 11 }, (_, i) => `l${i + 1}`));
  });

  it('adjacent changes merge into one block; identical texts have no blocks to show but one big gap', async () => {
    const { blocks } = await sample('a\nb\nc\nd\ne\n', 'a\nX\nc\nY\ne\n');
    expect(blocks).toHaveLength(1);
    const same = await sample('a\nb\nc\nd\ne\nf\ng\nh\n', 'a\nb\nc\nd\ne\nf\ng\nh\n');
    expect(same.blocks).toEqual([{ type: 'gap', count: 8, oldStart: 0, newStart: 0 }]);
  });

  it('whole-file additions and removals and the text stays a plain string', async () => {
    const added = await sample('', '<script>alert(1)</script>\n**bold**\n');
    expect(added.blocks).toHaveLength(1);
    const b0 = added.blocks[0]!;
    if (b0.type !== 'rows') throw new Error('x');
    expect(b0.rows.map((r) => [r.kind, r.text])).toEqual([['add', '<script>alert(1)</script>'], ['add', '**bold**']]);
  });
});

describe('splitText: terminator sequence', () => {
  it.each([
    ['a\r\nb\n', 'wn'],
    ['a\nb\r\n', 'nw'],
    ['a\nb\n', 'nn'],
    ['a\rb\r', 'rr'],
    ['a\nb', 'n'],
    ['x', ''],
    ['', ''],
    ['\r\n\r\n', 'ww'],
    ['a\r\r\nb', 'rw'],
  ])('%j → %j', (text, eols) => {
    expect(splitText(text).eols).toBe(eols);
  });
});

describe('newlineDifference', () => {
  const nd = (a: string, b: string, linesEqual = true) => newlineDifference(splitText(a), splitText(b), linesEqual);

  it('byte-identical newlines → null (the only case that may be called identical)', () => {
    for (const t of ['', 'x', 'a\n', 'a\r\nb\n', 'a\rb', 'a\r\nb\nc\r']) expect(nd(t, t)).toBeNull();
  });
  it('a reported case: both "mixed", newlines in different places', () => {
    const a = splitText('a\r\nb\n');
    const b = splitText('a\nb\r\n');
    expect(a.eol).toBe('mixed');
    expect(b.eol).toBe('mixed');
    expect(a.lines).toEqual(b.lines);
    expect(a.finalNewline).toBe(b.finalNewline);
    expect(nd('a\r\nb\n', 'a\nb\r\n')).toContain('改行の位置');
  });
  it.each([
    ['a\nb\n', 'a\r\nb\r\n', '改行コード（LF → CRLF）'],
    ['a\r\nb\r\n', 'a\rb\r', '改行コード（CRLF → CR）'],
    ['a\nb\n', 'a\nb', '末尾の改行の有無'],
    ['a\n', 'a', '末尾の改行の有無'],
    ['a\nb', 'a\r\nb\r\n', '改行コード（LF → CRLF）'],
    ['a\nb\r\nc\r', 'a\r\nb\nc\r', '改行の位置'],
  ])('%j vs %j', (a, b, expected) => {
    expect(nd(a, b)).toContain(expected);
  });
  it('when lines differ, only a different style or final newline is noted (the terminator sequences differ anyway)', () => {
    expect(nd('a\nb\n', 'a\nB\n', false)).toBeNull();
    expect(nd('a\r\nb\r\n', 'a\nB\n', false)).toContain('改行コード（CRLF → LF）');
    expect(nd('a\nb\n', 'a\nB', false)).toContain('末尾の改行の有無');
    expect(nd('x', 'y', false)).toBeNull();
  });
});

describe('planRows: the collapsed-gap controls are not part of the row budget', () => {
  const build = async (oldLines: string[], newLines: string[]) => {
    const r = await diffLines(oldLines, newLines);
    if (!r.ok) throw new Error(r.reason);
    return { A: oldLines, blocks: toBlocks(r.ops, oldLines, newLines) };
  };
  /** old = 100 unchanged lines; new = `added` lines in front of them → [rows: added + 3 context] [gap: 97]. */
  const front = (added: number) => {
    const old = Array.from({ length: 100 }, (_, i) => `old ${i + 1}`);
    return build(old, [...Array.from({ length: added }, (_, i) => `new ${i + 1}`), ...old]);
  };
  const gapsOf = (p: RenderPlan) => p.items.filter((i) => i.type === 'gap');

  it('a reported case: 1,997 added + 3 context rows = exactly the limit → the trailing gap is still offered', async () => {
    const { A, blocks } = await front(1997);
    const plan = planRows(blocks, A, new Set(), 2000);
    expect(plan.drawn).toBe(2000);
    expect(plan.total).toBe(2000);
    expect(gapsOf(plan)).toEqual([{ type: 'gap', index: 0, count: 97 }]); // before the fix: no gap item, nothing to click
    // expanding it keeps the budget: 2,000 rows drawn, 2,097 exist, nothing is lost
    const opened = planRows(blocks, A, new Set([0]), 2000);
    expect([opened.drawn, opened.total, gapsOf(opened).length]).toEqual([2000, 2097, 0]);
    const rest = planRows(blocks, A, new Set([0]), 4000);
    expect([rest.drawn, rest.total]).toEqual([2097, 2097]);
  });

  it.each([
    [1995, 1998, false], // rows 1,998 < 2,000: everything fits, the gap is shown
    [1996, 1999, false],
    [1997, 2000, false], // exactly the limit: the gap is shown
    [1998, 2001, true], // one row too many: truncated before the gap → the gap waits for "more"
    [1999, 2002, true],
  ])('%i added lines (%i rows before the gap): gap shown at limit 2,000 = %s', async (added, rowsBefore, hidden) => {
    const { A, blocks } = await front(added);
    const plan = planRows(blocks, A, new Set(), 2000);
    expect(plan.total).toBe(rowsBefore);
    expect(plan.drawn).toBe(Math.min(2000, rowsBefore));
    expect(gapsOf(plan).length).toBe(hidden ? 0 : 1);
    // after "more rows" the gap is there and reachable
    const more = planRows(blocks, A, new Set(), 4000);
    expect(gapsOf(more).length).toBe(1);
  });

  it('leading gap, several gaps and a trailing gap each get a control (budget not exhausted) and keep their order', async () => {
    const old = Array.from({ length: 300 }, (_, i) => `l${i + 1}`);
    const fresh = [...old];
    fresh[49] = 'A';
    fresh[149] = 'B';
    fresh[249] = 'C';
    const { A, blocks } = await build(old, fresh);
    const plan = planRows(blocks, A, new Set(), 2000);
    expect(plan.items.map((i) => (i.type === 'gap' ? `gap${i.index}:${i.count}` : i.row.kind))[0]).toBe('gap0:46');
    expect(gapsOf(plan).map((g) => (g.type === 'gap' ? [g.index, g.count] : null))).toEqual([[0, 46], [1, 93], [2, 93], [3, 47]]);
    expect(plan.items.at(-1)).toEqual({ type: 'gap', index: 3, count: 47 });
  });

  it('simulating a user who keeps pressing "show more" and every gap: each line appears exactly once, in order, and the row budget is never exceeded per step', async () => {
    const rand = (() => { let s = 99; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32); })();
    for (let round = 0; round < 6; round++) {
      const old = Array.from({ length: 400 }, (_, i) => `o${i}`);
      const fresh: string[] = [];
      for (const line of old) {
        if (rand() < 0.04) fresh.push(`ins${fresh.length}`, `ins${fresh.length}b`);
        if (rand() > 0.03) fresh.push(line);
      }
      const { A, blocks } = await build(old, fresh);
      const limit = 17; // small so that truncation happens often
      let expanded = new Set<number>();
      let max = limit;
      for (let step = 0; step < 400; step++) {
        const plan = planRows(blocks, A, expanded, max);
        expect(plan.drawn).toBeLessThanOrEqual(max);
        const keys = plan.items.filter((i) => i.type === 'row').map((i) => (i.type === 'row' ? `${i.row.oldNo}|${i.row.newNo}|${i.row.kind}` : ''));
        expect(new Set(keys).size).toBe(keys.length);
        const gap = plan.items.find((i) => i.type === 'gap');
        if (gap && gap.type === 'gap') { expanded = new Set(expanded).add(gap.index); continue; }
        if (plan.drawn < plan.total) { max += limit; continue; }
        // nothing left to open: everything is on screen
        const nums = plan.items.map((i) => (i.type === 'row' ? i.row : null)).filter(Boolean) as Array<{ oldNo: number | null; newNo: number | null }>;
        expect(nums.length).toBe(plan.total);
        expect(plan.items.some((i) => i.type === 'gap')).toBe(false);
        expect(nums.filter((r) => r.oldNo !== null).map((r) => r.oldNo)).toEqual(Array.from({ length: old.length }, (_, i) => i + 1));
        expect(nums.filter((r) => r.newNo !== null).map((r) => r.newNo)).toEqual(Array.from({ length: fresh.length }, (_, i) => i + 1));
        break;
      }
    }
  });

  it('identical texts: one gap, no rows', async () => {
    const { A, blocks } = await build(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    const plan = planRows(blocks, A, new Set(), 2000);
    expect([plan.drawn, plan.total, gapsOf(plan).length]).toEqual([0, 0, 1]);
  });
});
