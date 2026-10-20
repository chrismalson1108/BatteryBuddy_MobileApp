/**
 * A temperature sensor that has stopped reading, told from the log.
 *
 * ⚠️ FIELD FINDING, 2026-10-20 DATA REVIEW. Board 441d644f733a's P3T1755 has
 * returned exactly 19.625 C since 2026-10-18 11:08Z - 55 h and counting,
 * more than 1,000 samples with the engine running - and the board still
 * flags every one TEMP_VALID. Cranks #85 onward carry that value, and the
 * health headline normalised them with it: nine of the ten cranks behind it
 * were at a temperature nobody measured. Before the freeze the longest natural
 * run of one value was 16 minutes (70 s while charging); an engine bay does
 * not hold a hundredth of a degree through a drive.
 *
 * So a crank's temperature is refused when it sits inside a run of the SAME
 * logged temperature that (a) spans FROZEN_RUN_MIN_S and (b) contains at least
 * FROZEN_ENGINE_MIN_S of the engine running. Refusing tightens the health gate
 * (measurementRefusal 'temp-frozen'); it never invents a temperature.
 *
 * ⚠️ THE ENGINE IS REQUIRED, NOT JUST TIME. A parked car in a heated garage can
 * hold a working sensor inside one 0.0625 C step for hours; a drive cannot.
 * Every crank is followed by its own drive, so a frozen crank's run gains
 * engine time as soon as that drive is in the log.
 *
 * Pure; __tests__/frozenTemp.test.ts. The log is read by lib/tempHealth.ts.
 */
import { CHARGING_VOLTS } from '../device/contract';

/** A run must last at least this long to count as frozen. */
export const FROZEN_RUN_MIN_S = 2 * 3600;
/** ...with the engine running for at least this long inside it. */
export const FROZEN_ENGINE_MIN_S = 10 * 60;
/** Two logged temperatures are "the same" within this (samples keep 2 decimals; the sensor LSB is 0.0625 C). */
export const SAME_TEMP_C = 0.02;
/**
 * How far either side of a crank the log is read. The run (and its engine
 * time) can only be seen inside this window, so it is a day each way: a
 * frozen crank whose own drive was short still meets another drive.
 */
export const FROZEN_LOOK_S = 24 * 3600;

export interface TempRow { epoch_s: number; temp_c: number | null; volts: number }

export interface FrozenRun { fromS: number; toS: number; tempC: number; engineS: number }

/**
 * The run of identical logged temperatures around `atS` whose value is `tempC`,
 * if it qualifies as frozen; null otherwise. Rows with no temperature are
 * skipped, not run-breakers (the stuck board logged nulls mid-freeze).
 */
export function frozenRunAround(rows: TempRow[], atS: number, tempC: number): FrozenRun | null {
  if (!Number.isFinite(atS) || !Number.isFinite(tempC)) return null;
  const xs = rows
    .filter((r) => r.temp_c != null && Number.isFinite(r.temp_c) && Number.isFinite(r.epoch_s))
    .sort((a, b) => a.epoch_s - b.epoch_s);
  if (!xs.length) return null;
  const same = (r: TempRow) => Math.abs(r.temp_c! - tempC) <= SAME_TEMP_C;
  // The logged row nearest the crank must itself carry the crank's value.
  let i = 0;
  for (let k = 1; k < xs.length; k++) if (Math.abs(xs[k].epoch_s - atS) < Math.abs(xs[i].epoch_s - atS)) i = k;
  if (!same(xs[i])) return null;
  let lo = i;
  let hi = i;
  while (lo > 0 && same(xs[lo - 1])) lo--;
  while (hi < xs.length - 1 && same(xs[hi + 1])) hi++;
  const fromS = xs[lo].epoch_s;
  const toS = xs[hi].epoch_s;
  // Engine time inside the run: the gaps that follow a charging-voltage row.
  let engineS = 0;
  for (let k = lo; k < hi; k++) {
    if (xs[k].volts >= CHARGING_VOLTS) engineS += Math.min(xs[k + 1].epoch_s - xs[k].epoch_s, 5 * 60);
  }
  return toS - fromS >= FROZEN_RUN_MIN_S && engineS >= FROZEN_ENGINE_MIN_S ? { fromS, toS, tempC, engineS } : null;
}

/** One hourly rollup, for cranks whose raw samples the phone has already pruned. */
export interface TempHour { hour_s: number; temp_avg: number | null; v_max: number; n: number }

/**
 * The same test on hourly rollups: the crank's hour and its neighbours all
 * averaging the crank's temperature for FROZEN_RUN_MIN_S or more with the
 * engine running in at least one of them (an hourly AVERAGE of a working
 * sensor never repeats to a hundredth through a drive).
 */
export function frozenHoursAround(hours: TempHour[], atS: number, tempC: number): FrozenRun | null {
  const xs = hours
    .filter((h) => h.temp_avg != null && Number.isFinite(h.temp_avg) && h.n > 0)
    .sort((a, b) => a.hour_s - b.hour_s);
  const at = Math.floor(atS / 3600) * 3600;
  const i = xs.findIndex((h) => h.hour_s === at);
  if (i < 0) return null;
  const same = (h: TempHour) => Math.abs(h.temp_avg! - tempC) <= SAME_TEMP_C;
  if (!same(xs[i])) return null;
  let lo = i;
  let hi = i;
  while (lo > 0 && xs[lo - 1].hour_s === xs[lo].hour_s - 3600 && same(xs[lo - 1])) lo--;
  while (hi < xs.length - 1 && xs[hi + 1].hour_s === xs[hi].hour_s + 3600 && same(xs[hi + 1])) hi++;
  const span = xs[hi].hour_s + 3600 - xs[lo].hour_s;
  const engine = xs.slice(lo, hi + 1).some((h) => h.v_max >= CHARGING_VOLTS);
  return span >= FROZEN_RUN_MIN_S && engine ? { fromS: xs[lo].hour_s, toS: xs[hi].hour_s + 3600, tempC, engineS: 3600 } : null;
}
