/**
 * The Config re-read after a calibration command IS a calibration snapshot,
 * and is recorded at once (OPEN_WORK E45 F2).
 *
 * device_calibration was written only at connect, so a zero or a trim made
 * in Developer Mode or Diagnostics reached the record at the NEXT connection
 * - and the CALIBRATION_CHANGE annotation the data-quality pass derives from
 * consecutive snapshots (lib/dq/detectCalibrationChange) was dated then, not
 * when the calibration moved. Recording the re-read here puts the point, with
 * its before and after values, at the command. The trim is read from Status
 * (firmware 0.47.0 byte 5) beside it. Never throws: a failed record costs the
 * provenance row, never the command's own result.
 */
import * as DB from '../db';
import type { DeviceConfig } from '../device/contract';
import type { Transport } from '../device/transport';

export async function recordCalibrationAfterCommand(
  transport: Pick<Transport, 'kind' | 'readStatus'> | null, deviceId: string | null, after: DeviceConfig | null | undefined,
): Promise<void> {
  if (!transport || !deviceId || !after || transport.kind === 'sim') return;
  try {
    const trim = await (async () => (await transport.readStatus()).tempTrimC ?? null)().catch(() => null);
    await DB.recordDeviceCalibration(deviceId, after as any, undefined, trim);
  } catch { /* provenance only */ }
}
