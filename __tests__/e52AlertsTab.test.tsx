/**
 * E52 (Chris, 2026-12-05): the Alerts tab never lists a parasitic_drain row - open, or dismissed under "Show alerts
 * you've dismissed" - because it rested on a parked current the monitor cannot measure (alertKinds.ts
 * RETIRED_ALERT_KINDS). Rendered, through the real SQLite repository. Synthetic rows.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(60_000);

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('expo-router', () => {
  const R = require('react');
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return { useRouter: () => router, useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]) };
});

import * as DB from '../src/db';
import { FIX, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';

async function settle() {
  for (let i = 0; i < 6; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}
// A Caption with interpolations has an array of children: joined, so "name · date" reads as one line.
const texts = (r: ReactTestRenderer) => r.root.findAll((n) => typeof n.props?.children === 'string'
  || (Array.isArray(n.props?.children) && n.props.children.every((c: unknown) => typeof c === 'string' || typeof c === 'number')))
  .map((n) => (Array.isArray(n.props.children) ? n.props.children.join('') : n.props.children as string));
const press = async (r: ReactTestRenderer, label: string, nth = 0) => {
  const b = r.root.findAll((n) => n.props?.label === label && typeof n.props?.onPress === 'function')[nth];
  await act(async () => { b.props.onPress(); });
  await settle();
  // E46 (spec A.8.7): an alert's domain title is the first line of its Details, closed for every kind, and rows
  // outside the fleet sit under the closed "Other vehicles": every read below is of the opened screen.
  await openVehicleDisclosures(r);
};

describe('Alerts tab: a retired kind is listed nowhere', () => {
  beforeEach(() => resetFixture());
  test('E52: a parasitic_drain row (open or dismissed) is listed in neither view, and counts as nothing not shown', async () => {
    await seedDatabase(DB);
    const at = Math.floor(Date.now() / 1000);
    const drain = (id: string, acknowledged_at: number | null) => DB.upsertCloudAlert({
      id, vehicle_id: FIX.vehicleId, device_id: FIX.deviceId, kind: 'parasitic_drain', severity: 'critical',
      title: `Drain ${id}: something is draining the battery`, body: '200 mA with everything off. Normal is under 50 mA.',
      created_at: at - 60, acknowledged_at, snoozed_until: null, notified_at: null, resolved_at: null,
    } as DB.AlertRow);
    await drain('open-drain', null);
    await drain('dismissed-drain', at - 30);
    await DB.raiseAlert({ device_id: FIX.deviceId, body: null, vehicle_id: FIX.vehicleId, kind: 'soc_low', severity: 'warn', title: 'Charge: low' });
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Screen = require('../src/app/(tabs)/alerts').default;
    let r!: ReactTestRenderer;
    await act(async () => { r = TestRenderer.create(<Screen />); });
    await settle();
    await openVehicleDisclosures(r);
    let all = texts(r);
    expect(all).toContain('Charge: low');
    expect(all.some((x) => x.includes('draining the battery') || x.includes('with everything off'))).toBe(false);
    expect(all.some((x) => x.includes('not shown'))).toBe(false);
    await press(r, 'Show alerts you\'ve dismissed');
    all = texts(r);
    expect(all).toContain('Charge: low');
    expect(all.some((x) => x.includes('draining the battery') || x.includes('with everything off'))).toBe(false);
    act(() => r.unmount());
  });
});
