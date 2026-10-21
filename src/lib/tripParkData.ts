/**
 * What the trip screens need from the board besides the log (plan B4.2,
 * TEM-5 / SOC-8, the B3.4 hand-off): the estimator reads that hold the
 * board's park accumulator, the calibration the offset band is computed from
 * (shunt, zero and its temperature, itc, shunt check, when the calibration
 * was made), the data-quality annotations, and the B1.6 verdict on each
 * logged temperature.
 *
 * ⚠️ EVERY UNKNOWN IS THE WIDE SIDE. No calibration row: unzeroed, the
 * default shunt and its cap. A temperature verdict that cannot be reached
 * refuses the temperature. A read that cannot be listed leaves no read, so
 * the parked draw says "not measured" - never the log's 0.1 A amps.
 */
import * as DB from '../db';
import type { OffsetCal } from '../domain/bands';
import type { DqAnnotation } from '../domain/dataQuality';
import type { TempRow } from '../domain/frozenTemp';
import { chargeCalFromSnapshots } from '../domain/socCharge';
import type { TripParkContext } from '../domain/tripStory';
import { tempInvalidAtFor } from './tempHealth';

export interface TripBoardContext {
  park: TripParkContext;
  cal: OffsetCal;
  /** The B1.6 verdict on a logged temperature (false = not a measurement, or not judged). */
  tempValidAt: (epochS: number, tempC: number | null) => boolean;
  annotations: DqAnnotation[];
}

/** The board's calibration as the offset band takes it, from its Config snapshots (newest wins). */
export function offsetCalFrom(snaps: readonly DB.DeviceCalibrationRow[], deviceId: string): { cal: OffsetCal; calibratedAt: number | null } {
  if (!snaps.length) return { cal: { deviceId }, calibratedAt: null };
  const c = chargeCalFromSnapshots(snaps, deviceId);
  const newest = [...snaps].sort((a, b) => a.read_at - b.read_at)[snaps.length - 1];
  const cal: OffsetCal = {
    deviceId, shuntMicroOhm: c.shuntMicroOhm ?? null, zeroed: c.zeroed === true, zeroTempC: c.zeroTempC ?? null,
    itcCountsPerC: newest.itc_counts_per_c ?? null, shuntVerified: newest.shunt_verified == null ? null : newest.shunt_verified === 1,
  };
  const at = newest.calibrated_at;
  return { cal, calibratedAt: at != null && Number.isFinite(at) && at > 0 ? at : null };
}

export async function tripBoardContext(
  deviceId: string, ratedAh: number | null | undefined, log: readonly TempRow[],
): Promise<TripBoardContext> {
  let reads: DB.EstimatorStateRow[] = [];
  try { reads = await DB.listEstimatorState(deviceId, 0, 100_000); } catch { reads = []; }
  let snaps: DB.DeviceCalibrationRow[] = [];
  try { snaps = await DB.listDeviceCalibration(deviceId); } catch { snaps = []; }
  let annotations: DqAnnotation[] = [];
  try { annotations = await DB.listAnnotations(deviceId); } catch { annotations = []; }
  let judge: ((epochS: number, tempC: number | null) => boolean) | null = null;
  try { judge = await tempInvalidAtFor(deviceId, log); } catch { judge = null; }
  const { cal, calibratedAt } = offsetCalFrom(snaps, deviceId);
  const tempValidAt = (e: number, t: number | null): boolean => {
    if (t == null || !Number.isFinite(t) || !judge) return false;
    try { return !judge(e, t); } catch { return false; }
  };
  return {
    park: { reads, cal, calibratedAt, annotations, ratedAh: ratedAh != null && Number.isFinite(ratedAh) && ratedAh > 0 ? ratedAh : null },
    cal, tempValidAt, annotations,
  };
}
