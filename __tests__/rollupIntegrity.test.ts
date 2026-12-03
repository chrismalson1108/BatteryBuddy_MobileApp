/// <reference types="node" />
/**
 * The hourly rollups are the only long-range history store, and they were
 * being built wrong in four ways that each produced a plausible number.
 *
 * (E46: the production window is now SAMPLE_RETENTION_S, 30 d; these cases pass the 14-day window they were
 * written against explicitly - the whole-hour mechanism is the same at any window.)
 *
 * ⚠️ W2-128. rollupAndPrune runs on EVERY sync, with a cutoff of now - 14 d
 * that walks through each hour minute by minute. Each pass aggregated the
 * slice of the hour below the cutoff, pruned it, and the ON CONFLICT clause
 * REPLACED n, the averages and the current envelope with that slice's. The
 * last slice - a few minutes, a handful of samples - won, for every hour in
 * history. Expect essentially all rollups wrong once pruning starts.
 *
 * ⚠️ W1-085. A pre-time-sync sample stamped epoch_s = 0 became a rollup at
 * hour_s = 0 (1970) that was pushed to the mirror on every sync.
 *
 * ⚠️ W1-093 / W1-060. 98 frames at exactly 0.000 V from the diagnosed
 * sense-path fault on 441d644f7402 would fold into two hours' v_min as "the
 * battery reached zero volts". A 12 V lead-acid battery below 6 V is a dead
 * converter, not a reading.
 *
 * The fix is conservative in every direction: whole hours only, so a later
 * re-roll of an hour that still has raw rows sees ALL of them; on conflict
 * the aggregate with the larger n wins and the envelope widens, so a late
 * partial insert can never shrink n or overwrite the averages; implausible
 * rows are left out of the aggregate but still pruned, and still reach the
 * cloud mirror and the export exactly as the board logged them.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { PLAUSIBLE_EPOCH_FLOOR, MIN_PLAUSIBLE_VOLTS, hourFloor } from '../src/domain/plausibility';

type Repo = typeof import('../src/db');

function fresh(): Repo {
  let DB!: Repo;
  jest.isolateModules(() => { DB = require('../src/db'); });
  return DB;
}

const DEV = '441d644f733a';
const DAY = 86400;
/** The hour under test: a real 2026 hour, well above the plausibility floor. */
const H = hourFloor(1_790_000_000);

let nowSpy: jest.SpyInstance<number, []>;
const setNow = (s: number) => nowSpy.mockReturnValue(s * 1000);
beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(H * 1000); });
afterEach(() => nowSpy.mockRestore());

/** 60 samples through hour H: volts 12.00..12.59, amps a straight line -5..+5. */
function hourOfSamples() {
  return Array.from({ length: 60 }, (_, i) => ({
    epochS: H + i * 60, volts: 12 + i / 100, amps: -5 + (i * 10) / 59, tempC: 20, soc: null,
  }));
}

const rollupFor = async (DB: Repo, hour: number) =>
  (await DB.listRollups(DEV, 0)).find((r) => r.hour_s === hour) ?? null;
const rawCount = async (DB: Repo) =>
  (await (await DB.db()).getFirstAsync<{ n: number }>('SELECT COUNT(*) n FROM samples WHERE device_id = ?', [DEV]))!.n;

describe('the plausibility constants', () => {
  test('are what the schema and the fault record say', () => {
    expect(PLAUSIBLE_EPOCH_FLOOR).toBe(1_735_689_600);           // 2025-01-01T00:00:00Z
    expect(new Date(PLAUSIBLE_EPOCH_FLOOR * 1000).toISOString()).toBe('2025-01-01T00:00:00.000Z');
    expect(MIN_PLAUSIBLE_VOLTS).toBe(6.0);
    expect(hourFloor(H + 1234)).toBe(H);
    expect(hourFloor(H)).toBe(H);
  });
});

describe('W2-128: an hour rolled up in slices as the cutoff passes through it', () => {
  test('ends with the whole hour, not the last slice', async () => {
    const DB = fresh();
    await DB.insertSamples(DEV, hourOfSamples());

    // Pass 1: the 14-day cutoff falls 20 minutes into the hour.
    setNow(H + 20 * 60 + 14 * DAY);
    await DB.rollupAndPrune(DEV, 14);
    // Pass 2: one day later, the whole hour is behind the cutoff.
    setNow(H + 20 * 60 + 15 * DAY);
    await DB.rollupAndPrune(DEV, 14);

    const r = await rollupFor(DB, H);
    expect(r).not.toBeNull();
    expect(r!.n).toBe(60);                       // before the fix: 40
    expect(r!.v_avg).toBeCloseTo(12.295, 3);     // before: 12.395
    expect(r!.v_min).toBeCloseTo(12.00, 3);
    expect(r!.v_max).toBeCloseTo(12.59, 3);
    expect(r!.a_min).toBeCloseTo(-5, 6);         // before: -1.61
    expect(r!.a_max).toBeCloseTo(5, 6);
    expect(r!.a_avg).toBeCloseTo(0, 6);
    expect(r!.temp_avg).toBeCloseTo(20, 6);
    // And the raw rows are gone, pruned as a whole hour.
    expect(await rawCount(DB)).toBe(0);
  });

  test('raw rows are only ever pruned in whole hours, so a partly-passed hour keeps all of them', async () => {
    const DB = fresh();
    await DB.insertSamples(DEV, hourOfSamples());
    setNow(H + 20 * 60 + 14 * DAY);
    await DB.rollupAndPrune(DEV, 14);
    expect(await rawCount(DB)).toBe(60);         // before the fix: 40 (the first 20 deleted)
    expect(await rollupFor(DB, H)).toBeNull();   // and nothing rolled yet - the hour is not complete
  });

  test('the pushed-samples watermark still bounds the prune, floored to the hour', async () => {
    const DB = fresh();
    await DB.insertSamples(DEV, hourOfSamples());
    // The mirror has seen up to 30 minutes into the hour; the hour is otherwise
    // long past retention.
    await DB.setSyncWatermark('samples', DEV, H + 30 * 60);
    setNow(H + 30 * DAY);
    await DB.rollupAndPrune(DEV, 14);
    // Rolled (the hour is complete) but NOT pruned: the delete cutoff is the
    // watermark floored to its hour, which is the START of this hour, so the
    // hour is kept whole until the mirror has seen all of it. Pruning at the
    // raw watermark would have deleted the pushed half and left a half-hour
    // that a later re-roll would then undercount.
    expect((await rollupFor(DB, H))!.n).toBe(60);
    expect(await rawCount(DB)).toBe(60);
  });
});

describe('W1-085: pre-time-sync rows', () => {
  test('an epoch_s = 0 sample makes no 1970 rollup, and listRollups never returns one', async () => {
    const DB = fresh();
    await DB.insertSamples(DEV, [{ epochS: 0, volts: 12.5, amps: 0, tempC: 20, soc: null }, ...hourOfSamples()]);
    // A junk row already on the phone, as the two in the mirror were made.
    await DB.insertRollups(DEV, [{ hour_s: 0, v_min: 12.5, v_max: 12.5, v_avg: 12.5, a_avg: 0, temp_avg: 20, soc_avg: null, n: 1 }]);
    setNow(H + 15 * DAY);
    await DB.rollupAndPrune(DEV, 14);

    const d = await DB.db();
    const zero = await d.getFirstAsync<{ n: number }>('SELECT n FROM sample_rollups WHERE device_id = ? AND hour_s = 0', [DEV]);
    expect(zero?.n).toBe(1);                     // not re-aggregated: the local junk row is left as it was
    const listed = await DB.listRollups(DEV, 0);
    expect(listed.every((r) => r.hour_s >= PLAUSIBLE_EPOCH_FLOOR)).toBe(true);
    expect(listed.map((r) => r.hour_s)).toEqual([H]);
    // The epoch_s = 0 raw row is still pruned with everything else below the cutoff.
    expect(await rawCount(DB)).toBe(0);
  });
});

describe('W1-093 / W1-060: a dead-converter frame inside a real hour', () => {
  test('leaves v_min at the real minimum, is not counted, and is still pruned', async () => {
    const DB = fresh();
    const rows = hourOfSamples();
    rows[30] = { ...rows[30], volts: 0 };                 // the STANDBY/sense-fault frame
    rows[31] = { ...rows[31], volts: 0.003 };             // the 7 "almost zero" rows
    await DB.insertSamples(DEV, rows);
    setNow(H + 15 * DAY);
    await DB.rollupAndPrune(DEV, 14);

    const r = (await rollupFor(DB, H))!;
    expect(r.v_min).toBeCloseTo(12.00, 3);                // before the fix: 0
    expect(r.n).toBe(58);                                 // the two implausible rows are not measurements
    expect(await rawCount(DB)).toBe(0);                   // but they are pruned with their hour
  });

  test('a null temperature (the sensor sentinel) is stored as NULL and does not drag temp_avg', async () => {
    const DB = fresh();
    const rows = hourOfSamples().map((s, i) => (i % 2 ? { ...s, tempC: null } : s));
    await DB.insertSamples(DEV, rows);
    const d = await DB.db();
    const nulls = await d.getFirstAsync<{ n: number }>('SELECT COUNT(*) n FROM samples WHERE device_id = ? AND temp_c IS NULL', [DEV]);
    expect(nulls!.n).toBe(30);
    setNow(H + 15 * DAY);
    await DB.rollupAndPrune(DEV, 14);
    expect((await rollupFor(DB, H))!.temp_avg).toBeCloseTo(20, 6);   // AVG ignores NULL; a 0 would read 10
  });
});

describe('a late partial insert into an hour that is already rolled up', () => {
  test('cannot shrink n or overwrite the averages; it can only widen the envelope', async () => {
    const DB = fresh();
    await DB.insertSamples(DEV, hourOfSamples());
    setNow(H + 15 * DAY);
    await DB.rollupAndPrune(DEV, 14);
    expect((await rollupFor(DB, H))!.n).toBe(60);

    // Five rows of that hour arrive late - a cloud pull, a re-fetch after a
    // reboot - one of them with a current outside the original envelope.
    await DB.insertSamples(DEV, [
      { epochS: H + 5, volts: 12.30, amps: -7, tempC: 20, soc: null },
      { epochS: H + 15, volts: 12.31, amps: 0, tempC: 20, soc: null },
      { epochS: H + 25, volts: 12.32, amps: 0, tempC: 20, soc: null },
      { epochS: H + 35, volts: 12.33, amps: 0, tempC: 20, soc: null },
      { epochS: H + 45, volts: 12.34, amps: 0, tempC: 20, soc: null },
    ]);
    await DB.rollupAndPrune(DEV, 14);

    const r = (await rollupFor(DB, H))!;
    expect(r.n).toBe(60);                        // before the fix: 5
    expect(r.v_avg).toBeCloseTo(12.295, 3);      // before: 12.32
    expect(r.a_min).toBeCloseTo(-7, 6);          // a real reading widens the envelope
    expect(r.a_max).toBeCloseTo(5, 6);
    expect(r.v_min).toBeCloseTo(12.00, 3);
  });

  test('a fuller re-roll of the same hour does replace a thinner one', async () => {
    // The rule is "larger n wins", not "first write wins": a rollup restored
    // from the mirror with n = 1 must yield to the 60 raw rows this phone holds.
    const DB = fresh();
    await DB.insertRollups(DEV, [{ hour_s: H, v_min: 12.5, v_max: 12.5, v_avg: 12.5, a_avg: 0, temp_avg: 20, soc_avg: null, n: 1 }]);
    await DB.insertSamples(DEV, hourOfSamples());
    setNow(H + 15 * DAY);
    await DB.rollupAndPrune(DEV, 14);
    const r = (await rollupFor(DB, H))!;
    expect(r.n).toBe(60);
    expect(r.v_avg).toBeCloseTo(12.295, 3);
    expect(r.a_min).toBeCloseTo(-5, 6);          // the restored row had a_min NULL; COALESCE must not keep NULL
  });
});
