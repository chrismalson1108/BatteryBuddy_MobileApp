/**
 * Alert rules, and how a raised alert is cleared.
 *
 * What the code does, pass by pass (runAlertPass in state/store.ts, at the end
 * of each sync - on connect, after a crank, and on the 120 s timer):
 *
 *  1. SUSTAIN. Conditions in SUSTAINED_KINDS (the alternator ones) are only
 *     candidates once they have been observed continuously for
 *     SUSTAIN.alternator seconds - SUSTAIN_ALTERNATOR_LOW_S (ten minutes,
 *     R4) for alternator_low specifically, and ALSO a mean current over that
 *     same window (ctx.altLowMeanAmps, kept by the caller the same way as
 *     firstSeen) no higher than ALTERNATOR_LOW_NOT_CHARGING_A. The caller
 *     keeps a per-vehicle firstSeen map, advanced each pass by
 *     updateFirstSeen(prev, sustainObservations(ctx), now) and passed back in
 *     as ctx.firstSeen. A caller that passes no firstSeen gets no alternator
 *     alert at all - the direction that stays
 *     quiet. Other rules earn their confidence from their own gates: rest time
 *     for charge, the zeroed flag and MIN_QUIESCENT_S for parasitic draw, the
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
  PARASITIC_NORMAL_A, PARASITIC_CONCERN_A, PARASITIC_ELEVATED_A, MIN_QUIESCENT_S,
} from './parasitic';
import { notAStart, SOH_REPLACE_BELOW, SOH_WATCH_BELOW, type SocState, type SohResult } from './estimation';
import { CHARGING_VOLTS, TFlag, CFlag, type WaveformPoint, type CrankEvent, type Telemetry } from '../device/contract';
import { crankQuality } from './crankQuality';
import { isAdmissibleCrankRecord } from './crankAdmission';
import { firmwareAtLeast, resetReasonFromWire, resetReasonName } from './resetReason';

export type AlertKind =
  | 'soh_replace' | 'soh_watch' | 'soc_low' | 'soc_critical'
  | 'crank_weak' | 'no_start' | 'parasitic_drain' | 'alternator_low'
  | 'alternator_high' | 'device_silent' | 'battery_age' | 'temperature_extreme'
  | 'sensor_fault' | 'alternator_fault' | 'device_unstable' | 'rin_jump';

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
}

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
 */
export function tripAlternatorLow(t: {
  meanChargingVolts: number | null; meanChargingTempC: number | null; meanChargingAmps: number | null;
}): boolean {
  if (t.meanChargingVolts == null || !(t.meanChargingVolts < tripAlternatorWatchV(t.meanChargingTempC))) return false;
  return t.meanChargingAmps != null && Number.isFinite(t.meanChargingAmps)
    && t.meanChargingAmps <= ALTERNATOR_LOW_NOT_CHARGING_A;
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

export function evaluateAlerts(ctx: AlertContext): Candidate[] {
  const now = ctx.now ?? Math.floor(Date.now() / 1000);
  const out: Candidate[] = [];
  const v = ctx.vehicleName;

  /* ---------------------------- health ---------------------------- */
  // D51 (alerts never get rarer): the qualified figure's rule, OR today's
  // rule on `legacy` (newest 10 measurement-grade starts, any rest, any
  // segment, point band, confidence >= 0.4). B3.3 makes the qualified band
  // rarer (rested starts only, one capture segment, a 45-day window), so
  // without the OR a car that never rests 8 h would lose the soh alert it gets
  // today. B4.4 restates the bodies.
  const sq = ctx.soh && ctx.soh.band !== 'unknown' && ctx.soh.confidence >= 0.4 && Number.isFinite(ctx.soh.soh) ? ctx.soh : null;
  const lg = ctx.soh?.legacy;
  const legacySoh = lg && lg.band !== 'unknown' && lg.confidence >= 0.4 && lg.soh != null && Number.isFinite(lg.soh) ? lg.soh : null;
  // D12 (B3.3, a tightening kept minimal for B4.4 to restate): a precision
  // interval that reaches the replace line ('threshold') or sits under it
  // raises soh_replace, beside today's point rule.
  const qReplace = sq != null && (sq.soh < SOH_REPLACE_BELOW || sq.band === 'threshold' || sq.band === 'replace');
  const lReplace = legacySoh != null && legacySoh < SOH_REPLACE_BELOW;
  if (qReplace || lReplace) {
    const pct = Math.round((qReplace ? sq!.soh : legacySoh!) * 100);
    const cca = qReplace ? sq!.estimatedCca : null;
    // A 'threshold' band with the point above the line is ON the line within
    // its uncertainty, not shown to be under it.
    const onLine = qReplace && !lReplace && sq!.band === 'threshold' && sq!.soh >= SOH_REPLACE_BELOW;
    out.push({
      kind: 'soh_replace',
      severity: 'critical',
      title: `${v}: replace the battery`,
      body: `Health is ${pct}%${cca ? `, cranking like a ${cca} CCA battery` : ''}. `
        + (onLine
          ? 'Within measurement uncertainty of the point where a cold morning is likely to leave you stranded.'
          : 'Below the point where a cold morning is likely to leave you stranded.'),
    });
  } else if ((sq != null && sq.soh < SOH_WATCH_BELOW) || (legacySoh != null && legacySoh < SOH_WATCH_BELOW)) {
    const pct = Math.round((sq != null && sq.soh < SOH_WATCH_BELOW ? sq.soh : legacySoh!) * 100);
    out.push({
      kind: 'soh_watch',
      severity: 'warn',
      title: `${v}: battery is weakening`,
      body: `Health is ${pct}%. Still starting reliably, but plan a replacement${ctx.soh?.monthsRemaining != null ? ` within about ${ctx.soh.monthsRemaining} months` : ''}.`,
    });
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
  // Only trustworthy once the battery has actually rested, so this is gated on
  // both the filter's confidence and real rest time.
  if (ctx.socState && ctx.socState.confidence >= 0.5 && ctx.socState.restedSeconds > SUSTAIN.socLow) {
    const pct = Math.round(ctx.socState.soc * 100);
    if (ctx.socState.soc < 0.35) {
      out.push({
        kind: 'soc_critical',
        severity: 'critical',
        title: `${v}: battery is very low`,
        body: `Charge is ${pct}%. At this level a lead-acid battery starts sulfating, which permanently costs it capacity. Charge it now.`,
      });
    } else if (ctx.socState.soc < 0.5) {
      out.push({
        kind: 'soc_low',
        severity: 'warn',
        title: `${v}: battery is low`,
        body: `Charge is ${pct}%. A longer drive or a charger would bring it back up.`,
      });
    }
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
      out.push({
        kind: 'no_start',
        severity: 'critical',
        title: `${v}: failed to start`,
        body: `The starter turned but the engine did not catch. Terminal voltage fell to ${lastCrank.vMin.toFixed(1)} V.`,
      });
    } else {
      // ⚠️ THE SUSTAINED MEAN, NOT vMin - AND NOTHING AT ALL WITHOUT A WAVEFORM.
      // This compared `lastCrank.vMin < CRANK_FLOOR_V`, and measured across
      // every production crank that has a trace, that fired on 10 of 10 healthy
      // cranks and zero of them failed the sustained test. crank_weak was 75 of
      // the 80 alerts this app has ever raised. The crank detail screen already
      // computed it correctly; the alert never got the fix.
      const q = crankQuality(lastCrank, ctx.lastCrankWave);
      if (q.sustained != null && q.sustained < CRANK_FLOOR_V) {
        out.push({
          kind: 'crank_weak',
          severity: 'warn',
          title: `${v}: weak start`,
          body: `Terminal voltage held ${q.sustained.toFixed(2)} V while the starter was turning — below the ${CRANK_FLOOR_V} V a healthy battery should sustain.`,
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
    const atRest = (t.flags & TFlag.AT_REST) !== 0;

    const fault = alternatorFaultCondition(t) && sustained(ctx, 'alternator_fault', now);
    if (fault) {
      out.push({
        kind: 'alternator_fault',
        severity: 'critical',
        title: `${v}: the alternator is not charging`,
        body: `The engine is running but the battery is not being charged: ${volts.toFixed(2)} V and ${amps < 0 ? `${Math.abs(amps).toFixed(0)} A out of the battery` : 'no charge current'}. The car is running on the battery alone and will stall when it runs flat. Have the charging system checked before the next drive.`,
      });
    }

    // ⚠️ ONLY ONCE SUSTAINED. One frame at 13.5 V with the fan and headlights
    // on is a load step, not a failing alternator - see SUSTAINED_KINDS.
    // alternator_low is the same condition said less precisely, so a raised
    // alternator_fault supersedes it rather than adding a second alert.
    const alt = alternatorCondition(t);
    // R4: alternator_low gets its own ten-minute sustain (SUSTAIN_ALTERNATOR_LOW_S), not the
    // shared 60 s alternator_high/fault use.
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
        const meanA = ctx.altLowMeanAmps;
        if (meanA != null && Number.isFinite(meanA) && meanA <= ALTERNATOR_LOW_NOT_CHARGING_A) {
          const mins = Math.round(SUSTAIN_ALTERNATOR_LOW_S / 60);
          out.push({
            kind: 'alternator_low',
            severity: 'warn',
            title: `${v}: charging system is undercharging`,
            body: `${volts.toFixed(2)} V with the engine running, averaging ${meanA.toFixed(1)} A across observations spanning at least ${mins} min — little or no charge current. A healthy alternator this warm would still hold at least ${alternatorLowFloorV(t.tempC).toFixed(2)} V.`,
          });
        }
      }
    }

    // Checked BEFORE the drain rules below, and suppressing them: telling
    // someone "something is draining your battery" when the sensor has simply
    // lost its zero sends them hunting a fault in the car that is not there.
    const sensorFault = atRest &&
      (amps > IMPLAUSIBLE_AT_REST.charging || Math.abs(amps) > IMPLAUSIBLE_AT_REST.draw);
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

    // ⚠️ ZEROED, AND SETTLED, OR NOTHING. The calibration gate is the one
    // assessParasitic applies, for the same reason: the unzeroed offset
    // (±200 mA) is larger than the thresholds, so on every board that has not
    // run `zero` this alert would be reporting our own hardware as the car's
    // fault. Both gates are tightenings; neither widens what is published.
    if (!sensorFault && atRest && ctx.zeroed === true &&
        ctx.socState && ctx.socState.restedSeconds >= MIN_QUIESCENT_S) {
      const drainA = Math.abs(amps);
      const drainMa = drainA * 1000;
      const normalMa = Math.round(PARASITIC_NORMAL_A * 1000);
      if (drainA > PARASITIC_ELEVATED_A) {
        out.push({
          kind: 'parasitic_drain',
          severity: 'critical',
          title: `${v}: something is draining the battery`,
          body: `${drainMa.toFixed(0)} mA with everything off. Normal is under ${normalMa} mA. At this rate the battery flattens in days.`,
        });
      } else if (drainA > PARASITIC_CONCERN_A) {
        out.push({
          kind: 'parasitic_drain',
          severity: 'warn',
          title: `${v}: higher key-off draw than expected`,
          body: `${drainMa.toFixed(0)} mA with everything off, against a ${normalMa} mA budget. Worth investigating if the car sits for more than a week.`,
        });
      }
    }

    // ⚠️ null IS NOT COLD, AND IT IS NOT HOT EITHER. A missing sensor must not
    // decide a temperature alert in either direction.
    if (t.tempC != null && t.tempC > 55) {
      out.push({
        kind: 'temperature_extreme',
        severity: 'warn',
        title: `${v}: battery is running hot`,
        body: `${t.tempC.toFixed(0)} °C at the battery. Heat is what actually kills lead-acid — sustained high temperature roughly halves service life for every 10 °C.`,
      });
    }
  }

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
      return !!ctx.soh && ctx.soh.soh > SOH_WATCH_BELOW + 0.05;
    case 'soc_low':
    case 'soc_critical':
      return !!ctx.socState && ctx.socState.soc > 0.62;
    // ⚠️ A MISSING READING DOES NOT CLEAR AN ALERT. These decide whether a
    // raised alert has resolved, so `null` must answer false: "we cannot see
    // the value any more" is not evidence that the problem went away, and
    // silently clearing a parasitic-drain warning because the ADC dropped out
    // is the worst direction to fail in.
    case 'parasitic_drain':
      return t?.amps != null && Math.abs(t.amps) < PARASITIC_NORMAL_A * 0.8;
    case 'alternator_low':
      // R4: the same temperature-compensated floor the raise point uses,
      // so a hot-day clear point does not sit further above its own raise
      // point than a cool-day one does.
      return t?.volts != null && (t.volts > alternatorLowFloorV(t.tempC) + 0.15
        // The R4 current gate must resolve an existing warning too. Keep a
        // positive-current margin and the same sustain requirement so one
        // charging sample cannot flap the alert.
        || ((t.flags & TFlag.ENGINE_RUNNING) !== 0
          && ctx.altLowMeanAmps != null && Number.isFinite(ctx.altLowMeanAmps)
          && ctx.altLowMeanAmps > ALTERNATOR_LOW_NOT_CHARGING_A + 0.2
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
      // clear-conditions above.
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
  return keep;
}
