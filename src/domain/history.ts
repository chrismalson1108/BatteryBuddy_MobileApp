/**
 * State of charge and state of health OVER TIME, for the vehicle screen's two
 * history charts (Chris, 2026-10-20), qualified the way every headline figure
 * is (plan B4.2: OCV-1 dots, SOC-6 band, SOH-14 charts).
 *
 * ⚠️ NEITHER IS A NEW ESTIMATE. Each point is a figure the app already
 * computes, re-run as of an earlier moment, so a chart can never show a number
 * the headline would have refused:
 *
 *   SoH - computeSoh() over headlineWindow(cranks, t) - the 45-day window
 *         fleetHealth gives the headline - as it stood at each crank that
 *         entered the headline median. A point exists only where computeSoh
 *         gave a band; it carries the headline's own Qualified (q), its
 *         precision interval and its full interval, and its capture segment,
 *         so a chart breaks the line where the segment changes (plan 4.3).
 *   SoC - the BOARD'S coulomb-counted state of charge as it logged it
 *         (samples.soc, averaged per hour), and beside it every resting
 *         reading that earns a charge figure, drawn as separate dots.
 *
 * ⚠️ THE COUNT'S BAND IS bands.counterTerms, NOT A FIXED OFFSET (SOC-6). It
 * used to be a fixed 200 mA x hours. Now each point is qualified exactly as
 * the board-count headline is (socCharge.boardCountQualified): the anchor's
 * own reading band (socCharge.anchorBand), then counterTerms integrated over
 * every hour since that anchor at the board's LOGGED temperature (1 °C bins,
 * each at its wider edge; time with no judged temperature at the invalid
 * one), the throughput it logged, and the capacity. The band BREAKS (null):
 *   - before the first re-anchor this phone knows of (the count's age is
 *     unknown there; it used to be banded from the window's start - a lower
 *     bound on the age, so a band narrower than the truth);
 *   - after a fault (a refused or DQ 'charge'-excluded row, a log hole longer
 *     than LOG_GAP_S, a missing hour) or a monitor restart, until the next
 *     re-anchor;
 *   - where qualify() withholds it (wider than the Rough bar, or a cap that
 *     withholds).
 * Re-anchor times come from the RawState anchor byte where the firmware
 * reports one (0.34.0+), otherwise from the board's published readings; a
 * reading the board says did NOT anchor its count (OCV_UNANCHORED) never
 * resets the band.
 *
 * ⚠️ AN HOUR'S AVERAGE CAN STRADDLE A RE-ANCHOR (MAP critic gap; B4.2 review
 * round 2). Every point is an hourly average, so an hour that holds a re-anchor
 * averages a count from the anchor before the hour began AND a count from each
 * anchor inside it. It is banded only when EVERY one of those anchors gives a
 * band, and then with their term-by-term union (each term at its widest); if
 * any of them has no band (withheld, a reading this phone does not hold, a
 * temperature that was not a measurement, a fault after it...), neither has
 * the hour, under that reason. The earlier anchor's band alone is NOT the wider
 * one in general: a 65-minute re-anchor inside the hour has a wider band than a
 * 12-hour anchor before it.
 *
 * ⚠️ A RESTING READING IS DRAWN BY ITS TIER (OCV-1). Each is qualified with
 * ocvQuality.qualifiedReading (settling at its rest clock, beyond-12 h,
 * tempco, chemistry, voltage gain, every cap): filled only at Good or better
 * (none on 733a today), hollow at Estimated or Rough, and NO dot at all when
 * the figure is withheld or its temperature was not measured - the caption
 * counts those.
 *
 * Pure; __tests__/history.test.ts.
 */
import { CHARGING_VOLTS, type Chemistry } from '../device/contract';
import { findGroup } from './batteryCatalog';
import { cdrCurveUncertainty, currentOffsetBandA, counterTerms, FORCED_ZERO_HEAD, impliedCcaRange, type OffsetCal } from './bands';
import { isChemistry } from './chemistry';
import { currentCaveat, isZeroed, zeroDriftCaveat } from './currentCaveat';
import { coveringAnnotations, DQ_POLICY, isDqKind, type DqAnnotation, type DqKind, type DqPurpose } from './dataQuality';
import {
  anchorTempValid, computeSoh, CRANK_R_UNCERTAINTY, headlineWindow, HEADLINE_CRANK_WINDOW, internalResistance,
  isMeasurementGrade, LEGACY_ASSUMED_RATED_CCA, measurementRefusal, restedAnchorBefore, WEAR_TREND_MIN_DAYS,
  type GradedCrank, type ResistanceTrendPoint, type RestedAnchor, type SohInput, type SohResult,
} from './estimation';
import { isImplausibleCurrentSample } from './plausibility';
import { CRANK_R_SIGMA } from './provenance';
import { displayRange, displayText, lowerTier, qualify, TIER_LABEL, wideRangeDisplay, type Cap, type Qualified, type Term, type Tier } from './qualifier';
import { qualifiedReading, type ReadingSource } from './ocvQuality';
import { accuracyRawFields, rawStateMeaning } from './rawState';
import { LOG_GAP_S } from './restClock';
import { anchorBand, tierWord, type AnchorBandKind } from './socCharge';
import { capacityFor } from './socEstimation';
import { tripCalAt, type TripCal } from './tripBands';
import { WEAR_MIN_SPAN_DAYS } from './wearTrend';

const finite = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);
const HOUR = 3600;

/* ---------------------------------------------------------------- SoH */

export interface SohHistoryPoint {
  /** The crank's time: the moment this figure became the headline. */
  t: number;
  /** 0..1, CDR temperature curve - what the headline shows. */
  soh: number;
  band: SohResult['band'];
  /** How many cranks the median behind this point used (at most 10). */
  cranksUsed: number;
  /** The headline's full Qualified figure at this point (precision + derate + temperature curve + catalogue). */
  q?: Qualified | null;
  /** The precision (rank) interval, 0..1 - what the band is judged on (D12). */
  precisionLo?: number | null;
  precisionHi?: number | null;
  /** The full interval, 0..1 (q's range) - what the displayed range and tier are (D12). */
  lo?: number | null;
  hi?: number | null;
  /** The capture segment the median is from (crankSegmentKey: 'A', 'B', 'C', 'D', 'null', or '*' when unmarked). */
  segment?: string | null;
  /** The segment differs from the previous point's: a chart must break the line here (plan 4.3). */
  breakBefore?: boolean;
  /** Which starts the headline was over ('rested', 'all-grade' from restarts, 'unclassified'). */
  headlineSet?: SohResult['headlineSet'];
  /** sohAcrossBatteries only: the battery this point belongs to (BatterySpan.batteryId). */
  batteryId?: string;
  /** sohAcrossBatteries only: the first point of a later battery - the line breaks here because the battery changed. */
  batteryBreak?: boolean;
}

/**
 * The headline state of health as it stood after each crank that entered the
 * headline median, oldest first.
 *
 * Each point is computeSoh over headlineWindow(cranks, t) - the 45-day window
 * fleetHealth hands the headline - with D51's legacy set as the newest
 * HEADLINE_CRANK_WINDOW records up to t, as fleetHealth passes them. So the
 * newest point IS the headline whenever the newest crank is the headline's
 * newest (same cranks, same marks, same anchors). Pass the cranks MARKED as
 * fleetHealth marks them (markCrankContext: rest class, capture revision,
 * data quality); unmarked cranks get computeSoh's deprecated unclassified path.
 *
 * `cranks` in any order; ones without a time are left out (they cannot be
 * placed on a time axis, and the headline orders by time too).
 */
export function sohHistory(input: Omit<SohInput, 'now'>): SohHistoryPoint[] {
  const sorted = input.cranks
    .filter((c) => c.epochS != null && Number.isFinite(c.epochS) && c.epochS > 0)
    .sort((a, b) => (a.epochS! - b.epochS!) || (a.seq - b.seq));
  const anchors = input.restedOcv ?? [];
  const out: SohHistoryPoint[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i];
    // A point per crank that can ENTER the median: admitted by the gate (with
    // the whole anchor, as computeSoh judges it) and with a resistance.
    if (!isMeasurementGrade(c, input.chemistry, restedAnchorBefore(anchors, c.epochS))) continue;
    const r = internalResistance(c);
    if (r == null || !(r > 0)) continue;
    const upTo = sorted.slice(0, i + 1);
    const s = computeSoh({
      ...input,
      cranks: headlineWindow(upTo, c.epochS!),
      legacyCranks: upTo.slice(Math.max(0, upTo.length - HEADLINE_CRANK_WINDOW)).reverse(),
      now: c.epochS!,
    });
    if (s.band === 'unknown' || !Number.isFinite(s.soh)) continue;
    // A restart after the newest rested start does not move a rested median:
    // no second point for the same headline.
    if (s.asOfEpochS != null && s.asOfEpochS !== c.epochS) continue;
    const segment = s.segment ?? null;
    const prev = out[out.length - 1];
    out.push({
      t: c.epochS!, soh: s.soh, band: s.band,
      cranksUsed: Math.min(s.cranksUsable, 10),
      q: s.q,
      precisionLo: s.precisionLo, precisionHi: s.precisionHi,
      lo: s.q && s.q.tier !== 'withheld' && finite(s.q.lo) ? s.q.lo / 100 : null,
      hi: s.q && s.q.tier !== 'withheld' && finite(s.q.hi) ? s.q.hi / 100 : null,
      segment, breakBefore: prev != null && prev.segment !== segment,
      headlineSet: s.headlineSet,
    });
  }
  return out;
}

/** A run of consecutive cranks refused because the temperature was not a measurement (annotated on the chart). */
export interface SohTempGap { fromS: number; toS: number; n: number }

/**
 * The frozen-temperature gaps in the health history: runs of consecutive
 * cranks (time order) refused because the monitor's temperature was stuck or
 * annotated as not a measurement (temp-frozen, dq-temperature). A chart marks
 * them so a stretch with no points reads as "could not be measured", not
 * "nothing changed". Only an admitted crank ends a run; other refusals sit
 * inside it.
 */
export function sohTempGaps(cranks: readonly GradedCrank[], chemistry: unknown, anchors: readonly RestedAnchor[] = []): SohTempGap[] {
  const sorted = cranks
    .filter((c) => c.epochS != null && Number.isFinite(c.epochS) && c.epochS > 0)
    .slice().sort((a, b) => (a.epochS! - b.epochS!) || (a.seq - b.seq));
  const out: SohTempGap[] = [];
  let cur: SohTempGap | null = null;
  for (const c of sorted) {
    const why = measurementRefusal(c, chemistry, restedAnchorBefore(anchors, c.epochS))?.reason;
    if (why === 'temp-frozen' || why === 'dq-temperature') {
      if (cur) { cur.toS = c.epochS!; cur.n += 1; } else cur = { fromS: c.epochS!, toS: c.epochS!, n: 1 };
    } else if (why == null && cur) {
      out.push(cur);
      cur = null;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** One resistance-chart point (SOH-14): the trend point, its whisker, and how the line runs into it. */
export interface ResistanceChartPoint extends ResistanceTrendPoint {
  /** Half-width of the whisker, mΩ: ± (2 x CRANK_R_SIGMA.repeat) x R25 plus the cold-curve width u_i. */
  whisker: number;
  /** The capture segment differs from the previous point's: the line breaks here (plan 4.3). */
  breakBefore: boolean;
  /** A start after 8 h or more of rest (restClass 'rested'), marked on the chart. */
  rested: boolean;
  /** resistanceAcrossBatteries only: the battery this start belongs to, and its label. */
  batteryId?: string;
  batteryLabel?: string;
  /** resistanceAcrossBatteries only: the first start of a later battery (the line breaks here). */
  batteryBreak?: boolean;
}

/**
 * The history screen's resistance chart from resistanceTrendPoints (which
 * already admits only measurement-grade cranks, as CDR R25): each point's
 * whisker of ± (2 x 1.22 %) plus u_i, a break wherever the capture segment
 * changes, and the rested starts marked. `segments` lists the segments in
 * the order the line meets them.
 */
export function resistanceChartSeries(pts: readonly ResistanceTrendPoint[]): { points: ResistanceChartPoint[]; segments: string[] } {
  const sorted = [...pts].sort((a, b) => a.t - b.t);
  const segments: string[] = [];
  const points = sorted.map((p, i) => {
    if (!segments.includes(p.segment)) segments.push(p.segment);
    return {
      ...p,
      whisker: p.v * 2 * CRANK_R_SIGMA.repeat + p.u,
      breakBefore: i > 0 && sorted[i - 1].segment !== p.segment,
      rested: p.restClass === 'rested',
    };
  });
  return { points, segments };
}

/**
 * Each board's finished points as one chart series in time order (Chris, 2026-11-05: Luke's car reads as one vehicle,
 * OPEN_WORK E20). A chart's gapS is what breaks the line, at hours nobody logged.
 */
export function joinBoardPoints<T extends { t: number }>(boards: readonly (readonly T[])[]): T[] {
  return boards.flat().sort((a, b) => a.t - b.t);
}

/** Earlier boards' charge series and the live board's as one: the live board's caveats, every board's points. */
export function joinSocHistory(earlier: readonly SocHistory[], own: SocHistory): SocHistory {
  const all = [...earlier, own];
  const longest = all.map((h) => h.longestUnanchoredH).filter((h): h is number => h != null);
  return {
    ...own,
    counted: joinBoardPoints(all.map((h) => h.counted)),
    rested: all.flatMap((h) => h.rested).sort((a, b) => a.t - b.t),
    notPlotted: all.reduce((n, h) => n + (h.notPlotted ?? 0), 0),
    withheld: all.reduce((n, h) => n + (h.withheld ?? 0), 0),
    excludedOcv: all.reduce((n, h) => n + (h.excludedOcv ?? 0), 0),
    ...(all.some((h) => h.beforeOwnAnchor) ? { beforeOwnAnchor: all.reduce((n, h) => n + (h.beforeOwnAnchor ?? 0), 0) } : {}),
    breaks: {
      noAnchor: all.reduce((n, h) => n + (h.breaks?.noAnchor ?? 0), 0),
      fault: all.reduce((n, h) => n + (h.breaks?.fault ?? 0), 0),
      reboot: all.reduce((n, h) => n + (h.breaks?.reboot ?? 0), 0),
      withheld: all.reduce((n, h) => n + (h.breaks?.withheld ?? 0), 0),
    },
    longestUnanchoredH: longest.length ? Math.max(...longest) : null,
  };
}

/* ---------------------------------------------------------------- SoC */

/** One hour of the board's logged state of charge (fraction 0..1). */
export interface HourlySoc { hour_s: number; soc: number }

/**
 * One hour of the board's log, summarised for the count's band: time at each
 * MEASURED temperature (whole-°C bins), time at no measured temperature, the
 * charge and discharge it logged, and whether anything in it cannot be bounded.
 */
export interface SocHour {
  hour_s: number;
  /** Seconds at a measured temperature, keyed by floor(°C). */
  bins: Record<number, number>;
  /** Seconds at an unmeasured temperature, or covered by no row. */
  invalidS: number;
  chargeAh: number;
  dischargeAh: number;
  /** A refused or DQ 'charge'-excluded row, or a log hole longer than LOG_GAP_S, in this hour. */
  fault: boolean;
  source: 'raw' | 'rollup';
  /**
   * A rollup hour only: a bound on |net| over the hour, Ah - max(|a_max|, |a_min|) x 1 h. Its chargeAh and
   * dischargeAh are throughput bounds, and their difference is NOT a bound on the net (B4.2 review).
   */
  netBoundAh?: number;
}

/** A moment the board's count was (or may have been) re-anchored, with the reading it was anchored on. */
export interface SocAnchor {
  epochS: number;
  kind: AnchorBandKind;
  /** The anchoring reading; null volts or temperature: the anchor cannot be banded, nor anything counted from it. */
  volts: number | null;
  tempC: number | null;
  /** The B1.6 verdict on tempC: false refuses; null = not judged. */
  tempValid: boolean | null;
  /** How long it had rested (the 12-hour reading's clock). */
  parkedS: number | null;
  voltsCalibrated?: boolean | null;
  /** 'byte' (the RawState anchor byte, 0.34.0+) or 'reading' (a published reading - the inference). */
  source: 'byte' | 'reading';
}

/** OCV-1: a dot is filled only at these tiers (Good or better); Estimated and Rough are hollow; withheld has no dot. */
export const SOC_DOT_FILLED_TIERS: readonly Tier[] = ['confirmed', 'good'];
export const dotFilled = (t: Tier): boolean => SOC_DOT_FILLED_TIERS.includes(t);

/** A resting reading drawn as a dot: a RestedAnchor, optionally saying where it came from. */
export type SocDotInput = RestedAnchor & { source?: ReadingSource };

export interface SocHistory {
  /**
   * The board's coulomb count, percent, one point per hour it logged one (an
   * hourly average); lo/hi the qualified band's edges, absent where the band
   * breaks; `tier` the band's tier; `rollup` when the hour comes from the
   * phone's hourly rollups (the raw samples were pruned).
   */
  counted: {
    t: number; v: number; lo?: number; hi?: number; tier?: Tier; rollup?: boolean;
    /** socAcrossBatteries only: the battery, and a break before the first hour of a later battery. */
    batteryId?: string; breakBefore?: boolean; batteryBreak?: boolean;
  }[];
  /**
   * Resting readings with a charge figure, percent on the chemistry curve.
   * `settled` = filled = tier Good or better; Estimated and Rough are hollow.
   * No entry for a withheld figure or an unmeasured temperature.
   * `frozen` is never set any more; it stays optional for old callers.
   */
  rested: { t: number; v: number; volts: number; settled: boolean; tier?: Tier; lo?: number; hi?: number; frozen?: boolean; batteryId?: string }[];
  /** Resting readings in the window left out because their temperature was not measured (B1.6). */
  notPlotted?: number;
  /** Resting readings left out because their figure is withheld (wider than the Rough bar). */
  withheld?: number;
  /** Resting readings left out because a data-quality annotation excludes them for 'ocv' (not a temperature verdict). */
  excludedOcv?: number;
  /** The longest stretch, in hours, the count ran without a re-anchor the phone knows of; null without one. */
  longestUnanchoredH: number | null;
  /** Why points carry no band, counted (for the caption). `withheld` = qualify withheld the band (wider than the Rough bar, or a withholding cap). */
  breaks?: { noAnchor: number; fault: number; reboot: number; withheld: number };
  /** The newest banded point's qualifier (the caption's terms). */
  bandQ?: Qualified | null;
  /** The offset term's growth for a day at the newest logged temperature, points of capacity (unzeroed only). */
  offsetPtsPerDay?: number | null;
  /**
   * Hours carrying no band because the caller passed no log summary (`hours`) at all - not a fault in the
   * log, so not counted under breaks.fault (B4.2 review).
   */
  unsummarized?: number;
  /**
   * Hours carrying no band because of the anchor itself (B4.2 review round 2 split these three apart):
   *  - anchorNoReading: the count was last anchored on a reading this phone does not hold (a byte
   *    pseudo-anchor, volts unknown);
   *  - anchorTempInvalid: the anchoring reading's temperature was not a measurement (frozen sensor, not
   *    judged, or absent), so nothing counted from it can be banded;
   *  - anchorUnbandable: the reading is held and measured, but has no charge figure on the curve.
   */
  anchorNoReading?: number;
  anchorTempInvalid?: number;
  anchorUnbandable?: number;
  /** Hours carrying no band because the battery has no rating (capacity) or no known chemistry: no points to put the range in. */
  noRating?: number;
  /**
   * socHistoryForSpan (E45 A3 review S1): hours of a REPLACED battery's span before the board's first re-anchor inside
   * it, left out of the line - the board's count there was still anchored on the previous battery's rest (the
   * headline refuses the same count: shownCharge.boardForBattery / socStateForBattery).
   */
  beforeOwnAnchor?: number;
  /**
   * The current-channel caveat from THIS board's band (B3.4 acceptance): its calibration, its shunt, the
   * newest MEASURED board temperature in the summaries (else unknown) and its capacity. `currentCaveat` is
   * the unzeroed sentence (null once zeroed); `driftCaveat` the zeroed board's drift sentence (null while
   * unzeroed or once the itc is set); `zeroedNow` which of the two applies. Absent from an old caller's
   * result; the caption then falls back to the generic sentence.
   */
  caveats?: { zeroedNow: boolean; currentCaveat: string | null; driftCaveat: string | null; zeroForced?: boolean };
}

/** A row of the board's log as socHistoryHours reads it (DB SampleRow fits). */
export interface SocLogRow {
  epoch_s: number;
  volts: number | null;
  amps: number | null;
  temp_c: number | null;
  /**
   * The B1.6 verdict on this row's temperature (tempInvalidAt). Only `true` is a measurement: absent or false
   * is time at an unmeasured temperature (|ΔT| = 35 °C), never a measured one (B4.2 review round 2 - it used
   * to fail open).
   */
  tempValid?: boolean;
  /** Excluded for the 'charge' purpose by a data-quality annotation (excludedAt). */
  excluded?: boolean;
}

/** A rollup hour as socHistoryHours reads it (DB RollupRow fits). */
export interface SocRollupHour {
  hour_s: number; a_min?: number | null; a_max?: number | null; a_avg?: number | null; n?: number | null;
  /** The hour's highest voltage: at or above CHARGING_VOLTS the engine ran (10 s rows), and unknown counts as that. */
  v_max?: number | null;
}

/**
 * A rollup hour with fewer samples than this may hide a hole longer than
 * LOG_GAP_S (at the slowest 60 s parked cadence, 60 - 20 = 40 rows), so it is a
 * fault: the count cannot be banded across it. Lower is looser. The count only
 * holds at the parked cadence: an hour whose v_max shows charging (10 s rows
 * while driving, so 40 rows can sit beside a long hole), or whose v_max is
 * unknown, is a fault whatever its n (B4.2 review).
 */
export const ROLLUP_MIN_ROWS = 40;

/**
 * The hour summaries socHistory bands the count over, from the raw log (each
 * row's current held until the next row, at most LOG_GAP_S, at its temperature
 * when that is a measurement) and, for hours with no raw rows, the rollups
 * (temperature not judged: invalid; charge and discharge from the hour's
 * extreme currents x 1 h, an upper bound; under ROLLUP_MIN_ROWS rows a fault).
 */
export function socHistoryHours(
  rows: readonly SocLogRow[], rollups: readonly SocRollupHour[] = [], opts: { shuntMicroOhm?: number | null } = {},
): SocHour[] {
  const by = new Map<number, SocHour>();
  const hourOf = (t: number) => Math.floor(t / HOUR) * HOUR;
  const get = (h: number, source: SocHour['source']): SocHour => {
    let x = by.get(h);
    if (!x) { x = { hour_s: h, bins: {}, invalidS: 0, chargeAh: 0, dischargeAh: 0, fault: false, source }; by.set(h, x); }
    return x;
  };
  // Spread `dt` seconds from `from` across the hours it covers.
  const spread = (from: number, dt: number, f: (h: SocHour, s: number) => void) => {
    let t = from;
    let left = dt;
    while (left > 1e-9) {
      const h = hourOf(t);
      const s = Math.min(left, h + HOUR - t);
      f(get(h, 'raw'), s);
      t += s; left -= s;
    }
  };
  const shunt = opts.shuntMicroOhm ?? null;
  const inW = rows.filter((r) => finite(r.epoch_s)).slice().sort((a, b) => a.epoch_s - b.epoch_s);
  for (let k = 0; k < inW.length; k++) {
    const r = inW[k];
    const own = get(hourOf(r.epoch_s), 'raw');
    const refused = r.excluded === true || isImplausibleCurrentSample(r.volts, r.amps, shunt);
    if (refused) own.fault = true;
    const next = k + 1 < inW.length ? inW[k + 1].epoch_s : r.epoch_s;
    const dt = next - r.epoch_s;
    if (!(dt > 0)) continue;
    const held = Math.min(dt, LOG_GAP_S);
    const tC = finite(r.temp_c) && r.tempValid === true ? r.temp_c : null;
    spread(r.epoch_s, held, (h, s) => {
      if (tC == null) h.invalidS += s;
      else { const b = Math.floor(tC); h.bins[b] = (h.bins[b] ?? 0) + s; }
      if (!refused && finite(r.amps)) {
        if (r.amps > 0) h.chargeAh += (r.amps * s) / HOUR; else h.dischargeAh += (-r.amps * s) / HOUR;
      }
    });
    // A hole: nobody can bound what was counted in it.
    if (dt > LOG_GAP_S) spread(r.epoch_s + held, dt - held, (h, s) => { h.invalidS += s; h.fault = true; });
  }
  for (const r of rollups) {
    if (!finite(r.hour_s) || by.has(r.hour_s)) continue;
    const h = get(r.hour_s, 'rollup');
    h.invalidS = HOUR;
    const hi = finite(r.a_max) ? r.a_max : finite(r.a_avg) ? r.a_avg : null;
    const lo = finite(r.a_min) ? r.a_min : finite(r.a_avg) ? r.a_avg : null;
    if (hi == null || lo == null) h.fault = true;
    else { h.chargeAh = Math.max(0, hi); h.dischargeAh = Math.max(0, -lo); h.netBoundAh = Math.max(Math.abs(hi), Math.abs(lo)); }
    if (!(finite(r.n) && r.n >= ROLLUP_MIN_ROWS)) h.fault = true;
    if (!finite(r.v_max) || r.v_max >= CHARGING_VOLTS) h.fault = true;
  }
  return [...by.values()].sort((a, b) => a.hour_s - b.hour_s);
}

/** An estimator read as socAnchorsFrom reads it (DB EstimatorStateRow fits). */
export interface SocAnchorRead {
  read_at: number;
  anchor_byte?: number | null;
  flags?: number | null;
  firmware?: string | null;
  last_ocv_volts?: number | null;
  last_ocv_temp_c?: number | null;
  last_ocv_epoch?: number | null;
  last_ocv_rested_s?: number | null;
}

/** A published reading as socAnchorsFrom reads it (restReadings.BoardOcv fits). */
export interface SocAnchorReading { epoch_s: number; method: number | null; volts: number; temp_c: number | null; rested_s: number }

/** The board's 12-hour reading (ocvw::Method TrueRested). */
const METHOD_TRUE_RESTED = 2;

/**
 * The count's re-anchors, oldest first.
 *
 *  - Where the firmware reports the RawState anchor byte (rawStateMeaning):
 *    each anchored read names its anchor. When the read also says its last
 *    reading DID anchor the count (OCV_UNANCHORED clear) and that reading is
 *    within the reported age, the anchor is that reading, at its own time.
 *    Otherwise it is placed at read_at - age (the OLDEST it can be: the
 *    widest band), with no reading (so nothing is banded from it). The byte
 *    era starts at the oldest anchor any such read can name.
 *  - Before that (or with no such read): every published reading is taken as
 *    a re-anchor (main.cpp setSoc on each OCV-method change) - the existing
 *    inference - EXCEPT a reading a read says did not anchor the count
 *    (OCV_UNANCHORED set for that reading's epoch).
 *
 * `tempInvalidAt` is the B1.6 verdict on a reading's temperature (absent:
 * not judged, passed on as null, never as valid - socHistory bands from an
 * anchor only on a positive verdict, so a null one carries no band).
 */
export function socAnchorsFrom(a: {
  reads?: readonly SocAnchorRead[];
  readings?: readonly SocAnchorReading[];
  firmware?: string | null;
  tempInvalidAt?: (epochS: number, tempC: number | null) => boolean;
  voltsCalibratedAt?: (epochS: number) => boolean;
}): SocAnchor[] {
  const out = new Map<number, SocAnchor>();
  // Byte anchors whose reading is not known: [read_at - ageMax, read_at - ageMin], merged below.
  const pseudo: { lo: number; hi: number; anchor: SocAnchor }[] = [];
  const unanchoredEpochs = new Set<number>();
  let byteFrom = Infinity;
  const invalid = (e: number, t: number | null): boolean | null => (a.tempInvalidAt ? a.tempInvalidAt(e, t) : null);
  for (const r of a.reads ?? []) {
    if (!finite(r.read_at)) continue;
    const fw = r.firmware ?? a.firmware ?? null;
    if (!rawStateMeaning(fw).anchorByte || !finite(r.anchor_byte)) continue;
    const acc = accuracyRawFields(r.anchor_byte, finite(r.flags) ? r.flags : 0, fw);
    const ocvE = finite(r.last_ocv_epoch) && r.last_ocv_epoch > 0 ? r.last_ocv_epoch : null;
    // Byte 2 must be stored with the read for OCV_UNANCHORED to mean anything (a null flags column is unknown).
    const unanchored = finite(r.flags) ? acc.ocvUnanchored : null;
    if (unanchored === true && ocvE != null) unanchoredEpochs.add(ocvE);
    const ageMax = finite(acc.anchorAgeMaxS) ? acc.anchorAgeMaxS : null;
    // An unreported age (155 h+ or unknown): this read names no anchor.
    if (ageMax == null) continue;
    byteFrom = Math.min(byteFrom, r.read_at - ageMax);
    if (!acc.anchored || acc.anchorKind == null) continue;
    const kind: AnchorBandKind = acc.anchorKind === 'rested12h' ? 'rested12h' : 'rested65orRestored';
    const known = unanchored === false && ocvE != null && ocvE >= r.read_at - ageMax - 60 && ocvE <= r.read_at;
    const at = known ? ocvE! : r.read_at - ageMax;
    const tC = known && finite(r.last_ocv_temp_c) ? r.last_ocv_temp_c : null;
    const inv = known ? invalid(at, tC) : null;
    const anchor: SocAnchor = {
      epochS: at, kind,
      volts: known && finite(r.last_ocv_volts) ? r.last_ocv_volts : null,
      tempC: tC, tempValid: inv == null ? null : !inv,
      parkedS: known && finite(r.last_ocv_rested_s) ? r.last_ocv_rested_s : null,
      voltsCalibrated: a.voltsCalibratedAt ? a.voltsCalibratedAt(at) : false, source: 'byte',
    };
    if (!known) {
      // The age code's lower edge: an hour under its upper one through 31 h, four hours under it beyond.
      const ageMin = Math.max(0, ageMax - (ageMax <= 31 * 3600 ? 3600 : 4 * 3600));
      pseudo.push({ lo: at, hi: r.read_at - ageMin, anchor });
      continue;
    }
    const cur = out.get(at);
    // The same anchor named again: keep the one that knows its reading.
    if (!cur || (cur.volts == null && anchor.volts != null)) out.set(at, anchor);
  }
  // ⚠️ ONE PSEUDO-ANCHOR PER ANCHOR, NOT ONE PER READ (B4.2 review). Each read naming an anchor it cannot
  // place adds a volts-null anchor at read_at - ageMax, which moves with the quantised age code; reads whose
  // windows overlap are taken as one, kept at the OLDEST edge (the widest band) - but never merged across an
  // anchor whose reading is known, so no hour moves from a volts-null anchor to a banded one.
  pseudo.sort((x, y) => x.lo - y.lo);
  const knownAt = [...out.values()].filter((x) => x.volts != null).map((x) => x.epochS);
  let group: { lo: number; hi: number; anchor: SocAnchor } | null = null;
  const flush = () => {
    if (!group) return;
    const cur = out.get(group.lo);
    if (!cur) out.set(group.lo, group.anchor);
    group = null;
  };
  for (const p of pseudo) {
    const g = group as { lo: number; hi: number; anchor: SocAnchor } | null;
    if (g && p.lo <= g.hi && !knownAt.some((k) => k > g.lo && k <= p.lo)) {
      g.hi = Math.max(g.hi, p.hi);
      // 12 h kind only when every merged read says so (the wider anchor band otherwise).
      if (p.anchor.kind !== g.anchor.kind) g.anchor = { ...g.anchor, kind: 'rested65orRestored' };
      continue;
    }
    flush();
    group = { lo: p.lo, hi: p.hi, anchor: p.anchor };
  }
  flush();
  for (const r of a.readings ?? []) {
    if (!finite(r.epoch_s) || r.epoch_s <= 0 || r.epoch_s >= byteFrom) continue;
    if (unanchoredEpochs.has(r.epoch_s) || out.has(r.epoch_s)) continue;
    const inv = invalid(r.epoch_s, r.temp_c ?? null);
    out.set(r.epoch_s, {
      epochS: r.epoch_s,
      kind: r.method === METHOD_TRUE_RESTED ? 'rested12h' : 'rested65orRestored',
      volts: finite(r.volts) ? r.volts : null, tempC: r.temp_c ?? null, tempValid: inv == null ? null : !inv,
      parkedS: finite(r.rested_s) ? r.rested_s : null,
      voltsCalibrated: a.voltsCalibratedAt ? a.voltsCalibratedAt(r.epoch_s) : false, source: 'reading',
    });
  }
  return [...out.values()].sort((x, y) => x.epochS - y.epochS);
}

/**
 * Spans in which the monitor restarted, from consecutive estimator reads whose
 * reboot count went up: the restart lies somewhere in (earlier read, later
 * read], so the whole span breaks the count's band.
 */
export function rebootSpansFrom(reads: readonly { read_at: number; reboots?: number | null }[]): { fromS: number; toS: number }[] {
  const xs = reads.filter((r) => finite(r.read_at) && finite(r.reboots)).slice().sort((a, b) => a.read_at - b.read_at);
  const out: { fromS: number; toS: number }[] = [];
  for (let i = 1; i < xs.length; i++) {
    if ((xs[i].reboots as number) > (xs[i - 1].reboots as number)) out.push({ fromS: xs[i - 1].read_at, toS: xs[i].read_at });
  }
  return out;
}

/** Why a counted hour has no band (other than qualify withholding it). */
type NoBand = 'no-anchor' | 'fault' | 'reboot' | 'no-summary' | 'no-rating' | 'anchor-no-reading' | 'anchor-temp' | 'anchor-unbandable';
/** The answer for one counted hour: its qualified band, or why it has none. */
type BandAnswer = Qualified | NoBand;
/** One anchor's band over a window, before qualify: its terms, caps and the anchor's constituents. */
interface WindowBand { terms: Term[]; caps: Cap[]; constituents: Term[] }

/** Term-by-term union (each id at its widest lo and hi; ids in only one kept): never narrower than either. */
/**
 * The term-by-term union of two sides of a straddling hour: each term at its widest, and resolved only when
 * BOTH sides resolved it (review round 3) - an unresolved term on either side keeps the union unresolved, so
 * qualify's Confirmed-to-Good demotion is never lost. Exported for its unit test.
 */
export function unionTerms(x: readonly Term[], y: readonly Term[]): Term[] {
  const out = x.map((t) => ({ ...t }));
  for (const t of y) {
    const i = out.findIndex((u) => u.id === t.id);
    if (i < 0) out.push({ ...t });
    else out[i] = { ...out[i], lo: Math.max(out[i].lo, t.lo), hi: Math.max(out[i].hi, t.hi), resolved: out[i].resolved && t.resolved };
  }
  return out;
}
const unionBand = (x: WindowBand, y: WindowBand): WindowBand => ({
  terms: unionTerms(x.terms, y.terms), caps: [...new Set([...x.caps, ...y.caps])], constituents: unionTerms(x.constituents, y.constituents),
});

/**
 * @param raw     hourly averages of the raw samples still on the phone (DB.listHourlySoc)
 * @param rollups hourly rollups for the hours whose raw samples were pruned (DB.listRollups)
 * @param anchors resting readings to draw as dots - the SAME anchors the SoH gate uses
 *                (qualifiedRestedAnchors, plus the store's pre-crank log anchors), with
 *                their temperature verdicts (markFrozenAnchors)
 * @param hours   the log summarised per hour (socHistoryHours). Without it no hour can
 *                be banded, so no band is drawn (the refusing direction)
 * @param countAnchors the count's re-anchors (socAnchorsFrom). `reanchorsS` is the old
 *                epoch-only form: its anchors carry no reading, so nothing is banded from them
 */
export function socHistory(a: {
  raw: HourlySoc[];
  rollups: { hour_s: number; soc_avg: number | null }[];
  anchors: SocDotInput[];
  chemistry: unknown;
  sinceS: number;
  /** DEPRECATED epoch-only re-anchors: they place anchors but carry no reading, so nothing is banded from them. */
  reanchorsS?: number[];
  countAnchors?: SocAnchor[];
  hours?: SocHour[];
  /** Monitor restarts (rebootSpansFrom): the band breaks across them until the next re-anchor. */
  rebootSpans?: { fromS: number; toS: number }[];
  ratedAh?: number | null;
  ratedCca?: number | null;
  zeroed?: number | boolean | null;
  /**
   * The board's calibration (socCharge.chargeCalFromSnapshots, or tripParkData.offsetCalFrom with the itc and
   * shunt-check effect times). Each window is banded under the calibration it was counted under (tripCalAt:
   * zero, itc and shunt check only from when each took effect; zeroed only when `zeroed` agrees), and the
   * self-current flag likewise from `selfCurrentAtS` (null or absent = unknown time = not applied; the same rule
   * as socCharge.selfSubtractedFrom, B5.3 review round 2). Absent: `zeroed` with
   * no zero temperature and no known zero time, so no past window is banded as zeroed.
   */
  cal?: (TripCal & { selfCurrentAtS?: number | null }) | null;
  deviceId?: string | null;
  /** Was the voltage calibrated when a reading was taken (socCharge.voltsCalibratedAt)? Absent: no. */
  voltsCalibratedAt?: (epochS: number) => boolean;
  /** Annotations, for the dots' 'ocv'-purpose exclusions (a reading inside one is not drawn). Needs deviceId. */
  annotations?: readonly DqAnnotation[];
}): SocHistory {
  const byHour = new Map<number, { s: number; rollup: boolean }>();
  // Rollups first, so an hour that still has its raw samples is read from those.
  for (const r of a.rollups) {
    if (r.soc_avg != null && Number.isFinite(r.soc_avg) && r.hour_s >= a.sinceS) byHour.set(r.hour_s, { s: r.soc_avg, rollup: true });
  }
  for (const r of a.raw) {
    if (Number.isFinite(r.soc) && r.hour_s >= a.sinceS) byHour.set(r.hour_s, { s: r.soc, rollup: false });
  }
  const pts = [...byHour.entries()]
    .filter(([, x]) => x.s >= 0 && x.s <= 1)
    .sort((x, y) => x[0] - y[0]);

  // Re-anchors, ascending: the anchor byte / readings, plus the deprecated epoch-only form.
  const anchorList: SocAnchor[] = [...(a.countAnchors ?? [])];
  for (const e of a.reanchorsS ?? []) {
    if (finite(e) && !anchorList.some((x) => x.epochS === e)) {
      anchorList.push({ epochS: e, kind: 'rested65orRestored', volts: null, tempC: null, tempValid: null, parkedS: null, source: 'reading' });
    }
  }
  anchorList.sort((x, y) => x.epochS - y.epochS);
  const anchorAt = (t: number): SocAnchor | null => {
    let at: SocAnchor | null = null;
    for (const x of anchorList) { if (x.epochS <= t) at = x; else break; }
    return at;
  };
  /** The anchors strictly inside (fromS, toS), oldest first. */
  const anchorsIn = (fromS: number, toS: number): SocAnchor[] => anchorList.filter((x) => x.epochS > fromS && x.epochS < toS);

  const hours = new Map<number, SocHour>((a.hours ?? []).map((h) => [h.hour_s, h]));
  const cap = capacityFor({ rated_ah: a.ratedAh ?? null, rated_cca: a.ratedCca ?? null });
  // ⚠️ A ZERO OF UNKNOWN AGE NEVER NARROWS A PAST WINDOW (B4.2 review round 2): the `zeroed`-only form
  // carries no zero time, so it is null (unknown), and tripCalAt bands every past window as unzeroed.
  const baseCal: TripCal & { selfCurrentAtS?: number | null } = a.cal ?? { deviceId: a.deviceId ?? null, zeroed: isZeroed(a.zeroed), zeroedAtS: null };
  const deviceId = baseCal.deviceId ?? a.deviceId ?? null;
  /** The calibration a window counted from `fromS` was under (tripCalAt's rule, as each drive is banded). */
  const calFor = (fromS: number): OffsetCal & { selfCurrentSet: boolean } => {
    // ⚠️ UNKNOWN EFFECT TIME = NOT APPLIED, absent included (B5.3 review round 2). An absent selfCurrentAtS used
    // to count as applied, unlike socCharge.selfSubtractedFrom; latent (no caller sets selfCurrentSet today), and
    // it can only widen a window (the one-sided term in place of the measured two-sided one).
    const at = baseCal.selfCurrentAtS;
    const selfApplied = finite(at) && at <= fromS;
    return { ...tripCalAt(baseCal, fromS, a.zeroed), deviceId, selfCurrentSet: baseCal.selfCurrentSet === true && selfApplied };
  };
  const chem = isChemistry(a.chemistry) ? (a.chemistry as Chemistry) : null;
  const breaks = { noAnchor: 0, fault: 0, reboot: 0, withheld: 0 };
  let bandQ: Qualified | null = null;
  let unsummarized = 0;
  let noRating = 0;
  const anchorWhy = { noReading: 0, tempInvalid: 0, unbandable: 0 };

  /** The count from `anc` over [its hour, hourS + 1 h): its band, or why there is none. */
  const windowBand = (anc: SocAnchor, hourS: number): WindowBand | NoBand => {
    const fromH = Math.floor(anc.epochS / HOUR) * HOUR;
    const toS = hourS + HOUR;
    if ((a.rebootSpans ?? []).some((r) => r.toS > anc.epochS && r.fromS < toS)) return 'reboot';
    const cal = calFor(anc.epochS);
    const wider = (x: number, y: number) => (currentOffsetBandA(cal, x).a >= currentOffsetBandA(cal, y).a ? x : y);
    const intervals: { dtS: number; tC: number | null }[] = [];
    let chargeAh = 0;
    let dischargeAh = 0;
    // The net: signed over the raw hours, only bounded (either sign) over the rollup hours.
    let rawNetAh = 0;
    let rollupNetBoundAh = 0;
    let tMin: number | null = null;
    for (let h = fromH; h < toS; h += HOUR) {
      const x = hours.get(h);
      // No summaries passed at all: nothing to band from, but no fault either (the caption says which).
      if (!x && a.hours == null) return 'no-summary';
      if (!x || x.fault) return 'fault';
      for (const [k, dt] of Object.entries(x.bins)) {
        const t = Number(k);
        if (!(dt > 0) || !Number.isFinite(t)) continue;
        intervals.push({ dtS: dt, tC: wider(t, t + 1) });
        tMin = tMin == null ? t : Math.min(tMin, t);
      }
      if (x.invalidS > 0) intervals.push({ dtS: x.invalidS, tC: null });
      chargeAh += x.chargeAh;
      dischargeAh += x.dischargeAh;
      if (x.source === 'rollup') rollupNetBoundAh += x.netBoundAh ?? Math.max(x.chargeAh, x.dischargeAh);
      else rawNetAh += x.chargeAh - x.dischargeAh;
    }
    if (!cap || chem == null) return 'no-rating';
    // ⚠️ AN ANCHOR WHOSE TEMPERATURE WAS NOT JUDGED IS NOT A MEASURED ONE (B4.2 review round 2): anchorBand
    // refuses only false; here anything but a positive verdict refuses, under its own reason.
    if (!finite(anc.volts)) return 'anchor-no-reading';
    if (anc.tempValid !== true || !finite(anc.tempC)) return 'anchor-temp';
    const anchorQ = anchorBand({
      volts: anc.volts, tempC: anc.tempC, tempValid: true, parkedS: anc.parkedS,
      voltsCalibrated: anc.voltsCalibrated ?? false, chem, kind: anc.kind,
    });
    if (!anchorQ) return 'anchor-unbandable';
    const bandFor = (netAh: number) => counterTerms({
      anchorTerms: [anchorQ.term], anchorCaps: anchorQ.caps, intervals,
      chargeAh, dischargeAh, netDeltaPct: (netAh / cap.ah) * 100,
      ratedAh: cap.ah, capacitySource: cap.source, cal,
      selfCurrentSet: cal.selfCurrentSet, shuntVerified: cal.shuntVerified === true,
      tMinC: tMin, faultInWindow: false,
    });
    // ⚠️ A ROLLUP HOUR'S NET HAS NO SIGN (B4.2 review): the capacity terms are asymmetric in the net's sign, so
    // with rollup hours in the window the band is the union of the two extremes, term by term.
    let band = bandFor(rawNetAh);
    if (rollupNetBoundAh > 0) {
      const up = bandFor(rawNetAh + rollupNetBoundAh);
      const down = bandFor(rawNetAh - rollupNetBoundAh);
      band = {
        terms: up.terms.map((t, i) => {
          const d = down.terms[i]?.id === t.id ? down.terms[i] : down.terms.find((x) => x.id === t.id);
          return d ? { ...t, lo: Math.max(t.lo, d.lo), hi: Math.max(t.hi, d.hi) } : t;
        }),
        caps: [...new Set([...up.caps, ...down.caps])],
      };
    }
    return { terms: band.terms, caps: band.caps, constituents: anchorQ.constituents };
  };

  const banded = (hourS: number, v: number): BandAnswer => {
    // The anchor at or before the hour BEGAN, then every re-anchor inside the hour: the hour's average holds a
    // count from each, so it is banded only when each gives a band, with their union.
    const first = anchorAt(hourS);
    if (!first) return 'no-anchor';
    let acc: WindowBand | null = null;
    for (const anc of [first, ...anchorsIn(hourS, hourS + HOUR)]) {
      const w = windowBand(anc, hourS);
      if (typeof w === 'string') return w;
      // Each side on its own first: a side qualify withholds withholds the hour.
      const q = qualify('charge_pct', v, w.terms, w.caps, { constituents: w.constituents });
      if (q.tier === 'withheld' || !finite(q.lo) || !finite(q.hi)) return q;
      acc = acc ? unionBand(acc, w) : w;
    }
    return qualify('charge_pct', v, acc!.terms, acc!.caps, { constituents: acc!.constituents });
  };

  const counted: SocHistory['counted'] = pts.map(([t, x]) => {
    const v = Math.round(x.s * 1000) / 10;
    const base = { t, v, ...(x.rollup ? { rollup: true } : {}) };
    const q = banded(t, v);
    if (q === 'no-anchor') { breaks.noAnchor += 1; return base; }
    if (q === 'fault') { breaks.fault += 1; return base; }
    if (q === 'reboot') { breaks.reboot += 1; return base; }
    if (q === 'no-summary') { unsummarized += 1; return base; }
    if (q === 'no-rating') { noRating += 1; return base; }
    if (q === 'anchor-no-reading') { anchorWhy.noReading += 1; return base; }
    if (q === 'anchor-temp') { anchorWhy.tempInvalid += 1; return base; }
    if (q === 'anchor-unbandable') { anchorWhy.unbandable += 1; return base; }
    if (q.tier === 'withheld' || !finite(q.lo) || !finite(q.hi)) { breaks.withheld += 1; return base; }
    bandQ = q;
    return { ...base, lo: Math.round(q.lo * 10) / 10, hi: Math.round(q.hi * 10) / 10, tier: q.tier };
  });

  let longest: number | null = null;
  // A byte anchor with no reading is not a re-anchor this phone knows of: it does not shorten the stretch.
  const re = anchorList.filter((x) => !(x.source === 'byte' && x.volts == null)).map((x) => x.epochS);
  if (re.length && pts.length) {
    const firstT = pts[0][0];
    const inWin = [firstT, ...re.filter((x) => x > firstT && x <= pts[pts.length - 1][0]), pts[pts.length - 1][0] + HOUR];
    for (let i = 1; i < inWin.length; i++) longest = Math.max(longest ?? 0, (inWin[i] - inWin[i - 1]) / HOUR);
  }

  // The dots: each resting reading qualified as a charge figure (OCV-1).
  const seen = new Set<number>();
  const rested: SocHistory['rested'] = [];
  const unmeasured = new Set<number>();
  const withheldSet = new Set<number>();
  // Inside an annotation that excludes the reading for 'ocv' (boot burst, interleaved streams, clock): counted on its own.
  const excludedSet = new Set<number>();
  for (const x of a.anchors) {
    if (!(x.epochS >= a.sinceS) || !Number.isFinite(x.volts) || seen.has(x.epochS)) continue;
    // An unknown chemistry has no curve for any reading (not a temperature problem): no dots, uncounted.
    if (chem == null) continue;
    const ocvExcluded = a.deviceId != null && (a.annotations ?? []).length > 0
      && coveringAnnotations(a.annotations!, a.deviceId, x.epochS, x.epochS, 'ocv').length > 0;
    if (ocvExcluded) { excludedSet.add(x.epochS); continue; }
    if (!anchorTempValid(x)) { unmeasured.add(x.epochS); continue; }
    const source: ReadingSource = x.source ?? 'log';
    const clock = finite(x.clockS) ? x.clockS : finite(x.restedS) ? x.restedS : null;
    const q = qualifiedReading(x.volts, {
      source, parkedS: clock, quietS: null, restedS: finite(x.restedS) ? x.restedS : null,
      tempValid: true, tempC: x.tempC ?? null, voltsCalibrated: a.voltsCalibratedAt ? a.voltsCalibratedAt(x.epochS) : false,
      chemistry: chem, isEma: source === 'log',
    }).socQ;
    if (q.tier === 'withheld' || q.value == null) {
      if (q.caps.includes('temperature-invalid')) unmeasured.add(x.epochS); else withheldSet.add(x.epochS);
      continue;
    }
    seen.add(x.epochS);
    rested.push({
      t: x.epochS, v: Math.round(q.value), volts: x.volts, settled: dotFilled(q.tier), tier: q.tier,
      ...(finite(q.lo) && finite(q.hi) ? { lo: q.lo, hi: q.hi } : {}),
    });
  }
  for (const t of seen) { unmeasured.delete(t); withheldSet.delete(t); excludedSet.delete(t); }
  for (const t of excludedSet) { unmeasured.delete(t); withheldSet.delete(t); }
  for (const t of unmeasured) withheldSet.delete(t);
  rested.sort((x, y) => x.t - y.t);

  // The newest MEASURED board temperature in the summaries (bins hold only measured time), at the edge of its
  // 1 °C bin whose band is wider; else unknown (the band's |ΔT| = 35 °C).
  const newestBinned = [...(a.hours ?? [])].sort((x, y) => x.hour_s - y.hour_s).reverse().find((h) => Object.keys(h.bins).length > 0);
  const tNow = newestBinned ? Math.max(...Object.keys(newestBinned.bins).map(Number)) : null;
  // The channel as it stands NOW (the caveat describes today's board, not a past window): the calibration's
  // current fields, zeroed only when the calibration says so AND a passed devices.zeroed agrees. The zero's
  // time does not matter here - a zero of unknown age is still in effect now.
  const zeroedNow = baseCal.zeroed === true && (a.zeroed === undefined || isZeroed(a.zeroed));
  // ⚠️ A FORCED ZERO IS SAID AS IT WAS (bands.FORCED_ZERO_HEAD, E38 review 119-1): the channel is unzeroed for the band, and
  // the caveat must not say "never been zeroed" of a board that was zeroed with the force option.
  const zeroForcedNow = !zeroedNow && baseCal.zeroForced === true;
  const caveatCal: OffsetCal = {
    shuntMicroOhm: baseCal.shuntMicroOhm, zeroed: zeroedNow, zeroTempC: baseCal.zeroTempC,
    itcCountsPerC: baseCal.itcCountsPerC, shuntVerified: baseCal.shuntVerified, deviceId,
    ...(zeroForcedNow ? { zeroForced: true } : {}),
  };
  const tCav = tNow == null ? null : (currentOffsetBandA(caveatCal, tNow + 1).a > currentOffsetBandA(caveatCal, tNow).a ? tNow + 1 : tNow);
  const caveats = {
    zeroedNow,
    ...(zeroForcedNow ? { zeroForced: true } : {}),
    currentCaveat: currentCaveat(zeroedNow, { cal: caveatCal, tempC: tCav, ratedAh: cap?.ah ?? null }),
    driftCaveat: zeroDriftCaveat(caveatCal, tCav),
  };
  // What a day of the unzeroed offset adds, at the newest logged temperature - at the wider edge of its bin,
  // as the caveat is (B4.2 review round 2: the floor understated it above 25 °C).
  let offsetPtsPerDay: number | null = null;
  if (cap && !zeroedNow) {
    offsetPtsPerDay = ((currentOffsetBandA(caveatCal, tCav).a * 24) / cap.ah) * 100;
  }

  return {
    counted, rested, longestUnanchoredH: longest == null ? null : Math.round(longest),
    ...(unmeasured.size ? { notPlotted: unmeasured.size } : {}),
    ...(withheldSet.size ? { withheld: withheldSet.size } : {}),
    ...(excludedSet.size ? { excludedOcv: excludedSet.size } : {}),
    breaks, bandQ, offsetPtsPerDay, caveats,
    ...(unsummarized ? { unsummarized } : {}),
    ...(noRating ? { noRating } : {}),
    ...(anchorWhy.noReading ? { anchorNoReading: anchorWhy.noReading } : {}),
    ...(anchorWhy.tempInvalid ? { anchorTempInvalid: anchorWhy.tempInvalid } : {}),
    ...(anchorWhy.unbandable ? { anchorUnbandable: anchorWhy.unbandable } : {}),
  };
}

/* ------------------------------------------------------------ captions */

const day = (t: number) => new Date(t * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "1 hour carries" / "N hours carry". */
const hoursCarry = (n: number) => `${plural(n, 'hour')} ${n === 1 ? 'carries' : 'carry'}`;

/** The largest terms (in their own units), for a caption. */
function largestTerms(q: Qualified, n: number): Term[] {
  return [...q.terms].sort((x, y) => Math.max(y.lo, y.hi) - Math.max(x.lo, x.hi)).slice(0, n);
}

/**
 * Under the charge chart: what the line, its band and the dots are, built
 * from the band's own terms, and the current-channel caveat.
 */
export function socHistoryCaption(h: SocHistory, zeroed: number | boolean | null | undefined): string {
  const parts: string[] = [];
  // The board's own state when socHistory computed it (its calibration and devices.zeroed); else the passed column.
  const zeroedNow = h.caveats ? h.caveats.zeroedNow : isZeroed(zeroed);
  if (h.counted.length) {
    parts.push("The line is the monitor's own coulomb count, each point an hourly average - an estimate. It jumps when the monitor "
      + 'anchors it to a resting reading of its own and drifts in between, and an hour that holds a re-anchor averages both sides of the jump '
      + '(it is banded only when both sides can be, with the wider of the two at each term)'
      + (h.longestUnanchoredH != null && h.longestUnanchoredH >= 24
        ? `; the longest stretch without one here was ${h.longestUnanchoredH} h.` : '.'));
    if (h.counted.some((p) => p.rollup)) {
      parts.push('Older points are the hourly averages kept once the raw readings are pruned.');
    }
    const q = h.bandQ ?? null;
    if (q && h.counted.some((p) => p.lo != null)) {
      const names = largestTerms(q, 3).map((t) => t.label.charAt(0).toLowerCase() + t.label.slice(1));
      parts.push(`The shaded band is the count's range since its last re-anchor this phone knows of (${tierWord(q.tier)} at the newest banded hour), `
        + `widest from: ${names.join('; ')}.`);
      if (!zeroedNow && h.offsetPtsPerDay != null) {
        // A forced zero is not "never zeroed" (bands.FORCED_ZERO_HEAD, E38 review 119-1): said as it was.
        const head = h.caveats?.zeroForced === true ? FORCED_ZERO_HEAD : 'The current channel has never been zeroed';
        parts.push(`${head}, so the offset part alone grows by up to ${h.offsetPtsPerDay.toFixed(1)} points a day at the newest logged temperature; ${h.caveats?.zeroForced === true ? 're-zeroing' : 'zeroing'} it (vehicle cable off the busbar) is what shrinks it.`);
      }
    }
    const b = h.breaks;
    if (b && b.noAnchor + b.fault + b.reboot + b.withheld > 0) {
      const why = [
        b.noAnchor ? `${plural(b.noAnchor, 'hour')} before the first re-anchor this phone knows of` : '',
        b.fault ? `${plural(b.fault, 'hour')} after a fault or a gap in the log` : '',
        b.reboot ? `${plural(b.reboot, 'hour')} after a monitor restart` : '',
        b.withheld ? `${plural(b.withheld, 'hour')} where the range is too wide to draw` : '',
      ].filter(Boolean);
      parts.push(`No band where it cannot be bounded: ${why.join(', ')} (each until the next re-anchor).`);
    }
    if (h.anchorNoReading) {
      parts.push(`${hoursCarry(h.anchorNoReading)} no band because the reading the count was last anchored on is not one this phone holds (until the next re-anchor).`);
    }
    if (h.anchorTempInvalid) {
      parts.push(`${hoursCarry(h.anchorTempInvalid)} no band because the temperature of the reading the count was last anchored on was not a measurement (the sensor was stuck or not read), so nothing counted from it can be banded (until the next re-anchor).`);
    }
    if (h.anchorUnbandable) {
      parts.push(`${hoursCarry(h.anchorUnbandable)} no band because the reading the count was last anchored on has no charge figure on this chemistry's curve (until the next re-anchor).`);
    }
    if (h.noRating) {
      parts.push(`${hoursCarry(h.noRating)} no band because the battery has no rating or no known chemistry, so the count's range cannot be put in points.`);
    }
    if (h.unsummarized) {
      parts.push(`${hoursCarry(h.unsummarized)} no band because the log summary the band is built from was not read here.`);
    }
  } else {
    parts.push('The monitor logged no charge count in this window - it counts only once a resting reading has anchored it.');
  }
  if (h.beforeOwnAnchor) {
    parts.push(`${plural(h.beforeOwnAnchor, 'hour')} after a battery change ${h.beforeOwnAnchor === 1 ? 'is' : 'are'} not drawn: the monitor's count was still anchored on the previous battery's resting reading until it re-anchored on the new one.`);
  }
  const filled = h.rested.filter((r) => r.settled).length;
  const hollow = h.rested.length - filled;
  const left = h.notPlotted ?? 0;
  const wide = h.withheld ?? 0;
  const excl = h.excludedOcv ?? 0;
  if (h.rested.length) {
    parts.push([
      filled ? `Filled dots: ${plural(filled, 'resting reading')} rated Good or better.` : '',
      hollow ? `Hollow dots: ${hollow} rated Estimated or Rough - an indication; a reading under 12 h after the engine stopped still reads high.` : '',
      'Each is on the chemistry curve at its own temperature, with its settling and temperature terms; where the line and a dot disagree, the dot is the better guide.',
    ].filter(Boolean).join(' '));
  } else if (!left && !wide && !excl) {
    parts.push('No resting reading (4 h or more after the engine stopped) in this window to check the count against.');
  }
  // ⚠️ COUNTED, NOT DRAWN (plan B1.6, OCV-1).
  if (left) {
    parts.push(`${left} resting reading${left === 1 ? '' : 's'} not plotted: ${left === 1 ? 'its' : 'their'} temperature was not measured.`);
  }
  if (excl) {
    parts.push(`${excl} resting reading${excl === 1 ? '' : 's'} not plotted: ${excl === 1 ? 'it falls' : 'they fall'} in a window the data-quality checks exclude for resting voltage (a boot burst, interleaved streams or an unreliable clock).`);
  }
  if (wide) {
    parts.push(`${wide} resting reading${wide === 1 ? '' : 's'} not plotted: ${wide === 1 ? 'its' : 'their'} range is wider than the Rough bar (mostly readings taken before the battery settled).`);
  }
  // With no band drawn, the unzeroed caveat says what the channel does - from THIS board's band at its newest
  // measured temperature (B3.4 acceptance), or, from an old caller, the generic one at an unknown temperature.
  // A zeroed board's drift caveat stands whether or not a band is drawn: the band does not say it.
  const caveat = h.caveats ? h.caveats.currentCaveat : currentCaveat(zeroed);
  if (caveat && h.counted.length && !h.counted.some((p) => p.lo != null)) parts.push(caveat);
  const drift = h.caveats?.driftCaveat ?? null;
  if (drift && h.counted.length) parts.push(drift);
  return parts.join(' ');
}

/**
 * Under the health chart: what each point is, its two ribbons, where the line
 * breaks, the frozen-temperature gaps, and whether the span is long enough for
 * the line to mean wear at all.
 */
export function sohHistoryCaption(
  series: SohHistoryPoint[], o: { frozenLeftOut?: number; gaps?: readonly SohTempGap[] } = {},
): string {
  if (!series.length) return '';
  const first = series[0];
  const last = series[series.length - 1];
  // ⚠️ A WEAR SPAN IS ONE BATTERY'S (E45 A3): across a battery change the first and last points are two batteries,
  // and their distance says nothing about how long either was watched. The longest single battery's span is used.
  const byBattery = new Map<string, { from: number; to: number }>();
  for (const p of series) {
    const k = p.batteryId ?? '';
    const x = byBattery.get(k);
    if (x) x.to = Math.max(x.to, p.t); else byBattery.set(k, { from: p.t, to: p.t });
  }
  const spanDays = Math.max(...[...byBattery.values()].map((x) => (x.to - x.from) / 86400));
  // ⚠️ NO ARRHENIUS SPREAD (data review 2026-10-20 4.4): on board temperature
  // its scatter was 13.9 % against 2.6 % for the CDR curve.
  const parts = [
    `Health as the headline stood after each usable crank: ${series.length} points, ${day(first.t)} to ${day(last.t)}, each the median of up to ten cranks of the last 45 days on the CDR temperature curve, fed the monitor's board temperature (engine-bay air), not the battery's.`,
  ];
  if (series.some((p) => p.precisionLo != null && p.precisionHi != null)) {
    parts.push("The ribbon is each median's own precision (the band is judged on it).");
  }
  // A break for a new battery is said by the battery note, not here: these are the capture changes.
  const breaks = series.filter((p) => p.breakBefore && !p.batteryBreak).length;
  parts.push(breaks
    ? `The line breaks ${breaks === 1 ? 'once' : `${breaks} times`} where the monitor's crank capture changed (firmware 0.29 moved readings about 5 %): a step across a break is not wear.`
    : 'Firmware 0.29 changed how starts are captured and moved readings about 5 %: a step across that update is not wear.');
  if (o.frozenLeftOut) {
    parts.push(`${o.frozenLeftOut} start${o.frozenLeftOut === 1 ? ' is' : 's are'} left out: the monitor's temperature reading was stuck, so ${o.frozenLeftOut === 1 ? 'it' : 'they'} cannot be corrected to 25 °C.`);
  }
  const gaps = (o.gaps ?? []).filter((g) => g.n > 0);
  if (gaps.length) {
    parts.push(`Marked gap${gaps.length === 1 ? '' : 's'}: ${gaps.map((g) => `${day(g.fromS)}${g.toS - g.fromS >= 86400 ? ` to ${day(g.toS)}` : ''} (${plural(g.n, 'start')})`).join(', ')} - the temperature was not a measurement, so no health point could be taken.`);
  }
  if (spanDays < WEAR_TREND_MIN_DAYS) {
    const n = Math.max(1, Math.round(spanDays));
    parts.push(`${spanDays < 1 ? 'Under a day' : `${n} day${n === 1 ? '' : 's'}`} of cranks is too short for this line to show wear: one crank's resistance scatters about ${Math.round(CRANK_R_UNCERTAINTY * 100)} %, more than a healthy battery ages in a year.`);
  } else if (spanDays < WEAR_MIN_SPAN_DAYS) {
    parts.push(`${Math.round(spanDays)} days of cranks: a wear trend needs at least ${WEAR_MIN_SPAN_DAYS} days of overnight starts, which is also what the service-life figure waits for.`);
  }
  return parts.join(' ');
}

/*
 * E54 (Luke, 2026-12-08: "3 sentences summary max ... focus more on the plots and derivations"). Each history chart's
 * About opens with one of these: what is drawn and how it is derived, at most three sentences. The caption above
 * (socHistoryCaption / sohHistoryCaption) is unchanged and one tap further, under "Full details", so no caveat is lost.
 */

/** The unzeroed-channel sentence of the charge summary, or null on a board whose zero is trusted. */
function socSummaryCaveat(h: SocHistory, zeroed: number | boolean | null | undefined): string | null {
  const zeroedNow = h.caveats ? h.caveats.zeroedNow : isZeroed(zeroed);
  if (zeroedNow) return null;
  const head = h.caveats?.zeroForced === true ? "The current sensor's zero was forced and is not trusted"
    : 'The current sensor has never been zeroed';
  return h.offsetPtsPerDay != null && Number.isFinite(h.offsetPtsPerDay)
    ? `${head}, so its offset alone can move the line up to ${h.offsetPtsPerDay.toFixed(1)} points a day between resting readings.`
    : `${head}, so treat the line between resting readings as approximate.`;
}

/**
 * The charge chart's summary. ⚠️ THE UNZEROED CAVEAT IS IN THE SUMMARY, NOT ONLY IN THE DETAILS: a coulomb count on an
 * unzeroed channel drifts while looking reasonable (CLAUDE.md), and that is the one thing about the line a reader must
 * not miss.
 */
export function socHistorySummary(h: SocHistory, zeroed: number | boolean | null | undefined): string {
  const s = ["Dots are resting readings: the battery's voltage after it has rested, read on its chemistry's charge curve at "
    + 'its temperature - filled when measured directly, hollow when estimated.'];
  if (!h.counted.length) {
    s.push('The monitor logged no running count in this window: it counts only once a resting reading has anchored it.');
    return s.join(' ');
  }
  // E54 review 4b: the count is anchored on the monitor's OWN resting readings (socHistoryCaption: "of its own"), not on
  // the dots drawn here.
  s.push("The line is the monitor's own count: it starts from a resting reading the monitor took itself and adds the "
    + 'amp-hours in and out (÷ capacity), so it drifts until its next one re-anchors it; where the line and a dot disagree, '
    + 'the dot is the better guide.');
  const caveat = socSummaryCaveat(h, zeroed);
  // E54 review 4c: a zeroed board's drift caveat (the zero cannot be credited at every temperature) is the caption's,
  // always, so it outranks the shading sentence here - its first sentence only (zeroDriftCaveat is two: the drift, then
  // what it does to amps and amp-hours, which Full details keeps), so the summary stays at three.
  const drift = h.caveats?.driftCaveat?.split(/(?<=\.)\s+(?=[A-Z])/)[0] ?? null;
  if (caveat) s.push(caveat);
  else if (drift) s.push(drift);
  else if (h.counted.some((p) => p.lo != null)) s.push('The shading is how far the count may be off since it was last re-anchored.');
  return s.join(' ');
}

/** The health chart's summary: the formula, what one point is, and the one limit that matters most here. */
export function sohHistorySummary(series: SohHistoryPoint[]): string {
  if (!series.length) return '';
  const s = ['Each point is health = 2 − R ÷ R_new, capped at 100 % (0 % at twice the new resistance).',
    'R is the resistance measured during a start (ΔV ÷ ΔI from simultaneously sampled voltage and current), corrected to '
    + "25 °C on the monitor's board temperature, the median of up to ten starts from the last 45 days; R_new is the "
    + "battery's resistance when new, learned from its first starts if the monitor saw them, otherwise worked out from its CCA rating."];
  const byBattery = new Map<string, { from: number; to: number }>();
  for (const p of series) {
    const k = p.batteryId ?? '';
    const x = byBattery.get(k);
    if (x) x.to = Math.max(x.to, p.t); else byBattery.set(k, { from: p.t, to: p.t });
  }
  const spanDays = Math.max(...[...byBattery.values()].map((x) => (x.to - x.from) / 86400));
  const breaks = series.filter((p) => p.breakBefore && !p.batteryBreak).length;
  if (spanDays < WEAR_TREND_MIN_DAYS) {
    s.push(`Too short a span to show wear yet: one start scatters about ${Math.round(CRANK_R_UNCERTAINTY * 100)} %, more than a healthy battery ages in a year.`);
  } else if (breaks) {
    s.push("A step where the line breaks is a change in the monitor's crank capture, not wear.");
  }
  return s.join(' ');
}

/* ------------------------------------------------------------------ *
 * The crank screen's implied CCA (PRE-4, D49; B4.2 review rounds 2-3)
 * ------------------------------------------------------------------ */

/** The CCA range shown for one start, with the tier it is shown at. */
export interface CrankCcaShown { lo: number; hi: number; point: number; tier: Tier; coldCapped: boolean }

/**
 * The implied-CCA range for one admitted start. ⚠️ IT CARRIES EVERY WIDTH THE R25 IT COMES FROM CARRIES:
 * - R's own qualified range (rQ: repeatability, condition, the unverified shunt) - CCA goes as 1/R, so
 *   R's high edge gives the low CCA and its low edge the high CCA;
 * - the per-crank cold-curve width u = bands.cdrCurveUncertainty(tempC) (0 at 21 °C or warmer), applied
 *   as R25 x (1 ± u) - the same ± r25·u the history screen's resistance whisker draws for this start
 *   (sohEstimation.resistanceTrendPoints), so the range is never narrower than that interval;
 * - the 0.35-0.50 rule-of-thumb derate (bands.impliedCcaRange).
 * Below 21 °C (u > 0) the tier is capped Rough, as SOH_BOX caps the health figure outside the CDR curve's
 * checked range. Null - no range - when R is withheld or unqualified, the temperature is missing or
 * non-finite, or the low edge reaches zero (u >= 1).
 */
export function crankCcaShown(a: {
  rOhm: number | null | undefined; r25Ohm: number | null | undefined; tempC: number | null | undefined; rQ: Qualified | null | undefined;
}): CrankCcaShown | null {
  const { rOhm, r25Ohm, tempC, rQ } = a;
  if (rOhm == null || !(rOhm > 0) || r25Ohm == null || !(r25Ohm > 0) || tempC == null || !Number.isFinite(tempC)) return null;
  if (!rQ || rQ.tier === 'withheld' || rQ.lo == null || rQ.hi == null || !Number.isFinite(rQ.lo) || !Number.isFinite(rQ.hi)) return null;
  const u = cdrCurveUncertainty(tempC);
  if (!Number.isFinite(u) || u < 0) return null;
  const mOhm = rOhm * 1000;
  const rHi = r25Ohm * (rQ.hi / mOhm) * (1 + u);
  const rLo = r25Ohm * (rQ.lo / mOhm) * (1 - u);
  const atHi = impliedCcaRange(rHi);
  const atLo = rLo > 0 ? impliedCcaRange(rLo) : null;
  const mid = impliedCcaRange(r25Ohm);
  if (!atHi || !atLo || !mid) return null;
  const coldCapped = u > 0 && lowerTier(rQ.tier, 'rough') !== rQ.tier;
  return { lo: atHi.lo, hi: atLo.hi, point: mid.point, tier: u > 0 ? lowerTier(rQ.tier, 'rough') : rQ.tier, coldCapped };
}

/* ------------------------------------------------------------------ *
 * A crank inside a data-quality window (D20, D40; B4.2 review round 4)
 * ------------------------------------------------------------------ */

/** The kinds among a crank's dqKinds whose policy excludes `purpose`, in stored order. Unknown kinds are ignored. */
export function crankDqExcludedBy(dqKinds: readonly string[] | null | undefined, purpose: DqPurpose): DqKind[] {
  return (dqKinds ?? []).filter((k): k is DqKind => isDqKind(k) && DQ_POLICY[k].purposes.includes(purpose));
}

/**
 * ⚠️ A CRANK INSIDE A WINDOW THAT EXCLUDES 'crank_r' HAS NO RESISTANCE (D20, D40). The 10-18 ground test
 * (733a #85-94), an installation change, a rail, a boot burst, the bench: moving the ground shifts the
 * voltage reference by up to 85 mV during a crank, so the dV/dI is not comparable with any other start.
 * The archive's crank file blanks R there (export.rIntExclusions); the crank screen and the history list
 * withhold it the same way and say why, in these words.
 */
export const crankRExcludedBy = (dqKinds: readonly string[] | null | undefined): DqKind[] => crankDqExcludedBy(dqKinds, 'crank_r');

const DQ_WINDOW_WORDS: Partial<Record<DqKind, string>> = {
  GROUND_TEST: 'ground test',
  INSTALL_CHANGE: 'installation change',
  RAIL: 'current channel at its rail',
  BOOT_BURST: 'minutes after a board fault restart',
  BENCH: 'bench session',
  INTERLEAVED: 'interleaved log streams',
  // B5.4 (Simulator check): every kind a screen can name has plain words, so no raw kind name reaches a user
  // (the vehicle card printed "MULTISTREAM_WINDOW" and "CLOCK_UNRELIABLE"). CLOCK_UNRELIABLE keeps the
  // lower-cased fallback "clock unreliable", which history.test pins and which already reads as words.
  MULTISTREAM_WINDOW: 'two log streams from one board',
  TEMP_FROZEN: 'temperature sensor frozen',
  TEMP_INVALID: 'temperature marked invalid',
  TEMP_STUCK_REPORTED: 'temperature sensor reported stuck',
  TEMP_ABSENT: 'no temperature reading',
  CLOCK_SHIFTED: 'board clock shifted',
  EARLY_FW_ERA: 'early firmware',
  CALIBRATION_CHANGE: 'calibration change',
  CAPTURE_CHANGE: 'crank capture change',
};

/** The kinds in words, e.g. "ground test"; a kind with no words is its name in lower case. */
export function dqWindowWords(kinds: readonly DqKind[]): string {
  return kinds.map((k) => DQ_WINDOW_WORDS[k] ?? k.toLowerCase().replace(/_/g, ' ')).join(', ');
}

/** The crank screen's sentence for a start whose resistance a data-quality window excludes; null when none does. */
export function crankRExclusionText(dqKinds: readonly string[] | null | undefined): string | null {
  const ks = crankRExcludedBy(dqKinds);
  if (!ks.length) return null;
  const setup = ks.some((k) => k === 'GROUND_TEST' || k === 'INSTALL_CHANGE' || k === 'BENCH');
  return `Not comparable: this start falls in a window excluded for crank resistance (${dqWindowWords(ks)}) - ${
    setup ? 'its current and voltage reference come from a different measurement setup'
      : 'its current reading there is not a measurement'}. No resistance is taken from it, and the health figure leaves it out.`;
}

/**
 * A start row's temperature on the trip screen (B4.2 review round 5 note): the reading only when it is a
 * measurement. `marked` is the crank after tempHealth.markFrozenTemps, or null when the marks are not (yet)
 * known - then no temperature is printed, never the raw value. A stuck sensor reads "stuck" (733a #85 on, at
 * 19.625 °C), a start inside a window excluding 'temperature' (a boot burst, interleaved streams, the bench)
 * reads "—", as on the history list.
 */
export function crankTempText(
  marked: { epochS: number | null; tempC: number | null; tempFrozen?: boolean } | null,
  anns: readonly DqAnnotation[], deviceId: string,
): string {
  if (!marked) return '—';
  if (marked.tempFrozen) return 'stuck';
  if (marked.tempC == null || !Number.isFinite(marked.tempC)) return '—';
  if (marked.epochS == null || !Number.isFinite(marked.epochS)
    || coveringAnnotations(anns, deviceId, marked.epochS, marked.epochS, 'temperature').length) return '—';
  return `${marked.tempC.toFixed(0)} °C`;
}

/* ------------------------------------------------------------------ *
 * Across batteries (OPEN_WORK E45 A3)
 * ------------------------------------------------------------------ */

/*
 * Chris, 2026-11-20: after a battery is replaced "we should still be able to see like the state of charge change over
 * time, the state of health over time ... and then maybe indicate when a new battery was placed in those charts."
 *
 * ⚠️ EACH BATTERY IS GRADED ON ITS OWN, AND ONLY THEN DRAWN SIDE BY SIDE. The charts used to take the CURRENT battery
 * alone (Luke's Camry, 2026-11-16: every point of the old battery vanished at the swap) - or, for the charge count, one
 * board line joined straight across it. Here each battery's points come from the SAME per-battery function the single
 * battery chart calls (sohHistory, socHistory, resistanceChartSeries), fed only that battery's starts and readings and
 * that battery's own rating and baseline, so a new battery is never judged against the old one's reference or the
 * other way round. The pieces are then put on one axis with:
 *   - the line broken at each battery change (breakBefore + batteryBreak) - never joined across it;
 *   - a marker at each later battery's start (batteryMarkers);
 *   - every point tagged with its battery, so a selection can say whose it is.
 * A battery with no graded figure has no points: its stretch is empty beside its marker. Nothing is filled in.
 */

/** A battery as these charts read it (DB BatteryRow fits). */
export interface ChartBattery {
  id: string;
  installed_at: number | null;
  removed_at: number | null;
  chemistry?: number | null;
  rated_cca?: number | null;
  rated_ah?: number | null;
  rated_cca_source?: SohInput['ratedCcaSource'];
  group_size?: string | null;
  rating_standard?: SohInput['ratingStandard'];
  baseline_resistance?: number | null;
}

/** The stretch of time one battery of a vehicle owns on these charts. */
export interface BatterySpan {
  batteryId: string;
  /** 1 for the vehicle's first battery recorded, oldest first. */
  n: number;
  /** From here, inclusive; null = no lower bound (the vehicle's first battery: everything before the next is its). */
  fromS: number | null;
  /**
   * Up to here, exclusive; null = no later battery. Usually the next span's fromS; EARLIER than it when the next
   * battery's install date falls up to AMBIGUOUS_INSTALL_S before the recorded swap (that window is neither's).
   */
  toS: number | null;
  installedAt: number | null;
  removedAt: number | null;
  /** The battery fitted now (the last span, not recorded removed). */
  current: boolean;
  /**
   * This battery's install date lies BEFORE its predecessor's recorded removal: by how many seconds, and whether that
   * window was left to neither battery (<= AMBIGUOUS_INSTALL_S) or given to the predecessor (beyond it).
   */
  installBeforeSwapS?: number;
  ambiguousFromS?: number;
  /** Words for a selection and the caption, e.g. "Battery 1 (Jun 1, 2023 to Nov 16, 2026)". */
  label: string;
}

const longDay = (t: number) => new Date(t * 1000).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });

/**
 * How far before the recorded swap a new battery's picked install date may fall and still be taken as a possible
 * swap time (OPEN_WORK E45 A3 review, the lead on Chris's delegation): within it, the window between the two is drawn
 * on NEITHER battery's side (either could have been fitted then - DB.coveringBattery treats the overlap as ambiguous
 * too); beyond it, the picked date is too far back to be the swap and the predecessor keeps it up to its recorded
 * removal. Either way the battery note says the install date precedes the recorded swap.
 */
export const AMBIGUOUS_INSTALL_S = 14 * 86400;

/**
 * The vehicle's batteries as consecutive spans, oldest first.
 *
 * ⚠️ ORDERED BY REMOVAL, NOT BY INSTALL DATE (review S2). installed_at is a user-picked date: a replacement can carry
 * one earlier than the battery it replaced (commission.tsx's picker), or none. The batteries recorded removed come
 * first in the order they were removed, the one not recorded removed last; installed_at only breaks ties and is a
 * lower bound. A later battery starts at its predecessor's recorded removal (the phone's clock at the swap), or at its
 * own installed_at when that is later - the rule fleetHealth applies to a merged board's starts (Math.max(installed_at,
 * attributionStart)). Luke's Camry: the old battery to 2026-11-16 18:56:02Z (removed_at 1794855362), the new one from
 * there (installed_at 1794855327, 35 s earlier - inside AMBIGUOUS_INSTALL_S, so those 35 s are neither's).
 */
export function batterySpans(batteries: readonly ChartBattery[]): BatterySpan[] {
  const fin = (x: number | null | undefined): x is number => finite(x);
  const sorted = [...batteries].sort((a, b) => {
    const ra = fin(a.removed_at) ? a.removed_at : Infinity;
    const rb = fin(b.removed_at) ? b.removed_at : Infinity;
    if (ra !== rb) return ra - rb;
    return (fin(a.installed_at) ? a.installed_at : -Infinity) - (fin(b.installed_at) ? b.installed_at : -Infinity);
  });
  const out: BatterySpan[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const b = sorted[i];
    const prev = i > 0 ? sorted[i - 1] : null;
    const prevSpan = out[i - 1] ?? null;
    const inst = fin(b.installed_at) ? b.installed_at : null;
    let fromS: number | null = null;
    let installBeforeSwapS: number | undefined;
    let ambiguousFromS: number | undefined;
    if (prev) {
      const swap = fin(prev.removed_at) ? prev.removed_at : null;
      const cands: number[] = [inst, swap, prevSpan?.fromS ?? null].filter(fin);
      fromS = cands.length ? Math.max(...cands) : null;
      if (swap != null && inst != null && inst < swap) {
        installBeforeSwapS = swap - inst;
        if (installBeforeSwapS <= AMBIGUOUS_INSTALL_S) ambiguousFromS = Math.max(inst, prevSpan?.fromS ?? -Infinity);
      }
    }
    out.push({
      batteryId: b.id, n: i + 1, fromS, toS: null, installedAt: inst, removedAt: fin(b.removed_at) ? b.removed_at : null,
      current: false, label: '',
      ...(installBeforeSwapS != null ? { installBeforeSwapS } : {}), ...(ambiguousFromS != null ? { ambiguousFromS } : {}),
    });
  }
  for (let i = 0; i < out.length; i++) {
    const s = out[i];
    const next = out[i + 1];
    if (next) s.toS = next.ambiguousFromS ?? next.fromS;
    s.current = i === out.length - 1 && s.removedAt == null;
    const from = s.fromS ?? s.installedAt;
    s.label = s.current
      ? (out.length > 1 && from != null ? `Current battery (since ${longDay(from)})` : 'Current battery')
      : `Battery ${s.n}${from != null && s.toS != null ? ` (${longDay(from)} to ${longDay(next?.fromS ?? s.toS)})`
        : s.toS != null ? ` (until ${longDay(next?.fromS ?? s.toS)})` : ''}`;
  }
  return out;
}

/** Is `t` inside the span (from inclusive, to exclusive)? */
export const inSpan = (t: number | null | undefined, s: Pick<BatterySpan, 'fromS' | 'toS'>): boolean => finite(t)
  && (s.fromS == null || t >= s.fromS) && (s.toS == null || t < s.toS);

/** An hour-long point lies wholly inside the span: an hour that straddles a battery change belongs to neither battery. */
const hourInSpan = (hourS: number, s: Pick<BatterySpan, 'fromS' | 'toS'>): boolean => finite(hourS)
  && (s.fromS == null || hourS >= s.fromS) && (s.toS == null || hourS + HOUR <= s.toS);

/** A vertical marker where a later battery begins. */
export interface BatteryMarker { t: number; batteryId: string; label: string }

/** "New battery · Nov 16, 2026" at each later battery's start (the span boundary, see batterySpans). */
export function batteryMarkers(spans: readonly BatterySpan[]): BatteryMarker[] {
  return spans.filter((s) => s.n > 1 && s.fromS != null)
    .map((s) => ({ t: s.fromS!, batteryId: s.batteryId, label: `New battery · ${longDay(s.fromS!)}` }));
}

/**
 * One battery's SohInput, with the same fields fleetHealth hands computeSoh for the headline (B4.2 hand-off): its own
 * rating, the rating's source, its group's CCA range, its capacity, its chemistry, its baseline and install date.
 * ⚠️ THE ONE PLACE A HISTORY CHART BUILDS A BATTERY'S HEALTH INPUT, so a change to how a battery's reference is chosen
 * (OPEN_WORK E45 A2: a learned baseline for a new battery) reaches every battery's line by changing it here.
 */
export function batterySohInput(
  b: ChartBattery,
  a: {
    cranks: GradedCrank[]; restedOcv: RestedAnchor[]; deviceId: string | null; chemistry?: Chemistry;
    /**
     * E45 B1: the battery's learned new-battery reference (sohEstimation.learnedReference) - the current battery's is
     * the headline's (fleetHealth -> summary.learnedReference), an earlier battery's is learned from its own first
     * starts with fleetHealth's arguments (lib/pastBatteries). Absent or null: the rated basis, as computeSoh decides.
     */
    learnedReference?: SohInput['learnedReference'];
  },
): Omit<SohInput, 'now'> {
  const group = b.group_size ? findGroup(b.group_size) : null;
  return {
    cranks: a.cranks, ratedCca: b.rated_cca ?? null, chemistry: (a.chemistry ?? b.chemistry ?? 0) as Chemistry,
    baselineResistance: b.baseline_resistance ?? null, learnedReference: a.learnedReference ?? null, installedAt: b.installed_at,
    restedOcv: a.restedOcv,
    ratedCcaSource: b.rated_cca_source ?? null, groupRange: group ? { ccaMin: group.ccaMin, ccaMax: group.ccaMax } : null,
    ratedAh: b.rated_ah ?? null, deviceId: a.deviceId, ratingStandard: b.rating_standard ?? null,
    legacyAssumedRatedCca: LEGACY_ASSUMED_RATED_CCA,
  };
}

/** Points of one battery after another on one axis: a break (and batteryBreak) before each later battery's first. */
function breakAtBatteries<T extends { t: number; batteryId?: string; breakBefore?: boolean; batteryBreak?: boolean }>(pts: T[]): T[] {
  const sorted = [...pts].sort((a, b) => a.t - b.t);
  return sorted.map((p, i) => (i > 0 && sorted[i - 1].batteryId !== p.batteryId ? { ...p, breakBefore: true, batteryBreak: true } : p));
}

/** How many points each battery has on a chart, oldest battery first. */
export interface BatteryCount { span: BatterySpan; n: number }

/**
 * Health over time for every battery of a vehicle (E45 A3): sohHistory per battery, on that battery's own input, its
 * starts and anchors cut to its span (a start recorded under one battery but timed in another's span - #36/#37 on
 * Luke's Camry, E44 - is on neither side of the marker rather than the wrong one; an anchor from before a battery's
 * start never lifts its gate). One part per battery; a part with no starts gives no points.
 */
export function sohAcrossBatteries(parts: readonly { span: BatterySpan; input: Omit<SohInput, 'now'> }[]): {
  points: SohHistoryPoint[]; markers: BatteryMarker[]; counts: BatteryCount[];
} {
  const counts: BatteryCount[] = [];
  const all: SohHistoryPoint[] = [];
  for (const { span, input } of parts) {
    const pts = sohHistory({
      ...input,
      cranks: input.cranks.filter((c) => inSpan(c.epochS, span)),
      ...(input.legacyCranks ? { legacyCranks: input.legacyCranks.filter((c) => inSpan(c.epochS, span)) } : {}),
      ...(input.restedOcv ? { restedOcv: input.restedOcv.filter((x) => inSpan(x.epochS, span)) } : {}),
    }).map((p) => ({ ...p, batteryId: span.batteryId }));
    counts.push({ span, n: pts.length });
    all.push(...pts);
  }
  return { points: breakAtBatteries(all), markers: batteryMarkers(parts.map((p) => p.span)), counts };
}

/**
 * One battery's charge history (E45 A3): socHistory on the board's rows cut to the battery's span. Hours that straddle
 * the battery change belong to neither battery; the dots are that battery's resting readings; and ⚠️ THE COUNT IS
 * BANDED ONLY FROM A RE-ANCHOR INSIDE THE SPAN. The board's count runs on across a swap from the OLD battery's anchor
 * (E44: cfae's count was still anchored on the old battery's 11-15 rest on 11-20), so a band carried over would be the
 * old battery's range drawn as the new one's - and for a replaced battery the line itself starts at its first
 * re-anchor inside the span (review S1): the hours before it are counted under `beforeOwnAnchor`, not drawn. A
 * byte anchor whose reading is unknown sits at the OLDEST time it can be (socAnchorsFrom), so it may start the line
 * up to its age code's step early: the refusing direction is not available for it without its reading.
 */
export function socHistoryForSpan(
  a: Parameters<typeof socHistory>[0], span: Pick<BatterySpan, 'fromS' | 'toS'>,
): SocHistory {
  const countAnchors = a.countAnchors ? a.countAnchors.filter((x) => inSpan(x.epochS, span)) : undefined;
  const reanchorsS = a.reanchorsS ? a.reanchorsS.filter((t) => inSpan(t, span)) : undefined;
  // ⚠️ A REPLACED BATTERY'S LINE STARTS AT ITS OWN FIRST RE-ANCHOR (review S1). Before it the board's count is the
  // previous battery's count carried on (cfae 11-16..11-17: still anchored on the old battery's 11-15 rest), which
  // the headline refuses outright; drawn here without a band it still read as this battery's charge. Those hours are
  // left out and counted. A vehicle's first battery (fromS null) has no predecessor to be anchored on.
  let firstOwn = Infinity;
  if (span.fromS != null) {
    for (const x of countAnchors ?? []) firstOwn = Math.min(firstOwn, x.epochS);
    for (const t of reanchorsS ?? []) firstOwn = Math.min(firstOwn, t);
  }
  // An hour that holds the first re-anchor averages the carried-over count too: it is left out with them.
  const own = (hourS: number) => span.fromS == null || hourS >= firstOwn;
  const inRaw = a.raw.filter((r) => hourInSpan(r.hour_s, span));
  const inRollups = a.rollups.filter((r) => hourInSpan(r.hour_s, span));
  const withheld = new Set([...inRaw.map((r) => r.hour_s), ...inRollups.filter((r) => r.soc_avg != null).map((r) => r.hour_s)]
    .filter((h) => h >= a.sinceS && !own(h)));
  const out = socHistory({
    ...a,
    raw: inRaw.filter((r) => own(r.hour_s)),
    rollups: inRollups.filter((r) => own(r.hour_s)),
    anchors: a.anchors.filter((x) => inSpan(x.epochS, span)),
    ...(countAnchors ? { countAnchors } : {}),
    ...(reanchorsS ? { reanchorsS } : {}),
  });
  return withheld.size ? { ...out, beforeOwnAnchor: withheld.size } : out;
}

/**
 * A charge history cut to a span after it was built (an earlier board's, built over its own whole span). Its caption
 * counts (left out, withheld, breaks) cannot be split by time, so they stay with ONE span only - `keepCounts` on the
 * span holding its newest point (socHomeSpan) - and are zero in the others, never counted twice.
 */
export function clipSocHistory(h: SocHistory, span: Pick<BatterySpan, 'fromS' | 'toS'>, keepCounts = true): SocHistory {
  const counted = h.counted.filter((p) => hourInSpan(p.t, span));
  const rested = h.rested.filter((p) => inSpan(p.t, span));
  if (keepCounts) return { ...h, counted, rested };
  return {
    counted, rested, longestUnanchoredH: null, bandQ: h.bandQ ?? null, offsetPtsPerDay: h.offsetPtsPerDay ?? null,
    ...(h.caveats ? { caveats: h.caveats } : {}),
    breaks: { noAnchor: 0, fault: 0, reboot: 0, withheld: 0 },
  };
}

/** The span an already-built charge history belongs to for its caption counts: the one holding its newest point (else the first). */
export function socHomeSpan<S extends Pick<BatterySpan, 'fromS' | 'toS'>>(h: SocHistory, spans: readonly S[]): S | null {
  const ts = [...h.counted.map((p) => p.t), ...h.rested.map((p) => p.t)];
  if (!ts.length) return spans[0] ?? null;
  const newest = Math.max(...ts);
  return spans.find((s) => inSpan(newest, s)) ?? spans[0] ?? null;
}

/** A line broken at each marker: the first point at or after one starts a new stroke (the terminal-voltage chart). */
export function breakAtMarkers<T extends { t: number }>(pts: readonly T[], markers: readonly { t: number }[]): (T & { breakBefore?: boolean })[] {
  if (!markers.length) return [...pts];
  const sorted = [...pts].sort((a, b) => a.t - b.t);
  return sorted.map((p, i) => (i > 0 && markers.some((m) => sorted[i - 1].t < m.t && p.t >= m.t) ? { ...p, breakBefore: true } : p));
}

/**
 * Every battery's charge history on one axis (E45 A3): each part is one battery's (socHistoryForSpan, joined with any
 * earlier board's clipped to the same span), tagged, the line broken at each battery change. The caption counts are
 * summed as joinSocHistory sums boards'; the board caveats are the newest battery's (the board as it is now); the
 * band's terms are the newest banded battery's.
 */
export function socAcrossBatteries(parts: readonly { span: BatterySpan; soc: SocHistory }[]): SocHistory & { markers: BatteryMarker[]; counts: BatteryCount[] } {
  const tagged = parts.map(({ span, soc }) => ({
    ...soc,
    counted: soc.counted.map((p) => ({ ...p, batteryId: span.batteryId })),
    rested: soc.rested.map((p) => ({ ...p, batteryId: span.batteryId })),
  }));
  const markers = batteryMarkers(parts.map((p) => p.span));
  const counts = parts.map(({ span, soc }) => ({ span, n: soc.counted.length + soc.rested.length }));
  if (!tagged.length) {
    return { counted: [], rested: [], longestUnanchoredH: null, markers, counts };
  }
  const own = tagged[tagged.length - 1];
  const joined = tagged.length > 1 ? joinSocHistory(tagged.slice(0, -1), own) : own;
  const bandQ = [...tagged].reverse().find((h) => h.bandQ != null)?.bandQ ?? null;
  return { ...joined, bandQ, counted: breakAtBatteries(joined.counted), rested: joined.rested, markers, counts };
}

/**
 * Resistance over time for every battery (E45 A3): resistanceChartSeries per battery on that battery's own trend
 * points (each graded with that battery's chemistry and anchors by the caller), cut to its span, tagged with its
 * battery, and broken at each battery change as well as at each capture change.
 */
export function resistanceAcrossBatteries(parts: readonly { span: BatterySpan; points: readonly ResistanceTrendPoint[] }[]): {
  points: ResistanceChartPoint[]; segments: string[]; markers: BatteryMarker[]; counts: BatteryCount[];
} {
  const all: ResistanceChartPoint[] = [];
  const segments: string[] = [];
  const counts: BatteryCount[] = [];
  for (const { span, points } of parts) {
    const one = resistanceChartSeries(points.filter((p) => inSpan(p.t, span)));
    for (const g of one.segments) if (!segments.includes(g)) segments.push(g);
    all.push(...one.points.map((p) => ({ ...p, batteryId: span.batteryId, batteryLabel: span.label })));
    counts.push({ span, n: one.points.length });
  }
  return { points: breakAtBatteries(all), segments, markers: batteryMarkers(parts.map((p) => p.span)), counts };
}

/**
 * The sentence a chart across batteries adds to its caption: which line marks the change, that each battery is its
 * own, and which battery has nothing to show yet. Empty for a vehicle with one battery.
 */
export function batteryChartNote(counts: readonly BatteryCount[], what: 'health' | 'charge' | 'resistance'): string {
  if (counts.length < 2) return '';
  const marks = counts.filter((c) => c.span.n > 1 && c.span.fromS != null).map((c) => longDay(c.span.fromS!));
  const parts = [
    `This car has had ${counts.length} batteries; the dashed line${marks.length === 1 ? ' marks the new battery fitted' : 's mark new batteries fitted'} ${marks.join(', ')}.`,
    what === 'health'
      ? "Each battery's health is its own, judged against its own rating and baseline, and the line is not joined across a change: a step there is the new battery, not wear."
      : what === 'charge'
        ? "Each battery's line and dots are its own and are not joined across a change. The monitor's count runs on through a swap from the old battery's last re-anchor, so a new battery's line starts only once the count is re-anchored on a resting reading of its own."
        : "Each battery's starts are its own and the line is not joined across a change: a step there is the new battery, not wear.",
  ];
  // ⚠️ WHEN THE INSTALL DATE PRECEDES THE RECORDED SWAP, SAY SO (review S3), and what was done with the window.
  for (const c of counts) {
    const sp = c.span;
    if (sp.installBeforeSwapS == null || sp.installedAt == null || sp.fromS == null) continue;
    const gap = sp.installBeforeSwapS;
    const span = gap < 3600 ? `${Math.max(1, Math.round(gap / 60))} min` : gap < 2 * 86400 ? `${Math.round(gap / 3600)} h` : `${Math.round(gap / 86400)} days`;
    parts.push(sp.ambiguousFromS != null
      ? `The battery fitted ${longDay(sp.fromS)} has an install date ${span} before the swap was recorded; either battery could have been fitted then, so that stretch is drawn on neither side.`
      : `The battery fitted ${longDay(sp.fromS)} has an install date ${span} before the swap was recorded, too far back to be the swap: it is drawn from the recorded swap, and the battery before it up to then.`);
  }
  const empty = counts.filter((c) => c.n === 0);
  if (empty.length) {
    const thing = what === 'health' ? 'no health figure' : what === 'charge' ? 'no charge history' : 'no start that passes the health checks';
    // "Yet" only of the battery fitted now: a removed battery will never have one (review N3).
    for (const c of empty) parts.push(`${c.span.label} has ${thing}${c.span.current ? ' yet' : ''}, so its stretch is empty.`);
  }
  return parts.join(' ');
}

/* A selected point, in words (E45 A3). ⚠️ A TAPPED FIGURE CARRIES WHAT THE HEADLINE CARRIES: its range and its tier,
 * or why it has none - never a bare number that reads more precise than the chart around it. */

const pctRange = (lo: number | null | undefined, hi: number | null | undefined): string | null =>
  finite(lo) && finite(hi) ? `${Math.floor(lo)}–${Math.ceil(hi)} %` : null;

/** A health point: "Health ≈67% (55–80%, Rough)", the E12 wide figure as the headline shows it, or the withheld reason. */
export function sohPointText(p: Pick<SohHistoryPoint, 'soh' | 'q'>): string {
  const q = p.q ?? null;
  if (q) {
    const wide = wideRangeDisplay(q);
    if (wide) return `Health ${wide.text} (${wide.range}, too wide to grade)`;
    if (q.tier !== 'withheld') {
      const r = displayRange(q);
      return `Health ${displayText(q)}${r ? ` (${r}, ${TIER_LABEL[q.tier]})` : ` (${TIER_LABEL[q.tier]})`}`;
    }
    return `Health ${displayText(q)}`;
  }
  return `Health ${Math.round(p.soh * 100)} % (no qualifier)`;
}

/** An hour of the monitor's count: its band and tier, or that it has none there. */
export function socPointText(p: SocHistory['counted'][number]): string {
  const r = pctRange(p.lo, p.hi);
  return `Count ${Math.round(p.v)} % (${r && p.tier ? `${r}, ${TIER_LABEL[p.tier]}` : 'no band here: it cannot be bounded'})`;
}

/** A resting reading's dot: its charge figure with its range and tier. */
export function restedPointText(p: SocHistory['rested'][number]): string {
  const r = pctRange(p.lo, p.hi);
  return `Resting reading ${Math.round(p.v)} % at ${p.volts.toFixed(3)} V${p.tier ? ` (${r ? `${r}, ` : ''}${TIER_LABEL[p.tier]})` : ''}`;
}
