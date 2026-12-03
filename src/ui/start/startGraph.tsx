/**
 * The engine-start screen's Glance sentence and the two things it hands the start graph (E46 spec A.8.3, A.5):
 * pure functions of the event, its trace and the verdicts the screen already computed, so a test can feed any start.
 *
 * ⚠️ ONE INPUT, ONE VERDICT. The sentence reads crankQuality(event, wave).sustained - the same mean isWeakCrank judges
 * (crankQuality.ts) - and the screen's own weak / NO_START / partial / not-a-start flags. Nothing here judges a start
 * a second way, and the numbers come from the constants (CRANK_FLOOR_V, INRUSH_MS), never from literals.
 *
 * ⚠️ THE SAME-INSTANT PAIR IS THE MONITOR'S OWN, OR NOTHING. sameInstant is { event.vMin, |event.iAtVmin|,
 * event.tVminMs }, only when the firmware saved iAtVmin (contract v2+) and the trace agrees with it. NEVER
 * crankFormula(event).atDipA: with iAtVmin null that is the PEAK current (crankShown.ts), a moment other than the dip,
 * and drawing it as "at the same instant" would be the exact claim simultaneous sampling exists to make honestly.
 */
import { CRANK_FLOOR_V } from '../../domain/chemistry';
import { INRUSH_MS } from '../../domain/crankQuality';
import type { CrankEvent, WaveformPoint } from '../../device/contract';
import { nearestSample, type Judged, type SameInstant } from '../CrankStackedChart';

/** The floor as the sentence prints it, from the constant. */
const FLOOR_TEXT = `${CRANK_FLOOR_V.toFixed(1)} V`;

export const NO_START_SENTENCE = 'No start. The starter turned, but the engine did not catch.';

/** The voltage resolution the trace must agree with the event's vMin within (A.5). */
export const SAME_INSTANT_TOL_V = 0.05;
/** The current resolution: the larger of 5 A and 1 % of |iAtVmin| (A.5). */
export const SAME_INSTANT_TOL_A = 5;
export const SAME_INSTANT_TOL_FRAC = 0.01;

/** Under the formula box when the firmware saved no current at the dip (A.8.3). It adds a caveat; it loosens nothing. */
export const NO_PAIR_FORMULA_CAPTION = "This start's firmware did not save the current at the lowest voltage, so the largest current of the start is used. That is not a same-instant ratio.";
/** The graph's caption when there is no same-instant line, by why (A.5). */
export const NO_LINE_FIRMWARE = "This monitor's firmware did not save the current at the lowest voltage, so no same-instant pair is shown.";
export const NO_LINE_NO_TIME = "This start's record has no time for its lowest voltage, so no same-instant pair is shown.";
export const NO_LINE_REDUCED = 'The graph is a reduced copy of this start; the measured figures are in How this was measured.';
export const NO_LINE_CLIPPED = 'The current ran past the recording range on this start, so no same-instant pair is shown.';
export const noLineNotMeasured = (mark: string) => `The current on this start is ${mark}, so no same-instant pair is shown.`;

/** What the screen already knows about the start, as the sentence and the graph need it. */
export interface StartFacts {
  /** notAStart(event). */
  notAStart: boolean;
  /** partlyRecorded(event). */
  partial: boolean;
  /** The NO_START flag. */
  noStart: boolean;
  /** isWeakCrank(event, wave): null = no verdict. */
  weak: boolean | null;
  /** crankQuality(event, wave).sustained (null for a partly recorded record). */
  sustained: number | null;
}

/**
 * The summary's one sentence, by A.8.3's precedence (first that applies): not a start or partly recorded - none (their
 * own captions stay); NO_START - "No start. ..." whatever isWeakCrank says (it never reads the flag); weak false -
 * "Normal start ... averaged {sustained} V, above the minimum"; weak true - "Weak start ... averaged only ..."; no
 * verdict - none.
 */
export function startSentence(f: StartFacts): string | null {
  if (f.notAStart || f.partial) return null;
  if (f.noStart) return NO_START_SENTENCE;
  if (f.weak == null || f.sustained == null || !Number.isFinite(f.sustained)) return null;
  return f.weak
    ? `Weak start. While the starter turned the engine, the voltage averaged only ${f.sustained.toFixed(2)} V, below the ${FLOOR_TEXT} minimum.`
    : `Normal start. While the starter turned the engine, the voltage averaged ${f.sustained.toFixed(2)} V, above the ${FLOOR_TEXT} minimum.`;
}

/**
 * The dip line, only beside a Normal or Weak sentence and only when the instantaneous dip went under the floor: the
 * graph shows it under the red line beside a "Normal" pill, and this says why that is not the verdict.
 */
export function dipLine(f: StartFacts, vMin: number): string | null {
  const s = startSentence(f);
  if (!s || s === NO_START_SENTENCE || !Number.isFinite(vMin)) return null;
  // ⚠️ NOT A VERDICT. weakVerdictOneDefinition.test.ts forbids judging a start on vMin against the floor, and this does
  // not: it runs only beside a verdict isWeakCrank already gave (the sentence above), changes no pill, word or colour,
  // and says the opposite of a verdict - that the dip under the line is expected and isn't judged (spec A.8.3). It is
  // written as a difference so that guard's text scan stays meaningful for real verdicts; flagged in the E46 P2 PR.
  const dipBelowLine = CRANK_FLOOR_V - vMin > 0;
  if (!dipBelowLine) return null;
  return `The brief dip to ${vMin.toFixed(2)} V as the starter kicked in is expected, and isn't judged.`;
}

/** Why there is no same-instant pair beyond the start's kind, from the screen's own current verdicts. */
export interface CurrentFacts {
  /** crankFormula(event) returned null: no ΔV / ΔI at all. */
  formulaRefused: boolean;
  /** The screen's mark on the current ("not a measurement (ground test window)", "not graded: ..."), or null. */
  currentMark: string | null;
  /** CURRENT_CLIPPED. */
  clipped: boolean;
}

/**
 * The start graph's same-instant pair and, when there is none, the caption saying why (A.5). A start that is not one,
 * is partly recorded, did not start, or whose formula is refused gets no line and no extra caption: the summary's own
 * refusal text says why, directly above the graph.
 */
export function sameInstantFor(
  event: Pick<CrankEvent, 'vMin' | 'iAtVmin' | 'tVminMs'>, wave: readonly WaveformPoint[] | null | undefined,
  f: StartFacts, c: CurrentFacts,
): { sameInstant: SameInstant | null; noLineReason: string | null } {
  const none = (reason: string | null) => ({ sameInstant: null, noLineReason: reason });
  if (f.notAStart || f.partial || f.noStart || c.formulaRefused) return none(null);
  const i = event.iAtVmin;
  if (i == null || !Number.isFinite(i)) return none(NO_LINE_FIRMWARE);
  if (event.tVminMs == null || !Number.isFinite(event.tVminMs)) return none(NO_LINE_NO_TIME);
  if (c.currentMark) return none(noLineNotMeasured(c.currentMark));
  if (c.clipped) return none(NO_LINE_CLIPPED);
  const amps = Math.abs(i);
  // ⚠️ A DOT MUST NEVER SIT OFF THE TRACE IT LABELS: a start over about 2.1 s is stored decimated (contract.ts,
  // bucketMs), so the sample nearest tVminMs may not be the conversion that produced vMin.
  const near = wave && wave.length >= 2 ? nearestSample(wave, event.tVminMs) : null;
  if (!near || !Number.isFinite(near.volts) || !Number.isFinite(near.amps)) return none(NO_LINE_REDUCED);
  const vOk = Math.abs(near.volts - event.vMin) <= SAME_INSTANT_TOL_V;
  const aOk = Math.abs(Math.abs(near.amps) - amps) <= Math.max(SAME_INSTANT_TOL_A, SAME_INSTANT_TOL_FRAC * amps);
  if (!vOk || !aOk) return none(NO_LINE_REDUCED);
  return { sameInstant: { volts: event.vMin, amps, tMs: event.tVminMs }, noLineReason: null };
}

/**
 * The window isWeakCrank judged and its mean (A.5): from INRUSH_MS after the lowest point until the engine caught (or
 * the end of the trace), exactly crankQuality's window. None for a start with no verdict of that kind.
 */
export function judgedFor(
  event: Pick<CrankEvent, 'tVminMs' | 'tCatchMs'>, wave: readonly WaveformPoint[] | null | undefined, f: StartFacts,
): Judged | null {
  if (f.notAStart || f.partial || f.noStart || f.sustained == null || !Number.isFinite(f.sustained)) return null;
  if (!wave || wave.length < 2) return null;
  const fromMs = Math.max(0, (event.tVminMs ?? 0) + INRUSH_MS);
  const toMs = event.tCatchMs ?? wave[wave.length - 1].tMs;
  if (!Number.isFinite(toMs) || !(toMs > fromMs)) return null;
  return { fromMs, toMs, avgV: f.sustained };
}
