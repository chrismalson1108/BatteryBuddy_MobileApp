/**
 * The uncertainty band catalogue (B1.5; plan section 4.5, decisions D1, D3,
 * D23, D24, D25, amendments C7, C10, C11).
 *
 * Pure functions that turn a measurement's circumstances into qualifier
 * terms and caps. Every measured, fitted or cited constant (knots, factors,
 * thresholds, the capacityFactor mirror) comes from provenance.ts, where it is
 * cited and pinned by the guard ratchet. The few rule constants defined below
 * (INVALID_DELTA_T_C and its neighbours) are ratchet-pinned as well.
 *
 * ⚠️ WHERE DESIGNS DISAGREED, EACH TERM TAKES THE MOST CONSERVATIVE MAGNITUDE
 * (plan section 3, row 2). Universality comes from how the terms are built:
 * offsets in µV divided by the reported shunt, counter terms divided by the
 * battery's own Ah, voltage bars scaled by each chemistry's OCV slope, and
 * every data-fit constant capped at Rough outside the box it was fitted on.
 *
 * Units: volts terms in V, charge/health terms in percentage points, amps in
 * A, resistance in the caller's units (relative terms scale with the value).
 */
import { Chemistry, itcApplied } from '../device/contract';
import { OCV_TEMPCO_V_PER_C, isChemistry, socFromOcv } from './chemistry';
import {
  BEYOND_12H_RESOLVED, BEYOND_12H_V, CAPACITY_COLD_FRACTION, CAPACITY_FACTOR_KNOTS, CAPACITY_RANGE, CHARGE_EFF_FRACTION,
  CHEM_TABLE_V, REST_CAP_H, SETTLING_HORIZON_H, SETTLING_OWN_FACTOR,
  COLD_CURVE, COUNTER_SKILL_DEMONSTRATED, CRANK_R_SIGMA, CURRENT_GAIN, EMA_LAG_V, HEALTH_TEMP_CURVE_FRACTION,
  MEDIAN_INTERVAL, OCV_TEMPCO_BOX, OFFSET_ADC_TYPICAL_K_OUTSIDE_FIT, OFFSET_BOX, OFFSET_DRIFT_OUTSIDE_FIT_UV_PER_C,
  LEARNED_REF_HIGH_MAX, OFFSET_UV, RESTART_R_BIAS, SELF_CURRENT_A,
  SETTLING_KNOTS, SETTLING_MIN_H, SETTLING_RATE_MV_PER_H, SETTLING_TYPICAL_KNOTS, SETTLING_UNKNOWN_STOP_MV, SOH_BOX, V_GAIN,
  inOffsetFit, type ProvenanceId,
} from './provenance';
import { isUncheckedSegment } from './firmwareTimeline';
import { CCA_DERATE, CCA_DERATE_PLAUSIBLE, SOH_CUTOFF_V, SOH_REFERENCE_V, cdrTempFactor, ratioFromSoh, sohFromRatio, sohRTerm, termRho } from './sohReference';
import { combine, domainCaps, outsideBox, type Band, type Cap, type DomainContext, type Term } from './qualifier';

/* ------------------------------------------------------------------ *
 * Small constants that are rules, not measurements (ratchet-pinned)
 * ------------------------------------------------------------------ */

/** Temperature invalid: the offset drift is taken over this many °C. */
export const INVALID_DELTA_T_C = 35;
/** No shunt reported: this is used, with the cap `unverified-shunt`. */
export const DEFAULT_SHUNT_OHM = 100e-6;
/** The counter is outside its validated domain when more than this fraction of its time is. */
export const COUNTER_OUTSIDE_FRACTION = 0.25;
/** The cold-capacity term's floor temperature for an invalid reading (C7: the domain floor). */
export const CAPACITY_FLOOR_C = -20;
/** The SoH validated box's crank temperatures, re-exported for captions (C11: 21-67 °C). */
export const SOH_VALIDATED_TEMP_C = SOH_BOX.tempC!;

const term = (id: ProvenanceId, label: string, lo: number, hi: number, extra: Partial<Term> = {}): Term =>
  ({ id, label, kind: 'bound', lo, hi, resolved: true, ...extra });
const finite = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);

/* ------------------------------------------------------------------ *
 * Capacity factor (mirror of the firmware's soc::capacityFactor)
 * ------------------------------------------------------------------ */

/**
 * Usable capacity as a fraction of the 25 °C rating: CAPACITY_FACTOR_KNOTS
 * (provenance.ts, ratchet-pinned), a MIRROR of soc::capacityFactor in the
 * firmware repo's src/Soc.h, linear between knots and flat outside them. Used
 * here only for the cold-capacity TERM, not for any point value. A
 * non-finite temperature reads the coldest knot (C7's domain floor).
 */
export function capacityFactor(tempC: number): number {
  const { tempC: xs, f } = CAPACITY_FACTOR_KNOTS;
  return interp(xs, f, Number.isFinite(tempC) ? tempC : xs[0]);
}

/* ------------------------------------------------------------------ *
 * Voltage
 * ------------------------------------------------------------------ */

/** Gain (and EMA lag) terms on a terminal voltage. */
export function voltsTerms(x: { voltsCalibrated: boolean; volts: number; isEma: boolean }): Band {
  const g = (x.voltsCalibrated ? V_GAIN.calibrated : V_GAIN.uncalibrated) * Math.abs(x.volts);
  const terms = [term(x.voltsCalibrated ? 'v-gain-cal' : 'v-gain-uncal',
    x.voltsCalibrated ? 'Voltage gain (calibrated)' : 'Voltage gain (never checked against a meter)', g, g)];
  if (x.isEma) terms.push(term('ema-lag', 'The 10-minute average lags a falling voltage', EMA_LAG_V, 0));
  return { terms, caps: x.voltsCalibrated ? [] : ['uncalibrated-volts'] };
}

function interp(xs: readonly number[], ys: readonly number[], x: number): number {
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  let i = 0;
  while (x > xs[i + 1]) i++;
  return ys[i] + (ys[i + 1] - ys[i]) * (x - xs[i]) / (xs[i + 1] - xs[i]);
}

/** A battery's own observed max(V_h - V12) at horizons h (hours), volts. */
export type OwnSettling = ReadonlyArray<{ h: number; maxV: number }>;

/**
 * The settling bound in volts at h hours since the engine stopped: the larger
 * of the knot table and 25 mV/h x (SETTLING_HORIZON_H - h), and per battery
 * the larger of that and SETTLING_OWN_FACTOR (1.25) x the battery's own
 * max(V_h - V12) (D25: it only adapts upward). 0 at the 12 h horizon or later.
 * h unknown (null/NaN): the largest knot. h below 65 min: the 65-minute knot
 * (the figure is withheld by settlingTerm's cap).
 */
export function settlingBoundV(h: number | null | undefined, own?: OwnSettling): number {
  if (!finite(h)) return SETTLING_UNKNOWN_STOP_MV / 1000;
  if (h >= SETTLING_HORIZON_H) return 0;
  const hh = Math.max(h, SETTLING_MIN_H);
  const generic = Math.max(interp(SETTLING_KNOTS.hours, SETTLING_KNOTS.mV, hh), SETTLING_RATE_MV_PER_H * (SETTLING_HORIZON_H - hh)) / 1000;
  const pts = (own ?? []).filter((p) => finite(p.h) && finite(p.maxV) && p.h < SETTLING_HORIZON_H).sort((a, b) => a.h - b.h);
  if (pts.length === 0) return generic;
  const mine = SETTLING_OWN_FACTOR * interp(pts.map((p) => p.h), pts.map((p) => Math.max(0, p.maxV)), hh);
  return Math.max(generic, mine);
}

/**
 * The settling-to-12 h term (one-sided low, group relaxation) and the
 * rest-clock caps: under 65 min withheld; under 12 h / 24 h capped. A stop
 * time that is unknown takes the largest knot (plan 4.5) and both rest caps,
 * since neither 12 h nor 24 h can be claimed.
 */
export function settlingTerm(h: number | null | undefined, own?: OwnSettling): Band {
  const caps: Cap[] = [];
  if (finite(h) && h < SETTLING_MIN_H) caps.push('settling-under-65min');
  if (!finite(h) || h < REST_CAP_H.under12) caps.push('rest-under-12h');
  if (!finite(h) || h < REST_CAP_H.under24) caps.push('rest-under-24h');
  return {
    terms: [term('settling-to-12h', 'Still settling: the voltage at 12 h is lower', settlingBoundV(h, own), 0, { group: 'relaxation' })],
    caps,
  };
}

/**
 * E52: the TYPICAL settling still to come, in volts, at h hours since the engine stopped: how much further a
 * resting voltage usually falls by 12 h (SETTLING_TYPICAL_KNOTS, the median of 47 in-car rests, 25 °C space).
 * The voltage tiers subtract it from the reading.
 * - Linear between knots.
 * - 0 at the 12 h horizon or later.
 * - 0 when h is unknown: no correction without a stop time. The unknown-stop range already covers that case.
 * - Below 65 min, the 65-minute knot. settlingTerm's cap withholds the figure there anyway.
 * Never more than settlingBoundV(h) (pinned by e52SettlingCorrection.test.ts), so the corrected term's low
 * side is never negative.
 */
export function settlingTypicalV(h: number | null | undefined): number {
  if (!finite(h) || h >= SETTLING_HORIZON_H) return 0;
  return interp(SETTLING_TYPICAL_KNOTS.hours, SETTLING_TYPICAL_KNOTS.mV, Math.max(h, SETTLING_MIN_H)) / 1000;
}

/**
 * E52: the settling terms for a figure whose value has been lowered by `typV` volts, the typical settling the caller
 * subtracted (socCharge.settlingCorrectionV). Two clocks:
 * - `h` is the hours since the LATEST the engine can have stopped, for the bound (the wide side);
 * - typV was taken at the hours since the EARLIEST it can have stopped (the small side).
 * So typV <= settlingTypicalV(h) <= settlingBoundV(h).
 * The terms:
 *   - 'settling-to-12h' keeps the low side: bound - typV, in group relaxation with the beyond-12 h term, as before
 *     (the voltage at 12 h may be that much lower still);
 *   - 'settling-correction' carries the high side: typV (the voltage may fall less than is typical, down to not
 *     falling at all). It is added LINEARLY (Term.addLinearly), outside the other groups' root-sum-square.
 * ⚠️ THE INTERVAL IN VOLTS CONTAINS THE UNCORRECTED ONE (review 2026-12-05):
 * - The top edge is the uncorrected one: (reading - typV) + typV + the other groups' RSS, equal in exact arithmetic.
 *   Floating point differs by up to about 3e-13, so the figure takes the uncorrected top edge itself
 *   (socCharge.voltsFigureApplied). In group relaxation, as first built, the RSS returned less than typV and the top
 *   edge fell by up to 75 mV.
 * - The low edge is the uncorrected one or lower (triangle inequality: sqrt((b - t)^2 + S^2) + t >= sqrt(b^2 + S^2)).
 * Pinned in e52SettlingCorrection.test.ts.
 * Same caps as settlingTerm(h). Call it only with a known h; for an unknown stop, use settlingTerm.
 */
export function settlingCorrectedTerm(h: number, typV: number, own?: OwnSettling): Band {
  const t = finite(typV) && typV > 0 ? typV : 0;
  return {
    terms: [
      term('settling-to-12h', 'Still settling: the voltage at 12 h may be lower still', Math.max(0, settlingBoundV(h, own) - t), 0, { group: 'relaxation' }),
      term('settling-correction', 'Settling correction: the voltage may fall less than is typical', 0, t, { addLinearly: true }),
    ],
    caps: settlingTerm(h, own).caps,
  };
}

/** The beyond-12 h relaxation term: one-sided low, group relaxation, UNRESOLVED (D3). */
export function beyond12hTerm(): Band {
  return {
    terms: [term('relax-beyond-12h', 'The voltage keeps falling after 12 h', BEYOND_12H_V, 0,
      { group: 'relaxation', resolved: BEYOND_12H_RESOLVED })],
    caps: BEYOND_12H_RESOLVED ? [] : ['unresolved-term'],
  };
}

/**
 * The OCV tempco term (D24): the extreme of
 *   delta = K (T_batt - 25) - 0.0013 (T_board - 25)
 * over K in [0, 4.3] mV/°C and T_batt in the battery-board gap box for the
 * time since the stop. A positive delta means the 25 °C-corrected value reads
 * high, so it widens the LOW side. An unknown time since the stop takes the
 * early (wider) box. An invalid board temperature gives no term and the cap
 * `temperature-invalid` (D6: the percentage itself is refused upstream).
 */
export function tempcoTerm(tBoard: number | null | undefined, hSinceStop: number | null | undefined): Band {
  if (!finite(tBoard)) return { terms: [], caps: ['temperature-invalid'] };
  const gap = finite(hSinceStop) && hSinceStop >= OCV_TEMPCO_BOX.switchH ? OCV_TEMPCO_BOX.gapLateC : OCV_TEMPCO_BOX.gapEarlyC;
  const deltas: number[] = [];
  for (const k of [OCV_TEMPCO_BOX.kVPerC.lo, OCV_TEMPCO_BOX.kVPerC.hi]) {
    for (const g of [gap.lo, gap.hi]) deltas.push(k * (tBoard + g - 25) - OCV_TEMPCO_V_PER_C * (tBoard - 25));
  }
  const lo = Math.max(0, ...deltas);
  const hi = Math.max(0, -Math.min(...deltas));
  return { terms: [term('ocv-tempco', 'Battery temperature and its OCV tempco', lo, hi)], caps: [] };
}

const CHEM_ID: Readonly<Record<Chemistry, ProvenanceId>> = {
  [Chemistry.Flooded]: 'ocv-table-flooded', [Chemistry.AGM]: 'ocv-table-agm',
  [Chemistry.EFB]: 'ocv-table-efb', [Chemistry.Gel]: 'ocv-table-gel',
};

/** The chemistry table's own uncertainty at the same voltage (symmetric). */
export function chemistryTableTerm(chem: Chemistry): Band {
  if (!isChemistry(chem)) throw new RangeError(`unknown battery chemistry ${String(chem)}`);
  const v = CHEM_TABLE_V[chem];
  return { terms: [term(CHEM_ID[chem], 'OCV table for this chemistry', v, v)], caps: [] };
}

const merge = (...bs: Band[]): Band => ({ terms: bs.flatMap((b) => b.terms), caps: [...new Set(bs.flatMap((b) => b.caps))] });

/**
 * State of charge from a resting voltage, with its band mapped EXACTLY
 * through the non-linear OCV table: lo = socFromOcv(V - U_lo), hi =
 * socFromOcv(V + U_hi). U combines the caller's volts terms and the chemistry
 * table term. Returns the point in percent, ONE charge_pct term 'ocv-band'
 * for qualify(), and the volts constituents for display only (they must not
 * be combined a second time). An invalid temperature refuses (D6). With
 * `domain`, every data-fit constituent is checked against its validated box;
 * the returned 'ocv-band' term also carries OCV_BOX, so qualify(..., {domain})
 * applies C11 to it as well.
 *
 * ⚠️ A BAND THAT LIES WHOLLY PAST AN END OF THE TABLE CAPS AT ROUGH. socFromOcv
 * clamps at 0 and 100 %, so a volts band entirely above the table's top (or
 * below its bottom), after the temperature correction, maps to zero width: a
 * reading the model does not describe (wrong chemistry, gain error, surface
 * charge) would show as '100%, 100–100%'. It gets `outside-validated-domain`.
 *
 * ⚠️ IT TAKES A Band, NEVER A BARE Term[]: the caps (settling-under-65min,
 * rest-under-12h, uncalibrated-volts, unresolved-term) travel with the terms,
 * and a Term[] overload let a caller drop them silently (B1.5 review).
 */
export function socFromVoltsBand(
  volts: number, vTerms: Band, chem: Chemistry, tempC: number | null | undefined,
  domain?: DomainContext,
): { value: number | null; terms: Term[]; constituents: Term[]; caps: Cap[] } {
  if (vTerms == null || !Array.isArray(vTerms.terms) || !Array.isArray(vTerms.caps)) {
    throw new TypeError('socFromVoltsBand takes a Band {terms, caps}; a bare Term[] would drop its caps');
  }
  const v0 = merge(vTerms, chemistryTableTerm(chem));
  // C11: a data-fit constituent used outside its validated box caps at Rough.
  const v = domain ? { terms: v0.terms, caps: [...new Set([...v0.caps, ...domainCaps(v0.terms, domain)])] } : v0;
  if (!finite(tempC) || !finite(volts)) {
    return { value: null, terms: [], constituents: v.terms, caps: [...new Set<Cap>([...v.caps, 'temperature-invalid'])] };
  }
  const u = combine(v.terms);
  const pct = (x: number) => 100 * socFromOcv(x, chem, tempC);
  const value = pct(volts);
  const pLo = pct(volts - u.lo);
  const pHi = pct(volts + u.hi);
  const lo = Math.max(0, value - pLo);
  const hi = Math.max(0, pHi - value);
  const caps = pLo >= 100 || pHi <= 0 ? [...new Set<Cap>([...v.caps, 'outside-validated-domain'])] : v.caps;
  return {
    value,
    terms: [term('ocv-band', 'Resting voltage band through the OCV table', lo, hi,
      { resolved: v.terms.every((t) => t.resolved) })],
    constituents: v.terms,
    caps,
  };
}

/* ------------------------------------------------------------------ *
 * Current offset (D23 with C10)
 * ------------------------------------------------------------------ */

/**
 * ⚠️ WHAT EVERY CAVEAT SAYS OF A FORCED ZERO (OPEN_WORK E38, ship-gate review 119-1). One head for the sentence, so the
 * drive and vehicle caveat, the parked-draw detail and the history caption cannot say different things. Honest about
 * what happened: the board WAS zeroed, but with the force option, which stores the zero without the check that no
 * current is flowing, so it may hold real current. The band is the unzeroed one either way.
 */
export const FORCED_ZERO_HEAD =
  'This monitor was zeroed with the force option, which stores the zero without the board\'s check that no current is flowing, so the zero is not trusted';

/** What the offset band needs to know about the board (DeviceConfig fields, plus the device id). */
export interface OffsetCal {
  shuntMicroOhm?: number | null;
  zeroed?: boolean | null;
  /**
   * ⚠️ The board's newest zero is one it says was FORCED (Config.zeroForced; socCharge.snapshotZeroed refuses it). `zeroed` is
   * false then, so the band is the unzeroed one: this changes only the WORDING, which must not say "never been zeroed" of a
   * board that was zeroed with the force option (currentCaveat's forced sentence, FORCED_ZERO_HEAD).
   */
  zeroForced?: boolean | null;
  zeroTempC?: number | null;
  itcCountsPerC?: number | null;
  shuntVerified?: boolean | null;
  deviceId?: string | null;
}

export interface OffsetBand {
  /** Half-width in amps (symmetric). */
  a: number;
  /** The same at the shunt, µV. */
  uV: number;
  /** The parts, µV, by provenance id (they are one correlated quantity). */
  parts: { id: ProvenanceId; uV: number }[];
  shuntOhm: number;
  caps: Cap[];
}

/**
 * The current-offset half-width at a temperature.
 *   Unzeroed (or zero temperature unknown): (37.5 µV + s x |T - 25|) / R
 *     (55 µV for a board outside the fit: the ADC typical taken at k = 2),
 *     with the cap `unzeroed-current` in both cases (a zero whose temperature
 *     was not recorded is banded as no zero, so it is capped as none)
 *   Zeroed, no itc:                        (5.0 µV + s x |T - T0|) / R
 *   Zeroed, itc applied:                   (5.0 µV + 0.24 µV/°C x |T - T0|) / R
 *     (temperature invalid: the full slope s x 35, whatever itc says - the
 *     board cannot apply itc without a temperature; B3.2 / B3.6 review)
 * s = 1.2 µV/°C for a board with its own parked-offset regression (the two
 * boards in the fit, or a measured itc), else the C10 envelope 4.34 µV/°C and
 * the cap `outside-validated-domain`. An invalid temperature takes |ΔT| = 35
 * and the cap `temperature-invalid`. No reported shunt: 100 µΩ and the cap
 * `unverified-shunt`.
 */
export function currentOffsetBandA(cal: OffsetCal, tempC: number | null | undefined): OffsetBand {
  const caps: Cap[] = [];
  const reported = finite(cal.shuntMicroOhm) && cal.shuntMicroOhm > 0;
  const shuntOhm = reported ? (cal.shuntMicroOhm as number) * 1e-6 : DEFAULT_SHUNT_OHM;
  if (!reported) caps.push('unverified-shunt');
  const zeroed = cal.zeroed === true;
  const t0 = zeroed && finite(cal.zeroTempC) ? cal.zeroTempC : null;
  const itc = itcApplied({ itcCountsPerC: cal.itcCountsPerC ?? null, zeroed: cal.zeroed === true, zeroTempC: cal.zeroTempC ?? null });
  const own = itc || inOffsetFit(cal.deviceId);
  if (!own) caps.push('outside-validated-domain');
  const tValid = finite(tempC);
  if (!tValid) caps.push('temperature-invalid');
  else if (outsideBox({ tempC: OFFSET_BOX.tempC }, { tempC })) caps.push('outside-validated-domain');
  if (t0 == null) caps.push('unzeroed-current');

  const slope = own ? OFFSET_UV.driftFieldPerC : OFFSET_DRIFT_OUTSIDE_FIT_UV_PER_C;
  const driftId: ProvenanceId = own ? 'offset-drift-field' : 'offset-drift-envelope';
  const parts: { id: ProvenanceId; uV: number }[] = [];
  if (t0 == null) {
    const dT = tValid ? Math.abs((tempC as number) - 25) : INVALID_DELTA_T_C;
    parts.push({ id: 'offset-csa-max', uV: OFFSET_UV.csaMax25C });
    // The ADC offset is a datasheet typical, not a bound: boards outside the fit take it at k = 2.
    parts.push({ id: 'offset-adc-max', uV: (own ? 1 : OFFSET_ADC_TYPICAL_K_OUTSIDE_FIT) * OFFSET_UV.adcInputTyp / OFFSET_UV.csaGain });
    parts.push({ id: driftId, uV: slope * dT });
  } else {
    const dT = tValid ? Math.abs((tempC as number) - t0) : INVALID_DELTA_T_C;
    parts.push({ id: 'offset-zeroed-floor', uV: OFFSET_UV.zeroedFloor });
    // ⚠️ THE itc RESIDUAL ONLY WHILE THE TEMPERATURE IS A MEASUREMENT (B3.6
    // review, handed to B3.2). The board applies itc x (T - T0) from the
    // temperature it reads; with no usable temperature it holds the zero from
    // the last good one, so the error is the FULL drift, not the 20 % residual:
    // up to 1.2 µV/°C x 35 = 42 µV (420 mA at 100 µΩ), not 0.24 x 35 = 8.4 µV.
    parts.push(itc && tValid ? { id: 'offset-itc-residual', uV: OFFSET_UV.itcResidualPerC * dT } : { id: driftId, uV: slope * dT });
  }
  const uV = parts.reduce((s, p) => s + p.uV, 0);
  return { a: uV * 1e-6 / shuntOhm, uV, parts, shuntOhm, caps: [...new Set(caps)] };
}

const OFFSET_LABEL: Partial<Record<ProvenanceId, string>> = {
  'offset-csa-max': 'Current amplifier offset (unzeroed)',
  'offset-adc-max': 'ADC offset (unzeroed)',
  'offset-drift-field': 'Offset drift with temperature (measured on these boards)',
  'offset-drift-envelope': 'Offset drift with temperature (datasheet envelope)',
  'offset-zeroed-floor': 'Offset left after the zero',
  'offset-itc-residual': 'Offset drift left after the tempco correction',
};

/** Terms for one current reading: the offset (group offset) and the current gain. */
export function ampsTerms(cal: OffsetCal, tempC: number | null | undefined, amps: number): Band {
  const off = currentOffsetBandA(cal, tempC);
  const terms = off.parts.map((p) => {
    const a = p.uV * 1e-6 / off.shuntOhm;
    return term(p.id, OFFSET_LABEL[p.id] ?? p.id, a, a, { group: 'offset' });
  });
  const verified = cal.shuntVerified === true;
  const g = (verified ? CURRENT_GAIN.verified : CURRENT_GAIN.unverified) * Math.abs(finite(amps) ? amps : 0);
  terms.push(term('current-gain', 'Shunt value and amplifier gain', g, g));
  const caps = [...off.caps];
  if (!verified) caps.push('unverified-shunt');
  return { terms, caps: [...new Set(caps)] };
}

/* ------------------------------------------------------------------ *
 * The charge counter (SOC-6 term algebra)
 * ------------------------------------------------------------------ */

export interface CounterArgs {
  /** The anchor's own band, in points (included as given). */
  anchorTerms?: readonly Term[];
  anchorCaps?: readonly Cap[];
  /**
   * The counted intervals, with their board temperature (null = invalid). `unobserved: true` marks time nobody
   * watched (a disconnected gap, a seed's age, time with no record): it is banded exactly as an invalid
   * temperature (same offset term, same cold-capacity floor, same 'outside' share), but it is attributed to the
   * cap `unwatched-time`, not `temperature-invalid`, because no sensor failed (B5.3, report Appendix C.2 item 1).
   */
  intervals: readonly { dtS: number; tC: number | null; unobserved?: boolean }[];
  /** Charge and discharge throughput, Ah, both non-negative. */
  chargeAh: number;
  dischargeAh: number;
  /** The counted change since the anchor, points (signed). */
  netDeltaPct: number;
  /** The capacity the count divides by, Ah (CCA/10 when capacitySource is 'cca'). */
  ratedAh: number | null;
  capacitySource: 'rated' | 'cca' | 'none';
  cal: OffsetCal;
  /**
   * ⚠️ TRUE ONLY WHEN THE BOARD'S OWN DRAW WAS SUBTRACTED FROM THIS COUNT (B5.3, report Appendix C.2 item 2).
   * Firmware 0.34.0 subtracts a `cal self --bypass` current inside its own integrator only (Soc.h, `amps -
   * selfA_`); the current it reports (live frames, log rows) is the shunt's. So the board's count passes the
   * board's SELF_CURRENT_SET, and any count the phone integrates from reported current passes false: its
   * one-sided term stays, because that count reads high by the board's draw whatever the flag says.
   */
  selfCurrentSet: boolean;
  /**
   * Label for the one-sided term when selfCurrentSet is false: 'not-measured' (default); 'not-subtracted' (the
   * phone's count, which never subtracts it); 'not-whole-window' (the board's count with the flag set at an unknown
   * time or inside the window: the firmware subtracted it from some point, not known to be over all of it).
   */
  selfCurrentNote?: 'not-measured' | 'not-subtracted' | 'not-whole-window';
  shuntVerified: boolean;
  /** Coldest valid temperature in the window; null when none was valid. */
  tMinC: number | null;
  faultInWindow: boolean;
}

/**
 * The counter's terms and caps since its anchor, in points of the battery's
 * own capacity:
 *  - offset: sum of U(T_i) dt_i / 3600 / C x 100, group offset (one quantity
 *    integrated over time, so its parts and intervals add linearly). An
 *    interval whose dtS is not finite or is negative cannot be integrated:
 *    the offset terms become Infinity and the figure is withheld, never
 *    narrowed by skipping it (B1.5 review);
 *  - self-current (one-sided low until measured AND subtracted from this
 *    count), current gain, charge efficiency, capacity, cold capacity (C7:
 *    capacityFactor(-20 °C) and the cap `temperature-invalid` when any
 *    interval's temperature is invalid, or `unwatched-time` when the interval
 *    is time nobody watched - same floor, same ceiling);
 *  - caps: `unzeroed-current`; `outside-validated-domain` when more than 25 %
 *    of the time is below 19.8 °C, above 60 °C or invalid, or the board has
 *    no own offset regression (C10); `fault-in-window`;
 *    `no-skill-vs-baseline` while COUNTER_SKILL_DEMONSTRATED is false;
 *    `no-rating` / `capacity-from-cca` from the capacity source.
 */
export function counterTerms(x: CounterArgs): Band {
  const caps: Cap[] = [...(x.anchorCaps ?? [])];
  const terms: Term[] = [...(x.anchorTerms ?? [])];
  const C = x.ratedAh;
  if (x.capacitySource === 'none' || !finite(C) || C <= 0) {
    caps.push('no-rating');
    return { terms, caps: [...new Set(caps)] };
  }
  if (x.capacitySource === 'cca') caps.push('capacity-from-cca');
  const toPts = (ah: number) => (ah / C) * 100;

  // Offset, integrated interval by interval.
  const byId = new Map<ProvenanceId, number>();
  let totalS = 0;
  let outsideS = 0;
  let anyInvalid = false;
  let anyUnobserved = false;
  let badInterval = false;
  for (const iv of x.intervals) {
    if (!finite(iv.dtS) || iv.dtS < 0) { badInterval = true; continue; }
    const dt = iv.dtS;
    if (dt === 0) continue;
    totalS += dt;
    const off = currentOffsetBandA(x.cal, iv.tC);
    for (const p of off.parts) byId.set(p.id, (byId.get(p.id) ?? 0) + (p.uV * 1e-6 / off.shuntOhm) * dt / 3600);
    for (const c of off.caps) if (c !== 'outside-validated-domain' && c !== 'temperature-invalid') caps.push(c);
    const valid = finite(iv.tC);
    if (!valid) { if (iv.unobserved === true) anyUnobserved = true; else anyInvalid = true; }
    if (!valid || outsideBox({ tempC: OFFSET_BOX.tempC }, { tempC: iv.tC })) outsideS += dt;
  }
  if (x.intervals.length === 0 || totalS === 0) {
    const off = currentOffsetBandA(x.cal, null);
    for (const c of off.caps) if (c !== 'outside-validated-domain' && c !== 'temperature-invalid') caps.push(c);
  }
  if (badInterval) {
    for (const p of currentOffsetBandA(x.cal, null).parts) byId.set(p.id, Infinity);
  }
  for (const [id, ah] of byId) {
    const pts = toPts(ah);
    terms.push(term(id, OFFSET_LABEL[id] ?? id, pts, pts, { group: 'offset' }));
  }
  const hours = totalS / 3600;

  // Self-current.
  if (x.selfCurrentSet) {
    const s = toPts(SELF_CURRENT_A.measured * hours);
    terms.push(term('self-current', 'The board\'s own supply current (measured)', s, s));
  } else {
    const why = x.selfCurrentNote === 'not-subtracted' ? 'not subtracted from this count'
      : x.selfCurrentNote === 'not-whole-window' ? 'not known to be subtracted over this whole window' : 'not measured';
    terms.push(term('self-current', `The board's own supply current (${why}; the count may read high)`, toPts(SELF_CURRENT_A.unmeasured * hours), 0));
  }
  // Current gain on throughput.
  const throughput = Math.abs(x.chargeAh) + Math.abs(x.dischargeAh);
  const g = toPts((x.shuntVerified ? CURRENT_GAIN.verified : CURRENT_GAIN.unverified) * throughput);
  terms.push(term('current-gain', 'Shunt value and amplifier gain', g, g));
  if (!x.shuntVerified) caps.push('unverified-shunt');
  // Charge efficiency.
  const e = toPts(CHARGE_EFF_FRACTION * Math.abs(x.chargeAh));
  terms.push(term('charge-eff', 'Charge efficiency', e, e));
  // Capacity: the true change is netDeltaPct / f for f in the capacity range.
  const range = x.capacitySource === 'cca' ? CAPACITY_RANGE.fromCca : CAPACITY_RANGE.rated;
  const net = finite(x.netDeltaPct) ? x.netDeltaPct : 0;
  const more = Math.abs(net) * (1 / range.lo - 1);
  const less = Math.abs(net) * Math.max(0, 1 - 1 / range.hi);
  terms.push(net < 0 ? term('capacity', 'True capacity', more, less) : term('capacity', 'True capacity', less, more));
  // Cold capacity (C7). Unwatched time has no temperature either: the same floor, its own cap.
  const tMinValid = finite(x.tMinC) && !anyInvalid && !anyUnobserved;
  if (!finite(x.tMinC) || anyInvalid) caps.push('temperature-invalid');
  if (anyUnobserved) caps.push('unwatched-time');
  const f = capacityFactor(tMinValid ? (x.tMinC as number) : CAPACITY_FLOOR_C);
  const cold = CAPACITY_COLD_FRACTION * Math.max(0, 1 - f) * Math.abs(net);
  terms.push(term('capacity-cold', 'Capacity lost to cold', cold, cold));

  if (totalS > 0 && outsideS / totalS > COUNTER_OUTSIDE_FRACTION + 1e-12) caps.push('outside-validated-domain');
  const own = itcApplied({ itcCountsPerC: x.cal.itcCountsPerC ?? null, zeroed: x.cal.zeroed === true, zeroTempC: x.cal.zeroTempC ?? null })
    || inOffsetFit(x.cal.deviceId);
  if (!own) caps.push('outside-validated-domain');
  if (x.faultInWindow) caps.push('fault-in-window');
  if (!COUNTER_SKILL_DEMONSTRATED) caps.push('no-skill-vs-baseline');
  return { terms, caps: [...new Set(caps)] };
}

/* ------------------------------------------------------------------ *
 * Health, cranks and end of life
 * ------------------------------------------------------------------ */

/**
 * The per-crank cold-curve width (SOH-6, C11): 0 at 21 °C or warmer, else
 * COLD_CURVE.factor x (cdrTempFactor(T) / cdrTempFactor(21) - 1). The factor (1.0 from OPEN_WORK E45, was 0.5)
 * is an assumption sized to the E44 winter data.
 * A non-finite temperature has no curve to read: Infinity.
 */
export function cdrCurveUncertainty(tC: number): number {
  if (!Number.isFinite(tC)) return Infinity;
  if (tC >= COLD_CURVE.checkedMinC) return 0;
  return COLD_CURVE.factor * (cdrTempFactor(tC) / cdrTempFactor(COLD_CURVE.checkedMinC) - 1);
}

/** P(Bin(n, 0.5) < k). */
function binomBelow(n: number, k: number): number {
  let p = 0;
  let c = 1; // C(n, 0)
  for (let i = 0; i < k; i++) {
    p += c;
    c = (c * (n - i)) / (i + 1);
  }
  return p / 2 ** n;
}

/**
 * Distribution-free rank interval for the median (SOH-8).
 *  n >= 6: the largest k with P(Bin(n, 0.5) < k) <= 0.025, giving x(k) to
 *          x(n-k+1) (n = 10: x(2)..x(9), coverage 97.9 %);
 *  n 3-5:  [min, max], coverage 75 / 87.5 / 93.75 %;
 *  n < 3, or any non-finite r25: null.
 * The lower bound is ranked on r25_i (1 - u_i), the upper on r25_i (1 + u_i).
 * An ABSENT u_i (u shorter than r25s, or undefined) is 0. A SUPPLIED u_i that
 * is NaN, ±Infinity, null or negative refuses (null): cdrCurveUncertainty
 * returns Infinity for a crank with no valid temperature, and that crank's
 * width must withhold the interval, never be dropped to 0 (B1.5 review).
 */
export function medianInterval(
  r25s: readonly number[], u: readonly number[] = [],
): { lo: number; hi: number; k: number; n: number; coverage: number } | null {
  const n = r25s.length;
  if (n < MEDIAN_INTERVAL.minN) return null;
  // A non-finite resistance cannot be ranked: refuse rather than rank around it.
  if (r25s.some((r) => !finite(r))) return null;
  let k = 1;
  if (n >= 6) {
    while (binomBelow(n, k + 1) <= MEDIAN_INTERVAL.alphaPerSide) k++;
  }
  for (let i = 0; i < n; i++) {
    if (i < u.length && u[i] !== undefined && !(finite(u[i]) && u[i] >= 0)) return null;
  }
  const w = (i: number) => (u[i] === undefined ? 0 : u[i]);
  const lows = r25s.map((r, i) => r * (1 - w(i))).sort((a, b) => a - b);
  const highs = r25s.map((r, i) => r * (1 + w(i))).sort((a, b) => a - b);
  return { lo: lows[k - 1], hi: highs[n - k], k, n, coverage: 1 - 2 * binomBelow(n, k) };
}

export interface SohTermArgs {
  /** Precision interval on health (fractions 0..1, from the rank interval). */
  precisionLo: number;
  precisionHi: number;
  /** The health point value, fraction 0..1. */
  value: number;
  /** E45 (d): 'learned' is the battery's own first starts (sohEstimation.learnedReference); `learned` then required. */
  basis: 'rated' | 'baseline' | 'learned';
  /** E45 (d): the learned reference's median R25, its rank interval and how many of its starts were restarts. */
  learned?: { r25: number; r25Lo: number; r25Hi: number; restarts: number } | null;
  ratedCcaSource: 'label' | 'user' | 'catalog-midpoint' | 'barcode-title' | 'none' | null;
  /** The catalogue group's CCA range, when the rating is a catalogue midpoint. */
  groupRange?: { ccaMin: number; ccaMax: number } | null;
  chem: Chemistry | null;
  /** Board temperature at each headline crank (null = invalid). */
  crankTemps: readonly (number | null)[];
  /**
   * The battery's rated CCA and Ah and the device id, checked against SOH_BOX
   * (C11). Absent or null is unknown and counts as OUTSIDE the box: an
   * unknown rating or vehicle cannot be claimed inside the data.
   */
  ratedCca?: number | null;
  ratedAh?: number | null;
  deviceId?: string | null;
  /**
   * 'linear' (default): `value` is the health figure, 2 - R25 / R_ref
   * (firmware 0.40.0). 'ratio': `value` is R_ref / R25 - the implied-CCA
   * fraction of the rating, a comparison row only since 0.40.0.
   */
  form?: 'linear' | 'ratio';
  /**
   * The figure's own R25 / R_ref (linear form). Terms are sized at termRho:
   * held to [1, 2], so a clamped figure keeps the edge width instead of
   * collapsing to an exact 0 % or 100 %.
   */
  rho?: number;
  /** The figure's capture segment (crankSegmentKey). One nothing has checked is outside the validated domain (E10). */
  segment?: string | null;
}

/**
 * Health terms in points (D12's FULL interval: precision + derate +
 * temperature curve + catalogue rating). Caps: `rated-basis` on the rated
 * basis; `no-rating`; `outside-validated-domain` for a non-flooded battery
 * (D17), for a rating, chemistry or device outside SOH_BOX (C11: 640 CCA,
 * 50 Ah, flooded, 733a; unknown counts as outside), for any crank outside
 * 21-67 °C (C11), for a capture segment nothing has checked (E10); `temperature-invalid` for a
 * crank without a valid temperature; `single-observation` for one crank.
 */
export function sohTerms(x: SohTermArgs): Band {
  const v = x.value;
  // ⚠️ ON THE LINEAR SCALE (firmware 0.40.0, OPEN_WORK.md E8) A FRACTION u OF
  // R25 OR R_ref MOVES HEALTH BY rho u = (2 - v) u, NOT v u. Health is
  // 2 - R25 / R_ref, exactly linear in rho, and rho is at least 1: the same
  // resistance scatter is a wider band in points than under the D3 ratio.
  const ratio = x.form === 'ratio';
  const rho = termRho(finite(x.rho) && x.rho > 0 ? x.rho : ratioFromSoh(v));
  // The figure after R25 / R_ref is multiplied by m: the ratio form divides, unclamped (D3's own arithmetic).
  // Linear: sized from the edge figure 2 - rho when v is clamped (termRho), never collapsing to zero width.
  const at = ratio ? v : 2 - rho;
  const scaled = (m: number) => (ratio ? v / m : sohFromRatio(rho * m) - at + v);
  // A symmetric fractional error f in R: f v each side under the ratio (as D3 had it), exact on the linear scale.
  const rTerm = (f: number) => (ratio ? { lo: f * v, hi: f * v } : sohRTerm(v, f, rho));
  const caps: Cap[] = [];
  const terms: Term[] = [
    term('soh-precision', 'Rank interval of the median start', Math.max(0, v - x.precisionLo) * 100, Math.max(0, x.precisionHi - v) * 100),
  ];
  if (x.basis === 'rated') {
    // R_ref scales with the derate d, so R25 / R_ref scales by 0.42 / d. Exact, clamped.
    terms.push(term('derate', 'Rule-of-thumb new-battery resistance (CCA derate 0.35-0.50)',
      Math.max(0, v - scaled(CCA_DERATE / CCA_DERATE_PLAUSIBLE.lo)) * 100,
      Math.max(0, scaled(CCA_DERATE / CCA_DERATE_PLAUSIBLE.hi) - v) * 100));
    caps.push('rated-basis');
  }
  if (x.basis === 'learned') {
    // E45 (d): R_ref is this battery's own first starts. Its rank interval is the set's scatter: R_ref x (1 + f)
    // moves R25 / R_ref by 1 / (1 + f). With restarts in the set the reference can be wrong either way against the
    // battery's rested starts (provenance 'learned-restart-offset'): HIGH by up to LEARNED_REF_HIGH_MAX (E44 on the new
    // Camry battery: restarts up to +8.4 % over that morning's cold start; its rested starts 3.6-7.6 % below the
    // learned reference), so health may be overstated by that - the alert-suppressing side; LOW by up to
    // RESTART_R_BIAS (733a), so health may be understated by that.
    const L = x.learned;
    const ok = L != null && finite(L.r25) && L.r25 > 0 && finite(L.r25Lo) && finite(L.r25Hi) && L.r25Lo > 0 && L.r25Hi >= L.r25Lo;
    const fLo = ok ? Math.max(0, 1 - L!.r25Lo / L!.r25) : Infinity;
    const fHi = ok ? Math.max(0, L!.r25Hi / L!.r25 - 1) : Infinity;
    terms.push(term('learned-scatter', "Spread of this battery's first starts (the learned new-battery resistance)",
      Number.isFinite(fLo) && fLo < 1 ? Math.max(0, v - scaled(1 / (1 - fLo))) * 100 : Infinity,
      Number.isFinite(fHi) ? Math.max(0, scaled(1 / (1 + fHi)) - v) * 100 : Infinity));
    if (!ok || (L!.restarts > 0)) {
      terms.push(term('learned-restart-offset', 'Learned partly from starts within 8 h of a drive (they read up to 8.4 % above or 4.6 % below rested starts)',
        Math.max(0, v - scaled(1 + LEARNED_REF_HIGH_MAX)) * 100, Math.max(0, scaled(1 / (1 + RESTART_R_BIAS)) - v) * 100));
    }
    caps.push('learned-basis');
  }
  const tc = rTerm(HEALTH_TEMP_CURVE_FRACTION);
  terms.push(term('temp-curve', 'CDR temperature curve', tc.lo * 100, tc.hi * 100));
  if (x.ratedCcaSource === 'none') caps.push('no-rating');
  // D16: the rated basis divides by the rating; without a finite one there is no figure.
  if (x.basis === 'rated' && !(finite(x.ratedCca) && x.ratedCca > 0)) caps.push('no-rating');
  if (x.ratedCcaSource === 'catalog-midpoint' || x.ratedCcaSource === 'barcode-title') {
    const r = x.groupRange;
    const frac = r && finite(r.ccaMin) && finite(r.ccaMax) && r.ccaMax + r.ccaMin > 0
      ? Math.abs(r.ccaMax - r.ccaMin) / (r.ccaMax + r.ccaMin) : Infinity;
    const cr = Number.isFinite(frac) ? rTerm(frac) : { lo: Infinity, hi: Infinity };
    terms.push(term('catalog-rating', 'Rating taken from the size group, not the label', cr.lo * 100, cr.hi * 100));
  }
  if (x.chem !== Chemistry.Flooded) caps.push('outside-validated-domain');
  if (isUncheckedSegment(x.segment)) caps.push('outside-validated-domain');
  // C11: the rest of SOH_BOX (its temperature is checked per crank below).
  if (outsideBox({ ...SOH_BOX, tempC: undefined }, {
    cca: x.ratedCca ?? null, ah: x.ratedAh ?? null, chem: x.chem, device: x.deviceId ?? null,
  })) caps.push('outside-validated-domain');
  if (x.crankTemps.some((t) => !finite(t))) caps.push('temperature-invalid');
  if (x.crankTemps.some((t) => finite(t) && outsideBox({ tempC: SOH_BOX.tempC }, { tempC: t }))) caps.push('outside-validated-domain');
  if (x.crankTemps.length <= 1) caps.push('single-observation');
  return { terms, caps: [...new Set(caps)] };
}

/** Crank-resistance terms on one resistance: repeatability and condition (1-sigma), unverified shunt. */
export function crankRTerms(r: number): Band {
  const a = Math.abs(r);
  return {
    terms: [
      { id: 'r-repeat', label: 'Back-to-back repeatability', kind: 'sigma', lo: CRANK_R_SIGMA.repeat * a, hi: CRANK_R_SIGMA.repeat * a, resolved: true },
      { id: 'r25-condition', label: 'Crank-to-crank condition', kind: 'sigma', lo: CRANK_R_SIGMA.condition * a, hi: CRANK_R_SIGMA.condition * a, resolved: true },
    ],
    // The shunt term is unbounded until a reference check: a cap, not a number.
    caps: ['unverified-shunt'],
  };
}

/** The CCA a 25 °C resistance implies over the plausible derate: (12.6 - 7.2) x d / R25, d in [0.35, 0.50]. */
export function impliedCcaRange(r25Ohm: number): { lo: number; hi: number; point: number } | null {
  if (!finite(r25Ohm) || r25Ohm <= 0) return null;
  const span = SOH_REFERENCE_V - SOH_CUTOFF_V;
  return {
    lo: (span * CCA_DERATE_PLAUSIBLE.lo) / r25Ohm,
    hi: (span * CCA_DERATE_PLAUSIBLE.hi) / r25Ohm,
    point: (span * CCA_DERATE) / r25Ohm,
  };
}

/* ------------------------------------------------------------------ *
 * Verdicts against a line
 * ------------------------------------------------------------------ */

/**
 * 'above' when the whole band clears the line (value - U_lo >= line),
 * 'below' when the whole band is under it (value + U_hi < line), otherwise
 * 'inconclusive'. U may be one half-width or {lo, hi}.
 */
export function bandVerdict(value: number, U: number | { lo: number; hi: number }, line: number): 'above' | 'below' | 'inconclusive' {
  const lo = typeof U === 'number' ? U : U.lo;
  const hi = typeof U === 'number' ? U : U.hi;
  if (!finite(value) || !(lo >= 0) || !(hi >= 0)) return 'inconclusive';
  if (value - lo >= line) return 'above';
  if (value + hi < line) return 'below';
  return 'inconclusive';
}
