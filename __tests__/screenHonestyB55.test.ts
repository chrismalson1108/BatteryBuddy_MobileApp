/**
 * B5.5 SCREEN-HONESTY, the pure pieces (the rendered cases are in screenHonestyB55.screens.test.tsx):
 *  - vehicleView.restChargeExclusion: the resting card's 'ocv' rule first, then 'charge', over the rest;
 *  - chargeFigure: an excluded last rest gives no figure, says why, and never outranks the phone's count;
 *  - socMethods: an excluded rest gives no percentage on either rested row;
 *  - looseStarts: the crank screen's rule for the Trips tab's starts with no drive.
 * Synthetic inputs only; no figure here is a real-data pin.
 */
import { CFlag, Chemistry } from '../src/device/contract';
import type { DqAnnotation } from '../src/domain/dataQuality';
import { restChargeExclusion, restOcvExclusion } from '../src/domain/vehicleView';
import { chargeFigure } from '../src/domain/socEstimation';
import { socMethods } from '../src/domain/methods';
import { looseCrankVerdict, looseStartsCaption, NOT_A_START_FAULT_WHY } from '../src/domain/looseStarts';

const ann = (kind: string, from_s: number, to_s: number | null, over: Partial<DqAnnotation> = {}): DqAnnotation => ({
  id: `d:${kind}:${from_s}`, device_id: 'd', kind: kind as DqAnnotation['kind'], from_s, to_s, source: 'owner', detector: null,
  detector_version: null, params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0, ...over,
});

describe('restChargeExclusion: one rule for every surface that turns a rest into a charge', () => {
  const at = 1_000_000;
  it('a window excluding resting voltage is named in the resting card\'s own words', () => {
    const a = [ann('CLOCK_UNRELIABLE', at - 3600, at - 1800)];
    expect(restChargeExclusion(a, 'd', at, 7200, null)).toBe(restOcvExclusion(a, 'd', at, 7200, null));
    expect(restChargeExclusion(a, 'd', at, 7200, null)).toBe('inside a data-quality window that excludes resting voltage (clock unreliable)');
  });
  it('a window excluding state of charge but not resting voltage (a ground test) also withholds the charge', () => {
    const a = [ann('GROUND_TEST', at - 3600, at - 1800)];
    expect(restOcvExclusion(a, 'd', at, 7200, null)).toBeNull();
    expect(restChargeExclusion(a, 'd', at, 7200, null)).toBe('inside a data-quality window that excludes state of charge (ground test)');
  });
  it('the span is the rest behind the reading (the longer of rested_s and the rest clock), and nothing else', () => {
    const a = [ann('GROUND_TEST', at - 5 * 3600, at - 4 * 3600)];
    expect(restChargeExclusion(a, 'd', at, 3600, null)).toBeNull();
    expect(restChargeExclusion(a, 'd', at, 3600, 4.5 * 3600)).not.toBeNull();
    // A temperature-only window, another board, a retracted row, an unknown board: nothing withheld here.
    expect(restChargeExclusion([ann('TEMP_FROZEN', at - 3600, null)], 'd', at, 7200, null)).toBeNull();
    expect(restChargeExclusion([ann('GROUND_TEST', at - 3600, null, { device_id: 'x' })], 'd', at, 7200, null)).toBeNull();
    expect(restChargeExclusion([ann('GROUND_TEST', at - 3600, null, { retracted_at: 5 })], 'd', at, 7200, null)).toBeNull();
    expect(restChargeExclusion([ann('GROUND_TEST', at - 3600, null)], null, at, 7200, null)).toBeNull();
  });
});

describe('chargeFigure: an excluded last rest', () => {
  const nowS = 2_000_000;
  const rest = { volts: 12.40, tempC: 25, ageS: 2 * 86400, tempValid: true, restedS: 15 * 3600, drivenSince: false };
  const WHY = 'inside a data-quality window that excludes resting voltage (clock unreliable)';
  it('control: the same rest, not excluded, is shown as the last rest', () => {
    const f = chargeFigure({ socState: null, reading: null, lastRest: rest, chemistry: Chemistry.Flooded, nowS });
    expect(f.kind).toBe('last-rest');
    expect(f.pct).not.toBeNull();
  });
  it('excluded: no number, the window as the reason, never a figure', () => {
    const f = chargeFigure({ socState: null, reading: null, lastRest: { ...rest, excluded: WHY }, chemistry: Chemistry.Flooded, nowS });
    expect([f.kind, f.pct, f.q.tier, f.q.value]).toEqual(['none', null, 'withheld', null]);
    expect(f.q.reason).toBe(`the last rest is ${WHY}`);
    expect(f.label).toBe('last rest withheld, 2 d ago');
    expect(f.detail).not.toContain(WHY);
  });
  // That an excluded rest never outranks the phone's count (tier 2) is pinned in socCharge.test.ts beside the
  // 2026-10-07 outranking rule it amends.
});

describe('socMethods: an excluded rest gives no percentage on either rested row', () => {
  const base = {
    coulombPct: null, coulombSource: null, restedOcv: 12.40, restedOcvTempC: 25, restedOcvTempValid: true, restedOcvAgeS: 86400,
    liveVolts: null, liveTempC: null, liveTempValid: false, chemistry: Chemistry.Flooded, restedOcvRestedS: 15 * 3600,
  } as const;
  it('control, then excluded', () => {
    const ok = socMethods({ ...base });
    expect(ok.find((m) => m.id === 'ocv')!.value).not.toBeNull();
    expect(ok.find((m) => m.id === 'ocv-cdr-line')!.value).not.toBeNull();
    const ex = socMethods({ ...base, restedOcvExcluded: 'inside a data-quality window that excludes resting voltage (clock unreliable)' });
    const row = ex.find((m) => m.id === 'ocv')!;
    expect([row.value, row.qualified?.tier]).toEqual([null, 'withheld']);
    expect(row.caveat).toBe('Withheld: the reading is inside a data-quality window that excludes resting voltage (clock unreliable), so no charge is computed from it.');
    expect(ex.find((m) => m.id === 'ocv-cdr-line')!.value).toBeNull();
  });
});

describe('looseStarts: the crank screen\'s rule on the Trips tab', () => {
  const c = (over: Record<string, unknown> = {}) => ({ epochS: 1_000_000, vMin: 8.4, iPeak: -820, iAtVmin: -800, flags: CFlag.TEMP_VALID, ...over });
  it('a "Not a start" fault and a capture under 3 V are not starts; an ordinary start is a full measurement', () => {
    expect(looseCrankVerdict(c({ vMin: 11.8, iPeak: -0.4, iAtVmin: 1200 }), [], 'd', false)).toEqual({ start: false, why: NOT_A_START_FAULT_WHY });
    expect(looseCrankVerdict(c({ vMin: 0.002, iPeak: -0.4, iAtVmin: -0.18 }), [], 'd', false).start).toBe(false);
    expect(looseCrankVerdict(c(), [], 'd', false)).toEqual({ start: true, why: null });
  });
  it('a start the R rule refuses says why: no start, a window, marks unread', () => {
    expect(looseCrankVerdict(c({ flags: CFlag.TEMP_VALID | CFlag.NO_START }), [], 'd', false).why).toBe('not a full crank measurement - no start');
    expect(looseCrankVerdict(c(), [ann('GROUND_TEST', 999_000, 1_001_000)], 'd', false).why).toBe('not a full crank measurement - ground test window');
    expect(looseCrankVerdict(c(), [], 'd', true).why).toBe('not a full crank measurement - data-quality marks unread');
  });
  it('the caption claims "full crank measurements" only when every start is one', () => {
    const full = { start: true, why: null };
    const not = { start: true, why: 'not a full crank measurement - no start' };
    expect(looseStartsCaption([full, full])).toMatch(/They are full crank measurements either way\.$/);
    expect(looseStartsCaption([full, not])).toMatch(/1 of them is a full crank measurement; the others say why\.$/);
    expect(looseStartsCaption([not])).toMatch(/None of them is a full crank measurement; each says why\.$/);
  });
});
