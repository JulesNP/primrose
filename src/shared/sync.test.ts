import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RETRY_AFTER_MAX_MS, SyncQueue, addBackup, afterRefusal, retryDelay, shouldResumeBackup, type Backup, type SyncJob } from './sync.ts';

class Refused extends Error {}

/** A queue whose sends and timers the test controls. */
const harness = () => {
  const sent: string[] = [];
  const events: string[] = [];
  let online = true;
  const timers: { fn: () => void; ms: number; cancelled: boolean }[] = [];
  const refuse = new Set<string>();
  const q = new SyncQueue({
    send: async (job) => {
      await Promise.resolve();
      if (!online) throw new Error('offline');
      if (refuse.has(job.moves)) throw new Refused('no');
      sent.push(`${job.submit ? 'submit' : 'save'} ${job.seed}:${job.moves}`);
      return 'ok';
    },
    isRetryable: (e) => !(e instanceof Refused),
    onSent: (job, _r, recovered) => events.push(`sent ${job.moves}${recovered ? ' (recovered)' : ''}`),
    onDropped: (job) => events.push(`dropped ${job.moves}`),
    onRetrying: (_job, _e, n) => events.push(`retrying ${n}`),
    setTimer: (fn, ms) => {
      const t = { fn, ms, cancelled: false };
      timers.push(t);
      return () => {
        t.cancelled = true;
      };
    },
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const fireTimer = async () => {
    const t = timers.filter((x) => !x.cancelled).pop();
    assert.ok(t, 'a retry is scheduled');
    t.cancelled = true;
    t.fn();
    await settle();
  };
  return {
    q, sent, events, timers, refuse, settle, fireTimer,
    setOnline: (v: boolean) => {
      online = v;
    },
  };
};

const save = (moves: string, seed = 1): SyncJob => ({ mode: 'daily', seed, moves, submit: false });
const submit = (moves: string, seed = 1): SyncJob => ({ mode: 'daily', seed, moves, submit: true });

test('jobs are sent in order', async () => {
  const h = harness();
  h.q.put(save('AB'));
  h.q.put(save('AB', 2));
  await h.settle();
  assert.deepEqual(h.sent, ['save 1:AB', 'save 2:AB']);
  assert.equal(h.q.pending.length, 0);
});

test('only the newest waiting history of a game is sent', async () => {
  const h = harness();
  h.q.put(save('AB'));
  h.q.put(save('ABCD'));
  h.q.put(save('ABCDEF'));
  await h.settle();
  assert.deepEqual(h.sent, ['save 1:ABCDEF']);
  // a history put while another is in flight follows it
  h.q.put(save('ABCDEFGH'));
  await Promise.resolve();
  h.q.put(save('ABCDEFGHIJ'));
  await h.settle();
  assert.deepEqual(h.sent, ['save 1:ABCDEF', 'save 1:ABCDEFGH', 'save 1:ABCDEFGHIJ']);
});

test('offline: backs off, keeps only the newest history, then catches up', async () => {
  const h = harness();
  h.setOnline(false);
  h.q.put(save('AB'));
  await h.settle();
  assert.deepEqual(h.events, ['retrying 1']);
  assert.equal(h.timers.at(-1)!.ms, 2000);
  // moves made while waiting replace the queued one, without new requests
  h.q.put(save('ABCD'));
  h.q.put(save('ABCDEF'));
  await h.settle();
  assert.deepEqual(h.events, ['retrying 1']);
  // still offline: the delay doubles
  await h.fireTimer();
  assert.equal(h.timers.at(-1)!.ms, 4000);
  await h.fireTimer();
  assert.equal(h.timers.at(-1)!.ms, 8000);
  h.setOnline(true);
  await h.fireTimer();
  assert.deepEqual(h.sent, ['save 1:ABCDEF']);
  assert.equal(h.events.at(-1), 'sent ABCDEF (recovered)');
});

test('the delay is capped at a minute', async () => {
  const h = harness();
  h.setOnline(false);
  h.q.put(save('AB'));
  await h.settle();
  for (let i = 0; i < 8; i++) await h.fireTimer();
  assert.equal(h.timers.at(-1)!.ms, 60_000);
});

test('wake retries at once', async () => {
  const h = harness();
  h.setOnline(false);
  h.q.put(save('AB'));
  await h.settle();
  h.setOnline(true);
  h.q.wake();
  await h.settle();
  assert.deepEqual(h.sent, ['save 1:AB']);
  // the cancelled backoff timer does nothing
  assert.ok(h.timers.every((t) => t.cancelled));
});

test('a game over is not replaced by a later save', async () => {
  const h = harness();
  h.setOnline(false);
  h.q.put(submit('ABCDEF'));
  await h.settle();
  h.q.put(save('ABCD'));
  h.setOnline(true);
  h.q.wake();
  await h.settle();
  assert.deepEqual(h.sent, ['submit 1:ABCDEF']);
});

test('a refused job is dropped and the rest still go', async () => {
  const h = harness();
  h.refuse.add('XY');
  h.q.put(save('XY', 1));
  h.q.put(save('AB', 2));
  await h.settle();
  assert.deepEqual(h.events, ['dropped XY', 'sent AB']);
  assert.deepEqual(h.sent, ['save 2:AB']);
});

test('exclusive tasks run after queued jobs', async () => {
  const h = harness();
  h.q.put(save('AB'));
  const order: string[] = [];
  const done = h.q.exclusive(async () => {
    order.push(`task after ${h.sent.length} sends`);
  });
  h.q.put(save('AB', 2));
  await done;
  await h.settle();
  assert.deepEqual(order, ['task after 2 sends']);
});

test('a dropped job is not sent', async () => {
  const h = harness();
  h.setOnline(false);
  h.q.put(save('AB'));
  await h.settle();
  h.q.drop(1);
  h.setOnline(true);
  h.q.wake();
  await h.settle();
  assert.deepEqual(h.sent, []);
});

test('a backup only resumes the same unfinished game, further along', () => {
  const server = { seed: 7, moves: 'ABCD', done: false, score: 0 };
  assert.equal(shouldResumeBackup(server, { seed: 7, moves: 'ABCDEF' }), true);
  // undoing the first tile of the server's last pair is still the same game
  assert.equal(shouldResumeBackup({ ...server, moves: 'ABC' }, { seed: 7, moves: 'ABDE' }), true);
  assert.equal(shouldResumeBackup(server, { seed: 7, moves: 'ABCD' }), false); // not further
  assert.equal(shouldResumeBackup(server, { seed: 7, moves: 'ABXY' }), false); // different moves
  assert.equal(shouldResumeBackup(server, { seed: 8, moves: 'ABCDEF' }), false); // other game
  assert.equal(shouldResumeBackup({ ...server, done: true }, { seed: 7, moves: 'ABCDEF' }), false);
});

/**
 * The client's refusal handling (game.ts onSyncRefused) against a server
 * that answers the first request only when told to.
 */
const clientHarness = () => {
  const sent: string[] = [];
  const backups = new Map<number, SyncJob>();
  const newGame = { seed: 2, moves: '', done: false, score: 0 };
  let release: ((outcome: 'ok' | 'stale') => void) | null = null;
  const q: SyncQueue = new SyncQueue({
    send: async (job) => {
      const outcome = release === null ? await new Promise<'ok' | 'stale'>((r) => (release = r)) : 'ok';
      if (outcome === 'stale') throw Object.assign(new Refused('replaced'), { game: newGame });
      sent.push(`${job.submit ? 'submit' : 'save'} ${job.seed}:${job.moves}`);
      backups.delete(job.seed);
      return 'ok';
    },
    isRetryable: (e) => !(e instanceof Refused),
    onSent: () => {},
    onDropped: (job, e, newer) => {
      const action = afterRefusal(newer, (e as { game?: typeof newGame }).game);
      if (action === 'keep') return;
      q.drop(job.seed);
      backups.delete(job.seed);
    },
    onRetrying: () => {},
    setTimer: () => () => {},
  });
  const queue = (job: SyncJob) => {
    backups.set(job.seed, job);
    q.put(job);
  };
  return { q, sent, backups, queue, answerFirst: (o: 'ok' | 'stale') => release!(o) };
};

const freeSave = (moves: string): SyncJob => ({ mode: 'free', seed: 1, moves, submit: false });
const freeSubmit = (moves: string): SyncJob => ({ mode: 'free', seed: 1, moves, submit: true });

test('a refused older save does not cancel the score queued behind it', async () => {
  const h = clientHarness();
  h.queue(freeSave('ABCD'));
  await new Promise((r) => setTimeout(r, 0));
  // the game ends while that save is in flight
  h.queue(freeSubmit('ABCDEF'));
  // another device started a new game: the old save is out of date
  h.answerFirst('stale');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.sent, ['submit 1:ABCDEF']);
  assert.equal(h.backups.size, 0);
});

test('a refused save with no score behind it switches to the server game', async () => {
  const h = clientHarness();
  h.queue(freeSave('ABCD'));
  await new Promise((r) => setTimeout(r, 0));
  h.queue(freeSave('ABCDEF'));
  h.answerFirst('stale');
  await new Promise((r) => setTimeout(r, 0));
  // the newer save is just as stale: dropped with its backup
  assert.deepEqual(h.sent, []);
  assert.equal(h.backups.size, 0);
  assert.equal(h.q.pending.length, 0);
});

test('afterRefusal', () => {
  const game = { seed: 2, moves: '', done: false, score: 0 };
  assert.equal(afterRefusal(freeSubmit('AB'), game), 'keep');
  assert.equal(afterRefusal(freeSubmit('AB'), undefined), 'keep');
  assert.equal(afterRefusal(freeSave('AB'), game), 'adopt');
  assert.equal(afterRefusal(undefined, game), 'adopt');
  assert.equal(afterRefusal(undefined, null), 'drop');
});

test('backups past the limit drop the oldest progress, never a newer score', () => {
  let all: Record<string, Backup> = {};
  // 20 saves with high seeds, then a finished game with a low seed
  for (let i = 0; i < 20; i++) all = addBackup(all, freeSaveOf(1000 + i), 100 + i, 20);
  all = addBackup(all, { mode: 'free', seed: 5, moves: 'AB', submit: true }, 500, 20);
  assert.equal(Object.keys(all).length, 20);
  assert.equal(all['5']?.submit, true);
  // the oldest save went, whatever its seed
  assert.equal(all['1000'], undefined);
  assert.ok(all['1019']);
});

test('scores are only evicted when nothing but scores is left', () => {
  let all: Record<string, Backup> = {};
  for (let i = 0; i < 3; i++) all = addBackup(all, { ...freeSaveOf(i), submit: true }, i, 3);
  all = addBackup(all, freeSaveOf(9), 10, 3);
  // a new save over the limit goes itself rather than push out a score
  assert.deepEqual(Object.keys(all).sort(), ['0', '1', '2']);
  all = addBackup(all, { ...freeSaveOf(7), submit: true }, 11, 3);
  assert.deepEqual(Object.keys(all).sort(), ['1', '2', '7']);
});

test('replacing a backup moves it to the newest, even with an equal clock', () => {
  let all: Record<string, Backup> = {};
  all = addBackup(all, freeSaveOf(1), 50, 2);
  all = addBackup(all, freeSaveOf(2), 50, 2);
  all = addBackup(all, { ...freeSaveOf(1), moves: 'ABCD' }, 50, 2);
  all = addBackup(all, freeSaveOf(3), 50, 2);
  assert.deepEqual(Object.keys(all).sort(), ['1', '3']);
  // backups written before `at` existed count as oldest
  const legacy = { 4: freeSaveOf(4) } as Record<string, Backup>;
  assert.deepEqual(Object.keys(addBackup(legacy, freeSaveOf(5), 1, 1)), ['5']);
});

test('retries wait at least as long as the server asks, within reason', () => {
  assert.equal(retryDelay(1), 2000);
  assert.equal(retryDelay(1, 30_000), 30_000);
  assert.equal(retryDelay(7, 1000), 60_000);
  assert.equal(retryDelay(1, 24 * 3600_000), RETRY_AFTER_MAX_MS);
});

test('the queue waits out Retry-After', async () => {
  const delays: number[] = [];
  let fail = true;
  const q = new SyncQueue({
    send: async () => {
      if (fail) throw new Error('429');
      return 'ok';
    },
    isRetryable: () => true,
    retryAfterMs: () => 45_000,
    onSent: () => {},
    onDropped: () => {},
    onRetrying: () => {},
    setTimer: (_fn, ms) => {
      delays.push(ms);
      fail = false;
      return () => {};
    },
  });
  q.put(freeSaveOf(1));
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(delays, [45_000]);
});

function freeSaveOf(seed: number): SyncJob {
  return { mode: 'free', seed, moves: 'AB', submit: false };
}

/** a queue on a fake clock whose sends fail with Retry-After until allowed */
const limitedHarness = () => {
  let clock = 1_000_000;
  let limitedUntil = 0;
  const sent: string[] = [];
  const attempts: string[] = [];
  const timers: { fn: () => void; at: number; cancelled: boolean }[] = [];
  const q = new SyncQueue({
    send: async (job) => {
      attempts.push(job.moves);
      await Promise.resolve();
      if (clock < limitedUntil) throw Object.assign(new Error('429'), { after: limitedUntil - clock });
      sent.push(job.moves);
      return 'ok';
    },
    isRetryable: () => true,
    retryAfterMs: (e) => (e as { after?: number }).after,
    onSent: () => {},
    onDropped: () => {},
    onRetrying: () => {},
    now: () => clock,
    setTimer: (fn, ms) => {
      const t = { fn, at: clock + ms, cancelled: false };
      timers.push(t);
      return () => {
        t.cancelled = true;
      };
    },
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  /** moves the clock on, firing timers that come due */
  const advance = async (ms: number) => {
    clock += ms;
    for (const t of timers) {
      if (!t.cancelled && t.at <= clock) {
        t.cancelled = true;
        t.fn();
        await settle();
      }
    }
  };
  return { q, sent, attempts, settle, advance, limit: (ms: number) => (limitedUntil = clock + ms), live: () => timers.filter((t) => !t.cancelled) };
};

test('wake does not send before the time the server asked for', async () => {
  const h = limitedHarness();
  h.limit(60_000);
  h.q.put(freeSaveOf(1));
  await h.settle();
  assert.deepEqual(h.sent, []);
  // back online / new game: still waits
  await h.advance(10_000);
  h.q.wake();
  await h.settle();
  h.q.put({ ...freeSaveOf(1), moves: 'ABCD' });
  await h.settle();
  assert.deepEqual(h.sent, []);
  assert.equal(h.live().length, 1);
  // a draining task doesn't send either
  await h.q.exclusive(async () => {});
  // no request at all after the one that was told to wait
  assert.deepEqual(h.attempts, ['AB']);
  // sent once the time comes
  await h.advance(50_000);
  assert.deepEqual(h.sent, ['ABCD']);
});

test('wake still skips ordinary backoff', async () => {
  let online = false;
  const sent: string[] = [];
  const q = new SyncQueue({
    send: async (job) => {
      if (!online) throw new Error('offline');
      sent.push(job.moves);
    },
    isRetryable: () => true,
    retryAfterMs: () => undefined,
    onSent: () => {},
    onDropped: () => {},
    onRetrying: () => {},
    setTimer: () => () => {},
  });
  q.put(freeSaveOf(1));
  await new Promise((r) => setTimeout(r, 0));
  online = true;
  q.wake();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sent, ['AB']);
});

test('a retry timer that fires a moment early waits again rather than spinning', async () => {
  const h = limitedHarness();
  h.limit(5_000);
  h.q.put(freeSaveOf(1));
  await h.settle();
  // fire the timer 1 ms before the deadline
  const t = h.live()[0]!;
  t.at -= 1;
  await h.advance(4_999);
  assert.deepEqual(h.sent, []);
  assert.equal(h.live().length, 1);
  await h.advance(1);
  assert.deepEqual(h.sent, ['AB']);
});
