/**
 * Developer Mode's one screen (/developer): calibration, live readout and the
 * console terminal together (Chris, 2026-10-29 - it was two screens).
 *
 * Chris's terminal requirement, verbatim in spirit: what he is typing stays
 * intact in its own input regardless of how fast data arrives, and is sent (and
 * cleared) only when he sends it; the log scrolls on its own and keeps up with
 * new output. The store rules are pinned directly; the screen is rendered to
 * pin that a reply, a calibration result or a telemetry tick never reaches the
 * input, that the input is outside BOTH scroll regions (transcript and
 * calibration), and that new output is followed only while the log is at its
 * end. Also pinned here (Chris, 2026-10-29): a connect tap is one attempt, never
 * a pile-up, and leaving Developer Mode takes one Back however many times the
 * board was reconnected.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));
/*
 * A stack router with expo-router's semantics for the four calls these screens
 * make (push, replace, back, dismissTo - "dismisses screens until the href is
 * reached; if it is not found, replaces the current screen"), so a test can
 * read the stack depth a sequence of taps leaves behind.
 */
jest.mock('expo-router', () => {
  const stack: { path: string; params: Record<string, string> }[] = [];
  const at = (href: any) => (typeof href === 'string'
    ? { path: href, params: {} as Record<string, string> }
    : { path: href.pathname as string, params: { ...(href.params ?? {}) } });
  const router = {
    push: jest.fn((h: any) => { stack.push(at(h)); }),
    replace: jest.fn((h: any) => { stack[stack.length ? stack.length - 1 : 0] = at(h); }),
    back: jest.fn(() => { stack.pop(); }),
    dismissTo: jest.fn((h: any) => {
      const { path } = at(h);
      let i = stack.length - 2;
      while (i >= 0 && stack[i].path !== path) i--;
      if (i >= 0) stack.length = i + 1; else stack[stack.length - 1] = at(h);
    }),
  };
  return {
    __stack: stack, __router: router,
    useRouter: () => router,
    useLocalSearchParams: () => stack[stack.length - 1]?.params ?? {},
  };
});
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

import { Alert, ScrollView, TextInput } from 'react-native';
import { Command } from '../src/device/contract';
import type { ConsoleReplyFlags } from '../src/device/consoleOut';
import {
  CONSOLE_REPLY_TIMEOUT_MS, appendLog, atBottom, attachConsole, receiveReply, resetDevConsole, sendDraft, setDraft,
  useDevConsole,
} from '../src/state/devConsole';
import { fixtureStore, resetFixture } from '../test-utils/storeFixture';
import { lastBenchBoard, rememberBenchBoard, resetDevMode } from '../src/state/devMode';
import { resetPushGuard } from '../src/ui/nav';

const OK: ConsoleReplyFlags = { truncated: false, refused: false, dropped: 0 };
const draft = () => useDevConsole.getState().draft;

const nav = () => require('expo-router') as { __stack: { path: string; params: Record<string, string> }[]; __router: Record<string, jest.Mock> };

beforeEach(() => {
  resetDevConsole(); resetFixture(); resetDevMode(); resetPushGuard();
  nav().__stack.length = 0;
  Object.values(nav().__router).forEach((f) => f.mockClear());
});
afterEach(() => { jest.useRealTimers(); });

describe('the draft belongs to the person typing', () => {
  it('replies, refusals, calibration results and errors never change it', () => {
    setDraft('cal vol');
    receiveReply('[   1234] status line\r\n', OK);
    receiveReply('refused: busy\r\n', { ...OK, refused: true });
    appendLog({ line: 'cal volts 12.6', detail: ['vGainPpm: 0 -> 1000'], tone: 'changed' });
    appendLog({ line: 'x', detail: ['failed'], tone: 'error' });
    expect(draft()).toBe('cal vol');
    expect(useDevConsole.getState().log).toHaveLength(4);
  });

  it('a successful send clears it; a refused or failed one keeps it for editing', async () => {
    const send = jest.fn(async () => {});
    setDraft('café');
    await sendDraft(send, '0.36.0');
    expect(send).not.toHaveBeenCalled();
    expect(draft()).toBe('café');
    expect(useDevConsole.getState().draftError).toMatch(/plain ASCII/);
    setDraft('help');
    expect(useDevConsole.getState().draftError).toBeNull();     // the next keystroke clears the error

    const failing = jest.fn(async () => { throw new Error('link lost'); });
    await sendDraft(failing, '0.36.0');
    expect(draft()).toBe('help');
    expect(useDevConsole.getState().awaiting).toBeNull();

    await sendDraft(send, '0.36.0');
    expect(send).toHaveBeenCalledWith(Command.ConsoleLine, expect.any(Uint8Array));
    expect(draft()).toBe('');
  });

  it('one line at a time: a send while a reply is in flight is ignored and the new draft kept', async () => {
    const send = jest.fn(async () => {});
    setDraft('help');
    await sendDraft(send, '0.36.0');
    expect(useDevConsole.getState().awaiting).toBe('help');
    setDraft('status');
    await sendDraft(send, '0.36.0');
    expect(send).toHaveBeenCalledTimes(1);
    expect(draft()).toBe('status');
    receiveReply('ok', OK);
    expect(useDevConsole.getState().awaiting).toBeNull();
    await sendDraft(send, '0.36.0');
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('typing the next line while the write is still going out is not wiped when it completes', async () => {
    let finish!: () => void;
    const send = jest.fn(() => new Promise<void>((r) => { finish = r; }));
    setDraft('help');
    const p = sendDraft(send, '0.36.0');
    setDraft('stat');
    finish();
    await p;
    expect(draft()).toBe('stat');
  });

  it('no reply in time unlocks Send and says why, still without touching the draft', async () => {
    jest.useFakeTimers();
    setDraft('help');
    await sendDraft(jest.fn(async () => {}), '0.36.0');
    setDraft('next');
    jest.advanceTimersByTime(CONSOLE_REPLY_TIMEOUT_MS);
    expect(useDevConsole.getState().awaiting).toBeNull();
    expect(useDevConsole.getState().log.at(-1)?.detail[0]).toMatch(/No reply in 15 s/);
    expect(draft()).toBe('next');
  });

  it('attachConsole is shared: two holders, one subscription, one delivery per reply', () => {
    let listener: ((t: string, f: ConsoleReplyFlags) => void) | null = null;
    const subs = jest.fn((cb: any) => { listener = cb; return () => { listener = null; }; });
    const transport = { subscribeConsoleOutput: subs } as any;
    const a = attachConsole(transport);
    const b = attachConsole(transport);
    expect(subs).toHaveBeenCalledTimes(1);
    listener!('x', OK);
    expect(useDevConsole.getState().log).toHaveLength(1);
    a(); a();
    expect(listener).not.toBeNull();
    b();
    expect(listener).toBeNull();
  });
});

describe('atBottom', () => {
  const ev = (y: number, h = 500, content = 2000) => ({ contentOffset: { y }, layoutMeasurement: { height: h }, contentSize: { height: content } });
  it('is true at the end and within the slack, false when scrolled up to read', () => {
    expect(atBottom(ev(1500))).toBe(true);
    expect(atBottom(ev(1460))).toBe(true);
    expect(atBottom(ev(1000))).toBe(false);
    expect(atBottom(ev(0, 500, 300))).toBe(true);      // content shorter than the view
  });
});

const findAll = (tree: ReactTestRenderer, testID: string) => tree.root.findAll((n) => n.props?.testID === testID);
/** The host-most node with this testID whose prop `p` is set (TestRenderer lists composite and host nodes alike). */
const byId = (tree: ReactTestRenderer, testID: string, p = 'onPress') => findAll(tree, testID).find((n) => n.props[p] !== undefined)!;
/** Every rendered string, in order, as one line. */
const textOf = (tree: ReactTestRenderer) => {
  const out: string[] = [];
  const walk = (n: any): void => {
    if (n == null) return;
    if (typeof n === 'string') { out.push(n); return; }
    if (Array.isArray(n)) { n.forEach(walk); return; }
    walk(n.children);
  };
  walk(tree.toJSON());
  return out.join('');
};
/** The nearest pressable above the text `label` (a scan row, "Scan again"). */
function pressableWithText(tree: ReactTestRenderer, label: string) {
  const txt = tree.root.findAll((n) => typeof n.type === 'string' && (n.children as any[]).some((c) => typeof c === 'string' && c.includes(label)))[0];
  let n: any = txt;
  while (n && typeof n.props?.onPress !== 'function') n = n.parent;
  return n;
}

describe('the /developer screen: calibration, live readout and terminal in one column', () => {
  let tree: ReactTestRenderer;
  let deliver: (text: string, flags: ConsoleReplyFlags) => void;
  const scrollToEnd = jest.fn();

  async function mount() {
    const transport: any = fixtureStore.getState().transport;
    transport.subscribeConsoleOutput = (cb: any) => { deliver = cb; return () => {}; };
    fixtureStore.setState({ connection: { phase: 'ready' } });
    const Screen = require('../src/app/developer').default;
    await act(async () => { tree = TestRenderer.create(<Screen />); });
    const log = tree.root.findAll((n) => n.type === ScrollView && n.props.testID === 'term-log')[0];
    // The test renderer has no native ScrollView; give the ref the method the screen calls.
    (log.instance ?? {}).scrollToEnd = scrollToEnd;
    return log;
  }
  const input = () => tree.root.findAll((n) => n.type === TextInput && n.props.testID === 'dev-term')[0];
  const calPanel = () => tree.root.findAll((n) => n.type === ScrollView && n.props.testID === 'dev-cal')[0];
  afterEach(async () => { await act(async () => { tree?.unmount(); }); scrollToEnd.mockClear(); });

  it('there is no separate terminal route and no "Open terminal" button', () => {
    const fs = require('fs') as typeof import('fs');
    const path = require('path') as typeof import('path');
    expect(fs.existsSync(path.join(__dirname, '../src/app/developer-terminal.tsx'))).toBe(false);
    const src = fs.readFileSync(path.join(__dirname, '../src/app/developer.tsx'), 'utf8');
    const layout = fs.readFileSync(path.join(__dirname, '../src/app/_layout.tsx'), 'utf8');
    expect(src).not.toMatch(/developer-terminal|Open terminal/);
    expect(layout).not.toMatch(/developer-terminal/);
  });

  it('the terminal input is outside both scroll regions; calibration, live numbers and terminal share the screen', async () => {
    const log = await mount();
    const cal = calPanel();
    expect(cal).toBeDefined();
    expect(log.findAll((n) => n.type === TextInput)).toHaveLength(0);
    // The calibration panel holds its own fields, never the terminal's line.
    expect(cal.findAll((n) => n.type === TextInput && n.props.testID === 'dev-term')).toHaveLength(0);
    expect(cal.findAll((n) => n.type === TextInput && n.props.testID === 'dev-volts')).toHaveLength(1);
    // The live readout is in neither scroll region, so it is always on screen.
    expect(cal.findAll((n) => n.props.testID === 'dev-live')).toHaveLength(0);
    expect(log.findAll((n) => n.props.testID === 'dev-live')).toHaveLength(0);
    expect(findAll(tree, 'dev-live').length).toBeGreaterThan(0);
    expect(textOf(tree)).toContain('19.5');
    // Bounded: the calibration panel cannot grow past a share of the column.
    const flat = [cal.props.style].flat();
    expect(flat.some((st: any) => typeof st?.maxHeight === 'number')).toBe(true);
    expect(flat.some((st: any) => st?.flexGrow === 0)).toBe(true);
  });

  it('streaming replies, calibration results and telemetry never reach the draft', async () => {
    await mount();
    await act(async () => { input().props.onChangeText('cal it'); });
    await act(async () => {
      for (let i = 0; i < 50; i++) deliver(`[ ${i}] line ${i}\r\n`, OK);
      appendLog({ line: 'cal volts 12.6', detail: ['vGainPpm: 0 -> 1000'], tone: 'changed' });
      fixtureStore.setState({ telemetry: { volts: 12.61, amps: -0.03, tempC: 24.5, uptimeMs: 1000 } });
    });
    expect(input().props.value).toBe('cal it');
    expect(textOf(tree)).toContain('[ 49] line 49');
    expect(textOf(tree)).toContain('24.5');
  });

  it('follows new output while at the end, stops when scrolled up, and Jump to latest brings it back', async () => {
    const log = await mount();
    await act(async () => { log.props.onContentSizeChange(0, 900); });
    expect(scrollToEnd).toHaveBeenCalledTimes(1);

    // Scrolled up to read: new output does not yank the view; a pill appears instead.
    await act(async () => { log.props.onScroll({ nativeEvent: { contentOffset: { y: 0 }, layoutMeasurement: { height: 400 }, contentSize: { height: 900 } } }); });
    await act(async () => { log.props.onContentSizeChange(0, 1200); });
    expect(scrollToEnd).toHaveBeenCalledTimes(1);
    const jump = tree.root.findAll((n) => n.props.testID === 'term-jump' && typeof n.props.onPress === 'function')[0];
    expect(jump).toBeDefined();
    await act(async () => { jump.props.onPress(); });
    expect(scrollToEnd).toHaveBeenCalledTimes(2);

    // Following again: the keyboard shrinking the viewport re-pins the end.
    await act(async () => { log.props.onLayout({ nativeEvent: { layout: { height: 250 } } }); });
    expect(scrollToEnd).toHaveBeenCalledTimes(3);
  });

  it('the calibration header collapses the panel, and the panel steps aside while the terminal has the keyboard', async () => {
    await mount();
    await act(async () => { byId(tree, 'dev-cal-toggle').props.onPress(); });
    expect(calPanel()).toBeUndefined();
    await act(async () => { byId(tree, 'dev-cal-toggle').props.onPress(); });
    expect(calPanel()).toBeDefined();

    // Typing in the terminal with the keyboard up: the panel is hidden, the draft untouched; blur brings it back.
    const { Keyboard } = require('react-native');
    const listeners: Record<string, () => void> = {};
    const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((ev: string, cb: () => void) => { listeners[ev] = cb; return { remove: () => {} }; }) as any);
    await act(async () => { tree.unmount(); });
    await mount();
    spy.mockRestore();
    await act(async () => { input().props.onFocus(); });
    await act(async () => { listeners.keyboardWillShow?.(); listeners.keyboardDidShow?.(); });
    expect(calPanel()).toBeUndefined();
    expect(textOf(tree)).toContain('hidden while typing');
    await act(async () => { input().props.onChangeText('stat'); });
    expect(input().props.value).toBe('stat');
    await act(async () => { input().props.onBlur(); });
    expect(calPanel()).toBeDefined();
  });

  it('a console line in flight locks the calibration buttons, and a calibration in flight locks Send', async () => {
    await mount();
    const apply = () => tree.root.findAll((n) => n.props?.testID === 'dev-temp-apply' && n.props?.disabled !== undefined)[0];
    const sendBtn = () => byId(tree, 'dev-term-send', 'disabled');
    expect(apply().props.disabled).toBe(false);
    await act(async () => { input().props.onChangeText('status'); });
    await act(async () => { await sendDraft(jest.fn(async () => {}), '0.36.0'); });
    expect(useDevConsole.getState().awaiting).toBe('status');
    expect(apply().props.disabled).toBe(true);
    await act(async () => { deliver('ok', OK); });
    expect(apply().props.disabled).toBe(false);

    // Now a calibration: Zero -> confirm; while its settle runs, Send is disabled.
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const zero = tree.root.findAll((n) => n.props?.label === 'Zero' && typeof n.props?.onPress === 'function')[0];
    await act(async () => { zero.props.onPress(); });
    const go = (alert.mock.calls.at(-1)![2] as any[]).find((b) => b.text === 'Zero');
    await act(async () => { go.onPress(); await Promise.resolve(); await Promise.resolve(); });
    expect(sendBtn().props.disabled).toBe(true);
    await act(async () => { await jest.advanceTimersByTimeAsync(1_600); });
    expect(sendBtn().props.disabled).toBe(false);
    alert.mockRestore();
  });

  it('switching to a different board clears the previous board\'s firmware and last results', async () => {
    const tr = require('../test-utils/storeFixture').fixtureTransport({ firmware: '0.36.0' });
    fixtureStore.setState({ transport: tr });
    await mount();
    expect(textOf(tree)).toContain('fw 0.36.0');
    const other = require('../test-utils/storeFixture').fixtureTransport({ firmware: '0.39.0' });
    other.readInfo = async () => { throw new Error('read failed'); };
    other.subscribeConsoleOutput = () => () => {};
    await act(async () => { fixtureStore.setState({ transport: other, activeDeviceId: 'feedfacecafe' }); });
    expect(textOf(tree)).not.toContain('fw 0.36.0');
    expect(textOf(tree)).toContain('fw —');
  });

  it('the console subscription is released when the screen goes', async () => {
    const off = jest.fn();
    const transport: any = fixtureStore.getState().transport;
    const Screen = require('../src/app/developer').default;
    transport.subscribeConsoleOutput = () => off;
    fixtureStore.setState({ connection: { phase: 'ready' } });
    await act(async () => { tree = TestRenderer.create(<Screen />); });
    expect(off).not.toHaveBeenCalled();
    await act(async () => { tree.unmount(); });
    expect(off).toHaveBeenCalledTimes(1);
  });
});

/*
 * Chris, 2026-10-29: "I often have to tap connect repeatedly before it holds",
 * and "it takes 3-4 back taps to leave". The radio itself cannot be exercised
 * here; what is pinned is the app's half: one attempt per tap, a clean state
 * after a failure, and a back stack that does not grow with reconnects.
 */
describe('Developer Mode: connecting and leaving', () => {
  const BENCH = { id: 'peripheral-bench', deviceId: 'BEEF', name: 'BBUD-BEEF', rssi: -50, kind: 'ble' as const };
  let tree: ReactTestRenderer | null = null;
  afterEach(async () => { await act(async () => { tree?.unmount(); }); tree = null; jest.useRealTimers(); });

  async function disconnected() {
    await act(async () => { fixtureStore.setState({ transport: null, connection: { phase: 'disconnected' }, activeDeviceId: null, telemetry: null }); });
  }
  async function render(path: string, Component: any) {
    await act(async () => { tree?.unmount(); });
    await act(async () => { tree = TestRenderer.create(<Component />); });
    void path;
    return tree!;
  }

  it('Reconnect is one attempt however often it is tapped, and a failure ends in "not connected" plus the reason', async () => {
    rememberBenchBoard(BENCH);
    await disconnected();
    let fail!: (e: Error) => void;
    const connectTo = fixtureStore.getState().connectTo as jest.Mock;
    connectTo.mockImplementation(() => new Promise<void>((_, rej) => { fail = rej; }));
    const t = await render('/developer', require('../src/app/developer').default);
    const btn = () => byId(t, 'dev-reconnect');
    expect(btn().props.label).toBe('Reconnect BBUD-BEEF');
    await act(async () => { btn().props.onPress(); btn().props.onPress(); btn().props.onPress(); });
    expect(connectTo).toHaveBeenCalledTimes(1);
    expect(connectTo).toHaveBeenCalledWith(expect.objectContaining({ id: 'peripheral-bench' }), null);
    expect(btn().props.loading).toBe(true);
    expect(btn().props.disabled).toBe(true);

    await act(async () => { fail(new Error('connect timed out after 35000 ms')); });
    expect(btn().props.loading).toBe(false);
    expect(btn().props.disabled).toBe(false);
    expect(textOf(t)).toContain('Could not connect: connect timed out after 35000 ms');

    // The next tap is a clean new attempt, and its start clears the old reason.
    connectTo.mockImplementation(async () => { fixtureStore.setState({ connection: { phase: 'ready' }, transport: require('../test-utils/storeFixture').fixtureTransport() }); });
    await act(async () => { btn().props.onPress(); });
    expect(connectTo).toHaveBeenCalledTimes(2);
    expect(textOf(t)).not.toContain('Could not connect');
    expect(findAll(t, 'dev-reconnect')).toHaveLength(0);
  });

  it('while the store is mid-connect (an automatic attempt), Reconnect and Pick a board are both disabled', async () => {
    rememberBenchBoard(BENCH);
    fixtureStore.setState({ transport: null, connection: { phase: 'connecting' }, activeDeviceId: null });
    const t = await render('/developer', require('../src/app/developer').default);
    expect(byId(t, 'dev-reconnect').props.disabled).toBe(true);
    expect(byId(t, 'dev-connect', 'disabled').props.disabled).toBe(true);
    await act(async () => { byId(t, 'dev-connect').props.onPress(); });
    expect(nav().__router.push).not.toHaveBeenCalled();
  });

  it('a failure reason does not outlive a connection that held, however it was made', async () => {
    rememberBenchBoard(BENCH);
    await disconnected();
    (fixtureStore.getState().connectTo as jest.Mock).mockImplementation(async () => { throw new Error('connect timed out'); });
    const t = await render('/developer', require('../src/app/developer').default);
    await act(async () => { byId(t, 'dev-reconnect').props.onPress(); });
    expect(textOf(t)).toContain('Could not connect: connect timed out');
    // Paired through the scan screen instead; later the board drops again.
    await act(async () => { fixtureStore.setState({ transport: require('../test-utils/storeFixture').fixtureTransport(), connection: { phase: 'ready' } }); });
    await disconnected();
    expect(textOf(t)).not.toContain('connect timed out');
  });

  it('a row tapped three times on the scan screen connects once', async () => {
    jest.useFakeTimers();
    nav().__stack.push({ path: '/connect', params: { devMode: '1' } });
    let finish!: () => void;
    const connectTo = fixtureStore.getState().connectTo as jest.Mock;
    connectTo.mockImplementation(() => new Promise<void>((r) => { finish = r; }));
    const t = await render('/connect', require('../src/app/connect').default);
    await act(async () => { jest.advanceTimersByTime(400); });
    const row = pressableWithText(t, 'BBUD-0203');
    expect(row).toBeDefined();
    await act(async () => { row.props.onPress(); row.props.onPress(); row.props.onPress(); });
    expect(connectTo).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); });
    expect(lastBenchBoard()?.deviceId).toBe('aabbcc010203');
  });

  it('"Scan again" is not cut short by the previous scan\'s 12 s timer', async () => {
    jest.useFakeTimers();
    nav().__stack.push({ path: '/connect', params: { devMode: '1' } });
    const t = await render('/connect', require('../src/app/connect').default);
    await act(async () => { jest.advanceTimersByTime(12_100); });
    const again = pressableWithText(t, 'Scan again');
    await act(async () => { jest.advanceTimersByTime(8_000); });
    await act(async () => { again.props.onPress(); });
    // 4 s into the new scan is 24 s after the first started: the old timer, had it survived, fired at 12 s.
    await act(async () => { jest.advanceTimersByTime(4_000); });
    expect(textOf(t)).toContain('Scanning…');
    await act(async () => { jest.advanceTimersByTime(8_100); });
    expect(textOf(t)).not.toContain('Scanning…');
  });

  it('Settings -> pair -> Developer, then three disconnect/reconnect cycles: still one Back to leave', async () => {
    jest.useFakeTimers();
    const stack = nav().__stack;
    const router = nav().__router;
    const connectTo = fixtureStore.getState().connectTo as jest.Mock;
    connectTo.mockImplementation(async (d: any) => {
      fixtureStore.setState({ transport: require('../test-utils/storeFixture').fixtureTransport(), connection: { phase: 'ready' }, activeDeviceId: d.deviceId });
    });
    const Connect = require('../src/app/connect').default;
    const Developer = require('../src/app/developer').default;
    const pickFirstRow = async () => {
      const t = await render('/connect', Connect);
      await act(async () => { jest.advanceTimersByTime(400); });
      const row = pressableWithText(t, 'BBUD-0203');
      await act(async () => { row.props.onPress(); });
    };

    // Settings (a tab) -> "Pair a board for bench calibration" -> pick -> lands on /developer.
    stack.push({ path: '/(tabs)/settings', params: {} });
    router.push({ pathname: '/connect', params: { devMode: '1' } });
    await pickFirstRow();
    expect(stack.map((s) => s.path)).toEqual(['/(tabs)/settings', '/developer']);

    for (let i = 0; i < 3; i++) {
      await disconnected();
      const dev = await render('/developer', Developer);
      // Reconnect in place: no navigation at all.
      await act(async () => { byId(dev, 'dev-reconnect').props.onPress(); });
      expect(stack.map((s) => s.path)).toEqual(['/(tabs)/settings', '/developer']);
      // And through the scan screen: back to the SAME /developer, not a new one on top.
      await disconnected();
      const dev2 = await render('/developer', Developer);
      await act(async () => { jest.advanceTimersByTime(1_000); });   // past the push guard
      await act(async () => { byId(dev2, 'dev-connect').props.onPress(); });
      expect(stack.at(-1)?.path).toBe('/connect');
      await pickFirstRow();
      expect(stack.map((s) => s.path)).toEqual(['/(tabs)/settings', '/developer']);
    }
    expect(router.replace).not.toHaveBeenCalledWith('/developer');
    router.back();
    expect(stack.map((s) => s.path)).toEqual(['/(tabs)/settings']);
  });
});

void Alert;
