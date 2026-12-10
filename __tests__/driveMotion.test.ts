/**
 * E60 (Chris, 2026-12-09: "Why are these trips saying so long. Fix these. Not just these, many trips"): a drive's
 * proven idles (src/domain/driveMotion.ts). What this pins, on synthetic drives shaped like the real ones:
 *   - the 12-09 shape: six minutes of driving, then the engine left running with the car parked, the board's link
 *     held to the end - the idle is taken off and said;
 *   - an idle before moving off, between two moves, and a car that never moved;
 *   - EVERY way the proof can fail leaves the drive's engine-on time alone: the link dropped or reconnected inside
 *     the idle (an 'up' with no 'down' is a span nobody can account for), no 'up' within the lookback, no fix near the
 *     engine stop or start, a fix that left the spot, a stop shorter than ten minutes, no fixes, a short drive;
 *   - what is and is not a move: GPS jitter inside the fixes' own error, walking pace, a pair too far apart in time.
 */
import {
  driveMotion, driveMotionWords, isMove, linkHeldThrough, EDGE_S, LINK_LOOKBACK_S, STILL_MIN_S, STILL_RADIUS_M,
  type MotionFix, type MotionLink,
} from '../src/domain/driveMotion';

/** The words' formatter, plain: the screens' own (humanDuration) is pinned in e60DriveIdle.screens.test.tsx. */
const humanDuration = (s: number) => `${s} s`;

const A = 1_800_000_000;
/** About 44.5 m of latitude: 4.45 m/s at one fix every ten seconds. */
const STEP = 0.0004;
const LAT = 32.9, LNG = -96.7;
/** n moving fixes from `t`, ten seconds apart, heading north from `lat`. */
const drive = (t: number, n: number, lat = LAT): MotionFix[] =>
  Array.from({ length: n + 1 }, (_, i) => ({ epoch_s: t + 10 * i, lat: lat + i * STEP, lng: LNG, accuracy_m: 5 }));
/** A parked fix at `t`, `dm` metres north of `lat` (a degree of latitude is about 111,320 m). */
const parked = (t: number, lat: number, dm = 0, acc = 10): MotionFix => ({ epoch_s: t, lat: lat + dm / 111_320, lng: LNG, accuracy_m: acc });
const up = (t: number): MotionLink => ({ epoch_s: t, event: 'up' });
const down = (t: number): MotionLink => ({ epoch_s: t, event: 'down' });

/** The 12-09 shape: 2 h 47 min engine-on, 6 min of it moving, the rest parked with a fix near the engine stop. */
function arrivedAndIdled() {
  const trip = { startedAt: A, endedAt: A + 10_020 };
  const moving = drive(A, 36);
  const spot = moving[moving.length - 1].lat;
  const fixes = [...moving, parked(A + 1200, spot, 8), parked(A + 7000, spot), parked(A + 7010, spot, 60, 67), parked(A + 9950, spot, -5)];
  return { trip, fixes, spot, links: [up(A - 40), down(A + 10_060)] };
}

describe('E60: an idle the evidence proves is taken off the time the drive shows', () => {
  it('the 12-09 shape: 6 min driving, then 2 h 41 min idling at the spot it stopped, the link held throughout', () => {
    const { trip, fixes, links } = arrivedAndIdled();
    const m = driveMotion(trip, fixes, links)!;
    expect(m).not.toBeNull();
    expect(m.still).toEqual([{ fromS: A + 360, toS: A + 10_020, where: 'end' }]);
    expect(m.engineOnS).toBe(10_020);
    expect(m.stillS).toBe(9660);
    expect(m.movingS).toBe(360);
    expect(m.neverMoved).toBe(false);
    expect(driveMotionWords(m, humanDuration)).toEqual({
      shownS: 360, label: 'Driving', hint: '+ 9660 s idling', line: '+ 9660 s idling', spoken: ' driving, plus 9660 s idling',
    });
  });

  it('an idle before moving off, and one between two moves', () => {
    // 15 min warming up at the start, 5 min driving, 20 min stopped, 5 min driving, engine off on arrival.
    const trip = { startedAt: A, endedAt: A + 2700 };
    const first = drive(A + 900, 30);
    const stop = first[first.length - 1];
    const second = drive(A + 2400, 30, stop.lat);
    const fixes = [parked(A + 20, LAT), parked(A + 600, LAT, 12), ...first, parked(A + 1800, stop.lat, 10), ...second];
    const m = driveMotion(trip, fixes, [up(A - 100)])!;
    expect(m.still).toEqual([
      { fromS: A, toS: A + 900, where: 'start' },
      { fromS: A + 1200, toS: A + 2400, where: 'middle' },
    ]);
    expect(m.movingS).toBe(600);
    expect(driveMotionWords(m, humanDuration).hint).toBe('+ 2100 s idling');
  });

  it('a car that never moved: the whole run is idling, and the words say it did not move', () => {
    const trip = { startedAt: A, endedAt: A + 4680 };
    const fixes = [parked(A + 30, LAT), parked(A + 2000, LAT, 20), parked(A + 4600, LAT, -10)];
    const m = driveMotion(trip, fixes, [up(A - 30)])!;
    expect(m.still).toEqual([{ fromS: A, toS: A + 4680, where: 'whole' }]);
    expect(m.neverMoved).toBe(true);
    expect(m.movingS).toBe(0);
    expect(driveMotionWords(m, humanDuration)).toEqual({
      shownS: 4680, label: 'Idling', hint: "didn't move", line: "Idling, didn't move", spoken: " idling, the car didn't move",
    });
  });

  it('an idle starting a moment before the first charging row is counted from the engine start only', () => {
    const trip = { startedAt: A, endedAt: A + 2000 };
    // Moving just before the first charging row, then parked to the end.
    const moving = drive(A - 170, 10);
    const spot = moving[moving.length - 1].lat;
    const m = driveMotion(trip, [...moving, parked(A + 1950, spot)], [up(A - 400)])!;
    expect(m.still).toEqual([{ fromS: A, toS: A + 2000, where: 'end' }]);
    expect(m.stillS).toBeLessThanOrEqual(m.engineOnS);
  });
});

describe('E60: short of proof, the drive shows its engine-on time (null)', () => {
  it('the link dropped inside the idle: the phone may have left the car', () => {
    const { trip, fixes } = arrivedAndIdled();
    expect(driveMotion(trip, fixes, [up(A - 40), down(A + 5000), up(A + 9000)])).toBeNull();
  });

  it("a reconnect with no 'down' before it inside the idle: an unrecorded drop, a span nobody can account for", () => {
    const { trip, fixes } = arrivedAndIdled();
    expect(driveMotion(trip, fixes, [up(A - 40), up(A + 6000), down(A + 10_060)])).toBeNull();
  });

  it("no link event at all, a 'down' as the last one before it, or an 'up' older than the lookback", () => {
    const { trip, fixes } = arrivedAndIdled();
    expect(driveMotion(trip, fixes, [])).toBeNull();
    expect(driveMotion(trip, fixes, [up(A - 3000), down(A - 40)])).toBeNull();
    expect(driveMotion(trip, fixes, [up(A - LINK_LOOKBACK_S - 1)])).toBeNull();
    expect(driveMotion(trip, fixes, [up(A - LINK_LOOKBACK_S)])).not.toBeNull();
  });

  it('link events within EDGE_S of the idle\'s ends are its edges, not a drop inside it', () => {
    const { trip, fixes } = arrivedAndIdled();
    // Connected two minutes after the engine started; dropped a minute before the engine stopped (the driver left).
    expect(driveMotion(trip, fixes, [up(A + 120), down(A + 10_020 - 60)])).not.toBeNull();
    expect(driveMotion(trip, fixes, [up(A + 120), down(A + 10_020 - EDGE_S - 1)])).toBeNull();
  });

  it('no fix near the engine stop: the car may have driven off without the phone recording', () => {
    const { trip, links, spot } = arrivedAndIdled();
    const fixes = [...drive(A, 36), parked(A + 1200, spot), parked(A + 9000, spot)];
    expect(driveMotion(trip, fixes, links)).toBeNull();
  });

  it('no fix near the engine start: an idle before moving off is not assumed', () => {
    const trip = { startedAt: A, endedAt: A + 1500 };
    const first = drive(A + 900, 50);
    expect(driveMotion(trip, [parked(A + 400, LAT), ...first], [up(A - 100)])).toBeNull();
  });

  it('a fix inside the stretch that left the spot', () => {
    const { trip, fixes, links, spot } = arrivedAndIdled();
    expect(driveMotion(trip, [...fixes, parked(A + 5000, spot, STILL_RADIUS_M + 30)], links)).toBeNull();
  });

  it('a stop shorter than ten minutes is driving', () => {
    const trip = { startedAt: A, endedAt: A + 300 + STILL_MIN_S - 10 + 300 };
    const first = drive(A, 30);
    const stop = first[first.length - 1];
    const second = drive(A + 300 + STILL_MIN_S - 10, 30, stop.lat);
    expect(driveMotion(trip, [...first, parked(A + 600, stop.lat), ...second], [up(A - 10)])).toBeNull();
  });

  it('no fixes, a drive shorter than ten minutes, or an unreadable time', () => {
    const { trip, links, fixes } = arrivedAndIdled();
    expect(driveMotion(trip, [], links)).toBeNull();
    expect(driveMotion({ startedAt: A, endedAt: A + STILL_MIN_S - 1 }, fixes, links)).toBeNull();
    expect(driveMotion({ startedAt: Number.NaN, endedAt: A }, fixes, links)).toBeNull();
  });

  it('fixes outside the drive\'s window are not its evidence', () => {
    const { trip, links, spot } = arrivedAndIdled();
    // The only fix near the stop is after the window: the car's spot at the engine stop is not known.
    const fixes = [...drive(A, 36), parked(A + 1200, spot), parked(A + 10_020 + EDGE_S + 1, spot)];
    expect(driveMotion(trip, fixes, links)).toBeNull();
  });
});

describe('E60: what is a move', () => {
  it('a jump inside both fixes\' error is jitter (the 67 m fix at 19:59 on 12-09), not a move', () => {
    expect(isMove(parked(A, LAT, 0, 5), parked(A + 10, LAT, 60, 67))).toBe(false);
    expect(isMove(parked(A, LAT, 0, 5), parked(A + 10, LAT, 60, 5))).toBe(true);
  });

  it('walking pace is not the car moving; nor is a pair too far apart in time to say', () => {
    expect(isMove(parked(A, LAT, 0, 3), parked(A + 20, LAT, 26, 3))).toBe(false);   // 1.3 m/s
    expect(isMove(parked(A, LAT, 0, 3), parked(A + 300, LAT, 3000, 3))).toBe(false);   // 5 min apart
    expect(isMove(parked(A, LAT, 0, 3), parked(A, LAT, 100, 3))).toBe(false);   // the same second
  });

  it('a fix with no reported accuracy is taken as exact, which only makes a move easier to see', () => {
    expect(isMove({ epoch_s: A, lat: LAT, lng: LNG }, { epoch_s: A + 10, lat: LAT + 30 / 111_320, lng: LNG, accuracy_m: null })).toBe(true);
  });
});

describe('E60: the link held through a span', () => {
  it("the last event at or before its start (plus EDGE_S) is an 'up', none inside it, and a 'down' sorts first in a tie", () => {
    expect(linkHeldThrough([up(0)], 100, 2000, 0)).toBe(true);
    expect(linkHeldThrough([up(0), down(1000)], 100, 2000, 0)).toBe(false);
    expect(linkHeldThrough([up(0), down(2000 - EDGE_S + 1)], 100, 2000, 0)).toBe(true);
    expect(linkHeldThrough([down(0), up(0)], 100, 2000, 0)).toBe(true);
    expect(linkHeldThrough([up(0)], 100, 2000, 1)).toBe(false);
    // driveMotion sorts what it is given: the same events in any order.
    const { trip, fixes } = arrivedAndIdled();
    expect(driveMotion(trip, fixes, [down(A + 10_060), up(A - 40)])).toEqual(driveMotion(trip, fixes, [up(A - 40), down(A + 10_060)]));
  });
});
