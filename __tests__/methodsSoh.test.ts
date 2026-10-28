/**
 * The comparison screen's arithmetic. The point of these is the NULLS: a
 * missing input must produce "we cannot say", never a plausible number, because
 * this is the one screen where a fabricated value would be taken most
 * seriously — it sits next to real ones under a heading about accuracy.
 */

import { sohMethods, eolMethods, R_NEW_ENDPOINT, R_NEW_CDR_SLIDE, sohCdrLinearPct } from '../src/domain/methodsSoh';
import { expectedNewResistance, computeSoh, cdrTempFactor, resistanceAt25C_Cdr, SOH_REPLACE_BELOW, SOH_REPLACE_RATIO } from '../src/domain/sohEstimation';
import { Chemistry } from '../src/device/contract';
import { qualify } from '../src/domain/qualifier';

const by = (rs: ReturnType<typeof sohMethods>, id: string) => rs.find((r) => r.id === id)!;

describe('state of health', () => {
  const cca = 600;
  const rNew = expectedNewResistance(cca);
  const soh = (over: Partial<Parameters<typeof sohMethods>[0]>) => sohMethods({
    r0At25: null, r0At25Cdr: null, ratedCca: cca, measuredCca: null, chemistry: Chemistry.Flooded, ...over,
  });

  test('a battery at exactly the rule-of-thumb resistance reads 100% on the primary row', () => {
    // RE-PINNED 2026-10-01 (D3): the primary row used to be the linear form
    // against 5.4/CCA with Arrhenius normalisation; it is now computeSoh's
    // own ratio against 2.268/CCA with CDR normalisation, so the panel and
    // the headline are the same quantity. R_NEW_ENDPOINT stays as a labelled
    // comparison row.
    expect(by(soh({ r0At25Cdr: rNew }), 'r0-endpoint').value).toBeCloseTo(100, 1);
  });
  test('the primary row equals computeSoh for the same cranks, within 0.1', () => {
    // ⚠️ THE 123 % NEXT TO 73 % FINDING (W1-072). Three identical
    // measurement-grade cranks: the headline median and the single-crank row
    // must be one number. Worn battery so the headline's clamp is not in play.
    const r = 0.0052 * cdrTempFactor(30);           // 5.2 mOhm at 25 C, measured at 30 C
    const mk = (seq: number) => ({
      seq, uptimeMs: 0, epochS: 1_790_000_000 + seq, vRest: 12.6, vMin: 12.6 - 250 * r,
      iPeak: -250, iAtVmin: -250, durationMs: 600, rInt: r, ccaEst: 0, tempC: 30, sampleCount: 0,
      bucketMs: null, prePoints: 0, vMax: null, iMax: null,
      tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null, flags: 0x04,
    });
    const head = computeSoh({ cranks: [mk(1), mk(2), mk(3)], ratedCca: cca, chemistry: Chemistry.Flooded });
    const row = by(soh({ r0At25Cdr: resistanceAt25C_Cdr(r, 30) }), 'r0-endpoint').value!;
    expect(Math.abs(head.soh * 100 - row)).toBeLessThan(0.1);
    // RE-PINNED (OPEN_WORK.md E8): 100 (2 - 5.2/3.78) = 62.4 % (72.7 % as the D3 ratio).
    expect(row).toBeCloseTo(62.4, 0);
  });
  test('the CDR slide row reads about 5 % lower, and says so instead of claiming agreement', () => {
    // RE-PINNED 2026-10-01 (X-11 item 5): this asserted toBeLessThan(160),
    // which nothing could fail. 2.160/2.268 = 0.9524, so at 600 CCA on a
    // 6.2 mOhm crank at 38 C the slide row is 56.99 % against 59.84 %: a gap
    // of 2.85 points, pinned to +/-0.1. Mutation tried: R_NEW_CDR_SLIDE =
    // 2.268/cca makes the gap 0 and this fails.
    const r = soh({ r0At25Cdr: resistanceAt25C_Cdr(0.0062, 38) });
    const slide = by(r, 'r0-cdr-slide').value!;
    const primary = by(r, 'r0-endpoint').value!;
    // RE-PINNED (E8): on the linear scale the primary is 100 (2 - R25/R_new) = 32.88 % (59.84 % as the ratio),
    // and the slide's 4.8 % lower R_new costs 100 rho (2.268/2.160 - 1) points: 8.36 here, not 2.85.
    const rho = resistanceAt25C_Cdr(0.0062, 38) / rNew;
    expect(primary).toBeCloseTo(32.88, 1);
    expect(primary - slide).toBeCloseTo(100 * rho * (2.268 / 2.160 - 1), 6);
    expect(primary - slide).toBeCloseTo(8.36, 1);
    expect(by(r, 'r0-cdr-slide').caveat).not.toMatch(/agrees/i);
  });
  test('twice the rule-of-thumb resistance is 0 % health, and 1.5x is 50 %', () => {
    // RE-PINNED AGAIN (E8, firmware 0.40.0): D3 (2026-10-01) retired the CDR's linear "SOH = 0 at 2x R_new"
    // for the ratio, which read 50 % here; Chris's req #13 (2026-10-27) restores the linear definition on
    // both sides, so the primary row and the CDR arithmetic agree again.
    const r = soh({ r0At25Cdr: 2 * rNew });
    expect(by(r, 'r0-endpoint').value).toBeCloseTo(0, 6);
    expect(sohCdrLinearPct(2 * rNew, rNew)).toBeCloseTo(0, 6);
    expect(by(soh({ r0At25Cdr: 1.5 * rNew }), 'r0-endpoint').value).toBeCloseTo(50, 6);
  });
  test('the superseded SAE row shows the saturation the firmware used to publish', () => {
    // 6.3 mOhm at 600 CCA against 5.4/600 = 9 mOhm reads 129.8 % linear,
    // clamped to 100 - a battery at 60 % health on the headline formula.
    const r = soh({ r0At25Cdr: resistanceAt25C_Cdr(0.0062, 38) });
    expect(by(r, 'r0-sae-endpoint').value).toBeCloseTo(100, 6);
    expect(by(r, 'r0-sae-endpoint').label).toMatch(/superseded/);
  });
  test('the battery\'s own baseline is the reference when it exists, as in computeSoh', () => {
    const r = soh({ r0At25Cdr: 0.006, baselineResistance: 0.005 });
    expect(by(r, 'r0-endpoint').value).toBeCloseTo(100 * (2 - 0.006 / 0.005), 6);
    expect(by(r, 'r0-endpoint').basis).toMatch(/baseline/);
  });
  test('no rating means no scale, so no number', () => {
    const r = soh({ r0At25Cdr: 0.009, ratedCca: null });
    expect(by(r, 'r0-endpoint').value).toBeNull();
  });
  test('the comparison constants are resistances in ohms, not coulomb counts', () => {
    // 5.4/CCA is the raw SAE endpoint; 2.160/CCA is the CDR's derated figure.
    expect(R_NEW_ENDPOINT(600)).toBeCloseTo(0.009, 5);
    expect(R_NEW_CDR_SLIDE(600)).toBeCloseTo(0.0036, 5);
  });
  test('the device cca_est is labelled as current to reach 7.2 V, never as a CCA', () => {
    const r = soh({ measuredCca: 1007 });
    expect(by(r, 'cca-device').label).toMatch(/7\.2 V/);
    expect(by(r, 'cca-device').value).toBe(100);           // clamped: 161 % of rating
    expect(by(r, 'cca-device').basis).toMatch(/NOT a CCA/);
  });
  test('the app CCA row is the primary constant read the other way', () => {
    // RE-PINNED (E8): the CCA row is the ratio R_new/R25 (70.2 %), no longer the health number itself;
    // read through the linear formula, 2 - 1/ratio, it is the primary row (57.7 %).
    const r = soh({ r0At25Cdr: 0.005163, r0Raw: 0.005163, tempC: 25, ratedCca: 625 });
    const ratio = by(r, 'cca-ratio').value! / 100;
    expect(100 * (2 - 1 / ratio)).toBeCloseTo(by(r, 'r0-endpoint').value!, 0);
    expect(by(r, 'cca-ratio').value).toBeCloseTo(70.2, 0);
  });

  test('the CDR constant matches expectedNewResistance to within 10%', () => {
    // ⚠️ THE ACTUAL FINDING, and the opposite of the one that was recorded
    // here. expectedNewResistance is (12.6-7.2)*0.42/CCA = 2.268/CCA ohm; the
    // CDR publishes 2160/CCA milliohm = 2.160/CCA ohm. If either constant is
    // ever changed, this is the assertion that says the two models have
    // stopped describing the same battery.
    for (const c of [400, 600, 640, 950]) {
      const ours = expectedNewResistance(c, Chemistry.Flooded);
      const cdr = R_NEW_CDR_SLIDE(c);
      expect(Math.abs(ours - cdr) / cdr).toBeLessThan(0.10);
      expect(cdr / ours).toBeCloseTo(0.9524, 3);
    }
  });
});

describe('end of life (SOH-11: the wear trend; C29: the superseded regression kept with no number)', () => {
  // ⚠️ RE-PINNED (B3.3, C4): the 'dr0' row extrapolated the screen's own
  // per-crank slope (dR0PerDay) and the 'soh-regression' row a straight line
  // through health readings. Both are superseded: the primary row is the wear
  // trend (wearTrend.ts, day means, rested starts, newest segment), whose
  // months the qualifier shows only as a bounded range; the regression row
  // stays with no number (C29). The deprecated inputs are accepted and ignored.
  const wear = (over: Partial<import('../src/domain/wearTrend').WearTrend>): import('../src/domain/wearTrend').WearTrend => ({
    status: 'published', reason: 'Rising 10.0 ± 2.0 %/yr over 30 days of rested starts.', slopePctPerYr: 10, sePctPerYr: 2,
    t: 5, nDays: 30, spanDays: 120, usedCovariate: false, monthsLo: 20, monthsMid: 30, monthsHi: 45,
    atThresholdNow: false, rNowOhm: 0.005, segment: 'B', fromS: 0, ...over,
  });
  test('a published trend shows its middle months (in days) with its range; the condemn point is the headline\'s own', () => {
    // E8: the linear replace line (46.2 %) sits at the resistance the 0.65 ratio did.
    const rDead = expectedNewResistance(600) / SOH_REPLACE_RATIO;
    expect(rDead * 1000).toBeCloseTo(5.815, 2);
    expect(expectedNewResistance(600) * (2 - SOH_REPLACE_BELOW) * 1000).toBeCloseTo(5.815, 2);
    const r = eolMethods({ wear: wear({}) });
    expect(r[0].id).toBe('wear-trend');
    expect(r[0].primary).toBe(true);
    expect(r[0].value).toBeCloseTo(30 * 30.44, 6);
    expect(r[0].qualified!.lo).toBeCloseTo(20, 6);
    expect(r[0].qualified!.hi).toBeCloseTo(45, 6);
  });
  test('an open or very wide range is withheld; a refused trend gives no number and says why', () => {
    expect(eolMethods({ wear: wear({ monthsHi: Infinity }) })[0].value).toBeNull();
    expect(eolMethods({ wear: wear({ monthsLo: 2, monthsHi: 60 }) })[0].value).toBeNull(); // 30 to 1
    const refused = eolMethods({ wear: wear({ status: 'span', reason: '16 days of rested starts: a real slope needs 90.', monthsMid: null }) });
    expect(refused[0].value).toBeNull();
    expect(refused[0].caveat).toMatch(/90/);
  });
  test('the deprecated screen inputs are ignored: a "rising" dR0PerDay alone gives nothing', () => {
    const r = eolMethods({ dR0PerDay: 1e-5, r0At25: 0.004, ratedCca: 600, sohHistory: [] });
    expect(r.map((x) => x.value)).toEqual([null, null]);
  });
  test('C29: the superseded per-crank regression stays as a row, with no number, saying why', () => {
    const day = 86400;
    const hist = [0, 60, 120].map((d) => ({ t: d * day, soh: 100 - d * 0.1 }));
    const r = eolMethods({ wear: wear({}), sohHistory: hist });
    const reg = r.find((x) => x.id === 'soh-regression')!;
    expect(reg.value).toBeNull();
    expect(reg.basis).toBe('superseded: per-crank OLS across capture breaks - refused (not robust)');
  });
});

describe('SOH-14: one resistance - with the crank in hand every row reads internalResistance with CDR R25', () => {
  const crank = { vRest: 12.6, vMin: 8.4, iPeak: -900, iAtVmin: -800, rInt: 0.00530, tempC: 30 };
  test('the primary row equals the headline formula on internalResistance; the board\'s r_int is its own row', () => {
    const r = sohMethods({ crank, r0At25: 0.009, r0At25Cdr: 0.009, ratedCca: 640, measuredCca: null });
    const rApp = (12.6 - 8.4) / 800;
    expect(by(r, 'r0-endpoint').value).toBeCloseTo((2 - resistanceAt25C_Cdr(rApp, 30) / expectedNewResistance(640)) * 100, 9);
    expect(by(r, 'board-rint').value).toBeCloseTo(5.30, 9);
    expect(by(r, 'board-rint').label).toBe('Board’s dV/dI (subtracts the pre-crank current)');
  });
  test('a crank with a frozen temperature has no normalised rows', () => {
    const r = sohMethods({ crank: { ...crank, tempFrozen: true }, r0At25: null, ratedCca: 640, measuredCca: null });
    expect(by(r, 'r0-endpoint').value).toBeNull();
    expect(by(r, 'r0-endpoint-arrhenius').value).toBeNull();
  });
  test('SOH-7 / SOH-9 rows: the three headline sets with their intervals, and the relative change', () => {
    const cs = Array.from({ length: 6 }, (_, i) => ({
      seq: i + 1, uptimeMs: 0, epochS: 1_790_000_000 + i * 3600, vRest: 12.6, vMin: 12.6 - 250 * 0.0040, iPeak: -250, durationMs: 600,
      rInt: 0.004, ccaEst: 0, tempC: 25, sampleCount: 0, flags: 0x04, bucketMs: null, prePoints: 0, vMax: null, iMax: null,
      iAtVmin: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null, restClass: 'rested' as const, captureRev: 3,
    }));
    const s = computeSoh({ cranks: cs.reverse(), ratedCca: 640, chemistry: Chemistry.Flooded });
    const r = sohMethods({ crank, r0At25: null, ratedCca: 640, measuredCca: null, subsets: s.subsets, changeSinceStart: null });
    expect(by(r, 'soh-rested').label).toBe('Overnight starts (8 h or more, the headline)');
    expect(by(r, 'soh-all').label).toBe('All measurement-grade starts');
    expect(by(r, 'soh-restarts').label).toBe('Restarts within 8 h');
    expect(by(r, 'soh-rested').value).toBeCloseTo(s.subsets.rested.soh! * 100, 9);
    expect(by(r, 'soh-rested').qualified).toBeDefined();
    expect(by(r, 'soh-restarts').value).toBeNull();
    expect(by(r, 'soh-change').label).toMatch(/relative, not health/);
    expect(by(r, 'soh-change').value).toBeNull();
    // The caveat states the real requirement (B3.3 review): the first 10 and the newest 10 share no start.
    expect(by(r, 'soh-change').caveat).toBe('Needs 20 overnight starts in one capture segment: the first 10 and the newest 10, none shared.');
  });

  // B3.3 review: the subset rows carried a Qualified from the rank interval alone, so at 640 CCA (rated basis) the
  // overnight row read 'confirmed' [63.4-64.6] beside computeSoh's 'estimated' [53.2-76.3] for the same number.
  // E8: `soh` is health on the linear scale, R25 = R_new (2 - soh). The values are 0.70 / 0.80 / 0.90 (were
  // 0.64 / 0.75 / 0.9 as ratios): under about 0.65 a rated-basis range is now wider than the Rough bar and
  // withheld, and these tests need a published figure to compare rows against.
  const restedAt = (soh: number, n: number) => Array.from({ length: n }, (_, i) => {
    const r25 = (expectedNewResistance(640) * (2 - soh)) * (1 + ((i % 5) - 2) * 0.002);
    const r = r25 * cdrTempFactor(30);
    return {
      seq: n - i, uptimeMs: 0, epochS: 1_790_000_000 + (n - i) * 86400, vRest: 12.6, vMin: 12.6 - 800 * r, iPeak: -800,
      iAtVmin: -800, durationMs: 600, rInt: r, ccaEst: 0, tempC: 30, sampleCount: 0, flags: 0x04, bucketMs: null,
      prePoints: 0, vMax: null, iMax: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
      restClass: 'rested' as const, captureRev: 3,
    };
  });
  test.each([0.7, 0.8, 0.9])('the overnight row never carries a better tier or a narrower range than the headline (health %p, rated basis)', (h) => {
    const s = computeSoh({ cranks: restedAt(h, 10), ratedCca: 640, chemistry: Chemistry.Flooded, now: 1_790_000_000 + 12 * 86400 });
    expect(s.headlineSet).toBe('rested');
    const row = by(sohMethods({ crank, r0At25: null, ratedCca: 640, measuredCca: null, subsets: s.subsets }), 'soh-rested');
    const rank = ['confirmed', 'good', 'estimated', 'rough', 'withheld'];
    expect(rank.indexOf(row.qualified!.tier)).toBeGreaterThanOrEqual(rank.indexOf(s.q!.tier));
    expect(row.qualified!.tier).toBe(s.q!.tier);
    expect([row.qualified!.lo, row.qualified!.hi]).toEqual([s.q!.lo, s.q!.hi]);
    expect(row.qualified!.caps).toContain('rated-basis');
    expect(row.qualified!.terms.map((t) => t.id)).toEqual(expect.arrayContaining(['soh-precision', 'derate', 'temp-curve']));
  });
  test('the all and restarts rows carry the same reference terms; a bare subset (no computeSoh q) carries no Qualified', () => {
    // E8: 1.0, not 0.64 - with restarts in the set the restart term pushes a rated-basis 0.9 past the Rough bar.
    const cs = restedAt(1.0, 10).map((c, i) => ({ ...c, restClass: (i % 2 ? 'rested' : 'restart') as 'rested' | 'restart' }));
    const s = computeSoh({ cranks: cs, ratedCca: 640, chemistry: Chemistry.Flooded, now: 1_790_000_000 + 12 * 86400 });
    const r = sohMethods({ crank, r0At25: null, ratedCca: 640, measuredCca: null, subsets: s.subsets });
    for (const id of ['soh-rested', 'soh-all', 'soh-restarts']) {
      expect(by(r, id).qualified!.caps).toContain('rated-basis');
      expect(by(r, id).qualified!.tier).not.toBe('confirmed');
    }
    const bare = { ...s.subsets, rested: { ...s.subsets.rested, q: undefined } };
    const rb = sohMethods({ crank, r0At25: null, ratedCca: 640, measuredCca: null, subsets: bare });
    expect(by(rb, 'soh-rested').qualified).toBeUndefined();
    expect(by(rb, 'soh-rested').value).toBeCloseTo(s.subsets.rested.soh! * 100, 9);
    expect(by(rb, 'soh-rested').caveat).toMatch(/rank interval/);
  });
  test('a subset whose own Qualified is withheld shows no number: the rank interval and the reason stay in the caveat (B3.3 review round 3)', () => {
    const s = computeSoh({ cranks: restedAt(0.8, 10), ratedCca: 640, chemistry: Chemistry.Flooded, now: 1_790_000_000 + 12 * 86400 });
    const q = s.subsets.rested.q!;
    // A range too wide for Rough is withheld (the qualifier itself decides; this test adds a wide one-sided term).
    const wide = qualify('health_pct', q.value, [...q.terms, { id: 'soc-r-effect', label: 'wide', kind: 'bound', lo: 0, hi: 60, resolved: false }], q.caps);
    expect([wide.tier, wide.value]).toEqual(['withheld', null]);
    const withheld = { ...s.subsets, rested: { ...s.subsets.rested, q: wide } };
    const row = by(sohMethods({ crank, r0At25: null, ratedCca: 640, measuredCca: null, subsets: withheld }), 'soh-rested');
    expect([row.value, row.qualified]).toEqual([null, undefined]);
    expect(row.caveat).toMatch(/rank interval \d+-\d+ %/);
    expect(row.caveat).toMatch(/Withheld: the range with the reference terms is wider than the Rough bar\.$/);
    // The same subset with its shown Qualified keeps the number.
    expect(by(sohMethods({ crank, r0At25: null, ratedCca: 640, measuredCca: null, subsets: s.subsets }), 'soh-rested').value).toBeCloseTo(s.subsets.rested.soh! * 100, 9);
  });

  test('a temperature the gate refuses is not normalised at: any live kind that excludes temperature voids the rows (B3.3 review)', () => {
    const base = sohMethods({ crank, r0At25: null, ratedCca: 640, measuredCca: null });
    expect(by(base, 'r0-endpoint').value).not.toBeNull();
    for (const k of ['TEMP_INVALID', 'TEMP_STUCK_REPORTED', 'TEMP_ABSENT', 'INTERLEAVED', 'BENCH', 'TEMP_FROZEN', 'BOOT_BURST']) {
      const r = sohMethods({ crank: { ...crank, dqKinds: [k] }, r0At25: null, ratedCca: 640, measuredCca: null });
      expect([k, by(r, 'r0-endpoint').value, by(r, 'r0-endpoint-arrhenius').value, by(r, 'cca-ratio').value]).toEqual([k, null, null, null]);
      // The board's raw r_int is not temperature-normalised, so it stays.
      expect(by(r, 'board-rint').value).toBeCloseTo(5.30, 9);
    }
    // A kind that does not exclude temperature (time, charge, a trend boundary) leaves the rows alone; unknown strings too.
    for (const k of ['CLOCK_SHIFTED', 'MULTISTREAM_WINDOW', 'CAPTURE_CHANGE', 'GROUND_TEST', 'NOT_A_KIND']) {
      const r = sohMethods({ crank: { ...crank, dqKinds: [k] }, r0At25: null, ratedCca: 640, measuredCca: null });
      expect(by(r, 'r0-endpoint').value).toBeCloseTo(by(base, 'r0-endpoint').value!, 9);
    }
  });
});
