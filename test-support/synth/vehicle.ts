/**
 * Vehicle profiles and the drive schedule for the synthetic generator (plan B2.3, PRE-10).
 *
 * ⚠️ SYNTHETIC, MODEL-CONDITIONAL. Sources, each labelled:
 * - EMPIRICAL, 'camry' (733a, Lukesmobile, 2015 Camry): the wake schedule read off the 13 primary rests of
 *   12 h or more (analysis2/dataset/rests.json loads of kind 'wake'):
 *     +0.5 h  short (0-10 s, 0.5 A) on 4 of 13 nights;
 *     +5.0 h  on 13 of 13; the night's LONG wake (511-864 s, 1.0-1.6 A) on 3 of 13;
 *     +7.0 h  on 10 of the 10 nights with no long wake yet; long on 3 of 10;
 *     +9.5 h  on 7 of the 7 nights with no long wake yet; long on 5 of 7;
 *     after the long wake, no further scheduled wake on any night.
 *   Short wakes are 31-61 s at 0.5-0.8 A. The shutdown load right after the stop is 31-111 s with a logged
 *   peak of 2.9-16.8 A (rests.json loads of kind 'shutdown'). These are LOGGED currents, i.e. draw plus the
 *   unzeroed offset. At +0.5 h the board is still near its soak peak (~55 °C), where 733a's offset fit reads
 *   about +0.15 A, so the logged −0.5 A of the +0.5 h wake is a true draw of about 0.65 A: the generator
 *   draws it from 0.60-0.75 A (and 1-10 s, so it always reaches a row). Later wakes fall at 35-45 °C, where
 *   the offset is within ± 0.03 A of zero, and are drawn at their logged ranges. Running terminal voltage 13.5-14.4 V
 *   (ASSUMPTION from 733a rows before stops, 13.46-13.59 V, and normal alternator regulation).
 * - PLAN B2.3: 'quiet'; 'chatty' (every 2 h, 3 min at 1 A); 'smart-alt' (12.8-13.0 V while running, which
 *   is BELOW the app's 13.2 V engine threshold - a deliberate trap, its rests are not engine-bounded in the
 *   log); starter peak = displacement × 340 A/L × a demand factor, clipped at 1,200 A. 340 A/L is an
 *   ASSUMPTION; with the demand factor 0.935-1.061 it reproduces the Camry's (2.5 L) measured 795-902 A.
 * - ASSUMPTIONS: base parked draws (camry 35 mA: modern cars draw 20-50 mA; 733a's true draw is unknown
 *   because the channel was never zeroed); key-on load 3-5 A for 5-25 s; the charge-acceptance model (see
 *   scenario.ts); the drive schedule's shape (departure 07:30-11:00 local, drives 10-40 min, stops mostly
 *   1-4 h; 15 % of days with no drive, which is how 733a got three parks of 36 h or more in three weeks;
 *   back-to-back restarts from an 18 % chance per drive of a 1-5 min hop and a 2-8 min stop first - 733a had
 *   17 pairs within 20 minutes in 95 cranks).
 */
import type { Rng } from './noise';

export type VehicleProfileId = 'camry' | 'quiet' | 'chatty' | 'smart-alt';

/** A load during a rest, relative to the engine stop. amps is the draw, positive (out of the battery). */
export interface LoadEvent { kind: 'shutdown' | 'wake'; startS: number; durS: number; peakA: number; tailA: number; tauS: number }

export interface VehicleProfile {
  id: VehicleProfileId;
  /** What a fixture header would carry. */
  label: string;
  displacementL: number;
  demandFactor: readonly [number, number];
  baseDrawA: number;
  /** Running terminal voltage range. */
  altV: readonly [number, number];
  shutdown: { peakA: readonly [number, number]; durS: readonly [number, number]; tailA: number; tauS: number } | null;
  keyOn: { amps: readonly [number, number]; durS: readonly [number, number] };
  /** The rest's scheduled wakes (after the shutdown), relative to the stop. */
  wakes(rng: Rng): LoadEvent[];
}

/** Plan B2.3: starter peak = L × 340 A × demand, clipped at 1,200 A (the front end's rail). */
export const STARTER_A_PER_L = 340;
export const STARTER_CLIP_A = 1200;

const shortWake = (rng: Rng, atH: number): LoadEvent => {
  const a = rng.uniform(0.5, 0.8);
  return { kind: 'wake', startS: Math.round(atH * 3600 + rng.uniform(0, 30)), durS: Math.round(rng.uniform(31, 61)), peakA: a, tailA: a, tauS: 1 };
};
const longWake = (rng: Rng, atH: number): LoadEvent => {
  const a = rng.uniform(1.0, 1.6);
  return { kind: 'wake', startS: Math.round(atH * 3600 + rng.uniform(0, 30)), durS: Math.round(rng.uniform(511, 864)), peakA: a, tailA: a, tauS: 1 };
};

/** EMPIRICAL wake schedule of 733a's Camry (header). */
export function camryWakes(rng: Rng): LoadEvent[] {
  const out: LoadEvent[] = [];
  if (rng.chance(4 / 13)) {
    const a = rng.uniform(0.60, 0.75);
    out.push({ kind: 'wake', startS: Math.round(0.5 * 3600 + rng.uniform(0, 30)), durS: Math.round(rng.uniform(1, 10)), peakA: a, tailA: a, tauS: 1 });
  }
  const slots: [number, number][] = [[5.0, 3 / 13], [7.0, 3 / 10], [9.5, 5 / 7]];
  for (const [h, pLong] of slots) {
    if (rng.chance(pLong)) { out.push(longWake(rng, h)); return out; }
    out.push(shortWake(rng, h));
  }
  return out;
}

export const VEHICLE_PROFILES: Readonly<Record<VehicleProfileId, VehicleProfile>> = Object.freeze({
  camry: {
    id: 'camry', label: '2015 Toyota Camry (synthetic twin of Lukesmobile)', displacementL: 2.5,
    demandFactor: [0.935, 1.061] as const, baseDrawA: 0.035, altV: [13.5, 14.4] as const,
    shutdown: { peakA: [2.9, 16.8] as const, durS: [31, 111] as const, tailA: 0.8, tauS: 20 },
    keyOn: { amps: [3, 5] as const, durS: [5, 25] as const },
    wakes: camryWakes,
  },
  quiet: {
    id: 'quiet', label: 'quiet car (synthetic)', displacementL: 2.0,
    demandFactor: [0.935, 1.061] as const, baseDrawA: 0.020, altV: [13.8, 14.4] as const,
    shutdown: { peakA: [2, 4] as const, durS: [15, 40] as const, tailA: 0.6, tauS: 10 },
    keyOn: { amps: [3, 5] as const, durS: [5, 25] as const },
    wakes: () => [],
  },
  chatty: {
    id: 'chatty', label: 'chatty car (synthetic)', displacementL: 2.0,
    demandFactor: [0.935, 1.061] as const, baseDrawA: 0.040, altV: [13.8, 14.4] as const,
    shutdown: { peakA: [3, 8] as const, durS: [30, 90] as const, tailA: 0.8, tauS: 20 },
    keyOn: { amps: [3, 5] as const, durS: [5, 25] as const },
    wakes: () => Array.from({ length: 36 }, (_, k): LoadEvent => ({
      kind: 'wake', startS: (k + 1) * 2 * 3600, durS: 180, peakA: 1.0, tailA: 1.0, tauS: 1,
    })),
  },
  'smart-alt': {
    id: 'smart-alt', label: 'smart-alternator car (synthetic)', displacementL: 2.0,
    demandFactor: [0.935, 1.061] as const, baseDrawA: 0.035, altV: [12.8, 13.0] as const,
    shutdown: { peakA: [2.9, 16.8] as const, durS: [31, 111] as const, tailA: 0.8, tauS: 20 },
    keyOn: { amps: [3, 5] as const, durS: [5, 25] as const },
    wakes: camryWakes,
  },
});

export function profileOf(v: VehicleProfileId | VehicleProfile): VehicleProfile {
  const p = typeof v === 'string' ? VEHICLE_PROFILES[v] : v;
  if (!p) throw new RangeError(`unknown vehicle profile ${String(v)}`);
  if (!(p.displacementL > 0 && p.displacementL <= 10)) throw new RangeError(`displacement ${p.displacementL} L outside (0, 10]`);
  return p;
}

/** The starter's peak draw for one crank (A, positive). */
export function starterPeakA(p: VehicleProfile, rng: Rng): number {
  return Math.min(STARTER_CLIP_A, p.displacementL * STARTER_A_PER_L * rng.uniform(p.demandFactor[0], p.demandFactor[1]));
}

/** The loads of one rest: the shutdown load at the stop, then the scheduled wakes. */
export function restLoads(p: VehicleProfile, rng: Rng): LoadEvent[] {
  const out: LoadEvent[] = [];
  if (p.shutdown) {
    const s = p.shutdown;
    out.push({ kind: 'shutdown', startS: 0, durS: Math.round(rng.uniform(s.durS[0], s.durS[1])), peakA: rng.uniform(s.peakA[0], s.peakA[1]), tailA: s.tailA, tauS: s.tauS });
  }
  return out.concat(p.wakes(rng));
}

/** The draw of a load `sinceStartS` into it. */
export function loadAmps(l: LoadEvent, sinceStartS: number): number {
  if (sinceStartS < 0 || sinceStartS >= l.durS) return 0;
  return l.tailA + (l.peakA - l.tailA) * Math.exp(-sinceStartS / l.tauS);
}

/* ------------------------------------------------------------- schedule */

export interface Drive {
  /** The crank. */
  startS: number;
  endS: number;
  keyOnS: number;
  keyOnA: number;
  /** A short hop before the main drive (a back-to-back restart follows it). */
  hop: boolean;
}

export interface ScheduleOpts {
  startEpochS: number;
  days: number;
  drivesPerDay: number;
  tzOffsetH: number;
  /** Probability that a day has no drive (default 0.15, header). */
  skipDayP?: number;
  /** Probability that a drive starts with a short hop (default 0.18, header). */
  hopP?: number;
}

/** The drives of the whole scenario, in time order, never overlapping, never past the end. */
export function driveSchedule(p: VehicleProfile, rng: Rng, o: ScheduleOpts): Drive[] {
  const skip = o.skipDayP ?? 0.15;
  const hopP = o.hopP ?? 0.18;
  const endS = o.startEpochS + o.days * 86400;
  const out: Drive[] = [];
  const localMidnight = (d: number) => {
    // The first local midnight at or after the start, plus d days.
    const t0 = o.startEpochS + o.tzOffsetH * 3600;
    return Math.ceil(t0 / 86400) * 86400 - o.tzOffsetH * 3600 + d * 86400;
  };
  const push = (startS: number, durS: number, hop: boolean) => {
    const keyOnS = Math.round(rng.uniform(p.keyOn.durS[0], p.keyOn.durS[1]));
    const keyOnA = rng.uniform(p.keyOn.amps[0], p.keyOn.amps[1]);
    const s = Math.round(startS);
    const prevEnd = out.length ? out[out.length - 1].endS : o.startEpochS + 600;
    if (s - keyOnS <= prevEnd + 60 || s + durS >= endS - 60) return false;
    out.push({ startS: s, endS: s + Math.round(durS), keyOnS, keyOnA, hop });
    return true;
  };
  for (let d = -1; d < o.days; d++) {
    const mid = localMidnight(d);
    if (rng.chance(skip)) continue;
    let t = mid + 3600 * rng.uniform(7.5, 11);
    for (let i = 0; i < o.drivesPerDay; i++) {
      if (t > mid + 22 * 3600) break;
      if (rng.chance(hopP)) {
        const hopS = 60 * rng.uniform(1, 5);
        if (push(t, hopS, true)) t += hopS + 60 * rng.uniform(2, 8);
      }
      const durS = 60 * rng.uniform(10, 40);
      push(t, durS, false);
      t += durS;
      const u = rng.next();
      t += u < 0.25 ? 60 * rng.uniform(15, 60) : 3600 * rng.uniform(1, 4);
    }
  }
  return out;
}
