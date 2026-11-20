/**
 * What firmware 0.47.0's Status bytes 4-23 report, in the shapes the app
 * stores and shows (OPEN_WORK E45 F2). Pure: no React, no database.
 *
 * - the `cal temp` trim: degC the board ADDS to its sensor before any
 *   consumer sees the temperature. Board 1c8f5733cfae carries about -7 C
 *   since 2026-11-08 18:36Z while 1c8f5733ce4a and 1c8f5733ce6a carry none, so
 *   the boards report on different temperature scales; this is how that
 *   becomes visible.
 * - the heap: free (bytes 34-37, always), the largest free block and the
 *   low-water mark since boot. Free minus largest block is fragmentation.
 * - pre-sync rows: log rows the board held until the phone's first SetTime of
 *   a boot and restamped from uptime, and how many it thinned (NOT kept).
 *
 * Every field is null from firmware before 0.47.0: "not reported", never 0.
 */
import type { DeviceStatus } from '../device/contract';

/** The three devices columns setDeviceHealth writes from one Status read (schema v25). */
export function statusExt(st: DeviceStatus): { tempTrimC: number | null; largestFreeBlock: number | null; minFreeHeap: number | null } {
  return {
    tempTrimC: st.tempTrimC ?? null,
    largestFreeBlock: st.largestFreeBlock ?? null,
    minFreeHeap: st.minFreeHeap ?? null,
  };
}

/**
 * The extension as text for a link_events 'up' reason, after `heap=N`:
 * ` block=N minheap=N trim=-7.1C presync=3/0` - each part only when reported,
 * so a pre-0.47 board's reason reads exactly as before. link_events is the
 * per-connect heap series the E44 audit read the in-boot decline from.
 */
export function statusExtText(st: DeviceStatus): string {
  let s = '';
  if (st.largestFreeBlock != null) s += ` block=${st.largestFreeBlock}`;
  if (st.minFreeHeap != null) s += ` minheap=${st.minFreeHeap}`;
  if (st.tempTrimC != null) s += ` trim=${formatTrim(st.tempTrimC)}`;
  if (st.preSyncRestamped != null || st.preSyncDropped != null) {
    s += ` presync=${st.preSyncRestamped ?? 0}/${st.preSyncDropped ?? 0}${st.preSyncHolding ? 'H' : ''}`;
  }
  return s;
}

/** "-7.1 C", "+0.5 C", "0.0 C" - the sign always shown when non-zero, so a trim reads as an offset. */
export function formatTrim(c: number): string {
  const r = Math.round(c * 10) / 10;
  return `${r > 0 ? '+' : ''}${r.toFixed(1)} C`;
}

/**
 * The Diagnostics line beside the board temperature.
 *  - null trim: "not reported (firmware before 0.47.0)" - the trim may exist
 *    and be invisible, which is exactly the E44 finding, so it is said.
 *  - 0: "none".
 *  - otherwise the offset, and that it is already included in the reading.
 */
export function trimLabel(c: number | null | undefined): string {
  if (c == null || !Number.isFinite(c)) return 'not reported (firmware before 0.47.0)';
  if (Math.round(c * 10) === 0) return 'none';
  return `${formatTrim(c)} (cal temp), already in the reading`;
}

/** Free minus largest block, in bytes: how much free heap cannot be had in one piece. Null unless both are known. */
export function heapFragmentation(freeHeap: number | null | undefined, largestFreeBlock: number | null | undefined): number | null {
  if (freeHeap == null || largestFreeBlock == null) return null;
  return Math.max(0, freeHeap - largestFreeBlock);
}
