/**
 * OPEN_WORK E45 (e), through the real store and src/db: the new install date of 1c8f5733cfae's battery (installed
 * 2026-11-16 18:55:27Z, the old one's 2023-06-01 17:00Z - the real dates, fixtures/e45Swap_1c8f5733cfae.json) reaches
 * the board ONCE when this phone connects, never from a phone that has not pulled the swap, and a replacement this
 * phone learns while connected reaches the board on the next device sync instead of the next connection.
 */
import * as fs from 'fs';
import * as path from 'path';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport, fakeConfig } from '../test-utils/fakeTransport';

const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'e45Swap_1c8f5733cfae.json'), 'utf8'));
const OLD = FX.batteries.find((b: any) => b.id === 'd836d453-471a-4aab-8cf8-ae348e0c42c4');
const NEW = FX.batteries.find((b: any) => b.id === 'c6a66965-caac-440a-9e3d-55c689fc4f18');
const tick = () => new Promise<void>((r) => setImmediate(r));
async function settle(n = 30) { for (let i = 0; i < n; i++) await tick(); }
const BLE = { id: 'p1', deviceId: null, name: 'BBUD-CFAE', rssi: null, kind: 'ble' as const };

let h: StoreHarness;
beforeEach(() => { FakeTransport.reset(); h = loadStore(); });
afterEach(async () => { await h.dispose(); });

const row = (b: any) => ({
  id: b.id, chemistry: b.chemistry, rated_cca: b.rated_cca, rated_ah: b.rated_ah, group_size: b.group_size,
  installed_at: b.installed_at, removed_at: b.removed_at, created_at: b.created_at, updated_at: b.updated_at, rated_cca_source: b.rated_cca_source,
});

async function camry(batteries: any[]): Promise<{ vid: string; fake: FakeTransport }> {
  const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
  const vid = await h.DB.createVehicle({ name: 'Luke v2.2' });
  await h.DB.upsertDevice({ device_id: fake.info.deviceId, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1' });
  for (const b of batteries) await h.DB.createBattery({ ...row(b), vehicle_id: vid, device_id: fake.info.deviceId } as never);
  return { vid, fake };
}

test('a board still on the old battery\'s date gets the new one at connect - once', async () => {
  const { vid, fake } = await camry([OLD, NEW]);
  fake.config = fakeConfig({ ratedCca: 640, ratedAh: 50, installedAt: OLD.installed_at });
  await h.useApp.getState().connectTo(BLE, vid);
  await settle();
  expect(fake.calls.writeConfig.map(([c]) => c.installedAt)).toEqual([NEW.installed_at]);
  // The device sync after it: the board now agrees, so nothing more is written.
  await h.useApp.getState().sync().catch(() => undefined);
  await settle();
  expect(fake.calls.writeConfig).toHaveLength(1);
});

test('a phone that has not pulled the swap writes nothing over the board\'s newer date', async () => {
  const { vid, fake } = await camry([{ ...OLD, removed_at: null }]);
  fake.config = fakeConfig({ ratedCca: 640, ratedAh: 50, installedAt: NEW.installed_at });
  await h.useApp.getState().connectTo(BLE, vid);
  await settle();
  await h.useApp.getState().sync().catch(() => undefined);
  await settle();
  expect(fake.calls.writeConfig).toHaveLength(0);
});

test('a replacement learned while connected reaches the board on the next device sync', async () => {
  const { vid, fake } = await camry([{ ...OLD, removed_at: null }]);
  fake.config = fakeConfig({ ratedCca: 640, ratedAh: 50, installedAt: OLD.installed_at });
  await h.useApp.getState().connectTo(BLE, vid);
  await settle();
  expect(fake.calls.writeConfig).toHaveLength(0);                   // the board agrees with what this phone knows
  // The cloud pull brings the swap another phone recorded (the rows as the mirror holds them).
  await h.DB.updateBattery(OLD.id, { removed_at: OLD.removed_at ?? NEW.created_at });
  await h.DB.createBattery({ ...row(NEW), vehicle_id: vid, device_id: fake.info.deviceId } as never);
  await h.useApp.getState().sync().catch(() => undefined);
  await settle();
  expect(fake.calls.writeConfig.map(([c]) => c.installedAt)).toEqual([NEW.installed_at]);
  await h.useApp.getState().sync().catch(() => undefined);
  await settle();
  expect(fake.calls.writeConfig).toHaveLength(1);
});
