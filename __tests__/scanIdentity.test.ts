/**
 * The 4-hex advert suffix is never a device id, and the commissioning screen
 * writes to the board it is actually connected to.
 *
 * ⚠️ THE LIVE DATABASE HOLDS A GHOST. Scan BBUD-96AE, connect, commission:
 * connectTo upserted the real board 441d645096ae with no vehicle, and the
 * commission screen - preferring the route param, which was the scan
 * fragment - upserted a second device '96AE' paired to the vehicle and wrote
 * the battery against it. The board never received the commissioning CCA
 * because the writeConfig guard `activeDeviceId === deviceId` compared a
 * 12-hex id with a 4-hex one and was never true (appB:APP-ID, appA:APP-10,
 * W2-079, W1-088). The helpers are the wire lane's; this pins them and the
 * screen that depends on them.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  commissionDeviceId, isAdvertSuffixShaped, isDeviceId, shouldRetireReplaced,
} from '../src/domain/transport';

describe('the two shapes', () => {
  test('a device id is twelve hex characters', () => {
    expect(isDeviceId('441d645096ae')).toBe(true);
    expect(isDeviceId('aabbcc010203')).toBe(true);     // a simulator id
    expect(isDeviceId('96AE')).toBe(false);
    expect(isDeviceId('')).toBe(false);
    expect(isDeviceId(null)).toBe(false);
    expect(isDeviceId(undefined)).toBe(false);
  });

  test("an advert suffix is four hex characters - 'BBUD-%02X%02X' of mac[4], mac[5]", () => {
    expect(isAdvertSuffixShaped('96AE')).toBe(true);
    expect(isAdvertSuffixShaped('441d645096ae')).toBe(false);
    expect(isAdvertSuffixShaped('BBUD-96AE')).toBe(false);
  });
});

describe('replacing a board', () => {
  test('re-picking the same board does not retire it', () => {
    // The old inline guard compared '96AE' with the 12-hex id and was always
    // true, retiring the board that had just reconnected.
    expect(shouldRetireReplaced('441d645096ae', '441d645096ae')).toBe(false);
  });
  test('a different board does', () => {
    expect(shouldRetireReplaced('441d645096ae', '441d644f733a')).toBe(true);
  });
  test('an unknown side retires nothing', () => {
    expect(shouldRetireReplaced('441d645096ae', null)).toBe(false);
    expect(shouldRetireReplaced(null, '441d645096ae')).toBe(false);
  });
});

describe('which id the commissioning screen writes to', () => {
  test('the connected board wins over a scan fragment in the route', () => {
    expect(commissionDeviceId('96AE', '441d645096ae', null)).toBe('441d645096ae');
  });
  test('a fragment with nothing connected falls back to the vehicle\'s board, else nothing', () => {
    expect(commissionDeviceId('96AE', null, '441d645096ae')).toBe('441d645096ae');
    expect(commissionDeviceId('96AE', null, null)).toBeNull();
  });
  test('a well-formed id in the route is accepted when nothing is connected', () => {
    expect(commissionDeviceId('441d645096ae', null, null)).toBe('441d645096ae');
    expect(commissionDeviceId(['441d645096ae'], null, null)).toBe('441d645096ae');
  });
});

describe('commission.tsx uses the helper, not params.deviceId first', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/app/commission.tsx'), 'utf8');

  test('the device id is resolved through commissionDeviceId', () => {
    expect(src).toMatch(/commissionDeviceId\(\s*params\.deviceId/);
  });
  test('the old precedence - route param first - is gone', () => {
    // `params.deviceId || activeDeviceId || ...` is what wrote the '96AE' row.
    expect(src).not.toMatch(/params\.deviceId\s*\|\|\s*activeDeviceId/);
  });
  test('the store is read through a selector, not a bare useApp()', () => {
    // appA:APP-09 item 3 (lead amendment B13): a bare useApp() re-renders the
    // whole form on every telemetry frame while connected.
    expect(src).not.toMatch(/useApp\(\)/);
    expect(src).toMatch(/useShallow/);
  });
});
