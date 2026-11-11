/**
 * ⚠️ ONE RULE FOR WHEN A CRANK'S RESISTANCE IS NOT A MEASUREMENT (B5.4 review round 1). The crank screen, the
 * vehicle screen's crank card, the history list and the vehicle screen's two methods panels (state of health and
 * temperature normalisation) all print R = dV/dI, or a figure built on it, from one crank. Each used to decide on
 * its own, and they disagreed: the card said "Resistance — no start" while the SoH panel beneath it gave the same
 * start's R "Estimated" and three health ratios "Rough"; a ground-test start's SoH rows were withheld while the
 * temperature panel below them showed its mΩ "Estimated". This is the decision, once:
 *
 *  - not a start (the current read INTO the battery: a monitor fault, notAStart);
 *  - partly recorded (the monitor missed part of the event, so its dip and current are not the start's:
 *    sohEstimation.partlyRecorded);
 *  - the data-quality marks could not be read (its windows are unknown: fail closed);
 *  - inside a window excluding 'crank_r' (the 10-18 ground test, an installation change, a rail, a boot burst,
 *    the bench: D20, D40);
 *  - inside a window excluding 'current' (B5.4 review round 1): R divides by that current, so a figure from an
 *    input the same screen calls "not a measurement" cannot carry a tier. Today only INTERLEAVED excludes current
 *    and not crank_r; it also excludes temperature, so computeSoh already refuses such a start (dq-temperature)
 *    and the headline never used its R;
 *  - clipped current (the R is an overestimate, not a measurement);
 *  - a start the firmware condemned: NO_START, REST_UNCERTAIN - except a LOADED start (sohEstimation.loadedStart,
 *    OPEN_WORK E34): REST_UNCERTAIN whose only cause was a steady load before the starter, measured from the change in
 *    current. It needs the record's r_int and uptime and the gap to the board's previous crank (markCrankContext's
 *    prevStartGapS); a crank without them stays 'rest uncertain';
 *  - B5.5 (review round 6): a capture whose voltage fell below NO_BATTERY_BELOW_V (3 V): no battery was behind
 *    the board, or the capture failed (the Falcon's 09-25 bench captures, 0.00-0.02 V). Those three carry
 *    NO_START, so it answers first for them; this refuses the same capture without the flag. Last, so no
 *    existing reason changes.
 *
 * Returns the reason in a few words, or null when none applies. Pure; it computes no number.
 */
import { CFlag, type CrankEvent } from '../device/contract';
import { crankDqExcludedBy, crankRExcludedBy, dqWindowWords } from './history';
import { loadedStart, notAStart, partlyRecorded, type CrankMarks } from './sohEstimation';
import { NO_BATTERY_BELOW_V } from './socEstimation';

export type CrankRInput = Pick<CrankEvent, 'iPeak'> & Partial<Pick<CrankEvent, 'iAtVmin' | 'flags' | 'vMin' | 'vRest' | 'rInt' | 'uptimeMs'>>
  & Pick<CrankMarks, 'prevStartGapS'> & { dqKinds?: readonly string[] | null };

export function crankRRefusal(c: CrankRInput, opts: { marksFailed?: boolean } = {}): string | null {
  const flags = c.flags ?? 0;
  if (notAStart(c)) return 'not a start';
  if (partlyRecorded(c)) return 'partly recorded';
  if (opts.marksFailed === true) return 'data-quality marks unread';
  const rEx = crankRExcludedBy(c.dqKinds);
  if (rEx.length) return `${dqWindowWords(rEx)} window`;
  const curEx = crankDqExcludedBy(c.dqKinds, 'current');
  if (curEx.length) return `current not a measurement (${dqWindowWords(curEx)} window)`;
  if ((flags & CFlag.CURRENT_CLIPPED) !== 0) return 'current clipped';
  if ((flags & CFlag.NO_START) !== 0) return 'no start';
  if ((flags & CFlag.REST_UNCERTAIN) !== 0 && !(c.vRest != null && c.vMin != null
    && loadedStart({ ...c, vRest: c.vRest, vMin: c.vMin }))) return 'rest uncertain';
  if (c.vMin != null && Number.isFinite(c.vMin) && c.vMin < NO_BATTERY_BELOW_V) return `voltage fell to ${c.vMin.toFixed(2)} V - no battery behind the board`;
  return null;
}
