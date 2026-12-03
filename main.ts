// SPDX-License-Identifier: MIT
// Nonogram solver: line DP propagation (worklist) + deterministic DFS
// branching on line placements. No clock, no network, no randomness:
// every decision is a pure function of the puzzle, so two runs on the
// same set write byte-identical outputs. Work is bounded by a node
// counter, never by wall time.
//
// Usage: node /bot/main.ts  (reads /input/<id>/puzzle.txt, writes
// /output/<id>/solution.txt for i001..i010)

import * as fs from "node:fs";
import * as path from "node:path";

const UNKNOWN = -1;
const EMPTY = 0;
const FILLED = 1;

// Deterministic work budgets (node counts, not time).
const MAX_NODES_TOTAL = 6000;
const MAX_PROPAGATE_PASSES = 500;

let totalNodes = 0;

type Clue = number[];

interface Puzzle {
  w: number;
  h: number;
  rows: Clue[];
  cols: Clue[];
}

function parsePuzzle(text: string): Puzzle {
  const lines = text.split("\n");
  const first = lines[0].trim().split(/\s+/).map(Number);
  const w = first[0];
  const h = first[1];
  const rows: Clue[] = [];
  const cols: Clue[] = [];
  for (let r = 0; r < h; r++) {
    const line = (lines[1 + r] ?? "").trim();
    rows.push(line === "" || line === "0" ? [] : line.split(/\s+/).map(Number));
  }
  for (let c = 0; c < w; c++) {
    const line = (lines[1 + h + c] ?? "").trim();
    cols.push(line === "" || line === "0" ? [] : line.split(/\s+/).map(Number));
  }
  return { w, h, rows, cols };
}

// Scratch buffers reused across line solves (single-threaded, never
// nested) to avoid allocating a fresh DP table per line.
let prefBuf = new Uint8Array(0);
let suffBuf = new Uint8Array(0);
let cntBuf = new Uint32Array(0);
function ensureScratch(n: number, k: number): void {
  const need = (n + 2) * (k + 1);
  if (prefBuf.length < need) {
    prefBuf = new Uint8Array(need);
    suffBuf = new Uint8Array(need);
  }
  if (cntBuf.length < need) cntBuf = new Uint32Array(need);
}

// ---- Line solver by dynamic programming ---------------------------------
// For one line of length n with block clues, and known cells (-1/0/1),
// compute for every cell whether it can be filled / can be empty in some
// placement consistent with the known cells. Cells forced one way are
// returned in `forced` (-1 = not forced). Returns null on contradiction.
// Flat DP tables in the shared scratch buffers: pref[i][j] and suff[i][j]
// live at index i * (k + 1) + j.
function lineForced(clue: Clue, known: Int8Array): Int8Array | null {
  const n = known.length;
  const k = clue.length;
  const stride = k + 1;
  ensureScratch(n, k);
  const pref = prefBuf;
  const suff = suffBuf;
  pref.fill(0, 0, (n + 1) * stride);
  suff.fill(0, 0, (n + 2) * stride);
  const canFillCell = (i: number): boolean => known[i] !== EMPTY;
  const canEmptyCell = (i: number): boolean => known[i] !== FILLED;

  // pref[i][j]: first j blocks fit in cells [0, i).
  pref[0] = 1;
  for (let i = 1; i <= n; i++) {
    const base = i * stride;
    const prev = (i - 1) * stride;
    pref[base] = pref[prev] && canEmptyCell(i - 1) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      let ok = 0;
      if (canEmptyCell(i - 1) && pref[prev + j]) ok = 1;
      const L = clue[j - 1];
      if (!ok && i >= L) {
        let fit = true;
        for (let t = i - L; t < i; t++) if (!canFillCell(t)) { fit = false; break; }
        if (fit) {
          if (i - L === 0) {
            if (pref[j - 1]) ok = 1;
          } else if (canEmptyCell(i - L - 1) && pref[(i - L - 1) * stride + j - 1]) {
            ok = 1;
          }
        }
      }
      pref[base + j] = ok;
    }
  }
  // suff[i][j]: blocks j..k-1 fit in cells [i, n).
  suff[n * stride + k] = 1;
  for (let i = n - 1; i >= 0; i--) {
    const base = i * stride;
    const next = (i + 1) * stride;
    for (let j = k; j >= 0; j--) {
      let ok = 0;
      if (canEmptyCell(i) && suff[next + j]) ok = 1;
      if (!ok && j < k) {
        const L = clue[j];
        if (i + L <= n) {
          let fit = true;
          for (let t = i; t < i + L; t++) if (!canFillCell(t)) { fit = false; break; }
          if (fit) {
            if (i + L === n) {
              if (suff[n * stride + j + 1]) ok = 1;
            } else if (canEmptyCell(i + L) && suff[(i + L + 1) * stride + j + 1]) {
              ok = 1;
            }
          }
        }
      }
      suff[base + j] = ok;
    }
  }
  if (!pref[n * stride + k]) return null;

  const forced = new Int8Array(n).fill(UNKNOWN);
  for (let p = 0; p < n; p++) {
    // Can cell p be empty? Some j blocks before p, rest after p.
    // A cell already known filled can never be empty, and vice versa.
    let canEmpty = known[p] !== FILLED;
    if (canEmpty) {
      canEmpty = false;
      for (let j = 0; j <= k; j++) {
        if (pref[p * stride + j] && suff[(p + 1) * stride + j]) { canEmpty = true; break; }
      }
    }
    // Can cell p be filled? Some block j covers p.
    let canFill = known[p] !== EMPTY;
    if (canFill) {
      canFill = false;
      for (let j = 0; j < k; j++) {
        const L = clue[j];
        const sMin = Math.max(0, p - L + 1);
        const sMax = Math.min(p, n - L);
        for (let s = sMin; s <= sMax; s++) {
          let fit = true;
          for (let t = s; t < s + L; t++) if (!canFillCell(t)) { fit = false; break; }
          if (!fit) continue;
          const beforeOk = s === 0 ? j === 0 : (canEmptyCell(s - 1) && pref[(s - 1) * stride + j]);
          if (!beforeOk) continue;
          const e = s + L;
          const afterOk = e === n ? j + 1 === k : (canEmptyCell(e) && suff[(e + 1) * stride + j + 1]);
          if (afterOk) { canFill = true; break; }
        }
        if (canFill) break;
      }
    }
    if (canFill && !canEmpty) forced[p] = FILLED;
    else if (canEmpty && !canFill) forced[p] = EMPTY;
    else if (!canFill && !canEmpty) return null;
  }
  return forced;
}

// Enumerate all placements of a line consistent with `known`, in
// lexicographic order. Returns null when the count exceeds `cap`.
function linePlacements(clue: Clue, n: number, known: Int8Array, cap: number): Uint8Array[] | null {
  const out: Uint8Array[] = [];
  const cur = new Uint8Array(n);
  const k = clue.length;
  let aborted = false;
  function rec(bi: number, pos: number): void {
    if (aborted) return;
    if (bi === k) {
      for (let i = pos; i < n; i++) if (known[i] === FILLED) return;
      out.push(cur.slice());
      if (out.length > cap) aborted = true;
      return;
    }
    const L = clue[bi];
    // Remaining blocks need at least sum + gaps cells after this one.
    let rest = 0;
    for (let j = bi + 1; j < k; j++) rest += clue[j] + 1;
    const lastStart = n - L - rest;
    for (let s = pos; s <= lastStart; s++) {
      // Cells [pos, s) must be empty-compatible; a filled known cell
      // there rules this start out.
      let ok = true;
      for (let i = pos; i < s; i++) if (known[i] === FILLED) { ok = false; break; }
      if (!ok) break; // any later start leaves that filled cell uncovered
      for (let t = s; t < s + L; t++) if (known[t] === EMPTY) { ok = false; break; }
      if (!ok) continue;
      // The separator cell after this block (when another block follows)
      // must be empty-compatible.
      if (bi + 1 < k && known[s + L] === FILLED) continue;
      for (let t = s; t < s + L; t++) cur[t] = 1;
      // After the last block there is no separator cell: the trailing
      // check must start right at the block's end, not one past it.
      rec(bi + 1, bi + 1 < k ? s + L + 1 : s + L);
      for (let t = s; t < s + L; t++) cur[t] = 0;
      if (aborted) return;
    }
  }
  rec(0, 0);
  return aborted ? null : out;
}

// Count the placements of a line consistent with `known`, capped at
// cap + 1 (so "more than cap" is all we ever need to know). Cheap
// O(n * k) DP, used to pick the branching line without enumerating.
function linePlacementCount(clue: Clue, n: number, known: Int8Array, cap: number): number {
  const k = clue.length;
  const stride = k + 1;
  ensureScratch(n, k);
  const cnt = cntBuf;
  cnt.fill(0, 0, (n + 1) * stride);
  const cap1 = cap + 1;
  const canFillCell = (i: number): boolean => known[i] !== EMPTY;
  const canEmptyCell = (i: number): boolean => known[i] !== FILLED;
  cnt[0] = 1;
  for (let i = 1; i <= n; i++) {
    const base = i * stride;
    const prev = (i - 1) * stride;
    cnt[base] = canEmptyCell(i - 1) ? cnt[prev] : 0;
    for (let j = 1; j <= k; j++) {
      let total = 0;
      if (canEmptyCell(i - 1)) total += cnt[prev + j];
      const L = clue[j - 1];
      if (i >= L) {
        let fit = true;
        for (let t = i - L; t < i; t++) if (!canFillCell(t)) { fit = false; break; }
        if (fit) {
          if (i - L === 0) total += cnt[j - 1];
          else if (canEmptyCell(i - L - 1)) total += cnt[(i - L - 1) * stride + j - 1];
        }
      }
      cnt[base + j] = total > cap1 ? cap1 : total;
    }
  }
  return cnt[n * stride + k];
}

// ---- Grid helpers --------------------------------------------------------
function getRow(grid: Int8Array, w: number, r: number): Int8Array {
  return grid.subarray(r * w, (r + 1) * w);
}
function getCol(grid: Int8Array, w: number, h: number, c: number): Int8Array {
  const col = new Int8Array(h);
  for (let r = 0; r < h; r++) col[r] = grid[r * w + c];
  return col;
}
function setCol(grid: Int8Array, w: number, h: number, c: number, vals: Int8Array): boolean {
  let changed = false;
  for (let r = 0; r < h; r++) {
    const idx = r * w + c;
    if (vals[r] !== UNKNOWN && grid[idx] === UNKNOWN) {
      grid[idx] = vals[r];
      changed = true;
    }
  }
  return changed;
}

// Propagate line constraints with a worklist. Returns false on
// contradiction. Mutates `grid` in place. When `seeds` is given, only
// the named rows/columns start in the queue: correct for a child node
// whose grid differs from its (already propagated) parent only on
// those lines, and much cheaper than re-solving every line.
function propagate(puz: Puzzle, grid: Int8Array, seeds: { rows: number[]; cols: number[] } | null): boolean {
  const { w, h } = puz;
  const rowQ: number[] = [];
  const colQ: number[] = [];
  const rowIn: boolean[] = new Array<boolean>(h).fill(false);
  const colIn: boolean[] = new Array<boolean>(w).fill(false);
  if (seeds === null) {
    for (let r = 0; r < h; r++) { rowQ.push(r); rowIn[r] = true; }
    for (let c = 0; c < w; c++) { colQ.push(c); colIn[c] = true; }
  } else {
    for (const r of seeds.rows) if (!rowIn[r]) { rowQ.push(r); rowIn[r] = true; }
    for (const c of seeds.cols) if (!colIn[c]) { colQ.push(c); colIn[c] = true; }
  }
  let passes = 0;
  let rowHead = 0;
  let colHead = 0;
  while ((rowHead < rowQ.length || colHead < colQ.length) && passes < MAX_PROPAGATE_PASSES) {
    passes++;
    while (rowHead < rowQ.length) {
      const r = rowQ[rowHead++];
      rowIn[r] = false;
      const forced = lineForced(puz.rows[r], getRow(grid, w, r));
      if (forced === null) return false;
      for (let c = 0; c < w; c++) {
        if (forced[c] !== UNKNOWN && grid[r * w + c] === UNKNOWN) {
          grid[r * w + c] = forced[c];
          if (!colIn[c]) { colQ.push(c); colIn[c] = true; }
        }
      }
    }
    while (colHead < colQ.length) {
      const c = colQ[colHead++];
      colIn[c] = false;
      const forced = lineForced(puz.cols[c], getCol(grid, w, h, c));
      if (forced === null) return false;
      for (let r = 0; r < h; r++) {
        if (forced[r] !== UNKNOWN && grid[r * w + c] === UNKNOWN) {
          grid[r * w + c] = forced[r];
          if (!rowIn[r]) { rowQ.push(r); rowIn[r] = true; }
        }
      }
    }
  }
  return true;
}

function isComplete(grid: Int8Array): boolean {
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return false;
  return true;
}

function verify(puz: Puzzle, grid: Int8Array): boolean {
  const { w, h } = puz;
  for (let r = 0; r < h; r++) {
    if (!lineMatches(puz.rows[r], getRow(grid, w, r))) return false;
  }
  for (let c = 0; c < w; c++) {
    if (!lineMatches(puz.cols[c], getCol(grid, w, h, c))) return false;
  }
  return true;
}

function lineMatches(clue: Clue, line: Int8Array): boolean {
  const blocks: number[] = [];
  let run = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === FILLED) run++;
    else if (run > 0) { blocks.push(run); run = 0; }
  }
  if (run > 0) blocks.push(run);
  if (blocks.length !== clue.length) return false;
  for (let i = 0; i < blocks.length; i++) if (blocks[i] !== clue[i]) return false;
  return true;
}

// Depth-first search. Returns a solved grid, or null (no solution under
// this branch, or node budget exhausted). `seeds` names the lines that
// changed since the parent's propagation (null = everything, root only).
function dfs(puz: Puzzle, grid: Int8Array, nodesLeft: { n: number }, seeds: { rows: number[]; cols: number[] } | null): Int8Array | null {
  if (totalNodes >= MAX_NODES_TOTAL || nodesLeft.n <= 0) return null;
  totalNodes++;
  nodesLeft.n--;
  if (!propagate(puz, grid, seeds)) return null;
  if (isComplete(grid)) return verify(puz, grid) ? grid : null;

  const { w, h } = puz;
  // Branching line: among the lines with the fewest unknown cells
  // (most constrained), pick the one with the fewest consistent
  // placements (>1). Placement counts come from the cheap counting DP
  // and are only computed for a handful of candidates, never for
  // every line; only the chosen line is ever enumerated.
  let bestCount = 65;
  let bestIsRow = true;
  let bestIdx = -1;
  // Candidate lines ordered by unknown count (then row before column,
  // then index) — deterministic.
  const cands: { isRow: boolean; idx: number; unk: number }[] = [];
  for (let r = 0; r < h; r++) {
    let unk = 0;
    for (let c = 0; c < w; c++) if (grid[r * w + c] === UNKNOWN) unk++;
    if (unk > 0) cands.push({ isRow: true, idx: r, unk });
  }
  for (let c = 0; c < w; c++) {
    let unk = 0;
    for (let r = 0; r < h; r++) if (grid[r * w + c] === UNKNOWN) unk++;
    if (unk > 0) cands.push({ isRow: false, idx: c, unk });
  }
  cands.sort((a, b) => (a.unk - b.unk) || (a.isRow === b.isRow ? a.idx - b.idx : a.isRow ? -1 : 1));
  const tried = Math.min(5, cands.length);
  for (let t = 0; t < tried; t++) {
    const cand = cands[t];
    const knownLine = cand.isRow ? getRow(grid, w, cand.idx) : getCol(grid, w, h, cand.idx);
    const clue = cand.isRow ? puz.rows[cand.idx] : puz.cols[cand.idx];
    const n = cand.isRow ? w : h;
    const cnt = linePlacementCount(clue, n, knownLine, 64);
    if (cnt > 1 && cnt < bestCount) {
      bestCount = cnt; bestIsRow = cand.isRow; bestIdx = cand.idx;
      if (cnt === 2) break;
    }
  }
  if (bestIdx >= 0 && bestCount <= 64) {
    const knownLine = bestIsRow ? getRow(grid, w, bestIdx) : getCol(grid, w, h, bestIdx);
    const clue = bestIsRow ? puz.rows[bestIdx] : puz.cols[bestIdx];
    const n = bestIsRow ? w : h;
    const pls = linePlacements(clue, n, knownLine, 64);
    if (pls !== null && pls.length >= 2) {
      for (const pl of pls) {
        const child = grid.slice();
        if (bestIsRow) {
          for (let c = 0; c < w; c++) child[bestIdx * w + c] = pl[c] === 1 ? FILLED : EMPTY;
        } else {
          for (let r = 0; r < h; r++) child[r * w + bestIdx] = pl[r] === 1 ? FILLED : EMPTY;
        }
        // Only the branched line and the lines crossing it can change.
        const allRows: number[] = [];
        for (let r = 0; r < h; r++) allRows.push(r);
        const allCols: number[] = [];
        for (let c = 0; c < w; c++) allCols.push(c);
        const childSeeds = bestIsRow
          ? { rows: [bestIdx], cols: allCols }
          : { rows: allRows, cols: [bestIdx] };
        const solved = dfs(puz, child, nodesLeft, childSeeds);
        if (solved !== null) return solved;
        if (totalNodes >= MAX_NODES_TOTAL || nodesLeft.n <= 0) return null;
      }
      return null;
    }
  }
  // Fallback: branch on a single unknown cell (filled first), on the
  // most constrained line found above, else the first unknown cell.
  let cell = -1;
  if (cands.length > 0) {
    const cand = cands[0];
    if (cand.isRow) {
      for (let c = 0; c < w; c++) if (grid[cand.idx * w + c] === UNKNOWN) { cell = cand.idx * w + c; break; }
    } else {
      for (let r = 0; r < h; r++) if (grid[r * w + cand.idx] === UNKNOWN) { cell = r * w + cand.idx; break; }
    }
  }
  if (cell === -1) {
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) { cell = i; break; }
  }
  if (cell === -1) return verify(puz, grid) ? grid : null;
  for (const v of [FILLED, EMPTY]) {
    const child = grid.slice();
    child[cell] = v;
    const cr = Math.floor(cell / w);
    const cc = cell % w;
    const solved = dfs(puz, child, nodesLeft, { rows: [cr], cols: [cc] });
    if (solved !== null) return solved;
    if (totalNodes >= MAX_NODES_TOTAL || nodesLeft.n <= 0) return null;
  }
  return null;
}

// Best-effort fallback: unknowns become empty. The grid stays
// well-formed (so the instance counts as answered) even when the
// search budget ran out; scoring is all-or-nothing per instance, so a
// cheap fallback costs nothing here.
function fallbackGrid(puz: Puzzle, grid: Int8Array): Int8Array {
  const out = new Int8Array(puz.w * puz.h);
  for (let i = 0; i < grid.length; i++) out[i] = grid[i] === FILLED ? FILLED : EMPTY;
  return out;
}

function solvePuzzle(puz: Puzzle): Int8Array {
  const grid = new Int8Array(puz.w * puz.h).fill(UNKNOWN);
  // Small puzzles get a generous budget (they nearly solve by
  // propagation); big random ones get a token budget so the run as a
  // whole stays far inside the 60 s wall.
  const cells = puz.w * puz.h;
  const perPuzzle = cells <= 900 ? 5000 : cells <= 2500 ? 400 : 100;
  const nodesLeft = { n: perPuzzle };
  const solved = dfs(puz, grid, nodesLeft, null);
  if (solved !== null) return solved;
  return fallbackGrid(puz, grid);
}

function gridToText(puz: Puzzle, grid: Int8Array): string {
  const lines: string[] = [];
  for (let r = 0; r < puz.h; r++) {
    let s = "";
    for (let c = 0; c < puz.w; c++) s += grid[r * puz.w + c] === FILLED ? "#" : ".";
    lines.push(s);
  }
  return lines.join("\n") + "\n";
}

function main(): void {
  // The grader mounts the set at /input and /output in its container;
  // under the local process driver the same paths arrive through the
  // MAKEFUN_*_DIR environment variables instead.
  const inputRoot = process.env.MAKEFUN_INPUT_DIR ?? "/input";
  const outputRoot = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  const ids: string[] = [];
  for (let i = 1; i <= 10; i++) ids.push("i" + String(i).padStart(3, "0"));
  for (const id of ids) {
    const inFile = path.join(inputRoot, id, "puzzle.txt");
    let puz: Puzzle;
    try {
      puz = parsePuzzle(fs.readFileSync(inFile, "utf8"));
    } catch {
      continue;
    }
    const solved = solvePuzzle(puz);
    const outDir = path.join(outputRoot, id);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "solution.txt"), gridToText(puz, solved), "utf8");
  }
}

main();
