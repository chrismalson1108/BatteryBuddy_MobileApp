/**
 * A drive's amps and amp-hours with their band (plan B4.2: "Amps and Ah are
 * shown with the band"; TEM-5, SOC-8 on the trip screens).
 *
 * The drive's charge is integrated from the board's log (trips.deriveTrips:
 * trapezoids between neighbouring CHARGING rows of the run - volts at or above
 * CHARGING_VOLTS; a dip row below it is not in the run and is integrated
 * across - at most MAX_GAP_S apart, any pair with a refused row left out). The
 * band covers exactly those intervals, each at the widest band of any logged
 * row inside it (the dip rows' temperatures included). Its band is the same
 * algebra every other current figure uses (bands.ts):
 *  - the current offset, integrated interval by interval over the time the
 *    integral covers, at the widest of the rows' bands - each at its board
 *    temperature when that is a measurement, at the invalid-temperature band
 *    otherwise (currentOffsetBandA: unzeroed
 *    (37.5 µV + 1.2 µV/°C x |T - 25|) / R, ...) - one correlated quantity, so
 *    its parts and rows add linearly (group 'offset');
 *  - the current gain on the throughput the figure counts (3 % until the
 *    shunt is verified, then 2 %; CURRENT_GAIN);
 *  - the caps the offset and the shunt carry (unzeroed-current,
 *    unverified-shunt, temperature-invalid, outside-validated-domain).
 *
 * ⚠️ A NET CHARGE WHOSE BAND SPANS ZERO HAS NO DIRECTION. On an unzeroed
 * channel the offset alone is 0.4 A or more on 733a (B3.4), so a short drive's
 * net can be either sign; `netVerdict` says so and the screen does not claim
 * the alternator "replaced more than the drive used".
 *
 * Pure; __tests__/screensSecondary.smoke.test.tsx and __tests__/history.test.ts
 * (the trip block) cover it.
 */
import { currentOffsetBandA, type OffsetCal } from './bands';
import { isZeroed } from './currentCaveat';
import { coveringAnnotations, type DqAnnotation, type DqKind } from './dataQuality';
import { isImplausibleCurrentSample } from './plausibility';
import { CURRENT_GAIN, type ProvenanceId } from './provenance';
import { combine, LINEAR_FALLBACK, qualify, type Cap, type Qualified, type Term } from './qualifier';
import { calForWindow, type ChargeCal } from './socCharge';
import { CHARGING_VOLTS } from '../device/contract';
import { MAX_GAP_S, type LogPoint, type Trip } from './trips';

const finite = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);

/**
 * The board's calibration as the trip screens hold it (tripParkData.offsetCalFrom): the newest Config's
 * fields plus WHEN each one can have taken effect - the zero (zeroedAtS, socCharge.chargeCalFromSnapshots),
 * the itc (itcAtS) and the shunt check (shuntVerifiedAtS), each the LATEST it can have been made.
 */
export type TripCal = ChargeCal & { itcAtS?: number | null; shuntVerifiedAtS?: number | null };

/**
 * ⚠️ TODAY'S CALIBRATION DOES NOT CALIBRATE AN OLDER DRIVE (B4.2 review). The calibration a drive starting
 * at `fromS` was measured under:
 *  - the zero only when it took effect at or before the drive (socCharge.calForWindow);
 *  - the itc and the shunt check likewise - a time given as null (unknown) counts as not applied, the
 *    wider band; a field with no time given at all (undefined) is taken as the caller passed it;
 *  - with `deviceZeroed` given, a board it does not call zeroed is unzeroed whatever the snapshot says -
 *    zeroed only when both say so, the wider side of a disagreement.
 *
 * ⚠️ deviceZeroed IS A DECIDED VALUE, NEVER THE RAW devices.zeroed COLUMN (OPEN_WORK E38). The column is this
 * phone's own last read and is NULL on a phone that never connected, so passed here it banded a zeroed board's
 * drives as unzeroed on every phone but the one that read it. The app's callers fold the column into `cal`
 * (tripParkData.offsetCalFrom -> zeroState.boardZeroState) and pass nothing here; socHistory passes the screen's
 * decided flag.
 */
export function tripCalAt(cal: TripCal | OffsetCal | null | undefined, fromS: number, deviceZeroed?: number | boolean | null): OffsetCal {
  const c = (cal ?? {}) as TripCal;
  const out: OffsetCal = { ...calForWindow(c, fromS) };
  const applied = (at: number | null | undefined) => at === undefined || (finite(at) && at <= fromS);
  if (out.itcCountsPerC != null && !applied(c.itcAtS)) out.itcCountsPerC = null;
  if (out.shuntVerified === true && !applied(c.shuntVerifiedAtS)) out.shuntVerified = false;
  if (deviceZeroed !== undefined && !isZeroed(deviceZeroed)) out.zeroed = false;
  return {
    shuntMicroOhm: out.shuntMicroOhm, zeroed: out.zeroed, zeroTempC: out.zeroTempC,
    itcCountsPerC: out.itcCountsPerC, shuntVerified: out.shuntVerified, deviceId: out.deviceId,
    // The wording of a forced zero, for a window that began under it (calForWindow); absent otherwise, as ever.
    ...(out.zeroForced === true ? { zeroForced: true } : {}),
  };
}

const OFFSET_LABEL: Partial<Record<ProvenanceId, string>> = {
  'offset-csa-max': 'Current amplifier offset (unzeroed)',
  'offset-adc-max': 'ADC offset (unzeroed)',
  'offset-drift-field': 'Offset drift with temperature (measured on these boards)',
  'offset-drift-envelope': 'Offset drift with temperature (datasheet envelope)',
  'offset-zeroed-floor': 'Offset left after the zero',
  'offset-itc-residual': 'Offset drift left after the tempco correction',
};

export interface TripBands {
  /** Net amp-hours (charge in minus out), its put-in and taken-out parts, each qualified as amp_hours. */
  net: Qualified;
  charge: Qualified;
  discharge: Qualified;
  /** The offset part alone, Ah (what an unzeroed channel adds over this drive). */
  offsetAh: number;
  /** The peak charge current, qualified as amps (offset at that row's temperature, plus the gain). */
  peakCharge: Qualified | null;
  /** 'in' / 'out' when the net band clears zero; 'unknown' when it spans it. */
  netVerdict: 'in' | 'out' | 'unknown';
  /** Run rows of the drive the plausibility guard refused (their current is left out of every figure; = trip.flaggedSamples). */
  refusedRows: number;
  /** The calibration this drive was banded with (tripCalAt at its start): the precision and the caveat follow it. */
  calApplied: OffsetCal;
  /**
   * Live annotations excluding 'current' that overlap the drive (the 2026-10-18 ground test, an install
   * change, a rail, interleaved streams...): its amps are from another measurement setup, or unknown.
   */
  currentExcludedBy: DqKind[];
  /**
   * B4.4 hand-off (OPEN_WORK E4): the current-offset band U, amps, that the drive's MEAN charging current
   * (trip.meanChargingAmps) is judged against by tripAlternatorLow - the largest currentOffsetBandA(cal, T).a
   * over the rows that mean averages (the charging run rows the guard did not refuse, with a finite current),
   * each at its temperature through the same B1.6 verdict as every other band here. The mean of correlated
   * offsets each within its row's band is within the largest of them, so this bounds the mean's offset.
   * Offset only, as alternator_low judges it (alerts.altLowOffsetA). Null when no row enters the mean.
   */
  chargingOffsetA: number | null;
}

/**
 * The bands of a derived drive's amp-hours, from the log rows inside it.
 * `tempValidAt` is the B1.6 verdict on a row's temperature. Absent, no row's
 * temperature counts as measured (the invalid band): pass the phone's verdict.
 */
export function tripBands(
  trip: Pick<Trip, 'startedAt' | 'endedAt' | 'chargeAs' | 'dischargeAs' | 'netAh' | 'peakChargeA'>,
  log: readonly Pick<LogPoint, 'epoch_s' | 'volts' | 'amps' | 'temp_c'>[],
  calIn: TripCal | OffsetCal,
  opts: {
    /** A decided zero flag (never the raw devices.zeroed column, E38); given, a board it does not call zeroed is banded unzeroed (tripCalAt). */
    deviceZeroed?: number | boolean | null;
    tempValidAt?: (epochS: number, tempC: number | null) => boolean;
    /** The device's annotations; with them, currentExcludedBy names the windows that exclude this drive's current. */
    annotations?: readonly DqAnnotation[] | null;
  } = {},
): TripBands {
  // The calibration the drive was measured under, not today's (a zero after the drive does not narrow it).
  const cal = tripCalAt(calIn, trip.startedAt, opts.deviceZeroed);
  const rows = log.filter((p) => p.epoch_s >= trip.startedAt && p.epoch_s <= trip.endedAt).slice().sort((a, b) => a.epoch_s - b.epoch_s);
  const byId = new Map<ProvenanceId, number>();
  const caps = new Set<Cap>();
  let refusedRows = 0;
  let peakRow: (typeof rows)[number] | null = null;
  let chargingOffsetA: number | null = null;
  const tOf = (p: (typeof rows)[number]): number | null => {
    if (!finite(p.temp_c)) return null;
    // No verdict passed: not a measurement (the invalid band), never the raw reading (B4.2 review round 2).
    if (!opts.tempValidAt) return null;
    try { return opts.tempValidAt(p.epoch_s, p.temp_c) ? p.temp_c : null; } catch { return null; }
  };
  const refused = rows.map((p) => isImplausibleCurrentSample(p.volts, p.amps, cal.shuntMicroOhm ?? null));
  // The run deriveTrips integrates: the charging rows (a dip row is integrated across, never into).
  const run: number[] = [];
  for (let i = 0; i < rows.length; i++) if (finite(rows[i].volts) && rows[i].volts >= CHARGING_VOLTS) run.push(i);
  for (let k = 0; k < run.length; k++) {
    const i = run[k];
    const p = rows[i];
    if (refused[i]) { refusedRows += 1; continue; }
    if (finite(p.amps)) {
      const u = currentOffsetBandA(cal, tOf(p)).a;
      if (chargingOffsetA == null || !(u <= chargingOffsetA)) chargingOffsetA = u;
    }
    if (finite(p.amps) && p.amps > 0 && (peakRow == null || p.amps > (peakRow.amps as number))) peakRow = p;
    // The same intervals deriveTrips integrates: each pair of neighbouring run rows, neither refused, at most
    // MAX_GAP_S apart - banded at the widest offset of every logged row from one to the other (the band is
    // convex in temperature, and a dip row's temperature is the board's too).
    if (k === 0 || refused[run[k - 1]]) continue;
    const j = run[k - 1];
    const dt = p.epoch_s - rows[j].epoch_s;
    if (!(dt > 0 && dt <= MAX_GAP_S)) continue;
    let off = currentOffsetBandA(cal, tOf(rows[j]));
    for (let m = j; m <= i; m++) {
      const b = m === j ? off : currentOffsetBandA(cal, tOf(rows[m]));
      for (const c of b.caps) caps.add(c);
      if (b.a > off.a) off = b;
    }
    for (const part of off.parts) byId.set(part.id, (byId.get(part.id) ?? 0) + (part.uV * 1e-6 / off.shuntOhm) * dt / 3600);
  }
  if (!rows.length) for (const c of currentOffsetBandA(cal, null).caps) caps.add(c);
  const verified = cal.shuntVerified === true;
  if (!verified) caps.add('unverified-shunt');
  const gainFrac = verified ? CURRENT_GAIN.verified : CURRENT_GAIN.unverified;
  const offsetTerms: Term[] = [...byId.entries()].map(([id, ah]) => ({
    id, label: OFFSET_LABEL[id] ?? id, kind: 'bound', lo: ah, hi: ah, group: 'offset', resolved: true,
  }));
  const offsetAh = [...byId.values()].reduce((s, x) => s + x, 0);
  const chargeAh = Math.max(0, trip.chargeAs) / 3600;
  const dischargeAh = Math.abs(trip.dischargeAs) / 3600;
  const gain = (ah: number): Term => ({ id: 'current-gain', label: 'Shunt value and amplifier gain', kind: 'bound', lo: gainFrac * ah, hi: gainFrac * ah, resolved: true });
  const capList = [...caps];
  const net = qualify('amp_hours', trip.netAh, [...offsetTerms, gain(chargeAh + dischargeAh)], capList);
  const charge = qualify('amp_hours', chargeAh, [...offsetTerms, gain(chargeAh)], capList);
  const discharge = qualify('amp_hours', dischargeAh, [...offsetTerms, gain(dischargeAh)], capList);
  let peakCharge: Qualified | null = null;
  if (peakRow && finite(peakRow.amps)) {
    const off = currentOffsetBandA(cal, tOf(peakRow));
    const terms: Term[] = off.parts.map((part) => {
      const a = part.uV * 1e-6 / off.shuntOhm;
      return { id: part.id, label: OFFSET_LABEL[part.id] ?? part.id, kind: 'bound', lo: a, hi: a, group: 'offset', resolved: true };
    });
    terms.push({ id: 'current-gain', label: 'Shunt value and amplifier gain', kind: 'bound', lo: gainFrac * peakRow.amps, hi: gainFrac * peakRow.amps, resolved: true });
    peakCharge = qualify('amps', peakRow.amps, terms, [...new Set<Cap>([...off.caps, ...(verified ? [] : ['unverified-shunt' as Cap])])]);
  }
  const half = halfWidth(net);
  const netVerdict: TripBands['netVerdict'] = !finite(half) ? 'unknown'
    : trip.netAh - half > 0 ? 'in' : trip.netAh + half < 0 ? 'out' : 'unknown';
  const dev = cal.deviceId ?? null;
  const currentExcludedBy = dev && opts.annotations?.length
    ? [...new Set(coveringAnnotations(opts.annotations, dev, trip.startedAt, trip.endedAt, 'current').map((a) => a.kind as DqKind))]
    : [];
  return { net, charge, discharge, offsetAh, peakCharge, netVerdict, refusedRows, calApplied: cal, currentExcludedBy, chargingOffsetA };
}

/**
 * The larger half-width of a qualified figure, in its own units - from its
 * terms, so it exists even when the figure is too wide for a tier (a drive's
 * net is still shown with its band; the band is what says it has no sign).
 */
export function halfWidth(q: Qualified): number {
  const u = combine(q.terms, LINEAR_FALLBACK.includes(q.quantity));
  return Math.max(u.lo, u.hi);
}

/** "± 0.42" (two decimals under 1, else one), for a figure's hint. */
export function bandText(q: Qualified, unit: 'Ah' | 'A'): string {
  const h = halfWidth(q);
  if (!finite(h)) return 'band open';
  return `± ${h < 1 ? h.toFixed(2) : h.toFixed(1)} ${unit}`;
}
