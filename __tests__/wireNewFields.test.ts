/**
 * B1.4 WIRE: app-first decode of every field allocated in plan section 4.1.
 *
 * The app must decode the 0.34 fields backward-compatibly BEFORE any firmware
 * sends them (plan section 1, "change the wire contract only in spare
 * capacity"). The rule these tests hold: no new field decodes as false or 0 on
 * a board that does not report it - it is null - and every existing golden
 * decodes and re-encodes byte for byte.
 *
 * The frames here are synthetic and app-encoded. The firmware-emitted vectors
 * arrive with B2.6, B3.6 and B4.7 (contractVectors.test.ts carries the
 * synthetic cases patched into the real goldens).
 *
 * The one real-data block at the end is an IN-SAMPLE COMPATIBILITY PIN, not
 * evidence of accuracy: it says every crank record the real boards (733a,
 * 7402, 96ae) have ever uploaded decodes the new crank fields as null.
 */
import {
  ANCHOR_AGE,
  AdcFlag,
  CalFlag,
  CFlag,
  CFLAG_CAPTURE_REV_MASK,
  CFLAG_LOST_LOG2_MASK,
  RawFlag,
  RAW_FLAG_034_PACKED,
  RAW_STATE_LEGACY,
  SIZE,
  itcApplied,
  type DeviceConfig,
  type RawEstimatorState,
} from '../src/device/contract';
import {
  captureRevFromFlags,
  crc16,
  decodeConfig,
  decodeRawState,
  encodeConfig,
  encodeRawState,
  lostClass,
  lostClassFromFlags,
  lostRangeFromClass,
  rest8hFromFlags,
  stampCrankFlags,
} from '../src/device/codec';
import {
  ACCURACY_FIELDS_FIRMWARE,
  anchorAgeCode,
  anchorAgeMaxS,
  decodeAnchorByte,
  encodeAnchorByte,
  rawStateMeaning,
  withRawStateMeaning,
} from '../src/domain/rawState';
import FW from './fixtures/firmware_vectors.json';

const H = 3600;
const unhex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((h) => parseInt(h, 16)));
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const reseal = (x: Uint8Array) => {
  new DataView(x.buffer, x.byteOffset, x.byteLength).setUint16(x.length - 2, crc16(x, 0, x.length - 2), true);
  return x;
};

/** The 124-byte firmware golden with byte 1 and byte 2 replaced. */
function rawFrame(b1: number, flagsOr = 0): Uint8Array {
  const b = unhex(FW.vectors.rawState124.hex);
  b[1] = b1;
  b[2] |= flagsOr;
  return reseal(b);
}

/**
 * Run `fn` as if the firmware that says 0.34.0 packed both byte-2 bits - the
 * released 0.34.0 after B2.6 and B4.7. The default (RAW_FLAG_034_PACKED all
 * false) is the interim build, where a clear bit is null on 0.34.0 too.
 */
type Packed = { OCV_UNANCHORED: boolean; CURRENT_REFUSED: boolean };
const RELEASED: Packed = { OCV_UNANCHORED: true, CURRENT_REFUSED: true };
function withPacked(packed: Packed, fn: () => void): void {
  const target = RAW_FLAG_034_PACKED as Packed;
  const a = jest.replaceProperty(target, 'OCV_UNANCHORED', packed.OCV_UNANCHORED);
  const b = jest.replaceProperty(target, 'CURRENT_REFUSED', packed.CURRENT_REFUSED);
  try { fn(); } finally { b.restore(); a.restore(); }
}

/** A seeded PRNG, so the property tests are reproducible. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------------------------------------------------------------------- */

describe('rawStateMeaning: which bits a firmware version reports', () => {
  it('the released 0.34.0 and later report every 4.1 field and read anchored as bit 0 (C8)', () => {
    expect(ACCURACY_FIELDS_FIRMWARE).toBe('0.34.0');
    withPacked(RELEASED, () => {
      for (const fw of ['0.34.0', 'v0.34.0', '0.34.1', '0.35.0', '1.0.0']) {
        const m = rawStateMeaning(fw);
        expect([fw, m]).toEqual([fw, {
          known: true, anchoredRule: 'bit0', anchorByte: true, ocvUnanchored: true, currentRefused: true,
          rinJump: true, tempStuck: true, crankStamps: true, configCalProvenance: true,
        }]);
      }
    });
  });

  it('INTERIM 0.34.0: a byte-2 bit the firmware does not pack yet is read version-free (null), each on its own', () => {
    // The shipped default since B4.7: feat/accuracy-0.34 packs bit 5
    // (kRawOcvUnanchored, firmware vector rawStateOcvUnanchored, B2.6) AND bit 6
    // (kRawCurrentRefused, firmware vector rawStateCurrentRefused, B4.7), so
    // the default is the released behaviour.
    expect({ ...RAW_FLAG_034_PACKED }).toEqual({ OCV_UNANCHORED: true, CURRENT_REFUSED: true });
    for (const fw of ['0.34.0', '0.35.0']) {
      expect(rawStateMeaning(fw)).toMatchObject({ anchoredRule: 'bit0', anchorByte: true, ocvUnanchored: true, currentRefused: true });
    }
    // The B2.6..B3.6 interim (packs bit 5, not yet bit 6): bit 6 reads version-free.
    withPacked({ OCV_UNANCHORED: true, CURRENT_REFUSED: false }, () => {
      for (const fw of ['0.34.0', '0.35.0']) {
        expect(rawStateMeaning(fw)).toMatchObject({ anchoredRule: 'bit0', anchorByte: true, ocvUnanchored: true, currentRefused: null });
      }
    });
    // The B1.8-only interim (says 0.34.0, packs neither bit): both read version-free.
    withPacked({ OCV_UNANCHORED: false, CURRENT_REFUSED: false }, () => {
      for (const fw of ['0.34.0', '0.35.0']) {
        expect(rawStateMeaning(fw)).toMatchObject({ anchoredRule: 'bit0', anchorByte: true, ocvUnanchored: null, currentRefused: null });
      }
    });
    // Older firmware is "known not to report" whatever the table says.
    withPacked(RELEASED, () => {
      expect(rawStateMeaning('0.33.0')).toMatchObject({ ocvUnanchored: false, currentRefused: false });
    });
  });

  it('PIN: no firmware-emitted RawState vector sets a byte-2 bit RAW_FLAG_034_PACKED calls unpacked', () => {
    // When B2.6 / B4.7 add a firmware vector carrying bit 5 / 6, this fails
    // until the matching RAW_FLAG_034_PACKED field is flipped to true.
    const vectors = FW.vectors as Record<string, { hex?: string }>;
    for (const [name, v] of Object.entries(vectors)) {
      if (!name.startsWith('rawState') || typeof v.hex !== 'string') continue;
      const b2 = unhex(v.hex)[2];
      if (b2 & RawFlag.OCV_UNANCHORED) expect([name, RAW_FLAG_034_PACKED.OCV_UNANCHORED]).toEqual([name, true]);
      if (b2 & RawFlag.CURRENT_REFUSED) expect([name, RAW_FLAG_034_PACKED.CURRENT_REFUSED]).toEqual([name, true]);
    }
  });

  it('older firmware reports none of them and reads anchored as byte !== 0', () => {
    for (const fw of ['0.33.9', '0.33.0', '0.31.2', '0.25.0', '0.22.0']) {
      const m = rawStateMeaning(fw);
      expect(m.known).toBe(true);
      expect(m.anchoredRule).toBe('nonzero');
      expect(m.anchorByte || m.ocvUnanchored || m.currentRefused || m.crankStamps || m.configCalProvenance).toBe(false);
    }
  });

  it('keeps the existing byte-2 boundaries: RIN_JUMP from 0.31.0, TEMP_STUCK from 0.33.0', () => {
    expect(rawStateMeaning('0.30.2').rinJump).toBe(false);
    expect(rawStateMeaning('0.31.0').rinJump).toBe(true);
    expect(rawStateMeaning('0.32.9').tempStuck).toBe(false);
    expect(rawStateMeaning('0.33.0').tempStuck).toBe(true);
  });

  it('an unknown or unparseable firmware reports nothing', () => {
    for (const fw of [null, undefined, '', 'garbage', '0.34', '0.34.0-dev', '0.34.0garbage', '1.2.3.4']) {
      const m = rawStateMeaning(fw);
      expect(m.known).toBe(false);
      expect(m.anchoredRule).toBe('nonzero');
      expect(m.anchorByte || m.ocvUnanchored || m.currentRefused || m.rinJump || m.tempStuck).toBe(false);
    }
  });
});

describe('the anchor age code (RawState byte 1 bits 2-7)', () => {
  it('the board encoder table, mirroring B2.6 socwiring_vectors', () => {
    const table: [number | null, number][] = [
      [0, 1], [3600, 1], [3601, 2], [31 * H, 31], [31 * H + 1, 32],
      [155 * H, 62], [155 * H + 1, 63], [10 * 24 * H, 63], [null, 63], [NaN, 63], [Infinity, 63],
      // A negative age (clock stepped backwards) is unknown, never "at most 1 h".
      [-1, 63], [-10 * H, 63], [-Infinity, 63],
    ];
    for (const [age, code] of table) expect([age, anchorAgeCode(age)]).toEqual([age, code]);
  });

  it('decodes each code to its upper bound; 0 and 63 are null, never 0', () => {
    expect(anchorAgeMaxS(ANCHOR_AGE.NOT_REPORTED)).toBeNull();
    expect(anchorAgeMaxS(1)).toBe(1 * H);
    expect(anchorAgeMaxS(3)).toBe(3 * H);
    expect(anchorAgeMaxS(31)).toBe(31 * H);
    expect(anchorAgeMaxS(32)).toBe(35 * H);
    expect(anchorAgeMaxS(62)).toBe(155 * H);
    expect(anchorAgeMaxS(ANCHOR_AGE.UNKNOWN)).toBeNull();
    expect(anchorAgeMaxS(64)).toBeNull();
    expect(anchorAgeMaxS(-1)).toBeNull();
    expect(anchorAgeMaxS(2.5)).toBeNull();
  });

  it('property: a random age decodes to an upper bound at least that age, within one step', () => {
    const rnd = mulberry32(0xb14);
    for (let i = 0; i < 20000; i++) {
      // Ages from 0 to 200 h, with a share at exact hour boundaries.
      const age = i % 5 === 0 ? Math.floor(rnd() * 200) * H : rnd() * 200 * H;
      const code = anchorAgeCode(age);
      const bound = anchorAgeMaxS(code);
      if (age > 155 * H) {
        expect([age, code, bound]).toEqual([age, 63, null]);
        continue;
      }
      expect(bound).not.toBeNull();
      expect(bound!).toBeGreaterThanOrEqual(age);
      const step = code <= 31 ? H : 4 * H;
      // Tight as well as safe: never more than one resolution step over (1 h, then 4 h).
      expect(bound! - age).toBeLessThanOrEqual(step);
    }
  });

  it('property: for every byte, the decoded bound is the largest age the encoder puts in that code', () => {
    // Exhaustive over all 256 values (a superset of any random draw).
    for (let b = 0; b < 256; b++) {
      const d = decodeAnchorByte(b);
      if (d.ageMaxS == null) continue;
      expect(anchorAgeCode(d.ageMaxS)).toBe(d.ageCode);
      // One second more is a later code: no age the encoder put here exceeds the bound.
      expect(anchorAgeCode(d.ageMaxS + 1)).toBeGreaterThan(d.ageCode!);
    }
  });
});

describe('decodeAnchorByte', () => {
  it('the acceptance vectors: 0x0F, 0xFD and the pre-0.34 0x01', () => {
    expect(decodeAnchorByte(0x0f)).toEqual({ anchored: true, kind: 'rested12h', ageCode: 3, ageMaxS: 3 * H });
    expect(decodeAnchorByte(0xfd)).toEqual({ anchored: true, kind: 'rested65orRestored', ageCode: 63, ageMaxS: null });
    expect(decodeAnchorByte(0x01)).toEqual({ anchored: true, kind: null, ageCode: 0, ageMaxS: null });
    expect(decodeAnchorByte(0x00)).toEqual({ anchored: false, kind: null, ageCode: 0, ageMaxS: null });
  });

  it('a known older firmware gets no kind or age whatever the byte says', () => {
    expect(decodeAnchorByte(0x0f, '0.33.0')).toEqual({ anchored: true, kind: null, ageCode: null, ageMaxS: null });
  });

  it('C8: 0.34+ reads anchored as bit 0; older and unknown firmware as byte !== 0', () => {
    // Bit 0 clear with other bits set never comes from a conforming 0.34 board
    // (C8 sends 0x00 exactly when unanchored), but if it did, the version
    // decides the rule and no kind or age is ever claimed for it.
    expect(decodeAnchorByte(0x0e, '0.34.0')).toEqual({ anchored: false, kind: null, ageCode: 3, ageMaxS: null });
    expect(decodeAnchorByte(0x0e).anchored).toBe(true);
    expect(decodeAnchorByte(0x0e).kind).toBeNull();
    expect(decodeAnchorByte(0x0e, '0.30.2').anchored).toBe(true);
  });

  it('every byte from a conforming 0.34 board agrees on anchored under both rules', () => {
    for (let b = 0; b < 256; b++) {
      const conforming = b === 0 || (b & 1) === 1;
      if (!conforming) continue;
      expect(decodeAnchorByte(b, '0.34.0').anchored).toBe(decodeAnchorByte(b).anchored);
    }
  });

  it('encodeAnchorByte round-trips every anchored byte that carries an age code', () => {
    for (let b = 0; b < 256; b++) {
      const d = decodeAnchorByte(b);
      if (d.kind == null) continue;
      expect([b, encodeAnchorByte(true, d.kind, d.ageMaxS)]).toEqual([b, b]);
    }
    // C8: unanchored is 0x00 exactly, whatever kind and age are left over.
    expect(encodeAnchorByte(false, 'rested12h', 3 * H)).toBe(0x00);
    // No kind is the pre-0.34 bool.
    expect(encodeAnchorByte(true, null, 3 * H)).toBe(0x01);
    // A kind with no age is code 63, "unknown".
    expect(encodeAnchorByte(true, 'rested65orRestored', null)).toBe(0xfd);
  });
});

describe('decodeRawState: byte 1 and the 0.34 byte-2 bits', () => {
  const NEW_FIELDS = ['anchorKind', 'anchorAgeMaxS', 'ocvUnanchored', 'currentRefused'] as const;

  it('REFUSAL: no older frame decodes a new field as false or 0, at any length', () => {
    const frames: Uint8Array[] = [
      unhex(FW.vectors.rawState124.hex),
      unhex(FW.vectors.rawStateStoreHealth.hex),
    ];
    for (const len of [...RAW_STATE_LEGACY, SIZE.RAW_STATE]) {
      for (const flags of [0x00, 0x01, 0x03, 0x1f]) {
        for (const b1 of [0x00, 0x01]) {
          const b = new Uint8Array(len);
          b[0] = 1; b[1] = b1; b[2] = flags;
          frames.push(reseal(b));
        }
      }
    }
    for (const f of frames) {
      for (const fw of [undefined, null, '0.25.0', '0.31.2', '0.33.0']) {
        const r = decodeRawState(f, fw);
        for (const k of NEW_FIELDS) expect([f.length, fw, k, r[k]]).toEqual([f.length, fw, k, null]);
      }
    }
  });

  it('anchored is byte !== 0 without a firmware, exactly as before B1.4', () => {
    for (let b1 = 0; b1 < 256; b1++) expect(decodeRawState(rawFrame(b1)).anchored).toBe(b1 !== 0);
  });

  it('with the released 0.34.0 the clear bits are false; without a firmware they are null; a set bit is true', () => {
    withPacked(RELEASED, () => {
      const clear = rawFrame(0x0f);
      expect(decodeRawState(clear).ocvUnanchored).toBeNull();
      expect(decodeRawState(clear).currentRefused).toBeNull();
      expect(decodeRawState(clear, '0.34.0').ocvUnanchored).toBe(false);
      expect(decodeRawState(clear, '0.34.0').currentRefused).toBe(false);

      const ocv = rawFrame(0x0f, RawFlag.OCV_UNANCHORED);
      expect(decodeRawState(ocv).ocvUnanchored).toBe(true);
      expect(decodeRawState(ocv).currentRefused).toBeNull();
      expect(decodeRawState(ocv, '0.34.0').ocvUnanchored).toBe(true);
      expect(decodeRawState(ocv, '0.34.0').currentRefused).toBe(false);

      const cur = rawFrame(0x0f, RawFlag.CURRENT_REFUSED);
      expect(decodeRawState(cur).currentRefused).toBe(true);
      expect(decodeRawState(cur, '0.34.0').currentRefused).toBe(true);
    });
  });

  it('REFUSAL: an interim 0.34.0 board never reads a clear byte-2 bit as false ("never refused")', () => {
    // The B1.8-only interim build: neither bit packed yet.
    withPacked({ OCV_UNANCHORED: false, CURRENT_REFUSED: false }, () => {
      const clear = rawFrame(0x0f);
      expect(decodeRawState(clear, '0.34.0').ocvUnanchored).toBeNull();
      expect(decodeRawState(clear, '0.34.0').currentRefused).toBeNull();
      // A set bit can only come from firmware that packs it: still true.
      const both = rawFrame(0x0f, RawFlag.OCV_UNANCHORED | RawFlag.CURRENT_REFUSED);
      expect(decodeRawState(both, '0.34.0').ocvUnanchored).toBe(true);
      expect(decodeRawState(both, '0.34.0').currentRefused).toBe(true);
      expect(withRawStateMeaning(decodeRawState(clear), '0.34.0')).toMatchObject({ ocvUnanchored: null, currentRefused: null });
    });
    // The B2.6..B3.6 interim: bit 5 is packed (clear = the reading anchored),
    // bit 6 is not (clear = not reported, never "never refused").
    withPacked({ OCV_UNANCHORED: true, CURRENT_REFUSED: false }, () => {
      const clear = rawFrame(0x0f);
      expect(decodeRawState(clear, '0.34.0').ocvUnanchored).toBe(false);
      expect(decodeRawState(clear, '0.34.0').currentRefused).toBeNull();
      const both = rawFrame(0x0f, RawFlag.OCV_UNANCHORED | RawFlag.CURRENT_REFUSED);
      expect(decodeRawState(both, '0.34.0').ocvUnanchored).toBe(true);
      expect(decodeRawState(both, '0.34.0').currentRefused).toBe(true);
      expect(withRawStateMeaning(decodeRawState(clear), '0.34.0')).toMatchObject({ ocvUnanchored: false, currentRefused: null });
    });
    // As shipped since B4.7 (both packed): a clear bit 6 on 0.34.0 is "nothing refused since the anchor".
    const clear = rawFrame(0x0f);
    expect(decodeRawState(clear, '0.34.0').ocvUnanchored).toBe(false);
    expect(decodeRawState(clear, '0.34.0').currentRefused).toBe(false);
    expect(withRawStateMeaning(decodeRawState(clear), '0.34.0')).toMatchObject({ ocvUnanchored: false, currentRefused: false });
  });

  it('a set bit from a firmware known NOT to report it is not evidence: null', () => {
    const f = rawFrame(0x01, RawFlag.OCV_UNANCHORED | RawFlag.CURRENT_REFUSED);
    expect(decodeRawState(f, '0.33.0').ocvUnanchored).toBeNull();
    expect(decodeRawState(f, '0.33.0').currentRefused).toBeNull();
  });

  it('the new bits do not disturb the version-free byte-2 decode of the older bits', () => {
    const f = rawFrame(0x0f, RawFlag.OCV_UNANCHORED);
    const r = decodeRawState(f);
    expect(r.estimatorsRan).toBe(true);
    expect(r.parkRestIsNet).toBe(false);
    expect(r.rinJump).toBe(false);
    expect(r.tempStuck).toBe(false);
    expect(r.storage).toBeNull();
  });

  it('C33: the encoder emits the anchor byte and the new flag bits from the fields', () => {
    const base = decodeRawState(unhex(FW.vectors.rawState124.hex));
    const withFields: RawEstimatorState = {
      ...base,
      anchorKind: 'rested12h', anchorAgeMaxS: 2.5 * H, ocvUnanchored: true, currentRefused: true,
    };
    const b = encodeRawState(withFields);
    expect(b[1]).toBe(0x0f);   // at most 3 h, rounded up
    expect(b[2]).toBe(0x01 | 0x20 | 0x40);
    const r = decodeRawState(b, '0.34.0');
    expect(r).toMatchObject({ anchored: true, anchorKind: 'rested12h', anchorAgeMaxS: 3 * H, ocvUnanchored: true, currentRefused: true });

    // Unanchored with a kind left over encodes 0x00 exactly (C8).
    expect(encodeRawState({ ...withFields, anchored: false })[1]).toBe(0x00);
    // Hand-built states with none of the new fields encode exactly as before.
    const plain: RawEstimatorState = { ...base };
    delete plain.anchorByte; delete plain.anchorKind; delete plain.anchorAgeMaxS;
    delete plain.ocvUnanchored; delete plain.currentRefused;
    expect(hex(encodeRawState(plain))).toBe(FW.vectors.rawState124.hex);
  });

  it('every byte-1 value survives decode -> encode on a conforming frame', () => {
    for (let b1 = 0; b1 < 256; b1++) {
      const conforming = b1 === 0 || b1 === 1 || ((b1 & 1) === 1 && (b1 >> 2) !== 0);
      if (!conforming) continue;
      const f = rawFrame(b1);
      expect([b1, hex(encodeRawState(decodeRawState(f)))]).toEqual([b1, hex(f)]);
    }
  });
});

describe('withRawStateMeaning: applying the firmware after a version-free decode', () => {
  it('clear bits become false on the released 0.34+, stay null on older; kind and age follow the version', () => {
    withPacked(RELEASED, () => {
      const r = decodeRawState(rawFrame(0x0f));
      const on34 = withRawStateMeaning(r, '0.34.0');
      expect(on34).toMatchObject({ anchored: true, anchorKind: 'rested12h', anchorAgeMaxS: 3 * H, ocvUnanchored: false, currentRefused: false });
      const on33 = withRawStateMeaning(r, '0.33.0');
      expect(on33).toMatchObject({ anchored: true, anchorKind: null, anchorAgeMaxS: null, ocvUnanchored: null, currentRefused: null });
      // Unknown firmware leaves the self-describing decode as it was.
      expect(withRawStateMeaning(r, null)).toEqual(r);
    });
  });

  it('matches decoding with the firmware directly, for every byte 1 and both new bits', () => {
    const check = () => {
      for (let b1 = 0; b1 < 256; b1 += 7) {
        for (const fl of [0, RawFlag.OCV_UNANCHORED, RawFlag.CURRENT_REFUSED]) {
          const f = rawFrame(b1, fl);
          for (const fw of ['0.33.0', '0.34.0']) {
            expect(withRawStateMeaning(decodeRawState(f), fw)).toEqual(decodeRawState(f, fw));
          }
        }
      }
    };
    check();                    // interim: neither bit packed
    withPacked(RELEASED, check);
  });

  it('a state edited after decoding is read from its fields, not a stale anchorByte', () => {
    const zero = decodeRawState(rawFrame(0x00));
    expect(zero.anchorByte).toBe(0);
    const edited = { ...zero, anchored: true };
    expect(withRawStateMeaning(edited, '0.34.0').anchored).toBe(true);
  });

  it('an edited anchor kind or age is never reverted to a fresher, stronger stale byte', () => {
    const r = decodeRawState(rawFrame(0x0f));
    expect(r).toMatchObject({ anchorByte: 0x0f, anchorKind: 'rested12h', anchorAgeMaxS: 3 * H });
    const edited: RawEstimatorState = { ...r, anchorKind: 'rested65orRestored', anchorAgeMaxS: 40 * H };
    for (const fw of ['0.34.0', null]) {
      const out = withRawStateMeaning(edited, fw);
      expect(out.anchorKind).toBe('rested65orRestored');
      expect(out.anchorAgeMaxS!).toBeGreaterThanOrEqual(40 * H);
      // The same object reads the same through the encoder path.
      const viaEncoder = decodeRawState(encodeRawState(edited), fw);
      const pick = (x: RawEstimatorState) => [x.anchored, x.anchorByte, x.anchorKind, x.anchorAgeMaxS, x.ocvUnanchored, x.currentRefused];
      expect(pick(out)).toEqual(pick(viaEncoder));
    }
    // Age alone edited (kind kept): the bound follows the edit.
    const older = withRawStateMeaning({ ...r, anchorAgeMaxS: 100 * H }, '0.34.0');
    expect(older).toMatchObject({ anchorKind: 'rested12h' });
    expect(older.anchorAgeMaxS!).toBeGreaterThanOrEqual(100 * H);
    // Age edited to unknown: null, not the stale 3 h.
    expect(withRawStateMeaning({ ...r, anchorAgeMaxS: null }, '0.34.0').anchorAgeMaxS).toBeNull();
    // Kind edited to "not reported": the plain 0x01 reading, no kind and no age.
    expect(withRawStateMeaning({ ...r, anchorKind: null }, '0.34.0'))
      .toMatchObject({ anchored: true, anchorByte: 0x01, anchorKind: null, anchorAgeMaxS: null });
    // An unedited decoded state still keeps its own byte.
    expect(withRawStateMeaning(r, '0.34.0').anchorByte).toBe(0x0f);
  });

  it('an edited ocvUnanchored / currentRefused is never reverted to the stale clear bit in flags', () => {
    const r = decodeRawState(rawFrame(0x0f));
    expect(r.flags & (RawFlag.OCV_UNANCHORED | RawFlag.CURRENT_REFUSED)).toBe(0);
    const pick = (x: RawEstimatorState) =>
      [x.anchored, x.anchorByte, x.anchorKind, x.anchorAgeMaxS, x.ocvUnanchored, x.currentRefused, x.flags];
    const edits: Partial<RawEstimatorState>[] = [
      { ocvUnanchored: true, currentRefused: true },
      { ocvUnanchored: true },
      { currentRefused: true },
    ];
    const check = () => {
      for (const e of edits) {
        const edited: RawEstimatorState = { ...r, ...e };
        for (const fw of ['0.34.0', null, '0.33.0']) {
          const out = withRawStateMeaning(edited, fw);
          const viaEncoder = decodeRawState(encodeRawState(edited), fw);
          expect([e, fw, pick(out)]).toEqual([e, fw, pick(viaEncoder)]);
          // The unsafe direction never happens: an edited true is not false.
          if (e.currentRefused) expect(out.currentRefused).not.toBe(false);
          if (e.ocvUnanchored) expect(out.ocvUnanchored).not.toBe(false);
          if (fw !== '0.33.0') {
            if (e.currentRefused) expect(out.currentRefused).toBe(true);
            if (e.ocvUnanchored) expect(out.ocvUnanchored).toBe(true);
          }
        }
      }
    };
    check();                    // interim: neither bit packed
    withPacked(RELEASED, check);
  });
});

describe('Config: itc and the calibration provenance bits (B3.6 allocation)', () => {
  const golden = () => unhex(FW.vectors.config028.hex);

  it('byte 30 with FIELDS_PRESENT and ITC_REPORTED: itc, shunt verified, forced zero, self-current', () => {
    const b = golden();
    b[30] = AdcFlag.FIELDS_PRESENT | AdcFlag.ITC_REPORTED | AdcFlag.CRC_PROVEN | AdcFlag.CRC_ENFORCED;
    b[36] = 0x02; b[37] = 0x03;   // little-endian 0x0302 = 770 -> 77.0 counts/degC
    b[28] |= CalFlag.SHUNT_VERIFIED | CalFlag.SELF_CURRENT_SET;
    const c = decodeConfig(reseal(b));
    expect(c.itcCountsPerC).toBeCloseTo(77.0, 9);
    expect([c.shuntVerified, c.zeroForced, c.selfCurrentSet]).toEqual([true, false, true]);
  });

  it('a negative itc and a forced zero', () => {
    const b = golden();
    b[30] |= AdcFlag.ITC_REPORTED;
    b[36] = 0xfe; b[37] = 0xff;   // -2 -> -0.2
    b[28] |= CalFlag.ZERO_FORCED;
    const c = decodeConfig(reseal(b));
    expect(c.itcCountsPerC).toBeCloseTo(-0.2, 9);
    expect([c.shuntVerified, c.zeroForced, c.selfCurrentSet]).toEqual([false, true, false]);
  });

  it('REFUSAL: without ITC_REPORTED every new field is null, whatever bytes 28 and 36-37 hold', () => {
    const b = golden();                 // 0x83: FIELDS_PRESENT but no ITC_REPORTED (a 0.28-0.33 board)
    b[36] = 0x02; b[37] = 0x03;
    b[28] |= CalFlag.SHUNT_VERIFIED | CalFlag.ZERO_FORCED | CalFlag.SELF_CURRENT_SET;
    const c = decodeConfig(reseal(b));
    expect([c.itcCountsPerC, c.shuntVerified, c.zeroForced, c.selfCurrentSet]).toEqual([null, null, null, null]);
  });

  it('REFUSAL: ITC_REPORTED without FIELDS_PRESENT is still "not reported"', () => {
    const b = golden();
    b[30] = AdcFlag.ITC_REPORTED;
    b[36] = 0x02; b[37] = 0x03;
    const c = decodeConfig(reseal(b));
    expect(c.adcFlagsPresent).toBe(false);
    expect([c.itcCountsPerC, c.shuntVerified, c.zeroForced, c.selfCurrentSet]).toEqual([null, null, null, null]);
  });

  it('the new byte-28 bits leave the three original calibration flags exactly as they were', () => {
    const b = golden();
    b[30] |= AdcFlag.ITC_REPORTED;
    b[28] = CalFlag.SHUNT_VERIFIED | CalFlag.ZERO_FORCED | CalFlag.SELF_CURRENT_SET;
    const c = decodeConfig(reseal(b));
    expect([c.voltsCalibrated, c.zeroed, c.calibrationComplete]).toEqual([false, false, false]);
  });

  it('itcApplied only for a reported, non-zero itc with a zero stamp', () => {
    const base = { zeroed: true, zeroTempC: 25 } as Pick<DeviceConfig, 'zeroed' | 'zeroTempC'>;
    expect(itcApplied({ ...base, itcCountsPerC: 77 })).toBe(true);
    expect(itcApplied({ ...base, itcCountsPerC: 0 })).toBe(false);      // `cal itc 0`
    expect(itcApplied({ ...base, itcCountsPerC: null })).toBe(false);   // not reported
    expect(itcApplied({ ...base, itcCountsPerC: undefined })).toBe(false);
    expect(itcApplied({ itcCountsPerC: 77, zeroed: true, zeroTempC: null })).toBe(false);
    expect(itcApplied({ itcCountsPerC: 77, zeroed: false, zeroTempC: 25 })).toBe(false);
  });

  it('encodeConfig still sends 24-37 as zero: the app never writes the board its provenance', () => {
    const c = decodeConfig(unhex(FW.vectors.config028.hex));
    const b = encodeConfig({ ...c, itcCountsPerC: 77, shuntVerified: true, zeroForced: true, selfCurrentSet: true });
    expect(Array.from(b.subarray(24, 38))).toEqual(new Array(14).fill(0));
  });
});

describe('crank flags bits 7-15: REST_8H, CAPTURE_REV, LOST_LOG2', () => {
  it('the masks are disjoint from each other and from bits 0-7', () => {
    const low = Object.values(CFlag).reduce((a, v) => a | v, 0);
    expect(low).toBe(0xff);
    expect(CFLAG_CAPTURE_REV_MASK & low).toBe(0);
    expect(CFLAG_LOST_LOG2_MASK & low).toBe(0);
    expect(CFLAG_CAPTURE_REV_MASK & CFLAG_LOST_LOG2_MASK).toBe(0);
    expect(low | CFLAG_CAPTURE_REV_MASK | CFLAG_LOST_LOG2_MASK).toBe(0xffff);
  });

  it('lostClass: 0 -> 0, 1 -> 1, 39 -> 6, 65535 -> 15', () => {
    expect(lostClass(0)).toBe(0);
    expect(lostClass(1)).toBe(1);
    expect(lostClass(2)).toBe(2);
    expect(lostClass(3)).toBe(2);
    expect(lostClass(4)).toBe(3);
    expect(lostClass(39)).toBe(6);
    expect(lostClass(16383)).toBe(14);
    expect(lostClass(16384)).toBe(15);
    expect(lostClass(65535)).toBe(15);
    expect(lostClass(2 ** 40)).toBe(15);
    // An unknowable count is the worst class, never "none lost".
    expect(lostClass(NaN)).toBe(15);
    expect(lostClass(Infinity)).toBe(15);
    // A negative or infinite count is unknowable: the worst class, never "none lost".
    expect(lostClass(-3)).toBe(15);
    expect(lostClass(-Infinity)).toBe(15);
    expect(lostClass(0.5)).toBe(0);
  });

  it('every count lies inside the range its class stands for', () => {
    for (let n = 0; n <= 70000; n++) {
      const [lo, hi] = lostRangeFromClass(lostClass(n))!;
      if (n < lo || n > hi) throw new Error(`lost ${n} -> class ${lostClass(n)} = [${lo}, ${hi}]`);
    }
    expect(lostRangeFromClass(16)).toBeNull();
    expect(lostRangeFromClass(-1)).toBeNull();
  });

  it('stampCrankFlags builds 0x24C6 from 0x46, rev 4, rested 8 h, 2 lost samples', () => {
    const low = CFlag.WAVEFORM_STORED | CFlag.TEMP_VALID | CFlag.SAMPLES_LOST;
    expect(low).toBe(0x46);
    expect(stampCrankFlags(low, { captureRev: 4, rest8h: true, lostSamples: 2 })).toBe(0x24c6);
    // Unstamped: the record cannot report REST_8H or LOST_LOG2 either.
    expect(stampCrankFlags(0x24c6, { captureRev: null, rest8h: true, lostSamples: 2 })).toBe(0x46);
    expect(() => stampCrankFlags(low, { captureRev: 16 })).toThrow(RangeError);
  });

  it('decodes every stamped value back; an unstamped record is null for all three', () => {
    for (let rev = 1; rev <= 15; rev++) {
      for (const lost of [0, 1, 39, 65535]) {
        for (const rest8h of [false, true]) {
          const f = stampCrankFlags(0x06, { captureRev: rev, rest8h, lostSamples: lost });
          expect([captureRevFromFlags(f), rest8hFromFlags(f), lostClassFromFlags(f), f & 0x7f])
            .toEqual([rev, rest8h, lostClass(lost), 0x06]);
        }
      }
    }
    for (const f of [0, 0x46, 0x7f, null, undefined]) {
      expect([f, captureRevFromFlags(f), rest8hFromFlags(f), lostClassFromFlags(f)]).toEqual([f, null, null, null]);
    }
  });

  /*
   * IN-SAMPLE COMPATIBILITY PIN (real data, not accuracy evidence). The
   * distinct crank_events.flags values the real boards have uploaded, read
   * with bb-read on 2026-10-20 (307 rows: 733a 96, 7402 10, 96ae 1, plus 200
   * simulator rows whose only value, 4, is also a real one). The job dataset
   * analysis2/dataset/crank_events.json (95 + 10 rows) holds the same set.
   * Not one has a bit above 6, so every real record decodes REST_8H,
   * CAPTURE_REV and LOST_LOG2 as null, and the existing bits are untouched.
   */
  it('every real crank record ever uploaded decodes the new fields as null', () => {
    const REAL_FLAGS = [4, 6, 14, 22, 30, 68, 70, 76, 78, 87, 91, 95];
    for (const f of REAL_FLAGS) {
      expect(f & 0xff80).toBe(0);
      expect([f, captureRevFromFlags(f), rest8hFromFlags(f), lostClassFromFlags(f)]).toEqual([f, null, null, null]);
    }
  });
});
