/**
 * CLOCK_SHIFTED at ingest (plan B4.6, TEM-11): domain/clockShift.ts, the
 * detector lib/dq/detectClock.ts, the 'settime' breadcrumb store.ts writes
 * after every successful SetTime, and the repository's handling of it.
 *
 * LABELS (plan section 1). Every real-data pin below is an IN-SAMPLE
 * REGRESSION PIN: the gap rule's guards were written after looking at all 16
 * boots 733a's phone observed, so 733a cannot also be the evidence that they
 * work.
 *
 * ⚠️ THE GUARDS HAVE NO OUT-OF-SAMPLE EVIDENCE (B4.6 review). Rule 1 needs 21
 * cadence rows inside the boot's life (200 s at 10 s) and rule 2 a stream of
 * 20+ rows that fits inside S - B + c, so a boot synced within a minute of
 * itself cannot fire either rule. Sync minus boot (S - B), from the link
 * events fixture:
 *   7402, all 6 boots: 2, 30, 6, 20, 18, 20 s - none can fire;
 *   733a: 12 of 16 boots at 54 s or less; only 10-01 23:38 (3,783 s), 10-02
 *   01:01 (383 s), 10-02 01:12 (4,972 s) and 10-18 02:56 (48,638 s) exercise
 *   the guards, all four in-sample.
 * So the 7402 pin is a STRUCTURAL CHECK that cannot fire, not evidence. The
 * per-guard synthetic cases below show each guard refuses the case it was
 * written for; whether the guards hold on another board's long boot-to-sync
 * span is untested.
 * Synthetic cases are labelled synthetic; they test the rule as written, not
 * the physics.
 *
 * Time bases: rows and annotations are BOARD epochs; boots, syncs and link
 * events are PHONE epochs (clockShift.ts header).
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import {
  CLOCK_SHIFT_MIN_S, CLOCK_UNCERTAINTY_STEPS, SETTIME_PROXY_LAG_S, detectClockShift, observedBoots, type SetTimeEvent, type UpReport,
} from '../src/domain/clockShift';
import type { TrackRow } from '../src/domain/streamTracker';
import { KNOWN_ANNOTATIONS, annotationId, knownAnnotationRow, trueEpoch, type DqAnnotation } from '../src/domain/dataQuality';
import { detectClock } from '../src/lib/dq/detectClock';
import { mergeCandidates } from '../src/lib/dq';
import type { DetectorInput, DqLinkEvent } from '../src/lib/dq/types';
import { loadFixture } from '../test-support/backtest/load';
import { DQ_BITS } from '../test-support/backtest/types';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport, FAKE_DEVICE_ID } from '../test-utils/fakeTransport';
import { Command } from '../src/device/contract';

const LINKS = require('./fixtures/linkEvents_2026-10-20.json') as {
  devices: Record<string, [number, string, number | null, number | null][]>;
};

const A = '441d644f733a';
const F = '441d644f7402';
const NOW = 1_792_600_000;

/** A fixture's rows on the BOARD clock, as the phone stores them (temperature blanked under the boot burst / freeze). */
function boardRows(name: string): TrackRow[] {
  return loadFixture(name).samples.map((s) => ({
    epoch_s: s.board_epoch_s, volts: s.volts, amps: s.amps,
    temp_c: s.dq & (DQ_BITS.BOOT_BURST | DQ_BITS.TEMP_FROZEN) ? null : s.temp_raw,
  })).sort((a, b) => a.epoch_s - b.epoch_s);
}
const linkEvents = (dev: string): DqLinkEvent[] =>
  LINKS.devices[dev].map(([epoch_s, event, reset_reason, uptime_ms]) => ({ epoch_s, event, reset_reason, uptime_ms }));
const upsOf = (ev: readonly DqLinkEvent[]): UpReport[] =>
  ev.filter((l) => l.event === 'up').map((l) => ({ epoch_s: l.epoch_s, uptime_ms: l.uptime_ms }));
const upSyncs = (ev: readonly DqLinkEvent[]): SetTimeEvent[] =>
  ev.filter((l) => l.event === 'up').map((l) => ({ epoch_s: l.epoch_s, source: 'up' as const }));

const A_ROWS = () => boardRows('441d644f733a_20260929_20261020');
const F_ROWS = () => boardRows('441d644f7402_20260925_20261002');
const A_SEED = KNOWN_ANNOTATIONS.find((k) => k.device_id === A && k.kind === 'CLOCK_SHIFTED')!;

function input(over: Partial<DetectorInput>): DetectorInput {
  return {
    deviceId: A, fromS: 0, toS: Number.MAX_SAFE_INTEGER, samples: [], cranks: [], linkEvents: [],
    estimator: [], calibration: [], annotations: [], ...over,
  };
}

/* ----------------------------------------------------------------------- *
 * Synthetic logs (SYNTHETIC: the rule as written, not the physics)
 * ----------------------------------------------------------------------- */

interface Scene { rows: TrackRow[]; ups: UpReport[]; syncs: SetTimeEvent[]; boot: number; sync: number }
const row = (epoch_s: number, temp = 20, volts = 12.6): TrackRow => ({ epoch_s, volts, amps: 0, temp_c: temp });
const T0 = 1_791_000_000;

/**
 * A board logging every `step` s from T0. It reboots at true `boot` after
 * `downS` of silence, restores its clock `behindS` behind, logs until the
 * phone syncs at true `sync`, and logs on the right clock after it.
 * `syncSource`: 'up' (the 'up' row 2 s after the sync stands in for it) or
 * 'settime' (the phone's own breadcrumb at the sync, plus the 'up').
 */
function scene(o: { step?: number; boot: number; downS: number; behindS: number; sync: number; until?: number;
  syncSource?: 'up' | 'settime'; postStep?: number; start?: number }): Scene {
  const step = o.step ?? 10;
  const rows: TrackRow[] = [];
  const start = o.start ?? o.boot - 7200;
  for (let t = start; t <= o.boot - o.downS; t += step) rows.push(row(t, 20 + (t - T0) / 36000));
  for (let t = o.boot + 1; t < o.sync; t += step) rows.push(row(t - o.behindS, 22 + (t - T0) / 36000));
  const after = o.postStep ?? step;
  for (let t = o.sync + 3; t <= (o.until ?? o.sync + 3600); t += after) rows.push(row(t, 22 + (t - T0) / 36000));
  rows.sort((a, b) => a.epoch_s - b.epoch_s);
  const up = o.sync + 2;
  const ups = [{ epoch_s: up, uptime_ms: (up - o.boot) * 1000 }];
  const syncs: SetTimeEvent[] = [{ epoch_s: up, source: 'up' }];
  if (o.syncSource === 'settime') syncs.push({ epoch_s: o.sync, source: 'settime' });
  return { rows, ups, syncs, boot: o.boot, sync: o.sync };
}

describe('733a: the 10-18 watchdog reboot (in-sample regression pin)', () => {
  const rows = A_ROWS();
  const ev = linkEvents(A);
  const shifts = detectClockShift(rows, upsOf(ev), upSyncs(ev));

  test('16 boots observed, one shift placed: offset 261 s over board 02:52:23-16:22:54Z, the seed exactly', () => {
    expect(observedBoots(upsOf(ev))).toHaveLength(16);
    expect(shifts).toHaveLength(1);
    const s = shifts[0];
    expect(s.rule).toBe('gap');
    expect(Math.abs(s.offsetS - 261)).toBeLessThanOrEqual(10);
    expect(s.offsetS).toBe(261);
    expect(s.uncertaintyS).toBe(10);
    expect(new Date(s.fromS * 1000).toISOString()).toBe('2026-10-18T02:52:23.000Z');
    expect(new Date(s.toS * 1000).toISOString()).toBe('2026-10-18T16:22:54.000Z');
    expect([s.fromS, s.toS]).toEqual([A_SEED.from_s, A_SEED.to_s]);
    expect(s.gapS).toBe(271);
    expect(s.cadenceS).toBe(10);
    // Boot from the 16:27:22 'up' (uptime 48,637.9 s): true 02:56:44Z.
    expect(new Date(Math.round(s.bootS) * 1000).toISOString()).toBe('2026-10-18T02:56:44.000Z');
    expect(new Date(s.settimeS * 1000).toISOString()).toBe('2026-10-18T16:27:22.000Z');
  });

  test('it covers 3,279 rows +/- 1 % (3,284: the 3,279 shifted plus 5 pre-reboot rows interleaved at its start)', () => {
    const s = shifts[0];
    expect(Math.abs(s.rows - 3279) / 3279).toBeLessThanOrEqual(0.01);
    expect(s.rows).toBe(3284);
    // The 5 extra rows are the pre-reboot stream (dataset README fault 3), which the INTERLEAVED seed covers.
    const fx = loadFixture('441d644f733a_20260929_20261020');
    const shifted = fx.samples.filter((r) => r.dq & DQ_BITS.CLOCK_SHIFTED).length;
    expect(shifted).toBe(3279);
    const inSpan = fx.samples.filter((r) => r.board_epoch_s >= s.fromS && r.board_epoch_s <= s.toS);
    const unshifted = inSpan.filter((r) => !(r.dq & DQ_BITS.CLOCK_SHIFTED));
    expect(unshifted).toHaveLength(5);
    const interleavedSeed = KNOWN_ANNOTATIONS.find((k) => k.device_id === A && k.kind === 'INTERLEAVED' && k.from_s === s.fromS)!;
    expect(unshifted.every((r) => r.board_epoch_s <= interleavedSeed.to_s!)).toBe(true);
  });

  test('no shift on 10-05 or 10-11 (software reboots with the phone connected), nor on any other boot', () => {
    const day = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);
    expect(shifts.map((s) => day(s.bootS))).toEqual(['2026-10-18']);
    const boots = observedBoots(upsOf(ev)).map(day);
    expect(boots).toContain('2026-10-05');
    expect(boots).toContain('2026-10-11');
  });

  test('the rule as the plan writes it (|gap - c| > 30, no guards) fires on 10 of the 16 boots, 9 falsely - the deviation recorded', () => {
    // Evidence for the guards (in-sample): the literal rule, evaluated here, fires on the board-off holes,
    // the 10-05 OTA hole and the 10-11 cadence change, besides 10-18.
    const boots = observedBoots(upsOf(ev));
    const syncs = upSyncs(ev).map((s) => s.epoch_s).sort((a, b) => a - b);
    let literal = 0;
    boots.forEach((B, i) => {
      const S = syncs.find((x) => x >= B && x < (boots[i + 1] ?? Infinity));
      if (S == null) return;
      const j = rows.findIndex((r) => r.epoch_s >= S - 5);
      if (j < 21) return;
      const w = rows.slice(j - 21, j).map((r) => r.epoch_s);
      const steps = w.slice(1).map((t, k) => t - w[k]);
      const counts = new Map<number, number>();
      for (const d of steps) counts.set(d, (counts.get(d) ?? 0) + 1);
      const c = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
      if (Math.abs(rows[j].epoch_s - rows[j - 1].epoch_s - c) > 30) literal++;
    });
    expect(literal).toBe(10);
    expect(shifts).toHaveLength(1);
  });

  test('only 4 of the 16 boots have a boot-to-sync span long enough for either rule to fire (in-sample; the rest are structural)', () => {
    const boots = observedBoots(upsOf(ev));
    const syncs = upSyncs(ev).map((x) => x.epoch_s).sort((a, b) => a - b);
    const spans = boots.map((B, i) => Math.round(syncs.find((x) => x >= B && x < (boots[i + 1] ?? Infinity))! - B));
    expect(spans.filter((x) => x <= 54)).toHaveLength(12);
    expect(spans.filter((x) => x > 54)).toEqual([3783, 383, 4972, 48638]);
  });

  test('with the shift re-timed, the rows land on the true clock: the last behind row is true 16:27:15, before the 16:27:22 sync', () => {
    const ann: DqAnnotation = { ...knownAnnotationRow(A_SEED, NOW) };
    expect(new Date(trueEpoch([ann], A, shifts[0].toS) * 1000).toISOString()).toBe('2026-10-18T16:27:15.000Z');
    expect(trueEpoch([ann], A, shifts[0].fromS)).toBe(1792292204);   // 02:56:44Z, the boot
  });

  test('rule 2 alone cannot place it (its stream breaks at a 174 s gap mid-span): with the post-sync rows not yet on the phone, no decision', () => {
    const cut = rows.filter((r) => r.epoch_s <= A_SEED.to_s!);
    expect(detectClockShift(cut, upsOf(ev), upSyncs(ev))).toEqual([]);
  });
});

describe('7402: a structural check that cannot fire (NOT evidence: every boot synced within 30 s of itself)', () => {
  test('6 observed boots, S - B of 2, 30, 6, 20, 18 and 20 s: none re-timed, as both rules require', () => {
    // Rule 1 needs 21 cadence rows inside S - B, rule 2 a 20-row stream inside S - B + c: on these spans
    // both refuse by construction, so this says nothing about false positives on a long span.
    const ev = linkEvents(F);
    const boots = observedBoots(upsOf(ev));
    expect(boots).toHaveLength(6);
    const syncs = upSyncs(ev).map((x) => x.epoch_s).sort((a, b) => a - b);
    const spans = boots.map((B, i) => Math.round(syncs.find((x) => x >= B && x < (boots[i + 1] ?? Infinity))! - B));
    expect(spans).toEqual([2, 30, 6, 20, 18, 20]);
    expect(detectClockShift(F_ROWS(), upsOf(ev), upSyncs(ev))).toEqual([]);
  });
});

describe('detectClock: the seed is not duplicated, and nor are its own rows (in-sample regression pin)', () => {
  const samples = A_ROWS().map((r) => ({ epoch_s: r.epoch_s, volts: r.volts!, amps: r.amps!, temp_c: r.temp_c }));
  const ev = linkEvents(A);

  test('with the seeded row stored, nothing is proposed', () => {
    const seed = knownAnnotationRow(A_SEED, NOW);
    expect(detectClock(input({ samples, linkEvents: ev, annotations: [seed] }))).toEqual([]);
  });

  test('a retracted seed is never overturned by re-detection', () => {
    const seed = { ...knownAnnotationRow(A_SEED, NOW), retracted_at: NOW };
    expect(detectClock(input({ samples, linkEvents: ev, annotations: [seed] }))).toEqual([]);
  });

  test('without it, the candidate IS the seed: same id, same interval, offset_s 261 on the board clock', () => {
    const c = detectClock(input({ samples, linkEvents: ev }));
    expect(c).toHaveLength(1);
    expect(annotationId(A, c[0].kind, c[0].from_s)).toBe(annotationId(A, 'CLOCK_SHIFTED', A_SEED.from_s));
    expect(c[0].to_s).toBe(A_SEED.to_s);
    expect(c[0].params).toMatchObject({ offset_s: 261, uncertainty_s: 10, board_clock: 1, rule: 'gap', settime_source: 'up' });
    // mergeCandidates against the stored seed writes nothing either (exact id, analysis source).
    expect(mergeCandidates(A, c, [knownAnnotationRow(A_SEED, NOW)], NOW)).toEqual([]);
  });

  test('its own row stored: nothing proposed again', () => {
    const c = detectClock(input({ samples, linkEvents: ev }));
    const own = mergeCandidates(A, c, [], NOW);
    expect(own).toHaveLength(1);
    expect(detectClock(input({ samples, linkEvents: ev, annotations: own }))).toEqual([]);
  });
});

describe('the gap rule (synthetic)', () => {
  test.each([45, 120, 261, 3600])('a clock %i s behind from boot to sync is placed within its uncertainty (one cadence)', (X) => {
    const sc = scene({ boot: T0 + 7200, downS: 30, behindS: X, sync: T0 + 7200 + 5 * 3600 });
    const s = detectClockShift(sc.rows, sc.ups, sc.syncs);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ uncertaintyS: 10, rule: 'gap', settimeSource: 'up' });
    // The sync falls somewhere inside a cadence step, so gap - c reads X to within one step.
    expect(Math.abs(s[0].offsetS - X)).toBeLessThanOrEqual(s[0].uncertaintyS);
    expect(s[0].fromS).toBe(Math.round(sc.boot - s[0].offsetS));
    expect(s[0].toS).toBe(sc.rows.filter((r) => r.epoch_s < sc.sync - X).pop()!.epoch_s);
    expect(s[0].rows).toBe(sc.rows.filter((r) => r.epoch_s >= s[0].fromS && r.epoch_s <= s[0].toS).length);
  });

  test("a 'settime' row is used over the 'up' proxy, with the plan's 5 s slack", () => {
    const sc = scene({ boot: T0 + 7200, downS: 30, behindS: 261, sync: T0 + 7200 + 3600, syncSource: 'settime' });
    const s = detectClockShift(sc.rows, sc.ups, sc.syncs);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ settimeSource: 'settime', settimeS: sc.sync });
    expect(Math.abs(s[0].offsetS - 261)).toBeLessThanOrEqual(10);
  });

  test('at the threshold: an excess of exactly 30 s is not a shift, 31 s is', () => {
    const at = (X: number) => {
      const sc = scene({ boot: T0 + 7200, downS: 30, behindS: X, sync: T0 + 7200 + 3600, syncSource: 'settime' });
      return detectClockShift(sc.rows, sc.ups, sc.syncs.filter((x) => x.source === 'settime'));
    };
    // The sync at S leaves gap = X + c (+ the 3 s to the first row stamped after it, minus row phase).
    expect(CLOCK_SHIFT_MIN_S).toBe(30);
    expect(at(20)).toEqual([]);
    expect(at(40)).toHaveLength(1);
  });

  test('a clock that was right: no shift', () => {
    const sc = scene({ boot: T0 + 7200, downS: 30, behindS: 0, sync: T0 + 7200 + 3600 });
    expect(detectClockShift(sc.rows, sc.ups, sc.syncs)).toEqual([]);
  });

  test('a hole at the sync is not a shift: an OTA (7 min silent, reconnect 6 s after the boot) - the 10-05 shape', () => {
    // Board logs to T, goes silent for the transfer, boots at T + 427, phone syncs 6 s later.
    const T = T0 + 7200;
    const rows = [...Array.from({ length: 400 }, (_, k) => row(T0 + k * 10)).filter((r) => r.epoch_s <= T),
      ...Array.from({ length: 100 }, (_, k) => row(T + 434 + k * 10))];
    const B = T + 427;
    const ups = [{ epoch_s: B + 6, uptime_ms: 6000 }];
    expect(detectClockShift(rows, ups, [{ epoch_s: B + 6, source: 'up' }])).toEqual([]);
  });

  test('a cadence change at the reconnect (parked at 60 s, first row 6 s after the last) - the 10-11 shape', () => {
    const T = T0 + 36_000;
    const rows = [...Array.from({ length: 200 }, (_, k) => row(T - (199 - k) * 60)),
      ...Array.from({ length: 50 }, (_, k) => row(T + 6 + k * 10))];
    const B = T + 1;
    expect(detectClockShift(rows, [{ epoch_s: B + 8, uptime_ms: 8000 }], [{ epoch_s: B + 8, source: 'up' }])).toEqual([]);
  });

  test('a power-on after hours off, the phone connecting within a minute: the hole is not a shift', () => {
    const off = T0 + 7200;
    const rows = [...Array.from({ length: 300 }, (_, k) => row(off - (299 - k) * 60)),
      ...Array.from({ length: 50 }, (_, k) => row(off + 7642 + k * 10))];
    const B = off + 7600;
    expect(detectClockShift(rows, [{ epoch_s: B + 48, uptime_ms: 48_000 }], [{ epoch_s: B + 48, source: 'up' }])).toEqual([]);
  });

  test('a power-on, the board silent for an hour before the sync (733a 10-01 23:38 shape): no shift', () => {
    const rows = [...Array.from({ length: 160 }, (_, k) => row(T0 + k * 10)),
      ...Array.from({ length: 60 }, (_, k) => row(T0 + 1600 + 4342 + k * 10))];
    const B = T0 + 1600 + 540;
    const S = T0 + 1600 + 4332;
    expect(detectClockShift(rows, [{ epoch_s: S, uptime_ms: (S - B) * 1000 }], [{ epoch_s: S, source: 'up' }])).toEqual([]);
  });
});

describe('the gap rule: each evidence guard refuses a false shift on its own (synthetic; review: no test failed when one was deleted)', () => {
  // Each scene below is a correct clock (or a clock nobody can place) that the gap rule WITHOUT the named
  // guard re-times. Every other guard passes on it, so deleting that one `if` fails exactly this test.
  const settime = (S: number, B: number): [UpReport[], SetTimeEvent[]] =>
    [[{ epoch_s: S + 2, uptime_ms: (S + 2 - B) * 1000 }], [{ epoch_s: S, source: 'settime' }, { epoch_s: S + 2, source: 'up' }]];

  test('the board was logging at the sync (first <= S + c + 5): a board that resumes logging 10 min after the sync is not shifted', () => {
    // Pre-boot rows, a 30 s reboot on the RIGHT clock, an hour of rows, then the board stops logging at
    // B + 3600 and resumes at S + 600. The gap (700 s) is silence, not clock error.
    const B = T0 + 7200;
    const S = B + 3700;
    const rows: TrackRow[] = [];
    for (let t = T0; t <= B - 30; t += 10) rows.push(row(t));
    for (let t = B + 1; t <= B + 3600; t += 10) rows.push(row(t));
    for (let t = S + 600; t <= S + 4200; t += 10) rows.push(row(t));
    const [ups, syncs] = settime(S, B);
    expect(detectClockShift(rows, ups, syncs)).toEqual([]);
  });

  test("the cadence rows fit in the boot's life (last - window[0] <= S - B): pre-boot rows on the right clock, no post-boot row before the sync", () => {
    // The pre-boot stream logs to B - 100, the board boots at B, the phone syncs 197 s later, and the
    // first row is S + 13. Gap - c = X = 300 puts the span start exactly at the cadence window's first
    // row (the window guard passes), but 21 rows at 10 s span 200 s, longer than the 197 s the board had
    // been up: they cannot be this boot's.
    const B = T0 + 7200;
    const S = B + 197;
    const rows: TrackRow[] = [];
    for (let t = T0; t <= B - 100; t += 10) rows.push(row(t));
    for (let t = S + 13; t <= S + 3600; t += 10) rows.push(row(t));
    const [ups, syncs] = settime(S, B);
    expect(detectClockShift(rows, ups, syncs)).toEqual([]);
  });

  test('no log hole longer than CLOCK_SPAN_HOLE_S in the span: a board off for 35 min before a right-clock boot is not shifted', () => {
    // Pre-boot rows, 2,100 s off, a boot on the RIGHT clock, 1,000 s of rows, then the board is silent
    // until the sync. The gap reads X = 2,993 s, reaching back across the off hole into the pre-boot
    // rows; the hole says the span is not one post-boot stream.
    const B = T0 + 20_000;
    const S = B + 4000;
    const rows: TrackRow[] = [];
    for (let t = T0; t <= B - 2100; t += 10) rows.push(row(t));
    for (let t = B + 1; t <= B + 1000; t += 10) rows.push(row(t));
    for (let t = S + 3; t <= S + 3600; t += 10) rows.push(row(t));
    const [ups, syncs] = settime(S, B);
    expect(detectClockShift(rows, ups, syncs)).toEqual([]);
  });
});

describe('B4.6 round 3: the two guards and the uncertainty widening the round-2 review found unpinned (synthetic; each mutation-checked)', () => {
  const settime = (S: number, B: number): [UpReport[], SetTimeEvent[]] =>
    [[{ epoch_s: S + 2, uptime_ms: (S + 2 - B) * 1000 }], [{ epoch_s: S, source: 'settime' }, { epoch_s: S + 2, source: 'up' }]];

  test("gap rule, the cadence window lies inside the span (window[0] >= B - X): pre-boot rows on the right clock, silent until the sync", () => {
    // The pre-boot stream logs to B - 100; the board boots at B on the RIGHT clock and logs nothing until the
    // phone syncs 205 s later; the first row is S + 3. gap - c reads X = 298, so the span would start at
    // B - 298 - but the 21 cadence rows start at B - 300, before it: they are not this boot's. The boot-life
    // guard passes here (200 s of rows inside a 205 s boot), so only the window guard refuses it.
    const B = T0 + 7200;
    const S = B + 205;
    const rows: TrackRow[] = [];
    for (let t = T0; t <= B - 100; t += 10) rows.push(row(t));
    for (let t = S + 3; t <= S + 3600; t += 10) rows.push(row(t));
    const [ups, syncs] = settime(S, B);
    expect(detectClockShift(rows, ups, syncs)).toEqual([]);
  });

  test('boot-stamp rule, the stream fits in the boot (last - t0 <= S - B + c): a right-clock pre-boot stream 80 s too long is not re-timed', () => {
    // An earlier, separate log (so the stream's start is in view), then a 60 s stream T0..T0 + 3000 on the
    // right clock, a boot at T0 + 4000 and a sync 2,920 s later with no row after it (rule 1 cannot decide).
    // Re-timed by B - t0 the stream would land 80 s past the sync - inside the landing allowance (c + 30 = 90)
    // - but it is 3,000 s long and the boot had been up 2,920 s: longer than S - B + c, so it began before the boot.
    const rows: TrackRow[] = Array.from({ length: 60 }, (_, k) => row(T0 - 10_000 + k * 60, 25));
    for (let t = T0; t <= T0 + 3000; t += 60) rows.push(row(t, 18));
    const B = T0 + 4000;
    const S = B + 2920;
    expect(detectClockShift(rows, [{ epoch_s: S, uptime_ms: (S - B) * 1000 }], [{ epoch_s: S, source: 'up' }])).toEqual([]);
    // The same stream 120 s shorter fits, and is placed: the guard is what refused it, not the landing check.
    // (That placement is rule 2's known limit, not a success: without a row after the sync, a right-clock stream
    // that ends silent about one boot-life before the sync looks exactly like a post-boot stream stamped behind.
    // Recorded in the B4.6 notes; only rule 1's post-sync row can tell them apart.)
    const fits = rows.filter((r) => r.epoch_s < T0 || r.epoch_s >= T0 + 120);
    const placed = detectClockShift(fits, [{ epoch_s: S, uptime_ms: (S - B) * 1000 }], [{ epoch_s: S, source: 'up' }]);
    expect(placed.map((x) => [x.rule, x.fromS])).toEqual([['boot-stamp', T0 + 120]]);
  });

  test('uncertainty_s widens to the largest of the last 3 steps before the gap (CLOCK_UNCERTAINTY_STEPS)', () => {
    // 261 s behind at the 10 s cadence, five rows missing two steps before the gap: the modal cadence stays
    // 10 s, the step there is 60 s, and the sync could have fallen anywhere in it.
    expect(CLOCK_UNCERTAINTY_STEPS).toBe(3);
    const sc = scene({ boot: T0 + 7200, downS: 30, behindS: 261, sync: T0 + 7200 + 3600, syncSource: 'settime' });
    const S = sc.sync;
    const before = sc.rows.filter((r) => r.epoch_s < S - 261);
    const lastK = sc.rows.indexOf(before[before.length - 1]);
    const thinned = sc.rows.filter((_, k) => k < lastK - 6 || k > lastK - 2);
    const steps = (rs: TrackRow[], k: number) => rs[k].epoch_s - rs[k - 1].epoch_s;
    const lk = thinned.indexOf(before[before.length - 1]);
    expect([steps(thinned, lk), steps(thinned, lk - 1), steps(thinned, lk - 2)]).toEqual([10, 60, 10]);
    const s = detectClockShift(thinned, sc.ups, sc.syncs);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ rule: 'gap', cadenceS: 10, uncertaintyS: 60 });
    expect(Math.abs(s[0].offsetS - 261)).toBeLessThanOrEqual(s[0].uncertaintyS);
    // The unthinned log: one cadence.
    expect(detectClockShift(sc.rows, sc.ups, sc.syncs)[0].uncertaintyS).toBe(10);
  });
});

describe('the boot-stamp rule (synthetic)', () => {
  test('no row after the sync yet (parked at 60 s, the history pulled at once): the post-boot stream stamped before the boot places it', () => {
    // Board parked at 60 s; reboots; clock restored 900 s behind; logs 2 h; the phone syncs and the
    // detector runs before any row stamped after the sync exists.
    const step = 60;
    const B = T0 + 36_000;
    const S = B + 7200;
    const rows: TrackRow[] = [];
    for (let t = T0; t <= B - 600; t += step) rows.push(row(t, 18));
    for (let t = B + 5; t < S; t += step) rows.push(row(t - 900, 18.5));
    rows.sort((a, b) => a.epoch_s - b.epoch_s);
    const s = detectClockShift(rows, [{ epoch_s: S + 2, uptime_ms: (S + 2 - B) * 1000 }], [{ epoch_s: S + 2, source: 'up' }]);
    expect(s).toHaveLength(1);
    expect(s[0].rule).toBe('boot-stamp');
    expect(s[0].fromS).toBe(B + 5 - 900);
    expect(s[0].offsetS).toBe(895);       // a lower bound: the 5 s from boot to first row is not known
    expect(s[0].uncertaintyS).toBe(60);
    expect(s[0].gapS).toBeNull();
  });

  test('a pre-boot stream on the right clock, then silence until the sync, is not a shift (the landing check)', () => {
    // An earlier, separate log first, so the tested stream's start is in view and only the landing check
    // can refuse it.
    const rows: TrackRow[] = Array.from({ length: 60 }, (_, k) => row(T0 - 10_000 + k * 60, 25));
    for (let t = T0; t <= T0 + 1560; t += 60) rows.push(row(t, 18));
    const B = T0 + 2100;
    const S = T0 + 5800;
    expect(detectClockShift(rows, [{ epoch_s: S, uptime_ms: (S - B) * 1000 }], [{ epoch_s: S, source: 'up' }])).toEqual([]);
  });

  test("the stream's start must be in view: rows handed in from 45 s before a boot, a right clock across it, are not re-timed", () => {
    // Review: a 60 s stream that runs straight across a reboot on the RIGHT clock, the samples cut 45 s
    // before the boot. Without the guard t0 = rows[0], X = B - t0 = 45 s and every other check passes.
    const B = T0 + 36_000;
    const S = B + 3600;
    const rows: TrackRow[] = [];
    for (let t = B - 45; t < S; t += 60) rows.push(row(t, 18));
    expect(detectClockShift(rows, [{ epoch_s: S, uptime_ms: (S - B) * 1000 }], [{ epoch_s: S, source: 'up' }])).toEqual([]);
  });
});

describe('refusals (synthetic)', () => {
  const sc = scene({ boot: T0 + 7200, downS: 30, behindS: 261, sync: T0 + 7200 + 3600 });

  test('no re-timing across a boot the phone did not observe: an up with no uptime decides nothing', () => {
    expect(detectClockShift(sc.rows, [{ epoch_s: sc.sync + 2, uptime_ms: null }], sc.syncs)).toEqual([]);
  });

  test('a later observed boot before the sync ends the boot: its sync is the later one', () => {
    // A second boot (observed) between the first boot and the sync: the first boot has no sync of its own.
    const ups = [...sc.ups, { epoch_s: sc.sync - 60, uptime_ms: 30_000 }];
    const s = detectClockShift(sc.rows, ups, [...sc.syncs, { epoch_s: sc.sync - 60, source: 'up' }]);
    expect(s.every((x) => x.bootS > sc.boot)).toBe(true);
  });

  test('no decision on fewer than 20 rows', () => {
    const few = scene({ boot: T0 + 150, downS: 0, behindS: 261, sync: T0 + 150 + 3600, start: T0 });
    // 15 pre-boot rows; the post-boot rows give 20 cadence steps, so the decision stands on those -
    // provided the start of the post-boot stream is in view. Stamped 261 s behind, it begins BEFORE the
    // first pre-boot row (rows[0]), so on these rows alone it may have begun earlier still: no decision
    // (review: rule 2 placed it from where the rows happened to start)...
    expect(few.rows[0].epoch_s).toBe(T0 + 151 - 261);
    expect(detectClockShift(few.rows, few.ups, few.syncs)).toEqual([]);
    // ...and with an earlier log in view (an hour's rows ending an hour before, a separate stream), it is placed.
    const earlier = Array.from({ length: 360 }, (_, k) => row(T0 - 7200 + k * 10, 30));
    const inView = [...earlier, ...few.rows];
    const placed = detectClockShift(inView, few.ups, few.syncs);
    expect(placed).toHaveLength(1);
    expect(Math.abs(placed[0].offsetS - 261)).toBeLessThanOrEqual(placed[0].uncertaintyS);
    // ...but with only 15 post-boot rows before the sync there are not 20 steps of this boot: no decision.
    // (Here they are also written over the pre-boot stream, 261 s behind a 30 s reboot: the gap at
    // the sync is then the downtime after the pre-boot rows, and the one-stream guard refuses it.)
    const short = scene({ boot: T0 + 7200, downS: 30, behindS: 261, sync: T0 + 7200 + 150 });
    expect(detectClockShift(short.rows, short.ups, short.syncs)).toEqual([]);
    const shortClear = scene({ boot: T0 + 7200, downS: 600, behindS: 261, sync: T0 + 7200 + 150 });
    expect(detectClockShift(shortClear.rows, shortClear.ups, shortClear.syncs)).toEqual([]);
    expect(detectClockShift(sc.rows.slice(0, 20), sc.ups, sc.syncs)).toEqual([]);
  });

  test('a proxy sync lag beyond the allowance only ever misses, it never invents', () => {
    expect(SETTIME_PROXY_LAG_S).toBe(25);
    const late = scene({ boot: T0 + 7200, downS: 30, behindS: 261, sync: T0 + 7200 + 3600 });
    const ups = [{ epoch_s: late.sync + 120, uptime_ms: (late.sync + 120 - late.boot) * 1000 }];
    expect(detectClockShift(late.rows, ups, [{ epoch_s: late.sync + 120, source: 'up' }])).toEqual([]);
  });
});

/* ----------------------------------------------------------------------- *
 * The repository: the breadcrumb and the readers that must not see it
 * ----------------------------------------------------------------------- */

type Repo = typeof import('../src/db');
type Dq = typeof import('../src/lib/dq');
function fresh(): { DB: Repo; dq: Dq } {
  let DB!: Repo; let dq!: Dq;
  jest.isolateModules(() => { DB = require('../src/db'); dq = require('../src/lib/dq'); });
  return { DB, dq };
}

describe("'settime' rows in link_events", () => {
  let nowSpy: jest.SpyInstance<number, []>;
  beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000); });
  afterEach(() => nowSpy.mockRestore());

  test('are read by listSetTimes only: not by listLinkEvents, listAllLinkEvents or the cloud push', async () => {
    const { DB } = fresh();
    await DB.recordLinkEvent(A, 'down', 'x', NOW - 100);
    await DB.recordLinkEvent(A, 'settime', null, NOW - 50);
    await DB.recordLinkEvent(A, 'up', 'boot=POWERON', NOW - 48, { uptimeMs: 1000, resetReason: 1 });
    expect((await DB.listLinkEvents(A, 0)).map((r) => r.event)).toEqual(['down', 'up']);
    expect((await DB.listAllLinkEvents(0)).map((r) => r.event).sort()).toEqual(['down', 'up']);
    // The mirror's CHECK allows only 'up'/'down': a 'settime' row pushed would refuse the whole chunk.
    expect((await DB.linkEventsForSync(A, 0)).map((r) => r.event)).toEqual(['down', 'up']);
    expect(await DB.listSetTimes(A, 0)).toEqual([{ epoch_s: NOW - 50, event: 'settime', reset_reason: null, uptime_ms: null }]);
    expect(await DB.listSetTimes(A, NOW - 49)).toEqual([]);
  });

  test('runDetectors over the repository: 733a 10-18 window, the seed stands alone, and a second run writes nothing', async () => {
    const { DB, dq } = fresh();
    const fx = loadFixture('441d644f733a_20260929_20261020');
    const lo = A_SEED.from_s - 6 * 3600;
    const hi = A_SEED.to_s! + 2 * 3600;
    const rows = fx.samples.filter((s) => s.board_epoch_s >= lo && s.board_epoch_s <= hi && s.volts != null);
    await DB.insertSamples(A, rows.map((s) => ({ epochS: s.board_epoch_s, volts: s.volts!, amps: s.amps ?? 0, tempC: s.temp_raw, soc: s.soc })));
    const ev = LINKS.devices[A].filter(([e]) => e >= lo - 86_400 && e <= hi + 86_400);
    await DB.insertPulledLinkEvents(ev.map(([epoch_s, event, reset_reason, uptime_ms]) => ({
      device_id: A, epoch_s, event: event as 'up' | 'down', reason: null, reset_reason, uptime_ms, crash_flags: null,
      loop_phase: null, ble_phase: null, sampler_phase: null, bulk_op: null, exc_pc: null, ds_since_connect: null, ds_since_bulk: null,
    })));
    const r1 = await dq.runDetectors(A);
    expect(r1.failed).toEqual([]);
    const shifts = (await DB.listAnnotations(A, { includeRetracted: true })).filter((a) => a.kind === 'CLOCK_SHIFTED');
    expect(shifts).toHaveLength(1);
    expect(shifts[0]).toMatchObject({ source: 'analysis', from_s: A_SEED.from_s, to_s: A_SEED.to_s });
    const r2 = await dq.runDetectors(A);
    expect(r2.written).toBe(0);
  });

  test('runDetectors, staged as a phone ingests it (seedless copy of the 733a 10-18 rows, in-sample regression pin): no post-sync row at the backlog run, the shift is still placed when it arrives', async () => {
    // Review finding (B4.6 round 1): the first run after the backlog lands may see no row stamped
    // after the sync (60 s parked cadence; a pull racing the BLE insert). Rule 1 has no `first`,
    // rule 2's stream breaks at the 174 s hole, the run decides nothing - and the watermark moved
    // to board 16:22:54, so later runs loaded samples only from 11:22 and never saw the boot. The
    // runner now hands detectClock the whole boot-to-sync span of every boot whose first sync is in
    // the judged window (clockContextFrom), so the decision waits for the row it needs.
    const { DB, dq } = fresh();
    const dev = 'aa00000f733a';
    const fx = loadFixture('441d644f733a_20260929_20261020');
    const lo = A_SEED.from_s - 6 * 3600;
    const hi = A_SEED.to_s! + 2 * 3600;
    const all = fx.samples.filter((s) => s.board_epoch_s >= lo && s.board_epoch_s <= hi && s.volts != null);
    const shifted = (s: typeof all[number]) => (s.dq & DQ_BITS.CLOCK_SHIFTED) !== 0;
    const pre = all.filter((s) => !shifted(s) && s.board_epoch_s <= A_SEED.to_s!);
    const backlog = all.filter(shifted);
    const post = all.filter((s) => !shifted(s) && s.board_epoch_s > A_SEED.to_s!);
    expect(backlog).toHaveLength(3279);
    expect(post.length).toBeGreaterThan(0);
    const put = (rs: typeof all) => DB.insertSamples(dev, rs.map((s) => ({
      epochS: s.board_epoch_s, volts: s.volts!, amps: s.amps ?? 0, tempC: s.temp_raw, soc: s.soc })));
    const SYNC_UP = 1792340842;   // the 16:27:22Z 'up' that reports the 02:56:44Z boot
    const links = (from: number, to: number) => DB.insertPulledLinkEvents(LINKS.devices[A]
      .filter(([e]) => e >= from && e < to)
      .map(([epoch_s, event, reset_reason, uptime_ms]) => ({
        device_id: dev, epoch_s, event: event as 'up' | 'down', reason: null, reset_reason, uptime_ms, crash_flags: null,
        loop_phase: null, ble_phase: null, sampler_phase: null, bulk_op: null, exc_pc: null, ds_since_connect: null, ds_since_bulk: null,
      })));
    expect(LINKS.devices[A].some(([e, ev, , up]) => e === SYNC_UP && ev === 'up' && up != null)).toBe(true);
    const shiftsOf = async () => (await DB.listAnnotations(dev, { includeRetracted: true })).filter((a) => a.kind === 'CLOCK_SHIFTED');

    // (1) The pre-reboot rows and the link history before the reboot.
    await put(pre);
    await links(lo - 86_400, A_SEED.from_s);
    expect((await dq.runDetectors(dev)).failed).toEqual([]);
    // (2) The backlog up to board 16:22:54 and the 16:27:22 'up' - no row after the sync yet.
    await put(backlog);
    await links(A_SEED.from_s, SYNC_UP + 1);
    const r2 = await dq.runDetectors(dev);
    expect(r2.failed).toEqual([]);
    expect(await shiftsOf()).toEqual([]);       // nothing decided: the gap is not in view
    // (3) The rows logged on the corrected clock, and the later link events.
    await put(post);
    await links(SYNC_UP + 1, hi + 86_400);
    const r3 = await dq.runDetectors(dev);
    expect(r3.failed).toEqual([]);
    const got = await shiftsOf();
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ source: 'detector', detector: 'detectClock', from_s: 1792291943, to_s: 1792340574 });
    expect([got[0].from_s, got[0].to_s]).toEqual([A_SEED.from_s, A_SEED.to_s]);
    expect(got[0].params).toMatchObject({ offset_s: 261, uncertainty_s: 10, rule: 'gap' });
    // And a further run adds nothing.
    expect((await dq.runDetectors(dev)).written).toBe(0);
  });

  test("runDetectors on a board with no seed: one detector row from the phone's own 'settime', and re-syncing the same window adds nothing", async () => {
    const { DB, dq } = fresh();
    const dev = 'aabbccddeeff';
    const base = NOW - 3 * 86_400;
    const sc = scene({ boot: base + 7200, downS: 600, behindS: 261, sync: base + 7200 + 3 * 3600, syncSource: 'settime' });
    await DB.insertSamples(dev, sc.rows.map((r) => ({ epochS: r.epoch_s, volts: r.volts!, amps: r.amps!, tempC: r.temp_c, soc: null })));
    await DB.recordLinkEvent(dev, 'settime', null, sc.sync);
    await DB.recordLinkEvent(dev, 'up', 'boot=TASK_WDT', sc.ups[0].epoch_s, { uptimeMs: sc.ups[0].uptime_ms, resetReason: 6 });
    const r1 = await dq.runDetectors(dev);
    expect(r1.failed).toEqual([]);
    const rows1 = (await DB.listAnnotations(dev)).filter((a) => a.kind === 'CLOCK_SHIFTED');
    expect(rows1).toHaveLength(1);
    expect(rows1[0]).toMatchObject({ source: 'detector', detector: 'detectClock' });
    expect(rows1[0].params).toMatchObject({ settime_source: 'settime', board_clock: 1, uncertainty_s: 10 });
    const off = rows1[0].params!.offset_s as number;
    expect(Math.abs(off - 261)).toBeLessThanOrEqual(10);
    expect(rows1[0].from_s).toBe(sc.boot - off);
    expect(await dq.runDetectors(dev, { fromS: 0 })).toMatchObject({ written: 0 });
    expect((await DB.listAnnotations(dev)).filter((a) => a.kind === 'CLOCK_SHIFTED')).toHaveLength(1);
    // The watchdog's BOOT_BURST was placed on the BOARD clock in the same run (detectClock informs the
    // detectors after it), so there is one burst row, at boot - offset, not a second one a run later.
    const bursts = (await DB.listAnnotations(dev)).filter((a) => a.kind === 'BOOT_BURST');
    expect(bursts).toHaveLength(1);
    expect(bursts[0].from_s).toBe(sc.boot - off);
    // Nothing deleted or rewritten: every row is still in the table with its board stamp.
    const n = await (await DB.db()).getFirstAsync<{ n: number }>('SELECT COUNT(*) n FROM samples WHERE device_id = ?', [dev]);
    expect(n!.n).toBe(sc.rows.length);
  });
});

describe("store.ts writes the 'settime' breadcrumb right after a successful SetTime", () => {
  const tick = () => new Promise<void>((r) => setImmediate(r));
  async function settle(n = 20) { for (let i = 0; i < n; i++) await tick(); }
  const BLE = { id: 'p1', deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' as const };
  let h: StoreHarness;
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    FakeTransport.reset();
    h = loadStore();
  });
  afterEach(async () => {
    await h.dispose();
    jest.useRealTimers();
  });

  test('one settime row stamped with the time sent, before the up row; the readers of link events do not see it', async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    // A slow SetTime write: the phone clock moves 30 s while it is in flight. The row must carry the
    // value SENT, not the time the write returned (review note: a later stamp lands after rows the
    // board logged on the corrected clock, and probe = S - 5 then misses the gap).
    fake.once('sendCommand', () => { jest.setSystemTime(Date.now() + 30_000); return undefined; });
    await h.useApp.getState().connectTo(BLE, null);
    await settle();
    const sent = fake.calls.sendCommand.find((c) => c[0] === Command.SetTime);
    expect(sent).toBeDefined();
    const payload = sent![1] as Uint8Array;
    const sentS = new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0, true);
    const st = await h.DB.listSetTimes(FAKE_DEVICE_ID, 0);
    expect(st).toHaveLength(1);
    expect(st[0].epoch_s).toBe(sentS);
    expect(Math.floor(Date.now() / 1000) - sentS).toBeGreaterThanOrEqual(30);
    const ups = (await h.DB.listLinkEvents(FAKE_DEVICE_ID, 0)).filter((r) => r.event === 'up');
    expect(ups).toHaveLength(1);
    expect(st[0].epoch_s).toBeLessThanOrEqual(ups[0].epoch_s);
    expect((await h.DB.listLinkEvents(FAKE_DEVICE_ID, 0)).some((r) => (r.event as string) === 'settime')).toBe(false);
  });

  test('a SetTime that fails writes no settime row (and the connect fails as before)', async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    fake.once('sendCommand', new Error('write failed'));
    await expect(h.useApp.getState().connectTo(BLE, null)).rejects.toThrow();
    await settle();
    expect(await h.DB.listSetTimes(FAKE_DEVICE_ID, 0)).toEqual([]);
  });
});
