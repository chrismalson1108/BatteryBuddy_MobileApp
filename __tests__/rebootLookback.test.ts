/**
 * When sync() records the board's accumulators, and when it stops re-arming
 * the six-hour sample refetch after a reboot.
 *
 * ⚠️ THE ESTIMATOR ROW WAS WRITTEN ONLY AFTER THE SAMPLE FETCH, so a sync cut
 * off by a drop recorded nothing and the reboot stayed "unseen"; the next
 * connect refetched six hours again. The row is a snapshot of what was READ
 * and belongs at read time. But marking the reboot handled at read time would
 * disarm the lookback before its refetch had landed - so the mark is a
 * separate watermark, written only once a fetch completes (appA:APP-04,
 * W1-001). And a frame of zeros from a board that has not loaded its state is
 * refused rather than stored (W1-084, cross:X-04 app half).
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport, FAKE_DEVICE_ID, fakeRawState } from '../test-utils/fakeTransport';
import { REBOOT_LOOKBACK_S } from '../src/domain/link';

const tick = () => new Promise<void>((r) => setImmediate(r));
async function settle(n = 20) { for (let i = 0; i < n; i++) await tick(); }
const BLE = { id: 'p1', deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' as const };

/** 2026-09-30 16:40 UTC; samples are seeded just before it. */
const NOW_S = 1_790_000_000;
const EPOCH = NOW_S - 600;

let h: StoreHarness;
let nowSpy: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW_S * 1000);
  FakeTransport.reset();
  h = loadStore();
});

afterEach(async () => {
  await h.dispose();
  nowSpy.mockRestore();
  jest.useRealTimers();
});

/** Connect, then seed the phone with samples up to EPOCH and an estimator row at `reboots`. */
async function connected(fake: FakeTransport, seenReboots: number) {
  await h.useApp.getState().connectTo(BLE, null);
  await settle();
  await h.DB.insertSamples(FAKE_DEVICE_ID, [
    { epochS: EPOCH - 20, volts: 12.6, amps: -0.05, tempC: 21, soc: null },
    { epochS: EPOCH - 10, volts: 12.6, amps: -0.05, tempC: 21, soc: null },
    { epochS: EPOCH, volts: 12.6, amps: -0.05, tempC: 21, soc: null },
  ]);
  await h.DB.recordEstimatorState(FAKE_DEVICE_ID, fakeRawState({ reboots: seenReboots }), EPOCH - 100);
  // The connect's own first sync ran against an empty phone; count from here.
  fake.calls.getSamples.length = 0;
}

const lastSinceArg = (fake: FakeTransport) => fake.calls.getSamples[fake.calls.getSamples.length - 1][0];

describe('a reboot the board reports', () => {
  test('is recorded at read time and marked handled only once the refetch lands', async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await connected(fake, 15);
    fake.rawState = fakeRawState({ reboots: 20, tripChgAs: 100 });

    // Sync 1: the sample fetch is cut off.
    fake.once('getSamples', new Error('Downloading samples stalled'));
    await expect(h.useApp.getState().sync()).rejects.toThrow(/stalled/);
    expect(lastSinceArg(fake)).toBe(EPOCH - REBOOT_LOOKBACK_S);
    // The row is a snapshot of what was READ. It used to wait on the fetch.
    expect(await h.DB.maxRebootsSeen(FAKE_DEVICE_ID)).toBe(20);

    // Sync 2 completes - and still reaches back, because the reboot's refetch
    // never landed. maxRebootsSeen alone would say "seen" here and skip it.
    await h.useApp.getState().sync();
    expect(lastSinceArg(fake)).toBe(EPOCH - REBOOT_LOOKBACK_S);

    // Sync 3: handled; incremental from the newest sample held.
    await h.useApp.getState().sync();
    expect(lastSinceArg(fake)).toBe(EPOCH + 1);
  });
});

describe('the sample watermark the fetch starts from', () => {
  test('a row the board stamped in the future is not it (appA:APP-08, verifier)', async () => {
    // ⚠️ THE ONE WAY A SINGLE-ROW QUERY CAN BE WRONG. sync() reads the newest
    // held sample to ask the board for everything after it; a bare ORDER BY
    // epoch_s DESC LIMIT 1 would hand back a row stamped after a board clock
    // jump, and every later fetch would then ask for samples "after" a time
    // that has not happened yet and get nothing, with no error. The read keeps
    // listSamples' `<= now` bound, so this row is invisible to the watermark.
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await connected(fake, 15);
    await h.DB.insertSamples(FAKE_DEVICE_ID, [
      { epochS: NOW_S + 3600, volts: 12.6, amps: -0.05, tempC: 21, soc: null },
    ]);
    fake.rawState = fakeRawState({ reboots: 15, tripChgAs: 1 });

    await h.useApp.getState().sync();
    expect(lastSinceArg(fake)).toBe(EPOCH + 1);
  });
});

describe('a frame of zeros from a board that has not loaded its state', () => {
  test('records no estimator row and does not disturb the watermark', async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await connected(fake, 15);
    fake.rawState = fakeRawState();   // reboots 0, nothing saved, no accumulators

    await h.useApp.getState().sync();

    // Not stored: MAX(reboots) is still the seeded 15, and there is one row.
    expect(await h.DB.maxRebootsSeen(FAKE_DEVICE_ID)).toBe(15);
    expect(await h.DB.listEstimatorState(FAKE_DEVICE_ID, 0)).toHaveLength(1);
    // Not a reboot either: no six-hour lookback.
    expect(lastSinceArg(fake)).toBe(EPOCH + 1);
  });
});

describe("Chris's 0.25.0 board (lead amendment B02)", () => {
  test('a 0.22-0.27 frame (byte 2 == 0) decodes estimatorsRan null and IS recorded', async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await connected(fake, 15);
    const raw = fakeRawState({ reboots: 355, tripChgAs: 1234, tripDsgAs: -800, parkSeconds: 3600 });
    expect(raw.flags).toBe(0);
    expect(raw.estimatorsRan).toBeNull();
    fake.rawState = raw;

    await h.useApp.getState().sync();

    expect(await h.DB.maxRebootsSeen(FAKE_DEVICE_ID)).toBe(355);
    const rows = await h.DB.listEstimatorState(FAKE_DEVICE_ID, 0);
    expect(rows.some((r) => r.reboots === 355 && r.trip_chg_as === 1234)).toBe(true);
  });

  test('a 0.28 frame whose estimators have not run yet is populated but not recorded', async () => {
    // Byte 2 non-zero (PARK_REST_IS_NET set by 0.28's initialiser) with
    // ESTIMATORS_RAN clear: NVS has given it a real boot count, so the reboot
    // informs the lookback, but its gains and integrals are initialisers.
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await connected(fake, 15);
    fake.rawState = fakeRawState({ reboots: 20, flags: 0x02, estimatorsRan: false, parkRestIsNet: true });

    await h.useApp.getState().sync();

    expect(await h.DB.maxRebootsSeen(FAKE_DEVICE_ID)).toBe(15);
    expect(lastSinceArg(fake)).toBe(EPOCH - REBOOT_LOOKBACK_S);
  });
});

describe('a RawState the app cannot decode', () => {
  test('is recorded against the device and the sync carries on', async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await connected(fake, 15);
    const { ContractError } = require('../src/device/codec');
    fake.on('readRawState', new ContractError('RawState', 'expected 124 bytes, got 130. Firmware/app contract mismatch?'));

    const r = await h.useApp.getState().sync();
    expect(r.samples).toBe(0);
    const d = (await h.DB.listDevices()).find((x) => x.device_id === FAKE_DEVICE_ID)!;
    expect(d.last_raw_state_error).toMatch(/contract mismatch/);

    // A later good read clears it.
    fake.on('readRawState', fakeRawState({ reboots: 15, tripChgAs: 1 }));
    await h.useApp.getState().sync();
    const d2 = (await h.DB.listDevices()).find((x) => x.device_id === FAKE_DEVICE_ID)!;
    expect(d2.last_raw_state_error).toBeNull();
  });

  test('a transport failure on the same read is not called a contract mismatch', async () => {
    // ⚠️ EVERY ERROR WAS RECORDED AS "UPDATE THE APP BEFORE FLASHING". The
    // column exists for a frame the app cannot decode (cross:X-04 g); a BLE
    // timeout or an 'Empty read' mid-sync is a radio fault, and diagnostics
    // would have shown it as a contract mismatch until the next good read.
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await connected(fake, 15);
    fake.on('readRawState', new Error('app-timeout: RAW_STATE'));

    const r = await h.useApp.getState().sync();
    expect(r.samples).toBe(0);
    const d = (await h.DB.listDevices()).find((x) => x.device_id === FAKE_DEVICE_ID)!;
    expect(d.last_raw_state_error).toBeNull();
  });
});
