// Server-side rules for accepting a player's updated move history.

import { PrimroseEngine } from './engine.ts';
import { isValidMoveString } from './base49.ts';
import type { Settings } from './api.ts';

export const MAX_MOVES = 20000;

/**
 * A saved history may only grow, except that the first piece of an
 * unfinished pair (odd length) may be taken back. That is the original
 * game's one-step undo. Anything else would let a player rewrite a game.
 */
export const isAllowedTransition = (prev: string, next: string): boolean => {
  if (next.startsWith(prev)) return true;
  return prev.length % 2 === 1 && next.startsWith(prev.slice(0, -1));
};

/** the refusal for a history that doesn't continue the stored one */
export const HISTORY_REWRITTEN = 'move history rewritten';

export type Validated =
  | { ok: true; engine: PrimroseEngine }
  | { ok: false; reason: string };

/** Checks format, transition and legality (via full replay). */
export const validateMoves = (
  seed: number,
  prev: string,
  next: string
): Validated => {
  if (next.length > MAX_MOVES || !isValidMoveString(next)) {
    return { ok: false, reason: 'malformed moves' };
  }
  if (!isAllowedTransition(prev, next)) {
    return { ok: false, reason: HISTORY_REWRITTEN };
  }
  try {
    return { ok: true, engine: PrimroseEngine.replay(seed, next) };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : 'illegal move' };
  }
};

/** 32-bit FNV-1a, used to derive the daily seed. */
export const fnv1a32 = (s: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
};

export const utcDateKey = (d: Date): string => d.toISOString().slice(0, 10);

/** Hour (UTC) at which a new daily game starts. */
export const DAILY_ROLLOVER_HOUR_UTC = 12;

/**
 * Key of the daily game in effect at time d. A daily runs from noon UTC
 * to noon UTC and is named after the date on which it started.
 */
export const dailyKey = (d: Date): string =>
  utcDateKey(new Date(d.getTime() - DAILY_ROLLOVER_HOUR_UTC * 60 * 60 * 1000));

export const DEFAULT_SETTINGS: Settings = { colorblind: false, sound: true, turbo: true };

/** Coerces stored or posted settings to a valid Settings object. */
export const sanitizeSettings = (input: unknown): Settings => {
  const o = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  return {
    colorblind: o.colorblind === true,
    sound: o.sound !== false,
    // on unless turned off
    turbo: typeof o.turbo === 'boolean' ? o.turbo : DEFAULT_SETTINGS.turbo,
  };
};

const DAILY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The daily a post plays. Daily posts carry `{ dailyKey }` in their post
 * data; posts without it (created before daily posts existed) play the
 * current daily. Keys from the future are never honored.
 */
export const resolvePostDailyKey = (postData: unknown, todayKey: string): string => {
  const k =
    typeof postData === 'object' && postData !== null
      ? (postData as Record<string, unknown>).dailyKey
      : undefined;
  return typeof k === 'string' && DAILY_KEY_RE.test(k) && k <= todayKey ? k : todayKey;
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'] as const;

/** "December 6, 2026" for "2026-12-06" */
export const formatDailyKey = (key: string): string => {
  const [y, m, d] = key.split('-').map(Number);
  return `${MONTHS[(m ?? 1) - 1]} ${d}, ${y}`;
};

/** "dec 6", short enough for the game's sprite font */
export const shortDailyLabel = (key: string): string => {
  const [, m, d] = key.split('-').map(Number);
  return `${MONTHS[(m ?? 1) - 1]!.slice(0, 3).toLowerCase()} ${d}`;
};
