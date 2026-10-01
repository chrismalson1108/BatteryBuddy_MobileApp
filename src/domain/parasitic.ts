/**
 * What the car draws while it is switched off, and whether that is a fault.
 *
 * Chris, 2026-09-27: "if we're pulling 200 milliamps for a long duration of
 * time while the battery is just discharging, that should raise some concerns,
 * because we should be much lower than that."
 *
 * ⚠️ THE MEASUREMENT COMES OFF THE BOARD, NEVER OUT OF THE SAMPLE LOG. The
 * stored series quantises current at 0.1 A, so the entire interesting range -
 * a healthy 25 mA, a suspicious 100 mA, a bad 300 mA - lives inside the first
 * three counts, and every resting sample recorded on 2026-09-27 read exactly
 * 0.00 A. The board integrates in double at loop rate; that accumulator is the
 * only place this number exists at all.
 *
 * ⚠️ AND IT REFUSES TO ACCUSE AN UNZEROED BOARD. See assessParasitic.
 */

/*
 * ⚠️ THE ONE PARASITIC THRESHOLD TABLE. The alert (alerts.ts), the parked-draw
 * card (assessParasitic below) and chemistry.ts PARASITIC all read these.
 * They used to be two tables that agreed on two numbers and not the third,
 * so the alert could accuse a car the card called normal. chemistry.ts keeps
 * its milliamp copy for the screens that import it, and
 * __tests__/parasitic.test.ts asserts it equals these times 1000.
 */
/** Below this a draw is unremarkable on a modern car (the ~50 mA industry budget). */
export const PARASITIC_NORMAL_A = 0.050;
/**
 * The common workshop line: above this a key-off draw is worth investigating.
 * The alert raises its WARN here; the parked-draw card's bands do not use it.
 */
export const PARASITIC_CONCERN_A = 0.085;
/** Above this a parked car is drawing more than it should: band 'high', alert CRITICAL. */
export const PARASITIC_ELEVATED_A = 0.150;
/**
 * The current channel's worst-case offset before `zero` is run: +/-20 uV at
 * the amplifier through a 100 microohm shunt.
 *
 * ⚠️ IT IS LARGER THAN EVERY THRESHOLD ABOVE, WHICH IS WHY AN UNZEROED BOARD
 * CANNOT BE ALLOWED TO RAISE THIS ALARM. Chris's own example figure, 200 mA,
 * is exactly the offset - so on an unzeroed board a perfectly healthy car and
 * a genuinely faulty one produce the same reading, and an alarm would be
 * firing on our own uncalibrated hardware while telling the owner their car
 * has a fault. That is the most expensive kind of wrong this project can be.
 */
export const CURRENT_OFFSET_WORST_CASE_A = 0.200;

export interface ParasiticInput {
  /**
   * Amp-seconds during quiescent passes only, negative = out of the battery.
   * Null pre-0.21.0. Rectified (discharge passes only) before 0.28, signed
   * net from 0.28 - see parkRestIsNet.
   */
  parkRestAs: number | null;
  /** Seconds counted into parkRestAs. */
  parkRestSeconds: number | null;
  /** Everything out since the engine stopped, negative. */
  parkAs: number | null;
  /** Seconds since the engine stopped. */
  parkSeconds: number | null;
  /** Config.zeroed - has the current channel ever been zeroed on this board? */
  zeroed: boolean;
  /** For "flat in N days". Null when the battery was never commissioned. */
  ratedAh: number | null;
  /**
   * RawState byte 2 bit 1 (PARK_REST_IS_NET): true when the board integrates
   * the quiescent current with both signs (firmware 0.28+). false, null or
   * absent: the older RECTIFIED accumulator, which counts discharge passes
   * only.
   *
   * ⚠️ A RECTIFIED MEAN IS AN UPPER BOUND AND CAN NEVER BE BANDED 'high'.
   * Zero-mean sensor noise adds only on the discharge side, so it inflates the
   * figure - about 30 mA at the measured 81 mA noise. It can still clear a car
   * (an upper bound under the normal line means the real draw is lower), but
   * it cannot convict one. Unknown is treated as rectified: the direction that
   * refuses to accuse.
   */
  parkRestIsNet?: boolean | null;
}

/** The caveat every verdict on a rectified (pre-0.28) mean carries. */
const RECTIFIED_NOTE =
  'This is an upper bound: this firmware counts only discharge passes, so sensor noise inflates it (~30 mA at the measured 81 mA noise). Firmware 0.28 reports the true net mean.';

export type ParasiticBand = 'normal' | 'elevated' | 'high';

export type ParasiticVerdict =
  /** Firmware too old, or no park has been recorded yet. */
  | { kind: 'unavailable'; detail: string }
  /**
   * Parked, but not long enough for the mean to mean anything. Modules stay
   * awake for minutes after key-off while buses time out.
   */
  | { kind: 'settling'; quiescentS: number; detail: string }
  /** We have a number, but the hardware cannot support a verdict on it. */
  | { kind: 'uncalibrated'; drawAmps: number; detail: string }
  /** A real assessment. */
  | { kind: 'assessed'; drawAmps: number; band: ParasiticBand;
      daysToFlat: number | null; detail: string };

/** Modules keep talking after key-off; below this a mean means nothing. */
export const MIN_QUIESCENT_S = 1800;

/**
 * May the vehicle screen's live "drawing with everything off" caption accuse
 * the car? (W2-085(b))
 *
 * ⚠️ THE SAME GATES AS assessParasitic, ON ONE INSTANT. The caption printed
 * whatever the telemetry current was, from its own copy of the thresholds:
 * on an unzeroed board, seconds after key-off, and for a CHARGING current
 * (it compared the magnitude). Now it needs all of: a zeroed channel (the
 * worst-case offset is CURRENT_OFFSET_WORST_CASE_A, above every line here),
 * MIN_QUIESCENT_S of rest, the board saying the car is at rest, and a
 * DISCHARGE above PARASITIC_CONCERN_A. Unknown zeroed is unzeroed.
 */
export function liveDrainConcern(i: {
  /** Telemetry current, amps, negative = out of the battery; null = no reading. */
  amps: number | null;
  /** TFlag.AT_REST. */
  atRest: boolean;
  /** Seconds the board has been resting. */
  restedSeconds: number;
  /** devices.zeroed === 1. */
  zeroed: boolean;
}): boolean {
  return i.zeroed && i.atRest && i.restedSeconds >= MIN_QUIESCENT_S
    && i.amps != null && Number.isFinite(i.amps) && -i.amps > PARASITIC_CONCERN_A;
}

/** Mean quiescent draw in AMPS, positive, or null when it cannot be computed. */
export function quiescentDrawAmps(i: ParasiticInput): number | null {
  if (i.parkRestAs == null || i.parkRestSeconds == null) return null;
  if (!(i.parkRestSeconds > 0)) return null;
  // parkRestAs is negative (out of the battery); report the magnitude.
  return -i.parkRestAs / i.parkRestSeconds;
}

/**
 * How long this draw would take to flatten the battery from full, in days.
 *
 * Uses 50 % of rated capacity, not 100 %: a lead-acid starter battery will not
 * crank long before it is empty, and quoting the time to zero would promise
 * days of margin that do not exist.
 */
export function daysToFlat(drawAmps: number, ratedAh: number | null): number | null {
  if (ratedAh == null || !(ratedAh > 0) || !(drawAmps > 0)) return null;
  return (ratedAh * 0.5) / drawAmps / 24;
}

export function assessParasitic(i: ParasiticInput): ParasiticVerdict {
  const draw = quiescentDrawAmps(i);
  if (draw == null) {
    return {
      kind: 'unavailable',
      detail: i.parkRestAs == null
        ? 'This monitor does not report parked current. Firmware 0.21.0 or newer is needed.'
        : 'No parked time recorded yet.',
    };
  }

  const quiescentS = i.parkRestSeconds ?? 0;
  if (quiescentS < MIN_QUIESCENT_S) {
    return {
      kind: 'settling',
      quiescentS,
      detail: 'Still settling. A car draws current for several minutes after the key comes out while its modules go to sleep, so an early reading is high and normal.',
    };
  }

  // ⚠️ THE CALIBRATION GATE COMES BEFORE THE BANDS, NOT AFTER. Deciding a band
  // and then adding a caveat would still put the word "high" on screen next to
  // a number that is within our own measurement offset.
  const net = i.parkRestIsNet === true;
  const caveat = net ? '' : ` ${RECTIFIED_NOTE}`;

  if (!i.zeroed) {
    return {
      kind: 'uncalibrated',
      drawAmps: draw,
      detail: `Measured ${fmtMilliamps(draw)}, but this monitor's current channel has never been zeroed - it can be out by up to ${fmtMilliamps(CURRENT_OFFSET_WORST_CASE_A)} either way, which is more than the difference between a healthy car and a faulty one. Run the zero with the battery cable off before treating this as a reading.${caveat}`,
    };
  }

  // ⚠️ CAPPED AT 'elevated' WHEN THE MEAN IS RECTIFIED - see parkRestIsNet.
  const band: ParasiticBand =
    draw >= PARASITIC_ELEVATED_A && net ? 'high'
      : draw >= PARASITIC_NORMAL_A ? 'elevated'
      : 'normal';
  const days = daysToFlat(draw, i.ratedAh);

  const verdict =
    band === 'high'
      ? `${fmtMilliamps(draw)} is more than a parked car should draw. Something is staying awake${days != null ? `, and at this rate the battery would be too flat to start in about ${fmtDays(days)}` : ''}.`
      : band === 'elevated'
        ? `${fmtMilliamps(draw)} is above what most cars draw parked${days != null ? `, which is about ${fmtDays(days)} to too flat to start` : ''}. Worth watching rather than acting on.`
        : `${fmtMilliamps(draw)} parked, which is normal${days != null ? `. At this rate the battery would last about ${fmtDays(days)}` : ''}.`;
  const detail = verdict + caveat;

  return { kind: 'assessed', drawAmps: draw, band, daysToFlat: days, detail };
}

export function fmtMilliamps(a: number): string {
  const ma = a * 1000;
  return ma >= 1000 ? `${(ma / 1000).toFixed(2)} A` : `${Math.round(ma)} mA`;
}

export function fmtDays(d: number): string {
  if (d < 1) return `${Math.round(d * 24)} hours`;
  if (d < 14) return `${d.toFixed(d < 3 ? 1 : 0)} days`;
  return `${Math.round(d / 7)} weeks`;
}
