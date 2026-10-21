/**
 * Which data faults each algorithm's backtest excludes, flags, or expects the app to withhold (plan
 * B1.2), as ONE table the report prints.
 *
 * ⚠️ IT MIRRORS PLAN 4.2, IT DOES NOT REDEFINE IT. The kinds, bits and purposes are plan section 4.2
 * (src/domain/dataQuality.ts DQ_POLICY once B1.3 lands; harnessCore.test.ts checks the two agree
 * whenever that file exists, and fails on any difference). The only addition is the 0.29 capture step
 * (plan 4.3): a ~5 % step in crank resistance from firmware 0.29 on, which is a trend boundary for crank
 * and health metrics and touches nothing else.
 *
 * The treatment of a fault for an algorithm is derived, by one stated rule, from the purposes the fault
 * excludes and the purposes the algorithm uses (TREATMENT_RULE below), so it cannot be argued cell by
 * cell. A row is never deleted: 'excluded' means the backtest does not score rows or records under the
 * fault; the fixture keeps them.
 */
import { appendRecord } from './report';
import { DQ_BITS } from './types';

/** Plan 4.2 purposes (B1.3 adds voltage_abs: only BENCH removes an absolute voltage). */
export type DqPurpose = 'temperature' | 'current' | 'charge' | 'voltage_abs' | 'crank_r' | 'ocv' | 'time' | 'trend_boundary';

export const DQ_PURPOSE_LIST: readonly DqPurpose[] = ['temperature', 'current', 'charge', 'voltage_abs', 'crank_r', 'ocv', 'time', 'trend_boundary'];

export type FaultKind = keyof typeof DQ_BITS | 'CALIBRATION_CHANGE' | 'CAPTURE_CHANGE' | 'CAPTURE_STEP_029';

/** Plan 4.2, verbatim: the purposes each kind excludes. */
export const FAULT_PURPOSES: Readonly<Record<FaultKind, readonly DqPurpose[]>> = {
  TEMP_FROZEN: ['temperature'],
  TEMP_INVALID: ['temperature'],
  RAIL: ['current', 'charge', 'crank_r'],
  CLOCK_SHIFTED: ['time'],
  BOOT_BURST: ['temperature', 'current', 'charge', 'crank_r', 'ocv'],
  INTERLEAVED: ['time', 'temperature', 'current', 'charge', 'ocv'],
  BENCH: DQ_PURPOSE_LIST,
  MULTISTREAM_WINDOW: ['ocv', 'charge'],
  GROUND_TEST: ['current', 'charge', 'crank_r', 'trend_boundary'],
  INSTALL_CHANGE: ['current', 'charge', 'crank_r', 'trend_boundary'],
  TEMP_STUCK_REPORTED: ['temperature'],
  TEMP_ABSENT: ['temperature'],
  EARLY_FW_ERA: ['trend_boundary'],
  CLOCK_UNRELIABLE: ['time', 'ocv', 'charge'],
  CALIBRATION_CHANGE: ['trend_boundary'],
  CAPTURE_CHANGE: ['trend_boundary'],
  // Plan 4.3: the 0.29 capture change (+2.9 to +5 % in R). A boundary for resistance fits only.
  CAPTURE_STEP_029: ['trend_boundary'],
};

/** The fault kinds the fixtures carry as row bits (plan 4.2). */
export const BIT_KINDS = Object.keys(DQ_BITS) as (keyof typeof DQ_BITS)[];

/** The bitmask of every row kind that excludes `purpose`. */
export function purposeMask(purpose: DqPurpose): number {
  let m = 0;
  for (const k of BIT_KINDS) if (FAULT_PURPOSES[k].includes(purpose)) m |= DQ_BITS[k];
  return m;
}

/** Does a row's dq word exclude it from `purpose`? */
export function excludedFor(dq: number, purpose: DqPurpose): boolean {
  return (dq & purposeMask(purpose)) !== 0;
}

/** The algorithms the backtests score. */
export type Algorithm = 'ocv' | 'soc' | 'counter' | 'soh' | 'crank' | 'parked';

export const ALGORITHMS: readonly Algorithm[] = ['ocv', 'soc', 'counter', 'soh', 'crank', 'parked'];

/**
 * The purposes each algorithm's figures rest on.
 * - ocv: resting-voltage readings and predictors (absolute volts, rest timing, the 25 °C rows).
 * - soc: charge from a resting voltage or the counter.
 * - counter: integrated current (capacityFactor needs a temperature).
 * - soh: crank resistance normalised to 25 °C, fitted as a trend.
 * - crank: the capture record itself (current, voltage, resistance).
 * - parked: parked draw and the offset-against-temperature fits.
 */
export const ALGORITHM_PURPOSES: Readonly<Record<Algorithm, readonly DqPurpose[]>> = {
  ocv: ['ocv', 'voltage_abs', 'time', 'temperature'],
  soc: ['ocv', 'charge', 'voltage_abs', 'time', 'temperature'],
  counter: ['current', 'charge', 'time', 'temperature'],
  soh: ['crank_r', 'temperature', 'time', 'trend_boundary'],
  crank: ['crank_r', 'current', 'voltage_abs', 'trend_boundary'],
  parked: ['current', 'temperature', 'time'],
};

/** Algorithms whose published figure is temperature-normalised, so an invalid temperature must WITHHOLD it (D6). */
const PUBLISHES_TEMPERATURE_FIGURE: readonly Algorithm[] = ['ocv', 'soc', 'soh'];

export type Treatment = 'excluded' | 'flagged' | 'withheld-expected' | 'irrelevant';

/** The one rule the table follows, printed with it. */
export const TREATMENT_RULE = [
  'irrelevant: the fault excludes none of the purposes the algorithm uses.',
  'flagged: it touches only trend_boundary (fits split there), or only time on a re-timed kind (CLOCK_SHIFTED rows are re-timed, never dropped).',
  'withheld-expected: it touches only temperature, and the algorithm publishes a temperature-normalised figure - the app must refuse it (D6), and the backtest pins the refusal.',
  'excluded: anything else - rows or records under the fault are not scored.',
].join(' ');

export function treatmentOf(kind: FaultKind, alg: Algorithm): Treatment {
  const hit = FAULT_PURPOSES[kind].filter((p) => ALGORITHM_PURPOSES[alg].includes(p));
  if (!hit.length) return 'irrelevant';
  if (hit.every((p) => p === 'trend_boundary')) return 'flagged';
  if (kind === 'CLOCK_SHIFTED' && hit.every((p) => p === 'time')) return 'flagged';
  if (hit.every((p) => p === 'temperature') && PUBLISHES_TEMPERATURE_FIGURE.includes(alg)) return 'withheld-expected';
  return 'excluded';
}

export interface ExclusionRow {
  kind: FaultKind;
  bit: number | null;
  purposes: readonly DqPurpose[];
  treatment: Record<Algorithm, Treatment>;
  /** Where the fault comes from today (plan 4.2 "Source today", 4.3). */
  source: string;
}

const SOURCE: Readonly<Record<FaultKind, string>> = {
  TEMP_FROZEN: 'Detector (B1.6), plus the seeded 733a interval',
  TEMP_INVALID: 'Spike detector (B1.3)',
  RAIL: 'Detector: |I| >= 0.95 x full scale, not a crank',
  CLOCK_SHIFTED: 'Seeded (+261 s, 733a 10-18); detector in B4.6',
  BOOT_BURST: 'Detector: [boot, boot + 360 s] after WDT/PANIC/BROWNOUT',
  INTERLEAVED: 'Seeded (stream tracker); detector in B4.6',
  BENCH: 'Seeded (7402 rows with V < 6 V)',
  MULTISTREAM_WINDOW: 'Seeded',
  GROUND_TEST: 'Seeded, provisional (D20): [2026-10-18T02:50Z, 2026-10-20T05:00Z)',
  INSTALL_CHANGE: 'Owner entry (B4.3)',
  TEMP_STUCK_REPORTED: 'Firmware 0.33+ RawFlag.TEMP_STUCK',
  TEMP_ABSENT: 'No finite temperature for 30 min or more while volts are valid',
  EARLY_FW_ERA: 'Seeded: 733a before 2026-10-02T04:38:53Z',
  CLOCK_UNRELIABLE: 'Seeded: every 7402 car-period row',
  CALIBRATION_CHANGE: 'Detector: device_calibration read-to-read differences (point)',
  CAPTURE_CHANGE: 'Detector: capture-revision boundaries, B3.3 (point)',
  CAPTURE_STEP_029: 'Plan 4.3: firmware 0.29 capture change, crank #14 (10-01 23:12Z) on',
};

/** The exclusions table, in plan 4.2 order plus the capture step. */
export function exclusionsTable(): ExclusionRow[] {
  return (Object.keys(FAULT_PURPOSES) as FaultKind[]).map((kind) => ({
    kind,
    bit: kind in DQ_BITS ? DQ_BITS[kind as keyof typeof DQ_BITS] : null,
    purposes: FAULT_PURPOSES[kind],
    treatment: Object.fromEntries(ALGORITHMS.map((a) => [a, treatmentOf(kind, a)])) as Record<Algorithm, Treatment>,
    source: SOURCE[kind],
  }));
}

/** Write the exclusions table to the report (when reporting is on). harnessCore.test.ts calls it once. */
export function recordExclusionsTable(): boolean {
  return appendRecord('exclusions', { id: 'harness.exclusions', rule: TREATMENT_RULE, algorithms: ALGORITHMS, rows: exclusionsTable() });
}
