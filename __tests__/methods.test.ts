/**
 * The comparison screen's arithmetic. The point of these is the NULLS: a
 * missing input must produce "we cannot say", never a plausible number, because
 * this is the one screen where a fabricated value would be taken most
 * seriously — it sits next to real ones under a heading about accuracy.
 */
import { socMethods, sohMethods, eolMethods, R_NEW_ENDPOINT, R_NEW_CDR_SLIDE } from '../src/domain/methods';

const by = (rs: ReturnType<typeof sohMethods>, id: string) => rs.find((r) => r.id === id)!;

describe('state of charge', () => {
  test('rested voltage maps per the CDR curve', () => {
    const r = socMethods({ coulombPct: null, restedOcv: 12.31, liveVolts: null });
    expect(by(r as any, 'ocv').value).toBeCloseTo(50, 0);
  });
  test('missing inputs give null, not a fallback', () => {
    const r = socMethods({ coulombPct: null, restedOcv: null, liveVolts: null });
    expect(r.every((m) => m.value === null)).toBe(true);
  });
  test('exactly one method is the headline', () => {
    const r = socMethods({ coulombPct: 70, restedOcv: 12.6, liveVolts: 12.1 });
    expect(r.filter((m) => m.primary)).toHaveLength(1);
  });
});

describe('state of health', () => {
  const cca = 600;
  test('a genuinely healthy battery reads 100% on the derived method', () => {
    const r = sohMethods({ r0At25: R_NEW_ENDPOINT(cca), ratedCca: cca, measuredCca: null });
    expect(by(r, 'r0-endpoint').value).toBeCloseTo(100, 1);
  });
  test('and the CDR slide method does not — which is why it is shown', () => {
    const r = sohMethods({ r0At25: R_NEW_ENDPOINT(cca), ratedCca: cca, measuredCca: null });
    const slide = by(r, 'r0-cdr-slide').value!;
    // ~199.8%. Unclamped on purpose: clamping made both methods read 100% and
    // the comparison showed nothing.
    expect(slide).toBeGreaterThan(150);
  });
  test('twice the healthy resistance is zero health', () => {
    const r = sohMethods({ r0At25: 2 * R_NEW_ENDPOINT(cca), ratedCca: cca, measuredCca: null });
    expect(by(r, 'r0-endpoint').value).toBeCloseTo(0, 1);
  });
  test('no rating means no scale, so no number', () => {
    const r = sohMethods({ r0At25: 0.009, ratedCca: null, measuredCca: null });
    expect(by(r, 'r0-endpoint').value).toBeNull();
  });
  test('the two R_new constants really do differ', () => {
    expect(R_NEW_ENDPOINT(600)).toBeCloseTo(0.009, 5);
    expect(R_NEW_CDR_SLIDE(600)).toBeCloseTo(3.6, 3);
  });
});

describe('end of life', () => {
  test('a rising resistance gives a finite estimate', () => {
    const r = eolMethods({ dR0PerDay: 1e-5, r0At25: 0.010, ratedCca: 600, sohHistory: [] });
    expect(r[0].value).toBeCloseTo((0.018 - 0.010) / 1e-5, 0);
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
