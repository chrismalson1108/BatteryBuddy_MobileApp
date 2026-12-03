/**
 * Whose route is this? A phone's GPS fixes are stored under a BOARD, and a fix
 * is that car's only when the board says its engine ran (OPEN_WORK E45, the
 * ghost Corolla routes found by the E44 audit).
 *
 * ⚠️ THE PHONE IS NOT THE CAR. A route that began at a car's geofence was kept
 * under the car's board on speed alone (routeSession, build 46: "a bus, a taxi
 * or a friend's car"). Chris, 2026-11-20: "I was connected to the Corolla and
 * then I went on a drive, but the Corolla never went anywhere." The link armed
 * the Corolla's geofence at its parking spot (E42/E43), he left in another car,
 * the Exit started a Corolla session, two fixes at 5 m/s confirmed it, and
 * 4,928 fixes (~223 km, up to 133 km/h) over 10 sessions went into
 * location_points under 1c8f5733ce4a, uploaded and exported, while the board
 * logged 12.44-12.75 V and |I| <= 0.9 A the whole time. An 11th (11-20 00:22,
 * 536 fixes) followed before this was built.
 *
 * The rules here, all pure:
 *   - sessionVerdict: a window of fixes is the car's ('car') only when the
 *     board's own log shows the engine running across it - a run the trips
 *     derivation accepts (>= CHARGING_VOLTS sustained for MIN_DRIVE_S); it is
 *     NOT the car's ('not-car') only when the log brackets the whole window
 *     with no gap over LOG_COVER_GAP_S, never reaches CHARGING_VOLTS, never
 *     draws PARKED_MAX_AMPS, holds no crank record and no row the evidence had
 *     to leave out; anything else is 'pending'.
 *   - attributeFixes: the read-side filter for fixes already stored (the cloud
 *     holds every ghost uploaded before this build, and a phone still on an
 *     older build keeps adding them): a cluster of fixes whose verdict is
 *     'not-car', a known ghost window, anything after the board was retired,
 *     and anything under a board that has never started an engine are left
 *     out. Rows are never deleted - they are not shown as the car's.
 *   - routeEligibility: which boards may have a geofence or a route session
 *     at all. A bench board and a retired board may not.
 *
 * ⚠️ 'pending' IS SHOWN ON READ AND HELD ON RECORD - deliberately different. A
 * fix that reached location_points came from an engine session or from an
 * older build; hiding every such fix whose board log has not synced (or was
 * pruned to rollups) would hide real drives. A NEW geofence session with no
 * engine evidence never reaches location_points until its verdict is 'car'
 * (src/lib/routeHolds.ts), so what is pending on read is old data or a live
 * engine session, never a fresh guess.
 */
import { CHARGING_VOLTS } from '../device/contract';
import { exclusionIndex, trueEpoch, type DqAnnotation } from './dataQuality';
import { deriveTrips, MAX_GAP_S } from './trips';

/* ---- the evidence --------------------------------------------------------- */

export interface LogRow { epoch_s: number; volts: number; amps: number }
export interface HourRow { hour_s: number; v_max: number | null; n: number }

export type RouteVerdict = 'car' | 'not-car' | 'pending';

/**
 * A fix this far either side of a run of the engine still belongs to it: the
 * geofence fires after the car has gone 150 m, the board's last charging row
 * can trail the engine-off fix, and the log's clock runs up to ~1 min fast
 * between syncs (E44).
 */
export const EVIDENCE_MARGIN_S = 120;
/**
 * The log covers a window only with no gap wider than this. The board logs
 * every 60 s parked and every 10 s running (E44: max gap 61 s over every
 * Corolla session), so a five-minute hole is a board that was not logging -
 * a drive could hide in it. The trips derivation closes a run at the same gap.
 */
export const LOG_COVER_GAP_S = MAX_GAP_S;
/** An hourly rollup covers its hour only with at least this many rows (one per 5 min). */
export const ROLLUP_MIN_ROWS = 12;
/** Fixes further apart than this are separate sessions (a session ends after 5 min without driving). */
export const SESSION_GAP_S = 600;

/**
 * A row counts as evidence, either way, only at a plausible battery voltage. A
 * 0 V row (the board on USB, an ADC reading nothing) or a rail is not a parked
 * car (R-A1 review). Well below any lead-acid battery that can crank.
 */
export const MIN_EVIDENCE_VOLTS = 10;

/** The engine's runs in this log, as the trips derivation finds them. */
export function engineRuns(log: readonly LogRow[]): { fromS: number; toS: number }[] {
  const rows = log.filter((r) => Number.isFinite(r.volts) && r.volts >= MIN_EVIDENCE_VOLTS)
    .map((r) => ({ epoch_s: r.epoch_s, volts: r.volts, amps: r.amps, temp_c: null, soc: null }));
  return deriveTrips('', rows, []).map((t) => ({ fromS: t.startedAt, toS: t.endedAt }));
}

/**
 * The board's evidence, prepared once and judged many times (R-A1 review: the
 * trips were re-derived for every cluster - 11 s over Luke's 39,566 fixes).
 *
 * ⚠️ ON THE TRUE CLOCK, AND NOT AT ALL WHERE THE CLOCK IS NOT KNOWN. A row under
 * a CLOCK_SHIFTED annotation with an offset is re-timed (dataQuality.trueEpoch);
 * a row under any other annotation that excludes 'time' (INTERLEAVED,
 * CLOCK_UNRELIABLE, BENCH, an offset-less shift) is dropped - a hole, so the
 * window it falls in cannot be called covered. A firmware <= 0.46 power-loss
 * boot stamps rows from a stale clock floor until SetTime (E44): read at face
 * value, the drive after it can look like a parked car.
 */
export interface Evidence {
  /** Valid rows, on the true clock, ascending. */
  rows: readonly LogRow[];
  /** Board epochs of the rows left out (implausible volts, or a time the annotations cannot correct), ascending. */
  dropped: readonly number[];
  /** The board's stored crank records' epochs, ascending. */
  cranks: readonly number[];
  runs: readonly { fromS: number; toS: number }[];
  hours: ReadonlyMap<number, HourRow>;
}

/**
 * Above this, a parked car is not drawing: its parked draw is tens of mA, a
 * module wake ~1 A (E44), while a car driving on a dead alternator draws ~20 A
 * from its battery at 12.x V - which a voltage-only rule called parked (R-FINAL).
 */
export const PARKED_MAX_AMPS = 5;

export function prepareEvidence(
  log: readonly LogRow[], hours: readonly HourRow[] = [],
  annotations: readonly DqAnnotation[] = [], deviceId = '', crankEpochs: readonly (number | null)[] = [],
): Evidence {
  const anns = annotations.filter((a) => a.retracted_at == null && (!deviceId || a.device_id === deviceId));
  const dev = deviceId || anns[0]?.device_id || '';
  const rows: LogRow[] = [];
  const dropped: number[] = [];
  const timeBad = anns.length ? exclusionIndex(anns, dev, 'time') : null;
  for (const r of log) {
    if (!Number.isFinite(r.epoch_s)) continue;
    if (!Number.isFinite(r.volts) || r.volts < MIN_EVIDENCE_VOLTS) { dropped.push(r.epoch_s); continue; }
    if (timeBad && timeBad(r.epoch_s, r.epoch_s)) {
      const t = trueEpoch(anns, dev, r.epoch_s);
      if (t === r.epoch_s) { dropped.push(r.epoch_s); continue; }   // no correction known: a hole
      rows.push({ ...r, epoch_s: t });
    } else rows.push(r);
  }
  rows.sort((a, b) => a.epoch_s - b.epoch_s);
  dropped.sort((a, b) => a - b);
  const cranks = crankEpochs.filter((t): t is number => t != null && Number.isFinite(t)).sort((a, b) => a - b);
  return { rows, dropped, cranks, runs: engineRuns(rows), hours: new Map(hours.map((h) => [h.hour_s, h] as const)) };
}

/** The first index whose epoch_s is >= t. */
function lowerBound(rows: readonly LogRow[], t: number): number {
  let lo = 0, hi = rows.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (rows[m].epoch_s < t) lo = m + 1; else hi = m; }
  return lo;
}

/** Any of the sorted epochs inside [lo, hi]? */
function anyIn(xs: readonly number[], lo: number, hi: number): boolean {
  let a = 0, b = xs.length;
  while (a < b) { const m = (a + b) >> 1; if (xs[m] < lo) a = m + 1; else b = m; }
  return a < xs.length && xs[a] <= hi;
}

/**
 * Was the window [fromS, toS] (a session's first and last fix) this car
 * driving? From the board's prepared evidence; the hourly rollups only when
 * the raw log has no row in the window (pruned after SAMPLE_RETENTION_S, 30 days since E46).
 *
 * ⚠️ 'not-car' NEEDS POSITIVE COVERAGE. No row is not "no engine": a board
 * that was not logging, not synced yet, or pruned says nothing. And any row at
 * or above CHARGING_VOLTS that is not a sustained run leaves it 'pending' -
 * an alternator that came up for less than two minutes is not proof either way.
 */
export function verdictOn(ev: Evidence, fromS: number, toS: number): RouteVerdict {
  const lo = fromS - EVIDENCE_MARGIN_S, hi = toS + EVIDENCE_MARGIN_S;
  if (ev.runs.some((r) => r.fromS <= hi && r.toS >= lo)) return 'car';
  // ⚠️ R-FINAL: a crank record in the window, or a row the evidence had to leave out (implausible volts, a time
  // the annotations cannot correct), and the window cannot be called parked - nor may the rollups, which never
  // saw the annotations, be asked instead.
  if (anyIn(ev.cranks, lo, hi) || anyIn(ev.dropped, lo, hi)) return 'pending';
  const rows = ev.rows;
  const first = lowerBound(rows, lo);
  if (first < rows.length && rows[first].epoch_s <= hi) {
    // ⚠️ BRACKETED, NOT MERELY TOUCHED: a row at or before the window's start and one at or after its end, and
    // every gap between them inside LOG_COVER_GAP_S. One row in the window of an hourly log says nothing about
    // the hour around it.
    const a = rows[first].epoch_s === lo ? first : first - 1;
    const b = lowerBound(rows, hi);
    if (a < 0 || b >= rows.length) return 'pending';
    for (let i = a; i <= b; i++) {
      if (rows[i].volts >= CHARGING_VOLTS) return 'pending';
      // A dead alternator: 12.x V, but the battery feeding a running car (R-FINAL). Parked draws far less.
      if (!Number.isFinite(rows[i].amps) || Math.abs(rows[i].amps) >= PARKED_MAX_AMPS) return 'pending';
      if (i > a && rows[i].epoch_s - rows[i - 1].epoch_s > LOG_COVER_GAP_S) return 'pending';
    }
    return 'not-car';
  }
  // Pruned: every hour the window touches must be summarised, and never charging.
  for (let h = Math.floor(lo / 3600) * 3600; h <= hi; h += 3600) {
    const r = ev.hours.get(h);
    if (!r || !(r.n >= ROLLUP_MIN_ROWS) || r.v_max == null || !Number.isFinite(r.v_max)) return 'pending';
    if (r.v_max >= CHARGING_VOLTS) return 'pending';
  }
  return 'not-car';
}

/** verdictOn for one window: prepares the evidence itself. Callers judging many windows prepare once. */
export function sessionVerdict(
  fromS: number, toS: number, log: readonly LogRow[], hours: readonly HourRow[] = [],
  annotations: readonly DqAnnotation[] = [], deviceId = '', crankEpochs: readonly (number | null)[] = [],
): RouteVerdict {
  return verdictOn(prepareEvidence(log, hours, annotations, deviceId, crankEpochs), fromS, toS);
}

/* ---- the fixes ------------------------------------------------------------- */

export interface FixRow { epoch_s: number }

/** Fixes split into sessions at gaps over SESSION_GAP_S. Input ascending, as listLocations returns them. */
export function clusterFixes<F extends FixRow>(fixes: readonly F[], gapS = SESSION_GAP_S): F[][] {
  const out: F[][] = [];
  for (const f of fixes) {
    const cur = out[out.length - 1];
    if (cur && f.epoch_s - cur[cur.length - 1].epoch_s <= gapS) cur.push(f); else out.push([f]);
  }
  return out;
}

/**
 * Sessions the board's own log shows the car parked through, verified from the
 * production rows by the E44 audit (verify3) and re-derived for E45 from
 * bb-read on 2026-11-20: every one starts at the Corolla's home spot, the board
 * logged 12.44-12.75 V and |I| <= 0.9 A across it, and no engine run is within
 * EVIDENCE_MARGIN_S of it. Fixed here as well as found by sessionVerdict so
 * that every phone leaves them out even where the board's log is not on it.
 * Frozen: __tests__/fixtures/routeAttribution_2026-11-20.json. Board epoch
 * seconds, inclusive.
 */
export const KNOWN_NOT_THIS_CAR: Readonly<Record<string, readonly (readonly [number, number])[]>> = Object.freeze({
  '1c8f5733ce4a': Object.freeze([
    [1794425602, 1794428172],   // 11-11 19:33-20:16Z, 608 fixes
    [1794437641, 1794438363],   // 11-11 22:54-23:06Z, 68
    [1794495316, 1794496022],   // 11-12 14:55-15:07Z, 95
    [1794610790, 1794613738],   // 11-13 22:59-23:48Z, 889
    [1794673536, 1794674179],   // 11-14 16:25-16:36Z, 63
    [1794841753, 1794844351],   // 11-16 15:09-15:52Z, 645
    [1794853763, 1794855014],   // 11-16 18:29-18:50Z, 674
    [1794877869, 1794879930],   // 11-17 01:11-01:45Z, 664
    [1795011858, 1795016251],   // 11-18 14:24-15:37Z, 784
    [1795094256, 1795096300],   // 11-19 13:17-13:51Z, 438
    [1795134121, 1795136014],   // 11-20 00:22-00:53Z, 536 (after the audit; board rows synced since)
  ] as const),
});

export function inKnownNotThisCar(deviceId: string, epochS: number): boolean {
  return (KNOWN_NOT_THIS_CAR[deviceId] ?? []).some(([a, b]) => epochS >= a && epochS <= b);
}

export type ExcludedWhy = 'not-car' | 'known' | 'retired';

export interface Attribution<F extends FixRow> {
  kept: F[];
  /** Left out, by reason. */
  excluded: { why: ExcludedWhy; fromS: number; toS: number; fixes: number }[];
}

/**
 * The fixes stored under `deviceId` that are this car's, from all of them.
 *
 * ⚠️ A SESSION THE BOARD'S OWN LOG SHOWS DRIVING IS NEVER DROPPED (R-A1 review).
 * Not for a known window (they are all parked), not after the board was
 * retired, and not for a board the fleet calls a bench board: the bench
 * chamber board 1c8f5733ce6a has no stored start, yet its log shows a 20-min
 * drive on 10-29 15:38Z with 380 fixes, from its weeks as the Camry's board.
 * Whether a board may record a NEW route (routeEligibility) is a live
 * question; whose the stored fixes are is the log's.
 *
 * @param fixes  ascending; read wider than the range shown (a session is judged
 *               whole: its tail alone, after the engine stopped, would look parked)
 * @param log    the board's log over the same span, ascending
 * @param hours  its hourly rollups, for spans the raw log no longer holds
 * @param board  retiredFromS: when the board left the car (replaced, or its
 *               vehicle archived / merged / deleted), or null; annotations: the
 *               board's data annotations (the clock kinds re-time or drop rows)
 */
export function attributeFixes<F extends FixRow>(
  deviceId: string, fixes: readonly F[], log: readonly LogRow[], hours: readonly HourRow[] = [],
  board: { retiredFromS?: number | null; annotations?: readonly DqAnnotation[]; crankEpochs?: readonly (number | null)[] } = {},
): Attribution<F> {
  const kept: F[] = [];
  const excluded: Attribution<F>['excluded'] = [];
  const drop = (why: ExcludedWhy, fs: readonly F[]) => {
    if (fs.length) excluded.push({ why, fromS: fs[0].epoch_s, toS: fs[fs.length - 1].epoch_s, fixes: fs.length });
  };
  const ev = prepareEvidence(log, hours, board.annotations ?? [], deviceId, board.crankEpochs ?? []);
  const retired = board.retiredFromS != null && Number.isFinite(board.retiredFromS) ? board.retiredFromS : null;
  for (const cluster of clusterFixes(fixes)) {
    const v = verdictOn(ev, cluster[0].epoch_s, cluster[cluster.length - 1].epoch_s);
    if (v === 'car') { kept.push(...cluster); continue; }
    const known = cluster.filter((f) => inKnownNotThisCar(deviceId, f.epoch_s));
    drop('known', known);
    let rest = known.length ? cluster.filter((f) => !inKnownNotThisCar(deviceId, f.epoch_s)) : cluster;
    if (retired != null) {
      drop('retired', rest.filter((f) => f.epoch_s >= retired));
      rest = rest.filter((f) => f.epoch_s < retired);
    }
    if (!rest.length) continue;
    const vr = rest.length === cluster.length ? v : verdictOn(ev, rest[0].epoch_s, rest[rest.length - 1].epoch_s);
    if (vr === 'not-car') drop('not-car', rest); else kept.push(...rest);
  }
  return { kept, excluded };
}

/* ---- which boards may have a route at all ---------------------------------- */

export type EligibilityWhy =
  | 'car'            // an active vehicle's current board that has started an engine
  | 'unknown'        // not enough on this phone to say (no device row, its vehicle not synced)
  | 'sim'            // the simulator
  | 'retired'        // replaced, or its vehicle archived, merged or deleted
  | 'no-vehicle'     // on no vehicle
  | 'bench'          // inside an open BENCH annotation
  | 'never-started'; // since its battery went in, no stored start and no engine run in its log: a bench board

export interface Eligibility {
  /** null = unknown: the callers keep what they did before rather than guess. */
  eligible: boolean | null;
  why: EligibilityWhy;
}

export interface EligibilityInput {
  device: { device_id: string; vehicle_id: string | null; transport?: string | null; replaced_at?: number | null } | null;
  vehicle: { id: string; archived_at?: number | null; merged_into?: string | null; deleted_at?: number | null } | null;
  /** The board's stored engine starts' epochs (crank_events.epoch_s; null = unknown time, still a start). */
  startEpochs: readonly (number | null)[];
  annotations: readonly DqAnnotation[];
  nowS: number;
  /** When the vehicle's current battery went in; starts and runs before it do not count. null = unknown: all count. */
  installedFromS?: number | null;
  /** The board's own log shows an engine run (engineRuns) since then. Asked only when no start is stored. */
  engineRunSinceInstall?: boolean;
}

const benchAt = (anns: readonly DqAnnotation[], deviceId: string, t: number) => anns.some((a) =>
  a.device_id === deviceId && a.kind === 'BENCH' && a.retracted_at == null && a.from_s <= t && (a.to_s == null || a.to_s >= t));

/**
 * May this board have a trip-start geofence or a route session?
 *
 * ⚠️ "BENCH" FROM WHAT THE DATA MODEL ALREADY HOLDS. There is no bench flag on
 * a device: the bench chamber board 1c8f5733ce6a sits on an ordinary active
 * vehicle ("Bat test", 2026-11-17) and its lifetime crank COUNTER is non-zero
 * from its weeks on a Camry, so E43's `car` rule (crankCount > 0) gave it a
 * geofence and it recorded speed-confirmed fixes on 11-12 and 11-19. What does
 * say bench (decided by the lead on Chris's delegation, E45 review): an open
 * BENCH annotation; or, since the vehicle's current battery was installed, no
 * engine start stored outside a BENCH window AND no engine run (>= 2 min at
 * >= 13.2 V) in the board's own log. This gates LIVE tracking only - geofence
 * and sessions - never whose the stored fixes are (attributeFixes). Retired is the fleet's
 * own word: devices.replaced_at, or the vehicle archived, merged or deleted
 * (441d644f733a: LukesmobileN16, archived and merged into Luke v2.2 on 11-05,
 * still started probation sessions on 11-16 and 11-19 from a parked spot an
 * old phone kept).
 */
export function routeEligibility(x: EligibilityInput): Eligibility {
  const d = x.device;
  if (!d) return { eligible: null, why: 'unknown' };
  if (d.transport === 'sim') return { eligible: false, why: 'sim' };
  if (d.replaced_at != null) return { eligible: false, why: 'retired' };
  if (!d.vehicle_id) return { eligible: false, why: 'no-vehicle' };
  const v = x.vehicle;
  if (!v) return { eligible: null, why: 'unknown' };
  if (v.archived_at != null || v.merged_into != null || v.deleted_at != null) return { eligible: false, why: 'retired' };
  if (benchAt(x.annotations, d.device_id, x.nowS)) return { eligible: false, why: 'bench' };
  const since = x.installedFromS != null && Number.isFinite(x.installedFromS) ? x.installedFromS : -Infinity;
  const started = x.startEpochs.some((t) => t == null || !Number.isFinite(t)
    || (t >= since && !benchAt(x.annotations, d.device_id, t)));
  if (!started && !x.engineRunSinceInstall) return { eligible: false, why: 'never-started' };
  return { eligible: true, why: 'car' };
}

/** When the board left its car, for attributeFixes: the earliest of replaced, archived, deleted; null while it is on one. */
export function retiredFromS(
  device: { replaced_at?: number | null } | null,
  vehicle: { archived_at?: number | null; deleted_at?: number | null; merged_into?: string | null } | null,
): number | null {
  const ts = [device?.replaced_at, vehicle?.archived_at, vehicle?.deleted_at]
    .filter((t): t is number => t != null && Number.isFinite(t));
  return ts.length ? Math.min(...ts) : null;
}
