/**
 * A reading the monitor cannot physically make.
 *
 * ⚠️ 0.0000 V IS NOT A PLAUSIBLE MEASUREMENT: the monitor is POWERED from the
 * node its divider taps, so if it is talking to us at all, B+ is present.
 *
 * It is also distinguishable from a missing sensor, and the distinction is the
 * whole diagnosis. volts() returns NAN when !haveData_, the firmware sends
 * INT32_MIN for that, and the decoder maps it to null. So a numeric exact 0
 * means the ADC answered, the frame passed CRC, and it converted zero counts -
 * the chip and the SPI bus are fine and the fault is in the analog path to
 * AIN1. That is why the comparison is `=== 0` and never `!volts`.
 *
 * ⚠️ CURRENT IS NOT PART OF IT. Engine off, a few tens of mA through a
 * ~100 uOhm shunt is single-digit microvolts, so 0.0000 A at rest is correct
 * and flagging it would cry wolf on every healthy board.
 *
 * Pure so it can be tested on what it decides (cross:X-11 item 4); the
 * diagnostics screen renders the warning when this is true.
 */
export function isImpossibleVoltage(t: { volts: number | null } | null | undefined): boolean {
  return t != null && t.volts === 0;
}
