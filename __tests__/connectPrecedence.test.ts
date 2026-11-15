/**
 * E43 rule 5 (Chris, 2026-11-15): every connect path goes through the store's
 * one queue, with precedence user > a recording route > the app on its own.
 * Each of standAside's guards is pinned ALONE here, with its exact reason - an
 * automatic attempt whose turn has come must not run:
 *
 *   1. while signed out;
 *   2. to a board the user disconnected from - and to ANY board while the app
 *      stays in front after a Disconnect;
 *   3. over the user's choice of another board;
 *   4. over a live link;
 *   5. ahead of a higher-precedence attempt queued behind it.
 *
 * And the board already linked is not reconnected at all.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport } from '../test-utils/fakeTransport';

const d = (id: string) => ({ id, deviceId: null, name: id, rssi: null, kind: 'ble' as const });

let h: StoreHarness;
beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  h = loadStore();
});
afterEach(async () => { await h.dispose(); jest.useRealTimers(); });

const failing = (id: string) => new FakeTransport({ id }).on('connect', new Error('Operation timed out'));

it('the user\'s choice of another board: "The connection the user chose is in use"', async () => {
  h.fakes.queueTransport(failing('X'));               // the user's board is not reachable right now
  await expect(h.useApp.getState().connectTo(d('X'), null)).rejects.toThrow('Operation timed out');
  expect(h.useApp.getState().transport).toBeNull();
  await expect(h.useApp.getState().connectTo(d('Y'), null, { origin: 'auto' }))
    .rejects.toThrow('The connection the user chose is in use');
  expect(h.fakes.BleTransport).toHaveBeenCalledTimes(1);   // Y never got a transport
});

it('a live link the app made itself (no user session): "Already connected to a monitor"', async () => {
  h.fakes.queueTransport(new FakeTransport({ id: 'X' }));
  await h.useApp.getState().connectTo(d('X'), null, { origin: 'auto' });
  expect(h.useApp.getState().transport?.id).toBe('X');
  await expect(h.useApp.getState().connectTo(d('Y'), null, { origin: 'drive' }))
    .rejects.toThrow('Already connected to a monitor');
  expect(h.useApp.getState().transport?.id).toBe('X');
});

it('a higher-precedence attempt queued behind: "A connection with higher priority is waiting"; the higher one runs', async () => {
  const first = h.fakes.queueTransport(new FakeTransport({ id: 'W' }));
  const held = first.hold('connect');
  const pW = h.useApp.getState().connectTo(d('W'), null, { origin: 'auto' });
  const wFails = expect(pW).rejects.toThrow('Operation timed out');
  for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r));   // W is in its (held) connect
  expect(first.calls.connect).toHaveLength(1);
  // Behind it: an automatic attempt, then one for a recording route.
  const pY = h.useApp.getState().connectTo(d('Y'), null, { origin: 'auto' });
  const yStands = expect(pY).rejects.toThrow('A connection with higher priority is waiting');
  h.fakes.queueTransport(new FakeTransport({ id: 'Z' }));
  const pZ = h.useApp.getState().connectTo(d('Z'), null, { origin: 'drive' });
  held.reject(new Error('Operation timed out'));       // W fails; Y's turn - but Z waits behind it
  await wFails;
  await yStands;
  await pZ;
  expect(h.useApp.getState().transport?.id).toBe('Z');
  expect(h.fakes.BleTransport.mock.calls.map((c) => c[0])).toEqual(['W', 'Z']);
});

it('an automatic attempt that never started stands aside for a higher one queued before its turn', async () => {
  const pW = h.useApp.getState().connectTo(d('W'), null, { origin: 'auto' });
  h.fakes.queueTransport(new FakeTransport({ id: 'Z' }));
  const pZ = h.useApp.getState().connectTo(d('Z'), null, { origin: 'drive' });
  await expect(pW).rejects.toThrow('A connection with higher priority is waiting');
  await pZ;
  expect(h.fakes.BleTransport.mock.calls.map((c) => c[0])).toEqual(['Z']);
});

it('after a Disconnect, in the foreground: "The user disconnected from this board", and nothing else connects by itself either', async () => {
  h.fakes.queueTransport(new FakeTransport({ id: 'X' }));
  await h.useApp.getState().connectTo(d('X'), null);
  await h.useApp.getState().disconnectByUser();
  await expect(h.useApp.getState().connectTo(d('X'), null, { origin: 'auto' }))
    .rejects.toThrow('The user disconnected from this board');
  await expect(h.useApp.getState().connectTo(d('Y'), null, { origin: 'auto' }))
    .rejects.toThrow('The user disconnected: nothing connects by itself while the app is open');
  expect(h.fakes.BleTransport).toHaveBeenCalledTimes(1);
});

it('after a Disconnect, in the background: another board connects by itself; the one let go still does not', async () => {
  h.fakes.queueTransport(new FakeTransport({ id: 'X' }));
  await h.useApp.getState().connectTo(d('X'), null);
  await h.useApp.getState().disconnectByUser();
  const RN = require('react-native');
  RN.AppState.currentState = 'background';
  try {
    require('../src/state/linkKeeper').onAppState('background');
    await expect(h.useApp.getState().connectTo(d('X'), null, { origin: 'auto' }))
      .rejects.toThrow('The user disconnected from this board');
    h.fakes.queueTransport(new FakeTransport({ id: 'Y' }));
    await h.useApp.getState().connectTo(d('Y'), null, { origin: 'auto' });
    expect(h.useApp.getState().transport?.id).toBe('Y');
  } finally { RN.AppState.currentState = 'active'; }
});

it('Retry after a Disconnect ends the hold and the release: the automatic attempts may connect again (Y6)', async () => {
  h.fakes.queueTransport(new FakeTransport({ id: 'X' }));
  await h.useApp.getState().connectTo(d('X'), null);
  await h.useApp.getState().disconnectByUser();
  await h.useApp.getState().retryNow();
  h.fakes.queueTransport(new FakeTransport({ id: 'X' }));
  await h.useApp.getState().connectTo(d('X'), null, { origin: 'auto' });
  expect(h.useApp.getState().transport?.id).toBe('X');
});

it('signed out: "Signed out" - nothing connects by itself behind the login screen', async () => {
  await require('../src/state/linkKeeper').forgetLinkTarget();
  await expect(h.useApp.getState().connectTo(d('Y'), null, { origin: 'auto' })).rejects.toThrow('Signed out');
  expect(h.fakes.BleTransport).not.toHaveBeenCalled();
});

it('the board already linked is not reconnected: no new transport, the same one stays', async () => {
  h.fakes.queueTransport(new FakeTransport({ id: 'X' }));
  await h.useApp.getState().connectTo(d('X'), null);
  const t = h.useApp.getState().transport;
  await h.useApp.getState().connectTo(d('X'), null);
  expect(h.fakes.BleTransport).toHaveBeenCalledTimes(1);
  expect(h.useApp.getState().transport).toBe(t);
  expect(h.useApp.getState().connection.phase).toBe('ready');
});

it('a user\'s connect is never stood aside, even over a live link', async () => {
  h.fakes.queueTransport(new FakeTransport({ id: 'X' }));
  await h.useApp.getState().connectTo(d('X'), null, { origin: 'auto' });
  h.fakes.queueTransport(new FakeTransport({ id: 'Y' }));
  await h.useApp.getState().connectTo(d('Y'), null);
  expect(h.useApp.getState().transport?.id).toBe('Y');
});
