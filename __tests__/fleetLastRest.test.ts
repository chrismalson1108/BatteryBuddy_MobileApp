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


test.each([3900, 14400, 43200])('R3 fleet only admits a loaded crank from a qualified %i-second rest', async (restedS) => {
  const vid = await h.DB.createVehicle({ name: 'Car' });
  const bid = await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_cca: 625 });
  await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1' });
  const at = Math.floor(Date.now() / 1000) - 60;
  await h.DB.recordOcv(FAKE_DEVICE_ID, { epochS: at - 1000, volts: 12.6, tempC: 25, soc: null, restedS });
  await h.DB.insertCranks(FAKE_DEVICE_ID, bid, [{ seq: 1, uptimeMs: 0, epochS: at,
    vRest: 12.407, vMin: 8, iPeak: -600, durationMs: 1600, rInt: 0.007,
    ccaEst: 500, tempC: 25, sampleCount: 6000, flags: 0, bucketMs: 0.256 } as any]);
  await h.useApp.getState().refreshFleet();
  expect(h.useApp.getState().fleet[0].soh?.cranksUsable).toBe(restedS >= 14400 ? 1 : 0);
});


test('R4 real alert pass raises once, clears on sustained charging, ignores hot positive-current drive', async () => {
  const vid = await h.DB.createVehicle({ name: 'Car' });
  await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1' });
  await h.useApp.getState().refreshFleet();
  const start = Date.now();
  const clock = jest.spyOn(Date, 'now');
  const pass = async (seconds: number, amps: number, volts = 13.3, tempC = 25) => {
    clock.mockReturnValue(start + seconds * 1000);
    h.useApp.setState({ activeDeviceId: FAKE_DEVICE_ID, telemetry: {
      volts, amps, tempC, flags: 1, uptimeMs: seconds * 1000, receivedAt: start + seconds * 1000,
      soc: null, soh: null, netAh: 0, crankCount: 0,
    } });
    await h.store.runAlertPass();
    return (await h.DB.listAlerts(false)).filter((a) => a.kind === 'alternator_low');
  };
  try {
    for (let t = 0; t < 600; t += 120) expect(await pass(t, -1)).toHaveLength(0);
    expect(await pass(600, -1)).toHaveLength(1);
    // All observed current is still averaged, so recovery is not instantaneous.
    expect(await pass(720, 1.5)).toHaveLength(1);
    for (let t = 840; t <= 2400; t += 120) await pass(t, 1.5);
    expect(await pass(2520, 1.5)).toHaveLength(0);
    for (let t = 2640; t <= 3840; t += 120) expect(await pass(t, 1.5, 13.38, 50)).toHaveLength(0);
  } finally { clock.mockRestore(); }
});
