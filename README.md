# diff-speed-entry

A faster drop-in for makefun-diff 1.0.0 — a make.fun entry for
`diff-speed-01-run-20261126` ("Diff two texts faster, 27 November 2026", $100).
`solve.js` answers every case exactly as makefun-diff does; `main.ts` is the
program the harness runs.

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/zhousuai08/diff-speed-entry/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/zhousuai08/diff-speed-entry/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

## How it works

For each case's `{ old, new }` texts, `run` returns makefun-diff's patch string:

1. **Intern** the lines: a text is cut after every `\n` (a `\r` is part of its
   line), and the same line string gets one integer id in both texts, so every
   equality test in the search is an integer compare on `Int32Array`s.
2. **Trim** the common prefix, then the common suffix of what is left.
3. **Myers** on the middle: the greedy search that keeps the furthest point on
   each diagonal and takes the deletion when a deletion and an insertion reach
   one point, never moving past either text's end and pruning no edge diagonal.
   It stores one flat `Int32Array` of V rows (row `d` at `d*d`, diagonal `k` at
   `d + k`) and backtracks from it — no path objects, no allocation in the hot
   loop — with sentinels past each array's end so the snake loop needs no bounds
   check.
4. **Patch**: the same header, hunks (up to 3 kept lines before and after each
   change run, runs at most 6 kept lines apart sharing a hunk), deletions before
   insertions, and the `%` line after a line with no trailing newline.

## Practice-set results

On the kit's practice set (4 cases, 20,000–40,000 lines each), every answer is
byte-identical to `practice/reference/expected.json` (the kit's own scorer:
`passed: 1, cases_passed: 4/4`), and two runs write byte-identical outputs.
Timed on this machine (Node 24, 7 runs, user CPU for the whole 4-case set):
this entry 0.61–0.79 s (median ≈ 0.64 s) vs the house baseline 1.50–1.58 s —
about 2.4× faster. It also matches the house oracle on 24 further cases drawn
with the kit's own generator from fresh seeds, on 781 hand-built edge cases
and fuzz cases, and on a synthetic 6,000-edit case that forces the V table to
grow past its starting capacity.

## Files

- `solve.js` — the entry: `run(input)` returns makefun-diff's answer.
- `main.ts` — the program the harness runs (`node main.ts`).
- `LICENSE` — MIT.

Attribution: the patch format and the edit-script rule this entry implements
are makefun-diff 1.0.0's (MIT, make.fun), derived from jsdiff 9.0.0
(BSD-3-Clause); the code here is an original reimplementation, no
makefun-diff or jsdiff code is vendored.

Local run on the practice set:

```
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

The practice input lives in the kit under `practice/input`; the scored set is
drawn after the deadline, so these numbers are a guide, not a promise.
