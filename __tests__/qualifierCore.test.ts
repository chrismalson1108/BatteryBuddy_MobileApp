/**
 * The qualifier core (B1.5): hand-computed cases for combine(), the tier
 * bars, the cap ceilings, the refusals and the display rules. Nothing here is
 * a real-data claim; these are the rules themselves.
 */
import { Chemistry } from '../src/device/contract';
import {
  CAPS, CAP_CEILING, CAP_CEILING_CLAIMS, CAP_TEXT, LINEAR_FALLBACK, TIER_BARS, TIER_CONFIDENCE, TIER_ORDER, TIER_TEXT,
  combine, displayRange, displayText, lowerTier, ocvSlopeVPerPoint, outsideBox, outsideValidated, qualify, tierText,
  wideRangeDisplay, type Cap, type Term,
} from '../src/domain/qualifier';
import { OCV_BOX, OFFSET_BOX, SOH_BOX } from '../src/domain/provenance';

const b = (lo: number, hi = lo, over: Partial<Term> = {}): Term =>
  ({ id: 'v-gain-uncal', label: 'test', kind: 'bound', lo, hi, resolved: true, ...over });
const s = (sigma: number, over: Partial<Term> = {}): Term => b(sigma, sigma, { kind: 'sigma', ...over });

describe('combine (D1: linear inside a group, RSS across groups)', () => {
  test('bounds 3 and 4 combine to 5', () => {
    expect(combine([b(3), b(4)])).toEqual({ lo: 5, hi: 5 });
  });
  test('a sigma of 2 contributes 4 (k = 2)', () => {
    expect(combine([s(2)])).toEqual({ lo: 4, hi: 4 });
    expect(combine([s(2), b(3)])).toEqual({ lo: 5, hi: 5 });
  });
  test('a one-sided term touches only its side', () => {
    expect(combine([b(3, 0)])).toEqual({ lo: 3, hi: 0 });
    expect(combine([b(0, 4), b(3, 0)])).toEqual({ lo: 3, hi: 4 });
  });
  test('a group sums linearly, then joins the RSS', () => {
    expect(combine([b(3, 0, { group: 'relaxation' }), b(4, 0, { group: 'relaxation' })])).toEqual({ lo: 7, hi: 0 });
    const r = combine([b(3, 0, { group: 'g' }), b(1, 0, { group: 'g' }), b(3)]);
    expect(r.lo).toBeCloseTo(5, 12);
  });
  test('the linear fallback sums everything', () => {
    expect(combine([b(3), b(4)], true)).toEqual({ lo: 7, hi: 7 });
  });
  test('a negative magnitude (a producer bug) counts by its absolute value, never dropped to 0', () => {
    const r = combine([b(-5), b(3)]);
    expect(r.lo).toBeCloseTo(Math.sqrt(34), 12);
    expect(r.hi).toBeCloseTo(Math.sqrt(34), 12);
    expect(combine([b(0, -4)])).toEqual({ lo: 0, hi: 4 });
    expect(combine([s(-2)])).toEqual({ lo: 4, hi: 4 });
  });
  test('a non-finite term widens to infinity, never drops out', () => {
    expect(combine([b(1), b(Infinity)]).lo).toBe(Infinity);
    expect(combine([b(1), b(NaN)]).hi).toBe(Infinity);
  });
  test('the linear fallback holds exactly the quantities that failed a coverage bar (D1)', () => {
    // ⚠️ SUPERSEDES (B4.8, D1): health_pct failed B4.8's synthetic coverage bar at RSS (85.9 % of 248 in-box figures < 93 % over 512 LHS batteries; 90.3 % with the rested-start step drawn within one capture revision, 0.8-1.5 %), so it combines fully linearly (qualifier LINEAR_FALLBACK). The failure is conditional on that step (unmeasured above 1.5 % within one revision) together with the board-above-battery gap and the cold-curve variants: see the LINEAR_FALLBACK doc. SYNTHETIC; reversing it is Chris's call (D1). Was: [] ('no quantity is on the linear fallback yet').
    expect(LINEAR_FALLBACK).toEqual(['health_pct']);
  });
});

describe('tier bars (D2), inclusive at 3 / 6 / 15 / 30 points', () => {
  const tierAt = (u: number) => qualify('charge_pct', 50, [b(u)]).tier;
  test.each([
    [0, 'confirmed'], [3, 'confirmed'], [3.0001, 'good'], [6, 'good'], [6.01, 'estimated'],
    [15, 'estimated'], [15.01, 'rough'], [30, 'rough'], [30.01, 'withheld'],
  ])('half-width %p -> %s', (u, tier) => {
    expect(tierAt(u)).toBe(tier);
  });
  test('the LARGER half-width decides', () => {
    expect(qualify('health_pct', 50, [b(1, 7)]).tier).toBe('estimated');
    expect(qualify('health_pct', 50, [b(7, 1)]).tier).toBe('estimated');
  });
  test('relative quantities: 1 / 3 / 10 / 25 % of |value|', () => {
    expect(qualify('cca', 500, [b(5)]).tier).toBe('confirmed');
    expect(qualify('cca', 500, [b(5.01)]).tier).toBe('good');
    expect(qualify('r_mohm', 5, [b(0.5)]).tier).toBe('estimated');
    expect(qualify('amps', -2, [b(0.5)]).tier).toBe('rough');
    expect(qualify('amp_hours', 2, [b(0.51)]).tier).toBe('withheld');
    expect(qualify('amps', 0, [b(0.1)]).tier).toBe('withheld');
  });
  test('rest_volts bars follow the local OCV slope', () => {
    // Flooded 12.45-12.65 V is 25 points over 200 mV: 8 mV per point.
    expect(ocvSlopeVPerPoint(12.55, Chemistry.Flooded)).toBeCloseTo(0.008, 12);
    expect(qualify('rest_volts', 12.55, [b(0.024)]).tier).toBe('confirmed');
    expect(qualify('rest_volts', 12.55, [b(0.0241)]).tier).toBe('good');
    // AGM is 10.5 mV per point, so the same 30 mV is still Good there... and
    // only Good (not Confirmed) on flooded.
    expect(qualify('rest_volts', 12.70, [b(0.030)], [], { chem: Chemistry.AGM }).tier).toBe('confirmed');
    expect(qualify('rest_volts', 12.55, [b(0.030)], [], { chem: Chemistry.Flooded }).tier).toBe('good');
  });
  test('the bar values are the plan\'s (the ratchet pins them too)', () => {
    expect(TIER_BARS).toEqual({ points: [3, 6, 15, 30], relative: [0.01, 0.03, 0.10, 0.25] });
  });
});

describe('caps', () => {
  test.each(CAPS.map((c) => [c]))('%s holds its ceiling', (c) => {
    const q = qualify('charge_pct', 50, [b(0)], [c as Cap]);
    expect(q.tier).toBe(CAP_CEILING[c as Cap]);
    if (CAP_CEILING[c as Cap] === 'withheld') {
      expect(q.value).toBeNull();
      expect(q.reason).toBe(CAP_TEXT[c as Cap].reason);
    }
  });
  test('the lowest ceiling wins, and withheld beats everything', () => {
    expect(qualify('charge_pct', 50, [b(0)], ['uncalibrated-volts', 'unzeroed-current']).tier).toBe('estimated');
    expect(qualify('charge_pct', 50, [b(0)], ['uncalibrated-volts', 'temperature-invalid']).tier).toBe('rough');
    expect(qualify('charge_pct', 50, [b(0)], ['uncalibrated-volts', 'no-rating']).tier).toBe('withheld');
    // A cap never raises a tier: a Rough bar with a Good cap stays Rough.
    expect(qualify('charge_pct', 50, [b(20)], ['uncalibrated-volts']).tier).toBe('rough');
  });
  test('Confirmed is never returned with a cap or an unresolved term', () => {
    expect(qualify('charge_pct', 50, [b(0)]).tier).toBe('confirmed');
    expect(qualify('charge_pct', 50, [b(0, 0, { resolved: false })]).tier).toBe('good');
    for (const c of CAPS) expect(qualify('charge_pct', 50, [b(0)], [c]).tier).not.toBe('confirmed');
  });
  test('CAP_CEILING matches the plan table', () => {
    const at = (t: string) => CAPS.filter((c) => CAP_CEILING[c] === t).sort();
    expect(at('good')).toEqual(['rest-under-24h', 'uncalibrated-volts', 'unresolved-term']);
    // E34 (OPEN_WORK E34, Chris 2026-11-11) added 'loaded-start': a health figure that includes a loaded start.
    // E45 (d) added 'learned-basis': health against a reference learned from the battery's own first starts.
    expect(at('estimated')).toEqual(['learned-basis', 'loaded-start', 'no-skill-vs-baseline', 'projection', 'rated-basis', 'rest-under-12h', 'unverified-shunt', 'unzeroed-current']);
    // B5.3 added 'unwatched-time' (time the phone did not watch), at temperature-invalid's ceiling, which it
    // replaced for that time only, and 'few-starts' (a health figure from 1-2 rested starts, which before had no
    // Qualified at all): the plan's table (section 4.5) lists both.
    expect(at('rough')).toEqual(['board-65-prediction', 'capacity-from-cca', 'few-starts', 'outside-validated-domain', 'single-observation', 'temperature-invalid', 'unwatched-time']);
    expect(at('withheld')).toEqual(['fault-in-window', 'no-rating', 'settling-under-65min']);
  });
  test('CAP_CEILING_CLAIMS: a lowered ceiling adds claims, a raised one loses them', () => {
    expect(CAP_CEILING_CLAIMS).toContain('uncalibrated-volts:not-confirmed');
    expect(CAP_CEILING_CLAIMS).not.toContain('uncalibrated-volts:not-good');
    expect(CAP_CEILING_CLAIMS.filter((x) => x.startsWith('no-rating:'))).toEqual(
      ['no-rating:not-confirmed', 'no-rating:not-good', 'no-rating:not-estimated', 'no-rating:not-rough']);
    const n = CAPS.reduce((acc, c) => acc + TIER_ORDER.indexOf(CAP_CEILING[c]), 0);
    expect(CAP_CEILING_CLAIMS).toHaveLength(n);
  });
});

describe('qualify: refusals and clamping', () => {
  test('a non-finite value is withheld', () => {
    for (const v of [null, undefined, NaN, Infinity]) {
      const q = qualify('charge_pct', v as number, [b(1)]);
      expect([q.tier, q.value, q.lo, q.hi]).toEqual(['withheld', null, null, null]);
    }
  });
  test('it never narrows a supplied band: lo/hi are value -/+ the combined terms', () => {
    const terms = [b(2, 1), s(1.5), b(1, 0, { group: 'g' }), b(2, 0, { group: 'g' })];
    const q = qualify('health_pct', 60, terms);
    // B4.8: health_pct is on the D1 linear fallback, so its band is the LINEAR combination (wider still).
    const u = combine(terms, LINEAR_FALLBACK.includes('health_pct'));
    expect(LINEAR_FALLBACK.includes('health_pct')).toBe(true);
    expect(u.lo).toBeGreaterThanOrEqual(combine(terms).lo);
    expect(q.lo).toBeCloseTo(60 - u.lo, 12);
    expect(q.hi).toBeCloseTo(60 + u.hi, 12);
    expect(q.terms).toEqual(terms);
  });
  test('lo and hi clamp to 0-100 for percentages', () => {
    const q = qualify('charge_pct', 97, [b(5)]);
    expect([q.lo, q.hi]).toEqual([92, 100]);
    expect(qualify('charge_pct', 2, [b(5)]).lo).toBe(0);
  });
  test('B1.5 review: a percentage outside 0-100 is withheld, and both edges stay inside 0-100 with lo <= hi', () => {
    for (const v of [104, -3, 100.0001, -1e-9]) {
      const q = qualify('health_pct', v, [b(3)]);
      expect([v, q.tier, q.value, q.reason]).toEqual([v, 'withheld', null, 'value out of range']);
    }
    for (const v of [0, 0.5, 50, 99.5, 100]) {
      for (const terms of [[b(3)], [b(0, 3)], [b(3, 0)], [b(150)]]) {
        const q = qualify('charge_pct', v, terms);
        if (q.lo == null || q.hi == null) continue;
        expect(q.lo).toBeGreaterThanOrEqual(0);
        expect(q.hi).toBeLessThanOrEqual(100);
        expect(q.lo).toBeLessThanOrEqual(q.hi);
      }
    }
    expect([qualify('charge_pct', 100, [b(3)]).lo, qualify('charge_pct', 100, [b(3)]).hi]).toEqual([97, 100]);
    expect([qualify('charge_pct', 0, [b(3)]).lo, qualify('charge_pct', 0, [b(3)]).hi]).toEqual([0, 3]);
  });
  test('constituents: kept for display, their remedies join unlocks, the domain check reads them, the band is unchanged', () => {
    const constituents = [b(0.077, 0, { id: 'ocv-tempco' }), b(0.063, 0.063, { id: 'v-gain-uncal' })];
    const mapped = [b(8, 2, { id: 'ocv-band' })];
    const plain = qualify('charge_pct', 70, mapped);
    const q = qualify('charge_pct', 70, mapped, [], { constituents });
    expect(q.constituents).toEqual(constituents);
    expect([q.lo, q.hi, q.tier]).toEqual([plain.lo, plain.hi, plain.tier]);
    expect(plain.constituents).toBeUndefined();
    expect(q.unlocks).toEqual(expect.arrayContaining([
      expect.stringMatching(/temperature probe/), expect.stringMatching(/4\.5-digit meter/),
    ]));
    expect(plain.unlocks.some((u) => /temperature probe/.test(u))).toBe(false);
    // ocv-tempco carries OCV_BOX: a constituent outside it caps the figure even when the mapped term is box-free.
    const box = b(1, 1, { id: 'offset-csa-max' });
    const dom = { tempC: 70, cca: 640, ah: 50, chem: Chemistry.Flooded, device: '441d644f733a' };
    expect(qualify('charge_pct', 70, [box], [], { domain: dom }).caps).toEqual([]);
    expect(qualify('charge_pct', 70, [box], [], { domain: dom, constituents }).caps).toEqual(['outside-validated-domain']);
    // A withheld figure keeps them too (the sheet still explains the refusal).
    expect(qualify('charge_pct', null, mapped, [], { constituents }).constituents).toEqual(constituents);
  });
  test('non-negative quantities clamp at 0; signed amps and amp-hours do not', () => {
    expect(qualify('cca', 10, [b(2)]).lo).toBe(8);
    expect(qualify('rest_volts', 0.001, [b(0.002)]).lo).toBe(0);
    expect(qualify('amps', 0.05, [b(0.012)]).lo).toBeCloseTo(0.038, 12);
    expect(qualify('amps', -0.05, [b(0.012)]).lo).toBeCloseTo(-0.062, 12);
  });
  test('unlocks: dominant terms first, then every cap', () => {
    const q = qualify('charge_pct', 50,
      [b(1, 1, { id: 'ocv-tempco' }), b(10, 0, { id: 'relax-beyond-12h', resolved: false })], ['unzeroed-current']);
    expect(q.unlocks[0]).toMatch(/36 h/);
    expect(q.unlocks[1]).toMatch(/temperature probe/);
    expect(q.unlocks).toContain(CAP_TEXT['unzeroed-current'].remedy);
  });
});

describe('end of life', () => {
  const eol = (v: number, lo: number, hi: number) => qualify('eol_months', v, [b(v - lo, hi - v)]);
  test('Estimated at hi/lo <= 3, Rough at <= 10, else withheld; lo must be positive and hi finite', () => {
    expect(eol(20, 10, 30).tier).toBe('estimated');
    expect(eol(20, 10, 30.01).tier).toBe('rough');
    expect(eol(20, 10, 100).tier).toBe('rough');
    expect(eol(20, 10, 100.1).tier).toBe('withheld');
    expect(eol(20, 0, 30).tier).toBe('withheld');
    expect(qualify('eol_months', 20, [b(5, Infinity)]).tier).toBe('withheld');
  });
  test('it is always shown as a range, never a single point', () => {
    expect(displayText(eol(20, 10, 30))).toBe('≈10–30 months');
    expect(displayText(eol(12, 12, 12))).toBe('≈12–13 months');
    expect(displayText(eol(12.4, 11.6, 13.2))).toBe('≈11–14 months');
  });
});

describe('display', () => {
  test('whole percent for Confirmed / Good / Estimated, nearest 5 for Rough, ≈ on Estimated and Rough', () => {
    expect(displayText(qualify('charge_pct', 63.4, [b(1)]))).toBe('63%');
    expect(displayText(qualify('charge_pct', 63.4, [b(5)]))).toBe('63%');
    expect(displayText(qualify('charge_pct', 63.4, [b(10)]))).toBe('≈63%');
    expect(displayText(qualify('charge_pct', 63.4, [b(20)]))).toBe('≈65%');
    expect(displayText(qualify('charge_pct', 62.4, [b(20)]))).toBe('≈60%');
  });
  test('volts: 3 decimals only below 5 mV of half-width', () => {
    expect(displayText(qualify('rest_volts', 12.5432, [b(0.0049)]))).toBe('12.543 V');
    expect(displayText(qualify('rest_volts', 12.5432, [b(0.0050)]))).toBe('12.54 V');
  });
  test('CCA to the nearest 5', () => {
    expect(displayText(qualify('cca', 413, [b(2)]))).toBe('415 CCA');
  });
  test('withheld shows a dash and the reason', () => {
    expect(displayText(qualify('charge_pct', 50, [b(1)], ['no-rating']))).toBe('— (no battery rating)');
    expect(displayRange(qualify('charge_pct', 50, [b(1)], ['no-rating']))).toBeNull();
  });
  test('the range text', () => {
    expect(displayRange(qualify('charge_pct', 70, [b(8, 4)]))).toBe('62–74%');
    expect(displayRange(qualify('rest_volts', 12.5, [b(0.02)]))).toBe('12.48–12.52 V');
  });
  test('the range rounds OUTWARD on the display grid, never narrower than the computed band', () => {
    // 733a's 85.0 % with a 21.3-point low side: lo 63.7 shows as 60, not 65.
    const soc = qualify('charge_pct', 85, [b(21.3, 8)]);
    expect(soc.tier).toBe('rough');
    expect(`${displayText(soc)}, ${displayRange(soc)}`).toBe('≈85%, 60–95%');
    // CCA 512 ± 30 (482-542): 480-545, not 480-540.
    expect(displayRange(qualify('cca', 512, [b(30)]))).toBe('480–545 CCA');
    // Health 53.9-77.2: 53-78 at whole percent (Estimated).
    expect(displayRange(qualify('health_pct', 64.8, [b(10.9, 12.4)]))).toBe('53–78%');
    // Volts, mΩ, amps, amp-hours at their shown decimals; signed amps round away on each side.
    expect(displayRange(qualify('rest_volts', 12.5, [b(0.0234, 0.0111)]))).toBe('12.47–12.52 V');
    expect(displayRange(qualify('r_mohm', 5.47, [b(0.123)]))).toBe('5.34–5.60 mΩ');
    expect(displayRange(qualify('amps', -0.05, [b(0.0123)]))).toBe('-0.07–-0.03 A');
    expect(displayRange(qualify('amp_hours', 10, [b(0.44)]))).toBe('9.5–10.5 Ah');
    // An edge already on the grid stays put (floating-point noise does not push it a step out).
    expect(displayRange(qualify('rest_volts', 12.62, [b(0.01)]))).toBe('12.61–12.63 V');
    expect(displayRange(qualify('charge_pct', 50, [b(20)]))).toBe('30–70%');
    // Property: the shown range always contains the computed one.
    for (let v = 0; v <= 100; v += 0.7) for (const u of [0.3, 2.2, 7.7, 14.9, 22.6, 29.9]) {
      const q = qualify('charge_pct', v, [b(u, u / 2)]);
      if (q.tier === 'withheld') continue;
      const [lo, hi] = displayRange(q)!.replace('%', '').split('–').map(Number);
      expect(lo).toBeLessThanOrEqual(q.lo! + 1e-9);
      expect(hi).toBeGreaterThanOrEqual(q.hi! - 1e-9);
    }
  });
  test('TIER_TEXT and TIER_CONFIDENCE', () => {
    expect(TIER_CONFIDENCE).toEqual({ confirmed: 0.90, good: 0.75, estimated: 0.50, rough: 0.30, withheld: 0 });
    expect(TIER_TEXT.confirmed).toBe('Measured directly at its reference condition with every input calibrated.');
    expect(TIER_TEXT.rough).toBe('An indication only; the true value may lie outside the range on this battery.');
    expect(tierText(qualify('charge_pct', 50, [b(1)], ['no-rating']))).toBe('No number: no battery rating.');
  });
  test('lowerTier', () => {
    expect(lowerTier('good', 'rough')).toBe('rough');
    expect(lowerTier('withheld', 'confirmed')).toBe('withheld');
  });
});

describe('E12 (Chris, 2026-11-04): health_pct keeps a point estimate when withheld only for width', () => {
  // Single term lo=31/hi=5: health_pct is on LINEAR_FALLBACK, so one term's lo/hi pass straight through as the
  // combined half-widths. max(31, 5) = 31 > the Rough bar (30), so this is 'the range is wider than the Rough
  // bar' - not a cap, not a missing value, not an out-of-range percentage - exactly the one path that gets it.
  test('qualify() sets wideRangeFigure on exactly that path, for health_pct only; the Qualified contract is otherwise unchanged', () => {
    const q = qualify('health_pct', 60, [b(31, 5)]);
    expect(q.tier).toBe('withheld');
    expect(q.reason).toBe('the range is wider than the Rough bar');
    expect([q.value, q.lo, q.hi]).toEqual([null, null, null]);
    expect(q.wideRangeFigure).toEqual({ value: 60, lo: 29, hi: 65 });
  });
  test('wideRangeDisplay: the same "nearest 5, ≈" rounding and range grid as Rough', () => {
    const q = qualify('health_pct', 60, [b(31, 5)]);
    expect(wideRangeDisplay(q)).toEqual({ text: '≈60%', range: '25–65%' });
  });
  test('no other withheld reason sets it: no value, a withheld cap, or a percentage out of range genuinely has no number', () => {
    expect(qualify('health_pct', null, [b(1)]).wideRangeFigure).toBeUndefined();
    expect(qualify('health_pct', 50, [b(0)], ['no-rating']).wideRangeFigure).toBeUndefined();
    expect(qualify('health_pct', 150, [b(1)]).wideRangeFigure).toBeUndefined();
  });
  test('no other quantity gets it, even charge_pct on the identical bar-exceeded path (Chris named health only)', () => {
    const charge = qualify('charge_pct', 60, [b(31, 5)]);
    expect(charge.tier).toBe('withheld');
    expect(charge.reason).toBe('the range is wider than the Rough bar');
    expect(charge.wideRangeFigure).toBeUndefined();
    expect(wideRangeDisplay(charge)).toBeNull();
  });
  test('wideRangeDisplay is null off the withheld tier, and null with no wideRangeFigure to show', () => {
    const notWithheld = qualify('health_pct', 60, [b(5)]);
    expect(notWithheld.tier).not.toBe('withheld');
    expect(wideRangeDisplay(notWithheld)).toBeNull();
    expect(wideRangeDisplay({ quantity: 'health_pct', tier: 'withheld' })).toBeNull();
  });
  test('tierText says "shown anyway" instead of "No number" exactly when wideRangeFigure is present', () => {
    const q = qualify('health_pct', 60, [b(31, 5)]);
    expect(tierText(q)).toBe('An estimate: what a new battery reads has not been measured. Treat it as Rough or worse.');
    expect(tierText(qualify('health_pct', 50, [b(1)], ['no-rating']))).toBe('No number: no battery rating.');
  });
});

describe('validated boxes (C11: per quantity, exactly as observed)', () => {
  test('the boxes are the amendment\'s', () => {
    expect(SOH_BOX.tempC).toEqual({ lo: 21, hi: 67 });
    expect(OFFSET_BOX.tempC).toEqual({ lo: 19.8, hi: 60 });
    expect(OCV_BOX.tempC).toEqual({ lo: 16, hi: 60 });
    expect(SOH_BOX.cca).toEqual({ lo: 640, hi: 640 });
    expect(SOH_BOX.ah).toEqual({ lo: 50, hi: 50 });
    expect(SOH_BOX.chem).toEqual([Chemistry.Flooded]);
  });
  test('outside any field caps at Rough; inside does not; null (or a missing field) is unknown and outside', () => {
    const ok = { tempC: 30, cca: 640, ah: 50, chem: Chemistry.Flooded, device: '441d644f733a' };
    expect(outsideValidated('r-repeat', ok)).toEqual([]);
    expect(outsideValidated('r-repeat', { ...ok, tempC: 20.9 })).toEqual(['outside-validated-domain']);
    expect(outsideValidated('r-repeat', { ...ok, tempC: 67.1 })).toEqual(['outside-validated-domain']);
    expect(outsideValidated('r-repeat', { ...ok, cca: 650 })).toEqual(['outside-validated-domain']);
    expect(outsideValidated('r-repeat', { ...ok, ah: 60 })).toEqual(['outside-validated-domain']);
    expect(outsideValidated('r-repeat', { ...ok, chem: Chemistry.AGM })).toEqual(['outside-validated-domain']);
    expect(outsideValidated('r-repeat', { ...ok, device: 'aabbcc010203' })).toEqual(['outside-validated-domain']);
    expect(outsideValidated('r-repeat', { ...ok, tempC: null })).toEqual(['outside-validated-domain']);
    for (const k of ['cca', 'ah', 'chem', 'device'] as const) {
      expect([k, outsideValidated('r-repeat', { ...ok, [k]: null })]).toEqual([k, ['outside-validated-domain']]);
    }
    // B1.5 review: a context that LEAVES OUT a field the box constrains fails
    // closed (it used to skip the field and return []). The type forbids it;
    // an untyped caller still gets the cap.
    const partial = { tempC: 30 } as unknown as Parameters<typeof outsideValidated>[1];
    expect(outsideValidated('r-repeat', partial)).toEqual(['outside-validated-domain']);
    for (const k of ['tempC', 'cca', 'ah', 'chem', 'device'] as const) {
      const { [k]: _gone, ...rest } = ok;
      expect([k, outsideValidated('r-repeat', rest as unknown as typeof ok)]).toEqual([k, ['outside-validated-domain']]);
    }
    expect(outsideBox(SOH_BOX, { tempC: 30 })).toBe(true);
    // A box restricted to the fields supplied is checked on those alone (the bands.ts internal form).
    expect(outsideBox({ tempC: SOH_BOX.tempC }, { tempC: 30 })).toBe(false);
    // Entries without a box (datasheet, design) never add the cap.
    expect(outsideValidated('offset-csa-max', { ...ok, tempC: -40 })).toEqual([]);
    expect(outsideBox(undefined, { tempC: -40 })).toBe(false);
  });
  test('qualify with a domain checks every term\'s box (C11) and never raises a tier', () => {
    const t = b(0.5, 0.5, { id: 'r-repeat' });
    const ok = { tempC: 30, cca: 640, ah: 50, chem: Chemistry.Flooded, device: '441d644f733a' };
    expect(qualify('r_mohm', 100, [t], [], { domain: ok }).tier).toBe('confirmed');
    expect(qualify('r_mohm', 100, [t], [], { domain: { ...ok, tempC: 10 } }).tier).toBe('rough');
    expect(qualify('r_mohm', 100, [t], [], { domain: { ...ok, tempC: 10 } }).caps).toEqual(['outside-validated-domain']);
    // A charge-type figure for an unknown vehicle no longer passes by omission.
    const partial = { tempC: 30 } as unknown as typeof ok;
    expect(qualify('r_mohm', 100, [t], [], { domain: partial }).tier).toBe('rough');
    // A term without a box (datasheet) is never capped by the domain.
    expect(qualify('r_mohm', 100, [b(0.5, 0.5, { id: 'offset-csa-max' })], [], { domain: { ...ok, tempC: -40 } }).tier).toBe('confirmed');
  });
});
