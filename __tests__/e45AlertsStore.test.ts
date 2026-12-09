/**
 * OPEN_WORK E45 (A4): the new alert inputs through the REAL store over the REAL database (test-utils/storeHarness),
 * so the wiring in store.ts runAlertPass / alertQualifiedInputs is exercised, not only the pure rules:
 *  - parasitic_drain's point rule read this phone's own watched quiet (liveSoc.count.quietS), never the legacy
 *    restedSeconds of the saved state (the Corolla's false critical, 2026-11-17 00:25:26Z). E52 retired the alert:
 *    those cases now pin that the pass raises it on neither clock;
 *  - the AGM charging advisory is built from the stored 12 h readings and the RAW log's hourly maxima (DB.hourlyVoltMax:
 *    the rollups hold only hours older than the 14-day retention), on the Corolla's real rows shifted to now;
 *  - temperature_extreme on a board with no crank on its battery says nothing of an engine bay.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { TFlag } from '../src/device/contract';

const COROLLA = require('./fixtures/corollaZero_1c8f5733ce4a_2026-11-10.json') as { calibration: Record<string, any>[] };
const FX = require('./fixtures/e45Alerts_2026-11.json');

let h: StoreHarness;
beforeEach(() => { h = loadStore(); });
afterEach(async () => { await h.dispose(); });

const DEV = 'e45a0d000001';
const est = () => require('../src/domain/estimation');

async function pairedAgm(over: { chemistry?: number } = {}): Promise<string> {
  const vid = await h.DB.createVehicle({ name: 'Silverback Corolla' });
  await h.DB.createBattery({ vehicle_id: vid, chemistry: over.chemistry ?? 1, rated_cca: 680, rated_ah: 50,
    installed_at: Math.floor(Date.now() / 1000) - 86400 * 400, device_id: DEV } as any);
  await h.DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1', hardware: 'V2', firmware: '0.46.0', zeroed: 1 });
  await h.DB.insertCloudCalibrations(COROLLA.calibration.map((c) => ({ ...c, device_id: DEV })));
  return vid;
}
const openKinds = async (vid: string) => (await h.DB.listOpenAlertKinds(vid)).sort();
const openAlerts = async (vid: string) => (await h.DB.listAlerts(false)).filter((a: any) => a.vehicle_id === vid);

describe('E45 through runAlertPass', () => {
  test('parasitic_drain: the saved legacy rest clock (43,200 s, a seed\'s) does not settle a park this phone watched for 37 s', async () => {
    const vid = await pairedAgm();
    const now = Math.floor(Date.now() / 1000);
    const E = est();
    await h.DB.saveSocState(DEV, { ...E.initialSocState(), anchored: true, soc: 0.7, restedSeconds: 43200, secondsSinceAnchor: 43200 });
    await h.useApp.getState().refreshFleet();
    const live = E.initialSocState();
    const telemetry = { uptimeMs: 517_675_000, volts: 12.785, amps: -0.199, tempC: 29.4, soc: null, soh: null, netAh: 0, crankCount: 0, flags: TFlag.AT_REST, receivedAt: now * 1000 };
    h.useApp.setState({ activeDeviceId: DEV, liveSoc: { ...live, count: { ...live.count, quietS: 37 } }, telemetry } as any);
    await h.store.runAlertPass();
    expect(await openKinds(vid)).not.toContain('parasitic_drain');
    // The same reading after 30 min of this phone's own quiet: it was raised, critical. E52: nothing.
    h.useApp.setState({ liveSoc: { ...live, count: { ...live.count, quietS: 1800 } } } as any);
    await h.store.runAlertPass();
    expect((await openAlerts(vid)).find((x: any) => x.kind === 'parasitic_drain')).toBeUndefined();
  });

  test('parasitic_drain (review B1): a module wake (-0.9 A) after 30 min of quiet gets no settle gate at all', async () => {
    const vid = await pairedAgm();
    const now = Math.floor(Date.now() / 1000);
    const E = est();
    await h.useApp.getState().refreshFleet();
    const live = E.initialSocState();
    h.useApp.setState({ activeDeviceId: DEV, liveSoc: { ...live, count: { ...live.count, quietS: 7200 } },
      telemetry: { uptimeMs: 1, volts: 12.7, amps: -0.9, tempC: 25, soc: null, soh: null, netAh: 0, crankCount: 0, flags: TFlag.AT_REST, receivedAt: now * 1000 } } as any);
    await h.store.runAlertPass();
    expect(await openKinds(vid)).not.toContain('parasitic_drain');
  });

  /** The Corolla's real rests and charging hours shifted to now, plus (synthetic) one more rest a week on. */
  async function seedAgm(extraRest: boolean) {
    const AG = FX.corolla_agm;
    const now = Math.floor(Date.now() / 1000);
    const shift = (now - 3 * 86400) - AG.now;
    const rows = [...AG.ocv_readings];
    if (extraRest) rows.push({ ...rows[rows.length - 1], epoch_s: rows[rows.length - 1].epoch_s + 2 * 86400, volts: 12.49 });
    for (const r of rows) {
      await h.DB.recordOcv(DEV, { epochS: r.epoch_s + shift, volts: r.volts, tempC: r.temp_c, soc: r.soc, restedS: r.rested_s, socMethod: r.soc_method }, 0);
    }
    // One logged row per charging hour at that hour's real maximum and mean board temperature.
    await h.DB.insertSamples(DEV, AG.charging_hours.map((x: { hour_s: number; v_max: number; temp_c: number | null }) => ({
      epochS: x.hour_s + shift + 600, volts: x.v_max, amps: 3, tempC: x.temp_c, soc: 70,
    })) as any);
  }

  test('agm_undercharge: the Corolla\'s real rows (4 rests over 5.2 days) raise nothing yet; a fifth rest a week on raises the info advisory', async () => {
    const vid = await pairedAgm();
    await seedAgm(false);
    await h.useApp.getState().refreshFleet();
    await h.store.runAlertPass();
    expect(await openKinds(vid)).not.toContain('agm_undercharge');
    await seedAgm(true);
    await h.store.runAlertPass();
    const a = (await openAlerts(vid)).find((x: any) => x.kind === 'agm_undercharge');
    expect(a?.severity).toBe('info');
    expect(a?.body).toMatch(/^All 5 readings taken after 12 hours or more parked in the last 30 days put this AGM battery under 80 % charge, and in 9 hours of driving with the monitor at 30 °C or cooler the charging voltage never went above 14\.09 V\./);
    expect(await openKinds(vid)).toEqual(['agm_undercharge']);
  });

  test('agm_undercharge (review S2c): a failed read holds the open advisory instead of resolving it', async () => {
    const vid = await pairedAgm();
    await seedAgm(true);
    await h.useApp.getState().refreshFleet();
    await h.store.runAlertPass();
    expect(await openKinds(vid)).toContain('agm_undercharge');
    const spy = jest.spyOn(h.DB, 'listOcv').mockRejectedValue(new Error('disk I/O error'));
    await h.store.runAlertPass();
    expect(await openKinds(vid)).toContain('agm_undercharge');
    spy.mockRestore();
  });

  test('agm_undercharge: the same rows (with the fifth rest) on a FLOODED battery raise nothing', async () => {
    const vid = await pairedAgm({ chemistry: 0 });
    await seedAgm(true);
    await h.useApp.getState().refreshFleet();
    await h.store.runAlertPass();
    expect(await openKinds(vid)).not.toContain('agm_undercharge');
  });

  test('temperature_extreme on a board with no engine start on its battery: board temperature, no engine bay', async () => {
    const vid = await pairedAgm();
    const now = Math.floor(Date.now() / 1000);
    await h.useApp.getState().refreshFleet();
    h.useApp.setState({ activeDeviceId: DEV, telemetry: { uptimeMs: 1, volts: 12.0, amps: 0, tempC: 58.2, soc: null, soh: null, netAh: 0, crankCount: 0, flags: TFlag.AT_REST, receivedAt: now * 1000 } } as any);
    await h.store.runAlertPass();
    const a = (await openAlerts(vid)).find((x: any) => x.kind === 'temperature_extreme');
    expect(a?.title).toBe('Silverback Corolla: monitor board running hot');
    expect(a?.body).not.toMatch(/engine bay|air temperature/i);
  });
});
