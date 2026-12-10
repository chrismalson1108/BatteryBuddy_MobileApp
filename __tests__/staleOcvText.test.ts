/**
 * Plan B1.7 (OCV-8 items 1-6): the resting-voltage panels said things the
 * 2026-10-20 data contradicts. This suite keeps the old sentences out of the
 * app and pins every number in the new ones to the real data.
 *
 * Three parts:
 *  1. The stale strings may not appear anywhere in src/ (code, comments,
 *     screens). A comment is where the next session copies a caption from.
 *  2. The replacement texts are what the panels actually return.
 *  3. The numbers in those texts, recomputed from the 733a backtest fixture
 *     with the app's own fitters, buildRests and the harness's shared
 *     12-hour truth. ⚠️ EVERY PIN IN PART 3 IS AN IN-SAMPLE REGRESSION PIN:
 *     the texts were written from this same data, so these tests stop the
 *     captions drifting from the code and the data; they are not accuracy
 *     evidence (no leave-one-out, no time order, one car).
 */
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import {
  CDR_RAW_FIRST_STEP_NOTE, CDR_REFUSAL_TEXT, MEASURED_12H_BASIS, MEASURED_12H_CAVEAT, POWER_LAW_CAVEAT, STRETCHED_HIGH_TEXT,
  cdrRefusalText, ocvEstimates, powerLaw, restPointsFrom, singleExponential, stretched, type CdrRefusal, type RestPoint,
} from '../src/domain/ocvFit';
import { REST_65MIN_CAVEAT, ocvMethods, restVoltageMethods } from '../src/domain/methods';
import { MethodComparison } from '../src/ui/MethodComparison';
import { REST } from '../src/domain/chemistry';
import { loadFixture } from '../test-support/backtest/load';
import { primaryRestsReaching, restsOf, type HarnessRest } from '../test-support/backtest/rests';
import { v12TruthDetail } from '../test-support/backtest/truth';

const SRC = path.resolve(__dirname, '..', 'src');
const F733 = '441d644f733a_20260929_20261020';

/* ------------------------------------------------ 1. the stale strings */

/** Plan B1.7 "Validation": none of these may appear anywhere in src/. */
const BANNED = [
  '20-115',
  'every two hours',
  'never comes',
  'Best fit measured so far',
  'genuinely rested',
  'after 30 minutes of quiet',
  'All six estimate',
];

function filesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? filesUnder(p) : [p];
  });
}

describe('1. the stale OCV sentences are gone from src/', () => {
  const files = filesUnder(SRC);

  it('reads the whole tree (a broken walk must not pass vacuously)', () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((f) => f.endsWith(path.join('domain', 'ocvFit.ts')))).toBe(true);
    expect(files.some((f) => f.endsWith(path.join('domain', 'methodsRest.ts')))).toBe(true);
    expect(files.some((f) => f.endsWith(path.join('domain', 'ocvEma.ts')))).toBe(true);
  });

  it.each(BANNED)('no file under src/ contains "%s" (any case)', (phrase) => {
    const hits = files.filter((f) => fs.readFileSync(f, 'utf8').toLowerCase().includes(phrase.toLowerCase()))
      .map((f) => path.relative(SRC, f));
    expect(hits).toEqual([]);
  });

  it('the check itself fires: each phrase is caught in a string that holds it', () => {
    for (const phrase of BANNED) expect(`x ${phrase.toUpperCase()} y`.toLowerCase().includes(phrase.toLowerCase())).toBe(true);
  });
});

/* ---------------------------------------- 2. the texts the panels return */

/** A rest of `minutes` that relaxes like a real one, for the panels to describe. */
function relaxing(minutes: number): RestPoint[] {
  const out: RestPoint[] = [];
  for (let t = 0; t <= minutes; t += 1 / 6) out.push({ t, volts: 12.55 + 0.12 * Math.pow(t + 1, -0.4), tempC: 25 });
  return out;
}

describe('2. the replacement texts (plan B1.7 items 1-7)', () => {
  const by = (id: string) => ocvEstimates(relaxing(800)).find((e) => e.id === id)!;

  it('item 1: the 65-minute row carries the data review\'s ranges, with or without a reading', () => {
    // B1.7 review item b (B3.1): the comparison is 4 / 8 / 12 h after the quiet stretch began, not "4 h later"
    // than the 65-minute reading; and the basis no longer repeats "Taken once, at 65 minutes."
    // RE-PINNED by E58 review: "On one car", not "On this car" - the ranges are 733a's, and the caveat now sits in the
    // 65-minute workings on every vehicle's rest screen.
    expect(REST_65MIN_CAVEAT).toBe('Taken once, at 65 minutes. On one car it read 17-42 mV above the voltage 4 h after the rest began, 42-116 mV above it at 8 h and 75-186 mV above it at 12 h (10 rests, data review 2026-10-20).');
    expect(restVoltageMethods(null, null)[0].basis).not.toContain('Taken once');
    for (const m of [restVoltageMethods(null, null), restVoltageMethods({ volts: 12.6, source: 'log', verdict: { kind: 'settled' } } as any, null)]) {
      expect(m.find((x) => x.id === 'rest-65min')!.caveat).toBe(REST_65MIN_CAVEAT);
    }
  });

  it('item 2: the ocvMethods doc says which rows are at 25 °C and which are raw', () => {
    const src = fs.readFileSync(path.join(SRC, 'domain', 'methodsRest.ts'), 'utf8').replace(/\s*\n\s*\*\s*/g, ' ');
    expect(src).toContain('Five rows are the 12-hour OCV at 25 °C; the CDR-as-specified row and its truth are raw.');
  });

  it('item 3: the power-law caveat', () => {
    expect(POWER_LAW_CAVEAT).toBe('Fits the first hours closely, but fitted to the first 65 minutes it read 76-205 mV above the 12-hour value and fitted to 4 h 60-170 mV (10 rests, one car). Its infinite-time value is not meaningful - a power law never settles.');
    expect(by('power-25c').caveat).toBe(POWER_LAW_CAVEAT);
    // ocvMethods appends the fit residual and nothing else.
    expect(ocvMethods(relaxing(800)).find((m) => m.id === 'power-25c')!.caveat).toMatch(/^Fits the first hours closely, .* never settles\. Fit residual \d+\.\d\d mV\.$/);
  });

  it('item 4: the stretched exponential keeps its old caveat and gains the 12-hour bias', () => {
    expect(STRETCHED_HIGH_TEXT).toBe('Reads high at 12 h like the power law (77-206 mV from 65 minutes).');
    expect(by('stretched-25c').caveat).toBe(`Fits nearly as well as the power law and does settle, so its asymptote is meaningful where the power law’s is not. ${STRETCHED_HIGH_TEXT}`);
  });

  it('item 5 (restated by B3.1 OCV-3): both truth rows say what they are - the quiet 12-hour reading, not the settled OCV', () => {
    expect(MEASURED_12H_BASIS).toBe('The quiet terminal voltage 12 h after the engine stopped (median of the readings within 5 minutes). Not the settled OCV: on this car it was still falling 5-17 mV/h at 12 h and fell another 14-71 mV by 24 h (3 rests).');
    expect(by('measured-12h').basis).toBe(MEASURED_12H_BASIS);
    expect(by('measured-12h-25c').basis).toBe(MEASURED_12H_BASIS);
    // B1.7 review item c: no longer "the ground truth every method above is trying to predict".
    for (const id of ['measured-12h', 'measured-12h-25c']) expect(by(id).caveat).not.toMatch(/ground truth/i);
    expect(MEASURED_12H_CAVEAT).toContain('The yardstick the rows above are compared with');
    // B1.7 review item e: never the average fall after 12 h passed off as the slope at 12 h.
    expect(MEASURED_12H_BASIS).not.toContain('2-10 mV/h');
  });

  it('item 6: only the raw CDR row gains the settled-branch note, and only where the board\'s settled branch holds', () => {
    expect(CDR_RAW_FIRST_STEP_NOTE).toBe("(the board's own settled branch may still publish V2 here - see the 65-minute row)");
    // B1.7 review item a (B3.1): keyed on the firmware's settled condition from the raw windows, not on the label.
    const settledWindows = [12.300, 12.297, 12.296].map((v, i) => ({ fromMin: [5, 25, 45][i], toMin: [25, 45, 65][i], volts: v, n: 5 }));
    expect(cdrRefusalText('first-step', true, settledWindows)).toBe(`${CDR_REFUSAL_TEXT['first-step']} ${CDR_RAW_FIRST_STEP_NOTE}`);
    expect(cdrRefusalText('first-step', false, settledWindows)).toBe(CDR_REFUSAL_TEXT['first-step']);
    expect(cdrRefusalText('first-step', true)).toBe(CDR_REFUSAL_TEXT['first-step']);
    const turning = [12.300, 12.297, 12.299].map((v, i) => ({ ...settledWindows[i], volts: v }));
    for (const r of Object.keys(CDR_REFUSAL_TEXT) as CdrRefusal[]) {
      expect(cdrRefusalText(r, true, turning)).toBe(CDR_REFUSAL_TEXT[r]);
    }
  });

  it('item 6, on the panel: the raw row shows the note, the 25 °C row does not', () => {
    // Windows 12.300 / 12.297 / 12.296: a 3 mV first step, refused by the app's
    // first-step gate on both rows (ocvCdrWorkings.test.tsx's case).
    const lvl = (m: number) => (m < 25 ? 12.300 : m < 45 ? 12.297 : 12.296);
    // A measured 25 °C on every reading: since B3.1 a 25 °C row with no measured temperature has no windows at all.
    const rest: RestPoint[] = Array.from({ length: 71 }, (_, i) => ({ t: i, volts: lvl(i), tempC: 25 }));
    const ms = ocvMethods(rest);
    expect(ms.filter((m) => m.cdr).map((m) => [m.id, m.cdr!.refusal])).toEqual([['cdr-aitken-raw', 'first-step'], ['cdr-aitken-25c', 'first-step']]);
    const textOf = (node: any): string => {
      if (node == null) return '';
      if (typeof node === 'string' || typeof node === 'number') return String(node);
      if (Array.isArray(node)) return node.map(textOf).join(' ');
      return textOf(node.children ?? null);
    };
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => { tree = TestRenderer.create(React.createElement(MethodComparison, { title: 'Other ways to predict it', methods: ms })); });
    const text = textOf(tree.toJSON()).replace(/\s+/g, ' ');
    act(() => tree.unmount());
    const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const plain = CDR_REFUSAL_TEXT['first-step'];
    // The raw (headline) row's workings carry the note.
    expect(text).toContain(`Refused because ${plain} ${CDR_RAW_FIRST_STEP_NOTE}. The number`);
    // The 25 °C row's caption is the plain refusal, full stop.
    expect(text).toMatch(new RegExp(`CDR three windows, at 25 °C \\d+\\.\\d{3} V not accepted Not accepted: ${esc(plain)}\\.`));
    // Said once: the raw row is the headline, so it is not repeated in the list below.
    expect(text.split(CDR_RAW_FIRST_STEP_NOTE).length - 1).toBe(1);
  });

  it('item 7: the ocvEma header carries the wake schedule, as restReadings does', () => {
    const flat = (f: string) => fs.readFileSync(path.join(SRC, 'domain', f), 'utf8').replace(/\s*\n\s*\*\s*/g, ' ');
    const sentence = "That car wakes at about +0.5, +5.0, +7.0 and +9.5 h after key-off; each wake of 0.5 A or more restarts the board's rest clock, so its 12-hour readings arrived 17-22 h after the engine stopped (6 in 21 days).";
    expect(flat('ocvEma.ts')).toContain(sentence);
    expect(flat('restReadings.ts')).toContain(sentence);
    expect(flat('ocvEma.ts')).toContain('The voltage sat 79-165 mV above its 12-hour value at 4 hours on every long rest of 733a.');
  });
});

/* ------------------------------- 3. the numbers, from the real data */

describe('3. the numbers in the texts, recomputed on 733a (IN-SAMPLE REGRESSION PINS, not accuracy evidence)', () => {
  const fx = loadFixture(F733);
  const p12 = primaryRestsReaching(fx, 12);
  const isLoad = (a: number) => Number.isFinite(a) && Math.abs(a) >= REST.currentThresholdA;

  /**
   * The points the screens fit (B3.1 review round 1, finding 2): restPointsFrom on the rest's rows from the
   * engine stop, cut at `upToMin`, WITH the current - loads and the 30 minutes after each are left out of every
   * fit (quietPoints), the car's own shutdown draw after the observed stop exempt - and every temperature
   * judged: frozen runs over the whole rest (restPointsFrom) and the fixture's own validity (tempValidC,
   * annotations). rest/[id].tsx passes the same rows with stopObserved = rest.engineOff and its stopGapS. (Until the fix these
   * captions were computed on rows with no current, so a wake and its recovery stayed in the fit; on these
   * points #50's +30 min and #78's +6.6 min wakes are left out, and the ranges are unchanged.) Since B3.1 a fit
   * with no measured temperature is refused (at25C no longer passes raw volts off as 25 °C), so the 2 frozen
   * rests with a truth (#95, #102) give no fit.
   */
  const points = (r: HarnessRest, upToMin: number): RestPoint[] => {
    const all = r.rows.map((x) => ({ epoch_s: x.epoch_s, volts: x.volts, temp_c: x.temp_c, amps: Number.isFinite(x.amps) ? x.amps : null }));
    const bad = new Set(r.rows.filter((x) => x.tempValidC == null).map((x) => x.epoch_s));
    return restPointsFrom(all.filter((x) => x.epoch_s <= r.engineStopS! + upToMin * 60), r.engineStopS!, {
      stopObserved: r.rest?.engineOff ?? false, stopGapS: r.rest?.stopGapS ?? null, judgeRows: all, tempInvalidAt: (e) => bad.has(e),
    });
  };

  /** Prediction at 12 h minus the shared 25 °C truth, mV, per rest with a truth and a fit (a refused fit has no error). */
  function errors(fit: typeof powerLaw, basis: (t: number, s: number) => number, upToMin: number): number[] {
    return p12.flatMap((r) => {
      const tr = v12TruthDetail(r).truth;
      if (!tr) return [];
      const f = fit(points(r, upToMin));
      if (!f) {
        // Only a rest whose readings have no measured temperature may go unfitted.
        expect([r.id, tr.volts25]).toEqual([r.id, null]);
        return [];
      }
      return [(f.vInf + f.a * basis(720, f.shape) - tr.volts25!) * 1000];
    });
  }
  const PL = (t: number, n: number) => Math.pow(t, -n);
  const SE = (t: number, b: number) => Math.exp(-Math.pow(t, b));
  const EX = (t: number, tau: number) => Math.exp(-t / tau);
  const range = (xs: number[]) => [Math.round(Math.min(...xs)), Math.round(Math.max(...xs))];

  it('the set: 13 primary rests reach 12 h; the shared truth refuses one (a load 27 min before 12 h), so n = 12', () => {
    expect(p12.length).toBe(13);
    const refused = p12.filter((r) => v12TruthDetail(r).truth == null);
    expect(refused.map((r) => [r.id, v12TruthDetail(r).refusal])).toEqual([['441d644f733a-1792281988', 'load-near-12h']]);
  });

  it('power law: +76..+205 mV fitted to 65 min, +60..+170 mV fitted to 4 h (POWER_LAW_CAVEAT)', () => {
    const e65 = errors(powerLaw, PL, 65);
    const e240 = errors(powerLaw, PL, 240);
    expect(e65.length).toBe(10);
    expect(e240.length).toBe(10);
    expect(range(e65)).toEqual([76, 205]);
    expect(range(e240)).toEqual([60, 170]);
    expect(POWER_LAW_CAVEAT).toContain(`${range(e65).join('-')} mV above the 12-hour value`);
    expect(POWER_LAW_CAVEAT).toContain(`fitted to 4 h ${range(e240).join('-')} mV (${e65.length} rests, one car)`);
  });

  it('stretched exponential: +77..+206 mV fitted to 65 min (STRETCHED_HIGH_TEXT); every fit reads high', () => {
    const e65 = errors(stretched, SE, 65);
    expect(range(e65)).toEqual([77, 206]);
    expect(STRETCHED_HIGH_TEXT).toContain(`(${range(e65).join('-')} mV from 65 minutes)`);
    expect(Math.min(...e65, ...errors(powerLaw, PL, 65), ...errors(powerLaw, PL, 240))).toBeGreaterThan(0);
  });

  it('control: the single exponential is NOT uniformly high, so the bias is the models\', not the truth\'s', () => {
    expect(Math.min(...errors(singleExponential, EX, 65))).toBeLessThan(0);
  });

  it('the slope at 12 h: -5.2..-16.8 mV/h on the 12 rests with a quiet hour, so "still falling 5-17 mV/h"', () => {
    const slopes = p12.flatMap((r) => {
      const a = r.engineStopS! + 11.5 * 3600;
      const b = r.engineStopS! + 12.5 * 3600;
      const w = r.rows.filter((x) => x.epoch_s >= a && x.epoch_s <= b);
      if (w.some((x) => isLoad(x.amps))) return [];
      const mx = w.reduce((s, x) => s + x.epoch_s, 0) / w.length;
      const my = w.reduce((s, x) => s + x.volts, 0) / w.length;
      let sxy = 0;
      let sxx = 0;
      for (const x of w) { sxy += (x.epoch_s - mx) * (x.volts - my); sxx += (x.epoch_s - mx) ** 2; }
      return [(sxy / sxx) * 3600 * 1000];
    });
    expect(slopes.length).toBe(12);
    expect(Math.max(...slopes)).toBeCloseTo(-5.2, 1);
    expect(Math.min(...slopes)).toBeCloseTo(-16.8, 1);
    // B1.7 review item e: this is the slope AT 12 h (5-17 mV/h); 2-10 mV/h was the average fall after it.
    expect(MEASURED_12H_BASIS).toContain(`still falling ${Math.round(-Math.max(...slopes))}-${Math.round(-Math.min(...slopes))} mV/h at 12 h`);
  });

  it('the fall from 12 h to 24 h: 14, 45 and 71 mV on the 3 rests that reach 24 h, so "fell another 14-71 mV by 24 h (3 rests)"', () => {
    const med = (a: number[]) => { const s2 = [...a].sort((x, y) => x - y); const n = s2.length; return n % 2 ? s2[(n - 1) / 2] : (s2[n / 2 - 1] + s2[n / 2]) / 2; };
    const falls = p12.flatMap((r) => {
      const t24 = r.engineStopS! + 24 * 3600;
      if (r.endS < t24 + 300) return [];
      const tr = v12TruthDetail(r).truth;
      const w = r.rows.filter((x) => Math.abs(x.epoch_s - t24) <= 300);
      if (!tr || w.some((x) => isLoad(x.amps)) || w.length < 3) return [];
      return [Math.round((tr.volts - med(w.map((x) => x.volts))) * 1000)];
    });
    expect(falls).toEqual([14, 45, 71]);
    expect(MEASURED_12H_BASIS).toContain(`fell another ${Math.min(...falls)}-${Math.max(...falls)} mV by 24 h (${falls.length} rests)`);
  });

  /**
   * The 65-minute row's ranges are the data review's (its set adds three
   * log stretches buildRests does not rebuild, because the board published
   * or refused those itself). Through the app's own buildRests the same
   * comparison - each 65-minute reading against the quiet median within
   * 5 min of 4, 8 and 12 h after its stretch began, no load, not within
   * 30 min of a wake - must land inside the quoted ranges and reach their
   * top ends, so the caption is neither too wide nor too narrow.
   */
  it('the 65-minute readings, through buildRests, sit inside 17-42 / 42-116 / 75-186 mV and reach the top of each', () => {
    const med = (a: number[]) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
    const by: Record<4 | 8 | 12, number[]> = { 4: [], 8: [], 12: [] };
    const rests = new Set<string>();
    for (const r of restsOf(fx)) {
      if (!r.rest) continue;
      for (const q of r.rest.readings65) {
        if (q.volts == null) continue;
        for (const h of [4, 8, 12] as const) {
          const t = q.startS + h * 3600;
          if (t > r.endS - 300) continue;
          const sel = r.rows.filter((x) => Math.abs(x.epoch_s - t) <= 300 && !isLoad(x.amps)
            && !r.rest!.loads.some((L) => L.atS > r.startS + 600 && x.epoch_s >= L.atS && x.epoch_s <= L.atS + L.durationS + 1800));
          if (sel.length < 3) continue;
          by[h].push((q.volts - med(sel.map((x) => x.volts))) * 1000);
          rests.add(r.id);
        }
      }
    }
    expect([by[4].length, by[8].length, by[12].length]).toEqual([12, 9, 6]);
    expect(rests.size).toBe(9);
    const quoted: Record<4 | 8 | 12, [number, number]> = { 4: [17, 42], 8: [42, 116], 12: [75, 186] };
    for (const h of [4, 8, 12] as const) {
      const [lo, hi] = quoted[h];
      expect(Math.min(...by[h])).toBeGreaterThanOrEqual(lo - 0.5);
      expect(Math.max(...by[h])).toBeLessThan(hi + 0.5);
      expect(Math.round(Math.max(...by[h]) - 0.01)).toBe(hi);   // 42.1, 116.1, 186.1
      expect(REST_65MIN_CAVEAT).toContain(`${lo}-${hi} mV above`);
    }
    // The low ends at 8 and 12 h are reached too (42.5 and 75.1 mV).
    expect(Math.min(...by[8])).toBeCloseTo(42.5, 0);
    expect(Math.min(...by[12])).toBeCloseTo(75.1, 0);
  });
});
