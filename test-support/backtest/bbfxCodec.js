'use strict';
/**
 * bbfx/1 - the real-data backtest fixture format (plan B1.1). ONE codec, used by both the packer
 * (scripts/backtest/pack_fixture.mjs, through createRequire) and the loader (test-support/backtest/load.ts),
 * so "decode(encode(rows)) equals rows" is one implementation tested once, not two that can drift.
 *
 * Plain CommonJS so node runs it without a transpiler and jest's babel transform takes it as is. Types
 * are in bbfxCodec.d.ts.
 *
 * Layout of a decompressed .bbfx.json (keys in this order):
 *   header       format, device, battery, vehicle, source, pulled_at, pulled_at_by_section, period, row_counts, dq_counts,
 *                firmware_timeline, units, sha256_rows
 *   samples      columnar. t: epoch s (TRUE clock); tb: t - board epoch (run-length; 261 on CLOCK_SHIFTED
 *                rows); v: mV; i: 0.1 A; T: 1/16 degC (decoded to the logged 2-decimal value); soc: per mil
 *                (run-length); dq: plan 4.2 bits (run-length)
 *   cranks       [{row, ctx}]: every crank_events column as stored, and the context (B1.1 "ctx")
 *   waveforms    per crank: [trigger - 50 ms, trigger + 500 ms] at full rate; t as a residual against the
 *                record's own index axis (run-length, microseconds); i in 0.1 A as increments, v in mV as
 *                what the cross-channel prediction leaves; both adaptive-Rice coded (see below)
 *   estimator    estimator_state rows, column by column, values verbatim (run-length where it is smaller)
 *   calibration, ocvReadings, annotations   rows verbatim
 *
 * Integer columns are delta-encoded and written as base64 VLQ (the source-map encoding: zig-zag sign in
 * the low bit, 5-bit groups, continuation bit 32), with nulls lifted out as [start, length] runs. Every
 * scaled value is checked on the way in: if value / scale does not give back the stored number EXACTLY,
 * the packer refuses (LOSSY) instead of rounding.
 */
const crypto = require('crypto');
const zlib = require('zlib');

const FORMAT = 'bbfx/1';
const MANIFEST_FORMAT = 'bbfx-manifest/1';

/**
 * Size budget (plan B1.1). Decimal kilobytes: 1 KB = 1000 B, the stricter reading of the plan's "KB" and
 * "MB". __tests__/backtestFixtureBudget.test.ts pins these literals, so loosening one fails the gate.
 */
const KB = 1000;
const BUDGET = Object.freeze({
  gzBytesMax: 400 * KB,
  jsonBytesMax: 1500 * KB,
  totalGzBytesMax: 4000 * KB,
  waveformsGzBytesMax: 300 * KB,
  maxPeriodDays: 31,
});

/** Plan section 4.2, the one bit table. */
const DQ_BITS = Object.freeze({
  TEMP_FROZEN: 1, TEMP_INVALID: 2, RAIL: 4, CLOCK_SHIFTED: 8, BOOT_BURST: 16, INTERLEAVED: 32, BENCH: 64,
  MULTISTREAM_WINDOW: 128, GROUND_TEST: 256, INSTALL_CHANGE: 512, TEMP_STUCK_REPORTED: 1024,
  TEMP_ABSENT: 2048, EARLY_FW_ERA: 4096, CLOCK_UNRELIABLE: 8192,
});
/**
 * A row's temperature is "not a measurement" (decoded temp_c null, temp_raw kept) under these bits: the
 * temperature-specific kinds of 4.2. On the real data this is exactly the dataset's rule (TEMP_FROZEN or
 * TEMP_INVALID; every BOOT_BURST row also carries TEMP_INVALID).
 */
const TEMP_NOT_MEASURED = DQ_BITS.TEMP_FROZEN | DQ_BITS.TEMP_INVALID | DQ_BITS.BOOT_BURST
  | DQ_BITS.TEMP_STUCK_REPORTED | DQ_BITS.TEMP_ABSENT;
/** Rows a series built from the log leaves out: the dropped interleave stream and the bench rows. */
const NOT_KEPT = DQ_BITS.INTERLEAVED | DQ_BITS.BENCH;

/** Never packed (plan B1.1): the simulator and the bench identities. */
const EXCLUDED_DEVICES = Object.freeze(['aabbcc010203', '441d645096ae', '96AE']);
/** Never packed (plan B1.1): locations, GPX and owner columns, under any of these names. */
const FORBIDDEN_KEYS = Object.freeze(['owner_id', 'email', 'lat', 'lng', 'lon', 'latitude', 'longitude',
  'location', 'locations', 'gpx', 'altitude', 'heading', 'speed_mps', 'accuracy_m']);
/** Epochs before 2000-01-01 are not a true-clock time (a board with no time sync counts from boot). */
const MIN_TRUE_EPOCH_S = 946684800;

class Refusal extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

/* ------------------------------------------------------------------ VLQ */
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = (() => {
  const m = new Int16Array(128).fill(-1);
  for (let i = 0; i < 64; i++) m[B64.charCodeAt(i)] = i;
  return m;
})();

function vlqEncode(ints) {
  const out = [];
  for (const v of ints) {
    if (!Number.isSafeInteger(v)) throw new Refusal('BAD_INPUT', `vlq: not a safe integer: ${v}`);
    let z = v < 0 ? (-v) * 2 + 1 : v * 2;
    // the zig-zag value must itself be exact, or the sign bit is rounded away (|v| >= 2^52)
    if (!Number.isSafeInteger(z)) throw new Refusal('BAD_INPUT', `vlq: ${v} is out of range`);
    do {
      let digit = z % 32;
      z = Math.floor(z / 32);
      if (z > 0) digit += 32;
      out.push(B64[digit]);
    } while (z > 0);
  }
  return out.join('');
}

function vlqDecode(s) {
  const out = [];
  let z = 0;
  let mul = 1;
  for (let k = 0; k < s.length; k++) {
    const c = s.charCodeAt(k);
    const d = c < 128 ? B64_INDEX[c] : -1;
    if (d < 0) throw new Error(`bbfx: bad VLQ character at ${k}`);
    z += (d & 31) * mul;
    if (d & 32) {
      mul *= 32;
    } else {
      const v = z % 2 ? -((z - 1) / 2) : z / 2;
      out.push(v === 0 ? 0 : v);
      z = 0;
      mul = 1;
    }
  }
  if (mul !== 1) throw new Error('bbfx: truncated VLQ');
  return out;
}

/* ---------------------------------------------------- adaptive Rice code */
/*
 * Full-rate crank waveforms are noise at the ADC's resolution: their increments carry ~7.5 bits (current)
 * and ~3.7 bits (voltage, once the current's own effect is predicted) per point, which gzip over VLQ text
 * codes at ~8.7 and ~4 bits. An adaptive Golomb-Rice code gets within ~0.2 bit of the per-block entropy,
 * and that is the difference between the plan's [-50, +500] ms full-rate window fitting the per-file
 * budget and not fitting it. Integers -> zig-zag -> blocks of RICE_BLOCK values, each block with its own
 * k (4 bits); a value is q = floor(z / 2^k) in unary (q ones, a zero) then k low bits, or, when
 * q >= RICE_ESCAPE, RICE_ESCAPE ones then z in 40 bits. Bits MSB-first, base64.
 */
const RICE_BLOCK = 64;
const RICE_ESCAPE = 48;
const RICE_RAW_BITS = 40;

function riceEncode(ints) {
  const bytes = [];
  let cur = 0;
  let nbits = 0;
  const put = (bit) => {
    cur = cur * 2 + bit;
    nbits += 1;
    if (nbits === 8) {
      bytes.push(cur);
      cur = 0;
      nbits = 0;
    }
  };
  const putBits = (value, width) => {
    for (let b = width - 1; b >= 0; b--) put(Math.floor(value / 2 ** b) % 2);
  };
  const zz = ints.map((v) => {
    if (!Number.isSafeInteger(v)) throw new Refusal('BAD_INPUT', `rice: not a safe integer: ${v}`);
    const z = v < 0 ? (-v) * 2 - 1 : v * 2;
    if (z >= 2 ** RICE_RAW_BITS) throw new Refusal('BAD_INPUT', `rice: ${v} is out of range`);
    return z;
  });
  for (let a = 0; a < zz.length; a += RICE_BLOCK) {
    const blk = zz.slice(a, a + RICE_BLOCK);
    let bestK = 0;
    let bestBits = Infinity;
    for (let k = 0; k < 16; k++) {
      let bits = 0;
      for (const z of blk) {
        const q = Math.floor(z / 2 ** k);
        bits += q < RICE_ESCAPE ? q + 1 + k : RICE_ESCAPE + RICE_RAW_BITS;
      }
      if (bits < bestBits) {
        bestBits = bits;
        bestK = k;
      }
    }
    putBits(bestK, 4);
    for (const z of blk) {
      const q = Math.floor(z / 2 ** bestK);
      if (q < RICE_ESCAPE) {
        for (let u = 0; u < q; u++) put(1);
        put(0);
        putBits(z % 2 ** bestK, bestK);
      } else {
        for (let u = 0; u < RICE_ESCAPE; u++) put(1);
        putBits(z, RICE_RAW_BITS);
      }
    }
  }
  if (nbits) {
    while (nbits) put(0);
  }
  return Buffer.from(bytes).toString('base64');
}

function riceDecode(b64, n) {
  const buf = Buffer.from(b64, 'base64');
  let pos = 0;
  const total = buf.length * 8;
  const get = () => {
    if (pos >= total) throw new Error('bbfx: truncated Rice stream');
    const bit = (buf[pos >> 3] >> (7 - (pos & 7))) & 1;
    pos += 1;
    return bit;
  };
  const getBits = (width) => {
    let v = 0;
    for (let b = 0; b < width; b++) v = v * 2 + get();
    return v;
  };
  const out = new Array(n);
  let k = 0;
  for (let j = 0; j < n; j++) {
    if (j % RICE_BLOCK === 0) k = getBits(4);
    let q = 0;
    while (q < RICE_ESCAPE && get() === 1) q += 1;
    const z = q < RICE_ESCAPE ? q * 2 ** k + getBits(k) : getBits(RICE_RAW_BITS);
    const v = z % 2 ? -((z + 1) / 2) : z / 2;
    out[j] = v === 0 ? 0 : v;
  }
  return out;
}

/* -------------------------------------------------------------- columns */
/** Integers or nulls: nulls lifted out as [start, length] runs, the rest delta-encoded VLQ. */
function encInts(values) {
  const nulls = [];
  const xs = [];
  for (let k = 0; k < values.length; k++) {
    const v = values[k];
    if (v === null) {
      const last = nulls[nulls.length - 1];
      if (last && last[0] + last[1] === k) last[1] += 1;
      else nulls.push([k, 1]);
    } else {
      xs.push(v);
    }
  }
  const deltas = new Array(xs.length);
  let prev = 0;
  for (let k = 0; k < xs.length; k++) {
    deltas[k] = xs[k] - prev;
    prev = xs[k];
  }
  const col = { n: values.length, d: vlqEncode(deltas) };
  if (nulls.length) col.nulls = nulls;
  return col;
}

function decInts(col) {
  const deltas = vlqDecode(col.d);
  const out = new Array(col.n);
  const isNull = new Uint8Array(col.n);
  for (const [a, len] of col.nulls || []) for (let k = a; k < a + len; k++) isNull[k] = 1;
  let prev = 0;
  let j = 0;
  for (let k = 0; k < col.n; k++) {
    if (isNull[k]) {
      out[k] = null;
    } else {
      if (j >= deltas.length) throw new Error('bbfx: integer column shorter than n');
      prev += deltas[j++];
      out[k] = prev;
    }
  }
  if (j !== deltas.length) throw new Error('bbfx: integer column longer than n');
  return out;
}

/** Run-length: [value, count, value, count, ...]; values are JSON scalars (null allowed). */
function encRle(values) {
  const r = [];
  for (const v of values) {
    if (r.length && r[r.length - 2] === v) r[r.length - 1] += 1;
    else r.push(v, 1);
  }
  return { n: values.length, r };
}

function decRle(col) {
  const out = new Array(col.n);
  let k = 0;
  for (let j = 0; j < col.r.length; j += 2) {
    const v = col.r[j];
    for (let c = 0; c < col.r[j + 1]; c++) out[k++] = v;
  }
  if (k !== col.n) throw new Error('bbfx: run-length column does not sum to n');
  return out;
}

/** value -> integer in units of 1/scale, refusing any value that does not decode back exactly. */
function quantise(values, scale, name) {
  return values.map((x, k) => {
    if (x === null || x === undefined) return null;
    if (typeof x !== 'number' || !Number.isFinite(x)) throw new Refusal('LOSSY', `${name}[${k}] is not a finite number: ${x}`);
    const q = Math.round(x * scale);
    if (q / scale !== x) throw new Refusal('LOSSY', `${name}[${k}] = ${x} is not a whole multiple of 1/${scale}`);
    return q;
  });
}

/**
 * Temperature: stored in 1/16 degC (the sensor LSB), decoded to the logged 2-decimal value.
 *
 * The firmware logs centi-degrees with lroundf (firmware src/LogCodec.h encodeCentiC), which rounds half
 * AWAY FROM ZERO: -5.125 C is logged as -5.13. JS Math.round rounds half UP (-512.5 -> -512), which would
 * decode q = -82 as -5.12, refuse the logged -5.13 as LOSSY and so refuse the whole pack on the first
 * sub-zero half step. q * 25 / 4 is exact in a double for any sensor reading, so the tie test is exact.
 * For q >= 0 this is identical to Math.round, so no file packed before the fix decodes differently.
 */
const tempFrom16 = (q) => {
  const c = (q * 25) / 4;
  return (c < 0 ? -Math.round(-c) : Math.round(c)) / 100;
};
function quantiseTemp(values, name) {
  return values.map((x, k) => {
    if (x === null || x === undefined) return null;
    if (typeof x !== 'number' || !Number.isFinite(x)) throw new Refusal('LOSSY', `${name}[${k}] is not a finite number: ${x}`);
    const q = Math.round(x * 16);
    if (tempFrom16(q) !== x) throw new Refusal('LOSSY', `${name}[${k}] = ${x} is not a 1/16 degC step logged to 2 decimals`);
    return q;
  });
}
const unq = (scale) => (q) => (q === null ? null : q / scale);

/* -------------------------------------------------------------- samples */
/** rows: [epoch_s (true), board_epoch_s, volts, amps, temp_c (as logged), soc, dq][] sorted by time. */
function encodeSamples(rows) {
  const col = (j) => rows.map((r) => (r[j] === undefined ? null : r[j]));
  const t = col(0);
  const tb = rows.map((r) => r[0] - r[1]);
  return {
    n: rows.length,
    t: encInts(t),
    tb: encRle(tb),
    v: encInts(quantise(col(2), 1000, 'volts')),
    i: encInts(quantise(col(3), 10, 'amps')),
    T: encInts(quantiseTemp(col(4), 'temp_c')),
    soc: encRle(quantise(col(5), 1000, 'soc')),
    dq: encRle(col(6)),
  };
}

function decodeSamplesColumns(s) {
  const t = decInts(s.t);
  const tb = decRle(s.tb);
  const v = decInts(s.v).map(unq(1000));
  const i = decInts(s.i).map(unq(10));
  const T = decInts(s.T).map((q) => (q === null ? null : tempFrom16(q)));
  const soc = decRle(s.soc).map(unq(1000));
  const dq = decRle(s.dq);
  for (const c of [t, tb, v, i, T, soc, dq]) if (c.length !== s.n) throw new Error('bbfx: sample column length mismatch');
  return { t, tb, v, i, T, soc, dq };
}

/** The decoded sample objects. temp_c is null where the row's temperature is not a measurement. */
function decodeSamples(s) {
  const c = decodeSamplesColumns(s);
  const out = new Array(s.n);
  for (let k = 0; k < s.n; k++) {
    out[k] = {
      epoch_s: c.t[k], board_epoch_s: c.t[k] - c.tb[k], volts: c.v[k], amps: c.i[k],
      temp_c: c.dq[k] & TEMP_NOT_MEASURED ? null : c.T[k], temp_raw: c.T[k], soc: c.soc[k], dq: c.dq[k],
    };
  }
  return out;
}

/* ------------------------------------------------------------ waveforms */
function predTimeUs(mode, i0, pre, bucketUs, j) {
  if (mode === 'none') return 0;
  const k = i0 + j - pre;
  return mode === 'exact' ? k * bucketUs : 1000 * Math.round((k * bucketUs) / 1000);
}

/** w: {seq, i0, nStored, preIndex, points: [[tMs, volts, amps]]}; bucketMs from the crank row. */
function encodeWaveform(w, bucketMs) {
  const tUs = quantise(w.points.map((p) => p[0]), 1000, `waveform ${w.seq} tMs`);
  if (tUs.some((x) => x === null)) throw new Refusal('LOSSY', `waveform ${w.seq} has a point with no time`);
  const bucketUs = bucketMs == null ? null : Math.round(bucketMs * 1000);
  const pre = w.preIndex == null ? null : w.preIndex;
  const modes = bucketUs && pre != null && bucketUs / 1000 === bucketMs ? ['exact', 'ms', 'none'] : ['none'];
  let best = null;
  for (const mode of modes) {
    const res = tUs.map((t, j) => t - predTimeUs(mode, w.i0, pre, bucketUs, j));
    const tr = encRle(res);
    if (!best || tr.r.length < best.tr.r.length) best = { mode, tr };
  }
  const vq = quantise(w.points.map((p) => p[1]), 1000, `waveform ${w.seq} volts`);
  const iq = quantise(w.points.map((p) => p[2]), 10, `waveform ${w.seq} amps`);
  if (vq.some((x) => x === null) || iq.some((x) => x === null)) throw new Refusal('LOSSY', `waveform ${w.seq} has a null point`);
  // The two channels are sampled at the same instant (the ADS131M02 argument), so most of a voltage step
  // is the battery's own R times the current step. kv (mV per 0.1 A, x1000) is the least-squares slope of
  // dv on di for this record; the voltage is coded as what that prediction leaves.
  let sxy = 0;
  let sxx = 0;
  for (let j = 1; j < vq.length; j++) {
    const dv = vq[j] - vq[j - 1];
    const di = iq[j] - iq[j - 1];
    sxy += dv * di;
    sxx += di * di;
  }
  const kv = sxx ? Math.round((1000 * sxy) / sxx) : 0;
  return {
    seq: w.seq, i0: w.i0, nStored: w.nStored, pre, bucketUs, n: w.points.length, tm: best.mode, tr: best.tr, kv,
    i: riceEncode(iq.map((x, j) => (j ? x - iq[j - 1] : x))),
    v: riceEncode(vq.map((x, j) => (j ? x - vq[j - 1] - voltPred(kv, iq[j] - iq[j - 1]) : x))),
  };
}

const voltPred = (kv, di) => Math.round((kv * di) / 1000);

function decodeWaveform(e) {
  const res = decRle(e.tr);
  const tMs = res.map((r, j) => (r + predTimeUs(e.tm, e.i0, e.pre, e.bucketUs, j)) / 1000);
  const di = riceDecode(e.i, e.n);
  const iq = new Array(e.n);
  for (let j = 0; j < e.n; j++) iq[j] = j ? iq[j - 1] + di[j] : di[j];
  const rv = riceDecode(e.v, e.n);
  const vq = new Array(e.n);
  for (let j = 0; j < e.n; j++) vq[j] = j ? vq[j - 1] + rv[j] + voltPred(e.kv, iq[j] - iq[j - 1]) : rv[j];
  const v = vq.map(unq(1000));
  const i = iq.map(unq(10));
  if (v.length !== e.n || i.length !== e.n || tMs.length !== e.n) throw new Error(`bbfx: waveform ${e.seq} length mismatch`);
  return { seq: e.seq, i0: e.i0, nStored: e.nStored, preIndex: e.pre, tMs, v, i };
}

/* ---------------------------------------------------------------- tables */
/** Rows of one key set, column by column; each column run-length or verbatim, whichever is shorter. */
function encodeTable(rows, name) {
  if (!rows.length) return { n: 0, cols: [], data: {} };
  const cols = Object.keys(rows[0]);
  const want = cols.join('\u0000');
  rows.forEach((r, k) => {
    if (Object.keys(r).join('\u0000') !== want) throw new Refusal('BAD_INPUT', `${name}[${k}] has a different column set`);
  });
  const data = {};
  for (const c of cols) {
    const vals = rows.map((r) => r[c]);
    for (const v of vals) {
      if (v !== null && typeof v === 'object') throw new Refusal('BAD_INPUT', `${name}.${c} holds a non-scalar`);
    }
    const rle = encRle(vals);
    data[c] = JSON.stringify(rle.r).length < JSON.stringify(vals).length ? { r: rle.r } : { v: vals };
  }
  return { n: rows.length, cols, data };
}

function decodeTable(t) {
  const out = [];
  const colVals = {};
  for (const c of t.cols) {
    const d = t.data[c];
    colVals[c] = d.r ? decRle({ n: t.n, r: d.r }) : d.v;
    if (colVals[c].length !== t.n) throw new Error(`bbfx: table column ${c} length mismatch`);
  }
  for (let k = 0; k < t.n; k++) {
    const row = {};
    for (const c of t.cols) row[c] = colVals[c][k];
    out.push(row);
  }
  return out;
}

/* -------------------------------------------------------------- refusals */
function findForbidden(obj, path) {
  if (Array.isArray(obj)) {
    for (let k = 0; k < obj.length; k++) {
      const hit = findForbidden(obj[k], `${path}[${k}]`);
      if (hit) return hit;
    }
  } else if (obj && typeof obj === 'object') {
    for (const k of Object.keys(obj)) {
      const low = k.toLowerCase();
      if (FORBIDDEN_KEYS.includes(low) || low.includes('owner') || low.includes('email')) return `${path}.${k}`;
      const hit = findForbidden(obj[k], `${path}.${k}`);
      if (hit) return hit;
    }
  }
  return null;
}

/** Throws a Refusal for anything plan B1.1 says the packer must refuse (budget is checked after encoding). */
function validatePackInput(input) {
  if (!input || input.format !== 'bbfx-input/1') throw new Refusal('BAD_INPUT', 'not a bbfx-input/1 document');
  if (typeof input.device !== 'string' || !input.device) throw new Refusal('BAD_INPUT', 'no device');
  if (EXCLUDED_DEVICES.includes(input.device)) throw new Refusal('EXCLUDED_DEVICE', `${input.device} is a simulator/bench identity`);
  if (input.source !== 'bb-read' && input.source !== 'export') throw new Refusal('BAD_INPUT', `source must be bb-read or export, not ${input.source}`);
  const forbidden = findForbidden(input, '$');
  if (forbidden) throw new Refusal('FORBIDDEN_COLUMN', `location/owner column ${forbidden}`);
  const b = input.battery;
  const pos = (x) => typeof x === 'number' && Number.isFinite(x) && x > 0;
  if (!b || !pos(b.rated_cca) || !pos(b.rated_ah) || ![0, 1, 2, 3].includes(b.chemistry) || typeof b.id !== 'string') {
    throw new Refusal('NO_RATINGS', `${input.device} has no battery with chemistry, rated CCA and rated Ah`);
  }
  const trueTime = (t) => Number.isSafeInteger(t) && t >= MIN_TRUE_EPOCH_S;
  if (!Array.isArray(input.samples) || !input.samples.length) throw new Refusal('BAD_INPUT', 'no samples');
  input.samples.forEach((r, k) => {
    if (!trueTime(r[0])) throw new Refusal('NO_TRUE_CLOCK', `samples[${k}] has no true-clock time (${r[0]})`);
    if (!Number.isSafeInteger(r[1])) throw new Refusal('BAD_INPUT', `samples[${k}] has no board time`);
    if (k && r[0] < input.samples[k - 1][0]) throw new Refusal('BAD_INPUT', `samples[${k}] is out of time order`);
    if (!Number.isSafeInteger(r[6]) || r[6] < 0) throw new Refusal('BAD_INPUT', `samples[${k}] has no dq bits`);
  });
  (input.cranks || []).forEach((c, k) => {
    if (!c.ctx || !trueTime(c.ctx.epochTrueS)) throw new Refusal('NO_TRUE_CLOCK', `cranks[${k}] (seq ${c.row && c.row.seq}) has no true-clock time`);
  });
  (input.ocvReadings || []).forEach((o, k) => {
    if (!trueTime(o.epoch_true_s)) throw new Refusal('NO_TRUE_CLOCK', `ocvReadings[${k}] has no true-clock time`);
  });
  const bySec = input.pulled_at_by_section;
  if (bySec != null && (typeof bySec !== 'object' || Object.values(bySec).some((x) => typeof x !== 'string' || !x))) {
    throw new Refusal('BAD_INPUT', 'pulled_at_by_section must map each section to a pull time');
  }
  const dropped = input.dropped;
  if (dropped != null && Object.values(dropped).some((x) => !Number.isSafeInteger(x) || x < 0)) {
    throw new Refusal('BAD_INPUT', 'dropped counts must be whole numbers');
  }
  const p = input.period;
  if (!p || !trueTime(p.from_s) || !trueTime(p.to_s) || p.to_s < p.from_s) throw new Refusal('BAD_INPUT', 'bad period');
  if (p.to_s - p.from_s > BUDGET.maxPeriodDays * 86400) {
    throw new Refusal('PERIOD_TOO_LONG', `${((p.to_s - p.from_s) / 86400).toFixed(1)} days > ${BUDGET.maxPeriodDays}`);
  }
}

/** sizes: {jsonBytes, gzBytes, waveformsGzBytes}; otherGzBytes: the fixtures already in the manifest. */
function checkBudget(sizes, otherGzBytes) {
  if (sizes.gzBytes > BUDGET.gzBytesMax) throw new Refusal('OVER_BUDGET', `gz ${sizes.gzBytes} B > ${BUDGET.gzBytesMax}`);
  if (sizes.jsonBytes > BUDGET.jsonBytesMax) throw new Refusal('OVER_BUDGET', `decoded JSON ${sizes.jsonBytes} B > ${BUDGET.jsonBytesMax}`);
  if (sizes.waveformsGzBytes > BUDGET.waveformsGzBytesMax) {
    throw new Refusal('OVER_BUDGET', `waveforms gz ${sizes.waveformsGzBytes} B > ${BUDGET.waveformsGzBytesMax}`);
  }
  if ((otherGzBytes || 0) + sizes.gzBytes > BUDGET.totalGzBytesMax) {
    throw new Refusal('OVER_BUDGET', `all fixtures ${(otherGzBytes || 0) + sizes.gzBytes} B > ${BUDGET.totalGzBytesMax}`);
  }
}

/* ------------------------------------------------------------ the file */
const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const gzip = (text) => zlib.gzipSync(Buffer.from(text, 'utf8'), { level: 9 });
const gunzip = (buf) => zlib.gunzipSync(buf).toString('utf8');

function deepEqual(a, b, path) {
  if (a === b) return null;
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) return null;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${path}: length ${a.length} != ${b.length}`;
    for (let k = 0; k < a.length; k++) {
      const d = deepEqual(a[k], b[k], `${path}[${k}]`);
      if (d) return d;
    }
    return null;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.join(',') !== kb.join(',')) return `${path}: keys ${ka.join(',')} != ${kb.join(',')}`;
    for (const k of ka) {
      const d = deepEqual(a[k], b[k], `${path}.${k}`);
      if (d) return d;
    }
    return null;
  }
  return `${path}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`;
}

/** The body decoded back to the pack input's own shapes (what the round-trip check compares). */
function decodeBodyToInput(body) {
  const c = decodeSamplesColumns(body.samples);
  const samples = new Array(body.samples.n);
  for (let k = 0; k < body.samples.n; k++) samples[k] = [c.t[k], c.t[k] - c.tb[k], c.v[k], c.i[k], c.T[k], c.soc[k], c.dq[k]];
  const waveforms = body.waveforms.map((e) => {
    const w = decodeWaveform(e);
    return { seq: w.seq, i0: w.i0, nStored: w.nStored, points: w.tMs.map((t, j) => [t, w.v[j], w.i[j]]), preIndex: w.preIndex };
  });
  return { samples, cranks: body.cranks, waveforms, estimator: decodeTable(body.estimator),
    calibration: body.calibration, ocvReadings: body.ocvReadings, annotations: body.annotations };
}

const UNITS = Object.freeze({
  samples: 't epoch s TRUE clock; tb = t - board epoch; v mV; i 0.1 A; T 1/16 degC decoded to the logged 2-decimal value; soc per mil; dq plan 4.2 bits',
  waveforms: 'tMs = (residual + prediction) / 1000, prediction "exact" = (i0 + j - pre) * bucketUs, "ms" = that rounded to whole ms, "none" = 0; i 0.1 A increments; v mV, increment minus round(kv * di / 1000); both adaptive Rice, base64',
  clocks: 'samples, cranks ctx.epochTrueS and ocvReadings epoch_true_s are the TRUE clock; estimator read_at and calibration read_at are the PHONE clock; crank row.epoch_s and ocv epoch_s are the BOARD clock as stored',
  annotations: 'from_s inclusive, to_s exclusive, null = still open at the pull; TRUE clock except CLOCK_SHIFTED, which is on the BOARD clock (params.offset_s is added)',
  annotations_authority: 'the row dq bits are authoritative. GROUND_TEST, EARLY_FW_ERA, CLOCK_UNRELIABLE and BOOT_BURST hold exactly their rows; INTERLEAVED, MULTISTREAM_WINDOW, RAIL, BENCH, TEMP_FROZEN and TEMP_INVALID are summaries of row runs (INTERLEAVED merges dropped rows 130 s apart, so its intervals also cover kept rows): exclude by the bit, not by the interval',
  clock_shift: 'rows, crank ctx.epochTrueS and ocv epoch_true_s ALREADY carry the true clock and the CLOCK_SHIFTED bit: never re-apply the annotation to them. Re-timing a board epoch b from the annotation: b + offset_s for from_s <= b < to_s, EXCEPT a row of the pre-reboot stream (b < params.old_stream_board_to and soc == params.old_stream_soc), whose clock was right',
  pulled_at: 'pulled_at names the pull of the sample series; pulled_at_by_section gives each section its own pull time (a table re-pulled later differs). row_counts.waveforms_dropped_* count stored waveforms not packed: no_crank = no crank record in the crank pull, empty_window = no point in [-50, +500] ms',
});

/** input (bbfx-input/1, from build_dataset.py) -> {text, header}. Refuses rather than writes anything lossy. */
function encodeFixture(input) {
  validatePackInput(input);
  const crankBySeq = new Map((input.cranks || []).map((c) => [c.row.seq, c.row]));
  const body = {
    samples: encodeSamples(input.samples),
    cranks: input.cranks || [],
    waveforms: (input.waveforms || []).map((w) => {
      const cr = crankBySeq.get(w.seq);
      if (!cr) throw new Refusal('BAD_INPUT', `waveform ${w.seq} has no crank record`);
      return encodeWaveform(w, cr.bucket_ms);
    }),
    estimator: encodeTable(input.estimator || [], 'estimator'),
    calibration: input.calibration || [],
    ocvReadings: input.ocvReadings || [],
    annotations: input.annotations || [],
  };
  const back = decodeBodyToInput(body);
  const want = { samples: input.samples, cranks: input.cranks || [], waveforms: (input.waveforms || []).map((w) => ({
    seq: w.seq, i0: w.i0, nStored: w.nStored, points: w.points, preIndex: w.preIndex == null ? null : w.preIndex })),
  estimator: input.estimator || [], calibration: input.calibration || [], ocvReadings: input.ocvReadings || [],
  annotations: input.annotations || [] };
  const diff = deepEqual(back, want, '$');
  if (diff) throw new Refusal('LOSSY', `decode(encode(rows)) != rows at ${diff}`);
  const bodyText = JSON.stringify(body);
  const dqCounts = {};
  for (const [k, bit] of Object.entries(DQ_BITS)) dqCounts[k] = input.samples.reduce((n, r) => n + (r[6] & bit ? 1 : 0), 0);
  const header = {
    format: FORMAT,
    device: input.device,
    battery: { id: input.battery.id, chemistry: input.battery.chemistry, rated_cca: input.battery.rated_cca,
      rated_ah: input.battery.rated_ah, installed_at: input.battery.installed_at == null ? null : input.battery.installed_at },
    vehicle: { make_model_year: (input.vehicle && input.vehicle.make_model_year) || '' },
    source: input.source,
    pulled_at: input.pulled_at,
    pulled_at_by_section: input.pulled_at_by_section == null ? null : { ...input.pulled_at_by_section },
    period: { from_s: input.period.from_s, to_s: input.period.to_s },
    row_counts: {
      samples: input.samples.length,
      samples_kept: input.samples.reduce((n, r) => n + (r[6] & NOT_KEPT ? 0 : 1), 0),
      cranks: body.cranks.length, waveforms: body.waveforms.length,
      waveform_points: body.waveforms.reduce((n, w) => n + w.n, 0),
      estimator: body.estimator.n, calibration: body.calibration.length, ocvReadings: body.ocvReadings.length,
      annotations: body.annotations.length,
      waveforms_dropped_no_crank: (input.dropped && input.dropped.waveforms_no_crank) || 0,
      waveforms_dropped_empty_window: (input.dropped && input.dropped.waveforms_empty_window) || 0,
    },
    dq_counts: dqCounts,
    firmware_timeline: input.firmware_timeline || [],
    units: UNITS,
    sha256_rows: sha256(bodyText),
  };
  const text = JSON.stringify({ header, ...body });
  return { text, header, body };
}

function fixtureFileName(header) {
  const d = (s) => new Date(s * 1000).toISOString().slice(0, 10).replace(/-/g, '');
  return `${header.device}_${d(header.period.from_s)}_${d(header.period.to_s)}.bbfx.json.gz`;
}

/** Parse a decompressed fixture and check its body against header.sha256_rows. Returns {header, body}. */
function parseFixtureText(text) {
  const obj = JSON.parse(text);
  if (!obj || !obj.header || obj.header.format !== FORMAT) throw new Error(`bbfx: not a ${FORMAT} file`);
  const { header, ...body } = obj;
  const got = sha256(JSON.stringify(body));
  if (got !== header.sha256_rows) throw new Error(`bbfx: body sha256 ${got} != header.sha256_rows ${header.sha256_rows}`);
  return { header, body };
}

/** The fixture with every section decoded to rows (the codec's own shapes; load.ts maps them to app types). */
function decodeFixture(text) {
  const { header, body } = parseFixtureText(text);
  return {
    header,
    samples: decodeSamples(body.samples),
    cranks: body.cranks,
    waveforms: body.waveforms.map(decodeWaveform),
    estimator: decodeTable(body.estimator),
    calibration: body.calibration,
    ocvReadings: body.ocvReadings,
    annotations: body.annotations,
  };
}

module.exports = {
  FORMAT, MANIFEST_FORMAT, BUDGET, DQ_BITS, TEMP_NOT_MEASURED, NOT_KEPT, EXCLUDED_DEVICES, FORBIDDEN_KEYS,
  MIN_TRUE_EPOCH_S, Refusal,
  vlqEncode, vlqDecode, riceEncode, riceDecode, encInts, decInts, encRle, decRle, quantise, quantiseTemp, tempFrom16,
  encodeSamples, decodeSamples, encodeWaveform, decodeWaveform, encodeTable, decodeTable,
  findForbidden, validatePackInput, checkBudget, sha256, gzip, gunzip, deepEqual,
  encodeFixture, fixtureFileName, parseFixtureText, decodeFixture,
};
