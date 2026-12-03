/**
 * Alert rules, and how a raised alert is cleared.
 *
 * What the code does, pass by pass (runAlertPass in state/store.ts, at the end
 * of each sync - on connect, after a crank, and on the 120 s timer):
 *
 *  1. SUSTAIN. Conditions in SUSTAINED_KINDS (the alternator ones) are only
 *     candidates once they have been observed continuously for
 *     SUSTAIN.alternator seconds - SUSTAIN_ALTERNATOR_FAULT_S (five minutes,
 *     E45) for alternator_fault, SUSTAIN_ALTERNATOR_LOW_S (ten minutes,
 *     R4) for alternator_low specifically, and ALSO a mean current over that
 *     same window (ctx.altLowMeanAmps, kept by the caller the same way as
 *     firstSeen) no higher than ALTERNATOR_LOW_NOT_CHARGING_A. The caller
 *     keeps a per-vehicle firstSeen map, advanced each pass by
 *     updateFirstSeen(prev, sustainObservations(ctx), now) and passed back in
 *     as ctx.firstSeen. A caller that passes no firstSeen gets no alternator
 *     alert at all - the direction that stays
 *     quiet. Other rules earn their confidence from their own gates: rest time
 *     for charge, the zeroed flag and MIN_QUIESCENT_S of THIS park's quiet
 *     (AlertContext.parkQuietS, E45) for parasitic draw, the
 *     health confidence for SOH, the waveform for a weak crank.
 *  2. RAISE. evaluateAlerts returns candidates; raiseAlert() refuses a second
 *     alert of a kind already open for the vehicle.
 *  3. CLEAR. An open alert whose kind is not a candidate this pass is resolved
 *     - UNLESS it is in HYSTERESIS_KINDS, in which case kindsToKeepOpen holds
 *     it open until shouldClear() sees its separate clear point or
 *     notApplicable() says the condition no longer applies (the engine
 *     stopped, for the alternator). A missing reading holds it open. The
 *     caller resolves everything not in [...candidate kinds,
 *     ...kindsToKeepOpen(open kinds, candidates, ctx)].
 *
 * ⚠️ BEFORE 2026-10-01 STEPS 1 AND 3 WERE DOCUMENTED HERE AND NOT DONE.
 * shouldClear() had no caller and SUSTAIN.alternator was never read, so an
 * alternator idling at 13.5 V raised and cleared alternator_low on every pass
 * that crossed 13.6 V - five rows for one car in one drive.
 */

import { ALTERNATOR_OK, OVERCHARGE_VOLTAGE, CRANK_FLOOR_V } from './chemistry';
import {
  PARASITIC_NORMAL_A, parasiticAlertSeverity, fmtMilliamps, type ParkedDraw,
} from './parasitic';
import { expectedNewResistance, notAStart, partlyRecorded, SOH_CLEAR_ABOVE, SOH_REPLACE_BELOW, SOH_WATCH_BELOW, type SocState, type SohResult } from './estimation';
import { bandVerdict, currentOffsetBandA, type OffsetCal } from './bands';
import { CAP_CEILING, LINEAR_FALLBACK, TIER_CONFIDENCE, combine, displayRange, displayText, type Qualified } from './qualifier';
import { CHARGING_VOLTS, Chemistry, TFlag, CFlag, type WaveformPoint, type CrankEvent, type Telemetry } from '../device/contract';
import { crankQuality } from './crankQuality';
import { isAdmissibleCrankRecord } from './crankAdmission';
import { firmwareAtLeast, resetReasonFromWire, resetReasonName } from './resetReason';

export type AlertKind =
  | 'soh_replace' | 'soh_watch' | 'soc_low' | 'soc_critical'
  | 'crank_weak' | 'no_start' | 'parasitic_drain' | 'alternator_low'
  | 'alternator_high' | 'device_silent' | 'battery_age' | 'temperature_extreme'
  | 'sensor_fault' | 'alternator_fault' | 'device_unstable' | 'rin_jump' | 'temp_sensor_fault'
  | 'agm_undercharge';

export type Severity = 'info' | 'warn' | 'critical';

export interface Candidate {
  kind: AlertKind;
  severity: Severity;
  title: string;
  body: string;
}

export interface AlertContext {
  vehicleName: string;
  telemetry: Telemetry | null;
  socState: SocState | null;
  soh: SohResult | null;
  recentCranks: CrankEvent[];
  /**
   * The newest crank's waveform, when the phone holds one.
   *
   * ⚠️ WITHOUT IT THE WEAK-CRANK ALERT IS SUPPRESSED, DELIBERATELY. See
   * isWeakCrank: judging on vMin was wrong 10 times out of 10 in production,
   * and a crank whose trace has rotated out of the ring is one we have no
   * verdict on. Silence is the honest output.
   */
  lastCrankWave?: WaveformPoint[] | null;
  installedAt: number | null;
  lastSeenAt: number | null;
  now?: number;
  /**
   * Config.zeroed: has this board's current channel ever been zeroed? null
   * when it has never been read.
   *
   * ⚠️ ONLY `true` LETS parasitic_drain FIRE. The unzeroed channel's
   * worst-case offset is ±200 mA - more than every parasitic threshold - so
   * on an unzeroed board a healthy car and a faulty one read the same, and
   * the alert would be blaming the owner's car for our own calibration.
   * Absent (a caller that has not been wired) and null are treated as
   * unzeroed, which is the direction that refuses to accuse.
   */
  zeroed?: boolean | null;
  /**
   * When each SUSTAINED_KINDS condition was first observed in the current
   * unbroken run, epoch seconds - see updateFirstSeen. Absent: nothing has been
   * sustained, so no sustained alert is raised.
   */
  firstSeen?: Partial<Record<AlertKind, number>>;
  /**
   * R4: the mean amps over the SAME window alternator_low has been sustained
   * (AmpsTracker, kept by the caller in step with firstSeen). null when
   * nothing has been observed long enough to say, which must NOT raise the
   * alert - an unknown current is not evidence the battery is failing to
   * charge.
   */
  altLowMeanAmps?: number | null;
  /**
   * The board's firmware version string, when known. Only used to word
   * sensor_fault: before 0.28 the telemetry flags cannot distinguish a parked
   * car from a running engine on a failed alternator. Unknown is treated as
   * old, so the caveat is shown rather than dropped.
   */
  firmware?: string | null;
  /**
   * Boots of this vehicle's monitor in the last UNSTABLE_WINDOW_S: link 'up'
   * rows whose board uptime was under two minutes (DB.countRecentBoots), and
   * the reset_reason of the newest of them (null when not reported - firmware
   * before 0.26 sends 0). null/absent: not counted, so no device_unstable.
   */
  recentBoots?: { n6h: number; lastResetReason: number | null } | null;
  /**
   * RawState byte 2 bit 3 (RawFlag.RIN_JUMP, firmware 0.31.0+) from the
   * newest stored estimator state: the board's last gated crank read R25 more
   * than 20 % above its own persisted baseline. ONLY `true` raises rin_jump -
   * false and null (older firmware, no row, a row from before this battery)
   * are not evidence either way, and say nothing.
   */
  rinJump?: boolean | null;
  /**
   * B4.4 (plan PRE-3/PRE-4, C1): the qualifier of the Charge figure the home
   * card shows (chargeFigure(...).q, built from the same summary fields).
   * Feeds the band rule (the whole band under the line, any tier that is not
   * withheld) and the point rule (Estimated or better). Absent or null: only
   * today's rule on `socState` can raise (D51).
   *
   * ⚠️ SCORED FROM THE QUALIFIER, NEVER FROM THE FIGURE'S KIND (B1.6 hand-off):
   * a "not computed" card is not a missing count, so the legacy rule on
   * `socState` still runs whatever the card says.
   */
  charge?: Qualified | null;
  /**
   * B4.4 (the B1.6 hand-off, C1's protective direction): the TOP of the
   * phone count's band when that count is withheld only because its band is
   * wider than the Rough bar (alertInputs.countCeiling). Percent. A raise
   * needs only the upper edge under the line; the width that withholds the
   * figure is on its LOW side (the one-sided relaxation terms) or symmetric,
   * so the upper edge is still a bound. No figure is published from it: the
   * body says only that the whole range is under the line.
   */
  chargeCeiling?: { hiPct: number } | null;
  /**
   * D51 (B4.4, the B3.2 hand-off "only 4-12 h phone rests"): what batch-1's
   * connect fallback seeded the legacy integrator from - seedSocFromOcv over
   * the newest reading taken after SETTLED_REST_S (4 h) or more of rest, no
   * older than MAX_OCV_SEED_AGE_S (alertInputs.legacySeedState over
   * fleetCharge's rests). B3.2 moved the phone's own OCV row from 4 h of quiet
   * to 12 h, so a car whose rests are all 4-12 h leaves a fresh phone with no
   * stored row to seed from, and the unanchored live state could not raise
   * where batch-1 did. Read ONLY while `socState` holds no anchor (exactly
   * when batch-1 would have been running on that seed); it is today's rule on
   * today's seed, never displayed, and the body publishes no figure from it.
   */
  legacySeed?: SocState | null;
  /**
   * TEM-5 (B4.4): the board's park accumulator over the current park, judged
   * against the offset band (parasitic.ts parkedDraw on the latest RawState
   * read, refreshed at connect and on the 120 s autosync). Absent or null:
   * only today's point rule on the live frame can raise.
   */
  parked?: ParkedDraw | null;
  /**
   * TEM-2 (B4.4): an OPEN temperature-sensor annotation on this board
   * (TEMP_FROZEN, TEMP_STUCK_REPORTED or TEMP_ABSENT), earliest first. Raises
   * temp_sensor_fault; clears when the annotation closes.
   */
  tempSensorFault?: { kind: 'TEMP_FROZEN' | 'TEMP_STUCK_REPORTED' | 'TEMP_ABSENT'; fromS: number } | null;
  /** devices.hardware ('V1', ...); null when unknown. Only words temp_sensor_fault. */
  hardware?: string | null;
  /**
   * D19 (B4.4): logged rows from the newest crank to NO_START_ENGINE_LOOK_S
   * after it, for no_start's evidence sentence. Never changes its severity.
   */
  postCrankRows?: readonly { epoch_s: number; volts: number | null }[] | null;
  /**
   * The board's calibration, for the current-offset band U that the
   * alternator_low current verdict is judged against (bands.currentOffsetBandA).
   * Absent: the widest band (unzeroed, 100 µΩ assumed), which suppresses least.
   */
  offsetCal?: OffsetCal | null;
  /**
   * Is telemetry.tempC a measurement (the B1.6 gate: summary.tempValid)? Only
   * `true` lets the offset band use it; anything else takes the
   * invalid-temperature band, which is wider and so suppresses less.
   */
  tempValid?: boolean | null;
  /**
   * E45: seconds THIS PARK has been quiet, for the parasitic POINT rule's
   * MIN_QUIESCENT_S (30 min) gate, from evidence of this connection only
   * (alertInputs.pointRuleQuietS): none for a frame of 0.5 A or more; the
   * board's own park clock (RawState park_rest_seconds of an OPEN park, read in
   * THIS connection) only while this phone has seen every frame of the link
   * quiet - that clock is cumulative and a module wake does not reset it
   * (review R-A4 B1) - else this phone's own continuous quiet
   * (PhoneCount.quietS). Absent or null: no evidence the car
   * has settled, so the point rule raises nothing (the parked band, `parked`,
   * has its own settling gate and is unaffected).
   *
   * ⚠️ NEVER socState.restedSeconds (E44/E45). That legacy clock is loaded
   * with the persisted state and never aged (freshenLoadedSocState), is
   * zeroed only by a non-quiet frame THIS phone receives, and is seeded from
   * an old rest (a connect seed from lastOcvRestedS, 43,200 s). The firmware
   * sets AT_REST the moment the engine stops, so this clock was the only
   * 30-minute gate - and on 2026-11-17 00:25:26Z it raised a critical
   * parasitic_drain on the Corolla (1c8f5733ce4a) five minutes after key-off
   * (board park_rest_seconds 235), from a drive the phone never saw, open
   * ~45 h for a park whose 3 h mean was -21 mA.
   */
  parkQuietS?: number | null;
  /**
   * E45: is this board KNOWN to be on a car - an engine start recorded on the
   * current battery, and no open BENCH annotation? Only `true` lets
   * temperature_extreme speak of an engine bay; anything else (a bench or
   * chamber board, 1c8f5733ce6a on 2026-11-17) gets the board-only wording.
   */
  onCar?: boolean | null;
  /** E45: the current battery's chemistry byte, for the AGM charging advisory (and the new-battery wording's R_ref). Absent: no advisory. */
  chemistry?: number | null;
  /** E45: the current battery's rated CCA, only to word newBatteryWording's reference (expectedNewResistance). */
  ratedCca?: number | null;
  /**
   * E45 (review S1): is the current battery a REPLACEMENT - a predecessor on this vehicle removed within
   * NEW_BATTERY_REPLACED_WITHIN_S of this battery's install (alertInputs.isReplacementInstall)? Only `true` lets a
   * rated-basis health alert take the new-battery wording: the commissioning screen defaults the install date to
   * today, so a first setup on an old battery also has a recent installed_at.
   */
  replacedRecently?: boolean | null;
  /**
   * E45 (review S3): did this phone record the car MOVING while alternator_fault's condition held - fixes at
   * driving speed (routeSession DRIVING_MPS) under this board inside the sustained window
   * (alertInputs.movingDuring)? Only `true` keeps alternator_fault CRITICAL; otherwise it is raised as a WARN that
   * says the engine may be off with the key on.
   */
  movingDuringFault?: boolean | null;
  /** E45: the AGM charging advisory's evidence (alertInputs.agmChargingEvidence). Absent or null: no advisory. */
  agmCharging?: AgmChargingEvidence | null;
}

/**
 * E45: what the AGM charging advisory (agm_undercharge, INFO) is judged on, over the last
 * AGM_ADVISORY.windowDays days of the CURRENT battery.
 */
export interface AgmChargingEvidence {
  /** Every stored reading taken after 12 h or more parked: when, and its state of charge (percent, on the AGM table). */
  rests: { atS: number; pct: number }[];
  /**
   * The highest voltage of each logged hour in which the alternator was regulating (hourly v_max >= 13.6 V) AND the
   * board read AGM_ADVISORY.coolMaxC or cooler (review S2b: a correct AGM regulator temperature-compensates down,
   * about -20 mV/C, so a hot engine-bay hour at 14.0 V is not evidence of a low regulator).
   */
  coolChargingMaxV: number[];
}

/**
 * E45 / E44 (the Corolla's AGM): an AGM that rests under `fullPct` on every 12 h reading while the highest
 * charging voltage of every COOL charging hour stays under `chargeV` is probably undercharged by a flooded-style
 * regulator. The Corolla rested at 64-77 % over 8 rests of 12 h or more and never charged above 14.094 V in 26
 * drives (13.99 V cool, 13.86-13.90 V hot). AGM makers charge at 14.4-14.8 V at 25 C (about -20 mV/C); 14.2 V is the
 * line under which an AGM is not reliably brought to full at `coolMaxC` or cooler, so only hours whose board
 * temperature is at or under it count (review S2b). Evidence (review S2a): at least `minRests` rests that either
 * span `minRestSpanDays` or number `manyRests`, and at least `minChargingHours` cool charging hours - the Corolla met
 * three of each in about three days, too thin to speak on.
 * INFO only: it never raises or lowers any other alert.
 */
export const AGM_ADVISORY = {
  fullPct: 80, chargeV: 14.2, coolMaxC: 30, minRests: 3, minRestSpanDays: 7, manyRests: 5, minChargingHours: 3, windowDays: 30,
} as const;

/**
 * Sustained-condition thresholds, in seconds.
 *
 * The parasitic rest gate is not here: it is parasitic.ts MIN_QUIESCENT_S
 * (30 min), the same window the parked-draw card uses. It was 15 minutes,
 * so the alert would accuse a car the card was still calling "settling".
 */
export const SUSTAIN = { alternator: 60, socLow: 30 * 60 } as const;

/**
 * R4 (field data 2026-10-06): alternator_low specifically waits ten minutes,
 * not the shared 60 s SUSTAIN.alternator. Raised five times on hot afternoon
 * drives (09-28/09-29, 10-04, 10-05, 10-06) where charging sat at 13.3-13.5 V
 * while the battery still took +1.2 to +2.0 A on average and finished full -
 * a temperature-compensated or smart charging system behaving normally, not
 * a weak alternator. A load step clears in well under ten minutes; a
 * genuinely undercharging system does not.
 */
export const SUSTAIN_ALTERNATOR_LOW_S = 10 * 60;

/**
 * E45: alternator_fault waits five minutes (it used the shared 60 s SUSTAIN.alternator before E45).
 *
 * ⚠️ AN ENGINE STOPPED WITH THE KEY ON READS EXACTLY LIKE A DEAD ALTERNATOR. The
 * board's classifier (firmware CarState.h) keeps engine_on_ once the engine has
 * run and only clears it after 120 s of quiet (|I| under 2 A), so with the key on
 * after a stop (|I| over 2 A, under 13.0 V) it reads RunningNotCharging - the
 * ENGINE_RUNNING bit without CHARGING - for as long as the key stays on. On
 * 2026-11-09 ~00:55Z the Camry (1c8f5733cfae) stopped its engine and sat key-on
 * for ~65 s at 12.33-12.42 V and -8.5..-17.4 A; the 60 s sustain raised a CRITICAL
 * "the alternator is not charging", the only alternator_fault this app has ever
 * raised. Five minutes is past both that stop and the board's 120 s hold, and a
 * car really running on its battery still has tens of minutes before it stalls.
 * A key left on for more than five minutes after a stop can still raise it: the
 * board has no signal that tells the two apart (no ripple, no rpm). So (review
 * S3) the alert is CRITICAL only when this phone recorded the car moving during
 * the sustained window (AlertContext.movingDuringFault); otherwise it is a WARN
 * that says the engine may be off with the key on.
 */
export const SUSTAIN_ALTERNATOR_FAULT_S = 5 * 60;

/** Kinds that must be observed for SUSTAIN.alternator seconds before they raise. */
export const SUSTAINED_KINDS: readonly AlertKind[] = ['alternator_low', 'alternator_high', 'alternator_fault'];

/**
 * Running on the battery below this, with the alternator not charging, is a
 * charging-system failure rather than a weak regulator. Firmware
 * Thresholds::runningVolts - the same 13.0 V the crank gate uses.
 */
const ALTERNATOR_FAULT_BELOW_V = 13.0;

/**
 * R4: the 13.6 V alternator_low floor, compensated for temperature above
 * 25 C, never below ALTERNATOR_FAULT_BELOW_V.
 *
 * ⚠️ WHY. Charging sat at 13.3-13.5 V only on hot afternoon drives (board
 * 41-54 C), while cool morning drives (27 C) charged at 14.0-14.1 V on the
 * same car - a temperature-compensated or smart charging system does exactly
 * this; a weak alternator does not recover to 14.0 V the next morning. About
 * -18 mV/C above 25 C is a standard lead-acid charger compensation slope.
 * Below 25 C the floor is NOT raised - there is no field evidence a cold
 * alternator needs a higher bar, and raising it would make the gate more
 * sensitive on a vehicle's coldest, hardest-to-start mornings, exactly
 * backwards from what this alert is for.
 */
export function alternatorLowFloorV(tempC: number | null | undefined): number {
  return Math.max(ALTERNATOR_FAULT_BELOW_V, ALTERNATOR_OK.min - alternatorTempAllowanceV(tempC));
}

/** How far a charging floor drops for temperature: 18 mV/C above 25 C, nothing below (see alternatorLowFloorV). */
export function alternatorTempAllowanceV(tempC: number | null | undefined): number {
  if (tempC == null || !Number.isFinite(tempC) || tempC <= 25) return 0;
  return 0.018 * (tempC - 25);
}

/**
 * The drive screen's floor for the alternator's MEAN while charging: 0.3 V
 * above CHARGING_VOLTS (13.5 V), with the same temperature allowance and the
 * same lower bound as alternator_low.
 *
 * ⚠️ NOT alternatorLowFloorV ITSELF. That is the alert's 13.6 V floor for a
 * reading sustained with the engine running; this is a mean over a drive that
 * includes idle, which sits lower on a healthy car (W2-098). What the two
 * must share is the reasoning, so they cannot disagree about a hot drive
 * (Luke-feedback audit #19): the flat 13.5 V here flagged exactly the 41-54 C
 * afternoon drives R4 cleared in the alert.
 */
export function tripAlternatorWatchV(tempC: number | null | undefined): number {
  return Math.max(ALTERNATOR_FAULT_BELOW_V, CHARGING_VOLTS + 0.3 - alternatorTempAllowanceV(tempC));
}

/**
 * Whether a drive's charging looked low: its mean below tripAlternatorWatchV
 * AND the battery not gaining charge on average while it was (the alert's
 * ALTERNATOR_LOW_NOT_CHARGING_A). A mean current that cannot be computed does
 * not raise it, as in the alert.
 *
 * B4.4: with `meanChargingOffsetA` (the current-offset band U at the drive's
 * temperature, bands.currentOffsetBandA) the current is judged as the alert
 * judges it: only a WHOLE band above the 0.2 A line shows charging
 * (bandVerdict 'above'); an inconclusive one no longer clears the drive.
 * Without it (a caller not yet given the calibration) today's point rule.
 */
export function tripAlternatorLow(t: {
  meanChargingVolts: number | null; meanChargingTempC: number | null; meanChargingAmps: number | null;
  meanChargingOffsetA?: number | null;
}): boolean {
  if (t.meanChargingVolts == null || !(t.meanChargingVolts < tripAlternatorWatchV(t.meanChargingTempC))) return false;
  if (t.meanChargingAmps == null || !Number.isFinite(t.meanChargingAmps)) return false;
  const U = t.meanChargingOffsetA;
  // Today's point rule OR the band verdict: never clears a drive the point rule flags.
  if (t.meanChargingAmps <= ALTERNATOR_LOW_NOT_CHARGING_A) return true;
  return U != null && Number.isFinite(U) && U >= 0 && bandVerdict(t.meanChargingAmps, U, ALTERNATOR_LOW_NOT_CHARGING_A) !== 'above';
}

/** Above this mean current the battery IS gaining charge, whatever the voltage says. */
export const ALTERNATOR_LOW_NOT_CHARGING_A = 0.2;

/**
 * A running mean of amps, kept only while the caller says the condition is
 * being observed - mirrors updateFirstSeen's "advance while observed, reset
 * otherwise" shape, so the sustain clock and the mean cover the same window
 * by construction. Exported so the caller (runAlertPass) can hold one per
 * vehicle across passes without reaching into this module's internals.
 */
export interface AmpsTracker { sumA: number; n: number }
export const EMPTY_AMPS_TRACKER: AmpsTracker = { sumA: 0, n: 0 };

export function updateAmpsTracker(
  prev: AmpsTracker | undefined, observed: boolean, amps: number | null | undefined,
): AmpsTracker {
  if (!observed || amps == null || !Number.isFinite(amps)) return EMPTY_AMPS_TRACKER;
  const p = prev ?? EMPTY_AMPS_TRACKER;
  return { sumA: p.sumA + amps, n: p.n + 1 };
}

export function trackerMeanA(t: AmpsTracker | undefined): number | null {
  return t && t.n > 0 ? t.sumA / t.n : null;
}

/**
 * Kinds with a clear point separate from their raise point (see shouldClear).
 * An open alert of one of these kinds is NOT resolved merely because it is not
 * a candidate this pass.
 */
export const HYSTERESIS_KINDS: ReadonlySet<AlertKind> = new Set<AlertKind>([
  'alternator_low', 'alternator_high', 'alternator_fault', 'temperature_extreme', 'soc_low',
  'soc_critical', 'parasitic_drain', 'soh_watch', 'soh_replace',
]);

/**
 * The raw alternator condition in this frame, before any sustain gate - or
 * null when there is none, or no reading to judge.
 */
function alternatorCondition(t: Telemetry | null): AlertKind | null {
  if (!t || t.volts == null || t.amps == null) return null;
  if ((t.flags & TFlag.ENGINE_RUNNING) === 0) return null;
  if (t.volts > OVERCHARGE_VOLTAGE) return 'alternator_high';
  if (t.volts < alternatorLowFloorV(t.tempC)) return 'alternator_low';
  return null;
}

/**
 * The SUSTAINED_KINDS conditions present in this context right now, ignoring
 * how long they have held. Feed to updateFirstSeen.
 */
export function sustainObservations(ctx: AlertContext): AlertKind[] {
  const out: AlertKind[] = [];
  const k = alternatorCondition(ctx.telemetry);
  if (k) out.push(k);
  if (alternatorFaultCondition(ctx.telemetry)) out.push('alternator_fault');
  return out;
}

/**
 * ENGINE_RUNNING with CHARGING clear and the terminal below 13.0 V: the engine
 * is running on the battery.
 *
 * ⚠️ UNREACHABLE BEFORE FIRMWARE 0.28, DELIBERATELY. 0.22-0.27 derive both bits
 * from voltage and always set them together, so this cannot raise a false
 * alert on an older board. From 0.28 they come from the car-state classifier,
 * and RunningNotCharging sets ENGINE_RUNNING alone.
 */
function alternatorFaultCondition(t: Telemetry | null): boolean {
  if (!t || t.volts == null || t.amps == null) return false;
  return (t.flags & TFlag.ENGINE_RUNNING) !== 0 &&
    (t.flags & TFlag.CHARGING) === 0 &&
    t.volts < ALTERNATOR_FAULT_BELOW_V;
}

/**
 * Advance the per-vehicle firstSeen map by one pass. Pure: keeps the original
 * time for a kind still observed, stamps `now` on one newly observed, and DROPS
 * one not observed - a single in-band reading restarts the clock, which is what
 * "sustained" means.
 */
export function updateFirstSeen(
  prev: Partial<Record<AlertKind, number>>,
  observedKinds: readonly AlertKind[],
  now: number,
): Partial<Record<AlertKind, number>> {
  const next: Partial<Record<AlertKind, number>> = {};
  for (const k of observedKinds) next[k] = prev[k] ?? now;
  return next;
}

function sustained(ctx: AlertContext, kind: AlertKind, now: number, forS: number = SUSTAIN.alternator): boolean {
  const first = ctx.firstSeen?.[kind];
  return first != null && now - first >= forS;
}

/**
 * device_unstable: this many boots inside one UNSTABLE_WINDOW_S window.
 *
 * ⚠️ ONE WINDOW IS THE HYSTERESIS. The alert clears only once fewer than three
 * boots remain inside the trailing six hours, so a board that stops resetting
 * stays flagged for up to six hours and one that keeps resetting never flaps.
 * Three, not one: a battery swap or an OTA is a single legitimate boot.
 */
export const UNSTABLE_BOOTS = 3;
export const UNSTABLE_WINDOW_S = 6 * 3600;

/**
 * Currents that cannot physically occur in a PARKED car, in amps.
 *
 * A shunt amplifier that loses its zero reference reads a constant offset
 * forever, and the coulomb integrator faithfully accumulates it: a stuck +50 A
 * drives the charge estimate to 100 % and pins it there, so the app reports a
 * full battery while measuring nothing at all. HARDWARE_FINDINGS.md predicts
 * exactly this failure on the MAX40056 REF pin, so it is a fault to report,
 * not an edge case to tolerate.
 *
 * Both bounds are set where no healthy vehicle can reach them rather than to be
 * sensitive: with the engine off nothing charges the battery, and nothing
 * legitimately draws a starter's worth of current either.
 */
const IMPLAUSIBLE_AT_REST = { charging: 2, draw: 30 } as const;

/** The at-rest plausibility check behind sensor_fault (and the parasitic rule's `!sensorFault`). */
function isSensorFault(t: Telemetry): boolean {
  if (t.amps == null || (t.flags & TFlag.AT_REST) === 0) return false;
  return t.amps > IMPLAUSIBLE_AT_REST.charging || Math.abs(t.amps) > IMPLAUSIBLE_AT_REST.draw;
}

/* ------------------------------------------------------------------ *
 * Health bodies (B4.4, SOH-10 / SOH-13)
 * ------------------------------------------------------------------ */

/**
 * The value an unrated battery's legacy figure is graded against (D16 against
 * D51, PROVISIONAL until Chris rules; OPEN_WORK.md E4): today's code grades an
 * unrated battery at 600 CCA, and D51 keeps that ALERT, saying the rating is
 * assumed. No displayed figure uses it (D16 governs every screen).
 */
export const LEGACY_ASSUMED_RATING_TEXT =
  'No CCA rating is set for this battery, so this is graded against an assumed 600 CCA, as the app always has. Set the battery\'s rating to grade it properly.';

/** Today's rule (`SohResult.legacy`) when it carries a figure that may raise: band known, confidence >= 0.4. */
function legacyFigure(s: SohResult | null): { soh: number; ratingAssumed: boolean } | null {
  const lg = s?.legacy;
  if (!lg || lg.band === 'unknown' || !(lg.confidence >= 0.4) || lg.soh == null || !Number.isFinite(lg.soh)) return null;
  return { soh: lg.soh, ratingAssumed: (lg as { ratingAssumed?: boolean }).ratingAssumed === true };
}

const pct0 = (x: number) => Math.round(x * 100);
/**
 * A range edge in whole percent, rounded OUTWARD (lo down, hi up) as qualifier.ts displayRange rounds every
 * shown range: the printed range must never be narrower than the interval computed. The 1e-9 tolerance
 * only absorbs floating-point noise (0.64 * 100 = 64.00000000000001).
 */
const edgePct = (x: number, dir: 'down' | 'up') => {
  const n = x * 100;
  return Math.abs(n - Math.round(n)) < 1e-9 ? Math.round(n) : dir === 'down' ? Math.floor(n) : Math.ceil(n);
};

/** A printed range edge moved out to the shown point (never in); a non-finite point leaves the edge as it is. */
const widen = (edge: number, point: number, f: (a: number, b: number) => number) => (Number.isFinite(point) ? f(edge, point) : edge);

/** "Health N % (range lo-hi %)" on the precision interval the band is judged on (SOH-8), when it exists; edges outward. */
function healthWithRange(s: SohResult): string {
  const lo = s.precisionLo;
  const hi = s.precisionHi;
  // B5.3 (B4.8 review round 4): the figure exactly as the screen shows it when it has a published qualifier -
  // displayText, so a Rough health reads '≈65%' on the 5 % grid, never a 1 % figure the screen does not print.
  // The precision range keeps its outward-rounded edges. A hand-built result with no qualifier keeps pct0.
  const tiered = !!(s.q && s.q.tier !== 'withheld' && s.q.value != null && Number.isFinite(s.soh));
  const shown = tiered ? displayText({ ...s.q!, value: s.soh * 100 }) : `${pct0(s.soh)} %`;
  // ⚠️ THE POINT NEVER SITS OUTSIDE ITS OWN PRINTED RANGE (B5.3 review round 2). A Rough point is on the 5-point
  // grid while the range edges are on 1 point, so a precision interval under ~2.5 points wide on one side printed
  // 'Health ≈65% (range 66-69 %)' (soh 0.674, [0.662, 0.688]). The printed range is WIDENED to the shown point -
  // never narrowed, so it still contains the computed interval. shownPct is displayText's own rounding
  // (qualifier.fmtNumber: Rough to the nearest 5, else whole percent). No 733a replay body moves (59 of 59 already
  // had the point inside).
  const shownPct = tiered && s.q!.tier === 'rough' ? Math.round((s.soh * 100) / 5) * 5 : pct0(s.soh);
  const range = lo != null && hi != null && Number.isFinite(lo) && Number.isFinite(hi)
    ? ` (range ${widen(edgePct(lo, 'down'), shownPct, Math.min)}-${widen(edgePct(hi, 'up'), shownPct, Math.max)} %)` : '';
  return `Health ${shown}${range}`;
}

/** The headline's caption, when it is not over rested starts alone (sohEstimation ALL_GRADE_CAPTION). */
function captionSuffix(s: SohResult): string {
  return s.caption ? `, ${s.caption}` : '';
}

function sohReplaceQualified(v: string, s: SohResult): Candidate {
  if (s.band === 'threshold') {
    return {
      kind: 'soh_replace', severity: 'critical',
      title: `${v}: battery is at the replace threshold`,
      body: `${healthWithRange(s)}${captionSuffix(s)}: on the replacement line within measurement uncertainty.`,
    };
  }
  return {
    kind: 'soh_replace', severity: 'critical',
    title: `${v}: replace the battery`,
    body: `${healthWithRange(s)}${captionSuffix(s)}${s.estimatedCca ? `, cranking like a ${Math.round(s.estimatedCca)} CCA battery` : ''}.`,
  };
}

/**
 * ⚠️ NO BARE NUMBER FROM TODAY'S RULE (round-2 review, D16). `SohResult.legacy` is read only here: no
 * screen shows it, it carries no tier, and for an unrated battery it is a grade against an assumed
 * 600 CCA. It still RAISES (D51), but the body says which side of the line it puts the health, never the
 * number, as socLead does for the legacy running count and today's seed.
 */
function legacyLead(line: number): string {
  return `The newest measurement-grade starts, rested or not, put the battery's health below the ${line === SOH_REPLACE_BELOW ? 'replace' : 'watch'} line (${pct0(line)} %); no measured figure with a range is published for them.`;
}

function sohReplaceLegacy(v: string, ratingAssumed: boolean): Candidate {
  return {
    kind: 'soh_replace', severity: 'critical',
    title: `${v}: replace the battery`,
    body: `${legacyLead(SOH_REPLACE_BELOW)} `
      + 'Below the point where a cold morning is likely to leave you stranded.'
      + (ratingAssumed ? ` ${LEGACY_ASSUMED_RATING_TEXT}` : ''),
  };
}

function sohWatchQualified(v: string, s: SohResult): Candidate {
  // SOH-11 / C4: no single months figure; monthsRemaining is always null now and
  // the wear trend's range is not part of SohResult, so the months are omitted.
  return {
    kind: 'soh_watch', severity: 'warn',
    title: `${v}: battery is weakening`,
    body: `${healthWithRange(s)}${captionSuffix(s)}. Still starting reliably, but plan a replacement.`,
  };
}

function sohWatchLegacy(v: string, ratingAssumed: boolean, s: SohResult | null): Candidate {
  // E4 reconcile (1): a 'good' rested headline can sit beside a watch raised
  // from restarts. Say which starts each figure is over, so the two do not
  // read as a contradiction. The overnight figure is quoted only when its own
  // qualifier publishes it (never a withheld figure).
  const good = s && s.band === 'good' && Number.isFinite(s.soh) && healthShown(s)
    ? ` The overnight-start figure reads ${healthWithRange(s).replace(/^Health /, '')}, good; this warning is from the newest starts of any kind, including starts not known to follow 8 h of rest, which can read lower.`
    : '';
  return {
    kind: 'soh_watch', severity: 'warn',
    title: `${v}: battery is weakening`,
    body: `${legacyLead(SOH_WATCH_BELOW)}${good} Still starting reliably, but plan a replacement.`
      + (ratingAssumed ? ` ${LEGACY_ASSUMED_RATING_TEXT}` : ''),
  };
}

/**
 * E8 / L-0119, C1's precedent for a width-withheld figure (alerts.ts
 * chargeCeiling, countCeilingPct): `band` (bandFromInterval) is judged on the
 * SOH-8 precision interval ALONE, never on the wider combined interval that
 * decides `q`'s tier (precision + derate + temperature curve + catalogue
 * rating, health_pct's LINEAR_FALLBACK sum). So a figure can be too wide for
 * the Rough bar (q withheld, no number may print - D16) while its OWN
 * precision band still reads 'replace' (the healthiest edge of THAT interval
 * is still under the line) or 'threshold' (it straddles the line) - exactly
 * the case the Rin/SOH linear-formula port widened (OPEN_WORK.md E8): the
 * SAME real resistance now produces a wider health-point interval than the
 * old ratio formula did, pushing many figures from shown-and-'replace' to
 * withheld-but-still-'replace'-banded. Letting `band` alone raise here (never
 * printing the number `q` refuses to show) keeps those alerts exactly as
 * severe as before the port, instead of silently falling through to the
 * legacy rule's different ten-start window (which may not agree) or to no
 * alert at all (D51; the four #73-76 updates that failed it outright).
 * `cReplace`/`cWatch` in evaluateAlerts gate this on q.reason === WIDTH_REASON
 * specifically: a figure withheld for 'no battery rating' or another cap
 * carries no precision band worth trusting this way (band is already
 * 'unknown' in that case, so the caller's own gate excludes it in practice -
 * this is the same belt-and-braces check countCeilingPct makes for charge).
 */
function widthWithheld(s: SohResult): boolean {
  return s.q != null && s.q.tier === 'withheld' && s.q.reason === WIDTH_REASON;
}

function sohReplaceCeiling(v: string, s: SohResult): Candidate {
  const line = s.band === 'threshold'
    ? ': the range this figure would have been judged on straddles the replacement line.'
    : ': even the healthiest edge of the range this figure would have been judged on is at or under the replacement line.';
  return {
    kind: 'soh_replace', severity: 'critical',
    title: `${v}: replace the battery`,
    body: `The health figure is too uncertain to show a number${line} No measured figure with a range is published for it.`,
  };
}

function sohWatchCeiling(v: string): Candidate {
  return {
    kind: 'soh_watch', severity: 'warn',
    title: `${v}: battery is weakening`,
    body: 'The health figure is too uncertain to show a number, but the range it would have been judged on sits below the watch line. '
      + 'No measured figure with a range is published for it. Still starting reliably, but plan a replacement.',
  };
}

/**
 * The health figure's own qualifier publishes it: q not withheld. `q === undefined` is only the
 * pre-B3.3 hand-built shape (computeSoh always sets q, null when it has no figure).
 */
function healthShown(s: SohResult): boolean {
  return s.q === undefined || (s.q != null && s.q.tier !== 'withheld');
}

/**
 * E45: a battery fitted within this many days whose health figure is graded on the RATED reference gets
 * newBatteryWording. 60 days: the commissioning window a learned baseline is formed in (commissioningBaseline.ts).
 */
export const NEW_BATTERY_DAYS = 60;
/**
 * E45 (review S1): a battery counts as a REPLACEMENT when a predecessor on the vehicle was removed within this of its
 * install (either side) - the same 7-day test the learned reference uses (A2). A first setup has no predecessor.
 */
export const NEW_BATTERY_REPLACED_WITHIN_S = 7 * 86400;

/**
 * Whole days since the battery was fitted, when the health figure that raised reports the RATED basis and the
 * battery was fitted within NEW_BATTERY_DAYS; else null. Keyed off that figure's basis alone (the reference it was
 * actually graded on): a baseline (measured new, or the learned baseline OPEN_WORK E45 A2 adds) is never 'rated', so
 * it keeps the normal wording; an assumed rating (no rating set) has its own sentence. An unknown install date is
 * not "new".
 */
function newBatteryRatedDays(basis: string | null | undefined, at: number | null, now: number): number | null {
  if (basis !== 'rated') return null;
  if (at == null || !Number.isFinite(at) || at > now) return null;
  const days = (now - at) / 86400;
  return days <= NEW_BATTERY_DAYS ? Math.floor(days) : null;
}

/**
 * Is the health figure graded on `basis` about a NEW battery judged against its rating (a recent REPLACEMENT, never a
 * first setup)? Whole days since it was fitted, or null. ⚠️ THE ONE TEST: evaluateAlerts words its alert by it and the
 * status line, pill and dial word the same figure by it (ui/statusWords newBatteryOnRating), so a dismissed alert
 * leaves no "Battery is wearing" behind.
 */
export function newBatteryGradedOnRating(o: {
  basis: string | null | undefined; installedAt: number | null | undefined; replacedRecently: boolean | null | undefined; nowS: number;
}): number | null {
  return o.replacedRecently === true ? newBatteryRatedDays(o.basis, o.installedAt ?? null, o.nowS) : null;
}

/**
 * The new-battery alert's own title, after "{vehicle}: ". ⚠️ THE TITLE IS THE MARKER, AND IT IS WRITTEN AND READ FROM
 * HERE ALONE. An alert row keeps its kind, severity, title and body (SQLite and the cloud mirror); a new column would
 * need a migration on both, and the rows older builds raised would not carry it. So newBatteryWording writes these, and
 * isNewBatteryRatedAlert reads them back, for the status line, the fleet card, the Alerts tab and a notification alike
 * (E46 P7: the status line said "Battery is wearing" about a battery fitted days before).
 */
const NEW_BATTERY_TITLE: Readonly<Record<'soh_watch' | 'soh_replace', (v: string) => string>> = {
  soh_watch: (v) => `${v}: new battery reads weaker than its rating`,
  soh_replace: (v) => `${v}: new battery reads far weaker than its rating`,
};

/** Was this health alert raised about a NEW battery graded on the rating entered for it (newBatteryWording)? */
export function isNewBatteryRatedAlert(a: { kind: string; title: string | null | undefined }): boolean {
  if (a.kind !== 'soh_watch' && a.kind !== 'soh_replace') return false;
  return (a.title ?? '').endsWith(NEW_BATTERY_TITLE[a.kind](''));
}

/**
 * E45 (E44: the Camry's new battery, fitted 2026-11-16 18:55Z, raised soh_watch 27 h later at 67.4 % on the rated
 * basis, R_ref = 2.268 / 640 CCA as entered; at derate 0.50 the same resistance reads 88.6 %). The SAME alert, same
 * kind and severity, raised by the same rules - never suppressed - but it no longer tells the owner to plan a
 * replacement on a battery a few weeks old: it says the rated reference disagrees with this battery's measurement
 * and to check the rating on the label (a wrong or copied rating is the likely cause; a battery weaker than its
 * label is the other, so a load test if the label matches).
 */
function newBatteryWording(v: string, c: Candidate, days: number, ratedCca: number | null, chem: number | null): Candidate {
  const fitted = days < 1 ? 'less than a day ago' : `${days} day${days === 1 ? '' : 's'} ago`;
  // The reference as the figure computed it (sohEstimation.expectedNewResistance), never a restated constant.
  const ref = ratedCca != null && Number.isFinite(ratedCca) && ratedCca > 0
    ? ` (${(expectedNewResistance(ratedCca, (isChem(chem) ? chem : Chemistry.Flooded) as Chemistry) * 1000).toFixed(2)} mΩ for the ${Math.round(ratedCca)} CCA entered)`
    : '';
  const body = c.body
    .replace(' Still starting reliably, but plan a replacement.', ' Still starting reliably.')
    .replace(' Below the point where a cold morning is likely to leave you stranded.', '');
  return {
    ...c,
    title: NEW_BATTERY_TITLE[c.kind === 'soh_replace' ? 'soh_replace' : 'soh_watch'](v),
    body: `${body} This battery was fitted ${fitted}, replacing the previous one, and this figure grades it against the resistance `
      + `its CCA rating implies${ref}, not against a measurement of this battery when new. On a battery this new, a reading this low `
      + 'most likely means that rated reference disagrees with this battery\'s measurement: check the CCA rating printed on '
      + 'the label against the one entered for it. If the label matches, have the battery load-tested.',
  };
}

const isChem = (c: number | null | undefined): boolean =>
  c === Chemistry.Flooded || c === Chemistry.AGM || c === Chemistry.EFB || c === Chemistry.Gel;

/**
 * E45: the AGM charging advisory, or null. An AGM (ctx.chemistry) with at least AGM_ADVISORY.minRests readings
 * after 12 h parked, EVERY one under fullPct, and at least minChargingHours charging hours, the highest of EVERY one
 * under chargeV. Never on another chemistry, never on an AGM with one good plateau, never on thin evidence.
 */
function agmUndercharge(ctx: AlertContext): Omit<Candidate, 'title'> & { title: string } | null {
  if (ctx.chemistry !== Chemistry.AGM) return null;
  const e = ctx.agmCharging;
  if (!e) return null;
  const rests = e.rests.filter((x) => Number.isFinite(x.pct) && Number.isFinite(x.atS));
  const peaks = e.coolChargingMaxV.filter((x) => Number.isFinite(x));
  if (rests.length < AGM_ADVISORY.minRests || peaks.length < AGM_ADVISORY.minChargingHours) return null;
  const spanDays = (Math.max(...rests.map((x) => x.atS)) - Math.min(...rests.map((x) => x.atS))) / 86400;
  if (!(spanDays >= AGM_ADVISORY.minRestSpanDays || rests.length >= AGM_ADVISORY.manyRests)) return null;
  if (!rests.every((x) => x.pct < AGM_ADVISORY.fullPct) || !peaks.every((x) => x < AGM_ADVISORY.chargeV)) return null;
  const top = Math.max(...peaks);
  return {
    kind: 'agm_undercharge',
    severity: 'info',
    title: 'AGM battery not reaching full charge',
    body: `All ${rests.length} readings taken after 12 hours or more parked in the last ${AGM_ADVISORY.windowDays} days put this AGM battery `
      + `under ${AGM_ADVISORY.fullPct} % charge, and in ${peaks.length} hours of driving with the monitor at ${AGM_ADVISORY.coolMaxC} °C or cooler `
      + `the charging voltage never went above ${top.toFixed(2)} V. An AGM battery is normally charged at ${AGM_ADVISORY.chargeV.toFixed(1)} V or more `
      + 'at that temperature, so it is probably not '
      + 'reaching full charge: the car\'s charging voltage looks low for an AGM. A full charge on a smart charger in AGM mode, '
      + 'then a day parked, will tell.',
  };
}

/* ------------------------------------------------------------------ *
 * State of charge (B4.4, C1, D51)
 * ------------------------------------------------------------------ */

/** soc_critical below this, soc_low below SOC_LOW_PCT (percent; the same 35 / 50 % as today). */
export const SOC_CRITICAL_PCT = 35;
export const SOC_LOW_PCT = 50;
/** Charge reads green from here: 75 % is the 12.4 V line the charts call partly discharged below. A colour only; it raises nothing. */
export const SOC_GOOD_FROM_PCT = 75;
/** The displayed figure's point rule needs TIER_CONFIDENCE[tier] at least this: Estimated or better (today's 0.5). */
export const SOC_POINT_CONFIDENCE = 0.5;
/** Clear point, percent (today's 0.62). */
const SOC_CLEAR_PCT = 62;

type SocRule = 'legacy' | 'seed' | 'band' | 'point' | 'ceiling';
interface SocLevel { level: 'critical' | 'low' | null; by: SocRule[] }

/** The displayed figure when it is a number: not withheld, finite value and edges. */
function shownCharge(ctx: AlertContext): (Qualified & { value: number; lo: number; hi: number }) | null {
  const q = ctx.charge;
  if (!q || q.tier === 'withheld' || q.value == null || q.lo == null || q.hi == null) return null;
  if (!Number.isFinite(q.value) || !Number.isFinite(q.lo) || !Number.isFinite(q.hi)) return null;
  return q as Qualified & { value: number; lo: number; hi: number };
}

/** Which SoC level each rule raises, and the most severe of them. Exported for the replay. */
export function socLevel(ctx: AlertContext): SocLevel {
  const levels: { by: SocRule; level: 'critical' | 'low' }[] = [];
  const add = (by: SocRule, x: number | null, below: (line: number) => boolean) => {
    if (x == null) return;
    if (below(SOC_CRITICAL_PCT)) levels.push({ by, level: 'critical' });
    else if (below(SOC_LOW_PCT)) levels.push({ by, level: 'low' });
  };
  const s = ctx.socState;
  if (s && s.confidence >= 0.5 && s.restedSeconds > SUSTAIN.socLow && Number.isFinite(s.soc)) {
    add('legacy', s.soc, (line) => s.soc < line / 100);
  }
  const sd = legacySeedInForce(ctx);
  if (sd && sd.confidence >= 0.5 && sd.restedSeconds > SUSTAIN.socLow) add('seed', sd.soc, (line) => sd.soc < line / 100);
  const q = shownCharge(ctx);
  if (q) {
    // q.lo / q.hi are band EDGES, not half-widths (B3.2).
    const U = { lo: Math.max(0, q.value - q.lo), hi: Math.max(0, q.hi - q.value) };
    add('band', q.value, (line) => bandVerdict(q.value, U, line) === 'below');
    if (TIER_CONFIDENCE[q.tier] >= SOC_POINT_CONFIDENCE) add('point', q.value, (line) => q.value < line);
  }
  const c = ctx.chargeCeiling;
  if (c && Number.isFinite(c.hiPct)) add('ceiling', c.hiPct, (line) => bandVerdict(c.hiPct, 0, line) === 'below');
  const level = levels.some((l) => l.level === 'critical') ? 'critical' : levels.length ? 'low' : null;
  return { level, by: [...new Set(levels.filter((l) => l.level === level).map((l) => l.by))] };
}

/** legacySeed when it may be read: a finite seed, and a SocState with no anchor of its own (the batch-1 fallback case). */
function legacySeedInForce(ctx: AlertContext): SocState | null {
  const sd = ctx.legacySeed;
  if (!sd || !Number.isFinite(sd.soc) || ctx.socState?.anchored === true) return null;
  return sd;
}

const TIER_NAME: Record<string, string> = { confirmed: 'Confirmed', good: 'Good', estimated: 'Estimated', rough: 'Rough' };

/**
 * The displayed figure as the app shows it: qualifier.ts displayText (Rough to the nearest 5 % with '≈')
 * and displayRange (edges rounded OUTWARD, so the range printed is never narrower than the band computed),
 * with the tier's name.
 */
function shownText(q: Qualified): string {
  const range = displayRange(q);
  return `${displayText(q)}${range ? ` (${range}, ${TIER_NAME[q.tier] ?? q.tier})` : ''}`;
}

/**
 * The body's first sentence: the figure that raised it, and the displayed figure with its range and tier.
 * ⚠️ NO BARE NUMBER FROM AN UNQUALIFIED SOURCE. Today's rule (the legacy running count) and today's seed
 * still raise (D51), but B3.2 took their figures off every screen: the body says which side of the line
 * they put the charge, never the number.
 */
function socLead(ctx: AlertContext, l: SocLevel, line: number): string {
  const q = shownCharge(ctx);
  const shown = q ? shownText(q) : null;
  const tail = shown ? `; the charge figure reads ${shown}` : '';
  if (l.by.includes('band') || l.by.includes('point')) return `Charge is ${shown}.`;
  if (l.by.includes('legacy')) {
    return `The phone's running count puts the charge below ${line} % (the count alone, not a measured figure)${tail}.`;
  }
  if (l.by.includes('seed')) {
    return `The newest reading taken after 4 hours or more parked puts the charge below ${line} % (a single reading, not a measured figure)${tail}.`;
  }
  // Ceiling only. The ceiling exists only while the phone count is the card's source and is withheld for
  // width, so a figure still shown here is the card's lower tier (a voltage reading). When that figure sits
  // wholly above the line the two contradict each other: say so instead of printing both as if they agreed
  // (round-2 review). The alert still raises (the protective direction).
  if (q && bandVerdict(q.value, { lo: Math.max(0, q.value - q.lo), hi: Math.max(0, q.hi - q.value) }, line) === 'above') {
    return `The charge count is too uncertain to show a figure, but the whole of its range is below ${line} %. `
      + `The charge figure shown, ${shown}, comes from a voltage reading, not the count, and disagrees with it; this alert follows the count.`;
  }
  return `The charge count is too uncertain to show a figure, but the whole of its range is below ${line} %${tail}.`;
}

/* ------------------------------------------------------------------ *
 * Parked draw, no-start evidence, small helpers
 * ------------------------------------------------------------------ */

function parasiticCandidate(v: string, sev: 'critical' | 'warn', t: Telemetry | null, ctx: AlertContext): Candidate {
  const normalMa = Math.round(PARASITIC_NORMAL_A * 1000);
  const p = ctx.parked;
  const bandSev = p && p.kind === 'assessed' ? (p.band === 'high' ? 'critical' : p.band === 'elevated' ? 'warn' : null) : null;
  // The figure behind the severity: the parked band when it reached it, else the live instant.
  const fig = bandSev === sev && p?.drawA != null && p.bandA != null
    ? `${fmtMilliamps(p.drawA)} ± ${fmtMilliamps(p.bandA)} averaged over the park`
    : t?.amps != null ? `${(-t.amps * 1000).toFixed(0)} mA with everything off` : 'A parked draw';
  return sev === 'critical'
    ? { kind: 'parasitic_drain', severity: 'critical', title: `${v}: something is draining the battery`,
        body: `${fig}. Normal is under ${normalMa} mA. At this rate the battery flattens in days.` }
    : { kind: 'parasitic_drain', severity: 'warn', title: `${v}: higher key-off draw than expected`,
        body: `${fig}, against a ${normalMa} mA budget. Worth investigating if the car sits for more than a week.` };
}

/** no_start's evidence window (D19): the log shows 13.2 V or more within this many seconds after the crank. */
export const NO_START_ENGINE_LOOK_S = 120;

/** Seconds after the crank of the first logged row at CHARGING_VOLTS or more, within NO_START_ENGINE_LOOK_S; else null. */
function engineRunningAfterS(crankS: number | null | undefined, rows: AlertContext['postCrankRows']): number | null {
  if (crankS == null || !Number.isFinite(crankS) || !rows) return null;
  const hit = rows
    .filter((r) => r.epoch_s > crankS && r.epoch_s <= crankS + NO_START_ENGINE_LOOK_S && r.volts != null && r.volts >= CHARGING_VOLTS)
    .sort((a, b) => a.epoch_s - b.epoch_s)[0];
  return hit ? Math.round(hit.epoch_s - crankS) : null;
}

/** The offset band U the alternator_low mean current is judged against, amps. */
function altLowOffsetA(ctx: AlertContext): number {
  const t = ctx.telemetry;
  const temp = ctx.tempValid === true && t?.tempC != null && Number.isFinite(t.tempC) ? t.tempC : null;
  return currentOffsetBandA(ctx.offsetCal ?? {}, temp).a;
}

/** "2026-10-18 11:08 UTC". */
function utcMinute(s: number): string {
  return `${new Date(s * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/**
 * The upper edge of a count withheld ONLY for its width (the Rough bar), percent, or null. B1.6 hand-off /
 * C1: a raise needs only the upper edge under the line. Not for a count withheld by a cap (a fault in its
 * window, settling, no rating) or with no value: its band is no bound at all.
 */
export function countCeilingPct(valuePct: number | null | undefined, q: Qualified | null | undefined): number | null {
  if (!q || q.tier !== 'withheld' || q.reason !== WIDTH_REASON) return null;
  if (valuePct == null || !Number.isFinite(valuePct) || valuePct < 0 || valuePct > 100) return null;
  if (q.caps.some((c) => CAP_CEILING[c] === 'withheld')) return null;
  const u = combine(q.terms, LINEAR_FALLBACK.includes(q.quantity));
  if (!Number.isFinite(u.hi)) return null;
  return Math.min(100, valuePct + u.hi);
}

/** qualifier.ts's reason for a figure withheld by the Rough bar alone (pinned by a test). */
export const WIDTH_REASON = 'the range is wider than the Rough bar';

export function evaluateAlerts(ctx: AlertContext): Candidate[] {
  const now = ctx.now ?? Math.floor(Date.now() / 1000);
  const out: Candidate[] = [];
  const v = ctx.vehicleName;

  /* ---------------------------- health ---------------------------- */
  // D51 (alerts never get rarer): the qualified figure's rule, OR today's
  // rule on `legacy` (newest 10 measurement-grade starts of the newest 30
  // records of any age, any rest, any segment, point band, confidence >=
  // 0.4). B3.3 makes the qualified band rarer (rested starts only, one capture
  // segment, a 45-day window), so without the OR a car that never rests 8 h
  // would lose the soh alert it gets today. SOH-10: the 0.4 confidence gate
  // stays on both, on computeSoh's internal confidence (never displayed).
  // ⚠️ NO ALERT FROM A WITHHELD FIGURE (B4.4 refusal; round-2 review). The
  // qualified rule also needs the health figure's own qualifier to publish it:
  // a withheld q (no battery rating, a reference band wider than the Rough
  // bar, ...) means methodsSoh shows no number, so the alert may not print
  // one either. `q === undefined` is only the pre-B3.3 hand-built shape
  // (computeSoh always sets q, null when it has no figure). Today's rule
  // (legacy, below) is untouched, so D51 parity holds.
  const sq = ctx.soh && healthShown(ctx.soh) && ctx.soh.band !== 'unknown' && ctx.soh.confidence >= 0.4 && Number.isFinite(ctx.soh.soh) ? ctx.soh : null;
  const lgFig = legacyFigure(ctx.soh);
  const legacySoh = lgFig?.soh ?? null;
  // E8 / L-0119, C1's precedent (widthWithheld above): a figure withheld only
  // because its full combined range is wider than the Rough bar may still
  // raise from its OWN (narrower) precision band, never printing the number.
  // Mutually exclusive with sq: healthShown(sq) is required there, refused here.
  const cq = ctx.soh && widthWithheld(ctx.soh) && ctx.soh.band !== 'unknown' && ctx.soh.confidence >= 0.4 && Number.isFinite(ctx.soh.soh) ? ctx.soh : null;
  // D12 (B3.3): a precision interval that reaches the replace line
  // ('threshold') or sits under it raises soh_replace, beside the point rule.
  const qReplace = sq != null && (sq.soh < SOH_REPLACE_BELOW || sq.band === 'threshold' || sq.band === 'replace');
  const lReplace = legacySoh != null && legacySoh < SOH_REPLACE_BELOW;
  const cReplace = cq != null && (cq.band === 'threshold' || cq.band === 'replace');
  const qWatch = sq != null && (sq.soh < SOH_WATCH_BELOW || sq.band === 'watch');
  const lWatch = legacySoh != null && legacySoh < SOH_WATCH_BELOW;
  const cWatch = cq != null && cq.band === 'watch';
  // E45: on a battery fitted within NEW_BATTERY_DAYS and graded on the RATED reference, the same alert at the same
  // severity says the reference disagrees with the measurement and to check the label (newBatteryRatedDays).
  // The basis is the RAISING figure's: the headline's for the qualified and ceiling rules, the legacy figure's own
  // for today's rule (whose headline can read 'insufficient-data' while it is graded on the rating).
  const health = (c: Candidate, basis: string | null | undefined) => {
    // Review S1: a recent install date alone is not a new battery (the commissioning picker defaults to today):
    // only a replacement (a predecessor removed near this install) takes the new-battery wording.
    const nb = newBatteryGradedOnRating({ basis, installedAt: ctx.installedAt, replacedRecently: ctx.replacedRecently, nowS: now });
    return nb != null ? newBatteryWording(v, c, nb, ctx.ratedCca ?? null, ctx.chemistry ?? null) : c;
  };
  const legacyBasis = lgFig?.ratingAssumed ? null : ctx.soh?.legacy?.basis;
  if (qReplace || lReplace || cReplace) {
    out.push(qReplace ? health(sohReplaceQualified(v, sq!), sq!.basis) : cReplace ? health(sohReplaceCeiling(v, cq!), cq!.basis)
      : health(sohReplaceLegacy(v, lgFig!.ratingAssumed), legacyBasis));
  } else if (qWatch || lWatch || cWatch) {
    out.push(qWatch ? health(sohWatchQualified(v, sq!), sq!.basis) : cWatch ? health(sohWatchCeiling(v), cq!.basis)
      : health(sohWatchLegacy(v, lgFig!.ratingAssumed, ctx.soh), legacyBasis));
  }

  // ⚠️ THE BOARD'S VERDICT, NOT THE APP'S. The firmware compares each gated
  // crank's temperature-normalised R25 with a baseline it persists in NVS and
  // latches the bit until the next gated crank; the app has no copy of that
  // baseline and does not second-guess it. Not a hysteresis kind: the latch
  // already is one, so the alert resolves when a later crank clears the bit.
  if (ctx.rinJump === true) {
    out.push({
      kind: 'rin_jump',
      severity: 'warn',
      title: `${v}: sharp internal-resistance rise`,
      body: 'The last qualifying start measured the battery\'s internal resistance more than 20% above its own '
        + 'baseline, after correcting for temperature. A sudden rise is an early sign of a failing cell or a '
        + 'loose or corroded connection: check the terminals and clamps, and watch the next few starts.',
    });
  }

  /* ------------------------- state of charge ----------------------- */
  // Five rules, any one raises (D51, C1); the most severe level wins:
  //  1. TODAY'S RULE on the legacy integrator: confidence >= 0.5 and rested
  //     more than SUSTAIN.socLow, point under 50 / 35 %. Unchanged inputs (B3.2
  //     kept SocState's top-level fields for exactly this).
  //  1b. The same rule on TODAY'S SEED (ctx.legacySeed) while the integrator
  //     holds no anchor: batch-1's connect fallback seeded from a 4 h phone
  //     row that B3.2 no longer writes (socSeedReplay, the B3.2 hand-off).
  //  2. C1's BAND RULE on the displayed figure: the whole band under the
  //     line, at any tier that is not withheld (Rough counts).
  //  3. The POINT RULE on the displayed figure, at Estimated or better
  //     (TIER_CONFIDENCE >= SOC_POINT_CONFIDENCE, the same 0.5 as today).
  //  4. The CEILING RULE (the B1.6 hand-off): a count withheld only for its
  //     width whose upper edge is under the line. During a temperature fault
  //     the legacy confidence decays under 0.5 about half a day in and the
  //     figure is withheld, so without it a frozen or absent sensor silenced
  //     a truly low battery.
  const soc = socLevel(ctx);
  if (soc.level) {
    const critical = soc.level === 'critical';
    out.push({
      kind: critical ? 'soc_critical' : 'soc_low',
      severity: critical ? 'critical' : 'warn',
      title: critical ? `${v}: battery is very low` : `${v}: battery is low`,
      body: `${socLead(ctx, soc, critical ? SOC_CRITICAL_PCT : SOC_LOW_PCT)} `
        + (critical
          ? 'At this level a lead-acid battery starts sulfating, which permanently costs it capacity. Charge it now.'
          : 'A longer drive or a charger would bring it back up.'),
    });
  }

  /* ---------------------------- cranking --------------------------- */
  const lastCrank = ctx.recentCranks[0];
  // ⚠️ SUPPRESSED, NOT REWORDED, WHEN THE FIRMWARE WOULD NOT HAVE STORED IT.
  // An ADC zero-frame (v_min 0.002 V, 0.4 A) and a load transient recorded
  // while driving both carried NO_START, and both raised a critical "failed to
  // start" on a car that started normally - one of them quoting "0.0 V". A
  // record the board now refuses as "not a crank" is not evidence of a weak
  // battery or a failed start, so neither branch below may judge it.
  // ⚠️ AND NOT A RECORD WITH CURRENT INTO THE BATTERY (round-2 review of
  // build 58): the 10-18 rail fault (#79-84, +1200 A, flagged NO_START) passes
  // the |i| >= 50 A admission and would raise a critical "failed to start"
  // about a monitor fault every screen calls "Not a start".
  if (lastCrank && isAdmissibleCrankRecord(lastCrank) && !notAStart(lastCrank)) {
    if (lastCrank.flags & CFlag.NO_START) {
      // D19: it stays CRITICAL. A log that shows the engine running soon
      // after only adds a sentence: some vehicles hold the alternator off for
      // a while after a start, which the board reads as "no charging current".
      const runningAfterS = engineRunningAfterS(lastCrank.epochS, ctx.postCrankRows);
      out.push({
        kind: 'no_start',
        severity: 'critical',
        title: `${v}: failed to start`,
        // ⚠️ A PARTLY RECORDED RECORD'S LOWEST VOLTAGE IS NOT THE START'S (sohEstimation.partlyRecorded): the
        // monitor missed part of the event. NO_START (no catch seen) still stands, so the alert does, at the same
        // severity; it just does not quote that voltage as how far the terminal fell, and says only that the
        // monitor saw no catch. The catch arms only on a draw of 50 A or more seen inside the record (firmware
        // release/0.46.0 Sampler.cpp, kCatchFromA), so a record missing part of the event may have missed it.
        body: (partlyRecorded(lastCrank)
          ? 'The monitor did not see the engine catch. It missed part of this crank, so it may have missed the catch too, and it has no figure for how far the voltage fell.'
          : `The starter turned but the engine did not catch. Terminal voltage fell to ${lastCrank.vMin.toFixed(1)} V.`)
          + (runningAfterS != null
            ? ` The board did not see charging current right after this start, but the voltage shows the engine running ${runningAfterS} s later; this vehicle may delay charging after a start.`
            : ''),
      });
    } else {
      // ⚠️ THE SUSTAINED MEAN, NOT vMin - AND NOTHING AT ALL WITHOUT A WAVEFORM.
      // This compared `lastCrank.vMin < CRANK_FLOOR_V`, and measured across
      // every production crank that has a trace, that fired on 10 of 10 healthy
      // cranks and zero of them failed the sustained test. crank_weak was 75 of
      // the 80 alerts this app has ever raised. The crank detail screen already
      // computed it correctly; the alert never got the fix.
      // ⚠️ NOT FROM A PARTLY RECORDED RECORD (sohEstimation.partlyRecorded): its trace starts part-way through
      // the event, so its "sustained" voltage is not the start's - no weak-start verdict, as isWeakCrank.
      const q = partlyRecorded(lastCrank) ? null : crankQuality(lastCrank, ctx.lastCrankWave);
      if (q && q.sustained != null && q.sustained < CRANK_FLOOR_V) {
        out.push({
          kind: 'crank_weak',
          severity: 'warn',
          title: `${v}: weak start`,
          // SOH-13 wording: the 9.6 V line is the load test's, not a start's.
          body: `Terminal voltage held ${q.sustained.toFixed(2)} V while the starter turned, below the ${CRANK_FLOOR_V} V a battery should sustain on the standard load test. A start is a different load from that test, so this flags the start, not the battery's health.`,
        });
      }
    }
  }

  /* --------------------------- electrical -------------------------- */
  const t = ctx.telemetry;
  // ⚠️ A MISSING READING MUST NOT BE EVALUATED. volts and amps are null when the
  // device has no ADC answering - a bench dev kit, or a failed sensor - and
  // every rule below is a threshold comparison. Treating null as 0 would raise
  // "voltage critically low" on a board that is not measuring anything, which
  // is the loudest possible way to say nothing.
  if (t && t.volts != null && t.amps != null) {
    const volts = t.volts;
    const amps = t.amps;

    // E45: SUSTAIN_ALTERNATOR_FAULT_S (5 min), past a key-on engine stop and the board's 120 s engine hold.
    const fault = alternatorFaultCondition(t) && sustained(ctx, 'alternator_fault', now, SUSTAIN_ALTERNATOR_FAULT_S);
    if (fault) {
      const draw = amps < 0 ? `${Math.abs(amps).toFixed(0)} A out of the battery` : 'no charge current';
      // ⚠️ E45 (review S3): CRITICAL ONLY WITH THE CAR SEEN MOVING. A key left on with the engine off (the Camry
      // drew 8.5-17 A) or lights left on after a drive holds the board's RunningNotCharging indefinitely; the board
      // cannot tell it from a dead alternator. The only alternator_fault ever raised in production was that.
      out.push(ctx.movingDuringFault === true ? {
        kind: 'alternator_fault',
        severity: 'critical',
        title: `${v}: the alternator is not charging`,
        body: `The car is moving but the battery is not being charged: ${volts.toFixed(2)} V and ${draw}. The car is running on the battery alone and will stall when it runs flat. Have the charging system checked before the next drive.`,
      } : {
        kind: 'alternator_fault',
        severity: 'warn',
        title: `${v}: battery discharging with the ignition on`,
        body: `${volts.toFixed(2)} V and ${draw} for over ${Math.round(SUSTAIN_ALTERNATOR_FAULT_S / 60)} minutes with the ignition on. The engine may be off with the key on, or the alternator is not charging - this monitor cannot tell which. If the engine is running, have the charging system checked before the next drive; if it is off, switch the key off.`,
      });
    }

    // ⚠️ ONLY ONCE SUSTAINED. One frame at 13.5 V with the fan and headlights
    // on is a load step, not a failing alternator - see SUSTAINED_KINDS.
    // alternator_low is the same condition said less precisely, so a raised
    // alternator_fault supersedes it rather than adding a second alert.
    const alt = alternatorCondition(t);
    // R4: alternator_low gets its own ten-minute sustain (SUSTAIN_ALTERNATOR_LOW_S), not the
    // shared 60 s alternator_high uses (alternator_fault has SUSTAIN_ALTERNATOR_FAULT_S, E45).
    const altSustainS = alt === 'alternator_low' ? SUSTAIN_ALTERNATOR_LOW_S : SUSTAIN.alternator;
    if (alt && sustained(ctx, alt, now, altSustainS) && !(fault && alt === 'alternator_low')) {
      if (alt === 'alternator_high') {
        out.push({
          kind: 'alternator_high',
          severity: 'critical',
          title: `${v}: charging voltage too high`,
          body: `${volts.toFixed(2)} V with the engine running. A regulator fault at this level boils the electrolyte and will destroy the battery.`,
        });
      } else {
        // ⚠️ R4: ALSO REQUIRE THE BATTERY IS NOT GAINING CHARGE, over the
        // same sustained window the voltage was low. Charging sat at
        // 13.3-13.5 V only on hot afternoon drives (board 41-54 C) while the
        // battery still took +1.2 to +2.0 A on average and finished full -
        // a temperature-compensated or smart charging system doing exactly
        // what it should, not a weak alternator. A mean current this app
        // cannot yet characterise (null - not enough of the window observed)
        // must not raise the alert either.
        //
        // ⚠️ AND THE CURRENT IS JUDGED AS A BAND (B4.4, the MAP critic gap).
        // The 0.2 A line was compared with an UNZEROED current whose offset
        // band is hundreds of mA. The current may now suppress the alert only
        // when the WHOLE band shows charging (bandVerdict 'above'); an
        // 'inconclusive' band no longer does. Every mean that suppressed
        // nothing before still suppresses nothing, so the alert can only fire
        // as often as today or more.
        const meanA = ctx.altLowMeanAmps;
        const U = altLowOffsetA(ctx);
        if (meanA != null && Number.isFinite(meanA)
          && (meanA <= ALTERNATOR_LOW_NOT_CHARGING_A || bandVerdict(meanA, U, ALTERNATOR_LOW_NOT_CHARGING_A) !== 'above')) {
          const mins = Math.round(SUSTAIN_ALTERNATOR_LOW_S / 60);
          out.push({
            kind: 'alternator_low',
            severity: 'warn',
            title: `${v}: charging system is undercharging`,
            body: `${volts.toFixed(2)} V with the engine running, averaging ${meanA.toFixed(1)} A (± ${fmtMilliamps(U)}, the current channel's offset allowance) across observations spanning at least ${mins} min — that cannot show the battery gaining charge. A healthy alternator this warm would still hold at least ${alternatorLowFloorV(t.tempC).toFixed(2)} V.`,
          });
        }
      }
    }

    // Checked BEFORE the drain rules below, and suppressing them: telling
    // someone "something is draining your battery" when the sensor has simply
    // lost its zero sends them hunting a fault in the car that is not there.
    const sensorFault = isSensorFault(t);
    if (sensorFault) {
      // ⚠️ THE KNOWN MISFIRE, SAID OUT LOUD. Before 0.28 "engine off" is read
      // from voltage alone, so an engine running on a failed alternator at
      // 12.3 V looks parked, and its ignition load looks like a broken sensor.
      // On 0.28 AT_REST is never set with the engine running, and that case
      // raises alternator_fault instead. Unknown firmware gets the caveat.
      const misfireNote = firmwareAtLeast(ctx.firmware, '0.28.0') === true
        ? ''
        : ' If the engine is actually running, this monitor\'s firmware cannot tell it apart from parked: the same reading would mean a failed alternator - check that first.';
      out.push({
        kind: 'sensor_fault',
        severity: 'warn',
        title: v + ': current readings are not believable',
        body: (amps > 0
          ? `Reading ${amps.toFixed(1)} A INTO the battery with the engine off — nothing charges a parked car. The current sensor has probably lost its zero, and while it reads like this the charge estimate means nothing.`
          : `Reading ${Math.abs(amps).toFixed(0)} A out of the battery with the engine off, which no parked car draws. Suspect the current sensor rather than the car.`) + misfireNote,
      });
    }

    // ⚠️ null IS NOT COLD, AND IT IS NOT HOT EITHER. A missing sensor must not
    // decide a temperature alert in either direction.
    // TEM-6(4) wording: the reading is the monitor's, not the battery's (data
    // review 2026-10-20: all 7 production alerts fired at 55-58.7 °C while the
    // lagged estimate read 43.5-50.9 °C). Trip 55 °C, clear 48 °C and the
    // severity are unchanged.
    // ⚠️ E45: THE BOARD'S OWN TEMPERATURE, NOT "AIR", AND NO ENGINE BAY UNLESS
    // THE BOARD IS KNOWN TO BE ON A CAR. The P3T1755 sits on the PCB, which
    // warms itself +6.2..+7.1 °C over the air around it (E44, chamber), so
    // "this is air temperature" was wrong everywhere; and the alert fired on
    // the chamber board 1c8f5733ce6a (2026-11-17 19:51Z) saying "in the engine
    // bay". ctx.onCar (an engine start on this battery, no open BENCH) is the
    // only thing that lets it mention one.
    if (t.tempC != null && t.tempC > 55) {
      out.push({
        kind: 'temperature_extreme',
        severity: 'warn',
        title: `${v}: monitor board running hot`,
        body: `The monitor's board reads ${t.tempC.toFixed(0)} °C. This is the board's own temperature - it can run several degrees warmer than the air around it - not the battery's.`
          + (ctx.onCar === true
            ? ' In an engine bay, heat soak after a drive is normal. Sustained heat shortens battery life.'
            : ' Sustained heat shortens a battery\'s life.'),
      });
    }
  }

  // ⚠️ ZEROED, AND SETTLED, OR NOTHING - FOR THE POINT RULE. TEM-5 / D52
  // (parasitic.ts parasiticAlertSeverity): critical on today's point rule
  // (zeroed, at rest, settled, a DISCHARGE over 0.150 A) OR the parked band
  // 'high'; warn on today's point rule (over 0.085 A) OR band 'elevated'.
  // Math.abs is gone: a charging current is never a drain. The unzeroed
  // offset is larger than the thresholds, so an unzeroed board raises nothing
  // on either side (parkedDraw never judges an unzeroed channel), and a
  // reading already raised as a sensor fault is not a drain either.
  const tp = t && t.volts != null && t.amps != null ? t : null;
  const sensorFaultNow = tp != null && isSensorFault(tp);
  const parasitic = parasiticAlertSeverity({
    point: tp ? {
      amps: tp.amps, atRest: (tp.flags & TFlag.AT_REST) !== 0,
      // E45: the park's own quiet (the board's park clock from this connection, or this phone's watched quiet),
      // never socState.restedSeconds - see AlertContext.parkQuietS.
      restedSeconds: ctx.parkQuietS != null && Number.isFinite(ctx.parkQuietS) ? ctx.parkQuietS : 0,
      zeroed: ctx.zeroed === true, sensorFault: sensorFaultNow,
    } : null,
    parked: sensorFaultNow ? null : ctx.parked ?? null,
  });
  if (parasitic) out.push(parasiticCandidate(v, parasitic, tp, ctx));

  // TEM-2: the sensor itself, said once, while its annotation is open.
  const tsf = ctx.tempSensorFault;
  if (tsf && Number.isFinite(tsf.fromS)) {
    const what = tsf.kind === 'TEMP_ABSENT' ? 'has not produced a reading' : 'has not produced a usable reading';
    const v28 = tsf.kind === 'TEMP_ABSENT' && ctx.hardware !== 'V1'
      ? ' If this is a V2.8 board, its temperature sensor may not be fitted.' : '';
    out.push({
      kind: 'temp_sensor_fault',
      severity: 'warn',
      title: `${v}: the monitor's temperature sensor is not working`,
      body: `The monitor's temperature sensor ${what} since ${utcMinute(tsf.fromS)}. Health and resting-charge figures that need temperature are paused.${v28}`,
    });
  }

  /* ------------------------- AGM charging (E45) -------------------- */
  const agm = agmUndercharge(ctx);
  if (agm) out.push({ ...agm, title: `${v}: ${agm.title}` });

  /* ------------------------------ age ------------------------------ */
  if (ctx.installedAt) {
    const years = (now - ctx.installedAt) / (365.25 * 86400);
    if (years >= 5) {
      out.push({
        kind: 'battery_age',
        severity: 'info',
        title: `${v}: battery is ${years.toFixed(1)} years old`,
        body: `Most starter batteries are replaced between 3 and 5 years. Health readings matter more than age, but this one is past the usual window.`,
      });
    }
  }

  /* --------------------------- connectivity ------------------------ */
  // ⚠️ AN OBSERVATION, NOT A DIAGNOSIS. A board resetting every two minutes
  // looks "Live" almost all the time; the occasional "Reconnecting..." is
  // indistinguishable from range loss, and device_silent cannot fire on a
  // board that keeps coming back. The count is a fact; the cause is quoted
  // from the board when it reports one and never guessed when it does not.
  const rb = ctx.recentBoots;
  if (rb && rb.n6h >= UNSTABLE_BOOTS) {
    const cause = rb.lastResetReason == null ? null : resetReasonFromWire(rb.lastResetReason);
    out.push({
      kind: 'device_unstable',
      severity: 'warn',
      title: `${v}: the monitor keeps restarting`,
      body: `It restarted ${rb.n6h} times in the last 6 hours. ${cause != null ? `Last reset cause: ${resetReasonName(cause)}.` : 'Firmware 0.26 or later reports why.'} Readings taken across a restart can be incomplete.`,
    });
  }

  if (ctx.lastSeenAt) {
    const days = (now - ctx.lastSeenAt) / 86400;
    if (days >= 7) {
      out.push({
        kind: 'device_silent',
        severity: 'info',
        title: `${v}: no data for ${Math.floor(days)} days`,
        body: `The monitor has not been reachable. Open the app near the vehicle to catch up, or check that the device still has power.`,
      });
    }
  }

  return out;
}

/**
 * Clear points sit meaningfully away from raise points so alerts do not flap.
 * Called by kindsToKeepOpen; true means the condition has demonstrably gone.
 */
export function shouldClear(kind: AlertKind, ctx: AlertContext): boolean {
  const t = ctx.telemetry;
  switch (kind) {
    case 'soh_watch':
    case 'soh_replace':
      return sohCleared(ctx.soh);
    case 'soc_low':
    case 'soc_critical': {
      // Today's clear point on the legacy integrator, AND nothing the app can
      // see still puts the charge at or under it: the displayed figure, or a
      // withheld count's whole range (stricter, never sooner, D51).
      if (!ctx.socState || !(ctx.socState.soc > SOC_CLEAR_PCT / 100)) return false;
      const sd = legacySeedInForce(ctx);
      if (sd && !(sd.soc > SOC_CLEAR_PCT / 100)) return false;
      const q = shownCharge(ctx);
      if (q && !(q.value > SOC_CLEAR_PCT)) return false;
      const c = ctx.chargeCeiling;
      if (c && Number.isFinite(c.hiPct) && !(c.hiPct > SOC_CLEAR_PCT)) return false;
      return true;
    }
    // ⚠️ A MISSING READING DOES NOT CLEAR AN ALERT. These decide whether a
    // raised alert has resolved, so `null` must answer false: "we cannot see
    // the value any more" is not evidence that the problem went away, and
    // silently clearing a parasitic-drain warning because the ADC dropped out
    // is the worst direction to fail in.
    case 'parasitic_drain':
      // |amps| stays here: in the CLEAR rule it is the strict direction (a
      // charging reading does not show the drain gone). A parked band still
      // at elevated or high holds it open.
      if (ctx.parked?.kind === 'assessed' && (ctx.parked.band === 'elevated' || ctx.parked.band === 'high')) return false;
      return t?.amps != null && Math.abs(t.amps) < PARASITIC_NORMAL_A * 0.8;
    case 'alternator_low':
      // R4: the same temperature-compensated floor the raise point uses,
      // so a hot-day clear point does not sit further above its own raise
      // point than a cool-day one does.
      return t?.volts != null && (t.volts > alternatorLowFloorV(t.tempC) + 0.15
        // The R4 current gate must resolve an existing warning too. Keep a
        // positive-current margin and the same sustain requirement so one
        // charging sample cannot flap the alert. B4.4: and the whole offset
        // band above that margin (stricter; never clears sooner).
        || ((t.flags & TFlag.ENGINE_RUNNING) !== 0
          && ctx.altLowMeanAmps != null && Number.isFinite(ctx.altLowMeanAmps)
          && ctx.altLowMeanAmps > ALTERNATOR_LOW_NOT_CHARGING_A + 0.2
          && bandVerdict(ctx.altLowMeanAmps, altLowOffsetA(ctx), ALTERNATOR_LOW_NOT_CHARGING_A + 0.2) === 'above'
          && sustained(ctx, 'alternator_low', ctx.now ?? Math.floor(Date.now() / 1000), SUSTAIN_ALTERNATOR_LOW_S)));
    case 'alternator_high':
      return t?.volts != null && t.volts < OVERCHARGE_VOLTAGE - 0.2;
    case 'alternator_fault':
      // Charging again, and clear of the raise point by the same 0.15 V
      // margin alternator_low uses.
      return t?.volts != null && (t.flags & TFlag.CHARGING) !== 0 &&
        t.volts >= ALTERNATOR_FAULT_BELOW_V + 0.15;
    case 'temperature_extreme':
      // A missing reading does not clear a heat alert - see the other
      // clear-conditions above. The board's own temperature (E45), as raised.
      return t?.tempC != null && t.tempC < 48;
    case 'device_silent':
      return !!ctx.lastSeenAt && (ctx.now ?? Date.now() / 1000) - ctx.lastSeenAt < 86400;
    default:
      return false;
  }
}

/**
 * Has the condition stopped APPLYING, as opposed to having improved?
 *
 * ⚠️ WITHOUT THIS, HYSTERESIS WOULD LATCH ALTERNATOR ALERTS ON A PARKED CAR.
 * shouldClear('alternator_low') wants more than 13.75 V; a parked battery sits
 * at 12.7 V and never reaches it. An alternator alert is about a running
 * engine, so live telemetry that has a voltage and says the engine is NOT
 * running retires it. Likewise a parasitic-drain alert is about a parked car,
 * so a running engine retires it. No telemetry decides nothing.
 */
function notApplicable(kind: AlertKind, ctx: AlertContext): boolean {
  const t = ctx.telemetry;
  if (!t) return false;
  const running = (t.flags & TFlag.ENGINE_RUNNING) !== 0;
  switch (kind) {
    case 'alternator_low':
    case 'alternator_high':
    case 'alternator_fault':
      return t.volts != null && !running;
    case 'parasitic_drain':
      return running;
    default:
      return false;
  }
}

/**
 * Which currently-open kinds must stay open although they are not candidates
 * this pass. The caller resolves everything not in [...candidate kinds,
 * ...this].
 *
 * Kinds outside HYSTERESIS_KINDS keep the old behaviour (resolve as soon as
 * they stop firing). Kinds the app does not recognise are not held.
 */
export function kindsToKeepOpen(
  openKinds: readonly string[],
  candidates: ReadonlyArray<Candidate | AlertKind>,
  ctx: AlertContext,
): AlertKind[] {
  const firing = new Set<string>(candidates.map((c) => (typeof c === 'string' ? c : c.kind)));
  const keep: AlertKind[] = [];
  for (const k of new Set(openKinds)) {
    if (firing.has(k) || !HYSTERESIS_KINDS.has(k as AlertKind)) continue;
    const kind = k as AlertKind;
    if (shouldClear(kind, ctx) || notApplicable(kind, ctx)) continue;
    keep.push(kind);
  }
  // SOH-10: one condition at two depths. A firing (or held) deeper kind
  // SUPERSEDES the shallower one, which resolves rather than staying open
  // beside it: soh_replace over soh_watch, soc_critical over soc_low.
  return keep.filter((k) => {
    const deeper = SUPERSEDED_BY[k];
    return !(deeper && (firing.has(deeper) || keep.includes(deeper)));
  });
}

/** The deeper kind that supersedes each shallower one (the same condition at two depths). */
const SUPERSEDED_BY: Partial<Record<AlertKind, AlertKind>> = { soh_watch: 'soh_replace', soc_low: 'soc_critical' };

/**
 * One alert pass, decided: what to raise and what to hold open. The caller
 * raises `raise` and resolves every open kind not in [...raise kinds,
 * ...keepOpen].
 *
 * ⚠️ A HELD DEEPER KIND SWALLOWS THE SHALLOWER CANDIDATE (SOH-10). With
 * soh_replace open and held (its clear point is SOH_CLEAR_ABOVE), a later update whose
 * point reads 'watch' (48.5 %, interval 46.6-50.7 - 66 % / 65.2-67 as the D3
 * ratio) must not raise soh_watch beside
 * it: 0 passes with both open. The same for soc_critical over soc_low. The
 * deeper alert stays open, so nothing is quieter.
 */
export function alertPassPlan(
  openKinds: readonly string[],
  candidates: readonly Candidate[],
  ctx: AlertContext,
): { raise: Candidate[]; keepOpen: AlertKind[] } {
  const keepOpen = kindsToKeepOpen(openKinds, candidates, ctx);
  const raise = candidates.filter((c) => {
    const deeper = SUPERSEDED_BY[c.kind];
    return !(deeper && keepOpen.includes(deeper));
  });
  return { raise, keepOpen };
}

/**
 * C2: when an open soh_watch / soh_replace may clear. Only a figure that IS a
 * figure clears it: band known, a qualifier that is not withheld, and the
 * PRECISION interval's lower edge above SOH_CLEAR_ABOVE (82.4 %: the old 85 % ratio line, watch + 0.05 in that unit, restated at the same resistance); and
 * today's rule (`legacy`), whenever its band is known and whatever its
 * confidence, above that line too, so nothing clears sooner than today (D51). An unknown or withheld figure never clears:
 * computeSoh's 'unknown' used to be soh 1, which cleared an open soh_replace
 * once the last good rested start left the 45-day window.
 *
 * A result without the SOH-8 fields at all (`precisionLo` and `q` both
 * undefined: the pre-B3.3 shape, which only hand-built test contexts have -
 * computeSoh always sets both, null when there is no band) keeps today's
 * point rule, still refusing an 'unknown' band.
 */
function sohCleared(s: SohResult | null): boolean {
  if (!s || s.band === 'unknown' || !Number.isFinite(s.soh)) return false;
  // Today's rule (`legacy`) at ANY confidence: batch-1's clear compared its
  // point with the clear line whatever the confidence (round-2 review), so a legacy
  // point at or under it holds the alert even when its confidence is under
  // the 0.4 raise gate. Band 'unknown' (n < 3) is batch-1's soh 1, which
  // never held.
  const lg = s.legacy;
  if (lg && lg.band !== 'unknown' && lg.soh != null && Number.isFinite(lg.soh) && !(lg.soh > SOH_CLEAR_ABOVE)) return false;
  const shaped = s as Partial<SohResult>;
  if (shaped.precisionLo === undefined && shaped.q === undefined) return s.soh > SOH_CLEAR_ABOVE;
  if (!s.q || s.q.tier === 'withheld' || s.precisionLo == null || !Number.isFinite(s.precisionLo)) return false;
  return s.precisionLo > SOH_CLEAR_ABOVE;
}
