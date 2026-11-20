/**
 * The rest clock and the caps every resting-voltage reading carries (plan
 * B3.1, OCV-1 logic; decisions D3, D4, D5, D25).
 *
 * ⚠️ ONE CLOCK, SAID OUT LOUD. Rest time used to be counted four ways - the
 * board's continuous-quiet clock, time since the engine stopped, quiet time
 * since the last load, and the phone seed's carried-over rested_s - and
 * SETTLED_REST_S (4 h) alone turned a reading into "Confirmed". The voltage
 * still sits 79-165 mV above its 12-hour value at 4 h on this car. Here the
 * clock is time since the engine stopped, from the log (`parkedS`); with no
 * log it is the board's own rested_s, which is a LOWER bound, so a board-only
 * reading never gets a longer clock than its own rested_s. Before firmware
 * 0.47.0 a wake restarted the board's count; from 0.47.0 a short parked wake
 * pauses it and is left out (E45, ocvw::RestClock), so a 12-hour reading's
 * rested_s is QUIET time - 43,200 s or more, still never longer than the time
 * since the stop - and a long, heavy or charging wake restarts it as before.
 *
 * ⚠️ THE TIER IS THE LOWER OF THE BAND AND THE CAPS, AND THIS MODULE ONLY
 * EVER ADDS CAPS. No percentage under 65 minutes or while a wake is still
 * recovering (under 30 minutes of quiet); nothing above Estimated before
 * 12 h; nothing above Good before 24 h; a 65-minute prediction never above
 * Rough; and nothing Confirmed while the beyond-12 h relaxation term is
 * unresolved (D4, bands.beyond12hTerm), whatever else holds.
 *
 * Universality: the caps depend only on time, chemistry and temperature;
 * there is no CCA or Ah term. The settling bound only adapts upward
 * (observedSettling feeds bands.settlingBoundV, which takes the larger).
 *
 * Pure, so __tests__/ocvQuality.test.ts runs it on the 13 real rests.
 */
import { Chemistry } from '../device/contract';
import {
  beyond12hTerm, settlingTerm, socFromVoltsBand, tempcoTerm, voltsTerms, type OwnSettling,
} from './bands';
import { REST, isChemistry } from './chemistry';
import { OCV_WINDOWS_MIN, OCV_TARGET_MINUTES, measured12h, type RestPoint } from './ocvFit';
import { emaAt, ocvEma } from './ocvEma';
import { OCV_BOX, SETTLING_HORIZON_H, SETTLING_KNOTS } from './provenance';
import {
  CAP_TEXT, outsideBox, qualify, type Band, type Cap, type DomainContext, type Qualified,
} from './qualifier';

/* ------------------------------------------------------------ constants */

/** No percentage before this: the end of the board's third CDR window (65 min). Lower is looser. */
export const OCV_ROUGH_FROM_S = OCV_WINDOWS_MIN[2][1] * 60;
/** Nothing above Estimated before this: the CDR's TrueRested (12 h). Lower is looser. */
export const OCV_GOOD_FROM_S = OCV_TARGET_MINUTES * 60;
/** Nothing above Good before this: BU-903's recommended rest (24 h). Lower is looser. */
export const OCV_CONFIRMED_FROM_S = 86400;
/**
 * A direct reading needs this much quiet since the last load (REST.minSeconds):
 * the measured wake recovery, within a median +2.2 mV of the pre-wake trend by
 * +30 min. Lower is looser.
 */
export const OCV_QUIET_MIN_S = REST.minSeconds;

/* ------------------------------------------------------------ the clock and the caps */

/**
 * Where a reading came from:
 *  - 'board-65': the board's 65-minute result (Extrapolated or
 *    SettledTerminal), or the app's rebuild of one from the log with the
 *    board's rules - a prediction either way;
 *  - 'board-12h': the board's TrueRested reading (12 h of ITS quiet clock;
 *    from firmware 0.47.0 quiet time with short parked wakes left out);
 *  - 'log': a reading taken from the log (the 10-minute average);
 *  - 'phone': a row the phone wrote while connected.
 */
export type ReadingSource = 'board-65' | 'board-12h' | 'log' | 'phone';

export interface ReadingContext {
  source: ReadingSource;
  /** Seconds since the engine stopped, from the log (a lower bound when the log began mid-rest); null with no log. */
  parkedS: number | null;
  /** Quiet seconds before the reading: since the last load (log), or the board's or phone's own rest count. */
  quietS: number | null;
  /** The board's (or phone's) own rested_s, where there is one; the clock with no log. */
  restedS: number | null;
  /** Is tempC a measurement (B1.6 ocvTempValid)? */
  tempValid: boolean;
  tempC: number | null;
  voltsCalibrated: boolean;
  chemistry: Chemistry | null | undefined;
}

export interface ReadingCaps {
  caps: Cap[];
  /** The rest clock: parkedS, else the board's rested_s (a lower bound), else null (stop unknown). */
  clockS: number | null;
  /** One sentence per cap, why it applies (CAP_TEXT has the generic reason; these name the numbers). */
  reasons: string[];
}

const finite = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);
const hrs = (s: number) => `${(s / 3600).toFixed(1)} h`;

/**
 * The rest clock and the caps for one reading (plan B3.1 readingCaps).
 *
 * - Source: a 65-minute result gets `board-65-prediction` (Rough at best). A
 *   direct reading with under OCV_QUIET_MIN_S of quiet gets
 *   `settling-under-65min` (no percentage): the terminal is still
 *   recovering from a wake.
 * - Time, on clockS: under 65 min `settling-under-65min`; under 12 h
 *   `rest-under-12h`; under 24 h `rest-under-24h`. Unknown: both rest caps.
 * - Condition: a temperature that is not a measurement gives
 *   `temperature-invalid` (the percentage is withheld upstream, B1.6); a
 *   temperature or chemistry outside the OCV box (provenance OCV_BOX) gives
 *   `outside-validated-domain`. An unknown chemistry is outside.
 * - Calibration: an uncalibrated voltage gives `uncalibrated-volts`.
 *
 * Confirmed is reachable only at clockS >= 24 h with a calibrated voltage, a
 * valid in-box temperature and a flooded battery - and even then the
 * unresolved beyond-12 h term holds it at Good (qualifiedReading).
 */
export function readingCaps(x: ReadingContext): ReadingCaps {
  const caps: Cap[] = [];
  const reasons: string[] = [];
  const add = (c: Cap, why: string) => { if (!caps.includes(c)) { caps.push(c); reasons.push(why); } };
  const clockS = finite(x.parkedS) ? x.parkedS : finite(x.restedS) ? x.restedS : null;

  if (x.source === 'board-65') add('board-65-prediction', 'the board\'s 65-minute extrapolation, not a reading of the rested battery');
  else if (finite(x.quietS) && x.quietS < OCV_QUIET_MIN_S) {
    add('settling-under-65min', `only ${Math.round(x.quietS / 60)} min of quiet since the last load: the terminal is still recovering`);
  }

  if (clockS == null) {
    add('rest-under-12h', 'the time since the engine stopped is not known');
    add('rest-under-24h', 'the time since the engine stopped is not known');
  } else {
    if (clockS < OCV_ROUGH_FROM_S) add('settling-under-65min', `${Math.round(clockS / 60)} min after the engine stopped`);
    if (clockS < OCV_GOOD_FROM_S) add('rest-under-12h', `${hrs(clockS)} after the engine stopped`);
    if (clockS < OCV_CONFIRMED_FROM_S) add('rest-under-24h', `${hrs(clockS)} after the engine stopped`);
  }

  if (!x.tempValid || !finite(x.tempC)) add('temperature-invalid', 'the temperature at the reading was not measured');
  else if (outsideBox({ tempC: OCV_BOX.tempC }, { tempC: x.tempC })) {
    add('outside-validated-domain', `${x.tempC.toFixed(1)} °C is outside the ${OCV_BOX.tempC!.lo}-${OCV_BOX.tempC!.hi} °C this was checked on`);
  }
  if (!isChemistry(x.chemistry) || outsideBox({ chem: OCV_BOX.chem }, { chem: x.chemistry })) {
    add('outside-validated-domain', 'a battery chemistry this was not checked on');
  }
  if (!x.voltsCalibrated) add('uncalibrated-volts', 'the voltage has not been checked against a meter');
  return { caps, clockS, reasons };
}

/* ------------------------------------------------------------ the battery's own settling */

/** One rest's EMA at each settling horizon and its own 12-hour voltage. */
export interface SettlingSample { v12: number | null; horizons: ReadonlyArray<{ h: number; v: number | null }> }

/** The settling horizons (hours) the knot table has below 12 h. */
export const SETTLING_HORIZONS_H: readonly number[] = SETTLING_KNOTS.hours.filter((h) => h < SETTLING_HORIZON_H);

/**
 * This battery's own max(V_h - V12) at each settling horizon, for
 * bands.settlingBoundV (D25). bands takes max(generic, 1.25 x own), so this
 * can only ever RAISE the bound. A horizon no rest reached is left out; an
 * empty result changes nothing.
 */
export function observedSettling(rests: readonly SettlingSample[]): OwnSettling {
  const out: { h: number; maxV: number }[] = [];
  for (const h of SETTLING_HORIZONS_H) {
    const d = rests.flatMap((r) => {
      if (!finite(r.v12)) return [];
      const v = r.horizons.find((x) => Math.abs(x.h - h) < 1e-9)?.v;
      return finite(v) ? [v - r.v12] : [];
    });
    if (d.length) out.push({ h, maxV: Math.max(...d) });
  }
  return out;
}

/**
 * One rest, as observedSettling wants it: the app's own 10-minute EMA
 * (ocvEma + emaAt, causal) at each horizon after the engine stop, and the
 * shared 12-hour truth (ocvFit.measured12h, raw). Null without a known stop.
 */
export function settlingSampleOf(r: {
  engineOff: boolean; startS: number;
  rows: ReadonlyArray<{ epoch_s: number; volts: number; amps: number; temp_c: number | null }>;
}): SettlingSample | null {
  if (!r.engineOff || !r.rows.length) return null;
  const pts: RestPoint[] = r.rows.map((x) => ({
    t: (x.epoch_s - r.startS) / 60, volts: x.volts, tempC: x.temp_c, amps: Number.isFinite(x.amps) ? x.amps : null,
  }));
  const v12 = measured12h(pts, false).volts;
  const segs = ocvEma(r.rows.map((x) => ({ epochS: x.epoch_s, volts: x.volts, amps: x.amps })));
  const lastS = r.rows[r.rows.length - 1].epoch_s;
  const horizons = SETTLING_HORIZONS_H.map((h) => {
    const at = r.startS + h * 3600;
    return { h, v: at <= lastS ? emaAt(segs, at)?.volts ?? null : null };
  });
  return { v12, horizons };
}

/* ------------------------------------------------------------ the qualified reading */

export interface QualifiedReadingContext extends ReadingContext {
  /** The reading is the 10-minute average (adds the one-sided EMA-lag term). */
  isEma: boolean;
  /** This battery's own settling (observedSettling); it only raises the bound. */
  own?: OwnSettling;
  /** Where it was computed (C11): rating, chemistry, device. Optional; when given every data-fit term is checked. */
  domain?: DomainContext;
}

export interface QualifiedReading {
  /** The terminal voltage as read (gain and EMA-lag terms): rest_volts. */
  voltsQ: Qualified;
  /** The state of charge it implies (settling, beyond-12 h, tempco, chemistry, gain): charge_pct, with the caps. */
  socQ: Qualified;
  clockS: number | null;
  /** readingCaps' reasons, for a sheet. */
  reasons: string[];
}

const merge = (...bs: Band[]): Band => ({ terms: bs.flatMap((b) => b.terms), caps: [...new Set(bs.flatMap((b) => b.caps))] });

/**
 * A resting-voltage reading, qualified twice (plan B3.1 qualifiedReading):
 *  - voltsQ (rest_volts): the voltage-gain and EMA-lag terms only - it is a
 *    measurement of the terminal at that moment;
 *  - socQ (charge_pct): socFromVoltsBand with the voltage, settling (at the
 *    rest clock, this battery's own bound if larger), beyond-12 h, tempco and
 *    chemistry terms, plus every readingCaps cap. A temperature that is not a
 *    measurement withholds the percentage (no value is converted at an
 *    assumed temperature); an unknown chemistry withholds it too.
 */
export function qualifiedReading(volts: number, ctx: QualifiedReadingContext): QualifiedReading {
  const rc = readingCaps(ctx);
  const chem = isChemistry(ctx.chemistry) ? ctx.chemistry : null;
  const vt = voltsTerms({ voltsCalibrated: ctx.voltsCalibrated, volts, isEma: ctx.isEma });
  const voltsQ = qualify('rest_volts', volts, vt.terms, vt.caps, { chem: chem ?? Chemistry.Flooded, tempC: ctx.tempValid ? ctx.tempC : null });

  const h = rc.clockS == null ? null : rc.clockS / 3600;
  const tC = ctx.tempValid && finite(ctx.tempC) ? ctx.tempC : null;
  const band = merge(vt, settlingTerm(h, ctx.own), beyond12hTerm(), tempcoTerm(tC, h));
  let socQ: Qualified;
  if (chem == null) {
    socQ = qualify('charge_pct', null, [], [...band.caps, ...rc.caps]);
    socQ = { ...socQ, reason: 'no OCV curve for this battery\'s chemistry' };
  } else {
    const s = socFromVoltsBand(volts, band, chem, tC, ctx.domain);
    socQ = qualify('charge_pct', s.value, s.terms, [...s.caps, ...rc.caps], {
      constituents: s.constituents, ...(ctx.domain ? { domain: ctx.domain } : {}),
    });
    // No value because the temperature is not a measurement: say so, not "no value".
    if (s.value == null && socQ.tier === 'withheld' && socQ.reason === 'no value') {
      socQ = { ...socQ, reason: CAP_TEXT['temperature-invalid'].reason };
    }
  }
  return { voltsQ, socQ, clockS: rc.clockS, reasons: rc.reasons };
}

/* ------------------------------------------------------------ method errors of the comparison rows */

/**
 * The CDR rows' one-sided method error (plan B3.1 row tiers: "+130 mV, the
 * worst observed on answered rests"). Rounded UP. One-sided low: the formula
 * reads high. Lower is looser.
 *
 * ⚠️ NO ACCEPTED CDR ANSWER ON THE APP'S OWN POINTS HAS EVER BEEN OBSERVED
 * (B3.1 review round 1). B2.1 measured +130.3 mV on 733a #78 raw (its only
 * raw answer; at 25 °C #50 +90.7, #78 +103.7) on points with no current, so
 * every wake stayed inside the windows. All three came from contaminated
 * windows: #78 wakes (2.8 A) at 6.62 min, inside window 0; #50 (and #91,
 * #95, #102) at about 30.4 min, inside window 1. On the points the screens
 * use (restPointsFrom, with the current, the car's own shutdown draw exempt)
 * the CDR rows answer none of the 13 primary rests: raw 8 refused by the
 * board's own guard (#33 #45 #55 #73 #82 not-slowing, #63 #68 #71
 * first-step) and 5 'load-excluded' (#50 #78 #91 #95 #102); at 25 °C the
 * same, except #63 'not-slowing' and #95 #102 'temperature-invalid'. So this value is the
 * B2.1 figure, kept because the ratchet allows only a rise, and it is a
 * bound from contaminated windows, not a measured error of an accepted
 * answer; the cap `single-observation` keeps the row Rough whatever the
 * bound. [IN-SAMPLE REGRESSION PIN: ocv.backtest.test.ts asserts it equals
 * max(ceil(worst on B2.1's points), ceil(worst on the app's points)).]
 */
export const CDR_METHOD_ERROR_V = 0.131;

export type FitModel = 'power' | 'stretched' | 'exp';

/** The horizons (hours of data the fit saw) the fit method-error table is given at. */
export const FIT_METHOD_ERROR_HOURS: readonly number[] = [65 / 60, 2, 4, 6, 8, 10, 11];

/**
 * The curve fits' method error, mV, by the hours of data the fit used (plan
 * B3.1: "1.25 x max(fit - V12) at the fitted horizon, computed by B2.1").
 * lo: 1.25 x the largest amount the fit read ABOVE the 25 °C 12-hour truth
 * (it reads high, so the true value is lower); hi: 1.25 x the largest amount
 * it read below (0 where it never did). Each rounded UP to the mV. 733a, the
 * 10 rests with a 25 °C truth.
 *
 * ⚠️ EACH CELL IS THE LARGER OF TWO DERIVATIONS (B3.1 review round 1,
 * finding 2). B2.1's backtest points carried no current, so wakes and their
 * recovery stayed in the fits; the screens fit the points restPointsFrom
 * gives (loads and the 30 minutes after each left out, the car's shutdown
 * draw exempt). The ratchet lets a cell only rise, so each holds the larger.
 *   B2.1 points:  power     +205.42 / +192.96 / +169.84 / +101.89 / +79.41 / +69.49 / +65.78
 *                 stretched +205.55 / +193.23 / +170.32 / +102.43 / +80.06 / +70.15 / +66.45
 *                 exp       +165.50 / +144.03 / +125.77 / +72.65 / +56.87 / +47.57 / +44.29,
 *                           min -2.27 (65 min), -0.33 (10 h), -1.06 (11 h).
 *   App points:   power     +205.42 / +192.96 / +169.84 / +108.67 / +90.65 / +72.45 / +67.05
 *                 stretched +205.55 / +193.23 / +170.32 / +109.17 / +91.24 / +73.10 / +67.70
 *                 exp       +154.87 / +144.03 / +125.77 / +75.59 / +62.87 / +53.09 / +44.18,
 *                           min -2.27 (65 min), never below after.
 * The app's points raised power and stretched from 6 h on and exp at
 * 6/8/10 h (the wakes at +5, +7 and +9.5 h now leave their recovery out);
 * the B2.1 points keep exp's 65-min lo and its 10/11 h hi.
 * [IN-SAMPLE REGRESSION PIN: ocv.backtest.test.ts asserts each cell equals
 * that max, 'ocv.fitMethodErrorMax'.] Lower is looser.
 */
export const FIT_METHOD_ERROR_MV: Readonly<Record<FitModel, { lo: readonly number[]; hi: readonly number[] }>> = {
  power: { lo: [257, 242, 213, 136, 114, 91, 84], hi: [0, 0, 0, 0, 0, 0, 0] },
  stretched: { lo: [257, 242, 213, 137, 115, 92, 85], hi: [0, 0, 0, 0, 0, 0, 0] },
  exp: { lo: [207, 181, 158, 95, 79, 67, 56], hi: [3, 0, 0, 0, 0, 1, 2] },
};

/**
 * A fit's method error in volts for a fit whose data reached `dataH` hours
 * after the stop: the table at the largest horizon at or below it (the larger
 * error - a fit is never credited with data it did not see). Under 65 min
 * there is no measured error: Infinity (the row is withheld).
 */
export function fitMethodErrorV(model: FitModel, dataH: number): { lo: number; hi: number } {
  const hs = FIT_METHOD_ERROR_HOURS;
  if (!Number.isFinite(dataH) || dataH < hs[0] - 1e-9) return { lo: Infinity, hi: Infinity };
  let i = 0;
  while (i < hs.length - 1 && dataH >= hs[i + 1] - 1e-9) i++;
  const t = FIT_METHOD_ERROR_MV[model];
  return { lo: t.lo[i] / 1000, hi: t.hi[i] / 1000 };
}
