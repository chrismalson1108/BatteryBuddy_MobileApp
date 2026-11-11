/**
 * The sentence every amp and amp-hour figure carries about the current
 * channel's offset, and the precision those figures are allowed.
 *
 * ⚠️ EVERY NUMBER HERE COMES FROM THE BAND, NEVER FROM A CAPTION'S OWN
 * CONSTANT (B3.4, plan TEM-6(3)). The captions used to say "up to 200 mA",
 * "a few percent a day" and "8 % a day of 64 Ah" - three figures for one
 * quantity, none of them the measured 9-13 %/day apparent drain on 733a's cool
 * nights. Now the offset is bands.ts currentOffsetBandA at the latest board
 * temperature (plan 4.5: it scales with 1/shunt and with |T - T_ref|), and the
 * percentage is P = 100 x U x 24 / ratedAh points a day of THIS battery.
 * __tests__/oneConstantPerQuantity.test.ts fails if a caption restates one.
 *
 * ⚠️ THE CURRENT CHANNEL HAS NEVER BEEN ZEROED ON REAL HARDWARE (733a). The
 * coulomb counter integrates that offset into a state of charge that looks
 * entirely reasonable throughout. One helper, so the surfaces cannot say
 * different things (W1-079).
 *
 * `zeroed` arrives as the devices.zeroed column (0/1/null) or Config.zeroed
 * (boolean). NULL - a board whose Config was never read - is treated as
 * UNZEROED, because the safe direction is refusing to accuse the car.
 */
import { itcApplied } from '../device/contract';
import { currentOffsetBandA, FORCED_ZERO_HEAD, type OffsetCal } from './bands';
import { fmtMilliamps } from './parasitic';

export function isZeroed(zeroed: number | boolean | null | undefined): boolean {
  return zeroed === 1 || zeroed === true;
}

/** What the sentence needs to be generated from the band. Every field is optional. */
export interface CaveatContext {
  /** The board's calibration (shunt, zero temperature, itc, device id). */
  cal?: OffsetCal | null;
  /** The latest board temperature, °C; absent or null = unknown (the band's |ΔT| = 35 °C). */
  tempC?: number | null;
  /** The battery's rated Ah, for "about P points a day"; absent = the clause is left out. */
  ratedAh?: number | null;
}

const finite = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);

/** "18", "2.4", "0.6": whole points from 10, one decimal below. */
function fmtPoints(p: number): string {
  return p >= 10 ? `${Math.round(p)}` : `${Math.round(p * 10) / 10}`;
}

/**
 * The offset band's half-width for this board at this temperature, amps, and
 * what it is in points of this battery a day (null without a rated Ah).
 */
export function offsetFigure(
  zeroed: number | boolean | null | undefined, ctx: CaveatContext = {},
): { a: number; pointsPerDay: number | null; tempKnown: boolean } {
  const cal: OffsetCal = { ...(ctx.cal ?? {}), zeroed: isZeroed(zeroed) };
  const tempKnown = finite(ctx.tempC);
  const a = currentOffsetBandA(cal, tempKnown ? ctx.tempC : null).a;
  const ah = ctx.ratedAh;
  return { a, pointsPerDay: finite(ah) && ah > 0 ? (100 * a * 24) / ah : null, tempKnown };
}

/**
 * "can be out by up to N mA either way at the current temperature (about P
 * points a day of this battery)", generated from currentOffsetBandA.
 */
export function offsetSentence(zeroed: number | boolean | null | undefined, ctx: CaveatContext = {}): string {
  const f = offsetFigure(zeroed, ctx);
  const where = f.tempKnown
    ? `at the current temperature (${Math.round(ctx.tempC as number)} °C)`
    : 'at an unknown board temperature';
  const per = f.pointsPerDay != null ? ` (about ${fmtPoints(f.pointsPerDay)} points a day of this battery)` : '';
  return `can be out by up to ${fmtMilliamps(f.a)} either way ${where}${per}`;
}

/**
 * The unzeroed caveat sentence, or null once the channel has been zeroed.
 * The figure is the band at the latest board temperature when the caller
 * passes it; without one it is the band's invalid-temperature figure
 * (|ΔT| = 35 °C, bands.ts INVALID_DELTA_T_C), and the sentence says the
 * temperature is unknown.
 */
export function currentCaveat(
  zeroed: number | boolean | null | undefined, ctx: CaveatContext = {},
): string | null {
  if (isZeroed(zeroed)) return null;
  // ⚠️ A FORCED ZERO IS NOT "NEVER ZEROED" (OPEN_WORK E38, review 119-1): the board was zeroed, with the force option, and
  // the band is the unzeroed one all the same. Said as it was; the figure is the same offsetSentence.
  if (ctx.cal?.zeroForced === true) return forcedZeroSentence(ctx);
  return `This monitor's current channel has never been zeroed, so amps and amp-hours ${offsetSentence(zeroed, ctx)}. Run the zero with the vehicle cable off the busbar.`;
}

/**
 * The caveat for a board whose newest zero was FORCED: it was zeroed, with the force option, so the zero is not trusted and
 * the band is the unzeroed one (the same offsetSentence). `ctx.cal.zeroForced` makes currentCaveat say this; callers that
 * already know can call it directly.
 */
export function forcedZeroSentence(ctx: CaveatContext = {}): string {
  return `${FORCED_ZERO_HEAD}: amps and amp-hours ${offsetSentence(false, ctx)}. Re-zero with the vehicle cable off the busbar while the temperature reads normally.`;
}

/**
 * The drift caveat a ZEROED board keeps until its current-offset temperature
 * coefficient (itc) is set: "zeroed at X °C; drifts about N mA per °C away
 * from it until the temperature coefficient is set". N is the band's own
 * slope (1.2 µV/°C over the shunt on the boards in the fit, so 12 mA/°C at
 * 100 µΩ; the C10 envelope elsewhere). null for an unzeroed board (that is
 * currentCaveat's sentence) and once itc is applied.
 */
export function zeroDriftCaveat(cal: OffsetCal | null | undefined, tempC?: number | null): string | null {
  if (!cal || cal.zeroed !== true) return null;
  const known = finite(cal.zeroTempC);
  if (known && itcApplied({ itcCountsPerC: cal.itcCountsPerC ?? null, zeroed: true, zeroTempC: cal.zeroTempC ?? null })) return null;
  // The slope does not depend on T0; a reference T0 gives it when T0 was not recorded.
  const ref: OffsetCal = { ...cal, zeroed: true, zeroTempC: known ? cal.zeroTempC : 25, itcCountsPerC: null };
  const t0 = ref.zeroTempC as number;
  const slopeMa = Math.round((currentOffsetBandA(ref, t0 + 1).a - currentOffsetBandA(ref, t0).a) * 1000);
  const head = known
    ? `Zeroed at ${Math.round(cal.zeroTempC as number)} °C; the current channel drifts about ${slopeMa} mA per °C away from it until the temperature coefficient is set.`
    : `Zeroed, but the zero temperature was not recorded, so the zero cannot be credited; the current channel drifts about ${slopeMa} mA per °C away from it until the temperature coefficient is set.`;
  return `${head} Amps and amp-hours ${offsetSentence(true, { cal, tempC })}.`;
}

/**
 * Amp-hours formatted to the precision the channel can support: one decimal
 * while unzeroed (an offset of a few hundred mA over an hour is a few tenths
 * of an Ah, so the second decimal is noise), two once zeroed.
 */
export function fmtChargeAh(ah: number, zeroed: number | boolean | null | undefined): string {
  return ah.toFixed(isZeroed(zeroed) ? 2 : 1);
}
