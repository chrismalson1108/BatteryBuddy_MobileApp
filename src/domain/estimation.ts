/**
 * State-of-charge and state-of-health estimation.
 *
 * DESIGN NOTE — why SoH is computed against the battery's OWN baseline:
 * Turning a measured internal resistance into an absolute CCA number requires an
 * empirical correlation that every tester manufacturer treats as proprietary and
 * that varies with plate design, chemistry and temperature. Any absolute figure
 * we print is therefore soft. But the *growth* of internal resistance relative to
 * the same battery's own first measurement is a direct, defensible degradation
 * signal — it cancels the unknown correlation constant entirely. So we anchor a
 * baseline at commissioning and report SoH as a ratio, falling back to the
 * absolute estimate (with a wider confidence band) only when no baseline exists.
 */

import { Chemistry } from '../device/contract';
import type { CrankEvent } from '../device/contract';
import {
  CRANK_FLOOR_V,
  ccaFactor,
  chargeAcceptance,
  ocvFromSoc,
  restConfidence,
  socFromOcv,
  REST,
} from './chemistry';

/* ------------------------------------------------------------------ *
 * State of charge — coulomb counting fused with rested OCV
 * ------------------------------------------------------------------ */

export interface SocState {
  /** Fused estimate, 0..1. */
  soc: number;
  /** 0..1 — how much to trust `soc`. Falls as the integrator runs unanchored. */
  confidence: number;
  /** Seconds of continuous quiet, used for rest detection. */
  restedSeconds: number;
  /** Seconds since the estimate was last anchored to a trusted OCV reading. */
  secondsSinceAnchor: number;
  /** Net amp-hours accumulated since the last anchor (signed). */
  driftAh: number;
}

export function initialSocState(soc = 0.5, confidence = 0.2): SocState {
  return { soc, confidence, restedSeconds: 0, secondsSinceAnchor: 0, driftAh: 0 };
}

export interface SocStepInput {
  volts: number;
  amps: number;      // + into the battery
  tempC: number;
  dtSeconds: number;
  chemistry: Chemistry;
  /** Usable capacity in Ah at 25 °C (the battery's rated C20). */
  capacityAh: number;
}

/**
 * Advance the SoC estimate by one sample.
 *
 * Coulomb counting carries the estimate moment to moment; a rested OCV reading
 * pulls it back toward truth. The pull is proportional to how long the battery
 * has actually been quiet, so a reading taken 40 minutes after a drive nudges
 * gently while one taken overnight corrects hard.
 */
export function stepSoc(s: SocState, x: SocStepInput): SocState {
  const { volts, amps, tempC, dtSeconds, chemistry, capacityAh } = x;

  // --- rest tracking -------------------------------------------------
  const quiet = Math.abs(amps) < REST.currentThresholdA;
  const restedSeconds = quiet ? s.restedSeconds + dtSeconds : 0;

  // --- coulomb counting ----------------------------------------------
  // Charging is lossy; discharging is not. Applying efficiency only on the
  // charge side is what keeps the integrator from drifting optimistic.
  const efficiency = amps > 0 ? chargeAcceptance(s.soc, chemistry) : 1;
  const deltaAh = (amps * efficiency * dtSeconds) / 3600;
  let soc = s.soc + deltaAh / Math.max(1, capacityAh);
  soc = Math.max(0, Math.min(1, soc));

  const secondsSinceAnchor = s.secondsSinceAnchor + dtSeconds;
  let driftAh = s.driftAh + Math.abs(deltaAh);

  // Confidence decays as the integrator runs on its own. Full decay after
  // roughly a day of unanchored counting, or one full capacity of throughput.
  const timeDecay = Math.min(1, secondsSinceAnchor / 86400);
  const chargeDecay = Math.min(1, driftAh / Math.max(1, capacityAh));
  let confidence = Math.max(0.1, s.confidence * (1 - 0.5 * Math.max(timeDecay, chargeDecay) * (dtSeconds / 3600)));

  // --- OCV correction -------------------------------------------------
  const rc = restConfidence(restedSeconds);
  if (rc > 0 && quiet) {
    const ocvSoc = socFromOcv(volts, chemistry, tempC);
    // Blend gain: how fast we pull toward OCV. Scaled by rest confidence and by
    // how long this sample represents, capped so one sample cannot yank it.
    const gain = Math.min(0.25, rc * (dtSeconds / 600));
    soc = soc + (ocvSoc - soc) * gain;
    confidence = Math.min(1, confidence + rc * gain * 2);
    if (rc >= 1) {
      // Fully settled — treat this as a hard re-anchor.
      return { soc, confidence: Math.max(confidence, 0.9), restedSeconds, secondsSinceAnchor: 0, driftAh: 0 };
    }
  }

  return { soc, confidence, restedSeconds, secondsSinceAnchor, driftAh };
}

/** Human-readable qualifier so the UI never shows a precise-looking lie. */
export function socQuality(s: SocState): { label: string; detail: string } {
  if (s.confidence >= 0.85) return { label: 'Confirmed', detail: 'Measured at rest' };
  if (s.confidence >= 0.6) return { label: 'Good', detail: 'Tracked since last rest' };
  if (s.confidence >= 0.35) return { label: 'Estimated', detail: 'Battery has not rested recently' };
  return { label: 'Rough', detail: 'Needs a few hours parked to confirm' };
}

/* ------------------------------------------------------------------ *
 * Internal resistance and CCA
 * ------------------------------------------------------------------ */

/**
 * Internal resistance from a crank event, in ohms.
 *
 * Valid only because this hardware samples voltage and current SIMULTANEOUSLY
 * (ADS131M02). On a monitor that multiplexes one ADC between the two channels,
 * the sample skew during a 200 A/ms current slew produces a phase error that
 * swamps the measurement.
 */
export function internalResistance(e: Pick<CrankEvent, 'vRest' | 'vMin' | 'iPeak'>): number | null {
  const dV = e.vRest - e.vMin;
  const dI = Math.abs(e.iPeak);
  if (dI < 20 || dV <= 0) return null; // not a real crank
  return dV / dI;
}

/**
 * Empirical resistance -> CCA correlation. [RULE OF THUMB — this constant is the
 * soft part of the whole SoH chain and is why we prefer baseline ratios.]
 *
 * Derived from the SAE J537 definition: at the rated CCA the terminals must hold
 * 7.2 V for 30 s at -18 °C. Statically that gives CCA ≈ (OCV - 7.2) / R, but a
 * real battery's dynamic resistance under a 30 s load is substantially higher
 * than the millisecond-scale resistance seen during a crank, so the raw ratio
 * over-predicts badly. DERATE is the lumped correction.
 */
export const CCA_DERATE = 0.42;

export function ccaFromResistance(rOhm: number, tempC = 25, chemistry = Chemistry.Flooded): number {
  if (rOhm <= 0) return 0;
  const ocv = ocvFromSoc(1, chemistry, -18);
  const raw = (ocv - 7.2) / rOhm;
  // Measured warm, the battery looks better than it will at -18 °C.
  return Math.round((raw * CCA_DERATE) / Math.max(0.5, ccaFactor(tempC)));
}

/** The resistance a healthy new battery of this rating should show, in ohms. */
export function expectedNewResistance(ratedCca: number, chemistry = Chemistry.Flooded): number {
  const ocv = ocvFromSoc(1, chemistry, -18);
  return ((ocv - 7.2) * CCA_DERATE) / Math.max(1, ratedCca);
}

/* ------------------------------------------------------------------ *
 * State of health
 * ------------------------------------------------------------------ */

export interface SohInput {
  /** Most recent crank events, newest first. */
  cranks: CrankEvent[];
  ratedCca: number;
  chemistry: Chemistry;
  /** Resistance measured at commissioning, if the battery was new then. */
  baselineResistance?: number | null;
  installedAt?: number | null; // epoch seconds
  now?: number;                // epoch seconds
}

export interface SohResult {
  /** 0..1 overall health. */
  soh: number;
  confidence: number;
  /** Median measured resistance across recent cranks, ohms. */
  resistance: number | null;
  /** What that resistance implies in CCA terms. */
  estimatedCca: number | null;
  /** Which reference the ratio was taken against. */
  basis: 'baseline' | 'rated' | 'insufficient-data';
  band: 'good' | 'watch' | 'replace' | 'unknown';
  /** Contributing signals, for the "why" panel in the UI. */
  factors: { label: string; value: string; impact: number }[];
  monthsRemaining: number | null;
}

/** Industry practice is to condemn a starter battery below ~65-70% of rated CCA. */
export const SOH_REPLACE_BELOW = 0.65;
export const SOH_WATCH_BELOW = 0.8;

export function computeSoh(input: SohInput): SohResult {
  const { cranks, ratedCca, chemistry, baselineResistance, installedAt } = input;
  const now = input.now ?? Math.floor(Date.now() / 1000);
  const factors: SohResult['factors'] = [];

  // Use a median of recent valid cranks — a single cold-soaked start should not
  // condemn a battery, and a single warm one should not exonerate it.
  const recent = cranks.slice(0, 10);
  const resistances = recent.map(internalResistance).filter((r): r is number => r != null && r > 0).sort((a, b) => a - b);

  if (resistances.length === 0) {
    return {
      soh: 1, confidence: 0, resistance: null, estimatedCca: null,
      basis: 'insufficient-data', band: 'unknown',
      factors: [{ label: 'Cranking data', value: 'No crank events recorded yet', impact: 0 }],
      monthsRemaining: null,
    };
  }

  const resistance = resistances[Math.floor(resistances.length / 2)];
  const medianTemp = median(recent.map((c) => c.tempC).filter((t): t is number => t != null)) ?? 25;
  const estimatedCca = ccaFromResistance(resistance, medianTemp, chemistry);

  const reference = baselineResistance ?? expectedNewResistance(ratedCca, chemistry);
  const basis: SohResult['basis'] = baselineResistance ? 'baseline' : 'rated';

  // A battery is generally finished by the time resistance has roughly doubled.
  // Map ratio 1.0 -> 100% health, 2.0 -> 40% health, linearly then clamped.
  const ratio = resistance / Math.max(1e-6, reference);
  let soh = 1 - (ratio - 1) * 0.6;
  soh = Math.max(0, Math.min(1, soh));
  factors.push({
    label: 'Internal resistance',
    value: `${(resistance * 1000).toFixed(1)} mΩ vs ${(reference * 1000).toFixed(1)} mΩ ${basis === 'baseline' ? 'when new' : 'expected'}`,
    impact: soh - 1,
  });

  // Minimum crank voltage is an independent signal — a battery can show decent
  // resistance and still sag badly under the starter.
  const worstVMin = Math.min(...recent.map((c) => c.vMin));
  if (worstVMin < CRANK_FLOOR_V) {
    const penalty = Math.min(0.25, (CRANK_FLOOR_V - worstVMin) * 0.15);
    soh = Math.max(0, soh - penalty);
    factors.push({ label: 'Cranking voltage', value: `dipped to ${worstVMin.toFixed(2)} V`, impact: -penalty });
  } else {
    factors.push({ label: 'Cranking voltage', value: `holds ${worstVMin.toFixed(2)} V`, impact: 0 });
  }

  // Calendar age. Heat is what actually kills lead-acid, but age alone is a
  // useful prior — most starter batteries are done between 3 and 5 years.
  let ageMonths: number | null = null;
  if (installedAt) {
    ageMonths = (now - installedAt) / (30.44 * 86400);
    if (ageMonths > 36) {
      const penalty = Math.min(0.12, ((ageMonths - 36) / 24) * 0.12);
      soh = Math.max(0, soh - penalty);
      factors.push({ label: 'Age', value: `${(ageMonths / 12).toFixed(1)} years in service`, impact: -penalty });
    } else {
      factors.push({ label: 'Age', value: `${(ageMonths / 12).toFixed(1)} years in service`, impact: 0 });
    }
  }

  // Confidence grows with how many cranks we have and how consistent they are.
  const spread = resistances.length > 2 ? (resistances[resistances.length - 1] - resistances[0]) / resistance : 1;
  let confidence = Math.min(1, resistances.length / 8) * (1 - Math.min(0.6, spread));
  if (basis === 'rated') confidence *= 0.7; // no baseline => softer claim
  confidence = Math.max(0.05, confidence);

  const band: SohResult['band'] = soh < SOH_REPLACE_BELOW ? 'replace' : soh < SOH_WATCH_BELOW ? 'watch' : 'good';

  return {
    soh, confidence, resistance, estimatedCca, basis, band, factors,
    monthsRemaining: projectMonthsRemaining(cranks, reference, ageMonths),
  };
}

/**
 * Fit resistance growth over time and project when it crosses the condemn
 * threshold. Returns null when there is not enough spread to fit anything —
 * a made-up projection is worse than none.
 */
function projectMonthsRemaining(cranks: CrankEvent[], reference: number, ageMonths: number | null): number | null {
  const pts = cranks
    .map((c) => ({ t: c.epochS, r: internalResistance(c) }))
    .filter((p): p is { t: number; r: number } => p.t != null && p.r != null && p.r > 0)
    .sort((a, b) => a.t - b.t);
  if (pts.length < 6) return null;

  const spanDays = (pts[pts.length - 1].t - pts[0].t) / 86400;
  if (spanDays < 14) return null;

  // Least-squares slope of resistance against time (ohms per second).
  const n = pts.length;
  const mt = pts.reduce((s, p) => s + p.t, 0) / n;
  const mr = pts.reduce((s, p) => s + p.r, 0) / n;
  let num = 0, den = 0;
  for (const p of pts) { num += (p.t - mt) * (p.r - mr); den += (p.t - mt) ** 2; }
  if (den === 0) return null;
  const slope = num / den;
  if (slope <= 0) return ageMonths != null && ageMonths > 48 ? 12 : null; // not degrading measurably

  // Condemn threshold in resistance terms, from SOH_REPLACE_BELOW.
  const condemn = reference * (1 + (1 - SOH_REPLACE_BELOW) / 0.6);
  const current = pts[pts.length - 1].r;
  if (current >= condemn) return 0;
  const seconds = (condemn - current) / slope;
  const months = seconds / (30.44 * 86400);
  return months > 120 ? null : Math.max(0, Math.round(months));
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}
