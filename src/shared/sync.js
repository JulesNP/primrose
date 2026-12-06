// Getting a logged-in player's progress to the server over a bad connection.
// No DOM here, so it can be tested in Node with fake senders and timers.
import { isAllowedTransition } from "./rules.js";
export const RETRY_MIN_MS = 2_000;
export const RETRY_MAX_MS = 60_000;
/** the longest Retry-After honored, in case a server asks for something silly */
export const RETRY_AFTER_MAX_MS = 10 * 60_000;
/** the wait before retry number `failures`: backoff, or longer if the server asks */
export const retryDelay = (failures, retryAfterMs) => Math.max(Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (failures - 1)), Math.min(RETRY_AFTER_MAX_MS, retryAfterMs ?? 0));
/**
 * Sends jobs one at a time, in order. Only the newest job per game is kept,
 * since each one carries the whole history. Retryable failures back off
 * (2 s doubling to 60 s) and keep retrying until they succeed; `wake()`
 * retries at once (e.g. when the browser comes back online).
 */
export class SyncQueue {
    jobs = new Map();
    chain = Promise.resolve();
    draining = false;
    cancelTimer = null;
    failures = 0;
    hooks;
    constructor(hooks) {
        this.hooks = hooks;
    }
    /** the job waiting for `seed`, if any */
    pendingFor(seed) {
        return this.jobs.get(seed);
    }
    get pending() {
        return [...this.jobs.values()];
    }
    /** queues a job, replacing any older one for the same game */
    put(job) {
        const old = this.jobs.get(job.seed);
        // once a game is over, its score must still be posted
        if (old?.submit && !job.submit)
            return;
        this.jobs.delete(job.seed);
        this.jobs.set(job.seed, job);
        // while backing off, the timer sends it; don't hammer a dead connection
        if (!this.cancelTimer)
            this.kick();
    }
    /** forgets a game's waiting job (an abandoned game's progress) */
    drop(seed) {
        this.jobs.delete(seed);
    }
    /** retries now instead of waiting out the backoff */
    wake() {
        if (this.cancelTimer) {
            this.cancelTimer();
            this.cancelTimer = null;
        }
        this.kick();
    }
    /**
     * Runs `task` after everything queued so far has been tried once, with no
     * job sent while it runs. Used to start a new free game only after the
     * old game's requests.
     */
    exclusive(task) {
        const run = this.chain.then(() => this.drain()).then(task);
        this.chain = run.then(() => { }, () => { });
        return run;
    }
    kick() {
        if (this.draining)
            return;
        this.draining = true;
        this.chain = this.chain.then(async () => {
            await this.drain();
            this.draining = false;
            // jobs put while the last request was in flight
            if (this.jobs.size > 0 && !this.cancelTimer)
                this.kick();
        });
    }
    /** sends waiting jobs in order until done, or until one must be retried */
    async drain() {
        for (;;) {
            const job = this.jobs.values().next().value;
            if (!job)
                return;
            try {
                const result = await this.hooks.send(job);
                if (this.jobs.get(job.seed) === job)
                    this.jobs.delete(job.seed);
                const recovered = this.failures > 0;
                this.failures = 0;
                this.hooks.onSent(job, result, recovered);
            }
            catch (e) {
                if (!this.hooks.isRetryable(e)) {
                    const waiting = this.jobs.get(job.seed);
                    if (waiting === job)
                        this.jobs.delete(job.seed);
                    this.hooks.onDropped(job, e, waiting === job ? undefined : waiting);
                    continue;
                }
                this.failures++;
                this.hooks.onRetrying(job, e, this.failures);
                const delay = retryDelay(this.failures, this.hooks.retryAfterMs?.(e));
                if (this.cancelTimer)
                    this.cancelTimer();
                this.cancelTimer = this.hooks.setTimer(() => {
                    this.cancelTimer = null;
                    this.kick();
                }, delay);
                return;
            }
        }
    }
}
/**
 * Adds or replaces the backup of `job`'s game, keeping at most `keep`. Over
 * the limit, the oldest progress saves go first, and finished scores only
 * when nothing else is left: a score can't be replayed from anywhere else.
 * (Seeds are numeric keys, which objects list in numeric order, so the
 * order kept here is the explicit `at`.)
 */
export const addBackup = (all, job, now, keep) => {
    const others = Object.values(all).filter((b) => b.seed !== job.seed);
    const at = Math.max(now, ...others.map((b) => (b.at ?? 0) + 1));
    const entries = [...others, { ...job, at }];
    const evictFirst = (b) => (b.submit ? 1 : 0);
    const byEviction = [...entries].sort((a, b) => evictFirst(a) - evictFirst(b) || (a.at ?? 0) - (b.at ?? 0));
    const evicted = new Set(byEviction.slice(0, Math.max(0, entries.length - keep)));
    return Object.fromEntries(entries.filter((b) => !evicted.has(b)).map((b) => [String(b.seed), b]));
};
/**
 * What the client does when the server refuses a job:
 * - `keep`: a finished game's score was queued while an older save of it was
 *   in flight. The save's refusal (say, another device started a new free
 *   game) says nothing about the score, which the server may still accept
 *   (it keeps replaced free games), so the score and its backup stay queued.
 * - `adopt`: this copy is out of date; switch to the server's game.
 * - `drop`: any other refusal; give up on the job and report it.
 */
export const afterRefusal = (newer, serverGame) => (newer?.submit ? 'keep' : serverGame ? 'adopt' : 'drop');
/**
 * At startup, whether an unsent history saved in the browser should replace
 * the server's copy: only if it continues the same unfinished game further.
 * Anything else (another device got further, the game was finished, a
 * different game) means the backup is stale.
 */
export const shouldResumeBackup = (server, backup) => !server.done &&
    backup.seed === server.seed &&
    backup.moves.length > server.moves.length &&
    isAllowedTransition(server.moves, backup.moves);
//# sourceMappingURL=sync.js.map