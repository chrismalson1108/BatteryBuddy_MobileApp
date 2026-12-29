/**
 * What a start's waveform says about the starter and the engine: the same
 * arithmetic as the monitor's (firmware src/CrankDiag.h, 0.50.0), so the app can
 * mark the engine-start graph and judge starts the monitor recorded before it
 * had this, from the waveforms it already holds.
 *
 * ⚠️ KEEP THIS IN STEP WITH CrankDiag.h. The constants below are its constants.
 * __tests__/startDiagnostics.test.ts runs both over the same four real starts
 * (the firmware repo's test/fixtures) and expects the same numbers.
 *
 * ⚠️ PROVISIONAL. The lines were set from four healthy starts on two cars and no
 * faulty one. Word every finding as something to look at, not as a diagnosis.
 *
 * Pure: no database, no clock, no React.
 */
import type { WaveformPoint } from '../device/contract';
import { StartFlag, type StartDiag } from '../device/diag';

const MIN_INRUSH_DA = 1500;
const ON_FRAC = 0.6, OFF_FRAC = 0.25, OFF_FLOOR_DA = 300;
const NOTCH_FRAC = 0.6, NOTCH_END_FRAC = 0.8;
const STROKE_HYST_FRAC = 0.08, STROKE_HYST_FLOOR_DA = 100;
const REF_FROM_MS = 100, REF_TO_MS = 400, REF_FALLBACK = 0.3;
const OFF_MIN_MS = 2, RESTRIKE_GAP_MS = 300;
const NOTCH_AROUND_MS = 10, NOTCH_MAX_MS = 5, NOTCH_SKIP_MS = 20, SMOOTH_MS = 5;
export const MIN_DROPOUTS = 3;
export const MIN_STROKES = 8;
export const UNEVEN_PCT = 75;
const WEAK_PCT = 80;
const MAX_STROKES = 32;
export const BARS = 12;

export type StartMarkKind = 'inrush' | 'attempt' | 'restrike' | 'dropout' | 'stroke' | 'release';
/** One thing to mark on the engine-start graph, on the waveform's own time axis. */
export interface StartMark { tMs: number; kind: StartMarkKind; label: string }

export interface StartAnalysis {
  valid: boolean;
  flags: number;
  attempts: number;
  restrikes: number;
  dropouts: number;
  dropoutsLookedFor: boolean;
  inrushA: number;
  levelA: number;
  strokes: number;
  strokeMs: number | null;
  judged: number;
  weakestPct: number | null;
  weakStride: number | null;
  /** Each stroke's swing, % of the median. */
  bars: number[];
  marks: StartMark[];
}

const EMPTY: StartAnalysis = {
  valid: false, flags: 0, attempts: 0, restrikes: 0, dropouts: 0, dropoutsLookedFor: false, inrushA: 0, levelA: 0,
  strokes: 0, strokeMs: null, judged: 0, weakestPct: null, weakStride: null, bars: [], marks: [],
};

function median(v: number[]): number {
  if (v.length === 0) return 0;
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : 0.5 * (s[s.length / 2 - 1] + s[s.length / 2]);
}
const pct = (ratio: number) => Math.max(0, Math.min(255, Math.floor(ratio * 100 + 0.5)));

/**
 * Analyse one stored waveform (decodeWaveform's output, with its real time axis:
 * pass the record's bucketMs and prePoints to decodeWaveform, or the times mean nothing).
 */
export function analyseStart(points: readonly WaveformPoint[]): StartAnalysis {
  const n = points.length;
  if (n < 16) return EMPTY;
  const bucketMs = (points[n - 1].tMs - points[0].tMs) / (n - 1);
  if (!(bucketMs > 0)) return EMPTY;
  const us = Math.round(bucketMs * 1000);
  const mag = (k: number) => { const da = Math.round(points[k].amps * 10); return da < 0 ? -da : 0; };   // deci-amps drawn
  const samplesIn = (ms: number) => Math.max(1, Math.min(60000, Math.floor((ms * 1000 + Math.floor(us / 2)) / us)));

  let peak = 0, kPeak = 0;
  for (let k = 0; k < n; k++) { const m = mag(k); if (m > peak) { peak = m; kPeak = k; } }
  if (peak < MIN_INRUSH_DA) return EMPTY;
  let sum = 0, cnt = 0;
  for (let k = kPeak + samplesIn(REF_FROM_MS); k < kPeak + samplesIn(REF_TO_MS) && k < n; k++) {
    const m = mag(k);
    if (m * 10 > peak) { sum += m; cnt++; }
  }
  const levelA = cnt >= 50 ? sum / cnt / 10 : (REF_FALLBACK * peak) / 10;
  const level = levelA * 10;
  if (!(level > 300)) return EMPTY;

  const marks: StartMark[] = [];
  const resolved = us <= 256;
  const onDa = ON_FRAC * level, offDa = Math.max(OFF_FRAC * level, OFF_FLOOR_DA), offMin = samplesIn(OFF_MIN_MS);
  let attempts = 0, restrikes = 0, bestA = 0, bestB = 0, releaseK = -1;
  {
    let on = false, segA = 0, lowRun = 0, lastOff = 0, anyOff = false;
    for (let k = 0; k < n; k++) {
      const m = mag(k);
      if (!on) {
        if (m >= onDa) {
          on = true; segA = k; lowRun = 0;
          if (!anyOff) { attempts = 1; }
          else if ((k - lastOff) * us <= RESTRIKE_GAP_MS * 1000) { restrikes++; marks.push({ tMs: points[k].tMs, kind: 'restrike', label: 'Starter circuit closed again' }); }
          else { attempts++; marks.push({ tMs: points[k].tMs, kind: 'attempt', label: 'Key turned again' }); }
        }
      } else if (m < offDa) {
        if (++lowRun >= offMin) {
          const end = k + 1 - lowRun;
          on = false; anyOff = true; lastOff = end;
          if (end - segA > bestB - bestA) { bestA = segA; bestB = end; }
          releaseK = end;
        }
      } else {
        lowRun = 0;
      }
    }
    if (on) { if (n - segA > bestB - bestA) { bestA = segA; bestB = n; } releaseK = -1; }
  }
  marks.push({ tMs: points[kPeak].tMs, kind: 'inrush', label: `Starter kicks in: ${(peak / 10).toFixed(0)} A` });
  if (releaseK >= 0) marks.push({ tMs: points[releaseK].tMs, kind: 'release', label: 'Starter lets go' });

  let dropouts = 0;
  if (resolved && bestB > bestA) {
    const h = samplesIn(NOTCH_AROUND_MS), skip = samplesIn(NOTCH_SKIP_MS), maxLen = samplesIn(NOTCH_MAX_MS);
    let s = 0, lo = bestA, hi = bestA, inNotch = false, len = 0, startK = 0;
    for (let k = bestA + skip; k < bestB; k++) {
      const wantLo = Math.max(bestA, k - h), wantHi = Math.min(bestB, k + h + 1);
      while (hi < wantHi) s += mag(hi++);
      while (lo < wantLo) s -= mag(lo++);
      const around = s / (hi - lo), m = mag(k);
      if (!inNotch) {
        if (m < NOTCH_FRAC * around && around >= onDa * 0.5) { inNotch = true; len = 1; startK = k; }
      } else if (m >= NOTCH_END_FRAC * around) {
        if (len <= maxLen) { dropouts++; marks.push({ tMs: points[startK].tMs, kind: 'dropout', label: 'Current dropped out' }); }
        inNotch = false;
      } else {
        len++;
      }
    }
  }

  const peakK: number[] = [], peakV: number[] = [], valleyBefore: number[] = [], valleyAfter: number[] = [];
  let total = 0;
  if (bestB > bestA) {
    const sw = samplesIn(SMOOTH_MS), hyst = Math.max(STROKE_HYST_FRAC * level, STROKE_HYST_FLOOR_DA);
    let s = 0, up = true, first = true, best = -1, lastValley = 0, bestK = bestA;
    for (let k = bestA; k < bestB; k++) {
      s += mag(k);
      if (k >= bestA + sw) s -= mag(k - sw);
      const have = Math.min(k - bestA + 1, sw), v = s / have;
      const at = k >= bestA + Math.floor(sw / 2) ? k - Math.floor(sw / 2) : bestA;
      if (up) {
        if (v > best) { best = v; bestK = at; }
        else if (v < best - hyst) {
          if (first) { first = false; }
          else {
            if (peakK.length < MAX_STROKES) { peakK.push(bestK); peakV.push(best); valleyBefore.push(lastValley); valleyAfter.push(-1); }
            total++;
          }
          up = false; best = v; bestK = at;
        }
      } else if (v < best) { best = v; bestK = at; }
      else if (v > best + hyst) {
        lastValley = best;
        if (peakK.length > 0 && valleyAfter[peakK.length - 1] < 0 && total === peakK.length) valleyAfter[peakK.length - 1] = best;
        up = true; best = v; bestK = at;
      }
    }
  }
  const np = peakK.length;
  let strokeMs: number | null = null;
  if (np >= 2) strokeMs = median(peakK.slice(1).map((k, j) => ((k - peakK[j]) * us) / 1000));

  let judged = 0, weakestPct: number | null = null, weakStride: number | null = null;
  const bars: number[] = [];
  let flags = 0;
  if (np > 0) {
    const swing = peakV.map((p, j) => Math.max(0, p - (valleyAfter[j] >= 0 ? 0.5 * (valleyBefore[j] + valleyAfter[j]) : valleyBefore[j])));
    const judge = np >= MIN_STROKES, j0 = judge ? 1 : 0, j1 = judge ? np - 1 : np;
    const med = median(swing.slice(j0, j1));
    if (med > 0) {
      for (let j = 0; j < Math.min(np, BARS); j++) {
        bars.push(pct(swing[j] / med));
        marks.push({ tMs: points[peakK[j]].tMs, kind: 'stroke', label: `Compression stroke ${j + 1}` });
      }
      if (judge) {
        judged = j1 - j0;
        let weakest = Infinity;
        for (let j = j0; j < j1; j++) weakest = Math.min(weakest, swing[j] / med);
        weakestPct = Math.max(1, pct(weakest));
        if (weakestPct <= UNEVEN_PCT) flags |= StartFlag.UNEVEN;
        for (let stride = 2; stride <= 12 && weakStride === null; stride++) {
          for (let phase = 0; phase < stride && weakStride === null; phase++) {
            let weakAt = 0, strongAt = 0, weakOff = 0;
            for (let j = j0; j < j1; j++) {
              const weak = (swing[j] / med) * 100 < WEAK_PCT;
              if (j % stride === phase) { if (weak) weakAt++; else strongAt++; }
              else if (weak) weakOff++;
            }
            if (weakAt >= 2 && strongAt === 0 && weakOff === 0) weakStride = stride;
          }
        }
      }
    }
  }
  if (restrikes) flags |= StartFlag.RESTRIKE;
  if (!resolved) flags |= StartFlag.NOT_RESOLVED;
  if (dropouts >= MIN_DROPOUTS) flags |= StartFlag.DROPOUTS;
  if (judged === 0) flags |= StartFlag.FEW_STROKES;
  marks.sort((a, b) => a.tMs - b.tMs);
  return {
    valid: true, flags, attempts, restrikes, dropouts, dropoutsLookedFor: resolved, inrushA: peak / 10, levelA,
    strokes: Math.min(255, total), strokeMs, judged, weakestPct, weakStride, bars, marks,
  };
}

/** Compression strokes a minute; and engine rpm when the cylinder count is known (rpm = strokes a minute x 2 / cylinders). */
export function crankingSpeed(strokeMs: number | null, cylinders?: number | null): { strokesPerMin: number; rpm: number | null } | null {
  if (strokeMs == null || !(strokeMs > 0)) return null;
  const spm = 60000 / strokeMs;
  return { strokesPerMin: spm, rpm: cylinders && cylinders > 0 ? (spm * 2) / cylinders : null };
}

export type FindingSeverity = 'info' | 'warn' | 'critical';
/** The shape of alerts.ts Candidate, with the kind left as a string: add the new kinds to AlertKind before using it there. */
export interface Finding { kind: string; severity: FindingSeverity; title: string; body: string }

/** What either source says of a start: the monitor's frame (StartDiag) or analyseStart() on a stored waveform. */
export type StartFacts = Pick<StartDiag, 'flags' | 'attempts' | 'restrikes' | 'dropouts' | 'dropoutsLookedFor' | 'strokes' | 'strokeMs' | 'weakestPct' | 'weakStride'>;

const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

/** The findings worth an alert. Empty for a healthy start. `v` is the vehicle's name, as alerts.ts puts it first. */
export function startFindings(v: string, s: StartFacts): Finding[] {
  const out: Finding[] = [];
  if (s.flags & StartFlag.RESTRIKE) {
    out.push({
      kind: 'starter_restrike', severity: 'warn',
      title: `${v}: the starter cut out and came back`,
      body: `During the last start the starter's circuit opened and closed again ${times(s.restrikes)} in under a third of a second. A sticking or arcing starter solenoid does this. So does a battery or a cable connection too weak to hold the solenoid in, so check those first.`,
    });
  }
  if (s.flags & StartFlag.DROPOUTS) {
    out.push({
      kind: 'starter_dropout', severity: 'warn',
      title: `${v}: the starter's current dropped out`,
      body: `While cranking, the current the starter drew fell away sharply ${times(s.dropouts)}, for a few thousandths of a second each time. Worn starter brushes or a damaged commutator do this. One start is not proof: see whether the next starts show it too.`,
    });
  }
  if (s.flags & StartFlag.UNEVEN && s.weakestPct != null) {
    const less = 100 - s.weakestPct;
    out.push({
      kind: 'compression_uneven', severity: 'warn',
      title: `${v}: one compression stroke was weak`,
      body: s.weakStride
        ? `While cranking, every ${s.weakStride}${s.weakStride === 2 ? 'nd' : s.weakStride === 3 ? 'rd' : 'th'} compression stroke took about ${less} % less effort than the others. On an engine with ${s.weakStride} cylinders that is one cylinder with low compression. Have a compression test done to confirm.`
        : `While cranking, at least one compression stroke took about ${less} % less effort than the others (${s.strokes} strokes seen). That can be a cylinder with low compression. Have a compression test done to confirm.`,
    });
  }
  return out;
}

/** The lines of a start report, healthy or not. */
export function startReport(s: StartFacts, cylinders?: number | null): string[] {
  const out: string[] = [];
  out.push(s.attempts > 1 ? `The key was turned ${times(s.attempts)} in this recording.` : 'One turn of the key.');
  out.push(s.restrikes ? `Starter circuit: opened and closed again ${times(s.restrikes)}.` : 'Starter circuit: closed once and stayed closed.');
  out.push(!s.dropoutsLookedFor ? 'Starter current dropouts: not looked for (the recording is too long to show them).'
    : s.dropouts ? `Starter current dropouts: ${s.dropouts}${s.dropouts < MIN_DROPOUTS ? ' (too few to call a fault)' : ''}.` : 'Starter current dropouts: none.');
  const sp = crankingSpeed(s.strokeMs, cylinders);
  out.push(sp ? `Cranking speed: ${sp.strokesPerMin.toFixed(0)} compression strokes a minute${sp.rpm != null ? ` (about ${sp.rpm.toFixed(0)} rpm)` : ''}, from ${s.strokes} strokes.`
    : `Cranking speed: not measured (${s.strokes} stroke${s.strokes === 1 ? '' : 's'} seen; two are needed).`);
  out.push(s.weakestPct == null ? `Compression balance: not judged. ${s.strokes} strokes seen, and ${MIN_STROKES} are needed: a normal start is too short.`
    : `Compression balance: the weakest stroke took ${s.weakestPct} % of the usual effort${s.weakStride ? `, repeating every ${s.weakStride} strokes` : ''}.`);
  return out;
}
