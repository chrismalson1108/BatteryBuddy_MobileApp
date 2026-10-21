/**
 * B4.4 review round 2: the alert pass's open-park rows are read incrementally (alertInputs.parkRowsIncremental),
 * and every pass must still see exactly what a full read would return. Synthetic rows; the second half runs
 * over the REAL database (test-utils/storeHarness) so the count query and the list query agree on bounds.
 */
import { parkRowsIncremental, type ParkRowCache } from '../src/domain/alertInputs';
import type { ParkTempRow } from '../src/domain/parasitic';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';

/** An in-memory log with the repository's semantics: BETWEEN inclusive, ascending, INSERT OR IGNORE by epoch. */
function memLog(initial: number[]) {
  const rows = new Map<number, ParkTempRow>();
  const add = (ts: number[]) => { for (const t of ts) if (!rows.has(t)) rows.set(t, { epoch_s: t, temp_c: 20, volts: 12.6 }); };
  add(initial);
  const calls = { list: [] as [number, number][], count: 0 };
  const io = {
    list: async (a: number, b: number) => { calls.list.push([a, b]); return [...rows.values()].filter((r) => r.epoch_s >= a && r.epoch_s <= b).sort((x, y) => x.epoch_s - y.epoch_s); },
    count: async (a: number, b: number) => { calls.count++; return [...rows.values()].filter((r) => r.epoch_s >= a && r.epoch_s <= b).length; },
  };
  return { add, io, calls };
}

describe('parkRowsIncremental (pure)', () => {
  const D = 'dev';
  test('first pass reads the whole window; a grown window reads only the new tail; the result equals a full read', async () => {
    const log = memLog([100, 160, 220, 280]);
    const a = await parkRowsIncremental(null, D, 100, 300, log.io);
    expect(a.rows.map((r) => r.epoch_s)).toEqual([100, 160, 220, 280]);
    log.add([320, 340, 400]);
    log.calls.list.length = 0;
    const b = await parkRowsIncremental(a, D, 100, 420, log.io);
    expect(log.calls.list).toEqual([[300, 420]]);
    expect(b.rows.map((r) => r.epoch_s)).toEqual([100, 160, 220, 280, 320, 340, 400]);
    expect(b.rows).toEqual(await log.io.list(100, 420));
  });
  test('a backfilled row inside the cached span (or on its end) forces a full re-read (never a stale set)', async () => {
    for (const late of [150, 300]) {
      const log = memLog([100, 200, 280]);
      const a = await parkRowsIncremental(null, D, 100, 300, log.io);
      log.add([late, 350]);
      log.calls.list.length = 0;
      const b = await parkRowsIncremental(a, D, 100, 360, log.io);
      expect(log.calls.list).toEqual([[100, 360]]);
      expect(b.rows).toEqual(await log.io.list(100, 360));
      expect(b.rows.map((r) => r.epoch_s)).toContain(late);
    }
  });
  test('a different device, a moved window start, or a shrunk window is a full read', async () => {
    const log = memLog([100, 200, 300, 400]);
    const a: ParkRowCache = await parkRowsIncremental(null, D, 100, 300, log.io);
    for (const [dev, from, end] of [['other', 100, 400], [D, 200, 400], [D, 100, 250]] as const) {
      log.calls.list.length = 0;
      const b = await parkRowsIncremental(a, dev, from, end, log.io);
      expect(log.calls.list).toEqual([[from, end]]);
      expect(b.rows).toEqual(await log.io.list(from, end));
    }
  });
  test('an unchanged window re-reads nothing but the count', async () => {
    const log = memLog([100, 200]);
    const a = await parkRowsIncremental(null, D, 100, 300, log.io);
    log.calls.list.length = 0;
    const b = await parkRowsIncremental(a, D, 100, 300, log.io);
    expect(log.calls.list).toEqual([]);
    expect(b.rows).toBe(a.rows);
  });
});

describe('parkRowsIncremental over the real repository (countSamples and listSamples agree on bounds)', () => {
  let h: StoreHarness;
  beforeEach(() => { h = loadStore(); });
  afterEach(async () => { await h.dispose(); });
  test('incremental passes equal a full listSamples read at every step, including a backfill and a row on the boundary', async () => {
    const DEV = 'b44prc000001';
    const io = {
      list: async (a: number, b: number) => (await h.DB.listSamples(DEV, a, b)).map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts })),
      count: (a: number, b: number) => h.DB.countSamples(DEV, a, b),
    };
    const s = (ts: number[]) => h.DB.insertSamples(DEV, ts.map((t) => ({ epochS: t, volts: 12.6, amps: -0.03, tempC: 20, soc: null })));
    await s([1000, 1060, 1120]);
    let c = await parkRowsIncremental(null, DEV, 1000, 1120, io);
    const steps: [number[], number][] = [[[1180, 1240], 1240], [[1240, 1300], 1300], [[1090], 1360], [[1360, 1420], 1420]];
    for (const [ins, end] of steps) {
      await s(ins);
      c = await parkRowsIncremental(c, DEV, 1000, end, io);
      expect(c.rows).toEqual(await io.list(1000, end));
    }
    expect(await h.DB.countSamples(DEV, 1000, 1420)).toBe(c.rows.length);
  });
});
