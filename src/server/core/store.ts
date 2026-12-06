// Redis persistence: saved games, settings and leaderboards.
// Redis is scoped per app installation, so boards are per subreddit.

import { redis, type TxClientLike } from '@devvit/web/server';
import type {
  GameMode,
  LeaderboardResponse,
  SavedGame,
  ScoreEntry,
  Settings,
} from '../../shared/api.ts';
import { LEADERBOARD_SIZE } from '../../shared/api.ts';
import { fnv1a32, sanitizeSettings } from '../../shared/rules.ts';

const gameKey = (userId: string, mode: GameMode, dateKey: string) =>
  mode === 'daily' ? `game:${userId}:daily:${dateKey}` : `game:${userId}:free`;

/**
 * An unfinished free game replaced by a new one, kept for a while by seed:
 * another device may have finished it offline, and its score can still be
 * submitted when that device reconnects.
 */
export const replacedFreeKey = (userId: string, seed: number) => `game:${userId}:free:${seed}`;
export const REPLACED_FREE_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

export const loadGame = async (
  userId: string,
  mode: GameMode,
  dateKey: string
): Promise<SavedGame | null> => {
  const raw = await redis.get(gameKey(userId, mode, dateKey));
  return raw ? (JSON.parse(raw) as SavedGame) : null;
};

/** What `updateGame`'s decision writes, atomically, and what it returns. */
export type GameUpdate<R> = {
  result: R;
  /** the game's new state */
  game?: SavedGame;
  /** more writes in the same transaction (the leaderboards) */
  also?: (tx: TxClientLike) => Promise<void>;
};

/** another request kept changing the game while this one was deciding */
export const CONFLICT = Symbol('conflict');

const UPDATE_ATTEMPTS = 3;

/**
 * Reads a game, decides what to write, and writes it only if no other
 * request changed the game (or `alsoWatch` keys) in between: two tabs or
 * devices playing the same game. If one did, the decision is made again from
 * the new state, so a stale request is refused instead of overwriting newer
 * progress.
 *
 * Every transaction here queues at least one command (a game write, or the
 * leaderboard version bump in `scoreWrites`), so a successful `exec` returns
 * a non-empty array. Devvit's client always returns an array, and Redis
 * reports a conflict as a nil reply, so a conflict may arrive as null, as an
 * empty array, or as a thrown error: all three are treated as "not committed,
 * decide again". If every attempt throws, the last error is passed on, and
 * the client retries the request later.
 */
export const updateGame = async <R>(
  userId: string,
  mode: GameMode,
  dateKey: string,
  decide: (current: SavedGame | null) => Promise<GameUpdate<R>>,
  alsoWatch: string[] = []
): Promise<R | typeof CONFLICT> => updateGameAt(gameKey(userId, mode, dateKey), decide, alsoWatch);

/** `updateGame` for a game stored under `key` (a replaced free game) */
export const updateGameAt = async <R>(
  key: string,
  decide: (current: SavedGame | null) => Promise<GameUpdate<R>>,
  alsoWatch: string[] = [],
  expiration?: Date
): Promise<R | typeof CONFLICT> => {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < UPDATE_ATTEMPTS; attempt++) {
    const tx = await redis.watch(key, ...alsoWatch);
    let update: GameUpdate<R>;
    try {
      const raw = await redis.get(key);
      update = await decide(raw ? (JSON.parse(raw) as SavedGame) : null);
    } catch (e) {
      await tx.unwatch();
      throw e;
    }
    if (!update.game && !update.also) {
      await tx.unwatch();
      return update.result;
    }
    await tx.multi();
    if (update.game) {
      await tx.set(key, JSON.stringify(update.game), expiration ? { expiration } : undefined);
    }
    if (update.also) await update.also(tx);
    let replies: unknown[] | null;
    try {
      replies = await tx.exec();
    } catch (e) {
      lastError = e;
      continue;
    }
    lastError = null;
    if (replies && replies.length > 0) return update.result;
  }
  if (lastError) throw lastError;
  return CONFLICT;
};

/**
 * Bumped by every score write, and watched by every submission: two
 * submissions for the same player (two games, two windows) both read the
 * player's best before writing, so they must not both commit.
 */
export const boardVersionKey = (userId: string) => `lbv:${userId}`;

/** Daily seed: hash of the date and a per-install random salt. */
export const getDailySeed = async (dateKey: string): Promise<number> => {
  let salt = await redis.get('daily:salt');
  if (!salt) {
    salt = Math.floor(Math.random() * 2 ** 32).toString(36) + Date.now().toString(36);
    // first writer wins, so concurrent requests agree on the salt
    await redis.set('daily:salt', salt, { nx: true });
    salt = (await redis.get('daily:salt')) ?? salt;
  }
  return fnv1a32(`${salt}:${dateKey}`);
};

export const randomSeed = (): number => Math.floor(Math.random() * 2 ** 32) >>> 0;

export const loadSettings = async (userId: string): Promise<Settings> => {
  const raw = await redis.get(`settings:${userId}`);
  return sanitizeSettings(raw ? JSON.parse(raw) : null);
};

export const storeSettings = async (userId: string, s: Settings): Promise<void> => {
  await redis.set(`settings:${userId}`, JSON.stringify(s));
};

// -- leaderboards ------------------------------------------------------------

const allTimeKey = 'lb:all';
const todayKey = (dateKey: string) => `lb:day:${dateKey}`;
const replaysKey = (boardKey: string) => `${boardKey}:replays`;

/**
 * The leaderboard writes for a finished game, to run inside the game's
 * transaction (`updateGame`): the game is marked finished only together with
 * its score. A board is written if the score beats or ties the player's best,
 * so recording the same game again repairs a missing entry and changes
 * nothing else.
 */
export const scoreWrites = async (
  userId: string,
  mode: GameMode,
  dateKey: string,
  score: Pick<ScoreEntry, 'name' | 'score' | 'seed' | 'moves'>
): Promise<(tx: TxClientLike) => Promise<void>> => {
  const entry: ScoreEntry =
    mode === 'daily' ? { ...score, mode, dateKey } : { ...score, mode };
  // each daily's board lives on with its post
  const boards = mode === 'daily' ? [allTimeKey, todayKey(dateKey)] : [allTimeKey];
  const bests = await Promise.all(boards.map((b) => redis.zScore(b, userId)));
  const toWrite = boards.filter((_, i) => bests[i] === undefined || bests[i]! <= entry.score);
  return async (tx) => {
    // always, even when no board changes: see boardVersionKey and updateGame
    await tx.incrBy(boardVersionKey(userId), 1);
    for (const board of toWrite) {
      await tx.zAdd(board, { member: userId, score: entry.score });
      await tx.hSet(replaysKey(board), { [userId]: JSON.stringify(entry) });
    }
  };
};

const topOf = async (boardKey: string): Promise<ScoreEntry[]> => {
  const top = await redis.zRange(boardKey, 0, LEADERBOARD_SIZE - 1, {
    by: 'rank',
    reverse: true,
  });
  if (top.length === 0) return [];
  const raw = await redis.hMGet(
    replaysKey(boardKey),
    top.map((t) => t.member)
  );
  const out: ScoreEntry[] = [];
  for (const r of raw) if (r) out.push(JSON.parse(r) as ScoreEntry);
  return out;
};

/**
 * Everyone on a daily plays the same seed, so a daily's moves reproduce its
 * score exactly. They are only sent to viewers who have finished that daily.
 * Free-play seeds are unique per game, so those replays are always shown.
 */
const redactDailies = async (
  boards: ScoreEntry[][],
  viewerId: string | undefined
): Promise<ScoreEntry[][]> => {
  const finished = new Map<string, Promise<boolean>>();
  const hasFinished = (key: string) => {
    let p = finished.get(key);
    if (!p) {
      p = viewerId
        ? loadGame(viewerId, 'daily', key).then((g) => g?.done === true)
        : Promise.resolve(false);
      finished.set(key, p);
    }
    return p;
  };
  const visible = async (e: ScoreEntry) => {
    if (e.mode === 'free') return true;
    // entries from before scores were tagged can't be checked
    return e.dateKey !== undefined && hasFinished(e.dateKey);
  };
  return Promise.all(
    boards.map((board) =>
      Promise.all(
        board.map(async (e) => ((await visible(e)) ? e : { ...e, moves: '', locked: true }))
      )
    )
  );
};

/** The all-time board and the board of one daily, as `viewerId` may see them. */
export const getLeaderboard = async (
  dateKey: string,
  viewerId: string | undefined
): Promise<LeaderboardResponse> => {
  const [allTime, today] = await Promise.all([topOf(allTimeKey), topOf(todayKey(dateKey))]);
  // entries on a daily's board are from that daily, whatever their tags say
  const daily = today.map((e) => ({ ...e, mode: 'daily' as const, dateKey }));
  const [a, t] = await redactDailies([allTime, daily], viewerId);
  return { type: 'leaderboard', dateKey, allTime: a!, today: t! };
};
