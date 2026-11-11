/**
 * Trips, derived from the slow log and the crank events.
 *
 * ⚠️ DERIVED, NOT RECORDED LIVE, AND THAT IS THE WHOLE DESIGN. The obvious
 * implementation watches telemetry and opens a trip when the engine starts -
 * which requires the phone to be present, awake and connected for the entire
 * drive. Miss the start and the trip never exists; background the app at the
 * wrong moment and it ends early. Neither failure leaves any trace.
 *
 * The board already records everything needed: a crank event when the engine
 * turns over, and voltage and current every ten seconds while it runs. All of
 * that syncs whenever the phone next comes near. So a trip is computed from
 * data already in the database, works RETROACTIVELY over history recorded
 * before this code existed, and cannot be missed by the phone being in a
 * pocket.
 *
 * ⚠️ AND A CRANK IS NOT A TRIP. Chris will be doing bench cranks in a driveway
 * with the car going nowhere; inventing a trip for each one would bury the real
 * ones. A trip requires the engine to have RUN - sustained alternator voltage
 * for at least kMinDriveS - and a crank without that is reported as a crank
 * with no trip, which is the truth.
 */

import { CHARGING_VOLTS, type CrankEvent } from '../device/contract';
import { boardSeqOf } from './crankKey';
import { isImplausibleCurrentSample } from './plausibility';

export interface LogPoint {
  epoch_s: number;
  volts: number;
  amps: number;
  temp_c: number | null;
  soc: number | null;
}

export interface Trip {
  /** Stable across recomputation: the epoch the engine started. */
  id: string;
  deviceId: string;
  startedAt: number;
  endedAt: number;
  durationS: number;
  /** The crank that started it, when one is within the window: the earliest by start time. */
  startCrankSeq: number | null;
  /** Every crank inside the trip — a stall and restart gives more than one — earliest first (by time, not key). */
  crankSeqs: number[];
  /** Amp-seconds in and out across the drive, integrated from the log. */
  chargeAs: number;
  dischargeAs: number;
  /** Net amp-hours; positive means the alternator put more back than was taken. */
  netAh: number;
  minVolts: number;
  maxVolts: number;
  peakChargeA: number;
  /** Mean alternator voltage while charging — a health signal of its own. */
  meanChargingVolts: number | null;
  /** Mean board temperature over the same charging rows (those with one), for the temperature-aware floor. */
  meanChargingTempC: number | null;
  /** Mean battery current over the same charging rows: positive is the battery gaining charge. */
  meanChargingAmps: number | null;
  samples: number;
  /**
   * Rows of the drive whose current the plausibility guard refuses (plan B3.2,
   * plausibility.ts: a rail, a negative rail with no voltage collapse, charge
   * the battery could not accept). Their current is left out of every amp-hour
   * above - skipped as a gap is - and counted here, so a trip says it had them.
   */
  flaggedSamples: number;
}

/** Alternator clearly up: the firmware's car::Thresholds::chargingVolts, defined once in contract.ts. */
export { CHARGING_VOLTS };

/**
 * ⚠️ TWO MINUTES, AND IT IS THE LINE BETWEEN A TRIP AND A BENCH TEST. Below
 * this the engine started and stopped without going anywhere, which during
 * testing is most of what happens.
 */
export const MIN_DRIVE_S = 120;

/**
 * ⚠️ HOW LONG THE ALTERNATOR MAY DROP OUT WITHOUT ENDING THE TRIP. Idling at a
 * light, a heavy load, or simply a gap in the log because the board was busy.
 * Five minutes keeps a drive through a town as one trip; a genuine stop is
 * longer than that before the engine restarts.
 */
export const MAX_GAP_S = 300;

/**
 * Build trips from one device's log and cranks.
 *
 * Both are assumed ordered by time, which is how the database returns them.
 */
export function deriveTrips(
  deviceId: string, log: LogPoint[], cranks: CrankEvent[],
  opts: { shuntMicroOhm?: number | null } = {},
): Trip[] {
  // ⚠️ NO RAIL ROW IN A LOG-DERIVED AMP-HOUR (plan B3.2). The 10-18 ground
  // test logged +1,200 A at rest; integrated, two rows are 6.7 Ah. A refused
  // row's current is unknown, so it contributes nothing and is counted.
  const flagged = (p: LogPoint) => isImplausibleCurrentSample(p.volts, p.amps, opts.shuntMicroOhm);
  const out: Trip[] = [];
  if (!log.length) return out;

  let run: LogPoint[] = [];

  const flush = () => {
    if (run.length < 2) { run = []; return; }
    const startedAt = run[0].epoch_s;
    const endedAt = run[run.length - 1].epoch_s;
    const durationS = endedAt - startedAt;
    if (durationS < MIN_DRIVE_S) { run = []; return; }

    let chargeAs = 0, dischargeAs = 0;
    let minV = Infinity, maxV = -Infinity, peakChg = 0;
    let chgSum = 0, chgN = 0;
    let chgTSum = 0, chgTN = 0, chgASum = 0, chgAN = 0;
    let nFlagged = 0;
    for (let i = 0; i < run.length; i++) {
      const p = run[i];
      const bad = flagged(p);
      if (bad) nFlagged++;
      if (Number.isFinite(p.volts)) {
        minV = Math.min(minV, p.volts);
        maxV = Math.max(maxV, p.volts);
        if (p.volts >= CHARGING_VOLTS) {
          chgSum += p.volts; chgN++;
          if (p.temp_c != null && Number.isFinite(p.temp_c)) { chgTSum += p.temp_c; chgTN++; }
          if (Number.isFinite(p.amps) && !bad) { chgASum += p.amps; chgAN++; }
        }
      }
      // ⚠️ TRAPEZOIDAL OVER THE ACTUAL GAP, not a row count times a nominal
      // interval. The log rate changes - 10 s while driving, 60 s otherwise -
      // and a sample can be missed entirely, so assuming a fixed spacing would
      // silently mis-scale every amp-hour on a drive that spanned a change.
      if (i > 0 && !bad && !flagged(run[i - 1])) {
        const dt = p.epoch_s - run[i - 1].epoch_s;
        if (dt > 0 && dt <= MAX_GAP_S) {
          const a = (p.amps + run[i - 1].amps) / 2;
          if (a >= 0) chargeAs += a * dt; else dischargeAs += a * dt;
        }
      }
      if (!bad && p.amps > peakChg) peakChg = p.amps;
    }

    // ⚠️ IN TIME ORDER, NOT KEY ORDER. A start stored re-keyed (crankKey.ts) has a NEGATIVE key,
    // -(epoch_s * 1e6 + boardSeq), so ascending keys run BACKWARDS in time among re-keyed starts: on
    // 1c8f5733cfae's 2026-11-10 15:50 drive the 15:50:47 partial record was named as the start ahead of the
    // 15:50:45 complete start. By start time, then the board's own number (two starts in one second).
    const inTrip = cranks
      .filter((c) => c.epochS != null && c.epochS > 0
                  && c.epochS >= startedAt - 120 && c.epochS <= endedAt)
      .sort((a, b) => (a.epochS! - b.epochS!) || (boardSeqOf(a.seq) - boardSeqOf(b.seq)) || (a.seq - b.seq))
      .map((c) => c.seq);

    out.push({
      id: `${deviceId}:${startedAt}`,
      deviceId,
      startedAt, endedAt, durationS,
      // The crank just before the run began is the one that started it; a
      // window rather than an exact match because the alternator takes a
      // moment to come up after the engine catches.
      startCrankSeq: inTrip.length ? inTrip[0] : null,
      crankSeqs: inTrip,
      chargeAs,
      dischargeAs,
      netAh: (chargeAs + dischargeAs) / 3600,
      minVolts: Number.isFinite(minV) ? minV : NaN,
      maxVolts: Number.isFinite(maxV) ? maxV : NaN,
      peakChargeA: peakChg,
      meanChargingVolts: chgN ? chgSum / chgN : null,
      meanChargingTempC: chgTN ? chgTSum / chgTN : null,
      meanChargingAmps: chgAN ? chgASum / chgAN : null,
      samples: run.length,
      flaggedSamples: nFlagged,
    });
    run = [];
  };

  for (let i = 0; i < log.length; i++) {
    const p = log[i];
    const charging = Number.isFinite(p.volts) && p.volts >= CHARGING_VOLTS;
    const gap = i > 0 ? p.epoch_s - log[i - 1].epoch_s : 0;

    if (charging) {
      // A long silence breaks the run even if the next sample is charging —
      // otherwise two drives a week apart become one trip.
      if (run.length && gap > MAX_GAP_S) flush();
      run.push(p);
    } else if (run.length) {
      // Tolerate a dip: idling, a load, a missed sample. The run only ends
      // once the alternator has been down for longer than the gap allowance.
      const downFor = p.epoch_s - run[run.length - 1].epoch_s;
      if (downFor > MAX_GAP_S) flush();
    }
  }
  flush();

  // Newest first, which is how they are read.
  return out.sort((a, b) => b.startedAt - a.startedAt);
}

/**
 * ⚠️ THE DRIVE'S MEAN CHARGING TEMPERATURE FROM MEASUREMENTS ONLY (B5.4 review round 1, the D9 class).
 * Trip.meanChargingTempC averages every finite temp_c on the charging rows, a stuck sensor's included, and the
 * drive screen both printed it ("the floor for 39 °C") and lowered the alternator floor with it - so a stuck high
 * reading made the "alternator averaged below" caption rarer. This is the same average over the same charging
 * rows (volts at or above CHARGING_VOLTS) of only those whose temperature passes the board's B1.6 verdict
 * (tempValidAt). Null when none does: the caller then uses no temperature allowance (the 25 °C floor, stricter).
 */
export function meanValidChargingTempC(
  rows: readonly { epoch_s: number; volts: number; temp_c: number | null }[],
  tempValidAt: (epochS: number, tempC: number | null) => boolean,
): number | null {
  let sum = 0, n = 0;
  for (const p of rows) {
    if (!Number.isFinite(p.volts) || p.volts < CHARGING_VOLTS) continue;
    if (p.temp_c == null || !Number.isFinite(p.temp_c) || !tempValidAt(p.epoch_s, p.temp_c)) continue;
    sum += p.temp_c; n++;
  }
  return n ? sum / n : null;
}

/** Cranks that belong to no trip — a bench test, or an engine that never caught. */
export function cranksWithoutTrip(cranks: CrankEvent[], trips: Trip[]): CrankEvent[] {
  const claimed = new Set(trips.flatMap((t) => t.crankSeqs));
  return cranks.filter((c) => !claimed.has(c.seq));
}
