/**
 * A continuously-updating estimate of the resting voltage: an exponential
 * moving average (tau = 10 minutes) of the quiet terminal voltage, from the
 * moment the car goes quiet right up to the next crank.
 *
 * ⚠️ IT SITS BESIDE THE BOARD'S 65-MINUTE PREDICTION, IT DOES NOT REPLACE IT.
 * The board's three-window fit (ocvFit.ts, restReadings.ts) is the CDR's method
 * and stays the method of record. This answers a different question - "what
 * does the battery read, rested, right now?" - which the 65-minute number
 * stops answering the moment it is frozen. The voltage sat 79-165 mV above
 * its 12-hour value at 4 hours on every long rest of 733a. That car wakes at
 * about +0.5, +5.0, +7.0 and +9.5 h after key-off; each wake of 0.5 A or more
 * restarts the board's rest clock, so its 12-hour readings arrived 17-22 h
 * after the engine stopped (6 in 21 days). On three overnight rests of board 733a
 * (__tests__/ocvEma.test.ts) a value frozen at 65-85 minutes was 117-154 mV
 * RMS off the curve over the hours that followed; the EMA tracked it to
 * 1.9-8.8 mV, and cut the reading-to-reading noise from 1.8-3.3 mV to
 * 0.1-0.3 mV.
 *
 * ⚠️ IT IS A SMOOTHED READING, NOT A PREDICTION. It never extrapolates; it
 * reports where the voltage has been for the last ten minutes or so. Early in a
 * rest that is surface charge and reads high - so it carries a "still
 * settling" qualifier until TRUE_REST_S (12 h) after the engine stopped, and
 * it never feeds a charge figure on its own.
 *
 * Rest, wake-up and engine are the definitions already in use:
 *   quiet     |I| < REST.currentThresholdA (the board's restingAmps) and
 *             below CHARGING_VOLTS;
 *   engine    >= CHARGING_VOLTS: the rest is over;
 *   hole      more than LOG_GAP_S between readings: what came before says
 *             nothing about what follows (restReadings.ts);
 *   wake-up   a run of non-quiet readings. Shorter than WAKE_PAUSE_MAX_S and
 *             under WAKE_PAUSE_MAX_A it PAUSES the average (the firmware
 *             wishlist rule in the plan doc); anything bigger is a real
 *             disturbance and the average starts again after it.
 *
 * Pure, and recomputed from the log at display time like everything else in
 * restReadings.ts: nothing here is stored.
 */
import { CHARGING_VOLTS } from '../device/contract';
import { REST } from './chemistry';
import { MIN_PLAUSIBLE_VOLTS } from './plausibility';
import { LOG_GAP_S, TRUE_REST_S } from './restClock';
import type { Rest } from './restReadings';

/** The average's time constant: 10 minutes, chosen on real rests (header). */
export const OCV_EMA_TAU_S = 600;
/** A wake-up shorter than this, and under WAKE_PAUSE_MAX_A, pauses the average rather than restarting it. */
export const WAKE_PAUSE_MAX_S = 3 * 60;
export const WAKE_PAUSE_MAX_A = 2;

export interface EmaSample { epochS: number; volts: number; amps: number }

/** The average after one quiet reading. */
export interface EmaPoint { epochS: number; volts: number }

/** A wake-up the average paused across. */
export interface EmaPause { atS: number; durationS: number; peakA: number }

/** One unbroken run of the average: from its seed to what ended it. */
export interface EmaSegment {
  /** The first quiet reading - the seed. */
  startS: number;
  /** The last quiet reading it took in. */
  endS: number;
  points: EmaPoint[];
  pauses: EmaPause[];
  /** 'end' = the data stopped with the average still running (or mid wake-up). */
  endedBy: 'engine' | 'wake' | 'hole' | 'end';
}

/** dt-correct smoothing factor for a continuous-time EMA. */
export function emaAlpha(dtS: number, tauS = OCV_EMA_TAU_S): number {
  return dtS > 0 ? 1 - Math.exp(-dtS / tauS) : 0;
}

/**
 * The average over a log, as segments in time order.
 *
 * Causal: each point uses only readings at or before it, and a wake-up is
 * judged when its first quiet reading arrives (until then the average holds).
 * The wake-up's length runs from its first loaded reading to that quiet one -
 * an upper bound, so a borderline wake-up restarts rather than pauses.
 * Across a pause the clock stops: the loaded readings contribute nothing, and
 * the next update counts only the time since the last of them.
 *
 * ⚠️ A PAUSE SKIPS THE LOAD, NOT THE RECOVERY AFTER IT. The quiet readings
 * straight after a wake-up are still a little low and go in at full weight.
 * On 733a's real pauses (10-60 s at 0.5-0.7 A) that is a millivolt or two; a
 * 2-minute 1.9 A wake-up would pull it down further for a few tau. Holding the
 * average through a recovery window would be a different rule from the one
 * asked for (pause, < 3 min and < 2 A), so it is not done silently here.
 */
export function ocvEma(samples: EmaSample[], tauS = OCV_EMA_TAU_S): EmaSegment[] {
  const rows = samples
    // A row with no current reading stays in and counts as quiet - the same
    // call restReadings' isLoad makes - so both see the same rest.
    .filter((r) => Number.isFinite(r.epochS) && Number.isFinite(r.volts) && r.volts >= MIN_PLAUSIBLE_VOLTS)
    .sort((a, b) => a.epochS - b.epochS);
  const out: EmaSegment[] = [];
  let seg: EmaSegment | null = null;
  let ema = 0;
  let wake: { firstS: number; peakA: number } | null = null;
  let prevS: number | null = null;

  const close = (why: EmaSegment['endedBy']) => {
    if (seg) { seg.endedBy = why; out.push(seg); }
    seg = null;
    wake = null;
  };

  for (const r of rows) {
    if (prevS != null && r.epochS - prevS > LOG_GAP_S) close('hole');
    const dt = prevS == null ? 0 : r.epochS - prevS;
    prevS = r.epochS;

    if (r.volts >= CHARGING_VOLTS) { close('engine'); continue; }
    if (Number.isFinite(r.amps) && Math.abs(r.amps) >= REST.currentThresholdA) {
      if (seg) {
        if (wake) wake.peakA = Math.max(wake.peakA, Math.abs(r.amps));
        else wake = { firstS: r.epochS, peakA: Math.abs(r.amps) };
      }
      continue;
    }

    // A quiet reading.
    if (seg && wake) {
      const durationS = r.epochS - wake.firstS;
      if (durationS < WAKE_PAUSE_MAX_S && wake.peakA < WAKE_PAUSE_MAX_A) {
        (seg as EmaSegment).pauses.push({ atS: wake.firstS, durationS, peakA: wake.peakA });
        wake = null;
      } else {
        close('wake');
      }
    }
    if (!seg) {
      ema = r.volts;
      seg = { startS: r.epochS, endS: r.epochS, points: [], pauses: [], endedBy: 'end' };
    } else {
      ema += (r.volts - ema) * emaAlpha(dt, tauS);
    }
    const s: EmaSegment = seg;
    s.endS = r.epochS;
    s.points.push({ epochS: r.epochS, volts: ema });
  }
  close('end');
  return out;
}

/** The average as it stood at `atS`: the last point at or before it, in the segment holding it. */
export function emaAt(segments: EmaSegment[], atS: number): { volts: number; atS: number; segment: EmaSegment } | null {
  for (let i = segments.length - 1; i >= 0; i--) {
    const s = segments[i];
    if (s.startS > atS) continue;
    // Past a segment the engine, a wake-up or a hole ended, there is no
    // average: the value before the drive is not the value after it.
    if (atS > s.endS && s.endedBy !== 'end') return null;
    let lo = 0;
    let hi = s.points.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (s.points[mid].epochS <= atS) lo = mid; else hi = mid - 1;
    }
    const p = s.points[lo];
    return { volts: p.volts, atS: p.epochS, segment: s };
  }
  return null;
}

/** The EMA for one rest, as a screen shows it. */
export interface RestEma {
  volts: number;
  /** The last reading it took in. */
  atS: number;
  /** When this run of the average began: the first quiet reading, or the end of the last wake-up that restarted it. */
  sinceS: number;
  /** Wake-ups this run paused across, and how many times a bigger one restarted the average in this rest. */
  paused: number;
  restarts: number;
  /** Seconds from the engine stopping to atS; a lower bound when the log began mid-rest. */
  parkedS: number;
  /**
   * False until TRUE_REST_S - 12 h - after the engine stopped. Not 4 h: on all
   * 26 rests of 4 h+ on 733a the EMA was still 79-165 mV above the 12-hour
   * value when a 4-hour flag would have turned on (data review 2026-10-20
   * 3.7). Also false while `recovering`: a run restarted by a wake-up begins
   * on a terminal still recovering from it.
   */
  settled: boolean;
  /** This run is under REST.minSeconds old: the wake-up that restarted it is still in the reading. */
  recovering: boolean;
  /** The whole run, for a chart. */
  points: EmaPoint[];
}

/**
 * The average over a rest's logged readings, as of its last quiet one. Null
 * for a rest with no log or nothing quiet in it.
 */
export function restEma(rest: Rest): RestEma | null {
  if (!rest.hasLog || !rest.rows.length) return null;
  const segs = ocvEma(rest.rows.map((r) => ({ epochS: r.epoch_s, volts: r.volts, amps: r.amps })));
  const last = segs[segs.length - 1];
  if (!last || !last.points.length) return null;
  const p = last.points[last.points.length - 1];
  const parkedS = p.epochS - rest.startS;
  const recovering = segs.length > 1 && p.epochS - last.startS < REST.minSeconds;
  return {
    volts: p.volts, atS: p.epochS, sinceS: last.startS,
    paused: last.pauses.length,
    restarts: segs.length - 1,
    parkedS, recovering, settled: parkedS >= TRUE_REST_S && !recovering,
    points: last.points,
  };
}
