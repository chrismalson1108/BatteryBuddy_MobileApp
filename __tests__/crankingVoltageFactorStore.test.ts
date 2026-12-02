/**
 * E46 D1, the wiring: the factor "Cranking voltage" reaches the vehicle through the REAL refreshFleet over the real
 * src/db, reading the STORED trace of each start of the headline window (fleetHealth.withCrankVerdicts) - every start
 * of the last 45 days, not only the headline's (the D1 review) - on the committed 733a fixture.
 * The fixture carries no traces (test-utils/fixtureDb.ts), so each test stores synthetic ones on each start's own time
 * grid: a deep inrush dip, then the sustained voltage under test. The arithmetic is pinned in
 * crankingVoltageFactor.test.ts; this pins that the right trace is read for the right start, including the starts of
 * a board merged into the vehicle, and that a trace arriving later is read on the next refresh.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { fixtureClockS, seedFixture } from '../test-utils/fixtureDb';
import type { CrankEvent, WaveformPoint } from '../src/device/contract';
import { CRANK_FLOOR_V } from '../src/domain/chemistry';
import { INRUSH_MS } from '../src/domain/crankQuality';

jest.setTimeout(180_000);

const NAME = '441d644f733a_20260929_20261020';
const BOARD = '441d644f733a';
const DIP_V = 7.4;

let h: StoreHarness | null = null;
afterEach(async () => { await h?.dispose(); h = null; jest.restoreAllMocks(); });

/** A trace on the crank's own grid (getWaveform rebuilds tMs from bucket_ms / pre_points): rest, the dip, then `sustained`. */
function traceFor(c: CrankEvent, sustained: number): WaveformPoint[] {
  const bucket = c.bucketMs || 0.256;
  const pre = c.bucketMs ? (c.prePoints ?? 0) : 0;
  const endMs = c.tCatchMs ?? 800;
  const pts: WaveformPoint[] = [];
  for (let i = 0; ; i++) {
    const tMs = (i - pre) * bucket;
    if (tMs > endMs + 100) break;
    const inrush = tMs >= 0 && tMs < (c.tVminMs ?? 0) + INRUSH_MS;
    pts.push({ tMs, volts: tMs < 0 ? 12.6 : inrush ? DIP_V : tMs < endMs ? sustained : 13.9, amps: tMs < 0 ? -1 : -300 });
  }
  return pts;
}

const factorOf = (soh: { factors: { label: string; value: string; state?: string }[] } | null | undefined) =>
  soh?.factors.find((f) => f.label === 'Cranking voltage');

async function seeded() {
  const nowS = fixtureClockS(NAME);
  jest.spyOn(Date, 'now').mockReturnValue(nowS * 1000);
  h = loadStore();
  const s = await seedFixture(h, NAME);
  const cranks: CrankEvent[] = await h.DB.listCranks(BOARD, 100_000);
  const store = async (sustained: (c: CrankEvent) => number) => {
    for (const c of cranks) await h!.DB.saveWaveform(BOARD, c.seq, traceFor(c, sustained(c)));
  };
  const refresh = async (vehicleId = s.vehicleId) => {
    await h!.useApp.getState().refreshFleet();
    return h!.useApp.getState().fleet.find((f) => f.vehicle.id === vehicleId)!;
  };
  return { s, nowS, cranks, store, refresh };
}

describe('"Cranking voltage" through refreshFleet, from the stored traces', () => {
  it('no trace on the phone: "not judged", never the vMin dip', async () => {
    const { refresh } = await seeded();
    const v = await refresh();
    expect(v.soh?.band).not.toBe('unknown');
    const f = factorOf(v.soh)!;
    expect(f.value).toBe(require('../src/domain/sohEstimation').CRANKING_NOT_JUDGED);
    expect(f.state).toBe('context');
    expect(f.value).not.toMatch(/dips|floor/);
  });

  it('a deep dip with a healthy sustained voltage on every start: no warning, the sustained figure is quoted', async () => {
    const { refresh, store, cranks } = await seeded();
    const before = (await refresh()).soh!;
    // The headline's starts dip under the floor (the old factor read "dips to 7.65 V - below the 9.6 V floor" here).
    const headline = new Set(before.subsets?.rested.seqs ?? []);
    expect(headline.size).toBeGreaterThan(0);
    expect(Math.min(...cranks.filter((c) => headline.has(c.seq)).map((c) => c.vMin))).toBeLessThan(CRANK_FLOOR_V);
    await store(() => 10.8);
    const after = (await refresh()).soh!;
    const f = factorOf(after)!;
    expect(f.value).toBe('weakest start in the last 45 days averaged 10.80 V once the starter was turning');
    expect(f.state).toBeUndefined();
    // The factor is context: the health figure and band are the ones graded before any trace was stored.
    expect(after.soh).toBe(before.soh);
    expect(after.band).toBe(before.band);
  });

  it('a genuinely weak sustained start in the headline: a warning, quoting it', async () => {
    const { refresh, store } = await seeded();
    const v0 = await refresh();
    expect(v0.soh!.headlineSet).toBe('rested');
    const one = Math.max(...(v0.soh!.subsets?.rested.seqs ?? []));
    expect(Number.isFinite(one)).toBe(true);
    await store((c) => (c.seq === one ? 9.3 : 11.2));
    const f = factorOf((await refresh()).soh)!;
    expect(f.state).toBe('warn');
    expect(f.value).toMatch(/^weakest start in the last 45 days averaged 9\.30 V once the starter was turning — below the 9\.6 V floor/);
  });

  it('a weak start the headline leaves out (a restart, or one the health figure refuses) still warns', async () => {
    // D1 review: judged over the headline only, a weak cold / low-charge / restart morning read "ok" beside its own
    // Weak pill. Here the weak start is the newest start in the window that is NOT in the headline, and not a no-start.
    const { CFlag } = require('../src/device/contract');
    const { refresh, store, cranks, nowS } = await seeded();
    const v0 = await refresh();
    const headline = new Set(v0.soh!.subsets?.rested.seqs ?? []);
    const outside = cranks
      .filter((c) => !headline.has(c.seq) && !(c.flags & CFlag.NO_START) && c.epochS != null && c.epochS > nowS - 45 * 86400
        && c.tVminMs != null && c.tCatchMs != null && (c.iAtVmin ?? c.iPeak) < 0)
      .sort((a, b) => b.epochS! - a.epochS!)[0];
    expect(outside).toBeDefined();
    await store((c) => (c.seq === outside.seq ? 9.3 : 11.2));
    const v = await refresh();
    expect(v.soh!.soh).toBe(v0.soh!.soh);
    const f = factorOf(v.soh)!;
    expect(f.state).toBe('warn');
    expect(f.value).toMatch(/^weakest start in the last 45 days averaged 9\.30 V once the starter was turning — below the 9\.6 V floor/);
  });

  it('a trace that arrives after a refresh is read on the next one (a missing trace is not remembered as missing)', async () => {
    const { refresh, store } = await seeded();
    expect(factorOf((await refresh()).soh)!.state).toBe('context');
    await store(() => 9.0);
    expect(factorOf((await refresh()).soh)!.state).toBe('warn');
  });

  it('a merged board\'s starts are judged on that board\'s traces, under their own seqs', async () => {
    const { s, nowS, store, refresh } = await seeded();
    await store(() => 10.95);
    const target = await h!.DB.createVehicle({ name: 'New car' });
    await h!.DB.createBattery({ vehicle_id: target, chemistry: 0, rated_cca: 640, rated_ah: 50, installed_at: nowS - 400 * 86400 });
    await h!.DB.upsertDevice({ device_id: 'cccccccccccc', vehicle_id: target, transport: 'ble', last_seen_at: nowS });
    await h!.DB.setVehicleMergedInto(s.vehicleId, target);
    const v = await refresh(target);
    // Every headline start is pooled from the earlier board (seq offset by pooledSeq).
    expect((v.soh?.subsets?.all.seqs ?? []).every((q) => q > 10_000_000)).toBe(true);
    const f = factorOf(v.soh)!;
    expect(f.value).toBe('weakest start in the last 45 days averaged 10.95 V once the starter was turning');
    expect(f.state).toBeUndefined();
  });
});
