/**
 * Marks cranks (and resting readings) whose temperature the log shows frozen
 * (domain/frozenTemp.ts), so measurementRefusal refuses them ('temp-frozen')
 * and no surface corrects anything with a stuck value. Used by the store's
 * health headline, provisional figure, baseline and alert pass, and by the
 * vehicle, history and crank screens.
 *
 * ⚠️ A VERDICT IS CACHED ONLY WHEN IT CAN NO LONGER CHANGE (review of build
 * 58, F2/F3). Frozen: as soon as it is found. Clear: only once the log ON THE
 * PHONE covers the reading's whole window - not when the wall clock has
 * passed it. A check that ran before a sync's samples landed (the baseline
 * block runs between the cranks and the samples; a sync can fail between
 * them) used to lock a frozen crank as clear for the rest of the session.
 * Raw samples decide only when they cover the reading itself; once
 * rollupAndPrune has dropped them the hourly rollups decide.
 *
 * One log read per call, sliced by binary search: O(readings x log n).
 *
 * ⚠️ AND THE DATA-QUALITY ANNOTATIONS DECIDE TOO (plan B1.6). A crank or
 * reading inside a live TEMP_FROZEN, TEMP_STUCK_REPORTED, TEMP_INVALID or
 * TEMP_ABSENT annotation (lib/dq: the frozenRuns detector, the board's own
 * TEMP_STUCK flag, the spike and absence detectors, the seeded 733a freeze) is
 * marked tempFrozen whatever the log around it says - SOH-5(e) for the stuck
 * flag. The per-crank log judgement below is KEPT beside them, not replaced:
 * the detectors run only at the end of a cloud sync pull today (B4.6 adds the
 * phone-only path), and a phone with no cloud would otherwise lose the
 * refusal. On the 733a fixture the two agree exactly (#85-95,
 * __tests__/frozenRuns.test.ts), so the union refuses nothing new there.
 * Annotation verdicts are never cached: an annotation can arrive, or be
 * retracted, after the first look.
 */
import * as DB from '../db';
import { CFlag, type CrankEvent } from '../device/contract';
import { DQ_POLICY, isDqKind, type DqAnnotation } from '../domain/dataQuality';
import {
  dqKindsAt, preCrankTemp, preCrankTempFromRollups, preCrankTempRows, TEMP_IMPLAUSIBLE_C, TEMP_IMPLAUSIBLE_MIN_ROWS, withStartGaps, type GradedCrank, type RestedAnchor,
} from '../domain/estimation';
import { annotationId } from '../domain/dataQuality';
import { captureRevFor, type FirmwareSpan } from '../domain/firmwareTimeline';
import {
  REST_8H_S, REST_MAX_GAP_S, restLogRows, restedStart, restUnknownIsFinal, timeFaultsOf, type RestClass, type RestHour, type RestLogRow,
} from '../domain/restClass';

export { dqKindsAt, preCrankTemp, timeFaultsOf };
import {
  FROZEN_LOOK_S, TEMP_FAULT_KINDS, frozenHoursAround, frozenRunAround, frozenRuns, ocvTempValid, tempValidityJudge,
  type TempHour, type TempInvalidReason, type TempRow,
} from '../domain/frozenTemp';

const verdicts = new Map<string, boolean>();
/** A raw row this close to the reading means the raw log covers it. */
const RAW_COVERS_S = 15 * 60;
/** Slack at the window's far edge: the log is never exactly continuous. */
const EDGE_S = 20 * 60;

interface Probe { key: string; epochS: number; tempC: number }

function lowerBound(rows: TempRow[], t: number): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (rows[m].epoch_s < t) lo = m + 1; else hi = m; }
  return lo;
}

/** true frozen, false clear, undefined not decidable from what the phone holds yet. */
async function judge(deviceId: string, probes: Probe[]): Promise<Map<string, boolean | undefined>> {
  const out = new Map<string, boolean | undefined>();
  const open = probes.filter((p) => {
    const v = verdicts.get(p.key);
    if (v !== undefined) out.set(p.key, v);
    return v === undefined;
  });
  if (!open.length) return out;
  try {
    const from = Math.min(...open.map((p) => p.epochS)) - FROZEN_LOOK_S;
    const to = Math.max(...open.map((p) => p.epochS)) + FROZEN_LOOK_S;
    const hours: TempHour[] = (await DB.listRollups(deviceId, from))
      .filter((h) => h.hour_s <= to)
      .map((h) => ({ hour_s: h.hour_s, temp_avg: h.temp_avg, v_max: h.v_max, n: h.n }))
      .sort((a, b) => a.hour_s - b.hour_s);
    // ⚠️ THE SAME QUESTION ON THE SAME LOG HAS THE SAME ANSWER (Chris, 2026-10-22). Undecided probes stay open,
    // so this re-read the same day-wide spans (20,000 rows on 733a) on every refresh to answer "undecided"
    // again; on a phone that is seconds of a busy JS thread. Reused only while the probes, the rollups and
    // the log span are all unchanged (DB.sampleSpanFingerprint).
    const memoKey = `${deviceId}|${open.map((p) => `${p.key}@${p.epochS}:${p.tempC}`).join(',')}`;
    let fp: string | null = null;
    try { fp = `${await DB.sampleSpanFingerprint(deviceId, from, to)}|${JSON.stringify(hours)}`; } catch { fp = null; }
    const hit = fp != null ? judgeMemo.get(memoKey) : undefined;
    if (hit && hit.fp === fp) {
      for (const [k, v] of hit.out) out.set(k, v);
      return out;
    }
    const rows: TempRow[] = (await DB.listSamples(deviceId, from, to))
      .map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts }))
      .sort((a, b) => a.epoch_s - b.epoch_s);
    // ⚠️ THE PARKED RULE TOO, NOT ONLY THE ENGINE RULE (B1.6 review round 2).
    // This judged with frozenRunAround / frozenHoursAround alone, so a stored
    // resting reading inside a parked freeze (11.5 h at one value, no engine)
    // kept its history dot on a phone whose detectors had not run - while
    // tempValidAt refused the same reading and sync stored its soc null.
    // frozenRuns (both rules) once over the whole log read, then each probe as
    // ocvTempValid tests it. The hourly fallback (raw pruned after SAMPLE_RETENTION_S, 30 days)
    // keeps the engine rule only: with no engine, a working sensor dithering
    // one LSB in a stable garage averages the same to a hundredth hour after
    // hour, so "identical hourly averages" is not evidence of a freeze there.
    // Readings that old are refused by their TEMP_FROZEN annotation, written
    // while the raw rows still existed (cloud pull today; B4.6 phone-side). The
    // 733a crank set refused is unchanged (#85-95): no natural run there is
    // longer than 16 min (data review; frozenRuns.test.ts pins the set).
    const runs = frozenRuns(rows);
    const rawEnd = rows.length ? rows[rows.length - 1].epoch_s : -Infinity;
    const rollEnd = hours.length ? hours[hours.length - 1].hour_s + 3600 : -Infinity;
    for (const p of open) {
      const a = lowerBound(rows, p.epochS - FROZEN_LOOK_S);
      const b = lowerBound(rows, p.epochS + FROZEN_LOOK_S + 1);
      const slice = rows.slice(a, b);
      const i = lowerBound(slice, p.epochS);
      const nearest = Math.min(
        i < slice.length ? Math.abs(slice[i].epoch_s - p.epochS) : Infinity,
        i > 0 ? Math.abs(slice[i - 1].epoch_s - p.epochS) : Infinity,
      );
      const raw = nearest <= RAW_COVERS_S;
      const run = raw
        ? frozenRunAround(slice, p.epochS, p.tempC) ?? (ocvTempValid({ tempC: p.tempC, atS: p.epochS, runs }).valid ? null : true)
        : frozenHoursAround(hours, p.epochS, p.tempC);
      if (run) {
        verdicts.set(p.key, true);
        out.set(p.key, true);
        continue;
      }
      const hourOf = Math.floor(p.epochS / 3600) * 3600;
      const covered = raw
        ? slice[0].epoch_s <= p.epochS - FROZEN_LOOK_S + EDGE_S && rawEnd >= p.epochS + FROZEN_LOOK_S - EDGE_S
        : hours.some((h) => h.hour_s === hourOf) && rollEnd >= p.epochS + FROZEN_LOOK_S;
      if (covered) verdicts.set(p.key, false);
      out.set(p.key, covered ? false : undefined);
    }
    if (fp != null) remember(judgeMemo, memoKey, { fp, out: open.map((p): [string, boolean | undefined] => [p.key, out.get(p.key)]) });
  } catch { /* nothing decided: everything is graded as before */ }
  return out;
}

/** judge's last answer per set of open probes, with the evidence fingerprint it was given on. */
const judgeMemo = new Map<string, { fp: string; out: [string, boolean | undefined][] }>();
/** How many call shapes each memo keeps (the headline, the history list and a crank screen ask differently). */
const MEMO_MAX = 16;
function remember<V>(memo: Map<string, V>, key: string, value: V): void {
  memo.delete(key);
  memo.set(key, value);
  while (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value as string);
}

const crankKey = (deviceId: string, c: CrankEvent) => `${deviceId}:c:${c.seq}:${c.epochS}`;

/** The device's live annotations, or [] when they cannot be read (nothing is decided from a failed read). */
async function liveAnnotations(deviceId: string): Promise<DqAnnotation[]> {
  try {
    return (await DB.listAnnotations(deviceId)).filter((a) => a.retracted_at == null);
  } catch {
    return [];
  }
}

/**
 * Is `epochS` inside a live annotation of one of TEMP_FAULT_KINDS (TEMP_FROZEN,
 * TEMP_STUCK_REPORTED, TEMP_INVALID, TEMP_ABSENT)? Pure; exported for tests.
 */
export function inTempFault(anns: readonly DqAnnotation[], deviceId: string, epochS: number): boolean {
  if (!Number.isFinite(epochS)) return false;
  return anns.some((a) => a.device_id === deviceId && a.retracted_at == null && TEMP_FAULT_KINDS.includes(a.kind)
    && a.from_s <= epochS && (a.to_s == null || a.to_s >= epochS));
}

/**
 * The cranks, with tempFrozen set on those the log shows stuck.
 * `decidedOnly` also drops cranks the phone cannot judge yet - for the
 * battery baseline, which is written once and never recomputed.
 */
export async function markFrozenTemps(
  deviceId: string, cranks: CrankEvent[], opts: { decidedOnly?: boolean } = {},
): Promise<CrankEvent[]> {
  const anns = await liveAnnotations(deviceId);
  const annotated = (c: CrankEvent) => c.epochS != null && inTempFault(anns, deviceId, c.epochS);
  const probes = cranks
    .filter((c) => c.epochS != null && Number.isFinite(c.epochS) && c.tempC != null && Number.isFinite(c.tempC)
      && !annotated(c))
    .map((c) => ({ key: crankKey(deviceId, c), epochS: c.epochS!, tempC: c.tempC! }));
  const v = await judge(deviceId, probes);
  return cranks
    .filter((c) => !opts.decidedOnly || c.tempC == null || !Number.isFinite(c.tempC) || c.epochS == null
      || annotated(c) || v.get(crankKey(deviceId, c)) !== undefined)
    .map((c) => (annotated(c) || v.get(crankKey(deviceId, c)) ? { ...c, tempFrozen: true } : c));
}

/** Resting readings, with tempFrozen set on those taken at a stuck temperature (the 10-19 12-hour row on 733a). */
export async function markFrozenAnchors(deviceId: string, anchors: RestedAnchor[]): Promise<RestedAnchor[]> {
  const anns = await liveAnnotations(deviceId);
  const annotated = (x: RestedAnchor) => inTempFault(anns, deviceId, x.epochS);
  const key = (x: RestedAnchor) => `${deviceId}:a:${x.epochS}:${x.tempC}`;
  const probes = anchors
    .filter((x) => x.tempC != null && Number.isFinite(x.tempC) && Number.isFinite(x.epochS) && !annotated(x))
    .map((x) => ({ key: key(x), epochS: x.epochS, tempC: x.tempC! }));
  const v = await judge(deviceId, probes);
  return anchors.map((x) => (annotated(x) || v.get(key(x)) ? { ...x, tempFrozen: true } : x));
}

/* ------------------------------------------------------------------ *
 * Temperature validity for the OCV paths (plan B1.6, D6)
 * ------------------------------------------------------------------ */

/**
 * A buildRests `tempInvalidAt` for this device: true where the temperature is
 * missing, where a live annotation excluding 'temperature' covers the moment,
 * or - when the caller hands over the log rows it already holds - where those
 * rows show a qualifying frozen run (engine or parked rule) at that
 * temperature. Reads the annotations once; frozenRuns is computed once.
 *
 * ⚠️ THE LOG DECIDES TOO (B1.6 review). Annotations exist only once the
 * detectors have run, which today is the end of a cloud pull; a phone with no
 * cloud, or the window before the pull, would otherwise convert a reading
 * taken at a frozen temperature. buildRests applies the same log test itself
 * over its own `log`; a reading outside the rows given here is judged by its
 * annotations only, so callers with a single reading older than their rows
 * use tempValidAt, which reads the log around it.
 */
export async function tempInvalidAtFor(
  deviceId: string, rows?: readonly TempRow[] | null,
): Promise<(epochS: number, tempC: number | null) => boolean> {
  const anns = await liveAnnotations(deviceId);
  // One judge for every row the caller asks about (tempValidityJudge: ocvTempValid's answer, indexed).
  const judge = tempValidityJudge({ runs: rows?.length ? frozenRuns(rows) : [], annotations: anns, deviceId });
  return (epochS, tempC) => !judge(tempC, epochS).valid;
}

export interface TempValidityAt { valid: boolean; reason: TempInvalidReason | null }

/**
 * Is the temperature `tempC` logged at `epochS` a measurement? The phone's
 * full answer for ONE reading (the board's resting reading on each sync):
 * null/non-finite, the board's TEMP_STUCK flag, a qualifying frozen run in
 * the log FROZEN_LOOK_S either side (engine or parked rule), or a live
 * temperature annotation. A failed read of the log or the annotations
 * decides nothing by itself; the other tests still run.
 */
export async function tempValidAt(
  deviceId: string, epochS: number, tempC: number | null | undefined, opts: { tempStuck?: boolean | null } = {},
): Promise<TempValidityAt> {
  if (tempC == null || !Number.isFinite(tempC)) return { valid: false, reason: 'none' };
  if (opts.tempStuck === true) return { valid: false, reason: 'stuck-flag' };
  const anns = await liveAnnotations(deviceId);
  let rows: TempRow[] = [];
  try {
    rows = (await DB.listSamples(deviceId, epochS - FROZEN_LOOK_S, epochS + FROZEN_LOOK_S))
      .map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts }));
  } catch { /* no log: the annotations still decide */ }
  return ocvTempValid({ tempC, atS: epochS, rows, annotations: anns, deviceId });
}

/**
 * Where an unbroken stretch of temperature annotations that reaches `fromS`
 * began: walk back through every live annotation excluding 'temperature' that
 * ends at or within one second of the current start. 733a reads its open
 * continuation (from the seed's to_s + 1) back through the seeded freeze
 * (10-18 11:08:16Z) and the TEMP_INVALID lead-up before it (10:54:05Z), so
 * "temperature unavailable since" names when the sensor actually stopped,
 * not when a detector row was last split. Pure; exported for tests.
 */
export function unavailableSince(anns: readonly DqAnnotation[], deviceId: string, fromS: number): number {
  const temp = anns.filter((a) => a.device_id === deviceId && a.retracted_at == null && a.to_s != null
    && isDqKind(a.kind) && DQ_POLICY[a.kind].purposes.includes('temperature'));
  let since = fromS;
  for (;;) {
    const prev = temp.filter((a) => a.from_s < since && a.to_s! >= since - 1);
    if (!prev.length) return since;
    since = Math.min(...prev.map((a) => a.from_s));
  }
}

export interface LiveTempGate {
  /** May the live telemetry temperature correct the SoC right now? */
  valid: boolean;
  reason: TempInvalidReason | null;
  /** Where the invalid stretch began, board epoch s, when known. */
  sinceS: number | null;
}

/**
 * The store's live gate, recomputed after each sync and on connect (never per
 * frame): invalid while a live temperature annotation covers the newest
 * logged row (an OPEN one covers everything after its start), while the
 * board flags its sensor stuck, or while the newest rows sit in an open
 * frozen run (either rule) - so a phone whose detectors have not run (no
 * cloud) still sees a freeze in its own log.
 */
export async function liveTempGate(deviceId: string, opts: { tempStuck?: boolean | null } = {}): Promise<LiveTempGate> {
  if (opts.tempStuck === true) return { valid: false, reason: 'stuck-flag', sinceS: null };
  let newest: number | null = null;
  try { newest = (await DB.latestSample(deviceId, 0))?.epoch_s ?? null; } catch { newest = null; }
  const anns = await liveAnnotations(deviceId);
  const open = anns.filter((a) => a.device_id === deviceId && a.retracted_at == null
    && isDqKind(a.kind) && DQ_POLICY[a.kind].purposes.includes('temperature')
    && (a.to_s == null || (newest != null && a.to_s >= newest && a.from_s <= newest)))
    .sort((x, y) => x.from_s - y.from_s);
  if (open.length) return { valid: false, reason: 'annotation', sinceS: unavailableSince(anns, deviceId, open[0].from_s) };
  if (newest != null) {
    try {
      const rows = (await DB.listSamples(deviceId, newest - FROZEN_LOOK_S, newest))
        .map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts }));
      const run = frozenRuns(rows).find((r) => r.open);
      if (run) return { valid: false, reason: run.rule === 'engine' ? 'frozen-engine' : 'frozen-parked', sinceS: run.fromS };
    } catch { /* no log: nothing more to judge */ }
  }
  return { valid: true, reason: null, sinceS: null };
}

/* ------------------------------------------------------------------ *
 * Crank context for the health gate and headline (plan B3.3)
 * ------------------------------------------------------------------ */

/** Rest-class verdicts that can no longer change (decided from the log), per crank. */
const restVerdicts = new Map<string, RestClass>();
/** Capture revisions already written to crank_events this session. */
const revWritten = new Set<string>();
/**
 * SOH-5 pre-crank temperatures judged on raw rows (TEMP_IMPLAUSIBLE_MIN_ROWS
 * or more), per crank: kept so a verdict taken while the raw log existed
 * survives its pruning for the rest of the session (the rollup fallback is
 * coarser). A pre-crank median of rows that are already logged cannot change.
 */
const preTempJudged = new Map<string, { medianC: number; n: number }>();
/** TEMP_INVALID rows markCrankContext has written (or found stored) this session, per crank. */
const tempInvalidWritten = new Set<string>();

/**
 * ⚠️ E46: FORGET THE VERDICTS TAKEN ON A LOG THAT HAS SINCE GROWN BACKWARDS. restVerdicts and preTempJudged are kept
 * for the session because a crank's log "cannot change" - true while the log only grows at its new end and shrinks
 * at its old one. A pull can now add rows below what this device held (the one-time read of the 30-day window, a
 * restore racing a screen), and a verdict taken on the hourly fallback before them would be kept over the raw rows
 * now held: on 2026-12-02's rows it moved the inner band of Luke's health chart on a device that drew the screen
 * before its first sync. Called by the pull with the oldest epoch it brought; every crank after it is judged again.
 */
export function forgetLogVerdictsFrom(deviceId: string, fromEpochS: number): void {
  let dropped = false;
  for (const m of [restVerdicts, preTempJudged] as Map<string, unknown>[]) {
    for (const k of [...m.keys()]) {
      const [dev, , epoch] = k.split(':');
      if (dev === deviceId && Number(epoch) > fromEpochS) { m.delete(k); dropped = true; }
    }
  }
  if (dropped) cacheGen++;
}

/** The detector name and version on the TEMP_INVALID rows markCrankContext writes. */
export const TEMP_IMPLAUSIBLE_DETECTOR = 'markCrankContext';
export const TEMP_IMPLAUSIBLE_DETECTOR_VERSION = 1;

/**
 * The TEMP_INVALID point row that makes a raw-row temp-implausible verdict
 * DURABLE (B3.3 review round 3). Pure; exported for tests.
 */
export function tempImplausibleAnnotation(
  deviceId: string, c: { seq: number; epochS: number; tempC: number }, medianC: number, rows: number, nowS: number,
): DqAnnotation {
  const from = Math.round(c.epochS);
  return {
    // B4.6: in markCrankContext's own id namespace (DQ_SCOPED_WRITERS), so a
    // spike detectSpike finds in the crank's second is a separate row.
    id: annotationId(deviceId, 'TEMP_INVALID', from, TEMP_IMPLAUSIBLE_DETECTOR), device_id: deviceId, kind: 'TEMP_INVALID', from_s: from, to_s: from,
    source: 'detector', detector: TEMP_IMPLAUSIBLE_DETECTOR, detector_version: TEMP_IMPLAUSIBLE_DETECTOR_VERSION,
    params: { seq: c.seq, temp_c: c.tempC, log_median_c: medianC, rows, rule: 'temp-implausible' },
    note: null, retracted_at: null, created_at: nowS, updated_at: nowS,
  };
}

/**
 * Marks each crank for the health gate and headline (plan B3.3):
 *  - dqKinds: the live annotations covering it that refuse a crank (TEM-1);
 *  - preTempMedianC / preTempRows: the logged temperature before it (SOH-5);
 *  - restClass: restedStart over the log, the hourly rollups (the fallback
 *    once raw rows are pruned), every crank record of the device and the
 *    time-excluding annotations (SOH-7, C16) - "markRestClass";
 *  - captureRev: captureRevFor over `timeline` when one is passed (TEM-8);
 *  - prevStartGapS: the gap to the board's previous crank (withStartGaps, E34)
 *    when `deviceCranks` is passed - EVERY crank of the board, any battery.
 *    Without it the gap is not determined and no crank is a loaded start.
 * One annotation read, one log read and one rollup read per call. A failed
 * read decides nothing: the crank keeps no mark from it (so it is never
 * classed 'rested' on missing evidence).
 */
export async function markCrankContext(
  deviceId: string, cranks: GradedCrank[],
  opts: { timeline?: readonly FirmwareSpan[]; deviceCranks?: readonly { seq: number; epochS: number | null }[] } = {},
): Promise<GradedCrank[]> {
  const dated = cranks.filter((c) => c.epochS != null && Number.isFinite(c.epochS));
  if (!cranks.length) return cranks;
  const anns = await liveAnnotations(deviceId);
  const from = dated.length ? Math.min(...dated.map((c) => c.epochS!)) - REST_8H_S - REST_MAX_GAP_S - 3600 : 0;
  const to = dated.length ? Math.max(...dated.map((c) => c.epochS!)) : 0;
  // ⚠️ THE SAME CRANKS ON THE SAME EVIDENCE GET THE SAME MARKS (Chris, 2026-10-22). This read the whole log
  // from the oldest crank on (87,000 rows on 733a) on every fleet refresh, every crank-list open and every
  // sync, to re-mark cranks whose marks could not have changed; on a phone that is seconds of busy JS
  // thread, and taps waited behind it. The last result is reused while every input is the same: the cranks
  // themselves, the annotations, the timeline, the other cranks, the rollups, the log span (count and sum
  // of epochs, DB.sampleSpanFingerprint) and this module's own caches (cacheGen).
  let memoKey: string | null = null;
  let fpBase: string | null = null;
  let preRolled: DB.RollupRow[] | null = null;
  try {
    preRolled = dated.length ? (await DB.listRollups(deviceId, from)).filter((h) => h.hour_s <= to) : [];
    memoKey = `${deviceId}|${JSON.stringify(cranks)}`;
    fpBase = [
      JSON.stringify(anns),
      opts.timeline ? JSON.stringify(opts.timeline) : '-',
      opts.deviceCranks ? opts.deviceCranks.map((c) => `${c.seq}:${c.epochS}`).join(',') : 'self',
      dated.length ? await DB.sampleSpanFingerprint(deviceId, from, to) : '-',
      JSON.stringify(preRolled),
    ].join('|');
  } catch { memoKey = null; fpBase = null; preRolled = null; }
  const hit = memoKey != null ? contextMemo.get(memoKey) : undefined;
  if (hit && hit.fp === `${fpBase}|${cacheGen}`) return cranks.map((c, i) => ({ ...c, ...hit.marks[i] }) as GradedCrank);
  let rows: (RestLogRow & { temp_c: number | null })[] = [];
  let hours: RestHour[] = [];
  let tempHours: { hour_s: number; temp_avg: number | null; n: number }[] = [];
  let logOk = false;
  if (dated.length) {
    try {
      rows = (await DB.listSamples(deviceId, from, to))
        .map((r) => ({ epoch_s: r.epoch_s, volts: r.volts, amps: r.amps, temp_c: r.temp_c }))
        .sort((a, b) => a.epoch_s - b.epoch_s);
      const rolled = preRolled ?? (await DB.listRollups(deviceId, from)).filter((h) => h.hour_s <= to);
      hours = rolled.map((h) => ({ hour_s: h.hour_s, v_max: h.v_max, a_min: h.a_min, a_max: h.a_max, n: h.n }));
      tempHours = rolled.map((h) => ({ hour_s: h.hour_s, temp_avg: h.temp_avg, n: h.n }));
      logOk = true;
    } catch { logOk = false; }
  }
  const timeFaults = timeFaultsOf(anns, deviceId);
  const others = opts.deviceCranks ?? cranks;
  const toPersist: { key: string; row: DqAnnotation }[] = [];
  // What this call adds to each crank, kept apart from the crank so the memo can lay it on the next call's.
  const marks: Partial<GradedCrank>[] = [];
  const done = (c: GradedCrank, m: Partial<GradedCrank>): GradedCrank => { marks.push(m); return { ...c, ...m } as GradedCrank; };
  // E34: only from every crank of the board; a partial list could miss the start just before.
  const gapped = opts.deviceCranks ? withStartGaps(cranks, opts.deviceCranks) : null;
  const marked = cranks.map((c, i): GradedCrank => {
    const out: Partial<GradedCrank> = { dqKinds: dqKindsAt(anns, deviceId, c.epochS) };
    if (opts.timeline) out.captureRev = captureRevFor(c, opts.timeline).rev;
    if (gapped) out.prevStartGapS = gapped[i].prevStartGapS;
    if (c.epochS == null || !Number.isFinite(c.epochS)) return done(c, { ...out, restClass: 'unknown' });
    const key = `${deviceId}:${c.seq}:${c.epochS}`;
    if (logOk) {
      // ⚠️ THE TEMP-IMPLAUSIBLE REFUSAL MUST NOT LAPSE WHEN THE RAW LOG IS
      // PRUNED (B3.3 review): raw rows first (and remembered); with fewer than
      // TEMP_IMPLAUSIBLE_MIN_ROWS, this session's raw verdict; else the hourly
      // rollups (preCrankTempFromRollups).
      // F1: the window's own rows (binary search over the sorted log), not the whole log per crank.
      const pt = preCrankTemp(preCrankTempRows(rows, c.epochS), c.epochS);
      const kept = preTempJudged.get(key);
      if (pt.medianC != null && pt.n >= TEMP_IMPLAUSIBLE_MIN_ROWS) {
        const was = preTempJudged.get(key);
        if (!was || was.medianC !== pt.medianC || was.n !== pt.n) { preTempJudged.set(key, { medianC: pt.medianC, n: pt.n }); cacheGen++; }
        out.preTempMedianC = pt.medianC;
        out.preTempRows = pt.n;
        // ⚠️ AND ACROSS APP RESTARTS (B3.3 review round 3). The session Map
        // dies with the app; the rollup check that follows the prune is
        // coarser and misses cranks 17-22 °C off their 10-minute median (733a
        // #4 and #84), so a later session could admit a crank refused today
        // and move the headline with no new data. A raw-row refusal is
        // written as a TEMP_INVALID point at the crank (the same rule as
        // refusalCore: TEMP_IMPLAUSIBLE_MIN_ROWS rows, more than
        // TEMP_IMPLAUSIBLE_C away), which refuses it as dq-temperature for
        // good and syncs. Not written while a live TEMP_INVALID already covers
        // the crank. Its id is markCrankContext's own (DQ_SCOPED_WRITERS, B4.6):
        // if that covering row is a spike that is later retracted, this row is
        // then written as a separate live row instead of landing on the
        // retracted one.
        if (c.tempC != null && Number.isFinite(c.tempC) && Math.abs(c.tempC - pt.medianC) > TEMP_IMPLAUSIBLE_C
            && !tempInvalidWritten.has(key) && !(out.dqKinds ?? []).includes('TEMP_INVALID')) {
          toPersist.push({ key, row: tempImplausibleAnnotation(deviceId, { seq: c.seq, epochS: c.epochS, tempC: c.tempC }, pt.medianC, pt.n,
            Math.round(Date.now() / 1000)) });
        }
      } else if (kept) {
        out.preTempMedianC = kept.medianC;
        out.preTempRows = kept.n;
      } else {
        const hr = preCrankTempFromRollups(tempHours, c.epochS, c.tempC ?? null);
        if (hr.medianC != null) {
          out.preTempMedianC = hr.medianC;
          out.preTempRows = hr.n;
          out.preTempSource = 'rollup';
        } else {
          out.preTempMedianC = pt.medianC;
          out.preTempRows = pt.n;
        }
      }
    }
    const cached = restVerdicts.get(key);
    if (cached) return done(c, { ...out, restClass: cached });
    if (!logOk) return done(c, { ...out, restClass: 'unknown' });
    // F1: only the rows restFromLog can read for this crank (restLogRows), not the whole log per crank.
    const restRows = restLogRows(rows, c.epochS);
    const verdict = restedStart(c, restRows, { cranks: others, hours, timeFaults });
    // ⚠️ CACHED ONLY FROM THE WHOLE EVIDENCE (B4.2 review): restedStart reads the other crank records as signs
    // of a restart, so a verdict taken without every crank of the device (deviceCranks) is used for this call
    // but never kept for the headline to reuse.
    if (verdict !== 'unknown' && opts.deviceCranks && restVerdicts.get(key) !== verdict) { restVerdicts.set(key, verdict); cacheGen++; }
    // E45 (c): an 'unknown' that can never become rested is marked final (decided, still not rested).
    if (verdict === 'unknown' && restUnknownIsFinal(c)) {
      return done(c, { ...out, restClass: verdict, restFinal: true });
    }
    return done(c, { ...out, restClass: verdict });
  });
  // A failed write decides nothing: the session verdict still refuses, and the
  // row is tried again on the next refresh.
  let persisted = true;
  for (const { key, row } of toPersist) {
    try {
      await DB.upsertAnnotation(row);
      if (!tempInvalidWritten.has(key)) { tempInvalidWritten.add(key); cacheGen++; }
    } catch { persisted = false; /* retried next refresh */ }
  }
  // Remembered only from a complete pass: the log read, every write made (a failed one is retried next call).
  if (memoKey != null && fpBase != null && persisted && (logOk || !dated.length) && marks.length === cranks.length) {
    remember(contextMemo, memoKey, { fp: `${fpBase}|${cacheGen}`, marks });
  }
  return marked;
}

/** markCrankContext's last marks per set of cranks, with the evidence fingerprint they were computed on. */
const contextMemo = new Map<string, { fp: string; marks: Partial<GradedCrank>[] }>();
/** Bumped whenever restVerdicts, preTempJudged or tempInvalidWritten change: part of the memo's fingerprint. */
let cacheGen = 0;

/**
 * E34: only the gap to the board's previous crank (CrankMarks.prevStartGapS, withStartGaps), from EVERY crank of the
 * board, for a caller whose cranks markCrankContext marked without `deviceCranks` (the vehicle screen's newest 40,
 * the summary CSV). Nothing else is marked or changed. A failed read leaves every gap undetermined, so no crank
 * becomes a loaded start on missing evidence (strict).
 */
export async function markStartGaps<T extends GradedCrank>(deviceId: string, cranks: T[]): Promise<T[]> {
  if (!cranks.some((c) => c.flags & CFlag.REST_UNCERTAIN)) return cranks;
  try {
    const deviceCranks = (await DB.listCranks(deviceId, 100_000)).map((c) => ({ seq: c.seq, epochS: c.epochS }));
    return withStartGaps(cranks, deviceCranks);
  } catch {
    return cranks;
  }
}

/** SOH-7's name for the rest-class pass (plan B3.3): markCrankContext marks the rest class with the rest. */
export const markRestClass = markCrankContext;

/**
 * TEM-8: stamp crank_events.capture_rev / capture_rev_source with each crank's
 * revision (DB.setCaptureRev), once per crank per session. Only a known
 * revision is written - never null over a stored one - and no measured field
 * is touched. A failed write is retried on the next refresh.
 */
export async function backfillCaptureRevs(deviceId: string, cranks: readonly CrankEvent[], timeline: readonly FirmwareSpan[]): Promise<number> {
  let n = 0;
  for (const c of cranks) {
    const key = `${deviceId}:${c.seq}`;
    if (revWritten.has(key)) continue;
    const { rev, source } = captureRevFor(c, timeline);
    if (rev == null || source == null) continue;
    try {
      if (await DB.setCaptureRev(deviceId, c.seq, rev, source)) n++;
      revWritten.add(key);
    } catch { /* retried next refresh */ }
  }
  return n;
}
