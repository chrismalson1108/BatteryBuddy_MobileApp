/**
 * E46 QA fix round D (2026-12-03):
 *  1. A LIVE FRAME IS A READING ON MY VEHICLES TOO. The vehicle screen counted this device's live frame as the newest
 *     reading, but the fleet card did not, so with the monitor streaming and the last board sync two days old, My
 *     Vehicles said "No recent readings · Last data 2 days ago" while the car's own screen said "Live" and "Updated just
 *     now". The rule is one function (syncHealth.liveReadingS): only a frame WITH A VOLTAGE, only from the car's OWN
 *     board, never for a board that has moved on. The screen reads the frame as a 30 s step, so 2 Hz telemetry does not
 *     re-render it (APP-09).
 *  2. THE ENGINE START'S DEFAULT iPAD VIEW PRINTS NO RECORDING JARGON. "Total recorded", "Raw samples" and "Trace
 *     resolution" move from "What happened, and when" (open by default at expanded) to "How this was measured" (closed
 *     at every width), and the lowest-point-before-the-trigger caption is in plain words.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(120_000);

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/supabase', () => ({ supabase: () => null, isCloudConfigured: () => false, signOutCloud: async () => {} }));
jest.mock('../src/lib/sync', () => ({
  fetchCloudWaveform: jest.fn(async () => null),
  syncToCloud: jest.fn(async () => ({ skipped: 'not configured' })),
  isTransportFailure: () => false,
}));
jest.mock('expo-router', () => {
  const params: { current: Record<string, string> } = { current: {} };
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  const nav = { setOptions: jest.fn() };
  return {
    __params: params,
    useLocalSearchParams: () => params.current,
    useRouter: () => router,
    useNavigation: () => nav,
    useFocusEffect: () => {},
    Stack: Object.assign(({ children }: any) => children ?? null, { Screen: () => null }),
    Link: ({ children }: any) => children ?? null,
  };
});
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));
jest.mock('expo-location', () => ({}));
jest.mock('react-native-maps', () => ({}));
jest.mock('expo-camera', () => ({}));
jest.mock('expo-file-system', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

import * as DB from '../src/db';
import * as SE from '../src/domain/sohEstimation';
import { liveReadingS, newerReadingS } from '../src/domain/syncHealth';
import * as Card from '../src/ui/fleet/VehicleCard';
import { fleetCardModel } from '../src/ui/fleet/VehicleCard';
import { healthLabel, lightTheme } from '../src/ui/theme';
import { FIX, FIXTURE_CRANKS, fixtureStore, fixtureTelemetry, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { vehicleToggle } from '../test-utils/vehicleDisclosures';
import { withWindow } from '../test-utils/window';
import type { VehicleSummary } from '../src/state/store';

const NOW_S = () => Math.floor(Date.now() / 1000);

function textOf(node: any): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
const flat = (r: ReactTestRenderer) => textOf(r.toJSON()).replace(/\s+/g, ' ');
const hostText = (r: ReactTestRenderer, id: string) => {
  const hits = r.root.findAll((n) => n.props?.testID === id && typeof n.type === 'string');
  return hits.length ? textOf(hits[0].props.children).replace(/\s+/g, ' ').trim() : null;
};
async function settle() {
  for (let i = 0; i < 8; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}
let tree: ReactTestRenderer | null = null;
afterEach(async () => {
  if (tree) { const r = tree; tree = null; await act(async () => { r.unmount(); }); }
});

/* ------------------------------------------------------------------ 1. the rule */

describe('liveReadingS and newerReadingS', () => {
  it('a frame is a reading only with a finite voltage; its time is the phone\'s receipt, in whole seconds', () => {
    expect(liveReadingS(null)).toBeNull();
    expect(liveReadingS(undefined)).toBeNull();
    expect(liveReadingS({ volts: null, receivedAt: 1_790_000_000_500 })).toBeNull();
    expect(liveReadingS({ volts: Number.NaN, receivedAt: 1_790_000_000_500 })).toBeNull();
    expect(liveReadingS({ volts: 12.6, receivedAt: Number.NaN })).toBeNull();
    expect(liveReadingS({ volts: 12.6, receivedAt: 1_790_000_000_999 })).toBe(1_790_000_000);
    // A voltage of 0 is a measurement (a flat battery), not an absent one.
    expect(liveReadingS({ volts: 0, receivedAt: 1_790_000_000_000 })).toBe(1_790_000_000);
  });

  it('the newer of two times; either may be absent', () => {
    expect(newerReadingS(10, 20)).toBe(20);
    expect(newerReadingS(30, 20)).toBe(30);
    expect(newerReadingS(null, 20)).toBe(20);
    expect(newerReadingS(10, undefined)).toBe(10);
    expect(newerReadingS(Number.NaN, 5)).toBe(5);
    expect(newerReadingS(null, null)).toBeNull();
  });
});

/* ------------------------------------------------------------------ 1. My Vehicles */

/** computeSoh over ten rested starts at LINEAR health h (e46FleetHonesty's sohAt), as Good / Estimated. */
function goodSoh(newestS: number): SE.SohResult {
  const r25 = SE.expectedNewResistance(FIX.ratedCca, 0) * (2 - 0.97);
  const temps = [21, 30, 45, 60, 25];
  const cranks = Array.from({ length: 10 }, (_, i) => {
    const T = temps[i % temps.length];
    const r = r25 * SE.cdrTempFactor(T);
    return {
      seq: 900 - i, uptimeMs: 0, epochS: newestS - i * 86400, vRest: 12.65, vMin: 12.65 - 600 * r, iPeak: -600, iAtVmin: -600,
      durationMs: 900, rInt: r, ccaEst: 0, tempC: T, sampleCount: 4000, flags: 4, bucketMs: 0.256,
      prePoints: 250, vMax: null, iMax: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
      restClass: 'rested', captureRev: 3,
    } as any;
  });
  const computed = SE.computeSoh({ cranks, ratedCca: FIX.ratedCca, chemistry: 0, ratedAh: 60, deviceId: FIX.deviceId, now: newestS + 60 });
  return { ...computed, q: { ...computed.q!, tier: 'estimated' as const, value: 95, lo: 90, hi: 99 } };
}

/** Good health; the newest stored reading two days old (the board not synced since). */
function staleCar(): Partial<VehicleSummary> {
  const nowS = NOW_S();
  return {
    soh: goodSoh(nowS - 86400), sohProvisional: null,
    lastSample: { epoch_s: nowS - 2 * 86400, volts: 12.62, amps: -0.03, temp_c: 18, soc: null } as any,
  };
}

describe('fleetCardModel: liveS', () => {
  const base = () => ({ ...(fixtureStore.getState().fleet[0] as VehicleSummary), ...staleCar() }) as VehicleSummary;
  beforeEach(() => { resetFixture(); });

  it('control: no live frame, two-day-old data is "No recent readings" and "Updated 2 days ago"', () => {
    const s = base();
    expect(healthLabel(s.soh!.q)).toBe('Good');
    const m = fleetCardModel(lightTheme, s, { nowS: NOW_S(), alerts: [], alertsCheckedAtS: null });
    expect(m.status.headline).toBe('No recent readings');
    expect(m.updatedText).toBe('Updated 2 days ago');
  });

  it('a live frame from this car\'s board: not "No recent readings"; "Updated just now"', () => {
    const nowS = NOW_S();
    const m = fleetCardModel(lightTheme, base(), { nowS, alerts: [], alertsCheckedAtS: null, liveS: nowS - 5 });
    expect(m.status.headline).not.toBe('No recent readings');
    expect(m.status.detail ?? '').not.toContain('Last data');
    expect(m.updatedText).toBe('Updated just now');
  });

  it('the figures stay the summary\'s: a live frame moves only the freshness', () => {
    const nowS = NOW_S();
    const off = fleetCardModel(lightTheme, base(), { nowS, alerts: [], alertsCheckedAtS: null });
    const on = fleetCardModel(lightTheme, base(), { nowS, alerts: [], alertsCheckedAtS: null, liveS: nowS - 5 });
    expect(on.charge).toEqual(off.charge);
    expect(on.health).toEqual(off.health);
  });

  it('an older live stamp than the stored reading changes nothing', () => {
    const nowS = NOW_S();
    const m = fleetCardModel(lightTheme, base(), { nowS, alerts: [], alertsCheckedAtS: null, liveS: nowS - 3 * 86400 });
    expect(m.updatedText).toBe('Updated 2 days ago');
    expect(m.status.headline).toBe('No recent readings');
  });

  it('a board that has moved on is never made current by a frame', () => {
    const nowS = NOW_S();
    const moved = { ...base(), movedBoard: { deviceId: FIX.deviceId, movedToName: 'Other car', lastCrankS: nowS - 9 * 86400 } } as VehicleSummary;
    const m = fleetCardModel(lightTheme, moved, { nowS, alerts: [], alertsCheckedAtS: null, liveS: nowS - 5 });
    expect(m.updatedText).toMatch(/^Last data /);
    expect(m.updatedText).not.toContain('just now');
  });
});

describe('My Vehicles: the live frame reaches only the car whose board this device holds', () => {
  beforeEach(() => { resetFixture(); });

  async function home(): Promise<ReactTestRenderer> {
    const base = fixtureStore.getState().fleet[0] as VehicleSummary;
    fixtureStore.setState({ fleet: [{ ...base, ...staleCar() }] });
    const F = require('../src/app/(tabs)/index').default;
    await act(async () => { tree = TestRenderer.create(React.createElement(F)); });
    await settle();
    return tree!;
  }

  // E50 (Chris, 2026-12-03): My Vehicles draws no "No recent readings" line (R13), so old data shows as NO status line
  // and "Updated 2 days ago"; a live frame shows as the fresh status ("Battery looks healthy") and "Updated just now".
  const FRESH_GOOD = /^Battery (looks healthy|health looks good)$/;

  it('control: no link - no status line (R13 is not drawn on My Vehicles, E50), "Updated 2 days ago"', async () => {
    fixtureStore.setState({ activeDeviceId: null, connection: { phase: 'idle' } as any });
    const r = await home();
    expect(hostText(r, 'fleet-card-status-headline')).toBeNull();
    expect(flat(r)).not.toContain('No recent readings');
    expect(flat(r)).toContain('Updated 2 days ago');
  });

  it('linked and streaming (a frame with a voltage, received now): the fresh status and "Updated just now", never "No recent readings"', async () => {
    fixtureStore.setState({ telemetry: fixtureTelemetry({ receivedAt: Date.now() }) });
    const r = await home();
    expect(hostText(r, 'fleet-card-status-headline')).toMatch(FRESH_GOOD);
    expect(flat(r)).not.toContain('No recent readings');
    expect(flat(r)).toContain('Updated just now');
    expect(flat(r)).not.toContain('Last data 2 days ago');
  });

  it('a frame with no voltage measures nothing: old data stays old', async () => {
    fixtureStore.setState({ telemetry: fixtureTelemetry({ volts: null, amps: null, receivedAt: Date.now() }) });
    const r = await home();
    expect(hostText(r, 'fleet-card-status-headline')).toBeNull();
    expect(flat(r)).toContain('Updated 2 days ago');
  });

  it('a link to another board does not make this car current', async () => {
    fixtureStore.setState({ activeDeviceId: 'aaaaaaaaaaaa', telemetry: fixtureTelemetry({ receivedAt: Date.now() }) });
    const r = await home();
    expect(hostText(r, 'fleet-card-status-headline')).toBeNull();
    expect(flat(r)).toContain('Updated 2 days ago');
  });

  it('a live frame never hides a failed sync: "Updated just now" and "Last sync failed" together', async () => {
    const nowS = NOW_S();
    fixtureStore.setState({ telemetry: fixtureTelemetry({ receivedAt: Date.now() }) });
    const base = fixtureStore.getState().fleet[0] as VehicleSummary;
    fixtureStore.setState({ fleet: [{ ...base, ...staleCar(), syncHealth: { okAt: nowS - 2 * 86400, failedAt: nowS - 300 } as any }] });
    const F = require('../src/app/(tabs)/index').default;
    await act(async () => { tree = TestRenderer.create(React.createElement(F)); });
    await settle();
    expect(flat(tree!)).toContain('Updated just now');
    expect(flat(tree!)).toContain('Last sync failed 5m ago');
  });

  it('a link that is not ready (connecting) is not a reading', async () => {
    fixtureStore.setState({ connection: { phase: 'connecting' } as any, telemetry: fixtureTelemetry({ receivedAt: Date.now() }) });
    const r = await home();
    expect(hostText(r, 'fleet-card-status-headline')).toBeNull();
    expect(flat(r)).toContain('Updated 2 days ago');
  });

  it('APP-09: frames inside one 30 s step do not re-render the cards; the next step does', async () => {
    const step = 30_000;
    const t0 = Math.floor(Date.now() / step) * step + 1_000;
    fixtureStore.setState({ telemetry: fixtureTelemetry({ receivedAt: t0 }) });
    const spy = jest.spyOn(Card, 'VehicleCard');
    try {
      await home();
      const first = spy.mock.calls.length;
      expect(first).toBeGreaterThan(0);
      for (let i = 1; i <= 10; i++) {
        // 2 Hz, 5 s in all: the same step.
        // eslint-disable-next-line no-await-in-loop
        await act(async () => { fixtureStore.setState({ telemetry: fixtureTelemetry({ volts: 12.6 + i / 100, receivedAt: t0 + i * 500 }) }); });
      }
      await settle();
      expect(spy.mock.calls.length).toBe(first);
      await act(async () => { fixtureStore.setState({ telemetry: fixtureTelemetry({ receivedAt: t0 + step }) }); });
      await settle();
      expect(spy.mock.calls.length).toBeGreaterThan(first);
    } finally {
      spy.mockRestore();
    }
  });
});

/* ------------------------------------------------------------------ 2. the engine start */

describe('the engine start: no recording jargon in the default iPad view', () => {
  const BEFORE_SEQ = 61;
  beforeAll(async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    resetFixture();
    await seedDatabase(DB);
    // A whole record whose lowest point came 14 ms before the trigger (the pre-trigger history holds it).
    await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, [
      { ...FIXTURE_CRANKS[1], seq: BEFORE_SEQ, epochS: NOW_S() - 2 * 86400, tVminMs: -14, tIpeakMs: -6 },
    ] as any);
  }, 180_000);
  afterAll(() => { jest.useRealTimers(); });

  async function start(seq: number): Promise<ReactTestRenderer> {
    require('expo-router').__params.current = { id: `${FIX.deviceId}:${seq}` };
    fixtureStore.setState({ transport: null });
    const C = require('../src/app/crank/[id]').default;
    await act(async () => { tree = TestRenderer.create(<C />); });
    await settle();
    return tree!;
  }

  it('at 1032 pt: "What happened, and when" is open without the three recording rows; they are under "How this was measured"', async () => {
    await withWindow(1032, 1376, async () => {
      const r = await start(2);
      expect(vehicleToggle(r, 'crank-timing-toggle').props.accessibilityState.expanded).toBe(true);
      expect(vehicleToggle(r, 'crank-measured-toggle').props.accessibilityState.expanded).toBe(false);
      const closed = flat(r);
      // The section is open (its rows are there), so their absence below is not vacuous.
      expect(closed).toContain('Voltage bottomed out');
      expect(closed).toContain('Engine caught');
      for (const s of ['Total recorded', 'Raw samples', 'Trace resolution', 'ms/point']) expect([s, closed.includes(s)]).toEqual([s, false]);
      await act(async () => { vehicleToggle(r, 'crank-measured-toggle').props.onPress(); });
      await settle();
      const opened = flat(r);
      expect(opened).toContain('R = ΔV / ΔI');
      expect(opened).toContain('Total recorded 900 ms');
      expect(opened).toContain('Raw samples 3500');
      expect(opened).toContain('Trace resolution 0.256 ms/point, 10 ms before the trigger');
      // Inside "How this was measured": after its formula, before the Voltage section.
      expect(opened.indexOf('R = ΔV / ΔI')).toBeLessThan(opened.indexOf('Raw samples'));
      expect(opened.indexOf('Raw samples')).toBeLessThan(opened.indexOf('Rest, before'));
    });
  });

  it('a lowest point before the trigger is explained in plain words, beside its time', async () => {
    await withWindow(1032, 1376, async () => {
      const r = await start(BEFORE_SEQ);
      const text = flat(r);
      expect(text).toContain('Voltage bottomed out -14 ms');
      expect(hostText(r, 'crank-before-trigger')).toBe(
        'The lowest point came 14 ms before the monitor recognised the start. It always keeps the moments just before, so the dip is still on the record.',
      );
      expect(text).not.toContain('rolling history');
      expect(text).not.toContain('recorder triggered');
    });
  });

  it('a start with its lowest point after the trigger tells no such story', async () => {
    await withWindow(1032, 1376, async () => {
      const r = await start(2);
      expect(flat(r)).toContain('Voltage bottomed out 12 ms');
      expect(r.root.findAll((n) => n.props?.testID === 'crank-before-trigger')).toHaveLength(0);
    });
  });
});
