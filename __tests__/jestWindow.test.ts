/**
 * E46 spec B.6 item 3: the Jest window is pinned to 390 x 844, fontScale 1 (test-utils/jestDefaultWindow.ts), not the
 * preset's 750 x 1334 fontScale 2, which the 600 pt breakpoint would read as an iPad.
 */
import { Dimensions, PixelRatio } from 'react-native';

import { layoutFor } from '../src/ui/layout';
import { setWindow, withWindow, WINDOWS, QA_WIDTHS } from '../test-utils/window';

describe('the default Jest window', () => {
  it('is 390 x 844, fontScale 1, scale 2 at file start', () => {
    expect(Dimensions.get('window')).toEqual({ width: 390, height: 844, scale: 2, fontScale: 1 });
    expect(Dimensions.get('screen')).toEqual({ width: 390, height: 844, scale: 2, fontScale: 1 });
    expect(PixelRatio.getFontScale()).toBe(1);
    expect(PixelRatio.get()).toBe(2);
  });

  it('is still 390 x 844 after jest.resetModules() and a fresh require of react-native', () => {
    jest.resetModules();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rn = require('react-native') as typeof import('react-native');
    expect(rn.Dimensions.get('window')).toEqual({ width: 390, height: 844, scale: 2, fontScale: 1 });
    expect(rn.PixelRatio.getFontScale()).toBe(1);
  });

  it('setWindow moves the window inside one test (part 1 of 2)', () => {
    setWindow(1032, 1376);
    expect(Dimensions.get('window')).toEqual({ width: 1032, height: 1376, scale: 2, fontScale: 1 });
    expect(Dimensions.get('screen')).toEqual({ width: 1032, height: 1376, scale: 2, fontScale: 1 });
  });

  it('does not leak a setWindow from the previous test (part 2 of 2)', () => {
    expect(Dimensions.get('window')).toEqual({ width: 390, height: 844, scale: 2, fontScale: 1 });
  });

  it('withWindow restores 390 x 844 after the callback, even when it throws', async () => {
    await expect(withWindow(744, 1133, async () => Dimensions.get('window').width)).resolves.toBe(744);
    expect(Dimensions.get('window').width).toBe(390);
    await expect(withWindow(834, 1194, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(Dimensions.get('window')).toEqual({ width: 390, height: 844, scale: 2, fontScale: 1 });
  });

  it('layoutFor reads the default window as compact (the phone), not the preset\'s iPad-sized 750', () => {
    const { width, height } = Dimensions.get('window');
    const L = layoutFor(width, height);
    expect(L.sizeClass).toBe('compact');
    expect(L.innerWidth('dashboard')).toBe(326);
    expect(layoutFor(750, 1334).sizeClass).toBe('medium');
  });

  it('names the QA windows', () => {
    expect(WINDOWS.phone).toEqual([390, 844]);
    expect(WINDOWS.narrowExpanded).toEqual([910, 1376]);
    expect(WINDOWS.ipadPro13).toEqual([1032, 1376]);
    expect(QA_WIDTHS).toEqual([390, 744, 834, 1032, 1376]);
  });
});
