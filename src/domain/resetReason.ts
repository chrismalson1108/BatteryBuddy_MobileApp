/**
 * Why the board last restarted: esp_reset_reason(), as STATUS byte 28 has
 * carried it since firmware 0.26.0.
 *
 * Over 2026-09-29/30 the reboot counter climbed 0 -> 355 and the screen said
 * "Live" most of the time; the report was "not sure if it is because the ESP32
 * is restarting or what". The board had been naming the cause on every status
 * read, and nothing decoded it.
 *
 * ⚠️ ZERO IS NOT A REASON. It is ESP_RST_UNKNOWN, and it is also what every
 * board before 0.26.0 writes at byte 28, so it decodes to null and reads "not
 * reported" - never as a healthy reset, and never as "code 0".
 *
 * ⚠️ AND A CODE FROM FIRMWARE BEFORE 0.26.0 IS NOT REPORTED EITHER, WHATEVER IT
 * SAYS. The byte did not carry the reset cause there (firmware commit 6c94c78
 * added it), so resetReasonLabel refuses to interpret it.
 *
 * Pure, no imports: domain/alerts.ts and the diagnostics screen both read it.
 */

/** esp_reset_reason_t values the cause is a FAULT for: panic, the watchdogs, brownout. */
export const RESET_FAULT_CODES: readonly number[] = [4, 5, 6, 7, 9];

/** An 'up' whose board uptime is below this followed a reset, not a radio drop. */
export const RECENT_BOOT_MS = 120_000;

/** esp_reset_reason_t names, as the ESP-IDF headers and the serial log spell them. */
const NAMES: Readonly<Record<number, string>> = {
  1: 'POWERON', 2: 'EXT', 3: 'SW', 4: 'PANIC', 5: 'INT_WDT',
  6: 'TASK_WDT', 7: 'WDT', 8: 'DEEPSLEEP', 9: 'BROWNOUT', 10: 'SDIO',
};

/** The same, in words a person reading the diagnostics screen can act on. */
const LABELS: Readonly<Record<number, string>> = {
  1: 'power-on',
  2: 'external reset',
  3: 'software restart (OTA or command)',
  4: 'panic',
  5: 'interrupt watchdog',
  // ⚠️ NOT "main loop blocked". The 10 s watchdog watches loopTask, the
  // sampler task AND the core-0 idle task, and which one starved is unproven
  // (firmware docs/RESET_INVESTIGATION_2026-10-01.md). From 0.29.0 the
  // DeviceInfo crash report names it; this label must not guess.
  6: 'task watchdog',
  7: 'other watchdog',
  8: 'deep-sleep wake',
  9: 'brownout',
  10: 'SDIO',
};

const NOT_REPORTED = 'not reported (firmware before 0.26)';

/** The wire value as a reason code, or null when the board did not report one. */
export function resetReasonFromWire(code: number): number | null {
  return Number.isInteger(code) && code > 0 ? code : null;
}

/** 'TASK_WDT' style name; 'code N' for anything unrecognised; null/0 say why there is none. */
export function resetReasonName(code: number | null): string {
  const c = code == null ? null : resetReasonFromWire(code);
  if (c == null) return NOT_REPORTED;
  return NAMES[c] ?? `code ${c}`;
}

/**
 * The cause for display. `reported` is false for 0 and for any firmware that
 * parses below 0.26.0; `fault` is only ever true for a reported cause in
 * RESET_FAULT_CODES. An unparseable firmware string does not suppress a
 * non-zero code - older boards send 0, so a non-zero code is the board talking.
 */
export function resetReasonLabel(
  code: number,
  firmware: string | null,
): { label: string; fault: boolean; reported: boolean } {
  if (firmwareAtLeast(firmware, '0.26.0') === false) {
    return { label: NOT_REPORTED, fault: false, reported: false };
  }
  const c = resetReasonFromWire(code);
  if (c == null) return { label: 'not reported', fault: false, reported: false };
  return { label: LABELS[c] ?? `code ${c}`, fault: RESET_FAULT_CODES.includes(c), reported: true };
}

/**
 * Did the board boot within the last two minutes? An unknown uptime answers
 * false: it is not evidence of a reset.
 */
export function isRecentBoot(uptimeMs: number | null): boolean {
  return uptimeMs != null && Number.isFinite(uptimeMs) && uptimeMs >= 0 && uptimeMs < RECENT_BOOT_MS;
}

/**
 * Is `firmware` at least `min` ("0.26.0")? Numeric per component, so 0.10.0 is
 * above 0.9.0.
 *
 * ⚠️ null, NOT false, WHEN EITHER CANNOT BE READ. "I could not tell" must not
 * be silently taken as "older" (or "newer") - every caller decides which
 * direction is the safe one for its own question.
 */
export function firmwareAtLeast(firmware: string | null | undefined, min: string): boolean | null {
  const a = parse(firmware);
  const b = parse(min);
  if (!a || !b) return null;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

function parse(v: string | null | undefined): [number, number, number] | null {
  if (!v) return null;
  const m = /^v?(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
