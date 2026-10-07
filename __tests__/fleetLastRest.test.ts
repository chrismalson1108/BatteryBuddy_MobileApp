/**
 * The fleet card's "last rest" charge comes from the reading that counts
 * (build 47, docs/PLAN_OCV_READINGS_2026-10-02.md).
 *
 * ⚠️ THE BOARD'S 65-MINUTE READING IS NOT THE LAST WORD. On every real rest
 * the battery read 20-115 mV lower hours later. When the phone has the log,
 * a car that has sat 4 hours shows its LATEST reading off the battery; with
 * no log the stored 65-minute reading still answers, exactly as before.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { fakeRawState, FAKE_DEVICE_ID } from '../test-utils/fakeTransport';

let h: StoreHarness;
beforeEach(() => { h = loadStore(); });
afterEach(async () => { await h.dispose(); });

/** A drive that ended 6 h ago, 5 h parked, and the board's 65-minute reading at 12.660 V. */
async function seed(withLog: boolean) {
  const vid = await h.DB.createVehicle({ name: 'Car' });
  await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1',
    last_seen_at: 1_790_000_000, firmware: '0.30.1' });
  const t0 = Math.floor(Date.now() / 1000) - 6 * 3600;
  const rest0 = t0 + 600;
  if (withLog) {
    const rows: any[] = [];
    for (let s = 0; s < 600; s += 10) rows.push({ epochS: t0 + s, volts: 14.1, amps: 15, tempC: 30, soc: null });
    for (let s = 0; s <= 5 * 3600; s += s < 70 * 60 ? 10 : 60) {
      rows.push({ epochS: rest0 + s, volts: +(12.60 + 0.06 * Math.exp(-s / 1200)).toFixed(3), amps: -0.05, tempC: 25, soc: null });
    }
    await h.DB.insertSamples(FAKE_DEVICE_ID, rows);
  }
  await h.DB.recordEstimatorState(FAKE_DEVICE_ID, fakeRawState({
    lastOcvEpoch: rest0 + 3900, lastOcvVolts: 12.66, lastOcvTempC: 25, lastOcvRestedS: 3900,
    ocvMethod: 3 as any, ocvV0: 12.6616, ocvV1: 12.6608, ocvV2: 12.66, ocvExtrapolated: 12.66, reboots: 3,
  }), rest0 + 3960);
  await h.DB.recordOcv(FAKE_DEVICE_ID, { epochS: rest0 + 3900, volts: 12.66, tempC: 25, soc: null, restedS: 3900 });
  await h.useApp.getState().refreshFleet();
  return { rest0 };
}

test('with the log: the latest reading, 5 h after the engine stopped, is the last rest', async () => {
  const { rest0 } = await seed(true);
  const lr = h.useApp.getState().fleet[0].lastRest!;
  expect(lr.volts).toBeCloseTo(12.60, 2);
  expect(lr.epochS).toBe(rest0 + 5 * 3600);
});

test('control: with no log on this phone, the board\'s 65-minute reading still answers', async () => {
  const { rest0 } = await seed(false);
  const lr = h.useApp.getState().fleet[0].lastRest!;
  expect(lr.volts).toBeCloseTo(12.66, 3);
  expect(lr.epochS).toBe(rest0 + 3900);
});

/**
 * R2 (field data 2026-10-06): the board's 65-minute "settled" reading reads
 * 20-100 mV high on this car - it had not finished relaxing - and refreshFleet
 * used to seed the anchored charge estimate straight from ocv[0] (the newest
 * STORED row), which was this same too-early reading. It must now seed from
 * the DIRECT 4h+ reading when the log has one, and refuse to anchor at all
 * (leaving the gauge to chargeFigure's honest lower tiers) when the only
 * candidate is the board's 65-minute prediction.
 */
test('with the log: socState anchors from the direct 5 h reading, not the high 65-minute one', async () => {
  await seed(true);
  const s = h.useApp.getState().fleet[0].socState;
  expect(s?.anchored).toBe(true);
  expect(Math.round((s!.soc) * 1000) / 1000).not.toBeCloseTo(socFromOcvAt(12.66), 3);
  // The seeded SOC should reflect ~12.60 V, not the board's ~12.66 V.
  expect(s!.soc).toBeCloseTo(socFromOcvAt(12.60), 2);
});

test('control: with no log, the only candidate is the 65-minute prediction - it must not anchor', async () => {
  await seed(false);
  const s = h.useApp.getState().fleet[0].socState;
  expect(s?.anchored ?? false).toBe(false);
});

function socFromOcvAt(volts: number): number {
  const { socFromOcv } = require('../src/domain/chemistry');
  const { Chemistry } = require('../src/device/contract');
  return socFromOcv(volts, Chemistry.Flooded, 25);
}
