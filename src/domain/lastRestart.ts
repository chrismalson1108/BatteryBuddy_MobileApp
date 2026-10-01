/**
 * The reconnecting banner's "Last reported restart" line.
 *
 * ⚠️ THE STORED CODE IS THE CAUSE OF AN EARLIER BOOT, NOT OF THE DROP BEING
 * RECONNECTED. devices.last_error_code is STATUS byte 28 from the last sync,
 * and upsertDevice keeps it with COALESCE. Shown bare while reconnecting, a
 * task-watchdog reset from days ago read as the reason for today's drop, which
 * is a cause nobody measured. So the line says "reported", says WHEN that boot
 * was, and appears only for firmware that is KNOWN to report the byte.
 * firmwareAtLeast() answers null for an unknown version, and null is not yes.
 *
 * The label's parenthetical is dropped: "main loop blocked" for a task
 * watchdog is a guess. The 10 s watchdog also watches the sampler and IDLE0,
 * and which one starved is unproven (firmware
 * docs/RESET_INVESTIGATION_2026-10-01.md). From firmware 0.29.0 the board
 * reports which task it was, in DeviceInfo bytes 16-29.
 */
import { firmwareAtLeast, resetReasonLabel } from './resetReason';
import { fmtAge } from './methods';

export interface LastRestartDevice {
  last_error_code: number | null;
  firmware: string | null;
  clock_epoch_s: number | null;
  clock_uptime_ms: number | null;
}

export function lastReportedRestart(
  dev: LastRestartDevice,
  nowS: number,
): { label: string; bootEpochS: number | null; text: string } | null {
  if (dev.last_error_code == null) return null;
  if (firmwareAtLeast(dev.firmware, '0.26.0') !== true) return null;
  const r = resetReasonLabel(dev.last_error_code, dev.firmware);
  if (!r.reported || !r.fault) return null;
  const label = r.label.replace(/\s*\(.*\)$/, '');
  const bootEpochS =
    dev.clock_epoch_s != null && dev.clock_uptime_ms != null &&
    Number.isFinite(dev.clock_epoch_s) && Number.isFinite(dev.clock_uptime_ms) && dev.clock_uptime_ms >= 0
      ? dev.clock_epoch_s - Math.floor(dev.clock_uptime_ms / 1000)
      : null;
  const when = bootEpochS != null && nowS >= bootEpochS ? `, ${fmtAge(nowS - bootEpochS)}` : '';
  return { label, bootEpochS, text: `Last reported restart: ${label}${when}` };
}
