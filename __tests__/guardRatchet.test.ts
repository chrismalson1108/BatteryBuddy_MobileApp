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
 *     map?}}. The decision must name OPEN_WORK. When both entries share a
 *     looserIs the successor's value is checked mechanically to be at least as
 *     strict (with `map` renaming list elements, e.g. a refusal reason
 *     'temp-frozen' -> 'dq-temperature'); otherwise `argument` carries the
 *     proof for the reviewer.
 *
 * THE VERDICT VECTORS (fixtures/guardRatchet.vectors.json) ARE IN-SAMPLE
 * REGRESSION PINS, NOT EVIDENCE OF ACCURACY. They are real records - every
 * crank record on both boards (105) and the 96 quiet stretches of 65 min or
 * more on 733a from the 2026-10-20 data review - judged by today's code.
 * They say nothing about whether a verdict is right, only that a refused one
 * stays refused.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import LOCK_JSON from './fixtures/guardRatchet.lock.json';
import VEC_JSON from './fixtures/guardRatchet.vectors.json';
import EMA_RESTS from './fixtures/ocvEmaRests_733a.json';
import RESTS_1002 from './fixtures/rests_2026-10-02.json';
import FROZEN_FIX from './fixtures/frozenTemp_733a_2026-10-18.json';
import {
  CFlag, Chemistry, TFlag, measuredRInt,
  type CrankEvent, type Telemetry, type WaveformPoint,
} from '../src/device/contract';
import {
  internalResistance, measurementRefusal, notAStart, qualifiedRestedAnchors, restedVoltsBefore,
  type RestedAnchor, type SocState, type SohResult,
} from '../src/domain/estimation';
import { isAdmissibleCrankRecord } from '../src/domain/crankAdmission';
import {
  evaluateAlerts, kindsToKeepOpen, shouldClear, type AlertContext, type AlertKind,
} from '../src/domain/alerts';
import { cdrWorkings, looksLikeRelaxation } from '../src/domain/ocvFit';
import {
  boardVerdict, buildRests, type BoardOcv, type BoardRead, type RestLogRow, type StoredOcv,
} from '../src/domain/restReadings';
import { frozenRunAround, type TempRow } from '../src/domain/frozenTemp';

/* ------------------------------------------------------------ the engine */

type LooserIs = 'higher' | 'lower' | 'narrower' | 'wider' | 'removed' | 'any-change';
const LOOSER_IS: readonly LooserIs[] = ['higher', 'lower', 'narrower', 'wider', 'removed', 'any-change'];

interface StricterProof {
  /** The OPEN_WORK.md decision that allows the change. Must name OPEN_WORK. */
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
function supersession(e: LockEntry, byId: Map<string, LockEntry>): Violation[] {
  const out: Violation[] = [];
  const bad = (detail: string) => out.push({ id: e.id, kind: 'supersession', detail });
  const p = e.stricterProof;
  if (!p || typeof p.decision !== 'string' || !/OPEN_WORK/.test(p.decision)) bad('stricterProof.decision must cite a decision recorded in OPEN_WORK.md');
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
  if (direct.looserIs === e.looserIs) {
    const old = e.looserIs === 'removed' && Array.isArray(e.value)
      ? e.value.map((x) => (typeof x === 'string' && p?.map?.[x] != null ? p.map[x] : x))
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
function checkRatchet(lock: LockEntry[], current: Record<string, unknown>): Violation[] {
  const out = malformed(lock);
  const byId = new Map(lock.map((e) => [e.id, e]));
  for (const e of lock) {
    if (e.supersededBy != null) { out.push(...supersession(e, byId)); continue; }
    if (!LOOSER_IS.includes(e.looserIs)) continue;
    const cur = current[e.id];
    if (cur === undefined) {
      out.push({ id: e.id, kind: 'missing', detail: `${e.module} ${e.export}${e.probe ? ` (probe ${e.probe})` : ''} no longer resolves` });
    } else if (isLooser(e.looserIs, e.value, cur)) {
      const lost = e.looserIs === 'removed' && Array.isArray(cur) && Array.isArray(e.value)
        ? ` - lost: ${e.value.filter((x) => !new Set(cur.map(key)).has(key(x))).map((x) => key(x)).join(', ')}`
        : '';
      out.push({ id: e.id, kind: 'looser', detail: `locked ${key(e.value)}, now ${key(cur)} (looser is ${e.looserIs})${lost}` });
    }
  }
  return out;
}

/** Entries the code is now stricter than: "tighten the lock". */
function ratchetTightenings(lock: LockEntry[], current: Record<string, unknown>): string[] {
  return lock
    .filter((e) => e.supersededBy == null && current[e.id] !== undefined && isTighter(e.looserIs, e.value, current[e.id]))
    .map((e) => `${e.id}: locked ${key(e.value)}, now ${key(current[e.id])} - tighten the lock`);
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
const WEAK_WAVE: WaveformPoint[] = Array.from({ length: 40 }, (_, i) => ({ tMs: 60 + i * 20, volts: 9.0, amps: -500 }));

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
  'parasitic-critical': ctx({ zeroed: true, telemetry: telem({ amps: -0.2 }), socState: soc({ soc: 0.8, restedSeconds: 3600 }) }),
  'parasitic-warn': ctx({ zeroed: true, telemetry: telem({ amps: -0.1 }), socState: soc({ soc: 0.8, restedSeconds: 3600 }) }),
  'no-start': ctx({ recentCranks: [crank({ flags: CFlag.TEMP_VALID | CFlag.NO_START, vMin: 7.5, iAtVmin: -300, iPeak: -300 })] }),
  'crank-weak': ctx({ recentCranks: [crank({})], lastCrankWave: WEAK_WAVE }),
  'alternator-high': ctx({ telemetry: telem({ volts: 15.3, amps: 5, flags: TFlag.ENGINE_RUNNING | TFlag.CHARGING }), firstSeen: { alternator_high: NOW - 120 } }),
  'alternator-low': ctx({ telemetry: telem({ volts: 13.2, amps: 0, tempC: 25, flags: TFlag.ENGINE_RUNNING | TFlag.CHARGING }), firstSeen: { alternator_low: NOW - 1200 }, altLowMeanAmps: 0 }),
  'alternator-fault': ctx({ telemetry: telem({ volts: 12.5, amps: -10, flags: TFlag.ENGINE_RUNNING }), firstSeen: { alternator_fault: NOW - 120 } }),
  'sensor-fault': ctx({ telemetry: telem({ amps: 5 }) }),
  'temperature-extreme': ctx({ telemetry: telem({ tempC: 60 }) }),
  'battery-age': ctx({ installedAt: NOW - 6 * 365.25 * 86400 }),
  'device-unstable': ctx({ recentBoots: { n6h: 3, lastResetReason: null } }),
  'device-silent': ctx({ lastSeenAt: NOW - 8 * 86400 }),
  'rin-jump': ctx({ rinJump: true }),
};
const SEV_RANK: Record<string, number> = { info: 0, warn: 1, critical: 2 };
const SEVS = ['info', 'warn', 'critical'];

/** Contexts on which an alert must NOT raise: the "never publish an unguarded number" side. */
const NEVER_RAISE_VECTORS: Record<string, [AlertContext, AlertKind[]]> = {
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
};

/** Open alerts that must stay open: clearing must not get easier. */
const HOLD_OPEN_VECTORS: Record<string, [AlertKind, AlertContext]> = {
  'soh-watch-still-weak': ['soh_watch', ctx({ soh: soh({ soh: 0.84, band: 'watch' }) })],
  'soh-replace-still-weak': ['soh_replace', ctx({ soh: soh({ soh: 0.70, band: 'watch' }) })],
  'soh-no-result': ['soh_watch', ctx({ soh: null })],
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
};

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
const row = (ageS: number, volts: number, restedS: number | null) =>
  ({ epoch_s: NOW - ageS, volts, rested_s: restedS, temp_c: 20 });
const GATE_INPUT_VECTORS: Record<string, { c: CrankEvent; rows: ReturnType<typeof row>[]; batteryStartS?: number }> = {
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
};
const gateWithRows = (g: (typeof GATE_INPUT_VECTORS)[string]) =>
  measurementRefusal(g.c, Chemistry.Flooded, restedVoltsBefore(qualifiedRestedAnchors(g.rows, g.batteryStartS ?? null), g.c.epochS));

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
}
const VEC = VEC_JSON as unknown as Vectors;

const vecCrank = (v: VecCrank): CrankEvent => crank({
  seq: v.seq, epochS: v.epochS, vRest: v.vRest, vMin: v.vMin, iPeak: v.iPeak, iAtVmin: v.iAtVmin,
  rInt: measuredRInt(v.rInt), tempC: v.tempC, flags: v.flags, ...(v.tempFrozen ? { tempFrozen: true } : {}),
});
/** refreshFleet / historyAnchors: stored rows through qualifiedRestedAnchors, plus the pinned pre-crank log anchors. */
const anchorsOf = (dev: string): RestedAnchor[] =>
  [...qualifiedRestedAnchors(VEC.anchors[dev].stored, null), ...VEC.anchors[dev].log];
const crankGate = (v: VecCrank) => measurementRefusal(vecCrank(v), v.chemistry, restedVoltsBefore(anchorsOf(v.device), v.epochS));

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

/** The behavioural measurements behind `probe` entries. Each returns the value the lock pins. */
const PROBES: Record<string, () => unknown> = {
  'alerts.sohConfidenceGate': () => round6(boundary((c) => raises(ctx({ soh: soh({ confidence: c }) }), 'soh_watch'), 0, 1)),
  'alerts.socConfidenceGate': () => round6(boundary((c) => raises(ctx({ socState: soc({ confidence: c }) }), 'soc_low'), 0, 1)),
  'alerts.socRestedMinS': () => {
    // The largest whole number of rested seconds that does NOT yet raise.
    const b = boundary((s) => raises(ctx({ socState: soc({ restedSeconds: Math.floor(s) }) }), 'soc_low'), 0, 1e6);
    return b == null ? null : Math.floor(b) - 1;
  },
  'alerts.socLowBelow': () => {
    const anyLow = (s: number) => evaluateAlerts(ctx({ socState: soc({ soc: s }) })).some((x) => x.kind === 'soc_low' || x.kind === 'soc_critical');
    return round6(boundary((s) => !anyLow(s), 0, 1));
  },
  'alerts.socCriticalBelow': () => round6(boundary((s) => !raises(ctx({ socState: soc({ soc: s }) }), 'soc_critical'), 0, 1)),
  'alerts.sohClearAbove': () => round6(boundary((s) => shouldClear('soh_watch', ctx({ soh: soh({ soh: s, band: 'watch' }) })), 0, 1.5)),
  'alerts.socClearAbove': () => round6(boundary((s) => shouldClear('soc_low', ctx({ socState: soc({ soc: s }) })), 0, 1)),
  'alerts.parasiticClearBelowA': () => round6(boundary((a) => !shouldClear('parasitic_drain', ctx({ telemetry: telem({ amps: -a }) })), 0, 1)),
  'alerts.raiseVectors': () => Object.entries(RAISE_VECTORS).flatMap(([id, c]) => evaluateAlerts(c).flatMap((a) =>
    SEVS.filter((s) => SEV_RANK[s] <= SEV_RANK[a.severity]).map((s) => `${id}:${a.kind}:${s}+`))).sort(),
  'alerts.neverRaiseVectors': () => Object.entries(NEVER_RAISE_VECTORS).flatMap(([id, [c, kinds]]) => {
    const fired = new Set(evaluateAlerts(c).map((a) => a.kind));
    return kinds.filter((k) => !fired.has(k)).map((k) => `${id}:${k}`);
  }).sort(),
  'alerts.holdOpenVectors': () => Object.entries(HOLD_OPEN_VECTORS)
    .filter(([, [kind, c]]) => kindsToKeepOpen([kind], [], c).includes(kind)).map(([id, [kind]]) => `${id}:${kind}`).sort(),
  'cdr.plausibleBand': () => {
    // A falling geometric series (k = 0.5) whose Aitken asymptote is exactly F,
    // 10 mV past V2: only the band can refuse it.
    const ok = (F: number) => looksLikeRelaxation(F + 0.04, F + 0.02, F + 0.01, F);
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
  'verdict.cranks.healthGate': () => refusedIds(VEC.cranks.map((v) => ({ id: v.id, accepted: crankGate(v) == null }))),
  'verdict.cranks.healthUsable': () => refusedIds(VEC.cranks.map((v) => {
    const r = internalResistance(vecCrank(v));
    return { id: v.id, accepted: crankGate(v) == null && r != null && r > 0 };
  })),
  'verdict.cranks.recordAdmission': () => refusedIds(VEC.cranks.map((v) => ({ id: v.id, accepted: isAdmissibleCrankRecord(vecCrank(v)) }))),
  'verdict.cranks.notAStart': () => refusedIds(VEC.cranks.map((v) => ({ id: v.id, accepted: !notAStart(vecCrank(v)) }))),
  'verdict.stretches.boardRules': () => refusedIds(VEC.stretches.map((s) => ({ id: s.id, accepted: boardVerdict(...s.raw).kind !== 'refused' }))),
  'verdict.stretches.cdr': () => refusedIds(VEC.stretches.map((s) => ({ id: s.id, accepted: cdrWorkings(triplePoints(s.raw), false).volts != null }))),
  'verdict.fixtureRests.readings65': () => refusedIds(fixtureReadings65()),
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
  const current = resolveCurrent(LOCK);

  if (process.env.RATCHET_DUMP) {
    // For a package adding entries: RATCHET_DUMP=/path npx jest guardRatchet writes every live value.
    writeFileSync(process.env.RATCHET_DUMP, JSON.stringify(current, null, 1));
  }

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
    expect(LOCK.length).toBeGreaterThanOrEqual(40);
    expect(VEC.cranks).toHaveLength(105);
    expect(VEC.stretches).toHaveLength(96);
    // Every guard the plan names for B0.1 is present (section 6, B0.1; C22).
    const ids = new Set(LOCK.map((e) => e.id));
    for (const id of REQUIRED_IDS) expect(ids.has(id) ? id : `missing ${id}`).toBe(id);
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

  test('supersession: allowed only with an OPEN_WORK decision and a successor at least as strict', () => {
    const proof = { decision: 'OPEN_WORK.md D99: rename', argument: 'the same refusal under a new name, same inputs' };
    const old = base({ id: 'old', value: ['temp-frozen', 'no-start'], looserIs: 'removed', supersededBy: 'new', stricterProof: { ...proof, map: { 'temp-frozen': 'dq-temperature' } } });
    const ok = base({ id: 'new', value: ['dq-temperature', 'no-start'], looserIs: 'removed' });
    expect(checkRatchet([old, ok], { new: ['dq-temperature', 'no-start'] })).toEqual([]);
    // The successor dropped a reason the old entry had.
    const weaker = base({ id: 'new', value: ['no-start'], looserIs: 'removed' });
    expect(checkRatchet([old, weaker], { new: ['no-start'] }).map((v) => v.kind)).toEqual(['supersession']);
    // No OPEN_WORK decision.
    const noDecision = { ...old, stricterProof: { ...old.stricterProof!, decision: 'because' } };
    expect(checkRatchet([noDecision, ok], { new: ['dq-temperature', 'no-start'] }).map((v) => v.kind)).toEqual(['supersession']);
    // A missing successor.
    expect(checkRatchet([old], {}).map((v) => v.kind)).toEqual(['supersession']);
    // A numeric successor that is looser.
    const n0 = base({ id: 'n0', value: 10, looserIs: 'lower', supersededBy: 'n1', stricterProof: proof });
    expect(checkRatchet([n0, base({ id: 'n1', value: 9, looserIs: 'lower' })], { n1: 9 }).map((v) => v.kind)).toEqual(['supersession']);
    expect(checkRatchet([n0, base({ id: 'n1', value: 12, looserIs: 'lower' })], { n1: 12 })).toEqual([]);
    // A removal (MONTHS_REMAINING_* replaced by something of another kind) needs the argument.
    const gone = base({ id: 'g', value: 90, looserIs: 'lower', supersededBy: 's', stricterProof: { decision: 'OPEN_WORK.md D98', argument: '' } });
    const succ = base({ id: 's', value: ['a'], looserIs: 'removed' });
    expect(checkRatchet([gone, succ], { s: ['a'] }).map((v) => v.kind)).toEqual(['supersession']);
    const argued = { ...gone, stricterProof: { decision: 'OPEN_WORK.md D98', argument: 'the interval gate refuses every case the span gate refused' } };
    expect(checkRatchet([argued, succ], { s: ['a'] })).toEqual([]);
    // A cycle never reaches a live entry.
    const a = base({ id: 'a', supersededBy: 'b', stricterProof: proof });
    const b = base({ id: 'b', supersededBy: 'a', stricterProof: proof });
    expect(checkRatchet([a, b], {}).some((v) => v.detail.includes('cycle'))).toBe(true);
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

/** The guards the plan names for B0.1 (section 6) and amendment C22. */
const REQUIRED_IDS = [
  'cdr.minFirstStepV', 'cdr.settledGrowthV', 'cdr.maxDecayRatio', 'cdr.maxTravelPastV2', 'cdr.windowsMin',
  'cdr.minLoggedPerWindow', 'cdr.plausibleBand',
  'rest.currentThresholdA', 'rest.minSeconds', 'rest.trueRestS', 'rest.settledRestS', 'rest.emaTauS',
  'rest.wakePauseMaxS', 'rest.wakePauseMaxA',
  'soh.minSocForSoh', 'soh.minRestV', 'soh.crankFloorV', 'soh.refusalReasons', 'soh.refusalProbeVerdicts',
  'frozen.runMinS', 'frozen.engineMinS', 'frozen.sameTempC',
  'soh.minCranksForABand', 'soh.monthsRemainingMinCranks', 'soh.monthsRemainingMinSpanDays',
  'soh.replaceBelow', 'soh.watchBelow',
  'alerts.sohConfidenceGate', 'alerts.socConfidenceGate',
  'bands.ccaDeratePlausible', 'bands.crankRUncertainty',
  'draw.parasiticNormalA', 'draw.parasiticConcernA', 'draw.parasiticElevatedA',
  'verdict.cranks.healthGate', 'verdict.stretches.boardRules', 'verdict.stretches.cdr',
  'alerts.raiseVectors', 'alerts.holdOpenVectors', 'alerts.neverRaiseVectors',
  'soh.anchorMaxAgeS', 'soh.gateInputVectors',
];
