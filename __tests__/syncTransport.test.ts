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

/**
 * A reflashed board reported the old version everywhere except live
 * diagnostics, and the cause was the one synced table with no last-write-wins
 * rule.
 */
import { remoteDeviceIsFresher } from '../src/domain/transport';

describe('a device row from the mirror must not overwrite a fresher local one', () => {
  test('the reported case: reflashed to 0.7.0, cloud still holds 0.4.0', () => {
    // Connect writes 0.7.0 locally with a current last_seen_at. The cloud row
    // was last written before the reflash. Taking it back put 0.4.0 on every
    // stored view while the live characteristic said 0.7.0.
    const local = { last_seen_at: 1_790_000_000, firmware: '0.7.0' };
    const remote = { last_seen_at: 1_789_000_000, firmware: '0.4.0' };
    expect(remoteDeviceIsFresher(remote, local)).toBe(false);
  });

  test('a genuinely newer remote still wins — another phone saw it more recently', () => {
    expect(remoteDeviceIsFresher({ last_seen_at: 2000 }, { last_seen_at: 1000 })).toBe(true);
  });

  test('no local row at all means take the remote — this is the restore case', () => {
    expect(remoteDeviceIsFresher({ last_seen_at: 1 }, null)).toBe(true);
    expect(remoteDeviceIsFresher({ last_seen_at: null }, undefined)).toBe(true);
  });

  test('a tie goes to the remote: equal stamps are the same observation', () => {
    expect(remoteDeviceIsFresher({ last_seen_at: 5 }, { last_seen_at: 5 })).toBe(true);
  });

  test('a missing stamp is treated as the beginning of time, not as fresh', () => {
    // A local row with no last_seen_at has never been observed, so anything
    // the mirror knows is better.
    expect(remoteDeviceIsFresher({ last_seen_at: 1 }, { last_seen_at: null })).toBe(true);
    // ...and a remote with no stamp cannot displace a real observation.
    expect(remoteDeviceIsFresher({ last_seen_at: null }, { last_seen_at: 1 })).toBe(false);
  });
});

/**
 * appA:APP-06 item 5. A server-side statement timeout is the server REFUSING
 * the work - a query that is too big - not the network dropping it. Retrying
 * it is a loop, and hiding it behind "nothing is lost" buries the one message
 * that says what to fix. It used to match /timeout/ and be classed a blip.
 */
describe('a statement timeout is a surfaced error, not a retried blip', () => {
  test.each([
    'canceling statement due to statement timeout',
    'ERROR: 57014: canceling statement due to statement timeout',
    'statement timeout',
  ])('%s', (m) => expect(isTransportFailure(m)).toBe(false));

  test('while a plain network timeout is still a transport failure', () => {
    expect(isTransportFailure('The request timed out')).toBe(true);
    expect(isTransportFailure('timeout of 10000ms exceeded')).toBe(true);
  });
});

/**
 * appB:APP-ID item 2. The BLE scan's "deviceId" is the 4-hex suffix of the
 * advert name ('BBUD-96AE'), not the 12-hex device id; the old inline guard
 * compared '96AE' with a 12-hex id, was always true, and retired a board that
 * was not being replaced. These helpers keep the two shapes apart.
 */
import {
  isDeviceId, isAdvertSuffixShaped, shouldRetireReplaced, commissionDeviceId,
} from '../src/domain/transport';

describe('device id versus advert suffix', () => {
  test('isDeviceId: exactly 12 hex characters', () => {
    expect(isDeviceId('441d645096ae')).toBe(true);
    expect(isDeviceId('441D645096AE')).toBe(true);
    expect(isDeviceId('96AE')).toBe(false);
    expect(isDeviceId('441d645096a')).toBe(false);
    expect(isDeviceId('441d645096aez')).toBe(false);
    expect(isDeviceId('')).toBe(false);
    expect(isDeviceId(null)).toBe(false);
    expect(isDeviceId(undefined)).toBe(false);
  });

  test('isAdvertSuffixShaped: exactly 4 hex characters', () => {
    expect(isAdvertSuffixShaped('96AE')).toBe(true);
    expect(isAdvertSuffixShaped('96ae')).toBe(true);
    expect(isAdvertSuffixShaped('441d645096ae')).toBe(false);
    expect(isAdvertSuffixShaped('96A')).toBe(false);
    expect(isAdvertSuffixShaped('BBUD')).toBe(false);
    expect(isAdvertSuffixShaped(null)).toBe(false);
  });

  test('shouldRetireReplaced: only when both are known and differ', () => {
    // The reported case: the same board reconnected; it must NOT retire itself.
    expect(shouldRetireReplaced('441d645096ae', '441d645096ae')).toBe(false);
    expect(shouldRetireReplaced('441d645096ae', 'aabbcc010203')).toBe(true);
    expect(shouldRetireReplaced(null, 'aabbcc010203')).toBe(false);
    expect(shouldRetireReplaced('441d645096ae', null)).toBe(false);
    expect(shouldRetireReplaced(undefined, undefined)).toBe(false);
  });

  test('commissionDeviceId prefers the connected id, then a well-formed param, then the existing row', () => {
    expect(commissionDeviceId('96AE', '441d645096ae', null)).toBe('441d645096ae');
    expect(commissionDeviceId('aabbcc010203', null, null)).toBe('aabbcc010203');
    expect(commissionDeviceId('96AE', null, 'aabbcc010203')).toBe('aabbcc010203');
    expect(commissionDeviceId('96AE', null, null)).toBeNull();
    expect(commissionDeviceId(undefined, undefined, undefined)).toBeNull();
    expect(commissionDeviceId(['aabbcc010203'], null, null)).toBe('aabbcc010203');   // expo-router params can be arrays
  });
});
