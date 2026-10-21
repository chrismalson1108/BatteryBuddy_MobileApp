/**
 * Plan B1.6 (TEM-2 app part, with C7): a temperature that is not a
 * measurement stops the OCV correction - and nothing else.
 *
 * Before: the telemetry handler returned on a null tempC BEFORE
 * pullIfCrankCountMoved and followTheEngine, so a stuck or missing sensor
 * (firmware 0.33.0 sends NaN for a stuck one) also stopped crank sync and trip
 * tracking and froze the phone counter on its last value. After: the frame is
 * counted at capacity factor 1.0, crank sync and the engine follower run,
 * there is no OCV pull, no re-anchor and no ocv_readings row, and the label is
 * capped (Rough: C7's temperature-invalid cap).
 *
 * The store is the REAL one (test-utils/storeHarness) driven with scripted
 * telemetry frames. The 10-18..10-20 replay uses the real 733a log
 * (fixtures/backtest) with tempC null on every frame: an IN-SAMPLE REGRESSION
 * PIN of the plumbing, not an accuracy figure.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport, FAKE_DEVICE_ID, fakeRawState } from '../test-utils/fakeTransport';
import { loadFixture, keptSamples } from '../test-support/backtest/load';
import { TFlag, type Telemetry } from '../src/device/contract';
import { REST, socFromOcv } from '../src/domain/chemistry';
import { capacityFactor, CAPACITY_FLOOR_C, counterTerms } from '../src/domain/bands';
import { qualify } from '../src/domain/qualifier';
import type { SocState, SocStepInput } from '../src/domain/socEstimation';
import type { DqAnnotation } from '../src/domain/dataQuality';

/** Every stepSoc call the store makes, captured through the real function. */
const fed: SocStepInput[] = [];
jest.doMock('../src/domain/estimation', () => {
  const actual = jest.requireActual('../src/domain/estimation');
  return { ...actual, stepSoc: (s: SocState, x: SocStepInput) => { fed.push(x); return actual.stepSoc(s, x); } };
});

const BLE = { id: 'p1', deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' as const };
const T0 = 1_792_330_000;           // board 2026-10-18 ~13:46Z, inside the real freeze

let h: StoreHarness;
let fake: FakeTransport;
let syncSpy: jest.Mock;

async function connect(opts: { annotate?: boolean; persisted?: Partial<SocState> | null; startS?: number } = {}) {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  // The store times each frame from the previous one (Date.now), starting at connect.
  jest.setSystemTime((opts.startS ?? T0) * 1000);
  fed.length = 0;
  h = loadStore();
  const vid = await h.DB.createVehicle({ name: 'Car' });
  await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_ah: 50, rated_cca: 640 });
  await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1' });
  if (opts.persisted !== null) {
    await h.DB.saveSocState(FAKE_DEVICE_ID, {
      soc: 0.8, confidence: 0.95, restedSeconds: 0, secondsSinceAnchor: 600, driftAh: 0, anchored: true, ...opts.persisted,
    });
  }
  if (opts.annotate) {
    const a: DqAnnotation = {
      id: `${FAKE_DEVICE_ID}:TEMP_FROZEN:${T0 - 7200}`, device_id: FAKE_DEVICE_ID, kind: 'TEMP_FROZEN', from_s: T0 - 7200,
      to_s: null, source: 'detector', detector: 'detectFrozen', detector_version: 1, params: { temp_c: 19.63 },
      note: null, retracted_at: null, created_at: T0, updated_at: T0,
    };
    await h.DB.upsertAnnotation(a);
  }
  fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
  await h.useApp.getState().connectTo(BLE, vid);
  await h.useApp.getState().refreshFleet();
  syncSpy = jest.fn(async () => {});
  h.useApp.setState({ syncIfNeeded: syncSpy } as any);
}

afterEach(async () => {
  await h?.dispose();
  jest.useRealTimers();
});

/** Emit one frame at epoch `t` (the store's dt comes from Date.now). */
function frame(t: number, over: Partial<Telemetry>) {
  jest.setSystemTime(t * 1000);
  fake.emitTelemetry({ receivedAt: t * 1000, ...over });
}

const live = () => h.useApp.getState().liveSoc!;

describe.each([
  ['tempC null', { tempC: null as number | null, annotate: false }],
  ['tempC 19.625 under an open TEMP_FROZEN annotation', { tempC: 19.625, annotate: true }],
])('%s', (_name, c) => {
  test('the live gate: closed by the open annotation; open with none (then the null on the frame alone refuses)', async () => {
    await connect({ annotate: c.annotate });
    expect(h.store.liveTempGateState()).toEqual(c.annotate
      ? { deviceId: FAKE_DEVICE_ID, valid: false, sinceS: T0 - 7200 }
      : { deviceId: FAKE_DEVICE_ID, valid: true, sinceS: null });
  });

  test('pullIfCrankCountMoved fires when the crank count advances', async () => {
    await connect({ annotate: c.annotate });
    frame(T0 + 10, { volts: 12.6, amps: -0.05, tempC: c.tempC, crankCount: 0, flags: TFlag.AT_REST });
    expect(syncSpy).not.toHaveBeenCalled();
    frame(T0 + 20, { volts: 12.6, amps: -0.05, tempC: c.tempC, crankCount: 1, flags: TFlag.AT_REST });
    expect(syncSpy).toHaveBeenCalledTimes(1);
    frame(T0 + 30, { volts: 12.6, amps: -0.05, tempC: c.tempC, crankCount: 1, flags: TFlag.AT_REST });
    expect(syncSpy).toHaveBeenCalledTimes(1);
    // Also with no volts or amps at all (the ADC absent): crank sync still runs.
    frame(T0 + 40, { volts: null, amps: null, tempC: c.tempC, crankCount: 2, flags: TFlag.AT_REST });
    expect(syncSpy).toHaveBeenCalledTimes(2);
  });

  test('followTheEngine starts and stops tracking', async () => {
    await connect({ annotate: c.annotate });
    const tt = h.fakes.tripTracker;
    frame(T0 + 10, { volts: 14.2, amps: 20, tempC: c.tempC, flags: TFlag.ENGINE_RUNNING | TFlag.CHARGING });
    expect(tt.startTracking).toHaveBeenCalledWith(FAKE_DEVICE_ID);
    tt.tracking.mockReturnValue(true);
    frame(T0 + 20, { volts: 12.6, amps: -0.5, tempC: c.tempC, flags: TFlag.AT_REST });
    expect(tt.endDrive).toHaveBeenCalledWith(FAKE_DEVICE_ID);
  });

  test('3,600 s at -1.0 A on 50 Ah lowers the SoC by 2.0 +/- 0.05 points; the label is capped and says since when', async () => {
    await connect({ annotate: c.annotate });
    const before = live().soc;
    for (let t = 10; t <= 3600; t += 10) frame(T0 + t, { volts: 12.3, amps: -1.0, tempC: c.tempC, flags: TFlag.AT_REST });
    const drop = (before - live().soc) * 100;
    expect(drop).toBeGreaterThan(1.95);
    expect(drop).toBeLessThan(2.05);
    expect(fed.every((x) => x.tempValid === false)).toBe(true);
    expect(live().tempValid).toBe(false);
    const { socQuality } = require('../src/domain/estimation');
    const q = socQuality(live());
    expect(['Estimated', 'Rough', 'not measured']).toContain(q.label);
    expect(q.label).toBe('Rough');
    expect(q.detail).toMatch(/temperature unavailable since /);
  });

  test('no re-anchor and no OCV pull even after REST.minSeconds (and REST.goodSeconds) of quiet; no ocv_readings row', async () => {
    await connect({ annotate: c.annotate });
    const before = live();
    // 5 h quiet at 12.20 V - a voltage the curve calls about 45 %, against the 80 % the state holds.
    for (let t = 60; t <= 5 * 3600; t += 60) frame(T0 + t, { volts: 12.2, amps: -0.05, tempC: c.tempC, flags: TFlag.AT_REST });
    const s = live();
    expect(s.restedSeconds).toBeGreaterThan(REST.goodSeconds);
    expect(s.restedSeconds).toBeGreaterThan(REST.minSeconds);
    expect(s.secondsSinceAnchor).toBeGreaterThan(before.secondsSinceAnchor + 5 * 3600 - 120);
    // Counted only: -0.05 A for 5 h on 50 Ah is 0.5 points.
    expect((before.soc - s.soc) * 100).toBeCloseTo(0.5, 1);
    expect(socFromOcv(12.2, 0, 25)).toBeLessThan(0.5);
    const { socQuality } = require('../src/domain/estimation');
    expect(socQuality(s).label).toBe('Rough');
    await Promise.resolve();
    expect(await h.DB.listOcv(FAKE_DEVICE_ID, 0, 100)).toEqual([]);
  });

  test('C7: the point stays at -2.0 points while the band\'s lower edge carries the -20 C capacity term and the cap', async () => {
    await connect({ annotate: c.annotate });
    const before = live().soc;
    for (let t = 10; t <= 3600; t += 10) frame(T0 + t, { volts: 12.3, amps: -1.0, tempC: c.tempC, flags: TFlag.AT_REST });
    const net = (live().soc - before) * 100;
    expect(net).toBeCloseTo(-2.0, 1);
    const band = counterTerms({
      intervals: fed.map((x) => ({ dtS: x.dtSeconds, tC: x.tempValid ? x.tempC : null })),
      chargeAh: 0, dischargeAh: 1, netDeltaPct: net, ratedAh: 50, capacitySource: 'rated',
      cal: { shuntMicroOhm: 100, zeroed: false, zeroTempC: null, deviceId: FAKE_DEVICE_ID },
      selfCurrentSet: false, shuntVerified: false, tMinC: null, faultInWindow: false,
    });
    const cold = band.terms.find((t) => t.id === 'capacity-cold')!;
    const expected = 0.5 * (1 - capacityFactor(CAPACITY_FLOOR_C)) * Math.abs(net);
    expect(CAPACITY_FLOOR_C).toBe(-20);
    expect(cold.lo).toBeCloseTo(expected, 9);
    expect(cold.lo).toBeGreaterThan(0);
    expect(band.caps).toContain('temperature-invalid');
    const q = qualify('charge_pct', live().soc * 100, band.terms, band.caps);
    expect(['rough', 'withheld']).toContain(q.tier);
    expect(q.lo!).toBeLessThan(live().soc * 100 - expected + 1e-9);
  });
});

test('control: a measured temperature with no annotation still re-anchors after a settled rest', async () => {
  await connect({ annotate: false });
  for (let t = 60; t <= 5 * 3600; t += 60) frame(T0 + t, { volts: 12.2, amps: -0.05, tempC: 21.5, flags: TFlag.AT_REST });
  expect(live().tempValid).toBe(true);
  expect(live().secondsSinceAnchor).toBeLessThan(120);
  expect(live().soc).toBeLessThan(0.6);
});

/* ------------------------------------------------------------------ */

describe('the sync path stores no 25 C percentage', () => {
  test.each([
    ['a null temperature', { lastOcvTempC: null as number | null }, false],
    ['19.625 C under an open TEMP_FROZEN annotation', { lastOcvTempC: 19.625 }, true],
    ['the board\'s own TEMP_STUCK flag', { lastOcvTempC: 21.0, tempStuck: true }, false],
  ])('the board\'s resting reading with %s is stored with soc null', async (_n, over, annotate) => {
    await connect({ annotate, persisted: null });
    fake.rawState = fakeRawState({
      lastOcvEpoch: T0 - 600, lastOcvVolts: 12.57, lastOcvRestedS: 43200, reboots: 3, ...over,
    });
    jest.useRealTimers();
    await h.useApp.getState().sync().catch(() => {});
    const rows = await h.DB.listOcv(FAKE_DEVICE_ID, 0, 100);
    expect(rows.map((r) => [r.epoch_s, r.soc])).toEqual([[T0 - 600, null]]);
  });

  test('control: the same reading at a measured temperature is stored with its percentage', async () => {
    await connect({ annotate: false, persisted: null });
    fake.rawState = fakeRawState({ lastOcvEpoch: T0 - 600, lastOcvVolts: 12.57, lastOcvTempC: 21.0, lastOcvRestedS: 43200, reboots: 3 });
    jest.useRealTimers();
    await h.useApp.getState().sync().catch(() => {});
    const rows = await h.DB.listOcv(FAKE_DEVICE_ID, 0, 100);
    expect(rows).toHaveLength(1);
    expect(rows[0].soc).toBeCloseTo(socFromOcv(12.57, 0, 21.0), 6);
  });
});

/* ------------------------------------------------------------------ */

describe('real replay, 733a 10-18 11:12Z to 10-20 18:23Z, tempC null on every frame (in-sample regression pin)', () => {
  const FX = loadFixture('441d644f733a_20260929_20261020');
  const FROM = Date.UTC(2026, 9, 18, 11, 12, 0) / 1000;
  const TO = Date.UTC(2026, 9, 20, 18, 23, 59) / 1000;
  const rows = keptSamples(FX).filter((s) => s.epoch_s >= FROM && s.epoch_s <= TO && s.volts != null && s.amps != null)
    .sort((a, b) => a.epoch_s - b.epoch_s);
  const cranksIn = FX.cranks.filter((k) => k.ctx.epochTrueS >= FROM && k.ctx.epochTrueS <= TO)
    .sort((a, b) => a.ctx.epochTrueS - b.ctx.epochTrueS);
  const RAIL = 4;

  test('0 live OCV rows, 11 crank-sync triggers (#85-95), and the counted Ah equals the trapezoid of the logged amps within 1 %', async () => {
    expect(cranksIn.map((k) => k.seq)).toEqual([85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95]);
    expect(rows.length).toBeGreaterThan(10_000);
    expect(rows.filter((r) => r.dq & RAIL)).toEqual([]);      // the rail rows (10-18 02:52Z) are outside the window
    await connect({ persisted: { soc: 0.85, confidence: 0.95, secondsSinceAnchor: 600 }, startS: rows[0].epoch_s - 10 });
    // The board's lifetime counter, relative to the window (the phone holds no crank yet).
    let k = 0;
    for (const r of rows) {
      while (k < cranksIn.length && cranksIn[k].ctx.epochTrueS <= r.epoch_s) k++;
      frame(r.epoch_s, {
        volts: r.volts!, amps: r.amps!, tempC: null, crankCount: k,
        flags: r.volts! >= 13.2 ? TFlag.ENGINE_RUNNING | TFlag.CHARGING : TFlag.AT_REST,
      });
    }
    await Promise.resolve();
    expect(await h.DB.listOcv(FAKE_DEVICE_ID, 0, 1000)).toEqual([]);
    expect(syncSpy).toHaveBeenCalledTimes(11);
    expect(fed.length).toBe(rows.length);
    expect(fed.every((x) => x.tempValid === false)).toBe(true);
    // What the counter was fed: amps x dt over every frame.
    const counted = fed.reduce((s, x) => s + (x.amps * x.dtSeconds) / 3600, 0);
    // The logged amps, trapezoid, intervals over 120 s and rail rows skipped (dataset README).
    let trap = 0;
    for (let i = 1; i < rows.length; i++) {
      const g = rows[i].epoch_s - rows[i - 1].epoch_s;
      if (g > 120 || (rows[i].dq & RAIL) || (rows[i - 1].dq & RAIL)) continue;
      trap += ((rows[i].amps! + rows[i - 1].amps!) / 2) * g / 3600;
    }
    expect(Math.abs(trap)).toBeGreaterThan(1);
    expect(Math.abs(counted - trap) / Math.abs(trap)).toBeLessThan(0.01);
    // And the count moved: it did not freeze on its last value.
    expect(live().soc).toBeLessThan(0.85);
    expect(live().anchored).toBe(true);
    expect(live().tempValid).toBe(false);
  }, 120_000);
});
