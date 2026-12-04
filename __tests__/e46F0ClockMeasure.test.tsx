/**
 * E46 spec B.3a and B.4: useNowS keeps the clock in STATE (so a compiled component recomputes what it derives from
 * it), refreshed every tick and on returning to the foreground; useContainerWidth renders the estimate until the
 * container reports its width, then the measured width.
 */
import React from 'react';
import { AppState, Text } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { useNowS } from '../src/ui/clock';
import { MeasuredWidth, useContainerWidth } from '../src/ui/measure';

describe('useNowS', () => {
  let listeners: ((s: string) => void)[] = [];
  beforeEach(() => {
    listeners = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_t: string, cb: (s: string) => void) => {
      listeners.push(cb);
      return { remove: () => { listeners = listeners.filter((l) => l !== cb); } };
    }) as never);
  });
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

  function Probe({ tickMs }: { tickMs?: number }) {
    const nowS = useNowS(tickMs);
    return <Text testID="now">{String(nowS)}</Text>;
  }
  const shown = (tree: ReactTestRenderer) => Number(tree.root.findByProps({ testID: 'now' }).props.children);

  it('starts at the current second and moves every tick (default one minute)', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-02T18:00:00Z') });
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<Probe />); });
    const t0 = Date.parse('2026-12-02T18:00:00Z') / 1000;
    expect(shown(tree)).toBe(t0);
    await act(async () => { jest.advanceTimersByTime(59_000); });
    expect(shown(tree)).toBe(t0);
    await act(async () => { jest.advanceTimersByTime(1_000); });
    expect(shown(tree)).toBe(t0 + 60);
    await act(async () => { tree.unmount(); });
  });

  it('refreshes when the app returns to the foreground, and stops its interval on unmount', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-02T18:00:00Z') });
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<Probe tickMs={3_600_000} />); });
    const t0 = shown(tree);
    // The phone slept for 25 minutes: no interval fired, the clock jumped.
    jest.setSystemTime(new Date('2026-12-02T18:25:00Z'));
    await act(async () => { listeners.forEach((l) => l('active')); });
    expect(shown(tree)).toBe(t0 + 25 * 60);
    const cleared = jest.spyOn(global, 'clearInterval');
    await act(async () => { tree.unmount(); });
    expect(listeners).toHaveLength(0);
    expect(cleared).toHaveBeenCalled();
  });
});

describe('useContainerWidth / MeasuredWidth', () => {
  function Probe({ estimate }: { estimate: number }) {
    const { width, onLayout } = useContainerWidth(estimate);
    return <Text testID="w" onLayout={onLayout}>{String(width)}</Text>;
  }
  const w = (tree: ReactTestRenderer) => tree.root.findByProps({ testID: 'w' }).props.children as string;
  const layout = async (tree: ReactTestRenderer, width: number) => {
    await act(async () => { tree.root.findByProps({ testID: 'w' }).props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 10 } } }); });
  };

  it('renders the estimate (floored) until onLayout, then the measured width; under 1 pt is not a change', async () => {
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<Probe estimate={326.7} />); });
    expect(w(tree)).toBe('326');
    await layout(tree, 474.4);
    expect(w(tree)).toBe('474');
    await layout(tree, 474.9);
    expect(w(tree)).toBe('474');
    await layout(tree, 0);
    expect(w(tree)).toBe('474');
    await act(async () => { tree.unmount(); });
  });

  it('MeasuredWidth hands children the estimate in Jest (nothing fires onLayout)', async () => {
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<MeasuredWidth estimate={326}>{(width) => <Text testID="m">{String(width)}</Text>}</MeasuredWidth>); });
    expect(tree.root.findByProps({ testID: 'm' }).props.children).toBe('326');
    await act(async () => { tree.unmount(); });
  });
});
