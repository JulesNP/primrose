// Reddit toasts for things the player needs to know (failed saves, scores
// that didn't post). Outside Reddit (local testing) they go to the console.

import { showToast } from '@devvit/web/client';

const lastShown = new Map<string, number>();

/** Shows a toast, at most once per `throttleMs` for the same text. */
export const notify = (text: string, throttleMs = 0): void => {
  const now = Date.now();
  const last = lastShown.get(text);
  if (last !== undefined && now - last < throttleMs) return;
  lastShown.set(text, now);
  try {
    showToast(text);
  } catch {
    console.info(`[toast] ${text}`);
  }
};
