/**
 * E52 (Chris, 2026-12-05: "The idle current draw should also be removed since we cannot measure that effectively"):
 * how an ALREADY-OPEN parasitic_drain row is handled, through the REAL store over the REAL database.
 *
 * The kind is retired (domain/alertKinds.ts RETIRED_ALERT_KINDS): no build raises it, so nothing would ever resolve a row
 * already open on a phone or pulled from the cloud. This build closes it on the vehicle's next alert pass
 * (resolveMissingAlerts' default covers retired kinds) and never shows it (state.alerts, the selectors, the Alerts
 * tab), while the database keeps the row so the sync carries the resolution and the export keeps the record.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { TFlag } from '../src/device/contract';
import { selectOpenAlerts } from '../src/domain/openAlerts';
import { EVALUATED_ALERT_KINDS, RETIRED_ALERT_KINDS, isRetiredAlertKind, withoutRetiredAlerts } from '../src/domain/alertKinds';

let h: StoreHarness;
beforeEach(() => { h = loadStore(); });
afterEach(async () => { await h.dispose(); });

const DEV = 'e52a0d000001';

/** An open parasitic_drain row as a pull from the cloud adopts it (upsertCloudAlert keeps its id). */
async function openDrainRow(vehicleId: string | null, id: string): Promise<void> {
  await h.DB.upsertCloudAlert({
    id, vehicle_id: vehicleId, device_id: DEV, kind: 'parasitic_drain', severity: 'critical',
    title: 'Car: something is draining the battery', body: '200 mA with everything off. Normal is under 50 mA.',
    created_at: Math.floor(Date.now() / 1000) - 3600, acknowledged_at: null, snoozed_until: null, notified_at: null, resolved_at: null,
  } as any);
}

async function pairedCar(): Promise<string> {
  const vid = await h.DB.createVehicle({ name: 'Car' });
  await h.DB.createBattery({ vehicle_id: vid, chemistry: 1, rated_cca: 600, rated_ah: 50,
    installed_at: Math.floor(Date.now() / 1000) - 86400 * 400, device_id: DEV } as any);
  await h.DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1', hardware: 'V2', firmware: '0.46.0', zeroed: 1 });
  return vid;
}

describe('E52: an already-open parasitic_drain is closed by the next pass and shown nowhere', () => {
  test('the kind is retired, not evaluated', () => {
    expect(RETIRED_ALERT_KINDS).toEqual(['parasitic_drain']);
    expect(EVALUATED_ALERT_KINDS as readonly string[]).not.toContain('parasitic_drain');
    expect(isRetiredAlertKind('parasitic_drain')).toBe(true);
    expect(isRetiredAlertKind('soc_low')).toBe(false);
  });

  test('runAlertPass resolves it (parked, settled, 200 mA out live: nothing holds it open); the row is kept, resolved', async () => {
    const vid = await pairedCar();
    await openDrainRow(vid, 'cloud-drain-1');
    expect(await h.DB.listOpenAlertKinds(vid)).toEqual(['parasitic_drain']);
    await h.useApp.getState().refreshFleet();
    // Hidden at once, before any pass: state.alerts never carries it.
    expect(h.useApp.getState().alerts.map((a: any) => a.kind)).not.toContain('parasitic_drain');
    const now = Math.floor(Date.now() / 1000);
    const live = require('../src/domain/estimation').initialSocState();
    h.useApp.setState({
      activeDeviceId: DEV, liveSoc: { ...live, count: { ...live.count, quietS: 7200 } },
      telemetry: { uptimeMs: 7_200_000, volts: 12.61, amps: -0.2, tempC: 20, soc: null, soh: null, netAh: -0.2, crankCount: 0, flags: TFlag.AT_REST, receivedAt: now * 1000 },
    } as any);
    await h.store.runAlertPass();
    expect(await h.DB.listOpenAlertKinds(vid)).not.toContain('parasitic_drain');
    // Kept in the database, resolved, so the next sync pushes resolved_at to the cloud row and the export records it.
    const row = (await h.DB.listAlerts(true)).find((a: any) => a.id === 'cloud-drain-1');
    expect(row?.resolved_at).toEqual(expect.any(Number));
    // A second pass raises no new one.
    await h.store.runAlertPass();
    expect((await h.DB.listAlerts(true)).filter((a: any) => a.kind === 'parasitic_drain')).toHaveLength(1);
  });

  test('a row the pass never judges (a vehicle with no monitor) stays in the database but is shown nowhere', async () => {
    const vid = await h.DB.createVehicle({ name: 'No monitor' });
    await openDrainRow(vid, 'cloud-drain-2');
    await h.useApp.getState().refreshFleet();
    await h.store.runAlertPass();
    expect(await h.DB.listOpenAlertKinds(vid)).toEqual(['parasitic_drain']);
    const s = h.useApp.getState();
    expect(s.alerts.map((a: any) => a.kind)).not.toContain('parasitic_drain');
    const raw = await h.DB.listAlerts(false);
    expect(raw.map((a: any) => a.kind)).toContain('parasitic_drain');
    expect(selectOpenAlerts(raw, s.fleet, { keepUnassigned: true }).map((a) => a.kind)).not.toContain('parasitic_drain');
    expect(withoutRetiredAlerts(await h.DB.listAlerts(true)).map((a) => a.kind)).not.toContain('parasitic_drain');
    const f = s.fleet.find((x: any) => x.vehicle.id === vid)!;
    expect(f.openAlerts ?? 0).toBe(0);
  });

  test('resolveMissingAlerts closes a retired kind by default, and an explicit evaluated list still scopes it (E46)', async () => {
    const vid = await h.DB.createVehicle({ name: 'Car' });
    await openDrainRow(vid, 'cloud-drain-3');
    expect(await h.DB.resolveMissingAlerts(vid, [], ['soc_low'])).toBe(0);
    expect(await h.DB.listOpenAlertKinds(vid)).toEqual(['parasitic_drain']);
    expect(await h.DB.resolveMissingAlerts(vid, [])).toBe(1);
    expect(await h.DB.listOpenAlertKinds(vid)).toEqual([]);
  });
});
