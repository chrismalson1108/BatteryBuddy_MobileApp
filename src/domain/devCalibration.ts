/**
 * Developer Mode (app/developer.tsx): the serial console's `cal ...` and
 * `zero`, sent over BLE (firmware 0.36.0+), and the transcript
 * that tells the bench operator whether each one took.
 *
 * ⚠️ EVERY COMMAND IS FIRE-AND-FORGET. The board's range checks (Calib /
 * AdcSense) refuse without a reply over BLE, so the only evidence is Config
 * read before and after. This module says which Config fields each command can
 * move and words the before -> after; "no change" is reported as exactly that,
 * never as success.
 */
import { Command, type DeviceConfig } from '../device/contract';
import { firmwareAtLeast } from './resetReason';

/** The firmware that handles 0x13-0x18 (Opcodes.h). Older boards log them as unhandled. */
export const CAL_OVER_BLE_FIRMWARE = '0.36.0';

export type DevCommand =
  | Command.CalVolts | Command.CalShunt | Command.CalSelf | Command.CalItc
  | Command.CalReset | Command.ZeroCurrent | Command.CalTemp;
// ⚠️ NOT Command.ZeroCurrentForce: the forced zero is serial-console only (Chris, 2026-10-25), so
// the app has no path that can send 0x18 - this type is what every Developer Mode button sends.

type Key = keyof DeviceConfig;

const VOLTS: Key[] = ['vGainPpm', 'vOffsetUv', 'voltsCalibrated', 'calibratedAt'];
const ZERO: Key[] = ['zeroed', 'zeroCounts', 'zeroTempC', 'zeroForced', 'calibratedAt'];

/** The Config fields each command can move - the ones its log entry diffs. */
export const AFFECTED: Record<DevCommand, Key[]> = {
  [Command.CalVolts]: VOLTS,
  [Command.CalShunt]: ['shuntMicroOhm', 'shuntVerified'],
  // ⚠️ THE SELF-CURRENT VALUE IS NOT ON THE WIRE. Config carries only the
  // SELF_CURRENT_SET flag (byte 28 bit 5), which needs --bypass AND a non-zero
  // value; a value stored without bypass changes nothing the app can read.
  [Command.CalSelf]: ['selfCurrentSet'],
  [Command.CalItc]: ['itcCountsPerC'],
  [Command.CalReset]: ['shuntMicroOhm', 'shuntVerified', ...VOLTS.slice(0, 3), 'selfCurrentSet', 'itcCountsPerC',
    'zeroed', 'zeroCounts', 'zeroTempC', 'zeroForced', 'calibrationComplete', 'calibratedAt'],
  [Command.ZeroCurrent]: ZERO,
  // ⚠️ THE TEMPERATURE OFFSET IS NOT ON THE WIRE (contract.ts CalTemp): only the
  // date moves. The value shows in the live telemetry °C, not in this diff.
  [Command.CalTemp]: ['calibratedAt'],
};

/** The console line a command stands for, as typed: what the transcript echoes. */
export function consoleLine(cmd: DevCommand, value?: number, flag?: boolean): string {
  switch (cmd) {
    case Command.CalVolts: return `cal volts ${value}`;
    case Command.CalShunt: return `cal shunt ${value}${flag ? ' --ref' : ''}`;
    case Command.CalSelf: return `cal self ${value}${flag ? ' --bypass' : ''}`;
    case Command.CalItc: return `cal itc ${value}`;
    case Command.CalReset: return 'cal reset';
    case Command.ZeroCurrent: return 'zero';
    case Command.CalTemp: return `cal temp ${value}`;
  }
}

/** One Config field as the transcript prints it. null/undefined = the board did not report it. */
export function fmtField(k: Key, v: unknown): string {
  if (v == null) return 'not reported';
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (k === 'calibratedAt') return v === 0 ? 'never' : new Date((v as number) * 1000).toISOString().replace('.000Z', 'Z');
  if (k === 'vGainPpm') return `${v} ppm (gain ${(1 + (v as number) / 1e6).toFixed(6)})`;
  if (k === 'vOffsetUv') return `${v} µV`;
  if (k === 'shuntMicroOhm') return `${v} µΩ`;
  if (k === 'itcCountsPerC') return `${(v as number).toFixed(1)} counts/°C`;
  if (k === 'zeroTempC') return `${v} °C`;
  if (k === 'zeroCounts') return `${v} counts`;
  return String(v);
}

export interface DiffResult {
  /** "key: before -> after", one per field that moved. */
  changed: string[];
  /** Nothing the command can move did. */
  unchanged: boolean;
}

export function diffConfig(cmd: DevCommand, before: DeviceConfig | null, after: DeviceConfig | null): DiffResult {
  if (!after) return { changed: [], unchanged: true };
  const changed: string[] = [];
  for (const k of AFFECTED[cmd]) {
    const a = before?.[k];
    const b = after[k];
    if (before && a === b) continue;
    changed.push(before ? `${k}: ${fmtField(k, a)} -> ${fmtField(k, b)}` : `${k}: ${fmtField(k, b)}`);
  }
  return { changed, unchanged: before != null && changed.length === 0 };
}

/**
 * Why a command that changed nothing may have changed nothing, per command -
 * the console's refusal reasons, which go to the serial log, not to the app.
 */
export function noChangeHint(cmd: DevCommand, firmware: string | null | undefined): string {
  if (firmwareAtLeast(firmware, CAL_OVER_BLE_FIRMWARE) === false && cmd !== Command.ZeroCurrent) {
    return `No change detected - this board runs ${firmware}, which does not handle this command (needs ${CAL_OVER_BLE_FIRMWARE}+).`;
  }
  switch (cmd) {
    case Command.CalVolts: return 'No change detected - check wiring or value: the board refuses a value too far from what it reads, or with the ADC offline.';
    case Command.CalShunt: return 'No change detected - check the value: the board refuses a shunt outside its range. A change under 1 µΩ cannot show (Config carries whole µΩ).';
    case Command.CalSelf: return 'No change detected - Config carries only the "self current set" flag, which needs a non-zero value AND bypass confirmed; a value without bypass is stored but invisible here.';
    case Command.CalItc: return 'No change detected - check the value (the board refuses one outside its range; Config shows 0.1 count/°C steps).';
    case Command.CalReset: return 'No change detected - the board was already at defaults, or the reset was not saved.';
    case Command.ZeroCurrent: return 'No change detected - refused: current is flowing through the shunt, the offset is past the normal band, or the board temperature is unusable.';
    case Command.CalTemp: return 'No change detected - check the value, or the board temperature sensor is offline or held stuck, or this firmware predates `cal temp`.';
  }
}

/** Parse a typed number; null for anything that is not a finite number. Accepts a leading minus and a comma decimal. */
export function parseInput(s: string): number | null {
  const t = s.trim().replace(',', '.');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}
