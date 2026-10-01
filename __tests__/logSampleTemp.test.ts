/**
 * cross:X-07 / appA:APP-05 item 4. The slow log's temperature field gains the
 * same INT16_MIN "no sensor" sentinel telemetry already has, and LogSample.tempC
 * becomes nullable so a dead P3T1755 is stored as nothing rather than as 0.00 C.
 *
 * ⚠️ 0.22-0.27 BOARDS WRITE 0 FOR A DEAD SENSOR, and that is indistinguishable
 * from a real 0.00 C reading. The decoder stays a faithful wire reader - 0 is
 * 0 - and only the sentinel becomes null. Documented, not papered over.
 */
import { decodeLogSamples, encodeLogSamples } from '../src/device/codec';
import { SIZE, type LogSample } from '../src/device/contract';

const row = (tempC: number | null): LogSample => ({ epochS: 1790000000, volts: 12.61, amps: -0.1, tempC, soc: 0.83 });

describe('LogSample temperature sentinel', () => {
  it('null round-trips through the codec as INT16_MIN', () => {
    const b = encodeLogSamples([row(null)]);
    expect(b.length).toBe(SIZE.LOG_SAMPLE);
    expect(new DataView(b.buffer).getInt16(8, true)).toBe(-32768);
    expect(decodeLogSamples(b)[0].tempC).toBeNull();
  });

  it('-32768 on the wire decodes as null, never as -327.68 C', () => {
    const b = encodeLogSamples([row(22.1)]);
    new DataView(b.buffer).setInt16(8, -32768, true);
    expect(decodeLogSamples(b)[0].tempC).toBeNull();
  });

  it('0 on the wire stays 0.00 C - the pre-0.28 ambiguity is kept, not guessed at', () => {
    expect(decodeLogSamples(encodeLogSamples([row(0)]))[0].tempC).toBe(0);
  });

  it('finite values survive, including negative ones', () => {
    expect(decodeLogSamples(encodeLogSamples([row(-5.1)]))[0].tempC).toBeCloseTo(-5.1, 2);
    expect(decodeLogSamples(encodeLogSamples([row(37.75)]))[0].tempC).toBeCloseTo(37.75, 2);
  });

  it('a mixed batch keeps every other field intact around a null', () => {
    const g = decodeLogSamples(encodeLogSamples([row(21), row(null), row(-1)]));
    expect(g.map((s) => s.tempC)).toEqual([21, null, -1]);
    expect(g.every((s) => s.epochS === 1790000000 && Math.abs(s.volts - 12.61) < 1e-3)).toBe(true);
  });
});
