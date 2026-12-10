/**
 * The Charge figure's qualifier (plan B3.2: SOC-6 logic, SOC-8 logic, OCV-1 seeds, PRE-3 logic, the
 * board-capacity cross-check, amendment C5).
 *
 * Every charge figure the app publishes is a value, a range and a tier (qualifier.ts). This module builds
 * the terms for each of the four tiers chargeFigure chooses between, and chooses:
 *   1. the BOARD's count - firmware 0.34.0+ (rawStateMeaning says it reports the anchor byte), anchored,
 *      capacity agreeing with the battery's within 1 Ah, band not withheld. Anchor terms from the anchor
 *      kind (a 12-hour reading: the reading terms at clock >= 12 h; a 65-minute result or a restore: the
 *      cap board-65-prediction and the 313 mV unknown-stop settling term - effectively withheld), plus
 *      bands.counterTerms over the hourly board temperatures since the anchor.
 *   2. the PHONE's count (socEstimation PhoneCount): its anchor band, counterTerms over what it counted
 *      (seconds per 1 °C, seconds at an unmeasured temperature), and for time it did not watch (a seed's
 *      age, a disconnected gap) the offset at an unmeasured temperature PLUS the one-sided worst-case
 *      parked draw (C5).
 *   3. VOLTAGE (SOC-8): the newest parked reading, with the settling bound for the hours since the engine
 *      stopped (unknown: the 65-minute bound), the voltage gain, the tempco, the table and the beyond-12 h
 *      term. E52: with the stop known, an engine sighting before the reading, a reading taken while quiet
 *      (|I| < REST.currentThresholdA) after at least SETTLING_QUIET_S of quiet before it that the log or the live frames
 *      saw (as the knots were measured; quietSinceForReading) and 65 min to 12 h after the stop, the value is
 *      the reading less the TYPICAL settling still to come (bands.settlingTypicalV, the median of 47 in-car rests,
 *      counted from that sighting), labelled "estimate, corrected for settling · N h after engine off".
 *      Otherwise it is the reading, labelled "estimate, reads high · ...", as before E52. A reading under a parked
 *      load of 0.5-1.0 A, or within SETTLING_QUIET_S after one, is not a resting voltage and already reads low, so it
 *      keeps the pre-E52 figure.
 *   4. LAST REST: the newest settled reading, as a single observation. Settling-corrected the same way only for a
 *      raw reading read before 12 h into a rest whose engine stop the log saw (ChargeRestArg.sinceEarliestStopS);
 *      never a board's 65-minute prediction, which is already an extrapolated 12-hour voltage.
 *
 * ⚠️ IT ONLY LOWERS. Nothing here narrows a band bands.ts computes or lifts a cap: when an input is unknown
 * the term is taken at its widest (an unmeasured temperature for time with no record, the 65-minute bound
 * for an unknown stop, no rating = no count), and a figure whose band cannot be bounded is withheld.
 * E52's settling correction moves a voltage figure's VALUE and LOW EDGE down, and nothing else: the top edge,
 * the tier, the caps, the reason and the remedies stay the uncorrected figure's (voltsFigureApplied). When the
 * corrected tier would be worse, the uncorrected figure is shown word for word. So chargeFigure chooses the
 * same tier, in the same order, with and without the correction, and no SoC alert raises later or clears
 * sooner. Pinned in e52SettlingCorrection.test.ts, for a figure alone and for a reading and a rest together.
 *
 * ⚠️ AN UNCONVERTIBLE REST DOES NOT HIDE A CAPPED COUNT (B1.6 hand-off, decided here). Before B3.2 a last
 * rest newer than the anchor outranked the count even when that rest could not be converted (its
 * temperature not a measurement): during 733a's freeze the card read "not computed" for 56 of 56 hours
 * while an anchored count existed. Now only a rest that CAN be converted outranks the count; an
 * unconvertible one falls through to the count, which keeps its Rough cap (temperature-invalid, from the
 * counted intervals and from the current frame) and is withheld once its band passes the Rough bar.
 *
 * Imports bands/qualifier/provenance freely: nothing on their import chain imports this module
 * (socEstimation reaches it only at call time).
 */
import { CHARGING_VOLTS, Chemistry, RawFlag, type AnchorKind } from '../device/contract';
import { REST, isChemistry, socFromOcvChecked } from './chemistry';
import {
  beyond12hTerm, counterTerms, currentOffsetBandA, settlingCorrectedTerm, settlingTerm, settlingTypicalV, socFromVoltsBand, tempcoTerm,
  voltsTerms, type OffsetCal,
} from './bands';
import { OFFSET_BOX, SETTLING_MIN_H, UNOBSERVED_GAP_DRAW_A } from './provenance';
import {
  TIER_CONFIDENCE, combine, outsideBox, qualify, type Band, type Cap, type DomainContext, type Qualified, type Term, type Tier,
} from './qualifier';
import { isImplausibleCurrentSample } from './plausibility';
import { accuracyRawFields, rawStateMeaning } from './rawState';
import { LOG_GAP_S } from './restClock';
import {
  CHARGE_NOT_CHARGING_BELOW_V, CHARGE_PARKED_MAX_A, CHARGE_VOLTAGE_MAX_AGE_S, MIN_REST_V, NO_BATTERY_BELOW_V,
  SEED_MIN_RESTED_S, capacityFor, chargeAgoText, tempUnavailableText,
  type ChargeFigureArgs, type ChargeRestArg, type PhoneCount, type QualifiedChargeFigure, type SocState,
} from './socEstimation';

/* ------------------------------------------------------------------ *
 * Rules (ratchet-pinned)
 * ------------------------------------------------------------------ */

/** The board's count is refused when its capacity and the battery's differ by more than this, Ah. */
export const BOARD_CAPACITY_TOLERANCE_AH = 1;
/** A board count read longer ago than this is captioned with its age ("Rough, as of 40 min ago"). */
export const BOARD_COUNT_AS_OF_S = 15 * 60;
/**
 * Live frames stand in for the log after its end only when they began no later than this after it, s:
 * the sync cadence (store.ts autoSyncTimer, 120 s), which also covers the log's 60 s row spacing.
 */
export const LIVE_WATCH_LOG_SLACK_S = 120;
/** A board count older than this is labelled "last count, N h ago". */
export const BOARD_COUNT_FRESH_S = 6 * 3600;
/** C5: a gap shows the battery in use when the log holds a row at or above this (the engine's rail)... */
export const GAP_ENGINE_V = CHARGING_VOLTS;
/** ...or a current of at least this magnitude, A (REST.currentThresholdA: not quiet). */
export const GAP_ACTIVE_A = 0.5;
/**
 * The board's count and its anchor report (RawState) must be read within this many seconds of each other,
 * or the count may belong to a different anchor than the one its band is built from (a re-anchor between
 * the two reads). The phone syncs every 120 s while connected, so 300 s holds for a live read.
 */
export const BOARD_SOC_READ_SLACK_S = 300;
/**
 * E52 (review 2026-12-05, round 3): a parked reading is settling-corrected only after the current has been under
 * REST.currentThresholdA for this long before it, s. The knots are the fall of 10-minute load-free medians
 * (test-support/backtest/truth.ts horizonValue 'raw', RAW_HORIZON_WINDOW_S): a window holding a load row gave no
 * point. A wake-up pulls the terminal down and it climbs back over minutes: on the Corolla's logged wake-ups the
 * first quiet row read 80-130 mV under the reading before the wake, about 20 mV at 2 min and 3-6 mV at 10 min.
 * Corrected, such a reading read 12 points low against its 12-hour truth where the uncorrected one read 6 low. After a
 * long or repeated load it is still 10-16 mV low at 10 min (a 540 s wake-up: 10 mV at 600 s, 7 mV at 1200 s), so a
 * reading corrected then can still read about 1-2 points low.
 */
export const SETTLING_QUIET_S = 600;
/**
 * E52 (review round 4): the longest hole between two log rows that a run of quiet rows spans, s (EngineStop.quietSinceS).
 * A longer hole is a stretch nobody saw, which could hide a wake-up, and unknown is no evidence of quiet. In the
 * committed logs the gaps between parked rows are 60 s or less with a few hundred of 61-120 s, and a few dozen longer.
 * Much shorter than LOG_GAP_S (20 min), the hole a drive could hide in.
 */
export const QUIET_RUN_GAP_S = 120;
/**
 * E52 (review rounds 4 and 5): the longest gap the frames' run of quiet spans, s: between two live frames
 * (state/liveEngine.ts quietSinceS and quietWholeWatch) and between the newest frame and the reading
 * (quietSinceForReading). A longer gap is a stretch the frames did not see. The board pushes a frame every 500 ms
 * (its default stream rate, and it keeps pushing through a log sync, whose pump yields every 150 ms), so this is ten
 * frames missed in a row. A wake-up (a median 55 s on 733a) fits in a gap far shorter than the minute that breaks the
 * watch itself (LIVE_FRAME_GAP_S). The screen's live reading carries the render time, so frames that stall while the
 * link stays up vouch for nothing after this. A stream slowed by hand (SetStreamRate, not persisted) gets no
 * correction from its frames.
 */
export const QUIET_FRAME_GAP_S = 5;

/* ------------------------------------------------------------------ *
 * Shared helpers
 * ------------------------------------------------------------------ */

const finite = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);
const merge = (...bs: Band[]): Band => ({ terms: bs.flatMap((b) => b.terms), caps: [...new Set(bs.flatMap((b) => b.caps))] });

/** A withheld charge figure with this reason (qualify's own shape). */
export function withheldCharge(reason: string, caps: Cap[] = []): Qualified {
  return { ...qualify('charge_pct', null, [], caps), reason };
}

/** The word a tier is captioned with. */
export function tierWord(t: Tier): string {
  return t === 'confirmed' ? 'Confirmed' : t === 'good' ? 'Good' : t === 'estimated' ? 'Estimated' : t === 'rough' ? 'Rough' : 'withheld';
}

/** The smaller of the finite arguments, or null. */
function minFinite(...xs: (number | null | undefined)[]): number | null {
  const f = xs.filter(finite);
  return f.length ? Math.min(...f) : null;
}

/** "N min" under 90 minutes, else "N h". */
function durationText(s: number): string {
  return s < 90 * 60 ? `${Math.max(1, Math.round(s / 60))} min` : `${Math.round(s / 3600)} h`;
}

/**
 * Two durations for one sentence: durationText's, or hours to one decimal for both when durationText prints them
 * alike (E52 review round 3: "between 5 h and 5 h" for 4.6 h and 4.9 h). The notes that use it need the two at least
 * CLOCKS_APART_S apart, so one decimal always tells them apart.
 */
function twoDurationsText(a: number, b: number): [string, string] {
  const x = durationText(a);
  const y = durationText(b);
  return x !== y ? [x, y] : [`${(a / 3600).toFixed(1)} h`, `${(b / 3600).toFixed(1)} h`];
}

/** 0-100, rounded and clamped, for ChargeFigure.pct. */
const pctOf = (pct: number) => Math.max(0, Math.min(100, Math.round(pct)));

/* ------------------------------------------------------------------ *
 * Anchor bands
 * ------------------------------------------------------------------ */

export type AnchorBandKind = 'rested12h' | 'seed12h' | 'rested65orRestored';

/**
 * The band of the reading an anchor was set from, in points, as ONE 'ocv-band' term (exact through the
 * table) and its caps:
 *  - a 12-hour anchor ('rested12h', 'seed12h'): voltage gain, settling at the hours it was parked (0 at
 *    12 h or more), the beyond-12 h term (unresolved, cap unresolved-term), the tempco and the table;
 *  - 'rested65orRestored' (the board's 65-minute result or an anchor restored after a reboot): the
 *    unknown-stop settling term (313 mV, both rest caps) and the cap board-65-prediction.
 * null when the reading's temperature is not a measurement or its voltage is missing: such an anchor
 * cannot be banded, so the figure on it is withheld (never a band at an assumed 25 °C).
 */
export function anchorBand(a: {
  volts: number | null; tempC: number | null; tempValid: boolean | null; parkedS: number | null;
  voltsCalibrated: boolean | null; chem: Chemistry; kind: AnchorBandKind;
}): { term: Term; value: number; caps: Cap[]; constituents: Term[] } | null {
  if (!finite(a.volts) || !finite(a.tempC) || a.tempValid === false || !isChemistry(a.chem)) return null;
  const h = a.kind === 'rested65orRestored' ? null : (finite(a.parkedS) ? a.parkedS / 3600 : null);
  const band = merge(
    voltsTerms({ voltsCalibrated: a.voltsCalibrated === true, volts: a.volts, isEma: false }),
    settlingTerm(h), beyond12hTerm(), tempcoTerm(a.tempC, h),
  );
  const r = socFromVoltsBand(a.volts, band, a.chem, a.tempC);
  if (r.value == null || r.terms.length === 0) return null;
  const caps: Cap[] = a.kind === 'rested65orRestored' ? [...new Set<Cap>([...r.caps, 'board-65-prediction'])] : r.caps;
  return { term: r.terms[0], value: r.value, caps, constituents: r.constituents };
}

/**
 * The tier a seed's reading has on its own, and TIER_CONFIDENCE of it (plan B3.2's seed confidence; see
 * socEstimation PhoneCount for why SocState.confidence keeps today's value). A reading under
 * SEED_MIN_RESTED_S is not a seed for the count: 'withheld', 0.
 */
export function seedTier(
  row: { volts: number; temp_c: number | null; rested_s: number | null }, chem: Chemistry, opts: { voltsCalibrated?: boolean } = {},
): { tier: Tier; confidence: number } {
  if (!((row.rested_s ?? 0) >= SEED_MIN_RESTED_S)) return { tier: 'withheld', confidence: TIER_CONFIDENCE.withheld };
  const b = anchorBand({
    volts: row.volts, tempC: row.temp_c, tempValid: true, parkedS: row.rested_s, voltsCalibrated: opts.voltsCalibrated ?? false,
    chem, kind: 'seed12h',
  });
  if (!b) return { tier: 'withheld', confidence: TIER_CONFIDENCE.withheld };
  const q = qualify('charge_pct', b.value, [b.term], b.caps);
  return { tier: q.tier, confidence: TIER_CONFIDENCE[q.tier] };
}

/* ------------------------------------------------------------------ *
 * The phone's count
 * ------------------------------------------------------------------ */

/** The counter's calibration and the battery, as chargeFigure passes them on. */
export interface CountContext {
  battery: { rated_ah?: number | null; rated_cca?: number | null } | null | undefined;
  cal: ChargeCal | null | undefined;
  chem: Chemistry;
}

/**
 * The board's calibration as a charge figure takes it: Config's fields, the device id, and when the current
 * channel's zero took effect (zeroedAtS). The phone keeps only snapshots, so zeroedAtS is the LATEST time
 * the zero could have been made (chargeCalFromSnapshots).
 */
export type ChargeCal = OffsetCal & {
  voltsCalibrated?: boolean | null; selfCurrentSet?: boolean | null; zeroedAtS?: number | null;
  /**
   * The LATEST the board's FORCED zero (zeroForced) can have taken effect, epoch s, as zeroedAtS is for a real one: the
   * first read of the newest unbroken run of forced-zero snapshots at the same zero temperature, or calibrated_at when
   * later. A window that began before it was not under that zero (calForWindow drops zeroForced for it).
   */
  zeroForcedAtS?: number | null;
  /**
   * The LATEST the voltage calibration can have taken effect, epoch s (chargeCalFromSnapshots). A reading
   * older than this - or any reading when it is unknown - was taken with the gain uncalibrated
   * (voltsCalibratedAt).
   */
  voltsCalibratedAtS?: number | null;
  /**
   * The LATEST the board's self-current subtraction (SELF_CURRENT_SET, `cal self --bypass`) can have taken
   * effect, epoch s. The board's count is banded as subtracted only when this is known and no later than its
   * window's start; unknown or later, the firmware counted part of the window without subtracting (B5.3).
   */
  selfCurrentAtS?: number | null;
};

/**
 * ⚠️ TODAY'S CALIBRATION DOES NOT CALIBRATE AN OLDER READING (B3.2 review round 2). Was the voltage gain
 * calibrated when the reading at `readingEpochS` was taken? Only when the calibration is known to have taken
 * effect at or before it; an unknown time counts as not calibrated (the wider gain term and the
 * 'uncalibrated-volts' cap).
 */
export function voltsCalibratedAt(cal: ChargeCal | null | undefined, readingEpochS: number | null | undefined): boolean {
  return cal?.voltsCalibrated === true && finite(cal.voltsCalibratedAtS) && finite(readingEpochS) && cal.voltsCalibratedAtS <= readingEpochS;
}

/**
 * ⚠️ A ZERO MADE INSIDE A WINDOW DOES NOT ZERO THE WHOLE WINDOW. The offset band a count carries is for
 * every second since its anchor; when the channel was zeroed after the anchor (or the window's start is
 * unknown), the time before the zero ran unzeroed, so the window is banded as unzeroed. Applies only when
 * the caller says when the zero took effect (zeroedAtS); the app always does (chargeCalFromSnapshots).
 */
export function calForWindow(cal: ChargeCal | null | undefined, windowFromS: number | null): OffsetCal {
  let c: ChargeCal = cal ?? {};
  if (c.zeroed === true && c.zeroedAtS !== undefined && !(finite(c.zeroedAtS) && finite(windowFromS) && c.zeroedAtS <= windowFromS)) {
    c = { ...c, zeroed: false };
  }
  // The same rule for the WORDING of a forced zero: a window that began before the forced zero was not under it, so it
  // is plainly unzeroed, not "zeroed with the force option".
  if (c.zeroForced === true && c.zeroForcedAtS !== undefined && !(finite(c.zeroForcedAtS) && finite(windowFromS) && c.zeroForcedAtS <= windowFromS)) {
    c = { ...c, zeroForced: false };
  }
  return c;
}

/**
 * Did the board subtract its own draw over a whole window starting at `windowFromS`? Only when SELF_CURRENT_SET
 * is reported AND its effect time is known and no later than the window's start (unknown = not applied).
 */
export function selfSubtractedFrom(cal: ChargeCal | null | undefined, windowFromS: number | null): boolean {
  return cal?.selfCurrentSet === true && finite(cal.selfCurrentAtS) && finite(windowFromS) && cal.selfCurrentAtS <= windowFromS;
}

/**
 * The counted intervals of a PhoneCount as bands.counterTerms takes them. Each 1 °C bin is placed at the
 * edge of the bin whose offset band is wider (the band is convex in T, so that is the larger of the two),
 * never at its middle. Valid time with no bins (a reloaded count) goes to whichever of tMin / tMax gives
 * the wider band when both ends lie inside the offset box, else at an invalid temperature. Time at an unmeasured
 * temperature and time whose record was lost are intervals at an INVALID temperature (|ΔT| = 35, cap
 * temperature-invalid). Time the phone did not watch (the gap, and time since the anchor nothing accounts for)
 * is banded the same way but marked `unobserved`, so counterTerms gives it the cap unwatched-time instead: same
 * band, same Rough ceiling, and no claim that the temperature sensor failed (B5.3, report Appendix C.2 item 1).
 */
export function phoneCountIntervals(c: PhoneCount, cal: OffsetCal): { dtS: number; tC: number | null; unobserved?: boolean }[] {
  const out: { dtS: number; tC: number | null; unobserved?: boolean }[] = [];
  const wider = (a: number, b: number) => (currentOffsetBandA(cal, a).a >= currentOffsetBandA(cal, b).a ? a : b);
  let binned = 0;
  for (const [k, dt] of Object.entries(c.tempBins ?? {})) {
    const t = Number(k);
    if (!Number.isFinite(t) || !(dt > 0)) continue;
    out.push({ dtS: dt, tC: wider(t, t + 1) });
    binned += dt;
  }
  const rest = Math.max(0, c.validS - binned);
  if (rest > 0) {
    // Both ends inside the offset box: the wider end. Otherwise (or unknown) the time is placed at an
    // invalid temperature: wider than either end, and counted outside the box.
    // The range is widened to whole-degree bin edges, so a reloaded count is never narrower than the binned one.
    const lo = finite(c.tMinC) ? Math.floor(c.tMinC) : null;
    const hi = finite(c.tMaxC) ? Math.floor(c.tMaxC) + 1 : null;
    const inside = lo != null && hi != null
      && !outsideBox({ tempC: OFFSET_BOX.tempC }, { tempC: lo }) && !outsideBox({ tempC: OFFSET_BOX.tempC }, { tempC: hi });
    out.push({ dtS: rest, tC: inside ? wider(lo as number, hi as number) : null });
  }
  // Counted time at an unmeasured temperature, or whose temperature record was lost: an invalid temperature.
  const dark = Math.max(0, c.invalidS) + Math.max(0, c.unknownS);
  if (dark > 0) out.push({ dtS: dark, tC: null });
  // Time since the anchor nothing above accounts for is time with no record; with the gap, time nobody watched.
  // Banded exactly as an invalid temperature; only the cap's words differ.
  const unaccounted = Math.max(0, (c.sinceAnchorS ?? 0) - Math.max(0, c.countedS) - Math.max(0, c.gapS));
  const unwatched = Math.max(0, c.gapS) + unaccounted;
  if (unwatched > 0) out.push({ dtS: unwatched, tC: null, unobserved: true });
  return out;
}

/**
 * ⚠️ THE UNWATCHED TIME'S PARKED DRAW LANDS ON THE LOW EDGE IN FULL (C5; review round 3). C5: a quiet gap
 * widens the band by AT LEAST UNOBSERVED_GAP_DRAW_A x gap / C. Pushed as a plain ungrouped term it was
 * root-sum-squared with the ~22-point anchor band, so a 2 h gap on 50 Ah widened the low edge 0.30 points
 * where C5 requires 0.60 (0.03 of 0.15 at 0.5 h). A one-sided worst case of known direction is not a random
 * error to be averaged against the others: it is added linearly (GUM F.2.4.5, an uncorrected bias bound).
 *
 * qualify() combines groups by RSS (B1.5's module, not this package's), so the term carries the magnitude
 * whose RSS with everything else equals that else PLUS `pts`: with R = combine(others).lo,
 *   lo = sqrt((R + pts)^2 - R^2) = sqrt(pts x (2R + pts)),
 * and the low half-width becomes exactly R + pts. Under the linear fallback (LINEAR_FALLBACK) the band is
 * R_linear + lo >= R_linear + pts, wider still. Never narrower than `pts`. The label says that the term's
 * listed size is what it adds to the edge, not the draw alone. A non-finite R (the band is already open)
 * keeps `pts`; the figure is withheld either way.
 */
export function lowEdgeLinearLo(others: readonly Term[], pts: number): number {
  if (!(pts > 0)) return Math.max(0, pts);
  const r = combine(others).lo;
  if (!Number.isFinite(r)) return pts;
  return Math.max(pts, Math.sqrt(pts * (2 * r + pts)));
}
const UNOBSERVED_GAP_LABEL_PHONE = 'Time the phone did not watch: the battery may have been drawn down (worst-case parked draw, added in full to the low edge)';
const UNOBSERVED_GAP_LABEL_BOARD = 'Time since the monitor\'s count was read: the battery may have been drawn down (worst-case parked draw, added in full to the low edge)';

/** Why a connect count is not shown before its gap has been checked (PhoneCount.gapUnverifiedFromS). */
export const GAP_UNCHECKED_REASON = 'checking the log since the last connection';

/**
 * The phone count's qualifier: counterTerms since its anchor (the anchor band included), the gap's
 * one-sided worst-case parked draw (C5), and the cap temperature-invalid while the current frame's
 * temperature is not a measurement (B1.6's interim cap, kept beside the counted intervals' own).
 */
export function phoneCountQualified(s: SocState | null | undefined, ctx: CountContext & { domain?: DomainContext }): Qualified {
  const c = s?.count;
  if (!c || !c.anchored) return withheldCharge('the phone has not anchored its count (it needs 12 h of quiet it watched, or a 12-hour reading)');
  // C5 before its check has run: the gap may hold a drive nobody has looked for yet (store.ts recheckCountGap).
  if (c.gapUnverifiedFromS != null) return withheldCharge(GAP_UNCHECKED_REASON);
  const cap = capacityFor(ctx.battery);
  const cal: OffsetCal = calForWindow(ctx.cal, finite(c.anchorEpochS) ? c.anchorEpochS : null);
  const anchor = anchorBand({
    volts: c.anchorVolts, tempC: c.anchorTempC, tempValid: c.anchorTempValid, parkedS: c.anchorParkedS,
    voltsCalibrated: c.anchorVoltsCalibrated, chem: ctx.chem, kind: c.anchorKind ?? 'rested12h',
  });
  if (!anchor) return withheldCharge('the reading the count was anchored on has no measured temperature', ['temperature-invalid']);
  const netDeltaPct = finite(c.anchorSoc) ? (c.soc - c.anchorSoc) * 100 : Infinity;
  const band = counterTerms({
    anchorTerms: [anchor.term], anchorCaps: anchor.caps,
    intervals: phoneCountIntervals(c, cal),
    chargeAh: c.chargeAh, dischargeAh: c.dischargeAh, netDeltaPct,
    ratedAh: cap?.ah ?? null, capacitySource: cap?.source ?? 'none',
    // ⚠️ NEVER THE BOARD'S SELF_CURRENT_SET HERE (B5.3, report Appendix C.2 item 2). The phone integrates the
    // current the board REPORTS, which is the shunt's: 0.34.0 subtracts a `cal self --bypass` draw only inside its
    // own count. Passing the flag swapped the one-sided 30 mA x h term for a two-sided 3 mA x h one on a count
    // that still reads high by the whole draw (about 1 point a day at 20 mA on 50 Ah).
    cal, selfCurrentSet: false, selfCurrentNote: ctx.cal?.selfCurrentSet === true ? 'not-subtracted' : 'not-measured',
    shuntVerified: ctx.cal?.shuntVerified === true,
    // The anchor is the window's first instant: its (measured) temperature is in the window too, so a count
    // re-anchored a moment ago is not "no valid temperature" (counterTerms reads a null tMin as invalid).
    tMinC: minFinite(c.tMinC, c.anchorTempValid !== false ? c.anchorTempC : null),
    faultInWindow: c.refusedS > 0,
  });
  const terms = [...band.terms];
  if (cap && c.gapS > 0) {
    const pts = (UNOBSERVED_GAP_DRAW_A * c.gapS / 3600) / cap.ah * 100;
    terms.push({ id: 'unobserved-gap', label: UNOBSERVED_GAP_LABEL_PHONE, kind: 'bound', lo: lowEdgeLinearLo(terms, pts), hi: 0, resolved: true });
  }
  const caps: Cap[] = [...band.caps];
  if (s?.tempValid === false) caps.push('temperature-invalid');
  return qualify('charge_pct', c.soc * 100, terms, caps, ctx.domain ? { domain: ctx.domain, constituents: anchor.constituents } : { constituents: anchor.constituents });
}

/* ------------------------------------------------------------------ *
 * The board's count
 * ------------------------------------------------------------------ */

/** What the board's count needs, from RawState, the live frame (or newest log row) and the log since its anchor. */
export interface BoardCountInput {
  firmware: string | null | undefined;
  /** The board's published count, 0..1 (Telemetry.soc, or the log row's soc read with the RawState). */
  soc: number | null;
  /**
   * When the RawState below was read, epoch s. Its anchor age is an upper bound AT THIS MOMENT, so the
   * oldest the anchor can be is atS - anchorAgeMaxS (the window's origin).
   */
  atS: number;
  /**
   * When `soc` was read, epoch s (default atS). Must lie within BOARD_SOC_READ_SLACK_S of atS, or the
   * count may rest on a different anchor than the one reported: the tier is then refused.
   */
  socAtS?: number | null;
  anchored: boolean;
  anchorKind: AnchorKind | null | undefined;
  /** RawState's upper bound on the anchor's age, s (null: not reported or 155 h+). */
  anchorAgeMaxS: number | null | undefined;
  lastOcvVolts: number | null;
  lastOcvTempC: number | null;
  /** The board's own stuck-sensor flag on its last reading (RawFlag.TEMP_STUCK), when reported. */
  lastOcvTempStuck?: boolean | null;
  /** RawState capacityAh: what the board divides by. */
  capacityAh: number | null;
  /** countWindowFromLog over the log since the anchor; absent: the board's band cannot be bounded. */
  window?: CountWindow | null;
  /** RawState byte 2 bit 6 (B4.7, CURRENT_REFUSED since the last anchor), when reported. */
  currentRefused?: boolean | null;
  /**
   * E45 (b): the count's anchor can be older than the current battery's install (shownCharge.boardForBattery: the
   * oldest the anchor can be, atS - anchorAgeMaxS, is before it, or its age is unknown). Refused: it is the removed
   * battery's reading, carried across the swap.
   */
  predatesBattery?: boolean | null;
  /**
   * RawState byte 2 bit 5 (B2.6, OCV_UNANCHORED): the reading in lastOcv* did NOT anchor the counter. true:
   * the anchor's reading is unknown, so the count cannot be banded and the tier is refused.
   */
  ocvUnanchored?: boolean | null;
  /**
   * false: RawState byte 2 was not stored with this read (a row mirrored from before the column existed),
   * so OCV_UNANCHORED, CURRENT_REFUSED and TEMP_STUCK are unknown rather than clear. The tier is refused:
   * an unknown status bit is never read as the narrow answer. boardCountFromEstimator sets it.
   */
  statusBitsKnown?: boolean | null;
  /**
   * Was the board's voltage gain calibrated WHEN THE ANCHOR WAS TAKEN? Unknown counts as not: today's Config
   * says nothing about a reading taken before a `cal volts`.
   */
  anchorVoltsCalibrated?: boolean | null;
}

/** The board's counted window, summarised from the log (countWindowFromLog). */
export interface CountWindow {
  fromS: number;
  toS: number;
  intervals: { dtS: number; tC: number | null }[];
  chargeAh: number;
  dischargeAh: number;
  /** A refused sample, an excluded row, or a log hole longer than LOG_GAP_S inside the window. */
  faultInWindow: boolean;
}

/**
 * The board's window from its own log, [fromS, toS]: each row's current held until the next row (at most
 * LOG_GAP_S), at that row's temperature when it is a measurement (tempValid !== false), else at an invalid
 * one. A hole in the log longer than LOG_GAP_S, a row the current guard refuses or a row the caller
 * excludes (DQ 'charge' purposes) marks the window faulted (the board counted something nobody can bound);
 * the time before the first row and after the last is an interval at an invalid temperature.
 */
export function countWindowFromLog(
  rows: readonly { epoch_s: number; volts: number | null; amps: number | null; temp_c: number | null; tempValid?: boolean; excluded?: boolean }[],
  fromS: number, toS: number, opts: { shuntMicroOhm?: number | null } = {},
): CountWindow {
  const inW = rows.filter((r) => r.epoch_s >= fromS && r.epoch_s <= toS).sort((a, b) => a.epoch_s - b.epoch_s);
  const intervals: { dtS: number; tC: number | null }[] = [];
  let chargeAh = 0;
  let dischargeAh = 0;
  let fault = false;
  if (!inW.length) return { fromS, toS, intervals: toS > fromS ? [{ dtS: toS - fromS, tC: null }] : [], chargeAh, dischargeAh, faultInWindow: toS - fromS > LOG_GAP_S };
  if (inW[0].epoch_s - fromS > 0) intervals.push({ dtS: inW[0].epoch_s - fromS, tC: null });
  if (inW[0].epoch_s - fromS > LOG_GAP_S) fault = true;
  for (let k = 0; k < inW.length; k++) {
    const r = inW[k];
    const next = k + 1 < inW.length ? inW[k + 1].epoch_s : toS;
    const dt = next - r.epoch_s;
    if (!(dt > 0)) continue;
    if (dt > LOG_GAP_S) fault = true;
    const tC = finite(r.temp_c) && r.tempValid !== false ? r.temp_c : null;
    intervals.push({ dtS: dt, tC });
    if (r.excluded === true || isImplausibleCurrentSample(r.volts, r.amps, opts.shuntMicroOhm)) { fault = true; continue; }
    if (!finite(r.amps)) continue;
    const held = Math.min(dt, LOG_GAP_S);
    if (r.amps > 0) chargeAh += (r.amps * held) / 3600; else dischargeAh += (-r.amps * held) / 3600;
  }
  return { fromS, toS, intervals, chargeAh, dischargeAh, faultInWindow: fault };
}

/** Does the board's count apply at all (before its band)? The reason it does not, or null. */
function boardInapplicable(b: BoardCountInput): string | null {
  if (!rawStateMeaning(b.firmware).anchorByte) return 'the monitor\'s firmware does not report how its count was anchored (0.34.0 or later does)';
  if (!b.anchored) return 'the monitor\'s count is not anchored';
  // E45: "may be" - the anchor age is an upper bound (and code 63 is "155 h or more, or not known"), so this says only
  // that it cannot be shown to be newer than the install, never that it is older.
  if (b.predatesBattery === true) return 'the monitor\'s count may be anchored on a reading from before this battery was installed';
  if (b.anchorKind == null) return 'the monitor did not say how its count was anchored';
  if (!finite(b.soc)) return 'the monitor sent no count';
  return null;
}

/**
 * The board count's qualifier, or the reason it is refused. The capacity cross-check comes first: a board
 * counting against a different capacity than the battery's is refused with "board counting with N Ah,
 * battery says M Ah - re-send the battery to the board".
 */
export function boardCountQualified(
  b: BoardCountInput, ctx: CountContext & { nowS: number; domain?: DomainContext },
): { q: Qualified; refused: string | null } {
  const na = boardInapplicable(b);
  if (na) return { q: withheldCharge(na), refused: na };
  if (b.statusBitsKnown === false) {
    const why = 'the monitor\'s anchor report was stored without its status bits, so a refused current or an unanchored reading cannot be ruled out';
    return { q: withheldCharge(why), refused: why };
  }
  if (b.ocvUnanchored === true) {
    const why = 'the monitor\'s last resting reading did not anchor its count, so the anchor cannot be banded';
    return { q: withheldCharge(why), refused: why };
  }
  const socAtS = finite(b.socAtS) ? b.socAtS : b.atS;
  if (!finite(b.atS) || Math.abs(socAtS - b.atS) > BOARD_SOC_READ_SLACK_S) {
    const why = 'the monitor\'s count was not read together with its anchor report';
    return { q: withheldCharge(why), refused: why };
  }
  const cap = capacityFor(ctx.battery);
  if (!cap) return { q: withheldCharge('no battery rating', ['no-rating']), refused: 'no battery rating to check the monitor\'s capacity against' };
  if (!finite(b.capacityAh) || Math.abs(b.capacityAh - cap.ah) > BOARD_CAPACITY_TOLERANCE_AH) {
    const why = finite(b.capacityAh)
      ? `board counting with ${Math.round(b.capacityAh)} Ah, battery says ${Math.round(cap.ah)} Ah - re-send the battery to the board`
      : 'the monitor did not report the capacity it counts with - re-send the battery to the board';
    return { q: withheldCharge(why), refused: why };
  }
  const kind: AnchorBandKind = b.anchorKind === 'rested12h' ? 'rested12h' : 'rested65orRestored';
  const anchor = anchorBand({
    volts: b.lastOcvVolts, tempC: b.lastOcvTempC, tempValid: b.lastOcvTempStuck === true ? false : null,
    // The calibration in force at the ANCHOR, not today's Config (unknown: not calibrated).
    parkedS: kind === 'rested12h' ? 12 * 3600 : null, voltsCalibrated: b.anchorVoltsCalibrated === true, chem: ctx.chem, kind,
  });
  if (!anchor) {
    const why = 'the reading the monitor anchored on has no measured temperature';
    return { q: withheldCharge(why, ['temperature-invalid']), refused: why };
  }
  const w = b.window;
  const ageMax = finite(b.anchorAgeMaxS) ? b.anchorAgeMaxS : null;
  if (!w || ageMax == null) {
    const why = !w ? 'the log since the monitor\'s anchor is not available' : 'the monitor did not report its anchor\'s age';
    return { q: withheldCharge(why), refused: why };
  }
  // The window is [atS - ageMax, atS]: from the OLDEST the anchor can be (the age is an upper bound at
  // the moment RawState was read, atS - never "now") to that read. What the log does not cover at either
  // end is counted at an invalid temperature, and an uncovered stretch longer than LOG_GAP_S is a fault.
  const fromS = b.atS - ageMax;
  const intervals = [...w.intervals];
  const headGap = Math.max(0, w.fromS - fromS);
  const tailGap = Math.max(0, b.atS - w.toS);
  if (headGap > 0) intervals.push({ dtS: headGap, tC: null });
  if (tailGap > 0) intervals.push({ dtS: tailGap, tC: null });
  const band = counterTerms({
    anchorTerms: [anchor.term], anchorCaps: anchor.caps, intervals,
    chargeAh: w.chargeAh, dischargeAh: w.dischargeAh,
    netDeltaPct: ((w.chargeAh - w.dischargeAh) / cap.ah) * 100,
    ratedAh: cap.ah, capacitySource: cap.source, cal: calForWindow(ctx.cal, fromS),
    // The firmware subtracts the draw inside this count (Soc.h), but only from when it was set: a flag of unknown
    // age, or one set inside the window, leaves part of the window unsubtracted (B5.3; history.ts calFor has the
    // same rule since B5.3 review round 2, an absent effect time included). The label says so: not 'not subtracted'.
    selfCurrentSet: selfSubtractedFrom(ctx.cal, fromS),
    selfCurrentNote: ctx.cal?.selfCurrentSet === true ? 'not-whole-window' : 'not-measured',
    shuntVerified: ctx.cal?.shuntVerified === true,
    tMinC: intervals.reduce<number | null>((m, iv) => (finite(iv.tC) ? (m == null ? iv.tC : Math.min(m, iv.tC)) : m), null),
    faultInWindow: w.faultInWindow || b.currentRefused === true || headGap > LOG_GAP_S || tailGap > LOG_GAP_S,
  });
  const terms = [...band.terms];
  // ⚠️ THE COUNT IS THE BOARD'S VALUE WHEN IT WAS READ, NOT NOW (review round 2 note). Time since that read
  // nobody watched, as for the phone's gap (C5): the one-sided worst-case parked draw. chargeFigure also
  // captions a count read more than BOARD_COUNT_AS_OF_S ago with its age.
  const staleS = Math.max(0, ctx.nowS - socAtS);
  if (staleS > 0) {
    const pts = (UNOBSERVED_GAP_DRAW_A * staleS / 3600) / cap.ah * 100;
    terms.push({ id: 'unobserved-gap', label: UNOBSERVED_GAP_LABEL_BOARD, kind: 'bound', lo: lowEdgeLinearLo(terms, pts), hi: 0, resolved: true });
  }
  const q = qualify('charge_pct', (b.soc as number) * 100, terms, band.caps,
    ctx.domain ? { domain: ctx.domain, constituents: anchor.constituents } : { constituents: anchor.constituents });
  return { q, refused: q.tier === 'withheld' ? `the monitor's count is withheld: ${q.reason}` : null };
}

/* ------------------------------------------------------------------ *
 * The C5 gap check
 * ------------------------------------------------------------------ */

/**
 * Did the battery get used in (fromS, toS]? (C5.) Any log row at or above GAP_ENGINE_V (13.2 V, the
 * engine's rail), any |I| >= GAP_ACTIVE_A (0.5 A) - a refused or excluded row counts too, since its real
 * current is unknown - or any crank in the gap. A gap the log does not cover at all is NOT shown quiet:
 * `covered` false means the caller cannot clear it (the count is then refused by the caller).
 */
export function gapShowsActivity(
  rows: readonly { epoch_s: number; volts: number | null; amps: number | null }[],
  crankEpochs: readonly (number | null | undefined)[], fromS: number, toS: number,
): { active: boolean; covered: boolean } {
  const inGap = rows.filter((r) => r.epoch_s > fromS && r.epoch_s <= toS);
  const active = inGap.some((r) => (finite(r.volts) && r.volts >= GAP_ENGINE_V) || (finite(r.amps) && Math.abs(r.amps) >= GAP_ACTIVE_A)
    || isImplausibleCurrentSample(r.volts, r.amps, null))
    || crankEpochs.some((t) => finite(t) && t > fromS && t <= toS);
  // Covered: rows reach both ends of the gap within LOG_GAP_S and no hole between them is longer.
  const ts = inGap.map((r) => r.epoch_s).sort((a, b) => a - b);
  let covered = toS - fromS <= LOG_GAP_S;
  if (ts.length) {
    covered = ts[0] - fromS <= LOG_GAP_S && toS - ts[ts.length - 1] <= LOG_GAP_S;
    for (let k = 1; k < ts.length && covered; k++) if (ts[k] - ts[k - 1] > LOG_GAP_S) covered = false;
  }
  return { active, covered };
}

/* ------------------------------------------------------------------ *
 * The figure
 * ------------------------------------------------------------------ */

/** Hours since the engine stopped at `atS`, or null when the stop is unknown or after atS. */
function hoursSinceStop(stopS: number | null | undefined, atS: number): number | null {
  return finite(stopS) && atS >= stopS ? (atS - stopS) / 3600 : null;
}

/**
 * E52: the typical settling still to come that a voltage figure subtracts (bands.settlingTypicalV), volts, in whole
 * millivolts: exactly the figure the label and detail print. 0 unless the correction is asked for and `hCorr` is
 * known. 0 when it rounds to 0 mV (a few minutes before 12 h), so a figure never moves by an amount it does not name.
 *
 * ⚠️ `hCorr` IS THE HOURS SINCE THE EARLIEST THE ENGINE CAN HAVE STOPPED, NOT THE LATEST (review 2026-12-05). The
 * settling bound takes the latest stop the log allows (engineStopFromLog), the wide side for the bound. For the
 * correction that side is the WRONG one: a later stop means fewer hours, a larger correction and a lower figure. A
 * 25-minute log hole 7.6 h into a 10 h park made a 2 h figure that read 10 points low. So the correction counts from
 * the newest engine sighting before the reading (EngineStop.earliestS, ChargeRestArg.sinceEarliestStopS): the engine
 * stopped at or after it, so this is the smallest correction the evidence allows. With no sighting, no correction.
 */
export function settlingCorrectionV(hCorr: number | null | undefined, corrected: boolean | undefined): number {
  if (corrected !== true || !finite(hCorr)) return 0;
  return Math.round(settlingTypicalV(hCorr) * 1000) / 1000;
}

/** The order of the tiers, best first: a smaller number is a better tier. */
const TIER_RANK: Readonly<Record<Tier, number>> = { confirmed: 0, good: 1, estimated: 2, rough: 3, withheld: 4 };

/** Why a resting-voltage figure carries no settling correction (E52; methodsSoc says it in words). */
export type NoCorrectionWhy =
  'not-asked' | 'no-stop' | 'under-65-min' | 'no-engine-sighting' | 'prediction' | 'lower-bound' | 'rested-12h' | 'clocks-disagree'
  | 'none-left' | 'withheld' | 'less-certain';

/**
 * Why a rest's reading has no correction clock (ChargeRestArg.sinceEarliestStopS absent), when the log or the stored row
 * says (shownCharge.noClockWhyOf, shownLastRest): a 65-minute result, already an estimate of the 12-hour voltage; or a
 * reading in a rest whose engine stop the log saw, but not timed from that stop, so its rest clock is only a lower
 * bound. Absent: the log did not see the engine stop.
 */
export type NoClockWhy = 'prediction' | 'lower-bound';

/** The two clocks are told apart in the detail when they differ by this much or more, s (E52). */
const CLOCKS_APART_S = 15 * 60;

/**
 * E52 (review 2026-12-05, round 2): when the log cannot place the engine stop to within CLOCKS_APART_S, the figure's
 * hours (since the latest the engine can have stopped, for the range) and the correction's (since the earliest, for
 * the value) differ, and "2h after engine off ... less 14 mV" would read as a 2-hour correction. So the detail says so.
 */
function clocksNote(h: number | null, hCorr: number | null): string {
  if (!finite(h) || !finite(hCorr) || (hCorr - h) * 3600 < CLOCKS_APART_S) return '';
  const [later, earlier] = twoDurationsText(h * 3600, hCorr * 3600);
  return ` The log places the engine stop between ${later} and ${earlier} before this reading: the range counts from the later time and the correction from the earlier, so it takes off the least it could.`;
}

/**
 * A resting-voltage figure (voltage tier, last-rest tier) through the band catalogue, the settling correction it
 * applied (volts; 0 for none) and, with none, why.
 *
 * ⚠️ E52: WITH THE CORRECTION THE VALUE IS THE MEDIAN 12-HOUR VOLTAGE, NOT THE READING. The reading less the typical
 * settling still to come (settlingCorrectionV, at `hCorr`). The band is bands.settlingCorrectedTerm, which in volts
 * contains the uncorrected one with the same top edge.
 *
 * ⚠️ AND THE CORRECTION MOVES THE NUMBER, NEVER THE LABEL (reviews 2026-12-05).
 * - Never a worse tier (D51). Near empty the corrected value sits on the table's 0 % with the whole range above it,
 *   and a Rough "15 % (0-45 %)" became a withheld "0 % (0-45 %)", losing its low-charge alert. When the corrected
 *   tier would be worse, the uncorrected figure is returned word for word.
 * - Never a better tier (round 2). The tier is judged on the larger half-width, so a better-centred value in a range
 *   no narrower earned one: withheld for width became Rough, Rough became Estimated where 0 % or 100 % clips a side,
 *   and near full the corrected low edge dipped under 100 % and dropped the outside-validated-domain cap. A corrected
 *   parked reading, newly Rough, then outranked a last rest that was raising soc_low, with a wider band. So the tier,
 *   caps, reason and remedies are always the uncorrected figure's. One withheld for width stays withheld, with the
 *   corrected number and range on wideRangeFigure (display only).
 * - The top edge is the uncorrected figure's, exactly. bands.settlingCorrectedTerm makes the two equal, but floating
 *   point differs by up to about 3e-13, and an alert edge must not move by even that. The low edge is the lower of
 *   the two.
 * So only the value and the low edge move, both down, and chargeFigure chooses the same tier slot with and without the
 * correction: no SoC alert raises later or clears sooner (alerts.ts band, point and clear rules). Pinned in
 * e52SettlingCorrection.test.ts, for a figure alone and for a parked reading with a last rest.
 */
function voltsFigureApplied(a: {
  volts: number; tempC: number; h: number | null; chem: Chemistry; voltsCalibrated: boolean; extraCaps?: Cap[]; domain?: DomainContext;
  /** E40: keep the number of a figure withheld for width alone (qualify's showWide); chargeFigure's tiers 3 and 4 only. */
  showWide?: boolean;
  /** E52: subtract the typical settling still to come; only takes effect with a known `hCorr` under 12 h. */
  settlingCorrected?: boolean;
  /** E52: the hours since the EARLIEST the engine can have stopped (an observed stop); absent or null: no correction. */
  hCorr?: number | null;
  /** E52 (review round 3): why there is no `hCorr`, when the caller knows (NoClockWhy); absent: 'no-engine-sighting'. */
  noClockWhy?: NoClockWhy | null;
}): { q: Qualified; corrV: number; why?: NoCorrectionWhy } {
  const figure = (corr: number): Qualified => {
    const band = merge(
      voltsTerms({ voltsCalibrated: a.voltsCalibrated, volts: a.volts, isEma: false }),
      corr > 0 ? settlingCorrectedTerm(a.h as number, corr) : settlingTerm(a.h), beyond12hTerm(), tempcoTerm(a.tempC, a.h),
    );
    const r = socFromVoltsBand(a.volts - corr, band, a.chem, a.tempC);
    if (r.value == null) return withheldCharge('the temperature was not measured', r.caps);
    const wide = a.showWide ? { showWide: true } : {};
    return qualify('charge_pct', r.value, r.terms, [...r.caps, ...(a.extraCaps ?? [])],
      a.domain ? { domain: a.domain, constituents: r.constituents, ...wide } : { constituents: r.constituents, ...wide });
  };
  const plain = figure(0);
  const none = (why: NoCorrectionWhy) => ({ q: plain, corrV: 0, why });
  // The corrected band needs the bound's clock (settlingCorrectedTerm); with none there is no correction. Under 65 minutes
  // on the bound's clock the settling cap withholds the figure with no number, so nothing is corrected there: a figure
  // nobody is shown keeps the uncorrected label and detail ("reads high"), never "corrected for settling".
  if (a.settlingCorrected !== true) return none('not-asked');
  if (!finite(a.h)) return none('no-stop');
  if (a.h < SETTLING_MIN_H) return none('under-65-min');
  if (!finite(a.hCorr)) {
    // Review round 4: with no correction clock, a figure that had rested 12 h or more on the bound's clock (a lower bound
    // on the time since the stop) has nothing to correct on any clock, and says that rather than why the clock is missing.
    if (!(settlingCorrectionV(a.h, true) > 0)) return none('rested-12h');
    return none(a.noClockWhy === 'prediction' || a.noClockWhy === 'lower-bound' ? a.noClockWhy : 'no-engine-sighting');
  }
  // hCorr counts from the earliest the engine can have stopped and h from the latest, so hCorr is never the shorter. A
  // shorter one is bad data (say, a cached sinceEarliestStopS under restedS): no correction, rather than the larger one
  // the bound's clock would give. With it, the correction is never more than the typical settling at h, itself never
  // more than the bound.
  if (a.hCorr < a.h) return none('clocks-disagree');
  const corr = settlingCorrectionV(a.hCorr, true);
  if (!(corr > 0)) return none('none-left');
  const c = figure(corr);
  if (TIER_RANK[c.tier] > TIER_RANK[plain.tier]) return none('less-certain');
  if (plain.tier === 'withheld') {
    // Withheld for width (E40): the corrected number and range, for display only. A figure withheld for any other
    // reason, or for width with no number asked for (showWide), has no number to move.
    const w = plain.wideRangeFigure;
    if (!w) return none('withheld');
    const n = c.tier === 'withheld' ? c.wideRangeFigure : { value: c.value, lo: c.lo, hi: c.hi };
    if (!n || !finite(n.value) || !finite(n.lo)) return none('less-certain');
    const shown = { value: n.value, lo: Math.min(n.lo, w.lo), hi: w.hi };
    return { q: { ...plain, terms: c.terms, ...(c.constituents ? { constituents: c.constituents } : {}), wideRangeFigure: shown }, corrV: corr };
  }
  if (!finite(c.value) || !finite(c.lo) || !finite(plain.lo) || !finite(plain.hi)) return none('less-certain');
  return {
    q: { ...c, tier: plain.tier, caps: plain.caps, reason: plain.reason, unlocks: plain.unlocks, lo: Math.min(c.lo, plain.lo), hi: plain.hi },
    corrV: corr,
  };
}

/**
 * A resting voltage's charge figure for display, and the settling correction it applied (volts; 0 for none). The
 * methods panel's rested rows. chargeFigure's tiers 3 and 4 use the same terms (voltsFigureApplied).
 * - A null or invalid temperature is withheld (D6).
 * - An unknown restedS takes the unknown-stop settling term.
 * - settlingCorrected (E52) gives the median 12-hour voltage's figure, but only with `sinceEarliestStopS`, the seconds since the
 *   EARLIEST the engine can have stopped (ChargeRestArg.sinceEarliestStopS): a reading's own restedS can be a lower bound
 *   (quiet seconds, a log that began mid-rest) or a board's 65-minute prediction, which must not be corrected again.
 */
export function restingVoltsFigure(a: {
  volts: number | null; tempC: number | null; tempValid: boolean; restedS: number | null | undefined; chem: Chemistry;
  voltsCalibrated?: boolean; extraCaps?: Cap[]; domain?: DomainContext; settlingCorrected?: boolean; sinceEarliestStopS?: number | null;
  /** E40: keep the number of a figure withheld for width alone, as chargeFigure's last-rest tier does (methodsSoc's corrected row). */
  showWide?: boolean;
  /** E52 (review round 3): why the rest has no sinceEarliestStopS (ShownRest.noClockWhy), for `why`. */
  noClockWhy?: NoClockWhy | null;
}): { q: Qualified; corrV: number; why?: NoCorrectionWhy } {
  if (!finite(a.volts) || !isChemistry(a.chem)) return { q: withheldCharge('no reading'), corrV: 0 };
  if (!a.tempValid || !finite(a.tempC)) return { q: withheldCharge('the temperature was not measured', ['temperature-invalid']), corrV: 0 };
  return voltsFigureApplied({
    volts: a.volts, tempC: a.tempC, h: finite(a.restedS) ? a.restedS / 3600 : null, chem: a.chem,
    voltsCalibrated: a.voltsCalibrated === true, extraCaps: a.extraCaps, domain: a.domain, settlingCorrected: a.settlingCorrected,
    hCorr: finite(a.sinceEarliestStopS) ? a.sinceEarliestStopS / 3600 : null, showWide: a.showWide === true,
    noClockWhy: a.noClockWhy ?? null,
  });
}

/** restingVoltsFigure's figure alone. */
export function restingVoltsQualified(a: Parameters<typeof restingVoltsFigure>[0]): Qualified {
  return restingVoltsFigure(a).q;
}

/** The domain a figure is checked against (C11, fail closed: an unknown field is outside every box that constrains it). */
function domainFor(a: ChargeFigureArgs, chem: Chemistry | null, tempC: number | null): DomainContext {
  return {
    tempC: finite(tempC) ? tempC : null,
    cca: finite(a.battery?.rated_cca) ? (a.battery!.rated_cca as number) : null,
    ah: finite(a.battery?.rated_ah) ? (a.battery!.rated_ah as number) : null,
    chem, device: a.cal?.deviceId ?? null,
  };
}

const D6_LABEL = 'not computed (temperature not measured)';
const D6_DETAIL = "The monitor's temperature is not a measurement right now (missing or stuck), so no charge is computed from the voltage; assuming 25 °C could be off by 3-10 points.";

/** chargeFigure (socEstimation.ts) - see the module header for the tiers. */
export function chargeFigureImpl(a: ChargeFigureArgs): QualifiedChargeFigure {
  const s = a.socState;
  const chem = isChemistry(a.chemistry) ? a.chemistry : null;
  const cal = a.cal ?? null;
  let boardRefused: string | undefined;
  let tempRefused = false;
  let withheldVoltage: QualifiedChargeFigure | null = null;
  let withheldCount: Qualified | null = null;
  // B5.5 (NEW-1): the last rest a data-quality window excludes for 'ocv' or 'charge' (the caller's
  // restChargeExclusion): no figure from it, and it never outranks the count.
  let restExcluded: string | null = null;
  const extra = () => (boardRefused ? { boardRefused } : {});

  // ⚠️ A BOARD WITH NO BATTERY ON IT IS NOT AT ITS LAST REST. The bench board reads 0.003 V with nothing on
  // B+ (2026-10-02); falling through to a rest from four days ago would show a charge for a battery that is
  // not there.
  const r = a.reading;
  if (r && finite(r.volts) && r.volts < NO_BATTERY_BELOW_V && a.nowS - r.epochS >= 0 && a.nowS - r.epochS <= CHARGE_VOLTAGE_MAX_AGE_S) {
    return {
      pct: null, kind: 'none', label: 'no battery connected',
      detail: `The board reads ${r.volts.toFixed(2)} V at its battery terminals.`, q: withheldCharge('no battery connected'),
    };
  }

  // 1. The board's own count.
  if (a.board && chem != null) {
    const b = boardCountQualified(a.board, { battery: a.battery, cal, chem, nowS: a.nowS, domain: domainFor(a, chem, a.board.lastOcvTempC) });
    if (b.q.tier !== 'withheld' && b.q.value != null) {
      const age = a.nowS - (finite(a.board.socAtS) ? a.board.socAtS : a.board.atS);
      return {
        pct: pctOf(b.q.value), kind: 'measured', source: 'board',
        label: age > BOARD_COUNT_FRESH_S ? `last count, ${chargeAgoText(age)}`
          : age >= BOARD_COUNT_AS_OF_S ? `${tierWord(b.q.tier)}, as of ${chargeAgoText(age)}` : tierWord(b.q.tier),
        detail: `The monitor's own count since its ${a.board.anchorKind === 'rested12h' ? '12-hour' : '65-minute or restored'} anchor; it counts whether or not a phone is connected.${b.q.reason ? ` ${b.q.tier === 'rough' ? 'Rough' : 'Capped'}: ${b.q.reason}.` : ''}`,
        q: b.q,
      };
    }
    // Only a board that reports its anchor (0.34.0+) has a refusal worth showing.
    if (rawStateMeaning(a.board.firmware).anchorByte) boardRefused = b.refused ?? undefined;
  }

  // 2. The phone's count. A newer shared rest outranks it ONLY when that rest can be converted (module header).
  const c = s?.count;
  if (c?.anchored && chem != null) {
    const anchorAge = finite(c.anchorEpochS) ? a.nowS - c.anchorEpochS : c.sinceAnchorS;
    const o = a.lastRest;
    const restConvertible = !!o && !o.excluded && finite(o.volts) && o.volts >= MIN_REST_V && socFromOcvChecked(o.volts, chem, o.tempC, o.tempValid !== false) != null;
    if (!(o && restConvertible && o.ageS < anchorAge)) {
      const q = phoneCountQualified(s, { battery: a.battery, cal, chem, domain: domainFor(a, chem, c.anchorTempC) });
      if (q.tier !== 'withheld' && q.value != null) {
        // B1.6's caption, verbatim, while the current frame's temperature is not a measurement.
        if (s?.tempValid === false) {
          return {
            pct: pctOf(q.value), kind: 'measured', source: 'phone', label: tierWord(q.tier),
            detail: `Counted, not re-measured: ${tempUnavailableText(s.tempInvalidSinceS)}`, q, ...extra(),
          };
        }
        const tempCaption = c.invalidS > 0 ? `Counted through ${durationText(c.invalidS)} without a measured temperature; the range carries it until the next 12-hour rest.`
          : `Counted since the last 12-hour ${c.anchorKind === 'seed12h' ? 'reading' : 'rest'}.`;
        return {
          pct: pctOf(q.value), kind: 'measured', source: 'phone', label: tierWord(q.tier),
          detail: `${tempCaption}${q.reason ? ` ${tierWord(q.tier)}: ${q.reason}.` : ''}`, q, ...extra(),
        };
      }
      withheldCount = q;
      if (q.caps.includes('temperature-invalid')) tempRefused = true;
    }
  }

  // 3. Voltage: the newest parked reading, with the hours since the engine stopped.
  if (chem != null && r && finite(r.volts) && finite(r.amps)) {
    const age = a.nowS - r.epochS;
    const parked = age >= 0 && age <= CHARGE_VOLTAGE_MAX_AGE_S && Math.abs(r.amps) <= CHARGE_PARKED_MAX_A
      && r.volts >= MIN_REST_V && r.volts < CHARGE_NOT_CHARGING_BELOW_V;
    if (parked) {
      const p = socFromOcvChecked(r.volts, chem, r.tempC, r.tempValid !== false);
      if (p == null) {
        tempRefused = true;
      } else {
        const h = hoursSinceStop(a.stopS, r.epochS);
        // E52: the value is the median 12-hour voltage (the reading less the typical settling still to come), on the
        // correction's own clock: the hours since the newest engine sighting before the reading (a.earliestStopS, the
        // earliest the engine can have stopped). A hole, a crank, a park start or an incomplete crank table only move
        // the bound's stop (a.stopS) later; the correction stays counted from the sighting, so it is smaller, never
        // larger. No sighting, or an unknown stop: no correction, the reading against the bound's range as before E52.
        // ⚠️ ONLY A QUIET READING IS CORRECTED (review 2026-12-05, round 2). The knots are the fall of readings taken at
        // |I| < REST.currentThresholdA. A reading under a parked load of 0.5-1.0 A already reads low, so correcting it
        // takes it further from the truth. Refusing it instead (round 1) lost the soc_low and soc_critical that such a
        // draining load raises. So it keeps the pre-E52 figure, word for word.
        // ⚠️ AND ONLY AFTER SETTLING_QUIET_S OF QUIET BEFORE IT (round 3). The knots' readings are 10-minute load-free
        // medians, and a quiet reading seconds after a wake-up still reads 80-130 mV low. a.quietSinceS is where the run
        // of quiet rows and frames that ends at the reading begins (quietSinceForReading); unknown: no correction.
        const hCorr = hoursSinceStop(a.earliestStopS, r.epochS);
        const quiet = Math.abs(r.amps) < REST.currentThresholdA
          && finite(a.quietSinceS) && a.quietSinceS <= r.epochS && r.epochS - a.quietSinceS >= SETTLING_QUIET_S;
        const { q, corrV } = voltsFigureApplied({
          volts: r.volts, tempC: r.tempC as number, h: h ?? SETTLING_MIN_H, chem,
          voltsCalibrated: voltsCalibratedAt(cal, r.epochS), domain: domainFor(a, chem, r.tempC), showWide: true,
          settlingCorrected: h != null && hCorr != null && quiet, hCorr,
        });
        const corrMv = Math.round(corrV * 1000);
        const when = h == null ? 'engine-off time unknown (taken as 65 min)' : `${h < 1 ? h.toFixed(1) : Math.round(h)}h after engine off`;
        const label = `estimate, ${corrMv > 0 ? 'corrected for settling' : 'reads high'} · ${when}${age >= 15 * 60 ? `, ${chargeAgoText(age)}` : ''}`;
        // "Reaches past the largest fall seen": the settling bound (B1.5's knots) is above every fall from h to 12 h in
        // all 49 in-car rests E52 scored (580 rest-hours, three batteries; the largest is 264 mV at 65 min, 84 % of the
        // bound). Those rests are production logs and are not in the repo. In the repo, the derivations backtest's E52
        // block checks the same on 733a's 10 committed rests.
        const detail = corrMv > 0
          ? `Estimated from ${r.volts.toFixed(2)} V while parked, less ${corrMv} mV: how much further a resting voltage typically falls by 12 hours after a drive (the median of 47 rests in two cars).${clocksNote(h, hCorr)} The range still reaches past the largest fall seen, and a measured value replaces this after a 12-hour rest.`
          : `Estimated from ${r.volts.toFixed(2)} V while parked. A resting voltage reads high for hours after a drive; the range includes that, and a measured value replaces it after a 12-hour rest.`;
        if (q.tier !== 'withheld' && q.value != null) return { pct: pctOf(q.value), kind: 'voltage', label, detail, q, ...extra() };
        // Withheld: kind 'none' and pct null (a withheld figure is always 'none' here), with the voltage tier's label
        // and why. ⚠️ E40 (Chris, 2026-11-11: "Why is it being withheld now? It should always be showing the latest
        // SOC"): one withheld for width alone keeps its number for display only (q.wideRangeFigure, E12's rule), and
        // the screens show it with its age (its range one tap away since E59); its tier stays Withheld, so no alert or
        // order reads it. (Its tier sentence says "Worse than Rough: <reason>", so the detail does not say it
        // twice.)
        withheldVoltage = { pct: null, kind: 'none', label, detail: q.wideRangeFigure ? detail : `${detail} Not shown: ${q.reason}.`, q, ...extra() };
      }
    }
  }

  // 4. The last settled rest, as a single observation.
  /** A rest's figure: shown (a tier), wide (withheld for width, its number kept for display), or why it has none. */
  const restFigure = (x: ChargeRestArg, c: Chemistry): { shown?: QualifiedChargeFigure; wide?: QualifiedChargeFigure; tempRefused?: true; refused?: Qualified } => {
    const p = socFromOcvChecked(x.volts, c, x.tempC, x.tempValid !== false);
    if (p == null) return { tempRefused: true };
    const h = finite(x.restedS) ? x.restedS / 3600 : null;
    // E52: a rest read before 12 h is settling-corrected like the voltage tier, ONLY with sinceEarliestStopS: a raw reading in a
    // rest whose start the log saw, on the clock of the newest engine row before it (ChargeRestArg.sinceEarliestStopS). A
    // board's 65-minute prediction is already the extrapolated 12-hour voltage, and quiet seconds or a log that began
    // mid-rest only bound the time since the stop from below: none of them is corrected (review 2026-12-05).
    const { q, corrV } = voltsFigureApplied({
      volts: x.volts, tempC: x.tempC as number, h, chem: c, voltsCalibrated: voltsCalibratedAt(cal, a.nowS - x.ageS),
      extraCaps: ['single-observation'], domain: domainFor(a, c, x.tempC), showWide: true, settlingCorrected: true,
      hCorr: finite(x.sinceEarliestStopS) ? x.sinceEarliestStopS / 3600 : null,
    });
    const corrMv = Math.round(corrV * 1000);
    const label = `last rest, ${chargeAgoText(Math.max(0, x.ageS))}${x.drivenSince ? ' · has been driven since' : ''}`;
    const apart = finite(x.sinceEarliestStopS) && finite(x.restedS) && x.sinceEarliestStopS - x.restedS >= CLOCKS_APART_S;
    const [into, sinceSeen] = finite(x.restedS) && finite(x.sinceEarliestStopS) && apart
      ? twoDurationsText(x.restedS, x.sinceEarliestStopS) : [finite(x.restedS) ? durationText(x.restedS) : '', ''];
    const corrFrom = apart ? `; the engine was last seen running ${sinceSeen} before it, and counted from then,` : ', so';
    const detail = `The last time the battery was measured at rest. It has been used since, so treat it as a starting point.${corrMv > 0
      ? ` It was read ${into} into that rest${corrFrom} the ${corrMv} mV it would typically still have fallen by 12 hours is taken off.` : ''}`;
    if (q.tier !== 'withheld' && q.value != null) return { shown: { pct: pctOf(q.value), kind: 'last-rest', label, detail, q, ...extra() } };
    // E40: withheld for width alone - its number for display only (q.wideRangeFigure), with its age in the label. Kind
    // 'none' and pct null as every withheld figure (the screens print the label beside the number; the range is one
    // tap away since E59).
    if (q.wideRangeFigure) return { wide: { pct: null, kind: 'none', label, detail, q, ...extra() } };
    return { refused: q };
  };
  const o = a.lastRest;
  // B5.5 (review round 6): an excluded rest skips the temperature check, so a rest that is ALSO at a temperature nobody
  // measured (733a's ground-test rests, all at the frozen 19.6 °C) names both causes and keeps the D6 remedy: the
  // window closes, the stuck sensor does not. Its qualifier, for the fallback below and for E40's Details line.
  const excludedTempAlso = !!o && (o.tempValid === false || !finite(o.tempC));
  const excludedQ = (why: string) => withheldCharge(`the last rest is ${why}${excludedTempAlso ? ', and the temperature was not measured' : ''}`,
    excludedTempAlso ? ['fault-in-window', 'temperature-invalid'] : ['fault-in-window']);
  let wideRest: QualifiedChargeFigure | null = null;
  let widePrior: QualifiedChargeFigure | null = null;
  if (chem != null && o) {
    // E40: why the newest rest gives no number (its own refusal), when it gives none for a reason an older rest
    // need not share: a data-quality window, a temperature nobody measured, or a qualifier that withholds it outright.
    let noNumber: { why: string; q: Qualified } | null = null;
    if (o.excluded) {
      restExcluded = o.excluded;
      noNumber = { why: `it is ${o.excluded}${excludedTempAlso ? ', and its temperature was not a measurement' : ''}`, q: excludedQ(o.excluded) };
    } else if (finite(o.volts) && o.volts >= MIN_REST_V) {
      const f = restFigure(o, chem);
      if (f.shown) return f.shown;
      if (f.tempRefused) {
        tempRefused = true;
        noNumber = { why: 'its temperature was not a measurement', q: withheldCharge('the temperature was not measured', ['temperature-invalid']) };
      } else if (f.wide) wideRest = f.wide;
      else if (f.refused) noNumber = { why: f.refused.reason || 'it is withheld', q: f.refused };
    }
    // ⚠️ E40: A NEWEST REST WITH NO NUMBER DOES NOT BLANK THE GAUGE WHEN AN OLDER ONE HAS ONE (Chris, 2026-11-11).
    // On 11-11 at 01:30Z Luke v2.2's newest settled rest lay under INTERLEAVED rows (retracted later that night) and
    // both screens read "—", with the board's 65-minute reading of 11-06 in hand; 733a's newest rest, in a ground
    // test at a frozen temperature, read "—" beside its 10-16 12-hour reading. The older rest is quoted with its OWN
    // age and tier, and Details says why the newer one gives none. Never for a newest rest below a resting voltage
    // (MIN_REST_V: a load, or a flat battery an older figure would hide), never ahead of a count or a parked reading
    // with a tier, and never on the alert path.
    if (noNumber && o.prior && finite(o.prior.volts) && o.prior.volts >= MIN_REST_V) {
      const p = restFigure(o.prior, chem);
      const newer = { newerRest: `A newer rest, ${chargeAgoText(Math.max(0, o.ageS))}, gives no number: ${noNumber.why}.`, newerRestUnlocks: noNumber.q.unlocks };
      if (p.shown) return { ...p.shown, ...newer };
      if (p.wide) widePrior = { ...p.wide, ...newer };
    }
  }

  // E40 (E12's rule): a figure past the Rough bar that HAS a number is shown (its range one tap away, E59) before any
  // figure that has none - the newest first: the parked reading, the last rest, then an older rest.
  if (withheldVoltage?.q.wideRangeFigure) return withheldVoltage;
  if (wideRest) return wideRest;
  if (widePrior) return widePrior;
  if (withheldVoltage) return withheldVoltage;
  // The count's own refusal when there is one (its caps say temperature-invalid, and any fault): the D6 caption either way.
  if (tempRefused) return { pct: null, kind: 'none', label: D6_LABEL, detail: D6_DETAIL, q: withheldCount ?? withheldCharge('the temperature was not measured', ['temperature-invalid']), ...extra() };
  // B5.5 (NEW-1): the resting card's wording, never a number from the excluded rest.
  if (restExcluded && o) {
    // B5.5 (review round 6): both causes when the excluded rest is also at a temperature nobody measured (excludedQ).
    // Wording only; still withheld.
    return {
      pct: null, kind: 'none', label: `last rest withheld, ${chargeAgoText(Math.max(0, o.ageS))}`,
      // The window itself is named once, by the qualifier's reason (the gauge's "No number: ..." line).
      detail: 'The last time the battery was measured at rest, but a data-quality window excludes that reading, so no charge is computed from it.',
      q: excludedQ(restExcluded), ...extra(),
    };
  }
  if (withheldCount) {
    return {
      pct: null, kind: 'none', label: `not computed (${withheldCount.reason})`,
      detail: withheldCount.reason === GAP_UNCHECKED_REASON
        ? 'The count rests on time the phone did not watch; it is shown once this connection has synced the log of that time and found no drive, charge or crank in it.'
        : 'The count is too uncertain to show a number; a 12-hour rest re-anchors it.',
      q: withheldCount, ...extra(),
    };
  }
  // E45 (b): a replaced battery with nothing of its own yet says so, rather than "not measured" (the removed battery's
  // rests and counts were left out by shownCharge.chargeFigureArgs / fleetCharge, never quoted for this one).
  if (a.batteryFromS != null && Number.isFinite(a.batteryFromS) && !a.lastRest && chem != null) {
    return {
      pct: null, kind: 'none', label: 'no rest reading since this battery was installed',
      detail: 'Readings from before the battery was replaced belong to the old battery. The first rest of the new one gives its charge.',
      q: withheldCharge('no rest reading since this battery was installed'), ...extra(),
    };
  }
  return {
    pct: null, kind: 'none', label: 'not measured', detail: 'Needs the battery parked and quiet to measure',
    q: withheldCharge(chem == null ? 'the battery chemistry is not one the app knows' : 'nothing measured yet'), ...extra(),
  };
}

/* ------------------------------------------------------------------ *
 * The inputs the app builds for chargeFigure (fleetCharge, the screens, the replay)
 * ------------------------------------------------------------------ */

/** What the app hands chargeFigure beyond the state and the readings (VehicleSummary.chargeInputs). */
export interface ChargeInputs {
  /** engineStopFromLog over the fleet's log, at its newest row; stopForReading turns it into chargeFigure's stopS. */
  stop: EngineStop;
  /** boardCountFromEstimator over the newest RawState read, or null (no 0.34.0+ read with an anchor byte). */
  board: BoardCountInput | null;
  /** chargeCalFromSnapshots over the board's Config snapshots. */
  cal: ChargeCal | null;
}

/** When the engine last stopped, as far as a log shows it, and the end of that log. */
export interface EngineStop {
  /** The LATEST the engine can have stopped, epoch s; null when the log has no row at or before asOfS. */
  stopS: number | null;
  /** The newest log row the verdict rests on, epoch s (null: no log). */
  asOfS: number | null;
  /**
   * E52: the EARLIEST the engine can have stopped, epoch s: the newest log row at or above CHARGING_VOLTS. The engine
   * or a charger was on then, so it stopped at or after it, whatever a hole, a crank or a park start says. Null when
   * the log has no such row. Absent (a summary cached before E52): null. Only the settling correction reads it
   * (settlingCorrectionV): counted from here the correction is the smallest the evidence allows.
   */
  earliestS?: number | null;
  /**
   * E52 (review round 3): where the run of quiet rows that ends at the log's newest row begins, epoch s: rows with a
   * current under REST.currentThresholdA and below CHARGING_VOLTS, no hole longer than QUIET_RUN_GAP_S between them
   * (round 4: a longer hole is a stretch nobody saw). Its first row is the first one after the last load, engine row or
   * hole (or the log's first row). Null when the newest row is not quiet or its current is unknown. Absent (a summary
   * cached before round 3): null. Only the voltage tier's settling correction reads it (quietSinceForReading,
   * SETTLING_QUIET_S).
   */
  quietSinceS?: number | null;
}

/**
 * When the engine last stopped, from a log ending at or before `atS` (plan B3.2 SOC-8: the log's last row at
 * 13.2 V or above). Always the LATEST stop the log allows, which gives the WIDER settling term:
 *  - the newest row at or above CHARGING_VOLTS (the engine's or a charger's rail);
 *  - a crank (an engine start whose run the log may not show, e.g. a dead alternator);
 *  - the far end of any hole longer than LOG_GAP_S (a drive could hide in it);
 *  - the log's first row when none of these exists (the engine stopped at or before it).
 * Optional `parkStartS` (RawState: read_at - park_seconds of an open park) is one more candidate.
 * E52: `earliestS` is the newest row at or above CHARGING_VOLTS alone (EngineStop.earliestS), and `quietSinceS` the
 * start of the quiet run ending at the newest row (EngineStop.quietSinceS; rows without `amps` are not quiet).
 */
export function engineStopFromLog(
  rows: readonly { epoch_s: number; volts: number | null; amps?: number | null }[], atS: number,
  opts: { crankEpochs?: readonly (number | null | undefined)[]; parkStartS?: number | null } = {},
): EngineStop {
  const r = rows.filter((x) => x.epoch_s <= atS).sort((a, b) => a.epoch_s - b.epoch_s);
  if (!r.length) return { stopS: null, asOfS: null, earliestS: null, quietSinceS: null };
  let stop = r[0].epoch_s;
  let earliestS: number | null = null;
  for (let k = 0; k < r.length; k++) {
    if (finite(r[k].volts) && (r[k].volts as number) >= CHARGING_VOLTS) {
      stop = Math.max(stop, r[k].epoch_s);
      earliestS = earliestS == null ? r[k].epoch_s : Math.max(earliestS, r[k].epoch_s);
    }
    if (k > 0 && r[k].epoch_s - r[k - 1].epoch_s > LOG_GAP_S) stop = Math.max(stop, r[k].epoch_s);
  }
  const asOfS = r[r.length - 1].epoch_s;
  for (const t of opts.crankEpochs ?? []) if (finite(t) && t <= asOfS) stop = Math.max(stop, t);
  if (finite(opts.parkStartS) && opts.parkStartS <= asOfS) stop = Math.max(stop, opts.parkStartS);
  return { stopS: stop, asOfS, earliestS, quietSinceS: quietRunStart(r) };
}

/** A log row or live frame that is quiet: a known current under REST.currentThresholdA, below the engine's rail. */
function quietRow(volts: number | null | undefined, amps: number | null | undefined): boolean {
  return finite(amps) && Math.abs(amps) < REST.currentThresholdA && !(finite(volts) && volts >= CHARGING_VOLTS);
}

/** EngineStop.quietSinceS over rows sorted oldest first. */
function quietRunStart(r: readonly { epoch_s: number; volts: number | null; amps?: number | null }[]): number | null {
  let k = r.length - 1;
  if (k < 0 || !quietRow(r[k].volts, r[k].amps)) return null;
  while (k > 0 && quietRow(r[k - 1].volts, r[k - 1].amps) && r[k].epoch_s - r[k - 1].epoch_s <= QUIET_RUN_GAP_S) k--;
  return r[k].epoch_s;
}

/**
 * What the phone saw of the engine while connected (store.ts liveEngineStop): frames cover [sinceS, now]
 * without a gap longer than a minute, and the newest one showing the engine (ENGINE_RUNNING, CHARGING or
 * 13.2 V and above) was at lastEngineS.
 */
export interface LiveEngineWatch {
  sinceS: number;
  lastEngineS: number | null;
  /**
   * E52 (review round 3): the first frame of the run of quiet frames (state/liveEngine.ts quietFrame) that ends at the
   * newest one, in this unbroken watch; null when the newest frame is not quiet. Absent: unknown (no correction).
   */
  quietSinceS?: number | null;
  /**
   * E52 (review round 4): true when every frame of this watch has been quiet, so the run began at or before the watch did.
   * Frames are stamped in whole seconds, so quietSinceS equal to sinceS cannot say it: a load in the watch's first frame
   * and a quiet frame in the same second give the same stamps. Absent or false: the frames saw a load (or cannot say).
   */
  quietWholeWatch?: boolean | null;
  /** E52 (review round 4): the newest frame, epoch s. Absent: unknown (the frames vouch for no quiet). */
  lastFrameS?: number | null;
}

/**
 * The stop to quote for a reading taken at `readingEpochS` - or null (the 65-minute bound) when nothing
 * covers the time between the log's end and the reading: a drive in that stretch would make the reading
 * read high with nobody knowing. The live frames cover it only when they begin no later than
 * LIVE_WATCH_LOG_SLACK_S after the log ends; their own engine sightings are then candidates too.
 *
 * ⚠️ NOT LOG_GAP_S (review round 2). With 20 minutes of slack, a disconnect, a drive of under 20 minutes
 * and a reconnect before the fleet refreshed left the drive in neither the log nor the frames, and the
 * reading was quoted against the older stop (a narrower settling term). The log is 60 s rows and the
 * fleet is rebuilt after every sync (store.ts, every 120 s), so once this connection has synced its log
 * reaches the frames; until then the stop is unknown and the 65-minute bound applies.
 */
export function stopForReading(stop: EngineStop | null | undefined, readingEpochS: number, live?: LiveEngineWatch | null): number | null {
  if (!stop || !finite(stop.stopS) || !finite(stop.asOfS)) return null;
  let coveredTo = stop.asOfS;
  let s = stop.stopS;
  if (live && finite(live.sinceS) && live.sinceS <= stop.asOfS + LIVE_WATCH_LOG_SLACK_S) {
    coveredTo = Math.max(coveredTo, readingEpochS);
    if (finite(live.lastEngineS)) s = Math.max(s, live.lastEngineS);
  }
  if (!finite(readingEpochS) || readingEpochS - coveredTo > LOG_GAP_S) return null;
  return Math.min(s, readingEpochS);
}

/**
 * E52: the EARLIEST the engine can have stopped before a reading at `readingEpochS` (chargeFigure's earliestStopS,
 * the settling correction's clock), or null for no correction:
 * - null whenever stopForReading is null (an unknown stop gets no correction);
 * - otherwise the newest engine sighting: the log's (EngineStop.earliestS) or, under stopForReading's own coverage
 *   rule, the live frames' (LiveEngineWatch.lastEngineS);
 * - never after stopForReading's stop.
 * A hole, a crank, a park start or an incomplete crank table can only make the true stop LATER than this, so a
 * correction counted from here is never more than the true typical settling (settlingCorrectionV).
 */
export function earliestStopForReading(stop: EngineStop | null | undefined, readingEpochS: number, live?: LiveEngineWatch | null): number | null {
  const latest = stopForReading(stop, readingEpochS, live);
  if (latest == null || !stop) return null;
  let e = finite(stop.earliestS) ? stop.earliestS : null;
  if (live && finite(live.sinceS) && finite(stop.asOfS) && live.sinceS <= stop.asOfS + LIVE_WATCH_LOG_SLACK_S && finite(live.lastEngineS)) {
    e = e == null ? live.lastEngineS : Math.max(e, live.lastEngineS);
  }
  return e == null ? null : Math.min(e, latest);
}

/**
 * E52 (review rounds 3 and 4): where the run of quiet the reading at `readingEpochS` ends begins (chargeFigure's
 * quietSinceS), or null (unknown: no settling correction for a parked reading). Only time the log or the frames saw
 * counts as quiet.
 * - The frames watched the reading when the watch began by it, its newest frame is no more than QUIET_FRAME_GAP_S
 *   before it (round 5), and, for a reading after the log, the watch began within LIVE_WATCH_LOG_SLACK_S of the log's
 *   end (stopForReading's rule).
 * - Not watched: the run of the log's newest row (EngineStop.quietSinceS) for a reading at that row, else null.
 * - Watched, and the newest frame not quiet, or its run begun after the reading: null.
 * - The frames saw a load or missed over QUIET_FRAME_GAP_S (quietWholeWatch not true): the run starts after it. Where the log reaches into that run, the
 *   later start of the two; a log that ends on a load inside it contradicts the frames, and gives null.
 * - Every frame quiet: the log's run carries on only where the frames overlap the log (the watch began at or before
 *   the log's end). A watch that began after it leaves a stretch between the two that neither saw, where a wake-up can
 *   hide (a reconnect, a frame gap), so the run counts from the watch's start (review round 4). A log that ends on a
 *   load inside the watch contradicts the frames: null.
 */
export function quietSinceForReading(stop: EngineStop | null | undefined, readingEpochS: number, live?: LiveEngineWatch | null): number | null {
  if (!stop || !finite(stop.asOfS) || !finite(readingEpochS)) return null;
  const logQ = finite(stop.quietSinceS) && stop.quietSinceS <= stop.asOfS ? stop.quietSinceS : null;
  const atLogEnd = readingEpochS === stop.asOfS;
  const watched = !!live && finite(live.sinceS) && live.sinceS <= readingEpochS
    && finite(live.lastFrameS) && live.lastFrameS >= live.sinceS && readingEpochS - live.lastFrameS <= QUIET_FRAME_GAP_S
    && (atLogEnd || (readingEpochS > stop.asOfS && live.sinceS <= stop.asOfS + LIVE_WATCH_LOG_SLACK_S));
  if (!watched) return atLogEnd ? logQ : null;
  const fq = finite(live.quietSinceS) && live.quietSinceS >= live.sinceS && live.quietSinceS <= readingEpochS ? live.quietSinceS : null;
  if (fq == null) return null;
  if (!(live.quietWholeWatch === true && fq === live.sinceS)) {
    if (stop.asOfS < fq) return fq;
    return logQ == null ? null : Math.max(fq, logQ);
  }
  if (live.sinceS > stop.asOfS) return live.sinceS;
  return logQ;
}

/**
 * The board count with a live count in place of the logged one, when the live one was read within
 * BOARD_SOC_READ_SLACK_S of the RawState (otherwise the logged one stands, with its "last count" age).
 */
export function withLiveBoardSoc(board: BoardCountInput | null | undefined, soc: number | null | undefined, nowS: number): BoardCountInput | null {
  if (!board) return null;
  if (!finite(soc) || Math.abs(nowS - board.atS) > BOARD_SOC_READ_SLACK_S) return board;
  return { ...board, soc, socAtS: nowS };
}

/** The estimator_state columns the board count reads (DB.EstimatorStateRow, or a fixture's row). */
export interface EstimatorForCount {
  read_at: number;
  anchor_byte?: number | null;
  flags?: number | null;
  firmware?: string | null;
  capacity_ah?: number | null;
  last_ocv_volts?: number | null;
  last_ocv_temp_c?: number | null;
  last_ocv_epoch?: number | null;
}

/**
 * The board count's input from the newest stored RawState read and the log (fleetCharge, the replay):
 * byte 1 and byte 2 decoded with the firmware (rawState.accuracyRawFields), the count from the log row
 * nearest the read (within BOARD_SOC_READ_SLACK_S), and the window [read_at - ageMax, read_at] from the
 * log (rows the caller marks excluded or at an invalid temperature carried as such). null when no read
 * carries an anchor byte. `anchorTempInvalid` is the caller's verdict on the anchor reading's temperature
 * (the board's TEMP_STUCK bit counts as invalid too).
 */
export function boardCountFromEstimator(a: {
  row: EstimatorForCount | null | undefined;
  firmware?: string | null;
  rows: readonly { epoch_s: number; volts: number | null; amps: number | null; temp_c: number | null; soc?: number | null; tempValid?: boolean; excluded?: boolean }[];
  shuntMicroOhm?: number | null;
  anchorTempInvalid?: (epochS: number, tempC: number | null) => boolean;
}): BoardCountInput | null {
  const row = a.row;
  if (!row || row.anchor_byte == null || !Number.isInteger(row.anchor_byte)) return null;
  const firmware = row.firmware ?? a.firmware ?? null;
  // A null flags column decodes as 0 only to read byte 1; statusBitsKnown: false then refuses the tier.
  const flags = row.flags ?? 0;
  const acc = accuracyRawFields(row.anchor_byte, flags, firmware);
  let soc: number | null = null;
  let socAtS: number | null = null;
  for (const r of a.rows) {
    if (!finite(r.soc) || Math.abs(r.epoch_s - row.read_at) > BOARD_SOC_READ_SLACK_S) continue;
    if (socAtS == null || Math.abs(r.epoch_s - row.read_at) < Math.abs(socAtS - row.read_at)) { soc = r.soc; socAtS = r.epoch_s; }
  }
  const ageMax = acc.anchorAgeMaxS;
  const window = finite(ageMax) ? countWindowFromLog(a.rows, row.read_at - ageMax, row.read_at, { shuntMicroOhm: a.shuntMicroOhm ?? null }) : null;
  const tC = row.last_ocv_temp_c ?? null;
  const stuck = (flags & RawFlag.TEMP_STUCK) !== 0
    || (finite(row.last_ocv_epoch) && row.last_ocv_epoch > 0 && a.anchorTempInvalid?.(row.last_ocv_epoch, tC) === true);
  return {
    firmware, soc, atS: row.read_at, socAtS, anchored: acc.anchored, anchorKind: acc.anchorKind, anchorAgeMaxS: ageMax,
    lastOcvVolts: row.last_ocv_volts ?? null, lastOcvTempC: tC, lastOcvTempStuck: stuck,
    capacityAh: row.capacity_ah ?? null, window, currentRefused: acc.currentRefused, ocvUnanchored: acc.ocvUnanchored,
    statusBitsKnown: row.flags != null,
    anchorVoltsCalibrated: false,
  };
}

/** A calibration snapshot (DB.DeviceCalibrationRow, 0/1 flags, or a fixture's, booleans). */
export interface CalSnapshot {
  read_at: number;
  calibrated_at?: number | null;
  volts_calibrated?: number | boolean | null;
  zeroed?: number | boolean | null;
  zero_temp_c?: number | null;
  shunt_micro_ohm?: number | null;
  /** Config byte 28 bit 4, firmware 0.34+: the stored zero was FORCED. NULL / absent = not reported (see snapshotZeroed). */
  zero_forced?: number | boolean | null;
}

const snapYes = (v: number | boolean | null | undefined) => v === true || v === 1;

/**
 * ⚠️ A FORCED ZERO IS NOT A ZERO (OPEN_WORK E38, ship-gate review 119-1). The ONE place a snapshot is read as "this
 * channel is zeroed": chargeCalFromSnapshots, zeroState, the export's per-row bands and the vehicle screen's fallback
 * all ask here.
 *
 * A snapshot reports a zero the app can credit only when it says zeroed AND does not say the zero was forced
 * (`zero_forced`: forced past the amplifier-offset band, forced with no usable board temperature, or the Developer Mode
 * bench override that checks nothing - Diagnostics' "Zero forced" row, tone bad: "it may hold real current"). A forced
 * zero is a stored number, not a measurement that the channel reads zero, so a band narrowed by it would be a
 * narrowing nothing supports. Luke's v2.2 board (1c8f5733cfae) has held a forced zero at 16 C since 2026-11-08 13:00
 * CST and reads about +125 mA while parked: the forced zero held real current.
 *
 * NULL / absent `zero_forced` is "not reported" (firmware before 0.34, a mirror row that lacks the column), never
 * "forced": the zero is judged as it was before the bit existed. Only an explicit 1 / true refuses it.
 */
export function snapshotZeroed(r: Pick<CalSnapshot, 'zeroed' | 'zero_forced'> | null | undefined): boolean {
  return r != null && snapYes(r.zeroed) && !snapYes(r.zero_forced);
}

/** A snapshot that reports a zero the board itself says was forced: the case snapshotZeroed refuses (zeroed, forced). */
export function snapshotZeroForced(r: Pick<CalSnapshot, 'zeroed' | 'zero_forced'> | null | undefined): boolean {
  return r != null && snapYes(r.zeroed) && snapYes(r.zero_forced);
}

/**
 * The same rule on the LIVE Config (DeviceConfig: zeroed, zeroForced - NULL / absent = not reported, never forced), for a
 * screen that holds the board's answer while connected (Diagnostics): zeroed and not forced.
 */
export function configZeroed(c: { zeroed?: boolean | null; zeroForced?: boolean | null } | null | undefined): boolean {
  return c != null && c.zeroed === true && c.zeroForced !== true;
}

/** The live Config reports a zero the board says was forced: the case configZeroed refuses. */
export function configZeroForced(c: { zeroed?: boolean | null; zeroForced?: boolean | null } | null | undefined): boolean {
  return c != null && c.zeroed === true && c.zeroForced === true;
}

/**
 * The board's calibration from its Config snapshots, as chargeFigure's cal (fleetCharge, the screens, the
 * replay): the newest snapshot's zero, zero temperature and voltage calibration, the newest shunt any
 * snapshot reported, voltsCalibratedAtS (built as zeroedAtS is, from the volts_calibrated run), and zeroedAtS - the LATEST the zero can have taken effect: the first read of the
 * newest unbroken run of zeroed snapshots at the same zero temperature, or calibrated_at when that is later. Nothing else (itc, shunt
 * verified, self-current) is passed: absent counts as not done, the wider band.
 *
 * ⚠️ "ZEROED" HERE IS snapshotZeroed: zeroed AND NOT FORCED. A run whose newest snapshot is a forced zero is unzeroed
 * (zeroed false, zeroedAtS null), and a forced snapshot ends a run: a real zero after a forced one is zeroed from the
 * real zero's own first read (or its calibrated_at), never from the forced zero's. A real zero followed by a forced
 * one is unzeroed again - the board's current zero is the forced one.
 */
export function chargeCalFromSnapshots(snaps: readonly CalSnapshot[], deviceId: string | null): ChargeCal {
  const yes = (v: number | boolean | null | undefined) => v === true || v === 1;
  const s = [...snaps].sort((x, y) => x.read_at - y.read_at);
  const newest = s[s.length - 1];
  const shunt = [...s].reverse().find((r) => finite(r.shunt_micro_ohm))?.shunt_micro_ohm ?? null;
  const zeroed = snapshotZeroed(newest);
  const voltsCalibrated = yes(newest?.volts_calibrated);
  // The same rule for the voltage calibration: the first read of the newest unbroken run of calibrated
  // snapshots, or calibrated_at when that is later (a reading before it is banded as uncalibrated).
  let voltsCalibratedAtS: number | null = null;
  if (voltsCalibrated) {
    let k = s.length - 1;
    while (k > 0 && yes(s[k - 1].volts_calibrated)) k--;
    voltsCalibratedAtS = s[k].read_at;
    if (finite(newest.calibrated_at) && newest.calibrated_at <= newest.read_at) voltsCalibratedAtS = Math.max(voltsCalibratedAtS, newest.calibrated_at);
  }
  let zeroedAtS: number | null = null;
  if (zeroed) {
    let k = s.length - 1;
    // A re-zero (a different zero temperature) starts a new run: the older zero is not this one. So does a forced
    // zero (snapshotZeroed): the real zero after it began when ITS first read says, not the forced one's.
    while (k > 0 && snapshotZeroed(s[k - 1]) && (s[k - 1].zero_temp_c ?? null) === (newest.zero_temp_c ?? null)) k--;
    zeroedAtS = s[k].read_at;
    if (finite(newest.calibrated_at) && newest.calibrated_at <= newest.read_at) zeroedAtS = Math.max(zeroedAtS, newest.calibrated_at);
  }
  // A forced zero is unzeroed (zeroed false, no zeroedAtS) but a different thing to SAY: it was zeroed, with the force
  // option. Carried only when it is so, with when it can have taken effect (the run's first read, as for a real zero).
  let forced: { zeroForced: true; zeroForcedAtS: number | null } | null = null;
  if (snapshotZeroForced(newest)) {
    let k = s.length - 1;
    while (k > 0 && snapshotZeroForced(s[k - 1]) && (s[k - 1].zero_temp_c ?? null) === (newest.zero_temp_c ?? null)) k--;
    let at: number = s[k].read_at;
    if (finite(newest.calibrated_at) && newest.calibrated_at <= newest.read_at) at = Math.max(at, newest.calibrated_at);
    forced = { zeroForced: true, zeroForcedAtS: at };
  }
  return {
    deviceId, shuntMicroOhm: shunt, zeroed, zeroTempC: newest?.zero_temp_c ?? null, voltsCalibrated,
    zeroedAtS, voltsCalibratedAtS, ...(forced ?? {}),
  };
}
