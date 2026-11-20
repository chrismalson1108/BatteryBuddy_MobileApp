/**
 * The commissioning baseline: "what this battery measured when it was new"
 * (SOH-9, baselineFromCranks), written ONCE by store.ts sync() and never
 * recomputed. B4.6 takes over the B3.3 / B3.2 hand-off (OPEN_WORK.md E4,
 * "the commissioning baseline receives unmarked cranks").
 *
 * ⚠️ IT WAS HANDED UNMARKED CRANKS. baselineFromCranks needs each crank's
 * restClass (only 'rested' starts count) and captureRev (all from one known
 * capture segment). sync() passed cranks only markFrozenTemps had marked, so
 * restClass was undefined and every crank's segment '*': no first-cranks
 * baseline was ever written (strict - the rated-CCA basis stayed). This marks
 * them the way fleetHealth does (markCrankContext with the firmware timeline
 * and every crank of the device), and marks the rested anchors the gate reads
 * the way fleetHealth does too (markFrozenAnchors).
 *
 * ⚠️ AND BECAUSE IT IS WRITTEN ONCE, ONLY DECIDED CRANKS MAY ENTER IT. A crank
 * whose log has not reached the phone is 'unknown' today and may be 'rested'
 * tomorrow; a crank whose temperature markFrozenTemps cannot judge yet is left
 * out by decidedOnly. Either one, if it is EARLIER than the cranks the
 * baseline would take, could later displace one of "the earliest five" - and
 * the baseline taken from later cranks would be kept for good. So the
 * baseline is computed only from the cranks before the earliest undecided
 * one (decidedEarliest); with too few of those it is not written now, and
 * the next sync tries again. Refusing is the safe side: the rated-CCA basis
 * stays until the earliest cranks are decided.
 *
 * Known limit (OPEN_WORK E4, B4.6 hand-offs): "decided" covers the rest class
 * and markFrozenTemps only. An INTERLEAVED annotation the dq runner writes
 * later (end of a cloud pull) can turn a crank already taken here into
 * 'unknown'; the baseline is not revisited. The rested anchors can also LEAVE
 * view before a crank is decided (the newest 50 OCV rows; the log is pruned
 * after 14 days), so an early crank can fall under the charge gate and the
 * once-written baseline move to later cranks. That is fleetHealth's limit too
 * and the strict side for admission; it is recorded, not fixed here.
 */
import * as DB from '../db';
import type { CrankEvent } from '../device/contract';
import { Chemistry } from '../device/contract';
import { baselineFromCranks, qualifiedRestedAnchors, type GradedCrank } from '../domain/estimation';
import { preCrankLogAnchors } from '../lib/crankAnchors';
import { markCrankContext, markFrozenAnchors, markFrozenTemps } from '../lib/tempHealth';
import { deviceTimeline } from './fleetHealth';

/**
 * How many of the battery's cranks the baseline reads: all of them (fleetHealth
 * reads the same 100 000). Reaching it means the history is cut, and the
 * baseline refuses rather than decide "the earliest five" from a partial view.
 */
export const BASELINE_CRANK_READ_LIMIT = 100_000;

/** Order of "earliest": epoch, then seq (baselineFromCranks' own tie-break); an undated crank sorts first. */
const earlier = (a: { epochS: number | null; seq: number }, b: { epochS: number | null; seq: number }) =>
  ((a.epochS ?? -Infinity) - (b.epochS ?? -Infinity)) || (a.seq - b.seq);

/**
 * The cranks strictly before the earliest undecided one, oldest first. A crank
 * is undecided when its rest class is 'unknown' (or missing), or when its seq
 * is in `undecidedSeqs` (markFrozenTemps' decidedOnly left it out). An undated
 * crank cannot be placed, so it is undecided and sorts first: nothing is
 * decided while one is in the set. Pure.
 *
 * ⚠️ E45 (c): AN 'unknown' MARKED restFinal IS DECIDED - not rested, for good
 * (restClass.restUnknownIsFinal: a clear REST_8H bit forbids 'rested' whatever
 * arrives later). It stays in the list, so baselineFromCranks drops it as it
 * drops every start that is not rested, and it no longer cuts the list: on
 * 1c8f5733cfae #49 (bit clear, log rested) blocked every later start of the new
 * battery for ever.
 */
export function decidedEarliest<T extends { seq: number; epochS: number | null; restClass?: string; restFinal?: boolean }>(
  cranks: readonly T[], undecidedSeqs: ReadonlySet<number> = new Set(),
): T[] {
  const sorted = [...cranks].sort(earlier);
  const cut = sorted.findIndex((c) => c.epochS == null || !Number.isFinite(c.epochS)
    || c.restClass == null || (c.restClass === 'unknown' && c.restFinal !== true) || undecidedSeqs.has(c.seq));
  return cut < 0 ? sorted : sorted.slice(0, cut);
}

/**
 * The first-cranks baseline for a battery, or null when it cannot be decided
 * yet. `startEpoch` is the battery's attribution boundary (cranks before it
 * are not this battery's). Reads the database; writes nothing but what
 * markCrankContext persists (its TEMP_INVALID refusals).
 */
export async function commissioningBaseline(
  deviceId: string, battery: { id: string; chemistry: Chemistry }, startEpoch: number | null,
  nowS = Math.floor(Date.now() / 1000),
): Promise<number | null> {
  const inBattery = (c: { epochS: number | null }) => startEpoch == null || (c.epochS != null && c.epochS >= startEpoch);
  // ⚠️ listCranksForBattery, NOT listCranks (see the call site in store.ts).
  // ⚠️ EVERY crank of the battery, as fleetHealth reads them. The read is
  // newest first with undated rows last, so a bounded read (it was 200) drops
  // the EARLIEST and the undated cranks first - exactly the ones that decide
  // "the earliest five" or block them - and past the limit the baseline was
  // taken from later cranks and kept for good. A read that reaches the limit
  // is a truncated history, so nothing is decided from it.
  const all = await DB.listCranksForBattery(deviceId, battery.id, BASELINE_CRANK_READ_LIMIT);
  if (all.length >= BASELINE_CRANK_READ_LIMIT) return null;
  const raw: CrankEvent[] = all.filter(inBattery);
  if (!raw.length) return null;
  const frozen = await markFrozenTemps(deviceId, raw, { decidedOnly: true });
  const kept = new Set(frozen.map((c) => c.seq));
  const undecided = new Set(raw.filter((c) => !kept.has(c.seq)).map((c) => c.seq));
  const timeline = await deviceTimeline(deviceId, nowS);
  const deviceCranks = (await DB.listCranks(deviceId, 100_000)).map((c) => ({ seq: c.seq, epochS: c.epochS }));
  const marked: GradedCrank[] = await markCrankContext(deviceId, frozen, { timeline, deviceCranks });
  // The undecided ones go back in as 'unknown', so they cut the list where they sit.
  const decided = decidedEarliest([...marked, ...raw.filter((c) => undecided.has(c.seq))], undecided);
  if (!decided.length) return null;
  // R3: the same loaded-vRest gate fix as refreshFleet/provisionalSoh - a new
  // battery's own first cranks should not be excluded from its baseline by a
  // morning key-on reading that undersells the charge.
  // SOH-5, as fleetHealth marks its crank anchors: each anchor carries the
  // B1.6 temperature verdict (markFrozenAnchors: the log and the annotations),
  // so one read at a stuck temperature is not converted at it. (C3's
  // min(atOwn, atCrank) already kept this from being looser than the gate on
  // the crank's own temperature; this refuses the frozen conversion outright.)
  const storedOcv = qualifiedRestedAnchors(await DB.listOcv(deviceId, 0, 50), startEpoch);
  const baselineOcv = await markFrozenAnchors(deviceId, [...storedOcv,
    ...await preCrankLogAnchors(deviceId, [...frozen].reverse(), battery.chemistry, storedOcv)]);
  return baselineFromCranks(decided, battery.chemistry, 3, 5, baselineOcv);
}
