/**
 * The B1.3 detectors, on real rows and on synthetic ones.
 *
 * ⚠️ LABELS. Every assertion on fixtures/dq_2026-10-20.json is an IN-SAMPLE
 * REGRESSION PIN: the thresholds were chosen knowing these faults, so passing
 * shows the detectors find what the dataset review found, not that they
 * generalise. The synthetic spike perturbation (200 spikes of 6-40 C on a clean
 * real stretch) is the only generalisation check here, and it is synthetic.
 * Universality rests on construction: the rail threshold is full scale from
 * the board's own shunt, the spike threshold is in degrees, not in samples.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import FX from './fixtures/dq_2026-10-20.json';
import {
  CONTINUATION_UPDATED_AT, KNOWN_ANNOTATIONS, KNOWN_CONTINUATIONS, TEMP_FROZEN_733A_SEED, annotationId, excludedAt, knownAnnotationRow,
  knownContinuationRow, type DqAnnotation,
} from '../src/domain/dataQuality';
import { detectRail, shuntInForce } from '../src/lib/dq/detectRail';
import { BOOT_DRIFT_PPM, detectBootBurst, faultBoots } from '../src/lib/dq/detectBootBurst';
import { detectSpike, spikeIndices } from '../src/lib/dq/detectSpike';
import { detectStuckReported } from '../src/lib/dq/detectStuckReported';
import { detectAbsent } from '../src/lib/dq/detectAbsent';
import { detectCalibrationChange } from '../src/lib/dq/detectCalibrationChange';
import { FROZEN_LOOKBACK_S, FROZEN_RULE_MAX_S, detectFrozen } from '../src/lib/dq/detectFrozen';
import { mergeCandidates } from '../src/lib/dq';
import type { DetectorInput, DqCalibrationRead, DqCandidate, DqSample } from '../src/lib/dq/types';
import { RawFlag } from '../src/device/contract';

type Repo = typeof import('../src/db');
type Dq = typeof import('../src/lib/dq');
function fresh(): { DB: Repo; dq: Dq } {
  let DB!: Repo; let dq!: Dq;
  jest.isolateModules(() => { DB = require('../src/db'); dq = require('../src/lib/dq'); });
  return { DB, dq };
}

const A = '441d644f733a';
const F = '441d644f7402';
const NOW = 1_792_600_000;

const samples = (rows: (number | null)[][]): DqSample[] =>
  rows.map(([epoch_s, volts, amps, temp_c]) => ({ epoch_s: epoch_s!, volts: volts!, amps: amps!, temp_c }))
    .sort((a, b) => a.epoch_s - b.epoch_s);
const cal = (rows: (number | null)[][]): DqCalibrationRead[] =>
  rows.map(([read_at, zero_counts, v_gain_ppm, v_offset_uv, shunt_micro_ohm, zeroed]) =>
    ({ read_at: read_at!, zero_counts, v_gain_ppm, v_offset_uv, shunt_micro_ohm, zeroed }));
const seeds = (dev: string): DqAnnotation[] =>
  KNOWN_ANNOTATIONS.filter((k) => k.device_id === dev).map((k) => knownAnnotationRow(k, NOW));
const undelta = (d: number[]) => d.reduce<number[]>((out, x, i) => (out.push(i ? out[i - 1] + x : x), out), []);

function input(over: Partial<DetectorInput>): DetectorInput {
  return {
    deviceId: A, fromS: 0, toS: Number.MAX_SAFE_INTEGER, samples: [], cranks: [], linkEvents: [],
    estimator: [], calibration: [], annotations: [], ...over,
  };
}

const A733 = FX.a733;
const CRANKS = A733.cranks.map(([seq, epochS, iAtVmin]) => ({ seq: seq as number, epochS: epochS as number, iAtVmin: iAtVmin as number }));
const UPS = A733.ups.map(([epoch_s, reset_reason, uptime_ms]) => ({ epoch_s: epoch_s as number, event: 'up', reset_reason, uptime_ms }));

describe('the fixture is what it says (provenance pins)', () => {
  test('733a: 87,433 rows; only 5 reach 50 A and every other row stays under 48.8 A', () => {
    expect(A733.rowCount).toBe(87_433);
    expect(A733.railCandidates).toHaveLength(5);
    expect(A733.maxAbsAmpsOtherRows).toBeLessThan(50);
    expect(FX.f402.rowCount).toBe(9_651);
    expect(undelta(FX.f402.lowVoltEpochsDelta).length + undelta(FX.f402.validVoltEpochsDelta).length).toBe(9_651);
  });
});

describe('RAIL (in-sample regression pin)', () => {
  const calA = cal(A733.calibration);

  test('every 733a calibration read reports 100 uOhm, so full scale is 1,200 A and the bar 1,140 A', () => {
    expect(new Set(A733.calibration.map((c) => c[4]))).toEqual(new Set([100]));
    expect(shuntInForce(calA, 1_792_292_000)).toBe(100);
  });

  test('over all 87,433 733a rows: exactly the two logged +1200 A rows (board 10-18 02:52:23 and 02:52:42)', () => {
    // The candidates are every row at 50 A or more; all the rest are under
    // 48.8 A (pinned above), far below 0.95 x 1,200 A, so they cannot be RAIL.
    const out = detectRail(input({ samples: samples([...A733.railCandidates, ...A733.window1018]), calibration: calA }));
    const rows = out.filter((c) => c.params?.seq == null).map((c) => c.from_s);
    expect([...new Set(rows)].sort()).toEqual([1792291943, 1792291962]);
  });

  test('crank records: exactly #79-84 (i_at_vmin +1200 A), and no other crank', () => {
    const out = detectRail(input({ cranks: CRANKS, calibration: calA }));
    expect(out.map((c) => c.params?.seq)).toEqual([79, 80, 81, 82, 83, 84]);
    // The largest real crank is 902 A: 75 % of the rail.
    const real = A733.cranks.filter(([seq]) => (seq as number) < 79 || (seq as number) > 84);
    expect(Math.max(...real.map((c) => Math.abs(c[4] as number)))).toBeLessThan(0.8 * 1200);
  });

  test('a crank (I < 0, V < 10.5 V) at the rail is a crank; the bar follows the shunt', () => {
    const s = (v: number, a: number) => samples([[1000, v, a, 20]]);
    expect(detectRail(input({ samples: s(8.0, -1190) }))).toHaveLength(0);     // a crank
    expect(detectRail(input({ samples: s(11.0, -1190) }))).toHaveLength(1);    // pinned negative, volts fine
    expect(detectRail(input({ samples: s(12.6, 1139) }))).toHaveLength(0);
    expect(detectRail(input({ samples: s(12.6, 1140) }))).toHaveLength(1);
    // A 200 uOhm shunt halves full scale: 570 A is now the rail.
    const c200 = cal([[0, null, null, null, 200, 0]]);
    expect(detectRail(input({ samples: s(12.6, 570), calibration: c200 }))).toHaveLength(1);
    expect(detectRail(input({ samples: s(12.6, 569), calibration: c200 }))).toHaveLength(0);
  });
});

describe('BOOT_BURST (in-sample regression pin)', () => {
  test('one fault boot per boot: the 10-18 WDT is reported on 8 ups and is one boot at phone 02:56:44Z', () => {
    expect(UPS.filter((u) => u.reset_reason === 7)).toHaveLength(8);
    const boots = faultBoots(UPS);
    const wdt = boots.filter((b) => b.resetReason === 7);
    expect(wdt.map((b) => b.bootTrueS)).toEqual([1792292204]);
    // Every 'up' with a fault code is accounted for by one of the boots.
    for (const u of UPS.filter((x) => [4, 5, 6, 7, 9].includes(x.reset_reason as number))) {
      const t = u.epoch_s - (u.uptime_ms as number) / 1000;
      expect(boots.some((b) => Math.abs(b.bootTrueS - t) <= 10)).toBe(true);
    }
  });

  test('with the CLOCK_SHIFTED seed it covers board 02:52:23-02:58:00 on 10-18', () => {
    const shift = seeds(A).filter((a) => a.kind === 'CLOCK_SHIFTED');
    const c = detectBootBurst(input({ linkEvents: UPS, annotations: shift })).find((x) => x.params?.reset_reason === 7)!;
    expect(c.from_s).toBe(1792291943);
    expect(c.to_s).toBe(1792291943 + 360);
    expect(c.from_s).toBeLessThanOrEqual(1792291943);
    expect(c.to_s).toBeGreaterThanOrEqual(1792292280);
  });

  test('SW and power-on reboots are not bursts', () => {
    const out = detectBootBurst(input({ linkEvents: [
      { epoch_s: 5000, event: 'up', reset_reason: 3, uptime_ms: 1000 },
      { epoch_s: 6000, event: 'up', reset_reason: 1, uptime_ms: 1000 },
      { epoch_s: 7000, event: 'down', reset_reason: 7, uptime_ms: 1000 },
      { epoch_s: 8000, event: 'up', reset_reason: 9, uptime_ms: 2000 },
    ] }));
    expect(out.map((c) => [c.from_s, c.params?.reset_reason])).toEqual([[7998, 9]]);
  });

  test('a boot re-reported for days is one boot although phone minus uptime drifts past BOOT_SAME_S (review note)', () => {
    // 733a drifted 6.1 s over 147.5 h of uptime; here 1.2 s a day for 12 days (14.4 s).
    const T0 = 1_800_000_000;
    const ups = [{ epoch_s: T0 + 30, event: 'up', reset_reason: 7, uptime_ms: 30_000 }];
    for (let d = 1; d <= 12; d++) {
      const p = T0 + d * 86_400 + 100;
      ups.push({ epoch_s: p, event: 'up', reset_reason: 7, uptime_ms: Math.round((p - T0 - 1.2 * d) * 1000) });
    }
    expect(faultBoots(ups)).toEqual([{ bootTrueS: T0, resetReason: 7, uptimeMs: 30_000 }]);
    // A real second fault boot after the last report is still its own boot, and so is
    // one 30 s after the first boot once the board had been seen up past it.
    const last = ups[ups.length - 1].epoch_s;
    const next = [...ups, { epoch_s: last + 500, event: 'up', reset_reason: 7, uptime_ms: 400_000 }];
    expect(faultBoots(next).map((b) => b.bootTrueS)).toEqual([T0, last + 100]);
    const quick = [{ epoch_s: T0 + 20, event: 'up', reset_reason: 4, uptime_ms: 20_000 },
      { epoch_s: T0 + 60, event: 'up', reset_reason: 4, uptime_ms: 30_000 }];
    expect(faultBoots(quick).map((b) => b.bootTrueS)).toEqual([T0, T0 + 30]);
  });

  test('a crystal drifting the other way (computed boot moves EARLIER) is one boot too (review round 3 note)', () => {
    // -1.2 s a day for 14 days: past BOOT_SAME_S after 9 days. Before this
    // round it split into 2 boots.
    const T0 = 1_800_000_000;
    const ups = [{ epoch_s: T0 + 30, event: 'up', reset_reason: 7, uptime_ms: 30_000 }];
    for (let d = 1; d <= 14; d++) {
      const p = T0 + d * 86_400 + 100;
      ups.push({ epoch_s: p, event: 'up', reset_reason: 7, uptime_ms: Math.round((p - T0 + 1.2 * d) * 1000) });
    }
    expect(faultBoots(ups)).toEqual([{ bootTrueS: T0, resetReason: 7, uptimeMs: 30_000 }]);
    // The bound is BOOT_SAME_S + BOOT_DRIFT_PPM of the uptime between them (50 ppm,
    // 4.3 s a day): a report claiming a boot 60 s earlier one day on is another boot,
    // and so is one of another reason, which never joins by drift.
    expect(BOOT_DRIFT_PPM).toBe(50);
    const far = [ups[0], { epoch_s: T0 + 86_400, event: 'up', reset_reason: 7, uptime_ms: (86_400 + 60) * 1000 }];
    expect(faultBoots(far).map((b) => b.bootTrueS)).toEqual([T0 - 60, T0]);
    const near = [ups[0], { epoch_s: T0 + 86_400, event: 'up', reset_reason: 7, uptime_ms: (86_400 + 14) * 1000 }];
    expect(faultBoots(near).map((b) => b.bootTrueS)).toEqual([T0]);
    const other = [ups[0], { epoch_s: T0 + 86_400, event: 'up', reset_reason: 4, uptime_ms: (86_400 + 14) * 1000 }];
    expect(faultBoots(other).map((b) => b.bootTrueS)).toEqual([T0 - 14, T0]);
  });

  test('merged with the seeds, the analyst\'s burst stands and the detector adds no second row', () => {
    const anns = seeds(A);
    const c = detectBootBurst(input({ linkEvents: UPS, annotations: anns }));
    const rows = mergeCandidates(A, c, anns, NOW);
    expect(rows.filter((r) => r.kind === 'BOOT_BURST' && Math.abs(r.from_s - 1792291943) <= 10)).toEqual([]);
    for (const t of [1792291943, 1792292100, 1792292280]) expect(excludedAt(anns, A, t, 'temperature')).toBe(true);
  });
});

describe('TEMP_INVALID spike (in-sample pin, then synthetic evidence)', () => {
  test('contains the 41.25 C row at board 10-18 11:06:56Z (21.5 C from 19.75, 21.62 C from 19.63)', () => {
    const xs = samples(A733.spikeWindow);
    const out = detectSpike(input({ samples: xs }));
    expect(out.map((c) => c.from_s)).toContain(1792321616);
    expect(out.find((c) => c.from_s === 1792321616)!.params).toEqual({ temp_c: 41.25, prev_c: 19.75, next_c: 19.63 });
    expect(out).toHaveLength(1);
  });

  test('a clean real stretch (733a 10-17 00:00-12:00Z, 3,063 rows) has no spike', () => {
    expect(A733.cleanStretch).toHaveLength(3063);
    expect(spikeIndices(samples(A733.cleanStretch))).toEqual([]);
  });

  test('200 synthetic single-row spikes of 6-40 C on that stretch are all flagged; 1.7 C ones are not', () => {
    const base = samples(A733.cleanStretch);
    let seed = 20261020;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const eligible = base.map((_, i) => i).filter((i) => i > 0 && i < base.length - 1 && base[i].temp_c != null
      && spikeIndices(base.map((r, j) => (j === i ? { ...r, temp_c: r.temp_c! + 40 } : r)), base[i].epoch_s, base[i].epoch_s).length === 1);
    expect(eligible.length).toBeGreaterThan(2500);
    let flagged = 0, small = 0;
    for (let n = 0; n < 200; n++) {
      const i = eligible[Math.floor(rnd() * eligible.length)];
      const mag = 6 + rnd() * 34;
      const sign = rnd() < 0.5 ? -1 : 1;
      const spiked = base.map((r, j) => (j === i ? { ...r, temp_c: r.temp_c! + sign * mag } : r));
      if (spikeIndices(spiked).includes(i) && spikeIndices(spiked).length === 1) flagged++;
      const tiny = base.map((r, j) => (j === i ? { ...r, temp_c: r.temp_c! + sign * 1.7 } : r));
      small += spikeIndices(tiny).length;
    }
    expect(flagged).toBe(200);
    expect(small).toBe(0);
  });

  test('neighbours are walked across null rows through a contiguous log, never across a hole', () => {
    const s = (rows: (number | null)[][]) => spikeIndices(samples(rows));
    expect(s([[0, 12.6, 0, 20], [60, 12.6, 0, null], [120, 12.6, 0, 40], [180, 12.6, 0, null], [240, 12.6, 0, 20]])).toEqual([2]);
    // A 200 s hole before it: no left neighbour, so it is not judged.
    expect(s([[0, 12.6, 0, 20], [200, 12.6, 0, 40], [260, 12.6, 0, 20]])).toEqual([]);
    // Off from one neighbour only: a step, not a spike.
    expect(s([[0, 12.6, 0, 20], [60, 12.6, 0, 30], [120, 12.6, 0, 29]])).toEqual([]);
    // Exactly 5.0 C is not more than 5.0 C.
    expect(s([[0, 12.6, 0, 20], [60, 12.6, 0, 25], [120, 12.6, 0, 20]])).toEqual([]);
  });
});

describe('BENCH (in-sample pin): 2,812 of 2,812 7402 rows below 6 V are BENCH', () => {
  const anns = seeds(F);
  test('every low-voltage row is covered, and no valid-voltage row is', () => {
    const low = undelta(FX.f402.lowVoltEpochsDelta);
    const ok = undelta(FX.f402.validVoltEpochsDelta);
    expect(low).toHaveLength(2812);
    expect(low.filter((t) => excludedAt(anns, F, t, 'voltage_abs'))).toHaveLength(2812);
    expect(ok.filter((t) => excludedAt(anns, F, t, 'voltage_abs'))).toEqual([]);
  });
});

describe('TEMP_STUCK_REPORTED', () => {
  const read = (read_at: number, flags: number | null, firmware: string | null = '0.33.0') => ({ read_at, flags, firmware });
  test('from the first read with the bit to the first without; still set = open', () => {
    const S = RawFlag.TEMP_STUCK | RawFlag.ESTIMATORS_RAN;
    const out = detectStuckReported(input({ estimator: [
      read(100, 1), read(200, S), read(300, S), read(400, 1), read(500, S), read(600, null), read(700, S),
    ] }));
    expect(out.map((c) => [c.from_s, c.to_s])).toEqual([[200, 400], [500, null]]);
  });

  test('a read from firmware known to predate 0.33.0 says nothing; unknown firmware is trusted', () => {
    const out = detectStuckReported(input({ estimator: [
      read(100, RawFlag.TEMP_STUCK, '0.31.2'), read(200, 0, '0.31.2'), read(300, RawFlag.TEMP_STUCK, null),
    ] }));
    expect(out.map((c) => [c.from_s, c.to_s])).toEqual([[300, null]]);
  });
});

describe('TEMP_ABSENT', () => {
  const row = (t: number, temp: number | null, v = 12.6): (number | null)[] => [t, v, -0.3, temp];
  test('30 min of valid volts with no temperature; open at the newest row; a hole or a reading ends it', () => {
    const rows = [row(0, 20)];
    for (let t = 60; t <= 1860; t += 60) rows.push(row(t, null));   // 1,800 s of nulls
    rows.push(row(1920, 20));
    for (let t = 5000; t <= 5000 + 1740; t += 60) rows.push(row(t, null)); // 1,740 s: too short
    rows.push(row(9000, 20));
    for (let t = 9060; t <= 9060 + 3600; t += 60) rows.push(row(t, null)); // still going
    const out = detectAbsent(input({ samples: samples(rows) }));
    expect(out.map((c) => [c.from_s, c.to_s])).toEqual([[60, 1860], [9060, null]]);
  });

  test('a bench row (V < 6) neither counts nor breaks a run; the 733a lead-up nulls are too short', () => {
    expect(detectAbsent(input({ samples: samples(A733.spikeWindow) }))).toEqual([]);
    const rows: (number | null)[][] = [];
    for (let t = 0; t <= 1800; t += 60) rows.push(row(t, null, t === 900 ? 0.003 : 12.6));
    rows.push(row(1860, 20));
    expect(detectAbsent(input({ samples: samples(rows) })).map((c) => [c.from_s, c.to_s])).toEqual([[0, 1800]]);
  });
});

describe('CALIBRATION_CHANGE (in-sample pin)', () => {
  test('733a: none over 86 reads; 7402: the three bench zeroings', () => {
    expect(detectCalibrationChange(input({ calibration: cal(A733.calibration) }))).toEqual([]);
    const out = detectCalibrationChange(input({ deviceId: F, calibration: cal(FX.f402.calibration) }));
    expect(out.map((c) => [c.from_s, c.params?.changed])).toEqual([
      [1790890828, ['zero_counts', 'zeroed']], [1790897179, ['zero_counts']], [1790897367, ['zero_counts']],
    ]);
  });

  test('NULL is "not reported": a field compares with the last read that reported it', () => {
    const c = cal([[1, null, 0, 0, 100, 0], [2, 500, 0, 0, 100, 0], [3, null, 0, 0, 100, 0], [4, 500, 0, 0, 100, 1], [5, 700, 0, 0, 100, 1]]);
    expect(detectCalibrationChange(input({ calibration: c })).map((x) => [x.from_s, x.params?.changed]))
      .toEqual([[4, ['zeroed']], [5, ['zero_counts']]]);
  });
});

test('detectFrozen is the stub B1.6 replaces', () => {
  expect(detectFrozen(input({ samples: samples(A733.spikeWindow) }))).toEqual([]);
});

describe('mergeCandidates', () => {
  const absent = (from: number, to: number | null) => ({
    kind: 'TEMP_ABSENT' as const, from_s: from, to_s: to, params: null, detector: 'detectAbsent', detector_version: 1, extendable: true,
  });
  const stored = (from: number, to: number | null, over: Partial<DqAnnotation> = {}): DqAnnotation => ({
    id: annotationId(A, 'TEMP_ABSENT', from), device_id: A, kind: 'TEMP_ABSENT', from_s: from, to_s: to, source: 'detector',
    detector: 'detectAbsent', detector_version: 1, params: null, note: null, retracted_at: null, created_at: 1, updated_at: 1, ...over,
  });

  test('an open run is extended in place, then closed by the rows that end it', () => {
    expect(mergeCandidates(A, [absent(500, null)], [stored(100, null)], NOW).map((r) => [r.from_s, r.to_s])).toEqual([[100, null]]);
    expect(mergeCandidates(A, [absent(500, 4000)], [stored(100, null)], NOW).map((r) => [r.from_s, r.to_s])).toEqual([[100, 4000]]);
  });

  test('a run found to start earlier is its own row and closes the stale open one', () => {
    const rows = mergeCandidates(A, [absent(50, 4000)], [stored(100, null)], NOW);
    expect(rows.map((r) => [r.from_s, r.to_s]).sort()).toEqual([[100, 4000], [50, 4000]]);
  });

  test('open, then an earlier open run, then closed: no open row is left (review round 3 note)', () => {
    const first = [stored(100, null)];
    const two = mergeCandidates(A, [absent(50, null)], first, NOW);
    const after2 = [...first, ...two];
    expect(after2.filter((r) => r.to_s == null).map((r) => r.from_s).sort()).toEqual([100, 50]);
    // The closing run starts in the earlier row: the host path closes the later open row too.
    const closed = mergeCandidates(A, [absent(50, 4000)], after2, NOW + 60);
    const byId = new Map([...after2, ...closed].map((r) => [r.id, r]));
    expect([...byId.values()].filter((r) => r.to_s == null)).toEqual([]);
    expect(excludedAt([...byId.values()], A, 1e9, 'temperature')).toBe(false);
    expect(excludedAt([...byId.values()], A, 3000, 'temperature')).toBe(true);
    // Hosted by the LATER row (candidate starting after both): the earlier open row
    // hosts it, and the one starting inside the closed span closes with it.
    const hostLater = mergeCandidates(A, [absent(200, 5000)], after2, NOW + 60);
    const byId2 = new Map([...after2, ...hostLater].map((r) => [r.id, r]));
    expect([...byId2.values()].map((r) => [r.from_s, r.to_s]).sort()).toEqual([[100, 5000], [50, 5000]]);
    // A retracted open row is the owner's judgement and is left as it is.
    const retractedOpen = stored(100, null, { retracted_at: NOW - 5 });
    const r3 = mergeCandidates(A, [absent(50, 4000)], [retractedOpen], NOW);
    expect(r3.map((r) => [r.id, r.to_s])).toEqual([[annotationId(A, 'TEMP_ABSENT', 50), 4000]]);
  });

  test('a stored owner or analysis row under the id wins; a retraction is carried, never cleared', () => {
    // Wholly inside the human row: nothing to add, and the human row is never rewritten.
    expect(mergeCandidates(A, [absent(100, 150)], [stored(100, 150, { source: 'owner' })], NOW)).toEqual([]);
    expect(mergeCandidates(A, [absent(120, 140)], [stored(100, 150, { source: 'analysis' })], NOW)).toEqual([]);
    // An OPEN human row already excludes for ever; a RETRACTED one is a human judgement: nothing either way.
    expect(mergeCandidates(A, [absent(100, null)], [stored(100, null, { source: 'analysis' })], NOW)).toEqual([]);
    expect(mergeCandidates(A, [absent(100, null)], [stored(100, 150, { source: 'owner', retracted_at: 5 })], NOW)).toEqual([]);
    const r = mergeCandidates(A, [absent(100, null)], [stored(100, 300, { retracted_at: 9 })], NOW);
    expect(r[0]).toMatchObject({ retracted_at: 9, to_s: null });
  });

  test('a run that outlasts a CLOSED human row continues as a detector row from its end + 1 (review finding 2)', () => {
    // The 733a shape: the analysis seed is closed at the last row it saw; the
    // TEMP_FROZEN detector finds the same run from the same first row.
    const S0 = 1792321696, S1 = 1792528122;
    const seed = stored(S0, S1, { source: 'analysis', detector: null, detector_version: 1, note: 'seed' });
    const open = mergeCandidates(A, [absent(S0, null)], [seed], NOW);
    expect(open.map((x) => [x.id, x.from_s, x.to_s, x.source])).toEqual([
      [annotationId(A, 'TEMP_ABSENT', S1 + 1), S1 + 1, null, 'detector']]);
    // Starting inside the seed rather than at its first row: the same continuation.
    expect(mergeCandidates(A, [absent(S0 + 600, null)], [seed], NOW).map((x) => [x.from_s, x.to_s])).toEqual([[S1 + 1, null]]);
    // A later run, once rows show the sensor moving, closes the continuation; the seed is never in the output.
    const closed = mergeCandidates(A, [absent(S0, S1 + 9000)], [seed, open[0]], NOW + 60);
    expect(closed.map((x) => [x.from_s, x.to_s, x.source])).toEqual([[S1 + 1, S1 + 9000, 'detector']]);
    expect(closed[0].created_at).toBe(NOW);
    // And it never shrinks: a later candidate ending earlier keeps the longer end.
    const again = mergeCandidates(A, [absent(S0, S1 + 100)], [seed, closed[0]], NOW + 120);
    expect(again.map((x) => [x.from_s, x.to_s])).toEqual([[S1 + 1, S1 + 9000]]);
  });

  test('the continuation over the repository: the seed row is unchanged, and the detector row extends then closes', async () => {
    const { DB } = fresh();
    const S0 = 1792321696, S1 = 1792528122;
    const seed = stored(S0, S1, { source: 'analysis', detector: null, detector_version: 1, note: 'seed', created_at: 5, updated_at: 5 });
    await DB.upsertAnnotation(seed);
    for (const r of mergeCandidates(A, [absent(S0, null)], await DB.listAnnotations(A, { includeRetracted: true }), NOW)) {
      await DB.upsertAnnotation(r);
    }
    for (const r of mergeCandidates(A, [absent(S0, S1 + 9000)], await DB.listAnnotations(A, { includeRetracted: true }), NOW + 60)) {
      await DB.upsertAnnotation(r);
    }
    const all = await DB.listAnnotations(A, { includeRetracted: true });
    expect(all.map((x) => [x.from_s, x.to_s, x.source])).toEqual([[S0, S1, 'analysis'], [S1 + 1, S1 + 9000, 'detector']]);
    expect(all[0]).toEqual(seed);
  });

  test('a retracted row judges only up to its end or its retraction; a later fault is written under its own id (review note)', () => {
    // A retracted OPEN detector row no longer swallows every later candidate of its kind.
    const gone = stored(100, null, { retracted_at: 200 });
    const later = mergeCandidates(A, [absent(1_000_000, null)], [gone], NOW);
    expect(later.map((r) => [r.id, r.from_s, r.to_s, r.retracted_at])).toEqual([
      [annotationId(A, 'TEMP_ABSENT', 1_000_000), 1_000_000, null, null]]);
    expect(excludedAt([gone, ...later], A, 1_000_500, 'temperature')).toBe(true);
    // A candidate inside what it judged keeps the retraction (a re-detection never
    // overturns it): the retracted row is not rewritten at all (round 3: it was
    // rewritten with its retraction kept; now nothing is written).
    expect(mergeCandidates(A, [absent(150, 180)], [gone], NOW)).toEqual([]);
    // One that runs past the retraction: the retracted row stays exactly as it is,
    // and the rows it never judged are a live row from judgedEnd + 1 (round 3 note,
    // the same as the human-row path below).
    const past = mergeCandidates(A, [absent(150, 900)], [gone], NOW);
    expect(past.map((r) => [r.id, r.from_s, r.to_s, r.source, r.retracted_at])).toEqual([
      [annotationId(A, 'TEMP_ABSENT', 201), 201, 900, 'detector', null]]);
    expect(excludedAt([gone, ...past], A, 500, 'temperature')).toBe(true);
    expect(excludedAt([gone, ...past], A, 150, 'temperature')).toBe(false);
    const pastOpen = mergeCandidates(A, [absent(150, null)], [stored(100, 300, { retracted_at: 9_999 })], NOW);
    expect(pastOpen.map((r) => [r.from_s, r.to_s, r.retracted_at])).toEqual([[301, null, null]]);
    // A later run extends that live remainder, never the retracted row.
    const later2 = mergeCandidates(A, [absent(150, 1500)], [gone, ...past], NOW + 60);
    expect(later2.map((r) => [r.from_s, r.to_s, r.retracted_at])).toEqual([[201, 1500, null]]);
    // Nor a gap-neighbour: a retracted row hosts nothing past what it judged.
    const closedGone = stored(100, 300, { retracted_at: 9_999 });
    expect(mergeCandidates(A, [absent(350, 400)], [closedGone], NOW).map((r) => [r.from_s, r.retracted_at]))
      .toEqual([[350, null]]);
    // A retracted HUMAN row: inside it nothing is added; past its end or its retraction, the fault continues.
    const ownerOpen = stored(100, null, { source: 'owner', detector: null, retracted_at: 500 });
    expect(mergeCandidates(A, [absent(200, 400)], [ownerOpen], NOW)).toEqual([]);
    expect(mergeCandidates(A, [absent(200, null)], [ownerOpen], NOW).map((r) => [r.from_s, r.to_s, r.source, r.retracted_at]))
      .toEqual([[501, null, 'detector', null]]);
    const ownerClosed = stored(100, 150, { source: 'owner', detector: null, retracted_at: 9_999 });
    expect(mergeCandidates(A, [absent(120, 400)], [ownerClosed], NOW).map((r) => [r.from_s, r.to_s])).toEqual([[151, 400]]);
  });

  test('snapS: a re-timed event inside its stored row changes nothing (review note: BOOT_BURST churn)', () => {
    const burst = (from: number, uptime: number) => ({
      kind: 'BOOT_BURST' as const, from_s: from, to_s: from + 360, params: { uptime_ms: uptime },
      detector: 'detectBootBurst', detector_version: 1, snapS: 10,
    });
    const row: DqAnnotation = { id: annotationId(A, 'BOOT_BURST', 1000), device_id: A, kind: 'BOOT_BURST', from_s: 1000, to_s: 1360,
      source: 'detector', detector: 'detectBootBurst', detector_version: 1, params: { uptime_ms: 5000 }, note: null,
      retracted_at: null, created_at: 1, updated_at: 1 };
    expect(mergeCandidates(A, [burst(1000, 9000)], [row], NOW)).toEqual([]);
    // Reaching past it, it still never shrinks and keeps its id.
    expect(mergeCandidates(A, [burst(1004, 9000)], [row], NOW).map((r) => [r.id, r.from_s, r.to_s]))
      .toEqual([[row.id, 1000, 1364]]);
  });
});

describe('finding 2: the 733a freeze stays covered whenever the TEMP_FROZEN detector first runs', () => {
  const S1 = TEMP_FROZEN_733A_SEED.hi;
  const frozen = (from: number, to: number | null): DqCandidate => ({
    kind: 'TEMP_FROZEN', from_s: from, to_s: to, params: null, detector: 'detectFrozen', detector_version: 1, extendable: true,
  });
  const cont = knownContinuationRow(KNOWN_CONTINUATIONS[0], NOW);

  test('first run 20 days after the seed, with only 14 days of raw rows: no gap, and rows later close it', () => {
    // Phones keep and pull 14 days of raw samples, so the detector's run starts at the oldest raw row.
    const firstRaw = S1 + 6 * 86_400;
    const anns = [...seeds(A), cont];
    const open = mergeCandidates(A, [frozen(firstRaw, null)], anns, NOW);
    expect(open.map((r) => [r.id, r.from_s, r.to_s, r.source])).toEqual([[cont.id, S1 + 1, null, 'detector']]);
    const after = [...seeds(A), ...open];
    for (const t of [S1, S1 + 1, S1 + 3 * 86_400, firstRaw, firstRaw + 86_400]) {
      expect([t, excludedAt(after, A, t, 'temperature')]).toEqual([t, true]);
    }
    // Rows showing the sensor moving close the continuation; the analysis seed never changes.
    const closed = mergeCandidates(A, [frozen(firstRaw + 3600, S1 + 21 * 86_400)], after, NOW + 60);
    expect(closed.map((r) => [r.id, r.from_s, r.to_s])).toEqual([[cont.id, S1 + 1, S1 + 21 * 86_400]]);
    expect(closed.some((r) => r.source !== 'detector')).toBe(false);
  });

  test('a fresh install\'s seed copy never re-opens a continuation a detector closed (review round 3)', async () => {
    const { DB, dq } = fresh();
    await dq.seedKnownAnnotations(NOW);
    const seeded = (await DB.listAnnotations(A, { includeRetracted: true })).find((r) => r.id === cont.id)!;
    expect([seeded.to_s, seeded.updated_at, seeded.detector_version]).toEqual([null, CONTINUATION_UPDATED_AT, 0]);
    // Phone A's detector closes it.
    const firstRaw = S1 + 6 * 86_400;
    for (const r of mergeCandidates(A, [frozen(firstRaw, S1 + 9000 + 6 * 86_400)], await DB.listAnnotations(A, { includeRetracted: true }), NOW + 60)) {
      await DB.upsertAnnotation(r);
    }
    const closedRow = (await DB.listAnnotations(A, { includeRetracted: true })).find((r) => r.id === cont.id)!;
    expect([closedRow.to_s, closedRow.detector_version]).toEqual([S1 + 9000 + 6 * 86_400, 1]);
    // A month later a fresh install on the same account seeds and pushes its copy; this phone pulls it.
    const freshCopy = knownContinuationRow(KNOWN_CONTINUATIONS[0], NOW + 30 * 86_400);
    expect(freshCopy.updated_at).toBe(CONTINUATION_UPDATED_AT);
    await DB.insertPulledAnnotations([{ ...freshCopy }]);
    const after = (await DB.listAnnotations(A, { includeRetracted: true })).find((r) => r.id === cont.id)!;
    expect(after).toEqual(closedRow);
    expect(excludedAt(await DB.listAnnotations(A, { includeRetracted: true }), A, S1 + 60 * 86_400, 'temperature')).toBe(false);
    // The counterfactual: the round-2 stamp (the seeding phone's clock) re-opened it.
    await DB.insertPulledAnnotations([{ ...freshCopy, updated_at: NOW + 30 * 86_400 }]);
    const reopened = (await DB.listAnnotations(A, { includeRetracted: true })).find((r) => r.id === cont.id)!;
    expect([reopened.to_s, reopened.detector_version]).toEqual([null, 0]);
  });

  test('the counterfactual: without the continuation that run leaves [hi + 1, firstRaw) unannotated', () => {
    const firstRaw = S1 + 6 * 86_400;
    const rows = mergeCandidates(A, [frozen(firstRaw, null)], seeds(A), NOW);
    expect(excludedAt([...seeds(A), ...rows], A, S1 + 3 * 86_400, 'temperature')).toBe(false);
  });
});

describe('runDetectors end to end over the repository (determinism)', () => {
  test('seeds the known faults, finds the 10-18 rails and burst, and a second run adds nothing', async () => {
    const { DB, dq } = fresh();
    await DB.upsertDevice({ device_id: A, transport: 'ble', firmware: '0.31.2' });
    const xs = samples([...A733.window1018, ...A733.spikeWindow]);
    await DB.insertSamples(A, xs.map((s) => ({ epochS: s.epoch_s, volts: s.volts, amps: s.amps, tempC: s.temp_c, soc: null })));
    for (const u of UPS) {
      await (await DB.db()).runAsync(
        'INSERT OR IGNORE INTO link_events (device_id,epoch_s,event,reason,reset_reason,uptime_ms) VALUES (?,?,?,?,?,?)',
        [A, u.epoch_s, 'up', null, u.reset_reason, u.uptime_ms]);
    }
    const clock = jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
    try {
      const first = await dq.runDetectors(A);
      expect(first.failed).toEqual([]);
      const after1 = await DB.listAnnotations(A, { includeRetracted: true });
      // The spike, as a detector row; the rails and burst are the seeds (same ids / within the snap).
      expect(after1.some((a) => a.kind === 'TEMP_INVALID' && a.from_s === 1792321616 && a.source === 'detector')).toBe(true);
      expect(after1.filter((a) => a.kind === 'RAIL').map((a) => [a.from_s, a.source])).toEqual([
        [1792291943, 'analysis'], [1792291962, 'analysis']]);
      expect(after1.filter((a) => a.kind === 'BOOT_BURST' && Math.abs(a.from_s - 1792291943) <= 10)).toHaveLength(1);

      const second = await dq.runDetectors(A, { fromS: 0 });
      expect(second.written).toBe(0);
      expect(await DB.listAnnotations(A, { includeRetracted: true })).toEqual(after1);
    } finally {
      clock.mockRestore();
    }
  });

  /** A minimal 3 h constant-temperature rule, the length of B1.6's parked rule, as the TEMP_FROZEN detector. */
  const frozen3h = (inp: DetectorInput): DqCandidate[] => {
    const xs = inp.samples.filter((x) => x.temp_c != null);
    const out: DqCandidate[] = [];
    for (let i = 0; i < xs.length;) {
      let j = i;
      while (j + 1 < xs.length && Math.abs(xs[j + 1].temp_c! - xs[i].temp_c!) <= 0.02 && xs[j + 1].epoch_s - xs[j].epoch_s <= 130) j++;
      if (xs[j].epoch_s - xs[i].epoch_s >= FROZEN_RULE_MAX_S) {
        out.push({ kind: 'TEMP_FROZEN', from_s: xs[i].epoch_s, to_s: j === xs.length - 1 ? null : xs[j].epoch_s,
          params: null, detector: 'detectFrozen', detector_version: 1, extendable: true });
      }
      i = j + 1;
    }
    return out;
  };
  // 10 h at one row a minute: 2 h moving, 5 h stuck at 19.63 C, 3 h moving.
  const B = '0123456789ab';
  const T0 = 1_800_000_000;
  const rows10h = Array.from({ length: 600 }, (_, k) => ({
    epochS: T0 + 60 * k, volts: 12.6, amps: -0.03, soc: null,
    tempC: k >= 120 && k < 420 ? 19.63 : 15 + 0.1 * (k % 7),
  }));
  async function runFrozen(chunk: number, lookback: number | undefined): Promise<Array<[number, number | null]>> {
    const { DB, dq } = fresh();
    const list = dq.DQ_DETECTORS as Array<{ name: string; run: (i: DetectorInput) => DqCandidate[]; lookbackS?: number }>;
    const entry = list.find((d) => d.name === 'detectFrozen')!;
    entry.run = frozen3h;
    entry.lookbackS = lookback;
    const clock = jest.spyOn(Date, 'now');
    try {
      for (let i = 0; i < rows10h.length; i += chunk) {
        const part = rows10h.slice(i, i + chunk);
        await DB.insertSamples(B, part);
        clock.mockReturnValue((part[part.length - 1].epochS + 5) * 1000);
        const r = await dq.runDetectors(B);
        expect(r.failed).toEqual([]);
      }
    } finally {
      clock.mockRestore();
    }
    return (await DB.listAnnotations(B, { includeRetracted: true }))
      .filter((a) => a.kind === 'TEMP_FROZEN').map((a) => [a.from_s, a.to_s]);
  }

  test('a run longer than the re-judged hour: syncing every 10 min annotates what one run over the same rows does (review finding 1)', async () => {
    expect(FROZEN_LOOKBACK_S).toBeGreaterThanOrEqual(FROZEN_RULE_MAX_S);
    const once = await runFrozen(rows10h.length, FROZEN_LOOKBACK_S);
    expect(once).toEqual([[T0 + 7200, T0 + 419 * 60]]);
    expect(await runFrozen(10, FROZEN_LOOKBACK_S)).toEqual(once);
    // The runner as it was (samples from fromS - DQ_ABSENT_S only) never saw the freeze whole.
    expect(await runFrozen(10, undefined)).toEqual([]);
  }, 30_000);

  test.each([[1.2], [-1.2]])('a boot reported daily for 12 days (drift %p s/day) is one BOOT_BURST row, written once (review note: churn)', async (drift) => {
    const { DB, dq } = fresh();
    const clock = jest.spyOn(Date, 'now');
    const writes: number[] = [];
    try {
      for (let d = 0; d <= 12; d++) {
        const p = d === 0 ? T0 + 30 : T0 + d * 86_400 + 100;
        const up = d === 0 ? 30_000 : Math.round((p - T0 - drift * d) * 1000);
        await (await DB.db()).runAsync(
          'INSERT OR IGNORE INTO link_events (device_id,epoch_s,event,reason,reset_reason,uptime_ms) VALUES (?,?,?,?,?,?)',
          [B, p, 'up', null, 7, up]);
        // An hourly log up to the sync (a row in the future is not the newest row).
        await DB.insertSamples(B, Array.from({ length: Math.floor((p - T0 - 20) / 3600) + 1 }, (_, h) => ({
          epochS: T0 + 20 + h * 3600, volts: 12.6, amps: -0.03, tempC: 15 + (h % 3), soc: null })));
        clock.mockReturnValue((p + 10) * 1000);
        const r = await dq.runDetectors(B);
        expect(r.failed).toEqual([]);
        writes.push(r.written);
      }
    } finally {
      clock.mockRestore();
    }
    const bursts = (await DB.listAnnotations(B, { includeRetracted: true })).filter((a) => a.kind === 'BOOT_BURST');
    expect(bursts.map((a) => [a.from_s, a.to_s, a.params?.uptime_ms])).toEqual([[T0, T0 + 360, 30_000]]);
    expect(bursts[0].updated_at).toBe(T0 + 40);
    expect(writes.slice(1).every((n) => n === 0)).toBe(true);
  });

  test('a detector that throws decides nothing: the others still write, and the window mark stays', async () => {
    const { DB, dq } = fresh();
    await DB.insertSamples(A, samples(A733.spikeWindow).map((s) => ({ epochS: s.epoch_s, volts: s.volts, amps: s.amps, tempC: s.temp_c, soc: null })));
    const list = dq.DQ_DETECTORS as Array<{ name: string; run: (i: DetectorInput) => unknown }>;
    const orig = list[0].run;
    list[0].run = () => { throw new Error('boom'); };
    try {
      const r = await dq.runDetectors(A);
      expect(r.failed).toEqual(['detectRail']);
      expect((await DB.listAnnotations(A)).some((a) => a.kind === 'TEMP_INVALID' && a.source === 'detector')).toBe(true);
      expect(await DB.syncWatermark(dq.DQ_MARK_SCOPE, A)).toBe(0);
    } finally {
      list[0].run = orig;
    }
  });

  test('a malformed candidate is reported and skipped; every other row is still written (review note)', async () => {
    // e.g. a future CLOCK_SHIFTED with a fractional offset_s makes boardEpoch fractional.
    const { DB, dq } = fresh();
    await DB.insertSamples(A, samples(A733.spikeWindow).map((s) => ({ epochS: s.epoch_s, volts: s.volts, amps: s.amps, tempC: s.temp_c, soc: null })));
    const list = dq.DQ_DETECTORS as Array<{ name: string; run: (i: DetectorInput) => unknown }>;
    const orig = list[0].run;
    list[0].run = () => [{ kind: 'RAIL', from_s: 1792321600.5, to_s: 1792321600.5, params: null, detector: 'detectRail', detector_version: 1 }];
    try {
      const r = await dq.runDetectors(A);
      expect(r.failed).toEqual([`detectRail: annotation from_s must be an integer epoch (${A}:RAIL:1792321600.5)`]);
      // The spike still went in, the bad row did not, and the mark stays so the window is judged again.
      const anns = await DB.listAnnotations(A, { includeRetracted: true });
      expect(anns.some((a) => a.kind === 'TEMP_INVALID' && a.source === 'detector')).toBe(true);
      expect(anns.some((a) => !Number.isInteger(a.from_s))).toBe(false);
      expect(await DB.syncWatermark(dq.DQ_MARK_SCOPE, A)).toBe(0);
    } finally {
      list[0].run = orig;
    }
  });
});
