/**
 * E46 P5 (spec A.3.1 "modal 560", A.8.10-A.8.12): the content column of the setup sheets (Add a monitor, Set up battery,
 * the Scan panel), and the Set up battery frame with its action row pinned above the keyboard.
 *
 * ⚠️ MEASURED FROM THE SHEET, NOT THE WINDOW. On an iPad these screens are page sheets, narrower than the window
 * (a 13" window is 1032 pt; its page sheet is about 700). The column is `width: 100%` capped at
 * MODAL_CONTENT_MAX + 2 x pad, so its content is never wider than 560 whatever the sheet measures, and the pad comes
 * from the sheet's own measured size class. Before the first layout (and in Jest, which never fires onLayout) the
 * window stands in for the sheet; on a phone the sheet IS the window.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Keyboard, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View, type LayoutChangeEvent, type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { layoutFor, MODAL_CONTENT_MAX, useLayout } from '../layout';
import { space, useTheme } from '../theme';

export interface SheetColumn {
  /** The sheet's width: measured once it has laid out, the window's before. */
  width: number;
  /** The sheet's horizontal pad, from the size class of its own width. */
  pad: number;
  /** For the ScrollView's contentContainerStyle (or any View inside the sheet): centred, content <= 560. */
  style: ViewStyle;
  /** Attach to a View (or ScrollView) that spans the sheet. */
  onLayout: (e: LayoutChangeEvent) => void;
}

const styleCache = new Map<number, ViewStyle>();
/** The column style for a pad, frozen and shared, so a re-render passes the same object. */
export function sheetColumnStyle(pad: number): ViewStyle {
  const hit = styleCache.get(pad);
  if (hit) return hit;
  const s = Object.freeze({
    width: '100%', maxWidth: MODAL_CONTENT_MAX + 2 * pad, alignSelf: 'center', paddingHorizontal: pad,
  }) as ViewStyle;
  styleCache.set(pad, s);
  return s;
}

/** The sheet column (see the file header). */
export function useSheetColumn(): SheetColumn {
  const L = useLayout();
  const [measured, setMeasured] = useState<{ width: number; height: number } | null>(null);
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const l = e?.nativeEvent?.layout;
    if (!l || !(l.width > 0) || !Number.isFinite(l.width)) return;
    const width = Math.floor(l.width);
    const height = Number.isFinite(l.height) && l.height > 0 ? Math.floor(l.height) : L.height;
    setMeasured((cur) => (cur && Math.abs(cur.width - width) < 1 && Math.abs(cur.height - height) < 1 ? cur : { width, height }));
  }, [L.height]);
  const width = measured?.width ?? L.width;
  const pad = layoutFor(width, measured?.height ?? L.height).pad;
  return { width, pad, style: sheetColumnStyle(pad), onLayout };
}

/**
 * The Set up battery frame: a scrolling form in the sheet column, and an action row (Back, Next / Finish) pinned
 * BELOW it, so the button that moves the form on stays above the keyboard rather than scrolling under it (spec A.8.11).
 *
 * ⚠️ KeyboardAvoidingView measures against the WINDOW (its frame is local, the keyboard's is in screen coordinates),
 * and a sheet starts below its header and, on an iPad, below the top of the screen. So its offset is this view's own
 * y in the window, as the Developer Mode terminal does. The home-indicator inset applies only with the keyboard down.
 */
export function SetupSheet({ children, footer, testID }: {
  children: React.ReactNode; footer?: React.ReactNode; testID?: string;
}) {
  const t = useTheme();
  const col = useSheetColumn();
  const insets = useSafeAreaInsets();
  const root = useRef<View>(null);
  const [topOffset, setTopOffset] = useState(0);
  const [kbUp, setKbUp] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => setKbUp(true));
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setKbUp(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  const onRootLayout = (e: LayoutChangeEvent) => {
    col.onLayout(e);
    root.current?.measureInWindow?.((_x, y) => { if (Number.isFinite(y)) setTopOffset(y); });
  };
  return (
    <View ref={root} testID={testID} onLayout={onRootLayout} style={{ flex: 1, backgroundColor: t.bg }}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={topOffset}
        style={{ flex: 1 }}>
        <ScrollView
          testID={testID ? `${testID}-scroll` : undefined}
          contentContainerStyle={[col.style, { paddingTop: space.lg, paddingBottom: space.xl, gap: space.md }]}
          keyboardShouldPersistTaps="handled"
        >
          {children}
        </ScrollView>
        {footer ? (
          <View
            testID={testID ? `${testID}-footer` : undefined}
            style={{
              backgroundColor: t.bg, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border,
              paddingTop: space.md, paddingBottom: kbUp ? space.md : Math.max(space.md, insets.bottom),
            }}
          >
            <View style={[col.style, { flexDirection: 'row', gap: space.md, alignItems: 'center' }]}>{footer}</View>
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </View>
  );
}
