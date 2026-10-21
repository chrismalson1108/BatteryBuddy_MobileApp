/**
 * Fault injectors for every data-quality kind of plan 4.2, for the synthetic generator (plan B2.3, PRE-10).
 *
 * Each injector edits the generated log the way the real fault did (dataset README "Data faults"), sets the
 * plan 4.2 bit on the affected rows, and adds the annotation an analysis would carry - so a detector can be
 * tested against a known truth, and an exclusion against known rows. The base truth (true SoC, voltages,
 * temperatures) is NEVER edited: a fault changes what the log says, not what happened. Rows a fault adds
 * (INTERLEAVED duplicates) carry no truth (`ti` = −1).
 *
 * ⚠️ SYNTHETIC, MODEL-CONDITIONAL. The shapes follow the real faults on 733a and 7402; their magnitudes
 * (261 s, 19.625 °C, 41.25 °C, +1200 A, 36-69 °C, 0.002-0.003 V) are the real ones, cited per injector.
 */
import { CFlag, CFLAG_CAPTURE_REV_MASK, CFLAG_CAPTURE_REV_SHIFT } from '../../src/device/contract';
import type { DqKind, FixtureAnnotation, FixtureCalibration, FixtureCrank } from '../backtest/types';
import { DQ_BITS } from '../backtest/types';
import type { Rng } from './noise';

/** A generated row while it is being assembled. `ti` indexes the truth arrays (−1 = added by a fault). */
export interface WorkRow {
  epoch_s: number;
  board_epoch_s: number;
  volts: number | null;
  amps: number | null;
  temp_c: number | null;
  temp_raw: number | null;
  soc: number | null;
  dq: number;
  ti: number;
}

export interface FaultWork {
  rows: WorkRow[];
  cranks: FixtureCrank[];
  calibration: FixtureCalibration[];
  annotations: FixtureAnnotation[];
}

export type FaultSpec =
  | { kind: 'TEMP_FROZEN'; fromS: number; toS?: number | null; valueC?: number }
  | { kind: 'TEMP_INVALID'; atS: number; spikeC?: number }
  | { kind: 'RAIL'; atS: number }
  | { kind: 'CLOCK_SHIFTED'; fromS: number; toS: number; offsetS?: number }
  | { kind: 'BOOT_BURST'; atS: number; durS?: number }
  | { kind: 'INTERLEAVED'; fromS: number; toS: number; clockOffsetS: number }
  | { kind: 'BENCH'; fromS: number; toS: number }
  | { kind: 'MULTISTREAM_WINDOW'; fromS: number; toS: number }
  | { kind: 'GROUND_TEST'; fromS: number; toS: number }
  | { kind: 'INSTALL_CHANGE'; fromS: number; toS?: number | null }
  | { kind: 'TEMP_STUCK_REPORTED'; fromS: number; toS: number }
  | { kind: 'TEMP_ABSENT'; fromS: number; toS: number }
  | { kind: 'EARLY_FW_ERA'; toS: number }
  | { kind: 'CLOCK_UNRELIABLE'; fromS: number; toS: number }
  | { kind: 'CALIBRATION_CHANGE'; atS: number; zeroTempC?: number }
  | { kind: 'CAPTURE_CHANGE'; atS: number; rev: number };

/** What an injector did: the spec, the rows and cranks it touched. Part of the scenario truth. */
export interface FaultRecord { spec: FaultSpec; rows: number; cranks: number[] }

/** Every kind in plan 4.2, so a test can assert each has an injector. */
export const FAULT_KINDS: readonly DqKind[] = Object.freeze([
  'TEMP_FROZEN', 'TEMP_INVALID', 'RAIL', 'CLOCK_SHIFTED', 'BOOT_BURST', 'INTERLEAVED', 'BENCH',
  'MULTISTREAM_WINDOW', 'GROUND_TEST', 'INSTALL_CHANGE', 'TEMP_STUCK_REPORTED', 'TEMP_ABSENT', 'EARLY_FW_ERA',
  'CLOCK_UNRELIABLE', 'CALIBRATION_CHANGE', 'CAPTURE_CHANGE',
] as DqKind[]);

/** The sensor's stuck value on 733a: 19.625 °C, logged as 19.63 (dataset fault 1). */
export const FROZEN_DEFAULT_C = 19.63;
/** The spurious read in 733a's freeze lead-up (dataset fault 1). */
export const SPIKE_DEFAULT_C = 41.25;
/** The current front end's rail (dataset fault 2). */
export const RAIL_A = 1200;
/** 733a's board clock error after the 10-18 WDT reboot (dataset fault 3). */
export const CLOCK_SHIFT_DEFAULT_S = 261;
/** Plan 4.2: BOOT_BURST is [boot, boot + 360 s]; the garbage temperatures were 36-69 °C (dataset fault 2/16). */
export const BOOT_BURST_DEFAULT_S = 360;

const inRange = (t: number, from: number, to: number | null | undefined) => t >= from && (to == null || t < to);

function annotate(w: FaultWork, kind: DqKind, from: number, to: number | null, params?: Record<string, number>, source: 'analysis' | 'owner' = 'analysis') {
  w.annotations.push(params ? { kind, from_s: from, to_s: to, params, source } : { kind, from_s: from, to_s: to, source });
}

function markRows(w: FaultWork, from: number, to: number | null | undefined, bit: number, edit?: (r: WorkRow) => void): number {
  let n = 0;
  for (const r of w.rows) {
    if (!inRange(r.epoch_s, from, to)) continue;
    r.dq |= bit;
    if (edit) edit(r);
    n++;
  }
  return n;
}

function cranksIn(w: FaultWork, from: number, to: number | null | undefined): FixtureCrank[] {
  return w.cranks.filter((c) => inRange(c.ctx.epochTrueS, from, to));
}

function nearestRow(w: FaultWork, atS: number): WorkRow {
  let best = w.rows[0];
  for (const r of w.rows) if (Math.abs(r.epoch_s - atS) < Math.abs(best.epoch_s - atS)) best = r;
  if (!best) throw new RangeError('no rows to inject a fault into');
  return best;
}

/** Applies the faults in order. Each one is deterministic given the rng. */
export function applyFaults(w: FaultWork, specs: readonly FaultSpec[], rng: Rng): FaultRecord[] {
  const out: FaultRecord[] = [];
  for (const spec of specs) {
    let rows = 0;
    let touched: FixtureCrank[] = [];
    switch (spec.kind) {
      case 'TEMP_FROZEN': {
        const first = w.rows.find((r) => r.epoch_s >= spec.fromS);
        const stuck = spec.valueC ?? FROZEN_DEFAULT_C;
        rows = markRows(w, spec.fromS, spec.toS, DQ_BITS.TEMP_FROZEN, (r) => { r.temp_raw = stuck; r.temp_c = null; });
        touched = cranksIn(w, spec.fromS, spec.toS);
        // The firmware kept flagging TEMP_VALID through the real freeze (data review 5, [temperature-1]).
        for (const c of touched) { c.tempC = stuck; c.row.temp_c = stuck; c.ctx.tempFrozen = true; }
        annotate(w, 'TEMP_FROZEN', first ? first.epoch_s : spec.fromS, spec.toS ?? null);
        break;
      }
      case 'TEMP_INVALID': {
        const r = nearestRow(w, spec.atS);
        r.temp_raw = spec.spikeC ?? SPIKE_DEFAULT_C;
        r.temp_c = null;
        r.dq |= DQ_BITS.TEMP_INVALID;
        rows = 1;
        annotate(w, 'TEMP_INVALID', r.epoch_s, r.epoch_s + 1);
        break;
      }
      case 'RAIL': {
        const r = nearestRow(w, spec.atS);
        r.amps = RAIL_A;
        r.dq |= DQ_BITS.RAIL;
        rows = 1;
        annotate(w, 'RAIL', r.epoch_s, r.epoch_s + 1);
        break;
      }
      case 'CLOCK_SHIFTED': {
        const off = spec.offsetS ?? CLOCK_SHIFT_DEFAULT_S;
        rows = markRows(w, spec.fromS, spec.toS, DQ_BITS.CLOCK_SHIFTED, (r) => { r.board_epoch_s = r.epoch_s - off; });
        touched = cranksIn(w, spec.fromS, spec.toS);
        for (const c of touched) { c.epochS = c.ctx.epochTrueS - off; c.row.epoch_s = c.epochS; }
        // On the BOARD clock, as B1.1 stores it: it is what maps one clock to the other.
        annotate(w, 'CLOCK_SHIFTED', spec.fromS - off, spec.toS - off, { offset_s: off, board_clock: 1 });
        break;
      }
      case 'BOOT_BURST': {
        const dur = spec.durS ?? BOOT_BURST_DEFAULT_S;
        rows = markRows(w, spec.atS, spec.atS + dur, DQ_BITS.BOOT_BURST | DQ_BITS.TEMP_INVALID, (r) => {
          r.temp_raw = Math.round(rng.uniform(36, 69) * 100) / 100;
          r.temp_c = null;
        });
        annotate(w, 'BOOT_BURST', spec.atS, spec.atS + dur);
        annotate(w, 'TEMP_INVALID', spec.atS, spec.atS + dur);
        break;
      }
      case 'INTERLEAVED': {
        // A second stream written with a wrong clock lands on time already logged (dataset fault 7). The
        // copies are dropped rows (not kept); the window's own rows stay and carry MULTISTREAM_WINDOW.
        const src = w.rows.filter((r) => r.ti >= 0 && inRange(r.epoch_s + spec.clockOffsetS, spec.fromS, spec.toS));
        const dupes: WorkRow[] = src.map((r) => ({
          ...r, epoch_s: r.epoch_s + spec.clockOffsetS, board_epoch_s: r.board_epoch_s + spec.clockOffsetS,
          dq: r.dq | DQ_BITS.INTERLEAVED | DQ_BITS.MULTISTREAM_WINDOW, ti: -1,
        }));
        markRows(w, spec.fromS, spec.toS, DQ_BITS.MULTISTREAM_WINDOW);
        w.rows.push(...dupes);
        w.rows.sort((a, b) => a.epoch_s - b.epoch_s || a.ti - b.ti);
        rows = dupes.length;
        annotate(w, 'INTERLEAVED', spec.fromS, spec.toS);
        annotate(w, 'MULTISTREAM_WINDOW', spec.fromS, spec.toS);
        break;
      }
      case 'BENCH': {
        // 7402 on the bench with no battery: 0.002-0.003 V (dataset README, VOLTS_IMPLAUSIBLE).
        rows = markRows(w, spec.fromS, spec.toS, DQ_BITS.BENCH, (r) => { r.volts = rng.chance(0.5) ? 0.002 : 0.003; r.amps = 0; });
        annotate(w, 'BENCH', spec.fromS, spec.toS);
        break;
      }
      case 'MULTISTREAM_WINDOW':
        rows = markRows(w, spec.fromS, spec.toS, DQ_BITS.MULTISTREAM_WINDOW);
        annotate(w, 'MULTISTREAM_WINDOW', spec.fromS, spec.toS);
        break;
      case 'GROUND_TEST':
        rows = markRows(w, spec.fromS, spec.toS, DQ_BITS.GROUND_TEST);
        touched = cranksIn(w, spec.fromS, spec.toS);
        for (const c of touched) c.ctx.groundTest = true;
        annotate(w, 'GROUND_TEST', spec.fromS, spec.toS, { provisional: 1 });
        break;
      case 'INSTALL_CHANGE':
        rows = markRows(w, spec.fromS, spec.toS, DQ_BITS.INSTALL_CHANGE);
        annotate(w, 'INSTALL_CHANGE', spec.fromS, spec.toS ?? null, undefined, 'owner');
        break;
      case 'TEMP_STUCK_REPORTED': {
        const first = w.rows.find((r) => r.epoch_s >= spec.fromS && r.temp_raw != null);
        const stuck = first?.temp_raw ?? FROZEN_DEFAULT_C;
        rows = markRows(w, spec.fromS, spec.toS, DQ_BITS.TEMP_STUCK_REPORTED, (r) => { r.temp_raw = stuck; r.temp_c = null; });
        annotate(w, 'TEMP_STUCK_REPORTED', spec.fromS, spec.toS);
        break;
      }
      case 'TEMP_ABSENT':
        rows = markRows(w, spec.fromS, spec.toS, DQ_BITS.TEMP_ABSENT, (r) => { r.temp_raw = null; r.temp_c = null; });
        touched = cranksIn(w, spec.fromS, spec.toS);
        for (const c of touched) { c.tempC = null; c.row.temp_c = null; c.flags &= ~CFlag.TEMP_VALID; c.row.flags = c.flags; }
        annotate(w, 'TEMP_ABSENT', spec.fromS, spec.toS);
        break;
      case 'EARLY_FW_ERA': {
        const from = w.rows.length ? w.rows[0].epoch_s : spec.toS;
        rows = markRows(w, from, spec.toS, DQ_BITS.EARLY_FW_ERA);
        annotate(w, 'EARLY_FW_ERA', from, spec.toS);
        break;
      }
      case 'CLOCK_UNRELIABLE':
        rows = markRows(w, spec.fromS, spec.toS, DQ_BITS.CLOCK_UNRELIABLE);
        annotate(w, 'CLOCK_UNRELIABLE', spec.fromS, spec.toS);
        break;
      case 'CALIBRATION_CHANGE': {
        // A point kind: the calibration reads change from here (a zero taken). The current physics is the
        // scenario's offset spec; this marks the boundary a fit must split at.
        const t0 = spec.zeroTempC ?? 25;
        for (const c of w.calibration) {
          if (c.read_at >= spec.atS) { c.zeroed = true; c.zero_temp_c = t0; c.zero_counts = c.zero_counts ?? 0; }
        }
        annotate(w, 'CALIBRATION_CHANGE', spec.atS, spec.atS + 1);
        break;
      }
      case 'CAPTURE_CHANGE': {
        if (!(Number.isInteger(spec.rev) && spec.rev >= 0 && spec.rev <= 15)) throw new RangeError(`capture rev ${spec.rev} outside 0..15`);
        touched = w.cranks.filter((c) => c.ctx.epochTrueS >= spec.atS);
        for (const c of touched) {
          c.flags = (c.flags & ~CFLAG_CAPTURE_REV_MASK) | (spec.rev << CFLAG_CAPTURE_REV_SHIFT);
          c.row.flags = c.flags;
          c.ctx.captureRev = spec.rev;
        }
        annotate(w, 'CAPTURE_CHANGE', spec.atS, spec.atS + 1);
        break;
      }
      default: {
        const k: never = spec;
        throw new RangeError(`unknown fault ${JSON.stringify(k)}`);
      }
    }
    out.push({ spec, rows, cranks: touched.map((c) => c.seq) });
  }
  return out;
}
