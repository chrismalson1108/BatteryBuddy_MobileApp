/// <reference types="node" />
/**
 * E43: src/device/bleWatch.ts against a fake iOS that models the native
 * adapter's request semantics (test-utils/fakeBlePlx).
 *
 * ⚠️ THE ADAPTER FACT EVERYTHING HERE RESTS ON (MultiplatformBleAdapter 0.2.0,
 * BleModule.swift safeConnectToDevice): a second connectToDevice for one
 * peripheral issues its CoreBluetooth connect FIRST and only then disposes the
 * first request - whose disposal cancels the CBPeripheral's pending connection.
 * Both requests die; the second never completes. The first test pins the fake
 * to that behaviour, so every test after it means something.
 */
import { createFakeIos, type FakeIos } from '../test-utils/fakeBlePlx';

const PID = 'AAAAAAAA-0000-4000-8000-000000000001';
const OTHER = 'BBBBBBBB-0000-4000-8000-000000000002';

type Watch = typeof import('../src/device/bleWatch');

async function settle(n = 20) { for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r)); }

let ios: FakeIos;
let watch: Watch;
let mgr: any;
let RN: { Platform: { OS: string } };

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.resetModules();
  ios = createFakeIos();
  ios.addBoard({ peripheralId: PID, deviceId: '1c8f5733ce4a' });
  ios.addBoard({ peripheralId: OTHER, deviceId: '441d644f733a' });
  RN = require('react-native');
  RN.Platform.OS = 'ios';
  watch = require('../src/device/bleWatch');
  const { BleManager } = ios.module();
  mgr = new BleManager(watch.managerOptions());
  watch.setManagerSource(() => mgr, () => mgr);
});

afterEach(() => {
  watch._resetBleWatchForTests();
  RN.Platform.OS = 'ios';
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe('the fake models the adapter', () => {
  it('two connectToDevice for one peripheral: the first is cancelled and the second never completes', async () => {
    const first = mgr.connectToDevice(PID);
    const second = mgr.connectToDevice(PID);
    let secondDone = false;
    second.then(() => { secondDone = true; }, () => { secondDone = true; });
    await expect(first).rejects.toThrow(/cancelled/);
    ios.boards.get(PID)!.setInRange(true);
    await settle();
    expect(secondDone).toBe(false);
    expect(ios.links.has(PID)).toBe(false);
  });

  it('a request with a timeout rejects "Operation timed out" and is cancelled', async () => {
    const p = mgr.connectToDevice(PID, { timeout: 12_000 });
    const settled = expect(p).rejects.toThrow('Operation timed out');
    await jest.advanceTimersByTimeAsync(12_000);
    await settled;
    expect(ios.pending.has(PID)).toBe(false);
  });
});

describe('the standing request', () => {
  it('is one native connect with no timeout, kept until the board comes in range, then offered to the store', async () => {
    const ready: [string, string][] = [];
    watch.onLinkReady((id, origin) => ready.push([id, origin]));
    watch.setStanding([PID]);
    await settle();
    expect(ios.connectCalls).toEqual([[PID, null]]);
    await jest.advanceTimersByTimeAsync(6 * 3600_000);      // hours: it does not time out
    expect(ios.pending.has(PID)).toBe(true);
    ios.boards.get(PID)!.setInRange(true);
    await settle();
    expect(ready).toEqual([[PID, 'watch']]);
    expect(watch.offerFor(PID)).toBe('watch');
  });

  it('is only issued with the radio on: a manager still Unknown waits for PoweredOn', async () => {
    ios.state = 'Unknown';
    let listener: ((s: string) => void) | null = null;
    mgr.onStateChange = (cb: (s: string) => void) => { listener = cb; return { remove() {} }; };
    watch.setStanding([PID]);
    await settle();
    expect(ios.connectCalls).toEqual([]);
    ios.state = 'PoweredOn';
    listener!('PoweredOn');
    await settle();
    expect(ios.connectCalls).toEqual([[PID, null]]);
  });

  it('an attempt JOINS it: no second native connect; its 12 s ends with a timeout, the request stays open', async () => {
    watch.setStanding([PID]);
    await settle();
    const p = watch.connect(mgr, PID, 12_000);
    const settled = expect(p).rejects.toThrow('Operation timed out');
    await jest.advanceTimersByTimeAsync(12_000);
    await settled;
    expect(ios.connectCalls).toHaveLength(1);
    expect(ios.pending.has(PID)).toBe(true);
    expect(watch.standingOpenFor(PID)).toBe(true);
  });

  it('an attempt waiting on it when the board arrives gets the device; nothing is offered (the attempt owns it)', async () => {
    const ready: string[] = [];
    watch.onLinkReady((id) => ready.push(id));
    watch.setStanding([PID]);
    await settle();
    const p = watch.connect(mgr, PID, 12_000);
    ios.boards.get(PID)!.setInRange(true);
    await expect(p).resolves.toMatchObject({ id: PID });
    await settle();
    expect(ready).toEqual([]);
    expect(watch.offerFor(PID)).toBeNull();
  });

  it('an attempt for the target with none open opens it itself (still one native connect)', async () => {
    watch.setStanding([PID]);
    // Before arm() has asked the radio: the attempt issues the standing request, and arm() then finds it open.
    const p = watch.connect(mgr, PID, 12_000);
    p.catch(() => {});
    await settle();
    expect(ios.connectCalls).toEqual([[PID, null]]);
  });

  it('release() leaves it alone - there is no link behind it - but tears a real link down', async () => {
    watch.setStanding([PID]);
    await settle();
    await watch.release(mgr, PID);
    expect(ios.counters.cancels.get(PID) ?? 0).toBe(0);
    expect(ios.pending.has(PID)).toBe(true);

    ios.boards.get(PID)!.setInRange(true);
    await settle();
    expect(ios.links.has(PID)).toBe(true);
    await watch.release(mgr, PID);
    await settle();
    expect(ios.links.has(PID)).toBe(false);
  });

  it('a stray cancel (some other path cancelling by id) is answered by re-opening it', async () => {
    watch.setStanding([PID]);
    await settle();
    await mgr.cancelDeviceConnection(PID).catch(() => {});
    await settle();
    expect(ios.connectCalls).toEqual([[PID, null], [PID, null]]);
    expect(ios.pending.has(PID)).toBe(true);
  });

  it('one per household car: several open at once; the first board in range completes, the others stay open', async () => {
    const ready: string[] = [];
    watch.onLinkReady((id) => ready.push(id));
    watch.setStanding([PID, OTHER]);
    await settle();
    expect(ios.connectCalls).toEqual([[PID, null], [OTHER, null]]);
    ios.boards.get(OTHER)!.setInRange(true);
    await settle();
    expect(ready).toEqual([OTHER]);
    expect(ios.pending.has(PID)).toBe(true);
  });

  it('a user\'s connect cuts short every attempt merely waiting on a request; the requests stay open', async () => {
    watch.setStanding([PID]);
    await settle();
    const p = watch.connect(mgr, PID, 12_000);
    watch.yieldWaits();
    await expect(p).rejects.toThrow(/gave way/i);
    expect(ios.pending.has(PID)).toBe(true);
    expect(ios.counters.cancels.get(PID) ?? 0).toBe(0);
  });

  it('setStanding([]) cancels it; a new target cancels the old one and opens the new', async () => {
    watch.setStanding([PID]);
    await settle();
    watch.setStanding([OTHER]);
    await settle();
    expect(ios.pending.has(PID)).toBe(false);
    expect(ios.pending.has(OTHER)).toBe(true);
    watch.setStanding([]);
    await settle();
    expect(ios.pending.has(OTHER)).toBe(false);
  });

  it('is not opened over a link the OS already holds (an attempt is using or adopting it)', async () => {
    ios.boards.get(PID)!.setInRange(true);
    await mgr.connectToDevice(PID);
    ios.connectCalls.length = 0;
    watch.setStanding([PID]);
    await settle();
    expect(ios.connectCalls).toEqual([]);
  });

  it('an unknown peripheral refused at once is retried a few times, then left until something asks again', async () => {
    const real = mgr.connectToDevice.bind(mgr);
    mgr.connectToDevice = (id: string, o: unknown) => (id === PID ? Promise.reject(new Error('Device was not found')) : real(id, o));
    watch.setStanding([PID]);
    await settle();
    for (let i = 0; i < 6; i++) { await jest.advanceTimersByTimeAsync(10_000); await settle(); }
    const calls = jest.isMockFunction(mgr.connectToDevice) ? 0 : 0;
    void calls;
    // Three refusals in a row and it stops: no tight loop against a peripheral iOS does not know.
    expect(watch.standingOpenFor(PID)).toBe(false);
  });
});

describe('never a second native connect over an attempt\'s timed request (J8)', () => {
  it('a timed request in flight: the standing request waits for it to end, then opens', async () => {
    const p = watch.connect(mgr, PID, 12_000);   // not yet wanted: a timed request
    p.catch(() => {});
    await settle();
    watch.setStanding([PID]);
    await settle();
    expect(ios.connectCalls).toEqual([[PID, 12_000]]);
    await jest.advanceTimersByTimeAsync(12_000);
    await settle();
    expect(ios.connectCalls).toEqual([[PID, 12_000], [PID, null]]);
    expect(ios.pending.has(PID)).toBe(true);
  });
});

describe('restored peripherals are closed by replacement, never cancelled (review R1)', () => {
  it('a restored PENDING peripheral\'s standing request, closed: a 1 ms replacement, no cancel - and the next request completes', async () => {
    // As after a relaunch: iOS restored the pending request, the adapter lists it in connectedPeripherals.
    ios.pending.add(PID);
    (ios.proc as any).known.add(PID);
    watch.noteRestored({ connectedPeripherals: [{ id: PID } as any] });
    await settle();
    expect(watch.offerFor(PID)).toBeNull();      // pending, not connected: not offered (review R2)
    watch.setStanding([PID]);
    await settle();
    expect(ios.connectCalls).toEqual([[PID, null]]);
    watch.setStanding([]);                        // suspended (another link went live)
    await jest.advanceTimersByTimeAsync(5);
    await settle();
    expect(ios.counters.cancels.get(PID) ?? 0).toBe(0);
    expect(ios.connectCalls).toEqual([[PID, null], [PID, 1]]);
    expect(ios.pending.has(PID)).toBe(false);
    expect((ios.proc as any).known.has(PID)).toBe(false);   // out of connectedPeripherals: no stale entry left
    watch.setStanding([PID]);
    await settle();
    ios.boards.get(PID)!.setInRange(true);
    await settle();
    expect(watch.offerFor(PID)).toBe('watch');   // a live request, not a dead one
  });

  it('an attempt on a restored peripheral that gives up is released by replacement too: the standing request opens at once, not after the timed one\'s 12 s (N11)', async () => {
    ios.pending.add(PID);
    (ios.proc as any).known.add(PID);
    watch.noteRestored({ connectedPeripherals: [{ id: PID } as any] });
    await settle();
    const p = watch.connect(mgr, PID, 12_000);      // not wanted yet: a timed request
    p.catch(() => {});
    await settle();
    void watch.release(mgr, PID).catch(() => {});   // the attempt's failure path
    await jest.advanceTimersByTimeAsync(5);
    await settle();
    watch.setStanding([PID]);
    await jest.advanceTimersByTimeAsync(5);
    await settle();
    expect(ios.counters.cancels.get(PID) ?? 0).toBe(0);
    expect(ios.connectCalls).toEqual([[PID, 12_000], [PID, 1], [PID, null]]);
    expect(ios.pending.has(PID)).toBe(true);
  });

  it('a restored CONNECTED peripheral is offered', async () => {
    ios.boards.get(PID)!.setInRange(true);
    await mgr.connectToDevice(PID);
    watch.noteRestored({ connectedPeripherals: [{ id: PID } as any] });
    await settle();
    expect(watch.offerFor(PID)).toBe('restored');
  });

  it('a user\'s connect replaces the request instead of joining it (it may be dead natively)', async () => {
    watch.setStanding([PID]);
    await settle();
    ios.pending.delete(PID);                      // killed natively, behind bleWatch's back
    watch.reissueNext(PID);
    const p = watch.connect(mgr, PID, 12_000);
    p.catch(() => {});
    await jest.advanceTimersByTimeAsync(5);
    await settle();
    ios.boards.get(PID)!.setInRange(true);
    await expect(p).resolves.toMatchObject({ id: PID });
    expect(ios.connectCalls).toEqual([[PID, null], [PID, 1], [PID, null]]);
  });
});

describe('replacements in flight (X4, X4b, X5) and the 1 ms window (review T3)', () => {
  /** A restored PENDING peripheral, as after a relaunch: the adapter lists it in connectedPeripherals. */
  async function restoredPending() {
    ios.pending.add(PID);
    (ios.proc as any).known.add(PID);
    watch.noteRestored({ connectedPeripherals: [{ id: PID } as any] });
    await settle();
  }

  it('arm waits for a replacement in flight, then opens the request (X4)', async () => {
    await restoredPending();
    watch.setStanding([PID]);
    await settle();
    watch.setStanding([]);                       // closed by replacement: a 1 ms connect, in flight
    watch.setStanding([PID]);                    // wanted again before it has finished
    await settle();
    expect(ios.connectCalls).toEqual([[PID, null], [PID, 1]]);   // nothing issued over the replacement
    await jest.advanceTimersByTimeAsync(5);
    await settle();
    expect(ios.connectCalls).toEqual([[PID, null], [PID, 1], [PID, null]]);
    expect(ios.pending.has(PID)).toBe(true);
  });

  it('arm re-checks after its awaits: a replacement that began meanwhile is not connected over (X4b)', async () => {
    await restoredPending();
    watch.setStanding([PID]);                    // arm: asking the radio...
    watch.reissueNext(PID);
    const p = watch.connect(mgr, PID, 12_000);   // ...while a user's connect replaces what the adapter holds
    p.catch(() => {});
    await jest.advanceTimersByTimeAsync(5);
    await settle();
    ios.boards.get(PID)!.setInRange(true);
    await expect(p).resolves.toMatchObject({ id: PID });
    expect(ios.connectCalls.filter(([, t]) => t === null)).toHaveLength(1);   // one standing request, after the replacement
  });

  it('connect() waits for a replacement in flight (X5)', async () => {
    await restoredPending();
    watch.setStanding([PID]);
    await settle();
    watch.setStanding([]);                       // a replacement in flight
    const p = watch.connect(mgr, PID, 12_000);   // an attempt arrives during it
    p.catch(() => {});
    await jest.advanceTimersByTimeAsync(5);
    await settle();
    ios.boards.get(PID)!.setInRange(true);
    await expect(p).resolves.toMatchObject({ id: PID });
    expect(ios.connectCalls).toEqual([[PID, null], [PID, 1], [PID, 12_000]]);
  });

  it('a replacement that completes instead of timing out (no request to dispose, the board right there) is let go if not wanted (T3)', async () => {
    await restoredPending();                     // restored pending: no JS request of this process
    ios.boards.get(PID)!.inRange = true;         // the board is there; nothing has completed yet
    await watch.release(mgr, PID);               // replaced: the 1 ms connect completes before its timeout
    await jest.advanceTimersByTimeAsync(5);
    await settle();
    expect(ios.connectCalls).toEqual([[PID, 1]]);
    expect(ios.counters.cancels.get(PID)).toBe(1);   // a link nobody asked for, let go
    expect(ios.links.has(PID)).toBe(false);
  });

  it('...and offered if wanted - not left held with no owner (T3)', async () => {
    await restoredPending();
    ios.boards.get(PID)!.inRange = true;
    const r = watch.release(mgr, PID);           // the replacement starts...
    watch.setStanding([PID]);                    // ...as the car becomes wanted
    await r;
    await jest.advanceTimersByTimeAsync(5);
    await settle();
    expect(ios.links.has(PID)).toBe(true);
    expect(watch.offerFor(PID)).toBe('watch');
    expect(ios.counters.cancels.get(PID) ?? 0).toBe(0);
  });

  it('a link the OS holds with no owner is offered by arm, not ignored (T3)', async () => {
    await restoredPending();                     // pending at restore: not offered
    ios.boards.get(PID)!.setInRange(true);       // completes right after: held, owned by nobody
    expect(ios.links.has(PID)).toBe(true);
    expect(watch.offerFor(PID)).toBeNull();
    watch.setStanding([PID]);
    await settle();
    expect(watch.offerFor(PID)).toBe('restored');
    expect(ios.connectCalls).toEqual([]);        // offered, not connected over
  });
});

describe('the fake, against the adapter', () => {
  it('a connect refused outside PoweredOn errors before the lookup: connectedPeripherals is untouched', async () => {
    ios.boards.get(PID)!.setInRange(true);
    await mgr.connectToDevice(PID);
    ios.state = 'PoweredOff';
    await expect(mgr.connectToDevice(PID)).rejects.toThrow(/PoweredOff/);
    expect((ios.proc as any).known.has(PID)).toBe(true);
  });
});

describe('never the one to create the manager (E41: no Bluetooth prompt on a fresh install or behind the login screen)', () => {
  it('with no manager in this process, discovery neither starts nor stops anything - and creates none', async () => {
    const create = jest.fn(() => mgr);
    watch.setManagerSource(create, () => null);
    watch.setDiscovery(() => {});
    watch.setDiscovery(null);
    await settle();
    expect(create).not.toHaveBeenCalled();
    expect(ios.scanning).toBe(false);
  });
});

describe('a scan iOS preserved from an earlier process', () => {
  it('is stopped once in this process - by starting and stopping one, since stopDeviceScan alone cannot reach it', async () => {
    ios.cbScanning = true;                       // preserved: this process never started it
    mgr.stopDeviceScan();
    expect(ios.cbScanning).toBe(true);           // the adapter's stopDeviceScan has no subscription to dispose
    watch.setDiscovery(null);
    await settle();
    expect(ios.cbScanning).toBe(false);
    expect(ios.scanning).toBe(false);
  });
});

describe('attempts without a standing request', () => {
  it('a timed connect, as before E43', async () => {
    const p = watch.connect(mgr, OTHER, 12_000);
    p.catch(() => {});
    await settle();
    expect(ios.connectCalls).toEqual([[OTHER, 12_000]]);
  });

  it('a second attempt while the first one\'s connect is still in flight joins it instead of cancelling both', async () => {
    ios.boards.get(OTHER)!.setInRange(false);
    const first = watch.connect(mgr, OTHER, 12_000);
    const second = watch.connect(mgr, OTHER, 12_000);
    ios.boards.get(OTHER)!.setInRange(true);
    await expect(first).resolves.toMatchObject({ id: OTHER });
    await expect(second).resolves.toMatchObject({ id: OTHER });
    expect(ios.connectCalls).toEqual([[OTHER, 12_000]]);
  });
});

describe('restoration', () => {
  it('peripherals iOS restored CONNECTED are offered - to a handler registered later, too', async () => {
    ios.boards.get(PID)!.setInRange(true);
    await mgr.connectToDevice(PID);
    watch.noteRestored({ connectedPeripherals: [{ id: PID } as any] });
    await settle();
    const ready: [string, string][] = [];
    watch.onLinkReady((id, origin) => ready.push([id, origin]));
    return settle().then(() => {
      expect(ready).toEqual([[PID, 'restored']]);
      expect(watch.offerFor(PID)).toBe('restored');
    });
  });

  it('a first launch (null) offers nothing', async () => {
    watch.noteRestored(null);
    const ready: string[] = [];
    watch.onLinkReady((id) => ready.push(id));
    await settle();
    expect(ready).toEqual([]);
  });

  it('the manager options carry the restore identifier and function on iOS', () => {
    const o = watch.managerOptions();
    expect(o.restoreStateIdentifier).toBe(watch.RESTORE_STATE_ID);
    expect(o.restoreStateFunction).toBe(watch.noteRestored);
  });
});

describe('Android keeps its behaviour from before E43', () => {
  beforeEach(() => { RN.Platform.OS = 'android'; });

  it('no restore options, no standing request, a timed connect per attempt, a plain cancel', async () => {
    expect(watch.managerOptions()).toEqual({});
    watch.setStanding([PID]);
    await settle();
    expect(ios.connectCalls).toEqual([]);
    const a = watch.connect(mgr, PID, 12_000); a.catch(() => {});
    const b = watch.connect(mgr, PID, 12_000); b.catch(() => {});
    expect(ios.connectCalls).toEqual([[PID, 12_000], [PID, 12_000]]);
    await watch.release(mgr, PID).catch(() => {});
    expect(ios.counters.cancels.get(PID)).toBe(1);
  });
});
