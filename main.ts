// Nonogram solver: exact line solving (forward/backward DP) to a fixed point,
// full probing (every unknown cell tried both ways, forced values kept), and
// deterministic depth-first search with backtracking. Work is budgeted by
// counted line solves, never by the wall clock, so two runs on the same set
// write identical bytes.
//
// Usage: node main.ts  (reads $MAKEFUN_INPUT_DIR or /input, writes
// $MAKEFUN_OUTPUT_DIR or /output). One run answers every instance i001..i010.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------- parsing
function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

// ------------------------------------------------------- per-puzzle context
// All scratch is allocated once per puzzle and reused across every
// solveLine / trial call, so the hot loop allocates nothing.
function makeCtx(puzzle) {
  const { width: W, height: H } = puzzle;
  const maxL = Math.max(W, H);
  let maxK = 0;
  for (const c of [...puzzle.rows, ...puzzle.cols]) maxK = Math.max(maxK, c.length);
  return {
    W,
    H,
    maxL,
    emptyBefore: new Int32Array(maxL + 1),
    filledBefore: new Int32Array(maxL + 1),
    fwd: new Uint8Array((maxK + 1) * (maxL + 1)),
    bwd: new Uint8Array((maxK + 1) * (maxL + 2)),
    canEmpty: new Uint8Array(maxL),
    fillMark: new Int32Array(maxL + 1),
    // Placement-count DP table, capped: (maxK+1) x (maxL+1).
    cnt: new Int32Array((maxK + 1) * (maxL + 1)),
    rowBuf: new Int8Array(maxL),
    rowOut: new Int8Array(maxL),
    colBuf: new Int8Array(maxL),
    colOut: new Int8Array(maxL),
    rowDirty: new Uint8Array(H),
    colDirty: new Uint8Array(W),
    trialA: new Int8Array(W * H),
    trialB: new Int8Array(W * H),
  };
}

// ------------------------------------------------------------ one line DP
// Fills ctx.fwd / ctx.bwd (and the prefix counts) for one line: fwd[j*W1+i]
// says blocks 0..j-1 fit inside [0, i), bwd[j*W2+i] says blocks j..k-1 fit
// inside [i, L). Returns false when no placement fits (contradiction).
function fwdBwd(line, clue, ctx) {
  const L = line.length;
  const k = clue.length;
  const { emptyBefore, filledBefore, fwd, bwd } = ctx;
  const W1 = L + 1;
  const W2 = L + 2;
  emptyBefore[0] = 0;
  filledBefore[0] = 0;
  fwd.fill(0, 0, (k + 1) * W1);
  bwd.fill(0, 0, (k + 1) * W2);
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }

  for (let i = 0; i <= L; i++) fwd[i] = filledBefore[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
      const s = i - len;
      if (!ok && s >= 0 && emptyBefore[i] - emptyBefore[s] === 0) {
        if (j === 1) ok = fwd[s] === 1;
        else ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = filledBefore[L] - filledBefore[i] === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && emptyBefore[e] - emptyBefore[i] === 0) {
        if (j === k - 1) ok = bwd[k * W2 + e] === 1;
        else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }
  return true;
}

// Solves one line exactly: writes into `out` every cell all placements
// consistent with `line` and `clue` agree on. Returns false on contradiction.
function solveLine(line, clue, out, ctx) {
  const L = line.length;
  const k = clue.length;
  if (!fwdBwd(line, clue, ctx)) return false;
  const { emptyBefore, fwd, bwd, canEmpty, fillMark } = ctx;
  const W1 = L + 1;
  const W2 = L + 2;

  // canEmpty[c]: some split of the blocks leaves cell c empty.
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) {
      canEmpty[c] = 0;
      continue;
    }
    let e = 0;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        e = 1;
        break;
      }
    }
    canEmpty[c] = e;
  }
  // fillMark: difference array over block placements consistent both sides.
  fillMark.fill(0, 0, L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (emptyBefore[s + len] - emptyBefore[s] !== 0) continue;
      const left =
        j === 0
          ? fwd[s] === 1
          : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right =
        j === k - 1
          ? bwd[k * W2 + e] === 1
          : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (line[c] === FILLED) {
      if (!f) return false;
      out[c] = FILLED;
    } else if (line[c] === EMPTY) {
      if (!e) return false;
      out[c] = EMPTY;
    } else {
      if (!f && !e) return false;
      out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
    }
  }
  return true;
}

// Number of placements of `clue` consistent with `line`, saturated at cap+1
// (we only need to know whether the count is small). Same DP as fwdBwd,
// but counting placements instead of reachability.
function countPlacements(line, clue, ctx, cap) {
  const L = line.length;
  const k = clue.length;
  const { emptyBefore, filledBefore, cnt } = ctx;
  const W1 = L + 1;
  emptyBefore[0] = 0;
  filledBefore[0] = 0;
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  cnt.fill(0, 0, (k + 1) * W1);
  for (let i = 0; i <= L; i++) cnt[i] = filledBefore[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let v = line[i - 1] !== FILLED ? cnt[base + i - 1] : 0;
      const s = i - len;
      if (s >= 0 && emptyBefore[i] - emptyBefore[s] === 0) {
        const add = j === 1 ? cnt[s] : s >= 1 && line[s - 1] !== FILLED ? cnt[prev + s - 1] : 0;
        v += add;
        if (v > cap) v = cap + 1;
      }
      cnt[base + i] = v;
    }
  }
  return cnt[k * W1 + L];
}

// All placements of `clue` consistent with `line` (at most cap of them).
// Requires fwdBwd(line, clue, ctx) to have run just before, so ctx.fwd /
// ctx.bwd / the prefix counts describe this line.
function enumPlacements(line, clue, ctx, cap) {
  const L = line.length;
  const k = clue.length;
  const { emptyBefore, filledBefore, fwd, bwd } = ctx;
  const W1 = L + 1;
  const W2 = L + 2;
  const placements = [];
  const pattern = new Int8Array(L).fill(EMPTY);
  const rec = (j, minS) => {
    if (placements.length >= cap) return;
    if (j === k) {
      // The tail past the last block must hold no filled cell; when the last
      // block ends exactly at L there is no tail at all (minS is L+1).
      if (minS > L || filledBefore[L] - filledBefore[minS] === 0) placements.push(pattern.slice());
      return;
    }
    const len = clue[j];
    for (let s = minS; s + len <= L; s++) {
      // The gap cells [minS, s) stay empty in this placement, so they must
      // hold no filled cell; the chosen prefix, not just some prefix, must
      // fit (the fwd table alone only proves that some prefix fits).
      if (filledBefore[s] - filledBefore[minS] !== 0) continue;
      if (emptyBefore[s + len] - emptyBefore[s] !== 0) continue;
      const left =
        j === 0
          ? fwd[s] === 1
          : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right =
        j === k - 1
          ? bwd[k * W2 + e] === 1
          : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      for (let t = s; t < e; t++) pattern[t] = FILLED;
      rec(j + 1, e + 1);
      for (let t = s; t < e; t++) pattern[t] = EMPTY;
      if (placements.length >= cap) return;
    }
  };
  rec(0, 0);
  return placements;
}

// ------------------------------------------------------- fixed-point solve
// work: { n, limit } counts solveLine calls; hitting the limit aborts with
// status 'over' so the search stays deterministic (never clock-based).
// dirtyRows/dirtyCols seed the propagation; null means every line is dirty.
function lineSolve(puzzle, grid, ctx, work, dirtyRows, dirtyCols) {
  const { width: W, height: H, rows, cols } = puzzle;
  const rowDirty = dirtyRows ?? ctx.rowDirty.fill(1);
  const colDirty = dirtyCols ?? ctx.colDirty.fill(1);
  const { rowBuf, rowOut, colBuf, colOut } = ctx;
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work.n > work.limit) return 'over';
      if (!solveLine(rowBuf.subarray(0, W), rows[y], rowOut.subarray(0, W), ctx)) {
        return 'contradiction';
      }
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x];
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x];
        if (colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work.n > work.limit) return 'over';
      if (!solveLine(colBuf.subarray(0, H), cols[x], colOut.subarray(0, H), ctx)) {
        return 'contradiction';
      }
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verify(puzzle, grid) ? 'solved' : 'contradiction';
}

function lineClue(cells) {
  const out = [];
  let run = 0;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === FILLED) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

function verify(puzzle, grid) {
  const { width: W, height: H, rows, cols } = puzzle;
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < H; y++) {
    if (!same(lineClue(grid.subarray(y * W, (y + 1) * W)), rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    const col = new Int8Array(H);
    for (let y = 0; y < H; y++) col[y] = grid[y * W + x];
    if (!same(lineClue(col), cols[x])) return false;
  }
  return true;
}

// ------------------------------------------------------------ line choice
// The line (row or column) with the fewest unknown cells; its first unknown
// cell is the branching candidate. Deterministic tie-break: rows first,
// then columns, lowest index first.
function mostConstrainedLine(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  let best = null;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = { first, count: n };
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = { first, count: n };
    }
  }
  return best;
}

// The line with the fewest placements (capped): branching over a whole
// line's placements fixes many cells at once, which prunes far harder than
// branching on one cell. Returns { isRow, index, count } or null.
const ENUM_CAP = 256;
function bestBranchLine(puzzle, grid, ctx) {
  const { width: W, height: H, rows, cols } = puzzle;
  let best = null;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let unknown = 0;
    for (let x = 0; x < W; x++) {
      ctx.rowBuf[x] = grid[y * W + x];
      if (ctx.rowBuf[x] === UNKNOWN) unknown++;
    }
    if (unknown === 0) continue;
    const c = countPlacements(ctx.rowBuf.subarray(0, W), rows[y], ctx, ENUM_CAP);
    if (c === 0) return { isRow: true, index: y, count: 0 };
    if (c < bestCount) {
      bestCount = c;
      best = { isRow: true, index: y, count: c };
      if (c <= 2) return best;
    }
  }
  for (let x = 0; x < W; x++) {
    let unknown = 0;
    for (let y = 0; y < H; y++) {
      ctx.colBuf[y] = grid[y * W + x];
      if (ctx.colBuf[y] === UNKNOWN) unknown++;
    }
    if (unknown === 0) continue;
    const c = countPlacements(ctx.colBuf.subarray(0, H), cols[x], ctx, ENUM_CAP);
    if (c === 0) return { isRow: false, index: x, count: 0 };
    if (c < bestCount) {
      bestCount = c;
      best = { isRow: false, index: x, count: c };
      if (c <= 2) return best;
    }
  }
  return best;
}

// --------------------------------------------------------------- probing
// Trial: set one cell in a scratch copy, propagate seeded with only that
// cell's row and column dirty. Returns the trial's status.
function trial(puzzle, grid, ctx, work, cell, value, buf) {
  const { width: W, height: H } = puzzle;
  buf.set(grid);
  buf[cell] = value;
  const dr = ctx.rowDirty.fill(0);
  const dc = ctx.colDirty.fill(0);
  dr[(cell / W) | 0] = 1;
  dc[cell % W] = 1;
  return lineSolve(puzzle, buf, ctx, work, dr, dc);
}

// One full probing pass over the unknown cells, most constrained first:
// each cell tried filled and empty; a value that contradicts is ruled out,
// the cells both trials agree on are set. Mutates `grid`.
// Returns 'solved' (grid holds the solution), 'contradiction', 'over', or
// 'stuck' (with .changed telling whether the pass moved anything).
function probe(puzzle, grid, ctx, work) {
  const { width: W, height: H } = puzzle;
  const rowUnknown = new Int32Array(H);
  const colUnknown = new Int32Array(W);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        rowUnknown[y]++;
        colUnknown[x]++;
      }
    }
  }
  const cells = [];
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] === UNKNOWN) {
      const y = (i / W) | 0;
      const x = i % W;
      cells.push([Math.min(rowUnknown[y], colUnknown[x]), i]);
    }
  }
  cells.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let changed = false;
  for (const [, cell] of cells) {
    if (grid[cell] !== UNKNOWN) continue;
    const sa = trial(puzzle, grid, ctx, work, cell, FILLED, ctx.trialA);
    if (sa === 'over') return { status: 'over', changed };
    if (sa === 'solved') {
      grid.set(ctx.trialA);
      return { status: 'solved', changed: true };
    }
    const sb = trial(puzzle, grid, ctx, work, cell, EMPTY, ctx.trialB);
    if (sb === 'over') return { status: 'over', changed };
    if (sb === 'solved' && sa === 'contradiction') {
      grid.set(ctx.trialB);
      return { status: 'solved', changed: true };
    }
    if (sa === 'contradiction' && sb === 'contradiction') {
      return { status: 'contradiction', changed };
    }
    if (sa === 'contradiction') {
      grid.set(ctx.trialB);
      changed = true;
      continue;
    }
    if (sb === 'contradiction') {
      grid.set(ctx.trialA);
      changed = true;
      continue;
    }
    for (let i = 0; i < grid.length; i++) {
      if (
        grid[i] === UNKNOWN &&
        ctx.trialA[i] !== UNKNOWN &&
        ctx.trialA[i] === ctx.trialB[i]
      ) {
        grid[i] = ctx.trialA[i];
        changed = true;
      }
    }
  }
  return { status: 'stuck', changed };
}

// ------------------------------------------------------------------ search
// Depth-first search: propagate, probe to a fixed point (near the root,
// where probing pays; deep nodes rely on propagation alone), then branch.
// Branching: over a whole line's placements when its most constrained line
// has few unknowns and few placements, else over a single cell.
function search(puzzle, ctx, work) {
  const start = new Int8Array(puzzle.width * puzzle.height);
  const visit = (grid, depth) => {
    let status = lineSolve(puzzle, grid, ctx, work);
    if (status === 'over' || status === 'contradiction') return null;
    if (status === 'solved') return grid;
    if (depth <= 2) {
      for (;;) {
        const p = probe(puzzle, grid, ctx, work);
        if (p.status === 'solved') return grid;
        if (p.status === 'contradiction' || p.status === 'over') return null;
        if (!p.changed) break;
        status = lineSolve(puzzle, grid, ctx, work);
        if (status === 'over' || status === 'contradiction') return null;
        if (status === 'solved') return grid;
      }
    }
    const line = mostConstrainedLine(puzzle, grid);
    if (!line) return verify(puzzle, grid) ? grid : null;
    // A line with few unknowns may have few placements: branch over all of
    // them at once. (Placement counts grow fast with unknowns, so lines with
    // many unknowns are never worth counting.)
    if (line.count <= 14) {
      const branch = bestBranchLine(puzzle, grid, ctx);
      if (branch && branch.count > 0 && branch.count <= ENUM_CAP) {
        const { width: W, height: H } = puzzle;
        const clue = branch.isRow ? puzzle.rows[branch.index] : puzzle.cols[branch.index];
        const lineCells = branch.isRow ? ctx.rowBuf.subarray(0, W) : ctx.colBuf.subarray(0, H);
        if (branch.isRow) {
          for (let x = 0; x < W; x++) lineCells[x] = grid[branch.index * W + x];
        } else {
          for (let y = 0; y < H; y++) lineCells[y] = grid[y * W + branch.index];
        }
        if (fwdBwd(lineCells, clue, ctx)) {
          const placements = enumPlacements(lineCells, clue, ctx, ENUM_CAP);
          for (const placement of placements) {
            const g = grid.slice();
            if (branch.isRow) {
              for (let x = 0; x < W; x++) g[branch.index * W + x] = placement[x];
            } else {
              for (let y = 0; y < H; y++) g[y * W + branch.index] = placement[y];
            }
            const found = visit(g, depth + 1);
            if (found) return found;
            if (work.n > work.limit) return null;
          }
          return null;
        }
      }
      if (branch && branch.count === 0) return null;
    }
    const cell = line.first;
    for (const v of [FILLED, EMPTY]) {
      const g = grid.slice();
      g[cell] = v;
      const found = visit(g, depth + 1);
      if (found) return found;
      if (work.n > work.limit) return null;
    }
    return null;
  };
  return visit(start, 0);
}

// ------------------------------------------------------------- one puzzle
function solvePuzzle(puzzle, budget) {
  const ctx = makeCtx(puzzle);
  const cells = puzzle.width * puzzle.height;
  const work = { n: 0, limit: budget };
  const found = search(puzzle, ctx, work);
  if (found) return { grid: found, work: work.n, solved: true };
  // Best effort: propagate once more from scratch and answer the partial
  // grid (unknowns as empty) so the instance stays in the stated format.
  const grid = new Int8Array(cells);
  const w2 = { n: 0, limit: 20000 + 60 * cells };
  lineSolve(puzzle, grid, ctx, w2);
  return { grid, work: work.n, solved: false };
}

function gridText(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  const rows = [];
  for (let y = 0; y < H; y++) {
    let s = '';
    for (let x = 0; x < W; x++) s += grid[y * W + x] === FILLED ? '#' : '.';
    rows.push(s);
  }
  return rows.join('\n') + '\n';
}

// ------------------------------------------------------------------- main
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// Work budget per puzzle, counted in line solves: scales with puzzle size.
// The whole set is deterministic and stays well inside the 60 s wall.
const TOTAL_BUDGET = 600000;
let spent = 0;
for (const id of readdirSync(I).sort()) {
  const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const cells = puzzle.width * puzzle.height;
  const perPuzzle = Math.max(
    20000,
    Math.min(30000 + 100 * cells, TOTAL_BUDGET - spent),
  );
  const { grid, work } = solvePuzzle(puzzle, perPuzzle);
  spent += work;
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}
