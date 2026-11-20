/**
 * A route is the car's only with the car's engine behind it (OPEN_WORK E45).
 * The database side of src/domain/routeAttribution.ts:
 *
 *   - boardEligibility / liveEligibility: may this board have a trip-start
 *     geofence or a route session at all (not a bench board, not a retired one);
 *   - resolveRouteHolds: a session that began at a geofence and never heard its
 *     board's engine held its fixes aside (route_holds, v25). Once the board's
 *     own log covers the window, the hold is decided: the engine ran across it
 *     -> the fixes become the board's route and are pushed; the log shows the
 *     car at rest -> not the car's (kept, never shown or uploaded), judged
 *     again whenever the rows or clock annotations over the window change;
 *     neither yet -> still pending. NOTHING LIVE DECIDES "NOT THE CAR'S" (R-A1
 *     review): the left-without-the-car signal is a hint for the diary;
 *   - attributedLocations: the read-side filter every screen and the export use
 *     for fixes already stored, the 11 ghost Corolla sessions uploaded before
 *     this build among them. Nothing is deleted, here or in the cloud (the
 *     owner's rule): they are left out.
 *
 * Never throws to its callers: a failed read keeps what was there before
 * (eligibility unknown; every stored fix shown; a hold left as it was).
 */
import * as DB from '../db';
import type { DqAnnotation } from '../domain/dataQuality';
import {
  attributeFixes, engineRuns, prepareEvidence, retiredFromS, routeEligibility, SESSION_GAP_S, verdictOn,
  type Attribution, type Eligibility, type HourRow, type LogRow,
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

export async function boardRouteContext(deviceId: string): Promise<BoardRouteContext> {
  let retired: number | null = null;
  let annotations: DqAnnotation[] = [];
  try { const { device, vehicle } = await boardRows(deviceId); retired = retiredFromS(device, vehicle); } catch { /* none */ }
  try { annotations = await DB.listAnnotations(deviceId); } catch { /* none: the log at face value */ }
  return { retiredFromS: retired, annotations, crankEpochs: await crankEpochsOf(deviceId) };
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
 * already read it (ascending); otherwise it is read here. On any failure every
 * stored fix is returned, as before this filter existed.
 */
export async function attributedLocations(
  deviceId: string, fromS: number, toS: number, opts: { log?: readonly LogRow[] } = {},
): Promise<{ fixes: DB.LocationPoint[]; excluded: Attribution<DB.LocationPoint>['excluded'] }> {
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
    return { fixes: raw.filter(inRange), excluded: [] };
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

export interface HoldDecision { id: string; verdict: 'car' | 'not-car' | 'pending'; fixes: number }

/** The live hint a hold's session ended with (closeRouteHold), kept in its reason until the log decides. */
const LIVE_HINT_PREFIX = 'live hint: ';
export const liveHint = (why: string) => `${LIVE_HINT_PREFIX}${why}`;

/** The diary line for a held route decided from the board's own log (app_events, category 'trip'). */
function noteDecided(deviceId: string, d: HoldDecision, hint: string | null): void {
  try {
    // Lazily, as the tracker does: eventLog imports the database.
    const { logEvent } = require('./eventLog') as typeof import('./eventLog');
    const detail = `hold=${d.id} fixes=${d.fixes}${hint ? ` live_hint="${hint}"` : ''}`;
    logEvent(d.verdict === 'car'
      ? { category: 'trip', severity: 'info', code: 'trip.route_kept', deviceId, detail,
          message: `A route held for the board's word is this car's: its log shows the engine running across it (${d.fixes} fixes)` }
      : d.verdict === 'not-car'
        ? { category: 'trip', severity: 'info', code: 'trip.route_not_this_car', deviceId, detail,
            message: `A route held for the board's word is not this car's: its log shows the car parked throughout, so its ${d.fixes} fixes are not shown or uploaded` }
        : { category: 'trip', severity: 'info', code: 'trip.route_rejudged', deviceId, detail,
            message: `A route judged not this car's is held again: the board's log over it changed (${d.fixes} fixes)` });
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
 * Decide every ended hold of `deviceId` that is not yet the car's, from the
 * board's own log. Called before the routes are pushed (sync.ts) - by then this
 * phone holds whatever of the board's log it has, the BLE sync or the cloud
 * pull's - and when a held session ends.
 */
export async function resolveRouteHolds(deviceId: string): Promise<HoldDecision[]> {
  const out: HoldDecision[] = [];
  let holds: DB.RouteHoldRow[];
  try {
    holds = [...await DB.listRouteHolds(deviceId, 'pending'), ...await DB.listRouteHolds(deviceId, 'not-car')];
  } catch { return out; }
  if (!holds.length) return out;
  let anns: DqAnnotation[] = [];
  try { anns = await DB.listAnnotations(deviceId); } catch { /* the log at face value */ }
  const cranks = await crankEpochsOf(deviceId);
  const shift = maxClockShiftS(anns);
  let dqMark = 0;
  try { dqMark = await DB.syncWatermark(DQ_MARK_SCOPE_ID, deviceId); } catch { dqMark = 0; }
  for (const h of holds) {
    // A session still recording is judged when it ends (or, never closed, once no session could still be running).
    if (h.closed_at == null && h.to_s > nowS() - ABANDONED_HOLD_S) continue;
    try {
      const lo = h.from_s - SESSION_GAP_S, hi = h.to_s + SESSION_GAP_S;
      // The key spans every board-clock row a live clock shift could move into the window.
      const key = await evidenceKey(deviceId, lo - shift, hi + shift, anns, cranks);
      if (h.verdict === 'not-car' && h.evidence_key === key) continue;       // nothing new to judge
      const ev = await evidenceOver(deviceId, lo - 3600 - shift, hi + 3600 + shift);
      let v = verdictOn(prepareEvidence(ev.log, ev.hours, anns, deviceId, cranks), h.from_s, h.to_s);
      // ⚠️ R-FINAL: A RELEASE IS ONE-WAY (copied, then pushed), so it waits for the data-quality detectors to have
      // judged the window. On a 0.46.x board a power-loss boot stamps charging rows from a stale clock floor, and
      // they can land in a held window and look like its engine until detectClock places them.
      if (v === 'car' && dqMark < hi) v = 'pending';
      const hint = h.reason?.startsWith(LIVE_HINT_PREFIX) ? h.reason.slice(LIVE_HINT_PREFIX.length) : null;
      let d: HoldDecision | null = null;
      if (v === 'car') {
        const n = await releaseHold(h.id, deviceId, "the board's log shows the engine running across the route", key);
        d = { id: h.id, verdict: 'car', fixes: n };
      } else if (v === 'not-car') {
        if (await DB.judgeRouteHold(h.id, 'not-car', "the board's log shows the car parked through the whole route", key)
            && h.verdict !== 'not-car') {
          d = { id: h.id, verdict: 'not-car', fixes: h.fixes };
        }
      } else if (h.verdict === 'not-car') {
        // The evidence that made it "not the car's" changed and no longer says so: held again, for the log to decide.
        if (await DB.judgeRouteHold(h.id, 'pending', "the board's log over the route changed since it was judged", key)) {
          d = { id: h.id, verdict: 'pending', fixes: h.fixes };
        }
      }
      if (d) { out.push(d); noteDecided(deviceId, d, hint); }
    } catch { /* left as it was: the next pass tries again */ }
  }
  return out;
}
