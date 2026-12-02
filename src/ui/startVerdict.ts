/**
 * The ONE verdict precedence for an engine start (E46 spec B.5): the vehicle's Last start row and CrankCard, the
 * engine-start summary, the Engine starts rows and the chart summary all ask this, so no two places can disagree.
 *
 * ⚠️ NO_START BEFORE isWeakCrank. isWeakCrank never reads the NO_START flag (crankQuality.ts), so a start the monitor
 * saw fail - the engine never caught - whose sustained voltage held up read a green "Normal" on CrankCard while the
 * engine-start screen said "No start" (crank/[id].tsx). The flag answers first.
 *
 * ⚠️ AND NO FALLBACK TO vMin. isWeakCrank returns null when it cannot tell (no waveform, partly recorded), and so does
 * this: silence, never a verdict from the instantaneous dip.
 */
import { CFlag, type CrankEvent, type WaveformPoint } from '../device/contract';
import { isWeakCrank } from '../domain/crankQuality';
import { notAStart, partlyRecorded } from '../domain/sohEstimation';
import type { Tone } from './theme';

export type StartVerdict = 'Not a start' | 'Partly recorded' | 'No start' | 'Weak' | 'Normal';

/**
 * notAStart(event) -> 'Not a start'; partlyRecorded -> 'Partly recorded' (with alsoNoStart when NO_START is set, as
 * the engine-start screen shows both pills); the NO_START flag -> 'No start'; else isWeakCrank(event, wave): true
 * 'Weak', false 'Normal', null -> null.
 */
export function startVerdict(event: CrankEvent, wave: WaveformPoint[] | null | undefined):
  { word: StartVerdict; tone: Tone; alsoNoStart: boolean } | null {
  const noStart = ((event.flags ?? 0) & CFlag.NO_START) !== 0;
  if (notAStart(event)) return { word: 'Not a start', tone: 'bad', alsoNoStart: false };
  if (partlyRecorded(event)) return { word: 'Partly recorded', tone: 'watch', alsoNoStart: noStart };
  if (noStart) return { word: 'No start', tone: 'bad', alsoNoStart: false };
  const weak = isWeakCrank(event, wave);
  if (weak == null) return null;
  return weak ? { word: 'Weak', tone: 'watch', alsoNoStart: false } : { word: 'Normal', tone: 'good', alsoNoStart: false };
}
