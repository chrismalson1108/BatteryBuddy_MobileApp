/**
 * The 12-hour truth (plan B3.1, OCV-3; amendment C20): one definition for the
 * comparison panel and the backtest harness.
 *
 * measured12h(rest, corrected): the median of the quiet readings within 5 min
 * of 12 h after the engine stopped; refused for a load or engine row in
 * [12 h - 35 min, 12 h + 5 min], fewer than 3 quiet readings, or a rest that
 * does not reach 12 h 5 min; at 25 °C only when every reading used has a
 * measured temperature. Two rows replace the old one ('measured-12h' raw and
 * 'measured-12h-25c'), and a method is only compared with the truth in its
 * own space (truthFor).
 *
 * ⚠️ LABELS. Every real-data number here is an IN-SAMPLE REGRESSION PIN: the
 * truth's rules (the 5-minute window, the 35-minute quiet-before rule) were
 * chosen by people who had seen these rests. None of it is accuracy evidence.
 */
import FIX from './fixtures/ocvEmaRests_733a.json';
import LINK from './fixtures/rests_2026-10-02.json';
import {
  MEASURED_12H_BASIS, OCV_TRUTH_HALF_WINDOW_MIN, OCV_TRUTH_MIN_ROWS, OCV_TRUTH_QUIET_BEFORE_MIN, at25C, currentRest,
  measured12h, ocvEstimates, restPointsFrom, truthFor, type RestPoint,
  OCV_STOP_OBSERVED_MAX_GAP_S,
} from '../src/domain/ocvFit';
import { LOG_GAP_S } from '../src/domain/restClock';
import { buildRests, type BoardOcv, type BoardRead, type RestLogRow, type StoredOcv } from '../src/domain/restReadings';
import { loadFixture } from '../test-support/backtest/load';
import { primaryRestsReaching } from '../test-support/backtest/rests';
import { truthWindow, v12Truth, v12TruthDetail } from '../test-support/backtest/truth';

type Fixture = { rests: { endsCrankSeq: number; log: [number, number, number, number | null][] }[] };

/** The overnight rest of an ocvEmaRests fixture entry, through the app's own buildRests (as ocvEma.test.ts does). */
function restOf(seq: number) {
  const f = (FIX as unknown as Fixture).rests.find((r) => r.endsCrankSeq === seq)!;
  const log: RestLogRow[] = f.log.map(([epoch_s, volts, amps, temp_c]) => ({ epoch_s, volts, amps, temp_c }));
  const rests = buildRests({ log, board: [], stored: [] });
  return rests.reduce((a, b) => (b.rows.length > a.rows.length ? b : a));
}

/** A synthetic rest: 60 s rows from the stop to `endMin`, a slow linear fall, 20 °C. */
function synth(o: { loadAtMin?: number[]; everyS?: number; endMin?: number; nullTempAt?: (min: number) => boolean } = {}): RestPoint[] {
  const out: RestPoint[] = [];
  const every = o.everyS ?? 60;
  for (let s = 0; s <= (o.endMin ?? 780) * 60; s += every) {
    const t = s / 60;
    out.push({
      t, volts: 12.7 - 0.0001 * t, amps: (o.loadAtMin ?? []).includes(t) ? -1.0 : -0.03,
      tempC: o.nullTempAt?.(t) ? null : 20,
    });
  }
  return out;
}

describe('the window is the harness\'s (C20: one shared constant set)', () => {
  it('5 min half-window, 30 min quiet before, 3 rows, at 720 min', () => {
    expect([OCV_TRUTH_HALF_WINDOW_MIN, OCV_TRUTH_QUIET_BEFORE_MIN, OCV_TRUTH_MIN_ROWS]).toEqual([5, 30, 3]);
    expect(truthWindow()).toEqual({ targetS: 43200, halfS: 300, quietBeforeS: 1800, minRows: 3 });
  });
});

describe('synthetic refusals (plan B3.1)', () => {
  it('the median of the quiet readings within 5 min of 12 h', () => {
    const m = measured12h(synth(), false);
    expect(m.refusal).toBeNull();
    expect(m.n).toBe(11);
    expect(m.volts!).toBeCloseTo(12.7 - 0.072, 9);
    expect(measured12h(synth(), true).volts!).toBeCloseTo(12.628 - 0.0013 * (20 - 25), 9);
  });

  it('a load at 11 h 40 min refuses it (load-near-12h); the boundary is exactly 12 h - 35 min and 12 h + 5 min', () => {
    expect(measured12h(synth({ loadAtMin: [700] }), false).refusal).toBe('load-near-12h');
    expect(measured12h(synth({ loadAtMin: [685] }), false).refusal).toBe('load-near-12h');
    expect(measured12h(synth({ loadAtMin: [684] }), false).refusal).toBeNull();
    expect(measured12h(synth({ loadAtMin: [725] }), false).refusal).toBe('load-near-12h');
    expect(measured12h(synth({ loadAtMin: [726] }), false).refusal).toBeNull();
    // An engine row (>= 13.2 V) in the span refuses it too.
    const eng = synth().map((p) => (p.t === 710 ? { ...p, volts: 13.6 } : p));
    expect(measured12h(eng, false).refusal).toBe('load-near-12h');
  });

  it('2 rows in the window refuse it (too-few-rows); 3 answer', () => {
    // Rows every 300 s land at 715 / 720 / 725 min; every 400 s, only 2 fall within 5 min of 720.
    expect(measured12h(synth({ everyS: 300 }), false)).toMatchObject({ refusal: null, n: 3 });
    expect(measured12h(synth({ everyS: 400 }), false).refusal).toBe('too-few-rows');
  });

  it('a rest that has not reached 12 h 5 min has no truth yet', () => {
    expect(measured12h(synth({ endMin: 600 }), false).refusal).toBe('too-early');
    expect(measured12h(synth({ endMin: 724 }), false).refusal).toBe('rest-ends-in-window');
    expect(ocvEstimates(synth({ endMin: 600 })).find((e) => e.id === 'measured-12h')!.refusal).toBeNull();
    // Between 12:00 and 12:05 a rest still being recorded is not refused, only not yet available; a rest that
    // ENDED there is refused (B3.1 review note).
    const truthRow = (o: { ongoing?: boolean }) => ocvEstimates(synth({ endMin: 724 }), o).find((e) => e.id === 'measured-12h')!;
    expect(truthRow({ ongoing: true })).toMatchObject({ volts: null, refusal: null });
    expect(truthRow({})).toMatchObject({ volts: null, refusal: 'rest-ends-in-window' });
  });

  it('11 % of the readings without a temperature refuses the 25 °C rows; the raw rows still answer', () => {
    // Every 9th row has no temperature: 11.1 % of every window and of the fit set.
    const p = synth({ nullTempAt: (t) => Math.round(t) % 9 === 0 });
    const window = p.filter((x) => Math.abs(x.t - 720) <= 5);
    expect(window.some((x) => x.tempC == null)).toBe(true);
    const est = ocvEstimates(p);
    const by = (id: string) => est.find((e) => e.id === id)!;
    expect(by('measured-12h').volts).not.toBeNull();
    expect(by('measured-12h-25c')).toMatchObject({ volts: null, refusal: 'temperature-invalid' });
    expect(by('cdr-aitken-25c').cdr!.refusal).toBe('temperature-invalid');
    for (const id of ['power-25c', 'stretched-25c', 'exp-25c']) {
      expect([id, by(id).volts, by(id).refusal]).toEqual([id, null, 'temperature-invalid']);
      expect(by(id).caveat).toMatch(/^Not computed: more than 10 % of its readings have no measured temperature/);
    }
    // The raw CDR row never looks at the temperature.
    expect(by('cdr-aitken-raw').cdr!.refusal).not.toBe('temperature-invalid');
  });

  it('at25C has no value for a missing or invalid temperature (never the raw volts called 25 °C)', () => {
    expect(at25C({ volts: 12.6, tempC: null })).toBeNull();
    expect(at25C({ volts: 12.6, tempC: 30, tempValid: false })).toBeNull();
    expect(at25C({ volts: 12.6, tempC: 30 })!).toBeCloseTo(12.6 - 0.0013 * 5, 12);
  });
});

describe('no method is scored across spaces (truthFor)', () => {
  it('each method row pairs only with the truth row in its own space', () => {
    const est = ocvEstimates(synth());
    for (const e of est.filter((x) => x.role === 'method')) {
      const t = truthFor(est, e)!;
      expect([e.id, t.role, t.space]).toEqual([e.id, 'truth', e.space]);
    }
    expect(truthFor(est, est.find((e) => e.id === 'cdr-aitken-raw')!)!.id).toBe('measured-12h');
    expect(truthFor(est, est.find((e) => e.id === 'power-25c')!)!.id).toBe('measured-12h-25c');
    expect(truthFor(est, est.find((e) => e.id === 'measured-12h')!)).toBeNull();
    // Both truth rows describe themselves the same way, and neither claims to be the settled OCV.
    for (const id of ['measured-12h', 'measured-12h-25c']) {
      const t = est.find((e) => e.id === id)!;
      expect(t.basis).toBe(MEASURED_12H_BASIS);
      expect(t.basis).toContain('Not the settled OCV');
    }
  });
});

describe('real rests, ocvEmaRests_733a (IN-SAMPLE REGRESSION PINS)', () => {
  const truthOf = (seq: number) => {
    const r = restOf(seq);
    const p = restPointsFrom(r.rows, r.startS);
    return { raw: measured12h(p, false), c25: measured12h(p, true), est: ocvEstimates(p) };
  };

  it('#40 12.637 V, #57 12.587 V, #89 12.610 V raw (each ± 0.5 mV); the panel row is that value', () => {
    const want: Record<number, number> = { 40: 12.637, 57: 12.587, 89: 12.610 };
    for (const [seq, v] of Object.entries(want)) {
      const t = truthOf(Number(seq));
      expect([seq, Math.abs(t.raw.volts! - v) <= 0.0005]).toEqual([seq, true]);
      expect(t.est.find((e) => e.id === 'measured-12h')!.volts).toBe(t.raw.volts);
    }
  });

  it('#89 at 25 °C is refused (temperature-invalid): its sensor is frozen at 19.625 °C, and the log alone says so', () => {
    const t = truthOf(89);
    expect(t.c25).toEqual({ volts: null, n: 0, refusal: 'temperature-invalid' });
    expect(t.est.find((e) => e.id === 'measured-12h-25c')).toMatchObject({ volts: null, refusal: 'temperature-invalid' });
    // #40 and #57 have measured temperatures, so their 25 °C truth answers.
    expect(truthOf(40).c25.volts).not.toBeNull();
    expect(truthOf(57).c25.volts).not.toBeNull();
  });
});

describe('the 13 primary 12-hour rests of the backtest fixture (IN-SAMPLE REGRESSION PINS)', () => {
  const fx = loadFixture('441d644f733a_20260929_20261020');
  const p12 = primaryRestsReaching(fx, 12);
  /** analysis2/dataset rests.json horizons['12h'].v: the ±300 s quiet median with no quiet-before rule. */
  const DATASET_V12: Record<number, number> = {
    33: 12.552, 45: 12.569, 50: 12.637, 55: 12.557, 63: 12.592, 68: 12.587, 71: 12.565, 73: 12.688, 78: 12.618, 82: 12.61,
    91: 12.578, 95: 12.61, 102: 12.623,
  };
  const pts = (r: (typeof p12)[number]) => r.rows.filter((x) => x.epoch_s <= r.engineStopS! + 13 * 3600).map((x) => ({
    t: (x.epoch_s - r.engineStopS!) / 60, volts: x.volts, tempC: x.tempValidC,
    amps: Number.isFinite(x.amps) ? x.amps : null, tempValid: x.tempValidC != null,
  }));

  it('the raw truth equals the dataset\'s v_at(stop + 12 h) to 0.5 mV on 12 of 13; #91 is refused by C20 (a 0.5 A wake at 11.55 h)', () => {
    expect(p12.map((r) => r.idx)).toEqual([33, 45, 50, 55, 63, 68, 71, 73, 78, 82, 91, 95, 102]);
    for (const r of p12) {
      const m = measured12h(pts(r), false);
      if (r.idx === 91) {
        expect(m.refusal).toBe('load-near-12h');
        continue;
      }
      expect([r.idx, Math.abs(m.volts! - DATASET_V12[r.idx]) <= 0.0005]).toEqual([r.idx, true]);
    }
  });

  it('C20: the app truth and the harness truth are equal on every rest, raw and at 25 °C, and refused together', () => {
    for (const r of p12) {
      const h = v12TruthDetail(r);
      const a = measured12h(pts(r), false);
      const a25 = measured12h(pts(r), true);
      if (h.truth == null) {
        expect([r.idx, a.volts, a.refusal]).toEqual([r.idx, null, h.refusal]);
        continue;
      }
      expect([r.idx, Math.abs(a.volts! - h.truth.volts) < 1e-9]).toEqual([r.idx, true]);
      if (h.truth.volts25 == null) expect([r.idx, a25.refusal]).toEqual([r.idx, 'temperature-invalid']);
      else expect([r.idx, Math.abs(a25.volts! - h.truth.volts25) < 1e-9]).toEqual([r.idx, true]);
    }
    // 12 raw truths, 10 at 25 °C (#95 and #102 have no measured temperature; #91 is refused for the load).
    expect(p12.filter((r) => v12Truth(r) != null).length).toBe(12);
    expect(p12.filter((r) => measured12h(pts(r), true).volts != null).map((r) => r.idx)).toEqual([33, 45, 50, 55, 63, 68, 71, 73, 78, 82]);
  });
});

describe('the vehicle and rest screens produce identical estimates for one rest (restLinkWindow fixture)', () => {
  type Board = { log: number[][]; board: BoardOcv[]; stored: StoredOcv[]; reads: BoardRead[] };
  const rowsOf = (l: number[][]): RestLogRow[] => l.map(([e, v, a, t]) => ({ epoch_s: e, volts: v, amps: a, temp_c: t }));

  it.each(['lukesmobile', 'falcon'])('%s: the newest long rest, through currentRest (vehicle) and restPointsFrom (rest screen)', (name) => {
    const b = (LINK as unknown as Record<string, Board>)[name];
    const log = rowsOf(b.log);
    const rests = buildRests({ log, board: b.board, stored: b.stored, reads: b.reads })
      .filter((r) => r.hasLog && r.engineOff && r.rows.length >= 100);
    expect(rests.length).toBeGreaterThan(0);
    for (const rest of rests) {
      // The vehicle screen sees the log as it stood at the end of this rest: its current rest is this one.
      const upTo = log.filter((x) => x.epoch_s <= rest.rows[rest.rows.length - 1].epoch_s);
      const vehicle = ocvEstimates(currentRest(upTo));
      // rest/[id].tsx: the rest's rows from its start, the stop observed when the rest says so (engineOff).
      const restScreen = ocvEstimates(restPointsFrom(rest.rows, rest.startS, { stopObserved: rest.engineOff, stopGapS: rest.stopGapS ?? null }));
      expect(vehicle.map((e) => [e.id, e.volts, e.cdr?.refusal ?? null]))
        .toEqual(restScreen.map((e) => [e.id, e.volts, e.cdr?.refusal ?? null]));
    }
  });

  it('Lukesmobile 10-02: the CDR rows answer again (12.6258 V raw, 12.5998 V at 25 °C) - the car\'s shutdown draw is not a wake (B3.1 review round 1, finding 1; IN-SAMPLE REGRESSION PIN)', () => {
    const b = (LINK as unknown as Record<string, Board>).lukesmobile;
    const log = rowsOf(b.log);
    const rests = buildRests({ log, board: b.board, stored: b.stored, reads: b.reads })
      .filter((r) => r.hasLog && r.engineOff && r.rows.length >= 100);
    const rest = rests.find((r) => new Date(r.startS * 1000).toISOString().startsWith('2026-10-02'))!;
    const pts = restPointsFrom(rest.rows, rest.startS, { stopObserved: rest.engineOff, stopGapS: rest.stopGapS ?? null });
    const est = ocvEstimates(pts);
    const raw = est.find((e) => e.id === 'cdr-aitken-raw')!;
    const c25 = est.find((e) => e.id === 'cdr-aitken-25c')!;
    expect(raw.volts!).toBeCloseTo(12.6258, 4);
    expect(c25.volts!).toBeCloseTo(12.5998, 4);
    // The draw at the stop is marked as the shutdown and nothing else is; with the stop unknown, the literal rule
    // leaves nothing of the first window and both rows refuse 'load-excluded' - never 'missing'.
    expect(pts.some((p) => p.shutdown)).toBe(true);
    const unknown = ocvEstimates(restPointsFrom(rest.rows, rest.startS));
    expect(unknown.find((e) => e.id === 'cdr-aitken-raw')!.cdr!.refusal).toBe('load-excluded');
    expect(unknown.find((e) => e.id === 'cdr-aitken-25c')!.cdr!.refusal).toBe('load-excluded');
  });
});

describe('B3.1 fix: the observed-stop rule is restReadings\' engineOff rule', () => {
  it('OCV_STOP_OBSERVED_MAX_GAP_S equals restClock.LOG_GAP_S (written out in ocvFit because restClock imports it)', () => {
    expect(OCV_STOP_OBSERVED_MAX_GAP_S).toBe(LOG_GAP_S);
  });
});
