/**
 * Marks cranks whose temperature the log shows frozen (domain/frozenTemp.ts),
 * so measurementRefusal refuses them ('temp-frozen'). Used by the store's
 * health headline and by the vehicle and history screens, so every surface
 * grades the same cranks the same way.
 *
 * ⚠️ ONE LOG READ PER CALL, AND ONLY FOR CRANKS NOT YET DECIDED. A verdict is
 * cached once it can no longer change: frozen as soon as it is found, clear
 * once the log has run FROZEN_LOOK_S past the crank. The raw log is kept 14
 * days on the phone; older cranks are judged on the hourly rollups.
 */
import * as DB from '../db';
import type { CrankEvent } from '../device/contract';
import { FROZEN_LOOK_S, frozenHoursAround, frozenRunAround, type TempRow } from '../domain/frozenTemp';

const verdicts = new Map<string, boolean>();

export async function markFrozenTemps(deviceId: string, cranks: CrankEvent[]): Promise<CrankEvent[]> {
  const nowS = Math.floor(Date.now() / 1000);
  const key = (c: CrankEvent) => `${deviceId}:${c.seq}:${c.epochS}`;
  const open = cranks.filter((c) => c.epochS != null && Number.isFinite(c.epochS) && c.tempC != null
    && Number.isFinite(c.tempC) && !verdicts.has(key(c)));
  if (open.length) {
    try {
      const from = Math.min(...open.map((c) => c.epochS!)) - FROZEN_LOOK_S;
      const to = Math.max(...open.map((c) => c.epochS!)) + FROZEN_LOOK_S;
      const rows: TempRow[] = (await DB.listSamples(deviceId, from, to))
        .map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts }));
      const hours = (await DB.listRollups(deviceId, from))
        .filter((h) => h.hour_s <= to)
        .map((h) => ({ hour_s: h.hour_s, temp_avg: h.temp_avg, v_max: h.v_max, n: h.n }));
      for (const c of open) {
        const near = rows.filter((r) => Math.abs(r.epoch_s - c.epochS!) <= FROZEN_LOOK_S);
        const run = near.length
          ? frozenRunAround(near, c.epochS!, c.tempC!)
          : frozenHoursAround(hours, c.epochS!, c.tempC!);
        if (run) verdicts.set(key(c), true);
        else if (c.epochS! + FROZEN_LOOK_S < nowS) verdicts.set(key(c), false);
      }
    } catch { /* no verdict: the crank is graded as before */ }
  }
  return cranks.map((c) => (verdicts.get(key(c)) ? { ...c, tempFrozen: true } : c));
}
