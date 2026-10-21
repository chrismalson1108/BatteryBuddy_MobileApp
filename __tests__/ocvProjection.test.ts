/**
 * The 6-hour projection of the 12-hour voltage (plan B3.1, OCV-2; amendments
 * C19 and C36).
 *
 * ⚠️ LABELS. Every real-data number here is an IN-SAMPLE REGRESSION PIN: the
 * 6 h horizon, the 60-minute window, the 90-minute age guard and the pause
 * position were chosen on the same 10 rests (disclosed in ocvProjection.ts).
 * The prequential results are the projection judging each rest only on the
 * rests before it - that is how the app runs, but with 1 accepted rest it is
 * not accuracy evidence. Synthetic rows are labelled synthetic,
 * model-conditional.
 */
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import FIX from './fixtures/ocvEmaRests_733a.json';
import LOCK from './fixtures/guardRatchet.lock.json';
import { KNOWN_ANNOTATIONS, knownAnnotationRow } from '../src/domain/dataQuality';
import { restVoltageMethods } from '../src/domain/methods';
import {
  CHI2_025, PROJECTION_AT_S, PROJECTION_BAND_FLOOR_V, PROJECTION_K_S, PROJECTION_MAX_LOG_GAP_S, PROJECTION_MAX_STOP_GAP_S,
  PROJECTION_MIN_RUN_S, PROJECTION_NB_DS_V_PER_H, PROJECTION_NB_DT_C, PROJECTION_NB_DV, PROJECTION_NB_MIN,
  PROJECTION_PAUSE_GUARD_S, PROJECTION_PAUSE_START_MAX_S, PROJECTION_RAIL_A, PROJECTION_SHOW_FORMULA_ON,
  PROJECTION_SLOPE_SANE_V_PER_H, PROJECTION_WINDOW_S, chi2UpperFactor, projection12h, projectionInputs,
  outsideNeighbourSpan, projectionsForRests, qualifiedProjection, restV12, type EarlierRest, type Projection12h, type ProjectionInputs,
  type ProjectionRest,
} from '../src/domain/ocvProjection';
import { buildRests, type RestLogRow } from '../src/domain/restReadings';
import { MethodComparison } from '../src/ui/MethodComparison';
import { loadFixture } from '../test-support/backtest/load';
import { restsOf, type HarnessRest } from '../test-support/backtest/rests';
import { v12Truth } from '../test-support/backtest/truth';
import { asFixture, makeTwin733a } from '../test-support/synth/scenario';

const D733 = '441d644f733a';

/* ------------------------------------------------------------ helpers */

type Fixture = { rests: { endsCrankSeq: number; log: [number, number, number, number | null][] }[] };
/** The overnight rest of an ocvEmaRests fixture entry, through the app's own buildRests (board clock, temperature as logged). */
function emaRest(seq: number) {
  const f = (FIX as unknown as Fixture).rests.find((r) => r.endsCrankSeq === seq)!;
  const log: RestLogRow[] = f.log.map(([epoch_s, volts, amps, temp_c]) => ({ epoch_s, volts, amps, temp_c }));
  return buildRests({ log, board: [], stored: [] }).reduce((a, b) => (b.rows.length > a.rows.length ? b : a));
}

/** A harness rest as the projection takes it: true clock, the temperature as logged (temp_raw), so the frozen-run rules judge it. */
function asProjRest(r: HarnessRest, fxRows?: Map<number, number | null>): ProjectionRest {
  return {
    startS: r.startS, engineOff: r.engineStopS != null, stopGapS: r.stopGapS,
    rows: r.rows.map((x) => ({ epoch_s: x.epoch_s, volts: x.volts, amps: x.amps, temp_c: fxRows ? fxRows.get(x.epoch_s) ?? null : x.tempValidC })),
  };
}

const fx = loadFixture('441d644f733a_20260929_20261020');
/** The logged (raw) temperature by row time: what the board sent, a frozen 19.625 °C included. */
const rawTemp = new Map(fx.samples.map((s) => [s.epoch_s, s.temp_raw ?? null] as const));
const ALL = restsOf(fx);
const ANNS = KNOWN_ANNOTATIONS.filter((a) => a.device_id === D733).map((a) => knownAnnotationRow(a, 1792600000));
const PROJ_RESTS = ALL.map((r) => asProjRest(r, rawTemp));
const PROJS = projectionsForRests(PROJ_RESTS, { annotations: ANNS, deviceId: D733 });
const P13 = [33, 45, 50, 55, 63, 68, 71, 73, 78, 82, 91, 95, 102];
const byIdx = (idx: number) => ({ rest: ALL[idx], proj: PROJS[idx] });
/**
 * #82's own T6 / S60 / EMA6 (40.69 °C, -15.4 mV/h, 12.6863 V) against the range its 5 neighbours span
 * (37.69-43.38 °C, -18.4..-13.0 mV/h, 12.6689-12.6916 V): inside. IN-SAMPLE REGRESSION PIN.
 */
const OUTSIDE_82 = false;

/* ------------------------------------------------------------ constants */

describe('constants (ratchet-pinned; plan B3.1 table)', () => {
  it('match the plan', () => {
    expect([PROJECTION_AT_S, PROJECTION_WINDOW_S, PROJECTION_K_S, PROJECTION_MIN_RUN_S]).toEqual([21600, 3600, 21600, 5400]);
    expect([PROJECTION_MAX_STOP_GAP_S, PROJECTION_MAX_LOG_GAP_S, PROJECTION_RAIL_A]).toEqual([30, 300, 1000]);
    expect([PROJECTION_PAUSE_START_MAX_S, PROJECTION_PAUSE_GUARD_S]).toEqual([300, 1800]);
    expect(PROJECTION_SLOPE_SANE_V_PER_H).toEqual([-0.030, -0.005]);
    expect([PROJECTION_NB_MIN, PROJECTION_NB_DT_C, PROJECTION_NB_DS_V_PER_H, PROJECTION_NB_DV, PROJECTION_BAND_FLOOR_V])
      .toEqual([5, 5, 0.004, 0.040, 0.023]);
    expect(CHI2_025).toEqual({ 5: 0.831, 6: 1.237, 7: 1.690, 8: 2.180, 9: 2.700, 10: 3.247, 12: 4.404, 15: 6.262, 20: 9.591, 30: 16.791 });
    // C19: the formula is shown for refusals 7 and 8 only.
    expect(PROJECTION_SHOW_FORMULA_ON).toEqual(['temp-invalid', 'too-few-comparable', 'comparable-outside-band']);
  });

  it('the chi-square factor: sqrt(n/q), linear in q between keys, the last key\'s factor beyond, Infinity below 5', () => {
    expect(chi2UpperFactor(5)).toBeCloseTo(Math.sqrt(5 / 0.831), 12);
    expect(chi2UpperFactor(11)).toBeCloseTo(Math.sqrt(11 / ((3.247 + 4.404) / 2)), 12);
    expect(chi2UpperFactor(40)).toBeCloseTo(Math.sqrt(30 / 16.791), 12);
    expect(chi2UpperFactor(4)).toBe(Infinity);
  });

  it('every constant is in the guard ratchet', () => {
    const ids = new Set((LOCK as unknown as { entries: { id: string; addedBy?: string }[] }).entries.filter((e) => e.addedBy === 'B3.1').map((e) => e.id));
    for (const id of ['proj.atS', 'proj.windowS', 'proj.kS', 'proj.minRunS', 'proj.maxStopGapS', 'proj.maxLogGapS', 'proj.railA',
      'proj.pauseGuardS', 'proj.pauseStartMaxS', 'proj.slopeSane.lo', 'proj.slopeSane.hi', 'proj.nbMin', 'proj.nbDtC',
      'proj.nbDsVPerH', 'proj.nbDv', 'proj.bandFloorV', 'proj.chi2', 'proj.showFormulaOn']) expect(ids.has(id) ? id : `missing ${id}`).toBe(id);
  });
});

/* ------------------------------------------------------------ regression pins */

describe('OCV-2 regression pins on the real fixture (IN-SAMPLE)', () => {
  it('crank #40: formulaVolts 12.62898, EMA(6 h) 12.70097, S60 -0.01200 V/h, T6 33.63 °C, start-pause; measured 12.637', () => {
    const r = emaRest(40);
    const p = projectionInputs(r);
    expect(p.refusal).toBeNull();
    expect(p.formulaVolts!).toBeCloseTo(12.62898, 4);
    expect(p.emaAtH!).toBeCloseTo(12.70097, 4);
    expect(p.slopeVPerH!).toBeCloseTo(-0.01200, 4);
    expect(p.tempAtH!).toBeCloseTo(33.63, 1);
    expect(p.disturbanceClass).toBe('start-pause');
    expect(restV12(r)!).toBeCloseTo(12.637, 3);
  });

  it('crank #57: 12.58857, S60 -0.01717 V/h, T6 43.38 °C; measured 12.587', () => {
    const r = emaRest(57);
    const p = projectionInputs(r);
    expect(p.refusal).toBeNull();
    expect(p.formulaVolts!).toBeCloseTo(12.58857, 4);
    expect(p.slopeVPerH!).toBeCloseTo(-0.01717, 4);
    expect(p.tempAtH!).toBeCloseTo(43.38, 1);
    expect(restV12(r)!).toBeCloseTo(12.587, 3);
  });

  it('crank #89: window-broken (a 649 s wake restarted the EMA at +5.18 h); no value, no formula', () => {
    const p = projectionInputs(emaRest(89));
    expect(p).toMatchObject({ refusal: 'window-broken', formulaVolts: null });
    expect(restV12(emaRest(89))!).toBeCloseTo(12.610, 3);
  });

  it('#102: temp-invalid (the frozen sensor), formulaVolts 12.61554 against a measured 12.623', () => {
    const { rest, proj } = byIdx(102);
    expect(proj.refusal).toBe('temp-invalid');
    expect(proj.volts).toBeNull();
    expect(proj.formulaVolts!).toBeCloseTo(12.61554, 4);
    expect(v12Truth(rest)!.volts).toBeCloseTo(12.623, 3);
  });
});

describe('OCV-2 prequential results on the 13 primary 12-hour rests (each judged on the rests before it; app seeds as annotations)', () => {
  it('#33 and #95 window-broken; #91 rail; #102 temp-invalid; #45 #50 #55 #68 #73 0 neighbours; #63 2, #71 3, #78 1; #82 accepted', () => {
    const got = P13.map((i) => [i, PROJS[i].refusal, PROJS[i].neighbours?.n ?? null]);
    expect(got).toEqual([
      [33, 'window-broken', null], [45, 'too-few-comparable', 0], [50, 'too-few-comparable', 0], [55, 'too-few-comparable', 0],
      [63, 'too-few-comparable', 2], [68, 'too-few-comparable', 0], [71, 'too-few-comparable', 3], [73, 'too-few-comparable', 0],
      [78, 'too-few-comparable', 1], [82, null, 5], [91, 'rail', null], [95, 'window-broken', null], [102, 'temp-invalid', null],
    ]);
  });

  it('#82 accepted: 12.59375 V, band 0.029 V; every accepted |error| <= band (in-sample: one accepted rest)', () => {
    const { rest, proj } = byIdx(82);
    expect(proj.volts!).toBeCloseTo(12.59375, 5);
    expect(proj.bandV!).toBeCloseTo(0.029, 3);
    const accepted = PROJS.map((p, i) => ({ p, r: ALL[i] })).filter((x) => x.p.volts != null);
    expect(accepted.map((x) => x.r.idx)).toEqual([82]);
    for (const x of accepted) {
      const t = v12Truth(x.r);
      expect(t).not.toBeNull();
      expect(Math.abs(x.p.volts! - t!.volts)).toBeLessThanOrEqual(x.p.bandV!);
    }
    expect((proj.volts! - v12Truth(rest)!.volts) * 1000).toBeCloseTo(-16.3, 1);
  });

  it('neighbours never cross a trend boundary: the early-firmware rests (#9, #21) are nobody\'s neighbour after 10-02', () => {
    // Without the annotations #9 (-24.9 mV) joins #82's neighbours and refuses it: a different firmware era is no evidence.
    const bare = projectionsForRests(PROJ_RESTS);
    expect(bare[82].refusal).toBe('comparable-outside-band');
    expect(bare[82].neighbours!.n).toBe(6);
    // With them, #82 has 5 neighbours, all from its own era.
    expect(PROJS[82].neighbours!.n).toBe(5);
  });

  it('the ground-test window (D20, provisional) is flagged wherever the projection judged loads on that current channel', () => {
    const flagged = P13.filter((i) => PROJS[i].currentFlags.includes('GROUND_TEST'));
    expect(flagged).toEqual([91, 95, 102]);
    expect(P13.filter((i) => PROJS[i].volts != null && PROJS[i].currentFlags.length)).toEqual([]);
  });
});

/* ------------------------------------------------------------ the study's mutations of crank #40 */

describe('OCV-2 study mutations of crank #40 (synthetic edits of a real rest)', () => {
  const r = emaRest(40);
  const stop = r.startS;
  const at = (h: number) => stop + h * 3600;
  const mutate = (f: (rows: RestLogRow[]) => RestLogRow[], extra: Partial<ProjectionRest> = {}) =>
    projectionInputs({ ...r, ...extra, rows: f(r.rows.map((x) => ({ ...x }))) });

  it('unmutated: accepted through step 7', () => {
    expect(projectionInputs(r).refusal).toBeNull();
  });
  it('truncated at 5.9 h: too-early', () => {
    expect(mutate((rows) => rows.filter((x) => x.epoch_s <= at(5.9))).refusal).toBe('too-early');
  });
  it('a stop gap of 60 s: stop-gap', () => {
    expect(projectionInputs(r, 60).refusal).toBe('stop-gap');
    expect(projectionInputs({ ...r, engineOff: false }).refusal).toBe('no-stop');
  });
  it('a 1,200 A row at 3 h: rail', () => {
    expect(mutate((rows) => rows.map((x) => (Math.abs(x.epoch_s - at(3)) < 30 ? { ...x, amps: 1200 } : x))).refusal).toBe('rail');
  });
  it('a 4-minute 1.0 A load at 5.5 h: window-broken', () => {
    expect(mutate((rows) => rows.map((x) => (x.epoch_s >= at(5.5) && x.epoch_s < at(5.5) + 240 ? { ...x, amps: -1.0 } : x))).refusal)
      .toBe('window-broken');
  });
  it('a 50 s 0.6 A load at 5.8 h: pause-in-window', () => {
    const p = mutate((rows) => rows.map((x) => (x.epoch_s >= at(5.8) && x.epoch_s < at(5.8) + 50 ? { ...x, amps: -0.6 } : x)));
    expect(p.refusal).toBe('pause-in-window');
  });
  it('a +30 mV ramp over 5-6 h: slope-not-falling - and C19: no value AND no formula shown', () => {
    const p = mutate((rows) => rows.map((x) => (x.epoch_s > at(5) ? { ...x, volts: x.volts + 0.030 * Math.min(1, (x.epoch_s - at(5)) / 3600) } : x)));
    expect(p.refusal).toBe('slope-not-falling');
    const full = projection12h(p, []);
    expect(full.volts).toBeNull();
    const row = restVoltageMethods(null, null, full).find((m) => m.id === 'rest-proj12h')!;
    expect(row.value).toBeNull();
    expect(row.shownNotUsed).toBeUndefined();
    const text = render(restVoltageMethods(null, null, full));
    expect(text).not.toMatch(/formula \d/);
    expect(text).toMatch(/Projected 12-hour voltage \(EMA slope at 6 h\)\s+—/);
  });
  it('the temperature frozen at 19.63 °C, or the board\'s TEMP_STUCK flag: temp-invalid', () => {
    expect(mutate((rows) => rows.map((x) => ({ ...x, temp_c: 19.63 }))).refusal).toBe('temp-invalid');
    expect(projectionInputs(r, undefined, null, true).refusal).toBe('temp-invalid');
    expect(mutate((rows) => rows.map((x) => (x.epoch_s > at(5.9) ? { ...x, temp_c: null } : x))).refusal).toBe('temp-invalid');
  });
});

/* ------------------------------------------------------------ the pause-position sweep (pause_rule3.py) */

describe('OCV-2 mutation sweep: the +5 h wake moved to every position 4.3-5.9 h on the 10 validation rests (port of pause_rule3.py)', () => {
  const VALID = [45, 50, 55, 63, 68, 71, 73, 78, 82, 102];
  const isLoad = (a: number) => Number.isFinite(a) && Math.abs(a) >= 0.5;
  /** pause_rule3.py's median: sorted(xs)[len // 2] (the upper middle for an even count), ported exactly. */
  const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  type Case = { idx: number; shiftH: number; p: ProjectionInputs; errMv: number | null; loadInWindow: boolean; badLoad: boolean };
  const cases: Case[] = [];
  for (const idx of VALID) {
    const h = ALL[idx];
    const s = h.engineStopS!;
    // pause_rule3.py cut the rows at 6 h + 5 s; one more 60 s row is kept so the app's own 'too-early' check
    // (a row at or after 6 h exists) can pass. Every later step reads rows <= 6 h only (causal).
    const rr = h.rows.filter((x) => x.epoch_s <= s + 6 * 3600 + 120).map((x) => ({ epoch_s: x.epoch_s, volts: x.volts, amps: x.amps, temp_c: x.tempValidC }));
    // The real +5 h wake: the first load row 4.9-5.1 h after the rest began.
    let tw: number | null = null;
    let prevLoad = false;
    for (const x of rr) {
      const l = isLoad(x.amps);
      if (l && !prevLoad && x.epoch_s >= h.startS + 4.9 * 3600 && x.epoch_s <= h.startS + 5.1 * 3600 && tw == null) tw = x.epoch_s;
      prevLoad = l;
    }
    const v0 = med(rr.filter((x) => x.epoch_s >= tw! - 600 && x.epoch_s < tw!).map((x) => x.volts));
    const v1h = med(rr.filter((x) => x.epoch_s >= tw! - 3600 && x.epoch_s < tw! - 3000).map((x) => x.volts));
    const slope = (v0 - v1h) / 3600;
    const resid = new Map<number, { d: number; a: number }>();
    for (const x of rr) if (x.epoch_s >= tw! && x.epoch_s < tw! + 2400) resid.set(Math.round(x.epoch_s - tw!), { d: x.volts - (v0 + slope * (x.epoch_s - tw!)), a: x.amps });
    const keys = [...resid.keys()];
    const y = v12Truth(h)!.volts;
    for (let k = 43; k < 60; k++) {
      const shiftH = k / 10;
      const tn = s + shiftH * 3600;
      const rows = rr.map((x0) => {
        let x = { ...x0 };
        if (x.epoch_s >= tw! && x.epoch_s < tw! + 2400) x = { ...x, volts: v0 + slope * (x.epoch_s - tw!), amps: 0 };
        if (x.epoch_s >= tn && x.epoch_s < tn + 2400) {
          const kk = keys.reduce((b, q) => (Math.abs(q - (x.epoch_s - tn)) < Math.abs(b - (x.epoch_s - tn)) ? q : b), keys[0]);
          const { d, a } = resid.get(kk)!;
          x = { ...x, volts: x.volts + d, amps: isLoad(a) ? a : x.amps };
        }
        return x;
      });
      const p = projectionInputs({ startS: h.startS, engineOff: true, stopGapS: h.stopGapS, rows });
      const t5 = s + 5 * 3600;
      const loads = rows.filter((x, i) => isLoad(x.amps) && !(i > 0 && isLoad(rows[i - 1].amps)) && x.epoch_s >= t5 - 1800 && x.epoch_s <= s + 6 * 3600);
      cases.push({
        idx, shiftH, p, errMv: p.formulaVolts == null ? null : (p.formulaVolts - y) * 1000,
        loadInWindow: loads.length > 0, badLoad: loads.some((x) => x.epoch_s < t5 || x.epoch_s > t5 + 300),
      });
    }
  }
  /** Steps 1-6 passed (the sweep ignores temperature, as pause_rule3.py does). */
  const passed = (c: Case) => c.p.refusal == null || c.p.refusal === 'temp-invalid';

  it('170 cases; with the study\'s own slope domain (-19..-11 mV/h) exactly 31 are accepted, as pause_rule3.py found', () => {
    expect(cases.length).toBe(170);
    const studyAccepted = cases.filter((c) => passed(c) && c.p.slopeVPerH! * 1000 >= -19 && c.p.slopeVPerH! * 1000 <= -11);
    expect(studyAccepted.length).toBe(31);
  });

  it('every case with a logged load row in [t5 - 30 min, t6] outside [t5, t5 + 5 min] is refused pause-in-window (or earlier)', () => {
    const bad = cases.filter((c) => c.badLoad);
    expect(bad.length).toBeGreaterThan(50);
    for (const c of bad) expect([c.idx, c.shiftH, passed(c)]).toEqual([c.idx, c.shiftH, false]);
    expect(bad.filter((c) => c.p.refusal === 'pause-in-window').length).toBeGreaterThan(0);
  });

  it('every passed case beyond ±23 mV has no logged load row in the window (the wake fell between 60 s rows); the app\'s wider slope range passes the same structure', () => {
    // The study's domain guard: the 3 accepted cases beyond ±23 mV, worst 37.3 mV, all with no logged load row.
    const study = cases.filter((c) => passed(c) && c.p.slopeVPerH! * 1000 >= -19 && c.p.slopeVPerH! * 1000 <= -11);
    const studyBeyond = study.filter((c) => Math.abs(c.errMv!) > 23);
    expect(studyBeyond.map((c) => [c.idx, c.shiftH])).toEqual([[68, 4.8], [68, 4.9], [82, 5.8]]);
    expect(Math.max(...study.map((c) => Math.abs(c.errMv!)))).toBeCloseTo(37.3, 1);
    for (const c of studyBeyond) expect(c.loadInWindow).toBe(false);
    // ⚠️ THE APP'S STEPS 1-6 PASS MORE: its slope range is the sanity range [-30, -5] mV/h (plan B3.1), not the
    // study's 733a domain [-19, -11], so 51 of 170 pass steps 1-6 (in-sample pin), 5 of them beyond ±23 mV (worst
    // 45.4 mV) - every one with no logged load row in the window. What stops those from being SHOWN is step 8: a
    // value needs 5 comparable earlier rests all within 23 mV of their own 12-hour voltage.
    const appPassed = cases.filter(passed);
    expect(appPassed.length).toBe(51);
    const beyond = appPassed.filter((x) => Math.abs(x.errMv!) > 23);
    expect(beyond.map((c) => [c.idx, c.shiftH])).toEqual([[68, 4.8], [68, 4.9], [78, 4.9], [82, 5.8], [82, 5.9]]);
    for (const c of beyond) expect([c.idx, c.shiftH, c.loadInWindow]).toEqual([c.idx, c.shiftH, false]);
    const worst = Math.max(...appPassed.map((c) => Math.abs(c.errMv!)));
    expect(worst).toBeCloseTo(45.4, 1);
    if (process.env.B31_DUMP_SWEEP) fs.writeFileSync(process.env.B31_DUMP_SWEEP, JSON.stringify({ appPassed: appPassed.length, worst, cases: cases.map((c) => [c.idx, c.shiftH, c.p.refusal, c.errMv, c.p.slopeVPerH, c.loadInWindow, c.badLoad]) }));
  });
});

/* ------------------------------------------------------------ step 8 on synthetic neighbours */

describe('step 8 on synthetic inputs (rules)', () => {
  const cur: ProjectionInputs = {
    stopS: 10_000_000, atS: 10_000_000 + 21600, emaAtH: 12.68, emaBack: 12.695, slopeVPerH: -0.015, tempAtH: 38,
    disturbanceClass: 'start-pause', formulaVolts: 12.59, refusal: null,
  };
  const nb = (i: number, errV: number, o: Partial<ProjectionInputs> = {}): EarlierRest => ({
    inputs: { ...cur, stopS: cur.stopS! - (i + 2) * 86400, atS: cur.stopS! - (i + 2) * 86400 + 21600, formulaVolts: 12.6 + errV, ...o },
    v12: 12.6,
  });
  it('no value without at least 5 neighbours', () => {
    expect(projection12h(cur, [0, 1, 2, 3].map((i) => nb(i, 0.005))).refusal).toBe('too-few-comparable');
  });
  it('5 neighbours all inside the band: accepted, band from their RMS (floor 23 mV)', () => {
    const p = projection12h(cur, [0, 1, 2, 3, 4].map((i) => nb(i, 0.01)));
    expect(p.refusal).toBeNull();
    expect(p.volts).toBe(cur.formulaVolts);
    expect(p.bandV!).toBeCloseTo(Math.max(0.023, 2 * 0.01 * Math.sqrt(5 / 0.831)), 12);
  });
  it('one neighbour at 24 mV: refused comparable-outside-band', () => {
    expect(projection12h(cur, [0, 1, 2, 3].map((i) => nb(i, 0.005)).concat([nb(4, 0.024)])).refusal).toBe('comparable-outside-band');
  });
  it('a neighbour of the other class, outside the box, refused itself, or not yet measured at this rest\'s 6 h does not count', () => {
    const four = [0, 1, 2, 3].map((i) => nb(i, 0.005));
    const extra: EarlierRest[] = [
      nb(4, 0.005, { disturbanceClass: 'clean' }),
      nb(5, 0.005, { tempAtH: 43.1 }),
      nb(6, 0.005, { slopeVPerH: -0.0191 }),
      nb(7, 0.005, { emaAtH: 12.7201 }),
      nb(8, 0.005, { refusal: 'temp-invalid', tempAtH: null }),
      { inputs: { ...cur, stopS: cur.stopS! - 3 * 3600, atS: cur.stopS! - 3 * 3600 + 21600, formulaVolts: 12.605 }, v12: 12.6 },
    ];
    expect(projection12h(cur, [...four, ...extra]).refusal).toBe('too-few-comparable');
    expect(projection12h(cur, [...four, ...extra]).neighbours!.n).toBe(4);
  });
  it('outside the neighbour box (plan B3.1 PRE-5): a rest beyond the range its neighbours span is capped outside-validated-domain (Rough)', () => {
    // Inside: neighbours at 36-40 °C around a 38 °C rest.
    const inside = projection12h(cur, [36, 37, 38, 39, 40].map((t, i) => nb(i, 0.01, { tempAtH: t })));
    expect(inside.refusal).toBeNull();
    expect(inside.neighbours!.span!.tempC).toEqual([36, 40]);
    expect(outsideNeighbourSpan(inside)).toBe(false);
    expect(qualifiedProjection(inside, { voltsCalibrated: false }).caps).not.toContain('outside-validated-domain');
    // Every neighbour within 5 °C of the rest, but all of them warmer: accepted, an extrapolation of its validation.
    for (const o of [{ tempAtH: 41 }, { slopeVPerH: -0.017 }, { emaAtH: 12.70 }] as Partial<ProjectionInputs>[]) {
      const p = projection12h(cur, [0, 1, 2, 3, 4].map((i) => nb(i, 0.01, o)));
      expect(p.refusal).toBeNull();
      expect(outsideNeighbourSpan(p)).toBe(true);
      const q = qualifiedProjection(p, { voltsCalibrated: true });
      expect(q.caps).toEqual(expect.arrayContaining(['projection', 'outside-validated-domain']));
      expect(q.tier).toBe('rough');
    }
    // A refused rest has no value and is never capped for its box (it is withheld).
    expect(outsideNeighbourSpan(projection12h(cur, [0, 1, 2, 3].map((i) => nb(i, 0.01, { tempAtH: 41 }))))).toBe(false);
  });
  it('a refusal before step 8 is passed through untouched, with no value', () => {
    const p = projection12h({ ...cur, refusal: 'slope-not-falling' }, [0, 1, 2, 3, 4].map((i) => nb(i, 0.001)));
    expect(p).toMatchObject({ refusal: 'slope-not-falling', volts: null, neighbours: null, bandV: null });
  });
});

describe('OCV-2 synthetic: the 733a twin (synthetic, model-conditional)', () => {
  it('no value without at least 5 comparable earlier rests; every value is the formula and its error is within the band', () => {
    let accepted = 0;
    let scored = 0;
    for (const seed of [11, 12]) {
      const sc = makeTwin733a(seed, { days: 21 });
      const f = asFixture(sc.fixture);
      const rs = restsOf(f);
      const pr = projectionsForRests(rs.map((r) => asProjRest(r)));
      pr.forEach((p, i) => {
        if (p.refusal === 'no-stop' || p.refusal === 'stop-gap' || p.refusal === 'too-early') return;
        scored++;
        if (p.volts == null) return;
        accepted++;
        expect(p.neighbours!.n).toBeGreaterThanOrEqual(5);
        expect(p.volts).toBe(p.formulaVolts);
        const t = v12Truth(rs[i]);
        expect(t).not.toBeNull();
        expect(Math.abs(p.volts - t!.volts)).toBeLessThanOrEqual(p.bandV!);
      });
    }
    // Synthetic, model-conditional: seeds 11 and 12 each earn one value (+1.5 mV in ±23 mV with 5 neighbours;
    // -9.0 mV in ±32.7 mV with 6), out of 37 rests that reached 6 h with a known stop.
    expect(scored).toBe(37);
    expect(accepted).toBe(2);
  });
});

describe('OCV-2 cross-board: the Falcon (7402)', () => {
  it('no accepted value on 7402', () => {
    const f2 = loadFixture('441d644f7402_20260925_20261002');
    const anns = KNOWN_ANNOTATIONS.filter((a) => a.device_id === '441d644f7402').map((a) => knownAnnotationRow(a, 1792600000));
    const pr = projectionsForRests(restsOf(f2).map((r) => asProjRest(r)), { annotations: anns, deviceId: '441d644f7402' });
    expect(pr.length).toBe(13);
    expect(pr.filter((p) => p.volts != null)).toEqual([]);
  });
});

/* ------------------------------------------------------------ isolation (C19, C20, C36) */

describe('OCV-2 isolation', () => {
  it('the value is null on every refusal, and formulaVolts never reaches it', () => {
    for (const p of PROJS) {
      if (p.refusal != null) expect(p.volts).toBeNull();
      if (p.volts != null) expect(p.refusal).toBeNull();
    }
    expect(PROJS.some((p) => p.refusal != null && p.formulaVolts != null)).toBe(true);
  });

  it('a source scan: nothing that feeds a seed, an anchor, the SoC gate, a dot or a headline imports ocvProjection (plus C36\'s four)', () => {
    const SRC = path.resolve(__dirname, '..', 'src');
    const files = [
      'domain/socEstimation.ts', 'domain/sohEstimation.ts', 'state/store.ts', 'domain/restReadings.ts', 'domain/history.ts',
      'domain/alerts.ts', 'lib/crankAnchors.ts',
      // C36
      'state/fleetCharge.ts', 'state/fleetHealth.ts', 'domain/methodsSoc.ts', 'domain/parasitic.ts',
    ];
    for (const f of files) {
      const src = fs.readFileSync(path.join(SRC, f), 'utf8');
      expect([f, /ocvProjection/.test(src)]).toEqual([f, false]);
    }
    // The scan is not vacuous: the one module that does import it is found.
    expect(fs.readFileSync(path.join(SRC, 'domain/methodsRest.ts'), 'utf8')).toMatch(/from '\.\/ocvProjection'/);
  });

  it('the row: never primary, no percentage, its qualified tier Estimated at best with the projection cap', () => {
    const p = byIdx(82).proj;
    const row = restVoltageMethods(null, null, p).find((m) => m.id === 'rest-proj12h')!;
    expect(row.primary).toBe(false);
    expect(row.unit).toBe('volts');
    expect(row.value!).toBeCloseTo(12.59375, 5);
    expect(row.qualified!.caps).toEqual(expect.arrayContaining(['projection', 'uncalibrated-volts']));
    expect(['estimated', 'rough']).toContain(row.qualified!.tier);
    expect(row.caveat).toContain('band ±29 mV');
    // #82 lies inside the range its 5 neighbours span (IN-SAMPLE REGRESSION PIN), so no outside-validated-domain.
    expect(p.neighbours!.span!.tempC).toEqual([37.69, 43.38]);
    expect(outsideNeighbourSpan(p)).toBe(OUTSIDE_82);
    expect(row.qualified!.caps.includes('outside-validated-domain')).toBe(OUTSIDE_82);
    // Without a projection passed, the panel keeps its two rows (screens wire it in batch 4).
    expect(restVoltageMethods(null, null).map((m) => m.id)).toEqual(['rest-65min', 'rest-ema']);
    // A qualified projection with no value is withheld and says why.
    expect(qualifiedProjection(byIdx(102).proj, { voltsCalibrated: false })).toMatchObject({ tier: 'withheld', value: null });
  });

  it('C19: the formula is shown, marked not accepted, for refusals 7-8 only', () => {
    const show = (p: Projection12h) => restVoltageMethods(null, null, p).find((m) => m.id === 'rest-proj12h')!.shownNotUsed;
    expect(show(byIdx(102).proj)).toEqual({ volts: byIdx(102).proj.formulaVolts, reason: 'the board temperature at 6 h was not measured' });
    expect(show(byIdx(45).proj)!.volts).toBe(byIdx(45).proj.formulaVolts);
    expect(show(byIdx(33).proj)).toBeUndefined();     // window-broken: no formula at all
    expect(show(byIdx(91).proj)).toBeUndefined();     // rail
    const text = render(restVoltageMethods(null, null, byIdx(102).proj));
    expect(text).toContain(`(formula ${byIdx(102).proj.formulaVolts!.toFixed(3)} V - not accepted: the board temperature at 6 h was not measured)`);
  });
});

function render(methods: ReturnType<typeof restVoltageMethods>): string {
  const textOf = (node: unknown): string => {
    if (node == null) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join(' ');
    return textOf((node as { children?: unknown }).children ?? null);
  };
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => { tree = TestRenderer.create(React.createElement(MethodComparison, { title: 'Resting voltage', methods })); });
  const t = textOf(tree.toJSON()).replace(/\s+/g, ' ');
  act(() => tree.unmount());
  return t;
}
