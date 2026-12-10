/**
 * perf/smooth-screens: the Trips tab no longer re-derives a board's drives from its raw log on every focus, and
 * what it keeps is exactly what it computed before.
 *
 *  - The kept result is the one the tab's old inline code produced (deriveTrips, the bench filter, tripBands per
 *    drive on that drive's slice of the log, under the board's calibration and temperature verdicts), on the real
 *    733a fixture through the real src/db.
 *  - A second load with nothing changed reads no log and computes nothing.
 *  - A new sample, a new annotation, a retracted one or a different zeroed flag recomputes; so do a crank stored with
 *    no new sample, a calibration snapshot rewritten under its own read time, and a sample deleted and written back
 *    under the same epoch with another value (the key is lib/boardInputs.ts, shared with the drive screen).
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { fixtureClockS, seedFixture } from '../test-utils/fixtureDb';

jest.setTimeout(300_000);

const NAME = '441d644f733a_20260929_20261020';
let h: StoreHarness | null = null;
afterEach(async () => { await h?.dispose(); h = null; jest.restoreAllMocks(); });

async function setup() {
  const nowS = fixtureClockS(NAME);
  jest.spyOn(Date, 'now').mockReturnValue(nowS * 1000);
  h = loadStore();
  const s = await seedFixture(h, NAME);
  const td = require('../src/lib/tripsData') as typeof import('../src/lib/tripsData');
  td.clearBoardTripsCache();
  return { DB: h.DB, td, dev: s.deviceId, nowS, batteryId: s.batteryId };
}

/** What src/app/(tabs)/trips.tsx computed per board before the cache (base 9fd7c70), inline. */
async function oldInline(dev: string, madeUntil: number | null, zeroed: number | null) {
  const DB = h!.DB;
  const { deriveTrips } = require('../src/domain/trips') as typeof import('../src/domain/trips');
  const { tripBands } = require('../src/domain/tripBands') as typeof import('../src/domain/tripBands');
  const { offsetCalFrom } = require('../src/lib/tripParkData') as typeof import('../src/lib/tripParkData');
  const { tempInvalidAtFor } = require('../src/lib/tempHealth') as typeof import('../src/lib/tempHealth');
  const { dqKindsAt } = require('../src/domain/sohEstimation') as typeof import('../src/domain/sohEstimation');
  const log = await DB.listSamples(dev, 0);
  const cranks = await DB.listCranks(dev, 500, null);
  let cal: any = { deviceId: dev };
  try { cal = offsetCalFrom(await DB.listDeviceCalibration(dev), dev).cal; } catch { /* unknown board */ }
  let invalid: ((e: number, t: number | null) => boolean) | null = null;
  try { invalid = await tempInvalidAtFor(dev, log.map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts }))); } catch { invalid = null; }
  const tempValidAt = (e: number, t: number | null) => t != null && Number.isFinite(t) && invalid != null && !invalid(e, t);
  const anns = await DB.listAnnotations(dev);
  const ts = deriveTrips(dev, log, cranks, { shuntMicroOhm: cal.shuntMicroOhm ?? null })
    .filter((tr) => (madeUntil == null || tr.startedAt <= madeUntil + 60) && !dqKindsAt(anns, dev, tr.startedAt).includes('BENCH'));
  const bandBy: Record<string, unknown> = {};
  for (const tr of ts) bandBy[tr.id] = tripBands(tr, log.filter((p) => p.epoch_s >= tr.startedAt && p.epoch_s <= tr.endedAt), cal, { tempValidAt, annotations: anns, deviceZeroed: zeroed });
  return { trips: ts, bandBy, cranks, anns, log, tempValidAt };
}

test('the kept drives and bands are what the tab computed before, on the real 733a fixture', async () => {
  const { td, dev } = await setup();
  const got = await td.boardTrips(dev, { madeUntil: null, zeroed: 0 });
  const want = await oldInline(dev, null, 0);
  expect(got.trips.length).toBeGreaterThan(0);
  expect(got.trips).toEqual(want.trips);
  expect(got.bandBy).toEqual(want.bandBy);
  expect(got.cranks).toEqual(want.cranks);
  expect(got.annotations).toEqual(want.anns);
  for (const r of want.log) expect(got.tempValidAt(r.epoch_s, r.temp_c)).toBe(want.tempValidAt(r.epoch_s, r.temp_c));
  const newest = want.log[want.log.length - 1];
  expect(got.newest).toEqual({ epoch_s: newest.epoch_s, temp_c: newest.temp_c });
});

test('nothing changed: the second load reads no log and computes nothing; a change recomputes', async () => {
  const { DB, td, dev } = await setup();
  const listSamples = jest.spyOn(DB, 'listSamples');
  const first = await td.boardTrips(dev, { madeUntil: null, zeroed: 0 });
  const computed = td.boardTripsComputeCount();
  expect(listSamples).toHaveBeenCalledTimes(1);

  const again = await td.boardTrips(dev, { madeUntil: null, zeroed: 0 });
  expect(again).toBe(first);
  expect(td.boardTripsComputeCount()).toBe(computed);
  expect(listSamples).toHaveBeenCalledTimes(1);

  // A new sample (a sync landed): the log is read again and the result is new.
  const last = first.newest!;
  await DB.insertSamples(dev, [{ epochS: last.epoch_s + 30, volts: 12.61, amps: -0.2, tempC: 21, soc: null }]);
  const afterSample = await td.boardTrips(dev, { madeUntil: null, zeroed: 0 });
  expect(afterSample).not.toBe(first);
  expect(td.boardTripsComputeCount()).toBe(computed + 1);
  expect(listSamples).toHaveBeenCalledTimes(2);
  expect(afterSample.newest).toEqual({ epoch_s: last.epoch_s + 30, temp_c: 21 });

  // A new annotation recomputes; so does retracting it.
  const t0 = afterSample.trips[afterSample.trips.length - 1].startedAt;
  await DB.insertAnnotationIfAbsent({
    id: `${dev}:BENCH:${t0 - 10}`, device_id: dev, kind: 'BENCH', from_s: t0 - 10, to_s: t0 + 10, source: 'owner', detector: null,
    detector_version: null, params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0,
  });
  const benched = await td.boardTrips(dev, { madeUntil: null, zeroed: 0 });
  expect(td.boardTripsComputeCount()).toBe(computed + 2);
  expect(benched.trips.some((tr) => tr.startedAt === t0)).toBe(false);   // a bench session is not a drive
  expect(benched.trips).toEqual((await oldInline(dev, null, 0)).trips);
  await DB.retractAnnotation(`${dev}:BENCH:${t0 - 10}`);
  const unbenched = await td.boardTrips(dev, { madeUntil: null, zeroed: 0 });
  expect(td.boardTripsComputeCount()).toBe(computed + 3);
  expect(unbenched.trips.some((tr) => tr.startedAt === t0)).toBe(true);

  // The board's zeroed flag and moved-on bound are part of the key.
  await td.boardTrips(dev, { madeUntil: null, zeroed: 1 });
  expect(td.boardTripsComputeCount()).toBe(computed + 4);
  await td.boardTrips(dev, { madeUntil: t0, zeroed: 1 });
  expect(td.boardTripsComputeCount()).toBe(computed + 5);
});

test('a crank, a calibration row rewritten in place and a sample rewritten under its epoch each recompute, as the tab would', async () => {
  const { DB, td, dev, batteryId } = await setup();
  const first = await td.boardTrips(dev, { madeUntil: null, zeroed: 0 });
  const computed = td.boardTripsComputeCount();
  const tr = first.trips[2];
  expect(tr.durationS).toBeGreaterThan(300);

  // A crank stored inside a drive with no new sample (a re-listed or recovered start): the log stamp is unchanged.
  const stamp = await DB.sampleContentStamp(dev, 0, Math.floor(Date.now() / 1000));
  const like = first.cranks[first.cranks.length - 1];
  const seq = Math.max(...first.cranks.map((c) => c.seq)) + 1;
  expect(await DB.insertCranks(dev, batteryId, [{ ...like, seq, epochS: tr.startedAt + 60 }])).toBe(1);
  const crank = await td.boardTrips(dev, { madeUntil: null, zeroed: 0 });
  expect(await DB.sampleContentStamp(dev, 0, Math.floor(Date.now() / 1000))).toBe(stamp);
  expect(td.boardTripsComputeCount()).toBe(computed + 1);
  expect(crank.cranks.some((c) => c.seq === seq)).toBe(true);
  expect(crank.trips.find((x) => x.id === tr.id)!.crankSeqs).toContain(seq);
  expect(crank.trips).toEqual((await oldInline(dev, null, 0)).trips);

  // The newest calibration snapshot rewritten under its own read_at (recordDeviceCalibration is INSERT OR REPLACE on
  // it): the same number of rows and the same newest read, another shunt. The bands follow it.
  const d = await DB.db();
  const snaps = await DB.listDeviceCalibration(dev);
  const newestCal = snaps[snaps.length - 1];
  expect(newestCal.shunt_micro_ohm).toBe(100);
  await d.runAsync('UPDATE device_calibration SET shunt_micro_ohm = 200 WHERE device_id = ? AND read_at = ?', [dev, newestCal.read_at]);
  expect((await DB.listDeviceCalibration(dev)).length).toBe(snaps.length);
  const recal = await td.boardTrips(dev, { madeUntil: null, zeroed: 0 });
  expect(td.boardTripsComputeCount()).toBe(computed + 2);
  const wantRecal = await oldInline(dev, null, 0);
  expect(recal.bandBy).toEqual(wantRecal.bandBy);
  expect(recal.bandBy[tr.id]).not.toEqual(crank.bandBy[tr.id]);

  // A sample inside the drive deleted and written back under the same epoch with another current: the count, sum,
  // first and last epoch are unchanged; the drive's amp-hours are not.
  const rows = await DB.listSamples(dev, tr.startedAt + 1, tr.endedAt - 1);
  const row = rows[Math.floor(rows.length / 2)];
  const span = await DB.sampleSpanFingerprint(dev, 0, Math.floor(Date.now() / 1000));
  await d.runAsync('DELETE FROM samples WHERE device_id = ? AND epoch_s = ?', [dev, row.epoch_s]);
  expect(await DB.insertSamples(dev, [{ epochS: row.epoch_s, volts: row.volts, amps: row.amps + 40, tempC: row.temp_c, soc: row.soc }])).toBe(1);
  expect(await DB.sampleSpanFingerprint(dev, 0, Math.floor(Date.now() / 1000))).toBe(span);
  const rewritten = await td.boardTrips(dev, { madeUntil: null, zeroed: 0 });
  expect(td.boardTripsComputeCount()).toBe(computed + 3);
  const wantRewritten = await oldInline(dev, null, 0);
  expect(rewritten.trips).toEqual(wantRewritten.trips);
  expect(rewritten.bandBy).toEqual(wantRewritten.bandBy);
  expect(rewritten.trips.find((x) => x.id === tr.id)!.netAh).not.toBe(recal.trips.find((x) => x.id === tr.id)!.netAh);
});

test('E60: a fix or a link event stored with no new sample recomputes - the idles read them - and nothing else does', async () => {
  const { DB, td, dev } = await setup();
  const first = await td.boardTrips(dev, { madeUntil: null, zeroed: 0 });
  const computed = td.boardTripsComputeCount();
  const tr = first.trips[0];
  const stamp = await DB.sampleContentStamp(dev, 0, Math.floor(Date.now() / 1000));

  await DB.recordLocation(dev, { epochS: tr.startedAt + 30, lat: 32.9, lng: -96.7, accuracyM: 5 });
  await td.boardTrips(dev, { madeUntil: null, zeroed: 0 });
  expect(td.boardTripsComputeCount()).toBe(computed + 1);

  await DB.recordLinkEvent(dev, 'up', 'test', tr.startedAt - 10);
  const linked = await td.boardTrips(dev, { madeUntil: null, zeroed: 0 });
  expect(td.boardTripsComputeCount()).toBe(computed + 2);
  expect(await DB.sampleContentStamp(dev, 0, Math.floor(Date.now() / 1000))).toBe(stamp);
  // The drives themselves are what they were: only the idles' inputs changed.
  expect(linked.trips).toEqual(first.trips);

  // Nothing changed since: kept.
  expect(await td.boardTrips(dev, { madeUntil: null, zeroed: 0 })).toBe(linked);
  expect(td.boardTripsComputeCount()).toBe(computed + 2);
});
