/**
 * A PARTLY RECORDED record (sohEstimation.partlyRecorded) is not a measurement of its start, and nothing grades it.
 *
 * REAL DATA: Luke's board 1c8f5733cfae (2016 Camry, firmware 0.46.0), 2026-11-10 15:50 CST, the two rows as
 * stored in crank_events. #12 is a normal start. #13 came 2.25 s later, inside the ~1.6 s after every start in
 * which the sampler task writes the finished crank to flash and takes no conversions: the board resumed part-way
 * through a second starter-size draw (11.44 V, -133 A), triggered at once, and recorded only the tail and the
 * catch. Its flags 0xd44e carry LOST_LOG2 class 13 (4096-8191 conversions lost). The app kept it out of the
 * health figure only through REST_UNCERTAIN, and listed it as an ordinary start with an 11.38 V "dip".
 *
 * These are IN-SAMPLE PINS on those two records plus the flag boundary; the 3 / 4 / 8 controls are the classes
 * of every complete stamped start in the database (733a #106 is the class-8 one, flags 0x84c6).
 */
import { CFlag, Chemistry, type CrankEvent, type WaveformPoint } from '../src/device/contract';
import { lostClassFromFlags, stampCrankFlags } from '../src/device/codec';
import {
  computeSoh, internalResistance, isMeasurementGrade, measurementRefusal, measurementRefusalHint, partlyRecorded,
  PARTLY_RECORDED_MIN_LOST_CLASS, PARTLY_RECORDED_TEXT, provisionalSoh, resistanceTrendPoints, SOFT_REFUSALS,
} from '../src/domain/estimation';
import { crankQuality, isWeakCrank } from '../src/domain/crankQuality';
import { crankRRefusal } from '../src/domain/crankRRefusal';
import { crankShown } from '../src/domain/crankShown';
import { looseCrankVerdict, looseStartsCaption, recordIsNotAStart } from '../src/domain/looseStarts';
import { evaluateAlerts, type AlertContext } from '../src/domain/alerts';
import { REFUSAL_SHORT, staleHealthLine } from '../src/domain/vehicleView';
import { buildExport, type ExportInput } from '../src/domain/exportBuilder';
import { DEFAULT_SELECTION, type ExportSelection } from '../src/domain/exportSelection';
import { buildCrankCsv, rIntExclusions } from '../src/lib/export';

/** RFC 4180 (quoted fields, doubled quotes), as exportBuilderQualified.test.ts reads the archive. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let f = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(f); f = ''; }
    else if (ch === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (ch !== '\r') f += ch;
  }
  row.push(f);
  rows.push(row);
  return rows;
}

/** #12, as stored (seq is the re-keyed key: the board had renumbered, crankKey.ts). */
const START_12: CrankEvent = {
  seq: -1794347445000012, uptimeMs: 132640, epochS: 1794347445,
  vRest: 12.701275, vMin: 8.163, iPeak: -877.299988, durationMs: 1139, rInt: 0.005175, ccaEst: 1063, tempC: 29.13,
  sampleCount: 4443, flags: 0x4446, bucketMs: 0.256, prePoints: 976, vMax: 13.51611, iMax: 65.098862,
  iAtVmin: -877.299988, tVminMs: -4, tIpeakMs: -4, tRecoverMs: 618, tCatchMs: 626,
};
/** #13, as stored. */
const PARTIAL_13: CrankEvent = {
  seq: -1794347447000013, uptimeMs: 134894, epochS: 1794347447,
  vRest: 11.444347, vMin: 11.38, iPeak: -146, durationMs: 588, rInt: 0.005179, ccaEst: 819, tempC: 29.19,
  sampleCount: 2297, flags: 0xd44e, bucketMs: 0.256, prePoints: 336, vMax: 13.488577, iMax: 63.019615,
  iAtVmin: -146, tVminMs: -76, tIpeakMs: -76, tRecoverMs: 60, tCatchMs: 91,
};
/** #13 with its lost-sample class set to `cls` and every other bit kept: the control for each guard below. */
const withClass = (c: CrankEvent, cls: number): CrankEvent => ({ ...c, flags: (c.flags & ~0xf000) | (cls << 12) });
/** The same record as an ordinary class-4 record would carry it (#12's class). */
const AS_IF_COMPLETE = withClass(PARTIAL_13, 4);

/**
 * A trace for the weak / sustained judgement: pre-trigger history, then the cranking span to the catch at a
 * chosen voltage. The real #13 tail (cloud waveform, 2636 points) holds a mean of 12.16 V over the 356 points
 * isWeakCrank averages; `heldV` stands in for it.
 */
const trace = (c: CrankEvent, heldV: number): WaveformPoint[] => {
  const pts: WaveformPoint[] = [];
  for (let t = -80; t < 0; t += 2) pts.push({ tMs: t, volts: c.vRest, amps: -133 });
  for (let t = 0; t < (c.tCatchMs ?? 600); t += 1) pts.push({ tMs: t, volts: heldV, amps: -140 });
  for (let t = c.tCatchMs ?? 600; t < 600; t += 5) pts.push({ tMs: t, volts: 13.4, amps: 50 });
  return pts;
};

describe('partlyRecorded: LOST_LOG2 class 10 or more on a stamped record', () => {
  test('the threshold and the classes it separates (pinned)', () => {
    expect(PARTLY_RECORDED_MIN_LOST_CLASS).toBe(10);
    expect([0xd44e, 0x4446, 0x3446, 0x34c6, 0x84c6].map(lostClassFromFlags)).toEqual([13, 4, 3, 3, 8]);
  });

  test('#13 (0xd44e) is partly recorded; #12 (0x4446), 0x3446, 0x34c6 and 733a #106 (0x84c6, class 8) are not', () => {
    expect(partlyRecorded(PARTIAL_13)).toBe(true);
    expect(partlyRecorded({ flags: 0xd44e })).toBe(true);
    for (const f of [0x4446, 0x3446, 0x34c6, 0x84c6]) expect([f, partlyRecorded({ flags: f })]).toEqual([f, false]);
    expect(partlyRecorded(START_12)).toBe(false);
  });

  test('the boundary: 511 conversions lost (class 9) is not, 512 (class 10) is', () => {
    const at = (lostSamples: number) => stampCrankFlags(0x46, { captureRev: 4, lostSamples });
    expect([lostClassFromFlags(at(511)), partlyRecorded({ flags: at(511) })]).toEqual([9, false]);
    expect([lostClassFromFlags(at(512)), partlyRecorded({ flags: at(512) })]).toEqual([10, true]);
    expect(partlyRecorded({ flags: at(65535) })).toBe(true);
  });

  test('an unstamped record (capture rev 0) never is, whatever bits 12-15 hold; nor a record with no flags', () => {
    expect(partlyRecorded({ flags: 0xf04e })).toBe(false);
    expect(partlyRecorded({ flags: 0xd04e })).toBe(false);
    expect(partlyRecorded({ flags: 0 })).toBe(false);
    expect(partlyRecorded({ flags: null })).toBe(false);
    expect(partlyRecorded({})).toBe(false);
  });
});

describe('measurementRefusal: partly-recorded is a HARD refusal, ahead of the soft ones', () => {
  test('#13 is refused as partly-recorded, not merely rest-uncertain; #12 is admitted', () => {
    expect(PARTIAL_13.flags & CFlag.REST_UNCERTAIN).toBeTruthy();
    expect(measurementRefusal(PARTIAL_13, Chemistry.Flooded)).toEqual({ reason: 'partly-recorded' });
    expect(isMeasurementGrade(PARTIAL_13, Chemistry.Flooded)).toBe(false);
    expect(SOFT_REFUSALS).not.toContain('partly-recorded');
    // Control: the same record at #12's class is refused only softly.
    expect(measurementRefusal(AS_IF_COMPLETE, Chemistry.Flooded)).toEqual({ reason: 'rest-uncertain' });
    expect(measurementRefusal(START_12, Chemistry.Flooded)).toBeNull();
  });

  test('without REST_UNCERTAIN it is still refused hard (the record alone is enough)', () => {
    const quiet = { ...PARTIAL_13, flags: PARTIAL_13.flags & ~CFlag.REST_UNCERTAIN };
    expect(measurementRefusal(quiet, Chemistry.Flooded)).toEqual({ reason: 'partly-recorded' });
    // Control: its 11.44 V "rest" would otherwise be refused only by the SoC gate - another soft refusal.
    const control = measurementRefusal(withClass(quiet, 4), Chemistry.Flooded);
    expect(control?.reason).toBe('below-soc-gate');
    expect(SOFT_REFUSALS).toContain(control!.reason);
  });

  test('provisionalSoh (which reads past soft refusals) gives no figure from it', () => {
    const input = { cranks: [PARTIAL_13], ratedCca: 625, chemistry: Chemistry.Flooded, baselineResistance: null, installedAt: null, now: PARTIAL_13.epochS! + 60 };
    const soh = computeSoh(input);
    expect([soh.band, soh.cranksUsable]).toEqual(['unknown', 0]);
    expect(provisionalSoh(input, soh)).toBeNull();
    // Control - what the guard prevents: read past REST_UNCERTAIN, the same numbers give 0.44 mOhm and a
    // provisional health of 100 %, an "excellent" battery from a dip read part-way through the event.
    const asIf = { ...input, cranks: [AS_IF_COMPLETE] };
    const p = provisionalSoh(asIf, computeSoh(asIf));
    expect(p).not.toBeNull();
    expect([p!.source, Math.round(p!.soh * 100)]).toEqual(['soft', 100]);
  });

  test('computeSoh over both: only #12 counts', () => {
    const soh = computeSoh({ cranks: [PARTIAL_13, START_12], ratedCca: 625, chemistry: Chemistry.Flooded, baselineResistance: null, installedAt: null, now: PARTIAL_13.epochS! + 60 });
    expect(soh.cranksUsable).toBe(1);
  });

  test('the hint says why, and that it is not what the health figure uses', () => {
    const h = measurementRefusalHint({ reason: 'partly-recorded' });
    expect(h).toMatch(/^The monitor missed part of this event, so the rest, dip and current it recorded are not this start's and no resistance is taken from them\. /);
    // It names no cause: nothing checks that a previous start came just before the record (sohEstimation).
    expect(h).not.toMatch(/saving|previous start|most likely/);
    expect(h).toMatch(/NOT what the health figure above is based on/);
    expect(REFUSAL_SHORT['partly-recorded']).toBe('partly recorded by the monitor');
    const asOf = PARTIAL_13.epochS! - 20 * 86400;
    expect(staleHealthLine(asOf, [{ refusal: { reason: 'partly-recorded' } }], PARTIAL_13.epochS!))
      .toMatch(/1 refused, mostly partly recorded by the monitor\.$/);
  });
});

describe('no resistance, no CCA, no trend point', () => {
  test('internalResistance: none from #13; #12 keeps its 5.17 mOhm', () => {
    expect(internalResistance(PARTIAL_13)).toBeNull();
    // Control: the same numbers as a complete record would be divided into 0.44 mOhm, a tenth of #12's.
    expect(internalResistance(AS_IF_COMPLETE)! * 1000).toBeCloseTo((11.444347 - 11.38) / 146 * 1000, 9);
    expect(internalResistance(START_12)! * 1000).toBeCloseTo((12.701275 - 8.163) / 877.299988 * 1000, 9);
  });

  test('the resistance chart plots #12 only', () => {
    const pts = resistanceTrendPoints([START_12, PARTIAL_13], { chemistry: Chemistry.Flooded });
    expect(pts.map((p) => p.seq)).toEqual([START_12.seq]);
  });

  test('the one R-refusal rule and the summaries: "partly recorded", no R, the current withheld', () => {
    expect(crankRRefusal(PARTIAL_13)).toBe('partly recorded');
    expect(crankRRefusal(START_12)).toBeNull();
    const s = crankShown(PARTIAL_13);
    expect([s.partlyRecorded, s.rOhm, s.rQ, s.rWhy, s.currentExcluded, s.currentNote])
      .toEqual([true, null, null, 'partly recorded', true, 'partly recorded']);
    const s12 = crankShown(START_12);
    expect([s12.partlyRecorded, s12.currentExcluded, s12.rOhm != null]).toEqual([false, false, true]);
  });
});

describe('no grade: neither weak nor normal, in the list or the alerts', () => {
  test('isWeakCrank gives no verdict on #13, whatever its trace says', () => {
    // The real tail held 12.16 V: before this it read "Normal".
    expect(isWeakCrank(PARTIAL_13, trace(PARTIAL_13, 12.16))).toBeNull();
    expect(isWeakCrank(AS_IF_COMPLETE, trace(AS_IF_COMPLETE, 12.16))).toBe(false);
    // And a tail under the 9.6 V floor is not "Weak" either.
    expect(isWeakCrank(PARTIAL_13, trace(PARTIAL_13, 9.0))).toBeNull();
    expect(isWeakCrank(AS_IF_COMPLETE, trace(AS_IF_COMPLETE, 9.0))).toBe(true);
    expect(crankQuality(AS_IF_COMPLETE, trace(AS_IF_COMPLETE, 9.0)).points).toBeGreaterThan(0);
  });

  const ctx = (crank: CrankEvent, wave: WaveformPoint[]): AlertContext => ({
    vehicleName: 'Camry', telemetry: null, socState: null, soh: null,
    recentCranks: [crank], installedAt: null, lastSeenAt: null, lastCrankWave: wave,
  } as AlertContext);

  test('no weak-start alert from a partly recorded tail', () => {
    const kinds = (c: CrankEvent) => evaluateAlerts(ctx(c, trace(c, 9.0))).map((a) => a.kind);
    expect(kinds(PARTIAL_13)).not.toContain('crank_weak');
    expect(kinds(AS_IF_COMPLETE)).toContain('crank_weak');
  });

  test('a partly recorded no-start still raises "failed to start", without quoting its lowest voltage as the fall', () => {
    const noStart = { ...PARTIAL_13, flags: PARTIAL_13.flags | CFlag.NO_START, tCatchMs: null };
    const a = evaluateAlerts(ctx(noStart, [])).find((x) => x.kind === 'no_start');
    expect(a?.severity).toBe('critical');
    // It says what the monitor saw (no catch), not that the engine did not catch: the catch arms only on a 50 A
    // draw seen inside the record, and this record is missing part of the event.
    expect(a?.body).toBe('The monitor did not see the engine catch. It missed part of this crank, so it may have missed the catch too, and it has no figure for how far the voltage fell.');
    expect(a?.body).not.toContain('11.4 V');
    const control = evaluateAlerts(ctx(withClass(noStart, 4), [])).find((x) => x.kind === 'no_start');
    expect(control?.severity).toBe('critical');
    expect(control?.body).toContain('The starter turned but the engine did not catch. Terminal voltage fell to 11.4 V.');
  });

  test('outside a drive it is listed as a start (it was a starter-size draw), not as a full measurement', () => {
    expect(recordIsNotAStart(PARTIAL_13)).toBe(false);
    const v = looseCrankVerdict(PARTIAL_13, [], '1c8f5733cfae', false);
    expect(v).toEqual({ start: true, why: 'not a full crank measurement - partly recorded' });
    expect(looseStartsCaption([v])).toMatch(/None of them is a full crank measurement; each says why\.$/);
  });
});

describe('the exports keep the record and flag it', () => {
  test('the crank CSV blanks the board\'s r_int and says why', () => {
    expect(rIntExclusions(PARTIAL_13)).toEqual(['partly-recorded']);
    expect(rIntExclusions(START_12)).toEqual([]);
    const csv = buildCrankCsv(PARTIAL_13, [], 'Camry');
    expect(csv).toContain('# r_int_mohm,\n');
    expect(csv).toContain('# r_int_mohm_excluded,5.179,partly-recorded   board value, NOT a measurement');
    expect(csv).toContain('# v_min_v,11.380');
  });

  test('the archive\'s crank file: refused partly-recorded, the board\'s r_int flagged, no derived figure', () => {
    const sel: ExportSelection = { ...DEFAULT_SELECTION, kinds: ['cranks'] as ExportSelection['kinds'] };
    const at = PARTIAL_13.epochS!;
    const input: ExportInput = {
      generatedAt: new Date('2026-11-10T22:00:00Z'), appVersion: 'test',
      vehicles: [{ id: 'v1', name: 'Camry', make: null, model: null, year: null, vin: null, plate: null, archived_at: null }],
      batteries: [{ id: 'b1', vehicle_id: 'v1', chemistry: 0, rated_cca: 625, rated_ah: 55, group_size: null, brand: null, installed_at: at - 86400 * 30, baseline_resistance: null }],
      devices: [{ device_id: '1c8f5733cfae', vehicle_id: 'v1', firmware: '0.46.0', transport: 'ble', zeroed: 0 }],
      cranks: { '1c8f5733cfae': [{ ...PARTIAL_13, batteryId: 'b1' }, { ...START_12, batteryId: 'b1' }] as any },
      waveforms: {}, ocv: { '1c8f5733cfae': [] }, samples: { '1c8f5733cfae': [] }, rollups: { '1c8f5733cfae': [] },
      estimator: { '1c8f5733cfae': [] }, alerts: [],
    } as unknown as ExportInput;
    const file = buildExport(sel, input).find((e) => /^cranks\/.*\.csv$/.test(e.name))!;
    const [head, ...rows] = parseCsv(new TextDecoder().decode(file.data).trim());
    const col = (seq: number, c: string) => rows.find((r) => r[head.indexOf('seq')] === String(seq))![head.indexOf(c)];
    expect(col(PARTIAL_13.seq, 'refusal_reason')).toBe('partly-recorded');
    expect(col(PARTIAL_13.seq, 'r_int_raw_excluded')).toBe('partly-recorded');
    expect(col(PARTIAL_13.seq, 'r_app_ohm')).toBe('');
    expect(col(PARTIAL_13.seq, 'cca_from_r_cdr')).toBe('');
    expect(col(PARTIAL_13.seq, 'r25_cdr_unadmitted')).toBe('');
    expect(col(START_12.seq, 'r_int_raw_excluded')).toBe('');
    expect(col(START_12.seq, 'r_app_ohm')).not.toBe('');
  });
});

test('the screens\' sentence names no cause', () => {
  expect(PARTLY_RECORDED_TEXT).toBe('Partly recorded: the monitor missed part of this event, so its dip, current and resistance are not measurements of this start.');
});
