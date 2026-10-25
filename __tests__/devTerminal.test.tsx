/**
 * The Developer Mode terminal as a chat-style screen (/developer-terminal).
 *
 * Chris's requirement, verbatim in spirit: what he is typing stays intact in
 * its own input regardless of how fast data arrives, and is sent (and cleared)
 * only when he sends it; the log scrolls on its own and keeps up with new
 * output. The store rules are pinned directly; the screen is rendered to pin
 * that a reply, a calibration result or a telemetry tick never reaches the
 * input, that the input is outside the scrolling log, and that new output is
 * followed only while the log is at its end.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({}),
}));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

import { ScrollView, TextInput } from 'react-native';
import { Command } from '../src/device/contract';
import type { ConsoleReplyFlags } from '../src/device/consoleOut';
import {
  CONSOLE_REPLY_TIMEOUT_MS, appendLog, atBottom, attachConsole, receiveReply, resetDevConsole, sendDraft, setDraft,
  useDevConsole,
} from '../src/state/devConsole';
import { fixtureStore, resetFixture } from '../test-utils/storeFixture';

const OK: ConsoleReplyFlags = { truncated: false, refused: false, dropped: 0 };
const draft = () => useDevConsole.getState().draft;

beforeEach(() => { resetDevConsole(); resetFixture(); });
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

describe('the /developer-terminal screen', () => {
  let tree: ReactTestRenderer;
  let deliver: (text: string, flags: ConsoleReplyFlags) => void;
  const scrollToEnd = jest.fn();

  async function mount() {
    const transport: any = fixtureStore.getState().transport;
    transport.subscribeConsoleOutput = (cb: any) => { deliver = cb; return () => {}; };
    fixtureStore.setState({ connection: { phase: 'ready' } });
    const Screen = require('../src/app/developer-terminal').default;
    await act(async () => { tree = TestRenderer.create(<Screen />); });
    const log = tree.root.findAll((n) => n.type === ScrollView && n.props.testID === 'term-log')[0];
    // The test renderer has no native ScrollView; give the ref the method the screen calls.
    (log.instance ?? {}).scrollToEnd = scrollToEnd;
    return log;
  }
  const input = () => tree.root.findAll((n) => n.type === TextInput && n.props.testID === 'dev-term')[0];
  afterEach(async () => { await act(async () => { tree?.unmount(); }); scrollToEnd.mockClear(); });

  it('the input is outside the scrolling log, and incoming data never reaches its value', async () => {
    const log = await mount();
    // Not a descendant of the log's ScrollView: it cannot scroll away with it.
    expect(log.findAll((n) => n.type === TextInput)).toHaveLength(0);

    await act(async () => { input().props.onChangeText('cal it'); });
    await act(async () => {
      deliver('[   1] a\r\n[   2] b\r\n', OK);
      appendLog({ line: 'cal volts 12.6', detail: ['vGainPpm: 0 -> 1000'], tone: 'changed' });
      fixtureStore.setState({ telemetry: { volts: 12.61, amps: -0.03, tempC: 24.5, uptimeMs: 1000 } });
    });
    expect(input().props.value).toBe('cal it');
    expect(JSON.stringify(tree.toJSON())).toContain('[   1] a');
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
});
