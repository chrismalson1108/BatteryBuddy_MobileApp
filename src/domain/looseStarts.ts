/**
 * The Trips tab's "starts with no drive" (B5.5, NEW-2 of the Simulator check, attempt 3).
 *
 * ⚠️ A FAULT IS NOT A START, AND A LIST CAPTION MAY CLAIM ONLY WHAT EVERY ROW BACKS. The section listed every
 * crank outside a trip under "The engine turned over ... They are full crank measurements either way", and that
 * list held 733a's six 10-17 "Not a start" monitor faults (#79-84: an 11.8 V dip with the current read INTO the
 * battery at the +1200 A rail) and the Falcon's three 09-25 bench captures that fell to 0.00 V. Same class as D10,
 * fixed on the crank screen by B5.4. The rule here is the crank screen's, not a new one:
 *
 *  - not a start: notAStart (the current read into the battery), or a capture whose voltage fell below
 *    NO_BATTERY_BELOW_V (3 V: no battery behind the board - chargeFigure's own "no battery connected" line);
 *  - a start: everything else, and a full crank measurement only when crankRRefusal (the one R-refusal rule the
 *    crank screen, the vehicle card and the history list share) finds nothing; otherwise its reason is shown.
 *
 * Pure; it computes no number and only ever labels or withholds.
 */
import type { CrankEvent } from '../device/contract';
import { crankRRefusal } from './crankRRefusal';
import type { DqAnnotation } from './dataQuality';
import { NO_BATTERY_BELOW_V } from './socEstimation';
import { dqKindsAt, notAStart } from './sohEstimation';

export interface LooseVerdict {
  /** False: listed apart, as "not a start". */
  start: boolean;
  /** Why it is not a start, or why a start is not a full crank measurement; null for a full measurement. */
  why: string | null;
}

export const NOT_A_START_FAULT_WHY = 'not a start - the current sensor read current flowing into the battery, a fault in the monitor';

export function noBatteryWhy(vMin: number): string {
  return `not a start - the voltage fell to ${vMin.toFixed(2)} V, which no battery does: the board had no battery behind it, or the capture failed`;
}

/** A record that was never an engine start: a monitor fault, or a capture with no battery behind the board. */
export function recordIsNotAStart(c: Pick<CrankEvent, 'vMin' | 'iPeak' | 'iAtVmin' | 'flags'>): boolean {
  return notAStart(c) || (Number.isFinite(c.vMin) && c.vMin < NO_BATTERY_BELOW_V);
}

/**
 * One crank outside a trip. `anns` are the board's live annotations (dqKindsAt, as markCrankContext marks a
 * crank); `marksFailed` when they could not be read, which refuses a measurement (crankRRefusal).
 */
export function looseCrankVerdict(
  c: Pick<CrankEvent, 'epochS' | 'vMin' | 'iPeak' | 'iAtVmin' | 'flags'>,
  anns: readonly DqAnnotation[], deviceId: string, marksFailed: boolean,
): LooseVerdict {
  if (notAStart(c)) return { start: false, why: NOT_A_START_FAULT_WHY };
  if (Number.isFinite(c.vMin) && c.vMin < NO_BATTERY_BELOW_V) return { start: false, why: noBatteryWhy(c.vMin) };
  const why = crankRRefusal({ ...c, dqKinds: dqKindsAt(anns, deviceId, c.epochS) }, { marksFailed });
  return { start: true, why: why ? `not a full crank measurement - ${why}` : null };
}

/** The caption over the starts: "full crank measurements" only when every listed start is one. */
export function looseStartsCaption(starts: readonly LooseVerdict[]): string {
  const lead = 'The engine turned over but the alternator did not run for long enough to count as a journey — a bench test, or an engine that did not catch.';
  const full = starts.filter((s) => s.why == null).length;
  if (full === starts.length) return `${lead} They are full crank measurements either way.`;
  if (full === 0) return `${lead} None of them is a full crank measurement; each says why.`;
  return `${lead} ${full} of them ${full === 1 ? 'is a full crank measurement' : 'are full crank measurements'}; the others say why.`;
}

/**
 * The caption over the events listed apart. B5.5 (review round 6): it claims only what the code backs for every
 * row - crankRRefusal refuses a resistance for both classes (notAStart; a capture under NO_BATTERY_BELOW_V) - and
 * no longer "or health figure": computeSoh refuses these rows only through their flags (NO_START,
 * CURRENT_CLIPPED), which the real ones carry but a future one need not.
 */
export const NOT_STARTS_CAPTION = 'Recorded by the monitor as cranks, but they were not starts: no resistance is shown for them. Each says why.';
