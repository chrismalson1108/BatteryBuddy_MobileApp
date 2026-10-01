/**
 * Luke, 2026-09-28: "current jumps when locking/unlocking the car". The rest
 * current rules must judge what a parked car draws, not the second a key fob
 * woke its body controller.
 */
import { CurrentWindow } from '../src/domain/currentWindow';
import { evaluateAlerts, type AlertContext } from '../src/domain/alerts';
import type { Telemetry } from '../src/device/contract';

const AT_REST = 0x02;
/** 2 Hz for `secs` seconds at `amps`, with an optional spike at `spikeAt`. */
function fill(w: CurrentWindow, secs: number, amps: number, spike?: { at: number; secs: number; amps: number }) {
  for (let i = 0; i <= secs * 2; i++) {
    const t = i * 500;
    const inSpike = spike && t >= spike.at * 1000 && t < (spike.at + spike.secs) * 1000;
    w.push(t, inSpike ? spike!.amps : amps);
  }
  return secs * 1000;
}

describe('CurrentWindow', () => {
  it('ignores a two-second lock/unlock spike entirely', () => {
    const w = new CurrentWindow();
    const now = fill(w, 60, -0.03, { at: 40, secs: 2, amps: -4 });
    expect(w.median(now)).toBeCloseTo(-0.03, 6);
  });

  it('follows a real change in draw within the window', () => {
    const w = new CurrentWindow();
    fill(w, 60, -0.03);
    for (let i = 1; i <= 80; i++) w.push(60_000 + i * 500, -0.4); // 40 s at 400 mA
    expect(w.median(100_000)).toBeCloseTo(-0.4, 6);
  });

  it('gives no verdict on too little history, or on a stale one', () => {
    const w = new CurrentWindow();
    const now = fill(w, 20, -0.03);
    expect(w.median(now)).toBeNull();
    const w2 = new CurrentWindow();
    const end = fill(w2, 60, -0.03);
    expect(w2.median(end + 30_000)).toBeNull();
  });

  it('a clock that steps backwards restarts the window rather than mis-ordering it', () => {
    const w = new CurrentWindow();
    fill(w, 60, -0.03);
    w.push(1_000, -0.03);
    expect(w.median(1_000)).toBeNull();
  });
});

describe('the rest-current alerts read the minute, not the sample', () => {
  const telem = (amps: number): Telemetry => ({
    uptimeMs: 0, volts: 12.6, amps, tempC: 25, soc: null, soh: null,
    netAh: 0, crankCount: 0, flags: AT_REST, receivedAt: 0,
  });
  const ctx = (amps: number, restCurrentA: number | null): AlertContext => ({
    vehicleName: 'Car', telemetry: telem(amps),
    socState: { soc: 0.9, confidence: 0.9, restedSeconds: 3600, secondsSinceAnchor: 0, driftAh: 0, anchored: true },
    soh: null, recentCranks: [], installedAt: null, lastSeenAt: null, restCurrentA,
  });
  const kinds = (c: AlertContext) => evaluateAlerts(c).map((a) => a.kind);

  it('a 300 mA wake on a 30 mA car raises no drain alert', () => {
    expect(kinds(ctx(-0.3, -0.03))).not.toContain('parasitic_drain');
  });
  it('a 40 A blip raises no sensor fault', () => {
    expect(kinds(ctx(-40, -0.03))).not.toContain('sensor_fault');
  });
  it('a sustained 300 mA draw still does', () => {
    expect(kinds(ctx(-0.3, -0.3))).toContain('parasitic_drain');
  });
  it('a sustained stuck zero still reads as a sensor fault', () => {
    expect(kinds(ctx(50, 50))).toContain('sensor_fault');
  });
  it('too little history judges nothing', () => {
    const k = kinds(ctx(-0.3, null));
    expect(k).not.toContain('parasitic_drain');
    expect(k).not.toContain('sensor_fault');
  });
});
