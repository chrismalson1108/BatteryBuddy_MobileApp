/**
 * Which crank traces to ask the board for on this sync.
 *
 * ⚠️ A WAVEFORM THAT FAILED ONCE WAS NEVER ASKED FOR AGAIN. The sync computed
 * the wanted list from the cranks in THIS batch, so a 32 KB transfer cut off
 * by a drop - the normal case during a reset storm - was absorbed by a
 * `catch {}`, the crank's summary was already stored (so the next sync asked
 * for seq > it), and the trace was never fetched automatically again. Twelve
 * cranks later the board's flash ring overwrote it: gone from the device, the
 * phone and the mirror (W2-059). The want list is now the phone's own
 * history, so a miss self-heals on the next sync while the board still holds
 * the trace.
 *
 * Pure. The caller supplies the newest seqs it holds, the seqs it already has
 * traces for, and the seqs the board has REFUSED with "no crank with that seq"
 * (FRAME_ERROR code 1) this session - the ring has rotated those out, so asking
 * again is a wasted request, not a retry.
 */

/**
 * The board keeps this many waveforms on flash (firmware Store.h
 * kMaxCranksOnDisk). Anything older is not fetchable, so it is never wanted.
 */
export const DEVICE_WAVEFORM_RING = 12;

/**
 * Seqs among the newest DEVICE_WAVEFORM_RING that lack a trace and were not
 * refused, oldest first - so the trace nearest to rotating out is fetched
 * first when a session only lasts long enough for one.
 */
export function wantedWaveforms(
  recentSeqs: readonly number[],
  have: ReadonlySet<number>,
  refused: ReadonlySet<number>,
): number[] {
  return [...recentSeqs]
    .sort((a, b) => b - a)
    .slice(0, DEVICE_WAVEFORM_RING)
    .filter((seq) => !have.has(seq) && !refused.has(seq))
    .sort((a, b) => a - b);
}

/**
 * wantedWaveforms for keys that may be re-keyed (src/domain/crankKey.ts): the
 * candidates come from DB.waveformCandidates as (stored key, board seq), and
 * what is wanted is every candidate without a trace and not refused, oldest
 * start first. The request names `boardSeq`; the trace is saved under `key`.
 *
 * ⚠️ NOT A NUMERIC SORT ON THE KEY. A re-key is negative, so "oldest first by
 * key" would put the newest re-keyed start first and every plain one after it.
 */
export function wantedWaveformKeys<T extends { key: number; boardSeq: number; epochS: number | null }>(
  candidates: readonly T[],
  have: ReadonlySet<number>,
  refused: ReadonlySet<number>,
): T[] {
  const t = (c: T) => (c.epochS != null && c.epochS > 0 ? c.epochS : -Infinity);
  return candidates
    .filter((c) => !have.has(c.key) && !refused.has(c.key))
    .slice()
    .sort((a, b) => (t(a) - t(b)) || (a.boardSeq - b.boardSeq) || (b.key - a.key));
}
