/**
 * Chris, 2026-12-03, answering "Should a good health figure turn grey when the data is over a day old? Today it stays
 * green under a grey 'No recent readings' status": "Nothing should turn grey after day old".
 *
 * So age changes the WORDS, never the COLOUR. A healthy battery whose newest data is two days old keeps the good shade
 * on My Vehicles: the status headline and its glyph are goodText, not unknownText. The words still say the data is old
 * ("No recent readings", "Last data 2 days ago. Health was good then.", the clock glyph), and the figures, the pill and
 * the edge bar are what they were. The rule itself is pinned in batteryStatus.test.ts (R13, R13b and the honesty
 * properties); the vehicle screen's R13b shade in e46VehicleHonesty.test.tsx.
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

import * as SE from '../src/domain/sohEstimation';
import { fleetCardModel } from '../src/ui/fleet/VehicleCard';
import { healthColor, healthLabel, lightTheme } from '../src/ui/theme';
import { FIX, fixtureStore, resetFixture } from '../test-utils/storeFixture';
import type { VehicleSummary } from '../src/state/store';

const NOW_S = () => Math.floor(Date.now() / 1000);

function textOf(node: any): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
const flat = (r: ReactTestRenderer) => textOf(r.toJSON()).replace(/\s+/g, ' ');
const host = (r: ReactTestRenderer, id: string) => r.root.findAll((n) => n.props?.testID === id && typeof n.type === 'string')[0];
const colorOf = (node: any): string | undefined => [].concat(node?.props?.style).map((s: any) => s?.color).filter(Boolean).pop();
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

/** computeSoh over ten rested starts at linear health 0.97 (e46QaFixesD's goodSoh), as Good / Estimated. */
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

/** Good health; the newest stored reading two days old. */
function staleCar(): Partial<VehicleSummary> {
  const nowS = NOW_S();
  return {
    soh: goodSoh(nowS - 86400), sohProvisional: null,
    lastSample: { epoch_s: nowS - 2 * 86400, volts: 12.62, amps: -0.03, temp_c: 18, soc: null } as any,
  };
}

describe('nothing turns grey because the data is old (Chris, 2026-12-03)', () => {
  beforeEach(() => { resetFixture(); });

  it('the fleet card model: R13 in the good tone, with the clock glyph and the past tense', () => {
    const s = { ...(fixtureStore.getState().fleet[0] as VehicleSummary), ...staleCar() } as VehicleSummary;
    expect(healthLabel(s.soh!.q)).toBe('Good');
    const m = fleetCardModel(lightTheme, s, { nowS: NOW_S(), alerts: [], alertsCheckedAtS: null });
    expect(m.status).toMatchObject({ rule: 'R13', tone: 'good', glyph: 'clock', headline: 'No recent readings' });
    expect(m.status.detail).toBe('Last data 2 days ago. Health was good then.');
    expect(m.updatedText).toBe('Updated 2 days ago');
    // The pill and the edge bar judge the health, as before: green.
    expect(m.verdictColor).toBe(healthColor(lightTheme, s.soh!.q));
    expect(m.verdictColor).toBe(lightTheme.good);
  });

  it('My Vehicles: the status headline and its glyph are goodText, never unknownText; the words still say it is old', async () => {
    fixtureStore.setState({ activeDeviceId: null, connection: { phase: 'idle' } as any });
    const base = fixtureStore.getState().fleet[0] as VehicleSummary;
    fixtureStore.setState({ fleet: [{ ...base, ...staleCar() }] });
    const F = require('../src/app/(tabs)/index').default;
    await act(async () => { tree = TestRenderer.create(React.createElement(F)); });
    await settle();
    const r = tree!;

    const headline = host(r, 'fleet-card-status-headline');
    expect(textOf(headline.props.children).trim()).toBe('No recent readings');
    expect(colorOf(headline)).toBe(lightTheme.goodText);
    expect(colorOf(headline)).not.toBe(lightTheme.unknownText);

    const glyph = r.root.findAll((n) => n.props?.testID === 'fleet-card-status-glyph' && n.props?.color != null)[0];
    expect(glyph.props.name).toBe('clock');
    expect(glyph.props.color).toBe(lightTheme.goodText);

    expect(flat(r)).toContain('Last data 2 days ago. Health was good then.');
    expect(flat(r)).toContain('Updated 2 days ago');
    // The edge bar is the health verdict's fill, as before.
    expect(colorOf({ props: { style: [].concat(host(r, 'fleet-card-edge').props.style).map((x: any) => ({ color: x?.backgroundColor })) } }))
      .toBe(lightTheme.good);
  });
});
