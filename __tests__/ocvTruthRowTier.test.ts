/**
 * The 12-hour truth rows are never Confirmed (plan B4.2, orchestrator audit of
 * B3.1: the raw 12-hour row was qualified Confirmed on 12 of 12 of 733a's
 * rests when the voltage is calibrated, though its own basis says it is not
 * the settled OCV - the voltage is still falling 5-17 mV/h at 12 h).
 *
 * methodsRest.qualifyOcvRow now gives both truth rows the caps readingCaps
 * gives any reading at a 12-hour clock: `rest-under-24h` and the unresolved
 * beyond-12 h term's `unresolved-term`. Good at best. The real-data block is
 * an IN-SAMPLE REGRESSION PIN (733a, the 13 primary rests reaching 12 h, the
 * app's points), not accuracy evidence.
 */
import { qualifyOcvRow } from '../src/domain/methodsRest';
import { ocvEstimates, restPointsFrom, type OcvEstimate } from '../src/domain/ocvFit';
import { loadFixture } from '../test-support/backtest/load';
import { primaryRestsReaching } from '../test-support/backtest/rests';

const truth = (volts: number | null, space: 'raw' | '25c'): OcvEstimate => ({
  id: space === 'raw' ? 'measured-12h' : 'measured-12h-25c', label: 'x', basis: 'x', caveat: 'x', volts,
  space, role: 'truth', refusal: null,
} as unknown as OcvEstimate);

describe('the 12-hour truth row is Good at best', () => {
  it('synthetic: calibrated, 25 °C - Good, with rest-under-24h and unresolved-term; uncalibrated stays Good at best', () => {
    for (const cal of [true, false]) {
      for (const space of ['raw', '25c'] as const) {
        const q = qualifyOcvRow(truth(12.6, space), 13 * 60, { voltsCalibrated: cal });
        expect([space, cal, q.tier === 'confirmed']).toEqual([space, cal, false]);
        expect(q.caps).toEqual(expect.arrayContaining(['rest-under-24h', 'unresolved-term']));
        // The range is still the voltage gain alone (plus the 25 °C tempco when it has a span): caps only.
        expect(q.terms.some((t) => t.id === 'relax-beyond-12h')).toBe(false);
      }
    }
    expect(qualifyOcvRow(truth(12.6, 'raw'), 13 * 60, { voltsCalibrated: true }).tier).toBe('good');
  });

  it('a method row is untouched (the CDR row keeps its own caps, no rest-under-24h)', () => {
    const cdr = { ...truth(12.6, 'raw'), id: 'cdr-aitken-raw', role: 'method' } as OcvEstimate;
    const q = qualifyOcvRow(cdr, 13 * 60, { voltsCalibrated: true });
    expect(q.caps).not.toContain('rest-under-24h');
    expect(q.caps).toContain('single-observation');
  });

  it('733a (IN-SAMPLE REGRESSION PIN): the raw truth row is Good on all 12 rests it answers when calibrated (was Confirmed on 12 of 12)', () => {
    const fx = loadFixture('441d644f733a_20260929_20261020');
    const tally: Record<string, Record<string, number>> = {};
    for (const r of primaryRestsReaching(fx, 12)) {
      const stop = r.engineStopS!;
      const all = r.rows.map((x) => ({ epoch_s: x.epoch_s, volts: x.volts, temp_c: x.temp_c, amps: Number.isFinite(x.amps) ? x.amps : null }));
      const bad = new Set(r.rows.filter((x) => x.tempValidC == null).map((x) => x.epoch_s));
      const pts = restPointsFrom(all.filter((x) => x.epoch_s <= stop + 13 * 3600), stop, {
        stopObserved: r.rest?.engineOff ?? false, stopGapS: r.rest?.stopGapS ?? null, judgeRows: all, tempInvalidAt: (e) => bad.has(e),
      });
      const dataMin = Math.max(...pts.map((p) => p.t));
      for (const e of ocvEstimates(pts)) {
        if (e.role !== 'truth' || e.volts == null) continue;
        for (const cal of [false, true]) {
          const q = qualifyOcvRow(e, dataMin, { voltsCalibrated: cal });
          const k = `${e.id}${cal ? ' (calibrated)' : ''}`;
          (tally[k] ??= {})[q.tier] = (tally[k][q.tier] ?? 0) + 1;
          expect([r.idx, e.id, cal, q.tier]).not.toEqual([r.idx, e.id, cal, 'confirmed']);
        }
      }
    }
    // Before (B3.1, note ocv.rowTiers): 'measured-12h (calibrated)' confirmed 12. The other three cells are
    // unchanged by this cap: the uncalibrated gain (±0.5 %) already made them Estimated, and the 25 °C row's
    // tempco term already kept it from Confirmed.
    expect(tally).toEqual({
      'measured-12h': { estimated: 12 },
      'measured-12h (calibrated)': { good: 12 },
      'measured-12h-25c': { estimated: 10 },
      'measured-12h-25c (calibrated)': { good: 7, estimated: 3 },
    });
  }, 120000);
});
