/**
 * The charge percentage must survive a phone that has never connected.
 *
 * ⚠️ HEALTH SURVIVED AND CHARGE DID NOT, AND THE ASYMMETRY WAS INVISIBLE.
 * Cranks sync, so state of health appears on any phone signed into the account.
 * soc_state does NOT sync - deliberately, because it is the live integrator and
 * sharing it would let whichever phone synced last overwrite the other's
 * estimate mid-drive. So the fleet card read the one thing that never arrives,
 * and showed "not measured" for ever on a second phone, after a reinstall, or
 * simply on a board this handset had never connected to - while a real,
 * device-measured OCV sat in ocv_readings, synced, unread.
 *
 * Chris, 2026-09-29: "why am I not seeing state of charge and the charge
 * percentage and the health percentage in the mobile app?"
 */
import {
  MAX_OCV_SEED_AGE_S,
  socStateFromOcv,
  socQuality,
  seedSocFromLiveEstimator,
  pickSocSeed,
  initialSocState,
} from '../src/domain/estimation';

const FLOODED = 0;

describe('a synced OCV is enough to show a charge percentage', () => {
  test('a rested OCV seeds an anchored state', () => {
    const s = socStateFromOcv(12.63, FLOODED, 32.6, 3900);
    expect(s.anchored).toBe(true);
    expect(s.soc).toBeGreaterThan(0.8);
    expect(socQuality(s).label).not.toBe('not measured');
  });

  test("Luke's actual reading renders a percentage, not a dash", () => {
    // ocv_readings, device 441d644f733a, 2026-09-29 06:33 CT: 12.6295 V,
    // 32.6 C, rested 3900 s. This row has existed the whole time.
    const s = socStateFromOcv(12.6295, FLOODED, 32.6, 3900);
    expect(Math.round(s.soc * 100)).toBeGreaterThanOrEqual(90);
    expect(s.anchored).toBe(true);
  });
});

describe('but a stale anchor is refused rather than aged into a guess', () => {
  test('the bound mirrors the firmware', () => {
    // Firmware repo src/SocStore.h: `constexpr int32_t kMaxRestoreAgeS =
    // 12 * 3600;`. The two must not drift: the board refusing to restore a
    // state the app is happily displaying is the kind of disagreement nobody
    // notices until the numbers differ. The boundary behaviour is pinned in
    // oneConstantPerQuantity.test.ts.
    expect(MAX_OCV_SEED_AGE_S).toBe(12 * 3600);
  });

  test('an unanchored state reads as "not measured", never as a number', () => {
    const s = { soc: 0.5, confidence: 0.2, restedSeconds: 0,
                secondsSinceAnchor: 0, driftAh: 0, anchored: false };
    expect(socQuality(s).label).toBe('not measured');
  });
});

describe('the anchored bit is persisted, not inferred from confidence', () => {
  test('[source-text] the column exists in the migrations', () => {
    // ⚠️ loadSocState HAS ALWAYS READ THIS COLUMN AND IT NEVER EXISTED, so it
    // fell back to `confidence > 0.25`. stepSoc decays confidence toward 0.1 as
    // a car sits, so a genuinely anchored estimate came back unanchored after a
    // day - and the percentage vanished on app restart.
    const { MIGRATIONS } = require('../src/db/schema');
    const sql = MIGRATIONS.join('\n');
    expect(sql).toMatch(/ALTER TABLE soc_state ADD COLUMN anchored/i);
  });

  test('[source-text] saveSocState writes it', () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '..', 'src/db/index.ts'), 'utf8');
    const fn = src.slice(src.indexOf('export async function saveSocState'));
    const body = fn.slice(0, fn.indexOf('\n}'));
    expect(body).toMatch(/anchored/);
    expect(body).toMatch(/s\.anchored \? 1 : 0/);
  });

  test('[source-text] the decayed-confidence fallback is kept for rows that predate it', () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '..', 'src/db/index.ts'), 'utf8');
    // An existing row cannot be known either way, so it still infers - and only
    // it does. Defaulting those to 0 would erase a real anchor; to 1 would
    // restore the old hardcoded 0.5/0.2 seed as though it had been measured.
    expect(src).toMatch(/r\.anchored != null/);
  });
});

describe('the fleet list is the surface that was missing this', () => {
  const fs = require('fs');
  const path = require('path');
  // B0.2 SEAMS moved refreshFleet's health and charge blocks verbatim into
  // fleetHealth.ts and fleetCharge.ts; read them after the store, in the
  // order refreshFleet runs them, so these pins still see the same code.
  const src: string = ['src/state/store.ts', 'src/state/fleetHealth.ts', 'src/state/fleetCharge.ts']
    .map((f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')).join('\n');

  test('[source-text] it seeds from ocv_readings when it holds no local state', () => {
    // ⚠️ RE-ANCHORED (R2/R3, 2026-10-06): DB.listOcv moved earlier - it now
    // also feeds the SOC gate's rested-anchor list (R3) and the
    // buildRests/latestBest pick (R2) that gates the seed - so `socState =
    // await DB.loadSocState` no longer precedes it. This anchor still
    // precedes everything the test checks. The three things it actually
    // cares about (the guard, the stored-row read, the shared seed helper)
    // are unchanged.
    // 6000, not 4000: R3's log half (preCrankLogAnchors, build 48) added the
    // crank-anchor read between the anchor and the guard.
    // RE-ANCHORED (data review 2026-10-20): the headline's crank read is now
    // wrapped in markFrozenTemps, so the anchor is the listCranks call inside it.
    // RE-ANCHORED (B3.3): fleetHealth no longer reads the newest 30 cranks
    // (the headline is the battery's cranks of the last 45 days), so the
    // anchor is the stored-row read it has always made, and the window grew
    // with the crank marking B3.3 added between it and the seed (8000).
    // MERGED (B3.2 onto B3.3): the guard itself is no longer within 8000 of
    // this read, because B3.2's charge block (persisted SOC-7 count and its
    // gap re-check) sits between them; it is pinned below inside that block,
    // within 6000 of the block's own first read, which is tighter.
    const fleet = src.slice(src.indexOf('const ocv = await DB.listOcv(device.device_id, 0, 50);'));
    expect(fleet.length).toBeGreaterThan(0);
    expect(src.indexOf('const ocv = await DB.listOcv(device.device_id, 0, 50);')).toBeGreaterThanOrEqual(0);
    const block = fleet.slice(0, 8000);
    expect(block).toMatch(/DB\.listOcv/);
    // RE-ANCHORED (B3.2): the charge block now reads the persisted state with
    // its SOC-7 count and re-judges it on the gap's log before the seed
    // (fleetCharge.ts). The guard and the shared seed helper are checked
    // within the same 6000 characters of that read, which starts the block.
    const charge = src.slice(src.indexOf('const persisted = await loadPersistedSocState(device.device_id)'));
    expect(src.indexOf('const persisted = await loadPersistedSocState(device.device_id)')).toBeGreaterThanOrEqual(0);
    const chargeBlock = charge.slice(0, 6000);
    expect(chargeBlock).toMatch(/if \(!socState\)/);
    // ⚠️ RE-PINNED (lead amendment B15): the inline MAX_OCV_SEED_AGE_S guard
    // and socStateFromOcv call moved into seedSocFromOcv, the ONE guarded seed
    // both call sites share (appB:APP-SOC, W1-071). The guard did not weaken;
    // it is now where connectTo cannot miss it.
    expect(chargeBlock).toMatch(/seedSocFromOcv/);
  });

  test('[source-text] and connectTo seeds through the same guard, not an unbounded one', () => {
    // Two call sites in the store itself, one shared helper; no raw
    // socStateFromOcv left in the store, because that is the call that took
    // a row of any age. seedSocFromLiveEstimator (2026-10-07) calls
    // seedSocFromOcv too, but from estimation.ts, not from here - this count
    // is deliberately store.ts's own direct calls only.
    const calls = src.match(/seedSocFromOcv\(/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(src).not.toMatch(/socStateFromOcv\(/);
    // ⚠️ RE-ANCHORED (live-seed wiring, 2026-10-07): `let seeded = persisted`
    // became `const seeded = pickSocSeed(...)`, downstream of a new live-BLE
    // seed attempt. `const persisted = await DB.loadSocState` still precedes
    // everything this test cares about and is unique in the file.
    // RE-ANCHORED (B3.2): the persisted state is now read with its SOC-7 count
    // (socPersist.loadPersistedSocState) and freshened (C5) before the seed
    // attempts; `const persisted = freshenLoadedSocState(` is the new unique
    // anchor, and it still precedes everything this test cares about.
    const at = src.indexOf('const persisted = freshenLoadedSocState(');
    expect(at).toBeGreaterThan(0);
    const connect = src.slice(at);
    expect(connect.slice(0, 4000)).toMatch(/seedSocFromOcv/);
  });
});

describe('connecting on a fresh phone seeds through the same guard as the fleet list', () => {
  // The real store with a scripted radio. loadStore() resets the module
  // registry, so nothing from src/state or src/db is imported at the top of
  // this file; the harness returns the copies that share one database.
  const { loadStore } = require('../test-utils/storeHarness');
  const { FakeTransport, FAKE_DEVICE_ID } = require('../test-utils/fakeTransport');
  const BLE = { id: 'p1', deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' };
  const tick = () => new Promise<void>((r) => setImmediate(r));
  const settle = async (n = 20) => { for (let i = 0; i < n; i++) await tick(); };
  let h: any;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    FakeTransport.reset();
    h = loadStore();
  });
  afterEach(async () => { await h.dispose(); jest.useRealTimers(); });

  test('a 13-hour-old synced OCV does NOT come up as a Confirmed, freshly anchored charge', async () => {
    // ⚠️ THIS SITE SEEDED FROM A ROW OF ANY AGE WITH THE DECAY CLOCK RESET
    // (W1-071). refreshFleet refused the same row. Both now share
    // seedSocFromOcv: past MAX_OCV_SEED_AGE_S the gauge stays honest at '—'.
    const now = Math.floor(Date.now() / 1000);
    await h.DB.recordOcv(FAKE_DEVICE_ID, {
      epochS: now - 13 * 3600, volts: 12.63, tempC: 25, soc: 0.95, restedS: 43200,
    });
    h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(BLE, null);
    await settle();
    expect(h.useApp.getState().liveSoc?.anchored).toBe(false);
  });

  test('a two-hour-old one does, carrying its real age', async () => {
    const now = Math.floor(Date.now() / 1000);
    await h.DB.recordOcv(FAKE_DEVICE_ID, {
      epochS: now - 7200, volts: 12.63, tempC: 25, soc: 0.95, restedS: 43200,
    });
    h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(BLE, null);
    await settle();
    const s = h.useApp.getState().liveSoc;
    expect(s.anchored).toBe(true);
    expect(s.secondsSinceAnchor).toBeGreaterThanOrEqual(7200);
    expect(s.secondsSinceAnchor).toBeLessThan(7200 + 60);
  });

  test.each([false, true])('R2 connect ignores a recent 65-minute row; direct anchor available: %s', async (withDirect) => {
    const now = Math.floor(Date.now() / 1000);
    if (withDirect) await h.DB.recordOcv(FAKE_DEVICE_ID, {
      epochS: now - 7200, volts: 12.55, tempC: 25, soc: null, restedS: 14400,
    });
    await h.DB.recordOcv(FAKE_DEVICE_ID, {
      epochS: now - 600, volts: 12.75, tempC: 25, soc: null, restedS: 3900,
    });
    h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(BLE, null);
    await settle();
    const state = h.useApp.getState().liveSoc;
    expect(state.anchored).toBe(withDirect);
    if (withDirect) {
      const { socFromOcv } = require('../src/domain/chemistry');
      expect(state.soc).toBeCloseTo(socFromOcv(12.55, 0, 25), 5);
      expect(state.secondsSinceAnchor).toBeGreaterThanOrEqual(7200);
    }
  });

  test("the board's own anchor is stored with the curve that produced its soc", async () => {
    // cross:X-01: a stored soc is never recomputed, so the row says how it
    // was made. NULL would mean "the superseded line".
    const { fakeRawState } = require('../test-utils/fakeTransport');
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    fake.rawState = fakeRawState({
      reboots: 20, tripChgAs: 5, lastOcvEpoch: 1_790_000_000, lastOcvVolts: 12.55,
      lastOcvTempC: 20, lastOcvRestedS: 3900,
    });
    await h.useApp.getState().connectTo(BLE, null);
    await settle();
    await h.useApp.getState().sync();
    const rows = await h.DB.listOcv(FAKE_DEVICE_ID, 0, 5);
    const anchor = rows.find((r: any) => r.epoch_s === 1_790_000_000);
    expect(anchor).toBeDefined();
    expect(anchor.soc_method).toBe('bci-v1');
    expect(anchor.soc).toBeGreaterThan(0.5);
  });
});

describe('secondsSinceAnchor is a wall-clock age, not a frozen runtime counter', () => {
  // ⚠️ THE 2026-10-07 CROSS-PHONE FIX DEPENDS ON THIS. chargeFigure now defers
  // to a newer synced rest when `lastRest.ageS < socState.secondsSinceAnchor`
  // (estimation.ts). secondsSinceAnchor is only ever advanced inside stepSoc,
  // which only runs on live BLE telemetry - so without this fix, a phone that
  // disconnected right after anchoring and was not reopened for days would
  // reload that anchor still reading ~0 s old, never defer, and keep showing
  // its stale percentage as "measured" forever - precisely the bug the
  // comparison exists to catch, reintroduced through the back door of a
  // counter that stops advancing the moment nobody is listening.
  const { loadStore } = require('../test-utils/storeHarness');
  const { FakeTransport, FAKE_DEVICE_ID } = require('../test-utils/fakeTransport');
  const BLE = { id: 'p1', deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' };
  const tick = () => new Promise<void>((r) => setImmediate(r));
  const settle = async (n = 20) => { for (let i = 0; i < n; i++) await tick(); };
  let h: any;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    FakeTransport.reset();
    h = loadStore();
  });
  afterEach(async () => { await h.dispose(); jest.useRealTimers(); });

  test('a phone unopened for 20 hours after anchoring reloads a 20-hour-old anchor, not a few-seconds-old one', async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(BLE, null);
    await settle();

    const base = Date.now();
    const spy = jest.spyOn(Date, 'now');
    // 241 quiet minutes crosses REST.goodSeconds (SETTLED_REST_S = 4 h): the
    // last frame fully settles and hard re-anchors, resetting
    // secondsSinceAnchor to 0.
    for (let i = 1; i <= 241; i++) {
      spy.mockReturnValue(base + i * 60_000);
      fake.emitTelemetry({ amps: -0.05, volts: 12.6, flags: 0 });
    }
    await settle();
    const anchored = h.useApp.getState().liveSoc;
    expect(anchored.anchored).toBe(true);
    expect(anchored.secondsSinceAnchor).toBe(0);

    // Disconnect right here - saveSocState persists secondsSinceAnchor=0 with
    // updated_at stamped at this instant - then the phone is not reopened for
    // 20 hours. Nothing advances secondsSinceAnchor in that gap; stepSoc never
    // runs without live telemetry.
    await h.useApp.getState().disconnect();
    spy.mockReturnValue(base + 241 * 60_000 + 20 * 3600 * 1000);

    const persisted = await h.DB.loadSocState(FAKE_DEVICE_ID);
    spy.mockRestore();
    expect(persisted).not.toBeNull();
    expect(persisted!.secondsSinceAnchor).toBeGreaterThanOrEqual(20 * 3600);
    expect(persisted!.secondsSinceAnchor).toBeLessThan(20 * 3600 + 60);
  });

  test('a phone reloaded moments after disconnecting still reads its anchor as fresh', async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(BLE, null);
    await settle();
    const base = Date.now();
    const spy = jest.spyOn(Date, 'now');
    for (let i = 1; i <= 241; i++) {
      spy.mockReturnValue(base + i * 60_000);
      fake.emitTelemetry({ amps: -0.05, volts: 12.6, flags: 0 });
    }
    await settle();
    await h.useApp.getState().disconnect();
    spy.mockReturnValue(base + 241 * 60_000 + 5_000); // five seconds later

    const persisted = await h.DB.loadSocState(FAKE_DEVICE_ID);
    spy.mockRestore();
    expect(persisted!.secondsSinceAnchor).toBeLessThanOrEqual(5);
  });
});

describe('a battery row whose chemistry the app has no curve for', () => {
  // ⚠️ THE TELEMETRY HANDLER WAS THE ONE CHEMISTRY CAST LEFT UNGUARDED. The
  // live-OCV row and the sync anchor refused a chemistry outside 0-3; stepSoc
  // did not, and chargeAcceptance()/socFromOcv() throw RangeError for one. A
  // battery row carrying an unknown chemistry (a future catalog or cloud pull;
  // batteries.chemistry has no CHECK locally) therefore threw out of the
  // handler on every charging frame and on every quiet frame once 30 min of
  // rest accrued - an uncaught exception inside the BLE monitor callback at
  // ~2 Hz, with `telemetry` never set and the crank-count sync trigger never
  // reached. The honest response is the same as at the other two sites:
  // refuse the step, keep the frame, never grade it on a Flooded curve nobody
  // chose (shared contract: 'never silently a Flooded number').
  const { loadStore } = require('../test-utils/storeHarness');
  const { FakeTransport, FAKE_DEVICE_ID } = require('../test-utils/fakeTransport');
  const { TFlag } = require('../src/device/contract');
  const BLE = { id: 'p1', deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' };
  const tick = () => new Promise<void>((r) => setImmediate(r));
  const settle = async (n = 20) => { for (let i = 0; i < n; i++) await tick(); };
  let h: any;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    FakeTransport.reset();
    h = loadStore();
  });
  afterEach(async () => { await h.dispose(); jest.useRealTimers(); });

  async function connectWithChemistry(chemistry: number) {
    const vid = await h.DB.createVehicle({ name: 'Car' });
    await h.DB.createBattery({
      vehicle_id: vid, chemistry, rated_cca: 600, installed_at: Math.floor(Date.now() / 1000),
    });
    await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1' });
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(BLE, vid);
    await settle();
    expect(h.useApp.getState().fleet[0]?.battery?.chemistry).toBe(chemistry);
    expect(fake.telemetrySubscribers).toBe(1);
    return fake;
  }

  test('a charging frame is kept and the step is refused, not thrown', async () => {
    const fake = await connectWithChemistry(5);
    const before = h.useApp.getState().liveSoc;
    expect(before.anchored).toBe(false);

    // engine running + charging, amps > 0: stepSoc -> chargeAcceptance(soc, 5)
    expect(() => fake.emitTelemetry({
      amps: 2.0, volts: 14.1, crankCount: 3, flags: TFlag.ENGINE_RUNNING | TFlag.CHARGING,
    })).not.toThrow();

    const st = h.useApp.getState();
    expect(st.telemetry).not.toBeNull();
    expect(st.telemetry.crankCount).toBe(3);
    // The gauge stays at the persisted value: no step, no anchor.
    expect(st.liveSoc).toBe(before);
  });

  test('thirty-one quiet minutes do not anchor it from a curve the app does not have', async () => {
    const fake = await connectWithChemistry(5);
    const before = h.useApp.getState().liveSoc;
    const base = Date.now();
    const spy = jest.spyOn(Date, 'now');
    try {
      // 31 frames a minute apart cross REST.minSeconds, where stepSoc's
      // correction calls socFromOcv(volts, 5, tempC).
      for (let i = 1; i <= 31; i++) {
        spy.mockReturnValue(base + i * 60_000);
        expect(() => fake.emitTelemetry({ amps: -0.05, volts: 12.6, flags: 0 })).not.toThrow();
      }
    } finally {
      spy.mockRestore();
    }
    const st = h.useApp.getState();
    expect(st.telemetry).not.toBeNull();
    expect(st.liveSoc).toBe(before);
    expect(st.liveSoc.anchored).toBe(false);
    // And nothing was written as a live OCV reading for a chemistry without a curve.
    expect(await h.DB.listOcv(FAKE_DEVICE_ID, 0, 5)).toHaveLength(0);
  });

  test('a known chemistry on the same path still steps (regression guard)', async () => {
    const fake = await connectWithChemistry(0);
    const before = h.useApp.getState().liveSoc;
    fake.emitTelemetry({ amps: 2.0, volts: 14.1, flags: TFlag.ENGINE_RUNNING | TFlag.CHARGING });
    expect(h.useApp.getState().liveSoc).not.toBe(before);
  });
});

describe('the log\'s soc field agrees with the firmware that now writes it', () => {
  // ⚠️ THE UNITS ARE THOUSANDTHS OF A FRACTION, NOT PERCENT. The app decodes
  // `soc / 1000` into a 0..1 fraction (codec.ts), and the firmware writes
  // `g_soc.soc() * 10` where soc() is a PERCENTAGE - so 100% travels as 1000
  // and arrives as 1.0. Store.cpp wrote 0xFFFF unconditionally until firmware
  // 0.25.0, so this pairing had never once been exercised on real data; a
  // factor-of-ten slip here would put a plausible, wrong charge on the screen,
  // which is the exact failure this project's honesty rule exists to prevent.
  const { decodeLogSamples, encodeLogSamples } = require('../src/device/codec');

  test('a full battery round-trips as 100%, not 0.1% or 1000%', () => {
    const [back] = decodeLogSamples(encodeLogSamples([
      { epochS: 1790000000, volts: 12.8, amps: 0, tempC: 25, soc: 1.0 },
    ]));
    expect(back.soc).toBeCloseTo(1.0, 3);
    expect(Math.round(back.soc * 100)).toBe(100);
  });

  test('the sentinel still means "not computed", never zero percent', () => {
    const [back] = decodeLogSamples(encodeLogSamples([
      { epochS: 1790000000, volts: 12.8, amps: 0, tempC: 25, soc: null },
    ]));
    expect(back.soc).toBeNull();
    expect(back.soc).not.toBe(0);
  });

  // ⚠️ REPLACED (W2-041 item 3): this asserted the codec against an in-test
  // `fw = (pct) => Math.round(...)` lambda - the test's own idea of the
  // firmware, so it could only fail if the test disagreed with itself. These
  // are rows built by the firmware's own code: the hex in
  // fixtures/firmware_vectors.json, which test/wire_vectors.cpp asserts from
  // LogSample rows whose soc field goes through logcodec::encodeSocPermille,
  // the conversion Store::buildRow calls (pinned there by a source check in
  // logcodec_vectors.cpp). They are decoded here against the percentages the
  // firmware was given (`fields.socPct`). Before firmware 217ff07 those rows
  // were hand-written permille and the conversion ran in no test.
  test("the firmware's own packed rows land on the percentages it was given", () => {
    const FW = require('./fixtures/firmware_vectors.json');
    const v = FW.vectors.logSamplesSoc;
    const bytes = new Uint8Array((v.hex.match(/../g) ?? []).map((h: string) => parseInt(h, 16)));
    const rows = decodeLogSamples(bytes);
    expect(rows).toHaveLength(v.fields.socPct.length);
    rows.forEach((r: { soc: number | null }, i: number) => {
      expect(r.soc).not.toBeNull();
      expect(r.soc! * 100).toBeCloseTo(v.fields.socPct[i], 6);
    });
  });
});

/*
 * Live-seed wiring, 2026-10-07 (field-confirmed on Lukesmobile's own
 * Diagnostics screen: "App SoC" started a connection from a stale persisted
 * row and stayed wrong because the car had not rested long enough yet for
 * stepSoc's own correction to pull it back). The board has been counting
 * continuously the whole time regardless of who was connected, so its live
 * RawEstimatorState - already read every sync pass - is a seed candidate at
 * least as good as waiting on a local DB row, and often better. These pin
 * the two new pure functions that decide it: seedSocFromLiveEstimator (is
 * the live frame itself a real, plausible, usable anchor?) and pickSocSeed
 * (given persisted/live/fallback, which one actually wins?).
 */
describe("seedSocFromLiveEstimator: the board's own live read as a seed candidate", () => {
  const { fakeRawState } = require('../test-utils/fakeTransport');
  const NOW = 1_790_010_000;

  // reboots:20 and tripChgAs:5 defeat isUnpopulatedRawState's "every
  // accumulator is zero" check - a board that has actually measured
  // something, not the all-zero initialiser struct.
  const realAnchor = (over: Record<string, unknown> = {}) => fakeRawState({
    reboots: 20, tripChgAs: 5, lastOcvEpoch: NOW - 2 * 3600, lastOcvVolts: 12.63,
    lastOcvTempC: 20, lastOcvRestedS: 3900, ...over,
  });

  test('a real, fresh board anchor seeds an anchored state carrying its true age', () => {
    const s = seedSocFromLiveEstimator(realAnchor(), FLOODED, NOW);
    expect(s).not.toBeNull();
    expect(s!.anchored).toBe(true);
    expect(s!.secondsSinceAnchor).toBe(2 * 3600);
    expect(Math.round(s!.soc * 100)).toBeGreaterThanOrEqual(90);
  });

  test('null, or the all-zero virgin frame no override has touched, seeds nothing', () => {
    expect(seedSocFromLiveEstimator(null, FLOODED, NOW)).toBeNull();
    expect(seedSocFromLiveEstimator(fakeRawState(), FLOODED, NOW)).toBeNull();
  });

  test('an estimator explicitly flagged as not having run this boot seeds nothing', () => {
    expect(seedSocFromLiveEstimator(realAnchor({ estimatorsRan: false }), FLOODED, NOW)).toBeNull();
  });

  test('an anchor older than MAX_OCV_SEED_AGE_S is refused, the same guard as a stored OCV row', () => {
    const tooOld = realAnchor({ lastOcvEpoch: NOW - MAX_OCV_SEED_AGE_S - 1 });
    expect(seedSocFromLiveEstimator(tooOld, FLOODED, NOW)).toBeNull();
  });

  test('no real anchor ever recorded on the board (lastOcvEpoch 0) seeds nothing', () => {
    expect(seedSocFromLiveEstimator(realAnchor({ lastOcvEpoch: 0 }), FLOODED, NOW)).toBeNull();
  });

  test.each([
    ['too low to be a real rested terminal', 2.0],
    ['too high to be a rest rather than a charging rail', 14.5],
    ['non-finite', NaN],
  ])('an implausible voltage (%s) is refused, not clamped to a confident 0%% or 100%%', (_label, volts) => {
    expect(seedSocFromLiveEstimator(realAnchor({ lastOcvVolts: volts as number }), FLOODED, NOW)).toBeNull();
  });

  test('an unknown chemistry seeds nothing (delegated straight to seedSocFromOcv)', () => {
    expect(seedSocFromLiveEstimator(realAnchor(), 9 as any, NOW)).toBeNull();
  });
});

describe('pickSocSeed: which candidate actually wins at connect time', () => {
  test('nothing persisted: the live board read wins over the local-DB fallback', () => {
    const liveSeed = { ...initialSocState(), anchored: true, soc: 0.9, secondsSinceAnchor: 10 };
    const fallbackSeed = { ...initialSocState(), anchored: true, soc: 0.7, secondsSinceAnchor: 999 };
    expect(pickSocSeed(null, liveSeed, fallbackSeed)).toBe(liveSeed);
  });

  test('nothing persisted and no live read: the local-DB fallback answers', () => {
    const fallbackSeed = { ...initialSocState(), anchored: true, soc: 0.7, secondsSinceAnchor: 999 };
    expect(pickSocSeed(null, null, fallbackSeed)).toBe(fallbackSeed);
  });

  test('nothing persisted, no live read, no fallback: null all the way (the gauge stays honest)', () => {
    expect(pickSocSeed(null, null, null)).toBeNull();
  });

  test('persisted exists and the live read is OLDER: persisted is kept (not thrown away for a worse one)', () => {
    const persisted = { ...initialSocState(), anchored: true, soc: 0.5, secondsSinceAnchor: 60 };
    const liveSeed = { ...initialSocState(), anchored: true, soc: 0.9, secondsSinceAnchor: 7200 };
    expect(pickSocSeed(persisted, liveSeed, null)).toBe(persisted);
  });

  test('persisted exists and the live read is FRESHER: the live read wins', () => {
    const persisted = { ...initialSocState(), anchored: true, soc: 0.5, secondsSinceAnchor: 7200 };
    const liveSeed = { ...initialSocState(), anchored: true, soc: 0.9, secondsSinceAnchor: 60 };
    expect(pickSocSeed(persisted, liveSeed, null)).toBe(liveSeed);
  });

  test('an exact tie keeps what is already running, rather than swapping it out for nothing gained', () => {
    const persisted = { ...initialSocState(), anchored: true, soc: 0.5, secondsSinceAnchor: 3600 };
    const liveSeed = { ...initialSocState(), anchored: true, soc: 0.9, secondsSinceAnchor: 3600 };
    expect(pickSocSeed(persisted, liveSeed, null)).toBe(persisted);
  });

  test('persisted exists and there is no live read at all: persisted is kept (unchanged from before this change)', () => {
    const persisted = { ...initialSocState(), anchored: true, soc: 0.5, secondsSinceAnchor: 7200 };
    expect(pickSocSeed(persisted, null, null)).toBe(persisted);
  });
});

describe('connecting wires the live seed in without regressing the existing seed paths', () => {
  const { loadStore } = require('../test-utils/storeHarness');
  const { FakeTransport, FAKE_DEVICE_ID, fakeRawState } = require('../test-utils/fakeTransport');
  const BLE = { id: 'p1', deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' };
  const tick = () => new Promise<void>((r) => setImmediate(r));
  const settle = async (n = 20) => { for (let i = 0; i < n; i++) await tick(); };
  let h: any;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    FakeTransport.reset();
    h = loadStore();
  });
  afterEach(async () => { await h.dispose(); jest.useRealTimers(); });

  test('a brand-new phone with no local state and no synced OCV rows seeds straight from the board\'s live read', async () => {
    const now = Math.floor(Date.now() / 1000);
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    fake.rawState = fakeRawState({
      reboots: 7, tripChgAs: 3, lastOcvEpoch: now - 3600, lastOcvVolts: 12.72,
      lastOcvTempC: 25, lastOcvRestedS: 43200,
    });
    await h.useApp.getState().connectTo(BLE, null);
    await settle();
    const s = h.useApp.getState().liveSoc;
    expect(s.anchored).toBe(true);
    expect(s.secondsSinceAnchor).toBeGreaterThanOrEqual(3600);
    expect(s.secondsSinceAnchor).toBeLessThan(3600 + 60);
    expect(Math.round(s.soc * 100)).toBeGreaterThanOrEqual(95);
  });

  test('B3.2: the first quiet frame after a 43200 s live seed is NOT Confirmed, and does not re-anchor the count (the untested gap the study found)', async () => {
    const now = Math.floor(Date.now() / 1000);
    // The board's log of the hour since its reading, parked and quiet, a working sensor (one LSB a step): the
    // gap the seed rests on is covered and shows no use (C5), so the count survives the first sync's recheck.
    const samples = Array.from({ length: 61 }, (_, i) => ({
      epochS: now - 3600 + 60 * i, volts: 12.72, amps: 0, tempC: 25 + (i % 2) * 0.0625, soc: 0.95, flags: 0,
    }));
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1', samples: samples as never }));
    fake.rawState = fakeRawState({
      reboots: 7, tripChgAs: 3, lastOcvEpoch: now - 3600, lastOcvVolts: 12.72, lastOcvTempC: 25, lastOcvRestedS: 43200,
    });
    const vid = await h.DB.createVehicle({ name: 'Car' });
    await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_ah: 50, rated_cca: 640 });
    await h.useApp.getState().connectTo(BLE, vid);
    await settle();
    const seeded = h.useApp.getState().liveSoc;
    expect(seeded.count.anchored).toBe(true);
    expect(seeded.count.anchorKind).toBe('seed12h');
    expect(seeded.count.quietS).toBe(0);
    // A quiet frame: the legacy fields carry the seed's 43200 s of rest (D51), the count does not.
    await h.useApp.getState().refreshFleet();
    jest.setSystemTime(Date.now() + 10_000);
    fake.emitTelemetry({ amps: -0.05, volts: 12.72, tempC: 25, flags: 0 });
    const s = h.useApp.getState().liveSoc;
    expect(s.restedSeconds).toBeGreaterThan(43200);
    expect(s.count.anchorKind).toBe('seed12h');
    expect(s.count.quietS).toBeLessThan(60);
    const { chargeFigure } = require('../src/domain/socEstimation');
    const f = chargeFigure({ socState: s, reading: null, lastRest: null, chemistry: 0, nowS: Math.floor(Date.now() / 1000), battery: { rated_ah: 50, rated_cca: 640 } });
    expect(f.q.tier).not.toBe('confirmed');
    expect(f.label).not.toBe('Confirmed');
  });

  test('a stale persisted local anchor defers to a fresher live board read on reconnect', async () => {
    const now = Math.floor(Date.now() / 1000);
    // A stale local anchor, as if this phone connected a day ago and has not
    // reconnected since - saveSocState is how connectInner/disconnect persist it.
    await h.DB.saveSocState(FAKE_DEVICE_ID, {
      soc: 0.5, confidence: 0.3, restedSeconds: 0, secondsSinceAnchor: 20 * 3600, driftAh: 0, anchored: true,
    });
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    fake.rawState = fakeRawState({
      reboots: 7, tripChgAs: 3, lastOcvEpoch: now - 1800, lastOcvVolts: 12.72,
      lastOcvTempC: 25, lastOcvRestedS: 43200,
    });
    await h.useApp.getState().connectTo(BLE, null);
    await settle();
    const s = h.useApp.getState().liveSoc;
    // The live board anchor (30 min old) beat the persisted one (20 h old).
    expect(s.secondsSinceAnchor).toBeLessThan(1800 + 60);
    expect(Math.round(s.soc * 100)).toBeGreaterThanOrEqual(95);
  });

  test('a fresh persisted local anchor is kept over an OLDER live board read (not thrown away for a worse one)', async () => {
    const now = Math.floor(Date.now() / 1000);
    await h.DB.saveSocState(FAKE_DEVICE_ID, {
      soc: 0.81, confidence: 0.9, restedSeconds: 0, secondsSinceAnchor: 60, driftAh: 0, anchored: true,
    });
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    fake.rawState = fakeRawState({
      reboots: 7, tripChgAs: 3, lastOcvEpoch: now - 7200, lastOcvVolts: 12.3,
      lastOcvTempC: 25, lastOcvRestedS: 43200,
    });
    await h.useApp.getState().connectTo(BLE, null);
    await settle();
    const s = h.useApp.getState().liveSoc;
    expect(s.soc).toBeCloseTo(0.81, 5);
    expect(s.secondsSinceAnchor).toBeLessThan(60 + 60);
  });

  test('an unreadable live frame (older firmware, a ContractError, a radio fault) never breaks connecting', async () => {
    const now = Math.floor(Date.now() / 1000);
    await h.DB.recordOcv(FAKE_DEVICE_ID, {
      epochS: now - 7200, volts: 12.63, tempC: 25, soc: 0.95, restedS: 43200,
    });
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    fake.on('readRawState', new Error('GATT read failed'));
    await expect(h.useApp.getState().connectTo(BLE, null)).resolves.not.toThrow();
    await settle();
    // The existing local-DB OCV fallback still answers, exactly as before
    // this change - the failed live read did not take the connection down
    // with it and did not block the fallback from running.
    const s = h.useApp.getState().liveSoc;
    expect(s.anchored).toBe(true);
    expect(s.secondsSinceAnchor).toBeGreaterThanOrEqual(7200);
  });

  test('a live frame with no real anchor on the board falls through to the local-DB OCV fallback', async () => {
    const now = Math.floor(Date.now() / 1000);
    await h.DB.recordOcv(FAKE_DEVICE_ID, {
      epochS: now - 7200, volts: 12.63, tempC: 25, soc: 0.95, restedS: 43200,
    });
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    fake.rawState = fakeRawState(); // the all-zero virgin default: never anchored
    await h.useApp.getState().connectTo(BLE, null);
    await settle();
    const s = h.useApp.getState().liveSoc;
    expect(s.anchored).toBe(true);
    expect(s.secondsSinceAnchor).toBeGreaterThanOrEqual(7200);
  });
});
