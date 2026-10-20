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

export * from './socEstimation';
export * from './sohEstimation';
