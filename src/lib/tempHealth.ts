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
 */
import * as DB from '../db';
import type { CrankEvent } from '../device/contract';
import type { RestedAnchor } from '../domain/estimation';
import { FROZEN_LOOK_S, frozenHoursAround, frozenRunAround, type TempHour, type TempRow } from '../domain/frozenTemp';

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
    const rows: TempRow[] = (await DB.listSamples(deviceId, from, to))
      .map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts }))
      .sort((a, b) => a.epoch_s - b.epoch_s);
    const hours: TempHour[] = (await DB.listRollups(deviceId, from))
      .filter((h) => h.hour_s <= to)
      .map((h) => ({ hour_s: h.hour_s, temp_avg: h.temp_avg, v_max: h.v_max, n: h.n }))
      .sort((a, b) => a.hour_s - b.hour_s);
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
      const run = raw ? frozenRunAround(slice, p.epochS, p.tempC) : frozenHoursAround(hours, p.epochS, p.tempC);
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
  } catch { /* nothing decided: everything is graded as before */ }
  return out;
}

const crankKey = (deviceId: string, c: CrankEvent) => `${deviceId}:c:${c.seq}:${c.epochS}`;

/**
 * The cranks, with tempFrozen set on those the log shows stuck.
 * `decidedOnly` also drops cranks the phone cannot judge yet - for the
 * battery baseline, which is written once and never recomputed.
 */
export async function markFrozenTemps(
  deviceId: string, cranks: CrankEvent[], opts: { decidedOnly?: boolean } = {},
): Promise<CrankEvent[]> {
  const probes = cranks
    .filter((c) => c.epochS != null && Number.isFinite(c.epochS) && c.tempC != null && Number.isFinite(c.tempC))
    .map((c) => ({ key: crankKey(deviceId, c), epochS: c.epochS!, tempC: c.tempC! }));
  const v = await judge(deviceId, probes);
  return cranks
    .filter((c) => !opts.decidedOnly || c.tempC == null || !Number.isFinite(c.tempC) || c.epochS == null
      || v.get(crankKey(deviceId, c)) !== undefined)
    .map((c) => (v.get(crankKey(deviceId, c)) ? { ...c, tempFrozen: true } : c));
}

/** Resting readings, with tempFrozen set on those taken at a stuck temperature (the 10-19 12-hour row on 733a). */
export async function markFrozenAnchors(deviceId: string, anchors: RestedAnchor[]): Promise<RestedAnchor[]> {
  const key = (x: RestedAnchor) => `${deviceId}:a:${x.epochS}:${x.tempC}`;
  const probes = anchors
    .filter((x) => x.tempC != null && Number.isFinite(x.tempC) && Number.isFinite(x.epochS))
    .map((x) => ({ key: key(x), epochS: x.epochS, tempC: x.tempC! }));
  const v = await judge(deviceId, probes);
  return anchors.map((x) => (v.get(key(x)) ? { ...x, tempFrozen: true } : x));
}
