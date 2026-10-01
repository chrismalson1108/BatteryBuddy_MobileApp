/**
 * The parked-current assessment. Chris asked for a warning when the car draws
 * too much with the key out; the hard part is not the threshold, it is
 * refusing to accuse the owner's car of a fault that is actually our own
 * uncalibrated hardware.
 */
import {
  assessParasitic, quiescentDrawAmps, daysToFlat, fmtMilliamps,
  PARASITIC_NORMAL_A, PARASITIC_CONCERN_A, PARASITIC_ELEVATED_A, CURRENT_OFFSET_WORST_CASE_A,
  MIN_QUIESCENT_S, type ParasiticInput,
} from '../src/domain/parasitic';
import { PARASITIC } from '../src/domain/chemistry';

/**
 * A park of `hours` at `amps` quiescent draw, on a zeroed board.
 *
 * RE-PINNED 2026-10-01 (cross:X-09): parkRestIsNet: true added. Firmware 0.28
 * accumulates the parked draw as a signed NET integral and says so in RawState
 * byte 2 bit 1; older firmware rectified it (discharge passes only), which is
 * an upper bound and may no longer be called 'high'. The band tests below are
 * about the bands, so they run on net semantics; the rectified case is pinned
 * in its own block at the end.
 */
const park = (amps: number, hours: number, over: Partial<ParasiticInput> = {}): ParasiticInput => ({
  parkRestAs: -amps * hours * 3600,
  parkRestSeconds: hours * 3600,
  parkAs: -amps * hours * 3600,
  parkSeconds: hours * 3600,
  zeroed: true,
  ratedAh: 50,
  parkRestIsNet: true,
  ...over,
});

describe('the measurement', () => {
  it('reports the mean as a positive draw', () => {
    expect(quiescentDrawAmps(park(0.025, 10))).toBeCloseTo(0.025, 6);
  });

  it('says nothing when the board cannot report it', () => {
    const v = assessParasitic(park(0.025, 10, { parkRestAs: null, parkRestSeconds: null }));
    expect(v.kind).toBe('unavailable');
    // Pre-0.21.0 firmware must be named, not reported as a healthy zero.
    expect((v as any).detail).toMatch(/0\.21\.0/);
  });

  it('does not divide by a zero-length park', () => {
    expect(quiescentDrawAmps(park(0.025, 0))).toBeNull();
  });
});

describe('a car that has only just been parked', () => {
  it('is settling, not faulty', () => {
    // ⚠️ THE CASE THAT WOULD CRY WOLF ON EVERY HEALTHY CAR. Modules stay awake
    // for minutes after key-off while CAN buses time out, drawing amps. A mean
    // taken over that window is large, correct, and not a fault.
    const v = assessParasitic(park(2.5, 0.1));
    expect(v.kind).toBe('settling');
  });

  it('starts assessing once it has settled', () => {
    expect(assessParasitic(park(0.025, MIN_QUIESCENT_S / 3600)).kind).not.toBe('settling');
  });
});

describe('AN UNZEROED BOARD MAY NOT ACCUSE THE CAR', () => {
  it('refuses a verdict, however bad the number looks', () => {
    // ⚠️ THE WHOLE POINT. The channel's worst-case offset is 200 mA - which is
    // exactly the figure Chris named as obviously faulty - so on an unzeroed
    // board a healthy car and a broken one read the same. Putting "high" on
    // screen here would be blaming the owner's car for our own calibration.
    const v = assessParasitic(park(0.300, 10, { zeroed: false }));
    expect(v.kind).toBe('uncalibrated');
    expect((v as any).band).toBeUndefined();
  });

  it('still shows the number, and says what to do about it', () => {
    const v = assessParasitic(park(0.300, 10, { zeroed: false })) as any;
    expect(v.drawAmps).toBeCloseTo(0.300, 6);
    expect(v.detail).toMatch(/zero/i);
  });

  it('the offset really is bigger than every threshold', () => {
    // If this ever stops being true the gate above can be reconsidered.
    expect(CURRENT_OFFSET_WORST_CASE_A).toBeGreaterThan(PARASITIC_ELEVATED_A);
    expect(CURRENT_OFFSET_WORST_CASE_A).toBeGreaterThan(PARASITIC_NORMAL_A);
  });
});

describe('bands, on a zeroed board', () => {
  it('25 mA is normal', () => {
    const v = assessParasitic(park(0.025, 10)) as any;
    expect(v.kind).toBe('assessed');
    expect(v.band).toBe('normal');
  });

  it('100 mA is elevated - worth watching, not an alarm', () => {
    expect((assessParasitic(park(0.100, 10)) as any).band).toBe('elevated');
  });

  it("200 mA is high - Chris's own example", () => {
    expect((assessParasitic(park(0.200, 10)) as any).band).toBe('high');
  });

  it('is monotonic across the boundaries', () => {
    const bandAt = (a: number) => (assessParasitic(park(a, 10)) as any).band;
    expect(bandAt(PARASITIC_NORMAL_A - 0.001)).toBe('normal');
    expect(bandAt(PARASITIC_NORMAL_A)).toBe('elevated');
    expect(bandAt(PARASITIC_ELEVATED_A - 0.001)).toBe('elevated');
    expect(bandAt(PARASITIC_ELEVATED_A)).toBe('high');
  });
});

describe('how long until it will not start', () => {
  it('measures to half capacity, not to empty', () => {
    // A starter battery stops cranking long before it is at zero; quoting the
    // time to empty would promise margin that does not exist.
    expect(daysToFlat(0.050, 50)).toBeCloseTo((50 * 0.5) / 0.05 / 24, 6);
  });

  it('says nothing without a commissioned capacity', () => {
    expect(daysToFlat(0.050, null)).toBeNull();
    const v = assessParasitic(park(0.025, 10, { ratedAh: null })) as any;
    expect(v.daysToFlat).toBeNull();
    expect(v.detail).not.toMatch(/days|weeks|hours/);
  });

  it('a 200 mA drain really does flatten a 50 Ah battery in days', () => {
    const d = daysToFlat(0.200, 50)!;
    expect(d).toBeGreaterThan(4);
    expect(d).toBeLessThan(6);
  });
});

describe('the number is readable', () => {
  it('uses mA below an amp and A above', () => {
    expect(fmtMilliamps(0.025)).toBe('25 mA');
    expect(fmtMilliamps(1.5)).toBe('1.50 A');
  });
});

/**
 * ⚠️ TWO TABLES THAT DISAGREED. chemistry.ts PARASITIC (50/85/150 mA) fed the
 * alert and the vehicle screen; parasitic.ts (50/150 mA, with "~85 mA" only in
 * a comment) fed the parked-draw card. They happened to agree on two numbers
 * and not the third. parasitic.ts is the one table now, and chemistry.ts must
 * say the same thing in milliamps.
 */
describe('one parasitic threshold table', () => {
  it('chemistry PARASITIC is the parasitic.ts constants in mA', () => {
    expect(PARASITIC.normalMa).toBeCloseTo(PARASITIC_NORMAL_A * 1000, 9);
    expect(PARASITIC.concernMa).toBeCloseTo(PARASITIC_CONCERN_A * 1000, 9);
    expect(PARASITIC.severeMa).toBeCloseTo(PARASITIC_ELEVATED_A * 1000, 9);
  });

  it('is ordered, and the settle window is 30 minutes', () => {
    expect(PARASITIC_NORMAL_A).toBeLessThan(PARASITIC_CONCERN_A);
    expect(PARASITIC_CONCERN_A).toBeLessThan(PARASITIC_ELEVATED_A);
    expect(MIN_QUIESCENT_S).toBe(1800);
  });
});

/**
 * ⚠️ BEFORE FIRMWARE 0.28 THE PARKED-DRAW ACCUMULATOR WAS RECTIFIED. Soc.h
 * added only discharge passes, so zero-mean sensor noise (measured ±81 mA)
 * inflated the "mean draw" by about 30 mA - a number that only ever errs
 * high. 0.28 integrates both signs and announces it (RawState byte 2 bit 1 ->
 * parkRestIsNet). A rectified figure is an UPPER BOUND, and an upper bound
 * cannot convict: it may say "normal" (the real draw is lower still) but
 * never "high".
 */
describe('a rectified (pre-0.28) parked mean is an upper bound', () => {
  for (const semantics of [false, null, undefined]) {
    it(`parkRestIsNet ${semantics}: 200 mA is never 'high', and says 'upper bound'`, () => {
      const v = assessParasitic(park(0.200, 10, { parkRestIsNet: semantics })) as any;
      expect(v.kind).toBe('assessed');
      expect(v.band).not.toBe('high');
      expect(v.band).toBe('elevated');
      expect(v.detail).toMatch(/upper bound/);
    });
  }

  it('an upper bound under the normal line is still normal', () => {
    const v = assessParasitic(park(0.025, 10, { parkRestIsNet: false })) as any;
    expect(v.band).toBe('normal');
    expect(v.detail).toMatch(/upper bound/);
  });

  it('net semantics (0.28+) keep the full bands and no caveat', () => {
    const v = assessParasitic(park(0.200, 10, { parkRestIsNet: true })) as any;
    expect(v.band).toBe('high');
    expect(v.detail).not.toMatch(/upper bound/);
  });

  it('an unzeroed rectified reading carries both caveats', () => {
    const v = assessParasitic(park(0.300, 10, { zeroed: false, parkRestIsNet: false })) as any;
    expect(v.kind).toBe('uncalibrated');
    expect(v.detail).toMatch(/upper bound/);
  });
});

describe('the parked draw comes from the board accumulators only', () => {
  it('quiescentDrawAmps ignores the whole-park figures', () => {
    // parkAs/parkSeconds include the minutes modules stay awake after key-off;
    // only the quiescent-pass accumulators are the parasitic draw.
    const a = park(0.040, 10);
    const b = { ...a, parkAs: -999 * 3600, parkSeconds: 1 };
    expect(quiescentDrawAmps(b)).toBeCloseTo(quiescentDrawAmps(a)!, 12);
  });
});
