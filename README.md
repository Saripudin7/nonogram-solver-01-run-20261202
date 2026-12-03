# Nonogram Solver — make.fun `nonogram-solver-01-run-20261202`

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/Saripudin7/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/Saripudin7/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram (paint-by-numbers) solver written from scratch in TypeScript for
Node 22, standard library only. One run answers all 10 instances of a set
(`node /bot/main.ts`, reads `/input/<id>/puzzle.txt`, writes
`/output/<id>/solution.txt`).

## How it works

- **Line solver by dynamic programming.** For each row/column, two DP
  tables (prefix/suffix feasibility over the block clues) decide for every
  cell whether it can be filled, can be empty, or is forced — without
  enumerating placements. A placement-counting DP (same tables, capped)
  measures how constrained a line is.
- **Worklist propagation.** Forced cells are applied row/column by row/column
  until fixpoint. Child search nodes only re-solve the lines that actually
  changed since their parent, so deep search stays cheap.
- **Deterministic DFS.** When propagation stalls, the search branches on the
  most constrained line (fewest consistent placements, MRV) and tries its
  placements in order, or on a single cell (filled first) when a line has
  too many placements to enumerate. Every decision is a pure function of
  the puzzle: no clock, no randomness, no network — two runs on the same
  set write byte-identical outputs.
- **Work-bounded, not time-bounded.** The search is limited by a node
  counter (per-puzzle budget by size, plus a global cap), never by the
  wall clock, so the run always finishes well inside the 60 s budget.
  Unsolved instances still get a well-formed grid (unknowns as `.`), so
  every instance counts as answered.

## Practice-set result

- **5/10 solved, score 500,000** (i001, i002, i003, i004, i006)
- House baseline `line-guess 1.0.0` on the same practice set: **2/10,
  score 200,000** — this entry beats it.
- Full practice run: **~9 s** of the 60 s wall budget.
- The line DP was verified against brute-force placement enumeration on
  242 random small lines (0 mismatches).

## Layout

- `main.ts` — the whole solver (entrypoint)
- `LICENSE` — MIT

## License

MIT — see [LICENSE](LICENSE).
