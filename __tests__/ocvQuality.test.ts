/**
 * The rest clock and the caps on every resting-voltage reading (plan B3.1,
 * OCV-1 logic; D3, D4, D5, D25).
 *
 * ⚠️ LABELS. The unit cases are rules. Every real-data number is labelled:
 *  - IN-SAMPLE REGRESSION PIN: the caps on 733a's 13 primary rests, and the
 *    band coverage with the shipped knots (the knots were derived from these
 *    same rests, so 10 of 10 is an identity check, not evidence);
 *  - EVIDENCE (LOO): the band coverage with the settling bound refitted on the
 *    other rests only (plan B3.1: "12 of 13 or better per horizon in LOO").
 * 733a is the only board with a reliable clock; the Falcon is checked
 * qualitatively at its own true clocks.
 */
import * as fs from 'fs';
import LINK from './fixtures/rests_2026-10-02.json';
import { Chemistry } from '../src/device/contract';
import { beyond12hTerm, settlingBoundV, socFromVoltsBand, tempcoTerm, voltsTerms } from '../src/domain/bands';
import { socFromOcv } from '../src/domain/chemistry';
import {
  OCV_CONFIRMED_FROM_S, OCV_GOOD_FROM_S, OCV_QUIET_MIN_S, OCV_ROUGH_FROM_S, SETTLING_HORIZONS_H,
  fitMethodErrorV, observedSettling, qualifiedReading, readingCaps, settlingSampleOf, type QualifiedReadingContext,
} from '../src/domain/ocvQuality';
import { SETTLING_KNOTS, SETTLING_RATE_MV_PER_H } from '../src/domain/provenance';
import { TIER_ORDER, qualify, type Term, type Tier } from '../src/domain/qualifier';
import { buildRests, settledFully, type BoardOcv, type BoardRead, type RestLogRow, type StoredOcv } from '../src/domain/restReadings';
import { loadFixture } from '../test-support/backtest/load';
import { boardOcvOf, boardReadsOf, harnessRows, primaryRestsReaching, storedOcvOf, type HarnessRest } from '../test-support/backtest/rests';
import { horizonValue, socTruth, v12Truth } from '../test-support/backtest/truth';

const rank = (t: Tier) => TIER_ORDER.indexOf(t);
const atMost = (t: Tier, ceiling: Tier) => rank(t) >= rank(ceiling);

const base: QualifiedReadingContext = {
  source: 'log', parkedS: 30 * 3600, quietS: 30 * 3600, restedS: null, tempValid: true, tempC: 30,
  voltsCalibrated: false, chemistry: Chemistry.Flooded, isEma: true,
};

describe('constants (ratchet-pinned)', () => {
  it('65 min, 12 h, 24 h, 30 min of quiet', () => {
    expect([OCV_ROUGH_FROM_S, OCV_GOOD_FROM_S, OCV_CONFIRMED_FROM_S, OCV_QUIET_MIN_S]).toEqual([3900, 43200, 86400, 1800]);
  });
});

describe('readingCaps: the clock and the caps', () => {
  it('the clock is time since the engine stopped; with no log, the board\'s rested_s (a lower bound)', () => {
    expect(readingCaps({ ...base, parkedS: 19.4 * 3600, restedS: 43200 }).clockS).toBe(19.4 * 3600);
    expect(readingCaps({ ...base, parkedS: null, restedS: 43200 }).clockS).toBe(43200);
    expect(readingCaps({ ...base, parkedS: null, restedS: null }).clockS).toBeNull();
  });

  it('time caps: under 65 min no percentage, under 12 h Estimated at best, under 24 h Good at best; unknown gets both rest caps', () => {
    const caps = (s: number | null) => readingCaps({ ...base, parkedS: s, quietS: s, voltsCalibrated: true }).caps;
    expect(caps(3899)).toEqual(expect.arrayContaining(['settling-under-65min', 'rest-under-12h', 'rest-under-24h']));
    expect(caps(3900)).not.toContain('settling-under-65min');
    expect(caps(43199)).toContain('rest-under-12h');
    expect(caps(43200)).not.toContain('rest-under-12h');
    expect(caps(86399)).toContain('rest-under-24h');
    expect(caps(86400)).toEqual([]);
    expect(caps(null)).toEqual(expect.arrayContaining(['rest-under-12h', 'rest-under-24h']));
  });

  it('source: a 65-minute result is board-65-prediction; a direct reading inside a wake recovery is withheld', () => {
    expect(readingCaps({ ...base, source: 'board-65' }).caps).toContain('board-65-prediction');
    expect(readingCaps({ ...base, quietS: 1799 }).caps).toContain('settling-under-65min');
    expect(readingCaps({ ...base, quietS: 1800 }).caps).not.toContain('settling-under-65min');
  });

  it('condition: an invalid temperature, a temperature or chemistry outside the box, an uncalibrated voltage', () => {
    expect(readingCaps({ ...base, tempValid: false }).caps).toContain('temperature-invalid');
    expect(readingCaps({ ...base, tempC: null }).caps).toContain('temperature-invalid');
    expect(readingCaps({ ...base, tempC: 10 }).caps).toContain('outside-validated-domain');
    expect(readingCaps({ ...base, tempC: 30 }).caps).not.toContain('outside-validated-domain');
    expect(readingCaps({ ...base, chemistry: Chemistry.AGM }).caps).toContain('outside-validated-domain');
    expect(readingCaps({ ...base, chemistry: null }).caps).toContain('outside-validated-domain');
    expect(readingCaps({ ...base }).caps).toContain('uncalibrated-volts');
    expect(readingCaps({ ...base, voltsCalibrated: true }).caps).not.toContain('uncalibrated-volts');
  });

  it('reasons name the numbers', () => {
    const r = readingCaps({ ...base, parkedS: 5 * 3600, quietS: 5 * 3600 });
    expect(r.reasons).toContain('5.0 h after the engine stopped');
  });
});

describe('qualifiedReading: voltsQ and socQ', () => {
  it('nothing is Confirmed: even at 24 h, calibrated, flooded, in the box, the unresolved beyond-12 h term holds it', () => {
    const q = qualifiedReading(12.62, { ...base, voltsCalibrated: true });
    expect(q.socQ.caps).toEqual(['unresolved-term']);
    expect(q.socQ.tier).not.toBe('confirmed');
    expect(q.socQ.terms.length).toBeGreaterThan(0);
  });

  it('under 65 min, or inside a wake recovery: no percentage', () => {
    expect(qualifiedReading(12.7, { ...base, parkedS: 3000, quietS: 3000 }).socQ.tier).toBe('withheld');
    expect(qualifiedReading(12.7, { ...base, quietS: 600 }).socQ.tier).toBe('withheld');
  });

  it('an invalid temperature withholds the percentage and says why; the volts are still qualified', () => {
    const q = qualifiedReading(12.6, { ...base, tempValid: false });
    expect(q.socQ).toMatchObject({ tier: 'withheld', value: null, reason: 'the temperature was not measured' });
    expect(q.voltsQ.value).toBe(12.6);
    expect(q.voltsQ.tier).not.toBe('withheld');
  });

  it('a 65-minute prediction is never above Rough', () => {
    for (const v of [12.5, 12.6, 12.7]) {
      const q = qualifiedReading(v, { ...base, source: 'board-65', parkedS: 3900, quietS: 3900, voltsCalibrated: true });
      expect(atMost(q.socQ.tier, 'rough')).toBe(true);
    }
  });

  it('voltsQ carries the gain and, for the 10-minute average, the one-sided lag', () => {
    const q = qualifiedReading(12.6, { ...base });
    expect(q.voltsQ.terms.map((t) => t.id)).toEqual(['v-gain-uncal', 'ema-lag']);
    expect(qualifiedReading(12.6, { ...base, isEma: false }).voltsQ.terms.map((t) => t.id)).toEqual(['v-gain-uncal']);
  });

  it('this battery\'s own settling only ever raises the bound (D25)', () => {
    const generic = settlingBoundV(4);
    expect(settlingBoundV(4, [{ h: 4, maxV: 0.001 }])).toBe(generic);
    expect(settlingBoundV(4, [{ h: 4, maxV: 0.5 }])).toBeCloseTo(0.625, 9);
    const own = observedSettling([
      { v12: 12.5, horizons: [{ h: 4, v: 12.7 }, { h: 8, v: 12.6 }] },
      { v12: 12.6, horizons: [{ h: 4, v: 12.75 }, { h: 8, v: null }] },
      { v12: null, horizons: [{ h: 4, v: 13 }] },
    ]);
    expect(own.map((o) => [o.h, +o.maxV.toFixed(6)])).toEqual([[4, 0.2], [8, 0.1]]);
  });

  it('the fit method error: the table at the horizon the data reached, Infinity before 65 min', () => {
    expect(fitMethodErrorV('power', 0.5).lo).toBe(Infinity);
    expect(fitMethodErrorV('power', 65 / 60).lo).toBeCloseTo(0.257, 9);
    expect(fitMethodErrorV('power', 3).lo).toBeCloseTo(0.242, 9);     // 2 h knot: never credited with data not seen
    expect(fitMethodErrorV('exp', 30).lo).toBeCloseTo(0.056, 9);
    expect(fitMethodErrorV('exp', 30).hi).toBeCloseTo(0.002, 9);
  });
});

/* ------------------------------------------------------------ the real rests */

const fx = loadFixture('441d644f733a_20260929_20261020');
const p12 = primaryRestsReaching(fx, 12);
const chem = fx.header.battery.chemistry;

/** The median of the valid temperatures in (tH - 600, tH], or null (B1.6: a frozen sensor is not a measurement). */
function tempAt(r: HarnessRest, tH: number): number | null {
  const t = r.rows.filter((x) => x.epoch_s > tH - 600 && x.epoch_s <= tH && x.tempValidC != null).map((x) => x.tempValidC as number).sort((a, b) => a - b);
  if (!t.length) return null;
  return t.length % 2 ? t[(t.length - 1) / 2] : (t[t.length / 2 - 1] + t[t.length / 2]) / 2;
}

/** The EMA reading at h hours after the stop, qualified as the app would: a log reading, uncalibrated, flooded. */
function emaReading(r: HarnessRest, h: number) {
  const v = horizonValue(r, h, 'ema');
  if (v == null) return null;
  const tH = r.engineStopS! + h * 3600;
  const tC = tempAt(r, tH);
  return {
    volts: v, tC,
    q: qualifiedReading(v, {
      source: 'log', parkedS: h * 3600, quietS: h * 3600, restedS: null, tempValid: tC != null, tempC: tC,
      voltsCalibrated: false, chemistry: chem, isEma: true,
    }),
  };
}

describe('caps on 733a\'s 13 primary rests at 65 min, 4, 6, 8, 11, 12 and 24 h (IN-SAMPLE REGRESSION PINS)', () => {
  const H = [65 / 60, 4, 6, 8, 11, 12, 24];

  it('no state-of-charge figure is above Rough, and nothing is Confirmed', () => {
    let seen = 0;
    for (const r of p12) {
      for (const h of H) {
        const e = emaReading(r, h);
        if (!e) continue;
        seen++;
        expect([r.idx, h, atMost(e.q.socQ.tier, 'rough')]).toEqual([r.idx, h, true]);
        expect(e.q.socQ.tier).not.toBe('confirmed');
        // A reading under 12 h always carries rest-under-12h; under 24 h, rest-under-24h.
        if (h < 12) expect(e.q.socQ.caps).toContain('rest-under-12h');
        if (h < 24) expect(e.q.socQ.caps).toContain('rest-under-24h');
      }
    }
    expect(seen).toBeGreaterThanOrEqual(13 * 5);
  });

  it('every board-65 reading the app builds is at most Rough; no Best on the fixture is above Rough', () => {
    const rests = buildRests({
      log: harnessRows(fx), board: boardOcvOf(fx.estimator), stored: storedOcvOf(fx.ocvReadings), reads: boardReadsOf(fx.estimator),
      quality: { chemistry: chem, voltsCalibrated: false },
    });
    const bests = rests.flatMap((r) => (r.best ? [r.best] : []));
    expect(bests.length).toBeGreaterThan(30);
    for (const b of bests) {
      expect(b.quality).toBeDefined();
      expect([b.atS, atMost(b.quality!.socQ.tier, 'rough')]).toEqual([b.atS, true]);
      if (b.readingSource === 'board-65') expect(b.quality!.socQ.caps).toContain('board-65-prediction');
      // settledFully needs Good: nothing on this car is settled by that test.
      expect(settledFully(b)).toBe(false);
    }
    // A frozen-temperature reading has no percentage (B1.6), and its socQ says so.
    const frozen = bests.filter((b) => !b.tempValid);
    expect(frozen.length).toBeGreaterThan(0);
    for (const b of frozen) expect(b.quality!.socQ.tier).toBe('withheld');
  });
});

describe('a 65-minute reading Best (Lukesmobile 10-02, 3.2 h parked; rests_2026-10-02.json)', () => {
  it('is board-65-prediction and at most Rough; with no chemistry it carries no quality and is not settled', () => {
    type Board = { log: number[][]; board: BoardOcv[]; stored: StoredOcv[]; reads: BoardRead[] };
    const b = (LINK as unknown as Record<string, Board>).lukesmobile;
    const cut = Date.parse('2026-10-02T08:00:00Z') / 1000;
    const log: RestLogRow[] = b.log.filter(([e]) => e <= cut).map(([e, v, a, t]) => ({ epoch_s: e, volts: v, amps: a, temp_c: t }));
    const find = (rs: ReturnType<typeof buildRests>) => rs.find((x) => Math.abs(x.startS - Date.parse('2026-10-02T04:47:16Z') / 1000) <= 120)!;
    const r = find(buildRests({ log, board: b.board, stored: b.stored, reads: b.reads, quality: { chemistry: Chemistry.Flooded, voltsCalibrated: false } }));
    expect(r.best!.kind).toBe('prediction');
    expect(r.best!.readingSource).toBe('board-65');
    expect(r.best!.quality!.socQ.caps).toContain('board-65-prediction');
    expect(atMost(r.best!.quality!.socQ.tier, 'rough')).toBe(true);
    const bare = find(buildRests({ log, board: b.board, stored: b.stored, reads: b.reads }));
    expect(bare.best!.quality).toBeUndefined();
    // The selection is unchanged by the qualifier: the same reading, value and kind.
    expect([bare.best!.volts, bare.best!.kind, bare.best!.atS]).toEqual([r.best!.volts, r.best!.kind, r.best!.atS]);
  });
});

describe('state-of-charge band coverage at 65 min, 2, 4, 6, 8, 10 and 11 h', () => {
  const HC = SETTLING_HORIZONS_H;
  const scored = p12.flatMap((r) => {
    const s = socTruth(r, chem);
    return s ? [{ r, soc: s.soc * 100, v12: v12Truth(r)!.volts }] : [];
  });

  it('the scored set: 10 rests with a 12-hour truth at a measured temperature', () => {
    expect(HC.map((h) => +h.toFixed(4))).toEqual([1.0833, 2, 4, 6, 8, 10, 11]);
    expect(scored.map((x) => x.r.idx)).toEqual([33, 45, 50, 55, 63, 68, 71, 73, 78, 82]);
  });

  /**
   * Where the figure is not withheld. ⚠️ BEFORE ABOUT 10 H IT IS WITHHELD ON THIS CAR: the low side is the
   * settling bound plus the 162 mV beyond-12 h term (one relaxation group, summed linearly) plus the voltage
   * gain, and below 10 h that is wider than the Rough bar (30 points). So coverage is scored at 10 and 11 h,
   * plus one rest at 8 h (#73, whose 12-hour truth is clamped at 100 %: the top of the table squeezes its band
   * under the bar); at 65 min to 6 h there is no figure to cover anything (pinned: 0 shown).
   */
  const SHOWN: Record<string, number> = { '1.08': 0, '2.00': 0, '4.00': 0, '6.00': 0, '8.00': 1, '10.00': 10, '11.00': 10 };

  it('IN-SAMPLE (identity with the knots): wherever a figure is shown, its band holds the truth\'s state of charge (10 of 10 at 10 h and 11 h)', () => {
    for (const h of HC) {
      let n = 0;
      let inside = 0;
      for (const x of scored) {
        const e = emaReading(x.r, h);
        if (!e || e.q.socQ.tier === 'withheld') continue;
        n++;
        expect(e.q.socQ.tier).toBe('rough');
        if (x.soc >= e.q.socQ.lo! - 1e-9 && x.soc <= e.q.socQ.hi! + 1e-9) inside++;
      }
      expect([h.toFixed(2), n, inside]).toEqual([h.toFixed(2), SHOWN[h.toFixed(2)], SHOWN[h.toFixed(2)]]);
    }
  });

  it('EVIDENCE (leave-one-out): with the settling bound refitted on the other rests only, at least 9 of 10 per horizon', () => {
    // The LOO bound at h: max(1.25 x the max EMA(h) - V12 over the OTHER rests with a raw 12-hour truth, the rate
    // bound 25 mV/h x (12 - h)) - the knot rule of provenance SETTLING_KNOTS, refitted without the rest scored.
    const withV12 = p12.filter((r) => v12Truth(r) != null);
    const slide = (r: HarnessRest, h: number) => {
      const e = horizonValue(r, h, 'ema');
      return e == null ? null : e - v12Truth(r)!.volts;
    };
    const covered: Record<string, number> = {};
    const shownLoo: Record<string, number> = {};
    for (const h of HC) {
      let inside = 0;
      let n = 0;
      for (const x of scored) {
        const others = withV12.filter((o) => o.idx !== x.r.idx).map((o) => slide(o, h)).filter((d): d is number => d != null);
        const loo = Math.max(1.25 * Math.max(...others), SETTLING_RATE_MV_PER_H * (12 - h) / 1000);
        const v = horizonValue(x.r, h, 'ema');
        if (v == null) continue;
        const tC = tempAt(x.r, x.r.engineStopS! + h * 3600);
        if (tC == null) continue;
        const settling: Term = { id: 'settling-to-12h', label: 'LOO settling', kind: 'bound', lo: loo, hi: 0, group: 'relaxation', resolved: true };
        const vt = voltsTerms({ voltsCalibrated: false, volts: v, isEma: true });
        const b = beyond12hTerm();
        const tc = tempcoTerm(tC, h);
        const band = socFromVoltsBand(v, { terms: [...vt.terms, settling, ...b.terms, ...tc.terms], caps: [] }, chem, tC);
        const q = qualify('charge_pct', band.value, band.terms, band.caps);
        if (q.tier === 'withheld') continue;
        n++;
        if (x.soc >= q.lo! - 1e-9 && x.soc <= q.hi! + 1e-9) inside++;
      }
      covered[h.toFixed(2)] = inside;
      shownLoo[h.toFixed(2)] = n;
      // The LOO bound is never wider than the shipped knot, so it shows a figure wherever the app does, or more often.
      expect([h.toFixed(2), n >= SHOWN[h.toFixed(2)]]).toEqual([h.toFixed(2), true]);
      expect([h.toFixed(2), inside >= n - 1]).toEqual([h.toFixed(2), true]);
    }
    // Recorded for the notes: the LOO coverage per horizon.
    expect(Object.keys(covered)).toHaveLength(HC.length);
    if (process.env.B31_DUMP_LOO) fs.writeFileSync(process.env.B31_DUMP_LOO, JSON.stringify({ covered, shownLoo }));
  });

  it('the bands are not vacuous: at 10 and 11 h the point reads high and the band reaches down to the truth', () => {
    for (const h of [10, 11]) {
      for (const x of scored) {
        const e = emaReading(x.r, h)!;
        // #73's truth is clamped at 100 % (B2.1 SATURATED), so its point can only equal it.
        if (x.r.idx === 73) { expect(e.q.socQ.value).toBe(100); continue; }
        expect(e.q.socQ.value! - x.soc).toBeGreaterThan(0);
        expect(e.q.socQ.value! - e.q.socQ.lo!).toBeGreaterThan(e.q.socQ.hi! - e.q.socQ.value!);
        expect(socFromOcv(x.v12, chem, 25)).toBeGreaterThan(0);
      }
    }
  });
});

describe('the battery\'s own settling from the fixture (settlingSampleOf / observedSettling)', () => {
  it('its own 1.25 x max(EMA(h) - V12) never lowers the generic bound (IN-SAMPLE: the knots came from these rests)', () => {
    const rests = buildRests({ log: harnessRows(fx), board: [], stored: [] });
    const own = observedSettling(rests.flatMap((r) => { const s = r.hasLog ? settlingSampleOf(r) : null; return s ? [s] : []; }));
    expect(own.length).toBe(SETTLING_HORIZONS_H.length);
    for (const o of own) expect(settlingBoundV(o.h, own)).toBeGreaterThanOrEqual(settlingBoundV(o.h) - 1e-12);
    // The fixture's own maximum at 65 min matches the knot derivation (250.2 mV on the primary rests).
    expect(own[0].maxV * 1000).toBeGreaterThanOrEqual(250.2 - 0.05);
    expect(SETTLING_KNOTS.mV[0]).toBeGreaterThanOrEqual(1.25 * 250.2);
  });
});

describe('the Falcon\'s 09-28 rest (graded -114.2 mV) at its true clocks', () => {
  type Board = { log: number[][]; board: BoardOcv[]; stored: StoredOcv[]; reads: BoardRead[] };
  const b = (LINK as unknown as Record<string, Board>).falcon;
  const log: RestLogRow[] = b.log.map(([e, v, a, t]) => ({ epoch_s: e, volts: v, amps: a, temp_c: t }));
  const rests = buildRests({ log, board: b.board, stored: b.stored, reads: b.reads, quality: { chemistry: Chemistry.Flooded, voltsCalibrated: false } });
  const r = rests.find((x) => Math.abs(x.startS - Date.parse('2026-09-27T23:48:00Z') / 1000) <= 120)!;

  it('its reading takes the clock from the log (time since the stop) and is Rough or worse', () => {
    expect(r.check!.deltaMv).toBeCloseTo(-114.2, 0);
    const q = r.best!.quality!;
    expect(q.clockS).toBe(r.best!.parkedS);
    expect(q.clockS! / 3600).toBeGreaterThan(12);
    expect(atMost(q.socQ.tier, 'rough')).toBe(true);
    expect(r.best!.quality!.socQ.caps).toContain('rest-under-24h');
  });

  it('with its device in the domain (C11) it is outside the OCV box (validated on 733a only): outside-validated-domain, at most Rough', () => {
    // Without a domain nothing checks the device (readingCaps judges temperature and chemistry only).
    expect(r.best!.quality!.socQ.caps).not.toContain('outside-validated-domain');
    const domain = { tempC: 30, cca: 640, ah: 50, chem: Chemistry.Flooded, device: '441d644f7402' };
    const withDomain = buildRests({
      log, board: b.board, stored: b.stored, reads: b.reads, quality: { chemistry: Chemistry.Flooded, voltsCalibrated: false, domain },
    }).find((x) => x.startS === r.startS)!;
    const q = withDomain.best!.quality!.socQ;
    expect(q.caps).toContain('outside-validated-domain');
    expect(atMost(q.tier, 'rough')).toBe(true);
    // The same reading with 733a as the device is not capped for its box (every other field is inside it).
    const as733a = buildRests({
      log, board: b.board, stored: b.stored, reads: b.reads,
      quality: { chemistry: Chemistry.Flooded, voltsCalibrated: false, domain: { ...domain, device: '441d644f733a' } },
    }).find((x) => x.startS === r.startS)!;
    expect(as733a.best!.quality!.socQ.caps).not.toContain('outside-validated-domain');
  });

  it('its slides EMA(h) - V(12 h) lie inside the settling bound at every horizon it reached (cross-board, qualitative)', () => {
    const s = settlingSampleOf(r)!;
    expect(s.v12).not.toBeNull();
    const reached = s.horizons.filter((x) => x.v != null);
    expect(reached.length).toBeGreaterThanOrEqual(5);
    for (const x of reached) expect([x.h, x.v! - s.v12! <= settlingBoundV(x.h)]).toEqual([x.h, true]);
  });
});
