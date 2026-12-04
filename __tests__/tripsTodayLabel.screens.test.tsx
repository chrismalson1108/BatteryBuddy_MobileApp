/**
 * E36 (Chris, 2026-11-11 09:04 CST, JS build 75): the Trips tab named every drive from the evening before "Today 7:36 PM",
 * "Today 7:04 PM", "Today 4:07 PM".
 *
 * The label compared the drive's day with `new Date()` while it rendered. The board's drives come from a cache that
 * returns the SAME objects until the data changes (lib/tripsData), and a drive card is a React.memo, so after midnight
 * - or a resume on a new day - nothing a card was given had changed, the memo skipped it, and yesterday's "Today" stayed.
 * The tab now holds today's date as state (lib/clock useLocalDay), re-read on focus, on the app returning to the
 * foreground and at local midnight, and hands it to every card as a prop.
 *
 * These tests keep the cache hit exactly as it is in the app: boardTrips resolves to ONE object for the whole test, so
 * the drives are the same objects before and after the clock moves. Dates are built from local parts, so the pins hold
 * in any time zone.
 */
import React from 'react';
import { AppState } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(60_000);

jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/tripsData', () => ({ boardTrips: jest.fn() }));
// The latest focus callback, so a test can focus the tab again the way a tab switch does.
const mockFocus: { current: (() => void) | null } = { current: null };
jest.mock('expo-router', () => {
  const R = require('react');
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    useRouter: () => router,
    useFocusEffect: (cb: () => void | (() => void)) => { mockFocus.current = cb; R.useEffect(cb, [cb]); },
  };
});

import { boardTrips } from '../src/lib/tripsData';
import { localDayKey, msUntilLocalMidnight, previousDayKey } from '../src/lib/clock';
import { whenLabel } from '../src/app/(tabs)/trips';
import { resetFixture } from '../test-utils/storeFixture';
import { vehicleToggle } from '../test-utils/vehicleDisclosures';
import type { Trip } from '../src/domain/trips';

const boardTripsMock = boardTrips as unknown as jest.Mock;

/** A local clock time: new Date(y, m, d, h, min) is read in the machine's own zone, so "7:36 PM" is 7:36 PM wherever this runs. */
const at = (month: number, day: number, hour: number, minute = 0) => new Date(2026, month - 1, day, hour, minute, 0).getTime();
const sec = (ms: number) => Math.floor(ms / 1000);

const FIX_DEV = '441d645096ae';
const trip = (id: string, startMs: number, minutes: number): Trip => ({
  id, deviceId: FIX_DEV, startedAt: sec(startMs), endedAt: sec(startMs) + minutes * 60, durationS: minutes * 60,
  startCrankSeq: null, crankSeqs: [], chargeAs: 0, dischargeAs: 0, netAh: 0, minVolts: 12.6, maxVolts: 14.1, peakChargeA: 0,
  meanChargingVolts: 14.1, meanChargingTempC: 25, meanChargingAmps: 0, samples: 100, flaggedSamples: 0,
});
const bands = (zeroed: boolean) => ({
  calApplied: { deviceId: FIX_DEV, zeroed },
  netVerdict: 'unknown', currentExcludedBy: [], refusedRows: 0, offsetAh: 0,
}) as any;

// Four drives: two on day 1 (11-10), one the day before (11-09), one two days before (11-08).
const A = trip('a', at(11, 10, 19, 36), 20);
const B = trip('b', at(11, 10, 16, 7), 25);
const C = trip('c', at(11, 9, 18, 34), 30);
const D = trip('d', at(11, 8, 10, 0), 15);
/** What the cache returns on every load: one object, so the drives are identical objects each time. */
const BOARD = {
  trips: [A, B, C, D],
  // A and B were measured on an unzeroed board, C and D on a zeroed one: two calibrations, so the list's caveat names
  // the drives each covers ("Drives on ...") and those days are worded at render too.
  bandBy: { a: bands(false), b: bands(false), c: bands(true), d: bands(true) },
  // E47: each drive's log shows the engine off 10 s and 20 s after its last charging row, and goes on for hours: every
  // one has ended, for good.
  afterBy: Object.fromEntries([A, B, C, D].map((x) => [x.id, {
    nextRows: [{ epoch_s: x.endedAt + 10, volts: 12.7 }, { epoch_s: x.endedAt + 20, volts: 12.7 }], logEndS: x.endedAt + 6 * 3600,
  }])),
  cranks: [], annotations: [], annotationsFailed: false, tempValidAt: () => true, newest: null,
};

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
const flat = (r: ReactTestRenderer) => textOf(r.toJSON()).replace(/\s+/g, ' ');

async function settle() {
  for (let i = 0; i < 8; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}

/** The 'change' listeners the app registered with AppState, so a test can bring the app back to the foreground. */
let resumeHandlers: Array<(s: string) => void> = [];
const resume = () => act(async () => { for (const h of [...resumeHandlers]) h('active'); });

let tree: ReactTestRenderer | null = null;
async function mount(): Promise<ReactTestRenderer> {
  const T = require('../src/app/(tabs)/trips').default;
  await act(async () => { tree = TestRenderer.create(<T />); });
  await settle();
  return tree!;
}

beforeAll(() => {
  // Modern fake timers fake Date as well, so setSystemTime moves the app's clock and advanceTimersByTime moves it forward.
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
});
beforeEach(() => {
  resetFixture();
  mockFocus.current = null;
  boardTripsMock.mockReset();
  boardTripsMock.mockResolvedValue(BOARD);
  resumeHandlers = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((event: string, handler: (s: string) => void) => {
    if (event === 'change') resumeHandlers.push(handler);
    return { remove: () => { resumeHandlers = resumeHandlers.filter((h) => h !== handler); } };
  }) as any);
  jest.setSystemTime(at(11, 10, 23, 30));
});
afterEach(async () => {
  if (tree) { const r = tree; tree = null; await act(async () => { r.unmount(); }); }
  jest.clearAllTimers();
  jest.restoreAllMocks();
});
afterAll(() => { jest.useRealTimers(); });

describe('E36: the Trips tab names the day, and the day moves', () => {
  it('late on day 1 the drives of that day are "Today", the day before is "Yesterday", older ones carry their date', async () => {
    const r = await mount();
    const text = flat(r);
    expect(text).toContain('Today 7:36 PM');
    expect(text).toContain('Today 4:07 PM');
    expect(text).toContain('Yesterday 6:34 PM');
    expect(text).toContain('Nov 8 10:00 AM');
  });

  it('after midnight, a return to the tab with the cache handing back the SAME drives says "Yesterday", not "Today"', async () => {
    const r = await mount();
    expect(flat(r)).toContain('Today 7:36 PM');
    const first = boardTripsMock.mock.calls.length;

    // 09:04 the next morning (Chris's report), the board's data unchanged: the same Trip objects come back.
    jest.setSystemTime(at(11, 11, 9, 4));
    await act(async () => { mockFocus.current!(); });
    await settle();

    expect(boardTripsMock.mock.calls.length).toBeGreaterThan(first);
    const text = flat(r);
    expect(text).toContain('Yesterday 7:36 PM');
    expect(text).toContain('Yesterday 4:07 PM');
    // Two days old: its date, no longer "Yesterday".
    expect(text).toContain('Nov 9 6:34 PM');
    expect(text).toContain('Nov 8 10:00 AM');
    expect(text).not.toContain('Today');
  });

  it('after midnight, the app returning to the foreground fixes the labels with no reload at all', async () => {
    const r = await mount();
    expect(flat(r)).toContain('Today 7:36 PM');
    const loads = boardTripsMock.mock.calls.length;

    jest.setSystemTime(at(11, 11, 9, 4));
    await resume();
    await settle();

    // The screen did not reload anything: the label moved because the day did.
    expect(boardTripsMock.mock.calls.length).toBe(loads);
    const text = flat(r);
    expect(text).toContain('Yesterday 7:36 PM');
    expect(text).toContain('Yesterday 4:07 PM');
    expect(text).toContain('Nov 9 6:34 PM');
    expect(text).not.toContain('Today');
  });

  it('left open across midnight, the timer moves the day on its own, and is re-armed for the next midnight', async () => {
    const r = await mount();
    expect(flat(r)).toContain('Today 7:36 PM');

    // 23:30 -> 00:30: past local midnight with nothing else happening.
    await act(async () => { jest.advanceTimersByTime(60 * 60 * 1000); });
    await settle();
    expect(flat(r)).toContain('Yesterday 7:36 PM');
    expect(flat(r)).not.toContain('Today');
    expect(localDayKey()).toBe('2026-11-11');

    // And the midnight after that: the drives of 11-10 are two days old.
    await act(async () => { jest.advanceTimersByTime(24 * 60 * 60 * 1000); });
    await settle();
    expect(flat(r)).toContain('Nov 10 7:36 PM');
    expect(flat(r)).not.toContain('Yesterday 7:36 PM');
  });

  it('a midnight timer that fires with the day UNCHANGED (clock set back, or the time zone moved west) is re-armed, and still moves the day at the next midnight', async () => {
    // Ship-gate review of #115: the timer was re-armed only when the day key changed. refresh() on an unchanged day sets
    // the same string, nothing renders, the effect does not run again, and the tab had no midnight timer from then on.
    const r = await mount();
    expect(flat(r)).toContain('Today 7:36 PM');
    const armed = jest.getTimerCount();
    expect(armed).toBeGreaterThan(0);
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');

    // 23:30 on 11-10, the timer set for 00:00:00.5. The phone's clock is set back to 20:00 (a fake clock keeps a timer's
    // remaining delay when the system time moves), so the timer fires 30 min later at 20:30 - still 11-10.
    jest.setSystemTime(at(11, 10, 20, 0));
    await act(async () => { jest.advanceTimersByTime(30 * 60 * 1000 + 500); });
    await settle();
    expect(localDayKey()).toBe('2026-11-10');
    expect(flat(r)).toContain('Today 7:36 PM');   // the day did not move: nothing to change on screen ...

    // ... but the timer was fired, and a new one is armed for the midnight that is now 3.5 h away.
    const midnight = msUntilLocalMidnight() + 500;
    expect(midnight).toBeGreaterThan(3 * 60 * 60 * 1000);
    expect(setTimeoutSpy.mock.calls.some(([, ms]) => ms === midnight)).toBe(true);
    expect(jest.getTimerCount()).toBe(armed);

    // Across that midnight the day moves with nothing else happening: "Yesterday", not a stale "Today".
    await act(async () => { jest.advanceTimersByTime(4 * 60 * 60 * 1000); });
    await settle();
    expect(localDayKey()).toBe('2026-11-11');
    expect(flat(r)).toContain('Yesterday 7:36 PM');
    expect(flat(r)).not.toContain('Today');
  });

  it('the timer is cleared when the tab unmounts, and the foreground listener is removed', async () => {
    const r = await mount();
    expect(jest.getTimerCount()).toBeGreaterThan(0);
    expect(resumeHandlers).toHaveLength(1);
    tree = null;
    await act(async () => { r.unmount(); });
    expect(jest.getTimerCount()).toBe(0);
    expect(resumeHandlers).toHaveLength(0);
  });

  it('E47: no caveat card over the list, no end label on drives that ended, and the day words still move', async () => {
    // RE-PINNED by E47 (Chris, 2026-12-02, of the amber "Amp-hours are approximate" card: "Can you also remove this").
    // The list-level card named its drives by day ("Drives from Today 4:07 PM to ..."); each drive now carries the
    // caveat of the calibration it was measured under, under its own Details as "About these numbers".
    const r = await mount();
    expect(flat(r)).not.toContain('Amp-hours are approximate');
    expect(r.root.findAll((n) => n.props?.testID === 'trips-caveat-toggle')).toHaveLength(0);
    // (The caveat under each drive's Details is pinned on real bands in tripsLayout.screens and the zeroing screens;
    // this file's bands are stubs that a drive's Details cannot render.)
    // Every drive ended (its engine-off row is in the log): no end label anywhere.
    expect(flat(r)).not.toMatch(/at least|so far|In progress/);

    jest.setSystemTime(at(11, 11, 9, 4));
    await resume();
    await settle();
    expect(flat(r)).toContain('Yesterday 7:36 PM');
    expect(flat(r)).not.toContain('Today');
  });
});

describe('E36: whenLabel takes the day it is told', () => {
  const day = (month: number, d: number, year = 2026) => localDayKey(new Date(year, month - 1, d, 12).getTime());

  it('Today, Yesterday, then the date', () => {
    const drive = sec(at(11, 10, 19, 36));
    expect(whenLabel(drive, day(11, 10))).toBe('Today 7:36 PM');
    expect(whenLabel(drive, day(11, 11))).toBe('Yesterday 7:36 PM');
    expect(whenLabel(drive, day(11, 12))).toBe('Nov 10 7:36 PM');
    expect(whenLabel(drive, day(12, 31))).toBe('Nov 10 7:36 PM');
  });

  it('a drive dated after "today" (a phone clock set back) is its date, never "Today"', () => {
    expect(whenLabel(sec(at(11, 12, 8, 0)), day(11, 10))).toBe('Nov 12 8:00 AM');
  });

  it('with one argument it reads the clock as it is now, so the drive screen\'s own calls keep working', () => {
    jest.setSystemTime(at(11, 11, 9, 4));
    expect(whenLabel(sec(at(11, 11, 8, 0)))).toBe('Today 8:00 AM');
    expect(whenLabel(sec(at(11, 10, 19, 36)))).toBe('Yesterday 7:36 PM');
    expect(whenLabel(sec(at(11, 9, 19, 36)))).toBe('Nov 9 7:36 PM');
  });

  it('"Yesterday" follows the calendar across a month, a year and a leap day', () => {
    expect(previousDayKey('2026-12-01')).toBe('2026-11-30');
    expect(previousDayKey('2027-01-01')).toBe('2026-12-31');
    expect(previousDayKey('2028-03-01')).toBe('2028-02-29');
    expect(previousDayKey('2026-03-01')).toBe('2026-02-28');
    expect(whenLabel(sec(new Date(2026, 11, 31, 22, 15).getTime()), '2027-01-01')).toBe('Yesterday 10:15 PM');
  });
});

describe('lib/clock', () => {
  it('localDayKey is the LOCAL day, zero-padded', () => {
    expect(localDayKey(at(1, 5, 0, 0))).toBe('2026-01-05');
    expect(localDayKey(at(11, 10, 23, 59))).toBe('2026-11-10');
  });

  it('msUntilLocalMidnight counts to the next local midnight', () => {
    expect(msUntilLocalMidnight(at(11, 10, 23, 30))).toBe(30 * 60 * 1000);
    expect(msUntilLocalMidnight(at(11, 10, 0, 0))).toBe(24 * 60 * 60 * 1000);
  });
});
