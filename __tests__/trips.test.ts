/**
 * Trips derived from the log, and the bench cranks that must not become them.
 *
 * ⚠️ THE CASE THAT MATTERS MOST HERE IS THE NEGATIVE ONE. Chris will be doing
 * cranks in a driveway with the car going nowhere. Inventing a trip for each
 * would bury the real ones, and "I did twelve trips today" from twelve bench
 * tests is worse than no trips page at all.
 */
import { deriveTrips, cranksWithoutTrip, CHARGING_VOLTS, MIN_DRIVE_S } from '../src/domain/trips';

const T0 = 1_790_000_000;

/** A run of log rows at a fixed spacing. */
function rows(fromS: number, count: number, stepS: number, volts: number, amps: number) {
  return Array.from({ length: count }, (_, i) => ({
    epoch_s: fromS + i * stepS, volts, amps, temp_c: 20, soc: 80,
  }));
}
const crank = (seq: number, epochS: number | null) => ({
  seq, epochS, uptimeMs: 0, vRest: 12.6, vMin: 9.1, iPeak: -420, durationMs: 600,
  rInt: 0.006, ccaEst: 540, tempC: 20, sampleCount: 2000, bucketMs: 0.256,
  vMax: null, iMax: null, iAtVmin: null, tVminMs: null,
} as any);

describe('a bench crank is not a trip', () => {
  test('a crank with no charging afterwards produces nothing', () => {
    // The engine never caught, or was shut straight off.
    const log = rows(T0, 60, 10, 12.5, -0.3);
    expect(deriveTrips('d', log, [crank(1, T0 + 100)])).toHaveLength(0);
  });

  test('a crank with 90 seconds of running is still not a trip', () => {
    const log = [...rows(T0, 5, 10, 12.5, -0.3),
                 ...rows(T0 + 50, 9, 10, 14.2, 25),     // 90 s of alternator
                 ...rows(T0 + 200, 20, 10, 12.5, -0.3)];
    expect(deriveTrips('d', log, [crank(1, T0 + 45)])).toHaveLength(0);
  });

  test('twelve bench cranks in a row produce zero trips', () => {
    const log: any[] = [];
    const cranks: any[] = [];
    for (let i = 0; i < 12; i++) {
      const t = T0 + i * 600;
      log.push(...rows(t, 5, 10, 12.5, -0.3), ...rows(t + 50, 4, 10, 14.1, 20));
      cranks.push(crank(i + 1, t + 45));
    }
    expect(deriveTrips('d', log, cranks)).toHaveLength(0);
    expect(cranksWithoutTrip(cranks, [])).toHaveLength(12);
  });
});

describe('a real drive', () => {
  const log = [
    ...rows(T0, 6, 10, 12.4, -0.2),              // parked
    ...rows(T0 + 60, 90, 10, 14.3, 18),          // 15 minutes of driving
    ...rows(T0 + 1000, 30, 10, 12.7, -0.2),      // parked again
  ];
  const cranks = [crank(7, T0 + 55)];
  const trips = deriveTrips('dev1', log, cranks);

  test('is one trip', () => expect(trips).toHaveLength(1));

  test('runs from the first charging sample to the last', () => {
    expect(trips[0].startedAt).toBe(T0 + 60);
    expect(trips[0].durationS).toBeGreaterThanOrEqual(MIN_DRIVE_S);
  });

  test('claims the crank that started it', () => {
    // The alternator takes a moment to come up after the engine catches, so
    // the crank sits just BEFORE the first charging sample.
    expect(trips[0].startCrankSeq).toBe(7);
    expect(cranksWithoutTrip(cranks, trips)).toHaveLength(0);
  });

  test('integrates amp-seconds rather than counting rows', () => {
    // 89 intervals x 10 s x 18 A = 16,020 As = 4.45 Ah.
    expect(trips[0].chargeAs).toBeCloseTo(89 * 10 * 18, 0);
    expect(trips[0].netAh).toBeCloseTo(4.45, 2);
  });

  test('reports the alternator voltage it actually saw', () => {
    expect(trips[0].meanChargingVolts).toBeCloseTo(14.3, 2);
    expect(trips[0].maxVolts).toBeCloseTo(14.3, 2);
  });
});

describe('the awkward shapes', () => {
  test('a dip at a traffic light does not split the trip', () => {
    const log = [
      ...rows(T0, 60, 10, 14.2, 20),          // 10 min
      ...rows(T0 + 600, 3, 10, 13.0, 2),      // 30 s of idle dip
      ...rows(T0 + 640, 60, 10, 14.2, 20),    // 10 more
    ];
    expect(deriveTrips('d', log, [])).toHaveLength(1);
  });

  test('two drives an hour apart are two trips', () => {
    const log = [
      ...rows(T0, 60, 10, 14.2, 20),
      ...rows(T0 + 700, 100, 30, 12.5, -0.3),   // parked for ~50 min
      ...rows(T0 + 4000, 60, 10, 14.2, 20),
    ];
    expect(deriveTrips('d', log, [])).toHaveLength(2);
  });

  test('a week-long gap between charging samples is not one trip', () => {
    // The log wrapped, or the board was off. Without the gap check these two
    // rows would become a single seven-day drive.
    const log = [...rows(T0, 30, 10, 14.2, 20),
                 ...rows(T0 + 7 * 86400, 30, 10, 14.2, 20)];
    const trips = deriveTrips('d', log, []);
    expect(trips).toHaveLength(2);
    expect(trips.every((t) => t.durationS < 86400)).toBe(true);
  });

  test('the log rate changing mid-drive does not mis-scale the amp-hours', () => {
    // ⚠️ THE RATE IS NOT CONSTANT — 10 s while driving, 60 s otherwise — so
    // counting rows times a nominal interval would be wrong on exactly the
    // drives that span a change.
    const a = deriveTrips('d', rows(T0, 60, 10, 14.2, 20), [])[0];          // 590 s
    const b = deriveTrips('d', rows(T0, 10, 60, 14.2, 20), [])[0];          // 540 s
    expect(a.chargeAs).toBeCloseTo(59 * 10 * 20, 0);
    expect(b.chargeAs).toBeCloseTo(9 * 60 * 20, 0);
  });

  test('an undated crank is not attached to a trip by accident', () => {
    // epochS is null on cranks captured before the board had a clock. Treating
    // null as 0 would sweep every one of them into the earliest trip.
    const log = rows(T0, 90, 10, 14.2, 20);
    const trips = deriveTrips('d', log, [crank(1, null), crank(2, 0)]);
    expect(trips[0].crankSeqs).toHaveLength(0);
  });

  test('an empty log is no trips rather than a crash', () => {
    expect(deriveTrips('d', [], [crank(1, T0)])).toEqual([]);
  });

  test('trips come back newest first', () => {
    const log = [...rows(T0, 60, 10, 14.2, 20),
                 ...rows(T0 + 5000, 60, 10, 14.2, 20)];
    const trips = deriveTrips('d', log, []);
    expect(trips[0].startedAt).toBeGreaterThan(trips[1].startedAt);
  });

  test('the threshold is the firmware\'s, not a second opinion', () => {
    expect(CHARGING_VOLTS).toBe(13.2);
  });
});
