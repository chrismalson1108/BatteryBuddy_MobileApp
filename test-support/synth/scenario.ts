/**
 * makeScenario: a synthetic battery in a synthetic car, logged the way the board logs, emitted as a
 * Fixture-shaped object plus the ground truth (plan B2.3, PRE-10).
 *
 * ⚠️ SYNTHETIC, MODEL-CONDITIONAL. Every report row computed on this output must say so
 * (`SYNTH_LABEL`). The truth uses perturbed models the app does not know - the derate, the temperature-curve
 * variant, the OCV tempco K, the capacity factor, the current offset - and the app sees ONLY `fixture`.
 * `truth` holds the answers. Keep them apart (plan 14.1 C13): pass `fixture` to an estimator, `truth` only
 * to the scoring code. synthTwin.test.ts asserts that no hidden truth key or value appears in `fixture`, and
 * that nothing in src/ imports test-support.
 *
 * What is simulated, per logged row:
 * - parked: V = OCV_eq(SoC, T_batt) + relaxation (relax.ts) − load polarisation + I × R(T_batt, SoC);
 *   I = −(base draw + shutdown load + wakes + key-on); the board logs I + offset(T_board) (noise.ts);
 * - driving: the alternator holds V; the battery takes a charge-acceptance current (below);
 * - each crank: R = R(T_batt, SoC, age) × (1 + repeatability) × (1 + condition) × (1.048 if soaked), with
 *   the condition term shared by back-to-back restarts; I = v_rest / (R + R_load), the starter a load
 *   calibrated so the plan's displacement formula holds at 733a's battery (vehicle.ts header); v_min =
 *   v_rest − I × R. A current at the ADC's full scale is logged clipped at 1,200 A with CURRENT_CLIPPED, and a
 *   crank the firmware's CrankGate.h refuses (vehicle.ts crankGate: v_rest above 13.0 V, EngineRunning, or
 *   v_min under 4.0 V, ImpossibleVmin) leaves no record (truth.unrecordedCranks). Repeatability (1.22 %)
 *   is empirical; the +4.8 % soaked step is the plan's spec number (a raw-R, all-revision mean contrast, not
 *   a within-capture one); the condition σ (1.24 %) is an ASSUMPTION tuned so the twin lands on the plan's
 *   POOLED 2.6 % CV, which on 733a includes the 0.29 capture step a twin does not simulate - so a twin's
 *   crank scatter sits above real within-revision scatter (1.45-2.10 %). noise.ts CRANK_NOISE has the detail.
 *   ⚠️ The +4.8 % soaked step lands on every soaked start, i.e. on exactly the rested-only headline set B3.3
 *   scores: a synthetic headline R25 reads about 4.8 % above R25_true (SoH about 4.6 % low) from the
 *   generator alone, where within one capture revision 733a shows only +0.8 to +1.5 %. `crankNoise`
 *   overrides the step (and the condition σ) per scenario so B4.8 can run 0.8-1.5 % as well;
 * - SoC: ΔSoC = η × I × dt / (3600 × capacity(T_batt)), η = the battery's charge efficiency when charging, 1
 *   when discharging.
 *
 * ASSUMPTIONS defined here (the others are in their own modules):
 * - Load polarisation: steady state 0.05 V × asinh(|I| / 0.3 A), in three first-order parts (50 % τ 12 s,
 *   40 % τ 60 s, 10 % τ 900 s). Shape read off 733a rest #73's 5.0 h wake (rows 18,012-18,192 s after the
 *   stop: a 0.5 A draw pulls the terminal 12-64 mV down over 60 s, and it recovers 24 mV in the first 10 s
 *   and most of the rest over two minutes).
 * - Charge acceptance while driving: I = clamp((V_alt − OCV_eq) / R_acc, 0, 60 A), R_acc = 0.018 Ω × (50 Ah /
 *   Ah) / (1 − SoC): about 10 A at 90 % and 2 A at 98 % on a 50 Ah battery at 14.4 V.
 * - A crank the board does not record (v_min under the 4.0 V gate, where it would brown out too; or v_rest
 *   above 13.0 V, which a hot restart on a full AGM battery reaches through its surface charge) still
 *   happens physically: its charge is taken, the drive runs, and no seq is used. The board's reboot is NOT
 *   simulated (ASSUMPTION); truth.unrecordedCranks lists every such crank so a consumer can count or exclude.
 * - The board's published SoC (samples.soc) is not simulated: it is null. No estimator rows, no OCV rows,
 *   no waveforms are generated; calibration is one read a day.
 * - REST_8H (stamped only for firmware 0.34.0+) follows firmware 0.34.0's rule (src/CrankRecord.h
 *   crank::EngineClock and crank::rest8h; B4.7 hand-off, taken by B4.8 review round 4) through
 *   FirmwareEngineClock below: engine evidence is a crank's end, a drive row above 13.2 V (ENGINE_RUNNING), an
 *   EngineRunning refusal's end, and ANY row with |I| >= 5 A (crank::kEngineEvidenceAmps; driving on 'smart-alt',
 *   the shutdown load after a stop); evidence closer than 120 s is one episode, and a crank triggered while
 *   the current episode is under 120 s old (key-on) is judged against the episode before it. The board's
 *   reference before any such evidence is the pre-roll start, which is an engine stop the board saw (the
 *   scenario begins after a 30-min drive, newRest below), so eng_ep is known. Not modelled (ASSUMPTIONS, each
 *   named in OPEN_WORK E4): the clock residual (soc::clockAllowanceS, seconds on a synced clock), reboots and
 *   NVS's 720 s restore lag, an unsynced clock, parked rows above 13.2 V (CarState's dwell is not modelled),
 *   and the board's per-pass evidence between logged rows (rows are 10 s apart at the fast cadence, so the
 *   generator's episode can end up to 10 s earlier than the board's). truth.cranks[].rest8hBoard holds it for
 *   every crank; the true time since the engine ran is truth.cranks[].hSinceEngine.
 * - The relaxation amplitude after a drive scales with the drive's charging overvoltage (relax.ts
 *   chargeAmpScale, B4.8): full on 13.5-14.4 V profiles, smaller on 'smart-alt' (12.8-13.0 V).
 * - cca_est is the board's own endpoint figure, (v_rest − 7.2 V) / r_int (firmware Sampler.cpp).
 * - Temperature limits are checked BEFORE generating (thermal.ts thermalPreflight); truth.thermalBounds
 *   holds the bounds the scenario was admitted under.
 * - C13 strata: truth.stratum is 'out-of-box' if the battery is, or the offset slope scale or relaxation
 *   tau scale is not 1.
 */
import { CFlag, CFLAG_CAPTURE_REV_SHIFT, CHARGING_VOLTS, Chemistry, measuredRInt, type CrankEvent } from '../../src/device/contract';
import { SOH_REPLACE_BELOW } from '../../src/domain/sohEstimation';
import * as codec from '../backtest/bbfxCodec';
import type {
  CrankCtx, Fixture, FixtureAnnotation, FixtureCalibration, FixtureCrank, FixtureCrankRow, FixtureHeader, FixtureSample,
} from '../backtest/types';
import { DQ_BITS } from '../backtest/types';
import {
  capacityAhAt, makeBattery, monthsToCondemn, ocvEqV, r25At, rTrueOhm, sohAt, type BatteryTruth,
  type BatteryRatings, type SynthBattery, CDR_KNOTS,
} from './battery';
import { applyFaults, boardCcaEst, captureRevOf, type FaultRecord, type FaultSpec, type WorkRow } from './faults';
import {
  CRANK_NOISE, LOG_CADENCE, OffsetProcess, drawOffset, logAmps, logTemp, logVolts, makeRng, type OffsetSpec, type OffsetTruth,
} from './noise';
import { chargeAmpScale, drawRelax, relaxV, type RelaxParams } from './relax';
import {
  BOARD_TEMP_LIMITS_C, OCTOBER_NORTH_TEXAS, TEMP_LIMITS_C, ThermalModel, thermalPreflight, type Climate, type SoakParams,
  type ThermalBounds, type ThermalTruth,
} from './thermal';
import {
  ADC_CLIP_A, crankGate, driveSchedule, loadAmps, profileOf, restLoads, STARTER_CLIP_A, starterCurrentA, starterLoad,
  type CrankGateReject, type Drive, type LoadEvent, type VehicleProfile, type VehicleProfileId,
} from './vehicle';

export const SYNTH_LABEL = 'synthetic, model-conditional' as const;
export const SYNTH_GENERATOR = 'bb-synth/1' as const;

/** 2026-09-29T05:00:00Z: the start of 733a's fixture period, so a twin lines up with the real pull. */
export const DEFAULT_START_S = 1790658000;
export const MONTH_S = 30.4375 * 86400;

/** ASSUMPTIONS, header. */
export const POLARISATION = Object.freeze({
  aV: 0.05, i0A: 0.3,
  parts: [{ frac: 0.5, tauS: 12 }, { frac: 0.4, tauS: 60 }, { frac: 0.1, tauS: 900 }] as const,
});
export const ACCEPTANCE = Object.freeze({ r0Ohm: 0.018, refAh: 50, maxA: 60 });
/** ASSUMPTION: alternator regulation noise on the logged running voltage. */
export const ALT_NOISE_V = 0.01;

/* ------------------------------------------------------------------ types */

export interface ScenarioOpts {
  battery: SynthBattery;
  vehicle: VehicleProfileId | VehicleProfile;
  climate: Climate;
  /** 1-62 days. */
  days: number;
  /** 0-12 drives on a driving day. */
  drivesPerDay: number;
  seed: number;
  startEpochS?: number;
  /** Default: unzeroed, the 733a fit. */
  offset?: OffsetSpec;
  /** True SoC at the start, default 0.92. */
  initialSoc?: number;
  thermal?: { batteryTauS?: number; soakScale?: number; hoodCoupling?: number };
  /** Plan 14.1 C13's out-of-box stratum doubles the relaxation time constants. Default 1. */
  relaxTauScale?: number;
  /** Firmware label for the timeline and the capture revision (plan 4.3). Default '0.31.2' (733a's). */
  firmware?: string;
  faults?: FaultSpec[];
  skipDayP?: number;
  hopP?: number;
  /** A car that never rests longer than this many hours (vehicle.ts ScheduleOpts.maxParkH, 7-48). */
  maxParkH?: number;
  /**
   * Overrides of noise.ts CRANK_NOISE for this scenario (header): the soaked step (0-0.10, default the plan's
   * 0.048) and the condition σ (0-0.05, default the tuned 0.0124). Recorded in truth.crankNoise.
   */
  crankNoise?: { soakedStep?: number; conditionSd?: number };
}

/** The fixture header as the generator writes it: identical to FixtureHeader except `source: 'synth'`. */
export type SynthHeader = Omit<FixtureHeader, 'source'> & { source: 'synth' };

/** What the app may see. It carries NO hidden truth. */
export type SynthFixture = Omit<Fixture, 'header'> & {
  header: SynthHeader;
  synthetic: { label: typeof SYNTH_LABEL; generator: typeof SYNTH_GENERATOR; seed: number; vehicle: VehicleProfileId; climate: string };
};

export interface RestTruth {
  stopS: number;
  /** The key-on of the next drive, or the scenario end. */
  endS: number;
  driveBeforeS: number;
  relax: RelaxParams;
  soak: SoakParams;
  loads: (LoadEvent & { absStartS: number })[];
  /** The noise-free terminal voltage at stop + 12 h (null when the rest is shorter), and what made it. */
  v12TrueV: number | null;
  ocvEq12V: number | null;
  soc12: number | null;
  tBatt12C: number | null;
}

export interface CrankTruth {
  seq: number;
  epochTrueS: number;
  iA: number;
  rTrueOhm: number;
  rMeasOhm: number;
  r25TrueOhm: number;
  tBattC: number;
  tBoardC: number;
  soc: number;
  hSinceEngine: number;
  /** The soaked step applied: the start event's (6 h or more since the engine ran, at its first crank). */
  soaked: boolean;
  /** The starter circuit's resistance for this crank (vehicle.ts starterLoad). */
  rLoadOhm: number;
  /** The physical current reached the ADC's full scale: the record carries 1,200 A and CURRENT_CLIPPED. */
  clipped: boolean;
  /**
   * What a 0.34.0+ board puts in REST_8H for this crank: firmware 0.34.0's rule (crank::EngineClock and
   * crank::rest8h) through FirmwareEngineClock - 8 h or more since the reference, the reference being the newest
   * engine evidence (a crank's end, a drive row above 13.2 V, an EngineRunning refusal's end, any row with
   * |I| >= 5 A), or the episode before it while the current one is a key-on under 120 s old. The pre-roll start
   * is an engine stop the board saw. NOT the ideal flag (module header lists what is not modelled).
   */
  rest8hBoard: boolean;
  repeatability: number;
  condition: number;
}

/** HIDDEN. For scoring code only. Sample arrays are aligned by index with fixture.samples. */
/** Plan 14.1 C13's strata, at scenario level (B4.8 reports out-of-box coverage separately). */
export interface ScenarioStratum {
  /** 'out-of-box' if ANY knob is outside the in-box population. */
  label: 'in-box' | 'out-of-box';
  battery: BatteryTruth['stratum'];
  offsetSlopeScale: number;
  relaxTauScale: number;
}

export interface ScenarioTruth {
  label: typeof SYNTH_LABEL;
  seed: number;
  stratum: ScenarioStratum;
  ratings: BatteryRatings;
  battery: BatteryTruth;
  /** The offset at the start. */
  offset: OffsetTruth;
  /** A zero taken mid-scenario (CALIBRATION_CHANGE), simulated physically, or null. */
  offsetZero: { atS: number; zeroTempC: number; itc: boolean; after: OffsetTruth } | null;
  thermal: ThermalTruth;
  /** The pre-flight upper bounds the scenario was admitted under (thermal.ts thermalPreflight). */
  thermalBounds: { ambientMaxC: number; ambientMinC: number; boardMaxC: number; batteryMaxC: number };
  vehicle: VehicleProfileId;
  climate: Climate;
  condemnSoh: number;
  sohTrueStart: number;
  sohTrueEnd: number;
  r25TrueOhmStart: number;
  /** Months from the scenario start to the condemn line, or null if it is never reached. */
  monthsToCondemn: number | null;
  samples: {
    /** False on rows a fault added (no truth). */
    generated: boolean[];
    soc: number[]; ocvEqV: number[]; vTrueV: number[]; ampsTrueA: number[]; offsetA: number[];
    tBattC: number[]; tBoardC: number[]; ambientC: number[];
  };
  rests: RestTruth[];
  /** The RECORDED cranks, aligned by index with fixture.cranks (before faults). iA is the physical current. */
  cranks: CrankTruth[];
  /**
   * Cranks that happened but left no record: the firmware's CrankGate.h refused them (vehicle.ts crankGate;
   * reason is its FIRST failing test). vRestV and vMinV are what the record would have carried. No seq.
   */
  unrecordedCranks: (Omit<CrankTruth, 'seq' | 'rest8hBoard'> & { vRestV: number; vMinV: number; reason: CrankGateReject })[];
  /** The crank noise this scenario used (CRANK_NOISE, or the scenario's override). */
  crankNoise: { repeatabilitySd: number; conditionSd: number; soakedStep: number; overridden: boolean };
  drives: Drive[];
  faults: FaultRecord[];
}

export interface Scenario { fixture: SynthFixture; truth: ScenarioTruth }

/** A synthetic fixture where a consumer's type asks for `Fixture`: same shape, runtime `source` stays 'synth'. */
export function asFixture(f: SynthFixture): Fixture {
  return f as unknown as Fixture;
}

/* ---------------------------------------------------------------- helpers */

const med = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/**
 * B4.8 (B2.3 hand-off 2): which board refusals are engine evidence for REST_8H. EngineRunning only: its v_rest is
 * above CrankGate.h kMaxCrankRestV 13.0 V, CarState's runningVolts, so the board read the engine as running (plan
 * 14.1 C16: REST_8H from max(last crank end, last ENGINE_RUNNING)). A no-starter or impossible-Vmin refusal is not
 * (the board browns out near 4.0 V; its reboot is not simulated). Exported so the rule has a test that can fail
 * (B4.8 review round 2): no generated schedule makes such a refusal the SOLE engine evidence before a start.
 */
export function refusalIsEngineEvidence(reason: CrankGateReject | null): boolean {
  return reason === 'engine-running';
}

/** firmware src/CrankRecord.h crank::kEngineEvidenceAmps (the app's restClass RESTART_AMPS): |I| at or above it is engine evidence. */
export const ENGINE_EVIDENCE_A = 5;
/** crank::kKeyOnS and crank::kJoinS, seconds. */
export const ENGINE_KEY_ON_S = 120;
export const ENGINE_JOIN_S = 120;

/**
 * Firmware 0.34.0's crank::EngineClock (src/CrankRecord.h), ported for the generator (B4.7 hand-off; B4.8 review
 * round 4). note() takes one piece of engine evidence at time `nowS`; refForCrankNow() is the reference a crank
 * triggered then is judged against: the previous episode's end while the current episode is YOUNG (it began
 * within ENGINE_KEY_ON_S and its newest evidence is within ENGINE_JOIN_S - the key-on, the start itself), else
 * the newest evidence. 0 is unknown. The clock is taken as synced with a zero residual (module header).
 */
export class FirmwareEngineClock {
  lastActive: number;
  prevEnd: number;
  lastActiveRaw = 0;
  episodeStartRaw = 0;
  /** `knownS`: an engine stop the board saw (the pre-roll start), or 0 for unknown. */
  constructor(knownS: number) { this.lastActive = knownS; this.prevEnd = knownS; }
  note(nowS: number): void {
    if (this.lastActiveRaw === 0 || nowS > this.lastActiveRaw + ENGINE_JOIN_S) { this.prevEnd = this.lastActive; this.episodeStartRaw = nowS; }
    this.lastActiveRaw = nowS;
    if (nowS > this.lastActive) this.lastActive = nowS;
  }
  refForCrankNow(nowS: number): number {
    const young = this.lastActiveRaw !== 0 && nowS <= this.lastActiveRaw + ENGINE_JOIN_S && nowS <= this.episodeStartRaw + ENGINE_KEY_ON_S;
    return young ? this.prevEnd : this.lastActive;
  }
}

/** crank::rest8h with a synced clock and a zero residual: both epochs known and 8 h or more between them. */
export function rest8hFirmware(crankS: number, refS: number): boolean {
  return refS > 0 && crankS > refS && crankS - refS >= 8 * 3600;
}

/* ------------------------------------------------------------------ make */

export function makeScenario(o: ScenarioOpts): Scenario {
  if (!Number.isInteger(o.days) || o.days < 1 || o.days > 62) throw new RangeError(`days ${o.days} outside 1..62`);
  if (!Number.isInteger(o.drivesPerDay) || o.drivesPerDay < 0 || o.drivesPerDay > 12) throw new RangeError(`drivesPerDay ${o.drivesPerDay} outside 0..12`);
  if (!Number.isInteger(o.seed)) throw new RangeError(`seed ${o.seed} is not an integer`);
  const start = o.startEpochS ?? DEFAULT_START_S;
  if (!Number.isInteger(start) || start < codec.MIN_TRUE_EPOCH_S) throw new RangeError(`startEpochS ${start} is not a true-clock time`);
  const initialSoc = o.initialSoc ?? 0.92;
  if (!(initialSoc >= 0.05 && initialSoc <= 1)) throw new RangeError(`initialSoc ${initialSoc} outside 0.05..1`);
  const relaxTauScale = o.relaxTauScale ?? 1;
  if (!(relaxTauScale > 0 && relaxTauScale <= 4)) throw new RangeError(`relaxTauScale ${relaxTauScale} outside (0, 4]`);
  const firmware = o.firmware ?? '0.31.2';
  const b = o.battery;
  const p = profileOf(o.vehicle);
  const end = start + o.days * 86400;

  const rng = makeRng(o.seed);
  const rSched = rng.fork('schedule');
  const rTherm = rng.fork('thermal');
  const rOff = rng.fork('offset');
  const rNoise = rng.fork('noise');
  const rRest = rng.fork('rest');
  const rCrank = rng.fork('crank');
  const rDrive = rng.fork('drive');
  const rFault = rng.fork('faults');

  const cn = o.crankNoise ?? {};
  if (cn.soakedStep != null && !(cn.soakedStep >= 0 && cn.soakedStep <= 0.10)) throw new RangeError(`crankNoise.soakedStep ${cn.soakedStep} outside 0..0.10`);
  if (cn.conditionSd != null && !(cn.conditionSd >= 0 && cn.conditionSd <= 0.05)) throw new RangeError(`crankNoise.conditionSd ${cn.conditionSd} outside 0..0.05`);
  const crankNoise = {
    repeatabilitySd: CRANK_NOISE.repeatabilitySd, conditionSd: cn.conditionSd ?? CRANK_NOISE.conditionSd,
    soakedStep: cn.soakedStep ?? CRANK_NOISE.soakedStep, overridden: cn.soakedStep != null || cn.conditionSd != null,
  };

  const PRE_S = 6 * 3600;
  const drives = driveSchedule(p, rSched, {
    startEpochS: start, days: o.days, drivesPerDay: o.drivesPerDay, tzOffsetH: o.climate.tzOffsetH,
    skipDayP: o.skipDayP, hopP: o.hopP, maxParkH: o.maxParkH, restRefS: start - PRE_S,
  });
  // The drives the loop below will run: a drive whose key-on falls before the previous drive's end is skipped.
  const ranDrives: Drive[] = [];
  {
    let prevEnd = start - PRE_S;
    for (const d of drives) {
      if (d.startS - d.keyOnS < prevEnd) continue;
      ranDrives.push(d);
      prevEnd = d.endS;
    }
  }
  /* ---- thermal pre-flight: refuse BEFORE generating, never mid-run (plan B2.3 refusal) ---- */
  const bounds: ThermalBounds = thermalPreflight(o.climate, rng.fork('thermal'), o.days + 1, o.thermal ?? {}, {
    t0: start - PRE_S, endS: end, firstDriveS: 30 * 60, drives: ranDrives,
  });
  const lim = TEMP_LIMITS_C;
  if (bounds.ambientMaxC > lim.hi || bounds.ambientMinC < lim.lo) {
    throw new RangeError(`ambient temperature reaches ${(bounds.ambientMaxC > lim.hi ? bounds.ambientMaxC : bounds.ambientMinC).toFixed(2)} °C (worst case) outside ${lim.lo}..${lim.hi} °C: refused before generating (plan B2.3)`);
  }
  if (bounds.boardMaxC > BOARD_TEMP_LIMITS_C.hi) {
    throw new RangeError(`board temperature reaches ${bounds.boardMaxC.toFixed(2)} °C (worst case) outside ${BOARD_TEMP_LIMITS_C.lo}..${BOARD_TEMP_LIMITS_C.hi} °C: refused before generating (plan B2.3, thermal.ts)`);
  }
  if (!(bounds.hoodCouplingCap >= 0)) {
    throw new RangeError(`battery temperature would pass ${lim.hi} °C on ambient alone (outside ${lim.lo}..${lim.hi} °C): refused before generating (plan B2.3)`);
  }
  const thermal = new ThermalModel(o.climate, rTherm, start - PRE_S, o.days + 1, { ...(o.thermal ?? {}), hoodCouplingCap: bounds.hoodCouplingCap });
  const offsetTruth = drawOffset(o.offset ?? { kind: 'unzeroed', fit: '733a' }, rOff);
  const offset = new OffsetProcess(offsetTruth, rOff.fork('process'));
  /* ---- a zero taken mid-scenario (CALIBRATION_CHANGE) is simulated, not painted on ---- */
  const zeros = (o.faults ?? []).filter((f): f is Extract<FaultSpec, { kind: 'CALIBRATION_CHANGE' }> => f.kind === 'CALIBRATION_CHANGE');
  if (zeros.length > 1) throw new RangeError('at most one CALIBRATION_CHANGE per scenario (re-zeroing is not simulated)');
  const zeroSpec = zeros[0] ?? null;
  if (zeroSpec) {
    if (offsetTruth.kind !== 'unzeroed') throw new RangeError('CALIBRATION_CHANGE needs an unzeroed scenario offset (re-zeroing is not simulated)');
    if (!(zeroSpec.atS > start && zeroSpec.atS < end)) throw new RangeError(`CALIBRATION_CHANGE at ${zeroSpec.atS} is outside the scenario period`);
  }
  let offsetZero: ScenarioTruth['offsetZero'] = null;

  /* ---- state ---- */
  let t = start - PRE_S;
  let soc = initialSoc;
  let env = thermal.advance(t, 0, 'parked');
  let slowOffset = offset.step(0, env.boardC);
  const eta = [0, 0, 0];
  let mode: 'parked' | 'driving' = 'parked';
  let keyOnA = 0;
  let altV = 0;

  const rests: RestTruth[] = [];
  // The surface charge a drive leaves follows its charging overvoltage (relax.ts chargeAmpScale, B4.8 / B2.3
  // hand-off 3): altV is the drive's running voltage, OCV_eq the battery's at the stop. The pre-roll rest's
  // assumed drive runs at the profile's mid voltage. No draw, so no stream shifts.
  const newRest = (stopS: number, driveS: number, runV: number): RestTruth => {
    const soak = thermal.stop(stopS, driveS);
    const relax = drawRelax(rRest, b.ratings.chem, driveS, relaxTauScale, chargeAmpScale(runV, ocvEqV(b, soc, env.tBattC)));
    const loads = restLoads(p, rRest).map((l) => ({ ...l, absStartS: stopS + l.startS }));
    const r: RestTruth = { stopS, endS: end, driveBeforeS: driveS, relax, soak, loads, v12TrueV: null, ocvEq12V: null, soc12: null, tBatt12C: null };
    rests.push(r);
    return r;
  };
  let rest = newRest(t, 30 * 60, (p.altV[0] + p.altV[1]) / 2);
  let quietSince = t;
  let lastEngineEndS = t;
  /** Firmware 0.34.0's engine evidence (FirmwareEngineClock); the pre-roll start is a stop the board saw. */
  const engineClock = new FirmwareEngineClock(t);

  const months = (x: number) => Math.max(0, (x - start) / MONTH_S);
  const loadDraw = (x: number) => rest.loads.reduce((s, l) => s + loadAmps(l, x - l.absStartS), 0);
  const parkedCurrent = (x: number) => -(p.baseDrawA + loadDraw(x) + keyOnA);
  const etaSum = () => eta[0] + eta[1] + eta[2];
  const parkedV = (x: number, iA: number) =>
    ocvEqV(b, soc, env.tBattC) + relaxV(rest.relax, x - rest.stopS) - etaSum() + iA * rTrueOhm(b, env.tBattC, soc, months(x));
  const chargeCurrent = () => {
    const rAcc = (ACCEPTANCE.r0Ohm * (ACCEPTANCE.refAh / b.ratings.ah)) / Math.max(0.005, 1 - soc);
    return Math.max(0, Math.min(ACCEPTANCE.maxA, (altV - ocvEqV(b, soc, env.tBattC)) / rAcc));
  };

  /** Physics from t to `next` with the current `iA` held over the step. */
  const advance = (next: number, iA: number) => {
    const dt = next - t;
    if (dt <= 0) return;
    const cap = capacityAhAt(b, env.tBattC);
    const gain = iA > 0 ? b.truth.etaChargeTrue : 1;
    soc = Math.max(0, Math.min(1, soc + (gain * iA * dt) / (3600 * cap)));
    if (mode === 'parked') {
      const target = iA < 0 ? POLARISATION.aV * Math.asinh(-iA / POLARISATION.i0A) : 0;
      POLARISATION.parts.forEach((part, k) => { eta[k] += (part.frac * target - eta[k]) * (1 - Math.exp(-dt / part.tauS)); });
    }
    env = thermal.advance(next, dt, mode);
    slowOffset = offset.step(dt, env.boardC);
    if (zeroSpec && offsetZero == null && t < zeroSpec.atS && next >= zeroSpec.atS) {
      const after = offset.zero(env.boardC, !!zeroSpec.itc);
      offsetZero = { atS: next, zeroTempC: env.boardC, itc: !!zeroSpec.itc, after };
      slowOffset = offset.step(0, env.boardC);
    }
    // The 12-hour truth of the current rest, when this step crosses it.
    const at12 = rest.stopS + 12 * 3600;
    if (mode === 'parked' && rest.v12TrueV == null && t < at12 && next >= at12) {
      const i12 = parkedCurrent(at12);
      rest.ocvEq12V = ocvEqV(b, soc, env.tBattC);
      rest.v12TrueV = rest.ocvEq12V + relaxV(rest.relax, 12 * 3600) - etaSum() + i12 * rTrueOhm(b, env.tBattC, soc, months(at12));
      rest.soc12 = soc;
      rest.tBatt12C = env.tBattC;
    }
    t = next;
  };

  /* ---- rows ---- */
  const rows: WorkRow[] = [];
  const tr: ScenarioTruth['samples'] & { t: number[] } = {
    t: [], generated: [], soc: [], ocvEqV: [], vTrueV: [], ampsTrueA: [], offsetA: [], tBattC: [], tBoardC: [], ambientC: [],
  };
  const emit = (vTrue: number, vLogged: number, iTrue: number) => {
    // |I| >= 5 A is engine evidence (crank::kEngineEvidenceAmps). Before the period no row is logged, so the board's
    // reading there is taken without the white noise (drawing it would move every later random number).
    if (t < start) { if (Math.abs(iTrue + slowOffset) >= ENGINE_EVIDENCE_A) engineClock.note(t); return; }
    const ti = tr.t.length;
    const T = logTemp(env.boardC);
    const ampsLogged = logAmps(iTrue + slowOffset + offset.white());
    if (Number.isFinite(ampsLogged) && Math.abs(ampsLogged) >= ENGINE_EVIDENCE_A) engineClock.note(t);
    rows.push({
      epoch_s: t, board_epoch_s: t, volts: vLogged, amps: ampsLogged,
      temp_c: T, temp_raw: T, soc: null, dq: 0, ti,
    });
    tr.t.push(t); tr.generated.push(true); tr.soc.push(soc); tr.ocvEqV.push(ocvEqV(b, soc, env.tBattC));
    tr.vTrueV.push(vTrue); tr.ampsTrueA.push(iTrue); tr.offsetA.push(slowOffset);
    tr.tBattC.push(env.tBattC); tr.tBoardC.push(env.boardC); tr.ambientC.push(env.ambientC);
  };
  const emitParked = () => {
    const i = parkedCurrent(t);
    const v = parkedV(t, i);
    emit(v, logVolts(v, rNoise), i);
  };

  const park = (until: number) => {
    while (t < until) {
      const iNow = parkedCurrent(t);
      const inLoad = rest.loads.some((l) => t >= l.absStartS && t < l.absStartS + l.durS) || keyOnA > 0;
      const fast = inLoad || t - quietSince < LOG_CADENCE.fastWindowS;
      let next = t + (fast ? LOG_CADENCE.fastS : LOG_CADENCE.slowS);
      for (const l of rest.loads) if (l.absStartS > t && l.absStartS < next) next = l.absStartS;
      if (next > until) next = until;
      const prev = t;
      advance(next, iNow);
      for (const l of rest.loads) {
        const e = l.absStartS + l.durS;
        if (e > prev && e <= t) quietSince = Math.max(quietSince, e);
      }
      if (t < until) emitParked();
    }
  };

  const cranks: FixtureCrank[] = [];
  const crankTruth: CrankTruth[] = [];
  const unrecorded: ScenarioTruth['unrecordedCranks'] = [];
  let lastCrankS = -Infinity;
  let condition = 0;
  let eventSoaked = false;
  let seq = 0;

  emitParked();
  for (const d of drives) {
    const keyOnStart = d.startS - d.keyOnS;
    if (keyOnStart < t) continue;
    park(keyOnStart);
    rest.endS = keyOnStart;
    keyOnA = d.keyOnA;
    emitParked();
    park(d.startS);

    /* ---- the crank ---- */
    const iPre = parkedCurrent(t);
    const vRestTrue = parkedV(t, iPre);
    const hSince = (d.startS - lastEngineEndS) / 3600;
    // The condition term and the soaked step belong to the START EVENT: a back-to-back restart (20 min or
    // less after the previous crank) keeps both. On 733a the one pair whose first crank was soaked (#45,
    // 16.3 h) differed by 1.25 %, not by the 4.8 % step.
    const newEvent = d.startS - lastCrankS > 1200;
    if (newEvent) {
      condition = rCrank.normal(0, crankNoise.conditionSd);
      eventSoaked = d.startS - lastEngineEndS >= CRANK_NOISE.soakedAfterS;
    }
    const soaked = eventSoaked;
    const repeat = rCrank.normal(0, CRANK_NOISE.repeatabilitySd);
    const rTrue = rTrueOhm(b, env.tBattC, soc, months(t));
    const rMeas = rTrue * (1 + repeat) * (1 + condition) * (soaked ? 1 + crankNoise.soakedStep : 1);
    const vRest = Math.round(vRestTrue * 1e6) / 1e6;
    // The starter is a load (vehicle.ts header): the current falls as the battery's resistance rises.
    const { rLoadOhm } = starterLoad(p, rCrank);
    const iA = starterCurrentA(rLoadOhm, vRest, rMeas);
    const clipped = iA >= ADC_CLIP_A;
    // What the board logs: the current, or its full scale when the ADC clipped.
    const iLogged = clipped ? STARTER_CLIP_A : Math.round(iA * 10) / 10;
    // v_min is the battery's terminal at the PHYSICAL current. Unclipped, it is computed from the stored
    // current so the record is self-consistent to the rounding.
    const vMin = Math.round((vRest - (clipped ? iA : iLogged) * rMeas) * 1e6) / 1e6;
    const tBoard = logTemp(env.boardC);
    const durMs = Math.round(rCrank.uniform(900, 1300));
    const tVmin = Math.round(rCrank.uniform(-6, 10));
    const tRecover = Math.round(rCrank.uniform(450, 650));
    const vMaxUp = rCrank.uniform(0.2, 0.4);
    const iMaxA = rCrank.uniform(40, 80);
    // The crank's charge: about one second at the physical current, recorded or not.
    const takeCharge = () => { soc = Math.max(0, soc - (iA * durMs) / 1000 / (3600 * capacityAhAt(b, env.tBattC))); };
    const reject = crankGate(-iLogged, vRest, vMin);
    if (reject != null) {
      // Firmware CrankGate.h refuses it (EngineRunning or ImpossibleVmin): no record, no seq, no crank-end evidence.
      unrecorded.push({
        epochTrueS: d.startS, iA, rTrueOhm: rTrue, rMeasOhm: rMeas, r25TrueOhm: r25At(b, months(t)), tBattC: env.tBattC,
        tBoardC: env.boardC, soc, hSinceEngine: hSince, soaked, rLoadOhm, clipped, repeatability: repeat, condition,
        vRestV: vRest, vMinV: vMin, reason: reject,
      });
      lastCrankS = d.startS;
      // B4.8 (B2.3 hand-off 2): an EngineRunning refusal is engine evidence for the board's REST_8H. Its v_rest
      // is above CrankGate.h kMaxCrankRestV 13.0 V, which is CarState's runningVolts: the board read the engine
      // as running there (plan 14.1 C16: REST_8H from max(last crank end, last ENGINE_RUNNING)). An
      // ImpossibleVmin refusal is not: the board browns out near 4.0 V (its reboot is not simulated).
      if (refusalIsEngineEvidence(reject)) engineClock.note(d.startS + durMs / 1000);
      takeCharge();
      keyOnA = 0;
    } else {
      seq += 1;
      const rev = captureRevOf(firmware);
      const rest8hBoard = rest8hFirmware(d.startS, engineClock.refForCrankNow(d.startS));
      let flags = CFlag.TEMP_VALID | (clipped ? CFlag.CURRENT_CLIPPED : 0);
      if (rev != null && rev >= 4) {
        flags |= rev << CFLAG_CAPTURE_REV_SHIFT;
        if (rest8hBoard) flags |= CFlag.REST_8H;
      }
      const row: FixtureCrankRow = {
        seq, battery_id: `synth-battery-${o.seed}`, epoch_s: d.startS, uptime_ms: Math.round((d.startS - (start - PRE_S)) * 1000),
        v_rest: vRest, v_min: vMin, i_peak: -iLogged, duration_ms: durMs,
        // The board's arithmetic: dV over the LOGGED current. A clipped record OVERSTATES R: the logged current is a
        // lower bound (the firmware Sampler.cpp comment saying "understates" is the one plan B4.7 rewrites).
        r_int: Math.round(((vRest - vMin) / iLogged) * 1e6) / 1e6, cca_est: 0, temp_c: tBoard,
        sample_count: Math.round((durMs + 250) / 0.256), flags, bucket_ms: 0.256, pre_points: 976,
        v_max: Math.round((vRest + vMaxUp) * 1e6) / 1e6, i_max: Math.round(iMaxA * 10) / 10,
        i_at_vmin: -iLogged, t_vmin_ms: tVmin, t_ipeak_ms: tVmin, t_recover_ms: tRecover, t_catch_ms: tRecover + 5,
      };
      // The board's own endpoint estimate (firmware Sampler.cpp): (v_rest − 7.2) / r_int.
      row.cca_est = boardCcaEst(row.v_rest, row.r_int);
      const ev: CrankEvent = {
        seq: row.seq, uptimeMs: row.uptime_ms, epochS: row.epoch_s, vRest: row.v_rest, vMin: row.v_min,
        iPeak: row.i_peak, durationMs: row.duration_ms, rInt: measuredRInt(row.r_int), ccaEst: row.cca_est ?? 0,
        tempC: row.temp_c, sampleCount: row.sample_count, flags: row.flags, bucketMs: row.bucket_ms, prePoints: row.pre_points ?? 0,
        vMax: row.v_max, iMax: row.i_max, iAtVmin: row.i_at_vmin, tVminMs: row.t_vmin_ms, tIpeakMs: row.t_ipeak_ms,
        tRecoverMs: row.t_recover_ms, tCatchMs: row.t_catch_ms,
      };
      const ctx: CrankCtx = {
        epochTrueS: d.startS, firmware, captureRev: rev, tempFrozen: false, railFault: false, groundTest: false,
        hSinceEngine: null, preQuietV: null, soaked: null, rested8h: null, pairId: null,
      };
      cranks.push({ ...ev, batteryId: row.battery_id, ctx, row });
      crankTruth.push({
        seq, epochTrueS: d.startS, iA: clipped ? iA : iLogged, rTrueOhm: rTrue, rMeasOhm: rMeas,
        r25TrueOhm: r25At(b, months(t)), tBattC: env.tBattC, tBoardC: env.boardC, soc, hSinceEngine: hSince, soaked,
        rLoadOhm, clipped, rest8hBoard, repeatability: repeat, condition,
      });
      lastCrankS = d.startS;
      engineClock.note(d.startS + durMs / 1000);
      takeCharge();
      keyOnA = 0;
    }

    /* ---- the drive ---- */
    mode = 'driving';
    altV = rDrive.uniform(p.altV[0], p.altV[1]);
    for (let e = 0; e < 3; e++) eta[e] = 0;
    while (t + LOG_CADENCE.fastS < d.endS) {
      const i = chargeCurrent();
      advance(t + LOG_CADENCE.fastS, i);
      const v = altV + rDrive.normal(0, ALT_NOISE_V);
      const vLogged = Math.round(v * 1000) / 1000;
      emit(altV, vLogged, chargeCurrent());
      if (vLogged > CHARGING_VOLTS) engineClock.note(t);
    }
    advance(d.endS, chargeCurrent());
    lastEngineEndS = d.endS;

    /* ---- the stop ---- */
    mode = 'parked';
    rest = newRest(d.endS, d.endS - d.startS, altV);
    quietSince = d.endS;
    emitParked();
  }
  park(end);
  rest.endS = end;

  /* ---- calibration: one read a day, 12 h into each day of the period (phone clock = true clock here) ---- */
  const calibration: FixtureCalibration[] = [];
  const zeroDone = offsetZero as ScenarioTruth['offsetZero'];
  for (let k = 0; k < o.days; k++) {
    const at = Math.round(start + k * 86400 + 12 * 3600);
    // A zero taken mid-scenario shows from the first read at or after it, with the board temperature it was
    // taken at (as the board logs temperatures).
    const midZero = zeroDone != null && at >= zeroSpec!.atS;
    const zeroed = offsetTruth.kind === 'zeroed' || midZero;
    const zt = midZero ? logTemp(zeroDone!.zeroTempC) : offsetTruth.kind === 'zeroed' ? offsetTruth.zeroTempC : null;
    calibration.push({
      read_at: at, calibrated_at: null, volts_calibrated: false, zeroed,
      zero_temp_c: zeroed ? zt : null, shunt_micro_ohm: 100, v_gain_ppm: 0, v_offset_uv: 0,
      zero_counts: zeroed ? 0 : null, crc_proven: null, crc_enforced: null, crc_bad: null, reinits: null, firmware,
    });
  }

  /* ---- faults ---- */
  const annotations: FixtureAnnotation[] = [];
  const firmwareTimeline: FixtureHeader['firmware_timeline'] = [{ from_s: start, to_s: null, version: firmware }];
  const work = {
    rows, cranks, calibration, annotations, firmwareTimeline,
    rest8hBoard: new Map(crankTruth.map((c) => [c.seq, c.rest8hBoard] as const)),
  };
  const faults = applyFaults(work, o.faults ?? [], rFault);
  const finalRows = work.rows;

  /* ---- crank context, from the kept rows as B1.1 computes it ---- */
  const kept = finalRows.filter((r) => (r.dq & codec.NOT_KEPT) === 0 && r.volts != null && r.volts >= 6);
  const keptT = kept.map((r) => r.epoch_s);
  const lb = (x: number) => { let lo = 0, hi = keptT.length; while (lo < hi) { const m = (lo + hi) >> 1; if (keptT[m] < x) lo = m + 1; else hi = m; } return lo; };
  const ub = (x: number) => { let lo = 0, hi = keptT.length; while (lo < hi) { const m = (lo + hi) >> 1; if (keptT[m] <= x) lo = m + 1; else hi = m; } return lo; };
  const sortedCranks = [...cranks].sort((x, y) => x.ctx.epochTrueS - y.ctx.epochTrueS || x.seq - y.seq);
  for (const c of cranks) {
    const tc = c.ctx.epochTrueS;
    const win = kept.slice(lb(tc - 30 * 3600), ub(tc - 120));
    const eng = win.filter((r) => (r.volts as number) >= CHARGING_VOLTS);
    const h = eng.length ? Math.round(((tc - eng[eng.length - 1].epoch_s) / 3600) * 1e4) / 1e4 : null;
    c.ctx.hSinceEngine = h;
    const covered = win.length > 0 && win[0].epoch_s - (tc - 30 * 3600) <= 1200 && (tc - 120) - win[win.length - 1].epoch_s <= 1200
      && win.every((r, k) => k === 0 || r.epoch_s - win[k - 1].epoch_s <= 1200);
    if (h != null) {
      const tail = kept.slice(lb(eng[eng.length - 1].epoch_s), ub(tc - 120));
      const ends = tail.map((r) => r.epoch_s).concat([tc - 120]);
      const holes: number[] = [];
      for (let k = 1; k < ends.length; k++) if (ends[k] - ends[k - 1] > 1200) holes.push(k);
      const sureH = !holes.length ? h : holes[holes.length - 1] < tail.length ? (tc - tail[holes[holes.length - 1]].epoch_s) / 3600 : 0;
      c.ctx.soaked = h < 6 ? false : sureH >= 6 ? true : null;
      c.ctx.rested8h = h < 8 ? false : sureH >= 8 ? true : null;
    } else if (covered) {
      c.ctx.soaked = true;
      c.ctx.rested8h = true;
    } else {
      c.ctx.soaked = null;
      c.ctx.rested8h = null;
    }
    const qv = kept.slice(lb(tc - 660), ub(tc - 60))
      .filter((r) => (r.volts as number) < CHARGING_VOLTS && (r.amps == null || Math.abs(r.amps) < 0.5)).map((r) => r.volts as number);
    c.ctx.preQuietV = qv.length ? Math.round(med(qv) * 1e4) / 1e4 : null;
    const k = sortedCranks.indexOf(c);
    let j = k;
    while (j > 0 && sortedCranks[j].ctx.epochTrueS - sortedCranks[j - 1].ctx.epochTrueS <= 1200) j--;
    const inGroup = (k > 0 && tc - sortedCranks[k - 1].ctx.epochTrueS <= 1200)
      || (k + 1 < sortedCranks.length && sortedCranks[k + 1].ctx.epochTrueS - tc <= 1200);
    c.ctx.pairId = inGroup ? sortedCranks[j].seq : null;
  }

  /* ---- assemble ---- */
  const samples: FixtureSample[] = finalRows.map((r) => ({
    epoch_s: r.epoch_s, board_epoch_s: r.board_epoch_s, volts: r.volts, amps: r.amps,
    temp_c: (r.dq & codec.TEMP_NOT_MEASURED) !== 0 ? null : r.temp_c, temp_raw: r.temp_raw, soc: r.soc, dq: r.dq,
  }));
  const NaNs = () => finalRows.map(() => NaN);
  const truthSamples: ScenarioTruth['samples'] = {
    generated: finalRows.map((r) => r.ti >= 0), soc: NaNs(), ocvEqV: NaNs(), vTrueV: NaNs(), ampsTrueA: NaNs(),
    offsetA: NaNs(), tBattC: NaNs(), tBoardC: NaNs(), ambientC: NaNs(),
  };
  finalRows.forEach((r, k) => {
    if (r.ti < 0) return;
    truthSamples.soc[k] = tr.soc[r.ti]; truthSamples.ocvEqV[k] = tr.ocvEqV[r.ti]; truthSamples.vTrueV[k] = tr.vTrueV[r.ti];
    truthSamples.ampsTrueA[k] = tr.ampsTrueA[r.ti]; truthSamples.offsetA[k] = tr.offsetA[r.ti];
    truthSamples.tBattC[k] = tr.tBattC[r.ti]; truthSamples.tBoardC[k] = tr.tBoardC[r.ti]; truthSamples.ambientC[k] = tr.ambientC[r.ti];
  });

  const dqCounts = Object.fromEntries(Object.entries(DQ_BITS).map(([k, bit]) => [k, samples.filter((s) => (s.dq & bit) !== 0).length])) as FixtureHeader['dq_counts'];
  const body = { samples, cranks, waveforms: [], estimator: [], calibration, ocvReadings: [], annotations };
  const vehicleId = p.id;
  const header: SynthHeader = {
    format: 'bbfx/1',
    device: `synth-${vehicleId}-${o.seed >>> 0}`,
    battery: { id: `synth-battery-${o.seed}`, chemistry: b.ratings.chem, rated_cca: b.ratings.cca, rated_ah: b.ratings.ah, installed_at: null },
    vehicle: { make_model_year: p.label },
    period: { from_s: start, to_s: end },
    source: 'synth',
    pulled_at: new Date(end * 1000).toISOString(),
    pulled_at_by_section: null,
    row_counts: {
      samples: samples.length, samples_kept: samples.filter((s) => (s.dq & codec.NOT_KEPT) === 0).length,
      cranks: cranks.length, waveforms: 0, estimator: 0, calibration: calibration.length, ocvReadings: 0, annotations: annotations.length,
    },
    dq_counts: dqCounts,
    firmware_timeline: firmwareTimeline,
    units: {
      synthetic: `${SYNTH_LABEL}: generated by ${SYNTH_GENERATOR} (plan B2.3). Not a measurement of any battery.`,
      samples: 'epoch_s TRUE clock (s); volts 1 mV; amps 0.1 A (true current plus the board offset); temp_c 1/16 °C board temperature; soc null (the board counter is not simulated); dq plan 4.2 bits',
      clocks: 'samples, crank ctx.epochTrueS: the TRUE clock; crank row.epoch_s: the BOARD clock (differs only under CLOCK_SHIFTED); calibration read_at: the true clock',
      annotations: 'from_s inclusive, to_s exclusive, null = open; TRUE clock except CLOCK_SHIFTED (BOARD clock)',
    },
    sha256_rows: codec.sha256(JSON.stringify(body)),
  };
  const fixture: SynthFixture = {
    name: `synth:${vehicleId}:${o.seed >>> 0}`,
    header,
    ...body,
    synthetic: { label: SYNTH_LABEL, generator: SYNTH_GENERATOR, seed: o.seed, vehicle: vehicleId, climate: o.climate.label },
  };

  const slopeScale = offsetTruth.slopeScale;
  const stratum: ScenarioStratum = {
    label: b.truth.stratum === 'out-of-box' || slopeScale !== 1 || relaxTauScale !== 1 ? 'out-of-box' : 'in-box',
    battery: b.truth.stratum, offsetSlopeScale: slopeScale, relaxTauScale,
  };
  const truth: ScenarioTruth = {
    label: SYNTH_LABEL, seed: o.seed, stratum, ratings: { ...b.ratings }, battery: { ...b.truth }, offset: offsetTruth,
    offsetZero: zeroDone,
    thermalBounds: {
      ambientMaxC: bounds.ambientMaxC, ambientMinC: bounds.ambientMinC, boardMaxC: bounds.boardMaxC,
      batteryMaxC: bounds.batteryMaxC(thermal.truth.hoodCoupling),
    },
    thermal: thermal.truth, vehicle: vehicleId, climate: o.climate, condemnSoh: SOH_REPLACE_BELOW,
    sohTrueStart: sohAt(b, 0), sohTrueEnd: sohAt(b, months(end)), r25TrueOhmStart: r25At(b, 0),
    monthsToCondemn: monthsToCondemn(b, SOH_REPLACE_BELOW, 0),
    samples: truthSamples, rests: rests.filter((r) => r.endS > start), cranks: crankTruth, unrecordedCranks: unrecorded,
    crankNoise, drives, faults,
  };
  return { fixture, truth };
}

/* --------------------------------------------------------------- the twin */

/**
 * The synthetic 733a twin's settings (plan B2.3 Validation): 640 CCA / 50 Ah / flooded / camry / October
 * north Texas. Each truth below is a CHOICE for this scenario, not a measurement:
 * - derate 0.42 and SoH 0.67: the app's own derate and about the app's 733a headline (64.8-66.6 %), so the
 *   synthetic R25 sits where 733a's measured R25 does (5.3 mΩ, CDR at 25 °C);
 * - curve 'cdr', capacity factor 1.0, charge efficiency 0.90;
 * - K = 0, NOT decision D1's 1.3 mV/°C: the relaxation shapes (relax.ts) are 733a's own nights and already
 *   carry 733a's overnight temperature effect; a twin that added K × ΔT on top would count it twice (with
 *   1.3 the pooled twin's 8 h slide is 22 % over 733a's, outside the plan's ± 20 %; with 0 it is 14 % over);
 * - battery lag 4 h (the middle of plan B2.3's 2-8 h) and hood coupling 0 (plan B2.3's literal model,
 *   thermal.ts);
 * - offset unzeroed from the 733a fit (733a was never zeroed);
 * - 21 days, 4 drives a day, firmware 0.31.2 (733a's).
 */
export const TWIN_733A = Object.freeze({
  cca: 640, ah: 50, derateTrue: 0.42, sohTrue: 0.67, curveVariant: 'cdr' as const, kTrue: 0, capFactorTrue: 1.0,
  etaChargeTrue: 0.90, rSocGain: 0.3, batteryTauS: 4 * 3600, hoodCoupling: 0, days: 21, drivesPerDay: 4,
});

/**
 * The 733a twin for one seed: TWIN_733A's battery in the 'camry' profile in OCTOBER_NORTH_TEXAS, 21 days
 * from `startEpochS` (default DEFAULT_START_S). Synthetic, model-conditional.
 */
export function makeTwin733a(seed: number, extra: Partial<Pick<ScenarioOpts, 'startEpochS' | 'faults' | 'offset' | 'days'>> = {}): Scenario {
  const T = TWIN_733A;
  const battery = makeBattery({
    cca: T.cca, ah: T.ah, chem: Chemistry.Flooded, seed, derateTrue: T.derateTrue, sohTrue: T.sohTrue,
    curveVariant: T.curveVariant, kTrue: T.kTrue, capFactorTrue: T.capFactorTrue, etaChargeTrue: T.etaChargeTrue,
    rSocGain: T.rSocGain,
  });
  return makeScenario({
    battery, vehicle: 'camry', climate: OCTOBER_NORTH_TEXAS, days: extra.days ?? T.days, drivesPerDay: T.drivesPerDay, seed,
    thermal: { batteryTauS: T.batteryTauS, hoodCoupling: T.hoodCoupling },
    startEpochS: extra.startEpochS, faults: extra.faults, offset: extra.offset,
  });
}

/** Re-exported so tests can name the CDR knots the 'cdr' variant uses. */
export { CDR_KNOTS };
