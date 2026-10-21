/**
 * The trip screen's parked draw sees a sensor that froze BEFORE the park
 * (plan B4.2, the B3.4 hand-off: tripStory passes parkedDraw the log rows from
 * park.fromS - FROZEN_LOOK_S, with volts, so frozenTemp's rules can see the
 * whole run). [synthetic]
 *
 * A board zeroed at 30 °C (100 µΩ) bands a 2 h park at 31 °C at 62 mA, so a
 * 200 mA draw is judged 'high'. If the sensor has read 31.000 °C since 2.5 h
 * before the drive, the park is inside a 4.6 h frozen run (the parked rule
 * needs 3 h): no temperature, the invalid band, and no verdict. Seen from the
 * park alone (rows from 10 minutes before it, as before), the run is about
 * 2 h 9 min with 8 min of engine - under both rules - and the stuck value was
 * banded. The sensor comes back at the next drive, so that drive's engine time
 * is not in the run.
 */
import { deriveTrips, type LogPoint } from '../src/domain/trips';
import { tripStory } from '../src/domain/tripStory';

const T0 = 1_790_000_000;
const row = (epoch_s: number, volts: number, amps: number, temp_c: number | null): LogPoint => ({ epoch_s, volts, amps, temp_c, soc: null });

function build(temp: (t: number) => number) {
  const rows: LogPoint[] = [];
  const parkedBefore = T0;                                  // the previous park, 2.5 h
  for (let s = 0; s < 2.5 * 3600; s += 60) rows.push(row(parkedBefore + s, 12.6, 0, temp(parkedBefore + s)));
  const driveT0 = parkedBefore + 2.5 * 3600;                // an 8-minute drive
  for (let s = 0; s <= 8 * 60; s += 10) rows.push(row(driveT0 + s, 14.1, 15, temp(driveT0 + s)));
  const stop = driveT0 + 8 * 60 + 60;                      // the park after it, 2 h
  for (let s = 0; s < 2 * 3600; s += 60) rows.push(row(stop + s, 12.6, 0, temp(stop + s)));
  const next = stop + 2 * 3600;                            // the next drive
  for (let s = 0; s <= 10 * 60; s += 10) rows.push(row(next + s, 14.1, 15, temp(next + s)));
  const trip = deriveTrips('D', rows, []).find((t) => t.startedAt === driveT0)!;
  const read = {
    read_at: next + 120, park_seconds: 2 * 3600, park_rest_as: -0.2 * (2 * 3600 - 300),
    park_rest_seconds: 2 * 3600 - 300, park_open: 0, park_rest_net: 1,
  };
  return { rows, trip, next, read };
}

/** When the next drive starts in build(): T0 + 2.5 h + 8 min + 60 s + 2 h. */
const NEXT = T0 + 2.5 * 3600 + 8 * 60 + 60 + 2 * 3600;
const cal = { zeroed: true, zeroTempC: 30, shuntMicroOhm: 100, deviceId: '441d644f733a' };

test('a sensor stuck since before the drive: the 2 h park is not banded at the stuck value (no verdict)', () => {
  // Stuck at 31.000 °C until the next drive, when a power cycle brings it back (so the run ends at the park's end).
  const { rows, trip, next, read } = build((t) => (t < NEXT ? 31 : 31 + [0, 0.0625, 0, -0.0625][Math.floor(t / 10) % 4]));
  expect(trip).toBeDefined();
  const story = tripStory(trip, rows, null, [], null, next, next + 3600, { reads: [read], cal, ratedAh: 50 });
  const d = story.rest!.parked.draw!;
  expect(d.kind).toBe('inconclusive');
  expect(d.tempInvalidFraction).toBe(1);
});

test('control: a working sensor (one LSB of movement) - the same park is judged high at 62 mA', () => {
  const { rows, trip, next, read } = build((t) => 31 + [0, 0.0625, 0, -0.0625][Math.floor(t / 60) % 4]);
  const story = tripStory(trip, rows, null, [], null, next, next + 3600, { reads: [read], cal, ratedAh: 50 });
  const d = story.rest!.parked.draw!;
  expect(d.kind).toBe('assessed');
  expect(d.band).toBe('high');
  expect(d.bandA).toBeCloseTo(0.062, 3);
});
