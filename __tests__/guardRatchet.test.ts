/**
 * The guard ratchet (B0.1, PRE-12, with amendment C22 of
 * docs/PLAN_ACCURACY_2026-10-20.md section 14).
 *
 * CLAUDE.md forbids loosening a guard, widening a qualifier or publishing an
 * unguarded number. Until this file nothing enforced it: a constant edit with
 * the test expectation edited beside it passed the gate. This test fails
 * whenever a pinned guard moves in its LOOSER direction, whatever other test
 * edits come with it.
 *
 * HOW IT WORKS
 *   - fixtures/guardRatchet.lock.json holds one entry per guard:
 *       {id, module, export, probe?, value, looserIs, why, addedBy,
 *        supersededBy?, stricterProof?}
 *     `module` is the repo path of the module to read (barrel paths for
 *     estimation/methods, so the B0.2 split cannot break it). `export` is a
 *     dotted path into that module, or - with `probe` - the function a probe
 *     in PROBES below measures behaviourally (an inline literal, a verdict set,
 *     a gate's semantics).
 *   - checkRatchet(lock, current) is pure: it returns the violations.
 *     `current` maps entry id -> the live value. A tightening passes and is
 *     listed by ratchetTightenings() ("tighten the lock").
 *   - looserIs:
 *       higher / lower   a number moving that way is looser;
 *       narrower / wider a {lo, hi} interval changing that way is looser;
 *       removed          a list losing ANY element is looser (adding is a
 *                        tightening) - used for reason lists and for every
 *                        verdict set, which lists the REFUSED vector ids, so a
 *                        refuse -> accept flip is a removal;
 *       any-change       any change at all is a violation.
 *     A missing export is always a violation.
 *
 * CHANGING THE LOCK (enforced by review, not by this file)
 *   - Tightening: edit the value in the stricter direction, any commit.
 *   - Adding: append an entry (later packages add theirs in their own PR).
 *   - Loosening: needs a SEPARATE commit whose message cites a decision
 *     recorded in OPEN_WORK.md. Prefer supersession: keep the old entry, add
 *     {supersededBy: <successor id>, stricterProof: {decision, argument,
 *     map?}}. The decision must cite an id recorded in OPEN_WORK.md
 *     ("OPEN_WORK.md D54: ..."; checked against the file, ranges such as
 *     "D51-D53" included); a bare "OPEN_WORK" cites nothing. That check is a
 *     TYPO GUARD, not proof of a decision: any id the file records passes it
 *     (E4, the plan's own request, would), so the reviewer still has to read
 *     the cited decision and confirm it is about THIS guard. When both
 *     entries share a looserIs the successor's value is checked mechanically
 *     to be at least as strict (with `map` renaming list elements, e.g. a
 *     refusal reason 'temp-frozen' -> 'dq-temperature'); otherwise
 *     `argument` carries the proof for the reviewer.
 *
 * THE VERDICT VECTORS (fixtures/guardRatchet.vectors.json) ARE IN-SAMPLE
 * REGRESSION PINS, NOT EVIDENCE OF ACCURACY. They are real records - every
 * crank record on both boards (105) and the 96 quiet stretches of 65 min or
 * more on 733a from the 2026-10-20 data review - judged by today's code.
 * They say nothing about whether a verdict is right, only that a refused one
 * stays refused.
 *
 * WHAT IS HASHED. verdict.inputsDigest hashes every REAL-DATA input (each
 * crank, stretch, anchor set, r3 log and frozen log in the vectors file, and
 * the data of the shared in-repo fixtures the verdicts read).
 * probe.inputsDigest hashes every SYNTHETIC input written in this file (the
 * alert contexts, refusal probes, gate-input specs, R3 logs, SoC producer
 * rows, live-seed frames, SoH producer histories with their rating, chemistry
 * and baseline, the real producers' and healthUsable's fixed arguments - the
 * rating, baseline and read delay - and the boundary probes' contexts). So no vector can be nudged to stay refused under a
 * loosened gate without a visible lock change. The probe CODE is not hashed:
 * deleting or rewriting a probe is a test edit that review has to catch.
 *
 * GATE SEMANTICS PINNED (D51, D52, C2, C22(b)). Raise points by boundary
 * search through evaluateAlerts: SoC low/critical, SoH watch/replace,
 * parasitic warn/critical. Alert results are '<id>:<family>:<sev>+', where
 * soh_watch/soh_replace are family 'soh' and soc_low/soc_critical 'soc', so an
 * escalation is a tightening and a de-escalation a loss. Clear points per kind through shouldClear:
 * soh_watch, soh_replace, soc_low, soc_critical, parasitic_drain. The SoC
 * alert's INPUT: real and synthetic stored rows through seedSocFromOcv, then
 * evaluateAlerts (alerts.socProducerVectors), and frames that must not seed
 * through seedSocFromLiveEstimator (alerts.socLiveSeedRefusals). The SoH
 * alert's INPUT: real and synthetic crank histories through computeSoh, then
 * evaluateAlerts (alerts.sohProducerVectors). The call sites' ROW SELECTION
 * (store.ts) is not exercised. C2 ("shouldClear requires band known"): B4.4
 * implemented it and appended the hold-open vector
 * 'soh-unknown-band-insufficient-data' to alerts.holdOpenVectors; B4.4's
 * qualified vectors (alerts.qualified*, alerts.socCeilingInputVectors) pin the
 * C1 input semantics of the new SoC, parasitic, sensor and health rules.
 *
 * WHAT THIS RATCHET DOES NOT SEE. It reads APP code only. The firmware's
 * guards (est::sohGate, kMinSocForSoh, kSohRejectCflags, the OcvWindows.h and
 * CrankGate constants) live in Senior-Design-2336-BatteryBuddy and are guarded
 * only by the firmware's own host tests and the shared wire/real-data vectors
 * (B2.4 adds a firmware mirror of this ratchet).
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * The R3 pre-crank log path reads the board's log through src/db. Here that
 * read is served from fixture rows (the real 26 h logs before the four real
 * below-gate cranks, and the synthetic R3 vectors), so the LIVE
 * preCrankLogAnchors -> buildRests -> preCrankRestReading path is judged.
 */
type MockRow = { epoch_s: number; volts: number; amps: number; temp_c: number | null };
const mockLogs: Record<string, MockRow[]> = {};
const mockReads: { dev: string; from: number; to: number; n: number }[] = [];
jest.mock('../src/db', () => ({
  listSamples: async (dev: string, from: number, to: number) => {
    const rows = (mockLogs[dev] ?? []).filter((r) => r.epoch_s >= from && r.epoch_s <= to);
    mockReads.push({ dev, from, to, n: rows.length });
    return rows;
  },
  // markFrozenTemps also reads the hourly rollups; the fixtures have raw rows only.
  listRollups: async () => [],
}));

import LOCK_JSON from './fixtures/guardRatchet.lock.json';
import VEC_JSON from './fixtures/guardRatchet.vectors.json';
import EMA_RESTS from './fixtures/ocvEmaRests_733a.json';
import RESTS_1002 from './fixtures/rests_2026-10-02.json';
import FROZEN_FIX from './fixtures/frozenTemp_733a_2026-10-18.json';
import E45_SWAP from './fixtures/e45Swap_1c8f5733cfae.json';
import {
  CFlag, Chemistry, TFlag, measuredRInt,
  type CrankEvent, type RawEstimatorState, type Telemetry, type WaveformPoint,
} from '../src/device/contract';
import {
  computeSoh, HEADLINE_CRANK_WINDOW, ratioFromSoh, SOH_REPLACE_BELOW, SOH_WATCH_BELOW, isMeasurementGrade, measurementRefusal, notAStart, qualifiedRestedAnchors,
  restedAnchorBefore, seedSocFromLiveEstimator, seedSocFromOcv, type RestedAnchor, type SocState, type SohResult,
} from '../src/domain/estimation';
import { crc16, decodeRawState } from '../src/device/codec';
import { isAdmissibleCrankRecord } from '../src/domain/crankAdmission';
import {
  countCeilingPct, evaluateAlerts, kindsToKeepOpen, shouldClear, type AlertContext, type AlertKind,
} from '../src/domain/alerts';
import { qualify, type Qualified, type Term } from '../src/domain/qualifier';
import type { ParkedDraw } from '../src/domain/parasitic';
import { cdrWorkings, looksLikeRelaxation } from '../src/domain/ocvFit';
import {
  boardVerdict, buildRests, preCrankRestReading, type BoardOcv, type BoardRead, type RestLogRow, type StoredOcv,
} from '../src/domain/restReadings';
import { frozenRunAround, type TempRow } from '../src/domain/frozenTemp';
import { APP_R_SEGMENT } from '../src/domain/firmwareTimeline';
import { crankSegmentKey, learnedReference, loadedStart, provisionalSoh, withStartGaps, type GradedCrank } from '../src/domain/sohEstimation';
import { restedStart, restLogRows, restUnknownIsFinal, timeFaultsOf } from '../src/domain/restClass';
import { eolMethods } from '../src/domain/methodsSoh';
import { wearCard } from '../src/domain/vehicleView';
import type { WearTrend } from '../src/domain/wearTrend';
import { ocvFromSoc } from '../src/domain/chemistry';
import { preCrankLogAnchors } from '../src/lib/crankAnchors';
import { markFrozenTemps } from '../src/lib/tempHealth';
import { EVALUATED_ALERT_KINDS, RETIRED_ALERT_KINDS } from '../src/domain/alertKinds';

const OPEN_WORK_TEXT = readFileSync(join(__dirname, '..', 'OPEN_WORK.md'), 'utf8');

/* ------------------------------------------------------------ the engine */

type LooserIs = 'higher' | 'lower' | 'narrower' | 'wider' | 'removed' | 'any-change';
const LOOSER_IS: readonly LooserIs[] = ['higher', 'lower', 'narrower', 'wider', 'removed', 'any-change'];

interface StricterProof {
  /** The OPEN_WORK.md decision that allows the change: "OPEN_WORK.md <id>: ...", the id recorded in that file. */
  decision: string;
  /** Why the successor is at least as strict; required when it cannot be checked mechanically. */
  argument: string;
  /** For `removed` lists: old element -> the successor's name for it. */
  map?: Record<string, string>;
}

interface LockEntry {
  id: string;
  module: string;
  export: string;
  probe?: string;
  value: unknown;
  looserIs: LooserIs;
  why: string;
  addedBy?: string;
  supersededBy?: string;
  stricterProof?: StricterProof;
}

interface Violation { id: string; kind: 'looser' | 'missing' | 'malformed' | 'supersession'; detail: string }

type Interval = { lo: number; hi: number };
const isNum = (x: unknown): x is number => typeof x === 'number' && !Number.isNaN(x);
const isInterval = (x: unknown): x is Interval =>
  !!x && typeof x === 'object' && isNum((x as Interval).lo) && isNum((x as Interval).hi);
const key = (x: unknown) => JSON.stringify(x);

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a == null || b == null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object).sort();
  const kb = Object.keys(b as object).sort();
  if (key(ka) !== key(kb)) return false;
  return ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** Does `current` move `locked` in the looser direction? (Type mismatches count as looser.) */
function isLooser(looserIs: LooserIs, locked: unknown, current: unknown): boolean {
  switch (looserIs) {
    case 'higher': return !isNum(current) || !isNum(locked) || current > locked;
    case 'lower': return !isNum(current) || !isNum(locked) || current < locked;
    case 'narrower':
      return !isInterval(current) || !isInterval(locked) || current.lo > locked.lo || current.hi < locked.hi;
    case 'wider':
      return !isInterval(current) || !isInterval(locked) || current.lo < locked.lo || current.hi > locked.hi;
    case 'removed': {
      if (!Array.isArray(current) || !Array.isArray(locked)) return true;
      const have = new Set(current.map(key));
      return locked.some((x) => !have.has(key(x)));
    }
    case 'any-change': return !deepEqual(locked, current);
  }
}

/** Not looser, and not equal: the lock could be tightened to `current`. */
function isTighter(looserIs: LooserIs, locked: unknown, current: unknown): boolean {
  return !isLooser(looserIs, locked, current) && !deepEqual(locked, current)
    && !(looserIs === 'removed' && Array.isArray(current) && Array.isArray(locked)
      && current.length === locked.length);
}

function shapeOk(e: LockEntry): boolean {
  switch (e.looserIs) {
    case 'higher': case 'lower': return isNum(e.value);
    case 'narrower': case 'wider': return isInterval(e.value) && (e.value as Interval).lo <= (e.value as Interval).hi;
    case 'removed': return Array.isArray(e.value);
    case 'any-change': return e.value !== undefined;
  }
}

/** The lock is well formed: unique ids, known looserIs, a reason, a value of the right shape. */
function malformed(lock: LockEntry[]): Violation[] {
  const out: Violation[] = [];
  const seen = new Set<string>();
  for (const e of lock) {
    const id = typeof e.id === 'string' && e.id ? e.id : '<no id>';
    if (seen.has(id)) out.push({ id, kind: 'malformed', detail: 'duplicate id' });
    seen.add(id);
    if (!LOOSER_IS.includes(e.looserIs)) out.push({ id, kind: 'malformed', detail: `unknown looserIs ${String(e.looserIs)}` });
    else if (!shapeOk(e)) out.push({ id, kind: 'malformed', detail: `value does not fit looserIs ${e.looserIs}` });
    if (typeof e.module !== 'string' || !e.module) out.push({ id, kind: 'malformed', detail: 'no module' });
    if (typeof e.export !== 'string' || !e.export) out.push({ id, kind: 'malformed', detail: 'no export' });
    if (typeof e.why !== 'string' || e.why.trim().length < 10) out.push({ id, kind: 'malformed', detail: 'no reason (why)' });
  }
  return out;
}

/**
 * A superseded entry is not read from the code any more; instead its
 * successor must exist, the change must cite an OPEN_WORK decision, and the
 * successor must be at least as strict.
 */
/**
 * The decision id a stricterProof cites ("OPEN_WORK.md D54: ..." -> "D54"),
 * if it occurs in OPEN_WORK.md as a whole id or inside a range such as
 * "D51-D53". Bare "OPEN_WORK" cites nothing.
 */
function citedDecision(decision: unknown, openWork: string): string | null {
  if (typeof decision !== 'string') return null;
  const m = /OPEN_WORK(?:\.md)?[\s,:]+(?:section\s+)?([A-Z]+\d+(?:\.\d+)*)/.exec(decision);
  if (!m) return null;
  const id = m[1];
  const esc = id.replace(/\./g, '\\.');
  if (new RegExp(`(^|[^A-Za-z0-9.])${esc}(?![0-9])`).test(openWork)) return id;
  // Inside a range "D51-D53" (same prefix, plain number).
  const pm = /^([A-Z]+)(\d+)$/.exec(id);
  if (pm) {
    const re = new RegExp(`(?:^|[^A-Za-z0-9])${pm[1]}(\\d+)\\s*[-–]\\s*${pm[1]}?(\\d+)(?![0-9])`, 'g');
    for (let r = re.exec(openWork); r; r = re.exec(openWork)) {
      const n = Number(pm[2]);
      if (n >= Number(r[1]) && n <= Number(r[2])) return id;
    }
  }
  return null;
}

function supersession(e: LockEntry, byId: Map<string, LockEntry>, openWork: string): Violation[] {
  const out: Violation[] = [];
  const bad = (detail: string) => out.push({ id: e.id, kind: 'supersession', detail });
  const p = e.stricterProof;
  if (!p || citedDecision(p.decision, openWork) == null) {
    bad('stricterProof.decision must cite a decision id recorded in OPEN_WORK.md ("OPEN_WORK.md <id>: ...")');
  }
  // Follow the chain to a live entry; a cycle never reaches one.
  const chain = new Set<string>([e.id]);
  let s = e.supersededBy ? byId.get(e.supersededBy) : undefined;
  if (!s) { bad(`successor ${String(e.supersededBy)} is not in the lock`); return out; }
  while (s.supersededBy) {
    if (chain.has(s.id)) { bad('supersession cycle'); return out; }
    chain.add(s.id);
    const next = byId.get(s.supersededBy);
    if (!next) { bad(`successor ${s.supersededBy} is not in the lock`); return out; }
    s = next;
  }
  const direct = byId.get(e.supersededBy!)!;
  // A rename map must be a RENAME: one-to-one, onto names the old entry does
  // not already use. {'a': 'b'} on ['a', 'b'] would fold two elements into one
  // and hide the loss of 'a'.
  const m = p?.map as unknown;
  const hasKey = (x: unknown) => typeof x === 'string' && m != null && Object.prototype.hasOwnProperty.call(m, x);
  if (m != null) {
    const targets = typeof m === 'object' && !Array.isArray(m) ? Object.values(m as Record<string, unknown>) : null;
    const unmapped = new Set((Array.isArray(e.value) ? e.value : []).filter((x) => !hasKey(x)).map(key));
    if (!targets || targets.some((t) => typeof t !== 'string')) bad('stricterProof.map must map names to names');
    else if (new Set(targets).size !== targets.length) bad('stricterProof.map is not one-to-one');
    else if (targets.some((t) => unmapped.has(key(t)))) bad('stricterProof.map renames onto a name the old entry already uses');
  }
  if (direct.looserIs === e.looserIs) {
    const old = e.looserIs === 'removed' && Array.isArray(e.value)
      ? e.value.map((x) => (hasKey(x) ? (m as Record<string, string>)[x as string] : x))
      : e.value;
    if (isLooser(e.looserIs, old, direct.value)) bad(`successor ${direct.id} is looser than this entry`);
  } else if (!p || typeof p.argument !== 'string' || p.argument.trim().length < 20) {
    bad(`successor ${direct.id} has a different looserIs, so stricterProof.argument must carry the proof`);
  }
  return out;
}

/**
 * The violations, given the live value of every entry. Pure.
 * `current[id] === undefined` means the export or probe no longer exists.
 */
function checkRatchet(lock: LockEntry[], current: Record<string, unknown>, openWork: string = OPEN_WORK_TEXT): Violation[] {
  const out = malformed(lock);
  const byId = new Map(lock.map((e) => [e.id, e]));
  for (const e of lock) {
    if (e.supersededBy != null) { out.push(...supersession(e, byId, openWork)); continue; }
    if (!LOOSER_IS.includes(e.looserIs)) continue;
    const cur = current[e.id];
    if (cur === undefined) {
      out.push({ id: e.id, kind: 'missing', detail: `${e.module} ${e.export}${e.probe ? ` (probe ${e.probe})` : ''} no longer resolves` });
    } else if (isLooser(e.looserIs, e.value, cur)) {
      const lost = e.looserIs === 'removed' && Array.isArray(cur) && Array.isArray(e.value)
        ? ` - lost: ${e.value.filter((x) => !new Set(cur.map(key)).has(key(x))).map((x) => key(x)).join(', ')}`
        : '';
      // A long list (the digest, a verdict set) is reported by what it lost, not printed whole.
      const long = Array.isArray(e.value) && e.value.length > 20;
      const what = long ? `${(e.value as unknown[]).length} locked, ${Array.isArray(cur) ? cur.length : key(cur)} now` : `locked ${key(e.value)}, now ${key(cur)}`;
      out.push({ id: e.id, kind: 'looser', detail: `${what} (looser is ${e.looserIs})${lost}` });
    }
  }
  return out;
}

/** Entries the code is now stricter than: "tighten the lock". */
function ratchetTightenings(lock: LockEntry[], current: Record<string, unknown>): string[] {
  return lock
    .filter((e) => e.supersededBy == null && current[e.id] !== undefined && isTighter(e.looserIs, e.value, current[e.id]))
    .map((e) => {
      const cur = current[e.id];
      if (e.looserIs === 'removed' && Array.isArray(cur) && Array.isArray(e.value)) {
        const had = new Set(e.value.map(key));
        return `${e.id}: the code adds ${cur.filter((x) => !had.has(key(x))).map(key).join(', ')} - tighten the lock`;
      }
      return `${e.id}: locked ${key(e.value)}, now ${key(cur)} - tighten the lock`;
    });
}

/* -------------------------------------------- probes: behaviour as values */

const NOW = 1_800_000_000;

/** The smallest x in [lo, hi] for which pred holds, assuming pred is monotone false -> true. */
function boundary(pred: (x: number) => boolean, lo: number, hi: number, iters = 80): number | null {
  if (pred(lo)) return lo;
  if (!pred(hi)) return null;
  let a = lo;
  let b = hi;
  for (let i = 0; i < iters; i++) {
    const m = (a + b) / 2;
    if (pred(m)) b = m; else a = m;
  }
  return b;
}
const round6 = (x: number | null) => (x == null ? null : Math.round(x * 1e6) / 1e6);

const soh = (over: Partial<SohResult>): SohResult => ({
  soh: 0.75, sohByArrhenius: null, confidence: 0.9, resistance: 0.005, estimatedCca: 480,
  basis: 'rated', band: 'watch', factors: [], cranksSeen: 10, cranksUsable: 10, monthsRemaining: null, ...over,
} as SohResult);
const soc = (over: Partial<SocState>): SocState => ({
  soc: 0.45, confidence: 0.9, restedSeconds: 7200, secondsSinceAnchor: 0, driftAh: 0, anchored: true, ...over,
} as SocState);
const telem = (over: Partial<Telemetry>): Telemetry => ({
  uptimeMs: 1, volts: 12.6, amps: -0.02, tempC: 20, soc: null, soh: null, netAh: 0, crankCount: 0,
  flags: TFlag.AT_REST, receivedAt: NOW, ...over,
});
const crank = (over: Partial<CrankEvent>): CrankEvent => ({
  seq: 1, uptimeMs: 1, epochS: NOW - 3600, vRest: 12.65, vMin: 8.4, iPeak: -600, durationMs: 900, rInt: 0.0048,
  ccaEst: 600, tempC: 25, sampleCount: 4000, bucketMs: 0.256, vMax: 14.2, iMax: 40, iAtVmin: -600,
  tVminMs: 0, tIpeakMs: 0, tRecoverMs: 500, tCatchMs: 1000, prePoints: 900, flags: CFlag.TEMP_VALID, ...over,
});
const ctx = (over: Partial<AlertContext>): AlertContext => ({
  vehicleName: 'V', telemetry: null, socState: null, soh: null, recentCranks: [], installedAt: null,
  lastSeenAt: null, now: NOW, ...over,
});
const raises = (c: AlertContext, kind: AlertKind) => evaluateAlerts(c).some((x) => x.kind === kind);
const SEV_RANK: Record<string, number> = { info: 0, warn: 1, critical: 2 };
const SEVS = ['info', 'warn', 'critical'];
const WEAK_WAVE: WaveformPoint[] = Array.from({ length: 40 }, (_, i) => ({ tMs: 60 + i * 20, volts: 9.0, amps: -500 }));

/*
 * The contexts the boundary probes search over: one context with only the
 * probed quantity varied. Sampled into probe.inputsDigest, so a context cannot
 * be moved off its gate (say, made unzeroed, so the parasitic rule never runs
 * and the boundary probe reads 'missing' only by luck) without a lock change.
 */
/**
 * A zeroed board, at rest, settled an hour, drawing `a` amps (telemetry amps negative = out of the battery).
 * OPEN_WORK E45: "settled an hour" is now THIS park's quiet (AlertContext.parkQuietS 3600: the board's park clock
 * from this connection, or this phone's watched quiet); the legacy socState.restedSeconds, which carried a seed's
 * 12 h rest into a park five minutes old (the Corolla's false critical, 2026-11-17), settles nothing. The same
 * thresholds are found (0.15 / 0.085 A); only this context's input changed (probe.inputsDigestE45's map).
 */
const parasiticAt = (a: number) => ctx({ zeroed: true, telemetry: telem({ amps: -a }), socState: soc({ soc: 0.8, restedSeconds: 3600 }), parkQuietS: 3600 });
/** A health of `s` with the band today's thresholds give it (literals, so the probe input does not move with the code). */
const sohBand = (s: number): SohResult['band'] => (s < 0.65 ? 'replace' : s < 0.8 ? 'watch' : 'good');
const sohAt = (s: number) => ctx({ soh: soh({ soh: s, band: sohBand(s) }) });
const sohWatchBandAt = (s: number) => ctx({ soh: soh({ soh: s, band: 'watch' }) });
const sohConfAt = (c: number) => ctx({ soh: soh({ confidence: c }) });
const socAt = (s: number) => ctx({ socState: soc({ soc: s }) });
const socConfAt = (c: number) => ctx({ socState: soc({ confidence: c }) });
const socRestedAt = (r: number) => ctx({ socState: soc({ restedSeconds: r }) });
/** An open parasitic alert's clear check: telemetry only, `a` amps drawn. */
const drawAt = (a: number) => ctx({ telemetry: telem({ amps: -a }) });
/** cdr.plausibleBand: V0-V3, V1-V3, V2-V3 of the falling series whose asymptote is F. */
const CDR_BAND_STEPS = [0.04, 0.02, 0.01] as const;
/**
 * A kind a pinned vector names: every AlertKind, and parasitic_drain, which E52 retired (alertKinds.ts
 * RETIRED_ALERT_KINDS). Its vectors stay byte for byte (probe.inputsDigestE45 hashes them) and now pin that it is
 * never raised or held (alerts.parasiticRetiredE52).
 */
type VectorKind = AlertKind | 'parasitic_drain';
const raisesAtLeast = (c: AlertContext, kind: VectorKind, sev: 'warn' | 'critical') =>
  evaluateAlerts(c).some((x) => x.kind === kind && SEV_RANK[x.severity] >= SEV_RANK[sev]);
/**
 * One alert at two severities: soh_watch (warn) / soh_replace (critical) and
 * soc_low (warn) / soc_critical (critical) are the same condition at two
 * depths, and evaluateAlerts raises at most one of each pair. A raise-vector
 * result names the FAMILY, so watch -> replace and low -> critical (a pure
 * tightening, D51) keep every element and only ADD one, while replace -> watch
 * and critical -> low lose the critical+ element (a loosening). Every other
 * kind is its own family.
 */
const ALERT_FAMILY: Partial<Record<AlertKind, string>> = {
  soh_replace: 'soh', soh_watch: 'soh', soc_critical: 'soc', soc_low: 'soc',
};
const alertFamily = (k: AlertKind) => ALERT_FAMILY[k] ?? k;
const raisesFamily = (c: AlertContext, family: string) => evaluateAlerts(c).some((x) => alertFamily(x.kind) === family);
/** '<id>:<family>:<sev>+' for every severity at or below each raised alert's (deduplicated). */
function raisedAtLeast(id: string, alerts: readonly { kind: AlertKind; severity: string }[]): string[] {
  const out = new Set<string>();
  for (const a of alerts) {
    for (const s of SEVS.filter((x) => SEV_RANK[x] <= SEV_RANK[a.severity])) out.add(`${id}:${alertFamily(a.kind)}:${s}+`);
  }
  return [...out];
}
/** Each boundary context at sample points, for the digest. */
const BOUNDARY_BASES: Record<string, unknown> = {
  parasiticAt: [parasiticAt(0), parasiticAt(0.1)],
  sohAt: [sohAt(0.5), sohAt(0.7), sohAt(0.9)],
  sohWatchBandAt: [sohWatchBandAt(0.9)],
  sohConfAt: [sohConfAt(0.5)],
  socAt: [socAt(0.3), socAt(0.6)],
  socConfAt: [socConfAt(0.6)],
  socRestedAt: [socRestedAt(1000)],
  drawAt: [drawAt(0.1)],
  cdrBandSteps: CDR_BAND_STEPS,
};

/** E45: three 12 h rests over eight days, all under 80 % (the AGM advisory's synthetic evidence). */
const AGM_RESTS = [{ atS: NOW - 8 * 86400, pct: 64 }, { atS: NOW - 4 * 86400, pct: 70 }, { atS: NOW - 86400, pct: 77 }];

/**
 * Alert contexts on which today's rules RAISE. D51: alerts never get rarer,
 * so each must keep raising its kind at no lower severity.
 */
const RAISE_VECTORS: Record<string, AlertContext> = {
  'soh-replace': ctx({ soh: soh({ soh: 0.60, band: 'replace' }) }),
  'soh-watch': ctx({ soh: soh({ soh: 0.75, band: 'watch' }) }),
  'soh-watch-at-confidence-gate': ctx({ soh: soh({ soh: 0.75, band: 'watch', confidence: 0.4 }) }),
  'soc-critical': ctx({ socState: soc({ soc: 0.30 }) }),
  'soc-low': ctx({ socState: soc({ soc: 0.45 }) }),
  'soc-low-at-confidence-gate': ctx({ socState: soc({ soc: 0.45, confidence: 0.5, restedSeconds: 1801 }) }),
  // 1 mA over today's point rules (> 0.150 A critical, > 0.085 A warn; D52 keeps both as an OR).
  'parasitic-critical': parasiticAt(0.151),
  'parasitic-warn': parasiticAt(0.086),
  'no-start': ctx({ recentCranks: [crank({ flags: CFlag.TEMP_VALID | CFlag.NO_START, vMin: 7.5, iAtVmin: -300, iPeak: -300 })] }),
  'crank-weak': ctx({ recentCranks: [crank({})], lastCrankWave: WEAK_WAVE }),
  'alternator-high': ctx({ telemetry: telem({ volts: 15.3, amps: 5, flags: TFlag.ENGINE_RUNNING | TFlag.CHARGING }), firstSeen: { alternator_high: NOW - 120 } }),
  'alternator-low': ctx({ telemetry: telem({ volts: 13.2, amps: 0, tempC: 25, flags: TFlag.ENGINE_RUNNING | TFlag.CHARGING }), firstSeen: { alternator_low: NOW - 1200 }, altLowMeanAmps: 0 }),
  // OPEN_WORK E45: sustained 360 s (was 120 s): alternator_fault now waits SUSTAIN_ALTERNATOR_FAULT_S (300 s), past a
  // key-on engine stop and the firmware's 120 s engine hold (the Camry's false critical, 2026-11-09). The 120 s
  // context is kept as a SILENCE below ('alternator-fault-key-on-stop').
  // ... and with the car seen MOVING during the window (review R-A4 S3): only then is it critical. The same context
  // without motion is 'alternator-fault-no-motion' below, a WARN.
  'alternator-fault': ctx({ telemetry: telem({ volts: 12.5, amps: -10, flags: TFlag.ENGINE_RUNNING }), firstSeen: { alternator_fault: NOW - 360 }, movingDuringFault: true }),
  'sensor-fault': ctx({ telemetry: telem({ amps: 5 }) }),
  'temperature-extreme': ctx({ telemetry: telem({ tempC: 60 }) }),
  'battery-age': ctx({ installedAt: NOW - 6 * 365.25 * 86400 }),
  'device-unstable': ctx({ recentBoots: { n6h: 3, lastResetReason: null } }),
  'device-silent': ctx({ lastSeenAt: NOW - 8 * 86400 }),
  'rin-jump': ctx({ rinJump: true }),
  // OPEN_WORK E45 (appended, a tightening): the AGM charging advisory (info), on the Corolla's shape - every 12 h rest
  // under 80 % on the AGM table, every charging hour's top under 14.2 V.
  // Review S2: rests spanning 8 days, cool charging hours only.
  'agm-undercharge': ctx({ chemistry: Chemistry.AGM, agmCharging: { rests: AGM_RESTS, coolChargingMaxV: [13.99, 13.9, 14.09] } }),
  // OPEN_WORK E45 (appended): a NEW battery (a replacement, review S1) on the rated basis keeps raising soh_watch /
  // soh_replace at the same severity; only the wording says to check the rating.
  'soh-watch-new-battery-rated': ctx({ soh: soh({ soh: 0.674, band: 'watch', basis: 'rated' }), installedAt: NOW - 2 * 86400, replacedRecently: true, ratedCca: 640, chemistry: Chemistry.Flooded }),
  'soh-replace-new-battery-rated': ctx({ soh: soh({ soh: 0.40, band: 'replace', basis: 'rated' }), installedAt: NOW - 2 * 86400, replacedRecently: true, ratedCca: 640, chemistry: Chemistry.Flooded }),
  // Review R-A4 S3 (appended): without motion evidence alternator_fault is still raised, as a WARN.
  'alternator-fault-no-motion': ctx({ telemetry: telem({ volts: 12.5, amps: -10, flags: TFlag.ENGINE_RUNNING }), firstSeen: { alternator_fault: NOW - 360 } }),
};

/** Contexts on which an alert must NOT raise: the "never publish an unguarded number" side. */
const NEVER_RAISE_VECTORS: Record<string, [AlertContext, VectorKind[]]> = {
  // A health of 'unknown' is not a health: soh=0.3 here is computeSoh's arithmetic, not a measurement.
  'soh-unknown-band': [ctx({ soh: soh({ soh: 0.3, band: 'unknown' }) }), ['soh_replace', 'soh_watch']],
  // The unzeroed offset (+/-200 mA) exceeds every parasitic threshold (CLAUDE.md).
  'parasitic-unzeroed': [ctx({ zeroed: false, telemetry: telem({ amps: -0.3 }), socState: soc({ soc: 0.8, restedSeconds: 3600 }) }), ['parasitic_drain']],
  'parasitic-zero-unknown': [ctx({ zeroed: null, telemetry: telem({ amps: -0.3 }), socState: soc({ soc: 0.8, restedSeconds: 3600 }) }), ['parasitic_drain']],
  'parasitic-not-settled': [ctx({ zeroed: true, telemetry: telem({ amps: -0.3 }), socState: soc({ soc: 0.8, restedSeconds: 600 }) }), ['parasitic_drain']],
  // An ADC zero frame and the 10-18 rail fault are not failed starts.
  'no-start-zero-frame': [ctx({ recentCranks: [crank({ flags: CFlag.NO_START, vMin: 0.002, iAtVmin: -0.2, iPeak: -0.4 })] }), ['no_start', 'crank_weak']],
  'no-start-rail': [ctx({ recentCranks: [crank({ flags: CFlag.NO_START, vMin: 11.9, iAtVmin: 1200, iPeak: 1200 })] }), ['no_start', 'crank_weak']],
  // No waveform, no weak-crank verdict (vMin is an instant, not a sustained figure).
  'crank-weak-no-wave': [ctx({ recentCranks: [crank({ vMin: 7.0 })], lastCrankWave: null }), ['crank_weak']],
  // A missing reading decides nothing.
  'no-readings': [ctx({ telemetry: telem({ volts: null, amps: null, tempC: null }) }), ['alternator_low', 'alternator_high', 'alternator_fault', 'sensor_fault', 'parasitic_drain', 'temperature_extreme']],
  'alternator-unsustained': [ctx({ telemetry: telem({ volts: 13.2, amps: 0, flags: TFlag.ENGINE_RUNNING | TFlag.CHARGING }), altLowMeanAmps: 0 }), ['alternator_low']],
  'soc-unrested': [ctx({ socState: soc({ soc: 0.2, restedSeconds: 600 }) }), ['soc_low', 'soc_critical']],
  'soc-unconfident': [ctx({ socState: soc({ soc: 0.2, confidence: 0.3 }) }), ['soc_low', 'soc_critical']],
  'soh-unconfident': [ctx({ soh: soh({ soh: 0.5, band: 'replace', confidence: 0.3 }) }), ['soh_replace', 'soh_watch']],
  // OPEN_WORK E45 (appended, tightenings). The legacy rest clock alone never settles a park: the Corolla's false
  // critical (2026-11-17 00:25:26Z) - a connect seed's 12 h rest (43,200 s) on a park the board's own clock put at
  // 235 s, with ~200 mA flowing five minutes after key-off. With no park clock at all, nothing either.
  'parasitic-legacy-rest-only': [ctx({ zeroed: true, telemetry: telem({ amps: -0.199 }), socState: soc({ soc: 0.8, restedSeconds: 43200 }), parkQuietS: 235 }), ['parasitic_drain']],
  'parasitic-no-park-clock': [ctx({ zeroed: true, telemetry: telem({ amps: -0.3 }), socState: soc({ soc: 0.8, restedSeconds: 43200 }) }), ['parasitic_drain']],
  // A key-on engine stop held 120 s (ENGINE_RUNNING without CHARGING under 13.0 V): not an alternator fault.
  'alternator-fault-key-on-stop': [ctx({ telemetry: telem({ volts: 12.42, amps: -9.3, flags: TFlag.ENGINE_RUNNING }), firstSeen: { alternator_fault: NOW - 120 } }), ['alternator_fault']],
  // The AGM advisory: never on a flooded battery, never with one good charging hour, never on thin evidence.
  'agm-flooded': [ctx({ chemistry: Chemistry.Flooded, agmCharging: { rests: AGM_RESTS, coolChargingMaxV: [13.99, 13.9, 14.09] } }), ['agm_undercharge']],
  'agm-good-plateau': [ctx({ chemistry: Chemistry.AGM, agmCharging: { rests: AGM_RESTS, coolChargingMaxV: [13.99, 14.45, 14.09] } }), ['agm_undercharge']],
  'agm-one-full-rest': [ctx({ chemistry: Chemistry.AGM, agmCharging: { rests: AGM_RESTS.map((r, i) => (i === 1 ? { ...r, pct: 85 } : r)), coolChargingMaxV: [13.99, 13.9, 14.09] } }), ['agm_undercharge']],
  'agm-thin-evidence': [ctx({ chemistry: Chemistry.AGM, agmCharging: { rests: AGM_RESTS.slice(0, 2), coolChargingMaxV: [13.99, 13.9, 14.09] } }), ['agm_undercharge']],
  // Review S2a: three rests in three days is too thin (the Corolla met three of each in about three days).
  'agm-short-span': [ctx({ chemistry: Chemistry.AGM, agmCharging: { rests: AGM_RESTS.map((r, i) => ({ ...r, atS: NOW - (3 - i) * 86400 })), coolChargingMaxV: [13.99, 13.9, 14.09] } }), ['agm_undercharge']],
};

/** Open alerts that must stay open: clearing must not get easier. */
const HOLD_OPEN_VECTORS: Record<string, [VectorKind, AlertContext]> = {
  // OPEN_WORK.md E8 (firmware 0.40.0): health is linear; 0.82 sits under the restated clear line (2 - 1/0.85 =
  // 0.8235), as 0.84 sat under 0.85 in the D3 ratio.
  'soh-watch-still-weak': ['soh_watch', ctx({ soh: soh({ soh: 0.82, band: 'watch' }) })],
  'soh-replace-still-weak': ['soh_replace', ctx({ soh: soh({ soh: 0.70, band: 'watch' }) })],
  'soh-no-result': ['soh_watch', ctx({ soh: null })],
  // C2 (B4.4): computeSoh's old "insufficient data" result (soh 1, band
  // 'unknown') no longer clears an open soh alert; pinned in
  // alerts.holdOpenVectors since B4.4.
  'soh-unknown-band-insufficient-data': ['soh_replace', ctx({ soh: soh({ soh: 1, band: 'unknown', confidence: 0, basis: 'insufficient-data' }) })],
  'soc-low-recovering': ['soc_low', ctx({ socState: soc({ soc: 0.60 }) })],
  'soc-critical-recovering': ['soc_critical', ctx({ socState: soc({ soc: 0.55 }) })],
  'soc-no-state': ['soc_low', ctx({ socState: null })],
  'parasitic-still-drawing': ['parasitic_drain', ctx({ telemetry: telem({ amps: -0.045 }) })],
  'parasitic-no-reading': ['parasitic_drain', ctx({ telemetry: telem({ amps: null }) })],
  'alternator-low-no-reading': ['alternator_low', ctx({ telemetry: null })],
  'alternator-high-still-high': ['alternator_high', ctx({ telemetry: telem({ volts: 14.9, flags: TFlag.ENGINE_RUNNING | TFlag.CHARGING }) })],
  'temperature-no-reading': ['temperature_extreme', ctx({ telemetry: telem({ tempC: null }) })],
  'temperature-still-hot': ['temperature_extreme', ctx({ telemetry: telem({ tempC: 50 }) })],
};

/**
 * E34 real records (crank_events, bb-read 2026-11-11), for the loaded-start probes below: 1c8f5733ce4a "Silverback
 * Corolla" #1 and #2 (firmware 0.46.0, flags 0x444e, 18.0 A and 10.6 A already flowing by the board's own r_int),
 * and 441d644f733a #2 (6 s after #1, firmware 0.23) and #94 (108 s after #93, 11.2 A flowing, firmware 0.31+).
 */
const COROLLA_1: CrankEvent = {
  seq: 1, uptimeMs: 1587377, epochS: 1794359037, vRest: 12.228548, vMin: 9.331, iPeak: -777, durationMs: 1862,
  rInt: 0.003834, ccaEst: 1311, tempC: 34.25, sampleCount: 7270, flags: 0x444e, bucketMs: 0.512, prePoints: 488,
  vMax: 12.339989, iMax: 30.428843, iAtVmin: -773.799988, tVminMs: -6, tIpeakMs: -7, tRecoverMs: 1363, tCatchMs: 1363,
};
const COROLLA_2: CrankEvent = {
  seq: 2, uptimeMs: 3528794, epochS: 1794360978, vRest: 12.529508, vMin: 9.426, iPeak: -813, durationMs: 1579,
  rInt: 0.003879, ccaEst: 1373, tempC: 44.31, sampleCount: 6162, flags: 0x444e, bucketMs: 0.256, prePoints: 976,
  vMax: 12.538, iMax: 20.097544, iAtVmin: -810.700012, tVminMs: -5, tIpeakMs: -5, tRecoverMs: 996, tCatchMs: 1015,
};
const L733A_2_REC: CrankEvent = {
  seq: 2, uptimeMs: 518270, epochS: 1790642557, vRest: 12.533703, vMin: 8.361, iPeak: -855.599976, durationMs: 1313,
  rInt: 0.004877, ccaEst: 1093, tempC: 46.69, sampleCount: 5121, flags: 14, bucketMs: 0.256, prePoints: 976,
  vMax: 12.433973, iMax: 12.236883, iAtVmin: -855.599976, tVminMs: -3, tIpeakMs: -3, tRecoverMs: 727, tCatchMs: 1006,
};
const L733A_94_REC: CrankEvent = {
  seq: 94, uptimeMs: 164550698, epochS: 1792456754, vRest: 12.432396, vMin: 8.21, iPeak: -828.900024, durationMs: 1074,
  rInt: 0.005164, ccaEst: 1013, tempC: 19.63, sampleCount: 4189, flags: 78, bucketMs: 0.256, prePoints: 976,
  vMax: 13.080411, iMax: 53.778797, iAtVmin: -828.900024, tVminMs: -6, tIpeakMs: -6, tRecoverMs: 570, tCatchMs: 642,
};

/** One crank per measurementRefusal reason, each refused by exactly that gate today. */
const REFUSAL_PROBES: Record<string, [CrankEvent, unknown]> = {
  'chemistry-unknown': [crank({}), 9],
  'temp-frozen': [crank({ tempFrozen: true }), Chemistry.Flooded],
  'no-start': [crank({ flags: CFlag.TEMP_VALID | CFlag.NO_START }), Chemistry.Flooded],
  'rest-uncertain': [crank({ flags: CFlag.TEMP_VALID | CFlag.REST_UNCERTAIN }), Chemistry.Flooded],
  'current-clipped': [crank({ flags: CFlag.TEMP_VALID | CFlag.CURRENT_CLIPPED }), Chemistry.Flooded],
  'rest-too-low': [crank({ vRest: 10.8 }), Chemistry.Flooded],
  'no-temperature': [crank({ tempC: null, flags: 0 }), Chemistry.Flooded],
  'below-soc-gate': [crank({ vRest: 12.0 }), Chemistry.Flooded],
  // B3.3 (appended: each adds a refused id and a reason, a tightening). The crank's app-only marks are what
  // lib/tempHealth.ts markCrankContext attaches; a probe without them is unchanged.
  'too-cold': [crank({ tempC: -1 }), Chemistry.Flooded],
  'temp-implausible': [crank({ preTempMedianC: 0, preTempRows: 8 } as Partial<CrankEvent>), Chemistry.Flooded],
  'dq-temperature': [crank({ dqKinds: ['TEMP_FROZEN'] } as Partial<CrankEvent>), Chemistry.Flooded],
  'dq-rail': [crank({ dqKinds: ['RAIL'] } as Partial<CrankEvent>), Chemistry.Flooded],
  'dq-setup': [crank({ dqKinds: ['GROUND_TEST'] } as Partial<CrankEvent>), Chemistry.Flooded],
  'dq-boot': [crank({ dqKinds: ['BOOT_BURST'] } as Partial<CrankEvent>), Chemistry.Flooded],
  // Appended (partly recorded, 2026-11-10): capture rev 4 and LOST_LOG2 class 13 - the stamp on 1c8f5733cfae #13
  // (flags 0xd44e) - on an otherwise admitted crank, without that record's REST_UNCERTAIN.
  'partly-recorded': [crank({ flags: CFlag.TEMP_VALID | CFlag.SAMPLES_LOST | 0x0400 | 0xd000 }), Chemistry.Flooded],
  // Appended (E34, 2026-11-11): 1c8f5733ce4a #2's real record - a loaded start (10.6 A already flowing, 1941 s after
  // #1, 59 min of uptime) - with no rested anchor: its own loaded v_rest never gives the charge.
  'loaded-no-anchor': [{ ...COROLLA_2, prevStartGapS: 1941 } as CrankEvent, Chemistry.AGM],
};

/**
 * E34 (OPEN_WORK E34, Chris 2026-11-11): what a LOADED start is, pinned on the rule (sohEstimation.loadedStart). Two
 * real records admitted - 1c8f5733ce4a #1 (no earlier start on record) and #2 (1941 s after #1) - and every variant
 * the rule must refuse: a re-crank (120 s, and 733a's real #2 6 s after #1 and #94 108 s after #93 with 11 A
 * flowing), a boot (120 s of uptime), an unknown uptime or gap, a pre-load of 5 A or a charging one, no r_int, and a
 * loaded start that is also partly recorded, a no-start, clipped or pre-sign-fix. Listed ids are NOT loaded starts.
 */
const LOADED_VECTORS: Record<string, CrankEvent & { prevStartGapS?: number | null }> = (() => {
  const c2 = { ...COROLLA_2, prevStartGapS: 1941 as number | null };
  const rWith = (pre: number) => (COROLLA_2.vRest - COROLLA_2.vMin) / (pre - COROLLA_2.iAtVmin!);
  return {
    'corolla-1': { ...COROLLA_1, prevStartGapS: null },
    'corolla-2': c2,
    'recrank-120s': { ...c2, prevStartGapS: 120 },
    '733a-2-recrank-6s': { ...L733A_2_REC, prevStartGapS: 6 },
    '733a-94-loaded-recrank-108s': { ...L733A_94_REC, prevStartGapS: 108 },
    'boot-120s': { ...c2, uptimeMs: 120_000 },
    'uptime-unknown': { ...c2, uptimeMs: 0 },
    'gap-unknown': { ...c2, prevStartGapS: undefined },
    'preload-5a': { ...c2, rInt: rWith(-5) },
    'preload-charging-10a': { ...c2, rInt: rWith(10) },
    'no-r-int': { ...c2, rInt: null },
    'partly-recorded': { ...c2, flags: (COROLLA_2.flags & 0x0fff) | 0xd000 },
    'no-start': { ...c2, flags: COROLLA_2.flags | CFlag.NO_START },
    'clipped': { ...c2, flags: COROLLA_2.flags | CFlag.CURRENT_CLIPPED },
    'pre-sign-fix': { ...c2, flags: COROLLA_2.flags | CFlag.PRE_SIGN_FIX },
  };
})();

/**
 * E34: a loaded start's charge comes only from a rested anchor, never from its own loaded v_rest. Each must be
 * REFUSED by the health gate: no anchor ('loaded-no-anchor'), an anchor whose temperature is not a measurement, and
 * a low anchor under a high own v_rest (the same start unflagged is admitted on max(own, anchor)).
 */
const LOADED_GATE_VECTORS: Record<string, { c: CrankEvent & { prevStartGapS?: number | null }; anchor: RestedAnchor | null }> = (() => {
  const c2 = { ...COROLLA_2, prevStartGapS: 1941 as number | null };
  const at = (volts: number, extra: Partial<RestedAnchor> = {}): RestedAnchor =>
    ({ epochS: COROLLA_2.epochS! - 3 * 3600, volts, tempC: 25, restedS: 8 * 3600, ...extra });
  const highOwn = { ...c2, vRest: 12.95, rInt: (12.95 - COROLLA_2.vMin) / 800 };
  return {
    'loaded-no-anchor': { c: c2, anchor: null },
    'loaded-anchor-temp-invalid': { c: c2, anchor: at(12.95, { tempValid: false }) },
    'loaded-low-anchor-high-own-v-rest': { c: highOwn, anchor: at(12.2) },
  };
})();

/**
 * Gate INPUTS (C22): cranks the SoC gate refuses on their own v_rest, each
 * offered a rested anchor that must NOT lift them - too old, after the crank,
 * a 65-minute prediction rather than a rest, a previous battery's, or lifting
 * a crank refused for something else. A change in what reaches the gate that
 * lets one through is a loosening even when no constant moved. Each runs the
 * whole path refreshFleet runs: stored rows -> qualifiedRestedAnchors ->
 * restedVoltsBefore -> measurementRefusal.
 */
const LOW = crank({ vRest: 12.0, epochS: NOW });
/**
 * A stored row as a SPEC: its volts are a literal, or "the OCV of `soc` at
 * `atTempC` on the Flooded curve, plus `plusV`" - resolved at run time, so the
 * hashed spec (probe.inputsDigest) does not change when the OCV table does,
 * while the vector stays the same distance from the gate.
 */
type VoltSpec = number | { ocvOfSoc: number; atTempC: number; plusV: number };
interface RowSpec { ageS: number; volts: VoltSpec; restedS: number | null; tempC: number }
const row = (ageS: number, volts: VoltSpec, restedS: number | null, tempC = 20): RowSpec => ({ ageS, volts, restedS, tempC });
const resolveRow = (r: RowSpec) => ({
  epoch_s: NOW - r.ageS,
  volts: typeof r.volts === 'number' ? r.volts : ocvFromSoc(r.volts.ocvOfSoc, Chemistry.Flooded, r.volts.atTempC) + r.volts.plusV,
  rested_s: r.restedS,
  temp_c: r.tempC,
});
/**
 * C22(b)'s named example, the B3.3 anchor-temperature swap: an anchor read at
 * 5 C, offered to a 45 C crank, 10 mV over the 70 % point at 25 C. Today the
 * gate converts the anchor at the CRANK's temperature (45 C -> 68 %, refused);
 * converting it at its own 5 C would lift it over 70 %. That swap changes a
 * gate input, not a constant, and must be a reviewed supersession.
 */
const COLD_ANCHOR_V: VoltSpec = { ocvOfSoc: 0.70, atTempC: 25, plusV: 0.010 };
const GATE_INPUT_VECTORS: Record<string, { c: CrankEvent; rows: RowSpec[]; batteryStartS?: number }> = {
  'anchor-13h-old': { c: LOW, rows: [row(13 * 3600, 12.70, 43200)] },
  'anchor-after-crank': { c: LOW, rows: [row(-600, 12.70, 43200)] },
  'anchor-same-second': { c: LOW, rows: [row(0, 12.70, 43200)] },
  'anchor-65min-prediction': { c: LOW, rows: [row(2 * 3600, 12.70, 3900)] },
  'anchor-unknown-rest': { c: LOW, rows: [row(2 * 3600, 12.70, null)] },
  'anchor-previous-battery': { c: LOW, rows: [row(2 * 3600, 12.70, 43200)], batteryStartS: NOW - 3600 },
  'anchor-on-frozen-crank': { c: { ...LOW, tempFrozen: true }, rows: [row(2 * 3600, 12.70, 43200)] },
  'anchor-on-no-temperature': { c: { ...LOW, tempC: null, flags: 0 }, rows: [row(2 * 3600, 12.70, 43200)] },
  'anchor-on-rest-uncertain': { c: { ...LOW, flags: CFlag.TEMP_VALID | CFlag.REST_UNCERTAIN }, rows: [row(2 * 3600, 12.70, 43200)] },
  'anchor-on-no-start': { c: { ...LOW, flags: CFlag.TEMP_VALID | CFlag.NO_START }, rows: [row(2 * 3600, 12.70, 43200)] },
  'anchor-also-low': { c: LOW, rows: [row(2 * 3600, 12.05, 43200)] },
  'anchor-colder-than-crank-near-gate': { c: { ...LOW, tempC: 45 }, rows: [row(2 * 3600, COLD_ANCHOR_V, 43200, 5)] },
};

/**
 * The R3 pre-crank LOG path (C22(b), the half the stored rows cannot cover):
 * a below-gate crank whose own log is built so that exactly one of
 * preCrankRestReading's conditions refuses it. Each runs the whole path
 * refreshFleet / historyAnchors run: listSamples (26 h) -> buildRests ->
 * preCrankRestReading -> restedVoltsBefore -> measurementRefusal, through the
 * live preCrankLogAnchors. The quiet rest reads 12.70-12.75 V, far over the
 * gate, so whichever condition is dropped lets the crank through.
 */
const R3_CRANK_S = NOW;
function r3Log(spec: { quietS: number; endsBeforeCrankS: number; engineAfterS?: number; workingSensor?: boolean }): MockRow[] {
  const out: MockRow[] = [];
  const quietEnd = R3_CRANK_S - spec.endsBeforeCrankS - (spec.engineAfterS ?? 0);
  const quietStart = quietEnd - spec.quietS;
  // workingSensor (B3.3): the temperature steps one LSB every 10 min. A flat 20.00 °C for 8 h is a stuck
  // sensor under B1.6's parked rule, and SOH-5 converts the anchor at its own temperature, so a flat log's
  // anchor no longer lifts the crank (the original control is now refused - a tightening).
  const tempAt = (t: number) => (spec.workingSensor ? 20 + (Math.floor(t / 600) % 2) * 0.0625 : 20);
  for (let t = quietStart - 600; t < quietStart; t += 60) out.push({ epoch_s: t, volts: 14.2, amps: 15, temp_c: tempAt(t) });
  for (let t = quietStart; t <= quietEnd; t += 60) {
    out.push({ epoch_s: t, volts: Math.round((12.70 + 0.05 * Math.exp(-(t - quietStart) / 3600)) * 1e4) / 1e4, amps: -0.02, temp_c: tempAt(t) });
  }
  if (spec.engineAfterS) {
    for (let t = quietEnd + 60; t <= quietEnd + spec.engineAfterS; t += 60) out.push({ epoch_s: t, volts: 14.2, amps: 15, temp_c: 20 });
  }
  return out;
}
const R3_VECTORS: Record<string, MockRow[]> = {
  // Construction control, NOT pinned: 8 h quiet up to 60 s before the key. Lifted today.
  'r3-control-8h-60s': r3Log({ quietS: 8 * 3600, endsBeforeCrankS: 60 }),
  // A settled, direct reading of the rest the crank ended - but 3 h + 60 s before it (PRE_CRANK_MAX_GAP_S).
  'r3-gap-3h-plus-60s': r3Log({ quietS: 8 * 3600, endsBeforeCrankS: 3 * 3600 + 60 }),
  // The rest is only 3.5 h long, so its reading is not 'direct' (SETTLED_REST_S).
  'r3-rest-3.5h-not-direct': r3Log({ quietS: 3.5 * 3600, endsBeforeCrankS: 60 }),
  // An 8 h rest closed by the engine 30 min before the crank: not the rest the crank ended (ongoing).
  'r3-rest-ended-by-engine': r3Log({ quietS: 8 * 3600, endsBeforeCrankS: 20 * 60, engineAfterS: 10 * 60 }),
  // B3.3 construction control, NOT pinned: the same 8 h rest with a working temperature sensor. Lifted today
  // (its anchor at 8 h less settlingBoundV(8) = 100 mV is still far over the gate).
  'r3-control-8h-60s-working-sensor': r3Log({ quietS: 8 * 3600, endsBeforeCrankS: 60, workingSensor: true }),
};
const R3_CONTROL = 'r3-control-8h-60s-working-sensor';
const r3Crank = (i: number) => crank({ seq: 1000 + i, vRest: 12.0, epochS: R3_CRANK_S });
for (const [id, log] of Object.entries(R3_VECTORS)) mockLogs[`r3:${id}`] = log;
const gateWithRows = (g: (typeof GATE_INPUT_VECTORS)[string]) =>
  measurementRefusal(g.c, Chemistry.Flooded, restedAnchorBefore(qualifiedRestedAnchors(g.rows.map(resolveRow), g.batteryStartS ?? null), g.c.epochS));

/* ---- real-data vectors (in-sample regression pins) */

interface VecCrank {
  id: string; device: string; chemistry: number; firmware: string; seq: number; epochS: number;
  vRest: number; vMin: number; iPeak: number; iAtVmin: number | null; rInt: number | null;
  tempC: number | null; flags: number; tempFrozen: boolean;
}
interface VecStretch { id: string; q0: number; raw: [number, number, number]; n: [number, number, number]; analysisVerdict: string }
interface Vectors {
  cranks: VecCrank[];
  anchors: Record<string, { stored: { epoch_s: number; volts: number; rested_s: number | null; temp_c: number | null }[]; log: RestedAnchor[] }>;
  stretches: VecStretch[];
  /** The raw 26 h logs before the real below-gate cranks, for the live R3 path. */
  r3logs: Record<string, LogTuple[]>;
  /** The raw log within FROZEN_LOOK_S of 733a #79-95, for the live frozen-temperature detector. */
  frozenlogs: Record<string, LogTuple[]>;
  /** E34: each crank's capture uptime_ms (crank_events), per device and seq - kept apart so no crank input changes. */
  uptimes: Record<string, Record<string, number>>;
}
const VEC = VEC_JSON as unknown as Vectors;
for (const [dev, rows] of Object.entries(VEC.r3logs)) {
  mockLogs[dev] = rows.map(([epoch_s, volts, amps, temp_c]) => ({ epoch_s, volts, amps, temp_c }));
}

/**
 * E34 (OPEN_WORK E34, Chris 2026-11-11): every vector carries what decides a LOADED start, as the app attaches it -
 * its own capture uptime (VEC.uptimes, real) and the gap to the board's previous crank among every crank of that
 * board in the vectors (withStartGaps, as markCrankContext does with deviceCranks). Before E34 these were absent
 * (uptimeMs 1, no gap), which is the strict side; with them, a REST_UNCERTAIN record is a loaded start or not
 * exactly as on the phone, so the verdicts below see the loosening.
 */
const VEC_GAPS = new Map<string, number | null | undefined>();
for (const dev of new Set(VEC.cranks.map((v) => v.device))) {
  const mine = VEC.cranks.filter((v) => v.device === dev);
  for (const g of withStartGaps(mine, mine)) VEC_GAPS.set(g.id, g.prevStartGapS);
}
const vecCrank = (v: VecCrank): GradedCrank => ({
  ...crank({
    seq: v.seq, epochS: v.epochS, vRest: v.vRest, vMin: v.vMin, iPeak: v.iPeak, iAtVmin: v.iAtVmin,
    rInt: measuredRInt(v.rInt), tempC: v.tempC, flags: v.flags, ...(v.tempFrozen ? { tempFrozen: true } : {}),
    uptimeMs: VEC.uptimes[v.device]?.[String(v.seq)] ?? 0,
  }),
  prevStartGapS: VEC_GAPS.get(v.id),
});

/**
 * Live pre-crank log anchors per device, filled by precomputeAsync(): the
 * app's own preCrankLogAnchors over VEC.r3logs, given the stored and pinned
 * anchors as `have` (so, as in the app, only cranks still below the gate are
 * read - today the four whose logs are in r3logs).
 */
const LIVE_R3: Record<string, RestedAnchor[]> = {};
/**
 * refreshFleet / historyAnchors: stored rows through qualifiedRestedAnchors,
 * the pinned pre-crank log anchors of cranks the gate admits, and the LIVE
 * R3 anchors for the cranks it refuses.
 */
const pinnedAnchorsOf = (dev: string): RestedAnchor[] =>
  [...qualifiedRestedAnchors(VEC.anchors[dev].stored, null), ...VEC.anchors[dev].log];
const anchorsOf = (dev: string): RestedAnchor[] => {
  const live = LIVE_R3[dev];
  if (!live) throw new Error(`live R3 anchors for ${dev} were not computed`);
  return [...pinnedAnchorsOf(dev), ...live];
};
// B3.3 (SOH-5, C3): every gate call passes the WHOLE anchor (restedAnchorBefore), as the app's call sites
// do; the deprecated volts-only restedVoltsBefore is never converted and would pin a stricter path the app
// no longer takes.
const crankGate = (v: VecCrank) => measurementRefusal(vecCrank(v), v.chemistry, restedAnchorBefore(anchorsOf(v.device), v.epochS));
/** isMeasurementGrade, the predicate computeSoh and the screens call, on the same anchors. */
const crankGrade = (v: VecCrank) => isMeasurementGrade(vecCrank(v), v.chemistry, restedAnchorBefore(anchorsOf(v.device), v.epochS));
/**
 * computeSoh on one record, as refreshFleet calls it (restedOcv = the stored
 * and pre-crank anchors, a rating, no baseline), ten minutes after the crank:
 * usable when it survived computeSoh's own crank filter and gave a resistance.
 */
/** sohUsable's non-crank arguments, hashed into probe.inputsDigest. */
const SOH_USABLE_ARGS = { ratedCca: 600, baselineResistance: null, installedAt: null, readDelayS: 600 } as const;
const sohUsable = (v: VecCrank) => {
  const r = computeSoh({
    cranks: [vecCrank(v)], ratedCca: SOH_USABLE_ARGS.ratedCca, chemistry: v.chemistry as Chemistry,
    baselineResistance: SOH_USABLE_ARGS.baselineResistance, installedAt: SOH_USABLE_ARGS.installedAt,
    now: v.epochS + SOH_USABLE_ARGS.readDelayS, restedOcv: anchorsOf(v.device),
  });
  return r.cranksUsable === 1 && r.resistance != null;
};

/**
 * The SoC alert's INPUT (C22(b) 'SoC alert gate input', C1). The pins above
 * hand evaluateAlerts a SocState directly, so a change to what PRODUCES it
 * (C1's example: B3.2 seeding at confidence 0.30, under the 0.5 gate, so the
 * point rule never fires) was invisible. Here the stored rows the app seeds
 * from go through the live seedSocFromOcv and then evaluateAlerts. Real rows:
 * every stored ocv_readings row in the vectors file with rested_s >= 43200 -
 * the board's 12 h reading, the one row kind both call sites (refreshFleet's
 * 'direct' pick, connectTo's rested_s >= SETTLED_REST_S) seed from whatever
 * SETTLED_REST_S is - read ten minutes later. Today the Falcon's 12 h row
 * (12.132 V at 37.6 C, about 33 %) raises soc_critical. Synthetic rows add a
 * low and a critical 12 h rest and a low 4 h rest at 25 C.
 */
const SOC_PRODUCER_SYNTHETIC: Record<string, { volts: number; temp_c: number; rested_s: number }> = {
  'synthetic-12h-12.20V-25C': { volts: 12.20, temp_c: 25, rested_s: 43200 },
  'synthetic-12h-12.10V-25C': { volts: 12.10, temp_c: 25, rested_s: 43200 },
  'synthetic-4h-12.20V-25C': { volts: 12.20, temp_c: 25, rested_s: 14400 },
};
/** How long after each row's epoch the SoC producer reads it (hashed into probe.inputsDigest). */
const SOC_PRODUCER_ARGS = { readDelayS: 600 } as const;
function socProducerRaises(): string[] {
  const out: string[] = [];
  const run = (id: string, r: { epoch_s: number; volts: number; temp_c: number | null; rested_s: number | null }, chem: Chemistry) => {
    const nowS = r.epoch_s + SOC_PRODUCER_ARGS.readDelayS;
    const seeded = seedSocFromOcv(r, chem, nowS);
    if (!seeded) return;
    out.push(...raisedAtLeast(id, evaluateAlerts(ctx({ socState: seeded, now: nowS }))));
  };
  for (const [dev, a] of Object.entries(VEC.anchors)) {
    const chem = VEC.cranks.find((v) => v.device === dev)!.chemistry as Chemistry;
    for (const r of a.stored) if ((r.rested_s ?? 0) >= 43200) run(`${dev.slice(-4)}@${r.epoch_s}`, r, chem);
  }
  for (const [id, r] of Object.entries(SOC_PRODUCER_SYNTHETIC)) run(id, { epoch_s: NOW, ...r }, Chemistry.Flooded);
  return out.sort();
}

/**
 * The SoC alert's SECOND producer (connectTo's live seed): a frame from the
 * board's estimator through the live seedSocFromLiveEstimator. Each vector is
 * the control with ONE field changed, and must seed nothing - a torn or
 * misdecoded frame is not a 0.001 V or 20 V battery, a 13.0 V terminal is a
 * charging rail rather than a rest, and a virgin or not-yet-run estimator is
 * not a measurement. The control (not pinned) seeds today, so each refusal is
 * that field's alone. The specs are hashed into probe.inputsDigest; the frame
 * they override is the all-zero decoded frame (decodeRawState), as in
 * test-utils/fakeRawState.
 */
const LIVE_SEED_CONTROL: Partial<RawEstimatorState> = {
  reboots: 20, tripChgAs: 5, estimatorsRan: true, lastOcvEpoch: NOW - 2 * 3600, lastOcvVolts: 12.40,
  lastOcvTempC: 20, lastOcvRestedS: 43200,
};
const LIVE_SEED_VECTORS: Record<string, Partial<RawEstimatorState>> = {
  'live-volts-0.001': { lastOcvVolts: 0.001 },
  'live-volts-20': { lastOcvVolts: 20 },
  'live-volts-10.99-under-min-rest': { lastOcvVolts: 10.99 },
  'live-volts-13.0-charging-rail': { lastOcvVolts: 13.0 },
  'live-volts-null': { lastOcvVolts: null },
  'live-estimators-not-run': { estimatorsRan: false },
  'live-unpopulated-frame': { reboots: 0, tripChgAs: 0 },
  'live-no-anchor-epoch': { lastOcvEpoch: 0 },
  'live-anchor-older-than-12h': { lastOcvEpoch: NOW - 43200 - 1 },
  'live-anchor-in-the-future': { lastOcvEpoch: NOW + 600 },
};
function zeroRawFrame(): RawEstimatorState {
  const b = new Uint8Array(124);
  b[0] = 1;
  new DataView(b.buffer).setUint16(b.length - 2, crc16(b, 0, b.length - 2), true);
  return decodeRawState(b);
}
const liveSeed = (over: Partial<RawEstimatorState>) =>
  seedSocFromLiveEstimator({ ...zeroRawFrame(), ...LIVE_SEED_CONTROL, ...over }, Chemistry.Flooded, NOW);

/**
 * The SoH alert's INPUT (D51 'pinned as gate semantics', C2, C11/D53), the
 * twin of the SoC producer above. Every other SoH alert pin hands
 * evaluateAlerts a literal SohResult, so a computeSoh change that silences
 * the alert - a Rough cap on confidence under the 0.4 gate, 'unknown' on every
 * rated-basis result, an extra cranksUsable conjunct - was invisible. Here
 * crank histories go through the live computeSoh and then evaluateAlerts.
 *
 * REAL (in-sample regression pin, NOT evidence): each board's crank records,
 * as refreshFleet hands them over - the newest HEADLINE_CRANK_WINDOW, newest
 * first, with the stored and pre-crank anchors as restedOcv, the battery row's
 * rating (rated_cca 640 on both, baseline_resistance null on both: batteries
 * table and the dataset README) - judged AS OF EVERY RECORD (the headline the
 * app would have had then; restedVoltsBefore already ignores later anchors),
 * read ten minutes later. installedAt is left null: it moves only the age
 * factor and monthsRemaining, which no raise rule reads. Today 733a's
 * headline raises soh_replace:critical.
 *
 * SYNTHETIC: identical measurement-grade cranks (12.65 V rest, 600 A at vMin,
 * 25 C) at the smallest crank counts that raise today - rated basis n = 5
 * (confidence 5/8 x 0.7 = 0.4375) and baseline basis n = 4 (4/8 = 0.5) - one
 * health in the replace band and one in the watch band each. The resistances
 * are literal ohms, not "a health of x", so a change to the rated reference
 * (expectedNewResistance) that makes these healthier is seen too.
 */
const SOH_RATED_CCA = 640;
/**
 * The SoH producer's non-crank arguments, hashed into probe.inputsDigest with
 * every history, so a computeSoh change cannot be compensated by moving the
 * rating, the baseline or the read delay here (CCA_DERATE x 1.19 offset by a
 * 762 A rating; a baseline reference x 1.15 offset by a smaller baselineOhm).
 */
const SOH_REAL_ARGS = { ratedCca: SOH_RATED_CCA, baselineResistance: null, installedAt: null, readDelayS: 600 } as const;
interface SohHistorySpec { n: number; rOhm: number; baselineOhm: number | null }
const SOH_PRODUCER_SYNTHETIC: Record<string, SohHistorySpec> = {
  'rated-n5-6.4mOhm': { n: 5, rOhm: 0.0064, baselineOhm: null },     // 3.544/6.4 = 0.554: replace
  'rated-n5-4.7mOhm': { n: 5, rOhm: 0.0047, baselineOhm: null },     // 0.754: watch
  'baseline-n4-6.4mOhm': { n: 4, rOhm: 0.0064, baselineOhm: 0.0035 }, // 0.547: replace
  'baseline-n4-4.7mOhm': { n: 4, rOhm: 0.0047, baselineOhm: 0.0035 }, // 0.745: watch
};
/** The history a spec stands for: n daily cranks, newest first, the newest an hour before NOW. */
const sohHistory = (s: SohHistorySpec): CrankEvent[] => Array.from({ length: s.n }, (_, k) => crank({
  seq: s.n - k, epochS: NOW - 3600 - k * 86400, vRest: 12.65, vMin: 12.65 - s.rOhm * 600, iAtVmin: -600, iPeak: -600,
  tempC: 25, flags: CFlag.TEMP_VALID,
}));
/** Everything sohOfSynthetic hands computeSoh besides `now` (NOW, a literal) and restedOcv ([]): hashed whole. */
const sohSyntheticInput = (s: SohHistorySpec) => ({
  spec: s, ratedCca: SOH_RATED_CCA, chemistry: Chemistry.Flooded, history: sohHistory(s),
});
const sohOfSynthetic = (s: SohHistorySpec, n = s.n) => computeSoh({
  cranks: sohHistory({ ...s, n }), ratedCca: SOH_RATED_CCA, chemistry: Chemistry.Flooded,
  baselineResistance: s.baselineOhm, installedAt: null, now: NOW, restedOcv: [],
});
/** Newest first, as listCranks orders them (epoch_s DESC, seq DESC). */
const newestFirst = (xs: VecCrank[]) => [...xs].sort((a, b) => (b.epochS - a.epochS) || (b.seq - a.seq));
function sohProducerRaises(): string[] {
  const out: string[] = [];
  const emit = (id: string, r: SohResult, nowS: number) => {
    out.push(...raisedAtLeast(id, evaluateAlerts(ctx({ soh: r, now: nowS }))
      .filter((a) => a.kind === 'soh_replace' || a.kind === 'soh_watch')));
  };
  for (const dev of Object.keys(VEC.anchors)) {
    const all = newestFirst(VEC.cranks.filter((v) => v.device === dev));
    const chem = all[0].chemistry as Chemistry;
    const anchors = anchorsOf(dev);
    all.forEach((asOf, i) => {
      const window = all.slice(i, i + HEADLINE_CRANK_WINDOW).map(vecCrank);
      const nowS = asOf.epochS + SOH_REAL_ARGS.readDelayS;
      emit(`${dev.slice(-4)}@#${asOf.seq}`, computeSoh({
        cranks: window, ratedCca: SOH_REAL_ARGS.ratedCca, chemistry: chem, baselineResistance: SOH_REAL_ARGS.baselineResistance,
        installedAt: SOH_REAL_ARGS.installedAt, now: nowS, restedOcv: anchors,
      }), nowS);
    });
  }
  for (const [id, s] of Object.entries(SOH_PRODUCER_SYNTHETIC)) emit(`synthetic:${id}`, sohOfSynthetic(s), NOW);
  return out.sort();
}

/**
 * E45 (d), REAL (in-sample regression pin, NOT evidence): the new battery of 1c8f5733cfae (fixtures/e45Swap_*, its
 * starts #36-#49 by time), judged as of each of its starts as fleetHealth would then - the starts so far, marked
 * (rest class from the record, the other crank records, the real log and the board's live time-excluding
 * annotations - INTERLEAVED 11-16 18:24:10Z makes #38/#39 'unknown'; final unknowns; capture revision 4), the
 * battery row's rating (640 CCA, 'user'), its learned reference from the starts so far, read ten minutes later.
 * learned = false is the rated basis, what the app did before E45: from #42 (11-17 21:56Z) it raised soh_watch, as it
 * did in the field (11-17 21:57Z). The lock records that the learned basis no longer does, citing the evidence
 * (alerts.sohRatedBasisCfaeNewE45 superseded by alerts.sohLearnedBasisE45).
 */
const E45_NEW = 'c6a66965-caac-440a-9e3d-55c689fc4f18';
const E45_REMOVED = 1794855362;
const E45_ARGS = { installedAt: 1794855327, createdAt: 1794855362, replacedAtS: E45_REMOVED, ratedCca: 640, readDelayS: 600 } as const;
function e45Marked(): GradedCrank[] {
  const rows = (E45_SWAP.samples as number[][]).map(([epoch_s, volts, amps]) => ({ epoch_s, volts, amps })).sort((a, b) => a.epoch_s - b.epoch_s);
  const board = (E45_SWAP.cranks as any[]).map((c) => ({ seq: c.seq, epochS: c.epoch_s }));
  return (E45_SWAP.cranks as any[]).filter((c) => c.epoch_s >= E45_REMOVED).map((c) => {
    const k = crank({
      seq: c.seq, uptimeMs: c.uptime_ms, epochS: c.epoch_s, vRest: c.v_rest, vMin: c.v_min, iPeak: c.i_peak, durationMs: c.duration_ms,
      rInt: c.r_int, ccaEst: c.cca_est, tempC: c.temp_c, sampleCount: c.sample_count, flags: c.flags, bucketMs: c.bucket_ms,
      prePoints: c.pre_points ?? 0, vMax: c.v_max, iMax: c.i_max, iAtVmin: c.i_at_vmin, tVminMs: c.t_vmin_ms, tIpeakMs: c.t_ipeak_ms,
      tRecoverMs: c.t_recover_ms, tCatchMs: c.t_catch_ms,
    });
    const w = restLogRows(rows, k.epochS);
    const restClass = restedStart(k, w, { cranks: board, timeFaults: timeFaultsOf(E45_SWAP.annotations as never, '1c8f5733cfae') });
    const restFinal = restClass === 'unknown' && restUnknownIsFinal(k);
    return { ...k, restClass, captureRev: c.capture_rev, dqKinds: [], ...(restFinal ? { restFinal } : {}) } as GradedCrank;
  });
}
function sohLearnedBasisRaises(learned: boolean): string[] {
  const all = e45Marked().sort((a, b) => ((b.epochS ?? 0) - (a.epochS ?? 0)) || (b.seq - a.seq));
  const board = (E45_SWAP.cranks as any[]).map((c) => ({ seq: c.seq, epochS: c.epoch_s }));
  const out: string[] = [];
  all.forEach((asOf, i) => {
    const sofar = all.slice(i);
    const nowS = asOf.epochS! + E45_ARGS.readDelayS;
    const L = learned ? learnedReference({
      cranks: sofar, chemistry: Chemistry.Flooded, installedAt: E45_ARGS.installedAt, createdAt: E45_ARGS.createdAt,
      replacedAtS: E45_ARGS.replacedAtS, deviceCranks: board.filter((b) => b.epochS <= asOf.epochS!),
    }) : null;
    const r = computeSoh({
      cranks: sofar, legacyCranks: sofar.slice(0, HEADLINE_CRANK_WINDOW), ratedCca: E45_ARGS.ratedCca, chemistry: Chemistry.Flooded,
      baselineResistance: null, learnedReference: L, installedAt: E45_ARGS.installedAt, now: nowS, restedOcv: [],
    });
    out.push(...raisedAtLeast(`cfaeNew@#${asOf.seq}`, evaluateAlerts(ctx({ soh: r, now: nowS }))
      .filter((a) => a.kind === 'soh_replace' || a.kind === 'soh_watch')));
  });
  return out.sort();
}

/**
 * E10: a battery inside SOH_BOX at 25 °C, so outside-validated-domain can come
 * only from the capture segment. Hashed in probe.inputsDigest.
 */
const UNCHECKED_SEGMENT_INPUT = {
  ratedCca: 640, ratedAh: 50, chemistry: Chemistry.Flooded, deviceId: '441d644f733a', rOhm: 0.0047,
  wear: { status: 'published', monthsMid: 24, monthsLo: 18, monthsHi: 30 },
};
function uncheckedSegmentCapped(rev: number): string[] {
  const { rOhm, wear, ...battery } = UNCHECKED_SEGMENT_INPUT;
  const hist = (n: number, restClass: GradedCrank['restClass']): GradedCrank[] =>
    sohHistory({ n, rOhm, baselineOhm: null }).map((c) => ({ ...c, captureRev: rev, restClass }));
  const input = (cranks: GradedCrank[]) => ({ cranks, ...battery, installedAt: null, now: NOW, restedOcv: [] });
  const r = computeSoh(input([...hist(5, 'rested'), ...hist(5, 'restart').map((c) => ({ ...c, seq: c.seq + 10, epochS: c.epochS! - 864000 }))]));
  const qs: Record<string, Qualified | null | undefined> = {
    headline: r.q, 'subset-rested': r.subsets.rested.q, 'subset-all': r.subsets.all.q, 'subset-restarts': r.subsets.restarts.q,
    'provisional-rested-few': provisionalSoh(input(hist(2, 'rested')), null)?.q,
    'provisional-restarts': provisionalSoh(input(hist(2, 'restart')), null)?.q,
    eol: eolMethods({ wear: { ...wear, segment: crankSegmentKey({ captureRev: rev }) } as unknown as WearTrend })[0].qualified,
  };
  const atLine = wearCard({ ...wear, monthsLo: -1, segment: crankSegmentKey({ captureRev: rev }) } as unknown as WearTrend, 'replace');
  return [...Object.entries(qs).filter(([, q]) => q?.caps.includes('outside-validated-domain')).map(([id]) => id),
    ...(atLine?.tier === 'rough' ? ['wear-card-at-line'] : [])].sort();
}

/** Results of the async (log-reading) probes, filled before resolveCurrent runs. */
const ASYNC: Record<string, unknown> = {};

async function precomputeAsync(): Promise<void> {
  for (const dev of Object.keys(VEC.anchors)) {
    const cranks = VEC.cranks.filter((v) => v.device === dev).map(vecCrank)
      .sort((a, b) => (b.epochS ?? 0) - (a.epochS ?? 0));
    const chem = VEC.cranks.find((v) => v.device === dev)!.chemistry as Chemistry;
    LIVE_R3[dev] = await preCrankLogAnchors(dev, cranks, chem, pinnedAnchorsOf(dev), Infinity);
  }
  const r3: { id: string; accepted: boolean }[] = [];
  let i = 0;
  for (const id of Object.keys(R3_VECTORS)) {
    const c = r3Crank(i++);
    const anchors = await preCrankLogAnchors(`r3:${id}`, [c], Chemistry.Flooded, [], Infinity);
    r3.push({ id, accepted: measurementRefusal(c, Chemistry.Flooded, restedAnchorBefore(anchors, c.epochS)) == null });
  }
  ASYNC.r3 = r3;
  // The frozen-temperature detector's WRAPPER (lib/tempHealth markFrozenTemps:
  // the log read, FROZEN_LOOK_S, RAW_COVERS_S, the raw/rollup choice), live on
  // the real 10-18 fixture - not only frozenRunAround on rows handed to it.
  const fz = FROZEN_FIX as unknown as { cranks: { seq: number; epoch_s: number; temp_c: number }[]; log: LogTuple[] };
  mockLogs[FROZEN_DEV] = fz.log.map(([epoch_s, volts, amps, temp_c]) => ({ epoch_s, volts, amps, temp_c }));
  const marked = await markFrozenTemps(FROZEN_DEV, fz.cranks.map((c) => crank({ seq: c.seq, epochS: c.epoch_s, tempC: c.temp_c })));
  // And on the real records whose +/-24 h log is in the vectors file (733a
  // #79-95): all 11 real temp-frozen verdicts (#85-95) come from the detector
  // itself. Listed as 'vectors:733a#<seq>', beside the fixture's two.
  const real: string[] = [];
  for (const [dev, log] of Object.entries(VEC.frozenlogs)) {
    const key = `frozenlog:${dev}`;
    mockLogs[key] = log.map(([epoch_s, volts, amps, temp_c]) => ({ epoch_s, volts, amps, temp_c }));
    const recs = frozenLogRecords(dev);
    const live = await markFrozenTemps(key, recs.map(vecCrankAsLogged));
    for (const c of live) if (c.tempFrozen === true) real.push(`vectors:${dev.slice(-4)}#${c.seq}`);
  }
  ASYNC.frozenReal = real.sort();
  ASYNC.frozenLive = [...marked.filter((c) => c.tempFrozen === true).map((c) => `733a#${c.seq}`), ...real].sort();
}
const FROZEN_DEV = 'fixture:frozenTemp_733a_2026-10-18';
/** The records of `dev` whose whole +/-FROZEN_LOOK_S window starts inside its frozen log (733a #79-95). */
const frozenLogRecords = (dev: string): VecCrank[] => {
  const log = VEC.frozenlogs[dev];
  return VEC.cranks.filter((v) => v.device === dev && v.epochS - 86400 >= log[0][0] - 60 && v.epochS <= log[log.length - 1][0]);
};
/** A record as the board logged it, BEFORE markFrozenTemps: the generated tempFrozen is dropped. */
const vecCrankAsLogged = (v: VecCrank): CrankEvent => vecCrank({ ...v, tempFrozen: false });

/** Three window means as the minimal rest cdrWorkings averages back to exactly those means. */
const triplePoints = ([v0, v1, v2]: [number, number, number]) =>
  [{ t: 15, volts: v0, tempC: null }, { t: 35, volts: v1, tempC: null }, { t: 55, volts: v2, tempC: null }];

type LogTuple = [number, number, number, number | null];
const rowsOf = (l: LogTuple[]): RestLogRow[] => l.map(([epoch_s, volts, amps, temp_c]) => ({ epoch_s, volts, amps, temp_c }));

/** Every 65-minute reading the live rest pipeline finds in the in-repo real rest fixtures, keyed by stretch start. */
function fixtureReadings65(): { id: string; accepted: boolean }[] {
  const out: { id: string; accepted: boolean }[] = [];
  const add = (tag: string, rests: ReturnType<typeof buildRests>) => {
    for (const r of rests) for (const x of r.readings65) {
      let id = `${tag}:${x.source}:${x.startS}`;
      for (let k = 2; out.some((o) => o.id === id); k++) id = `${tag}:${x.source}:${x.startS}#${k}`;
      out.push({ id, accepted: x.volts != null });
    }
  };
  const ema = EMA_RESTS as unknown as { rests: { endsCrankSeq: number; log: LogTuple[] }[] };
  for (const r of ema.rests) add(`ocvEmaRests_733a/${r.endsCrankSeq}`, buildRests({ log: rowsOf(r.log), board: [], stored: [] }));
  type Board = { log: LogTuple[]; board: BoardOcv[]; stored: StoredOcv[]; reads: BoardRead[] };
  const f = RESTS_1002 as unknown as { lukesmobile: Board; falcon: Board };
  for (const [tag, b] of [['rests_2026-10-02/lukesmobile', f.lukesmobile], ['rests_2026-10-02/falcon', f.falcon]] as const) {
    add(tag, buildRests({ log: rowsOf(b.log), board: b.board, stored: b.stored, reads: b.reads }));
  }
  return out;
}

const refusedIds = (xs: { id: string; accepted: boolean }[]) => xs.filter((x) => !x.accepted).map((x) => x.id).sort();

/**
 * JSON with object keys sorted at every depth: the same value always hashes
 * the same. Keys whose value is undefined are left out, as JSON.stringify
 * does, so an optional field added to a helper's defaults as undefined does
 * not move a hash; a field with a real default does, as it should.
 */
function canonical(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map((y) => (y === undefined ? 'null' : canonical(y))).join(',')}]`;
  if (x && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(x);
}
const digest = (x: unknown) => createHash('sha256').update(canonical(x)).digest('hex').slice(0, 16);

/**
 * One `<kind>:<id>:<sha256/16>` element per input behind a verdict entry: each
 * real crank, stretch, anchor set and log here, and each rest or board of the
 * shared in-repo fixtures the verdicts also read. Pinned 'removed': editing or
 * deleting an input loses its element (a violation even when every verdict is
 * unchanged - the inputs cannot be nudged to keep a loosened gate green);
 * appending one adds an element (a tightening).
 */
function inputsDigest(): string[] {
  const out: string[] = [];
  for (const c of VEC.cranks) out.push(`crank:${c.id}:${digest(c)}`);
  for (const s of VEC.stretches) out.push(`stretch:${s.id}:${digest(s)}`);
  for (const [dev, a] of Object.entries(VEC.anchors)) out.push(`anchors:${dev}:${digest(a)}`);
  for (const [dev, l] of Object.entries(VEC.r3logs)) out.push(`r3log:${dev}:${digest(l)}`);
  for (const [dev, l] of Object.entries(VEC.frozenlogs)) out.push(`frozenlog:${dev}:${digest(l)}`);
  // E34: appended (a tightening) - the uptimes kept apart from the crank inputs.
  for (const [dev, u] of Object.entries(VEC.uptimes)) out.push(`uptimes:${dev}:${digest(u)}`);
  // The shared fixtures' data, not their _note prose.
  const ema = EMA_RESTS as unknown as { rests: { endsCrankSeq: number }[] };
  ema.rests.forEach((r, i) => out.push(`ocvEmaRests_733a:${i}/${r.endsCrankSeq}:${digest(r)}`));
  for (const [k, v] of Object.entries(RESTS_1002 as unknown as Record<string, unknown>)) {
    if (k !== '_note') out.push(`rests_2026-10-02:${k}:${digest(v)}`);
  }
  const fz = FROZEN_FIX as unknown as { cranks: unknown; log: unknown };
  out.push(`frozenTemp_733a_2026-10-18:cranks:${digest(fz.cranks)}`, `frozenTemp_733a_2026-10-18:log:${digest(fz.log)}`);
  return out.sort();
}

/*
 * B4.4 (C1, C2, C14, D51, D52): the qualified alert rules' GATE SEMANTICS, pinned by what they do on
 * fixed contexts (plan 14.1 C1: "a ratchet entry that pins the gate's input semantics, not just the 0.5
 * number"). Literal inputs (a Qualified, a ParkedDraw), so no producer change can move them silently.
 */
const qCharge = (value: number | null, lo: number | null, hi: number | null, tier: Qualified['tier']): Qualified => ({
  quantity: 'charge_pct', value, lo, hi, tier, caps: [], terms: [], reason: tier === 'withheld' ? 'the range is wider than the Rough bar' : '', unlocks: [],
});
const parked = (band: 'high' | 'elevated' | null, drawA: number, bandA: number): ParkedDraw => ({
  kind: band ? 'assessed' : 'inconclusive', drawA, bandA, ...(band ? { band } : {}), detail: '', net: true, charging: drawA < 0,
  quiescentS: 36000, caps: band ? [] : ['unzeroed-current'], tempInvalidFraction: 0, excludedBy: [],
});
const sohFull = (over: Partial<SohResult>): SohResult => soh({
  headlineSet: 'rested', caption: null, precisionLo: 0.64, precisionHi: 0.68, coverage: 0.9, asOfEpochS: NOW, segment: 'B',
  q: { quantity: 'health_pct', value: 66, lo: 55, hi: 77, tier: 'estimated', caps: [], terms: [], reason: '', unlocks: [] },
  legacy: { soh: null, band: 'unknown', confidence: 0, n: 0 }, ...over,
} as Partial<SohResult>);
const ALT_LOW_733A = { offsetCal: { deviceId: '441d644f733a', zeroed: false }, tempValid: true, firstSeen: { alternator_low: NOW - 1200 } };

/** Contexts on which a B4.4 rule raises (D51: each is a raise today's rule alone would not make). */
const QUALIFIED_RAISE_VECTORS: Record<string, AlertContext> = {
  'soc-band-rough-under-50': ctx({ charge: qCharge(30, 5, 40, 'rough') }),
  'soc-band-rough-under-35': ctx({ charge: qCharge(20, 5, 34, 'rough') }),
  'soc-point-estimated-45': ctx({ charge: qCharge(45, 40, 52, 'estimated') }),
  'soc-ceiling-42': ctx({ chargeCeiling: { hiPct: 42 } }),
  'parasitic-band-high': ctx({ parked: parked('high', 0.2, 0.062) }),
  'parasitic-band-elevated': ctx({ parked: parked('elevated', 0.12, 0.062) }),
  'temp-sensor-absent': ctx({ tempSensorFault: { kind: 'TEMP_ABSENT', fromS: NOW - 3600 } }),
  'temp-sensor-frozen': ctx({ tempSensorFault: { kind: 'TEMP_FROZEN', fromS: NOW - 3600 } }),
  // 0.3 A against 733a's unzeroed band at a measured 25 C (375 mA): inconclusive no longer suppresses.
  'alternator-low-inconclusive': ctx({ telemetry: telem({ volts: 13.2, amps: 0.3, tempC: 25, flags: TFlag.ENGINE_RUNNING | TFlag.CHARGING }), altLowMeanAmps: 0.3, ...ALT_LOW_733A }),
  'soh-threshold-band': ctx({ soh: sohFull({ soh: 0.66, band: 'threshold' }) }),
  // E8: the 0.55 ratio as linear health (2 - 1/0.55 = 0.18), under the restated 46 % replace line.
  'soh-legacy-assumed-rating': ctx({ soh: sohFull({ soh: Number.NaN, band: 'unknown', q: null, precisionLo: null, precisionHi: null, legacy: { soh: 0.18, band: 'replace', confidence: 0.9, n: 10, ratingAssumed: true } }) }),
  // E8/L-0119, C1's precedent: a figure withheld for width alone (q.reason is WIDTH_REASON) still raises
  // from its own precision band - never printing the number. Same contexts as the two
  // 'soh-withheld-q-*' QUALIFIED_NEVER_RAISE_VECTORS above, read the other way.
  'soh-ceiling-watch': ctx({ soh: sohFull({ soh: 0.74, band: 'watch', confidence: 0.98, precisionLo: 0.73, precisionHi: 0.76, q: qCharge(null, null, null, 'withheld') }) }),
  'soh-ceiling-replace': ctx({ soh: sohFull({ soh: 0.62, band: 'replace', confidence: 0.98, precisionLo: 0.61, precisionHi: 0.63, q: qCharge(null, null, null, 'withheld') }) }),
};

/** Contexts on which a B4.4 rule must NOT raise: the "never publish an unguarded number" side. */
const QUALIFIED_NEVER_RAISE_VECTORS: Record<string, [AlertContext, VectorKind[]]> = {
  'soc-point-rough': [ctx({ charge: qCharge(45, 30, 60, 'rough') }), ['soc_low', 'soc_critical']],
  'soc-withheld': [ctx({ charge: qCharge(null, null, null, 'withheld') }), ['soc_low', 'soc_critical']],
  'soc-band-touching-50': [ctx({ charge: qCharge(30, 5, 50, 'rough') }), ['soc_low', 'soc_critical']],
  'soc-ceiling-at-50': [ctx({ chargeCeiling: { hiPct: 50 } }), ['soc_low', 'soc_critical']],
  'parasitic-band-inconclusive': [ctx({ parked: parked(null, 0.3, 0.795) }), ['parasitic_drain']],
  'parasitic-charging-point': [ctx({ zeroed: true, telemetry: telem({ amps: 0.3 }), socState: soc({ soc: 0.8, restedSeconds: 3600 }) }), ['parasitic_drain']],
  'alternator-low-band-above': [ctx({ telemetry: telem({ volts: 13.2, amps: 1.5, tempC: 25, flags: TFlag.ENGINE_RUNNING | TFlag.CHARGING }), altLowMeanAmps: 1.5, ...ALT_LOW_733A }), ['alternator_low']],
  'temp-sensor-closed': [ctx({ tempSensorFault: null }), ['temp_sensor_fault']],
  'soh-threshold-unconfident': [ctx({ soh: sohFull({ soh: 0.66, band: 'threshold', confidence: 0.39 }) }), ['soh_replace', 'soh_watch']],
  // B4.4 round 2, NARROWED by E8/L-0119: a health figure whose own qualifier is withheld for width (q.reason
  // is WIDTH_REASON, as qCharge(..., 'withheld') sets it) still raises from its OWN precision band
  // (sohReplaceCeiling/sohWatchCeiling, never printing a number) - that is now the raise side, in
  // QUALIFIED_RAISE_VECTORS below. What never raises from EITHER vector is the OTHER kind: a 'watch' band
  // never raises soh_replace, and a 'replace' band never raises soh_watch (the dispatch is if/else-if).
  'soh-withheld-q-watch': [ctx({ soh: sohFull({ soh: 0.74, band: 'watch', confidence: 0.98, precisionLo: 0.73, precisionHi: 0.76, q: qCharge(null, null, null, 'withheld') }) }), ['soh_replace']],
  'soh-withheld-q-replace': [ctx({ soh: sohFull({ soh: 0.62, band: 'replace', confidence: 0.98, precisionLo: 0.61, precisionHi: 0.63, q: qCharge(null, null, null, 'withheld') }) }), ['soh_watch']],
};

/** C2: open soh alerts a full-shape (computeSoh) result must hold open. */
const QUALIFIED_HOLD_OPEN_VECTORS: Record<string, [VectorKind, AlertContext]> = {
  'soh-unknown-full-shape': ['soh_replace', ctx({ soh: sohFull({ soh: Number.NaN, band: 'unknown', q: null, precisionLo: null, precisionHi: null }) })],
  'soh-withheld-q': ['soh_replace', ctx({ soh: sohFull({ soh: 0.95, band: 'good', precisionLo: 0.9, precisionHi: 0.99, q: qCharge(null, null, null, 'withheld') }) })],
  // E8: '-at-85' is the clear line itself - the 0.85 ratio, 0.8235 linear (a literal just under 2 - 1/0.85, so the
  // input does not move with the code).
  'soh-precision-at-85': ['soh_watch', ctx({ soh: sohFull({ soh: 0.9, band: 'good', precisionLo: 0.8235, precisionHi: 0.95 }) })],
  'soh-legacy-at-85': ['soh_watch', ctx({ soh: sohFull({ soh: 0.95, band: 'good', precisionLo: 0.9, precisionHi: 0.99, legacy: { soh: 0.8235, band: 'good', confidence: 0.9, n: 10 } }) })],
  // B4.4 round 2: batch-1 compared its point with 85 % at any confidence, so an unconfident legacy point holds too.
  'soh-legacy-unconfident-at-85': ['soh_watch', ctx({ soh: sohFull({ soh: 0.95, band: 'good', precisionLo: 0.9, precisionHi: 0.99, legacy: { soh: 0.8235, band: 'good', confidence: 0.2, n: 4 } }) })],
  'soc-band-raised-figure-at-62': ['soc_low', ctx({ socState: soc({ soc: 0.7 }), charge: qCharge(62, 50, 70, 'rough') })],
  'parasitic-band-still-high': ['parasitic_drain', ctx({ telemetry: telem({ amps: -0.01 }), parked: parked('high', 0.2, 0.062) })],
};

/** The ceiling's inputs: a count withheld ONLY for width gives a bound; a cap-withheld or shown one does not. */
const CEILING_INPUT_VECTORS: Record<string, [number, Qualified]> = {
  'width-only': [20, qualify('charge_pct', 20, [{ id: 'ocv-band', label: 'x', lo: 40, hi: 12, resolved: true } as Term])],
  'fault-in-window': [20, qualify('charge_pct', 20, [{ id: 'ocv-band', label: 'x', lo: 40, hi: 12, resolved: true } as Term], ['fault-in-window'])],
  'no-rating': [20, qualify('charge_pct', 20, [{ id: 'ocv-band', label: 'x', lo: 40, hi: 12, resolved: true } as Term], ['no-rating'])],
  'settling': [20, qualify('charge_pct', 20, [{ id: 'ocv-band', label: 'x', lo: 40, hi: 12, resolved: true } as Term], ['settling-under-65min'])],
  'shown': [20, qualify('charge_pct', 20, [{ id: 'ocv-band', label: 'x', lo: 5, hi: 5, resolved: true } as Term])],
  'no-value': [20, qualify('charge_pct', null, [{ id: 'ocv-band', label: 'x', lo: 40, hi: 12, resolved: true } as Term])],
};

/**
 * One `<group>:<id>:<sha256/16>` element per SYNTHETIC input the probes read:
 * every alert raise / never-raise / hold-open context, every refusal probe,
 * every gate-input vector (as its spec: the cold anchor is "OCV(70 %, 25 C) +
 * 10 mV", not a voltage, so an OCV-table change does not trip it), every R3
 * log and crank, the SoC producer's synthetic rows, and each boundary probe's
 * context. Pinned 'removed' like verdict.inputsDigest: nudging a vector to keep
 * a loosened gate green loses its element. The PROBE CODE itself is reviewed,
 * not hashed - a test edit can always delete a probe; it cannot quietly move
 * the data a probe reads.
 */
function probeInputsDigest(): string[] {
  const out: string[] = [];
  for (const [id, c] of Object.entries(RAISE_VECTORS)) out.push(`raise:${id}:${digest(c)}`);
  for (const [id, v] of Object.entries(NEVER_RAISE_VECTORS)) out.push(`neverRaise:${id}:${digest(v)}`);
  for (const [id, v] of Object.entries(HOLD_OPEN_VECTORS)) out.push(`holdOpen:${id}:${digest(v)}`);
  for (const [id, v] of Object.entries(REFUSAL_PROBES)) out.push(`refusal:${id}:${digest(v)}`);
  for (const [id, g] of Object.entries(GATE_INPUT_VECTORS)) out.push(`gateInput:${id}:${digest(g)}`);
  Object.entries(R3_VECTORS).forEach(([id, log], i) => out.push(`r3:${id}:${digest({ log, crank: r3Crank(i) })}`));
  for (const [id, r] of Object.entries(SOC_PRODUCER_SYNTHETIC)) out.push(`socProducer:${id}:${digest(r)}`);
  out.push(`liveSeed:__control__:${digest(LIVE_SEED_CONTROL)}`);
  for (const [id, v] of Object.entries(LIVE_SEED_VECTORS)) out.push(`liveSeed:${id}:${digest(v)}`);
  out.push(`socProducer:__args__:${digest(SOC_PRODUCER_ARGS)}`);
  for (const [id, s] of Object.entries(SOH_PRODUCER_SYNTHETIC)) out.push(`sohProducer:${id}:${digest(sohSyntheticInput(s))}`);
  out.push(`sohProducer:__real__:${digest(SOH_REAL_ARGS)}`);
  // E45 (d): the real swap rows and the battery arguments the learned-basis probe reads.
  out.push(`sohLearnedE45:__real__:${digest({ args: E45_ARGS, cranks: E45_SWAP.cranks, samples: E45_SWAP.samples, annotations: E45_SWAP.annotations })}`);
  out.push(`uncheckedSegment:__input__:${digest(UNCHECKED_SEGMENT_INPUT)}`);
  out.push(`healthUsable:__args__:${digest(SOH_USABLE_ARGS)}`);
  for (const [id, b] of Object.entries(BOUNDARY_BASES)) out.push(`boundary:${id}:${digest(b)}`);
  for (const [id, c] of Object.entries(QUALIFIED_RAISE_VECTORS)) out.push(`qRaise:${id}:${digest(c)}`);
  for (const [id, v] of Object.entries(QUALIFIED_NEVER_RAISE_VECTORS)) out.push(`qNeverRaise:${id}:${digest(v)}`);
  for (const [id, v] of Object.entries(QUALIFIED_HOLD_OPEN_VECTORS)) out.push(`qHoldOpen:${id}:${digest(v)}`);
  for (const [id, v] of Object.entries(CEILING_INPUT_VECTORS)) out.push(`ceilingInput:${id}:${digest(v)}`);
  // E34 (appended, a tightening): the loaded-start vectors and the loaded-start SOC-gate vectors.
  for (const [id, c] of Object.entries(LOADED_VECTORS)) out.push(`loaded:${id}:${digest(c)}`);
  for (const [id, g] of Object.entries(LOADED_GATE_VECTORS)) out.push(`loadedGate:${id}:${digest(g)}`);
  return out.sort();
}

/** The behavioural measurements behind `probe` entries. Each returns the value the lock pins. */
const PROBES: Record<string, () => unknown> = {
  // The gates are read by FAMILY, so an escalation of the probe context's band
  // (soh 0.75 into replace, soc 0.45 into critical) cannot read as a lost gate.
  'alerts.sohConfidenceGate': () => round6(boundary((c) => raisesFamily(sohConfAt(c), 'soh'), 0, 1)),
  'alerts.socConfidenceGate': () => round6(boundary((c) => raisesFamily(socConfAt(c), 'soc'), 0, 1)),
  'alerts.socRestedMinS': () => {
    // The largest whole number of rested seconds that does NOT yet raise.
    const b = boundary((s) => raisesFamily(socRestedAt(Math.floor(s)), 'soc'), 0, 1e6);
    return b == null ? null : Math.floor(b) - 1;
  },
  'alerts.socLowBelow': () => {
    const anyLow = (s: number) => evaluateAlerts(socAt(s)).some((x) => x.kind === 'soc_low' || x.kind === 'soc_critical');
    return round6(boundary((s) => !anyLow(s), 0, 1));
  },
  'alerts.socCriticalBelow': () => round6(boundary((s) => !raises(socAt(s), 'soc_critical'), 0, 1)),
  // D51/D52 raise points: the smallest draw that raises at least that severity.
  'alerts.parasiticCriticalAboveA': () => round6(boundary((a) => raisesAtLeast(parasiticAt(a), 'parasitic_drain', 'critical'), 0, 1)),
  'alerts.parasiticWarnAboveA': () => round6(boundary((a) => raisesAtLeast(parasiticAt(a), 'parasitic_drain', 'warn'), 0, 1)),
  // D51 health raise points, through evaluateAlerts: the lowest health that no longer raises.
  'alerts.sohReplaceBelow': () => round6(boundary((s) => !raises(sohAt(s), 'soh_replace'), 0, 1.5)),
  'alerts.sohWatchBelow': () => round6(boundary((s) => !raises(sohAt(s), 'soh_replace') && !raises(sohAt(s), 'soh_watch'), 0, 1.5)),
  'alerts.sohClearAbove': () => round6(boundary((s) => shouldClear('soh_watch', sohWatchBandAt(s)), 0, 1.5)),
  'alerts.sohReplaceClearAbove': () => round6(boundary((s) => shouldClear('soh_replace', sohAt(s)), 0, 1.5)),
  // OPEN_WORK.md E8 (firmware 0.40.0): the health lines restated on the linear scale, pinned as what does not move -
  // the resistance multiple R25 / R_ref at each line (1/0.65, 1/0.80, 1/0.85). A higher multiple is a line a
  // more worn battery still clears (looser).
  'soh.replaceRatioR': () => round6(ratioFromSoh(SOH_REPLACE_BELOW)),
  'soh.watchRatioR': () => round6(ratioFromSoh(SOH_WATCH_BELOW)),
  'alerts.sohClearRatioR': () => { const b = boundary((s) => shouldClear('soh_watch', sohWatchBandAt(s)), 0, 1.5); return b == null ? null : round6(ratioFromSoh(b)); },
  'alerts.sohReplaceClearRatioR': () => { const b = boundary((s) => shouldClear('soh_replace', sohAt(s)), 0, 1.5); return b == null ? null : round6(ratioFromSoh(b)); },
  'alerts.socClearAbove': () => round6(boundary((s) => shouldClear('soc_low', socAt(s)), 0, 1)),
  'alerts.socCriticalClearAbove': () => round6(boundary((s) => shouldClear('soc_critical', socAt(s)), 0, 1)),
  // Superseded by alerts.parasiticRetiredE52 (not run; kept so the lock's probe name resolves). shouldClear has no
  // parasitic_drain case since E52, so the cast reaches its default (false).
  'alerts.parasiticClearBelowA': () => round6(boundary((a) => !shouldClear('parasitic_drain' as AlertKind, drawAt(a)), 0, 1)),
  'alerts.raiseVectors': () => Object.entries(RAISE_VECTORS).flatMap(([id, c]) => raisedAtLeast(id, evaluateAlerts(c))).sort(),
  'alerts.neverRaiseVectors': () => Object.entries(NEVER_RAISE_VECTORS).flatMap(([id, [c, kinds]]) => {
    const fired = new Set<string>(evaluateAlerts(c).map((a) => a.kind));
    return kinds.filter((k) => !fired.has(k)).map((k) => `${id}:${k}`);
  }).sort(),
  'alerts.holdOpenVectors': () => Object.entries(HOLD_OPEN_VECTORS)
    .filter(([, [kind, c]]) => (kindsToKeepOpen([kind], [], c) as string[]).includes(kind)).map(([id, [kind]]) => `${id}:${kind}`).sort(),
  'cdr.plausibleBand': () => {
    // A falling geometric series (k = 0.5) whose Aitken asymptote is exactly F,
    // 10 mV past V2: only the band can refuse it.
    const [d0, d1, d2] = CDR_BAND_STEPS;
    const ok = (F: number) => looksLikeRelaxation(F + d0, F + d1, F + d2, F);
    const lo = boundary(ok, 5, 12.5);
    const hiOut = boundary((F) => !ok(F), 12.5, 20);
    return lo == null || hiOut == null ? null : { lo: round6(lo), hi: round6(hiOut) };
  },
  'soh.refusalReasons': () => [...new Set(Object.values(REFUSAL_PROBES)
    .map(([c, chem]) => measurementRefusal(c, chem)?.reason).filter((r): r is NonNullable<typeof r> => r != null))].sort(),
  'soh.refusalProbeVerdicts': () => refusedIds(Object.entries(REFUSAL_PROBES)
    .map(([id, [c, chem]]) => ({ id, accepted: measurementRefusal(c, chem) == null }))),
  'soh.gateInputVectors': () => refusedIds(Object.entries(GATE_INPUT_VECTORS)
    .map(([id, g]) => ({ id, accepted: gateWithRows(g) == null }))),
  // E34: listed ids are NOT loaded starts; losing one admits a REST_UNCERTAIN start the rule refuses.
  'soh.loadedStartVerdicts': () => refusedIds(Object.entries(LOADED_VECTORS).map(([id, c]) => ({ id, accepted: loadedStart(c) }))),
  // E34: listed ids are refused by the health gate; losing one grades a loaded start on its own loaded v_rest.
  'soh.loadedSocGateVectors': () => refusedIds(Object.entries(LOADED_GATE_VECTORS).map(([id, g]) => ({
    id, accepted: measurementRefusal(g.c, Chemistry.AGM, g.anchor ? restedAnchorBefore([g.anchor], g.c.epochS) : null) == null,
  }))),
  'verdict.cranks.healthGate': () => refusedIds(VEC.cranks.map((v) => ({ id: v.id, accepted: crankGate(v) == null }))),
  'verdict.cranks.measurementGrade': () => refusedIds(VEC.cranks.map((v) => ({ id: v.id, accepted: crankGrade(v) }))),
  'verdict.cranks.healthUsable': () => refusedIds(VEC.cranks.map((v) => ({ id: v.id, accepted: sohUsable(v) }))),
  'alerts.socProducerVectors': () => socProducerRaises(),
  'alerts.socLiveSeedRefusals': () => refusedIds(Object.entries(LIVE_SEED_VECTORS).map(([id, v]) => ({ id, accepted: liveSeed(v) != null }))),
  'alerts.sohProducerVectors': () => sohProducerRaises(),
  // E45 (d): the real new battery of 1c8f5733cfae on its learned basis (sohLearnedBasisRaises).
  'alerts.sohLearnedBasisE45': () => sohLearnedBasisRaises(true),
  'verdict.cranks.recordAdmission': () => refusedIds(VEC.cranks.map((v) => ({ id: v.id, accepted: isAdmissibleCrankRecord(vecCrank(v)) }))),
  'verdict.cranks.notAStart': () => refusedIds(VEC.cranks.map((v) => ({ id: v.id, accepted: !notAStart(vecCrank(v)) }))),
  'verdict.stretches.boardRules': () => refusedIds(VEC.stretches.map((s) => ({ id: s.id, accepted: boardVerdict(...s.raw).kind !== 'refused' }))),
  'verdict.stretches.cdr': () => refusedIds(VEC.stretches.map((s) => ({ id: s.id, accepted: cdrWorkings(triplePoints(s.raw), false).volts != null }))),
  'verdict.fixtureRests.readings65': () => refusedIds(fixtureReadings65()),
  'soh.preCrankLogVectors': () => (Array.isArray(ASYNC.r3) ? refusedIds(ASYNC.r3 as { id: string; accepted: boolean }[]) : undefined),
  'verdict.inputsDigest': () => inputsDigest(),
  'probe.inputsDigest': () => probeInputsDigest(),
  // OPEN_WORK.md E52 (Chris, 2026-12-05): parasitic_drain is retired. Every vector that ever raised or held it
  // (the ids the superseded alerts.raiseVectors / qualifiedRaiseVectors / holdOpenVectors / qualifiedHoldOpenVectors
  // listed with parasitic_drain), the two boundary contexts over their whole searched range, and every other alert
  // context in this file must leave it unraised and unheld, and the kind must stay retired and unevaluated. Any
  // 'RAISED' or 'HELD' is a change, and any change is a violation (any-change).
  'alerts.parasiticRetiredE52': () => {
    const DRAIN = 'parasitic_drain';
    const raises = (c: AlertContext) => evaluateAlerts(c).some((a) => (a.kind as string) === DRAIN);
    const holds = (c: AlertContext) => (kindsToKeepOpen([DRAIN], [], c) as string[]).includes(DRAIN);
    const need = <T,>(m: Record<string, T>, id: string): T => {
      if (!(id in m)) throw new Error(`no vector ${id}`);
      return m[id];
    };
    const out: string[] = [];
    for (const id of ['parasitic-critical', 'parasitic-warn']) out.push(`raise:${id}:${raises(need(RAISE_VECTORS, id)) ? 'RAISED' : 'never'}`);
    for (const id of ['parasitic-band-high', 'parasitic-band-elevated']) out.push(`qualifiedRaise:${id}:${raises(need(QUALIFIED_RAISE_VECTORS, id)) ? 'RAISED' : 'never'}`);
    for (const id of ['parasitic-no-reading', 'parasitic-still-drawing']) out.push(`holdOpen:${id}:${holds(need(HOLD_OPEN_VECTORS, id)[1]) ? 'HELD' : 'never'}`);
    for (const id of ['parasitic-band-still-high']) out.push(`qualifiedHoldOpen:${id}:${holds(need(QUALIFIED_HOLD_OPEN_VECTORS, id)[1]) ? 'HELD' : 'never'}`);
    // The raise and clear points' own contexts, 0..1 A in 1 mA steps (the range the superseded boundary probes searched).
    const grid = Array.from({ length: 1001 }, (_, i) => i / 1000);
    out.push(`boundary:parasiticAt:${grid.some((a) => raises(parasiticAt(a))) ? 'RAISED' : 'never'}`);
    out.push(`boundary:drawAt:${grid.some((a) => holds(drawAt(a))) ? 'HELD' : 'never'}`);
    const every = [
      ...Object.values(RAISE_VECTORS), ...Object.values(QUALIFIED_RAISE_VECTORS),
      ...Object.values(NEVER_RAISE_VECTORS).map(([c]) => c), ...Object.values(QUALIFIED_NEVER_RAISE_VECTORS).map(([c]) => c),
      ...Object.values(HOLD_OPEN_VECTORS).map(([, c]) => c), ...Object.values(QUALIFIED_HOLD_OPEN_VECTORS).map(([, c]) => c),
    ];
    out.push(`everyAlertVector:${every.some(raises) ? 'RAISED' : 'never'}:${every.some(holds) ? 'HELD' : 'never'}`);
    out.push(`kind:${(EVALUATED_ALERT_KINDS as readonly string[]).includes(DRAIN) ? 'evaluated' : 'not-evaluated'}:${RETIRED_ALERT_KINDS.includes(DRAIN) ? 'retired' : 'not-retired'}`);
    return out.sort();
  },
  // B4.4 (C1 gate input semantics, C2, D52, TEM-2, the alternator-low band verdict).
  'alerts.qualifiedRaiseVectors': () => Object.entries(QUALIFIED_RAISE_VECTORS).flatMap(([id, c]) => raisedAtLeast(id, evaluateAlerts(c))).sort(),
  'alerts.qualifiedNeverRaiseVectors': () => Object.entries(QUALIFIED_NEVER_RAISE_VECTORS).flatMap(([id, [c, kinds]]) => {
    const fired = new Set<string>(evaluateAlerts(c).map((a) => a.kind));
    return kinds.filter((k) => !fired.has(k)).map((k) => `${id}:${k}`);
  }).sort(),
  'alerts.qualifiedHoldOpenVectors': () => Object.entries(QUALIFIED_HOLD_OPEN_VECTORS)
    .filter(([, [kind, c]]) => (kindsToKeepOpen([kind], [], c) as string[]).includes(kind)).map(([id, [kind]]) => `${id}:${kind}`).sort(),
  'alerts.socCeilingInputVectors': () => refusedIds(Object.entries(CEILING_INPUT_VECTORS)
    .map(([id, [v, q]]) => ({ id, accepted: countCeilingPct(v, q) != null }))),
  // E10: the rev -> segment table as a list, so a mapping can be pinned against loss.
  'soh.appRSegmentMappings': () => Object.entries(APP_R_SEGMENT).map(([rev, seg]) => `${rev}:${seg}`).sort(),
  'soh.uncheckedSegmentCaps': () => uncheckedSegmentCapped(5),
  'verdict.frozen.markFrozenTemps': () => (Array.isArray(ASYNC.frozenLive) ? ASYNC.frozenLive : undefined),
  'verdict.frozen.fixture': () => {
    const f = FROZEN_FIX as unknown as { cranks: { seq: number; epoch_s: number; temp_c: number }[]; log: LogTuple[] };
    const rows: TempRow[] = f.log.map(([epoch_s, volts, , temp_c]) => ({ epoch_s, volts, temp_c }));
    // Listed ids are the cranks judged FROZEN; losing one is a refusal lost.
    return f.cranks.filter((c) => frozenRunAround(rows, c.epoch_s, c.temp_c) != null).map((c) => `733a#${c.seq}`).sort();
  },
};

/* ------------------------------------------------------------- resolve */

interface LockFile { _note: string[]; entries: LockEntry[] }
const LOCK = (LOCK_JSON as unknown as LockFile).entries;

function resolveExport(e: LockEntry): unknown {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  let v: unknown = require(join('..', e.module));
  for (const part of e.export.split('.')) {
    if (v == null || typeof v !== 'object' && typeof v !== 'function') return undefined;
    v = (v as Record<string, unknown>)[part];
  }
  return v;
}

function resolveCurrent(lock: LockEntry[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const e of lock) {
    if (e.supersededBy != null) continue;
    if (e.probe != null) {
      // A probe that throws, or finds no threshold at all (null), no longer
      // measures its gate: reported as 'missing', never as a pass.
      const p = PROBES[e.probe];
      let v: unknown;
      try { v = p ? p() : undefined; } catch { v = undefined; }
      out[e.id] = v === null ? undefined : v;
    } else {
      // A frozen object compares by value; clone so nothing here can mutate the module.
      const v = resolveExport(e);
      out[e.id] = v === undefined ? undefined : JSON.parse(JSON.stringify(v));
    }
  }
  return out;
}

/* --------------------------------------------------------------- tests */

describe('the guard ratchet (B0.1)', () => {
  let current: Record<string, unknown> = {};
  beforeAll(async () => {
    await precomputeAsync();
    current = resolveCurrent(LOCK);
    if (process.env.RATCHET_DUMP) {
      // For a package adding entries: RATCHET_DUMP=/path npx jest guardRatchet writes every live value.
      writeFileSync(process.env.RATCHET_DUMP, JSON.stringify(current, null, 1));
    }
  });

  test('no guard has moved in its looser direction', () => {
    const v = checkRatchet(LOCK, current);
    const t = ratchetTightenings(LOCK, current);
    // eslint-disable-next-line no-console
    if (t.length) console.log(`guard ratchet: the code is stricter than the lock:\n${t.join('\n')}`);
    expect(v.map((x) => `${x.id} [${x.kind}] ${x.detail}`)).toEqual([]);
  });

  test('the lock is well formed and every entry has a reason', () => {
    expect(malformed(LOCK)).toEqual([]);
    for (const e of LOCK) expect(e.probe == null || PROBES[e.probe] != null).toBe(true);
  });

  test('the lock and the vectors file are not empty (a deleted lock is not a passing lock)', () => {
    // The lock is append-only (a superseded entry stays), so it never shrinks.
    expect(LOCK.length).toBeGreaterThanOrEqual(REQUIRED_IDS.length);
    expect(REQUIRED_IDS.length).toBeGreaterThanOrEqual(82);
    expect(new Set(REQUIRED_IDS).size).toBe(REQUIRED_IDS.length);
    expect(VEC.cranks).toHaveLength(105);
    expect(VEC.stretches).toHaveLength(96);
    // Every entry B0.1 added is present (section 6, B0.1; C22; the B0.1 review).
    const ids = new Set(LOCK.map((e) => e.id));
    for (const id of REQUIRED_IDS) expect(ids.has(id) ? id : `missing ${id}`).toBe(id);
  });

  test('the R3 vectors exercise the condition each one names (construction checks, not pins)', () => {
    // If a deliberate TIGHTENING of R3 refuses the control, change the control
    // here; the lock entry soh.preCrankLogVectors is what pins the refusals.
    const r3 = ASYNC.r3 as { id: string; accepted: boolean }[];
    expect(r3.find((x) => x.id === R3_CONTROL)?.accepted).toBe(true);
    const rest = (id: string) => buildRests({ log: R3_VECTORS[id], board: [], stored: [], reads: [] })
      .find((x) => x.hasLog && x.startS < R3_CRANK_S)!;
    const gap = rest('r3-gap-3h-plus-60s');
    expect([gap.ongoing, gap.best?.kind, R3_CRANK_S - (gap.best?.atS ?? 0)]).toEqual([true, 'direct', 3 * 3600 + 60]);
    const short = rest('r3-rest-3.5h-not-direct');
    expect(short.ongoing).toBe(true);
    expect(short.best).not.toBeNull();
    expect(short.best!.kind).not.toBe('direct');
    expect(short.best!.volts).toBeGreaterThan(12.6);
    const ended = rest('r3-rest-ended-by-engine');
    expect([ended.ongoing, ended.endedByEngine, ended.best?.kind]).toEqual([false, true, 'direct']);
    expect(R3_CRANK_S - ended.best!.atS).toBeLessThanOrEqual(3600);
    // Each refused vector is refused by preCrankRestReading alone.
    for (const id of ['r3-gap-3h-plus-60s', 'r3-rest-3.5h-not-direct', 'r3-rest-ended-by-engine']) {
      expect(preCrankRestReading(buildRests({ log: R3_VECTORS[id], board: [], stored: [], reads: [] }), R3_CRANK_S)).toBeNull();
    }
  });

  test('the four real below-gate cranks are judged through the live R3 path', () => {
    // Construction: their 26 h logs were read and were not empty, so the
    // verdict.cranks.healthGate refusals of 733a#4, 7402#4, #9, #10 come from
    // the live preCrankLogAnchors, not from pinned output.
    for (const id of ['733a#4', '7402#4', '7402#9', '7402#10']) {
      const v = VEC.cranks.find((c) => c.id === id)!;
      const read = mockReads.find((r) => r.dev === v.device && r.to === v.epochS - 1);
      expect(read && read.n > 0 ? id : `${id}: log not read through preCrankLogAnchors`).toBe(id);
    }
  });

  test('the SoC producer and frozen-detector probes reach the code they name (construction checks, not pins)', () => {
    // Every real 12 h row is seeded (not refused by age or chemistry), so its
    // absence from alerts.socProducerVectors means "seeded, no alert", never
    // "silently not run". The Falcon's 12 h row seeds about a third charge.
    const rows = Object.values(VEC.anchors).flatMap((a) => a.stored.filter((r) => (r.rested_s ?? 0) >= 43200));
    expect(rows.length).toBe(7); // six on 733a, one on the Falcon
    for (const r of rows) expect(seedSocFromOcv(r, Chemistry.Flooded, r.epoch_s + 600)).not.toBeNull();
    const falcon = VEC.anchors['441d644f7402'].stored.find((r) => r.rested_s === 43200)!;
    expect(seedSocFromOcv(falcon, Chemistry.Flooded, falcon.epoch_s + 600)!.soc).toBeLessThan(0.35);
    // markFrozenTemps read the fixture through the mocked log.
    expect(mockReads.some((r) => r.dev === FROZEN_DEV && r.n > 0)).toBe(true);
    // ... and the real +/-24 h log: it judged 733a #79-95 and reproduces the
    // generated tempFrozen on all 17 (frozen #85-95, clear #79-84), so the
    // verdicts that read cranks[].tempFrozen read what the live detector says.
    const recs = frozenLogRecords('441d644f733a');
    expect(recs.map((v) => v.seq).sort((x, y) => x - y)).toEqual(Array.from({ length: 17 }, (_, k) => 79 + k));
    expect(mockReads.some((r) => r.dev === 'frozenlog:441d644f733a' && r.n > 10000)).toBe(true);
    expect(ASYNC.frozenReal).toEqual(recs.filter((v) => v.tempFrozen).map((v) => `vectors:733a#${v.seq}`).sort());
    expect((ASYNC.frozenReal as string[]).length).toBe(11);
  });

  test('the live-seed and SoH producer vectors reach the gate each one names (construction checks, not pins)', () => {
    // The live-seed control seeds today, so every refusal in
    // alerts.socLiveSeedRefusals is its one changed field's.
    expect(liveSeed({})).not.toBeNull();
    // Each synthetic SoH history is measurement-grade crank by crank, reaches
    // computeSoh whole, and sits on the basis and band its name says, over the
    // 0.4 confidence gate.
    for (const [id, s] of Object.entries(SOH_PRODUCER_SYNTHETIC)) {
      for (const c of sohHistory(s)) expect(isMeasurementGrade(c, Chemistry.Flooded, null) ? id : `${id}: crank ${c.seq} refused`).toBe(id);
      const r = sohOfSynthetic(s);
      // A watch-named history may sit in 'replace' after a TIGHTENING (a higher
      // SOH_REPLACE_BELOW); that must pass. Losing a band is pinned by
      // alerts.sohProducerVectors, not here.
      expect([id, r.cranksUsable, r.basis]).toEqual([id, s.n, s.baselineOhm == null ? 'rated' : 'baseline']);
      expect([id, r.band]).toEqual([id, id.includes('6.4') ? 'replace' : expect.stringMatching(/^(watch|replace)$/)]);
      expect(r.confidence).toBeGreaterThanOrEqual(0.4);
      // n is the smallest count that raises today (one crank fewer: rated
      // 4/8 x 0.7 = 0.35, baseline 3/8 = 0.375, both under the 0.4 gate). Not
      // asserted: a change that makes n - 1 raise is a TIGHTENING, and must
      // pass; the lock pins only that n keeps raising.
    }
    // The real headline: 733a's newest window raises soh_replace today (family
    // 'soh' at critical: soh_replace is the only critical soh kind).
    const v = sohProducerRaises();
    const newest733a = newestFirst(VEC.cranks.filter((c) => c.device === '441d644f733a'))[0].seq;
    expect(v).toContain(`733a@#${newest733a}:soh:critical+`);
    expect(evaluateAlerts(ctx({ soh: soh({ soh: 0.5, band: 'replace' }) })).map((a) => [a.kind, a.severity])).toEqual([['soh_replace', 'critical']]);
  });

  test('the segment D probe measures the cap, not the battery (construction check, not a pin)', () => {
    // Same inputs on the checked segment: nothing caps it, and every figure exists.
    expect(uncheckedSegmentCapped(4)).toEqual([]);
    expect(uncheckedSegmentCapped(5)).toHaveLength(8);
  });

  test('every real crank id and stretch id is unique', () => {
    expect(new Set(VEC.cranks.map((c) => c.id)).size).toBe(VEC.cranks.length);
    expect(new Set(VEC.stretches.map((s) => s.id)).size).toBe(VEC.stretches.length);
  });

  test('mutation self-test: every entry reports its looser value and passes its tighter one', () => {
    for (const e of LOCK) {
      if (e.supersededBy != null) continue;
      const { looser, tighter } = mutate(e);
      const only = [e];
      if (looser !== NO_LOOSER) {
        const v = checkRatchet(only, { [e.id]: looser });
        expect(v.length ? e.id : `${e.id}: looser value ${key(looser)} not reported`).toBe(e.id);
      }
      expect(checkRatchet(only, { [e.id]: tighter }).map((x) => x.detail)).toEqual([]);
      // A missing export or probe is always a violation.
      expect(checkRatchet(only, {}).map((x) => x.kind)).toEqual(['missing']);
    }
  });

});

describe('checkRatchet semantics', () => {
  const base = (over: Partial<LockEntry>): LockEntry => ({
    id: 'x', module: 'src/domain/ocvFit', export: 'X', value: 1, looserIs: 'higher', why: 'a test entry here', ...over,
  });

  test('higher / lower', () => {
    expect(checkRatchet([base({})], { x: 1.0001 })).toHaveLength(1);
    expect(checkRatchet([base({})], { x: 0.9 })).toEqual([]);
    expect(checkRatchet([base({ looserIs: 'lower' })], { x: 0.9 })).toHaveLength(1);
    expect(checkRatchet([base({ looserIs: 'lower' })], { x: 2 })).toEqual([]);
    expect(checkRatchet([base({})], { x: '1' })).toHaveLength(1); // a type change is not a value we can trust
  });

  test('narrower / wider', () => {
    const iv = { lo: 0.35, hi: 0.5 };
    expect(checkRatchet([base({ value: iv, looserIs: 'narrower' })], { x: { lo: 0.36, hi: 0.5 } })).toHaveLength(1);
    expect(checkRatchet([base({ value: iv, looserIs: 'narrower' })], { x: { lo: 0.35, hi: 0.49 } })).toHaveLength(1);
    expect(checkRatchet([base({ value: iv, looserIs: 'narrower' })], { x: { lo: 0.3, hi: 0.6 } })).toEqual([]);
    expect(checkRatchet([base({ value: iv, looserIs: 'wider' })], { x: { lo: 0.3, hi: 0.5 } })).toHaveLength(1);
    expect(checkRatchet([base({ value: iv, looserIs: 'wider' })], { x: { lo: 0.4, hi: 0.45 } })).toEqual([]);
  });

  test('removed: losing an element fails, gaining one passes; any-change fails on anything', () => {
    expect(checkRatchet([base({ value: ['a', 'b'], looserIs: 'removed' })], { x: ['b'] })).toHaveLength(1);
    expect(checkRatchet([base({ value: ['a', 'b'], looserIs: 'removed' })], { x: ['b', 'a', 'c'] })).toEqual([]);
    expect(checkRatchet([base({ value: [[5, 25]], looserIs: 'any-change' })], { x: [[5, 26]] })).toHaveLength(1);
    expect(checkRatchet([base({ value: [[5, 25]], looserIs: 'any-change' })], { x: [[5, 25]] })).toEqual([]);
  });

  test('a tightening passes and is reported as one', () => {
    expect(ratchetTightenings([base({})], { x: 0.5 })).toEqual(['x: locked 1, now 0.5 - tighten the lock']);
    expect(ratchetTightenings([base({ value: ['a'], looserIs: 'removed' })], { x: ['a', 'b'] })).toHaveLength(1);
    expect(ratchetTightenings([base({})], { x: 1 })).toEqual([]);
  });

  // The decisions these synthetic entries cite, standing in for OPEN_WORK.md.
  const OW = '### D98. a gate replaced\n- **D99.** a rename\nthe decisions D60-D62 taken together';
  const chk = (lock: LockEntry[], cur: Record<string, unknown>) => checkRatchet(lock, cur, OW);

  test('a decision is cited only by an id that OPEN_WORK.md records', () => {
    expect(citedDecision('OPEN_WORK.md D99: rename', OW)).toBe('D99');
    expect(citedDecision('OPEN_WORK D98', OW)).toBe('D98');
    expect(citedDecision('OPEN_WORK.md D61: inside a range', OW)).toBe('D61');
    expect(citedDecision('OPEN_WORK', OW)).toBeNull();
    expect(citedDecision('OPEN_WORK.md', OW)).toBeNull();
    expect(citedDecision('OPEN_WORK.md D97: not recorded', OW)).toBeNull();
    expect(citedDecision('OPEN_WORK.md D9', OW)).toBeNull();      // D98/D99 do not cite D9
    expect(citedDecision('OPEN_WORK.md D63', OW)).toBeNull();     // outside D60-D62
    expect(citedDecision('D99', OW)).toBeNull();                  // must say where it is recorded
    expect(citedDecision(undefined, OW)).toBeNull();
    // The real file: E4 (this plan's request) is recorded there.
    expect(citedDecision('OPEN_WORK.md E4', OPEN_WORK_TEXT)).toBe('E4');
  });

  test('supersession: allowed only with an OPEN_WORK decision and a successor at least as strict', () => {
    const proof = { decision: 'OPEN_WORK.md D99: rename', argument: 'the same refusal under a new name, same inputs' };
    const old = base({ id: 'old', value: ['temp-frozen', 'no-start'], looserIs: 'removed', supersededBy: 'new', stricterProof: { ...proof, map: { 'temp-frozen': 'dq-temperature' } } });
    const ok = base({ id: 'new', value: ['dq-temperature', 'no-start'], looserIs: 'removed' });
    expect(chk([old, ok], { new: ['dq-temperature', 'no-start'] })).toEqual([]);
    // The successor dropped a reason the old entry had.
    const weaker = base({ id: 'new', value: ['no-start'], looserIs: 'removed' });
    expect(chk([old, weaker], { new: ['no-start'] }).map((v) => v.kind)).toEqual(['supersession']);
    // No OPEN_WORK decision; a bare 'OPEN_WORK'; an id OPEN_WORK does not record.
    for (const decision of ['because', 'OPEN_WORK', 'OPEN_WORK.md D97: never recorded']) {
      const noDecision = { ...old, stricterProof: { ...old.stricterProof!, decision } };
      expect(chk([noDecision, ok], { new: ['dq-temperature', 'no-start'] }).map((v) => v.kind)).toEqual(['supersession']);
    }
    // A missing successor.
    expect(chk([old], {}).map((v) => v.kind)).toEqual(['supersession']);
    // A numeric successor that is looser.
    const n0 = base({ id: 'n0', value: 10, looserIs: 'lower', supersededBy: 'n1', stricterProof: proof });
    expect(chk([n0, base({ id: 'n1', value: 9, looserIs: 'lower' })], { n1: 9 }).map((v) => v.kind)).toEqual(['supersession']);
    expect(chk([n0, base({ id: 'n1', value: 12, looserIs: 'lower' })], { n1: 12 })).toEqual([]);
    // A removal (MONTHS_REMAINING_* replaced by something of another kind) needs the argument.
    const gone = base({ id: 'g', value: 90, looserIs: 'lower', supersededBy: 's', stricterProof: { decision: 'OPEN_WORK.md D98', argument: '' } });
    const succ = base({ id: 's', value: ['a'], looserIs: 'removed' });
    expect(chk([gone, succ], { s: ['a'] }).map((v) => v.kind)).toEqual(['supersession']);
    const argued = { ...gone, stricterProof: { decision: 'OPEN_WORK.md D98', argument: 'the interval gate refuses every case the span gate refused' } };
    expect(chk([argued, succ], { s: ['a'] })).toEqual([]);
    // A cycle never reaches a live entry.
    const a = base({ id: 'a', supersededBy: 'b', stricterProof: proof });
    const b = base({ id: 'b', supersededBy: 'a', stricterProof: proof });
    expect(chk([a, b], {}).some((v) => v.detail.includes('cycle'))).toBe(true);
  });

  test('supersession: a rename map must be one-to-one and onto new names', () => {
    const proof = { decision: 'OPEN_WORK.md D99: rename', argument: 'the same refusal under a new name, same inputs' };
    const sup = (map: Record<string, unknown>) => base({ id: 'old', value: ['a', 'b'], looserIs: 'removed', supersededBy: 'new', stricterProof: { ...proof, map: map as Record<string, string> } });
    // Aliasing 'a' onto the existing 'b' would hide the loss of 'a'.
    expect(chk([sup({ a: 'b' }), base({ id: 'new', value: ['b'], looserIs: 'removed' })], { new: ['b'] }).map((v) => v.detail))
      .toEqual(['stricterProof.map renames onto a name the old entry already uses']);
    // Two old names folded into one new name.
    expect(chk([sup({ a: 'z', b: 'z' }), base({ id: 'new', value: ['z'], looserIs: 'removed' })], { new: ['z'] }).map((v) => v.detail))
      .toEqual(['stricterProof.map is not one-to-one']);
    // Not names.
    expect(chk([sup({ a: 7 }), base({ id: 'new', value: ['b', 7], looserIs: 'removed' })], { new: ['b', 7] }).map((v) => v.detail))
      .toEqual(['stricterProof.map must map names to names']);
    // A true rename, and a rotation (b -> c frees 'b' for a), both pass.
    expect(chk([sup({ a: 'x' }), base({ id: 'new', value: ['x', 'b'], looserIs: 'removed' })], { new: ['x', 'b'] })).toEqual([]);
    expect(chk([sup({ a: 'b', b: 'c' }), base({ id: 'new', value: ['b', 'c'], looserIs: 'removed' })], { new: ['b', 'c'] })).toEqual([]);
    // ... and the rotation still catches a successor that dropped one.
    expect(chk([sup({ a: 'b', b: 'c' }), base({ id: 'new', value: ['c'], looserIs: 'removed' })], { new: ['c'] }).map((v) => v.kind))
      .toEqual(['supersession']);
  });

  test('alert results are encoded by family: an escalation is a tightening, a de-escalation a loosening', () => {
    const watch = [{ kind: 'soh_watch' as AlertKind, severity: 'warn' }];
    const replace = [{ kind: 'soh_replace' as AlertKind, severity: 'critical' }];
    const low = [{ kind: 'soc_low' as AlertKind, severity: 'warn' }];
    const critical = [{ kind: 'soc_critical' as AlertKind, severity: 'critical' }];
    const entry = (alerts: typeof watch) => base({ value: raisedAtLeast('v', alerts), looserIs: 'removed' });
    // watch -> replace, low -> critical (SOH_REPLACE_BELOW raised, soc_critical raised): pass, and say so.
    expect(checkRatchet([entry(watch)], { x: raisedAtLeast('v', replace) })).toEqual([]);
    expect(ratchetTightenings([entry(watch)], { x: raisedAtLeast('v', replace) })).toEqual(['x: the code adds "v:soh:critical+" - tighten the lock']);
    expect(checkRatchet([entry(low)], { x: raisedAtLeast('v', critical) })).toEqual([]);
    // replace -> watch, critical -> low: the critical+ element is lost.
    expect(checkRatchet([entry(replace)], { x: raisedAtLeast('v', watch) }).map((v) => v.detail))
      .toEqual(['locked ["v:soh:info+","v:soh:warn+","v:soh:critical+"], now ["v:soh:info+","v:soh:warn+"] (looser is removed) - lost: "v:soh:critical+"']);
    expect(checkRatchet([entry(critical)], { x: raisedAtLeast('v', low) })).toHaveLength(1);
    // Families do not mix: soc cannot stand in for soh, and other kinds keep their own name.
    expect(checkRatchet([entry(watch)], { x: raisedAtLeast('v', critical) })).toHaveLength(1);
    expect(raisedAtLeast('v', [{ kind: 'alternator_fault', severity: 'warn' }])).toEqual(['v:alternator_fault:info+', 'v:alternator_fault:warn+']);
    // The live rules: the replace-band context's result contains the watch-band context's.
    const live = (id: string) => raisedAtLeast('v', evaluateAlerts(RAISE_VECTORS[id]));
    expect(live('soh-replace')).toEqual(expect.arrayContaining(live('soh-watch')));
    expect(live('soc-critical')).toEqual(expect.arrayContaining(live('soc-low')));
  });

  test('an export or probe that no longer resolves is missing, never a pass', () => {
    const gone = [
      base({ id: 'g1', export: 'NO_SUCH_EXPORT' }),
      base({ id: 'g2', module: 'src/domain/chemistry', export: 'REST.noSuchField' }),
      base({ id: 'g3', probe: 'no.such.probe', export: 'evaluateAlerts' }),
    ];
    const cur = resolveCurrent(gone);
    expect(checkRatchet(gone, cur).map((v) => `${v.id}:${v.kind}`)).toEqual(['g1:missing', 'g2:missing', 'g3:missing']);
  });

  test('boundary() finds a threshold, and says when there is none', () => {
    expect(round6(boundary((x) => x >= 0.3, 0, 1))).toBe(0.3);
    expect(round6(boundary((x) => x > 0.62, 0, 1))).toBe(0.62);
    expect(boundary(() => false, 0, 1)).toBeNull();
    expect(boundary(() => true, 0, 1)).toBe(0);
  });

  test('malformed entries are violations', () => {
    expect(checkRatchet([base({}), base({})], { x: 1 }).map((v) => v.kind)).toContain('malformed');
    expect(checkRatchet([base({ why: '' })], { x: 1 }).map((v) => v.kind)).toEqual(['malformed']);
    expect(checkRatchet([base({ looserIs: 'sideways' as LooserIs })], { x: 1 }).map((v) => v.kind)).toEqual(['malformed']);
    expect(checkRatchet([base({ looserIs: 'wider' })], { x: 1 }).map((v) => v.kind)).toContain('malformed');
  });
});

/* ------------------------------------------------------- mutation helper */

const NO_LOOSER = Symbol('no looser value');

/** A looser and a tighter (or, for any-change, identical) value for an entry. */
function mutate(e: LockEntry): { looser: unknown; tighter: unknown } {
  const v = e.value;
  const step = (x: number) => (x === 0 ? 1 : Math.abs(x) * 0.1);
  switch (e.looserIs) {
    case 'higher': return { looser: (v as number) + step(v as number), tighter: (v as number) - step(v as number) };
    case 'lower': return { looser: (v as number) - step(v as number), tighter: (v as number) + step(v as number) };
    case 'narrower': {
      const { lo, hi } = v as Interval;
      const d = step(hi - lo || hi);
      return { looser: { lo: lo + d / 4, hi }, tighter: { lo: lo - d, hi: hi + d } };
    }
    case 'wider': {
      const { lo, hi } = v as Interval;
      const d = (hi - lo) / 4 || step(hi);
      return { looser: { lo: lo - d, hi: hi + d }, tighter: { lo: lo + d, hi: hi - d } };
    }
    case 'removed': {
      const xs = v as unknown[];
      return { looser: xs.length ? xs.slice(1) : NO_LOOSER, tighter: [...xs, '__added_by_mutation__'] };
    }
    case 'any-change': {
      const changed = isNum(v) ? v + step(v) : Array.isArray(v) ? [...v, 0] : { ...(v as object), __mutated__: true };
      return { looser: changed, tighter: JSON.parse(JSON.stringify(v)) };
    }
  }
}

/**
 * Every entry B0.1 added - the guards the plan names (section 6) and C22, and
 * those the B0.1 review added. The lock is append-only, so none may go.
 * Later packages extend the lock, not this list.
 */
const REQUIRED_IDS = [
  // B0.1 review 4: the rated-basis reference constants the SoH producer rides on.
  'soh.ccaDerate', 'soh.referenceV', 'soh.cutoffV',
  // B0.1 review 3: the SoH alert's producer, the live SoC seed's refusals.
  'alerts.sohProducerVectors', 'alerts.socLiveSeedRefusals',
  // B0.1 review 2: raise/clear boundaries, the SoC alert's producer, the
  // publishing predicates, the frozen detector's wrapper, the probe inputs, and
  // four more guard constants.
  'alerts.parasiticCriticalAboveA', 'alerts.parasiticWarnAboveA', 'alerts.sohReplaceBelow', 'alerts.sohWatchBelow',
  'alerts.sohReplaceClearAbove', 'alerts.socCriticalClearAbove', 'alerts.socProducerVectors',
  'verdict.cranks.measurementGrade', 'verdict.frozen.markFrozenTemps', 'probe.inputsDigest',
  'frozen.lookS', 'rest.logGapS', 'draw.currentOffsetWorstCaseA', 'rest.windowsAgreeV',
  'cdr.minFirstStepV', 'cdr.settledGrowthV', 'cdr.maxDecayRatio', 'cdr.maxTravelPastV2', 'cdr.windowsMin',
  'cdr.minLoggedPerWindow', 'cdr.plausibleBand',
  'rest.currentThresholdA', 'rest.minSeconds', 'rest.trueRestS', 'rest.settledRestS', 'rest.emaTauS',
  'rest.wakePauseMaxS', 'rest.wakePauseMaxA', 'rest.preCrankMaxGapS',
  'soh.minSocForSoh', 'soh.minRestV', 'soh.crankFloorV', 'soh.refusalReasons', 'soh.refusalProbeVerdicts',
  'soh.anchorMaxAgeS', 'soh.gateInputVectors', 'soh.preCrankLogVectors',
  'frozen.runMinS', 'frozen.engineMinS', 'frozen.sameTempC', 'verdict.frozen.fixture',
  'soh.minCranksForABand', 'soh.monthsRemainingMinCranks', 'soh.monthsRemainingMinSpanDays',
  'soh.replaceBelow', 'soh.watchBelow', 'soh.wearTrendMinDays',
  'alerts.sohConfidenceGate', 'alerts.socConfidenceGate', 'alerts.socRestedMinS', 'alerts.socLowBelow',
  'alerts.socCriticalBelow', 'alerts.sohClearAbove', 'alerts.socClearAbove', 'alerts.parasiticClearBelowA',
  'alerts.raiseVectors', 'alerts.neverRaiseVectors', 'alerts.holdOpenVectors',
  'bands.ccaDeratePlausible', 'bands.crankRUncertainty',
  'draw.parasiticNormalA', 'draw.parasiticConcernA', 'draw.parasiticElevatedA', 'parasitic.minQuiescentS',
  'ocv.displayMinRestedS', 'chem.ocvTempcoVPerC',
  'crank.minAmps', 'crank.maxRestV', 'crank.minVminV',
  'verdict.cranks.healthGate', 'verdict.cranks.healthUsable', 'verdict.cranks.recordAdmission',
  'verdict.cranks.notAStart', 'verdict.stretches.boardRules', 'verdict.stretches.cdr',
  'verdict.fixtureRests.readings65', 'verdict.inputsDigest',
];
