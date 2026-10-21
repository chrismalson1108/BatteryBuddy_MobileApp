/**
 * B3.3 through the real store (fleetHealth.ts over the real src/db): the battery's cranks are marked
 * (rest class, capture revision) before grading, the headline is the rested starts, no rating is no grade,
 * and capture revisions are written back to crank_events. SYNTHETIC rows, the store's own code.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { fakeRawState, FAKE_DEVICE_ID } from '../test-utils/fakeTransport';

let h: StoreHarness;
beforeEach(() => { h = loadStore(); });
afterEach(async () => { await h.dispose(); });

const NOW = Math.floor(Date.now() / 1000);
const DAY = 86400;

/**
 * `n` daily starts, the newest an hour ago. Before each: `parkedH` hours parked at the 60 s
 * cadence (a working sensor: one LSB every 10 min), after each: a 40-minute drive at 14.2 V.
 */
async function seed(opts: { n: number; parkedH: number; ratedCca: number | null; rOhm?: number; firmware?: string; driveBefore?: boolean }) {
  const vid = await h.DB.createVehicle({ name: 'Car' });
  const bid = await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_cca: opts.ratedCca, rated_ah: 50 });
  await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1', firmware: opts.firmware ?? '0.31.2' });
  const r = opts.rOhm ?? 0.0055;
  const rows: { epochS: number; volts: number; amps: number; tempC: number; soc: null }[] = [];
  const cranks: unknown[] = [];
  for (let k = 0; k < opts.n; k++) {
    const t = NOW - 3600 - (opts.n - 1 - k) * DAY;
    // driveBefore: a 30-minute drive ending where the parked stretch begins (a restart).
    if (opts.driveBefore) for (let s = t - opts.parkedH * 3600 - 1800; s < t - opts.parkedH * 3600; s += 10) rows.push({ epochS: s, volts: 14.2, amps: 12, tempC: 32, soc: null });
    for (let s = t - opts.parkedH * 3600; s < t - 60; s += 60) rows.push({ epochS: s, volts: 12.62, amps: -0.03, tempC: 28 + (Math.floor(s / 600) % 2) * 0.0625, soc: null });
    for (let s = t + 60; s < t + 2400; s += 10) rows.push({ epochS: s, volts: 14.2, amps: 12, tempC: 32, soc: null });
    cranks.push({ seq: k + 1, uptimeMs: 0, epochS: t, vRest: 12.62, vMin: 12.62 - 600 * r, iPeak: -600, iAtVmin: -600,
      durationMs: 900, rInt: r, ccaEst: 0, tempC: 28, sampleCount: 4000, flags: 4, bucketMs: 0.256 });
  }
  await h.DB.insertSamples(FAKE_DEVICE_ID, rows);
  await h.DB.insertCranks(FAKE_DEVICE_ID, bid, cranks as never);
  // An estimator read before the first crank and one now: the firmware column places every crank (TEM-8).
  await h.DB.recordEstimatorState(FAKE_DEVICE_ID, fakeRawState({ reboots: 3 }), NOW - (opts.n + 1) * DAY);
  await h.DB.recordEstimatorState(FAKE_DEVICE_ID, fakeRawState({ reboots: 3 }), NOW - 60);
  await h.useApp.getState().refreshFleet();
  return { bid };
}

test('three overnight starts: a rested headline, banded on its interval, with the capture revision written back', async () => {
  await seed({ n: 3, parkedH: 9, ratedCca: 640 });
  const s = h.useApp.getState().fleet[0].soh!;
  expect([s.headlineSet, s.subsets.rested.n, s.segment]).toEqual(['rested', 3, 'B']);
  expect(s.band).not.toBe('unknown');
  const rows = await h.DB.listCranksForSyncSince(FAKE_DEVICE_ID, 0);
  expect(rows.map((c) => [c.seq, c.captureRev, c.captureRevSource])).toEqual([[1, 3, 'timeline'], [2, 3, 'timeline'], [3, 3, 'timeline']]);
});

test('healthy restarts only (2 h after a drive): no band from them, a provisional figure "from restarts after a drive"', async () => {
  await seed({ n: 4, parkedH: 2, ratedCca: 640, rOhm: 0.0036, driveBefore: true });
  const f = h.useApp.getState().fleet[0];
  expect([f.soh!.band, f.soh!.subsets.restarts.n, f.soh!.subsets.all.band]).toEqual(['unknown', 4, 'good']);
  expect(f.sohProvisional?.reason).toBe('from starts not known to follow 8 h of rest');
});

// RE-PINNED by B5.3 review round 2 (wording only): the all-grade headline's caption is ALL_GRADE_CAPTION.
test('worn restarts only: the replace warning is not lost (C2) - banded with the all-grade caption', async () => {
  await seed({ n: 4, parkedH: 2, ratedCca: 640, rOhm: 0.0062, driveBefore: true });
  const s = h.useApp.getState().fleet[0].soh!;
  expect([s.headlineSet, s.band, s.caption]).toEqual(['all-grade', 'replace', 'from measurement-grade starts, including starts not known to follow 8 h of rest']);
});

test('a short park with no engine row in view is unknown, not rested and not a restart', async () => {
  await seed({ n: 4, parkedH: 2, ratedCca: 640, rOhm: 0.0036 });
  const s = h.useApp.getState().fleet[0].soh!;
  expect([s.subsets.rested.n, s.subsets.restarts.n, s.subsets.all.n, s.band]).toEqual([0, 0, 4, 'unknown']);
});

test('no CCA rating: no grade, and the screen is told what to set (D16)', async () => {
  await seed({ n: 3, parkedH: 9, ratedCca: null });
  const s = h.useApp.getState().fleet[0].soh!;
  expect(s.band).toBe('unknown');
  expect(s.factors.map((x) => x.value).join(' ')).toMatch(/Set the battery's CCA rating to grade health/);
  expect(h.useApp.getState().fleet[0].sohProvisional).toBeNull();
});

test('TEM-1: a crank inside an owner\'s INSTALL_CHANGE window is refused (dq-setup), and the headline loses it', async () => {
  await seed({ n: 4, parkedH: 9, ratedCca: 640 });
  const newest = (await h.DB.listCranksForSyncSince(FAKE_DEVICE_ID, 0)).find((c) => c.seq === 4)!;
  const at = Math.floor(Date.now() / 1000);
  await h.DB.upsertAnnotation({
    id: `${FAKE_DEVICE_ID}:INSTALL_CHANGE:${newest.epochS! - 60}`, device_id: FAKE_DEVICE_ID, kind: 'INSTALL_CHANGE',
    from_s: newest.epochS! - 60, to_s: newest.epochS! + 60, source: 'owner', detector: null, detector_version: null,
    params: null, note: 'test', retracted_at: null, created_at: at, updated_at: at,
  });
  await h.useApp.getState().refreshFleet();
  const s = h.useApp.getState().fleet[0].soh!;
  expect([s.cranksUsable, s.subsets.rested.n, s.subsets.rested.seqs]).toEqual([3, 3, [3, 2, 1]]);
});
