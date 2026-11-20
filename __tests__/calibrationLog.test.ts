/**
 * Every calibration command the app sends becomes an app_events row with its
 * value and board, and a `cal temp` trim change becomes a CALIBRATION_CHANGE
 * point (OPEN_WORK E45 F2).
 *
 * The case behind it: board 1c8f5733cfae has carried about -7 C of `cal temp`
 * since 2026-11-08 18:36Z (E44) and no record says who set it or to what.
 */
import { Command } from '../src/device/contract';
import { argCalItc, argCalShunt, argCalTemp, argCalVolts, argCalSelf } from '../src/device/codec';
import { argConsoleLine } from '../src/device/consoleOut';
import { calibrationCommandEvent, isCalibrationConsoleLine } from '../src/domain/calibrationLog';
import { detectCalibrationChange, CALIBRATION_DETECTOR_VERSION } from '../src/lib/dq/detectCalibrationChange';

const DEV = '1c8f5733cfae';

describe('calibrationCommandEvent: one row per calibration opcode, with the value as sent', () => {
  test.each([
    [Command.ZeroCurrent, undefined, 'calibration.zero', 'zero (current channel)'],
    [Command.ZeroCurrentNoTemp, undefined, 'calibration.zero_no_temp', 'zero without a temperature stamp'],
    [Command.ZeroCurrentBenchOverride, undefined, 'calibration.zero_bench_override', 'zero, bench override (no band)'],
    [Command.CalReset, undefined, 'calibration.cal_reset', 'cal reset (every calibration to defaults)'],
  ])('opcode 0x%s with no argument', (cmd, arg, code, what) => {
    const e = calibrationCommandEvent(cmd as Command, arg, DEV)!;
    expect(e).toMatchObject({ category: 'board', severity: 'info', code, deviceId: DEV, windowMs: 0 });
    expect(e.message).toBe(`Calibration command ${what} sent to ${DEV}.`);
    expect(JSON.parse(e.detail)).toMatchObject({ opcode: cmd, value: null, board: DEV, error: null });
  });

  test('cal temp carries the applied temperature (the E44 case: a reference reading)', () => {
    const e = calibrationCommandEvent(Command.CalTemp, argCalTemp(16.06), DEV)!;
    expect(e.code).toBe('calibration.cal_temp');
    expect(e.message).toBe(`Calibration command cal temp 16.06 degC applied sent to ${DEV}.`);
    expect(JSON.parse(e.detail)).toMatchObject({ opcode: 0x1c, value: 16.06, unit: 'degC applied', arg: expect.any(String) });
  });

  test('cal itc, cal volts, cal shunt --ref and cal self --bypass carry their values and flags', () => {
    expect(calibrationCommandEvent(Command.CalItc, argCalItc(-7.5), DEV)!.message).toContain('cal itc -7.5 counts/degC');
    expect(calibrationCommandEvent(Command.CalVolts, argCalVolts(12.5), DEV)!.message).toContain('cal volts 12.5 V applied');
    const shunt = calibrationCommandEvent(Command.CalShunt, argCalShunt(0.0000988, true), DEV)!;
    expect(shunt.message).toContain('--ref');
    expect(JSON.parse(shunt.detail)).toMatchObject({ value: 0.0000988, flag: true });
    const self = calibrationCommandEvent(Command.CalSelf, argCalSelf(31, false), DEV)!;
    expect(self.message).not.toContain('--bypass');
    expect(JSON.parse(self.detail)).toMatchObject({ value: 31, flag: false });
  });

  test('a failed send is still recorded, as a warning saying the board may not have acted', () => {
    const e = calibrationCommandEvent(Command.ZeroCurrent, undefined, DEV, 'Not connected')!;
    expect(e.severity).toBe('warning');
    expect(e.message).toContain('the send FAILED (Not connected)');
  });

  test('the Developer Mode terminal: `cal ...` with an argument and `zero...` lines, nothing else', () => {
    expect(isCalibrationConsoleLine('cal temp 21.5')).toBe(true);
    expect(isCalibrationConsoleLine('  zero measure')).toBe(true);
    expect(isCalibrationConsoleLine('zero')).toBe(true);
    expect(isCalibrationConsoleLine('cal')).toBe(false);          // prints the calibration; changes nothing
    expect(isCalibrationConsoleLine('crank floor 50')).toBe(false);
    expect(isCalibrationConsoleLine('calendar')).toBe(false);
    const e = calibrationCommandEvent(Command.ConsoleLine, argConsoleLine('cal temp 21.5'), DEV)!;
    expect(e.code).toBe('calibration.console');
    expect(e.message).toBe(`Calibration console line "cal temp 21.5" sent to ${DEV}.`);
    expect(calibrationCommandEvent(Command.ConsoleLine, argConsoleLine('store'), DEV)).toBeNull();
  });

  test('commands that are not calibration are not logged here', () => {
    for (const c of [Command.SetTime, Command.Reboot, Command.ForceOcv, Command.ClearCranks]) {
      expect(calibrationCommandEvent(c, undefined, DEV)).toBeNull();
    }
  });
});

describe('detectCalibrationChange: the `cal temp` trim (v25 temp_trim_c) is a calibration field', () => {
  const base = { zero_counts: -347, v_gain_ppm: 0, v_offset_uv: 0, shunt_micro_ohm: 100, zeroed: 1, itc_counts_per_c: 0 };
  const input = (cal: any[]) => ({
    deviceId: DEV, fromS: 0, toS: 2e9, samples: [], cranks: [], linkEvents: [], estimator: [], calibration: cal,
    annotations: [],
  }) as any;

  test('version 2', () => { expect(CALIBRATION_DETECTOR_VERSION).toBe(2); });

  test('a trim that changes is a point with the values before and after', () => {
    const out = detectCalibrationChange(input([
      { read_at: 1_795_000_000, ...base, temp_trim_c: 0 },
      { read_at: 1_795_000_100, ...base, temp_trim_c: -7.1 },
    ]));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: 'CALIBRATION_CHANGE', from_s: 1_795_000_100,
      params: { changed: ['temp_trim_c'], before: { temp_trim_c: 0 }, after: { temp_trim_c: -7.1 } } });
  });

  test('a board starting to report its trim (NULL -> value) is NOT a change: nothing says when it was set', () => {
    expect(detectCalibrationChange(input([
      { read_at: 1_795_000_000, ...base, temp_trim_c: null },
      { read_at: 1_795_000_100, ...base, temp_trim_c: -7.1 },
      { read_at: 1_795_000_200, ...base },
    ]))).toEqual([]);
  });
});
