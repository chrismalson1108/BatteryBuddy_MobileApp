/**
 * The store's gates for the phone count (plan B3.2), on the real store (test-utils/storeHarness) with a
 * scripted radio. Synthetic.
 *
 *  - (g) A failed temperature judgement is not a valid one: refreshTempGate used to keep the previous
 *    verdict on a failure - possibly another device's, possibly "valid" from before a freeze - so a
 *    persistent database error left the gate open for ever. Now: { deviceId, valid: false, sinceS: null }.
 *  - The charge gate: a live annotation whose plan 4.2 purposes include 'charge' at the newest logged row
 *    makes every live frame step with chargeExcluded, so the count adds no charge and is withheld as faulted.
 *  - No rating: the store steps the count with counterCapacityAh null (no assumed 60 Ah).
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport, FAKE_DEVICE_ID } from '../test-utils/fakeTransport';
import type { SocStepInput } from '../src/domain/socEstimation';
import type { DqAnnotation } from '../src/domain/dataQuality';

const fed: SocStepInput[] = [];
let failGate = false;
jest.doMock('../src/domain/estimation', () => {
  const actual = jest.requireActual('../src/domain/estimation');
  return { ...actual, stepSoc: (s: unknown, x: SocStepInput) => { fed.push(x); return actual.stepSoc(s, x); } };
});
jest.doMock('../src/lib/tempHealth', () => {
  const actual = jest.requireActual('../src/lib/tempHealth');
  return { ...actual, liveTempGate: (...a: unknown[]) => (failGate ? Promise.reject(new Error('database is locked')) : actual.liveTempGate(...a)) };
});

const BLE = { id: 'p1', deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' as const };
const T0 = 1_800_000_000;
let h: StoreHarness;
let fake: FakeTransport;

async function connect(opts: { rated?: boolean; annotate?: boolean } = {}) {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.setSystemTime(T0 * 1000);
  fed.length = 0;
  h = loadStore();
  const vid = await h.DB.createVehicle({ name: 'Car' });
  await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_ah: opts.rated === false ? null : 50, rated_cca: opts.rated === false ? null : 640 });
  await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1' });
  // A logged row at T0 - 60 so the gates have a newest row to judge.
  const samples = [{ epochS: T0 - 60, volts: 12.6, amps: -0.1, tempC: 21.5, soc: 0.9, flags: 0 }];
  if (opts.annotate) {
    const a: DqAnnotation = {
      id: `${FAKE_DEVICE_ID}:GROUND_TEST:${T0 - 3600}`, device_id: FAKE_DEVICE_ID, kind: 'GROUND_TEST', from_s: T0 - 3600,
      to_s: null, source: 'owner', detector: null, detector_version: null, params: null, note: 'test', retracted_at: null,
      created_at: T0, updated_at: T0,
    };
    await h.DB.upsertAnnotation(a);
  }
  fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1', samples: samples as never }));
  await h.useApp.getState().connectTo(BLE, vid);
  await h.useApp.getState().sync().catch(() => {});
  h.useApp.setState({ syncIfNeeded: jest.fn(async () => {}) } as never);
}

function frame(t: number) {
  jest.setSystemTime(t * 1000);
  fake.emitTelemetry({ receivedAt: t * 1000, volts: 12.6, amps: -0.1, tempC: 21.5, flags: 0 });
}

afterEach(async () => {
  failGate = false;
  await h?.dispose();
  jest.useRealTimers();
});

test('(g) a failed temperature judgement closes the gate for that device: not judged = not valid', async () => {
  failGate = true;
  await connect();
  expect(h.store.liveTempGateState()).toEqual({ deviceId: FAKE_DEVICE_ID, valid: false, sinceS: null });
  frame(T0 + 10);
  expect(fed[fed.length - 1].tempValid).toBe(false);
});

test('(g) control: a judgement that succeeds opens it', async () => {
  await connect();
  expect(h.store.liveTempGateState()).toEqual(expect.objectContaining({ deviceId: FAKE_DEVICE_ID, valid: true }));
  frame(T0 + 10);
  expect(fed[fed.length - 1].tempValid).toBe(true);
});

test('the charge gate: an open GROUND_TEST annotation at the newest row excludes every live frame from the count', async () => {
  await connect({ annotate: true });
  frame(T0 + 10);
  expect(fed[fed.length - 1].chargeExcluded).toBe(true);
});

test('the charge gate, control: no such annotation, no exclusion', async () => {
  await connect();
  frame(T0 + 10);
  expect(fed[fed.length - 1].chargeExcluded).toBe(false);
});

test('no rating: the count steps with counterCapacityAh null; the legacy capacityAh keeps its 60 Ah fallback (D51)', async () => {
  await connect({ rated: false });
  frame(T0 + 10);
  const x = fed[fed.length - 1];
  expect(x.counterCapacityAh).toBeNull();
  expect(x.capacityAh).toBe(60);
  expect(h.useApp.getState().liveSoc!.count!.anchored).toBe(false);
});

test('rated: the count divides by the rated Ah', async () => {
  await connect();
  frame(T0 + 10);
  expect(fed[fed.length - 1].counterCapacityAh).toBe(50);
});
