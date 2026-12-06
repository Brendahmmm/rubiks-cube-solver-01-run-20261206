// Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261206 bounty.
//
// Strategy (all budgets are deterministic node counts, never the clock, so two
// runs of this program on the same set produce byte-identical output):
//
//   1. Solve the cube and its inverse with the two-phase search (cube.mjs /
//      twophase.mjs, Herbert Kociemba's algorithm as cubejs implements it,
//      MIT, see NOTICE) and keep the shorter of the two first solutions.
//      The inverse cube often has a much cheaper phase 1, so this alone
//      beats solving only the cube as drawn (one practice cube: 21 -> 16).
//   2. Scan all 24 whole-cube orientations of both the cube and its inverse,
//      each with a capped first-solution search (500,000 nodes). A rotated
//      cube is re-coloured so its centres are standard again; its solution
//      moves are mapped back through the inverse colour renaming, and an
//      inverse variant's moves are reversed and inverted. Every candidate
//      is verified against the original cube before it can win.
//   3. Polish: run the continuing two-phase search (it keeps looking for
//      shorter solutions until its node budget is spent) on the original
//      cube, the best variant found in step 2 and the inverse cube, each
//      time asking only for solutions shorter than the best so far.
//
// The house baseline stops at its first solution of at most 22 moves; this
// program's extra deterministic work is what puts it ahead of that baseline.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cube, FACES, moveName } from './cube.mjs';
import { initTables, solve } from './twophase.mjs';

// ---------------------------------------------------------------------------
// Whole-cube orientations on the facelet string.
//
// Each facelet gets a 3D position and an outward normal, in the net layout
// cube.mjs documents (faces U, R, F, D, L, B; x to R, y to U, z to F).
const FACELETS = [];
function addFace(normal, rowVec, colVec, origin) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const pos = [0, 0, 0];
      for (let k = 0; k < 3; k++) pos[k] = origin[k] + rowVec[k] * r + colVec[k] * c;
      FACELETS.push({ pos, n: normal });
    }
  }
}
addFace([0, 1, 0], [0, 0, 1], [1, 0, 0], [-1, 1, -1]); // U: rows back -> front
addFace([1, 0, 0], [0, -1, 0], [0, 0, -1], [1, 1, 1]); // R: cols front -> back
addFace([0, 0, 1], [0, -1, 0], [1, 0, 0], [-1, 1, 1]); // F
addFace([0, -1, 0], [0, 0, -1], [1, 0, 0], [-1, -1, 1]); // D: rows front -> back
addFace([-1, 0, 0], [0, -1, 0], [0, 0, 1], [-1, 1, -1]); // L: cols back -> front
addFace([0, 0, -1], [0, -1, 0], [-1, 0, 0], [1, 1, -1]); // B: cols right -> left

const faceletKey = (p, n) => p.join(',') + '|' + n.join(',');
const FACELET_INDEX = new Map(FACELETS.map((f, i) => [faceletKey(f.pos, f.n), i]));

// The 24 rotations: images of the x and y axes under the rotation (the z
// image is their cross product, which keeps the determinant at +1).
const ROTATIONS = [];
for (const px of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
  for (const py of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
    const pz = [
      px[1] * py[2] - px[2] * py[1],
      px[2] * py[0] - px[0] * py[2],
      px[0] * py[1] - px[1] * py[0],
    ];
    if (pz.every((v) => v === 0)) continue;
    ROTATIONS.push([px, py, pz]);
  }
}
const applyRotation = (M, v) => [0, 1, 2].map((k) => v[0] * M[0][k] + v[1] * M[1][k] + v[2] * M[2][k]);

/**
 * The facelet string of the cube rotated by M, re-coloured so every centre
 * is back on its own face, plus the colour renaming used (original colour ->
 * the face it lands on). A solution of the rotated cube maps back to the
 * original by renaming each move's face through the inverse renaming.
 */
function rotateFacelets(s, M) {
  const out = new Array(54);
  const centerDest = {};
  for (let i = 0; i < 54; i++) {
    const f = FACELETS[i];
    const j = FACELET_INDEX.get(faceletKey(applyRotation(M, f.pos), applyRotation(M, f.n)));
    out[j] = s[i];
    if (i % 9 === 4) centerDest[FACES[(i / 9) | 0]] = FACES[(j / 9) | 0];
  }
  const rename = {};
  for (const c of FACES) rename[c] = centerDest[c];
  return { renamed: out.map((ch) => rename[ch]).join(''), rename };
}

// ---------------------------------------------------------------------------
// The inverse cube and inverse move sequences.
function inverseCube(c) {
  const inv = new Cube();
  for (let i = 0; i < 8; i++) {
    inv.cp[c.cp[i]] = i;
    inv.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    inv.ep[c.ep[i]] = i;
    inv.eo[c.ep[i]] = c.eo[i];
  }
  return inv;
}
const invertMoves = (moves) =>
  moves
    .slice()
    .reverse()
    .map((m) => {
      const face = (m / 3) | 0;
      const power = m % 3;
      return face * 3 + (power === 0 ? 2 : power === 1 ? 1 : 0);
    });

// ---------------------------------------------------------------------------
const VARIANT_NODE_CAP = 500000;
const POLISH_NODE_BUDGET = 3000000;

function solveOne(facelets) {
  const original = Cube.fromFacelets(facelets);
  if (original === null) throw new Error('cube.txt names no cube');
  const solves = (moves) => moves !== null && original.clone().apply(moves).isSolved();

  let best = null;
  const consider = (moves) => {
    if (moves && (!best || moves.length < best.length) && solves(moves)) best = moves;
  };

  // Step 1: the cube and its inverse, first solutions.
  const inverse = inverseCube(original);
  consider(solve(original, { maxLength: 22, first: true }).moves);
  const invFirst = solve(inverse, { maxLength: 22, first: true });
  if (invFirst.moves) consider(invertMoves(invFirst.moves));

  // Step 2: every orientation of the cube and of its inverse, capped search.
  let bestVariant = null; // { cube, rename, mode } of the variant that set `best`
  for (let mi = 0; mi < ROTATIONS.length && best.length > 16; mi++) {
    const { renamed, rename } = rotateFacelets(facelets, ROTATIONS[mi]);
    const rotated = Cube.fromFacelets(renamed);
    if (rotated === null) continue;
    const invRename = {};
    for (const c of FACES) invRename[rename[c]] = c;
    const mapBack = (moves) =>
      moves.map((m) => FACES.indexOf(invRename[FACES[(m / 3) | 0]]) * 3 + (m % 3));
    for (let mode = 0; mode < 2 && best.length > 16; mode++) {
      const target = mode === 0 ? rotated : inverseCube(rotated);
      const r = solve(target, { maxLength: 22, nodes: VARIANT_NODE_CAP, first: true });
      if (!r.moves) continue;
      const mapped = mapBack(mode === 0 ? r.moves : invertMoves(r.moves));
      if (mapped.length < best.length && solves(mapped)) {
        best = mapped;
        bestVariant = { cube: target, rename, mode };
      }
    }
  }

  // Step 3: polish the three most promising frames with a continuing search
  // that only accepts solutions shorter than the current best.
  const polishTargets = [{ cube: original, map: (m) => m }];
  if (bestVariant) {
    const invRename = {};
    for (const c of FACES) invRename[bestVariant.rename[c]] = c;
    const { mode } = bestVariant;
    polishTargets.push({
      cube: bestVariant.cube,
      map: (moves) => {
        const seq = mode === 0 ? moves : invertMoves(moves);
        return seq.map((m) => FACES.indexOf(invRename[FACES[(m / 3) | 0]]) * 3 + (m % 3));
      },
    });
  }
  polishTargets.push({ cube: inverse, map: invertMoves });
  for (const target of polishTargets) {
    if (best.length <= 16) break;
    const r = solve(target.cube, { maxLength: best.length - 1, nodes: POLISH_NODE_BUDGET });
    if (r.moves) consider(target.map(r.moves));
  }

  return best;
}

// ---------------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initTables();
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const moves = solveOne(facelets);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
