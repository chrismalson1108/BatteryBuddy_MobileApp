/**
 * The firmware screen refuses a release with no USABLE checksum - null or 0.
 *
 * ⚠️ THE SCREEN TESTED `crc32 == null` ONLY (fw:FW-11, app half). A published
 * 0 is the same hole from the other side: firmware before 0.28 reads an
 * expected CRC of 0 as "do not verify", so a release row with crc32 = 0 put an
 * "Install update" button over a transfer whose integrity check was off.
 * hasVerifiableCrc() in src/lib/firmwareUpdate.ts is the one test for both,
 * and this renders the screen to prove it is the one the button obeys.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/supabase', () => ({ supabase: () => null, isCloudConfigured: () => false }));
jest.mock('../src/lib/firmwareUpdate', () => ({
  ...jest.requireActual('../src/lib/firmwareUpdate'),
  checkForUpdate: jest.fn(),
  downloadFirmware: jest.fn(async () => { throw new Error('must not download'); }),
}));
jest.mock('expo-router', () => {
  const params = { current: {} as Record<string, string> };
  return {
    __params: params,
    useLocalSearchParams: () => params.current,
    useNavigation: () => ({ setOptions: () => {} }),
  };
});

import * as DB from '../src/db';
import { checkForUpdate, type FirmwareRelease } from '../src/lib/firmwareUpdate';
import { FIX, resetFixture, seedDatabase } from '../test-utils/storeFixture';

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

const release = (crc32: number | null): FirmwareRelease => ({
  version: '0.28.0', version_code: 0x001c00, bin_path: 'stable/0.28.0.bin', size_bytes: 1_356_144,
  sha256: 'ab'.repeat(32), crc32, notes: null, published_at: '2026-10-01T20:22:00Z',
});

let tree: ReactTestRenderer | null = null;

async function renderWith(crc32: number | null): Promise<string> {
  (checkForUpdate as jest.Mock).mockResolvedValue({ state: 'available', installed: FIX.firmware, latest: release(crc32) });
  require('expo-router').__params.current = { deviceId: FIX.deviceId };
  const F = require('../src/app/firmware').default;
  await act(async () => { tree = TestRenderer.create(<F />); });
  await settle();
  return textOf(tree!.toJSON());
}

beforeAll(async () => {
  require('../src/app/firmware');
  resetFixture();
  await seedDatabase(DB);
}, 60_000);

beforeEach(() => { resetFixture(); });

afterEach(async () => {
  if (tree) { const t = tree; tree = null; await act(async () => { t.unmount(); }); }
});

describe('firmware screen: a release must carry a usable CRC', () => {
  test('crc32 = 0 is refused like a missing one, with no Install button', async () => {
    const text = await renderWith(0);
    expect(text).toContain('without a usable checksum');
    expect(text).not.toContain('Install update');
  });

  test('crc32 = null is refused', async () => {
    const text = await renderWith(null);
    expect(text).toContain('without a usable checksum');
    expect(text).not.toContain('Install update');
  });

  test('control: a real CRC offers the install', async () => {
    const text = await renderWith(0x5a17c0de);
    expect(text).toContain('Install update');
    expect(text).not.toContain('without a usable checksum');
  });
});
