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
