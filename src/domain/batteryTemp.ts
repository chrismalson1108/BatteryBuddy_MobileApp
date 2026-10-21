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
 * scans the headline, alert and qualifier modules for an import of this file,
 * and scans every string next to the value for a claim that it is measured.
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
 * value, no board reading.
 *
 * Pure: no database, no clock.
 */
import { DQ_POLICY, isDqKind, type DqAnnotation } from './dataQuality';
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
 * stop) from soaked starts (median −0.3 °C, 6 h or more) on 733a.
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
  + 'Not measured at the battery, and not used in any other figure.';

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
  /** The moment itself is under an annotation excluding 'temperature'. */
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

/** Disjoint, sorted [from, to] (inclusive; to may be Infinity) of the live annotations excluding 'temperature'. */
function temperatureExclusions(anns: readonly DqAnnotation[], deviceId?: string): [number, number][] {
  const iv = anns
    .filter((a) => a.retracted_at == null && isDqKind(a.kind) && (deviceId == null || a.device_id === deviceId)
      && DQ_POLICY[a.kind].purposes.includes('temperature') && finite(a.from_s))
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
 * annotation excluding 'temperature' covers it, when B1.6's frozen-run verdict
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
 * at a gap of more than LAG_RESTART_GAP_S between valid rows. A row with no
 * temperature and no refusal (a lone missing read) is skipped: it carries no
 * reading, and a run of them 30 min or longer is TEMP_ABSENT, which refuses.
 */
export function lagTempSeries(rows: readonly LagRow[], anns: readonly DqAnnotation[] = [], opts: LagOpts = {}): LagPoint[] {
  const tau = tauOf(opts);
  const minHist = Math.max(LAG_MIN_HISTORY_S, 2 * tau);
  const xs = rows.filter((r) => finite(r.epoch_s)).slice().sort((a, b) => a.epoch_s - b.epoch_s);
  const valid = rowTempValidity(xs, anns, opts.deviceId, opts.extraValidity);
  const ex = temperatureExclusions(anns, opts.deviceId);
  const out: LagPoint[] = [];
  let y: number | null = null;
  let seg: number | null = null;
  let lastFed: number | null = null;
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
    if (y == null || lastFed == null || r.epoch_s - lastFed > LAG_RESTART_GAP_S) {
      y = T;
      seg = r.epoch_s;
    } else {
      const a = Math.exp(-(r.epoch_s - lastFed) / tau);
      y = a * y + (1 - a) * T;
    }
    lastFed = r.epoch_s;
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
 * a substituted value. Causal: only rows at or before `atS` are used.
 */
export function lagTempAt(rows: readonly LagRow[], atS: number, anns: readonly DqAnnotation[] = [], opts: LagOpts = {}): number | null {
  return lagTempDetail(rows, atS, anns, opts).tempC;
}

/** lagTempAt with the reason for a refusal. */
export function lagTempDetail(rows: readonly LagRow[], atS: number, anns: readonly DqAnnotation[] = [], opts: LagOpts = {}): LagResult {
  if (!finite(atS)) return { tempC: null, refusal: 'no-rows' };
  return lagFromSeries(lagTempSeries(rows.filter((r) => r.epoch_s <= atS), anns, opts), atS, anns, opts);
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
