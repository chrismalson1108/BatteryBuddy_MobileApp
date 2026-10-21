/**
 * The data-quality runner: seeds the known faults, runs every detector over
 * the rows that are new on this phone, and stores what they find (plan B1.3).
 *
 * Called from the end of the sync pull, per device (src/lib/sync.ts). Each
 * candidate is written by deterministic id (`${device_id}:${kind}:${from_s}`),
 * so running twice over the same rows adds nothing and changes nothing.
 *
 * ⚠️ A DETECTOR FAILURE DECIDES NOTHING. A detector that throws contributes no
 * rows, the others still run, and the window mark does not move, so the next
 * run judges the same rows again. There is no "clear" verdict without
 * coverage: nothing here ever retracts an annotation because a detector stopped
 * seeing its fault.
 *
 * ⚠️ NOTHING CLOSES BECAUSE TIME PASSED. The judged window ends at the newest
 * row on the phone, never at the clock, so an open interval stays open until
 * rows show the fault over.
 */
import * as DB from '../../db';
import {
  DQ_ABSENT_S, KNOWN_ANNOTATIONS, KNOWN_ANNOTATIONS_VERSION, DQ_NEIGHBOUR_GAP_S,
  annotationId, knownAnnotationRow, type DqAnnotation,
} from '../../domain/dataQuality';
import { detectAbsent } from './detectAbsent';
import { detectBootBurst } from './detectBootBurst';
import { detectCalibrationChange } from './detectCalibrationChange';
import { detectFrozen } from './detectFrozen';
import { detectRail } from './detectRail';
import { detectSpike } from './detectSpike';
import { detectStuckReported } from './detectStuckReported';
import type { Detector, DetectorInput, DqCandidate } from './types';

export type { Detector, DetectorInput, DqCandidate } from './types';

/** Every detector the runner calls. A later package registers one by adding a line here. */
export const DQ_DETECTORS: ReadonlyArray<{ name: string; run: Detector }> = [
  { name: 'detectRail', run: detectRail },
  { name: 'detectBootBurst', run: detectBootBurst },
  { name: 'detectSpike', run: detectSpike },
  { name: 'detectStuckReported', run: detectStuckReported },
  { name: 'detectAbsent', run: detectAbsent },
  { name: 'detectCalibrationChange', run: detectCalibrationChange },
  { name: 'detectFrozen', run: detectFrozen },
];

/** The sync_state scopes this module owns. */
export const DQ_SEED_SCOPE = 'dq:seed_version';
export const DQ_MARK_SCOPE = 'dq:detected';

/**
 * How far before the last judged row a run re-judges: a spike whose next
 * neighbour had not arrived, a TEMP_ABSENT run that was still under 30
 * minutes. Context for the spike walk and for a run's start reaches a further
 * DQ_ABSENT_S before that.
 */
export const DQ_RECHECK_S = 2 * DQ_ABSENT_S;

const nowS = () => Math.floor(Date.now() / 1000);

/**
 * Write KNOWN_ANNOTATIONS once per version, insert-if-absent: a known fault
 * that was retracted or edited on this phone is left exactly as it is.
 * Returns how many rows were added.
 */
export async function seedKnownAnnotations(now = nowS()): Promise<number> {
  if ((await DB.syncWatermark(DQ_SEED_SCOPE, '')) >= KNOWN_ANNOTATIONS_VERSION) return 0;
  let n = 0;
  await DB.inTransaction(async () => {
    for (const a of KNOWN_ANNOTATIONS) if (await DB.insertAnnotationIfAbsent(knownAnnotationRow(a, now))) n++;
  });
  await DB.setSyncWatermark(DQ_SEED_SCOPE, '', KNOWN_ANNOTATIONS_VERSION);
  return n;
}

const endOf = (a: { to_s: number | null }) => (a.to_s == null ? Infinity : a.to_s);

/**
 * Turn candidates into the rows to upsert, against what is stored. Pure.
 *
 * - A stored row from another source (an analyst's seed, the owner's entry)
 *   under the same id, or within a candidate's snapS, already says it: the
 *   candidate is dropped. A detector never rewrites a human judgement.
 * - snapS: a stored detector row of the same kind starting within snapS is the
 *   same event; its id is reused and its interval never shrinks.
 * - extendable: a stored detector row of the same kind that the candidate
 *   continues (it starts inside it, or within DQ_NEIGHBOUR_GAP_S of its end)
 *   is extended, or closed when the candidate is closed. A candidate that
 *   starts EARLIER than an open stored row (more context arrived) is written
 *   as its own row and closes the stored one with it, so no stale open
 *   interval is left behind.
 * - Otherwise a new row; the same id twice keeps the wider interval.
 */
export function mergeCandidates(
  deviceId: string, cands: readonly DqCandidate[], existing: readonly DqAnnotation[], now: number,
): DqAnnotation[] {
  const byId = new Map<string, DqAnnotation>();
  for (const e of existing) byId.set(e.id, e);
  const out = new Map<string, DqAnnotation>();
  const current = (id: string) => out.get(id) ?? byId.get(id);

  const write = (base: DqAnnotation | undefined, c: DqCandidate, fromS: number, toS: number | null) => {
    const id = annotationId(deviceId, c.kind, fromS);
    const prev = out.get(id) ?? base ?? byId.get(id);
    if (prev && prev.source !== 'detector') return;
    out.set(id, {
      id, device_id: deviceId, kind: c.kind, from_s: fromS, to_s: toS,
      source: 'detector', detector: c.detector, detector_version: c.detector_version,
      params: c.params, note: prev?.note ?? null, retracted_at: prev?.retracted_at ?? null,
      created_at: prev?.created_at ?? now, updated_at: now,
    });
  };
  const sameKind = (c: DqCandidate) => [...new Map([...byId, ...out]).values()]
    .filter((e) => e.device_id === deviceId && e.kind === c.kind);

  for (const c of cands) {
    const exact = current(annotationId(deviceId, c.kind, c.from_s));
    if (exact && exact.source !== 'detector') continue;

    if (c.snapS != null) {
      const near = sameKind(c).filter((e) => Math.abs(e.from_s - c.from_s) <= c.snapS!)
        .sort((a, b) => Math.abs(a.from_s - c.from_s) - Math.abs(b.from_s - c.from_s));
      if (near.some((e) => e.source !== 'detector')) continue;
      if (near.length) {
        const e = near[0];
        const to = c.to_s == null || e.to_s == null ? null : Math.max(e.to_s, c.to_s);
        write(e, c, e.from_s, to);
        continue;
      }
    }

    if (c.extendable) {
      const mine = sameKind(c).filter((e) => e.source === 'detector');
      const host = mine.find((e) => e.from_s <= c.from_s && c.from_s <= endOf(e) + DQ_NEIGHBOUR_GAP_S);
      if (host) {
        const to = c.to_s == null ? null : (host.to_s == null ? c.to_s : Math.max(host.to_s, c.to_s));
        write(host, c, host.from_s, to);
        continue;
      }
      // Stored open rows this earlier-starting candidate covers: close them with it.
      for (const e of mine) {
        if (e.to_s == null && e.from_s > c.from_s && e.from_s <= endOf(c) && c.to_s != null) {
          const cur = current(e.id)!;
          out.set(e.id, { ...cur, to_s: Math.max(cur.from_s, c.to_s), updated_at: now });
        }
      }
    }

    const prior = out.get(annotationId(deviceId, c.kind, c.from_s));
    const to = prior && prior.source === 'detector'
      ? (c.to_s == null || prior.to_s == null ? null : Math.max(prior.to_s, c.to_s))
      : c.to_s;
    write(undefined, c, c.from_s, to);
  }
  return [...out.values()];
}

export interface DetectorRun {
  /** Rows inserted or changed. */
  written: number;
  candidates: number;
  /** Detectors that threw; their rows are judged again next run. */
  failed: string[];
  window: { fromS: number; toS: number } | null;
}

/**
 * Judge the rows on this phone that are new since the last run, or since
 * `window.fromS` if that is earlier (rows a pull just restored from the past).
 * The window ends at the newest log row on the phone.
 */
export async function runDetectors(deviceId: string, window: { fromS?: number | null } = {}): Promise<DetectorRun> {
  await seedKnownAnnotations();
  const mark = await DB.syncWatermark(DQ_MARK_SCOPE, deviceId);
  const newest = await DB.latestSample(deviceId, 0);
  if (!newest) return { written: 0, candidates: 0, failed: [], window: null };
  const asked = window.fromS != null && Number.isFinite(window.fromS) ? window.fromS : Infinity;
  const fromS = Math.max(0, Math.min(mark > 0 ? mark - DQ_RECHECK_S : 0, asked));
  const toS = newest.epoch_s;
  const contextFrom = Math.max(0, fromS - DQ_ABSENT_S);

  const [samples, cranks, links, estimator, calibration, annotations] = await Promise.all([
    DB.listSamples(deviceId, contextFrom),
    DB.listCranksForSyncSince(deviceId, -1, 1_000_000),
    // A boot is reported by every later 'up' with a larger uptime, so any 'up'
    // at or after the window start can name a boot inside it.
    DB.listLinkEvents(deviceId, Math.max(0, contextFrom - 3600)),
    DB.listEstimatorState(deviceId, Math.max(0, contextFrom - 86_400), 1_000_000),
    DB.listDeviceCalibration(deviceId),
    DB.listAnnotations(deviceId, { includeRetracted: true }),
  ]);

  const input: DetectorInput = {
    deviceId, fromS, toS, samples,
    cranks: cranks.map((c) => ({ seq: c.seq, epochS: c.epochS ?? null, iAtVmin: c.iAtVmin ?? null })),
    linkEvents: links, estimator, calibration, annotations,
  };
  const cands: DqCandidate[] = [];
  const failed: string[] = [];
  for (const d of DQ_DETECTORS) {
    try { cands.push(...d.run(input)); } catch { failed.push(d.name); }
  }

  const rows = mergeCandidates(deviceId, cands, annotations, nowS());
  let written = 0;
  await DB.inTransaction(async () => {
    for (const r of rows) if (await DB.upsertAnnotation(r)) written++;
  });
  if (!failed.length && toS > mark) await DB.setSyncWatermark(DQ_MARK_SCOPE, deviceId, toS);
  return { written, candidates: cands.length, failed, window: { fromS, toS } };
}
