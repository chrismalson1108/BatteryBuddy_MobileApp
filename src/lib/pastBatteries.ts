/**
 * A vehicle's EARLIER batteries, read for the charts and screens that show its whole history (OPEN_WORK E45 A3):
 * the vehicle screen's charge, health and resistance charts, the start history, and a start opened from it.
 *
 * Each earlier battery is read ON ITS OWN and CUT TO ITS SPAN (history.batterySpans):
 *  - this board's starts strictly by battery (DB.listCranksForBattery - never another battery's NULL ones), marked as
 *    the current battery's are (frozen temperature, data quality, rest class, capture revision), and dropped when
 *    timed outside the battery's span (a start stamped with one battery but made on another: 1c8f5733cfae #36/#37);
 *  - every merged board's starts and anchors that fall in the span (fleetHealth.earlierBoardsMarked, by time);
 *  - this board's rested anchors (stored readings and the pre-crank log readings, historyAnchors) in the span - they
 *    grade the battery's starts (the charge gate) and are its resting-reading dots.
 * ⚠️ CUT HERE, ONCE (review S4): handing each battery every merged start uncut counted the same start in every
 * battery's left-out and frozen-gap captions.
 *
 * Returns null for a vehicle with one battery, and when the spans do not end on the battery the caller shows as
 * current (a row order the spans cannot place): the screens then show the current battery alone, as before. Throws
 * on a failed read; the caller says the earlier batteries could not be read.
 *
 * Each battery is read once per what it was read from (its rows, the board's evidence, the merged boards).
 */
import * as DB from '../db';
import { Chemistry } from '../device/contract';
import { batterySpans, inSpan, type BatterySpan } from '../domain/history';
import { learnedReference, type GradedCrank, type LearnedReference, type RestedAnchor } from '../domain/sohEstimation';
import { deviceTimeline, earlierBoardsMarked } from '../state/fleetHealth';
import { historyAnchors } from './crankAnchors';
import { markCrankContext, markFrozenAnchors, markFrozenTemps } from './tempHealth';

const CRANK_LIMIT = 100_000;

export interface PastBattery {
  battery: DB.BatteryRow;
  span: BatterySpan;
  /** Its starts, every board's, marked, inside its span. */
  cranks: GradedCrank[];
  /** The anchors its starts are graded with: this board's and every merged board's, inside its span. */
  anchors: RestedAnchor[];
  /** This board's resting readings inside its span: the charge chart's dots. */
  dots: RestedAnchor[];
  /** Every start of the board and the merged boards, any battery (a re-crank test needs the board's whole record). */
  deviceCranks: { seq: number; epochS: number | null }[];
  /**
   * E45 B1: the new-battery reference this battery learned from its own first starts after its own swap
   * (sohEstimation.learnedReference), with exactly fleetHealth's arguments for the battery it is graded as: its marked
   * starts (this board's and the merged boards'), its install date, the predecessor's recorded removal as replacedAtS
   * (fleetHealth's attributionStart while it was current), its anchors, and every start of the boards. null for a
   * vehicle's first battery (no predecessor: nothing is learned) or one that does not qualify.
   */
  learned: LearnedReference | null;
}

export interface BatteryHistoryRead {
  rows: DB.BatteryRow[];
  spans: BatterySpan[];
  past: PastBattery[];
}

const cache = new Map<string, PastBattery>();

/** Forget what was read (a test's fresh database). */
export function forgetPastBatteries(): void { cache.clear(); }

/** The spans, when the vehicle has more than one battery and they end on `currentBatteryId` as the current one; else null. */
export async function batterySpansFor(vehicleId: string, currentBatteryId: string): Promise<{ rows: DB.BatteryRow[]; spans: BatterySpan[] } | null> {
  const rows = await DB.batteryHistory(vehicleId);
  if (rows.length < 2) return null;
  const spans = batterySpans(rows);
  const last = spans[spans.length - 1];
  // ⚠️ THE LAST SPAN MUST BE THE BATTERY SHOWN AS CURRENT, AND CURRENT (review S2): otherwise the current battery's
  // points would sit in another battery's span, and the marker and labels would name the wrong battery.
  if (!last || last.batteryId !== currentBatteryId || !last.current) return null;
  return { rows, spans };
}

export async function loadPastBatteries(a: {
  vehicleId: string; deviceId: string; currentBatteryId: string; earlierBoards: readonly DB.EarlierBoard[];
  /** Only this battery (a start opened from the history); absent: every earlier battery. */
  onlyBatteryId?: string;
}): Promise<BatteryHistoryRead | null> {
  const placed = await batterySpansFor(a.vehicleId, a.currentBatteryId);
  if (!placed) return null;
  const { rows, spans } = placed;
  const boards = a.earlierBoards.filter((b) => b.deviceId !== a.deviceId);
  const anns = await DB.listAnnotations(a.deviceId);
  const boardKey = [
    a.deviceId, await DB.boardEvidenceStamp(a.deviceId), anns.length, anns.reduce((m, x) => Math.max(m, x.updated_at ?? 0), 0),
    boards.map((b) => `${b.deviceId}@${b.untilS}@${b.lastCrankS}@${b.batteryIds.join(',')}`).join('|'),
  ].join('#');
  const allDevice = await DB.listCranks(a.deviceId, CRANK_LIMIT);
  let merged: Awaited<ReturnType<typeof earlierBoardsMarked>> | null = null;
  let timeline: Awaited<ReturnType<typeof deviceTimeline>> | null = null;
  const past: PastBattery[] = [];
  for (const [idx, span] of spans.entries()) {
    if (span.batteryId === a.currentBatteryId) continue;
    if (a.onlyBatteryId && span.batteryId !== a.onlyBatteryId) continue;
    const battery = rows.find((r) => r.id === span.batteryId)!;
    // The predecessor's recorded removal: what DB.attributionStart returned for this battery while it was current.
    const replacedAtS = idx > 0 ? spans[idx - 1].removedAt : null;
    const key = [boardKey, allDevice.length, battery.id, span.fromS, span.toS, battery.chemistry, battery.updated_at, replacedAtS].join('#');
    const hit = cache.get(key);
    if (hit) { past.push({ ...hit, battery, span }); continue; }
    merged ??= boards.length ? await earlierBoardsMarked(boards, null) : { cranks: [], anchors: [], boundaries: [], setups: [] };
    timeline ??= await deviceTimeline(a.deviceId, Math.floor(Date.now() / 1000));
    const chem = (battery.chemistry ?? Chemistry.Flooded) as Chemistry;
    const own = (await markFrozenTemps(a.deviceId, await DB.listCranksForBattery(a.deviceId, battery.id, CRANK_LIMIT)))
      .filter((c) => inSpan(c.epochS, span));
    const deviceCranks = allDevice.map((c) => ({ seq: c.seq, epochS: c.epochS }));
    const marked = await markCrankContext(a.deviceId, own, { timeline, deviceCranks });
    const dots = (await markFrozenAnchors(a.deviceId, await historyAnchors(a.deviceId, own, chem, null))).filter((x) => inSpan(x.epochS, span));
    const cranks = [...marked, ...merged.cranks.filter((c) => inSpan(c.epochS, span))];
    const anchors = [...dots, ...merged.anchors.filter((x) => inSpan(x.epochS, span))];
    const boardCranks = [...deviceCranks, ...merged.cranks.map((c) => ({ seq: c.seq, epochS: c.epochS }))];
    const learned = learnedReference({
      cranks, chemistry: chem, installedAt: battery.installed_at, replacedAtS, anchors, deviceCranks: boardCranks,
    });
    const one: PastBattery = { battery, span, cranks, anchors, dots, deviceCranks: boardCranks, learned };
    cache.set(key, one);
    past.push(one);
  }
  return { rows, spans, past };
}
