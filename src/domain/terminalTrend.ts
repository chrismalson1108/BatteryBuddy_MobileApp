/**
 * The vehicle screen's "Terminal voltage, hourly average" series (B5.4, D8).
 *
 * ⚠️ THE CHART NEVER SHOWED THE LAST 14 DAYS. It read sample_rollups only, and
 * rollupAndPrune folds an hour into a rollup only once it is older than
 * now - 14 d (db/index.ts); the newer hours are still raw samples. So the 30-day
 * chart stopped a fortnight ago with nothing saying so. The series now takes
 * the rollups for the hours they cover and averages the raw samples, on the
 * phone, for every other whole hour - with the same row rules rollupAndPrune
 * applies (a plausible epoch, volts at or above MIN_PLAUSIBLE_VOLTS, nothing
 * under a live INTERLEAVED annotation), so an hour reads the same before and
 * after it is folded. An hour still in progress is left out: the chart is of
 * whole hours.
 */
import { exclusionIndex, type DqAnnotation } from './dataQuality';
import { MIN_PLAUSIBLE_VOLTS, PLAUSIBLE_EPOCH_FLOOR } from './plausibility';

export interface TrendHour { t: number; v: number; lo: number; hi: number; fromRaw?: boolean }

const finite = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);

export function terminalTrend(
  rollups: readonly { hour_s: number; v_avg: number; v_min: number; v_max: number }[],
  raw: readonly { epoch_s: number; volts: number }[],
  o: { nowS: number; sinceS: number; annotations?: readonly DqAnnotation[]; deviceId?: string | null },
): TrendHour[] {
  const out = new Map<number, TrendHour>();
  const anns = o.annotations ?? [];
  // A bench supply's voltage is not this battery's: no hour touching a bench session is drawn from its rollup.
  // Indexed once (exclusionIndex: the same answer as coveringAnnotations(...).some(kind)), not filtered per row:
  // this loop runs over every raw row of the chart's window (perf/smooth-screens).
  const benchIdx = o.deviceId && anns.length ? exclusionIndex(anns, o.deviceId, 'time', 'BENCH') : null;
  const interIdx = o.deviceId && anns.length ? exclusionIndex(anns, o.deviceId, 'time', 'INTERLEAVED') : null;
  const benchAt = (from: number, to: number) => benchIdx != null && benchIdx(from, to);
  for (const r of rollups) {
    if (!finite(r.hour_s) || r.hour_s < o.sinceS || !finite(r.v_avg)) continue;
    if (benchAt(r.hour_s, r.hour_s + 3599)) continue;
    out.set(r.hour_s, { t: r.hour_s, v: r.v_avg, lo: r.v_min, hi: r.v_max });
  }
  const nowHour = Math.floor(o.nowS / 3600) * 3600;
  const acc = new Map<number, { sum: number; n: number; lo: number; hi: number }>();
  for (const s of raw) {
    if (!finite(s.epoch_s) || !finite(s.volts) || s.epoch_s < PLAUSIBLE_EPOCH_FLOOR || s.epoch_s < o.sinceS) continue;
    if (s.volts < MIN_PLAUSIBLE_VOLTS) continue;
    const h = Math.floor(s.epoch_s / 3600) * 3600;
    if (h >= nowHour || out.has(h)) continue;
    if (benchAt(s.epoch_s, s.epoch_s)) continue;
    if (interIdx != null && interIdx(s.epoch_s, s.epoch_s)) continue;
    const a = acc.get(h);
    if (a) { a.sum += s.volts; a.n += 1; a.lo = Math.min(a.lo, s.volts); a.hi = Math.max(a.hi, s.volts); }
    else acc.set(h, { sum: s.volts, n: 1, lo: s.volts, hi: s.volts });
  }
  for (const [h, a] of acc) out.set(h, { t: h, v: a.sum / a.n, lo: a.lo, hi: a.hi, fromRaw: true });
  return [...out.values()].sort((x, y) => x.t - y.t);
}
