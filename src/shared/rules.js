// Server-side rules for accepting a player's updated move history.
import { PrimroseEngine } from "./engine.js";
import { isValidMoveString } from "./base49.js";
export const MAX_MOVES = 20000;
/**
 * A saved history may only grow, except that the first piece of an
 * unfinished pair (odd length) may be taken back. That is the original
 * game's one-step undo. Anything else would let a player rewrite a game.
 */
export const isAllowedTransition = (prev, next) => {
    if (next.startsWith(prev))
        return true;
    return prev.length % 2 === 1 && next.startsWith(prev.slice(0, -1));
};
/** the refusal for a history that doesn't continue the stored one */
export const HISTORY_REWRITTEN = 'move history rewritten';
/** Checks format, transition and legality (via full replay). */
export const validateMoves = (seed, prev, next) => {
    if (next.length > MAX_MOVES || !isValidMoveString(next)) {
        return { ok: false, reason: 'malformed moves' };
    }
    if (!isAllowedTransition(prev, next)) {
        return { ok: false, reason: HISTORY_REWRITTEN };
    }
    try {
        return { ok: true, engine: PrimroseEngine.replay(seed, next) };
    }
    catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : 'illegal move' };
    }
};
/** 32-bit FNV-1a, used to derive the daily seed. */
export const fnv1a32 = (s) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
};
export const utcDateKey = (d) => d.toISOString().slice(0, 10);
/** Hour (UTC) at which a new daily game starts. */
export const DAILY_ROLLOVER_HOUR_UTC = 12;
/**
 * Key of the daily game in effect at time d. A daily runs from noon UTC
 * to noon UTC and is named after the date on which it started.
 */
export const dailyKey = (d) => utcDateKey(new Date(d.getTime() - DAILY_ROLLOVER_HOUR_UTC * 60 * 60 * 1000));
export const DEFAULT_SETTINGS = { colorblind: false, sound: true, turbo: true };
/** Coerces stored or posted settings to a valid Settings object. */
export const sanitizeSettings = (input) => {
    const o = typeof input === 'object' && input !== null ? input : {};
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
export const resolvePostDailyKey = (postData, todayKey) => {
    const k = typeof postData === 'object' && postData !== null
        ? postData.dailyKey
        : undefined;
    return typeof k === 'string' && DAILY_KEY_RE.test(k) && k <= todayKey ? k : todayKey;
};
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
    'August', 'September', 'October', 'November', 'December'];
/** "December 6, 2026" for "2026-12-06" */
export const formatDailyKey = (key) => {
    const [y, m, d] = key.split('-').map(Number);
    return `${MONTHS[(m ?? 1) - 1]} ${d}, ${y}`;
};
/** "dec 6", short enough for the game's sprite font */
export const shortDailyLabel = (key) => {
    const [, m, d] = key.split('-').map(Number);
    return `${MONTHS[(m ?? 1) - 1].slice(0, 3).toLowerCase()} ${d}`;
};
//# sourceMappingURL=rules.js.map