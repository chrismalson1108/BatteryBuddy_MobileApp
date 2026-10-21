/**
 * B4.4 (amendment C6): store.ts runAlertPass builds the qualified inputs and runs the pass plan - checked
 * through the REAL store over the REAL database (test-utils/storeHarness), so a wiring that drops an
 * input (the open sensor annotation, the post-crank rows, the superseding plan) fails here, not only in
 * the pure tests. Synthetic rows.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { CFlag } from '../src/device/contract';

let h: StoreHarness;
beforeEach(() => { h = loadStore(); });
afterEach(async () => { await h.dispose(); });

const DEV = 'b44dev000001';

async function pairedVehicle(): Promise<string> {
  const vid = await h.DB.createVehicle({ name: 'Car' });
  await h.DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1', hardware: 'V2' });
  return vid;
}
const openKinds = async (vid: string) => (await h.DB.listOpenAlertKinds(vid)).sort();

describe('runAlertPass wiring (B4.4)', () => {
  test('temp_sensor_fault: raised while a TEMP_ABSENT annotation is open, with the V2.8 sentence; resolved when it closes', async () => {
    const vid = await pairedVehicle();
    const now = Math.floor(Date.now() / 1000);
    const ann = {
      id: `${DEV}:TEMP_ABSENT:${now - 7200}`, device_id: DEV, kind: 'TEMP_ABSENT' as const, from_s: now - 7200, to_s: null,
      source: 'detector' as const, detector: 'detectAbsent', detector_version: 1, params: null, note: null, retracted_at: null,
      created_at: now, updated_at: now,
    };
    await h.DB.upsertAnnotation(ann);
    await h.useApp.getState().refreshFleet();
    await h.store.runAlertPass();
    expect(await openKinds(vid)).toContain('temp_sensor_fault');
    const row = (await h.DB.listAlerts(false)).find((a) => a.kind === 'temp_sensor_fault')!;
    expect(row.severity).toBe('warn');
    expect(row.body).toMatch(/^The monitor's temperature sensor has not produced a reading since \d{4}-\d\d-\d\d \d\d:\d\d UTC\. Health and resting-charge figures that need temperature are paused\. If this is a V2\.8 board, its temperature sensor may not be fitted\.$/);
    // The detector closes it: the next pass resolves the alert.
    await h.DB.upsertAnnotation({ ...ann, to_s: now - 60, updated_at: now + 1 });
    await h.store.runAlertPass();
    expect(await openKinds(vid)).not.toContain('temp_sensor_fault');
  });

  test('no_start: the store passes the log after the crank, so the D19 sentence appears and the alert stays critical', async () => {
    const vid = await pairedVehicle();
    const now = Math.floor(Date.now() / 1000);
    const t0 = now - 600;
    await h.DB.insertCranks(DEV, null, [{
      seq: 7, uptimeMs: 1, epochS: t0, vRest: 12.5, vMin: 7.5, iPeak: -300, durationMs: 1500, rInt: 0.006, ccaEst: 400, tempC: 25,
      sampleCount: 4000, bucketMs: 0.256, vMax: 12.6, iMax: 1, iAtVmin: -300, tVminMs: 0, tIpeakMs: 0, tRecoverMs: 500, tCatchMs: null,
      prePoints: 900, flags: CFlag.TEMP_VALID | CFlag.NO_START,
    }]);
    await h.DB.insertSamples(DEV, [
      { epochS: t0 + 10, volts: 12.3, amps: -2, tempC: 25, soc: null },
      { epochS: t0 + 40, volts: 13.6, amps: 1, tempC: 25, soc: null },
    ]);
    await h.useApp.getState().refreshFleet();
    await h.store.runAlertPass();
    const row = (await h.DB.listAlerts(false)).find((a) => a.kind === 'no_start');
    expect(row?.severity).toBe('critical');
    expect(row?.body).toContain('the voltage shows the engine running 40 s later; this vehicle may delay charging after a start.');
    expect(await openKinds(vid)).toContain('no_start');
  });

  test('review round 1: an unreadable open list still raises the candidates, and resolves nothing that pass', async () => {
    const vid = await pairedVehicle();
    const now = Math.floor(Date.now() / 1000);
    // An alert that no longer fires: a normal pass resolves it.
    await h.DB.raiseAlert({ vehicle_id: vid, device_id: DEV, kind: 'battery_age', severity: 'info', title: 't', body: 'b' });
    await h.DB.upsertAnnotation({
      id: `${DEV}:TEMP_ABSENT:${now - 7200}`, device_id: DEV, kind: 'TEMP_ABSENT', from_s: now - 7200, to_s: null,
      source: 'detector', detector: 'detectAbsent', detector_version: 1, params: null, note: null, retracted_at: null, created_at: now, updated_at: now,
    });
    await h.useApp.getState().refreshFleet();
    const spy = jest.spyOn(h.DB, 'listOpenAlertKinds').mockRejectedValueOnce(new Error('db busy'));
    await h.store.runAlertPass();
    spy.mockRestore();
    // Raised although the open list could not be read (batch-1 raised before it read anything back) ...
    expect(await openKinds(vid)).toEqual(['battery_age', 'temp_sensor_fault']);
    // ... and the next good pass resolves what no longer fires.
    await h.store.runAlertPass();
    expect(await openKinds(vid)).toEqual(['temp_sensor_fault']);
  });

  test('review round 1: an unreadable annotation table holds an open temp_sensor_fault (no resolve, no second raise)', async () => {
    const vid = await pairedVehicle();
    const now = Math.floor(Date.now() / 1000);
    await h.DB.upsertAnnotation({
      id: `${DEV}:TEMP_FROZEN:${now - 7200}`, device_id: DEV, kind: 'TEMP_FROZEN', from_s: now - 7200, to_s: null,
      source: 'detector', detector: 'detectFrozen', detector_version: 1, params: null, note: null, retracted_at: null, created_at: now, updated_at: now,
    });
    await h.useApp.getState().refreshFleet();
    await h.store.runAlertPass();
    const first = (await h.DB.listAlerts(false)).find((a) => a.kind === 'temp_sensor_fault')!;
    expect(first).toBeTruthy();
    const spy = jest.spyOn(h.DB, 'listAnnotations').mockRejectedValue(new Error('db busy'));
    await h.store.runAlertPass();
    spy.mockRestore();
    const after = (await h.DB.listAlerts(false)).filter((a) => a.kind === 'temp_sensor_fault');
    expect(after.map((a) => a.id)).toEqual([first.id]);
    expect(after[0].resolved_at).toBeNull();
  });

  test('D51 (B3.2 hand-off): an unanchored saved state and a 5 h rest at a low voltage - the store passes today\'s seed and the soc alert raises', async () => {
    const vid = await pairedVehicle();
    const now = Math.floor(Date.now() / 1000);
    // A drive that ended 5.5 h ago, then a quiet rest at 12.05 V (about 25 % flooded at 25 °C).
    // A working sensor (1-LSB steps), so no frozen run refuses the reading's temperature.
    const rows: { epochS: number; volts: number; amps: number; tempC: number; soc: null }[] = [];
    let k = 0;
    for (let t = now - 6 * 3600; t < now - 5.5 * 3600; t += 60) rows.push({ epochS: t, volts: 14.1, amps: 20, tempC: 25 + [0, 0.0625, 0, -0.0625][k++ % 4], soc: null });
    for (let t = now - 5.5 * 3600 + 60; t <= now - 60; t += 60) rows.push({ epochS: Math.round(t), volts: 12.05, amps: -0.02, tempC: 25 + [0, 0.0625, 0, -0.0625][k++ % 4], soc: null });
    await h.DB.insertSamples(DEV, rows);
    // The phone's live state never anchored (a fresh connect that found no stored row to seed from).
    const est = require('../src/domain/estimation');
    await h.DB.saveSocState(DEV, est.initialSocState());
    await h.useApp.getState().refreshFleet();
    const f = h.useApp.getState().fleet.find((x: { vehicle: { id: string } }) => x.vehicle.id === vid)!;
    expect(f.socState?.anchored).not.toBe(true);
    expect(f.legacySeed?.anchored).toBe(true);
    expect(f.legacySeed!.soc).toBeLessThan(0.35);
    await h.store.runAlertPass();
    expect(await openKinds(vid)).toContain('soc_critical');
    const row = (await h.DB.listAlerts(false)).find((a) => a.kind === 'soc_critical')!;
    // Today's seed raised it (no figure published from it); the card's own figure is quoted as the app shows it.
    expect((row.body ?? '').startsWith('The newest reading taken after 4 hours or more parked puts the charge below 35 % (a single reading, not a measured figure)')).toBe(true);
  });
});
