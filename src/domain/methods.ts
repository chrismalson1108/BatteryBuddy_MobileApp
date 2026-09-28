/**
 * The same quantity, computed several ways, so the team's algorithm can be
 * judged against the obvious alternatives instead of asserted over them.
 *
 * ⚠️ EVERY METHOD CARRIES ITS OWN "WHY" AND ITS OWN CAVEAT. A screen showing
 * three numbers labelled SOH 82% / 91% / 74% with no explanation is worse than
 * showing one, because it looks like disagreement rather than like three
 * different questions being answered. Each entry says what it measures and
 * where it is weak.
 *
 * ⚠️ AND A METHOD THAT CANNOT BE COMPUTED RETURNS null RATHER THAN A GUESS.
 * Missing inputs are the normal case here - no rating entered yet, no rested
 * OCV recorded, one crank rather than the several a trend needs - and a
 * comparison screen that fills the gaps with plausible numbers is the one place
 * a fabricated value would be taken most seriously.
 */

// The two temperature curves live in estimation.ts and are imported rather
// than restated here. This module is otherwise dependency-free, but a second
// copy of a curve is how the app's normalisation and the firmware's drift
// apart - which is the exact defect this comparison was added to expose.
import { resistanceAt25C as arrheniusR25, resistanceAt25C_Cdr as cdrR25 } from './estimation';
import { ocvEstimates, type RestPoint } from './ocvFit';

export interface MethodResult {
  id: string;
  label: string;
  /** One line: what this method actually measures. */
  basis: string;
  /** Its known weakness, stated on the same screen as its number. */
  caveat: string;
  /** null when the inputs are not there. Never a fallback. */
  value: number | null;
  unit: '%' | 'days' | 'mohm' | 'volts';
  /** The team's own algorithm, to be rendered as the headline. */
  primary?: boolean;
}

/* ------------------------------------------------------------------ *
 * State of charge
 * ------------------------------------------------------------------ */

export interface SocInputs {
  /** Continuous coulomb count from the monitor, percent. */
  coulombPct: number | null;
  /** Most recent RESTED open-circuit voltage, volts. */
  restedOcv: number | null;
  /** Terminal voltage right now — not rested, and that is the point. */
  liveVolts: number | null;
}

/** CDR: rested Voc maps near-linearly, 11.82 V empty to 12.80 V full. */
export function socFromOcv(ocv: number): number {
  return Math.max(0, Math.min(100, ((ocv - 11.82) / (12.80 - 11.82)) * 100));
}

export function socMethods(i: SocInputs): MethodResult[] {
  const out: MethodResult[] = [
    {
      id: 'coulomb',
      label: 'Coulomb counting',
      basis: 'Charge in and out, integrated continuously and corrected against rested voltage.',
      caveat: 'Drifts between corrections; needs the monitor to have been powered throughout.',
      value: i.coulombPct,
      unit: '%',
      primary: true,
    },
    {
      id: 'ocv',
      label: 'Rested voltage',
      basis: 'Open-circuit voltage after the battery has genuinely settled.',
      caveat: 'Only valid at rest — and a car is rarely rested when you want to know.',
      value: i.restedOcv != null ? socFromOcv(i.restedOcv) : null,
      unit: '%',
    },
    {
      id: 'terminal',
      label: 'Terminal voltage',
      basis: 'The same curve applied to the voltage right now, with no rest.',
      caveat: 'Reads low under any load and high while charging. Shown to make that error visible, not to be trusted.',
      value: i.liveVolts != null ? socFromOcv(i.liveVolts) : null,
      unit: '%',
    },
  ];
  return out;
}

/* ------------------------------------------------------------------ *
 * State of health
 * ------------------------------------------------------------------ */

export interface SohInputs {
  /** Temperature-normalised internal resistance, ohms. Arrhenius. */
  r0At25: number | null;
  /** The battery's rating as commissioned. */
  ratedCca: number | null;
  /** The monitor's own CCA estimate from the last crank. */
  measuredCca: number | null;
  /**
   * The SAME resistance normalised with the CDR's piecewise gains instead.
   *
   * ⚠️ PASSED IN RATHER THAN DERIVED HERE because this module has no
   * temperature: r0At25 arrives already normalised, and re-deriving a raw
   * resistance by inverting one curve to apply the other would compound both
   * approximations. The caller has the raw crank and its temperature.
   */
  r0At25Cdr?: number | null;
}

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
 * ⚠️ AND IT AGREES WITH OUR OWN DERIVATION TO WITHIN ~5 %, which is the real
 * finding and the opposite of the one that was recorded. expectedNewResistance
 * is (12.6 - 7.2) * CCA_DERATE / CCA = 2.268 / CCA ohm = 2268 / CCA mOhm
 * against the CDR's 2160. So the CDR's single published number and this repo's
 * 0.42 derate are the same correction - the 30 s CCA endpoint scaled down to
 * the millisecond resistance a crank actually sees - arrived at independently.
 */
export const R_NEW_CDR_SLIDE = (cca: number) => 2.160 / cca;

/**
 * ⚠️ NOT CLAMPED, AND THAT IS THE WHOLE POINT ON THIS SCREEN. Clamping to
 * 0-100 made the CDR-slide method return exactly 100% for a healthy battery -
 * identical to the derived method - so a comparison built to expose the
 * difference between them showed none at all. The unclamped 199.8% IS the
 * finding. The headline gauge clamps for display; the comparison table must
 * not, or it silently agrees with everything.
 */
function sohFrom(r0: number, rNew: number): number {
  return 100 - ((r0 - rNew) / rNew) * 100;
}

export function sohMethods(i: SohInputs): MethodResult[] {
  const { r0At25, ratedCca, measuredCca } = i;
  const can = r0At25 != null && ratedCca != null && ratedCca > 0;
  return [
    {
      id: 'r0-endpoint',
      label: 'Resistance vs rating',
      basis: 'Measured R₀ against (V − 7.2)/CCA, the resistance implied by the CCA definition.',
      caveat: 'Needs a crank taken warm, rested and above 70% charge.',
      value: can ? sohFrom(r0At25!, R_NEW_ENDPOINT(ratedCca!)) : null,
      unit: '%',
      primary: true,
    },
    {
      id: 'r0-cdr-slide',
      label: 'Resistance vs 2160/CCA',
      basis: 'The CDR slide as printed, read as milliohms.',
      caveat: 'The CDR\'s published constant, in milliohms. Agrees with the derived method above to within about 5%.',
      value: can ? sohFrom(r0At25!, R_NEW_CDR_SLIDE(ratedCca!)) : null,
      unit: '%',
    },
    {
      id: 'r0-endpoint-cdr',
      label: 'Resistance vs rating, CDR temperature curve',
      basis: "Same as above, but R₀ normalised with the CDR's four stated gains rather than Arrhenius.",
      caveat: 'Agrees with the method above near 25 °C and diverges as the crank gets hotter or colder.',
      value: i.r0At25Cdr != null && ratedCca != null && ratedCca > 0
        ? sohFrom(i.r0At25Cdr, R_NEW_ENDPOINT(ratedCca)) : null,
      unit: '%',
    },
    {
      id: 'cca-ratio',
      label: 'Cranking amps delivered',
      basis: 'What the battery actually managed on the last crank, against its rating.',
      caveat: 'Depends on how hard the starter pulled, so it moves with the engine and the weather.',
      value: measuredCca != null && ratedCca ? Math.max(0, Math.min(100, (measuredCca / ratedCca) * 100)) : null,
      unit: '%',
    },
  ];
}

/* ------------------------------------------------------------------ *
 * End of life
 * ------------------------------------------------------------------ */

export interface EolInputs {
  /** Ohms per day, from the filtered R₀ trend. */
  dR0PerDay: number | null;
  r0At25: number | null;
  ratedCca: number | null;
  /** SOH readings over time, for a straight-line fit. */
  sohHistory: { t: number; soh: number }[];
}

export function eolMethods(i: EolInputs): MethodResult[] {
  let byResistance: number | null = null;
  if (i.dR0PerDay != null && i.dR0PerDay > 0 && i.r0At25 != null && i.ratedCca) {
    const rDead = 2 * R_NEW_ENDPOINT(i.ratedCca);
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
      basis: 'How fast R₀ is climbing, extrapolated to twice its healthy value.',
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
  return [
    {
      id: 'temp-arrhenius',
      label: 'Arrhenius (beta 1500 K)',
      basis: 'A continuous exponential law, the standard physical model for how electrolyte conductivity moves with temperature.',
      caveat: 'A general law, not fitted to this chemistry or these cells.',
      value: can ? arrheniusR25(r0Raw, tempC) * 1000 : null,
      unit: 'mohm',
      primary: true,
    },
    {
      id: 'temp-cdr',
      label: 'CDR piecewise gains',
      basis: "Our Critical Design Review's four stated points: -20 °C 1.55x, 0 °C 1.20x, 25 °C 1.00x, 60 °C 0.95x, linear between them.",
      caveat: 'Only four points, so the shape between and beyond them is assumed. This is the curve the firmware applies on-board.',
      value: can ? cdrR25(r0Raw, tempC) * 1000 : null,
      unit: 'mohm',
    },
    {
      id: 'temp-none',
      label: 'As measured',
      basis: 'The raw resistance, with no temperature correction at all.',
      caveat: 'Included to show the size of the correction - a cold crank reads high and condemns a sound battery.',
      value: can ? r0Raw * 1000 : null,
      unit: 'mohm',
    },
  ];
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
 * All six estimate the SAME quantity - the 12-hour rested OCV at 25 C - so the
 * column is directly comparable. See src/domain/ocvFit.ts for why that horizon
 * rather than an asymptote at infinity.
 */
export function ocvMethods(rest: RestPoint[]): MethodResult[] {
  return ocvEstimates(rest).map((e) => ({
    id: e.id,
    label: e.label,
    basis: e.basis,
    caveat: e.caveat
      + (e.fitRmsMv != null ? ` Fit residual ${e.fitRmsMv.toFixed(2)} mV.` : ''),
    value: e.volts,
    unit: 'volts' as const,
    primary: e.id === 'cdr-aitken-raw',
  }));
}
