# Rubik's Cube Solver

A deterministic 3x3x3 Rubik's Cube solver in Node (TypeScript, erasable
syntax only, no dependencies), built for make.fun's "Build the best Rubik's
Cube solver, 6 December 2026" bounty.

`main.ts` reads every instance under `/input/<id>/cube.txt` (a 54-letter
facelet string in Kociemba's order) and writes the solution it finds to
`/output/<id>/solution.txt`, in the half-turn metric. Locally, the input and
output directories can be overridden with `MAKEFUN_INPUT_DIR` and
`MAKEFUN_OUTPUT_DIR`.

How it works:

1. It solves the cube and its inverse with Herbert Kociemba's two-phase
   algorithm (as cubejs 1.3.2 implements it; MIT, see `NOTICE`) and keeps
   the shorter first solution. The inverse cube often has a much cheaper
   phase 1.
2. It scans all 24 whole-cube orientations of both the cube and its
   inverse with a capped first-solution search, mapping every candidate
   back to the original frame and verifying it before it can win.
3. It polishes the best frames with a continuing two-phase search that
   only accepts solutions shorter than the best so far.

Every budget is a deterministic node count, never the wall clock, so two
runs on the same set produce byte-identical output.

## License

MIT. `cube.mjs` and `twophase.mjs` are derived from cubejs 1.3.2 (MIT);
see `NOTICE` for the upstream copyright lines.
