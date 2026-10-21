/**
 * A lagged board temperature: the board's own temperature passed through a
 * first-order low-pass with a 3-hour time constant, shown BESIDE the board
 * temperature as an estimate of how warm the battery itself might be (plan
 * 2026-10-20, package B3.5, TEM-9; decision D50).
 *
 * ⚠️ IT IS NOT A MEASUREMENT OF THE BATTERY, AND NOTHING MAY USE IT AS ONE.
 * The board's sensor sits in engine-bay air, which heats within minutes of a
 * drive (+16 °C median over 18 min after engine-off on 733a) while ~15 kg of
 * lead and acid follows over hours. Nobody has ever put a probe on 733a's case,
 * so this number has never been compared with the quantity it stands for. D50:
 * side by side only - never the input of a headline figure, an alert trigger or
 * a qualifier - until a case probe shows an RMS error under 3 °C over 20 or more
 * pairs (docs/DATA_REVIEW_2026-10-20.md section 8). __tests__/batteryTemp.test.ts
 * lets only the named side-by-side consumers import this file (an allow-list),
 * checks that no headline, alert, qualifier or normalisation module reaches it
 * through the import graph, and scans every string and JSX text in this file
 * and in every file that reaches it through imports (direct or not) for a claim
 * that the value is a battery temperature.
 *
 * WHERE τ = 3 h COMES FROM (an in-sample data fit, labelled as such; C35).
 * Over the 65 post-0.29 733a cranks with a measured temperature (#14-#78),
 * ln R = a + b·T (+ d·days), scored leave-one-day-out (same-day cranks are
 * correlated): board at the crank 1.91 %, low-pass τ 2-3 h 1.55-1.59 %,
 * overnight minimum 2.26-2.59 % (plan B3.5; artifacts/plan/tem/battemp.py).
 * Because τ was picked by the score that validates it, the test re-scores it
 * NESTED (the τ grid search inside each fold) and on a time split (choose on
 * the cranks before 10-08, score after); both are pinned there as evidence,
 * including the one split where the lag does WORSE than the board.
 *
 * WHAT IT ASSUMES. An engine-bay battery next to the board. τ probably scales
 * with battery mass, roughly (Ah/50)^(1/3); that is a hypothesis and is NOT
 * applied - one τ for every battery, stated as 733a's.
 *
 * ⚠️ A TEMPERATURE THE VALIDITY LAYER REFUSES IS NEVER FED IN, AND NEVER
 * BRIDGED. A row excluded for 'temperature' (any live data-quality annotation
 * whose DQ_POLICY lists that purpose: TEMP_FROZEN, TEMP_INVALID, BOOT_BURST,
 * TEMP_ABSENT, TEMP_STUCK_REPORTED, INTERLEAVED, BENCH) ends the filter's
 * segment, and the estimate is null until LAG_MIN_HISTORY_S of contiguous valid
 * history has built up again. Nothing is substituted: no 25 °C, no last good
 * value, no board reading. A row under CLOCK_UNRELIABLE is refused the same way
 * (LAG_TIME_REFUSAL_KINDS): the filter integrates the time between rows, and
 * those rows' times are known to be wrong.
 *
 * Pure: no database, no clock.
 */
import { boardEpoch, DQ_POLICY, isDqKind, type DqAnnotation, type DqKind } from './dataQuality';
import * as frozenTemp from './frozenTemp';

/** The filter's time constant, s (3 h). A data fit on one car (header). */
export const BATTERY_TAU_S = 10800;
/** Contiguous valid history needed before the estimate is shown: 2τ (86 % of a step). */
export const LAG_MIN_HISTORY_S = 2 * BATTERY_TAU_S;
/** A gap between valid rows longer than this restarts the filter (6 h). */
export const LAG_RESTART_GAP_S = 21600;
/**
 * The newest valid row may be at most this old at the moment asked about, s.
 * Past it the estimate is null rather than held: the log has stopped, and a
 * held value is a guess about time nobody logged. 1800 s is the derivation's
 * own look-up rule (battemp.py `at()`); BUILD ADDITION, a tightening (B3.5
 * deviations).
 */
export const LAG_MAX_HOLD_S = 1800;
/**
 * Board and lagged estimate within this many °C: "thermally settled". It
 * separates restarts (board − lag median +6.7 °C, cranks under 2 h after a
 * stop) from soaked starts (median −0.3 °C, 6 h or more) on 733a - but not
 * cleanly: only 12 of 16 soaked starts are within it (75 %, UNDER the plan's
 * 80 % acceptance bar; the four are afternoon starts with the board at 39-45 °C
 * and the lag at 32-38 °C). Kept at 5, not widened to pass; recorded in
 * OPEN_WORK.md E4 for a decision. Display and export only.
 */
export const SETTLED_GAP_C = 5;

/**
 * What the value is called wherever it is shown. ⚠️ Never "battery
 * temperature": it is a lagged board reading, an estimate, never measured at
 * the battery (D50).
 */
export const LAG_TEMP_LABEL = 'Board temperature lagged 3 h (estimate, unvalidated)';
export const LAG_TEMP_CAPTION =
  'Engine-bay air at the monitor, smoothed over about 3 hours as a rough guide to how warm the battery itself may be. '
  + 'Not measured at the battery, and never used for a headline figure, an alert or a grade.';

/**
 * Kinds that refuse a row for the filter although their policy does not list
 * 'temperature', because the filter's step depends on the time between rows.
 * CLOCK_UNRELIABLE (purposes 'time', 'ocv', 'charge'; 7402's car period, whose
 * sample times are not reliable) has no correction, so a dt taken across those
 * rows is not the elapsed time. A tightening (B3.5 review). CLOCK_SHIFTED also
 * excludes 'time' but is NOT here: it is a constant, known offset, so INSIDE its
 * window every dt on the board clock the rows are on is exact, and a moment on
 * the phone's clock is moved onto it through boardEpoch. ACROSS either edge of
 * the window the board clock jumped by offset_s, so the dt there is wrong (261 s
 * on 733a: the row past the edge would get about 1 − e^(−261/τ) ≈ 2.4 % of
 * (T − y) too much or too little weight at τ = 3 h). The filter restarts
 * its segment at each CLOCK_SHIFTED edge instead of stepping across it (a
 * tightening, B3.5 review round 2; no 733a number moves, because both of its
 * edges already fall under refusals - BOOT_BURST/INTERLEAVED at 1792291943 and
 * the open TEMP_FROZEN at 1792340574). INTERLEAVED already excludes 'temperature'.
 */
export const LAG_TIME_REFUSAL_KINDS: readonly DqKind[] = ['CLOCK_UNRELIABLE'];

/** One logged row: the samples table's own shape (src/db SampleRow) is enough. */
export interface LagRow {
  epoch_s: number;
  temp_c: number | null;
  /** Used only by the frozen-run rules of the validity layer (engine time); null is fine. */
  volts?: number | null;
}

/**
 * An extra per-row verdict, true = the row's temperature is a measurement.
 * It is AND-ed with the built-in layer, never instead of it: a caller can only
 * refuse more.
 */
export type RowTempValidity = (rows: readonly LagRow[]) => readonly boolean[];

export interface LagOpts {
  /** Annotations of other devices are ignored when this is given; without it, every annotation counts (stricter). */
  deviceId?: string;
  /** Override τ (tests and the τ grid only). The history rule follows: max(LAG_MIN_HISTORY_S, 2·tauS). */
  tauS?: number;
  /** An extra validity verdict (AND-ed; see RowTempValidity). */
  extraValidity?: RowTempValidity;
}

export type LagRefusal =
  /** No valid row at or before the moment. */
  | 'no-rows'
  /** The moment itself is under an annotation excluding 'temperature', or under one of LAG_TIME_REFUSAL_KINDS. */
  | 'excluded'
  /** The newest row with a temperature at or before the moment is refused by the validity layer. */
  | 'invalid-row'
  /** The newest valid row is more than LAG_MAX_HOLD_S before the moment. */
  | 'stale'
  /** Less than LAG_MIN_HISTORY_S of contiguous valid history. */
  | 'history';

export type LagResult =
  | { tempC: number; segmentStartS: number; lastRowS: number; refusal: null }
  | { tempC: null; refusal: LagRefusal };

/* ------------------------------------------------------------------------ *
 * Validity
 * ------------------------------------------------------------------------ */

type B16MarkRowValidity = (
  rows: readonly { epoch_s: number; temp_c: number | null; volts: number }[],
  anns?: readonly DqAnnotation[],
  deviceId?: string,
) => { tempValid: boolean }[];

/**
 * ⚠️ B1.6 SEAM. B1.6 (temperature validity: the frozen-run detector, "never
 * assume 25 °C") adds `markRowValidity(rows, anns, deviceId)` to
 * src/domain/frozenTemp.ts: a row is refused inside a run of one logged value
 * that qualifies under the engine rule (2 h with 10 min of engine) or the
 * parked rule (3 h in any state), as well as under the annotations. When B3.5
 * was built B1.6 was not yet merged, so this looks the export up at run time:
 * the moment B1.6 lands, its verdict is AND-ed in with no edit here.
 * `B16_SEAM_ACTIVE` says which state this checkout is in, and the test checks
 * that a 4 h flat run is refused whenever it is true. Until then the layer is
 * the B1.3 annotation store alone (its seeded 733a TEMP_FROZEN interval and
 * whatever the detectors wrote), plus any `extraValidity` the caller passes.
 * Once B1.6 is merged, this lookup may be replaced by a plain import.
 */
const b16MarkRowValidity: B16MarkRowValidity | null = (() => {
  const f = (frozenTemp as unknown as { markRowValidity?: unknown }).markRowValidity;
  return typeof f === 'function' ? (f as B16MarkRowValidity) : null;
})();

/** True when B1.6's markRowValidity is present on this checkout and applied by rowTempValidity. */
export const B16_SEAM_ACTIVE = b16MarkRowValidity != null;

const finite = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * Disjoint, sorted [from, to] (inclusive; to may be Infinity) of the live
 * annotations that refuse a row for the filter: every kind excluding
 * 'temperature', and LAG_TIME_REFUSAL_KINDS.
 */
function temperatureExclusions(anns: readonly DqAnnotation[], deviceId?: string): [number, number][] {
  const iv = anns
    .filter((a) => a.retracted_at == null && isDqKind(a.kind) && (deviceId == null || a.device_id === deviceId)
      && (DQ_POLICY[a.kind].purposes.includes('temperature') || LAG_TIME_REFUSAL_KINDS.includes(a.kind)) && finite(a.from_s))
    .map((a): [number, number] => [a.from_s, a.to_s == null ? Infinity : a.to_s])
    .sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const [lo, hi] of iv) {
    const last = out[out.length - 1];
    if (last && lo <= last[1]) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  return out;
}

/**
 * Sorted [from, to] (inclusive; to may be Infinity) of the live CLOCK_SHIFTED
 * windows. Rows on opposite sides of an edge are on clocks offset_s apart, so
 * the filter restarts there (see LAG_TIME_REFUSAL_KINDS).
 */
function clockShiftWindows(anns: readonly DqAnnotation[], deviceId?: string): [number, number][] {
  return anns
    .filter((a) => a.retracted_at == null && a.kind === 'CLOCK_SHIFTED' && (deviceId == null || a.device_id === deviceId) && finite(a.from_s))
    .map((a): [number, number] => [a.from_s, a.to_s == null ? Infinity : a.to_s])
    .sort((x, y) => x[0] - y[0]);
}

/**
 * Index of the LATEST-STARTING CLOCK_SHIFTED window containing t, or -1 (outside every window). The windows are
 * sorted by start, so that is the last one containing t. ⚠️ NESTED WINDOWS (B5.3, from the B3.5 review): a window
 * inside another carries its own offset, and dataQuality.trueEpoch reads a moment through the latest-starting
 * window that contains it. Taking the first (outer) window here kept the filter running across the inner window's
 * edges, where the clock jumped; now each inner edge restarts the segment too (for NESTED windows a tightening: more
 * restarts, never fewer). For PARTIALLY OVERLAPPING windows (A = [0, 100], B = [50, 150]) the rule moves the restart
 * from t = 100 to t = 50: the same number of restarts, each segment on the offset trueEpoch uses, but the filter now
 * runs across A's end at t = 100. Restarting at every window edge would be strictly tighter for any layout; it was
 * not built because the real data holds one CLOCK_SHIFTED window (B5.3 review round 1 note).
 */
export function shiftWindowOf(ws: readonly [number, number][], t: number): number {
  let k = -1;
  for (let i = 0; i < ws.length; i++) if (t >= ws[i][0] && t <= ws[i][1]) k = i;
  return k;
}

function inExclusions(ex: readonly [number, number][], t: number): boolean {
  // Binary search for the last interval starting at or before t.
  let lo = 0;
  let hi = ex.length - 1;
  let k = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ex[mid][0] <= t) { k = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return k >= 0 && t <= ex[k][1];
}

/**
 * Per row (in the order given): is its temperature a measurement the filter may
 * take? False when the temperature is null or not finite, when a live
 * annotation excluding 'temperature' (or one of LAG_TIME_REFUSAL_KINDS) covers
 * it, when B1.6's frozen-run verdict
 * refuses it (B16_SEAM_ACTIVE), or when `extra` refuses it.
 */
export function rowTempValidity(
  rows: readonly LagRow[], anns: readonly DqAnnotation[] = [], deviceId?: string, extra?: RowTempValidity,
): boolean[] {
  const ex = temperatureExclusions(anns, deviceId);
  const out = rows.map((r) => finite(r.temp_c) && finite(r.epoch_s) && !inExclusions(ex, r.epoch_s));
  if (b16MarkRowValidity) {
    const marked = b16MarkRowValidity(
      rows.map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: finite(r.volts) ? r.volts : NaN })), anns, deviceId,
    );
    for (let i = 0; i < out.length; i++) if (!marked[i]?.tempValid) out[i] = false;
  }
  if (extra) {
    const v = extra(rows);
    for (let i = 0; i < out.length; i++) if (v[i] !== true) out[i] = false;
  }
  return out;
}

/* ------------------------------------------------------------------------ *
 * The filter
 * ------------------------------------------------------------------------ */

export interface LagPoint {
  epoch_s: number;
  /** The filter state after this row, or null (refused, no segment yet, or not yet LAG_MIN_HISTORY_S of history). */
  lagC: number | null;
  /**
   * 'fed': the row's temperature went into the filter; 'refused': the validity
   * layer refused it and the segment ended; 'skipped': no reading and no
   * refusal (a lone missing read), the state is carried unchanged.
   */
  kind: 'fed' | 'refused' | 'skipped';
  /** Start of the contiguous valid segment the state belongs to; null when there is none. */
  segmentStartS: number | null;
  /** The newest fed row of that segment; null when there is none. */
  lastFedS: number | null;
}

const tauOf = (o: LagOpts) => {
  const tau = o.tauS ?? BATTERY_TAU_S;
  if (!(tau > 0 && Number.isFinite(tau))) throw new RangeError(`lag tau ${tau} s is not a positive number`);
  return tau;
};

/**
 * The lagged temperature after every row, oldest first (rows with no finite
 * epoch are dropped; the input is not modified).
 *
 * The exact first-order step for an irregular sample interval:
 *   y ← y + (1 − e^(−dt/τ)) · (T − y)
 * with y = T at the first row of a segment. A segment ends at a refused row
 * (its temperature is not fed in and the filter is NOT carried across it) and
 * at a gap of more than LAG_RESTART_GAP_S between valid rows, and at an edge of
 * a CLOCK_SHIFTED window (the clock jumped there). A row with no
 * temperature and no refusal (a lone missing read) is skipped: it carries no
 * reading, and a run of them 30 min or longer is TEMP_ABSENT, which refuses.
 */
export function lagTempSeries(rows: readonly LagRow[], anns: readonly DqAnnotation[] = [], opts: LagOpts = {}): LagPoint[] {
  const tau = tauOf(opts);
  const minHist = Math.max(LAG_MIN_HISTORY_S, 2 * tau);
  const xs = rows.filter((r) => finite(r.epoch_s)).slice().sort((a, b) => a.epoch_s - b.epoch_s);
  const valid = rowTempValidity(xs, anns, opts.deviceId, opts.extraValidity);
  const ex = temperatureExclusions(anns, opts.deviceId);
  const shifts = clockShiftWindows(anns, opts.deviceId);
  const out: LagPoint[] = [];
  let y: number | null = null;
  let seg: number | null = null;
  let lastFed: number | null = null;
  let lastFedShift = -1;
  const shown = () => (y != null && seg != null && lastFed != null && lastFed - seg >= minHist ? y : null);
  for (let i = 0; i < xs.length; i++) {
    const r = xs[i];
    if (!valid[i]) {
      // A refusal: the reading was there and the layer refused it, or the row
      // sits under a temperature exclusion even with no reading. Otherwise a
      // lone missing read: skipped, state carried.
      if (finite(r.temp_c) || inExclusions(ex, r.epoch_s)) {
        y = null;
        seg = null;
        lastFed = null;
        out.push({ epoch_s: r.epoch_s, lagC: null, kind: 'refused', segmentStartS: null, lastFedS: null });
      } else {
        out.push({ epoch_s: r.epoch_s, lagC: shown(), kind: 'skipped', segmentStartS: seg, lastFedS: lastFed });
      }
      continue;
    }
    const T = r.temp_c as number;
    const shift = shifts.length ? shiftWindowOf(shifts, r.epoch_s) : -1;
    if (y == null || lastFed == null || r.epoch_s - lastFed > LAG_RESTART_GAP_S || shift !== lastFedShift) {
      y = T;
      seg = r.epoch_s;
    } else {
      const a = Math.exp(-(r.epoch_s - lastFed) / tau);
      y = a * y + (1 - a) * T;
    }
    lastFed = r.epoch_s;
    lastFedShift = shift;
    out.push({ epoch_s: r.epoch_s, lagC: shown(), kind: 'fed', segmentStartS: seg, lastFedS: lastFed });
  }
  return out;
}

/**
 * The lagged temperature at `atS` from a series built by lagTempSeries (so many
 * moments can be read from one pass), with the reason when it is refused.
 * `anns` and `opts.deviceId` must be the ones the series was built with.
 */
export function lagFromSeries(series: readonly LagPoint[], atS: number, anns: readonly DqAnnotation[] = [], opts: LagOpts = {}): LagResult {
  if (!finite(atS)) return { tempC: null, refusal: 'no-rows' };
  if (inExclusions(temperatureExclusions(anns, opts.deviceId), atS)) return { tempC: null, refusal: 'excluded' };
  // The newest point at or before atS.
  let lo = 0;
  let hi = series.length - 1;
  let k = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].epoch_s <= atS) { k = mid; lo = mid + 1; } else hi = mid - 1;
  }
  // Skipped rows with no segment say nothing: walk back to the row that set the state.
  while (k >= 0 && series[k].kind === 'skipped' && series[k].segmentStartS == null) k--;
  if (k < 0) return { tempC: null, refusal: 'no-rows' };
  const p = series[k];
  if (p.kind === 'refused') return { tempC: null, refusal: 'invalid-row' };
  const lastRowS = p.lastFedS as number;
  if (atS - lastRowS > LAG_MAX_HOLD_S) return { tempC: null, refusal: 'stale' };
  if (p.lagC == null) return { tempC: null, refusal: 'history' };
  return { tempC: p.lagC, segmentStartS: p.segmentStartS as number, lastRowS, refusal: null };
}

/**
 * The lagged board temperature at `atS` (°C), or null: no valid history, less
 * than LAG_MIN_HISTORY_S of it, the newest valid row more than LAG_MAX_HOLD_S
 * old, or the moment or the row before it refused by the validity layer. Never
 * a substituted value.
 *
 * WHAT IS CAUSAL AND WHAT IS NOT. The filter state at a row depends only on the
 * rows at or before it. The validity layer, though, judges EVERY row the caller
 * passes, later ones included: a frozen run is recognised over its whole length
 * (B1.6's markRowValidity, like the app's own tempValidAt reading the log 24 h
 * either side), so the first hours of a freeze are refused here exactly as they
 * are in a lagTempSeries of the same rows. Rows after `atS` can therefore only
 * refuse the moment, never move a value. (Cutting the rows at `atS` first, as
 * the first build did, fed the first 2-3 h of a freeze into the value; B3.5
 * review round 2.)
 *
 * ⚠️ ONE CALL SORTS AND VALIDATES THE WHOLE LOG (measured in node under jest on
 * 733a's 87,433 rows: about 50 ms with the annotation layer alone, and
 * 216-270 ms with B1.6's frozen-run layer active, two measurements in B3.5
 * review round 2 - several times that on a phone). For many moments - every crank
 * of a battery (B3.3's method row, B4.2's crank column, B4.5's export) - build
 * one lagTempSeries and read each moment with lagFromSeries. lagTempAt is that,
 * for one moment, so the answers are identical by construction (and tested,
 * including a verdict that depends on later rows).
 */
export function lagTempAt(rows: readonly LagRow[], atS: number, anns: readonly DqAnnotation[] = [], opts: LagOpts = {}): number | null {
  return lagTempDetail(rows, atS, anns, opts).tempC;
}

/** lagTempAt with the reason for a refusal (same cost note as lagTempAt). */
export function lagTempDetail(rows: readonly LagRow[], atS: number, anns: readonly DqAnnotation[] = [], opts: LagOpts = {}): LagResult {
  if (!finite(atS)) return { tempC: null, refusal: 'no-rows' };
  // Validate on every row given, then read the moment (see lagTempAt: never cut the rows at atS first).
  return lagFromSeries(lagTempSeries(rows, anns, opts), atS, anns, opts);
}

/**
 * |board − lag| ≤ SETTLED_GAP_C: the engine bay and the lagged estimate agree,
 * so the car has probably been parked long enough for the battery to be near
 * the board's temperature. Null when either is unknown - never true by default.
 * A label for display and export only (D50): not a gate on any figure.
 */
export function thermallySettled(boardC: number | null | undefined, lagC: number | null | undefined): boolean | null {
  if (!finite(boardC) || !finite(lagC)) return null;
  return Math.abs(boardC - lagC) <= SETTLED_GAP_C;
}

/* ------------------------------------------------------------------------ *
 * The probe check (D50): the lagged estimate against hand-taken case readings
 * ------------------------------------------------------------------------ */

/** D50: the estimate is judged on at least this many case readings... */
export const PROBE_MIN_PAIRS = 20;
/** ...and must come within this RMS error of them, °C. */
export const PROBE_MAX_RMS_C = 3;
/**
 * ...with at least this many hot restarts (board more than SETTLED_GAP_C above
 * the estimate) and this many settled readings among them, so a set taken all
 * on soaked mornings - where board, estimate and case agree anyway - cannot
 * pass (data review section 8: "≥ 5 hot restarts and ≥ 5 cold starts").
 */
export const PROBE_MIN_EACH_CLASS = 5;

/** A hand-taken battery-case reading (src/db TempReference; epoch on the phone's clock). */
export interface CaseReading { device_id: string; epoch_s: number; case_c: number; method?: string | null }

export interface ReferencePair {
  /** The reading's moment on the samples' (board) clock. */
  atS: number;
  caseC: number;
  lagC: number;
  /** The newest valid board reading within LAG_MAX_HOLD_S before the moment, or null. */
  boardC: number | null;
  settled: boolean | null;
  method: string | null;
}

export interface ReferenceCheck {
  pairs: ReferencePair[];
  /** Readings with no estimate at their moment (refused, no history, stale), by reason. */
  refused: Partial<Record<LagRefusal, number>>;
  /** RMS and mean of (estimate − case), °C; null with no pairs. */
  rmsC: number | null;
  biasC: number | null;
  /** RMS of (board − case) on the pairs that have a board reading: what the estimate must beat to be worth showing. */
  boardRmsC: number | null;
  hotRestarts: number;
  settled: number;
  /**
   * PROBE_MIN_PAIRS or more pairs, RMS under PROBE_MAX_RMS_C, and
   * PROBE_MIN_EACH_CLASS of each class. ⚠️ Informational only: meeting it
   * changes nothing in the app. D50 lifts "side by side only" by a decision
   * recorded in OPEN_WORK.md and a code change that cites this result, never
   * automatically.
   */
  meetsD50Bar: boolean;
}

/**
 * Score the lagged estimate against hand-taken battery-case readings (the
 * temp_references table, entered on Diagnostics, B4.3). Each reading is moved
 * onto the samples' clock through any CLOCK_SHIFTED annotation (boardEpoch),
 * and paired with the estimate at that moment from the same validity layer as
 * everything else; a reading with no estimate is counted as refused, never
 * paired with a substitute.
 *
 * `opts.deviceId` is REQUIRED: the rows are one board's, so only that board's
 * readings may be paired with them, and only through that board's clock
 * shifts. Without it nothing is paired and meetsD50Bar is false - two boards'
 * readings must never add up to the 20 pairs D50 asks for.
 */
export function checkAgainstReferences(
  rows: readonly LagRow[], refs: readonly CaseReading[], anns: readonly DqAnnotation[], opts: LagOpts & { deviceId: string },
): ReferenceCheck {
  const deviceId = opts?.deviceId;
  if (typeof deviceId !== 'string' || deviceId === '') {
    return { pairs: [], refused: {}, rmsC: null, biasC: null, boardRmsC: null, hotRestarts: 0, settled: 0, meetsD50Bar: false };
  }
  const series = lagTempSeries(rows, anns, opts);
  const boardSeries = rows.filter((r) => finite(r.epoch_s)).slice().sort((a, b) => a.epoch_s - b.epoch_s);
  const boardValid = rowTempValidity(boardSeries, anns, opts.deviceId, opts.extraValidity);
  const boardAt = (t: number): number | null => {
    for (let i = boardSeries.length - 1; i >= 0; i--) {
      const r = boardSeries[i];
      if (r.epoch_s > t) continue;
      if (t - r.epoch_s > LAG_MAX_HOLD_S) return null;
      if (boardValid[i]) return r.temp_c as number;
    }
    return null;
  };
  const pairs: ReferencePair[] = [];
  const refused: Partial<Record<LagRefusal, number>> = {};
  for (const ref of refs) {
    if (ref.device_id !== deviceId) continue;
    if (!finite(ref.case_c) || !finite(ref.epoch_s)) continue;
    const atS = boardEpoch(anns, deviceId, ref.epoch_s);
    const lag = lagFromSeries(series, atS, anns, opts);
    if (lag.refusal != null) { refused[lag.refusal] = (refused[lag.refusal] ?? 0) + 1; continue; }
    const boardC = boardAt(atS);
    pairs.push({ atS, caseC: ref.case_c, lagC: lag.tempC, boardC, settled: thermallySettled(boardC, lag.tempC), method: ref.method ?? null });
  }
  const rms = (v: number[]) => (v.length ? Math.sqrt(v.reduce((a, x) => a + x * x, 0) / v.length) : null);
  const errs = pairs.map((p) => p.lagC - p.caseC);
  const boardErrs = pairs.filter((p) => p.boardC != null).map((p) => (p.boardC as number) - p.caseC);
  const rmsC = rms(errs);
  const hotRestarts = pairs.filter((p) => p.boardC != null && p.boardC - p.lagC > SETTLED_GAP_C).length;
  const settled = pairs.filter((p) => p.settled === true).length;
  return {
    pairs, refused, rmsC, biasC: errs.length ? errs.reduce((a, x) => a + x, 0) / errs.length : null,
    boardRmsC: rms(boardErrs), hotRestarts, settled,
    meetsD50Bar: pairs.length >= PROBE_MIN_PAIRS && rmsC != null && rmsC < PROBE_MAX_RMS_C
      && hotRestarts >= PROBE_MIN_EACH_CLASS && settled >= PROBE_MIN_EACH_CLASS,
  };
}
