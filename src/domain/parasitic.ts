/**
 * What the car draws while it is switched off, and whether that is a fault.
 *
 * ⚠️ NOT SHOWN OR ALERTED ON SINCE E52 (OPEN_WORK.md, Chris 2026-12-05: "The idle current draw should also be
 * removed since we cannot measure that effectively"), because the parked current cannot be measured: the current
 * channel's zero offset (±20 µV, ±200 mA through the 100 µΩ shunt) is as large as a parked car's 10-50 mA, no board in
 * a car has been zeroed with the cable off the busbar, and the drift differs per board. No screen, view model, export
 * column or alert calls parkedDraw / parkedDrawFromRead / parkReadFor any more; this file is kept, pure and tested.
 * TO RE-ENABLE: a board first needs a cable-off zero plus an offset-vs-temperature calibration, and the alert's ratchet
 * entries were retired (__tests__/guardRatchet.test.ts, alerts.parasiticRetiredE52) - restoring it is a new decision,
 * not an edit. fmtMilliamps and the re-exported thresholds are still used elsewhere (fmtMilliamps by every current
 * band; PARASITIC_ELEVATED_A is provenance.ts UNOBSERVED_GAP_DRAW_A, the charge count's unobserved-gap term).
 *
 * Chris, 2026-09-27: "if we're pulling 200 milliamps for a long duration of
 * time while the battery is just discharging, that should raise some concerns,
 * because we should be much lower than that."
 *
 * ⚠️ ONE DEFINITION: parkedDraw (B3.4, plan TEM-5, decision D31). There used
 * to be four parked-draw figures from three sources - the board accumulator
 * banded with no temperature term once zeroed, one instantaneous telemetry
 * value (LiveCard), the alert on that same instant using Math.abs so a
 * charging offset read as drain, and the trip screen's median of 0.1 A log
 * amps. Now there is one: the board's full-rate park accumulator, signed,
 * judged against the current channel's offset band at the park's own
 * temperatures (bands.ts currentOffsetBandA, plan 4.5).
 *
 * ⚠️ THE MEASUREMENT COMES OFF THE BOARD, NEVER OUT OF THE SAMPLE LOG. The
 * stored series quantises current at 0.1 A (LogSample int16 deci-amps), so the
 * entire interesting range - a healthy 25 mA, a suspicious 100 mA, a bad
 * 300 mA - lives inside the first three counts. The board integrates in double
 * at loop rate; that accumulator is the only place this number exists at all.
 *
 * ⚠️ AND NO VERDICT WHILE THE BAND STRADDLES A LINE. On the unzeroed 733a the
 * band is 0.40-0.80 A (the hot parks reach 0.80 A), so every park there is
 * 'inconclusive' - which is the truth: its offset follows board temperature at about 11 mA/°C, and the same
 * channel read +0.19 to +0.27 A on cool nights and -0.05 to -0.16 A on hot
 * evenings (docs/DATA_REVIEW_2026-10-20.md, coulomb-2).
 */
// ⚠️ THIS RE-EXPORT MUST STAY THE FIRST IMPORT: see parasiticThresholds.ts.
export { PARASITIC_CONCERN_A, PARASITIC_ELEVATED_A, PARASITIC_NORMAL_A } from './parasiticThresholds';
import { PARASITIC_CONCERN_A, PARASITIC_ELEVATED_A, PARASITIC_NORMAL_A } from './parasiticThresholds';
import { currentOffsetBandA, FORCED_ZERO_HEAD, type OffsetCal } from './bands';
import type { Cap } from './qualifier';
import { coveringAnnotations, type DqAnnotation, type DqKind } from './dataQuality';
import { frozenRuns } from './frozenTemp';

/**
 * @deprecated B3.4. A single fixed figure for the unzeroed offset. Every
 * caption and verdict now takes its number from bands.ts currentOffsetBandA,
 * which scales with the shunt and the temperature (and is 0.40-0.80 A on the
 * unzeroed 733a, not 0.2). Kept, unchanged and ratchet-pinned, only for
 * history.ts's charge-history drift band until B4.2 moves it onto the band.
 */
export const CURRENT_OFFSET_WORST_CASE_A = 0.200;

/** Modules keep talking after key-off; below this a mean means nothing. */
export const MIN_QUIESCENT_S = 1800;

/**
 * Over this fraction of the park with no valid board temperature, the whole
 * park takes the band's invalid-temperature formula (|ΔT| = 35 °C), not the
 * time-weighted mean of the readings it does have (plan B3.4 step 4).
 * Ratchet-pinned; higher is looser.
 */
export const PARK_TEMP_INVALID_FRACTION = 0.5;
/**
 * A temperature row stands for at most this long either side of itself: half
 * the log's hole threshold (LOG_GAP_S, 1200 s, restReadings.ts). Time further
 * than this from any row - a hole in the log - has no temperature and counts
 * as invalid. Ratchet-pinned; higher is looser.
 */
export const PARK_TEMP_ROW_REACH_S = 600;

export type ParasiticBand = 'normal' | 'elevated' | 'high';

/* ------------------------------------------------------------------ *
 * parkedDraw: the one definition
 * ------------------------------------------------------------------ */

/**
 * One logged row's temperature, on the samples' (board) clock. LogPoint fits.
 * `volts` is optional and only lets frozenRuns apply its engine rule; without
 * it a park's rows are judged by the parked rule alone (the engine is off).
 */
export interface ParkTempRow { epoch_s: number; temp_c: number | null; volts?: number | null }

export interface ParkedDrawInput {
  /**
   * RawState park_rest_as: amp-seconds during quiescent passes only,
   * negative = out of the battery. Null pre-0.21.0. Rectified (discharge
   * passes only) before 0.28, signed net from 0.28 - see parkRestIsNet.
   */
  parkRestAs: number | null;
  /** Seconds counted into parkRestAs. */
  parkRestSeconds: number | null;
  /**
   * RawState byte 2 bit 1 (PARK_REST_IS_NET): true when the board integrates
   * the quiescent current with both signs (firmware 0.28+). false, null or
   * absent: the older RECTIFIED accumulator.
   *
   * ⚠️ A RECTIFIED MEAN IS AN UPPER BOUND AND CAN NEVER BE BANDED 'high'.
   * Zero-mean sensor noise adds only on the discharge side, so it inflates the
   * figure - about 30 mA at the measured 81 mA noise. It can still clear a car
   * (an upper bound under the normal line means the real draw is lower), but
   * it cannot convict one. Unknown is treated as rectified: the direction that
   * refuses to accuse.
   */
  parkRestIsNet?: boolean | null;
  /**
   * The board's calibration, for the offset band: zeroed, zeroTempC,
   * itcCountsPerC, shuntMicroOhm, deviceId. null = nothing known: unzeroed,
   * 100 µΩ assumed, outside the fit - the widest band.
   */
  cal: OffsetCal | null;
  /**
   * The park's span on the samples' clock, for the annotation check and the
   * temperature weighting. null = not known: then any live current-purpose
   * annotation on the device excludes it (the park cannot be shown clear of
   * it), and the temperature is unknown unless rows are given.
   */
  park?: { fromS: number; toS: number } | null;
  /** The logged temperatures over the park (the board's own, engine-bay air). */
  parkTempRows?: readonly ParkTempRow[] | null;
  /** The device's data-quality annotations (plan 4.2). */
  annotations?: readonly DqAnnotation[] | null;
  /**
   * Config.calibratedAt (bytes 24-27): when the board's CURRENT calibration
   * was taken, board epoch seconds (the samples' clock). Firmware 0.34+ (B3.6)
   * stamps it on every zero, `cal shunt`, `cal itc` and `cal volts`. 0, null
   * or absent = not known (older firmware, or a calibration taken before the
   * clock was synced): then only the CALIBRATION_CHANGE annotations can place
   * it.
   *
   * ⚠️ A PARK THAT BEGAN BEFORE THE CURRENT CALIBRATION IS NEVER JUDGED
   * (B3.4 review). The board's park accumulator is not reset by `zero`
   * (Soc.h startPark() runs only on a new park), and the P3 procedure zeroes
   * a car that has been parked for an hour: that park's mean then mixes the
   * old offset with the new zero, and the post-zero band says nothing about
   * it. `cal` is taken to be the board's calibration NOW, so a park measured
   * wholly under an older calibration is refused too.
   */
  calibratedAt?: number | null;
  /** For "flat in N days" only; the verdict never depends on it. */
  ratedAh: number | null;
}

export type ParkedDrawKind = 'unavailable' | 'settling' | 'excluded' | 'inconclusive' | 'assessed';

export interface ParkedDraw {
  kind: ParkedDrawKind;
  /**
   * Mean parked current, SIGNED: positive = out of the battery (a draw),
   * negative = into it. Never Math.abs. null unless 'inconclusive' or
   * 'assessed' - no figure over an unsettled or annotated park.
   */
  drawA: number | null;
  /** The offset band's half-width U over this park, amps; null when drawA is. */
  bandA: number | null;
  /** Only when 'assessed'. */
  band?: ParasiticBand;
  /** Only when 'assessed' with a positive draw and a rated Ah. */
  daysToFlat?: number | null;
  detail: string;
  /** The accumulator is the signed net integral (0.28+). */
  net: boolean;
  /** The draw reads INTO the battery. */
  charging: boolean;
  /** Seconds of quiescent passes counted (parkRestSeconds), when known. */
  quiescentS: number | null;
  /** The band's caps (unzeroed-current, unverified-shunt, temperature-invalid, ...). */
  caps: Cap[];
  /** Fraction of the park with no valid temperature; null when not computed. */
  tempInvalidFraction: number | null;
  /** The annotation kinds that excluded the park ('excluded' only). */
  excludedBy: DqKind[];
}

/** The caveat every verdict on a rectified (pre-0.28) mean carries. */
const RECTIFIED_NOTE =
  'This is an upper bound: this firmware counts only discharge passes, so sensor noise inflates it (~30 mA at the measured 81 mA noise). Firmware 0.28 reports the true net mean.';

const EXCLUDED_LABEL: Partial<Record<DqKind, string>> = {
  GROUND_TEST: 'a ground-wiring test (a separate measurement setup)',
  INSTALL_CHANGE: 'an installation change',
  RAIL: 'the current channel at its rail',
  BOOT_BURST: 'the minutes after a board fault restart',
  INTERLEAVED: 'interleaved log streams',
  BENCH: 'a bench session with no battery',
  CLOCK_UNRELIABLE: 'a stretch where the log\'s clock is not trustworthy',
};

const finite = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);

/** The calibration fields that do not touch the current channel (detectCalibrationChange). */
const VOLTAGE_ONLY_FIELDS: ReadonlySet<string> = new Set(['v_gain_ppm', 'v_offset_uv']);

/**
 * The device's live CALIBRATION_CHANGE points that may have moved the current
 * channel: every one except those whose params.changed lists only voltage
 * trims. Unknown params count as a current change (the refusing direction).
 */
function currentCalibrationChanges(anns: readonly DqAnnotation[], deviceId: string): DqAnnotation[] {
  return anns.filter((a) => {
    if (a.kind !== 'CALIBRATION_CHANGE' || a.device_id !== deviceId || a.retracted_at != null || !finite(a.from_s)) return false;
    const changed = a.params?.changed;
    return !(Array.isArray(changed) && changed.length > 0 && changed.every((f) => typeof f === 'string' && VOLTAGE_ONLY_FIELDS.has(f)));
  });
}

/** Device ids to check: the board's own, or every annotated device when it is unknown. */
function deviceIds(anns: readonly DqAnnotation[], deviceId: string | null | undefined): string[] {
  return deviceId != null ? [deviceId] : [...new Set(anns.map((a) => a.device_id))];
}

/**
 * The offset band over a park: the time-weighted mean of
 * currentOffsetBandA(cal, T(t)), because the accumulator is a time average.
 *
 * Each row stands for half the time to each neighbour, at most
 * PARK_TEMP_ROW_REACH_S either side; time no row reaches, and rows whose
 * temperature is missing or excluded for 'temperature' (TEMP_FROZEN,
 * TEMP_INVALID, ...), take the band's invalid-temperature formula, or the
 * widest valid row's band when that is wider. Over PARK_TEMP_INVALID_FRACTION
 * of the park invalid, the whole park takes the invalid formula, or the
 * time-weighted band when that is wider: missing data never narrows U.
 *
 * A row inside a frozen run of the log itself (frozenTemp.ts frozenRuns, plan
 * B1.6: the parked rule, one value for 3 h or longer, or the engine rule) is
 * not a measurement either, annotated or not, so a phone whose detectors have
 * not run yet does not band a park at a stuck sensor's value.
 */
export function parkOffsetBandA(
  cal: OffsetCal | null,
  park: { fromS: number; toS: number } | null | undefined,
  rows: readonly ParkTempRow[] | null | undefined,
  annotations: readonly DqAnnotation[] | null | undefined,
): { a: number; caps: Cap[]; invalidFraction: number } {
  const c: OffsetCal = cal ?? {};
  const invalid = currentOffsetBandA(c, null);
  const all = [...(rows ?? [])].filter((r) => finite(r.epoch_s)).sort((x, y) => x.epoch_s - y.epoch_s);
  const fromS = park && finite(park.fromS) ? park.fromS : all.length ? all[0].epoch_s : NaN;
  const toS = park && finite(park.toS) ? park.toS : all.length ? all[all.length - 1].epoch_s : NaN;
  const span = toS - fromS;
  if (!(span > 0) || !all.length) return { a: invalid.a, caps: invalid.caps, invalidFraction: 1 };

  const anns = annotations ?? [];
  const ids = deviceIds(anns, c.deviceId);
  // ⚠️ NEVER A STUCK SENSOR'S VALUE (B1.6 x B3.4 integration). The annotation
  // check sees a freeze only once the TEMP_FROZEN detector has run; the log's
  // own frozen runs see it from the rows. An open run covers every row after
  // its start (a single moved last row does not close it, frozenTemp.ts).
  const frozen = frozenRuns(all.map((r) => ({
    epoch_s: r.epoch_s, temp_c: r.temp_c, volts: finite(r.volts) ? r.volts : 0,
  })));
  const inFrozenRun = (t: number) => frozen.some((f) => t >= f.fromS && (f.open || t <= f.toS));
  const tempExcluded = (t: number) => inFrozenRun(t)
    || ids.some((id) => coveringAnnotations(anns, id, t, t, 'temperature').length > 0);

  let validS = 0;
  let weightedA = 0;
  let widestValidA = 0;
  const caps = new Set<Cap>();
  for (let i = 0; i < all.length; i++) {
    const t = all[i].epoch_s;
    const left = i > 0 ? Math.min((t - all[i - 1].epoch_s) / 2, PARK_TEMP_ROW_REACH_S) : PARK_TEMP_ROW_REACH_S;
    const right = i < all.length - 1 ? Math.min((all[i + 1].epoch_s - t) / 2, PARK_TEMP_ROW_REACH_S) : PARK_TEMP_ROW_REACH_S;
    const s = Math.max(0, Math.min(toS, t + right) - Math.max(fromS, t - left));
    if (!(s > 0)) continue;
    const temp = all[i].temp_c;
    if (!finite(temp) || tempExcluded(t)) continue;
    const b = currentOffsetBandA(c, temp);
    validS += s;
    weightedA += b.a * s;
    widestValidA = Math.max(widestValidA, b.a);
    for (const cap of b.caps) caps.add(cap);
  }
  const invalidS = Math.max(0, span - validS);
  const invalidFraction = invalidS / span;
  // ⚠️ MISSING DATA MAY NEVER NARROW THE BAND (B3.4 review). bands.ts's
  // invalid formula (|ΔT| = 35 °C) is narrower than a valid reading further
  // than 35 °C from the zero temperature (e.g. -20 °C on a board zeroed at
  // 30 °C). So the invalid share takes the wider of the invalid formula and
  // the widest valid row, and over PARK_TEMP_INVALID_FRACTION the park takes
  // the wider of the invalid formula and that time-weighted band.
  const invalidShareA = Math.max(invalid.a, widestValidA);
  const weighted = (weightedA + invalidShareA * invalidS) / span;
  if (invalidS > 0) for (const cap of invalid.caps) caps.add(cap);
  if (invalidFraction > PARK_TEMP_INVALID_FRACTION) return { a: Math.max(invalid.a, weighted), caps: [...caps], invalidFraction };
  return { a: weighted, caps: [...caps], invalidFraction };
}

/**
 * The parked draw, with its verdict. Order of evaluation (plan B3.4):
 *   1. no accumulator -> 'unavailable';
 *   2. under MIN_QUIESCENT_S of quiescent passes -> 'settling';
 *   3. a current-purpose annotation (or a time-purpose one other than
 *      CLOCK_SHIFTED) overlaps the park -> 'excluded';
 *   3b. the park began before the current calibration (calibratedAt, or a
 *      live current-channel CALIBRATION_CHANGE after the park's start; with
 *      no span, any known one) -> 'excluded' (B3.4 review);
 *   4. U = the time-weighted offset band over the park (parkOffsetBandA);
 *   5. draw = -parkRestAs / parkRestSeconds, signed, never abs;
 *   6. the verdict:
 *      - a negative draw beyond U: 'inconclusive', "reads as charging while
 *        parked - an offset, not a car fault";
 *      - any other negative draw: 'inconclusive' too, never 'normal' (D52:
 *        net charge in may be a maintainer hiding the car's draw);
 *      - 'high' only if net, draw >= PARASITIC_ELEVATED_A and
 *        draw - U >= PARASITIC_CONCERN_A (amendment C14 / D52: today's
 *        critical point, with the band's lower edge clearing today's warn
 *        line; the package's own synthetic case, 0.200 A at U 62 mA -> 'high',
 *        is this rule);
 *      - 'elevated' only if draw - U >= PARASITIC_NORMAL_A;
 *      - 'normal' only if draw + U < PARASITIC_NORMAL_A;
 *      - otherwise 'inconclusive': the band straddles a line;
 *      - and an unzeroed (or unknown-zero-temperature) channel, or a park
 *        with no valid temperature anywhere, is always 'inconclusive' (see
 *        `judged` below).
 */
export function parkedDraw(i: ParkedDrawInput): ParkedDraw {
  const net = i.parkRestIsNet === true;
  const quiescentS = finite(i.parkRestSeconds) ? i.parkRestSeconds : null;
  const base = {
    drawA: null, bandA: null, net, charging: false, quiescentS, caps: [] as Cap[],
    tempInvalidFraction: null, excludedBy: [] as DqKind[],
  };

  if (!finite(i.parkRestAs) || quiescentS == null || !(quiescentS > 0)) {
    return {
      ...base, kind: 'unavailable',
      detail: i.parkRestAs == null
        ? 'This monitor does not report parked current. Firmware 0.21.0 or newer is needed.'
        : 'No parked time recorded yet.',
    };
  }
  if (quiescentS < MIN_QUIESCENT_S) {
    return {
      ...base, kind: 'settling',
      detail: 'Still settling. A car draws current for several minutes after the key comes out while its modules go to sleep, so an early reading is high and normal.',
    };
  }

  const anns = i.annotations ?? [];
  const ids = deviceIds(anns, i.cal?.deviceId);
  const park = i.park && finite(i.park.fromS) && finite(i.park.toS) ? i.park : null;
  // With no span the park cannot be placed, so it cannot be shown clear of a known fault.
  const lo = park ? park.fromS : Number.MIN_SAFE_INTEGER;
  const hi = park ? park.toS : Number.MAX_SAFE_INTEGER;
  const hits = ids.flatMap((id) => [
    ...coveringAnnotations(anns, id, lo, hi, 'current'),
    // Stricter than the plan's step 3: the read matching and the temperature
    // weighting run on the log's clock, so a park on an unreliable clock is
    // not judged either. CLOCK_SHIFTED rows are re-timed, never dropped (4.2).
    ...coveringAnnotations(anns, id, lo, hi, 'time').filter((a) => a.kind !== 'CLOCK_SHIFTED'),
  ]);
  if (hits.length) {
    const kinds = [...new Set(hits.map((a) => a.kind))];
    const what = kinds.map((k) => EXCLUDED_LABEL[k] ?? k).join(', ');
    return {
      ...base, kind: 'excluded', excludedBy: kinds,
      detail: park
        ? `Not judged: this park overlaps ${what}, so its current readings are not comparable and no parked-draw figure is published for it.`
        : `Not judged: when this park happened is not known, so it cannot be shown clear of ${what}, and no parked-draw figure is published for it.`,
    };
  }

  // 3b. A park that began before the current calibration (see calibratedAt).
  const calAt = finite(i.calibratedAt) && i.calibratedAt > 0 ? i.calibratedAt : null;
  const calChanges = ids.flatMap((id) => currentCalibrationChanges(anns, id))
    .filter((a) => park == null || a.from_s > park.fromS);
  if ((calAt != null && (park == null || park.fromS < calAt)) || calChanges.length) {
    return {
      ...base, kind: 'excluded', excludedBy: ['CALIBRATION_CHANGE'],
      detail: park
        ? 'Not judged: this park began before the current channel\'s latest calibration (a zero or another calibration step), so its mean mixes the old offset with the new one, and no parked-draw figure is published for it. The next park is judged in full.'
        : 'Not judged: when this park began is not known, so it cannot be shown to have started after the current channel\'s latest calibration, and no parked-draw figure is published for it.',
    };
  }

  const u = parkOffsetBandA(i.cal, park, i.parkTempRows, anns);
  const U = u.a;
  const draw = -(i.parkRestAs as number) / quiescentS;
  const charging = draw < 0;
  const common = { ...base, drawA: draw, bandA: U, charging, caps: u.caps, tempInvalidFraction: u.invalidFraction };
  const pm = `± ${fmtMilliamps(U)}`;
  const why = whyWide(i.cal, u);
  const rect = net ? '' : ` ${RECTIFIED_NOTE}`;

  if (charging && -draw > U) {
    return {
      ...common, kind: 'inconclusive',
      detail: `Measured ${fmtMilliamps(draw)} ${pm}: this reads as charging while parked - an offset, not a car fault.${why}${rect}`,
    };
  }

  // ⚠️ AN UNZEROED CHANNEL IS NEVER JUDGED, whatever the band says. The
  // unzeroed floor's ADC term is a datasheet TYPICAL, not a bound (B1.5 merge
  // gate), so a draw "beyond" it is not proven beyond the offset; and an
  // unzeroed or unknown-zero channel raising nothing is a pinned silence of
  // the alert (guard ratchet alerts.neverRaiseVectors). Stricter than the
  // plan's bare band rule, never looser than today's refusal.
  //
  // ⚠️ NOR A PARK WITH NO VALID TEMPERATURE AT ALL (B3.4 review). bands.ts's
  // invalid formula takes |ΔT| = 35 °C (INVALID_DELTA_T_C), narrower than the
  // validated -20..60 °C range: on a board zeroed at 30 °C, a winter park at
  // -20 °C has a band of about 650 mA where the formula gives 470 mA. With not
  // one valid reading in the park, nothing shows the real temperature is
  // within 35 °C of the zero, so U is not a bound and no verdict rests on it.
  // (A park with some valid rows bands its invalid share at the widest of
  // them, parkOffsetBandA.)
  const noValidTemp = !(u.invalidFraction < 1);
  const judged = !u.caps.includes('unzeroed-current') && !noValidTemp;

  // ⚠️ A NEGATIVE DRAW IS NEVER 'normal' (D52 / C14: "a negative draw is
  // 'inconclusive'"). Net current INTO the battery while parked is positive
  // evidence that something is charging it - a maintainer or a solar trickle -
  // or of the channel's offset. Either way it cannot clear the car: -10 mA net
  // under a maintainer can hide a 300 mA fault. So 'normal' needs draw >= 0.
  if (judged && charging) {
    return {
      ...common, kind: 'inconclusive',
      detail: `Measured ${fmtMilliamps(draw)} ${pm}: this reads as charging while parked - an offset, not a car fault, or a charger or maintainer supplying what the car draws. Either way it cannot show that the car's draw is normal.${why}${rect}`,
    };
  }

  const band: ParasiticBand | null = !judged ? null
    : net && draw >= PARASITIC_ELEVATED_A && draw - U >= PARASITIC_CONCERN_A ? 'high'
      : draw - U >= PARASITIC_NORMAL_A ? 'elevated'
      : draw + U < PARASITIC_NORMAL_A ? 'normal'
      : null;

  if (band == null) {
    const chargingNote = charging ? ' It reads as charging while parked - an offset, not a car fault.' : '';
    return {
      ...common, kind: 'inconclusive',
      detail: judged
        ? `Measured ${fmtMilliamps(draw)} ${pm}; the current channel's uncertainty at this temperature is too large to judge.${chargingNote}${why}${rect}`
        : !u.caps.includes('unzeroed-current')
          ? `Measured ${fmtMilliamps(draw)} ${pm}; no verdict is given because the board temperature is not known at any point in this park, and the offset allowance is only a bound within 35 °C of the zero temperature.${chargingNote}${why}${rect}`
          : `Measured ${fmtMilliamps(draw)} ${pm}; no verdict is given until the current channel's zero can be credited, because the offset is too large to judge against.${chargingNote}${why}${rect}`,
    };
  }

  const days = draw > 0 ? daysToFlat(draw, i.ratedAh) : null;
  const fig = `${fmtMilliamps(draw)} ${pm}`;
  const verdict =
    band === 'high'
      ? `${fig} is more than a parked car should draw. Something is staying awake${days != null ? `, and at this rate the battery would be too flat to start in about ${fmtDays(days)}` : ''}.`
      : band === 'elevated'
        ? `${fig} is above what most cars draw parked${days != null ? `, which is about ${fmtDays(days)} to too flat to start` : ''}. Worth watching rather than acting on.`
        : `${fig} parked, which is normal${days != null ? `. At this rate the battery would last about ${fmtDays(days)}` : ''}.`;
  return { ...common, kind: 'assessed', band, daysToFlat: days, detail: verdict + rect };
}

/** Why the band is as wide as it is, for the detail (empty when nothing stands out). */
function whyWide(cal: OffsetCal | null, u: { caps: Cap[]; invalidFraction: number }): string {
  const parts: string[] = [];
  if (u.caps.includes('unzeroed-current')) {
    // zeroTempC undefined = the caller did not pass it (the deprecated card
    // path, assessParasitic); null = passed and not known. Only the second
    // may say "not known" (B3.4 review): the board may well report it.
    parts.push(cal?.zeroed !== true
      // A forced zero is not "never zeroed" (bands.FORCED_ZERO_HEAD, OPEN_WORK E38 review 119-1): said as it was.
      ? cal?.zeroForced === true
        ? `${FORCED_ZERO_HEAD}; re-zero with the vehicle cable off the busbar while the temperature reads normally.`
        : 'This monitor\'s current channel has never been zeroed; run the zero with the vehicle cable off the busbar.'
      : cal.zeroTempC === undefined
        ? 'This view is not yet given the temperature the current channel was zeroed at, so its zero cannot be credited here.'
        : 'The zero temperature of this monitor\'s current channel is not known, so its zero cannot be credited.');
  }
  if (u.invalidFraction > PARK_TEMP_INVALID_FRACTION) {
    parts.push(u.invalidFraction < 1
      ? 'The board temperature is unknown for most of this park, so the unknown-temperature allowance (or the widest valid reading\'s, when wider) is used.'
      : 'The board temperature is unknown for the whole of this park.');
  }
  return parts.length ? ` ${parts.join(' ')}` : '';
}

/* ------------------------------------------------------------------ *
 * Finding the accumulator read for a park
 * ------------------------------------------------------------------ */

/** The estimator-row fields a park read needs (EstimatorStateRow and the fixture rows fit). */
export interface ParkRead {
  read_at: number;
  park_seconds: number | null;
  park_rest_as: number | null;
  park_rest_seconds: number | null;
  park_open: number | boolean | null;
  park_rest_net: number | boolean | null;
}

/*
 * ⚠️ THE READ-MATCHING TOLERANCES DECIDE WHICH PARK A READ BELONGS TO.
 * Loosening any of them reopens the wrong-park bug (B3.4 review round 1: a
 * 10.8 h park on 733a took a read 361 h later), so all three are exported
 * and ratchet-pinned (guardRatchet.lock.json, parasitic.finalMatch*, partialMatch*, readSlackS; higher is
 * looser).
 */
/** A closed park's read must match the park's length to this (coulomb/scripts/parks.py). */
export const FINAL_MATCH = { absS: 120, frac: 0.02 } as const;
/** An open park's read must have started at the park's start to this. */
export const PARTIAL_MATCH = { absS: 180, frac: 0.02 } as const;
/** Reads are phone-clock; the log is board-clock. */
export const READ_SLACK_S = 30;

const truthy = (x: number | boolean | null | undefined) => x === true || x === 1;

/**
 * The estimator read whose park accumulators belong to the park that began at
 * `fromS` (the first engine-off row) and ended at `toS` (the next engine
 * start; null = still parked). The same matching as the coulomb study
 * (analysis2/coulomb/scripts/parks.py):
 * - final: a CLOSED park read taken after the park ended and before the next
 *   one began (`nextFromS`, the next park's first engine-off row), whose
 *   park_seconds matches the park's length to max(120 s, 2 %); the first such
 *   read;
 * - partial: an OPEN park read taken inside the park whose park_seconds runs
 *   back to the park's start to max(180 s, 2 %); the latest such read.
 * A final read wins. Returns the park's span on the samples' clock too.
 *
 * ⚠️ THE FINAL-READ SEARCH IS ALWAYS BOUNDED (B3.4 review). A closed read only
 * says how long SOME park lasted, and parks of similar length recur: unbounded,
 * a 10.8 h park on 733a took a read 361 h later. So:
 * - `nextFromS` null (the next park's start is not known) gives NO final read,
 *   only a partial one. Pass Infinity only when it is known that no later park
 *   has begun;
 * - and whatever the bound, the search stops at the first OPEN read of a park
 *   that began after this one ended: from there on, a later park's totals.
 */
export function parkReadFor(
  reads: readonly ParkRead[], fromS: number, toS: number | null, nextFromS: number | null = null,
): { read: ParkRead; final: boolean; park: { fromS: number; toS: number } } | null {
  const sorted = [...reads].filter((r) => finite(r.read_at)).sort((a, b) => a.read_at - b.read_at);
  if (toS != null && nextFromS != null && !Number.isNaN(nextFromS)) {
    const dur = toS - fromS;
    for (const r of sorted) {
      if (r.read_at < toS - READ_SLACK_S) continue;
      if (r.read_at > nextFromS + READ_SLACK_S) break;
      // A new park has begun (open, and started after this one ended): stop.
      if (truthy(r.park_open) && (!finite(r.park_seconds) || r.read_at - r.park_seconds > toS - READ_SLACK_S)) break;
      if (r.park_open == null || truthy(r.park_open) || !finite(r.park_seconds)) continue;
      if (Math.abs(r.park_seconds - dur) <= Math.max(FINAL_MATCH.absS, FINAL_MATCH.frac * dur)) {
        return { read: r, final: true, park: { fromS, toS: fromS + r.park_seconds } };
      }
    }
  }
  let partial: ParkRead | null = null;
  for (const r of sorted) {
    if (!(r.read_at > fromS) || (toS != null && r.read_at > toS + READ_SLACK_S)) continue;
    if (!truthy(r.park_open) || !finite(r.park_seconds)) continue;
    if (Math.abs((r.read_at - fromS) - r.park_seconds) < Math.max(PARTIAL_MATCH.absS, PARTIAL_MATCH.frac * r.park_seconds)) partial = r;
  }
  return partial ? { read: partial, final: false, park: { fromS: partial.read_at - (partial.park_seconds as number), toS: partial.read_at } } : null;
}

/** parkedDraw on one estimator read: the accumulators and their net flag from the row. */
export function parkedDrawFromRead(
  read: ParkRead,
  ctx: Omit<ParkedDrawInput, 'parkRestAs' | 'parkRestSeconds' | 'parkRestIsNet'>,
): ParkedDraw {
  return parkedDraw({
    ...ctx,
    parkRestAs: read.park_rest_as,
    parkRestSeconds: read.park_rest_seconds,
    parkRestIsNet: read.park_rest_net == null ? null : truthy(read.park_rest_net),
  });
}

/* ------------------------------------------------------------------ *
 * The alert's severity (D51 / D52)
 * ------------------------------------------------------------------ */

/** One telemetry instant, for the alert's legacy point rule. */
export interface ParasiticPoint {
  /** Telemetry current, amps, negative = out of the battery; null = no reading. */
  amps: number | null;
  /** TFlag.AT_REST. */
  atRest: boolean;
  /** Seconds the board has been resting. */
  restedSeconds: number;
  /** devices.zeroed === 1 / Config.zeroed === true; unknown is false. */
  zeroed: boolean;
  /**
   * The reading is already raised as a sensor fault (alerts.ts's at-rest
   * plausibility check, sensor_fault). Today's rule carries `!sensorFault`;
   * an implausible reading (say -50 A at rest) is a broken channel, not a car
   * "draining the battery". True gives no severity.
   */
  sensorFault?: boolean;
}

/**
 * Today's point rule, sign-corrected (D52): zeroed, settled, at rest, not a
 * sensor fault (alerts.ts's `!sensorFault` gate), and a DISCHARGE above the
 * line. B4.4 must pass `sensorFault` when it replaces the alerts.ts block. Critical above PARASITIC_ELEVATED_A, warn above
 * PARASITIC_CONCERN_A. A charging current is never a drain (no Math.abs).
 */
export function pointRuleSeverity(p: ParasiticPoint | null | undefined): 'critical' | 'warn' | null {
  if (!p || p.sensorFault === true || p.zeroed !== true || !p.atRest || !(p.restedSeconds >= MIN_QUIESCENT_S) || !finite(p.amps)) return null;
  const draw = -p.amps;
  return draw > PARASITIC_ELEVATED_A ? 'critical' : draw > PARASITIC_CONCERN_A ? 'warn' : null;
}

/**
 * The parasitic_drain alert's severity, for B4.4 (decision D52, amendment C14,
 * D51 "alerts never get rarer"):
 *   critical: today's point rule (zeroed, point > 0.150 A) OR the parked
 *             band 'high' (net, draw >= 0.150 A and draw - U >= 0.085 A);
 *   warn:     today's point rule (zeroed, point > 0.085 A) OR
 *             draw - U >= 0.050 A (band 'elevated' or 'high').
 * The sign bug is fixed on both sides: a negative draw is never a drain.
 */
export function parasiticAlertSeverity(x: {
  point?: ParasiticPoint | null;
  parked?: ParkedDraw | null;
}): 'critical' | 'warn' | null {
  const p = pointRuleSeverity(x.point);
  const b = x.parked && x.parked.kind === 'assessed'
    ? (x.parked.band === 'high' ? 'critical' : x.parked.band === 'elevated' ? 'warn' : null)
    : null;
  if (p === 'critical' || b === 'critical') return 'critical';
  if (p === 'warn' || b === 'warn') return 'warn';
  return null;
}

/* ------------------------------------------------------------------ *
 * Deprecated in place (amendment C4): batch 4 removes these
 * ------------------------------------------------------------------ */

/**
 * @deprecated B3.4 (C4): use parkedDraw. The vehicle card's input shape,
 * kept until B4.1 moves the card onto parkedDraw with the board's
 * calibration, temperatures and annotations.
 */
export interface ParasiticInput {
  parkRestAs: number | null;
  parkRestSeconds: number | null;
  /** Everything out since the engine stopped, negative. Not used by the verdict. */
  parkAs: number | null;
  /** Seconds since the engine stopped. Not used by the verdict. */
  parkSeconds: number | null;
  /** Config.zeroed - has the current channel ever been zeroed on this board? */
  zeroed: boolean;
  ratedAh: number | null;
  parkRestIsNet?: boolean | null;
}

/** @deprecated B3.4 (C4): the shape assessParasitic returns; parkedDraw's ParkedDraw replaces it. */
export type ParasiticVerdict =
  /** Firmware too old, or no park has been recorded yet. */
  | { kind: 'unavailable'; detail: string }
  /** Parked, but not long enough for the mean to mean anything. */
  | { kind: 'settling'; quiescentS: number; detail: string }
  /** An unzeroed channel: a number, but no verdict on it. */
  | { kind: 'uncalibrated'; drawAmps: number; detail: string }
  /** The band straddles a line (or reads as charging): a number, no verdict. */
  | { kind: 'inconclusive'; drawAmps: number; bandAmps: number; detail: string }
  /** A real assessment. */
  | { kind: 'assessed'; drawAmps: number; band: ParasiticBand;
      daysToFlat: number | null; detail: string };

/**
 * @deprecated B3.4 (C4): delegates to parkedDraw. It carries only `zeroed`,
 * not the zero temperature, shunt, park temperatures or annotations, so the
 * band it gets is the widest one (an unknown zero temperature is banded as no
 * zero, plan 4.5): on this path a zeroed board is 'inconclusive' until B4.1
 * passes the calibration. That is the refusing direction.
 */
export function assessParasitic(i: ParasiticInput): ParasiticVerdict {
  const r = parkedDraw({
    parkRestAs: i.parkRestAs, parkRestSeconds: i.parkRestSeconds, parkRestIsNet: i.parkRestIsNet,
    cal: { zeroed: i.zeroed }, park: null, parkTempRows: null, annotations: null, ratedAh: i.ratedAh,
  });
  switch (r.kind) {
    case 'unavailable':
    case 'excluded':
      return { kind: 'unavailable', detail: r.detail };
    case 'settling':
      return { kind: 'settling', quiescentS: r.quiescentS ?? 0, detail: r.detail };
    case 'inconclusive':
      return i.zeroed
        ? { kind: 'inconclusive', drawAmps: r.drawA as number, bandAmps: r.bandA as number, detail: r.detail }
        : { kind: 'uncalibrated', drawAmps: r.drawA as number, detail: r.detail };
    case 'assessed':
      return { kind: 'assessed', drawAmps: r.drawA as number, band: r.band as ParasiticBand, daysToFlat: r.daysToFlat ?? null, detail: r.detail };
  }
}

/**
 * @deprecated B3.4 (C4): the LiveCard's amber caption on one telemetry
 * instant. It is exactly today's sign-correct point rule at warn
 * (pointRuleSeverity), which D52 keeps beside the band for the alert; it is
 * not a parked-draw verdict. B4.1 decides the card.
 */
export function liveDrainConcern(i: ParasiticPoint): boolean {
  return pointRuleSeverity(i) != null;
}

/**
 * @deprecated B3.4 (C4): parkedDraw's drawA. Mean quiescent current in amps,
 * SIGNED (positive = out of the battery), or null when it cannot be computed.
 */
export function quiescentDrawAmps(i: Pick<ParasiticInput, 'parkRestAs' | 'parkRestSeconds'>): number | null {
  if (i.parkRestAs == null || i.parkRestSeconds == null) return null;
  if (!(i.parkRestSeconds > 0)) return null;
  return -i.parkRestAs / i.parkRestSeconds;
}

/* ------------------------------------------------------------------ *
 * Formatting
 * ------------------------------------------------------------------ */

/**
 * How long this draw would take to flatten the battery from full, in days.
 *
 * Uses 50 % of rated capacity, not 100 %: a lead-acid starter battery will not
 * crank long before it is empty, and quoting the time to zero would promise
 * days of margin that do not exist.
 */
export function daysToFlat(drawAmps: number, ratedAh: number | null): number | null {
  if (ratedAh == null || !(ratedAh > 0) || !(drawAmps > 0)) return null;
  return (ratedAh * 0.5) / drawAmps / 24;
}

/** Milliamps below 1 A, amps from there; the sign is kept ("-67 mA"). */
export function fmtMilliamps(a: number): string {
  const ma = a * 1000;
  return Math.abs(ma) >= 1000 ? `${(ma / 1000).toFixed(2)} A` : `${Math.round(ma)} mA`;
}

export function fmtDays(d: number): string {
  if (d < 1) return `${Math.round(d * 24)} hours`;
  if (d < 14) return `${d.toFixed(d < 3 ? 1 : 0)} days`;
  return `${Math.round(d / 7)} weeks`;
}
