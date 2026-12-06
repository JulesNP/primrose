import { Hono } from 'hono';
import { scheduler as jobs, type TaskRequest, type TaskResponse } from '@devvit/web/server';
import { dailyKey } from '../../shared/rules.ts';
import { ensureDailyPost } from '../core/post.ts';

export const scheduler = new Hono();

/** a failed daily post is retried this often, this many times (an hour) */
export const DAILY_POST_RETRY_MS = 10 * 60 * 1000;
export const DAILY_POST_RETRIES = 6;

type DailyPostData = { dateKey?: string; attempt?: number };

/**
 * Runs at the daily rollover (12:00 UTC) to post the new daily, and again
 * for retries if creating the post failed. ensureDailyPost never makes a
 * second post for the same day, so a late retry is harmless.
 */
scheduler.post('/daily-post', async (c) => {
  const req = await c.req.json<TaskRequest<DailyPostData>>().catch(() => null);
  const data = req?.data ?? {};
  // the cron run has no data; a few minutes of slack in case it fires just
  // before noon. Retries carry the date they are for.
  const key = data.dateKey ?? dailyKey(new Date(Date.now() + 5 * 60 * 1000));
  const attempt = data.attempt ?? 0;
  try {
    const post = await ensureDailyPost(key);
    console.log(`daily post for ${key}: ${post.id}${post.created ? ' (created)' : ''}`);
  } catch (error) {
    console.error(`Error creating daily post for ${key} (attempt ${attempt + 1}): ${error}`);
    if (attempt < DAILY_POST_RETRIES) {
      try {
        await jobs.runJob<DailyPostData>({
          name: 'daily-post',
          runAt: new Date(Date.now() + DAILY_POST_RETRY_MS),
          data: { dateKey: key, attempt: attempt + 1 },
        });
      } catch (e) {
        console.error(`Couldn't schedule a retry of the daily post for ${key}: ${e}`);
      }
    } else {
      console.error(`Gave up on the daily post for ${key}; use "Open today's Primrose Daily"`);
    }
  }
  return c.json<TaskResponse>({}, 200);
});
