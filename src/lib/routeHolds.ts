/**
 * A route is the car's only with the car's engine behind it (OPEN_WORK E45).
 * The database side of src/domain/routeAttribution.ts:
 *
 *   - boardEligibility / liveEligibility: may this board have a trip-start
 *     geofence or a route session at all (not a bench board, not a retired one);
 *   - resolveRouteHolds: a session that began at a geofence and never heard its
 *     board's engine held its fixes aside (route_holds, v26). Once the board's
 *     own log covers the window, the hold is decided by
 *     routeAttribution.judgeHeldRoute (E48): the car's ONLY with evidence that
 *     this phone was in that car - it heard the board while it drove, or it
 *     drove exactly when the engine ran - and never when it drove while the log
 *     shows the car parked or another phone with the car was elsewhere -> the
 *     fixes become the board's route and are pushed; otherwise not the car's
 *     (kept, never shown or uploaded), judged again whenever the evidence over
 *     the window changes; or still pending. NOTHING LIVE DECIDES "NOT THE
 *     CAR'S" (R-A1 review): the left-without-the-car signal is a hint for the
 *     diary. A hold released before E48 on the log's word alone is judged once
 *     more, and one the rule refuses is revoked: its copies stay in
 *     location_points and a route-refusal annotation, synced like any other,
 *     hides those fixes on every phone;
 *   - attributedLocations: the read-side filter every screen and the export use
 *     for fixes already stored, the 11 ghost Corolla sessions uploaded before
 *     this build among them. Nothing is deleted, here or in the cloud (the
 *     owner's rule): they are left out.
 *
 * Never throws to its callers: a failed read keeps what was there before
 * (eligibility unknown; a hold left as it was) - except the fixes: a failed read
 * shows NONE of them (E48 review: the refusals that hide another car's route
 * are in the annotations, so a read that could not see them would draw it).
 */
import * as DB from '../db';
import type { DqAnnotation } from '../domain/dataQuality';
import {
  attributeFixes, drivingFixesOf, engineRuns, fixKey, isRefusedFix, judgeHeldRoute, prepareEvidence, refusedFixIndex, retiredFromS,
  ROUTE_REFUSAL_DETECTOR, ROUTE_REFUSAL_KIND, routeEligibility, sameFix, SESSION_GAP_S,
  type Attribution, type Eligibility, type HeldJudgement, type HeldSessionFacts, type HourRow, type LogRow,
} from '../domain/routeAttribution';
import { HARD_CAP_MS } from '../domain/routeSession';
import { LOCATION_PUSH_OVERLAP_S } from '../domain/syncWindows';

const nowS = () => Math.floor(Date.now() / 1000);

/* ---- eligibility ---------------------------------------------------------- */

async function boardRows(deviceId: string) {
  const device = (await DB.listDevices()).find((d) => d.device_id === deviceId) ?? null;
  const vehicle = device?.vehicle_id ? await DB.getVehicle(device.vehicle_id) : null;
  return { device, vehicle };
}

const asDevice = (d: DB.DeviceRow | null) => (d ? {
  device_id: d.device_id, vehicle_id: d.vehicle_id ?? null, transport: d.transport ?? null, replaced_at: d.replaced_at ?? null,
} : null);
const asVehicle = (v: DB.VehicleRow | null) => (v ? {
  id: v.id, archived_at: v.archived_at ?? null, merged_into: v.merged_into ?? null, deleted_at: v.deleted_at ?? null,
} : null);

/**
 * routeEligibility from this phone's database; unknown when it cannot be read.
 * The board's own log is read (for an engine run since the battery went in)
 * only when no start is stored.
 */
export async function boardEligibility(deviceId: string, atS = nowS()): Promise<Eligibility> {
  try {
    const { device, vehicle } = await boardRows(deviceId);
    const annotations = device ? await DB.listAnnotations(deviceId) : [];
    let installedFromS: number | null = null;
    if (vehicle) {
      try { installedFromS = (await DB.currentBattery(vehicle.id))?.installed_at ?? null; } catch { installedFromS = null; }
    }
    const starts = device ? (await DB.listCranks(deviceId, 500, null)).map((c) => c.epochS ?? null) : [];
    const input = {
      device: asDevice(device), vehicle: asVehicle(vehicle), startEpochs: starts, annotations, nowS: atS, installedFromS,
    };
    const first = routeEligibility(input);
    if (first.why !== 'never-started') return first;
    const log = (await DB.listSamples(deviceId, Math.max(0, installedFromS ?? 0), atS))
      .map((r) => ({ epoch_s: r.epoch_s, volts: r.volts, amps: r.amps }));
    return routeEligibility({ ...input, engineRunSinceInstall: engineRuns(log).length > 0 });
  } catch {
    return { eligible: null, why: 'unknown' };
  }
}

/**
 * The cheap half, for the engine signal (startTracking, 2 Hz): retired, on no
 * vehicle, the simulator, or an open BENCH annotation. Never "never started" -
 * a live ENGINE_RUNNING frame from the board is itself a start (R-A1 review: a
 * newly installed board's first crank is not on the phone yet).
 */
export async function liveEligibility(deviceId: string, atS = nowS()): Promise<Eligibility> {
  try {
    const { device, vehicle } = await boardRows(deviceId);
    const annotations = device ? await DB.listAnnotations(deviceId) : [];
    return routeEligibility({
      device: asDevice(device), vehicle: asVehicle(vehicle), startEpochs: [null], annotations, nowS: atS,
    });
  } catch {
    return { eligible: null, why: 'unknown' };
  }
}

/* ---- the read-side filter -------------------------------------------------- */

/** What attributeFixes needs about the board besides its log. */
export interface BoardRouteContext { retiredFromS: number | null; annotations: DqAnnotation[]; crankEpochs: (number | null)[] }

/**
 * Its stored crank records' epochs (a crank in a window means it cannot be called parked, R-FINAL). A read that
 * fails returns one unknown-time start, which marks no window: the verdict then rests on the log alone.
 */
async function crankEpochsOf(deviceId: string): Promise<(number | null)[]> {
  try { return (await DB.listCranks(deviceId, 100_000, null)).map((c) => c.epochS ?? null); } catch { return []; }
}

/**
 * ⚠️ THROWS WHEN THE ANNOTATIONS CANNOT BE READ (E48 review). They carry the route refusals: read as none, another
 * car's route would be shown as this car's. The callers fail closed - no fixes shown, the export fails, nothing pushed.
 */
export async function boardRouteContext(deviceId: string): Promise<BoardRouteContext> {
  const retired = await boardRetiredFromS(deviceId);
  const annotations = await DB.listAnnotations(deviceId);
  return { retiredFromS: retired, annotations, crankEpochs: await crankEpochsOf(deviceId) };
}

/** When the board left its car (routeAttribution.retiredFromS), as boardRouteContext reads it; null when unreadable. */
export async function boardRetiredFromS(deviceId: string): Promise<number | null> {
  try { const { device, vehicle } = await boardRows(deviceId); return retiredFromS(device, vehicle); } catch { return null; }
}

/**
 * The largest live CLOCK_SHIFTED offset: rows stored that far from a window on the board's clock may belong in it
 * on the true clock (ce4a's 11-10 shift is 4,936 s), so every log read around a window is widened by it.
 */
export function maxClockShiftS(anns: readonly DqAnnotation[]): number {
  let m = 0;
  for (const a of anns) {
    const o = a.kind === 'CLOCK_SHIFTED' && a.retracted_at == null ? a.params?.offset_s : null;
    if (typeof o === 'number' && Number.isFinite(o)) m = Math.max(m, Math.abs(o));
  }
  return Math.ceil(m);
}

/** Fixes this far outside the range asked for are read too, so a session at its edge is judged whole. */
export const ATTRIBUTION_PAD_S = Math.ceil(HARD_CAP_MS / 1000);

/** The board's hourly rollups over [fromS, toS], as the verdict reads them where the raw log is pruned. */
export async function hoursOver(deviceId: string, fromS: number, toS: number): Promise<HourRow[]> {
  return (await DB.listRollups(deviceId, Math.max(0, Math.floor(fromS / 3600) * 3600)))
    .filter((h) => h.hour_s <= toS).map((h) => ({ hour_s: h.hour_s, v_max: h.v_max, n: h.n }));
}

/** The board's log and hourly rollups over [fromS, toS]. */
export async function evidenceOver(deviceId: string, fromS: number, toS: number): Promise<{ log: LogRow[]; hours: HourRow[] }> {
  const log = (await DB.listSamples(deviceId, Math.max(0, fromS), toS))
    .map((r) => ({ epoch_s: r.epoch_s, volts: r.volts, amps: r.amps }));
  return { log, hours: await hoursOver(deviceId, fromS, toS) };
}

/**
 * The fixes stored under `deviceId` in [fromS, toS] that are that car's
 * (routeAttribution.attributeFixes). `log`: the board's log if the caller has
 * already read it (ascending); otherwise it is read here.
 *
 * ⚠️ ON ANY FAILURE, NO FIXES AND `failed` (E48 review). It used to return every
 * stored fix "as before this filter existed" - which, since a route refusal is
 * an annotation, drew another car's route whenever a read failed. The honest
 * failure is "No route recorded". A caller that must not take "none" for an
 * answer (the push, which advances its mark past what it read) checks `failed`.
 */
export async function attributedLocations(
  deviceId: string, fromS: number, toS: number, opts: { log?: readonly LogRow[] } = {},
): Promise<{ fixes: DB.LocationPoint[]; excluded: Attribution<DB.LocationPoint>['excluded']; failed?: true }> {
  const raw = await DB.listLocations(deviceId, fromS - ATTRIBUTION_PAD_S, toS + ATTRIBUTION_PAD_S);
  const inRange = (f: DB.LocationPoint) => f.epoch_s >= fromS && f.epoch_s <= toS;
  try {
    if (!raw.length) return { fixes: [], excluded: [] };
    const ctx = await boardRouteContext(deviceId);
    const pad = 3600 + maxClockShiftS(ctx.annotations);
    const a = raw[0].epoch_s - pad, b = raw[raw.length - 1].epoch_s + pad;
    const ev = opts.log ? { log: opts.log, hours: await hoursOver(deviceId, a, b) } : await evidenceOver(deviceId, a, b);
    const r = attributeFixes(deviceId, raw, ev.log, ev.hours, ctx);
    return {
      fixes: r.kept.filter(inRange),
      excluded: r.excluded.filter((x) => x.toS >= fromS && x.fromS <= toS),
    };
  } catch {
    return { fixes: [], excluded: [], failed: true };
  }
}

/* ---- deciding a held route ------------------------------------------------- */

/** The hold id of a session: its board and when it started, in seconds. */
export const holdIdOf = (deviceId: string, startedAtMs: number) => `${deviceId}:${Math.floor(startedAtMs / 1000)}`;

/** Lower the push watermark so released fixes from `fromS` go up on the next push (sync.ts pushLocations). */
async function pushFrom(deviceId: string, fromS: number): Promise<void> {
  const mark = await DB.syncWatermark('locations', deviceId);
  const need = fromS - 1 + LOCATION_PUSH_OVERLAP_S;
  if (mark > 0 && mark > need) await DB.setSyncWatermark('locations', deviceId, Math.max(1, need));
}

/** The engine was heard in the session behind `holdId` (or its log shows it ran): what it held is the car's. */
export async function releaseHold(holdId: string, deviceId: string, reason: string, evidenceKey: string | null = null): Promise<number> {
  const r = await DB.releaseRouteHold(holdId, reason, undefined, evidenceKey);
  if (r && r.copied > 0) await pushFrom(deviceId, r.fromS);
  return r?.copied ?? 0;
}

export interface HoldDecision {
  id: string; verdict: 'car' | 'not-car' | 'pending'; fixes: number;
  /** E48: a release made on the log's word alone, judged again: refused (its fixes hidden everywhere), or kept. */
  revoked?: boolean;
}

/** The reason every release before E48 was given: the log's word alone. Such a hold is judged once more. */
export const LOG_RELEASE_REASON = "the board's log shows the engine running across the route";
/** A revoked release's reason starts with this; it is final (a retracted refusal is never re-made, dataQuality). */
export const REVOKED_PREFIX = 'revoked: ';

/** route_holds.reason for each verdict of judgeHeldRoute (E48). */
const VERDICT_REASON: Record<HeldJudgement['why'], string> = {
  parked: "the board's log shows the car parked through the whole route",
  'no-run': "the board's log does not show the engine running across the route yet",
  'drove-while-parked': "not this car's: this phone drove while the board's log shows the car parked",
  elsewhere: "not this car's: another phone with this car was somewhere else at the same time",
  heard: "this phone heard the board while it drove, and the board's log shows the engine running",
  timing: "this phone drove when the board's engine ran, from its start to its stop",
  mistimed: "not this car's: this phone's drive does not match the board's engine run",
  unsettled: "the board's log has not gone past the engine run yet, or its timing there is in doubt",
  contested: "another phone with this car was somewhere else at the same time, but this phone's drive matches the engine run: "
    + 'left for the next pass',
};

/** The live hint a hold's session ended with (closeRouteHold), kept in its reason until the log decides. */
const LIVE_HINT_PREFIX = 'live hint: ';
export const liveHint = (why: string) => `${LIVE_HINT_PREFIX}${why}`;

/** The diary line for a held route decided from the board's own log (app_events, category 'trip'). */
function noteDecided(deviceId: string, d: HoldDecision, hint: string | null, j: HeldJudgement | null = null): void {
  try {
    // Lazily, as the tracker does: eventLog imports the database.
    const { logEvent } = require('./eventLog') as typeof import('./eventLog');
    const detail = `hold=${d.id} fixes=${d.fixes}${j ? ` why=${j.why}${j.detail ? ` ${j.detail}` : ''}` : ''}`
      + `${hint ? ` live_hint="${hint}"` : ''}`;
    const because = j ? VERDICT_REASON[j.why] : null;
    logEvent(d.revoked
      ? { category: 'trip', severity: 'warning', code: 'trip.route_revoked', deviceId, detail,
          message: `A route kept as this car's was another car's (${because}): its ${d.fixes} fixes are no longer shown on this car, on any phone` }
      : d.verdict === 'car'
        ? { category: 'trip', severity: 'info', code: 'trip.route_kept', deviceId, detail,
            message: `A route held for the board's word is this car's: ${because ?? "its log shows the engine running across it"} (${d.fixes} fixes)` }
        : d.verdict === 'not-car'
          ? { category: 'trip', severity: 'info', code: 'trip.route_not_this_car', deviceId, detail,
              message: `A route held for the board's word is not this car's (${because ?? "its log shows the car parked throughout"}), so its ${d.fixes} fixes are not shown or uploaded` }
          : { category: 'trip', severity: 'info', code: 'trip.route_rejudged', deviceId, detail,
              message: `A route judged not this car's is held again: the evidence over it changed (${d.fixes} fixes)` });
  } catch { /* nowhere to write it */ }
}

/**
 * A hold whose session never closed it (the app was killed and its stored
 * session dropped) is treated as ended once it is this old: no session runs
 * past the 3 h backstop.
 */
export const ABANDONED_HOLD_S = Math.ceil(HARD_CAP_MS / 1000) + 3600;

/**
 * How far the board's data-quality detectors have judged its rows (src/lib/dq DQ_MARK_SCOPE; a test pins the two
 * equal - the dq runner is not imported here, as this module loads in the background location task).
 */
export const DQ_MARK_SCOPE_ID = 'dq:detected';

/**
 * What a log verdict over the hold's window rests on: its rows (count, times,
 * volts) and the annotations over it. A 'not-car' made on one key is judged
 * again when the key changes - late rows, a clock-shift annotation.
 */
async function evidenceKey(
  deviceId: string, fromS: number, toS: number, anns: readonly DqAnnotation[], cranks: readonly (number | null)[],
): Promise<string> {
  const rows = await DB.sampleContentStamp(deviceId, fromS, toS);
  const over = anns.filter((a) => a.from_s <= toS && (a.to_s == null || a.to_s >= fromS))
    .map((a) => `${a.id}/${a.to_s ?? ''}/${a.retracted_at ?? ''}/${a.updated_at}`).sort().join(',');
  const starts = cranks.filter((t) => t != null && t >= fromS && t <= toS).sort().join(',');
  return `${rows}|${over}|${starts}`;
}

/**
 * Every fix stored under the board around a hold that is NOT the hold's own (its released copies, sameFix) nor named
 * by a route refusal: another phone's route, for judgeHeldRoute's "elsewhere" test.
 */
async function othersAround(
  deviceId: string, own: readonly DB.LocationPoint[], fromS: number, toS: number, anns: readonly DqAnnotation[],
): Promise<DB.LocationPoint[]> {
  const refused = refusedFixIndex(anns, deviceId);
  const byS = new Map<number, DB.LocationPoint[]>();
  for (const f of own) { const at = byS.get(f.epoch_s); if (at) at.push(f); else byS.set(f.epoch_s, [f]); }
  return (await DB.listLocations(deviceId, fromS, toS))
    .filter((f) => !(byS.get(f.epoch_s) ?? []).some((o) => sameFix(o, f)) && !isRefusedFix(refused, f));
}

/** Diary rows the tracker wrote when a geofence session ended (lib/tripTracker noteEnded). */
const ENDED_CODES = new Set(['trip.ended', 'trip.left_without_car']);
/** The left-without-the-car signature (E45): a phone passing the parked car while the board said its engine was off. */
const LEFT_WITHOUT_CAR = /(^|\s)live_hint=left_without_car\b/;
/** How far the session's end diary row may be from the hold's closed_at (both stamped by one stop). */
export const ENDED_ROW_SLACK_S = 15;

/**
 * A hold closed before v27 has no link counts. Its session's end row in the diary says driven_while_linked - two or
 * more driving fixes with the board heard (judgeHeldRoute's diaryLinked, weaker than the counts). Only an unambiguous
 * match counts: one row (or rows that agree) for a geofence session of this board, stamped within ENDED_ROW_SLACK_S of
 * the close. No match: null, unknown - not heard, so the rule needs the timing, and not known unheard either.
 *
 * ⚠️ A LEFT-WITHOUT-THE-CAR ROW SAYING "LINKED" IS UNKNOWN, NOT HEARD (E48 review): its two linked fixes are as likely
 * the phone passing the parked car. Saying "not linked" it is as good as any row.
 */
export function heardFromDiary(
  h: Pick<DB.RouteHoldRow, 'device_id' | 'closed_at'>, rows: readonly Pick<DB.AppEventRow, 'epoch_ms' | 'code' | 'detail' | 'device_id'>[],
): boolean | null {
  if (h.closed_at == null) return null;
  const said = new Set<string>();
  for (const r of rows) {
    if (r.device_id !== h.device_id || !ENDED_CODES.has(r.code) || !/started_by=geofence/.test(r.detail ?? '')) continue;
    if (Math.abs(r.epoch_ms / 1000 - h.closed_at) > ENDED_ROW_SLACK_S) continue;
    const m = /driven_while_linked=(true|false)/.exec(r.detail ?? '');
    if (!m) continue;
    const left = r.code === 'trip.left_without_car' || LEFT_WITHOUT_CAR.test(r.detail ?? '');
    said.add(m[1] === 'true' && left ? 'unknown' : m[1]);
  }
  return said.size === 1 && !said.has('unknown') ? said.has('true') : null;
}

/** The route-refusal annotation for a revoked hold (routeAttribution ROUTE_REFUSAL_KIND): its fixes, one by one. */
function refusalOf(h: DB.RouteHoldRow, fixes: readonly DB.LocationPoint[], j: HeldJudgement, at: number): DqAnnotation {
  const fromS = fixes[0].epoch_s, toS = fixes[fixes.length - 1].epoch_s;
  return {
    id: `${h.device_id}:${ROUTE_REFUSAL_KIND}:${fromS}`, device_id: h.device_id, kind: ROUTE_REFUSAL_KIND as DqAnnotation['kind'],
    from_s: fromS, to_s: toS, source: 'detector', detector: ROUTE_REFUSAL_DETECTOR, detector_version: 1,
    // No positions (E48 review): each fix by its second and fixKey - an annotation is not location data.
    params: { hold_id: h.id, why: j.why, detail: j.detail, fixes: fixes.map((f) => [f.epoch_s, fixKey(f.lat, f.lng)]) },
    note: `A phone's route kept under this board was another car's: ${VERDICT_REASON[j.why]}. Its fixes stay stored and are not shown as this car's.`,
    retracted_at: null, created_at: at, updated_at: at,
  };
}

/**
 * Decide every ended hold of `deviceId` that is not yet the car's, and judge once more every hold released before
 * E48 on the board's log alone. Called before the routes are pushed (sync.ts) - by then this phone holds whatever of
 * the board's log it has, the BLE sync or the cloud pull's - and when a held session ends.
 *
 * ⚠️ E48: A RUN OF THE ENGINE IN THE WINDOW IS NOT THIS PHONE IN THE CAR. Released only on judgeHeldRoute's positive
 * evidence. A pre-E48 release the rule refuses is REVOKED, never deleted: the hold says so, and a route-refusal
 * annotation names its fixes so that no phone shows them as this car's (the 12-02 route, Chris's phone in another car).
 * A revocation is final, as a release was; one the rule cannot decide yet is left as it was for the next pass.
 */
export async function resolveRouteHolds(deviceId: string): Promise<HoldDecision[]> {
  const out: HoldDecision[] = [];
  let holds: DB.RouteHoldRow[];
  try {
    holds = [
      ...await DB.listRouteHolds(deviceId, 'pending'),
      ...(await DB.listRouteHolds(deviceId, 'not-car')).filter((h) => !h.reason?.startsWith(REVOKED_PREFIX)),
      ...(await DB.listRouteHolds(deviceId, 'car')).filter((h) => h.reason === LOG_RELEASE_REASON),
    ];
  } catch { return out; }
  if (!holds.length) return out;
  // Not read, no pass (E48 review): without them a clock shift reads at face value and another car's refused fixes
  // count as another phone's track.
  let anns: DqAnnotation[];
  try { anns = await DB.listAnnotations(deviceId); } catch { return out; }
  const cranks = await crankEpochsOf(deviceId);
  const shift = maxClockShiftS(anns);
  let dqMark = 0;
  try { dqMark = await DB.syncWatermark(DQ_MARK_SCOPE_ID, deviceId); } catch { dqMark = 0; }
  let diary: DB.AppEventRow[] | null = null;
  for (const h of holds) {
    // A session still recording is judged when it ends (or, never closed, once no session could still be running).
    if (h.closed_at == null && h.to_s > nowS() - ABANDONED_HOLD_S) continue;
    try {
      const lo = h.from_s - SESSION_GAP_S, hi = h.to_s + SESSION_GAP_S;
      // The key spans every board-clock row a live clock shift could move into the window, and the fixes another phone
      // stored under the board around it (E48: they can make a route "not this car's", or stop doing so).
      const key = `${await evidenceKey(deviceId, lo - shift, hi + shift, anns, cranks)}|${await DB.locationStamp(deviceId, lo, hi)}`;
      if (h.verdict === 'not-car' && h.evidence_key === key) continue;       // nothing new to judge
      const fixes = await DB.listHeldFixes(h.id);
      if (!fixes.length) continue;
      const ev = await evidenceOver(deviceId, lo - 3600 - shift, hi + 3600 + shift);
      let facts: HeldSessionFacts = { drivingFixes: h.driving_fixes, linkedDrivingFixes: h.linked_driving_fixes };
      if (h.linked_driving_fixes == null) {
        // Before v27: what its diary row says, as itself - "two linked fixes" is not "half the drive" (E48 review).
        try { diary ??= await DB.listAppEventsOfDevice(deviceId, DB.APP_EVENT_KEEP_ROWS); } catch { diary = []; }
        facts = { drivingFixes: drivingFixesOf(fixes).length, linkedDrivingFixes: null, diaryLinked: heardFromDiary(h, diary) };
      }
      const j = judgeHeldRoute(prepareEvidence(ev.log, ev.hours, anns, deviceId, cranks), fixes,
        await othersAround(deviceId, fixes, lo, hi, anns), facts);
      let v = j.verdict;
      // ⚠️ R-FINAL: A RELEASE IS ONE-WAY (copied, then pushed), and so is a revocation, so both wait for the
      // data-quality detectors to have judged the window. On a 0.46.x board a power-loss boot stamps charging rows
      // from a stale clock floor, and they can land in a held window and look like its engine until detectClock
      // places them.
      // E48: a refusal on the log's timing (driving while parked, a mistimed run) waits for them too; "parked
      // throughout" never did, and another phone's track does not read the log - which is why a release made before
      // E48 can still be revoked on it once the raw log is pruned (judgeHeldRoute, no run in the log).
      if ((v === 'car' || h.verdict === 'car' || j.why === 'drove-while-parked' || j.why === 'mistimed') && dqMark < hi) {
        v = 'pending';
      }
      const hint = h.reason?.startsWith(LIVE_HINT_PREFIX) ? h.reason.slice(LIVE_HINT_PREFIX.length) : null;
      let d: HoldDecision | null = null;
      if (h.verdict === 'car') {
        // Released before E48 on the log's word alone.
        if (v === 'car') {
          await DB.rejudgeReleasedRouteHold(h.id, 'car', VERDICT_REASON[j.why]);
        } else if (v === 'not-car') {
          const at = nowS();
          // The refusal first: if it cannot be written the hold stays released and the next pass tries again.
          await DB.insertRouteRefusal(refusalOf(h, fixes, j, at));
          if (await DB.rejudgeReleasedRouteHold(h.id, 'not-car', `${REVOKED_PREFIX}${VERDICT_REASON[j.why]}`, at)) {
            d = { id: h.id, verdict: 'not-car', fixes: h.fixes, revoked: true };
          }
        }
      } else if (v === 'car') {
        const n = await releaseHold(h.id, deviceId, VERDICT_REASON[j.why], key);
        d = { id: h.id, verdict: 'car', fixes: n };
      } else if (v === 'not-car') {
        if (await DB.judgeRouteHold(h.id, 'not-car', VERDICT_REASON[j.why], key) && h.verdict !== 'not-car') {
          d = { id: h.id, verdict: 'not-car', fixes: h.fixes };
        }
      } else if (h.verdict === 'not-car') {
        // The evidence that made it "not the car's" changed and no longer says so: held again, for the log to decide.
        if (await DB.judgeRouteHold(h.id, 'pending', "the evidence over the route changed since it was judged", key)) {
          d = { id: h.id, verdict: 'pending', fixes: h.fixes };
        }
      }
      if (d) { out.push(d); noteDecided(deviceId, d, hint, j); }
    } catch { /* left as it was: the next pass tries again */ }
  }
  return out;
}
