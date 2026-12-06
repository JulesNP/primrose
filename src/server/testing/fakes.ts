import assert from 'node:assert/strict';
// In-memory stand-ins for the Devvit server APIs the app uses (redis,
// reddit, context), for tests run with node:test module mocks.

type ZEntry = { member: string; score: number };

/** Each call yields to the event loop once, so concurrent callers interleave. */
const tick = () => new Promise<void>((r) => setImmediate(r));

type QueuedOp = () => unknown;

/** A transaction: `watch`ed keys, then `multi`, queued writes, `exec`. */
export class FakeTx {
  private queued: QueuedOp[] = [];
  private queuing = false;
  private redis: FakeRedis;
  private watched: Map<string, number>;
  constructor(redis: FakeRedis, keys: string[]) {
    this.redis = redis;
    this.watched = new Map(keys.map((k) => [k, redis.version(k)]));
  }
  async multi(): Promise<void> {
    await tick();
    this.queuing = true;
  }
  private queue(op: QueuedOp): this {
    if (!this.queuing) throw new Error('write outside multi');
    this.queued.push(op);
    return this;
  }
  async set(key: string, value: string, opts?: { expiration?: Date }): Promise<this> {
    return this.queue(() => this.redis.setNow(key, value, opts?.expiration));
  }
  async zAdd(key: string, ...entries: ZEntry[]): Promise<this> {
    return this.queue(() => this.redis.zAddNow(key, entries));
  }
  async hSet(key: string, fields: Record<string, string>): Promise<this> {
    return this.queue(() => this.redis.hSetNow(key, fields));
  }
  async incrBy(key: string, value: number): Promise<this> {
    return this.queue(() => this.redis.incrByNow(key, value));
  }
  /**
   * If a watched key changed since `watch`, nothing is written, and the
   * conflict is reported the way `redis.conflictStyle` says.
   */
  async exec(): Promise<unknown[] | null> {
    await tick();
    const hook = this.redis.beforeExec;
    this.redis.beforeExec = null;
    if (hook) await hook();
    this.redis.checkFail('exec');
    for (const [k, v] of this.watched) {
      if (this.redis.version(k) === v) continue;
      this.redis.conflicts++;
      if (this.redis.conflictStyle === 'throw') throw new Error('transaction aborted');
      return this.redis.conflictStyle === 'null' ? null : [];
    }
    return this.queued.map((op) => op());
  }
  async unwatch(): Promise<this> {
    await tick();
    return this;
  }
  async discard(): Promise<void> {
    await tick();
  }
}

export class FakeRedis {
  strings = new Map<string, string>();
  zsets = new Map<string, Map<string, number>>();
  hashes = new Map<string, Map<string, string>>();
  private versions = new Map<string, number>();
  /** when set, every call throws (to simulate an outage) */
  failing = false;
  /** the named operation throws once (e.g. 'exec', 'zScore') */
  failOnce: string | null = null;
  /** runs once just before the next `exec`: a competing request */
  beforeExec: (() => Promise<void>) | null = null;
  /** transactions started (watch calls) */
  watchCount = 0;
  /** transactions aborted by a conflict */
  conflicts = 0;
  /**
   * How an aborted transaction's exec reports it. Devvit's client always
   * returns an array, so the real signal is probably 'empty' or 'throw'; the
   * server handles all three.
   */
  conflictStyle: 'empty' | 'null' | 'throw' = 'empty';

  clear(): void {
    this.strings.clear();
    this.zsets.clear();
    this.hashes.clear();
    this.versions.clear();
    this.expirations.clear();
    this.watchCount = 0;
    this.conflicts = 0;
    this.conflictStyle = 'empty';
  }

  version(key: string): number {
    return this.versions.get(key) ?? 0;
  }
  private bump(key: string): void {
    this.versions.set(key, this.version(key) + 1);
  }
  checkFail(name: string): void {
    if (this.failOnce === name) {
      this.failOnce = null;
      throw new Error(`injected failure: ${name}`);
    }
  }

  private async op(name = ''): Promise<void> {
    await tick();
    if (this.failing) throw new Error('redis unavailable');
    this.checkFail(name);
  }

  async watch(...keys: string[]): Promise<FakeTx> {
    await this.op('watch');
    this.watchCount++;
    return new FakeTx(this, keys);
  }

  /** expiry times set with `expiration`; get treats expired keys as missing */
  expirations = new Map<string, Date>();
  setNow(key: string, value: string, expiration?: Date): string {
    if (expiration) this.expirations.set(key, expiration);
    else this.expirations.delete(key);
    this.strings.set(key, value);
    this.bump(key);
    return 'OK';
  }
  zAddNow(key: string, entries: ZEntry[]): number {
    let z = this.zsets.get(key);
    if (!z) this.zsets.set(key, (z = new Map()));
    for (const e of entries) z.set(e.member, e.score);
    this.bump(key);
    return entries.length;
  }
  incrByNow(key: string, value: number): number {
    const n = Number(this.strings.get(key) ?? '0') + value;
    this.setNow(key, String(n));
    return n;
  }
  hSetNow(key: string, fields: Record<string, string>): number {
    let h = this.hashes.get(key);
    if (!h) this.hashes.set(key, (h = new Map()));
    for (const [f, v] of Object.entries(fields)) h.set(f, v);
    this.bump(key);
    return Object.keys(fields).length;
  }

  async get(key: string): Promise<string | undefined> {
    await this.op();
    const expiry = this.expirations.get(key);
    if (expiry && expiry.getTime() <= Date.now()) return undefined;
    return this.strings.get(key);
  }

  async set(key: string, value: string, opts?: { nx?: boolean }): Promise<string> {
    await this.op('set');
    // 'set:<key prefix>' fails one write to matching keys
    if (this.failOnce?.startsWith('set:') && key.startsWith(this.failOnce.slice(4))) this.checkFail(this.failOnce);
    if (opts?.nx && this.strings.has(key)) return '';
    return this.setNow(key, value);
  }

  async del(...keys: string[]): Promise<void> {
    await this.op('del');
    for (const k of keys) {
      this.strings.delete(k);
      this.bump(k);
    }
  }

  async zScore(key: string, member: string): Promise<number | undefined> {
    await this.op('zScore');
    return this.zsets.get(key)?.get(member);
  }

  async zAdd(key: string, ...entries: ZEntry[]): Promise<number> {
    await this.op('zAdd');
    return this.zAddNow(key, entries);
  }

  async zRange(
    key: string,
    start: number,
    stop: number,
    opts?: { by?: 'rank'; reverse?: boolean }
  ): Promise<ZEntry[]> {
    await this.op();
    const all = [...(this.zsets.get(key) ?? new Map<string, number>())].map(
      ([member, score]) => ({ member, score })
    );
    // redis orders equal scores by member
    all.sort((a, b) => a.score - b.score || (a.member < b.member ? -1 : 1));
    if (opts?.reverse) all.reverse();
    return all.slice(start, stop + 1);
  }

  async hSet(key: string, fields: Record<string, string>): Promise<number> {
    await this.op('hSet');
    return this.hSetNow(key, fields);
  }

  async hMGet(key: string, fields: string[]): Promise<(string | null)[]> {
    await this.op();
    const h = this.hashes.get(key);
    return fields.map((f) => h?.get(f) ?? null);
  }
}

export class FakeScheduler {
  jobs: { name: string; runAt: Date; data?: unknown }[] = [];
  async runJob(job: { name: string; runAt: Date; data?: unknown }): Promise<string> {
    await tick();
    this.jobs.push(job);
    return `job${this.jobs.length}`;
  }
}

export class FakeReddit {
  /** the next call to getCurrentUsername throws */
  failUsernameOnce = false;
  /** the next n calls to submitCustomPost throw */
  failSubmitPost = 0;
  usernames = new Map<string, string>();
  postCreated = new Map<string, Date>();
  submitted: { id: string; title: string; postData: unknown }[] = [];
  getPostByIdCalls = 0;
  /** posts by other accounts, newest last */
  otherPosts: { id: string; title: string; authorName: string }[] = [];
  /** the next n listings of new posts throw */
  failListing = 0;
  static readonly APP_USER = 'primrosegame';
  private ctx: FakeContext;
  constructor(ctx: FakeContext) {
    this.ctx = ctx;
  }

  async getCurrentUsername(): Promise<string | undefined> {
    await tick();
    if (this.failUsernameOnce) {
      this.failUsernameOnce = false;
      throw new Error('injected failure: username');
    }
    return this.ctx.userId ? this.usernames.get(this.ctx.userId) : undefined;
  }

  async getPostById(id: string): Promise<{ id: string; createdAt: Date }> {
    await tick();
    this.getPostByIdCalls++;
    const createdAt = this.postCreated.get(id);
    if (!createdAt) throw new Error(`no post ${id}`);
    return { id, createdAt };
  }

  async getAppUser(): Promise<{ username: string }> {
    await tick();
    return { username: FakeReddit.APP_USER };
  }

  getNewPosts(opts: { subredditName?: string; limit?: number }): {
    all(): Promise<{ id: string; title: string; authorName: string }[]>;
  } {
    return {
      all: async () => {
        await tick();
        if (this.failListing > 0) {
          this.failListing--;
          throw new Error('injected failure: getNewPosts');
        }
        assert(opts.subredditName === this.ctx.subredditName, 'lists this subreddit');
        const mine = this.submitted.map((p) => ({ id: p.id, title: p.title, authorName: FakeReddit.APP_USER }));
        return [...mine, ...this.otherPosts].reverse().slice(0, opts.limit ?? 100);
      },
    };
  }

  async submitCustomPost(opts: { title: string; postData?: unknown }): Promise<{ id: string }> {
    await tick();
    if (this.failSubmitPost > 0) {
      this.failSubmitPost--;
      throw new Error('injected failure: submitCustomPost');
    }
    const id = `t3_fake${this.submitted.length + 1}`;
    this.submitted.push({ id, title: opts.title, postData: opts.postData });
    this.postCreated.set(id, new Date());
    return { id };
  }
}

/** The request context; tests set the fields a request would carry. */
export type FakeContext = {
  userId: string | undefined;
  postId: string | undefined;
  postData: Record<string, unknown> | undefined;
  subredditName: string;
};

export const makeFakes = () => {
  const context: FakeContext = {
    userId: undefined,
    postId: undefined,
    postData: undefined,
    subredditName: 'testsub',
  };
  const redis = new FakeRedis();
  const reddit = new FakeReddit(context);
  const scheduler = new FakeScheduler();
  /** clears all state; the objects stay the same, since the mocked module holds them */
  const reset = () => {
    Object.assign(context, { userId: undefined, postId: undefined, postData: undefined });
    redis.clear();
    redis.failing = false;
    redis.failOnce = null;
    redis.beforeExec = null;
    reddit.failUsernameOnce = false;
    reddit.failSubmitPost = 0;
    scheduler.jobs.length = 0;
    reddit.usernames.clear();
    reddit.postCreated.clear();
    reddit.submitted.length = 0;
    reddit.getPostByIdCalls = 0;
  };
  return { context, redis, reddit, scheduler, reset };
};
