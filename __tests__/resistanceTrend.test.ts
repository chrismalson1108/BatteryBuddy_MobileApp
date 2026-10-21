/**
 * The resistance-over-time chart (history/[id].tsx) draws resistanceTrendPoints.
 * A crank without a valid resistance - board r_int null, 0, NaN or infinite,
 * the app's own dI < 20 A / dV <= 0 refusal, or no time - is LEFT OUT, never
 * drawn as 0. Belt and braces behind R_INT_NOT_MEASURED on the wire.
 */
import { resistanceTrendPoints } from '../src/domain/estimation';

// vRest - vMin = 4.2 V over 600 A = 7.000 mOhm unless overridden.
// B3.3 (SOH-14): the chart plots measurement-grade cranks as CDR R25, so each
// crank carries a temperature; at 25 °C the CDR factor is 1 and every value
// below is unchanged. A crank without one is refused (no-temperature).
const crank = (epochS: number | null, over: Record<string, unknown> = {}) => ({
  epochS, vRest: 12.6, vMin: 8.4, iPeak: -600, iAtVmin: -600, rInt: 0.007, flags: 0, tempC: 25, ...over,
}) as any;

describe('resistanceTrendPoints', () => {
  test('only valid cranks appear, oldest first, in milliohms', () => {
    const series = resistanceTrendPoints([
      crank(3000, { vMin: 8.1 }),                // valid: 4.5 V / 600 A = 7.5 mOhm
      crank(1500, { rInt: null }),               // board could not measure (sentinel / nulled stale row)
      crank(1000),                               // valid: 7.0 mOhm
      crank(2500, { rInt: 0 }),                  // legacy "0 ohm"
      crank(2600, { rInt: NaN }),                // non-finite
      crank(2700, { rInt: Infinity }),           // non-finite
      crank(2800, { rInt: -0.002 }),             // not a resistance
      crank(2850, { rInt: 0xffffffff / 1e6 }),   // the sentinel, divided by an old app
      crank(2900, { iPeak: -15, iAtVmin: -15 }), // dI < 20 A: not a real crank
      crank(3100, { vMin: 12.7 }),               // dV <= 0
      crank(3200, { vRest: Infinity }),          // app's own value non-finite
      crank(null),                               // no time
      crank(0),                                  // no time (pre-sync stamp)
      crank(2000, { vMin: 8.3, iAtVmin: -615 }), // valid: 4.3 V / 615 A
    ]);
    expect(series).toHaveLength(3);
    expect(series.map((p) => p.t)).toEqual([1000, 2000, 3000]);
    expect(series[0].v).toBeCloseTo(7.0, 9);
    expect(series[1].v).toBeCloseTo((4.3 / 615) * 1000, 9);
    expect(series[2].v).toBeCloseTo(7.5, 9);
    expect(series.every((p) => Number.isFinite(p.v) && p.v > 0)).toBe(true);
  });

  test('the 10-18 rail fault (#79-84): current INTO the battery at +1200 A is not a start', () => {
    // Real #79: i_at_vmin = +1200 A, v 12.65 -> 11.89 V, flags NO_START | CURRENT_CLIPPED.
    const rail = { vRest: 12.65, vMin: 11.89, iPeak: -0.4, iAtVmin: 1200, rInt: 0.000635 };
    expect(resistanceTrendPoints([crank(1, rail)])).toEqual([]);                          // positive current alone
    expect(resistanceTrendPoints([crank(1, { flags: 16 })])).toEqual([]);                 // NO_START
    expect(resistanceTrendPoints([crank(1, { flags: 1 })])).toEqual([]);                  // CURRENT_CLIPPED
    expect(resistanceTrendPoints([crank(1, { iAtVmin: undefined, iPeak: 600 })])).toEqual([]); // v1 record, wrong sign
    expect(resistanceTrendPoints([crank(1, { flags: 0x44 })])).toHaveLength(1);           // SAMPLES_LOST | TEMP_VALID still count
  });

  test('B3.3 (SOH-14): a crank the health gate refuses is not plotted - no temperature, too cold, below the gate', () => {
    expect(resistanceTrendPoints([crank(1, { tempC: null })])).toEqual([]);
    expect(resistanceTrendPoints([crank(1, { tempC: -2 })])).toEqual([]);
    expect(resistanceTrendPoints([crank(1, { vRest: 12.05, vMin: 7.85 })])).toEqual([]);
    expect(resistanceTrendPoints([crank(1, { flags: 8 })])).toEqual([]);                  // REST_UNCERTAIN
    const [p] = resistanceTrendPoints([crank(1, { tempC: 10 })]);
    expect(p.u).toBeGreaterThan(0);                                                        // cold-curve width below 21 °C
  });

  test('a history of nothing but invalid cranks draws nothing, not a line at 0', () => {
    expect(resistanceTrendPoints([crank(1, { rInt: null }), crank(2, { rInt: 0 }), crank(3, { iPeak: -5, iAtVmin: -5 })])).toEqual([]);
  });
});

describe('a stored crank row reads r_int through measuredRInt', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { rowToCrank } = require('../src/db');
  const row = (r_int: number | null) => ({
    seq: 1, uptime_ms: 0, epoch_s: 1000, v_rest: 12.6, v_min: 8.4, i_peak: -600, duration_ms: 900, r_int,
    cca_est: 0, temp_c: 20, sample_count: 0, flags: 0, bucket_ms: null, pre_points: null, v_max: null, i_max: null,
    i_at_vmin: null, t_vmin_ms: null, t_ipeak_ms: null, t_recover_ms: null, t_catch_ms: null,
  });
  test.each([[null], [0], [0xffffffff / 1e6]])('r_int %p -> null', (v) => {
    expect(rowToCrank(row(v)).rInt).toBeNull();
  });
  test('a real reading survives', () => {
    expect(rowToCrank(row(0.0071)).rInt).toBe(0.0071);
  });
});

describe('internalResistance: a start draws current OUT of the battery', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { internalResistance, notAStart, NOT_A_START_TEXT } = require('../src/domain/estimation');
  test('the real #79 (+1200 A into the battery) has no resistance, and says why', () => {
    const c79 = { vRest: 12.654882, vMin: 11.800864, iPeak: -0.39711, iAtVmin: 1200.000122 };
    expect(internalResistance(c79)).toBeNull();
    expect(notAStart(c79)).toBe(true);
    expect(NOT_A_START_TEXT).toContain('into the battery');
  });
  test('a real start is unchanged: dV / dI with dI the discharge current', () => {
    const real = { vRest: 12.62, vMin: 8.3, iPeak: -830, iAtVmin: -830 };
    expect(internalResistance(real)).toBeCloseTo(4.32 / 830, 12);
    expect(notAStart(real)).toBe(false);
    // contract v1 (no iAtVmin): the sign of iPeak decides.
    expect(internalResistance({ vRest: 12.6, vMin: 8.4, iPeak: -600 })).toBeCloseTo(4.2 / 600, 12);
    expect(internalResistance({ vRest: 12.6, vMin: 8.4, iPeak: 600 })).toBeNull();
  });
});

describe('notAStart: positive current only, never a missing one', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { notAStart } = require('../src/domain/estimation');
  test('a pre-sign-fix record (no current recorded: 0 / null on the wire) is not called a fault', () => {
    expect(notAStart({ iPeak: 0, iAtVmin: null, flags: 0x20 })).toBe(false);
    expect(notAStart({ iPeak: 0, iAtVmin: null, flags: 0 })).toBe(false);
    expect(notAStart({ iPeak: NaN })).toBe(false);
    expect(notAStart({ iPeak: -0.4, iAtVmin: 1200, flags: 95 })).toBe(true);
    expect(notAStart({ iPeak: 1200, iAtVmin: 1200, flags: 0x20 })).toBe(false);   // pre-sign-fix sign is not evidence
  });
});
