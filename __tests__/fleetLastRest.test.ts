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

/**
 * A drive that ended 6 h ago, 5 h parked, and the board's 65-minute reading at 12.660 V.
 * The parked temperature steps one sensor LSB (0.0625 C) every 10 minutes, as a
 * working sensor does; `frozen` holds it at exactly 25.00 C for the whole 5 h,
 * which B1.6's parked rule calls a stuck sensor.
 */
async function seed(withLog: boolean, opts: { frozen?: boolean } = {}) {
  const vid = await h.DB.createVehicle({ name: 'Car' });
  await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1',
    last_seen_at: 1_790_000_000, firmware: '0.30.1' });
  const t0 = Math.floor(Date.now() / 1000) - 6 * 3600;
  const rest0 = t0 + 600;
  if (withLog) {
    const rows: any[] = [];
    for (let s = 0; s < 600; s += 10) rows.push({ epochS: t0 + s, volts: 14.1, amps: 15, tempC: 30, soc: null });
    for (let s = 0; s <= 5 * 3600; s += s < 70 * 60 ? 10 : 60) {
      rows.push({ epochS: rest0 + s, volts: +(12.60 + 0.06 * Math.exp(-s / 1200)).toFixed(3), amps: -0.05,
        tempC: opts.frozen ? 25 : 25 + (Math.floor(s / 600) % 2) * 0.0625, soc: null });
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
test('with the log: the legacy alert state seeds from the direct 5 h reading, not the high 65-minute one - and the COUNT is not seeded from a 5 h reading at all (B3.2: under 12 h reads high)', async () => {
  await seed(true);
  const s = h.useApp.getState().fleet[0].socState;
  // The legacy fields (what alerts.ts reads; D51) seed exactly as before.
  expect(s?.anchored).toBe(true);
  expect(Math.round((s!.soc) * 1000) / 1000).not.toBeCloseTo(socFromOcvAt(12.66), 3);
  // The seeded SOC should reflect ~12.60 V, not the board's ~12.66 V.
  expect(s!.soc).toBeCloseTo(socFromOcvAt(12.60), 2);
  // RE-PINNED (plan B3.2, SOC-7): the count the screens show seeds only from a reading rested 12 h; this one
  // was read 5 h after the stop, so there is no count and the home card falls to its honest lower tiers.
  expect(s!.count?.anchored ?? false).toBe(false);
  const { chargeFigure } = require('../src/domain/socEstimation');
  const f = h.useApp.getState().fleet[0];
  const c = chargeFigure({ socState: s, reading: null, lastRest: null, chemistry: 0, nowS: Math.floor(Date.now() / 1000), battery: f.battery });
  expect(c.kind).not.toBe('measured');
});

/**
 * B1.6 review, fix 2: a phone whose detectors have not run (no cloud, or
 * before the pull) holds NO annotation - and the fleet seeded its counter
 * from a reading taken at a frozen temperature ("89 %, Confirmed - Measured
 * at rest"). The log alone must refuse it. Synthetic rows.
 */
test('with a frozen log and no annotation: no seed, and the last rest keeps its volts but loses its temperature', async () => {
  const { rest0 } = await seed(true, { frozen: true });
  expect(await h.DB.listAnnotations(FAKE_DEVICE_ID)).toEqual([]);
  const f = h.useApp.getState().fleet[0];
  expect(f.socState?.anchored ?? false).toBe(false);
  expect(f.lastRest!.volts).toBeCloseTo(12.60, 2);
  expect(f.lastRest!.epochS).toBe(rest0 + 5 * 3600);
  expect(f.lastRest!.tempC).toBeNull();
  // And the home card quotes no percentage from it.
  const { chargeFigure } = require('../src/domain/socEstimation');
  const c = chargeFigure({
    socState: f.socState, reading: null,
    lastRest: { volts: f.lastRest!.volts, tempC: f.lastRest!.tempC, ageS: Math.floor(Date.now() / 1000) - f.lastRest!.epochS },
    chemistry: 0, nowS: Math.floor(Date.now() / 1000),
  });
  expect(c.pct).toBeNull();
});

test('the reviewer\'s case: a drive, then 13 h parked at one logged value (18.00 C), board 12 h reading, fresh phone with no annotations - no seed', async () => {
  const vid = await h.DB.createVehicle({ name: 'Car' });
  await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_ah: 50, rated_cca: 640 });
  await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1', firmware: '0.30.1' });
  const nowS = Math.floor(Date.now() / 1000);
  const restS = nowS - 13 * 3600 - 600;
  const rows: any[] = [];
  for (let t = restS - 1800; t < restS; t += 10) rows.push({ epochS: t, volts: 14.1, amps: 12, tempC: 30 + ((t / 10) % 5) * 0.0625, soc: null });
  for (let t = restS; t <= nowS - 60; t += 60) rows.push({ epochS: t, volts: 12.55, amps: -0.03, tempC: 18, soc: null });
  await h.DB.insertSamples(FAKE_DEVICE_ID, rows);
  const readingS = restS + 12 * 3600 + 60;
  await h.DB.recordEstimatorState(FAKE_DEVICE_ID, fakeRawState({
    lastOcvEpoch: readingS, lastOcvVolts: 12.55, lastOcvTempC: 18, lastOcvRestedS: 43200, reboots: 3,
  }), readingS + 60);
  await h.useApp.getState().refreshFleet();
  const f = h.useApp.getState().fleet[0];
  expect(f.tempValid).toBe(false);
  expect(f.socState?.anchored ?? false).toBe(false);
  expect(f.lastRest?.tempC ?? null).toBeNull();
});

// RETITLED (E35, ship-gate review of #117), assertions unchanged. It was written for a fleet that read the 26 h before
// NOW, so a reading 30 h old lay outside the rows the fleet held and only tempValidAt (on the log a day either side)
// could see its frozen run. The fleet now reads the day before the NEWEST STORED SAMPLE (restInputs.loadRestInputs): this
// log ends 27.5 h ago, so the reading and the run around it are INSIDE the window, and the window's own frozen-run
// verdict (tempInvalidAtFor) refuses the temperature. What this pins today is that verdict. The reading OUTSIDE the
// window, which only the tempValidAt re-judgement reaches, is fleetChargeHonestyGuards.test.ts (A10).
test('a stored 12 h reading 30 h old, inside a frozen run the phone still holds (in the rest window, which ends at the newest stored sample): no temperature quoted', async () => {
  const vid = await h.DB.createVehicle({ name: 'Car' });
  await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1', firmware: '0.30.1' });
  const nowS = Math.floor(Date.now() / 1000);
  const readingS = nowS - 30 * 3600;
  const rows: any[] = [];
  // 15 h parked at one logged value up to the reading, then a drive and 2 h
  // parked with a working sensor (too short to settle), then the log stops.
  for (let t = readingS - 15 * 3600; t <= readingS + 60; t += 60) rows.push({ epochS: t, volts: 12.55, amps: -0.03, tempC: 18, soc: null });
  for (let t = readingS + 120; t < readingS + 1800; t += 10) rows.push({ epochS: t, volts: 14.1, amps: 12, tempC: 25 + ((t / 10) % 5) * 0.0625, soc: null });
  for (let t = readingS + 1800; t <= readingS + 1800 + 2 * 3600; t += 60) rows.push({ epochS: t, volts: 12.6, amps: -0.03, tempC: 20 + (Math.floor(t / 600) % 2) * 0.0625, soc: null });
  await h.DB.insertSamples(FAKE_DEVICE_ID, rows);
  await h.DB.recordOcv(FAKE_DEVICE_ID, { epochS: readingS, volts: 12.55, tempC: 18, soc: null, restedS: 43200 });
  await h.useApp.getState().refreshFleet();
  const f = h.useApp.getState().fleet[0];
  expect(f.tempValid).toBe(true);                       // the sensor works now
  expect(f.lastRest?.volts).toBeCloseTo(12.55, 2);
  expect(f.lastRest?.tempC ?? null).toBeNull();          // but not at that reading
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
  // ⚠️ RE-PINNED (B3.3, SOH-5): a qualified anchor is lowered by its settling
  // bound before it is converted. 12.6 V after 4 h reads up to 212 mV high
  // (bands.settlingBoundV(4)): 12.388 V is under the 70 % gate (12.408 V), so
  // the 14400 s row no longer lifts this 12.407 V crank; after 12 h the bound
  // is 0 and it does. The 3900 s row is still not an anchor at all.
  expect(h.useApp.getState().fleet[0].soh?.cranksUsable).toBe(restedS >= 43200 ? 1 : 0);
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


/**
 * R2, the display half (field data 2026-10-06): an hour or two after a drive
 * the newest rest is still settling - surface charge, 12.778 V "100%" on
 * Lukesmobile 1.3 h after a hot drive. The fleet's "last rest" must stay on
 * the rest before it that settled; chargeFigure shows that tier exactly when
 * the log has stopped, which is when a settling value sat there all night.
 */
test('R2: two hours after a drive the last rest is the settled one before it, not surface charge', async () => {
  const vid = await h.DB.createVehicle({ name: 'Car' });
  await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1' });
  const nowS = Math.floor(Date.now() / 1000);
  const rows: any[] = [];
  const park = (t0: number, hours: number, v: (s: number) => number) => {
    for (let s = 0; s <= hours * 3600; s += s < 70 * 60 ? 10 : 60) rows.push({ epochS: t0 + s, volts: +v(s).toFixed(4), amps: -0.03, tempC: 28, soc: null });
  };
  const restB0 = nowS - 2 * 3600;                 // parked again two hours ago
  const driveT0 = restB0 - 20 * 60 - 10;
  const restA0 = driveT0 - 5 * 3600 - 60;         // five hours parked before that
  park(restA0, 5, (s) => 12.60 + 0.06 * Math.exp(-s / 1800));
  for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: driveT0 + s, volts: 14.1, amps: 15, tempC: 40, soc: null });
  // Falling in a straight line: the board's rules refuse it, so no 65-minute reading.
  park(restB0, 2, (s) => 12.78 - 0.015 * (s / 3600));
  await h.DB.insertSamples(FAKE_DEVICE_ID, rows);
  await h.useApp.getState().refreshFleet();
  const lr = h.useApp.getState().fleet[0].lastRest!;
  expect(lr.volts).toBeCloseTo(12.60, 2);
  expect(lr.epochS).toBeLessThan(restB0);
  // The newest rest still settling is not an anchor either.
  expect(h.useApp.getState().fleet[0].socState?.anchored ?? false).toBe(false);
});

/**
 * R3, the log half: Lukesmobile wakes itself every two hours, so it never gets
 * a 4 h+ stored row to lift the SOC gate, and its morning cranks stayed
 * refused on a v_rest read with the key on. The log has the battery quiet
 * before the key went on; that reading must count.
 */
describe('R3: a morning crank counts through the settled reading the log holds just before it', () => {
  // ⚠️ A WORKING SENSOR: one LSB every 10 min through the night (B1.6 review
  // round 2). This held a flat 25.00 C for 10 h, which by the parked rule
  // (3 h at one value) is a stuck sensor, and the crank at that value is now
  // refused as temp-frozen on a phone with no annotations too. The flat night
  // is kept below as its own refusal test.
  async function seed(withLog: boolean, flatNight = false) {
    const vid = await h.DB.createVehicle({ name: 'Car' });
    const bid = await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_cca: 625 });
    await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1' });
    const at = Math.floor(Date.now() / 1000) - 60;
    if (withLog) {
      const rows: any[] = [];
      const off = at - 10 * 3600;
      for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: off - 20 * 60 + s, volts: 14.1, amps: 15, tempC: 30, soc: null });
      for (let s = 10; at - (off + s) > 120; s += s < 70 * 60 ? 10 : 60) {
        const tempC = flatNight ? 25 : 25 + (Math.floor(s / 600) % 2) * 0.0625;
        rows.push({ epochS: off + s, volts: +(12.55 + 0.08 * Math.exp(-s / 1800)).toFixed(4), amps: -0.03, tempC, soc: null });
      }
      // The door and the key: 2.5 A for the last two minutes.
      for (let s = 110; s >= 10; s -= 10) rows.push({ epochS: at - s, volts: 12.42, amps: -2.5, tempC: 25, soc: null });
      await h.DB.insertSamples(FAKE_DEVICE_ID, rows);
    }
    await h.DB.insertCranks(FAKE_DEVICE_ID, bid, [{ seq: 1, uptimeMs: 0, epochS: at,
      vRest: 12.39, vMin: 8, iPeak: -600, durationMs: 1600, rInt: 0.007,
      ccaEst: 500, tempC: 25, sampleCount: 6000, flags: 0, bucketMs: 0.256 } as any]);
    await h.useApp.getState().refreshFleet();
    return { at };
  }

  test('with the log: the crank is graded on 12.55 V, not the loaded 12.39 V, and counts', async () => {
    const { at } = await seed(true);
    const f = h.useApp.getState().fleet[0];
    expect(f.soh?.cranksUsable).toBe(1);
    const a = f.crankAnchors!.find((x) => x.epochS < at && at - x.epochS < 300)!;
    expect(a.volts).toBeCloseTo(12.55, 2);
  });

  test('control: without the log the same crank is refused under 70 %', async () => {
    await seed(false);
    expect(h.useApp.getState().fleet[0].soh?.cranksUsable).toBe(0);
  });

  test('B1.6 review round 2: the same night at a flat 25.00 C for 10 h (parked rule, no annotation) refuses the crank as temp-frozen', async () => {
    const { at } = await seed(true, true);
    expect(h.useApp.getState().fleet[0].soh?.cranksUsable).toBe(0);
    const { markFrozenTemps } = require('../src/lib/tempHealth');
    const [c] = await markFrozenTemps(FAKE_DEVICE_ID, await h.DB.listCranks(FAKE_DEVICE_ID, 10, null));
    expect(c.epochS).toBe(at);
    expect(c.tempFrozen).toBe(true);
  });
});

test('B3.2 review: a persisted count the gap refuses does not hide a valid 12-hour seed (as the connect path\'s freshestCount)', async () => {
  const nowS = Math.floor(Date.now() / 1000);
  const vid = await h.DB.createVehicle({ name: 'Car' });
  await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_ah: 50, rated_cca: 640 });
  await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1', firmware: '0.30.1' });
  // A drive ending 14 h ago, then 14 h parked with a working sensor.
  const t0 = nowS - 14 * 3600 - 600;
  const rows: any[] = [];
  for (let s = 0; s < 600; s += 30) rows.push({ epochS: t0 + s, volts: 14.1, amps: 15, tempC: 30, soc: null });
  for (let s = 600; s <= 14 * 3600 + 600; s += 60) {
    rows.push({ epochS: t0 + s, volts: +(12.60 + 0.06 * Math.exp(-(s - 600) / 1200)).toFixed(3), amps: -0.05,
      tempC: 25 + (Math.floor(s / 600) % 2) * 0.0625, soc: null });
  }
  await h.DB.insertSamples(FAKE_DEVICE_ID, rows);
  // A count persisted 13 h ago: past MAX_OCV_SEED_AGE_S, so freshenLoadedSocState refuses it.
  const est = require('../src/domain/estimation') as typeof import('../src/domain/estimation');
  const persist = require('../src/state/socPersist') as typeof import('../src/state/socPersist');
  const old = est.seedSocFromOcv({ epoch_s: nowS - 13 * 3600 - 60, volts: 12.7, temp_c: 25, rested_s: 12 * 3600 }, 0 as never, nowS - 13 * 3600)!;
  expect(old.count!.anchored).toBe(true);
  await persist.persistSocState(FAKE_DEVICE_ID, old, nowS - 13 * 3600);
  await h.useApp.getState().refreshFleet();
  const s = h.useApp.getState().fleet[0].socState!;
  expect(s.count!.anchored).toBe(true);
  expect(s.count!.anchorKind).toBe('seed12h');
  expect(s.count!.anchorEpochS).toBeGreaterThan(nowS - 3600);
});

test('B5.5 (review round 6): the home card anchors no count on a 12-hour seed whose rest an ocv/charge window excludes (the legacy fields seed as before, D51)', async () => {
  const nowS = Math.floor(Date.now() / 1000);
  const vid = await h.DB.createVehicle({ name: 'Car' });
  await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_ah: 50, rated_cca: 640 });
  await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1', firmware: '0.30.1' });
  // The B3.2 test's night above (whose fresh 12-hour seed anchors the count): a drive ending 14 h ago, then 14 h parked.
  const t0 = nowS - 14 * 3600 - 600;
  const rows: any[] = [];
  for (let s = 0; s < 600; s += 30) rows.push({ epochS: t0 + s, volts: 14.1, amps: 15, tempC: 30, soc: null });
  for (let s = 600; s <= 14 * 3600 + 600; s += 60) {
    rows.push({ epochS: t0 + s, volts: +(12.60 + 0.06 * Math.exp(-(s - 600) / 1200)).toFixed(3), amps: -0.05,
      tempC: 25 + (Math.floor(s / 600) % 2) * 0.0625, soc: null });
  }
  await h.DB.insertSamples(FAKE_DEVICE_ID, rows);
  // One MULTISTREAM_WINDOW ('ocv' and 'charge' only) inside that rest: only countSeedExclusion can refuse the seed.
  await h.DB.upsertAnnotation({
    id: `${FAKE_DEVICE_ID}:MULTISTREAM_WINDOW:${t0 + 3 * 3600}`, device_id: FAKE_DEVICE_ID, kind: 'MULTISTREAM_WINDOW',
    from_s: t0 + 3 * 3600, to_s: t0 + 4 * 3600, source: 'owner', detector: null, detector_version: null, params: null,
    note: 'B5.5 test', retracted_at: null, created_at: nowS, updated_at: nowS,
  } as any);
  await h.useApp.getState().refreshFleet();
  const f = h.useApp.getState().fleet[0];
  expect(f.socState?.count?.anchored ?? false).toBe(false);
  // The legacy fields seed exactly as before (D51); the last rest itself is withheld with the window named.
  expect(f.socState?.anchored).toBe(true);
  expect(f.lastRest?.excluded).toMatch(/^inside a data-quality window that excludes resting voltage \(two log streams from one board\)/);
});
