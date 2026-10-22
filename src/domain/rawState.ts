/**
 * Is this RawState frame a board that has not loaded its own state yet?
 *
 * ⚠️ A VALID, CRC-CORRECT FRAME OF ZEROS IS NOT A MEASUREMENT. Board
 * 441d644f733a resets, the phone reconnects within a minute and syncs before
 * the estimator block has run, and the RawState characteristic serves the
 * default-constructed live::RawState: reboots 0, nothing saved, every
 * accumulator 0. The app stored eleven of those in twenty minutes as readings
 * (W1-084), so estimator_state's reboot counter read 15 -> 21 -> 0 x11 -> 348
 * and the trip accumulators "discharged and recharged" eleven times while the
 * car sat still. Refusing the row is the honest direction; the firmware's own
 * fix (validity flags in byte 2, X-04) arrives with 0.28 and this covers every
 * board before it.
 *
 * ⚠️ WHY reboots === 0 IS THE ANCHOR. SocStore::begin() increments and
 * persists the boot counter before loop() first publishes (firmware
 * src/SocStore.cpp, main.cpp), so on every firmware that has a counter at all
 * a published reboots of 0 can only be the struct initialiser. The remaining
 * conjuncts keep a hypothetical pre-SocStore board - no counter, but live
 * trip or park accumulators - admissible: a frame with reboots 0 and a
 * non-zero trip integral is a board that has been measuring.
 *
 * Pure, so the rule is a truth table in __tests__/rawStateAdmission.test.ts.
 */
import {
  ANCHOR_AGE,
  ANCHOR_BYTE,
  RAW_FLAG_034_PACKED,
  RawFlag,
  type AnchorKind,
  type RawEstimatorState,
} from '../device/contract';
import { firmwareAtLeast } from './resetReason';

export function isUnpopulatedRawState(r: RawEstimatorState): boolean {
  return r.reboots === 0
    && (r.stateSavedAt ?? 0) === 0
    && (r.tripChgAs ?? 0) === 0
    && (r.tripDsgAs ?? 0) === 0
    && (r.parkSeconds ?? 0) === 0;
}

/* ======================================================================== *
 * Which wire bits a firmware version reports (B1.4, allocation 4.1).
 *
 * ⚠️ A BIT THE FIRMWARE DOES NOT REPORT IS null, NEVER false OR 0. A clear
 * OCV_UNANCHORED bit from a 0.33 board is not "the reading anchored" - 0.33
 * has no such bit. This follows the TEMP_STUCK pattern (contract.ts) and is
 * the one table consumers ask instead of comparing version strings.
 * ======================================================================== */

/**
 * The first firmware that packs every field allocated in section 4.1.
 *
 * ⚠️ THIS MEANS THE RELEASED 0.34.0, NOT EVERY BUILD THAT SAYS 0.34.0. B1.8
 * sets Version.h to 0.34.0 in batch 1, but RawState byte 2 bit 5
 * (OCV_UNANCHORED) arrives only with B2.6 and bit 6 (CURRENT_REFUSED) only
 * with B4.7, so an interim feat/accuracy-0.34 build reports "0.34.0" with
 * both bits clear. Reading them as false would say "never refused" for a
 * board that cannot say, so the gate is in code, not only in this comment:
 * rawStateMeaning reports each bit as null ("read it version-free": set =
 * true, clear = null) until contract.ts RAW_FLAG_034_PACKED says the
 * firmware packs it. Every other 0.34 field is self-describing on an interim
 * board (anchor age code 0, CAPTURE_REV 0, a clear ITC_REPORTED all read
 * null), and byte 1 of such a board is 0x00 / 0x01, where the bit-0 and
 * byte !== 0 rules agree. So passing a firmware version is safe on every
 * build that says 0.34.0.
 */
export const ACCURACY_FIELDS_FIRMWARE = '0.34.0';

/**
 * firmware >= min, through the one strict parser (resetReason.firmwareAtLeast:
 * exactly major.minor.patch, an optional leading v, nothing after). An
 * unparseable string such as '0.34.0-dev' is not known, so nothing is reported.
 */
const atLeast = (firmware: string | null | undefined, min: string) => firmwareAtLeast(firmware, min) === true;

export interface RawStateMeaning {
  /** The firmware string parsed. false means nothing below is reported. */
  known: boolean;
  /**
   * How `anchored` is read from RawState byte 1: 'bit0' on 0.34.0+ (C8 - the
   * board sends 0x00 exactly when unanchored, and bits 1-7 carry kind and age),
   * 'nonzero' (byte !== 0) on older or unknown firmware, which writes a bool.
   */
  anchoredRule: 'bit0' | 'nonzero';
  /** RawState byte 1 bits 1-7: anchor kind and age code (B2.6). */
  anchorByte: boolean;
  /**
   * RawState byte 2 bit 5 (B2.6). true: a clear bit is false. false: the
   * firmware is known not to report it (a set bit is not evidence, null).
   * null: 0.34.0+ but RAW_FLAG_034_PACKED says the bit is not packed yet, so
   * it is read version-free (set = true, clear = null).
   */
  ocvUnanchored: boolean | null;
  /** RawState byte 2 bit 6 (B4.7). Same three states as ocvUnanchored. */
  currentRefused: boolean | null;
  /** RawState byte 2 bit 3, firmware 0.31.0+. */
  rinJump: boolean;
  /** RawState byte 2 bit 4, firmware 0.33.0+. */
  tempStuck: boolean;
  /**
   * Crank flags bit 7 (REST_8H), bits 8-11 (CAPTURE_REV), bits 12-15
   * (LOST_LOG2), B4.7. On a record these are also self-describing: a non-zero
   * CAPTURE_REV is only ever stamped by firmware that reports all three.
   */
  crankStamps: boolean;
  /**
   * Config bytes 36-37 (itc) and byte 28 bits 3-5 (B3.6). Also self-describing
   * on the frame: decodeConfig reads them only under byte 30 ITC_REPORTED.
   */
  configCalProvenance: boolean;
}

export function rawStateMeaning(firmware: string | null | undefined): RawStateMeaning {
  const acc = atLeast(firmware, ACCURACY_FIELDS_FIRMWARE);
  return {
    known: firmwareAtLeast(firmware, '0.0.0') !== null,
    anchoredRule: acc ? 'bit0' : 'nonzero',
    anchorByte: acc,
    ocvUnanchored: acc ? (RAW_FLAG_034_PACKED.OCV_UNANCHORED ? true : null) : false,
    currentRefused: acc ? (RAW_FLAG_034_PACKED.CURRENT_REFUSED ? true : null) : false,
    rinJump: atLeast(firmware, '0.31.0'),
    tempStuck: atLeast(firmware, '0.33.0'),
    crankStamps: acc,
    configCalProvenance: acc,
  };
}

/** The meaning for a parseable firmware; null (read self-describingly) for a missing or unparseable one. */
function knownMeaning(firmware: string | null | undefined): RawStateMeaning | null {
  const m = rawStateMeaning(firmware);
  return m.known ? m : null;
}

/* --------------------------- the anchor age code ------------------------- */

const H = 3600;

/**
 * The upper bound, in seconds, that an age code stands for: code 0 (not
 * reported) and code 63 (155 h or more, or unknown) are null. Codes outside
 * 0-63 are not a code and are null too.
 */
export function anchorAgeMaxS(code: number): number | null {
  if (!Number.isInteger(code) || code <= ANCHOR_AGE.NOT_REPORTED || code >= ANCHOR_AGE.UNKNOWN) return null;
  if (code <= ANCHOR_AGE.LAST_HOURLY) return code * H;
  return (ANCHOR_AGE.LAST_HOURLY + 4 * (code - ANCHOR_AGE.LAST_HOURLY)) * H;
}

/**
 * The board's encoder (B2.6 packRawState), for the simulator and the property
 * test: h = max(1, ceil(age / 3600)); code = h <= 31 ? h : min(62, 31 +
 * ceil((h - 31) / 4)); unknown, non-finite, negative or over 155 h is 63.
 * Rounding up means anchorAgeMaxS(anchorAgeCode(a)) >= a for every age it
 * bounds.
 *
 * ⚠️ A NEGATIVE AGE IS UNKNOWN (63), NOT "AT MOST 1 h". A cross-boot age
 * (now - anchorEpoch) goes negative when the clock was stepped backwards, and
 * max(1, ...) would then report the oldest anchor as the freshest. B2.6's
 * firmware encoder must do the same (its vectors mirror this table).
 */
export function anchorAgeCode(ageS: number | null | undefined): number {
  if (ageS == null || !Number.isFinite(ageS) || ageS < 0 || ageS > ANCHOR_AGE.MAX_BOUNDED_H * H) {
    return ANCHOR_AGE.UNKNOWN;
  }
  const h = Math.max(1, Math.ceil(ageS / H));
  if (h <= ANCHOR_AGE.LAST_HOURLY) return h;
  return Math.min(ANCHOR_AGE.LAST_BOUNDED, ANCHOR_AGE.LAST_HOURLY + Math.ceil((h - ANCHOR_AGE.LAST_HOURLY) / 4));
}

export interface AnchorByte {
  anchored: boolean;
  /** null = not reported (older firmware, unanchored, or no age code). */
  kind: AnchorKind | null;
  /** Bits 2-7 as sent, or null when the firmware is known not to pack them. */
  ageCode: number | null;
  /** Upper bound on the anchor's age, seconds; null = not reported or unknown (code 63). */
  ageMaxS: number | null;
}

/**
 * RawState byte 1. Without a firmware version (undefined, null or
 * unparseable) the byte is read self-describingly: older firmware sends only 0x00 or 0x01, so its age code
 * is 0 ("not reported") and kind/age are null; any anchored byte with a
 * non-zero age code can only come from 0.34.0+. With a known older firmware
 * kind and age are null whatever the byte says.
 *
 *   0x0F -> anchored, rested12h, at most 3 h
 *   0xFD -> anchored, rested65orRestored, age unknown (code 63)
 *   0x01 -> anchored, kind and age not reported
 */
export function decodeAnchorByte(b1: number, firmware?: string | null): AnchorByte {
  const b = b1 & 0xff;
  const meaning = knownMeaning(firmware);
  const bit0 = (b & ANCHOR_BYTE.ANCHORED) !== 0;
  const anchored = meaning?.anchoredRule === 'bit0' ? bit0 : b !== 0;
  if (meaning != null && !meaning.anchorByte) {
    return { anchored, kind: null, ageCode: null, ageMaxS: null };
  }
  const ageCode = (b & ANCHOR_BYTE.AGE_MASK) >> ANCHOR_BYTE.AGE_SHIFT;
  // Kind and age describe an anchor: none without bit 0, and none without an
  // age code (code 0 is what every pre-0.34 board's 0x01 carries).
  if (!bit0 || ageCode === ANCHOR_AGE.NOT_REPORTED) {
    return { anchored, kind: null, ageCode, ageMaxS: null };
  }
  return {
    anchored,
    kind: (b & ANCHOR_BYTE.KIND_TRUE_RESTED) !== 0 ? 'rested12h' : 'rested65orRestored',
    ageCode,
    ageMaxS: anchorAgeMaxS(ageCode),
  };
}

/**
 * The inverse, for encodeRawState and the simulator (C33): unanchored is 0x00
 * exactly (C8); anchored with no kind is the pre-0.34 0x01; anchored with a
 * kind packs the age code, 63 when the age is null.
 */
export function encodeAnchorByte(anchored: boolean, kind?: AnchorKind | null, ageMaxS?: number | null): number {
  if (!anchored) return 0;
  if (kind == null) return ANCHOR_BYTE.ANCHORED;
  return ANCHOR_BYTE.ANCHORED
    | (kind === 'rested12h' ? ANCHOR_BYTE.KIND_TRUE_RESTED : 0)
    | (anchorAgeCode(ageMaxS) << ANCHOR_BYTE.AGE_SHIFT);
}

/* --------------------- the byte-2 bits added for 0.34 -------------------- */

/**
 * A 0.34+ byte-2 bit. With the firmware known to report it: the bit. Known not
 * to report it: null, even if set (no such firmware can set it, so it is not
 * evidence). Firmware unknown (missing or unparseable): true when set - only reporting firmware sets it
 * - and null when clear, because a clear bit is "not reported" on every board
 * before 0.34.
 */
function reportedBit(flags: number, bit: number, reported: boolean | null): boolean | null {
  const set = (flags & bit) !== 0;
  if (reported === true) return set;
  if (reported === false) return null;
  return set ? true : null;
}

/** The RawEstimatorState fields added by B1.4, from bytes 1 and 2. */
export function accuracyRawFields(
  b1: number,
  flags: number,
  firmware?: string | null,
): Pick<Required<RawEstimatorState>, 'anchored' | 'anchorByte' | 'anchorKind' | 'anchorAgeMaxS' | 'ocvUnanchored' | 'currentRefused'> {
  const a = decodeAnchorByte(b1, firmware);
  const meaning = knownMeaning(firmware);
  return {
    anchored: a.anchored,
    anchorByte: b1 & 0xff,
    anchorKind: a.kind,
    anchorAgeMaxS: a.ageMaxS,
    ocvUnanchored: reportedBit(flags, RawFlag.OCV_UNANCHORED, meaning ? meaning.ocvUnanchored : null),
    currentRefused: reportedBit(flags, RawFlag.CURRENT_REFUSED, meaning ? meaning.currentRefused : null),
  };
}

/**
 * Re-read a decoded RawState once the board's firmware is known (bleTransport
 * decodes without it). Recomputes `anchored`, the anchor kind and age and the
 * two 0.34 byte-2 booleans from the raw bytes the decoder kept.
 *
 * The returned anchorByte is NOT provenance when the state was edited: it is
 * then rebuilt from the fields. Persist anchor_byte from decodeRawState's
 * output (contract.ts anchorByte).
 *
 * ⚠️ A STATE EDITED AFTER DECODING IS READ FROM ITS FIELDS, NOT ITS STALE
 * anchorByte. `{ ...decoded, anchored: true }` (the simulator, test fakes)
 * keeps the decoded byte 0x00; trusting it would silently un-anchor the
 * counter. Editing the kind or age is the same trap in the unsafe direction:
 * a stale 0x0F would turn a 65-minute/restored anchor up to 40 h old into a
 * 12-hour one at most 3 h old. So the byte is used only when its version-free
 * decode agrees with EVERY anchor field the state carries (anchored, and
 * anchorKind / anchorAgeMaxS when present); otherwise it is rebuilt with
 * encodeAnchorByte from the fields, exactly as encodeRawState does.
 *
 * ⚠️ THE SAME HOLDS FOR THE TWO BYTE-2 BOOLEANS. `{ ...decoded,
 * currentRefused: true }` keeps the decoded `flags`, whose bit is clear;
 * re-reading that stale bit would turn "current was refused" into "never
 * refused" (false on 0.34.0, null on unknown firmware). So a true
 * ocvUnanchored / currentRefused is ORed into flags first, exactly as
 * encodeRawState ORs it into byte 2, and the result carries those flags. With
 * both rules mirrored, this path and decodeRawState(encodeRawState(r), fw)
 * cannot disagree on any field the encoder writes.
 */
export function withRawStateMeaning(r: RawEstimatorState, firmware: string | null | undefined): RawEstimatorState {
  const fb = r.anchorByte != null ? decodeAnchorByte(r.anchorByte) : null;
  const agrees = fb != null
    && fb.anchored === r.anchored
    && (r.anchorKind === undefined || fb.kind === r.anchorKind)
    && (r.anchorAgeMaxS === undefined || fb.ageMaxS === r.anchorAgeMaxS);
  const b1 = agrees
    ? (r.anchorByte as number)
    : encodeAnchorByte(r.anchored, r.anchorKind, r.anchorAgeMaxS);
  const flags = r.flags
    | (r.ocvUnanchored ? RawFlag.OCV_UNANCHORED : 0)
    | (r.currentRefused ? RawFlag.CURRENT_REFUSED : 0);
  return { ...r, flags, ...accuracyRawFields(b1, flags, firmware) };
}
