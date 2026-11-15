/// <reference types="node" />
/**
 * E43: BleTransport taking over a link the OS already holds (a standing
 * request iOS completed, a peripheral iOS restored at relaunch), over a fake
 * iOS (test-utils/fakeBlePlx).
 *
 * ⚠️ THE 2026-10-29 GHOST-LINK FIX STILL GOVERNS. A link no attempt owns is
 * released before a connect (bleTransportRecovery.test.ts pins that). An
 * OFFERED link is adopted only once it proves live - services discovered, the
 * telemetry notify subscribed and a frame decoded - and one that does not is
 * released the same way (bounded cancel, confirmed gone) before a fresh
 * connect.
 */
import { createFakeIos, type FakeBoard, type FakeIos } from '../test-utils/fakeBlePlx';
import { TFlag } from '../src/device/contract';

const PID = 'AAAAAAAA-0000-4000-8000-00000000CE4A';

async function settle(n = 30) { for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r)); }

let ios: FakeIos;
let board: FakeBoard;
let T: typeof import('../src/device/bleTransport');
let W: typeof import('../src/device/bleWatch');

function load() {
  jest.resetModules();
  jest.doMock('react-native-ble-plx', () => ios.module());
  jest.doMock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
  T = require('../src/device/bleTransport');
  W = require('../src/device/bleWatch');
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  ios = createFakeIos();
  board = ios.addBoard({ peripheralId: PID, deviceId: '1c8f5733ce4a', inRange: false });
  board.setFlags(TFlag.AT_REST);
  load();
});
afterEach(() => {
  jest.dontMock('react-native-ble-plx');
  jest.dontMock('expo-sqlite');
  jest.clearAllTimers();
  jest.useRealTimers();
});

/** A standing request that iOS completed with nobody waiting: the offered link the store hands a transport. */
async function offeredLink() {
  T.bleManager();
  W.setStanding([PID]);
  await settle();
  board.setInRange(true);
  await settle();
  expect(W.offerFor(PID)).toBe('watch');
  ios.log.length = 0;
}

async function connectWithClock(t: InstanceType<typeof T.BleTransport>, ms = 6_000) {
  const p = t.connect();
  p.catch(() => {});
  for (let i = 0; i < ms / 500; i++) { await jest.advanceTimersByTimeAsync(500); await settle(4); }
  return p;
}

describe('adopting a link the OS completed', () => {
  it('a live one: no connect, no cancel; ready once a frame decodes; linkOrigin says where it came from', async () => {
    await offeredLink();
    const t = new T.BleTransport(PID);
    await connectWithClock(t);
    expect(t.state.phase).toBe('ready');
    expect(t.linkOrigin).toBe('watch');
    expect(ios.log.filter((l) => /^(connect|cancel)/.test(l))).toEqual([]);
    expect(W.offerFor(PID)).toBeNull();
  });

  it('one that gives no reading (a board mid-reset): released, confirmed gone, then a fresh connect that holds', async () => {
    await offeredLink();
    board.dead = true;                          // iOS still believes in the link; the board answers nothing
    const t = new T.BleTransport(PID);
    const phases: string[] = [];
    t.onConnectionChange((s) => phases.push(s.phase));
    await connectWithClock(t, 40_000);
    expect(t.state.phase).toBe('ready');
    expect(t.linkOrigin).toBe('fresh');
    // Released (and gone) before the fresh connect - never connected over.
    const unlinked = ios.log.indexOf(`unlinked ${PID}`);
    const fresh = ios.log.findIndex((l) => l.startsWith(`connect ${PID}`));
    expect(ios.log[0]).toBe(`cancel ${PID}`);
    expect(unlinked).toBeGreaterThan(0);
    expect(fresh).toBeGreaterThan(unlinked);
    // A stale adoption is not reported as a disconnect (the store would fail the whole attempt on one).
    // (The first entry is the emitter replaying the current phase on subscribe, not an event.)
    expect(phases.slice(1)).not.toContain('disconnected');
    expect(phases.slice(1)).not.toContain('error');
  });

  it('an offer whose link has gone already is just not adopted: the attempt connects afresh', async () => {
    await offeredLink();
    ios.dropLink(PID);                          // out of range again before anyone adopted it
    board.setInRange(false);
    board.setInRange(true);
    const t = new T.BleTransport(PID);
    await connectWithClock(t);
    expect(t.state.phase).toBe('ready');
    expect(t.linkOrigin).toBe('fresh');
  });
});

describe('adopting a link iOS restored at relaunch', () => {
  it('the restored peripheral is offered and adopted', async () => {
    // Process 1: a standing request; iOS terminates the app; the board comes in range; iOS relaunches it.
    T.bleManager();
    W.setStanding([PID]);
    await settle();
    ios.terminate();
    board.setInRange(true);
    expect(ios.relaunchDue).toBe(true);
    ios.relaunched();
    load();
    T.bleManager();                             // created with the same restore identifier: restoration follows
    await settle();
    expect(W.offerFor(PID)).toBe('restored');
    const t = new T.BleTransport(PID);
    await connectWithClock(t);
    expect(t.state.phase).toBe('ready');
    expect(t.linkOrigin).toBe('restored');
  });
});

describe('the transport never cancels a standing request it merely waited on', () => {
  it('a failed attempt (its 12 s wait) leaves the request open', async () => {
    T.bleManager();
    W.setStanding([PID]);
    await settle();
    const t = new T.BleTransport(PID);
    const p = t.connect();
    const settled = expect(p).rejects.toThrow('Operation timed out');
    for (let i = 0; i < 30; i++) { await jest.advanceTimersByTimeAsync(500); await settle(4); }
    await settled;
    expect(ios.pending.has(PID)).toBe(true);
    expect(ios.counters.cancels.get(PID) ?? 0).toBe(0);
    expect(ios.connectCalls).toEqual([[PID, null]]);
  });

  it('a deliberate disconnect of the live link cancels the link (and the request was not open while linked)', async () => {
    await offeredLink();
    const t = new T.BleTransport(PID);
    await connectWithClock(t);
    W.setStanding([]);                          // the store suspends requests while a link is live
    await t.disconnect();
    await settle();
    expect(ios.links.has(PID)).toBe(false);
    expect(t.state.phase).toBe('disconnected');
  });
});
