/**
 * The provenance registry (B1.5, PRE-2; C10, C11, C15, C31).
 *
 * Every term id used in src/ is registered; every entry has a citation; every
 * data-fit entry names its data, a metric id and a validated box; assumption
 * entries form the report's "unvalidated" list; the datasheet merge gate's
 * findings are written into the entries they govern; and every constant this
 * package added is in the guard ratchet's lock.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import {
  COUNTER_SKILL_DEMONSTRATED, OCV_BOX, OFFSET_UV, PROVENANCE, PROVENANCE_IDS, UNVALIDATED_IDS, UNVALIDATED_KINDS,
  VALIDATED_BOX_IDS, inOffsetFit, type ProvenanceId,
} from '../src/domain/provenance';
import LOCK_JSON from './fixtures/guardRatchet.lock.json';

const ROOT = join(__dirname, '..');
const KINDS = ['datasheet', 'datasheet-typical', 'literature', 'cdr', 'design', 'data-fit', 'assumption'];

function files(dir: string, re: RegExp): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p, re));
    else if (re.test(name)) out.push(p);
  }
  return out;
}

describe('the registry', () => {
  test('one entry per id, no extras', () => {
    expect(Object.keys(PROVENANCE).sort()).toEqual([...PROVENANCE_IDS].sort());
    expect(new Set(PROVENANCE_IDS).size).toBe(PROVENANCE_IDS.length);
  });

  test('the ids the plan names are all present', () => {
    const planned = [
      'v-gain-uncal', 'v-gain-cal', 'ema-lag', 'settling-to-12h', 'relax-beyond-12h', 'ocv-tempco',
      'ocv-table-flooded', 'ocv-table-efb', 'ocv-table-agm', 'ocv-table-gel',
      'offset-csa-max', 'offset-adc-max', 'offset-drift-field', 'offset-zeroed-floor', 'offset-itc-residual',
      'self-current', 'current-gain', 'charge-eff', 'capacity', 'capacity-cold',
      'soh-precision', 'derate', 'temp-curve', 'cold-curve', 'catalog-rating',
      'r-repeat', 'r25-condition', 'eol-trend', 'projection-method-error',
    ];
    for (const id of planned) expect(PROVENANCE_IDS).toContain(id);
  });

  test('every entry has a kind, a unit, a date and a real citation', () => {
    for (const id of PROVENANCE_IDS) {
      const e = PROVENANCE[id];
      expect([id, KINDS.includes(e.kind)]).toEqual([id, true]);
      expect(e.unit.length).toBeGreaterThan(0);
      expect(e.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect([id, e.citation.length >= 40]).toEqual([id, true]);
      expect(e.value).toBeDefined();
    }
  });

  test('every data-fit entry names its data, a metric id and a validated box', () => {
    const metrics: string[] = [];
    for (const id of PROVENANCE_IDS) {
      const e = PROVENANCE[id];
      if (e.kind !== 'data-fit') continue;
      expect([id, typeof e.fixture === 'string' && e.fixture.length > 10]).toEqual([id, true]);
      expect([id, /^[a-z]+\.[A-Za-z0-9]+$/.test(e.metric ?? '')]).toEqual([id, true]);
      expect([id, e.validated != null]).toEqual([id, true]);
      metrics.push(e.metric!);
    }
    expect(new Set(metrics).size).toBe(metrics.length);
    // ⚠️ The cross-check against the metric ids the batch-2 suites register. It used to activate per owner
    // (B2.1's derivations file for ocv.* / counter.*, B2.2's soh / crank files for soh.* / crank.*), because the
    // two built in parallel. Both are merged (B3.3 collapsed the rule): both owners' files must exist, and
    // every data-fit metric id must be registered by a file in __tests__/backtest/.
    const bt = (f: string) => existsSync(join(ROOT, '__tests__', 'backtest', f));
    for (const f of ['derivations.backtest.test.ts', 'soh.backtest.test.ts', 'cranks.backtest.test.ts']) expect([f, bt(f)]).toEqual([f, true]);
    const src = files(join(ROOT, '__tests__', 'backtest'), /\.(ts|tsx)$/).map((f) => readFileSync(f, 'utf8')).join('\n');
    for (const m of metrics) expect([m, src.includes(`'${m}'`) || src.includes(`"${m}"`)]).toEqual([m, true]);
    // Not vacuous: it covers both owners' ids.
    expect(metrics).toEqual(expect.arrayContaining(['ocv.settlingKnotCoverage', 'counter.offsetTempSlope', 'ocv.projectionRms', 'crank.conditionSigma', 'soh.tempCurveResidual']));
  });

  test('assumption and datasheet-typical entries are the "unvalidated" list, and include the ones the amendments name', () => {
    expect([...UNVALIDATED_KINDS].sort()).toEqual(['assumption', 'datasheet-typical']);
    expect([...UNVALIDATED_IDS].sort()).toEqual(PROVENANCE_IDS.filter((id) => ['assumption', 'datasheet-typical'].includes(PROVENANCE[id].kind)).sort());
    // The ADC offset is a typical with no published maximum: not a bound, so unvalidated.
    expect(UNVALIDATED_IDS).toContain('offset-adc-max');
    // C15: self-current is an assumption until the path test; C11: the cold
    // curve's 0.5 is an assumption; D41: the current gain is an assumption.
    for (const id of ['self-current', 'cold-curve', 'current-gain', 'offset-zeroed-floor', 'v-gain-uncal'] as ProvenanceId[]) {
      expect(UNVALIDATED_IDS).toContain(id);
    }
  });

  test('C11: VALIDATED_BOX_IDS lists every entry with a box: all data-fit entries and the ocv-band term', () => {
    expect([...VALIDATED_BOX_IDS].sort()).toEqual(PROVENANCE_IDS.filter((id) => PROVENANCE[id].validated != null).sort());
    for (const id of PROVENANCE_IDS.filter((x) => PROVENANCE[x].kind === 'data-fit')) expect(VALIDATED_BOX_IDS).toContain(id);
    expect(VALIDATED_BOX_IDS).toContain('ocv-band');
    expect(PROVENANCE['ocv-band'].validated).toBe(OCV_BOX);
  });

  test('C10: the field offset drift is a two-board data-fit, not a datasheet value, and its box is 19.8-60 °C', () => {
    const e = PROVENANCE['offset-drift-field'];
    expect(e.kind).toBe('data-fit');
    expect(e.n).toBe(2);
    expect(e.validated?.tempC).toEqual({ lo: 19.8, hi: 60 });
    expect(e.citation).toMatch(/NOT datasheet/);
    expect(inOffsetFit('441d644f733a')).toBe(true);
    expect(inOffsetFit('441d644f7402')).toBe(true);
    expect(inOffsetFit('aabbcc010203')).toBe(false);
    expect(inOffsetFit(null)).toBe(false);
  });

  test('the merge gate: datasheet rows cited where they govern a number', () => {
    // ADS131M02-Q1, TI SBASAE7 section 6.5: +/-175 uV is a TYPICAL; no maximum is published.
    const adc = PROVENANCE['offset-adc-max'];
    expect(adc.kind).toBe('datasheet-typical');
    expect(adc.citation).toMatch(/SBASAE7/);
    expect(adc.citation).toMatch(/TYPICAL/);
    expect(adc.citation).toMatch(/NO MAXIMUM/);
    expect(adc.value).toBe(17.5);
    // MAX40056: 20 uV max at 25 C, 300 uV max over -40..125 C.
    const csa = PROVENANCE['offset-csa-max'];
    expect(csa.citation).toMatch(/20 max/);
    expect(csa.citation).toMatch(/300 max/);
    expect(OFFSET_UV.unzeroedFloor).toBe(OFFSET_UV.csaMax25C + OFFSET_UV.adcInputTyp / OFFSET_UV.csaGain);
    // B1.5 review: a line drawn between two maxima is not a datasheet number
    // (no TCVOS maximum is published); it is listed as unvalidated.
    const env = PROVENANCE['offset-drift-envelope'];
    expect(env.kind).toBe('assumption');
    expect(UNVALIDATED_IDS).toContain('offset-drift-envelope');
    expect(env.citation).toMatch(/NOT a datasheet number/);
    expect(env.citation).toMatch(/not covered/);
  });

  test('C31: the 15-point Estimated bar is recorded as a design choice', () => {
    const src = readFileSync(join(ROOT, 'src', 'domain', 'qualifier.ts'), 'utf8');
    expect(src).toMatch(/15 IS A DESIGN CHOICE \(C31\)/);
  });

  test('the counter has not demonstrated skill (flipped only by B2.1 evidence)', () => {
    expect(COUNTER_SKILL_DEMONSTRATED).toBe(false);
  });
});

describe('every term id written in src/ is registered', () => {
  const sources = files(join(ROOT, 'src'), /\.(ts|tsx)$/).map((f) => ({ f, s: readFileSync(f, 'utf8') }));
  test('the scan found the band catalogue', () => {
    expect(sources.some((x) => x.f.endsWith(join('domain', 'bands.ts')))).toBe(true);
  });
  test('term(...) literals and Term object literals', () => {
    const used = new Set<string>();
    for (const { s } of sources) {
      for (const m of s.matchAll(/\bterm\('([a-z0-9-]+)'/g)) used.add(m[1]);
      // A Term literal (a MethodResult also has id + label, but no kind 'bound'/'sigma').
      for (const m of s.matchAll(/\{\s*id:\s*'([a-z0-9-]+)',\s*label:[^}\n]*kind:\s*'(?:bound|sigma)'/g)) used.add(m[1]);
      for (const m of s.matchAll(/\bid:\s*'([a-z0-9-]+)',\s*uV:/g)) used.add(m[1]);
      for (const m of s.matchAll(/ProvenanceId\s*=\s*own\s*\?\s*'([a-z0-9-]+)'\s*:\s*'([a-z0-9-]+)'/g)) { used.add(m[1]); used.add(m[2]); }
    }
    expect(used.size).toBeGreaterThan(20);
    for (const id of used) expect([id, (PROVENANCE_IDS as readonly string[]).includes(id)]).toEqual([id, true]);
  });
});

describe('the guard ratchet holds every constant this package added', () => {
  const lock = (LOCK_JSON as unknown as { entries: { id: string; addedBy?: string; module: string }[] }).entries;
  const mine = lock.filter((e) => e.addedBy === 'B1.5');
  test('the B1.5 entries are present (append-only: none may go)', () => {
    const ids = new Set(mine.map((e) => e.id));
    for (const id of B15_RATCHET_IDS) expect(ids.has(id) ? id : `missing ${id}`).toBe(id);
    expect(mine.length).toBeGreaterThanOrEqual(B15_RATCHET_IDS.length);
  });
  test('they point at this package\'s modules', () => {
    for (const e of mine) expect(['src/domain/provenance', 'src/domain/qualifier', 'src/domain/bands']).toContain(e.module);
  });
});

/** Every lock entry B1.5 appended; the lock is append-only, so this list only grows. */
const B15_RATCHET_IDS = [
  'qual.tierBars.points.confirmed', 'qual.tierBars.points.good', 'qual.tierBars.points.estimated', 'qual.tierBars.points.rough',
  'qual.tierBars.relative.confirmed', 'qual.tierBars.relative.good', 'qual.tierBars.relative.estimated', 'qual.tierBars.relative.rough',
  'qual.eolRatio.estimated', 'qual.eolRatio.rough', 'qual.capCeilingClaims', 'qual.tierConfidence', 'qual.linearFallback',
  'qual.counterSkillDemonstrated',
  'bands.settlingKnotsMv.65min', 'bands.settlingKnotsMv.2h', 'bands.settlingKnotsMv.4h', 'bands.settlingKnotsMv.6h',
  'bands.settlingKnotsMv.8h', 'bands.settlingKnotsMv.10h', 'bands.settlingKnotsMv.11h', 'bands.settlingKnotsHours',
  'bands.settlingRateMvPerH', 'bands.settlingMinH', 'bands.settlingUnknownStopMv',
  'bands.beyond12hV', 'bands.beyond12hResolved',
  'bands.vGainUncalibrated', 'bands.vGainCalibrated', 'bands.emaLagV',
  'bands.tempcoKBox', 'bands.tempcoGapEarlyC', 'bands.tempcoGapLateC', 'bands.tempcoSwitchH',
  'bands.chemTableAgmV', 'bands.chemTableEfbV', 'bands.chemTableGelV',
  'bands.offsetCsaMax25CUv', 'bands.offsetAdcInputUv', 'bands.offsetCsaGain', 'bands.offsetUnzeroedFloorUv',
  'bands.offsetDriftFieldUvPerC', 'bands.offsetDriftOutsideFitUvPerC', 'bands.offsetZeroedFloorUv', 'bands.offsetItcResidualUvPerC',
  'bands.offsetBoxTempC', 'bands.offsetFitDevices', 'bands.invalidDeltaTC', 'bands.defaultShuntOhm',
  'bands.selfCurrentUnmeasuredA', 'bands.selfCurrentMeasuredA', 'bands.currentGainUnverified', 'bands.currentGainVerified',
  'bands.chargeEffFraction', 'bands.capacityRangeRated', 'bands.capacityRangeFromCca', 'bands.capacityColdFraction',
  'bands.capacityFloorC', 'bands.counterOutsideFraction',
  'bands.crankRSigmaRepeat', 'bands.crankRSigmaCondition',
  'bands.healthTempCurveFraction', 'bands.coldCurveCheckedMinC', 'bands.coldCurveFactor',
  'bands.medianIntervalAlpha', 'bands.medianIntervalMinN',
  'bands.sohBoxTempC', 'bands.ocvBoxTempC',
  // B1.5 review fixes: the rest of each validated box, the claims lists, the ADC k.
  'bands.sohBoxCca', 'bands.sohBoxAh', 'bands.sohBoxChem', 'bands.sohBoxDevices',
  'bands.ocvBoxCca', 'bands.ocvBoxAh', 'bands.ocvBoxChem', 'bands.ocvBoxDevices',
  'prov.validatedBoxIds', 'prov.unvalidatedIds', 'bands.offsetAdcTypicalKOutsideFit',
  // B1.5 review round 2: the capacityFactor mirror and the rest-clock / settling thresholds.
  'bands.capacityFactorKnot.-20C', 'bands.capacityFactorKnot.0C', 'bands.capacityFactorKnot.25C', 'bands.capacityFactorKnot.40C',
  'bands.capacityFactorKnotsTempC', 'bands.settlingOwnFactor', 'bands.settlingHorizonH',
  'bands.restCapH.under12', 'bands.restCapH.under24',
];

/**
 * E58 (OPEN_WORK.md, Chris 2026-12-09: "remove that text jargon"): a remedy is printed under "To improve" on the
 * vehicle screen, so it names what to do, never a ledger row, a decision or a procedure number. The board commands
 * (`cal volts`, `zero`, ...) stay: they are what is typed in Developer Mode.
 */
describe('E58: remedies carry no internal reference', () => {
  const { PROVENANCE: P } = require('../src/domain/provenance');
  const { CAP_TEXT: C } = require('../src/domain/qualifier');
  const INTERNAL = /ledger row|\bdecision\b|\bprocedure\b|\b[PDC]\d{1,2}\b/;
  const remedies: [string, string][] = [
    ...Object.entries(P as Record<string, { remedy?: string }>).filter(([, e]) => e.remedy).map(([id, e]) => [`provenance ${id}`, e.remedy!] as [string, string]),
    ...Object.entries(C as Record<string, { remedy: string }>).map(([id, e]) => [`cap ${id}`, e.remedy] as [string, string]),
  ];
  it('every one, provenance and cap alike', () => {
    expect(remedies.length).toBeGreaterThan(30);
    expect(remedies.filter(([, r]) => INTERNAL.test(r))).toEqual([]);
  });
  it('the two that were on the Camry\'s screen read plainly', () => {
    expect((P as any)['relax-beyond-12h'].remedy).toBe('Zero the current channel, then record two parks of 36 h or more.');
    expect((P as any)['ocv-tempco'].remedy).toBe('A temperature probe on the battery case, or one battery measured at two temperatures.');
  });
});
