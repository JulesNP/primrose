import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, isRetryable, parseRetryAfter } from './api.ts';

test('rate limiting and server errors are retried; refusals are not', () => {
  assert.equal(isRetryable(new TypeError('fetch failed')), true);
  assert.equal(isRetryable(new ApiError(429, 'slow down')), true);
  assert.equal(isRetryable(new ApiError(503, 'busy')), true);
  assert.equal(isRetryable(new ApiError(409, 'stale')), false);
  assert.equal(isRetryable(new ApiError(400, 'bad')), false);
});

test('Retry-After is read as seconds or a date', () => {
  const now = Date.parse('2026-12-06T12:00:00Z');
  assert.equal(parseRetryAfter('30', now), 30_000);
  assert.equal(parseRetryAfter('Sun, 06 Dec 2026 12:01:00 GMT', now), 60_000);
  assert.equal(parseRetryAfter('Sun, 06 Dec 2026 11:00:00 GMT', now), 0);
  assert.equal(parseRetryAfter(null, now), undefined);
  assert.equal(parseRetryAfter('soon', now), undefined);
});
