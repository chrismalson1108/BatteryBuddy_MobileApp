/**
 * The per-vehicle health block of the fleet refresh: the headline cranks, the
 * frozen-temperature marks, the rested anchors the SOC gate may use, and the
 * SoH figure with its provisional companion. Moved verbatim out of
 * store.ts refreshFleet (B0.2 SEAMS); refreshFleet calls it, then
 * vehicleCharge (fleetCharge.ts) with the chemistry, stored OCV rows and clock
 * it read, so every DB read still happens in the order it always did.
 */

import { Chemistry } from '../device/contract';
import * as DB from '../db';
import { HEADLINE_CRANK_WINDOW, computeSoh, provisionalSoh, qualifiedRestedAnchors, type ProvisionalSoh, type RestedAnchor, type SohResult } from '../domain/estimation';
import { preCrankLogAnchors } from '../lib/crankAnchors';
import { markFrozenTemps } from '../lib/tempHealth';

export interface VehicleHealthArgs {
  vehicle: DB.VehicleRow;
  battery: DB.BatteryRow | null;
  device: DB.DeviceRow;
}

export interface VehicleHealth {
  soh: SohResult | null;
  sohProvisional: ProvisionalSoh | null;
  crankAnchors: RestedAnchor[];
  /** Read here and handed to vehicleCharge, which used them in the same pass before the split. */
  chem: Chemistry;
  ocv: DB.OcvRow[];
  nowS: number;
}

export async function vehicleHealth(args: VehicleHealthArgs): Promise<VehicleHealth> {
  const { vehicle, battery, device } = args;
  let soh: SohResult | null = null;
  let sohProvisional: ProvisionalSoh | null = null;
  let crankAnchors: RestedAnchor[] = [];
  // markFrozenTemps: a crank whose temperature the log shows stuck is
  // refused, not normalised with it (data review 2026-10-20 5.1).
  const cranks = await markFrozenTemps(device.device_id,
    await DB.listCranks(device.device_id, HEADLINE_CRANK_WINDOW, battery?.id ?? null));
  // A battery row's chemistry is NOT NULL DEFAULT 0, so this default only
  // covers the no-battery case; a row carrying a value outside 0-3 is
  // refused downstream (computeSoh, seedSocFromOcv, and the telemetry
  // handler's stepSoc in connectInner) rather than graded on a curve
  // nobody chose.
  const chem = (battery?.chemistry ?? Chemistry.Flooded) as Chemistry;
  // Newest first; also the seed and the charge figure's "last rest"
  // when nothing fresher is known (build 45/47), and the SOC gate's R3
  // anchor below.
  const ocv = await DB.listOcv(device.device_id, 0, 50);
  const nowS = Math.floor(Date.now() / 1000);
  // Only rows read after a long rest, from this battery, can lift the SOC gate.
  // The board's 65-minute prediction is not a true rested measurement.
  const batteryStartS = battery ? await DB.attributionStart(battery.id, vehicle.id) : null;
  const restedOcv = qualifiedRestedAnchors(ocv, batteryStartS);
  // R3, the log half: a car that wakes itself (733a wakes at about +0.5,
  // +5.0, +7.0 and +9.5 h after key-off) often gets no 4 h+ stored row
  // before the key goes on, so its morning cranks also need the rest
  // each one ended, read from the log. Over the vehicle screen's 40.
  crankAnchors = [...restedOcv, ...await preCrankLogAnchors(
    device.device_id, await DB.listCranks(device.device_id, 40, battery?.id ?? null), chem, restedOcv,
  )];
  if (battery) {
    const sohInput = {
      cranks,
      ratedCca: battery.rated_cca ?? 600,
      chemistry: chem,
      baselineResistance: battery.baseline_resistance,
      installedAt: battery.installed_at,
      restedOcv: crankAnchors,
    };
    soh = computeSoh(sohInput);
    sohProvisional = provisionalSoh(sohInput, soh);
  }
  return { soh, sohProvisional, crankAnchors, chem, ocv, nowS };
}
