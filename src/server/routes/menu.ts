import { Hono } from 'hono';
import type { UiResponse } from '@devvit/web/shared';
import { context } from '@devvit/web/server';
import { DailyPostUncertain, ensureDailyPost } from '../core/post.ts';

export const menu = new Hono();

/** Opens today's daily post, creating it if the scheduler hasn't yet. */
menu.post('/post-create', async (c) => {
  try {
    const post = await ensureDailyPost();
    return c.json<UiResponse>(
      { navigateTo: `https://reddit.com/r/${context.subredditName}/comments/${post.id}` },
      200
    );
  } catch (error) {
    console.error(`Error creating post: ${error}`);
    const message =
      error instanceof DailyPostUncertain
        ? "Couldn't check whether today's post already exists, so none was made. Check the subreddit, or try again in a few minutes."
        : 'Failed to create the daily post';
    return c.json<UiResponse>({ showToast: message }, 400);
  }
});
