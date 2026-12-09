/**
 * OPEN_WORK E38, ship-gate review 119-1: the alerts' POINT RULE must not accuse a car from a forced zero.
 *
 * store.ts runAlertPass builds AlertContext.zeroed from devices.zeroed - a flag written from the raw cfg.zeroed on every
 * connect, so 1 after a forced zero - and `true` is all parasitic_drain needs to fire from ONE telemetry reading (a discharge
 * over 0.150 A at rest, settled). A forced zero "may hold real current" (Diagnostics' "Zero forced" row), so the pass now asks
 * zeroState.pointRuleZeroed, which refuses the flag when the fleet's calibration for the board says its newest zero is forced.
 *
 * Through the REAL store over the REAL database (test-utils/storeHarness), like alertPassStore.test.ts, on real snapshots:
 * the Corolla's real zero (a control that raises) and Luke's cfae board with its forced zero (nothing raised).
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { TFlag } from '../src/device/contract';

const COROLLA = require('./fixtures/corollaZero_1c8f5733ce4a_2026-11-10.json') as { calibration: Record<string, any>[] };
const CFAE = require('./fixtures/cfaeForcedZero_1c8f5733cfae_2026-11-11.json') as { calibration: Record<string, any>[] };

let h: StoreHarness;
beforeEach(() => { h = loadStore(); });
afterEach(async () => { await h.dispose(); });

const DEV = 'f0ce0d000001';

/** A paired board with devices.zeroed = 1 (what a connect writes), its snapshots, and a settled at-rest 200 mA discharge live. */
async function parkedDraining(snaps: Record<string, any>[]): Promise<string> {
  const vid = await h.DB.createVehicle({ name: 'Car' });
  await h.DB.createBattery({ vehicle_id: vid, chemistry: 1, rated_cca: 600, rated_ah: 50, installed_at: Math.floor(Date.now() / 1000) - 86400 * 400, device_id: DEV } as any);
  await h.DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1', hardware: 'V2', firmware: '0.46.0', zeroed: 1 });
  await h.DB.insertCloudCalibrations(snaps.map((c) => ({ ...c, device_id: DEV })));
  const now = Math.floor(Date.now() / 1000);
  const est = require('../src/domain/estimation');
  await h.DB.saveSocState(DEV, { ...est.initialSocState(), anchored: true, soc: 0.8, restedSeconds: 7200, secondsSinceAnchor: 7200 });
  await h.useApp.getState().refreshFleet();
  // E45: "settled" is this phone's own watched quiet (PhoneCount.quietS, 2 h here) - the parasitic point rule no
  // longer reads the legacy restedSeconds saved above (AlertContext.parkQuietS).
  const live = est.initialSocState();
  h.useApp.setState({
    activeDeviceId: DEV,
    liveSoc: { ...live, count: { ...live.count, quietS: 7200 } },
    telemetry: { uptimeMs: 7_200_000, volts: 12.61, amps: -0.2, tempC: 20, soc: null, soh: null, netAh: -0.2, crankCount: 0, flags: TFlag.AT_REST, receivedAt: now * 1000 },
  } as any);
  return vid;
}
const openKinds = async (vid: string) => (await h.DB.listOpenAlertKinds(vid)).sort();

describe('runAlertPass: the parasitic_drain point rule and a forced zero', () => {
  // E52 (Chris, 2026-12-05): parasitic_drain is retired, so the control no longer raises either: no zero, real or
  // forced, lets one parked reading accuse the car. Both cases now pin that the pass raises nothing.
  test('control: a real zero (devices.zeroed 1, the Corolla\'s snapshots) - 200 mA out at rest, settled - E52: raises nothing', async () => {
    const vid = await parkedDraining(COROLLA.calibration);
    const f = h.useApp.getState().fleet.find((x: any) => x.vehicle.id === vid)!;
    expect(f.device?.zeroed).toBe(1);
    expect(f.chargeInputs?.cal?.zeroed).toBe(true);
    expect(f.chargeInputs?.cal?.zeroForced).toBeUndefined();
    await h.store.runAlertPass();
    expect(await openKinds(vid)).not.toContain('parasitic_drain');
  });

  test('a forced zero (devices.zeroed 1, cfae\'s snapshots: the newest zero is forced) - the same reading raises nothing', async () => {
    const vid = await parkedDraining(CFAE.calibration);
    const f = h.useApp.getState().fleet.find((x: any) => x.vehicle.id === vid)!;
    // The local flag IS 1: it is written from the raw cfg.zeroed, which is true for a forced zero.
    expect(f.device?.zeroed).toBe(1);
    expect(f.chargeInputs?.cal).toMatchObject({ zeroed: false, zeroForced: true });
    await h.store.runAlertPass();
    expect(await openKinds(vid)).not.toContain('parasitic_drain');
  });
});
