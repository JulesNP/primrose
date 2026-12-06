import { context, reddit, redis } from '@devvit/web/server';
import type { T3 } from '@devvit/web/shared';
import { dailyKey, formatDailyKey, resolvePostDailyKey } from '../../shared/rules.ts';

const postKey = (key: string) => `dailypost:${key}`;
/** reverse mapping: which daily a post plays */
const postDailyKey = (postId: string) => `postdaily:${postId}`;

/**
 * The daily the current post plays, never taken from the client:
 * 1. the date in the post's data (daily posts), else
 * 2. the date cached for this post id, else
 * 3. the daily that was running when the post was created (posts made
 *    before daily posts existed), cached for next time.
 * Requests outside a post get today's daily. A failed lookup throws rather
 * than guess, so a save can never land on the wrong day's game.
 */
export const currentPostDaily = async (): Promise<string> => {
  const todayKey = dailyKey(new Date());
  const fromData = (context.postData as Record<string, unknown> | undefined)?.dailyKey;
  if (fromData !== undefined) return resolvePostDailyKey(context.postData, todayKey);
  const postId = context.postId;
  if (!postId) return todayKey;
  try {
    let key = await redis.get(postDailyKey(postId));
    if (!key) {
      const post = await reddit.getPostById(postId as T3);
      key = dailyKey(post.createdAt);
      await redis.set(postDailyKey(postId), key);
    }
    return resolvePostDailyKey({ dailyKey: key }, todayKey);
  } catch (e) {
    console.error(`couldn't find the daily for post ${postId}: ${e}`);
    throw e;
  }
};

/**
 * Creates the post for a daily game, at most once per daily. The scheduler,
 * the install trigger and the mod menu can all ask for the same day.
 * Returns the post id, and whether this call created it.
 */
export const ensureDailyPost = async (
  key: string = dailyKey(new Date())
): Promise<{ id: string; created: boolean }> => {
  const existing = await redis.get(postKey(key));
  if (existing && !existing.startsWith('pending:')) return { id: existing, created: false };

  // claim the day so concurrent callers don't create duplicate posts
  const token = `pending:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  if (!existing) await redis.set(postKey(key), token, { nx: true });
  const owner = await redis.get(postKey(key));
  if (owner !== token) {
    if (owner && !owner.startsWith('pending:')) return { id: owner, created: false };
    // another request is still creating it, or a stale claim from a failed attempt
    const stale = owner ? Date.now() - Number(owner.split(':')[1]) > 60_000 : true;
    if (!stale) throw new Error(`daily post for ${key} is being created`);
    // A stale claim may hide a post that was made but whose id couldn't be
    // stored. Check the subreddit before posting again; if that can't be
    // checked, don't post (a moderator can retry from the menu).
    if (owner) {
      const found = await findDailyPost(key);
      if (found) {
        await redis.set(postKey(key), found);
        await redis.set(postDailyKey(found), key).catch(() => {});
        return { id: found, created: false };
      }
    }
    await redis.set(postKey(key), token);
  }

  let post: { id: string };
  try {
    post = await reddit.submitCustomPost({
      title: dailyTitle(key),
      postData: { dailyKey: key },
    });
  } catch (e) {
    // no post was made: let a retry try again
    await redis.del(postKey(key));
    throw e;
  }
  // The post exists now, so the claim is never released: releasing it would
  // let a retry make a second post. Recording its id is retried a few times.
  await retrying(() => redis.set(postKey(key), post.id));
  // only a shortcut: the post's own data says which daily it plays
  try {
    await redis.set(postDailyKey(post.id), key);
  } catch (e) {
    console.error(`couldn't record the daily of post ${post.id}: ${e}`);
  }
  return { id: post.id, created: true };
};

const dailyTitle = (key: string) => `Primrose Daily: ${formatDailyKey(key)}`;

/** how many of the subreddit's newest posts are searched for a lost daily post */
const RECONCILE_SCAN = 100;

/**
 * Looks for the app's own post for `key` among the subreddit's newest posts.
 * Throws if the subreddit can't be read, so a caller never posts blind.
 */
/** ensureDailyPost couldn't tell whether the post already exists, so made none */
export class DailyPostUncertain extends Error {}

const findDailyPost = async (key: string): Promise<string | null> => {
  try {
    const app = await reddit.getAppUser();
    const subredditName = context.subredditName;
    if (!app || !subredditName) throw new Error('no app account or subreddit');
    const posts = await reddit.getNewPosts({ subredditName, limit: RECONCILE_SCAN }).all();
    const title = dailyTitle(key);
    return posts.find((p) => p.authorName === app.username && p.title === title)?.id ?? null;
  } catch (e) {
    throw new DailyPostUncertain(
      `couldn't check whether the daily post for ${key} already exists, so it wasn't posted again (${e})`
    );
  }
};

const retrying = async <T>(f: () => Promise<T>, attempts = 3): Promise<T> => {
  for (let i = 1; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (i >= attempts) throw e;
    }
  }
};
