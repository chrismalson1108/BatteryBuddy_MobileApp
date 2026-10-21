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
  expectedNewResistance, ccaFromResistance, internalResistance, SOH_REPLACE_BELOW,
  type ChangeSinceStart, type SohResult, type SohSubset,
} from './estimation';
import { measuredRInt, type Chemistry, type CrankEvent } from '../device/contract';
import type { MethodResult } from './methodsCore';
import { qualify } from './qualifier';
import { DQ_POLICY, isDqKind } from './dataQuality';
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
    /** The live data-quality kinds over the crank (fleetHealth's marks): one that excludes 'temperature' voids tempC. */
    & { dqKinds?: readonly string[] }) | null;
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
 * SUPERSEDED by decision D3 (2026-10-01) and kept only as a labelled comparison.
 */
export function sohCdrLinearPct(r0: number, rNew: number): number {
  return Math.max(0, Math.min(100, 100 - ((r0 - rNew) / rNew) * 100));
}

/**
 * ⚠️ NOT CLAMPED, AND THAT IS THE WHOLE POINT ON THIS SCREEN. computeSoh clamps
 * at 100 % for the headline; a comparison that clamped would make a battery
 * better than the rule of thumb predicts read exactly 100 % on every row and
 * hide the spread between references.
 */
function sohRatioPct(r25: number, rRef: number): number {
  return (rRef / r25) * 100;
}

const ARRHENIUS_REJECTED = 'Arrhenius (beta 1500 K) - rejected by this battery\'s data';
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
  const rows: MethodResult[] = [
    {
      id: 'r0-endpoint',
      label: 'Resistance ratio vs 2.268/CCA rule of thumb',
      basis: `model: resistance ratio; R₀ is the app’s own dV/|I| from the conversion at the voltage minimum, normalised with the CDR temperature curve from board temperature, divided into ${refName}. R_new is a rule of thumb (±30 %). This is the health figure’s own formula, from this crank alone.`,
      caveat: 'Needs a crank taken with a valid temperature, rested and above 70 % charge. Above 100 % means better than the rule of thumb predicts; the headline clamps there.',
      value: cdr != null && rRef != null ? sohRatioPct(cdr, rRef) : null,
      unit: '%',
      primary: true,
    },
    {
      id: 'r0-endpoint-arrhenius',
      label: `Same ratio, ${ARRHENIUS_REJECTED}`,
      basis: 'The same reference and mapping, with R₀ normalised by an Arrhenius law (beta 1500 K) instead of the CDR’s four gains.',
      caveat: ARRHENIUS_CAVEAT,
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
  if (c) {
    rows.push({
      id: 'board-rint',
      label: 'Board’s dV/dI (subtracts the pre-crank current)',
      basis: 'The monitor’s own r_int as stored with the crank, raw (not temperature-normalised). From firmware 0.31 it subtracts the current flowing just before the crank (+0.12-1.38 % against the app’s figure on 733a).',
      caveat: 'Shown beside the app’s own resistance, never in its place: every figure on this screen uses the app’s dV/|I| (SOH-14).',
      value: board != null ? board * 1000 : null,
      unit: 'mohm',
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
    }]);
    value = qualified.tier === 'withheld' ? null : w.monthsMid * DAYS_PER_MONTH;
  }
  return [
    {
      id: 'wear-trend',
      label: 'Wear trend (overnight starts, day means)',
      basis: `The slope of ln R25 (CDR curve) over local-day means of the overnight starts of the newest capture segment, extrapolated to the resistance at which health reads ${Math.round(SOH_REPLACE_BELOW * 100)} % (R_ref / ${SOH_REPLACE_BELOW}) - the headline’s own condemn point.`,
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
}

/**
 * ⚠️ THE CURVES DIVERGE SHARPLY AWAY FROM 25 C - by 15 points of SOH at 38 C
 * and 44 at 60 C - so every one is shown, each labelled with where it comes
 * from (Chris, 2026-09-25: "show both").
 *
 * ⚠️ CDR IS PRIMARY (SOH-6, D14, B3.3). It used to be Arrhenius, because it
 * was what the app computed everywhere else. On this battery's data the CDR
 * curve scatters 2.5 % crank to crank and Arrhenius 13.7 % (68 admitted
 * starts; 2.4 % against 11.5 % on rested starts), so Arrhenius is now labelled
 * rejected and stays visible as a comparison.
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
  return [
    {
      id: 'temp-cdr',
      label: 'CDR piecewise gains',
      basis: "Our Critical Design Review's four stated points: -20 °C 1.55x, 0 °C 1.20x, 25 °C 1.00x, 60 °C 0.95x, linear between them. The curve the headline and the firmware use.",
      caveat: `Only four points, so the shape between and beyond them is assumed; below 21 °C it has never been checked against data and the health interval widens there. ${boardAir}`,
      value: can ? cdrR25(r0Raw, tempC) * 1000 : null,
      unit: 'mohm',
      primary: true,
    },
    {
      id: 'temp-arrhenius',
      label: ARRHENIUS_REJECTED,
      basis: 'A continuous exponential law, the standard physical model for how electrolyte conductivity moves with temperature.',
      caveat: `${ARRHENIUS_CAVEAT} ${boardAir}`,
      value: can ? arrheniusR25(r0Raw, tempC) * 1000 : null,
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
    {
      id: 'temp-lag3h',
      label: 'R25 on lagged board temperature (3 h), estimate',
      basis: 'The same CDR curve, fed the board temperature smoothed over about 3 hours instead of the reading at the crank (B3.5).',
      caveat: 'Unvalidated against a battery-case sensor: an estimate shown beside the others, never used for the headline, an alert or a grade.',
      value: canLag ? cdrR25(r0Raw!, lag!) * 1000 : null,
      unit: 'mohm',
    },
  ];
}
