import { Command, BulkOp, BulkFrameType } from '../src/device/contract';

/**
 * ⚠️ A DUPLICATE ENUM VALUE COMPILES SILENTLY AND AIMS THE WRONG WEAPON.
 * `ForgetWifi` was 0x0a, which is `OtaBegin` — so sending it would have written
 * the opcode that STARTS A FIRMWARE TRANSFER, with whatever followed read as
 * its size and CRC. Nothing sent it, so it never fired, but the enum exists
 * precisely so that cannot happen.
 */
describe('Command opcodes are unique', () => {
  const entries = Object.entries(Command).filter(([, v]) => typeof v === 'number') as [string, number][];

  it('no two commands share a value', () => {
    const byValue = new Map<number, string[]>();
    for (const [name, v] of entries) byValue.set(v, [...(byValue.get(v) ?? []), name]);
    const clashes = [...byValue.entries()]
      .filter(([, names]) => names.length > 1)
      .map(([v, names]) => `0x${v.toString(16)}: ${names.join(' + ')}`);
    expect(clashes).toEqual([]);
  });

  it('pins the opcodes the firmware switch implements', () => {
    // These are a wire protocol shared with Ble.cpp's CMD_* constants. Changing
    // one renumbers a live device's meaning of the byte, so they are asserted
    // rather than left to drift.
    expect(Command.SetTime).toBe(0x01);
    expect(Command.ZeroCoulomb).toBe(0x02);
    expect(Command.ForceOcv).toBe(0x03);
    expect(Command.Reboot).toBe(0x04);
    expect(Command.OtaBegin).toBe(0x0a);
    expect(Command.SetDurableSeq).toBe(0x0e);
    expect(Command.ZeroCurrent).toBe(0x10);
    expect(Command.CalVolts).toBe(0x13);
    expect(Command.CalShunt).toBe(0x14);
    expect(Command.CalSelf).toBe(0x15);
    expect(Command.CalItc).toBe(0x16);
    expect(Command.CalReset).toBe(0x17);
    expect(Command.ZeroCurrentForce).toBe(0x18);
    expect(Command.ConsoleLine).toBe(0x19);
    expect(Command.ZeroCurrentNoTemp).toBe(0x1a);
    expect(Command.ZeroCurrentBenchOverride).toBe(0x1b);
    expect(Command.CalTemp).toBe(0x1c);
    expect(Command.SetSleepConfig).toBe(0x1d);
    expect(Command.SleepNow).toBe(0x1e);
  });

  it('BulkOp values are unique too', () => {
    const vals = Object.values(BulkOp).filter((v) => typeof v === 'number');
    expect(new Set(vals).size).toBe(vals.length);
  });
});

/**
 * ⚠️ SEVEN OF SIXTEEN WERE PINNED, AND SWAPPING OtaFinish WITH OtaAbort PASSED
 * EVERY TEST (W2-035 / W1-045). On hardware that swap ends every update by
 * sending CMD_OTA_ABORT after a complete transfer: the board throws the image
 * away, the app waits for state Ready, and reports "unconfirmed" for ever. So
 * every member of every wire enum is pinned, exhaustively: adding a member
 * without a row here fails, and so does hand-editing any literal.
 *
 * Cross-checked value by value against the firmware on 2026-10-01
 * (LukeVoelker/Senior-Design-2336-BatteryBuddy e6835d2, lib/Ble/src/Ble.cpp):
 *   CMD_* enum at :110-122, BULK_* at :207-208, FRAME_* at :209-210.
 * 0x05 FactoryReset is declared on both sides and logged-not-implemented on the
 * board (lead amendment A09).
 *
 * The five WiFi opcodes (firmware 0.35.0, docs/PLAN_WIFI_UPLINK.md 3.4) are
 * re-checked against the firmware's lib/Ble/src/Opcodes.h, whose
 * test/opcodes_vectors.cpp pins the same five: 0x06 StartWifiProv, 0x07 SetWifi
 * and 0x0F ForgetWifi keep the values they always had here, and 0x11
 * SetUplinkToken and 0x12 WifiTestNow are new. All five are HANDLED ONLY BY THE
 * wifi16 BUILD; a 4 MB build still logs them as unhandled, and the app sends
 * them only to a board that publishes GATT.WIFI.
 *
 * The six calibration opcodes 0x13-0x18 (firmware 0.36.0, PR #37 on
 * chrismalson1108's firmware remote, commit 1976199) are mirrored from the
 * firmware's lib/Ble/src/Opcodes.h CMD_CAL_* / CMD_ZERO_CURRENT_FORCE, which
 * test/opcodes_vectors.cpp pins with the same values AND the same whole frames
 * contractVectors.test.ts asserts here. 0x19 ConsoleLine (the remote console,
 * PR #37 commit 2f713ff) is pinned the same way, with its "help" frame.
 *
 * 0x1a ZeroCurrentNoTemp (firmware 0.37.0, CMD_ZERO_CURRENT_NO_TEMP) was
 * re-checked against the firmware's main on 2026-10-26: Opcodes.h and
 * test/opcodes_vectors.cpp (frame 1a00b7f1). 0x1b ZeroCurrentBenchOverride
 * (0.38.0, CMD_ZERO_CURRENT_BENCH_OVERRIDE) is added by a parallel firmware PR
 * with the same value; it is NOT 0x18, which stays retired.
 *
 * 0x1c CalTemp (`cal temp <degC>`, the board temperature sensor's offset,
 * firmware 0.39.0) was checked on 2026-10-26 against CMD_CAL_TEMP = 0x1C in
 * Opcodes.h on firmware branch cc/20261026-104810-58a9-cal-temp, whose
 * opcodes_vectors.cpp pins it. 0x1a/0x1b are the zero opcodes of app PR #74 /
 * firmware 0.37-0.38, which this value must not reuse.
 *
 * 0x1d SetSleepConfig and 0x1e SleepNow (firmware 0.48.0, deep sleep) were
 * checked on 2026-12-28 against CMD_SET_SLEEP_CONFIG / CMD_SLEEP_NOW in
 * Opcodes.h on firmware branch feat/diagnostics (7e17afe), whose
 * test/opcodes_vectors.cpp pins the whole frames 1d070130003c00050a2e78 and
 * 1e00733d that __tests__/sleepState.test.ts asserts here.
 */
const numeric = (e: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(e).filter(([, v]) => typeof v === 'number'));

describe('every wire enum is pinned exhaustively against Ble.cpp', () => {
  it('Command: all thirty', () => {
    expect(numeric(Command)).toEqual({
      SetTime: 0x01,
      ZeroCoulomb: 0x02,
      ForceOcv: 0x03,
      Reboot: 0x04,
      FactoryReset: 0x05,
      StartWifiProv: 0x06,
      SetWifi: 0x07,
      ClearCranks: 0x08,
      SetStreamRate: 0x09,
      OtaBegin: 0x0a,
      OtaFinish: 0x0b,
      OtaAbort: 0x0c,
      SetAckedSeq: 0x0d,
      SetDurableSeq: 0x0e,
      ForgetWifi: 0x0f,
      ZeroCurrent: 0x10,
      SetUplinkToken: 0x11,
      WifiTestNow: 0x12,
      CalVolts: 0x13,
      CalShunt: 0x14,
      CalSelf: 0x15,
      CalItc: 0x16,
      CalReset: 0x17,
      ZeroCurrentForce: 0x18,
      ConsoleLine: 0x19,
      ZeroCurrentNoTemp: 0x1a,
      ZeroCurrentBenchOverride: 0x1b,
      CalTemp: 0x1c,
      SetSleepConfig: 0x1d,
      SleepNow: 0x1e,
    });
  });

  it('BulkOp: all five, including the reserved Ack the firmware discards', () => {
    expect(numeric(BulkOp)).toEqual({
      ListCranks: 0x01,
      CrankWaveform: 0x02,
      Samples: 0x03,
      Ack: 0x10,
      Abort: 0x1f,
    });
  });

  it('BulkFrameType: all four', () => {
    expect(numeric(BulkFrameType)).toEqual({
      Header: 0x01,
      Chunk: 0x02,
      End: 0x03,
      Error: 0xff,
    });
  });

  it('the WiFi opcodes, one per line, and none of them near an OTA opcode', () => {
    // Kept as individual lines on purpose, like the OTA pair below: a failure names the opcode.
    expect(Command.StartWifiProv).toBe(0x06);
    expect(Command.SetWifi).toBe(0x07);
    expect(Command.ForgetWifi).toBe(0x0f);
    expect(Command.SetUplinkToken).toBe(0x11);
    expect(Command.WifiTestNow).toBe(0x12);
    const ota = [Command.OtaBegin, Command.OtaFinish, Command.OtaAbort] as number[];
    for (const w of [Command.StartWifiProv, Command.SetWifi, Command.ForgetWifi, Command.SetUplinkToken, Command.WifiTestNow]) {
      expect(ota).not.toContain(w);
    }
  });

  it('the calibration opcodes, one per line, and the forced zero is not the plain one', () => {
    expect(Command.CalVolts).toBe(0x13);
    expect(Command.CalShunt).toBe(0x14);
    expect(Command.CalSelf).toBe(0x15);
    expect(Command.CalItc).toBe(0x16);
    expect(Command.CalReset).toBe(0x17);
    expect(Command.ZeroCurrentForce).toBe(0x18);
    // ZeroCurrent (0x10) keeps the strict band; only 0x18 forces. A swap would
    // turn the diagnostics screen's ordinary zero into a forced one.
    expect(Command.ZeroCurrentForce).not.toBe(Command.ZeroCurrent);
    const ota = [Command.OtaBegin, Command.OtaFinish, Command.OtaAbort] as number[];
    for (const c of [Command.CalVolts, Command.CalShunt, Command.CalSelf, Command.CalItc, Command.CalReset, Command.ZeroCurrentForce]) {
      expect(ota).not.toContain(c);
    }
  });

  it('the three zeros are distinct, none is the retired 0x18, and none is near an OTA opcode', () => {
    expect(Command.ZeroCurrent).toBe(0x10);
    expect(Command.ZeroCurrentNoTemp).toBe(0x1a);
    expect(Command.ZeroCurrentBenchOverride).toBe(0x1b);
    const zeros = [Command.ZeroCurrent, Command.ZeroCurrentNoTemp, Command.ZeroCurrentBenchOverride] as number[];
    expect(new Set(zeros).size).toBe(3);
    // A swap with 0x10 would turn the ordinary zero into the unchecked one.
    expect(zeros).not.toContain(Command.ZeroCurrentForce);
    const ota = [Command.OtaBegin, Command.OtaFinish, Command.OtaAbort] as number[];
    for (const z of zeros) expect(ota).not.toContain(z);
  });

  it('CalTemp is 0x1c: not CalItc (the current drift slope), not a zero opcode, and on no OTA opcode', () => {
    expect(Command.CalTemp).toBe(0x1c);
    expect(Command.CalTemp).not.toBe(Command.CalItc);
    expect([0x10, 0x18, 0x1a, 0x1b]).not.toContain(Command.CalTemp);
    expect([Command.OtaBegin, Command.OtaFinish, Command.OtaAbort] as number[]).not.toContain(Command.CalTemp);
  });

  it('ConsoleLine is 0x19, after the calibration block and on no OTA opcode', () => {
    expect(Command.ConsoleLine).toBe(0x19);
    expect([Command.OtaBegin, Command.OtaFinish, Command.OtaAbort] as number[]).not.toContain(Command.ConsoleLine);
  });

  it('the two OTA opcodes adjacent to OtaBegin are the ones a swap would hide', () => {
    // Kept as individual lines on purpose: a failure here names the pair.
    expect(Command.OtaFinish).toBe(0x0b);
    expect(Command.OtaAbort).toBe(0x0c);
  });
});
