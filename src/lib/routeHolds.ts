/**
 * A route is the car's only with the car's engine behind it (OPEN_WORK E45).
 * The database side of src/domain/routeAttribution.ts:
 *
 *   - boardEligibility: may this board have a trip-start geofence or a route
 *     session at all (not a bench board, not a retired one);
 *   - resolveRouteHolds: a session that began at a geofence and never heard its
 *     board's engine held its fixes aside (route_holds, v25). Once the board's
 *     own log covers the window, the hold is decided: the engine ran across it
 *     -> the fixes become the board's route and are pushed; the log shows the
 *     car at rest -> not the car's, for good (kept, never shown or uploaded);
 *     neither yet -> still pending;
 *   - attributedLocations / attributionContext: the read-side filter every
 *     screen and the export use for fixes already stored, the 11 ghost
 *     Corolla sessions uploaded before this build among them. Nothing is
 *     deleted, here or in the cloud (the owner's rule): they are left out.
 *
 * Never throws to its callers: a failed read keeps what was there before
 * (eligibility unknown; every stored fix shown; a hold left pending).
 */
import * as DB from '../db';
import {
  attributeFixes, retiredFromS, routeEligibility, sessionVerdict, SESSION_GAP_S,
  type Attribution, type Eligibility, type HourRow, type LogRow,
} from '../domain/routeAttribution';
import { HARD_CAP_MS } from '../domain/routeSession';
import { LOCATION_PUSH_OVERLAP_S } from '../domain/syncWindows';

const nowS = () => Math.floor(Date.now() / 1000);

/* ---- eligibility ---------------------------------------------------------- */

/** routeEligibility from this phone's database; unknown when it cannot be read. */
export async function boardEligibility(deviceId: string, atS = nowS()): Promise<Eligibility> {
  try {
    const device = (await DB.listDevices()).find((d) => d.device_id === deviceId) ?? null;
    const vehicle = device?.vehicle_id ? await DB.getVehicle(device.vehicle_id) : null;
    const starts = device ? (await DB.listCranks(deviceId, 500, null)).map((c) => c.epochS ?? null) : [];
    const annotations = device ? await DB.listAnnotations(deviceId) : [];
    return routeEligibility({
      device: device ? { device_id: device.device_id, vehicle_id: device.vehicle_id ?? null,
        transport: device.transport ?? null, replaced_at: device.replaced_at ?? null } : null,
      vehicle: vehicle ? { id: vehicle.id, archived_at: vehicle.archived_at ?? null,
        merged_into: vehicle.merged_into ?? null, deleted_at: vehicle.deleted_at ?? null } : null,
      startEpochs: starts, annotations, nowS: atS,
    });
  } catch {
    return { eligible: null, why: 'unknown' };
  }
}

/* ---- the read-side filter -------------------------------------------------- */

/** What attributeFixes needs about the board besides its log. */
export interface BoardRouteContext { retiredFromS: number | null; neverStarted: boolean }

export async function boardRouteContext(deviceId: string): Promise<BoardRouteContext> {
  try {
    const device = (await DB.listDevices()).find((d) => d.device_id === deviceId) ?? null;
    const vehicle = device?.vehicle_id ? await DB.getVehicle(device.vehicle_id) : null;
    const e = await boardEligibility(deviceId);
    return {
      retiredFromS: retiredFromS(device, vehicle),
      // Only the positive verdict: a board this phone cannot place keeps its fixes.
      neverStarted: e.eligible === false && e.why === 'never-started',
    };
  } catch {
    return { retiredFromS: null, neverStarted: false };
  }
}

/** Fixes this far outside the range asked for are read too, so a session at its edge is judged whole. */
export const ATTRIBUTION_PAD_S = Math.ceil(HARD_CAP_MS / 1000);

/** The board's hourly rollups over [fromS, toS], as sessionVerdict reads them where the raw log is pruned. */
export async function hoursOver(deviceId: string, fromS: number, toS: number): Promise<HourRow[]> {
  return (await DB.listRollups(deviceId, Math.max(0, Math.floor(fromS / 3600) * 3600)))
    .filter((h) => h.hour_s <= toS).map((h) => ({ hour_s: h.hour_s, v_max: h.v_max, n: h.n }));
}

/** The board's log and hourly rollups over [fromS, toS], as sessionVerdict reads them. */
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
    const a = raw[0].epoch_s - 3600, b = raw[raw.length - 1].epoch_s + 3600;
    const ev = opts.log ? { log: opts.log, hours: await hoursOver(deviceId, a, b) } : await evidenceOver(deviceId, a, b);
    const r = attributeFixes(deviceId, raw, ev.log, ev.hours, await boardRouteContext(deviceId));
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

/** The engine was heard in the session behind `holdId`: what it held is the car's. */
export async function releaseHold(holdId: string, deviceId: string, reason: string): Promise<number> {
  const r = await DB.releaseRouteHold(holdId, reason);
  if (r && r.copied > 0) await pushFrom(deviceId, r.fromS);
  return r?.copied ?? 0;
}

export interface HoldDecision { id: string; verdict: 'car' | 'not-car'; fixes: number }

/** The diary line for a held route decided from the board's own log (app_events, category 'trip'). */
function noteDecided(deviceId: string, d: HoldDecision): void {
  try {
    // Lazily, as the tracker does: eventLog imports the database.
    const { logEvent } = require('./eventLog') as typeof import('./eventLog');
    logEvent(d.verdict === 'car'
      ? { category: 'trip', severity: 'info', code: 'trip.route_kept', deviceId, detail: `hold=${d.id} fixes=${d.fixes}`,
          message: `A route held for the board's word is this car's: its log shows the engine running across it (${d.fixes} fixes)` }
      : { category: 'trip', severity: 'info', code: 'trip.route_not_this_car', deviceId, detail: `hold=${d.id} fixes=${d.fixes}`,
          message: `A route held for the board's word is not this car's: its log shows the car parked throughout, so its ${d.fixes} fixes are not shown or uploaded` });
  } catch { /* nowhere to write it */ }
}

/**
 * A hold whose session never closed it (the app was killed and its stored
 * session dropped) is treated as ended once it is this old: no session runs
 * past the 3 h backstop.
 */
export const ABANDONED_HOLD_S = Math.ceil(HARD_CAP_MS / 1000) + 3600;

/**
 * Decide every ended, pending hold of `deviceId` from the board's own log.
 * Called before the routes are pushed (sync.ts) - by then this phone holds
 * whatever of the board's log it has, the BLE sync or the cloud pull's.
 */
export async function resolveRouteHolds(deviceId: string): Promise<HoldDecision[]> {
  const out: HoldDecision[] = [];
  let holds: DB.RouteHoldRow[];
  try { holds = await DB.listRouteHolds(deviceId, 'pending'); } catch { return out; }
  for (const h of holds) {
    // A session still recording is judged when it ends (or, never closed, once no session could still be running).
    if (h.closed_at == null && h.to_s > nowS() - ABANDONED_HOLD_S) continue;
    try {
      const ev = await evidenceOver(deviceId, h.from_s - SESSION_GAP_S, h.to_s + SESSION_GAP_S);
      const v = sessionVerdict(h.from_s, h.to_s, ev.log, ev.hours);
      if (v === 'car') {
        const n = await releaseHold(h.id, deviceId, "the board's log shows the engine running across the route");
        out.push({ id: h.id, verdict: 'car', fixes: n });
        noteDecided(deviceId, out[out.length - 1]);
      } else if (v === 'not-car') {
        if (await DB.rejectRouteHold(h.id, "the board's log shows the car parked through the whole route")) {
          out.push({ id: h.id, verdict: 'not-car', fixes: h.fixes });
          noteDecided(deviceId, out[out.length - 1]);
        }
      }
    } catch { /* left pending: the next pass tries again */ }
  }
  return out;
}
