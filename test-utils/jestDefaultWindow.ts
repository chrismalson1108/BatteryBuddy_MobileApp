/**
 * Pins every test to an iPhone-sized window (E46 spec B.6 item 1). Without it Jest renders at 750x1334 fontScale 2
 * (@react-native/jest-preset/jest/mocks/NativeModules.js:36-53), which the 600 pt breakpoint would read as an iPad.
 * The jest.mock survives jest.resetModules() (mock factories are kept), so a test that re-requires react-native
 * after resetting still starts at 390. The direct Dimensions.set covers a module cached before the mock; the beforeEach
 * undoes any Dimensions.set a previous test left behind. It requires Dimensions directly, not 'react-native', so the
 * pure-domain test files do not load the RN index.
 *
 * `scale` stays 2, as before, so StyleSheet.hairlineWidth and the pixel rounding of existing tests do not move. Only
 * width, height and fontScale change. A test that needs another window states it with test-utils/window.ts.
 */
jest.mock('react-native/Libraries/Utilities/NativeDeviceInfo', () => {
  const w = { width: 390, height: 844, scale: 2, fontScale: 1 };
  const m = { getConstants: () => ({ Dimensions: { window: w, screen: w } }) };
  return { __esModule: true, default: m };
});

const W = { width: 390, height: 844, scale: 2, fontScale: 1 };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const D = () => require('react-native/Libraries/Utilities/Dimensions').default;
const isDefault = (m: { width: number; height: number; scale: number; fontScale: number } | undefined) =>
  m != null && m.width === W.width && m.height === W.height && m.scale === W.scale && m.fontScale === W.fontScale;
D().set({ window: { ...W }, screen: { ...W } });
// Only when a previous test moved it: Dimensions.set emits 'change' every time, and a set that changes nothing would
// wake any useWindowDimensions() a test left mounted.
beforeEach(() => {
  const d = D();
  if (!isDefault(d.get('window')) || !isDefault(d.get('screen'))) d.set({ window: { ...W }, screen: { ...W } });
});
