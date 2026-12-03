# Nonogram solver — exact line DP, probing, and placement branching

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/qq7605769-a11y/nonogram-solver-01-run-20261202-bot/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/qq7605769-a11y/nonogram-solver-01-run-20261202-bot/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

Entry for the [make.fun](https://make.fun) bounty
`nonogram-solver-01-run-20261202` ($150, top 50 share).

## What it does

`main.ts` (Node 22, standard library only — `fs`, `path`; no network)
solves all 10 nonograms of a set in one run, writing
`/output/<id>/solution.txt` for each. On the practice set it scores
**600,000 / 1,000,000** (6 of 10 puzzles solved) in ~14 s (limit 60 s),
and two runs produce byte-identical output.

## How it solves

- **Exact line solving** — forward/backward DP over each row and column
  computes every cell all placements of the clue agree on, iterated to a
  fixed point with dirty-line tracking. Scratch buffers are allocated once
  per puzzle and reused, and the hot DP loops inline their prefix-sum
  checks.
- **Probing** — near the root, every unknown cell is tried both ways;
  a value that contradicts is ruled out and the cells both trials agree
  on are kept. Probing runs to a fixed point before branching.
- **Placement branching** — when the most constrained line has few
  unknowns, its placements are counted (capped DP) and enumerated, and
  the search branches over whole line placements, fixing dozens of cells
  per decision instead of one. Otherwise it branches on a single cell of
  the most constrained line (filled first).
- **Deterministic work budget** — the search is budgeted by counted line
  solves (600,000 across the set), never by the wall clock, so the two
  grading executions write identical bytes. Unsolved puzzles are answered
  with their propagated partial grid (unknowns as empty), so every
  instance stays in the stated format.

## Layout

- `main.ts` — the whole solver (entrypoint: `node /bot/main.ts`)
- `LICENSE` — MIT (the kit starter's licence)
