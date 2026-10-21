/**
 * JS build 45 - the Charge and Health figures always show something, and say
 * what it is (Chris, 2026-10-02: "can we always see the charge and health?",
 * and "can we have the cranks work regardless if it's missing a single
 * reading?"). domain/estimation.ts chargeFigure / provisionalSoh, and the
 * SAMPLES_LOST gate change.
 */
import {
  CFLAG_SAMPLES_LOST, chargeFigure, computeSoh, expectedNewResistance, initialSocState, provisionalSoh, socQuality,
  CHARGE_VOLTAGE_MAX_AGE_S, MIN_CRANKS_FOR_A_BAND,
} from '../src/domain/estimation';
import { CFlag, Chemistry, type CrankEvent } from '../src/device/contract';
import { socFromOcv } from '../src/domain/chemistry';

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
    expect(before.cranksUsable).toBe(10);
    expect(after.cranksUsable).toBe(16);
    expect(Math.round(before.soh * 100)).toBe(70);
    expect(Math.round(after.soh * 100)).toBe(68);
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
    expect(Math.round(p.soh * 100)).toBe(38);
    // ⚠️ RE-PINNED (B3.3, C18 / D53): the caption says it is not a health
    // measurement, the figure is capped Rough with a one-sided term for the
    // charge effect, and NO rank interval is shown (the narrow range would
    // hide the largest error: R read at ~25 % charge is inflated).
    expect(p.reason).toBe('measured at about 25 % charge - not a health measurement; charge and re-test');
    expect([p.lo, p.hi, p.q?.tier, p.source]).toEqual([null, null, 'rough', 'soft']);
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
    expect(p.soh).toBeCloseTo(Math.min(1, expectedNewResistance(625, Chemistry.Flooded) / soh.resistance!), 12);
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
  const anchored = { ...initialSocState(), soc: 0.83, confidence: 0.9, anchored: true };
  const parked = { epochS: NOW - 600, volts: 12.6, amps: -0.04, tempC: 25 };

  test('1. a measured (anchored) charge is shown as before', () => {
    const f = chargeFigure({ socState: anchored, reading: parked, lastRest: null, chemistry: Chemistry.Flooded, nowS: NOW });
    expect(f).toEqual({ pct: 83, kind: 'measured', label: socQuality(anchored).label, detail: socQuality(anchored).detail });
  });

  test('2. otherwise a parked, recent voltage gives an estimate, labelled as one', () => {
    const f = chargeFigure({ socState: initialSocState(), reading: parked, lastRest: null, chemistry: Chemistry.Flooded, nowS: NOW });
    expect(f.kind).toBe('voltage');
    expect(f.pct).toBe(Math.round(socFromOcv(12.6, Chemistry.Flooded, 25) * 100));
    expect(f.label).toBe('estimate');
    expect(f.detail).toMatch(/12\.60 V while parked/);
    const older = chargeFigure({ socState: null, reading: { ...parked, epochS: NOW - 2 * 3600 }, lastRest: null, chemistry: Chemistry.Flooded, nowS: NOW });
    expect(older.label).toBe('estimate, 2 h ago');
  });

  test('a voltage under load, while charging, or too old is not an estimate - the last rest is', () => {
    const lastRest = { volts: 12.63, tempC: 32.6, ageS: 3 * 86400 };
    for (const reading of [
      { ...parked, amps: -8.4, volts: 12.585 },              // Lukesmobile at 05:27 UTC: something drawing 8 A
      { ...parked, amps: 22, volts: 14.1 },                  // driving
      { ...parked, amps: 0, volts: 13.4 },                   // charging voltage with no current read
      { ...parked, epochS: NOW - CHARGE_VOLTAGE_MAX_AGE_S - 1 },
    ]) {
      const f = chargeFigure({ socState: null, reading, lastRest, chemistry: Chemistry.Flooded, nowS: NOW });
      expect(f.kind).toBe('last-rest');
      expect(f.pct).toBe(Math.round(socFromOcv(12.63, Chemistry.Flooded, 32.6) * 100));
      expect(f.label).toBe('last rest, 3 d ago');
    }
  });

  test('a board with no battery on it says so, rather than showing an old rest', () => {
    // The bench board on 2026-10-02: 0.003 V, nothing on B+.
    const f = chargeFigure({
      socState: null, reading: { epochS: NOW - 300, volts: 0.003, amps: -0.1, tempC: 28.6 },
      lastRest: { volts: 12.276, tempC: 42.6, ageS: 4 * 86400 }, chemistry: Chemistry.Flooded, nowS: NOW,
    });
    expect(f).toMatchObject({ pct: null, kind: 'none', label: 'no battery connected' });
  });

  test('4. nothing at all, or an unknown chemistry: a dash and "not measured"', () => {
    expect(chargeFigure({ socState: null, reading: null, lastRest: null, chemistry: Chemistry.Flooded, nowS: NOW }))
      .toMatchObject({ pct: null, kind: 'none', label: 'not measured' });
    expect(chargeFigure({ socState: null, reading: parked, lastRest: null, chemistry: 9, nowS: NOW }))
      .toMatchObject({ pct: null, kind: 'none' });
  });

  test('never the 0.5 placeholder of an unanchored state', () => {
    const f = chargeFigure({ socState: initialSocState(), reading: null, lastRest: null, chemistry: Chemistry.Flooded, nowS: NOW });
    expect(f.pct).toBeNull();
  });

  /*
   * Cross-phone report, 2026-10-07: two phones on the same board showed 81%
   * ("Confirmed, Measured at rest") and 67% ("Rough") at the same moment.
   * soc_state never syncs (store.ts), so the 67% phone was still quoting a
   * coulomb count anchored days ago while a newer rested reading - from
   * EITHER phone's connection - had long since synced into ocv_readings.
   * These pin the fix: whichever anchor is actually newer wins.
   */
  test('a stale local anchor defers to a newer shared rest (the 2026-10-07 report)', () => {
    const stale = { ...initialSocState(), soc: 0.665, confidence: 0.3, anchored: true, secondsSinceAnchor: 15 * 3600 };
    const newerRest = { volts: 12.735, tempC: 25, ageS: 2 * 3600 };
    const f = chargeFigure({ socState: stale, reading: null, lastRest: newerRest, chemistry: Chemistry.Flooded, nowS: NOW });
    expect(f.kind).toBe('last-rest');
    expect(f.pct).toBe(Math.round(socFromOcv(12.735, Chemistry.Flooded, 25) * 100));
  });

  test('a fresh local anchor still wins over an OLDER shared rest (the live phone keeps its own number)', () => {
    const fresh = { ...initialSocState(), soc: 0.807, confidence: 0.9, anchored: true, secondsSinceAnchor: 60 };
    const olderRest = { volts: 12.63, tempC: 25, ageS: 15 * 3600 };
    const f = chargeFigure({ socState: fresh, reading: null, lastRest: olderRest, chemistry: Chemistry.Flooded, nowS: NOW });
    expect(f).toEqual({ pct: 81, kind: 'measured', label: socQuality(fresh).label, detail: socQuality(fresh).detail });
  });

  test('a tie - the shared rest is exactly as old as the local anchor - keeps the local figure', () => {
    const s = { ...initialSocState(), soc: 0.5, confidence: 0.9, anchored: true, secondsSinceAnchor: 3600 };
    const tiedRest = { volts: 12.63, tempC: 25, ageS: 3600 };
    const f = chargeFigure({ socState: s, reading: null, lastRest: tiedRest, chemistry: Chemistry.Flooded, nowS: NOW });
    expect(f.kind).toBe('measured');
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
    // No other phone has ever connected to this board, so ocv_readings is
    // empty and restedOcvForDisplay/settledPick both hand chargeFigure null.
    // The comparison's `a.lastRest &&` guard must treat that as "nothing to
    // defer to", not as an age of 0 that would beat any local anchor.
    const stale = { ...initialSocState(), soc: 0.4, confidence: 0.15, anchored: true, secondsSinceAnchor: 9 * 86400 };
    const f = chargeFigure({ socState: stale, reading: null, lastRest: null, chemistry: Chemistry.Flooded, nowS: NOW });
    expect(f.kind).toBe('measured');
    expect(f.pct).toBe(40);
  });

  test('no local anchor at all (never anchored on this phone): the comparison never runs, shared tiers answer as before', () => {
    // socState null and socState unanchored are the two ways "no local
    // anchor" shows up; the `s?.anchored` guard must short-circuit both
    // before touching lastRest, regardless of how old or fresh lastRest is.
    const freshRest = { volts: 12.735, tempC: 25, ageS: 600 };
    expect(chargeFigure({ socState: null, reading: null, lastRest: freshRest, chemistry: Chemistry.Flooded, nowS: NOW }).kind)
      .toBe('last-rest');
    const unanchored = initialSocState();
    expect(chargeFigure({ socState: unanchored, reading: null, lastRest: freshRest, chemistry: Chemistry.Flooded, nowS: NOW }).kind)
      .toBe('last-rest');
  });

  test('both anchors are stale: the comparison still picks whichever is LESS old, not "stale shared" by default', () => {
    // The local anchor (6 days) is staler than the shared rest (2 days): the
    // shared one is the better of two bad options and wins, labelled with its
    // own real age so nobody mistakes it for a current reading.
    const localStaler = { ...initialSocState(), soc: 0.5, confidence: 0.1, anchored: true, secondsSinceAnchor: 6 * 86400 };
    const sharedLessStale = { volts: 12.5, tempC: 25, ageS: 2 * 86400 };
    const a = chargeFigure({ socState: localStaler, reading: null, lastRest: sharedLessStale, chemistry: Chemistry.Flooded, nowS: NOW });
    expect(a.kind).toBe('last-rest');
    expect(a.label).toBe('last rest, 2 d ago');

    // Reversed: the shared rest (6 days) is staler than the local anchor (2
    // days). The fresher one is the LOCAL anchor this time, and it must still
    // win - "prefer the shared tier" would be exactly the new default staleness
    // Chris is checking this is not.
    const localLessStale = { ...initialSocState(), soc: 0.72, confidence: 0.2, anchored: true, secondsSinceAnchor: 2 * 86400 };
    const sharedStaler = { volts: 12.3, tempC: 25, ageS: 6 * 86400 };
    const b = chargeFigure({ socState: localLessStale, reading: null, lastRest: sharedStaler, chemistry: Chemistry.Flooded, nowS: NOW });
    expect(b.kind).toBe('measured');
    expect(b.pct).toBe(72);
  });
});
