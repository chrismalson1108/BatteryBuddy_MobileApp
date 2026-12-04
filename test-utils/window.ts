/**
 * Named windows for tests (E46 spec B.6 item 2). Every test starts at 390 x 844, fontScale 1
 * (test-utils/jestDefaultWindow.ts); a test that needs another width states it here. useLayout() falls back to
 * useWindowDimensions() in Jest (nothing fires onLayout), so setWindow drives it.
 */
export const WINDOWS = {
  slideOver: [320, 1000],
  phone: [390, 844],
  iphone17: [402, 874],
  ipadMini: [744, 1133],
  ipadPro11: [834, 1194],
  narrowExpanded: [910, 1376],
  ipadPro13: [1032, 1376],
  ipadPro13Landscape: [1376, 1032],
} as const;

/** The widths the QA plan renders every screen at (spec D.1). */
export const QA_WIDTHS = [390, 744, 834, 1032, 1376] as const;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const dimensions = () => require('react-native/Libraries/Utilities/Dimensions').default;

/** Dimensions.set for window and screen, fontScale 1, scale 2. Undone before the next test by jestDefaultWindow. */
export function setWindow(width: number, height: number): void {
  const w = { width, height, scale: 2, fontScale: 1 };
  dimensions().set({ window: w, screen: { ...w } });
}

/** Runs `fn` at width x height, then restores 390 x 844, whether `fn` resolves or throws. */
export async function withWindow<T>(width: number, height: number, fn: () => Promise<T>): Promise<T> {
  setWindow(width, height);
  try {
    return await fn();
  } finally {
    setWindow(WINDOWS.phone[0], WINDOWS.phone[1]);
  }
}
