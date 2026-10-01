/**
 * The evidence a reconnect leaves behind: why the board restarted, and why
 * the link went down.
 *
 * ⚠️ 712 OF 712 LIVE link_events ROWS HAD reason NULL, and devices held no
 * uptime for the board that had reconnected 350 times. The firmware named its
 * reset cause on every STATUS read and the app threw it into a single
 * overwritten column; the drop handler wrote NULL for every real drop because
 * the BLE stack delivered no error; and a failed status read wrote the
 * literal 0 into clock_uptime_ms, which resolveEpoch then trusted
 * (appA:APP-02, W1-059, W1-082, W1-026, W1-083).
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport, FAKE_DEVICE_ID, fakeStatus } from '../test-utils/fakeTransport';

const tick = () => new Promise<void>((r) => setImmediate(r));
async function settle(n = 20) { for (let i = 0; i < n; i++) await tick(); }
const BLE = { id: 'p1', deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' as const };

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

async function device() {
  return (await h.DB.listDevices()).find((d) => d.device_id === FAKE_DEVICE_ID)!;
}

describe("the 'up' row carries the board's own account of itself", () => {
  test('reset reason and uptime land in their columns and the reason names the cause', async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1', info: { firmware: '0.28.0' } }));
    fake.status = fakeStatus({ lastErrorCode: 6, uptimeMs: 12_300, freeHeap: 90_000 });

    await h.useApp.getState().connectTo(BLE, null);
    await settle();

    const ups = (await h.DB.listLinkEvents(FAKE_DEVICE_ID, 0)).filter((r) => r.event === 'up');
    expect(ups).toHaveLength(1);
    expect(ups[0].reset_reason).toBe(6);
    expect(ups[0].uptime_ms).toBe(12_300);
    expect(ups[0].reason).toMatch(/TASK_WDT/);
    expect(ups[0].reason).toMatch(/uptime=12\.3s/);
    expect(ups[0].reason).toMatch(/heap=90000/);

    const d = await device();
    expect(d.last_error_code).toBe(6);
    expect(d.clock_uptime_ms).toBe(12_300);
  });

  test("a 0.25.0 board's zero is 'not reported', never a reason", async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    fake.status = fakeStatus({ lastErrorCode: 0, uptimeMs: 233_066 });

    await h.useApp.getState().connectTo(BLE, null);
    await settle();

    const [up] = (await h.DB.listLinkEvents(FAKE_DEVICE_ID, 0)).filter((r) => r.event === 'up');
    expect(up.reset_reason).toBeNull();
    expect(up.uptime_ms).toBe(233_066);
    expect(up.reason).toMatch(/not reported/);
  });

  test('a status read that fails leaves the clock pairing NULL, not 0', async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    fake.on('readStatus', new Error('Empty read'));

    await h.useApp.getState().connectTo(BLE, null);
    await settle();

    const d = await device();
    // ⚠️ 0 HERE IS THE DEFECT. resolveEpoch would date every uptime-stamped
    // crank against a board uptime of zero - wrong by the whole uptime.
    expect(d.clock_uptime_ms).toBeNull();
    expect(d.clock_epoch_s).toBeNull();

    const [up] = (await h.DB.listLinkEvents(FAKE_DEVICE_ID, 0)).filter((r) => r.event === 'up');
    expect(up).toBeDefined();
    expect(up.reason).toMatch(/status unreadable: Empty read/);
    expect(up.reset_reason).toBeNull();
    expect(up.uptime_ms).toBeNull();
  });
});

describe("the 'down' row always says something", () => {
  test('a drop the BLE stack gave no error for is still a non-null reason', async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(BLE, null);

    fake.emitPhase({ phase: 'disconnected' });
    await settle();

    const downs = (await h.DB.listLinkEvents(FAKE_DEVICE_ID, 0)).filter((r) => r.event === 'down');
    expect(downs).toHaveLength(1);
    expect(downs[0].reason).not.toBeNull();
    expect(downs[0].reason).toMatch(/no error/);
  });

  test("the stack's own error text is kept when there is one", async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(BLE, null);

    fake.emitPhase({ phase: 'error', message: 'ble-error 201: Device disconnected', recoverable: true, code: 201 });
    await settle();

    const [down] = (await h.DB.listLinkEvents(FAKE_DEVICE_ID, 0)).filter((r) => r.event === 'down');
    expect(down.reason).toBe('ble-error 201: Device disconnected');
  });

  test("a link that drops during the status read writes 'down' and never an 'up' after it", async () => {
    // ⚠️ THE 'up' ROW USED TO FOLLOW THE 'down'. The transport is installed
    // before the status read, so a drop during it belongs to the handler,
    // which writes 'down' and releases the link; readStatus then rejected and
    // the catch recorded 'up' with 'status unreadable' for a link already
    // gone - an 'up' with no later 'down', the shape the board-verification
    // note says must not appear.
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    fake.once('readStatus', () => {
      fake.emitPhase({ phase: 'disconnected' });
      throw new Error('ble-error 201: Device disconnected');
    });
    await h.useApp.getState().connectTo(BLE, null);
    await settle();

    const rows = await h.DB.listLinkEvents(FAKE_DEVICE_ID, 0);
    expect(rows.filter((r) => r.event === 'down')).toHaveLength(1);
    expect(rows.filter((r) => r.event === 'up')).toHaveLength(0);
    expect(h.useApp.getState().transport).toBeNull();
    expect(h.useApp.getState().reconnecting).toBe(true);
  });
});

describe('a board that keeps restarting is said so, on the reconnect that shows it', () => {
  test('three boots in six hours raise device_unstable without waiting for a completed sync', async () => {
    // ⚠️ runAlertPass RAN ONLY AT THE END OF A COMPLETED sync(), and in a reset
    // storm a sync rarely completes - the one condition the alert exists for
    // starved it (appA:APP-03 items 3-4). A paired vehicle, two earlier boots
    // on record, and a reconnect to a board up for 12 s is the third.
    const vid = await h.DB.createVehicle({ name: 'Car' });
    await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1' });
    const now = Math.floor(Date.now() / 1000);
    await h.DB.recordLinkEvent(FAKE_DEVICE_ID, 'up', 'boot=TASK_WDT', now - 3000, { resetReason: 6, uptimeMs: 9_000 });
    await h.DB.recordLinkEvent(FAKE_DEVICE_ID, 'up', 'boot=TASK_WDT', now - 1500, { resetReason: 6, uptimeMs: 8_000 });

    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1', info: { firmware: '0.28.0' } }));
    fake.status = fakeStatus({ lastErrorCode: 6, uptimeMs: 12_000 });
    await h.useApp.getState().connectTo(BLE, vid);
    await settle(40);

    const alerts = await h.DB.listAlerts(false);
    const unstable = alerts.find((a) => a.kind === 'device_unstable');
    expect(unstable).toBeDefined();
    expect(unstable!.body).toMatch(/TASK_WDT/);
  });
});

describe('device health is refreshed on every sync, not once per connect', () => {
  test('a later status read updates clock_uptime_ms and free_heap', async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    fake.status = fakeStatus({ uptimeMs: 10_000, freeHeap: 100_000 });
    await h.useApp.getState().connectTo(BLE, null);
    await settle();
    expect((await device()).clock_uptime_ms).toBe(10_000);

    fake.status = fakeStatus({ uptimeMs: 400_000, freeHeap: 80_000 });
    await h.useApp.getState().sync();

    const d = await device();
    expect(d.clock_uptime_ms).toBe(400_000);
    expect(d.free_heap).toBe(80_000);
  });
});
