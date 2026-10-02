/**
 * The team's readings, one CSV page at a time, for the Google Sheet's
 * IMPORTDATA (docs/PLAN_SHEET_EXPORT_2026-10-02.md).
 *
 *   GET /functions/v1/sheet-export?key=<SHEET_EXPORT_TOKEN>&tab=cranking&tz=America/Chicago&days=30
 *
 * tab   vehicles | cranking | ocv | ocv-methods | coulomb
 * tz    the IANA zone every time is written in (the sheet's own)
 * days  how much of the board's log to analyse (1-365, default 30); cranks are always all of them
 *
 * ⚠️ THE NUMBERS ARE THE APP'S. Everything below the queries is
 * src/domain/sheetExport.ts, bundled into ./domain.js by
 * scripts/build-sheet-export.sh; this file only reads rows and hands them over.
 *
 * ⚠️ READ-ONLY, ONE ACCOUNT, NO POSITIONS. The queries run inside a READ ONLY
 * transaction, every one is scoped to SHEET_EXPORT_OWNER, and location_points
 * is never read. The key is a capability: whoever holds the sheet's link holds
 * the data, so it is compared in constant time and replaced by setting the
 * secret again (and the Settings cell in the sheet).
 *
 * verify_jwt is OFF (config.toml): Google Sheets cannot send a Supabase JWT.
 */
import postgres from 'npm:postgres@3.4.5';
import { buildSheetTab, isTabId, isTimeZone, needs, toCsv } from './domain.js';

const TOKEN = Deno.env.get('SHEET_EXPORT_TOKEN') ?? '';
const OWNER = Deno.env.get('SHEET_EXPORT_OWNER') ?? '';
const DB_URL = Deno.env.get('SUPABASE_DB_URL') ?? '';

const text = (status: number, body: string) =>
  new Response(body + '\n', { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });

/** Constant-time string compare: the key must not leak through timing. */
function sameKey(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0 && x.length > 0;
}

Deno.serve(async (req) => {
  if (req.method !== 'GET') return text(405, 'GET only');
  if (!TOKEN || !OWNER || !DB_URL) return text(503, 'The sheet export is not configured on the server.');
  const url = new URL(req.url);
  if (!sameKey(url.searchParams.get('key') ?? '', TOKEN)) return text(403, 'Wrong or missing key - check the Settings page of the sheet.');
  const tab = url.searchParams.get('tab') ?? 'vehicles';
  if (!isTabId(tab)) return text(400, `Unknown page "${tab}".`);
  const tz = url.searchParams.get('tz') || 'America/Chicago';
  if (!isTimeZone(tz)) return text(400, `Unknown time zone "${tz}" - use a name like America/Chicago.`);
  const daysRaw = Number.parseInt(url.searchParams.get('days') ?? '30', 10);
  const days = Number.isFinite(daysRaw) ? Math.min(365, Math.max(1, daysRaw)) : 30;
  const nowS = Math.floor(Date.now() / 1000);
  const since = nowS - days * 86400;
  const n = needs(tab);

  // int8 columns (every epoch) arrive as strings by default; these are seconds, well inside 2^53.
  const sql = postgres(DB_URL, {
    prepare: false, max: 1, idle_timeout: 5, connect_timeout: 10,
    types: { bigint: { to: 20, from: [20], parse: (x: string) => Number(x), serialize: (x: number) => String(x) } },
    connection: { statement_timeout: 20000, application_name: 'sheet-export' },
  });
  try {
    const input = await sql.begin('read only', async (tx) => {
      const vehicles = await tx`
        select id, name, make, model, year, archived_at from vehicles where owner_id = ${OWNER}`;
      const batteries = await tx`
        select id, vehicle_id, device_id, chemistry, rated_cca, rated_ah, brand, group_size, installed_at,
               removed_at, baseline_resistance
          from batteries where owner_id = ${OWNER}`;
      const devices = await tx`
        select device_id, vehicle_id, firmware, last_seen_at from devices where owner_id = ${OWNER}`;
      const cranks = n.cranks ? await tx`
        select device_id, seq, battery_id, epoch_s, uptime_ms, v_rest, v_min, i_peak, duration_ms, r_int, cca_est,
               temp_c, sample_count, flags, bucket_ms, pre_points, v_max, i_max, i_at_vmin, t_vmin_ms, t_ipeak_ms,
               t_recover_ms, t_catch_ms
          from crank_events where owner_id = ${OWNER}` : [];
      const estimator = n.estimator ? await tx`
        select device_id, read_at, reboots, last_ocv_epoch, last_ocv_volts, last_ocv_temp_c, last_ocv_rested_s,
               ocv_method, ocv_v0, ocv_v1, ocv_v2, ocv_extrapolated
          from estimator_state where owner_id = ${OWNER}` : [];
      const ocv = n.ocv ? await tx`
        select device_id, epoch_s, volts, temp_c, rested_s from ocv_readings where owner_id = ${OWNER}` : [];
      const samples = n.samples ? await tx`
        select device_id, epoch_s, volts, amps, temp_c, soc from samples
         where owner_id = ${OWNER} and epoch_s >= ${since} order by device_id, epoch_s` : [];
      return { nowS, tz, vehicles, batteries, devices, cranks, estimator, ocv, samples };
    });
    const csv = toCsv(buildSheetTab(tab, input as never));
    return new Response(csv, {
      headers: { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store' },
    });
  } catch (e) {
    console.error('sheet-export failed', tab, e);
    return text(500, `The export failed: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {});
  }
});
