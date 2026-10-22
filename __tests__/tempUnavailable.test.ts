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
import { TFlag, type LogSample, type Telemetry } from '../src/device/contract';
import { REST, socFromOcv } from '../src/domain/chemistry';
import { capacityFactor, CAPACITY_FLOOR_C, counterTerms } from '../src/domain/bands';
import { qualify } from '../src/domain/qualifier';
import type { SocState, SocStepInput } from '../src/domain/socEstimation';
import type { DqAnnotation } from '../src/domain/dataQuality';

/** Every stepSoc call the store makes, captured through the real function (inputs, and the state before and after). */
const fed: SocStepInput[] = [];
const steps: { before: SocState; after: SocState }[] = [];
jest.doMock('../src/domain/estimation', () => {
  const actual = jest.requireActual('../src/domain/estimation');
  return {
    ...actual,
    stepSoc: (s: SocState, x: SocStepInput) => {
      fed.push(x);
      const out = actual.stepSoc(s, x);
      steps.push({ before: s, after: out });
      return out;
    },
  };
});

const BLE = { id: 'p1', deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' as const };
const T0 = 1_792_330_000;           // board 2026-10-18 13:26:40Z, inside the real freeze

let h: StoreHarness;
let fake: FakeTransport;
let syncSpy: jest.Mock;

async function connect(opts: {
  annotate?: boolean; persisted?: Partial<SocState> | null; startS?: number;
  rawState?: ReturnType<typeof fakeRawState> | null; samples?: LogSample[];
} = {}) {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  // The store times each frame from the previous one (Date.now), starting at connect.
  jest.setSystemTime((opts.startS ?? T0) * 1000);
  fed.length = 0;
  steps.length = 0;
  h = loadStore();
  const vid = await h.DB.createVehicle({ name: 'Car' });
  await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_ah: 50, rated_cca: 640 });
  await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1' });
  if (opts.persisted !== null) {
    const state = { soc: 0.8, confidence: 0.95, restedSeconds: 0, secondsSinceAnchor: 600, driftAh: 0, anchored: true, ...opts.persisted };
    // A state with a SOC-7 count is saved the way the store saves it (B3.2: socPersist), so the count survives.
    if (state.count) await require('../src/state/socPersist').persistSocState(FAKE_DEVICE_ID, state, opts.startS ?? T0);
    else await h.DB.saveSocState(FAKE_DEVICE_ID, state);
  }
  if (opts.annotate) {
    const a: DqAnnotation = {
      id: `${FAKE_DEVICE_ID}:TEMP_FROZEN:${T0 - 7200}`, device_id: FAKE_DEVICE_ID, kind: 'TEMP_FROZEN', from_s: T0 - 7200,
      to_s: null, source: 'detector', detector: 'detectFrozen', detector_version: 1, params: { temp_c: 19.63 },
      note: null, retracted_at: null, created_at: T0, updated_at: T0,
    };
    await h.DB.upsertAnnotation(a);
  }
  fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1', samples: opts.samples ?? [] }));
  if (opts.rawState) fake.rawState = opts.rawState;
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

/** socQuality's own time format (socEstimation.ts sinceText). */
const sinceText = (epochS: number) =>
  new Date(epochS * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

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
    // B1.6 review: the TIME is when the temperature stopped being a
    // measurement - the open annotation's start (2 h before this connect),
    // not this connection's first frame. With no annotation the first null
    // frame is all the phone knows.
    const since = c.annotate ? T0 - 7200 : T0 + 10;
    expect(live().tempInvalidSinceS).toBe(since);
    expect(q.detail).toBe(`Counted, not re-measured: temperature unavailable since ${sinceText(since)}`);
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
    // And the COUNTER'S OWN change agrees with what it was fed (review note):
    // on every discharge step (efficiency 1, no OCV pull with tempValid
    // false) the SoC moved by exactly amps x dt / capacity. Charge steps carry
    // chargeAcceptance < 1 and are left out.
    const dsg = steps.map((st, i) => ({ st, x: fed[i] })).filter(({ st, x }) => x.amps <= 0 && st.after.soc > 0 && st.after.soc < 1);
    expect(dsg.length).toBeGreaterThan(5_000);
    const socAh = dsg.reduce((a, { st }) => a + (st.after.soc - st.before.soc) * 50, 0);
    const fedAh = dsg.reduce((a, { x }) => a + (x.amps * x.dtSeconds) / 3600, 0);
    expect(fedAh).toBeLessThan(-1);
    expect(Math.abs(socAh - fedAh)).toBeLessThan(1e-6);
    // And the count moved: it did not freeze on its last value.
    expect(live().soc).toBeLessThan(0.85);
    expect(live().anchored).toBe(true);
    expect(live().tempValid).toBe(false);
  }, 120_000);
});

/* ------------------------------------------------------------------ *
 * B1.6 review fixes
 * ------------------------------------------------------------------ */

/**
 * The normal flow: park overnight, connect in the morning. The phone's log
 * stops at last night's drive; the night - here 13 h at one logged value,
 * 18.00 C - arrives ONLY through this sync's getSamples. Synthetic rows.
 */
function overnight(frozen: boolean): { samples: LogSample[]; readingS: number } {
  const readingS = T0 - 600;
  const restS = readingS - 13 * 3600;
  const samples: LogSample[] = [];
  for (let t = restS - 1800; t < restS; t += 10) samples.push({ epochS: t, volts: 14.1, amps: 12, tempC: 30 + ((t / 10) % 5) * 0.0625, soc: null });
  for (let t = restS; t <= readingS + 60; t += 60) {
    const i = (t - restS) / 60;
    samples.push({ epochS: t, volts: 12.55, amps: -0.03, tempC: frozen ? 18 : 18 + (Math.floor(i / 10) % 2) * 0.0625, soc: null });
  }
  return { samples, readingS };
}
const nightRaw = (readingS: number) => fakeRawState({
  lastOcvEpoch: readingS, lastOcvVolts: 12.55, lastOcvTempC: 18, lastOcvRestedS: 43200, reboots: 3,
});
/** Sync on the real event loop with the clock held just after the reading (DB.latestSample bounds rows at now). */
async function syncAt(nowS: number) {
  jest.useRealTimers();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(nowS * 1000);
  try { await h.useApp.getState().sync().catch(() => {}); } finally { clock.mockRestore(); }
}

describe('fix 1: the board\'s resting reading is judged on the log that ends in it', () => {
  test('a freeze that began during the rest, seen only through this sync\'s samples: the row is stored with soc null', async () => {
    const { samples, readingS } = overnight(true);
    await connect({ persisted: null });
    // Nothing on the phone at connect: the pre-sync log cannot see the run.
    expect(await h.DB.latestSample(FAKE_DEVICE_ID, 0)).toBeNull();
    fake.samples = samples;
    fake.rawState = nightRaw(readingS);
    await syncAt(T0);
    const rows = await h.DB.listOcv(FAKE_DEVICE_ID, 0, 100);
    expect(rows.map((r) => [r.epoch_s, r.volts, r.soc])).toEqual([[readingS, 12.55, null]]);
    // The verdict the row was stored under is the one the log now gives.
    const { tempValidAt } = require('../src/lib/tempHealth');
    expect(await tempValidAt(FAKE_DEVICE_ID, readingS, 18)).toEqual({ valid: false, reason: 'frozen-parked' });
  });

  test('control: the same night with a working sensor (one LSB every 10 min) is stored with its percentage', async () => {
    const { samples, readingS } = overnight(false);
    await connect({ persisted: null });
    fake.samples = samples;
    fake.rawState = nightRaw(readingS);
    await syncAt(T0);
    const rows = await h.DB.listOcv(FAKE_DEVICE_ID, 0, 100);
    expect(rows).toHaveLength(1);
    expect(rows[0].soc).toBeCloseTo(socFromOcv(12.55, 0, 18), 6);
  });
});

describe('fix 1: a connect seed is judged again once the first sync\'s samples land', () => {
  test('seeded from the board\'s live frame at connect; the night arrives frozen; after the sync the state has lost its anchor (and is saved so)', async () => {
    const { samples, readingS } = overnight(true);
    await connect({ persisted: null, rawState: nightRaw(readingS), samples });
    // At connect the phone's log is empty: the seed was taken, and judged valid on nothing.
    expect(live().anchored).toBe(true);
    expect(live().soc).toBeCloseTo(socFromOcv(12.55, 0, 18), 6);
    await syncAt(T0 + 30);
    expect(live().anchored).toBe(false);
    expect((await h.DB.loadSocState(FAKE_DEVICE_ID))?.anchored).toBe(false);
    const { socQuality } = require('../src/domain/estimation');
    expect(socQuality(live()).label).toBe('not measured');
    // And the fleet refresh that follows the sync shows no charge measurement.
    expect(h.useApp.getState().fleet[0].socState?.anchored ?? false).toBe(false);
  });

  test('control: a working sensor through the night keeps the seed', async () => {
    const { samples, readingS } = overnight(false);
    await connect({ persisted: null, rawState: nightRaw(readingS), samples });
    expect(live().anchored).toBe(true);
    await syncAt(T0 + 30);
    expect(live().anchored).toBe(true);
    expect(live().soc).toBeCloseTo(socFromOcv(12.55, 0, 18), 6);
  });
});

describe('round 2, fix 2: between connect and the first sync the gate has judged nothing, so nothing re-anchors', () => {
  const quiet = (from: number, n: number, tempC: number) => {
    for (let k = 1; k <= n; k++) frame(from + k, { volts: 12.55, amps: -0.03, tempC, flags: TFlag.AT_REST });
  };

  test('20 quiet frames at the stuck 18.00 C while the sync is still fetching the night: held, then the seed is revoked', async () => {
    const { samples, readingS } = overnight(true);
    await connect({ persisted: null, rawState: nightRaw(readingS), samples });
    expect(live().anchored).toBe(true);
    const seedAge = live().secondsSinceAnchor;
    // The seed carries the board's rested_s (43,200 s), so before this fix the
    // FIRST of these frames hard re-anchored at 18.00 C, and recheckSeed read
    // the fresh anchor as "re-anchored since" and kept it.
    quiet(T0, 20, 18);
    expect(live().secondsSinceAnchor).toBeGreaterThanOrEqual(seedAge + 19);
    expect(steps.every((x) => x.after.secondsSinceAnchor > 0)).toBe(true);
    expect(fed.every((x) => x.holdCorrection === true)).toBe(true);
    // Held is not "invalid": the label is not capped by a verdict nobody made.
    expect(live().tempValid).not.toBe(false);
    await new Promise((r) => setImmediate(r));
    expect((await h.DB.listOcv(FAKE_DEVICE_ID, 0, 100)).filter((r) => r.epoch_s > readingS)).toEqual([]);
    await syncAt(T0 + 30);
    expect(h.store.liveTempGateState()).toEqual(expect.objectContaining({ deviceId: FAKE_DEVICE_ID, valid: false }));
    expect(live().anchored).toBe(false);
    expect((await h.DB.loadSocState(FAKE_DEVICE_ID))?.anchored).toBe(false);
    expect(h.useApp.getState().fleet[0].socState?.anchored ?? false).toBe(false);
  });

  test('control: a working sensor - held until the sync, then the next quiet frame re-anchors at a judged temperature', async () => {
    const { samples, readingS } = overnight(false);
    await connect({ persisted: null, rawState: nightRaw(readingS), samples });
    quiet(T0, 20, 18.0625);
    expect(fed.every((x) => x.holdCorrection === true)).toBe(true);
    expect(steps.every((x) => x.after.secondsSinceAnchor > 0)).toBe(true);
    await syncAt(T0 + 30);
    expect(h.store.liveTempGateState()).toEqual(expect.objectContaining({ deviceId: FAKE_DEVICE_ID, valid: true }));
    expect(live().anchored).toBe(true);
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    fed.length = 0;
    steps.length = 0;
    quiet(T0 + 40, 3, 18.0625);
    expect(fed.every((x) => x.holdCorrection === false)).toBe(true);
    expect(live().anchored).toBe(true);
    expect(live().secondsSinceAnchor).toBeLessThan(3);
    expect(live().tempValid).toBe(true);
  });

  test('a reconnect holds again until ITS OWN sync: a completed sync of the previous link does not carry over', async () => {
    const { samples, readingS } = overnight(false);
    await connect({ persisted: null, rawState: nightRaw(readingS), samples });
    await syncAt(T0 + 30);
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    fed.length = 0;
    quiet(T0 + 40, 2, 18.0625);
    expect(fed.every((x) => x.holdCorrection === false)).toBe(true);
    await h.useApp.getState().disconnect().catch(() => {});
    fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1', samples }));
    fake.rawState = nightRaw(readingS);
    jest.setSystemTime((T0 + 100) * 1000);
    await h.useApp.getState().connectTo(BLE, h.useApp.getState().fleet[0].vehicle.id);
    fed.length = 0;
    quiet(T0 + 100, 5, 18.0625);
    expect(fed.length).toBe(5);
    expect(fed.every((x) => x.holdCorrection === true)).toBe(true);
  });
});

describe('fix 3: the cap travels with the persisted state to the home card', () => {
  const { chargeFigure, emptyPhoneCount } = jest.requireActual('../src/domain/socEstimation');
  // RE-PINNED (plan B3.2): the home card's measured tier is the phone's SOC-7 count, so the persisted state
  // carries one (a 12-hour rest 10 min before T0, at a measured 21.5 °C), and the card gets the battery's
  // rating (no rating, no count). Its tier is the qualifier's: Rough from the start (the unresolved
  // beyond-12 h term), so what these tests discriminate is the CAPTION (and, for N2, the caps).
  const COUNT = {
    ...emptyPhoneCount(), soc: 0.8, anchored: true, anchorKind: 'rested12h', anchorEpochS: T0 - 600, anchorParkedS: 43200,
    anchorTempC: 21.5, anchorTempValid: true, anchorVoltsCalibrated: false, anchorVolts: 12.55, anchorSoc: 0.8,
    sinceAnchorS: 600, countedS: 600, validS: 600, tempBins: { 21: 600 }, tMinC: 21.5, tMaxC: 21.5,
  };
  const card = () => {
    const f = h.useApp.getState().fleet[0];
    return chargeFigure({ socState: f.socState, reading: null, lastRest: null, chemistry: 0, nowS: T0 + 700, battery: { rated_ah: 50, rated_cca: 640 } });
  };

  test('60 frames with tempC null at -1 A: the home card says Rough, temperature unavailable - live and after the live state is gone', async () => {
    await connect({ annotate: false, persisted: { count: COUNT } });
    expect(card().kind).toBe('measured');
    expect(card().detail).not.toMatch(/temperature unavailable/);
    for (let t = 10; t <= 600; t += 10) frame(T0 + t, { volts: 12.3, amps: -1.0, tempC: null, flags: TFlag.AT_REST });
    expect(live().tempValid).toBe(false);
    await new Promise((r) => setImmediate(r));
    await h.useApp.getState().refreshFleet();
    expect(h.useApp.getState().fleet[0].socState?.tempValid).toBe(false);
    expect(card()).toEqual(expect.objectContaining({ kind: 'measured', label: 'Rough' }));
    expect(card().detail).toBe(`Counted, not re-measured: temperature unavailable since ${sinceText(T0 + 10)}`);
    // The live state gone (a disconnect, an app restart): the persisted flag still caps it.
    h.useApp.setState({ liveSoc: null, activeDeviceId: null } as any);
    await h.useApp.getState().refreshFleet();
    expect(card().label).toBe('Rough');
    expect(card().detail).toContain(sinceText(T0 + 10));
    expect(await h.DB.syncWatermark(h.store.SOC_TEMP_INVALID_SCOPE, FAKE_DEVICE_ID)).toBe(T0 + 10);
  });

  // RE-PINNED (plan B3.2, B1.6 hand-off N2): the interim flag (SOC_TEMP_INVALID_SCOPE) still clears on the
  // first measured frame, but the COUNT keeps the cap: the counting done while the temperature was not
  // measured is still in it, and bands.counterTerms keeps temperature-invalid and the -20 °C capacity term
  // for that window until a 12-hour re-anchor. Before B3.2 this asserted the card was uncapped here.
  test('a measured temperature again clears the interim flag, but the count keeps its cap until a re-anchor (N2)', async () => {
    await connect({ annotate: false, persisted: { count: COUNT } });
    for (let t = 10; t <= 100; t += 10) frame(T0 + t, { volts: 12.3, amps: -1.0, tempC: null, flags: TFlag.AT_REST });
    await new Promise((r) => setImmediate(r));
    expect(await h.DB.syncWatermark(h.store.SOC_TEMP_INVALID_SCOPE, FAKE_DEVICE_ID)).toBe(T0 + 10);
    frame(T0 + 110, { volts: 12.3, amps: -1.0, tempC: 21.5, flags: TFlag.AT_REST });
    await new Promise((r) => setImmediate(r));
    expect(await h.DB.syncWatermark(h.store.SOC_TEMP_INVALID_SCOPE, FAKE_DEVICE_ID)).toBe(0);
    expect(live().tempValid).toBe(true);
    expect(live().count!.invalidS).toBeGreaterThan(0);
    // The live count: the interim caption is gone, the cap is not.
    const c = chargeFigure({ socState: live(), reading: null, lastRest: null, chemistry: 0, nowS: T0 + 110, battery: { rated_ah: 50, rated_cca: 640 } });
    expect(c.kind).toBe('measured');
    expect(c.detail).not.toMatch(/temperature unavailable since/);
    expect(c.detail).toMatch(/Counted through \d+ min without a measured temperature/);
    expect(c.q.caps).toContain('temperature-invalid');
    expect(c.q.tier).toBe('rough');
    // The home card (the persisted state, through refreshFleet) no longer says "since" either.
    await h.useApp.getState().refreshFleet();
    // The kind first (B3.2 review): a refused count would pass the detail check below trivially.
    expect(card().kind).toBe('measured');
    // RE-PINNED (B5.3, report Appendix C.2 item 1): the home card reads the PERSISTED count, saved before the
    // null-temperature frames (invalidS 0), freshened with the 110 s since as time the phone did not watch. That
    // time is banded exactly as before (an invalid temperature, the -20 °C capacity floor) and keeps the Rough
    // ceiling, but its cap is now `unwatched-time`, not `temperature-invalid`. This assertion used to pass only
    // because unwatched time was mislabelled as an unmeasured temperature; the live count above, which holds
    // the 100 s really counted without a temperature, still carries temperature-invalid.
    const home = h.useApp.getState().fleet[0].socState!.count!;
    expect(home.invalidS).toBe(0);
    expect(home.gapS).toBeGreaterThan(0);
    expect(card().q.caps).toContain('unwatched-time');
    expect(card().q.tier).toBe('rough');
    expect(card().detail).not.toMatch(/temperature unavailable since/);
    // N2 for the home card itself (B5.3 review round 1): once the live count is persisted (a disconnect saves
    // liveSoc), the home card carries the 100 s counted without a temperature and keeps temperature-invalid
    // until a re-anchor, even though the interim flag has cleared.
    await h.useApp.getState().disconnect().catch(() => {});
    await h.useApp.getState().refreshFleet();
    const persisted = h.useApp.getState().fleet[0].socState!.count!;
    expect(persisted.invalidS).toBe(100);
    expect(card().kind).toBe('measured');
    expect(card().q.caps).toContain('temperature-invalid');
    expect(card().q.tier).toBe('rough');
    expect(card().detail).not.toMatch(/temperature unavailable since/);
  });

  test('a reconnect keeps the original time: the persisted state comes back capped, since the first invalid frame', async () => {
    await connect({ annotate: false });
    for (let t = 10; t <= 300; t += 10) frame(T0 + t, { volts: 12.3, amps: -1.0, tempC: null, flags: TFlag.AT_REST });
    await new Promise((r) => setImmediate(r));
    const s = live();
    await h.DB.saveSocState(FAKE_DEVICE_ID, s);
    await h.useApp.getState().disconnect().catch(() => {});
    fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    const vid = h.useApp.getState().fleet[0].vehicle.id;
    jest.setSystemTime((T0 + 4000) * 1000);
    await h.useApp.getState().connectTo(BLE, vid);
    frame(T0 + 4010, { volts: 12.3, amps: -1.0, tempC: null, flags: TFlag.AT_REST });
    expect(live().tempValid).toBe(false);
    expect(live().tempInvalidSinceS).toBe(T0 + 10);
  });
});

describe('B4.6 (B1.6 review round 2, N3): "since" never moves later on a reconnect, whichever seed wins', () => {
  // The reconnect test above picks the persisted state. When the board's own live estimator is FRESHER, pickSocSeed
  // takes it, and that seed carried no "temperature unavailable since": the first invalid frame after the
  // reconnect started the clock again at the frame, and persistTempInvalid wrote that later time over the earlier
  // one in soc:temp_invalid_since. The label then claimed the sensor stopped at the reconnect.
  async function invalidThenReconnect(rawState: ReturnType<typeof fakeRawState> | null) {
    await connect({ annotate: false });
    for (let t = 10; t <= 300; t += 10) frame(T0 + t, { volts: 12.3, amps: -1.0, tempC: null, flags: TFlag.AT_REST });
    await new Promise((r) => setImmediate(r));
    await h.DB.saveSocState(FAKE_DEVICE_ID, live());
    expect(await h.DB.syncWatermark(h.store.SOC_TEMP_INVALID_SCOPE, FAKE_DEVICE_ID)).toBe(T0 + 10);
    await h.useApp.getState().disconnect().catch(() => {});
    fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    if (rawState) fake.rawState = rawState;
    jest.setSystemTime((T0 + 4000) * 1000);
    await h.useApp.getState().connectTo(BLE, h.useApp.getState().fleet[0].vehicle.id);
  }

  test('the board\'s fresher live seed wins: the label keeps the original time, and the stored time does not move', async () => {
    // A 12-hour reading 10 s before the reconnect: fresher than the persisted state's anchor, so it seeds.
    await invalidThenReconnect(fakeRawState({ lastOcvEpoch: T0 + 3990, lastOcvVolts: 12.57, lastOcvTempC: 21.0, lastOcvRestedS: 43200, reboots: 3 }));
    expect(live().secondsSinceAnchor).toBeLessThan(600);   // the live seed was picked, not the persisted state
    expect(live().tempValid).toBe(false);
    expect(live().tempInvalidSinceS).toBe(T0 + 10);
    frame(T0 + 4010, { volts: 12.3, amps: -1.0, tempC: null, flags: TFlag.AT_REST });
    await new Promise((r) => setImmediate(r));
    expect(live().tempInvalidSinceS).toBe(T0 + 10);
    expect(await h.DB.syncWatermark(h.store.SOC_TEMP_INVALID_SCOPE, FAKE_DEVICE_ID)).toBe(T0 + 10);
  });

  test('no soc_state row at all (only the stored start): the label and the stored time still keep the original time', async () => {
    // Review round 5: the carry read the persisted state through withTempValidity, which returns null for a
    // null state, so a stored soc:temp_invalid_since with no soc_state row was not carried.
    await connect({ annotate: false });
    for (let t = 10; t <= 300; t += 10) frame(T0 + t, { volts: 12.3, amps: -1.0, tempC: null, flags: TFlag.AT_REST });
    await new Promise((r) => setImmediate(r));
    await h.useApp.getState().disconnect().catch(() => {});
    await (await h.DB.db()).runAsync('DELETE FROM soc_state WHERE device_id = ?', [FAKE_DEVICE_ID]);
    expect(await h.DB.loadSocState(FAKE_DEVICE_ID)).toBeNull();
    expect(await h.DB.syncWatermark(h.store.SOC_TEMP_INVALID_SCOPE, FAKE_DEVICE_ID)).toBe(T0 + 10);
    fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    jest.setSystemTime((T0 + 4000) * 1000);
    await h.useApp.getState().connectTo(BLE, h.useApp.getState().fleet[0].vehicle.id);
    frame(T0 + 4010, { volts: 12.3, amps: -1.0, tempC: null, flags: TFlag.AT_REST });
    await new Promise((r) => setImmediate(r));
    expect(live().tempValid).toBe(false);
    expect(live().tempInvalidSinceS).toBe(T0 + 10);
    expect(await h.DB.syncWatermark(h.store.SOC_TEMP_INVALID_SCOPE, FAKE_DEVICE_ID)).toBe(T0 + 10);
  });
});

describe('fix 4: "since" walks back through contiguous temperature annotations', () => {
  test('733a\'s TEMP_INVALID lead-up, seeded freeze and open continuation: the live gate says since board 10-18 10:54:05Z', async () => {
    const DQ = require('../src/domain/dataQuality');
    const A = '441d644f733a';
    const now = 1_800_000_000;
    const seeds = DQ.KNOWN_ANNOTATIONS.filter((a: DqAnnotation) => a.device_id === A && (a.kind === 'TEMP_INVALID' || a.kind === 'TEMP_FROZEN'))
      .map((a: DqAnnotation) => DQ.knownAnnotationRow(a, now));
    const cont = DQ.knownContinuationRow(DQ.KNOWN_CONTINUATIONS[0], now);
    const { unavailableSince } = require('../src/lib/tempHealth');
    expect(unavailableSince([...seeds, cont], A, cont.from_s)).toBe(1792320845);
    // Not through a gap: without the seeded freeze the continuation stands alone.
    expect(unavailableSince([cont], A, cont.from_s)).toBe(cont.from_s);
    // Not through a retracted row, or another device's.
    const retracted = seeds.map((x: DqAnnotation) => ({ ...x, retracted_at: now }));
    expect(unavailableSince([...retracted, cont], A, cont.from_s)).toBe(cont.from_s);
    expect(unavailableSince([...seeds.map((x: DqAnnotation) => ({ ...x, device_id: 'other' })), cont], A, cont.from_s)).toBe(cont.from_s);
  });

  test('the store feeds the gate\'s start to stepSoc: an open TEMP_FROZEN from 2 days back is the label\'s time, across frames', async () => {
    await connect({ annotate: false });
    const a: DqAnnotation = {
      id: `${FAKE_DEVICE_ID}:TEMP_FROZEN:${T0 - 2 * 86400}`, device_id: FAKE_DEVICE_ID, kind: 'TEMP_FROZEN', from_s: T0 - 2 * 86400,
      to_s: null, source: 'detector', detector: 'detectFrozen', detector_version: 1, params: { temp_c: 19.63 },
      note: null, retracted_at: null, created_at: T0, updated_at: T0,
    };
    await h.DB.upsertAnnotation(a);
    // The gate is recomputed on connect and after each sync; reconnect to pick it up.
    await h.useApp.getState().disconnect().catch(() => {});
    fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(BLE, h.useApp.getState().fleet[0].vehicle.id);
    expect(h.store.liveTempGateState()).toEqual({ deviceId: FAKE_DEVICE_ID, valid: false, sinceS: T0 - 2 * 86400 });
    for (let t = 10; t <= 60; t += 10) frame(T0 + t, { volts: 12.3, amps: -1.0, tempC: 19.625, flags: TFlag.AT_REST });
    expect(live().tempInvalidSinceS).toBe(T0 - 2 * 86400);
  });
});
