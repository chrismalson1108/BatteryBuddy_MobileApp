/**
 * Open-circuit and resting-voltage methods. Split verbatim out of methods.ts
 * (B0.2 SEAMS); methods.ts re-exports everything here, so importers keep the
 * barrel path.
 */

import { Chemistry } from '../device/contract';
import { beyond12hTerm, tempcoTerm, voltsTerms } from './bands';
import { ocvEstimates, type OcvEstimate, type RestPoint, type TempSpan } from './ocvFit';
import type { RestEma } from './ocvEma';
import { CDR_METHOD_ERROR_V, fitMethodErrorV, type FitModel } from './ocvQuality';
import {
  PROJECTION_REFUSAL_TEXT, PROJECTION_SHOW_FORMULA_ON, projectionCaveat, qualifiedProjection, type Projection12h,
} from './ocvProjection';
import { qualify, type Cap, type Qualified, type Term } from './qualifier';
import type { Reading65 } from './restReadings';
import type { MethodResult } from './methodsCore';

/** What the panels need to qualify a row: is the board's voltage calibrated (unknown = no), and the chemistry for the bars. */
export interface MethodQualityContext {
  voltsCalibrated?: boolean | null;
  chem?: Chemistry | null;
  /** ocvMethods only: the rest is still being recorded (ocvEstimates' `ongoing`). */
  ongoing?: boolean;
}

const FIT_MODEL: Record<string, FitModel> = { 'power-25c': 'power', 'stretched-25c': 'stretched', 'exp-25c': 'exp' };

/**
 * The OCV tempco term of a 25 °C row (B3.1 review round 1, finding 3):
 * bands.tempcoTerm at both ends of the measured temperatures the row was
 * corrected from, in the battery-board gap box of its earliest point (the
 * early box is the wider), the wider side kept. The term is linear in the
 * temperature, so this is its extreme over every point the row used. No
 * measured temperature: no term and the cap `temperature-invalid` (a 25 °C
 * row with a value always has one).
 */
function tempcoOver(span: TempSpan | null | undefined): { terms: Term[]; caps: Cap[] } {
  if (!span) return tempcoTerm(null, null);
  const a = tempcoTerm(span.minC, span.fromH);
  const b = tempcoTerm(span.maxC, span.fromH);
  const [ta, tb] = [a.terms[0], b.terms[0]];
  if (!ta || !tb) return { terms: [...a.terms, ...b.terms], caps: [...new Set([...a.caps, ...b.caps])] };
  return { terms: [{ ...ta, lo: Math.max(ta.lo, tb.lo), hi: Math.max(ta.hi, tb.hi) }], caps: [...new Set([...a.caps, ...b.caps])] };
}

/**
 * One OCV row qualified as rest_volts (plan B3.1 "Row tiers from B1.5"):
 *  - CDR rows: the cap `single-observation` and a one-sided method-error
 *    bound of CDR_METHOD_ERROR_V (the worst observed on answered rests,
 *    rounded up): Rough.
 *  - Fits: a one-sided method-error bound of 1.25 x max(fit - V12) at the
 *    horizon the fit's data reached (fitMethodErrorV), and the cap
 *    `single-observation`: Rough or withheld (the plan's ruling; the bound
 *    alone let them reach Estimated at 8-12 h of data - B3.1 review round 1,
 *    finding 3). A fit is one rest's curve carried on to 12 h, the same
 *    single observation the CDR row is; the existing cap is reused so
 *    qualifier.ts (B1.5's CAPS / CAP_CEILING, ratchet-pinned) is untouched.
 *  - Truth rows: the voltage gain - a reading, not a prediction - and the
 *    caps `rest-under-24h` and `unresolved-term` (Good at best, B4.2).
 * Every row carries the voltage gain (and `uncalibrated-volts` until the
 * board's voltage is checked against a meter), and every 25 °C row (the
 * 25 °C CDR, the three fits, the 25 °C truth) the OCV tempco term
 * (tempcoOver): its value is only as good as the 1.3 mV/°C it was corrected
 * with. `dataMin`: the minutes after the stop the rest's data reached (ocvMethods
 * passes the latest point's t).
 */
export function qualifyOcvRow(e: OcvEstimate, dataMin: number, ctx: MethodQualityContext): Qualified {
  const calibrated = ctx.voltsCalibrated === true;
  const v = e.volts;
  const gain = voltsTerms({ voltsCalibrated: calibrated, volts: v ?? 12.6, isEma: false });
  const terms: Term[] = [...gain.terms];
  const caps: Cap[] = [...gain.caps];
  if (e.id.startsWith('cdr-')) {
    terms.push({ id: 'cdr-method-error', label: 'The CDR formula reads high at 12 h (worst observed)', kind: 'bound', lo: CDR_METHOD_ERROR_V, hi: 0, resolved: true });
    caps.push('single-observation');
  } else if (FIT_MODEL[e.id]) {
    const m = fitMethodErrorV(FIT_MODEL[e.id], dataMin / 60);
    terms.push({ id: 'fit-method-error', label: 'This curve reads high at 12 h (1.25 x the worst observed)', kind: 'bound', lo: m.lo, hi: m.hi, resolved: true });
    caps.push('single-observation');
  } else if (e.role === 'truth') {
    // ⚠️ THE 12-HOUR ROW IS NOT THE SETTLED OCV (B4.2, orchestrator audit of B3.1). It is the terminal read
    // 12 h after the stop, still falling 5-17 mV/h then (its own basis), so beside the resting-voltage
    // methods "Confirmed" read as a confirmed OCV: 12 of 12 on 733a, calibrated. It carries the caps
    // ocvQuality.readingCaps gives any reading at that clock - `rest-under-24h` (12 h < 24 h) and the
    // unresolved beyond-12 h relaxation term's `unresolved-term` - so Good at best. Caps only: the row's
    // range stays the voltage gain (it is a measurement of the terminal, and the yardstick the rows above
    // are scored against), so no other row's tier moves.
    caps.push('rest-under-24h', ...beyond12hTerm().caps);
  }
  if (e.space === '25c' && v != null) {
    const tc = tempcoOver(e.tempSpan);
    terms.push(...tc.terms);
    caps.push(...tc.caps);
  }
  return qualify('rest_volts', v, terms, caps, { chem: ctx.chem ?? Chemistry.Flooded });
}

/* ------------------------------------------------------------------ *
 * Open-circuit voltage - every way we know how to estimate it
 * ------------------------------------------------------------------ */

/**
 * ⚠️ THE CDR'S OWN METHOD IS MARKED primary AND IS NOT THE MOST ACCURATE ONE
 * HERE, DELIBERATELY. `primary` means "the algorithm this project shipped",
 * which is what the headline must show so the comparison is honest about whose
 * number is on the rest of the screen. Promoting whichever method currently
 * wins would make the panel agree with itself and quietly change what the app
 * claims without anybody deciding to.
 *
 * Five rows are the 12-hour OCV at 25 °C; the CDR-as-specified row and its
 * truth are raw. That row is the board's method on the raw terminal voltage,
 * so it is to be scored against the raw 12-hour voltage, never the 25 °C one;
 * the other five are directly comparable with each other. See src/domain/ocvFit.ts
 * for why a 12-hour horizon rather than an asymptote at infinity.
 */
export function ocvMethods(rest: RestPoint[], ctx: MethodQualityContext = {}): MethodResult[] {
  const dataMin = rest.length ? Math.max(...rest.map((p) => p.t)) : 0;
  return ocvEstimates(rest, { ongoing: ctx.ongoing === true }).map((e) => ({
    id: e.id,
    label: e.label,
    basis: e.basis,
    caveat: e.caveat
      + (e.fitRmsMv != null ? ` Fit residual ${e.fitRmsMv.toFixed(2)} mV.` : ''),
    value: e.volts,
    unit: 'volts' as const,
    primary: e.id === 'cdr-aitken-raw',
    qualified: qualifyOcvRow(e, dataMin, ctx),
    ...(e.cdr ? { cdr: e.cdr } : {}),
  }));
}


/* ------------------------------------------------------------------ *
 * Resting voltage - the board's 65-minute reading beside the EMA
 * ------------------------------------------------------------------ */

/**
 * The 65-minute row's caveat (plan B1.7 item 1). The ranges are the data
 * review's (docs/DATA_REVIEW_2026-10-20.md 3.2): every 65-minute reading on
 * 733a, rebuilt by the board's rules or published by the board, against the
 * quiet median 4, 8 and 12 h after its stretch began. Those readings fall in
 * 10 rests. __tests__/staleOcvText.test.ts reproduces them through buildRests
 * on the backtest fixture (an in-sample regression pin, not accuracy evidence).
 */
export const REST_65MIN_CAVEAT = 'Taken once, at 65 minutes. On this car it read 17-42 mV above the voltage 4 h after the rest began, 42-116 mV above it at 8 h and 75-186 mV above it at 12 h (10 rests, data review 2026-10-20).';

/** The 6-hour projection row's basis (plan B3.1 PRE-5). */
export const PROJECTION_BASIS = 'EMA(6 h) + 6 h × [EMA(6 h) − EMA(5 h)]: the 10-minute average 6 h after the engine stopped, carried on to 12 h at the rate it fell over the last hour. Raw terminal volts; nothing is fitted.';

/**
 * The two resting-voltage numbers a rest has, side by side.
 *
 * ⚠️ THE BOARD'S 65-MINUTE READING IS primary BECAUSE IT IS THE CDR'S METHOD,
 * NOT BECAUSE IT WON. On three real overnight rests a value frozen at 65-85
 * minutes was 117-154 mV RMS off the later curve and the EMA 1.9-8.8 mV
 * (__tests__/ocvEma.test.ts) - but they answer different questions: one
 * predicts where the voltage is heading from the first hour, the other reports
 * where it has been for the last ten minutes. Neither replaces the reading
 * that counts (restReadings.ts bestOf), which this panel does not touch.
 */
export function restVoltageMethods(
  r65: Reading65 | null, ema: RestEma | null, proj?: Projection12h | null, ctx: MethodQualityContext = {},
): MethodResult[] {
  const boardLabel = !r65 ? "65-minute reading"
    : r65.source === 'log' ? '65-minute reading, rebuilt from the log'
    : r65.verdict?.kind === 'settled' ? "Board's 65-minute reading (settled)"
    : "Board's 65-minute prediction";
  const calibrated = ctx.voltsCalibrated === true;
  const chem = ctx.chem ?? Chemistry.Flooded;
  // The 65-minute row is the CDR's method on the board: single observation, +CDR_METHOD_ERROR_V high, a prediction.
  const g65 = voltsTerms({ voltsCalibrated: calibrated, volts: r65?.volts ?? 12.6, isEma: false });
  const q65 = qualify('rest_volts', r65?.volts ?? null, [
    ...g65.terms,
    { id: 'cdr-method-error', label: 'The CDR formula reads high at 12 h (worst observed)', kind: 'bound', lo: CDR_METHOD_ERROR_V, hi: 0, resolved: true },
  ], [...g65.caps, 'single-observation', 'board-65-prediction'], { chem });
  // The EMA is a reading of the terminal, not a forecast: gain and lag only.
  const gE = voltsTerms({ voltsCalibrated: calibrated, volts: ema?.volts ?? 12.6, isEma: true });
  const qE = qualify('rest_volts', ema?.volts ?? null, gE.terms, gE.caps, { chem });
  const rows: MethodResult[] = [
    {
      id: 'rest-65min',
      label: boardLabel,
      basis: "The board's three 20-minute averages (5-25, 25-45, 45-65 min) extrapolated with (V0·V2 − V1²) / (V0 − 2·V1 + V2), or V2 when it has settled.",
      caveat: REST_65MIN_CAVEAT,
      value: r65?.volts ?? null,
      unit: 'volts',
      primary: true,
      qualified: q65,
    },
    {
      id: 'rest-ema',
      label: ema?.recovering ? `${EMA_LABEL} · recovering from a wake-up`
        : ema && !ema.settled ? `${EMA_LABEL} · still settling` : EMA_LABEL,
      basis: 'Every quiet logged reading, smoothed with a 10-minute exponential moving average, right up to the latest. A wake-up under 3 minutes and 2 A pauses it; anything bigger starts it again.',
      caveat: (ema?.recovering
        ? 'Started again under 30 minutes ago after a wake-up, so it still reads low. '
        : ema && !ema.settled
          ? 'Under 12 hours since the engine stopped, so it still reads high: on 26 real rests it sat 79-165 mV above the 12-hour value at 4 h. '
          : '')
        + 'A smoothed reading of the terminal, not a prediction - it follows the car\'s own parked draw and the engine bay cooling as well as the battery settling.',
      value: ema?.volts ?? null,
      unit: 'volts',
      qualified: qE,
    },
  ];
  if (proj !== undefined) rows.push(projectionRow(proj ?? null, calibrated));
  return rows;
}

/** The EMA row's label (plan B3.1: "tracking average (a reading, not a forecast)"). */
export const EMA_LABEL = 'Tracking average, 10-min EMA (a reading, not a forecast)';

/**
 * The 6-hour projection as a comparison row (plan B3.1 PRE-5, C19). NEVER
 * primary and never a percentage (unit volts, no charge row anywhere). Its
 * value is the accepted projection only; `shownNotUsed` carries the formula
 * value for refusals 7-8 (temp-invalid, too-few-comparable,
 * comparable-outside-band) and NEVER for 6 ('slope-not-falling', the
 * out-of-domain extrapolation) or anything earlier.
 */
function projectionRow(p: Projection12h | null, voltsCalibrated: boolean): MethodResult {
  const show = p && p.refusal != null && PROJECTION_SHOW_FORMULA_ON.includes(p.refusal) && p.formulaVolts != null
    ? { volts: p.formulaVolts, reason: PROJECTION_REFUSAL_TEXT[p.refusal] } : null;
  return {
    id: 'rest-proj12h',
    label: 'Projected 12-hour voltage (EMA slope at 6 h)',
    basis: PROJECTION_BASIS,
    caveat: (p?.refusal ? `Not shown: ${PROJECTION_REFUSAL_TEXT[p.refusal]}. ` : !p ? 'Not computed for this rest. ' : '')
      + projectionCaveat(p),
    value: p?.volts ?? null,
    unit: 'volts',
    primary: false,
    ...(p ? { qualified: qualifiedProjection(p, { voltsCalibrated }) } : {}),
    ...(show ? { shownNotUsed: show } : {}),
  };
}
