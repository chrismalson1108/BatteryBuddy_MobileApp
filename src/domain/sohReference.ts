/**
 * The health reference constants and the CDR temperature curve: a LEAF module
 * (no imports), moved verbatim out of sohEstimation.ts (B3.3).
 *
 * ⚠️ WHY A LEAF. bands.ts and provenance.ts read these at module load, and
 * sohEstimation.ts now needs bands.ts (the rank interval, the settling bound,
 * sohTerms) and qualifier.ts. With the constants left in sohEstimation.ts that
 * is a load cycle - sohEstimation -> bands -> provenance -> sohEstimation -
 * and whichever module loads first reads `undefined` for CCA_DERATE_PLAUSIBLE
 * and throws. sohEstimation.ts re-exports every name here, so the estimation
 * barrel, the ratchet lock and every importer keep their paths.
 * __tests__/sohUniversality.test.ts loads each of the three modules first in a
 * fresh registry.
 */

/**
 * Lumped empirical constant tying 25 °C internal resistance to a CCA rating.
 *
 * From the SAE J537 definition — at its rated CCA the battery must hold 7.2 V
 * for 30 s at -18 °C — the static relationship is CCA ~= (OCV - 7.2) / R. A
 * real battery's resistance under a 30 s load is much higher than the
 * millisecond-scale resistance seen during a crank, so the raw ratio
 * over-predicts badly. CCA_DERATE is that correction, lumped into one number.
 *
 * [RULE OF THUMB] This is the softest link in the whole SoH chain, which is
 * precisely why health is reported as a ratio against the battery's own
 * baseline wherever one exists — the ratio cancels this constant entirely.
 */
export const CCA_DERATE = 0.42;

/**
 * How far a rated-basis health figure moves if CCA_DERATE is wrong.
 *
 * ⚠️ EVERY RATED-BASIS HEALTH NUMBER THIS PRODUCT HAS SHOWN RIDES ON 0.42,
 * and no battery has ever calibrated it (W2-139): baseline_resistance is NULL
 * on every battery in the database. Lukesmobile's 70.3 % reads 58.6 % at a
 * derate of 0.35 - across the 65 % replace line - and 83.7 % at 0.50. The
 * headline is not changed; the band it could plausibly sit in is shown beside
 * it. 0.35 and 0.50 are the plausible edges of the rule of thumb, not a
 * confidence interval. Validation needs one battery of known CCA (OPEN_WORK).
 */
export const CCA_DERATE_PLAUSIBLE = { lo: 0.35, hi: 0.50 } as const;

/**
 * The fixed endpoints of the rule of thumb: a full 12 V block at 12.6 V, the
 * SAE J537 7.2 V cutoff. R_new(cca) = (12.6 - 7.2) * CCA_DERATE / cca =
 * 2.268 / cca ohm. Decision D3, 2026-10-01.
 *
 * ⚠️ THE 12.6 V IS A CONSTANT, NOT ocvFromSoc(1, chem, -18 C). It used to be
 * the latter, which coupled every health figure to the OCV table AND to the
 * tempco: D1's sign fix alone would have moved R_new from 12.795 V to
 * 12.594 V and every SOH on screen by about 3.6 % with no decision having been
 * made about health. The firmware (est::rNewRuleOfThumb) uses the same
 * constant, and __tests__/sohVectors.test.ts pins both to one fixture.
 */
export const SOH_REFERENCE_V = 12.6;
export const SOH_CUTOFF_V = 7.2;

/**
 * THE health formula, as a fraction, from rho = R25 / R_ref:
 *   SOH = clamp(2 - rho, 0, 1)
 * 100 % at R25 == R_ref, 50 % at 1.5 R_ref, 0 % at 2 R_ref and beyond.
 *
 * ⚠️ FIRMWARE 0.40.0 REDEFINED IT (Chris, req #13, 2026-10-27; firmware PR
 * #42) AND THE TWO SIDES MUST MOVE TOGETHER. Until then both published the D3
 * ratio clamp(R_ref / R25, 0, 1); est::sohRatioPct in src/Estimate.h now
 * computes clamp(100 * (2 - R25 / R_new), 0, 100). __tests__/sohVectors.test.ts
 * pins this against the same golden rows as firmware test/soh_vectors.cpp.
 * The thresholds in sohEstimation.ts are restated at the same resistance.
 */
export function sohFromRatio(rho: number): number {
  return Math.max(0, Math.min(1, 2 - rho));
}

/**
 * R25 / R_ref for a health fraction: the inverse of sohFromRatio on its
 * unclamped range. At a clamped 0 the true ratio is 2 OR MORE, and at a
 * clamped 1 it is 1 or less: pass the figure's own rho to the helpers below
 * whenever it is known, else this edge value is used, which makes a term at
 * least as wide as the truth.
 */
export function ratioFromSoh(v: number): number {
  return 2 - Math.max(0, Math.min(1, v));
}

/**
 * Health after the battery's R25 / R_ref is multiplied by `m`: a resistance
 * error of a fraction u is m = 1 + u; a reference error is m = 1 / (1 + u).
 * Exact and clamped - health is linear in rho, so nothing here is first-order.
 */
export function sohScaledR(v: number, m: number, rho: number = ratioFromSoh(v)): number {
  return sohFromRatio(termRho(rho) * m);
}

/**
 * The rho a term is sized at: the figure's own, held to [1, 2].
 * ⚠️ NEVER NARROWER THAN THE EDGE (code review, E8). Beyond a clamp the true
 * rho would size every term to ZERO - 0.9 R_ref reads an exact 100 %, 2.5
 * R_ref an exact 0 % - and a zero-width range must never be shown as exact.
 * At the edge value a term is as wide as the D3 ratio's v x f at 100 %, or
 * wider; inside the clamps it is the figure's own rho, unchanged.
 */
export function termRho(rho: number): number {
  return Number.isFinite(rho) ? Math.max(1, Math.min(2, rho)) : 2;
}

/**
 * The two sides of a term for a fractional error `f` in R25 (or, to the same
 * order, in R_ref), as health fractions: R25 (1 + f) reads lower, R25 (1 - f)
 * higher. Unclamped that is rho f on each side - under the D3 ratio it was
 * v f - so the same resistance scatter is a WIDER band in points than it was:
 * rho is at least 1. Sized at termRho, so a clamped figure keeps its edge
 * width (one side may still be 0 at the very edge, as v x f was at 100 %).
 */
export function sohRTerm(v: number, f: number, rho: number = ratioFromSoh(v)): { lo: number; hi: number } {
  const r = termRho(rho);
  const at = 2 - r;   // the figure the term is sized from: v inside the clamps, the edge outside them
  return {
    lo: Math.max(0, at - sohFromRatio(r * (1 + f))),
    hi: Math.max(0, sohFromRatio(r * (1 - f)) - at),
  };
}

/**
 * The Critical Design Review specifies FOUR stated gains rather than a
 * continuous law: -20 C 1.55x, 0 C 1.20x, 25 C 1.00x, 60 C 0.95x.
 *
 * ⚠️ THIS IS THE PRIMARY CURVE SINCE B3.3 (D14), AND ARRHENIUS IS REJECTED BY
 * THIS BATTERY'S DATA. On 733a's 68 admitted starts the CDR-normalised R25
 * scatters 2.48 % (CV) against 13.65 % for Arrhenius (beta 1500 K), and 2.4 %
 * against 11.5 % on starts after 8 h of rest (plan B2.2, data review 4.4):
 * Arrhenius assumes about 1.5 %/°C where the data show under 0.2 %/°C at
 * 21-67 °C. Both stay visible (Chris's "show both", 2026-09-25); the CDR row
 * leads.
 *
 * Piecewise-LINEAR between the four points and clamped outside them. A
 * polynomial through four points curls away at the ends and there is no data
 * out there to justify the shape it would invent. Below 21 °C (the coldest
 * valid crank on record is 21.25 °C) the curve is unchecked, and
 * bands.cdrCurveUncertainty widens the interval instead (SOH-6, C11).
 *
 * ⚠️ IT MUST STAY BYTE-FOR-BYTE EQUIVALENT TO tempFactor() IN THE FIRMWARE'S
 * src/Estimate.h. The device normalises on-board and the app normalises for
 * display; if the two curves drift, the same crank reads differently depending
 * on which side computed it, and nothing on screen says why.
 * __tests__/tempMethods.test.ts pins them together.
 *
 * Returns the DIVISOR: r25 = rMeasured / factor(T).
 */
export function cdrTempFactor(tempC: number): number {
  if (tempC <= -20) return 1.55;
  if (tempC <= 0)   return 1.55 + (tempC - -20) * (1.20 - 1.55) / 20;
  if (tempC <= 25)  return 1.20 + (tempC -   0) * (1.00 - 1.20) / 25;
  if (tempC <= 60)  return 1.00 + (tempC -  25) * (0.95 - 1.00) / 35;
  return 0.95;
}
