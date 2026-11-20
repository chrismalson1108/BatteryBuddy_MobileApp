/**
 * E42 at the store: where the app learns "connected" and "parked", and the
 * Silverback Corolla's failure replayed end to end with the REAL tracker.
 *
 * ⚠️ THE FAILURE (1c8f5733ce4a, 11-12 11:49 to 11-14 20:55): nine drives, no
 * fix, no link event, no connect attempt. The car's geofence was armed where
 * an earlier recorded drive ended; the car was then parked somewhere else, and
 * the geofence only ever moved at the end of a RECORDED drive - so no later
 * departure was an Exit from the armed region, nothing woke the app, and no
 * route was recorded. The scenario test below fails on the code before E42:
 * connecting at the new spot changed nothing, and leaving it started nothing.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport, FAKE_DEVICE_ID } from '../test-utils/fakeTransport';
import { createFakeLocation, HOME, offset } from '../test-utils/fakeLocation';
import { TFlag } from '../src/device/contract';

const P = { id: 'p1', deviceId: null, name: 'BBUD-CE4A', rssi: null, kind: 'ble' as const };

async function settle(rounds = 20) {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setImmediate(r));
}

describe('the telemetry handler tells the tracker when the linked board is parked', () => {
  let h: StoreHarness;
  afterEach(async () => { await h?.dispose(); jest.useRealTimers(); });

  async function connected() {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    h = loadStore();
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(P, null);
    h.fakes.tripTracker.noteParkedLink.mockClear();
    return fake;
  }

  it('AT_REST (parked): noteParkedLink with this board\'s id, on the frames that carry no reading too', async () => {
    const fake = await connected();
    fake.emitTelemetry({ flags: TFlag.AT_REST });
    fake.emitTelemetry({ flags: TFlag.AT_REST, volts: null, amps: null });
    expect(h.fakes.tripTracker.noteParkedLink).toHaveBeenCalledTimes(2);
    expect(h.fakes.tripTracker.noteParkedLink).toHaveBeenCalledWith(FAKE_DEVICE_ID);
  });

  it('not while the engine runs, not key-on (no flag), not mid-crank, and not while a route is recording', async () => {
    const fake = await connected();
    fake.emitTelemetry({ flags: TFlag.ENGINE_RUNNING | TFlag.CHARGING });
    fake.emitTelemetry({ flags: 0 });
    fake.emitTelemetry({ flags: TFlag.AT_REST | TFlag.CRANK_IN_PROGRESS });
    h.fakes.tripTracker.tracking.mockReturnValue(true);
    fake.emitTelemetry({ flags: TFlag.AT_REST });           // engine just stopped: endDrive, not a re-arm
    expect(h.fakes.tripTracker.noteParkedLink).not.toHaveBeenCalled();
    expect(h.fakes.tripTracker.endDrive).toHaveBeenCalledWith(FAKE_DEVICE_ID);
  });
});

describe('the real failure, replayed with the real tracker', () => {
  let h: StoreHarness;
  afterEach(async () => { await h?.dispose(); jest.useRealTimers(); });

  it('armed at A; the car moved to B unrecorded; the phone connects at B, parked; leaving B starts a route', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const loc = createFakeLocation();
    h = loadStore({ realTripTracker: loc });
    const tracker = h.fakes.realTripTracker!;
    const storage = h.fakes.asyncStorage!;
    const A = HOME;
    const B = offset(HOME, 3000);

    // E45: the board is a CAR by the fleet's own rows - on an active vehicle, with an engine start stored. A board on
    // no vehicle, or one that has never started an engine, is a bench board and gets no geofence at all.
    const vid = await h.DB.createVehicle({ name: 'Silverback Corolla' });
    await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble' });
    await h.DB.insertCranks(FAKE_DEVICE_ID, null, [{
      seq: 1, uptimeMs: 1, epochS: Math.floor(Date.now() / 1000) - 86400, vRest: 12.5, vMin: 9.5, iPeak: -600, durationMs: 900,
      rInt: 0.006, ccaEst: 500, tempC: 20, sampleCount: 4000, bucketMs: 0.256, vMax: 12.6, iMax: 1, iAtVmin: -600,
      tVminMs: 0, tIpeakMs: 0, tRecoverMs: 500, tCatchMs: null, prePoints: 900, flags: 0,
    }]);
    // The car's last RECORDED drive ended at A and armed its geofence there.
    // Since then it has been driven - by a phone that was not recording - to B.
    await storage.setItem('trip.parked', JSON.stringify({ [FAKE_DEVICE_ID]: { epochS: 1, lat: A.lat, lng: A.lng, armed: true } }));
    loc.move({ ...B });
    await tracker.armGeofences();            // what iOS has been monitoring: A
    await loc.flush();                        // ...and it says the phone (at B) is outside A

    // The phone is at the car at B, the app connects, the board says parked.
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(P, null);
    fake.emitTelemetry({ flags: TFlag.AT_REST, volts: 12.62 });
    await settle();
    await loc.flush();

    // The phone leaves BLE range; the app is suspended or killed. Nothing is connected from here on.
    await h.useApp.getState().disconnect();

    // The next morning the car drives away from B with the app closed.
    jest.setSystemTime(new Date(Date.now() + 10 * 3600_000));
    loc.move({ ...offset(B, 600), speedMps: 15 });
    await loc.flush();
    await settle();

    // Before E42 the only region was A and the phone was already outside it: no event, no session, no route.
    expect(tracker.tracking()).toBe(true);
    expect(loc.location.startLocationUpdatesAsync).toHaveBeenCalled();

    // And the diary says why, readable from app_events without the phone.
    const events = (await h.DB.listAppEvents()).filter((e) => e.category === 'trip').map((e) => e.code).reverse();
    expect(events).toEqual(['trip.geofence_armed', 'trip.started_geofence']);
  });
});
