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
 *    an excluded one. The summaries show no dip for it either;
 *  - a LOADED start (sohEstimation.loadedStart, OPEN_WORK E34): its R, from the
 *    change in current, with `loaded` set so the summary can say "loaded start".
 *
 * Only ever withholds or labels; it computes no new number.
 */
import { CFlag, measuredRInt, type CrankEvent } from '../device/contract';
import { captureRevFromFlags } from '../device/codec';
import { crankRTerms } from './bands';
import { crankDqExcludedBy, dqWindowWords } from './history';
import { crankRRefusal } from './crankRRefusal';
import { CAP_TEXT, qualify, TIER_LABEL, type Qualified } from './qualifier';
import {
  internalResistance, LOADED_START_MIN_PRELOAD_A, loadedStart, loadedStartCheck, partlyRecorded,
  preCrankCurrent, SOFT_REFUSALS, TEMP_GATE_REFUSALS, temperatureRefusal, type CrankMarks, type GradedCrank, type LoadedStartInput,
  type MeasurementRefusal,
} from './sohEstimation';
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
  /**
   * E34: R is shown and is from a LOADED start (a steady load was already flowing, so dI is taken from it): the
   * summary marks it "loaded start". False whenever R is not shown.
   */
  loaded: boolean;
}

/** The marker a summary prints beside a loaded start's R (crankShown.loaded). */
export const LOADED_START_MARK = 'loaded start';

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
  c: Pick<CrankEvent, 'vRest' | 'vMin' | 'iPeak' | 'iAtVmin' | 'tempC' | 'flags'> & Partial<Pick<CrankEvent, 'rInt' | 'uptimeMs'>>
    & Pick<CrankMarks, 'prevStartGapS'> & { tempFrozen?: boolean; dqKinds?: readonly string[] },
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
  return { tempText, rOhm, rQ, rWhy, currentNote, currentExcluded, partlyRecorded: partial, loaded: rOhm != null && loadedStart(c) };
}

/* ------------------------------------------------------------------ *
 * E34: what the crank screen says about a REST_UNCERTAIN start
 * ------------------------------------------------------------------ */

/** "6 s", "2 min", "1.5 h": a gap or an uptime in words. */
function span(s: number): string {
  if (s < 120) return `${Math.round(s)} s`;
  if (s < 2 * 3600) return `${Math.round(s / 60)} min`;
  return `${(s / 3600).toFixed(1)} h`;
}

/**
 * The sentence beside a LOADED start's R and R25 (sohEstimation.loadedStart, OPEN_WORK E34), or null when the crank
 * is not one. The pre-load is the board's: I_pre = i_at_vmin + (v_rest - v_min) / r_int (preCrankCurrent).
 */
export function loadedStartText(c: LoadedStartInput): string | null {
  const k = loadedStartCheck(c);
  if (!k.loaded) return null;
  return `Measured from a loaded start: about ${Math.abs(k.preloadA).toFixed(1)} A was already flowing when the starter engaged, so the change in current is taken from that.`;
}

/**
 * Why a REST_UNCERTAIN start that is NOT a loaded start has no resistance, in one sentence (E34), or null when the
 * crank is a loaded start, carries no REST_UNCERTAIN, or is refused for a reason its own sentence already gives
 * (no start, clipped, not a start, partly recorded). Each names what the record shows, never a cause it cannot.
 */
export function restUncertainText(c: LoadedStartInput): string | null {
  const k = loadedStartCheck(c);
  if (k.loaded) return null;
  switch (k.why) {
    case 'not-flagged':
    case 'condemned':
      return null;
    case 're-crank':
      return `It came ${span(k.gapS)} after the previous start, so the battery was still recovering.`;
    case 'fresh-boot':
      return `It came ${span(k.uptimeS)} after the monitor started, so the monitor had not watched the battery settle before it.`;
    case 'uptime-unknown':
      return 'The record does not say how long the monitor had been running, so a restart just before it, when the battery\'s rest is not watched, cannot be ruled out.';
    case 'gap-unknown':
      return 'Whether another start came just before it cannot be checked (a start this monitor recorded has no time), so the battery may still have been recovering.';
    case 'no-preload':
      return `Nothing in the record confirms a steady load as the only cause: the current flowing just before the starter was not measured, or was not above the monitor's ${LOADED_START_MIN_PRELOAD_A} A rest limit, so the battery may still have been recovering.`;
  }
}

/**
 * The R = dV / dI line of the crank screen: ALWAYS the arithmetic of the R it shows (dV / dI = rOhm), and the
 * current already flowing before the starter wherever the board's r_int carries it (E34).
 *  - A loaded start: dI is the change from the pre-load, I_pre - i_at_vmin, which is the board's r_int
 *    (sohEstimation.internalResistance). Corolla #2: 3.104 V / 800 A = 3.88 mOhm, with 10.6 A already flowing.
 *  - Any other start: dI is |i_at_vmin| (|i_peak| on contract v1), the one resistance every screen and the health
 *    figure use (SOH-14). Where the board's r_int subtracts the pre-crank current (capture revision 3, firmware 0.31,
 *    and later) the pre-load is given too, with the board's own dV / (I_pre - i_at_vmin) beside it: on 733a's clean
 *    starts it is 1-5 A, and the two differ by 0.1-0.6 %. Before 0.31 the board took no pre-load, so I_pre derived
 *    from its r_int is about 0 A by construction and is not shown as a measurement.
 * Null when there is no dip, or no current at the dip.
 */
export interface CrankFormula {
  /** v_rest - v_min, volts. */
  dV: number;
  /** The change in current the shown R divides by, amps (positive). */
  dI: number;
  /** |i_at_vmin| (|i_peak| on contract v1), amps. */
  atDipA: number;
  /** The current already flowing before the starter, amps out of the battery (positive), when it is known; else null. */
  preloadA: number | null;
  /** dI is taken from the pre-load (a loaded start). */
  fromPreload: boolean;
  /** A start that is not loaded, with a known pre-load: the board's dV / (I_pre - i_at_vmin), ohms. Else null. */
  boardROhm: number | null;
}

export function crankFormula(c: LoadedStartInput & Pick<CrankMarks, 'captureRev'>): CrankFormula | null {
  const dV = c.vRest - c.vMin;
  const i = c.iAtVmin ?? c.iPeak;
  if (!Number.isFinite(dV) || i == null || !Number.isFinite(i)) return null;
  const atDipA = Math.abs(i);
  const k = loadedStartCheck(c);
  if (k.loaded) return { dV, dI: k.dIA, atDipA, preloadA: -k.preloadA, fromPreload: true, boardROhm: null };
  const rev = c.captureRev ?? captureRevFromFlags(c.flags);
  const pre = rev != null && rev >= 3 ? preCrankCurrent(c) : null;
  const r = measuredRInt(c.rInt);
  const known = pre != null && r != null && pre < 0;
  return { dV, dI: atDipA, atDipA, preloadA: known ? -pre! : null, fromPreload: false, boardROhm: known ? r : null };
}

/**
 * Whether the health figure SHOWN for the vehicle leaves a refused start out, in one sentence (E34). The headline
 * never reads a refused start; the PROVISIONAL figure shown while there is no band does read soft refusals
 * (SOFT_REFUSALS: a re-crank's 'rest-uncertain', 'below-soc-gate'), Rough, with its own one-sided terms. So the
 * sentence says which, from the provisional figure's own members: `provisionalSeqs` is the seqs it read (null when
 * no provisional figure is shown), `seq` this start's seq as the vehicle pools it (fleetHealth.pooledSeq).
 */
export function healthUseText(
  refusal: MeasurementRefusal | null | undefined, seq: number, provisionalSeqs: readonly number[] | null | undefined,
): string {
  const soft = refusal != null && SOFT_REFUSALS.includes(refusal.reason);
  if (soft && provisionalSeqs != null && provisionalSeqs.includes(seq)) {
    return 'The health figure shown for this vehicle is provisional and does read this start, Rough and with its own allowance for it; a full health figure leaves it out.';
  }
  return 'The health figure leaves this start out.';
}

/* ------------------------------------------------------------------ *
 * PR #118 review, 118-1: the temperature R25 may be normalised at
 * ------------------------------------------------------------------ */

/** The temperature the crank screen normalises a shown R to 25 °C at, or none and why (r25Temperature). */
export type R25Temperature = { tempC: number; why: null } | { tempC: null; why: string };

/**
 * The temperature a crank's R may be normalised to 25 °C at on the crank screen, or null with the few words the
 * screen prints in its place (PR #118 ship-gate review, 118-1).
 *
 * R25 is shown wherever R is, a start refused only for its charge ('below-soc-gate', 'loaded-no-anchor') included:
 * it is the same measurement on the CDR curve, not a health figure. It is NEVER taken at a temperature the screen
 * refuses or doubts, and that is decided from the same verdicts the screen prints:
 *  - the refusal it prints, when that is a temperature refusal (TEMP_GATE_REFUSALS);
 *  - else the gate's own temperature checks run alone (sohEstimation.temperatureRefusal), so a crank refused first
 *    for something else (an unknown chemistry, a rail, a rest too low to read) is not normalised at a temperature
 *    those checks refuse - the log median it is judged against is a mark on the crank, the same one the gate reads,
 *    from the raw rows or, once they are pruned, the hourly rollups;
 *  - the screen's own marks: a window that excludes 'temperature' (a boot burst as well as the temperature kinds),
 *    and data-quality marks that could not be read.
 * ⚠️ THE REVIEWER'S CONTRADICTION. Before this, R25 needed only a temperature not marked stuck or excluded. A start
 * refused 'temp-implausible' on its first view (markCrankContext writes its TEMP_INVALID row after reading the
 * annotations, so the row is not among this view's marks), or from the hourly rollups (no row is ever written for
 * those), printed an R25 normalised at the very temperature its refusal sentence calls a spurious read.
 * `refusal` undefined is "not graded yet": no figure until it is.
 */
export function r25Temperature(
  c: GradedCrank, refusal: MeasurementRefusal | null | undefined, opts: { marksFailed?: boolean } = {},
): R25Temperature {
  const none = (why: string): R25Temperature => ({ tempC: null, why });
  if (opts.marksFailed) return none('not while this start\'s data-quality marks are unread');
  if (refusal === undefined) return none('…');
  const verdict = (refusal != null && TEMP_GATE_REFUSALS.includes(refusal.reason) ? refusal : null) ?? temperatureRefusal(c);
  switch (verdict?.reason) {
    case 'dq-temperature': return none('not at a temperature that is not a measurement here');
    case 'temp-frozen': return none('not at a stuck temperature');
    case 'no-temperature': return none('not without a temperature');
    case 'too-cold': return none('not at or below 0 °C, where the temperature curve was never checked');
    case 'temp-implausible': return none('not at a temperature treated as a spurious read');
    default: break;
  }
  if (crankDqExcludedBy(c.dqKinds, 'temperature').length) return none('not at a temperature that is not a measurement here');
  if (c.tempC == null || !Number.isFinite(c.tempC)) return none('not without a temperature');
  return { tempC: c.tempC, why: null };
}
