/**
 * A temperature is printed only when it is a measurement (B5.4, the Simulator
 * check with real data and the cloud off).
 *
 * ⚠️ A STUCK SENSOR STILL HOLDS A FINITE NUMBER. 733a's sensor read 19.625 °C
 * from 10-18 onward, and the rest detail printed "at 20 °C" beside its own
 * "temperature not measured" (D9). The trips list quoted the offset band "at
 * the current temperature (20 °C)" from that same stuck value, and the Falcon's
 * line cited 30 °C from a log that ended on 10-01 (D11) - a stale value is not
 * the current temperature either. Both helpers here only ever withhold: a
 * temperature is shown, or used as "the current temperature", only when the
 * caller's B1.6 verdict says it is a measurement and, for "current", when it
 * is the newest row of a log that is itself current.
 */
import { LOG_GAP_S } from './restClock';

/** What a screen prints in place of a temperature that is not a measurement. */
export const TEMP_NOT_MEASURED_TEXT = 'temperature not measured';

const finite = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);

/**
 * "20 °C" when `tempC` is a measurement (`valid` is the caller's B1.6 verdict:
 * Best.tempValid, loadRestsQualified's tempValidAt, ...), else
 * TEMP_NOT_MEASURED_TEXT. null when there is no temperature at all (nothing to
 * say). `decimals` as the screen prints it.
 */
export function measuredTempText(tempC: number | null | undefined, valid: boolean | null | undefined, decimals = 0): string | null {
  if (!finite(tempC)) return null;
  return valid === true ? `${tempC.toFixed(decimals)} °C` : TEMP_NOT_MEASURED_TEXT;
}

/**
 * The board temperature "right now" for a caption, or null (unknown: the
 * caller then uses the band's invalid-temperature figure and says the
 * temperature is unknown). Only the NEWEST row of the log counts, and only
 * when it is a measurement and within LOG_GAP_S (20 min, the rest
 * clock's "the log is current" bound) at `nowS`. An older valid row is not the
 * current temperature: the trips list used to walk back to the newest valid
 * row, which on a stuck sensor is the last reading before the freeze and on a
 * board that stopped logging is weeks old.
 */
export function currentMeasuredTempC(
  rows: readonly { epoch_s: number; temp_c: number | null }[],
  tempValidAt: (epochS: number, tempC: number | null) => boolean,
  nowS: number,
): number | null {
  let newest: { epoch_s: number; temp_c: number | null } | null = null;
  for (const r of rows) if (finite(r.epoch_s) && (newest == null || r.epoch_s > newest.epoch_s)) newest = r;
  if (!newest || !finite(newest.temp_c)) return null;
  const age = nowS - newest.epoch_s;
  // Either side of now by at most LOG_GAP_S: the board's clock can run a few minutes off the phone's.
  if (!(Math.abs(age) <= LOG_GAP_S)) return null;
  let ok = false;
  try { ok = tempValidAt(newest.epoch_s, newest.temp_c) === true; } catch { ok = false; }
  return ok ? newest.temp_c : null;
}
