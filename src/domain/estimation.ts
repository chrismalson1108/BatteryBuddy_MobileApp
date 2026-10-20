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

import { CFlag, Chemistry, TFlag, measuredRInt } from '../device/contract';
import type { CrankEvent, RawEstimatorState } from '../device/contract';
import {
  CRANK_FLOOR_V,
  ccaFactor,
  chargeAcceptance,
  isChemistry,
  OCV_CHEMISTRIES,
  restConfidence,
  socFromOcv,
  REST,
  SETTLED_REST_S,
} from './chemistry';
import { isUnpopulatedRawState } from './rawState';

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
 */
export const MAX_OCV_SEED_AGE_S = 12 * 3600;

export function socStateFromOcv(
  volts: number, chemistry: Chemistry, tempC = 25, restedSeconds = 0,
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
 */
export function seedSocFromOcv(
  row: { epoch_s: number; volts: number; temp_c: number | null; rested_s: number | null } | null,
  chemistry: Chemistry,
  nowS: number,
): SocState | null {
  if (!row || !isChemistry(chemistry)) return null;
  const ageS = nowS - row.epoch_s;
  if (!(ageS >= 0 && ageS <= MAX_OCV_SEED_AGE_S)) return null;
  return { ...socStateFromOcv(row.volts, chemistry, row.temp_c ?? 25, row.rested_s ?? 0), secondsSinceAnchor: ageS };
}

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
 *     socFromOcv would otherwise just clamp it to a confident 0 % or 100 %.
 */
export function seedSocFromLiveEstimator(
  raw: RawEstimatorState | null | undefined,
  chemistry: Chemistry,
  nowS: number,
): SocState | null {
  if (!raw || isUnpopulatedRawState(raw) || raw.estimatorsRan === false) return null;
  const v = raw.lastOcvVolts;
  if (v == null || !Number.isFinite(v) || v < MIN_REST_V || v >= CHARGE_NOT_CHARGING_BELOW_V) return null;
  if (!(raw.lastOcvEpoch > 0)) return null;
  return seedSocFromOcv(
    { epoch_s: raw.lastOcvEpoch, volts: v, temp_c: raw.lastOcvTempC, rested_s: raw.lastOcvRestedS },
    chemistry, nowS,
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
 * ⚠️ FOUR HOURS, NOT THIRTY MINUTES (W2-084). The live path stored raw volts
 * at REST.minSeconds of app-observed quiet with no relaxation fit - a reading
 * 40-60 mV above the settled value, 4-6 SOC points high - and because a
 * better-rested row only supersedes at 2x the last rested_s, a live row at
 * 2100 s could then block the board's own guarded 3900 s anchor. The 65-minute
 * case is the device's three-window anchor, recorded separately; the phone
 * writes only once the battery is settled by the BU-903 minimum. REST.minSeconds
 * itself is unchanged: stepSoc and restConfidence still use it.
 */
export function shouldRecordLiveOcv(restedSeconds: number, flags: number): boolean {
  if (!(restedSeconds >= REST.goodSeconds)) return false;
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
  // Resting means the engine is off AND nothing is moving in or out. Either
  // flag alone is enough to disqualify the sample as an open-circuit reading.
  const quiet = Math.abs(amps) < REST.currentThresholdA
    && !x.engineRunning && !x.charging;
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
      // ⚠️ THIS IS THE MOMENT THE NUMBER BECOMES REAL. A fully settled OCV is
      // a measurement, so the estimate stops being a placeholder here and the
      // gauge is allowed to show it.
      return { soc, confidence: Math.max(confidence, 0.9), restedSeconds, secondsSinceAnchor: 0, driftAh: 0, anchored: true };
    }
  }

  // ⚠️ ANCHORED IS STICKY BUT NEVER SELF-AWARDED. Any OCV pull at all (rc > 0)
  // means the estimate has touched a real rested reading, so it carries
  // forward; integrating current alone never sets it.
  return { soc, confidence, restedSeconds, secondsSinceAnchor, driftAh,
           anchored: s.anchored || (rc > 0 && quiet) };
}

/** Human-readable qualifier so the UI never shows a precise-looking lie. */
export function socQuality(s: SocState): { label: string; detail: string } {
  // ⚠️ NOT "Rough" - "not measured". Rough is a hedge on a number; this state
  // has no number to hedge.
  if (!s.anchored) return { label: 'not measured', detail: 'Needs the battery parked and quiet to measure' };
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
 *   1. MEASURED - an anchored state (socQuality's labels, unchanged).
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
  /** 0-100, or null only in case 4. */
  pct: number | null;
  kind: 'measured' | 'voltage' | 'last-rest' | 'none';
  /** The caption under the number. */
  label: string;
  /** One sentence on where the number came from. */
  detail: string;
}

export const CHARGE_PARKED_MAX_A = 1.0;
export const CHARGE_NOT_CHARGING_BELOW_V = 13.0;
export const CHARGE_VOLTAGE_MAX_AGE_S = 6 * 3600;
/** Below this at the terminals there is no battery, only the board's own offset. */
export const NO_BATTERY_BELOW_V = 3.0;

function agoText(ageS: number): string {
  if (ageS < 90 * 60) return `${Math.max(1, Math.round(ageS / 60))} min ago`;
  if (ageS < 36 * 3600) return `${Math.round(ageS / 3600)} h ago`;
  return `${Math.round(ageS / 86400)} d ago`;
}

const pctOf = (frac: number) => Math.max(0, Math.min(100, Math.round(frac * 100)));

export function chargeFigure(a: {
  socState: SocState | null | undefined;
  /** The newest reading: live telemetry when connected, else the newest log row. */
  reading: { epochS: number; volts: number | null; amps: number | null; tempC: number | null } | null | undefined;
  /** restedOcvForDisplay's pick, or null. */
  lastRest: { volts: number; tempC: number | null; ageS: number } | null | undefined;
  chemistry: unknown;
  nowS: number;
}): ChargeFigure {
  const s = a.socState;
  // ⚠️ A STALE LOCAL ANCHOR MUST NOT OUTRANK A FRESHER SHARED ONE (cross-phone
  // report, 2026-10-07). soc_state never syncs (store.ts's loadSocState has
  // the why: sharing the live integrator would let whichever phone synced
  // last overwrite the other's estimate mid-drive) - so a phone that has not
  // connected in a while just keeps calling its last anchor "measured"
  // forever, even once a newer rested reading from the SAME battery, synced
  // from any OTHER phone's connection, is sitting in ocv_readings. Comparing
  // ages costs nothing extra: a phone that is live right now has the newest
  // anchor there is and keeps winning here; one that has drifted silently
  // falls through to the shared tiers below, which read the newest thing
  // every phone agrees on instead of this phone's private, aging count.
  if (s?.anchored && !(a.lastRest && a.lastRest.ageS < s.secondsSinceAnchor)) {
    const q = socQuality(s);
    return { pct: pctOf(s.soc), kind: 'measured', label: q.label, detail: q.detail };
  }
  // An unknown chemistry has no curve to read a voltage against.
  const chem = isChemistry(a.chemistry) ? a.chemistry : null;
  const r = a.reading;
  // ⚠️ A BOARD WITH NO BATTERY ON IT IS NOT AT ITS LAST REST. The bench board
  // reads 0.003 V with nothing on B+ (2026-10-02); falling through to a rest
  // from four days ago would show a charge for a battery that is not there.
  if (r && r.volts != null && Number.isFinite(r.volts) && r.volts < NO_BATTERY_BELOW_V
      && a.nowS - r.epochS >= 0 && a.nowS - r.epochS <= CHARGE_VOLTAGE_MAX_AGE_S) {
    return {
      pct: null, kind: 'none', label: 'no battery connected',
      detail: `The board reads ${r.volts.toFixed(2)} V at its battery terminals.`,
    };
  }
  if (chem != null && r && r.volts != null && r.amps != null
      && Number.isFinite(r.volts) && Number.isFinite(r.amps)) {
    const age = a.nowS - r.epochS;
    if (age >= 0 && age <= CHARGE_VOLTAGE_MAX_AGE_S && Math.abs(r.amps) <= CHARGE_PARKED_MAX_A
        && r.volts >= MIN_REST_V && r.volts < CHARGE_NOT_CHARGING_BELOW_V) {
      return {
        pct: pctOf(socFromOcv(r.volts, chem, r.tempC ?? 25)),
        kind: 'voltage',
        label: age < 15 * 60 ? 'estimate' : `estimate, ${agoText(age)}`,
        detail: `Estimated from ${r.volts.toFixed(2)} V while parked. It reads high for a while after a drive; a measured value replaces it after about an hour parked.`,
      };
    }
  }
  const o = a.lastRest;
  if (chem != null && o && Number.isFinite(o.volts) && o.volts >= MIN_REST_V) {
    return {
      pct: pctOf(socFromOcv(o.volts, chem, o.tempC ?? 25)),
      kind: 'last-rest',
      label: `last rest, ${agoText(Math.max(0, o.ageS))}`,
      detail: 'The last time the battery was measured at rest. It has been used since, so treat it as a starting point.',
    };
  }
  return { pct: null, kind: 'none', label: 'not measured', detail: 'Needs the battery parked and quiet to measure' };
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
/**
 * How much a single crank's resistance can be trusted, as a fraction.
 *
 * ⚠️ MEASURED, NOT CHOSEN. Luke's board recorded four cranks on 2026-09-29 on
 * one battery in one day. Back to back - two starts SIX SECONDS apart, same
 * battery, same temperature - the figures agreed to 0.6%, which is the real
 * repeatability of the measurement. Across the day, as the engine bay went
 * 46.5 -> 53.1 -> 37.2 degC and peak starter draw varied 4.3%, they spread
 * 6.1%. An OLS regression of V on I across the onset, which is immune to
 * baseline error by construction, still left 5.5% - so this is the measurement
 * and the car, not an artifact we can filter away.
 *
 * ⚠️ AND IT IS WHY THE SCREEN STOPPED PRINTING FOUR SIGNIFICANT FIGURES. Luke
 * reported "for 3 cranks, 3 different numbers were used". Three numbers within
 * 6% IS the measurement working; presenting them as 4.848 / 4.972 / 5.144
 * implied a precision the method does not have, so the disagreement read as a
 * fault. A stated uncertainty is the honest form of the same data.
 */
export const CRANK_R_UNCERTAINTY = 0.05;

/**
 * How long cranks must be spread over before a resistance line means wear.
 *
 * ⚠️ 30 DAYS BECAUSE THE SIGNAL HAS TO CLEAR THE NOISE. A crank resistance
 * carries about CRANK_R_UNCERTAINTY of scatter from temperature and from how
 * hard each individual start happened to be. A healthy lead-acid battery adds
 * single-digit percent of resistance over a YEAR, so any window short enough
 * that wear is smaller than the scatter draws a line that is pure noise - and
 * a rising line is what people act on. Luke's four starts spanned 30 minutes
 * and rose 6%, which is entirely within the scatter and read as a failing
 * battery.
 */
export const WEAR_TREND_MIN_DAYS = 30;

export function internalResistance(
  e: Pick<CrankEvent, 'vRest' | 'vMin' | 'iPeak'> & Partial<Pick<CrankEvent, 'iAtVmin'>>,
): number | null {
  const dV = e.vRest - e.vMin;
  // ⚠️ iAtVmin, NOT iPeak, WHENEVER THE DEVICE REPORTS IT. dV is the sag AT THE
  // VOLTAGE MINIMUM; iPeak is the largest draw of the whole crank, latched by a
  // separate argmin at some other instant. Dividing one by the other is a ratio
  // of two unrelated moments, which is exactly the fiction a simultaneous-
  // sampling ADC exists to prevent - the firmware was corrected for this and
  // the app was left doing it. iAtVmin is the current from the same conversion
  // that produced vMin; iPeak remains the fallback for contract-v1 devices,
  // which do not send one.
  const i = e.iAtVmin ?? e.iPeak;
  // ⚠️ A START DRAWS CURRENT OUT OF THE BATTERY (negative here). This took
  // |i|, so the 10-18 front-end fault on 733a (#79-84: current pinned at the
  // +1200 A rail INTO the battery, voltage flat, no recovery tail) became six
  // "cranks" at 0.64-0.72 mOhm - a seventh of every real start - on the
  // resistance chart, the crank list and the crank screen. The firmware's
  // CrankGate also tests |i| (data review 2026-10-20 4.2). No record in the
  // cloud carries PRE_SIGN_FIX, and only #79-84 have i >= 0.
  if (!(i < 0)) return null;           // not a discharge, so not a start
  const dI = -i;
  if (dI < 20 || dV <= 0) return null; // not a real crank
  return dV / dI;
}

/**
 * A recorded "crank" whose current at the voltage minimum flowed INTO the
 * battery: not a start at all (the 10-18 front-end fault on 733a, #79-84).
 * internalResistance refuses it; screens and the alert pass say why instead
 * of a bare dash or a "failed to start".
 *
 * ⚠️ POSITIVE CURRENT, NOT "NOT NEGATIVE" (round-2 review). A record migrated
 * from before the current-sign fix (PRE_SIGN_FIX) carries NO current - NaN on
 * the board, 0 / null on the wire - and is not evidence of a fault.
 */
export function notAStart(e: Pick<CrankEvent, 'iPeak'> & Partial<Pick<CrankEvent, 'iAtVmin' | 'flags'>>): boolean {
  if (e.flags != null && (e.flags & CFlag.PRE_SIGN_FIX)) return false;
  const i = e.iAtVmin ?? e.iPeak;
  return Number.isFinite(i) && i > 0;
}

/** What a screen says about one (notAStart). */
export const NOT_A_START_TEXT =
  'Not a start: the current sensor read current flowing into the battery, not out of it - a fault in the monitor, so no resistance is taken from it.';

/**
 * The resistance-over-time series a chart may draw: one point per crank, in
 * milliohms, oldest first.
 *
 * ⚠️ A POINT IS DROPPED, NEVER DRAWN AS 0. Belt and braces behind the wire
 * fix (R_INT_NOT_MEASURED): whatever produced a bad value - an old row, a
 * cloud pull, a future decoder - a crank only reaches the chart when ALL of
 * these hold:
 *   - it has a real time (epochS finite and > 0);
 *   - the app's own internalResistance() passes its dI >= 20 A, dV > 0 test
 *     and gives a finite, positive value - which is what is plotted;
 *   - the board measured one too: rInt finite and > 0. Null is the board
 *     saying it could not (current clipped, or one of the pre-CrankGate
 *     false triggers whose r_int was nulled in the cloud on 2026-10-20), and
 *     a crank the board could not measure is not one to put on a health trend.
 */
export function resistanceTrendPoints(
  cranks: Pick<CrankEvent, 'epochS' | 'vRest' | 'vMin' | 'iPeak' | 'rInt' | 'flags'>[]
    & Partial<Pick<CrankEvent, 'iAtVmin'>>[],
): { t: number; v: number }[] {
  const out: { t: number; v: number }[] = [];
  for (const c of cranks) {
    if (c.epochS == null || !Number.isFinite(c.epochS) || c.epochS <= 0) continue;
    if (measuredRInt(c.rInt) == null) continue;
    // ⚠️ NOT A START, NOT A DISCHARGE (data review 2026-10-20 4.2). #79-84
    // sat at the +1200 A rail - current INTO the battery - and plotted at
    // 0.64-0.72 mOhm, a seventh of every real crank. A start draws current
    // out of the battery; NO_START and CURRENT_CLIPPED are not measurements.
    if (c.flags & (CFlag.NO_START | CFlag.CURRENT_CLIPPED)) continue;
    const iAt = c.iAtVmin ?? c.iPeak;
    if (!(iAt < 0)) continue;
    const r = internalResistance(c);
    if (r == null || !Number.isFinite(r) || r <= 0) continue;
    out.push({ t: c.epochS, v: r * 1000 });
  }
  return out.sort((a, b) => a.t - b.t);
}

/**
 * Internal resistance falls as a battery warms, so a resistance measured on a
 * hot afternoon and one measured at dawn are not comparable until both are
 * normalised. Arrhenius form with beta ~= 1500 K.
 *
 * This normalisation is why it can be applied in exactly ONE place. An earlier
 * version corrected for temperature when converting resistance to CCA but not
 * when deriving the reference resistance, so a healthy battery reported 100%
 * health and "387 CCA" against its own 600 CCA rating at the same time — two
 * numbers from the same measurement that contradicted each other on screen.
 */
export const R_TEMP_BETA_K = 1500;

export function resistanceAt25C(rMeasured: number, tempC: number): number {
  const T = tempC + 273.15;
  const T25 = 298.15;
  return rMeasured / Math.exp(R_TEMP_BETA_K * (1 / T - 1 / T25));
}

/* ------------------------------------------------------------------ *
 * The CDR's own temperature curve, as an alternative to the above
 * ------------------------------------------------------------------ */

/**
 * The Critical Design Review specifies FOUR stated gains rather than a
 * continuous law: -20 C 1.55x, 0 C 1.20x, 25 C 1.00x, 60 C 0.95x.
 *
 * ⚠️ THIS IS NOT THE SAME CURVE AS resistanceAt25C ABOVE, AND THEY DIVERGE
 * SHARPLY AWAY FROM 25 C. Measured on a 6.2 mOhm crank against a 600 CCA
 * rating: identical at 25 C, 15 points of SOH apart at 38 C, 24 at 45 C and
 * 44 at 60 C, with the CDR curve reading HIGHER (healthier) when hot and
 * lower when cold. Neither is obviously wrong -
 * Arrhenius is the physics, the piecewise gains are what the team specified and
 * measured against - so the app shows BOTH and says which is which rather than
 * picking one silently. Chris's call, 2026-09-25.
 *
 * Piecewise-LINEAR between the four points and clamped outside them. A
 * polynomial through four points curls away at the ends and there is no data
 * out there to justify the shape it would invent.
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

/** R0 normalised to 25 C using the CDR's piecewise gains. */
export function resistanceAt25C_Cdr(rMeasured: number, tempC: number): number {
  const f = cdrTempFactor(tempC);
  return f > 0 ? rMeasured / f : rMeasured;
}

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

/** CCA implied by a resistance. Pass the measured resistance and its temperature. */
export function ccaFromResistance(rOhm: number, tempC = 25, _chemistry: Chemistry = Chemistry.Flooded): number {
  if (rOhm <= 0) return 0;
  const r25 = resistanceAt25C_Cdr(rOhm, tempC);
  return Math.round(((SOH_REFERENCE_V - SOH_CUTOFF_V) * CCA_DERATE) / r25);
}

/**
 * The 25 °C resistance a healthy new battery of this rating should show.
 * `chemistry` is accepted for call compatibility and has no effect (see
 * SOH_REFERENCE_V); `derate` exists so the sensitivity band can be computed
 * at other plausible values of the rule-of-thumb constant.
 */
export function expectedNewResistance(
  ratedCca: number, _chemistry: Chemistry = Chemistry.Flooded, derate = CCA_DERATE,
): number {
  return ((SOH_REFERENCE_V - SOH_CUTOFF_V) * derate) / Math.max(1, ratedCca);
}

/**
 * The one SOH formula: clamp(R_ref / R25, 0, 1). The resistance ratio IS the
 * CCA ratio, which is the unit the 65 % replace threshold is stated in, and
 * the unit in which a per-battery baseline cancels the constant entirely.
 * Identical to est::sohRatioPct in the firmware (which returns percent).
 */
export function sohFromResistance(resistance25: number, rRef: number): number {
  const ratio = resistance25 / Math.max(1e-6, rRef);
  return Math.max(0, Math.min(1, 1 / Math.max(1e-6, ratio)));
}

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

export function sohSensitivity(
  resistance25: number, ratedCca: number, chemistry: Chemistry = Chemistry.Flooded,
): { lo: number; hi: number } {
  return {
    lo: sohFromResistance(resistance25, expectedNewResistance(ratedCca, chemistry, CCA_DERATE_PLAUSIBLE.lo)),
    hi: sohFromResistance(resistance25, expectedNewResistance(ratedCca, chemistry, CCA_DERATE_PLAUSIBLE.hi)),
  };
}

/**
 * The lowest voltage that can plausibly be a RESTED 12 V battery. Even a fully
 * flat lead-acid battery sits near 11.8 V once it has settled; anything below
 * this was measured while something was still happening.
 */
export const MIN_REST_V = 11.0;

/**
 * Is this crank usable as a measurement of HEALTH?
 *
 * R = ΔV/ΔI is only a statement about the battery when V_rest is a genuine
 * resting voltage. On a no-start morning it is not: the engine is cranked
 * repeatedly, each attempt begins before the pack has recovered, and V_rest is
 * read while the voltage is already collapsed. ΔV is then small for a large ΔI
 * — which arithmetically looks like a superb battery.
 *
 * Measured, on the exact case this guards: four real cranks from a dying
 * battery plus six no-start attempts reported 100 % health and 4841 CCA on a
 * 600 CCA battery, on the morning the car would not start. That is the worst
 * possible moment to be told the battery is fine, and the firmware had already
 * labelled every one of those records NO_START.
 *
 * The firmware is the authority here — it can see the crank, we only see the
 * summary — so its own quality bits are honoured rather than second-guessed.
 * The voltage floor is defence in depth for a build whose flags are wrong.
 */
/**
 * The CDR's own admission gate for a resistance health measurement:
 * SOC > 70 %, temperature > 0 C, taken on a crank after a real rest.
 *
 * ⚠️ A HALF-FLAT BATTERY HAS A GENUINELY HIGHER INTERNAL RESISTANCE, AND THAT
 * IS NOT DEGRADATION. Without this gate a discharged battery is scored as a
 * worn one, and the number looks entirely reasonable. Measured on Millennium
 * Falcon: both of its cranks rested at 12.03 V and 12.07 V - about 45 % and
 * 48 % SOC on the flooded curve, where 70 % is 12.36 V - and produced R0 near
 * 9.5 mOhm against an expected-new 3.5 mOhm. Scored as health that is a dead
 * battery; gated as the CDR specifies it is simply not a valid sample, which
 * is the honest answer and the one Luke asked for.
 *
 * ⚠️ THE CDR'S OTHER TWO CONDITIONS ARE NOT ENFORCED HERE, DELIBERATELY. It
 * also specifies Temp > 0 C and a rest of more than 8 hours. Neither is
 * implemented yet, and adding the temperature one would refuse the very cranks
 * that __tests__/estimation.test.ts uses to prove the -20 C normalisation is
 * applied correctly - the regression guarding the "five cold and five warm
 * starts read 41 % health" bug. Refusing cold cranks outright and normalising
 * them correctly are different claims about what the curve is for, and that is
 * a decision for Chris and Luke rather than a gap to quietly close. Recorded
 * in OPEN_WORK.md instead.
 */
export const MIN_SOC_FOR_SOH = 0.70;

/**
 * ⚠️ THE SECOND PARAMETER IS NARROWED BECAUSE Array.filter PASSES THE INDEX.
 * A bare point-free filter over this hands element, INDEX, array - so a plain
 * `chem = Chemistry.Flooded` default is overridden by 0, 1, 2, 3... and
 * OCV_TABLE[4] is undefined, which crashes inside socFromOcv on the fifth
 * crank. Flooded happens to be 0, so the first element always looked fine.
 * Validating the argument rather than trusting the default makes the
 * point-free call safe wherever it already exists.
 */
/**
 * CFlag bit 6, SAMPLES_LOST: the firmware (0.28+) sets it when the sampler
 * dropped conversions inside the crank, so the waveform and r_int were taken
 * with gaps. Older boards never set it and the app reads 0.
 *
 * ⚠️ LOCAL CONSTANT UNTIL contract.ts GAINS CFlag.SAMPLES_LOST (another lane
 * owns contract.ts; the lead folds this into the enum at integration).
 */
export const CFLAG_SAMPLES_LOST = 0x40;

/*
 * ⚠️ SAMPLES_LOST NO LONGER REFUSES A CRANK (JS build 45, Chris 2026-10-02).
 * It refused one outright, and every crank since firmware 0.29 carries it, so
 * no new start could update health ("10 starts, none usable yet"). The flag
 * means AT LEAST ONE conversion was missed anywhere in the record - the
 * pre-trigger history included - out of thousands, and the count itself is
 * not on the wire (firmware BleWire.h), so the app cannot weigh it. The
 * evidence says the loss is small: Lukesmobile's cranks #14-#20, all flagged,
 * read r_int 5.18-5.37 mOhm, v_min 7.95-8.27 V and i_peak 837-869 A - as tight
 * as the unflagged #1-#13 (4.85-5.14 mOhm). And health is the MEDIAN of up to
 * ten cranks, so one crank with a real hole in it cannot move the figure. The
 * flag still shows on the crank (CFlag.SAMPLES_LOST) and in the method panel;
 * it is just not a reason to throw the measurement away.
 */

/**
 * Why a crank is not a health measurement. One variant per gate in
 * measurementRefusal, in the order the gates are checked, so the screen can
 * say which one the crank failed instead of printing one sentence for all of
 * them.
 */
export type MeasurementRefusal =
  | { reason: 'chemistry-unknown' }
  | { reason: 'no-start' }
  | { reason: 'rest-uncertain' }
  | { reason: 'rest-too-low'; vRest: number }
  | { reason: 'current-clipped' }
  | { reason: 'no-temperature' }
  | { reason: 'temp-frozen' }
  | { reason: 'below-soc-gate'; socPct: number };

/**
 * The gate behind isMeasurementGrade, returning WHICH condition refused the
 * crank (null when it is admitted). isMeasurementGrade is defined as
 * `measurementRefusal(...) == null`, so the two cannot drift apart.
 *
 * ⚠️ THE REASON IS WHAT THE SCREEN PRINTS. The SOH panel used to branch on
 * the boolean alone and explain every refusal as 'taken at about N% charge,
 * below the 70%', with N from `tempC ?? 25` - so a crank refused for having
 * NO temperature was explained with a charge figure computed from the very
 * 25 C substitution the gate refuses, and a 12.6 V crank read 'about 100%
 * charge, below the 70%'. A wrong explanation under a heading about accuracy
 * is the same defect as a wrong number.
 */
/**
 * A rested-voltage anchor the SOC gate may prefer over a crank's own vRest -
 * typically an ocv_readings row (DB.listOcv mapped to this shape).
 */
export interface RestedAnchor {
  epochS: number;
  volts: number;
  /** The reading's own temperature, when the row had one: for turning it into a charge (history.ts). */
  tempC?: number | null;
  /** How long it had rested when read, when known: 12 h+ is the settled tier (history.ts). */
  restedS?: number | null;
  /** The log shows the board's temperature stuck at this reading's tempC (lib/tempHealth.ts). */
  tempFrozen?: boolean;
}

/** Stored predictions are not true rests; never borrow a previous battery's anchor. */
export function qualifiedRestedAnchors(
  rows: { epoch_s: number; volts: number; rested_s: number | null; temp_c?: number | null }[],
  batteryStartS: number | null = null,
): RestedAnchor[] {
  return rows.filter((r) => Number.isFinite(r.epoch_s) && r.epoch_s > 0
    && Number.isFinite(r.volts) && (r.rested_s ?? 0) >= SETTLED_REST_S
    && (batteryStartS == null || r.epoch_s >= batteryStartS))
    .map((r) => ({
      epochS: r.epoch_s, volts: r.volts,
      ...(r.temp_c != null && Number.isFinite(r.temp_c) ? { tempC: r.temp_c } : {}),
      ...(r.rested_s != null && Number.isFinite(r.rested_s) ? { restedS: r.rested_s } : {}),
    }));
}

/**
 * The newest rested-voltage anchor strictly before `epochS`, or null.
 *
 * ⚠️ R3 (field data 2026-10-06). A crank's own vRest is read with the key ON
 * (2-4 A for ignition/accessories) immediately before the crank, 140-200 mV
 * low on a morning start versus the battery actually sitting all night -
 * enough to put a genuinely ~85-90 % battery just under the 70 % SOC gate.
 * #21, #23, #29 and #35 (12.407 V -> "69.5 %", refused "under 70 %") were all
 * this: the board's own settled reading that same morning (12.5875 V) and the
 * log just before the crank (12.546 V) both say the battery was fine.
 * `anchors` need not be sorted; this is O(n) per call, which is fine for the
 * handful of OCV rows a vehicle accumulates.
 */
export function restedVoltsBefore(anchors: RestedAnchor[], epochS: number | null): number | null {
  if (epochS == null || !Number.isFinite(epochS)) return null;
  let best: RestedAnchor | null = null;
  for (const a of anchors) {
    // A high reading days ago cannot exonerate a battery discharged since.
    // Reuse the stored-SOC seed's 12 h ceiling; this is a bound, not proof
    // that no load occurred between the rest and this crank.
    const age = epochS - a.epochS;
    if (age > 0 && age <= MAX_OCV_SEED_AGE_S && Number.isFinite(a.volts)
        && (!best || a.epochS > best.epochS)) best = a;
  }
  return best ? best.volts : null;
}

export function measurementRefusal(c: CrankEvent, chemArg?: unknown, lastRestedV?: number | null): MeasurementRefusal | null {
  // ⚠️ AN UNKNOWN CHEMISTRY REFUSES RATHER THAN GUESSING FLOODED. The old
  // narrowing defaulted anything that was not 0-3 to Flooded, which is how a
  // bare point-free filter over isMeasurementGrade quietly gated index 4+ on
  // the flooded curve while indices 1-3 were gated on AGM/EFB/Gel. undefined
  // keeps its documented Flooded default; a NUMBER that is not a chemistry is
  // not a curve, and a crank cannot be graded against no curve.
  const chem: Chemistry | null = chemArg === undefined ? Chemistry.Flooded
    : (typeof chemArg === 'number' && OCV_CHEMISTRIES.has(chemArg)) ? chemArg as Chemistry : null;
  if (chem == null) return { reason: 'chemistry-unknown' };
  // ⚠️ A FROZEN SENSOR IS NO TEMPERATURE EITHER (data review 2026-10-20 5.1):
  // 733a read 19.625 C for 55 h through six drives, flagged valid, and fed
  // nine of the headline's ten cranks. lib/tempHealth.ts marks such cranks.
  // FIRST, before the soft refusals: provisionalSoh corrects 'rest-uncertain'
  // and 'below-soc-gate' cranks to 25 C, and a stuck temperature must not be
  // the one it corrects with (review of this change, F1).
  if (c.tempFrozen) return { reason: 'temp-frozen' };
  if (c.flags & CFlag.NO_START) return { reason: 'no-start' };              // never rested between attempts
  if (c.flags & CFlag.REST_UNCERTAIN) return { reason: 'rest-uncertain' };  // firmware says R_int is soft
  // ⚠️ A CLIPPED CURRENT UNDERSTATES dI, SO R READS HIGH (data review
  // 2026-10-20 4.6: the firmware's comment has the sign backwards). The six
  // records carrying it so far (#79-84, a front-end fault at the +1200 A rail)
  // were also NO_START; a real clipped crank is refused the same way.
  if (c.flags & CFlag.CURRENT_CLIPPED) return { reason: 'current-clipped' };
  // SAMPLES_LOST is deliberately NOT a gate - see the note under CFLAG_SAMPLES_LOST.
  if (c.vRest < MIN_REST_V) return { reason: 'rest-too-low', vRest: c.vRest };
  // ⚠️ NO TEMPERATURE, NO GRADE. This read `c.tempC ?? 25`, which normalised a
  // crank from a board whose P3T1755 never answered as if it were a 25 C
  // crank - up to 1.55x wrong at -20 C - and published a health figure with
  // no qualifier change. The firmware gate (est::sohGate NoTemp) refuses the
  // same crank; so does this. Cranks that CAN be graded still are.
  if (c.tempC == null || !Number.isFinite(c.tempC)) return { reason: 'no-temperature' };
  // ⚠️ R3: gate on the last TRUE rest, not vRest, when one is available and
  // HIGHER - a key-on load can only pull vRest down, so a stale anchor lower
  // than vRest is not preferred; it would be guessing the battery is worse
  // off than the crank itself says.
  const gateV = (lastRestedV != null && Number.isFinite(lastRestedV) && lastRestedV > c.vRest) ? lastRestedV : c.vRest;
  const soc = socFromOcv(gateV, chem, c.tempC);
  if (soc < MIN_SOC_FOR_SOH) return { reason: 'below-soc-gate', socPct: Math.round(soc * 100) };
  return null;
}

export function isMeasurementGrade(c: CrankEvent, chemArg?: unknown, lastRestedV?: number | null): boolean {
  return measurementRefusal(c, chemArg, lastRestedV) == null;
}

/**
 * The sentence the SOH method panel prints under a refused crank. Every
 * variant says the measurement is shown but is NOT what the headline is based
 * on; only the SOC-gate variant mentions a charge figure, and that figure is
 * the crank's own temperature-corrected one (measurementRefusal only reaches
 * that gate with a finite tempC), never a 25 C substitute.
 */
export function measurementRefusalHint(r: MeasurementRefusal): string {
  const tail = 'Shown so you can see the measurement; it is NOT what the health figure above is based on. Tap a row to see what each method measures.';
  switch (r.reason) {
    case 'chemistry-unknown':
      return `This battery's chemistry is not one the app knows (chemistry unknown), so there is no curve to grade the crank against and no health figure can be derived from it. ${tail}`;
    case 'no-start':
      return `The board flagged this crank NO_START: the engine did not catch and the battery never rested between attempts, so its rest voltage was read while already collapsed and the resistance flatters it. ${tail}`;
    case 'rest-uncertain':
      return `The board flagged this crank REST_UNCERTAIN: it was not sure the battery was at rest before the crank, so the resistance it measured is soft. ${tail}`;
    case 'rest-too-low':
      return `This crank rested at only ${r.vRest.toFixed(2)} V before the start, below the ${MIN_REST_V.toFixed(1)} V at which a resting voltage can be read as charge at all. ${tail}`;
    case 'current-clipped':
      return `The board flagged this crank CURRENT_CLIPPED: the current ran past what the amplifier can measure, so the current is understated and the resistance reads high. ${tail}`;
    case 'temp-frozen':
      return `The monitor's temperature reading was stuck at this crank's value for hours, through drives, so it is not a measurement - this crank cannot be normalised to 25 °C. Power-cycling the monitor may bring the sensor back. ${tail}`;
    case 'no-temperature':
      return `No temperature was recorded with this crank, so it cannot be normalised to 25 °C and is not a health measurement — resistance moves up to 1.55× with temperature, and assuming 25 °C would be inventing that correction. ${tail}`;
    case 'below-soc-gate':
      return `This crank was taken at about ${r.socPct}% charge, below the 70% the CDR requires before internal resistance means anything — a part-discharged battery genuinely reads higher, and that is not wear. ${tail}`;
  }
}

/**
 * The charge a single resting-voltage reading implies, in whole percent, for
 * the 'Implies' Stat and anywhere else a screen derives SOC from a stored
 * volts/temp_c pair at display time (A08).
 *
 * ⚠️ THE BOUNDARY GUARD FOR socFromOcv. chemistry.ts throws RangeError on a
 * chemistry outside the wire enum, deliberately, and a screen must never let
 * that reach render: the chemistry byte here comes from a DB row, so it is
 * checked with isChemistry() and an unknown one yields null - 'chemistry
 * unknown' on screen, not a Flooded number and not a crash. A null or
 * non-finite temperature reads as 25 C, which is the shared fixture's rule
 * for an OCV row with no temperature (it is a reading of volts, not a grade).
 */
export function impliedSocPct(volts: number, chemistry: unknown, tempC: number | null | undefined): number | null {
  if (!isChemistry(chemistry)) return null;
  const t = tempC != null && Number.isFinite(tempC) ? tempC : 25;
  return Math.round(socFromOcv(volts, chemistry, t) * 100);
}

/**
 * The health fraction to SHOW, or null when there is nothing worth showing.
 *
 * computeSoh returns `soh: 1` alongside `band: 'unknown'` for insufficient
 * data, because 1 is the identity for a ratio. That is correct arithmetic and a
 * dangerous display value: handed straight to healthLabel() it paints a green
 * "Good" pill on a vehicle that has produced no usable measurement at all.
 *
 * That path became reachable the moment no-start cranks started being filtered
 * out — so the no-start morning stopped reporting a fake 100 % and started
 * reporting a green "Good" instead. Same lie, quieter.
 *
 * Anything user-facing reads health through this, never off `.soh` directly.
 */
/**
 * How many measurement-grade cranks a definite health band needs.
 *
 * ⚠️ EXPORTED SO THE SCREEN CANNOT DISAGREE WITH THE GATE. It was a local
 * const inside computeSoh, and "How this is calculated" renders a state of
 * health from the LAST crank alone - so with two usable cranks the headline
 * correctly said Unknown while the panel underneath printed a number. Two
 * surfaces, one battery, two answers, and the one with more detail looked more
 * authoritative. A second hard-coded 3 in the screen would have drifted the
 * same way, so both now read this.
 */
export const MIN_CRANKS_FOR_A_BAND = 3;

/**
 * How many of the newest cranks the headline state of health is computed
 * over (store.ts refreshFleet). Exported so the health history (history.ts)
 * gives every point the same window the headline had at that moment, and its
 * newest point cannot be a median the headline never saw.
 */
export const HEADLINE_CRANK_WINDOW = 30;

export function displaySoh(soh: SohResult | null | undefined): number | null {
  if (!soh || soh.band === 'unknown') return null;
  return soh.soh;
}

/**
 * The commissioning baseline: what this battery measured when it was new,
 * expressed in the SAME units as everything it will later be compared against.
 *
 * The units are the entire point. computeSoh divides a 25 °C-normalised reading
 * by this number, and the fallback used when it is absent —
 * expectedNewResistance() — is explicitly a 25 °C quantity. Storing a RAW
 * reading here would leave the two possible references in different units, and
 * the error is permanent because a baseline is captured once and then anchors
 * every future reading:
 *
 *   - captured on a winter morning, the reference is too high and the battery
 *     is flattered for the rest of its life — a genuinely 50 %-worn battery
 *     still reports 100 % and is never condemned;
 *   - captured in a hot engine bay, the reference is too low and a brand-new
 *     battery reports 79 % and raises a "weakening" alert on day one.
 *
 * Each reading is normalised BEFORE the median, for the same reason computeSoh
 * does: a median of raw values corrected once afterwards applies a correction
 * that does not belong to the reading it lands on.
 *
 * Returns null when there are too few usable cranks to anchor anything. Falling
 * back to the rated CCA is honest; an invented baseline is not.
 */
/**
 * ⚠️ `chemistry` DEFAULTS TO FLOODED ONLY UNTIL store.ts PASSES THE BATTERY'S.
 * The default keeps the one remaining one-argument caller (store.ts, another
 * lane's file) compiling and behaving exactly as it did; the lead drops the
 * default at integration so no caller can grade against the wrong curve by
 * omission. Every caller in this lane passes it explicitly.
 */
export function baselineFromCranks(
  cranks: CrankEvent[], chemistry: Chemistry = Chemistry.Flooded, min = 3, take = 5,
  restedOcv: RestedAnchor[] = [],
): number | null {
  const earliest = cranks
    // ⚠️ NOT A BARE POINT-FREE FILTER. Array.filter passes (element,
    // index, array), so the index was read as the chemistry: cranks 1-3 were
    // gated on AGM, EFB and Gel and crank 4+ on Flooded, whatever the battery.
    .filter((c) => isMeasurementGrade(c, chemistry, restedVoltsBefore(restedOcv, c.epochS)))
    // ⚠️ THE SEQ TIE-BREAK IS LOAD-BEARING, NOT TIDINESS. Against real firmware
    // every epochS in one download used to be identical — the device stamped
    // records at transfer time, not capture time — so this comparator returned
    // 0 for every pair. Array.prototype.sort is stable, the input arrives
    // newest-first from `ORDER BY epoch_s DESC, seq DESC`, and the slice below
    // therefore took the NEWEST five as the "when new" anchor: the most worn
    // cranks on the battery, which inflates SoH permanently because
    // baseline_resistance is written once and never recomputed. The firmware
    // now stamps capture time, but seq is the durable key regardless — it is
    // seeded from flash across reboots, so it is monotonic for the life of the
    // device even when the clock is not.
    .sort((a, b) => ((a.epochS ?? 0) - (b.epochS ?? 0)) || (a.seq - b.seq))
    // ⚠️ AND THE FALLBACK MUST USE THE SAME GATE AS THE MEASUREMENT. This read
    // `internalResistance(c) ?? (c.rInt > 0 ? c.rInt : null)`, which reaches for
    // the device's own number for exactly the cranks the app just rejected:
    // internalResistance refuses anything under 20 A as too small to be a real
    // crank, while the firmware computes r_int on anything over 1 A. So a
    // 3-amp accessory dip that the app deliberately threw out came back in
    // through the fallback and anchored the battery's lifetime health on it.
    // computeSoh accepts only internalResistance(); the two agree now.
    .map((c) => ({ r: internalResistance(c), tempC: c.tempC }))
    .filter((x): x is { r: number; tempC: number | null } => x.r != null && x.r > 0)
    .slice(0, take);
  if (earliest.length < min) return null;
  const norm = earliest.map((x) => resistanceAt25C_Cdr(x.r, x.tempC ?? 25)).sort((a, b) => a - b);
  return norm[Math.floor(norm.length / 2)];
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
  /** R3: rested-voltage anchors (ocv_readings), to gate the SOC check on the last true rest, not a loaded vRest. */
  restedOcv?: RestedAnchor[];
}

export interface SohResult {
  /** 0..1 overall health, R_ref / R25 with R25 on the CDR temperature curve. */
  soh: number;
  /**
   * The same median with R25 on the Arrhenius curve instead, 0..1, or null
   * when nothing was usable. Not a second verdict: the spread between this and
   * `soh` is how much the choice of curve matters at the temperatures these
   * cranks were taken, and the screen shows it as a range beside the headline.
   */
  sohByArrhenius: number | null;
  confidence: number;
  /** Median resistance across recent cranks, NORMALISED to 25 °C, in ohms. */
  resistance: number | null;
  /** What that resistance implies in CCA terms. */
  estimatedCca: number | null;
  /** Which reference the ratio was taken against. */
  basis: 'baseline' | 'rated' | 'insufficient-data';
  band: 'good' | 'watch' | 'replace' | 'unknown';
  /**
   * Signals behind the number. `impact` is the share of the score attributable
   * to that signal; rows with impact 0 are context, not deductions. Only the
   * resistance ratio moves the score — see computeSoh for why.
   */
  factors: { label: string; value: string; impact: number }[];
  /**
   * How many cranks were considered, and how many survived isMeasurementGrade.
   *
   * ⚠️ THE DIFFERENCE IS A SENTENCE THE USER NEEDS. The home card said "no
   * crank data" whenever there was no CCA to show, which is true of a vehicle
   * that has never been started with the monitor fitted AND of one whose starts
   * were all rejected - and those want opposite advice. Measured 2026-09-29:
   * one vehicle had a single crank scoring 0.6972 against the 0.70 SoC gate,
   * rejected by 0.28 of a percentage point, and was told it had no data.
   */
  cranksSeen: number;
  cranksUsable: number;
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
  // Filter BEFORE slicing, so a morning of no-start attempts falls back to the
  // last ten trustworthy cranks rather than being scored on the bad ones.
  // ⚠️ THE CHEMISTRY IS PASSED EXPLICITLY. A bare point-free filter over
  // isMeasurementGrade handed Array.filter's INDEX in as the chemistry, so on the live board crank
  // seq 9 (12.43 V at 36.1 C, index 3) was gated on the Gel curve and refused
  // while the same crank passes on Flooded: cranksUsable read 9 of 10 and the
  // median moved. Flooded is 0, so the first element always looked right.
  // ⚠️ AN UNKNOWN CHEMISTRY IS A REFUSAL, NOT A CRASH AND NOT FLOODED. A
  // battery row carrying chemistry 5 (a hostile catalog insert, or a future
  // firmware's fifth chemistry) used to reach OCV_TABLE[5] inside the fleet
  // render and throw; defaulting it to Flooded would grade an unknown battery
  // on a curve nobody chose. The output says which input is missing.
  if (!isChemistry(chemistry)) {
    return {
      soh: 1, sohByArrhenius: null, confidence: 0, resistance: null, estimatedCca: null,
      basis: 'insufficient-data', band: 'unknown',
      cranksSeen: cranks.length, cranksUsable: 0,
      factors: [{
        label: 'Battery chemistry',
        value: `Chemistry unknown (${String(chemistry)}) — no resting-voltage curve applies, so no crank can be admitted. Edit the battery to set it.`,
        impact: 0,
      }],
      monthsRemaining: null,
    };
  }
  const usable = cranks.filter((c) => isMeasurementGrade(c, chemistry, restedVoltsBefore(input.restedOcv ?? [], c.epochS)));
  const recent = usable.slice(0, 10);
  // Every reading is normalised to 25 °C AS IT IS READ, before any median or
  // spread is taken across them. See below for why the order matters.
  // isMeasurementGrade has refused every crank without a temperature, so the
  // `?? 25` below is unreachable and exists only to satisfy the type.
  const resistances = recent
    .map((c) => {
      const r = internalResistance(c);
      return r != null && r > 0 ? resistanceAt25C_Cdr(r, c.tempC ?? 25) : null;
    })
    .filter((r): r is number => r != null)
    .sort((a, b) => a - b);
  // ⚠️ THE SAME MEDIAN ON THE OTHER SANCTIONED CURVE, carried out so the screen
  // can show the spread as a range rather than a second point estimate. The
  // board's P3T1755 reads engine-bay AIR with a ~40 min lag, not electrolyte;
  // both curves are fed that, and on the live board's own cranks (36-55 C)
  // they disagree by up to 19 points. Neither curve is changed here; the
  // disagreement is reported. The real fix is a battery-case thermistor (V2).
  const arrhenius = recent
    .map((c) => {
      const r = internalResistance(c);
      return r != null && r > 0 ? resistanceAt25C(r, c.tempC ?? 25) : null;
    })
    .filter((r): r is number => r != null)
    .sort((a, b) => a - b);

  if (resistances.length === 0) {
    return {
      soh: 1, sohByArrhenius: null, confidence: 0, resistance: null, estimatedCca: null,
      basis: 'insufficient-data', band: 'unknown',
      cranksSeen: cranks.length, cranksUsable: usable.length,
      factors: [{
        label: 'Cranking data',
        value: cranks.length
          ? 'No usable cranks — recent starts were no-starts or taken without rest'
          : 'No crank events recorded yet',
        impact: 0,
      }],
      monthsRemaining: null,
    };
  }

  // The median is now taken over values that are ALREADY at 25 °C.
  //
  // This previously took the median of the RAW resistances and corrected that
  // one value by the median TEMPERATURE — which is a different operation, and a
  // wrong one. With a mix of cold and warm starts the median resistance and the
  // median temperature come from different cranks, so the correction applied
  // does not belong to the reading it is applied to. Five cold (-20 °C) and five
  // warm (25 °C) starts on a perfectly healthy battery selected a cold
  // resistance, "corrected" it as though it had been measured at 25 °C, and
  // reported 41 % health — a critical "replace" alert on a good battery.
  const resistance25 = resistances[Math.floor(resistances.length / 2)];
  const estimatedCca = ccaFromResistance(resistance25, 25, chemistry);

  const reference = baselineResistance ?? expectedNewResistance(ratedCca, chemistry);
  const basis: SohResult['basis'] = baselineResistance ? 'baseline' : 'rated';

  // Cranking ability is inversely proportional to internal resistance, so the
  // resistance ratio IS the CCA ratio — which is the unit the industry states
  // its replacement threshold in ("below ~65% of rated CCA"). Defining SoH this
  // way keeps the headline percentage and the CCA figure consistent by
  // construction rather than by coincidence.
  let soh = sohFromResistance(resistance25, reference);
  factors.push({
    label: 'Internal resistance',
    value: `${(resistance25 * 1000).toFixed(1)} mΩ vs ${(reference * 1000).toFixed(1)} mΩ ${basis === 'baseline' ? 'when new' : 'expected'}`,
    impact: soh - 1,
  });
  const sohByArrhenius = arrhenius.length
    ? sohFromResistance(arrhenius[Math.floor(arrhenius.length / 2)], reference) : null;
  const temps = recent.map((c) => c.tempC).filter((t): t is number => t != null);
  factors.push({
    label: 'Temperature input',
    value: `board temperature (engine-bay air, ~40 min lag), not electrolyte`
      + (temps.length ? `: ${Math.min(...temps).toFixed(0)}–${Math.max(...temps).toFixed(0)} °C across these cranks` : '')
      + `, normalised with the CDR curve`
      + (sohByArrhenius != null && Math.abs(sohByArrhenius - soh) >= 0.005
        ? `; the Arrhenius curve on the same cranks reads ${Math.round(sohByArrhenius * 100)} %` : ''),
    impact: 0,
  });

  // Minimum crank voltage and calendar age are reported as CONTEXT, not as
  // additional penalties on the score.
  //
  // Terminal voltage during a crank is V_rest - I*R: for a given starter draw it
  // is *determined* by the internal resistance already counted above. Deducting
  // for a low dip on top of the resistance it came from punishes one physical
  // cause twice, and it breaks the headline number away from the CCA figure
  // shown beside it — a battery reading "56% health, 408 CCA of 650" is telling
  // the user two different things about the same measurement.
  //
  // Both signals still matter, so both still raise their own alerts (see
  // domain/alerts.ts) and both are surfaced here for the "why" panel.
  const worstVMin = Math.min(...recent.map((c) => c.vMin));
  factors.push({
    label: 'Cranking voltage',
    value: worstVMin < CRANK_FLOOR_V
      ? `dips to ${worstVMin.toFixed(2)} V — below the ${CRANK_FLOOR_V} V floor`
      : `holds ${worstVMin.toFixed(2)} V`,
    impact: 0,
  });

  let ageMonths: number | null = null;
  if (installedAt) {
    ageMonths = (now - installedAt) / (30.44 * 86400);
    factors.push({
      label: 'Age',
      value: `${(ageMonths / 12).toFixed(1)} years in service`,
      impact: 0,
    });
  }

  // Confidence grows with how many cranks we have and how consistent they are.
  const spread = resistances.length > 2 ? (resistances[resistances.length - 1] - resistances[0]) / resistance25 : 1;
  let confidence = Math.min(1, resistances.length / 8) * (1 - Math.min(0.6, spread));
  if (basis === 'rated') confidence *= 0.7; // no baseline => softer claim
  confidence = Math.max(0.05, confidence);

  // ⚠️ ONE CRANK IS NOT A HEALTH VERDICT. The only insufficiency exit above is
  // `resistances.length === 0`, so a single usable crank fell straight through
  // to a definite band - and displaySoh() only suppresses 'unknown', so the
  // fleet card showed a confident green "Good" (or a red "Replace") from one
  // reading. The whole reason computeSoh takes a MEDIAN of ten is that a single
  // cold-soaked start should not condemn a battery and a single warm one should
  // not exonerate it; honouring that everywhere except the final label is
  // exactly the case the median exists to prevent.
  const band: SohResult['band'] =
    resistances.length < MIN_CRANKS_FOR_A_BAND ? 'unknown'
      : soh < SOH_REPLACE_BELOW ? 'replace'
      : soh < SOH_WATCH_BELOW ? 'watch'
      : 'good';
  if (resistances.length < MIN_CRANKS_FOR_A_BAND) {
    factors.push({
      label: 'Not enough starts yet',
      value: `${resistances.length} usable of ${MIN_CRANKS_FOR_A_BAND} needed`,
      impact: 0,
    });
  }

  return {
    soh, sohByArrhenius, confidence, resistance: resistance25, estimatedCca, basis, band, factors,
    monthsRemaining: projectMonthsRemaining(usable, reference, ageMonths),
    cranksSeen: cranks.length, cranksUsable: usable.length,
  };
}

/* ------------------------------------------------------------------ *
 * What the Health figure SHOWS when there is no band (JS build 45)
 * ------------------------------------------------------------------ */

/**
 * A health figure to SHOW when computeSoh gives no band.
 *
 * ⚠️ PROVISIONAL, AND ONLY A FIGURE. computeSoh refuses to band fewer than
 * MIN_CRANKS_FOR_A_BAND starts, and the gates refuse a crank taken below 70%
 * charge or without a rest - for good reasons, kept: those figures read worse
 * than the battery is. But the card then showed "—" for a vehicle with ten
 * recorded starts (Chris, 2026-10-02). This returns the same median over what
 * there is, with the reason it is provisional, for the screen to show muted.
 * It never sets a band, so it moves no alert, no pill and no fleet order.
 *
 *   1. 1-2 usable starts: computeSoh's own median, "N of 3 starts needed".
 *   2. none usable: the newest starts refused only for a SOFT reason -
 *      below the 70% charge gate, or no rest before the start - normalised to
 *      25 °C like any other. A no-start, a missing temperature or a rest below
 *      11 V is not a measurement of the battery at all and is never used.
 */
export interface ProvisionalSoh {
  soh: number;
  estimatedCca: number | null;
  /** The caption: why this is not a full health figure. */
  reason: string;
}

export function provisionalSoh(input: SohInput, soh: SohResult | null | undefined): ProvisionalSoh | null {
  if (soh && soh.band !== 'unknown') return null;          // the real figure is shown
  const { cranks, ratedCca, chemistry, baselineResistance } = input;
  if (!isChemistry(chemistry)) return null;
  if (soh && soh.resistance != null) {
    return {
      soh: soh.soh,
      estimatedCca: soh.estimatedCca,
      reason: `${soh.cranksUsable} of ${MIN_CRANKS_FOR_A_BAND} starts needed`,
    };
  }
  const reference = baselineResistance ?? expectedNewResistance(ratedCca, chemistry);
  const soft: { r25: number; refusal: MeasurementRefusal }[] = [];
  for (const c of cranks) {
    if (soft.length >= 10) break;
    const refusal = measurementRefusal(c, chemistry, restedVoltsBefore(input.restedOcv ?? [], c.epochS));
    if (!refusal || (refusal.reason !== 'below-soc-gate' && refusal.reason !== 'rest-uncertain')) continue;
    if (c.flags & CFlag.NO_START) continue;               // rest-uncertain is checked after it, but be explicit
    if (c.tempFrozen || c.tempC == null || !Number.isFinite(c.tempC) || c.vRest < MIN_REST_V) continue;
    const r = internalResistance(c);
    if (r == null || !(r > 0)) continue;
    soft.push({ r25: resistanceAt25C_Cdr(r, c.tempC), refusal });
  }
  if (!soft.length) return null;
  const sorted = soft.map((x) => x.r25).sort((a, b) => a - b);
  const r25 = sorted[Math.floor(sorted.length / 2)];
  const lowCharge = soft
    .map((x) => x.refusal)
    .filter((x): x is { reason: 'below-soc-gate'; socPct: number } => x.reason === 'below-soc-gate');
  let reason: string;
  if (lowCharge.length * 2 >= soft.length) {
    const pcts = lowCharge.map((x) => x.socPct).sort((a, b) => a - b);
    reason = `tested at ~${pcts[Math.floor(pcts.length / 2)]}% charge; reads low below 70%`;
  } else {
    reason = 'the battery had not rested before these starts';
  }
  return { soh: sohFromResistance(r25, reference), estimatedCca: ccaFromResistance(r25, 25, chemistry), reason };
}

/**
 * ARCHITECTURE D.6: a life projection is published only from at least ten
 * qualifying cranks spread over at least ninety days.
 *
 * ⚠️ THIS WAS 6 CRANKS OVER 14 DAYS, AND A FLAT SLOPE ON A BATTERY OLDER THAN
 * FOUR YEARS RETURNED AN INVENTED 12. A healthy lead-acid battery adds
 * single-digit percent of resistance in a YEAR against ~5 % scatter per crank
 * (CRANK_R_UNCERTAINTY), so two weeks of cranks cannot carry a slope that
 * means wear, and "About N months" from them was a number with nothing under
 * it. Narrowing publication never widens a qualifier.
 */
export const MONTHS_REMAINING_MIN_CRANKS = 10;
export const MONTHS_REMAINING_MIN_SPAN_DAYS = 90;

/**
 * Fit resistance growth over time and project when it crosses the condemn
 * threshold. Returns null when there is not enough spread to fit anything —
 * a made-up projection is worse than none.
 */
function projectMonthsRemaining(cranks: CrankEvent[], reference: number, _ageMonths: number | null): number | null {
  const pts = cranks
    .map((c) => {
      // Normalised, because the threshold this trend is fitted against is a
      // 25 °C quantity. Fitting raw readings makes a cold winter look like
      // rapid degradation and predicts a failure that is not coming.
      const r = internalResistance(c);
      return { t: c.epochS, r: r != null && r > 0 ? resistanceAt25C_Cdr(r, c.tempC ?? 25) : null };
    })
    .filter((p): p is { t: number; r: number } => p.t != null && p.r != null && p.r > 0)
    .sort((a, b) => a.t - b.t);
  if (pts.length < MONTHS_REMAINING_MIN_CRANKS) return null;

  const spanDays = (pts[pts.length - 1].t - pts[0].t) / 86400;
  if (spanDays < MONTHS_REMAINING_MIN_SPAN_DAYS) return null;

  // Least-squares slope of resistance against time (ohms per second).
  const n = pts.length;
  const mt = pts.reduce((s, p) => s + p.t, 0) / n;
  const mr = pts.reduce((s, p) => s + p.r, 0) / n;
  let num = 0, den = 0;
  for (const p of pts) { num += (p.t - mt) * (p.r - mr); den += (p.t - mt) ** 2; }
  if (den === 0) return null;
  const slope = num / den;
  // Not degrading measurably: no projection. (This returned 12 for a battery
  // older than four years - a constant with no measurement behind it.)
  if (slope <= 0) return null;

  // Condemn threshold in resistance terms: SoH = ref/R, so R_condemn = ref / SoH.
  const condemn = reference / SOH_REPLACE_BELOW;
  // ⚠️ THE MEDIAN OF THE RECENT READINGS, NOT THE LAST ONE. This took
  // `pts[pts.length - 1].r` - a single measurement - and returned 0 ("replace
  // now") whenever that one value crossed the threshold, while the headline SoH
  // beside it comes from a median of the last ten precisely so one outlier
  // cannot do that. A single cold start could print "At the replacement
  // threshold now" next to a green 100%, which reads as a broken app rather
  // than as a warning.
  const tail = pts.slice(-10).map((p) => p.r).sort((a, b) => a - b);
  const current = tail[Math.floor(tail.length / 2)];
  if (current >= condemn) return 0;
  const seconds = (condemn - current) / slope;
  const months = seconds / (30.44 * 86400);
  return months > 120 ? null : Math.max(0, Math.round(months));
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
