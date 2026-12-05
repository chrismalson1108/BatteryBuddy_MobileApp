/**
 * OPEN_WORK E46 (E, review): the Alerts tab's open view is the list the badge and the home banner count
 * (domain/openAlerts) - vehicles still in the fleet, one card per vehicle and kind, the most severe standing for it.
 * It listed every open row raw, so a warn on an archived vehicle (which no alert pass judges again) sat on the tab with
 * no badge pointing at it, labelled "Unknown vehicle". Rendered, through the real SQLite repository. Synthetic rows.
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
import { FIX, fixtureStore, resetFixture, seedDatabase } from '../test-utils/storeFixture';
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

describe('Alerts tab: the open view agrees with the badge', () => {
  beforeEach(() => resetFixture());

  test('archived vehicle hidden (listed under "Show acknowledged too", by name); a duplicate is one card, acknowledged together', async () => {
    await seedDatabase(DB);
    const old = await DB.createVehicle({ name: 'Bat test', created_at: 1_794_960_474 });
    await DB.archiveVehicle(old);
    const base = { device_id: FIX.deviceId, body: null };
    // The same condition raised twice (two phones), critical first and a newer warn; and an archived vehicle's warn.
    const crit = await DB.raiseAlert({ ...base, vehicle_id: FIX.vehicleId, kind: 'alternator_fault', severity: 'critical', title: 'Charging: critical' });
    // raiseAlert refuses a second open row of a kind (one phone never holds two), so the pulled one is upserted as sync does.
    await DB.upsertCloudAlert({
      id: 'from-other-phone', vehicle_id: FIX.vehicleId, device_id: FIX.deviceId, kind: 'alternator_fault', severity: 'warn',
      title: 'Charging: warn', body: null, created_at: Math.floor(Date.now() / 1000) + 60, acknowledged_at: null,
      snoozed_until: null, notified_at: null, resolved_at: null,
    } as DB.AlertRow);
    await DB.raiseAlert({ ...base, vehicle_id: old, kind: 'temperature_extreme', severity: 'warn', title: 'Bat test: engine bay hot' });
    expect(crit).toBeTruthy();

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Screen = require('../src/app/(tabs)/alerts').default;
    let r!: ReactTestRenderer;
    await act(async () => { r = TestRenderer.create(<Screen />); });
    await settle();
    await openVehicleDisclosures(r);
    let all = texts(r);
    expect(all).toContain('Charging: critical');
    expect(all).not.toContain('Charging: warn');
    expect(all).not.toContain('Bat test: engine bay hot');
    expect(all.some((t) => t.startsWith('2 more open alerts are not shown'))).toBe(true);

    // Got it on the one card acknowledges both rows of the condition: the warn does not come up in its place.
    await press(r, 'Got it');
    all = texts(r);
    expect(all).not.toContain('Charging: critical');
    expect(all).not.toContain('Charging: warn');
    const open = await DB.listAlerts(false);
    expect(open.filter((a) => a.kind === 'alternator_fault')).toEqual([]);

    // The archived vehicle's alert is still reachable, with its own name.
    // E46 (spec A.8.7): "Show acknowledged too" is "Show alerts you've dismissed", the same toggle.
    expect(r.root.findAll((n) => n.props?.label === 'Show acknowledged too')).toHaveLength(0);
    await press(r, 'Show alerts you\'ve dismissed');
    all = texts(r);
    expect(all).toContain('Bat test: engine bay hot');
    expect(all.some((t) => t.startsWith('Bat test (archived)'))).toBe(true);
    expect(all.some((t) => t.startsWith('Unknown vehicle'))).toBe(false);
    // E46 (spec A.8.7): the placeholder is now "No vehicle" (alerts.tsx), so the old check above can no longer fail on
    // its own. Every row here has a vehicle, so an archived vehicle's alert must not fall back to it.
    expect(all).not.toContain('No vehicle');
    act(() => r.unmount());
    expect(fixtureStore.getState().refreshFleet).toHaveBeenCalled();
  });
});
