/**
 * E46 P6 copy (spec A.8.12, A.9 rows 59 and 60), rendered:
 *   - the rests list's source pills say "From monitor" / "Rebuilt" / "From phone", never the bare "Board" / "Phone";
 *   - the firmware screen's build command ("git pull && pio run -t upload") shows only in a development build or with
 *     Developer Mode unlocked; the sentence that it needs one USB flash stays for everyone.
 * (Row 60, the WiFi screen's "Networks the monitor can see", is pinned in wifiScreens.test.tsx.)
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
jest.mock('../src/lib/firmwareUpdate', () => ({
  ...jest.requireActual('../src/lib/firmwareUpdate'),
  checkForUpdate: jest.fn(),
  downloadFirmware: jest.fn(async () => { throw new Error('must not download in a render test'); }),
}));
jest.mock('expo-router', () => {
  const R = require('react');
  const params: { current: Record<string, string> } = { current: {} };
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    __params: params,
    __router: router,
    useLocalSearchParams: () => params.current,
    useRouter: () => router,
    useNavigation: () => ({ setOptions: () => {} }),
    useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]),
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
import { Pill } from '../src/ui/components';
import { checkForUpdate, type FirmwareRelease } from '../src/lib/firmwareUpdate';
import { resetDevMode, tapForDevMode, DEV_UNLOCK_TAPS } from '../src/state/devMode';
import { FIX, fixtureStore, fixtureTransport, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { fakeRawState } from '../test-utils/fakeTransport';

const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}

async function settle() {
  for (let i = 0; i < 8; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}

const mounted = new Set<ReactTestRenderer>();
async function unmountAll() {
  for (const r of [...mounted]) {
    mounted.delete(r);
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { r.unmount(); });
  }
}
async function render(route: string): Promise<{ tree: ReactTestRenderer; text: string }> {
  await unmountAll();
  const S = require(route).default;
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(<S />); });
  mounted.add(tree!);
  await settle();
  return { tree: tree!, text: textOf(tree!.toJSON()).replace(/\s+/g, ' ') };
}

/** A drive, then `hours` parked; with `board`, the board's own 65-minute reading as a sync records it. */
async function seedRest(t0: number, hours: number, board: boolean): Promise<number> {
  const rows: { epochS: number; volts: number; amps: number; tempC: number | null; soc: number | null }[] = [];
  for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: t0 + s, volts: 14.1, amps: 18, tempC: 30, soc: null });
  const rest0 = t0 + 20 * 60 + 10;
  const v = (s: number) => 12.62 + 0.04 * Math.exp(-s / 900) - 0.002 * (s / 3600);
  for (let s = 0; s <= hours * 3600; s += s < 70 * 60 ? 10 : 60) {
    rows.push({ epochS: rest0 + s, volts: +v(s).toFixed(3), amps: -0.05, tempC: 28, soc: null });
  }
  await DB.insertSamples(FIX.deviceId, rows as any);
  if (board) {
    const mean = (a: number, b: number) => { let n = 0, sum = 0; for (let s = a * 60; s < b * 60; s += 10) { sum += v(s); n++; } return sum / n; };
    const v0 = mean(5, 25), v1 = mean(25, 45), v2 = mean(45, 65);
    const ext = (v0 * v2 - v1 * v1) / (v0 - 2 * v1 + v2);
    await DB.recordEstimatorState(FIX.deviceId, fakeRawState({
      lastOcvEpoch: rest0 + 3900, lastOcvVolts: ext, lastOcvTempC: 28, lastOcvRestedS: 3900,
      ocvMethod: 1 as any, ocvV0: v0, ocvV1: v1, ocvV2: v2, ocvExtrapolated: ext, reboots: 7,
    }), rest0 + 3900 + 120);
  }
  return rest0;
}

beforeAll(async () => {
  for (const m of ['../src/app/rests/[id]', '../src/app/firmware']) require(m);
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
  const now = Math.floor(Date.now() / 1000);
  await seedRest(now - 6 * 86400, 5, true);   // the board's own reading
  await seedRest(now - 4 * 86400, 3, false);  // rebuilt from the log
}, 180_000);

beforeEach(() => { resetFixture(); setParams({}); resetDevMode(); });
afterEach(async () => { await unmountAll(); jest.clearAllTimers(); resetDevMode(); });
afterAll(() => { jest.useRealTimers(); });

describe('rests: where a reading came from, in words (copy row 59)', () => {
  test('"From monitor" and "Rebuilt"; never the bare "Board" or "Phone"', async () => {
    setParams({ id: FIX.vehicleId });
    const { tree } = await render('../src/app/rests/[id]');
    const labels = tree.root.findAllByType(Pill).map((p) => p.props.label as string);
    expect(labels).toContain('From monitor');
    expect(labels).toContain('Rebuilt');
    expect(labels).not.toContain('Board');
    expect(labels).not.toContain('Phone');
  });

  test('[source-text] the phone reading\'s pill is "From phone"', () => {
    // No fixture here yields a phone-side reading; the label is pinned in the source with its old one absent.
    const src = require('node:fs').readFileSync('src/app/rests/[id].tsx', 'utf8') as string;
    expect(src).toMatch(/fromPhone \? <Pill label="From phone"/);
    expect(src).not.toMatch(/label="Phone"/);
    expect(src).not.toMatch(/label="Board"/);
  });
});

describe('firmware: the build command is for developers (spec A.8.12)', () => {
  const release: FirmwareRelease = {
    version: '0.28.0', version_code: 0x001c00, bin_path: 'stable/0.28.0.bin', size_bytes: 1_356_144,
    sha256: 'ab'.repeat(32), crc32: 0x5a17c0de, notes: null, published_at: '2026-10-01T20:22:00Z',
  };
  /** A board whose firmware predates the OTA characteristic, with a newer release published. */
  async function renderTooOld(): Promise<string> {
    (checkForUpdate as jest.Mock).mockResolvedValue({ state: 'available', installed: FIX.firmware, latest: release });
    const t = fixtureTransport();
    t.supportsOta = async () => false;
    fixtureStore.setState({ transport: t });
    setParams({ deviceId: FIX.deviceId });
    const { text } = await render('../src/app/firmware');
    expect(text).toContain("This monitor's firmware is too old to update over the air.");
    return text;
  }
  const g = globalThis as { __DEV__?: boolean };
  let dev: boolean | undefined;
  beforeEach(() => { dev = g.__DEV__; });
  afterEach(() => { g.__DEV__ = dev; });

  test('a release build, Developer Mode locked: the USB sentence, no command', async () => {
    g.__DEV__ = false;
    const text = await renderTooOld();
    expect(text).toContain('Flash it once over USB and later updates can go wirelessly.');
    expect(text).not.toContain('git pull');
    expect(text).not.toContain('pio run');
  });

  test('a release build with Developer Mode unlocked: the command', async () => {
    g.__DEV__ = false;
    for (let i = 0; i < DEV_UNLOCK_TAPS; i++) tapForDevMode(1_000 + i * 100);
    const text = await renderTooOld();
    expect(text).toContain('Flash it once over USB and later updates can go wirelessly:');
    expect(text).toContain('git pull && pio run -t upload');
  });

  test('a development build: the command', async () => {
    g.__DEV__ = true;
    const text = await renderTooOld();
    expect(text).toContain('git pull && pio run -t upload');
  });
});
