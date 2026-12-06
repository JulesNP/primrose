import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedTransition, validateMoves, fnv1a32, utcDateKey, dailyKey, sanitizeSettings, resolvePostDailyKey, formatDailyKey, shortDailyLabel } from './rules.ts';

test('history may grow', () => {
  assert.ok(isAllowedTransition('', 'AB'));
  assert.ok(isAllowedTransition('AB', 'ABCDE'));
});

test('first piece of a pair may be undone, nothing else', () => {
  assert.ok(isAllowedTransition('ABC', 'AB'));
  assert.ok(isAllowedTransition('ABC', 'ABDE'));
  assert.ok(!isAllowedTransition('ABCD', 'ABC'));
  assert.ok(!isAllowedTransition('ABCD', 'ABCE'.slice(0, 3) + 'X'));
  assert.ok(!isAllowedTransition('ABC', 'A'));
});

test('validateMoves rejects garbage and illegal play', () => {
  assert.equal(validateMoves(1, '', 'A!').ok, false);
  assert.equal(validateMoves(1, '', 'AA').ok, false);
  assert.equal(validateMoves(1, 'AB', 'C').ok, false);
  const v = validateMoves(1, '', 'AB');
  assert.ok(v.ok && v.engine.moves === 'AB');
});

test('daily key and seed are stable', () => {
  assert.equal(utcDateKey(new Date(Date.UTC(2026, 11, 6, 23, 59))), '2026-12-06');
  assert.equal(fnv1a32('a'), 0xe40c292c);
});

test('daily game rolls over at noon UTC', () => {
  assert.equal(dailyKey(new Date(Date.UTC(2026, 11, 6, 11, 59, 59))), '2026-12-05');
  assert.equal(dailyKey(new Date(Date.UTC(2026, 11, 6, 12, 0, 0))), '2026-12-06');
  assert.equal(dailyKey(new Date(Date.UTC(2026, 11, 7, 0, 30))), '2026-12-06');
  assert.equal(dailyKey(new Date(Date.UTC(2027, 0, 1, 6))), '2026-12-31');
});

test('settings are sanitized', () => {
  assert.deepEqual(sanitizeSettings(null), { colorblind: false, sound: true, turbo: true });
  assert.deepEqual(sanitizeSettings({ colorblind: false, sound: true }), { colorblind: false, sound: true, turbo: true });
  assert.equal(sanitizeSettings({ turbo: false }).turbo, false);
  assert.deepEqual(sanitizeSettings({ colorblind: true, sound: false, turbo: true }), { colorblind: true, sound: false, turbo: true });
  assert.equal(sanitizeSettings({ turbo: 'no' }).turbo, true);
});

test('a post plays the daily stored in its post data', () => {
  assert.equal(resolvePostDailyKey({ dailyKey: '2026-12-01' }, '2026-12-06'), '2026-12-01');
  assert.equal(resolvePostDailyKey({ dailyKey: '2026-12-06' }, '2026-12-06'), '2026-12-06');
  // legacy posts and bad data fall back to the current daily
  assert.equal(resolvePostDailyKey(undefined, '2026-12-06'), '2026-12-06');
  assert.equal(resolvePostDailyKey({ dailyKey: 'tomorrow' }, '2026-12-06'), '2026-12-06');
  // never a future daily
  assert.equal(resolvePostDailyKey({ dailyKey: '2026-12-07' }, '2026-12-06'), '2026-12-06');
});

test('daily labels', () => {
  assert.equal(formatDailyKey('2026-12-06'), 'December 6, 2026');
  assert.equal(shortDailyLabel('2027-01-15'), 'jan 15');
});
