/**
 * Post-drive voltage relaxation for the synthetic generator (plan B2.3, PRE-10).
 *
 *   V(t) = OCV_eq(SoC(t), T_batt(t)) + s × R(t / k)
 *
 * t is the time since the engine stopped, s the amplitude scale (drive length), k the time-constant scale
 * (chemistry; plan 14.1 C13's out-of-box stratum doubles it). OCV_eq carries the scenario's own drain and
 * battery-temperature drift. R is the excess of the terminal voltage over the settled OCV:
 *
 *   t <= 12 h:  R(t) = f(t) − f(12 h) + R12          f(t) = A1 e^(−t/τ1) + A2 e^(−t/τ2)   (a fit, below)
 *   t >  12 h:  R(t) = R12 e^(−(t − 12 h)/τ_tail)    R12 = −f'(12 h) × τ_tail             (slope-continuous)
 *
 * PROVENANCE `synth-relax-733a`. f is EMPIRICAL, IN-SAMPLE: a least-squares fit per rest to the 13
 * primary-set rests of board 441d644f733a that reach 12 h (the 13 of the study and plan 4.5), done by
 * `fitRelaxation` on the committed fixture 441d644f733a_20260929_20261020. synthTwin.test.ts refits every one
 * from the fixture and fails if the table drifts. Fit window: quiet rows (|I| < 0.5 A, V < 13.2 V) from
 * 5 min to 12 h 5 min after the stop, no load rows, nothing in the 10 min after a load that began more than
 * 10 min into the rest (a wake-up's recovery).
 *
 * ⚠️ WHY THE PLAN'S "TWO EXPONENTIALS DOWN TO OCV_eq" IS NOT USED AS WRITTEN (build deviation):
 * - On 733a the curve is not an exponential decay. It RISES for the first ~30-60 min on many nights (rests
 *   #50, #68: 12.749 V at 15 min to 12.759 V at 65 min), then falls almost linearly or faster to 12 h (#68:
 *   −34, −33, then −69 mV over 4-6, 6-8 and 8-12 h). With amplitudes forced positive the fit collapses onto
 *   the grid edge with 20-29 mV RMS; with signed amplitudes it fits to 2-7 mV.
 * - The asymptote is not identifiable from 12 h (study 5.1 item 3). Free fits put V∞ 94-568 mV under V12
 *   and imply a 12-24 h fall of 55-182 mV where the three rests that reach 24 h fell 14, 45 and 71 mV.
 *   So only the SHAPE over 0-12 h is taken from the fit; past 12 h an explicit tail takes over.
 * - τ_tail = 8 h is an ASSUMPTION. The implied 12-36 h fall, R12 (1 − e^−3) plus a nominal 19 mV of drain
 *   (plan 4.5), is 57-144 mV over the 13 fits (per fit in the build notes). That OVERLAPS the three long
 *   parks' observed 73, 107 and 161 mV (plan 4.5 "Beyond 12 h" uses the same three) but does not cover it:
 *   57 is below the observed minimum and 144 below the observed maximum.
 *   ⚠️ FOR B4.8: the in-box tail is MILDER than the worst observed park (161 mV), the direction that would
 *   flatter a beyond-12 h band in synthetic coverage. Report beyond-12 h coverage with that caveat, or run
 *   an out-of-box tail as well.
 *
 * ⚠️ WHAT THE FIT ABSORBS, AND HOW DOUBLE COUNTING IS AVOIDED.
 * - DRAIN is added back before fitting (RELAX_FIT_DRAIN, below): the fitted shape is the terminal voltage net
 *   of an assumed 35 mA plus the logged wake-ups, so a scenario's own drain (through SoC and OCV_eq) is not
 *   counted twice.
 * - TEMPERATURE is NOT separable on this data: each shape carries whatever 733a's battery temperature did on
 *   that night times 733a's unknown tempco (1-9 mV/°C apparent, data review 3.6). So in a scenario a battery's
 *   K acts IN FULL on the rested level (OCV at a given temperature, across days and seasons), but WITHIN a
 *   night it acts on top of 733a's own thermal drift. The 733a twin therefore sets K = 0 (scenario.ts
 *   TWIN_733A): with K = 1.3 mV/°C the pooled twin's 8 h slide reads 22 % over 733a's, with K = 0 it reads
 *   14 % over. A perturbation run's K is "the tempco beyond what the 733a shapes already carry".
 *
 * ASSUMPTIONS, flagged: the amplitude scale min(1, drive / 15 min) for short drives (no rest after a short
 * drive is in the fitted set), times the drive's charge factor (chargeAmpScale, B4.8: a drive at a low charging
 * overvoltage - a smart alternator - leaves proportionally less surface charge); the chemistry scaling of τ (AGM and Gel × U(0.5, 1), EFB × U(0.75, 1.25),
 * plan B2.3) - so AGM/EFB/Gel runs test robustness, never AGM accuracy.
 */
import { Chemistry } from '../../src/device/contract';
import type { Rng } from './noise';

export const RELAX_PROVENANCE = 'synth-relax-733a';
/**
 * The drain added back before fitting (twinMetrics.relaxFitPoints), so a scenario's own drain is not counted
 * twice. ASSUMPTIONS: the base draw is the camry profile's 35 mA (733a's true draw was never measured); the
 * load charge is the logged current of the load rows (logged = draw + offset; within ± 0.03 A at 35-45 °C);
 * 16 mV/Ah is the flooded table's 75-100 % slope on 50 Ah, (12.65 − 12.45) V / 12.5 Ah - the data review's
 * own "drain in mV = Ah × about 16 mV/Ah".
 */
export const RELAX_FIT_DRAIN = Object.freeze({ baseDrawA: 0.035, vPerAh: 0.016 });
/** The anchor: the shape is taken from the fit up to here. */
export const RELAX_ANCHOR_S = 12 * 3600;
/** ASSUMPTION (see header): the e-folding time of the excess past 12 h. */
export const RELAX_TAIL_TAU_S = 8 * 3600;

export interface RelaxFit {
  /** `<device>-<rest start epoch>`, the dataset's rest id. */
  restId: string;
  a1V: number;
  tau1S: number;
  a2V: number;
  tau2S: number;
  /** The fitted asymptote. Reported for the record only: it is not identifiable and not used. */
  vInfV: number;
  rmsMv: number;
  n: number;
}

/**
 * The 13 fits, amplitudes rounded to 0.1 mV and time constants to whole seconds. synthTwin.test.ts refits
 * each rest from the fixture and requires agreement within that rounding.
 */
export const RELAX_733A: readonly RelaxFit[] = Object.freeze([
  { restId: '441d644f733a-1790982301', a1V: -0.307, tau1S: 7044, a2V: 0.5974, tau2S: 14238, vInfV: 12.5255, rmsMv: 7.18, n: 1474 },
  { restId: '441d644f733a-1791163984', a1V: 0.0464, tau1S: 5189, a2V: 0.4712, tau2S: 108000, vInfV: 12.2614, rmsMv: 2.97, n: 2066 },
  { restId: '441d644f733a-1791246774', a1V: -0.0537, tau1S: 918, a2V: 0.2307, tau2S: 56308, vInfV: 12.5464, rmsMv: 2.44, n: 2000 },
  { restId: '441d644f733a-1791332401', a1V: -0.0457, tau1S: 21600, a2V: 0.744, tau2S: 108000, vInfV: 12.0782, rmsMv: 3.83, n: 1763 },
  { restId: '441d644f733a-1791419645', a1V: -0.0171, tau1S: 21600, a2V: 0.5969, tau2S: 108000, vInfV: 12.2084, rmsMv: 3.54, n: 1763 },
  { restId: '441d644f733a-1791492277', a1V: -0.0318, tau1S: 8636, a2V: 0.6224, tau2S: 108000, vInfV: 12.1858, rmsMv: 2.79, n: 2056 },
  { restId: '441d644f733a-1791592933', a1V: -0.0534, tau1S: 21600, a2V: 0.7883, tau2S: 108000, vInfV: 12.0541, rmsMv: 2.5, n: 1760 },
  { restId: '441d644f733a-1791753467', a1V: 0.016, tau1S: 3823, a2V: 0.1697, tau2S: 33929, vInfV: 12.6565, rmsMv: 3.12, n: 2050 },
  { restId: '441d644f733a-1791851043', a1V: -0.0394, tau1S: 2816, a2V: 0.2306, tau2S: 42156, vInfV: 12.5475, rmsMv: 2.91, n: 2094 },
  { restId: '441d644f733a-1792022098', a1V: 0.0666, tau1S: 11723, a2V: 0.3773, tau2S: 108000, vInfV: 12.3683, rmsMv: 2.64, n: 2061 },
  { restId: '441d644f733a-1792281988', a1V: 0.0883, tau1S: 5189, a2V: 0.3875, tau2S: 108000, vInfV: 12.3291, rmsMv: 5.62, n: 2120 },
  { restId: '441d644f733a-1792368152', a1V: -0.0534, tau1S: 918, a2V: 0.5375, tau2S: 108000, vInfV: 12.2582, rmsMv: 2.85, n: 1415 },
  { restId: '441d644f733a-1792456885', a1V: -0.0294, tau1S: 918, a2V: 0.3316, tau2S: 80856, vInfV: 12.436, rmsMv: 2.13, n: 2007 },
]);

/* ------------------------------------------------------------------ fit */

const geom = (lo: number, hi: number, n: number) =>
  Array.from({ length: n }, (_, i) => lo * Math.pow(hi / lo, i / (n - 1)));
/** τ1 grid: 3 min-6 h. τ2 grid: 1-30 h. τ2 ≥ 2 τ1. 48 log steps each. */
export const FIT_TAU1_S = Object.freeze(geom(180, 6 * 3600, 48));
export const FIT_TAU2_S = Object.freeze(geom(3600, 30 * 3600, 48));
export const FIT_TAU_RATIO_MIN = 2;

function solve3(m: number[][], r: number[]): number[] | null {
  const a = m.map((row, i) => [...row, r[i]]);
  for (let c = 0; c < 3; c++) {
    let p = c;
    for (let i = c + 1; i < 3; i++) if (Math.abs(a[i][c]) > Math.abs(a[p][c])) p = i;
    if (Math.abs(a[p][c]) < 1e-14) return null;
    [a[c], a[p]] = [a[p], a[c]];
    for (let i = 0; i < 3; i++) {
      if (i === c) continue;
      const f = a[i][c] / a[c][c];
      for (let j = c; j < 4; j++) a[i][j] -= f * a[c][j];
    }
  }
  return [a[0][3] / a[0][0], a[1][3] / a[1][1], a[2][3] / a[2][2]];
}

/**
 * Least squares of v = V∞ + A1 e^(−t/τ1) + A2 e^(−t/τ2) over the τ grids, amplitudes of either sign (see the
 * header for why). Single-exponential models compete on the same footing. Null with fewer than 20 points.
 */
export function fitRelaxation(points: readonly { tS: number; v: number }[]): Omit<RelaxFit, 'restId'> | null {
  const n = points.length;
  if (n < 20) return null;
  const t = points.map((p) => p.tS);
  const v = points.map((p) => p.v);
  const sv = v.reduce((s, x) => s + x, 0);
  const svv = v.reduce((s, x) => s + x * x, 0);
  type Col = { e: number[]; s: number; ss: number; sv: number };
  const col = (tau: number): Col => {
    const e = t.map((x) => Math.exp(-x / tau));
    let s = 0, ss = 0, sxv = 0;
    for (let i = 0; i < n; i++) { s += e[i]; ss += e[i] * e[i]; sxv += e[i] * v[i]; }
    return { e, s, ss, sv: sxv };
  };
  const c1 = FIT_TAU1_S.map(col);
  const c2 = FIT_TAU2_S.map(col);
  type Best = { sse: number; vInf: number; a1: number; tau1: number; a2: number; tau2: number };
  let best: Best | null = null;
  const consider = (b: Best) => { if (!best || b.sse < best.sse - 1e-15) best = b; };
  for (let i = 0; i < c1.length; i++) {
    const c = c1[i];
    const den = n * c.ss - c.s * c.s;
    if (Math.abs(den) < 1e-14) continue;
    const a1 = (n * c.sv - c.s * sv) / den;
    const v0 = (sv - a1 * c.s) / n;
    consider({ sse: svv - v0 * sv - a1 * c.sv, vInf: v0, a1, tau1: FIT_TAU1_S[i], a2: 0, tau2: FIT_TAU2_S[FIT_TAU2_S.length - 1] });
  }
  for (let i = 0; i < c1.length; i++) {
    for (let j = 0; j < c2.length; j++) {
      if (FIT_TAU2_S[j] < FIT_TAU_RATIO_MIN * FIT_TAU1_S[i]) continue;
      let s12 = 0;
      const e1 = c1[i].e, e2 = c2[j].e;
      for (let k = 0; k < n; k++) s12 += e1[k] * e2[k];
      const r = [sv, c1[i].sv, c2[j].sv];
      const b = solve3([[n, c1[i].s, c2[j].s], [c1[i].s, c1[i].ss, s12], [c2[j].s, s12, c2[j].ss]], r);
      if (!b) continue;
      consider({ sse: svv - (b[0] * r[0] + b[1] * r[1] + b[2] * r[2]), vInf: b[0], a1: b[1], tau1: FIT_TAU1_S[i], a2: b[2], tau2: FIT_TAU2_S[j] });
    }
  }
  if (!best) return null;
  const b = best as Best;
  return { a1V: b.a1, tau1S: b.tau1, a2V: b.a2, tau2S: b.tau2, vInfV: b.vInf, rmsMv: 1000 * Math.sqrt(Math.max(0, b.sse) / n), n };
}

/* ------------------------------------------------------------- the shape */

type Shape = Pick<RelaxFit, 'a1V' | 'tau1S' | 'a2V' | 'tau2S'>;
const f = (p: Shape, t: number) => p.a1V * Math.exp(-t / p.tau1S) + p.a2V * Math.exp(-t / p.tau2S);
const fPrime = (p: Shape, t: number) => -(p.a1V / p.tau1S) * Math.exp(-t / p.tau1S) - (p.a2V / p.tau2S) * Math.exp(-t / p.tau2S);

/** R12: the excess still present at 12 h, from the fitted slope there and the tail time constant. */
export function excessAt12V(p: Shape): number {
  return Math.max(0, -fPrime(p, RELAX_ANCHOR_S) * RELAX_TAIL_TAU_S);
}

/** R(t) of the header, before the amplitude and time scales. */
export function relaxShapeV(p: Shape, sinceStopS: number): number {
  const t = Math.max(0, sinceStopS);
  const r12 = excessAt12V(p);
  if (t <= RELAX_ANCHOR_S) return f(p, t) - f(p, RELAX_ANCHOR_S) + r12;
  return r12 * Math.exp(-(t - RELAX_ANCHOR_S) / RELAX_TAIL_TAU_S);
}

/* ------------------------------------------------------------- generate */

/** HIDDEN per-rest relaxation the scenario used. */
export interface RelaxParams extends Shape {
  sourceRestId: string;
  /** Chemistry × stratum time scale k: R is evaluated at t / k. */
  tauScale: number;
  /** min(1, drive / 15 min) x chargeScale. */
  ampScale: number;
  /** The drive's charge factor (chargeAmpScale; 1 for the assumed pre-roll drive of a 13.5 V+ profile). */
  chargeScale: number;
}

/** ASSUMPTION (plan B2.3): τ scale per chemistry. */
export function chemistryTauScale(chem: Chemistry, rng: Rng): number {
  switch (chem) {
    case Chemistry.Flooded: return 1;
    case Chemistry.AGM:
    case Chemistry.Gel: return rng.uniform(0.5, 1);
    case Chemistry.EFB: return rng.uniform(0.75, 1.25);
    default: throw new RangeError(`unknown chemistry ${String(chem)}`);
  }
}

/** ASSUMPTION: a drive shorter than 15 min leaves proportionally less surface charge. */
export const RELAX_FULL_DRIVE_S = 15 * 60;

/**
 * ASSUMPTION (plan B4.8, B2.3 hand-off 3): the charging overvoltage at which a drive leaves the FULL fitted
 * surface charge. The 13 fitted 733a rests followed drives at a running terminal of 13.46-13.59 V over an
 * OCV of about 12.6-12.75 V, an overvoltage of about 0.7-1.0 V. Below this the excess scales linearly with
 * the overvoltage, to zero at none: the surface charge a drive leaves is what its charging polarisation put
 * there, and in this generator's acceptance model (scenario.ts ACCEPTANCE) the same overvoltage sets the
 * drive's charge current, so the amplitude follows the drive's charge. 0.5 V keeps every 13.5-14.4 V profile
 * (camry, quiet, chatty) at full amplitude for any in-box battery: 13.5 V over the highest in-box OCV_eq
 * (AGM 12.85 V + 4.3 mV/°C x 25 °C = 12.96 V) is 0.54 V. It bites on 'smart-alt' (12.8-13.0 V running), whose
 * drives charge little and so leave little surface charge: before this a smart-alt restart inherited the
 * camry's full 733a excess and could read above 13.0 V, which the firmware then refuses as EngineRunning - a
 * generator artefact, not a property of such cars.
 */
export const RELAX_FULL_OVERVOLT_V = 0.5;

/** The drive's charge factor (see RELAX_FULL_OVERVOLT_V): clamp((V_alt − OCV_eq) / 0.5 V, 0, 1). */
export function chargeAmpScale(altV: number, ocvEqV: number): number {
  if (!Number.isFinite(altV) || !Number.isFinite(ocvEqV)) throw new RangeError(`chargeAmpScale needs finite volts (${altV}, ${ocvEqV})`);
  return Math.max(0, Math.min(1, (altV - ocvEqV) / RELAX_FULL_OVERVOLT_V));
}

/**
 * One rest's relaxation: a fit drawn from RELAX_733A (a bootstrap over the 13 rests), its time axis scaled by
 * chemistry and by `stratumTauScale` (plan 14.1 C13's out-of-box stratum uses 2). `chargeScale` (chargeAmpScale
 * of the drive that ended at the stop; default 1) multiplies the amplitude. It draws nothing, so no random
 * stream shifts.
 */
export function drawRelax(rng: Rng, chem: Chemistry, driveS: number, stratumTauScale = 1, chargeScale = 1): RelaxParams {
  if (!RELAX_733A.length) throw new Error('RELAX_733A is empty');
  if (!(chargeScale >= 0 && chargeScale <= 1)) throw new RangeError(`chargeScale ${chargeScale} outside 0..1`);
  const fit = rng.pick(RELAX_733A);
  return {
    sourceRestId: fit.restId, a1V: fit.a1V, tau1S: fit.tau1S, a2V: fit.a2V, tau2S: fit.tau2S,
    tauScale: chemistryTauScale(chem, rng) * stratumTauScale,
    ampScale: Math.max(0, Math.min(1, driveS / RELAX_FULL_DRIVE_S)) * chargeScale,
    chargeScale,
  };
}

export function relaxV(p: RelaxParams, sinceStopS: number): number {
  return p.ampScale * relaxShapeV(p, sinceStopS / p.tauScale);
}
