/**
 * E47: a drive's end state (src/domain/driveEnd.ts) on synthetic fixtures - ended, in progress, or cut short - and the
 * words each one puts on the Drive screen and the Drives list. No production rows: every fixture is built here.
 *
 * Chris, 2026-12-02: "make sure if the drive is there it's not showing this false warning", then "Can you just remove
 * the warnings period". The honesty rule still binds: a drive whose end is not known never reads as complete.
 */
import { deriveTrips, type LogPoint, type Trip } from '../src/domain/trips';
import {
  driveEnd, driveEndWords, nextRowAfter, END_ROW_MAX_S, IN_PROGRESS_S, STALE_CHECK_S, type DriveEndEvidence,
} from '../src/domain/driveEnd';
import { ENGINE_STOPPED_WHY, heardEngineStopS, routeEndedMessage, ROUTE_ENDED_CODE } from '../src/lib/tripDiary';
import { liveEngineEnd, noteLiveEngine, resetLiveEngine } from '../src/state/liveEngine';
import { TFlag } from '../src/device/contract';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const T0 = 1_800_000_000;
/** A 20 min drive logged every 10 s with the alternator up; it ends at its last row, E. */
function driving(from = T0, mins = 20): LogPoint[] {
  const out: LogPoint[] = [];
  for (let s = 0; s <= mins * 60; s += 10) out.push({ epoch_s: from + s, volts: 14.0, amps: 6, temp_c: 20, soc: null });
  return out;
}
const parkedRows = (from: number, n: number, volts = 12.7, step = 10): LogPoint[] =>
  Array.from({ length: n }, (_, i) => ({ epoch_s: from + i * step, volts, amps: -0.4, temp_c: 20, soc: null }));
const tripOf = (log: LogPoint[]): Trip => deriveTrips('D', log, [])[0];
const clock = (s: number) => `T+${s - T0}`;

/** The evidence a phone holds for the drive in `log`, now `nowS`. */
function judge(log: LogPoint[], ev: Partial<DriveEndEvidence> & { nowS: number }) {
  const trip = tripOf(log);
  const end = driveEnd(trip, { nextRow: nextRowAfter(log, trip.endedAt), ...ev });
  return { trip, end, words: driveEndWords(end) };
}
/** A diary row as the route recorder writes it (lib/tripTracker.ts noteEnded builds it with routeEndedMessage). */
const diary = (atS: number, why: string) => ({ code: ROUTE_ENDED_CODE, epoch_ms: atS * 1000, message: routeEndedMessage(why, 120, 'recorded') });

const LOG = driving();
const E = LOG[LOG.length - 1].epoch_s;
/** A car parked where it stopped, the phone's fixes standing still around the stop. */
const still = [0, 20, 40, 60, 90].map((d) => ({ epoch_s: E - 30 + d, lat: 33.0, lng: -96.7, speed_mps: 0, accuracy_m: 8 }));
/** The car still moving after the last reading: 15 m/s eastwards. */
const moving = [0, 30, 60, 90, 120].map((d) => ({ epoch_s: E - 30 + d, lat: 33.0, lng: -96.7 + d * 0.00016, speed_mps: 15, accuracy_m: 8 }));

describe('the parked-after-download case: the phone took the log, the engine stopped, the phone left', () => {
  // The last download reached E with the engine running; the board's engine-off row was due at E+10, after the phone
  // had gone. The phone heard the board's live frames say the engine stopped at E+6, then lost the link at E+30.
  const heard = heardEngineStopS(diary(E + 6, ENGINE_STOPPED_WHY))!;
  const links = [{ epoch_s: E + 30, event: 'down' }];

  test('it ENDED, with no label at all - hours later, and with or without GPS', () => {
    for (const fixes of [still, []]) {
      const { end, words } = judge(LOG, { heardStopsS: [heard], links, fixes, nowS: E + 3 * 3600 });
      expect(end.state).toBe('ended');
      expect(end.endedBy).toBe('engine-off-heard');
      expect(words.status).toBeNull();
      expect(words.durationPrefix).toBeUndefined();
      expect(words.durationHint).toBeUndefined();
      expect(words.duration('20 min')).toBe('20 min');
      expect(words.soFar).toBe('');
      expect(words.endName).toBe('Engine off');
      expect(words.pinLabel('2:19 PM')).toBe('Parked · 2:19 PM');
      expect(words.explain(clock)).toBeNull();
    }
  });

  test('a stop heard after the next row was due is not the end: one sample interval, no more', () => {
    // E+12: the board would have written another row at E+10 with the engine still running (the real minimum for a
    // drive missing one charging row was 12.0 s after its shown end).
    const { end } = judge(LOG, { heardStopsS: [E + 12], links, fixes: still, nowS: E + 3600 });
    expect(end.state).toBe('cut-short');
    // A stop heard BEFORE an earlier charging row is a stop the engine came back from.
    expect(judge(LOG, { heardStopsS: [E - 60], nowS: E + 3600 }).end.state).toBe('cut-short');
  });

  test('only the board says the engine stopped: a GPS stop, a link drop and the phone\'s own "car stopped" never end it', () => {
    for (const why of ['the car stopped', 'probation lapsed: never reached driving speed', 'the 3 h backstop without the board']) {
      expect(heardEngineStopS(diary(E + 5, why))).toBeNull();
    }
    expect(heardEngineStopS({ ...diary(E + 5, ENGINE_STOPPED_WHY), code: 'trip.left_without_car' })).toBeNull();
    const { end, words } = judge(LOG, { links, fixes: still, nowS: E + 3600 });
    expect(end.state).toBe('cut-short');
    expect(end.cutShortBy).toEqual(['not-downloaded']);
    expect(words.durationPrefix).toBe('at least');
    expect(words.duration('20 min')).toBe('at least 20 min');
    expect(words.endName).toBe('Last reading');
    expect(words.pinLabel('2:19 PM')).toBe('Last reading · 2:19 PM');
    expect(words.endLine('Today 2:19 PM')).toBe('Last reading Today 2:19 PM');
    expect(words.soFar).toBe(' so far');
    expect(words.explain(clock)).toMatch(/stop at T\+1200 with the engine still running/);
    expect(words.explain(clock)).toMatch(/once a phone next connects/);
  });

  test('the board\'s park accumulator opening within one sample interval ends it too; a closed one says nothing', () => {
    const opened = { read_at: E + 600, park_open: 1, park_seconds: 594 };      // opened at E+6
    expect(judge(LOG, { parkReads: [opened], nowS: E + 3600 }).end.endedBy).toBe('park-opened');
    // Opened 100 s later: the engine stopped somewhere before that, not necessarily at E.
    expect(judge(LOG, { parkReads: [{ ...opened, park_seconds: 500 }], nowS: E + 3600 }).end.state).toBe('cut-short');
    // Closed seconds after E is KeyOn after a stop as often as a running engine (firmware main.cpp): no state from it.
    expect(judge(LOG, { parkReads: [{ read_at: E + 5, park_open: 0, park_seconds: 0 }], nowS: E + 3600 }).end.cutShortBy).toEqual(['not-downloaded']);
  });

  test('the writer and the reader share one message builder', () => {
    // lib/tripTracker.ts must build the ended line with routeEndedMessage and pass ENGINE_STOPPED_WHY from endDrive,
    // or the diary row stops being read as a heard stop and every such drive falls back to cut short.
    const src = readFileSync(join(__dirname, '../src/lib/tripTracker.ts'), 'utf8');
    expect(src).toMatch(/routeEndedMessage\(why, n, what\)/);
    expect(src).toMatch(/why: ENGINE_STOPPED_WHY/);
    expect(src).not.toMatch(/'the board said the engine stopped'/);
  });
});

describe('the board logged the engine off', () => {
  test('the next row 10 s later is an engine-off row: ended', () => {
    const log = [...LOG, ...parkedRows(E + 10, 3)];
    const { end, words } = judge(log, { nowS: E + 40 });
    expect(end.endedBy).toBe('engine-off-row');
    expect(words.status).toBeNull();
  });

  test('one dropped row (21 s, 34 s) still ends it; a minute is the most', () => {
    for (const gap of [21, 34, END_ROW_MAX_S]) expect(judge([...LOG, ...parkedRows(E + gap, 2)], { nowS: E + 3600 }).end.state).toBe('ended');
    expect(judge([...LOG, ...parkedRows(E + END_ROW_MAX_S + 1, 2)], { nowS: E + 3600 }).end.state).toBe('cut-short');
  });
});

describe('a log gap at the end', () => {
  test('the board stopped recording: the next row 38 min later at 0 V is not an engine-off seen at the end', () => {
    const log = [...LOG, { epoch_s: E + 2280, volts: 0.001, amps: 0, temp_c: null, soc: null }];
    const { end, words } = judge(log, { nowS: E + 5 * 3600 });
    expect(end.state).toBe('cut-short');
    expect(end.cutShortBy).toEqual(['log-gap']);
    expect(end.gapS).toBe(2280);
    expect(words.explain(clock)).toMatch(/38 min gap after this reading/);
    // The rest will not "appear once a phone connects": the log already has what came next.
    expect(words.explain(clock)).not.toMatch(/once a phone next connects/);
  });

  test('a 15 min silence then engine-off rows is still a gap: the engine may have run through it', () => {
    const log = [...LOG, ...parkedRows(E + 893, 5, 12.6, 60)];
    expect(judge(log, { nowS: E + 3 * 3600 }).end.cutShortBy).toEqual(['log-gap']);
  });

  test('a gap is never "in progress", even seconds after a fresh check', () => {
    const log = [...LOG, ...driving(E + 400, 5)];        // a later drive after a 400 s silence
    const first = deriveTrips('D', log, []).find((t) => t.startedAt === T0)!;
    const end = driveEnd(first, { nextRow: nextRowAfter(log, first.endedAt), nowS: E + 420, checkedAtS: E + 420, liveEngineS: E + 415 });
    expect(end.state).toBe('cut-short');
    expect(end.cutShortBy).toContain('log-gap');
  });
});

describe('a mid-drive restart with GPS continuing', () => {
  // The board's log stops at E; the link comes back at E+70 with an uptime of 14 s (it rebooted at E+56); the phone's
  // GPS has the car driving on at 15 m/s.
  const links = [{ epoch_s: E + 20, event: 'down' }, { epoch_s: E + 70, event: 'up', uptime_ms: 14_000 }];

  test('cut short, with the restart and the movement as its reasons - never ended, never "in progress"', () => {
    const { end, words } = judge(LOG, { links, fixes: moving, nowS: E + 600, checkedAtS: E + 90 });
    expect(end.state).toBe('cut-short');
    expect(end.cutShortBy).toEqual(['restart', 'kept-moving']);
    expect(end.restartS).toBe(E + 56);
    expect(words.durationPrefix).toBe('at least');
    expect(words.explain(clock)).toMatch(/The monitor restarted at T\+1256/);
    expect(words.explain(clock)).toMatch(/still moving after it/);
  });

  test('a long uptime is a reconnect, not a restart; a restart hours later is not why this log stops', () => {
    expect(judge(LOG, { links: [{ epoch_s: E + 70, event: 'up', uptime_ms: 4_184_000 }], nowS: E + 3600 }).end.cutShortBy).toEqual(['not-downloaded']);
    expect(judge(LOG, { links: [{ epoch_s: E + 7200, event: 'up', uptime_ms: 10_000 }], nowS: E + 9000 }).end.cutShortBy).toEqual(['not-downloaded']);
  });
});

describe('a drive in progress', () => {
  test('the last reading is a minute old: in progress, its totals "so far"', () => {
    const { end, words } = judge(LOG, { nowS: E + 60 });
    expect(end.state).toBe('in-progress');
    expect(end.inProgressBy).toBe('fresh');
    expect(words.status).toBe('In progress');
    expect(words.durationPrefix).toBeUndefined();
    expect(words.durationHint).toBe('so far');
    expect(words.duration('20 min')).toBe('20 min so far');
    expect(words.endLine('2:19 PM')).toBe('In progress · last reading 2:19 PM');
    expect(words.explain(clock)).toMatch(/still going/);
  });

  test('freshness is measured when this phone last checked, not against the wall clock (the 2026-12-02 screenshot)', () => {
    // The phone pulled at E+120 and was looked at at E+510 with nothing newer: as far as it knows the drive goes on.
    expect(judge(LOG, { nowS: E + 510, checkedAtS: E + 120 }).end.state).toBe('in-progress');
    // Checked when the reading was already over five minutes old: nothing says it is still going.
    expect(judge(LOG, { nowS: E + 510, checkedAtS: E + IN_PROGRESS_S }).end.state).toBe('cut-short');
    // A check that old says nothing about now.
    expect(judge(LOG, { nowS: E + 120 + STALE_CHECK_S + 1, checkedAtS: E + 120 }).end.state).toBe('cut-short');
  });

  test('this phone hearing the engine now keeps it in progress, however old the download', () => {
    // Checked at E+400, when the newest reading was already stale: only the live frames say it is still going.
    const { end } = judge(LOG, { nowS: E + 900, checkedAtS: E + 400, liveEngineS: E + 890 });
    expect(end.inProgressBy).toBe('engine-heard');
    expect(judge(LOG, { nowS: E + 900, checkedAtS: E + 400, liveEngineS: E + 600 }).end.state).toBe('cut-short');
  });
});

describe('no GPS at all', () => {
  test('without fixes the state is the same: GPS only ever adds a reason', () => {
    expect(judge(LOG, { nowS: E + 3600 }).end).toEqual(judge(LOG, { fixes: still, nowS: E + 3600 }).end);
    expect(judge(LOG, { heardStopsS: [E + 4], nowS: E + 3600 }).end.state).toBe('ended');
    expect(judge(LOG, { nowS: E + 30 }).end.state).toBe('in-progress');
  });

  test('a fix with a poor accuracy does not say the car moved', () => {
    const vague = moving.map((f) => ({ ...f, accuracy_m: 400 }));
    expect(judge(LOG, { fixes: vague, nowS: E + 3600 }).end.cutShortBy).toEqual(['not-downloaded']);
    expect(judge(LOG, { fixes: moving, nowS: E + 3600 }).end.cutShortBy).toEqual(['kept-moving']);
  });
});

test('no default-view word says "warning" or "partial"', () => {
  const ends = [
    judge(LOG, { nowS: E + 3600 }), judge(LOG, { nowS: E + 30 }), judge(LOG, { heardStopsS: [E + 3], nowS: E + 3600 }),
    judge([...LOG, { epoch_s: E + 2280, volts: 0, amps: 0, temp_c: null, soc: null }], { nowS: E + 3600 }),
    judge(LOG, { links: [{ epoch_s: E + 70, event: 'up', uptime_ms: 14_000 }], fixes: moving, nowS: E + 600 }),
  ];
  for (const { words } of ends) {
    const text = [words.status, words.durationPrefix, words.durationHint, words.duration('20 min'), words.soFar,
      words.endName, words.pinLabel('2:19 PM'), words.endLine('2:19 PM'), words.explain(clock)].join(' ');
    expect(text).not.toMatch(/warning|partial/i);
  }
});

test('the live watch records when this phone heard the engine stop', () => {
  const dev = 'live-e47';
  resetLiveEngine(dev);
  noteLiveEngine(dev, T0, 0.5, TFlag.ENGINE_RUNNING | TFlag.CHARGING, 14.0);
  noteLiveEngine(dev, T0 + 1, 0.5, TFlag.ENGINE_RUNNING | TFlag.CHARGING, 14.0);
  expect(liveEngineEnd(dev)).toEqual({ lastEngineS: T0 + 1, stoppedS: null, lastFrameS: T0 + 1 });
  noteLiveEngine(dev, T0 + 2, 0.5, 0, 12.9);            // KeyOn: the engine is off
  noteLiveEngine(dev, T0 + 3, 0.5, TFlag.AT_REST, 12.8);
  expect(liveEngineEnd(dev)).toEqual({ lastEngineS: T0 + 1, stoppedS: T0 + 2, lastFrameS: T0 + 3 });
  // Running again: no stop until it is heard again.
  noteLiveEngine(dev, T0 + 4, 0.5, TFlag.ENGINE_RUNNING, 13.0);
  expect(liveEngineEnd(dev)?.stoppedS).toBeNull();
  // A break in the frames (over a minute) starts a new watch: a stop is only one this phone heard happen.
  noteLiveEngine(dev, T0 + 200, 196, TFlag.AT_REST, 12.6);
  expect(liveEngineEnd(dev)?.stoppedS).toBeNull();
  resetLiveEngine(dev);
});
