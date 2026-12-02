/**
 * E47: a drive's end state (src/domain/driveEnd.ts) on synthetic fixtures - ended, in progress, or cut short - and the
 * words each one puts on the Drive screen and the Drives list. No production rows: every fixture is built here.
 *
 * Chris, 2026-12-02: "make sure if the drive is there it's not showing this false warning", then "Can you just remove
 * the warnings period". The honesty rule still binds: a drive whose end is not known never reads as complete.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { deriveTrips, MAX_GAP_S, type LogPoint, type Trip } from '../src/domain/trips';
import {
  driveEnd, driveEndWords, rowsAfter, sameDriveEnd, END_ROW_MAX_S, IN_PROGRESS_S, STALE_CHECK_S, type DriveEndEvidence,
} from '../src/domain/driveEnd';
import {
  ENGINE_OFF_HEARD_CODE, ENGINE_OFF_HELD_S, ENGINE_STARTED_CODE, engineOffHeardEvent, heardEngineRunningS, heardEngineStopS,
} from '../src/lib/engineEvents';
import { prepareEvent, resetEventLogForTests } from '../src/lib/eventLog';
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
const clock = (s: number) => `T+${Math.round(s - T0)}`;

/** The evidence a phone holds for the drive in `log`, now `nowS`. */
function judge(log: LogPoint[], ev: Partial<DriveEndEvidence> & { nowS: number }) {
  const trip = tripOf(log);
  const end = driveEnd(trip, { ...rowsAfter(log, trip.endedAt), ...ev });
  return { trip, end, words: driveEndWords(end) };
}
/** The row the store writes for a stop this phone heard hold (lib/engineEvents.ts), as the reader gets it. */
const heldRow = (stoppedS: number) => {
  const e = engineOffHeardEvent({ stoppedS, lastEngineS: stoppedS - 0.5, heldS: ENGINE_OFF_HELD_S });
  return { code: e.code, epoch_ms: e.atMs };
};

const LOG = driving();
const E = LOG[LOG.length - 1].epoch_s;
/** A car parked where it stopped, the phone's fixes standing still around the stop. */
const still = [0, 20, 40, 60, 90].map((d) => ({ epoch_s: E - 30 + d, lat: 33.0, lng: -96.7, speed_mps: 0, accuracy_m: 8 }));
/** The car still moving after the last reading: 15 m/s eastwards. */
const moving = [0, 30, 60, 90, 120].map((d) => ({ epoch_s: E - 30 + d, lat: 33.0, lng: -96.7 + d * 0.00016, speed_mps: 15, accuracy_m: 8 }));
/** The board's log, complete: two engine-off rows and an hour parked at its 60 s cadence. */
const ENDED_LOG = [...LOG, ...parkedRows(E + 10, 2), ...parkedRows(E + 70, 60, 12.6, 60)];

describe('the parked-after-download case: the phone took the log, the engine stopped and stayed off, the phone left', () => {
  // The last download reached E with the engine running; the board's engine-off row was due at E+10, after the phone
  // had gone. The phone's frames showed the engine off from E+6 and still off 30 s later: it wrote the held stop.
  const heard = heardEngineStopS(heldRow(E + 6))!;
  const links = [{ epoch_s: E + 45, event: 'down' }];

  test('it ENDED: "Engine off", no "at least" - and its totals read "so far" until the log rules out a restart', () => {
    for (const fixes of [still, []]) {
      const { end, words } = judge(LOG, { heardStopsS: [heard], links, fixes, nowS: E + 3 * 3600 });
      expect(end.state).toBe('ended');
      expect(end.endedBy).toBe('engine-off-heard');
      // The log stops at E: a restart inside five minutes would be this same drive (deriveTrips MAX_GAP_S).
      expect(end.provisional).toBe(true);
      expect(words.status).toBeNull();
      expect(words.durationPrefix).toBeUndefined();
      expect(words.durationHint).toBe('so far');
      expect(words.duration('20 min')).toBe('20 min so far');
      expect(words.soFar).toBe(' so far');
      expect(words.endName).toBe('Engine off');
      expect(words.endLine('2:19 PM')).toBe('Engine off 2:19 PM');
      expect(words.pinLabel('2:19 PM')).toBe('Parked · 2:19 PM');
      expect(words.explain(clock)).toMatch(/engine off at T\+1200\. A restart within five minutes would be the same drive/);
    }
  });

  test('once the log reaches five minutes past the end, the end is final and carries no label at all', () => {
    const log = [...LOG, ...parkedRows(E + MAX_GAP_S, 2, 12.6, 60)];      // the first row after E is 5 min later
    const { end, words } = judge(log, { heardStopsS: [heard], nowS: E + 3 * 3600 });
    expect(end.endedBy).toBe('engine-off-heard');
    expect(end.provisional).toBe(false);
    expect([words.durationHint, words.soFar, words.duration('20 min'), words.explain(clock)]).toEqual([undefined, '', '20 min', null]);
  });

  test('a stop heard after the next row was due is not the end: one sample interval, no more', () => {
    const { end } = judge(LOG, { heardStopsS: [E + 12], links, fixes: still, nowS: E + 3600 });
    expect(end.state).toBe('cut-short');
    // A stop heard BEFORE an earlier charging row is a stop the engine came back from.
    expect(judge(LOG, { heardStopsS: [E - 60], nowS: E + 3600 }).end.state).toBe('cut-short');
  });

  test('only a held stop is read: the route diary\'s "the board said the engine stopped" row never is', () => {
    const diary = { code: 'trip.ended', epoch_ms: (E + 5) * 1000 };
    expect(heardEngineStopS(diary)).toBeNull();
    expect(heardEngineStopS({ code: 'trip.left_without_car', epoch_ms: (E + 5) * 1000 })).toBeNull();
    expect(heardEngineStopS({ code: ENGINE_OFF_HEARD_CODE, epoch_ms: (E + 5) * 1000 })).toBe(E + 5);
    const { end, words } = judge(LOG, { links, fixes: still, nowS: E + 3600 });
    expect(end.state).toBe('cut-short');
    expect(end.cutShortBy).toEqual(['not-downloaded']);
    expect(words.durationPrefix).toBe('at least');
    expect(words.duration('20 min')).toBe('at least 20 min');
    expect(words.endName).toBe('Last reading');
    expect(words.pinLabel('2:19 PM')).toBe('Last reading · 2:19 PM');
    expect(words.endLine('Today 2:19 PM')).toBe('Last reading Today 2:19 PM');
    expect(words.soFar).toBe(' so far');
  });

  test('the cut-short reason says the rest may never come: the monitor may have stopped recording there', () => {
    expect(judge(LOG, { nowS: E + 3600 }).words.explain(clock)).toBe(
      'The monitor\'s readings here stop at T+1200 with the engine still running, and nothing shows the drive ended there. '
      + 'Either the rest has not been downloaded yet - it appears once a phone next connects to the monitor - or the monitor '
      + 'stopped recording here. Until then the drive lasted at least the time shown, and the totals are so far.');
  });

  test('the park accumulator: opened within one sample interval AND open 30 s by the read; a fresh or closed one says nothing', () => {
    const opened = { read_at: E + 600, park_open: 1, park_seconds: 594 };      // opened at E+6, open ten minutes
    expect(judge(LOG, { parkReads: [opened], nowS: E + 3600 }).end.endedBy).toBe('park-opened');
    // Opened 100 s later: the engine stopped somewhere before that, not necessarily at E.
    expect(judge(LOG, { parkReads: [{ ...opened, park_seconds: 500 }], nowS: E + 3600 }).end.state).toBe('cut-short');
    // Read 5 s after it opened at E+6: a park opens on any single Resting pass, so a dip reads exactly like this.
    expect(judge(LOG, { parkReads: [{ read_at: E + 11, park_open: 1, park_seconds: 5 }], nowS: E + 3600 }).end.state).toBe('cut-short');
    // Closed seconds after E is KeyOn after a stop as often as a running engine (firmware main.cpp): no state from it.
    expect(judge(LOG, { parkReads: [{ read_at: E + 5, park_open: 0, park_seconds: 0 }], nowS: E + 3600 }).end.cutShortBy).toEqual(['not-downloaded']);
  });
});

describe('a one-frame flag drop mid-drive is not an engine stop (1c8f5733cfae 11-16 19:37:53)', () => {
  // The shape: charging rows to E; the board's ENGINE_RUNNING dropped for a frame at E+1.5 (the diary wrote "the board
  // said the engine stopped"); the route recorder heard the engine again at E+2.3; the log, when it came, charged on.
  test('with only the diary\'s row and the restart, it is never ended - in progress while fresh, cut short after', () => {
    const ran = heardEngineRunningS({ code: ENGINE_STARTED_CODE, epoch_ms: (E + 2.3) * 1000 })!;
    const fresh = judge(LOG, { enginesHeardS: [ran], nowS: E + 70, checkedAtS: E + 14 });
    expect(fresh.end.state).toBe('in-progress');
    const later = judge(LOG, { enginesHeardS: [ran], nowS: E + 3600, checkedAtS: E + 3600 });
    expect(later.end.state).toBe('cut-short');
    expect(later.end.cutShortBy).toEqual(['engine-ran-on']);
    expect(later.words.explain(clock)).toMatch(/A phone heard the engine running at T\+1202, after this reading\./);
  });

  test('even a held stop at E+1.5 is undone by an engine heard after it, inside the join window', () => {
    const ran = E + 2.3;
    expect(judge(LOG, { heardStopsS: [E + 1.5], enginesHeardS: [ran], nowS: E + 3600 }).end.state).not.toBe('ended');
    // ...and so is a park that opened then, and two engine-off rows the log has not yet gone past.
    expect(judge(LOG, { parkReads: [{ read_at: E + 600, park_open: 1, park_seconds: 594 }], enginesHeardS: [ran], nowS: E + 3600 }).end.state).not.toBe('ended');
    expect(judge([...LOG, ...parkedRows(E + 10, 2)], { enginesHeardS: [E + 200], nowS: E + 3600 }).end.state).not.toBe('ended');
    // An engine heard past the join window is another drive; one the log already covers is the log's to say.
    expect(judge(LOG, { heardStopsS: [E + 1.5], enginesHeardS: [E + MAX_GAP_S + 1], nowS: E + 3600 }).end.state).toBe('ended');
    expect(judge(ENDED_LOG, { enginesHeardS: [E + 200], nowS: E + 5 * 3600 }).end.state).toBe('ended');
  });

  test('the live watch never turns a flicker into a stop: only a stop held 30 s is returned, once', () => {
    const dev = 'flicker-e47';
    resetLiveEngine(dev);
    const run = TFlag.ENGINE_RUNNING | TFlag.CHARGING;
    expect(noteLiveEngine(dev, T0, 0.5, run, 13.9)).toBeNull();
    // A flag drop for a few frames at 13.1 V, then the engine again: nothing held.
    for (let s = 1; s <= 5; s++) expect(noteLiveEngine(dev, T0 + s, 1, 0, 13.1)).toBeNull();
    expect(noteLiveEngine(dev, T0 + 6, 1, run, 13.9)).toBeNull();
    expect(liveEngineEnd(dev)?.stoppedS).toBeNull();
    // A real stop: off from T0+7 and still off 30 s later.
    let held = null;
    for (let s = 7; s <= 7 + ENGINE_OFF_HELD_S + 5 && !held; s++) held = noteLiveEngine(dev, T0 + s, 1, TFlag.AT_REST, 12.7);
    expect(held).toEqual({ stoppedS: T0 + 7, lastEngineS: T0 + 6, heldS: ENGINE_OFF_HELD_S });
    // Once: the frames after it return nothing more.
    expect(noteLiveEngine(dev, T0 + 60, 1, TFlag.AT_REST, 12.7)).toBeNull();
    resetLiveEngine(dev);
  });
});

describe('this phone hearing the engine now', () => {
  test('comes first: a heard stop or engine-off rows a moment before do not make it "Engine off"', () => {
    const e = driveEnd({ endedAt: E }, { nextRows: [], logEndS: E, heardStopsS: [E + 1.5], liveEngineS: E + 50, nowS: E + 55 });
    expect(e.state).toBe('in-progress');
    expect(e.inProgressBy).toBe('engine-heard');
    // Two engine-off rows (a long load dip), with this phone hearing the engine 30 s later.
    expect(judge([...LOG, ...parkedRows(E + 10, 2, 13.1)], { liveEngineS: E + 30, nowS: E + 35 }).end.state).toBe('in-progress');
  });

  test('only within the join window: an engine heard a day later is another drive, not this one still going', () => {
    const e = driveEnd({ endedAt: E }, { nextRows: [], logEndS: E, liveEngineS: E + 86400, nowS: E + 86405, checkedAtS: E + 86000 });
    expect(e.state).toBe('cut-short');
    expect(driveEndWords(e).explain(clock)).not.toMatch(/still going/);
    // Within it and heard now: in progress, however old the download.
    expect(judge(LOG, { nowS: E + 290, checkedAtS: E + 280, liveEngineS: E + 285 }).end.inProgressBy).toBe('engine-heard');
    expect(judge(LOG, { nowS: E + 900, checkedAtS: E + 400, liveEngineS: E + 600 }).end.state).toBe('cut-short');
  });
});

describe('the board logged the engine off', () => {
  test('the next TWO rows are engine-off rows, 10 s apart: ended, and final once the log is five minutes past', () => {
    const { end, words } = judge(ENDED_LOG, { nowS: E + 4000 });
    expect(end.endedBy).toBe('engine-off-row');
    expect(end.provisional).toBe(false);
    expect(words.status).toBeNull();
    expect(words.soFar).toBe('');
  });

  test('two engine-off rows and the log ends there: ended, but "so far" - the 2026-12-02 screenshot drive restarted', () => {
    // 1c8f5733ce4a 12-02: engine off 20:37:37, cranked again 20:40:49, one drive of 42 min with two starts.
    const { end, words } = judge([...LOG, ...parkedRows(E + 10, 2)], { nowS: E + 120 });
    expect(end.state).toBe('ended');
    expect(end.provisional).toBe(true);
    expect(words.endName).toBe('Engine off');
    expect(words.duration('31 min')).toBe('31 min so far');
  });

  test('ONE row under 13.2 V is not a stop: a load transient reads the same (1c8f5733cfae 11-21 22:58:23, 13.178 V)', () => {
    const one = [...LOG, { epoch_s: E + 10, volts: 13.178, amps: -19.6, temp_c: 20, soc: null }];
    expect(judge(one, { nowS: E + 60 }).end.state).toBe('in-progress');
    const old = judge(one, { nowS: E + 3600 });
    expect(old.end.state).toBe('cut-short');
    // One row then nothing is the log ending, not a gap in it.
    expect(old.end.cutShortBy).toEqual(['not-downloaded']);
  });

  test('one dropped row (21 s, 34 s) still ends it; a minute is the most, between each pair', () => {
    for (const gap of [21, 34, END_ROW_MAX_S]) expect(judge([...LOG, ...parkedRows(E + gap, 2, 12.7, gap)], { nowS: E + 3600 }).end.state).toBe('ended');
    expect(judge([...LOG, ...parkedRows(E + END_ROW_MAX_S + 1, 2)], { nowS: E + 3600 }).end.state).toBe('cut-short');
    const late2 = judge([...LOG, ...parkedRows(E + 10, 1), ...parkedRows(E + 200, 3, 12.6, 60)], { nowS: E + 3600 }).end;
    expect(late2.state).toBe('cut-short');
    expect(late2.cutShortBy).toEqual(['log-gap']);
    expect(late2.gapS).toBe(200);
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
    const end = driveEnd(first, { ...rowsAfter(log, first.endedAt), nowS: E + 420, checkedAtS: E + 420, liveEngineS: E + 415 });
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
    judge(LOG, { enginesHeardS: [E + 2], nowS: E + 3600 }),
  ];
  for (const { words } of ends) {
    const text = [words.status, words.durationPrefix, words.durationHint, words.duration('20 min'), words.soFar,
      words.endName, words.pinLabel('2:19 PM'), words.endLine('2:19 PM'), words.explain(clock)].join(' ');
    expect(text).not.toMatch(/warning|partial/i);
  }
});

test('an end that says the same is the same object to a screen\'s memo; any change is a new one', () => {
  const a = judge(LOG, { nowS: E + 3600 }).end;
  expect(sameDriveEnd(a, judge(LOG, { nowS: E + 7200 }).end)).toBe(true);
  expect(sameDriveEnd(a, judge(LOG, { fixes: moving, nowS: E + 3600 }).end)).toBe(false);
  expect(sameDriveEnd(undefined, a)).toBe(false);
});

describe('the held stop\'s event row', () => {
  beforeEach(() => resetEventLogForTests());

  test('is stamped when the stop began and is never rate-limited: two stops 20 s apart both get a row', () => {
    const row = (stoppedS: number) => prepareEvent(
      { ...engineOffHeardEvent({ stoppedS, lastEngineS: stoppedS - 1, heldS: 30 }), deviceId: 'D' }, (stoppedS + 30) * 1000);
    const first = row(T0), second = row(T0 + 20);
    expect(first?.epoch_ms).toBe(T0 * 1000);
    expect(second?.epoch_ms).toBe((T0 + 20) * 1000);
    expect([first, second].map((r) => r && heardEngineStopS(r))).toEqual([T0, T0 + 20]);
    expect(first?.code).toBe(ENGINE_OFF_HEARD_CODE);
    expect(first?.device_id).toBe('D');
  });

  test('the route recorder still writes the engine-running row the reader looks for; the store writes the stop', () => {
    const src = readFileSync(join(__dirname, '../src/lib/tripTracker.ts'), 'utf8');
    expect(src).toContain(`note('${ENGINE_STARTED_CODE}'`);
    // The held stop comes from the telemetry handler, before and outside the route recorder's tracking() branch.
    const store = readFileSync(join(__dirname, '../src/state/store.ts'), 'utf8');
    const at = store.indexOf('const heldStop = noteLiveEngine(');
    expect(at).toBeGreaterThan(-1);
    expect(store.indexOf('if (heldStop) logEvent({ ...engineOffHeardEvent(heldStop)', at)).toBeGreaterThan(at);
    expect(store.indexOf('const followTheEngine', at)).toBeGreaterThan(at);
  });
});

test('the live watch: a break in the frames starts a new watch, and no stop is dated after it', () => {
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
  // A break in the frames (over a minute): the engine was heard before it, but its stop was not heard.
  noteLiveEngine(dev, T0 + 200, 196, TFlag.AT_REST, 12.6);
  expect(liveEngineEnd(dev)?.stoppedS).toBeNull();
  noteLiveEngine(dev, T0 + 201, 1, TFlag.AT_REST, 12.6);
  expect(liveEngineEnd(dev)?.stoppedS).toBeNull();
  let held = null;
  for (let s = 202; s < 260; s++) held = held ?? noteLiveEngine(dev, T0 + s, 1, TFlag.AT_REST, 12.6);
  expect(held).toBeNull();
  resetLiveEngine(dev);
});
