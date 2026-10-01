/**
 * The comparison screen's arithmetic. The point of these is the NULLS: a
 * missing input must produce "we cannot say", never a plausible number, because
 * this is the one screen where a fabricated value would be taken most
 * seriously — it sits next to real ones under a heading about accuracy.
 */
import { socMethods, sohMethods, eolMethods, R_NEW_ENDPOINT, R_NEW_CDR_SLIDE, sohCdrLinearPct } from '../src/domain/methods';
import { expectedNewResistance, computeSoh, cdrTempFactor, resistanceAt25C_Cdr, SOH_REPLACE_BELOW } from '../src/domain/estimation';
import { Chemistry } from '../src/device/contract';

const by = (rs: ReturnType<typeof sohMethods>, id: string) => rs.find((r) => r.id === id)!;

describe('state of charge', () => {
  const soc = (over: Partial<Parameters<typeof socMethods>[0]>) => socMethods({
    coulombPct: null, coulombSource: null, restedOcv: null, restedOcvTempC: null,
    liveVolts: null, liveTempC: null, chemistry: Chemistry.Flooded, ...over,
  });
  test('rested voltage maps per the BCI curve for the chemistry, 25 C-corrected', () => {
    // RE-PINNED 2026-10-01 (D1): this asserted 12.31 V -> 50 % on the CDR's
    // straight line, which this file no longer defines. On the BCI flooded
    // table 50 % is 12.24 V; the 12.31 V -> 50 % expectation moved to the
    // superseded comparison row below, so no assertion was lost.
    expect(by(soc({ restedOcv: 12.24 }) as any, 'ocv').value).toBeCloseTo(50, 1);
    expect(by(soc({ restedOcv: 12.31 }) as any, 'ocv-cdr-line').value).toBeCloseTo(50, 1);
    // The real 441d644f733a anchor: 12.6295 V at 32.6 C. Both rows on one
    // screen, 13 points apart, and the panel now says which one is superseded.
    const live = soc({ restedOcv: 12.6295, restedOcvTempC: 32.625 });
    expect(by(live as any, 'ocv').value).toBeCloseTo(96.2, 1);
    expect(by(live as any, 'ocv-cdr-line').value).toBeCloseTo(82.6, 1);
    expect(by(live as any, 'ocv-cdr-line').label).toMatch(/superseded/);
  });
  test('the rested row uses the chemistry it is given', () => {
    expect(by(soc({ restedOcv: 12.70, chemistry: Chemistry.AGM }) as any, 'ocv').value).toBeCloseTo(85.7, 1);
    expect(by(soc({ restedOcv: 12.70, chemistry: Chemistry.Flooded }) as any, 'ocv').value).toBeCloseTo(100, 1);
  });
  test('an unknown chemistry gives null rows, not flooded numbers and not a crash', () => {
    const r = soc({ restedOcv: 12.6, liveVolts: 12.6, chemistry: 5 as Chemistry });
    expect(by(r as any, 'ocv').value).toBeNull();
    expect(by(r as any, 'terminal').value).toBeNull();
    expect(by(r as any, 'ocv').caveat).toMatch(/chemistry/i);
  });
  test('missing inputs give null, not a fallback', () => {
    const r = soc({});
    expect(r.every((m) => m.value === null)).toBe(true);
  });
  test('exactly one method is the headline, and it says which integrator it is', () => {
    const r = soc({ coulombPct: 70, coulombSource: 'device', restedOcv: 12.6, liveVolts: 12.1 });
    expect(r.filter((m) => m.primary)).toHaveLength(1);
    expect(r.find((m) => m.primary)!.label).toMatch(/monitor/);
    expect(by(soc({ coulombPct: 70, coulombSource: 'app' }) as any, 'coulomb').label).toMatch(/phone/);
  });
  test('the rested row carries the age of the reading', () => {
    const r = soc({ restedOcv: 12.6, restedOcvAgeS: 3 * 86400 });
    expect(by(r as any, 'ocv').caveat).toMatch(/3 days ago/);
  });
});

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
    expect(row).toBeCloseTo(72.7, 0);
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
    expect(primary).toBeCloseTo(59.84, 1);
    expect(primary - slide).toBeCloseTo(2.85, 1);
    expect(by(r, 'r0-cdr-slide').caveat).not.toMatch(/agrees/i);
  });
  test('twice the rule-of-thumb resistance is 50 % health, not zero', () => {
    // RE-PINNED 2026-10-01 (D3): "SOH = 0 at 2x R_new" was the CDR's linear
    // form and is retired as the definition. The ratio form reads 50 %; the
    // linear form survives as the superseded row and still reads 0 there.
    const r = soh({ r0At25Cdr: 2 * rNew });
    expect(by(r, 'r0-endpoint').value).toBeCloseTo(50, 1);
    expect(sohCdrLinearPct(2 * rNew, rNew)).toBeCloseTo(0, 6);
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
    expect(by(r, 'r0-endpoint').value).toBeCloseTo(100 * 0.005 / 0.006, 6);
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
    const r = soh({ r0At25Cdr: 0.005163, r0Raw: 0.005163, tempC: 25, ratedCca: 625 });
    expect(by(r, 'cca-ratio').value).toBeCloseTo(by(r, 'r0-endpoint').value!, 0);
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

describe('end of life', () => {
  test('a rising resistance gives a finite estimate, to the headline\'s own condemn point', () => {
    // RE-PINNED 2026-10-01 (D3): rDead was 2 x 5.4/CCA = 18 mOhm, the
    // superseded linear form's zero. It is now R_new / 0.65 = 5.815 mOhm at
    // 600 CCA, where computeSoh itself says 'replace'; 10 mOhm is already
    // past it, so the probe moved to 4 mOhm.
    const rDead = expectedNewResistance(600) / SOH_REPLACE_BELOW;
    expect(rDead * 1000).toBeCloseTo(5.815, 2);
    const r = eolMethods({ dR0PerDay: 1e-5, r0At25: 0.004, ratedCca: 600, sohHistory: [] });
    expect(r[0].value).toBeCloseTo((rDead - 0.004) / 1e-5, 0);
    expect(eolMethods({ dR0PerDay: 1e-5, r0At25: 0.010, ratedCca: 600, sohHistory: [] })[0].value).toBe(0);
  });
  test('a flat trend gives NO estimate rather than infinity', () => {
    const r = eolMethods({ dR0PerDay: 0, r0At25: 0.010, ratedCca: 600, sohHistory: [] });
    expect(r[0].value).toBeNull();
  });
  test('an improving battery gives no estimate either', () => {
    const r = eolMethods({ dR0PerDay: -1e-6, r0At25: 0.010, ratedCca: 600, sohHistory: [] });
    expect(r[0].value).toBeNull();
  });
  test('the regression refuses a span too short to have a slope', () => {
    const day = 86400;
    const hist = [0, 1, 2].map((d) => ({ t: d * day, soh: 90 - d }));
    const r = eolMethods({ dR0PerDay: null, r0At25: null, ratedCca: null, sohHistory: hist });
    expect(r[1].value).toBeNull();
  });
  test('and accepts one with months behind it', () => {
    const day = 86400;
    const hist = [0, 60, 120].map((d) => ({ t: d * day, soh: 100 - d * 0.1 }));
    const r = eolMethods({ dR0PerDay: null, r0At25: null, ratedCca: null, sohHistory: hist });
    expect(r[1].value).toBeGreaterThan(0);
  });
});
