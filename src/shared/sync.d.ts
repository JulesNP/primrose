import type { GameMode, SavedGame } from './api.ts';
/** The newest history of one game that the server should have. */
export type SyncJob = {
    mode: GameMode;
    seed: number;
    moves: string;
    /** game over: post the score rather than just save */
    submit: boolean;
};
export type SyncHooks = {
    send(job: SyncJob): Promise<unknown>;
    /** network failures and server errors are retried; refusals are not */
    isRetryable(e: unknown): boolean;
    /** `recovered` is set on the first success after a failure */
    onSent(job: SyncJob, result: unknown, recovered: boolean): void;
    /**
     * The server refused the job; it is not retried. `newer` is a later job
     * for the same game, queued while this one was in flight, which is still
     * to be sent (see `afterRefusal`).
     */
    onDropped(job: SyncJob, e: unknown, newer: SyncJob | undefined): void;
    /** a retryable failure; `failures` counts them since the last success */
    onRetrying(job: SyncJob, e: unknown, failures: number): void;
    /** how long the server asked to wait before retrying (Retry-After), if it did */
    retryAfterMs?(e: unknown): number | undefined;
    setTimer(fn: () => void, ms: number): () => void;
};
export declare const RETRY_MIN_MS = 2000;
export declare const RETRY_MAX_MS = 60000;
/** the longest Retry-After honored, in case a server asks for something silly */
export declare const RETRY_AFTER_MAX_MS: number;
/** the wait before retry number `failures`: backoff, or longer if the server asks */
export declare const retryDelay: (failures: number, retryAfterMs?: number) => number;
/**
 * Sends jobs one at a time, in order. Only the newest job per game is kept,
 * since each one carries the whole history. Retryable failures back off
 * (2 s doubling to 60 s) and keep retrying until they succeed; `wake()`
 * retries at once (e.g. when the browser comes back online).
 */
export declare class SyncQueue {
    private jobs;
    private chain;
    private draining;
    private cancelTimer;
    private failures;
    private hooks;
    constructor(hooks: SyncHooks);
    /** the job waiting for `seed`, if any */
    pendingFor(seed: number): SyncJob | undefined;
    get pending(): SyncJob[];
    /** queues a job, replacing any older one for the same game */
    put(job: SyncJob): void;
    /** forgets a game's waiting job (an abandoned game's progress) */
    drop(seed: number): void;
    /** retries now instead of waiting out the backoff */
    wake(): void;
    /**
     * Runs `task` after everything queued so far has been tried once, with no
     * job sent while it runs. Used to start a new free game only after the
     * old game's requests.
     */
    exclusive<T>(task: () => Promise<T>): Promise<T>;
    private kick;
    /** sends waiting jobs in order until done, or until one must be retried */
    private drain;
}
/** A job kept in the browser until the server has it; `at` orders them. */
export type Backup = SyncJob & {
    at?: number;
};
/**
 * Adds or replaces the backup of `job`'s game, keeping at most `keep`. Over
 * the limit, the oldest progress saves go first, and finished scores only
 * when nothing else is left: a score can't be replayed from anywhere else.
 * (Seeds are numeric keys, which objects list in numeric order, so the
 * order kept here is the explicit `at`.)
 */
export declare const addBackup: (all: Record<string, Backup>, job: SyncJob, now: number, keep: number) => Record<string, Backup>;
/**
 * What the client does when the server refuses a job:
 * - `keep`: a finished game's score was queued while an older save of it was
 *   in flight. The save's refusal (say, another device started a new free
 *   game) says nothing about the score, which the server may still accept
 *   (it keeps replaced free games), so the score and its backup stay queued.
 * - `adopt`: this copy is out of date; switch to the server's game.
 * - `drop`: any other refusal; give up on the job and report it.
 */
export declare const afterRefusal: (newer: SyncJob | undefined, serverGame: SavedGame | null | undefined) => "keep" | "adopt" | "drop";
/**
 * At startup, whether an unsent history saved in the browser should replace
 * the server's copy: only if it continues the same unfinished game further.
 * Anything else (another device got further, the game was finished, a
 * different game) means the backup is stale.
 */
export declare const shouldResumeBackup: (server: SavedGame, backup: {
    seed: number;
    moves: string;
}) => boolean;
