/**
 * Charts never take their width from the window (E46 spec A.3.1, B.4): they measure their own container.
 *
 * ⚠️ JEST NEVER FIRES onLayout, so a test renders at the estimate. That is why every caller passes
 * L.innerWidth(...) as the estimate: it is exact for a single-column card, so the first frame on a device and every
 * test render at the width the chart will have.
 */
import React, { useCallback, useState } from 'react';
import { View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';

/** Measured width with an estimate. Returns `estimate` until onLayout reports, then the measured width (floored; changes
 *  under 1 pt ignored). */
export function useContainerWidth(estimate: number): { width: number; onLayout: (e: LayoutChangeEvent) => void } {
  const [measured, setMeasured] = useState<number | null>(null);
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const w = e?.nativeEvent?.layout?.width;
    if (typeof w !== 'number' || !Number.isFinite(w) || w <= 0) return;
    const next = Math.floor(w);
    setMeasured((cur) => (cur != null && Math.abs(cur - next) < 1 ? cur : next));
  }, []);
  const fallback = Number.isFinite(estimate) ? Math.max(0, Math.floor(estimate)) : 0;
  return { width: measured ?? fallback, onLayout };
}

/** A View that measures its own width and renders children(width): the estimate first (and in Jest), then the measured width. */
export function MeasuredWidth({ estimate, style, children }: {
  estimate: number; style?: StyleProp<ViewStyle>; children: (width: number) => React.ReactNode;
}) {
  const { width, onLayout } = useContainerWidth(estimate);
  return React.createElement(View, { style, onLayout }, children(width));
}
