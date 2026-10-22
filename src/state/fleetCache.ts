/**
 * The last fleet the phone computed, kept in its own SQLite (fleet_cache, schema v23) so a launch can show
 * it at once and refresh behind it (F1 fast-start, OPEN_WORK E5 item 2).
 *
 * WHY ON THE PHONE AND NOT ON THE SERVER. The app is local-first (docs/SUPABASE.md): the phone holds the
 * newest board data before the cloud does, and every figure is computed here by the same code that grades
 * it. A server copy of the algorithms would drift like the wire contract written twice. So the phone keeps
 * what it last computed, and nothing new is computed anywhere else.
 *
 * ⚠️ A CACHED FIGURE IS THE LAST COMPUTED ONE, NEVER PRESENTED AS NEW (CLAUDE.md, the honesty rule).
 *  - It is stored and shown EXACTLY as refreshFleet computed it: its own tier, range and reason; nothing
 *    re-tiered, widened or recomputed on the way in or out (the codec below keeps NaN, Infinity, -0 and
 *    undefined, which plain JSON does not - an unbanded SoH is NaN, and JSON would turn it into null).
 *  - The store marks the fleet as cached (fleetCachedAt) and the home and vehicle screens say how old it is
 *    (fleetCacheLine) until the fresh refresh replaces it, or that the refresh failed.
 *  - It is DISCARDED, and the launch waits for the refresh as it always did, when: the row does not decode;
 *    it was written by another JS_BUILD or another summary format; its time is in the future; or any
 *    vehicle, battery or device it names no longer matches what the phone holds (a vehicle archived,
 *    removed, added or edited; a battery replaced or re-rated; a board swapped, re-paired, re-zeroed or
 *    updated).
 *  - Alerts are never evaluated from it: runAlertPass refreshes first while the fleet is cached.
 */
import * as DB from '../db';
import { JS_BUILD } from '../version';
import type { VehicleSummary } from './store';

/** Bump when VehicleSummary changes shape: an old row is then ignored, never misread. */
export const FLEET_CACHE_FORMAT = 1;

/** A cache stamped later than this past the phone's clock is not believed (a clock that jumped back). */
export const FLEET_CACHE_FUTURE_SLACK_MS = 5 * 60_000;

const TAG = '__bbFleetCacheTag';
type Special = 'NaN' | 'Infinity' | '-Infinity' | '-0' | 'undefined';

function tagOf(v: unknown): Special | null {
  if (v === undefined) return 'undefined';
  if (typeof v !== 'number') return null;
  if (Number.isNaN(v)) return 'NaN';
  if (v === Infinity) return 'Infinity';
  if (v === -Infinity) return '-Infinity';
  if (v === 0 && Object.is(v, -0)) return '-0';
  return null;
}

const UNTAG: Record<Special, unknown> = { NaN, Infinity, '-Infinity': -Infinity, '-0': -0, undefined };

/**
 * JSON that round-trips every value a summary holds. Plain JSON writes NaN and Infinity as null, -0 as 0,
 * drops an undefined property and nulls an undefined array element; each is written as a tagged object
 * instead. Throws on what it cannot carry faithfully (a Date, a Map, a Set, a class instance, a function, a
 * bigint), so a summary that grows one fails the round-trip test rather than caching something else.
 */
export function encodeFleet(summaries: readonly VehicleSummary[]): string {
  const walk = (v: unknown): unknown => {
    const t = tagOf(v);
    if (t) return { [TAG]: t };
    if (v === null || typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number') return v;
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v === 'object') {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) throw new TypeError(`fleet cache: cannot encode a ${proto?.constructor?.name ?? 'non-plain object'}`);
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as object)) {
        if (k === TAG) throw new TypeError('fleet cache: reserved key');
        out[k] = walk((v as Record<string, unknown>)[k]);
      }
      return out;
    }
    throw new TypeError(`fleet cache: cannot encode a ${typeof v}`);
  };
  return JSON.stringify(walk(summaries));
}

/** encodeFleet's inverse, or null when the text is not a list of summaries. Never throws. */
export function decodeFleet(text: string): VehicleSummary[] | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      const keys = Object.keys(o);
      if (keys.length === 1 && keys[0] === TAG) {
        const t = o[TAG] as Special;
        if (!Object.prototype.hasOwnProperty.call(UNTAG, t)) throw new TypeError('fleet cache: unknown tag');
        return UNTAG[t];
      }
      const out: Record<string, unknown> = {};
      for (const k of keys) out[k] = walk(o[k]);
      return out;
    }
    return v;
  };
  let list: unknown;
  try { list = walk(raw); } catch { return null; }
  if (!Array.isArray(list)) return null;
  for (const s of list) {
    if (!s || typeof s !== 'object') return null;
    const x = s as Partial<VehicleSummary>;
    if (!x.vehicle || typeof x.vehicle !== 'object' || typeof x.vehicle.id !== 'string') return null;
    if (x.battery !== null && (typeof x.battery !== 'object' || x.battery === undefined)) return null;
    if (x.device !== null && (typeof x.device !== 'object' || x.device === undefined)) return null;
  }
  return list as VehicleSummary[];
}

/** What the phone holds now for one active vehicle: the rows the cache must still match. */
export interface FleetIdentity { vehicle: DB.VehicleRow; battery: DB.BatteryRow | null; device: DB.DeviceRow | null }

function sameRow(a: object | null, b: object | null): boolean {
  if (a === null || b === null) return a === b;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
  for (const k of keys) if (!Object.is(x[k] ?? null, y[k] ?? null)) return false;
  return true;
}

/**
 * The device columns a figure depends on: which board, on which vehicle, what firmware, zeroed or not,
 * swapped out or not, which hardware. peripheral_id too: no figure reads it, but autoConnectNearby walks the
 * fleet's device rows, so a cached row with a stale radio id (a re-pair) would aim a reconnect at it during
 * the cached window; it changes only on a re-pair or retire, so it rarely discards the cache. last_seen_at
 * and the health columns move on every connect and are not compared (the screen says how old the figures are).
 */
const DEVICE_KEYS = ['device_id', 'vehicle_id', 'firmware', 'hardware', 'zeroed', 'replaced_at', 'peripheral_id'] as const;

function sameDevice(a: DB.DeviceRow | null, b: DB.DeviceRow | null): boolean {
  if (a === null || b === null) return a === b;
  return DEVICE_KEYS.every((k) => Object.is(a[k] ?? null, b[k] ?? null));
}

/**
 * Does the cached fleet still describe exactly the vehicles the phone holds? Every active vehicle once and
 * no other, each vehicle row and battery row unchanged, the same board with the same configuration. Pure.
 */
export function cacheMatches(cached: readonly VehicleSummary[], current: readonly FleetIdentity[]): boolean {
  if (cached.length !== current.length) return false;
  const byId = new Map<string, VehicleSummary>();
  for (const s of cached) {
    if (byId.has(s.vehicle.id)) return false;
    byId.set(s.vehicle.id, s);
  }
  for (const c of current) {
    const s = byId.get(c.vehicle.id);
    if (!s) return false;
    if (!sameRow(s.vehicle, c.vehicle)) return false;
    if (!sameRow(s.battery, c.battery)) return false;
    if (!sameDevice(s.device, c.device)) return false;
  }
  return true;
}

/** The phone's active vehicles with their current battery and board (three cheap reads per vehicle). */
export async function currentFleetIdentity(): Promise<FleetIdentity[]> {
  const out: FleetIdentity[] = [];
  for (const vehicle of await DB.listVehicles()) {
    out.push({ vehicle, battery: await DB.currentBattery(vehicle.id), device: await DB.getDeviceForVehicle(vehicle.id) });
  }
  return out;
}

export interface CachedFleet { computedAtMs: number; summaries: VehicleSummary[] }

/** Keep what refreshFleet just computed. Never throws: a cache that cannot be written is simply not there next launch. */
export async function saveFleetCache(summaries: readonly VehicleSummary[], computedAtMs: number): Promise<boolean> {
  try {
    await DB.saveFleetCache({ format: FLEET_CACHE_FORMAT, js_build: JS_BUILD, computed_at_ms: computedAtMs, body: encodeFleet(summaries) });
    return true;
  } catch {
    return false;
  }
}

/**
 * The cached fleet, if it may be shown: same format, same JS_BUILD, not stamped in the future, decodes,
 * and matches every vehicle, battery and device the phone holds now. null otherwise. Never throws.
 */
export async function loadFleetCache(opts: { nowMs?: number; jsBuild?: number } = {}): Promise<CachedFleet | null> {
  try {
    const row = await DB.loadFleetCache();
    if (!row) return null;
    const nowMs = opts.nowMs ?? Date.now();
    if (row.format !== FLEET_CACHE_FORMAT || row.js_build !== (opts.jsBuild ?? JS_BUILD)) return null;
    if (!Number.isFinite(row.computed_at_ms) || row.computed_at_ms > nowMs + FLEET_CACHE_FUTURE_SLACK_MS) return null;
    const summaries = decodeFleet(row.body);
    if (!summaries) return null;
    if (!cacheMatches(summaries, await currentFleetIdentity())) return null;
    return { computedAtMs: row.computed_at_ms, summaries };
  } catch {
    return null;
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

/** "14:05" on the same local day, else "3 Oct 14:05". Pure (local time). */
export function asOfText(atMs: number, nowMs: number): string {
  const a = new Date(atMs);
  const n = new Date(nowMs);
  const hm = `${pad(a.getHours())}:${pad(a.getMinutes())}`;
  const sameDay = a.getFullYear() === n.getFullYear() && a.getMonth() === n.getMonth() && a.getDate() === n.getDate();
  return sameDay ? hm : `${a.getDate()} ${MONTHS[a.getMonth()]} ${hm}`;
}

/**
 * The line the home and vehicle screens show while the fleet on screen is the cached one, or null when it
 * is fresh. A failed refresh says so and keeps the time, so the old figures never look current.
 */
export function fleetCacheLine(s: { fleetCachedAt: number | null; fleetRefreshError: string | null }, nowMs: number): string | null {
  if (s.fleetCachedAt == null) return null;
  const asOf = asOfText(s.fleetCachedAt, nowMs);
  return s.fleetRefreshError
    ? `Could not update. Showing figures as of ${asOf}.`
    : `Updating… (as of ${asOf})`;
}
