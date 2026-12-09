/**
 * B4.4: the alert kinds and bodies it introduces, actually rendered on the Alerts tab (a green suite cannot
 * catch a screen nobody opened). The screen renders every alert generically (title, body, severity pill);
 * these pin that the new kind (temp_sensor_fault) and the new bodies - a soc alert raised by the band rule
 * with its range and tier, a soc alert raised by the count's ceiling, the health threshold body - come through
 * whole (the parked-band drain went with E52). Synthetic rows, not data.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

// The first require of a route Babel-transforms the screen tree (several seconds cold): see screens.smoke.
jest.setTimeout(60_000);

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('expo-router', () => {
  const R = require('react');
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return { useRouter: () => router, useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]) };
});

import * as DB from '../src/db';
import { evaluateAlerts, type AlertContext } from '../src/domain/alerts';
import { resetFixture } from '../test-utils/storeFixture';
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';

const NOW = 1_800_000_000;
const ctx = (over: Partial<AlertContext>): AlertContext => ({
  vehicleName: 'Truck', telemetry: null, socState: null, soh: null, recentCranks: [], installedAt: null, lastSeenAt: null, now: NOW, ...over,
});

/** The candidates the rules produce, as alert rows the screen lists. */
function rowsFrom(contexts: AlertContext[]): DB.AlertRow[] {
  return contexts.flatMap((c) => evaluateAlerts(c)).map((a, i) => ({
    id: `a${i}`, vehicle_id: null, device_id: 'dev', kind: a.kind, severity: a.severity, title: a.title, body: a.body,
    created_at: NOW, acknowledged_at: null, snoozed_until: null, notified_at: null, resolved_at: null,
  } as unknown as DB.AlertRow));
}

async function settle() {
  for (let i = 0; i < 6; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}
const texts = (r: ReactTestRenderer) => r.root.findAll((n) => typeof n.props?.children === 'string').map((n) => n.props.children as string);

describe('Alerts tab with the B4.4 alerts (rendered)', () => {
  beforeEach(() => resetFixture());
  afterEach(() => jest.restoreAllMocks());

  test('temp_sensor_fault, a band-rule and a ceiling soc alert and the threshold health alert all render whole (E52: no parked-band drain)', async () => {
    const rows = rowsFrom([
      ctx({ tempSensorFault: { kind: 'TEMP_ABSENT', fromS: 1792321957 }, hardware: null }),
      ctx({ charge: { quantity: 'charge_pct', value: 30, lo: 5, hi: 40, tier: 'rough', caps: [], terms: [], reason: '', unlocks: [] } }),
      ctx({ vehicleName: 'Falcon', chargeCeiling: { hiPct: 33 } }),
      // E52: a parked band 'high' raised parasitic_drain here ("200 mA ± 62 mA averaged over the park"); it raises nothing now.
      ctx({ parked: { kind: 'assessed', band: 'high', drawA: 0.2, bandA: 0.062, detail: '', net: true, charging: false, quiescentS: 36000, caps: [], tempInvalidFraction: 0, excludedBy: [] } }),
      ctx({ soh: {
        soh: 0.66, band: 'threshold', confidence: 0.9, precisionLo: 0.64, precisionHi: 0.68, caption: null, estimatedCca: 400,
        q: { quantity: 'health_pct', value: 66, lo: 55, hi: 77, tier: 'estimated', caps: [], terms: [], reason: '', unlocks: [] },
        legacy: { soh: null, band: 'unknown', confidence: 0, n: 0 },
      } as never }),
    ]);
    expect(rows.map((r) => r.kind)).toEqual(['temp_sensor_fault', 'soc_low', 'soc_critical', 'soh_replace']);
    jest.spyOn(DB, 'listAlerts').mockResolvedValue(rows);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Screen = require('../src/app/(tabs)/alerts').default;
    let r!: ReactTestRenderer;
    await act(async () => { r = TestRenderer.create(<Screen />); });
    await settle();
    // E46 (spec A.8.7): each title and body sits under its card's Details, closed for every kind, and these rows (no
    // vehicle) under the closed "Other vehicles" group: read on the opened screen.
    await openVehicleDisclosures(r);
    await settle();
    const all = texts(r);
    for (const row of rows) {
      expect(all).toContain(row.title);
      expect(all).toContain(row.body);
    }
    expect(all).toContain('Truck: the monitor\'s temperature sensor is not working');
    expect(all.some((t) => t.includes('If this is a V2.8 board, its temperature sensor may not be fitted.'))).toBe(true);
    expect(all).toContain('Charge is ≈30% (5–40%, Rough). A longer drive or a charger would bring it back up.');
    expect(all.some((t) => t.startsWith('The charge count is too uncertain to show a figure, but the whole of its range is below 35 %.'))).toBe(true);
    expect(all.some((t) => t.includes('averaged over the park'))).toBe(false);
    expect(all).toContain('Truck: battery is at the replace threshold');
    // Severity pills: warn and critical both shown, in words (E46 spec A.9 row 47: "critical" / "warn" became
    // "Needs attention" / "Check soon"; the raw severity is never a pill).
    expect(all).toContain('Needs attention');
    expect(all).toContain('Check soon');
    expect(all).not.toContain('critical');
    expect(all).not.toContain('warn');
    act(() => r.unmount());
  });

  test('round 2: a legacy-only health alert with no number, and a ceiling raise beside a disagreeing voltage figure, render whole', async () => {
    const rows = rowsFrom([
      ctx({ soh: {
        soh: Number.NaN, band: 'unknown', confidence: 0, precisionLo: null, precisionHi: null, caption: null, estimatedCca: null, q: null,
        // E8 (firmware 0.40.0): the 0.6 ratio as linear health, 0.33 (under the 46 % replace line).
        legacy: { soh: 0.33, band: 'replace', confidence: 0.9, n: 10, ratingAssumed: true },
      } as never }),
      ctx({ vehicleName: 'Falcon', chargeCeiling: { hiPct: 40 }, charge: { quantity: 'charge_pct', value: 80, lo: 65, hi: 95, tier: 'rough', caps: [], terms: [], reason: '', unlocks: [] } }),
    ]);
    expect(rows.map((r) => r.kind)).toEqual(['soh_replace', 'soc_low']);
    jest.spyOn(DB, 'listAlerts').mockResolvedValue(rows);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Screen = require('../src/app/(tabs)/alerts').default;
    let r!: ReactTestRenderer;
    await act(async () => { r = TestRenderer.create(<Screen />); });
    await settle();
    // E46 (spec A.8.7): each title and body sits under its card's Details, closed for every kind, and these rows (no
    // vehicle) under the closed "Other vehicles" group: read on the opened screen.
    await openVehicleDisclosures(r);
    await settle();
    const all = texts(r);
    for (const row of rows) {
      expect(all).toContain(row.title);
      expect(all).toContain(row.body);
    }
    const soh = all.find((t) => t.startsWith('The newest measurement-grade starts, rested or not, put the battery\'s health below the replace line (46 %)'));
    expect(soh).toBeDefined();
    expect(soh).not.toMatch(/33 %|Health about/);
    expect(soh).toContain('graded against an assumed 600 CCA');
    expect(all.some((t) => t.includes('comes from a voltage reading, not the count, and disagrees with it; this alert follows the count.'))).toBe(true);
    act(() => r.unmount());
  });
});
