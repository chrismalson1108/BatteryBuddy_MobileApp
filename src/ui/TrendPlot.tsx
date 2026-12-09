import React from 'react';
import { PixelRatio } from 'react-native';
import Svg, { Circle, Line, Path, Rect, Text as SvgText } from 'react-native-svg';

import { dateTicksFor, fmtWhen } from './format';
import { textOn, toneOf, useTheme, type Theme } from './theme';

/*
 * The drawing layer of the charts (E46 spec C.5 item 1): the axis text and gutters, the marker band, the zones, and
 * TrendPlot - the trend chart's plot as a React.memo of its own, whose props never include the selection, so a scrub
 * re-renders only the cursor and the readout. charts.tsx re-exports everything public here, so every import from
 * './charts' still resolves. (These lived in charts.tsx; they moved so that the new chart files can use them without an
 * import cycle back through charts.tsx.)
 */

/* ------------------------------------------------------------------ *
 * Chart text: gutters that follow the font (E46 spec A.5)
 * ------------------------------------------------------------------ */

/**
 * ⚠️ WITH NO axisFont / labelFont, EVERY CONSTANT IS TODAY'S LITERAL: 9-pt text, unscaled, and each chart's own
 * gutters (TrendChart padL 34 / padB 20, ResistanceChart 36 / 20, the crank chart 38 / 42 / 24, the rest curve
 * 46 / 22). So a chart nobody has migrated draws exactly as before. A chart that is given a font gets gutters
 * computed from the text it actually draws: a fixed 34-pt gutter would put a 12-pt "100 %" at x = -6.
 */
export const LEGACY_CHART_FONT = 9;
/** Chart text follows Dynamic Type up to this factor (A.4.1); past it the plot would be all gutter. */
export const CHART_FONT_SCALE_MAX = 1.3;

/**
 * min(fontScale, 1.3): the factor a chart font is drawn at. ⚠️ A CHART PASSES useWindowDimensions().fontScale, never
 * lets this read PixelRatio itself: the React Compiler memoises what a component derives on its reactive inputs only,
 * so a Dynamic Type change made while the app is open would otherwise never reach a compiled chart (the clock trap of
 * spec B.3a, with the font scale).
 */
export function chartFontScale(fontScale: number = PixelRatio.getFontScale()): number {
  return Math.min(Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1, CHART_FONT_SCALE_MAX);
}

/** Estimated advance of one tick character (digits, "%", "."): deliberately generous, so a label never clips. */
export const TICK_CHAR_EM = 0.62;
/** Estimated advance of one marker or zone label character (mixed-case words). */
export const LABEL_CHAR_EM = 0.56;
/** Left gutter for y labels whose longest is `maxTickChars` long (its unit included: "100 %" is 5). */
export const yGutterFor = (tickFs: number, maxTickChars: number) => Math.ceil(TICK_CHAR_EM * tickFs * maxTickChars) + 6;
/** Bottom gutter for one row of x labels. */
export const xGutterFor = (tickFs: number) => Math.ceil(1.4 * tickFs) + 6;
/** One row of the marker label band. */
export const markerRowFor = (labelFs: number) => Math.ceil(1.35 * labelFs) + 2;
/** Estimated drawn width of a tick label. */
export const tickTextW = (s: string, tickFs: number) => s.length * TICK_CHAR_EM * tickFs;

/** The axis text of one chart: its drawn size and the gutters that follow from it. */
export interface AxisText {
  /** False only when the chart was given an axisFont. */
  legacy: boolean;
  /** The drawn size, font x chartFontScale() (9 when legacy). */
  fs: number;
  /** As passed to the SVG Text (the legacy "9" string is kept, so an un-migrated chart's tree is unchanged). */
  fontSize: number | string;
  /** y tick label baseline, below its gridline. */
  tickDy: number;
  padL: number;
  padB: number;
  /** The x label baseline, from the bottom of the SVG. */
  xLabelInset: number;
  /** Ticks are textDim in the new design (5.9:1, and 5.1:1 over a zone); the legacy chart keeps textFaint. */
  color: (t: Theme) => string;
}

/** The legacy constants a chart had before E46, used when it is given no axisFont. */
export interface LegacyAxis { padL: number; padB: number; tickDy: number; xLabelInset: number }

/**
 * A chart's axis text. With no axisFont: `legacy`, unchanged. With one: padL = ceil(0.62 x fs x maxTickChars) + 6,
 * padB = ceil(1.4 x fs) + 6, the tick baseline 0.35 x fs below its line, and the x labels' baseline inside padB.
 */
export function axisText(axisFont: number | undefined, legacy: LegacyAxis, maxTickChars: number, scale: number = chartFontScale()): AxisText {
  if (axisFont == null || !Number.isFinite(axisFont) || axisFont <= 0) {
    return { legacy: true, fs: LEGACY_CHART_FONT, fontSize: String(LEGACY_CHART_FONT), ...legacy, color: (t) => t.textFaint };
  }
  const fs = Math.round(axisFont * scale * 10) / 10;
  const padB = xGutterFor(fs);
  return {
    legacy: false, fs, fontSize: fs,
    tickDy: 0.35 * fs,
    padL: yGutterFor(fs, Math.max(1, maxTickChars)),
    padB,
    // 4 pt under the plot, then the ascent; what is left of padB holds the descenders.
    xLabelInset: padB - 4 - 0.8 * fs,
    color: (t) => t.textDim,
  };
}

/** Marker and zone label text. */
export interface LabelText { legacy: boolean; fs: number; fontSize: number | string; rowH: number; labelDy: number; charW: number }

/** With no labelFont: 9-pt labels, 12-pt rows, the baseline 9 below the row top, 5 px a character (today). */
export function labelText(labelFont: number | undefined, scale: number = chartFontScale()): LabelText {
  if (labelFont == null || !Number.isFinite(labelFont) || labelFont <= 0) {
    return { legacy: true, fs: LEGACY_CHART_FONT, fontSize: String(LEGACY_CHART_FONT), rowH: MARKER_ROW_H, labelDy: 9, charW: 5 };
  }
  const fs = Math.round(labelFont * scale * 10) / 10;
  return { legacy: false, fs, fontSize: fs, rowH: markerRowFor(fs), labelDy: 0.95 * fs, charW: LABEL_CHAR_EM * fs };
}

export type XLabel = { x: number; label: string; anchor: 'start' | 'middle' | 'end'; left: number; right: number };

/**
 * x tick labels centred on their tick, except that one which would cross the left gutter or the right edge is
 * anchored at its tick instead (start / end), so no label runs into the y labels or off the chart.
 */
export function placeXLabels(ticks: readonly { x: number; label: string }[], tickFs: number, left: number, right: number): XLabel[] {
  return ticks.map(({ x, label }) => {
    const w = tickTextW(label, tickFs);
    let anchor: XLabel['anchor'] = 'middle';
    if (x - w / 2 < left) anchor = 'start';
    else if (x + w / 2 > right) anchor = 'end';
    const at = anchor === 'start' ? Math.max(x, left) : anchor === 'end' ? Math.min(x, right) : x;
    const l = anchor === 'start' ? at : anchor === 'end' ? at - w : at - w / 2;
    return { x: at, label, anchor, left: l, right: l + w };
  });
}

/* ------------------------------------------------------------------ *
 * Markers
 * ------------------------------------------------------------------ */

/**
 * A vertical line where something changed on the vehicle - a new battery (E45 A3). Drawn dashed across the plot,
 * darker and heavier than a capture-change break (review N1), with its label in a band ABOVE the plot (review S5: a
 * label inside the plot hid the 92-100 % charge dots and the whisker tips), on the side with room; labels that would
 * overlap go on the next row of the band. Exported for the resistance chart.
 */
export interface ChartMarker { t: number; label: string }

/** One row of the label band above the plot, at the legacy 9-pt label (markerRowFor(fs) with a labelFont). */
export const MARKER_ROW_H = 12;
/** A label's width at `charW` px a character: about 5 at 9 pt (today), 0.56 x labelFont with one (A.4.1). */
export const labelW = (s: string, charW = 5) => s.length * charW + 4;

/** Each shown marker's x, side and band row, and how many rows the band needs (0 with no marker on the plot). */
export function markerLayout(markers: readonly ChartMarker[], x: (t: number) => number, left: number, right: number, charW = 5): {
  placed: { m: ChartMarker; mx: number; toLeft: boolean; row: number }[]; rows: number;
} {
  // ⚠️ A MARKER'S LINE RUNS FROM ITS OWN LABEL'S ROW DOWN TO THE PLOT, so it crosses every row under its label. Keeping
  // labels in one row apart was not enough: Luke v2.2's second "Recording changed" line ran through the word "battery"
  // of "New battery · Nov 16, 2026", one row down (QA pass 2). A layout is valid when (1) labels in one row do not
  // overlap and (2) no marker's line passes through a label in a row below its own.
  type P = { m: ChartMarker; mx: number; toLeft: boolean; row: number; x0: number; x1: number };
  const extent = (mx: number, label: string, toLeft: boolean) => (toLeft
    ? { x0: mx - 3 - labelW(label, charW), x1: mx }
    : { x0: mx, x1: mx + 3 + labelW(label, charW) });
  const LINE_CLEAR = 3;   // pt either side of a line that a label keeps clear (the capture-change line sits at mx - 2)
  const crosses = (line: P, label: P) => line.row < label.row && line !== label
    && line.mx > label.x0 - LINE_CLEAR && line.mx < label.x1 + LINE_CLEAR;
  const overlaps = (a: P, b: P) => a !== b && a.row === b.row && !(a.x1 + 4 < b.x0 || a.x0 > b.x1 + 4);
  const valid = (ps: P[]) => ps.every((a) => ps.every((b) => !overlaps(a, b) && !crosses(a, b)));
  const fits = (e: { x0: number; x1: number }) => e.x0 >= 0 && e.x1 <= right + 0.5;

  let placed: P[] = [];
  let nRows = 0;
  const sorted = markers
    .map((m) => ({ m, mx: x(m.t) }))
    .filter((p) => p.mx >= left - 0.5 && p.mx <= right + 0.5)
    .sort((p, q) => p.mx - q.mx);
  for (const p of sorted) {
    const pref = p.mx > (left + right) / 2;
    let done = false;
    // In order: an existing row on the side with room (today's rule); a new row under the band; a new row inserted
    // above row k (the rows from k down move one row lower, so their lines start lower and cross nothing new above);
    // then the same on the other side, while the label stays on the chart.
    for (const toLeft of [pref, !pref]) {
      const e = extent(p.mx, p.m.label, toLeft);
      if (toLeft !== pref && !fits(e)) continue;
      const tries: { row: number; insertAt: number | null }[] = [];
      for (let r = 0; r < nRows; r++) tries.push({ row: r, insertAt: null });
      tries.push({ row: nRows, insertAt: null });
      for (let k = 0; k < nRows; k++) tries.push({ row: k, insertAt: k });
      for (const tr of tries) {
        const shifted = tr.insertAt == null ? placed : placed.map((q) => (q.row >= tr.insertAt! ? { ...q, row: q.row + 1 } : q));
        const cand: P = { ...p, toLeft, row: tr.row, ...e };
        const next = [...shifted, cand];
        if (valid(next)) {
          placed = next;
          nRows = Math.max(...next.map((q) => q.row)) + 1;
          done = true;
          break;
        }
      }
      if (done) break;
    }
    if (!done) {
      // No crossing-free place exists: today's rule (the first row its label does not overlap), lines unavoidably cross.
      const e = extent(p.mx, p.m.label, pref);
      const cand0: P = { ...p, toLeft: pref, row: 0, ...e };
      let row = 0;
      while (placed.some((q) => overlaps({ ...cand0, row }, q))) row++;
      placed = [...placed, { ...cand0, row }];
      nRows = Math.max(nRows, row + 1);
    }
  }
  // The original order (by x) - the shifts above re-created entries, so map back.
  return { placed: placed.sort((a, b) => a.mx - b.mx).map(({ m, mx, toLeft, row }) => ({ m, mx, toLeft, row })), rows: nRows };
}

/**
 * The marker lines and their labels. `bandTop` is the top of the label band; the plot runs from
 * bandTop + rows x rowH to plotBottom. `text` (labelText(labelFont)) defaults to today's 9-pt label on 12-pt rows.
 *
 * ⚠️ EVERY LINE FIRST, THEN EVERY LABEL ON A `halo` (the card's colour), so no marker line is ever drawn through a
 * label's words (QA pass 2: a "Recording changed" line ran through "battery" in "New battery · Nov 16, 2026").
 * markerLayout already avoids the crossing where a layout exists; the halo is the guarantee where none does.
 */
export function MarkerLabelHalo({ mx, toLeft, rowTop, label, text, halo }: {
  mx: number; toLeft: boolean; rowTop: number; label: string; text?: LabelText; halo: string;
}) {
  const rowH = text?.rowH ?? MARKER_ROW_H;
  const w = labelW(label, text?.charW ?? 5);
  // Clear of the label's own line at mx (the text starts or ends 3 pt from it).
  return <Rect testID="chart-marker-halo" x={toLeft ? mx - 1.5 - w : mx + 1.5} y={rowTop + 1} width={w} height={Math.max(1, rowH - 2)} fill={halo} />;
}

export function MarkerLines({ layout, bandTop, plotBottom, color, text, halo }: {
  layout: ReturnType<typeof markerLayout>; bandTop: number; plotBottom: number; color: string; text?: LabelText; halo?: string;
}) {
  const rowH = text?.rowH ?? MARKER_ROW_H;
  const dy = text?.labelDy ?? 9;
  const fontSize = text?.fontSize ?? '9';
  return (
    <>
      {layout.placed.map(({ mx, row }, i) => (
        <Line key={`bml${i}`} testID="chart-battery-marker" x1={mx} y1={bandTop + row * rowH} x2={mx} y2={plotBottom} stroke={color} strokeWidth={1.6} strokeDasharray="6 3" />
      ))}
      {layout.placed.map(({ m, mx, toLeft, row }, i) => {
        const rowTop = bandTop + row * rowH;
        return (
          <React.Fragment key={`bm${i}`}>
            {halo ? <MarkerLabelHalo mx={mx} toLeft={toLeft} rowTop={rowTop} label={m.label} text={text} halo={halo} /> : null}
            <SvgText x={toLeft ? mx - 3 : mx + 3} y={rowTop + dy} fontSize={fontSize} fontWeight="600" fill={color} textAnchor={toLeft ? 'end' : 'start'}>{m.label}</SvgText>
          </React.Fragment>
        );
      })}
    </>
  );
}

/** The markers that belong on an axis starting at t0: one before the first point is off the chart, one after it widens the axis to show it. */
export const markersOnAxis = (markers: readonly ChartMarker[] | undefined, t0: number): ChartMarker[] =>
  (markers ?? []).filter((m) => Number.isFinite(m.t) && m.t >= t0);

/* ------------------------------------------------------------------ *
 * The trend chart's geometry and plot
 * ------------------------------------------------------------------ */

export interface TrendPoint {
  t: number; v: number; lo?: number; hi?: number;
  /**
   * An inner, darker ribbon inside lo/hi (the health history's precision interval, inside its full one;
   * B4.2 hand-off). Drawn only where both edges are given; absent everywhere, nothing changes.
   */
  ilo?: number; ihi?: number;
  /** The line (and its ribbons) break before this point, whatever the gap (a capture-segment change). */
  breakBefore?: boolean;
  /** Whose point this is (the battery, E45 A3): said when the point is selected. */
  label?: string;
  /** The figure as a selection says it, with its range and tier (history.sohPointText etc.); else the bare value. */
  detail?: string;
}

/** A separate reading drawn as a dot on the same axes (a resting reading). */
export interface TrendMark { t: number; v: number; color: string; fill?: string; label?: string; detail?: string }
/** A zone. Its label is drawn inside the zone (A.5). */
export interface TrendBand { from: number; to: number; color: string; label?: string }

/** Everything TrendChart's look depends on, apart from the theme and the selection. */
export interface TrendInput {
  data: readonly TrendPoint[]; width: number; height: number; unit: string;
  yMin?: number; yMax?: number; bands?: readonly TrendBand[]; marks?: readonly TrendMark[]; gapS?: number;
  markers?: readonly ChartMarker[]; untilS?: number; axisFont?: number; labelFont?: number;
  dateTicks: 'ends' | 'auto'; minTickSpacing: number; yTicks?: readonly number[]; xDomain?: readonly [number, number];
  windowStartS?: number; fontScale: number;
}

/** A zone label's box and anchor, at the end of its zone that covers fewer plotted points and marks (A.5). */
export interface ZonePlacement { side: 'left' | 'right'; boxX: number; boxW: number; boxH: number; textX: number }

export interface TrendGeometry {
  input: TrendInput;
  inMarks: TrendMark[];
  lo: number; hi: number;
  gridVals: number[];
  tickLabel: (v: number) => string;
  /** The value as the readout says it when a point has no `detail`. */
  fmtV: (v: number) => string;
  ax: AxisText; lt: LabelText;
  padL: number; padR: number; padTop: number; padT: number; padB: number; w: number; h: number;
  t0: number; t1: number;
  x: (t: number) => number; y: (v: number) => number;
  shownMarkers: ChartMarker[];
  layout: ReturnType<typeof markerLayout>;
  winEnd: number | null; winRoom: number; winText: string | null;
  zones: { b: TrendBand; top: number; bottom: number; place: ZonePlacement | null }[];
  xLabels: XLabel[] | null;
}

/**
 * The trend chart's scales and layout, or null when there is not enough to draw. Pure: TrendChart memoises it on its
 * inputs, so it is the SAME object while only the selection changes and the TrendPlot memo holds.
 */
export function trendGeometry(p: TrendInput): TrendGeometry | null {
  const { data, width, height, unit, yMin, yMax, bands, marks, markers, untilS, axisFont, labelFont, yTicks, xDomain, windowStartS } = p;
  const inMarks = (marks ?? []).filter((m) => Number.isFinite(m.t) && Number.isFinite(m.v));
  // Marks alone are enough to draw: on a battery with settled readings and no
  // count, they are the half of the chart worth seeing.
  if (data.length + inMarks.length < 2) return null;

  const values = [...data.flatMap((d) => [d.v, d.lo ?? d.v, d.hi ?? d.v, d.ilo ?? d.v, d.ihi ?? d.v]), ...inMarks.map((m) => m.v)];
  const lo = yMin ?? Math.min(...values);
  const hi = yMax ?? Math.max(...values);
  const range = hi - lo || 1;
  const gridVals = yTicks
    ? yTicks.filter((v) => Number.isFinite(v) && v >= Math.min(lo, hi) - 1e-9 && v <= Math.max(lo, hi) + 1e-9)
    : gridTicks(lo, hi, unit === '%' ? 4 : 3);
  const legacyTick = (v: number) => (unit === '%' ? `${Math.round(v)}` : fmtTick(v, hi - lo));
  const scale = chartFontScale(p.fontScale);
  const ax0 = axisText(axisFont, { padL: 34, padB: 20, tickDy: 3.5, xLabelInset: 5 }, 0, scale);
  // With an axisFont the unit is printed once, on the top tick ("100 %"), and the gutter is sized to the longest label.
  const topTick = gridVals.length ? Math.max(...gridVals) : null;
  const tickLabel = (v: number) => {
    if (ax0.legacy || !unit || v !== topTick) return legacyTick(v);
    return unit === '%' ? `${Math.round(v)} %` : `${fmtTick(v, hi - lo)} ${unit}`;
  };
  const ax = ax0.legacy ? ax0 : axisText(axisFont, { padL: 34, padB: 20, tickDy: 3.5, xLabelInset: 5 }, Math.max(1, ...gridVals.map((v) => tickLabel(v).length)), scale);
  const lt = labelText(labelFont, scale);
  const padL = ax.padL, padR = 8, padTop = 10, padB = ax.padB;
  const w = Math.max(60, width - padL - padR);

  const allT = [...data.map((d) => d.t), ...inMarks.map((m) => m.t)];
  const dom = xDomain && Number.isFinite(xDomain[0]) && Number.isFinite(xDomain[1]) ? xDomain : null;
  const t0 = Math.min(...allT, ...(dom ? [dom[0]] : []));
  // A marker after the last point widens the axis: a new battery with nothing to show yet still shows where it began.
  const shownMarkers = markersOnAxis(markers, t0);
  const t1 = Math.max(...allT, ...shownMarkers.map((m) => m.t), ...(untilS != null && Number.isFinite(untilS) ? [untilS] : []), ...(dom ? [dom[1]] : []));
  const span = t1 - t0 || 1;
  const x = (tt: number) => padL + ((tt - t0) / span) * w;
  // The markers' labels get a band of their own above the plot (review S5), as many rows as they need.
  const layout = markerLayout(shownMarkers, x, padL, padL + w, lt.charW);
  const padT = padTop + layout.rows * lt.rowH;
  const h = height - padT - padB;
  const y = (v: number) => padT + h - ((v - lo) / range) * h;

  // The part of a shared axis before this chart's own window: shaded, and said in words.
  const winEnd = windowStartS != null && Number.isFinite(windowStartS) && windowStartS > t0 ? Math.min(windowStartS, t1) : null;
  // ⚠️ THE WORDS STAY INSIDE THE SHADED STRETCH. On a backing that ran past it, a 40-day axis hid ~150 pt of the charge
  // line, and the label that exists so an empty stretch never reads as "no data" made real data read as none. The long
  // form if it fits, else "From Oct 1", else no words (the shading stays; the caller's caption states the window).
  const winRoom = winEnd != null ? x(winEnd) - padL : 0;
  const winDay = winEnd != null ? fmtWhen(windowStartS as number, 'day', { nowS: t1 }) : '';
  const winText = winEnd == null ? null
    : [`State of charge shown from ${winDay}`, `From ${winDay}`].find((s) => labelW(s, lt.charW) + 4 <= winRoom) ?? null;

  // What a zone label could cover: the plotted points and the resting-reading dots; and the markers' lines, which cross it.
  const plotted = [...data.map((d) => [x(d.t), y(d.v)] as const), ...inMarks.map((m) => [x(m.t), y(m.v)] as const)];
  const markerXs = shownMarkers.map((m) => x(m.t));
  const zones = (bands ?? []).map((b) => {
    const top = y(Math.min(b.to, hi));
    const bottom = y(Math.max(b.from, lo));
    return { b, top, bottom, place: b.label ? zonePlacement(b.label, top, bottom, padL, padL + w, lt, plotted, markerXs) : null };
  });
  const xLabels = p.dateTicks === 'auto'
    ? placeXLabels(dateTicksFor(t0, t1, w, p.minTickSpacing).map((k) => ({ x: x(k.t), label: k.label })), ax.fs, padL, padL + w)
    : null;
  const fmtV = (v: number) => (unit === '%' ? `${Math.round(v)} %` : `${fmtTick(v, hi - lo)}${unit ? ` ${unit}` : ''}`);

  return {
    input: p, inMarks, lo, hi, gridVals, tickLabel, fmtV, ax, lt, padL, padR, padTop, padT, padB, w, h, t0, t1, x, y,
    shownMarkers, layout, winEnd, winRoom, winText, zones, xLabels,
  };
}

/**
 * Where a zone's label goes (A.5): at the left or the right end of the zone, whichever end's label box covers fewer
 * plotted points and marks; on a tie, the right. A marker ("New battery") is a full-height line, so one whose x is in an
 * end's box counts there too: its dashes ran through the label's words. Null when the zone is shorter than 1.4 x the
 * label font (hidden).
 */
export function zonePlacement(
  label: string, top: number, bottom: number, left: number, right: number, text: LabelText,
  plotted: readonly (readonly [number, number])[], markerXs: readonly number[] = [],
): ZonePlacement | null {
  if (bottom - top < 1.4 * text.fs) return null;
  const boxW = labelW(label, text.charW);
  const boxH = Math.min(Math.ceil(text.fs) + 4, bottom - top - 1);
  const boxY = top + 1;
  const covered = (bx: number) => plotted.filter(([px, py]) => px >= bx && px <= bx + boxW && py >= boxY && py <= boxY + boxH).length
    + markerXs.filter((mx) => mx >= bx && mx <= bx + boxW).length;
  const rightX = right - 2 - boxW;
  const leftX = left + 2;
  return covered(leftX) < covered(rightX)
    ? { side: 'left', boxX: leftX, boxW, boxH, textX: leftX + 2 }
    : { side: 'right', boxX: rightX, boxW, boxH, textX: right - 4 };
}

/**
 * The trend chart's plot: zones, gridlines and ticks, the window shading, ribbons, line, lone points, resting dots,
 * zone labels, markers and date labels - everything but the selection. ⚠️ ITS PROPS NEVER INCLUDE THE SELECTION:
 * the cursor and the readout are a sibling layer in TrendChart, so the paths of a 1,070-point chart are not rebuilt on
 * every move of a finger (E46 C.5 item 1). `geo` is memoised by TrendChart, so it is the same object during a scrub.
 */
export const TrendPlot = React.memo(function TrendPlot({ geo, stroke }: { geo: TrendGeometry; stroke: string }) {
  const t = useTheme();
  const { data, width, height, gapS } = geo.input;
  const { x, y, ax, lt, padL, padTop, padT, w, h, inMarks, zones, layout, xLabels, winEnd, winRoom, winText, gridVals, tickLabel, t0, t1 } = geo;
  const tickColor = ax.color(t);

  const broken = (i: number) => i === 0 || data[i].breakBefore === true || (gapS != null && data[i].t - data[i - 1].t > gapS);
  const line = data.map((d, i) => `${broken(i) ? 'M' : 'L'} ${x(d.t).toFixed(1)} ${y(d.v).toFixed(1)}`).join(' ');
  // ⚠️ A SEGMENT OF ONE POINT IS A BARE moveto, AND THAT STROKES NOTHING. An
  // hour logged on its own between two gaps would vanish; it is drawn as a dot.
  const lone = data.filter((_, i) => broken(i) && (i === data.length - 1 || broken(i + 1)));
  const hasBand = data.some((d) => d.lo != null && d.hi != null);
  // ⚠️ ONE CLOSED SHAPE PER UNBROKEN SEGMENT, breaking where the line does:
  // a band across a hole in the data shades hours nothing was logged in.
  const segments: TrendPoint[][] = [];
  data.forEach((d, i) => { if (broken(i)) segments.push([]); segments[segments.length - 1].push(d); });
  const ribbon = (top: (d: TrendPoint) => number, bottom: (d: TrendPoint) => number) => segments.filter((seg) => seg.length > 1).map((seg) =>
    seg.map((d, i) => `${i ? 'L' : 'M'} ${x(d.t).toFixed(1)} ${y(top(d)).toFixed(1)}`).join(' ') +
    ' ' + [...seg].reverse().map((d) => `L ${x(d.t).toFixed(1)} ${y(bottom(d)).toFixed(1)}`).join(' ') + ' Z').join(' ');
  const band = hasBand ? ribbon((d) => d.hi ?? d.v, (d) => d.lo ?? d.v) : null;
  const inner = data.some((d) => d.ilo != null && d.ihi != null) ? ribbon((d) => d.ihi ?? d.v, (d) => d.ilo ?? d.v) : null;

  return (
    <Svg width={width} height={height}>
      {winEnd != null ? <Rect x={padL} y={padT} width={Math.max(0, x(winEnd) - padL)} height={Math.max(0, h)} fill={t.surfaceAlt} /> : null}
      {zones.map(({ b, top, bottom }, i) => {
        if (bottom <= top) return null;
        return <Rect key={i} x={padL} y={top} width={w} height={bottom - top} fill={b.color} opacity={0.1} />;
      })}
      {gridVals.map((v) => (
        <React.Fragment key={v}>
          <Line x1={padL} y1={y(v)} x2={padL + w} y2={y(v)} stroke={t.chartGrid} strokeWidth={1} />
          <SvgText x={padL - 5} y={y(v) + ax.tickDy} fontSize={ax.fontSize} fill={tickColor} textAnchor="end">{tickLabel(v)}</SvgText>
        </React.Fragment>
      ))}
      {/* Under the data, over the grid: a gridline never cuts the words, and nothing plotted is ever hidden by them. */}
      {winText != null ? (
        <>
          <Rect x={padL + 2} y={padT + 2} width={Math.min(labelW(winText, lt.charW), winRoom - 2)} height={Math.ceil(lt.fs) + 4} fill={t.surfaceAlt} />
          <SvgText x={padL + 4} y={padT + 2 + 2 + 0.8 * lt.fs} fontSize={lt.fontSize} fill={t.textDim}>{winText}</SvgText>
        </>
      ) : null}
      {/* The theme's shading opacities: dark mode needs a stronger one to be seen at all (theme.ts chartRibbon). */}
      {band ? <Path d={band} fill={stroke} opacity={t.chartRibbon} /> : null}
      {inner ? <Path d={inner} fill={stroke} opacity={t.chartRibbonInner} /> : null}
      {/* ⚠️ MARKS UNDER THE LINE, AND A RING IS HOLLOW (E54, Luke 2026-12-08: "the known rested points cover the
          estimated values"). A ring used to be filled with the card colour and drawn last, so every resting reading
          punched a hole in the estimate line exactly where the two are compared. Now the ring is see-through and the
          line is drawn over every mark: the line is whole, and a mark still shows on both sides of it. */}
      {inMarks.map((m, i) => (
        <Circle key={`m${i}`} cx={x(m.t)} cy={y(m.v)} r={4} fill={m.fill ?? 'none'} stroke={m.color} strokeWidth={2} />
      ))}
      {data.length ? <Path d={line} stroke={stroke} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" /> : null}
      {lone.map((d, i) => <Circle key={`l${i}`} cx={x(d.t)} cy={y(d.v)} r={1.8} fill={stroke} />)}
      {zones.map(({ b, top, place }, i) => (b.label && place
        ? <ZoneLabel key={`z${i}`} label={b.label} color={b.color} top={top} place={place} text={lt} t={t} />
        : null))}
      <MarkerLines layout={layout} bandTop={padTop - 2} plotBottom={padT + h} color={t.text} text={lt} halo={t.surface} />
      {xLabels ? xLabels.map((k) => (
        <SvgText key={`x${k.x}`} x={k.x} y={height - ax.xLabelInset} fontSize={ax.fontSize} fill={tickColor} textAnchor={k.anchor}>{k.label}</SvgText>
      )) : (
        <>
          <SvgText x={padL} y={height - ax.xLabelInset} fontSize={ax.fontSize} fill={tickColor}>{fmtDate(t0)}</SvgText>
          <SvgText x={padL + w} y={height - ax.xLabelInset} fontSize={ax.fontSize} fill={tickColor} textAnchor="end">{fmtDate(t1)}</SvgText>
        </>
      )}
    </Svg>
  );
});

/**
 * A zone's label, inside the zone at the end zonePlacement chose, on a backing in the zone's own colour so a gridline
 * or the line under it never cuts through the words. The text is the zone's text shade (watchText on chartBandWatch
 * 5.0:1, badText on chartBandBad 5.6:1).
 */
function ZoneLabel({ label, color, top, place, text, t }: {
  label: string; color: string; top: number; place: ZonePlacement; text: LabelText; t: Theme;
}) {
  const tone = toneOf(t, color);
  const backing = tone === 'watch' ? t.chartBandWatch : tone === 'bad' ? t.chartBandBad : tone === 'good' ? t.goodTint : t.unknownTint;
  return (
    <>
      <Rect x={place.boxX} y={top + 1} width={place.boxW} height={place.boxH} fill={backing} />
      <SvgText x={place.textX} y={top + 1 + 2 + 0.8 * text.fs} fontSize={text.fontSize} fontWeight="600" fill={textOn(t, color)}
        textAnchor={place.side === 'right' ? 'end' : 'start'}>{label}</SvgText>
    </>
  );
}

/* -------------------------------- utils -------------------------------- */

export function gridTicks(lo: number, hi: number, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i <= n; i++) out.push(lo + ((hi - lo) * i) / n);
  return out;
}

/**
 * ⚠️ THE DECIMALS FOLLOW THE RANGE, NOT ONLY THE MAGNITUDE. A rested-voltage
 * trend spans 12.55-12.80 V, and one decimal labelled two of its four
 * gridlines "12.6" (build 47, seen in the simulator).
 */
export function fmtTick(v: number, range = Infinity): string {
  if (Math.abs(v) >= 100) return v.toFixed(0);
  if (Math.abs(v) >= 10) return v.toFixed(range < 2 ? 2 : 1);
  return v.toFixed(2);
}

export function fmtDate(epochS: number): string {
  const d = new Date(epochS * 1000);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
