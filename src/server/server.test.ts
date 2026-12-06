// Server tests against in-memory fakes of Devvit's redis, reddit and
// request context (see testing/fakes.ts). Covers daily-post resolution,
// daily post creation, saving and submitting, and the leaderboards.

import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { makeFakes } from './testing/fakes.ts';
import { PrimroseEngine } from '../shared/engine.ts';
import { dailyKey, formatDailyKey } from '../shared/rules.ts';
import type {
  ErrorResponse,
  InitResponse,
  LeaderboardResponse,
  NewFreeResponse,
  SubmitResponse,
} from '../shared/api.ts';

const fakes = makeFakes();
const { context, redis, reddit, scheduler } = fakes;
mock.module('@devvit/web/server', { exports: { context, redis, reddit, scheduler } });

const { api } = await import('./routes/api.ts');
const { ensureDailyPost } = await import('./core/post.ts');
const { menu: menuRoutes } = await import('./routes/menu.ts');
const { scheduler: schedulerRoutes, DAILY_POST_RETRIES, DAILY_POST_RETRY_MS } = await import('./routes/scheduler.ts');

const OLD_DAY = '2026-01-02';

beforeEach(() => {
  fakes.reset();
  reddit.usernames.set('t2_alice', 'alice');
  reddit.usernames.set('t2_bob', 'bob');
  // the default post of `as()`, made before daily posts existed
  reddit.postCreated.set('t3_post', new Date('2026-01-05T15:00:00Z'));
});

// -- helpers -----------------------------------------------------------------

const as = (userId: string | undefined, postId = 't3_post', postData?: Record<string, unknown>) => {
  context.userId = userId;
  context.postId = postId;
  context.postData = postData;
};
const onDailyPost = (userId: string | undefined, day = OLD_DAY) =>
  as(userId, `t3_daily_${day}`, { dailyKey: day });

const get = async <T>(path: string) => {
  const res = await api.request(path);
  return { status: res.status, body: (await res.json()) as T };
};
const post = async <T>(path: string, body: unknown) => {
  const res = await api.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as T };
};

/** Plays a whole game deterministically; `pick` varies the strategy. */
const playToEnd = (seed: number, pick = 0) => {
  const e = new PrimroseEngine(seed);
  while (!e.gameOver) {
    const legal = e.legalMoves();
    e.place(legal[pick % legal.length]!);
  }
  return e;
};

const init = async () => (await get<InitResponse>('/init')).body;

/** Plays and submits the daily of the current post. */
const finishDaily = async (pick = 0) => {
  const { dailySeed } = await init();
  const e = playToEnd(dailySeed, pick);
  const r = await post<SubmitResponse>('/submit', { mode: 'daily', seed: dailySeed, moves: e.moves });
  assert.equal(r.status, 200);
  return { seed: dailySeed, moves: e.moves, score: e.score, response: r.body };
};

const startFree = async () => (await post<NewFreeResponse>('/new-free', {})).body.game;

// -- which daily a post plays ------------------------------------------------

test('a daily post plays the date in its post data', async () => {
  onDailyPost('t2_alice', OLD_DAY);
  const r = await init();
  assert.equal(r.dateKey, OLD_DAY);
  assert.equal(r.todayKey, dailyKey(new Date()));
});

test('a post from the future plays today instead', async () => {
  as('t2_alice', 't3_x', { dailyKey: '2999-01-01' });
  assert.equal((await init()).dateKey, dailyKey(new Date()));
});

test('a post without a date plays the daily from when it was created, cached', async () => {
  // 10:00 UTC is before the noon rollover, so that is the previous day's daily
  reddit.postCreated.set('t3_legacy', new Date('2026-03-04T10:00:00Z'));
  as('t2_alice', 't3_legacy');
  assert.equal((await init()).dateKey, '2026-03-03');
  assert.equal((await init()).dateKey, '2026-03-03');
  assert.equal(reddit.getPostByIdCalls, 1);
});

test('a failed lookup refuses the request instead of using today', async () => {
  as('t2_alice', 't3_unknown'); // getPostById throws for unknown posts
  const today = dailyKey(new Date());
  const errors = mock.method(console, 'error', () => {});
  try {
    const r = await api.request('/save', {
      method: 'POST',
      body: JSON.stringify({ mode: 'daily', seed: 1, moves: 'A' }),
    });
    assert.equal(r.status, 500);
  } finally {
    errors.mock.restore();
  }
  assert.equal(redis.strings.get(`game:t2_alice:daily:${today}`), undefined);
});

// -- daily post creation -----------------------------------------------------

test('daily posts are created once per day', async () => {
  const a = await ensureDailyPost('2026-12-06');
  const b = await ensureDailyPost('2026-12-06');
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(b.id, a.id);
  assert.equal(reddit.submitted.length, 1);
  assert.equal(reddit.submitted[0]!.title, 'Primrose Daily: December 6, 2026');
  assert.deepEqual(reddit.submitted[0]!.postData, { dailyKey: '2026-12-06' });
  await ensureDailyPost('2026-12-07');
  assert.equal(reddit.submitted.length, 2);
});

test('concurrent requests for the same daily create one post', async () => {
  const results = await Promise.allSettled([
    ensureDailyPost('2026-12-06'),
    ensureDailyPost('2026-12-06'),
    ensureDailyPost('2026-12-06'),
  ]);
  assert.equal(reddit.submitted.length, 1);
  for (const r of results) {
    // losers either see the post or are told it is being created
    if (r.status === 'fulfilled') assert.equal(r.value.id, reddit.submitted[0]!.id);
    else assert.match(String(r.reason), /being created/);
  }
});

test('a created daily post resolves to its day even without post data', async () => {
  const { id } = await ensureDailyPost(OLD_DAY);
  as('t2_alice', id); // no postData
  assert.equal((await init()).dateKey, OLD_DAY);
  assert.equal(reddit.getPostByIdCalls, 0);
});

// -- saving and submitting ---------------------------------------------------

test('a finished daily is scored on its day board and the all-time board', async () => {
  onDailyPost('t2_alice');
  const g = await finishDaily();
  assert.equal(g.response.score, g.score);
  const lb = g.response.leaderboard;
  assert.equal(lb.dateKey, OLD_DAY);
  assert.deepEqual(lb.today.map((e) => [e.name, e.score]), [['alice', g.score]]);
  assert.deepEqual(lb.allTime.map((e) => [e.name, e.score]), [['alice', g.score]]);
  // a different day's board is empty
  onDailyPost('t2_alice', '2026-01-03');
  const other = (await get<LeaderboardResponse>('/leaderboard')).body;
  assert.equal(other.today.length, 0);
  assert.equal(other.allTime.length, 1);
});

test('a daily can only be played once', async () => {
  onDailyPost('t2_alice');
  const g = await finishDaily(0);
  // saving after the end is refused, with the finished game to show instead
  const save = await post<ErrorResponse>('/save', { mode: 'daily', seed: g.seed, moves: g.moves });
  assert.equal(save.status, 409);
  assert.equal(save.body.game?.done, true);
  assert.equal(save.body.game?.moves, g.moves);
  // submitting a different game returns the recorded score unchanged
  const other = playToEnd(g.seed, 3);
  const again = await post<SubmitResponse>('/submit', { mode: 'daily', seed: g.seed, moves: other.moves });
  assert.equal(again.body.score, g.score);
  // and the daily shows as done
  assert.equal((await init()).daily?.done, true);
});

test('progress is validated by replay', async () => {
  onDailyPost('t2_alice');
  const { dailySeed: seed } = await init();
  const e = playToEnd(seed);
  const ok = (moves: string) => post('/save', { mode: 'daily', seed, moves });
  assert.equal((await ok(e.moves.slice(0, 4))).status, 200);
  // undoing the first tile of a pair is allowed (5 -> 4 moves)...
  assert.equal((await ok(e.moves.slice(0, 5))).status, 200);
  assert.equal((await ok(e.moves.slice(0, 4))).status, 200);
  // ...but rewriting completed pairs is not: that copy is out of date, and
  // the answer carries the stored game for the client to switch to
  assert.equal((await ok(e.moves.slice(0, 6))).status, 200);
  const behind = await post<ErrorResponse>('/save', { mode: 'daily', seed, moves: e.moves.slice(0, 2) });
  assert.equal(behind.status, 409);
  assert.equal(behind.body.game?.moves, e.moves.slice(0, 6));
  // a game that is not over can't be submitted
  const early = await post('/submit', { mode: 'daily', seed, moves: e.moves.slice(0, 8) });
  assert.equal(early.status, 400);
  // garbage is refused
  assert.equal((await ok('!!')).status, 400);
});

test('a game finished offline is accepted when it finally arrives', async () => {
  onDailyPost('t2_alice');
  const { dailySeed: seed } = await init();
  const e = playToEnd(seed);
  // the last save to get through was early on...
  assert.equal((await post('/save', { mode: 'daily', seed, moves: e.moves.slice(0, 6) })).status, 200);
  // ...then everything else arrives at once, with the game over
  const r = await post<SubmitResponse>('/submit', { mode: 'daily', seed, moves: e.moves });
  assert.equal(r.status, 200);
  assert.equal(r.body.score, e.score);
});

test('a score submission retried after it went through changes nothing', async () => {
  onDailyPost('t2_alice');
  const g = await finishDaily();
  // the response was lost, so the client sends it again
  const again = await post<SubmitResponse>('/submit', { mode: 'daily', seed: g.seed, moves: g.moves });
  assert.equal(again.status, 200);
  assert.equal(again.body.score, g.score);
  assert.equal(again.body.leaderboard.today.length, 1);
  assert.equal(again.body.leaderboard.allTime.length, 1);
});

test('only out-of-date copies get the current game; bad histories are plain errors', async () => {
  onDailyPost('t2_alice');
  const { dailySeed: seed } = await init();
  const e = playToEnd(seed);
  await post('/save', { mode: 'daily', seed, moves: e.moves.slice(0, 4) });
  const malformed = await post<ErrorResponse>('/save', { mode: 'daily', seed, moves: '!!' });
  assert.equal(malformed.status, 400);
  assert.equal(malformed.body.game, undefined);
  // continues the stored history, but with a move onto an occupied square
  const illegal = await post<ErrorResponse>('/save', { mode: 'daily', seed, moves: e.moves.slice(0, 4) + e.moves[0] + e.moves[1] });
  assert.equal(illegal.status, 400);
  assert.equal(illegal.body.game, undefined);
});

test('requests for a replaced free game are refused', async () => {
  as('t2_alice');
  const first = await startFree();
  const firstMoves = playToEnd(first.seed).moves.slice(0, 4);
  const second = await startFree();
  // a late save of the old game must not become the new game's moves
  const late = await post<ErrorResponse>('/save', { mode: 'free', seed: first.seed, moves: firstMoves });
  assert.equal(late.status, 409);
  // the window still on the old game is handed the new one
  assert.equal(late.body.game?.seed, second.seed);
  // (the replaced game is kept, so a submission reaches it, but it isn't over)
  const late2 = await post<ErrorResponse>('/submit', { mode: 'free', seed: first.seed, moves: firstMoves });
  assert.equal(late2.status, 400);
  assert.equal(late2.body.message, 'game is not over');
  // the new game still saves normally
  const e = playToEnd(second.seed);
  assert.equal((await post('/save', { mode: 'free', seed: second.seed, moves: e.moves.slice(0, 4) })).status, 200);
  const done = await post<SubmitResponse>('/submit', { mode: 'free', seed: second.seed, moves: e.moves });
  assert.equal(done.status, 200);
  assert.equal(done.body.score, e.score);
});

test('the all-time board keeps each player\'s best score', async () => {
  as('t2_alice');
  // find two free games with different scores
  const games: { seed: number; moves: string; score: number }[] = [];
  for (let i = 0; games.length < 2 && i < 50; i++) {
    const g = await startFree();
    const e = playToEnd(g.seed, i);
    if (games.some((x) => x.score === e.score)) continue;
    assert.equal((await post('/submit', { mode: 'free', seed: g.seed, moves: e.moves })).status, 200);
    games.push({ seed: g.seed, moves: e.moves, score: e.score });
  }
  assert.equal(games.length, 2);
  const best = Math.max(...games.map((g) => g.score));
  const lb = (await get<LeaderboardResponse>('/leaderboard')).body;
  assert.deepEqual(lb.allTime.map((e) => [e.name, e.score]), [['alice', best]]);
  // free games never go on a daily board
  assert.equal(lb.today.length, 0);
});

test('logged-out viewers cannot save', async () => {
  onDailyPost(undefined);
  const r = await post('/save', { mode: 'daily', seed: 1, moves: 'A' });
  assert.equal(r.status, 401);
});

// -- replay visibility -------------------------------------------------------

test('daily replays are hidden from players who have not finished that daily', async () => {
  onDailyPost('t2_alice');
  const alice = await finishDaily();
  as('t2_alice');
  const free = await startFree();
  const freeGame = playToEnd(free.seed);
  await post('/submit', { mode: 'free', seed: free.seed, moves: freeGame.moves });

  const board = async () => (await get<LeaderboardResponse>('/leaderboard')).body;
  const entries = (lb: LeaderboardResponse) => [...lb.allTime, ...lb.today];

  // bob hasn't played the daily: its moves are withheld everywhere
  onDailyPost('t2_bob');
  let lb = await board();
  for (const e of entries(lb)) {
    if (e.mode === 'daily') {
      assert.equal(e.locked, true);
      assert.equal(e.moves, '');
      assert.equal(e.score, alice.score); // the score itself stays visible
    } else {
      assert.equal(e.locked, undefined);
      assert.equal(e.moves, freeGame.moves);
    }
  }
  // logged out: also withheld
  onDailyPost(undefined);
  assert.ok(entries(await board()).filter((e) => e.mode === 'daily').every((e) => e.locked));

  // once bob finishes the daily he can watch alice's game
  onDailyPost('t2_bob');
  const bob = await finishDaily(2);
  lb = bob.response.leaderboard;
  const aliceDaily = lb.today.find((e) => e.name === 'alice')!;
  assert.equal(aliceDaily.locked, undefined);
  assert.equal(aliceDaily.moves, alice.moves);
  // and so does alice, who finished it first
  onDailyPost('t2_alice');
  assert.ok(entries(await board()).every((e) => !e.locked));
});

test('untagged entries from before replay hiding are hidden', async () => {
  await redis.zAdd('lb:all', { member: 't2_old', score: 999 });
  await redis.hSet('lb:all:replays', {
    t2_old: JSON.stringify({ name: 'old', score: 999, seed: 5, moves: 'ABCD' }),
  });
  onDailyPost('t2_alice');
  const lb = (await get<LeaderboardResponse>('/leaderboard')).body;
  assert.equal(lb.allTime[0]!.locked, true);
  assert.equal(lb.allTime[0]!.moves, '');
});

// -- settings ----------------------------------------------------------------

test('settings are sanitized and stored per player', async () => {
  as('t2_alice');
  assert.equal((await init()).settings.turbo, true);
  await post('/settings', { colorblind: true, sound: 'loud', turbo: false, extra: 1 });
  assert.deepEqual((await init()).settings, { colorblind: true, sound: true, turbo: false });
  as('t2_bob');
  assert.equal((await init()).settings.colorblind, false);
});

// -- scores are recorded atomically ------------------------------------------

const boardEntries = (key: string) => [...(redis.zsets.get(key) ?? new Map<string, number>())];
const quiet = () => mock.method(console, 'error', () => {});

test('a failed username lookup leaves the game unfinished, and the retry records it', async () => {
  onDailyPost('t2_alice');
  const { dailySeed: seed } = await init();
  const e = playToEnd(seed);
  reddit.failUsernameOnce = true;
  const first = await api.request('/submit', {
    method: 'POST',
    body: JSON.stringify({ mode: 'daily', seed, moves: e.moves }),
  });
  assert.equal(first.status, 500);
  assert.equal((await init()).daily?.done, false);
  assert.deepEqual(boardEntries('lb:all'), []);
  const retry = await post<SubmitResponse>('/submit', { mode: 'daily', seed, moves: e.moves });
  assert.equal(retry.status, 200);
  assert.deepEqual(boardEntries('lb:all'), [['t2_alice', e.score]]);
  assert.deepEqual(boardEntries(`lb:day:${OLD_DAY}`), [['t2_alice', e.score]]);
});

test('a failed commit is retried within the request', async () => {
  onDailyPost('t2_alice');
  const { dailySeed: seed } = await init();
  const e = playToEnd(seed);
  redis.failOnce = 'exec'; // could be a conflict reported as an error
  const r = await post<SubmitResponse>('/submit', { mode: 'daily', seed, moves: e.moves });
  assert.equal(r.status, 200);
  assert.deepEqual(boardEntries('lb:all'), [['t2_alice', e.score]]);
});

test('a commit that keeps failing writes nothing and fails the request', async () => {
  onDailyPost('t2_alice');
  const { dailySeed: seed } = await init();
  const e = playToEnd(seed);
  const broken = async () => {
    redis.beforeExec = broken;
    throw new Error('redis unavailable');
  };
  redis.beforeExec = broken;
  const r = await api.request('/submit', {
    method: 'POST',
    body: JSON.stringify({ mode: 'daily', seed, moves: e.moves }),
  });
  redis.beforeExec = null;
  assert.equal(r.status, 500);
  assert.equal((await init()).daily?.done, false);
  assert.deepEqual(boardEntries('lb:all'), []);
  // and the client's later retry records it
  assert.equal((await post('/submit', { mode: 'daily', seed, moves: e.moves })).status, 200);
  assert.deepEqual(boardEntries('lb:all'), [['t2_alice', e.score]]);
});

for (const step of ['zScore', 'watch']) {
  test(`a failure at ${step} writes nothing, and the retry records the score`, async () => {
    onDailyPost('t2_alice');
    const { dailySeed: seed } = await init();
    const e = playToEnd(seed);
    redis.failOnce = step;
    const first = await api.request('/submit', {
      method: 'POST',
      body: JSON.stringify({ mode: 'daily', seed, moves: e.moves }),
    });
    assert.equal(first.status, 500);
    // neither the game nor any board changed
    assert.equal((await init()).daily?.done, false);
    assert.deepEqual(boardEntries('lb:all'), []);
    assert.equal(redis.hashes.size, 0);
    const retry = await post<SubmitResponse>('/submit', { mode: 'daily', seed, moves: e.moves });
    assert.equal(retry.status, 200);
    assert.equal(retry.body.leaderboard.today[0]?.score, e.score);
    assert.equal(retry.body.leaderboard.allTime[0]?.moves, e.moves);
  });
}

test('submitting a finished game again repairs a missing board entry', async () => {
  onDailyPost('t2_alice');
  const { dailySeed: seed } = await init();
  const e = playToEnd(seed);
  // a game marked finished whose score never reached the boards (as could
  // happen before submission was atomic)
  redis.setNow(`game:t2_alice:daily:${OLD_DAY}`, JSON.stringify({ seed, moves: e.moves, done: true, score: e.score }));
  const r = await post<SubmitResponse>('/submit', { mode: 'daily', seed, moves: e.moves });
  assert.equal(r.status, 200);
  assert.equal(r.body.score, e.score);
  assert.deepEqual(boardEntries('lb:all'), [['t2_alice', e.score]]);
  assert.equal(r.body.leaderboard.today[0]?.name, 'alice');
});

test('a missing replay is repaired when the score is already on the board', async () => {
  onDailyPost('t2_alice');
  const g = await finishDaily();
  redis.hashes.get('lb:all:replays')!.delete('t2_alice');
  await post('/submit', { mode: 'daily', seed: g.seed, moves: g.moves });
  assert.equal(JSON.parse(redis.hashes.get('lb:all:replays')!.get('t2_alice')!).moves, g.moves);
});

test('a better score elsewhere is not lowered by a repair', async () => {
  onDailyPost('t2_alice');
  const g = await finishDaily();
  await redis.zAdd('lb:all', { member: 't2_alice', score: g.score + 1000 });
  await post('/submit', { mode: 'daily', seed: g.seed, moves: g.moves });
  assert.deepEqual(boardEntries('lb:all'), [['t2_alice', g.score + 1000]]);
});

// -- concurrent requests for the same game -----------------------------------

const CONFLICT_STYLES = ['empty', 'null', 'throw'] as const;

for (const style of CONFLICT_STYLES) {
  const as_ = `(conflicts reported as ${style})`;

  test(`a stale save cannot overwrite newer progress from another window ${as_}`, async () => {
    redis.conflictStyle = style;
    onDailyPost('t2_alice');
    const { dailySeed: seed } = await init();
    const e = playToEnd(seed);
    await post('/save', { mode: 'daily', seed, moves: e.moves.slice(0, 4) });
    // the other window's newer save lands while this one is deciding
    redis.beforeExec = async () => {
      assert.equal((await post('/save', { mode: 'daily', seed, moves: e.moves.slice(0, 8) })).status, 200);
    };
    const stale = await post<ErrorResponse>('/save', { mode: 'daily', seed, moves: e.moves.slice(0, 6) });
    assert.equal(redis.conflicts, 1);
    assert.equal(stale.status, 409);
    assert.equal(stale.body.message, 'move history rewritten');
    // the stale window is handed the newer game
    assert.equal(stale.body.game?.moves, e.moves.slice(0, 8));
    assert.equal((await init()).daily?.moves, e.moves.slice(0, 8));
  });

  test(`a save racing the game-over cannot reopen a finished daily ${as_}`, async () => {
    redis.conflictStyle = style;
    onDailyPost('t2_alice');
    const { dailySeed: seed } = await init();
    const e = playToEnd(seed);
    await post('/save', { mode: 'daily', seed, moves: e.moves.slice(0, 4) });
    redis.beforeExec = async () => {
      assert.equal((await post('/submit', { mode: 'daily', seed, moves: e.moves })).status, 200);
    };
    const late = await post<ErrorResponse>('/save', { mode: 'daily', seed, moves: e.moves.slice(0, 6) });
    assert.equal(late.status, 409);
    assert.equal(late.body.message, 'game already finished');
    assert.equal(late.body.game?.done, true);
    const daily = (await init()).daily!;
    assert.equal(daily.done, true);
    assert.equal(daily.moves, e.moves);
  });

  test(`two games submitted at once cannot lower the best score ${as_}`, async () => {
    redis.conflictStyle = style;
    // two dailies for one player, with different scores (4013 and 50 with
    // this salt; a random salt can give two equal scores)
    redis.setNow('daily:salt', 'race-test');
    const days = ['2026-01-02', '2026-01-03'];
    const games = [];
    for (const day of days) {
      onDailyPost('t2_alice', day);
      const { dailySeed: seed } = await init();
      games.push({ day, seed, e: playToEnd(seed) });
    }
    games.sort((a, b) => a.e.score - b.e.score);
    const [low, high] = games as [(typeof games)[0], (typeof games)[0]];
    assert.deepEqual([low.e.score, high.e.score], [50, 4013]);
    // the low game has read the old best when the high game commits
    redis.beforeExec = async () => {
      onDailyPost('t2_alice', high.day);
      assert.equal((await post('/submit', { mode: 'daily', seed: high.seed, moves: high.e.moves })).status, 200);
      onDailyPost('t2_alice', low.day);
    };
    onDailyPost('t2_alice', low.day);
    const r = await post<SubmitResponse>('/submit', { mode: 'daily', seed: low.seed, moves: low.e.moves });
    assert.equal(r.status, 200);
    assert.equal(redis.conflicts, 1);
    assert.deepEqual(boardEntries('lb:all'), [['t2_alice', high.e.score]]);
    assert.equal(JSON.parse(redis.hashes.get('lb:all:replays')!.get('t2_alice')!).moves, high.e.moves);
    // each day's own board has its own game
    assert.deepEqual(boardEntries(`lb:day:${low.day}`), [['t2_alice', low.e.score]]);
    assert.deepEqual(boardEntries(`lb:day:${high.day}`), [['t2_alice', high.e.score]]);
  });

  test(`a save that keeps losing races gives up with a conflict ${as_}`, async () => {
    redis.conflictStyle = style;
    onDailyPost('t2_alice');
    const { dailySeed: seed } = await init();
    const key = `game:t2_alice:daily:${OLD_DAY}`;
    await post('/save', { mode: 'daily', seed, moves: '' });
    const meddle = async () => {
      redis.setNow(key, redis.strings.get(key)!); // same value, but a write
      redis.beforeExec = meddle;
    };
    redis.beforeExec = meddle;
    const e = playToEnd(seed);
    const r = await api.request('/save', {
      method: 'POST',
      body: JSON.stringify({ mode: 'daily', seed, moves: e.moves.slice(0, 2) }),
    });
    redis.beforeExec = null;
    if (style === 'throw') {
      // indistinguishable from an outage: the client retries later
      assert.equal(r.status, 500);
    } else {
      const body = (await r.json()) as ErrorResponse;
      assert.equal(r.status, 409);
      assert.equal(body.message, 'the game was changed in another window');
      assert.equal(body.game?.seed, seed);
    }
    assert.equal((await init()).daily?.moves, '');
  });
}

// -- daily post retries ------------------------------------------------------

const runTask = (data?: Record<string, unknown>) =>
  schedulerRoutes.request('/daily-post', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'daily-post', data }),
  });

test('a failed daily post is retried for the same date', async () => {
  const errors = quiet();
  try {
    reddit.failSubmitPost = 1;
    const before = Date.now();
    assert.equal((await runTask()).status, 200);
    assert.equal(reddit.submitted.length, 0);
    assert.equal(scheduler.jobs.length, 1);
    const job = scheduler.jobs[0]!;
    const key = dailyKey(new Date(before + 5 * 60 * 1000));
    assert.deepEqual(job.data, { dateKey: key, attempt: 1 });
    assert.ok(Math.abs(job.runAt.getTime() - before - DAILY_POST_RETRY_MS) < 5000);
    // the retry posts it, and schedules nothing more
    await runTask(job.data as Record<string, unknown>);
    assert.equal(reddit.submitted.length, 1);
    assert.equal(reddit.submitted[0]!.title.startsWith('Primrose Daily: '), true);
    assert.equal(scheduler.jobs.length, 1);
    // a late duplicate retry does not post twice
    await runTask(job.data as Record<string, unknown>);
    assert.equal(reddit.submitted.length, 1);
  } finally {
    errors.mock.restore();
  }
});

test('daily post retries stop after the last attempt', async () => {
  const errors = quiet();
  try {
    reddit.failSubmitPost = 1;
    await runTask({ dateKey: '2026-12-06', attempt: DAILY_POST_RETRIES });
    assert.equal(scheduler.jobs.length, 0);
    reddit.failSubmitPost = 1;
    await runTask({ dateKey: '2026-12-06', attempt: DAILY_POST_RETRIES - 1 });
    assert.deepEqual(scheduler.jobs[0]!.data, { dateKey: '2026-12-06', attempt: DAILY_POST_RETRIES });
  } finally {
    errors.mock.restore();
  }
});

// -- a free game finished on one device while another started a new one ----

test('a free game finished offline still posts after another device starts a new one', async () => {
  as('t2_alice');
  const old = await startFree();
  const e = playToEnd(old.seed);
  // device A saved some progress, then went offline and finished the game
  await post('/save', { mode: 'free', seed: old.seed, moves: e.moves.slice(0, 4) });
  // device B starts a new free game meanwhile
  const fresh = await startFree();
  const kept = `game:t2_alice:free:${old.seed}`;
  const expiry = redis.expirations.get(kept)!.getTime() - Date.now();
  assert.ok(Math.abs(expiry - 30 * 24 * 60 * 60 * 1000) < 5000);
  // device A reconnects
  const r = await post<SubmitResponse>('/submit', { mode: 'free', seed: old.seed, moves: e.moves });
  assert.equal(r.status, 200);
  assert.equal(r.body.score, e.score);
  assert.deepEqual(boardEntries('lb:all'), [['t2_alice', e.score]]);
  assert.equal(JSON.parse(redis.strings.get(kept)!).done, true);
  // B's new game is untouched
  assert.deepEqual((await init()).free, fresh);
  // a retry of A's submission changes nothing
  assert.equal((await post<SubmitResponse>('/submit', { mode: 'free', seed: old.seed, moves: e.moves })).body.score, e.score);
  assert.deepEqual(boardEntries('lb:all'), [['t2_alice', e.score]]);
});

test('saves of a replaced free game are still refused, with the new game', async () => {
  as('t2_alice');
  const old = await startFree();
  const e = playToEnd(old.seed);
  const fresh = await startFree();
  const r = await post<ErrorResponse>('/save', { mode: 'free', seed: old.seed, moves: e.moves.slice(0, 4) });
  assert.equal(r.status, 409);
  assert.equal(r.body.game?.seed, fresh.seed);
});

test('a replaced free game is checked like any other', async () => {
  as('t2_alice');
  const old = await startFree();
  const e = playToEnd(old.seed);
  await post('/save', { mode: 'free', seed: old.seed, moves: e.moves.slice(0, 6) });
  await startFree();
  // a history that doesn't continue the kept one
  const other = playToEnd(old.seed, 7);
  if (other.moves.slice(0, 6) !== e.moves.slice(0, 6)) {
    const r = await post<ErrorResponse>('/submit', { mode: 'free', seed: old.seed, moves: other.moves });
    assert.equal(r.status, 409);
  }
  const bad = await post<ErrorResponse>('/submit', { mode: 'free', seed: old.seed, moves: e.moves.slice(0, 6) + '!!' });
  assert.equal(bad.status, 400);
  assert.deepEqual(boardEntries('lb:all'), []);
});

test('finished, expired and unknown free games are not kept', async () => {
  as('t2_alice');
  // a finished game is already on the board; nothing to keep
  const done = await startFree();
  const e = playToEnd(done.seed);
  await post('/submit', { mode: 'free', seed: done.seed, moves: e.moves });
  await startFree();
  assert.equal(redis.strings.has(`game:t2_alice:free:${done.seed}`), false);
  // an unfinished one is kept for 30 days only
  const old = await startFree();
  const fresh = await startFree();
  redis.expirations.set(`game:t2_alice:free:${old.seed}`, new Date(Date.now() - 1));
  const late = await post<ErrorResponse>('/submit', { mode: 'free', seed: old.seed, moves: playToEnd(old.seed).moves });
  assert.equal(late.status, 409);
  assert.equal(late.body.game?.seed, fresh.seed);
  // and a seed that was never this player's game
  const unknown = await post<ErrorResponse>('/submit', { mode: 'free', seed: 12345, moves: '' });
  assert.equal(unknown.status, 409);
});

test('progress saved while a new game starts is kept with the replaced game', async () => {
  as('t2_alice');
  const old = await startFree();
  const e = playToEnd(old.seed);
  await post('/save', { mode: 'free', seed: old.seed, moves: e.moves.slice(0, 2) });
  redis.beforeExec = async () => {
    assert.equal((await post('/save', { mode: 'free', seed: old.seed, moves: e.moves.slice(0, 6) })).status, 200);
  };
  const fresh = await startFree();
  assert.equal(redis.conflicts, 1);
  assert.equal(JSON.parse(redis.strings.get(`game:t2_alice:free:${old.seed}`)!).moves, e.moves.slice(0, 6));
  assert.deepEqual((await init()).free, fresh);
});

test('a submission that keeps losing races is retried, not refused', async () => {
  onDailyPost('t2_alice');
  const { dailySeed: seed } = await init();
  const e = playToEnd(seed);
  const meddle = async () => {
    redis.incrByNow('lbv:t2_alice', 1);
    redis.beforeExec = meddle;
  };
  redis.beforeExec = meddle;
  const r = await api.request('/submit', { method: 'POST', body: JSON.stringify({ mode: 'daily', seed, moves: e.moves }) });
  redis.beforeExec = null;
  assert.equal(r.status, 503);
  assert.equal((await init()).daily?.done, false);
  assert.equal((await post('/submit', { mode: 'daily', seed, moves: e.moves })).status, 200);
});

test('a post made by a run that then failed is not made again', async () => {
  const errors = quiet();
  try {
    // the post and its id are stored, but caching which daily it plays fails
    redis.failOnce = 'set:postdaily:';
    assert.equal((await runTask({ dateKey: '2026-12-06' })).status, 200);
    assert.equal(reddit.submitted.length, 1);
    assert.equal(scheduler.jobs.length, 0);
    // a retry, or the mod menu, finds the same post
    const again = await ensureDailyPost('2026-12-06');
    assert.equal(again.created, false);
    assert.equal(reddit.submitted.length, 1);
  } finally {
    errors.mock.restore();
  }
});

test('storing the new post id is retried rather than giving up the claim', async () => {
  redis.failOnce = 'set:dailypost:2026-12-06';
  // (the claim itself is an nx write to the same key: let it through first)
  const claim = redis.set.bind(redis);
  let calls = 0;
  redis.set = async (key, value, opts) => {
    if (key === 'dailypost:2026-12-06' && calls++ === 0) {
      const saved = redis.failOnce;
      redis.failOnce = null;
      try {
        return await claim(key, value, opts);
      } finally {
        redis.failOnce = saved;
      }
    }
    return claim(key, value, opts);
  };
  try {
    const made = await ensureDailyPost('2026-12-06');
    assert.equal(made.created, true);
    assert.equal(redis.strings.get('dailypost:2026-12-06'), made.id);
    assert.equal((await ensureDailyPost('2026-12-06')).id, made.id);
    assert.equal(reddit.submitted.length, 1);
  } finally {
    redis.set = claim;
  }
});

// -- a post whose id was never stored ---------------------------------------

/** a post made by an earlier run that couldn't store its id (Redis down) */
const lostPost = async (key: string) => {
  redis.failing = false;
  await ensureDailyPost(key).catch(() => {});
  const old = Date.now() - 2 * 60_000;
  redis.setNow(`dailypost:${key}`, `pending:${old}:lost`);
};

test('a stale claim finds the post an earlier run made, instead of posting again', async () => {
  // the first run makes the post, but every attempt to store its id fails
  const realSet = redis.set.bind(redis);
  redis.set = async (k, v, o) => {
    if (k === 'dailypost:2026-12-06' && !v.startsWith('pending:')) throw new Error('redis unavailable');
    return realSet(k, v, o);
  };
  await assert.rejects(ensureDailyPost('2026-12-06'));
  redis.set = realSet;
  assert.equal(reddit.submitted.length, 1);
  // a retry after the claim goes stale
  const claim = redis.strings.get('dailypost:2026-12-06')!;
  redis.setNow('dailypost:2026-12-06', claim.replace(/^pending:\d+/, `pending:${Date.now() - 2 * 60_000}`));
  const again = await ensureDailyPost('2026-12-06');
  assert.deepEqual(again, { id: reddit.submitted[0]!.id, created: false });
  assert.equal(reddit.submitted.length, 1);
  assert.equal(redis.strings.get('dailypost:2026-12-06'), again.id);
  assert.equal(redis.strings.get(`postdaily:${again.id}`), '2026-12-06');
});

test('a stale claim with no post behind it posts', async () => {
  redis.setNow('dailypost:2026-12-06', `pending:${Date.now() - 2 * 60_000}:crashed`);
  // other accounts' posts, and the app's post for another day, don't count
  reddit.otherPosts.push({ id: 't3_user', title: `Primrose Daily: ${formatDailyKey('2026-12-06')}`, authorName: 'someone' });
  await ensureDailyPost('2026-12-05');
  const made = await ensureDailyPost('2026-12-06');
  assert.equal(made.created, true);
  assert.equal(reddit.submitted.length, 2);
});

test('if the subreddit cannot be checked, nothing is posted and the mod menu says why', async () => {
  const errors = quiet();
  const key = dailyKey(new Date());
  try {
    await lostPost(key);
    const before = reddit.submitted.length;
    reddit.failListing = 10;
    await assert.rejects(ensureDailyPost(key), /couldn't check whether the daily post/);
    assert.equal(reddit.submitted.length, before);
    // the mod menu (for today) explains
    context.postId = undefined;
    const r = await menuRoutes.request('/post-create', { method: 'POST' });
    assert.match(((await r.json()) as { showToast: string }).showToast, /Couldn't check whether today's post already exists/);
    // the scheduler retries later
    await runTask({ dateKey: key });
    assert.equal(scheduler.jobs.length, 1);
    assert.equal(reddit.submitted.length, before);
    reddit.failListing = 0;
  } finally {
    errors.mock.restore();
  }
});
