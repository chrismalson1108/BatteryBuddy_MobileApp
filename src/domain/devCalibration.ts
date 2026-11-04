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
/** The firmware that handles 0x1a ZeroCurrentNoTemp (Opcodes.h CMD_ZERO_CURRENT_NO_TEMP). */
export const ZERO_NO_TEMP_FIRMWARE = '0.37.0';
/** The firmware that handles 0x1b ZeroCurrentBenchOverride (Opcodes.h CMD_ZERO_CURRENT_BENCH_OVERRIDE). */
export const ZERO_BENCH_OVERRIDE_FIRMWARE = '0.38.0';
/** The firmware that handles 0x1c CalTemp (Opcodes.h CMD_CAL_TEMP). */
export const CAL_TEMP_FIRMWARE = '0.39.0';

/** The firmware floor per command; null for the plain zero (0x10), which predates them all. */
export function floorFor(cmd: DevCommand): string | null {
  switch (cmd) {
    case Command.ZeroCurrent: return null;
    case Command.ZeroCurrentNoTemp: return ZERO_NO_TEMP_FIRMWARE;
    case Command.ZeroCurrentBenchOverride: return ZERO_BENCH_OVERRIDE_FIRMWARE;
    case Command.CalTemp: return CAL_TEMP_FIRMWARE;
    default: return CAL_OVER_BLE_FIRMWARE;
  }
}

/**
 * The applied temperatures `cal temp` accepts - the board's own refusal
 * bounds (TempSense::calibrateTemp), checked here too so a typo (272 for 27.2)
 * is caught before it is sent; the offset itself is never on the wire.
 */
export const CAL_TEMP_RANGE_C = { min: -45, max: 85 } as const;
/** The largest offset the board stores (Calib kMaxTempOffsetC): more means the sensor is wrong. */
export const CAL_TEMP_MAX_OFFSET_C = 10;

export type DevCommand =
  | Command.CalVolts | Command.CalShunt | Command.CalSelf | Command.CalItc
  | Command.CalReset | Command.ZeroCurrent | Command.ZeroCurrentNoTemp | Command.ZeroCurrentBenchOverride
  | Command.CalTemp;
// ⚠️ NOT Command.ZeroCurrentForce: `zero force` is serial-console only (Chris, 2026-10-25), so
// the app has no path that can send 0x18 - this type is what every Developer Mode button sends.
// ZeroCurrentBenchOverride (0x1b) is a different, wider opcode added 2026-10-26 for a board with
// no shunt (contract.ts), not 0x18 revived.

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
  [Command.ZeroCurrentNoTemp]: ZERO,
  [Command.ZeroCurrentBenchOverride]: ZERO,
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
    case Command.ZeroCurrentNoTemp: return 'zero (no temperature needed)';
    case Command.ZeroCurrentBenchOverride: return 'zero (bench override - unverified)';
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
  // Config carries zeroCounts as i16 and the board clamps (BleWire.h): at the limit it is a floor, not the value.
  if (k === 'zeroCounts') return v === 32767 || v === -32768 ? `${v} counts (wire limit - the stored zero may be larger)` : `${v} counts`;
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
  const floor = floorFor(cmd);
  if (floor != null && firmwareAtLeast(firmware, floor) === false) {
    return `No change detected - this board runs ${firmware}, which does not handle this command (needs ${floor}+).`;
  }
  switch (cmd) {
    case Command.CalVolts: return 'No change detected - check wiring or value: the board refuses a value too far from what it reads, or with the ADC offline.';
    case Command.CalShunt: return 'No change detected - check the value: the board refuses a shunt outside its range. A change under 1 µΩ cannot show (Config carries whole µΩ).';
    case Command.CalSelf: return 'No change detected - Config carries only the "self current set" flag, which needs a non-zero value AND bypass confirmed; a value without bypass is stored but invisible here.';
    case Command.CalItc: return 'No change detected - check the value (the board refuses one outside its range; Config shows 0.1 count/°C steps).';
    case Command.CalReset: return 'No change detected - the board was already at defaults, or the reset was not saved.';
    case Command.ZeroCurrent: return 'No change detected - refused: current is flowing through the shunt, the offset is past the normal band, or the board temperature is unusable.';
    case Command.ZeroCurrentNoTemp: return 'No change detected - refused: still outside the normal offset band, or the ADC is offline.';
    case Command.ZeroCurrentBenchOverride: return 'No change detected - refused only if the ADC is completely offline; everything else is accepted. A zero past ±32767 counts reads back clamped, so a second one can look unchanged.';
    case Command.CalTemp: return `No change detected in calibratedAt - the board refused it (an offset over ${CAL_TEMP_MAX_OFFSET_C} °C from its own reading, or the sensor stuck, offline or mid-spike), or it took within the same second as the last calibration. The Live °C is the real check.`;
  }
}

/** Parse a typed number; null for anything that is not a finite number. Accepts a leading minus and a comma decimal. */
export function parseInput(s: string): number | null {
  const t = s.trim().replace(',', '.');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}
