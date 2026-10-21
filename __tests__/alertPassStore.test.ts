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
});
