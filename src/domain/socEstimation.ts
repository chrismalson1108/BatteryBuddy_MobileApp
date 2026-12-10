/**
 * State of charge: coulomb counting fused with rested OCV, the charge figure
 * the cards show, and the OCV bookkeeping. Split verbatim out of estimation.ts
 * (B0.2 SEAMS); estimation.ts re-exports everything here, so importers keep
 * the barrel path.
 */

import { Chemistry, TFlag } from '../device/contract';
import type { RawEstimatorState } from '../device/contract';
import {
  chargeAcceptance,
  isChemistry,
  restConfidence,
  socFromOcv,
  socFromOcvChecked,
  REST,
} from './chemistry';
import { isUnpopulatedRawState } from './rawState';
import { isImplausibleCurrentSample } from './plausibility';
import { TRUE_REST_S } from './restClock';
// Types only (erased): bands, qualifier and provenance import sohEstimation, which imports this module, so a
// VALUE import of any of them here would close a load-order cycle (provenance builds PROVENANCE from
// sohEstimation's constants at load). Their values are reached through socCharge() below, at call time.
import type { Qualified } from './qualifier';
import type * as SocChargeModule from './socCharge';

/**
 * The charge figure's qualifier logic (B3.2), loaded on first use. See the type-only imports above for why
 * this is not a static import: socCharge imports bands, and bands -> provenance -> sohEstimation -> here.
 */
let socChargeMod: typeof SocChargeModule | null = null;
function socCharge(): typeof SocChargeModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  if (!socChargeMod) socChargeMod = require('./socCharge') as typeof SocChargeModule;
  return socChargeMod;
}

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
  /**
   * Has this estimate ever been tied to a real measurement?
   *
   * ⚠️ FALSE MEANS THE NUMBER IS A PLACEHOLDER AND MUST NOT BE SHOWN. The seed
   * used to be a bare 0.5 with 20 % confidence, and 20 % renders as "Rough" -
   * which is a hedge on a number, not a refusal to give one. Luke installed on
   * a battery resting at 12.78 V, which is ~100 % on the flooded curve, and the
   * app told him 50 %. socFromOcv would have said 100.0 % from the first frame.
   *
   * A wrong number that looks right is the worst thing this project can
   * produce, and "Rough" is not enough of a warning to make one acceptable.
   */
  anchored: boolean;
  /**
   * False while the board temperature is not a measurement (null, NaN, the
   * board's TEMP_STUCK flag, a frozen run, a temperature annotation): the count
   * runs on with capacity factor 1.0 and NO OCV pull or re-anchor (plan B1.6,
   * D6). Absent on states saved before B1.6, and read as true.
   */
  tempValid?: boolean;
  /**
   * When the temperature stopped being a measurement, epoch s: the earliest of
   * what the caller knew (SocStepInput.invalidSinceS) and what this state
   * carried, else the first invalid step's nowS; null when unknown or valid.
   */
  tempInvalidSinceS?: number | null;
  /**
   * The SOC-7 count (plan B3.2): what the Charge figure shows for the phone.
   * Absent on states saved before B3.2 (no phone tier until a 12-hour rest or
   * a 12-hour seed). See PhoneCount.
   */
  count?: PhoneCount;
}

/**
 * ⚠️ TWO COUNTS IN ONE STATE, ON PURPOSE (B3.2, with C1/D51). The top-level
 * fields of SocState (soc, confidence, restedSeconds, anchored, ...) keep
 * TODAY's semantics exactly: the 30-minute OCV pull, seeds from any settled
 * row, the seed's rest clock carried. They are what alerts.ts reads, and D51
 * (pinned by the guard ratchet's alerts.socProducerVectors) says no alert may
 * become rarer - so they are not changed until B4.4 moves the alert gate.
 *
 * PhoneCount is the plan's SOC-7 count. The charge gauge (chargeFigure) and the
 * vehicle screen's methods panel show it and never the top-level fields.
 * ⚠️ NOT YET THE DIAGNOSTICS SCREEN: its "App SoC", "SoC confidence" and rest
 * timer still print the legacy fields; that screen is B4.3's (its spec: "App
 * SoC shows '—' unless anchored"), handed over in the B3.2 notes.
 *  - it pulls toward the OCV ONLY as a hard re-anchor, after SOC_ANCHOR_REST_S
 *    (12 h) of PHONE-OBSERVED quiet at a measured temperature; before that it
 *    only integrates (the 30-minute pull read +6.5 points high at 4 h);
 *  - quietS starts at 0 on every seed and every load: no rest clock is carried
 *    across a disconnect or out of a stored row;
 *  - it is seeded only from a reading rested 12 h (SEED_MIN_RESTED_S);
 *  - it counts only with a battery rating (capacityFor), never an assumed 60 Ah;
 *  - it skips any sample the current guard refuses or the caller excludes
 *    (plausibility.ts, DQ 'charge' purposes) and remembers that it did;
 *  - it keeps, since its anchor, what its band needs (bands.counterTerms):
 *    seconds per 1 °C of measured temperature, seconds at an unmeasured one,
 *    throughput, the coldest temperature, unobserved gaps.
 */
export interface PhoneCount {
  /** 0..1. Meaningful only when anchored. */
  soc: number;
  anchored: boolean;
  /** Seconds of continuous quiet this phone has watched; 0 after a seed, a load or any frame that was not quiet. */
  quietS: number;
  /** 'rested12h': this phone watched 12 h of quiet; 'seed12h': seeded from a reading rested 12 h. */
  anchorKind: 'rested12h' | 'seed12h' | null;
  anchorEpochS: number | null;
  /** Seconds parked (quiet) when the anchor reading was taken. */
  anchorParkedS: number | null;
  anchorTempC: number | null;
  anchorTempValid: boolean | null;
  anchorVoltsCalibrated: boolean | null;
  anchorVolts: number | null;
  /** The count's value at the anchor, 0..1 (for the counted change). */
  anchorSoc: number | null;
  /** Seconds since the anchor: counted + unobserved. */
  sinceAnchorS: number;
  /** Seconds this phone counted since the anchor, split by the temperature's validity. */
  countedS: number;
  validS: number;
  invalidS: number;
  /** Seconds whose current was refused (guard or exclusion): the charge then is unknown. */
  refusedS: number;
  /** Valid counted seconds per 1 °C bin, keyed by Math.floor(T) (in memory; not persisted). */
  tempBins: Record<string, number>;
  tMinC: number | null;
  tMaxC: number | null;
  /** Throughput since the anchor, Ah, both >= 0. */
  chargeAh: number;
  dischargeAh: number;
  /** Seconds since the anchor this phone did not observe (a disconnected gap, the age of a seed). */
  gapS: number;
  /** Counted seconds whose temperature record was lost (a reload without the bins). */
  unknownS: number;
  /**
   * ⚠️ SET WHILE THE GAP THIS COUNT RESTS ON HAS NOT BEEN CHECKED (B3.2 review round 2, C5). A count installed
   * at connect (a persisted one, or a 12-hour seed) rests on time nobody watched; the log of that time is
   * judged only after the connection's first sync (store.ts recheckCountGap). Until then this holds the gap's
   * start, epoch s, and the count is not shown (socCharge phoneCountQualified withholds it), so a drive in the
   * gap is never published as a measured figure. Cleared only by a clean check; a count re-anchored on
   * watched quiet starts without it. In memory only: the persisted mark (socPersist markGapUnverified)
   * re-arms it on the next connect.
   */
  gapUnverifiedFromS?: number | null;
}

/**
 * The SOC-7 rest: the phone pulls its count toward the OCV only after this
 * much phone-observed quiet, and then as a hard re-anchor. It IS the CDR's
 * 12-hour rested definition (restClock.ts TRUE_REST_S).
 */
export const SOC_ANCHOR_REST_S = TRUE_REST_S;
/** A stored reading seeds the count only when rested this long: 12 h less a minute of logging slack. */
export const SEED_MIN_RESTED_S = SOC_ANCHOR_REST_S - 60;
/**
 * soc_method of a row the phone writes from its own live terminal voltage (B3.2, OCV-10). One definition:
 * restReadings' PHONE_SOC_METHOD (B3.1), which isPhoneSocMethod reads back (B3.2 review round 5 note).
 */
export { PHONE_SOC_METHOD as PHONE_LIVE_SOC_METHOD } from './restReadings';

/** A count with nothing in it: unanchored, no quiet, nothing counted. */
export function emptyPhoneCount(): PhoneCount {
  return {
    soc: 0, anchored: false, quietS: 0, anchorKind: null, anchorEpochS: null, anchorParkedS: null,
    anchorTempC: null, anchorTempValid: null, anchorVoltsCalibrated: null, anchorVolts: null, anchorSoc: null,
    sinceAnchorS: 0, countedS: 0, validS: 0, invalidS: 0, refusedS: 0, tempBins: {}, tMinC: null, tMaxC: null,
    chargeAh: 0, dischargeAh: 0, gapS: 0, unknownS: 0,
  };
}

/**
 * The capacity the phone's count divides by: the rated Ah ('rated'), else
 * CCA/10 ('cca', the firmware's own fallback, Soc::setCapacity), else null -
 * and with null there is no phone count at all (plan B3.2: no assumed 60 Ah).
 */
export function capacityFor(battery: { rated_ah?: number | null; rated_cca?: number | null } | null | undefined):
  { ah: number; source: 'rated' | 'cca' } | null {
  const ah = battery?.rated_ah;
  if (ah != null && Number.isFinite(ah) && ah > 0) return { ah, source: 'rated' };
  const cca = battery?.rated_cca;
  if (cca != null && Number.isFinite(cca) && cca > 0) return { ah: cca / 10, source: 'cca' };
  return null;
}

/**
 * ⚠️ NO SOC UNTIL SOMETHING REAL EXISTS. The default is deliberately unanchored
 * rather than 0.5: callers that have a genuine rested OCV pass it in, and
 * callers that do not get a state the UI renders as "—".
 */
export function initialSocState(soc = 0.5, confidence = 0.2, anchored = false): SocState {
  return { soc, confidence, restedSeconds: 0, secondsSinceAnchor: 0, driftAh: 0, anchored };
}

/**
 * Seed from a rested open-circuit voltage the device actually measured.
 *
 * ⚠️ THIS DATA WAS ALREADY IN THE APP AND THE GAUGE IGNORED IT. Every sync
 * stores the board's own 30-minute rested anchor through DB.recordOcv, so a
 * true, device-measured state of charge is sitting in ocv_readings while the
 * headline renders a hardcoded half. No wire change and no new measurement is
 * needed to fix Luke's complaint - only reading what is already there.
 */
/**
 * Past this, a stored OCV is no longer worth showing as a charge estimate.
 *
 * ⚠️ MIRRORS THE FIRMWARE'S kMaxRestoreAgeS (SocStore.h), DELIBERATELY. Its
 * reasoning applies unchanged on this side: at the ~25 mA a healthy car pulls,
 * twelve hours is about 0.6 Ah - roughly 1% of a 60 Ah battery - and below the
 * counter's own drift. Past it the error stops being negligible, and an honest
 * "not measured" beats a confident wrong number on the screen someone checks
 * before deciding whether their car will start.
 *
 * ⚠️ THAT REASONING HOLDS ONLY FOR A ZEROED CURRENT CHANNEL; unzeroed boards
 * have read 0.18-0.27 A parked, which is 2.2-3.2 Ah, about 4-6.5 % of a 50 Ah
 * battery, in the same twelve hours.
 */
export const MAX_OCV_SEED_AGE_S = 12 * 3600;

/**
 * An anchored state from a rested OCV at a MEASURED temperature. There is no
 * 25 C default any more (D6): the one production caller, seedSocFromOcv,
 * refuses an absent temperature before it gets here.
 */
export function socStateFromOcv(
  volts: number, chemistry: Chemistry, tempC: number, restedSeconds = 0,
): SocState {
  return {
    soc: socFromOcv(volts, chemistry, tempC),
    // A rested OCV is the strongest anchor this system has; restConfidence
    // decides how strong, so a 30-minute rest and a 12-hour one differ.
    confidence: Math.max(0.35, restConfidence(restedSeconds)),
    restedSeconds,
    secondsSinceAnchor: 0,
    driftAh: 0,
    anchored: true,
  };
}

/**
 * The ONE guarded seed from a stored OCV row, for every call site.
 *
 * ⚠️ TWO CALL SITES DIVERGED (W1-071). refreshFleet refused a row older than
 * MAX_OCV_SEED_AGE_S and carried its age; connectTo seeded from a row of ANY
 * age and reset secondsSinceAnchor to 0, so a fresh phone could show a weeks-
 * old voltage as "Confirmed - Measured at rest" with the decay clock restarted.
 * Both now call this. Returns null for no row, a row from the future, a row
 * past the seed age, or a chemistry the app has no curve for.
 *
 * ⚠️ AND NULL FOR A ROW WHOSE TEMPERATURE IS NOT A MEASUREMENT (plan B1.6,
 * D6). This read `row.temp_c ?? 25`, so a reading from a board whose sensor
 * never answered seeded the gauge as if it were 25 C - 26 mV, 3-4 points, at
 * 5 C. A null or non-finite temp_c, or `opts.tempValid === false` (the
 * caller's ocvTempValid verdict: the board's TEMP_STUCK flag, a frozen run, a
 * temperature annotation), seeds nothing.
 */
export function seedSocFromOcv(
  row: { epoch_s: number; volts: number; temp_c: number | null; rested_s: number | null } | null,
  chemistry: Chemistry,
  nowS: number,
  opts: SeedOpts = {},
): SocState | null {
  if (!row || !isChemistry(chemistry)) return null;
  const ageS = nowS - row.epoch_s;
  if (!(ageS >= 0 && ageS <= MAX_OCV_SEED_AGE_S)) return null;
  if (opts.tempValid === false || row.temp_c == null || !Number.isFinite(row.temp_c)) return null;
  return {
    ...socStateFromOcv(row.volts, chemistry, row.temp_c, row.rested_s ?? 0), secondsSinceAnchor: ageS,
    count: seedPhoneCount(row, chemistry, ageS, opts),
  };
}

/** What a seed's caller knows beyond the row. */
export interface SeedOpts {
  /** The caller's validity verdict for the reading's temperature (plan B1.6); false refuses the seed. */
  tempValid?: boolean;
  /** Was the board's voltage gain calibrated (`cal volts`) when the reading was taken? Unknown counts as not. */
  voltsCalibrated?: boolean;
  /**
   * Does the log since the reading show the battery used (a row at 13.2 V or
   * above, |I| >= 0.5 A, a crank)? true: the COUNT is not seeded (C5: the
   * reading is no longer where the battery is). undefined: not known yet -
   * the caller must re-judge once the log reaches the present (store.ts).
   */
  gapActive?: boolean;
}

/**
 * ⚠️ THE COUNT IS SEEDED ONLY FROM A 12-HOUR READING, WITH NO REST CLOCK
 * (plan B3.2, SOC-7). A reading rested less than SEED_MIN_RESTED_S reads high
 * (the 65-minute one by 130-397 mV on 733a), and carrying its rested_s into
 * the count's quiet clock let the very first quiet frame re-anchor. The seed's
 * age is time the phone did not watch, so it is carried as an unobserved gap
 * (its band: the offset plus the worst-case parked draw, C5). The legacy
 * top-level fields are seeded as before (see PhoneCount).
 */
export function seedPhoneCount(
  row: { epoch_s: number; volts: number; temp_c: number | null; rested_s: number | null },
  chemistry: Chemistry, ageS: number, opts: SeedOpts = {},
): PhoneCount {
  const rested = row.rested_s ?? 0;
  if (!(rested >= SEED_MIN_RESTED_S) || opts.gapActive === true || opts.tempValid === false
      || row.temp_c == null || !Number.isFinite(row.temp_c) || !Number.isFinite(row.volts) || !(ageS >= 0)) {
    return emptyPhoneCount();
  }
  const soc = socFromOcv(row.volts, chemistry, row.temp_c);
  return {
    ...emptyPhoneCount(), soc, anchored: true, anchorKind: 'seed12h', anchorEpochS: row.epoch_s,
    anchorParkedS: rested, anchorTempC: row.temp_c, anchorTempValid: true,
    anchorVoltsCalibrated: opts.voltsCalibrated === true, anchorVolts: row.volts, anchorSoc: soc,
    sinceAnchorS: ageS, gapS: ageS,
  };
}

/**
 * The tier a seed's reading has on its own (no counting yet): the anchor band
 * of a reading rested `rested_s`, through the qualifier. The confidence the
 * plan asks for is TIER_CONFIDENCE of this tier (B3.2); it is reported for
 * B4.4's gate, while SocState.confidence keeps today's value (see PhoneCount).
 */
export function seedTier(
  row: { volts: number; temp_c: number | null; rested_s: number | null }, chemistry: Chemistry,
  opts: { voltsCalibrated?: boolean } = {},
): { tier: Qualified['tier']; confidence: number } {
  return socCharge().seedTier(row, chemistry, opts);
}

/**
 * ⚠️ A STORED STATE IS RE-JUDGED BEFORE ITS COUNT IS SHOWN (plan B3.2 with
 * C5). The phone never counts while disconnected, so a persisted count is
 * stale by exactly the gap since it was saved:
 *  - its quiet clock restarts at 0 (no rest carried across a disconnect);
 *  - a gap over MAX_OCV_SEED_AGE_S (12 h), a negative one, an unknown save time,
 *    or a gap whose log shows the battery used (gap.active: a row at 13.2 V or
 *    above, |I| >= 0.5 A, or a crank - gapShowsActivity) refuses the COUNT: a
 *    drive or a charge in the gap moved real amp-hours, not offset drift;
 *  - otherwise the gap is carried as unobserved time, so its band adds the
 *    offset over the gap AND the worst-case parked draw (UNOBSERVED_GAP_DRAW_A x
 *    gap), never offset drift alone.
 * The legacy top-level fields are returned as they were loaded (D51; see
 * PhoneCount): the alert path reads them exactly as today.
 */
export function freshenLoadedSocState(
  s: SocState | null, nowS: number, savedAtS: number | null | undefined, gap: { active?: boolean } = {},
): SocState | null {
  if (!s) return null;
  const c = s.count;
  if (!c || !c.anchored) return { ...s, count: { ...(c ?? emptyPhoneCount()), quietS: 0 } };
  const g = savedAtS != null && Number.isFinite(savedAtS) ? nowS - savedAtS : NaN;
  if (!(g >= 0) || g > MAX_OCV_SEED_AGE_S || gap.active === true) return { ...s, count: emptyPhoneCount() };
  return { ...s, count: { ...c, quietS: 0, gapS: c.gapS + g, sinceAnchorS: c.sinceAnchorS + g } };
}

/**
 * ⚠️ TIME THE PHONE DID NOT SEE, WHILE STILL CONNECTED, IS UNOBSERVED TIME (B3.2 review). A frame gap
 * longer than the store's 60 s step cap, a frame skipped for a missing voltage or current, or a frame whose
 * battery could not be looked up neither steps the count nor watches the battery. That time resets the
 * phone-observed quiet clock (SOC-7: 12 h of quiet THIS PHONE WATCHED) and is carried as an unobserved gap
 * in the count's band (C5: the offset at an unmeasured temperature plus the worst-case parked draw), as a
 * disconnect is. The legacy fields are untouched (D51).
 */
export function noteUnobservedTime(s: SocState, gapS: number): SocState {
  const c = s.count;
  if (!c || !(gapS > 0) || !Number.isFinite(gapS)) return s;
  if (!c.anchored) return { ...s, count: { ...c, quietS: 0 } };
  return { ...s, count: { ...c, quietS: 0, gapS: c.gapS + gapS, sinceAnchorS: c.sinceAnchorS + gapS } };
}

/**
 * Of several candidate counts, the freshest anchored one (newest anchor), or
 * an empty count. pickSocSeed chooses the legacy state; the count rides with
 * the freshest anchored count among the candidates, so a refused persisted
 * count does not hide a valid 12-hour seed read from the board at connect.
 */
export function freshestCount(...xs: (SocState | null | undefined)[]): PhoneCount {
  let best: PhoneCount | null = null;
  for (const x of xs) {
    const c = x?.count;
    if (!c?.anchored) continue;
    if (!best || c.sinceAnchorS < best.sinceAnchorS) best = c;
  }
  return best ? { ...best } : emptyPhoneCount();
}

/**
 * The lowest voltage that can plausibly be a RESTED 12 V battery. Even a fully
 * flat lead-acid battery sits near 11.8 V once it has settled; anything below
 * this was measured while something was still happening.
 */
export const MIN_REST_V = 11.0;

/**
 * A seed candidate from the board's own LIVE estimator frame - the same
 * RawEstimatorState store.ts already reads on every sync pass - so a phone
 * connecting right now is not limited to whatever OCV happens to already be
 * in its local DB (its own past writes, or another phone's sync having
 * already landed). The board has been counting the whole time regardless of
 * who was connected; this reads that directly instead of waiting on a local
 * row that may not exist yet.
 *
 * ⚠️ REUSES seedSocFromOcv'S OWN GUARDS, DELIBERATELY. Age, chemistry and a
 * future epoch are already refused correctly there; a second copy of that
 * logic here would just be a second place for the two to drift apart. This
 * only adds the checks specific to a LIVE device frame, none of which
 * seedSocFromOcv's row-shaped input could ever need:
 *   - a virgin, not-yet-run struct (isUnpopulatedRawState - a reset board
 *     answers with every field zeroed, which is not a measurement);
 *   - an estimator explicitly flagged as not having run this boot
 *     (estimatorsRan === false - initialiser gains and integrals, same
 *     reason sync() itself refuses to record this frame as a reading);
 *   - a voltage outside what a real rested 12 V lead-acid terminal reads. A
 *     torn or misdecoded BLE frame is not a 0.001 V or 20 V battery, and
 *     socFromOcv would otherwise just clamp it to a confident 0 % or 100 %;
 *   - a reading with no temperature (lastOcvTempC null), or one the board
 *     itself flags stuck (RawFlag.TEMP_STUCK, firmware 0.33.0+): plan B1.6, D6.
 *     `opts.tempValid === false` (the caller's annotation / frozen-run verdict
 *     for lastOcvEpoch) refuses it too.
 */
export function seedSocFromLiveEstimator(
  raw: RawEstimatorState | null | undefined,
  chemistry: Chemistry,
  nowS: number,
  opts: SeedOpts = {},
): SocState | null {
  if (!raw || isUnpopulatedRawState(raw) || raw.estimatorsRan === false) return null;
  if (raw.lastOcvTempC == null || !Number.isFinite(raw.lastOcvTempC) || raw.tempStuck === true) return null;
  const v = raw.lastOcvVolts;
  if (v == null || !Number.isFinite(v) || v < MIN_REST_V || v >= CHARGE_NOT_CHARGING_BELOW_V) return null;
  if (!(raw.lastOcvEpoch > 0)) return null;
  return seedSocFromOcv(
    { epoch_s: raw.lastOcvEpoch, volts: v, temp_c: raw.lastOcvTempC, rested_s: raw.lastOcvRestedS },
    chemistry, nowS, opts,
  );
}

/**
 * Which seed candidate actually wins, when more than one is available at
 * connect time.
 *
 * ⚠️ NEWER WINS; A TIE OR AN UNAVAILABLE CHALLENGER KEEPS WHAT IS ALREADY
 * RUNNING. Same principle as chargeFigure's cross-phone comparison
 * (2026-10-07), applied here to which source SEEDS the integrator rather
 * than which tier displays it. The live board read is generally the
 * freshest anchor there is - the board never stopped counting regardless of
 * who was connected - but a persisted state that is ALREADY at least as
 * fresh (this phone reconnected moments ago, or never disconnected) must not
 * be thrown away for it: seedSocFromOcv's own doc-comment already says why -
 * "overwriting it with an older OCV would throw away everything counted
 * since." `fallbackSeed` is the existing local-DB-OCV path, used only when
 * there is no persisted state AND the live read was unavailable or invalid.
 */
export function pickSocSeed(
  persisted: SocState | null,
  liveSeed: SocState | null,
  fallbackSeed: SocState | null,
): SocState | null {
  if (!persisted) return liveSeed ?? fallbackSeed;
  if (liveSeed && liveSeed.secondsSinceAnchor < persisted.secondsSinceAnchor) return liveSeed;
  return persisted;
}

/**
 * The newest OCV reading rested long enough to count as settled, for display.
 *
 * ⚠️ 3900 s, NOT MAX_OCV_SEED_AGE_S, AND NOT ocv[length - 1]. The vehicle
 * screen's "Rested voltage" method read the OLDEST row of a DESC list (W1-070)
 * and labelled it "genuinely settled" with no rested_s filter. Device anchors
 * are recorded with rested_s 3900 (the three-window fit horizon) or 43200;
 * the phone's own 30-minute rows are not settled and are skipped. The 12 h
 * seed bound is deliberately NOT applied here: readings are rare, and
 * blanking the row past 12 h would blank it for nearly every user. The age
 * is returned so the row can say "measured 3 days ago" instead.
 */
export const OCV_DISPLAY_MIN_RESTED_S = 3900;

export function restedOcvForDisplay(
  rowsDesc: { epoch_s: number; volts: number; temp_c: number | null; rested_s: number | null }[],
  nowS: number,
): { volts: number; tempC: number | null; ageS: number } | null {
  let best: typeof rowsDesc[number] | null = null;
  for (const r of rowsDesc) {
    if ((r.rested_s ?? 0) < OCV_DISPLAY_MIN_RESTED_S) continue;
    if (!best || r.epoch_s > best.epoch_s) best = r;
  }
  return best ? { volts: best.volts, tempC: best.temp_c, ageS: nowS - best.epoch_s } : null;
}

/**
 * May the PHONE write an OCV row from the live terminal voltage?
 *
 * ⚠️ TWELVE HOURS OF PHONE-OBSERVED QUIET (plan B3.2, OCV-10), NOT FOUR.
 * `restedSeconds` here is the caller's PhoneCount.quietS - quiet this phone
 * watched, never a seed's carried rest - and the threshold is
 * SOC_ANCHOR_REST_S, the CDR's 12-hour rested definition: a 4-hour terminal
 * voltage is not settled (the settling bound is still 212 mV at 4 h) and a
 * stored soc is never recomputed. The row says how it was made
 * (PHONE_LIVE_SOC_METHOD) and converts with socFromOcvChecked.
 *
 * The history this replaced: FOUR HOURS, NOT THIRTY MINUTES (W2-084). The live path stored raw volts
 * at REST.minSeconds of app-observed quiet with no relaxation fit - a reading
 * 40-60 mV above the settled value, 4-6 SOC points high - and because a
 * better-rested row only supersedes at 2x the last rested_s, a live row at
 * 2100 s could then block the board's own guarded 3900 s anchor. The 65-minute
 * case is the device's three-window anchor, recorded separately; the phone
 * writes only once the battery is settled by the BU-903 minimum. REST.minSeconds
 * itself is unchanged: stepSoc and restConfidence still use it.
 *
 * ⚠️ AND NEVER AT A TEMPERATURE THAT IS NOT A MEASUREMENT (plan B1.6): the row
 * would carry a percentage converted at a stuck or absent temperature, and a
 * stored soc is never recomputed. `tempValid` is required, so no caller can
 * forget it.
 */
export function shouldRecordLiveOcv(restedSeconds: number, flags: number, tempValid: boolean): boolean {
  if (!tempValid) return false;
  if (!(restedSeconds >= SOC_ANCHOR_REST_S)) return false;
  if (flags & (TFlag.ENGINE_RUNNING | TFlag.CHARGING)) return false;
  return true;
}

export interface SocStepInput {
  volts: number;
  amps: number;      // + into the battery
  tempC: number;
  dtSeconds: number;
  chemistry: Chemistry;
  /** Usable capacity in Ah at 25 °C (the battery's rated C20). */
  capacityAh: number;
  /**
   * The device's own view of the engine, from TFlag.ENGINE_RUNNING / CHARGING.
   *
   * ⚠️ CURRENT ALONE CANNOT TELL A RESTED BATTERY FROM A CHARGED ONE. `quiet`
   * below is |amps| < 0.5, and an alternator holding 14.4 V into an already-full
   * battery passes it easily — so the OCV correction fired on a running engine
   * and anchored SoC at 100 % from a voltage that is the charging rail, not the
   * battery's open-circuit voltage. The firmware knows the difference and says
   * so in the telemetry flags; the call site was dropping them.
   */
  engineRunning?: boolean;
  charging?: boolean;
  /**
   * Is `tempC` a measurement? (plan B1.6; domain/frozenTemp.ts ocvTempValid
   * and the store's live gate decide.) REQUIRED, so no call site can forget
   * it. When false the step integrates current with capacity factor 1.0 -
   * what the firmware's Soc.h does on a NaN temperature - and applies NO OCV
   * pull and NO re-anchor, however long the battery has been quiet.
   */
  tempValid: boolean;
  /** Epoch seconds of this sample, for SocState.tempInvalidSinceS; optional. */
  nowS?: number;
  /**
   * When the temperature stopped being a measurement, if the caller knows
   * (the store's live gate: the start of the open annotation stretch or the
   * frozen run). With tempValid false the state keeps the EARLIEST of this
   * and what it already carried, so "temperature unavailable since" names when
   * the sensor stopped - not this connection's first frame (B1.6 review).
   */
  invalidSinceS?: number | null;
  /**
   * The caller has NOT YET JUDGED whether tempC is a measurement (B1.6 review
   * round 2: the store between a connect and its first sync's samples, when
   * the live gate has only seen the phone's pre-sync log - which in the
   * morning flow stops at last night's drive and cannot show a freeze that
   * began during the rest). true: no OCV pull and no re-anchor, as for
   * tempValid false, but the state's temperature fields carry over unchanged
   * rather than claiming either verdict. A frame already known invalid
   * (tempValid false) is invalid whatever this says. Integration is identical
   * either way (capacity factor 1.0).
   */
  holdCorrection?: boolean;
  /**
   * The capacity the SOC-7 count divides by (capacityFor(battery)?.ah). null:
   * no rating, so the count does not run (no assumed 60 Ah). undefined: take
   * `capacityAh` (callers that predate B3.2). `capacityAh` itself still drives
   * the legacy fields, with the caller's fallback, unchanged (D51).
   */
  counterCapacityAh?: number | null;
  /**
   * The caller's data-quality verdict for this sample (an annotation whose
   * plan 4.2 purposes include 'charge': RAIL, BOOT_BURST, GROUND_TEST, ...).
   * true: the count integrates nothing for it and remembers the refusal.
   */
  chargeExcluded?: boolean;
  /** The board's shunt, µΩ, for the current guard's full scale (null: 100 µΩ). */
  shuntMicroOhm?: number | null;
  /** Was the board's voltage gain calibrated? Stamped on a re-anchor (anchorVoltsCalibrated). */
  voltsCalibrated?: boolean;
  /**
   * The caller could not tell the battery's rating for this frame (the fleet list was being rebuilt).
   * true: the count neither counts nor clears; the frame's time is unobserved (noteUnobservedTime), so a
   * transient lookup failure never throws away a 12-hour anchor. The legacy fields step as before.
   */
  countSkip?: boolean;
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
  // ⚠️ A TEMPERATURE THAT IS NOT A MEASUREMENT CORRECTS NOTHING (plan B1.6, D6).
  // A non-finite tempC is refused here too, whatever the caller said.
  const tempValid = x.tempValid && tempC != null && Number.isFinite(tempC);
  const fin = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);
  const carried = s.tempValid === false && fin(s.tempInvalidSinceS) ? s.tempInvalidSinceS : null;
  const given = fin(x.invalidSinceS) ? x.invalidSinceS : null;
  const tempInvalidSinceS = tempValid ? null
    : (carried != null || given != null ? Math.min(carried ?? Infinity, given ?? Infinity)
      : (fin(x.nowS) ? x.nowS : null));
  const hold = x.holdCorrection === true;
  const tempFields = hold && tempValid
    ? { tempValid: s.tempValid, tempInvalidSinceS: s.tempInvalidSinceS }
    : { tempValid, tempInvalidSinceS };

  // --- rest tracking -------------------------------------------------
  // Resting means the engine is off AND nothing is moving in or out. Either
  // flag alone is enough to disqualify the sample as an open-circuit reading.
  const quiet = Math.abs(amps) < REST.currentThresholdA
    && !x.engineRunning && !x.charging;
  const restedSeconds = quiet ? s.restedSeconds + dtSeconds : 0;

  // --- coulomb counting ----------------------------------------------
  // Charging is lossy; discharging is not. Applying efficiency only on the
  // charge side is what keeps the integrator from drifting optimistic.
  // Capacity factor 1.0 (the rated capacity) whatever the temperature, valid
  // or not: what Soc.h does on NaN. The cold-capacity uncertainty for an
  // invalid interval is bands.ts counterTerms' term at capacityFactor(-20 C)
  // with the cap temperature-invalid (C7), not a point correction here.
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
  // Only at a measured temperature: with tempValid false there is no pull and
  // no re-anchor, however long the battery has been quiet.
  // Nor while the caller has not yet judged it (holdCorrection).
  const rc = tempValid && !hold ? restConfidence(restedSeconds) : 0;
  if (rc > 0 && quiet) {
    const ocvSoc = socFromOcv(volts, chemistry, tempC);
    // Blend gain: how fast we pull toward OCV. Scaled by rest confidence and by
    // how long this sample represents, capped so one sample cannot yank it.
    const gain = Math.min(0.25, rc * (dtSeconds / 600));
    soc = soc + (ocvSoc - soc) * gain;
    confidence = Math.min(1, confidence + rc * gain * 2);
    if (rc >= 1) {
      // Fully settled — treat this as a hard re-anchor.
      // ⚠️ THIS IS THE MOMENT THE NUMBER BECOMES REAL. A fully settled OCV is
      // a measurement, so the estimate stops being a placeholder here and the
      // gauge is allowed to show it.
      return { soc, confidence: Math.max(confidence, 0.9), restedSeconds, secondsSinceAnchor: 0, driftAh: 0, anchored: true, ...tempFields,
        count: stepPhoneCount(s.count, x, quiet, tempValid, hold) };
    }
  }

  // ⚠️ ANCHORED IS STICKY BUT NEVER SELF-AWARDED. Any OCV pull at all (rc > 0)
  // means the estimate has touched a real rested reading, so it carries
  // forward; integrating current alone never sets it.
  return { soc, confidence, restedSeconds, secondsSinceAnchor, driftAh,
           anchored: s.anchored || (rc > 0 && quiet), ...tempFields,
           count: stepPhoneCount(s.count, x, quiet, tempValid, hold) };
}

/**
 * One step of the SOC-7 count (see PhoneCount). `quiet`, `tempValid` and
 * `hold` are the step's own verdicts, shared with the legacy fields.
 *  - The quiet clock is phone-observed: + dt on a quiet frame, 0 otherwise.
 *  - No rating (counterCapacityAh null, or no capacity): no count.
 *  - A refused sample (the current guard, or the caller's exclusion) adds no
 *    charge and is remembered (refusedS: the band then withholds the figure
 *    as a fault in its window until the next re-anchor).
 *  - The ONLY OCV correction is the hard re-anchor after SOC_ANCHOR_REST_S of
 *    phone-observed quiet at a measured temperature, not held: the count is
 *    then socFromOcv(V, chemistry, T) and everything since the anchor resets.
 *    Counting done at an unmeasured temperature stays in invalidS until then,
 *    so its band keeps the cap `temperature-invalid` and the -20 °C capacity
 *    term (B1.6 hand-off N2), whatever the current frame's tempValid says.
 */
function stepPhoneCount(c0: PhoneCount | undefined, x: SocStepInput, quiet: boolean, tempValid: boolean, hold: boolean): PhoneCount {
  const dt = Number.isFinite(x.dtSeconds) && x.dtSeconds > 0 ? x.dtSeconds : 0;
  const prev = c0 ?? emptyPhoneCount();
  if (x.countSkip === true) {
    return prev.anchored ? { ...prev, quietS: 0, gapS: prev.gapS + dt, sinceAnchorS: prev.sinceAnchorS + dt } : { ...prev, quietS: 0 };
  }
  const quietS = quiet ? prev.quietS + dt : 0;
  const cap = x.counterCapacityAh === undefined ? x.capacityAh : x.counterCapacityAh;
  if (cap == null || !Number.isFinite(cap) || !(cap > 0)) return { ...emptyPhoneCount(), quietS };
  const finiteT = x.tempC != null && Number.isFinite(x.tempC);
  if (tempValid && !hold && quiet && quietS >= SOC_ANCHOR_REST_S) {
    const soc = socFromOcv(x.volts, x.chemistry, x.tempC);
    return {
      ...emptyPhoneCount(), soc, anchored: true, quietS, anchorKind: 'rested12h',
      anchorEpochS: x.nowS != null && Number.isFinite(x.nowS) ? x.nowS : null, anchorParkedS: quietS,
      anchorTempC: x.tempC, anchorTempValid: true, anchorVoltsCalibrated: x.voltsCalibrated === true,
      anchorVolts: x.volts, anchorSoc: soc,
    };
  }
  if (!prev.anchored) return { ...prev, quietS };
  const c: PhoneCount = { ...prev, quietS, tempBins: prev.tempBins };
  if (dt === 0) return c;
  c.sinceAnchorS = prev.sinceAnchorS + dt;
  c.countedS = prev.countedS + dt;
  const refused = x.chargeExcluded === true || isImplausibleCurrentSample(x.volts, x.amps, x.shuntMicroOhm);
  if (refused || !Number.isFinite(x.amps)) {
    c.refusedS = prev.refusedS + dt;
  } else {
    const eff = x.amps > 0 ? chargeAcceptance(prev.soc, x.chemistry) : 1;
    c.soc = Math.max(0, Math.min(1, prev.soc + (x.amps * eff * dt) / 3600 / cap));
    if (x.amps > 0) c.chargeAh = prev.chargeAh + (x.amps * dt) / 3600;
    else c.dischargeAh = prev.dischargeAh + (-x.amps * dt) / 3600;
  }
  // The temperature this interval was counted at: a measurement (binned), or not.
  if (tempValid && finiteT) {
    const bin = String(Math.floor(x.tempC));
    c.tempBins = { ...prev.tempBins, [bin]: (prev.tempBins[bin] ?? 0) + dt };
    c.validS = prev.validS + dt;
    c.tMinC = prev.tMinC == null ? x.tempC : Math.min(prev.tMinC, x.tempC);
    c.tMaxC = prev.tMaxC == null ? x.tempC : Math.max(prev.tMaxC, x.tempC);
  } else {
    c.invalidS = prev.invalidS + dt;
  }
  return c;
}

/** "temperature unavailable since <time>" (or without the time when unknown): B1.6's caption, shared with the charge figure. */
export function tempUnavailableText(sinceS: number | null | undefined): string {
  return sinceS != null && Number.isFinite(sinceS) ? `temperature unavailable since ${sinceText(sinceS)}` : 'temperature unavailable';
}

const sinceText = (epochS: number) =>
  new Date(epochS * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * Human-readable qualifier so the UI never shows a precise-looking lie.
 *
 * @deprecated Legacy: it reads the top-level (alert-path) fields, and nothing
 * in src calls it any more - chargeFigure's qualifier (socCharge.ts) replaced
 * it on every screen (B3.2). Kept, with its tests, as the record of what the
 * legacy fields mean until B4.4 moves the alert gate (D51); do not add callers.
 *
 * ⚠️ TEMPERATURE UNAVAILABLE CAPS THE LABEL AT "Rough" (plan B1.6 with C7).
 * The count runs on at capacity factor 1.0 and cannot be re-anchored, and
 * its cold-capacity term is taken at -20 C with the cap temperature-invalid,
 * whose ceiling is Rough (qualifier.ts CAP_CEILING). Interim: B3.2 replaces
 * this with the qualifier core. The cap itself does NOT lower confidence
 * (the alert gate reads it).
 *
 * ⚠️ BUT SOC ALERTS STILL GET RARER ON A FROZEN-SENSOR CAR (B1.6 review
 * note). With no re-anchor, confidence decays as any unanchored count does
 * and falls under the 0.5 SoC-alert gate about half a day into a freeze;
 * before B1.6 each rest re-anchored at the stuck value (confidence 0.9). The
 * no-pull rule is the plan's, and nothing ships before B4.4: its C1/D51 band
 * rule must replay a null-temperature and a frozen-sensor history (a
 * confidence-decayed counting state with a truly low SoC) and still raise.
 */
export function socQuality(s: SocState): { label: string; detail: string } {
  // ⚠️ NOT "Rough" - "not measured". Rough is a hedge on a number; this state
  // has no number to hedge.
  if (!s.anchored) return { label: 'not measured', detail: 'Needs the battery parked and quiet to measure' };
  if (s.tempValid === false) {
    const since = s.tempInvalidSinceS != null && Number.isFinite(s.tempInvalidSinceS)
      ? `temperature unavailable since ${sinceText(s.tempInvalidSinceS)}` : 'temperature unavailable';
    return { label: 'Rough', detail: `Counted, not re-measured: ${since}` };
  }
  if (s.confidence >= 0.85) return { label: 'Confirmed', detail: 'Measured at rest' };
  if (s.confidence >= 0.6) return { label: 'Good', detail: 'Tracked since last rest' };
  if (s.confidence >= 0.35) return { label: 'Estimated', detail: 'Battery has not rested recently' };
  return { label: 'Rough', detail: 'Needs a few hours parked to confirm' };
}

/* ------------------------------------------------------------------ *
 * What the Charge figure SHOWS (JS build 45)
 * ------------------------------------------------------------------ */

/**
 * The charge to show, always, with what it is.
 *
 * ⚠️ "not measured" WAS SHOWN ON EVERY VEHICLE, AND IT WAS TRUE (Chris,
 * 2026-10-02: "why aren't we always seeing the charge and health?"). A
 * measured charge needs the battery parked and quiet for over an hour with the
 * board recording, and a resting reading older than 12 h is refused as an
 * anchor - Lukesmobile's one rested reading is from 09-29. So a parked car's
 * voltage, which says roughly where it is, was thrown away in favour of a
 * dash. Now, in order:
 *
 *   1. MEASURED - an anchored count (B3.2: the board's or the phone's
 *      PhoneCount, labelled by its qualifier's tier; see chargeFigure).
 *   2. VOLTAGE  - the newest reading, if it is recent, parked (|I| <= 1 A) and
 *      not charging (< 13.0 V): the OCV curve at that voltage. Labelled an
 *      estimate: it reads high for a while after a drive (surface charge).
 *   3. LAST REST - the newest SETTLED rested reading (restedOcvForDisplay),
 *      however old, labelled with its age.
 *   4. NONE - nothing at all to go on.
 *
 * Only (1) is a measurement; the others are figures to SHOW and feed nothing
 * else - not the alerts, not the fleet order, not the SoC integrator.
 */
export interface ChargeFigure {
  /** 0-100, or null when no number is shown (withheld, or nothing to go on). */
  pct: number | null;
  kind: 'measured' | 'voltage' | 'last-rest' | 'none';
  /** The caption under the number. */
  label: string;
  /** One sentence on where the number came from. */
  detail: string;
  /** For kind 'measured': whose count it is - the board's own (0.34.0+) or the phone's. */
  source?: 'board' | 'phone';
  /** Why the board's count was not shown, when the board reported one (B3.2: a capacity mismatch, a withheld band). */
  boardRefused?: string;
  /**
   * E40: when the figure is an older rest's because the newest rest gives no number, why it gives none ("A newer
   * rest, 6 h ago, gives no number: ..."). Details prints it on both screens.
   */
  newerRest?: string;
  /** E40: with newerRest, what would let that newer rest give a number (its own qualifier's unlocks). */
  newerRestUnlocks?: string[];
}

/** chargeFigure's result: the figure and its qualifier (B3.2). q is withheld whenever pct is null. */
export type QualifiedChargeFigure = ChargeFigure & { q: Qualified };

/**
 * A rested reading chargeFigure's last-rest tier can quote (ChargeFigureArgs.lastRest and its prior).
 * sinceEarliestStopS (E52): how long it had rested counted from the EARLIEST the engine can have stopped (the newest
 * engine row before the rest), or null/absent. Only a rest read from the log with a known stop gives one. E52's
 * settling correction counts from it and is not applied without it (socCharge.restingVoltsFigure).
 */
export interface ChargeRestArg {
  volts: number; tempC: number | null; ageS: number; tempValid?: boolean; restedS?: number | null; drivenSince?: boolean; sinceEarliestStopS?: number | null;
  /** E52 (review round 3): why there is no sinceEarliestStopS when the log says (ShownRest.noClockWhy); the methods panel's words. */
  noClockWhy?: import('./socCharge').NoClockWhy;
}

/** What chargeFigure takes. Every B3.2 field is optional: a caller that predates it gets the conservative answer. */
export interface ChargeFigureArgs {
  socState: SocState | null | undefined;
  /**
   * The newest reading: live telemetry when connected, else the newest log
   * row. `tempValid` false (the caller's gate: TEMP_STUCK, a frozen run, a
   * temperature annotation) withholds its percentage, as a null tempC does.
   */
  reading: { epochS: number; volts: number | null; amps: number | null; tempC: number | null; tempValid?: boolean } | null | undefined;
  /**
   * restedOcvForDisplay's pick, or null. `tempValid` as for `reading`.
   * restedS: how long it had rested when read (unknown: the settling bound of
   * an unknown stop). drivenSince: an engine row is newer than it.
   * excluded (B5.5): why a data-quality window excludes this rest for 'ocv' or
   * 'charge' (vehicleView.restChargeExclusion), or null/absent. An excluded rest
   * gives no figure and never outranks the phone's count.
   * prior (E40): the newest OLDER rest that can give a figure (shownCharge.ts ShownRest.prior), quoted with its own
   * age only when this rest gives no number (excluded, its temperature not a measurement, or withheld outright).
   * It never outranks a count or the voltage tier. The alert path never passes it (alertInputs.chargeAlertInputs).
   */
  lastRest: (ChargeRestArg & { excluded?: string | null; prior?: ChargeRestArg | null }) | null | undefined;
  chemistry: unknown;
  nowS: number;
  /** The battery's ratings: the count's capacity (capacityFor) and the validated-box check. Absent: no rating. */
  battery?: { rated_ah?: number | null; rated_cca?: number | null } | null;
  /** The board's calibration state (DeviceConfig fields and the device id). Absent: unzeroed, unverified, uncalibrated. */
  cal?: import('./socCharge').ChargeCal | null;
  /** The board's own count (RawState and the log since its anchor), firmware 0.34.0+ only. */
  board?: import('./socCharge').BoardCountInput | null;
  /**
   * When the engine last stopped, epoch s: the LATEST it can have been (socCharge.stopForReading), so the settling
   * bound counts the shortest rest the evidence allows.
   */
  stopS?: number | null;
  /**
   * E52: the EARLIEST the engine can have stopped, epoch s (socCharge.earliestStopForReading: the newest row at
   * 13.2 V or above, or the live engine's last running second), never later than stopS. The settling correction
   * counts from it, so a stop the log only brackets corrects by the smaller amount. Absent or null: no correction.
   */
  earliestStopS?: number | null;
  /**
   * E52 (review round 3): where the run of quiet rows and frames that ends at the reading begins, epoch s
   * (socCharge.quietSinceForReading). The voltage tier settling-corrects a reading only after SETTLING_QUIET_S of
   * quiet before it. Absent or null: no correction.
   */
  quietSinceS?: number | null;
  /**
   * E45 (b): when the current battery's readings begin (shownCharge.batteryChargeFromS: a replaced battery's install),
   * or null/absent for a vehicle's first battery. The caller has already left out everything older; with nothing of
   * its own the figure says "no rest reading since this battery was installed".
   */
  batteryFromS?: number | null;
}

export const CHARGE_PARKED_MAX_A = 1.0;
export const CHARGE_NOT_CHARGING_BELOW_V = 13.0;
export const CHARGE_VOLTAGE_MAX_AGE_S = 6 * 3600;
/** Below this at the terminals there is no battery, only the board's own offset. */
export const NO_BATTERY_BELOW_V = 3.0;

/**
 * "N min ago" / "N h ago" / "N days ago" / "N weeks ago", the age wording every charge caption uses.
 * E35 (Chris, 2026-11-11: "it should then just say ... 5 days ago, 20 hours ago"): days and weeks in words, so an
 * old rest on My Vehicles reads as a date, not as a code ("23 d ago" was "3 weeks ago").
 */
export function chargeAgoText(ageS: number): string {
  if (ageS < 90 * 60) return `${Math.max(1, Math.round(ageS / 60))} min ago`;
  if (ageS < 36 * 3600) return `${Math.round(ageS / 3600)} h ago`;
  const days = Math.round(ageS / 86400);
  if (days < 14) return `${days} ${days === 1 ? 'day' : 'days'} ago`;
  const weeks = Math.round(ageS / (7 * 86400));
  return `${weeks} ${weeks === 1 ? 'week' : 'weeks'} ago`;
}

/**
 * The charge to show, always with what it is, and its qualifier (B3.2). The
 * logic lives in socCharge.ts (chargeFigureImpl), which needs the band
 * catalogue; see socCharge() above for why it is loaded at call time. In
 * order, the first tier that applies:
 *   1. the BOARD's count (firmware 0.34.0+, anchored, band not withheld,
 *      capacity agreeing with the battery's);
 *   2. the PHONE's count (PhoneCount, anchored at a 12-hour rest or seed);
 *   3. VOLTAGE - the newest parked reading, labelled with the hours since the
 *      engine stopped, its settling bound included;
 *   4. LAST REST - the newest settled reading, as a single observation.
 * Only (1) and (2) are counts; (3) and (4) are figures to SHOW and feed
 * nothing else - not the alerts, not the fleet order, not the integrator.
 * E40: a (3) or (4) withheld for width alone keeps its number for display
 * (q.wideRangeFigure; its range one tap away since E59), and a newest rest with
 * no number gives way to lastRest.prior, the newest older rest that has one.
 */
export function chargeFigure(a: ChargeFigureArgs): QualifiedChargeFigure {
  return socCharge().chargeFigureImpl(a);
}

/* --------------------------- OCV bookkeeping ---------------------------- */

/**
 * Should this open-circuit reading be stored?
 *
 * Pure so it can be tested: the storage layer only applies the answer. A parked
 * car rests for days and telemetry arrives twice a second, so without a bound
 * this writes ~170,000 near-identical rows a day — and the bound has to be
 * against what is ALREADY STORED, not a timer in memory, because the app
 * restarts and re-subscribes constantly.
 */
export function shouldRecordOcv(
  last: { epochS: number; restedS: number } | null,
  next: { epochS: number; restedS: number },
  minGapSeconds = 3600,
): boolean {
  if (next.restedS < REST.minSeconds) return false;
  if (!last) return true;
  // ⚠️ A BETTER-RESTED READING SUPERSEDES A RECENT ONE. Four hours of quiet is a
  // materially more trustworthy number than thirty minutes — restConfidence()
  // scales from one to the other — so waiting out the cooldown would keep the
  // early, relaxing reading and discard the settled one taken an hour later.
  if (next.restedS > last.restedS * 2) return true;
  return next.epochS - last.epochS >= minGapSeconds;
}
