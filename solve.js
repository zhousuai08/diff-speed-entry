// solve.js — a faster drop-in for makefun-diff 1.0.0.
//
// run(input) returns exactly what makefun-diff 1.0.0's diffPatch returns for the
// same { old, new }: the same lines, the same Myers edit script (common prefix,
// then common suffix, then the greedy search that keeps the furthest point on each
// diagonal and takes the deletion when a deletion and an insertion reach one point),
// and the same patch text. Nothing here reads a clock, the environment or the
// network, and each case is answered alone: the line table is built fresh per case.
//
// Speed comes from three changes over the reference, none of which changes a
// result:
//   1. Lines are interned once per case: the same line string (its "\n" included)
//      gets one integer id, so every equality test in the search is an integer
//      compare on Int32Arrays instead of a string compare.
//   2. Myers's search keeps no path objects: it stores one flat Int32Array of V
//      rows (row d at d*d, diagonal k at d + k) and backtracks from it, so the
//      search is a tight loop of integer reads and writes with no allocation.
//   3. The patch is built by pushing the op and the line as separate pieces and
//      joining once, with no per-line string concatenation.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** Run kinds, as small integers. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/**
 * Intern one case's lines. A text is cut after every "\n" (the only separator; a
 * "\r" is part of its line); a last line with no "\n" is a line too, and the empty
 * text has no lines. The same line string gets the same id in both texts, so an
 * id compare is a line compare. Returns the two id arrays and the dictionary of
 * line strings. (A split-based variant was tried and measured slower, so the
 * indexOf loop stays.)
 */
function intern(oldText, newText) {
  const map = new Map();
  const dict = [];
  const ids = (text) => {
    const arr = [];
    let start = 0;
    for (;;) {
      const i = text.indexOf('\n', start);
      if (i === -1) break;
      const line = text.slice(start, i + 1);
      let id = map.get(line);
      if (id === undefined) {
        id = dict.length;
        map.set(line, id);
        dict.push(line);
      }
      arr.push(id);
      start = i + 1;
    }
    if (start < text.length) {
      const line = text.slice(start);
      let id = map.get(line);
      if (id === undefined) {
        id = dict.length;
        map.set(line, id);
        dict.push(line);
      }
      arr.push(id);
    }
    return arr;
  };
  return { a: Int32Array.from(ids(oldText)), b: Int32Array.from(ids(newText)), dict };
}

/**
 * The V table is one scratch buffer shared by every myersRuns call in this
 * process. ensureV(need) makes room for rows up to `need` (row d needs
 * (need + 1)^2 ints); it grows by 1,024 rows at a time and copies the rows
 * already written. A call rewrites every slot it reads before reading it, so
 * reusing the buffer changes no answer and no case reads another case's data.
 */
let V = null;
let VCap = 0;
function ensureV(need) {
  if (V !== null && VCap >= need) return V;
  let nc = VCap === 0 ? 5120 : VCap;
  while (nc < need) nc += 1024;
  const NV = new Int32Array((nc + 1) * (nc + 1));
  if (V !== null) NV.set(V.subarray(0, (VCap + 1) * (VCap + 1)));
  V = NV;
  VCap = nc;
  return V;
}

/**
 * The edit script's runs for two id arrays, [[kind, count], ...] in order.
 *
 * a and b are Int32Arrays with a sentinel past the end (a[N] = -1, b[M] = -2, ids
 * are >= 0), so the snake loop needs no bounds check: the sentinels never match
 * each other or any id. The search is makefun-diff's exactly: for d = 0, 1, 2, ...
 * and each diagonal k = x - y from -d to d in steps of 2, the furthest point a
 * path of d edits reaches on k is one old line past the (d-1)-point on k - 1 (a
 * deletion) or one new line past the (d-1)-point on k + 1 (an insertion), whichever
 * lies further into the old text, and the deletion when both reach one point; a
 * move past the end of either text is no candidate, and no edge diagonal is
 * pruned. From that point the path follows every run of equal lines as far as it
 * goes. The first path to reach both ends is the script.
 *
 * V is one flat Int32Array: row d starts at d*d and diagonal k sits at d + k, so
 * V[d][k] is flat[d*d + d + k] and holds the old lines consumed after the snake
 * (or -1 when no path reaches that diagonal). The table is one scratch buffer
 * reused across cases (see ensureV): every slot the search reads was written
 * earlier in the same call, so no case ever reads another case's values. The
 * scored sets draw 1,200 to 2,000 changed lines, so d stays near 4,000; the
 * starting capacity of 5,120 rows ((5121)^2 ints, about 105 MB) covers that
 * with room, and the table grows by 1,024 rows if a case ever needs more.
 */
function myersRuns(a, b, N, M) {
  ensureV(0);
  // Row d starts at d*d and diagonal k sits at d + k, so V[d][k] is
  // V[d*d + d + k].
  // d = 0: the snake from the first lines.
  let x = 0;
  let y = 0;
  while (a[x] === b[y]) {
    x++;
    y++;
  }
  V[0] = x;
  if (x === N && y === M) return x > 0 ? [[KEEP, x]] : [];

  const maxD = N + M;
  let D = -1;
  let kF = 0;
  // Only the diagonal k = N - M can reach both ends (x === N forces y === M),
  // so the termination check needs just that diagonal and x.
  const kf = N - M;
  let Vt = V;
  outer: for (let d = 1; d <= maxD; d++) {
    if (d > VCap) Vt = ensureV(d);
    const row = d * d;
    const prev = (d - 1) * (d - 1);
    const base = row + d;
    const pbase = prev + d;
    // Running pointers into the previous row's k - 1 and k + 1 slots and this
    // row's k slot (each steps by 2 as k does), so the loop does no index
    // arithmetic of its own.
    let pDel = pbase - d - 2;
    let pIns = pbase - d;
    let w = base - d;
    for (let k = -d; k <= d; k += 2, pDel += 2, pIns += 2, w += 2) {
      // The deletion's candidate: one old line past the (d-1)-point on k - 1, when
      // that path exists and the deletion stays inside the old text. The
      // insertion's: the (d-1)-point on k + 1 unchanged, when that path exists and
      // the insertion stays inside the new text (its new lines consumed are
      // v - (k + 1), and one more must fit).
      let xDel = -1;
      let xIns = -1;
      if (k > -d) {
        const v = Vt[pDel];
        if (v >= 0 && v < N) xDel = v + 1;
      }
      if (k < d) {
        const v = Vt[pIns];
        if (v >= 0 && v - k - 1 < M) xIns = v;
      }
      if (xDel < 0 && xIns < 0) {
        Vt[w] = -1;
        continue;
      }
      // Further into the old text wins; the deletion wins a tie.
      x = xDel >= xIns ? xDel : xIns;
      y = x - k;
      while (a[x] === b[y]) {
        x++;
        y++;
      }
      Vt[w] = x;
      if (k === kf && x === N) {
        D = d;
        kF = k;
        break outer;
      }
    }
  }
  if (D < 0) throw new Error('diff: the search ended without reaching both ends');

  // Backtrack from the first path to reach both ends. At each level the step is
  // recomputed from the stored V rows with the same rule the forward pass used,
  // so the path is the forward pass's own: the snake is the run of equal lines
  // from the step's landing point to this level's point, and the step itself is
  // the one deleted or inserted line before it. Runs are collected backwards and
  // reversed; same-kind runs next to each other merge.
  const runs = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  };
  let k = kF;
  x = V[D * D + D + kF];
  y = x - k;
  for (let d = D; d >= 1; d--) {
    const prev = (d - 1) * (d - 1);
    const pbase = prev + d;
    let vDel = -1;
    let vIns = -1;
    if (k > -d) vDel = V[pbase + k - 2];
    if (k < d) vIns = V[pbase + k];
    const canDel = vDel >= 0 && vDel < N;
    const canIns = vIns >= 0 && vIns - k - 1 < M;
    const xDel = canDel ? vDel + 1 : -1;
    const xIns = canIns ? vIns : -1;
    if (xDel >= xIns) {
      // A deletion: the step lands one old line past the (d-1)-point on k - 1.
      push(KEEP, x - (vDel + 1));
      push(DELETE, 1);
      x = vDel;
      y = vDel - (k - 1);
      k = k - 1;
    } else {
      // An insertion: the step lands on the (d-1)-point on k + 1.
      push(KEEP, x - vIns);
      push(INSERT, 1);
      x = vIns;
      y = vIns - (k + 1);
      k = k + 1;
    }
  }
  push(KEEP, x); // the d = 0 snake, from the first lines
  runs.reverse();
  return runs;
}

/** make.fun's own patch of input.old into input.new, as one string. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const { a, b, dict } = intern(input.old, input.new);
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  // The middle, copied with sentinels so the search stops at its ends exactly as
  // the reference's slices do (the suffix lines are equal in both, so a search
  // allowed past the middle would eat into them and could choose another script).
  const midN = n - prefix - suffix;
  const midM = m - prefix - suffix;
  const midA = new Int32Array(midN + 1);
  midA.set(a.subarray(prefix, n - suffix));
  midA[midN] = -1;
  const midB = new Int32Array(midM + 1);
  midB.set(b.subarray(prefix, m - suffix));
  midB[midM] = -2;
  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  runs.push(...myersRuns(midA, midB, midN, midM));
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: each a stretch of deletions and insertions between two kept
  // lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of runs) {
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) {
        const s = dict[a[at]];
        out.push('=', s);
        if (s.charCodeAt(s.length - 1) !== 10) out.push('\n%\n');
      }
      for (let i = 0; i < c.dels; i++) {
        const s = dict[a[c.o + i]];
        out.push('-', s);
        if (s.charCodeAt(s.length - 1) !== 10) out.push('\n%\n');
      }
      for (let i = 0; i < c.ins; i++) {
        const s = dict[b[c.p + i]];
        out.push('+', s);
        if (s.charCodeAt(s.length - 1) !== 10) out.push('\n%\n');
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      const s = dict[a[at]];
      out.push('=', s);
      if (s.charCodeAt(s.length - 1) !== 10) out.push('\n%\n');
    }
  }
  return out.join('');
}
