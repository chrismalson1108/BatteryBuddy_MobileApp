/**
 * Judging a crank, which is not the same as reading its lowest voltage.
 *
 * ⚠️ THE 9.6 V FLOOR IS A SUSTAINED CRITERION AND vMin IS AN INSTANT. The figure
 * comes from a load test held at the battery's rated CCA at 0 °F; locked-rotor
 * inrush lasts about 16 ms and takes every healthy vehicle below it. Comparing
 * an instantaneous minimum against a sustained threshold condemns good
 * batteries, and it did:
 *
 *   MEASURED across every crank_events row in production that has a waveform:
 *   10 fail on vMin, ZERO fail on the sustained mean. Fleet average vMin
 *   7.30 V against an average sustained 11.78 V. crank_weak was 75 of the 80
 *   alerts this app has ever raised - 94 % of them, all false.
 *
 *   On Luke's board specifically: vMin 8.36-8.54 V, sustained 11.25-11.54 V,
 *   R_int 4.85-4.97 mOhm repeating to 1 %. A healthy battery, warned about on
 *   every start. Only 3-5 % of each waveform's points sit below 9.6 V - the
 *   inrush, exactly as predicted. crank_events.t_vmin_ms is negative on all
 *   three (vMin lands in the PRE-TRIGGER history) and i_at_vmin equals i_peak
 *   exactly, so vMin is sampled at the locked-rotor current peak by
 *   construction. It is the worst possible instant to judge a battery on.
 *
 * ⚠️ AND THE ALERT COULD NEVER CLEAR. resolveMissingAlerts only withdraws an
 * alert the evaluator stops producing, and with every crank breaching vMin the
 * evaluator produced it every pass. Luke's "weak start" warning is latched on.
 */

import type { CrankEvent, WaveformPoint } from '../device/contract';
import { CRANK_FLOOR_V } from './chemistry';
import { partlyRecorded } from './sohEstimation';

/** Milliseconds after vMin that inrush is considered over. */
export const INRUSH_MS = 50;

export interface CrankQuality {
  /** Mean terminal voltage once the starter is turning, or null without a waveform. */
  sustained: number | null;
  /** Lowest voltage AFTER inrush - the honest worst case. */
  trough: number | null;
  /** Points that were averaged. Zero means the verdict is not available. */
  points: number;
}

export function crankQuality(event: CrankEvent, wave: WaveformPoint[] | null | undefined): CrankQuality {
  const cranking = (wave ?? []).filter(
    (p) => p.tMs >= 0 && (event.tCatchMs == null || p.tMs < event.tCatchMs),
  );
  const afterInrush = cranking.filter((p) => p.tMs >= (event.tVminMs ?? 0) + INRUSH_MS);
  if (!afterInrush.length) return { sustained: null, trough: null, points: 0 };
  return {
    sustained: afterInrush.reduce((a, p) => a + p.volts, 0) / afterInrush.length,
    trough: Math.min(...afterInrush.map((p) => p.volts)),
    points: afterInrush.length,
  };
}

/**
 * Is this crank genuinely weak?
 *
 * SOH-13 (B3.3): the sustained voltage against chemistry.CRANK_FLOOR_V, the
 * BCI load-test floor (half the rated CCA for 15 s, battery at 21 °C or
 * warmer), held FLAT at 9.6 V at every temperature (D18: the load test's cold
 * table would loosen the alert; it is rejected). A starter does not load the
 * battery at exactly half its CCA, so this is a screen for a weak start, not
 * a load test.
 *
 * ⚠️ RETURNS null WHEN IT CANNOT TELL, AND CALLERS MUST NOT FALL BACK TO vMin.
 * Falling back is the defect: a crank with no stored waveform is a crank we
 * have no verdict on, and the honest output is silence. The waveform ring holds
 * the last 12, so an older crank legitimately has none - and warning about a
 * battery on the strength of a number known to be wrong 10 times out of 10 is
 * worse than not warning at all.
 *
 * ⚠️ AND NO VERDICT ON A PARTLY RECORDED RECORD (sohEstimation.partlyRecorded): its trace starts part-way
 * through the event, so the "sustained" voltage is a mean of whatever was left, not of the start. Neither
 * "Weak" nor "Normal" (1c8f5733cfae #13, 2026-11-10 15:50: the tail it recorded held 12.16 V, which read "Normal").
 */
export function isWeakCrank(
  event: CrankEvent, wave: WaveformPoint[] | null | undefined,
): boolean | null {
  if (partlyRecorded(event)) return null;
  const q = crankQuality(event, wave);
  if (q.sustained == null) return null;
  return q.sustained < CRANK_FLOOR_V;
}

/** The Weak / Normal verdict on one crank, with the sustained voltage it was reached on. */
export interface CrankVerdict {
  /** true weak, false not weak, null no verdict (no trace, a partly recorded record, or no phase timing). */
  weak: boolean | null;
  /** crankQuality's sustained mean; null whenever `weak` is null (a figure with no verdict is not shown). */
  sustained: number | null;
}

/**
 * The verdict the health factor "Cranking voltage" (sohEstimation.computeSoh) reads for each start of its window.
 * isWeakCrank decides; this only carries the number it decided on, so on every start with phase timing the factor and
 * that start's own Weak / Normal pill give the same verdict. The factor judges every start of the last
 * HEADLINE_WINDOW_DAYS except a no-start and a record that is not a start (which carry their own pills), so a weak
 * start the health figure itself leaves out - too cold, under the SOC gate, a restart - still makes it "check".
 *
 * ⚠️ NO VERDICT ON A RECORD WITHOUT PHASE TIMING (tVminMs or tCatchMs null). A v1 record carries neither
 * (contract.ts), so crankQuality cannot start the window after the dip or end it at the catch: it averages from
 * 50 ms after the trigger to the end of the trace, alternator charge included. 441d645096ae #1 (2026-09-25) read
 * 11.54 V that way, with 1985 of its 5779 averaged points (34 %) after the current first turned to charge, at up to
 * 14.14 V; the points before that averaged 10.76 V (its trace as getWaveform rebuilds it, read 2026-12-02). A v2
 * record with no tCatchMs is one whose engine never caught (contract.ts), so it gets no verdict here either. The
 * factor is coarser for it, never firmer: "not judged" or "(n of m ...)". isWeakCrank itself (the pill, crank_weak) is
 * unchanged, so on such a record the pill can show a verdict the factor withholds - never the other way round.
 */
export function crankVerdict(event: CrankEvent, wave: WaveformPoint[] | null | undefined): CrankVerdict {
  if (event.tVminMs == null || event.tCatchMs == null) return { weak: null, sustained: null };
  const weak = isWeakCrank(event, wave);
  return { weak, sustained: weak == null ? null : crankQuality(event, wave).sustained };
}

/**
 * The instantaneous dip that needs explaining beside a verdict already given: event.vMin when crankVerdict judged this
 * start AND the dip went under the floor; null otherwise. The engine-start screen prints it as "The brief dip to ... is
 * expected, and isn't judged" (E46 A.8.3), because its graph shows the dip under the 9.6 V line beside a Normal pill.
 *
 * ⚠️ NOT A VERDICT, AND IT CANNOT BE USED AS ONE. It is here because this file owns every comparison with
 * CRANK_FLOOR_V (weakVerdictOneDefinition.test.ts). It returns the voltage to print, not a judgement, and it is null
 * for every start with no verdict, so it can never stand in for a missing one - the fallback to vMin forbidden above.
 */
export function unjudgedDipV(event: CrankEvent, wave: WaveformPoint[] | null | undefined): number | null {
  if (crankVerdict(event, wave).weak == null) return null;
  return Number.isFinite(event.vMin) && event.vMin < CRANK_FLOOR_V ? event.vMin : null;
}
