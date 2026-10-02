/**
 * A reconnect must not end the drive's route (build 46 review).
 *
 * ⚠️ connectInner calls disconnect() at the start of EVERY connection attempt -
 * including the automatic reconnect two seconds after a mid-drive drop - and
 * disconnect() used to call stopTracking(). So every drive's route ended at its
 * first radio blip: the "it disconnected" route of 2026-10-02. The deliberate
 * stops - Disconnect, removing the vehicle, sign-out - still end it.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport } from '../test-utils/fakeTransport';

describe('the route survives a reconnect', () => {
  let h: StoreHarness;
  afterEach(async () => { await h?.dispose(); jest.useRealTimers(); });

  it('a second connect attempt (the automatic reconnect) does not stop tracking; Disconnect does', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    h = loadStore();
    const dev = { id: 'p1', deviceId: null, name: 'BBUD-96AE', rssi: null, kind: 'ble' as const };
    h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(dev, null);
    h.fakes.tripTracker.stopTracking.mockClear();

    // The link dropped mid-drive; the store reconnects through connectTo -> connectInner -> disconnect().
    h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(dev, null);
    expect(h.fakes.tripTracker.stopTracking).not.toHaveBeenCalled();

    await h.useApp.getState().disconnectByUser();
    expect(h.fakes.tripTracker.stopTracking).toHaveBeenCalled();
  });

  it('switching to another board tells the tracker the first board\'s link is gone (second review)', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    h = loadStore();
    h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo({ id: 'p1', deviceId: null, name: 'BBUD-96AE', rssi: null, kind: 'ble' }, null);
    const first = h.useApp.getState().activeDeviceId;
    expect(first).toBeTruthy();
    h.fakes.tripTracker.noteLinkLost.mockClear();
    h.fakes.queueTransport(new FakeTransport({ id: 'p2' }));
    await h.useApp.getState().connectTo({ id: 'p2', deviceId: null, name: 'BBUD-0002', rssi: null, kind: 'ble' }, null);
    expect(h.fakes.tripTracker.noteLinkLost).toHaveBeenCalledWith(first);
  });

  it('disconnect() itself no longer stops the route (source check)', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'state', 'store.ts'), 'utf8') as string;
    const body = src.slice(src.indexOf('  async disconnect() {'), src.indexOf('  async disconnect() {') + 1200);
    expect(body).not.toMatch(/^\s*(void |await )?stopTracking\(/m);
  });
});
