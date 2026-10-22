/**
 * The phone count's gap check across a dropped connect, and the frames the count did not see (plan B3.2
 * review). On the real store (test-utils/storeHarness) with a scripted radio. Synthetic.
 *
 *  - C5: a count installed at connect rests on the gap since its save, checked against the log only after
 *    the connection's first sync. A link that dropped before that sync used to lose the check: the drop's
 *    save moved soc:saved_at forward and the next connect checked only from the new save, so a drive in
 *    the first gap was never seen. The start of an unchecked gap is now persisted (socPersist
 *    markGapUnverified) until a check clears it.
 *  - A frame gap past the 60 s step cap is unobserved time: the quiet clock restarts and the gap is
 *    carried in the band (noteUnobservedTime).
 *  - A frame whose fleet lookup fails (the list being rebuilt) does not wipe an anchored count.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport, FAKE_DEVICE_ID } from '../test-utils/fakeTransport';
import { Chemistry } from '../src/device/contract';

const BLE = { id: 'p1', deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' as const };
const T0 = 1_800_000_000;
const H = 3600;
let h: StoreHarness;

type Sample = { epochS: number; volts: number; amps: number; tempC: number; soc: number; flags: number };

/** Every 10 minutes from T0 - 10 h to T0 + 5 min, parked at 12.60 V; `drive` adds a 13.6 V run at T0 - 5 h. */
function gapLog(drive: boolean): Sample[] {
  const out: Sample[] = [];
  for (let t = T0 - 10 * H; t <= T0 + 300; t += 600) out.push({ epochS: t, volts: 12.6, amps: -0.05, tempC: 21.5, soc: 0.9, flags: 0 });
  if (drive) for (let t = T0 - 5 * H; t < T0 - 5 * H + 1800; t += 120) out.push({ epochS: t + 1, volts: 13.6, amps: 20, tempC: 21.5, soc: 0.9, flags: 0 });
  return out.sort((a, b) => a.epochS - b.epochS);
}

/** A store with a rated battery and a count persisted at T0 - 10 h from a 12-hour reading. */
async function setUp(): Promise<string> {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.setSystemTime((T0 - 10 * H) * 1000);
  h = loadStore();
  const vid = await h.DB.createVehicle({ name: 'Car' });
  await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_ah: 50, rated_cca: 640 });
  await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1' });
  const est = require('../src/domain/estimation') as typeof import('../src/domain/estimation');
  const persist = require('../src/state/socPersist') as typeof import('../src/state/socPersist');
  const seeded = est.seedSocFromOcv({ epoch_s: T0 - 10 * H - 600, volts: 12.6, temp_c: 21.5, rested_s: 12 * H }, Chemistry.Flooded, T0 - 10 * H)!;
  expect(seeded.count!.anchored).toBe(true);
  await persist.persistSocState(FAKE_DEVICE_ID, seeded, T0 - 10 * H);
  return vid;
}

afterEach(async () => {
  await h?.dispose();
  jest.useRealTimers();
});

async function connect(vid: string, samples: Sample[], opts: { failSync?: boolean } = {}): Promise<FakeTransport> {
  const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1', samples: samples as never }));
  if (opts.failSync) fake.on('getSamples', new Error('link lost'));
  await h.useApp.getState().connectTo(BLE, vid);
  return fake;
}

describe('C5 across a dropped connect', () => {
  test('a drive in the first gap refuses the count even when the link dropped before that connect\'s first sync', async () => {
    const vid = await setUp();
    // Connect #1 at T0: the persisted count (saved 10 h ago) is installed; its sync fails (the board reset).
    jest.setSystemTime(T0 * 1000);
    await connect(vid, gapLog(true), { failSync: true });
    await h.useApp.getState().sync().catch(() => {});
    expect(h.useApp.getState().liveSoc!.count!.anchored).toBe(true);
    // The drop: disconnect saves the state, moving soc:saved_at to T0 + 20.
    jest.setSystemTime((T0 + 20) * 1000);
    await h.useApp.getState().disconnect();
    // Connect #2 at T0 + 60, whose sync lands the log of the first gap.
    jest.setSystemTime((T0 + 60) * 1000);
    await connect(vid, gapLog(true));
    await h.useApp.getState().sync().catch(() => {});
    expect(h.useApp.getState().liveSoc!.count!.anchored).toBe(false);
  });

  test('control: the same flow with no drive in the gap keeps the count, and the check clears the mark', async () => {
    const vid = await setUp();
    jest.setSystemTime(T0 * 1000);
    await connect(vid, gapLog(false), { failSync: true });
    await h.useApp.getState().sync().catch(() => {});
    jest.setSystemTime((T0 + 20) * 1000);
    await h.useApp.getState().disconnect();
    const persist = require('../src/state/socPersist') as typeof import('../src/state/socPersist');
    const anchor = h.useApp.getState().liveSoc!.count!.anchorEpochS;
    expect(await persist.loadGapUnverified(FAKE_DEVICE_ID, anchor)).toBe(T0 - 10 * H);
    jest.setSystemTime((T0 + 60) * 1000);
    await connect(vid, gapLog(false));
    await h.useApp.getState().sync().catch(() => {});
    expect(h.useApp.getState().liveSoc!.count!.anchored).toBe(true);
    expect(await persist.loadGapUnverified(FAKE_DEVICE_ID, anchor)).toBeNull();
  });
});

describe('C5 on the live screen: a connect count is not shown before its gap has been checked (review round 2)', () => {
  /** A count persisted at T0 - 2 h from a 12-hour reading, on a 50 Ah battery. */
  async function setUpRecent(): Promise<string> {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    jest.setSystemTime((T0 - 2 * H) * 1000);
    h = loadStore();
    const vid = await h.DB.createVehicle({ name: 'Car' });
    await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_ah: 50, rated_cca: 640 });
    await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1' });
    const est = require('../src/domain/estimation') as typeof import('../src/domain/estimation');
    const persist = require('../src/state/socPersist') as typeof import('../src/state/socPersist');
    const seeded = est.seedSocFromOcv({ epoch_s: T0 - 2 * H - 600, volts: 12.6, temp_c: 21.5, rested_s: 12 * H }, Chemistry.Flooded, T0 - 2 * H)!;
    expect(seeded.count!.anchored).toBe(true);
    await persist.persistSocState(FAKE_DEVICE_ID, seeded, T0 - 2 * H);
    return vid;
  }
  /** Parked every 10 minutes over the 2 h gap; `drive` adds a 30-minute 30 A run at 14.2 V an hour in. */
  function recentLog(drive: boolean): Sample[] {
    const out: Sample[] = [];
    for (let t = T0 - 2 * H; t <= T0 + 300; t += 600) out.push({ epochS: t, volts: 12.6, amps: -0.05, tempC: 21.5, soc: 0.9, flags: 0 });
    if (drive) for (let t = T0 - H; t < T0 - H + 1800; t += 120) out.push({ epochS: t + 1, volts: 14.2, amps: 30, tempC: 21.5, soc: 0.9, flags: 0 });
    return out.sort((a, b) => a.epochS - b.epochS);
  }
  const figure = () => {
    const est = require('../src/domain/estimation') as typeof import('../src/domain/estimation');
    return est.chargeFigure({
      socState: h.useApp.getState().liveSoc, reading: null, lastRest: null, chemistry: Chemistry.Flooded,
      nowS: Math.floor(Date.now() / 1000), battery: { rated_ah: 50, rated_cca: 640 }, cal: { deviceId: FAKE_DEVICE_ID },
    });
  };

  test('a drive in the gap and a first sync that keeps failing: no measured figure for the whole connection', async () => {
    const vid = await setUpRecent();
    jest.setSystemTime(T0 * 1000);
    await connect(vid, recentLog(true), { failSync: true });
    // Before any sync, and after a failed one: the count is installed (it keeps counting) but not shown.
    expect(h.useApp.getState().liveSoc!.count!.anchored).toBe(true);
    expect(h.useApp.getState().liveSoc!.count!.gapUnverifiedFromS).toBe(T0 - 2 * H);
    let f = figure();
    expect(f.pct).toBeNull();
    expect(f.kind).not.toBe('measured');
    expect(f.q.tier).toBe('withheld');
    await h.useApp.getState().sync().catch(() => {});
    jest.setSystemTime((T0 + 300) * 1000);
    await h.useApp.getState().sync().catch(() => {});
    f = figure();
    expect(f.pct).toBeNull();
    expect(f.kind).not.toBe('measured');
    expect(h.useApp.getState().liveSoc!.count!.gapUnverifiedFromS).toBe(T0 - 2 * H);
  });

  test('a drive in the gap and a sync that lands it: the count is dropped, still no measured figure', async () => {
    const vid = await setUpRecent();
    jest.setSystemTime(T0 * 1000);
    await connect(vid, recentLog(true));
    await h.useApp.getState().sync().catch(() => {});
    expect(h.useApp.getState().liveSoc!.count!.anchored).toBe(false);
    expect(figure().pct).toBeNull();
  });

  test('control: a clean sync with no drive in the gap clears the mark and the count is shown', async () => {
    const vid = await setUpRecent();
    jest.setSystemTime(T0 * 1000);
    await connect(vid, recentLog(false));
    expect(figure().pct).toBeNull();
    await h.useApp.getState().sync().catch(() => {});
    const c = h.useApp.getState().liveSoc!.count!;
    expect(c.anchored).toBe(true);
    expect(c.gapUnverifiedFromS ?? null).toBeNull();
    const f = figure();
    expect(f.kind).toBe('measured');
    expect(f.source).toBe('phone');
    expect(f.pct).not.toBeNull();
  });
});

describe('frames the count did not see', () => {
  async function connected(): Promise<FakeTransport> {
    const vid = await setUp();
    jest.setSystemTime(T0 * 1000);
    const fake = await connect(vid, gapLog(false));
    await h.useApp.getState().sync().catch(() => {});
    h.useApp.setState({ syncIfNeeded: jest.fn(async () => {}) } as never);
    return fake;
  }
  const frame = (fake: FakeTransport, t: number, over: Record<string, unknown> = {}) => {
    jest.setSystemTime(t * 1000);
    fake.emitTelemetry({ receivedAt: t * 1000, volts: 12.6, amps: -0.05, tempC: 21.5, flags: 0, ...over });
  };

  test('a frame gap over 60 s restarts the quiet clock and is carried as unobserved time', async () => {
    const fake = await connected();
    frame(fake, T0 + 10);
    frame(fake, T0 + 40);
    const before = h.useApp.getState().liveSoc!.count!;
    expect(before.quietS).toBeGreaterThan(0);
    frame(fake, T0 + 40 + 600);                    // 10 minutes with no frame
    const after = h.useApp.getState().liveSoc!.count!;
    expect(after.anchored).toBe(true);
    expect(after.gapS - before.gapS).toBeCloseTo(540, 0);   // the excess over the 60 s step
    expect(after.quietS).toBeLessThanOrEqual(60);            // restarted, then the one 60 s step
  });

  test('a skipped frame (no current) is unobserved too', async () => {
    const fake = await connected();
    frame(fake, T0 + 10);
    frame(fake, T0 + 40);
    const before = h.useApp.getState().liveSoc!.count!;
    frame(fake, T0 + 70, { amps: null });
    frame(fake, T0 + 100);
    const after = h.useApp.getState().liveSoc!.count!;
    expect(after.gapS - before.gapS).toBeCloseTo(30, 0);
    expect(after.quietS).toBeLessThanOrEqual(30);
  });

  test('a frame whose fleet lookup fails keeps the anchored count (the battery as last looked up)', async () => {
    const fake = await connected();
    frame(fake, T0 + 10);
    expect(h.useApp.getState().liveSoc!.count!.anchored).toBe(true);
    h.useApp.setState({ fleet: [] } as never);
    frame(fake, T0 + 40);
    expect(h.useApp.getState().liveSoc!.count!.anchored).toBe(true);
  });
});

describe('the fleet summary carries chargeFigure\'s other inputs (B3.2 review: the app passed no stopS and no board)', () => {
  test('stop from the synced log, the calibration from the Config snapshot, and stopForReading hands the stop to the card', async () => {
    const vid = await setUp();
    jest.setSystemTime(T0 * 1000);
    await connect(vid, gapLog(true));
    await h.useApp.getState().sync().catch(() => {});
    await h.useApp.getState().refreshFleet();
    const s = h.useApp.getState().fleet.find((f) => f.vehicle.id === vid)!;
    const ci = s.chargeInputs!;
    // The drive's last 13.6 V row: T0 - 5 h + 1 + 14 x 120 s.
    expect(ci.stop.stopS).toBe(T0 - 5 * H + 1 + 14 * 120);
    expect(ci.stop.asOfS).toBe(s.lastSample!.epoch_s);
    expect(ci.cal).toEqual(expect.objectContaining({ deviceId: FAKE_DEVICE_ID, zeroed: false }));
    // A 0.25.0 board reports no anchor byte: no board tier.
    expect(ci.board).toBeNull();
    const sc = require('../src/domain/socCharge') as typeof import('../src/domain/socCharge');
    expect(sc.stopForReading(ci.stop, s.lastSample!.epoch_s)).toBe(ci.stop.stopS);
  });
});

test('a 0.34.0 board\'s RawState reaches the summary as the board count (anchor byte, capacity, the count read with it)', async () => {
  const vid = await setUp();
  jest.setSystemTime(T0 * 1000);
  const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1', samples: gapLog(false) as never, info: { firmware: '0.34.0' } }));
  const { fakeRawState } = require('../test-utils/fakeTransport') as typeof import('../test-utils/fakeTransport');
  const { RawFlag } = require('../src/device/contract') as typeof import('../src/device/contract');
  fake.on('readRawState', fakeRawState({
    reboots: 3, flags: RawFlag.ESTIMATORS_RAN, estimatorsRan: true, anchored: true, anchorByte: 0x0f, anchorKind: 'rested12h', anchorAgeMaxS: 3 * H,
    capacityAh: 50, lastOcvVolts: 12.6, lastOcvTempC: 21.5, lastOcvEpoch: T0 - 3 * H, lastOcvRestedS: 12 * H,
  } as never));
  await h.useApp.getState().connectTo(BLE, vid);
  await h.useApp.getState().sync().catch(() => {});
  await h.useApp.getState().refreshFleet();
  const s = h.useApp.getState().fleet.find((f) => f.vehicle.id === vid)!;
  const b = s.chargeInputs!.board!;
  expect(b).toMatchObject({ firmware: '0.34.0', anchored: true, anchorKind: 'rested12h', anchorAgeMaxS: 3 * H, capacityAh: 50, soc: 0.9 });
  expect(Math.abs((b.socAtS as number) - b.atS)).toBeLessThanOrEqual(300);
  expect(b.window!.toS).toBe(b.atS);
  expect(b.window!.fromS).toBe(b.atS - 3 * H);
});

describe('a save cut off between the anchor columns and the count\'s integers (review round 2)', () => {
  test('the reload refuses a count whose integers belong to another anchor; control: an intact save reloads', async () => {
    await setUp();
    const persist = require('../src/state/socPersist') as typeof import('../src/state/socPersist');
    const intact = await persist.loadPersistedSocState(FAKE_DEVICE_ID);
    expect(intact.state!.count!.anchored).toBe(true);
    const a = intact.state!.count!;
    // The crash: a new anchor's columns are written, the integers (and their anchor mark) are not.
    await h.DB.saveSocAnchor(FAKE_DEVICE_ID, {
      kind: 'rested12h', epochS: (a.anchorEpochS as number) + 6 * H, parkedS: 12 * H, tempC: 5, tempValid: true, voltsCalibrated: false,
    });
    const torn = await persist.loadPersistedSocState(FAKE_DEVICE_ID);
    expect(torn.state!.count!.anchored).toBe(false);
  });
});

/* ------------------------------------------------------------------ *
 * Review round 3: the count's own seed is judged again, whatever the legacy pick was
 * ------------------------------------------------------------------ */

describe('a count seeded from the board\'s 12-hour reading is judged on the synced log even when the legacy pick is the persisted state (review round 3)', () => {
  const TN = 1_792_330_000;
  /**
   * Park overnight, connect in the morning (tempUnavailable.test.ts's B1.6 fixture, synthetic rows): a 13 h
   * rest at one logged value, 18.00 °C, when `frozen`; one LSB every 10 minutes otherwise. The night arrives
   * ONLY through this sync's getSamples.
   */
  function night(frozen: boolean): { samples: Sample[]; readingS: number } {
    const readingS = TN - 600;
    const restS = readingS - 13 * H;
    const samples: Sample[] = [];
    for (let t = restS - 1800; t < restS; t += 10) samples.push({ epochS: t, volts: 14.1, amps: 12, tempC: 30 + ((t / 10) % 5) * 0.0625, soc: null as never, flags: 0 });
    for (let t = restS; t <= readingS + 60; t += 60) {
      const i = (t - restS) / 60;
      samples.push({ epochS: t, volts: 12.55, amps: -0.03, tempC: frozen ? 18 : 18 + (Math.floor(i / 10) % 2) * 0.0625, soc: null as never, flags: 0 });
    }
    return { samples, readingS };
  }
  const { fakeRawState } = require('../test-utils/fakeTransport') as typeof import('../test-utils/fakeTransport');
  const nightRaw = (readingS: number) => fakeRawState({ lastOcvEpoch: readingS, lastOcvVolts: 12.55, lastOcvTempC: 18, lastOcvRestedS: 43200, reboots: 3 });

  /** A store whose persisted legacy state is FRESHER than the seed by pickSocSeed's rule (300 s connected), with no count. */
  async function setUpLegacy(): Promise<string> {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    jest.setSystemTime(TN * 1000);
    h = loadStore();
    const vid = await h.DB.createVehicle({ name: 'Car' });
    await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_ah: 50, rated_cca: 640 });
    await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1' });
    await h.DB.saveSocState(FAKE_DEVICE_ID, { soc: 0.8, confidence: 0.95, restedSeconds: 0, secondsSinceAnchor: 300, driftAh: 0, anchored: true } as never);
    return vid;
  }
  async function connectNight(vid: string, samples: Sample[], raw: ReturnType<typeof fakeRawState> | null, opts: { failSync?: boolean } = {}): Promise<FakeTransport> {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1', samples: samples as never }));
    fake.rawState = raw;
    if (opts.failSync) fake.on('getSamples', new Error('link lost'));
    await h.useApp.getState().connectTo(BLE, vid);
    return fake;
  }
  /** Sync on the real event loop with the clock held at `nowS` (DB.latestSample bounds rows at now). */
  async function syncAt(nowS: number) {
    jest.useRealTimers();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(nowS * 1000);
    try { await h.useApp.getState().sync().catch(() => {}); } finally { clock.mockRestore(); }
  }
  const figureAt = (nowS: number) => {
    const est = require('../src/domain/estimation') as typeof import('../src/domain/estimation');
    return est.chargeFigure({
      socState: h.useApp.getState().liveSoc, reading: null, lastRest: null, chemistry: Chemistry.Flooded,
      nowS, battery: { rated_ah: 50, rated_cca: 640 }, cal: { deviceId: FAKE_DEVICE_ID },
    });
  };

  test('the reviewer\'s case: the legacy pick is the persisted state, the count comes from the live seed, the night arrives frozen - the count is revoked, saved so, and never shown as measured', async () => {
    const vid = await setUpLegacy();
    const { samples, readingS } = night(true);
    await connectNight(vid, samples, nightRaw(readingS));
    const at = h.useApp.getState().liveSoc!;
    // The precondition the defect needed: the legacy fields kept the persisted state, the count is the seed's.
    expect(at.secondsSinceAnchor).toBeLessThan(600);
    expect(at.count!).toMatchObject({ anchored: true, anchorKind: 'seed12h', anchorEpochS: readingS, anchorTempC: 18 });
    await syncAt(TN + 30);
    const { tempValidAt } = require('../src/lib/tempHealth');
    expect(await tempValidAt(FAKE_DEVICE_ID, readingS, 18)).toEqual({ valid: false, reason: 'frozen-parked' });
    expect(h.useApp.getState().liveSoc!.count!.anchored).toBe(false);
    const f = figureAt(TN + 30);
    expect(f.kind).not.toBe('measured');
    expect(f.pct).toBeNull();
    // Saved so: the home card reads the persisted count.
    const persist = require('../src/state/socPersist') as typeof import('../src/state/socPersist');
    expect((await persist.loadPersistedSocState(FAKE_DEVICE_ID)).state?.count?.anchored ?? false).toBe(false);
  });

  test('control: the same connect with a working sensor keeps the count and shows it as measured from the phone', async () => {
    const vid = await setUpLegacy();
    const { samples, readingS } = night(false);
    await connectNight(vid, samples, nightRaw(readingS));
    await syncAt(TN + 30);
    const c = h.useApp.getState().liveSoc!.count!;
    expect(c).toMatchObject({ anchored: true, anchorKind: 'seed12h', anchorEpochS: readingS });
    expect(c.gapUnverifiedFromS ?? null).toBeNull();
    const f = figureAt(TN + 30);
    expect(f.kind).toBe('measured');
    expect(f.source).toBe('phone');
  });

  test('a seed count saved by a connect that dropped before its first sync is judged on the next connect, even with no live frame', async () => {
    const vid = await setUpLegacy();
    const { samples, readingS } = night(true);
    await connectNight(vid, samples, nightRaw(readingS), { failSync: true });
    await syncAt(TN + 20);
    expect(h.useApp.getState().liveSoc!.count!.anchored).toBe(true);
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    jest.setSystemTime((TN + 40) * 1000);
    await h.useApp.getState().disconnect();
    const persist = require('../src/state/socPersist') as typeof import('../src/state/socPersist');
    const saved = await persist.loadPersistedSocState(FAKE_DEVICE_ID);
    expect(saved.state!.count!).toMatchObject({ anchored: true, anchorKind: 'seed12h', anchorEpochS: readingS });
    expect(saved.unverifiedFromS).toBe(readingS);
    // Connect #2: the board's live frame is unreadable, so only the persisted count carries the reading.
    jest.setSystemTime((TN + 60) * 1000);
    await connectNight(vid, samples, null);
    expect(h.useApp.getState().liveSoc!.count!.anchorEpochS).toBe(readingS);
    await syncAt(TN + 90);
    expect(h.useApp.getState().liveSoc!.count!.anchored).toBe(false);
    expect(figureAt(TN + 90).kind).not.toBe('measured');
  });

  test('control: the same dropped connect over a working sensor keeps the count on the next connect', async () => {
    const vid = await setUpLegacy();
    const { samples, readingS } = night(false);
    await connectNight(vid, samples, nightRaw(readingS), { failSync: true });
    await syncAt(TN + 20);
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    jest.setSystemTime((TN + 40) * 1000);
    await h.useApp.getState().disconnect();
    jest.setSystemTime((TN + 60) * 1000);
    await connectNight(vid, samples, null);
    await syncAt(TN + 90);
    expect(h.useApp.getState().liveSoc!.count!).toMatchObject({ anchored: true, anchorKind: 'seed12h', anchorEpochS: readingS });
    expect(figureAt(TN + 90).kind).toBe('measured');
  });
  /**
   * Review round 4 (home card): a persisted seed12h count whose synced gap is quiet, read by refreshFleet
   * BEFORE recheckCountSeed has run - and with no "unchecked since" mark, as when writing it failed. The
   * night is in the log (inserted directly, as a sync's insertSamples leaves it); nothing else judges it.
   */
  async function persistedSeedOnly(frozen: boolean): Promise<{ vid: string; readingS: number; legacySoc: number }> {
    const vid = await setUpLegacy();
    const { samples, readingS } = night(frozen);
    await h.DB.insertSamples(FAKE_DEVICE_ID, samples as never);
    const est = require('../src/domain/estimation') as typeof import('../src/domain/estimation');
    const persist = require('../src/state/socPersist') as typeof import('../src/state/socPersist');
    const seeded = est.seedSocFromOcv({ epoch_s: readingS, volts: 12.55, temp_c: 18, rested_s: 43200 }, Chemistry.Flooded, readingS + 60)!;
    expect(seeded.count!).toMatchObject({ anchored: true, anchorKind: 'seed12h', anchorEpochS: readingS });
    await persist.persistSocState(FAKE_DEVICE_ID, seeded, readingS + 60);
    const saved = await persist.loadPersistedSocState(FAKE_DEVICE_ID);
    expect(saved.state!.count!.anchored).toBe(true);
    expect(saved.unverifiedFromS).toBeNull();
    return { vid, readingS, legacySoc: saved.state!.soc };
  }
  async function homeCardCount(vid: string, nowS: number) {
    jest.useRealTimers();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(nowS * 1000);
    try { await h.useApp.getState().refreshFleet(); } finally { clock.mockRestore(); }
    return h.useApp.getState().fleet.find((f) => f.vehicle.id === vid)!.socState?.count ?? null;
  }

  test('the home card judges a persisted seed count\'s temperature itself: a frozen night drops the count (not the legacy fields)', async () => {
    const { vid, readingS, legacySoc } = await persistedSeedOnly(true);
    const { tempValidAt } = require('../src/lib/tempHealth');
    expect(await tempValidAt(FAKE_DEVICE_ID, readingS, 18)).toEqual({ valid: false, reason: 'frozen-parked' });
    const c = await homeCardCount(vid, readingS + 120);
    expect(c?.anchored ?? false).toBe(false);
    const s = h.useApp.getState().fleet.find((f) => f.vehicle.id === vid)!.socState!;
    // The legacy fields stay as loaded (D51): only the count is dropped.
    expect(s.soc).toBeCloseTo(legacySoc, 9);
  });

  test('control: the same persisted seed count over a working sensor is kept on the home card', async () => {
    const { vid, readingS } = await persistedSeedOnly(false);
    const c = await homeCardCount(vid, readingS + 120);
    expect(c).toMatchObject({ anchored: true, anchorKind: 'seed12h', anchorEpochS: readingS });
  });

  /*
   * B5.5 (review round 6): a count seeded from a rest a data-quality window excludes is a number from that rest.
   * The same working-sensor night as the controls above (which keep the count), with one MULTISTREAM_WINDOW
   * (purposes 'ocv' and 'charge', not temperature or current) inside the 13 h rest behind the reading, so only
   * countSeedExclusion can refuse it. Synthetic rows; no real-data pin.
   */
  const multistream = (readingS: number) => ({
    id: `${FAKE_DEVICE_ID}:MULTISTREAM_WINDOW:${readingS - 10 * H}`, device_id: FAKE_DEVICE_ID, kind: 'MULTISTREAM_WINDOW' as const,
    from_s: readingS - 10 * H, to_s: readingS - 9 * H, source: 'owner' as const, detector: null, detector_version: null,
    params: null, note: 'B5.5 test', retracted_at: null, created_at: readingS, updated_at: readingS,
  });

  test('B5.5: the home card refuses a persisted seed count whose rest an ocv/charge window excludes (not the legacy fields)', async () => {
    const { vid, readingS, legacySoc } = await persistedSeedOnly(false);
    await h.DB.upsertAnnotation(multistream(readingS));
    const c = await homeCardCount(vid, readingS + 120);
    expect(c?.anchored ?? false).toBe(false);
    const s = h.useApp.getState().fleet.find((f) => f.vehicle.id === vid)!.socState!;
    expect(s.soc).toBeCloseTo(legacySoc, 9);
  });

  test('B5.5: the connect path anchors no count on a seed whose rest an ocv/charge window excludes; never shown as measured', async () => {
    const vid = await setUpLegacy();
    const { samples, readingS } = night(false);
    await h.DB.upsertAnnotation(multistream(readingS));
    await connectNight(vid, samples, nightRaw(readingS));
    expect(h.useApp.getState().liveSoc!.count?.anchored ?? false).toBe(false);
    await syncAt(TN + 30);
    expect(h.useApp.getState().liveSoc!.count?.anchored ?? false).toBe(false);
    expect(figureAt(TN + 30).kind).not.toBe('measured');
  });

  test('B5.5: a window recorded after the connect (before its first sync) revokes the seed count at the recheck', async () => {
    const vid = await setUpLegacy();
    const { samples, readingS } = night(false);
    await connectNight(vid, samples, nightRaw(readingS));
    expect(h.useApp.getState().liveSoc!.count!).toMatchObject({ anchored: true, anchorKind: 'seed12h', anchorEpochS: readingS });
    await h.DB.upsertAnnotation(multistream(readingS));
    await syncAt(TN + 30);
    expect(h.useApp.getState().liveSoc!.count!.anchored).toBe(false);
    expect(figureAt(TN + 30).kind).not.toBe('measured');
    const persist = require('../src/state/socPersist') as typeof import('../src/state/socPersist');
    expect((await persist.loadPersistedSocState(FAKE_DEVICE_ID)).state?.count?.anchored ?? false).toBe(false);
  });
});
