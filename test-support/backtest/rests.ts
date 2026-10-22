/**
 * The rests of a fixture, cut by the APP's own code (plan B1.2).
 *
 * ⚠️ NO REIMPLEMENTATION. restsOf calls src/domain/restReadings.ts parkedPeriods (the cut) and buildRests
 * (what the phone shows for each rest) on the fixture's kept rows. A harness that re-derived the rests
 * would only validate itself; this one validates the app, and harnessCore.test.ts pins the result against
 * the independently built Python dataset (analysis2/dataset: 103 rests on 733a, 71 in the primary set).
 *
 * ⚠️ ONE CLOCK: THE TRUE CLOCK. Samples, board readings (last_ocv_epoch_true_s), ocv_readings
 * (epoch_true_s) and reads (read_at, the phone's clock) are all on true UTC here. A phone held board-clock
 * stamps for samples and readings, which agree with each other inside 733a's 261 s shift window, so every
 * relative timing is the same; only the 10-18 shift window moves, by 261 s, as one block.
 *
 * Added to each rest (the dataset's definitions, analysis2/dataset/README.md):
 * - engineStopS: the rest's first row when the log shows the engine stopping there (parkedPeriods'
 *   engineOff), else null;
 * - stopGapS: seconds from the last engine row (V >= 13.2) to that first row - the uncertainty on the stop;
 * - flags.engineStopKnown: engineStopS set and stopGapS <= 30;
 * - flags.clockOk: no row in the rest from the early-firmware era, a multi-stream window or an unreliable
 *   clock, and no interleaved (dropped) row inside its span;
 * - flags.tempOk: no kept row whose temperature is excluded (plan 4.2 'temperature' purpose);
 * - flags.primary = engineStopKnown && clockOk (the dataset's primary_set).
 */
import { buildRests, parkedPeriods, type BoardOcv, type BoardRead, type Rest, type RestLogRow, type StoredOcv } from '../../src/domain/restReadings';
import { MIN_PLAUSIBLE_VOLTS } from '../../src/domain/plausibility';
import { CHARGING_VOLTS } from '../../src/device/contract';
import { excludedFor } from './exclusions';
import { STOP_MAX_UNCERTAINTY_S, type TruthRest, type TruthRow } from './truth';
import { DQ_BITS, type Fixture, type FixtureEstimatorRow, type FixtureOcvReading, type FixtureSample } from './types';
import { NOT_KEPT } from './bbfxCodec';

/**
 * One logged row as the phone held it (RestLogRow: temp_c is the LOGGED value, stuck or not, because
 * the app's own detectors must see it), plus the fixture's measured-only temperature and dq bits.
 */
export interface HarnessRow extends RestLogRow, TruthRow {
  soc: number | null;
}

export function toHarnessRow(s: FixtureSample): HarnessRow {
  return {
    epoch_s: s.epoch_s,
    volts: s.volts as number,
    amps: s.amps == null ? NaN : s.amps,
    temp_c: s.temp_raw,
    tempValidC: s.temp_c,
    dq: s.dq,
    soc: s.soc,
  };
}

const rowCache = new WeakMap<Fixture, HarnessRow[]>();

/** The kept rows with a voltage (a row with no voltage is no reading at all), ascending, true clock. */
export function harnessRows(fx: Fixture): HarnessRow[] {
  let rows = rowCache.get(fx);
  if (!rows) {
    rows = fx.samples
      .filter((s) => (s.dq & NOT_KEPT) === 0 && s.volts != null && Number.isFinite(s.volts))
      .map(toHarnessRow)
      .sort((a, b) => a.epoch_s - b.epoch_s);
    rowCache.set(fx, rows);
  }
  return rows;
}

/**
 * The board's published readings, once each: DB.listBoardOcv's grouping by (last_ocv_epoch,
 * ocv_method), taking the first read of each group, on the true clock. Newest first, as the DB returns.
 */
export function boardOcvOf(estimator: readonly FixtureEstimatorRow[]): BoardOcv[] {
  const seen = new Map<string, BoardOcv>();
  const byRead = [...estimator].sort((a, b) => a.read_at - b.read_at);
  for (const r of byRead) {
    if (!(r.last_ocv_epoch != null && r.last_ocv_epoch > 0) || r.last_ocv_volts == null) continue;
    const k = `${r.last_ocv_epoch}:${r.ocv_method ?? 'null'}`;
    if (seen.has(k)) continue;
    seen.set(k, {
      epoch_s: r.last_ocv_epoch_true_s ?? r.last_ocv_epoch,
      method: r.ocv_method ?? null,
      volts: r.last_ocv_volts,
      temp_c: r.last_ocv_temp_c ?? null,
      rested_s: r.last_ocv_rested_s ?? 0,
      v0: r.ocv_v0 ?? null, v1: r.ocv_v1 ?? null, v2: r.ocv_v2 ?? null,
      extrapolated: r.ocv_extrapolated ?? null,
    });
  }
  return [...seen.values()].sort((a, b) => b.epoch_s - a.epoch_s);
}

/** DB.listBoardOcvReads: what the board held at each read, grouped by (reboots, last_ocv_epoch). */
export function boardReadsOf(estimator: readonly FixtureEstimatorRow[]): BoardRead[] {
  const g = new Map<string, BoardRead>();
  for (const r of estimator) {
    const ocvEpoch = r.last_ocv_epoch && r.last_ocv_epoch > 0 ? (r.last_ocv_epoch_true_s ?? r.last_ocv_epoch) : 0;
    const k = `${r.reboots ?? 'null'}:${r.last_ocv_epoch ?? 0}`;
    const cur = g.get(k);
    if (!cur) g.set(k, { reboots: r.reboots ?? null, ocv_epoch: ocvEpoch, first_read: r.read_at, last_read: r.read_at });
    else { cur.first_read = Math.min(cur.first_read, r.read_at); cur.last_read = Math.max(cur.last_read, r.read_at); }
  }
  return [...g.values()];
}

/** ocv_readings rows as StoredOcv, on the true clock. */
export function storedOcvOf(rows: readonly FixtureOcvReading[]): StoredOcv[] {
  return rows.map((r) => ({ epoch_s: r.epoch_true_s, volts: r.volts, temp_c: r.temp_c ?? null, rested_s: r.rested_s }));
}

export interface RestFlags { engineStopKnown: boolean; clockOk: boolean; tempOk: boolean; primary: boolean }

export interface HarnessRest extends TruthRest {
  /** `<device>-<start epoch>`, the dataset's id. */
  id: string;
  device: string;
  /** 0-based position among the fixture's parked periods: the dataset's #idx on the same pull. */
  idx: number;
  startS: number;
  /** The rest's last row. */
  endS: number;
  rows: HarnessRow[];
  /** buildRests' entry for this period (what the phone shows), or null when it had nothing to say. */
  rest: Rest | null;
  flags: RestFlags;
}

const CLOCK_BAD = DQ_BITS.EARLY_FW_ERA | DQ_BITS.MULTISTREAM_WINDOW | DQ_BITS.CLOCK_UNRELIABLE;

const restCache = new WeakMap<Fixture, HarnessRest[]>();

/** Every parked period of the fixture, oldest first, with buildRests' view of it and the flags above. */
export function restsOf(fx: Fixture): HarnessRest[] {
  const hit = restCache.get(fx);
  if (hit) return hit;
  const rows = harnessRows(fx);
  const periods = parkedPeriods(rows);
  const built = buildRests({
    log: rows,
    board: boardOcvOf(fx.estimator),
    stored: storedOcvOf(fx.ocvReadings),
    reads: boardReadsOf(fx.estimator),
  });
  const byId = new Map(built.filter((r) => r.hasLog).map((r) => [r.id, r]));
  // parkedPeriods' own notion of a usable row, to find the engine row before each period.
  const usable = rows.filter((r) => Number.isFinite(r.epoch_s) && Number.isFinite(r.volts) && r.volts >= MIN_PLAUSIBLE_VOLTS);
  const interleavedTimes = fx.samples.filter((s) => (s.dq & DQ_BITS.INTERLEAVED) !== 0).map((s) => s.epoch_s).sort((a, b) => a - b);
  const lowerBound = (xs: readonly number[], t: number) => {
    let lo = 0;
    let hi = xs.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m] < t) lo = m + 1; else hi = m; }
    return lo;
  };
  const usableTimes = usable.map((r) => r.epoch_s);
  const out: HarnessRest[] = periods.map((p, i) => {
    const prows = p.rows as HarnessRow[];
    const startS = p.startS;
    const endS = prows[prows.length - 1].epoch_s;
    let stopGapS: number | null = null;
    if (p.engineOff) {
      const j = lowerBound(usableTimes, startS) - 1;
      if (j >= 0 && usable[j].volts >= CHARGING_VOLTS) stopGapS = startS - usable[j].epoch_s;
    }
    const engineStopS = p.engineOff ? startS : null;
    const engineStopKnown = engineStopS != null && stopGapS != null && stopGapS <= STOP_MAX_UNCERTAINTY_S;
    const k = lowerBound(interleavedTimes, startS);
    const interleavedInside = k < interleavedTimes.length && interleavedTimes[k] <= endS;
    const clockOk = !interleavedInside && !prows.some((r) => (r.dq & CLOCK_BAD) !== 0);
    const tempOk = !prows.some((r) => excludedFor(r.dq, 'temperature'));
    return {
      id: `${fx.header.device}-${startS}`,
      device: fx.header.device,
      idx: i,
      startS, endS,
      engineStopS, stopGapS,
      endedByEngine: p.endedByEngine,
      rows: prows,
      rest: byId.get(String(startS)) ?? null,
      flags: { engineStopKnown, clockOk, tempOk, primary: engineStopKnown && clockOk },
    };
  });
  restCache.set(fx, out);
  return out;
}

/** The primary-set rests whose log reaches engine stop + `hours` (plan B2.1's scored sets). */
export function primaryRestsReaching(fx: Fixture, hours: number): HarnessRest[] {
  return restsOf(fx).filter((r) => r.flags.primary && r.engineStopS != null && r.endS >= r.engineStopS + hours * 3600);
}

/**
 * May this fixture's figures be scored for accuracy? No for a CLOCK_UNRELIABLE fixture (7402): its sample
 * times disagree with its own board readings by -100 to +168 mV (dataset fault 7), so it serves refusal and
 * cross-board checks only (plan B1.2 refusals).
 */
export function clockReliable(fx: Fixture): boolean {
  return (fx.header.dq_counts.CLOCK_UNRELIABLE ?? 0) === 0;
}
