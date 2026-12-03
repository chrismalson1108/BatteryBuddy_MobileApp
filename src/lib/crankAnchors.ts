/**
 * Rested-voltage anchors for the SOC gate, from the board's log (R3) and the
 * stored readings - shared by the store's headline (refreshFleet) and the
 * vehicle screen's health and charge history (history.ts). Moved out of
 * store.ts unchanged except for the `max` parameter, the miss cache for
 * cranks older than the log, and historyAnchors. B3.3: the gate is asked with
 * restedAnchorBefore (the whole anchor, SOH-5), and a log anchor carries its
 * rest clock and temperature verdict.
 */
import * as DB from '../db';
import type { Chemistry, CrankEvent } from '../device/contract';
import { CFlag } from '../device/contract';
import {
  measurementRefusal, qualifiedRestedAnchors, restedAnchorBefore, withStartGaps, type GradedCrank, type RestedAnchor,
} from '../domain/estimation';
import { buildRests, preCrankRestReading } from '../domain/restReadings';

/** At most this many cranks are examined per call; only refused ones cost a log read. */
export const PRE_CRANK_ANCHOR_MAX_CRANKS = 40;

/**
 * A crank's pre-crank reading never changes once found, so it is read from
 * the log once per crank, not on every fleet refresh. A miss is not cached:
 * the log for a crank can arrive after the crank itself.
 */
const preCrankAnchorCache = new Map<string, RestedAnchor>();

/**
 * R3, the log half (field data 2026-10-06): for each crank the SOC gate would
 * refuse on its own key-on v_rest - and no stored anchor already lifts - the
 * settled reading of the rest it ended, from the board's log
 * (restReadings.preCrankRestReading). Only those cranks cost a read, of the
 * 26 h before each; the rest of the gate is untouched.
 *
 * E34: a LOADED start the gate refuses for want of a rested anchor
 * ('loaded-no-anchor') is read the same way - its own v_rest is a loaded
 * voltage, so the rest it ended is the only charge it can have. Whether a
 * REST_UNCERTAIN crank is a loaded start depends on the board's previous
 * crank, so a crank that does not carry that mark is marked here from every
 * crank of the board (one read, only when such a crank is examined).
 */
export async function preCrankLogAnchors(
  deviceId: string, cranks: (CrankEvent | GradedCrank)[], chem: Chemistry, have: RestedAnchor[],
  max = PRE_CRANK_ANCHOR_MAX_CRANKS,
): Promise<RestedAnchor[]> {
  const out: RestedAnchor[] = [];
  // A crank older than the log the phone keeps (rollupAndPrune, 14 days, plus
  // the 26 h read before it) can never gain a log anchor: remember the miss.
  // (E46: the log is now SAMPLE_RETENTION_S, 30 days. This floor only decides which MISSES are remembered - a
  // crank whose log is held and gave no anchor gives none on a re-read - so it stays as the backtest mirrors it;
  // forgetPreCrankAnchorsFrom drops a remembered miss when a pull grows the log backwards.)
  const logFloorS = Math.floor(Date.now() / 1000) - (14 * 86400 + 26 * 3600);
  let deviceCranks: { seq: number; epochS: number | null }[] | null = null;
  for (const raw of cranks.slice(0, max)) {
    if (raw.epochS == null || !Number.isFinite(raw.epochS)) continue;
    const key = `${deviceId}:${raw.seq}:${raw.epochS}`;
    const hit = preCrankAnchorCache.get(key);
    if (hit) { out.push(hit); continue; }
    if (preCrankAnchorGone.has(key)) continue;
    // Placed in time (checked above), so its epoch is a number from here on.
    let c = raw as GradedCrank & { epochS: number };
    if ((c.flags & CFlag.REST_UNCERTAIN) && c.prevStartGapS === undefined) {
      // A failed read leaves the gap undetermined: the crank is then not a loaded start (strict).
      try { deviceCranks ??= (await DB.listCranks(deviceId, 100_000)).map((d) => ({ seq: d.seq, epochS: d.epochS })); } catch { deviceCranks = []; }
      if (deviceCranks.length) c = withStartGaps([c], deviceCranks)[0];
    }
    const why = measurementRefusal(c, chem, restedAnchorBefore(have, c.epochS))?.reason;
    if (why !== 'below-soc-gate' && why !== 'loaded-no-anchor') continue;
    try {
      const log = await DB.listSamples(deviceId, c.epochS - 26 * 3600, c.epochS - 1);
      const r = preCrankRestReading(buildRests({ log, board: [], stored: [], reads: [] }), c.epochS);
      if (r) {
        // SOH-5: the gate converts the reading at its own temperature, less the
        // settling bound at its rest clock. preCrankRestReading sends a
        // temperature that is not a measurement as null (B1.6): tempValid false.
        const a: RestedAnchor = {
          epochS: r.atS, volts: r.volts, tempValid: r.tempC != null,
          ...(r.tempC != null ? { tempC: r.tempC } : {}), ...(r.restedS != null ? { restedS: r.restedS, clockS: r.restedS } : {}),
        };
        preCrankAnchorCache.set(key, a);
        out.push(a);
      } else if (c.epochS < logFloorS) {
        preCrankAnchorGone.add(key);
      }
    } catch { /* no anchor: the crank's own v_rest decides, as before */ }
  }
  return out;
}

/** Cranks whose log is older than the phone keeps and gave no anchor: never read again. */
const preCrankAnchorGone = new Set<string>();

/**
 * ⚠️ E46: FORGET WHAT WAS FOUND IN A LOG THAT HAS SINCE GROWN BACKWARDS. Both sets above are kept for the session on
 * the assumption that a crank's 26 hours of log only ever shrink (the prune). A pull can now add rows below what
 * this device held - the one-time read of the 30-day window, or a fresh install's restore racing a screen - and an
 * anchor read from the shorter log would be kept for the session: on 2026-12-02's rows that moved Luke's health
 * chart on a device that drew the screen before its first sync. Called by the pull with the oldest epoch it
 * brought: every kept answer for a crank whose look-back window reaches that far is dropped and read again.
 */
export function forgetPreCrankAnchorsFrom(deviceId: string, fromEpochS: number): void {
  const drop = (key: string) => {
    const [dev, , epoch] = key.split(':');
    return dev === deviceId && Number(epoch) > fromEpochS;
  };
  for (const k of [...preCrankAnchorCache.keys()]) if (drop(k)) preCrankAnchorCache.delete(k);
  for (const k of [...preCrankAnchorGone]) if (drop(k)) preCrankAnchorGone.delete(k);
}

/**
 * The rested-voltage anchors for a battery's WHOLE crank history - for the
 * vehicle screen's health and charge history (history.ts).
 *
 * ⚠️ NOT summary.crankAnchors. Those cover the newest 50 OCV rows and the
 * newest PRE_CRANK_ANCHOR_MAX_CRANKS cranks, which is all the headline needs;
 * graded with them, an older crank admitted at the time through its pre-crank
 * reading (Lukesmobile #21/#29/#35) is re-graded on its key-on v_rest and
 * refused, its point vanishes and every later median shifts. A crank older
 * than the 14 days of log on the phone keeps a log anchor only if this session
 * found it while the log was still there (preCrankAnchorCache); otherwise it
 * is graded on the stored readings alone - the one way a history point can
 * differ from what the headline said at the time.
 */
export async function historyAnchors(
  deviceId: string, cranks: CrankEvent[], chem: Chemistry, batteryStartS: number | null,
): Promise<RestedAnchor[]> {
  const stored = qualifiedRestedAnchors(await DB.listOcv(deviceId, 0, 100_000), batteryStartS);
  return [...stored, ...await preCrankLogAnchors(deviceId, cranks, chem, stored, Infinity)];
}
