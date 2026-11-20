/**
 * Every calibration command the app sends, as an app_events row (OPEN_WORK
 * E45 F2). Pure: builds the event, never sends or stores anything.
 *
 * ⚠️ WHY. The E44 audit found board 1c8f5733cfae carrying a `cal temp` trim of
 * about -7 C since 2026-11-08 18:36Z, and nobody could say who set it, when,
 * or against what: the app logged no calibration command, and the board's
 * Config reports no trim. A zero, a trim or a shunt change moves every
 * reading after it, so the moment and the value belong in the record next to
 * the data they change. One row per command, never rate-limited (the caller
 * passes windowMs 0), with the opcode, the value as sent and the board.
 *
 * Covered: the eight calibration opcodes (ZeroCurrent 0x10, CalVolts 0x13,
 * CalShunt 0x14, CalSelf 0x15, CalItc 0x16, CalReset 0x17, ZeroCurrentNoTemp
 * 0x1a, ZeroCurrentBenchOverride 0x1b, CalTemp 0x1c), and a remote-console
 * line (0x19) that starts with `cal ` (with an argument) or `zero` - the
 * Developer Mode terminal reaches the same calibration through the console.
 * 0x18 ZeroCurrentForce is retired and refused by the board; it is logged
 * like the rest if anything ever sends it.
 */
import { Command } from '../device/contract';

export interface CalibrationEvent {
  category: 'board';
  severity: 'info' | 'warning';
  code: string;
  message: string;
  detail: string;
  deviceId: string | null;
  windowMs: number;
}

const NAMES: Partial<Record<Command, { code: string; what: string; unit?: string; flag?: string }>> = {
  [Command.ZeroCurrent]:              { code: 'calibration.zero', what: 'zero (current channel)' },
  [Command.ZeroCurrentNoTemp]:        { code: 'calibration.zero_no_temp', what: 'zero without a temperature stamp' },
  [Command.ZeroCurrentBenchOverride]: { code: 'calibration.zero_bench_override', what: 'zero, bench override (no band)' },
  [Command.ZeroCurrentForce]:         { code: 'calibration.zero_force', what: 'zero force (retired opcode)' },
  [Command.CalVolts]:                 { code: 'calibration.cal_volts', what: 'cal volts', unit: 'V applied' },
  [Command.CalShunt]:                 { code: 'calibration.cal_shunt', what: 'cal shunt', unit: 'ohm', flag: '--ref' },
  [Command.CalSelf]:                  { code: 'calibration.cal_self', what: 'cal self', unit: 'mA', flag: '--bypass' },
  [Command.CalItc]:                   { code: 'calibration.cal_itc', what: 'cal itc', unit: 'counts/degC' },
  [Command.CalTemp]:                  { code: 'calibration.cal_temp', what: 'cal temp', unit: 'degC applied' },
  [Command.CalReset]:                 { code: 'calibration.cal_reset', what: 'cal reset (every calibration to defaults)' },
};

/** A console line that changes calibration: `cal <something>` or `zero...`. A bare `cal` only prints. */
export function isCalibrationConsoleLine(line: string): boolean {
  return /^\s*(cal\s+\S|zero\b)/i.test(line);
}

function hex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** The f32 (and optional flag byte) an argCal* frame carries, as sent. */
function argValue(arg: Uint8Array | undefined): { value: number | null; flag: boolean | null } {
  if (!arg || arg.length < 4) return { value: null, flag: null };
  const v = new DataView(arg.buffer, arg.byteOffset, arg.byteLength).getFloat32(0, true);
  // A float32 holds ~7 significant digits: print those, so 16.06 reads 16.06, not 16.059999.
  return { value: Number.isFinite(v) ? Number(v.toPrecision(7)) : null, flag: arg.length >= 5 ? arg[4] !== 0 : null };
}

/**
 * The app_events row for one command, or null when the command is not a
 * calibration (a SetTime, a sync, a console `crank floor`, ...). `error`
 * set means the send itself failed - logged as a warning, since the board
 * may or may not have acted on it.
 */
export function calibrationCommandEvent(
  cmd: Command, arg: Uint8Array | undefined, deviceId: string | null, error?: string | null,
): CalibrationEvent | null {
  const failed = error ? ` - the send FAILED (${error}); the board may not have acted on it` : '';
  const board = deviceId ?? 'unknown board';
  if (cmd === Command.ConsoleLine) {
    const line = arg ? String.fromCharCode(...Array.from(arg)) : '';
    if (!isCalibrationConsoleLine(line)) return null;
    return {
      category: 'board', severity: error ? 'warning' : 'info', code: 'calibration.console', windowMs: 0, deviceId,
      message: `Calibration console line "${line.trim()}" sent to ${board}${failed}.`,
      detail: JSON.stringify({ opcode: cmd, line: line.trim(), board: deviceId, error: error ?? null }),
    };
  }
  const n = NAMES[cmd];
  if (!n) return null;
  const { value, flag } = argValue(arg);
  const valueText = value != null ? ` ${value}${n.unit ? ` ${n.unit}` : ''}` : '';
  const flagText = flag && n.flag ? ` ${n.flag}` : '';
  return {
    category: 'board', severity: error ? 'warning' : 'info', code: n.code, windowMs: 0, deviceId,
    message: `Calibration command ${n.what}${valueText}${flagText} sent to ${board}${failed}.`,
    detail: JSON.stringify({
      opcode: cmd, command: n.what, value, unit: n.unit ?? null, flag: n.flag ? flag : null,
      arg: arg ? hex(arg) : null, board: deviceId, error: error ?? null,
    }),
  };
}
