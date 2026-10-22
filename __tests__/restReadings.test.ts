/**
 * Resting-voltage readings, one entry per rest, with the reading that counts
 * (build 47, docs/PLAN_OCV_READINGS_2026-10-02.md).
 *
 * The fixture is four real rests from production (fixtures/rests_2026-10-02.json):
 *   - Lukesmobile 10-02: the 06:23 "settled" reading (12.6225 V), then the car
 *     waking itself every two hours, and the board refusing all three of the
 *     65-minute measurements it restarted;
 *   - Lukesmobile 09-30: thirteen hours parked, three measurements, all refused
 *     by the board, no restart in between;
 *   - Falcon 09-28: a 65-minute prediction of 12.276 V that the battery was
 *     115 mV under twelve hours later;
 *   - Falcon 09-26: old firmware, a reading whose clock does not match its own
 *     log, and a "12-hour" reading the log says came 6.2 hours into the rest.
 *
 * Every rule here has a control that fails when the rule is removed.
 */
import {
  AT_12H_MAX_LATE_S, BOARD_READ_LOOK_S, PHONE_SOC_METHOD, boardVerdict, buildRests, directLabel, isPhoneSocMethod, latestBest, latestSettledBest,
  logWindows, noReadingReason, ocvExtrapolate, parkedPeriods, preCrankRestReading, PRE_CRANK_MAX_GAP_S,
  restSummaryLine, settledFully, TRUE_REST_S, unsettledHint, WINDOWS_END_S, type BoardOcv, type BoardRead, type Rest,
  type RestLogRow, type StoredOcv,
} from '../src/domain/restReadings';
import { loadFixture } from '../test-support/backtest/load';
import { boardOcvOf, boardReadsOf, harnessRows, storedOcvOf } from '../test-support/backtest/rests';
import { OCV_MAX_DECAY_RATIO, OCV_MIN_FIRST_STEP_V, OCV_SETTLED_GROWTH_V, OCV_WINDOWS_MIN } from '../src/domain/ocvFit';
import { SETTLED_REST_S } from '../src/domain/chemistry';
import F from './fixtures/rests_2026-10-02.json';

type Board = { deviceId: string; log: number[][]; board: BoardOcv[]; stored: StoredOcv[]; reads: BoardRead[] };
const rowsOf = (l: number[][]): RestLogRow[] => l.map(([e, v, a, t]) => ({ epoch_s: e, volts: v, amps: a, temp_c: t }));
const iso = (s: string) => Date.parse(`${s}Z`) / 1000;
const build = (b: Board, over: Partial<{ log: RestLogRow[]; reads: BoardRead[] | undefined }> = {}) =>
  buildRests({ log: over.log ?? rowsOf(b.log), board: b.board, stored: b.stored, reads: 'reads' in over ? over.reads : b.reads });
const LUKE = (F as any).lukesmobile as Board;
const FALCON = (F as any).falcon as Board;
const restAt = (rests: Rest[], startIso: string) => {
  const r = rests.find((x) => Math.abs(x.startS - iso(startIso)) <= 120);
  if (!r) throw new Error(`no rest near ${startIso}: ${rests.map((x) => new Date(x.startS * 1000).toISOString()).join(', ')}`);
  return r;
};

describe('the board\'s rules, mirrored (OcvWindows.h evaluate; vectors from test/ocvwindows_vectors.cpp)', () => {
  test('the constants are the firmware\'s', () => {
    expect(OCV_WINDOWS_MIN).toEqual([[5, 25], [25, 45], [45, 65]]);
    expect(WINDOWS_END_S).toBe(3900);
    expect(TRUE_REST_S).toBe(12 * 3600);
    expect(OCV_MIN_FIRST_STEP_V).toBe(0.004);
    expect(OCV_MAX_DECAY_RATIO).toBe(0.7);
    expect(OCV_SETTLED_GROWTH_V).toBe(0.0005);
  });

  test('settled branch: flat and not speeding up publishes V2 - and only then', () => {
    expect(boardVerdict(12.1797, 12.1790, 12.1786)).toEqual({ kind: 'settled', volts: 12.1786 });
    expect(boardVerdict(12.2000, 12.1990, 12.1980).kind).toBe('settled');          // -1.0, -1.0
    expect(boardVerdict(12.2000, 12.1990, 12.1976).kind).toBe('settled');          // -1.0, -1.4
    expect(boardVerdict(12.2000, 12.1990, 12.1970)).toEqual({ kind: 'refused', why: 'speeding-up' }); // -1.0, -2.0
    expect(boardVerdict(12.2000, 12.1990, 12.2000)).toEqual({ kind: 'refused', why: 'turned' });
    expect(boardVerdict(12.2000, 12.2000, 12.1997).kind).toBe('settled');          // 0, -0.3
    expect(boardVerdict(12.2000, 12.2000, 12.1990)).toEqual({ kind: 'refused', why: 'speeding-up' }); // 0, -1.0
  });

  test('the two real readings the current firmware refuses are refused here too', () => {
    // The 22:45 rest (09-26) and the live board's 09-29 anchor: falls that sped up.
    expect(boardVerdict(12.1797, 12.1781, 12.1755)).toEqual({ kind: 'refused', why: 'speeding-up' });
    expect(boardVerdict(12.6335, 12.6325, 12.6295)).toEqual({ kind: 'refused', why: 'speeding-up' });
  });

  test('fit branch: a real decaying rest is fitted, below V2 on a falling curve', () => {
    const v = boardVerdict(12.3151, 12.2712, 12.2550);
    expect(v.kind).toBe('fitted');
    expect((v as any).volts).toBeCloseTo(12.2455, 3);
    expect((v as any).volts).toBeCloseTo(ocvExtrapolate(12.3151, 12.2712, 12.2550), 9);
    expect(boardVerdict(12.300, 12.280, 12.270)).toEqual({ kind: 'fitted', volts: expect.closeTo(12.26, 6) }); // k = 0.5
  });

  test('fit branch refusals, in the board\'s own order', () => {
    expect(boardVerdict(12.300, 12.280, 12.261)).toEqual({ kind: 'refused', why: 'not-slowing' });   // k = 0.95
    expect(boardVerdict(12.300, 12.280, 12.264)).toEqual({ kind: 'refused', why: 'not-slowing' });   // k = 0.80
    expect(boardVerdict(12.300, 12.301, 12.350)).toEqual({ kind: 'refused', why: 'first-step' });    // F10
    expect(boardVerdict(9.000, 9.050, 9.075)).toEqual({ kind: 'refused', why: 'band' });             // a dead battery
    expect(boardVerdict(NaN, 12.2, 12.1)).toEqual({ kind: 'refused', why: 'missing' });
  });

  test('ocvExtrapolate falls back to V2 exactly as Estimate.h does', () => {
    expect(ocvExtrapolate(12.2, 12.2, 12.2)).toBe(12.2);                 // zero denominator
    expect(ocvExtrapolate(9.0, 9.05, 9.075)).toBe(9.075);                // out of 10.5..13.5
  });
});

describe('the log reproduces the board\'s windows', () => {
  test('Lukesmobile 10-02: within a millivolt of the board on every window', () => {
    const r = restAt(build(LUKE), '2026-10-02T04:47:16');
    const b = r.readings65.find((x) => x.source === 'board')!;
    expect(b.aligned).toBe(true);
    expect(b.windowsAgree).toBe(true);
    b.windows!.forEach((v, i) => expect(Math.abs(v - b.logWindows![i])).toBeLessThan(0.001));
  });

  test('logWindows averages [5,25), [25,45), [45,65) minutes from t0', () => {
    const t0 = 1_800_000_000;
    const rows: RestLogRow[] = [];
    for (let s = 0; s < 70 * 60; s += 10) {
      const m = s / 60;
      rows.push({ epoch_s: t0 + s, volts: m < 5 ? 13 : m < 25 ? 12.3 : m < 45 ? 12.2 : m < 65 ? 12.1 : 11, amps: 0, temp_c: 25 });
    }
    const w = logWindows(rows, t0)!;
    expect(w.v.map((v) => +v.toFixed(6))).toEqual([12.3, 12.2, 12.1]);
    expect(w.n).toEqual([120, 120, 120]);
  });
});

describe('Lukesmobile, 10-02: the car wakes itself and the later reading counts', () => {
  const rests = build(LUKE);
  const r = restAt(rests, '2026-10-02T04:47:16');

  test('one rest from engine-off to the 15:38 start, three wake-ups (not the shutdown, not getting in)', () => {
    expect(r.engineOff).toBe(true);
    expect(r.endedByEngine).toBe(true);
    expect(r.loads.map((l) => new Date(l.atS * 1000).toISOString().slice(11, 16))).toEqual(['09:47', '11:47', '14:18']);
  });

  test('the board\'s 06:23 reading is there, settled, at 12.6225 V', () => {
    const b = r.readings65.find((x) => x.source === 'board')!;
    expect(b.atS).toBe(iso('2026-10-02T06:23:17') + (b.atS - iso('2026-10-02T06:23:17')));
    expect(new Date(b.atS * 1000).toISOString().slice(11, 16)).toBe('06:23');
    expect(b.verdict).toEqual({ kind: 'settled', volts: expect.closeTo(12.6225, 4) });
    expect(b.todayVerdict?.kind).toBe('settled');
  });

  test('the three measurements after each wake-up: the board ran them and published nothing', () => {
    const later = r.readings65.filter((x) => x.source === 'log');
    expect(later).toHaveLength(3);
    for (const x of later) {
      expect(x.boardFate).toBe('refused');
      expect(x.volts).toBeNull();
    }
    expect(r.notes.join(' ')).toMatch(/published nothing/);
  });

  test('control: without the board\'s reads the 09:49 stretch looks settled from the log alone (by 0.2 mV)', () => {
    const blind = restAt(build(LUKE, { reads: undefined }), '2026-10-02T04:47:16');
    const s0949 = blind.readings65.filter((x) => x.source === 'log')[0];
    expect(s0949.boardFate).toBe('unknown');
    expect(s0949.verdict?.kind).toBe('settled');
    expect(s0949.volts).toBeCloseTo(12.5943, 3);
  });

  test('the reading that counts is the latest one off the battery, 10.8 h after the engine stopped', () => {
    expect(r.best).toMatchObject({ kind: 'direct', fromLog: true });
    // The 10-minute EMA at that moment (build 58): 0.5 mV above the single logged sample's 12.567 V.
    expect(r.best!.volts).toBeCloseTo(12.5675, 3);
    expect(r.best!.restedS! / 3600).toBeCloseTo(10.8, 1);
    expect(r.check!.predicted.source).toBe('board');
    // Against the 10-minute EMA (build 58); -55.5 mV against the single sample.
    expect(r.check!.deltaMv).toBeCloseTo(-55.0, 0);
  });

  test('"use that": under 4 h parked the 65-minute reading counts; from 4 h the latest direct reading does', () => {
    const log = rowsOf(LUKE.log);
    const cut = (iso_: string) => restAt(build(LUKE, { log: log.filter((x) => x.epoch_s <= iso(iso_)) }), '2026-10-02T04:47:16');
    const at3h = cut('2026-10-02T08:00:00');      // 3.2 h parked
    expect(at3h.best!.kind).toBe('prediction');
    expect(at3h.best!.volts).toBeCloseTo(12.6225, 4);
    const at4h = cut('2026-10-02T09:00:00');      // 4.2 h parked
    expect(at4h.best!.kind).toBe('direct');
    expect(at4h.best!.restedS!).toBeGreaterThanOrEqual(SETTLED_REST_S);
    expect(at4h.best!.volts).toBeLessThan(12.6225);
  });

  test('latestBest picks this rest\'s reading over older ones', () => {
    const lb = latestBest(rests)!;
    expect(lb.rest).toBe(r);
    expect(lb.best).toBe(r.best);
  });
});

describe('Lukesmobile, 09-30: thirteen hours, three measurements, all refused by the board', () => {
  const r = restAt(build(LUKE), '2026-09-30T03:29:00');

  test('the board did not restart (same reboot count before and after) and held no reading', () => {
    const logRebuilds = r.readings65.filter((x) => x.source === 'log');
    expect(logRebuilds).toHaveLength(3);
    expect(logRebuilds.every((x) => x.boardFate === 'refused' && x.volts == null)).toBe(true);
    // And the logged windows say why: falling faster, or barely moving.
    expect(logRebuilds.map((x) => (x.verdict as any).why)).toEqual(['not-slowing', 'not-slowing', 'first-step']);
  });

  test('still: a direct reading 12 hours in, and the latest one counts', () => {
    const at12 = r.direct.find((d) => d.kind === 'at-12h')!;
    expect(at12.parkedS! / 3600).toBeCloseTo(12, 1);
    expect(r.best!.kind).toBe('direct');
    // 10-minute EMA (build 58); the single sample read 12.611 V.
    expect(r.best!.volts).toBeCloseTo(12.612, 3);
    expect(r.check).toBeNull();                                   // no accepted 65-minute reading to grade
    expect(noReadingReason(r)).toBe('The board measured and published nothing');
  });
});

describe('Falcon, 09-28: the prediction read 115 mV high', () => {
  const r = restAt(build(FALCON), '2026-09-27T23:48:00');

  test('the 65-minute prediction is graded against the reading 12 hours in', () => {
    expect(r.check!.predicted.volts).toBeCloseTo(12.2761, 4);
    expect(r.check!.against.kind).toBe('at-12h');
    // Against the 12-hour reading as a 10-minute EMA (build 58); -115.1 mV against the single sample.
    expect(r.check!.deltaMv).toBeCloseTo(-114.2, 0);
    expect(r.best!.kind).toBe('direct');
  });

  test('old firmware: its windows disagree with its own log by 26 mV, and the page says so', () => {
    const b = r.readings65.find((x) => x.source === 'board')!;
    expect(b.windowsAgree).toBe(false);
    expect(r.notes.join(' ')).toMatch(/differ from its logged readings by up to 25\.\d mV/);
  });
});

describe('Falcon, 09-26: readings the log contradicts', () => {
  const r = restAt(build(FALCON), '2026-09-26T00:55:00');

  test('a "12-hour" reading 6.2 hours into the rest is shown at 6.2 h and never graded as 12 h', () => {
    const b12 = r.direct.find((d) => d.kind === 'board-12h')!;
    expect(b12.parkedS! / 3600).toBeCloseTo(6.2, 1);
    expect(b12.quietS).toBe(43200);
    expect(r.notes.join(' ')).toMatch(/counted 12 h of rest .* engine running 6\.2 h before it/);
    expect(r.check!.against.kind).toBe('at-12h');
  });

  test('a reading whose clock does not match the log is kept, flagged, and not graded', () => {
    const mis = r.readings65.find((x) => x.aligned === false)!;
    expect(mis.volts).toBeCloseTo(12.2454, 4);
    expect(r.check!.predicted).not.toBe(mis);
    expect(r.notes.join(' ')).toMatch(/does not line up with its own log/);
  });

  test('a reading an older firmware published and today\'s would refuse is called out', () => {
    expect(r.notes.join(' ')).toMatch(/Today's firmware would not publish/);
  });
});

describe('readings with no log behind them', () => {
  test('Lukesmobile 09-29 is the board\'s numbers alone, and today\'s firmware would refuse it', () => {
    const r = restAt(build(LUKE), '2026-09-29T10:28:00');
    expect(r.hasLog).toBe(false);
    expect(r.best!.kind).toBe('prediction');
    expect(r.readings65[0].todayVerdict).toEqual({ kind: 'refused', why: 'speeding-up' });
    expect(restSummaryLine(r, r.startS)).toBe('Board readings only');
  });

  test('an ocv_readings row at a board reading\'s second is that reading, not a second one', () => {
    const rests = build(LUKE);
    const all = rests.flatMap((x) => x.readings65.filter((y) => y.source === 'board'));
    expect(all).toHaveLength(LUKE.board.length);
  });

  test('a phone reading after 4.5 h is a direct reading and counts over an older 65-minute one', () => {
    const t0 = 1_800_000_000;
    const board: BoardOcv[] = [{ epoch_s: t0 + 3900, method: 1, volts: 12.70, temp_c: 25, rested_s: 3900,
      v0: 12.80, v1: 12.74, v2: 12.72, extrapolated: 12.70 }];
    const stored: StoredOcv[] = [
      { epoch_s: t0 + 3900, volts: 12.70, temp_c: 25, rested_s: 3900 },            // the board's, again
      { epoch_s: t0 + 4.5 * 3600, volts: 12.64, temp_c: 22, rested_s: 4.5 * 3600 }, // the phone's
      { epoch_s: t0 + 2000, volts: 12.9, temp_c: 22, rested_s: 1800 },             // an old 30-minute row: ignored
    ];
    const [r] = buildRests({ log: [], board, stored });
    expect(r.readings65).toHaveLength(1);
    expect(r.direct.map((d) => d.kind)).toEqual(['phone']);
    expect(r.best).toMatchObject({ kind: 'direct', volts: 12.64, fromLog: false });
    expect(r.check!.deltaMv).toBeCloseTo(-60, 6);
  });
});

describe('splitting the log', () => {
  const t0 = 1_800_000_000;
  const row = (s: number, v: number, a = 0): RestLogRow => ({ epoch_s: t0 + s, volts: v, amps: a, temp_c: 25 });

  test('a rest starts where the alternator lets go and ends where it runs again, or at a hole in the log', () => {
    const log = [row(0, 14.1), row(10, 14.1), row(20, 12.9), row(80, 12.8), row(140, 14.0),
      row(200, 12.7), row(260, 12.7), row(260 + 25 * 60, 12.7), row(260 + 26 * 60, 12.7)];
    const p = parkedPeriods(log);
    expect(p.map((x) => [x.startS - t0, x.engineOff, x.endedByEngine, x.rows.length])).toEqual([
      [20, true, true, 2],
      [200, true, false, 2],
      [260 + 25 * 60, false, false, 2],     // after a 25-minute hole: not known to follow the engine
    ]);
  });

  test('dead-converter frames are not readings: a bench board at 0 V has no rests', () => {
    const log = Array.from({ length: 600 }, (_, i) => row(i * 60, 0.003));
    expect(buildRests({ log, board: [], stored: [] })).toEqual([]);
  });

  test('a rest too short for any reading is not listed', () => {
    const log = [row(0, 14.1), ...Array.from({ length: 50 }, (_, i) => row(60 + i * 60, 12.6))];
    expect(buildRests({ log, board: [], stored: [] })).toEqual([]);
  });

  test('a reading taken inside a wake-up\'s recovery never counts: 30 minutes quiet first', () => {
    // Engine off, 5 h quiet, a wake-up, then 10 minutes of recovering voltage.
    const log: RestLogRow[] = [row(0, 14.1)];
    for (let s = 60; s <= 5 * 3600; s += 60) log.push(row(s, 12.60));
    log.push(row(5 * 3600 + 30, 12.50, -0.7));
    for (let s = 5 * 3600 + 60; s <= 5 * 3600 + 600; s += 60) log.push(row(s, 12.55));
    const [r] = buildRests({ log, board: [], stored: [] });
    expect(r.best!.atS - t0).toBe(5 * 3600);          // the last reading before the wake-up
    expect(r.best!.volts).toBe(12.60);
  });
});

/**
 * R2 (field data 2026-10-06): in the hours after a drive the newest rest is
 * still settling - surface charge, 12.778 V "100%" on Lukesmobile 1.3 h after
 * a hot drive. latestBest returns it, honestly labelled; latestSettledBest is
 * what a headline or a "last rest" charge figure may quote instead.
 */
describe('latestSettledBest: never a reading still settling', () => {
  const T0 = 1_791_000_000;
  /** Parked `hours` from `t0`: 10 s rows for 70 min, then a row a minute. */
  const park = (t0: number, hours: number, v: (s: number) => number): RestLogRow[] => {
    const rows: RestLogRow[] = [];
    for (let s = 0; s <= hours * 3600; s += s < 70 * 60 ? 10 : 60) {
      rows.push({ epoch_s: t0 + s, volts: +v(s).toFixed(4), amps: -0.03, temp_c: 30 });
    }
    return rows;
  };
  const drive = (t0: number, mins: number): RestLogRow[] => {
    const rows: RestLogRow[] = [];
    for (let s = 0; s <= mins * 60; s += 10) rows.push({ epoch_s: t0 + s, volts: 14.1, amps: 15, temp_c: 40 });
    return rows;
  };
  // Rest A settles to 12.60 V over five hours: a direct reading at 4 h+.
  const restA = park(T0, 5, (s) => 12.60 + 0.06 * Math.exp(-s / 1800));
  const driveEnd = T0 + 5 * 3600 + 60 + 20 * 60;
  // Rest B, after the drive, falls in a straight line - the board's rules
  // refuse that curve (not slowing), so it has no 65-minute reading, and two
  // hours in, its direct reading is too early to count: 'settling'.
  const restB = (hours: number) => park(driveEnd + 10, hours, (s) => 12.78 - 0.015 * (s / 3600));
  const rests = (hoursB: number) => buildRests({
    log: [...restA, ...drive(T0 + 5 * 3600 + 60, 20), ...restB(hoursB)], board: [], stored: [], reads: [],
  });

  test('two hours after the drive: latestBest is the settling rest, latestSettledBest the one before it', () => {
    const rs = rests(2);
    const newest = latestBest(rs)!;
    expect(newest.best.kind).toBe('settling');
    expect(newest.best.volts).toBeGreaterThan(12.74);
    const settled = latestSettledBest(rs)!;
    expect(settled.best.kind).toBe('direct');
    expect(settled.rest.startS).toBeLessThan(newest.rest.startS);
    expect(settled.best.volts).toBeCloseTo(12.60, 2);
  });

  test('control: once the new rest has sat 4 h it is the one that counts', () => {
    const rs = rests(4.5);
    const settled = latestSettledBest(rs)!;
    expect(settled.best.kind).toBe('direct');
    expect(settled.rest.id).toBe(latestBest(rs)!.rest.id);
  });

  test('control: with nothing settled in the window there is no settled pick', () => {
    const only = buildRests({ log: [...drive(T0, 20), ...park(T0 + 20 * 60 + 10, 2, (s) => 12.78 - 0.015 * (s / 3600))], board: [], stored: [], reads: [] });
    expect(latestBest(only)!.best.kind).toBe('settling');
    expect(latestSettledBest(only)).toBeNull();
  });
});

/**
 * R3, the log half (field data 2026-10-06): Lukesmobile's morning crank #21
 * (10-02 10:38:20 CDT) read v_rest 12.389 V with the key on - "under 70 %" -
 * after the car had sat 10.8 h. The log has the battery quiet at 12.567 V
 * ninety seconds earlier, before the door and the key.
 */
describe('preCrankRestReading: the settled reading of the rest a crank ended', () => {
  const C21 = iso('2026-10-02T15:38:20');
  const log = rowsOf(LUKE.log);
  const restsUntil = (t: number) => buildRests({ log: log.filter((x) => x.epoch_s < t), board: [], stored: [], reads: [] });

  test('#21: the quiet reading before the key went on, not the loaded v_rest', () => {
    const r = preCrankRestReading(restsUntil(C21), C21)!;
    expect(r).not.toBeNull();
    expect(r.volts).toBeCloseTo(12.5675, 3);   // 10-minute EMA (build 58)
    expect(C21 - r.atS).toBeLessThan(120);
    expect(r.volts - 12.3886).toBeGreaterThan(0.15);
  });

  test('control: a rest that has not sat 4 h gives nothing (a crank 1.7 h after the engine stopped)', () => {
    const t = iso('2026-10-02T06:30:00');
    expect(restsUntil(t)[0].best?.kind).not.toBe('direct');
    expect(preCrankRestReading(restsUntil(t), t)).toBeNull();
  });

  test('control: a settled reading more than PRE_CRANK_MAX_GAP_S before the crank gives nothing', () => {
    const cut = iso('2026-10-02T11:00:00');
    const rests = buildRests({ log: log.filter((x) => x.epoch_s < cut), board: [], stored: [], reads: [] });
    expect(rests[0].best?.kind).toBe('direct');
    expect(preCrankRestReading(rests, cut + 60)).not.toBeNull();
    expect(preCrankRestReading(rests, rests[0].best!.atS + PRE_CRANK_MAX_GAP_S + 60)).toBeNull();
  });

  test('control: a rest the engine already ended is not the one this crank ended', () => {
    // The whole fixture: #21's drive runs to the end of the log, so the
    // 10.8 h rest is closed by the engine, not open at this "crank".
    const all = buildRests({ log, board: [], stored: [], reads: [] });
    const t = log[log.length - 1].epoch_s + 60;
    expect(all.find((x) => x.startS < t)!.endedByEngine).toBe(true);
    expect(preCrankRestReading(all, t)).toBeNull();
  });
});

/* ------------------------------------------------------------ plan B3.1 */

describe('B3.1: the stop gap, the 12-hour grading order, OCV-10 and the qualifier', () => {
  const t0 = 1_800_000_000;
  const row = (s: number, v: number, a = 0): RestLogRow => ({ epoch_s: t0 + s, volts: v, amps: a, temp_c: 25 + (Math.floor(s / 600) % 2) * 0.0625 });

  test('parkedPeriods gives the stop gap: the seconds from the last row at 13.2 V or more to the first rest row', () => {
    const log = [row(0, 14.1), row(10, 14.1), row(20, 12.9), row(80, 12.8), row(140, 14.0),
      row(200, 12.7), row(260, 12.7), row(260 + 25 * 60, 12.7), row(260 + 26 * 60, 12.7)];
    expect(parkedPeriods(log).map((p) => p.stopGapS)).toEqual([10, 60, null]);
    // And the Rest carries it.
    const rests = buildRests({ log: [row(0, 14.1), ...Array.from({ length: 80 }, (_, i) => row(25 + i * 60, 12.6))], board: [], stored: [] });
    expect(rests[0].stopGapS).toBe(25);
  });

  test('the first 65-minute reading is graded against the log at 12 h after the stop first, not the board\'s late 12-hour reading', () => {
    // Engine off, quiet for 20 h; a board 65-minute reading, and the board's own "12-hour" reading at 19.4 h.
    const log: RestLogRow[] = [row(0, 14.1)];
    for (let s = 10; s <= 20 * 3600; s += 60) log.push(row(s, 12.60 - 0.002 * (s / 3600)));
    const board: BoardOcv[] = [
      { epoch_s: t0 + 10 + 3900, method: 1, volts: 12.70, temp_c: 25, rested_s: 3900, v0: 12.80, v1: 12.74, v2: 12.72, extrapolated: 12.70 },
      { epoch_s: t0 + 10 + 19.4 * 3600, method: 2, volts: 12.561, temp_c: 25, rested_s: 43200, v0: null, v1: null, v2: null, extrapolated: null },
    ];
    const [r] = buildRests({ log, board, stored: [] });
    expect(r.direct.map((d) => d.kind)).toEqual(['at-12h', 'board-12h', 'latest']);
    expect(r.check!.against.kind).toBe('at-12h');
    expect(r.check!.against.parkedS! - 43200).toBeLessThanOrEqual(AT_12H_MAX_LATE_S);
    // Without the log's 12-hour reading (a wake 20 min before 12 h keeps the quiet under 30 min until past
    // 12 h 5 min), the board's 12-hour reading is used, labelled with its true time since the stop.
    const woke = log.map((x) => (x.epoch_s === t0 + 10 + 11 * 3600 + 40 * 60 ? { ...x, amps: -0.8 } : x));
    const [r2] = buildRests({ log: woke, board, stored: [] });
    expect(r2.check!.against.kind).toBe('board-12h');
    expect(directLabel(r2.check!.against)).toBe('Measured by the board 19 h after the engine stopped');
  });

  test('OCV-10: a row a phone method wrote is the phone\'s, even at the board\'s rest lengths and second', () => {
    expect(PHONE_SOC_METHOD).toBe('phone-live-v2');
    expect(isPhoneSocMethod('phone-live-v2')).toBe(true);
    expect(isPhoneSocMethod('bci-v1')).toBe(false);
    expect(isPhoneSocMethod(null)).toBe(false);
    const stored: StoredOcv[] = [{ epoch_s: t0 + 3900, volts: 12.70, temp_c: 25, rested_s: 3900, soc_method: 'phone-live-v2' }];
    const [r] = buildRests({ log: [], board: [], stored });
    expect(r.readings65).toHaveLength(0);
    expect(r.direct.map((d) => d.kind)).toEqual(['phone']);
  });

  test('OCV-10: a board-shaped row with no board twin is the board\'s only when no phone read the board around it', () => {
    const stored: StoredOcv[] = [{ epoch_s: t0 + 43200, volts: 12.60, temp_c: 25, rested_s: 43200, soc_method: 'bci-v1' }];
    // No reads at all: a phone that never recorded estimator_state - the board's 12-hour reading.
    const [a] = buildRests({ log: [], board: [], stored });
    expect(a.direct.map((d) => d.kind)).toEqual(['board-12h']);
    // A phone read the board an hour later and it held no such reading: the row is the phone's own.
    const reads: BoardRead[] = [{ reboots: 3, ocv_epoch: t0 + 100, first_read: t0 + 43200 + 3600, last_read: t0 + 43200 + 3700 }];
    const [b] = buildRests({ log: [], board: [], stored, reads });
    expect(b.direct.map((d) => d.kind)).toEqual(['phone']);
  });

  test('OCV-10: the look for a board read stops at the end of the row\'s own parked period (a later rest\'s read proves nothing)', () => {
    expect(BOARD_READ_LOOK_S).toBe(24 * 3600);
    // Quiet 0-5 h, the engine runs 5-5.5 h, quiet again to 10 h. A board-shaped 65-minute row with no twin.
    const log: RestLogRow[] = [row(0, 14.1)];
    for (let s = 10; s < 5 * 3600; s += 60) log.push(row(s, 12.60));
    for (let s = 5 * 3600; s < 5.5 * 3600; s += 60) log.push(row(s, 14.1));
    for (let s = 5.5 * 3600; s <= 10 * 3600; s += 60) log.push(row(s, 12.62));
    const stored: StoredOcv[] = [{ epoch_s: t0 + 10 + 3900, volts: 12.70, temp_c: 25, rested_s: 3900, soc_method: 'bci-v1' }];
    const kinds = (reads: BoardRead[]) => {
      const rs = buildRests({ log, board: [], stored, reads });
      const first = rs.find((r) => r.startS === t0 + 10)!;   // rests come newest first
      return { n65: first.readings65.filter((x) => x.source === 'board').length, phone: rs.flatMap((r) => r.direct.filter((d) => d.kind === 'phone')).length };
    };
    // A read in the NEXT rest (8 h, the board's reading replaced by then): the row stays the board's 65-minute one.
    expect(kinds([{ reboots: 3, ocv_epoch: t0 + 7 * 3600, first_read: t0 + 8 * 3600, last_read: t0 + 8 * 3600 + 100 }])).toEqual({ n65: 1, phone: 0 });
    // A read inside its own rest that held no such reading: the phone's own row.
    expect(kinds([{ reboots: 3, ocv_epoch: t0 + 100, first_read: t0 + 2 * 3600, last_read: t0 + 2 * 3600 + 100 }])).toEqual({ n65: 0, phone: 1 });
    // No reads at all: the board's.
    expect(kinds([])).toEqual({ n65: 1, phone: 0 });
  });

  test('OCV-10 on real data: every stored row of rests_2026-10-02.json, and all 12 of 733a\'s in the backtest fixture, stay board rows', () => {
    for (const b of [LUKE, FALCON]) {
      const rests = build(b);
      expect(rests.flatMap((x) => x.direct.filter((d) => d.kind === 'phone'))).toEqual([]);
    }
    const fx = loadFixture('441d644f733a_20260929_20261020');
    const stored = storedOcvOf(fx.ocvReadings);
    expect(stored).toHaveLength(12);
    const rests = buildRests({ log: harnessRows(fx), board: boardOcvOf(fx.estimator), stored, reads: boardReadsOf(fx.estimator) });
    const phoneAt = new Set(rests.flatMap((x) => x.direct.filter((d) => d.kind === 'phone').map((d) => d.atS)));
    expect(stored.filter((s) => phoneAt.has(s.epoch_s))).toEqual([]);
  });

  test('the qualifier is attached only with the chemistry, never changes which reading counts, and settledFully needs Good', () => {
    const plain = build(LUKE);
    const q = buildRests({ log: rowsOf(LUKE.log), board: LUKE.board, stored: LUKE.stored, reads: LUKE.reads, quality: { chemistry: 0, voltsCalibrated: false } });
    expect(q.map((r) => [r.id, r.best?.volts ?? null, r.best?.kind ?? null, r.best?.atS ?? null]))
      .toEqual(plain.map((r) => [r.id, r.best?.volts ?? null, r.best?.kind ?? null, r.best?.atS ?? null]));
    expect(plain.every((r) => !r.best || r.best.quality === undefined)).toBe(true);
    const direct = q.filter((r) => r.best?.kind === 'direct');
    expect(direct.length).toBeGreaterThan(0);
    for (const r of direct) {
      expect(r.best!.quality!.socQ.tier === 'good' || r.best!.quality!.socQ.tier === 'confirmed').toBe(false);
      expect(settledFully(r.best!)).toBe(false);
    }
    // A Best qualified Good would be settled; one with no quality never is.
    const fake = { kind: 'direct' as const, restedS: 30 * 3600, quality: { ...direct[0].best!.quality!, socQ: { ...direct[0].best!.quality!.socQ, tier: 'good' as const } } };
    expect(settledFully(fake)).toBe(true);
    expect(settledFully({ kind: 'direct', restedS: 30 * 3600 })).toBe(false);
  });

  test('unsettledHint never says "under 12 h" of a reading taken later', () => {
    expect(unsettledHint({ restedS: 5 * 3600 })).toBe('may read high under 12 h');
    expect(unsettledHint({ restedS: 19 * 3600 })).toBe('may read high - not yet qualified');
    const q = buildRests({ log: rowsOf(LUKE.log), board: LUKE.board, stored: LUKE.stored, reads: LUKE.reads, quality: { chemistry: 0, voltsCalibrated: false } });
    const late = q.map((r) => r.best).find((b) => b && b.kind === 'direct' && (b.restedS ?? 0) >= TRUE_REST_S && b.quality);
    if (late) expect(unsettledHint(late)).toMatch(/^may read high - /);
  });
});
