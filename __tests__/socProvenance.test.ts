/**
 * Every charge figure carries its provenance.
 *
 * ⚠️ THREE WAYS A NUMBER WITHOUT ONE REACHED THE SCREEN. connectTo seeded an
 * anchored, percent-bearing SocState from an OCV of ANY age and reset
 * secondsSinceAnchor to 0, while refreshFleet refused the same row past 12 h
 * (W1-071) - so a fresh phone could show a six-week-old voltage as
 * "Confirmed, measured at rest". The vehicle screen's "Rested voltage" row read
 * the OLDEST stored OCV of a DESC list (W1-070). And the phone wrote an "OCV"
 * row from raw terminal volts after 30 min of quiet with no relaxation fit
 * (W2-084). The three pure helpers here are what both call sites now share, so
 * a third one cannot diverge again.
 *
 * ⚠️ AND THE QUALIFIER THRESHOLDS WERE UNPINNED (W2-034): widening 'Confirmed'
 * from 0.85 to 0.5 passed all 608 tests. They are pinned by value below; any
 * change to them is a reviewed contract change, not a tuning.
 */
import {
  MAX_OCV_SEED_AGE_S, SOC_ANCHOR_REST_S, initialSocState, seedPhoneCount, seedSocFromOcv, restedOcvForDisplay, shouldRecordLiveOcv,
  socQuality, socStateFromOcv, stepSoc,
} from '../src/domain/estimation';
import { REST, SETTLED_REST_S } from '../src/domain/chemistry';
import { Chemistry, TFlag } from '../src/device/contract';

const NOW = 1_790_700_000;
const FLOODED = Chemistry.Flooded;
const row = (ageS: number, over: Partial<{ volts: number; temp_c: number | null; rested_s: number | null }> = {}) => ({
  epoch_s: NOW - ageS, volts: 12.63, temp_c: 32.6, rested_s: 3900, ...over,
});

describe('seedSocFromOcv - the one guarded seed for both call sites', () => {
  it('refuses a row older than MAX_OCV_SEED_AGE_S (12 h): 13 h gives null', () => {
    expect(MAX_OCV_SEED_AGE_S).toBe(12 * 3600);
    expect(seedSocFromOcv(row(13 * 3600), FLOODED, NOW)).toBeNull();
  });
  it('a 2 h old row seeds anchored and CARRIES its age as secondsSinceAnchor', () => {
    // ⚠️ THE VALUE-LEVEL GUARD (mutation A15): connectTo used to reset the age
    // to 0, so the decay that follows started from a lie.
    const s = seedSocFromOcv(row(7200), FLOODED, NOW)!;
    expect(s).not.toBeNull();
    expect(s.anchored).toBe(true);
    expect(s.secondsSinceAnchor).toBe(7200);
    expect(s.soc * 100).toBeCloseTo(96.26, 1);             // 12.63 V at 32.6 C, BCI (v25 12.6201)
    expect(s.restedSeconds).toBe(3900);
  });
  it('is exactly socStateFromOcv plus the age - no second formula', () => {
    // B3.2: the seed also carries the SOC-7 count (seedPhoneCount); its legacy fields are unchanged.
    const s = seedSocFromOcv(row(600), FLOODED, NOW)!;
    const ref = socStateFromOcv(12.63, FLOODED, 32.6, 3900);
    const { count, ...legacy } = s;
    expect({ ...legacy, secondsSinceAnchor: 0 }).toEqual(ref);
    expect(count).toEqual(seedPhoneCount(row(600), FLOODED, 600));
    // A 3900 s reading is not a 12-hour one: no count.
    expect(count!.anchored).toBe(false);
  });
  it('refuses a missing row, a row from the future, and an unknown chemistry', () => {
    expect(seedSocFromOcv(null, FLOODED, NOW)).toBeNull();
    expect(seedSocFromOcv(row(-60), FLOODED, NOW)).toBeNull();
    expect(seedSocFromOcv(row(600), 5 as Chemistry, NOW)).toBeNull();
  });
  // RE-PINNED (plan B1.6, D6): this asserted "reads a null temperature as
  // 25 C". A null temperature now seeds nothing; the null rested_s half of the
  // old assertion is kept on a row with a measured temperature.
  it('refuses a null temperature (never 25 C) and reads a null rested_s as 0', () => {
    expect(seedSocFromOcv(row(600, { temp_c: null, rested_s: null }), FLOODED, NOW)).toBeNull();
    expect(seedSocFromOcv(row(600, { temp_c: NaN, rested_s: 3900 }), FLOODED, NOW)).toBeNull();
    expect(seedSocFromOcv(row(600, { temp_c: 25, rested_s: 3900 }), FLOODED, NOW, { tempValid: false })).toBeNull();
    const s = seedSocFromOcv(row(600, { temp_c: 25, rested_s: null }), FLOODED, NOW)!;
    expect(s.soc).toBeCloseTo(socStateFromOcv(12.63, FLOODED, 25, 0).soc, 9);
    expect(s.restedSeconds).toBe(0);
  });
  it('the boundary: exactly 12 h is still accepted, one second more is not', () => {
    expect(seedSocFromOcv(row(MAX_OCV_SEED_AGE_S), FLOODED, NOW)).not.toBeNull();
    expect(seedSocFromOcv(row(MAX_OCV_SEED_AGE_S + 1), FLOODED, NOW)).toBeNull();
  });
});

describe('restedOcvForDisplay - the NEWEST settled reading, never the oldest', () => {
  const desc = [
    row(2 * 86400, { volts: 12.63, rested_s: 3900 }),           // newest, a device anchor
    row(20 * 86400, { volts: 12.50, rested_s: 1800 }),          // a 30-min live row: not settled
    row(90 * 86400, { volts: 12.31, rested_s: 43200 }),         // oldest
  ];
  it('returns 12.63 from the DESC list, with its temperature and age', () => {
    const r = restedOcvForDisplay(desc, NOW)!;
    expect(r.volts).toBe(12.63);
    expect(r.tempC).toBe(32.6);
    expect(r.ageS).toBe(2 * 86400);
  });
  it('skips rows rested less than 3900 s, the CDR fit horizon', () => {
    const r = restedOcvForDisplay([row(3600, { volts: 12.80, rested_s: 3899 }), ...desc], NOW)!;
    expect(r.volts).toBe(12.63);
    expect(restedOcvForDisplay([row(3600, { volts: 12.80, rested_s: 3900 })], NOW)!.volts).toBe(12.80);
  });
  it('returns null when nothing is settled, and never a half-hour row', () => {
    expect(restedOcvForDisplay([], NOW)).toBeNull();
    expect(restedOcvForDisplay([row(600, { rested_s: 1800 })], NOW)).toBeNull();
  });
  it('does NOT use MAX_OCV_SEED_AGE_S as a display bound - a 3-day-old anchor is shown, with its age', () => {
    // The verifier's point: readings are rare, and blanking the row past 12 h
    // would blank it for nearly every user. Age is disclosed instead.
    expect(restedOcvForDisplay([row(3 * 86400)], NOW)!.ageS).toBe(3 * 86400);
  });
  it('is order-independent: picks by epoch, not by position', () => {
    const r = restedOcvForDisplay([...desc].reverse(), NOW)!;
    expect(r.volts).toBe(12.63);
  });
});

// RE-PINNED (plan B3.2, OCV-10): the threshold moved from four hours (SETTLED_REST_S) to TWELVE
// (SOC_ANCHOR_REST_S = TRUE_REST_S), counted in phone-observed quiet: at four hours the settling bound is
// still 212 mV, and a stored soc is never recomputed. Four hours and the old boundary are now refused.
describe('shouldRecordLiveOcv - the phone writes an OCV only after TWELVE hours of quiet it watched', () => {
  it('30 min (1800) and four hours (14400) are not an OCV; twelve hours (43200) is', () => {
    expect(shouldRecordLiveOcv(1800, 0, true)).toBe(false);
    expect(shouldRecordLiveOcv(14400, 0, true)).toBe(false);
    expect(REST.goodSeconds).toBe(SETTLED_REST_S);
    expect(shouldRecordLiveOcv(SETTLED_REST_S, 0, true)).toBe(false);
    expect(SOC_ANCHOR_REST_S).toBe(12 * 3600);
    expect(shouldRecordLiveOcv(SOC_ANCHOR_REST_S - 1, 0, true)).toBe(false);
    expect(shouldRecordLiveOcv(SOC_ANCHOR_REST_S, 0, true)).toBe(true);
  });
  it('never with the engine running or the alternator charging', () => {
    expect(shouldRecordLiveOcv(50000, TFlag.ENGINE_RUNNING, true)).toBe(false);
    expect(shouldRecordLiveOcv(50000, TFlag.CHARGING, true)).toBe(false);
    expect(shouldRecordLiveOcv(50000, TFlag.AT_REST | TFlag.SOC_VALID, true)).toBe(true);
  });
  it('REST.minSeconds itself is unchanged - stepSoc and restConfidence still use it', () => {
    expect(REST.minSeconds).toBe(30 * 60);
  });
});

describe('the qualifier thresholds, pinned by value (W2-034)', () => {
  const at = (confidence: number) => socQuality({ ...initialSocState(0.7, confidence, true) }).label;
  it.each([
    [0.85, 'Confirmed'],
    [0.8499, 'Good'],
    [0.6, 'Good'],
    [0.5999, 'Estimated'],
    [0.35, 'Estimated'],
    [0.3499, 'Rough'],
  ])('confidence %f -> %s', (c, label) => {
    expect(at(c)).toBe(label);
  });
  it('unanchored is "not measured" whatever the confidence', () => {
    expect(socQuality(initialSocState(0.5, 1.0, false)).label).toBe('not measured');
  });
  it('a 12 h device anchor is Confirmed; a 3900 s one is Estimated', () => {
    expect(socQuality(socStateFromOcv(12.6, FLOODED, 25, 43200)).label).toBe('Confirmed');
    expect(socQuality(socStateFromOcv(12.6, FLOODED, 25, 3900)).label).toBe('Estimated');
  });
  it('an anchored state decayed by stepSoc to about 0.55 is Estimated, not Confirmed', () => {
    // ⚠️ THE REACHABLE CASE: anchored is sticky, so a real rest re-anchors at
    // >= 0.9 and a drive then decays the confidence. Under mutation A5
    // (Confirmed at >= 0.5) this coulomb-counted drift would be badged
    // 'Confirmed - Measured at rest'.
    let s = socStateFromOcv(12.6, FLOODED, 25, 43200);
    for (let i = 0; i < 2000 && s.confidence > 0.55; i++) {
      s = stepSoc(s, { volts: 12.4, amps: -3, tempC: 25, tempValid: true, dtSeconds: 600, chemistry: FLOODED, capacityAh: 60, engineRunning: true });
    }
    expect(s.anchored).toBe(true);
    expect(s.confidence).toBeLessThanOrEqual(0.55);
    expect(s.confidence).toBeGreaterThanOrEqual(0.35);
    expect(socQuality(s).label).toBe('Estimated');
  });
});
