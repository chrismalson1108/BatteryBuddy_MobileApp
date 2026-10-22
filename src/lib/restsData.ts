/**
 * The rests for one board, read from SQLite and built (build 47,
 * domain/restReadings.ts).
 *
 * ⚠️ SEQUENTIAL, ON PURPOSE. One expo-sqlite handle serialises these anyway,
 * and build 43's transaction collision came from overlapping work on that one
 * handle; a Promise.all here buys interleaving and nothing else.
 */
import type { Chemistry } from '../device/contract';
import * as DB from '../db';
import type { DqAnnotation } from '../domain/dataQuality';
import type { TempRow } from '../domain/frozenTemp';
import { buildRests, type Rest } from '../domain/restReadings';
import { chargeCalFromSnapshots } from '../domain/socCharge';
import { tempInvalidAtFor } from './tempHealth';

/**
 * @param sinceEpoch how far back to read the LOG (0 = every raw sample kept,
 * as the Trips tab reads). The board's and phone's readings are always read
 * in full: a rest older than the log still has its board reading.
 */
export async function loadRests(deviceId: string, sinceEpoch = 0): Promise<Rest[]> {
  return (await loadRestsQualified(deviceId, { sinceEpoch })).rests;
}

/** The rests with what the rest screens need to qualify them (plan B4.2). */
export interface QualifiedRests {
  rests: Rest[];
  /**
   * The B1.6 verdict on a temperature logged at a moment: false when it is
   * missing, inside a frozen run of the log, or under a live temperature
   * annotation. A verdict that cannot be reached is false (refused), never true.
   */
  tempValidAt: (epochS: number, tempC: number | null) => boolean;
  /** The same as a tempInvalidAt, for restPointsFrom. */
  tempInvalidAt: (epochS: number, tempC: number | null) => boolean;
  /**
   * Was the voltage calibrated before every reading here? Only when the board
   * reports a calibration that took effect before the oldest reading this
   * phone holds (socCharge.chargeCalFromSnapshots); unknown is false - today's
   * calibration does not calibrate an older reading.
   */
  voltsCalibrated: boolean;
  /** The log as the frozen-run rules read it (the whole log, for judgeRows). */
  tempRows: TempRow[];
  /** The device's live annotations (projection neighbours, current flags). */
  annotations: DqAnnotation[];
}

/**
 * loadRests with every Best qualified when `chemistry` is passed (B3.1
 * `quality`: the chemistry and the voltage calibration), and the verdicts a
 * rest screen passes on - so no screen converts a reading at a temperature
 * nobody judged (plan B4.2; the B3.3 hand-off: impliedSocPct takes a required
 * verdict).
 */
export async function loadRestsQualified(
  deviceId: string, opts: { sinceEpoch?: number; chemistry?: Chemistry | null } = {},
): Promise<QualifiedRests> {
  const log = await DB.listSamples(deviceId, opts.sinceEpoch ?? 0);
  const board = await DB.listBoardOcv(deviceId);
  const stored = await DB.listOcv(deviceId, 0, 2000);
  const reads = await DB.listBoardOcvReads(deviceId);
  const tempRows: TempRow[] = log.map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts }));
  // A reading at a temperature the annotations or the log say was not measured keeps its
  // volts and loses its percentage (plan B1.6; Best.tempValid / pctWithheld).
  let judge: ((epochS: number, tempC: number | null) => boolean) | undefined;
  try { judge = await tempInvalidAtFor(deviceId, tempRows); } catch { judge = undefined; }
  const tempInvalidAt = (e: number, t: number | null): boolean => {
    if (t == null || !Number.isFinite(t) || !judge) return true;
    try { return judge(e, t); } catch { return true; }
  };
  let annotations: DqAnnotation[] = [];
  try { annotations = await DB.listAnnotations(deviceId); } catch { annotations = []; }
  let voltsCalibrated = false;
  if (opts.chemistry !== undefined) {
    try {
      const snaps = await DB.listDeviceCalibration(deviceId);
      const cal = snaps.length ? chargeCalFromSnapshots(snaps, deviceId) : null;
      const oldest = Math.min(
        ...log.slice(0, 1).map((r) => r.epoch_s), ...board.map((b) => b.epoch_s), ...stored.map((s) => s.epoch_s),
      );
      voltsCalibrated = cal?.voltsCalibrated === true && cal.voltsCalibratedAtS != null && Number.isFinite(oldest)
        && cal.voltsCalibratedAtS <= oldest;
    } catch { voltsCalibrated = false; }
  }
  const rests = buildRests({
    // The fail-closed wrapper, not the raw judge (review round 3): when the annotations cannot be read, every
    // Best is refused here too, as the screen's own tempValidAt refuses - never a conversion nobody judged.
    log, board, stored, reads, tempInvalidAt,
    ...(opts.chemistry !== undefined ? { quality: { chemistry: opts.chemistry, voltsCalibrated } } : {}),
  });
  return { rests, tempValidAt: (e, t) => !tempInvalidAt(e, t), tempInvalidAt, voltsCalibrated, tempRows, annotations };
}
