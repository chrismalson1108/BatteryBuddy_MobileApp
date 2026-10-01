/**
 * connectTo's lifecycle, run against the real store with a scripted radio.
 *
 * ⚠️ EVERY CASE HERE USED TO FAIL SILENTLY ON THE PHONE. A throw between
 * connect() and set({ transport }) left the OS link up with no owner; a drop
 * in that same window was swallowed by the handler's `!get().transport` guard
 * and a dead transport was then installed, which blocked every automatic
 * reconnect until a force-quit; and two callers entering connectTo in the
 * same tick each built a BleTransport for the same peripheral. None of that
 * raised an error anywhere (appA:APP-01, W1-058, W1-062, W2-055).
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport, FAKE_DEVICE_ID, fakeInfo } from '../test-utils/fakeTransport';
import { ContractError } from '../src/device/codec';

const tick = () => new Promise<void>((r) => setImmediate(r));
async function settle(n = 20) { for (let i = 0; i < n; i++) await tick(); }

const BLE = (id: string) => ({ id, deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' as const });

let h: StoreHarness;

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  FakeTransport.reset();
  h = loadStore();
});

afterEach(async () => {
  await h.dispose();
  jest.useRealTimers();
});

/** A paired vehicle + device row, so autoConnectNearby has a candidate. */
async function seedPairedDevice(peripheralId: string) {
  const vid = await h.DB.createVehicle({ name: 'Car' });
  await h.DB.upsertDevice({
    device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble',
    peripheral_id: peripheralId, last_seen_at: 1_790_000_000, firmware: '0.25.0',
  });
  await h.useApp.getState().refreshFleet();
  return vid;
}

describe('a throw after the OS link is up', () => {
  test('(1) readInfo rejecting with ContractError releases the link and detaches the handler', async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    fake.once('readInfo', new ContractError('DeviceInfo', 'expected 32 bytes, got 12'));

    await expect(h.useApp.getState().connectTo(BLE('p1'), null)).rejects.toThrow(/DeviceInfo/);

    // The peripheral was connected (connect() resolved) and must not be left
    // live with no owner: exactly one disconnect, and nothing installed.
    expect(fake.disconnectCalls).toBe(1);
    expect(h.useApp.getState().transport).toBeNull();
    expect(h.useApp.getState().lastError).toMatch(/DeviceInfo/);
    // ⚠️ AND THE PHASE SAYS SO. The handler is detached before the transport
    // is released, so its 'disconnected' never reaches the store; without an
    // explicit reset the store sat at 'ready' with no transport, and the
    // firmware and diagnostics screens read `phase === 'ready'` as live.
    expect(h.useApp.getState().connection.phase).toBe('disconnected');

    // The drop handler for that attempt is gone with it: a later phase change
    // from the abandoned transport is not a breadcrumb.
    fake.emitPhase({ phase: 'disconnected' });
    await settle();
    const rows = await h.DB.listLinkEvents(FAKE_DEVICE_ID, 0);
    expect(rows.filter((r) => r.event === 'down')).toHaveLength(0);
  });
});

describe('a drop during the post-connect window', () => {
  test('(2) is reported, installs nothing, and leaves auto-connect able to try again', async () => {
    await seedPairedDevice('p1');
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    // readInfo resolves and the radio drops in the same breath - the drop
    // lands while upsertDevice is about to run.
    fake.once('readInfo', () => { fake.emitPhase({ phase: 'disconnected' }); return fakeInfo(); });

    await expect(h.useApp.getState().connectTo(BLE('p1'), null))
      .rejects.toThrow(/disconnected while connecting/);
    expect(h.useApp.getState().transport).toBeNull();
    expect(h.fakes.BleTransport).toHaveBeenCalledTimes(1);

    // Today a dead transport sat in state and this returned early for ever.
    const p = h.useApp.getState().autoConnectNearby();
    await settle();
    await p;
    expect(h.fakes.BleTransport).toHaveBeenCalledTimes(2);
    expect(h.useApp.getState().transport).toBe(h.fakes.transports[1]);
  });
});

describe('one connect at a time', () => {
  test('(3) two synchronous autoConnectNearby calls plus reconnectIfIdle build one transport', async () => {
    await seedPairedDevice('p1');
    const st = h.useApp.getState();
    const all = Promise.all([st.autoConnectNearby(), st.autoConnectNearby(), st.reconnectIfIdle()]);
    await settle();
    await all;
    expect(h.fakes.BleTransport).toHaveBeenCalledTimes(1);
    expect(h.useApp.getState().transport).toBe(h.fakes.transports[0]);
  });

  test("(4) connectTo(B) issued during connectTo(A) starts only after A has settled", async () => {
    h.fakes.queueTransport(new FakeTransport({ id: 'pA' }));
    h.fakes.queueTransport(new FakeTransport({ id: 'pB', info: { deviceId: '441d645096ae' } }));
    const st = h.useApp.getState();
    const a = st.connectTo(BLE('pA'), null);
    const b = st.connectTo(BLE('pB'), null);
    await settle(40);
    await Promise.all([a, b]);

    const j = FakeTransport.journal;
    const idx = (id: string, method: string, at: 'call' | 'settle') =>
      j.findIndex((e) => e.id === id && e.method === method && e.at === at);
    // A's whole handshake - connect through the status read that writes the
    // 'up' row - precedes B's first radio call.
    expect(idx('pA', 'connect', 'call')).toBeGreaterThanOrEqual(0);
    expect(idx('pB', 'connect', 'call')).toBeGreaterThan(idx('pA', 'connect', 'settle'));
    expect(idx('pB', 'connect', 'call')).toBeGreaterThan(idx('pA', 'readStatus', 'settle'));
    // B is what ended up connected.
    expect(h.useApp.getState().transport).toBe(h.fakes.transports[1]);
    expect(h.useApp.getState().activeDeviceId).toBe('441d645096ae');
  });
});

describe('a drop after install (regression guard)', () => {
  test('(5) writes one down row and schedules a reconnect', async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(BLE('p1'), null);
    expect(h.useApp.getState().transport).toBe(fake);

    fake.emitPhase({ phase: 'disconnected' });
    await settle();

    const rows = await h.DB.listLinkEvents(FAKE_DEVICE_ID, 0);
    expect(rows.filter((r) => r.event === 'down')).toHaveLength(1);
    expect(h.useApp.getState().transport).toBeNull();
    expect(h.useApp.getState().reconnecting).toBe(true);
    // The device the retry reconnects TO survives the drop.
    expect(h.useApp.getState().activeDeviceId).toBe(FAKE_DEVICE_ID);
  });
});
