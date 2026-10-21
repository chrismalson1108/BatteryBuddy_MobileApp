/**
 * SOH-5's rollup fallback (preCrankTempFromRollups, B3.3 review round 2) on 733a's real log.
 *
 * ⚠️ LABEL: IN-SAMPLE REGRESSION PIN (B3.3 review round 3). These are the numbers the rule's comment and the
 * B3.3 notes cite as evidence for judging the NEARER of the previous and the own hour against the same 15 °C
 * bar. They were read off this same fixture, so they show the rule does not refuse a crank this battery's
 * own gate admits; they are not a held-out accuracy figure, and one battery in one season says nothing about
 * a winter car.
 *
 * The rollups are built as rollupAndPrune builds them: every stored row with volts >= MIN_PLAUSIBLE_VOLTS,
 * AVG of the temperature as logged (temp_raw - the phone stores the reported value, stuck or not), COUNT(*)
 * rows per hour. The fixture's true clock is used for both the rows and the cranks, so they align.
 */
import { loadFixture } from '../test-support/backtest/load';
import { crankVerdicts } from '../test-support/backtest/sohBacktest';
import { preCrankTempFromRollups, TEMP_IMPLAUSIBLE_C } from '../src/domain/sohEstimation';
import { MIN_PLAUSIBLE_VOLTS } from '../src/domain/plausibility';
import { ROLLUP_PARKED_N } from '../src/domain/restClass';

const fx = loadFixture('441d644f733a_20260929_20261020');

function rollups(): { hour_s: number; temp_avg: number | null; n: number }[] {
  const by = new Map<number, { sum: number; nt: number; n: number }>();
  for (const s of fx.samples) {
    if (s.volts == null || !(s.volts >= MIN_PLAUSIBLE_VOLTS)) continue;
    const h = Math.floor(s.epoch_s / 3600) * 3600;
    const e = by.get(h) ?? { sum: 0, nt: 0, n: 0 };
    e.n++;
    if (s.temp_raw != null && Number.isFinite(s.temp_raw)) { e.sum += s.temp_raw; e.nt++; }
    by.set(h, e);
  }
  return [...by].map(([hour_s, e]) => ({ hour_s, temp_avg: e.nt ? e.sum / e.nt : null, n: e.n }));
}

describe('733a: the nearer-hour gap per crank (IN-SAMPLE REGRESSION PIN)', () => {
  const hours = rollups();
  const vs = crankVerdicts(fx).filter((v) => v.app.tempC != null && Number.isFinite(v.app.tempC));
  const gaps = vs.map((v) => {
    const r = preCrankTempFromRollups(hours, v.t, v.app.tempC!);
    return { seq: v.seq, gap: r.medianC == null ? null : Math.abs(v.app.tempC! - r.medianC), admitted: v.refusal == null, reason: v.refusal?.reason ?? null };
  });

  it('every one of the 94 cranks with a temperature is judged (both hours at the parked row count or more somewhere)', () => {
    expect(gaps).toHaveLength(94);
    expect(gaps.filter((g) => g.gap == null)).toEqual([]);
    expect(ROLLUP_PARKED_N.min).toBe(51);
  });

  it('largest gaps: #81 16.42 °C (refused first as dq-temperature, INTERLEAVED), then #48 12.42 and #4 11.54', () => {
    const top = gaps.slice().sort((a, b) => b.gap! - a.gap!).slice(0, 3).map((g) => [g.seq, +g.gap!.toFixed(2), g.reason]);
    expect(top).toEqual([[81, 16.42, 'dq-temperature'], [48, 12.42, null], [4, 11.54, 'dq-temperature']]);
    expect(vs.find((v) => v.seq === 81)!.app.dqKinds).toContain('INTERLEAVED');
    const rest = gaps.filter((g) => g.seq !== 81);
    expect(+Math.max(...rest.map((g) => g.gap!)).toFixed(2)).toBe(12.42);
  });

  it('no admitted crank is over the 15 °C bar on the rollups: the fallback would refuse none of the cranks the gate admits', () => {
    const admitted = gaps.filter((g) => g.admitted);
    expect(admitted).toHaveLength(67);
    expect(admitted.filter((g) => g.gap! > TEMP_IMPLAUSIBLE_C)).toEqual([]);
    expect(TEMP_IMPLAUSIBLE_C).toBe(15);
  });

  it('why the NEARER hour: the previous hour alone reaches 27.5 °C on a real heat soak (#54) and would refuse an admitted crank', () => {
    const prevOnly = vs.map((v) => {
      const h = Math.floor(v.t / 3600) * 3600 - 3600;
      const r = preCrankTempFromRollups(hours.filter((x) => x.hour_s === h), v.t, v.app.tempC!);
      return { seq: v.seq, gap: r.medianC == null ? null : Math.abs(v.app.tempC! - r.medianC), admitted: v.refusal == null };
    }).filter((g) => g.gap != null && g.admitted);
    const worst = prevOnly.slice().sort((a, b) => b.gap! - a.gap!)[0];
    expect([worst.seq, +worst.gap!.toFixed(1)]).toEqual([54, 27.5]);
    expect(worst.gap!).toBeGreaterThan(TEMP_IMPLAUSIBLE_C);
  });
});
