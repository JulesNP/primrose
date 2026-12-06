import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CustomRandomSource } from './rng.ts';
import { PrimroseEngine, computeGroupScoreFactor } from './engine.ts';
import { base49Decode, base49Encode } from './base49.ts';

// Fixtures produced by tools/golden-harness: the ORIGINAL C++ game logic
// compiled headlessly, playing random legal games with occasional undos.
type GoldenGame = {
  seed: number;
  actions: string;
  moves: string;
  score: number;
  gameOver: boolean;
  level: number;
  board: number[];
};
type Golden = {
  rng: { seed: number; ints: number[]; floats: number[]; bounded: number[] }[];
  games: GoldenGame[];
};
const golden = JSON.parse(
  readFileSync(new URL('./golden.fixture.json', import.meta.url), 'utf8')
) as Golden;
const longGolden = JSON.parse(
  readFileSync(new URL('./golden-long.fixture.json', import.meta.url), 'utf8')
) as { games: GoldenGame[] };

test('rng matches C++ CustomRandomSource', () => {
  for (const g of golden.rng) {
    const r = new CustomRandomSource(g.seed);
    assert.deepEqual(
      g.ints.map(() => r.getRandomInt()),
      g.ints,
      `ints seed ${g.seed}`
    );
    for (const f of g.floats) {
      assert.ok(Math.abs(r.getRandomFloat() - f) < 1e-7, `float seed ${g.seed}`);
    }
    assert.deepEqual(
      g.bounded.map((_, i) => r.getRandomBoundedInt(0, i * 7)),
      g.bounded,
      `bounded seed ${g.seed}`
    );
  }
});

test('base49 round trip', () => {
  for (let i = 0; i < 49; i++) assert.equal(base49Decode(base49Encode(i)), i);
  assert.equal(base49Decode('x'), -1);
});

test('group score factor', () => {
  assert.equal(computeGroupScoreFactor(1), 10);
  assert.equal(computeGroupScoreFactor(4), 20);
  assert.equal(computeGroupScoreFactor(10), 31);
  assert.equal(computeGroupScoreFactor(11), 32);
});

const playActions = (g: GoldenGame): PrimroseEngine => {
  const e = new PrimroseEngine(g.seed);
  for (const a of g.actions) {
    if (a === '-') e.undoMove();
    else e.place(base49Decode(a));
  }
  return e;
};

const checkGame = (g: GoldenGame, e: PrimroseEngine, label: string) => {
  assert.equal(e.moves, g.moves, `${label} moves`);
  assert.equal(e.score, g.score, `${label} score`);
  assert.equal(e.gameOver, g.gameOver, `${label} gameOver`);
  assert.equal(e.pool.level, g.level, `${label} level`);
  assert.deepEqual(Array.from(e.board), g.board, `${label} board`);
};

test('games with undo match original C++ engine', () => {
  for (const g of golden.games) checkGame(g, playActions(g), `seed ${g.seed}`);
});

test('replaying the final move history reproduces the game', () => {
  for (const g of [...golden.games, ...longGolden.games]) {
    checkGame(g, PrimroseEngine.replay(g.seed, g.moves), `replay seed ${g.seed}`);
  }
});

test('long games (level ups, end phase) match original C++ engine', () => {
  assert.ok(longGolden.games.some((g) => g.level >= 12), 'fixture reaches end-phase rotations');
  for (const g of longGolden.games) checkGame(g, playActions(g), `long seed ${g.seed}`);
});

test('illegal moves are rejected', () => {
  const e = new PrimroseEngine(42);
  e.place(0);
  assert.throws(() => e.place(0)); // occupied
  // second piece must share row or column with the first (0 -> row 0 / col 0)
  assert.throws(() => e.place(8));
  e.place(1);
  assert.throws(() => PrimroseEngine.replay(42, 'AA'));
});
