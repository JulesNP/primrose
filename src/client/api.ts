// Thin fetch wrappers for the Devvit server endpoints.

import type {
  ErrorResponse,
  GameMode,
  InitResponse,
  LeaderboardResponse,
  NewFreeResponse,
  Settings,
  SubmitResponse,
} from '../shared/api.ts';

/** A request the server answered with an error (as opposed to a network failure). */
export class ApiError extends Error {
  readonly status: number;
  /** the error response's body (see ErrorResponse) */
  readonly body: ErrorResponse | null;
  /** from a Retry-After header */
  readonly retryAfterMs: number | undefined;
  constructor(status: number, message: string, body: ErrorResponse | null = null, retryAfterMs?: number) {
    super(message);
    this.status = status;
    this.body = body;
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * Network failures, server errors and rate limiting (429) are worth
 * retrying; rejected requests aren't.
 */
export const isRetryable = (e: unknown): boolean =>
  !(e instanceof ApiError) || e.status >= 500 || e.status === 429;

export const retryAfterMs = (e: unknown): number | undefined =>
  e instanceof ApiError ? e.retryAfterMs : undefined;

/** Retry-After is seconds, or an HTTP date */
export const parseRetryAfter = (value: string | null, now = Date.now()): number | undefined => {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
};

/** Retries network failures and server errors a couple of times. */
export const withRetry = async <T>(f: () => Promise<T>, attempts = 3): Promise<T> => {
  for (let i = 1; ; i++) {
    try {
      return await f();
    } catch (e) {
      // a long Retry-After is left to the caller (the sync queue waits it out)
      const wait = retryAfterMs(e) ?? 0;
      if (i >= attempts || !isRetryable(e) || wait > 10_000) throw e;
      await new Promise((r) => setTimeout(r, Math.max(1000 * 2 ** (i - 1), wait)));
    }
  }
};

const call = async <T>(path: string, body?: unknown): Promise<T> => {
  const res = await fetch(`/api/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? null : JSON.stringify(body),
  });
  if (!res.ok) {
    let body: ErrorResponse | null = null;
    try {
      body = (await res.json()) as ErrorResponse;
    } catch {
      // not json
    }
    throw new ApiError(res.status, body?.message ?? `${res.status}`, body, parseRetryAfter(res.headers.get('Retry-After')));
  }
  return (await res.json()) as T;
};

export const api = {
  init: () => call<InitResponse>('init'),
  save: (mode: GameMode, seed: number, moves: string) =>
    call<{ ok: true }>('save', { mode, seed, moves }),
  newFree: () => call<NewFreeResponse>('new-free', {}),
  submit: (mode: GameMode, seed: number, moves: string) =>
    call<SubmitResponse>('submit', { mode, seed, moves }),
  leaderboard: () => call<LeaderboardResponse>('leaderboard'),
  settings: (s: Settings) => call<{ ok: true }>('settings', s),
};
