/**
 * tripStory - a drive told from the board's facts (build 46,
 * docs/PLAN_TRIPS_2026-10-02.md). The real case is Lukesmobile's 04:40 drive
 * of 2026-10-02; the rest are built so each rule is shown discriminating.
 */
import { CHARGING_VOLTS, deriveTrips, MAX_GAP_S, type LogPoint, type Trip } from '../src/domain/trips';
import { tripStory, START_FIX_WINDOW_S, PARKED_MAX_AGE_S, type Fix } from '../src/domain/tripStory';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const FX = require('./fixtures/lukesmobile_2026-10-02_drive.json') as {
  log: [number, number, number][]; fixes: [number, number, number][]; cranks: [number, number][];
};
const realLog: LogPoint[] = FX.log.map(([e, v, a]) => ({ epoch_s: e, volts: v, amps: a, temp_c: 25, soc: null }));
const realFixes: Fix[] = FX.fixes.map(([e, lat, lng]) => ({ epoch_s: e, lat, lng }));
const realCranks = FX.cranks.map(([seq, epochS]) => ({ seq, epochS })) as any[];

describe('the real 04:40 drive (Lukesmobile, crank #20)', () => {
  const trips = deriveTrips('L', realLog, realCranks);
  const trip = trips.find((t) => t.crankSeqs.includes(20))!;
  const prev = trips.find((t) => t.crankSeqs.includes(19)) ?? null;
  const story = tripStory(trip, realLog, { seq: 20, vMin: 8.07, epochS: 1790916029 }, realFixes,
    prev ? prev.endedAt : null, null);

  test('it starts at the crank, at the fix taken while it cranked', () => {
    expect(story.start.epochS).toBe(1790916029);                  // 04:40:29
    expect(story.start.crank).toEqual({ seq: 20, vMin: 8.07 });
    expect(story.start.placeSource).toBe('at-start');
    expect(Math.abs(story.start.place!.epoch_s - 1790916029)).toBeLessThanOrEqual(START_FIX_WINDOW_S);
  });

  test('the board logged the engine off, so the end is CONFIRMED - the 04:49 disconnect is not missing data', () => {
    expect(story.end.confirmed).toBe(true);
    expect(new Date(story.end.epochS * 1000).toISOString().slice(11, 16)).toBe('04:47');
    // The last fix before the stop (04:46:34) is where it ended.
    expect(story.end.place!.epoch_s).toBe(1790916394);
  });

  test('the rest after it is read from the board: the voltage at the stop', () => {
    expect(story.rest).not.toBeNull();
    // 13.08 V just after the engine stopped: surface charge, below the
    // charging threshold that ended the drive, settling from there.
    expect(story.rest!.voltsAtStop).toBeGreaterThan(12);
    expect(story.rest!.voltsAtStop).toBeLessThan(CHARGING_VOLTS);
  });
});

/* ---- built cases ---------------------------------------------------------- */

const T0 = 1_800_000_000;
function drive(from: number, mins: number, step = 10): LogPoint[] {
  const out: LogPoint[] = [];
  for (let s = 0; s <= mins * 60; s += step) out.push({ epoch_s: from + s, volts: 14.1, amps: 20, temp_c: 25, soc: null });
  return out;
}
function parked(from: number, mins: number, volts = 12.6, amps = -0.03, step = 60): LogPoint[] {
  const out: LogPoint[] = [];
  for (let s = 0; s <= mins * 60; s += step) out.push({ epoch_s: from + s, volts, amps, temp_c: 25, soc: null });
  return out;
}
const tripOf = (log: LogPoint[]): Trip => deriveTrips('D', log, [])[0];

test('the log stops while the engine still runs: NOT confirmed - the only case that earns the warning', () => {
  const log = drive(T0, 20);
  const story = tripStory(tripOf(log), log, null, [], null, null);
  expect(story.end.confirmed).toBe(false);
  expect(story.rest).toBeNull();
});

test('engine-off readings after the drive confirm the end', () => {
  const log = [...drive(T0, 20), ...parked(T0 + 20 * 60 + 60, 30)];
  expect(tripStory(tripOf(log), log, null, [], null, null).end.confirmed).toBe(true);
});

test('no fix at the crank: the start is where the board\'s PREVIOUS drive ended - not where the owner walked to after', () => {
  const log = [...drive(T0, 20), ...parked(T0 + 21 * 60, 30)];
  const trip = tripOf(log);
  const prevEnd = T0 - 3 * 3600;
  const parkedFix: Fix = { epoch_s: prevEnd + 30, lat: 33.07, lng: -96.78 };          // the car stopped
  const walked: Fix = { epoch_s: prevEnd + 900, lat: 33.08, lng: -96.79 };           // the owner, 15 min later
  const s1 = tripStory(trip, log, null, [parkedFix, walked], prevEnd, null);
  expect(s1.start.placeSource).toBe('parked-before');
  expect(s1.start.place).toEqual(parkedFix);
  // A previous drive with no fix at its end: no start place, rather than a guess.
  expect(tripStory(trip, log, null, [walked], prevEnd, null).start.place).toBeNull();
  // A previous drive more than a week back is not trusted - and neither is
  // "the last fix before the start" instead: that is a walk (second review).
  const oldEnd = T0 - PARKED_MAX_AGE_S - 3600;
  expect(tripStory(trip, log, null, [{ epoch_s: oldEnd + 10, lat: 1, lng: 1 }], oldEnd, null).start.place).toBeNull();
  expect(tripStory(trip, log, null, [{ epoch_s: T0 - 3600, lat: 2, lng: 2 }], oldEnd, null).start.place).toBeNull();
});

test('a fix minutes into the drive (a geofence start) is not "where the engine started"', () => {
  const log = [...drive(T0, 20), ...parked(T0 + 21 * 60, 30)];
  const trip = tripOf(log);
  const prevEnd = T0 - 3600;
  const parkedFix: Fix = { epoch_s: prevEnd + 20, lat: 33.07, lng: -96.78 };
  const intoDrive: Fix = { epoch_s: T0 + 180, lat: 33.09, lng: -96.77 };
  const s = tripStory(trip, log, { seq: 1, vMin: 8, epochS: T0 - 5 }, [parkedFix, intoDrive], prevEnd, null);
  expect(s.start.placeSource).toBe('parked-before');
  expect(s.start.place).toEqual(parkedFix);
});

test('a drive still running is "in progress", not "missing"', () => {
  const log = drive(T0, 20);
  const trip = tripOf(log);
  expect(tripStory(trip, log, null, [], null, null, trip.endedAt + 30).end.inProgress).toBe(true);
  // Longer than the 120 s autosync: a live drive never flashes "missing" between syncs.
  expect(tripStory(trip, log, null, [], null, null, trip.endedAt + 200).end.inProgress).toBe(true);
  expect(tripStory(trip, log, null, [], null, null, trip.endedAt + 3600).end.inProgress).toBe(false);
});

test('an engine-off reading days later is not this drive\'s rest', () => {
  const log = [...drive(T0, 20), ...parked(T0 + 3 * 86400, 30)];
  expect(tripStory(tripOf(log), log, null, [], null, null).rest).toBeNull();
});

test('the rest: voltage at the stop and later, never the next drive; no parked draw (E52)', () => {
  const stop = T0 + 21 * 60;
  const rest = [
    ...parked(stop, 4, 12.9, -2.5),                          // accessories winding down
    ...parked(stop + 5 * 60, 60, 12.6, -0.4),                // a log that reads a 400 mA "draw"
  ];
  const next = stop + 40 * 60;                               // a new drive 40 min later
  const log = [...drive(T0, 20), ...rest, ...drive(next, 10)];
  const trips = deriveTrips('D', log, []);
  const first = trips.find((t) => t.startedAt === T0)!;
  const story = tripStory(first, log, null, [], null, next);
  expect(story.rest!.voltsAtStop).toBe(12.9);
  // E52: the rest carries no parked draw, whatever the log reads (the 400 mA above is an unzeroed offset as much as a draw).
  expect(story.rest).not.toHaveProperty('parked');
  expect(Object.keys(story.rest!).sort()).toEqual(['fromS', 'laterAfterMin', 'readings', 'toS', 'voltsAtStop', 'voltsLater']);
  expect(story.rest!.toS).toBeLessThan(next);                 // stops at the next drive
  expect(story.rest!.laterAfterMin).toBeLessThanOrEqual(40);
});

/* ---- E52: no parked draw (OPEN_WORK E52, Chris 2026-12-05) ------------- */

describe('E52: tripStory computes no parked draw', () => {
  test('[source-text] no parked draw, no park-accumulator read, nothing from the log amps', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'domain', 'tripStory.ts'), 'utf8');
    expect(src).not.toMatch(/parkedDrawA/);
    expect(src).not.toMatch(/\.amps\b/);
    expect(src).not.toMatch(/parkedDraw(FromRead)?\(|parkReadFor\(|parkedFor\(/);
    expect(src).not.toMatch(/^\s*parked:/m);
  });

  test('a park the board read in full still gives no draw on the story', () => {
    // A 6 h park with a closing accumulator read that the B3.4 code turned into a 200 mA "high" draw.
    const stop = T0 + 20 * 60 + 60;
    const next = stop + 6 * 3600;
    const log = [...drive(T0, 20), ...parked(stop, 6 * 60 - 1, 12.6, 0, 60), ...drive(next, 10)];
    const trip = deriveTrips('D', log, []).find((t) => t.startedAt === T0)!;
    const story = tripStory(trip, log, null, [], null, next, next + 3600);
    expect(story.rest).not.toBeNull();
    expect(story.rest).not.toHaveProperty('parked');
    expect(JSON.stringify(story)).not.toMatch(/draw|mA/i);
  });
});

test('a drive with no fixes at all still has a full story apart from the places', () => {
  const log = [...drive(T0, 20), ...parked(T0 + 21 * 60, 70)];
  const story = tripStory(tripOf(log), log, { seq: 5, vMin: 8.1, epochS: T0 - 5 }, [], null, null);
  expect(story.start.crank).toEqual({ seq: 5, vMin: 8.1 });
  expect(story.start.place).toBeNull();
  expect(story.end.confirmed).toBe(true);
  expect(story.end.place).toBeNull();
  expect(story.rest!.readings).toBeGreaterThan(60);
  expect(MAX_GAP_S).toBe(300);                                 // the end rule leans on it
});
