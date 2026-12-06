// Drives the real Game (drawing switched off) against a scripted server, for
// the races between the sync queue and play.

import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { PrimroseEngine, GRID_W } from '../shared/engine.ts';
import type { InitResponse, SavedGame } from '../shared/api.ts';

// -- browser stand-ins --------------------------------------------------------

const store = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
  window: { addEventListener: () => {}, devicePixelRatio: 1 },
});
const toasts: string[] = [];
mock.module('@devvit/web/client', { namedExports: { showToast: (t: string) => toasts.push(t) } });

type Call = { path: string; body: { mode?: string; seed?: number; moves?: string } };
type Reply = { status: number; body: unknown } | 'network';
let calls: Call[] = [];
let answer: (call: Call) => Reply | Promise<Reply>;
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const call: Call = { path: String(url).replace('/api/', ''), body: init?.body ? JSON.parse(String(init.body)) : {} };
  calls.push(call);
  const reply = await answer(call);
  if (reply === 'network') throw new TypeError('fetch failed');
  return new Response(JSON.stringify(reply.body), { status: reply.status });
}) as typeof fetch;

const { Game } = await import('./game.ts');
const { gfx } = await import('./gfx.ts');
gfx.skipDraw = true;

// -- helpers ------------------------------------------------------------------

const SEED = 4242;
const OTHER_SEED = 777;

/** a whole game's placements, by square */
const fullGame = (seed: number) => {
  const e = new PrimroseEngine(seed);
  const squares: number[] = [];
  while (!e.gameOver) {
    const i = e.legalMoves()[0]!;
    squares.push(i);
    e.place(i);
  }
  return { squares, moves: e.moves, score: e.score };
};

const movesAfter = (seed: number, squares: number[]) => {
  const e = new PrimroseEngine(seed);
  for (const i of squares) e.place(i);
  return e.moves;
};

const ok = (body: unknown = { type: 'save', ok: true }): Reply => ({ status: 200, body });
const settle = () => new Promise((r) => setImmediate(r));

const startGame = (free: SavedGame) => {
  const init: InitResponse = {
    type: 'init',
    username: 'tester',
    dateKey: '2026-12-06',
    todayKey: '2026-12-06',
    dailySeed: 1,
    daily: { seed: 1, moves: '', done: false, score: 0 },
    free,
    settings: { colorblind: false, sound: false, turbo: true },
  };
  const game = new Game(init);
  const g = game as unknown as {
    startFree(): void;
    piecePlaced: boolean;
    free: SavedGame | null;
    engine: PrimroseEngine;
  };
  g.startFree(); // resumes the free game
  const tap = (i: number) => game.pointerUp((i % GRID_W) * 40 + 40, Math.floor(i / GRID_W) * 40 + 40);
  /** taps a square and plays out the animation */
  const place = (i: number) => {
    tap(i);
    assert.equal(g.piecePlaced, true, `square ${i} was placed`);
    for (let n = 0; n < 5000 && g.piecePlaced; n++) game.tick();
  };
  return { game, g, tap, place };
};

const unsent = () => JSON.parse(store.get('primrose.unsent.tester') ?? '{}') as Record<string, { moves: string; submit: boolean }>;

beforeEach(() => {
  store.clear();
  toasts.length = 0;
  calls = [];
  answer = () => ok();
});

// -- tests --------------------------------------------------------------------

test('a switch to another game during the final animation cannot take the result', async () => {
  const full = fullGame(SEED);
  const n = full.squares.length;
  // resume with a few placements left, an even number of moves in
  const from = n - 3 - ((n - 3) % 2);
  const { game, g, tap } = startGame({ seed: SEED, moves: movesAfter(SEED, full.squares.slice(0, from)), done: false, score: 0 });

  // the next save stays in flight until we answer it
  let answerSave: (r: Reply) => void = () => {};
  answer = (c) => (c.path === 'save' ? new Promise<Reply>((r) => (answerSave = r)) : ok({ type: 'submit', score: full.score, leaderboard: { type: 'leaderboard', dateKey: '2026-12-06', allTime: [], today: [] } }));
  const place = (i: number) => {
    tap(i);
    for (let k = 0; k < 5000 && g.piecePlaced; k++) game.tick();
  };
  place(full.squares[from]!);
  place(full.squares[from + 1]!); // a pair: its save goes out
  await settle();
  assert.equal(calls.filter((c) => c.path === 'save').length, 1);
  for (const i of full.squares.slice(from + 2, n - 1)) place(i);

  // the final placement; before its animation settles, the old save comes
  // back: another device started a new free game
  tap(full.squares[n - 1]!);
  assert.equal(g.piecePlaced, true);
  answerSave({
    status: 409,
    body: { status: 'error', message: 'that game was replaced by a newer one', game: { seed: OTHER_SEED, moves: '', done: false, score: 0 } },
  });
  await settle();
  for (let k = 0; k < 5000 && g.piecePlaced; k++) game.tick();
  await settle();

  // the finished game is submitted under its own seed, and nothing of it
  // under the other game's
  const submits = calls.filter((c) => c.path === 'submit');
  assert.deepEqual(submits.map((c) => [c.body.seed, c.body.moves]), [[SEED, full.moves]]);
  assert.equal(calls.some((c) => c.body.seed === OTHER_SEED), false);
  assert.deepEqual(unsent(), {});
});

test('a failed new game keeps the current game and its backup', async () => {
  const full = fullGame(SEED);
  const { g, place } = startGame({ seed: SEED, moves: '', done: false, score: 0 });
  // offline: the pair's save fails and waits for a retry
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    answer = () => 'network';
    place(full.squares[0]!);
    place(full.squares[1]!);
    await settle();
    const backup = unsent()[SEED];
    assert.equal(backup?.moves, full.moves.slice(0, 2));
    // "new game"; the server can't be reached for that either
    answer = (c) => (c.path === 'new-free' ? { status: 400, body: { status: 'error', message: 'no' } } : 'network');
    g.startFree();
    for (let k = 0; k < 10; k++) await settle();
    assert.ok(calls.some((c) => c.path === 'new-free'));
    assert.ok(toasts.some((t) => t.startsWith("Couldn't start a new game")));
    // still playing the old game, with its progress kept
    assert.equal(g.free?.seed, SEED);
    assert.deepEqual(unsent()[SEED], backup);
  } finally {
    mock.timers.reset();
  }
});

test('a new game replaces the old one once the server has it', async () => {
  const full = fullGame(SEED);
  const { g, place } = startGame({ seed: SEED, moves: '', done: false, score: 0 });
  place(full.squares[0]!);
  place(full.squares[1]!);
  await settle();
  answer = (c) => (c.path === 'new-free' ? ok({ type: 'newFree', game: { seed: OTHER_SEED, moves: '', done: false, score: 0 } }) : ok());
  g.startFree();
  for (let k = 0; k < 10; k++) await settle();
  assert.equal(g.free?.seed, OTHER_SEED);
  assert.equal(g.engine.seed, OTHER_SEED);
  assert.deepEqual(unsent(), {});
});
