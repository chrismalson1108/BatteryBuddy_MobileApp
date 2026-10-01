/**
 * A dead-converter frame inside a rest is a gap, not a reading (W1-060).
 *
 * ⚠️ 0.000 V IS WHAT THE ADS131M02 LOGGED WHILE IT WAS DUTY-CYCLING INTO
 * STANDBY. 98 such frames (and 7 at 2-3 mV) sit in the 2026-09-25 history of
 * 441d644f7402 with real epochs. currentRest/allRests fed every sample into
 * the rest windows, so one of them averaged into a 20-minute window moves V0
 * by tens of millivolts per frame - and the three-window extrapolation is the
 * CDR's OCV. Frames below MIN_PLAUSIBLE_VOLTS are skipped (never rewritten),
 * and the rest's t = 0 stays where the alternator let go.
 */
import { MIN_PLAUSIBLE_VOLTS } from '../src/domain/plausibility';
import { allRests, currentRest, ocvEstimates } from '../src/domain/ocvFit';

const s = (epoch_s: number, volts: number) => ({ epoch_s, volts, temp_c: 25 });

/** A relaxation from 12.70 V towards 12.55 V, one row a minute for `minutes`. */
function relaxing(from: number, minutes: number) {
  return Array.from({ length: minutes + 1 }, (_, i) =>
    s(from + i * 60, Math.round((12.55 + 0.15 * Math.exp(-i / 20)) * 10000) / 10000));
}

const T0 = 1_790_000_000;
const drive = [s(T0 - 120, 14.1), s(T0 - 60, 14.0)];

describe('currentRest skips dead-converter frames', () => {
  test('a 0.000 V frame inside a rest is not a point of the rest', () => {
    const clean = relaxing(T0, 70);
    const dead = clean.map((r, i) => (i === 30 ? { ...r, volts: 0 } : r));
    const rest = currentRest([...drive, ...dead]);
    expect(rest.some((p) => p.volts < MIN_PLAUSIBLE_VOLTS)).toBe(false);
    expect(rest).toHaveLength(clean.length - 1);
    // Every other point keeps its own time: the gap is a gap, not a shift.
    expect(rest[0].t).toBe(0);
    expect(rest[rest.length - 1].t).toBe(70);
  });

  test('the CDR three-window estimate is the same with and without the dead frame', () => {
    const clean = relaxing(T0, 70);
    const dead = clean.map((r, i) => (i === 10 || i === 31 ? { ...r, volts: 0.002 } : r));
    const a = ocvEstimates(currentRest([...drive, ...clean]));
    const b = ocvEstimates(currentRest([...drive, ...dead]));
    const raw = (e: typeof a) => e.find((x) => x.id === 'cdr-aitken-raw')!.volts;
    expect(raw(a)).not.toBeNull();
    // Two of ~20 samples removed from two windows: the means barely move.
    expect(Math.abs(raw(b)! - raw(a)!)).toBeLessThan(0.002);
  });

  test('a dead frame first after the drive does not move t = 0', () => {
    const clean = relaxing(T0, 30);
    const dead = clean.map((r, i) => (i === 0 ? { ...r, volts: 0 } : r));
    const rest = currentRest([...drive, ...dead]);
    expect(rest[0].volts).toBeGreaterThan(MIN_PLAUSIBLE_VOLTS);
    expect(rest[0].t).toBe(1);        // minutes since the alternator let go, not 0
  });

  test('a rest of nothing but dead frames is no rest', () => {
    expect(currentRest([...drive, s(T0, 0), s(T0 + 60, 0)])).toEqual([]);
  });

  test('control: a plausible low reading (11.9 V) is kept', () => {
    const rest = currentRest([...drive, s(T0, 12.0), s(T0 + 60, 11.9)]);
    expect(rest.map((p) => p.volts)).toEqual([12.0, 11.9]);
  });
});

describe('allRests skips dead-converter frames', () => {
  test('a 0.000 V frame neither appears in nor splits a rest', () => {
    const clean = relaxing(T0, 40);
    const dead = clean.map((r, i) => (i === 20 ? { ...r, volts: 0 } : r));
    const rests = allRests([...drive, ...dead]);
    expect(rests).toHaveLength(1);
    expect(rests[0].startedAt).toBe(T0);
    expect(rests[0].points).toHaveLength(clean.length - 1);
    expect(rests[0].points.some((p) => p.volts < MIN_PLAUSIBLE_VOLTS)).toBe(false);
  });
});
