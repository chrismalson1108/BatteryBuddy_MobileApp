/**
 * The monitor going quiet mid-drive, and the two silent failures that caused.
 *
 * ⚠️ EVERY CASE HERE FAILED WITHOUT AN ERROR. That is the point of testing
 * them: a wrong answer from either function produces a green sync, a clean log
 * and a trip page that confidently draws a car standing still. There is
 * nothing to notice at runtime, so it has to be caught here.
 */
import { REBOOT_LOOKBACK_S,
  reconnectDelayMs, sampleFetchSince, RECONNECT_BACKOFF_MS,
} from '../src/domain/link';

describe('reconnect backoff', () => {
  it('starts short, because most drops are momentary', () => {
    // A long first wait turns a two-second glitch into a hole big enough to
    // split one drive into two derived trips.
    expect(reconnectDelayMs(0)).toBeLessThanOrEqual(2_000);
  });

  it('climbs', () => {
    for (let i = 1; i < RECONNECT_BACKOFF_MS.length; i++) {
      expect(reconnectDelayMs(i)).toBeGreaterThan(reconnectDelayMs(i - 1));
    }
  });

  it('settles instead of giving up, and never runs the radio hot', () => {
    // ⚠️ BOTH BOUNDS MATTER. Unbounded growth means a board that comes back
    // into range is not noticed for hours; no bound at the bottom means a
    // permanent 12 s CoreBluetooth timeout back to back, which is a radio that
    // never sleeps.
    const far = reconnectDelayMs(9_999);
    expect(far).toBe(60_000);
    expect(reconnectDelayMs(3)).toBeGreaterThanOrEqual(10_000);
  });

  it('is total over junk input rather than returning undefined', () => {
    expect(reconnectDelayMs(-5)).toBe(RECONNECT_BACKOFF_MS[0]);
    expect(reconnectDelayMs(1.7)).toBe(reconnectDelayMs(1));
  });
});

describe('the sample watermark', () => {
  const EPOCH = 1_790_000_000;

  it('asks from the start when the phone holds nothing', () => {
    expect(sampleFetchSince({ lastEpoch: null, seenReboots: 3, deviceReboots: 3 })).toBe(0);
  });

  it('asks for what it does not have when the board has not rebooted', () => {
    expect(sampleFetchSince({ lastEpoch: EPOCH, seenReboots: 3, deviceReboots: 3 }))
      .toBe(EPOCH + 1);
  });

  it('REACHES BACK PAST THE WATERMARK after a reboot - the 2026-09-27 drive', () => {
    // The board rebooted at the crank (reboots 14 -> 15), its clock stepped
    // when the phone re-synced it, and every sample written after that step
    // carried an epoch below the watermark. The device filtered them out and
    // the sync collected nothing while reporting success. So a reboot must
    // still make the request reach BACK, not resume at lastEpoch + 1.
    const since = sampleFetchSince({ lastEpoch: EPOCH, seenReboots: 14, deviceReboots: 15 });
    expect(since).toBeLessThan(EPOCH);
    expect(since).toBe(EPOCH - REBOOT_LOOKBACK_S);
  });

  it('BUT IT IS BOUNDED - asking for everything is what caused the boot loop', () => {
    // ⚠️ THIS ASSERTION IS THE WHOLE POINT, AND IT REPLACED `toBe(0)`.
    // Row 0 is up to 10,000 rows, and on firmware before 0.25.0 the board
    // streams that inside ONE loop() pass at 12 ms a frame - about 11 s against
    // a 10 s panic watchdog. The board reset; the reset advanced the reboot
    // counter; the counter triggered another refetch from 0; that reset it
    // again. Measured on Luke's board 2026-09-29: 306 connections, median
    // lifetime 14 s, stdev 3.9 s, flat for nine hours, not one transfer ever
    // completing. An unbounded fetch delivers NOTHING on a board that reboots.
    const since = sampleFetchSince({ lastEpoch: EPOCH, seenReboots: 14, deviceReboots: 15 });
    expect(since).toBeGreaterThan(0);

    // Sized so the worst case cannot reach the watchdog: at the fastest logging
    // interval the firmware uses (10 s), the window holds 2,160 rows, which is
    // 2,160 x 12 B / 128 B x 12 ms = about 2.4 s of transfer.
    const worstRows = REBOOT_LOOKBACK_S / 10;
    const seconds = (worstRows * 12) / 128 * 0.012;
    expect(seconds).toBeLessThan(5);
  });

  it('never asks for a negative epoch on a board with a very early log', () => {
    expect(sampleFetchSince({ lastEpoch: 100, seenReboots: 1, deviceReboots: 2 })).toBe(0);
  });

  it('does not treat a board that cannot report reboots as rebooting', () => {
    // Firmware before 0.9.0 has no RawEstimatorState at all. Refetching the
    // whole log on every single sync of an older board would be a permanent
    // radio cost for a limitation we can do nothing about.
    expect(sampleFetchSince({ lastEpoch: EPOCH, seenReboots: 14, deviceReboots: null }))
      .toBe(EPOCH + 1);
  });

  it('does not refetch when the phone has simply never recorded a count', () => {
    expect(sampleFetchSince({ lastEpoch: EPOCH, seenReboots: null, deviceReboots: 15 }))
      .toBe(EPOCH + 1);
  });

  it('never rewinds on a counter that went backwards', () => {
    // ⚠️ THE ASYMMETRY IS DELIBERATE. A reboot count that DROPS is not a
    // reboot - it is a replaced board or an out-of-order cloud row - and
    // treating it as one would refetch the entire log on every sync for ever.
    expect(sampleFetchSince({ lastEpoch: EPOCH, seenReboots: 20, deviceReboots: 2 }))
      .toBe(EPOCH + 1);
  });
});

describe('pairing the breadcrumbs into gaps', () => {
  const { pairLinkGaps, gapOverlaps } = require('../src/domain/link');
  const T = 1_790_000_000;

  it('pairs a drop with the reconnect that followed it', () => {
    expect(pairLinkGaps([
      { epoch_s: T, event: 'down' }, { epoch_s: T + 300, event: 'up' },
    ])).toEqual([{ downAt: T, upAt: T + 300 }]);
  });

  it('KEEPS a drop that never came back - the drive that goes missing', () => {
    // The derived trip ends where the data stops, which looks like arriving.
    // This unpaired row is the only thing that says otherwise.
    expect(pairLinkGaps([{ epoch_s: T, event: 'down' }]))
      .toEqual([{ downAt: T, upAt: null }]);
  });

  it('collapses a reconnect storm into the one gap it really was', () => {
    const gaps = pairLinkGaps([
      { epoch_s: T, event: 'down' },
      { epoch_s: T + 1, event: 'down' },
      { epoch_s: T + 2, event: 'down' },
      { epoch_s: T + 60, event: 'up' },
    ]);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toEqual({ downAt: T, upAt: T + 60 });  // first down, not last
  });

  it('does not invent a gap from an ordinary connect', () => {
    expect(pairLinkGaps([{ epoch_s: T, event: 'up' }])).toEqual([]);
  });

  it('is not fooled by rows arriving out of order', () => {
    expect(pairLinkGaps([
      { epoch_s: T + 300, event: 'up' }, { epoch_s: T, event: 'down' },
    ])).toEqual([{ downAt: T, upAt: T + 300 }]);
  });

  it('counts an unclosed gap as overlapping everything after it', () => {
    const open = { downAt: T, upAt: null };
    expect(gapOverlaps(open, T - 100, T + 10_000)).toBe(true);
    expect(gapOverlaps(open, T - 500, T - 100)).toBe(false);   // ended before it
  });

  it('does not report a gap that sits entirely outside the drive', () => {
    expect(gapOverlaps({ downAt: T, upAt: T + 10 }, T + 100, T + 200)).toBe(false);
  });
});

describe('the retry loop is bounded', () => {
  const { shouldGiveUp, RECONNECT_GIVE_UP_MS, reconnectDelayMs } = require('../src/domain/link');
  const T = 1_790_000_000_000;

  it('keeps going through a long car-park absence', () => {
    expect(shouldGiveUp(T, T + 60_000)).toBe(false);
    expect(shouldGiveUp(T, T + RECONNECT_GIVE_UP_MS - 1)).toBe(false);
  });

  it('stops once the phone has plainly left', () => {
    // ⚠️ THE LOOP ONLY STARTS AFTER A DROP, so the board was in range moments
    // ago - but the commonest reason a drop never recovers is the driver
    // walking away, and an unbounded loop then wakes the radio every minute
    // for the rest of the day.
    expect(shouldGiveUp(T, T + RECONNECT_GIVE_UP_MS)).toBe(true);
    expect(shouldGiveUp(T, T + 4 * RECONNECT_GIVE_UP_MS)).toBe(true);
  });

  it('gives up long after the backoff has settled, not during it', () => {
    // If the bound were shorter than the ramp, the loop would stop before it
    // ever reached its cheap steady state - all cost, none of the patience.
    const rampMs = [0, 1, 2, 3, 4, 5].reduce((a, i) => a + reconnectDelayMs(i), 0);
    expect(RECONNECT_GIVE_UP_MS).toBeGreaterThan(rampMs * 4);
  });
});

describe('which board to try first', () => {
  const { connectOrder } = require('../src/domain/link');
  const c = (id: string, over: any = {}) => ({
    deviceId: id, peripheralId: 'p-' + id, transport: 'ble',
    lastSeenAt: 0, retiredAt: null, vehicleDeleted: false, ...over,
  });

  it("tries the board you used last, not the oldest car's", () => {
    // ⚠️ CHRIS'S ACTUAL FLEET, 2026-09-27. The candidate list was the fleet's
    // order - vehicles by created_at ascending - so two boards he no longer
    // carries went ahead of the one in the car he was standing next to. A miss
    // costs a ~12 s CoreBluetooth timeout, so every automatic attempt spent
    // ~24 s failing before it reached the right board, while a manual connect
    // went straight there. That is the "finicky Bluetooth" report.
    const order = connectOrder([
      c('aabbcc010203', { transport: 'sim', lastSeenAt: 1_790_000_000 }),
      c('96AE', { lastSeenAt: 1_790_100_000 }),
      c('441d645096ae', { lastSeenAt: 1_790_200_000 }),
      c('441d644f7402', { lastSeenAt: 1_790_300_000 }),
    ]).map((x: any) => x.deviceId);
    expect(order[0]).toBe('441d644f7402');
    expect(order).not.toContain('aabbcc010203');   // no radio to answer
  });

  it('drops boards that cannot possibly answer', () => {
    const order = connectOrder([
      c('sim1', { transport: 'sim' }),
      c('retired', { retiredAt: 123 }),
      c('ghost', { vehicleDeleted: true }),
      c('unpaired', { peripheralId: null }),
      c('real', { lastSeenAt: 5 }),
    ]).map((x: any) => x.deviceId);
    expect(order).toEqual(['real']);
  });

  it('puts a never-seen board last rather than dropping it', () => {
    // It may be a board paired moments ago whose last_seen has not been
    // written yet; dropping it would make a fresh pairing unreachable.
    const order = connectOrder([
      c('never', { lastSeenAt: null }),
      c('seen', { lastSeenAt: 10 }),
    ]).map((x: any) => x.deviceId);
    expect(order).toEqual(['seen', 'never']);
  });
});
