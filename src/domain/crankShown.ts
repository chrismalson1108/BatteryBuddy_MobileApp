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
 *    or with the marks unread; otherwise R with its qualifier (crank
 *    repeatability and condition, capped Estimated while the shunt is
 *    unverified: bands.crankRTerms, as the crank screen);
 *  - peak current: marked "not a measurement" inside a window excluding
 *    'current' (GROUND_TEST excludes current too, 733a #85-94), "a lower bound"
 *    when clipped, else with its tier (Estimated: the shunt is unverified; the
 *    offset band is far under 1 % of a cranking current).
 *
 * Only ever withholds or labels; it computes no new number.
 */
import { CFlag, type CrankEvent } from '../device/contract';
import { crankRTerms } from './bands';
import { crankDqExcludedBy, crankRExcludedBy, dqWindowWords } from './history';
import { qualify, TIER_LABEL, type Qualified } from './qualifier';
import { internalResistance, notAStart } from './sohEstimation';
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
  /** The peak current's words beside the figure: its tier, "a lower bound", or "not a measurement (...)". */
  currentNote: string;
  /** The peak current is inside a window excluding 'current' (or the marks are unread): not a measurement. */
  currentExcluded: boolean;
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
  const rExcluded = crankRExcludedBy(c.dqKinds);
  const condemned = (c.flags & (CFlag.REST_UNCERTAIN | CFlag.NO_START)) !== 0;
  const clipped = (c.flags & CFlag.CURRENT_CLIPPED) !== 0;
  const rWhy = r == null ? null
    : notAStart(c) ? 'not a start'
      : marksFailed ? 'data-quality marks unread'
        : rExcluded.length ? `${dqWindowWords(rExcluded)} window`
          : clipped ? 'current clipped'
            : condemned ? ((c.flags & CFlag.NO_START) !== 0 ? 'no start' : 'rest uncertain')
              : null;
  const rOhm = r != null && r > 0 && rWhy == null ? r : null;
  const rQ = rOhm != null ? (() => { const b = crankRTerms(rOhm * 1000); return qualify('r_mohm', rOhm * 1000, b.terms, b.caps); })() : null;

  const curEx = crankDqExcludedBy(c.dqKinds, 'current');
  const currentExcluded = marksFailed || curEx.length > 0;
  const ampsQ = qualify('amps', Math.abs(c.iPeak), [], ['unverified-shunt']);
  const currentNote = curEx.length ? `not a measurement (${dqWindowWords(curEx)} window)`
    : marksFailed ? 'not graded: data-quality marks unread'
      : clipped ? 'clipped - a lower bound'
        : `${TIER_LABEL[ampsQ.tier]}: ${ampsQ.reason}`;
  return { tempText, rOhm, rQ, rWhy, currentNote, currentExcluded };
}
