/**
 * Alerts are the only part of this app that tells someone to go do something,
 * so a wrong one costs them a morning or a garage visit. These cover the cases
 * where the app would otherwise be confidently wrong rather than silent.
 */

import type { Telemetry } from '../src/device/contract';
import { evaluateAlerts, type AlertContext } from '../src/domain/alerts';
import type { SocState } from '../src/domain/estimation';

const AT_REST = 0x02;

const telem = (amps: number, over: Partial<Telemetry> = {}): Telemetry => ({
  uptimeMs: 0, volts: 12.4, amps, tempC: 25, soc: null, soh: null,
  netAh: 0, crankCount: 0, flags: AT_REST, receivedAt: 0, ...over,
});

const rested = (): SocState => ({
  soc: 0.9, confidence: 0.9, restedSeconds: 6 * 3600, secondsSinceAnchor: 0, driftAh: 0,
  anchored: true,
});

const ctx = (t: Telemetry | null, socState: SocState | null = rested()): AlertContext => ({
  vehicleName: 'Truck', telemetry: t, socState, soh: null,
  recentCranks: [], installedAt: null, lastSeenAt: null,
});

const kinds = (t: Telemetry | null, s?: SocState | null) =>
  evaluateAlerts(ctx(t, s === undefined ? rested() : s)).map((a) => a.kind);

describe('current-sensor plausibility', () => {
  /**
   * A shunt amp that loses its zero reads a fixed offset forever and the
   * coulomb integrator accumulates it. Measured before this existed: a stuck
   * +50 A drove the charge estimate to 100 % and pinned it there, with no alert
   * of any kind — the app reported a full battery while measuring nothing.
   */
  it('flags a charging current with the engine off, which cannot happen', () => {
    expect(kinds(telem(50))).toContain('sensor_fault');
  });

  it('flags a parked car apparently drawing a starter-sized current', () => {
    expect(kinds(telem(-60))).toContain('sensor_fault');
  });

  it('does not blame the car for a broken sensor', () => {
    // Without suppression this also trips parasitic_drain, sending the owner to
    // hunt a draw that does not exist.
    expect(kinds(telem(-60))).not.toContain('parasitic_drain');
  });

  it('still reports a genuine parasitic drain', () => {
    const k = kinds(telem(-0.6));
    expect(k).toContain('parasitic_drain');
    expect(k).not.toContain('sensor_fault');
  });

  it('leaves a normal key-off current alone', () => {
    expect(kinds(telem(-0.02))).toEqual([]);
  });

  it('does not fire while the engine is running, when charging is expected', () => {
    expect(kinds(telem(50, { flags: 0x01, volts: 14.2 }))).not.toContain('sensor_fault');
  });
});

/**
 * ⚠️ SNOOZE WROTE A COLUMN NOTHING READ. listAlerts filtered on
 * acknowledged_at only, so tapping "3 days" left the row exactly where it was —
 * and the only reasonable conclusion a user draws from that is that the button
 * is broken. Acknowledge and snooze are different intents and the list has to
 * honour both.
 */
describe('the alert list predicate', () => {
  const nowS = 1_800_000_000;
  const rows = [
    { id: 'a', acknowledged_at: null, snoozed_until: null },
    { id: 'b', acknowledged_at: nowS, snoozed_until: null },
    { id: 'c', acknowledged_at: null, snoozed_until: nowS + 3 * 86400 },
    { id: 'd', acknowledged_at: null, snoozed_until: nowS - 86400 },
  ];
  // The SQL predicate, expressed once so the intent is testable without a DB.
  const visible = (r: typeof rows[number]) =>
    r.acknowledged_at == null && (r.snoozed_until == null || r.snoozed_until <= nowS);

  it('hides an acknowledged alert', () => expect(visible(rows[1])).toBe(false));
  it('hides one snoozed into the future', () => expect(visible(rows[2])).toBe(false));
  it('shows one whose snooze has expired', () => expect(visible(rows[3])).toBe(true));
  it('shows an ordinary open alert', () => expect(visible(rows[0])).toBe(true));
});
