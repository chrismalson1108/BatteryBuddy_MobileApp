/**
 * E47 at the store: a stop this phone hears and sees HOLD is written to the event log for every phone, from the
 * telemetry handler - including a phone that refused location access and so records no route (tracking() false), the
 * case where the route diary never wrote anything. A one-frame flag drop writes nothing.
 * Synthetic frames only.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport, FAKE_DEVICE_ID } from '../test-utils/fakeTransport';
import { TFlag } from '../src/device/contract';
import { driveEnd } from '../src/domain/driveEnd';
import { ENGINE_OFF_HEARD_CODE, ENGINE_OFF_HELD_S, heardEngineStopS } from '../src/lib/engineEvents';

const P = { id: 'p1', deviceId: null, name: 'BBUD-CE4A', rssi: null, kind: 'ble' as const };

async function settle(rounds = 20) {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setImmediate(r));
}

describe('the held engine stop, written by the telemetry handler', () => {
  let h: StoreHarness;
  afterEach(async () => { await h?.dispose(); jest.useRealTimers(); });

  async function connected() {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    h = loadStore();
    // No route session: location refused, so startTracking made none and tracking() stays false.
    h.fakes.tripTracker.tracking.mockReturnValue(false);
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(P, null);
    return fake;
  }
  /** One frame every half second for `seconds`. */
  function frames(fake: FakeTransport, seconds: number, t: Parameters<FakeTransport['emitTelemetry']>[0]) {
    for (let i = 0; i < seconds * 2; i++) {
      jest.advanceTimersByTime(500);
      fake.emitTelemetry(t);
    }
  }
  const heldRows = async () => (await h.DB.listAppEvents(1000)).filter((e) => e.code === ENGINE_OFF_HEARD_CODE);

  it('location refused: the stop still reaches app_events, stamped when it began, and ends the drive there', async () => {
    const fake = await connected();
    frames(fake, 5, { flags: TFlag.ENGINE_RUNNING | TFlag.CHARGING, volts: 14.1 });
    const lastEngineS = Math.floor(Date.now() / 1000);
    frames(fake, ENGINE_OFF_HELD_S + 2, { flags: TFlag.AT_REST, volts: 12.7 });
    await settle();
    expect(h.fakes.tripTracker.endDrive).not.toHaveBeenCalled();
    const rows = await heldRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].device_id).toBe(FAKE_DEVICE_ID);
    const stopS = heardEngineStopS(rows[0])!;
    expect(stopS - lastEngineS).toBeGreaterThanOrEqual(0);
    expect(stopS - lastEngineS).toBeLessThanOrEqual(1);
    // The board's log reached the last charging reading; its engine-off rows were not downloaded.
    const end = driveEnd({ endedAt: lastEngineS - 2 }, { nextRows: [], logEndS: lastEngineS - 2, heardStopsS: [stopS], nowS: stopS + 3600 });
    expect(end.state).toBe('ended');
    expect(end.endedBy).toBe('engine-off-heard');
  });

  it('a flag drop of a few seconds mid-drive writes nothing', async () => {
    const fake = await connected();
    frames(fake, 5, { flags: TFlag.ENGINE_RUNNING | TFlag.CHARGING, volts: 14.1 });
    frames(fake, 4, { flags: 0, volts: 13.1 });
    frames(fake, 60, { flags: TFlag.ENGINE_RUNNING | TFlag.CHARGING, volts: 14.0 });
    await settle();
    expect(await heldRows()).toHaveLength(0);
  });
});
