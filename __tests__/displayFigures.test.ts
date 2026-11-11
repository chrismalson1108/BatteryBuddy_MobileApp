/**
 * JS build 45 - the Charge and Health figures always show something, and say
 * what it is (Chris, 2026-10-02: "can we always see the charge and health?",
 * and "can we have the cranks work regardless if it's missing a single
 * reading?"). domain/estimation.ts chargeFigure / provisionalSoh, and the
 * SAMPLES_LOST gate change.
 */
import {
  CFLAG_SAMPLES_LOST, chargeFigure, computeSoh, emptyPhoneCount, expectedNewResistance, initialSocState, provisionalSoh, socQuality,
  CHARGE_VOLTAGE_MAX_AGE_S, MIN_CRANKS_FOR_A_BAND,
} from '../src/domain/estimation';
import { CFlag, Chemistry, type CrankEvent } from '../src/device/contract';
import { ocvFromSoc, socFromOcv } from '../src/domain/chemistry';

const FX = require('./fixtures/cranks_2026-10-02.json').cranks as Array<{
  d: 'L' | 'F'; seq: number; e: number; vr: number; vm: number; ip: number; iv: number | null; t: number | null; f: number;
}>;
const toCrank = (c: (typeof FX)[number]): CrankEvent => ({
  seq: c.seq, epochS: c.e, uptimeMs: 0, vRest: c.vr, vMin: c.vm, iPeak: c.ip, durationMs: 1000, rInt: null,
  ccaEst: null, tempC: c.t, sampleCount: 4000, flags: c.f, bucketMs: 0.256, prePoints: 0, vMax: c.vr,
  iMax: 0, iAtVmin: c.iv ?? c.ip, tVminMs: 0, tIpeakMs: 0, tRecoverMs: 0, tCatchMs: 300,
} as unknown as CrankEvent);
const NOW = 1790917000;
const luke = FX.filter((c) => c.d === 'L').map(toCrank);
const falcon = FX.filter((c) => c.d === 'F').map(toCrank);
const lukeInput = { cranks: luke, ratedCca: 625, chemistry: Chemistry.Flooded, baselineResistance: null, installedAt: 1685638800, now: NOW };
const falconInput = { cranks: falcon, ratedCca: 640, chemistry: Chemistry.Flooded, baselineResistance: null, installedAt: 1635786000, now: NOW };

describe('health: a crank with missed readings counts (the 2026-10-02 field data)', () => {
  test('Lukesmobile: the SAMPLES_LOST cranks #14-#20 now count, and the figure barely moves', () => {
    const flagged = luke.filter((c) => c.flags & CFLAG_SAMPLES_LOST).map((c) => c.seq).sort((a, b) => a - b);
    expect(flagged).toEqual([14, 15, 16, 17, 18, 19, 20]);
    const before = computeSoh({ ...lukeInput, cranks: luke.filter((c) => !(c.flags & CFLAG_SAMPLES_LOST)) });
    const after = computeSoh(lukeInput);
    // 70% from the ten old usable cranks; 68% once the six flagged ones that pass
    // every other gate count too (#16 is also REST_UNCERTAIN, still refused).
    // RE-PINNED (OPEN_WORK.md E8, firmware 0.40.0): those were D3 ratios; on the linear scale the same
    // medians read 2 - 1/0.70 and 2 - 1/0.676, 57 % and 52 %, and the band (same resistance lines) is unchanged.
    expect(before.cranksUsable).toBe(10);
    expect(after.cranksUsable).toBe(16);
    expect(Math.round(before.soh * 100)).toBe(57);
    expect(Math.round(after.soh * 100)).toBe(52);
    expect(after.band).toBe('watch');
    expect(provisionalSoh(lukeInput, after)).toBeNull();     // a real figure, nothing provisional
  });
});

describe('provisionalSoh: a figure to show when there is no band', () => {
  test('the bench board: every start refused for a soft reason gives a muted figure with the reason', () => {
    const soh = computeSoh(falconInput);
    expect(soh.band).toBe('unknown');
    expect(soh.cranksUsable).toBe(0);
    const p = provisionalSoh(falconInput, soh)!;
    expect(p).not.toBeNull();
    // E8: the Falcon's R25 is past twice R_new (ratio 38 %), so linear health is 0 %.
    expect(Math.round(p.soh * 100)).toBe(0);
    // ⚠️ RE-PINNED (B3.3, C18 / D53): the caption says it is not a health
    // measurement, the figure is capped Rough with a one-sided term for the
    // charge effect, and NO rank interval is shown (the narrow range would
    // hide the largest error: R read at ~25 % charge is inflated).
    expect(p.reason).toBe('measured at about 25 % charge - not a health measurement; charge and re-test');
    // RE-PINNED (E8): withheld, not Rough. At R25 past twice R_new the figure is 0 % and no term - derate,
    // curve, nor the charge effect at 25 % (R reads up to 1.25x high, still past 2x) - can lift it, so the range
    // has zero width, and a zero-width range is withheld, never shown as exact. Tighter than Rough, never looser.
    expect([p.lo, p.hi, p.q?.tier, p.source]).toEqual([null, null, 'withheld', 'soft']);
  });

  test('one or two usable starts: computeSoh\'s own median, "N of 3 starts needed"', () => {
    const two = luke.filter((c) => c.seq === 19 || c.seq === 20);
    const input = { ...lukeInput, cranks: two };
    const soh = computeSoh(input);
    expect(soh.band).toBe('unknown');
    const p = provisionalSoh(input, soh)!;
    // B3.3 (C2): computeSoh carries NaN, not a figure, without a band; the
    // provisional figure is the same median, against the same reference.
    expect(Number.isNaN(soh.soh)).toBe(true);
    expect(p.soh).toBeCloseTo(Math.max(0, Math.min(1, 2 - soh.resistance! / expectedNewResistance(625, Chemistry.Flooded))), 12);
    expect(p.reason).toBe(`2 of ${MIN_CRANKS_FOR_A_BAND} starts needed`);
  });

  test('a no-start, or a start with no temperature, is never a figure', () => {
    const noStart = falcon.map((c) => ({ ...c, flags: c.flags | CFlag.NO_START }));
    expect(provisionalSoh({ ...falconInput, cranks: noStart }, computeSoh({ ...falconInput, cranks: noStart }))).toBeNull();
    const noTemp = falcon.map((c) => ({ ...c, tempC: null }));
    expect(provisionalSoh({ ...falconInput, cranks: noTemp }, computeSoh({ ...falconInput, cranks: noTemp }))).toBeNull();
    expect(provisionalSoh({ ...falconInput, cranks: [] }, computeSoh({ ...falconInput, cranks: [] }))).toBeNull();
  });

  test('an unknown chemistry is never a figure', () => {
    const input = { ...falconInput, chemistry: 7 as Chemistry };
    expect(provisionalSoh(input, computeSoh(input))).toBeNull();
  });
});

describe('chargeFigure: always a number when there is anything to go on, and what it is', () => {
  /*
   * RE-PINNED (plan B3.2). The measured tier is now the phone's SOC-7 count (SocState.count), qualified by
   * bands.counterTerms; the label is the qualifier's tier and every figure carries q. The legacy
   * `anchored` flag no longer makes a figure 'measured' on its own (those fields keep today's meaning for
   * the alert path, D51). The behaviours these tests pinned are kept, stated on the count: a newer
   * convertible shared rest outranks an older count, a fresher count outranks an older rest, a tie keeps
   * the count, no rest means nothing to defer to. What changed is that a count too uncertain to bound
   * (days of counting on an unzeroed channel) is withheld and the lower tiers answer, and the voltage tier
   * carries its settling bound (withheld when the engine-off time is unknown or recent).
   */
  const BAT = { rated_ah: 50, rated_cca: 640 };
  const CAL = { deviceId: '441d644f733a' };
  /** An anchored phone count: a 12-hour rest `sinceS` ago at 25 °C, counted quietly at 25 °C since. */
  const counted = (soc: number, sinceS: number) => ({
    ...initialSocState(), soc, confidence: 0.9, anchored: true, secondsSinceAnchor: sinceS,
    count: {
      ...emptyPhoneCount(), soc, anchored: true, anchorKind: 'rested12h' as const, anchorEpochS: NOW - sinceS, anchorParkedS: 43200,
      anchorTempC: 25, anchorTempValid: true, anchorVoltsCalibrated: false, anchorVolts: ocvFromSoc(soc, Chemistry.Flooded),
      anchorSoc: soc, sinceAnchorS: sinceS, countedS: sinceS, validS: sinceS, tempBins: { 25: sinceS }, tMinC: 25, tMaxC: 25,
    },
  });
  const parked = { epochS: NOW - 600, volts: 12.6, amps: -0.04, tempC: 25 };
  const fig = (a: Partial<Parameters<typeof chargeFigure>[0]>) => chargeFigure({
    socState: null, reading: null, lastRest: null, chemistry: Chemistry.Flooded, nowS: NOW, battery: BAT, cal: CAL, ...a,
  });

  test('1. a measured (anchored) count is shown with its qualifier: Rough, a range, the phone named', () => {
    const f = fig({ socState: counted(0.83, 600), reading: parked });
    expect(f).toMatchObject({ pct: 83, kind: 'measured', source: 'phone', label: 'Rough' });
    expect(f.q.tier).toBe('rough');
    expect(f.q.lo!).toBeLessThan(83);
    expect(f.q.hi!).toBeGreaterThanOrEqual(83);
    // The unresolved beyond-12 h term (162 mV) alone puts the low side past the Estimated bar.
    expect(83 - f.q.lo!).toBeGreaterThan(15);
  });

  test('1b. the legacy anchored flag alone is not a measured figure (no count, no number)', () => {
    const legacy = { ...initialSocState(), soc: 0.83, confidence: 0.9, anchored: true };
    const f = fig({ socState: legacy });
    expect(f.kind).toBe('none');
    expect(f.pct).toBeNull();
    expect(socQuality(legacy).label).toBe('Confirmed');   // what the alert path still reads (D51)
  });

  test('2. otherwise a parked, recent voltage gives an estimate, labelled with the hours since the engine stopped', () => {
    const f = fig({ socState: initialSocState(), reading: parked, stopS: NOW - 600 - 16 * 3600 });
    expect(f.kind).toBe('voltage');
    expect(f.pct).toBe(Math.round(socFromOcv(12.6, Chemistry.Flooded, 25) * 100));
    expect(f.label).toBe('estimate, reads high · 16h after engine off');
    expect(f.detail).toMatch(/12\.60 V while parked/);
    expect(f.q.tier).toBe('rough');
    const older = fig({ reading: { ...parked, epochS: NOW - 2 * 3600 }, stopS: NOW - 2 * 3600 - 16 * 3600 });
    expect(older.label).toBe('estimate, reads high · 16h after engine off, 2 h ago');
  });

  test('2b. with no engine-off time the voltage is taken as 65 minutes after the stop: withheld, and says why', () => {
    const f = fig({ reading: parked });
    expect(f.kind).toBe('none');   // no number shown: 'none', with the voltage tier's label
    expect(f.pct).toBeNull();
    expect(f.q.tier).toBe('withheld');
    expect(f.label).toBe('estimate, reads high · engine-off time unknown (taken as 65 min)');
    // The 65-minute settling bound is 313 mV: the same reading 65 min after a stop is withheld too.
    expect(fig({ reading: parked, stopS: parked.epochS - 65 * 60 }).q.tier).toBe('withheld');
  });

  test('2c. three hours after the engine stopped the voltage reads high: withheld or Rough, never better', () => {
    const f = fig({ reading: parked, stopS: parked.epochS - 3 * 3600 });
    expect(f.kind).toBe(f.q.tier === 'withheld' ? 'none' : 'voltage');
    expect(f.label).toMatch(/reads high · 3h after engine off/);
    expect(['withheld', 'rough']).toContain(f.q.tier);
  });

  test('a voltage under load, while charging, or too old is not an estimate - the last rest is', () => {
    const lastRest = { volts: 12.63, tempC: 32.6, ageS: 3 * 86400, restedS: 43200 };
    for (const reading of [
      { ...parked, amps: -8.4, volts: 12.585 },              // Lukesmobile at 05:27 UTC: something drawing 8 A
      { ...parked, amps: 22, volts: 14.1 },                  // driving
      { ...parked, amps: 0, volts: 13.4 },                   // charging voltage with no current read
      { ...parked, epochS: NOW - CHARGE_VOLTAGE_MAX_AGE_S - 1 },
    ]) {
      const f = fig({ reading, lastRest });
      expect(f.kind).toBe('last-rest');
      expect(f.pct).toBe(Math.round(socFromOcv(12.63, Chemistry.Flooded, 32.6) * 100));
      // E35 (Chris, 2026-11-11): ages in words, "5 days ago" (chargeAgoText).
      expect(f.label).toBe('last rest, 3 days ago');
      expect(f.q.caps).toContain('single-observation');
    }
    expect(fig({ lastRest: { ...lastRest, drivenSince: true } }).label).toBe('last rest, 3 days ago · has been driven since');
  });

  test('a board with no battery on it says so, rather than showing an old rest', () => {
    // The bench board on 2026-10-02: 0.003 V, nothing on B+.
    const f = fig({
      reading: { epochS: NOW - 300, volts: 0.003, amps: -0.1, tempC: 28.6 },
      lastRest: { volts: 12.276, tempC: 42.6, ageS: 4 * 86400, restedS: 43200 },
    });
    expect(f).toMatchObject({ pct: null, kind: 'none', label: 'no battery connected' });
    expect(f.q.tier).toBe('withheld');
  });

  test('4. nothing at all, or an unknown chemistry: a dash and "not measured"', () => {
    expect(fig({})).toMatchObject({ pct: null, kind: 'none', label: 'not measured' });
    expect(fig({ reading: parked, chemistry: 9 })).toMatchObject({ pct: null, kind: 'none' });
  });

  test('never the 0.5 placeholder of an unanchored state', () => {
    expect(fig({ socState: initialSocState() }).pct).toBeNull();
  });

  test('no rating, no phone count (never an assumed 60 Ah)', () => {
    const f = fig({ socState: counted(0.83, 600), battery: null });
    expect(f.kind).toBe('none');
    expect(f.q.caps).toContain('no-rating');
  });

  /*
   * Cross-phone report, 2026-10-07: two phones on the same board showed 81%
   * ("Confirmed, Measured at rest") and 67% ("Rough") at the same moment.
   * soc_state never syncs (store.ts), so the 67% phone was still quoting a
   * coulomb count anchored days ago while a newer rested reading - from
   * EITHER phone's connection - had long since synced into ocv_readings.
   * These pin the fix: whichever anchor is actually newer wins.
   */
  test('a stale local count defers to a newer shared rest (the 2026-10-07 report)', () => {
    const newerRest = { volts: 12.735, tempC: 25, ageS: 2 * 3600, restedS: 43200 };
    const f = fig({ socState: counted(0.665, 15 * 3600), lastRest: newerRest });
    expect(f.kind).toBe('last-rest');
    expect(f.pct).toBe(Math.round(socFromOcv(12.735, Chemistry.Flooded, 25) * 100));
  });

  test('a fresh local count still wins over an OLDER shared rest (the live phone keeps its own number)', () => {
    const olderRest = { volts: 12.63, tempC: 25, ageS: 15 * 3600, restedS: 43200 };
    const f = fig({ socState: counted(0.807, 60), lastRest: olderRest });
    expect(f).toMatchObject({ pct: 81, kind: 'measured', source: 'phone', label: 'Rough' });
  });

  test('a tie - the shared rest is exactly as old as the local anchor - keeps the local figure', () => {
    const tiedRest = { volts: 12.63, tempC: 25, ageS: 3600, restedS: 43200 };
    expect(fig({ socState: counted(0.5, 3600), lastRest: tiedRest }).kind).toBe('measured');
  });

  test('a newer rest whose temperature is not a measurement does NOT hide the count (B3.2 decision; B1.6 hand-off)', () => {
    // During 733a's freeze the newer rest carried tempC null; it used to outrank the count and then convert to
    // nothing. Now the count answers, and keeps its Rough cap.
    const unconvertible = { volts: 12.63, tempC: null, ageS: 600, restedS: 43200 };
    const s = { ...counted(0.807, 3600), tempValid: false, tempInvalidSinceS: NOW - 1800 };
    const f = fig({ socState: s, lastRest: unconvertible });
    expect(f).toMatchObject({ kind: 'measured', source: 'phone', label: 'Rough' });
    expect(f.q.caps).toContain('temperature-invalid');
    expect(f.detail).toMatch(/temperature unavailable since/);
  });

  /*
   * Chris, 2026-10-07: three more cases to pin before trusting the age
   * comparison above: a battery that has never had a synced rest at all, a
   * battery with no local anchor at all, and both anchors stale at once (so
   * the fix is not just trading one staleness for another). The first two
   * are the comparison's own null/false short-circuits; the third proves the
   * comparison picks the LESS stale of the two rather than always deferring.
   */
  test('a battery that has never had ANY synced rest: lastRest is null, not a reading to compare against', () => {
    // No rest to defer to: the count answers - while its band can be bounded. A 9-day-old count on an
    // unzeroed channel cannot (its offset band alone is far past the Rough bar), so it is withheld, with
    // its reason, and never shown as the 40 % it holds.
    const young = fig({ socState: counted(0.4, 3 * 3600) });
    expect(young).toMatchObject({ kind: 'measured', pct: 40 });
    const old = fig({ socState: counted(0.4, 9 * 86400) });
    expect(old.kind).toBe('none');
    expect(old.pct).toBeNull();
    expect(old.label).toMatch(/^not computed \(/);
    expect(old.q.tier).toBe('withheld');
  });

  test('no local anchor at all (never anchored on this phone): the comparison never runs, shared tiers answer as before', () => {
    const freshRest = { volts: 12.735, tempC: 25, ageS: 600, restedS: 43200 };
    expect(fig({ lastRest: freshRest }).kind).toBe('last-rest');
    expect(fig({ socState: initialSocState(), lastRest: freshRest }).kind).toBe('last-rest');
  });

  test('both anchors are stale: the comparison still picks whichever is LESS old, not "stale shared" by default', () => {
    // The local count (6 days) is staler than the shared rest (2 days): the shared one wins.
    const sharedLessStale = { volts: 12.5, tempC: 25, ageS: 2 * 86400, restedS: 43200 };
    const a = fig({ socState: counted(0.5, 6 * 86400), lastRest: sharedLessStale });
    expect(a.kind).toBe('last-rest');
    expect(a.label).toBe('last rest, 2 days ago');
    // Reversed: the local count (2 h) is fresher than the shared rest (6 days): the count wins.
    const sharedStaler = { volts: 12.3, tempC: 25, ageS: 6 * 86400, restedS: 43200 };
    const b = fig({ socState: counted(0.72, 2 * 3600), lastRest: sharedStaler });
    expect(b.kind).toBe('measured');
    expect(b.pct).toBe(72);
  });
});
