import { PrimroseEngine } from './engine.ts';
import type { Settings } from './api.ts';
export declare const MAX_MOVES = 20000;
/**
 * A saved history may only grow, except that the first piece of an
 * unfinished pair (odd length) may be taken back. That is the original
 * game's one-step undo. Anything else would let a player rewrite a game.
 */
export declare const isAllowedTransition: (prev: string, next: string) => boolean;
/** the refusal for a history that doesn't continue the stored one */
export declare const HISTORY_REWRITTEN = "move history rewritten";
export type Validated = {
    ok: true;
    engine: PrimroseEngine;
} | {
    ok: false;
    reason: string;
};
/** Checks format, transition and legality (via full replay). */
export declare const validateMoves: (seed: number, prev: string, next: string) => Validated;
/** 32-bit FNV-1a, used to derive the daily seed. */
export declare const fnv1a32: (s: string) => number;
export declare const utcDateKey: (d: Date) => string;
/** Hour (UTC) at which a new daily game starts. */
export declare const DAILY_ROLLOVER_HOUR_UTC = 12;
/**
 * Key of the daily game in effect at time d. A daily runs from noon UTC
 * to noon UTC and is named after the date on which it started.
 */
export declare const dailyKey: (d: Date) => string;
export declare const DEFAULT_SETTINGS: Settings;
/** Coerces stored or posted settings to a valid Settings object. */
export declare const sanitizeSettings: (input: unknown) => Settings;
/**
 * The daily a post plays. Daily posts carry `{ dailyKey }` in their post
 * data; posts without it (created before daily posts existed) play the
 * current daily. Keys from the future are never honored.
 */
export declare const resolvePostDailyKey: (postData: unknown, todayKey: string) => string;
/** "December 6, 2026" for "2026-12-06" */
export declare const formatDailyKey: (key: string) => string;
/** "dec 6", short enough for the game's sprite font */
export declare const shortDailyLabel: (key: string) => string;
