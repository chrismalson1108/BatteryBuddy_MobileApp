/**
 * OPEN_WORK E45 (e), through the real store and src/db: the new install date of 1c8f5733cfae's battery (installed
 * 2026-11-16 18:55:27Z, the old one's 2023-06-01 17:00Z - the real dates, fixtures/e45Swap_1c8f5733cfae.json) reaches
 * the board ONCE when this phone connects, never from a phone that has not pulled the swap, and a replacement this
 * phone learns while connected reaches the board on the next device sync instead of the next connection.
 */
import * as fs from 'fs';
import * as path from 'path';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport, fakeConfig } from '../test-utils/fakeTransport';

const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'e45Swap_1c8f5733cfae.json'), 'utf8'));
const OLD = FX.batteries.find((b: any) => b.id === 'd836d453-471a-4aab-8cf8-ae348e0c42c4');
const NEW = FX.batteries.find((b: any) => b.id === 'c6a66965-caac-440a-9e3d-55c689fc4f18');
const tick = () => new Promise<void>((r) => setImmediate(r));
async function settle(n = 30) { for (let i = 0; i < n; i++) await tick(); }
const BLE = { id: 'p1', deviceId: null, name: 'BBUD-CFAE', rssi: null, kind: 'ble' as const };

let h: StoreHarness;
beforeEach(() => { FakeTransport.reset(); h = loadStore(); });
afterEach(async () => { await h.dispose(); });

const row = (b: any) => ({
  id: b.id, chemistry: b.chemistry, rated_cca: b.rated_cca, rated_ah: b.rated_ah, group_size: b.group_size,
  installed_at: b.installed_at, removed_at: b.removed_at, created_at: b.created_at, updated_at: b.updated_at, rated_cca_source: b.rated_cca_source,
});

async function camry(batteries: any[]): Promise<{ vid: string; fake: FakeTransport }> {
  const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
  const vid = await h.DB.createVehicle({ name: 'Luke v2.2' });
  await h.DB.upsertDevice({ device_id: fake.info.deviceId, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1' });
  for (const b of batteries) await h.DB.createBattery({ ...row(b), vehicle_id: vid, device_id: fake.info.deviceId } as never);
  return { vid, fake };
}

test('a board still on the old battery\'s date gets the new one at connect - once', async () => {
  const { vid, fake } = await camry([OLD, NEW]);
  fake.config = fakeConfig({ ratedCca: 640, ratedAh: 50, installedAt: OLD.installed_at });
  await h.useApp.getState().connectTo(BLE, vid);
  await settle();
  expect(fake.calls.writeConfig.map(([c]) => c.installedAt)).toEqual([NEW.installed_at]);
  // The device sync after it: the board now agrees, so nothing more is written.
  await h.useApp.getState().sync().catch(() => undefined);
  await settle();
  expect(fake.calls.writeConfig).toHaveLength(1);
});

test('a phone that has not pulled the swap writes nothing over the board\'s newer date', async () => {
  const { vid, fake } = await camry([{ ...OLD, removed_at: null }]);
  fake.config = fakeConfig({ ratedCca: 640, ratedAh: 50, installedAt: NEW.installed_at });
  await h.useApp.getState().connectTo(BLE, vid);
  await settle();
  await h.useApp.getState().sync().catch(() => undefined);
  await settle();
  expect(fake.calls.writeConfig).toHaveLength(0);
});

test('a replacement learned while connected reaches the board on the next device sync', async () => {
  const { vid, fake } = await camry([{ ...OLD, removed_at: null }]);
  fake.config = fakeConfig({ ratedCca: 640, ratedAh: 50, installedAt: OLD.installed_at });
  await h.useApp.getState().connectTo(BLE, vid);
  await settle();
  expect(fake.calls.writeConfig).toHaveLength(0);                   // the board agrees with what this phone knows
  // The cloud pull brings the swap another phone recorded (the rows as the mirror holds them).
  await h.DB.updateBattery(OLD.id, { removed_at: OLD.removed_at ?? NEW.created_at });
  await h.DB.createBattery({ ...row(NEW), vehicle_id: vid, device_id: fake.info.deviceId } as never);
  await h.useApp.getState().sync().catch(() => undefined);
  await settle();
  expect(fake.calls.writeConfig.map(([c]) => c.installedAt)).toEqual([NEW.installed_at]);
  await h.useApp.getState().sync().catch(() => undefined);
  await settle();
  expect(fake.calls.writeConfig).toHaveLength(1);
});

/* ------------------------------------------------------------------ E45 (b) the connect seed, (d) the real health path */

const toCrank = (c: any) => ({
  seq: c.seq, uptimeMs: c.uptime_ms, epochS: c.epoch_s, vRest: c.v_rest, vMin: c.v_min, iPeak: c.i_peak,
  durationMs: c.duration_ms, rInt: c.r_int, ccaEst: c.cca_est, tempC: c.temp_c, sampleCount: c.sample_count, flags: c.flags,
  bucketMs: c.bucket_ms, prePoints: c.pre_points ?? 0, vMax: c.v_max, iMax: c.i_max, iAtVmin: c.i_at_vmin,
  tVminMs: c.t_vmin_ms, tIpeakMs: c.t_ipeak_ms, tRecoverMs: c.t_recover_ms, tCatchMs: c.t_catch_ms,
});

describe('the connect seed never takes the removed battery\'s rest (review R-A2 should-fix 1)', () => {
  // The board republishes its last rest as lastOcv until it re-anchors: on 1c8f5733cfae the OLD battery's 11-15
  // 17:12Z 12.509 V 12-hour rest, four days after the swap. A seed is taken only within 12 h of its reading
  // (MAX_OCV_SEED_AGE_S), so the swap here is moved to 2 h after that rest and the connect to 3 h after it - the
  // reading, its temperature and the quiet log are the real ones' shape.
  const REST = 1794762742;
  const SWAP = REST + 2 * 3600;
  const AT = REST + 3 * 3600;
  const oldRest = { anchored: true, lastOcvVolts: 12.5094633102417, lastOcvTempC: 8.4375, lastOcvEpoch: REST, lastOcvRestedS: 43200,
    reboots: 230, stateSavedAt: REST };
  let nowSpy: jest.SpyInstance<number, []>;
  beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(AT * 1000); });
  afterEach(() => nowSpy.mockRestore());
  async function quietLog(dev: string) {
    const rows = [];
    for (let t = REST - 25 * 3600, i = 0; t <= AT - 60; t += 60, i++) {
      rows.push({ epochS: t, volts: 12.51, amps: -0.03, tempC: 8.4375 + (i % 2) * 0.0625, soc: null });
    }
    await h.DB.insertSamples(dev, rows);
  }

  test('control, the old battery still fitted: the board\'s rest seeds the live state', async () => {
    const { vid, fake } = await camry([{ ...OLD, removed_at: null }]);
    await quietLog(fake.info.deviceId);
    fake.rawState = { ...fake.rawState!, ...oldRest } as never;
    await h.useApp.getState().connectTo(BLE, vid);
    await settle();
    expect(h.useApp.getState().liveSoc?.anchored).toBe(true);
  });

  test('after the swap: the same republished rest seeds nothing, and the count stays unanchored', async () => {
    const { vid, fake } = await camry([{ ...OLD, removed_at: SWAP }, { ...NEW, installed_at: SWAP - 35, created_at: SWAP }]);
    await quietLog(fake.info.deviceId);
    fake.rawState = { ...fake.rawState!, ...oldRest } as never;
    await h.useApp.getState().connectTo(BLE, vid);
    await settle();
    const live = h.useApp.getState().liveSoc;
    expect(live?.anchored ?? false).toBe(false);
    expect(live?.count?.anchored ?? false).toBe(false);
  });
});

describe('the real health path on the new battery (fleetHealth through src/db)', () => {
  test('learned reference, a provisional figure on it, and the end-of-life card withheld with its reason', async () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1795190000 * 1000);
    try {
      const { vid, fake } = await camry([OLD, NEW]);
      const dev = fake.info.deviceId;
      await h.DB.upsertDevice({ device_id: dev, vehicle_id: vid, transport: 'ble', firmware: '0.46.0' });
      await h.DB.insertSamples(dev, (FX.samples as number[][]).map(([epochS, volts, amps, tempC]) => ({ epochS, volts, amps, tempC, soc: null })));
      // The board's live annotations, as the cloud pull brings them: INTERLEAVED 11-16 18:24:10Z covers the 8 h before
      // #38/#39, so they are 'unknown' and stay out of the learning set (the A4 reviewer's full-path replay).
      const n = await h.DB.insertPulledAnnotations(FX.annotations.map((a: any) => ({ ...a, device_id: dev, id: a.id.replace('1c8f5733cfae', dev) })));
      expect(n).toBe(FX.annotations.length);
      for (const id of [OLD.id, NEW.id]) {
        await h.DB.insertCranks(dev, id, FX.cranks.filter((c: any) => c.battery_id === id).map(toCrank) as never);
      }
      for (const c of FX.cranks) await h.DB.setCaptureRev(dev, c.seq, c.capture_rev, 'record');
      expect((await h.DB.reattributeCranksByTime(vid)).map((m: { seq: number }) => m.seq).sort()).toEqual([36, 37]);
      const FH = require('../src/state/fleetHealth') as typeof import('../src/state/fleetHealth');
      const vehicle = (await h.DB.getVehicle(vid))!;
      const battery = (await h.DB.currentBattery(vid))!;
      const device = (await h.DB.listDevices()).find((d: { device_id: string }) => d.device_id === dev)!;
      const r = await FH.vehicleHealth({ vehicle, battery, device });
      expect(battery.id).toBe(NEW.id);
      expect(r.learnedReference?.seqs).toEqual([41, 42, 43, 46, 48]);
      expect(r.sohProvisional?.q?.caps).toEqual(expect.arrayContaining(['learned-basis']));
      expect(r.soh?.legacy.band).toBe('good');
      expect(r.eol).toBeNull();
      expect(r.eolWithheld).toBe(FH.EOL_WITHHELD_LEARNED);
    } finally { nowSpy.mockRestore(); }
  });
});
