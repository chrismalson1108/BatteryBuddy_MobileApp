/**
 * The current a parked car is ACTUALLY drawing, not the one it drew this second.
 *
 * ⚠️ LOCKING OR UNLOCKING THE CAR MOVES THE CURRENT, AND THAT IS NOT A FAULT.
 * Luke, 2026-09-28: "current jumps when locking/unlocking the car". The body
 * controller, lock actuators and courtesy lights wake for a second or two, so
 * a parked car's draw spikes by hundreds of milliamps to amps and falls back.
 * The parasitic-drain and sensor-fault rules were judged on ONE telemetry
 * sample, and resolveMissingAlerts withdraws an alert on the next pass that
 * no longer sees it - so a key fob press could raise "something is draining
 * the battery", clear it, and raise it again with a fresh notification.
 *
 * Both rules are about a SUSTAINED condition (a draw that flattens a battery
 * over days; a zero that has drifted for good), so both now read the median
 * over the last minute. A median ignores a spike shorter than half the window
 * outright, rather than averaging it into a smaller wrong number, and still
 * follows a real change in draw within half a minute.
 */

export const WINDOW_MS = 60_000;
/** Less history than this and there is no verdict - silence, not a guess. */
export const MIN_COVERAGE_MS = 45_000;

export class CurrentWindow {
  private pts: { t: number; a: number }[] = [];

  push(tMs: number, amps: number): void {
    if (!Number.isFinite(amps)) return;
    // A clock that stepped backwards invalidates the window's ordering.
    const last = this.pts[this.pts.length - 1];
    if (last && tMs < last.t) this.pts = [];
    this.pts.push({ t: tMs, a: amps });
    const cutoff = tMs - WINDOW_MS;
    while (this.pts.length && this.pts[0].t < cutoff) this.pts.shift();
  }

  reset(): void { this.pts = []; }

  /** Median amps over the window, or null when it does not cover enough time. */
  median(nowMs: number): number | null {
    const live = this.pts.filter((p) => p.t >= nowMs - WINDOW_MS && p.t <= nowMs);
    if (live.length < 3 || live[live.length - 1].t - live[0].t < MIN_COVERAGE_MS) return null;
    // ⚠️ AND IT MUST BE CURRENT. A window whose newest sample is stale is a
    // link that dropped, and the last minute before a drop is not "now".
    if (nowMs - live[live.length - 1].t > 10_000) return null;
    const s = live.map((p) => p.a).sort((x, y) => x - y);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
}
