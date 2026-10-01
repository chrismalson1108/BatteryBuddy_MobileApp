/// <reference types="node" />
/**
 * latestSample reads ONE row, bounded on both sides.
 *
 * ⚠️ WHY BOTH BOUNDS. The store read a 30-day (and in sync, a 90-day) window
 * of raw samples through listSamples and took the last element - thousands of
 * rows to find one. The obvious one-row query, `ORDER BY epoch_s DESC LIMIT 1`
 * with only a lower bound, has a trap: a row stamped in the FUTURE by a board
 * whose clock jumped would become the newest sample, and in sync() the
 * watermark the next device fetch starts from - so everything the board
 * logged between now and that bogus stamp would never be fetched. The upper
 * bound (now, by default) is what listSamples already applied; keeping it
 * means the two reads agree on which row is "the latest".
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

type Repo = typeof import('../src/db');

function fresh(): Repo {
  let DB!: Repo;
  jest.isolateModules(() => { DB = require('../src/db'); });
  return DB;
}

const DEV = '441d644f733a';
const T = 1_790_000_000;

let nowSpy: jest.SpyInstance<number, []>;
beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(T * 1000); });
afterEach(() => nowSpy.mockRestore());

async function seeded(): Promise<Repo> {
  const DB = fresh();
  await DB.insertSamples(DEV, [
    { epochS: T - 100, volts: 12.50, amps: -0.1, tempC: 20, soc: null },
    { epochS: T - 10, volts: 12.52, amps: -0.1, tempC: 21, soc: 0.8 },
    { epochS: T + 3600, volts: 12.90, amps: -0.1, tempC: 22, soc: null },   // clock jumped: an hour ahead
  ]);
  await DB.insertSamples('441d645096ae', [{ epochS: T - 1, volts: 12.0, amps: 0, tempC: 20, soc: null }]);
  return DB;
}

test('returns the newest row at or before now, not the future-stamped one', async () => {
  const DB = await seeded();
  const r = await DB.latestSample(DEV, T - 1000);
  expect(r).toEqual({ epoch_s: T - 10, volts: 12.52, amps: -0.1, temp_c: 21, soc: 0.8 });
});

test('null when nothing lies in the window', async () => {
  const DB = await seeded();
  expect(await DB.latestSample(DEV, T - 5)).toBeNull();
  expect(await DB.latestSample(DEV, T - 1000, T - 500)).toBeNull();
  expect(await DB.latestSample('nobody', 0)).toBeNull();
});

test('honours an explicit upper bound', async () => {
  const DB = await seeded();
  expect((await DB.latestSample(DEV, T - 1000, T - 50))!.epoch_s).toBe(T - 100);
  // A caller that deliberately looks past now sees the jumped row.
  expect((await DB.latestSample(DEV, T - 1000, T + 7200))!.epoch_s).toBe(T + 3600);
});

test('equals the last element of listSamples for the same bounds', async () => {
  const DB = await seeded();
  for (const [since, until] of [[T - 1000, T], [T - 50, T], [0, T + 7200], [T - 1000, T - 50]] as const) {
    const all = await DB.listSamples(DEV, since, until);
    const last = all.length ? all[all.length - 1] : null;
    expect(await DB.latestSample(DEV, since, until)).toEqual(last);
  }
});
