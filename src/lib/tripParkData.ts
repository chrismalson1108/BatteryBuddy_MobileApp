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
 * refuses the temperature. A read that cannot be listed leaves no read -
 * never the log's 0.1 A amps in its place. (E52: the drive screens show no
 * parked draw any more; the park reads still feed driveEnd.)
 */
import * as DB from '../db';
import type { DqAnnotation } from '../domain/dataQuality';
import type { TempRow } from '../domain/frozenTemp';
import type { TripCal } from '../domain/tripBands';
import type { TripParkContext } from '../domain/tripStory';
import { boardChargeCal } from '../domain/zeroState';
import { tempInvalidAtFor } from './tempHealth';

export interface TripBoardContext {
  park: TripParkContext;
  /** The calibration with when each part took effect: band a drive with tripBands.tripCalAt(cal, its start). */
  cal: TripCal;
  /** The B1.6 verdict on a logged temperature (false = not a measurement, or not judged). */
  tempValidAt: (epochS: number, tempC: number | null) => boolean;
  annotations: DqAnnotation[];
}

/**
 * The latest a field of the newest snapshot can have taken effect: the first read of the newest unbroken run
 * of snapshots carrying the same value, or the newest calibrated_at when that is later - the rule
 * socCharge.chargeCalFromSnapshots applies to the zero. null when the newest snapshot does not carry it.
 */
function runStartS<T>(s: readonly DB.DeviceCalibrationRow[], value: (r: DB.DeviceCalibrationRow) => T | null): number | null {
  const newest = s[s.length - 1];
  const v = value(newest);
  if (v == null) return null;
  let k = s.length - 1;
  while (k > 0 && value(s[k - 1]) === v) k--;
  let at = s[k].read_at;
  const c = newest.calibrated_at;
  if (c != null && Number.isFinite(c) && c > 0 && c <= newest.read_at) at = Math.max(at, c);
  return at;
}

/**
 * The board's calibration as the offset band takes it, from its Config snapshots (newest wins), WITH when
 * each part took effect (zeroedAtS, itcAtS, shuntVerifiedAtS): a drive or park is banded with the
 * calibration it was measured under (tripBands.tripCalAt), never today's.
 *
 * ⚠️ THE ZERO IS zeroState.boardZeroState's, WITH THIS PHONE'S devices.zeroed AS `localZeroed` (OPEN_WORK E38): pass
 * it here and NOT as tripBands' deviceZeroed, where a NULL vetoed the snapshots on a phone that never connected.
 * Omitted, the snapshots decide alone. No snapshot: the unknown board (`{ deviceId }`), unzeroed for every drive
 * and park - a local flag alone carries no time (zeroState rule 2), so it would band them the same.
 */
export function offsetCalFrom(
  snaps: readonly DB.DeviceCalibrationRow[], deviceId: string, localZeroed?: number | boolean | null,
): { cal: TripCal; calibratedAt: number | null } {
  if (!snaps.length) return { cal: { deviceId }, calibratedAt: null };
  const c = boardChargeCal(snaps, localZeroed, deviceId);
  const s = [...snaps].sort((a, b) => a.read_at - b.read_at);
  const newest = s[s.length - 1];
  const itc = newest.itc_counts_per_c ?? null;
  const verified = newest.shunt_verified == null ? null : newest.shunt_verified === 1;
  const cal: TripCal = {
    deviceId, shuntMicroOhm: c.shuntMicroOhm ?? null, zeroed: c.zeroed === true, zeroTempC: c.zeroTempC ?? null,
    zeroedAtS: c.zeroedAtS ?? null,
    // A forced zero (socCharge.snapshotZeroed): unzeroed, but said as it was - zeroed with the force option - for a window
    // that began under it. Carried only when so.
    ...(c.zeroForced === true ? { zeroForced: true, zeroForcedAtS: c.zeroForcedAtS ?? null } : {}),
    itcCountsPerC: itc,
    itcAtS: itc != null ? runStartS(s, (r) => r.itc_counts_per_c ?? null) : null,
    shuntVerified: verified,
    shuntVerifiedAtS: verified === true ? runStartS(s, (r) => (r.shunt_verified === 1 ? 1 : null)) : null,
  };
  const at = newest.calibrated_at;
  return { cal, calibratedAt: at != null && Number.isFinite(at) && at > 0 ? at : null };
}

/** `localZeroed`: this phone's devices.zeroed for the board (offsetCalFrom; NULL or absent is no evidence). */
export async function tripBoardContext(
  deviceId: string, ratedAh: number | null | undefined, log: readonly TempRow[], localZeroed?: number | boolean | null,
): Promise<TripBoardContext> {
  let reads: DB.EstimatorStateRow[] = [];
  try { reads = await DB.listEstimatorState(deviceId, 0, 100_000); } catch { reads = []; }
  let snaps: DB.DeviceCalibrationRow[] = [];
  try { snaps = await DB.listDeviceCalibration(deviceId); } catch { snaps = []; }
  let annotations: DqAnnotation[] = [];
  try { annotations = await DB.listAnnotations(deviceId); } catch { annotations = []; }
  let judge: ((epochS: number, tempC: number | null) => boolean) | null = null;
  try { judge = await tempInvalidAtFor(deviceId, log); } catch { judge = null; }
  const { cal, calibratedAt } = offsetCalFrom(snaps, deviceId, localZeroed);
  const tempValidAt = (e: number, t: number | null): boolean => {
    if (t == null || !Number.isFinite(t) || !judge) return false;
    try { return !judge(e, t); } catch { return false; }
  };
  return {
    park: { reads, cal, calibratedAt, annotations, ratedAh: ratedAh != null && Number.isFinite(ratedAh) && ratedAh > 0 ? ratedAh : null },
    cal, tempValidAt, annotations,
  };
}
