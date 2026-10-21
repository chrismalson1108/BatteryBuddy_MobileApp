/**
 * B4.4 review round 1 (note, C2): "compare its raise set against batch-1 head on a synthetic vehicle that
 * never rests 8 h" as a GRID run through each version's own computeSoh and evaluateAlerts, so a later
 * change to computeSoh's legacy path cannot lose a batch-1 raise unnoticed.
 *
 * The grid (495 scenarios): ten restarts only (restClass 'restart', one a day, 250 A), the battery's 25 °C
 * resistance k x R_new for a rated 600 CCA flooded battery (k = 1.00-2.60 in 0.05 steps), at 25, 40, 15 or
 * 5 °C or mixed 5-45 °C (crank i at 5 + 40 i / 9 °C), rested-voltage 12.40, 12.525 or 12.65 V. Each crank's
 * measured resistance is k x R_new x cdrTempFactor(T), so it is a battery of exactly that health.
 * computeSoh is called as fleetHealth calls it on each checkout: on this branch with `legacyCranks` (the
 * newest 30 records, here the same ten); batch-1's SohInput has no such field and ignores it.
 *
 * ⚠️ THE SAME FILE RUNS ON BATCH-1 HEAD (349b78c): its column is __tests__/fixtures/sohRestartGrid_before.json,
 * produced by copying this file alone into a `git archive` of 349b78c.
 *
 * SYNTHETIC (model-conditional): a regression comparison of two versions' decisions, not evidence.
 */
import { Chemistry, CFlag } from '../src/device/contract';
import { cdrTempFactor, computeSoh, expectedNewResistance } from '../src/domain/estimation';
import { tryModule } from './backtest/adapters';

/* eslint-disable @typescript-eslint/no-explicit-any */
const NOW = 1_800_000_000;
export const GRID_K = Array.from({ length: 33 }, (_, i) => Math.round((1 + 0.05 * i) * 100) / 100);
export const GRID_TEMPS = ['25', '40', '15', '5', 'mixed'] as const;
export const GRID_VREST = [12.4, 12.525, 12.65] as const;

export interface GridCell { key: string; cands: string[] }

export function sohRestartGrid(): GridCell[] {
  const alerts = tryModule('src/domain/alerts') as any;
  const rNew = expectedNewResistance(600, Chemistry.Flooded);
  const out: GridCell[] = [];
  for (const k of GRID_K) {
    for (const tl of GRID_TEMPS) {
      for (const vRest of GRID_VREST) {
        const cranks = Array.from({ length: 10 }, (_, i) => {
          const T = tl === 'mixed' ? 5 + (40 * i) / 9 : Number(tl);
          const r = rNew * k * cdrTempFactor(T);
          return {
            seq: i + 1, uptimeMs: 0, epochS: NOW - (10 - i) * 86400, vRest, vMin: vRest - 250 * r, iPeak: -250, durationMs: 600,
            rInt: r, ccaEst: 0, tempC: T, sampleCount: 0, bucketMs: null, prePoints: 0, vMax: null, iMax: null, iAtVmin: null,
            tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null, flags: CFlag.TEMP_VALID, restClass: 'restart', captureRev: 3,
          };
        }).reverse();
        const soh = computeSoh({ cranks, legacyCranks: cranks, ratedCca: 600, chemistry: Chemistry.Flooded, now: NOW } as any);
        const ctx = { vehicleName: 'V', telemetry: null, socState: null, soh, recentCranks: [], installedAt: null, lastSeenAt: null, now: NOW };
        const cands = alerts.evaluateAlerts(ctx).filter((c: any) => c.kind.startsWith('soh_')).map((c: any) => `${c.kind}:${c.severity}`);
        out.push({ key: `k${k.toFixed(2)}|${tl}|${vRest}`, cands });
      }
    }
  }
  return out;
}
