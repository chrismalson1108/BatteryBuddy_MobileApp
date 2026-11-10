/**
 * What a crank SUMMARY may show (B5.4, the Simulator check): the vehicle
 * screen's CrankCard and the history list print a crank's temperature, its
 * peak current and its resistance, and the crank screen already decided when
 * each of those is a measurement (crank/[id].tsx). This is that decision in
 * one place for the summaries, so the card on the vehicle screen cannot print
 * what the crank screen one tap away withholds:
 *
 *  - temperature: none when it is stuck or inside a window that excludes
 *    'temperature' (vehicleView.crankTempVoid - the card printed "39 °C" inside
 *    the Falcon's interleaved window, D6), or when the data-quality marks could
 *    not be read;
 *  - resistance: none from a start the firmware condemned (REST_UNCERTAIN,
 *    NO_START), a "Not a start" fault, a clipped start (an overestimate), a
 *    start inside a window excluding 'crank_r' (the 10-18 ground test, D20/D40),
 *    inside a window excluding the crank's 'current' (R divides by it: B5.4 review round 1), or with the marks
 *    unread (crankRRefusal, the one rule); otherwise R with its qualifier (crank
 *    repeatability and condition, capped Estimated while the shunt is
 *    unverified: bands.crankRTerms, as the crank screen);
 *  - peak current: marked "not a measurement" inside a window excluding
 *    'current' (GROUND_TEST excludes current too, 733a #85-94), "a lower bound"
 *    when clipped, else with its tier (Estimated: the shunt is unverified; the
 *    offset band is far under 1 % of a cranking current);
 *  - a PARTLY RECORDED record (sohEstimation.partlyRecorded): no R ("partly
 *    recorded"), and its peak current is not the start's, so it is withheld like
 *    an excluded one. The summaries show no dip for it either.
 *
 * Only ever withholds or labels; it computes no new number.
 */
import { CFlag, type CrankEvent } from '../device/contract';
import { crankRTerms } from './bands';
import { crankDqExcludedBy, dqWindowWords } from './history';
import { crankRRefusal } from './crankRRefusal';
import { CAP_TEXT, qualify, TIER_LABEL, type Qualified } from './qualifier';
import { internalResistance, partlyRecorded } from './sohEstimation';
import { crankTempVoid } from './vehicleView';

export interface CrankShown {
  /** "18 °C", "temperature stuck", "temperature not a measurement", or null (nothing to say). */
  tempText: string | null;
  /** R in ohms when it may be shown, else null. */
  rOhm: number | null;
  /** R's qualifier in mΩ (null with no R). */
  rQ: Qualified | null;
  /** Why R is not shown, in a few words (null when shown, or when there is no R at all). */
  rWhy: string | null;
  /** The peak current's words beside the figure: its tier, "a lower bound", or "not a measurement (...)"; '' when there is nothing to say (SHOW_SHUNT_CAVEAT). */
  currentNote: string;
  /** The peak current is inside a window excluding 'current' (or the marks are unread, or the record is partly recorded): not a measurement. */
  currentExcluded: boolean;
  /** The record is partly recorded (sohEstimation.partlyRecorded): its dip, current and R are not the start's. */
  partlyRecorded: boolean;
}

/**
 * ⚠️ CHRIS, 2026-10-22: the crank screens take the shunt value at face value until it is measured. No
 * "Estimated: the shunt value has not been checked against a reference" beside any crank figure (history
 * rows, crank detail, the vehicle's cranking card). Only that sentence is hidden: every tier, refusal, window
 * and figure is unchanged, and the export keeps its caps. Set back to true once the shunt has been checked
 * against a reference clamp (OPEN_WORK E5 item 5).
 */
export const SHOW_SHUNT_CAVEAT = false;

/** A crank figure's tier words for the screen, or null when the only thing to say is the hidden shunt caveat. */
export function crankTierHint(q: Qualified | null | undefined): string | null {
  if (!q) return null;
  if (!SHOW_SHUNT_CAVEAT && q.reason === CAP_TEXT['unverified-shunt'].reason) return null;
  return `${TIER_LABEL[q.tier]}${q.reason ? `: ${q.reason}` : ''}`;
}

export function crankShown(
  c: Pick<CrankEvent, 'vRest' | 'vMin' | 'iPeak' | 'iAtVmin' | 'tempC' | 'flags'> & { tempFrozen?: boolean; dqKinds?: readonly string[] },
  opts: { marksFailed?: boolean } = {},
): CrankShown {
  const marksFailed = opts.marksFailed === true;
  const tempText = c.tempFrozen ? 'temperature stuck'
    : marksFailed ? null
      : crankTempVoid(c) ? 'temperature not a measurement'
        : c.tempC != null && Number.isFinite(c.tempC) ? `${c.tempC.toFixed(0)} °C` : null;

  const r = internalResistance(c);
  const partial = partlyRecorded(c);
  // B5.4 review round 1: the one R-refusal rule (crankRRefusal), shared with the crank screen and the methods
  // panels. It now also withholds R inside a window that excludes the crank's CURRENT (INTERLEAVED): the card
  // marked the peak "not a measurement" and still gave R = dV/dI from that same current "Estimated".
  // A partly recorded record has no R at all (internalResistance), and says why rather than a bare dash.
  const rWhy = r == null && !partial ? null : crankRRefusal(c, { marksFailed });
  const clipped = (c.flags & CFlag.CURRENT_CLIPPED) !== 0;
  const rOhm = r != null && r > 0 && rWhy == null ? r : null;
  const rQ = rOhm != null ? (() => { const b = crankRTerms(rOhm * 1000); return qualify('r_mohm', rOhm * 1000, b.terms, b.caps); })() : null;

  const curEx = crankDqExcludedBy(c.dqKinds, 'current');
  const currentExcluded = marksFailed || curEx.length > 0 || partial;
  const ampsQ = qualify('amps', Math.abs(c.iPeak), [], ['unverified-shunt']);
  const currentNote = curEx.length ? `not a measurement (${dqWindowWords(curEx)} window)`
    : marksFailed ? 'not graded: data-quality marks unread'
      : partial ? 'partly recorded'
        : clipped ? 'clipped - a lower bound'
          : crankTierHint(ampsQ) ?? '';
  return { tempText, rOhm, rQ, rWhy, currentNote, currentExcluded, partlyRecorded: partial };
}
