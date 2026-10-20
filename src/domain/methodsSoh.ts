/**
 * State-of-health, end-of-life and temperature-normalisation methods.
 * Split verbatim out of methods.ts (B0.2 SEAMS); methods.ts re-exports
 * everything here, so importers keep the barrel path.
 */

// The two temperature curves live in estimation.ts and the OCV curve in
// chemistry.ts; both are imported rather than restated here. A second copy of
// a curve is how the app's normalisation and the firmware's drift apart - and
// how this file's own 11.82-12.80 V line drifted 13 points from the table one
// screen up - which is the exact defect this comparison was added to expose.
import {
  resistanceAt25C as arrheniusR25, resistanceAt25C_Cdr as cdrR25,
  expectedNewResistance, ccaFromResistance, SOH_REPLACE_BELOW,
} from './estimation';
import type { Chemistry } from '../device/contract';
import type { MethodResult } from './methodsCore';

/* ------------------------------------------------------------------ *
 * State of health
 * ------------------------------------------------------------------ */

export interface SohInputs {
  /** The SAME resistance normalised with Arrhenius, ohms. Non-primary since D3. */
  r0At25: number | null;
  /** The battery's rating as commissioned. */
  ratedCca: number | null;
  /**
   * The monitor's own `cca_est` from the last crank. ⚠️ IT IS THE CURRENT TO
   * REACH 7.2 V AT THE INRUSH INSTANT, NOT A CCA: Sampler.cpp uses the 5.4 V
   * endpoint with no derate and it is stored in on-flash records, so it is
   * shown under that name and never as a CCA.
   */
  measuredCca: number | null;
  /**
   * Internal resistance normalised with the CDR's piecewise gains, ohms. This
   * is the curve the headline (computeSoh) uses, so it feeds the primary row.
   *
   * ⚠️ PASSED IN RATHER THAN DERIVED HERE because this module has no
   * temperature: r0At25 arrives already normalised, and re-deriving a raw
   * resistance by inverting one curve to apply the other would compound both
   * approximations. The caller has the raw crank and its temperature.
   */
  r0At25Cdr?: number | null;
  /** The battery's own commissioning baseline, ohms at 25 C. When present it is R_ref, as in computeSoh. */
  baselineResistance?: number | null;
  /** Raw resistance and its temperature, for the app-side CCA figure. */
  r0Raw?: number | null;
  tempC?: number | null;
  chemistry?: Chemistry;
}

/**
 * The raw SAE J537 endpoint, 5.4/CCA ohm, with no derate. COMPARISON ONLY.
 * It is the 30 s, -18 C resistance applied to a millisecond dV/dI, so a
 * healthy battery reads far above 100 % and a battery degraded 1.7x still
 * reads 100 % - which is what firmware before 0.28 published as its SOH.
 */
export const R_NEW_ENDPOINT = (cca: number) => 5.4 / cca;

/**
 * The CDR's own lumped constant: R_new ~= 2160 / CCA, IN MILLIOHMS.
 *
 * ⚠️ THE UNITS WERE THE BUG, NOT THE CDR. This was `2160 / cca` in OHMS, which
 * is 1000x too large - 3.6 ohm for a 600 CCA battery - and produced the 199.8 %
 * that the comment here used to call "the finding", with a caveat saying 2160
 * was the coulomb constant rather than a resistance. It is a resistance: read
 * as milliohms it gives 3.6 mOhm at 600 CCA, which is an entirely ordinary
 * healthy starter battery.
 *
 * ⚠️ AND IT SITS 4.8 % BELOW OUR OWN REFERENCE, which is the real finding and
 * the opposite of the one that was recorded. expectedNewResistance is
 * (12.6 - 7.2) * CCA_DERATE / CCA = 2.268 / CCA ohm = 2268 / CCA mOhm against
 * the CDR's 2160: the same correction - the 30 s CCA endpoint scaled down to
 * the millisecond resistance a crank actually sees - arrived at independently,
 * and a row built on it reads about 5 % LOWER than the headline, never equal.
 */
export const R_NEW_CDR_SLIDE = (cca: number) => 2.160 / cca;

/**
 * The CDR's LINEAR form, 100 - (R0 - R_new)/R_new * 100, clamped 0..100.
 * SUPERSEDED by decision D3 (2026-10-01) and kept only as a labelled comparison:
 * it saturates at 100 % for any R0 <= R_new and reaches 0 % at 2x R_new, where
 * the ratio form reads 50 %. "SOH = 0 at 2x R_new" is no longer the definition.
 */
export function sohCdrLinearPct(r0: number, rNew: number): number {
  return Math.max(0, Math.min(100, 100 - ((r0 - rNew) / rNew) * 100));
}

/**
 * ⚠️ NOT CLAMPED, AND THAT IS THE WHOLE POINT ON THIS SCREEN. computeSoh clamps
 * at 100 % for the headline; a comparison that clamped would make a battery
 * better than the rule of thumb predicts read exactly 100 % on every row and
 * hide the spread between references. Above 100 % here means "better than
 * 2.268/CCA says a new battery should be" - which is information about the
 * constant, and the headline's clamp is explained in the primary row's caveat.
 */
function sohRatioPct(r25: number, rRef: number): number {
  return (rRef / r25) * 100;
}

export function sohMethods(i: SohInputs): MethodResult[] {
  const { r0At25, ratedCca, measuredCca } = i;
  const rated = ratedCca != null && ratedCca > 0 ? ratedCca : null;
  const rNew = rated != null ? expectedNewResistance(rated, i.chemistry) : null;
  const rRef = i.baselineResistance != null && i.baselineResistance > 0 ? i.baselineResistance : rNew;
  const refName = i.baselineResistance != null && i.baselineResistance > 0
    ? 'this battery’s own commissioning baseline' : 'the 2.268/CCA rule of thumb';
  const cdr = i.r0At25Cdr != null && i.r0At25Cdr > 0 ? i.r0At25Cdr : null;
  const arr = r0At25 != null && r0At25 > 0 ? r0At25 : null;
  const appCca = i.r0Raw != null && i.r0Raw > 0 && i.tempC != null
    ? ccaFromResistance(i.r0Raw, i.tempC, i.chemistry) : null;
  return [
    {
      id: 'r0-endpoint',
      label: 'Resistance ratio vs 2.268/CCA rule of thumb',
      basis: `model: resistance ratio; R₀ normalised with the CDR temperature curve from board temperature, divided into ${refName}. R_new is a rule of thumb (±30 %). This is the health figure’s own formula, from this crank alone.`,
      caveat: 'Needs a crank taken with a valid temperature, rested and above 70 % charge. Above 100 % means better than the rule of thumb predicts; the headline clamps there.',
      value: cdr != null && rRef != null ? sohRatioPct(cdr, rRef) : null,
      unit: '%',
      primary: true,
    },
    {
      id: 'r0-endpoint-arrhenius',
      label: 'Same ratio, Arrhenius temperature curve',
      basis: 'The same reference and mapping, with R₀ normalised by an Arrhenius law (beta 1500 K) instead of the CDR’s four gains.',
      caveat: 'Agrees with the row above near 25 °C and diverges as the crank gets hotter or colder - about 10 points at 38 °C. Neither curve has been fitted to this battery.',
      value: arr != null && rRef != null ? sohRatioPct(arr, rRef) : null,
      unit: '%',
    },
    {
      id: 'r0-cdr-slide',
      label: 'Resistance ratio vs 2160/CCA (CDR slide)',
      basis: 'The CDR slide’s published constant, read as milliohms, as the reference for the same ratio.',
      caveat: 'The CDR constant is 4.8 % below the derated reference above, so this row reads about 5 % lower - the two are the same correction arrived at independently, not independent confirmation.',
      value: cdr != null && rated != null ? sohRatioPct(cdr, R_NEW_CDR_SLIDE(rated)) : null,
      unit: '%',
    },
    {
      id: 'r0-sae-endpoint',
      label: 'CDR linear form vs 5.4/CCA (superseded)',
      basis: 'The raw SAE J537 endpoint with no derate, through the CDR’s linear 100 − (R₀ − R_new)/R_new. What firmware before 0.28 published as the device’s own health.',
      caveat: 'Comparison only, superseded by D3: a 30 s, −18 °C endpoint applied to a millisecond resistance saturates at 100 % until the battery has degraded about 1.7x.',
      value: cdr != null && rated != null ? sohCdrLinearPct(cdr, R_NEW_ENDPOINT(rated)) : null,
      unit: '%',
    },
    {
      id: 'cca-ratio',
      label: 'Cranking amps implied, against the rating',
      basis: 'The app’s own CCA estimate from this crank’s resistance (2.268/R₂₅), as a fraction of the rated CCA. The same constant as the primary row, read the other way.',
      caveat: 'Not an independent measurement - it moves with the rule-of-thumb constant exactly as the primary row does.',
      value: appCca != null && rated != null ? (appCca / rated) * 100 : null,
      unit: '%',
    },
    {
      id: 'cca-device',
      label: 'Monitor’s "current to reach 7.2 V", against the rating',
      basis: 'The monitor’s own figure from the inrush instant: (V_rest − 7.2)/R with no derate. It is NOT a CCA and is not shown as one; it is here so the stored record can be read against the rating.',
      caveat: 'Depends on how hard the starter pulled and on the undated 5.4 V endpoint, so it reads 160-180 % of the rating on healthy batteries and is clamped at 100 % here.',
      value: measuredCca != null && rated != null ? Math.max(0, Math.min(100, (measuredCca / rated) * 100)) : null,
      unit: '%',
    },
  ];
}

/* ------------------------------------------------------------------ *
 * End of life
 * ------------------------------------------------------------------ */

export interface EolInputs {
  /** Ohms per day, from the filtered R₀ trend. CDR-normalised, like the headline. */
  dR0PerDay: number | null;
  /** CDR-normalised resistance of the latest qualifying crank, ohms. */
  r0At25: number | null;
  ratedCca: number | null;
  /** The battery's own baseline, if known; the condemn point is R_ref / 0.65 either way. */
  baselineResistance?: number | null;
  /** SOH readings over time, for a straight-line fit. */
  sohHistory: { t: number; soh: number }[];
}

export function eolMethods(i: EolInputs): MethodResult[] {
  let byResistance: number | null = null;
  if (i.dR0PerDay != null && i.dR0PerDay > 0 && i.r0At25 != null && i.ratedCca) {
    // ⚠️ R_ref / 0.65, NOT 2 x R_new. The ratio form puts "replace" where
    // health reads SOH_REPLACE_BELOW, which is computeSoh's own condemn point
    // (projectMonthsRemaining uses the same expression); 2x R_new was the
    // superseded linear form's zero and read about three times too generous.
    const rRef = i.baselineResistance != null && i.baselineResistance > 0
      ? i.baselineResistance : expectedNewResistance(i.ratedCca);
    const rDead = rRef / SOH_REPLACE_BELOW;
    byResistance = i.r0At25 >= rDead ? 0 : (rDead - i.r0At25) / i.dR0PerDay;
  }

  // Least squares on SOH vs time. Needs a real spread, not two points a day
  // apart, or the slope is noise amplified by a tiny denominator.
  let byTrend: number | null = null;
  const h = i.sohHistory;
  if (h.length >= 3) {
    const span = h[h.length - 1].t - h[0].t;
    if (span > 14 * 86400) {
      const n = h.length;
      const mt = h.reduce((a, p) => a + p.t, 0) / n;
      const ms = h.reduce((a, p) => a + p.soh, 0) / n;
      const num = h.reduce((a, p) => a + (p.t - mt) * (p.soh - ms), 0);
      const den = h.reduce((a, p) => a + (p.t - mt) ** 2, 0);
      const slopePerSec = den > 0 ? num / den : 0;
      if (slopePerSec < 0) {
        const last = h[h.length - 1].soh;
        byTrend = last / (-slopePerSec * 86400);
      }
    }
  }

  return [
    {
      id: 'dr0',
      label: 'Resistance trend',
      basis: `How fast R₀ is climbing, extrapolated to the resistance at which health reads ${Math.round(SOH_REPLACE_BELOW * 100)} % (R_ref / ${SOH_REPLACE_BELOW}) - the same condemn point as the headline.`,
      caveat: 'Needs cranks spread over months; a flat trend gives no estimate at all.',
      value: byResistance,
      unit: 'days',
      primary: true,
    },
    {
      id: 'soh-regression',
      label: 'Health trend',
      basis: 'A straight line through the state-of-health readings, extrapolated to zero.',
      caveat: 'Assumes decay is linear, which it is not near end of life — expect it to read late.',
      value: byTrend,
      unit: 'days',
    },
  ];
}


/* ------------------------------------------------------------------ *
 * Temperature normalisation - the two curves, shown rather than chosen
 * ------------------------------------------------------------------ */

export interface TempInputs {
  /** Internal resistance exactly as measured, ohms. Not normalised. */
  r0Raw: number | null;
  /** The temperature it was measured at, Celsius. */
  tempC: number | null;
}

/**
 * ⚠️ THIS EXISTS BECAUSE THE TWO CURVES DIVERGE SHARPLY AWAY FROM 25 C - by
 * 15 points of SOH at 38 C and 44 at 60 C - and the disagreement was
 * invisible: the app normalised with
 * Arrhenius, the CDR specifies piecewise gains, and whichever ran produced one
 * plausible number with nothing on screen to say a choice had been made.
 *
 * Both are shown, each labelled with where it comes from. Neither is marked
 * primary-as-correct: Arrhenius leads because it is what the app computes
 * everywhere else, not because it has been judged the better model.
 */
export function tempMethods(i: TempInputs): MethodResult[] {
  const { r0Raw, tempC } = i;
  const can = r0Raw != null && r0Raw > 0 && tempC != null;
  // ⚠️ THE INPUT IS THE WEAK LINK, AND EVERY ROW SAYS SO (APP-03, W2-137).
  // Both curves model ELECTROLYTE temperature; what the P3T1755 measures is
  // the board, which follows engine-bay air with about a 40-minute lag. The
  // two rows differ by up to 19 points on the live board's own cranks, and a
  // reader comparing them had no way to know the disagreement is mostly the
  // input rather than the curve.
  const boardAir = 'The temperature fed in is board temperature (engine-bay air, ~40 min lag), not electrolyte.';
  return [
    {
      id: 'temp-arrhenius',
      label: 'Arrhenius (beta 1500 K)',
      basis: 'A continuous exponential law, the standard physical model for how electrolyte conductivity moves with temperature.',
      caveat: `A general law, not fitted to this chemistry or these cells. ${boardAir}`,
      value: can ? arrheniusR25(r0Raw, tempC) * 1000 : null,
      unit: 'mohm',
      primary: true,
    },
    {
      id: 'temp-cdr',
      label: 'CDR piecewise gains',
      basis: "Our Critical Design Review's four stated points: -20 °C 1.55x, 0 °C 1.20x, 25 °C 1.00x, 60 °C 0.95x, linear between them.",
      caveat: `Only four points, so the shape between and beyond them is assumed. This is the curve the firmware applies on-board. ${boardAir}`,
      value: can ? cdrR25(r0Raw, tempC) * 1000 : null,
      unit: 'mohm',
    },
    {
      id: 'temp-none',
      label: 'As measured',
      basis: 'The raw resistance, with no temperature correction at all.',
      caveat: 'Included to show the size of the correction - a cold crank reads high and condemns a sound battery - and the correction above is only as good as its input, which is engine-bay air at the board, not the electrolyte.',
      value: can ? r0Raw * 1000 : null,
      unit: 'mohm',
    },
  ];
}
