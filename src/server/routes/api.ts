import { Hono } from 'hono';
import type { Context } from 'hono';
import { context, reddit } from '@devvit/web/server';
import type {
  ErrorResponse,
  GameMode,
  InitResponse,
  LeaderboardResponse,
  NewFreeResponse,
  SavedGame,
  SaveRequest,
  SaveResponse,
  SubmitRequest,
  SubmitResponse,
} from '../../shared/api.ts';
import {
  DEFAULT_SETTINGS,
  dailyKey,
  HISTORY_REWRITTEN,
  sanitizeSettings,
  validateMoves,
} from '../../shared/rules.ts';
import type { PrimroseEngine } from '../../shared/engine.ts';
import { currentPostDaily } from '../core/post.ts';
import {
  getDailySeed,
  getLeaderboard,
  CONFLICT,
  REPLACED_FREE_KEPT_MS,
  type GameUpdate,
  replacedFreeKey,
  updateGameAt,
  boardVersionKey,
  loadGame,
  loadSettings,
  randomSeed,
  scoreWrites,
  updateGame,
  storeSettings,
} from '../core/store.ts';

export const api = new Hono();

const fail = (c: Context, message: string, status: 400 | 401 | 404 | 409 = 400) =>
  c.json<ErrorResponse>({ status: 'error', message }, status);

/** 409: the client's copy is out of date; here is the current game */
const outOfDate = (c: Context, message: string, game: SavedGame | null) =>
  c.json<ErrorResponse>({ status: 'error', message, game }, 409);

const isMode = (m: unknown): m is GameMode => m === 'daily' || m === 'free';

const today = () => dailyKey(new Date());

/** The daily this post plays (see currentPostDaily), never from the client. */
const postDaily = currentPostDaily;

api.get('/init', async (c) => {
  const [dateKey, todayKey] = [await postDaily(), today()];
  const dailySeed = await getDailySeed(dateKey);
  const { userId } = context;
  if (!userId) {
    return c.json<InitResponse>({
      type: 'init',
      username: null,
      dateKey,
      todayKey,
      dailySeed,
      daily: null,
      free: null,
      settings: DEFAULT_SETTINGS,
    });
  }
  const [username, daily, free, settings] = await Promise.all([
    reddit.getCurrentUsername(),
    loadGame(userId, 'daily', dateKey),
    loadGame(userId, 'free', dateKey),
    loadSettings(userId),
  ]);
  return c.json<InitResponse>({
    type: 'init',
    username: username ?? null,
    dateKey,
    todayKey,
    dailySeed,
    daily: daily ?? { seed: dailySeed, moves: '', done: false, score: 0 },
    free,
    settings,
  });
});

type Refusal = { message: string; status: 400 | 404; stale?: never } | { message: string; stale: SavedGame };
const refuse = (message: string, status: 400 | 404 = 400): { result: Refusal } => ({
  result: { message, status },
});
/** the request's game is behind the stored one, which the client should load */
const stale = (message: string, current: SavedGame): { result: Refusal } => ({
  result: { message, stale: current },
});
const isRefusal = (r: unknown): r is Refusal => typeof r === 'object' && r !== null && 'message' in r;

const answerRefusal = (c: Context, r: Refusal) =>
  r.stale ? outOfDate(c, r.message, r.stale) : fail(c, r.message, r.status);

/**
 * Checks a request's history against the stored game. Only histories that
 * can't come from normal play (malformed, illegal) are plain errors; a
 * history that isn't a continuation of the stored one is out of date.
 */
const checkMoves = (
  game: SavedGame,
  moves: string
): { ok: true; engine: PrimroseEngine } | { ok: false; refusal: { result: Refusal } } => {
  const v = validateMoves(game.seed, game.moves, moves);
  if (v.ok) return { ok: true, engine: v.engine };
  // malformed and illegal histories come first in validateMoves, so these
  // stay plain errors; only a well-formed history that diverges is stale
  return { ok: false, refusal: v.reason === HISTORY_REWRITTEN ? stale(v.reason, game) : refuse(v.reason) };
};

const CONFLICT_MESSAGE = 'the game was changed in another window';

/** The game a request is about, or a new daily if none is saved yet. */
const currentOrNewDaily = async (current: SavedGame | null, mode: GameMode, dateKey: string) =>
  current ??
  (mode === 'daily' ? { seed: await getDailySeed(dateKey), moves: '', done: false, score: 0 } : null);

/** Stores progress. The history is validated by replaying it. */
api.post('/save', async (c) => {
  const { userId } = context;
  if (!userId) return fail(c, 'not logged in', 401);
  const body = await c.req.json<SaveRequest>();
  if (!isMode(body.mode) || typeof body.moves !== 'string' || typeof body.seed !== 'number') {
    return fail(c, 'bad request');
  }
  const dateKey = await postDaily();
  const outcome = await updateGame<'ok' | Refusal>(userId, body.mode, dateKey, async (current) => {
    const game = await currentOrNewDaily(current, body.mode, dateKey);
    if (!game) return refuse('no free game in progress', 404);
    if (game.seed !== body.seed) return stale('that game was replaced by a newer one', game);
    if (game.done) return stale('game already finished', game);
    const check = checkMoves(game, body.moves);
    if (!check.ok) return check.refusal;
    return { result: 'ok' as const, game: { ...game, moves: body.moves, score: check.engine.score } };
  });
  if (outcome === CONFLICT) {
    return outOfDate(c, CONFLICT_MESSAGE, await loadGame(userId, body.mode, dateKey));
  }
  if (isRefusal(outcome)) return answerRefusal(c, outcome);
  return c.json<SaveResponse>({ type: 'save', ok: true });
});

/** Starts a new free-play game with a server-chosen seed. */
/**
 * Starts a new free game. An unfinished game it replaces is kept for a while
 * (see replacedFreeKey), in the same transaction, in case another device
 * finished it offline and has yet to submit it.
 */
api.post('/new-free', async (c) => {
  const { userId } = context;
  if (!userId) return fail(c, 'not logged in', 401);
  const game = { seed: randomSeed(), moves: '', done: false, score: 0 };
  const outcome = await updateGame(userId, 'free', today(), async (old) => ({
    result: 'ok' as const,
    game,
    also:
      old && !old.done
        ? async (tx) => {
            await tx.set(replacedFreeKey(userId, old.seed), JSON.stringify(old), {
              expiration: new Date(Date.now() + REPLACED_FREE_KEPT_MS),
            });
          }
        : undefined,
  }));
  if (outcome === CONFLICT) return fail(c, CONFLICT_MESSAGE, 409);
  return c.json<NewFreeResponse>({ type: 'newFree', game });
});

/**
 * Finishes a game. The server recomputes the score by replay, and marks the
 * game finished in the same transaction that records the score, so a failure
 * leaves both undone and the client's retry records it. Submitting a game
 * that is already finished records its stored result again, which repairs a
 * board entry lost before this was atomic and otherwise changes nothing.
 */
api.post('/submit', async (c) => {
  const { userId } = context;
  if (!userId) return fail(c, 'not logged in', 401);
  const body = await c.req.json<SubmitRequest>();
  if (!isMode(body.mode) || typeof body.moves !== 'string' || typeof body.seed !== 'number') {
    return fail(c, 'bad request');
  }
  const dateKey = await postDaily();
  const name = (await reddit.getCurrentUsername()) ?? 'anon';
  const finish = async (game: SavedGame): Promise<GameUpdate<number | Refusal>> => {
    if (game.done) {
      const { seed, moves, score } = game;
      return { result: score, also: await scoreWrites(userId, body.mode, dateKey, { name, score, seed, moves }) };
    }
    const check = checkMoves(game, body.moves);
    if (!check.ok) return check.refusal;
    if (!check.engine.gameOver) return refuse('game is not over');
    const score = check.engine.score;
    const entry = { name, score, seed: game.seed, moves: body.moves };
    return {
      result: score,
      game: { seed: game.seed, moves: body.moves, done: true, score },
      also: await scoreWrites(userId, body.mode, dateKey, entry),
    };
  };
  const watch = [boardVersionKey(userId)];
  let replaced = false;
  let outcome = await updateGame<number | Refusal>(userId, body.mode, dateKey, async (current) => {
    // a daily with no saved progress (every save failed) can still be submitted
    const game = await currentOrNewDaily(current, body.mode, dateKey);
    if (!game) return refuse('no game in progress', 404);
    if (game.seed !== body.seed) {
      replaced = body.mode === 'free';
      return stale('that game was replaced by a newer one', game);
    }
    return finish(game);
  }, watch);
  // a free game finished on a device that was offline while another device
  // started a new one: it is still kept, by seed, and can be finished
  if (replaced && isRefusal(outcome)) {
    const current = outcome;
    const archived = await updateGameAt<number | Refusal>(
      replacedFreeKey(userId, body.seed),
      async (old) => (old ? finish(old) : { result: current }),
      watch,
      new Date(Date.now() + REPLACED_FREE_KEPT_MS)
    );
    outcome = archived;
  }
  // a finished game's score is never given up: answered as a server error,
  // which the client retries later
  if (outcome === CONFLICT) return c.json<ErrorResponse>({ status: 'error', message: CONFLICT_MESSAGE }, 503);
  if (isRefusal(outcome)) return answerRefusal(c, outcome);
  return c.json<SubmitResponse>({
    type: 'submit',
    score: outcome,
    leaderboard: await getLeaderboard(dateKey, userId),
  });
});

api.get('/leaderboard', async (c) =>
  c.json<LeaderboardResponse>(await getLeaderboard(await postDaily(), context.userId))
);

api.post('/settings', async (c) => {
  const { userId } = context;
  if (!userId) return fail(c, 'not logged in', 401);
  await storeSettings(userId, sanitizeSettings(await c.req.json<unknown>()));
  return c.json({ type: 'settings', ok: true });
});
