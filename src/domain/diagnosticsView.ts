/**
 * What the Diagnostics screen says, as pure functions (plan B4.3 UI-DIAG).
 *
 * The screen is the one place a person standing at the car can see the
 * board's calibration provenance, record a setup change, and enter a
 * battery-case reference temperature. Every sentence whose presence or
 * absence is a correctness claim is generated here, so it can be tested
 * without a renderer:
 *
 *  - TEM-7: the calibration provenance firmware 0.34 reports (B3.6): the
 *    current-offset temperature coefficient (itc), whether the shunt was
 *    checked against a reference, a forced zero, a measured self-current, the
 *    calibration stamp, and the zero hold; and the refusal to start a zero
 *    while the board temperature is not a measurement.
 *  - TEM-1: an owner's "setup change" (GROUND_TEST, INSTALL_CHANGE, a
 *    calibration step, or other) as a data_annotations row, source 'owner'.
 *  - TEM-9: a battery-case reference reading for temp_references.
 *  - SOC-8 / B3.2 hand-off: "App SoC" is the SOC-7 phone count, shown only
 *    while that count is anchored.
 *  - PRE-3: the board's resting-voltage reading carries its tier.
 *  - SOH-3 Phase A: "No sharp rise reported" only when the board's health
 *    gate has passed (TFlag.SOH_VALID).
 *
 * ⚠️ NOTHING HERE MAY WIDEN A QUALIFIER OR LOOSEN A GUARD. An owner entry can
 * only ADD exclusion (excludedAt is a union over live annotations; an owner
 * row never rewrites a detector or analysis row - src/db upsertAnnotation),
 * and the zero refusal only refuses more than the board's own ZeroGuard.
 *
 * ⚠️ batteryTemp.ts IS NOT IMPORTED HERE. B3.5's import scan allows it in
 * src/app/diagnostics.tsx only; the reference check is wired there.
 */
import {
  OcvMethod, TFlag, itcApplied,
  type DeviceConfig, type RawEstimatorState,
} from '../device/contract';
import {
  ADC_FULL_SCALE_V, CURRENT_AMP_GAIN, DEFAULT_SHUNT_MICRO_OHM, DQ_POLICY,
  annotationId, annotationProblem, boardEpoch,
  type DqAnnotation, type DqKind,
} from './dataQuality';
import { qualifiedReading } from './ocvQuality';
import type { Qualified } from './qualifier';
import { firmwareAtLeast } from './resetReason';

const finite = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);

/* ------------------------------------------------------------------ *
 * Durations and times as a person reads them
 * ------------------------------------------------------------------ */

/** "45 s", "12 min", "3.4 h", "2.3 d". */
export function fmtAge(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return 'an unknown time';
  if (sec < 60) return `${Math.floor(sec)} s`;
  if (sec < 3600) return `${Math.floor(sec / 60)} min`;
  if (sec < 86400) return `${(sec / 3600).toFixed(1)} h`;
  return `${(sec / 86400).toFixed(1)} d`;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Local wall-clock "YYYY-MM-DD HH:MM" for an epoch, the format the entry fields take. */
export function fmtLocalDateTime(epochS: number): string {
  const d = new Date(epochS * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * "YYYY-MM-DD HH:MM" (or "YYYY-MM-DDTHH:MM", optional ":SS") in the phone's
 * local time zone, to epoch seconds; "now" is `nowS`. null for anything else,
 * including an impossible date (2026-02-30 is refused, not rolled into March).
 */
export function parseLocalDateTime(text: string, nowS: number): number | null {
  const s = text.trim();
  if (/^now$/i.test(s)) return Math.floor(nowS);
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (!m) return null;
  const [y, mo, d, h, mi, se] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0'].map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59) return null;
  const dt = new Date(y, mo - 1, d, h, mi, se);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return Math.floor(dt.getTime() / 1000);
}

/* ------------------------------------------------------------------ *
 * TEM-7: calibration provenance
 * ------------------------------------------------------------------ */

/**
 * Amps per ADC count of the current channel at a shunt: the ADS131M02's
 * +/-1.2 V full scale over 2^23 counts, through the amplifier's gain of 10,
 * across the shunt. 143.05 uA per count at 100 uOhm - the figure firmware
 * B3.6 uses for itc (77 counts/degC = 11.0 mA/degC). The constants are
 * dataQuality.ts's (one definition, also the RAIL detector's full scale).
 */
export function ampsPerCount(shuntMicroOhm: number | null | undefined): number {
  const uOhm = finite(shuntMicroOhm) && shuntMicroOhm > 0 ? shuntMicroOhm : DEFAULT_SHUNT_MICRO_OHM;
  return ADC_FULL_SCALE_V / 2 ** 23 / CURRENT_AMP_GAIN / (uOhm * 1e-6);
}

/** The itc in mA/°C at the reported shunt (null when itc is not a number). */
export function itcMilliampsPerC(itcCountsPerC: number | null | undefined, shuntMicroOhm: number | null | undefined): number | null {
  if (!finite(itcCountsPerC)) return null;
  return itcCountsPerC * ampsPerCount(shuntMicroOhm) * 1000;
}

export type Tone = 'bad' | 'watch' | null;
export interface DiagRow { k: string; v: string; tone: Tone }

/** The shunt as reported, or the 100 uOhm the bands assume when none is. */
function shuntText(cfg: Pick<DeviceConfig, 'shuntMicroOhm'>): { uOhm: number; reported: boolean } {
  const ok = finite(cfg.shuntMicroOhm) && cfg.shuntMicroOhm > 0;
  return { uOhm: ok ? cfg.shuntMicroOhm : DEFAULT_SHUNT_MICRO_OHM, reported: ok };
}

/**
 * What the board is doing with its zero while the temperature is unusable.
 *
 * Firmware 0.34 (B3.6) corrects its stored zero by itc x (T - T0) while the
 * temperature is usable and HOLDS the last corrected zero while it is not,
 * with no time limit (the only long run in the real data, 733a's freeze from
 * 10-18, lasted 55.4 h). Whether to bound the hold is a product call for
 * Chris; this only DISPLAYS its age.
 *
 * ⚠️ THE AGE IS THE APP'S INFERENCE, NOT THE BOARD'S COUNTER. The board's own
 * held-seconds figure is console-only (`cal` over serial); the app knows when
 * the temperature stopped being a measurement (the live temperature gate's
 * sinceS) and says that. An unknown start says "since an unknown time".
 */
export function zeroHoldLine(
  cfg: Pick<DeviceConfig, 'itcCountsPerC' | 'zeroed' | 'zeroTempC'> | null,
  x: { tempValidNow: boolean; invalidSinceS: number | null; nowS: number },
): DiagRow | null {
  if (!cfg) return null;
  const k = 'Zero hold';
  if (cfg.itcCountsPerC == null) return { k, v: 'not reported (firmware before 0.34)', tone: null };
  if (!itcApplied(cfg)) {
    return {
      k,
      v: cfg.itcCountsPerC === 0
        ? 'not in use: no temperature coefficient is set, so the zero is not temperature-corrected'
        : 'not in use: there is no zero stamp (zeroed, with its temperature) for the coefficient to correct',
      tone: null,
    };
  }
  if (x.tempValidNow) return { k, v: 'not holding: the board temperature is a measurement, so the zero follows it', tone: null };
  const since = finite(x.invalidSinceS) && x.invalidSinceS <= x.nowS
    ? `for about ${fmtAge(x.nowS - x.invalidSinceS)} (since ${new Date(x.invalidSinceS * 1000).toISOString().slice(0, 16)}Z)`
    : 'since an unknown time';
  return {
    k,
    v: `holding the last temperature-corrected zero ${since}, while the board temperature is not a measurement. `
      + 'The firmware sets no time limit on the hold; the longer it runs, the less the held zero can be trusted. '
      + 'The age is worked out by this app from when the temperature stopped being valid; the board prints its own '
      + 'count with the serial `cal` command.',
    tone: 'watch',
  };
}

/**
 * The calibration provenance rows (plan B4.3 "Calibration display", TEM-7):
 *  - current tempco: off, or "N counts/°C ≈ N x 0.143 mA/°C at the reported
 *    shunt" (the conversion scales with the shunt the board reports);
 *  - shunt: verified or assumed;
 *  - "zero forced" when it is;
 *  - self-current: measured or not;
 *  - the calibration stamp (calibratedAt; 0 is never, or done while the
 *    board's clock was unset - firmware 0.34 never back-dates it);
 *  - the zero hold (zeroHoldLine).
 *
 * ⚠️ NOT REPORTED IS NOT FALSE. Before 0.34 the four provenance fields are
 * null (decodeConfig), and "shunt not verified" would be a claim about a
 * board that said nothing; those rows read "not reported".
 */
export function calibrationRows(
  cfg: DeviceConfig,
  x: { tempValidNow: boolean; invalidSinceS: number | null; nowS: number },
): DiagRow[] {
  const rows: DiagRow[] = [];
  const { uOhm, reported } = shuntText(cfg);
  const itc = cfg.itcCountsPerC;
  if (itc == null) {
    rows.push({ k: 'Current tempco (itc)', v: 'not reported (firmware before 0.34)', tone: null });
  } else if (itc === 0) {
    rows.push({ k: 'Current tempco (itc)', v: 'off', tone: null });
  } else {
    const ma = itcMilliampsPerC(itc, uOhm) as number;
    const perCount = ampsPerCount(uOhm) * 1000;
    rows.push({
      k: 'Current tempco (itc)',
      v: `${itc.toFixed(1)} counts/°C ≈ ${itc.toFixed(1)} × ${perCount.toFixed(3)} mA/°C = ${ma.toFixed(1)} mA/°C `
        + `at the reported ${uOhm} µΩ shunt${reported ? '' : ' (none reported: 100 µΩ assumed)'}`
        + (itcApplied(cfg) ? '' : ' - not applied: no zero stamp to correct'),
      tone: null,
    });
  }
  const shuntState = cfg.shuntVerified === true
    ? 'verified against a reference meter (`cal shunt --ref`)'
    : cfg.shuntVerified === false
      ? 'assumed - not checked against a reference meter'
      : 'assumed (firmware before 0.34 does not say whether it was checked)';
  rows.push({
    k: 'Shunt',
    v: reported ? `${uOhm} µΩ, ${shuntState}` : `none reported: 100 µΩ assumed, ${shuntState}`,
    tone: cfg.shuntVerified === true ? null : 'watch',
  });
  if (cfg.zeroForced === true) {
    rows.push({
      k: 'Zero forced',
      v: 'yes - the stored zero was accepted past the amplifier-offset band (`zero force`), so it may hold real '
        + 'current. Re-zero with the vehicle cable off the busbar.',
      tone: 'bad',
    });
  }
  rows.push({
    k: 'Self-current',
    v: cfg.selfCurrentSet === true
      ? 'measured and subtracted (`cal self --bypass`)'
      : cfg.selfCurrentSet === false
        ? 'not measured - the board\'s own supply current is not subtracted'
        : 'not reported (firmware before 0.34)',
    tone: null,
  });
  rows.push({
    k: 'Calibrated',
    v: finite(cfg.calibratedAt) && cfg.calibratedAt > 0
      ? `${new Date(cfg.calibratedAt * 1000).toISOString().slice(0, 16)}Z (the board's stamp of its last calibration)`
      : 'no stamp (never calibrated, or calibrated while the board\'s clock was not set)',
    tone: null,
  });
  const hold = zeroHoldLine(cfg, x);
  if (hold) rows.push(hold);
  return rows;
}

/* ------------------------------------------------------------------ *
 * TEM-7: the zero refuses to start without a measured temperature
 * ------------------------------------------------------------------ */

export interface ZeroGateInput {
  /** The live telemetry temperature. */
  tempC: number | null | undefined;
  /** The board's own TEMP_STUCK flag (firmware 0.33+). */
  tempStuck: boolean | null | undefined;
  /** Have this device's annotations been read? Not read = not judged = refused. */
  annotationsLoaded: boolean;
  /** Does a live annotation exclude 'temperature' now (TEMP_FROZEN and friends)? */
  excludedNow: boolean;
  /** lib/tempHealth liveTempGate().valid; null = not judged (or it failed). */
  gateValid: boolean | null;
}

export type ZeroRefusalReason = 'no-reading' | 'stuck-flag' | 'annotation' | 'frozen-log' | 'unjudged';

/** The plan's sentence, word for word (B4.3 "The zero flow refuses to start"). */
export const ZERO_REFUSAL_HEAD =
  'Fix the temperature sensor first: a zero without a temperature cannot be corrected for drift';

/**
 * Why the zero must not start, or null when it may.
 *
 * The zero stores the board temperature it was taken at (T0), and every
 * later correction and every offset band is measured from T0 (bands.ts
 * currentOffsetBandA). A zero taken while the temperature is not a
 * measurement stores a T0 nobody can trust, and a zeroed board's band is
 * NARROWER than an unzeroed one's - so it would quietly credit a calibration
 * that cannot be corrected. Refused in every state that is not positively a
 * measurement: no reading, the board's stuck flag, a live temperature
 * annotation (an open TEMP_FROZEN on 733a since 10-18), an open frozen run
 * in the log (the B1.6 live gate), or any of those not judged yet.
 *
 * ⚠️ THE BOARD'S OWN ZeroGuard STILL APPLIES WHEN THIS PASSES. It refuses an
 * offset larger than the amplifier's worst case (real current through the
 * shunt); nothing here relaxes it.
 */
export function zeroRefusal(x: ZeroGateInput): { reason: ZeroRefusalReason; message: string } | null {
  const say = (reason: ZeroRefusalReason, why: string) => ({ reason, message: `${ZERO_REFUSAL_HEAD}. ${why}` });
  if (x.tempStuck === true) return say('stuck-flag', 'The board reports its temperature sensor stuck.');
  if (!finite(x.tempC)) return say('no-reading', 'The board is not sending a temperature reading.');
  if (!x.annotationsLoaded) return say('unjudged', 'This phone has not yet checked the temperature record for faults; try again in a moment.');
  if (x.excludedNow) return say('annotation', 'The temperature record is marked invalid now (for example a frozen sensor). Power-cycle the board (procedure P2) and check the temperature moves.');
  if (x.gateValid === false) return say('frozen-log', 'The newest logged temperatures have not moved for hours: the sensor looks frozen. Power-cycle the board (procedure P2) and check the temperature moves.');
  if (x.gateValid !== true) return say('unjudged', 'This phone has not yet checked the logged temperature for a frozen sensor; try again after the next sync.');
  return null;
}

/* ------------------------------------------------------------------ *
 * SOC-8 / B3.2 hand-off: App SoC is the SOC-7 count, or "—"
 * ------------------------------------------------------------------ */

/**
 * The parts of B3.2's PhoneCount this screen reads. Structural, so the screen
 * compiles before and after B3.2 (which adds `SocState.count`) is merged.
 */
export interface CountLike {
  soc: number;
  anchored: boolean;
  quietS?: number;
  sinceAnchorS?: number;
  anchorKind?: 'rested12h' | 'seed12h' | null;
  /** B3.2 review round 2 (C5): set while the gap the count rests on is unchecked; the count is not shown. */
  gapUnverifiedFromS?: number | null;
}

export interface AppCountView {
  /** 0..1, or null for "—". */
  soc: number | null;
  /** Short: what the count rests on. */
  anchor: string;
  /** One sentence for the caption. */
  detail: string;
  quietS: number | null;
  sinceAnchorS: number | null;
}

/**
 * "App SoC shows '—' unless anchored" (plan B4.3), on the SOC-7 count (B3.2
 * hand-off). The legacy top-level SocState fields keep today's 30-minute pull
 * for alerts.ts (D51) and are NOT shown here: the count anchors only on 12 h
 * of quiet this phone watched, or on a reading rested 12 h. A state with no
 * count - saved before B3.2, or before B3.2 is merged - shows "—".
 */
export function appCountView(s: { count?: CountLike | null } | null | undefined): AppCountView {
  const c = s?.count ?? null;
  const q = c && finite(c.quietS) ? c.quietS : null;
  const since = c && finite(c.sinceAnchorS) ? c.sinceAnchorS : null;
  if (!s) return { soc: null, anchor: 'none', detail: 'No phone count: not connected to a board this session.', quietS: null, sinceAnchorS: null };
  if (!c) {
    return {
      soc: null, anchor: 'none',
      detail: 'No phone count yet. The app counts charge only from a 12-hour anchor: 12 h of quiet this phone watched, or a reading the board took after 12 h at rest.',
      quietS: null, sinceAnchorS: null,
    };
  }
  if (!c.anchored || !finite(c.soc)) {
    return {
      soc: null, anchor: 'none',
      detail: 'The phone count is not anchored: it needs 12 h of quiet watched by this phone, or a reading rested 12 h.',
      quietS: q, sinceAnchorS: null,
    };
  }
  if (c.gapUnverifiedFromS != null) {
    return {
      soc: null, anchor: 'unchecked',
      detail: 'The phone count rests on time this phone did not see; it is not shown until the first sync checks that time for a drive.',
      quietS: q, sinceAnchorS: since,
    };
  }
  return {
    soc: c.soc,
    anchor: c.anchorKind === 'seed12h' ? '12-h reading' : c.anchorKind === 'rested12h' ? '12-h rest' : 'anchored',
    detail: c.anchorKind === 'seed12h'
      ? 'The phone count was seeded from a reading rested 12 h and has counted since.'
      : 'The phone count re-anchored on 12 h of quiet this phone watched and has counted since.',
    quietS: q, sinceAnchorS: since,
  };
}

/* ------------------------------------------------------------------ *
 * PRE-3: the board's resting-voltage reading carries its tier
 * ------------------------------------------------------------------ */

/**
 * The tier of the board's last resting-voltage reading as a state-of-charge
 * figure (B3.1 qualifiedReading, socQ): a 65-minute result (Extrapolated or
 * SettledTerminal) is a 'board-65' prediction, capped Rough; a TrueRested
 * reading is 'board-12h'. The rest clock is the board's own rested_s (no log
 * here, so no stop time). The voltage counts as calibrated only when Config
 * says so; the chemistry is the board's. null with no reading.
 */
export function boardOcvQualified(
  raw: Pick<RawEstimatorState, 'lastOcvVolts' | 'lastOcvTempC' | 'lastOcvRestedS' | 'ocvMethod'>,
  cfg: Pick<DeviceConfig, 'voltsCalibrated' | 'chemistry'> | null,
  tempValidAtReading: boolean,
): Qualified | null {
  if (!finite(raw.lastOcvVolts) || raw.ocvMethod === OcvMethod.None) return null;
  const source = raw.ocvMethod === OcvMethod.TrueRested ? 'board-12h' as const : 'board-65' as const;
  const restedS = finite(raw.lastOcvRestedS) && raw.lastOcvRestedS > 0 ? raw.lastOcvRestedS : null;
  const tempC = finite(raw.lastOcvTempC) ? raw.lastOcvTempC : null;
  return qualifiedReading(raw.lastOcvVolts, {
    source, parkedS: null, quietS: restedS, restedS,
    tempValid: tempValidAtReading && tempC != null, tempC,
    voltsCalibrated: cfg?.voltsCalibrated === true,
    chemistry: cfg ? cfg.chemistry : null,
    isEma: false,
  }).socQ;
}

const TIER_WORD: Readonly<Record<Qualified['tier'], string>> = {
  confirmed: 'Confirmed', good: 'Good', estimated: 'Estimated', rough: 'Rough', withheld: 'Withheld',
};

/** "as a charge reading: Rough - the board's 65-minute extrapolation". */
export function ocvTierText(q: Qualified | null): string | null {
  if (!q) return null;
  return `as a charge reading: ${TIER_WORD[q.tier]}${q.reason ? ` - ${q.reason}` : ''}`;
}

/* ------------------------------------------------------------------ *
 * SOH-3 Phase A: the board's Rin-jump latch
 * ------------------------------------------------------------------ */

/**
 * The board's "sharp Rin rise" line (RawState byte 2 bit 3, firmware 0.31+).
 * A clear bit means "no rise" only when the board actually graded a start:
 * its health gate has passed (TFlag.SOH_VALID). Otherwise the check has not
 * been evaluated, and saying "no sharp rise" would be a claim the board never
 * made (plan B4.3, SOH-3 Phase A).
 */
export function rinJumpLine(x: {
  rinJump: boolean | null | undefined; firmware: string | null; telemetryFlags: number | null | undefined;
}): { value: string; tone: Tone } {
  if (x.rinJump === true) return { value: 'Sharp rise at the last qualifying start', tone: 'watch' };
  if (firmwareAtLeast(x.firmware, '0.31.0') !== true) return { value: 'jump check not reported (firmware before 0.31.0)', tone: null };
  const sohValid = finite(x.telemetryFlags) && (x.telemetryFlags & TFlag.SOH_VALID) !== 0;
  return sohValid
    ? { value: 'No sharp rise reported', tone: null }
    : { value: 'not evaluated (the board has not graded a qualifying start: its health is not valid)', tone: null };
}

/* ------------------------------------------------------------------ *
 * TEM-1: "Record a setup change"
 * ------------------------------------------------------------------ */

export type SetupKind = 'GROUND_TEST' | 'INSTALL_CHANGE' | 'CALIBRATION' | 'OTHER';

export interface SetupKindSpec {
  kind: SetupKind;
  label: string;
  /** The data_annotations kind it is stored as. */
  dq: DqKind;
  /** A calibration step is a moment; the others are an interval. */
  point: boolean;
  help: string;
}

/**
 * The kinds an owner can record (plan B4.3: GROUND_TEST, INSTALL_CHANGE or
 * other; section 8: record every procedure as a setup change).
 *
 * ⚠️ "OTHER" IS STORED AS INSTALL_CHANGE, ON PURPOSE. There is no OTHER kind
 * in DQ_POLICY (nor in the cloud's kind set), and a change nobody classified
 * might have touched the current path. Excluding current, charge and crank
 * resistance over it, and splitting trends there, is the safe direction; a
 * change that excluded nothing would be the unsafe one. params.setup says it
 * was "other", and the note says what.
 *
 * A calibration step is a CALIBRATION_CHANGE point (trend boundary only):
 * B1.3's detector also writes these from device_calibration differences, so
 * an owner entry adds the human account of the same moment.
 */
export const SETUP_KINDS: readonly SetupKindSpec[] = [
  {
    kind: 'GROUND_TEST', label: 'Ground test', dq: 'GROUND_TEST', point: false,
    help: 'The board\'s ground was moved off S- (for example to battery negative). Current, charge and crank resistance are excluded over the window.',
  },
  {
    kind: 'INSTALL_CHANGE', label: 'Wiring or install change', dq: 'INSTALL_CHANGE', point: false,
    help: 'The vehicle cable was off the busbar (zero, shunt or tempco checks: P3, P5, P6), the board was moved, or the battery or wiring changed. Current, charge and crank resistance are excluded over the window.',
  },
  {
    kind: 'CALIBRATION', label: 'Calibration step', dq: 'CALIBRATION_CHANGE', point: true,
    help: 'A `zero`, `cal volts`, `cal shunt`, `cal itc` or `cal self` (P3-P7). Recorded as a moment: trends split there, nothing is excluded. Record the cable-off window separately as a wiring change.',
  },
  {
    kind: 'OTHER', label: 'Other', dq: 'INSTALL_CHANGE', point: false,
    help: 'Anything else (for example a power-cycle, P2). Stored as a wiring/install change so current and charge over it are excluded - the safe direction for a change nobody classified. Say what changed in the note.',
  },
];

export function setupKindSpec(kind: SetupKind): SetupKindSpec {
  return SETUP_KINDS.find((s) => s.kind === kind) as SetupKindSpec;
}

/** How far ahead of the phone's clock an entry may start (a minute of clock slack). */
export const SETUP_FUTURE_SLACK_S = 60;
export const SETUP_NOTE_MAX = 500;

export interface SetupChangeInput {
  deviceId: string | null;
  kind: SetupKind;
  /** Wall-clock (true) epoch of the start, from parseLocalDateTime. */
  fromS: number | null;
  /** Wall-clock end; null with `open` = still open. Ignored for a point kind. */
  toS: number | null;
  open: boolean;
  note: string;
  nowS: number;
  /** Every annotation of the device, INCLUDING retracted ones (an id is taken for ever). */
  existing: readonly DqAnnotation[];
}

/**
 * The owner annotation for a setup change, or why it cannot be written.
 *
 * Times are entered on the wall clock; annotations are stored on the board's
 * clock (B1.3), so each is moved through any CLOCK_SHIFTED annotation
 * (boardEpoch). The id is the deterministic `${device}:${kind}:${from_s}`;
 * one that already exists - from any source, retracted or not - is refused
 * rather than silently not written (upsertAnnotation updates only its own
 * source and never un-retracts).
 */
export function setupChangeAnnotation(x: SetupChangeInput): { ok: DqAnnotation } | { error: string } {
  if (!x.deviceId) return { error: 'No monitor is selected.' };
  const spec = setupKindSpec(x.kind);
  if (!spec) return { error: 'Pick what changed.' };
  if (x.fromS == null || !Number.isFinite(x.fromS)) return { error: 'Enter when it started, as YYYY-MM-DD HH:MM (or "now").' };
  const nowS = Math.floor(x.nowS);
  if (x.fromS > nowS + SETUP_FUTURE_SLACK_S) return { error: 'The start is in the future.' };
  let toTrue: number | null;
  if (spec.point) {
    toTrue = x.fromS;
  } else if (x.open) {
    toTrue = null;
  } else {
    if (x.toS == null || !Number.isFinite(x.toS)) return { error: 'Enter when it ended, or choose "still open".' };
    if (x.toS < x.fromS) return { error: 'The end is before the start.' };
    if (x.toS > nowS + SETUP_FUTURE_SLACK_S) return { error: 'The end is in the future: choose "still open" and end it when it is over.' };
    toTrue = x.toS;
  }
  const note = x.note.trim();
  if (x.kind === 'OTHER' && !note) return { error: 'Say what changed: an "other" change is only useful with a note.' };
  if (note.length > SETUP_NOTE_MAX) return { error: `Keep the note under ${SETUP_NOTE_MAX} characters.` };

  const fromB = Math.floor(boardEpoch(x.existing, x.deviceId, Math.floor(x.fromS)));
  const toB = toTrue == null ? null : (spec.point ? fromB : Math.max(fromB, Math.floor(boardEpoch(x.existing, x.deviceId, Math.floor(toTrue)))));
  const id = annotationId(x.deviceId, spec.dq, fromB);
  if (x.existing.some((a) => a.id === id)) {
    return { error: 'A record of this kind already starts at that second. Change the start by a minute.' };
  }
  const row: DqAnnotation = {
    id, device_id: x.deviceId, kind: spec.dq, from_s: fromB, to_s: toB, source: 'owner',
    detector: null, detector_version: null,
    params: { setup: x.kind.toLowerCase(), entered_from_s: Math.floor(x.fromS), entered_to_s: toTrue == null ? null : Math.floor(toTrue) },
    note: note || null, retracted_at: null, created_at: nowS, updated_at: nowS,
  };
  const problem = annotationProblem(row);
  return problem ? { error: problem } : { ok: row };
}

/**
 * Close an open owner entry now ("it is over"): to_s = the board time of now,
 * never before its start. Only an owner's own open interval may be closed
 * this way; detector and analysis rows are theirs.
 */
export function endSetupChangeNow(a: DqAnnotation, existing: readonly DqAnnotation[], nowS: number): DqAnnotation | null {
  if (a.source !== 'owner' || a.to_s != null || a.retracted_at != null) return null;
  if (DQ_POLICY[a.kind]?.shape !== 'interval') return null;
  const toB = Math.max(a.from_s, Math.floor(boardEpoch(existing, a.device_id, Math.floor(nowS))));
  return { ...a, to_s: toB, updated_at: Math.max(Math.floor(nowS), a.updated_at) };
}

/** The setup-change kinds a Diagnostics list shows (owner entries and the detectors' calibration points). */
export const SETUP_LIST_KINDS: readonly DqKind[] = ['GROUND_TEST', 'INSTALL_CHANGE', 'CALIBRATION_CHANGE'];

/** One line for a recorded setup change. */
export function setupChangeText(a: DqAnnotation): string {
  const when = (s: number) => new Date(s * 1000).toISOString().slice(0, 16).replace('T', ' ') + 'Z';
  const setup = typeof a.params?.setup === 'string' ? a.params.setup : null;
  const label = setup === 'other' ? 'Other'
    : a.kind === 'GROUND_TEST' ? 'Ground test'
      : a.kind === 'INSTALL_CHANGE' ? 'Wiring or install change'
        : a.kind === 'CALIBRATION_CHANGE' ? 'Calibration change' : a.kind;
  const span = DQ_POLICY[a.kind]?.shape === 'point' || a.to_s === a.from_s
    ? `at ${when(a.from_s)}`
    : `${when(a.from_s)} to ${a.to_s == null ? 'still open' : when(a.to_s)}`;
  const by = a.source === 'owner' ? 'you' : a.source === 'detector' ? 'detected' : 'from the data review';
  const state = a.retracted_at != null ? ' (retracted)' : '';
  return `${label}, ${span} (board clock) - ${by}${state}${a.note ? `: ${a.note}` : ''}`;
}

/* ------------------------------------------------------------------ *
 * TEM-9: a battery-case reference reading
 * ------------------------------------------------------------------ */

export const TEMP_REF_METHODS: readonly { id: string; label: string }[] = [
  { id: 'thermocouple', label: 'Thermocouple' },
  { id: 'ds18b20', label: 'DS18B20 probe' },
  { id: 'ir-thermometer', label: 'IR thermometer' },
  { id: 'other', label: 'Other' },
];

/** A battery case outside this range is a typing error, not a reading (°C). */
export const TEMP_REF_MIN_C = -40;
export const TEMP_REF_MAX_C = 85;

/**
 * A reference reading for temp_references, or why not. The moment is the
 * phone's clock (TempReference.epoch_s; checkAgainstReferences moves it onto
 * the board's). A reading in the future, or a temperature outside
 * -40..85 °C, is refused.
 */
export function tempReferenceFromInput(x: {
  deviceId: string | null; atS: number | null; caseText: string; method: string; note: string; nowS: number;
}): { ok: { device_id: string; epoch_s: number; case_c: number; method: string | null; note: string | null } } | { error: string } {
  if (!x.deviceId) return { error: 'No monitor is selected.' };
  if (x.atS == null || !Number.isFinite(x.atS)) return { error: 'Enter when it was taken, as YYYY-MM-DD HH:MM (or "now").' };
  if (x.atS > Math.floor(x.nowS) + SETUP_FUTURE_SLACK_S) return { error: 'That time is in the future.' };
  const t = x.caseText.trim().replace(',', '.');
  const c = /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
  if (!Number.isFinite(c)) return { error: 'Enter the case temperature in °C, for example 23.5.' };
  if (c < TEMP_REF_MIN_C || c > TEMP_REF_MAX_C) return { error: `A battery case reads between ${TEMP_REF_MIN_C} and ${TEMP_REF_MAX_C} °C; check the number.` };
  const note = x.note.trim();
  if (note.length > SETUP_NOTE_MAX) return { error: `Keep the note under ${SETUP_NOTE_MAX} characters.` };
  return { ok: { device_id: x.deviceId, epoch_s: Math.floor(x.atS), case_c: c, method: x.method || null, note: note || null } };
}

