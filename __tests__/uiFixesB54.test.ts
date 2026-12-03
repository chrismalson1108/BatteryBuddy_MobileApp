/**
 * B5.4 UI-FIXES: the defects the orchestrator found by opening the merged screens in the iOS Simulator with the
 * real 733a and 7402 data and the cloud switched off (artifacts/ui/REPORT.md), plus items C-E moved from B5.3.
 * This file holds the pure-function tests, the real-data pins and the store-harness test; the rendered screens
 * are in uiFixesB54.screens.test.tsx.
 *
 * ⚠️ LABELS. Every real-data number below is an IN-SAMPLE REGRESSION PIN on the committed fixtures
 * (441d644f733a_20260929_20261020, 441d644f7402_20260925_20261002): it guards against drift and is not accuracy
 * evidence. The universality checks run a synthetic grid (CCA 300-1000, Ah 35-100, flooded / AGM / EFB, -20..60 °C).
 * Every fix only withholds, labels or widens: no guard moves, no tier rises.
 */
import { loadFixture } from '../test-support/backtest/load';
import { headlineEntries, replaySohAtEachCrank } from '../test-support/backtest/replay';
import { CFlag, CHARGING_VOLTS, Chemistry } from '../src/device/contract';
import { currentMeasuredTempC, measuredTempText, TEMP_NOT_MEASURED_TEXT } from '../src/domain/measuredTemp';
import { crankShown, crankTierHint } from '../src/domain/crankShown';
import { crankRRefusal } from '../src/domain/crankRRefusal';
import { meanValidChargingTempC } from '../src/domain/trips';
import { tripAlternatorLow, tripAlternatorWatchV } from '../src/domain/alerts';
import { sohMethods } from '../src/domain/methodsSoh';
import { computeSoh, cdrTempFactor, expectedNewResistance, resistanceAt25C_Cdr } from '../src/domain/sohEstimation';
import {
  boardCountNotShownReason, ccaRangeText, chargeLabelLine, closedParkSpan, coulombRows, factorMark, headlineCcaRange,
  headlineSubset, historyCountAnchors, phoneCountNotStartedReason, reanchorEpochs, restClockFromLog, restLogWindowFromS,
  restOcvExclusion, rowsBackToLastDrive, tempInvalidCause, TEMP_WINDOW_REMEDY, unlocksForTempCause, CLOSED_PARK_LOG_TOLERANCE_S,
} from '../src/domain/vehicleView';
import { socAnchorsFrom, dqWindowWords } from '../src/domain/history';
import { terminalTrend } from '../src/domain/terminalTrend';
import { zeroBoardRefusalText } from '../src/domain/diagnosticsView';
import { isDeliberateSkip, SKIP_NOT_CONFIGURED, SKIP_NO_SESSION } from '../src/lib/cloudSkip';
import { CAP_TEXT, qualify } from '../src/domain/qualifier';
import { withheldCharge } from '../src/domain/socCharge';
import { DQ_KINDS, type DqAnnotation } from '../src/domain/dataQuality';
import { loadStore } from '../test-utils/storeHarness';

const H = 3600;
const ann = (kind: string, from_s: number, to_s: number | null, device_id = 'd'): DqAnnotation => ({
  id: `${device_id}:${kind}:${from_s}`, device_id, kind, from_s, to_s, source: 'owner', detector: null, detector_version: null,
  params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0,
}) as DqAnnotation;

/* ------------------------------------------------------------------ D9, D11: a temperature only when measured */

describe('D9 / D11: a temperature is printed, or called current, only when it is a measurement', () => {
  it('measuredTempText: the value for a measurement, "temperature not measured" for a stuck one, nothing with none', () => {
    expect(measuredTempText(19.625, true)).toBe('20 °C');
    expect(measuredTempText(19.625, false)).toBe(TEMP_NOT_MEASURED_TEXT);
    expect(measuredTempText(19.625, null)).toBe(TEMP_NOT_MEASURED_TEXT);
    expect(measuredTempText(null, true)).toBeNull();
  });

  it('currentMeasuredTempC: only the newest row, only when valid and current (within 20 min)', () => {
    const now = 1_800_000_000;
    const valid = () => true;
    const rows = [{ epoch_s: now - 3 * H, temp_c: 30 }, { epoch_s: now - 5 * 60, temp_c: 22 }];
    expect(currentMeasuredTempC(rows, valid, now)).toBe(22);
    // The Falcon: a log that ended weeks ago is not the current temperature.
    expect(currentMeasuredTempC([{ epoch_s: now - 19 * 86400, temp_c: 30 }], valid, now)).toBeNull();
    // 733a: the newest row is a stuck sensor; the older valid row is NOT walked back to.
    const stuckNewest = (e: number) => e < now - H;
    expect(currentMeasuredTempC(rows, stuckNewest, now)).toBeNull();
    expect(currentMeasuredTempC([], valid, now)).toBeNull();
    expect(currentMeasuredTempC([{ epoch_s: now, temp_c: null }], valid, now)).toBeNull();
    expect(currentMeasuredTempC(rows, () => { throw new Error('x'); }, now)).toBeNull();
  });
});

describe('review round 1 (D9 class): the drive\'s alternator floor uses a measured temperature only', () => {
  const T = 1_800_000_000;
  const rows = Array.from({ length: 60 }, (_, i) => ({ epoch_s: T + i * 10, volts: 13.4, temp_c: 39 as number | null }));
  it('a stuck 39 °C on every charging row: no temperature (the 25 °C floor), never "the floor for 39 °C"', () => {
    expect(meanValidChargingTempC(rows, () => false)).toBeNull();
    // The ungated mean (39 °C) lowered the floor and cleared this drive; with no temperature the drive is flagged.
    const drive = { meanChargingVolts: 13.4, meanChargingAmps: 0, meanChargingOffsetA: null };
    expect(tripAlternatorLow({ ...drive, meanChargingTempC: 39 })).toBe(false);
    expect(tripAlternatorLow({ ...drive, meanChargingTempC: meanValidChargingTempC(rows, () => false) })).toBe(true);
    expect(tripAlternatorWatchV(null)).toBeGreaterThan(tripAlternatorWatchV(39));
  });
  it('the mean of only the valid charging rows; non-charging rows never count', () => {
    const mixed = [...rows.slice(0, 30).map((r) => ({ ...r, temp_c: 30 })), ...rows.slice(30), { epoch_s: T + 900, volts: 12.6, temp_c: 50 }];
    expect(meanValidChargingTempC(mixed, (_e, t) => t === 30)).toBe(30);
    expect(meanValidChargingTempC(mixed, () => true)).toBeCloseTo(34.5, 9);
    expect(meanValidChargingTempC([{ epoch_s: T, volts: 14, temp_c: null }], () => true)).toBeNull();
  });
});

/* ------------------------------------------------------------------ D6: the crank summaries */

describe('D6: what a crank summary may show (crankShown, the crank screen\'s rules)', () => {
  const base = { vRest: 12.6, vMin: 8.4, iPeak: -820, iAtVmin: -800, tempC: 39, flags: CFlag.TEMP_VALID };
  it('a normal start: its temperature, R with its tier (Estimated: unverified shunt), the current with its tier', () => {
    const s = crankShown(base);
    expect(s.tempText).toBe('39 °C');
    expect(s.rOhm).toBeCloseTo(4.2 / 800, 9);
    expect(s.rQ!.tier).toBe('estimated');
    // Chris, 2026-10-22: the crank screens take the shunt at face value - the caveat is hidden (crankShown.SHOW_SHUNT_CAVEAT); the tier itself is unchanged.
    expect(s.currentNote).toBe('');
    expect(crankTierHint(s.rQ)).toBeNull();
    expect(s.currentExcluded).toBe(false);
  });
  it('inside an interleaved window: no temperature (the card printed "39 °C" on the Falcon)', () => {
    expect(crankShown({ ...base, dqKinds: ['INTERLEAVED'] }).tempText).toBe('temperature not a measurement');
    expect(crankShown({ ...base, tempFrozen: true }).tempText).toBe('temperature stuck');
  });
  it('inside the ground test: no R (crank_r excluded) and the current is not a measurement', () => {
    const s = crankShown({ ...base, dqKinds: ['GROUND_TEST'] });
    expect(s.rOhm).toBeNull();
    expect(s.rQ).toBeNull();
    expect(s.rWhy).toBe('ground test window');
    expect(s.currentExcluded).toBe(true);
    expect(s.currentNote).toBe('not a measurement (ground test window)');
  });
  it('review round 1: inside a window that excludes the crank\'s current but not crank_r (INTERLEAVED), no R either', () => {
    // R = dV/dI divides by the current the card calls "not a measurement": one consistent rule (crankRRefusal).
    const s = crankShown({ ...base, dqKinds: ['INTERLEAVED'] });
    expect(s.currentExcluded).toBe(true);
    expect([s.rOhm, s.rQ]).toEqual([null, null]);
    expect(s.rWhy).toBe('current not a measurement (interleaved log streams window)');
    expect(crankRRefusal({ ...base, dqKinds: ['INTERLEAVED'] })).toBe(s.rWhy);
    // Every kind whose policy excludes current withholds R (synthetic: each kind alone).
    for (const k of DQ_KINDS) {
      const ex = crankShown({ ...base, dqKinds: [k] });
      if (ex.currentExcluded) expect([k, ex.rOhm]).toEqual([k, null]);
    }
  });
  it('[real data, in-sample regression pin] the one R rule over the seeded marks: 69 of 733a\'s 95 cranks show R, none of 7402\'s 10', () => {
    // Review round 2: the builder's report said 70 on 733a, the count before the current-window rule withheld #4.
    // KNOWN_ANNOTATIONS as seeded on a fresh install, each crank's covering kinds by dqKindsAt (the replay's rule).
    const { KNOWN_ANNOTATIONS, knownAnnotationRow } = require('../src/domain/dataQuality');
    const { dqKindsAt } = require('../src/domain/sohEstimation');
    const anns = KNOWN_ANNOTATIONS.map((a: any) => knownAnnotationRow(a, 1_800_000_000));
    const run = (name: string) => {
      const fx = loadFixture(name);
      return fx.cranks.map((c) => {
        const cc = { ...c, dqKinds: dqKindsAt(anns, fx.header.device, c.epochS) };
        return { seq: c.seq, why: crankRRefusal(cc), shown: crankShown(cc).rOhm != null };
      });
    };
    const a = run('441d644f733a_20260929_20261020');
    expect([a.length, a.filter((r) => r.shown).length]).toEqual([95, 69]);
    const seqs = (re: RegExp) => a.filter((r) => r.why != null && re.test(r.why)).map((r) => r.seq);
    expect(seqs(/^rest uncertain$/)).toEqual([2, 6, 16, 39, 41, 43, 52, 67, 76]);
    expect(seqs(/^current not a measurement/)).toEqual([4]);
    expect(seqs(/^not a start$/)).toEqual([79, 80, 81, 82, 83, 84]);
    expect(seqs(/^ground test window$/)).toEqual([85, 86, 87, 88, 89, 90, 91, 92, 93, 94]);
    // Every crank the rule passes shows R, and none it refuses does.
    expect(a.every((r) => r.shown === (r.why == null))).toBe(true);
    const f = run('441d644f7402_20260925_20261002');
    expect([f.length, f.filter((r) => r.shown).length]).toEqual([10, 0]);
  });
  it('no R from a condemned, clipped, not-a-start or unmarked start', () => {
    expect(crankShown({ ...base, flags: base.flags | CFlag.NO_START }).rWhy).toBe('no start');
    expect(crankShown({ ...base, flags: base.flags | CFlag.REST_UNCERTAIN }).rWhy).toBe('rest uncertain');
    expect(crankShown({ ...base, flags: base.flags | CFlag.CURRENT_CLIPPED }).rWhy).toBe('current clipped');
    expect(crankShown({ ...base, flags: base.flags | CFlag.CURRENT_CLIPPED }).currentNote).toBe('clipped - a lower bound');
    expect(crankShown({ ...base, iAtVmin: 300 }).rOhm).toBeNull();
    const m = crankShown(base, { marksFailed: true });
    expect([m.rOhm, m.tempText, m.currentExcluded]).toEqual([null, null, true]);
  });
});

/* ------------------------------------------------------------------ D2: the SoH methods panel */

describe('D2: every number in the SoH methods panel carries its Qualified, or is withheld with its reason', () => {
  const crank = { vRest: 12.6, vMin: 8.4, iPeak: -900, iAtVmin: -800, rInt: 0.0053, tempC: 30 };
  const by = (rs: ReturnType<typeof sohMethods>, id: string) => rs.find((r) => r.id === id)!;
  const base = { r0At25: null, ratedCca: 640, measuredCca: 1007, chemistry: Chemistry.Flooded, ratedCcaSource: 'label' as const, ratedAh: 50, deviceId: '441d644f733a' };

  it('the board\'s dV/dI carries R\'s qualifier (Estimated: the shunt is unverified), as on the crank screen', () => {
    const q = by(sohMethods({ crank, ...base }), 'board-rint').qualified!;
    expect([q.quantity, q.tier]).toEqual(['r_mohm', 'estimated']);
    expect(q.value).toBeCloseTo(5.3, 9);
    expect(q.reason).toBe('the shunt value has not been checked against a reference');
  });
  it('the monitor\'s "current to reach 7.2 V" is withheld with its reason, never a bare 100.0 %', () => {
    const r = by(sohMethods({ crank, ...base }), 'cca-device');
    expect(r.value).toBe(100);   // the arithmetic is unchanged; the display withholds it
    expect([r.qualified!.tier, r.qualified!.value]).toEqual(['withheld', null]);
    expect(r.qualified!.reason).toMatch(/not a CCA/);
  });
  it('cca-ratio, the primary row and the CDR-slide row carry the headline\'s own reference terms from this one start', () => {
    const rs = sohMethods({ crank, ...base });
    for (const id of ['cca-ratio', 'r0-endpoint', 'r0-cdr-slide']) {
      const r = by(rs, id);
      expect([id, r.qualified!.quantity]).toEqual([id, 'health_pct']);
      // E8 (firmware 0.40.0): on this 83 %-ratio crank the linear primary (50.8 %) and slide rows are now past
      // the Rough bar on the rated basis and withheld (value null); the implied-CCA ratio row stays Rough.
      if (r.qualified!.tier === 'withheld') expect(r.qualified!.value).toBeNull();
      else expect(r.qualified!.value).toBeCloseTo(r.value!, 9);
      expect(r.qualified!.caps).toEqual(expect.arrayContaining(['rated-basis', 'single-observation', 'unverified-shunt']));
      expect(r.qualified!.terms.map((t) => t.id)).toEqual(expect.arrayContaining(['derate', 'temp-curve', 'r-repeat', 'r25-condition']));
      expect(r.qualified!.terms.map((t) => t.id)).not.toContain('soh-precision');
      expect(['rough', 'withheld']).toContain(r.qualified!.tier);   // single-observation caps it at Rough
    }
  });
  it('a cold start carries the cold-curve width; a baseline-basis row has no derate term', () => {
    const cold = by(sohMethods({ crank: { ...crank, tempC: 5 }, ...base }), 'r0-endpoint').qualified!;
    expect(cold.terms.map((t) => t.id)).toContain('cold-curve');
    const own = by(sohMethods({ crank, ...base, baselineResistance: 0.0045 }), 'r0-endpoint').qualified!;
    expect(own.terms.map((t) => t.id)).not.toContain('derate');
    expect(own.caps).not.toContain('rated-basis');
  });
  it('review rounds 1-2 (D14): the rejected Arrhenius row stays visible on its OWN band; the superseded SAE row is withheld', () => {
    // RE-PINNED (B5.4 review round 2). Round 1 pinned it "Rough" on the primary row's terms - the CDR curve's
    // temp-curve (2.4 %), r25-condition (2.36 %) and cold-curve width - a band that is not Arrhenius's (13.7 %
    // scatter), so the qualifier was wider than the data support. It still stays visible (D14): either Rough on
    // its own terms, or untiered and "not used" when those terms put it past the Rough bar.
    const rs = sohMethods({ crank, ...base });
    const a = by(rs, 'r0-endpoint-arrhenius');
    expect(a.value).not.toBeNull();
    const ids = a.qualified!.terms.map((t) => t.id);
    expect(ids).toEqual(expect.arrayContaining(['arrhenius-scatter', 'r-repeat', 'derate']));
    for (const cdrOnly of ['temp-curve', 'r25-condition', 'cold-curve']) expect([cdrOnly, ids.includes(cdrOnly as never)]).toEqual([cdrOnly, false]);
    const sc = a.qualified!.terms.find((t) => t.id === 'arrhenius-scatter')!;
    // E8: rho x 13.7 % points on the linear scale, rho = 2 - v (0.137 x v under the D3 ratio).
    expect(sc.kind).toBe('sigma');
    expect(sc.lo).toBeCloseTo(0.137 * (2 - a.value! / 100) * 100, 9);
    expect(sc.hi).toBeCloseTo(sc.lo, 9);
    // On this 5.25 mΩ, 30 °C crank (about 83 % health) its own band is past the Rough bar: untiered, not used.
    expect([a.qualified!.tier, a.qualified!.value]).toEqual(['withheld', null]);
    expect(a.qualified!.reason).toMatch(/^rejected by this battery's data \(D14\), shown for comparison and not used: with its own crank-to-crank scatter \(13\.7 %\)/);
    expect(a.comparisonOnly).toBe(a.qualified!.reason);
    expect(a.qualified!.reason).not.toMatch(/temperature panel sets the two curves side by side/);
    expect(by(rs, 'r0-sae-endpoint').qualified!.reason).toMatch(/superseded by decision D3/);
    // Never better than Rough, cold or warm; a Rough one always overlaps the CDR row's range; withheld (not
    // clamped) above 100 %, and then never shown for comparison.
    for (const health of [0.4, 0.5, 0.64, 0.8, 0.95]) for (const tC of [-20, 0, 21, 40, 60]) {
      const r = (expectedNewResistance(640) * (2 - health)) * cdrTempFactor(tC);   // E8: linear health
      const c = { vRest: 12.6, vMin: 12.6 - 600 * r, iPeak: -650, iAtVmin: -600, rInt: r, tempC: tC };
      const rows = sohMethods({ crank: c, ...base });
      const q = by(rows, 'r0-endpoint-arrhenius').qualified;
      const p = by(rows, 'r0-endpoint').qualified;
      if (!q) continue;
      expect(['rough', 'withheld']).toContain(q.tier);
      if (q.tier === 'rough' && p && p.tier !== 'withheld') expect([health, tC, q.lo! <= p.hi! && p.lo! <= q.hi!]).toEqual([health, tC, true]);
      if (by(rows, 'r0-endpoint-arrhenius').comparisonOnly) expect(q.reason).toBe(by(rows, 'r0-endpoint-arrhenius').comparisonOnly);
      if (/above 100 %/.test(q.reason)) expect(by(rows, 'r0-endpoint-arrhenius').comparisonOnly).toBeUndefined();
    }
  });
  // RE-PINNED (OPEN_WORK.md E8): was a rated-basis ratio of 0.4. On the linear scale its own 13.7 % scatter is
  // rho x 13.7 points (22 at 60 %), so with the derate no rated-basis Arrhenius figure is inside the Rough bar;
  // on its own commissioning baseline at as-new resistance (rho 1, 25 °C, no derate) it still is.
  it('review round 2: an Arrhenius figure inside the Rough bar on its own terms is Rough, its reason led by D14', () => {
    const r = expectedNewResistance(640) * cdrTempFactor(25);
    const a = by(sohMethods({ crank: { vRest: 12.6, vMin: 12.6 - 600 * r, iPeak: -650, iAtVmin: -600, rInt: r, tempC: 25 }, ...base, baselineResistance: expectedNewResistance(640) }), 'r0-endpoint-arrhenius');
    expect(a.qualified!.tier).toBe('rough');
    expect(a.comparisonOnly).toBeUndefined();
    expect(a.qualified!.reason).toMatch(/^rejected by this battery's data \(D14\), shown for comparison; /);
    expect(a.qualified!.terms.map((t) => t.id)).toContain('arrhenius-scatter');
  });
  it('review round 1: a start whose R the crank screen withholds has every resistance row withheld here too, with the card\'s reason', () => {
    const cases: [string, Record<string, unknown>, { marksFailed?: boolean }, string][] = [
      ['NO_START', { flags: CFlag.TEMP_VALID | CFlag.NO_START }, {}, 'this start\'s resistance is not a measurement (no start)'],
      ['REST_UNCERTAIN', { flags: CFlag.TEMP_VALID | CFlag.REST_UNCERTAIN }, {}, 'this start\'s resistance is not a measurement (rest uncertain)'],
      ['CURRENT_CLIPPED', { flags: CFlag.TEMP_VALID | CFlag.CURRENT_CLIPPED }, {}, 'this start\'s resistance is not a measurement (current clipped)'],
      ['INTERLEAVED', { dqKinds: ['INTERLEAVED'] }, {}, 'this start\'s resistance is not a measurement (current not a measurement (interleaved log streams window))'],
      ['marks unread', {}, { marksFailed: true }, 'this start\'s resistance is not a measurement (data-quality marks unread)'],
    ];
    for (const [name, over, o, why] of cases) {
      const rs = sohMethods({ crank: { ...crank, ...over }, ...base, ...o });
      for (const id of ['r0-endpoint', 'r0-endpoint-arrhenius', 'r0-cdr-slide', 'cca-ratio', 'board-rint']) {
        const r = by(rs, id);
        if (r.value == null) continue;   // INTERLEAVED voids the temperature too, so the normalised rows have no value
        expect([name, id, r.qualified!.tier, r.qualified!.reason]).toEqual([name, id, 'withheld', why]);
      }
      // The board's dV/dI always has a value here: it is the row the rendered NO_START case showed "Estimated".
      expect([name, by(rs, 'board-rint').qualified!.tier]).toEqual([name, 'withheld']);
    }
    // A sound start keeps its tiers (the control).
    expect(by(sohMethods({ crank: { ...crank, flags: CFlag.TEMP_VALID }, ...base }), 'board-rint').qualified!.tier).toBe('estimated');
  });
  it('a ground-test start: every resistance row withheld with the window, the board\'s too', () => {
    const rs = sohMethods({ crank: { ...crank, dqKinds: ['GROUND_TEST'] }, ...base });
    for (const id of ['r0-endpoint', 'r0-cdr-slide', 'cca-ratio', 'board-rint']) {
      expect([id, by(rs, id).qualified!.tier]).toEqual([id, 'withheld']);
      expect(by(rs, id).qualified!.reason).toBe('this start falls in a window excluded for crank resistance (ground test)');
    }
  });
  it('above 100 % of the reference: withheld and said, never clamped', () => {
    const strong = { ...crank, vMin: 12.6 - 800 * 0.0025, rInt: 0.0025 };
    const r = by(sohMethods({ crank: strong, ...base }), 'r0-endpoint');
    expect(r.value!).toBeGreaterThan(100);
    expect(r.qualified!.tier).toBe('withheld');
    expect(r.qualified!.reason).toMatch(/above 100 % of the reference/);
  });
  it('universality: on a synthetic grid every row with a number has a Qualified, and none is better than Rough', () => {
    const rank = ['confirmed', 'good', 'estimated', 'rough', 'withheld'];
    for (const cca of [300, 450, 640, 800, 1000]) for (const ah of [35, 60, 100]) for (const chem of [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB]) {
      for (const tC of [-20, 0, 21, 40, 60]) for (const health of [0.5, 0.8, 0.95]) {
        const r25 = expectedNewResistance(cca) / health;
        const r = r25 * cdrTempFactor(tC);
        const c = { vRest: 12.6, vMin: 12.6 - 600 * r, iPeak: -650, iAtVmin: -600, rInt: r, tempC: tC };
        const rows = sohMethods({ crank: c, r0At25: null, ratedCca: cca, measuredCca: 1.6 * cca, chemistry: chem, ratedAh: ah, ratedCcaSource: 'label', deviceId: 'synthetic' });
        for (const m of rows) {
          if (m.value == null || ['soh-change'].includes(m.id)) continue;
          expect([cca, ah, chem, tC, health, m.id, m.qualified != null]).toEqual([cca, ah, chem, tC, health, m.id, true]);
          if (m.qualified!.quantity === 'health_pct') expect(rank.indexOf(m.qualified!.tier)).toBeGreaterThanOrEqual(rank.indexOf('rough'));
        }
      }
    }
  });
});

describe('D2 (the same rule on the temperature panel): every mΩ carries R\'s qualifier; Arrhenius on its own scatter', () => {
  const { tempMethods } = require('../src/domain/methodsSoh');
  const by = (rs: any[], id: string) => rs.find((r) => r.id === id)!;
  it('warm: CDR and as-measured Estimated; cold: the CDR row carries the cold-curve width; the lag Rough', () => {
    const warm = tempMethods({ r0Raw: 0.0062, tempC: 38, lagTempC: 32 });
    expect([by(warm, 'temp-cdr').qualified.tier, by(warm, 'temp-none').qualified.tier, by(warm, 'temp-lag3h').qualified.tier]).toEqual(['estimated', 'estimated', 'rough']);
    // RE-PINNED (B5.4 review round 2, D14): visible for comparison, but on its own 13.7 % scatter, which is past
    // the Rough bar: no tier, "not used". Round 1 pinned "Rough" on R's 2.36 % condition term.
    expect(by(warm, 'temp-arrhenius').value).not.toBeNull();
    expect(by(warm, 'temp-arrhenius').qualified.tier).toBe('withheld');
    expect(by(warm, 'temp-arrhenius').qualified.reason).toMatch(/^rejected by this battery's data \(D14\), shown for comparison and not used/);
    expect(by(warm, 'temp-arrhenius').comparisonOnly).toBe(by(warm, 'temp-arrhenius').qualified.reason);
    expect(by(warm, 'temp-arrhenius').qualified.caps).toContain('outside-validated-domain');
    const cold = tempMethods({ r0Raw: 0.0062, tempC: 5 });
    expect(by(cold, 'temp-cdr').qualified.terms.map((t: any) => t.id)).toContain('cold-curve');
    expect(by(cold, 'temp-cdr').qualified.value).toBeCloseTo(by(cold, 'temp-cdr').value, 9);
    expect(tempMethods({ r0Raw: 0.0062, tempC: null }).every((r: any) => r.value != null || r.qualified == null)).toBe(true);
  });
  it('review round 2: the Arrhenius mΩ carries the 13.7 % term, never R\'s condition or the CDR cold curve, and is never a Rough range disjoint from the CDR row', () => {
    // The reviewer's probe: 5.5 mΩ at 40 °C read "Arrhenius 6.63-7.37 Rough" beside "CDR 5.32-5.92 Estimated".
    for (const tC of [10, 25, 40]) {
      const rs = tempMethods({ r0Raw: 0.0055, tempC: tC });
      const a = by(rs, 'temp-arrhenius');
      const c = by(rs, 'temp-cdr');
      const ids = a.qualified.terms.map((t: any) => t.id);
      expect([tC, ids]).toEqual([tC, ['r-repeat', 'arrhenius-scatter']]);
      expect(a.qualified.terms[1].lo).toBeCloseTo(0.137 * a.value, 12);
      expect([tC, a.qualified.tier, a.qualified.lo, a.qualified.hi]).toEqual([tC, 'withheld', null, null]);
      expect(a.comparisonOnly).toMatch(/13\.7 %/);
      if (a.qualified.tier !== 'withheld') expect(a.qualified.lo <= c.qualified.hi && c.qualified.lo <= a.qualified.hi).toBe(true);
    }
    expect(by(tempMethods({ r0Raw: 0.0055, tempC: 40 }), 'temp-arrhenius').value).toBeCloseTo(7.0, 2);
    // A refused resistance is withheld outright, never shown for comparison.
    const ref = by(tempMethods({ r0Raw: 0.0055, tempC: 40, rRefused: 'no start' }), 'temp-arrhenius');
    expect([ref.qualified.tier, ref.comparisonOnly]).toEqual(['withheld', undefined]);
  });
  it('review round 1: a refused resistance (ground test, no start, ...) withholds every mΩ row with the reason', () => {
    const rs = tempMethods({ r0Raw: 0.0062, tempC: 38, lagTempC: 32, rRefused: 'ground test window' });
    for (const r of rs) {
      expect([r.id, r.qualified.tier, r.qualified.reason]).toEqual([r.id, 'withheld', 'this start\'s resistance is not a measurement (ground test window)']);
    }
    // No refusal: the control keeps its tiers.
    expect(by(tempMethods({ r0Raw: 0.0062, tempC: 38, rRefused: null }), 'temp-cdr').qualified.tier).toBe('estimated');
  });
});

/* ------------------------------------------------------------------ D5: "Why N %" factors */

describe('D5: a factor whose own text reports a failure never renders "ok"', () => {
  it('factorMark: impact, then check / context, and ok only for nothing wrong', () => {
    expect(factorMark({ impact: -0.36 })).toEqual({ text: '-36%', tone: 'watch' });
    expect(factorMark({ impact: 0, state: 'warn' })).toEqual({ text: 'check', tone: 'watch' });
    expect(factorMark({ impact: 0, state: 'context' })).toEqual({ text: 'context', tone: 'neutral' });
    expect(factorMark({ impact: 0 })).toEqual({ text: 'ok', tone: 'good' });
  });
  // E46 D1: the factor is judged on isWeakCrank's sustained voltage (crankVerdictOf), not on vMin, which is 7.65 V in
  // both cases below - every healthy car's inrush dips under the floor (crankQuality.ts). D5's subject, the mark beside a
  // reported failure, is unchanged; only the failure is now a sustained one.
  it('computeSoh marks the cranking voltage below the 9.6 V floor as a warning, above it as nothing wrong', () => {
    const mk = (vMin: number) => Array.from({ length: 10 }, (_, i) => {
      const r = (expectedNewResistance(640) / 0.64) * cdrTempFactor(30);
      return {
        seq: 10 - i, uptimeMs: 0, epochS: 1_790_000_000 + (10 - i) * 86400, vRest: 12.6, vMin, iPeak: -800, iAtVmin: -(12.6 - vMin) / r,
        durationMs: 600, rInt: r, ccaEst: 0, tempC: 30, sampleCount: 0, flags: 0x04, bucketMs: null, prePoints: 0, vMax: null, iMax: null,
        tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null, restClass: 'rested' as const, captureRev: 3,
      };
    });
    const low = computeSoh({ cranks: mk(7.65), ratedCca: 640, chemistry: Chemistry.Flooded, now: 1_790_000_000 + 12 * 86400,
      crankVerdictOf: () => ({ weak: true, sustained: 9.2 }) });
    const f = low.factors.find((x) => x.label === 'Cranking voltage')!;
    expect(f.value).toMatch(/below the 9\.6 V floor/);
    expect(factorMark(f).text).toBe('check');
    const ok = computeSoh({ cranks: mk(7.65), ratedCca: 640, chemistry: Chemistry.Flooded, now: 1_790_000_000 + 12 * 86400,
      crankVerdictOf: () => ({ weak: false, sustained: 10.1 }) });
    expect(factorMark(ok.factors.find((x) => x.label === 'Cranking voltage')!).text).toBe('ok');
  });
});

/* ------------------------------------------------------------------ D1/D3: the coulomb row's reason */

describe('D1 / D3: the coulomb row gives the true reason, and keeps both counts and the isLive gates', () => {
  const q = withheldCharge('x');
  const charge = { source: undefined, q, boardRefused: undefined };
  it('the board logged a count, this firmware does not report its anchor: the monitor\'s row says so, the phone\'s says why it has none', () => {
    const r = coulombRows({ boardPanelSoc: null, phoneCountRow: null, charge, boardIn: null, boardLogged: true, restTempValid: false, firmware: '0.33.0' });
    expect([r.coulombPct, r.coulombSource]).toEqual([null, 'device']);
    expect(r.coulombQualified!.reason).toBe(boardCountNotShownReason(null, undefined, '0.33.0'));
    expect(r.coulombQualified!.reason).toMatch(/firmware does not report how its logged count was anchored/);
    expect(r.phoneCount!.pct).toBeNull();
    expect(r.phoneCount!.qualified.reason).toBe(phoneCountNotStartedReason(false));
    expect(r.phoneCount!.qualified.reason).toMatch(/at a temperature that was not measured/);
    expect(JSON.stringify(r)).not.toMatch(/has not rested long enough/);
  });
  it('review round 1: with no board read in hand, the firmware is blamed only when it is KNOWN to be older than 0.34.0', () => {
    for (const fw of ['0.34.0', '0.35.2', null, undefined, 'garbage']) {
      const r = coulombRows({ boardPanelSoc: null, phoneCountRow: null, charge, boardIn: null, boardLogged: true, restTempValid: null, firmware: fw });
      expect([fw, r.coulombQualified!.reason]).toEqual([fw, 'no anchor information has been read from this monitor yet, so its logged count cannot be banded']);
    }
    for (const fw of ['0.33.0', '0.25.0', '0.22.0']) {
      expect(boardCountNotShownReason(null, undefined, fw)).toMatch(/firmware does not report how its logged count was anchored.*0\.34\.0 or newer/);
    }
  });
  it('a 0.34.0+ board refused as the headline: its own refusal; no board count at all: the phone\'s reason, unlabelled', () => {
    const refused = coulombRows({ boardPanelSoc: null, phoneCountRow: null, charge: { ...charge, boardRefused: 'its anchor is too old' }, boardIn: { soc: 0.8 }, boardLogged: true, restTempValid: true });
    expect(refused.coulombQualified!.reason).toBe('the monitor\'s logged count has no band here (its anchor is too old)');
    const none = coulombRows({ boardPanelSoc: null, phoneCountRow: null, charge, boardIn: null, boardLogged: false, restTempValid: null });
    expect([none.coulombSource, none.coulombPct, none.phoneCount]).toEqual([null, null, null]);
    expect(none.coulombQualified!.reason).toBe(phoneCountNotStartedReason(null));
  });
  it('the shown counts are exactly as before (B3.2): live board count with its gate, the phone count when it exists', () => {
    const live = coulombRows({ boardPanelSoc: 0.81, phoneCountRow: null, charge: { ...charge, source: 'board', q: qualify('charge_pct', 81, [], []) }, boardIn: null, boardLogged: true, restTempValid: null });
    expect([live.coulombPct, live.coulombSource, live.phoneCount]).toEqual([81, 'device', null]);
    const phone = { pct: 70, qualified: qualify('charge_pct', 70, [], []) };
    const p = coulombRows({ boardPanelSoc: null, phoneCountRow: phone, charge, boardIn: null, boardLogged: true, restTempValid: null });
    expect([p.coulombPct, p.coulombSource, p.coulombQualified]).toEqual([70, 'app', phone.qualified]);
  });
});

/* ------------------------------------------------------------------ D7: a closed park placed */

describe('D7: a closed park is placed when the reads or the log prove where it lies', () => {
  const T = 1_800_000_000;
  const L = 17.5 * H;
  const drive = (from: number, to: number) => Array.from({ length: Math.floor((to - from) / 60) + 1 }, (_, i) => ({ epoch_s: from + i * 60, volts: 14.1 }));
  const quiet = (from: number, to: number) => Array.from({ length: Math.floor((to - from) / 600) }, (_, i) => ({ epoch_s: from + 300 + i * 600, volts: 12.6 }));
  const end = T - 3600;
  const log = [...drive(end - L - 1800, end - L), ...quiet(end - L, end), ...drive(end, end + 1200)];
  const est = { read_at: end + 600, park_open: 0, park_seconds: L, park_as: -12000 };
  it('by the log: from the newest engine start back the board\'s park length, when the quiet stretch matches', () => {
    const sp = closedParkSpan(est, [est], log, CHARGING_VOLTS)!;
    expect(sp.toS).toBe(end);
    expect(sp.fromS).toBe(end - L);
  });
  it('refused when the log contradicts it (an engine row inside, a stretch of another length, no log)', () => {
    expect(closedParkSpan(est, [est], [...log, { epoch_s: end - 5 * H, volts: 14.2 }], CHARGING_VOLTS)).toBeNull();
    expect(closedParkSpan({ ...est, park_seconds: L - 2 * H }, [], log, CHARGING_VOLTS)).toBeNull();
    expect(closedParkSpan(est, [est], null, CHARGING_VOLTS)).toBeNull();
    expect(closedParkSpan(est, [est], quiet(end - L, end), CHARGING_VOLTS)).toBeNull();
    expect(closedParkSpan({ ...est, park_open: 1 }, [est], log, CHARGING_VOLTS)).toBeNull();
  });
  it('by the reads: the newest read that saw the same park open dates its start', () => {
    const open = { read_at: end - 2 * H, park_open: 1, park_seconds: L - 2 * H, park_as: -10000 };
    // A log of the quiet stretch only (no drive at its end, so the log route cannot place it): the reads do.
    const quietOnly = quiet(end - L, end + 600);
    expect(closedParkSpan(est, [open, est], quietOnly, CHARGING_VOLTS)).toEqual({ fromS: end - L, toS: end });
    // A park that shrank, or a closed read of another park between them, is not the same park.
    expect(closedParkSpan(est, [{ ...open, park_seconds: L + H }, est], quietOnly, CHARGING_VOLTS)).toBeNull();
    expect(closedParkSpan(est, [open, { read_at: end, park_open: 0, park_seconds: H, park_as: -1 }, est], quietOnly, CHARGING_VOLTS)).toBeNull();
    expect(closedParkSpan(est, [{ ...open, park_as: -20000 }, est], quietOnly, CHARGING_VOLTS)).toBeNull();
  });
  it('review round 1: the reads place a park only where the log reaches the whole span (no vacuous "no engine row")', () => {
    const open = { read_at: end - 2 * H, park_open: 1, park_seconds: L - 2 * H, park_as: -10000 };
    // No log at all, and a log that begins 3 h after the park did: refused, the refusing side.
    expect(closedParkSpan(est, [open, est])).toBeNull();
    expect(closedParkSpan(est, [open, est], quiet(end - L + 3 * H, end + 600), CHARGING_VOLTS)).toBeNull();
    // ... and one that stops 3 h before the park ended.
    expect(closedParkSpan(est, [open, est], quiet(end - L, end - 3 * H), CHARGING_VOLTS)).toBeNull();
    // Within the tolerance (the first row 5 min in): placed.
    expect(closedParkSpan(est, [open, est], quiet(end - L, end + 600), CHARGING_VOLTS)).toEqual({ fromS: end - L, toS: end });
  });
  it('review round 2: the log route refuses when the newest logged run is not the run the read was taken in', () => {
    // Two commute parks of the same length. The read is taken during drive C, before any of C's rows reached the
    // log, so the newest logged run is drive B and the quiet stretch before B matches the board's length too.
    const b0 = end;
    const commute = [...drive(b0 - L - 1800, b0 - L), ...quiet(b0 - L, b0), ...drive(b0, b0 + 1200)];
    const afterB = quiet(b0 + 1200, b0 + 1200 + L);
    const read = { read_at: b0 + 1200 + L + 60, park_open: 0, park_seconds: L, park_as: -12000 };
    // A logged quiet stretch after B, up to the read: a park was open again, so B did not close this one.
    expect(closedParkSpan(read, [read], [...commute, ...afterB], CHARGING_VOLTS)).toBeNull();
    // No log after B at all, and the read hours later: the log does not reach the run the read was taken in.
    expect(closedParkSpan(read, [read], commute, CHARGING_VOLTS)).toBeNull();
    // Within the tolerance of B's end, but a quiet row logged between: a 100 s park opened after B and closed
    // when C (unlogged) started. B did not close it; without the rule it lands on [B start - 100 s, B start].
    const e = b0 + 1200;
    const short = { read_at: e + 500, park_open: 0, park_seconds: 100, park_as: -5 };
    const noPrev = [...quiet(b0 - 2 * H, b0), ...drive(b0, e)];
    expect(closedParkSpan(short, [short], [...noPrev, { epoch_s: e + 300, volts: 12.6 }], CHARGING_VOLTS)).toBeNull();
    // Control for that case: no quiet row logged after B, so B is the run the read was taken in.
    expect(closedParkSpan(short, [short], noPrev, CHARGING_VOLTS)).toEqual({ fromS: b0 - 100, toS: b0 });
    // Control: the same log with drive C logged up to the read places the park between B and C.
    const withC = [...commute, ...afterB, ...drive(b0 + 1200 + L, b0 + 1200 + L + 600)];
    expect(closedParkSpan(read, [read], withC, CHARGING_VOLTS)).toEqual({ fromS: b0 + 1200, toS: b0 + 1200 + L });
    // A read up to CLOSED_PARK_LOG_TOLERANCE_S after the run's last logged row (733a's worst is 240 s) still places.
    expect(closedParkSpan({ ...est, read_at: end + 1200 + 590 }, [], log, CHARGING_VOLTS)).toEqual({ fromS: end - L, toS: end });
  });
  it('[real data, in-sample regression pin] 733a\'s newest read (17.48 h, closed) is placed by the log; the open-read route cannot place it', () => {
    const fx = loadFixture('441d644f733a_20260929_20261020');
    const reads = fx.estimator.map((r: any) => ({ read_at: r.read_at, park_open: r.park_open == null ? null : (r.park_open ? 1 : 0), park_seconds: r.park_seconds, park_as: r.park_as }));
    const newest = [...reads].sort((a, b) => b.read_at - a.read_at)[0];
    expect([newest.park_open, Math.round(newest.park_seconds / 36) / 100]).toEqual([0, 17.48]);
    const logRows = fx.samples.map((s) => ({ epoch_s: s.epoch_s, volts: s.volts as number }));
    expect(closedParkSpan(newest, reads)).toBeNull();
    const sp = closedParkSpan(newest, reads, logRows, CHARGING_VOLTS)!;
    expect(new Date(sp.fromS * 1000).toISOString()).toBe('2026-10-20T00:41:31.000Z');
    expect(new Date(sp.toS * 1000).toISOString()).toBe('2026-10-20T18:10:06.000Z');
    // It overlaps the provisional GROUND_TEST window [10-18 02:50, 10-20 05:00), so parkedDraw now says THAT.
    const closed = reads.filter((r) => r.park_open === 0 && r.park_seconds > 0);
    expect([closed.length, closed.filter((r) => closedParkSpan(r, reads, logRows, CHARGING_VOLTS) != null).length]).toEqual([314, 294]);
    expect(CLOSED_PARK_LOG_TOLERANCE_S).toBe(600);
  });
});

/* ------------------------------------------------------------------ D4: the resting card's window */

describe('D4: the resting card\'s day ends at the newest stored sample', () => {
  const now = 1_800_000_000;
  it('a last sample 23 h old: the window is the day before IT, not the last hour of the log', () => {
    expect(restLogWindowFromS(now - 23 * H, now)).toBe(now - 47 * H);
    expect(restLogWindowFromS(null, now)).toBe(now - 24 * H);
    expect(restLogWindowFromS(now + 300, now)).toBe(now - 24 * H);   // never after now
  });
  it('a rest longer than the window reaches back to the drive before it', () => {
    const older = [{ epoch_s: 1, volts: 12.6 }, { epoch_s: 2, volts: 14.1 }, { epoch_s: 3, volts: 12.7 }];
    expect(rowsBackToLastDrive(older, [{ epoch_s: 10, volts: 12.6 }], CHARGING_VOLTS)).toEqual(older.slice(1));
    expect(rowsBackToLastDrive(older, [{ epoch_s: 10, volts: 14.2 }], CHARGING_VOLTS)).toEqual([]);
    expect(rowsBackToLastDrive([{ epoch_s: 1, volts: 12.6 }], [{ epoch_s: 10, volts: 12.6 }], CHARGING_VOLTS)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ D8: the terminal-voltage chart */

describe('D8: the hourly terminal-voltage series includes the last 14 days', () => {
  const now = 1_800_000_000;
  const hour = (t: number) => Math.floor(t / H) * H;
  it('rollups for the hours they cover, raw whole hours for the rest, with the rollup\'s row rules', () => {
    const roll = [{ hour_s: hour(now - 20 * 86400), v_avg: 12.5, v_min: 12.4, v_max: 12.6 }];
    const raw = [
      { epoch_s: hour(now - 3 * 86400) + 60, volts: 12.6 }, { epoch_s: hour(now - 3 * 86400) + 120, volts: 12.8 },
      { epoch_s: hour(now - 3 * 86400) + 180, volts: 5.0 },                  // under MIN_PLAUSIBLE_VOLTS
      { epoch_s: hour(now - 2 * 86400) + 60, volts: 13.0 },                  // under an INTERLEAVED window
      { epoch_s: hour(now) + 10, volts: 12.7 },                              // the hour in progress
    ];
    const t = terminalTrend(roll, raw, { nowS: now, sinceS: now - 30 * 86400, annotations: [ann('INTERLEAVED', hour(now - 2 * 86400), hour(now - 2 * 86400) + H)], deviceId: 'd' });
    expect(t.map((x) => [x.t, x.v, !!x.fromRaw])).toEqual([[roll[0].hour_s, 12.5, false], [hour(now - 3 * 86400), 12.7, true]]);
    expect([t[1].lo, t[1].hi]).toEqual([12.6, 12.8]);
  });
  it('[real data, in-sample regression pin] 733a: 519 whole hours from the raw log alone, ending at its last hour', () => {
    const fx = loadFixture('441d644f733a_20260929_20261020');
    const anns = fx.annotations.map((a, i) => ({ ...ann(a.kind, a.from_s, a.to_s, fx.header.device), id: `fx:${i}` }));
    const tt = terminalTrend([], fx.samples.map((s) => ({ epoch_s: s.epoch_s, volts: s.volts as number })), { nowS: fx.header.period.to_s, sinceS: 0, annotations: anns, deviceId: fx.header.device });
    expect([tt.length, new Date(tt[tt.length - 1].t * 1000).toISOString()]).toEqual([519, '2026-10-20T17:00:00.000Z']);
  });
});

/* ------------------------------------------------------------------ C.2 item 3: the history anchors' span */

describe('C.2 item 3 (moved from B5.3, D): the history chart\'s ocv check spans what the card and the export span', () => {
  const T0 = 1_800_000_000;
  const a = [{ epochS: T0, kind: 'rested12h' as const, volts: 12.62, tempC: 20, tempValid: true, parkedS: 3900, source: 'reading' as const }];
  it('a window over the rest behind the reading but not its last 65 minutes: a break with the log\'s clock, banding without', () => {
    const w = [ann('MULTISTREAM_WINDOW', T0 - 5 * H, T0 - 4 * H)];
    expect(historyCountAnchors(a, [T0], { annotations: w, deviceId: 'd' })[0].volts).toBe(12.62);
    const clock = restClockFromLog([{ epoch_s: T0 - 8 * H, volts: 14.1 }, { epoch_s: T0 - 7 * H, volts: 12.7 }, { epoch_s: T0, volts: 12.62 }], CHARGING_VOLTS);
    expect(clock(T0)).toBe(8 * H);
    expect(historyCountAnchors(a, [T0], { annotations: w, deviceId: 'd', restClockS: clock })[0].volts).toBeNull();
    // Only ever longer: a clock shorter than rested_s changes nothing; a throwing clock falls back to rested_s.
    expect(historyCountAnchors(a, [T0], { annotations: w, deviceId: 'd', restClockS: () => 60 })[0].volts).toBe(12.62);
    expect(historyCountAnchors(a, [T0], { annotations: w, deviceId: 'd', restClockS: () => { throw new Error('x'); } })[0].volts).toBe(12.62);
  });
  it('restClockFromLog: from the newest engine row before, else the log\'s first row; null before the log', () => {
    const c = restClockFromLog([{ epoch_s: 100, volts: 12.6 }, { epoch_s: 200, volts: 14.2 }, { epoch_s: 300, volts: 12.6 }], CHARGING_VOLTS);
    expect([c(150), c(300), c(50)]).toEqual([50, 100, null]);
  });
  it('[real data, in-sample regression pin] 733a: 12 banding -> 11 banding and 1 break, the 2026-09-29T11:33:08Z 65-minute reading', () => {
    const fx = loadFixture('441d644f733a_20260929_20261020');
    const seen = new Map<string, any>();
    for (const r of fx.estimator) {
      if (r.last_ocv_epoch == null || r.last_ocv_epoch <= 0 || r.last_ocv_volts == null) continue;
      const k = `${r.last_ocv_epoch}:${r.ocv_method}`;
      if (!seen.has(k)) seen.set(k, { epoch_s: r.last_ocv_epoch, method: r.ocv_method, volts: r.last_ocv_volts, temp_c: r.last_ocv_temp_c, rested_s: r.last_ocv_rested_s ?? 0 });
    }
    const readings = [...seen.values()];
    const anns = fx.annotations.map((x, i) => ({ ...ann(x.kind, x.from_s, x.to_s, fx.header.device), id: `fx:${i}` }));
    const from = socAnchorsFrom({ reads: fx.estimator as any, readings, tempInvalidAt: () => false });
    const conf = reanchorEpochs(readings, fx.estimator as any);
    const before = historyCountAnchors(from, conf, { annotations: anns, deviceId: fx.header.device });
    const after = historyCountAnchors(from, conf, {
      annotations: anns, deviceId: fx.header.device,
      restClockS: restClockFromLog(fx.samples.map((s) => ({ epoch_s: s.epoch_s, volts: s.volts as number })), CHARGING_VOLTS),
    });
    expect([before.filter((x) => x.volts != null).length, after.filter((x) => x.volts != null).length, after.length]).toEqual([12, 11, 12]);
    const lost = before.filter((x, i) => x.volts != null && after[i].volts == null).map((x) => new Date(x.epochS * 1000).toISOString());
    expect(lost).toEqual(['2026-09-29T11:33:08.000Z']);
  });
});

/* ------------------------------------------------------------------ C.2 item 4: the headline CCA range */

describe('C.2 item 4 (moved from B5.3, E): the vehicle and fleet CCA range carries R\'s range and the cold-curve width', () => {
  const restedAt = (soh: number, tC: number, cca = 640) => Array.from({ length: 10 }, (_, i) => {
    const r25 = (expectedNewResistance(cca) / soh) * (1 + ((i % 5) - 2) * 0.004);
    const r = r25 * cdrTempFactor(tC);
    return {
      seq: 10 - i, uptimeMs: 0, epochS: 1_790_000_000 + (10 - i) * 86400, vRest: 12.6, vMin: 12.6 - 800 * r, iPeak: -800, iAtVmin: -800,
      durationMs: 600, rInt: r, ccaEst: 0, tempC: tC, sampleCount: 0, flags: 0x04, bucketMs: null, prePoints: 0, vMax: null, iMax: null,
      tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null, restClass: 'rested' as const, captureRev: 3,
    };
  });
  const span = (t: string) => { const m = t.match(/(\d+)–(\d+)/)!; return [Number(m[1]), Number(m[2])]; };
  it('always contains the derate-only range, and is wider on a synthetic grid; colder starts widen it more', () => {
    for (const cca of [300, 640, 1000]) for (const h of [0.6, 0.9]) {
      const warm = computeSoh({ cranks: restedAt(h, 30, cca), ratedCca: cca, chemistry: Chemistry.Flooded, now: 1_790_000_000 + 12 * 86400 });
      const cold = computeSoh({ cranks: restedAt(h, 8, cca), ratedCca: cca, chemistry: Chemistry.Flooded, now: 1_790_000_000 + 12 * 86400 });
      const w = headlineCcaRange(warm)!;
      const [dlo, dhi] = span(ccaRangeText(warm.resistance)!);
      expect([cca, h, w.lo <= dlo, w.hi >= dhi, w.hi - w.lo > dhi - dlo]).toEqual([cca, h, true, true, true]);
      const c = headlineCcaRange(cold)!;
      const ratio = (x: { lo: number; hi: number }) => x.hi / x.lo;
      expect(ratio(c)).toBeGreaterThan(ratio(w));
    }
    expect(headlineCcaRange(null)).toBeNull();
  });
  (headlineEntries() != null ? it : it.skip)('[real data, in-sample regression pin] 733a: 315–535 CCA (the derate-only text read 340–490)', () => {
    const fx = loadFixture('441d644f733a_20260929_20261020');
    const pts = replaySohAtEachCrank(fx);
    const last = pts[pts.length - 1];
    expect(headlineCcaRange(last.soh)).toEqual({ lo: 315, hi: 535 });
    expect(ccaRangeText(last.soh.resistance)).toBe('cranks like 340–490 CCA');
    expect(headlineSubset(last.soh)!.r25Lo).not.toBeNull();
  });
});

/* ------------------------------------------------------------------ cosmetic: words, labels, remedies */

describe('cosmetic: plain words, one statement of a reason, the remedy for the actual cause', () => {
  it('every data-quality kind has words; none prints as its raw name', () => {
    for (const k of DQ_KINDS) {
      const w = dqWindowWords([k]);
      expect([k, /[A-Z_]{4,}/.test(w)]).toEqual([k, false]);
    }
    expect(restOcvExclusion([ann('INTERLEAVED', 0, null)], 'd', 100, 50, null)).toBe('inside a data-quality window that excludes resting voltage (interleaved log streams)');
    // The two kinds the Simulator check saw printed raw on the vehicle card.
    expect(dqWindowWords(['MULTISTREAM_WINDOW'])).toBe('two log streams from one board');
    expect(dqWindowWords(['CLOCK_UNRELIABLE'])).toBe('clock unreliable');
  });
  it('review round 2 (note): a covering window of a kind this build does not know is named, never an empty "()"', () => {
    // coveringAnnotations drops unknown kinds today, so the path is forced: a newer build's kind reaching it.
    const dq = require('../src/domain/dataQuality');
    const spy = jest.spyOn(dq, 'coveringAnnotations').mockImplementation(() => [ann('FUTURE_KIND', 0, null)]);
    try {
      const t = restOcvExclusion([ann('FUTURE_KIND', 0, null)], 'd', 100, 50, null);
      expect(spy).toHaveBeenCalled();
      expect(t).toBe('inside a data-quality window that excludes resting voltage (an unrecognised window)');
      expect(t).not.toContain('()');
    } finally { spy.mockRestore(); }
  });
  it('the fleet card does not restate a withheld charge\'s reason as its label', () => {
    const w = { tier: 'withheld' as const, tierWord: 'Withheld' };
    expect(chargeLabelLine('not computed (temperature not measured)', w, true)).toBeNull();
    expect(chargeLabelLine('not computed (temperature not measured)', w, false)).toBe('not computed (temperature not measured)');
    expect(chargeLabelLine('Withheld', w, true)).toBeNull();
    expect(chargeLabelLine('estimate, reads high · 3h after engine off', { tier: 'rough', tierWord: 'Rough' }, false)).toBe('estimate, reads high · 3h after engine off');
  });
  it('"Fix or replace the temperature sensor" only when the sensor is the cause', () => {
    const sensor = CAP_TEXT['temperature-invalid'].remedy;
    const unlocks = [sensor, 'Wait until 12 h after the engine stopped.'];
    expect(unlocksForTempCause(unlocks, 'window', sensor)).toEqual([TEMP_WINDOW_REMEDY, 'Wait until 12 h after the engine stopped.']);
    expect(unlocksForTempCause(unlocks, 'sensor', sensor)).toEqual(unlocks);
    expect(unlocksForTempCause(unlocks, 'unknown', sensor)).toEqual(unlocks);
    expect(tempInvalidCause({ stuck: false, annotations: [ann('INTERLEAVED', 0, null)], deviceId: 'd', atS: 100 })).toBe('window');
    expect(tempInvalidCause({ stuck: false, annotations: [ann('INTERLEAVED', 0, null), ann('TEMP_FROZEN', 0, null)], deviceId: 'd', atS: 100 })).toBe('sensor');
    expect(tempInvalidCause({ stuck: true, annotations: [ann('INTERLEAVED', 0, null)], deviceId: 'd', atS: 100 })).toBe('sensor');
    expect(tempInvalidCause({ stuck: false, annotations: [], deviceId: 'd', atS: 100 })).toBe('unknown');
  });
  it('[source] the tab group lends "Back" as the back label of a pushed screen, never its route name "(tabs)"', () => {
    const src: string = require('fs').readFileSync(require.resolve('../src/app/_layout.tsx'), 'utf8');
    expect(src).toMatch(/<Stack\.Screen name="\(tabs\)" options=\{\{ headerShown: false, title: 'Back' \}\} \/>/);
  });
  it('the resistance chart\'s unit sits a full line above its top tick label', () => {
    const { RESISTANCE_CHART_PAD_T, RESISTANCE_CHART_UNIT_Y } = require('../src/ui/ResistanceChart');
    const topTickBaseline = RESISTANCE_CHART_PAD_T + 3.5;
    expect(topTickBaseline - RESISTANCE_CHART_UNIT_Y).toBeGreaterThanOrEqual(9 + 2);
  });
  it('a withheld methods row gives its own caveat, never "Not shown: no value."', () => {
    const { withheldText } = require('../src/ui/MethodComparison');
    const row = { id: 'x', label: 'x', basis: '', caveat: 'No settled resting reading recorded yet.', value: null, unit: '%', qualified: qualify('charge_pct', null, []) };
    expect(withheldText(row)).toBe('Not shown: no settled resting reading recorded yet.');
    expect(withheldText({ ...row, caveat: 'CDR windows not met.' })).toBe('Not shown: CDR windows not met.');
    expect(withheldText({ ...row, qualified: withheldCharge('the temperature was not measured') })).toBe('Not shown: the temperature was not measured.');
  });
});

/* ------------------------------------------------------------------ C.2 item 5: refused zero */

describe('C.2 item 5 (moved from B5.3, C): a refused zero names every cause the board has, each with its remedy', () => {
  it('0.34.0 and newer (or unknown): real current OR an unusable temperature; disconnecting the cable fixes only the first', () => {
    for (const fw of ['0.34.0', '0.35.1', null, 'garbage']) {
      const t = zeroBoardRefusalText(fw, 'refused');
      expect(t).toMatch(/real current through the shunt/);
      // Review round 1: the firmware's tempstuck::stampable also requires the reading in range (AdcSense.cpp).
      expect(t).toMatch(/temperature reading was not usable at that moment \(missing, out of range, held stuck, or more than 5 s old\)/);
      expect(t).toMatch(/Disconnecting the cable does not help with this one/);
    }
  });
  it('older firmware has only the current rule', () => {
    const t = zeroBoardRefusalText('0.33.2', 'unchanged');
    expect(t).toMatch(/^The stored zero is unchanged/);
    expect(t).toMatch(/On this firmware the only reason is that it measured more current/);
    expect(t).not.toMatch(/temperature/);
  });
});

/* ------------------------------------------------------------------ D12: the cloud-off build's false errors */

describe('D12: a deliberate cloud skip logs nothing; a real refusal is still an Error', () => {
  it('isDeliberateSkip: only "not configured" is deliberate', () => {
    // RE-PINNED (B5.4 review round 2): this pinned "No cloud session" as deliberate (true). That case only happens in
    // a configured, sign-in-gated build, where it is a lost session or a failed refresh that stops cloud sync (field
    // data R6): a real failure, which the brief says stays an error.
    expect([isDeliberateSkip(SKIP_NOT_CONFIGURED), isDeliberateSkip(SKIP_NO_SESSION), isDeliberateSkip('1 item(s) did not sync: 400'), isDeliberateSkip(undefined)])
      .toEqual([true, false, false, false]);
  });
  it('review round 2, through the real store: "No cloud session" writes an Error row (cloud.no_session); "not configured" writes none', async () => {
    const pushed = { vehicles: 0, batteries: 0, cranks: 0, rollups: 0, alerts: 0, waveforms: 0, samples: 0, ocv: 0 };
    const pulled = { vehicles: 0, cranks: 0, waveforms: 0, ocv: 0 };
    const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
    const h = loadStore({ online: true });
    try {
      const cloudRows = async () => (await h.DB.listAppEvents()).filter((e) => e.category === 'cloud');
      h.fakes.syncToCloud.mockResolvedValue({ pushed, pulled, skipped: SKIP_NOT_CONFIGURED });
      await h.useApp.getState().pushToCloud();
      await settle();
      expect(await cloudRows()).toHaveLength(0);
      h.fakes.syncToCloud.mockResolvedValue({ pushed, pulled, skipped: SKIP_NO_SESSION });
      await h.useApp.getState().pushToCloud();
      await settle();
      const rows = await cloudRows();
      expect(rows.map((r) => [r.code, r.severity])).toEqual([['cloud.no_session', 'error']]);
      expect(rows[0].message).toBe('Cloud sync stopped: no signed-in session');
    } finally { await h.dispose(); }
  });
  it('through the real store: "not configured" writes no cloud.push_partial row; a refusal writes one', async () => {
    const pushed = { vehicles: 0, batteries: 0, cranks: 0, rollups: 0, alerts: 0, waveforms: 0, samples: 0, ocv: 0 };
    const pulled = { vehicles: 0, cranks: 0, waveforms: 0, ocv: 0 };
    const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
    const h = loadStore({ online: true });
    try {
      h.fakes.syncToCloud.mockResolvedValue({ pushed, pulled, skipped: SKIP_NOT_CONFIGURED });
      await h.useApp.getState().pushToCloud();
      await settle();
      expect((await h.DB.listAppEvents()).filter((e) => e.code === 'cloud.push_partial')).toHaveLength(0);
      h.fakes.syncToCloud.mockResolvedValue({ pushed, pulled, skipped: '1 item(s) did not sync: permission denied' });
      await h.useApp.getState().pushToCloud();
      await settle();
      const rows = (await h.DB.listAppEvents()).filter((e) => e.code === 'cloud.push_partial');
      expect(rows.map((r) => r.severity)).toEqual(['error']);
    } finally { await h.dispose(); }
  });
});

describe('Chris, 2026-10-22: tap guard and shunt caveat', () => {
  it('a queued second push of the same screen is dropped; another screen, or the same one later, goes ahead', () => {
    const { pushAllowed, resetPushGuard, PUSH_GUARD_MS } = require('../src/ui/nav') as typeof import('../src/ui/nav');
    resetPushGuard();
    expect(pushAllowed('"/crank/a:1"', 1000)).toBe(true);
    expect(pushAllowed('"/crank/a:1"', 1003)).toBe(false);
    expect(pushAllowed('"/crank/a:1"', 1005)).toBe(false);
    expect(pushAllowed('"/crank/a:2"', 1006)).toBe(true);
    expect(pushAllowed('"/crank/a:2"', 1006 + PUSH_GUARD_MS)).toBe(true);
  });
  it('the shunt caveat is hidden, a different reason still shows', () => {
    const { qualify } = require('../src/domain/qualifier') as typeof import('../src/domain/qualifier');
    expect(crankTierHint(qualify('r_mohm', 5, [], ['unverified-shunt']))).toBeNull();
    expect(crankTierHint(qualify('r_mohm', 5, [], ['outside-validated-domain']))).toMatch(/outside the range this method was checked on/);
  });
});
