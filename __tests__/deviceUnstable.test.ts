/**
 * "The monitor keeps restarting" - an observation the app could make and did
 * not.
 *
 * Over 2026-09-29/30 the board's reboot counter climbed 0 -> 355 and the app
 * wrote 345 'down' rows, while the screen said 'Live' most of the time. The
 * only visible sign was an occasional "Reconnecting...", indistinguishable from
 * ordinary range loss under a bonnet, and the report was "not sure if it is
 * because the ESP32 is restarting or what". device_silent cannot fire on a
 * board that flaps; nothing else looked at the restart rate.
 *
 * The count itself (DB.countRecentBoots: 'up' rows in the window whose board
 * uptime was under two minutes) lives in db/index.ts and is NOT exercised
 * here - this file pins the rule that consumes it.
 */
import {
  evaluateAlerts, UNSTABLE_BOOTS, UNSTABLE_WINDOW_S, type AlertContext,
} from '../src/domain/alerts';

const ctx = (recentBoots: AlertContext['recentBoots']): AlertContext => ({
  vehicleName: 'Lukesmobile', telemetry: null, socState: null, soh: null,
  recentCranks: [], installedAt: null, lastSeenAt: null, recentBoots,
});
const unstable = (rb: AlertContext['recentBoots']) =>
  evaluateAlerts(ctx(rb)).filter((a) => a.kind === 'device_unstable');

describe('device_unstable', () => {
  it('fires at 3 boots in 6 hours, naming the cause', () => {
    const a = unstable({ n6h: 3, lastResetReason: 6 });
    expect(a).toHaveLength(1);
    expect(a[0].severity).toBe('warn');
    expect(a[0].title).toBe('Lukesmobile: the monitor keeps restarting');
    expect(a[0].body).toMatch(/3 times in the last 6 hours/);
    expect(a[0].body).toMatch(/TASK_WDT/);
  });

  it('does not fire at 2 - one battery swap or one OTA is not instability', () => {
    expect(unstable({ n6h: 2, lastResetReason: 6 })).toEqual([]);
  });

  it('says which firmware reports the cause when this one does not', () => {
    const a = unstable({ n6h: 5, lastResetReason: null });
    expect(a[0].body).toMatch(/Firmware 0\.26 or later/);
    expect(a[0].body).not.toMatch(/Last reset cause/);
    // A raw 0 is the same "not reported", never "code 0".
    expect(unstable({ n6h: 5, lastResetReason: 0 })[0].body).toMatch(/Firmware 0\.26 or later/);
  });

  it('is worded as an observation, not a diagnosis', () => {
    const body = unstable({ n6h: 4, lastResetReason: 9 })[0].body;
    expect(body).toMatch(/BROWNOUT/);
    expect(body).toMatch(/Readings taken across a restart can be incomplete/);
  });

  it('says nothing without a count - an unwired caller or no device', () => {
    expect(unstable(null)).toEqual([]);
    expect(unstable(undefined)).toEqual([]);
  });

  it('uses one 6-hour window and a threshold of 3', () => {
    expect(UNSTABLE_BOOTS).toBe(3);
    expect(UNSTABLE_WINDOW_S).toBe(6 * 3600);
  });
});
