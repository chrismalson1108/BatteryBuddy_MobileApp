/**
 * State-of-health, end-of-life and temperature-normalisation methods.
 * Split verbatim out of methods.ts (B0.2 SEAMS); methods.ts re-exports
 * everything here, so importers keep the barrel path.
 *
 * B3.3: ONE RESISTANCE (SOH-14) - every row reads internalResistance(crank)
 * normalised with the CDR curve, and the board's own r_int is its own row;
 * the CDR curve leads and Arrhenius is labelled rejected (SOH-6, D14); the
 * three headline sets and "change since monitoring began" are rows with their
 * intervals (SOH-7, SOH-9); the end of life is the wear trend (SOH-11), with
 * the superseded per-crank regression kept as a row with no number (C29);
 * and an R25 on the lagged board temperature is a labelled, non-primary row
 * (TEM-9) that never feeds the headline.
 */

// The two temperature curves live in sohEstimation.ts and the OCV curve in
// chemistry.ts; both are imported rather than restated here. A second copy of
// a curve is how the app's normalisation and the firmware's drift apart.
import {
  resistanceAt25C as arrheniusR25, resistanceAt25C_Cdr as cdrR25,
  expectedNewResistance, ccaFromResistance, internalResistance, loadedStart, SOH_REPLACE_BELOW, SOH_REPLACE_RATIO,
  sohRTerm, sohScaledR,
  type ChangeSinceStart, type CrankMarks, type SohResult, type SohSubset,
} from './estimation';
import { measuredRInt, type Chemistry, type CrankEvent } from '../device/contract';
import type { MethodResult } from './methodsCore';
import { qualify, type Cap, type Qualified, type Term } from './qualifier';
import { DQ_POLICY, isDqKind } from './dataQuality';
import { cdrCurveUncertainty, crankRTerms, sohTerms } from './bands';
import { isUncheckedSegment } from './firmwareTimeline';
import { ARRHENIUS_R_SCATTER, CRANK_R_SIGMA } from './provenance';
import { crankRRefusal } from './crankRRefusal';
import type { WearTrend } from './wearTrend';

/* ------------------------------------------------------------------ *
 * State of health
 * ------------------------------------------------------------------ */

export interface SohInputs {
  /**
   * SOH-14: the crank the rows describe. When given, every resistance comes
   * from internalResistance(crank) (the app's dV/|I| from one conversion)
   * normalised with the CDR curve at its temperature, and the board's r_int
   * is shown in its own row - the legacy r0* fields below are ignored.
   */
  crank?: (Pick<CrankEvent, 'vRest' | 'vMin' | 'iPeak' | 'iAtVmin' | 'rInt' | 'tempC' | 'tempFrozen'>
    /** The firmware's flags (NO_START, REST_UNCERTAIN, CURRENT_CLIPPED refuse the resistance: crankRRefusal). */
    & Partial<Pick<CrankEvent, 'flags'>>
    /** E34: the capture uptime and the gap to the board's previous crank, which decide a loaded start (loadedStart). */
    & Partial<Pick<CrankEvent, 'uptimeMs'>> & Pick<CrankMarks, 'prevStartGapS'>
    /** The live data-quality kinds over the crank (fleetHealth's marks): one that excludes 'temperature' voids tempC. */
    & { dqKinds?: readonly string[] }) | null;
  /**
   * B5.4 review round 1: the crank's data-quality marks could not be read, so its windows are unknown and its
   * resistance is not shown (crankRRefusal fails closed, as the crank card and the crank screen do).
   */
  marksFailed?: boolean;
  /** DEPRECATED (C4, B4.1 passes `crank`): the resistance normalised with Arrhenius, ohms. */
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
  /** DEPRECATED (C4): the resistance normalised with the CDR's piecewise gains, ohms. */
  r0At25Cdr?: number | null;
  /** The battery's own commissioning baseline, ohms at 25 C. When present it is R_ref, as in computeSoh. */
  baselineResistance?: number | null;
  /** DEPRECATED (C4): raw resistance and its temperature, for the app-side CCA figure. */
  r0Raw?: number | null;
  tempC?: number | null;
  chemistry?: Chemistry;
  /** SOH-7: computeSoh's three labelled sets (rested headline, all measurement-grade, restarts). */
  subsets?: SohResult['subsets'] | null;
  /** SOH-9: changeSinceMonitoringBegan (null when it cannot be computed; absent: no row). */
  changeSinceStart?: ChangeSinceStart | null;
  /**
   * B5.4 (D2): the rating's provenance and the battery's domain, for the single-crank rows' Qualified - the
   * headline's own reference terms (bands.sohTerms). Unknown counts as outside the validated box (Rough at best).
   */
  ratedCcaSource?: 'label' | 'user' | 'catalog-midpoint' | 'barcode-title' | 'none' | null;
  groupRange?: { ccaMin: number; ccaMax: number } | null;
  ratedAh?: number | null;
  deviceId?: string | null;
}

/**
 * A withheld Qualified with its reason, for a row whose number cannot be qualified (B5.4, D2). The row keeps its
 * `value` for the arithmetic; MethodComparison shows '—' and "Not shown: <reason>".
 */
function withheldRow(quantity: Qualified['quantity'], reason: string): Qualified {
  return { quantity, value: null, lo: null, hi: null, tier: 'withheld', caps: [], terms: [], reason, unlocks: [] };
}

/**
 * ⚠️ B5.4 (D2): ONE CRANK'S HEALTH FIGURE, QUALIFIED AS THE HEADLINE IS - FROM ONE START. The rows "health vs
 * 2.268/CCA", "vs 2160/CCA" and "cranking amps implied, against the rating" printed bare percentages (the
 * Simulator check: no `qualified`). Each is a function of R25 / R_ref for this crank - linear, 2 - R25 / R_ref,
 * since firmware 0.40.0; `form: 'ratio'` for the implied-CCA row, R_ref / R25 - so its Qualified is the headline's
 * own reference terms (bands.sohTerms: the derate on the rated basis, the temperature curve, a catalogue rating;
 * the SOH_BOX caps; single-observation) with the rank interval replaced by this crank's own resistance terms
 * (back-to-back repeatability and crank-to-crank condition, as R's own band on the crank screen) and the
 * cold-curve width below 21 °C (as history.crankCcaShown), plus the unverified-shunt cap R carries. Above 100 %
 * (and, on the linear scale, below 0 %) a health figure has no band (qualify refuses it); that is said rather
 * than clamped.
 */
function singleCrankHealthQ(pct: number | null, a: {
  basis: 'rated' | 'baseline'; tempC: number | null; chem: Chemistry | null | undefined; ratedCca: number | null;
  i: SohInputs; extraCaps?: Cap[];
  /**
   * B5.4 review round 2: which temperature curve normalised R25. 'arrhenius' (the rejected comparison row) drops
   * the CDR curve's own error terms - temp-curve (2.4 %), r25-condition (2.36 %) and the CDR cold-curve width - and
   * carries the Arrhenius curve's measured crank-to-crank scatter instead (arrhenius-scatter, 13.7 %).
   */
  curve?: 'cdr' | 'arrhenius';
  /** 'linear' (default): 100 (2 - R25 / R_ref). 'ratio': 100 R_ref / R25, the implied-CCA row. */
  form?: 'linear' | 'ratio';
}): Qualified | undefined {
  if (pct == null || !Number.isFinite(pct)) return undefined;
  if (pct > 100) {
    return withheldRow('health_pct', 'above 100 % of the reference: a qualified health figure stops at 100 %, and this single-start figure is not clamped');
  }
  if (pct < 0) {
    return withheldRow('health_pct', 'below 0 %: the resistance is more than twice the reference, a qualified health figure stops at 0 %, and this single-start figure is not clamped');
  }
  const v = pct / 100;
  const ratio = a.form === 'ratio';
  // A fractional error f in R25, in points: f v each side under the ratio, exact on the linear scale (sohRTerm).
  const rPts = (f: number) => { const e = ratio ? { lo: f * v, hi: f * v } : sohRTerm(v, f); return { lo: e.lo * 100, hi: e.hi * 100 }; };
  const ref = sohTerms({
    form: ratio ? 'ratio' : 'linear',
    precisionLo: v, precisionHi: v, value: v, basis: a.basis,
    ratedCcaSource: a.i.ratedCcaSource ?? null, groupRange: a.i.groupRange ?? null, chem: a.chem ?? null,
    crankTemps: [a.tempC], ratedCca: a.ratedCca, ratedAh: a.i.ratedAh ?? null, deviceId: a.i.deviceId ?? null,
  });
  const arr = a.curve === 'arrhenius';
  const terms: Term[] = ref.terms.filter((t) => t.id !== 'soh-precision' && !(arr && t.id === 'temp-curve'));
  terms.push({ id: 'r-repeat', label: 'Back-to-back repeatability', kind: 'sigma', ...rPts(CRANK_R_SIGMA.repeat), resolved: true });
  terms.push(arr
    ? { id: 'arrhenius-scatter', label: 'Arrhenius crank-to-crank scatter (13.7 %)', kind: 'sigma', ...rPts(ARRHENIUS_R_SCATTER), resolved: true }
    : { id: 'r25-condition', label: 'Crank-to-crank condition', kind: 'sigma', ...rPts(CRANK_R_SIGMA.condition), resolved: true });
  const u = !arr && a.tempC != null ? cdrCurveUncertainty(a.tempC) : 0;
  if (u > 0) {
    // R25 may be (1 ± u) of the figure: the ratio R_ref/R25 may be 1/(1 ± u) of it; linear health is
    // 2 - (2 - v)(1 ± u), clamped.
    terms.push(ratio
      ? { id: 'cold-curve', label: 'CDR curve below 21 °C', kind: 'bound', lo: pct - pct / (1 + u), hi: u < 1 ? pct / (1 - u) - pct : Infinity, resolved: false }
      : { id: 'cold-curve', label: 'CDR curve below 21 °C', kind: 'bound', lo: Math.max(0, v - sohScaledR(v, 1 + u)) * 100, hi: Math.max(0, sohScaledR(v, 1 - u) - v) * 100, resolved: false });
  }
  const caps: Cap[] = [...new Set([...ref.caps, 'unverified-shunt' as Cap, ...(a.extraCaps ?? [])])];
  return qualify('health_pct', pct, terms, caps);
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
 * ⚠️ THE UNITS WERE THE BUG, NOT THE CDR (read as ohms it was 1000x too
 * large). ⚠️ AND IT SITS 4.8 % BELOW OUR OWN REFERENCE (2268 / CCA mOhm): the
 * same correction arrived at independently, so a row built on it reads about
 * 5 % LOWER than the headline, never equal.
 */
export const R_NEW_CDR_SLIDE = (cca: number) => 2.160 / cca;

/**
 * The CDR's LINEAR form, 100 - (R0 - R_new)/R_new * 100, clamped 0..100.
 * Since firmware 0.40.0 this IS the headline's arithmetic (sohFromResistance,
 * 100 (2 - R0 / R_new)); what stays superseded (D3) is pairing it with the raw
 * 5.4/CCA endpoint, the only row that still calls it.
 */
export function sohCdrLinearPct(r0: number, rNew: number): number {
  return Math.max(0, Math.min(100, 100 - ((r0 - rNew) / rNew) * 100));
}

/**
 * The headline formula, 100 (2 - R25 / R_ref) (firmware 0.40.0), UNCLAMPED.
 * ⚠️ NOT CLAMPED, AND THAT IS THE WHOLE POINT ON THIS SCREEN. computeSoh clamps
 * to 0-100 % for the headline; a comparison that clamped would make a battery
 * better than the rule of thumb predicts read exactly 100 % on every row and
 * hide the spread between references.
 */
function sohLinearPct(r25: number, rRef: number): number {
  return (2 - r25 / rRef) * 100;
}

const ARRHENIUS_REJECTED = 'Arrhenius (beta 1500 K) - rejected by this battery\'s data';
/** The reason an Arrhenius figure leads with (D14): shown for comparison, never used. */
export const ARRHENIUS_SHOWN_REASON = 'rejected by this battery\'s data (D14), shown for comparison';
/** Why an Arrhenius figure has no tier when its own scatter puts the range past the Rough bar (B5.4 review round 2). */
export const ARRHENIUS_NOT_USED_REASON =
  'rejected by this battery\'s data (D14), shown for comparison and not used: with its own crank-to-crank scatter (13.7 %) the range is wider than the Rough bar, so it has no tier';
/**
 * An Arrhenius figure's Qualified and display (D14: it stays visible, labelled rejected), on the method's OWN band.
 *  - Within the Rough bar: the Qualified as built (Rough at best, outside-validated-domain), its reason led by D14.
 *  - Past it: the Qualified stays withheld, with the reason above, and `comparisonOnly` asks MethodComparison to
 *    print the number untiered with "not used" (B5.4 review round 2: round 1 showed it Rough on the CDR curve's
 *    2.4 % / 2.36 % terms, a range that did not overlap the CDR row's for the same R25).
 */
function rejectedForComparison(q: Qualified): { qualified: Qualified; comparisonOnly?: string } {
  if (q.tier !== 'withheld') {
    return { qualified: { ...q, reason: q.reason ? `${ARRHENIUS_SHOWN_REASON}; ${q.reason}` : ARRHENIUS_SHOWN_REASON } };
  }
  // Only a range past the bar is shown for comparison; any other withholding (no rating, a value out of range) is not.
  if (q.reason !== 'the range is wider than the Rough bar') return { qualified: q };
  return { qualified: { ...q, reason: ARRHENIUS_NOT_USED_REASON }, comparisonOnly: ARRHENIUS_NOT_USED_REASON };
}
/** SOH-6 / D14: the measured case against Arrhenius, stated on every row that shows it. */
export const ARRHENIUS_CAVEAT =
  'Crank-to-crank scatter 13.7 % against 2.5 % for the CDR curve on 68 starts, and 11.5 % against 2.4 % on starts after 8 h or more of rest; it assumes about 1.5 %/°C where the data show under 0.2 %/°C at 21-67 °C.';

/**
 * One subset as a row: health on its median, with the subset's FULL Qualified
 * figure (computeSoh's `q`: rank interval + derate + temperature curve +
 * catalogue rating + SOH_BOX caps).
 *
 * ⚠️ NEVER THE RANK INTERVAL ALONE (B3.3 review). A Qualified built from the
 * precision term only made the overnight row 'confirmed' beside an
 * 'estimated' headline of the same number - a widened qualifier on a
 * rated-basis figure that rides on the unvalidated 0.42 derate. A subset
 * without computeSoh's `q` (a caller that built it bare) gets no Qualified;
 * its rank interval stays in the caveat as text.
 */
function subsetRow(id: string, label: string, basis: string, s: SohSubset | undefined): MethodResult {
  const ok = s != null && s.soh != null && s.n >= 3 && s.precisionLo != null && s.precisionHi != null;
  // ⚠️ A WITHHELD QUALIFIED WITHHOLDS THE NUMBER TOO (B3.3 review round 3).
  // The row used to keep `value` and drop only `qualified`, so it showed a
  // bare number its own Qualified refuses (range wider than the Rough bar).
  // The rank interval stays in the caveat as text, with the reason.
  const withheld = ok && s!.q != null && s!.q.value == null;
  const v = ok && !withheld ? s!.soh! * 100 : null;
  const q = ok && s!.q != null && s!.q.value != null ? s!.q : null;
  return {
    id, label, basis,
    caveat: s == null || s.n === 0 ? 'No such starts in the window.'
      : ok ? `${s.n} starts; rank interval ${Math.round(s.precisionLo! * 100)}-${Math.round(s.precisionHi! * 100)} % (${Math.round((s.coverage ?? 0) * 1000) / 10} % coverage), band ${s.band}.`
          + (withheld ? ' Withheld: the range with the reference terms is wider than the Rough bar.' : '')
        : `${s.n} start${s.n === 1 ? '' : 's'}: 3 are needed for a figure.`,
    value: v, unit: '%',
    ...(q ? { qualified: q } : {}),
  };
}

export function sohMethods(i: SohInputs): MethodResult[] {
  const { ratedCca, measuredCca } = i;
  const rated = ratedCca != null && ratedCca > 0 ? ratedCca : null;
  const rNew = rated != null ? expectedNewResistance(rated, i.chemistry) : null;
  const rRef = i.baselineResistance != null && i.baselineResistance > 0 ? i.baselineResistance : rNew;
  const refName = i.baselineResistance != null && i.baselineResistance > 0
    ? 'this battery’s own commissioning baseline' : 'the 2.268/CCA rule of thumb';
  // SOH-14: one resistance. With the crank in hand, every row reads the app's
  // own dV/|I| (CDR R25); the legacy normalised inputs are for older callers.
  const c = i.crank ?? null;
  // ⚠️ A TEMPERATURE THE GATE REFUSES IS NOT ONE TO NORMALISE AT (B3.3
  // review): frozen, or under any live annotation that excludes
  // 'temperature' (TEMP_INVALID, TEMP_STUCK_REPORTED, TEMP_ABSENT,
  // INTERLEAVED, BENCH, TEMP_FROZEN). The rows then read null, as for a
  // crank with no temperature.
  const tempRefused = c != null && (c.tempFrozen === true
    || (c.dqKinds ?? []).some((k) => isDqKind(k) && DQ_POLICY[k].purposes.includes('temperature')));
  const tC = c ? (tempRefused ? null : c.tempC ?? null) : i.tempC ?? null;
  const rApp = c ? internalResistance(c) : null;
  const raw = c ? (rApp != null && rApp > 0 ? rApp : null) : (i.r0Raw != null && i.r0Raw > 0 ? i.r0Raw : null);
  const cdr = c ? (raw != null && tC != null ? cdrR25(raw, tC) : null) : (i.r0At25Cdr != null && i.r0At25Cdr > 0 ? i.r0At25Cdr : null);
  const arr = c ? (raw != null && tC != null ? arrheniusR25(raw, tC) : null) : (i.r0At25 != null && i.r0At25 > 0 ? i.r0At25 : null);
  const appCca = raw != null && tC != null ? ccaFromResistance(raw, tC, i.chemistry) : null;
  const board = c ? measuredRInt(c.rInt) : null;
  // ⚠️ B5.4 (D6/D2): A START WHOSE RESISTANCE THE CRANK SCREEN WITHHOLDS HAS NO RESISTANCE ROW HERE EITHER.
  // Review round 1: the only refusal here was a window excluding 'crank_r' (the 10-18 ground test, D20/D40), so a
  // NO_START, REST_UNCERTAIN or clipped newest crank - lastMeasurableCrank does not filter them - still got three
  // health ratios "Rough" and the board's dV/dI "Estimated" beside a card that said "Resistance — no start". Now
  // the one rule (crankRRefusal: not a start, marks unread, a crank_r or current window, clipped, no start, rest
  // uncertain) withholds every resistance-derived row, with the same reason the card gives.
  const rWhy = c ? crankRRefusal(c, { marksFailed: i.marksFailed === true }) : null;
  const rExcludedWhy = rWhy == null ? null
    : /window$/.test(rWhy) && !/^current /.test(rWhy)
      ? `this start falls in a window excluded for crank resistance (${rWhy.replace(/ window$/, '')})`
      : `this start's resistance is not a measurement (${rWhy})`;
  const basis: 'rated' | 'baseline' = i.baselineResistance != null && i.baselineResistance > 0 ? 'baseline' : 'rated';
  // E34: a loaded start's single-start figures carry the cap every health figure that includes one carries.
  const loadedCaps: Cap[] = c != null && loadedStart(c) ? ['loaded-start'] : [];
  const healthQ = (pct: number | null, b: 'rated' | 'baseline', form: 'linear' | 'ratio' = 'linear'): Qualified | undefined => (rExcludedWhy && pct != null
    ? withheldRow('health_pct', rExcludedWhy)
    : singleCrankHealthQ(pct, { basis: b, tempC: tC, chem: i.chemistry, ratedCca: rated, i, form, extraCaps: loadedCaps }));
  // ⚠️ ARRHENIUS STAYS COMPUTED HERE (D14: "Arrhenius stays visible, labelled 'rejected by this battery's data'
  // ... keeps Chris's 'show both'"; section 1: CDR next to Arrhenius). B5.4 review round 1: the builder had
  // withheld it. Chris, 2026-10-22: the row itself is now hidden from the screen (the case against it is
  // one-sided, reversing 'show both') - vehicle/[id].tsx filters 'r0-endpoint-arrhenius' out of this
  // function's result before it reaches MethodComparison, so re-showing it is a one-line revert there.
  // ⚠️ ON ITS OWN BAND (review round 2). Round 1 gave it the primary row's terms - the CDR curve's 2.4 % and
  // 2.36 % - so a curve that scatters 13.7 % read Rough on a range that missed the CDR row's for the same crank.
  // Now: the reference terms (derate, catalogue rating), the repeat, the Arrhenius scatter, the cap
  // 'outside-validated-domain'. Past the Rough bar it would be shown untiered, "not used" (rejectedForComparison).
  const arrPct = arr != null && rRef != null ? sohLinearPct(arr, rRef) : null;
  const arrShown = (() => {
    if (arrPct == null) return undefined;
    if (rExcludedWhy) return { qualified: withheldRow('health_pct', rExcludedWhy) };
    const q = singleCrankHealthQ(arrPct, {
      basis, tempC: tC, chem: i.chemistry, ratedCca: rated, i, extraCaps: ['outside-validated-domain', ...loadedCaps], curve: 'arrhenius',
    });
    return q ? rejectedForComparison(q) : undefined;
  })();
  const primaryPct = cdr != null && rRef != null ? sohLinearPct(cdr, rRef) : null;
  const slidePct = cdr != null && rated != null ? sohLinearPct(cdr, R_NEW_CDR_SLIDE(rated)) : null;
  const ccaPct = appCca != null && rated != null ? (appCca / rated) * 100 : null;
  const boardQ: Qualified | undefined = board == null ? undefined
    : rExcludedWhy ? withheldRow('r_mohm', rExcludedWhy)
      : (() => { const b = crankRTerms(board * 1000); return qualify('r_mohm', board * 1000, b.terms, b.caps); })();
  const rows: MethodResult[] = [
    {
      id: 'r0-endpoint',
      label: 'Health vs 2.268/CCA rule of thumb',
      basis: `model: linear in resistance, 100 × (2 − R₂₅/R_ref) - 100 % at R_ref, 0 % at twice it; R₀ is the app’s own dV/|I| from the conversion at the voltage minimum, normalised with the CDR temperature curve from board temperature, against ${refName}. R_new is a rule of thumb (±30 %). This is the health figure’s own formula (the monitor’s since firmware 0.40), from this crank alone.`,
      caveat: 'Needs a crank taken with a valid temperature, rested and above 70 % charge. Above 100 % means better than the rule of thumb predicts, below 0 % worse than twice it; the headline clamps to 0-100 %.'
        + (loadedCaps.length ? ' This start was made with a load already flowing, so R₀ takes the change in current from that load (the monitor\'s own figure) and the row is Estimated at best.' : ''),
      value: primaryPct,
      unit: '%',
      primary: true,
      ...(healthQ(primaryPct, basis) ? { qualified: healthQ(primaryPct, basis) } : {}),
    },
    {
      id: 'r0-endpoint-arrhenius',
      label: `Same formula, ${ARRHENIUS_REJECTED}`,
      basis: 'The same reference and mapping, with R₀ normalised by an Arrhenius law (beta 1500 K) instead of the CDR’s four gains.',
      caveat: ARRHENIUS_CAVEAT,
      value: arrPct,
      unit: '%',
      // B5.4 (D2, review rounds 1-2): shown for comparison on its own band, Rough at best, else untiered (D14).
      ...(arrShown ?? {}),
    },
    {
      id: 'r0-cdr-slide',
      label: 'Health vs 2160/CCA (CDR slide)',
      basis: 'The CDR slide’s published constant, read as milliohms, as the reference for the same formula.',
      caveat: 'The CDR constant is 4.8 % below the derated reference above, so R₂₅/R_ref is 5 % higher and this row reads about 5-10 points lower (5 × R₂₅/R_new) - the two are the same correction arrived at independently, not independent confirmation.',
      value: slidePct,
      unit: '%',
      ...(healthQ(slidePct, 'rated') ? { qualified: healthQ(slidePct, 'rated') } : {}),
    },
    {
      id: 'r0-sae-endpoint',
      label: 'Health vs 5.4/CCA (superseded reference)',
      basis: 'The raw SAE J537 endpoint with no derate, through the CDR’s linear 100 − (R₀ − R_new)/R_new - the headline’s own arithmetic since firmware 0.40, against the endpoint firmware before 0.28 published its health on.',
      caveat: 'Comparison only, the reference superseded by D3: a 30 s, −18 °C endpoint applied to a millisecond resistance saturates at 100 % until the battery has degraded about 1.7x.',
      value: cdr != null && rated != null ? sohCdrLinearPct(cdr, R_NEW_ENDPOINT(rated)) : null,
      unit: '%',
      ...(cdr != null && rated != null ? { qualified: withheldRow('health_pct', 'superseded by decision D3 (a 30 s, -18 °C endpoint applied to a millisecond resistance)') } : {}),
    },
    {
      id: 'cca-ratio',
      label: 'Cranking amps implied, against the rating',
      basis: 'The app’s own CCA estimate from this crank’s resistance (2.268/R₂₅), as a fraction of the rated CCA: R_new/R₂₅, the ratio health was published as before firmware 0.40. The same constant as the primary row, read the other way.',
      caveat: `Not an independent measurement - it moves with the rule-of-thumb constant as the primary row does. It is a ratio, not the linear health above: the replace line is ${Math.round(SOH_REPLACE_RATIO * 100)} % here and ${Math.round(SOH_REPLACE_BELOW * 100)} % there, at the same resistance.`,
      value: ccaPct,
      unit: '%',
      ...(healthQ(ccaPct, 'rated', 'ratio') ? { qualified: healthQ(ccaPct, 'rated', 'ratio') } : {}),
    },
    {
      id: 'cca-device',
      label: 'Monitor’s "current to reach 7.2 V", against the rating',
      basis: 'The monitor’s own figure from the inrush instant: (V_rest − 7.2)/R with no derate. It is NOT a CCA and is not shown as one; it is here so the stored record can be read against the rating.',
      caveat: 'Depends on how hard the starter pulled and on the undated 5.4 V endpoint, so it reads 160-180 % of the rating on healthy batteries and is clamped at 100 % here.',
      value: measuredCca != null && rated != null ? Math.max(0, Math.min(100, (measuredCca / rated) * 100)) : null,
      unit: '%',
      // B5.4 (D2): not qualifiable against the rating - it is not a CCA, it reads 160-180 % of the rating on
      // healthy batteries, and the shown figure is a clamp. '—' with that reason, never a bare "100.0 %".
      ...(measuredCca != null && rated != null ? { qualified: withheldRow('cca', 'the monitor\'s inrush figure is not a CCA (no derate, the 5.4 V endpoint) and reads 160-180 % of the rating on healthy batteries, so it has no band against the rating') } : {}),
    },
  ];
  if (c) {
    rows.push({
      id: 'board-rint',
      label: 'Board’s dV/dI (subtracts the pre-crank current)',
      basis: 'The monitor’s own r_int as stored with the crank, raw (not temperature-normalised). From firmware 0.31 it subtracts the current flowing just before the crank (+0.12-1.38 % against the app’s figure on 733a).',
      caveat: 'Shown beside the app’s own resistance, never in its place: every figure on this screen uses the app’s dV/|I| (SOH-14).',
      value: board != null ? board * 1000 : null,
      unit: 'mohm',
      // B5.4 (D2): R with its qualifier, as the crank screen's (repeatability, condition, unverified shunt).
      ...(boardQ ? { qualified: boardQ } : {}),
    });
  }
  if (i.subsets) {
    rows.push(
      subsetRow('soh-rested', 'Overnight starts (8 h or more, the headline)',
        'The median of the newest 10 starts after 8 h or more of rest, in the newest capture segment, over the last 45 days: the CDR’s resistance condition. This is the headline.',
        i.subsets.rested),
      subsetRow('soh-all', 'All measurement-grade starts',
        'The median of the newest 10 measurement-grade starts of the segment, rested or not. Restarts read higher (+4.6 % soaked against warm on 733a), so this is a comparison, not the headline.',
        i.subsets.all),
      subsetRow('soh-restarts', 'Restarts within 8 h',
        'The median of the newest 10 measurement-grade starts within 8 h of the engine last running.',
        i.subsets.restarts),
    );
  }
  if (i.changeSinceStart !== undefined) {
    const x = i.changeSinceStart;
    rows.push({
      id: 'soh-change',
      label: 'Change since monitoring began (relative, not health)',
      basis: 'The median R25 of the newest 10 overnight starts over that of the first 10 in the same capture segment, as a percent change. It cancels the rating and the derate; it does not cancel the season.',
      caveat: x ? `${x.nFirst} first and ${x.nNewest} newest starts; interval ${((x.lo - 1) * 100).toFixed(1)} to ${((x.hi - 1) * 100).toFixed(1)} %.`
        // changeSinceMonitoringBegan needs the first 10 and the newest 10 to
        // share no start, so 20 in one segment (B3.3 review: the old text said 3 and 3).
        : 'Needs 20 overnight starts in one capture segment: the first 10 and the newest 10, none shared.',
      value: x ? (x.ratio - 1) * 100 : null,
      unit: '%',
    });
  }
  return rows;
}

/* ------------------------------------------------------------------ *
 * End of life
 * ------------------------------------------------------------------ */

export interface EolInputs {
  /** SOH-11: the wear trend (wearTrend.ts). The qualifier decides whether its months are shown. */
  wear?: WearTrend | null;
  /** DEPRECATED, IGNORED (C4): the screen's own per-crank slope; B4.1 passes `wear` instead. */
  dR0PerDay?: number | null;
  /** DEPRECATED, IGNORED (C4). */
  r0At25?: number | null;
  ratedCca?: number | null;
  baselineResistance?: number | null;
  /** DEPRECATED, IGNORED (C4, C29): the superseded health-regression row has no number. */
  sohHistory?: { t: number; soh: number }[];
}

const DAYS_PER_MONTH = 30.44;

export function eolMethods(i: EolInputs): MethodResult[] {
  const w = i.wear ?? null;
  let value: number | null = null;
  let qualified: ReturnType<typeof qualify> | undefined;
  if (w && w.status === 'published' && w.monthsMid != null && w.monthsLo != null && w.monthsHi != null) {
    // eol_months: shown only as a range, and withheld when the range is open
    // or wider than 10 to 1 (qualifier eolTier, plan B1.5).
    qualified = qualify('eol_months', w.monthsMid, [{
      id: 'eol-trend', label: 'Wear-trend slope ± 2 SE and the derate 0.35-0.50', kind: 'bound',
      lo: Math.max(0, w.monthsMid - w.monthsLo), hi: Math.max(0, w.monthsHi - w.monthsMid), resolved: true,
    }], isUncheckedSegment(w.segment) ? ['outside-validated-domain'] : []);
    value = qualified.tier === 'withheld' ? null : w.monthsMid * DAYS_PER_MONTH;
  }
  return [
    {
      id: 'wear-trend',
      label: 'Wear trend (overnight starts, day means)',
      basis: `The slope of ln R25 (CDR curve) over local-day means of the overnight starts of the newest capture segment, extrapolated to the resistance at which health reads ${Math.round(SOH_REPLACE_BELOW * 100)} % (R_ref / ${SOH_REPLACE_RATIO}) - the headline’s own condemn point.`,
      caveat: w ? w.reason : 'Needs 20 days of overnight starts spread over 90 days, a rising slope, and t of 2 or more.',
      value,
      unit: 'days',
      primary: true,
      ...(qualified ? { qualified } : {}),
    },
    {
      id: 'soh-regression',
      label: 'Health trend (superseded)',
      basis: 'superseded: per-crank OLS across capture breaks - refused (not robust)',
      caveat: 'A straight line through every crank’s health counted same-day cranks as independent and read the 0.29 capture step (+4.6 %) and a cold week as wear. Kept as a row so the comparison stays visible; it never shows a number.',
      value: null,
      unit: 'days',
    },
  ];
}


/* ------------------------------------------------------------------ *
 * Temperature normalisation - the curves, shown rather than chosen
 * ------------------------------------------------------------------ */

export interface TempInputs {
  /** Internal resistance exactly as measured, ohms. Not normalised. */
  r0Raw: number | null;
  /** The temperature it was measured at, Celsius. */
  tempC: number | null;
  /**
   * TEM-9: the lagged board temperature at the crank (batteryTemp.lagTempAt /
   * lagFromSeries, B3.5), when the caller has it. A side-by-side estimate
   * only: it never normalises the headline.
   */
  lagTempC?: number | null;
  /**
   * B5.4 review round 1: why this crank's resistance is not a measurement (crankRRefusal: not a start, marks
   * unread, a crank_r or current window, clipped, no start, rest uncertain), or null. When set, every mΩ row is
   * withheld with it - the SoH panel above withholds the same crank's rows for the same reason.
   */
  rRefused?: string | null;
}

/**
 * ⚠️ THE CURVES DIVERGE SHARPLY AWAY FROM 25 C - by 15 points of SOH at 38 C
 * and 44 at 60 C - so every one used to be shown, each labelled with where it
 * comes from (Chris, 2026-09-25: "show both"). Chris, 2026-10-22: reverses
 * that - the case against Arrhenius is one-sided, so vehicle/[id].tsx now
 * filters its row ('temp-arrhenius') out before the panel renders. It is
 * still built below so showing it again is just removing that filter.
 *
 * ⚠️ CDR IS PRIMARY (SOH-6, D14, B3.3). It used to be Arrhenius, because it
 * was what the app computed everywhere else. On this battery's data the CDR
 * curve scatters 2.5 % crank to crank and Arrhenius 13.7 % (68 admitted
 * starts; 2.4 % against 11.5 % on rested starts), so Arrhenius is now labelled
 * rejected and, while computed, no longer shown.
 */
export function tempMethods(i: TempInputs): MethodResult[] {
  const { r0Raw, tempC } = i;
  const can = r0Raw != null && r0Raw > 0 && tempC != null;
  // ⚠️ THE INPUT IS THE WEAK LINK, AND EVERY ROW SAYS SO (APP-03, W2-137).
  // Both curves model ELECTROLYTE temperature; what the P3T1755 measures is
  // the board, which follows engine-bay air within minutes while the battery
  // lags by hours.
  const boardAir = 'The temperature fed in is board temperature (follows engine-bay air within minutes; the battery lags by hours), not electrolyte.';
  const lag = i.lagTempC;
  const canLag = r0Raw != null && r0Raw > 0 && lag != null && Number.isFinite(lag);
  // ⚠️ B5.4: EVERY mΩ HERE CARRIES R'S QUALIFIER (the crank screen's: repeatability, condition, unverified shunt),
  // and a normalised one the CDR curve's width below 21 °C at its temperature (history.crankCcaShown's u). The
  // rejected Arrhenius row stays visible (D14) on its OWN 13.7 % scatter, not R's terms (review round 2): that is
  // past the Rough bar, so it is shown untiered and "not used", its reason led by "rejected by this battery's
  // data"; the lagged estimate is capped Rough as unvalidated against a battery-case
  // sensor (D50: beside the others, never used). Review round 1: a crank whose resistance is refused
  // (rRefused) has every mΩ row withheld with that reason.
  const refusedWhy = i.rRefused ? `this start's resistance is not a measurement (${i.rRefused})` : null;
  const rQ = (mOhm: number | null, atC: number | null, extra: Cap[] = []): Qualified | undefined => {
    if (mOhm == null || !Number.isFinite(mOhm)) return undefined;
    if (refusedWhy) return withheldRow('r_mohm', refusedWhy);
    const b = crankRTerms(mOhm);
    const u = atC != null ? cdrCurveUncertainty(atC) : 0;
    const terms: Term[] = [...b.terms];
    if (u > 0) terms.push({ id: 'cold-curve', label: 'CDR curve below 21 °C', kind: 'bound', lo: mOhm * u, hi: mOhm * u, resolved: false });
    return qualify('r_mohm', mOhm, terms, [...b.caps, ...extra]);
  };
  const cdrV = can ? cdrR25(r0Raw, tempC) * 1000 : null;
  const rawV = can ? r0Raw * 1000 : null;
  const lagV = canLag ? cdrR25(r0Raw!, lag!) * 1000 : null;
  const arrV = can ? arrheniusR25(r0Raw, tempC) * 1000 : null;
  // ⚠️ B5.4 review round 2: THE ARRHENIUS mΩ ON ITS OWN SCATTER, never the CDR curve's. Round 1 used rQ (R's
  // condition 2.36 % and the CDR cold-curve width), so at 40 °C a 5.5 mΩ crank read "Arrhenius 6.63-7.37 Rough"
  // beside "CDR 5.62 ± 0.3": two qualified ranges for one R25 that do not overlap. With the measured 13.7 % (2 sigma
  // 27.4 %, past the 25 % Rough bar) it has no tier anywhere, so it is shown untiered, "not used" (D14).
  const arrShown = (() => {
    if (arrV == null || !Number.isFinite(arrV)) return undefined;
    if (refusedWhy) return { qualified: withheldRow('r_mohm', refusedWhy) };
    const terms: Term[] = [
      { id: 'r-repeat', label: 'Back-to-back repeatability', kind: 'sigma', lo: CRANK_R_SIGMA.repeat * arrV, hi: CRANK_R_SIGMA.repeat * arrV, resolved: true },
      { id: 'arrhenius-scatter', label: 'Arrhenius crank-to-crank scatter (13.7 %)', kind: 'sigma', lo: ARRHENIUS_R_SCATTER * arrV, hi: ARRHENIUS_R_SCATTER * arrV, resolved: true },
    ];
    return rejectedForComparison(qualify('r_mohm', arrV, terms, ['unverified-shunt', 'outside-validated-domain']));
  })();
  return [
    {
      id: 'temp-cdr',
      label: 'CDR piecewise gains',
      basis: "Our Critical Design Review's four stated points: -20 °C 1.55x, 0 °C 1.20x, 25 °C 1.00x, 60 °C 0.95x, linear between them. The curve the headline and the firmware use.",
      caveat: `Only four points, so the shape between and beyond them is assumed; below 21 °C it has never been checked against data and the health interval widens there. ${boardAir}`,
      value: cdrV,
      unit: 'mohm',
      primary: true,
      ...(rQ(cdrV, tempC) ? { qualified: rQ(cdrV, tempC) } : {}),
    },
    {
      id: 'temp-arrhenius',
      label: ARRHENIUS_REJECTED,
      basis: 'A continuous exponential law, the standard physical model for how electrolyte conductivity moves with temperature.',
      caveat: `${ARRHENIUS_CAVEAT} ${boardAir}`,
      value: arrV,
      unit: 'mohm',
      // B5.4 review rounds 1-2 (D14): shown for comparison on its own scatter, untiered and "not used".
      ...(arrShown ?? {}),
    },
    {
      id: 'temp-none',
      label: 'As measured',
      basis: 'The raw resistance, with no temperature correction at all.',
      caveat: 'Included to show the size of the correction - a cold crank reads high and condemns a sound battery - and the correction above is only as good as its input, which is engine-bay air at the board, not the electrolyte.',
      value: rawV,
      unit: 'mohm',
      ...(rQ(rawV, null) ? { qualified: rQ(rawV, null) } : {}),
    },
    {
      id: 'temp-lag3h',
      label: 'R25 on lagged board temperature (3 h), estimate',
      basis: 'The same CDR curve, fed the board temperature smoothed over about 3 hours instead of the reading at the crank (B3.5).',
      caveat: 'Unvalidated against a battery-case sensor: an estimate shown beside the others, never used for the headline, an alert or a grade.',
      value: lagV,
      unit: 'mohm',
      ...(rQ(lagV, lag ?? null, ['outside-validated-domain']) ? { qualified: rQ(lagV, lag ?? null, ['outside-validated-domain']) } : {}),
    },
  ];
}
