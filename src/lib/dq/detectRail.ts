/**
 * RAIL: the current front end at its rail, not a load (plan B1.3).
 *
 * A log row with |I| >= DQ_RAIL_FRACTION x full scale that is not a crank, and
 * a crank record whose current at the voltage minimum is at +DQ_RAIL_FRACTION
 * x full scale or more (charge INTO the battery at the bottom of a crank is
 * not a crank; it is the channel pinned). Full scale scales with the shunt the
 * board reports (1.2 V / 10 / R), so a different shunt moves the threshold
 * with it; with no shunt reported, 100 uOhm (1,200 A).
 *
 * On 733a this is exactly the two +1200 A rows after the 10-18 watchdog reboot
 * and crank records #79-84 (i_at_vmin +1200 A); the largest real crank is 902 A,
 * 75 % of the rail.
 */
import { DQ_CRANK_V, DQ_RAIL_FRACTION, currentFullScaleA } from '../../domain/dataQuality';
import type { DetectorInput, DqCalibrationRead, DqCandidate } from './types';

export const RAIL_DETECTOR_VERSION = 1;

/**
 * The shunt in force at `atS`: the newest calibration read at or before it
 * that reported one, else the earliest read that did (the board's own word is
 * better evidence than the default), else null (the 100 uOhm default).
 */
export function shuntInForce(cal: readonly DqCalibrationRead[], atS: number): number | null {
  let best: DqCalibrationRead | null = null;
  let earliest: DqCalibrationRead | null = null;
  for (const c of cal) {
    if (c.shunt_micro_ohm == null || !(c.shunt_micro_ohm > 0)) continue;
    if (!earliest || c.read_at < earliest.read_at) earliest = c;
    if (c.read_at <= atS && (!best || c.read_at > best.read_at)) best = c;
  }
  return (best ?? earliest)?.shunt_micro_ohm ?? null;
}

/** A sample that is part of a crank: discharge and the terminal pulled below DQ_CRANK_V. */
export function isCrankSample(volts: number, amps: number): boolean {
  return amps < 0 && volts < DQ_CRANK_V;
}

export function detectRail(input: DetectorInput): DqCandidate[] {
  const out: DqCandidate[] = [];
  for (const s of input.samples) {
    if (s.epoch_s < input.fromS || s.epoch_s > input.toS) continue;
    if (!Number.isFinite(s.amps) || !Number.isFinite(s.volts)) continue;
    const fs = currentFullScaleA(shuntInForce(input.calibration, s.epoch_s));
    if (Math.abs(s.amps) < DQ_RAIL_FRACTION * fs || isCrankSample(s.volts, s.amps)) continue;
    out.push({
      kind: 'RAIL', from_s: s.epoch_s, to_s: s.epoch_s, detector: 'detectRail',
      detector_version: RAIL_DETECTOR_VERSION,
      params: { amps: s.amps, volts: s.volts, full_scale_a: fs },
    });
  }
  for (const c of input.cranks) {
    if (c.epochS == null || !Number.isFinite(c.epochS) || c.iAtVmin == null || !Number.isFinite(c.iAtVmin)) continue;
    if (c.epochS < input.fromS || c.epochS > input.toS) continue;
    const fs = currentFullScaleA(shuntInForce(input.calibration, c.epochS));
    if (c.iAtVmin < DQ_RAIL_FRACTION * fs) continue;
    out.push({
      kind: 'RAIL', from_s: c.epochS, to_s: c.epochS, detector: 'detectRail',
      detector_version: RAIL_DETECTOR_VERSION,
      params: { seq: c.seq, i_at_vmin: c.iAtVmin, full_scale_a: fs },
    });
  }
  return out;
}
