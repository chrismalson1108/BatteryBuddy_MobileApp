/**
 * Data-quality annotations: one store of "these rows are not good for that
 * purpose", shared by every algorithm, the export, the fixtures and the
 * harness (plan 2026-10-20, section 4.2, package B1.3).
 *
 * ⚠️ WHY ONE TABLE. Seven fault classes and the 10-18 ground test were stored
 * nowhere. Each analysis re-derived its own exclusions - the frozen sensor in
 * one place, the rail rows in another, the clock shift in a spreadsheet - so a
 * backtest of state of charge and a backtest of health could not be compared:
 * they had silently dropped different rows. DQ_POLICY is the single answer to
 * "may this row be used for this purpose", and it is snapshot-tested.
 *
 * ⚠️ ROWS ARE NEVER DELETED, AND NEITHER ARE ANNOTATIONS. An annotation excludes
 * rows for the purposes its kind lists and nothing else; the row stays where it
 * is. CLOCK_SHIFTED re-times (trueEpoch) and never drops. An annotation that
 * turns out wrong is RETRACTED (retracted_at set), never removed, so the record
 * of what was believed and when survives.
 *
 * ⚠️ THE TIME BASE IS THE STORED ROWS' OWN CLOCK. from_s / to_s are in the same
 * epoch the samples, cranks and rollups are stored under - the BOARD's clock -
 * because that is the number every consumer holds when it asks excludedAt().
 * Evidence that arrives on the phone's clock (link_events, estimator read_at,
 * calibration read_at) is converted with boardEpoch() through the CLOCK_SHIFTED
 * annotations before it is stored. On 2026-10-18 the board ran 261 s behind
 * from its watchdog reboot to the next sync; the boot burst therefore sits at
 * board 02:52:23, not at the phone's 02:56:44.
 *
 * ⚠️ to_s NULL IS "STILL OPEN", AND OPEN EXCLUDES FOR EVER. A detector never
 * closes an interval because time passed; only rows on the phone showing the
 * fault over can close it. Until then the fault is assumed to continue, which
 * excludes too much rather than too little - the safe direction (decision D20).
 *
 * Pure: no database, no clock. The store lives in src/db (data_annotations),
 * the detectors in src/lib/dq.
 */

/** The fault kinds (plan 4.2). Interval kinds carry a bit; the two point kinds do not. */
export type DqKind =
  | 'TEMP_FROZEN' | 'TEMP_INVALID' | 'RAIL' | 'CLOCK_SHIFTED' | 'BOOT_BURST' | 'INTERLEAVED'
  | 'BENCH' | 'MULTISTREAM_WINDOW' | 'GROUND_TEST' | 'INSTALL_CHANGE' | 'TEMP_STUCK_REPORTED'
  | 'TEMP_ABSENT' | 'EARLY_FW_ERA' | 'CLOCK_UNRELIABLE' | 'CALIBRATION_CHANGE' | 'CAPTURE_CHANGE';

/**
 * What a row may be used for.
 * - temperature: any temperature-normalised figure (R25, OCV-to-SoC, the
 *   capacity factor, tempco fits, temperature features);
 * - current / charge: a current reading, and anything integrated from one;
 * - voltage_abs: an absolute voltage (only BENCH removes it);
 * - crank_r: a crank's resistance;
 * - ocv: a resting-voltage / state-of-charge reading;
 * - time: the row's stored epoch is the true time;
 * - trend_boundary: fits must split here. NOTHING IS EXCLUDED FOR IT.
 */
export type DqPurpose =
  | 'temperature' | 'current' | 'charge' | 'voltage_abs' | 'crank_r' | 'ocv' | 'time' | 'trend_boundary';

export const DQ_PURPOSES: readonly DqPurpose[] = [
  'temperature', 'current', 'charge', 'voltage_abs', 'crank_r', 'ocv', 'time', 'trend_boundary',
];

export type DqSource = 'detector' | 'owner' | 'analysis';

export interface DqPolicy {
  /** Bit in dq_flags; null for the point kinds, which mark a boundary and exclude nothing. */
  bit: number | null;
  /** 'point' annotations have from_s == to_s and only ever mark a trend boundary. */
  shape: 'interval' | 'point';
  purposes: readonly DqPurpose[];
}

/**
 * The exclusion policy, plan section 4.2, verbatim. It follows from physics:
 * a temperature fault invalidates only temperature-normalised quantities; a
 * current fault invalidates current, charge and crank resistance; a clock fault
 * invalidates time (and, where the rest clock depends on it, OCV and charge).
 *
 * GROUND_TEST includes crank_r because moving the board's ground can shift the
 * voltage reference by up to 85 mV (850 A x 100 uOhm) during a crank (D40).
 */
export const DQ_POLICY: Readonly<Record<DqKind, DqPolicy>> = {
  TEMP_FROZEN:         { bit: 1,    shape: 'interval', purposes: ['temperature'] },
  TEMP_INVALID:        { bit: 2,    shape: 'interval', purposes: ['temperature'] },
  RAIL:                { bit: 4,    shape: 'interval', purposes: ['current', 'charge', 'crank_r'] },
  CLOCK_SHIFTED:       { bit: 8,    shape: 'interval', purposes: ['time'] },
  BOOT_BURST:          { bit: 16,   shape: 'interval', purposes: ['temperature', 'current', 'charge', 'crank_r', 'ocv'] },
  INTERLEAVED:         { bit: 32,   shape: 'interval', purposes: ['time', 'temperature', 'current', 'charge', 'ocv'] },
  BENCH:               { bit: 64,   shape: 'interval', purposes: DQ_PURPOSES },
  MULTISTREAM_WINDOW:  { bit: 128,  shape: 'interval', purposes: ['ocv', 'charge'] },
  GROUND_TEST:         { bit: 256,  shape: 'interval', purposes: ['current', 'charge', 'crank_r', 'trend_boundary'] },
  INSTALL_CHANGE:      { bit: 512,  shape: 'interval', purposes: ['current', 'charge', 'crank_r', 'trend_boundary'] },
  TEMP_STUCK_REPORTED: { bit: 1024, shape: 'interval', purposes: ['temperature'] },
  TEMP_ABSENT:         { bit: 2048, shape: 'interval', purposes: ['temperature'] },
  EARLY_FW_ERA:        { bit: 4096, shape: 'interval', purposes: ['trend_boundary'] },
  CLOCK_UNRELIABLE:    { bit: 8192, shape: 'interval', purposes: ['time', 'ocv', 'charge'] },
  CALIBRATION_CHANGE:  { bit: null, shape: 'point',    purposes: ['trend_boundary'] },
  CAPTURE_CHANGE:      { bit: null, shape: 'point',    purposes: ['trend_boundary'] },
};

export const DQ_KINDS = Object.keys(DQ_POLICY) as DqKind[];

export function isDqKind(k: unknown): k is DqKind {
  return typeof k === 'string' && Object.prototype.hasOwnProperty.call(DQ_POLICY, k);
}

/**
 * One annotation, shaped exactly like a data_annotations row (local and
 * cloud), with params parsed. Times are the stored rows' (board) epoch
 * seconds; to_s inclusive, null = still open.
 */
export interface DqAnnotation {
  id: string;
  device_id: string;
  kind: DqKind;
  from_s: number;
  to_s: number | null;
  source: DqSource;
  /** The detector's name (e.g. 'detectRail'); null for owner and analysis entries. */
  detector: string | null;
  detector_version: number | null;
  /** Evidence and parameters, e.g. CLOCK_SHIFTED { offset_s }. */
  params: Record<string, unknown> | null;
  note: string | null;
  retracted_at: number | null;
  created_at: number;
  updated_at: number;
}

/**
 * Writers OUTSIDE the dq runner (src/lib/dq) whose rows live in their own id
 * namespace: `${device_id}:${kind}:${from_s}:${detector}`.
 *
 * ⚠️ TWO JUDGEMENTS MUST NOT SHARE ONE ROW (B4.6, the B3.3 hand-off).
 * markCrankContext (src/lib/tempHealth.ts) writes a TEMP_INVALID point at a
 * crank refused temp-implausible; detectSpike writes a TEMP_INVALID point at a
 * single garbage reading. A spike logged in the crank's own second gave both
 * the same id, so whichever came second rewrote the first's detector and
 * params (upsertAnnotation updates a row of the same source), and a
 * retraction of one - the owner withdrawing the spike - silently withdrew the
 * crank's refusal too: markCrankContext's next write hit the retracted row,
 * and nothing un-retracts. Each writer here keeps its own row; neither rule
 * changes what it detects.
 *
 * Only detector rows can be scoped, and a scoped writer's rows MUST carry the
 * suffix (annotationProblem), so its rows never land in the runner's namespace.
 */
export const DQ_SCOPED_WRITERS: readonly string[] = ['markCrankContext'];

/**
 * The deterministic id every writer uses, so writing twice is one row (plan
 * 4.4). `writer` is passed only by a DQ_SCOPED_WRITERS writer, its detector name.
 */
export function annotationId(deviceId: string, kind: DqKind, fromS: number, writer?: string): string {
  return writer == null ? `${deviceId}:${kind}:${fromS}` : `${deviceId}:${kind}:${fromS}:${writer}`;
}

/** True for a row written by a DQ_SCOPED_WRITERS writer (its id carries the detector name). */
export function isScopedWriterRow(a: { source: string; detector: string | null }): boolean {
  return a.source === 'detector' && a.detector != null && DQ_SCOPED_WRITERS.includes(a.detector);
}

/** The id a row must have: the plain id, or for a scoped writer's row the id with its detector name. */
export function expectedAnnotationId(
  a: { device_id: string; kind: string; from_s: number; source: string; detector: string | null },
): string {
  return isScopedWriterRow(a)
    ? annotationId(a.device_id, a.kind as DqKind, a.from_s, a.detector!)
    : annotationId(a.device_id, a.kind as DqKind, a.from_s);
}

export const DQ_SOURCES: readonly DqSource[] = ['detector', 'owner', 'analysis'];

/**
 * Why `a` cannot be stored, or null when it can. The one rule every writer
 * applies: src/db checks it at the door (and throws), and the detector runner
 * checks every row BEFORE its write transaction, so one malformed candidate
 * (a fractional epoch from a future offset) is reported and skipped instead of
 * rolling back every other detector's rows on every sync.
 */
export function annotationProblem(a: DqAnnotation): string | null {
  if (!isDqKind(a.kind)) return `unknown annotation kind ${String(a.kind)}`;
  if (!DQ_SOURCES.includes(a.source)) return `annotation source must be one of ${DQ_SOURCES.join(', ')}`;
  if (!Number.isInteger(a.from_s)) return 'annotation from_s must be an integer epoch';
  if (a.to_s != null && (!Number.isInteger(a.to_s) || a.to_s < a.from_s)) {
    return 'annotation to_s must be null (open) or an integer epoch >= from_s';
  }
  if (a.id !== expectedAnnotationId(a)) {
    return `annotation id must be ${expectedAnnotationId(a)}`;
  }
  return null;
}

/* ------------------------------------------------------------------------ *
 * Thresholds. Each one's derivation is in plan B1.3 "Derivation"; the numbers
 * are pinned in __tests__/dataQuality.test.ts.
 * ------------------------------------------------------------------------ */

/**
 * TEMP_INVALID: a single reading more than this far from BOTH neighbours.
 * Over 74,652 clean 733a row triples (flags 0, both gaps <= 130 s) the largest
 * natural single-row step is 3.5 C and the 99.99th percentile 1.69 C; the one
 * known garbage read (10-18 11:06:56Z, board) is 21.5 C off.
 */
export const DQ_SPIKE_C = 5.0;
/**
 * A neighbour counts only if every step between the two rows is at most this
 * long - the log is contiguous there (10 s driving, 60 s parked cadence; two
 * missed rows still pass, a hole does not).
 */
export const DQ_NEIGHBOUR_GAP_S = 130;
/** RAIL: |I| at or above this fraction of full scale. The largest real crank is 902 A, 75 % of the 1,200 A rail. */
export const DQ_RAIL_FRACTION = 0.95;
/** A sample with I < 0 and V below this is a crank, not a rail fault (plan B1.3). */
export const DQ_CRANK_V = 10.5;
/** BOOT_BURST length after a WDT, PANIC or BROWNOUT reset. The one observed burst lasted 5.6 min. */
export const DQ_BOOT_BURST_S = 360;
/** TEMP_ABSENT: no finite temperature for at least this long while the volts are valid. */
export const DQ_ABSENT_S = 1800;

/**
 * Current-channel full scale in amps for a shunt in micro-ohms: the ADS131M02
 * input range (1.2 V) divided by the amplifier gain (10) and the shunt. With
 * no shunt reported, 100 uOhm (plan 4.5), which is the hardware as built.
 */
export const ADC_FULL_SCALE_V = 1.2;
export const CURRENT_AMP_GAIN = 10;
export const DEFAULT_SHUNT_MICRO_OHM = 100;
export function currentFullScaleA(shuntMicroOhm: number | null | undefined): number {
  const r = shuntMicroOhm != null && Number.isFinite(shuntMicroOhm) && shuntMicroOhm > 0
    ? shuntMicroOhm : DEFAULT_SHUNT_MICRO_OHM;
  return ADC_FULL_SCALE_V / CURRENT_AMP_GAIN / (r * 1e-6);
}

/* ------------------------------------------------------------------------ *
 * Queries. All of them ignore retracted annotations and other devices.
 * ------------------------------------------------------------------------ */

function live(anns: readonly DqAnnotation[], deviceId: string): DqAnnotation[] {
  return anns.filter((a) => a.device_id === deviceId && a.retracted_at == null && isDqKind(a.kind));
}

const endOf = (a: DqAnnotation): number => (a.to_s == null ? Infinity : a.to_s);

/** Exclusion purposes exclude; trend_boundary never does. */
function excludes(a: DqAnnotation, purpose: DqPurpose): boolean {
  return purpose !== 'trend_boundary' && DQ_POLICY[a.kind].purposes.includes(purpose);
}

/**
 * The live annotations of `deviceId` that exclude `purpose` anywhere in
 * [fromS, toS] (inclusive), oldest first. For a reason string or an export
 * column; excludedAt / excludedOverlap are the yes/no forms.
 */
export function coveringAnnotations(
  anns: readonly DqAnnotation[], deviceId: string, fromS: number, toS: number, purpose: DqPurpose,
): DqAnnotation[] {
  if (!Number.isFinite(fromS) || !Number.isFinite(toS)) return [];
  const lo = Math.min(fromS, toS), hi = Math.max(fromS, toS);
  return live(anns, deviceId)
    .filter((a) => excludes(a, purpose) && a.from_s <= hi && endOf(a) >= lo)
    .sort((a, b) => a.from_s - b.from_s);
}

/**
 * A stabbing index over [from, end] spans: `(lo, hi)` answers exactly
 * `spans.some((s) => s.from <= hi && s.end >= lo)`, in O(log n) instead of O(n).
 *
 * ⚠️ SPEED ONLY, NEVER A DIFFERENT ANSWER (perf/smooth-screens). The screens asked that question once per logged
 * row - 31k rows against 185 annotations on 1c8f5733cfae - and it was most of the time the Trips tab, a drive and
 * the vehicle screen spent. Sorted by `from` with a running maximum of `end`: some span overlaps [lo, hi] iff the
 * largest `end` among the spans starting at or before `hi` reaches `lo`. A NaN bound overlaps nothing, as the plain
 * comparison would have it; `annotationIndex.test.ts` pins the equivalence on random spans and queries.
 */
export function spanIndex(spans: readonly { from: number; end: number }[]): (lo: number, hi: number) => boolean {
  const xs = spans.map((s) => ({ from: +s.from, end: +s.end }))
    .filter((s) => !Number.isNaN(s.from) && !Number.isNaN(s.end))
    .sort((a, b) => a.from - b.from);
  const from = xs.map((s) => s.from);
  const maxEnd: number[] = [];
  for (let i = 0; i < xs.length; i++) maxEnd.push(i ? Math.max(maxEnd[i - 1], xs[i].end) : xs[i].end);
  return (lo, hi) => {
    if (!xs.length || Number.isNaN(lo) || Number.isNaN(hi)) return false;
    // The last span whose from is <= hi.
    let a = 0, b = from.length;
    while (a < b) { const m = (a + b) >> 1; if (from[m] <= hi) a = m + 1; else b = m; }
    return a > 0 && maxEnd[a - 1] >= lo;
  };
}

/**
 * excludedOverlap for many queries against the same annotations: `(fromS, toS)` answers exactly
 * `coveringAnnotations(anns, deviceId, fromS, toS, purpose).some((a) => kind == null || a.kind === kind)`.
 * Build it once per screen load, not once per row.
 */
export function exclusionIndex(
  anns: readonly DqAnnotation[], deviceId: string, purpose: DqPurpose, kind?: DqKind,
): (fromS: number, toS: number) => boolean {
  const idx = spanIndex(live(anns, deviceId)
    .filter((a) => excludes(a, purpose) && (kind == null || a.kind === kind))
    .map((a) => ({ from: a.from_s, end: endOf(a) })));
  return (fromS, toS) => Number.isFinite(fromS) && Number.isFinite(toS) && idx(Math.min(fromS, toS), Math.max(fromS, toS));
}

/** Is the row at `epochS` excluded for `purpose`? Always false for 'trend_boundary'. */
export function excludedAt(
  anns: readonly DqAnnotation[], deviceId: string, epochS: number, purpose: DqPurpose,
): boolean {
  return coveringAnnotations(anns, deviceId, epochS, epochS, purpose).length > 0;
}

/** Does any part of [fromS, toS] fall under an annotation excluding `purpose`? */
export function excludedOverlap(
  anns: readonly DqAnnotation[], deviceId: string, fromS: number, toS: number, purpose: DqPurpose,
): boolean {
  return coveringAnnotations(anns, deviceId, fromS, toS, purpose).length > 0;
}

/**
 * The dq_flags bitmask for the row at `epochS`: the OR of the bits of every
 * live annotation covering it (plan 4.2). Point kinds have no bit.
 */
export function dqFlagsFor(anns: readonly DqAnnotation[], deviceId: string, epochS: number): number {
  if (!Number.isFinite(epochS)) return 0;
  let flags = 0;
  for (const a of live(anns, deviceId)) {
    const bit = DQ_POLICY[a.kind].bit;
    if (bit != null && a.from_s <= epochS && endOf(a) >= epochS) flags |= bit;
  }
  return flags;
}

function offsetOf(a: DqAnnotation): number | null {
  const o = a.params?.offset_s;
  return typeof o === 'number' && Number.isFinite(o) ? o : null;
}

/**
 * The true (phone/UTC) epoch of a row stored at board time `boardEpochS`:
 * boardEpochS + offset_s of the CLOCK_SHIFTED annotation covering it, else
 * unchanged. The row is re-timed, never dropped. If two shifts overlap, the
 * one that starts latest wins (the most specific evidence).
 *
 * This does NOT make a row's time trustworthy: INTERLEAVED and
 * CLOCK_UNRELIABLE still exclude 'time', and have no correction.
 */
export function trueEpoch(anns: readonly DqAnnotation[], deviceId: string, boardEpochS: number): number {
  const shifts = live(anns, deviceId)
    .filter((a) => a.kind === 'CLOCK_SHIFTED' && offsetOf(a) != null
      && a.from_s <= boardEpochS && endOf(a) >= boardEpochS)
    .sort((a, b) => b.from_s - a.from_s);
  return shifts.length ? boardEpochS + offsetOf(shifts[0])! : boardEpochS;
}

/**
 * The inverse of trueEpoch: the board epoch at which an event the PHONE
 * timed at `trueS` (a boot, a calibration read) sits in the stored rows.
 */
export function boardEpoch(anns: readonly DqAnnotation[], deviceId: string, trueS: number): number {
  const shifts = live(anns, deviceId)
    .filter((a) => a.kind === 'CLOCK_SHIFTED' && offsetOf(a) != null)
    .filter((a) => a.from_s + offsetOf(a)! <= trueS && endOf(a) + offsetOf(a)! >= trueS)
    .sort((a, b) => b.from_s - a.from_s);
  return shifts.length ? trueS - offsetOf(shifts[0])! : trueS;
}

/**
 * Where a trend fit must start a new segment, ascending and unique. Each value
 * s means "rows at s and later belong to a new segment": an interval [a, b]
 * contributes a and b + 1 (b + 1 only when it is closed), a point at p
 * contributes p. Only kinds whose policy lists trend_boundary count.
 */
export function boundaries(anns: readonly DqAnnotation[], deviceId: string): number[] {
  const out = new Set<number>();
  for (const a of live(anns, deviceId)) {
    if (!DQ_POLICY[a.kind].purposes.includes('trend_boundary')) continue;
    if (Number.isFinite(a.from_s) && a.from_s > 0) out.add(a.from_s);
    if (DQ_POLICY[a.kind].shape === 'interval' && a.to_s != null && Number.isFinite(a.to_s)) out.add(a.to_s + 1);
  }
  return [...out].sort((x, y) => x - y);
}

/**
 * boundaries without CAPTURE_CHANGE, for a fit that already gives each capture segment its own offset. Revisions 2 and 3
 * are one segment because the app's resistance does not change between them, so a split there only cuts the data
 * into stretches short enough for a season's drift to read as a steep, confident slope (+124 %/yr on 733a).
 */
export function setupBoundaries(anns: readonly DqAnnotation[], deviceId: string): number[] {
  return boundaries(anns.filter((a) => a.kind !== 'CAPTURE_CHANGE'), deviceId);
}

/* ------------------------------------------------------------------------ *
 * Known faults, seeded once as source='analysis' (retractable).
 *
 * Source: the 2026-10-20 read-only dataset (analysis2/dataset): faults.json for
 * the clock shift, the freeze, the rail rows, the boot burst, the multi-stream
 * windows and the early-firmware era; README "flags bits" and "Data faults"
 * for the 10-18 sensor lead-up and the 10-18 two-stream overlap; the clean CSVs
 * (flag 32 rows, clustered at a 900 s gap) for INTERLEAVED; and the raw 7402
 * CSV (runs of consecutive V < 6 V rows) for BENCH. The ground test is plan
 * D20, provisional until Chris or Luke give the restore time.
 * All times are board epochs; to_s inclusive; to_s null = still open.
 * ------------------------------------------------------------------------ */

/**
 * Bump when KNOWN_ANNOTATIONS gains or corrects an entry. seedKnownAnnotations
 * then re-runs: absent rows are inserted, and an existing 'analysis' row
 * written by an OLDER version (its detector_version) takes the new to_s,
 * params and note. retracted_at is never touched, so a retraction stands.
 *
 * ⚠️ A CORRECTION THAT NARROWS A WINDOW IS A LOOSENING. Every seed's window
 * (KNOWN_ANNOTATION_WINDOWS, one entry per id; GROUND_TEST_733A and
 * TEMP_FROZEN_733A_SEED also by name) is pinned in
 * __tests__/fixtures/guardRatchet.lock.json ('narrower' is looser), and
 * KNOWN_ANNOTATION_IDS and KNOWN_CONTINUATION_IDS ('removed'). D20's restore
 * time, when Chris or Luke give it, goes in through a supersession entry in
 * that lock (supersededBy + stricterProof citing the OPEN_WORK.md decision),
 * in its own commit - never by editing the locked value.
 */
export const KNOWN_ANNOTATIONS_VERSION = 1;

/** An inclusive window of board epochs, the shape the guard ratchet compares. */
export interface EpochWindow { lo: number; hi: number }

/**
 * D20, provisional: [2026-10-18T02:50Z, 2026-10-20T05:00Z) on 733a, as an
 * inclusive window (hi = 05:00:00Z - 1 s).
 */
export const GROUND_TEST_733A: Readonly<EpochWindow> = Object.freeze({ lo: 1792291800, hi: 1792472399 });

/**
 * 733a's frozen P3T1755, from its first stuck row (board 10-18 11:08:16Z) to
 * the last row read before this seed was written: a fresh read on 2026-10-20
 * (bb-read samples, newest 733a row, board = true time once the 10-18 clock
 * shift ended at its next sync) found 19.63 C at 1792528122 (10-20 20:28:42Z)
 * and no other value after the start. The dataset's faults.json ends the same
 * run at its last row, 1792520631 (10-20 18:23:51Z); the later read covers more.
 *
 * ⚠️ CLOSED SO THAT ROWS CAN CARRY IT ON. An open analysis row could never be
 * closed: the detector's run starts at the same row, so it shares this id,
 * and a detector never rewrites an analyst's row.
 *
 * ⚠️ AND CARRIED ON FROM THE FIRST SECOND AFTER IT, BEFORE ANY DETECTOR RUNS.
 * The sensor was still frozen at hi, so the seed's close is a decision, not
 * rows showing the fault over. KNOWN_CONTINUATIONS seeds an OPEN detector row
 * from hi + 1 beside it. That row is the TEMP_FROZEN detector's own kind and
 * source, so the detector (B1.6) extends it and closes it only when rows show
 * the sensor moving. Without it, a phone that first runs B1.6 more than 14
 * days after hi (raw samples are kept and pulled 14 days back) would see the
 * run start at its oldest raw row, outside the seed, and leave the gap from
 * hi + 1 to there unannotated - frozen temperatures read as real ones.
 */
export const TEMP_FROZEN_733A_SEED: Readonly<EpochWindow> = Object.freeze({ lo: 1792321696, hi: 1792528122 });

export type KnownAnnotation = Pick<DqAnnotation, 'device_id' | 'kind' | 'from_s' | 'to_s' | 'params' | 'note'>;

const A = '441d644f733a';   // Lukesmobile, 2015 Camry
const F = '441d644f7402';   // Millennium Falcon

const k = (device_id: string, kind: DqKind, from_s: number, to_s: number | null, note: string,
  params: Record<string, unknown> | null = null): KnownAnnotation => ({ device_id, kind, from_s, to_s, params, note });

export const KNOWN_ANNOTATIONS: readonly KnownAnnotation[] = [
  /* ---- 733a ---- */
  k(A, 'CLOCK_SHIFTED', 1792291943, 1792340574,
    'Board clock 261 s behind from the 10-18 02:56:44Z (true) watchdog reboot to the next phone sync; 3,279 rows (faults.json clock_shift).',
    { offset_s: 261 }),
  k(A, 'INTERLEAVED', 1792291943, 1792292034,
    'The pre-reboot stream (clock right) and the post-reboot stream (261 s behind) share board 02:52:23-02:53:54 on 10-18; by epoch alone a row cannot be assigned (dataset README fault 3).'),
  k(A, 'BOOT_BURST', 1792291943, 1792292280,
    'First ~5.6 min after the 10-18 WDT reboot: garbage temperatures (36-69 C), counter jumps and the two rail rows (faults.json boot_burst).'),
  k(A, 'RAIL', 1792291943, 1792291943, '+1200 A at 11.478 V, the first row after the 10-18 reboot (faults.json rail_rows).',
    { amps: 1200, volts: 11.478 }),
  k(A, 'RAIL', 1792291962, 1792291962, '+1200 A at 11.912 V (faults.json rail_rows).', { amps: 1200, volts: 11.912 }),
  k(A, 'TEMP_INVALID', 1792320845, 1792321695,
    'Sensor lead-up to the freeze: 44 nulls and one spurious 41.25 C between board 10:54:05 and 11:08:15 on 10-18 (dataset README flag 2).'),
  k(A, 'TEMP_FROZEN', TEMP_FROZEN_733A_SEED.lo, TEMP_FROZEN_733A_SEED.hi,
    'P3T1755 stuck at 19.625 C (logged 19.63) from board 10-18 11:08:16Z; still frozen at the last row read, 10-20 20:28:42Z (faults.json temp_freeze; fresh read 2026-10-20). Closed at that row; KNOWN_CONTINUATIONS carries it on, open, from the next second until rows show it moving.'),
  k(A, 'GROUND_TEST', GROUND_TEST_733A.lo, GROUND_TEST_733A.hi,
    'PROVISIONAL (D20): S- moved to battery negative for a test, 2026-10-18T02:50Z to 2026-10-20T05:00Z exclusive, pending the restore time from Chris or Luke.'),
  k(A, 'EARLY_FW_ERA', 0, 1790915932,
    'Before 2026-10-02T04:38:53Z (firmware 0.23-0.30.0): frequent resets and a clock that regressed at reboots (faults.json early_firmware_era_end_iso).'),
  ...([
    [1790643852, 1790644503], [1790703372, 1790703672], [1790786894, 1790787002], [1790819843, 1790819914],
  ] as const).map(([a, b]) => k(A, 'MULTISTREAM_WINDOW', a, b, 'Two log streams overlapping (faults.json multistream_windows).')),
  ...([
    [1790643852, 1790644503, 151], [1790703333, 1790703836, 33], [1790710553, 1790710573, 5],
    [1790716191, 1790716241, 2], [1790738898, 1790738908, 3], [1790786894, 1790787002, 12],
    [1790806595, 1790806595, 1], [1790819844, 1790819955, 10], [1790826449, 1790826459, 3],
    [1790915535, 1790915570, 7],
  ] as const).map(([a, b, n]) => k(A, 'INTERLEAVED', a, b,
    `Rows from a second log stream written over time already logged (${n} rows dropped by the dataset's stream tracker).`, { rows: n })),

  /* ---- 7402 ---- */
  k(F, 'CLOCK_UNRELIABLE', 1790379792, 1790606962,
    'Every car-period row (09-25 23:43Z to 09-28 14:49:22Z): 3 of 6 board readings disagree with the kept samples by -100, +168 and -46 mV, so sample times are not reliable (dataset README fault 7).'),
  k(F, 'EARLY_FW_ERA', 0, 1790886768,
    'Before 2026-10-01T20:32:49Z: firmware 0.22.0 or earlier, version not recorded (faults.json early_firmware_era_end_iso).'),
  k(F, 'RAIL', 1790887516, 1790887516,
    '1084 A at 0.003 V on the bench (faults.json rail_rows, |I| >= 1000 A). Below the 0.95 x full-scale detector threshold; kept because the source lists it and excluding is the safe direction.',
    { amps: 1084, volts: 0.003 }),
  ...([
    [1790382838, 1790382863], [1790383303, 1790410372], [1790520253, 1790520653], [1790521167, 1790521537],
    [1790522547, 1790524129], [1790552322, 1790561157],
  ] as const).map(([a, b]) => k(F, 'MULTISTREAM_WINDOW', a, b, 'Two log streams overlapping (faults.json multistream_windows).')),
  ...([
    [1790382833, 1790410372, 1234], [1790520253, 1790521537, 88], [1790522548, 1790524129, 178],
    [1790552303, 1790561157, 562],
  ] as const).map(([a, b, n]) => k(F, 'INTERLEAVED', a, b,
    `Rows from a second log stream (${n} rows dropped by the dataset's stream tracker).`, { rows: n })),
  ...([
    [1790379792, 1790381474, 67], [1790381484, 1790381761, 2], [1790381771, 1790381771, 1],
    [1790381781, 1790381781, 1], [1790382039, 1790382089, 6], [1790382115, 1790382145, 4],
    [1790382178, 1790382728, 24], [1790552296, 1790552296, 1], [1790552306, 1790552306, 1],
    [1790552316, 1790552316, 1], [1790552326, 1790552326, 1], [1790552336, 1790552336, 1],
    [1790552346, 1790552346, 1], [1790886773, 1790916576, 2701],
  ] as const).map(([a, b, n]) => k(F, 'BENCH', a, b,
    `${n} consecutive row(s) below 6 V: the board with no battery behind it (dataset raw CSV).`, { rows: n })),
];

/**
 * Every seeded known fault's window, by id. Pinned one entry per id in the
 * guard ratchet as 'narrower', so moving a to_s in is a loosening there, not
 * only in the tests (every seed is closed, so hi is always a number).
 */
export const KNOWN_ANNOTATION_WINDOWS: Readonly<Record<string, Readonly<EpochWindow>>> = Object.freeze(
  Object.fromEntries(KNOWN_ANNOTATIONS.map((a) =>
    [annotationId(a.device_id, a.kind, a.from_s), Object.freeze({ lo: a.from_s, hi: a.to_s ?? Number.MAX_SAFE_INTEGER })])));

/**
 * A fault that was still present at the last row its analysis seed saw: an
 * OPEN detector-source row from the seed's to_s + 1, seeded beside it if
 * absent and never rewritten by the seeder. The named detector extends it
 * and closes it once rows show the fault over (lib/dq mergeCandidates); until
 * that detector exists it stays open, which excludes more, not less (D20).
 */
export interface KnownContinuation {
  device_id: string;
  kind: DqKind;
  from_s: number;
  detector: string;
  note: string;
}

/**
 * detector_version of a seeded continuation: no detector has run over it yet.
 * The first detector run that extends or closes it stamps its own version.
 */
export const CONTINUATION_DETECTOR_VERSION = 0;

export const KNOWN_CONTINUATIONS: readonly KnownContinuation[] = [
  { device_id: A, kind: 'TEMP_FROZEN', from_s: TEMP_FROZEN_733A_SEED.hi + 1, detector: 'detectFrozen',
    note: 'Continues the 733a frozen-sensor seed: still 19.63 C at its last row (fresh read 2026-10-20), so open until rows show the sensor moving.' },
];

/** The id of every seeded continuation, sorted. Pinned in the guard ratchet as 'removed'. */
export const KNOWN_CONTINUATION_IDS: readonly string[] = Object.freeze(
  KNOWN_CONTINUATIONS.map((c) => annotationId(c.device_id, c.kind, c.from_s)).sort());

/**
 * updated_at of a seeded continuation: a constant older than any detector
 * write (a detector stamps the time of its run).
 *
 * ⚠️ NOT THE SEEDING PHONE'S CLOCK. Detector rows are last-write-wins on
 * updated_at, on the phone (db insertPulledAnnotations) and in the cloud
 * (guard_annotation_update), and sync seeds before it pushes. Stamped with
 * "now", a fresh install would push an open copy NEWER than the row a
 * detector had already closed, re-opening it in the cloud and on every phone
 * (review round 3). With this stamp every phone seeds the identical row, and
 * any detector write beats it everywhere. It is 1, not 0, so a phone's first
 * push (updated_at > 0) still sends it.
 */
export const CONTINUATION_UPDATED_AT = 1;

/** A KnownContinuation as the open detector row seedKnownAnnotations() inserts if absent. */
export function knownContinuationRow(c: KnownContinuation, nowS: number): DqAnnotation {
  return {
    id: annotationId(c.device_id, c.kind, c.from_s),
    device_id: c.device_id, kind: c.kind, from_s: c.from_s, to_s: null,
    source: 'detector', detector: c.detector, detector_version: CONTINUATION_DETECTOR_VERSION,
    params: null, note: c.note, retracted_at: null, created_at: nowS, updated_at: CONTINUATION_UPDATED_AT,
  };
}

/**
 * The id of every known fault, sorted. Pinned in the guard ratchet as
 * 'removed': dropping a seed, or moving its start (which changes its id), is a
 * loosening and needs the supersession route.
 */
export const KNOWN_ANNOTATION_IDS: readonly string[] = Object.freeze(
  KNOWN_ANNOTATIONS.map((a) => annotationId(a.device_id, a.kind, a.from_s)).sort());

/**
 * A KnownAnnotation as the full row seedKnownAnnotations() writes. For an
 * analysis row detector_version is the KNOWN_ANNOTATIONS_VERSION that wrote
 * it (there is no detector), so a later version knows which rows to correct.
 */
export function knownAnnotationRow(a: KnownAnnotation, nowS: number): DqAnnotation {
  return {
    id: annotationId(a.device_id, a.kind, a.from_s),
    device_id: a.device_id, kind: a.kind, from_s: a.from_s, to_s: a.to_s,
    source: 'analysis', detector: null, detector_version: KNOWN_ANNOTATIONS_VERSION,
    params: a.params, note: a.note, retracted_at: null, created_at: nowS, updated_at: nowS,
  };
}
