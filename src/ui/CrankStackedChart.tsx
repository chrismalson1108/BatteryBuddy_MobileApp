import React, { useMemo, useState } from 'react';
import { Pressable, Text, View, useWindowDimensions, type AccessibilityActionEvent, type GestureResponderEvent } from 'react-native';
import Svg, { Circle, Line, Path, Rect, Text as SvgText } from 'react-native-svg';

import { INRUSH_MS } from '../domain/crankQuality';
import type { WaveformPoint } from '../device/contract';
import { CHART_TOUCH_PROMPT, readoutHitSlop, useChartScrub } from './chartScrub';
import { space, type as T, useTheme } from './theme';
import { axisText, chartFontScale, labelText, labelW, placeXLabels, type AxisText, type LabelText, type XLabel } from './TrendPlot';

/**
 * The engine-start graph, stacked (E46 spec A.5 "Engine-start graph", A.8.3; P6 in the principles): battery voltage on
 * top, the current the starter drew below, on ONE time axis, so the voltage dip and the current that caused it line up
 * in one glance - the project's simultaneous-sampling argument, made visible.
 *
 * ⚠️ THE SAME-INSTANT LINE IS DRAWN FROM `sameInstant` AND NOTHING ELSE. That is the monitor's own same-conversion pair
 * (event.vMin, |event.iAtVmin|, event.tVminMs), which the screen passes only when the firmware saved it and the trace
 * agrees with it within its resolution. This chart is not even given vMin or iPeak: it cannot make a pair up, and never
 * from crankFormula(event).atDipA, which falls back to the PEAK current when iAtVmin is null (crankShown.ts:194). With
 * sameInstant null there is no line, no pair of dots and no "same instant" words - only `noLineReason`, saying why.
 *
 * The current panel plots current DRAWN, positive upward (plotted value = -amps): the starter's draw rises, and current
 * into the battery plots below zero.
 */

/** The panels at compact (A.3.3): voltage 150 + gap 8 + current 100. Screens pass L.chart.crank*. */
export const CRANK_PANELS_DEFAULT = { voltage: 150, current: 100, gap: 8 } as const;

export interface SameInstant { volts: number; amps: number; tMs: number }
export interface Judged { fromMs: number; toMs: number; avgV: number }

/** "{volts} V · {amps} A at the same instant", the monitor's own pair to its printed precision. */
export const sameInstantText = (s: SameInstant) => `${s.volts.toFixed(2)} V · ${s.amps.toFixed(0)} A at the same instant`;
/** "Judged here: average {avgV} V" - the mean isWeakCrank judged, over the window it judged. */
export const judgedText = (avgV: number) => `Judged here: average ${avgV.toFixed(2)} V`;
export const INRUSH_TEXT = 'Starter kicking in (not judged)';

/** Where INRUSH_TEXT may break: "Starter kicking in" / "(not judged)", never "Starter kicking" / "in (not judged)". */
export const INRUSH_CHUNKS = ['Starter', 'kicking in', '(not judged)'] as const;

/**
 * Chunks joined by spaces into the fewest lines (at most `maxLines`) each no wider than `room`, or null when they
 * cannot fit that way. Greedy: each line takes as many chunks as fit.
 */
export function wrapLabel(chunks: readonly string[], room: number, charW: number, maxLines = 3): string[] | null {
  const words = chunks;
  const lines: string[] = [];
  let cur = '';
  for (const word of words) {
    const next = cur ? `${cur} ${word}` : word;
    if (labelW(next, charW) <= room) { cur = next; continue; }
    if (!cur) return null;              // one word wider than the room
    lines.push(cur);
    cur = word;
    if (labelW(cur, charW) > room) return null;
  }
  if (cur) lines.push(cur);
  return lines.length <= maxLines ? lines : null;
}
export const CRANK_VOLTAGE_TITLE = 'Voltage, V';
export const CRANK_CURRENT_TITLE = 'Current drawn, A';

/** Current drawn, as the scrub says it: "871 A drawn", or "12 A into the battery" when it charged. Never "-0". */
export function drawnText(amps: number): string {
  const r = Math.round(-amps);
  if (r === 0) return '0 A drawn';
  return r > 0 ? `${r} A drawn` : `${-r} A into the battery`;
}

/** The scrub readout: "212 ms · 7.67 V · 871 A drawn". */
export const crankPointText = (p: WaveformPoint) => `${Math.round(p.tMs)} ms · ${p.volts.toFixed(2)} V · ${drawnText(p.amps)}`;

/** Ticks at a nice step (1, 2, 2.5 or 5 x 10^k) giving at most `maxTicks` in [lo, hi]. */
export function niceTicks(lo: number, hi: number, maxTicks: number): { ticks: number[]; step: number } {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) return { ticks: Number.isFinite(lo) ? [lo] : [], step: 1 };
  const n = Math.max(1, Math.floor(maxTicks));
  const raw = (hi - lo) / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  let step = 10 * mag;
  for (const m of [1, 2, 2.5, 5, 10]) {
    const s = m * mag;
    if (Math.floor(hi / s) - Math.ceil(lo / s) + 1 <= n) { step = s; break; }
  }
  const ticks: number[] = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + 1e-9; k++) ticks.push(Number((k * step).toFixed(6)));
  return { ticks, step };
}

/** Decimals that print every multiple of `step` exactly (2.5 -> 1, 0.25 -> 2, 500 -> 0). */
export function stepDecimals(step: number): number {
  for (let d = 0; d < 4; d++) if (Math.abs(Math.round(step * 10 ** d) - step * 10 ** d) < 1e-9) return d;
  return 4;
}

/** The nearest sample to time `ms` (points sorted by tMs, as the monitor stores them). */
export function nearestSample(points: readonly WaveformPoint[], ms: number): WaveformPoint | null {
  if (!points.length || !Number.isFinite(ms)) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].tMs < ms) lo = mid; else hi = mid;
  }
  return Math.abs(points[lo].tMs - ms) <= Math.abs(points[hi].tMs - ms) ? points[lo] : points[hi];
}

interface CrankGeometry {
  points: readonly WaveformPoint[];
  width: number; height: number;
  ax: AxisText; lt: LabelText;
  padL: number; w: number;
  tA: number; tB: number;
  x: (ms: number) => number;
  vTop: number; vPlotTop: number; vPlotBottom: number; yV: (v: number) => number; vTicks: number[]; vLabel: (v: number) => string;
  cTop: number; cPlotTop: number; cPlotBottom: number; yC: (drawn: number) => number; cTicks: number[];
  judgedRowY: number;
  /**
   * The "Starter kicking in (not judged)" label: `beside` - its lines end just left of the dashed inrush mark, the
   * first in the bar's own row, so it reads as the mark's label and never sits under the judged bar (E46 QA defect 4);
   * `legend` - the last resort when even three lines do not fit left of the mark (the dip near the trace's left edge,
   * Silverback Corolla start #66): NOT in the plot at all, but a dashed-line entry in the legend under the graph.
   * ⚠️ NEVER A ROW UNDER THE BAR: the old `below` fallback put "Starter kicking in (not judged)" directly under the
   * grey "Judged here" bar, where it read as the bar's own caption - the opposite of what it says (QA pass 2).
   */
  inrush: { mode: 'beside' | 'legend'; lines: string[]; firstRowY: number } | null;
  xLabels: XLabel[];
  floorV: number | null;
  judged: Judged | null;
  sameInstant: SameInstant | null;
  lowest: WaveformPoint;
}

function crankGeometry(
  points: readonly WaveformPoint[], width: number, panels: { voltage: number; current: number; gap: number },
  floorV: number | undefined, axisFont: number | undefined, fontScale: number, judged: Judged | null, sameInstant: SameInstant | null,
): CrankGeometry | null {
  if (points.length < 2) return null;
  const scale = chartFontScale(fontScale);
  const vs = points.map((p) => p.volts);
  const floor = floorV != null && Number.isFinite(floorV) ? floorV : null;
  // Pad around the actual excursion so the dip fills the panel, and always take in the minimum line.
  const vLo = Math.min(...vs, floor ?? Infinity) - 0.4;
  const vHi = Math.max(...vs) + 0.3;
  const drawn = points.map((p) => -p.amps);
  const dMax = Math.max(0, ...drawn);
  const dMin = Math.min(0, ...drawn);
  const dHi = dMax > 0 ? dMax * 1.08 : 1;
  const dLo = dMin < 0 ? dMin * 1.08 : 0;
  const lt = labelText(axisFont, scale);
  // Room for 3 voltage ticks in the smallest panel; the current panel gets 2-3.
  const vT = niceTicks(vLo, vHi, 3);
  // The decimals follow the step: a 2.5 V step labelled to whole volts printed 12.5 as "13" (seen on the simulator).
  const vLabel = (v: number) => v.toFixed(stepDecimals(vT.step));
  const cT = niceTicks(dLo, dHi, 2);
  const cLabel = (a: number) => a.toFixed(0);
  const maxChars = Math.max(...vT.ticks.map((v) => vLabel(v).length), ...cT.ticks.map((a) => cLabel(a).length));
  const ax = axisText(axisFont, { padL: 38, padB: 24, tickDy: 4, xLabelInset: 6 }, maxChars, scale);
  const padL = ax.padL;
  const padR = 10;
  const w = Math.max(80, width - padL - padR);
  const tA = Math.min(...points.map((p) => p.tMs));
  const tB = Math.max(...points.map((p) => p.tMs));
  const span = tB - tA || 1;
  const x = (ms: number) => padL + ((ms - tA) / span) * w;

  const ok = (j: Judged | null) => j != null && [j.fromMs, j.toMs, j.avgV].every(Number.isFinite) && j.toMs > j.fromMs;
  const vTop0 = 0;
  const jd = ok(judged) ? judged : null;
  // The header of the voltage panel: its title; then, when something was judged, the bracket in its own row, with the
  // "Starter kicking in" label ending just left of its dashed mark - wrapped onto the rows under it when one line does
  // not fit. The header rows are above the plot, so the label may use the y-label gutter (from x = 2).
  // ⚠️ NEVER UNDER THE JUDGED BAR when it can be helped (E46 QA defect 4): started at the mark and run rightward, the
  // label sat under the grey bar and read as the bar's caption - "not judged" under "Judged here".
  const rowH = lt.rowH;
  let headerRows = 1;
  let inrush: CrankGeometry['inrush'] = null;
  if (jd) {
    headerRows = 2;
    const roomLeft = x(Math.max(tA, jd.fromMs - INRUSH_MS)) - 3 - 2;
    const lines = wrapLabel(INRUSH_CHUNKS, roomLeft, lt.charW);
    if (lines) { inrush = { mode: 'beside', lines, firstRowY: vTop0 + rowH }; headerRows = 1 + lines.length; }
    else inrush = { mode: 'legend', lines: [INRUSH_TEXT], firstRowY: vTop0 + rowH };
  }
  const vTop = vTop0;
  const vPlotTop = vTop + headerRows * rowH + 4;
  const vPlotBottom = vTop + panels.voltage;
  const cTop = vPlotBottom + panels.gap;
  const cPlotTop = cTop + rowH + 4;
  const cPlotBottom = cTop + panels.current;
  const height = cPlotBottom + ax.padB;
  const vH = Math.max(10, vPlotBottom - vPlotTop);
  const cH = Math.max(10, cPlotBottom - cPlotTop);
  const yV = (v: number) => vPlotTop + vH - ((v - vLo) / (vHi - vLo)) * vH;
  const yC = (d: number) => cPlotTop + cH - ((d - dLo) / ((dHi - dLo) || 1)) * cH;

  const tT = niceTicks(tA, tB, Math.max(2, Math.min(8, Math.floor(w / 70))));
  const xLabels = placeXLabels(
    tT.ticks.map((ms, i) => ({ x: x(ms), label: i === tT.ticks.length - 1 ? `${ms} ms` : `${ms}` })), ax.fs, padL, padL + w,
  );
  const si = sameInstant != null && [sameInstant.volts, sameInstant.amps, sameInstant.tMs].every(Number.isFinite)
    && sameInstant.tMs >= tA && sameInstant.tMs <= tB ? sameInstant : null;
  let lowest = points[0];
  for (const p of points) if (p.volts < lowest.volts) lowest = p;

  return {
    points, width, height, ax, lt, padL, w, tA, tB, x,
    vTop, vPlotTop, vPlotBottom, yV, vTicks: vT.ticks, vLabel,
    cTop, cPlotTop, cPlotBottom, yC, cTicks: cT.ticks,
    judgedRowY: vTop + rowH, inrush,
    xLabels, floorV: floor, judged: jd, sameInstant: si, lowest,
  };
}

/** The two panels, everything but the cursor. A React.memo whose props never include the selection (C.5 item 1). */
const CrankStackedPlot = React.memo(function CrankStackedPlot({ geo }: { geo: CrankGeometry }) {
  const t = useTheme();
  const { points, width, height, ax, lt, padL, w, x, yV, yC, vTicks, vLabel, cTicks, judged, sameInstant, floorV } = geo;
  const tickColor = ax.color(t);
  const right = padL + w;
  const pathV = points.map((p, i) => `${i ? 'L' : 'M'} ${x(p.tMs).toFixed(1)} ${yV(p.volts).toFixed(1)}`).join(' ');
  const pathC = points.map((p, i) => `${i ? 'L' : 'M'} ${x(p.tMs).toFixed(1)} ${yC(-p.amps).toFixed(1)}`).join(' ');
  const areaC = `${pathC} L ${x(geo.tB).toFixed(1)} ${yC(0).toFixed(1)} L ${x(geo.tA).toFixed(1)} ${yC(0).toFixed(1)} Z`;
  const rowText = (rowTop: number) => rowTop + lt.labelDy;

  // The judged bracket and its label, kept inside the plot's width.
  let bracket: React.ReactNode = null;
  if (judged) {
    const bx0 = Math.max(padL, x(judged.fromMs));
    const bx1 = Math.min(right, x(judged.toMs));
    const label = judgedText(judged.avgV);
    // ⚠️ THE WORDS GO IN THE TITLE ROW, starting over the bar's left end: a judged window is often narrower than its
    // label (Luke v2.2 start #82: 123 pt for ~180 pt of words), and inside the bar's row its end cap cut the number.
    const lw = labelW(label, lt.charW);
    const titleRight = 2 + labelW(CRANK_VOLTAGE_TITLE, lt.charW) + 8;
    const lx = Math.max(bx0, titleRight);
    const anchorStart = lx + lw <= right;
    const inrushX0 = Math.max(padL, x(judged.fromMs - INRUSH_MS));
    const inrushX1 = Math.max(inrushX0, bx0 - 1);
    const rowTop = geo.judgedRowY;
    const rowMid = rowTop + lt.rowH / 2;
    bracket = (
      <>
        {/* ⚠️ THE END CAPS STAY INSIDE THE BAR'S OWN ROW: run down to the plot they cut through the bracket's words and
            the "Starter kicking in" row under it (seen on the simulator). */}
        {bx1 > bx0 ? (
          <>
            <Rect testID="crank-judged-bracket" x={bx0} y={rowTop + 1} width={bx1 - bx0} height={lt.rowH - 2} fill={t.surfaceAlt} />
            <Line x1={bx0} y1={rowTop + 1} x2={bx0} y2={rowTop + lt.rowH - 1} stroke={t.textDim} strokeWidth={1} />
            <Line x1={bx1} y1={rowTop + 1} x2={bx1} y2={rowTop + lt.rowH - 1} stroke={t.textDim} strokeWidth={1} />
          </>
        ) : null}
        <SvgText testID="crank-judged-label" x={anchorStart ? lx : right} y={rowText(geo.vTop)} fontSize={lt.fontSize} fontWeight="600"
          fill={t.text} textAnchor={anchorStart ? 'start' : 'end'}>{label}</SvgText>
        {/* The first INRUSH_MS after the lowest point: not judged (crankQuality.ts:1-25). */}
        <Line x1={inrushX0} y1={rowMid} x2={inrushX1} y2={rowMid} stroke={t.textDim} strokeWidth={1} strokeDasharray="2 2" />
        {geo.inrush?.mode === 'beside'
          ? geo.inrush.lines.map((line, i) => (
            <SvgText key={`inrush${i}`} testID="crank-inrush-label" x={inrushX0 - 3} y={rowText(geo.inrush!.firstRowY + i * lt.rowH)}
              fontSize={lt.fontSize} fill={t.textDim} textAnchor="end">{line}</SvgText>
          ))
          : null}
      </>
    );
  }

  return (
    <Svg width={width} height={height}>
      {/* The same-instant line goes UNDER the traces: drawn over them, it hid the ~1-pt-wide dip it marks (simulator). */}
      {sameInstant ? (
        <Line testID="crank-same-instant-line" x1={x(sameInstant.tMs)} y1={geo.vPlotTop} x2={x(sameInstant.tMs)} y2={geo.cPlotBottom} stroke={t.text} strokeWidth={1} />
      ) : null}

      {/* Voltage panel */}
      <SvgText x={2} y={rowText(geo.vTop)} fontSize={lt.fontSize} fontWeight="600" fill={t.textDim}>{CRANK_VOLTAGE_TITLE}</SvgText>
      {vTicks.map((v) => (
        <React.Fragment key={`v${v}`}>
          <Line x1={padL} y1={yV(v)} x2={right} y2={yV(v)} stroke={t.chartGrid} strokeWidth={1} />
          <SvgText x={padL - 6} y={yV(v) + ax.tickDy} fontSize={ax.fontSize} fill={tickColor} textAnchor="end">{vLabel(v)}</SvgText>
        </React.Fragment>
      ))}
      {bracket}
      {/* the 9.6 V minimum - the single most quoted number in battery testing */}
      {floorV != null ? (
        <>
          <Line testID="crank-floor-line" x1={padL} y1={yV(floorV)} x2={right} y2={yV(floorV)} stroke={t.bad} strokeWidth={1} strokeDasharray="4 3" />
          {/* ⚠️ ONE STRING: two text runs under textAnchor="end" are each anchored on the device and overprint ("V mi9.6mum"). */}
          <SvgText testID="crank-floor-label" x={right - 3} y={yV(floorV) - 4} fontSize={ax.fontSize} fill={t.badText} textAnchor="end">{`${floorV.toFixed(1)} V minimum`}</SvgText>
        </>
      ) : null}
      <Path d={pathV} stroke={t.chartSeries} strokeWidth={2.2} fill="none" strokeLinejoin="round" strokeLinecap="round" />

      {/* Current panel: current drawn, positive up */}
      {/* On the card's own colour: the same-instant line, painted first, runs through this row (simulator). */}
      <Rect x={0} y={geo.cTop} width={labelW(CRANK_CURRENT_TITLE, lt.charW) + 4} height={lt.rowH} fill={t.surface} />
      <SvgText x={2} y={rowText(geo.cTop)} fontSize={lt.fontSize} fontWeight="600" fill={t.textDim}>{CRANK_CURRENT_TITLE}</SvgText>
      {cTicks.map((a) => (
        <React.Fragment key={`c${a}`}>
          <Line x1={padL} y1={yC(a)} x2={right} y2={yC(a)} stroke={t.chartGrid} strokeWidth={1} />
          <SvgText x={padL - 6} y={yC(a) + ax.tickDy} fontSize={ax.fontSize} fill={tickColor} textAnchor="end">{a.toFixed(0)}</SvgText>
        </React.Fragment>
      ))}
      <Path d={areaC} fill={t.chartSeries2} opacity={0.12} />
      <Path d={pathC} stroke={t.chartSeries2} strokeWidth={1.8} fill="none" strokeLinejoin="round" />

      {/* The same instant: the monitor's own pair, through both panels. Only when it was given. */}
      {sameInstant ? (
        <>
          <Circle testID="crank-same-instant-volts" cx={x(sameInstant.tMs)} cy={yV(sameInstant.volts)} r={4} fill={t.bad} stroke={t.surface} strokeWidth={1.5} />
          <Circle testID="crank-same-instant-amps" cx={x(sameInstant.tMs)} cy={yC(sameInstant.amps)} r={4} fill={t.chartSeries2} stroke={t.surface} strokeWidth={1.5} />
        </>
      ) : (
        // The trace's own lowest sample: a point of the trace, not a pair.
        <Circle testID="crank-lowest" cx={x(geo.lowest.tMs)} cy={yV(geo.lowest.volts)} r={4} fill={t.bad} stroke={t.surface} strokeWidth={1.5} />
      )}

      {/* shared time axis */}
      {geo.xLabels.map((k) => (
        <SvgText key={`x${k.x}`} x={k.x} y={height - ax.xLabelInset} fontSize={ax.fontSize} fill={tickColor} textAnchor={k.anchor}>{k.label}</SvgText>
      ))}
    </Svg>
  );
});

/**
 * The stacked engine-start graph. Reached through CrankWaveformChart layout="stacked"; the screen passes the panels
 * from L.chart.crank*, and `sameInstant` / `judged` / `noLineReason` by the rules of A.5.
 */
export function CrankStackedChart({
  points, width, floorV, axisFont, accessibilityLabel, panelHeights, sameInstant, judged, noLineReason, testID = 'crank-chart',
}: {
  points: readonly WaveformPoint[]; width: number; floorV?: number; axisFont?: number; accessibilityLabel?: string;
  panelHeights?: { voltage: number; current: number; gap: number };
  sameInstant?: SameInstant | null; judged?: Judged | null; noLineReason?: string | null; testID?: string;
}) {
  const t = useTheme();
  const { fontScale } = useWindowDimensions();
  const [picked, setPicked] = useState<WaveformPoint | null>(null);
  const pv = panelHeights?.voltage ?? CRANK_PANELS_DEFAULT.voltage;
  const pc = panelHeights?.current ?? CRANK_PANELS_DEFAULT.current;
  const pg = panelHeights?.gap ?? CRANK_PANELS_DEFAULT.gap;
  // By value: a screen that builds these objects on every render must not rebuild the plot.
  const siV = sameInstant?.volts;
  const siA = sameInstant?.amps;
  const siT = sameInstant?.tMs;
  const jF = judged?.fromMs;
  const jT = judged?.toMs;
  const jA = judged?.avgV;
  const geo = useMemo(() => crankGeometry(
    points, width, { voltage: pv, current: pc, gap: pg }, floorV, axisFont, fontScale,
    jF != null && jT != null && jA != null ? { fromMs: jF, toMs: jT, avgV: jA } : null,
    siV != null && siA != null && siT != null ? { volts: siV, amps: siA, tMs: siT } : null,
  ), [points, width, pv, pc, pg, floorV, axisFont, fontScale, jF, jT, jA, siV, siA, siT]);

  const pickAt = (px: number) => {
    if (!geo || !Number.isFinite(px)) return;
    const ms = geo.tA + ((px - geo.padL) / geo.w) * (geo.tB - geo.tA);
    setPicked(nearestSample(geo.points, ms));
  };
  const scrub = useChartScrub(geo != null, {
    pickAt,
    stopXs: () => (geo ? [geo.sameInstant?.tMs, geo.judged?.fromMs, geo.judged?.toMs].filter((v): v is number => v != null).map(geo.x) : []),
  });

  if (!geo) {
    return (
      <View style={{ paddingVertical: space.lg, alignItems: 'center' }}>
        <Text style={[T.caption, { color: t.textFaint }]}>No start graph saved for this start</Text>
      </View>
    );
  }

  const said = picked ? crankPointText(picked) : CHART_TOUCH_PROMPT;
  const clear = picked ? () => setPicked(null) : undefined;
  // VoiceOver steps through the moments that matter: the start, the same instant (else the lowest sample), the
  // judged window's edges, the end.
  const onAccessibilityAction = (e: AccessibilityActionEvent) => {
    const dir = e.nativeEvent.actionName === 'increment' ? 1 : e.nativeEvent.actionName === 'decrement' ? -1 : 0;
    if (!dir) return;
    const at = [geo.tA, geo.sameInstant?.tMs ?? geo.lowest.tMs, geo.judged?.fromMs, geo.judged?.toMs, geo.tB]
      .filter((v): v is number => v != null && Number.isFinite(v))
      .map((ms) => nearestSample(geo.points, ms))
      .filter((p): p is WaveformPoint => p != null)
      .sort((a, b) => a.tMs - b.tMs)
      .filter((p, i, a) => i === 0 || p.tMs !== a[i - 1].tMs);
    const cur = picked?.tMs;
    const next = cur == null ? (dir > 0 ? at[0] : at[at.length - 1])
      : dir > 0 ? at.find((p) => p.tMs > cur) : [...at].reverse().find((p) => p.tMs < cur);
    if (next) setPicked(next);
  };
  const maxDrawn = Math.max(...geo.points.map((p) => -p.amps));
  const label = accessibilityLabel ?? `Engine start graph over ${Math.round(geo.tB - geo.tA)} ms: battery voltage from ${geo.points[0].volts.toFixed(2)} V to a lowest of ${geo.lowest.volts.toFixed(2)} V; current drawn up to ${Math.max(0, maxDrawn).toFixed(0)} A.`;

  return (
    <View testID={testID} {...scrub.panHandlers}>
      <Pressable testID={`${testID}-plot`} onPress={(e: GestureResponderEvent) => pickAt(e?.nativeEvent?.locationX)}
        accessibilityLabel={label} accessibilityRole="adjustable" accessibilityHint={CHART_TOUCH_PROMPT}
        accessibilityValue={{ text: said }} accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]} onAccessibilityAction={onAccessibilityAction}>
        <CrankStackedPlot geo={geo} />
        {picked ? (
          <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0 }}>
            <Svg width={geo.width} height={geo.height}>
              <Line x1={geo.x(picked.tMs)} y1={geo.vPlotTop} x2={geo.x(picked.tMs)} y2={geo.cPlotBottom} stroke={t.textFaint} strokeWidth={1} />
              <Circle cx={geo.x(picked.tMs)} cy={geo.yV(picked.volts)} r={3} fill={t.chartSeries} />
              <Circle cx={geo.x(picked.tMs)} cy={geo.yC(-picked.amps)} r={3} fill={t.chartSeries2} />
            </Svg>
          </View>
        ) : null}
      </Pressable>

      {geo.sameInstant ? (
        <Text testID="crank-same-instant" style={[T.caption, { color: t.text, marginTop: space.xs }]}>{sameInstantText(geo.sameInstant)}</Text>
      ) : noLineReason ? (
        <Text testID="crank-no-line-reason" style={[T.caption, { color: t.textDim, marginTop: space.xs, maxWidth: 560 }]}>{noLineReason}</Text>
      ) : null}

      {/* The Pressable only widens the clear target to 44 pt while there is something to clear (A.5), below the line. */}
      <Pressable testID={`${testID}-selected-hit`} accessible={false} disabled={!picked} onPress={clear}
        hitSlop={picked ? readoutHitSlop(((T.caption.lineHeight as number | undefined) ?? 18) * Math.min(Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1, 2), 'above') : undefined}>
        <Text testID={`${testID}-selected`} onPress={clear} numberOfLines={scrub.scrubbing ? 1 : undefined}
          style={[T.caption, { color: t.textDim, marginTop: space.xs }]}>
          {said}
        </Text>
      </Pressable>

      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        style={{ flexDirection: 'row', gap: space.lg, marginTop: space.sm, flexWrap: 'wrap' }}>
        <Swatch color={t.chartSeries} label="Battery voltage" />
        <Swatch color={t.chartSeries2} label="Current drawn" />
        <Swatch color={t.bad} label="Lowest voltage" />
        {geo.inrush?.mode === 'legend' ? <Swatch color={t.textDim} label={INRUSH_TEXT} dashed testID="crank-inrush-legend" /> : null}
      </View>
    </View>
  );
}

function Swatch({ color, label, dashed, testID }: { color: string; label: string; dashed?: boolean; testID?: string }) {
  const t = useTheme();
  return (
    <View testID={testID} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      {dashed ? (
        // The dashed inrush mark as the plot draws it (1 pt, dash 2 gap 2), so the entry names that line.
        <Svg width={12} height={3}><Line x1={0} y1={1.5} x2={12} y2={1.5} stroke={color} strokeWidth={1} strokeDasharray="2 2" /></Svg>
      ) : <View style={{ width: 12, height: 3, borderRadius: 2, backgroundColor: color }} />}
      <Text style={[T.caption, { color: t.textDim }]}>{label}</Text>
    </View>
  );
}
