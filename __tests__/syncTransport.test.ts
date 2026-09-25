/**
 * A dropped connection and a rejected row deserve opposite responses, and they
 * arrived looking identical. This pins the discrimination.
 */
import { isTransportFailure } from '../src/domain/transport';

describe('transport failures — retry these, and never call them errors', () => {
  test('the exact string that shipped to a user, in orange, on the settings screen', () => {
    expect(isTransportFailure(
      'vehicles: Error: fetch failed: UnexpectedException: cancelled (at ExpoModulesCore/Promise.swift:56)',
    )).toBe(true);
  });

  test.each([
    'TypeError: Network request failed',
    'fetch failed',
    'The request timed out',
    'The network connection was lost.',
    'Load failed',
  ])('%s', (m) => expect(isTransportFailure(m)).toBe(true));
});

describe('server rejections — retrying these is a loop', () => {
  test.each([
    'duplicate key value violates unique constraint "vehicles_pkey"',
    'new row violates row-level security policy for table "vehicles"',
    'null value in column "owner_id" violates not-null constraint',
    'invalid input syntax for type uuid: "nope"',
    'JWT expired',
  ])('%s', (m) => expect(isTransportFailure(m)).toBe(false));
});

test('a rejection is reported even when a transport failure happened too', () => {
  // The status line picks the actionable one out of a mixed batch rather than
  // whichever happened to fail first.
  const failures = [
    'fetch failed: cancelled',
    'Civic: duplicate key value violates unique constraint',
  ];
  const actionable = failures.find((f) => !isTransportFailure(f));
  expect(actionable).toContain('duplicate key');
  expect(failures.every((f) => isTransportFailure(f))).toBe(false);
});
