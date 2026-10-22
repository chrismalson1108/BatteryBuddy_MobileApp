/**
 * F1 part B: the three per-crank scans of the fleet refresh were cut to binary-searched windows, and each
 * gives exactly the answer the full scan gave.
 *  - restLogRows: restedStart over the slice equals restedStart over the whole log;
 *  - preCrankTempRows: preCrankTemp over the slice equals preCrankTemp over the whole log;
 *  - frozenRunAround: the sorted-input fast path and the binary-searched nearest row equal the d38b014 body
 *    (kept verbatim below as the reference).
 * On every crank of the 733a and 7402 fixtures (IN-SAMPLE REGRESSION PINS: same input, same output - no
 * accuracy claim), and on synthetic edge cases built to hit each boundary of the proofs in the source
 * comments (a gap across t - 8 h, a log pruned before the window, rows only after the crank, duplicate
 * epochs, ties, unsorted input).
 */
import { loadFixture } from '../test-support/backtest/load';
import { CHARGING_VOLTS } from '../src/device/contract';
import { REST_8H_S, restLogRows, restedStart, type RestHour, type RestLogRow } from '../src/domain/restClass';
import { preCrankTemp, preCrankTempRows } from '../src/domain/estimation';
import { FROZEN_ENGINE_MIN_S, FROZEN_LOOK_S, FROZEN_RUN_MIN_S, SAME_TEMP_C, frozenRunAround, type FrozenRun, type TempRow } from '../src/domain/frozenTemp';

/** frozenRunAround as it was at d38b014 (before F1), verbatim. */
function frozenRunAroundBefore(rows: TempRow[], atS: number, tempC: number): FrozenRun | null {
  if (!Number.isFinite(atS) || !Number.isFinite(tempC)) return null;
  const xs = rows
    .filter((r) => r.temp_c != null && Number.isFinite(r.temp_c) && Number.isFinite(r.epoch_s))
    .sort((a, b) => a.epoch_s - b.epoch_s);
  if (!xs.length) return null;
  const same = (r: TempRow) => Math.abs(r.temp_c! - tempC) <= SAME_TEMP_C;
  let i = 0;
  for (let k = 1; k < xs.length; k++) if (Math.abs(xs[k].epoch_s - atS) < Math.abs(xs[i].epoch_s - atS)) i = k;
  if (!same(xs[i])) return null;
  let lo = i;
  let hi = i;
  while (lo > 0 && same(xs[lo - 1])) lo--;
  while (hi < xs.length - 1 && same(xs[hi + 1])) hi++;
  const fromS = xs[lo].epoch_s;
  const toS = xs[hi].epoch_s;
  let engineS = 0;
  for (let k = lo; k < hi; k++) {
    if (xs[k].volts >= CHARGING_VOLTS) engineS += Math.min(xs[k + 1].epoch_s - xs[k].epoch_s, 5 * 60);
  }
  return toS - fromS >= FROZEN_RUN_MIN_S && engineS >= FROZEN_ENGINE_MIN_S ? { fromS, toS, tempC, engineS } : null;
}

/** The log as the phone's DB hands it to markCrankContext: board clock, sorted, one row per second at most. */
function logOf(name: string): (RestLogRow & TempRow & { amps: number })[] {
  const fx = loadFixture(name);
  const seen = new Set<number>();
  return fx.samples
    .filter((s) => s.volts != null && s.amps != null)
    .map((s) => ({ epoch_s: s.board_epoch_s, volts: s.volts!, amps: s.amps!, temp_c: s.temp_raw }))
    .filter((r) => (seen.has(r.epoch_s) ? false : (seen.add(r.epoch_s), true)))
    .sort((a, b) => a.epoch_s - b.epoch_s);
}

/** db rollupAndPrune's hourly summary of rows (the shape restedStart's ctx.hours takes). */
function hoursOfRows(rows: readonly RestLogRow[]): RestHour[] {
  const by = new Map<number, RestHour>();
  for (const r of rows) {
    const hr = Math.floor(r.epoch_s / 3600) * 3600;
    const x = by.get(hr) ?? { hour_s: hr, v_max: null, a_min: null, a_max: null, n: 0 };
    x.v_max = x.v_max == null ? r.volts : Math.max(x.v_max, r.volts!);
    x.a_min = x.a_min == null ? r.amps : Math.min(x.a_min, r.amps!);
    x.a_max = x.a_max == null ? r.amps : Math.max(x.a_max, r.amps!);
    x.n++;
    by.set(hr, x);
  }
  return [...by.values()];
}

describe.each(['441d644f733a_20260929_20261020', '441d644f7402_20260925_20261002'])('%s, every crank (in-sample regression pin)', (name) => {
  const fx = loadFixture(name);
  const rows = logOf(name);
  const cranks = fx.cranks.map((c) => ({ seq: c.seq, epochS: c.epochS, flags: c.flags, tempC: c.tempC }));
  const dated = cranks.filter((c) => c.epochS != null && Number.isFinite(c.epochS));

  test('restedStart over restLogRows equals restedStart over the whole log - with and without rollups, and with the log pruned', () => {
    expect(dated.length).toBeGreaterThanOrEqual(10);
    const classes = new Set<string>();
    // Pruned: the raw rows of the oldest third of the span dropped, their hours kept as rollups (the phone after 14 days).
    const cut = rows[Math.floor(rows.length / 3)].epoch_s;
    const pruned = rows.filter((r) => r.epoch_s >= cut);
    const prunedHours = hoursOfRows(rows.filter((r) => r.epoch_s < cut));
    for (const c of dated) {
      for (const [log, hours] of [[rows, []], [rows, hoursOfRows(rows)], [pruned, prunedHours]] as const) {
        const ctx = { cranks, hours, timeFaults: [] };
        const full = restedStart(c, log, ctx);
        expect([c.seq, restedStart(c, restLogRows(log, c.epochS), ctx)]).toEqual([c.seq, full]);
        classes.add(full);
      }
    }
    // The fixture exercises more than one verdict.
    expect(classes.size).toBeGreaterThanOrEqual(2);
  });

  test('preCrankTemp over preCrankTempRows equals preCrankTemp over the whole log', () => {
    let withRows = 0;
    for (const c of dated) {
      const full = preCrankTemp(rows, c.epochS!);
      expect([c.seq, preCrankTemp(preCrankTempRows(rows, c.epochS!), c.epochS!)]).toEqual([c.seq, full]);
      if (full.n > 0) withRows++;
    }
    expect(withRows).toBeGreaterThan(0);
  });

  test('frozenRunAround equals the d38b014 body on the +-24 h slice judge() hands it, at each crank and +-1 h', () => {
    let frozen = 0;
    for (const c of dated) {
      if (c.tempC == null || !Number.isFinite(c.tempC)) continue;
      for (const at of [c.epochS!, c.epochS! - 3600, c.epochS! + 3600, c.epochS! + 0.5]) {
        const slice = rows.filter((r) => r.epoch_s >= at - FROZEN_LOOK_S && r.epoch_s <= at + FROZEN_LOOK_S);
        const before = frozenRunAroundBefore(slice, at, c.tempC);
        expect([c.seq, at, frozenRunAround(slice, at, c.tempC)]).toEqual([c.seq, at, before]);
        if (before) frozen++;
      }
    }
    // 733a holds the 10-18 freeze (#85-95); 7402 none.
    if (name.startsWith('441d644f733a')) expect(frozen).toBeGreaterThan(0);
  });
});

describe('synthetic boundaries', () => {
  const T = 1_792_000_000;
  const row = (t: number, volts = 12.6, amps = -0.03): RestLogRow & { amps: number } => ({ epoch_s: t, volts, amps });
  const same = (rows: (RestLogRow & { amps: number })[], hours: RestHour[] = [], c = { seq: 1, epochS: T as number | null, flags: 0 }) => {
    const ctx = { cranks: [c], hours, timeFaults: [] };
    expect(restedStart(c, restLogRows(rows, c.epochS), ctx)).toBe(restedStart(c, rows, ctx));
    return restedStart(c, rows, ctx);
  };

  test('the last row at or before t - 8 h lies before the window\'s hour, behind a gap', () => {
    const a = T - REST_8H_S;
    const firstHour = Math.floor(a / 3600) * 3600;
    // An old row 3 h before the window's hour, then nothing until 30 min inside the window, then rows through
    // the crank: the full scan's "last row at or before t - 8 h" is the old row, and the gap after it says
    // 'unknown'. The slice must keep that row (the one just before the hour) or it would fall back to rollups.
    const rows = [row(firstHour - 3 * 3600), ...Array.from({ length: 460 }, (_, i) => row(a + 1800 + i * 60)).filter((r) => r.epoch_s < T)];
    expect(rows[rows.length - 1].epoch_s).toBeGreaterThanOrEqual(T - 120);
    expect(same(rows)).toBe('unknown');
    // With rollups that would say 'rested' if the raw rows did not reach across: the raw gap still decides.
    const hours = Array.from({ length: 10 }, (_, i) => ({ hour_s: firstHour + i * 3600, v_max: 12.6, a_min: -0.03, a_max: -0.03, n: 60 }));
    expect(same(rows, hours)).toBe('unknown');
    // And the same log without the old row: no row at or before t - 8 h, so the rollups decide ('rested').
    expect(same(rows.slice(1), hours)).toBe('rested');
  });

  test('a covered window, a restart in it, rows only after t, no rows, and a crank with no time', () => {
    const covered = Array.from({ length: 9 * 60 + 30 }, (_, i) => row(T - 9 * 3600 + i * 60));
    expect(same(covered)).toBe('rested');
    const restart = covered.map((r) => (r.epoch_s === T - 4 * 3600 ? row(r.epoch_s, 14.2, 20) : r));
    expect(same(restart)).toBe('restart');
    expect(same([row(T + 60), row(T + 120)])).toBe('unknown');
    expect(same([])).toBe('unknown');
    expect(same(covered, [], { seq: 1, epochS: null, flags: 0 })).toBe('unknown');
    expect(same(covered, [], { seq: 1, epochS: NaN, flags: 0 })).toBe('unknown');
  });

  test('frozenRunAround: unsorted input, duplicate epochs, ties, a crank before or after every row', () => {
    const at = T;
    const mk = (t: number, temp: number | null, volts = 14.2): TempRow => ({ epoch_s: t, temp_c: temp, volts });
    const run = Array.from({ length: 200 }, (_, i) => mk(at - 3 * 3600 + i * 60, 19.63));
    const cases: [TempRow[], number][] = [
      [run, at],
      [[...run].reverse(), at],
      [[mk(at - 30, 20), mk(at + 30, 19.63), ...run.filter((r) => Math.abs(r.epoch_s - at) > 60)], at],
      [[mk(at - 30, 19.63), mk(at - 30, 25), mk(at + 30, 25), ...run.filter((r) => Math.abs(r.epoch_s - at) > 60)], at],
      [[mk(at - 30, 25), mk(at - 30, 19.63), mk(at + 30, 25), ...run.filter((r) => Math.abs(r.epoch_s - at) > 60)], at],
      [run, at - 10 * 3600],
      [run, at + 10 * 3600],
      [[mk(at, null), ...run], at],
      [[], at],
    ];
    for (const [rows, t] of cases) {
      expect(frozenRunAround(rows, t, 19.63)).toEqual(frozenRunAroundBefore(rows, t, 19.63));
      expect(frozenRunAround(rows, t, 25)).toEqual(frozenRunAroundBefore(rows, t, 25));
    }
    expect(frozenRunAround(run, at, 19.63)).not.toBeNull();
  });
});
