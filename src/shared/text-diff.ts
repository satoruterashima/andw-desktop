/**
 * Line diff of two texts (Myers, O(ND)). Pure data in, pure data out: it knows nothing about Git, files or the UI, so the same
 * engine serves Git versions, the current document and local snapshots. No dependency.
 *
 * Honest limits (docs/20): inputs and effort are bounded. When a limit is hit the result is `{ ok: false, reason }` — an incomplete diff is never
 * returned as if it were complete. The search yields to the event loop every few milliseconds, so a UI that awaits it stays responsive.
 */

export const DIFF_LIMITS = {
  /** Per version. */
  maxBytes: 2 * 1024 * 1024,
  /** Per version. */
  maxLines: 20_000,
  /** Maximum edit distance (added + removed lines) the search will explore; memory is about 4·D² bytes. */
  maxEdit: 2_500,
  /** Wall-clock budget of one diff. */
  timeMs: 2_000,
  /** Rows drawn at once; the rest is shown on request. */
  maxRenderRows: 2_000,
  /** Unchanged lines kept around each change. */
  context: 3,
} as const;

// ---- splitting -----------------------------------------------------------------------------------------------------------------------

export type EolStyle = 'none' | 'lf' | 'crlf' | 'cr' | 'mixed';

export interface SplitText {
  /** Lines WITHOUT their line terminator (so CRLF and LF files compare equal line by line). */
  lines: string[];
  eol: EolStyle;
  /** The text ends with a line terminator. */
  finalNewline: boolean;
  /** One character per line terminator, in order: `n` = LF, `w` = CRLF, `r` = lone CR. Two texts with the same lines have the same bytes only if this is equal too. */
  eols: string;
}

/** Splits on CRLF, LF and a lone CR. A trailing terminator does not create an extra empty line (it is reported as `finalNewline`). */
export function splitText(text: string): SplitText {
  if (text === '') return { lines: [], eol: 'none', finalNewline: false, eols: '' };
  const lines: string[] = [];
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  let start = 0;
  let eols = '';
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10) {
      lines.push(text.slice(start, i));
      lf++;
      eols += 'n';
      start = i + 1;
    } else if (c === 13) {
      lines.push(text.slice(start, i));
      if (text.charCodeAt(i + 1) === 10) {
        crlf++;
        eols += 'w';
        i++;
      } else {
        cr++;
        eols += 'r';
      }
      start = i + 1;
    }
  }
  const finalNewline = start === text.length;
  if (!finalNewline) lines.push(text.slice(start));
  const kinds = (crlf > 0 ? 1 : 0) + (lf > 0 ? 1 : 0) + (cr > 0 ? 1 : 0);
  const eol: EolStyle = kinds === 0 ? 'none' : kinds > 1 ? 'mixed' : crlf > 0 ? 'crlf' : lf > 0 ? 'lf' : 'cr';
  return { lines, eol, finalNewline, eols };
}

export const EOL_LABELS: Record<EolStyle, string> = { none: '改行なし', lf: 'LF', crlf: 'CRLF', cr: 'CR', mixed: '混在' };

/**
 * How the NEWLINES of two texts differ, in words (null = they do not). Newline codes are never part of a diff line, so this is reported next to
 * the diff instead of being counted as additions / removals.
 *  - `linesEqual`: every line is the same. Then the texts are byte-identical (BOM aside) only if the terminators are the same, in the same
 *    places — comparing the kind of newline in aggregate (`eol`) is not enough: "a\r\nb\n" and "a\nb\r\n" are both "mixed".
 *  - otherwise only a different newline style or a different final newline is worth a note (the terminator sequences differ anyway).
 */
export function newlineDifference(a: SplitText, b: SplitText, linesEqual: boolean): string | null {
  const parts: string[] = [];
  if (a.finalNewline !== b.finalNewline) parts.push('末尾の改行の有無');
  if (linesEqual) {
    const n = Math.min(a.eols.length, b.eols.length);
    if (a.eols.slice(0, n) !== b.eols.slice(0, n)) parts.push(a.eol !== b.eol ? `改行コード（${EOL_LABELS[a.eol]} → ${EOL_LABELS[b.eol]}）` : '改行の位置（CRLF・LF・CRの並び）');
  } else if (a.eol !== b.eol && a.eols.length > 0 && b.eols.length > 0) {
    parts.push(`改行コード（${EOL_LABELS[a.eol]} → ${EOL_LABELS[b.eol]}）`);
  }
  return parts.length > 0 ? parts.join('・') : null;
}

// ---- diff ------------------------------------------------------------------------------------------------------------------------------

/** A run of `n` consecutive lines that are equal / only in the new text / only in the old text. */
export interface DiffOp {
  t: 'eq' | 'add' | 'del';
  n: number;
}

export type DiffFailure = 'too-many-lines' | 'too-different' | 'timeout' | 'aborted';

export type DiffOutcome =
  | { ok: true; ops: DiffOp[]; added: number; removed: number; equal: number; identical: boolean }
  | { ok: false; reason: DiffFailure };

export interface DiffOptions {
  maxLines?: number;
  maxEdit?: number;
  timeMs?: number;
  signal?: AbortSignal;
  /** Test seams. */
  now?: () => number;
  yieldToUi?: () => Promise<void>;
  /** How long the search may run before it hands control back (default 8 ms). */
  sliceMs?: number;
}

const defaultNow = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const defaultYield = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function pushOp(ops: DiffOp[], t: DiffOp['t'], n: number): void {
  if (n <= 0) return;
  const last = ops[ops.length - 1];
  if (last && last.t === t) last.n += n;
  else ops.push({ t, n });
}

/**
 * Line diff of `a` (old) against `b` (new). Common leading / trailing lines are removed first, then Myers' greedy search finds a shortest
 * edit script. The result is a list of runs; `applyOps` and `toBlocks` turn it back into lines.
 */
export async function diffLines(a: readonly string[], b: readonly string[], options: DiffOptions = {}): Promise<DiffOutcome> {
  const maxLines = options.maxLines ?? DIFF_LIMITS.maxLines;
  const maxEdit = options.maxEdit ?? DIFF_LIMITS.maxEdit;
  const timeMs = options.timeMs ?? DIFF_LIMITS.timeMs;
  const now = options.now ?? defaultNow;
  const yieldToUi = options.yieldToUi ?? defaultYield;
  const sliceMs = options.sliceMs ?? 8;
  const signal = options.signal;
  if (a.length > maxLines || b.length > maxLines) return { ok: false, reason: 'too-many-lines' };
  if (signal?.aborted) return { ok: false, reason: 'aborted' };

  let prefix = 0;
  const shorter = Math.min(a.length, b.length);
  while (prefix < shorter && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < shorter - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  const N = midA.length;
  const M = midB.length;

  const middle: DiffOp[] = [];
  if (N === 0 || M === 0) {
    pushOp(middle, 'del', N);
    pushOp(middle, 'add', M);
  } else {
    // Lines become small integers: comparing numbers is much cheaper than comparing long strings.
    const ids = new Map<string, number>();
    const toId = (s: string): number => {
      let id = ids.get(s);
      if (id === undefined) {
        id = ids.size;
        ids.set(s, id);
      }
      return id;
    };
    const A = Int32Array.from(midA, toId);
    const B = Int32Array.from(midB, toId);

    const max = Math.min(N + M, maxEdit);
    const offset = max + 1;
    const V = new Int32Array(2 * max + 3);
    const trace: Int32Array[] = []; // trace[d] = V (indices -d-1 … d+1) before round d
    const started = now();
    let sliceStart = started;
    let found = -1;
    search: for (let d = 0; d <= max; d++) {
      trace.push(V.slice(offset - d - 1, offset + d + 2));
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && V[offset + k - 1]! < V[offset + k + 1]!) ? V[offset + k + 1]! : V[offset + k - 1]! + 1;
        let y = x - k;
        while (x < N && y < M && A[x] === B[y]) {
          x++;
          y++;
        }
        V[offset + k] = x;
        if (x >= N && y >= M) {
          found = d;
          break search;
        }
      }
      const t = now();
      if (t - started > timeMs) return { ok: false, reason: 'timeout' };
      if (t - sliceStart > sliceMs) {
        await yieldToUi();
        if (signal?.aborted) return { ok: false, reason: 'aborted' };
        sliceStart = now();
      }
    }
    if (found < 0) return { ok: false, reason: 'too-different' };

    // Walk the saved rounds backwards to recover the edit script.
    middle.push(...backtrack(trace, found, N, M));
  }

  const ops: DiffOp[] = [];
  pushOp(ops, 'eq', prefix);
  for (const op of middle) pushOp(ops, op.t, op.n);
  pushOp(ops, 'eq', suffix);
  let added = 0;
  let removed = 0;
  let equal = 0;
  for (const op of ops) {
    if (op.t === 'add') added += op.n;
    else if (op.t === 'del') removed += op.n;
    else equal += op.n;
  }
  return { ok: true, ops, added, removed, equal, identical: added === 0 && removed === 0 };
}

/** Recovers the runs (old → new order) from the saved search rounds. */
function backtrack(trace: Int32Array[], found: number, N: number, M: number): DiffOp[] {
  const rev: DiffOp[] = [];
  let x = N;
  let y = M;
  for (let d = found; d >= 0; d--) {
    const v = trace[d]!;
    const at = (k: number): number => v[k + d + 1]!;
    if (d === 0) {
      // only the initial diagonal remains: x === y here
      pushOp(rev, 'eq', x);
      break;
    }
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    // diagonal (equal) moves after the single edit of round d
    const midX = prevK === k + 1 ? prevX : prevX + 1;
    pushOp(rev, 'eq', x - midX);
    pushOp(rev, prevK === k + 1 ? 'add' : 'del', 1);
    x = prevX;
    y = prevY;
  }
  rev.reverse();
  const out: DiffOp[] = [];
  for (const op of rev) pushOp(out, op.t, op.n);
  return out;
}

/** Applies the runs to `a` and returns what they produce plus whether they are consistent with `a` and `b` (test / safety helper). */
export function opsAreConsistent(a: readonly string[], b: readonly string[], ops: readonly DiffOp[]): boolean {
  let i = 0;
  let j = 0;
  for (const op of ops) {
    for (let n = 0; n < op.n; n++) {
      if (op.t === 'eq') {
        if (i >= a.length || j >= b.length || a[i] !== b[j]) return false;
        i++;
        j++;
      } else if (op.t === 'del') {
        if (i >= a.length) return false;
        i++;
      } else {
        if (j >= b.length) return false;
        j++;
      }
    }
  }
  return i === a.length && j === b.length;
}

// ---- rows for display -----------------------------------------------------------------------------------------------------------------

export interface DiffRow {
  kind: 'eq' | 'add' | 'del';
  /** 1-based line number in the old text (null for an added line). */
  oldNo: number | null;
  /** 1-based line number in the new text (null for a removed line). */
  newNo: number | null;
  text: string;
}

export type DiffBlock =
  | { type: 'rows'; rows: DiffRow[] }
  /** `count` unchanged lines that are not shown; `oldStart` / `newStart` are 0-based indexes of the first one. */
  | { type: 'gap'; count: number; oldStart: number; newStart: number };

/** Rows of an unchanged stretch (used to expand a gap). */
export function rowsOfGap(gap: Extract<DiffBlock, { type: 'gap' }>, a: readonly string[]): DiffRow[] {
  return Array.from({ length: gap.count }, (_, i) => ({ kind: 'eq' as const, oldNo: gap.oldStart + i + 1, newNo: gap.newStart + i + 1, text: a[gap.oldStart + i] ?? '' }));
}

/**
 * Changed lines with `context` unchanged lines around them; longer unchanged stretches become `gap` blocks. All text is returned as plain strings —
 * the UI renders it as text, never as Markdown / HTML.
 */
export function toBlocks(ops: readonly DiffOp[], a: readonly string[], b: readonly string[], context: number = DIFF_LIMITS.context): DiffBlock[] {
  const blocks: DiffBlock[] = [];
  let rows: DiffRow[] = [];
  const flush = () => {
    if (rows.length > 0) blocks.push({ type: 'rows', rows });
    rows = [];
  };
  let i = 0; // index into a
  let j = 0; // index into b
  ops.forEach((op, index) => {
    if (op.t === 'eq') {
      const first = index === 0;
      const last = index === ops.length - 1;
      const head = first ? 0 : context; // lines kept after the previous change
      const tail = last ? 0 : context; // lines kept before the next change
      if (op.n <= head + tail) {
        for (let n = 0; n < op.n; n++) rows.push({ kind: 'eq', oldNo: i + n + 1, newNo: j + n + 1, text: a[i + n] ?? '' });
      } else {
        for (let n = 0; n < head; n++) rows.push({ kind: 'eq', oldNo: i + n + 1, newNo: j + n + 1, text: a[i + n] ?? '' });
        flush();
        blocks.push({ type: 'gap', count: op.n - head - tail, oldStart: i + head, newStart: j + head });
        for (let n = op.n - tail; n < op.n; n++) rows.push({ kind: 'eq', oldNo: i + n + 1, newNo: j + n + 1, text: a[i + n] ?? '' });
      }
      i += op.n;
      j += op.n;
    } else if (op.t === 'del') {
      for (let n = 0; n < op.n; n++) rows.push({ kind: 'del', oldNo: i + n + 1, newNo: null, text: a[i + n] ?? '' });
      i += op.n;
    } else {
      for (let n = 0; n < op.n; n++) rows.push({ kind: 'add', oldNo: null, newNo: j + n + 1, text: b[j + n] ?? '' });
      j += op.n;
    }
  });
  flush();
  return blocks;
}

export type RenderItem = { type: 'row'; row: DiffRow } | { type: 'gap'; /** Position among the gaps of the diff (stable while expanding). */ index: number; count: number };

export interface RenderPlan {
  items: RenderItem[];
  /** Rows that exist (blocks' rows plus the rows of expanded gaps). */
  total: number;
  /** Rows in `items`. */
  drawn: number;
}

/**
 * What to put on screen: at most `limit` rows, never the whole file at once. The collapsed-gap controls are NOT part of the row budget: a gap is
 * shown whenever every row before it is shown, so a gap that follows exactly `limit` rows is still reachable. Once a row had
 * to be left out, nothing after it is shown until the user asks for more rows. Expanded gaps contribute their rows to the same budget.
 */
export function planRows(blocks: readonly DiffBlock[], a: readonly string[], expanded: ReadonlySet<number>, limit: number): RenderPlan {
  const items: RenderItem[] = [];
  let total = 0;
  let drawn = 0;
  let truncated = false;
  let gapIndex = 0;
  const addRows = (rows: readonly DiffRow[]) => {
    total += rows.length;
    for (const row of rows) {
      if (!truncated && drawn < limit) {
        items.push({ type: 'row', row });
        drawn++;
      } else {
        truncated = true;
      }
    }
  };
  for (const block of blocks) {
    if (block.type === 'rows') {
      addRows(block.rows);
    } else {
      const index = gapIndex++;
      if (expanded.has(index)) addRows(rowsOfGap(block, a));
      else if (!truncated) items.push({ type: 'gap', index, count: block.count });
    }
  }
  return { items, total, drawn };
}
