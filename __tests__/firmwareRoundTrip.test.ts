/**
 * ⚠️ THE ONLY TEST THAT CHECKS THE TWO CODEBASES AGREE ABOUT BYTES.
 *
 * Everything else verifies each side against its own idea of the format. This
 * hex string was produced by compiling the FIRMWARE's packCrank() - the real
 * put_u32/put_i16/micros_of/seal from lib/Ble/src/Ble.cpp - and running it on a
 * real crank captured off Chris's board. If an offset, a width, a sign or a
 * unit ever disagrees between the two repos, this is what catches it, and it
 * catches it here rather than as a wrong number on a phone.
 *
 * Regenerate after ANY change to packCrank: the emitter lives beside this note
 * in the commit that added it, and the values below are crank #1 from the
 * vehicle, not invented.
 */
import { decodeCrankEvent, decodeLogSamples } from '../src/device/codec';
import { CFlag, SIZE } from '../src/device/contract';
import FW from './fixtures/firmware_vectors.json';

const FROM_FIRMWARE =
  '0100000015ec00000eb4b56a1024bc00785e6a0058a4addc43050000532300003702bf0e8514040004f400d2d700fc42c20458a4addc05ff05ff1d0370033155';

const unhex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((h) => parseInt(h, 16)));

describe('a record packed by the firmware decodes correctly in the app', () => {
  const bytes = unhex(FROM_FIRMWARE);
  const e = decodeCrankEvent(bytes, 0, SIZE.CRANK_RECORD);

  it('is a v2-sized frame whose CRC the app accepts', () => {
    // decodeCrankEvent throws on a bad seal, so reaching here is the check.
    expect(bytes.length).toBe(64);
    expect(SIZE.CRANK_RECORD).toBe(64);
  });

  it('reads the v1 fields the way the firmware wrote them', () => {
    expect(e.seq).toBe(1);
    expect(e.uptimeMs).toBe(60437);
    expect(e.epochS).toBe(1790293006);
    expect(e.vRest).toBeCloseTo(12.330, 3);
    expect(e.vMin).toBeCloseTo(6.971, 3);
    expect(e.iPeak).toBeCloseTo(-592.60, 2);
    expect(e.durationMs).toBe(1347);
    expect(e.rInt).toBeCloseTo(0.009043, 6);
    expect(e.ccaEst).toBe(567);
    expect(e.tempC).toBeCloseTo(37.75, 2);
    expect(e.sampleCount).toBe(5253);
    expect(e.flags & CFlag.TEMP_VALID).toBeTruthy();
  });

  it('reads the v2 fields, including the ones with no room in a 44-byte frame', () => {
    expect(e.vMax).toBeCloseTo(14.144, 3);
    expect(e.iMax).toBeCloseTo(79.84, 2);
    // ⚠️ THE DENOMINATOR OF R_int. Not iPeak - the current from the same
    // conversion that produced vMin. They happen to be equal on this crank.
    expect(e.iAtVmin).toBeCloseTo(-592.60, 2);
  });

  it('keeps the pre-trigger times NEGATIVE across the wire', () => {
    // int16 on the wire; as unsigned these read as ~65285 and the app would
    // draw the voltage minimum 65 seconds AFTER a 1.3 s crank.
    expect(e.tVminMs).toBe(-251);
    expect(e.tIpeakMs).toBe(-251);
    expect(e.tRecoverMs).toBe(797);
    expect(e.tCatchMs).toBe(880);
  });

  it('reconstructs the time axis in sub-millisecond units', () => {
    // 256 us per point, sent as byte 40 in units of 64 us (= 4). A
    // whole-millisecond field would have rounded this to 0, which the decoder
    // reads as "this device reports no axis".
    expect(e.bucketMs).toBeCloseTo(0.256, 6);
    // ⚠️ 976, NOT 977 AND NOT 255. kPreBuckets is 977 and byte 41 is a u8, so
    // the firmware sends it in units of four; saturating instead told the app
    // there were 255 points of history when there were 977 and shifted every
    // time on the trace by 185 ms. The quantisation costs at most 3 points,
    // which is 0.77 ms - less than one stored sample used to be.
    expect(e.prePoints).toBe(976);
  });
});

/**
 * Lead amendment B15: the LogSample SOC field as the firmware's Store::poll
 * packs it - permille, u16, 0xffff = not computed. Five rows at 0 / 125 / 500
 * / 955 / 1000 pin that 0 is a real "flat 0 %" (NOT null), that 100 % is 1000
 * and not 1023 or 10000, and that the app divides by 1000 and not by 100. The
 * hex is the shared golden in fixtures/firmware_vectors.json.
 */
describe('log sample SOC bytes from the firmware packer', () => {
  const rows = decodeLogSamples(unhex(FW.vectors.logSamplesSoc.hex));

  it('is five 12-byte rows', () => {
    expect(unhex(FW.vectors.logSamplesSoc.hex).length).toBe(5 * SIZE.LOG_SAMPLE);
    expect(rows).toHaveLength(5);
  });

  it('decodes 0/125/500/955/1000 permille as 0/12.5/50/95.5/100 %', () => {
    expect(rows.map((r) => r.soc)).toEqual([0, 0.125, 0.5, 0.955, 1.0]);
  });

  it('keeps the other fields of every row', () => {
    rows.forEach((r, i) => {
      expect(r.epochS).toBe(1790000000 + 60 * i);
      expect(r.volts).toBeCloseTo(12.61, 3);
      expect(r.amps).toBeCloseTo(-0.1, 3);
      expect(r.tempC).toBeCloseTo(22.1, 2);
    });
  });
});
