/**
 * E46 P7: the fleet refresh says whether the current battery was fitted as a replacement (VehicleSummary.batteryReplaced),
 * by the alert pass's own test (alertInputs.isReplacementInstall) within NEW_BATTERY_DAYS, so the status line words a low
 * figure as the alert does even after the alert is dismissed. The real store over the real db.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';

jest.setTimeout(60_000);
const DAY = 86400;

describe('VehicleSummary.batteryReplaced', () => {
  let h: StoreHarness;
  afterEach(async () => { await h.dispose(); });
  const now = Math.floor(Date.now() / 1000);

  async function summary(opts: { installedDaysAgo: number; predecessorRemovedDaysAgo: number | null }) {
    h = loadStore();
    const vehicle_id = await h.DB.createVehicle({ name: 'Car' });
    if (opts.predecessorRemovedDaysAgo != null) {
      await h.DB.createBattery({ vehicle_id, rated_cca: 600, installed_at: now - 900 * DAY, removed_at: now - opts.predecessorRemovedDaysAgo * DAY });
    }
    await h.DB.createBattery({ vehicle_id, rated_cca: 600, installed_at: now - opts.installedDaysAgo * DAY });
    await h.DB.upsertDevice({ device_id: 'aabbccddeeff', vehicle_id, transport: 'ble', peripheral_id: 'p1' });
    await h.useApp.getState().refreshFleet();
    const f = h.useApp.getState().fleet;
    expect(f).toHaveLength(1);
    return f[0];
  }

  it('a battery fitted when its predecessor came off: true', async () => {
    expect((await summary({ installedDaysAgo: 10, predecessorRemovedDaysAgo: 10 })).batteryReplaced).toBe(true);
  });
  it('a first setup: absent', async () => {
    expect('batteryReplaced' in (await summary({ installedDaysAgo: 10, predecessorRemovedDaysAgo: null }))).toBe(false);
  });
  it('a predecessor removed more than 7 days from the install: absent, as the alert pass judges it', async () => {
    expect('batteryReplaced' in (await summary({ installedDaysAgo: 10, predecessorRemovedDaysAgo: 30 }))).toBe(false);
  });
  it('a replacement fitted long ago: absent', async () => {
    expect('batteryReplaced' in (await summary({ installedDaysAgo: 200, predecessorRemovedDaysAgo: 200 }))).toBe(false);
  });
});
