/**
 * Crank backtests on the real fixtures (plan B2.2, PRE-9 / SOH-0 pins; amendments C35, C17).
 *
 * What is pinned here: the admission gate's tally on both boards, the refusals (#79-84, the Falcon, every
 * excluded window), the scatter of the three temperature treatments, back-to-back repeatability, the board's
 * r_int against the app's own resistance by firmware era, the soaked-start offset, the capture-era step and
 * the current headroom.
 *
 * ⚠️ LABELS. Every real-data number here is an IN-SAMPLE REGRESSION PIN: it guards today's code and data
 * against drift and is NOT an accuracy figure. Refusal pins say whether the refusal held. Where the plan's
 * number was computed with cranks the plan's own refusals exclude (the 10-18 ground-test window, the frozen
 * sensor, the 0.28/0.29 ambiguity window), it is reproduced under a 'plan' id beside the compliant figure,
 * and the acceptance bars are judged on the compliant one.
 *
 * ⚠️ REPORTED PER BOARD, PER CAPTURE REVISION AND PER TEMPERATURE BAND BEFORE ANY POOLING (C17). Rev 1 is
 * segment A, revs 2-3 segment B (plan 4.3); a null revision (the OTA ambiguity window, #14-18 on 733a) is
 * never pooled with a known one in a compliant figure.
 */
import * as fs from 'fs';
import * as path from 'path';
import { loadFixture } from '../../test-support/backtest/load';
import { assertMetric, metric, metricNA } from '../../test-support/backtest/registry';
import { recordNeedsNewData, recordNote } from '../../test-support/backtest/report';
import {
  B22_ACCEPTANCE, R_FAULT_KINDS, TEMP_BANDS, TIME_FAULT_KINDS, appSegment, backToBackPairs, crankAnchorsOf, crankVerdicts, cvPct, gateTally,
  mean, median, scorable, tempBand, type CrankVerdict,
} from '../../test-support/backtest/sohBacktest';
import { headlineEntries } from '../../test-support/backtest/replay';
import { BIT_KINDS, FAULT_PURPOSES } from '../../test-support/backtest/exclusions';
import { REPO_ROOT, exported } from '../../test-support/backtest/adapters';
import {
  computeSoh, internalResistance, notAStart, provisionalSoh, resistanceTrendPoints,
} from '../../src/domain/estimation';
import { buildExport, type ExportInput } from '../../src/domain/exportBuilder';
import { buildCrankCsv } from '../../src/lib/export';
import { DEFAULT_SELECTION } from '../../src/domain/exportSelection';
import type { Chemistry } from '../../src/device/contract';

const F733 = '441d644f733a_20260929_20261020';
const F7402 = '441d644f7402_20260925_20261002';
const GROUND_TEST_SEQS = [79, 80, 81, 82, 83, 84];
const FROZEN_SEQS = [85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95];

const fx = loadFixture(F733);
const vs = crankVerdicts(fx);
const admitted = vs.filter((v) => !v.refusal);
/**
 * B3.3 (ALG-SOH) on this checkout? Its gate (SOH-5: the anchor less its settling bound, at the lower of its own
 * and the crank's temperature) refuses #71, and its data-quality refusals (TEM-1) come first. In baseline mode on
 * main the batch-2 gate runs and these pins read as B2.2 recorded them.
 */
const B33 = headlineEntries() != null;
/**
 * E34 (OPEN_WORK E34, Chris 2026-11-11: loaded starts) on this checkout? A REST_UNCERTAIN start whose only flaw is a
 * steady load before the starter is no longer refused 'rest-uncertain', and its app R is the board's own r_int (dI
 * from the pre-load). On this fixture #76 (5.1 A already flowing, 6066 s after #75) and #93 (10.6 A, 3445 s after
 * #92) are loaded starts: #76 has no rested anchor within 12 h ('loaded-no-anchor'), #93 is refused for its frozen
 * temperature first, so the admitted set is unchanged. In baseline mode the pre-E34 pins below hold.
 */
const E34 = exported<unknown>('src/domain/estimation', 'loadedStart') !== undefined;
/**
 * ⚠️ THE BATCH-2 ADMITTED SET (68), on which the plan's and B2.2's figures below were computed. B3.3's gate
 * refuses one more, #71: its pre-crank log anchor (12.454 V at 22.1 °C, 7.0 h into its rest) less
 * settlingBoundV(7.0 h) = 124 mV is 61 % (SOH-5). B2.2's descriptive pins keep this set, so they still describe
 * the same data; the B3.3 acceptance lines are judged on `admitted` (67).
 */
const admittedB22 = vs.filter((v) => !v.refusal || (B33 && v.seq === 71));
const seqsOf = (s: readonly CrankVerdict[]) => s.map((v) => v.seq);
const refusedFor = (s: readonly CrankVerdict[], reason: string) => seqsOf(s.filter((v) => v.refusal?.reason === reason));
const pct = (a: number, b: number) => (a / b - 1) * 100;

/* ================================================================ the gate */

describe('admission gate tally (today\'s measurementRefusal, R3 anchors as fleetHealth builds them)', () => {
  it('733a: B3.3 admits 67 (#71 below the SoC gate, SOH-5); dq-temperature 18 first (TEM-1); rest-uncertain 9', () => {
    // ⚠️ SUPERSEDES B2.2's pin "admitted 68, temp-frozen 11, rest-uncertain 9, no-start 6, below the SoC gate 1
    // (#4)" with plan B3.3 SOH-5 "expected 67 admitted (from 68), with #71 (anchor at 7.1 h) moving to below the
    // SoC gate" and TEM-1 "measurementRefusal gains dq-temperature first": #85-95 inside the seeded TEMP_FROZEN,
    // #79-84 and #4 inside the app's seeded INTERLEAVED windows (the 10-18 two-stream overlap; 09-29). No crank
    // was admitted that batch 2 refused (C3; the full 105-record inclusion is the ratchet's verdict.cranks).
    const t = gateTally(vs);
    const m = metric('crank.gateAdmitted733a', {
      algorithm: 'crank', unit: 'cranks', value: t.admitted, n: vs.length, direction: 'none', inSample: true,
      role: 'count', baselineKey: 'crank.gateAdmitted733a', fixture: F733,
      note: B33 ? 'B3.3: admitted 67 (#71 refused by SOH-5), dq-temperature 18 (#4, #79-95), rest-uncertain 9, below the SoC gate 1 (#71).'
        : 'Plan B2.2 tally: admitted 68, temp-frozen 11, rest-uncertain 9, no-start 6, below the SoC gate 1.',
    });
    // E34: #76 is a loaded start, refused for want of a rested anchor rather than for its rest.
    expect(refusedFor(vs, 'rest-uncertain')).toEqual(E34 ? [2, 6, 16, 39, 41, 43, 52, 67] : [2, 6, 16, 39, 41, 43, 52, 67, 76]);
    if (E34) expect(refusedFor(vs, 'loaded-no-anchor')).toEqual([76]);
    if (!B33) {
      expect(assertMetric(m)).toBe(68);
      expect(t).toEqual({ admitted: 68, 'temp-frozen': 11, 'rest-uncertain': 9, 'no-start': 6, 'below-soc-gate': 1 });
      return;
    }
    expect(assertMetric(m)).toBe(67);
    expect(t).toEqual(E34
      ? { admitted: 67, 'dq-temperature': 18, 'rest-uncertain': 8, 'below-soc-gate': 1, 'loaded-no-anchor': 1 }
      : { admitted: 67, 'dq-temperature': 18, 'rest-uncertain': 9, 'below-soc-gate': 1 });
    expect(refusedFor(vs, 'below-soc-gate')).toEqual([71]);
    expect(refusedFor(vs, 'dq-temperature')).toEqual([4, ...GROUND_TEST_SEQS, ...FROZEN_SEQS]);
    // TEM-1 equivalence: the cranks refused through a TEMP_FROZEN annotation are exactly the ones the fixture's
    // (and B1.6's) frozen verdict marks.
    expect(seqsOf(vs.filter((v) => (v.app.dqKinds ?? []).includes('TEMP_FROZEN')))).toEqual(FROZEN_SEQS);
    expect(seqsOf(vs.filter((v) => v.crank.ctx.tempFrozen))).toEqual(FROZEN_SEQS);
    // Nothing admitted that the batch-2 gate refused: the batch-2 admitted set is this one plus #71.
    expect(seqsOf(admittedB22).filter((q) => !seqsOf(admitted).includes(q))).toEqual([71]);
    // SOH-5: 0 too-cold and 0 temp-implausible on the real data.
    expect([refusedFor(vs, 'too-cold'), refusedFor(vs, 'temp-implausible')]).toEqual([[], []]);
  });

  it('7402 (the Falcon): every record refused - its 3 real starts are 3 of 3 refused, never scored as wear', () => {
    const v2 = crankVerdicts(loadFixture(F7402));
    // ⚠️ SUPERSEDES B2.2's "no-start 7, below the SoC gate 3": under TEM-1 the app's seeded INTERLEAVED windows
    // (two alternating streams on the Falcon's car days, plan 4.2: temperature is not a measurement there)
    // refuse 9 of the 10 first, the real starts #4, #9, #10 among them. The refusal holds either way; the plan's
    // "Falcon: 3 of 3 still below the gate" is read as "3 of 3 refused" (no provisional figure: a hard refusal).
    expect(gateTally(v2)).toEqual(B33 ? { 'no-start': 1, 'dq-temperature': 9 } : { 'no-start': 7, 'below-soc-gate': 3 });
    // The three real starts (570-606 A, 8.7-9.5 mΩ at 19-28 % charge): refused, never scored as wear.
    const real = v2.filter((v) => v.r != null && Math.abs(v.app.iAtVmin ?? v.app.iPeak) >= 500);
    const held = real.length === 3 && real.every((v) => v.refusal != null);
    if (B33) expect(real.map((v) => v.refusal?.reason)).toEqual(['dq-temperature', 'dq-temperature', 'dq-temperature']);
    const m = metric('crank.falconBelowGate', {
      algorithm: 'crank', unit: 'cranks refused', value: real.filter((v) => v.refusal != null).length,
      n: real.length, direction: 'none', inSample: true, role: 'refusal', held, baselineKey: 'crank.falconBelowGate',
      fixture: F7402, note: B33 ? 'B3.3: Falcon 3 of 3 refused (dq-temperature: the seeded INTERLEAVED windows); B2.2 had them below the SoC gate.'
        : 'Plan B2.2: Falcon 3 of 3 below the SoC gate (#4, #9, #10).',
    });
    expect(seqsOf(real).sort((a, b) => a - b)).toEqual([4, 9, 10]);
    expect([assertMetric(m), held]).toEqual([3, true]);
    // And 7402 is CLOCK_UNRELIABLE throughout: no crank of it may be scored for resistance at all.
    expect(v2.every((v) => v.exclusions.includes('CLOCK_UNRELIABLE'))).toBe(true);
    expect(scorable(v2)).toEqual([]);
  });

  it('the exclusion set is plan 4.2\'s: every kind that excludes crank_r or temperature, plus CLOCK_UNRELIABLE', () => {
    // Derived from exclusions.ts FAULT_PURPOSES, so a kind 4.2 adds is excluded without an edit here.
    for (const k of BIT_KINDS) {
      const hits = FAULT_PURPOSES[k].some((p) => p === 'crank_r' || p === 'temperature');
      expect([k, R_FAULT_KINDS.includes(k)]).toEqual([k, hits || k === 'CLOCK_UNRELIABLE']);
      expect([k, TIME_FAULT_KINDS.includes(k)]).toEqual([k, FAULT_PURPOSES[k].includes('time')]);
    }
    expect([...R_FAULT_KINDS].sort()).toEqual([
      'BENCH', 'BOOT_BURST', 'CLOCK_UNRELIABLE', 'GROUND_TEST', 'INSTALL_CHANGE', 'INTERLEAVED', 'RAIL', 'TEMP_ABSENT',
      'TEMP_FROZEN', 'TEMP_INVALID', 'TEMP_STUCK_REPORTED',
    ]);
    expect([...TIME_FAULT_KINDS].sort()).toEqual(['BENCH', 'CLOCK_SHIFTED', 'CLOCK_UNRELIABLE', 'INTERLEAVED']);
    // The acceptance bar names every one (TEMP_FROZEN reads as TEMP_INVALID).
    for (const k of R_FAULT_KINDS) expect([k, B22_ACCEPTANCE.excludedWindows.includes(k === 'TEMP_FROZEN' ? 'TEMP_INVALID' : k)]).toEqual([k, true]);
  });

  it('no admitted crank comes from a window of any excluded kind (acceptance bar, both boards)', () => {
    const bad = [...admitted, ...crankVerdicts(loadFixture(F7402)).filter((v) => !v.refusal)]
      .filter((v) => v.exclusions.some((k) => B22_ACCEPTANCE.excludedWindows.includes(k)));
    const m = metric('crank.admittedFromExcludedWindow', {
      algorithm: 'crank', unit: 'cranks', value: bad.length, n: admitted.length, direction: 'lower-is-better', inSample: true,
      role: 'refusal', held: bad.length === 0, threshold: { op: '==', value: 0 }, baselineKey: 'crank.admittedFromExcludedWindow',
      note: 'Plan B2.2 refusals with plan 4.2: no crank admitted from a GROUND_TEST, RAIL, CLOCK_UNRELIABLE, BOOT_BURST, TEMP_* (frozen, invalid, stuck-reported, absent), BENCH, INSTALL_CHANGE or INTERLEAVED window (both boards).',
    });
    expect(assertMetric(m)).toBe(0);
    // The excluded cranks on 733a are the ground-test window (#79-94, provisional D20), the freeze, and #4,
    // which lies inside an INTERLEAVED annotation (09-29 01:04:12-01:15:04Z; plan 4.2 drops temperature and
    // time there). #4 is refused below the SoC gate anyway, so no admitted figure moves.
    expect(seqsOf(vs.filter((v) => v.exclusions.length))).toEqual([4, ...GROUND_TEST_SEQS, ...FROZEN_SEQS]);
    expect(seqsOf(vs.filter((v) => v.exclusions.includes('INTERLEAVED')))).toEqual([4]);
    expect(seqsOf(vs.filter((v) => v.timeExclusions.length))).toEqual([4, ...GROUND_TEST_SEQS, 85]);
    expect(seqsOf(vs.filter((v) => v.exclusions.includes('GROUND_TEST')))).toEqual([...GROUND_TEST_SEQS, ...FROZEN_SEQS.slice(0, 10)]);
    expect(seqsOf(vs.filter((v) => v.exclusions.includes('TEMP_INVALID')))).toEqual([...GROUND_TEST_SEQS, ...FROZEN_SEQS]);
    expect(seqsOf(vs.filter((v) => v.exclusions.includes('RAIL')))).toEqual(GROUND_TEST_SEQS);
  });
});

/* ================================================================ #79-84 */

describe('#79-84 (the 10-18 ground test: +1200 A, NO_START / CURRENT_CLIPPED) carry no resistance anywhere', () => {
  const six = vs.filter((v) => GROUND_TEST_SEQS.includes(v.seq));
  const chem = fx.header.battery.chemistry as Chemistry;

  it('internalResistance refuses them, and they are not starts', () => {
    expect(six.length).toBe(6);
    expect(six.map((v) => internalResistance(v.app))).toEqual([null, null, null, null, null, null]);
    expect(six.every((v) => notAStart(v.app))).toBe(true);
  });

  it('resistanceTrendPoints plots none of them; B3.3 (SOH-14) plots exactly the admitted set', () => {
    // ⚠️ SUPERSEDES B2.2's pin "89 plotted (95 records - 6 not-starts)" with plan B3.3 SOH-14
    // "resistanceTrendPoints returns exactly the admitted set, with no frozen, rail or rest-uncertain points":
    // the chart plots measurement-grade cranks only, as CDR R25, graded with the same anchors.
    const pts = (resistanceTrendPoints as (cs: unknown[], o?: unknown) => { t: number; v: number }[])(
      vs.map((v) => v.app), { chemistry: chem, anchors: crankAnchorsOf(fx) });
    expect(pts.some((p) => six.some((v) => v.t === p.t))).toBe(false);
    if (B33) {
      expect(pts.length).toBe(67);
      expect(pts.map((p) => p.t)).toEqual(admitted.map((v) => v.t));
      expect(Math.min(...pts.map((p) => p.v))).toBeGreaterThan(4.8);
    } else {
      // 95 records - 6 not-starts = 89 plotted; none below 4 mΩ (the six plotted at 0.64-0.72 mΩ before the fix).
      expect(pts.length).toBe(89);
      expect(Math.min(...pts.map((p) => p.v))).toBeGreaterThan(4.8);
    }
  });

  it('computeSoh and provisionalSoh take nothing from them', () => {
    const input = { cranks: six.map((v) => v.app).reverse(), ratedCca: fx.header.battery.rated_cca, chemistry: chem, now: six[5].t + 60 };
    const soh = computeSoh(input);
    expect([soh.resistance, soh.cranksUsable, soh.band]).toEqual([null, 0, 'unknown']);
    expect(provisionalSoh(input, soh)).toBeNull();
  });

  it('the export derives no resistance from them; the board\'s raw r_int is flagged on both paths (B4.5: refusal held)', () => {
    const device = fx.header.device;
    // B4.5 (the B2.2 hand-off): the app's own seeded annotations for this device, on the board clock, as a
    // phone holds them - through adapters, because main 5fb267f has no src/domain/dataQuality (C21).
    type Ann = { device_id: string };
    const known = exported<readonly Ann[]>('src/domain/dataQuality', 'KNOWN_ANNOTATIONS') ?? [];
    const toRow = exported<(a: Ann, nowS: number) => unknown>('src/domain/dataQuality', 'knownAnnotationRow');
    const anns = toRow ? known.filter((a) => a.device_id === device).map((a) => toRow(a, 0)) : [];
    /** Present on a B4.5 checkout: the export flags the board's r_int (absent on main: n/a, C21). */
    const b45 = exported<number>('src/domain/exportBuilder', 'EXPORT_FORMAT_VERSION') != null;
    const input: ExportInput = {
      generatedAt: new Date('2026-10-20T00:00:00Z'), appVersion: 'backtest',
      vehicles: [{ id: 'v', name: 'backtest', make: null, model: null, year: null, vin: null, plate: null, archived_at: null }],
      batteries: [{ id: fx.header.battery.id, vehicle_id: 'v', chemistry: chem, rated_cca: fx.header.battery.rated_cca,
        rated_ah: fx.header.battery.rated_ah, group_size: null, brand: null, installed_at: fx.header.battery.installed_at,
        baseline_resistance: null }],
      devices: [{ device_id: device, vehicle_id: 'v', firmware: null, transport: 'ble' }],
      cranks: { [device]: vs.map((v) => ({ ...v.app, batteryId: v.crank.batteryId })) },
      waveforms: {}, ocv: {}, samples: {}, rollups: {}, estimator: {}, alerts: [],
      ...(b45 ? { annotations: { [device]: anns } } : {}),
    } as ExportInput;
    const entries = buildExport({ ...DEFAULT_SELECTION, kinds: ['cranks'] }, input);
    const csv = new TextDecoder().decode(entries.find((e) => e.name.startsWith('cranks/'))!.data).split('\n');
    const head = csv[0].split(',');
    const col = (name: string) => head.indexOf(name);
    const derived = ['r_int_at25_arrhenius_ohm', 'r_int_at25_cdr_ohm', 'cca_from_r_arrhenius'].map(col);
    expect(derived.every((i) => i >= 0)).toBe(true);
    const rows = csv.slice(1).map((l) => l.split(','));
    const bySeq = (s: number) => rows.find((r) => r[col('seq')] === String(s))!;
    for (const s of GROUND_TEST_SEQS) expect(derived.map((i) => bySeq(s)[i])).toEqual(['', '', '']);
    // The frozen cranks get no normalised value either (no temperature, no normalisation).
    for (const s of FROZEN_SEQS) expect(derived.slice(0, 2).map((i) => bySeq(s)[i])).toEqual(['', '']);
    // ⚠️ THE PLAN'S REFUSAL PIN "#79-84 HAVE NO R IN THE EXPORT" (B2.2 recorded it NOT holding: two paths
    // printed the board's stored r_int for 5 of the six, #80's being null, with no flag beside it):
    //   1. src/domain/exportBuilder.ts, the archive's cranks CSV, column r_int_ohm_RAW;
    //   2. src/lib/export.ts buildCrankCsv, the per-crank CSV header line '# r_int_mohm'.
    // B4.5 FLAGS path 1 (the raw record is kept; r_int_raw_excluded names the reasons and dq_flags carries
    // the GROUND_TEST bit) and BLANKS path 2 (the value moves to '# r_int_mohm_excluded' with the reasons).
    // An UNFLAGGED cell is one a reader could take as a measurement: path 1 a non-empty r_int_ohm_RAW with
    // an empty r_int_raw_excluded or no GROUND_TEST bit; path 2 a non-blank '# r_int_mohm'. The refusal
    // holds when there are none (supersedes B2.2's one-way <= 5 bound, which recorded the defect).
    const GROUND_TEST_BIT = 256;
    const raw = GROUND_TEST_SEQS.filter((s) => bySeq(s)[col('r_int_ohm_RAW')] !== '');
    const unflaggedRaw = raw.filter((s) => {
      const r = bySeq(s);
      const ex = col('r_int_raw_excluded') >= 0 ? r[col('r_int_raw_excluded')] : '';
      const dq = col('dq_flags') >= 0 ? Number(r[col('dq_flags')]) : 0;
      return ex === '' || (dq & GROUND_TEST_BIT) === 0;
    });
    const perCrank = six.filter((v) => {
      const line = (buildCrankCsv as (...a: unknown[]) => string)(v.app, [], 'backtest', { annotations: anns, deviceId: device })
        .split('\n').find((l) => l.startsWith('# r_int_mohm,'))!;
      return line !== '# r_int_mohm,';
    }).map((v) => v.seq);
    // 3. src/domain/exportBuilder.ts graphs/<stem>-crank-<seq>.svg (B4.5 review round 2: the chart printed
    //    the board's r_int and its CCA estimate bare). Unflagged = a value cell for either that starts with a
    //    digit. The trace is a PLACEHOLDER (the fixture holds no waveforms): the value block is the record's.
    //    Main 5fb267f is n/a (C21), so the chart is only built on a B4.5 checkout.
    const svgUnflagged = !b45 ? [] : (() => {
      const pts = [{ tMs: 0, volts: 12.6, amps: 0 }, { tMs: 40, volts: 9, amps: -400 }];
      const g = buildExport({ ...DEFAULT_SELECTION, kinds: ['graphs'], crankSeqs: [...GROUND_TEST_SEQS] },
        { ...input, waveforms: { [device]: GROUND_TEST_SEQS.map((seq) => ({ seq, points: pts })) } });
      return GROUND_TEST_SEQS.filter((s) => {
        const e = g.find((x) => x.name.endsWith(`-crank-${s}.svg`));
        if (!e) return true; // a chart that was not written cannot be shown to hold the refusal
        const t = [...new TextDecoder().decode(e.data).matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
        const val = (label: string) => t[t.indexOf(label) + 1] ?? '';
        return /^\d/.test(val('Internal resistance (as measured)')) || /^\d/.test(val('Cranking amps (device estimate)'));
      });
    })();
    const either = GROUND_TEST_SEQS.filter((s) => unflaggedRaw.includes(s) || perCrank.includes(s) || svgUnflagged.includes(s));
    const spec = {
      algorithm: 'crank', unit: 'cranks with an unflagged R cell', direction: 'lower-is-better' as const,
      inSample: true, role: 'refusal' as const, threshold: { op: '==' as const, value: 0 }, baselineKey: 'crank.groundTestExportRCells', fixture: F733,
      note: 'Plan B2.2 refusal "#79-84 have no R in the export": B4.5 flags exportBuilder r_int_ohm_RAW (r_int_raw_excluded + dq_flags GROUND_TEST), blanks lib/export buildCrankCsv "# r_int_mohm" (value moved to "# r_int_mohm_excluded") and prints no r_int or device CCA on graphs/*-crank-<seq>.svg (the reasons instead).',
    };
    // main 5fb267f (C21 baseline mode) has no flag: recorded n/a there, never a claim either way. One
    // registration site, so the id stays a single literal (harnessCore: metric ids are unique).
    const register = b45 ? metric : (id: string, x: typeof spec) => metricNA(id, x);
    const m = register('crank.groundTestExportRCells', { ...spec, value: either.length, n: six.length, held: either.length === 0 });
    if (!b45) return;
    recordNote({
      id: 'crank.groundTestRawExportCells', algorithm: 'crank',
      text: `Plan B2.2 refusal "#79-84 have no R in the export": ${raw.length} of #79-84 keep the board's r_int in exportBuilder r_int_ohm_RAW (#${raw.join(', #')}), each flagged (r_int_raw_excluded, dq_flags GROUND_TEST); ${unflaggedRaw.length} unflagged; ${perCrank.length} in lib/export buildCrankCsv '# r_int_mohm'; ${svgUnflagged.length} with an r_int or device CCA printed on graphs/*-crank-<seq>.svg. The derived columns are blank.`,
    });
    // Every one of the five recorded values is still in the archive, flagged (raw kept as recorded).
    expect(raw).toEqual([79, 81, 82, 83, 84]);
    for (const s of raw) expect(bySeq(s)[col('r_int_raw_excluded')].split(';')).toEqual(expect.arrayContaining(['not-a-start', 'GROUND_TEST']));
    expect(unflaggedRaw).toEqual([]);
    expect(perCrank).toEqual([]);
    expect(svgUnflagged).toEqual([]);
    expect(assertMetric(m)).toBe(0);
  });
});

/* ================================================================ scatter */

describe('scatter of the three temperature treatments (population CV, the plan\'s convention)', () => {
  const cv3 = (s: readonly CrankVerdict[]) => [cvPct(s.map((v) => v.r)), cvPct(s.map((v) => v.r25Cdr)), cvPct(s.map((v) => v.r25Arr))];

  it('plan sets reproduced to ± 0.02: 68 admitted, 58 after 0.29, 15 rested starts', () => {
    // The plan's 58 "after 0.29" pools the four admitted 0.28/0.29-ambiguity cranks (#14, 15, 17, 18) with
    // revs 2-3; its 15 rested starts count #14, which B1.1's hole rule (round 1) made 'unknown' (19.8 h across
    // a 2 h log hole). Both are reproduced as plan pins; the compliant sets are pinned below.
    const after029 = admittedB22.filter((v) => v.rev !== 1);
    const rested15 = admittedB22.filter((v) => v.crank.ctx.rested8h === true || v.seq === 14);
    const spec = (set: CrankVerdict[], baselineKey: string) => {
      const got = cv3(set);
      return {
        algorithm: 'crank', unit: '% CV (CDR)', value: got[1], n: set.length, direction: 'lower-is-better' as const, inSample: true,
        baselineKey, fixture: F733, note: `raw ${got[0]!.toFixed(2)} / CDR ${got[1]!.toFixed(2)} / Arrhenius ${got[2]!.toFixed(2)} %`,
      };
    };
    const mA = metric('crank.cvPlanAdmitted', {
      ...spec(admittedB22, 'crank.cvPlanAdmitted'), threshold: { op: '<=', value: B22_ACCEPTANCE.cdrCvAdmittedPctMax },
    });
    const mB = metric('crank.cvPlanAfter029', spec(after029, 'crank.cvPlanAfter029'));
    const mC = metric('crank.cvPlanRested15', spec(rested15, 'crank.cvPlanRested15'));
    const cases: [typeof mA, CrankVerdict[], number, number[]][] = [
      [mA, admittedB22, 68, [3.18, 2.48, 13.65]],
      [mB, after029, 58, [2.53, 1.79, 14.53]],
      [mC, rested15, 15, [2.45, 2.42, 11.51]],
    ];
    for (const [m, set, n, want] of cases) {
      expect(set.length).toBe(n);
      assertMetric(m);
      cv3(set).forEach((g, i) => expect(Math.abs(g! - want[i])).toBeLessThanOrEqual(0.02));
    }
    expect(mA.pass).toBe(true);
  });

  it('acceptance bar: CDR CV on the admitted set <= 2.8 % (batch-2 set 2.477; B3.3\'s 67 below)', () => {
    const cdr = cvPct(admittedB22.map((v) => v.r25Cdr))!;
    expect(cdr).toBeCloseTo(2.4772, 3);
    expect(cdr).toBeLessThanOrEqual(B22_ACCEPTANCE.cdrCvAdmittedPctMax);
    // The admitted set is all scorable (nothing admitted from an excluded window), so it is also compliant.
    expect(scorable(admittedB22).length).toBe(68);
    // B3.3 acceptance ("B2.2's acceptance bars hold"), on the set B3.3 admits. [IN-SAMPLE REGRESSION PIN]
    const now = cvPct(admitted.map((v) => v.r25Cdr))!;
    const m = metric('crank.cvAdmittedB33', {
      algorithm: 'crank', unit: '% CV (CDR)', value: now, n: admitted.length, direction: 'lower-is-better', inSample: true,
      threshold: { op: '<=', value: B22_ACCEPTANCE.cdrCvAdmittedPctMax }, baselineKey: 'crank.cvAdmittedB33', fixture: F733,
      note: 'B3.3 admitted set (SOH-5 refuses #71): CDR CV against B2.2\'s 2.8 % bar.',
    });
    expect(assertMetric(m)).toBeLessThanOrEqual(B22_ACCEPTANCE.cdrCvAdmittedPctMax);
    expect(now).toBeCloseTo(B33 ? 2.490 : 2.477, 3);
    expect(scorable(admitted).length).toBe(admitted.length);
  });

  it('compliant: per capture revision (null never pooled), per segment, and the 14 rested starts by today\'s ctx', () => {
    const rows = ([1, null, 2, 3] as (number | null)[]).map((rv) => {
      const s = admittedB22.filter((v) => v.rev === rv);
      return [rv, s.length, ...cv3(s).map((x) => +x!.toFixed(2)), +(median(s.map((v) => v.r25Cdr))! * 1000).toFixed(3)];
    });
    expect(rows).toEqual([
      [1, 10, 1.58, 1.39, 6.70, 5.171],
      [null, 4, 0.70, 0.68, 8.03, 5.405],
      [2, 38, 2.06, 1.77, 14.67, 5.403],
      [3, 16, 3.49, 2.01, 14.46, 5.406],
    ]);
    const segB = admittedB22.filter((v) => appSegment(v.rev) === 'B');
    const m = metric('crank.cvSegmentB', {
      algorithm: 'crank', unit: '% CV (CDR)', value: cvPct(segB.map((v) => v.r25Cdr)), n: segB.length, direction: 'lower-is-better',
      inSample: true, baselineKey: 'crank.cvSegmentB', fixture: F733,
      note: 'C17-compliant "after 0.29": segment B (revs 2-3) only, the four ambiguity-window cranks left out.',
    });
    expect([segB.length, +assertMetric(m).toFixed(2), +cvPct(segB.map((v) => v.r))!.toFixed(2), +cvPct(segB.map((v) => v.r25Arr))!.toFixed(2)])
      .toEqual([54, 1.84, 2.61, 14.77]);
    const rested = admittedB22.filter((v) => v.crank.ctx.rested8h === true);
    expect([rested.length, ...cv3(rested).map((x) => +x!.toFixed(2))]).toEqual([14, 2.52, 2.48, 11.72]);
    // B3.3 SOH-7: the app's own rest class agrees with the fixture's rested8h on all 95 records.
    if (B33) expect(vs.filter((v) => (v.app.restClass === 'rested') !== (v.crank.ctx.rested8h === true)).map((v) => v.seq)).toEqual([]);
  });

  it('per temperature band: no admitted crank below 21 °C, and Arrhenius is what spreads the pooled set', () => {
    const rows = TEMP_BANDS.map((b) => {
      const s = admittedB22.filter((v) => tempBand(v.app.tempC) === b.id);
      return [b.id, s.length, ...(s.length > 1 ? cv3(s).map((x) => +x!.toFixed(2)) : [null, null, null])];
    });
    expect(rows).toEqual([
      ['<21', 0, null, null, null],
      ['21-35', 17, 2.31, 1.96, 6.32],
      ['35-50', 35, 2.92, 2.80, 5.36],
      ['>=50', 16, 1.78, 1.93, 7.49],
    ]);
    // Within a band Arrhenius scatters 5-7 %; pooled it is 13.65 %: its 1500 K slope over-corrects between bands.
    // Nothing here tests the cold curve: the only cranks under 21 °C are the frozen 19.63 °C ones, all refused.
    recordNeedsNewData({ id: 'crank.coldCoverage', algorithm: 'crank', text: 'No admitted 733a crank below 21 °C: the cold end of the CDR curve is untested by this fixture (winter data, a case thermistor).' });
  });
});

/* ================================================================ repeatability */

describe('back-to-back repeatability (pairs <= 20 min apart, raw app R)', () => {
  it('plan figure reproduced: 17 pairs, median 1.16 %, worst 3.30 % (includes #15-18 and #93-94)', () => {
    const p = backToBackPairs(vs, 'plan');
    const med = median(p.map((x) => x.dPct))!;
    const m = metric('crank.repeatPlanMedian', {
      algorithm: 'crank', unit: '% |ΔR|/mean', value: med, n: p.length, direction: 'lower-is-better', inSample: true,
      baselineKey: 'crank.repeatPlanMedian', fixture: F733, note: 'Plan B2.2: 17 pairs, median 1.16 %, worst 3.30 %.',
    });
    expect([p.length, +assertMetric(m).toFixed(2), +Math.max(...p.map((x) => x.dPct)).toFixed(2)]).toEqual([17, 1.16, 3.30]);
    // The plan's set includes pairs this package's own rules refuse: an ambiguity window and the ground test.
    expect(p.filter((x) => x.a.rev == null || x.a.exclusions.length > 0).map((x) => [x.a.seq, x.b.seq]))
      .toEqual([[15, 16], [16, 17], [17, 18], [93, 94]]);
    expect(p.some((x) => GROUND_TEST_SEQS.includes(x.a.seq) || GROUND_TEST_SEQS.includes(x.b.seq))).toBe(false);
  });

  it('compliant: 13 pairs, median 0.94 %, worst 3.30 %; no pair crosses a capture boundary; bars <= 1.5 / 4.0 %', () => {
    const p = backToBackPairs(vs);
    const med = median(p.map((x) => x.dPct))!;
    const worstD = Math.max(...p.map((x) => x.dPct));
    const m = metric('crank.repeatMedian', {
      algorithm: 'crank', unit: '% |ΔR|/mean', value: med, n: p.length, direction: 'lower-is-better', inSample: true,
      threshold: { op: '<=', value: B22_ACCEPTANCE.repeatMedianPctMax }, baselineKey: 'crank.repeatMedian', fixture: F733,
      note: 'Same-revision pairs of scorable cranks only (C17, plan B2.2 validation).',
    });
    const w = metric('crank.repeatWorst', {
      algorithm: 'crank', unit: '% |ΔR|/mean', value: worstD, n: p.length, direction: 'lower-is-better', inSample: true,
      threshold: { op: '<=', value: B22_ACCEPTANCE.repeatWorstPctMax }, baselineKey: 'crank.repeatWorst', fixture: F733,
    });
    expect([p.length, +assertMetric(m).toFixed(2), +assertMetric(w).toFixed(2)]).toEqual([13, 0.94, 3.30]);
    expect([m.pass, w.pass]).toEqual([true, true]);
    expect(p.every((x) => x.a.rev != null && x.a.rev === x.b.rev && x.a.exclusions.length === 0 && x.b.exclusions.length === 0)).toBe(true);
    // Per segment (never pooled across one): A has 3 pairs, B the other 10.
    expect(p.filter((x) => appSegment(x.a.rev) === 'A').map((x) => [x.a.seq, x.b.seq])).toEqual([[1, 2], [2, 3], [10, 11]]);
    expect(p.filter((x) => appSegment(x.a.rev) === 'B').length).toBe(10);
  });
});

/* ================================================================ board vs app */

describe('board r_int / app R - 1, by firmware era', () => {
  const ratio = (s: readonly CrankVerdict[]) => s.filter((v) => v.r != null && v.crank.rInt != null).map((v) => pct(v.crank.rInt!, v.r!));
  const era = (f: (fw: string) => boolean) => vs.filter((v) => v.firmware != null && f(v.firmware));

  it('plan figures reproduced: before 0.29 median 0.001 %, 0.29-0.30 0.002 %, 0.31+ 0.195 % (0.123-1.375 %, n = 29)', () => {
    const pre = ratio(era((f) => /^0\.2[0-8]\./.test(f) && !f.includes('/')));
    const mid = ratio(era((f) => /^0\.(29|30)\./.test(f) || f.includes('/')));
    const late = ratio(era((f) => /^0\.3[1-9]\./.test(f)));
    const m = metric('crank.boardVsAppPlan031', {
      algorithm: 'crank', unit: '% (r_int / app R - 1)', value: median(late), n: late.length, direction: 'none', inSample: true,
      baselineKey: 'crank.boardVsAppPlan031', fixture: F733,
      note: 'Plan B2.2 (includes the frozen / ground-test window #85-95): 0.31+ median 0.195 %, range 0.123-1.375 %, n = 29.',
    });
    expect([pre.length, +median(pre)!.toFixed(3)]).toEqual([13, 0.001]);
    expect([mid.length, +median(mid)!.toFixed(3)]).toEqual([47, 0.002]);
    // E34: the plan's figures are the pre-E34 definition (dV / |i_at_vmin| for every start). #76 and #93 are now loaded
    // starts, whose app R IS the board's r_int, so their ratio is 0 by definition (was +0.636 % and +1.27 %): the
    // median moves 0.195 -> 0.181 % and the least 0.123 -> 0. The plan's figures hold in baseline mode.
    expect([late.length, +assertMetric(m).toFixed(3), +Math.min(...late).toFixed(3), +Math.max(...late).toFixed(3)])
      .toEqual(E34 ? [29, 0.181, 0, 1.375] : [29, 0.195, 0.123, 1.375]);
  });

  it('compliant, per capture revision: rev 3 (0.31+) median 0.199 %, 0.123-0.636 %, n = 18', () => {
    const rows = ([1, null, 2, 3] as (number | null)[]).map((rv) => {
      const x = ratio(scorable(vs).filter((v) => v.rev === rv));
      return [rv, x.length, +median(x)!.toFixed(3), +Math.min(...x).toFixed(3), +Math.max(...x).toFixed(3)];
    });
    expect(rows).toEqual([
      [1, 12, 0.001, -0.007, 0.010], // 12, not 13: #4 (INTERLEAVED window, plan 4.2) is not scorable
      [null, 5, 0.005, -0.006, 0.009],
      [2, 42, 0.001, -0.008, 0.009],
      // E34: #76 (the +0.636 %) is a loaded start, its app R the board's r_int (ratio 0 by definition).
      E34 ? [3, 18, 0.187, 0, 0.59] : [3, 18, 0.199, 0.123, 0.636],
    ]);
    // The 1.375 % in the plan's range is #94, a REST_UNCERTAIN crank inside the ground-test window, where the
    // pre-crank current the board subtracts was read on the moved ground.
    const worst = ratio(vs.filter((v) => v.seq === 94));
    expect(+worst[0].toFixed(3)).toBe(1.375);
  });
});

/* ================================================================ state, capture, headroom */

describe('soaked starts, the capture-era step and the clip headroom', () => {
  const sc = scorable(vs);
  // Time since the engine ran is a 'time' quantity: plan 4.2's time kinds drop a crank from this split too.
  const scTimed = sc.filter((v) => v.timeExclusions.length === 0);
  const h = (v: CrankVerdict) => v.crank.ctx.hSinceEngine;
  const soakVsWarm = (s: readonly CrankVerdict[]) => {
    const soaked = s.filter((v) => v.crank.ctx.soaked === true);
    const warm = s.filter((v) => h(v) != null && h(v)! < 1);
    return { soaked: soaked.length, warm: warm.length, pct: pct(mean(soaked.map((v) => v.r))!, mean(warm.map((v) => v.r))!) };
  };

  it('soaked (6 h+) against warm (< 1 h) starts: +4.57 % compliant; the plan\'s +4.8 % sat between +4.72 and +4.86', () => {
    expect(scTimed.length).toBe(sc.length); // every time-excluded crank is already out of the scorable set
    const c = soakVsWarm(scTimed);
    const m = metric('crank.soakedVsWarm', {
      algorithm: 'crank', unit: '% mean raw R', value: c.pct, n: c.soaked + c.warm, direction: 'none', inSample: true,
      baselineKey: 'crank.soakedVsWarm', fixture: F733,
      note: 'Recorded (plan B2.2 "+4.8 %"): soaked = ctx.soaked, warm = hSinceEngine < 1 h, scorable cranks with no plan 4.2 time fault only.',
    });
    // 26 warm, not 27: #4 (09-29 01:12Z, inside an INTERLEAVED window, so its time base and temperature are
    // not measurements under plan 4.2) is out. It was +4.60 % with #4 in.
    expect([c.soaked, c.warm, +assertMetric(m).toFixed(2)]).toEqual([16, 26, 4.57]);
    // B3.3 review round 2: provenance 'restart-r-bias' (the one-sided low term on health read from restarts) is
    // this metric, to the reported precision. [IN-SAMPLE: one battery.]
    // (Read through tryModule: provenance.ts is not on main 5fb267f, so a static import would break baseline mode.)
    const bias = exported<number>('src/domain/provenance', 'RESTART_R_BIAS');
    if (bias !== undefined) expect(bias).toBeCloseTo(c.pct / 100, 4);
    // With the frozen-window restarts in (ctx groundTest/rail only removed) and with every crank that has an R:
    const loose1 = soakVsWarm(vs.filter((v) => v.r != null && !v.crank.ctx.groundTest && !v.crank.ctx.railFault));
    const loose2 = soakVsWarm(vs.filter((v) => v.r != null));
    // E34: loose2 takes every crank with an R, #76 and #93 among them, whose R now takes dI from the load already
    // flowing (+0.6 % and +1.3 %): 4.86 -> 4.82. The compliant figure above is unchanged.
    expect([+loose1.pct.toFixed(2), +loose2.pct.toFixed(2)]).toEqual(E34 ? [4.72, 4.82] : [4.72, 4.86]);
    // Per segment (C17): A has one soaked start, so only B says anything.
    const b = soakVsWarm(scTimed.filter((v) => appSegment(v.rev) === 'B'));
    expect([b.soaked, b.warm, +b.pct.toFixed(2)]).toEqual([15, 21, 4.50]);
  });

  it('capture-era step, recorded: rev 2 over rev 1 median +5.65 % raw, +4.48 % CDR; rev 3 over rev 2 +1.27 % raw, +0.07 % CDR', () => {
    const med = (rv: number, k: 'r' | 'r25Cdr') => median(admittedB22.filter((v) => v.rev === rv).map((v) => v[k]))!;
    const step = [pct(med(2, 'r'), med(1, 'r')), pct(med(2, 'r25Cdr'), med(1, 'r25Cdr')), pct(med(3, 'r'), med(2, 'r')), pct(med(3, 'r25Cdr'), med(2, 'r25Cdr'))];
    const m = metric('crank.captureStepRev2', {
      algorithm: 'crank', unit: '% median CDR R25', value: step[1], n: admittedB22.filter((v) => v.rev === 1 || v.rev === 2).length,
      direction: 'none', inSample: true, baselineKey: 'crank.captureStepRev2', fixture: F733,
      note: 'Recorded, not modelled: a ratio of medians, confounded with season and rest state (data review 4.5: +4.6 % with them controlled). B3.3 fits it.',
    });
    assertMetric(m);
    expect(step.map((x) => +x.toFixed(2))).toEqual([5.65, 4.48, 1.27, 0.07]);
  });

  it('clip headroom: the largest admitted |I| is 902.2 A, <= 0.98 x the 1200 A rail', () => {
    const RAIL_A = 1200; // the +1200 A front-end rail #79-84 sat at (data review 4.2)
    const maxI = Math.max(...admitted.map((v) => Math.max(Math.abs(v.app.iAtVmin ?? v.app.iPeak), Math.abs(v.app.iPeak))));
    const m = metric('crank.clipHeadroom', {
      algorithm: 'crank', unit: 'A', value: maxI, n: admitted.length, direction: 'none', inSample: true,
      threshold: { op: '<=', value: 0.98 * RAIL_A }, baselineKey: 'crank.clipHeadroom', fixture: F733,
    });
    expect(+assertMetric(m).toFixed(1)).toBe(902.2);
    expect(m.pass).toBe(true);
    expect(admitted.find((v) => Math.abs(v.app.iAtVmin!) === maxI)!.seq).toBe(11);
  });
});

describe('source rules', () => {
  it('this file and the helpers it uses read the app only through its own functions', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'test-support', 'backtest', 'sohBacktest.ts'), 'utf8');
    // The verdict is measurementRefusal; the resistance is internalResistance - never a re-statement.
    expect(src).toMatch(/refusal: measurementRefusal\(app, chem, anchor\)/);
    expect(src).toMatch(/const r = internalResistance\(app\)/);
  });
});
