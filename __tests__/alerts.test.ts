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
