/**
 * Fault injectors for every data-quality kind of plan 4.2, for the synthetic generator (plan B2.3, PRE-10).
 *
 * Each injector edits the generated log the way the real fault did (dataset README "Data faults"), sets the
 * plan 4.2 bit on the affected rows, and adds the annotation an analysis would carry - so a detector can be
 * tested against a known truth, and an exclusion against known rows. The base truth (true SoC, voltages,
 * temperatures) is NEVER edited: a fault changes what the log says, not what happened. Rows a fault adds
 * (INTERLEAVED duplicates) carry no truth (`ti` = −1).
 *
 * ONE EXCEPTION: CALIBRATION_CHANGE is an event, not a log fault. A zero changes what the current channel
 * reads from then on, so makeScenario simulates it (the offset process switches at atS, truth.offsetZero);
 * painting `zeroed` onto the reads while every amp kept the unzeroed offset would be an internally
 * inconsistent input. True SoC, voltages, temperatures and cranks are still untouched by it.
 *
 * Coverage of the real faults: RAIL's crank window gives real cranks the current channel's rail signature
 * (733a #79-84's i_at_vmin = i_max = +1200 A, i_peak ≈ −0.4 A, CURRENT_CLIPPED). It does not ADD records:
 * #79-84 were spurious records with no starter behind them (v_min 11.8-11.9 V), and adding records would
 * renumber every later seq away from the truth's. CAPTURE_CHANGE stamps flag bits only on 0.34.0+ firmware.
 *
 * ⚠️ SYNTHETIC, MODEL-CONDITIONAL. The shapes follow the real faults on 733a and 7402; their magnitudes
 * (261 s, 19.625 °C, 41.25 °C, +1200 A, 36-69 °C, 0.002-0.003 V) are the real ones, cited per injector.
 */
import { CFlag, CFLAG_CAPTURE_REV_MASK, CFLAG_CAPTURE_REV_SHIFT, CHARGING_VOLTS, measuredRInt } from '../../src/device/contract';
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
  /** The header's firmware timeline; CAPTURE_CHANGE with a `firmware` splits it at atS. */
  firmwareTimeline: { from_s: number | null; to_s: number | null; version: string }[];
  /**
   * seq -> what a 0.34.0+ board would put in REST_8H for that crank (plan 14.1 C16's firmware rule:
   * 8 h or more since max(last crank end, last ENGINE_RUNNING), scenario.ts). Used when CAPTURE_CHANGE moves
   * a crank onto 0.34.0+ firmware, so the record carries the bit that firmware would have stamped.
   */
  rest8hBoard: ReadonlyMap<number, boolean>;
}

/**
 * Plan 4.3 capture revision from a firmware label: 1 before 0.29, 2 to 0.30.x, 3 to 0.33.x, 4 from 0.34.0
 * (the first firmware that stamps it into the crank flags). Null for a label that is not a version.
 */
export function captureRevOf(fw: string | null | undefined): number | null {
  const m = fw ? /^(\d+)\.(\d+)\.(\d+)/.exec(fw) : null;
  if (!m) return null;
  const v = Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]);
  if (v < 2900) return 1;
  if (v < 3100) return 2;
  if (v < 3400) return 3;
  return 4;
}

/**
 * The board's own cca_est, as firmware Sampler.cpp computes it: (v_rest − 7.2 V) / r_int, truncated to an
 * unsigned 16-bit count, and 0 when r_int <= 0.1 mΩ or v_rest <= 7.2 V. Not a rated CCA (the firmware's
 * console says so); a rail record's tiny r_int gives the real fault's 7,596-8,586.
 */
export function boardCcaEst(vRest: number, rInt: number | null): number {
  const endpoint = vRest - 7.2;
  if (rInt == null || !(rInt > 0.0001) || !(endpoint > 0)) return 0;
  return Math.trunc(Math.min(65535, endpoint / rInt));
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

export type FaultSpec =
  | { kind: 'TEMP_FROZEN'; fromS: number; toS?: number | null; valueC?: number }
  | { kind: 'TEMP_INVALID'; atS: number; spikeC?: number }
  /**
   * The current front end at its +1200 A rail. The sample half: the row nearest atS logs +1200 A. The crank
   * half (optional window, true clock): every crank record in [cranksFromS, cranksToS) carries the rail
   * signature of 733a's #79-84 - i_at_vmin = i_max = +1200 A, i_peak about −0.4 A (the most negative current
   * the clipped channel saw), CURRENT_CLIPPED in flags, ctx.railFault - with r_int and cca_est recomputed
   * from it the way the board does. v_min is the battery's (the voltage channel does not rail), so the app's
   * dV / |I| reads a plausible-looking ~3-4 mΩ: exactly the garbage the crank_r exclusion must catch.
   */
  | { kind: 'RAIL'; atS: number; cranksFromS?: number; cranksToS?: number }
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
  /**
   * A zero taken at atS. SIMULATED PHYSICALLY by makeScenario, not edited in afterwards: the scenario must be
   * unzeroed, and at atS its offset process switches to the zeroed one (offset at the board temperature of
   * that moment removed; with `itc`, 20 % of the slope left). Calibration reads from atS say zeroed with that
   * temperature. The injector only annotates, and refuses reads that do not show the zero.
   */
  | { kind: 'CALIBRATION_CHANGE'; atS: number; itc?: boolean }
  /**
   * A capture-revision boundary at atS (plan 4.3). rev >= 4 is only stamped by firmware 0.34.0+: give the
   * `firmware` the change moves to (the timeline and ctx.firmware split at atS), or the cranks must already be
   * on 0.34.0+ firmware; otherwise refused. rev < 4 sets ctx.captureRev only (no flag bits exist before 0.34)
   * and is refused on 0.34.0+ firmware. `rStep` scales every later record's logged voltage drop (and r_int)
   * by (1 + rStep): the real capture changes moved R by +2.9 to +5 %. rStep is TRUTH: it stays in
   * truth.faults[].spec and never reaches the annotation (the step size is what B3.3's post-flash segment
   * check, C17, estimates). Calibration reads from atS carry the new firmware. A move from pre-0.34 firmware
   * onto 0.34.0+ is an OTA reboot, and the old firmware never wrote the NVS engine-off time (eng_ep), so
   * REST_8H stays clear (plan B4.7) until the board sees engine evidence after atS - a crank, or a logged
   * row above 13.2 V; FaultRecord.rest8hClearedByReboot lists the cranks it clears.
   */
  | { kind: 'CAPTURE_CHANGE'; atS: number; rev: number; firmware?: string; rStep?: number };

/** What an injector did: the spec, the rows and cranks it touched. Part of the scenario truth. */
export interface FaultRecord {
  spec: FaultSpec;
  rows: number;
  cranks: number[];
  /** CAPTURE_CHANGE onto 0.34.0+ only: cranks whose REST_8H the reboot cleared (no engine evidence yet). */
  rest8hClearedByReboot?: number[];
}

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
    let cleared: number[] | undefined;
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
        annotate(w, 'RAIL', r.epoch_s, r.epoch_s + 1, { amps: RAIL_A });
        if (spec.cranksFromS != null || spec.cranksToS != null) {
          if (spec.cranksFromS == null || spec.cranksToS == null || !(spec.cranksToS > spec.cranksFromS)) {
            throw new RangeError('RAIL crank window needs cranksFromS < cranksToS');
          }
          touched = cranksIn(w, spec.cranksFromS, spec.cranksToS);
          for (const c of touched) {
            // 733a #79-84: i_peak -0.397 to -0.461 A.
            const iPeak = -Math.round(rng.uniform(0.397, 0.461) * 1e6) / 1e6;
            const rInt = round6((c.row.v_rest - c.row.v_min) / RAIL_A);
            c.row.i_at_vmin = RAIL_A; c.row.i_max = RAIL_A; c.row.i_peak = iPeak;
            c.row.r_int = rInt; c.row.cca_est = boardCcaEst(c.row.v_rest, rInt);
            c.row.flags |= CFlag.CURRENT_CLIPPED;
            c.iAtVmin = RAIL_A; c.iMax = RAIL_A; c.iPeak = iPeak; c.rInt = measuredRInt(rInt); c.ccaEst = c.row.cca_est;
            c.flags = c.row.flags;
            c.ctx.railFault = true;
            annotate(w, 'RAIL', c.ctx.epochTrueS, c.ctx.epochTrueS + 1, { amps: RAIL_A, crank_seq: c.seq });
          }
        }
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
        // A loop, not push(...dupes): a long window would overflow the argument stack.
        for (const d of dupes) w.rows.push(d);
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
        // A point kind: a zero taken at atS. makeScenario simulates it (the offset process switches there and
        // the reads from atS say zeroed); a log that claims a zero while every amp still carries the unzeroed
        // offset would be an internally inconsistent input, so a read that does not show the zero is refused.
        const after = w.calibration.filter((c) => c.read_at >= spec.atS);
        const before = w.calibration.filter((c) => c.read_at < spec.atS);
        if (after.some((c) => !c.zeroed || c.zero_temp_c == null) || before.some((c) => c.zeroed)) {
          throw new RangeError('CALIBRATION_CHANGE is simulated by makeScenario (offset switched at atS); these reads do not show that zero');
        }
        const zt = after.length ? (after[0].zero_temp_c as number) : NaN;
        annotate(w, 'CALIBRATION_CHANGE', spec.atS, spec.atS + 1, Number.isFinite(zt) ? { zero_temp_c: zt, itc: spec.itc ? 1 : 0 } : { itc: spec.itc ? 1 : 0 });
        break;
      }
      case 'CAPTURE_CHANGE': {
        if (!(Number.isInteger(spec.rev) && spec.rev >= 1 && spec.rev <= 15)) throw new RangeError(`capture rev ${spec.rev} outside 1..15`);
        if (spec.rStep != null && !(spec.rStep > -0.5 && spec.rStep <= 0.5)) throw new RangeError(`rStep ${spec.rStep} outside (-0.5, 0.5]`);
        touched = w.cranks.filter((c) => c.ctx.epochTrueS >= spec.atS);
        let rebootClears = false;
        if (spec.firmware != null) {
          const fwRev = captureRevOf(spec.firmware);
          if (fwRev == null) throw new RangeError(`firmware '${spec.firmware}' is not a version`);
          if (spec.rev >= 4 ? fwRev < 4 : fwRev !== spec.rev) {
            throw new RangeError(`capture rev ${spec.rev} cannot come from firmware ${spec.firmware} (plan 4.3: its revision is ${fwRev})`);
          }
          // Split the timeline at atS: the open entry ends there and the new firmware begins.
          const open = w.firmwareTimeline.find((e) => e.to_s == null && (e.from_s == null || e.from_s < spec.atS));
          if (!open) throw new RangeError('no open firmware timeline entry before atS to split');
          const fromRev = captureRevOf(open.version);
          rebootClears = fwRev >= 4 && (fromRev == null || fromRev < 4);
          open.to_s = spec.atS;
          w.firmwareTimeline.push({ from_s: spec.atS, to_s: null, version: spec.firmware });
          for (const c of touched) c.ctx.firmware = spec.firmware;
          for (const c of w.calibration) if (c.read_at >= spec.atS) c.firmware = spec.firmware;
        }
        // Engine evidence the rebooted board has seen before crank c: an earlier crank after atS, or a logged
        // row above 13.2 V (ENGINE_RUNNING) in [atS, c).
        const evidenceBefore = (c: FixtureCrank) => w.cranks.some((x) => x.ctx.epochTrueS >= spec.atS && x.ctx.epochTrueS < c.ctx.epochTrueS)
          || w.rows.some((r) => r.epoch_s >= spec.atS && r.epoch_s < c.ctx.epochTrueS && r.volts != null && r.volts > CHARGING_VOLTS);
        if (rebootClears) cleared = [];
        for (const c of touched) {
          const fwRev = captureRevOf(c.ctx.firmware);
          if (spec.rev >= 4 && !(fwRev != null && fwRev >= 4)) {
            throw new RangeError(`capture rev ${spec.rev} is stamped only by firmware 0.34.0+; crank ${c.seq} is on ${c.ctx.firmware} - give the firmware the change moves to`);
          }
          if (spec.rev < 4 && fwRev != null && fwRev >= 4) {
            throw new RangeError(`capture rev ${spec.rev} on firmware ${c.ctx.firmware}: 0.34.0+ stamps its own revision`);
          }
          c.ctx.captureRev = spec.rev;
          if (spec.rev >= 4) {
            // 0.34.0+ stamps the revision and REST_8H (C16's firmware rule, computed by the scenario), except
            // that after the OTA reboot it has no engine-off time until it sees the engine again.
            let rest8h = !!w.rest8hBoard.get(c.seq);
            if (rest8h && rebootClears && !evidenceBefore(c)) { rest8h = false; cleared!.push(c.seq); }
            c.flags = (c.flags & ~CFLAG_CAPTURE_REV_MASK & ~CFlag.REST_8H) | (spec.rev << CFLAG_CAPTURE_REV_SHIFT)
              | (rest8h ? CFlag.REST_8H : 0);
            c.row.flags = c.flags;
          }
          if (spec.rStep != null && spec.rStep !== 0) {
            const drop = (c.row.v_rest - c.row.v_min) * (1 + spec.rStep);
            c.row.v_min = round6(c.row.v_rest - drop);
            c.row.r_int = c.row.r_int == null ? null : round6(c.row.r_int * (1 + spec.rStep));
            c.row.cca_est = boardCcaEst(c.row.v_rest, c.row.r_int);
            c.vMin = c.row.v_min; c.rInt = measuredRInt(c.row.r_int); c.ccaEst = c.row.cca_est;
          }
        }
        // { rev } only: the step size is truth (truth.faults[].spec.rStep), never input (plan 14.1 C13).
        annotate(w, 'CAPTURE_CHANGE', spec.atS, spec.atS + 1, { rev: spec.rev });
        break;
      }
      default: {
        const k: never = spec;
        throw new RangeError(`unknown fault ${JSON.stringify(k)}`);
      }
    }
    out.push(cleared ? { spec, rows, cranks: touched.map((c) => c.seq), rest8hClearedByReboot: cleared } : { spec, rows, cranks: touched.map((c) => c.seq) });
  }
  return out;
}
