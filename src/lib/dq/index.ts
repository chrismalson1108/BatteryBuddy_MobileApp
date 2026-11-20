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
import { ALL_CRANKS_SINCE } from '../../domain/crankKey';
import {
  DQ_ABSENT_S, KNOWN_ANNOTATIONS, KNOWN_ANNOTATIONS_VERSION, KNOWN_CONTINUATIONS, DQ_NEIGHBOUR_GAP_S,
  annotationId, annotationProblem, isScopedWriterRow, knownAnnotationRow, knownContinuationRow, type DqAnnotation,
} from '../../domain/dataQuality';
import { detectAbsent } from './detectAbsent';
import { detectCapture } from './detectCapture';
import { detectBootBurst } from './detectBootBurst';
import { detectCalibrationChange } from './detectCalibrationChange';
import { bootSyncsToJudge, spanContextFrom } from '../../domain/clockShift';
import { detectClock } from './detectClock';
import { FROZEN_LOOKBACK_S, detectFrozen } from './detectFrozen';
import { detectInterleave } from './detectInterleave';
import { detectRail } from './detectRail';
import { detectSpike } from './detectSpike';
import { detectStuckReported } from './detectStuckReported';
import type { Detector, DetectorInput, DqCandidate } from './types';

export type { Detector, DetectorInput, DqCandidate } from './types';

export interface RegisteredDetector {
  name: string;
  run: Detector;
  /**
   * Seconds of log before the judged window this detector must see to
   * recognise a fault that started there (its longest run rule plus margin).
   * The runner loads samples from fromS - max(DQ_ABSENT_S, every lookbackS),
   * so a rule longer than the re-judged hour still sees its whole run on a
   * phone that syncs every few minutes. Exported by the detector's own module
   * (e.g. FROZEN_LOOKBACK_S), so the package that owns the detector sets it.
   */
  lookbackS?: number;
  /**
   * B4.6: this detector's candidates are EVIDENCE for the detectors after it
   * in DQ_DETECTORS, within the same run: they see them (merged against the
   * stored rows) in `input.annotations`. A CLOCK_SHIFTED found now must re-time
   * the boot BOOT_BURST converts with boardEpoch in the same run - otherwise
   * the burst is written at the phone time first and again at the board time
   * on the next run, two rows for one boot - and the TEMP_FROZEN detector
   * skips INTERLEAVED rows found in the same run. Only ever adds annotations
   * to what later detectors see; what is written is unchanged.
   */
  informs?: boolean;
  /**
   * B4.6: this detector is handed samples back to the start of every
   * boot-to-sync span still being judged (clockContextFrom), not only
   * detectorContextS() before the window. Without it a run that could not
   * decide - the backlog on the phone, no row after the sync yet - moved the
   * mark past the backlog, and every later run started hours after the boot
   * (B4.6 review: 733a 10-18 then never placed). The other detectors keep the
   * window they were written for.
   */
  wideSamples?: boolean;
}

/** Every detector the runner calls. A later package registers one by adding a line here. */
export const DQ_DETECTORS: ReadonlyArray<RegisteredDetector> = [
  { name: 'detectRail', run: detectRail },
  // B4.6: CLOCK_SHIFTED and INTERLEAVED (clockShift.ts, streamTracker.ts).
  { name: 'detectClock', run: detectClock, informs: true, wideSamples: true },
  { name: 'detectInterleave', run: detectInterleave, informs: true },
  { name: 'detectBootBurst', run: detectBootBurst },
  // E45 (v2): places rows at their true time through the CLOCK_SHIFTED rows detectClock found in this same pass.
  { name: 'detectSpike', run: detectSpike },
  { name: 'detectStuckReported', run: detectStuckReported },
  { name: 'detectAbsent', run: detectAbsent },
  { name: 'detectCalibrationChange', run: detectCalibrationChange },
  { name: 'detectFrozen', run: detectFrozen, lookbackS: FROZEN_LOOKBACK_S },
  { name: 'detectCapture', run: detectCapture },
];

/** How far before the judged window samples are loaded: the longest any registered detector asks for. */
export function detectorContextS(detectors: ReadonlyArray<RegisteredDetector> = DQ_DETECTORS): number {
  let s = DQ_ABSENT_S;
  for (const d of detectors) {
    if (d.lookbackS != null && Number.isFinite(d.lookbackS) && d.lookbackS > s) s = d.lookbackS;
  }
  return s;
}

/**
 * detectorContextS() for the registry as shipped, pinned in the guard ratchet
 * ('lower' is looser): a shorter context hides the start of a long run.
 */
export const DQ_CONTEXT_S = detectorContextS();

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
 * Write KNOWN_ANNOTATIONS once per version.
 *
 * - An absent known fault is inserted.
 * - An existing 'analysis' row that an OLDER version seeded (its
 *   detector_version, which for an analysis row is the seed version) takes
 *   this version's to_s, params and note, so a correction in code reaches
 *   phones that already hold the row. retracted_at is never touched:
 *   a retraction stands, and nothing un-retracts.
 * - A row this version (or a newer one, pulled from another phone) wrote, and
 *   any row of another source under the same id, is left exactly as it is.
 * - KNOWN_CONTINUATIONS (an open detector row carrying on a seed whose fault
 *   was still present at its last row) are inserted if absent, never updated,
 *   stamped CONTINUATION_UPDATED_AT (1) so that any detector write beats
 *   them on every phone and in the cloud.
 *
 * Returns how many rows were inserted or corrected.
 */
export async function seedKnownAnnotations(now = nowS()): Promise<number> {
  if ((await DB.syncWatermark(DQ_SEED_SCOPE, '')) >= KNOWN_ANNOTATIONS_VERSION) return 0;
  let n = 0;
  await DB.inTransaction(async () => {
    const stored = new Map<string, DqAnnotation>();
    for (const dev of new Set([...KNOWN_ANNOTATIONS, ...KNOWN_CONTINUATIONS].map((a) => a.device_id))) {
      for (const a of await DB.listAnnotations(dev, { includeRetracted: true })) stored.set(a.id, a);
    }
    for (const a of KNOWN_ANNOTATIONS) {
      const row = knownAnnotationRow(a, now);
      const prev = stored.get(row.id);
      if (!prev) {
        if (await DB.insertAnnotationIfAbsent(row)) n++;
      } else if (prev.source === 'analysis' && (prev.detector_version ?? 0) < KNOWN_ANNOTATIONS_VERSION) {
        const correction = { ...row, created_at: prev.created_at, updated_at: Math.max(now, prev.updated_at + 1) };
        if (await DB.upsertAnnotation(correction)) n++;
      }
    }
    // An open continuation is inserted once and then belongs to its detector:
    // the seeder never rewrites it. ACROSS PHONES TOO: a fresh install seeds
    // and pushes it again, so it carries the constant stamp
    // CONTINUATION_UPDATED_AT, older than any detector write. Last-write-wins
    // on updated_at (insertPulledAnnotations, guard_annotation_update) then
    // keeps a row a detector closed or extended, and never re-opens it.
    for (const c of KNOWN_CONTINUATIONS) {
      const row = knownContinuationRow(c, now);
      if (!stored.has(row.id) && await DB.insertAnnotationIfAbsent(row)) n++;
    }
  });
  await DB.setSyncWatermark(DQ_SEED_SCOPE, '', KNOWN_ANNOTATIONS_VERSION);
  return n;
}

const endOf = (a: { to_s: number | null }) => (a.to_s == null ? Infinity : a.to_s);
/**
 * The last epoch a stored row speaks for. A retraction is a judgement of the
 * rows up to the moment it was made: it never reaches past the row's own end,
 * nor past its retracted_at, so a retracted open row does not swallow a fault
 * that starts after it.
 */
const judgedEnd = (a: { to_s: number | null; retracted_at: number | null }) =>
  (a.retracted_at == null ? endOf(a) : Math.min(endOf(a), a.retracted_at));

/**
 * Turn candidates into the rows to upsert, against what is stored. Pure.
 *
 * - A stored row from another source (an analyst's seed, the owner's entry)
 *   under the same id, or within a candidate's snapS, already says it: the
 *   candidate is dropped. A detector never rewrites a human judgement.
 * - snapS: a stored detector row of the same kind starting within snapS is the
 *   same event; its id is reused and its interval never shrinks. A candidate
 *   that lies inside it changes nothing (its from_s, to_s and params stay),
 *   so a boot re-timed from a later reconnect does not rewrite its row.
 * - extendable: a stored live detector row of the same kind that the
 *   candidate continues (it starts inside it, or within DQ_NEIGHBOUR_GAP_S of
 *   its end) is extended, or closed when the candidate is closed. Whenever
 *   the row written is closed, every other live OPEN detector row of the kind
 *   that starts inside it is closed at its end too - in the host path and the
 *   new-row path alike - so two open rows of one kind (an earlier-starting
 *   candidate after a pull brought older rows) never leave one open for ever.
 * - continuation: an extendable candidate that starts at or inside a CLOSED,
 *   live analysis or owner row of its kind (the seeded 733a freeze, whose
 *   run the TEMP_FROZEN detector finds from the same first row) continues as
 *   a detector row from that row's to_s + 1, written under its own
 *   deterministic id, which later runs extend and rows eventually close.
 *   The human row itself is never modified. A candidate wholly inside it, or
 *   inside an OPEN live human row, adds nothing.
 * - retracted rows judge only up to judgedEnd (their to_s, or their
 *   retracted_at if earlier). A retracted row, of any source, is never
 *   rewritten: a candidate wholly inside what it judged adds nothing (a
 *   re-detection never overturns a retraction), and the part of a candidate
 *   past judgedEnd - rows the retraction never judged - continues from
 *   judgedEnd + 1 as a live detector row, exactly like the human-row path.
 * - Otherwise a new row; the same id twice keeps the wider interval.
 */
export function mergeCandidates(
  deviceId: string, cands: readonly DqCandidate[], existing: readonly DqAnnotation[], now: number,
): DqAnnotation[] {
  const byId = new Map<string, DqAnnotation>();
  // B4.6: a scoped writer's rows (markCrankContext's crank refusals) are its
  // own judgement in its own id namespace. The runner neither hosts, snaps to,
  // extends nor closes them; the detectors still see them as evidence.
  for (const e of existing) if (!isScopedWriterRow(e)) byId.set(e.id, e);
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
  /**
   * The row just written spans [fromS, toS]. If it is closed, every other live
   * open detector row of the kind starting in (fromS, toS] is closed at toS:
   * rows show the fault over by then, and an open row left behind would
   * exclude for ever (review round 3).
   */
  const closeOpenInside = (c: DqCandidate, fromS: number, toS: number | null, writtenId: string) => {
    if (toS == null) return;
    for (const e of sameKind(c)) {
      if (e.id === writtenId || e.source !== 'detector' || e.retracted_at != null || e.to_s != null) continue;
      if (e.from_s > fromS && e.from_s <= toS) out.set(e.id, { ...e, to_s: Math.max(e.from_s, toS), updated_at: now });
    }
  };

  for (const cand of cands) {
    let c = cand;
    if (c.extendable) {
      // The human row this candidate starts in (same id, or starting inside it).
      const human = sameKind(c).filter((e) => e.source !== 'detector'
        && e.from_s <= c.from_s && c.from_s <= judgedEnd(e))
        .sort((a, b) => judgedEnd(b) - judgedEnd(a))[0];
      if (human) {
        const end = judgedEnd(human);
        if (end === Infinity) continue;
        if (c.to_s != null && c.to_s <= end) continue;
        c = { ...c, from_s: end + 1 };
      }
    }
    const exact = current(annotationId(deviceId, c.kind, c.from_s));
    if (exact && exact.source !== 'detector') continue;

    if (c.snapS != null) {
      const near = sameKind(c).filter((e) => Math.abs(e.from_s - c.from_s) <= c.snapS!)
        .sort((a, b) => Math.abs(a.from_s - c.from_s) - Math.abs(b.from_s - c.from_s));
      if (near.some((e) => e.source !== 'detector')) continue;
      if (near.length) {
        const e = current(near[0].id)!;
        if (e.from_s <= c.from_s && endOf(c) <= endOf(e)) continue;
        const to = c.to_s == null || e.to_s == null ? null : Math.max(e.to_s, c.to_s);
        write(e, c, e.from_s, to);
        continue;
      }
    }

    if (c.extendable) {
      const mine = () => sameKind(c).filter((e) => e.source === 'detector');
      // A retracted detector row the candidate starts in: it keeps what it
      // judged, and only the rest of the candidate goes on (as for a human row).
      const retracted = mine().filter((e) => e.retracted_at != null
        && e.from_s <= c.from_s && c.from_s <= judgedEnd(e))
        .sort((a, b) => judgedEnd(b) - judgedEnd(a))[0];
      if (retracted) {
        const end = judgedEnd(retracted);
        if (endOf(c) <= end) continue;
        c = { ...c, from_s: end + 1 };
        const atRest = current(annotationId(deviceId, c.kind, c.from_s));
        if (atRest && atRest.source !== 'detector') continue;
      }
      // A live row also hosts a candidate just past its end (a neighbour gap).
      const host = mine().filter((e) => e.retracted_at == null
        && e.from_s <= c.from_s && c.from_s <= endOf(e) + DQ_NEIGHBOUR_GAP_S)
        .sort((a, b) => a.from_s - b.from_s)[0];
      if (host) {
        const to = c.to_s == null ? null : (host.to_s == null ? c.to_s : Math.max(host.to_s, c.to_s));
        write(host, c, host.from_s, to);
        closeOpenInside(c, host.from_s, to, host.id);
        continue;
      }
    }

    const prior = out.get(annotationId(deviceId, c.kind, c.from_s));
    const to = prior && prior.source === 'detector'
      ? (c.to_s == null || prior.to_s == null ? null : Math.max(prior.to_s, c.to_s))
      : c.to_s;
    write(undefined, c, c.from_s, to);
    if (c.extendable) closeOpenInside(c, c.from_s, to, annotationId(deviceId, c.kind, c.from_s));
  }
  return [...out.values()];
}

/**
 * The link events from `loadedFrom`, plus every earlier one back to the
 * earliest boot those 'up' rows name.
 *
 * ⚠️ A BOOT IS TIMED BY ITS FIRST REPORT. Each reconnect repeats the last
 * boot's reason with a larger uptime, and phone time minus uptime drifts with
 * the board's crystal (733a, link_events 2026-10-20: 6.1 s over 147.5 h of
 * uptime). If only the recent reports were in view, the boot would be re-timed
 * from a later one at every sync - its row rewritten each time, and a second
 * row written once the drift passed BOOT_SAME_S. Loading back to the boot keeps
 * the smallest-uptime report, the one the row was timed by, in view.
 */
async function withFirstReports(
  deviceId: string, recent: DB.LinkEventRow[], loadedFrom: number,
): Promise<DB.LinkEventRow[]> {
  let earliestBoot = Infinity;
  for (const l of recent) {
    if (l.event !== 'up' || l.uptime_ms == null || !Number.isFinite(l.uptime_ms) || l.uptime_ms < 0) continue;
    earliestBoot = Math.min(earliestBoot, l.epoch_s - l.uptime_ms / 1000);
  }
  if (!Number.isFinite(earliestBoot) || earliestBoot >= loadedFrom) return recent;
  return DB.listLinkEvents(deviceId, Math.max(0, Math.floor(earliestBoot) - 3600));
}

/**
 * `stored` with `found` merged in as the rows they would become (B4.6
 * `informs`): a row mergeCandidates would write replaces the stored row of the
 * same id, the rest stay. For the detectors later in the same run only.
 */
function withEvidence(deviceId: string, stored: readonly DqAnnotation[], found: readonly DqCandidate[]): DqAnnotation[] {
  const rows = mergeCandidates(deviceId, found, stored, nowS());
  if (!rows.length) return [...stored];
  const ids = new Set(rows.map((r) => r.id));
  return [...stored.filter((a) => !ids.has(a.id)), ...rows];
}

/**
 * The earliest board epoch detectClock must see (B4.6): for every observed
 * boot whose first sync is at or after the judged window's start, the start of
 * its boot-to-sync span (clockShift spanContextFrom), found from the newest
 * stored row before the sync. Infinity when no span is pending. The rows that
 * decide a shift (the first one after the sync) may arrive a run later than
 * the backlog; loading back to the span keeps the boot in view until they do.
 */
export async function clockContextFrom(
  deviceId: string, linkEvents: readonly { epoch_s: number; event: string; uptime_ms: number | null }[], fromS: number,
): Promise<number> {
  const ups = linkEvents.filter((l) => l.event === 'up').map((l) => ({ epoch_s: l.epoch_s, uptime_ms: l.uptime_ms }));
  const syncs = linkEvents.filter((l) => l.event === 'settime' || l.event === 'up')
    .map((l) => ({ epoch_s: l.epoch_s, source: l.event === 'settime' ? 'settime' as const : 'up' as const }));
  let from = Infinity;
  for (const p of bootSyncsToJudge(ups, syncs, fromS)) {
    const last = await DB.latestSample(deviceId, 0, Math.ceil(p.probeS) - 1);
    if (last) from = Math.min(from, spanContextFrom(p, last.epoch_s));
  }
  return from;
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
  const contextFrom = Math.max(0, fromS - detectorContextS());

  const [samples, cranks, recentLinks, estimator, calibration, annotations] = await Promise.all([
    DB.listSamples(deviceId, contextFrom),
    DB.listCranksForSyncSince(deviceId, ALL_CRANKS_SINCE, 1_000_000),
    // A boot is reported by every later 'up' with a larger uptime, so any 'up'
    // at or after the window start can name a boot inside it.
    DB.listLinkEvents(deviceId, Math.max(0, contextFrom - 3600)),
    DB.listEstimatorState(deviceId, Math.max(0, contextFrom - 86_400), 1_000_000),
    DB.listDeviceCalibration(deviceId),
    DB.listAnnotations(deviceId, { includeRetracted: true }),
  ]);
  const links = await withFirstReports(deviceId, recentLinks, Math.max(0, contextFrom - 3600));
  // B4.6: the phone's own time syncs ('settime', kept out of listLinkEvents),
  // over the same span as the link events, for detectClock.
  const setTimes = await DB.listSetTimes(deviceId,
    Math.min(links.length ? links[0].epoch_s : Infinity, Math.max(0, contextFrom - 3600)));
  const linkEvents = setTimes.length
    ? [...links, ...setTimes].sort((a, b) => a.epoch_s - b.epoch_s)
    : links;

  // B4.6: detectClock's samples reach back to every boot-to-sync span still pending.
  let wide: readonly DB.SampleRow[] = samples;
  if (DQ_DETECTORS.some((d) => d.wideSamples)) {
    const clockFrom = Math.max(0, Math.floor(await clockContextFrom(deviceId, linkEvents, fromS)));
    if (Number.isFinite(clockFrom) && clockFrom < contextFrom) {
      wide = [...await DB.listSamples(deviceId, clockFrom, contextFrom - 1), ...samples];
    }
  }

  const input: DetectorInput = {
    deviceId, fromS, toS, samples,
    cranks: cranks.map((c) => ({ seq: c.seq, epochS: c.epochS ?? null, iAtVmin: c.iAtVmin ?? null, captureRev: c.captureRev ?? null, flags: c.flags ?? null })),
    linkEvents, estimator, calibration, annotations,
  };
  const cands: DqCandidate[] = [];
  const failed: string[] = [];
  let seen = input;
  for (const d of DQ_DETECTORS) {
    try {
      const found = d.run(d.wideSamples && wide !== samples ? { ...seen, samples: wide } : seen);
      cands.push(...found);
      if (d.informs && found.length) seen = { ...seen, annotations: withEvidence(deviceId, seen.annotations, found) };
    } catch { failed.push(d.name); }
  }

  // ⚠️ VALIDATED BEFORE THE TRANSACTION. upsertAnnotation throws on a bad row,
  // which would roll back every detector's rows and repeat on every sync. A
  // bad row is reported in `failed` (so the mark stays and the window is
  // judged again) and the rest are written.
  const rows: DqAnnotation[] = [];
  for (const r of mergeCandidates(deviceId, cands, annotations, nowS())) {
    const problem = annotationProblem(r);
    if (problem) failed.push(`${r.detector ?? r.source}: ${problem} (${r.id})`);
    else rows.push(r);
  }
  let written = 0;
  await DB.inTransaction(async () => {
    for (const r of rows) if (await DB.upsertAnnotation(r)) written++;
  });
  if (!failed.length && toS > mark) await DB.setSyncWatermark(DQ_MARK_SCOPE, deviceId, toS);
  return { written, candidates: cands.length, failed, window: { fromS, toS } };
}
