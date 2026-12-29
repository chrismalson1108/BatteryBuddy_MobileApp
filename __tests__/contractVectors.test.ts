/**
 * Cross-language contract test.
 *
 * ⚠️ THE TREE THESE VECTORS CAME FROM NO LONGER EXISTS, AND THERE IS NO WAY TO
 * REGENERATE THEM TODAY. They were produced by `firmware/test/gen_vectors.c`
 * against `firmware/main/bb_contract.h` - the embedded ESP-IDF prototype, which
 * was deleted in 24488c9 because it was dead code that had not shipped since
 * 2026-09-24. The LIVE firmware (LukeVoelker/Senior-Design-2336-BatteryBuddy)
 * has no equivalent generator: its `test/` holds host suites for Soc, CarState
 * and the rest, not a contract emitter.
 *
 * So treat these as FROZEN REGRESSION DATA, not as a live cross-check. They are
 * still worth having - they caught the app drifting from the bytes on the wire,
 * and the packets they cover have not moved - but the claim below that they
 * make the two halves "provably agree" is now only true of the halves as they
 * stood. Regenerating after a deliberate contract change needs a new generator
 * written against `lib/Ble/src/Ble.cpp` in the firmware repo. The old one is
 * recoverable from git history at 24488c9^.
 *
 * ⚠️ AND THEY DO NOT COVER RawEstimatorState, which is the packet that has
 * actually been changing - 80 -> 96 -> 104 -> 124 bytes. That one is pinned by
 * __tests__/rawStateFrameGrowth.test.ts, which tests the TypeScript side
 * against itself and therefore cannot catch the app and the board disagreeing.
 *
 * This test encodes the same values with the app's TypeScript codec and asserts
 * the bytes are identical.
 *
 * That makes the two halves of the device contract provably agree, without a
 * board on the bench. If someone changes a field on one side and not the other,
 * this fails — instead of the app connecting successfully to real hardware and
 * rendering plausible nonsense, which is the failure this is here to prevent.
 *
 * (The old regeneration command, kept so the history is legible - it cannot run
 * any more because the directory is gone:
 *   cd firmware/test && cc -I../main -o gen_vectors gen_vectors.c ../main/bb_crc.c && ./gen_vectors)
 */

import { argConsoleLine } from '../src/device/consoleOut';
import {
  BulkFrameType,
  BulkOp,
  Chemistry,
  Command,
  TFlag,
  WifiState,
  CFlag,
  CarState,
  OcvMethod,
  OtaState,
  CalFlag,
  DEVICE_WAVEFORM_SLOTS,
  RAW_STATE_LEGACY,
  SIZE,
  RawFlag, SaveResult, R_INT_NOT_MEASURED, measuredRInt,
  AdcFlag,
  itcApplied,
} from '../src/device/contract';
import FW from './fixtures/firmware_vectors.json';
import {
  argU32,
  bytesToBase64,
  base64ToBytes,
  crc16,
  decodeConfig,
  decodeCrankEvent,
  decodeDeviceInfo,
  decodeLogSamples,
  decodeStatus,
  decodeTelemetry,
  decodeWaveform,
  decodeBulkFrame,
  decodeOtaStatus,
  decodeRawState,
  encodeBulkFrame,
  encodeBulkRequest,
  encodeCommand,
  argCalVolts,
  argCalTemp,
  argCalShunt,
  argCalSelf,
  argCalItc,
  parseCalArg,
  encodeConfig,
  encodeCrankEvent,
  encodeDeviceInfo,
  encodeOtaStatus,
  encodeLogSamples,
  encodeRawState,
  encodeStatus,
  encodeTelemetry,
  encodeWaveform,
  captureRevFromFlags,
  rest8hFromFlags,
  lostClassFromFlags,
  lostClass,
  stampCrankFlags,
} from '../src/device/codec';
import { boardVerdict, ocvExtrapolate, ocvFormula, ocvFormulaInBand } from '../src/domain/restReadings';
import { looksLikeRelaxation } from '../src/domain/ocvFit';

/**
 * Emitted by firmware/test/gen_vectors.c — do not hand-edit.
 *
 * ⚠️ THESE ARE CONTRACT v1 FRAMES AND THAT IS NOW THEIR VALUE. The contract
 * moved to v2 when the crank record grew from 44 to 64 bytes, and a v1 board
 * must keep working: the app reads the device's version out of DeviceInfo and
 * picks the layout from it. So every assertion below passes v1 explicitly, and
 * together they are the regression test for "an older board still parses".
 */
const V1 = 1;
const VECTORS = {
  deviceInfo: '010100090000aabbcc010203a00fc80000000000000000000000000000009b55',
  telemetry: '01b287d612005513be00de5effff2efb45038b0242f5ffffc800dd82',
  // ⚠️ REGENERATED WHEN THE CONFIG DECODER WAS CORRECTED, AND THAT IS NOT A
  // WEAKENING. Bytes 24-33 used to carry current-channel trims the app made
  // up; the firmware's ConfigCallbacks reads bytes 1-11 on a write and ignores
  // everything after, deliberately - the device is the authority on its own
  // calibration. So those ten bytes were the app asserting agreement with
  // itself about fields the device never looks at, while the SAME offsets had
  // been carrying calibration provenance on the board for some time. They are
  // now sent as zero and the vector says so.
  config: '0101ee0248008c000097f1626400000024fafffffc08000000000000000000000000000000003fb0',
  status: '0103cc0a496d70756c73654c616200000000000000000000c0a80157000006120f0050340300e642',
  crankRecord: 'f4000000d8d600007b97f162a0f4bf00f04da800004751f4c5020000e41e000098012602000106000000fc06',
  waveform3: '2431e2ff162b58f878372c01',
  logSamples2: '0097f1624231ffffa2083e0310a5f162c0305cfe02feffff',
  cmdSetTime: '01040097f1620b53',
  bulkReqListCranks: '01f00000001024',
  bulkFrameChunk: '02070003000c0005deadbeef011197',
  crcOf123456789: '29b1',
} as const;

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((h) => parseInt(h, 16)));

describe('CRC agrees with the firmware', () => {
  it('produces the canonical CRC-16/CCITT-FALSE check value', () => {
    // 0x29B1 over "123456789" is the published check value for this polynomial
    // and init. If this passes, poly and seed match the firmware by definition.
    const bytes = new Uint8Array(Array.from('123456789', (c) => c.charCodeAt(0)));
    expect(crc16(bytes).toString(16).padStart(4, '0')).toBe(VECTORS.crcOf123456789);
  });
});

describe('encoders produce the firmware’s exact bytes', () => {
  it('DeviceInfo', () => {
    expect(hex(encodeDeviceInfo({
      contractVersion: 1, hardware: 'V1', firmware: '0.9.0',
      deviceId: 'aabbcc010203', sampleRateHz: 4000, crankCapacity: 200,
      // Byte 5 was spare before 0.19.0, so the pre-0.19 golden vector is a
      // zero there: this asserts that adding flashMb did NOT move the layout.
      flashMb: 0,
    }))).toBe(VECTORS.deviceInfo);
  });

  it('Telemetry', () => {
    expect(hex(encodeTelemetry({
      uptimeMs: 1234567,
      volts: 12.456789,
      amps: -0.04125,
      tempC: -12.34,
      soc: 0.837,
      soh: 0.651,
      netAh: -2.75,
      crankCount: 200,
      flags: TFlag.AT_REST | TFlag.SOC_VALID | TFlag.SOH_VALID | TFlag.CONFIG_VALID,
      receivedAt: 0,
    }, V1))).toBe(VECTORS.telemetry);
  });

  it('Config', () => {
    expect(hex(encodeConfig({
      chemistry: Chemistry.AGM,
      ratedCca: 750, ratedAh: 72, reserveCapacityMin: 140,
      installedAt: 1660000000, shuntMicroOhm: 100,
      vGainPpm: -1500, vOffsetUv: 2300,
      // ⚠️ THESE ARE READ-ONLY AND THE ENCODER SENDS ZERO FOR THEM, so the
      // vector changed when the decoder was corrected. That is right rather
      // than a weakening: ConfigCallbacks in the firmware reads bytes 1-11 and
      // ignores everything after, deliberately - "the device is the authority
      // on its own calibration, the app on the battery's nameplate". The old
      // bytes 24-33 were the app asserting agreement with itself about fields
      // the firmware never looks at, while the SAME offsets had been carrying
      // calibration provenance on the device for some time.
      calibratedAt: 1660000000, voltsCalibrated: true, zeroed: true,
      calibrationComplete: true, zeroTempC: 21,
      // Read-only too, and bytes 30-37 are sent as zero like the rest.
      adcFlagsPresent: true, crcProven: true, crcEnforced: true,
      reinits: 2, crcBad: 5, zeroCounts: -726,
    }, V1))).toBe(VECTORS.config);
  });

  it('Status', () => {
    expect(hex(encodeStatus({
      wifi: WifiState.Connected, ssid: 'ImpulseLab', rssi: -52,
      ip: '192.168.1.87', lastErrorCode: 0, uptimeMs: 987654, freeHeap: 210000,
    }, V1))).toBe(VECTORS.status);
  });

  it('CrankEvent', () => {
    expect(hex(encodeCrankEvent({
      seq: 244, uptimeMs: 55000, epochS: 1660000123,
      vRest: 12.58, vMin: 11.03, iPeak: -196,
      durationMs: 709, rInt: 0.007908, ccaEst: 408,
      tempC: 5.5, sampleCount: 256,
      // ⚠️ 0/0 KEEPS THE CANONICAL VECTOR BYTE-IDENTICAL. Bytes 40-41 carry the
      // waveform's time axis and were zero padding when this vector was
      // generated, so encoding zeros here is what the vector already says - the
      // frame does not move and the CRC does not change.
      bucketMs: 0, prePoints: 0,
      // A v1 frame carries none of these, and the encoder skips them when the
      // requested size is 44 - writing v_max at offset 42 would land on the CRC.
      vMax: null, iMax: null, iAtVmin: null,
      tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
      flags: CFlag.WAVEFORM_STORED | CFlag.TEMP_VALID,
    }, SIZE.CRANK_RECORD_V1))).toBe(VECTORS.crankRecord);
  });

  it('waveform samples', () => {
    expect(hex(encodeWaveform([
      { tMs: 0, volts: 12.58, amps: -3 },
      { tMs: 1, volts: 11.03, amps: -196 },
      { tMs: 2, volts: 14.2, amps: 30 },
    ]))).toBe(VECTORS.waveform3);
  });

  it('log samples', () => {
    expect(hex(encodeLogSamples([
      { epochS: 1660000000, volts: 12.61, amps: -0.1, tempC: 22.1, soc: 0.83 },
      { epochS: 1660003600, volts: 12.48, amps: -42, tempC: -5.1, soc: null },
    ]))).toBe(VECTORS.logSamples2);
  });

  it('command frame', () => {
    expect(hex(encodeCommand(Command.SetTime, argU32(1660000000)))).toBe(VECTORS.cmdSetTime);
  });

  /*
   * The calibration frames (firmware 0.36.0, PR #37, commit 1976199): whole
   * frames [op][argLen][f32 LE (+u8 flag)][crc16 LE] exactly as the firmware's
   * test/opcodes_vectors.cpp asserts them, so a change on either side breaks a
   * test on that side. Unlike the vectors above these come from a tree that
   * exists, and were checked against it, not merely against this encoder.
   */
  it.each([
    ['CalVolts(12.6)', () => encodeCommand(Command.CalVolts, argCalVolts(12.6)), '13049a9949415ff4'],
    ['CalShunt(0.0001, ref)', () => encodeCommand(Command.CalShunt, argCalShunt(0.0001, true)), '140517b7d13801b949'],
    ['CalSelf(45.5, bypass)', () => encodeCommand(Command.CalSelf, argCalSelf(45.5, true)), '1505000036420199f0'],
    ['CalItc(-70)', () => encodeCommand(Command.CalItc, argCalItc(-70)), '160400008cc288b7'],
    ['CalReset', () => encodeCommand(Command.CalReset), '1700eb87'],
    ['ZeroCurrentForce', () => encodeCommand(Command.ZeroCurrentForce), '1800d597'],
    // 0x1a: also the frame firmware test/opcodes_vectors.cpp asserts (0.37.0).
    ['ZeroCurrentNoTemp', () => encodeCommand(Command.ZeroCurrentNoTemp), '1a00b7f1'],
    // 0x1b (0.38.0): the same frame firmware test/opcodes_vectors.cpp asserts on
    // branch cc/20261026-104810-58a9 ("1b00 86c2", f09b07d).
    ['ZeroCurrentBenchOverride', () => encodeCommand(Command.ZeroCurrentBenchOverride), '1b0086c2'],
    // 0x1c CalTemp (0.39.0): the same frame firmware test/opcodes_vectors.cpp asserts on
    // branch cc/20261026-104810-58a9-cal-temp ("1c049a99d941 b729").
    ['CalTemp(27.2)', () => encodeCommand(Command.CalTemp, argCalTemp(27.2)), '1c049a99d941b729'],
  ])('calibration command frame %s', (_name, build, want) => {
    expect(hex(build())).toBe(want);
  });

  // The remote console (PR #37, 2f713ff): the line IS the arg, argLen its
  // length. The same frame firmware test/opcodes_vectors.cpp asserts.
  it('console line frame "help"', () => {
    expect(hex(encodeCommand(Command.ConsoleLine, argConsoleLine('help')))).toBe('190468656c702a49');
  });

  it('calibration args: refused as the board refuses, and read back as the board reads', () => {
    expect(() => argCalVolts(NaN)).toThrow(RangeError);
    expect(() => argCalItc(Infinity)).toThrow(RangeError);
    expect(hex(argCalShunt(0.0001, false))).toBe('17b7d13800');
    expect(hex(argCalTemp(27.2))).toBe('9a99d941');
    expect(() => argCalTemp(NaN)).toThrow(RangeError);
    expect(parseCalArg(Command.CalTemp, argCalTemp(27.2))).toEqual({ value: Math.fround(27.2), flag: false });
    expect(parseCalArg(Command.CalTemp, argCalShunt(27.2, true))).toBeNull();
    expect(parseCalArg(Command.CalShunt, argCalShunt(0.0001, true))).toEqual({ value: Math.fround(0.0001), flag: true });
    expect(parseCalArg(Command.CalItc, argCalItc(-70))).toEqual({ value: -70, flag: false });
    expect(parseCalArg(Command.CalReset, undefined)).toEqual({ value: 0, flag: false });
    // calcmd::parse: wrong length, a flag byte other than 0/1, NaN.
    expect(parseCalArg(Command.CalVolts, argCalShunt(12.6, true))).toBeNull();
    expect(parseCalArg(Command.CalShunt, unhex('17b7d13802'))).toBeNull();
    expect(parseCalArg(Command.CalVolts, unhex('0000c07f'))).toBeNull();
    expect(parseCalArg(Command.ZeroCurrentForce, unhex('00'))).toBeNull();
    expect(parseCalArg(Command.ZeroCurrent, undefined)).toBeNull();
    expect(parseCalArg(Command.ZeroCurrentNoTemp, undefined)).toBeNull();
    expect(parseCalArg(Command.ZeroCurrentBenchOverride, undefined)).toBeNull();
  });

  it('bulk request', () => {
    expect(hex(encodeBulkRequest(BulkOp.ListCranks, 240))).toBe(VECTORS.bulkReqListCranks);
  });

  it('bulk data frame', () => {
    expect(hex(encodeBulkFrame({
      type: BulkFrameType.Chunk, xferId: 7, chunkIndex: 3, totalChunks: 12,
      payload: new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x01]),
    }))).toBe(VECTORS.bulkFrameChunk);
  });
});

describe('decoders read the firmware’s bytes back correctly', () => {
  it('DeviceInfo', () => {
    const d = decodeDeviceInfo(unhex(VECTORS.deviceInfo));
    expect(d).toMatchObject({
      contractVersion: 1, hardware: 'V1', firmware: '0.9.0',
      deviceId: 'aabbcc010203', sampleRateHz: 4000, crankCapacity: 200,
      flashMb: 0,
    });
  });

  it('Telemetry, including the signed fields', () => {
    const t = decodeTelemetry(unhex(VECTORS.telemetry), 0);
    expect(t.uptimeMs).toBe(1234567);
    expect(t.volts).toBeCloseTo(12.456789, 6);
    expect(t.amps).toBeCloseTo(-0.04125, 6);   // negative current survives
    expect(t.tempC).toBeCloseTo(-12.34, 2);    // negative temperature survives
    expect(t.soc).toBeCloseTo(0.837, 3);
    expect(t.soh).toBeCloseTo(0.651, 3);
    expect(t.netAh).toBeCloseTo(-2.75, 3);
    expect(t.crankCount).toBe(200);
  });

  it('Config round-trips the nameplate', () => {
    const c = decodeConfig(unhex(VECTORS.config));
    expect(c).toMatchObject({
      chemistry: Chemistry.AGM, ratedCca: 750, ratedAh: 72,
      reserveCapacityMin: 140, installedAt: 1660000000,
      shuntMicroOhm: 100, vGainPpm: -1500, vOffsetUv: 2300,
    });
  });

  it('Config reads the calibration provenance the firmware actually sends', () => {
    // ⚠️ THE DECODER READ iGainPpm AND iOffsetUa FROM BYTES 24 AND 28, and the
    // firmware has been writing calibratedAt and a flag byte there. Nothing
    // consumed the misread values, so the drift was completely silent - and
    // the fact it hid is the one that matters: whether the current channel has
    // ever been zeroed. Without that, the coulomb counter integrates up to
    // +/-200 mA of amplifier offset, which is ~8% of a 64 Ah battery a day.
    // ⚠️ RESEAL AFTER PATCHING. Every frame carries a CRC-16 and decodeConfig
    // checks it, so a mutated vector is rejected before it is read — the seal
    // doing exactly its job.
    const reseal = (x: Uint8Array) => {
      new DataView(x.buffer, x.byteOffset, x.byteLength)
        .setUint16(x.length - 2, crc16(x, 0, x.length - 2), true);
      return x;
    };
    const b = new Uint8Array(unhex(VECTORS.config));
    b[24] = 0x00; b[25] = 0x36; b[26] = 0xf1; b[27] = 0x62;   // epoch
    b[28] = 0x02;                                              // zeroed only
    b[29] = 0x15;                                              // 21 degC
    const c = decodeConfig(reseal(b));
    expect(c.zeroed).toBe(true);
    expect(c.voltsCalibrated).toBe(false);
    expect(c.calibrationComplete).toBe(false);
    expect(c.zeroTempC).toBe(21);

    b[28] = 0x07;
    expect(decodeConfig(reseal(b)).calibrationComplete).toBe(true);

    // ⚠️ A ZERO TAKEN WITH A DEAD TEMPERATURE SENSOR STORES -128 AS UNKNOWN.
    // Reporting that as a real -128 degC would make every drift estimate wild.
    b[29] = 0x80;
    expect(decodeConfig(reseal(b)).zeroTempC).toBeNull();
  });

  it('Status, including the packed IPv4 address', () => {
    const s = decodeStatus(unhex(VECTORS.status));
    expect(s.wifi).toBe(WifiState.Connected);
    expect(s.ssid).toBe('ImpulseLab');
    expect(s.rssi).toBe(-52);
    expect(s.ip).toBe('192.168.1.87');
    expect(s.freeHeap).toBe(210000);
  });

  it('CrankEvent', () => {
    const k = decodeCrankEvent(unhex(VECTORS.crankRecord), 0, SIZE.CRANK_RECORD_V1);
    expect(k.seq).toBe(244);
    expect(k.epochS).toBe(1660000123);
    expect(k.vRest).toBeCloseTo(12.58, 4);
    expect(k.vMin).toBeCloseTo(11.03, 4);
    expect(k.iPeak).toBeCloseTo(-196, 3);
    expect(k.rInt).toBeCloseTo(0.007908, 7);
    expect(k.tempC).toBeCloseTo(5.5, 2);
    expect(k.sampleCount).toBe(256);
  });

  it('waveform samples', () => {
    const w = decodeWaveform(unhex(VECTORS.waveform3), 100);
    expect(w).toHaveLength(3);
    expect(w[1].volts).toBeCloseTo(11.03, 3);
    expect(w[1].amps).toBeCloseTo(-196, 1);
  });

  it('log samples, with unknown SoC surviving as null', () => {
    const g = decodeLogSamples(unhex(VECTORS.logSamples2));
    expect(g).toHaveLength(2);
    expect(g[0].soc).toBeCloseTo(0.83, 3);
    expect(g[1].soc).toBeNull();
    expect(g[1].tempC).toBeCloseTo(-5.1, 2);
  });
});

describe('the CRC actually guards the link', () => {
  it('rejects a frame with a flipped bit', () => {
    const bad = unhex(VECTORS.telemetry);
    bad[6] ^= 0x01; // corrupt one byte of the voltage field
    expect(() => decodeTelemetry(bad)).toThrow(/CRC mismatch/);
  });

  it('rejects a truncated frame rather than reading past the end', () => {
    expect(() => decodeTelemetry(unhex(VECTORS.telemetry).subarray(0, 20)))
      .toThrow(/expected 28 bytes/);
  });

  it('rejects a frame from a different contract version', () => {
    const bad = unhex(VECTORS.telemetry);
    bad[0] = 99;
    // Re-seal so the CRC is valid and only the version is wrong — otherwise this
    // would pass for the wrong reason.
    const c = crc16(bad, 0, 26);
    bad[26] = c & 0xff;
    bad[27] = c >> 8;
    expect(() => decodeTelemetry(bad)).toThrow(/contract v99/);
  });
});

describe('base64 round-trip (react-native-ble-plx hands values over as base64)', () => {
  it('survives every byte value', () => {
    const all = new Uint8Array(256);
    for (let i = 0; i < 256; i++) all[i] = i;
    expect(hex(base64ToBytes(bytesToBase64(all)))).toBe(hex(all));
  });

  it.each([0, 1, 2, 3, 27, 28, 40, 44])('round-trips a %i-byte frame', (n) => {
    const b = new Uint8Array(n);
    for (let i = 0; i < n; i++) b[i] = (i * 37 + 11) & 0xff;
    expect(hex(base64ToBytes(bytesToBase64(b)))).toBe(hex(b));
  });

  it('round-trips a real telemetry frame the way the BLE stack will', () => {
    const frame = unhex(VECTORS.telemetry);
    expect(() => decodeTelemetry(base64ToBytes(bytesToBase64(frame)))).not.toThrow();
  });
});

/**
 * The waveform's time axis. ⚠️ THE DEVICE REPORTS IT NOW BECAUSE THE APP'S
 * GUESS BECAME UNSOUND. decodeWaveform used to spread the points evenly across
 * durationMs, which assumed a fixed bucket width and a record that starts at
 * the trigger. Neither holds: the firmware halves its bucket width when the
 * 256-point buffer fills, and it prepends a pre-trigger history because the
 * detector cannot fire until the crank is already ~80 ms old.
 */
describe('waveform time axis', () => {
  // 6 points: 2 before the trigger, 4 after, 4 ms apart.
  const blob = (() => {
    const b = new Uint8Array(6 * 4);
    const dv = new DataView(b.buffer);
    [12600, 12580, 9000, 7000, 8000, 9500].forEach((mv, i) => {
      dv.setUint16(i * 4, mv, true);
      dv.setInt16(i * 4 + 2, -i * 100, true);
    });
    return b;
  })();

  it('puts the pre-trigger points at NEGATIVE times', () => {
    const w = decodeWaveform(blob, 999, 4, 2);
    expect(w.map((p) => p.tMs)).toEqual([-8, -4, 0, 4, 8, 12]);
    // t=0 is the trigger, and the two points before it are the battery as it
    // was — which is the whole reason the pre-trigger ring exists.
    expect(w[0].volts).toBeCloseTo(12.6, 3);
  });

  it('honours the reported bucket width instead of durationMs', () => {
    // durationMs is deliberately absurd here: if it leaked into the axis the
    // spacing would not be 4 ms.
    const w = decodeWaveform(blob, 99999, 4, 0);
    expect(w.map((p) => p.tMs)).toEqual([0, 4, 8, 12, 16, 20]);
  });

  it('falls back to the old estimate when the device reports no axis', () => {
    // Firmware older than the field sends 0, which decodes to null. Those
    // records must keep rendering exactly as they did before.
    const w = decodeWaveform(blob, 100, null, 0);
    expect(w[0].tMs).toBe(0);
    expect(w[w.length - 1].tMs).toBe(100);
    expect(decodeWaveform(blob, 100)).toEqual(w);
  });

  it('round-trips the axis through a crank record without moving the frame', () => {
    // The canonical vector is a v1 (44-byte) record, so it must be decoded as
    // one - at 64 the decoder would read past its end.
    const e = decodeCrankEvent(unhex(VECTORS.crankRecord), 0, SIZE.CRANK_RECORD_V1);
    // The canonical vector predates the field, so it must decode as "no axis".
    expect(e.bucketMs).toBeNull();
    expect(e.prePoints).toBe(0);
    // And a record that DOES carry one survives an encode/decode round trip.
    // 0.256 ms is the device's default — one ADC conversion per point — and it
    // is the case a whole-millisecond wire field could not have represented.
    const withAxis = { ...e, bucketMs: 0.256, prePoints: 32 };
    const back = decodeCrankEvent(encodeCrankEvent(withAxis));
    expect(back.bucketMs).toBeCloseTo(0.256, 6);
    expect(back.prePoints).toBe(32);
    // 1.024 ms (four conversions) must survive too — rounding it to 1 ms is
    // the 2.4 % stretch these bytes exist to prevent.
    const four = decodeCrankEvent(encodeCrankEvent({ ...e, bucketMs: 1.024, prePoints: 0 }));
    expect(four.bucketMs).toBeCloseTo(1.024, 6);
  });

  /**
   * A resistance the board could not measure (current clipped, dI too small)
   * is NaN on the board. packCrank used to cast it to uint32 - 0 on the wire -
   * and the app showed a 0-ohm crank, which no lead-acid battery produces.
   * Both sides now use R_INT_NOT_MEASURED (the firmware's half is on its
   * branch fix/rint-nan-sentinel until merged).
   */
  it('r_int "not measured" is 0xFFFFFFFF on the wire and null in the app, both ways', () => {
    expect(R_INT_NOT_MEASURED).toBe(0xffffffff);
    const e = decodeCrankEvent(unhex(VECTORS.crankRecord), 0, SIZE.CRANK_RECORD_V1);
    for (const rInt of [null, NaN, Infinity, 0, -0.001]) {
      const bytes = encodeCrankEvent({ ...e, rInt });
      expect(new DataView(bytes.buffer).getUint32(28, true)).toBe(0xffffffff);
      expect(decodeCrankEvent(bytes).rInt).toBeNull();
    }
    // A real reading still survives exactly.
    expect(decodeCrankEvent(encodeCrankEvent({ ...e, rInt: 0.005123 })).rInt).toBeCloseTo(0.005123, 9);
    // The 0 every board flashed before the sentinel sends for its NaN decodes
    // as not measured too, never as a 0-ohm reading.
    const legacy = encodeCrankEvent({ ...e, rInt: 0.005 });
    new DataView(legacy.buffer).setUint32(28, 0, true);
    new DataView(legacy.buffer).setUint16(legacy.length - 2, crc16(legacy, 0, legacy.length - 2), true);
    expect(decodeCrankEvent(legacy).rInt).toBeNull();
  });

  /**
   * The window between the firmware and the app OTA: a phone on an older JS
   * build divides the sentinel like any reading and stores / pushes 4294.97
   * ohm. Every read of a stored or pulled row goes through measuredRInt.
   */
  it('a stored r_int at the sentinel (4294.97 ohm, from an old app) reads as not measured', () => {
    const oldAppValue = 0xffffffff / 1e6;
    expect(measuredRInt(oldAppValue)).toBeNull();
    expect(measuredRInt(4294.967294)).toBeNull();   // the firmware's saturated ceiling
    for (const v of [null, undefined, NaN, Infinity, 0, -0.004]) expect(measuredRInt(v)).toBeNull();
    expect(measuredRInt(0.005123)).toBe(0.005123);
  });
});

/**
 * cross:APP-01 (W2-099, W2-092). The numbers that encode protocol facts are
 * named in contract.ts rather than repeated as literals in the codec, and the
 * names are pinned here so a future frame growth cannot move one copy and not
 * the other - which is exactly what happened to the RawState CRC once.
 */
describe('contract constants the codec reads instead of literals', () => {
  it('RawState is 124 bytes today and three older lengths still decode', () => {
    expect(SIZE.RAW_STATE).toBe(124);
    expect(RAW_STATE_LEGACY).toEqual([80, 96, 104]);
  });

  it('the Config calibration flag bits match byte 28 as the firmware packs it', () => {
    // Ble.cpp publishConfig: voltsCalibrated 0x01 | hasZero 0x02 | complete 0x04.
    expect(CalFlag.VOLTS_CALIBRATED).toBe(1);
    expect(CalFlag.ZEROED).toBe(2);
    expect(CalFlag.COMPLETE).toBe(4);
  });

  it('the board keeps twelve waveforms on flash (kMaxCranksOnDisk), not eight', () => {
    // DeviceInfo byte 14 is the RAM summary ring (kCrankCapacity = 8) and keeps
    // that meaning so older firmware stays correct; the retrievable depth is a
    // separate contract constant.
    expect(DEVICE_WAVEFORM_SLOTS).toBe(12);
  });
});

/**
 * fw:FW-08. Firmware 0.28 fills Config bytes 30-37, which every earlier board
 * sends as zero, with ADC provenance: byte 30 flags (bit7 FIELDS_PRESENT, bit0
 * crcProven, bit1 crcEnforced), 31 reinits, 32-33 crcBad, 34-35 the current
 * zero in counts. The app reads them ONLY when bit7 is set.
 */
describe('Config spare bytes 30-37 (ADC provenance, gated on bit 7)', () => {
  const reseal = (x: Uint8Array) => {
    new DataView(x.buffer, x.byteOffset, x.byteLength)
      .setUint16(x.length - 2, crc16(x, 0, x.length - 2), true);
    return x;
  };

  it('the existing golden (bytes 30-37 zero) still decodes, with every new field null', () => {
    const c = decodeConfig(unhex(VECTORS.config));
    expect(c.adcFlagsPresent).toBe(false);
    expect(c.crcProven).toBeNull();
    expect(c.crcEnforced).toBeNull();
    expect(c.reinits).toBeNull();
    expect(c.crcBad).toBeNull();
    expect(c.zeroCounts).toBeNull();
  });

  it('the shared-contract golden: 30=0x83 31=0x02 32-33=0x0005 34-35=0xfd2a', () => {
    const b = new Uint8Array(unhex(VECTORS.config));
    b[30] = 0x83; b[31] = 0x02;
    b[32] = 0x05; b[33] = 0x00;
    b[34] = 0x2a; b[35] = 0xfd;
    const c = decodeConfig(reseal(b));
    expect(c.adcFlagsPresent).toBe(true);
    expect(c.crcProven).toBe(true);
    expect(c.crcEnforced).toBe(true);
    expect(c.reinits).toBe(2);
    expect(c.crcBad).toBe(5);
    expect(c.zeroCounts).toBe(-726);
  });

  it('bit 7 clear with other bits set is still "not reported" - never a guess', () => {
    const b = new Uint8Array(unhex(VECTORS.config));
    b[30] = 0x03; b[31] = 0x09;
    const c = decodeConfig(reseal(b));
    expect(c.adcFlagsPresent).toBe(false);
    expect(c.crcProven).toBeNull();
    expect(c.reinits).toBeNull();
  });

  it('the chemistry byte is kept raw - an out-of-range value is NOT silently Flooded', () => {
    // appB:APP-CHEM item 3 as the lane instruction has it: the decoder is a
    // faithful wire reader; validating 0-3 is the consumer's job (isChemistry).
    const b = new Uint8Array(unhex(VECTORS.config));
    b[1] = 9;
    expect(decodeConfig(reseal(b)).chemistry).toBe(9);
  });
});

describe('crank flag bits, including the 0.28 SAMPLES_LOST', () => {
  it('pins every CFlag value against CrankRecord.h', () => {
    // REST_8H (0x80) is allocated app-first (plan 4.1, B1.4): the firmware's
    // kCflagRest8h arrives with B4.7 and must take this same value. Bits 0-6
    // are CrankRecord.h's today.
    expect(CFlag).toEqual({
      CURRENT_CLIPPED: 0x01, WAVEFORM_STORED: 0x02, TEMP_VALID: 0x04,
      REST_UNCERTAIN: 0x08, NO_START: 0x10, PRE_SIGN_FIX: 0x20, SAMPLES_LOST: 0x40,
      REST_8H: 0x80,
    });
  });
});

/* ====================================================================== *
 * THE SECOND VECTOR BLOCK: firmware 0.28's packets (fw:FW-15 / appA:X-01).
 *
 * The v1 goldens above are frozen regression data from a deleted tree. These
 * are the packets that have actually changed since - RawState at 124 bytes,
 * Config with bytes 30-37, Status with a reset reason, telemetry with its
 * sentinels, OTA_STATUS, the bulk Header/End/Error frames, the two-argument
 * Samples request, DeviceInfo with flashMb - plus a SECOND crank record whose
 * every field is distinct and non-zero (iAtVmin != iPeak, tVminMs !=
 * tIpeakMs), because the firmwareRoundTrip crank has equal pairs and a swap
 * of those fields is invisible to it (lead amendment B17).
 *
 * ⚠️ THE HEX IS THE CONTRACT. The firmware's test/wire_vectors.cpp asserts the
 * identical literals from its own packers. Neither side regenerates from the
 * other; if a literal must change, it changes in both repos in one PR.
 * ====================================================================== */
const FWV = FW.vectors;

describe('firmware 0.28 goldens decode field for field', () => {
  it('DeviceInfo with flashMb set, firmware 0.28.0, the 8-slot RAM ring and 3906 Hz', () => {
    const d = decodeDeviceInfo(unhex(FWV.deviceInfoFlash.hex));
    expect(d).toEqual({
      contractVersion: 2, hardware: 'V1', firmware: '0.28.0',
      deviceId: '441d645096ae', sampleRateHz: 3906, crankCapacity: 8, flashMb: 4,
      // Bytes 16-29 are zero: firmware before 0.29 has no report, and the
      // golden is byte-identical to what it was before the report existed.
      lastReset: null,
    });
  });

  /* ------------------------------------------------------------------ *
   * The crash report, DeviceInfo bytes 16-29 (firmware 0.29, CrashReport.h).
   * The hex and every expected value are the FIRMWARE's, copied from its
   * test/crashreport_vectors.cpp JSON block; the app lane does not derive
   * them. If one of these fails, the two repos disagree about the wire.
   * ------------------------------------------------------------------ */
  describe('the crash report in DeviceInfo bytes 16-29', () => {
    const V = FWV.deviceInfoCrash;

    it('decodes the fw-diag golden to exactly the fields the firmware vector asserts', () => {
      const d = decodeDeviceInfo(unhex(V.hex));
      // Bytes 0-15 are untouched by the report.
      expect(d).toMatchObject({
        contractVersion: 2, hardware: 'V1', firmware: '0.28.0',
        deviceId: '441d645096ae', sampleRateHz: 3906, crankCapacity: 8, flashMb: 4,
      });
      const r = d.lastReset!;
      expect(r).not.toBeNull();
      expect(r.resetReason).toBe(V.report.resetReason);          // 6 TASK_WDT
      expect(r.flags).toBe(V.report.flags);                      // 0x8f
      expect(r.coreSummaryOk).toBe(true);
      expect(r.crumbsValid).toBe(true);
      expect(r.starvedLoop).toBe(true);
      expect(r.starvedSampler).toBe(false);
      expect(r.starvedIdle0).toBe(false);
      expect(r.coredumpStale).toBe(false);
      expect(r.wasConnected).toBe(true);
      expect(r.loopPhase).toBe(V.report.loopPhase);              // 4 BleBulk
      expect(r.blePhase).toBe(V.report.blePhase);                // 13 NotifyBulk
      expect(r.samplerPhase).toBe(V.report.samplerPhase);        // 2 WaitDrdy
      expect(r.bulkOp).toBe(V.report.bulkOp);                    // 3 Samples
      expect(r.excPc).toBe(V.report.excPc);                      // 0x400D2130
      expect(r.excPc!.toString(16)).toBe('400d2130');
      // Deciseconds on the wire, seconds in the app: 110 -> 11.0 s, 103 -> 10.3 s.
      expect(r.sinceConnectS).toBeCloseTo(V.report.dsSinceConnect / 10, 9);
      expect(r.sinceBulkS).toBeCloseTo(V.report.dsSinceBulk / 10, 9);
    });

    it('the firmware vector agrees with the lane brief about the report', () => {
      // Pinned from the plan so a regenerated fixture that drifts is noticed.
      expect(V.report).toEqual({
        resetReason: 6, flags: 0x8f, loopPhase: 4, blePhase: 13, samplerPhase: 2, bulkOp: 3,
        excPc: 0x400D2130, dsSinceConnect: 110, dsSinceBulk: 103,
      });
    });

    it('bytes 0-15 and the report are the only difference from deviceInfoFlash; the CRC moved', () => {
      const a = unhex(FWV.deviceInfoFlash.hex);
      const b = unhex(V.hex);
      expect(hex(a.subarray(0, 16))).toBe(hex(b.subarray(0, 16)));
      expect(hex(b.subarray(16, 30))).toBe('068f040d020330210d406e006700');
      expect(hex(a.subarray(30))).not.toBe(hex(b.subarray(30)));
      expect(crc16(b, 0, 30)).toBe(0x2650);   // bytes 30-31 are 50 26, little-endian
    });

    it('encodeDeviceInfo round-trips the report to the identical hex', () => {
      const d = decodeDeviceInfo(unhex(V.hex));
      expect(hex(encodeDeviceInfo(d))).toBe(V.hex);
      // ...and the report-less frame still encodes to the report-less golden.
      expect(hex(encodeDeviceInfo(decodeDeviceInfo(unhex(FWV.deviceInfoFlash.hex))))).toBe(FWV.deviceInfoFlash.hex);
    });

    it('byte 17 bit0 clear is "firmware before 0.29": lastReset null on every older golden', () => {
      expect(decodeDeviceInfo(unhex(VECTORS.deviceInfo)).lastReset).toBeNull();
      expect(decodeDeviceInfo(unhex(FWV.deviceInfoFlash.hex)).lastReset).toBeNull();
      // A byte-17 pattern with the PRESENT bit clear but others set is still
      // "no report": only bit0 says the firmware wrote these bytes.
      const b = unhex(V.hex);
      b[17] = 0x8e;
      new DataView(b.buffer).setUint16(30, crc16(b, 0, 30), true);
      expect(decodeDeviceInfo(b).lastReset).toBeNull();
    });

    it('the sentinels: 0xFFFF deciseconds and excPc 0 decode to null, never to a number', () => {
      const b = unhex(V.hex);
      b[22] = b[23] = b[24] = b[25] = 0;            // excPc 0: no core dump summary
      b[26] = b[27] = 0xff;                          // dsSinceConnect unknown
      b[28] = 0xfe; b[29] = 0xff;                    // dsSinceBulk saturated at 0xFFFE
      new DataView(b.buffer).setUint16(30, crc16(b, 0, 30), true);
      const r = decodeDeviceInfo(b).lastReset!;
      expect(r.excPc).toBeNull();
      expect(r.sinceConnectS).toBeNull();
      expect(r.sinceBulkS).toBeCloseTo(6553.4, 9);
      expect(hex(encodeDeviceInfo(decodeDeviceInfo(b)))).toBe(hex(b));
    });
  });

  it('the second crank record: every field distinct, both new pairs told apart', () => {
    const k = decodeCrankEvent(unhex(FWV.crankRecord2.hex), 0, SIZE.CRANK_RECORD);
    expect(k.seq).toBe(2);
    expect(k.uptimeMs).toBe(123456);
    expect(k.epochS).toBe(1790293999);
    expect(k.vRest).toBeCloseTo(12.345, 6);
    expect(k.vMin).toBeCloseTo(7.125, 6);
    expect(k.vMax).toBeCloseTo(14.375, 6);
    expect(k.iPeak).toBeCloseTo(-612.5, 6);
    expect(k.iMax).toBeCloseTo(83.5, 6);
    // ⚠️ NOT EQUAL TO iPeak - that is the whole point of this vector.
    expect(k.iAtVmin).toBeCloseTo(-598.25, 6);
    expect(k.iAtVmin).not.toBeCloseTo(k.iPeak, 1);
    expect(k.durationMs).toBe(1402);
    expect(k.rInt).toBeCloseTo(0.00873, 9);
    expect(k.ccaEst).toBe(611);
    expect(k.tempC).toBeCloseTo(24.5, 2);
    expect(k.sampleCount).toBe(5471);
    expect(k.bucketMs).toBeCloseTo(0.512, 6);
    expect(k.prePoints).toBe(488);
    expect(k.tVminMs).toBe(-187);
    expect(k.tIpeakMs).toBe(-203);
    expect(k.tRecoverMs).toBe(811);
    expect(k.tCatchMs).toBe(905);
    expect(k.flags).toBe(CFlag.WAVEFORM_STORED | CFlag.TEMP_VALID | CFlag.SAMPLES_LOST);
  });

  it('RawState 0.30.0: STORE_HEALTH (0x04) carries the storage health in bytes 75, 93-95, 121', () => {
    const r = decodeRawState(unhex(FWV.rawStateStoreHealth.hex));
    expect(r.flags & RawFlag.STORE_HEALTH).toBe(RawFlag.STORE_HEALTH);
    expect(r.reboots).toBe(440);
    expect(r.storage).toEqual({
      freeBlocks: 61, freeMinBlocks: 52, wavesStored: 12,
      lastSaveResult: SaveResult.RefusedSpace, savesRefused: 3,
    });
    // Round trip: the encoder writes exactly the firmware's bytes.
    expect(hex(encodeRawState(r))).toBe(FWV.rawStateStoreHealth.hex);
  });

  // Mirrors the firmware 0.31.0 block in test/wire_vectors.cpp: kRawRinJump is
  // 0x08, collides with no earlier bit, and "every byte but 2 and the CRC is
  // unchanged". The firmware emits no golden for it, so the frame is a firmware
  // golden with bit 3 set and the CRC resealed.
  it('RawState 0.31.0: RIN_JUMP (0x08) is byte 2 bit 3 and moves nothing else', () => {
    expect(RawFlag.RIN_JUMP).toBe(0x08);
    expect(RawFlag.RIN_JUMP & (RawFlag.ESTIMATORS_RAN | RawFlag.PARK_REST_IS_NET | RawFlag.STORE_HEALTH)).toBe(0);

    const base = unhex(FWV.rawStateStoreHealth.hex);
    const jumped = base.slice();
    jumped[2] |= RawFlag.RIN_JUMP;
    new DataView(jumped.buffer).setUint16(jumped.length - 2, crc16(jumped, 0, jumped.length - 2), true);
    for (let i = 0; i < base.length - 2; i++) {
      if (i !== 2) expect([i, jumped[i]]).toEqual([i, base[i]]);
    }
    expect(jumped[2]).toBe(0x0f);

    const a = decodeRawState(base);
    const b = decodeRawState(jumped);
    expect(a.rinJump).toBe(false);
    expect(b.rinJump).toBe(true);
    // Every other decoded field, including the earlier byte-2 bits and the
    // STORE_HEALTH report, reads exactly as it did without the bit.
    expect({ ...b, flags: a.flags, rinJump: a.rinJump }).toEqual(a);
    // Round trip: the encoder carries the bit back out byte-exact.
    expect(hex(encodeRawState(b))).toBe(hex(jumped));
  });

  it('RawState before 0.31.0 decodes RIN_JUMP false, and byte 2 == 0 (before 0.28) null', () => {
    expect(decodeRawState(unhex(FWV.rawState124.hex)).rinJump).toBe(false);
    const pre028 = unhex(FWV.rawState124.hex);
    pre028[2] = 0;
    new DataView(pre028.buffer).setUint16(pre028.length - 2, crc16(pre028, 0, pre028.length - 2), true);
    expect(decodeRawState(pre028).rinJump).toBeNull();
  });

  it('RawState before 0.30.0 (flag clear) has NO storage report - not "0 blocks free"', () => {
    expect(decodeRawState(unhex(FWV.rawState124.hex)).storage).toBeNull();
  });

  it('RawState 124 B: byte 2 = 0x01, byte 3 = Resting, 73-74 = 50 Ah, 100-103 = min heap', () => {
    const b = unhex(FWV.rawState124.hex);
    expect(b.length).toBe(SIZE.RAW_STATE);
    const r = decodeRawState(b);
    expect(r.version).toBe(1);
    expect(r.anchored).toBe(true);
    expect(r.flags).toBe(0x01);
    expect(r.estimatorsRan).toBe(true);
    expect(r.parkRestIsNet).toBe(false);
    expect(r.carState).toBe(CarState.Resting);
    expect(r.tripChgAs).toBeCloseTo(4820.5, 3);
    expect(r.tripDsgAs).toBeCloseTo(-1260.25, 3);
    expect(r.gainsChg.map((g) => +g.toFixed(2))).toEqual([0.70, 0.80, 0.91, 0.88]);
    expect(r.gainsDsg.map((g) => +g.toFixed(2))).toEqual([0.93, 0.95, 0.97, 0.99]);
    expect(r.lastOcvVolts).toBeCloseTo(12.55, 5);
    expect(r.lastOcvTempC).toBeCloseTo(21.5, 5);
    expect(r.lastOcvEpoch).toBe(1790290000);
    expect(r.lastOcvRestedS).toBe(7200);
    expect(r.stateSavedAt).toBe(1790293000);
    expect(r.reboots).toBe(15);
    expect(r.ratedCca).toBe(625);
    expect(r.ocvMethod).toBe(OcvMethod.SettledTerminal);
    expect(r.capacityAh).toBe(50);
    expect(r.ocvV0).toBeCloseTo(12.264, 5);
    expect(r.ocvV1).toBeCloseTo(12.296, 5);
    expect(r.ocvV2).toBeCloseTo(12.310, 5);
    expect(r.ocvExtrapolated).toBeCloseTo(12.3209, 5);
    expect(r.resting).toBe(true);
    expect(r.restedS).toBe(3900);
    expect(r.minFreeHeap).toBe(123456);
    expect(r.parkAs).toBeCloseTo(-240, 3);
    expect(r.parkSeconds).toBe(7500);
    expect(r.parkRestAs).toBeCloseTo(-180, 3);
    expect(r.parkRestSeconds).toBe(7200);
    expect(r.parkOpen).toBe(true);
    // The seqlock field live::RawState.seq is NOT on the wire - nothing here
    // is it, and the frame is exactly SIZE.RAW_STATE.
  });

  it('Config 0.28: byte 29 NaN sentinel, ADC provenance at 30-37, nameplate unchanged', () => {
    const c = decodeConfig(unhex(FWV.config028.hex));
    expect(c).toMatchObject({
      chemistry: Chemistry.AGM, ratedCca: 750, ratedAh: 72, reserveCapacityMin: 140,
      installedAt: 1660000000, shuntMicroOhm: 100, vGainPpm: -1500, vOffsetUv: 2300,
      calibratedAt: 1660000000, voltsCalibrated: true, zeroed: true, calibrationComplete: true,
      zeroTempC: null,
      adcFlagsPresent: true, crcProven: true, crcEnforced: true, reinits: 2, crcBad: 5, zeroCounts: -726,
    });
  });

  it('Status with esp_reset_reason() = 6 (TASK_WDT) at bytes 28-29', () => {
    const s = decodeStatus(unhex(FWV.statusReset6.hex));
    // RE-PINNED 0.47.0 (OPEN_WORK E45 F2): decodeStatus now names the bytes
    // 4-23 extension, and a board before 0.47 (byte 4 = 0) reports none of it
    // - null, never "trim 0" or "0 rows dropped".
    expect(s).toEqual({
      wifi: WifiState.Disabled, ssid: null, rssi: null, ip: null, lastErrorCode: 6, uptimeMs: 12300, freeHeap: 90000,
      tempTrimC: null, unsyncedBoots: null, largestFreeBlock: null, minFreeHeap: null,
      preSyncRestamped: null, preSyncDropped: null, preSyncHolding: null,
    });
  });

  it('Status bytes 4-23 (firmware 0.47.0): the cal temp trim, the heap block and low-water, pre-sync rows', () => {
    const s = decodeStatus(unhex(FWV.statusExt047.hex));
    expect(s).toEqual({
      wifi: WifiState.Disabled, ssid: null, rssi: null, ip: null, lastErrorCode: 1, uptimeMs: 86400000, freeHeap: 14848,
      tempTrimC: -7.1, unsyncedBoots: 2, largestFreeBlock: 10228, minFreeHeap: 5900,
      preSyncRestamped: 3, preSyncDropped: 0, preSyncHolding: false,
    });
    const h = decodeStatus(unhex(FWV.statusExt047Holding.hex));
    // No parked largest-block sample yet: null under its clear bit, while the low-water mark is reported.
    expect(h).toMatchObject({ tempTrimC: 0, unsyncedBoots: 0xffff, largestFreeBlock: null, minFreeHeap: 52000,
      preSyncRestamped: 0, preSyncDropped: 0xffff, preSyncHolding: true });
    // Both round-trip byte for byte through the app's encoder.
    expect(hex(encodeStatus(s, 2))).toBe(FWV.statusExt047.hex);
    expect(hex(encodeStatus(h, 2))).toBe(FWV.statusExt047Holding.hex);
  });

  it('Status bytes 4-23 are the SSID, never the extension, when ssidLen > 0', () => {
    const b = unhex(FWV.statusExt047.hex);
    b[3] = 4;   // an ssidLen: bytes 4-7 are now characters
    const dv = new DataView(b.buffer);
    dv.setUint16(38, crc16(b.subarray(0, 38)), true);
    const s = decodeStatus(b);
    expect(s.ssid).not.toBeNull();
    expect([s.tempTrimC, s.unsyncedBoots, s.largestFreeBlock, s.minFreeHeap, s.preSyncRestamped, s.preSyncDropped, s.preSyncHolding])
      .toEqual([null, null, null, null, null, null, null]);
  });

  it('Status byte 4 without EXT_PRESENT reads as not reported', () => {
    const b = unhex(FWV.statusExt047.hex);
    b[4] = 0x37;   // the group bits without bit 7
    new DataView(b.buffer).setUint16(38, crc16(b.subarray(0, 38)), true);
    const s = decodeStatus(b);
    expect([s.tempTrimC, s.largestFreeBlock, s.preSyncDropped]).toEqual([null, null, null]);
  });

  it('Telemetry with every sentinel: INT32_MIN volts/amps and INT16_MIN temperature are null', () => {
    const t = decodeTelemetry(unhex(FWV.telemetrySentinels.hex), 0);
    expect(t.volts).toBeNull();
    expect(t.amps).toBeNull();
    expect(t.tempC).toBeNull();
    expect(t.uptimeMs).toBe(1234567);
    expect(t.soc).toBeCloseTo(0.837, 3);
    expect(t.soh).toBeCloseTo(0.651, 3);
    expect(t.netAh).toBeCloseTo(-2.75, 3);
    expect(t.crankCount).toBe(3);
    expect(t.flags).toBe(TFlag.AT_REST | TFlag.SOC_VALID | TFlag.SOH_VALID | TFlag.TIME_SYNCED | TFlag.CONFIG_VALID);
  });

  it('OTA_STATUS, 12 bytes, no CRC', () => {
    expect(decodeOtaStatus(unhex(FWV.otaStatus.hex))).toEqual({ state: OtaState.Receiving, received: 900000, total: 1321717, errLen: 0 });
    // The encoder's doc says it serves the golden vectors; until re-audit
    // round 2 nothing called it, so this packet had no round-trip pin.
    expect(hex(encodeOtaStatus({ state: OtaState.Receiving, received: 900000, total: 1321717, errLen: 0 })))
      .toBe(FWV.otaStatus.hex);
  });

  it('bulk Header and End carry no payload; Error carries one code byte', () => {
    const h = decodeBulkFrame(unhex(FWV.bulkHeader.hex));
    expect(h).toMatchObject({ type: BulkFrameType.Header, xferId: 7, chunkIndex: 0, totalChunks: 45 });
    expect(h.payload.length).toBe(0);
    const e = decodeBulkFrame(unhex(FWV.bulkEnd.hex));
    expect(e).toMatchObject({ type: BulkFrameType.End, xferId: 7, chunkIndex: 45, totalChunks: 45 });
    expect(e.payload.length).toBe(0);
    const err = decodeBulkFrame(unhex(FWV.bulkError3.hex));
    expect(err).toMatchObject({ type: BulkFrameType.Error, xferId: 8 });
    expect(Array.from(err.payload)).toEqual([3]);
  });

  it('the two-argument Samples request: op, since, until, CRC - no length byte', () => {
    expect(hex(encodeBulkRequest(BulkOp.Samples, 1790000000, 1790021600))).toBe(FWV.bulkReqSamples.hex);
    expect(unhex(FWV.bulkReqSamples.hex).length).toBe(11);
  });

  it('a log row with the INT16_MIN temperature and 0xffff SOC decodes as null/null', () => {
    const g = decodeLogSamples(unhex(FWV.logSampleTempSentinel.hex));
    expect(g).toHaveLength(1);
    expect(g[0].epochS).toBe(1790000300);
    expect(g[0].volts).toBeCloseTo(12.48, 3);
    expect(g[0].amps).toBeCloseTo(-42, 1);
    expect(g[0].tempC).toBeNull();
    expect(g[0].soc).toBeNull();
  });

  it('the app re-encodes the sealed goldens byte for byte', () => {
    // Round-trip: decode each sealed packet and encode it again. If this holds,
    // the encoder and decoder agree about every offset the hex pins.
    const d = decodeDeviceInfo(unhex(FWV.deviceInfoFlash.hex));
    expect(hex(encodeDeviceInfo(d))).toBe(FWV.deviceInfoFlash.hex);
    const k = decodeCrankEvent(unhex(FWV.crankRecord2.hex), 0, SIZE.CRANK_RECORD);
    expect(hex(encodeCrankEvent(k))).toBe(FWV.crankRecord2.hex);
    const r = decodeRawState(unhex(FWV.rawState124.hex));
    expect(hex(encodeRawState(r))).toBe(FWV.rawState124.hex);
    const s = decodeStatus(unhex(FWV.statusReset6.hex));
    expect(hex(encodeStatus(s, 2))).toBe(FWV.statusReset6.hex);
    const t = decodeTelemetry(unhex(FWV.telemetrySentinels.hex), 0);
    expect(hex(encodeTelemetry(t, 2))).toBe(FWV.telemetrySentinels.hex);
  });
});

/* ====================================================================== *
 * B1.4: APP-FIRST DECODE OF THE 0.34 FIELDS (plan 4.1, amendment C33).
 *
 * ⚠️ THESE ARE SYNTHETIC, APP-ENCODED VECTORS, NOT FIRMWARE GOLDENS. No
 * firmware emits these fields yet; the firmware-emitted vectors arrive with
 * B2.6 (RawState byte 1 and byte 2 bit 5), B3.6 (Config) and B4.7 (crank
 * flags, RawState bit 6), which add them to firmware_vectors.json and the
 * identical literals to test/wire_vectors.cpp. Each frame below is a sealed
 * golden with only the named bytes patched and the CRC resealed, so the
 * decode is pinned against the real layout. The goldens themselves are not
 * modified.
 * ====================================================================== */
describe('B1.4: the 0.34 fields decode app-first, and every older frame reads them as null', () => {
  const resealed = (x: Uint8Array) => {
    new DataView(x.buffer, x.byteOffset, x.byteLength)
      .setUint16(x.length - 2, crc16(x, 0, x.length - 2), true);
    return x;
  };

  it('every existing golden decodes every new field as null, and re-encodes byte for byte', () => {
    for (const h of [FWV.rawState124.hex, FWV.rawStateStoreHealth.hex]) {
      const r = decodeRawState(unhex(h));
      // A pre-0.34 board writes the bool: byte 1 is 0x00 or 0x01, nothing else.
      expect([0x00, 0x01]).toContain(r.anchorByte);
      expect(r.anchored).toBe(r.anchorByte === 0x01);
      expect(r.anchorKind).toBeNull();
      expect(r.anchorAgeMaxS).toBeNull();
      expect(r.ocvUnanchored).toBeNull();
      expect(r.currentRefused).toBeNull();
      expect(hex(encodeRawState(r))).toBe(h);
    }
    for (const h of [VECTORS.config, FWV.config028.hex]) {
      const c = decodeConfig(unhex(h));
      expect(c.itcCountsPerC).toBeNull();
      expect(c.shuntVerified).toBeNull();
      expect(c.zeroForced).toBeNull();
      expect(c.selfCurrentSet).toBeNull();
    }
    const k2 = decodeCrankEvent(unhex(FWV.crankRecord2.hex), 0, SIZE.CRANK_RECORD);
    expect(captureRevFromFlags(k2.flags)).toBeNull();
    expect(rest8hFromFlags(k2.flags)).toBeNull();
    expect(lostClassFromFlags(k2.flags)).toBeNull();
    const k1 = decodeCrankEvent(unhex(VECTORS.crankRecord), 0, SIZE.CRANK_RECORD_V1);
    expect(captureRevFromFlags(k1.flags)).toBeNull();
    expect(lostClassFromFlags(k1.flags)).toBeNull();
  });

  it('RawState byte 1 = 0x0F: anchored, kind rested12h, age at most 3 h', () => {
    const b = unhex(FWV.rawState124.hex);
    b[1] = 0x0f;
    const r = decodeRawState(resealed(b));
    expect(r.anchored).toBe(true);
    expect(r.anchorKind).toBe('rested12h');
    expect(r.anchorAgeMaxS).toBe(3 * 3600);
    expect(hex(encodeRawState(r))).toBe(hex(b));
  });

  it('RawState byte 1 = 0xFD: anchored, kind 65-minute/restored, age unknown (code 63)', () => {
    const b = unhex(FWV.rawState124.hex);
    b[1] = 0xfd;
    const r = decodeRawState(resealed(b));
    expect(r.anchored).toBe(true);
    expect(r.anchorKind).toBe('rested65orRestored');
    expect(r.anchorAgeMaxS).toBeNull();
    expect(hex(encodeRawState(r))).toBe(hex(b));
  });

  it('RawState byte 1 = 0x01 from older firmware: anchored, age and kind not reported', () => {
    const r = decodeRawState(unhex(FWV.rawState124.hex), '0.31.2');
    expect(r.anchored).toBe(true);
    expect(r.anchorKind).toBeNull();
    expect(r.anchorAgeMaxS).toBeNull();
  });

  it('RawState byte 2 bits 5 and 6: OCV_UNANCHORED and CURRENT_REFUSED move nothing else', () => {
    expect(RawFlag.OCV_UNANCHORED).toBe(0x20);
    expect(RawFlag.CURRENT_REFUSED).toBe(0x40);
    const base = unhex(FWV.rawStateStoreHealth.hex);
    const b = base.slice();
    b[2] |= RawFlag.OCV_UNANCHORED | RawFlag.CURRENT_REFUSED;
    resealed(b);
    for (let i = 0; i < base.length - 2; i++) if (i !== 2) expect([i, b[i]]).toEqual([i, base[i]]);
    const a = decodeRawState(base);
    const r = decodeRawState(b);
    expect(r.ocvUnanchored).toBe(true);
    expect(r.currentRefused).toBe(true);
    // Every older field, including RIN_JUMP / TEMP_STUCK / the storage report, is unchanged.
    expect({ ...r, flags: a.flags, ocvUnanchored: a.ocvUnanchored, currentRefused: a.currentRefused }).toEqual(a);
    expect(hex(encodeRawState(r))).toBe(hex(b));
  });

  it('crank flags 0x24C6: REST_8H, SAMPLES_LOST, TEMP_VALID, WAVEFORM_STORED, rev 4, lost class 2', () => {
    const k = decodeCrankEvent(unhex(FWV.crankRecord2.hex), 0, SIZE.CRANK_RECORD);
    const rec = decodeCrankEvent(encodeCrankEvent({ ...k, flags: 0x24c6 }), 0, SIZE.CRANK_RECORD);
    expect(rec.flags).toBe(0x24c6);
    expect(rec.flags & CFlag.REST_8H).toBe(CFlag.REST_8H);
    expect(rec.flags & CFlag.SAMPLES_LOST).toBe(CFlag.SAMPLES_LOST);
    expect(rec.flags & CFlag.TEMP_VALID).toBe(CFlag.TEMP_VALID);
    expect(rec.flags & CFlag.WAVEFORM_STORED).toBe(CFlag.WAVEFORM_STORED);
    expect(rec.flags & (CFlag.CURRENT_CLIPPED | CFlag.REST_UNCERTAIN | CFlag.NO_START | CFlag.PRE_SIGN_FIX)).toBe(0);
    expect(captureRevFromFlags(rec.flags)).toBe(4);
    expect(rest8hFromFlags(rec.flags)).toBe(true);
    expect(lostClassFromFlags(rec.flags)).toBe(2);
    // The temperature still decodes: bit 2 is untouched by the new bits.
    expect(rec.tempC).toBeCloseTo(24.5, 2);
  });

  it('Config byte 30 bit 2 with bytes 36 = 0x02, 37 = 0x03 (little-endian 0x0302): itc 77.0', () => {
    const b = unhex(FWV.config028.hex);
    expect(b[30]).toBe(0x83);
    b[30] |= AdcFlag.ITC_REPORTED;                         // 0x87
    b[36] = 0x02; b[37] = 0x03;
    b[28] |= CalFlag.SHUNT_VERIFIED | CalFlag.SELF_CURRENT_SET;
    const c = decodeConfig(resealed(b));
    expect(c.itcCountsPerC).toBeCloseTo(77.0, 9);
    expect(c.shuntVerified).toBe(true);
    expect(c.zeroForced).toBe(false);
    expect(c.selfCurrentSet).toBe(true);
    // Every 0.28 field reads exactly as it did.
    expect(c).toMatchObject({
      voltsCalibrated: true, zeroed: true, calibrationComplete: true, zeroTempC: null,
      adcFlagsPresent: true, crcProven: true, crcEnforced: true, reinits: 2, crcBad: 5, zeroCounts: -726,
    });
  });
});

/* ====================================================================== *
 * B4.7: THE FIRMWARE-EMITTED CRANK STAMPS AND RAWSTATE BYTE 2 BIT 6.
 *
 * Packed by the FIRMWARE's own packCrank / packRawState on feat/accuracy-0.34
 * (test/wire_vectors.cpp asserts the identical literals kCrankRecord034Stamped
 * and kRawStateCurrentRefused). Each is an existing golden with only the new
 * bits changed, so every older field must decode exactly as before.
 * ====================================================================== */
describe('B4.7: firmware-emitted crank stamps (flags 0x24C6) and CURRENT_REFUSED', () => {
  it('crankRecord034Stamped: crankRecord2 with REST_8H, capture rev 4 and lost class 2; every other byte unchanged', () => {
    const b = unhex(FWV.crankRecord034Stamped.hex);
    const two = unhex(FWV.crankRecord2.hex);
    expect(b.length).toBe(SIZE.CRANK_RECORD);
    for (let i = 0; i < b.length - 2; i++) if (i !== 38 && i !== 39) expect([i, b[i]]).toEqual([i, two[i]]);
    const k = decodeCrankEvent(b, 0, SIZE.CRANK_RECORD);
    const k2 = decodeCrankEvent(two, 0, SIZE.CRANK_RECORD);
    expect(k.flags).toBe(0x24c6);
    expect(captureRevFromFlags(k.flags)).toBe(4);
    expect(rest8hFromFlags(k.flags)).toBe(true);
    expect(lostClassFromFlags(k.flags)).toBe(2);
    expect(lostClass(FWV.crankRecord034Stamped.fields.lostSamples)).toBe(2);
    // The low bits read exactly as crankRecord2's: WAVEFORM_STORED | TEMP_VALID | SAMPLES_LOST.
    expect(k.flags & 0x7f).toBe(k2.flags);
    expect({ ...k, flags: k2.flags }).toEqual(k2);
    // The app's own stamper builds the same flags the board did.
    expect(stampCrankFlags(k2.flags, { captureRev: 4, rest8h: true, lostSamples: 3 })).toBe(0x24c6);
    expect(hex(encodeCrankEvent(k))).toBe(FWV.crankRecord034Stamped.hex);
    // crankRecord2 (unstamped, rev 0) reports none of the three: null, never "rested under 8 h, none lost".
    expect([captureRevFromFlags(k2.flags), rest8hFromFlags(k2.flags), lostClassFromFlags(k2.flags)]).toEqual([null, null, null]);
  });

  it('rawStateCurrentRefused: byte 2 = 0x41 -> currentRefused true on 0.34.0; every other field as rawStateAnchorRestored', () => {
    const b = unhex(FWV.rawStateCurrentRefused.hex);
    const restoredB = unhex(FWV.rawStateAnchorRestored.hex);
    expect(b.length).toBe(SIZE.RAW_STATE);
    expect(b[2]).toBe(0x41);
    for (let i = 0; i < b.length - 2; i++) if (i !== 2) expect([i, b[i]]).toEqual([i, restoredB[i]]);
    const r = decodeRawState(b, '0.34.0');
    expect(r.currentRefused).toBe(true);
    expect(r.ocvUnanchored).toBe(false);
    const restored = decodeRawState(restoredB, '0.34.0');
    expect(restored.currentRefused).toBe(false);   // packed since B4.7: clear is "nothing refused"
    expect({ ...r, flags: restored.flags, currentRefused: restored.currentRefused }).toEqual(restored);
    // Older firmware never reports it; a version-free decode reads the set bit.
    expect(decodeRawState(b, '0.33.0').currentRefused).toBeNull();
    expect(decodeRawState(b).currentRefused).toBe(true);
    expect(hex(encodeRawState(decodeRawState(b)))).toBe(FWV.rawStateCurrentRefused.hex);
    expect(FWV.rawStateCurrentRefused.fields).toMatchObject({ flags: 0x41, currentRefused: true });
  });
});

/* ====================================================================== *
 * B2.6: THE FIRMWARE-EMITTED 0.34 RAWSTATE VECTORS (plan 4.1, C8).
 *
 * Unlike the B1.4 block above, these frames were packed by the FIRMWARE's
 * own packRawState (feat/accuracy-0.34, test/wire_vectors.cpp asserts the
 * identical literals kRawStateAnchor12h / kRawStateAnchorRestored /
 * kRawStateOcvUnanchored). Each is rawState124's fields with only byte 1
 * (and, for the last, byte 2) changed, so the decode below pins B1.4's
 * decoder against what the board actually sends. RAW_FLAG_034_PACKED
 * .OCV_UNANCHORED is true from this change on (wireNewFields.test.ts PIN).
 * ====================================================================== */
describe('B2.6: firmware-emitted RawState byte 1 (kind, age) and byte 2 bit 5 decode', () => {
  const base = unhex(FWV.rawState124.hex);
  const differsOnlyAt = (b: Uint8Array, idx: number[]) => {
    for (let i = 0; i < base.length - 2; i++) if (!idx.includes(i)) expect([i, b[i]]).toEqual([i, base[i]]);
  };

  it('rawStateAnchor12h: byte 1 = 0x0F -> anchored, rested12h, at most 3 h; nothing else moves', () => {
    const b = unhex(FWV.rawStateAnchor12h.hex);
    expect(b.length).toBe(SIZE.RAW_STATE);
    expect(b[1]).toBe(0x0f);
    differsOnlyAt(b, [1]);
    for (const fw of ['0.34.0', undefined]) {
      const r = decodeRawState(b, fw);
      expect([fw, r.anchored, r.anchorKind, r.anchorAgeMaxS, r.anchorByte]).toEqual([fw, true, 'rested12h', 3 * 3600, 0x0f]);
      // On 0.34.0 a clear bit 5 is now a statement: the reading anchored.
      expect(r.ocvUnanchored).toBe(fw === '0.34.0' ? false : null);
    }
    const r = decodeRawState(b);
    // Every pre-0.34 field reads exactly as rawState124's.
    const a = decodeRawState(base);
    expect({ ...r, anchorByte: a.anchorByte, anchorKind: a.anchorKind, anchorAgeMaxS: a.anchorAgeMaxS }).toEqual(a);
    expect(hex(encodeRawState(r))).toBe(FWV.rawStateAnchor12h.hex);
    expect(FWV.rawStateAnchor12h.fields).toMatchObject({ anchorKind: 'rested12h', anchorAgeMaxS: 10800 });
  });

  it('rawStateAnchorRestored: byte 1 = 0xFD -> anchored, 65-minute/restored, age unknown (null, not 0)', () => {
    const b = unhex(FWV.rawStateAnchorRestored.hex);
    expect(b[1]).toBe(0xfd);
    differsOnlyAt(b, [1]);
    for (const fw of ['0.34.0', undefined]) {
      const r = decodeRawState(b, fw);
      expect([fw, r.anchored, r.anchorKind, r.anchorAgeMaxS]).toEqual([fw, true, 'rested65orRestored', null]);
    }
    expect(hex(encodeRawState(decodeRawState(b)))).toBe(FWV.rawStateAnchorRestored.hex);
  });

  it('rawStateOcvUnanchored: byte 2 = 0x21 -> ocvUnanchored true; every other field as rawStateAnchorRestored', () => {
    const b = unhex(FWV.rawStateOcvUnanchored.hex);
    expect(b[2]).toBe(0x21);
    expect(b[2] & RawFlag.OCV_UNANCHORED).toBe(RawFlag.OCV_UNANCHORED);
    differsOnlyAt(b, [1, 2]);
    const r = decodeRawState(b, '0.34.0');
    expect(r.ocvUnanchored).toBe(true);
    // Bit 6 is packed since B4.7 (RAW_FLAG_034_PACKED.CURRENT_REFUSED), so on 0.34.0 a clear bit is a
    // statement: nothing refused since the anchor.
    expect(r.currentRefused).toBe(false);
    expect(decodeRawState(b).ocvUnanchored).toBe(true);
    const restored = decodeRawState(unhex(FWV.rawStateAnchorRestored.hex), '0.34.0');
    expect({ ...r, flags: restored.flags, ocvUnanchored: restored.ocvUnanchored }).toEqual(restored);
    expect(hex(encodeRawState(decodeRawState(b)))).toBe(FWV.rawStateOcvUnanchored.hex);
  });

  it('C8: an older app (byte !== 0) still reads every 0.34 anchored frame as anchored, and 0.33 firmware reads none of the new fields', () => {
    for (const h of [FWV.rawStateAnchor12h.hex, FWV.rawStateAnchorRestored.hex, FWV.rawStateOcvUnanchored.hex]) {
      const b = unhex(h);
      expect(b[1] !== 0).toBe(true);
      expect(b[1] & 0x01).toBe(1);                  // bit 0 set whenever any anchor bit is
      const old = decodeRawState(b, '0.33.0');
      expect(old.anchored).toBe(true);
      expect(old.anchorKind).toBeNull();
      expect(old.anchorAgeMaxS).toBeNull();
      expect(old.ocvUnanchored).toBeNull();
    }
  });
});

/* ====================================================================== *
 * B3.6 (carried from B2.4): A FIT OUTSIDE 10.5-13.5 V IS REFUSED, WHEREVER
 * V2 SITS - firmware-emitted vectors.
 *
 * est::ocvExtrapolate falls back to V2 when the raw formula leaves the
 * 10.5-13.5 V band, and V2 in 10-14 V then passed OcvWindows.h evaluate()'s
 * own band and the wrong-side test (e == V2): the board published a measured
 * terminal voltage labelled Extrapolated, and the app's boardVerdict called it
 * 'fitted'. Both now apply the band to the raw formula (cdrWorkings always
 * did). These frames were packed by the FIRMWARE from evaluate()'s Result
 * (test/wire_vectors.cpp kRawStateOcvBandRefusedLow / High, the identical
 * literals) over rawState124's fields. A Result on the wire layout: the board
 * publishes only on a method change, so a refusal is not sent at that moment.
 * ====================================================================== */
describe('B3.6: firmware-emitted refused-band OCV results decode as no fit, and the app refuses the same windows', () => {
  const base = unhex(FWV.rawState124.hex);
  const cases = [
    { name: 'rawStateOcvBandRefusedLow' as const, v: [11.0, 10.75, 10.6], raw: 10.375 },
    { name: 'rawStateOcvBandRefusedHigh' as const, v: [13.0, 13.3, 13.45], raw: 13.6 },
  ];
  for (const c of cases) {
    it(`${c.name}: method None, no extrapolation, V0-V2 the windows; only bytes 72 and 76-91 differ from rawState124`, () => {
      const vec = FWV[c.name];
      const b = unhex(vec.hex);
      expect(b.length).toBe(SIZE.RAW_STATE);
      for (let i = 0; i < base.length - 2; i++) {
        if (i === 72 || (i >= 76 && i < 92)) continue;
        expect([i, b[i]]).toEqual([i, base[i]]);
      }
      const r = decodeRawState(b, '0.34.0');
      expect(r.ocvMethod).toBe(OcvMethod.None);
      expect(r.ocvExtrapolated).toBeNull();
      expect([r.ocvV0, r.ocvV1, r.ocvV2]).toEqual(c.v.map(Math.fround));
      expect(vec.fields).toMatchObject({ ocvMethod: 0, ocvExtrapolated: null, rawFitVolts: c.raw });
      // Every other field reads exactly as rawState124's.
      const a = decodeRawState(base, '0.34.0');
      expect({ ...r, ocvMethod: a.ocvMethod, ocvV0: a.ocvV0, ocvV1: a.ocvV1, ocvV2: a.ocvV2, ocvExtrapolated: a.ocvExtrapolated }).toEqual(a);
    });

    it(`${c.name}: the app's boardVerdict refuses the same windows as 'band' (it used to say 'fitted' at V2)`, () => {
      const [v0, v1, v2] = c.v.map(Math.fround);
      expect(boardVerdict(v0, v1, v2)).toEqual({ kind: 'refused', why: 'band' });
      // The trap, stated: the fallback is V2, and V2 passes the shape test and the wrong-side test.
      expect(ocvExtrapolate(v0, v1, v2)).toBe(v2);
      expect(ocvFormula(v0, v1, v2)).toBeCloseTo(c.raw, 4);
      expect(ocvFormulaInBand(ocvFormula(v0, v1, v2))).toBe(false);
      expect(v2 > 10 && v2 < 14).toBe(true);
      // ocvFit.looksLikeRelaxation on the RAW formula (what cdrWorkings hands it) refuses too.
      expect(looksLikeRelaxation(v0, v1, v2, ocvFormula(v0, v1, v2))).toBe(false);
    });
  }

  it("B2.4's band probes (V2 inside 10-14 V, raw fit outside 10.5-13.5 V) are refused; a fit just inside is still a fit", () => {
    expect(boardVerdict(10.17, 10.19, 10.2)).toEqual({ kind: 'refused', why: 'band' });
    expect(boardVerdict(13.83, 13.81, 13.8)).toEqual({ kind: 'refused', why: 'band' });
    // Asymptotes 13.45 and 10.55 V (guardratchet_vectors.cpp's inside probes): fitted at the asymptote.
    const geo = (vinf: number, a: number) => [vinf - a, vinf - a * 0.5, vinf - a * 0.25] as const;
    const up = boardVerdict(...geo(13.45, 0.3));
    expect(up.kind).toBe('fitted');
    expect((up as { volts: number }).volts).toBeCloseTo(13.45, 9);
    const down = boardVerdict(...geo(10.55, -0.3));
    expect(down.kind).toBe('fitted');
    expect((down as { volts: number }).volts).toBeCloseTo(10.55, 9);
  });
});

/* ====================================================================== *
 * B3.6: THE FIRMWARE-EMITTED 0.34 CONFIG VECTORS (allocation 4.1).
 *
 * Packed by the firmware's own packConfig over config028's inputs
 * (feat/accuracy-0.34 test/wire_vectors.cpp kConfig034Itc77 /
 * kConfig034ItcNegForced, the identical literals). config028 itself is
 * unchanged: packConfig with itcReported false packs the 0.28-0.33 shape.
 * ====================================================================== */
describe('B3.6: firmware-emitted Config itc and calibration provenance decode', () => {
  const base = unhex(FWV.config028.hex);
  const resealed = (x: Uint8Array) => {
    new DataView(x.buffer, x.byteOffset, x.byteLength)
      .setUint16(x.length - 2, crc16(x, 0, x.length - 2), true);
    return x;
  };
  const differsOnlyAt = (b: Uint8Array, idx: number[]) => {
    for (let i = 0; i < base.length - 2; i++) if (!idx.includes(i)) expect([i, b[i]]).toEqual([i, base[i]]);
  };

  it('config034Itc77: itc 77.0 / shunt verified / not forced / self-current set; every 0.28 field as before', () => {
    const b = unhex(FWV.config034Itc77.hex);
    expect(b.length).toBe(SIZE.CONFIG);
    expect([b[28], b[30], b[36], b[37]]).toEqual([0x2f, 0x87, 0x02, 0x03]);
    differsOnlyAt(b, [28, 30, 36, 37]);
    const c = decodeConfig(b);
    expect([c.itcCountsPerC, c.shuntVerified, c.zeroForced, c.selfCurrentSet]).toEqual([77.0, true, false, true]);
    const a = decodeConfig(base);
    // Firmware 0.49.0's four auto-zero bits sit behind the same ITC_REPORTED gate: this 0.34 frame reports
    // them (all clear, so false), the 0.28 frame does not report them (null).
    expect([c.zeroAuto, c.itcAuto, c.autoZeroOn, c.restLoad]).toEqual([false, false, false, false]);
    expect([a.zeroAuto, a.itcAuto, a.autoZeroOn, a.restLoad]).toEqual([null, null, null, null]);
    expect({ ...c, itcCountsPerC: null, shuntVerified: null, zeroForced: null, selfCurrentSet: null,
      zeroAuto: null, itcAuto: null, autoZeroOn: null, restLoad: null }).toEqual(a);
    // The B1.4 app-first frame (config028 with the same bytes patched) is this frame, byte for byte.
    const synth = unhex(FWV.config028.hex);
    synth[30] |= AdcFlag.ITC_REPORTED; synth[36] = 0x02; synth[37] = 0x03;
    synth[28] |= CalFlag.SHUNT_VERIFIED | CalFlag.SELF_CURRENT_SET;
    expect(hex(resealed(synth))).toBe(FWV.config034Itc77.hex);
    // (No encode round-trip: encodeConfig writes only the commissioning bytes 1-11 the board accepts;
    // the calibration fields are reported, never accepted.)
  });

  it('config034ItcNegForced: a negative itc decodes signed (-65.7), ZERO_FORCED true, the rest false', () => {
    const b = unhex(FWV.config034ItcNegForced.hex);
    expect([b[28], b[30]]).toEqual([0x17, 0x87]);
    differsOnlyAt(b, [28, 30, 36, 37]);
    const c = decodeConfig(b);
    expect(c.itcCountsPerC).toBeCloseTo(-65.7, 9);
    expect([c.shuntVerified, c.zeroForced, c.selfCurrentSet]).toEqual([false, true, false]);
  });

  it('itc is applied only when reported, non-zero AND a zero stamp exists; the 0.28 golden reports nothing', () => {
    // config028's zero has no temperature (byte 29 = 0x80), so even itc 77 is not applied there.
    expect(itcApplied(decodeConfig(unhex(FWV.config034Itc77.hex)))).toBe(false);
    const stamped = unhex(FWV.config034Itc77.hex);
    stamped[29] = 25;
    expect(itcApplied(decodeConfig(resealed(stamped)))).toBe(true);
    const old = decodeConfig(base);
    expect([old.itcCountsPerC, old.shuntVerified, old.zeroForced, old.selfCurrentSet]).toEqual([null, null, null, null]);
    expect(itcApplied(old)).toBe(false);
  });
});
