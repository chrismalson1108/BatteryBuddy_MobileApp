'use strict';
/**
 * The canonical rows of the cross-repo shared vectors (plan B2.4, __tests__/fixtures/shared/*.json).
 *
 * ONE definition, used by the emitter (scripts/backtest/emit-firmware-vectors.mjs, through createRequire)
 * and by the jest suites (__tests__/sharedVectors.test.ts, __tests__/ocvStretchVerdicts.test.ts). The
 * firmware's scripts/check_shared_vectors.py is a SECOND, independent implementation in Python, and the
 * firmware's test/*_vectors.cpp hash the same text (test/shared_vectors.h). So the sha256 a file carries
 * is checked three ways: here, in Python, and in C++.
 *
 * ⚠️ INTEGERS AND FIXED WORDS ONLY. A canonical line never contains a formatted decimal: every voltage is
 * an integer number of millivolts or microvolts (or the IEEE-754 float32 bit pattern of a value the board
 * itself produced), every current milliamps or deci-amps, every time whole seconds. Shortest-round-trip
 * float printing differs between JavaScript, Python and C++; integers do not. The JSON may carry the
 * derived doubles beside them for readability, but only what is written here is hashed.
 *
 * Plain CommonJS so node runs it without a transpiler and jest's babel transform takes it as is. Types
 * are in sharedCanon.d.ts.
 */
const crypto = require('crypto');

const FORMATS = Object.freeze({
  stretches: 'bb-shared/ocvStretchVerdicts_733a/1',
  windows: 'bb-shared/ocvWindowVectors/1',
  crankR: 'bb-shared/crankRVectors/1',
  tempStuck: 'bb-shared/tempStuckVectors/1',
  railSlice: 'bb-shared/railSliceVectors/1',
  crankGate: 'bb-shared/crankGateVectors/1',
});

const FILES = Object.freeze({
  [FORMATS.stretches]: 'ocvStretchVerdicts_733a.json',
  [FORMATS.windows]: 'ocvWindowVectors.json',
  [FORMATS.crankR]: 'crankRVectors.json',
  [FORMATS.tempStuck]: 'tempStuckVectors.json',
  [FORMATS.railSlice]: 'railSliceVectors.json',
  [FORMATS.crankGate]: 'crankGateVectors.json',
});

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The IEEE-754 single-precision bit pattern of x, as 0x%08x (the board's own float, exactly). */
function f32hex(x) {
  const b = new DataView(new ArrayBuffer(4));
  b.setFloat32(0, x);
  return '0x' + b.getUint32(0).toString(16).padStart(8, '0');
}
/** The float32 a bit pattern denotes, widened to a double. */
function fromF32hex(h) {
  const b = new DataView(new ArrayBuffer(4));
  b.setUint32(0, parseInt(h, 16));
  return b.getFloat32(0);
}

function int(x, what) {
  if (!Number.isInteger(x)) throw new Error(`canonical: ${what} is not an integer (${x})`);
  return String(x);
}
const opt = (x, what) => (x == null ? '-' : int(x, what));
const word = (s, what) => {
  if (typeof s !== 'string' || !/^[a-z0-9:.-]+$/i.test(s)) throw new Error(`canonical: ${what} is not a plain word (${s})`);
  return s;
};
const hex = (s, what) => {
  if (typeof s !== 'string' || !/^0x[0-9a-f]{8}$/.test(s)) throw new Error(`canonical: ${what} is not a float32 pattern (${s})`);
  return s;
};

function stretchLines(doc) {
  const out = [doc.format, `cut,${int(doc.source.cutBoardS, 'cut')}`];
  for (const r of doc.rows) {
    const b65 = r.board65 ? `${int(r.board65.method, 'method')}:${hex(r.board65.voltsF32, 'b65')}` : '-';
    const b12 = r.board12 ? hex(r.board12.voltsF32, 'b12') : '-';
    out.push([
      'S', int(r.q0, 'q0'), int(r.endS, 'endS'),
      ...r.n.map((x) => int(x, 'n')), ...r.sumMv.map((x) => int(x, 'sumMv')),
      word(r.verdict, 'verdict'), opt(r.engineStopS, 'engineStopS'), opt(r.v12Uv, 'v12Uv'), b65, b12,
    ].join(','));
  }
  return out;
}

function windowLines(doc) {
  const out = [doc.format];
  for (const b of doc.boardReadings) {
    out.push(['B', int(b.epoch, 'epoch'), int(b.method, 'method'), hex(b.v0F32, 'v0'), hex(b.v1F32, 'v1'),
      hex(b.v2F32, 'v2'), hex(b.voltsF32, 'volts'), int(b.restedS, 'restedS'), word(b.verdict, 'verdict')].join(','));
  }
  for (const r of doc.refused) {
    out.push(['R', int(r.q0, 'q0'), ...r.n.map((x) => int(x, 'n')), ...r.sumMv.map((x) => int(x, 'sumMv')),
      word(r.verdict, 'verdict'), word(r.why, 'why')].join(','));
  }
  const g = doc.drain;
  out.push(['DP', int(g.vinfUv, 'vinf'), int(g.tauS, 'tau'), int(g.sampleEveryS, 'every')].join(','));
  for (const d of g.points) {
    out.push(['D', int(d.ampMv, 'amp'), int(d.sign, 'sign'), int(d.slopeDeciMvPerPct, 'slope'), int(d.drainMa, 'I'),
      int(d.capacityAh, 'Ah'), word(d.verdict, 'verdict')].join(','));
  }
  return out;
}

function crankLines(doc) {
  const out = [doc.format];
  for (const c of doc.dip) {
    out.push(['C', int(c.seq, 'seq'), int(c.vRestUv, 'vRest'), int(c.vMinUv, 'vMin'), int(c.iAtVminMa, 'i'),
      opt(c.rIntUohm, 'rInt'), opt(c.captureRev, 'rev')].join(','));
  }
  for (const p of doc.preCurrent) {
    out.push(['P', int(p.seq, 'seq'), int(p.vRestUv, 'vRest'), int(p.vMinUv, 'vMin'), int(p.iAtVminMa, 'i'),
      int(p.rIntUohm, 'rInt'), int(p.prePoints, 'pre'), int(p.take, 'take'), int(p.sumVmv, 'sumV'), int(p.sumIda, 'sumI')].join(','));
  }
  const w = doc.named.post031;
  out.push(['W', int(w.seq, 'seq'), int(w.prePoints, 'pre'), w.vMv.map((x) => int(x, 'vMv')).join(';'),
    w.iDa.map((x) => int(x, 'iDa')).join(';')].join(','));
  out.push(['N', int(doc.named.single, 'single'), ...doc.named.pair.map((x) => int(x, 'pair')), int(w.seq, 'post031')].join(','));
  return out;
}

function tempRow(tag, r) {
  return [tag, int(r.t, 't'), int(r.tBoard, 'tBoard'), opt(r.count, 'count'), int(r.mv, 'mv')].join(',');
}
function tempLines(doc) {
  const out = [doc.format];
  for (const r of doc.freeze.rows) out.push(tempRow('F', r));
  out.push(['FE', int(doc.freeze.freezeStartT, 'freezeStart'), int(doc.freeze.firmwareTripT, 'fwTrip'),
    int(doc.freeze.appFlagT, 'appFlag')].join(','));
  for (const run of doc.natural) {
    out.push(['NR', word(run.id, 'id'), int(run.runFromT, 'from'), int(run.runToT, 'to'), int(run.count, 'count')].join(','));
    for (const r of run.rows) out.push(tempRow('N', r));
  }
  return out;
}

function railLines(doc) {
  const out = [doc.format, `fs,${int(doc.fullScaleA, 'fs')}`];
  for (const r of doc.rows) {
    out.push(['S', int(r.t, 't'), int(r.tBoard, 'tBoard'), int(r.mv, 'mv'), int(r.da, 'da'), int(r.dq, 'dq')].join(','));
  }
  return out;
}

/**
 * crankGateVectors (plan B4.7, the #79 vector B2.4 deferred so no vector ever asserted the sign-blind bug):
 * every stored crank record on both boards as the firmware's CrankGate.h gate() sees it - the device, seq,
 * i_at_vmin in milliamps, v_rest and v_min in microvolts - and the verdict the 0.34.0 gate gives.
 */
function crankGateLines(doc) {
  const out = [doc.format];
  for (const r of doc.records) {
    out.push(['G', word(r.device, 'device'), int(r.seq, 'seq'), int(r.iAtVminMa, 'i'), int(r.vRestUv, 'vRest'),
      int(r.vMinUv, 'vMin'), word(r.verdict, 'verdict')].join(','));
  }
  return out;
}

const BUILDERS = Object.freeze({
  [FORMATS.stretches]: stretchLines,
  [FORMATS.windows]: windowLines,
  [FORMATS.crankR]: crankLines,
  [FORMATS.tempStuck]: tempLines,
  [FORMATS.railSlice]: railLines,
  [FORMATS.crankGate]: crankGateLines,
});

/** The canonical text of one shared file: its lines, each ended by "\n". */
function canonicalText(doc) {
  const b = BUILDERS[doc && doc.format];
  if (!b) throw new Error(`canonical: unknown shared format ${doc && doc.format}`);
  return b(doc).map((l) => `${l}\n`).join('');
}

function canonicalSha(doc) {
  return sha256(canonicalText(doc));
}

module.exports = { FORMATS, FILES, sha256, f32hex, fromF32hex, canonicalText, canonicalSha };
