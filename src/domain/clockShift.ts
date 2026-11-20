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
 * uncertainty c - or the largest of the last CLOCK_UNCERTAINTY_STEPS steps
 * before the gap, if larger (the cadence changed just before the sync).
 *
 * ⚠️ KNOWN OVER-REACH (B4.6 review). [B - X, last] also covers any pre-boot
 * rows stamped in [B - X, end of the pre-boot stream] - rows that had the
 * right clock and that trueEpoch moves by X. The INTERLEAVED annotation
 * (streamTracker) masks them only where each stream has 3+ rows in the
 * overlap. On 733a 10-18 that is 5 rows, all under the INTERLEAVED seed. Rule 3 (below) is tried first and splits
 * its interval run by run, so the over-reach is left only where rule 3 lacks its evidence (a boot row with no
 * temperature, 0.34.0+); on every board's history to 2026-11-20 only 733a 10-18 reaches rule 1.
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
 * over [t0, last], offset X, uncertainty max(c, 30 s, the last few steps) (the
 * boot-to-first-row latency is not known, so X is a lower bound). The stream's
 * start must be in view: a stream beginning within one cadence of the first
 * row handed in decides nothing (t0 would be where the load began). The
 * landing check is what keeps a pre-boot stream (correct clock, board then silent until the sync)
 * from reading as a shift: 733a's 10-01 23:38 power-on would otherwise be one.
 *
 * ⚠️ A FALSE RULE-2 PLACEMENT IS NOT BOUNDED BY ONE CADENCE. The gap rule's
 * error is at most about a cadence (X is measured from the gap itself). Rule
 * 2's is not: its known limit (pinned in clockShift.test.ts) is a right-clock
 * pre-boot stream that goes silent about one boot-life before the sync, with
 * no row after the sync yet - it fits, lands, and is indistinguishable from a
 * post-boot stream stamped behind. Those CORRECT rows are then re-timed by the
 * whole X = B - t0, which can be hours. detectClock never proposes over a
 * stored CLOCK_SHIFTED row (live or retracted), so a later rule-1 decision
 * from the post-sync rows cannot correct it; only an owner retraction can.
 * It arises only when rule 1 does not decide (rule 1 is tried first).
 *
 * RULE 3 - THE FLOOR-STAMPED ROWS OF A POWER-LOSS BOOT (detectClock v2, OPEN_WORK.md E44/E45; tried FIRST). A
 * board that loses power restores its clock from the persisted floor (Clock.cpp begin: the newest time it is sure
 * has passed - the last SetTime, or the ten-minute advance after it) and stamps every row from that floor until the
 * phone's SetTime (Store.cpp buildRow stamps epochNow() with no synced flag). Those rows land among rows already
 * logged - or in the hole after them - minutes to days before the boot. Rules 1 and 2 need 20 rows and one stream
 * up to the sync; these blocks are 1-75 rows written over a right-clock stream, and rule 1's interval [B - X, last]
 * re-timed the right-clock rows inside it as well (1c8f5733ce4a 2026-11-10: 15 of them, +4,936 s). The evidence:
 *   - the boot row: since 0.34.0 the first row of every boot carries no temperature (the sensor's median is not
 *     ready). The latest such row stamped in [Sp, B - CLOCK_SHIFT_MIN_S), Sp the last sync before the boot (the
 *     floor is never older), walked back over the same boot's rows (no temperature, within FLOOR_BOOT_ROW_RUN_S,
 *     within 30 mV);
 *   - refused when the boot logged its own first row on the TRUE clock (a row with no temperature stamped in
 *     [B - 2, B + FLOOR_BOOT_ROW_REACH_S]: the clock carried through), when the boot row continues the stream
 *     before it (one cadence, same voltage: a sensor reading nothing, not a boot), and when three floor rows or more
 *     have no temperature at all;
 *   - refused too when the boot row is a dropout inside a continuous stream: on cadence after the row before it
 *     and before the row after it, and continuous with both under the tracker's rules (E45 review construction on
 *     real ce4a 2026-11-19 drive rows, dqFloorStamp.test.ts);
 *   - the floor rows: every row from the boot row to boot row + (S - B) + FLOOR_LIFE_SLACK_S goes to the floor
 *     stream or to the right-clock stream it was written over (seeded by the last row before the boot row with a
 *     temperature), whichever it continues more cheaply under the tracker's own rules (1.5 C; 30 mV between quiet
 *     rows; cost = cadence error + dV / 5 mV + dT / 0.1 C). A row neither can take refuses the decision. When no
 *     right-clock row seeds G (none with a temperature in the TRACKER_ACTIVE_S before the boot row), every floor
 *     step must sit on a firmware cadence (+/- 3 s), the boot's run of temperature-less rows excepted, or nothing is
 *     decided (E45 review: cfae 2026-10-29 17:05:48 took two rows of the previous boot);
 *   - the floor stream reaches the sync: (S - B) minus its span is at most one parked cadence (+ 3 s, + the 'up'
 *     proxy's lag) - the board logs until the SetTime;
 *   - X: when the first row after the sync comes within c + 5 s of it, X = (first - last floor row) - c, and it must
 *     lie within one cadence of what the boot allows, [B - t0, S - last]; otherwise X = B - t0 (the boot row was
 *     logged after the boot), uncertainty the width of that range. The first row after the sync, if it comes within
 *     a parked cadence, must continue the floor stream's temperature (1.5 C).
 * OUTPUT: one shift per RUN of consecutive floor rows (board order), each starting at its first row's own stamp -
 * so no row the classification gives to the right-clock stream is inside a CLOCK_SHIFTED interval, and trueEpoch
 * moves only the rows it calls floor rows. The classification is greedy and can be wrong: a right-clock row that
 * continues the floor stream more cheaply than its own is moved with it (the two guards above narrow this; it is
 * not excluded). detectClock
 * writes them without snapS (runs 10 s apart would otherwise merge over the rows between them).
 * WHAT IT CANNOT SEE: a board whose first row has a temperature (before 0.34.0); a boot the phone never observed (no
 * 'up' with an uptime); a floor run longer than the observed boot's life (a power-on boot the phone missed, then a
 * WDT reset it saw, the clock carried through: only the rows within S - B of the boot row are covered); floor rows
 * the cloud dropped because they shared a second with a right-clock row (samples key on (device_id, epoch_s)).
 * On every board's full history (to 2026-11-20) it decides the four E44 blocks (ce6a 11-17 x2, ce4a 11-10, cfae
 * 11-10 x2, cfae 11-16) and older bench / install blocks on 733a, ce6a and cfae (10-26..11-05), each inspected on the
 * raw rows (the PR lists them). In-sample: the rule was written from these windows. A phone usually has no row
 * right after the sync when it judges, so it takes X from the boot (B - t0): 1-20 s less precise than the gap, within
 * the stated uncertainty.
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
 *   - no decision on fewer than 20 rows (21 rows give the 20 cadence steps) by rules 1 and 2; rule 3 decides on
 *     a boot row and the boot's own life instead (its refusals are in its section).
 */
import { CHARGING_VOLTS } from '../device/contract';
import { REST } from './chemistry';
import {
  TRACKER_ACTIVE_S, TRACKER_CADENCES_S, TRACKER_CADENCE_TOL_S, TRACKER_MIN_ROWS, TRACKER_QUIET_V_TOL, TRACKER_TEMP_TOL_C,
  trackStreams, type TrackRow,
} from './streamTracker';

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

/**
 * How far back the runner may reach for one boot-to-sync span (lib/dq
 * clockContextFrom): a boot first observed more than this before its sync is
 * judged on the samples it has, and rule 1 then refuses (the span start is not
 * in view). A reach, not a guard: shorter misses shifts, it never invents one.
 */
export const CLOCK_CONTEXT_MAX_S = 7 * 86_400;
/** Samples loaded before the would-be span start: rule 1's row-near-start check and rule 2's stream start need them. */
export const CLOCK_CONTEXT_MARGIN_S = 3600;
/** uncertainty_s is at least the largest of this many steps before the gap (a cadence change just before the sync). */
export const CLOCK_UNCERTAINTY_STEPS = 3;

/** The gap rule's evidence guards, as one value for the guard ratchet ('any-change'). */
export const CLOCK_GUARDS = Object.freeze({
  SETTIME_SLACK_S, SETTIME_PROXY_LAG_S, CLOCK_SPAN_HOLE_S, CLOCK_BOOT_SAME_S, CLOCK_BOOT_DRIFT_PPM,
});

/**
 * Rule 2's landing tolerance: the shifted stream's last row, moved by X, must
 * land within `cadences` x c + `extraS` of the sync S (c = the stream's own
 * cadence). One value for the guard ratchet ('any-change'): wider accepts more
 * placements, and a false placement moves correct rows by the whole X (header).
 */
export const CLOCK_RULE2_LANDING = Object.freeze({ cadences: 1, extraS: CLOCK_SHIFT_MIN_S });

/**
 * Rule 3 (floor-stamp, v2): the boot's own first row on the TRUE clock would be stamped within this of the boot. A
 * row with no temperature (the board's boot row: the sensor's median is not ready) stamped in [B - 2, B + this] says
 * the clock was right across the boot, and rule 3 decides nothing. Firmware writes its first row at the first poll of
 * every boot (Store.cpp "ONE ROW AT THE FIRST POLL OF EVERY BOOT"); the boots below logged it 1.4-20 s after the boot.
 */
export const FLOOR_BOOT_ROW_REACH_S = 60;
/**
 * Rule 3: a row with no temperature this close before the latest one, continuous with it in voltage, is the same
 * boot's earlier row (cfae 2026-11-10 21:39:53 and :58, 5 s apart): the boot row is the earlier one. One 10 s
 * cadence plus the tracker's 3 s.
 */
export const FLOOR_BOOT_ROW_RUN_S = TRACKER_CADENCES_S[0] + TRACKER_CADENCE_TOL_S;
/** Rule 3: the floor-stamped rows span at most the boot's life to its sync (S - B) plus this. */
export const FLOOR_LIFE_SLACK_S = 2;

/** Rule 3's evidence constants, as one value for the guard ratchet ('any-change'). */
export const CLOCK_FLOOR_STAMP = Object.freeze({ FLOOR_BOOT_ROW_REACH_S, FLOOR_BOOT_ROW_RUN_S, FLOOR_LIFE_SLACK_S });

/** One 'up' report: phone epoch and the board's uptime at that moment. */
export interface UpReport { epoch_s: number; uptime_ms: number | null }
/** A time sync: a 'settime' row (exact) or an 'up' row (proxy). Phone epoch. */
export interface SetTimeEvent { epoch_s: number; source: 'settime' | 'up' }

export type ClockShiftRule = 'gap' | 'boot-stamp' | 'floor-stamp';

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

/** The largest step between consecutive epochs (0 for fewer than two). */
function maxStep(epochs: readonly number[]): number {
  let m = 0;
  for (let k = 1; k < epochs.length; k++) m = Math.max(m, epochs[k] - epochs[k - 1]);
  return m;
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

/** An observed boot and the first sync after it (before the next observed boot). */
export interface BootSync {
  /** PHONE epochs. */
  bootS: number;
  sync: SetTimeEvent;
  /** first = the first row at or after this (S - SETTIME_SLACK_S, less SETTIME_PROXY_LAG_S for an 'up'). */
  probeS: number;
}

/** Every observed boot that has a sync of its own, ascending. */
export function bootSyncs(ups: readonly UpReport[], settimes: readonly SetTimeEvent[]): BootSync[] {
  const boots = observedBoots(ups);
  const syncs = settimes.filter((s) => Number.isFinite(s.epoch_s)).slice()
    .sort((a, b) => a.epoch_s - b.epoch_s || (a.source === 'settime' ? -1 : 1));
  const out: BootSync[] = [];
  for (let bi = 0; bi < boots.length; bi++) {
    const B = boots[bi];
    const next = bi + 1 < boots.length ? boots[bi + 1] : Infinity;
    // The first sync after the boot. A sync before it would have fixed the clock.
    const sync = syncs.find((s) => s.epoch_s >= B && s.epoch_s < next);
    if (!sync) continue;
    out.push({ bootS: B, sync, probeS: sync.epoch_s - SETTIME_SLACK_S - (sync.source === 'up' ? SETTIME_PROXY_LAG_S : 0) });
  }
  return out;
}

/**
 * The boot-to-sync spans a detector run must still be able to judge: every
 * observed boot whose first sync is at or after `sinceS` (the judged window's
 * start). lib/dq loads samples back to each span's start for detectClock, so
 * a run that could not decide - no row after the sync on the phone yet - does
 * not lose the boot when the window mark moves past the backlog (B4.6 review).
 * The sync is a phone epoch and sinceS a board one; on a clock that ran
 * behind, every pre-sync row is stamped before S, so a sync whose post-sync
 * rows are not yet judged is never before sinceS.
 */
export function bootSyncsToJudge(ups: readonly UpReport[], settimes: readonly SetTimeEvent[], sinceS: number): BootSync[] {
  return bootSyncs(ups, settimes).filter((p) => p.sync.epoch_s >= sinceS);
}

/**
 * Where the samples for one span must start (board epoch): its last row
 * before the sync, less the boot's life (S - B, at most CLOCK_CONTEXT_MAX_S),
 * less CLOCK_CONTEXT_MARGIN_S. On a clock X behind, the span is
 * [B - X, last] and last = S - X - (up to a cadence), so this is the span's
 * start less the margin. `lastBeforeProbe`: the board stamp of the newest row
 * stamped before probeS.
 */
export function spanContextFrom(p: BootSync, lastBeforeProbe: number): number {
  return lastBeforeProbe - Math.min(Math.max(0, p.sync.epoch_s - p.bootS), CLOCK_CONTEXT_MAX_S) - CLOCK_CONTEXT_MARGIN_S;
}

/**
 * Every clock shift the evidence places (rules 1 and 2 of the header).
 * `rows` ascending by board epoch_s (volts/amps/temp_c are read only by rule
 * 2's stream tracking); `ups` every 'up' report; `settimes` every sync, both
 * phone epochs.
 */
export function detectClockShift(
  rows: readonly TrackRow[], ups: readonly UpReport[], settimes: readonly SetTimeEvent[],
  rawRows: readonly TrackRow[] = rows,
): ClockShift[] {
  const out: ClockShift[] = [];
  let tracked: ReturnType<typeof trackStreams> | null = null;
  const syncTimes = settimes.map((s) => s.epoch_s).filter((t) => Number.isFinite(t)).sort((a, b) => a - b);

  for (const { bootS: B, sync, probeS: probe } of bootSyncs(ups, settimes)) {
    const S = sync.epoch_s;
    // Rule 3 first (v2, OPEN_WORK E45): the pre-sync rows of a power-loss boot, stamped from the floor, run by run.
    const floor = floorStampRule(rawRows, B, sync, probe, syncTimes);
    if (floor.length) { out.push(...floor); continue; }
    if (rows.length <= CLOCK_CADENCE_STEPS) continue;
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
    // The stream's start must be in view: one that begins at (or within a cadence of) the first row
    // handed in may have begun earlier, and X = B - t0 would then come from where the load started.
    if (t0 - rows[0].epoch_s <= c) continue;
    if (!(t0 < B - CLOCK_SHIFT_MIN_S)) continue;
    if (last - t0 > S - B + c) continue;
    const X = Math.round(B - t0);
    if (Math.abs(last + X - S) > CLOCK_RULE2_LANDING.cadences * c + CLOCK_RULE2_LANDING.extraS) continue;
    const tail = st.slice(-CLOCK_UNCERTAINTY_STEPS - 1).map((k) => rows[k].epoch_s);
    out.push({
      fromS: t0, toS: last, offsetS: X, uncertaintyS: Math.max(c, CLOCK_SHIFT_MIN_S, maxStep(tail)),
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
    fromS, toS: last, offsetS: X, uncertaintyS: Math.max(c, maxStep(window.slice(-CLOCK_UNCERTAINTY_STEPS - 1))), bootS: B, settimeS: S, settimeSource: sync.source,
    rule: 'gap', gapS: gap, cadenceS: c, rows: countIn(rows, fromS, last),
  };
}

const isNullTemp = (r: TrackRow) => r.temp_c == null || !Number.isFinite(r.temp_c);
const quietRow = (r: TrackRow) => r.volts != null && r.volts < CHARGING_VOLTS
  && (r.amps == null || Math.abs(r.amps) < REST.currentThresholdA);
/** Two rows of one supply: voltages within TRACKER_QUIET_V_TOL whatever the current (a boot's rows seconds apart). */
const sameSupply = (a: TrackRow, b: TrackRow) => a.volts != null && b.volts != null && Math.abs(a.volts - b.volts) <= TRACKER_QUIET_V_TOL;
/**
 * Can `r` follow `l` in one stream? The tracker's continuity rules (streamTracker step 1) without its cadence: a
 * measured temperature within TRACKER_TEMP_TOL_C, and between two quiet rows a voltage within TRACKER_QUIET_V_TOL.
 * Returns the tracker's cost (cadence error + dV / 5 mV + dT / 0.1 C), or Infinity.
 */
function followCost(l: TrackRow, r: TrackRow): number {
  const dt = r.epoch_s - l.epoch_s;
  if (dt <= 0) return Infinity;
  const tl = isNullTemp(l) ? null : l.temp_c!;
  const tr = isNullTemp(r) ? null : r.temp_c!;
  if (tl != null && tr != null && Math.abs(tr - tl) > TRACKER_TEMP_TOL_C) return Infinity;
  const dv = l.volts != null && r.volts != null ? Math.abs(r.volts - l.volts) : 0;
  if (quietRow(l) && quietRow(r) && dv > TRACKER_QUIET_V_TOL) return Infinity;
  const c = Math.min(...TRACKER_CADENCES_S.map((k) => Math.abs(dt - k)));
  return c + dv / 0.005 + (tl != null && tr != null ? Math.abs(tr - tl) / 0.1 : 0);
}

/**
 * RULE 3 - THE FLOOR-STAMPED ROWS OF A POWER-LOSS BOOT (v2, OPEN_WORK.md E44/E45). See the header section
 * "RULE 3". `rows` every log row (board epochs, ascending, temperatures as logged - a missing one is the boot row's
 * signature); B and the sync S are phone epochs; `syncTimes` every sync, ascending. Returns one shift per run of
 * consecutive floor-stamped rows, never spanning a row on the true clock; [] when the evidence does not place them.
 */
export function floorStampRule(
  rows: readonly TrackRow[], B: number, sync: SetTimeEvent, probe: number, syncTimes: readonly number[],
): ClockShift[] {
  const S = sync.epoch_s;
  // The floor is at least the last sync before the boot (every SetTime saves it): the rows lie after it.
  let Sp = -Infinity;
  for (const t of syncTimes) { if (t < B) Sp = t; else break; }
  if (!Number.isFinite(Sp)) return [];
  // The boot's own first row on the true clock: then the clock was right across the boot.
  const i0 = lowerBound(rows, B - 2);
  for (let k = i0; k < rows.length && rows[k].epoch_s <= B + FLOOR_BOOT_ROW_REACH_S; k++) if (isNullTemp(rows[k])) return [];
  // The boot row: the latest row with no temperature in [Sp, B - CLOCK_SHIFT_MIN_S), walked back to the earliest of
  // its run (rows with no temperature, each within FLOOR_BOOT_ROW_RUN_S of the next and continuous with it).
  let t0i = -1;
  for (let k = lowerBound(rows, B - CLOCK_SHIFT_MIN_S) - 1; k >= 0 && rows[k].epoch_s >= Sp; k--) {
    if (isNullTemp(rows[k])) { t0i = k; break; }
  }
  if (t0i < 0) return [];
  const latest = rows[t0i].epoch_s;
  for (let k = t0i - 1; k >= 0 && latest - rows[k].epoch_s <= FLOOR_BOOT_ROW_RUN_S && rows[k].epoch_s >= Sp; k--) {
    if (!isNullTemp(rows[k])) continue;
    if (!sameSupply(rows[k], rows[t0i])) break;
    t0i = k;
  }
  const t0 = rows[t0i].epoch_s;
  // The boot row does not continue the stream before it: a row with no temperature one cadence after the row before
  // it, at the same voltage, is that stream's own row (a sensor that reads nothing - 1c8f5733ce6a 2026-10-29 00:53:03,
  // every temperature missing for hours), not a boot.
  const prev = t0i > 0 ? rows[t0i - 1] : null;
  if (prev && t0 - prev.epoch_s <= TRACKER_ACTIVE_S && sameSupply(prev, rows[t0i])
    && Math.min(...TRACKER_CADENCES_S.map((k) => Math.abs(t0 - prev.epoch_s - k))) <= TRACKER_CADENCE_TOL_S) return [];
  // ...nor a row without a temperature embedded in a continuous stream: one cadence after the row before it and one
  // before the row after it, continuous under the tracker's rules across it (E45 review: a sensor dropout during a
  // drive, 1c8f5733ce4a 2026-11-19 15:19:31, picked as the boot row of a later reset, re-timed 7 right-clock rows).
  const next = t0i + 1 < rows.length ? rows[t0i + 1] : null;
  const onCad = (a: TrackRow, b: TrackRow) => Math.min(...TRACKER_CADENCES_S.map((k) => Math.abs(b.epoch_s - a.epoch_s - k)))
    <= TRACKER_CADENCE_TOL_S;
  if (prev && next && onCad(prev, rows[t0i]) && onCad(rows[t0i], next) && followCost(prev, rows[t0i]) < Infinity
    && followCost(rows[t0i], next) < Infinity && followCost(prev, next) < Infinity) return [];
  // Every row from the boot row to the end of the boot's life on the floor clock is the floor stream (St) or the
  // right-clock stream it was written over (G): each goes to the one it continues, more cheaply. A row neither can
  // take is a row the evidence cannot place, and nothing is decided.
  const end = t0 + (S - B) + FLOOR_LIFE_SLACK_S;
  const isSt: boolean[] = [];
  const idx: number[] = [];
  let st = rows[t0i];
  // G is seeded by the newest row before the boot row with a measured temperature (a row without one just before it
  // is another boot's row, not the stream that was written over: 1c8f5733cfae 2026-10-29 17:24:17).
  let g: TrackRow | null = null;
  for (let k = t0i - 1; k >= 0 && t0 - rows[k].epoch_s <= TRACKER_ACTIVE_S; k--) if (!isNullTemp(rows[k])) { g = rows[k]; break; }
  const gSeeded = g != null;
  for (let k = t0i; k < rows.length && rows[k].epoch_s <= end; k++) {
    const r = rows[k];
    idx.push(k);
    if (k === t0i) { isSt.push(true); continue; }
    const cs = followCost(st, r);
    const cg = g && r.epoch_s - g.epoch_s <= TRACKER_ACTIVE_S ? followCost(g, r) : Infinity;
    if (cs === Infinity && cg === Infinity) return [];
    // With no right-clock stream to compare against (nothing with a temperature in the TRACKER_ACTIVE_S before the
    // boot row), every row defaults to the floor stream: then each floor step must sit on a firmware cadence, the
    // boot's own run of rows without a temperature excepted (E45 review: 1c8f5733cfae 2026-10-29 17:05:48-17:06:01,
    // back-to-back power cycles, took 26.71 / 26.96 C rows of the previous boot's right-clock stream).
    if (!gSeeded && !(isNullTemp(r) && r.epoch_s - t0 <= FLOOR_BOOT_ROW_RUN_S)
      && Math.min(...TRACKER_CADENCES_S.map((c) => Math.abs(r.epoch_s - st.epoch_s - c))) > TRACKER_CADENCE_TOL_S) return [];
    if (cs <= cg) { isSt.push(true); st = r; } else { isSt.push(false); g = r; }
  }
  const stRows = idx.filter((_, n) => isSt[n]).map((k) => rows[k]);
  const tLast = stRows[stRows.length - 1].epoch_s;
  // A board whose sensor reads nothing gives a missing temperature no meaning: three floor rows or more, and none
  // measured, is not a boot's sequence (the boot row's temperature is missing; the rows after it are measured).
  if (stRows.length >= 3 && stRows.every(isNullTemp)) return [];
  // The first row after the sync, and the cadence (the floor stream's own, else the rows after the sync, else 10 s).
  const j = lowerBound(rows, probe);
  const f = j < rows.length && !idx.includes(j) ? rows[j] : null;
  // A cadence is one of the firmware's (TRACKER_CADENCES_S, +/- TRACKER_CADENCE_TOL_S); a modal step of 1-2 s is a
  // boot's burst of rows, not a cadence.
  const asCadence = (x: number) => (TRACKER_CADENCES_S.some((k) => Math.abs(x - k) <= TRACKER_CADENCE_TOL_S) ? x : NaN);
  let c = stRows.length >= 3 ? asCadence(modalStep(stRows.map((r) => r.epoch_s))) : NaN;
  if (!(c > 0) && f) c = asCadence(modalStep(rows.slice(j, j + CLOCK_CADENCE_STEPS + 1).map((r) => r.epoch_s)));
  if (!(c > 0)) c = TRACKER_CADENCES_S[0];
  // What the boot allows: the boot row was logged after the boot, the last floor row before the sync.
  const lo = B - t0;
  const hi = S - tLast;
  if (hi < lo - c) return [];
  // ...and the board logged up to the sync: the floor stream reaches to within one parked cadence of it (plus the
  // 'up' proxy's lag). A short run of rows with no temperature early in a long boot-to-sync span is not the boot's
  // log (1c8f5733cfae 2026-11-03 16:27:00: the previous boot's own rows just after its sync).
  const lag = sync.source === 'up' ? SETTIME_PROXY_LAG_S : 0;
  if ((S - B) - (tLast - t0) > TRACKER_CADENCES_S[TRACKER_CADENCES_S.length - 1] + TRACKER_CADENCE_TOL_S + lag) return [];
  let X: number;
  let unc: number;
  let gapS: number | null = null;
  if (f && f.epoch_s <= S + c + SETTIME_SLACK_S) {
    // The log runs on across the sync: the last floor row is one cadence before the first row after it.
    gapS = f.epoch_s - tLast;
    X = gapS - c;
    if (X < lo - c || X > hi + c) return [];
    unc = c;
  } else {
    X = Math.round(lo);
    unc = Math.max(c, Math.ceil(hi - lo));
  }
  if (!(X > CLOCK_SHIFT_MIN_S)) return [];
  // The floor stream carries on after the sync: the first row after it, if it comes within a parked cadence, is
  // continuous in temperature with the last floor row (both measured).
  const ts = stRows[stRows.length - 1];
  if (f && f.epoch_s <= S + TRACKER_CADENCES_S[TRACKER_CADENCES_S.length - 1] + TRACKER_CADENCE_TOL_S
    && !isNullTemp(ts) && !isNullTemp(f) && Math.abs(f.temp_c! - ts.temp_c!) > TRACKER_TEMP_TOL_C) return [];
  const out: ClockShift[] = [];
  let run: TrackRow[] = [];
  const flush = () => {
    if (!run.length) return;
    out.push({
      fromS: run[0].epoch_s, toS: run[run.length - 1].epoch_s, offsetS: X, uncertaintyS: unc, bootS: B, settimeS: S,
      settimeSource: sync.source, rule: 'floor-stamp', gapS, cadenceS: c, rows: run.length,
    });
    run = [];
  };
  idx.forEach((k, n) => { if (isSt[n]) run.push(rows[k]); else flush(); });
  flush();
  return out;
}
