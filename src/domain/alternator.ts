/**
 * The charging system, in one place.
 *
 * ⚠️ LUKE'S ASK WAS INFORMATION ARCHITECTURE MORE THAN MEASUREMENT (OPEN_WORK
 * §S). Average, highest and lowest charging volts and peak charge current were
 * already computed per drive in trips.ts; peak charge and highest voltage were
 * ALSO filed on the crank screen under cranking. There was no one place to ask
 * "is my alternator healthy?". This module gathers what is already measured -
 * no firmware change, no new wire field.
 *
 * ⚠️ WHAT IT DELIBERATELY DOES NOT HAVE: RIPPLE. The ADC's sinc3 filter at the
 * reset-default OSR has its -3 dB corner near 1 kHz and there is no analog
 * anti-alias network, so above ~1200 engine rpm ripple does not read low - it
 * folds to a fabricated frequency and a failed diode reads as perfect at the
 * standard 2000-2500 rpm shop test. No ripple number is computed until the
 * OSR-burst capture in §S exists. A wrong number that looks right is the worst
 * thing this project can produce.
 */

import { CHARGING_VOLTS, type LogPoint, type Trip } from './trips';

/** Below this the "peak charge" is noise on an un-zeroed channel, not a load. */
export const MIN_LOADED_A = 5;

export interface DriveAlternator {
  tripId: string;
  startedAt: number;
  durationS: number;
  /** Mean voltage over samples where the alternator was clearly up. */
  meanChargingV: number | null;
  maxV: number | null;
  /** Lowest over the whole drive - idle with lights and fans on counts. */
  minV: number | null;
  peakChargeA: number | null;
  /**
   * LOADED OUTPUT: the terminal voltage at the sample where the battery was
   * taking the most charge - the alternator's regulation under its heaviest
   * recharge load. null when no sample exceeded MIN_LOADED_A.
   */
  loadedV: number | null;
  /** Fraction of the drive's samples at or above CHARGING_VOLTS. */
  chargingShare: number;
}

export function driveAlternator(trip: Trip, log: LogPoint[]): DriveAlternator {
  const pts = log.filter((p) => p.epoch_s >= trip.startedAt && p.epoch_s <= trip.endedAt
    && Number.isFinite(p.volts));
  let sum = 0, n = 0, maxV = -Infinity, minV = Infinity;
  let peakA = -Infinity, loadedV: number | null = null;
  for (const p of pts) {
    maxV = Math.max(maxV, p.volts);
    minV = Math.min(minV, p.volts);
    if (p.volts >= CHARGING_VOLTS) { sum += p.volts; n++; }
    if (Number.isFinite(p.amps) && p.amps > peakA) {
      peakA = p.amps;
      loadedV = p.amps >= MIN_LOADED_A ? p.volts : null;
    }
  }
  return {
    tripId: trip.id,
    startedAt: trip.startedAt,
    durationS: trip.durationS,
    meanChargingV: n ? sum / n : null,
    maxV: pts.length ? maxV : null,
    minV: pts.length ? minV : null,
    peakChargeA: Number.isFinite(peakA) ? peakA : null,
    loadedV,
    chargingShare: pts.length ? n / pts.length : 0,
  };
}

export interface AlternatorSummary {
  drives: DriveAlternator[];
  /** Weighted by charging samples, not by drive - a 2-minute idle is not a 2-hour drive. */
  meanChargingV: number | null;
  maxV: number | null;
  minV: number | null;
  peakChargeA: number | null;
  /** Lowest loaded output across drives: the worst regulation seen under load. */
  worstLoadedV: number | null;
}

export function summarizeAlternator(trips: Trip[], log: LogPoint[]): AlternatorSummary {
  const drives = trips.map((t) => driveAlternator(t, log)).sort((a, b) => b.startedAt - a.startedAt);
  let sum = 0, n = 0;
  for (const t of trips) {
    for (const p of log) {
      if (p.epoch_s >= t.startedAt && p.epoch_s <= t.endedAt && p.volts >= CHARGING_VOLTS) { sum += p.volts; n++; }
    }
  }
  const vals = (f: (d: DriveAlternator) => number | null) =>
    drives.map(f).filter((x): x is number => x != null);
  const max = vals((d) => d.maxV), min = vals((d) => d.minV);
  const peak = vals((d) => d.peakChargeA), loaded = vals((d) => d.loadedV);
  return {
    drives,
    meanChargingV: n ? sum / n : null,
    maxV: max.length ? Math.max(...max) : null,
    minV: min.length ? Math.min(...min) : null,
    peakChargeA: peak.length ? Math.max(...peak) : null,
    worstLoadedV: loaded.length ? Math.min(...loaded) : null,
  };
}
