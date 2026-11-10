/**
 * Which stored crank a record from a board (or from the mirror) IS, and the key
 * a different start with a reused number is stored under.
 *
 * ⚠️ A BOARD'S seq IS NOT A LIFETIME IDENTITY. It restarts at 1 whenever the
 * crank store is formatted - a USB flash that moves or reformats LittleFS, a
 * factory wipe - while the device id (MAC-derived) stays the same. crank_events
 * is keyed (device_id, seq) and written INSERT OR IGNORE, so every start the
 * board recorded under a number the phone already held was dropped without a
 * word. Measured on 1c8f5733cfae, 2026-11-05..07: the board was USB-flashed,
 * renumbered from #1, and its new #1-#11 (about eight drives) never reached the
 * phone or the cloud because the phone already held the old #1-#11.
 *
 * THE RULE (sameCrank): a record is the crank already held under the same
 * board seq when
 *   (a) both start times are known and differ by at most SAME_CRANK_TOLERANCE_S, or
 *   (b) both carry the same non-zero uptime_ms (the board's millis() at capture).
 * It is a DIFFERENT start when its time is known on both sides and differs by
 * more than the tolerance and (b) does not hold, or when either time is unknown
 * and both uptimes are known and differ. Anything else cannot be told apart and
 * is treated as the held crank (the behaviour before this file), but counted,
 * never silent.
 *
 * WHY THE TOLERANCE IS SMALL, AND WHY (b) EXISTS. The firmware stamps epoch_s
 * ONCE, at capture (CrankRecord.h CrankMeta.epoch_s: "STAMPED AT CAPTURE ...
 * deliberately NOT back-dated from a later sync"), stores it on flash and sends
 * the same u32 on every listing; the cloud keeps it as bigint. So a genuine
 * re-listing differs by 0 s, whether the board's clock was synced, stale or
 * running on its restored floor when it stamped. The 120 s allowance is margin
 * for a re-stamp the app has never seen, not for normal operation. The one
 * real re-stamp in this project's history was firmware that filled the field
 * with the clock AT TRANSFER TIME (before CrankMeta.epoch_s existed), which
 * moves the epoch by hours or days on every listing - no tolerance covers that,
 * so (b) does: uptime_ms was captured with the crank and never re-stamped. Two
 * DIFFERENT starts would need the same board seq inside 120 s (a reflash with a
 * format and N starts in two minutes) or the same millisecond of uptime.
 *
 * THE KEY (rekeyedSeq): a different start whose board seq is already taken is
 * stored under
 *     seq = -(epoch_s * 1 000 000 + boardSeq)
 * - deterministic: every phone derives it from the record's own two fields, so
 *   two phones syncing the same board produce the same key and the mirror's
 *   upsert on (owner_id, device_id, seq) keeps one row;
 * - never a real seq: real seqs are >= 0, these are < 0;
 * - one per start: two re-keyed starts collide only with the same epoch second
 *   AND the same board seq, which by (a) is the same crank - however many times
 *   the board has been renumbered;
 * - reversible: boardSeqOf() recovers the number the BOARD knows it by, which
 *   is what a waveform request has to send;
 * - fits: SQLite INTEGER and the mirror's bigint are 64-bit, and with a u32
 *   epoch and boardSeq < 1e6 the magnitude stays under 2^53, so JS numbers and
 *   PostgREST's JSON carry it exactly. No schema change.
 * - inert to the watermark: MAX(seq) never sees a negative key, so a re-keyed
 *   crank can never raise "newer than seq N".
 */

/**
 * Pass as `sinceSeq` to DB.listCranksForSyncSince to read EVERY crank, re-keyed
 * ones included - they sort first, before seq 0. A reader that starts at -1 or
 * 0 skips every re-keyed start.
 */
export const ALL_CRANKS_SINCE = -Number.MAX_SAFE_INTEGER;

/** Seconds two stamps of the same crank may differ by. See the header. */
export const SAME_CRANK_TOLERANCE_S = 120;

/** boardSeq must be below this to be re-keyed (it is the low six decimal digits of the key). */
export const REKEY_SEQ_SPAN = 1_000_000;

/** The smallest epoch a re-key accepts (2001-09-09): a stamp below it is not a wall-clock time. */
const MIN_EPOCH_S = 1_000_000_000;
/** u32: the wire's epoch field. Keeps |key| under Number.MAX_SAFE_INTEGER. */
const MAX_EPOCH_S = 0xffffffff;

/** The fields the rule reads. CrankEvent and a crank_events row (seq/epochS/uptimeMs) both fit. */
export interface CrankIdentity {
  seq: number;
  epochS: number | null | undefined;
  uptimeMs?: number | null;
}

/** A stored key that is not the board's own number. */
export const isRekeyed = (key: number): boolean => key < 0;

/** The number the BOARD knows this crank by: the key itself, or the one encoded in a re-key. */
export function boardSeqOf(key: number): number {
  return key >= 0 ? key : (-key) % REKEY_SEQ_SPAN;
}

/** The start time encoded in a re-keyed key, or null for a plain one. */
export function rekeyEpochOf(key: number): number | null {
  return key >= 0 ? null : Math.floor(-key / REKEY_SEQ_SPAN);
}

/**
 * The key a different start with an already-taken board seq is stored under,
 * or null when it cannot have one (no usable start time, or a board seq too
 * large to encode) - the caller reports that rather than dropping it silently.
 */
export function rekeyedSeq(epochS: number | null | undefined, boardSeq: number): number | null {
  if (epochS == null || !Number.isInteger(epochS) || epochS < MIN_EPOCH_S || epochS > MAX_EPOCH_S) return null;
  if (!Number.isInteger(boardSeq) || boardSeq < 0 || boardSeq >= REKEY_SEQ_SPAN) return null;
  return -(epochS * REKEY_SEQ_SPAN + boardSeq);
}

export type Sameness = 'same' | 'different' | 'unknown';

const knownEpoch = (e: number | null | undefined): e is number => e != null && e > 0;
const knownUptime = (u: number | null | undefined): u is number => u != null && u > 0;

/** Whether two records with the same board seq are one crank. The header gives the rule and why. */
export function sameCrank(a: CrankIdentity, b: CrankIdentity): Sameness {
  if (knownUptime(a.uptimeMs) && knownUptime(b.uptimeMs) && a.uptimeMs === b.uptimeMs) return 'same';
  if (knownEpoch(a.epochS) && knownEpoch(b.epochS)) {
    return Math.abs(a.epochS - b.epochS) <= SAME_CRANK_TOLERANCE_S ? 'same' : 'different';
  }
  if (knownUptime(a.uptimeMs) && knownUptime(b.uptimeMs)) return 'different';
  return 'unknown';
}

export type Placement =
  /** Already held under `key`: nothing is written. `unverified` = the rule could not tell (counted, not silent). */
  | { action: 'held'; key: number; unverified: boolean }
  /** A crank the phone does not hold: insert it under `key`. */
  | { action: 'insert'; key: number; rekeyed: boolean }
  /** A different start that cannot be given a key (no start time). Reported, never written. */
  | { action: 'unplaceable'; boardSeq: number; reason: string };

/**
 * Where an incoming record goes, given every crank the phone holds under the
 * same board seq (plain or re-keyed). Pure: the repository supplies `held`.
 *
 * `incoming.seq` is the key it arrived with: the board's own seq for a board
 * record, or the mirror's key for a cloud row (which may already be a re-key -
 * then it is kept, so every phone agrees on it).
 */
export function placeCrank(incoming: CrankIdentity, held: readonly CrankIdentity[]): Placement {
  const boardSeq = boardSeqOf(incoming.seq);
  let unverified: number | null = null;
  for (const h of held) {
    if (boardSeqOf(h.seq) !== boardSeq) continue;
    const s = sameCrank(h, incoming);
    if (s === 'same') return { action: 'held', key: h.seq, unverified: false };
    if (s === 'unknown' && unverified == null) unverified = h.seq;
  }
  if (unverified != null) return { action: 'held', key: unverified, unverified: true };
  // A different start. A mirror re-key keeps its key; a plain number goes to
  // its own slot when that is free, else to its re-key.
  if (isRekeyed(incoming.seq)) return { action: 'insert', key: incoming.seq, rekeyed: true };
  if (!held.some((h) => h.seq === incoming.seq)) return { action: 'insert', key: incoming.seq, rekeyed: false };
  const key = rekeyedSeq(incoming.epochS, boardSeq);
  return key == null
    ? { action: 'unplaceable', boardSeq, reason: 'its number is already used by an earlier start and it has no time to tell them apart by' }
    : { action: 'insert', key, rekeyed: true };
}

/**
 * For every board seq the phone holds, the key of the crank the BOARD currently
 * means by that number: the newest start among the cranks sharing it. A re-key
 * with a known time beats a plain row with none (it was stored because the
 * plain slot was already taken, so it is the later record). Used to decide
 * whose trace a waveform request for that board seq returns.
 */
export function currentKeyByBoardSeq(rows: readonly CrankIdentity[]): Map<number, number> {
  const best = new Map<number, CrankIdentity>();
  for (const r of rows) {
    const bs = boardSeqOf(r.seq);
    const b = best.get(bs);
    if (!b || newer(r, b)) best.set(bs, r);
  }
  return new Map([...best].map(([bs, r]) => [bs, r.seq]));
}

function newer(a: CrankIdentity, b: CrankIdentity): boolean {
  const ea = knownEpoch(a.epochS) ? a.epochS : null;
  const eb = knownEpoch(b.epochS) ? b.epochS : null;
  if (ea != null && eb != null && ea !== eb) return ea > eb;
  if (ea != null && eb == null) return isRekeyed(a.seq) || !isRekeyed(b.seq);
  if (ea == null && eb != null) return isRekeyed(a.seq) && !isRekeyed(b.seq);
  // Same time or none: a re-key is the later-discovered record; else the more negative (later) re-key.
  if (isRekeyed(a.seq) !== isRekeyed(b.seq)) return isRekeyed(a.seq);
  return a.seq < b.seq;
}

const whenText = (e: number) =>
  new Date(e * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * How a crank is named on screen. A board's own number means something
 * ("#12"); a re-key's number is meaningless, so it is named by when it
 * happened ("Nov 5, 10:16 PM").
 */
export function crankLabel(c: { seq: number; epochS?: number | null }): string {
  if (!isRekeyed(c.seq)) return `#${c.seq}`;
  const e = knownEpoch(c.epochS) ? c.epochS : rekeyEpochOf(c.seq);
  return e != null ? whenText(e) : `#${boardSeqOf(c.seq)}`;
}

/** The bare name after a noun ("Crank 12", "Start 12"): the number as before, or a re-key's date. */
export function crankName(c: { seq: number; epochS?: number | null }): string {
  return isRekeyed(c.seq) ? crankLabel(c) : String(c.seq);
}

/** A crank named in a sentence: "crank #12", or "the crank of Nov 5, 10:16 PM" for a re-key. */
export function crankRef(c: { seq: number; epochS?: number | null }, noun = 'crank'): string {
  return isRekeyed(c.seq) ? `the ${noun} of ${crankLabel(c)}` : `${noun} #${c.seq}`;
}

/**
 * The line under a crank's heading that says which record it is: "Event #12",
 * or, for a re-key, the number the board gave it and why it is not the key.
 */
export function crankIdentityText(c: { seq: number }): string {
  return isRekeyed(c.seq)
    ? `Board #${boardSeqOf(c.seq)} after the monitor restarted its numbering`
    : `Event #${c.seq}`;
}

/** A file-name-safe stem for a crank: `12`, or `renumbered-<boardSeq>-<epoch>`. */
export function crankFileStem(seq: number): string {
  return isRekeyed(seq) ? `renumbered-${boardSeqOf(seq)}-${rekeyEpochOf(seq)}` : String(seq);
}
