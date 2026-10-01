/**
 * The account screen's two promises: "Email me a code" sends a code, and
 * "Sign out" lets go of the monitor.
 *
 * ⚠️ THE DIALOG BUTTON RE-RAN THE FAILED PASSWORD SIGN-IN. It did
 * `setPw(''); void send()`, but send() read `pw` from the render that created
 * it - still the wrong password - so it went straight back to
 * signInWithPassword, failed identically, and showed the same dialog (W2-058).
 * The branch now depends on an argument, and the decision is a pure function.
 *
 * ⚠️ SIGNING OUT UNMOUNTED THE NAVIGATOR AND NOTHING ELSE. The BLE transport,
 * the 2 Hz telemetry handler (still writing soc_state and starting location
 * tracking), the 120 s autosync interval and background location all kept
 * running behind the login screen (W2-060). Sign-out now goes through
 * disconnectByUser, whose teardown is proven below.
 */
import fs from 'fs';
import path from 'path';
import { chooseSignInPath } from '../src/lib/signInFlow';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport } from '../test-utils/fakeTransport';

describe('chooseSignInPath', () => {
  it('a cleared password on the sign-in door sends a code', () => {
    expect(chooseSignInPath({ linking: false, password: '' })).toBe('code');
  });
  it('a typed password on the sign-in door signs in with it', () => {
    expect(chooseSignInPath({ linking: false, password: 'x' })).toBe('password');
  });
  it('the link door always links, password or not', () => {
    expect(chooseSignInPath({ linking: true, password: 'secret1' })).toBe('link');
    expect(chooseSignInPath({ linking: true, password: '' })).toBe('link');
  });
});

describe('disconnectByUser tears the session down (what sign-out now calls)', () => {
  let h: StoreHarness;
  afterEach(async () => { await h?.dispose(); jest.useRealTimers(); });

  it('leaves no transport, no telemetry subscriber, no autosync timer, and tracking stopped', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    h = loadStore();
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo({ id: 'p1', deviceId: null, name: 'BBUD-96AE', rssi: null, kind: 'ble' }, null);
    expect(h.useApp.getState().transport).not.toBeNull();
    expect(fake.telemetrySubscribers).toBeGreaterThan(0);
    // The 120 s autosync interval is armed by a completed connect.
    expect(jest.getTimerCount()).toBeGreaterThan(0);

    h.fakes.tripTracker.stopTracking.mockClear();
    await h.useApp.getState().disconnectByUser();

    expect(h.useApp.getState().transport).toBeNull();
    expect(h.useApp.getState().userDisconnected).toBe(true);
    expect(fake.telemetrySubscribers).toBe(0);
    expect(h.fakes.tripTracker.stopTracking).toHaveBeenCalled();
    // Autosync interval cleared and no reconnect scheduled behind the login screen.
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('[source-text] the screens route sign-out through disconnectByUser', () => {
  const ROOT = path.join(__dirname, '..');
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

  it('account.tsx disconnects before every signOut() call, on both sign-out paths', () => {
    const code = strip(fs.readFileSync(path.join(ROOT, 'src/app/account.tsx'), 'utf8'));
    const calls = [...code.matchAll(/\bsignOut\(\)/g)];
    expect(calls.length).toBeGreaterThanOrEqual(1);
    for (const m of calls) {
      const before = code.slice(Math.max(0, m.index! - 200), m.index);
      expect(before).toMatch(/disconnectByUser\(\)/);
    }
    // The destructive (anonymous) and the recoverable confirmation both use it.
    expect(code).toMatch(/Sign out anyway[\s\S]{0,120}teardownThenSignOut\(\)/);
    expect(code).toMatch(/'Sign out', onPress[\s\S]{0,80}teardownThenSignOut\(\)/);
  });

  it('_layout.tsx disconnects on an explicit SIGNED_OUT event', () => {
    const code = strip(fs.readFileSync(path.join(ROOT, 'src/app/_layout.tsx'), 'utf8'));
    expect(code).toMatch(/SIGNED_OUT[\s\S]{0,120}disconnectByUser\(\)/);
  });

  it("the dialog's 'Email me a code' passes an empty password explicitly", () => {
    const code = strip(fs.readFileSync(path.join(ROOT, 'src/app/account.tsx'), 'utf8'));
    expect(code).toMatch(/Email me a code[\s\S]{0,120}send\(''\)/);
    // The main button must not hand its press event to send() as a password.
    expect(code).not.toMatch(/onPress=\{send\}/);
  });
});
