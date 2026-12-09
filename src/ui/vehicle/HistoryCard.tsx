/**
 * "Charge and health over time" on the vehicle screen (E46 spec A.5, A.6, A.8.2, A.9 rows 5-7 and 25).
 *
 * ⚠️ A React.memo, AND THE ONLY CONSUMER OF THE HISTORY DATA. VehicleScreen subscribes to telemetry and renders twice a
 * second while live; its chart JSX used to build new arrays every render (one with Date.now() in it), so both charts
 * rebuilt their paths twice a second. Every prop here is a stable value (memoised series, strings, booleans, the
 * memoised theme and layout, `nowMinS` that moves once a minute), and the arrays the charts draw are built here, in
 * this component's own useMemos. A telemetry frame therefore renders nothing below this line.
 *
 * ⚠️ THE PLOTTED DATA ARE UNCHANGED. The points, their gaps, the re-anchor rules (E45 A3), untilS, the y ranges and the
 * markers are exactly the screen's; this adds the frame, the shared time axis, the zone labels and the legend.
 *
 * No clock is read here: time arrives as `nowMinS` (spec B.3a, the React Compiler caches a Date.now() read).
 */
import React, { useMemo } from 'react';
import { View } from 'react-native';

import { STATUS_REPLACE_PCT, STATUS_WATCH_PCT } from '../../domain/batteryStatus';
import { SOC_LOW_PCT } from '../../domain/alerts';
import { SOH_REPLACE_BELOW, SOH_WATCH_BELOW } from '../../domain/estimation';
import {
  restedPointText, socHistoryCaption, socHistorySummary, socPointText, sohHistoryCaption, sohHistorySummary, sohPointText,
  type BatteryCount, type BatteryMarker, type SocHistory, type SohHistoryPoint, type SohTempGap,
} from '../../domain/history';
import { ChartFrame, type ChartState, type LegendItem } from '../ChartFrame';
import { TrendChart, type TrendPoint } from '../charts';
import { trendSummary } from '../chartA11y';
import { Button, Caption, Card, Heading, MoreText } from '../components';
import type { Layout } from '../layout';
import type { TrendBand, TrendMark } from '../TrendPlot';
import { chargeColor, space, type Theme } from '../theme';

/**
 * Stale-while-revalidate (spec A.6): 'loading' only until the first successful load for this board and battery;
 * 'failed' only when no load has ever succeeded (the charts are replaced); 'refreshFailed' when a reload after a success
 * failed (the charts stay, with an amber caption and Try again).
 */
export type HistoryState = 'loading' | 'ready' | 'failed' | 'refreshFailed';

const DAY_S = 86400;
const LOADING_TEXT = 'Loading history…';
const FAILED_TEXT = "Couldn't load this vehicle's history.";
export const REFRESH_FAILED_TEXT = "Couldn't refresh this vehicle's history.";
export const SOC_EMPTY_TEXT = 'Not enough readings for a chart yet. It needs two or more.';
export const SOH_PROVISIONAL_EMPTY_TEXT = 'Only an early estimate so far, not firm enough to plot.';
/** Never a promise of when or after how many starts (vehicleView.ts: a health point is drawn only where the band is known). */
export function sohEmptyText(n: number): string {
  return `No health history yet. The chart needs two health readings; there ${n === 1 ? 'is' : 'are'} ${n} so far.`;
}
export const SOC_ABOUT_LEAD = 'Measured directly means the Confirmed or Good tier; estimated means Estimated or Rough.';
export const SOC_LOW_ZONE = `Low below ${SOC_LOW_PCT} %`;

/**
 * ⚠️ E54 (Luke, 2026-12-08: "remove half of the plot because 50% below is not even on our plot"): THE CHARGE AXIS
 * STARTS AT 50 %, AND ONLY LOWER WHEN SOMETHING ON IT DOES. A fixed 0-100 axis squeezed a battery that lives at
 * 85-100 % into the top strip of the chart over an empty "Low" zone. The floor is the lowest of every plotted value,
 * shading edge and resting reading, less 5 points, rounded down to 10 and never above the Low line (SOC_LOW_PCT, 50),
 * so nothing drawn and none of the estimate's range is ever cut off: a battery that does run low gets the lower axis
 * and the Low zone back.
 */
export function socAxisFloor(values: readonly number[]): number {
  const v = values.filter(Number.isFinite);
  if (!v.length) return 0;
  return Math.max(0, Math.min(SOC_LOW_PCT, Math.floor((Math.min(...v) - 5) / 10) * 10));
}

/** The charge axis's ticks from that floor: the old ones on a full axis, else floor, middle, 100. */
export function socAxisTicks(floor: number, compact: boolean): number[] {
  if (floor <= 0) return compact ? [0, 50, 100] : [0, 25, 50, 75, 100];
  return [floor, Math.round((floor + 100) / 2), 100];
}
export const SOH_WATCH_ZONE = `Wearing below ${STATUS_WATCH_PCT} %`;
export const SOH_REPLACE_ZONE = `Replace below ${STATUS_REPLACE_PCT} %`;

function chartState(state: HistoryState, n: number): ChartState {
  if (state === 'loading') return 'loading';
  if (state === 'failed') return 'failed';
  return n >= 2 ? 'ready' : 'empty';
}

export const HistoryCard = React.memo(function HistoryCard({
  socShown, sohShown, markers, spanLabel, sohCounts, socNote, sohNote, earlierNote, zeroedFlag, frozenLeftOut, sohGaps,
  earlierHistoryFailed, pastNote, provisionalHealth, windowStartS, historyState, onRetry, t, L, nowMinS,
}: {
  socShown: SocHistory;
  sohShown: readonly SohHistoryPoint[];
  markers: readonly BatteryMarker[];
  spanLabel: (batteryId: string | undefined) => string | undefined;
  /** sohAcrossBatteries' counts (null when the chart is one battery's). */
  sohCounts: readonly BatteryCount[] | null;
  socNote: string; sohNote: string; earlierNote: string;
  zeroedFlag: boolean;
  frozenLeftOut: number;
  sohGaps: readonly SohTempGap[];
  earlierHistoryFailed: boolean;
  pastNote: string;
  /** A provisional health figure exists (the empty health chart says so, A.6). */
  provisionalHealth: boolean;
  /** Where the charge chart's own window starts (load()'s `since`); the shared axis may start earlier. */
  windowStartS: number | null;
  historyState: HistoryState;
  onRetry: () => void;
  t: Theme;
  L: Layout;
  /** The screen's useNowS(), floored to the minute, so this memo is not broken every second. */
  nowMinS: number;
}) {
  const compact = L.sizeClass === 'compact';
  const yTicks = useMemo(() => (compact ? [0, 50, 100] : [0, 25, 50, 75, 100]), [compact]);

  /* ---- State of charge (the plotted points are unchanged) ---- */
  const socData = useMemo<TrendPoint[]>(() => socShown.counted.map((p) => ({
    ...p, detail: socPointText(p), ...(p.batteryId != null ? { label: spanLabel(p.batteryId) } : {}),
  })), [socShown, spanLabel]);
  const socMarks = useMemo<TrendMark[]>(() => socShown.rested.map((r) => ({
    t: r.t, v: r.v, color: t.chartRest, ...(r.settled ? { fill: t.chartRest } : {}),
    detail: restedPointText(r), ...(r.batteryId != null ? { label: spanLabel(r.batteryId) } : {}),
  })), [socShown, spanLabel, t]);
  const socBands = useMemo<TrendBand[]>(() => [
    // The same line chargeColor uses (a figure below it is drawn in its colour on the gauge).
    { from: 0, to: SOC_LOW_PCT, color: chargeColor(t, 0), label: SOC_LOW_ZONE },
  ], [t]);
  const socShaded = useMemo(() => socShown.counted.some((p) => p.lo != null && p.hi != null), [socShown]);
  const socFloor = useMemo(() => socAxisFloor([
    ...socData.flatMap((d) => [d.v, d.lo ?? d.v, d.ilo ?? d.v]), ...socMarks.map((m) => m.v),
  ]), [socData, socMarks]);
  const socTicks = useMemo(() => socAxisTicks(socFloor, compact), [socFloor, compact]);

  /* ---- State of health ---- */
  const sohData = useMemo<TrendPoint[]>(() => sohShown.map((p) => ({
    t: p.t, v: p.soh * 100,
    detail: sohPointText(p), ...(p.batteryId != null ? { label: spanLabel(p.batteryId) } : {}),
    // The median's own precision - what the band is judged on - as the ribbon, and the line broken. The full
    // interval's lighter ribbon drew the health range, which is off the screen (E21). The line is broken where the
    // capture segment changes. The caption describes exactly these.
    ...(p.precisionLo != null && p.precisionHi != null ? { ilo: p.precisionLo * 100, ihi: p.precisionHi * 100 } : {}),
    ...(p.breakBefore ? { breakBefore: true } : {}),
  })), [sohShown, spanLabel]);
  const sohYMax = useMemo(() => Math.max(100, ...sohShown.map((p) => Math.max(p.soh, p.hi ?? 0, p.precisionHi ?? 0) * 100)), [sohShown]);
  const sohBands = useMemo<TrendBand[]>(() => [
    { from: 0, to: SOH_REPLACE_BELOW * 100, color: t.bad, label: SOH_REPLACE_ZONE },
    { from: SOH_REPLACE_BELOW * 100, to: SOH_WATCH_BELOW * 100, color: t.watch, label: SOH_WATCH_ZONE },
  ], [t]);
  // Review N2: the battery fitted now with no health figure yet - run the axis to now, so its empty stretch is as long
  // as it has really been fitted.
  const sohUntilS = sohCounts?.some((c) => c.span.current && c.n === 0) ? nowMinS : undefined;
  const sohShaded = useMemo(() => sohShown.some((p) => p.precisionLo != null && p.precisionHi != null), [sohShown]);

  /* ---- one time axis for both (A.3.3): the "New battery" markers line up ---- */
  const xDomain = useMemo<readonly [number, number] | undefined>(() => {
    const ts = [...socData.map((p) => p.t), ...socMarks.map((m) => m.t), ...sohData.map((p) => p.t)].filter(Number.isFinite);
    if (!ts.length) return undefined;
    const t0 = Math.min(...ts);
    const t1 = Math.max(...ts, ...markers.map((m) => m.t), ...(sohUntilS != null ? [sohUntilS] : []));
    return [t0, t1] as const;
  }, [socData, socMarks, sohData, markers, sohUntilS]);
  const socWindowStartS = windowStartS ?? nowMinS - 30 * DAY_S;

  /* ---- words ---- */
  const socAbout = useMemo(() => socHistoryCaption(socShown, zeroedFlag) + earlierNote + (socNote ? ` ${socNote}` : ''),
    [socShown, zeroedFlag, earlierNote, socNote]);
  const sohAbout = useMemo(() => sohHistoryCaption([...sohShown], { frozenLeftOut, gaps: sohGaps }) + earlierNote + (sohNote ? ` ${sohNote}` : ''),
    [sohShown, frozenLeftOut, sohGaps, earlierNote, sohNote]);
  // E54 (Luke: "3 sentences summary max"): each About opens with how the chart is derived; the full text is one tap on.
  const socSummary = useMemo(() => socHistorySummary(socShown, zeroedFlag), [socShown, zeroedFlag]);
  const sohSummary = useMemo(() => sohHistorySummary([...sohShown]), [sohShown]);
  const socLegend = useMemo<LegendItem[]>(() => [
    { kind: 'line', color: t.chartSeries, label: "Monitor's running estimate" },
    { kind: 'dot', color: t.chartRest, label: 'Resting reading, measured directly' },
    { kind: 'ring', color: t.chartRest, label: 'Resting reading, estimated' },
    ...(socShaded ? [{ kind: 'band' as const, color: t.chartSeries, label: "Shading: how far the monitor's estimate may be off" }] : []),
  ], [t, socShaded]);
  const sohLegend = useMemo<LegendItem[]>(() => [
    { kind: 'line', color: t.chartSeries, label: 'Health at each measured engine start' },
    ...(sohShaded ? [{ kind: 'band' as const, color: t.chartSeries, label: 'Shading: how much the readings scatter' }] : []),
  ], [t, sohShaded]);
  const markerWords = useMemo(() => markers.map((m) => ({ t: m.t, label: m.label })), [markers]);
  const socA11y = useMemo(() => trendSummary({
    title: 'State of charge', unit: '%', points: socData, seriesName: "Monitor's running estimate",
    // E54 review 7: the low zone is announced only when the axis reaches into it (with the floor at 50 it is not drawn).
    marks: socMarks, marksName: 'resting readings', markers: markerWords, zones: socFloor < SOC_LOW_PCT ? [{ label: SOC_LOW_ZONE }] : [], shaded: socShaded,
  }), [socData, socMarks, markerWords, socShaded, socFloor]);
  const sohA11y = useMemo(() => trendSummary({
    title: 'State of health', unit: '%', points: sohData, seriesName: 'Health at each measured engine start',
    markers: markerWords, zones: [{ label: SOH_WATCH_ZONE }, { label: SOH_REPLACE_ZONE }], shaded: sohShaded,
  }), [sohData, markerWords, sohShaded]);

  const socN = socShown.counted.length + socShown.rested.length;
  const sohN = sohShown.length;
  const estimate = L.innerWidth('dashboard');
  const height = L.chart.trend;

  return (
    <Card testID="vehicle-history-card">
      <Heading>Charge and health over time</Heading>
      {historyState === 'refreshFailed' ? (
        <View testID="vehicle-history-refresh-failed" style={{ marginTop: space.xs, gap: space.xs, alignItems: 'flex-start' }}>
          <Caption style={{ color: t.watchText }}>{REFRESH_FAILED_TEXT}</Caption>
          <Button label="Try again" variant="secondary" size="compact" fullWidth={false} onPress={onRetry} />
        </View>
      ) : null}
      {earlierHistoryFailed ? <Caption style={{ color: t.watchText, marginTop: space.xs }}>The earlier monitor's history could not be read, so these charts show this monitor only.</Caption> : null}
      {pastNote ? <Caption testID="vehicle-history-past-batteries-failed" style={{ color: t.watchText, marginTop: space.xs }}>{pastNote}</Caption> : null}
      <View style={{ marginTop: space.md, gap: L.sectionGap }}>
        <ChartFrame
          testID="vehicle-soc-history"
          title="State of charge" unit="%" caption="How full the battery has been."
          state={chartState(historyState, socN)} height={height} estimateWidth={estimate}
          loadingText={LOADING_TEXT} emptyText={SOC_EMPTY_TEXT} failedText={FAILED_TEXT} onRetry={historyState === 'failed' ? onRetry : undefined}
          legend={socLegend} aboutTestID="vehicle-soc-history-about-toggle"
          about={(
            <>
              <Caption testID="vehicle-soc-history-summary">{socSummary}</Caption>
              <MoreText testID="vehicle-soc-history-full-toggle" title="Full details" style={{ marginTop: space.xs }}>
                <Caption>{SOC_ABOUT_LEAD}</Caption>
                <Caption>{socAbout}</Caption>
              </MoreText>
            </>
          )}
        >
          {(width) => (
            <TrendChart
              testID="vehicle-soc-chart"
              data={socData} marks={socMarks} markers={markers}
              width={width} height={height}
              color={t.chartSeries} unit="%" yMin={socFloor} yMax={100} yTicks={socTicks}
              gapS={3 * 3600}
              bands={socBands}
              xDomain={xDomain} windowStartS={socWindowStartS}
              axisFont={L.chart.tickFont} labelFont={L.chart.labelFont} dateTicks="auto" minTickSpacing={L.chart.minTickSpacing}
              readout="top" interactive accessibilityLabel={socA11y}
            />
          )}
        </ChartFrame>
        <ChartFrame
          testID="vehicle-soh-history"
          title="State of health" unit="%" caption="Measured at engine starts that could be measured cleanly."
          state={chartState(historyState, sohN)} height={height} estimateWidth={estimate}
          loadingText={LOADING_TEXT} failedText={FAILED_TEXT} onRetry={historyState === 'failed' ? onRetry : undefined}
          emptyText={provisionalHealth ? SOH_PROVISIONAL_EMPTY_TEXT : sohEmptyText(sohN)}
          legend={sohLegend} aboutTestID="vehicle-soh-history-about-toggle"
          about={sohSummary ? (
            <>
              <Caption testID="vehicle-soh-history-summary">{sohSummary}</Caption>
              <MoreText testID="vehicle-soh-history-full-toggle" title="Full details" style={{ marginTop: space.xs }}>
                <Caption>{sohAbout}</Caption>
              </MoreText>
            </>
          ) : <Caption>{sohAbout}</Caption>}
        >
          {(width) => (
            <TrendChart
              testID="vehicle-soh-chart"
              data={sohData} markers={markers} untilS={sohUntilS}
              width={width} height={height}
              color={t.chartSeries} unit="%" yMin={0} yMax={sohYMax} yTicks={yTicks}
              bands={sohBands}
              xDomain={xDomain}
              axisFont={L.chart.tickFont} labelFont={L.chart.labelFont} dateTicks="auto" minTickSpacing={L.chart.minTickSpacing}
              readout="top" interactive accessibilityLabel={sohA11y}
            />
          )}
        </ChartFrame>
      </View>
    </Card>
  );
});
