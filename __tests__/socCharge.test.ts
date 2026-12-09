/**
 * The SOC-7 phone count and the charge figure's qualifier (plan B3.2, amendments C1, C5, C13; the B1.6
 * hand-offs N2 and the freeze decision). Synthetic unless a test says otherwise: these pin the rules, not
 * accuracy.
 *
 * Why two counts live in one SocState (socEstimation PhoneCount): the top-level fields keep today's
 * semantics for the alert path (D51, pinned by the guard ratchet's alerts.socProducerVectors); the count
 * is what a screen shows. Tests below that touch the top-level fields say so.
 */
import { Chemistry, RawFlag, TFlag } from '../src/device/contract';
import { ocvFromSoc, socFromOcv } from '../src/domain/chemistry';
import {
  MAX_OCV_SEED_AGE_S, SEED_MIN_RESTED_S, SOC_ANCHOR_REST_S, capacityFor, chargeFigure, emptyPhoneCount, freshenLoadedSocState,
  freshestCount, initialSocState, noteUnobservedTime, seedSocFromLiveEstimator, seedSocFromOcv, seedTier, shouldRecordLiveOcv, stepSoc,
  type PhoneCount, type SocState, type SocStepInput,
} from '../src/domain/socEstimation';
import {
  BOARD_CAPACITY_TOLERANCE_AH, BOARD_SOC_READ_SLACK_S, LIVE_WATCH_LOG_SLACK_S, anchorBand, boardCountFromEstimator, boardCountQualified, calForWindow,
  chargeCalFromSnapshots, countWindowFromLog, engineStopFromLog, gapShowsActivity, lowEdgeLinearLo, phoneCountIntervals, phoneCountQualified,
  stopForReading, withLiveBoardSoc, type BoardCountInput,
} from '../src/domain/socCharge';
import { combine, TIER_CONFIDENCE } from '../src/domain/qualifier';
import { UNOBSERVED_GAP_DRAW_A } from '../src/domain/provenance';
import { decodeCount, encodeCount } from '../src/state/socPersist';
import { fakeRawState } from '../test-utils/fakeTransport';

const FL = Chemistry.Flooded;
const NOW = 1_800_000_000;
const BAT = { rated_ah: 50, rated_cca: 640 };
const CAL = { deviceId: '441d644f733a' };

/** One stepSoc input, quiet at 12.60 V and 25 °C unless overridden. */
const step = (over: Partial<SocStepInput> = {}): SocStepInput => ({
  volts: 12.6, amps: 0, tempC: 25, tempValid: true, dtSeconds: 60, chemistry: FL, capacityAh: 50, counterCapacityAh: 50,
  ...over,
});
/** Run n steps from s. */
const run = (s: SocState, n: number, over: Partial<SocStepInput> = {}, t0 = NOW): SocState => {
  let x = s;
  for (let i = 0; i < n; i++) x = stepSoc(x, step({ nowS: t0 + 60 * (i + 1), ...over }));
  return x;
};
const row12h = (over: Partial<{ epoch_s: number; volts: number; temp_c: number | null; rested_s: number | null }> = {}) =>
  ({ epoch_s: NOW - 600, volts: 12.6, temp_c: 25, rested_s: 43200, ...over });

describe('SOC-7: the count pulls toward the OCV only after 12 h of quiet the phone watched, at a measured temperature', () => {
  test('before 12 h it only integrates; at exactly 12 h it re-anchors to socFromOcv(V) (the existing hard re-anchor)', () => {
    let s = run(initialSocState(), 719);                       // 11 h 59 min quiet
    expect(s.count!.quietS).toBe(719 * 60);
    expect(s.count!.anchored).toBe(false);
    s = run(s, 1, {}, NOW + 719 * 60);                          // 12 h 00 min
    expect(s.count!.quietS).toBe(SOC_ANCHOR_REST_S);
    expect(s.count!).toMatchObject({ anchored: true, anchorKind: 'rested12h', anchorParkedS: SOC_ANCHOR_REST_S, anchorTempValid: true });
    expect(s.count!.soc).toBe(socFromOcv(12.6, FL, 25));
    expect(s.count!.anchorEpochS).toBe(NOW + 720 * 60);
  });

  test('the legacy fields still pull from 30 minutes, as today (D51: the alert path reads them)', () => {
    const s = run({ ...initialSocState(0.95, 0.5) }, 120);    // 2 h quiet at 12.60 V (~89 %)
    expect(s.count!.anchored).toBe(false);
    expect(s.soc).toBeLessThan(0.95);                           // pulled toward the OCV
    expect(s.anchored).toBe(true);
  });

  test('a null temperature still integrates, with no pull: 36 A out for 60 s is -0.6 Ah', () => {
    const seeded = seedSocFromOcv(row12h(), FL, NOW)!;
    expect(seeded.count!.anchored).toBe(true);
    const s = stepSoc(seeded, step({ amps: -36, tempC: NaN, tempValid: false, nowS: NOW + 60 }));
    expect(s.count!.dischargeAh).toBeCloseTo(0.6, 12);
    expect((seeded.count!.soc - s.count!.soc) * 50).toBeCloseTo(0.6, 12);
    expect(s.count!.invalidS).toBe(60);
    // ...and however long it is quiet afterwards, no re-anchor without a measured temperature.
    const q = run(s, 800, { tempC: NaN, tempValid: false }, NOW + 60);
    expect(q.count!.anchorKind).toBe('seed12h');
    expect(q.count!.quietS).toBe(800 * 60);
  });

  test('held (not yet judged) frames never re-anchor, even past 12 h', () => {
    const s = run(initialSocState(), 900, { holdCorrection: true });
    expect(s.count!.anchored).toBe(false);
    expect(s.count!.quietS).toBe(900 * 60);
    expect(run(s, 1).count!.anchored).toBe(true);              // the first judged quiet frame
  });

  test('no rating: no count at all (never an assumed 60 Ah); the legacy fields keep their fallback', () => {
    const seeded = seedSocFromOcv(row12h(), FL, NOW)!;
    const s = stepSoc(seeded, step({ amps: -10, counterCapacityAh: null, nowS: NOW + 60 }));
    expect(s.count!.anchored).toBe(false);
    expect(s.soc).toBeLessThan(seeded.soc);                    // legacy integrates at capacityAh (60 or CCA/10 in the store)
    expect(capacityFor({ rated_ah: 50 })).toEqual({ ah: 50, source: 'rated' });
    expect(capacityFor({ rated_ah: null, rated_cca: 640 })).toEqual({ ah: 64, source: 'cca' });
    expect(capacityFor({ rated_ah: null, rated_cca: null })).toBeNull();
    expect(capacityFor(null)).toBeNull();
  });

  test('a sample the current guard refuses adds nothing and withholds the count until the next re-anchor', () => {
    const seeded = seedSocFromOcv(row12h(), FL, NOW)!;
    const s = stepSoc(seeded, step({ volts: 11.478, amps: 1200, dtSeconds: 9, nowS: NOW + 9 }));
    expect(s.count!.soc).toBe(seeded.count!.soc);
    expect(s.count!.refusedS).toBe(9);
    const q = phoneCountQualified(s, { battery: BAT, cal: CAL, chem: FL });
    expect(q.tier).toBe('withheld');
    expect(q.caps).toContain('fault-in-window');
    // A 12-hour rest re-anchors and clears it.
    const later = run(s, 721, {}, NOW + 9);
    expect(later.count!.refusedS).toBe(0);
    expect(phoneCountQualified(later, { battery: BAT, cal: CAL, chem: FL }).tier).not.toBe('withheld');
  });
});

describe('seeding: only a 12-hour reading, and no rest clock carried', () => {
  test('a seed\'s count starts with quietS 0 (the legacy restedSeconds still carries the row\'s rest, for D51)', () => {
    const s = seedSocFromOcv(row12h(), FL, NOW)!;
    expect(s.count!).toMatchObject({ anchored: true, anchorKind: 'seed12h', quietS: 0, anchorParkedS: 43200, anchorEpochS: NOW - 600 });
    expect(s.count!.gapS).toBe(600);                           // the seed's age: time the phone did not watch
    expect(s.restedSeconds).toBe(43200);
  });

  test('the first quiet frame after a 43200 s seed is NOT Confirmed and does not re-anchor', () => {
    const s = stepSoc(seedSocFromOcv(row12h(), FL, NOW)!, step({ nowS: NOW + 60 }));
    expect(s.count!.anchorKind).toBe('seed12h');
    expect(s.count!.quietS).toBe(60);
    const f = chargeFigure({ socState: s, reading: null, lastRest: null, chemistry: FL, nowS: NOW + 60, battery: BAT, cal: CAL });
    expect(f.kind).toBe('measured');
    expect(f.q.tier).not.toBe('confirmed');
    expect(f.label).not.toBe('Confirmed');
  });

  test('a reading under 12 h seeds no count: 3900 s (the board\'s 65-minute result) and 4 h', () => {
    for (const rested of [3900, 14400, SEED_MIN_RESTED_S - 1]) {
      const s = seedSocFromOcv(row12h({ rested_s: rested }), FL, NOW)!;
      expect(s.count!.anchored).toBe(false);
    }
    expect(seedSocFromOcv(row12h({ rested_s: SEED_MIN_RESTED_S }), FL, NOW)!.count!.anchored).toBe(true);
  });

  test('a 3900 s LIVE reading seeds no count (the existing 3900 s live-seed pin keeps its legacy fields, D51)', () => {
    const raw = fakeRawState({ reboots: 7, tripChgAs: 3, lastOcvEpoch: NOW - 600, lastOcvVolts: 12.6, lastOcvTempC: 25, lastOcvRestedS: 3900 });
    const s = seedSocFromLiveEstimator(raw, FL, NOW)!;
    expect(s).not.toBeNull();
    expect(s.count!.anchored).toBe(false);
    const raw12 = fakeRawState({ reboots: 7, tripChgAs: 3, lastOcvEpoch: NOW - 600, lastOcvVolts: 12.6, lastOcvTempC: 25, lastOcvRestedS: 43200 });
    expect(seedSocFromLiveEstimator(raw12, FL, NOW)!.count!.anchored).toBe(true);
  });

  test('the seed\'s own tier and TIER_CONFIDENCE of it (what B4.4 reads): a 12-hour reading is Rough, 0.30', () => {
    expect(seedTier(row12h(), FL)).toEqual({ tier: 'rough', confidence: TIER_CONFIDENCE.rough });
    expect(seedTier(row12h({ rested_s: 3900 }), FL)).toEqual({ tier: 'withheld', confidence: 0 });
    expect(seedTier(row12h({ temp_c: null }), FL)).toEqual({ tier: 'withheld', confidence: 0 });
  });

  test('a seed whose log since the reading shows the battery used seeds no count (C5)', () => {
    expect(seedSocFromOcv(row12h(), FL, NOW, { gapActive: true })!.count!.anchored).toBe(false);
  });

  test('freshestCount: the newest anchored count among the candidates, whichever legacy state wins', () => {
    const old = seedSocFromOcv(row12h({ epoch_s: NOW - 6 * 3600 }), FL, NOW)!;
    const fresh = seedSocFromOcv(row12h({ epoch_s: NOW - 600 }), FL, NOW)!;
    expect(freshestCount(old, fresh, null).anchorEpochS).toBe(NOW - 600);
    expect(freshestCount(null, initialSocState()).anchored).toBe(false);
  });
});

describe('a persisted count across a disconnect (C5)', () => {
  const s = run(seedSocFromOcv(row12h({ epoch_s: NOW - 600 }), FL, NOW)!, 10);   // 10 min counted, then saved

  test('a 13-hour-old persisted state is refused (its count); the legacy fields load as they were', () => {
    const f = freshenLoadedSocState(s, NOW + 600 + 13 * 3600, NOW + 600)!;
    expect(f.count!.anchored).toBe(false);
    expect(f.soc).toBe(s.soc);
    expect(f.restedSeconds).toBe(s.restedSeconds);
    expect(freshenLoadedSocState(s, NOW + 600 + MAX_OCV_SEED_AGE_S, NOW + 600)!.count!.anchored).toBe(true);
    expect(freshenLoadedSocState(s, NOW + 600 + MAX_OCV_SEED_AGE_S + 1, NOW + 600)!.count!.anchored).toBe(false);
  });

  test('no save time, a negative gap, or a gap the log shows used: refused', () => {
    expect(freshenLoadedSocState(s, NOW + 7200, null)!.count!.anchored).toBe(false);
    expect(freshenLoadedSocState(s, NOW, NOW + 600)!.count!.anchored).toBe(false);
    expect(freshenLoadedSocState(s, NOW + 7800, NOW + 600, { active: true })!.count!.anchored).toBe(false);
  });

  test('the quiet clock restarts at 0 and the gap is carried as unobserved time', () => {
    const f = freshenLoadedSocState(s, NOW + 600 + 7200, NOW + 600)!;
    expect(f.count!.quietS).toBe(0);
    expect(f.count!.gapS).toBe(s.count!.gapS + 7200);
  });

  test('a 30-minute drive inside a 2-hour gap refuses the phone tier', () => {
    const t0 = NOW + 600;
    const rows = [];
    for (let t = t0 + 60; t <= t0 + 7200; t += 60) {
      const driving = t >= t0 + 3600 && t < t0 + 3600 + 1800;
      rows.push({ epoch_s: t, volts: driving ? 14.2 : 12.6, amps: driving ? 25 : -0.05 });
    }
    const g = gapShowsActivity(rows, [], t0, t0 + 7200);
    expect(g).toEqual({ active: true, covered: true });
    const f = freshenLoadedSocState(s, t0 + 7200, t0, g)!;
    expect(f.count!.anchored).toBe(false);
    expect(chargeFigure({ socState: f, reading: null, lastRest: null, chemistry: FL, nowS: t0 + 7200, battery: BAT, cal: CAL }).kind).not.toBe('measured');
    // A crank in the gap refuses too, and a gap the log does not cover cannot be cleared.
    const quiet = rows.map((r) => ({ ...r, volts: 12.6, amps: -0.05 }));
    expect(gapShowsActivity(quiet, [t0 + 1000], t0, t0 + 7200).active).toBe(true);
    expect(gapShowsActivity(quiet.filter((r) => r.epoch_s < t0 + 3600), [], t0, t0 + 7200).covered).toBe(false);
  });

  test('a quiet 2-hour gap widens the band by at least 0.150 A x 2 h / C (one-sided low), never offset drift alone', () => {
    // C5, on the BAND (review round 3): the low half-width itself must grow by the worst-case parked draw over
    // the gap. The term alone growing is not enough - an RSS with the ~22-point anchor band hid all but 0.30 of
    // the 0.60 points at 2 h, 0.03 of 0.15 at 0.5 h.
    const t0 = NOW + 600;
    const before = phoneCountQualified(s, { battery: BAT, cal: CAL, chem: FL });
    expect(UNOBSERVED_GAP_DRAW_A).toBe(0.150);
    for (const gapH of [0.5, 2, 6]) {
      const freshened = freshenLoadedSocState(s, t0 + gapH * 3600, t0)!;
      const after = phoneCountQualified(freshened, { battery: BAT, cal: CAL, chem: FL });
      const minPts = (UNOBSERVED_GAP_DRAW_A * gapH) / 50 * 100;
      expect((after.value! - after.lo!) - (before.value! - before.lo!)).toBeGreaterThanOrEqual(minPts - 1e-9);
      const gapTerm = after.terms.find((t) => t.id === 'unobserved-gap')!;
      expect(gapTerm.hi).toBe(0);
      // The low half-width is everything else plus the FULL draw over all unwatched time (the seed's age too).
      const others = after.terms.filter((t) => t.id !== 'unobserved-gap');
      const drawPts = (UNOBSERVED_GAP_DRAW_A * freshened.count!.gapS / 3600) / 50 * 100;
      expect(after.value! - after.lo!).toBeCloseTo(combine(others).lo + drawPts, 9);
    }
  });

  test('lowEdgeLinearLo: the full draw lands on the low edge, never less than the draw, never NaN', () => {
    const others = [
      { id: 'ocv-band' as const, label: 'a', kind: 'bound' as const, lo: 20, hi: 20, resolved: true },
      { id: 'capacity' as const, label: 'b', kind: 'bound' as const, lo: 3, hi: 3, resolved: true },
    ];
    const r = combine(others).lo;
    for (const pts of [0.01, 0.6, 5, 40]) {
      const lo = lowEdgeLinearLo(others, pts);
      expect(lo).toBeGreaterThanOrEqual(pts);
      expect(combine([...others, { id: 'unobserved-gap' as const, label: 'g', kind: 'bound' as const, lo, hi: 0, resolved: true }]).lo).toBeCloseTo(r + pts, 9);
    }
    expect(lowEdgeLinearLo([], 2)).toBe(2);
    expect(lowEdgeLinearLo(others, 0)).toBe(0);
    expect(lowEdgeLinearLo([{ ...others[0], lo: Infinity }], 2)).toBe(2);
  });
});

describe('counting at an unmeasured temperature keeps its cap until a re-anchor (B1.6 hand-off N2)', () => {
  test('the cap and the -20 °C capacity term outlive the frame: one valid frame does not lift them, a 12-hour rest does', () => {
    const seeded = seedSocFromOcv(row12h(), FL, NOW)!;
    let s = run(seeded, 30, { amps: -2, tempC: NaN, tempValid: false });            // 30 min counted, no temperature
    s = run(s, 1, { amps: -2 }, NOW + 1800);                                          // a measured frame
    expect(s.tempValid).toBe(true);
    const q = phoneCountQualified(s, { battery: BAT, cal: CAL, chem: FL });
    expect(q.caps).toContain('temperature-invalid');
    expect(['rough', 'withheld']).toContain(q.tier);
    const cold = q.terms.find((t) => t.id === 'capacity-cold')!;
    expect(cold.lo).toBeGreaterThan(0);                                               // capacityFactor(-20 °C) = 0.60
    const rested = run(s, 721, {}, NOW + 1860);
    expect(rested.count!.anchorKind).toBe('rested12h');
    expect(phoneCountQualified(rested, { battery: BAT, cal: CAL, chem: FL }).caps).not.toContain('temperature-invalid');
  });

  test('a newer rest that cannot be converted does not hide the capped count (the freeze decision)', () => {
    const s = { ...run(seedSocFromOcv(row12h(), FL, NOW)!, 5), tempValid: false, tempInvalidSinceS: NOW };
    const f = chargeFigure({
      socState: s, reading: null, lastRest: { volts: 12.6, tempC: null, ageS: 60, restedS: 43200 }, chemistry: FL, nowS: NOW + 300,
      battery: BAT, cal: CAL,
    });
    expect(f).toMatchObject({ kind: 'measured', source: 'phone', label: 'Rough' });
    expect(f.q.caps).toContain('temperature-invalid');
    // A newer rest that CAN be converted still outranks it (the 2026-10-07 rule).
    const g = chargeFigure({
      socState: s, reading: null, lastRest: { volts: 12.6, tempC: 25, ageS: 60, restedS: 43200 }, chemistry: FL, nowS: NOW + 300,
      battery: BAT, cal: CAL,
    });
    expect(g.kind).toBe('last-rest');
    // B5.5 (NEW-1): the same convertible rest, excluded by a data-quality window (restChargeExclusion), never
    // outranks the count: the count is shown, as when the rest cannot be converted.
    const h = chargeFigure({
      socState: s, reading: null, chemistry: FL, nowS: NOW + 300, battery: BAT, cal: CAL,
      lastRest: { volts: 12.6, tempC: 25, ageS: 60, restedS: 43200, excluded: 'inside a data-quality window that excludes resting voltage (clock unreliable)' },
    });
    expect(h).toMatchObject({ kind: 'measured', source: 'phone', label: 'Rough' });
  });
});

describe('the qualifier never issues Confirmed without a 12-hour anchor, calibrated volts, a valid temperature and resolved terms', () => {
  test('a sweep of counts and readings: not one Confirmed (the beyond-12 h term is unresolved), not one Good on an uncalibrated board', () => {
    const tiers = new Set<string>();
    for (const vCal of [false, true]) {
      for (const since of [60, 3600, 6 * 3600]) {
        for (const soc of [0.3, 0.6, 0.9]) {
          const s = run(seedSocFromOcv(row12h({ volts: ocvFromSoc(soc, FL) }), FL, NOW, { voltsCalibrated: vCal })!, Math.round(since / 60));
          const q = phoneCountQualified(s, { battery: BAT, cal: { ...CAL, voltsCalibrated: vCal }, chem: FL });
          tiers.add(q.tier);
          expect(q.tier).not.toBe('confirmed');
          if (!vCal) expect(q.tier).not.toBe('good');
        }
      }
    }
    expect(tiers.has('rough')).toBe(true);
  });
});

describe('the board\'s count (firmware 0.34.0+)', () => {
  const window = (fromS: number) => countWindowFromLog(
    Array.from({ length: Math.floor((NOW - fromS) / 600) }, (_, i) => ({ epoch_s: fromS + 600 * i, volts: 12.6, amps: -0.05, temp_c: 25 })),
    fromS, NOW);
  const board = (over: Partial<BoardCountInput> = {}): BoardCountInput => ({
    firmware: '0.34.0', soc: 0.85, atS: NOW - 60, anchored: true, anchorKind: 'rested12h', anchorAgeMaxS: 3 * 3600,
    lastOcvVolts: 12.6, lastOcvTempC: 25, capacityAh: 50, window: window(NOW - 3 * 3600), ...over,
  });
  const ctx = { battery: BAT, cal: CAL, chem: FL, nowS: NOW };

  test('a 12-hour anchor, capacity agreeing: shown as the board\'s count, with its band', () => {
    const r = boardCountQualified(board(), ctx);
    expect(r.refused).toBeNull();
    expect(r.q.value).toBeCloseTo(85, 9);
    expect(['rough', 'estimated']).toContain(r.q.tier);
    const f = chargeFigure({ socState: null, reading: null, lastRest: null, chemistry: FL, nowS: NOW, battery: BAT, cal: CAL, board: board() });
    expect(f).toMatchObject({ kind: 'measured', source: 'board', pct: 85 });
  });

  test('a board count with mismatched capacity is refused, and says how to fix it', () => {
    const r = boardCountQualified(board({ capacityAh: 60 }), ctx);
    expect(r.q.tier).toBe('withheld');
    expect(r.refused).toBe('board counting with 60 Ah, battery says 50 Ah - re-send the battery to the board');
    expect(boardCountQualified(board({ capacityAh: 50 + BOARD_CAPACITY_TOLERANCE_AH }), ctx).refused).toBeNull();
    // The figure falls through to the phone's tiers and carries the refusal.
    const f = chargeFigure({ socState: null, reading: null, lastRest: null, chemistry: FL, nowS: NOW, battery: BAT, cal: CAL, board: board({ capacityAh: 60 }) });
    expect(f.kind).not.toBe('measured');
    expect(f.boardRefused).toMatch(/re-send the battery/);
  });

  test('firmware before 0.34.0 (no anchor byte): the board tier does not apply', () => {
    expect(boardCountQualified(board({ firmware: '0.33.0' }), ctx).refused).toMatch(/0\.34\.0 or later/);
    expect(boardCountQualified(board({ firmware: null }), ctx).q.tier).toBe('withheld');
  });

  test('a 65-minute or restored anchor: the cap board-65-prediction and the 313 mV settling term - effectively withheld', () => {
    const r = boardCountQualified(board({ anchorKind: 'rested65orRestored' }), ctx);
    expect(['rough', 'withheld']).toContain(r.q.tier);
    expect(r.q.caps).toContain('board-65-prediction');
    const b = anchorBand({ volts: 12.6, tempC: 25, tempValid: true, parkedS: null, voltsCalibrated: false, chem: FL, kind: 'rested65orRestored' })!;
    expect(b.constituents.find((t) => t.id === 'settling-to-12h')!.lo).toBeCloseTo(0.313, 9);
  });

  test('a value older than 6 h is labelled "last count, N h ago" (its window covering [atS - ageMax, atS])', () => {
    const atS = NOW - 8 * 3600;
    const w = countWindowFromLog(
      Array.from({ length: 18 }, (_, i) => ({ epoch_s: atS - 3 * 3600 + 600 * i, volts: 12.6, amps: -0.05, temp_c: 25 })), atS - 3 * 3600, atS);
    const f = chargeFigure({ socState: null, reading: null, lastRest: null, chemistry: FL, nowS: NOW, battery: BAT, cal: CAL, board: board({ atS, window: w }) });
    expect(f.kind).toBe('measured');
    expect(f.source).toBe('board');
    expect(f.label).toBe('last count, 8 h ago');
  });

  test('a count read 15 min to 6 h ago says "as of", and its band carries the unwatched time since (review round 2 note)', () => {
    const at = (ageS: number) => {
      const atS = NOW - ageS;
      const w = countWindowFromLog(
        Array.from({ length: 19 }, (_, i) => ({ epoch_s: atS - 3 * 3600 + 600 * i, volts: 12.6, amps: -0.05, temp_c: 25 })), atS - 3 * 3600, atS);
      return { b: board({ atS, window: w }), f: chargeFigure({ socState: null, reading: null, lastRest: null, chemistry: FL, nowS: NOW, battery: BAT, cal: CAL, board: board({ atS, window: w }) }) };
    };
    const fresh = at(0);
    const old = at(2 * 3600);
    expect(fresh.f.label).not.toMatch(/as of/);
    expect(at(14 * 60).f.label).not.toMatch(/as of/);
    expect(old.f.label).toMatch(/, as of 2 h ago$/);
    // One-sided: the worst-case parked draw over the 2 h lands on the low edge IN FULL (lowEdgeLinearLo, as the
    // phone's gap term; review round 3), the high end does not move.
    const pts = (UNOBSERVED_GAP_DRAW_A * 2) / 50 * 100;
    const loFresh = 85 - (fresh.f.q.lo as number);
    expect(85 - (old.f.q.lo as number)).toBeCloseTo(loFresh + pts, 6);
    expect(old.f.q.hi as number).toBeCloseTo(fresh.f.q.hi as number, 6);
  });

  test('no log window, a hole in it, or a refused row: withheld or faulted', () => {
    expect(boardCountQualified(board({ window: null }), ctx).q.tier).toBe('withheld');
    const holed = countWindowFromLog([{ epoch_s: NOW - 3 * 3600, volts: 12.6, amps: 0, temp_c: 25 }, { epoch_s: NOW - 600, volts: 12.6, amps: 0, temp_c: 25 }], NOW - 3 * 3600, NOW);
    expect(holed.faultInWindow).toBe(true);
    expect(boardCountQualified(board({ window: holed }), ctx).q.tier).toBe('withheld');
    const railed = countWindowFromLog([{ epoch_s: NOW - 600, volts: 11.4, amps: 1200, temp_c: 25 }], NOW - 610, NOW);
    expect(railed.faultInWindow).toBe(true);
  });

  test('a stale read: the window starts at atS - ageMax (never now - ageMax), so a log starting later is uncovered and faulted', () => {
    // RawState read 8 h ago with its anchor at most 3 h old then: the anchor can be 11 h old. A log from
    // 9 h ago leaves 2 h before it uncovered. Measured from "now" (the bug), that 2 h was not even seen.
    const atS = NOW - 8 * 3600;
    const w = countWindowFromLog(
      Array.from({ length: 6 }, (_, i) => ({ epoch_s: NOW - 9 * 3600 + 600 * i, volts: 12.6, amps: -0.05, temp_c: 25 })), NOW - 9 * 3600, atS);
    const r = boardCountQualified(board({ atS, window: w }), ctx);
    expect(r.q.tier).toBe('withheld');
    expect(r.q.caps).toContain('fault-in-window');
  });

  test('a window that ends before the read: the uncovered tail is faulted too', () => {
    const w = countWindowFromLog(
      Array.from({ length: 12 }, (_, i) => ({ epoch_s: NOW - 3 * 3600 + 600 * i, volts: 12.6, amps: -0.05, temp_c: 25 })), NOW - 3 * 3600, NOW - 3600);
    const r = boardCountQualified(board({ atS: NOW, window: w }), ctx);
    expect(r.q.tier).toBe('withheld');
    expect(r.q.caps).toContain('fault-in-window');
  });

  test('OCV_UNANCHORED: the reading in lastOcv* did not anchor the count, so it cannot be banded - refused', () => {
    const r = boardCountQualified(board({ ocvUnanchored: true }), ctx);
    expect(r.q.tier).toBe('withheld');
    expect(r.refused).toMatch(/did not anchor/);
    expect(boardCountQualified(board({ ocvUnanchored: null }), ctx).refused).toBeNull();
  });

  test('a count read apart from its anchor report (more than BOARD_SOC_READ_SLACK_S) is refused: a re-anchor may lie between them', () => {
    expect(boardCountQualified(board({ socAtS: NOW - 60 - BOARD_SOC_READ_SLACK_S - 1 }), ctx).refused).toMatch(/not read together/);
    expect(boardCountQualified(board({ socAtS: NOW - 60 - BOARD_SOC_READ_SLACK_S }), ctx).refused).toBeNull();
  });

  test('the anchor\'s voltage calibration is the one in force at the anchor, not today\'s Config (unknown: not calibrated)', () => {
    const width = (q: { lo: number | null; hi: number | null }) => (q.hi as number) - (q.lo as number);
    const calNow = { ...CAL, voltsCalibrated: true };
    const unknown = boardCountQualified(board(), { ...ctx, cal: calNow }).q;
    const uncal = boardCountQualified(board({ anchorVoltsCalibrated: false }), { ...ctx, cal: calNow }).q;
    const atAnchor = boardCountQualified(board({ anchorVoltsCalibrated: true }), { ...ctx, cal: calNow }).q;
    expect(width(unknown)).toBeCloseTo(width(uncal), 9);
    expect(width(atAnchor)).toBeLessThan(width(unknown));
  });

  test('withLiveBoardSoc: the live count replaces the logged one only when read within the slack of the RawState', () => {
    const b = board({ atS: NOW - 60 });
    expect(withLiveBoardSoc(b, 0.7, NOW)).toMatchObject({ soc: 0.7, socAtS: NOW });
    expect(withLiveBoardSoc(b, 0.7, NOW - 60 + BOARD_SOC_READ_SLACK_S + 1)).toBe(b);
    expect(withLiveBoardSoc(null, 0.7, NOW)).toBeNull();
  });
});

describe('the inputs the app builds for chargeFigure (fleetCharge chargeInputsFor, the screens, the replay)', () => {
  const rows = (from: number, to: number, step = 600, volts = 12.6) =>
    Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => ({ epoch_s: from + step * i, volts }));

  test('engineStopFromLog: the newest 13.2 V row', () => {
    const log = [...rows(NOW - 20 * 3600, NOW - 6 * 3600), { epoch_s: NOW - 5 * 3600, volts: 13.9 }, ...rows(NOW - 5 * 3600 + 600, NOW)]
      .sort((x, y) => x.epoch_s - y.epoch_s);
    // E52: earliestS, the settling correction's clock, is that same row (no hole, crank or park start moves the latest).
    // E52 round 3: these rows carry no current, so none is known quiet and there is no quiet run (quietSinceS null).
    expect(engineStopFromLog(log, NOW)).toEqual({ stopS: NOW - 5 * 3600, asOfS: NOW, earliestS: NOW - 5 * 3600, quietSinceS: null });
  });

  test('engineStopFromLog: with no engine row, the latest the log allows - its first row, the far end of a hole, a crank, an open park', () => {
    const log = rows(NOW - 20 * 3600, NOW);
    expect(engineStopFromLog(log, NOW).stopS).toBe(NOW - 20 * 3600);
    const holed = [...rows(NOW - 20 * 3600, NOW - 10 * 3600), ...rows(NOW - 8 * 3600, NOW)];
    expect(engineStopFromLog(holed, NOW).stopS).toBe(NOW - 8 * 3600);
    expect(engineStopFromLog(log, NOW, { crankEpochs: [NOW - 3 * 3600, null] }).stopS).toBe(NOW - 3 * 3600);
    expect(engineStopFromLog(log, NOW, { parkStartS: NOW - 2 * 3600 }).stopS).toBe(NOW - 2 * 3600);
    expect(engineStopFromLog([], NOW)).toEqual({ stopS: null, asOfS: null, earliestS: null, quietSinceS: null });
    // E52: no engine row, no earliest stop, so no settling correction whatever the latest stop is.
    expect(engineStopFromLog(holed, NOW, { crankEpochs: [NOW - 3 * 3600] }).earliestS).toBeNull();
  });

  test('stopForReading: a reading past the log\'s end by more than LOG_GAP_S has no known stop (65-minute bound), unless live frames cover it', () => {
    const stop = { stopS: NOW - 20 * 3600, asOfS: NOW - 3600 };
    expect(stopForReading(stop, NOW - 3600)).toBe(NOW - 20 * 3600);
    expect(stopForReading(stop, NOW)).toBeNull();
    // Frames since before the log's end: covered, and a drive the frames saw is the stop.
    expect(stopForReading(stop, NOW, { sinceS: NOW - 2 * 3600, lastEngineS: NOW - 1800 })).toBe(NOW - 1800);
    expect(stopForReading(stop, NOW, { sinceS: NOW - 2 * 3600, lastEngineS: null })).toBe(NOW - 20 * 3600);
    // Frames that began after a stretch nobody covered: unknown.
    expect(stopForReading(stop, NOW, { sinceS: NOW - 600, lastEngineS: null })).toBeNull();
    expect(stopForReading(null, NOW)).toBeNull();
  });

  test('stopForReading: frames that began more than LIVE_WATCH_LOG_SLACK_S after the log ends do not cover it (review round 2: a short drive before a reconnect)', () => {
    const stop = { stopS: NOW - 20 * 3600, asOfS: NOW - 3600 };
    // Disconnect at the log's end, a 15-minute drive, reconnect: the frames begin 18 min after the log ends.
    expect(stopForReading(stop, NOW, { sinceS: stop.asOfS + 18 * 60, lastEngineS: null })).toBeNull();
    expect(stopForReading(stop, NOW, { sinceS: stop.asOfS + LIVE_WATCH_LOG_SLACK_S + 1, lastEngineS: null })).toBeNull();
    // Within the sync cadence the frames take over from the log.
    expect(stopForReading(stop, NOW, { sinceS: stop.asOfS + LIVE_WATCH_LOG_SLACK_S, lastEngineS: null })).toBe(NOW - 20 * 3600);
  });

  test('a voltage-tier figure quotes the stop it is given; with none it says so and takes the 65-minute bound', () => {
    const reading = { epochS: NOW, volts: 12.62, amps: -0.05, tempC: 25, tempValid: true };
    const known = chargeFigure({ socState: null, reading, lastRest: null, chemistry: FL, nowS: NOW, battery: BAT, cal: CAL, stopS: NOW - 14 * 3600 });
    expect(known.label).toMatch(/reads high · 14h after engine off/);
    const unknown = chargeFigure({ socState: null, reading, lastRest: null, chemistry: FL, nowS: NOW, battery: BAT, cal: CAL, stopS: null });
    expect(unknown.label).toMatch(/engine-off time unknown \(taken as 65 min\)/);
    expect(unknown.pct).toBeNull();
  });

  test('boardCountFromEstimator: byte 1 and byte 2 decoded with the firmware, the count read with the RawState, the window from the log', () => {
    const log = Array.from({ length: 30 }, (_, i) => ({ epoch_s: NOW - 4 * 3600 + 600 * i, volts: 12.6, amps: -0.05, temp_c: 25, soc: 0.8 }));
    // 0x0F: anchored, rested12h, at most 3 h.
    const b = boardCountFromEstimator({ row: { read_at: NOW - 30, anchor_byte: 0x0f, flags: 0x01, firmware: '0.34.0', capacity_ah: 50, last_ocv_volts: 12.6, last_ocv_temp_c: 25, last_ocv_epoch: NOW - 3 * 3600 }, rows: log })!;
    expect(b).toMatchObject({ anchored: true, anchorKind: 'rested12h', anchorAgeMaxS: 3 * 3600, soc: 0.8, atS: NOW - 30, capacityAh: 50, lastOcvTempStuck: false, anchorVoltsCalibrated: false });
    expect(b.window!.fromS).toBe(NOW - 30 - 3 * 3600);
    expect(b.window!.toS).toBe(NOW - 30);
    // TEMP_STUCK on the read, or the caller's verdict on the anchor's temperature: stuck.
    expect(boardCountFromEstimator({ row: { read_at: NOW, anchor_byte: 0x0f, flags: 0x01 | RawFlag.TEMP_STUCK, firmware: '0.34.0' }, rows: log })!.lastOcvTempStuck).toBe(true);
    expect(boardCountFromEstimator({ row: { read_at: NOW, anchor_byte: 0x0f, flags: 0x01, firmware: '0.34.0', last_ocv_epoch: NOW - 3600 }, rows: log, anchorTempInvalid: () => true })!.lastOcvTempStuck).toBe(true);
    // OCV_UNANCHORED decoded as reported by 0.34.0.
    expect(boardCountFromEstimator({ row: { read_at: NOW, anchor_byte: 0x0f, flags: 0x01 | RawFlag.OCV_UNANCHORED, firmware: '0.34.0' }, rows: log })!.ocvUnanchored).toBe(true);
    // byte 2 not stored (flags null, a row mirrored from before the column): the status bits are unknown,
    // and the tier is refused rather than reading them as clear.
    const unknownBits = boardCountFromEstimator({ row: { read_at: NOW - 30, anchor_byte: 0x0f, flags: null, firmware: '0.34.0', capacity_ah: 50, last_ocv_volts: 12.6, last_ocv_temp_c: 25 }, rows: log })!;
    expect(unknownBits.statusBitsKnown).toBe(false);
    expect(b.statusBitsKnown).toBe(true);
    expect(boardCountQualified(unknownBits, { battery: BAT, cal: CAL, chem: FL, nowS: NOW }).refused).toMatch(/without its status bits/);
    expect(boardCountQualified(b, { battery: BAT, cal: CAL, chem: FL, nowS: NOW }).refused).toBeNull();
    // No log row within the slack: no count.
    expect(boardCountFromEstimator({ row: { read_at: NOW + 3600, anchor_byte: 0x0f, flags: 0x01, firmware: '0.34.0' }, rows: log })!.soc).toBeNull();
    // No anchor byte stored: nothing to build.
    expect(boardCountFromEstimator({ row: { read_at: NOW, anchor_byte: null }, rows: log })).toBeNull();
  });

  test('chargeCalFromSnapshots: the newest zero, and the latest it can have taken effect', () => {
    const snaps = [
      { read_at: NOW - 30 * 86400, zeroed: 0, shunt_micro_ohm: 100 },
      { read_at: NOW - 20 * 86400, zeroed: 1, zero_temp_c: 18 },
      { read_at: NOW - 10 * 86400, zeroed: 1, zero_temp_c: 22 },     // a re-zero at another temperature
      { read_at: NOW - 86400, zeroed: 1, zero_temp_c: 22, volts_calibrated: 1 },
    ];
    expect(chargeCalFromSnapshots(snaps, 'd')).toEqual({
      deviceId: 'd', shuntMicroOhm: 100, zeroed: true, zeroTempC: 22, voltsCalibrated: true, zeroedAtS: NOW - 10 * 86400,
      // Review round 2: when the voltage calibration took effect, built the same way (only the newest snapshot has it).
      voltsCalibratedAtS: NOW - 86400,
    });
    expect(chargeCalFromSnapshots([{ read_at: NOW, zeroed: false }], 'd')).toMatchObject({ zeroed: false, zeroedAtS: null, voltsCalibratedAtS: null });
  });

  test('chargeCalFromSnapshots: voltsCalibratedAtS is the first read of the newest calibrated run, raised to calibrated_at', () => {
    const run3 = [
      { read_at: NOW - 9 * 86400, volts_calibrated: 1 },
      { read_at: NOW - 8 * 86400, volts_calibrated: 0 },            // a reset breaks the run
      { read_at: NOW - 5 * 86400, volts_calibrated: 1 },
      { read_at: NOW - 86400, volts_calibrated: true },
    ];
    expect(chargeCalFromSnapshots(run3, 'd').voltsCalibratedAtS).toBe(NOW - 5 * 86400);
    const later = [...run3.slice(0, 3), { read_at: NOW - 86400, volts_calibrated: 1, calibrated_at: NOW - 2 * 86400 }];
    expect(chargeCalFromSnapshots(later, 'd').voltsCalibratedAtS).toBe(NOW - 2 * 86400);
    expect(chargeCalFromSnapshots([...run3, { read_at: NOW, volts_calibrated: 0 }], 'd')).toMatchObject({ voltsCalibrated: false, voltsCalibratedAtS: null });
  });

  test('a reading taken before `cal volts` keeps the uncalibrated band and cap (review round 2; unknown time: not calibrated)', () => {
    const rest = { volts: 12.6, tempC: 25, ageS: 3 * 86400, restedS: 12 * 3600 };
    const fig = (cal: Record<string, unknown>) => chargeFigure({ socState: null, reading: null, lastRest: rest, chemistry: FL, nowS: NOW, battery: BAT, cal: cal as never });
    const uncal = fig({ ...CAL, voltsCalibrated: false });
    const calYesterday = fig({ ...CAL, voltsCalibrated: true, voltsCalibratedAtS: NOW - 86400 });
    const calUnknown = fig({ ...CAL, voltsCalibrated: true });
    const calBefore = fig({ ...CAL, voltsCalibrated: true, voltsCalibratedAtS: NOW - 10 * 86400 });
    expect(uncal.kind).toBe('last-rest');
    for (const f of [calYesterday, calUnknown]) {
      expect(f.q.caps).toContain('uncalibrated-volts');
      expect(f.q.lo).toBeCloseTo(uncal.q.lo as number, 9);
      expect(f.q.hi).toBeCloseTo(uncal.q.hi as number, 9);
    }
    // Control: calibrated before the reading, the calibrated gain applies.
    expect(calBefore.q.caps).not.toContain('uncalibrated-volts');
    expect((calBefore.q.hi as number) - (calBefore.q.lo as number)).toBeLessThan((uncal.q.hi as number) - (uncal.q.lo as number));
    // The voltage tier reads its reading's own time the same way.
    const reading = { epochS: NOW - 3 * 3600, volts: 12.6, amps: -0.05, tempC: 25 };
    const vfig = (cal: Record<string, unknown>) => chargeFigure({ socState: null, reading, lastRest: null, chemistry: FL, nowS: NOW, battery: BAT, cal: cal as never, stopS: NOW - 15 * 3600 });
    expect(vfig({ ...CAL, voltsCalibrated: true, voltsCalibratedAtS: NOW - 3600 }).q.caps).toContain('uncalibrated-volts');
    expect(vfig({ ...CAL, voltsCalibrated: true, voltsCalibratedAtS: NOW - 5 * 3600 }).q.caps).not.toContain('uncalibrated-volts');
  });

  test('calForWindow: a zero made after the window began does not zero the window (it is banded unzeroed)', () => {
    const cal = { deviceId: 'd', zeroed: true, zeroTempC: 25, zeroedAtS: NOW - 3600 };
    expect(calForWindow(cal, NOW - 7200).zeroed).toBe(false);
    expect(calForWindow(cal, NOW - 1800).zeroed).toBe(true);
    expect(calForWindow(cal, null).zeroed).toBe(false);
    expect(calForWindow({ ...cal, zeroedAtS: null }, NOW).zeroed).toBe(false);
    // A caller that does not say when (the synthetic generator) keeps its zero.
    expect(calForWindow({ deviceId: 'd', zeroed: true, zeroTempC: 25 }, NOW - 7200).zeroed).toBe(true);
    // The phone count anchored before the zero: its band is the unzeroed one.
    const s = run(seedSocFromOcv(row12h(), FL, NOW)!, 60, { amps: -0.5 });
    const w = (c: typeof cal | typeof CAL) => {
      const q = phoneCountQualified(s, { battery: BAT, cal: c, chem: FL });
      return (q.hi as number) - (q.lo as number);
    };
    expect(w({ ...cal, deviceId: CAL.deviceId, zeroedAtS: NOW + 1800 })).toBeCloseTo(w(CAL), 9);
    // Control: zeroed before the anchor, the zero applies (a narrower band than unzeroed).
    expect(w({ ...cal, deviceId: CAL.deviceId, zeroedAtS: NOW - 86400 })).toBeLessThan(w(CAL));
  });
});

describe('time the phone did not see', () => {
  test('noteUnobservedTime: the quiet clock restarts and the time is carried as an unobserved gap; legacy fields untouched', () => {
    const s = run(seedSocFromOcv(row12h(), FL, NOW)!, 30);
    const u = noteUnobservedTime(s, 600);
    expect(u.count!.quietS).toBe(0);
    expect(u.count!.gapS).toBe(s.count!.gapS + 600);
    expect(u.count!.sinceAnchorS).toBe(s.count!.sinceAnchorS + 600);
    expect(u.restedSeconds).toBe(s.restedSeconds);
    expect(noteUnobservedTime(s, 0)).toBe(s);
  });

  test('countSkip: the count neither counts nor clears (a fleet lookup that failed mid-refresh)', () => {
    const s = run(seedSocFromOcv(row12h(), FL, NOW)!, 5);
    const x = stepSoc(s, step({ counterCapacityAh: null, countSkip: true, amps: -10, nowS: NOW + 400 }));
    expect(x.count!.anchored).toBe(true);
    expect(x.count!.soc).toBe(s.count!.soc);
    expect(x.count!.gapS).toBe(s.count!.gapS + 60);
    expect(x.count!.quietS).toBe(0);
    // Without countSkip, no rating still means no count.
    expect(stepSoc(s, step({ counterCapacityAh: null, nowS: NOW + 400 })).count!.anchored).toBe(false);
  });

});

describe('the count\'s intervals never narrow the band', () => {
  test('bins placed at the wider edge; unaccounted time since the anchor is banded at an invalid temperature', () => {
    const c: PhoneCount = { ...emptyPhoneCount(), anchored: true, sinceAnchorS: 7200, countedS: 3600, validS: 3600, tempBins: { 30: 3600 }, tMinC: 30.2, tMaxC: 30.8 };
    const iv = phoneCountIntervals(c, CAL);
    // B5.3: the same interval (tC null, the invalid-temperature band) marked as time nobody watched, so its cap
    // says so (unwatched-time) instead of claiming the temperature was not measured.
    expect(iv).toEqual([{ dtS: 3600, tC: 31 }, { dtS: 3600, tC: null, unobserved: true }]);
  });

  test('a stored count reads back no narrower: bins gone, measured time at the wider end, rounding toward unknown', () => {
    const s = run(seedSocFromOcv(row12h(), FL, NOW)!, 90, { amps: -1.37, tempC: 31.4 });
    const back = decodeCount(encodeCount(s.count!), {
      kind: s.count!.anchorKind, epochS: s.count!.anchorEpochS, parkedS: s.count!.anchorParkedS, tempC: s.count!.anchorTempC,
      tempValid: s.count!.anchorTempValid, voltsCalibrated: s.count!.anchorVoltsCalibrated,
    });
    expect(back.anchored).toBe(true);
    expect(back.soc).toBeCloseTo(s.count!.soc, 6);
    expect(back.dischargeAh).toBeGreaterThanOrEqual(s.count!.dischargeAh);
    const w = (x: PhoneCount) => combine(phoneCountQualified({ ...s, count: x }, { battery: BAT, cal: CAL, chem: FL }).terms);
    expect(w(back).lo).toBeGreaterThanOrEqual(w(s.count!).lo - 1e-9);
    // An unanchored count stores nothing and reads back unanchored.
    expect(decodeCount(encodeCount(emptyPhoneCount()), null).anchored).toBe(false);
  });
});

describe('the live OCV row (OCV-10)', () => {
  test('written at 12 h of phone-observed quiet, never from a seed\'s carried rest', () => {
    const s = stepSoc(seedSocFromOcv(row12h(), FL, NOW)!, step({ nowS: NOW + 60 }));
    expect(s.restedSeconds).toBeGreaterThan(SOC_ANCHOR_REST_S);         // legacy: the seed's 43200 + 60
    expect(shouldRecordLiveOcv(s.count!.quietS, TFlag.AT_REST, true)).toBe(false);
    expect(shouldRecordLiveOcv(SOC_ANCHOR_REST_S, TFlag.AT_REST, true)).toBe(true);
  });
});

describe('the methods panel row keeps a withheld count\'s reason (review round 3 note)', () => {
  test('a connect count before its gap check: no value, and the row says why rather than "not anchored"', () => {
    const { socMethods } = require('../src/domain/methodsSoc') as typeof import('../src/domain/methodsSoc');
    const s = run(seedSocFromOcv(row12h(), FL, NOW)!, 5);
    const pending = { ...s, count: { ...s.count!, gapUnverifiedFromS: NOW - 7200 } };
    const q = phoneCountQualified(pending, { battery: BAT, cal: CAL, chem: FL });
    expect(q.tier).toBe('withheld');
    const base = {
      coulombSource: 'app' as const, restedOcv: null, restedOcvTempC: null, restedOcvTempValid: true,
      liveVolts: null, liveTempC: null, liveTempValid: true, chemistry: FL,
    };
    const row = socMethods({ ...base, coulombPct: null, coulombQualified: q }).find((r) => r.id === 'coulomb')!;
    expect(row.value).toBeNull();
    expect(row.qualified!.tier).toBe('withheld');
    expect(row.qualified!.reason).toBe(q.reason);
    expect(row.caveat).toMatch(/^Not shown: checking the log since the last connection\.$/);
    // Control: with no qualifier the row still says "not anchored".
    const bare = socMethods({ ...base, coulombPct: null, coulombQualified: null }).find((r) => r.id === 'coulomb')!;
    expect(bare.qualified!.reason).toBe('not anchored');
  });
});

describe('the methods panel shows both counts, each with its own basis and qualifier (B3.2 Risk line; review round 4)', () => {
  const { socMethods } = require('../src/domain/methodsSoc') as typeof import('../src/domain/methodsSoc');
  const base = {
    restedOcv: null, restedOcvTempC: null, restedOcvTempValid: true,
    liveVolts: null, liveTempC: null, liveTempValid: true, chemistry: FL,
  };
  const anchored = run(seedSocFromOcv(row12h(), FL, NOW)!, 30, { amps: -0.5 });
  const phoneQ = phoneCountQualified(anchored, { battery: BAT, cal: CAL, chem: FL });
  const boardQ = { ...phoneQ, value: 81 };

  test('the monitor\'s count and an anchored phone count: two rows, monitor first and primary, phone under it', () => {
    expect(phoneQ.tier).not.toBe('withheld');
    const rows = socMethods({
      ...base, coulombPct: 81, coulombSource: 'device', coulombQualified: boardQ,
      phoneCount: { pct: anchored.count!.soc * 100, qualified: phoneQ },
    });
    const ids = rows.map((r) => r.id);
    expect(ids.slice(0, 2)).toEqual(['coulomb', 'coulomb-phone']);
    const [mon, ph] = rows;
    expect(mon.label).toBe('Coulomb counting (monitor)');
    expect(mon.basis).toMatch(/monitor’s own integrator/);
    expect(mon.value).toBe(81);
    expect(mon.qualified).toBe(boardQ);
    expect(mon.primary).toBe(true);
    expect(ph.label).toBe('Coulomb counting (phone)');
    expect(ph.basis).toMatch(/^The phone’s integrator/);
    expect(ph.basis).toMatch(/separate accumulator/);
    expect(ph.value).toBeCloseTo(anchored.count!.soc * 100, 9);
    expect(ph.qualified).toBe(phoneQ);
    expect(ph.primary).toBe(false);
  });

  test('a phone count whose gap is not checked yet: its row stays, with no value and the withheld reason', () => {
    const pending = { ...anchored, count: { ...anchored.count!, gapUnverifiedFromS: NOW - 7200 } };
    const q = phoneCountQualified(pending, { battery: BAT, cal: CAL, chem: FL });
    const rows = socMethods({ ...base, coulombPct: 81, coulombSource: 'device', coulombQualified: boardQ, phoneCount: { pct: null, qualified: q } });
    const ph = rows.find((r) => r.id === 'coulomb-phone')!;
    expect(ph.value).toBeNull();
    expect(ph.qualified!.tier).toBe('withheld');
    expect(ph.caveat).toBe(`Not shown: ${q.reason}.`);
  });

  test('only one count present: one coulomb row', () => {
    // The monitor's alone (no phone count): no phone row.
    const mon = socMethods({ ...base, coulombPct: 81, coulombSource: 'device', coulombQualified: boardQ, phoneCount: null });
    expect(mon.filter((r) => r.id.startsWith('coulomb')).map((r) => r.id)).toEqual(['coulomb']);
    // The phone's alone: it is the 'coulomb' row, and a phoneCount passed alongside is not shown twice.
    const ph = socMethods({
      ...base, coulombPct: 70, coulombSource: 'app', coulombQualified: phoneQ,
      phoneCount: { pct: 70, qualified: phoneQ },
    });
    expect(ph.filter((r) => r.id.startsWith('coulomb')).map((r) => r.id)).toEqual(['coulomb']);
    expect(ph[0].label).toBe('Coulomb counting (phone)');
  });
});

describe('the live row is classified as the phone\'s by OCV-10 (B3.1 hand-off)', () => {
  test('store.ts writes PHONE_LIVE_SOC_METHOD, which is restReadings\' PHONE_SOC_METHOD and reads as a phone method', () => {
    const { PHONE_LIVE_SOC_METHOD } = require('../src/domain/socEstimation') as typeof import('../src/domain/socEstimation');
    const rr = require('../src/domain/restReadings') as typeof import('../src/domain/restReadings');
    expect(PHONE_LIVE_SOC_METHOD).toBe(rr.PHONE_SOC_METHOD);
    expect(rr.isPhoneSocMethod(PHONE_LIVE_SOC_METHOD)).toBe(true);
    const fs = require('fs') as typeof import('fs');
    const path = require('path') as typeof import('path');
    const store = fs.readFileSync(path.join(__dirname, '..', 'src/state/store.ts'), 'utf8');
    expect(store).toMatch(/socMethod: PHONE_LIVE_SOC_METHOD/);
  });
});
