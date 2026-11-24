/**
 * routeSession - when the phone records a route and when it stops
 * (build 46, docs/PLAN_TRIPS_2026-10-02.md). Each scenario is a real way a
 * drive (or a non-drive) happens.
 */
import {
  onEngineOff, onEngineRunning, onFix, onLinkLost, onLinkUp, onTick, speedOf,
  startEngineSession, startProbationSession, CONFIRM_FIXES, DRIVING_AT_LOSS_MS, HARD_CAP_MS,
  PROBATION_MS, STATIONARY_STOP_MS, type Action, type FixIn, type RouteSession,
} from '../src/domain/routeSession';

const T = 1_800_000_000_000;              // ms
let lat = 33.0767, lng = -96.7845;
/** A fix `secs` after T, moving `metres` north at `speed` m/s (null = iOS gave none). */
function fix(secs: number, speed: number | null, metres = 0): FixIn {
  lat += metres / 111_320;
  return { epochS: Math.floor(T / 1000) + secs, lat, lng, speedMps: speed, accuracyM: 5, altitudeM: null };
}
function run(s: RouteSession | null, steps: Array<(s: RouteSession) => { s: RouteSession | null; actions: Action[] }>) {
  const all: Action[] = [];
  for (const st of steps) {
    if (!s) break;
    const r = st(s);
    all.push(...r.actions);
    s = r.s;
  }
  return { s, actions: all };
}
const recorded = (a: Action[]) => a.flatMap((x) => (x.kind === 'record' ? x.fixes : []));
const stops = (a: Action[]) => a.filter((x): x is Extract<Action, { kind: 'stop' }> => x.kind === 'stop');
beforeEach(() => { lat = 33.0767; lng = -96.7845; });

test('engine session: records from the first fix; engine off parks at the last fix and arms, having driven with the board', () => {
  const { s, actions } = run(startEngineSession('L', T), [
    (s) => onFix(s, fix(0, 0), T),
    (s) => onFix(s, fix(10, 12, 120), T + 10_000),
    (s) => onFix(s, fix(20, 13, 130), T + 20_000),
    (s) => onFix(s, fix(30, 0, 5), T + 30_000),
    (s) => onEngineOff(s, T + 40_000),
  ]);
  expect(s).toBeNull();
  expect(recorded(actions)).toHaveLength(4);
  const st = stops(actions)[0];
  expect(st.park!.epochS).toBe(Math.floor(T / 1000) + 30);
  expect(st.arm).toBe(true);
});

test('the board lost mid-drive: the route carries on, and the car parks where the phone first slowed - not where it walked to', () => {
  const r = run(startEngineSession('L', T), [
    (s) => onFix(s, fix(0, 14, 0), T),
    (s) => ({ s: onLinkUp(s), actions: [] }),
    (s) => onFix(s, fix(10, 14, 140), T + 10_000),
    (s) => onLinkLost(s, T + 20_000),                              // pocket, mid-drive
    (s) => onFix(s, fix(600, 15, 9000), T + 600_000),              // still driving 10 min later
    (s) => onFix(s, fix(700, 0.5, 10), T + 700_000),               // stopped here
    (s) => onFix(s, fix(800, 1.4, 140), T + 800_000),              // walking away
    (s) => onFix(s, fix(900, 1.3, 130), T + 900_000),
    (s) => onTick(s, T + 600_000 + STATIONARY_STOP_MS + 1),
  ]);
  expect(r.s).toBeNull();
  expect(recorded(r.actions)).toHaveLength(6);                     // every fix kept, walking included
  const st = stops(r.actions)[0];
  expect(st.park!.epochS).toBe(Math.floor(T / 1000) + 700);       // the stop, not the walk
  expect(st.arm).toBe(true);                                       // drove while the board was heard
});

test('stop-and-go traffic: the link drops after 4 minutes stopped - still mid-drive, the route carries on', () => {
  const r = run(startEngineSession('L', T), [
    (s) => onFix(s, fix(0, 12), T),
    (s) => onFix(s, fix(10, 12, 120), T + 10_000),
    (s) => onFix(s, fix(60, 0.5, 5), T + 60_000),
    (s) => onLinkLost(s, T + 4 * 60_000),
  ]);
  expect(r.s).not.toBeNull();
  expect(stops(r.actions)).toHaveLength(0);
});

test('a red light: the link drops 30 s after the last driving fix, which is still mid-drive', () => {
  const r = run(startEngineSession('L', T), [
    (s) => onFix(s, fix(0, 12), T),
    (s) => onFix(s, fix(10, 0, 3), T + 10_000),
    (s) => onLinkLost(s, T + 40_000),
  ]);
  expect(r.s).not.toBeNull();
  expect(stops(r.actions)).toHaveLength(0);
  expect(40_000).toBeLessThan(DRIVING_AT_LOSS_MS);
});

test('the bench board: the link drops with the phone not driving - over now, nothing parked, nothing armed, and a later drive is NOT recorded', () => {
  const r = run(startEngineSession('F', T), [
    (s) => onFix(s, fix(0, 0), T),
    (s) => onFix(s, fix(60, 0.2, 2), T + 60_000),
    (s) => onLinkLost(s, T + 120_000),                             // Chris walks away from the desk
  ]);
  expect(r.s).toBeNull();
  // E45: an engine session's verdict is 'car' (nothing of it was held).
  expect(stops(r.actions)[0]).toEqual({ kind: 'stop', park: null, arm: false, verdict: 'car' });
});

test('probation: walking away from the parked car records nothing and stops after the window', () => {
  const r = run(startProbationSession('L', T), [
    (s) => onFix(s, fix(0, 1.4), T),
    (s) => onFix(s, fix(60, 1.5, 90), T + 60_000),
    (s) => onFix(s, fix(120, 1.3, 80), T + 120_000),
    (s) => onTick(s, T + PROBATION_MS),
  ]);
  expect(r.s).toBeNull();
  expect(recorded(r.actions)).toHaveLength(0);                     // the walk is never written
  // E45: a stop also says what becomes of what the session held. A walk held nothing; 'pending' is the verdict of
  // any session that never heard the engine.
  expect(stops(r.actions)[0]).toEqual({ kind: 'stop', park: null, arm: false, verdict: 'pending' });
});

test('probation: one fast fix is not enough (a GPS jump); two confirm, and the held-back start of the drive is kept', () => {
  const a = run(startProbationSession('L', T), [
    (s) => onFix(s, fix(0, 2), T),
    (s) => onFix(s, fix(10, 9), T + 10_000),
  ]);
  expect(a.s!.confirmed).toBe(false);
  expect(recorded(a.actions)).toHaveLength(0);
  const b = run(a.s, [
    (s) => onFix(s, fix(20, 10, 100), T + 20_000),
    (s) => onFix(s, fix(30, 11, 110), T + 30_000),
  ]);
  expect(CONFIRM_FIXES).toBe(2);
  expect(b.s!.confirmed).toBe(true);
  // The three held back are written on confirmation, then each fix as it comes.
  expect(recorded(b.actions).map((f) => f.epochS - Math.floor(T / 1000))).toEqual([0, 10, 20, 30]);
});

test('probation confirmed by the board\'s engine signal flushes what was held back', () => {
  const r = run(startProbationSession('L', T), [
    (s) => onFix(s, fix(0, 3), T),
    (s) => onFix(s, fix(10, 4, 40), T + 10_000),
    (s) => onEngineRunning(s, T + 12_000),
  ]);
  expect(r.s!.confirmed).toBe(true);
  expect(r.s!.linked).toBe(true);
  expect(recorded(r.actions)).toHaveLength(2);
});

// ⚠️ E45 CHANGED THIS PIN DELIBERATELY. It was "route kept": a probation session confirmed by speed alone wrote its
// fixes under the board, and the Silverback Corolla got 4,928 fixes of another car that way (E44). The route is now
// HELD (record actions with held: true - written aside, not under the board) and the stop leaves its verdict
// 'pending' for the board's own log (lib/routeHolds). The geofence still does not move.
test('probation that drives WITHOUT the board heard: route HELD for the board\'s word, parked spot noted, the geofence does NOT move', () => {
  const r = run(startProbationSession('L', T), [
    (s) => onFix(s, fix(0, 8), T),
    (s) => onFix(s, fix(10, 9, 90), T + 10_000),
    (s) => onFix(s, fix(600, 12, 7000), T + 600_000),
    (s) => onFix(s, fix(650, 0, 10), T + 650_000),
    (s) => onTick(s, T + 600_000 + STATIONARY_STOP_MS),
  ]);
  const st = stops(r.actions)[0];
  expect(recorded(r.actions).length).toBeGreaterThan(0);
  expect(r.actions.filter((a) => a.kind === 'record').every((a) => a.kind === 'record' && a.held)).toBe(true);
  expect(st.verdict).toBe('pending');
  expect(st.park!.epochS).toBe(Math.floor(T / 1000) + 650);
  expect(st.arm).toBe(false);
});

test('probation that the board confirms, then drives: armed for the next drive', () => {
  const r = run(startProbationSession('L', T), [
    (s) => onFix(s, fix(0, 3), T),
    (s) => onEngineRunning(s, T + 5_000),                      // BLE reached the board in the car
    (s) => onFix(s, fix(10, 9, 90), T + 10_000),
    (s) => onFix(s, fix(20, 11, 110), T + 20_000),
    (s) => onEngineOff(s, T + 30_000),
  ]);
  expect(stops(r.actions)[0].arm).toBe(true);
});

test('the hard cap stops a session the board never comes back to', () => {
  let s: RouteSession | null = run(startEngineSession('L', T), [
    (x) => onFix(x, fix(0, 20), T),
    (x) => onLinkLost(x, T + 1000),
  ]).s;
  // keep "driving" every 4 minutes for three hours
  let now = T + 1000;
  while (s && now < T + HARD_CAP_MS + 60_000) {
    now += 4 * 60_000;
    const r1 = onFix(s, fix((now - T) / 1000, 20, 4000), now);
    s = r1.s;
    const r2 = onTick(s, now);
    s = r2.s;
    if (!s) expect(stops(r2.actions)).toHaveLength(1);
  }
  expect(s).toBeNull();
  expect(now - T).toBeGreaterThanOrEqual(HARD_CAP_MS);
});

test('speed: iOS\'s -1 is "unknown", so distance over time is used instead - between GOOD fixes only', () => {
  // Explicit positions: `fix` walks north on every call, which would compound.
  const at = (secs: number, metresNorth: number, acc: number): FixIn => ({
    epochS: 1_800_000_000 + secs, lat: 33.0767 + metresNorth / 111_320, lng: -96.7845,
    speedMps: -1, accuracyM: acc, altitudeM: null,
  });
  const a = at(0, 0, 5);
  const b = at(10, 120, 5);
  expect(speedOf(a, b)).toBeCloseTo(12, 0);
  expect(speedOf(null, at(0, 0, 5))).toBeNull();
  expect(speedOf(a, { ...b, speedMps: 3 })).toBe(3);
  // A Wi-Fi fix 60 m away in 10 s is not 6 m/s: its accuracy cannot measure it.
  expect(speedOf(at(0, 0, 65), at(10, 60, 65))).toBeNull();
  // Good fixes closer together than their combined error: not moving.
  expect(speedOf(at(0, 0, 20), at(10, 30, 20))).toBe(0);
  // Too close in time to measure.
  expect(speedOf(a, at(2, 30, 5))).toBeNull();
});

test('a walk of Wi-Fi fixes never confirms probation', () => {
  let s: RouteSession | null = startProbationSession('L', T);
  for (let i = 1; i <= 8; i++) {
    s = onFix(s!, { ...fix(i * 10, -1, 60), accuracyM: 65 }, T + i * 10_000).s;
  }
  expect(s!.confirmed).toBe(false);
  expect(onTick(s!, T + PROBATION_MS).actions[0]).toEqual({ kind: 'stop', park: null, arm: false, verdict: 'pending' });
});

test('while the board is heard, a tick never ends the session - its engine signal decides', () => {
  const s = startEngineSession('L', T);
  expect(onTick(s, T + 10 * STATIONARY_STOP_MS).s).not.toBeNull();
});

test('a stop noticed hours late (the app was dead) parks nowhere; one noticed on time parks at the last fix', () => {
  const base = run(startEngineSession('L', T), [
    (s) => onFix(s, fix(0, 14), T),
    (s) => onFix(s, fix(10, 14, 140), T + 10_000),
    (s) => onLinkLost(s, T + 20_000),
  ]).s!;
  const late = onTick(base, T + 10_000 + 2 * 3600_000);
  expect(late.actions[0]).toEqual({ kind: 'stop', park: null, arm: false, verdict: 'car' });
  const onTime = onTick(base, T + 10_000 + STATIONARY_STOP_MS + 60_000);
  expect((onTime.actions[0] as any).park).not.toBeNull();
});

// E45 + R-A1 review: the board heard saying "not running" while the phone drives, the engine never heard, is a HINT -
// the firmware sends such frames while an engine idles (key-on sag), so the held route stays pending for the log.
test('probation, driving, the board says "not running": ended, nothing parked or armed, flagged left-without-the-car, verdict pending', () => {
  const r = run(startProbationSession('L', T), [
    (s) => onFix(s, fix(0, 12), T),
    (s) => onFix(s, fix(10, 13, 130), T + 10_000),
    (s) => onEngineOff(s, T + 25_000),
  ]);
  expect(r.s).toBeNull();
  expect(stops(r.actions)[0]).toEqual({ kind: 'stop', park: null, arm: false, verdict: 'pending', leftWithoutCar: true });
});

test('the same frame once the phone has stopped (walked back to the parked car): an ordinary stop, pending, no hint', () => {
  const r = run(startProbationSession('L', T), [
    (s) => onFix(s, fix(0, 12), T),
    (s) => onFix(s, fix(10, 13, 130), T + 10_000),
    (s) => onFix(s, fix(70, 0, 5), T + 70_000),
    (s) => onEngineOff(s, T + 80_000),
  ]);
  const st = stops(r.actions)[0];
  expect(st.verdict).toBe('pending');
  expect(st.leftWithoutCar).toBeUndefined();
  expect(st.arm).toBe(false);
});
