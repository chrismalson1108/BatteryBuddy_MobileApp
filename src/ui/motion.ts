/**
 * Motion (E46 spec A.4.5). Quiet by default: disclosures ease open, the live dot breathes, and nothing else moves.
 *
 * ⚠️ NEVER ANIMATED: gauge arcs, numbers, chart drawing, status colours. A number that counts up passes through values
 * that were never measured.
 *
 * ⚠️ OFF IN JEST (process.env.JEST_WORKER_ID) as well as under Reduce Motion. Twenty screen tests run fake timers; a
 * looping animation or a pending layout animation there is a timer nobody advances.
 */
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, LayoutAnimation } from 'react-native';

const inJest = () => typeof process !== 'undefined' && !!process.env?.JEST_WORKER_ID;

/**
 * Reduce Motion as last reported, for animateLayout (a plain function, so it cannot use a hook). Subscribed once, on
 * first use; until the first answer arrives it is treated as ON, so the first toggle never animates against the
 * person's setting.
 */
let reduceMotionNow = true;
let subscribed = false;
function watchReduceMotion(): void {
  if (subscribed) return;
  subscribed = true;
  try {
    AccessibilityInfo.isReduceMotionEnabled?.().then((v) => { reduceMotionNow = !!v; }, () => {});
    AccessibilityInfo.addEventListener?.('reduceMotionChanged', (v: boolean) => { reduceMotionNow = !!v; });
  } catch {
    // No accessibility module: stay still.
  }
}

/** LayoutAnimation easeInEaseOut, 200 ms, before the next layout; a no-op under Reduce Motion or in Jest. */
export function animateLayout(): void {
  if (inJest()) return;
  watchReduceMotion();
  if (reduceMotionNow) return;
  try {
    LayoutAnimation.configureNext({ ...LayoutAnimation.Presets.easeInEaseOut, duration: 200 });
  } catch {
    // An animation is never worth an error.
  }
}

/** AccessibilityInfo.isReduceMotionEnabled(), kept current through its change listener. */
export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled?.().then((v) => { if (alive) setReduce(!!v); }, () => {});
    const sub = AccessibilityInfo.addEventListener?.('reduceMotionChanged', (v: boolean) => { if (alive) setReduce(!!v); });
    return () => { alive = false; sub?.remove?.(); };
  }, []);
  return reduce;
}

/**
 * The live-dot pulse: opacity 1 -> 0.4 -> 1 over 1.4 s with the native driver while `on`; a constant 1 under Reduce
 * Motion or in Jest.
 * ⚠️ useState(() => new Animated.Value(1))[0], NEVER useRef(...).current: a render-time ref read makes the React
 * Compiler skip the whole component (spec B.3a).
 */
export function usePulse(on: boolean): Animated.Value {
  const value = useState(() => new Animated.Value(1))[0];
  const reduce = useReduceMotion();
  const run = on && !reduce && !inJest();
  useEffect(() => {
    if (!run) {
      value.stopAnimation();
      value.setValue(1);
      return undefined;
    }
    const half = 700;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(value, { toValue: 0.4, duration: half, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      Animated.timing(value, { toValue: 1, duration: half, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
    ]));
    loop.start();
    return () => { loop.stop(); value.setValue(1); };
  }, [run, value]);
  return value;
}
