/**
 * Touch and scrub for the interactive charts (E46 spec A.5 "Touch and scrub", A.4.5 haptics, C.5 item 2).
 *
 * A press still goes through the chart's `${testID}-plot` Pressable and its onPress (locationX), exactly as before.
 * A HORIZONTAL drag scrubs: the chart's root View carries these pan handlers, which claim the touch only once it has
 * moved 6 pt and more across than up or down, so a vertical swipe over a chart still scrolls the page. Once scrubbing
 * they refuse to hand the touch over. Releasing keeps the selection.
 *
 * ⚠️ THE RESPONDER IS CREATED ONCE, IN useState, AND READS THE CHART THROUGH A CELL SET IN useLayoutEffect - NEVER A
 * RENDER-TIME REF WRITE. The React Compiler skips a whole component that touches a ref during render ("Cannot access
 * refs during render"), and with panicThreshold NONE it does so silently: TrendChart would lose its memo slots and
 * rebuild every path on every move (__tests__/e46CompilerRatchet.test.ts). A useRef captured by the useState
 * initializer is refused too ("Passing a ref to a function may read its value during render"; checked against
 * babel-plugin-react-compiler), so the live chart is a closure cell inside the responder, set through `connect`.
 *
 * ⚠️ NO CLOCK READ (spec B.3a): the 150 ms haptic spacing runs on the touch events' own timestamps.
 */
import * as Haptics from 'expo-haptics';
import { useLayoutEffect, useState } from 'react';
import { PanResponder, type GestureResponderEvent, type GestureResponderHandlers, type PanResponderGestureState } from 'react-native';

/**
 * The one prompt for every chart that scrubs (`interactive`, and the stacked engine-start graph), and the plot's
 * accessibilityHint (A.5). charts.tsx re-exports it.
 *
 * ⚠️ IT DOES NOT SAY "DRAG" (P3 acceptance 7, spec §E.4 fallback). A.9 rows 29-30 wrote "Touch and drag to read the
 * chart.", on the condition that a rightward drag on a pushed screen scrubs rather than pops the screen. On the iOS 26
 * simulator it popped it: react-native-screens turns the native full-screen back swipe on by default from iOS 26
 * (`fullScreenSwipeEnabled`, node_modules/react-native-screens/src/types.tsx), and a JS PanResponder cannot pre-empt a
 * native recognizer. The scrub stays (a short or leftward drag works); the copy promises only the touch, which always
 * works. Put the drag wording back only together with `fullScreenGestureEnabled: false` on every screen that carries
 * an interactive chart, and the simulator check passing against it.
 */
export const CHART_TOUCH_PROMPT = 'Touch the chart to read a point.';

/** Apple's least touch target (A.5 "Readout line": its Pressable gets hitSlop up to 44 pt). */
export const MIN_TOUCH_PT = 44;

/**
 * The readout's tap-to-clear hit slop (A.5): enough to make a `boxPt`-tall line a 44-pt target, all of it on the side
 * AWAY from the plot. On the plot's side it would be useless or harmful: with readout='top' the plot is the later
 * sibling, so iOS hit-tests it first and it keeps its own touches anyway; with the readout below, slop over the plot
 * would turn the bottom of the plot into a "clear" button instead of a tap that picks a point.
 */
export function readoutHitSlop(boxPt: number, plot: 'below' | 'above'): { top: number; bottom: number } {
  const box = Number.isFinite(boxPt) && boxPt > 0 ? boxPt : 0;
  const need = Math.max(0, Math.ceil(MIN_TOUCH_PT - box));
  return plot === 'below' ? { top: need, bottom: 0 } : { top: 0, bottom: need };
}

/** A drag must move this far before it is judged horizontal or vertical (A.5). */
export const SCRUB_SLOP_PT = 6;
/** The least time between two haptic ticks (A.4.5): never one per point. */
export const HAPTIC_SPACING_MS = 150;

/** What a scrub needs from the chart, as it is drawn right now. */
export interface ScrubTarget {
  /** Select what the tap path would select at plot x `px` (the same nearestByX rule). */
  pickAt: (px: number) => void;
  /** The plot x of every haptic stop: resting-reading dots, "New battery" markers and day boundaries. */
  stopXs: () => readonly number[];
}

/** True when a drag of (dx, dy) is a horizontal scrub: past the slop, and more across than up or down. */
export function isHorizontalScrub(dx: number, dy: number, slop: number = SCRUB_SLOP_PT): boolean {
  return Number.isFinite(dx) && Number.isFinite(dy) && Math.hypot(dx, dy) >= slop && Math.abs(dx) > Math.abs(dy);
}

/** True when the cursor moving from `fromPx` to `toPx` passed a stop (a stop exactly at `toPx` counts, one at `fromPx` does not). */
export function crossedStop(fromPx: number, toPx: number, stops: readonly number[]): boolean {
  if (!Number.isFinite(fromPx) || !Number.isFinite(toPx) || fromPx === toPx) return false;
  const a = Math.min(fromPx, toPx);
  const b = Math.max(fromPx, toPx);
  return stops.some((s) => (toPx > fromPx ? s > a && s <= b : s >= a && s < b));
}

/**
 * Local midnights strictly after t0 and at or before t1 (epoch seconds): the day boundaries a scrub ticks on. Built with
 * Date arithmetic on the given times, so a DST day is 23 or 25 h. At most `cap` of them.
 */
export function dayBoundaries(t0: number, t1: number, cap = 1000): number[] {
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) return [];
  const d = new Date(t0 * 1000);
  d.setHours(0, 0, 0, 0);
  const out: number[] = [];
  for (let i = 0; i < cap + 2 && out.length < cap; i++) {
    d.setDate(d.getDate() + 1);
    const s = d.getTime() / 1000;
    if (s > t1) break;
    if (s > t0) out.push(s);
  }
  return out;
}

/** The local day an epoch second falls on, as a sortable key. */
const dayKey = (t: number) => { const d = new Date(t * 1000); return d.getFullYear() * 10_000 + d.getMonth() * 100 + d.getDate(); };

/**
 * The stops VoiceOver's increment and decrement step through (A.5): every resting reading, the first point at or after
 * each "New battery" marker, and the first point of each local day - never every raw hourly point (1,070 swipes would
 * be useless). Each stop is a real plotted item, so selecting it reads exactly what a tap on it reads. Sorted by time,
 * one per time.
 */
export function accessibilitySteps<P extends { t: number }>(points: readonly P[], rest: readonly P[], markerTs: readonly number[]): P[] {
  const pts = points.filter((p) => Number.isFinite(p.t));
  const byT = [...pts].sort((a, b) => a.t - b.t);
  const out: P[] = [...rest.filter((p) => Number.isFinite(p.t))];
  for (const m of markerTs) {
    const first = byT.find((p) => p.t >= m);
    if (first) out.push(first);
  }
  let lastDay = NaN;
  for (const p of byT) {
    const k = dayKey(p.t);
    if (k !== lastDay) { out.push(p); lastDay = k; }
  }
  out.sort((a, b) => a.t - b.t);
  return out.filter((p, i) => i === 0 || p.t !== out[i - 1].t);
}

/** The next (+1) or previous (-1) stop from a selection at time `fromT` (null: nothing selected yet). */
export function stepFrom<P extends { t: number }>(steps: readonly P[], fromT: number | null, dir: 1 | -1): P | null {
  if (!steps.length) return null;
  if (fromT == null || !Number.isFinite(fromT)) return dir > 0 ? steps[0] : steps[steps.length - 1];
  if (dir > 0) return steps.find((p) => p.t > fromT) ?? null;
  for (let i = steps.length - 1; i >= 0; i--) if (steps[i].t < fromT) return steps[i];
  return null;
}

/**
 * One haptic tick (A.4.5). Only iPhones have a Taptic Engine: on an iPad this does nothing, and nothing depends on it.
 * A failure is ignored - a missing buzz must never break a scrub.
 */
export function scrubTick(): void {
  try {
    void Haptics.selectionAsync().catch(() => undefined);
  } catch {
    /* no haptics here */
  }
}

/** The time of a touch event in ms, from the event itself (never a clock read); NaN when it carries none. */
function eventMs(e: GestureResponderEvent): number {
  const ts = Number(e?.nativeEvent?.timestamp);
  if (Number.isFinite(ts)) return ts;
  const th = (e as unknown as { touchHistory?: { mostRecentTimeStamp?: number } })?.touchHistory?.mostRecentTimeStamp;
  return Number.isFinite(th) ? Number(th) : NaN;
}

type Live = { enabled: boolean; target: ScrubTarget };

/** The responder and its session state. Module level, so the component never sees a ref (see the file comment). */
function createScrub(setScrubbing: (on: boolean) => void, tick: () => void) {
  let live: Live | null = null;
  const s = { offset: 0, lastPx: NaN, lastTickMs: -Infinity, stops: [] as readonly number[] };
  const buzz = (e: GestureResponderEvent) => {
    const now = eventMs(e);
    // With no timestamp the spacing cannot be kept, so no tick at all rather than one per move.
    if (!Number.isFinite(now) || now - s.lastTickMs < HAPTIC_SPACING_MS) return;
    s.lastTickMs = now;
    tick();
  };
  const end = () => { s.lastPx = NaN; setScrubbing(false); };
  const responder = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onStartShouldSetPanResponderCapture: () => false,
    onMoveShouldSetPanResponderCapture: () => false,
    onMoveShouldSetPanResponder: (_e: GestureResponderEvent, g: PanResponderGestureState) =>
      live?.enabled === true && isHorizontalScrub(g.dx, g.dy),
    onPanResponderGrant: (e: GestureResponderEvent) => {
      if (!live) return;
      const { pageX, locationX } = e.nativeEvent;
      // The plot's own x is the tap path's locationX; later moves are page x less this offset, which stays right when
      // the finger leaves the view it went down on.
      s.offset = Number.isFinite(pageX) && Number.isFinite(locationX) ? pageX - locationX : 0;
      s.stops = live.target.stopXs();
      s.lastPx = Number.isFinite(locationX) ? locationX : NaN;
      setScrubbing(true);
      if (Number.isFinite(s.lastPx)) live.target.pickAt(s.lastPx);
      buzz(e);
    },
    onPanResponderMove: (e: GestureResponderEvent, g: PanResponderGestureState) => {
      if (!live) return;
      const px = g.moveX - s.offset;
      if (!Number.isFinite(px)) return;
      live.target.pickAt(px);
      if (crossedStop(s.lastPx, px, s.stops)) buzz(e);
      s.lastPx = px;
    },
    // ⚠️ ONCE SCRUBBING, THE TOUCH IS NOT GIVEN UP: a scroll view asking for it mid-scrub would drop the cursor.
    onPanResponderTerminationRequest: () => false,
    onPanResponderRelease: end,
    onPanResponderTerminate: end,
  });
  return {
    panHandlers: responder.panHandlers,
    /** The chart as last drawn. Called from useLayoutEffect only. */
    connect: (next: Live) => { live = next; },
  };
}

/**
 * The scrub for one chart. `enabled` is the chart's `interactive === true`. Returns the pan handlers for the chart's
 * root View (undefined when disabled, so a chart that is not interactive has no responder at all) and whether a finger
 * is scrubbing now (the readout keeps to its reserved lines while it is).
 */
export function useChartScrub(enabled: boolean, target: ScrubTarget): { panHandlers: GestureResponderHandlers | undefined; scrubbing: boolean } {
  const [scrubbing, setScrubbing] = useState(false);
  const [scrub] = useState(() => createScrub(setScrubbing, scrubTick));
  useLayoutEffect(() => { scrub.connect({ enabled, target }); });
  return { panHandlers: enabled ? scrub.panHandlers : undefined, scrubbing };
}
