/**
 * Two decisions the app got wrong on 2026-09-27, kept out of the store so they
 * can be asserted rather than reasoned about.
 *
 * Both are about the same event - the monitor going quiet mid-drive - and both
 * failed silently, which is why they are pulled out here. A wrong answer from
 * either produces no error, no log line and no missing-looking screen; it
 * produces a drive that simply is not there.
 */

/**
 * How long to wait before the next reconnect attempt.
 *
 * ⚠️ IT SETTLES, IT DOES NOT GIVE UP. A board out of range is not a permanent
 * failure - it is a car on a driveway and a phone indoors - so the backoff
 * tops out at a minute and keeps going. Giving up would need the user to
 * notice and press something, which is the failure this replaces.
 *
 * ⚠️ AND THE FIRST STEP IS SHORT. Most drops are momentary and the board is
 * still in range; a long first wait turns a two-second glitch into a hole in
 * the drive big enough to change the derived trip.
 */
export const RECONNECT_BACKOFF_MS = [2_000, 5_000, 10_000, 20_000, 30_000, 60_000] as const;

/**
 * Stop retrying after this long without a connection.
 *
 * ⚠️ "SETTLES RATHER THAN GIVES UP" IS RIGHT FOR A CAR PARK AND WRONG FOR A
 * PHONE THAT HAS LEFT. The loop only starts after a DROP, so the board was in
 * range moments ago - but the commonest reason a drop never recovers is that
 * the driver walked away, and an unbounded loop then wakes the radio every
 * minute for the rest of the day. tripTracker bounds its watcher for exactly
 * this reason; so does this. Foreground and the vehicle screen both call
 * reconnectIfIdle, so giving up here costs a reconnection that would have
 * happened on the next glance at the app, not one that mattered.
 */
export const RECONNECT_GIVE_UP_MS = 30 * 60_000;

/** Has the retry loop been running long enough to stop? */
export function shouldGiveUp(startedAtMs: number, nowMs: number): boolean {
  return nowMs - startedAtMs >= RECONNECT_GIVE_UP_MS;
}

export function reconnectDelayMs(attempt: number): number {
  const i = Math.min(Math.max(0, Math.floor(attempt)), RECONNECT_BACKOFF_MS.length - 1);
  return RECONNECT_BACKOFF_MS[i];
}

export interface SampleWindowInput {
  /** Newest sample epoch this phone already holds, or null when it holds none. */
  lastEpoch: number | null;
  /** Highest reboot count ever recorded for this board, or null if never read. */
  seenReboots: number | null;
  /** What the board reports now, or null on firmware before 0.9.0. */
  deviceReboots: number | null;
}

/**
 * Where to start asking the board for its log.
 *
 * ⚠️ "NEWEST I HOLD, PLUS ONE" IS ONLY SAFE WHILE THE BOARD'S CLOCK MOVES
 * FORWARD. It does not. The ESP32 has no battery-backed RTC, so after a reboot
 * it free-runs on an RC oscillator until the phone re-syncs it - and when that
 * sync lands, the clock STEPS. Samples written after the step carry epochs
 * below the watermark, the device-side filter drops them, and the fetch
 * returns an empty list. The sync then reports success having collected
 * nothing, which is indistinguishable from a car that did not move.
 *
 * ⚠️ REFETCHING IS THE SAFE DIRECTION TO BE WRONG IN. insertSamples is INSERT
 * OR IGNORE on (device_id, epoch_s), so asking for rows already held costs
 * radio time and changes no data. Skipping a row loses it permanently, because
 * the board's ring will overwrite it. So an uncertain reboot reads as a
 * reboot.
 */
export function sampleFetchSince(i: SampleWindowInput): number {
  if (i.lastEpoch == null) return 0;
  // A board that cannot report reboots (pre-0.9.0) leaves us with the old
  // watermark and no way to second-guess it - that is a known limitation of
  // older firmware, not a reason to refetch the whole log on every sync.
  if (i.deviceReboots == null || i.seenReboots == null) return i.lastEpoch + 1;
  return i.deviceReboots > i.seenReboots ? 0 : i.lastEpoch + 1;
}

export interface LinkGap {
  /** When the phone lost the board. */
  downAt: number;
  /** When it got it back, or null if it never did within the window. */
  upAt: number | null;
}

/**
 * Turn a stream of down/up breadcrumbs into the intervals nobody was watching.
 *
 * ⚠️ AN UNCLOSED GAP IS THE IMPORTANT ONE, NOT AN EDGE CASE. It means the link
 * dropped and never came back inside the window - which is exactly the drive
 * that goes missing, because the derived trip simply ends where the data stops
 * and looks like a car that arrived. Dropping unpaired 'down' rows for
 * tidiness would discard the only evidence that anything went wrong.
 *
 * ⚠️ REPEATED EVENTS OF THE SAME KIND COLLAPSE. A reconnect storm writes
 * several 'down' rows before the first 'up'; treating each as its own gap
 * would report five disconnections where there was one. The first 'down' wins
 * because that is when the data actually stopped.
 */
export function pairLinkGaps(
  events: { epoch_s: number; event: 'down' | 'up' }[],
): LinkGap[] {
  const out: LinkGap[] = [];
  let open: LinkGap | null = null;
  for (const e of [...events].sort((a, b) => a.epoch_s - b.epoch_s)) {
    if (e.event === 'down') {
      if (!open) { open = { downAt: e.epoch_s, upAt: null }; out.push(open); }
    } else if (open) {
      open.upAt = e.epoch_s;
      open = null;
    }
    // An 'up' with no preceding 'down' is an ordinary connect, not a gap.
  }
  return out;
}

/** Does this gap overlap the window at all? Half-open at the end, like a drive. */
export function gapOverlaps(g: LinkGap, fromS: number, toS: number): boolean {
  const end = g.upAt ?? Number.POSITIVE_INFINITY;
  return g.downAt < toS && end > fromS;
}
