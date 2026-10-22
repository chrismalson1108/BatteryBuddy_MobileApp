#!/usr/bin/env node
/**
 * Emit the cross-repo shared vectors (plan B2.4) from B1.1's real-data fixture.
 *
 *   node scripts/backtest/emit-firmware-vectors.mjs [--raw <B1.1 raw pull dir>] [--analysis <stretch_733a.json>]
 *        [--fw <firmware checkout>] [--check]
 *
 * Writes __tests__/fixtures/shared/{ocvStretchVerdicts_733a, ocvWindowVectors, crankRVectors, tempStuckVectors,
 * railSliceVectors, crankGateVectors}.json, each with the sha256 of its canonical rows
 * (test-support/backtest/sharedCanon.js). crankGateVectors (plan B4.7) is built from BOTH boards' fixtures.
 * With --fw it also writes <fw>/test/shared_vectors.h: the same canonical text as C string literals, which the
 * firmware's host suites parse and hash (they declare `static const char* kSharedSha`), and which the
 * firmware's scripts/check_shared_vectors.py compares against this repo.
 *
 *   --raw       the raw bb-read pull B1.1 built the fixture from (artifacts/build/B1.1_raw). Needed only for
 *               crankRVectors: the fixture keeps [-50, +500] ms of each waveform, while the board's pre-crank
 *               current is the mean of the EARLIEST QUARTER of its 250 ms pre-trigger window (RestWindow.h
 *               restFromPreWindow), which only the full stored record has. Its files are checked against
 *               scripts/backtest/raw_pull_20261020T190429Z.sha256 first. Without --raw the committed
 *               crankRVectors.json is kept as it is.
 *   --analysis  analysis/ocv/stretch_733a.json, the uncommitted script output the 96 verdicts were first
 *               quoted from. When given, every stretch must match it (start, counts, verdict, window means
 *               within 2 ulp) or nothing is written.
 *   --check     build everything in memory and compare with the committed files; exit 1 on any difference.
 *
 * Every number here is computed from the fixture's rows by the rules written below. The verdict rule is a
 * port of the ANALYSIS script (analysis/ocv/scripts/verdict.py), deliberately not an import of the app's
 * restReadings.boardVerdict, so the jest suite compares two implementations rather than one with itself.
 *
 * ⚠️ LABELS. Every value in these files is an IN-SAMPLE REGRESSION PIN on one car's data (733a): it pins
 * that the app and the firmware decide the same real inputs the same way, and that neither drifts. None of
 * it is accuracy evidence and none may be quoted as such.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const codec = require(path.join(ROOT, 'test-support', 'backtest', 'bbfxCodec.js'));
const canon = require(path.join(ROOT, 'test-support', 'backtest', 'sharedCanon.js'));

const FIXTURE_DIR = path.join(ROOT, '__tests__', 'fixtures', 'backtest');
const SHARED_DIR = path.join(ROOT, '__tests__', 'fixtures', 'shared');
const FIXTURE = '441d644f733a_20260929_20261020.bbfx.json.gz';
const FIXTURE_7402 = '441d644f7402_20260925_20261002.bbfx.json.gz';
const RAW_SHA_FILE = path.join(ROOT, 'scripts', 'backtest', 'raw_pull_20261020T190429Z.sha256');

/* ------------------------------------------------------------------ constants (each one sourced) */
// The analysis' rule set (analysis/ocv/scripts/stretches.py + verdict.py), which is OcvWindows.h evaluate()
// before its 12-hour tier and the app's restReadings.boardVerdict, branch for branch.
const QUIET_A = 0.5;            // REST.currentThresholdA, OcvWindows' rest test
const CHARGING_V = 13.2;        // CHARGING_VOLTS / car::Thresholds::chargingVolts
const GAP_S = 1200;             // LOG_GAP_S
const MIN_PLAUSIBLE_V = 6.0;    // MIN_PLAUSIBLE_VOLTS
const WINDOWS_S = [[300, 1500], [1500, 2700], [2700, 3900]];   // OcvWindows kSettleMs..kW2EndMs
const MIN_STEP_V = 0.004;       // kMinFirstStepV / OCV_MIN_FIRST_STEP_V
const SETTLED_GROWTH_V = 0.0005; // kSettledGrowthV / OCV_SETTLED_GROWTH_V
const MAX_DECAY = 0.70;         // kMaxDecayRatio / OCV_MAX_DECAY_RATIO
// The end of the analysis pull the 96 were counted on (analysis/ocv/s733a.csv, last row, board clock
// 2026-10-19T21:11:47Z). The fixture runs to 10-20 18:23:51Z; the stretches after this are reported apart.
const CUT_BOARD_S = 1792444307;
// Post-drive: the stretch starts within the shutdown window of the engine stop (rests.json `shutdown`, 600 s).
const SHUTDOWN_S = 600;
// V(12 h): the dataset's canonical horizon value (analysis2/dataset README): the median of the quiet rows
// within +/-300 s of the target, null unless that window holds no load row and at least 3 quiet rows.
const H12_S = 43200;
const HORIZON_HALF_S = 300;
// TempStuck.h (firmware) and frozenTemp.ts (app), ported here to compute the expected trip/flag times.
const FW_ENGINE_STUCK_S = 30 * 60;
const FW_ANY_STUCK_S = 3 * 3600;
const FW_MAX_CREDIT_GAP_S = 60;
const APP_FROZEN_RUN_MIN_S = 2 * 3600;
const APP_FROZEN_ENGINE_MIN_S = 10 * 60;
const APP_SAME_TEMP_C = 0.02;
const APP_ENGINE_GAP_CAP_S = 5 * 60;
// The 10-18 sequence (board clock 10:50:00Z, the firmware's test/tempfilter_733a_fixture.h window start)
// and the start of the freeze (board 11:08:16Z, dataset fault 1).
const SEQ_FROM_BOARD_S = 1792320600;
const FREEZE_FROM_BOARD_S = 1792321696;
// The rail slice: true clock 2026-10-18T02:56:30Z..02:58:30Z (plan B2.4), both ends included.
const RAIL_FROM_S = 1792292190;
const RAIL_TO_S = 1792292310;
const FULL_SCALE_A = 1200;

/* ------------------------------------------------------------------ args */
function parseArgs(argv) {
  const a = { raw: null, analysis: null, fw: null, check: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--raw') a.raw = argv[++i];
    else if (k === '--analysis') a.analysis = argv[++i];
    else if (k === '--fw') a.fw = argv[++i];
    else if (k === '--check') a.check = true;
    else { console.error(`unknown argument ${k}`); process.exit(64); }
  }
  return a;
}

/* ------------------------------------------------------------------ helpers */
const mvOf = (v) => Math.round(v * 1000);
const median = (xs) => {
  const s = [...xs].sort((p, q) => p - q);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function loadFixture(name = FIXTURE) {
  const manifest = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, 'MANIFEST.json'), 'utf8'));
  const entry = manifest.files.find((f) => f.file === name);
  if (!entry) throw new Error(`${name} is not in MANIFEST.json`);
  const text = codec.gunzip(fs.readFileSync(path.join(FIXTURE_DIR, name)));
  if (codec.sha256(text) !== entry.sha256) throw new Error(`${name} does not match MANIFEST.json`);
  return { entry, fx: codec.decodeFixture(text) };
}

/** Estimate.h ocvFormula: the raw formula, NaN under the 1e-4 V denominator floor. */
function formula(v0, v1, v2) {
  const den = v0 - 2 * v1 + v2;
  if (Math.abs(den) < 1e-4) return NaN;
  return (v0 * v2 - v1 * v1) / den;
}
const inBand = (e) => Number.isFinite(e) && e >= 10.5 && e <= 13.5;
/** analysis/ocv/scripts/verdict.py ext(): Estimate.h ocvExtrapolate with both of its fallbacks to V2. */
function ext(v0, v1, v2) {
  const e = formula(v0, v1, v2);
  return inBand(e) ? e : v2;
}
/** analysis/ocv/scripts/verdict.py verdict(): the board's 65-minute rule, reasons in its own order. */
function verdict(v0, v1, v2) {
  const d1 = v1 - v0;
  const d2 = v2 - v1;
  if (Math.abs(d1) < MIN_STEP_V && Math.abs(d2) < MIN_STEP_V) {
    const same = d1 === 0 || d2 === 0 || (d1 > 0) === (d2 > 0);
    if (same && Math.abs(d2) <= Math.abs(d1) + SETTLED_GROWTH_V) return 'settled';
    return same ? 'refused:speeding-up' : 'refused:turned';
  }
  const e = ext(v0, v1, v2);
  if (!(e > 10 && e < 14)) return 'refused:band';
  if (Math.abs(d1) < MIN_STEP_V) return 'refused:first-step';
  if ((d1 > 0) !== (d2 > 0)) return 'refused:turned';
  if (!(Math.abs(d2) / Math.abs(d1) < MAX_DECAY)) return 'refused:not-slowing';
  if (!(d1 > 0 ? e >= v2 : e <= v2)) return 'refused:wrong-side';
  // B3.6 (firmware OcvWindows.h evaluate, app boardVerdict): e may be the V2 fallback, which is not a fit.
  // Checked last, so no other word moves; on every shared row this changes nothing (the fitted are true fits).
  if (!inBand(formula(v0, v1, v2))) return 'refused:band';
  return 'fitted';
}
const meanOf = (sumMv, n) => sumMv / (n * 1000);   // one correctly rounded division, identical in every language

/* ------------------------------------------------------------------ stretches (analysis/ocv/scripts/stretches.py) */
function boardRows(fx, cut) {
  return fx.samples
    .filter((s) => s.volts != null && s.volts >= MIN_PLAUSIBLE_V && (cut == null || s.board_epoch_s <= cut))
    .map((s) => ({ t: s.board_epoch_s, v: s.volts, a: s.amps ?? 0 }))
    .sort((p, q) => p.t - q.t);
}

function findStretches(rows) {
  const out = [];
  let s = null;
  let prev = null;
  for (const r of rows) {
    const brk = Math.abs(r.a) >= QUIET_A || r.v >= CHARGING_V || (prev && r.t - prev.t > GAP_S);
    if (brk) {
      if (s) out.push(s);
      s = null;
      if (Math.abs(r.a) < QUIET_A && r.v < CHARGING_V) s = [r];
    } else if (s == null) s = [r];
    else s.push(r);
    prev = r;
  }
  if (s) out.push(s);
  const res = [];
  for (const st of out) {
    const q0 = st[0].t;
    if (st[st.length - 1].t - q0 < 3900) continue;
    const n = [0, 0, 0];
    const sumMv = [0, 0, 0];
    for (const r of st) {
      const dt = r.t - q0;
      for (let i = 0; i < 3; i++) if (dt >= WINDOWS_S[i][0] && dt < WINDOWS_S[i][1]) { n[i]++; sumMv[i] += mvOf(r.v); }
    }
    if (Math.min(...n) === 0) continue;
    const v = [0, 1, 2].map((i) => meanOf(sumMv[i], n[i]));
    res.push({ q0, endS: st[st.length - 1].t, n, sumMv, v, verdict: verdict(...v) });
  }
  return res;
}

function lowerBound(rows, t) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (rows[m].t < t) lo = m + 1; else hi = m; }
  return lo;
}

/** The rest's first row when an engine row precedes the stretch with no log hole in between; else null. */
function engineStop(rows, q0) {
  const i = lowerBound(rows, q0);
  for (let j = i - 1; j >= 0; j--) {
    if (rows[j + 1].t - rows[j].t > GAP_S) return null;
    if (rows[j].v >= CHARGING_V) return rows[j + 1].t;
  }
  return null;
}

/** V(12 h) after the stop, in microvolts, by the dataset's canonical horizon rule; null where it does not exist. */
function v12Uv(rows, stop) {
  if (stop == null) return null;
  const tt = stop + H12_S;
  let k = lowerBound(rows, stop);
  while (k < rows.length && rows[k].t <= tt + HORIZON_HALF_S) {
    if (rows[k].v >= CHARGING_V) return null;
    if (k > 0 && rows[k].t > stop && rows[k].t - rows[k - 1].t > GAP_S) return null;
    k++;
  }
  if (k >= rows.length) return null;          // the log ends inside the window
  const w = rows.slice(lowerBound(rows, tt - HORIZON_HALF_S), lowerBound(rows, tt + HORIZON_HALF_S + 1));
  if (w.length < 3 || w.some((r) => Math.abs(r.a) >= QUIET_A)) return null;
  return Math.round(median(w.map((r) => mvOf(r.v))) * 1000);
}

/** The board's own OCV readings: distinct (last_ocv_epoch, ocv_method) across every estimator read. */
function boardReadings(fx) {
  const seen = new Map();
  for (const r of fx.estimator) {
    if (!r.last_ocv_epoch || !r.ocv_method) continue;
    const k = `${r.last_ocv_epoch}:${r.ocv_method}`;
    if (!seen.has(k)) seen.set(k, r);
  }
  return [...seen.values()].sort((p, q) => p.last_ocv_epoch - q.last_ocv_epoch).map((r) => ({
    epoch: r.last_ocv_epoch, epochTrue: r.last_ocv_epoch_true_s, method: r.ocv_method,
    volts: r.last_ocv_volts, voltsF32: canon.f32hex(r.last_ocv_volts),
    v0: r.ocv_v0, v1: r.ocv_v1, v2: r.ocv_v2,
    v0F32: canon.f32hex(r.ocv_v0), v1F32: canon.f32hex(r.ocv_v1), v2F32: canon.f32hex(r.ocv_v2),
    extrapolated: r.ocv_extrapolated, restedS: r.last_ocv_rested_s, tempC: r.last_ocv_temp_c,
    tempFrozen: Boolean(r.last_ocv_temp_frozen),
  }));
}

function buildStretches(fx, entry, analysisPath) {
  const rows = boardRows(fx, CUT_BOARD_S);
  const st = findStretches(rows);
  const pub = boardReadings(fx);
  const out = st.map((s) => {
    const stop = engineStop(rows, s.q0);
    const m65 = pub.find((p) => Math.abs(p.epoch - p.restedS - s.q0) <= 600 && (p.method === 1 || p.method === 3));
    const m12 = pub.find((p) => p.method === 2 && Math.abs(p.epoch - H12_S - s.q0) <= 600);
    return {
      q0: s.q0, endS: s.endS, n: s.n, sumMv: s.sumMv, v: s.v, verdict: s.verdict,
      engineStopS: stop, sinceStopS: stop == null ? null : s.q0 - stop,
      postDrive: stop != null && s.q0 - stop <= SHUTDOWN_S,
      v12Uv: v12Uv(rows, stop),
      board65: m65 ? { epoch: m65.epoch, method: m65.method, volts: m65.volts, voltsF32: m65.voltsF32 } : null,
      board12: m12 ? { epoch: m12.epoch, volts: m12.volts, voltsF32: m12.voltsF32 } : null,
    };
  });
  const counts = {};
  for (const r of out) counts[r.verdict] = (counts[r.verdict] ?? 0) + 1;

  let analysis = null;
  if (analysisPath) {
    const ref = JSON.parse(fs.readFileSync(analysisPath, 'utf8'));
    if (ref.length !== out.length) throw new Error(`analysis has ${ref.length} stretches, the fixture gives ${out.length}`);
    let maxDiff = 0;
    let ulps = 0;
    ref.forEach((a, k) => {
      const b = out[k];
      if (a.q0 !== b.q0 || a.verdict !== b.verdict || a.n.join() !== b.n.join()) {
        throw new Error(`stretch ${k}: analysis ${a.q0}/${a.verdict}/${a.n} vs fixture ${b.q0}/${b.verdict}/${b.n}`);
      }
      if (Boolean(a.board) !== Boolean(b.board65) || Boolean(a.board12) !== Boolean(b.board12)) {
        throw new Error(`stretch ${b.q0}: board reading match differs from the analysis`);
      }
      a.raw.forEach((x, i) => {
        const d = Math.abs(x - b.v[i]);
        if (d > 0) ulps++;
        maxDiff = Math.max(maxDiff, d);
      });
    });
    if (maxDiff > 4e-15) throw new Error(`window means differ from the analysis by ${maxDiff} V`);
    analysis = {
      file: 'analysis/ocv/stretch_733a.json (job cache 20261020-111054-48cf, not committed)',
      sha256: sha256File(analysisPath),
      stretchesAgree: out.length,
      verdictsAgree: out.length,
      windowMeansNotBitEqual: ulps,
      windowMeansMaxDiffV: maxDiff,
    };
  }

  // The whole fixture, past the analysis cut, for the record (two row conventions).
  const allBoard = findStretches(boardRows(fx, null));
  const keptTrue = findStretches(fx.samples
    .filter((s) => (s.dq & codec.NOT_KEPT) === 0 && s.volts != null && s.volts >= MIN_PLAUSIBLE_V)
    .map((s) => ({ t: s.epoch_s, v: s.volts, a: s.amps ?? 0 }))
    .sort((p, q) => p.t - q.t));
  const tally = (xs) => xs.reduce((m, r) => ({ ...m, [r.verdict]: (m[r.verdict] ?? 0) + 1 }), {});

  return {
    format: canon.FORMATS.stretches,
    _note: [
      'IN-SAMPLE REGRESSION PINS on one car (441d644f733a), not accuracy evidence. They pin that the app (restReadings.boardVerdict, ocvFit.looksLikeRelaxation / cdrWorkings) and the firmware (OcvWindows.h evaluate / looksLikeRelaxation) decide the same 96 real window triples the same way.',
      'Built by scripts/backtest/emit-firmware-vectors.mjs from B1.1\'s fixture (source.fixtureSha256 is its MANIFEST sha256). The verdict here is the ANALYSIS rule (analysis/ocv/scripts/verdict.py, ported in the emitter), not the app\'s code.',
      'Rows: every stored sample row with volts >= 6, on the BOARD clock, INTERLEAVED rows included, up to source.cutBoardS - exactly the row set the analysis counted (analysis/ocv/s733a.csv). A quiet stretch is a run of rows with |I| < 0.5 A and V < 13.2 V and no gap over 1200 s; one of 65 min or more gives windows [5,25), [25,45), [45,65) min from its first row.',
      'Window means are sumMv / (n * 1000): integer millivolt sums, one correctly rounded division. The analysis\' statistics.mean values agree within 2 ulp (source.analysis).',
      'engineStopS: the first row of the rest when a row at 13.2 V or more precedes the stretch with no log hole; postDrive: the stretch starts within 600 s of it. v12Uv: the dataset\'s canonical V at 12 h after that stop (median of the quiet rows within +/-300 s, no load row, at least 3 rows, the rest unbroken), in microvolts, board clock and these rows.',
      'board65 / board12: the board\'s own reading of that stretch (stretches.py matching: a 65-minute reading whose rest start is within 600 s of q0; a 12-hour reading 43200 s after q0 within 600 s), with its float32 bit pattern.',
    ],
    source: {
      fixture: FIXTURE, fixtureSha256: entry.sha256, device: '441d644f733a', clock: 'board', cutBoardS: CUT_BOARD_S,
      analysis,
    },
    counts,
    rows: out,
    wholeFixture: {
      _note: 'The same rule over the whole fixture (to 2026-10-20T18:23:51Z), for the record: on the board clock with every row, and on the true clock with the kept rows (the dataset convention). Not part of the 96.',
      boardClockAllRows: { stretches: allBoard.length, counts: tally(allBoard) },
      trueClockKeptRows: { stretches: keptTrue.length, counts: tally(keptTrue) },
    },
  };
}

/* ------------------------------------------------------------------ ocvWindowVectors */
function pickRefused(rows) {
  const byWhy = (w) => rows.filter((r) => r.verdict === w);
  const k = (r) => Math.abs(r.v[2] - r.v[1]) / Math.abs(r.v[1] - r.v[0]);
  const d1 = (r) => Math.abs(r.v[1] - r.v[0]);
  const sel = [
    ...byWhy('refused:turned').map((r) => ({ r, why: 'all-turned' })),
    ...byWhy('refused:speeding-up').map((r) => ({ r, why: 'all-speeding-up' })),
    ...byWhy('refused:first-step').sort((a, b) => d1(b) - d1(a) || a.q0 - b.q0).slice(0, 4)
      .map((r) => ({ r, why: 'first-step-largest-d1' })),
    ...byWhy('refused:not-slowing').sort((a, b) => k(a) - k(b) || a.q0 - b.q0).slice(0, 5)
      .map((r) => ({ r, why: 'not-slowing-smallest-k' })),
  ];
  return sel.sort((a, b) => a.r.q0 - b.r.q0)
    .map(({ r, why }) => ({ q0: r.q0, n: r.n, sumMv: r.sumMv, v: r.v, verdict: r.verdict, why }));
}

/** The drain perturbation (plan B2.4, OCV-9): window means of a single exponential plus a linear drain, 1 Hz. */
function drainWindows(vinf, ampV, sign, tauS, slopeMvPerPct, drainA, capAh) {
  const v = [];
  for (const [a, b] of WINDOWS_S) {
    let s = 0;
    for (let t = a; t < b; t++) {
      s += vinf - sign * ampV * Math.exp(-t / tauS) - (slopeMvPerPct / 1000) * 100 * (drainA * t / 3600) / capAh;
    }
    v.push(s / (b - a));
  }
  return v;
}

function buildWindows(fx, entry, stretches) {
  const pub = boardReadings(fx).map((b) => {
    const f = (h) => canon.fromF32hex(h);
    return { ...b, verdict: verdict(f(b.v0F32), f(b.v1F32), f(b.v2F32)) };
  });
  const points = [];
  const VINF_UV = 12351400;
  const TAU_S = 1080;
  for (const ampMv of [300, 30, 10]) for (const sign of [1, -1]) for (const slope of [76, 105]) {
    for (const drainMa of [0, 50, 100, 300]) for (const capacityAh of [35, 50, 100]) {
      const w = drainWindows(VINF_UV / 1e6, ampMv / 1000, sign, TAU_S, slope / 10, drainMa / 1000, capacityAh);
      points.push({ ampMv, sign, slopeDeciMvPerPct: slope, drainMa, capacityAh, v: w, verdict: verdict(...w), fitV: ext(...w) });
    }
  }
  return {
    format: canon.FORMATS.windows,
    _note: [
      'IN-SAMPLE REGRESSION PINS (boardReadings, refused) and SYNTHETIC properties (drain), not accuracy evidence.',
      'boardReadings: the 12 OCV readings 441d644f733a published (distinct last_ocv_epoch/ocv_method over every estimator read in B1.1\'s fixture), with the board\'s OWN window means as float32 bit patterns. verdict: today\'s 65-minute rule on those floats (the board published some of them under older rules: method is what it published then).',
      'refused: 20 refused real triples from ocvStretchVerdicts_733a.json, chosen as the ones nearest a guard edge: all 3 turned, all 8 speeding-up, the 4 first-step with the largest first step, the 5 not-slowing with the smallest d2/d1.',
      'drain: V(t) = VINF - sign*A*exp(-t/tau) - slope*100*(I*t/3600)/Ah, sampled once a second as the firmware vectors feed it, windows [300,1500), [1500,2700), [2700,3900) s. A = 0.30 V is the plan\'s (the CDR slide\'s shape); 0.03 and 0.01 V are added because at 0.30 V no drain on the grid moves any decision. sign +1 is the CDR recovery (rising), -1 a post-charge relaxation (falling). PROPERTY: for each (A, sign, slope), ordered by I/Ah, the decision may only move from published to refused.',
    ],
    source: { fixture: FIXTURE, fixtureSha256: entry.sha256, device: '441d644f733a', stretchesSha256: stretches.sha256 },
    boardReadings: pub,
    refused: pickRefused(stretches.rows),
    drain: { vinfUv: VINF_UV, tauS: TAU_S, sampleEveryS: 1, points },
  };
}

/* ------------------------------------------------------------------ crankRVectors */
function checkRaw(rawDir) {
  const want = new Map();
  for (const line of fs.readFileSync(RAW_SHA_FILE, 'utf8').split('\n')) {
    const m = line.match(/^([0-9a-f]{64})\s+(\S+)$/);
    if (m) want.set(m[2], m[1]);
  }
  for (const f of ['crank_events_441d644f733a.json', 'waveforms_441d644f733a.json']) {
    const got = sha256File(path.join(rawDir, f));
    if (got !== want.get(f)) throw new Error(`${f} in ${rawDir} is not the raw pull the fixture came from`);
  }
  return Object.fromEntries(['waveforms_441d644f733a.json'].map((f) => [f, want.get(f)]));
}

function buildCrankR(fx, entry, rawDir) {
  const rawSha = checkRaw(rawDir);
  const waves = new Map(JSON.parse(fs.readFileSync(path.join(rawDir, 'waveforms_441d644f733a.json'), 'utf8'))
    .map((w) => [w.seq, w]));
  const ints = (r) => ({
    vRestUv: Math.round(r.v_rest * 1e6), vMinUv: Math.round(r.v_min * 1e6), iAtVminMa: Math.round(r.i_at_vmin * 1000),
  });
  const appR = (x) => (x.vRestUv - x.vMinUv) / 1e6 / (-x.iAtVminMa / 1000);
  const dip = fx.cranks.filter(({ row }) => row.seq >= 1 && row.seq <= 60).map(({ row, ctx }) => {
    const x = ints(row);
    return {
      seq: row.seq, ...x, rIntUohm: row.r_int == null ? null : Math.round(row.r_int * 1e6),
      captureRev: ctx.captureRev, firmware: ctx.firmware, pairId: ctx.pairId, flags: row.flags, rAppOhm: appR(x),
    };
  });
  const prePoints = (seq) => {
    const w = waves.get(seq);
    const c = fx.cranks.find((k) => k.row.seq === seq).row;
    if (!w || c.pre_points == null || c.pre_points < 64) return null;
    const pts = w.points.slice(0, c.pre_points);
    return { pre: c.pre_points, vMv: pts.map((p) => mvOf(p[1])), iDa: pts.map((p) => Math.round(p[2] * 10)) };
  };
  // Every 733a crank from firmware 0.31 on (capture revision 3) whose r_int the board measured.
  const preCurrent = fx.cranks
    .filter(({ row, ctx }) => ctx.captureRev === 3 && row.r_int != null && row.r_int > 0 && row.r_int < 1
      && row.i_at_vmin != null && row.i_at_vmin < 0)
    .map(({ row, ctx }) => {
      const p = prePoints(row.seq);
      if (!p) return null;
      const take = Math.floor(p.pre / 4);
      const sumVmv = p.vMv.slice(0, take).reduce((s, x) => s + x, 0);
      const sumIda = p.iDa.slice(0, take).reduce((s, x) => s + x, 0);
      const x = ints(row);
      const preA = sumIda / take / 10;
      const rApp = appR(x);
      const rPre = (x.vRestUv - x.vMinUv) / 1e6 / Math.abs(x.iAtVminMa / 1000 - preA);
      return {
        seq: row.seq, ...x, rIntUohm: Math.round(row.r_int * 1e6), prePoints: p.pre, take, sumVmv, sumIda,
        firmware: ctx.firmware, groundTest: ctx.groundTest, flags: row.flags,
        preAmps: preA, vRestFromPreV: sumVmv / take / 1000, rAppOhm: rApp, rWithPreOhm: rPre,
        preTerm: Math.abs(x.iAtVminMa / 1000) / Math.abs(x.iAtVminMa / 1000 - preA) - 1,
        storedOverApp: Math.round(row.r_int * 1e6) / 1e6 / rApp - 1,
      };
    })
    .filter(Boolean);
  const POST = 61;
  const w = prePoints(POST);
  return {
    format: canon.FORMATS.crankR,
    _note: [
      'IN-SAMPLE REGRESSION PINS on 441d644f733a crank records, not accuracy evidence: they pin that the app\'s resistance (sohEstimation.internalResistance, dV/|I| from zero) and the firmware\'s (CrankAnalysis.h dipResistance, RestWindow.h restFromPreWindow) do the same arithmetic on the same real records.',
      'Integers: vRestUv/vMinUv microvolts, iAtVminMa milliamps, rIntUohm the stored r_int in micro-ohms (the wire quantum). These are the canonical inputs both sides compute from.',
      'dip: #1-60, firmware before 0.31, where the board divided by |iAtVmin| from zero exactly as the app does.',
      'preCurrent: every capture-revision-3 crank (0.31.x) with a measured r_int: the board divided by |iAtVmin - preAmps|, preAmps = the mean current of the earliest quarter of the 250 ms pre-trigger window. take/sumVmv/sumIda are that quarter of the STORED record, from the raw pull (waveforms_441d644f733a.json, sha256 in source.raw); the fixture keeps only [-50, +500] ms.',
      'named: #40 (a single crank), #43/#44 (a back-to-back pair, 0.30.2), and #61 (the first 0.31 crank, with all 976 pre-trigger points so the firmware runs restFromPreWindow on them).',
    ],
    source: { fixture: FIXTURE, fixtureSha256: entry.sha256, device: '441d644f733a', raw: rawSha },
    dip,
    preCurrent,
    named: { single: 40, pair: [43, 44], post031: { seq: POST, prePoints: w.pre, vMv: w.vMv, iDa: w.iDa } },
  };
}

/* ------------------------------------------------------------------ tempStuckVectors */
function tempRows(fx) {
  return fx.samples.filter((s) => (s.dq & codec.NOT_KEPT) === 0 && s.volts != null)
    .sort((p, q) => p.epoch_s - q.epoch_s)
    .map((s) => ({
      t: s.epoch_s, tBoard: s.board_epoch_s, count: s.temp_raw == null ? null : Math.round(s.temp_raw * 16),
      mv: mvOf(s.volts), tempC: s.temp_raw,
    }));
}

/** TempStuck.h Detector::update with no glitch flag, one call per logged row (true clock = the board's millis). */
function fwDetector(rows) {
  let have = false; let count = 0; let last = 0; let run = 0; let eng = 0; let trip = null; let longest = 0; let longestEng = 0;
  let from = 0;
  const runs = [];
  for (const r of rows) {
    if (r.count == null) continue;
    const e = r.mv >= CHARGING_V * 1000;
    if (!have || r.count !== count) {
      if (have) runs.push({ from, to: last, run, eng, count });
      have = true; count = r.count; last = r.t; run = 0; eng = 0; from = r.t;
      continue;
    }
    const dt = Math.min(r.t - last, FW_MAX_CREDIT_GAP_S);
    last = r.t; run += dt; if (e) eng += dt;
    longest = Math.max(longest, run); longestEng = Math.max(longestEng, eng);
    if (trip == null && (run > FW_ANY_STUCK_S || eng > FW_ENGINE_STUCK_S)) trip = r.t;
  }
  if (have) runs.push({ from, to: last, run, eng, count });
  return { trip, longest, longestEng, runs };
}

/** frozenTemp.ts frozenRunAround, evaluated causally at each row: the first row the app would call frozen. */
function appFirstFlag(rows) {
  const xs = rows.filter((r) => r.tempC != null);
  for (let i = 0; i < xs.length; i++) {
    const same = (r) => Math.abs(r.tempC - xs[i].tempC) <= APP_SAME_TEMP_C;
    let lo = i;
    while (lo > 0 && same(xs[lo - 1])) lo--;
    let engineS = 0;
    for (let k = lo; k < i; k++) if (xs[k].mv >= CHARGING_V * 1000) engineS += Math.min(xs[k + 1].t - xs[k].t, APP_ENGINE_GAP_CAP_S);
    if (xs[i].t - xs[lo].t >= APP_FROZEN_RUN_MIN_S && engineS >= APP_FROZEN_ENGINE_MIN_S) return xs[i].t;
  }
  return null;
}

function buildTempStuck(fx, entry) {
  const all = tempRows(fx);
  const startI = all.findIndex((r) => r.tBoard >= SEQ_FROM_BOARD_S);
  const freezeRow = all.find((r) => r.tBoard >= FREEZE_FROM_BOARD_S);
  // Long enough for both sides to flag, plus five rows.
  const tail = all.slice(startI);
  const appT = appFirstFlag(tail);
  if (appT == null) throw new Error('the app never flags the 10-18 freeze in the fixture');
  const endI = startI + tail.findIndex((r) => r.t === appT) + 5;
  const seq = all.slice(startI, endI + 1);
  const fw = fwDetector(seq);
  if (appFirstFlag(seq) !== appT || fw.trip == null) throw new Error('the cut sequence does not reproduce both flags');

  // The natural runs before the freeze: the longest by watched time, and the longest with the engine running.
  const before = all.filter((r) => r.tBoard < FREEZE_FROM_BOARD_S);
  const det = fwDetector(before);
  if (det.trip != null) throw new Error('the firmware rule trips before the freeze');
  const longest = [...det.runs].sort((a, b) => b.run - a.run || a.from - b.from)[0];
  const longestEng = [...det.runs].sort((a, b) => b.eng - a.eng || a.from - b.from)[0];
  const around = (run, id) => {
    const i0 = before.findIndex((r) => r.t === run.from);
    const i1 = before.findIndex((r) => r.t === run.to);
    return {
      id, runFromT: run.from, runToT: run.to, count: run.count, watchedS: run.run, engineS: run.eng,
      rows: before.slice(Math.max(0, i0 - 1), i1 + 2).map(({ t, tBoard, count, mv }) => ({ t, tBoard, count, mv })),
    };
  };
  return {
    format: canon.FORMATS.tempStuck,
    _note: [
      'IN-SAMPLE REGRESSION PINS on LOGGED ROWS (about one row per 10 s while driving or settling, 60 s otherwise), not accuracy evidence, and NOT the board\'s 1 Hz readings, which were never recorded. The firmware vectors drive TempStuck.h Detector::update once per logged row with the TRUE clock as its millis (the board\'s millis did not jump at the 10-18 clock sync; its epoch did).',
      'count = round(T * 16), the P3T1755 grid (0x13A0 >> 4 = 314 = 19.625 C); null = a logged null (a failed read). mv = logged volts in millivolts; engine = mv >= 13200.',
      'freeze: the real 10-18 sequence from board 10:50:00Z (stable 19.75-19.875 C, 44 nulls, the spurious 41.25 C, then the frozen 19.625 C from board 11:08:16Z) up to five rows past the first row the app flags. firmwareTripT / appFlagT: the first row each side\'s own rule withholds or flags, computed by the emitter\'s ports of TempStuck.h and frozenTemp.ts, and asserted against the real code on both sides.',
      'natural: the longest run of one value before the freeze by watched time (16 min, parked) and the longest with the engine running (70 s): neither side may flag either.',
    ],
    source: { fixture: FIXTURE, fixtureSha256: entry.sha256, device: '441d644f733a', clock: 'true (tBoard beside it)' },
    thresholds: {
      firmware: { engineStuckS: FW_ENGINE_STUCK_S, anyStuckS: FW_ANY_STUCK_S, maxCreditGapS: FW_MAX_CREDIT_GAP_S },
      app: { frozenRunMinS: APP_FROZEN_RUN_MIN_S, frozenEngineMinS: APP_FROZEN_ENGINE_MIN_S, sameTempC: APP_SAME_TEMP_C },
    },
    freeze: {
      freezeStartT: freezeRow.t, firmwareTripT: fw.trip, appFlagT: appT,
      rows: seq.map(({ t, tBoard, count, mv }) => ({ t, tBoard, count, mv })),
    },
    natural: [around(longest, 'longest-watched'), around(longestEng, 'longest-engine')],
  };
}

/* ------------------------------------------------------------------ railSliceVectors */
function buildRailSlice(fx, entry) {
  const rows = fx.samples.filter((s) => s.epoch_s >= RAIL_FROM_S && s.epoch_s <= RAIL_TO_S)
    .sort((p, q) => p.epoch_s - q.epoch_s)
    .map((s) => ({ t: s.epoch_s, tBoard: s.board_epoch_s, mv: mvOf(s.volts), da: Math.round(s.amps * 10), dq: s.dq }));
  return {
    format: canon.FORMATS.railSlice,
    _note: [
      'IN-SAMPLE REGRESSION PINS, not accuracy evidence: the 733a rows of true 2026-10-18 02:56:30-02:58:30Z, around the WDT reboot of 02:56:44Z - the boot burst and the two rows the current front end logged at its +1200 A rail with the battery at rest.',
      'mv millivolts, da deci-amps (+ = into the battery), dq the plan 4.2 bits B1.1 assigned (RAIL 4, BOOT_BURST 16, GROUND_TEST 256, CLOCK_SHIFTED 8, TEMP_INVALID 2).',
      'Plan 4.2 RAIL rule: |I| >= 0.95 x full scale and not a crank (a crank is I < 0 and V < 10.5 V). Its purposes are current, charge and crank_r; BOOT_BURST\'s include current and charge. So no integrator that honours the policy may count any amp-second from this slice.',
    ],
    source: { fixture: FIXTURE, fixtureSha256: entry.sha256, device: '441d644f733a', clock: 'true (tBoard beside it)' },
    fullScaleA: FULL_SCALE_A,
    policy: {
      _note: 'Plan 4.2 (docs/PLAN_ACCURACY_2026-10-20.md section 4.2), until src/domain/dataQuality.ts (B1.3) is on this branch.',
      RAIL: { bit: 4, excludedFrom: ['current', 'charge', 'crank_r'] },
      BOOT_BURST: { bit: 16, excludedFrom: ['temperature', 'current', 'charge', 'crank_r', 'ocv'] },
      GROUND_TEST: { bit: 256, excludedFrom: ['current', 'charge', 'crank_r', 'trend_boundary'] },
    },
    rows,
  };
}

/* ------------------------------------------------------------------ crankGateVectors (plan B4.7) */
// Firmware CrankGate.h gate(), 0.34.0, ported here in the firmware's order: ChargeNotDraw first (a finite
// i_at_vmin of +50 A or more is current INTO the battery), then the draw (!(finite && i <= -50)), the rest
// ceiling (a FINITE v_rest above 13.0 V), the v_min floor (non-finite or under 4.0 V). On the integers the
// file carries, so the C++ suite decides the same inputs.
const GATE_MIN_AMPS = 50.0, GATE_MAX_REST_V = 13.0, GATE_MIN_VMIN_V = 4.0;
function gateWord(iA, vRest, vMin) {
  if (Number.isFinite(iA) && iA >= GATE_MIN_AMPS) return 'charge-not-draw';
  if (!(Number.isFinite(iA) && iA <= -GATE_MIN_AMPS)) return 'no-starter';
  if (Number.isFinite(vRest) && vRest > GATE_MAX_REST_V) return 'engine-running';
  if (!Number.isFinite(vMin) || vMin < GATE_MIN_VMIN_V) return 'impossible-vmin';
  return 'none';
}
function buildCrankGate(fx733, entry733, fx7402, entry7402) {
  const rows = [];
  for (const [device, fx] of [['733a', fx733], ['7402', fx7402]]) {
    for (const { row } of fx.cranks) {
      const iAtVminMa = Math.round(row.i_at_vmin * 1000), vRestUv = Math.round(row.v_rest * 1e6), vMinUv = Math.round(row.v_min * 1e6);
      rows.push({
        device, seq: row.seq, iAtVminMa, vRestUv, vMinUv,
        verdict: gateWord(iAtVminMa / 1000, vRestUv / 1e6, vMinUv / 1e6),
        flags: row.flags, firmware: null,
      });
    }
  }
  rows.sort((p, q) => (p.device === q.device ? p.seq - q.seq : p.device < q.device ? -1 : 1));
  for (const r of rows) delete r.firmware;
  return {
    format: canon.FORMATS.crankGate,
    _note: [
      'IN-SAMPLE REGRESSION PINS, not accuracy evidence: every crank record stored on both boards (733a #1-95, 7402 #1-10), as firmware CrankGate.h gate() sees it, with the verdict of the 0.34.0 gate (plan B4.7 SOH-1).',
      'Integers: iAtVminMa milliamps (+ = into the battery), vRestUv / vMinUv microvolts. verdict: none (a crank), charge-not-draw, no-starter, engine-running, impossible-vmin.',
      'This is the #79 vector plan B2.4 deferred so that no vector ever asserted the sign-blind bug: 733a #79-84 (the 10-18 ground test, +1200 A) are charge-not-draw; the sign-blind gate before 0.34.0 kept them. No real start is lost.',
      'The app side (isAdmissibleCrankRecord) must keep exactly the records the firmware keeps.',
    ],
    source: {
      fixtures: { [FIXTURE]: entry733.sha256, [FIXTURE_7402]: entry7402.sha256 },
      devices: { '733a': '441d644f733a', '7402': '441d644f7402' },
    },
    records: rows,
  };
}

/* ------------------------------------------------------------------ output */
function finish(doc) {
  return { ...doc, sha256: canon.canonicalSha(doc) };
}
/**
 * Readable and diffable: objects one key per line, but an array of numbers on one line and every element
 * of an array of objects on its own single line, so a 2,000-row table is 2,000 lines, not 12,000.
 */
function pretty(x, ind = '') {
  if (Array.isArray(x)) {
    if (!x.length) return '[]';
    if (x.every((e) => e === null || typeof e !== 'object')) return JSON.stringify(x);
    const inner = `${ind} `;
    return `[\n${x.map((e) => `${inner}${JSON.stringify(e)}`).join(',\n')}\n${ind}]`;
  }
  if (x && typeof x === 'object') {
    const inner = `${ind} `;
    const ks = Object.keys(x);
    if (!ks.length) return '{}';
    return `{\n${ks.map((k) => `${inner}${JSON.stringify(k)}: ${pretty(x[k], inner)}`).join(',\n')}\n${ind}}`;
  }
  return JSON.stringify(x);
}
const jsonText = (doc) => `${pretty(doc)}\n`;

function cString(text) {
  return text.split('\n').filter((l, i, a) => i < a.length - 1 || l !== '')
    .map((l) => `  "${l.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}\\n"`).join('\n');
}
function header(docs, entry) {
  const parts = [
    '// GENERATED by the app repo\'s scripts/backtest/emit-firmware-vectors.mjs (chrismalson1108/BatteryBuddy,',
    '// plan B2.4) - do not edit by hand. Each array is the CANONICAL TEXT of one app file',
    '// __tests__/fixtures/shared/<name>.json: integers and fixed words only, one row per line. The suites',
    '// that use one parse it, hash it, and compare the hash with their own `static const char* kSharedSha`;',
    '// scripts/check_shared_vectors.py --app <checkout> compares the same hashes with the app files.',
    `// Source: ${FIXTURE} (B1.1), MANIFEST sha256 ${entry.sha256}.`,
    '// IN-SAMPLE REGRESSION PINS on one car (441d644f733a), not accuracy evidence.',
    '#pragma once',
    '',
    'namespace shared {',
  ];
  for (const d of docs) {
    const name = canon.FILES[d.format].replace(/\.json$/, '');
    parts.push('', `// shared: ${canon.FILES[d.format]}  sha256 ${d.sha256}`, `static const char kCanon_${name}[] =`,
      `${cString(canon.canonicalText(d))};`);
  }
  parts.push('', '}  // namespace shared', '');
  return parts.join('\n');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const { entry, fx } = loadFixture();
  const built = buildStretches(fx, entry, args.analysis);
  const stretchPath = path.join(SHARED_DIR, canon.FILES[canon.FORMATS.stretches]);
  if (!args.analysis && fs.existsSync(stretchPath)) {
    // The analysis file is not committed; without it, keep the agreement it recorded (not part of the hash).
    built.source.analysis = JSON.parse(fs.readFileSync(stretchPath, 'utf8')).source.analysis ?? null;
  }
  const stretches = finish(built);
  const windows = finish(buildWindows(fx, entry, stretches));
  const tempStuck = finish(buildTempStuck(fx, entry));
  const railSlice = finish(buildRailSlice(fx, entry));
  const crankPath = path.join(SHARED_DIR, canon.FILES[canon.FORMATS.crankR]);
  let crankR;
  if (args.raw) crankR = finish(buildCrankR(fx, entry, args.raw));
  else if (fs.existsSync(crankPath)) {
    crankR = JSON.parse(fs.readFileSync(crankPath, 'utf8'));
    console.error('no --raw: keeping the committed crankRVectors.json');
  } else throw new Error('crankRVectors.json needs --raw the first time');
  const f7402 = loadFixture(FIXTURE_7402);
  const crankGate = finish(buildCrankGate(fx, entry, f7402.fx, f7402.entry));
  const docs = [stretches, windows, crankR, tempStuck, railSlice, crankGate];

  if (args.check) {
    let bad = 0;
    for (const d of docs) {
      const p = path.join(SHARED_DIR, canon.FILES[d.format]);
      const same = fs.existsSync(p) && fs.readFileSync(p, 'utf8') === jsonText(d);
      if (!same) { bad++; console.error(`DIFFERS: ${p}`); }
    }
    if (args.fw) {
      const p = path.join(args.fw, 'test', 'shared_vectors.h');
      if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== header(docs, entry)) { bad++; console.error(`DIFFERS: ${p}`); }
    }
    console.log(bad ? `${bad} file(s) differ` : 'all shared vectors match the fixture');
    return bad ? 1 : 0;
  }
  fs.mkdirSync(SHARED_DIR, { recursive: true });
  for (const d of docs) {
    const p = path.join(SHARED_DIR, canon.FILES[d.format]);
    fs.writeFileSync(p, jsonText(d));
    console.log(`${canon.FILES[d.format]}  sha256 ${d.sha256}`);
  }
  if (args.fw) {
    const p = path.join(args.fw, 'test', 'shared_vectors.h');
    fs.writeFileSync(p, header(docs, entry));
    console.log(`wrote ${p}`);
  }
  console.log('stretch verdicts:', JSON.stringify(stretches.counts));
  return 0;
}

process.exit(main());
