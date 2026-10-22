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
 * - ⚠️ BUILD DEVIATION, THE STARTER IS A LOAD, NOT A CURRENT SOURCE (ASSUMPTION, 2-vehicle provenance). The
 *   plan's formula alone fixes the current whatever the battery, so v_min = v_rest − I × R went NEGATIVE for
 *   a weak or cold battery (a 300 CCA battery in the 2.5 L profile at −20 °C: 37 of 101 cranks below 0 V in
 *   review). Real data shows the current FALLING as R rises: 733a at 5.3 mΩ drew 795-902 A with v_min
 *   7.6-8.5 V; the Falcon (7402) at 9.3 mΩ drew 570-606 A with v_min 6.5-6.8 V. So the plan's formula is kept
 *   as the draw AT A REFERENCE BATTERY, and the starter circuit is a resistance calibrated to it:
 *     I_ref  = min(1,200 A, displacement × 340 A/L × demand)          (the plan's formula)
 *     R_load = V_ref / I_ref − R_ref                                  (starter + cables + contacts)
 *     I      = v_rest / (R_batt + R_load)                             (per crank)
 *   with V_ref 12.622 V and R_ref 5.256 mΩ, the medians of 733a's 89 real starts (v_rest, and dV / |I|;
 *   dataset crank_events.json, IN-SAMPLE). At 733a's battery the Camry still draws exactly the plan's
 *   795-902 A, and v_min / I = R_load = 8.73-10.62 mΩ against 733a's measured 8.93-10.18 mΩ (in-sample) and
 *   the Falcon's 10.85-11.60 mΩ (a second vehicle of unrecorded displacement: a magnitude check, not a fit).
 *   The I_ref cap keeps R_load at 5.26 mΩ or more for any displacement. v_min = v_rest × R_load / (R_batt +
 *   R_load) is then always positive. Two vehicles is thin: B4.8 should treat the R_load band as an assumption.
 * - What the BOARD records of such a start (scenario.ts): a physical current at or above the ADC's full scale
 *   (±1,200 A, clip at 8,380,000 of 8,388,608 counts, firmware Sampler.cpp) is logged pinned at 1,200 A with
 *   CURRENT_CLIPPED and r_int = dV / 1,200 A, as the firmware does; a v_min below the firmware's 4.0 V gate
 *   (CrankGate.h kMinCrankVminV, ImpossibleVmin; the board browns out near there too) leaves NO record.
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
/**
 * The reference battery the plan's formula is read at (header): medians of 733a's 89 real starts
 * (i_at_vmin below −50 A) in analysis2/dataset/crank_events.json. IN-SAMPLE; synthTwin.test.ts re-derives
 * them from the committed fixture.
 */
export const STARTER_REF = Object.freeze({ vRestV: 12.622, rBattOhm: 0.005256 });
/**
 * The firmware's clip test (Sampler.cpp kAdcClipCounts 8,380,000 of 2^23 counts at ±1,200 A full scale), as
 * on 0.31-0.33, for every firmware label. FORWARD WORK (B4.8): plan B4.7 adds a pre-trigger clip near 0.98 ×
 * full scale (about 1,175 A) on 0.34.0+; once that firmware exists, make this depend on the firmware and
 * record it in the truth.
 */
export const ADC_CLIP_A = (STARTER_CLIP_A * 8380000) / 8388608;
/** Firmware CrankGate.h kMinCrankVminV: a record whose v_min is below it is refused (ImpossibleVmin). */
export const CRANK_VMIN_GATE_V = 4.0;
/** Firmware CrankGate.h kMaxCrankRestV: a record whose (finite) v_rest is above it is refused (EngineRunning). */
export const CRANK_MAX_REST_V = 13.0;
/** Firmware CrankGate.h kMinCrankAmps: a record whose |i_at_vmin| is below it is refused (NoStarter). */
export const CRANK_MIN_AMPS = 50.0;

/** Why the firmware refuses a finished crank record; null when it records it. */
export type CrankGateReject = 'charge-not-draw' | 'no-starter' | 'engine-running' | 'vmin-below-firmware-gate';

/**
 * Firmware CrankGate.h crank::gate() on the numbers the board would hold: the LOGGED current at v_min, the
 * logged v_rest and v_min. The tests run in the firmware's order and the FIRST failing one is the reason
 * (0.34.0: ChargeNotDraw, then NoStarter, EngineRunning, ImpossibleVmin). The NaN handling is the
 * firmware's: a non-finite v_rest is not refused, a non-finite v_min or current is. The generator's values
 * are always finite, and a generated crank always draws (iAtVminA < 0), so 'charge-not-draw' only comes
 * from a RAIL fault's records (faults.ts) - exactly what 0.34.0 refuses (plan B4.7 SOH-1).
 */
export function crankGate(iAtVminA: number, vRestV: number, vMinV: number): CrankGateReject | null {
  if (Number.isFinite(iAtVminA) && iAtVminA >= CRANK_MIN_AMPS) return 'charge-not-draw';
  if (!(Number.isFinite(iAtVminA) && iAtVminA <= -CRANK_MIN_AMPS)) return 'no-starter';
  if (Number.isFinite(vRestV) && vRestV > CRANK_MAX_REST_V) return 'engine-running';
  if (!Number.isFinite(vMinV) || vMinV < CRANK_VMIN_GATE_V) return 'vmin-below-firmware-gate';
  return null;
}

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

/** The plan's formula: the starter's draw AT THE REFERENCE BATTERY for one crank (A, positive; header). */
export function starterPeakA(p: VehicleProfile, rng: Rng): number {
  return Math.min(STARTER_CLIP_A, p.displacementL * STARTER_A_PER_L * rng.uniform(p.demandFactor[0], p.demandFactor[1]));
}

/** The starter circuit of one crank (header): R_load = V_ref / I_ref − R_ref. One draw, as starterPeakA. */
export function starterLoad(p: VehicleProfile, rng: Rng): { iRefA: number; rLoadOhm: number } {
  const iRefA = starterPeakA(p, rng);
  return { iRefA, rLoadOhm: STARTER_REF.vRestV / iRefA - STARTER_REF.rBattOhm };
}

/** The physical starter current (A, positive, NOT clipped) from a battery at vRestV with resistance rBattOhm. */
export function starterCurrentA(rLoadOhm: number, vRestV: number, rBattOhm: number): number {
  if (!(rLoadOhm > 0) || !(rBattOhm > 0) || !(vRestV > 0)) throw new RangeError(`starter circuit needs positive R_load ${rLoadOhm}, R_batt ${rBattOhm}, v_rest ${vRestV}`);
  return vRestV / (rBattOhm + rLoadOhm);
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
  /**
   * A vehicle that never rests long (plan B4.4's "synthetic vehicle that never rests 8 h"): when set, short
   * drives (10-20 min) are inserted until no park - a drive's end, or `restRefS`, to the next crank, or to the
   * scenario end - is longer than maxParkH hours. 7-48 h (7 h leaves room for an inserted drive after the
   * generator's 6 h pre-roll). The insertions draw from their own forked stream,
   * so every other draw of a scenario is unchanged.
   */
  maxParkH?: number;
  /** Where the first park starts (the engine stop the generator assumes before its pre-roll). */
  restRefS?: number;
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
  if (o.maxParkH != null) return fillParks(p, rng.fork('fill'), out, o, endS);
  return out;
}

/**
 * Inserts short drives so that no park is longer than maxParkH (ScheduleOpts.maxParkH). Default schedules
 * always leave an overnight park of 8.8 h or more (no drive starts after 22:00 local, none departs before
 * 07:30), so without this no profile can produce a car that never rests 8 h.
 */
function fillParks(p: VehicleProfile, rng: Rng, drives: Drive[], o: ScheduleOpts, endS: number): Drive[] {
  const maxS = (o.maxParkH as number) * 3600;
  if (!(maxS >= 7 * 3600 && maxS <= 48 * 3600)) throw new RangeError(`maxParkH ${o.maxParkH} outside 7..48 h`);
  const out: Drive[] = [];
  let prevEnd = o.restRefS ?? o.startEpochS;
  const insertUntil = (limitS: number, hardS: number) => {
    // limitS: the next crank, or the scenario end. hardS: the next key-on, or the scenario end.
    while (limitS - prevEnd > maxS) {
      const keyOnS = Math.round(rng.uniform(p.keyOn.durS[0], p.keyOn.durS[1]));
      const keyOnA = rng.uniform(p.keyOn.amps[0], p.keyOn.amps[1]);
      // Never before the scenario start (the generator's own first-drive rule: 600 s + key-on + 60 s).
      const earliest = Math.max(prevEnd + keyOnS + 61, o.startEpochS + 600 + keyOnS + 61);
      const s = Math.round(Math.max(earliest, prevEnd + maxS * rng.uniform(0.55, 0.9)));
      const durS = Math.round(60 * rng.uniform(10, 20));
      if (s + durS >= endS - 60 || s + durS + 61 >= hardS) {
        throw new RangeError(`maxParkH ${o.maxParkH}: no room for a drive in a ${((limitS - prevEnd) / 3600).toFixed(2)} h park`);
      }
      out.push({ startS: s, endS: s + durS, keyOnS, keyOnA, hop: false });
      prevEnd = s + durS;
    }
  };
  for (const d of drives) {
    insertUntil(d.startS, d.startS - d.keyOnS);
    out.push(d);
    prevEnd = d.endS;
  }
  insertUntil(endS, endS);
  return out;
}
