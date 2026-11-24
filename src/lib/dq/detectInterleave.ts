/**
 * INTERLEAVED from the log (plan B4.6, TEM-11): the rows of a second log
 * stream, written over time already logged, found by domain/streamTracker.ts
 * (the dataset's tracker, ported constant for constant).
 *
 * The candidate is the discarded stream's span: the tracker's dropped rows,
 * clustered where consecutive dropped rows are at most INTERLEAVE_CLUSTER_GAP_S
 * apart (the gap the 50 seeded rows were clustered at, dataQuality.ts
 * KNOWN_ANNOTATIONS), from the first to the last dropped row of the cluster,
 * BOARD epochs. An interval cannot tell two streams apart by epoch, so the
 * kept stream's rows inside it are excluded too - the purposes INTERLEAVED
 * lists (time, temperature, current, charge, ocv) - which is the safe side.
 *
 * ⚠️ NO DUPLICATES, OF THE SEEDS OR OF ITS OWN ROWS. Every candidate is clipped
 * against every stored INTERLEAVED row of the device - live rows of any source
 * (the analysis seeds, the owner, earlier runs of this detector) over their
 * whole interval, retracted rows over what they judged (to their to_s or their
 * retracted_at, whichever is earlier) - and only the dropped rows outside all
 * of them can start a new row. Re-syncing the same window therefore writes
 * nothing; a stream that grew past its stored row adds a row for the new part
 * only; and a retraction is never overturned by a re-detection.
 *
 * ⚠️ A CLUSTER WHOLLY BEFORE THE JUDGED WINDOW IS NOT RE-JUDGED. The runner
 * hands context rows before fromS; there a stream can be cut off at the start
 * of the context and judged differently than the run that saw it whole.
 *
 * Temperatures are passed to the tracker as continuity cues only where they
 * are measurements: rows under a live TEMP_FROZEN, TEMP_STUCK_REPORTED or
 * BOOT_BURST annotation are given no temperature. A TEMP_INVALID spike is NOT
 * blanked - a lone row several degrees off its neighbours is the evidence of a
 * second stream (streamTracker header).
 *
 * Pure (lib/dq/types.ts): rows in, candidates out.
 */
import type { DqAnnotation, DqKind } from '../../domain/dataQuality';
import { trackInterleave, type DropReason, type TrackRow } from '../../domain/streamTracker';
import type { DetectorInput, DqCandidate } from './types';

/** Dropped rows this close together are one INTERLEAVED interval (the seeds' clustering gap). */
export const INTERLEAVE_CLUSTER_GAP_S = 900;
/**
 * Bump when the rule changes, so a row says which rule wrote it.
 * 2 (2026-11-10, OPEN_WORK.md E31): the spike pass no longer reads a same-stream step - a firmware 0.34+
 * load-edge row, or a quiet voltage step at the board's own cadence with a continuous temperature - as an
 * interloper (streamTracker rule 4). Version-1 rows written from such steps are retracted in the cloud by
 * hand, not by this code: nothing in the app retracts a row because a detector stopped finding it.
 * 3 (2026-11-10, E31): an overlap whose rows together are one firmware sequence with edge rows - a parked load
 * flapping at the classifier's threshold, its edge rows restarting the cadence - is one stream (rule 5).
 * 4 (2026-11-11, E40): an overlap whose two streams do not alternate inside it - all of one stream's rows, then
 * all of the other's, the temperature continuous where they meet - is one stream after a gap (rule 6). A row an
 * earlier version wrote from such a handover is retracted in the cloud by hand, as for 2.
 * 5 (2026-11-20, E44/E45): rule 5 reads an edge row at the overlap's end against the row after it, and a step at a
 * parked load edge (the current crossing the rest threshold there or next to it, at most ONE_STREAM_LOAD_GAP_MAX_S)
 * as the board's own (streamTracker rule 5 v5). On every board's full history only the two v4 rows the E44 verifier
 * found false change (1c8f5733cfae 2026-11-17 05:53:04, 1c8f5733ce4a 2026-11-14 22:59:41); they are retracted in the
 * cloud by hand, as for 2.
 */
export const DETECT_INTERLEAVE_VERSION = 5;
/** Annotation kinds under which a row's temperature is not a continuity cue (garbage or stuck). */
export const TRACKER_TEMP_BLANK_KINDS: readonly DqKind[] = Object.freeze(['TEMP_FROZEN', 'TEMP_STUCK_REPORTED', 'BOOT_BURST'] as DqKind[]);

const endOf = (a: { to_s: number | null }) => (a.to_s == null ? Infinity : a.to_s);
const covers = (a: { from_s: number; to_s: number | null }, t: number) => a.from_s <= t && t <= endOf(a);

/**
 * The detector input's samples as tracker rows (board epochs, ascending as
 * the runner loads them), with the temperature blanked under
 * TRACKER_TEMP_BLANK_KINDS. Shared with detectClock (its rule 2 tracks streams).
 */
export function trackRowsOf(input: DetectorInput): TrackRow[] {
  const blank = input.annotations.filter((a) => a.device_id === input.deviceId && a.retracted_at == null
    && TRACKER_TEMP_BLANK_KINDS.includes(a.kind));
  const rows = input.samples.map((s) => ({
    epoch_s: s.epoch_s, volts: s.volts, amps: s.amps,
    temp_c: blank.some((a) => covers(a, s.epoch_s)) ? null : s.temp_c,
  }));
  // The runner loads ascending; a stable sort costs nothing when it already is.
  return rows.every((r, i) => i === 0 || rows[i - 1].epoch_s <= r.epoch_s)
    ? rows : rows.map((r, i) => ({ r, i })).sort((a, b) => a.r.epoch_s - b.r.epoch_s || a.i - b.i).map((x) => x.r);
}

/**
 * The span a stored row speaks for: a live row its whole interval, a retracted
 * row only up to when it was judged (as lib/dq mergeCandidates judgedEnd).
 */
export function judgedSpan(a: DqAnnotation): [number, number] {
  const end = a.retracted_at == null ? endOf(a) : Math.min(endOf(a), a.retracted_at);
  return [a.from_s, end];
}

export function detectInterleave(input: DetectorInput): DqCandidate[] {
  const rows = trackRowsOf(input);
  const tr = trackInterleave(rows);
  if (tr.refused || !tr.dropped.size) return [];

  const drops = [...tr.dropped.entries()].map(([i, why]) => ({ t: rows[i].epoch_s, why }))
    .sort((a, b) => a.t - b.t);
  const stored = input.annotations
    .filter((a) => a.device_id === input.deviceId && a.kind === 'INTERLEAVED')
    .map(judgedSpan);
  const free = new Set(drops.filter((d) => !stored.some(([lo, hi]) => lo <= d.t && d.t <= hi)));

  // Cluster all drops (stored or not) so a cluster's extent does not depend on
  // what is already stored; then a new row may start only at a free drop and
  // runs over the free drops of its cluster up to the next stored row.
  const out: DqCandidate[] = [];
  let cluster: { t: number; why: DropReason }[] = [];
  const flush = () => {
    if (!cluster.length) return;
    const judged = cluster[cluster.length - 1].t >= input.fromS;
    if (judged) {
      let piece: { t: number; why: DropReason }[] = [];
      const emit = () => {
        if (!piece.length) return;
        const count = (w: DropReason) => piece.filter((d) => d.why === w).length;
        out.push({
          kind: 'INTERLEAVED', from_s: piece[0].t, to_s: piece[piece.length - 1].t,
          params: { rows: piece.length, overlap: count('overlap'), undecided: count('undecided'), spike: count('spike') },
          detector: 'detectInterleave', detector_version: DETECT_INTERLEAVE_VERSION,
        });
        piece = [];
      };
      for (const d of cluster) {
        if (!free.has(d)) { emit(); continue; }
        // A stored row lying between two free drops (an owner's entry with no
        // drop of its own) splits them: no candidate straddles a stored row.
        const prev = piece[piece.length - 1];
        if (prev && stored.some(([lo, hi]) => lo > prev.t && hi < d.t)) emit();
        piece.push(d);
      }
      emit();
    }
    cluster = [];
  };
  for (const d of drops) {
    if (cluster.length && d.t - cluster[cluster.length - 1].t > INTERLEAVE_CLUSTER_GAP_S) flush();
    cluster.push(d);
  }
  flush();
  return out;
}
