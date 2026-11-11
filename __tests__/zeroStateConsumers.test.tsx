/**
 * OPEN_WORK E38, ship-gate review 119-4: the two consumers of zeroState that no test would have caught a revert of.
 *
 *  - lib/earlierBoardHistory.loadEarlierHistory decides the earlier monitor's zero with boardZeroState(snaps, board.zeroed).
 *    Passing the raw flag again (mutant N10) reads NULL - this phone never connected to that board - as "unzeroed" and
 *    draws the whole charge chart with the unzeroed caveat above snapshots that record the zero.
 *  - Diagnostics' DISCONNECTED fallback is `cfg ? cfg.zeroed : summaryCal?.zeroed ?? deviceRow?.zeroed ?? null`
 *    (mutant N11 drops summaryCal and reads the local row alone). The fleet's calibration is zeroState's, so a board whose
 *    snapshots say zeroed reads zeroed beside a NULL or stale-0 local row, and one whose newest snapshot is a FORCED zero
 *    (review 119-1) reads unzeroed beside a local 1.
 *
 * Real rows throughout: the Corolla's board 1c8f5733ce4a (a real zero at 27 C) and Luke's 1c8f5733cfae (a forced zero at
 * 16 C since 2026-11-08 13:00 CST), under other device ids so each case has its own board.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(120_000);

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/supabase', () => ({
  supabase: () => null,
  isCloudConfigured: () => false,
  signOutCloud: async () => {},
}));
jest.mock('../src/lib/sync', () => ({
  fetchCloudWaveform: jest.fn(async () => null),
  syncToCloud: jest.fn(async () => ({ skipped: 'not configured' })),
  isTransportFailure: () => false,
}));
jest.mock('expo-router', () => {
  const R = require('react');
  const params: { current: Record<string, string> } = { current: {} };
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    __params: params,
    __router: router,
    useLocalSearchParams: () => params.current,
    useRouter: () => router,
    useNavigation: () => ({ setOptions: () => {} }),
    useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]),
    Stack: Object.assign(({ children }: any) => children ?? null, { Screen: () => null }),
    Link: ({ children }: any) => children ?? null,
  };
});
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));
jest.mock('expo-location', () => ({}));
jest.mock('react-native-maps', () => ({}));
jest.mock('expo-camera', () => ({}));
jest.mock('expo-file-system', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

import * as DB from '../src/db';
import type { CrankRow } from '../src/db';
import { boardChargeCal } from '../src/domain/zeroState';
import { forgetEarlierHistory, loadEarlierHistory } from '../src/lib/earlierBoardHistory';
import { FIX, fixtureStore, fixtureTransport, patchFixtureDevice, resetFixture, seedDatabase } from '../test-utils/storeFixture';

const COROLLA = require('./fixtures/corollaZero_1c8f5733ce4a_2026-11-10.json') as {
  header: { device: string; battery: { rated_ah: number; rated_cca: number; chemistry: number; installed_at: number } };
  samples: [number, number, number, number | null, number | null][];
  cranks: Record<string, any>[];
  calibration: Record<string, any>[];
};
const CFAE = require('./fixtures/cfaeForcedZero_1c8f5733cfae_2026-11-11.json') as { header: { device: string }; calibration: Record<string, any>[] };

/** What currentCaveat says of a forced zero (bands.FORCED_ZERO_HEAD). */
const FORCED = 'This monitor was zeroed with the force option';

/** The clock every case runs at: just after the Corolla's newest sample. */
const NOW_S = COROLLA.samples[COROLLA.samples.length - 1][0] + 600;

/** A snapshot as the cloud pull hands it to DB.insertCloudCalibrations (it stores booleans as 1/0). */
const pulled = (rows: Record<string, any>[], dev: string) => rows.map((c) => ({ ...c, device_id: dev }));
/** The snapshots as the phone reads them back (0/1), for boardChargeCal. */
async function held(dev: string) { return DB.listDeviceCalibration(dev); }

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
async function settle() {
  for (let i = 0; i < 12; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}
const mounted = new Set<ReactTestRenderer>();
async function unmountAll() {
  for (const r of [...mounted]) {
    mounted.delete(r);
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { r.unmount(); });
  }
}
async function render(el: React.ReactElement): Promise<string> {
  await unmountAll();
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(el); });
  const r = tree as unknown as ReactTestRenderer;
  mounted.add(r);
  await settle();
  return textOf(r.toJSON()).replace(/\s+/g, ' ');
}

beforeAll(async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.setSystemTime(NOW_S * 1000);
  require('../src/app/diagnostics');
  resetFixture();
  await seedDatabase(DB);
}, 180_000);
beforeEach(() => { resetFixture(); require('expo-router').__params.current = {}; jest.setSystemTime(NOW_S * 1000); forgetEarlierHistory(); });
afterEach(async () => { await unmountAll(); jest.clearAllTimers(); });
afterAll(() => { jest.useRealTimers(); });

/* ------------------------------------------------------------------ earlier-board history (N10) */

let seq = 0;
/** An earlier monitor on a merged car: its log, its starts and its snapshots, as a phone that never connected to it holds them. */
async function earlierBoard(snaps: Record<string, any>[], localZeroed: 0 | 1 | null) {
  const dev = `ea${String(++seq).padStart(2, '0')}c0ffee00`.slice(0, 12);
  const vid = `veh-${dev}`;
  const bid = `bat-${dev}`;
  const b = COROLLA.header.battery;
  await DB.createVehicle({ id: vid, name: 'Earlier car' });
  await DB.createBattery({ id: bid, vehicle_id: vid, device_id: dev, chemistry: b.chemistry, rated_cca: b.rated_cca, rated_ah: b.rated_ah, installed_at: b.installed_at });
  await DB.upsertDevice({ device_id: dev, vehicle_id: vid, firmware: '0.46.0', hardware: 'V1', transport: 'ble', peripheral_id: `p-${dev}`, last_seen_at: NOW_S, zeroed: localZeroed });
  await DB.insertSamples(dev, COROLLA.samples.map(([epochS, volts, amps, tempC, soc]) => ({ epochS, volts, amps, tempC, soc })) as any);
  await DB.insertCranks(dev, { id: bid, startEpoch: null }, COROLLA.cranks.map((c) => DB.rowToCrank({ ...c, device_id: dev, battery_id: bid } as CrankRow)));
  await DB.insertCloudCalibrations(pulled(snaps, dev));
  const times = COROLLA.cranks.map((c) => c.epoch_s as number);
  const board: DB.EarlierBoard = {
    deviceId: dev, batteryIds: [bid], chemistry: b.chemistry, ratedAh: b.rated_ah,
    firstCrankS: Math.min(...times), lastCrankS: Math.max(...times), untilS: null, zeroed: localZeroed,
  };
  return board;
}

describe('earlierBoardHistory: the earlier monitor\'s zero is zeroState\'s (N10)', () => {
  test('a phone that never connected to the board (devices.zeroed NULL) with snapshots that record its zero: zeroed, no unzeroed caveat', async () => {
    const board = await earlierBoard(COROLLA.calibration, null);
    expect(board.zeroed).toBeNull();
    const { soc } = await loadEarlierHistory(board, NOW_S);
    expect(soc.caveats?.zeroedNow).toBe(true);
    expect(soc.caveats?.currentCaveat).toBeNull();
    // The unzeroed caveat's growth-per-day figure is only built for an unzeroed channel.
    expect(soc.offsetPtsPerDay).toBeNull();
  });

  test('a stale 0 an older unzeroed read accounts for: the same, zeroed (zeroState rule 5)', async () => {
    const { soc } = await loadEarlierHistory(await earlierBoard(COROLLA.calibration, 0), NOW_S);
    expect(soc.caveats?.zeroedNow).toBe(true);
  });

  test('no snapshots and NULL: unzeroed, with the caveat and its points-a-day figure, as before', async () => {
    const { soc } = await loadEarlierHistory(await earlierBoard([], null), NOW_S);
    expect(soc.caveats?.zeroedNow).toBe(false);
    expect(soc.caveats?.currentCaveat).toEqual(expect.stringContaining('never been zeroed'));
    expect(soc.offsetPtsPerDay).toBeGreaterThan(0);
  });

  test('a board whose newest snapshot is a FORCED zero is unzeroed, even beside a local 1 (review 119-1)', async () => {
    for (const local of [null, 1] as const) {
      forgetEarlierHistory();
      const { soc } = await loadEarlierHistory(await earlierBoard(CFAE.calibration, local), NOW_S);
      expect(soc.caveats?.zeroedNow).toBe(false);
      // Said as it was: zeroed with the force option, not "never been zeroed" (review 119-1, wording).
      expect(soc.caveats?.zeroForced).toBe(true);
      expect(soc.caveats?.currentCaveat).toEqual(expect.stringContaining(FORCED));
      expect(soc.caveats?.currentCaveat).not.toContain('never been zeroed');
    }
  });

  test('snapshots that end unzeroed are never overridden by a local 1', async () => {
    const cleared = [...COROLLA.calibration, { ...COROLLA.calibration[COROLLA.calibration.length - 1], read_at: NOW_S, zeroed: 0, zero_temp_c: null, calibrated_at: 0 }];
    const { soc } = await loadEarlierHistory(await earlierBoard(cleared, 1), NOW_S);
    expect(soc.caveats?.zeroedNow).toBe(false);
  });
});

/* ------------------------------------------------------------------ Diagnostics, disconnected (N11) */

const UNZEROED = 'has never been zeroed';
const FORCED_SENTENCE = 'This monitor was zeroed with the force option';

/**
 * Diagnostics whose Config read has not answered (a transport, but `cfg` null): the fleet's calibration is `boardChargeCal(snapshots,
 * local flag)` - what store.refreshFleet builds for the board - and the device row the screen reads is `local`.
 */
async function disconnected(snaps: Record<string, any>[], local: 0 | 1): Promise<string> {
  const dev = FIX.deviceId;
  await DB.upsertDevice({ device_id: dev, vehicle_id: FIX.vehicleId, firmware: FIX.firmware, hardware: 'V1', transport: 'ble', peripheral_id: 'peripheral-fixture', last_seen_at: NOW_S });
  await DB.setDeviceZeroed(dev, local === 1);
  await DB.insertCloudCalibrations(pulled(snaps, dev));
  const cal = boardChargeCal(await held(dev), local, dev);
  patchFixtureDevice({ zeroed: local });
  const s = fixtureStore.getState();
  // The link is up (the screen needs a transport to render) but the Config read fails, so `cfg` stays null: the fallback.
  const transport = fixtureTransport().on('readConfig', new Error('test: the Config read did not answer'));
  fixtureStore.setState({
    transport,
    fleet: s.fleet.map((f: any) => ({ ...f, chargeInputs: { cal } })),
  });
  const Screen = require('../src/app/diagnostics').default;
  return render(<Screen />);
}

describe('Diagnostics, disconnected: the zero is the fleet\'s calibration, the local row only when that is not known (N11)', () => {
  test('snapshots that record the zero beside a stale local 0 (what a phone that read the board before the zero holds): zeroed', async () => {
    // The shared fixture's device row says 0. The caveat under "Net charge since boot" must not be the unzeroed sentence.
    const text = await disconnected(COROLLA.calibration, 0);
    expect(text).toContain('Net charge since boot');
    expect(text).not.toContain(UNZEROED);
    expect(text).toContain('Net charge integrates the offset left after the zero');
  });

  test('a newest snapshot that is a FORCED zero beside a local 1: unzeroed (review 119-1)', async () => {
    const text = await disconnected(CFAE.calibration, 1);
    expect(text).toContain('Net charge since boot');
    // Unzeroed for the band, and said as it was (not "never been zeroed").
    expect(text).toContain(FORCED_SENTENCE);
    expect(text).not.toContain(UNZEROED);
    expect(text).not.toContain('Net charge integrates the offset left after the zero');
  });
});
