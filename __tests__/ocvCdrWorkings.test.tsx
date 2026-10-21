/**
 * The CDR row shows what it calculated - V0/V1/V2 - even when it refuses.
 *
 * Chris, 2026-10-07: on a rest the CDR method refuses (Luke's 10-06 rest, two
 * current draws in it) the comparison's CDR row was a bare dash, so the four
 * methods could not be compared against the rested voltage. These pin:
 *   - cdrWorkings() names the gate that actually fired, and its `volts` IS
 *     aitken()'s, so the panel and the number cannot disagree;
 *   - a refused row still carries no value - the windows are inputs, labelled
 *     as such, never a fourth prediction;
 *   - an accepted row shows the same windows beside its answer.
 *
 * Then, the same day: "the predicted OCV voltage must be shown, not blank".
 * `formulaVolts` is the formula's own result, kept on refusal and shown in the
 * headline marked "not accepted"; `volts` (and so MethodResult.value) stays
 * null, and only a missing window, a window emptied by a wake's recovery, or a
 * vanishing second difference leaves no number at all.
 */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import {
  aitken, boardSettledBranch, cdrRefusalText, cdrWorkings, CDR_RAW_FIRST_STEP_NOTE, CDR_REFUSAL_TEXT, ocvEstimates,
  OCV_SHUTDOWN_EXEMPT_END_S, OCV_SHUTDOWN_MAX_STOP_GAP_S, OCV_SHUTDOWN_START_MAX_S, OCV_WINDOWS_MIN,
  OCV_WINDOW_MAX_LOAD_EXCLUDED_FRACTION, restPointsFrom, type RestPoint,
} from '../src/domain/ocvFit';
import { PROJECTION_MAX_STOP_GAP_S } from '../src/domain/ocvProjection';
import { boardVerdict } from '../src/domain/restReadings';
import { ocvMethods } from '../src/domain/methods';
import { MethodComparison } from '../src/ui/MethodComparison';

/** The formula itself, written out independently of ocvFit. */
const formula = (v0: number, v1: number, v2: number) => (v0 * v2 - v1 * v1) / (v0 - 2 * v1 + v2);

/** Five samples per window at the given levels, plus a stretch past 65 min. */
const windows = (v0: number | null, v1: number | null, v2: number | null): RestPoint[] => [
  ...(v0 == null ? [] : [6, 10, 15, 20, 24].map((t) => ({ t, volts: v0, tempC: null }))),
  ...(v1 == null ? [] : [26, 30, 35, 40, 44].map((t) => ({ t, volts: v1, tempC: null }))),
  ...(v2 == null ? [] : [46, 50, 55, 60, 64].map((t) => ({ t, volts: v2, tempC: null }))),
];

describe('cdrWorkings names the rule that refused, and agrees with aitken', () => {
  const cases: [string, RestPoint[], string | null][] = [
    ['accepted, falling', windows(12.3151, 12.2712, 12.2550), null],
    ['accepted, rising (CDR slide)', windows(12.262, 12.298, 12.3085), null],
    ['a window with no readings', windows(12.30, 12.28, null), 'missing'],
    ['equal steps: second difference vanishes', windows(12.30, 12.28, 12.26), 'flat-curvature'],
    ['first step under 4 mV', windows(12.300, 12.297, 12.296), 'first-step'],
    ['changed direction (a draw mid-rest)', windows(12.30, 12.25, 12.27), 'turned'],
    ['decay ratio over 0.70', windows(12.300, 12.260, 12.231), 'not-slowing'],
    ['more than 0.5 V past V2', windows(11.60, 12.00, 12.276), 'too-far'],
    ['speeding up: 2026-09-26 overnight', windows(12.1797, 12.1781, 12.1755), 'first-step'],
  ];
  it.each(cases)('%s', (_name, rest, why) => {
    const w = cdrWorkings(rest, false);
    expect(w.refusal).toBe(why);
    expect(w.volts).toBe(aitken(rest, false));
    if (why) expect(w.volts).toBeNull();
    else expect(w.volts).not.toBeNull();
    // The formula's number exists unless there was nothing to divide.
    if (why === 'missing' || why === 'flat-curvature') expect(w.formulaVolts).toBeNull();
    else expect(w.formulaVolts).not.toBeNull();
    if (!why) expect(w.formulaVolts).toBe(w.volts);
    expect(CDR_REFUSAL_TEXT[(why ?? 'missing') as keyof typeof CDR_REFUSAL_TEXT]).toBeTruthy();
  });

  it('a refused rest keeps the formula\'s own number, and it is the formula', () => {
    const w = cdrWorkings(windows(12.30, 12.25, 12.27), false);
    expect(w.refusal).toBe('turned');
    expect(w.volts).toBeNull();
    expect(w.formulaVolts!).toBeCloseTo(formula(12.30, 12.25, 12.27), 9);
    // 'band': outside 10.5-13.5 V, still a number the formula produced.
    const b = cdrWorkings(windows(12.30, 12.20, 12.1005), false);
    expect(b.refusal).toBe('band');
    expect(b.formulaVolts!).toBeCloseTo(formula(12.30, 12.20, 12.1005), 6);
    expect(b.formulaVolts!).toBeLessThan(10.5);
  });

  it('the refused number reaches no MethodResult.value', () => {
    const ms = ocvMethods(windows(12.30, 12.25, 12.27));
    const raw = ms.find((x) => x.id === 'cdr-aitken-raw')!;
    expect(raw.value).toBeNull();
    expect(raw.cdr!.formulaVolts).not.toBeNull();
    // B3.1 (D6, B1.7 review item d): these windows have no measured temperature, so there is no 25 °C
    // window at all - refused 'temperature-invalid' with no number, never the raw volts called 25 °C.
    const c25 = ms.find((x) => x.id === 'cdr-aitken-25c')!;
    expect(c25.value).toBeNull();
    expect(c25.cdr!.refusal).toBe('temperature-invalid');
    expect(c25.cdr!.formulaVolts).toBeNull();
    // With measured temperatures the 25 °C row keeps its formula number on refusal.
    const warm = ocvMethods(windows(12.30, 12.25, 12.27).map((p) => ({ ...p, tempC: 20 }))).find((x) => x.id === 'cdr-aitken-25c')!;
    expect(warm.value).toBeNull();
    expect(warm.cdr!.formulaVolts).not.toBeNull();
  });

  it('B3.1: a 25 °C window more than 10 % of whose readings have no measured temperature is refused', () => {
    // 15 readings at 35 °C; one null in a window of 5 is 20 % > 10 %: refused, no number.
    const base = windows(12.3151, 12.2712, 12.2550).map((p) => ({ ...p, tempC: 35 as number | null }));
    expect(cdrWorkings(base, true).refusal).toBeNull();
    const oneNull = base.map((p, i) => (i === 7 ? { ...p, tempC: null } : p));
    expect(cdrWorkings(oneNull, true)).toMatchObject({ refusal: 'temperature-invalid', volts: null, formulaVolts: null });
    // A reading marked not valid (a frozen run) counts the same as a missing one.
    const frozen = base.map((p, i) => (i === 7 ? { ...p, tempValid: false } : p));
    expect(cdrWorkings(frozen, true).refusal).toBe('temperature-invalid');
    // The raw row never looks at the temperature.
    expect(cdrWorkings(oneNull, false).refusal).toBeNull();
    // 1 of 11 (9.1 %) is under the bar: answered, from the 10 valid readings only.
    const wide = [...base, ...[7, 8, 9, 11, 12, 13].map((t) => ({ t, volts: 12.3151, tempC: 35 as number | null }))];
    const w1 = wide.map((p) => (p.t === 6 ? { ...p, tempC: null } : p));
    const r = cdrWorkings(w1, true);
    expect(r.windows[0].n).toBe(10);
    expect(r.refusal).toBeNull();
  });

  it('B3.1: loads and the 30 minutes after one are left out of every window (t still from the engine stop)', () => {
    const rest = windows(12.3151, 12.2712, 12.2550).map((p) => ({ ...p, amps: -0.05 }));
    expect(cdrWorkings(rest, false).refusal).toBeNull();
    // A 1 A load at 3 min that is NOT marked as the car's shutdown (the stop was not observed) leaves nothing of the
    // first window (5-25 min is all within 30 min of it). Its readings were logged, so the reason is the load
    // ('load-excluded'), never 'missing' (B3.1 review round 1, finding 1); with a window empty there is no formula.
    const wake = [{ t: 3, volts: 12.2, tempC: null, amps: -1.0 }, ...rest];
    expect(cdrWorkings(wake, false)).toMatchObject({ refusal: 'load-excluded', volts: null, formulaVolts: null });
    expect(cdrWorkings(wake, false).windows[0].n).toBe(0);
    expect(CDR_REFUSAL_TEXT['load-excluded']).toContain('drew current');
    // The same draw marked as the car's own shutdown starts no recovery exclusion: the windows are whole again.
    const shut = [{ t: 3, volts: 12.2, tempC: null, amps: -1.0, shutdown: true }, ...rest];
    expect(cdrWorkings(shut, false)).toEqual(cdrWorkings(rest, false));
    // A shutdown mark is honoured only under OCV_SHUTDOWN_EXEMPT_END_S (5 min, the discarded settle), whoever set it
    // (B3.1 review round 2, fix 1: was 10 min).
    const late = [{ t: 12, volts: 12.2, tempC: null, amps: -1.0, shutdown: true }, ...rest];
    expect(cdrWorkings(late, false).refusal).toBe('load-excluded');
    const pastSettle = [{ t: 5.5, volts: 12.2, tempC: null, amps: -1.0, shutdown: true }, ...rest];
    expect(cdrWorkings(pastSettle, false).refusal).toBe('load-excluded');
    // ... because from 5 min on the mark starts the recovery exclusion: nothing of window 0 is left.
    expect(cdrWorkings(pastSettle, false).windows[0].n).toBe(0);
    const inSettle = [{ t: 4.5, volts: 12.2, tempC: null, amps: -1.0, shutdown: true }, ...rest];
    expect(cdrWorkings(inSettle, false)).toEqual(cdrWorkings(rest, false));
    // No current reading counts as quiet, as restReadings' isLoad does.
    const noAmps = [{ t: 3, volts: 12.2, tempC: null, amps: null }, ...rest];
    expect(cdrWorkings(noAmps, false).refusal).toBeNull();
    // 'missing' is only a window with no logged readings at all.
    expect(cdrWorkings(windows(12.30, 12.28, null), false).refusal).toBe('missing');
  });

  it('B3.1 fix: a window may lose at most 10 % of its logged readings to a wake; more is load-excluded, with the formula on what is left shown', () => {
    // One reading a minute, 5-80 min, a clean falling relaxation.
    const curve = (t: number) => 12.25 + 0.08 * Math.exp(-t / 20);
    const dense: RestPoint[] = [];
    for (let t = 5; t <= 80; t += 1) dense.push({ t, volts: curve(t), tempC: null, amps: -0.05 });
    const clean = cdrWorkings(dense, false);
    expect(clean.refusal).toBeNull();
    expect(OCV_WINDOW_MAX_LOAD_EXCLUDED_FRACTION).toBe(0.10);
    // A wake at 63 min: window 2 (45-65) loses 63 and 64, 2 of 20 = 10 %: kept, its mean over the 18 quiet readings.
    const at = (tw: number) => dense.map((p) => (p.t === tw ? { ...p, amps: -0.8 } : p));
    const w63 = cdrWorkings(at(63), false);
    expect(w63.refusal).toBeNull();
    expect(w63.windows[2].n).toBe(18);
    // A wake at 62 min: 3 of 20 = 15 %: refused, and the formula on the part-windows is shown, never used.
    const w62 = cdrWorkings(at(62), false);
    expect(w62).toMatchObject({ refusal: 'load-excluded', volts: null });
    expect(w62.formulaVolts).not.toBeNull();
    expect(w62.windows.map((w) => w.n)).toEqual([20, 20, 17]);
  });

  it('B3.1 fix: restPointsFrom marks only the FIRST load event after a known stop as the shutdown, and only under 5 min', () => {
    const t0 = 1_000_000;
    const row = (min: number, amps: number) => ({ epoch_s: t0 + Math.round(min * 60), volts: 12.4 - 0.001 * min, temp_c: 30, amps });
    const rows = [
      ...[0, 0.2, 0.4, 0.6].map((m) => row(m, -8)),          // the shutdown draw, 0-0.6 min
      ...Array.from({ length: 70 }, (_, i) => row(1 + i, -0.05)).filter((r) => r.epoch_s !== t0 + 6.5 * 60),
      row(6.5, -2.8),                                         // a separate event at 6.5 min (#78's step): a wake
    ].sort((a, b) => a.epoch_s - b.epoch_s);
    const seen = restPointsFrom(rows, t0, { stopObserved: true, stopGapS: 10 });
    expect(seen.filter((p) => p.shutdown).map((p) => p.t)).toEqual([0, 0.2, 0.4, 0.6]);
    // Not observed: nothing is the shutdown, the literal rule applies to every load.
    expect(restPointsFrom(rows, t0).some((p) => p.shutdown)).toBe(false);
    // The wake at 6.5 min removes 6.5-36.5 min from windows 0 and 1: load-excluded, not 'missing'.
    expect(cdrWorkings(seen, false).refusal).toBe('load-excluded');
    // Without it the windows are whole and only the board's own guard judges them.
    const noWake = restPointsFrom(rows.filter((r) => r.epoch_s !== t0 + 6.5 * 60), t0, { stopObserved: true, stopGapS: 10 });
    expect(cdrWorkings(noWake, false).refusal).not.toBe('load-excluded');
    expect(cdrWorkings(noWake, false).windows.map((w) => w.n)).toEqual([20, 20, 20]);
    // A draw that runs on past the 5-minute settle: its rows from 5 min on start the recovery exclusion (B3.1 review
    // round 2, fix 1: the cut was 10 min; the exemption's rationale is that the draw lies in the discarded settle).
    const long = [...Array.from({ length: 12 }, (_, i) => row(i, -3)), ...Array.from({ length: 60 }, (_, i) => row(12 + i, -0.05))];
    const lp = restPointsFrom(long, t0, { stopObserved: true, stopGapS: 10 });
    expect(lp.filter((p) => p.shutdown).map((p) => p.t)).toEqual([0, 1, 2, 3, 4]);
    expect(cdrWorkings(lp, false).refusal).toBe('load-excluded');
  });

  it('B3.1 review round 2, fix 1: the shutdown exemption needs a stop known to 30 s and a first event that begins within 60 s of it', () => {
    // The bounds: 30 s is the projection's known-stop rule (written out in ocvFit, which ocvProjection imports);
    // 5 min is the CDR's discarded settle; 60 s covers 733a's observed draws (all begin at 0 s, #3 at 20 s).
    expect(OCV_SHUTDOWN_MAX_STOP_GAP_S).toBe(PROJECTION_MAX_STOP_GAP_S);
    expect(OCV_SHUTDOWN_EXEMPT_END_S).toBe(OCV_WINDOWS_MIN[0][0] * 60);
    expect(OCV_SHUTDOWN_START_MAX_S).toBe(60);
    const t0 = 2_000_000;
    const row = (min: number, amps: number) => ({ epoch_s: t0 + Math.round(min * 60), volts: 12.4 - 0.001 * min, temp_c: 30, amps });
    const quiet = (skip: number[]) => Array.from({ length: 70 }, (_, i) => row(1 + i, -0.05)).filter((r) => !skip.includes(r.epoch_s));
    const draw = [0, 0.2, 0.4].map((m) => row(m, -8));
    const atDraw = (gap: number | null | undefined) => restPointsFrom([...draw, ...quiet([])], t0, { stopObserved: true, stopGapS: gap })
      .filter((p) => p.shutdown).map((p) => p.t);
    expect(atDraw(10)).toEqual([0, 0.2, 0.4]);
    expect(atDraw(OCV_SHUTDOWN_MAX_STOP_GAP_S)).toEqual([0, 0.2, 0.4]);
    // A stop known only to 31 s, or a gap not given: no exemption, the literal rule applies to every load.
    expect(atDraw(OCV_SHUTDOWN_MAX_STOP_GAP_S + 1)).toEqual([]);
    expect(atDraw(null)).toEqual([]);
    expect(atDraw(undefined)).toEqual([]);
    // A car that logs NO shutdown draw (the Falcon: no load of 0.5 A or more for 94-104 min after either long
    // observed stop) and wakes at 3 min: that wake is not the shutdown, so its recovery empties the 5-25 min window.
    const falconLike = [...quiet([t0 + 180]), row(3, -2.8)].sort((a, b) => a.epoch_s - b.epoch_s);
    const fl = restPointsFrom(falconLike, t0, { stopObserved: true, stopGapS: 10 });
    expect(fl.some((p) => p.shutdown)).toBe(false);
    expect(cdrWorkings(fl, false).refusal).toBe('load-excluded');
    // A first event at exactly 60 s is the shutdown; at 61 s it is a wake.
    const startAt = (s: number) => restPointsFrom([row(s / 60, -5), ...quiet([t0 + 60])].sort((a, b) => a.epoch_s - b.epoch_s), t0,
      { stopObserved: true, stopGapS: 10 }).filter((p) => p.shutdown).length;
    expect(startAt(OCV_SHUTDOWN_START_MAX_S)).toBe(1);
    expect(startAt(OCV_SHUTDOWN_START_MAX_S + 1)).toBe(0);
  });

  it('B1.7 review item a: the raw row\'s settled-branch note follows the board\'s settled condition, not the refusal label', () => {
    // Near-equal sub-floor steps (-1.0 / -1.0 mV): the app's second difference vanishes ('flat-curvature'),
    // and the board's settled branch publishes V2 - so the note belongs here although the label is not 'first-step'.
    const flat = cdrWorkings(windows(12.300, 12.299, 12.298), false);
    expect(flat.refusal).toBe('flat-curvature');
    expect(boardVerdict(12.300, 12.299, 12.298).kind).toBe('settled');
    expect(boardSettledBranch(12.300, 12.299, 12.298)).toBe(true);
    expect(cdrRefusalText(flat.refusal!, true, flat.windows)).toBe(`${CDR_REFUSAL_TEXT['flat-curvature']} ${CDR_RAW_FIRST_STEP_NOTE}`);
    // A first-step refusal whose steps accelerate (2026-09-26: -1.6 then -2.6 mV) is one the board refuses too: no note.
    const acc = cdrWorkings(windows(12.1797, 12.1781, 12.1755), false);
    expect(acc.refusal).toBe('first-step');
    expect(boardVerdict(12.1797, 12.1781, 12.1755)).toEqual({ kind: 'refused', why: 'speeding-up' });
    expect(cdrRefusalText(acc.refusal!, true, acc.windows)).toBe(CDR_REFUSAL_TEXT['first-step']);
    // The 25 °C row never carries it, and neither does a call with no windows to judge.
    expect(cdrRefusalText(flat.refusal!, false, flat.windows)).toBe(CDR_REFUSAL_TEXT['flat-curvature']);
    expect(cdrRefusalText('first-step', true)).toBe(CDR_REFUSAL_TEXT['first-step']);
    // The predicate is boardVerdict's settled branch on a sweep of sub-floor steps.
    for (const d1 of [-3.9, -2, -1, -0.4, 0, 0.4, 1, 2, 3.9]) {
      for (const d2 of [-3.9, -2.6, -1, -0.6, 0, 0.6, 1, 2.6, 3.9]) {
        const v1 = 12.3 + d1 / 1000;
        const v2 = v1 + d2 / 1000;
        expect([d1, d2, boardSettledBranch(12.3, v1, v2)]).toEqual([d1, d2, boardVerdict(12.3, v1, v2).kind === 'settled']);
      }
    }
  });

  it('keeps the window averages when it refuses', () => {
    const w = cdrWorkings(windows(12.30, 12.25, 12.27), false);
    expect(w.windows.map((x) => [x.fromMin, x.toMin])).toEqual([[5, 25], [25, 45], [45, 65]]);
    expect(w.windows[0].volts).toBeCloseTo(12.30, 6);
    expect(w.windows[1].volts).toBeCloseTo(12.25, 6);
    expect(w.windows[2].volts).toBeCloseTo(12.27, 6);
    expect(w.windows.map((x) => x.n)).toEqual([5, 5, 5]);
  });

  it('a missing window is null with zero readings, not a zero volt average', () => {
    const w = cdrWorkings(windows(12.30, 12.28, null), false);
    expect(w.windows[2]).toEqual({ fromMin: 45, toMin: 65, volts: null, n: 0 });
  });

  it('the 25 C row windows its own corrected samples', () => {
    const rest = windows(12.3151, 12.2712, 12.2550).map((p) => ({ ...p, tempC: 35 }));
    const raw = cdrWorkings(rest, false).windows[0].volts!;
    const c25 = cdrWorkings(rest, true).windows[0].volts!;
    expect(raw).not.toBeCloseTo(c25, 4);
  });

  it('both CDR estimates carry their workings; no other method does', () => {
    const est = ocvEstimates(windows(12.30, 12.25, 12.27));
    expect(est.filter((e) => e.cdr).map((e) => e.id)).toEqual(['cdr-aitken-raw', 'cdr-aitken-25c']);
  });
});

describe('the comparison card', () => {
  const textOf = (node: any): string => {
    if (node == null) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join(' ');
    return textOf(node.children ?? null);
  };
  const render = (rest: RestPoint[]) => {
    let tree: TestRenderer.ReactTestRenderer;
    act(() => { tree = TestRenderer.create(<MethodComparison title="Other ways to predict it" methods={ocvMethods(rest)} />); });
    const text = textOf(tree!.toJSON());
    act(() => tree!.unmount());
    return text;
  };

  it('a refused CDR row headlines the formula\'s number, marked not accepted, with the reason and windows', () => {
    const rest = windows(12.30, 12.25, 12.27);
    const methods = ocvMethods(rest);
    expect(methods.find((m) => m.primary)!.value).toBeNull();
    const f = formula(12.30, 12.25, 12.27).toFixed(3);
    const text = render(rest);
    // The headline is the number, not a dash.
    expect(text).toMatch(new RegExp(`Other ways to predict it\\s+${f.replace('.', '\\.')} V\\s+not accepted`));
    expect(text).not.toMatch(/Other ways to predict it\s+—/);
    expect(text).toMatch(/diagnostic inputs, not a prediction/);
    expect(text).toContain('12.3000 V');
    expect(text).toContain('12.2500 V');
    expect(text).toContain('12.2700 V');
    expect(text).toContain(`= ${f} V, not accepted`);
    expect(text).toContain(`Refused because ${CDR_REFUSAL_TEXT.turned}`);
    // B3.1: the 25 °C row has no measured temperature here, so it has no number (never the raw volts called
    // 25 °C): a dash. Its reason is in its workings when tapped.
    expect(text).toMatch(/CDR three windows, at 25 °C\s+—/);
  });

  it('a 25 C row refused while its number exists is never a dash', () => {
    const rest = windows(12.30, 12.25, 12.27).map((p) => ({ ...p, tempC: 20 }));
    const text = render(rest);
    const f25 = cdrWorkings(rest, true).formulaVolts!.toFixed(3);
    expect(text).toMatch(new RegExp(`CDR three windows, at 25 °C\\s+${f25.replace('.', '\\.')} V\\s+not accepted`));
  });

  it('an accepted CDR row shows the same windows beside its answer', () => {
    const text = render(windows(12.3151, 12.2712, 12.2550));
    expect(text).toMatch(/Other ways to predict it\s+12\.246 V/);
    expect(text).toMatch(/The window averages it used/);
    expect(text).toContain('12.3151 V');
    expect(text).toContain('12.2712 V');
    expect(text).toContain('12.2550 V');
    expect(text).not.toMatch(/diagnostic inputs/);
    expect(text).toMatch(/= 12\.246 V/);
  });

  it('a missing window says so instead of printing a number', () => {
    const text = render(windows(12.30, 12.28, null));
    expect(text).toMatch(/no readings/);
    expect(text).toContain(`No number: ${CDR_REFUSAL_TEXT.missing}`);
    expect(text).toMatch(/Other ways to predict it\s+—/);
    expect(text).not.toMatch(/not accepted/);
  });

  it('flat curvature has no number either, and says why', () => {
    const text = render(windows(12.30, 12.28, 12.26));
    expect(text).toContain(`No number: ${CDR_REFUSAL_TEXT['flat-curvature']}`);
    expect(text).toMatch(/Other ways to predict it\s+—/);
    expect(text).not.toMatch(/not accepted/);
  });
});
