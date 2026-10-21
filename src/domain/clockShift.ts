/**
 * A board clock that ran wrong from a reboot to the next time sync, found from
 * the log and the phone's own record of when it set the clock (plan B4.6,
 * TEM-11). Pure: rows, boots and syncs in; shifts out. lib/dq/detectClock.ts
 * turns them into CLOCK_SHIFTED annotations.
 *
 * ⚠️ THE FAULT. On 2026-10-18 733a rebooted on its watchdog at 02:56:44Z (true)
 * and restored its clock from a persisted floor 261 s behind. Every row it
 * logged until the phone next set its clock - 16:27Z, 13.5 hours and 3,279
 * rows later - is stamped 261 s early. The tell is in the log itself: the last
 * row before the sync (board 16:22:54) and the first after it (16:27:25) are
 * 271 s apart in a 10 s cadence, because the sync moved the clock forward by
 * the error (dataset README fault 3).
 *
 * ⚠️ THE TIME BASE (B2.2's review found a consumer that got this wrong). The
 * shift's fromS / toS are BOARD epochs - the stamps the shifted rows carry in
 * the database - like every annotation (domain/dataQuality.ts, and
 * test-support/backtest/types.ts: CLOCK_SHIFTED is the one fixture annotation
 * on the board clock, because it is what maps one clock to the other). The
 * true time of a row inside it is board + offsetS (dataQuality trueEpoch).
 * bootS and settimeS are PHONE (true) epochs. Never compare a true-clock time
 * against fromS / toS without boardEpoch() first.
 *
 * RULE 1 - THE GAP AT THE SYNC (plan B4.6). For each boot B the phone observed
 * (an 'up' row carrying the board's uptime: B = phone time - uptime) and the
 * first time sync S after it, before the next boot:
 *   first = the first row stamped at or after S - 5 s (an 'up' row stands in
 *           for a sync with S - 30 s, see below);
 *   last  = the row before it;
 *   c     = the modal step of the 20 steps ending at last (the cadence);
 *   gap   = first - last.
 * If gap - c > CLOCK_SHIFT_MIN_S, the rows from boot to sync were stamped
 * X = gap - c seconds early: CLOCK_SHIFTED over board [B - X, last], offset X,
 * uncertainty c.
 *
 * ⚠️ ONLY A POSITIVE EXCESS. The plan writes |gap - c| > 30. A gap SHORTER than
 * the cadence is a cadence change at the reconnect (733a 10-11: parked at 60 s,
 * the first row after an OTA reboot 6 s after the last), not a clock that moved
 * backwards - a backwards move leaves no gap at all, it writes over time
 * already logged, and that is INTERLEAVED (streamTracker). On the real data
 * the literal |.| rule fires on 10-11, which the plan's own acceptance says
 * must not.
 *
 * ⚠️ A HOLE IN THE LOG IS NOT A SHIFT. Every sync follows a connect, and a
 * board that was off, rebooting or mid-OTA logged nothing for a while: the gap
 * at the sync is then a hole, and the literal rule fires on 10 of 733a's 16
 * observed boots, 9 of them falsely (B4.6 build notes). So rule 1 decides only when the evidence
 * says the rows before the gap belong to THIS boot:
 *   - the 21 rows that give the cadence lie inside the would-be shifted span
 *     [B - X, last], form ONE stream (streamTracker: cadence, temperature and
 *     quiet-voltage continuity - a post-boot stream written over the pre-boot
 *     one interleaves with it, and the gap after the pre-boot rows is then
 *     downtime, not clock error), and their board span fits inside the boot's
 *     life (S - B): a board can only log as long as it has been up;
 *   - first is stamped no later than S + c + 5 s: the board was logging at the
 *     sync, so the gap ends at the sync, not at some later wake;
 *   - the span [B - X, last] is wholly in the rows handed in, has a row within
 *     max(c, 30 s) of its start (the board logs from boot), and no hole longer
 *     than CLOCK_SPAN_HOLE_S (a log hole, restClock LOG_GAP_S) - a post-boot
 *     stream is continuous.
 * Anything else: no decision. A shift the evidence cannot place is left
 * unannotated rather than re-timing rows that were right.
 *
 * RULE 2 - A POST-BOOT ROW STAMPED BEFORE THE BOOT (plan B4.6). When rule 1
 * does not decide: the stream (streamTracker) holding last began at t0. If it
 * has TRACKER_MIN_ROWS rows or more, began more than CLOCK_SHIFT_MIN_S before
 * B, fits inside the boot's life (last - t0 <= S - B + c), and - re-timed by
 * X = B - t0 - its last row lands at the sync (|last + X - S| <= c + 30 s),
 * then those rows were logged after the boot with a clock X behind: shifted
 * over [t0, last], offset X, uncertainty max(c, 30 s) (the boot-to-first-row
 * latency is not known, so X is a lower bound). The landing check is what
 * keeps a pre-boot stream (correct clock, board then silent until the sync)
 * from reading as a shift: 733a's 10-01 23:38 power-on would otherwise be one.
 *
 * ⚠️ AN 'up' ROW IS A TIME SYNC. Before B4.6 nothing recorded SetTime, but
 * store.ts sends it on every connect BEFORE it reads STATUS and writes 'up', and
 * a failed SetTime aborts the connect, so every 'up' was preceded by a sync in
 * the same connect - a few seconds earlier (on 10-18 at most 7 s: the last
 * behind row maps to true 16:27:15, the 'up' is 16:27:22). An 'up' therefore
 * stands in for S with SETTIME_PROXY_LAG_S of slack. From B4.6 on, the phone
 * records a 'settime' row at the moment itself, which is used when present.
 *
 * REFUSALS (plan B4.6):
 *   - nothing is deleted or overwritten: the result is an interval to annotate;
 *   - no re-timing across a boot the phone did not observe: B must come from an
 *     'up' with an uptime, S must precede the next observed boot, and a sync
 *     with no boot before it decides nothing;
 *   - no decision on fewer than 20 rows (21 rows give the 20 cadence steps).
 */
import { TRACKER_MIN_ROWS, trackStreams, type TrackRow } from './streamTracker';

/** A shift is reported when the gap exceeds the cadence by more than this: 3 x the 10 s cadence, well below 733a's 261 s. */
export const CLOCK_SHIFT_MIN_S = 30;
/** The cadence is the mode of this many steps before the gap (plan B4.6: "the 20 rows before"). */
export const CLOCK_CADENCE_STEPS = 20;
/** first = the first row at or after S - this (plan B4.6). */
export const SETTIME_SLACK_S = 5;
/** An 'up' row stands in for the sync that preceded it in the same connect by up to this much more. */
export const SETTIME_PROXY_LAG_S = 25;
/** A hole longer than this inside the would-be shifted span refuses the decision (restClock LOG_GAP_S). */
export const CLOCK_SPAN_HOLE_S = 1200;
/** Two 'up' reports whose boot instants are this close, plus BOOT_DRIFT_PPM of the uptime, are one boot. */
export const CLOCK_BOOT_SAME_S = 10;
/** Crystal drift allowance when grouping reports of one boot (lib/dq detectBootBurst: 733a measured 11.5 ppm). */
export const CLOCK_BOOT_DRIFT_PPM = 50;

/** The gap rule's evidence guards, as one value for the guard ratchet ('any-change'). */
export const CLOCK_GUARDS = Object.freeze({
  SETTIME_SLACK_S, SETTIME_PROXY_LAG_S, CLOCK_SPAN_HOLE_S, CLOCK_BOOT_SAME_S, CLOCK_BOOT_DRIFT_PPM,
});

/** One 'up' report: phone epoch and the board's uptime at that moment. */
export interface UpReport { epoch_s: number; uptime_ms: number | null }
/** A time sync: a 'settime' row (exact) or an 'up' row (proxy). Phone epoch. */
export interface SetTimeEvent { epoch_s: number; source: 'settime' | 'up' }

export type ClockShiftRule = 'gap' | 'boot-stamp';

export interface ClockShift {
  /** BOARD epochs (the shifted rows' own stamps), inclusive. */
  fromS: number;
  toS: number;
  /** True = board + offsetS inside [fromS, toS]. Positive: the board ran behind. */
  offsetS: number;
  uncertaintyS: number;
  /** PHONE epochs. */
  bootS: number;
  settimeS: number;
  settimeSource: SetTimeEvent['source'];
  rule: ClockShiftRule;
  /** Rule 1 evidence (null for rule 2): the step at the sync and the cadence before it. */
  gapS: number | null;
  cadenceS: number;
  /** Rows stamped inside [fromS, toS]. */
  rows: number;
}

/**
 * The distinct boots the phone observed, ascending (phone epochs): each 'up'
 * with an uptime implies a boot at epoch_s - uptime/1000; reports within
 * CLOCK_BOOT_SAME_S (plus drift) of a boot's earliest report are that boot,
 * timed by its smallest-uptime report.
 */
export function observedBoots(ups: readonly UpReport[]): number[] {
  const rep = ups.filter((u) => u.uptime_ms != null && Number.isFinite(u.uptime_ms) && u.uptime_ms >= 0
    && Number.isFinite(u.epoch_s))
    .map((u) => ({ boot: u.epoch_s - u.uptime_ms! / 1000, up: u.uptime_ms! / 1000 }))
    .sort((a, b) => a.boot - b.boot || a.up - b.up);
  const boots: { boot: number; up: number }[] = [];
  for (const r of rep) {
    const last = boots[boots.length - 1];
    if (last && r.boot - last.boot <= CLOCK_BOOT_SAME_S + CLOCK_BOOT_DRIFT_PPM * 1e-6 * Math.max(r.up, last.up)) {
      if (r.up < last.up) { last.boot = r.boot; last.up = r.up; }
      continue;
    }
    boots.push({ ...r });
  }
  return boots.map((b) => b.boot);
}

/** The modal step (ties: the smaller) of consecutive epochs. */
function modalStep(epochs: readonly number[]): number {
  const counts = new Map<number, number>();
  for (let k = 1; k < epochs.length; k++) {
    const d = epochs[k] - epochs[k - 1];
    counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  let best = NaN;
  let n = -1;
  for (const [d, c] of counts) if (c > n || (c === n && d < best)) { best = d; n = c; }
  return best;
}

/** First index with epoch >= x (rows ascending). */
function lowerBound(rows: readonly { epoch_s: number }[], x: number): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (rows[m].epoch_s < x) lo = m + 1; else hi = m;
  }
  return lo;
}

function countIn(rows: readonly { epoch_s: number }[], from: number, to: number): number {
  return lowerBound(rows, to + 1) - lowerBound(rows, from);
}

/**
 * Every clock shift the evidence places (rules 1 and 2 of the header).
 * `rows` ascending by board epoch_s (volts/amps/temp_c are read only by rule
 * 2's stream tracking); `ups` every 'up' report; `settimes` every sync, both
 * phone epochs.
 */
export function detectClockShift(
  rows: readonly TrackRow[], ups: readonly UpReport[], settimes: readonly SetTimeEvent[],
): ClockShift[] {
  const boots = observedBoots(ups);
  const syncs = settimes.filter((s) => Number.isFinite(s.epoch_s)).slice()
    .sort((a, b) => a.epoch_s - b.epoch_s || (a.source === 'settime' ? -1 : 1));
  const out: ClockShift[] = [];
  if (rows.length <= CLOCK_CADENCE_STEPS) return out;
  let tracked: ReturnType<typeof trackStreams> | null = null;

  for (let bi = 0; bi < boots.length; bi++) {
    const B = boots[bi];
    const next = bi + 1 < boots.length ? boots[bi + 1] : Infinity;
    // The first sync after the boot. A sync before it would have fixed the clock.
    const sync = syncs.find((s) => s.epoch_s >= B && s.epoch_s < next);
    if (!sync) continue;
    const S = sync.epoch_s;
    const probe = S - SETTIME_SLACK_S - (sync.source === 'up' ? SETTIME_PROXY_LAG_S : 0);
    const j = lowerBound(rows, probe);
    if (j < 1) continue;
    const last = rows[j - 1].epoch_s;

    // Rule 1: the gap at the sync.
    const shift = gapRule(rows, j, B, S, sync);
    if (shift) { out.push(shift); continue; }

    // Rule 2: the stream that ends at the sync began before the boot.
    tracked ??= trackStreams(rows);
    const sid = tracked.streamOf[j - 1];
    if (sid < 0) continue;
    // Only the stream's rows up to last: those are the ones the sync could have re-timed.
    const st = tracked.streams[sid].filter((k) => k <= j - 1);
    if (st.length < TRACKER_MIN_ROWS) continue;
    const t0 = rows[st[0]].epoch_s;
    const c = modalStep(st.slice(-CLOCK_CADENCE_STEPS - 1).map((k) => rows[k].epoch_s));
    if (!Number.isFinite(c) || c <= 0) continue;
    if (!(t0 < B - CLOCK_SHIFT_MIN_S)) continue;
    if (last - t0 > S - B + c) continue;
    const X = Math.round(B - t0);
    if (Math.abs(last + X - S) > c + CLOCK_SHIFT_MIN_S) continue;
    out.push({
      fromS: t0, toS: last, offsetS: X, uncertaintyS: Math.max(c, CLOCK_SHIFT_MIN_S),
      bootS: B, settimeS: S, settimeSource: sync.source, rule: 'boot-stamp', gapS: null, cadenceS: c,
      rows: countIn(rows, t0, last),
    });
  }
  return out;
}

function gapRule(rows: readonly TrackRow[], j: number, B: number, S: number, sync: SetTimeEvent): ClockShift | null {
  if (j >= rows.length || j < CLOCK_CADENCE_STEPS + 1) return null;
  const first = rows[j].epoch_s;
  const last = rows[j - 1].epoch_s;
  const window = rows.slice(j - CLOCK_CADENCE_STEPS - 1, j).map((r) => r.epoch_s);
  const c = modalStep(window);
  if (!Number.isFinite(c) || c <= 0) return null;
  const gap = first - last;
  if (!(gap - c > CLOCK_SHIFT_MIN_S)) return null;
  // The board was logging at the sync: the gap ends there.
  if (first > S + c + SETTIME_SLACK_S) return null;
  const X = gap - c;
  const fromS = Math.round(B - X);
  // The cadence rows are this boot's: inside the span, and no longer than the boot has been up.
  if (window[0] < fromS) return null;
  if (last - window[0] > S - B) return null;
  if (trackStreams(rows.slice(j - CLOCK_CADENCE_STEPS - 1, j)).streams.length !== 1) return null;
  // The whole span is in view, starts with a row, and has no log hole.
  if (fromS < rows[0].epoch_s) return null;
  const tol = Math.max(c, CLOCK_SHIFT_MIN_S);
  const i0 = lowerBound(rows, fromS - tol);
  if (i0 >= rows.length || rows[i0].epoch_s > fromS + tol) return null;
  for (let k = Math.max(i0, lowerBound(rows, fromS)) + 1; k < j; k++) {
    if (rows[k].epoch_s - rows[k - 1].epoch_s > CLOCK_SPAN_HOLE_S) return null;
  }
  return {
    fromS, toS: last, offsetS: X, uncertaintyS: c, bootS: B, settimeS: S, settimeSource: sync.source,
    rule: 'gap', gapS: gap, cadenceS: c, rows: countIn(rows, fromS, last),
  };
}
