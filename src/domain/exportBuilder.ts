/**
 * Turning a selection plus data into the files that go in the archive.
 *
 * ⚠️ PURE, AND THAT IS THE POINT. The previous export read the database and
 * handed the OS a file in one function, so nothing about its CONTENT could be
 * asserted — which is how it exported the demo fleet in full while silently
 * skipping a real car whose vehicle row had been re-created. Here the data
 * comes in as arguments and the files come out as values.
 *
 * ⚠️ RAW ALONGSIDE DERIVED, NEVER INSTEAD OF IT. Chris: "the raw numbers, not
 * just the derived normalized values". Every derived column is emitted next to
 * the measurement it came from AND the assumption used to get there — so a
 * resistance carries the temperature it was measured at and BOTH
 * normalisations, and a reader can re-run either curve, or a third one, over
 * the same rows. A file of normalised values alone cannot be re-analysed; it
 * can only be believed.
 */

import { CFlag, Chemistry, type CrankEvent, type WaveformPoint } from '../device/contract';
import type { ExportSelection } from './exportSelection';
import { has, inRange } from './exportSelection';
import {
  ccaFromResistance, computeSoh, dqKindsAt, dqRefusalFor, headlineWindow, HEADLINE_CRANK_WINDOW, internalResistance, measurementRefusal,
  learnedReference, notAStart, partlyRecorded, preCrankTemp, preCrankTempFromRollups, qualifiedRestedAnchors, resistanceAt25C, resistanceAt25C_Cdr,
  restedAnchorBefore, TEMP_IMPLAUSIBLE_C, TEMP_IMPLAUSIBLE_MIN_ROWS, withStartGaps, loadedStart, type GradedCrank, type MeasurementRefusal, type RestedAnchor,
  type SocState,
} from './estimation';
import { textEntry, type ZipEntry } from '../lib/zip';
import {
  allRests, at25C, cdrRefusalText, ocvEstimates, OCV_25C_MAX_EXCLUDED_FRACTION, OCV_FIT_MIN_POINTS, OCV_TARGET_MINUTES, truthFor,
  type CdrWorkings, type RestPoint,
} from './ocvFit';
import { currentCaveat, offsetFigure, zeroDriftCaveat } from './currentCaveat';
import { resetReasonLabel } from './resetReason';
import {
  CRASH_FLAG, blePhaseName, bulkOpName, loopPhaseName, samplerPhaseName, starvedFromFlags,
} from './crashReport';
import {
  boundaries, coveringAnnotations, DQ_POLICY, DQ_PURPOSES, dqFlagsFor, excludedAt, GROUND_TEST_733A, isDqKind, type DqAnnotation,
  type DqKind,
} from './dataQuality';
import { currentOffsetBandA, tempcoTerm, type OffsetCal } from './bands';
import { CAP_CEILING, CAP_TEXT, CAPS, LINEAR_FALLBACK, TIER_BARS, TIER_ORDER, TIER_TEXT, type Qualified } from './qualifier';
import { PROVENANCE, PROVENANCE_IDS } from './provenance';
import { qualifyOcvRow } from './methodsRest';
import { qualifiedReading, type ReadingSource } from './ocvQuality';
import {
  PROJECTION_REFUSAL_TEXT, PROJECTION_SHOW_FORMULA_ON, projectionsForRests, qualifiedProjection, restV12,
} from './ocvProjection';
import { buildRests, isBoard12hRestedS, isBoard65RestedS, isPhoneSocMethod, preCrankRestReading, type RestLogRow } from './restReadings';
import { frozenRuns, ocvTempValid, type FrozenInterval } from './frozenTemp';
import { restedStart, timeFaultsOf, type RestClass } from './restClass';
import { captureRevFor, firmwareTimeline, type CaptureRevSource, type FirmwareSpan } from './firmwareTimeline';
import { lagFromSeries, lagTempSeries, thermallySettled, type LagPoint, type LagResult } from './batteryTemp';
import { accuracyRawFields, rawStateMeaning } from './rawState';
import {
  boardCountFromEstimator, boardCountQualified, chargeCalFromSnapshots, phoneCountQualified, snapshotZeroed, voltsCalibratedAt,
  withheldCharge, type ChargeCal,
} from './socCharge';
import { isImplausibleCurrentSample } from './plausibility';
import { ROUTE_REFUSAL_KIND } from './routeAttribution';
import { boardZeroState, type ZeroState } from './zeroState';
import { wearTrend } from './wearTrend';
import { eolMethods } from './methodsSoh';
import { boardSeqOf, crankFileStem } from './crankKey';
import { findGroup } from './batteryCatalog';
import {
  companionHead, domainOf, figureCells, qualifyCrankCca, qualifyCrankR25, qualifyCrankR25Arrhenius, termIds,
} from './exportFigures';

/**
 * The archive format (plan B4.5). 2: every figure carries its qualifier
 * (<col>_tier/_lo/_hi/_terms/_caps/_reason), refused cranks export blank
 * derived columns with a refusal_reason, the board's raw r_int is flagged
 * where a data-quality window or the record itself excludes it, and the
 * archive carries annotations.csv and qualifiers/README.txt. The backtests
 * read it to tell a B4.5 checkout from main (C21 baseline mode).
 */
export const EXPORT_FORMAT_VERSION = 2;

export interface ExportInput {
  /** Board id to the chosen vehicle it recorded on, where that board has since gone on to another vehicle. */
  movedBoards?: Record<string, { vehicleId: string; lastCrankS: number }>;
  /** Vehicles brought along because they are merged into a chosen one (OPEN_WORK E16). */
  mergedVehicleIds?: string[];
  generatedAt: Date;
  appVersion: string;
  vehicles: { id: string; name: string; make: string | null; model: string | null;
              year: number | null; vin: string | null; plate: string | null;
              archived_at?: number | null }[];
  batteries: { id: string; vehicle_id: string; chemistry: number; rated_cca: number | null;
               rated_ah: number | null; group_size: string | null; brand: string | null;
               installed_at: number | null; baseline_resistance: number | null;
               removed_at?: number | null;
               /** v22 (B1.3): where the CCA rating came from, and its standard. Absent = not recorded. */
               rated_cca_source?: string | null; rating_standard?: string | null }[];
  /**
   * Everything the board said about itself. Optional beyond the first four so
   * a caller holding less still builds; a missing field exports blank.
   * `zeroed` absent or null is treated as UNZEROED (currentCaveat's rule).
   */
  devices: { device_id: string; vehicle_id: string | null; firmware: string | null;
             transport: string; label?: string | null; hardware?: string | null;
             zeroed?: number | null; last_error_code?: number | null;
             replaced_at?: number | null; clock_epoch_s?: number | null;
             clock_uptime_ms?: number | null }[];
  /**
   * Keyed by device_id. `batteryId` is the crank's own attribution
   * (crank_events.battery_id), which rowToCrank drops - see gatherExportInput.
   */
  cranks: Record<string, (CrankEvent & {
    batteryId?: string | null;
    /** crank_events.capture_rev / capture_rev_source as stored (B3.3); absent or null = the timeline decides. */
    captureRev?: number | null; captureRevSource?: CaptureRevSource | null;
    /** App-only marks a caller may already have attached (lib/tempHealth); the builder fills the rest. */
    dqKinds?: readonly DqKind[]; restClass?: RestClass;
  })[]>;
  waveforms: Record<string, { seq: number; points: WaveformPoint[] }[]>;
  ocv: Record<string, { epoch_s: number; volts: number; temp_c: number | null;
                        soc: number | null; rested_s: number;
                        soc_method?: string | null;
                        /** ocv_readings.firmware (v22): decides what a 12-hour row's rested_s means. */
                        firmware?: string | null }[]>;
  samples: Record<string, { epoch_s: number; volts: number; amps: number;
                            temp_c: number | null; soc: number | null }[]>;
  rollups: Record<string, { hour_s: number; v_min: number; v_max: number; v_avg: number;
                            a_avg: number; temp_avg: number | null; soc_avg: number | null;
                            a_min?: number | null; a_max?: number | null; n?: number | null }[]>;
  estimator: Record<string, { read_at: number; anchored: number;
                              trip_chg_as: number | null; trip_dsg_as: number | null;
                              gains_chg: string | null; gains_dsg: string | null;
                              last_ocv_volts: number | null; last_ocv_temp_c: number | null;
                              last_ocv_epoch: number | null; last_ocv_rested_s: number | null;
                              state_saved_at: number | null; reboots: number | null;
                              rated_cca: number | null;
                              ocv_method?: number | null; ocv_v0?: number | null;
                              ocv_v1?: number | null; ocv_v2?: number | null;
                              ocv_extrapolated?: number | null;
                              park_as?: number | null; park_seconds?: number | null;
                              park_rest_as?: number | null; park_rest_seconds?: number | null;
                              park_open?: number | null;
                              /** 1 = park_rest_as is a signed NET integral (0.28+); 0/null = rectified. */
                              park_rest_net?: number | null;
                              /**
                               * v16/v22: the Ah the board counts with, RawState byte 2 (local only),
                               * byte 1 as decoded, and devices.firmware at write time. Absent or
                               * null = not reported (the anchor columns export blank, never 0).
                               */
                              capacity_ah?: number | null; flags?: number | null;
                              anchor_byte?: number | null; firmware?: string | null }[]>;
  /**
   * When the PHONE could hear the board, keyed by device_id.
   *
   * ⚠️ WITHOUT THIS A HOLE IN samples.csv IS INDISTINGUISHABLE FROM A PARKED
   * CAR, and this archive exists to be analysed away from the app. Anyone
   * fitting a coulomb count or an OCV recovery across an unexplained gap would
   * be fitting through a stretch that was never measured, and nothing in the
   * data would say so.
   */
  linkEvents?: Record<string, { epoch_s: number; event: string; reason: string | null;
                                 reset_reason?: number | null; uptime_ms?: number | null;
                                 /** The crash report on an 'up' (firmware 0.29+; db crashColumns). */
                                 crash_flags?: number | null; loop_phase?: number | null;
                                 ble_phase?: number | null; sampler_phase?: number | null;
                                 bulk_op?: number | null; exc_pc?: number | null;
                                 ds_since_connect?: number | null; ds_since_bulk?: number | null }[]>;
  /**
   * Every Config read's calibration snapshot, keyed by device_id, oldest
   * first (db listDeviceCalibration). Booleans are SQLite 0/1; NULL = not
   * reported (the 0.28 ADC fields from an older board).
   */
  calibration?: Record<string, { read_at: number; calibrated_at: number | null;
                                  volts_calibrated: number | null; zeroed: number | null;
                                  zero_temp_c: number | null; shunt_micro_ohm: number | null;
                                  v_gain_ppm: number | null; v_offset_uv: number | null;
                                  zero_counts: number | null; crc_proven: number | null;
                                  crc_enforced: number | null; crc_bad: number | null;
                                  reinits: number | null;
                                  /** v22, firmware 0.34+: NULL = not reported. */
                                  itc_counts_per_c?: number | null; shunt_verified?: number | null;
                                  /** v22, firmware 0.34+: 1 = the stored zero was forced (socCharge.snapshotZeroed refuses it). */
                                  zero_forced?: number | null;
                                  self_current_set?: number | null;
                                  /** v25, firmware 0.47+ (Status byte 5): the `cal temp` trim, degC. NULL = not reported. */
                                  temp_trim_c?: number | null }[]>;
  /** Keyed by device_id. Empty unless the user asked for routes. */
  locations?: Record<string, { epoch_s: number; lat: number; lng: number;
                               accuracy_m: number | null; speed_mps: number | null;
                               altitude_m: number | null }[]>;
  /**
   * E45: stored fixes left out of `locations` because they are not that car's
   * (routeAttribution.attributeFixes), by device_id. The README names them.
   */
  locationsExcluded?: Record<string, { why: 'not-car' | 'known' | 'retired' | 'another-car';
                                       fromS: number; toS: number; fixes: number }[]>;
  alerts: { id: string; vehicle_id: string | null; kind: string; severity: string;
            title: string; body: string | null; created_at: number;
            acknowledged_at: number | null; resolved_at: number | null }[];
  /**
   * Reads that came back exactly at their row limit, so older rows may be
   * missing. The manifest cannot show an absence, so the README names them.
   */
  /** A read that hit its limit. `missing` says which end is lost (default: the oldest rows). */
  truncated?: { kind: string; device_id: string; limit: number; missing?: 'oldest' | 'newest' }[];
  /**
   * Every data-quality annotation of each device (B1.3), retracted ones
   * included, keyed by device_id. The dq_flags / fault columns and every
   * refusal read the LIVE ones; annotations.csv carries them all. Absent =
   * none recorded: nothing is flagged, which is why gatherExportInput always
   * reads them.
   */
  annotations?: Record<string, DqAnnotation[]>;
  /**
   * The SOC gate's rested-voltage anchors per device, when the caller has
   * them (the backtests pass the replay's). Absent: built here from the
   * stored readings and the log, as fleetHealth builds them.
   */
  crankAnchors?: Record<string, RestedAnchor[]>;
  /**
   * The phone's persisted count per device (socPersist.loadPersistedSocState), for charge_now.csv.
   * `unverifiedFromS` is the start of a gap nobody has checked yet for this anchor (C5): a count that
   * rests on one is withheld, exactly as phoneCountQualified withholds it on the home card.
   */
  socState?: Record<string, { state: SocState | null; savedAtS: number | null; unverifiedFromS?: number | null }>;
}

// ⚠️ CR AS WELL AS LF. A label pasted from a notes app can carry a bare CR,
// which a strict RFC 4180 reader (and Excel on some platforms) takes as the
// end of the record - every later field of that row shifts by one (W2-075).
const esc = (v: unknown): string => {
  if (v == null) return '';
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const row = (...cells: unknown[]) => cells.map(esc).join(',');

/**
 * The ocv_methods CDR columns: blank for every method that is not the CDR's.
 * The refusal text is cdrRefusalText's (B1.7 hand-off): the raw row's
 * first-step refusal says when the board's own settled branch may still
 * publish V2, exactly as the screens do.
 */
const cdrCells = (w: CdrWorkings | undefined, raw: boolean): string[] => {
  if (!w) return Array(9).fill('');
  const win = w.windows.flatMap((x) => [x.volts?.toFixed(4) ?? '', String(x.n)]);
  return [...win, w.formulaVolts?.toFixed(4) ?? '', w.refusal ?? '',
    w.refusal ? cdrRefusalText(w.refusal, raw, w.windows) : ''];
};

/**
 * ⚠️ SVG NEEDS XML ESCAPING, NOT CSV ESCAPING, AND I HAD IT USING esc().
 * The CSV escaper quotes commas and doubles quote marks — which leaves `&`
 * and `<` untouched, so a vehicle called "Mum & Dad's" or a title containing
 * a `<` produced a malformed SVG that a browser refuses to open. Nothing about
 * the export would have reported it; the file just fails to render.
 */
const xml = (v: unknown): string => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');
/** Wire values from ocvw::Method, spelled out so a spreadsheet is readable. */
const OCV_METHOD: Record<number, string> = {
  0: 'none', 1: 'extrapolated_65min', 2: 'true_rested_12h',
  // ocvw::Method::SettledTerminal (firmware 0.28): the three windows were too
  // flat to fit, so the 65-minute terminal voltage was published as measured.
  3: 'settled terminal voltage at 65 min (curve too flat to fit)',
};

/**
 * The namespace of the GPX <extensions> this app writes (speed_mps,
 * accuracy_m). A URN, not a URL: nothing is served at it, and a URL would
 * read as a promise of a schema document.
 */
export const GPX_EXT_NS = 'urn:batterybuddy:gpx:1';

/** CFlag bits, for the README. Kept beside the column rather than in a header. */
const CFLAG_DOC = 'bit0 current clipped, bit1 waveform stored, bit2 temperature valid, '
  + 'bit3 rest uncertain, bit4 no start, bit5 pre sign fix, bit6 samples lost';

const iso = (e: number | null | undefined) =>
  e == null || e === 0 ? '' : new Date(e * 1000).toISOString();

/**
 * A stored 0..1 state-of-charge fraction as the percent its `_pct` column
 * promises, or blank.
 *
 * ⚠️ EVERY soc IN THIS DATABASE IS A FRACTION. The three `_pct` columns
 * emitted it raw, so a battery at 96 % exported as 0.955 - read as a fleet
 * that was flat dead (W2-065). The legacy CSV in lib/export.ts always
 * multiplied; this file did not.
 */
const pct = (f: number | null | undefined): string =>
  f == null || !Number.isFinite(f) ? '' : (f * 100).toFixed(1);

/**
 * A DERIVED resistance at seven decimals (0.1 micro-ohm).
 *
 * ⚠️ ONLY THE DERIVED COLUMNS. A normalisation of a 0.00663 ohm reading
 * printed as 0.0063538615031738565 reads as a resistance known to seventeen
 * digits; the input has three or four. Raw columns are emitted exactly as
 * stored and are never rounded here - re-deriving from them is the point of
 * keeping them (W2-076).
 */
// toFixed, then trailing zeros trimmed: never exponent notation, which
// Number(...) would produce below 1e-6 and a spreadsheet may read as text.
const ohm7 = (r: number): string => r.toFixed(7).replace(/\.?0+$/, '');

/** Filesystem-safe, so a car called "Dad's / Truck" cannot create a directory. */
export function slug(s: string): string {
  return (s || 'unnamed').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48)
      || 'unnamed';
}

/**
 * One filename stem per device, unique across the archive.
 *
 * ⚠️ THE STEM NAMES THE VEHICLE BUT THE FILE HOLDS ONE DEVICE'S DATA, so two
 * devices could share it two ways: two vehicles whose names slug identically
 * ('車' and 'คร' both slug to 'unnamed'; 'Truck #1' and 'Truck 1'), and two
 * devices on ONE vehicle - a board swap or a re-pair, which the live data
 * already has. Either way the archive held two entries with one name and
 * unzip kept only the second, silently (W2-067).
 *
 * The first device to claim a stem keeps it, so every filename an existing
 * archive already had stays the same; a later one gets '-' + the last six
 * characters of its device_id, which is stable across exports.
 */
export function deviceStems(
  devices: { device_id: string; vehicle_id: string | null }[],
  vehicles: { id: string; name: string }[],
): Map<string, string> {
  const stems = new Map<string, string>();
  const taken = new Set<string>();
  // ⚠️ A STEM ALSO CLASHES WITH ANOTHER STEM'S DERIVED NAMES. samples/ holds
  // both '<stem>.csv' and '<stem>-link.csv', so a vehicle called 'Truck link'
  // and the link file of one called 'Truck' would be the same entry, and the
  // duplicate check in buildExport would refuse the whole export. The other
  // derived names ('-crank-<seq>', '-resting-voltage') share a folder only
  // with names carrying the same suffix, so two of them cannot meet.
  const clashes = (stem: string) => taken.has(stem) || taken.has(`${stem}-link`)
      || (stem.endsWith('-link') && taken.has(stem.slice(0, -'-link'.length)));
  for (const dv of devices) {
    if (stems.has(dv.device_id)) continue;
    const v = dv.vehicle_id ? vehicles.find((x) => x.id === dv.vehicle_id) : null;
    const base = slug(v?.name ?? dv.device_id);
    const tail = dv.device_id.slice(-6).replace(/[^A-Za-z0-9]/g, '') || 'device';
    let stem = clashes(base) ? `${base}-${tail}` : base;
    for (let k = 2; clashes(stem); k++) stem = `${base}-${tail}-${k}`;
    taken.add(stem);
    stems.set(dv.device_id, stem);
  }
  return stems;
}

/* ------------------------------------------------------------------ *
 * B4.5: per-device context, crank grading and the qualified figures
 * ------------------------------------------------------------------ */

type Sample = ExportInput['samples'][string][number];
type Crank = ExportInput['cranks'][string][number];
type Battery = ExportInput['batteries'][number];
type CalRow = NonNullable<ExportInput['calibration']>[string][number];
type EstRow = ExportInput['estimator'][string][number];

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const bit01 = (b: boolean | null | undefined) => (b == null ? '' : b ? 1 : 0);
const CHEMS: readonly number[] = [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB, Chemistry.Gel];

/** First index whose key is >= t, in an ascending list. */
function lowerBound<T>(xs: readonly T[], t: number, key: (x: T) => number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (key(xs[mid]) < t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** The live annotations of one device (not retracted, a known kind). */
const liveOf = (anns: readonly DqAnnotation[], dev: string) =>
  anns.filter((a) => a.device_id === dev && a.retracted_at == null && isDqKind(a.kind));

/** Every live kind covering `t` (any purpose, the point kinds included), sorted. */
function kindsAt(live: readonly DqAnnotation[], t: number | null | undefined): DqKind[] {
  if (!fin(t)) return [];
  return [...new Set(live.filter((a) => a.from_s <= t && (a.to_s == null || a.to_s >= t)).map((a) => a.kind))].sort();
}

/** The OR of the dq bits of every live annotation overlapping [fromS, toS]. */
function flagsOverlap(live: readonly DqAnnotation[], fromS: number, toS: number): number {
  let f = 0;
  for (const a of live) {
    const b = DQ_POLICY[a.kind].bit;
    if (b != null && a.from_s <= toS && (a.to_s == null || a.to_s >= fromS)) f |= b;
  }
  return f;
}

/** flagsOverlap over [lo, hi], or '' where the span is not known to exist (lo null: nothing integrated / not reported). */
const flagsOverSpan = (live: readonly DqAnnotation[], lo: number | null, hi: number): number | '' =>
  (lo == null ? '' : flagsOverlap(live, Math.min(lo, hi), hi));

/**
 * The span each estimator read's INTEGRALS cover (B4.5 review round 3), as a LOWER BOUND on its start
 * (the end is the read itself): a start never later than the truth, so a window that touched the
 * integral is never missed; it may reach further back, which only flags more. -Infinity = no earlier
 * read bounds it (the span reaches back past the first read); null = nothing integrated is reported.
 *
 * ⚠️ dq_flags AT THE READ INSTANT MISSES A PARK READ AFTER THE WINDOW IT RAN THROUGH. 733a's reads at
 * 2026-10-20T18:14:26..18:23:53 carry park_seconds 62915 and a 182.6 mA quiescent mean from a park that
 * ran ~10-20T00:41..18:10 - 4.3 h of it inside GROUND_TEST - and were flagged TEMP_FROZEN only.
 *
 * PARK (park_as, park_rest_as, park_seconds; firmware Soc.h startPark/endPark - not persisted, zeroed
 * on each start). An OPEN park started exactly park_seconds before the read. A CLOSED one froze at an
 * unknown engine start before the read, so its start comes from the reads before it: walking back over
 * reads of the same frozen park (closed, equal seconds), the first read that differs bounds it -
 *   - more seconds than this park: a different park was reset after it, so this one began after that read;
 *   - an open park with no more seconds: began park_seconds before that read (this park or an earlier one);
 *   - a closed park with fewer seconds: an earlier park (a closed park never grows), so after that read;
 *   - a read with no park report (pre-0.21): no bound, -Infinity.
 * An open state not reported (null) is treated as possibly closed.
 *
 * TRIP (trip_chg_As, trip_dsg_As; Soc.h startTrip/learn - both zeroed at an engine start and at a
 * learned anchor; between those the charge sum never falls and the discharge sum never rises). The trip
 * began after the latest earlier read at which both sums are zero, or after the latest earlier read
 * followed by a fall in either sum (a reset) - unless the board rebooted across that fall, or the
 * reboot count is not reported: SocStore restores the trip sums from NVS at boot, so a fall across a
 * reboot may be a restore of an older value and the walk goes on past it.
 */
function estimatorSpans(rowsAsc: readonly EstRow[]): Map<EstRow, { parkLo: number | null; tripLo: number | null }> {
  const out = new Map<EstRow, { parkLo: number | null; tripLo: number | null }>();
  let prevPark: number | null = null;
  let prevTrip: number | null = null;
  for (let k = 0; k < rowsAsc.length; k++) {
    const r = rowsAsc[k];
    const p = k > 0 ? rowsAsc[k - 1] : null;
    /* park */
    let parkLo: number | null;
    const ps = r.park_seconds;
    if (!fin(ps)) parkLo = null;
    else if (ps <= 0) parkLo = r.read_at;
    else if (r.park_open === 1) parkLo = r.read_at - ps;
    else if (p && fin(p.park_seconds) && p.park_seconds === ps && p.park_open !== 1 && prevPark != null) parkLo = prevPark;
    else {
      parkLo = -Infinity;
      for (let j = k - 1; j >= 0; j--) {
        const q = rowsAsc[j];
        const qs = q.park_seconds;
        if (!fin(qs)) break;
        if (qs > ps) { parkLo = q.read_at; break; }
        if (q.park_open === 1 || qs < ps) { parkLo = q.read_at - (q.park_open === 0 ? 0 : qs); break; }
      }
    }
    /* trip */
    let tripLo: number | null;
    const zero = (x: EstRow) => x.trip_chg_as === 0 && x.trip_dsg_as === 0;
    if (!fin(r.trip_chg_as) || !fin(r.trip_dsg_as)) tripLo = null;
    else if (zero(r)) tripLo = r.read_at;
    else if (!p || !fin(p.trip_chg_as) || !fin(p.trip_dsg_as)) tripLo = -Infinity;
    else if (zero(p)) tripLo = p.read_at;
    else {
      const fell = p.trip_chg_as > r.trip_chg_as || p.trip_dsg_as < r.trip_dsg_as;
      const noReboot = fin(p.reboots) && fin(r.reboots) && p.reboots === r.reboots;
      tripLo = fell && noReboot ? p.read_at : (prevTrip ?? -Infinity);
    }
    out.set(r, { parkLo, tripLo });
    prevPark = parkLo;
    prevTrip = tripLo;
  }
  return out;
}

/** Per log row: the dq bits, the covering kinds and the purposes excluded there (one sweep, not a scan per row). */
interface RowDq { flags: Int32Array; kinds: string[]; purposes: Int32Array }

const PURPOSE_BIT: Readonly<Record<string, number>> = Object.fromEntries(DQ_PURPOSES.map((p, i) => [p, 1 << i]));

/**
 * The live annotations evaluated at every row of an ascending log in one sweep: the same answers as
 * dqFlagsFor / kindsAt / excludedAt per row (trend_boundary never excludes), in O(rows x active)
 * instead of O(rows x annotations). to_s is inclusive; null is open.
 */
function sweepRows(log: readonly { epoch_s: number }[], live: readonly DqAnnotation[]): RowDq {
  const anns = [...live].sort((a, b) => a.from_s - b.from_s);
  const flags = new Int32Array(log.length);
  const purposes = new Int32Array(log.length);
  const kinds: string[] = new Array(log.length);
  let next = 0;
  let active: DqAnnotation[] = [];
  let lastKey = '';
  let lastKinds = '';
  for (let i = 0; i < log.length; i++) {
    const t = log[i].epoch_s;
    while (next < anns.length && anns[next].from_s <= t) active.push(anns[next++]);
    active = active.filter((a) => a.to_s == null || a.to_s >= t);
    let f = 0;
    let pm = 0;
    for (const a of active) {
      const pol = DQ_POLICY[a.kind];
      if (pol.bit != null) f |= pol.bit;
      for (const pp of pol.purposes) if (pp !== 'trend_boundary') pm |= PURPOSE_BIT[pp];
    }
    flags[i] = f;
    purposes[i] = pm;
    const key = active.map((a) => a.id).join('|');
    if (key !== lastKey) { lastKey = key; lastKinds = [...new Set(active.map((a) => a.kind))].sort().join(';'); }
    kinds[i] = lastKinds;
  }
  return { flags, kinds, purposes };
}

interface DeviceCtx {
  dev: string;
  /** Every annotation of the device, retracted ones included (annotations.csv). */
  anns: DqAnnotation[];
  /** The live ones (every dq column and refusal). */
  live: DqAnnotation[];
  /** The slow log, ascending. */
  log: Sample[];
  /** Per log row: the live annotations evaluated there (lazy, one sweep). */
  rowDq: () => RowDq;
  /** Per log row: is its temperature a measurement (B1.6 markRowValidity: frozen runs + annotations)? Lazy. */
  rowValid: () => boolean[];
  runs: () => FrozenInterval[];
  /** Config snapshots, ascending by read_at. */
  cal: CalRow[];
  timeline: FirmwareSpan[];
  lag: () => LagPoint[];
  /** buildRests over the whole log, oldest first. */
  rests: () => ReturnType<typeof buildRests>;
  /** The offset calibration in force at t (the newest snapshot at or before it; none = unzeroed). */
  offsetCalAt: (t: number) => OffsetCal;
  /** chargeFigure's calibration from the snapshots read by t. */
  chargeCalAt: (t: number) => ChargeCal;
  /** The battery on the device's vehicle at t. */
  batteryAt: (t: number | null | undefined) => Battery | null;
  /** Is the temperature logged at t (a stored reading, not a log row) a measurement? */
  tempValidAt: (t: number, tempC: number | null | undefined) => boolean;
}

function deviceCtx(d: ExportInput, dv: ExportInput['devices'][number]): DeviceCtx {
  const dev = dv.device_id;
  const anns = d.annotations?.[dev] ?? [];
  const live = liveOf(anns, dev);
  const log = [...(d.samples[dev] ?? [])].filter((s) => fin(s.epoch_s)).sort((a, b) => a.epoch_s - b.epoch_s);
  let runsMemo: FrozenInterval[] | null = null;
  const runs = () => (runsMemo ??= frozenRuns(log.map((s) => ({ epoch_s: s.epoch_s, temp_c: s.temp_c, volts: fin(s.volts) ? s.volts : NaN }))));
  let dqMemo: RowDq | null = null;
  const rowDq = () => (dqMemo ??= sweepRows(log, live));
  // markRowValidity's rule (ocvTempValid with the frozen runs and the temperature annotations), with the
  // annotations read from the sweep instead of scanned per row.
  let validMemo: boolean[] | null = null;
  const rowValid = () => (validMemo ??= (() => {
    const rs = runs();
    const dq = rowDq();
    const tBit = PURPOSE_BIT.temperature;
    return log.map((s, i) => (dq.purposes[i] & tBit) === 0 && ocvTempValid({ tempC: s.temp_c, atS: s.epoch_s, runs: rs }).valid);
  })());
  const cal = [...(d.calibration?.[dev] ?? [])].sort((a, b) => a.read_at - b.read_at);
  const timeline = firmwareTimeline(dev, (d.estimator[dev] ?? []).map((r) => ({ read_at: r.read_at, firmware: r.firmware ?? null })));
  let lagMemo: LagPoint[] | null = null;
  let restsMemo: ReturnType<typeof buildRests> | null = null;
  const tempInvalidAt = (e: number) => excludedAt(live, dev, e, 'temperature');
  const firstShunt = cal.find((c) => fin(c.shunt_micro_ohm))?.shunt_micro_ohm ?? null;
  const bats = d.batteries.filter((b) => dv.vehicle_id != null && b.vehicle_id === dv.vehicle_id)
    .sort((a, b) => (b.installed_at ?? 0) - (a.installed_at ?? 0));
  return {
    dev, anns, live, log, rowDq, rowValid, runs, cal, timeline,
    lag: () => (lagMemo ??= lagTempSeries(log.map((s) => ({ epoch_s: s.epoch_s, temp_c: s.temp_c, volts: s.volts })), live, { deviceId: dev })),
    rests: () => (restsMemo ??= buildRests({
      log: log.map((s) => ({ epoch_s: s.epoch_s, volts: s.volts, amps: s.amps, temp_c: s.temp_c })), board: [], stored: [], reads: [],
      tempInvalidAt,
    }).slice().sort((a, b) => a.startS - b.startS)),
    offsetCalAt: (t) => {
      const k = lowerBound(cal, t + 1, (c) => c.read_at) - 1;
      const c = k >= 0 ? cal[k] : null;
      if (!c) return { deviceId: dev, shuntMicroOhm: firstShunt, zeroed: false };
      return {
        // ⚠️ A FORCED ZERO IS NOT A ZERO (socCharge.snapshotZeroed, OPEN_WORK E38 review 119-1): the per-row band follows it too.
        deviceId: dev, shuntMicroOhm: c.shunt_micro_ohm ?? firstShunt, zeroed: snapshotZeroed(c), zeroTempC: c.zero_temp_c,
        itcCountsPerC: c.itc_counts_per_c ?? null, shuntVerified: c.shunt_verified == null ? null : c.shunt_verified === 1,
      };
    },
    chargeCalAt: (t) => chargeCalFromSnapshots(cal.filter((c) => c.read_at <= t), dev),
    batteryAt: (t) => {
      if (!fin(t)) return bats[0] ?? null;
      return bats.find((b) => (b.installed_at == null || b.installed_at <= t) && (b.removed_at == null || b.removed_at > t)) ?? null;
    },
    tempValidAt: (t, tempC) => ocvTempValid({ tempC, atS: t, runs: runs(), annotations: live, deviceId: dev }).valid,
  };
}

/**
 * The instant from which a crank (and a stored reading) can belong to battery `b`: DB.attributionStart's
 * rule on the batteries in the export - the latest removed_at of the vehicle's OTHER batteries, null for
 * a vehicle's first battery. fleetHealth starts the SOC gate's stored anchors here (B4.5 review: the
 * export used installed_at, a user-picked day that can be null on a second battery).
 */
function attributionStartOf(d: ExportInput, b: Battery | null): number | null {
  if (!b) return null;
  let t: number | null = null;
  for (const o of d.batteries) {
    if (o.id === b.id || o.vehicle_id !== b.vehicle_id || !fin(o.removed_at)) continue;
    if (t == null || o.removed_at > t) t = o.removed_at;
  }
  return t;
}

/** What the export knows about one crank after grading it as fleetHealth does. */
interface CrankGrade {
  c: Crank;
  marked: GradedCrank;
  battery: Battery | null;
  /** The temperature a normalisation may use: finite, not frozen, not refused by the data-quality layer. */
  t: number | null;
  dqFlags: number;
  kinds: DqKind[];
  refusal: MeasurementRefusal | null;
  /** Why the derived columns are blank, or null when the crank is admitted. */
  reason: string | null;
  refusalKinds: string;
  rApp: number | null;
  admitted: boolean;
  r25Cdr: number | null;
  r25Arr: number | null;
  cca: number | null;
  qCdr: Qualified | null;
  qArr: Qualified | null;
  qCca: Qualified | null;
  rawExcluded: string;
  /** Why the crank's recorded temperature is not a measurement (tempNotMeasured), or null. */
  tempWhy: string | null;
  captureRev: number | null;
  captureRevSource: string | null;
  lag: LagResult | null;
  restClass: RestClass;
}

/** Refusals that mean the crank's temperature itself cannot normalise anything. */
const TEMP_REFUSALS: readonly string[] = ['dq-temperature', 'temp-frozen', 'no-temperature', 'temp-implausible'];

/**
 * Why a crank's recorded temperature is not a measurement, or null when it is - judged on the
 * temperature ALONE, whatever refusal comes first (B4.5 review round 2). measurementRefusal returns only
 * its first reason, and temp-implausible sits after rest-uncertain, no-start, current-clipped, the dq
 * setup/rail/boot refusals and rest-too-low, so a REST_UNCERTAIN crank at 60 °C beside a 25 °C log
 * was "refused rest-uncertain" and its temperature then normalised the C30 unadmitted columns. A
 * no-battery crank never runs measurementRefusal at all. The same conditions as refusalCore's
 * temperature gates, in one place: a missing or non-finite tempC, a data-quality kind that refuses the
 * temperature (TEMP_FROZEN, TEMP_STUCK_REPORTED, the bench...), the log's frozen-sensor mark, and a
 * reading more than TEMP_IMPLAUSIBLE_C from the pre-crank median of at least TEMP_IMPLAUSIBLE_MIN_ROWS
 * rows. too-cold is NOT here: a sub-zero reading is a measurement the CDR does not grade.
 */
export function tempNotMeasured(m: Pick<GradedCrank, 'tempC' | 'tempFrozen' | 'dqKinds' | 'preTempMedianC' | 'preTempRows'>): string | null {
  if (m.tempC == null || !fin(m.tempC)) return 'no-temperature';
  const dqTemp = (m.dqKinds ?? []).filter(isDqKind).filter((k) => dqRefusalFor(k) === 'dq-temperature');
  if (dqTemp.length) return `dq-temperature (${dqTemp.join(';')})`;
  if (m.tempFrozen) return 'temp-frozen';
  const med = m.preTempMedianC;
  if (fin(med) && (m.preTempRows ?? 0) >= TEMP_IMPLAUSIBLE_MIN_ROWS && Math.abs(m.tempC - med) > TEMP_IMPLAUSIBLE_C) {
    return 'temp-implausible';
  }
  return null;
}

/**
 * Grade every crank of one device exactly as fleetHealth does (B3.3): the
 * data-quality kinds covering it (TEM-1), the pre-crank temperature (SOH-5),
 * the rest class (SOH-7), the capture revision (TEM-8), and the SOC gate on
 * the battery's stored rested readings plus the log reading before each
 * crank the stored ones leave below the gate (R3). Pure.
 */
function gradeCranks(d: ExportInput, ctx: DeviceCtx, cranks: readonly Crank[]): { grades: CrankGrade[]; anchors: Map<string, RestedAnchor[]> } {
  const { dev, live, log } = ctx;
  const hours = (d.rollups[dev] ?? []).map((h) => ({ hour_s: h.hour_s, v_max: h.v_max, a_min: h.a_min ?? null, a_max: h.a_max ?? null, n: h.n ?? 0 }));
  const tempHours = (d.rollups[dev] ?? []).map((h) => ({ hour_s: h.hour_s, temp_avg: h.temp_avg, n: h.n ?? 0 }));
  const timeFaults = timeFaultsOf(live, dev);
  const deviceCranks = cranks.map((c) => ({ seq: c.seq, epochS: c.epochS }));
  const restRows = log.map((s) => ({ epoch_s: s.epoch_s, volts: s.volts, amps: s.amps }));
  const batteryOf = (c: Crank) => (c.batteryId ? d.batteries.find((b) => b.id === c.batteryId) ?? null : null);

  // E34: the gap to the board's previous crank (markCrankContext's prevStartGapS), from every crank of the device
  // (the archive pages through all of them), so a loaded start is admitted here as on the phone.
  const gaps = withStartGaps(cranks, deviceCranks);
  const marked: GradedCrank[] = cranks.map((c, i) => {
    const m: GradedCrank = { ...c, dqKinds: c.dqKinds ?? dqKindsAt(live, dev, c.epochS), prevStartGapS: gaps[i].prevStartGapS };
    const t = c.epochS;
    if (fin(t) && log.length) {
      const pt = preCrankTemp(log, t);
      if (pt.medianC != null && pt.n >= TEMP_IMPLAUSIBLE_MIN_ROWS) { m.preTempMedianC = pt.medianC; m.preTempRows = pt.n; } else {
        const hr = preCrankTempFromRollups(tempHours, t, c.tempC ?? null);
        if (hr.medianC != null) { m.preTempMedianC = hr.medianC; m.preTempRows = hr.n; m.preTempSource = 'rollup'; } else { m.preTempMedianC = pt.medianC; m.preTempRows = pt.n; }
      }
    }
    m.restClass = c.restClass ?? (fin(t) && (log.length || hours.length) ? restedStart(c, restRows, { cranks: deviceCranks, hours, timeFaults }) : 'unknown');
    m.captureRev = c.captureRev != null ? c.captureRev : captureRevFor(c, ctx.timeline).rev;
    return m;
  });

  // The SOC gate's anchors, per battery: the stored rested readings of that battery (their temperature
  // judged by the log and the annotations, SOH-5), plus - for each crank they leave below the gate - the
  // settled reading of the rest it ended, from the 26 h of log before it (lib/crankAnchors, pure here).
  const anchors = new Map<string, RestedAnchor[]>();
  const ocvRows = (d.ocv[dev] ?? []).map((r) => ({ epoch_s: r.epoch_s, volts: r.volts, rested_s: r.rested_s, temp_c: r.temp_c }));
  const keyOf = (b: Battery | null) => b?.id ?? '';
  const anchorsFor = (b: Battery | null): RestedAnchor[] => {
    const k = keyOf(b);
    if (!anchors.has(k)) {
      const given = d.crankAnchors?.[dev];
      anchors.set(k, given ? [...given] : qualifiedRestedAnchors(ocvRows, attributionStartOf(d, b))
        .map((a) => ({ ...a, tempValid: a.tempC != null && ctx.tempValidAt(a.epochS, a.tempC) })));
    }
    return anchors.get(k)!;
  };
  const chemOf = (b: Battery | null): unknown => (b ? b.chemistry : null);
  if (!d.crankAnchors?.[dev]) {
    const found: { b: Battery | null; a: RestedAnchor }[] = [];
    for (let i = 0; i < cranks.length; i++) {
      const c = marked[i];
      const b = batteryOf(cranks[i]);
      if (!b || !fin(c.epochS) || !log.length) continue;
      // E34: a loaded start with no anchor reads the rest it ended as well (lib/crankAnchors).
      const why = measurementRefusal(c, chemOf(b), restedAnchorBefore(anchorsFor(b), c.epochS))?.reason;
      if (why !== 'below-soc-gate' && why !== 'loaded-no-anchor') continue;
      const lo = lowerBound(log, c.epochS - 26 * 3600, (s) => s.epoch_s);
      const hi = lowerBound(log, c.epochS, (s) => s.epoch_s);
      const slice: RestLogRow[] = log.slice(lo, hi).map((s) => ({ epoch_s: s.epoch_s, volts: s.volts, amps: s.amps, temp_c: s.temp_c }));
      if (!slice.length) continue;
      const r = preCrankRestReading(buildRests({
        log: slice, board: [], stored: [], reads: [], tempInvalidAt: (e) => excludedAt(live, dev, e, 'temperature'),
      }), c.epochS);
      if (r) {
        // ⚠️ JUDGED ON THE WHOLE LOG, NOT ONLY THE 26 h SLICE (B4.5 review). The app's anchors go through
        // markFrozenAnchors, which judges the temperature on the log either side of the reading - rows
        // AFTER the crank included - and the annotations. The slice alone could call a reading inside an
        // unannotated freeze a measurement, convert it, lift the 70 % gate and admit a crank the app
        // refuses as below-soc-gate. ctx.tempValidAt applies the whole log's frozen runs and the annotations.
        found.push({ b, a: {
          epochS: r.atS, volts: r.volts, tempValid: r.tempC != null && ctx.tempValidAt(r.atS, r.tempC),
          ...(r.tempC != null ? { tempC: r.tempC } : {}), ...(r.restedS != null ? { restedS: r.restedS, clockS: r.restedS } : {}),
        } });
      }
    }
    for (const f of found) anchorsFor(f.b).push(f.a);
  }

  const lagSeries = log.length ? ctx.lag() : [];
  const grades = cranks.map((c, i): CrankGrade => {
    const m = marked[i];
    const b = batteryOf(c);
    const e = c.epochS;
    const kinds = kindsAt(live, e);
    const t = fin(c.tempC) && !c.tempFrozen ? c.tempC : null;
    // The marked crank: a loaded start's R is from the change in current (E34), which needs its gap mark.
    const rApp = internalResistance(m);
    let refusal: MeasurementRefusal | null = null;
    let reason: string | null = null;
    if (notAStart(c)) reason = 'not-a-start';
    else if (!b) reason = 'no-battery';
    else {
      refusal = measurementRefusal(m, chemOf(b), restedAnchorBefore(anchorsFor(b), e));
      if (refusal) reason = refusal.reason;
      else if (rApp == null) reason = 'no-resistance';
      else if (t == null) reason = 'no-temperature';
    }
    if (notAStart(c) && b) refusal = measurementRefusal(m, chemOf(b), restedAnchorBefore(anchorsFor(b), e));
    const admitted = reason == null;
    // ⚠️ ORDER-INDEPENDENT (B4.5 review round 2): the refusal's first reason AND the temperature's own
    // verdict, so neither a refusal that comes before temp-implausible nor a crank with no battery (no
    // refusal at all) lets a temperature that is not a measurement normalise the unadmitted columns.
    const tempWhy = tempNotMeasured(m);
    const tempUsable = t != null && tempWhy == null && !(refusal && TEMP_REFUSALS.includes(refusal.reason));
    const derive = rApp != null && tempUsable;
    const r25Cdr = derive ? resistanceAt25C_Cdr(rApp!, t!) : null;
    const r25Arr = derive ? resistanceAt25C(rApp!, t!) : null;
    const cca = derive ? ccaFromResistance(rApp!, t!) : null;
    const domain = domainOf({ tempC: t, cca: b?.rated_cca, ah: b?.rated_ah, chem: b?.chemistry, device: dev });
    const qCdr = admitted && r25Cdr != null ? qualifyCrankR25(r25Cdr, t!, domain) : null;
    const qArr = admitted && r25Arr != null && r25Cdr != null ? qualifyCrankR25Arrhenius(r25Arr, r25Cdr, t!, domain) : null;
    const qCca = admitted && cca != null && r25Cdr != null ? qualifyCrankCca(cca, r25Cdr, t!, domain) : null;
    const rx: string[] = [];
    if (notAStart(c)) rx.push('not-a-start');
    // The board's r_int and cca_est on a partly recorded record come from a dip read part-way through the event.
    if (partlyRecorded(c)) rx.push('partly-recorded');
    if (c.flags & CFlag.CURRENT_CLIPPED) rx.push('current-clipped');
    if (fin(e)) for (const a of coveringAnnotations(live, dev, e, e, 'crank_r')) if (!rx.includes(a.kind)) rx.push(a.kind);
    const stored = c.captureRev != null;
    const tl = stored ? null : captureRevFor(c, ctx.timeline);
    return {
      c, marked: m, battery: b, t, dqFlags: fin(e) ? dqFlagsFor(live, dev, e) : 0, kinds, refusal, reason,
      refusalKinds: refusal && 'kinds' in refusal ? refusal.kinds.join(';') : '',
      rApp, admitted, r25Cdr, r25Arr, cca, qCdr, qArr, qCca, rawExcluded: rx.join(';'), tempWhy,
      captureRev: stored ? c.captureRev! : tl!.rev,
      captureRevSource: stored ? (c.captureRevSource ?? 'record') : tl!.source,
      lag: fin(e) && lagSeries.length ? lagFromSeries(lagSeries, e, live, { deviceId: dev }) : null,
      restClass: m.restClass ?? 'unknown',
    };
  });
  return { grades, anchors };
}

/** A resistance figure (qualified in mΩ) as an ohms cell. */
const ohmFig = (x: number) => ohm7(x / 1000);
const ccaFig = (x: number) => String(Math.round(x));
const pctFig = (x: number) => x.toFixed(1);
const voltFig = (x: number) => x.toFixed(4);

/** The figure cell plus its companions, for one row (value first, then the six companions appended later). */
function fig(q: Qualified | null, fmt: (x: number) => string, why = '') { return figureCells(q, fmt, why); }

/** Every provenance id that appears in a _terms cell, collected as the files are written. */
type IdSink = Set<string>;
const collect = (sink: IdSink, q: Qualified | null) => { if (q) for (const id of termIds(q)) sink.add(id); };

/** The health_pct figure of one SohResult, or why there is none. */
function healthWhy(s: ReturnType<typeof computeSoh>): string {
  if (s.q) return s.q.reason;
  // computeSoh says why in its factors (the first is the one that stopped it).
  const f = s.factors[0];
  return f ? `${f.label}: ${f.value}` : `no health figure (band ${s.band})`;
}

/**
 * The board's count at each estimator read, qualified as the home screen's tier 1 would be at that
 * read (socCharge.boardCountFromEstimator + boardCountQualified, B3.2): the window [read - age, read]
 * from the log, rows the dq layer excludes for 'charge' and rows whose temperature is not a measurement
 * carried as such, the calibration from the snapshots read by then, and no staleness (now = the read).
 * Before firmware 0.34.0 the board does not report how its count was anchored, so it is withheld with
 * that reason. One entry per row, in order.
 */
function boardCounts(ctx: DeviceCtx, dv: ExportInput['devices'][number], rows: readonly EstRow[]): Qualified[] {
  if (!rows.length) return [];
  // Only the reads whose firmware reports the anchor byte need the log at all.
  if (!rows.some((r) => r.anchor_byte != null && rawStateMeaning(r.firmware ?? dv.firmware ?? null).anchorByte)) {
    return rows.map((r) => withheldCharge(r.anchor_byte == null && rawStateMeaning(r.firmware ?? dv.firmware ?? null).anchorByte
      ? 'no anchor report was stored with this read'
      : 'the monitor\'s firmware does not report how its count was anchored (0.34.0 or later does)'));
  }
  const valid = ctx.rowValid();
  const dq = ctx.rowDq();
  const cBit = PURPOSE_BIT.charge;
  const countRows = ctx.log.map((s, i) => ({
    epoch_s: s.epoch_s, volts: s.volts, amps: s.amps, temp_c: s.temp_c, soc: s.soc,
    tempValid: valid[i], excluded: (dq.purposes[i] & cBit) !== 0,
  }));
  return rows.map((r) => {
    const fw = r.firmware ?? dv.firmware ?? null;
    if (r.anchor_byte == null || !Number.isInteger(r.anchor_byte)) {
      return withheldCharge(rawStateMeaning(fw).anchorByte
        ? 'no anchor report was stored with this read'
        : 'the monitor\'s firmware does not report how its count was anchored (0.34.0 or later does)');
    }
    const acc = accuracyRawFields(r.anchor_byte, r.flags ?? 0, fw);
    const age = rawStateMeaning(fw).anchorByte && fin(acc.anchorAgeMaxS) ? acc.anchorAgeMaxS : 0;
    const lo = lowerBound(countRows, r.read_at - age - 300, (s) => s.epoch_s);
    const hi = lowerBound(countRows, r.read_at + 301, (s) => s.epoch_s);
    const cal = ctx.offsetCalAt(r.read_at);
    const b = boardCountFromEstimator({
      row: r, firmware: fw, rows: countRows.slice(lo, hi), shuntMicroOhm: cal.shuntMicroOhm ?? null,
      anchorTempInvalid: (e, tC) => !ctx.tempValidAt(e, tC),
    });
    if (!b) return withheldCharge('no anchor report was stored with this read');
    const bat = ctx.batteryAt(r.read_at);
    const chem = bat && CHEMS.includes(bat.chemistry) ? bat.chemistry as Chemistry : null;
    if (chem == null) return withheldCharge('no OCV curve for this battery\'s chemistry');
    return boardCountQualified(b, {
      battery: bat, cal: ctx.chargeCalAt(r.read_at), chem, nowS: fin(b.socAtS) ? b.socAtS : r.read_at,
      domain: domainOf({ tempC: b.lastOcvTempC, cca: bat?.rated_cca, ah: bat?.rated_ah, chem, device: dv.device_id }),
    }).q;
  });
}

/**
 * The pre-B3.1 ocv_methods truth, kept one release for old_truth_error_mv: the mean of every reading
 * from 12 h on, corrected to 25 °C with the point tempco where the temperature is a measurement and
 * the raw volts where it is not (the old panel's rule, which B3.1 replaced with C20's measured12h).
 */
function oldTruth(points: readonly RestPoint[]): number | null {
  const late = points.filter((p) => p.t >= OCV_TARGET_MINUTES);
  if (!late.length) return null;
  return late.reduce((s, p) => s + (at25C(p) ?? p.volts), 0) / late.length;
}

/**
 * The health / eol `segment` cell (B4.5 review round 3). computeSoh's crankSegmentKey says 'null' for an
 * OTA ambiguity window (plan 4.3, C17: never pooled with a known segment) and '*' when no capture
 * revision was determined at all; the literal string 'null' in a CSV reads as a missing value.
 */
function segmentLabel(seg: string | null | undefined): string {
  if (seg == null) return '';
  if (seg === 'null') return 'ota-ambiguity';
  if (seg === '*') return 'undetermined';
  return seg;
}

/**
 * ocv_methods: why a fit row (power law, stretched, exponential) gave no number, in words (B4.5 review
 * round 3); the CDR rows already say it through cdrRefusalText. ocvEstimates sets 'temperature-invalid' on
 * a fit row (ocvFit fitPoints: more than OCV_25C_MAX_EXCLUDED_FRACTION of the quiet readings have no
 * measured temperature); the others are measured12h's, for any row that carries one.
 */
const FIT_REFUSAL_TEXT: Readonly<Record<string, string>> = {
  'temperature-invalid': `not computed: more than ${Math.round(OCV_25C_MAX_EXCLUDED_FRACTION * 100)} % of the rest's quiet readings have no `
    + `measured temperature (or fewer than ${OCV_FIT_MIN_POINTS} have one), so there is no 25 °C curve to fit`,
  'too-few-points': `not computed: fewer than ${OCV_FIT_MIN_POINTS} quiet readings from 5 minutes on to fit`,
  'rest-ends-in-window': 'the rest ended (or is still running) inside the window around 12 hours',
  'load-near-12h': 'a load came on near 12 hours, so the reading there is not a rest',
  'too-few-rows': 'too few quiet readings near 12 hours to take a median',
  'too-early': 'the rest has not reached 12 hours',
};

/** The ocv_methods rows that are least-squares fits (ocvFit ocvEstimates), and why one has no curve without a refusal. */
const FIT_METHOD_IDS: readonly string[] = ['power-25c', 'stretched-25c', 'exp-25c'];
const FIT_NO_CURVE_TEXT = `not computed: the fit found no curve (fewer than ${OCV_FIT_MIN_POINTS} quiet readings from 5 minutes on, `
  + 'or none of the trial curves fitted)';

/** "1 TEMP_FROZEN, 2 TEMP_INVALID, ..." from DQ_POLICY, for the README. */
function dqBitDoc(): string {
  return Object.entries(DQ_POLICY).filter(([, p]) => p.bit != null).map(([k, p]) => `${p.bit} ${k}`).join(', ');
}

/** The annotations.csv columns, in order. params is JSON; times are board epoch seconds (to_s null = open). */
export const ANNOTATION_COLUMNS = [
  'id', 'device_id', 'kind', 'bit', 'purposes', 'from_s', 'to_s', 'from_iso', 'to_iso', 'source', 'detector',
  'detector_version', 'params_json', 'note', 'retracted_at', 'created_at', 'updated_at',
] as const;

/**
 * ⚠️ A ROUTE REFUSAL (E48) DESCRIBES A PERSON'S DRIVE, NOT A BATTERY. Its row is in annotations.csv only when the drive
 * routes are selected (exportSelection: `locations` is off by default because an export gets emailed), and even then
 * without its fix list - a count instead. The README already says how many fixes were left out and why.
 */
function exportedAnnotation(a: DqAnnotation): DqAnnotation {
  if ((a.kind as string) !== ROUTE_REFUSAL_KIND || a.params == null) return a;
  const { fixes, ...rest } = a.params as Record<string, unknown>;
  return { ...a, params: Array.isArray(fixes) ? { ...rest, fixes_count: fixes.length } : rest };
}

function annotationsCsv(anns: readonly DqAnnotation[]): string {
  const lines = [row(...ANNOTATION_COLUMNS)];
  for (const a of anns) {
    const pol = isDqKind(a.kind) ? DQ_POLICY[a.kind] : null;
    lines.push(row(a.id, a.device_id, a.kind, pol?.bit ?? '', pol ? pol.purposes.join(';') : '', a.from_s, a.to_s,
      iso(a.from_s), a.to_s == null ? '' : iso(a.to_s), a.source, a.detector, a.detector_version,
      a.params == null ? '' : JSON.stringify(a.params), a.note, a.retracted_at, a.created_at, a.updated_at));
  }
  return lines.join('\n');
}

/**
 * qualifiers/README.txt, generated from qualifier.ts and provenance.ts: the tier sentences and bars,
 * every cap with its ceiling, reason and remedy, and every provenance entry - value, unit, kind,
 * citation, validated box, remedy - with the ids this archive's _terms cells use listed first.
 */
function qualifiersReadme(used: readonly string[]): string {
  const box = (b: (typeof PROVENANCE)[keyof typeof PROVENANCE]['validated']) => {
    if (!b) return '';
    const parts: string[] = [];
    if (b.tempC) parts.push(`temp ${b.tempC.lo}..${b.tempC.hi} C`);
    if (b.cca) parts.push(`CCA ${b.cca.lo}..${b.cca.hi}`);
    if (b.ah) parts.push(`Ah ${b.ah.lo}..${b.ah.hi}`);
    if (b.chem) parts.push(`chemistry ${b.chem.join('/')}`);
    if (b.devices) parts.push(`devices ${b.devices.join(', ')}`);
    return parts.join('; ');
  };
  const lines: string[] = [
    'BatteryBuddy export - what the qualifier columns mean',
    '',
    'Every derived figure <col> has, at the end of its row: <col>_tier, <col>_lo, <col>_hi (band edges in the',
    'column\'s unit), <col>_terms (the provenance ids below), <col>_caps and <col>_reason. A withheld figure is',
    'blank, with its reason.',
    '',
    'Tiers (best first). The tier is the LOWER of the bar tier on the larger half-width and every cap\'s ceiling.',
    '  Bars on the larger half-width - points (charge %, health %, resting volts in points of the local OCV slope):',
    `  ${TIER_BARS.points.join(' / ')}; relative (CCA, resistance, amps, amp-hours): ${TIER_BARS.relative.map((x) => +(x * 100).toFixed(4)).join(' / ')} % of the value.`,
    '  Wider than the last bar: withheld.',
    ...TIER_ORDER.map((t) => `  ${t.padEnd(10)} ${TIER_TEXT[t]}`),
    '',
    'Caps (ceiling: reason. To improve: remedy)',
    ...CAPS.map((c) => `  ${c.padEnd(26)} ${CAP_CEILING[c]}: ${CAP_TEXT[c].reason}. ${CAP_TEXT[c].remedy}`),
    '',
    'Combination: terms in one correlated group add linearly per side (a sigma counted at 2 sigma), groups by',
    'root-sum-square (JCGM 100:2008, section 5.1).',
    // B4.8 review round 4: generated from qualifier.ts LINEAR_FALLBACK, so the README never says
    // root-sum-square for a quantity whose band qualify() builds as a linear sum.
    ...(LINEAR_FALLBACK.length
      ? [`Linear fallback (plan D1: these failed their synthetic coverage bar at root-sum-square): ${LINEAR_FALLBACK.join(', ')} -`,
        '  for these quantities every term and group adds linearly per side; no root-sum-square across groups.']
      : []),
    '',
    `Provenance ids used in this archive: ${used.length ? used.join(', ') : 'none'}`,
    '',
    'Every provenance id (value unit, kind; citation; validated box; to improve)',
  ];
  const order = [...used.filter((u) => (PROVENANCE_IDS as readonly string[]).includes(u)),
    ...PROVENANCE_IDS.filter((p) => !used.includes(p))];
  for (const id of order) {
    const p = PROVENANCE[id as keyof typeof PROVENANCE];
    const v = typeof p.value === 'object' ? JSON.stringify(p.value) : String(p.value);
    lines.push(`  ${id}`, `    ${v} ${p.unit}, ${p.kind}${p.n != null ? `, n = ${p.n}` : ''}`, `    ${p.citation}`);
    const b = box(p.validated);
    if (b) lines.push(`    validated on: ${b}`);
    if (p.remedy) lines.push(`    to improve: ${p.remedy}`);
  }
  return lines.join('\n') + '\n';
}

/** E45: why a stored fix is not in locations/*.csv, as the README says it. */
const LOCATION_EXCLUDED_WHY: Record<'not-car' | 'known' | 'retired' | 'another-car', string> = {
  'not-car': "the board's own log shows the car parked through the whole session: the phone left in another vehicle",
  known: "a session the E44 audit found the board's log shows parked throughout: the phone left in another vehicle",
  retired: 'recorded after the board left this car, with no engine run in its log',
  'another-car': 'a phone\'s route judged another car\'s (E48): it drove while the board\'s log showed the car parked, '
    + 'or was kilometres from the phone that was with the car, or its timing did not match the engine run; where the two '
    + 'phones\' fixes could not be told apart, every fix of that span is left out, this car\'s too',
};

export function buildExport(sel: ExportSelection, d: ExportInput): ZipEntry[] {
  const out: ZipEntry[] = [];
  const wantedVehicles = d.vehicles.filter(
    (v) => !sel.vehicleIds.length || sel.vehicleIds.includes(v.id) || d.mergedVehicleIds?.includes(v.id));
  const wantedIds = new Set(wantedVehicles.map((v) => v.id));
  // A chosen vehicle's board that has moved on counts as that vehicle's here, in the filter and in the files' names.
  const allDevices = d.devices.map((dv) => {
    const on = d.movedBoards?.[dv.device_id]?.vehicleId;
    return on && wantedIds.has(on) ? { ...dv, vehicle_id: on } : dv;
  });
  const devices = allDevices.filter((dv) => !dv.vehicle_id || wantedIds.has(dv.vehicle_id));
  // Built once over EVERY device, in listDevices order, so a device's stem
  // does not change with which vehicles happen to be selected.
  const stems = deviceStems(allDevices, d.vehicles);
  const nameFor = (deviceId: string) => stems.get(deviceId) ?? slug(deviceId);

  const counts: string[] = [];
  /** Things the manifest cannot express: a file NOT written, and why. */
  const notes: string[] = [];
  // ⚠️ THE WHOLE BOARD, NOT ONLY THIS VEHICLE'S PART OF IT: an export retains everything, and samples and readings are kept per
  // board. So it says where this vehicle's part stops. Each crank row names its own battery.
  for (const [deviceId, m] of Object.entries(d.movedBoards ?? {})) {
    if (!wantedIds.has(m.vehicleId)) continue;
    notes.push(`Board ${deviceId} has gone on to another vehicle. Its rows after ${new Date(m.lastCrankS * 1000).toISOString()}, its last start on the vehicle chosen here, belong to that vehicle.`);
  }
  // B4.5: one context per device (its annotations, log, validity, calibration), built once, and one
  // grading of ALL its cranks (not only the selected range): the rest class, the anchors and the
  // health history need the cranks around the ones written.
  const ctxMemo = new Map<string, DeviceCtx>();
  const ctxOf = (dv: ExportInput['devices'][number]): DeviceCtx => {
    let c = ctxMemo.get(dv.device_id);
    if (!c) { c = deviceCtx(d, dv); ctxMemo.set(dv.device_id, c); }
    return c;
  };
  const gradeMemo = new Map<string, ReturnType<typeof gradeCranks>>();
  const gradesOf = (dv: ExportInput['devices'][number]) => {
    let g = gradeMemo.get(dv.device_id);
    if (!g) { g = gradeCranks(d, ctxOf(dv), d.cranks[dv.device_id] ?? []); gradeMemo.set(dv.device_id, g); }
    return g;
  };
  /** Every provenance id written in a _terms cell (qualifiers/README.txt lists them). */
  const idsUsed: IdSink = new Set();
  const add = (name: string, body: string, n: number) => {
    out.push(textEntry(name, body));
    counts.push(`${name}  ${n} row${n === 1 ? '' : 's'}`);
  };

  if (has(sel, 'vehicles')) {
    const lines = [row('id', 'name', 'make', 'model', 'year', 'vin', 'plate', 'archived')];
    for (const v of wantedVehicles) {
      lines.push(row(v.id, v.name, v.make, v.model, v.year, v.vin, v.plate, iso(v.archived_at)));
    }
    add('vehicles.csv', lines.join('\n'), wantedVehicles.length);
  }

  if (has(sel, 'batteries')) {
    const bs = d.batteries.filter((b) => wantedIds.has(b.vehicle_id));
    // removed_at is what splits one vehicle's cranks between its batteries.
    const lines = [row('id', 'vehicle_id', 'chemistry', 'rated_cca', 'rated_ah',
                       'group_size', 'brand', 'installed_at_iso', 'baseline_resistance_ohm',
                       'removed_at_iso')];
    for (const b of bs) {
      lines.push(row(b.id, b.vehicle_id, b.chemistry, b.rated_cca, b.rated_ah,
                     b.group_size, b.brand, iso(b.installed_at), b.baseline_resistance,
                     iso(b.removed_at)));
    }
    add('batteries.csv', lines.join('\n'), bs.length);
  }

  // ⚠️ ALWAYS WRITTEN WHEN A DEVICE IS IN SCOPE, NOT A SELECTABLE KIND. It is
  // the provenance of every per-device file: bucket_ms, i_at_vmin and the
  // phase timings are blank on old firmware and populated on new, the zero
  // state decides whether a current can be believed, and the clock pair is
  // what a reader needs to place a board timestamp. Without it none of that
  // is recoverable from the archive (W2-071).
  if (devices.length) {
    const lines = [row('device_id', 'vehicle_id', 'file_stem', 'label', 'firmware', 'hardware',
                       'transport', 'zeroed', 'last_error_code', 'reset_reason',
                       'replaced_at_iso', 'clock_epoch_s', 'clock_uptime_ms')];
    for (const dv of devices) {
      // The pairing as it is, whichever vehicle this file set is named after.
      const pairedTo = d.devices.find((x) => x.device_id === dv.device_id)?.vehicle_id ?? null;
      lines.push(row(dv.device_id, pairedTo, nameFor(dv.device_id), dv.label, dv.firmware,
        dv.hardware, dv.transport, dv.zeroed == null ? '' : (dv.zeroed === 1 ? 1 : 0),
        dv.last_error_code,
        resetReasonLabel(dv.last_error_code ?? 0, dv.firmware).label,
        iso(dv.replaced_at), dv.clock_epoch_s, dv.clock_uptime_ms));
    }
    add('devices.csv', lines.join('\n'), devices.length);

    // ⚠️ AND THE CALIBRATION HISTORY BESIDE IT (W1-051). devices.csv says
    // whether the board is zeroed NOW; a current read last month was taken
    // under whatever zero existed then. One row per Config read lets a reader
    // place every amp figure against the zero, trims and ADC integrity state
    // it was measured under. Written whenever any device in scope has a row.
    const cal = devices.flatMap((dv) => (d.calibration?.[dv.device_id] ?? []).map((c) => ({ dv, c })));
    if (cal.length) {
      const cl = [row('device_id', 'file_stem', 'read_at_iso', 'read_at', 'calibrated_at_iso',
        'volts_calibrated', 'zeroed', 'zero_temp_C', 'shunt_micro_ohm', 'v_gain_ppm', 'v_offset_uv',
        'zero_counts', 'crc_proven', 'crc_enforced', 'crc_bad', 'reinits', 'temp_trim_C')];
      for (const { dv, c } of cal) {
        cl.push(row(dv.device_id, nameFor(dv.device_id), iso(c.read_at), c.read_at, iso(c.calibrated_at),
          c.volts_calibrated, c.zeroed, c.zero_temp_c, c.shunt_micro_ohm, c.v_gain_ppm, c.v_offset_uv,
          c.zero_counts, c.crc_proven, c.crc_enforced, c.crc_bad, c.reinits, c.temp_trim_c ?? null));
      }
      add('calibration.csv', cl.join('\n'), cal.length);
    }
  }

  // A crank's own battery, by its attribution - never "the vehicle's newest",
  // which is what batteryHistory's installed_at DESC order made the old
  // lookup return for every crank of a two-battery vehicle.
  const ratedFor = (batteryId: string | null | undefined) =>
    batteryId ? d.batteries.find((b) => b.id === batteryId)?.rated_cca ?? null : null;

  if (has(sel, 'cranks')) {
    for (const dv of devices) {
      const wanted = (d.cranks[dv.device_id] ?? [])
        .filter((c) => inRange(sel, c.epochS))
        .filter((c) => !sel.crankSeqs || sel.crankSeqs.includes(c.seq));
      if (!wanted.length) continue;
      const { grades } = gradesOf(dv);
      const gradeOf = new Map(grades.map((g) => [g.c, g]));
      const lines = [row(
        // --- as measured, straight off the device -------------------------
        'seq', 'epoch_iso', 'uptime_ms', 'v_rest_V', 'v_min_V', 'v_max_V',
        'i_peak_A', 'i_at_vmin_A', 'i_max_A', 'duration_ms', 'temp_C',
        'r_int_ohm_RAW', 'sample_count', 'bucket_ms', 'pre_points',
        'flags', 't_vmin_ms', 't_ipeak_ms', 't_recover_ms', 't_catch_ms',
        // --- derived, each next to the assumption behind it ---------------
        'r_int_at25_arrhenius_ohm', 'r_int_at25_cdr_ohm',
        'cca_est_device', 'cca_from_r_arrhenius',
        // --- which battery it was, and that battery's rating -------------
        'battery_id', 'rated_cca',
        // --- B4.5, APPENDED so every column above keeps its position -------
        'dq_flags', 'dq_kinds', 'refusal_reason', 'gate_refusal', 'refusal_kinds', 'r_int_raw_excluded',
        'r_app_ohm', 'cca_from_r_cdr',
        ...companionHead('r_int_at25_arrhenius_ohm'), ...companionHead('r_int_at25_cdr_ohm'),
        ...companionHead('cca_from_r_arrhenius'), ...companionHead('cca_from_r_cdr'),
        'r25_cdr_unadmitted', 'cca_from_r_cdr_unadmitted',
        'capture_rev', 'capture_rev_source', 'rest_class', 'pre_temp_median_C',
        't_lag3h_c', 't_lag3h_refusal', 'thermally_settled',
        // APPENDED: the number the BOARD gave the crank. Equal to seq, except for
        // a start a renumbered board took under a number already held (crankKey.ts).
        'board_seq',
        // APPENDED (E34): 1 when the crank is a LOADED start (sohEstimation.loadedStart): its REST_UNCERTAIN came
        // from a steady load before the starter, so r_app_ohm takes dI from that load and it is graded.
        'loaded_start',
      )];
      for (const c of wanted) {
        const g = gradeOf.get(c)!;
        // r_int is null when the board could not measure one: a blank cell, never 0.
        // ⚠️ KEPT AS RECORDED, AND FLAGGED (B2.2 hand-off): the board's own r_int is the raw record, so it
        // is never blanked here - r_int_raw_excluded names every reason it is not a measurement
        // (not a start, a clipped current, a data-quality window that excludes crank_r: the 10-18
        // ground test, a rail, a boot burst), and dq_flags carries the bits.
        const r = c.rInt != null && c.rInt > 0 ? c.rInt : null;
        // ⚠️ DERIVED COLUMNS ONLY FOR AN ADMITTED CRANK (plan B4.5): every measurementRefusal, a record
        // that is not a start, and a crank with no battery leave them blank with the reason. They are
        // computed from internalResistance (the app's one resistance, SOH-14), not the board's r_int.
        // ⚠️ NO TEMPERATURE, NO NORMALISATION (X-07): a missing, frozen or refused temperature never
        // gives an "at25" value, admitted or not.
        const why = g.reason ?? '';
        const arr = fig(g.qArr, ohmFig, why);
        const cdr = fig(g.qCdr, ohmFig, why);
        const cca = fig(g.qCca, ccaFig, why);
        for (const q of [g.qArr, g.qCdr, g.qCca]) collect(idsUsed, q);
        // C30: the values the gate refused, in columns that say so, for analysis only - never in an
        // admitted column. Not for a temperature that cannot normalise anything, and not where the crank's
        // resistance itself is excluded (r_int_raw_excluded: not a start, a clipped current, a window that
        // excludes crank_r such as the 10-18 ground test) - there the app's own R is blank too, and the
        // raw v_rest / v_min / i_at_vmin it would come from stay on the row.
        const rExcluded = g.rawExcluded !== '';
        const unadmitted = !g.admitted && g.r25Cdr != null && !rExcluded;
        const lagC = g.lag?.tempC ?? null;
        const settled = thermallySettled(g.t, lagC);
        lines.push(row(
          c.seq, iso(c.epochS), c.uptimeMs, c.vRest, c.vMin, c.vMax,
          c.iPeak, c.iAtVmin, c.iMax, c.durationMs, c.tempC,
          r, c.sampleCount, c.bucketMs, c.prePoints,
          c.flags, c.tVminMs, c.tIpeakMs, c.tRecoverMs, c.tCatchMs,
          arr.value, cdr.value,
          // The board writes 0 for "not computed" (no r_int): blank, never 0 (B4.5 review round 2).
          r != null && fin(c.ccaEst) && c.ccaEst > 0 ? c.ccaEst : '',
          // DEPRECATED (one release): the historical name of cca_from_r_cdr; the same value and qualifier.
          cca.value,
          c.batteryId ?? '', ratedFor(c.batteryId),
          g.dqFlags, g.kinds.join(';'), g.reason ?? '', g.refusal?.reason ?? '', g.refusalKinds, g.rawExcluded,
          g.rApp != null && !rExcluded ? ohm7(g.rApp) : '', cca.value,
          ...arr.companions, ...cdr.companions, ...cca.companions, ...cca.companions,
          unadmitted ? ohm7(g.r25Cdr!) : '', unadmitted && g.cca != null ? g.cca : '',
          g.captureRev ?? '', g.captureRevSource ?? '', g.restClass,
          fin(g.marked.preTempMedianC) ? g.marked.preTempMedianC.toFixed(2) : '',
          lagC != null ? lagC.toFixed(2) : '', g.lag?.refusal ?? (g.lag ? '' : 'no-log'), bit01(settled),
          boardSeqOf(c.seq),
          bit01(loadedStart(g.marked)),
        ));
      }
      add(`cranks/${nameFor(dv.device_id)}.csv`, lines.join('\n'), wanted.length);

      /* ---- the health history and the end of life, per battery (SOH-14, B4.5) ---- *
       * One row per admitted crank: the headline as it stood when that crank entered it, with its
       * qualifier. computeSoh does its own gating; it is given the battery's marked cranks in the
       * 45-day window (headlineWindow) and the same anchors the crank file graded with. */
      // Not for an export of chosen cranks (the crank screen's): the history is about the battery.
      if (sel.crankSeqs) continue;
      const { anchors } = gradesOf(dv);
      const byBattery = new Map<string, CrankGrade[]>();
      for (const g of grades) if (g.battery) byBattery.set(g.battery.id, [...(byBattery.get(g.battery.id) ?? []), g]);
      const hl = [row('battery_id', 'crank_seq', 'epoch_iso', 'health_pct', 'band', 'headline_set', 'basis',
        'cranks_usable', 'segment', 'r25_median_ohm', 'as_of_iso', 'caption', ...companionHead('health_pct'),
        // B4.5 review: the dq bits of the entering crank, and the union over every crank of the headline
        // window the figure was computed from (a window that holds a ground-test crank says so).
        'dq_flags', 'window_dq_flags')];
      const el = [row('battery_id', 'status', 'reason', 'eol_months', 'slope_pct_per_yr', 'se_pct_per_yr', 't',
        'n_days', 'span_days', 'segment', 'at_threshold_now', ...companionHead('eol_months'),
        // B4.5 review: every live annotation overlapping the span of the battery's cranks the trend reads.
        'dq_flags')];
      const gradeOfMarked = new Map(grades.map((g) => [g.marked, g]));
      let nh = 0;
      let ne = 0;
      const spanFlags = (cs: readonly GradedCrank[]): number | '' => {
        const es = cs.map((c) => c.epochS).filter(fin);
        return es.length ? flagsOverlap(ctxOf(dv).live, Math.min(...es), Math.max(...es)) : '';
      };
      for (const [bid, gs] of byBattery) {
        const b = gs[0].battery!;
        const desc = gs.map((g) => g.marked).sort((a, z) => ((z.epochS ?? 0) - (a.epochS ?? 0)) || (z.seq - a.seq));
        const group = b.group_size ? findGroup(b.group_size) : null;
        // E45 (d): the learned new-battery reference, as fleetHealth takes it (every crank of the battery, re-cranks
        // against every crank of the board).
        const learned = learnedReference({
          cranks: desc, chemistry: b.chemistry as Chemistry, installedAt: b.installed_at,
          replacedAtS: attributionStartOf(d, b), anchors: anchors.get(b.id) ?? [],
          deviceCranks: grades.map((x) => ({ seq: x.marked.seq, epochS: x.marked.epochS })),
        });
        const base = {
          learnedReference: learned,
          ratedCca: b.rated_cca, chemistry: b.chemistry as Chemistry, baselineResistance: b.baseline_resistance,
          installedAt: b.installed_at, restedOcv: anchors.get(b.id) ?? [],
          ratedCcaSource: (b.rated_cca_source ?? null) as Parameters<typeof computeSoh>[0]['ratedCcaSource'],
          groupRange: group ? { ccaMin: group.ccaMin, ccaMax: group.ccaMax } : null,
          ratedAh: b.rated_ah, deviceId: dv.device_id,
          ratingStandard: (b.rating_standard ?? null) as Parameters<typeof computeSoh>[0]['ratingStandard'],
        };
        const entering = gs.filter((g) => g.admitted && fin(g.c.epochS) && inRange(sel, g.c.epochS))
          .sort((a, z) => (a.c.epochS! - z.c.epochS!) || (a.c.seq - z.c.seq));
        for (const g of entering) {
          const t = g.c.epochS!;
          const upTo = desc.filter((c) => fin(c.epochS) && c.epochS <= t);
          const win = headlineWindow(upTo, t);
          const s = computeSoh({ ...base, cranks: win, legacyCranks: upTo.slice(0, HEADLINE_CRANK_WINDOW), now: t });
          const h = fig(s.q, pctFig, healthWhy(s));
          collect(idsUsed, s.q);
          const winFlags = win.reduce((f, c) => f | (gradeOfMarked.get(c)?.dqFlags ?? dqFlagsFor(ctxOf(dv).live, dv.device_id, c.epochS ?? NaN)), 0);
          hl.push(row(bid, g.c.seq, iso(t), h.value, s.band, s.headlineSet ?? '', s.basis, s.cranksUsable, segmentLabel(s.segment),
            s.resistance != null ? ohm7(s.resistance) : '', iso(s.asOfEpochS), s.caption ?? '', ...h.companions,
            g.dqFlags, winFlags));
          nh++;
        }
        const nowS = Math.floor(d.generatedAt.getTime() / 1000);
        const w = wearTrend(desc, {
          rRef: b.baseline_resistance, ratedCca: b.rated_cca, chemistry: b.chemistry as Chemistry,
          anchors: anchors.get(b.id) ?? [], nowS, boundaries: boundaries(ctxOf(dv).live, dv.device_id),
        });
        const eq = eolMethods({ wear: w }).find((m) => m.id === 'wear-trend')?.qualified ?? null;
        const e = fig(eq, (x) => x.toFixed(1), w.reason);
        collect(idsUsed, eq);
        el.push(row(bid, w.status, w.reason, e.value, w.slopePctPerYr?.toFixed(2) ?? '', w.sePctPerYr?.toFixed(2) ?? '',
          w.t?.toFixed(2) ?? '', w.nDays, w.spanDays.toFixed(1), segmentLabel(w.segment), w.status === 'published' ? bit01(w.atThresholdNow) : '',
          ...e.companions, spanFlags(desc)));
        ne++;
      }
      if (nh) add(`health/${nameFor(dv.device_id)}.csv`, hl.join('\n'), nh);
      if (ne) add(`eol/${nameFor(dv.device_id)}.csv`, el.join('\n'), ne);
    }
  }

  if (has(sel, 'waveforms') || has(sel, 'graphs')) {
    for (const dv of devices) {
      const ws = (d.waveforms[dv.device_id] ?? [])
        .filter((w) => !sel.crankSeqs || sel.crankSeqs.includes(w.seq));
      const meta = d.cranks[dv.device_id] ?? [];
      // The graded crank, matched BY OBJECT as the crank file's gradeOf is (seq can repeat across a reset).
      const gradeByCrank = has(sel, 'graphs') && meta.length ? new Map(gradesOf(dv).grades.map((g) => [g.c, g])) : null;
      for (const w of ws) {
        const c = meta.find((x) => x.seq === w.seq);
        if (c && !inRange(sel, c.epochS)) continue;
        const stem = `${nameFor(dv.device_id)}-crank-${crankFileStem(w.seq)}`;
        if (has(sel, 'waveforms')) {
          // ⚠️ THE POINT'S OWN tMs, NOT THE INDEX TIMES A BUCKET. The bucket
          // DOUBLES once the 8192-point buffer fills, so a crank over ~2.1 s is
          // decimated partway through and index x bucket drifts from real time
          // from that moment on. tMs is what the decoder computed from the
          // device's own axis; bucket_ms is emitted beside it so a reader can
          // see the resolution without having to infer it.
          const lines = [row('point', 't_ms', 'volts', 'amps', 'bucket_ms')];
          w.points.forEach((p, i) => lines.push(row(i, p.tMs, p.volts, p.amps, c?.bucketMs ?? '')));
          add(`waveforms/${stem}.csv`, lines.join('\n'), w.points.length);
        }
        if (has(sel, 'graphs')) {
          // Everything the crank screen shows, ON the chart — this is the
          // difference between a picture of a squiggle and a measurement.
          // ⚠️ THE CHART CARRIES THE SAME FLAGS AS THE CRANK FILE (B4.5 review round 2). It printed the
          // board's r_int, its CCA estimate and the temperature bare, so graphs/<stem>-crank-79.svg said
          // 0.712 mΩ and 7665 A for a record that is not a start, and #85-94 (real starts inside the 10-18
          // ground test, at the frozen 19.6 °C) a plausible ~5.5 mΩ and 19.6 °C: a wrong number that looks
          // right. Now: a resistance the crank file flags (r_int_raw_excluded) and the CCA the board
          // derived from it are NOT printed, the reasons are; a temperature that is not a measurement
          // (tempNotMeasured) is not printed either; the data-quality windows covering the crank and the
          // refusal, if any, are written on the chart.
          const rated = ratedFor(c?.batteryId);
          const g = c ? gradeByCrank?.get(c) ?? null : null;
          const live = ctxOf(dv).live;
          const windows = g ? g.kinds.map((k) => `${k} (${DQ_POLICY[k].purposes.join(', ')})`) : [];
          out.push(textEntry(`graphs/${stem}.svg`, waveformSvg(w.points, stem, {
            epochIso: iso(c?.epochS), tempC: c?.tempC ?? null,
            vRest: c?.vRest, vMin: c?.vMin, iPeak: c?.iPeak,
            iAtVmin: c?.iAtVmin ?? null, durationMs: c?.durationMs,
            rIntOhm: c?.rInt ?? undefined, ccaEst: c?.ccaEst, ratedCca: rated,
            ...(g ? {
              rIntExcluded: g.rawExcluded || null,
              tempNotMeasured: g.tempWhy === 'no-temperature' ? null : g.tempWhy,
              dqWindows: windows.length ? windows.join('; ') : null,
              refusal: g.reason,
              currentExcluded: fin(c?.epochS) && excludedAt(live, dv.device_id, c!.epochS, 'current'),
            } : {}),
          })));
        }
      }
    }
  }

  if (has(sel, 'ocv')) {
    for (const dv of devices) {
      // ⚠️ SORTED ASCENDING HERE, ON A COPY. DB.listOcv returns NEWEST first
      // and sync and the store depend on that, so the query stays as it is.
      // Fed straight through, the chart labelled the newest reading 'first'
      // and a battery losing charge over four days read as one recovering
      // (W2-066).
      const rows = (d.ocv[dv.device_id] ?? []).filter((r) => inRange(sel, r.epoch_s))
        .sort((a, b) => a.epoch_s - b.epoch_s);
      if (!rows.length) continue;
      // soc_method names the OCV -> SoC curve that produced soc_device_pct. A
      // stored soc is never recomputed, so a row written before the BCI table
      // (soc_method NULL) is the superseded curve and is labelled as such.
      const ctx = ctxOf(dv);
      const lines = [row('epoch_iso', 'volts_RAW', 'temp_C', 'rested_s', 'soc_device_pct',
                         'soc_method',
                         // --- B4.5, appended ---------------------------------------------------------
                         'dq_flags', 'source', 'temp_valid', 'implied_soc_pct', 'v_abs_unc_mv',
                         'ocv_temp_band_mv_lo', 'ocv_temp_band_mv_hi', 'soc_band_pts_lo', 'soc_band_pts_hi',
                         'rest_clock_s',
                         ...companionHead('implied_soc_pct'))];
      // The log's rests, oldest first, for the rest clock below (only when this export holds the log).
      const logRests = ctx.log.length ? ctx.rests() : [];
      for (const r of rows) {
        // ⚠️ THE IMPLIED PERCENTAGE IS THE QUALIFIED ONE (B3.1 qualifiedReading), never a bare table
        // lookup: a temperature that is not a measurement withholds it; a 65-minute board result is capped
        // `board-65-prediction`. soc_device_pct beside it is what the device stored, unqualified.
        // ⚠️ THE REST CLOCK IS THE SHORTER OF THE BOARD'S COUNT AND THE LOG'S (B4.5 review round 2). The
        // board's quiet clock can OVERCOUNT: 7402's board-12h row at 2026-09-26T07:08:14 says rested_s
        // 43200, and the log shows 22,350 s (6.2 h) since the engine stop. Where the log holds the stop
        // (an engineOff rest starting at or before the reading, not ended by the engine before it), the
        // clock is min(rested_s, epoch_s - stop) - never longer than either, so the settling term is
        // never narrower than the evidence allows; otherwise rested_s as stored.
        const restOf = (() => {
          let best: (typeof logRests)[number] | null = null;
          for (const x of logRests) { if (x.startS <= r.epoch_s) best = x; else break; }
          if (!best || !best.engineOff) return null;
          if (best.endedByEngine && best.lastLogS != null && r.epoch_s > best.lastLogS + 120) return null;
          return best;
        })();
        const parkedS = restOf && fin(r.rested_s) ? Math.min(r.rested_s, r.epoch_s - restOf.startS) : null;
        // E45: from firmware 0.47.0 the board's 12-hour row carries its quiet time (43,140 s and up, with no
        // upper limit), so it is matched by restReadings.isBoard12hRestedS - +-60 s of 43,200 for older or
        // unknown firmware, as before.
        const source: ReadingSource = isPhoneSocMethod(r.soc_method) ? 'phone'
          : isBoard65RestedS(r.rested_s) ? 'board-65'
          : isBoard12hRestedS(r.rested_s, r.firmware) ? 'board-12h' : 'phone';
        const tValid = ctx.tempValidAt(r.epoch_s, r.temp_c);
        const b = ctx.batteryAt(r.epoch_s);
        const chem = b && CHEMS.includes(b.chemistry) ? b.chemistry as Chemistry : null;
        const qr = qualifiedReading(r.volts, {
          source, parkedS, quietS: r.rested_s, restedS: r.rested_s, tempValid: tValid, tempC: r.temp_c,
          voltsCalibrated: voltsCalibratedAt(ctx.chargeCalAt(r.epoch_s), r.epoch_s), chemistry: chem, isEma: false,
          domain: domainOf({ tempC: tValid ? r.temp_c : null, cca: b?.rated_cca, ah: b?.rated_ah, chem, device: dv.device_id }),
        });
        // ⚠️ A READING THE DATA-QUALITY LAYER EXCLUDES FOR 'ocv' QUOTES NO PERCENTAGE (plan 4.2, B4.5
        // review): MULTISTREAM_WINDOW, CLOCK_UNRELIABLE, INTERLEAVED, BOOT_BURST and BENCH exclude the
        // OCV purpose, and none of the first two touches the temperature test above.
        // B4.5 review round 3: judged over the REST the reading summarises, not only its instant - the
        // longer of the board's rested_s and the clock used (never shorter than either), so a window that
        // covered part of the rest but not its end still withholds the percentage.
        const restSpanS = Math.max(fin(r.rested_s) ? r.rested_s : 0, fin(qr.clockS) ? qr.clockS : 0);
        const atKinds = [...new Set(coveringAnnotations(ctx.live, dv.device_id, r.epoch_s, r.epoch_s, 'ocv').map((a) => a.kind))];
        const restOnly = [...new Set(coveringAnnotations(ctx.live, dv.device_id, r.epoch_s - restSpanS, r.epoch_s, 'ocv').map((a) => a.kind))]
          .filter((k) => !atKinds.includes(k));
        const ocvWhy = atKinds.length
          ? `the reading lies in a window excluded for OCV (${atKinds.join(';')})`
            + (restOnly.length ? `; the rest behind it also overlaps ${restOnly.join(';')}` : '')
          : restOnly.length ? `the rest behind the reading overlaps a window excluded for OCV (${restOnly.join(';')})` : null;
        const socQ = ocvWhy != null ? withheldCharge(ocvWhy, qr.socQ.caps) : qr.socQ;
        const s = fig(socQ, pctFig, socQ.reason);
        collect(idsUsed, socQ);
        const vq = qr.voltsQ;
        const vUnc = vq.value != null && vq.lo != null && vq.hi != null ? Math.max(vq.value - vq.lo, vq.hi - vq.value) * 1000 : null;
        const tc = tempcoTerm(tValid ? r.temp_c : null, qr.clockS == null ? null : qr.clockS / 3600).terms[0];
        const shown = s.value !== '' && socQ.value != null && socQ.lo != null && socQ.hi != null;
        lines.push(row(iso(r.epoch_s), r.volts, r.temp_c, r.rested_s, pct(r.soc),
                       r.soc_method ?? 'legacy-table',
                       dqFlagsFor(ctx.live, dv.device_id, r.epoch_s), source, tValid ? 1 : 0, s.value,
                       vUnc != null ? vUnc.toFixed(1) : '',
                       tc ? (tc.lo * 1000).toFixed(1) : '', tc ? (tc.hi * 1000).toFixed(1) : '',
                       shown ? (socQ.value! - socQ.lo!).toFixed(1) : '', shown ? (socQ.hi! - socQ.value!).toFixed(1) : '',
                       qr.clockS ?? '',
                       ...s.companions));
      }
      add(`ocv/${nameFor(dv.device_id)}.csv`, lines.join('\n'), rows.length);
      // The same readings as a labelled chart, when graphs were asked for.
      if (has(sel, 'graphs')) {
        out.push(textEntry(`graphs/${nameFor(dv.device_id)}-resting-voltage.svg`,
                           // B4.5 review round 2: a temperature that is not a measurement (the frozen 19.625 °C
                           // rows on 733a) is not printed beside a reading on the chart.
                           ocvSvg(rows.map((r) => ({ ...r, tempValid: ctx.tempValidAt(r.epoch_s, r.temp_c) })),
                                  `${nameFor(dv.device_id)} — resting voltage`)));
      }
    }
  }

  if (has(sel, 'samples')) {
    for (const dv of devices) {
      const rows = (d.samples[dv.device_id] ?? []).filter((r) => inRange(sel, r.epoch_s));
      if (!rows.length) continue;
      const ctx = ctxOf(dv);
      const valid = ctx.rowValid();
      const dq = ctx.rowDq();
      const idxOf = new Map<Sample, number>(ctx.log.map((s, i) => [s, i]));
      const curBit = PURPOSE_BIT.current;
      // B4.5: dq_flags / fault (every live annotation covering the row), current_implausible (the current
      // is excluded there, or the B4.7 guard refuses it), temp_valid (B1.6) and the current-offset band at
      // the row's own calibration and temperature (bands.ts currentOffsetBandA: the never-zeroed board's
      // offset is in every amps cell until `zero` is run).
      const lines = [row('epoch_iso', 'volts', 'amps', 'temp_C', 'soc_pct',
        'dq_flags', 'fault', 'current_implausible', 'temp_valid', 'i_offset_unc_ma')];
      for (const r of rows) {
        const i = idxOf.get(r);
        const tv = i != null && valid[i];
        const cal = ctx.offsetCalAt(r.epoch_s);
        const implausible = (i != null ? (dq.purposes[i] & curBit) !== 0 : excludedAt(ctx.live, dv.device_id, r.epoch_s, 'current'))
          || isImplausibleCurrentSample(r.volts, r.amps, cal.shuntMicroOhm ?? null);
        lines.push(row(iso(r.epoch_s), r.volts, r.amps, r.temp_c, pct(r.soc),
          i != null ? dq.flags[i] : dqFlagsFor(ctx.live, dv.device_id, r.epoch_s),
          i != null ? dq.kinds[i] : kindsAt(ctx.live, r.epoch_s).join(';'), implausible ? 1 : 0, tv ? 1 : 0,
          (currentOffsetBandA(cal, tv ? r.temp_c : null).a * 1000).toFixed(0)));
      }
      add(`samples/${nameFor(dv.device_id)}.csv`, lines.join('\n'), rows.length);

      // The gaps in the file above, so a hole can be read as "not measured"
      // rather than as "nothing happened".
      const le = d.linkEvents?.[dv.device_id] ?? [];
      if (le.length) {
        // reset_reason / uptime_ms on an 'up' tell a reboot from a radio drop:
        // esp_reset_reason() as the board reported it (blank = not reported).
        // The crash report (firmware 0.29+) beside it says which task starved
        // and where each was: a number AND its name, so the file reads without
        // the app and a renumbering would show as a mismatch, not a relabel.
        const ll = [row('epoch_s', 'iso', 'event', 'reason', 'reset_reason', 'uptime_ms',
          'crash_flags', 'starved_task', 'loop_phase', 'ble_phase', 'sampler_phase', 'bulk_op',
          'exc_pc', 'coredump_stale', 's_since_connect', 's_since_bulk')];
        for (const e of le) {
          const f = e.crash_flags ?? null;
          const named = (v: number | null | undefined, name: (n: number) => string) =>
            (v == null ? null : `${v} ${name(v)}`);
          ll.push(row(e.epoch_s, iso(e.epoch_s), e.event, e.reason, e.reset_reason, e.uptime_ms,
            f,
            f == null ? null : starvedFromFlags(f),
            named(e.loop_phase, loopPhaseName), named(e.ble_phase, blePhaseName),
            named(e.sampler_phase, samplerPhaseName), named(e.bulk_op, bulkOpName),
            e.exc_pc == null ? null : `0x${(e.exc_pc >>> 0).toString(16).padStart(8, '0')}`,
            f == null || e.exc_pc == null ? null : (f & CRASH_FLAG.COREDUMP_STALE ? 1 : 0),
            e.ds_since_connect == null ? null : e.ds_since_connect / 10,
            e.ds_since_bulk == null ? null : e.ds_since_bulk / 10));
        }
        add(`samples/${nameFor(dv.device_id)}-link.csv`, ll.join('\n'), le.length);
      }
    }
  }

  if (has(sel, 'rollups')) {
    for (const dv of devices) {
      const rows = (d.rollups[dv.device_id] ?? []).filter((r) => inRange(sel, r.hour_s));
      if (!rows.length) continue;
      // hour_s raw beside the ISO form, so an undated bucket (hour_s 0, from
      // before the board's clock was set) is visible as a 0 rather than a
      // blank, and n says how many samples each hour summarises (W2-075).
      const live = ctxOf(dv).live;
      // dq_flags: the OR over every annotation overlapping the hour (an hour that holds one faulted
      // minute is flagged: its averages include it).
      const lines = [row('hour_iso', 'hour_s', 'n', 'v_min', 'v_max', 'v_avg',
                         'a_min', 'a_max', 'a_avg', 'temp_avg_C', 'soc_avg_pct', 'dq_flags')];
      for (const r of rows) {
        lines.push(row(iso(r.hour_s), r.hour_s, r.n, r.v_min, r.v_max, r.v_avg,
                       r.a_min, r.a_max, r.a_avg, r.temp_avg, pct(r.soc_avg),
                       flagsOverlap(live, r.hour_s, r.hour_s + 3599)));
      }
      add(`rollups/${nameFor(dv.device_id)}.csv`, lines.join('\n'), rows.length);
    }
  }

  if (has(sel, 'estimator')) {
    for (const dv of devices) {
      const rows = (d.estimator[dv.device_id] ?? []).filter((r) => inRange(sel, r.read_at));
      if (!rows.length) continue;
      // ⚠️ THE GAINS ARE SPLIT INTO COLUMNS HERE even though they are stored
      // as JSON. A spreadsheet cannot plot a JSON array, and watching a gain
      // converge over weeks is the main reason to have kept this series.
      const lines = [row('read_at_iso', 'anchored', 'trip_chg_As', 'trip_dsg_As',
        'gain_chg_cold', 'gain_chg_cool', 'gain_chg_mild', 'gain_chg_warm',
        'gain_dsg_cold', 'gain_dsg_cool', 'gain_dsg_mild', 'gain_dsg_warm',
        'last_ocv_volts', 'last_ocv_temp_C', 'last_ocv_iso', 'last_ocv_rested_s',
        // The CDR's three windows and the fit through them, beside whichever
        // value was actually used. When a rest runs past 12 hours both the
        // prediction and the truth are on the row, which is what makes the
        // 0.3% claim checkable on real data.
        'ocv_method', 'ocv_v0_5to25min', 'ocv_v1_25to45min', 'ocv_v2_45to65min',
        'ocv_extrapolated', 'ocv_prediction_error_mV',
        'state_saved_iso', 'reboots', 'rated_cca',
        // The board's park integrals, raw. ⚠️ E52 (OPEN_WORK.md, Chris 2026-12-05): no park_quiescent_mean_mA - the
        // computed parked draw (-park_rest_as / park_rest_seconds) is not exported, because the parked current cannot be
        // measured: the current channel's zero offset (up to ±200 mA through the 100 µΩ shunt) is as large as the draw.
        // The integrals it was divided from stay, with the offset caveat at the top of the README.
        'park_as', 'park_seconds', 'park_rest_as', 'park_rest_seconds',
        'park_rest_semantics', 'park_open',
        // --- B4.5, appended. The 0.34 anchor report, blank (never 0 or false) where the
        // firmware does not report it (rawStateMeaning), and the board's count qualified.
        'dq_flags', 'firmware', 'anchor_kind', 'anchor_age_max_s', 'current_refused', 'ocv_unanchored',
        'itc_counts_per_c', 'capacity_ah', 'board_count_soc_pct', ...companionHead('board_count_soc_pct'),
        // --- B4.5 review round 3, appended: the dq bits over the span each INTEGRAL on the row covers
        // (estimatorSpans), each ending at the read. dq_flags is the read instant's bits OR all three.
        'park_dq_flags', 'park_span_from_iso', 'trip_dq_flags', 'trip_span_from_iso', 'count_dq_flags', 'count_span_from_iso')];
      const four = (j: string | null) => {
        try { const a = JSON.parse(j ?? '[]'); return [0, 1, 2, 3].map((i) => a?.[i] ?? ''); }
        catch { return ['', '', '', '']; }
      };
      const ctx = ctxOf(dv);
      const counts = boardCounts(ctx, dv, rows);
      // Over EVERY read of the device, oldest first - a date range must not cut the walk back short.
      const spans = estimatorSpans([...(d.estimator[dv.device_id] ?? [])].filter((r) => fin(r.read_at)).sort((a, b) => a.read_at - b.read_at));
      const fromIso = (lo: number | null) => (lo == null ? '' : lo === -Infinity ? 'unbounded' : iso(lo));
      for (const [k, r] of rows.entries()) {
        const fw = r.firmware ?? dv.firmware ?? null;
        const reported = rawStateMeaning(fw).anchorByte && r.anchor_byte != null && Number.isInteger(r.anchor_byte);
        const acc = reported ? accuracyRawFields(r.anchor_byte as number, r.flags ?? 0, fw) : null;
        const statusKnown = acc != null && r.flags != null;
        const itc = ctx.offsetCalAt(r.read_at).itcCountsPerC;
        const bc = fig(counts[k], pctFig, counts[k].reason);
        collect(idsUsed, counts[k]);
        // Only meaningful once a 12-hour reading has superseded a fit for the
        // same rest; blank otherwise rather than a misleading zero.
        const err = (r.ocv_method === 2 && r.ocv_extrapolated != null && r.last_ocv_volts != null)
          ? ((r.last_ocv_volts - r.ocv_extrapolated) * 1000).toFixed(1) : '';
        // ⚠️ THE INTEGRALS ARE FLAGGED OVER THE TIME THEY INTEGRATE, NOT AT THE READ (B4.5 review round 3).
        // Park and trip: estimatorSpans. The board's count (board_count_soc_pct) runs from its anchor: the
        // earlier of last_ocv_epoch and read - anchor_age_max_s where reported; never anchored, or neither
        // reported, reaches back past the first read.
        const sp = spans.get(r) ?? { parkLo: null, tripLo: null };
        const countLos = [
          ...(r.anchored && fin(r.last_ocv_epoch) && r.last_ocv_epoch > 0 ? [r.last_ocv_epoch] : []),
          ...(r.anchored && fin(acc?.anchorAgeMaxS) ? [r.read_at - (acc!.anchorAgeMaxS as number)] : []),
        ];
        const countLo = countLos.length ? Math.min(...countLos) : -Infinity;
        const parkF = flagsOverSpan(ctx.live, sp.parkLo, r.read_at);
        const tripF = flagsOverSpan(ctx.live, sp.tripLo, r.read_at);
        const countF = flagsOverSpan(ctx.live, countLo, r.read_at);
        const dqRow = dqFlagsFor(ctx.live, dv.device_id, r.read_at) | (parkF || 0) | (tripF || 0) | (countF || 0);
        lines.push(row(iso(r.read_at), r.anchored ? 1 : 0, r.trip_chg_as, r.trip_dsg_as,
          ...four(r.gains_chg), ...four(r.gains_dsg),
          r.last_ocv_volts, r.last_ocv_temp_c, iso(r.last_ocv_epoch), r.last_ocv_rested_s,
          OCV_METHOD[r.ocv_method ?? 0] ?? r.ocv_method,
          r.ocv_v0, r.ocv_v1, r.ocv_v2, r.ocv_extrapolated, err,
          iso(r.state_saved_at), r.reboots, r.rated_cca,
          r.park_as, r.park_seconds, r.park_rest_as, r.park_rest_seconds,
          // ⚠️ 'rectified' UNLESS THE BOARD SAID 'net'. Before 0.28 park_rest_as
          // counted discharge passes only, so its mean is an UPPER BOUND that
          // noise inflates; 0.28 integrates both signs. Not reported is read
          // as rectified, the direction that refuses to accuse the car.
          r.park_rest_net === 1 ? 'net' : 'rectified',
          r.park_open == null ? '' : (r.park_open ? 1 : 0),
          dqRow, fw ?? '',
          acc?.anchorKind ?? '', acc?.anchorAgeMaxS ?? '',
          statusKnown ? bit01(acc!.currentRefused) : '', statusKnown ? bit01(acc!.ocvUnanchored) : '',
          fin(itc) ? itc : '', r.capacity_ah ?? '', bc.value, ...bc.companions,
          parkF, fromIso(sp.parkLo), tripF, fromIso(sp.tripLo), countF, fromIso(countLo)));
      }
      add(`estimator/${nameFor(dv.device_id)}.csv`, lines.join('\n'), rows.length);

      /* ---- soc_band.csv: the charge figure's band W, hour by hour, and every term (SOC-6, B4.5) ---- *
       * The board's count at the newest RawState read of each hour that has one (boardCountQualified, the
       * home card's tier 1). W is the larger half-width; each term's contribution to each side is its own
       * column. Withheld hours carry the reason and no number. */
      const byHour = new Map<number, number>();
      rows.forEach((r, k) => byHour.set(Math.floor(r.read_at / 3600) * 3600, k));
      const termCols = new Map<string, true>();
      for (const k of byHour.values()) for (const t of counts[k].terms) termCols.set(t.id, true);
      const ids = [...termCols.keys()];
      const bl = [row('hour_iso', 'hour_s', 'read_at_iso', 'source', 'soc_pct', 'w_lo_pts', 'w_hi_pts', 'w_pts',
        ...companionHead('soc_pct'), 'dq_flags', ...ids.flatMap((id) => [`term_${id}_lo_pts`, `term_${id}_hi_pts`]))];
      for (const [h, k] of [...byHour.entries()].sort((a, b) => a[0] - b[0])) {
        const q = counts[k];
        const f = fig(q, pctFig, q.reason);
        const shown = f.value !== '' && q.value != null && q.lo != null && q.hi != null;
        const wl = shown ? q.value! - q.lo! : null;
        const wh = shown ? q.hi! - q.value! : null;
        const contrib = (id: string, side: 'lo' | 'hi') => {
          const ts = q.terms.filter((t) => t.id === id);
          if (!ts.length) return '';
          const v = ts.reduce((s, t) => s + (t.kind === 'sigma' ? 2 : 1) * Math.abs(t[side]), 0);
          return Number.isFinite(v) ? v.toFixed(2) : 'inf';
        };
        bl.push(row(iso(h), h, iso(rows[k].read_at), 'board-count', f.value,
          wl != null ? wl.toFixed(1) : '', wh != null ? wh.toFixed(1) : '', wl != null ? Math.max(wl, wh!).toFixed(1) : '',
          ...f.companions, dqFlagsFor(ctx.live, dv.device_id, rows[k].read_at), ...ids.flatMap((id) => [contrib(id, 'lo'), contrib(id, 'hi')])));
      }
      add(`soc_band/${nameFor(dv.device_id)}.csv`, bl.join('\n'), byHour.size);

      /* ---- the OCV method scoreboard --------------------------------- *
       * ⚠️ ONE ROW PER REST PER METHOD, WITH THE TRUTH BESIDE IT WHERE THE
       * REST WAS LONG ENOUGH. Chris asked for several OCV algorithms so they
       * could be compared "to see which one is more accurate" - that question
       * is answered in a spreadsheet over a season of parks, not on a screen
       * during one. `measured_12h_v` is blank until a rest runs past twelve
       * hours, and a blank there is the honest state: nothing to score against
       * yet, rather than a zero that would flatter every method equally. */
      // ⚠️ BUILT FROM THE SLOW LOG. With no samples for this device there is
      // nothing to find rests in, and the file's absence used to be silent.
      const samplesHere = d.samples[dv.device_id] ?? [];
      if (!samplesHere.length) {
        notes.push(`ocv_methods/${nameFor(dv.device_id)}.csv not built: this export holds no `
          + 'slow log (samples) for this device, and the rests it scores are found in the slow log.');
      }
      const rests = allRests(samplesHere);
      if (rests.length) {
        // ⚠️ THE CDR WORKINGS ARE APPENDED, NOT INSERTED. Existing columns
        // keep their positions so a spreadsheet built on this file still
        // reads. They are filled on the two CDR rows only: the three window
        // averages and sample counts, what the formula gave on them, and the
        // gate that refused it. `cdr_formula_v` is filled even on a refused
        // rest, while `ocv_12h_v_at_25c` and `error_mv` stay blank there - the
        // refused number is evidence for argument, never a scored prediction.
        //
        // ⚠️ B4.5: THE PUBLISHED VALUE AND THE METHOD'S OWN ANSWER ARE SEPARATE COLUMNS. `value_v` (and
        // the historical `ocv_12h_v_at_25c`, kept one release) is the row's figure as B3.1 qualifies it
        // (methodsRest.qualifyOcvRow), blank when the qualifier withholds it, with its reason;
        // `method_answer_v` is what the method computed whether or not it would be published - the
        // scoreboard needs it to score every method on every rest - and it is NEVER a published figure.
        // error_mv pairs the published value with the truth in its own space (raw with raw, 25 °C with
        // 25 °C); method_error_mv does the same for the method's answer. error_vs_25c_truth_mv scores
        // EVERY row against the 25 °C truth (C20 measured12h) - the raw CDR row included, which is how
        // the CDR's own method compares with the 25 °C yardstick (B1.7 hand-off) - and old_truth_error_mv
        // keeps the pre-B3.1 truth (the mean from 12 h on) for one release.
        const ll = [row('rest_started_iso', 'rest_minutes', 'method', 'ocv_12h_v_at_25c',
                        'fit_rms_mv', 'measured_12h_v', 'error_mv',
                        'cdr_v0', 'cdr_v0_n', 'cdr_v1', 'cdr_v1_n', 'cdr_v2', 'cdr_v2_n',
                        'cdr_formula_v', 'cdr_refusal', 'cdr_refusal_text',
                        // --- B4.5, appended ---------------------------------------------------------
                        'space', 'truth_space', 'value_v', 'method_answer_v', 'method_error_mv',
                        'measured_12h_raw_v', 'measured_12h_25c_v', 'error_vs_25c_truth_mv',
                        'old_truth_v', 'old_truth_error_mv', 'cdr_formula_status', 'dq_flags',
                        ...companionHead('value_v'))];
        const ctx = ctxOf(dv);
        for (const r of rests) {
          const mins = r.points[r.points.length - 1].t;
          const est = ocvEstimates(r.points);
          const b = ctx.batteryAt(r.startedAt);
          const chem = b && CHEMS.includes(b.chemistry) ? b.chemistry as Chemistry : null;
          const qctx = { voltsCalibrated: voltsCalibratedAt(ctx.chargeCalAt(r.startedAt), r.startedAt), chem };
          const raw12 = est.find((x) => x.role === 'truth' && x.space === 'raw')?.volts ?? null;
          const c12 = est.find((x) => x.role === 'truth' && x.space === '25c')?.volts ?? null;
          const old = oldTruth(r.points);
          const flags = flagsOverlap(ctx.live, r.startedAt, r.startedAt + Math.round(mins * 60));
          const mv = (a: number | null | undefined, z: number | null | undefined) => (a != null && z != null ? ((a - z) * 1000).toFixed(1) : '');
          // B3.1: two truth rows (raw, 25 °C); each method's error is against the truth IN ITS OWN SPACE
          // (truthFor), so the raw CDR row is never scored against a 25 °C truth, or the reverse.
          for (const e of est) {
            if (e.role === 'truth') continue;
            const truth = truthFor(est, e)?.volts ?? null;
            const q = qualifyOcvRow(e, mins, qctx);
            // The method's own refusal is the reason when it gave no number (figureCells prefers it over
            // qualify's generic 'no value'); a CDR row says it as the scoreboard's refusal text.
            // B4.5 review round 3: a fit row's refusal code in words, and a row with no number and no
            // refusal says why too (ocvEstimates maps a fit's 'too-few-points' to no refusal), never
            // qualify's bare 'no value'.
            const why = e.cdr?.refusal ? cdrRefusalText(e.cdr.refusal, e.space === 'raw', e.cdr.windows)
              : e.refusal ? (FIT_REFUSAL_TEXT[e.refusal] ?? e.refusal)
              : e.volts != null ? ''
              : fin(e.needsMinutes) && mins < e.needsMinutes ? `the rest is shorter than the ${e.needsMinutes} minutes this method needs`
              : FIT_METHOD_IDS.includes(e.id) ? FIT_NO_CURVE_TEXT : '';
            const v = fig(q, voltFig, why);
            collect(idsUsed, q);
            const published = v.value === '' ? null : e.volts;
            const w = e.cdr;
            // ⚠️ ocv_12h_v_at_25c IS BLANK ON A RAW ROW (B1.7 hand-off, B4.5 review round 2): a column named
            // at_25c never carries a terminal value that was not corrected to 25 °C. The raw CDR row's
            // figure stays in value_v (and method_answer_v), with space = raw.
            ll.push(row(iso(r.startedAt), mins.toFixed(1), e.id,
              e.space === 'raw' ? '' : v.value, e.fitRmsMv?.toFixed(2) ?? '',
              truth?.toFixed(4) ?? '',
              mv(published, truth),
              ...cdrCells(e.cdr, e.space === 'raw'),
              e.space, truthFor(est, e)?.space ?? e.space, v.value, e.volts?.toFixed(4) ?? '', mv(e.volts, truth),
              raw12?.toFixed(4) ?? '', c12?.toFixed(4) ?? '', mv(e.volts, c12),
              old?.toFixed(4) ?? '', mv(e.volts, old),
              !w ? '' : w.refusal ? `not used: ${w.refusal}` : (w.formulaVolts != null ? 'used' : ''),
              flags, ...v.companions));
          }
        }
        // Rows WRITTEN - one per rest per method - not rests (W2-073).
        add(`ocv_methods/${nameFor(dv.device_id)}.csv`, ll.join('\n'), ll.length - 1);
      }

      /* ---- ocv_projection/<device>.csv: the 6-hour projection on every rest (OCV-2, B4.5) ---- *
       * Every rest scored, refused or not, prequentially (each judged only on the rests whose 12-hour
       * voltage was measured before it reached 6 h, as the app runs it). ⚠️ THE FORMULA VALUE OF A
       * REFUSED ROW IS ONLY EVER IN `formula_not_used_v`, and only after refusals 7-8 (C19: never after
       * 'slope-not-falling'); `projected_12h_v` is the accepted, qualified value or blank. */
      if (samplesHere.length) {
        const ctxP = ctxOf(dv);
        const prests = ctxP.rests();
        if (prests.length) {
          const projs = projectionsForRests(prests, { annotations: ctxP.live, deviceId: dv.device_id });
          const pl = [row('rest_started_iso', 'rest_start_s', 'engine_off', 'stop_gap_s', 'refusal', 'refusal_text',
            'projected_12h_v', 'band_mv', 'formula_not_used_v', 'ema_6h_v', 'ema_5h_v', 'slope_mv_per_h', 'temp_6h_C',
            'disturbance_class', 'neighbours_n', 'neighbours_rms_mv', 'neighbours_max_abs_mv',
            'measured_12h_raw_v', 'error_mv', 'current_flags', 'dq_flags', ...companionHead('projected_12h_v'))];
          prests.forEach((rest, i) => {
            const p = projs[i];
            const b = ctxP.batteryAt(rest.startS);
            const chem = b && CHEMS.includes(b.chemistry) ? b.chemistry as Chemistry : null;
            const q = qualifiedProjection(p, {
              voltsCalibrated: voltsCalibratedAt(ctxP.chargeCalAt(rest.startS), rest.startS),
              domain: domainOf({ tempC: p.tempAtH, cca: b?.rated_cca, ah: b?.rated_ah, chem, device: dv.device_id }),
            });
            const v = fig(q, voltFig, p.refusal ? PROJECTION_REFUSAL_TEXT[p.refusal] : '');
            collect(idsUsed, q);
            const notUsed = p.refusal != null && PROJECTION_SHOW_FORMULA_ON.includes(p.refusal) && p.formulaVolts != null;
            const v12 = restV12(rest);
            const endS = rest.rows.length ? rest.rows[rest.rows.length - 1].epoch_s : rest.startS;
            pl.push(row(iso(rest.startS), rest.startS, rest.engineOff ? 1 : 0, rest.stopGapS ?? '', p.refusal ?? '',
              p.refusal ? PROJECTION_REFUSAL_TEXT[p.refusal] : '',
              v.value, p.bandV != null ? (p.bandV * 1000).toFixed(1) : '', notUsed ? p.formulaVolts!.toFixed(4) : '',
              p.emaAtH?.toFixed(4) ?? '', p.emaBack?.toFixed(4) ?? '',
              p.slopeVPerH != null ? (p.slopeVPerH * 1000).toFixed(2) : '', p.tempAtH?.toFixed(2) ?? '',
              p.disturbanceClass ?? '', p.neighbours?.n ?? '',
              p.neighbours ? (p.neighbours.rmsV * 1000).toFixed(1) : '', p.neighbours ? (p.neighbours.maxAbsV * 1000).toFixed(1) : '',
              v12?.toFixed(4) ?? '', v.value !== '' && v12 != null ? ((p.volts! - v12) * 1000).toFixed(1) : '',
              p.currentFlags.join(';'), flagsOverlap(ctxP.live, rest.startS, endS), ...v.companions));
          });
          add(`ocv_projection/${nameFor(dv.device_id)}.csv`, pl.join('\n'), prests.length);
        }
      }
    }

    /* ---- charge_now.csv: the phone's own count as it was persisted (SOC-7, B3.2), qualified ---- *
     * One row per device the phone has a persisted count for. The legacy top-level SocState fields (the
     * alert path, D51) are not figures and are not exported here. */
    const withState = devices.filter((dv) => d.socState?.[dv.device_id]);
    if (withState.length) {
      const cl = [row('device_id', 'file_stem', 'saved_at_iso', 'count_anchored', 'count_anchor_kind', 'count_anchor_iso',
        'count_quiet_s', 'count_since_anchor_s', 'count_gap_s', 'count_refused_s', 'count_soc_pct', ...companionHead('count_soc_pct'),
        // Appended after the companions (B4.5 review): the dq bits of every live annotation overlapping
        // [anchor, saved_at] - the window the count integrated over - and the unchecked gap's start.
        'dq_flags', 'gap_unverified_from_iso')];
      for (const dv of withState) {
        const { state: loaded, savedAtS, unverifiedFromS } = d.socState![dv.device_id];
        const ctx = ctxOf(dv);
        // ⚠️ THE UNCHECKED GAP TRAVELS WITH THE COUNT (C5, B4.5 review). decodeCount never restores
        // gapUnverifiedFromS; loadPersistedSocState returns it beside the state. Dropped, a count whose gap
        // may hold a drive nobody has looked for (a connect that dropped before its first sync - the ~13 s
        // board resets) was published here while the home card withholds it.
        const unverified = unverifiedFromS != null && Number.isFinite(unverifiedFromS) && unverifiedFromS > 0 ? unverifiedFromS : null;
        const state: SocState | null = loaded?.count && unverified != null
          ? { ...loaded, count: { ...loaded.count, gapUnverifiedFromS: unverified } }
          : loaded;
        const atS = savedAtS ?? Math.floor(d.generatedAt.getTime() / 1000);
        const b = ctx.batteryAt(atS);
        const chem = b && CHEMS.includes(b.chemistry) ? b.chemistry as Chemistry : null;
        const c = state?.count;
        // ⚠️ A SEED COUNT'S READING IS RE-JUDGED HERE, AS fleetCharge RE-JUDGES IT ON EVERY READ (B3.2 review
        // round 4, B4.5 review): a seed12h count's anchor temperature is judged on the whole log and the
        // annotations (ctx.tempValidAt). Refused or unjudgeable withholds the figure; the row stays.
        const seedTempOk = !(c?.anchored && c.anchorKind === 'seed12h') || (
          c.anchorTempValid !== false && fin(c.anchorEpochS) && fin(c.anchorTempC)
          && ctx.tempValidAt(c.anchorEpochS, c.anchorTempC));
        const q = chem == null
          ? withheldCharge('no OCV curve for this battery\'s chemistry')
          : !seedTempOk
            ? withheldCharge('the reading the count was anchored on has no measured temperature', ['temperature-invalid'])
            : phoneCountQualified(state, {
              battery: b, cal: ctx.chargeCalAt(atS), chem,
              domain: domainOf({ tempC: state?.count?.anchorTempC, cca: b?.rated_cca, ah: b?.rated_ah, chem, device: dv.device_id }),
            });
        const f = fig(q, pctFig, q.reason);
        collect(idsUsed, q);
        const dqFrom = c?.anchored && fin(c.anchorEpochS) ? c.anchorEpochS : savedAtS;
        const dq = fin(dqFrom) && fin(savedAtS) ? flagsOverlap(ctx.live, Math.min(dqFrom, savedAtS), savedAtS) : '';
        cl.push(row(dv.device_id, nameFor(dv.device_id), iso(savedAtS), c ? (c.anchored ? 1 : 0) : '', c?.anchorKind ?? '',
          iso(c?.anchorEpochS), c?.quietS ?? '', c?.sinceAnchorS ?? '', c?.gapS ?? '', c?.refusedS ?? '', f.value, ...f.companions,
          dq, iso(unverified)));
      }
      add('charge_now.csv', cl.join('\n'), withState.length);
    }
  }

  if (has(sel, 'locations')) {
    for (const dv of devices) {
      // E45: what was left out, and why - an archive that silently dropped fixes would look complete.
      const out = (d.locationsExcluded?.[dv.device_id] ?? []).filter((x) => inRange(sel, x.fromS) || inRange(sel, x.toS));
      if (out.length) {
        const n = out.reduce((k, x) => k + x.fixes, 0);
        const why = [...new Set(out.map((x) => LOCATION_EXCLUDED_WHY[x.why]))].join('; ');
        notes.push(`locations/${nameFor(dv.device_id)}: ${n} stored fix${n === 1 ? '' : 'es'} in ${out.length} session${out.length === 1 ? '' : 's'} `
          + `are left out as not this car's (${why}). They are kept in the database, not deleted. A session is left `
          + 'out only on that evidence; one whose log cannot say (not synced, or an engine run under 2 minutes, '
          + 'which is not a drive) stays in.');
      }
      const rows = (d.locations?.[dv.device_id] ?? []).filter((r) => inRange(sel, r.epoch_s));
      if (!rows.length) continue;
      const log = d.samples[dv.device_id] ?? [];
      if (!log.length) {
        notes.push(`locations/${nameFor(dv.device_id)}.csv: volts and amps are blank on every `
          + 'row because this export holds no slow log (samples) for this device to join against.');
      }

      // !! THE CURRENT IS JOINED BY TIME AND LEFT BLANK WHEN NOTHING IS CLOSE.
      // The two streams run at different rates, so a row-for-row pairing drifts
      // apart within a minute; a blank says "not measured here", where a zero
      // would read as "no current was flowing".
      // B4.5 review round 3: the joined sample's dq bits and current verdict, as samples/*.csv gives
      // them (appended; blank where nothing was joined) - amps inside the ground test, a rail or a boot
      // burst are flagged here too.
      const lines = [row('utc_iso', 'epoch_s', 'lat', 'lng', 'accuracy_m',
                         'speed_mps', 'altitude_m', 'volts', 'amps', 'matched_within_s',
                         'dq_flags', 'current_implausible')];
      const lctx = ctxOf(dv);
      const ldq = log.length ? lctx.rowDq() : null;
      const lIdx = new Map<Sample, number>(lctx.log.map((s, k) => [s, k]));
      const lCurBit = PURPOSE_BIT.current;
      let i = 0;
      for (const r of rows) {
        while (i + 1 < log.length
               && Math.abs(log[i + 1].epoch_s - r.epoch_s) <= Math.abs(log[i].epoch_s - r.epoch_s)) i++;
        const near = log[i];
        const gap = near ? Math.abs(near.epoch_s - r.epoch_s) : null;
        const close = gap != null && gap <= 90;
        const ni = close ? lIdx.get(near) : undefined;
        const nFlags = !close ? '' : ni != null && ldq ? ldq.flags[ni] : dqFlagsFor(lctx.live, dv.device_id, near.epoch_s);
        const nImpl = !close ? '' : ((ni != null && ldq ? (ldq.purposes[ni] & lCurBit) !== 0 : excludedAt(lctx.live, dv.device_id, near.epoch_s, 'current'))
          || isImplausibleCurrentSample(near.volts, near.amps, lctx.offsetCalAt(near.epoch_s).shuntMicroOhm ?? null)) ? 1 : 0;
        lines.push(row(iso(r.epoch_s), r.epoch_s, r.lat, r.lng, r.accuracy_m,
          r.speed_mps, r.altitude_m,
          close ? near.volts : '', close ? near.amps : '', close ? gap : '', nFlags, nImpl));
      }
      add(`locations/${nameFor(dv.device_id)}.csv`, lines.join('\n'), rows.length);

      // !! GPX BESIDE THE CSV. A CSV of coordinates opens in a spreadsheet and
      // nowhere else; GPX opens in every mapping tool there is, which is what
      // makes the route checkable by somebody who does not have this app.
      //
      // ⚠️ THE TRACK IS NAMED FOR THE VEHICLE, NOT THE DEVICE ID. Several
      // tracks loaded at once were indistinguishable as `441d644f733a`. The
      // raw name (xml-escaped, not slugged) with the device id kept in <desc>.
      // accuracy_m is NOT written to <hdop>: that is a unitless dilution of
      // precision, not a radius in metres. GPX 1.1 has no speed or accuracy
      // element, so both go in <extensions> under a namespace of our own -
      // GPX's sanctioned escape hatch, ignored by tools that do not know it
      // and kept by those that round-trip extensions (W2-077). A fix with
      // neither gets no <extensions>: blank, never 0.
      const vName = dv.vehicle_id ? d.vehicles.find((x) => x.id === dv.vehicle_id)?.name : null;
      const ext = (r: { speed_mps: number | null; accuracy_m: number | null }) => {
        const parts = [
          r.speed_mps != null ? `<bb:speed_mps>${r.speed_mps}</bb:speed_mps>` : '',
          r.accuracy_m != null ? `<bb:accuracy_m>${r.accuracy_m}</bb:accuracy_m>` : '',
        ].join('');
        return parts ? `<extensions>${parts}</extensions>` : '';
      };
      const gpx = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        `<gpx version="1.1" creator="BatteryBuddy" xmlns="http://www.topografix.com/GPX/1/1" xmlns:bb="${GPX_EXT_NS}">`,
        `  <metadata><time>${d.generatedAt.toISOString()}</time></metadata>`,
        `  <trk><name>${xml(vName || dv.device_id)}</name>`
          + `<desc>BatteryBuddy device ${xml(dv.device_id)}</desc><trkseg>`,
        ...rows.map((r) =>
          `    <trkpt lat="${r.lat}" lon="${r.lng}">` +
          (r.altitude_m != null ? `<ele>${r.altitude_m}</ele>` : '') +
          `<time>${new Date(r.epoch_s * 1000).toISOString()}</time>${ext(r)}</trkpt>`),
        '  </trkseg></trk>',
        '</gpx>',
      ].join('\n');
      add(`locations/${nameFor(dv.device_id)}.gpx`, gpx, rows.length);
    }
  }

  if (has(sel, 'alerts')) {
    const as = d.alerts.filter((a) => (!a.vehicle_id || wantedIds.has(a.vehicle_id))
                                   && inRange(sel, a.created_at));
    const lines = [row('id', 'vehicle_id', 'kind', 'severity', 'title', 'body',
                       'created_iso', 'acknowledged_iso', 'resolved_iso')];
    for (const a of as) {
      lines.push(row(a.id, a.vehicle_id, a.kind, a.severity, a.title, a.body,
                     iso(a.created_at), iso(a.acknowledged_at), iso(a.resolved_at)));
    }
    add('alerts.csv', lines.join('\n'), as.length);
  }

  // ⚠️ annotations.csv: EVERY DATA-QUALITY ANNOTATION OF EVERY DEVICE IN SCOPE, retracted ones included
  // (B1.3, plan 4.2). Like devices.csv it is the provenance of the per-device files - the dq_flags and
  // fault columns are this table evaluated at each row - so it is written whatever is selected, and it
  // parses back into exactly the rows it was written from (params as JSON). Times are the board clock.
  // E48 review: except a route refusal, which is not a data-quality annotation - only with the routes, and without
  // its fix list (exportedAnnotation).
  const withRoutes = has(sel, 'locations');
  const annRows = devices.flatMap((dv) => (d.annotations?.[dv.device_id] ?? [])
    .filter((a) => withRoutes || (a.kind as string) !== ROUTE_REFUSAL_KIND).map((a) => ({ dv, a: exportedAnnotation(a) })));
  if (annRows.length) {
    out.push(textEntry('annotations.csv', annotationsCsv(annRows.map((x) => x.a))));
    counts.push(`annotations.csv  ${annRows.length} row${annRows.length === 1 ? '' : 's'}`);
  }
  // ⚠️ qualifiers/README.txt: WHAT A TIER, A CAP AND EVERY PROVENANCE ID MEANS, generated from the code
  // (qualifier.ts TIER_TEXT / CAP_TEXT / CAP_CEILING / TIER_BARS and provenance.ts PROVENANCE), so it
  // cannot drift from the figures it explains. It lists every id this archive's _terms cells use first.
  out.push(textEntry('qualifiers/README.txt', qualifiersReadme([...idsUsed].sort())));
  counts.push('qualifiers/README.txt');

  // ⚠️ THE README IS BUILT LAST BECAUSE IT LISTS WHAT WAS ACTUALLY WRITTEN.
  // An export whose manifest is composed up front describes what was intended,
  // which is exactly the wrong thing when a section came back empty.
  out.unshift(textEntry('README.txt', readme(sel, d, devices, counts, notes, ctxOf)));

  // ⚠️ REFUSED, NOT WRITTEN, IF ANY TWO ENTRIES SHARE A NAME. deviceStems keeps
  // the plain stems and the '-link' names apart, and the other derived names
  // cannot meet (see there); this is what stops a section added later, or a
  // derived name deviceStems does not know about, from bringing the silent
  // overwrite back. A thrown export reaches the screen's
  // "Export failed"; a duplicate entry reaches nobody until data is missing.
  const seen = new Set<string>();
  for (const e of out) {
    if (seen.has(e.name)) throw new Error(`duplicate archive entry: ${e.name}`);
    seen.add(e.name);
  }
  return out;
}

function readme(
  sel: ExportSelection, d: ExportInput, devices: ExportInput['devices'],
  counts: string[], notes: string[], ctxOf: (dv: ExportInput['devices'][number]) => DeviceCtx,
): string {
  const sim = d.devices.filter((x) => x.transport === 'sim').map((x) => x.device_id);
  // B3.4 hand-off (B4.5): the caveat with this board's calibration and the temperatures it was logged at.
  // The sentence above each block stays the unknown-temperature bound; this line gives the band at the
  // coldest and warmest valid logged board temperatures, from the newest Config snapshot, and points to
  // the per-row figure (samples i_offset_unc_ma).
  const atTemps = (dv: ExportInput['devices'][number], zero: ZeroState): string[] => {
    const ctx = ctxOf(dv);
    const valid = ctx.log.length ? ctx.rowValid() : [];
    const temps = ctx.log.filter((_, i) => valid[i]).map((s) => s.temp_c as number);
    const newest = ctx.cal[ctx.cal.length - 1];
    const read: OffsetCal = newest ? ctx.offsetCalAt(newest.read_at) : ctx.offsetCalAt(-Infinity);
    // The newest read's zero, credited only as zeroState decides (the block above says the same, OPEN_WORK E38).
    const zeroed = read.zeroed === true && zero.zeroed;
    const cal: OffsetCal = { ...read, zeroed };
    const notCredited = read.zeroed === true && !zeroed
      ? ' (not credited: this phone last read the board unzeroed, at a time no snapshot records)' : '';
    const out: string[] = [];
    if (temps.length) {
      let lo = Infinity;
      let hi = -Infinity;
      for (const t of temps) { if (t < lo) lo = t; if (t > hi) hi = t; }
      const a = (t: number) => Math.round(offsetFigure(zeroed ? 1 : 0, { cal, tempC: t }).a * 1000);
      out.push(`  At the board temperatures this archive logged as measurements (${lo.toFixed(1)} to ${hi.toFixed(1)} C), with`,
        `  the newest calibration read (shunt ${cal.shuntMicroOhm ?? 'not reported, 100'} uOhm${read.zeroed === true ? `, zeroed at ${cal.zeroTempC ?? '?'} C${notCredited}` : ', not zeroed'}),`,
        `  the band is ${a(lo)} mA at ${lo.toFixed(1)} C and ${a(hi)} mA at ${hi.toFixed(1)} C; samples/*.csv i_offset_unc_ma gives`,
        '  it row by row, at each row\'s own calibration and temperature.');
    } else {
      out.push('  No valid logged board temperature in this archive: the unknown-temperature figure above applies.');
    }
    const drift = zeroDriftCaveat(cal, temps.length ? temps[temps.length - 1] : null);
    if (drift) out.push(`  ${drift}`);
    return out;
  };
  const zeroedDrift: string[] = [];
  // ⚠️ ONE BLOCK PER UNZEROED DEVICE, AT THE TOP. The unzeroed offset is
  // hundreds of mA - many times a 20 mA parked-draw figure - and the archive
  // is what a professor, a co-author or a later analysis reads instead of the
  // app. A current that cannot be told from its offset must say so where it
  // is read (W2-068). currentCaveat() is the same sentence every screen uses,
  // with its figure from bands.ts currentOffsetBandA (B3.4), so the two
  // cannot disagree.
  const unzeroed: string[] = [];
  for (const dv of devices) {
    // ⚠️ THE BOARD'S OWN SNAPSHOTS DECIDE, NOT devices.zeroed ALONE (zeroState, OPEN_WORK E38): that column is the
    // exporting phone's last read, NULL on one that never connected, and this said "CURRENT NOT ZEROED (zero state
    // never read)" above a calibration.csv that records the zero.
    const zero = boardZeroState(ctxOf(dv).cal, dv.zeroed ?? null);
    // A forced zero is said as it was, not "never been zeroed" (zeroState basis 'forced', currentCaveat's forced sentence).
    const caveat = currentCaveat(zero.zeroed, { cal: { deviceId: dv.device_id, ...(zero.basis === 'forced' ? { zeroForced: true } : {}) } });
    if (!caveat) {
      // A zeroed board keeps the drift caveat until its itc is set (B3.4: zeroDriftCaveat wherever
      // currentCaveat appears).
      const lines = atTemps(dv, zero);
      if (lines.some((l) => l.includes('drifts about'))) zeroedDrift.push(`CURRENT ZEROED - device ${dv.device_id}:`, ...lines);
      continue;
    }
    unzeroed.push(
      `CURRENT NOT ZEROED - device ${dv.device_id}${zero.basis === 'unknown' ? ' (zero state never read)' : ''}:`,
      `  ${caveat}`,
      // A forced zero (socCharge.snapshotZeroed): calibration.csv shows zeroed = 1, so say why it is not credited.
      ...(zero.basis === 'forced' ? [
        '  The newest Config read in calibration.csv reports a zero (zeroed = 1) that the board says was FORCED:',
        '  forced past the amplifier-offset band, with no usable temperature, or by the bench override. A forced',
        '  zero may hold real current, so it is not credited and the channel is treated as unzeroed.',
      ] : []),
      '  The figure is the offset band of plan 4.5 (src/domain/bands.ts) at an',
      '  unknown board temperature. Until zero is run with the vehicle cable off the',
      '  busbar it applies to amps (samples, locations), a_min, a_max and a_avg',
      '  (rollups), and park_as, park_rest_as, trip_chg_As',
      '  and trip_dsg_As (estimator) - an amp-second integral carries it per second.',
      '  Crank currents are hundreds of amps, so it is negligible there.',
      ...atTemps(dv, zero),
    );
  }
  // ⚠️ THE 2026-10-18 GROUND TEST IS A SEPARATE MEASUREMENT SETUP (plan D20, provisional): the board's
  // ground was moved from S- to the battery negative and back. Every current, charge and crank
  // resistance inside it is flagged GROUND_TEST (dq bit 256) and excluded from every figure.
  const gt = devices.filter((dv) => (d.annotations?.[dv.device_id] ?? []).some((a) => a.kind === 'GROUND_TEST' && a.retracted_at == null));
  const groundTest = gt.map((dv) => {
    const a = (d.annotations?.[dv.device_id] ?? []).filter((x) => x.kind === 'GROUND_TEST' && x.retracted_at == null);
    return `GROUND TEST - device ${dv.device_id}: ${a.map((x) => `${iso(x.from_s)} .. ${x.to_s == null ? 'open' : iso(x.to_s)}`).join(', ')}`;
  });
  if (groundTest.length) {
    groundTest.push(
      '  A SEPARATE MEASUREMENT SETUP, not a fault of the battery: the board\'s ground was moved from S- to',
      '  the battery negative for a test and back again (plan D20; the end is provisional until the restore',
      `  time is confirmed - the seeded 733a window is ${iso(GROUND_TEST_733A.lo)} .. ${iso(GROUND_TEST_733A.hi)}).`,
      '  Moving the ground can shift the voltage reference by up to 85 mV during a crank. Every current,',
      '  charge and crank-resistance figure inside it is flagged (dq_flags bit 256, GROUND_TEST) and excluded;',
      '  the raw values are kept as recorded.',
    );
  }
  const truncated = (d.truncated ?? []).map((t) =>
    `TRUNCATED: the ${t.kind} read for device ${t.device_id} hit its ${t.limit}-row limit;`
    + ` the ${t.missing ?? 'oldest'} rows may be missing from this archive.`);
  return [
    'BatteryBuddy export',
    `generated       ${d.generatedAt.toISOString()}`,
    `app             ${d.appVersion}`,
    `vehicles        ${sel.vehicleIds.length ? sel.vehicleIds.length + ' selected' : 'all'}`,
    `date range      ${sel.from ? iso(sel.from) : 'from the beginning'} .. ${sel.to ? iso(sel.to) : 'now'}`,
    sel.crankSeqs ? `cranks          only ${sel.crankSeqs.join(', ')}` : '',
    '',
    sim.length
      ? `WARNING: ${sim.length} device(s) are SIMULATED, not measurements: ${sim.join(', ')}`
      : '',
    ...unzeroed,
    ...zeroedDrift,
    ...groundTest,
    ...truncated,
    '',
    'Files',
    ...counts.map((c) => '  ' + c),
    ...(notes.length ? ['Not written, written incomplete, or worth knowing', ...notes.map((n) => '  ' + n)] : []),
    '',
    // ⚠️ TWO CLOCKS, ONE `_iso` NAMESPACE. Nothing said which file came from
    // which, and the locations join pairs across them (W2-072).
    'Clocks',
    '  samples, ocv, cranks, rollups and estimator rows are stamped by the board',
    '  clock, which the phone sets on every connect. After a reboot that loses',
    '  it, a board stamps from the last time it was set until the next connect,',
    '  so such rows can sit hours in the past; devices.csv carries the last',
    '  clock_epoch_s / clock_uptime_ms pair the phone read. locations and',
    '  samples/*-link.csv are stamped by the phone clock. The volts and amps on a',
    '  locations row are the nearest sample within 90 s, joined ACROSS the two',
    '  clocks. An epoch of 0 (blank _iso) is a row from before the board clock',
    '  was set; a date filter keeps those rather than dropping them.',
    '',
    'Crank caveats',
    '  Every current scales linearly with the shunt, a chosen 100 uOhm that has',
    '  not been verified against a clamp meter; the currents, r_int and every',
    '  CCA move with it.',
    '  temp_C is the BOARD temperature (the sensor on the PCB), not the',
    '  electrolyte, and both normalisations below use it as if it were.',
    '  cca_est_device is the board\'s (v_rest - 7.2 V) / r_int, i.e. a',
    '  5.4 V endpoint, no derate (Sampler.cpp finishCrank, g_live.cca_est),',
    '  on the raw r_int.',
    '  It is blank where the board wrote 0 (its "not computed") or had no r_int.',
    '  cca_from_r_cdr is the app\'s rule of thumb, 2.268 / R25',
    '  = (12.6 - 7.2) V x 0.42 derate / R25, with R25 the CDR-normalised',
    '  internalResistance. cca_from_r_arrhenius is the SAME value under its',
    '  historical name, DEPRECATED, kept for one release. The board\'s and the',
    '  app\'s figures are on different bases, about 1/0.42 apart, and are NOT',
    '  comparable. Neither is a rated CCA, which is 30 s of discharge at -18 C.',
    '',
    'Qualified figures (plan B4.5; see qualifiers/README.txt)',
    '  Every figure the app derives carries six companion columns at the end of',
    '  its row: <col>_tier (confirmed / good / estimated / rough / withheld),',
    '  <col>_lo and <col>_hi (the band EDGES, in the column\'s unit),',
    '  <col>_terms (the provenance ids of every uncertainty term in the band),',
    '  <col>_caps (the conditions that cap the tier) and <col>_reason. A',
    '  WITHHELD figure is BLANK, with its reason - never 0, and never the number',
    '  the qualifier refused. Raw measurements (volts, amps, temp_C, r_int_ohm_RAW,',
    '  cca_est_device, soc_device_pct) carry no tier: they are the record. So does',
    '  r_app_ohm, the record\'s own dV/dI: (v_rest - v_min) / |i_at_vmin| (i_peak',
    '  where not reported) at the crank\'s temperature - no normalisation, no rating,',
    '  blank for a record that is not a discharge or where the',
    '  resistance itself is excluded (r_int_raw_excluded); refused or not, it is',
    '  the arithmetic of the row, never a health figure.',
    '  The *_unadmitted columns (cranks) and method_answer_v, method_error_mv,',
    '  error_vs_25c_truth_mv and old_truth_error_mv (ocv_methods, all four scored',
    '  from the method\'s own answer) carry numbers that are NOT published figures',
    '  - kept for analysis and scoring only, whatever the qualifier said.',
    '',
    'Refused cranks',
    '  refusal_reason says why a crank\'s derived columns are blank: not-a-start',
    '  (current INTO the battery at the dip), no-battery, no-resistance, or the',
    '  health gate\'s own reason (measurementRefusal: dq-temperature, temp-frozen,',
    '  partly-recorded, no-start, rest-uncertain, current-clipped, dq-rail,',
    '  dq-setup, dq-boot, rest-too-low, no-temperature, too-cold,',
    '  temp-implausible, below-soc-gate, loaded-no-anchor: a loaded start with no',
    '  rested reading in the 12 h before it to take its charge from);',
    '  rest-uncertain is now only a REST_UNCERTAIN start that is not a loaded start',
    '  (a re-crank within 120 s, a boot within 120 s, an unknown uptime or gap, or',
    '  no confirmed load);',
    '  gate_refusal is the gate\'s reason even when not-a-start comes first, and',
    '  refusal_kinds the data-quality kinds behind a dq-* reason.',
    '  r25_cdr_unadmitted and cca_from_r_cdr_unadmitted hold what the derived',
    '  columns WOULD have said for a refused crank whose temperature is a',
    '  measurement - judged on the temperature alone, whatever the refusal: not',
    '  missing, frozen, under a temperature annotation, or more than 15 C from the',
    '  log before the crank: for analysis only, NOT published figures, never in an',
    '  admitted column.',
    '  r_int_raw_excluded names every reason the board\'s own r_int (and',
    '  cca_est_device, which is computed from it) is not a measurement: not-a-start,',
    '  partly-recorded (the monitor missed part of the event: LOST_LOG2, flags',
    '  bits 12-15, is 10 or more, so at least 512 conversions are missing),',
    '  current-clipped, or a data-quality kind excluding crank resistance there',
    '  (GROUND_TEST, RAIL, BOOT_BURST, BENCH, INSTALL_CHANGE). The raw value is',
    '  kept as recorded.',
    '',
    'Units and conventions',
    '  volts             V at the battery terminals',
    '  amps              A, POSITIVE into the battery (charging), negative out',
    '  r_int_ohm_RAW     ohms, as measured, at the temperature in the same row.',
    '                    NOT normalised. Normalise it yourself, or use the two',
    '                    columns beside it.',
    '  ..._arrhenius     normalised to 25 C with a continuous exponential law,',
    '                    beta 1500 K. A labelled comparison only (rejected by',
    '                    this battery\'s data, D14); the app\'s figures use the',
    '                    CDR curve.',
    '  ..._cdr           normalised to 25 C with the CDR\'s four stated gains:',
    '                    -20 C 1.55x, 0 C 1.20x, 25 C 1.00x, 60 C 0.95x.',
    '                    These two agree at 25 C and diverge sharply away from',
    '                    it - about 15 points of SOH at 38 C, 44 at 60 C. Both',
    '                    are given so either can be checked against the other.',
    '                    Both are blank when the crank has no temperature,',
    '                    rather than computed at an assumed 25 C - and when the',
    '                    log shows the board\'s temperature stuck at one value',
    '                    through a drive (temp_c is then kept as recorded, but',
    '                    it is not a measurement), and when the record is not a',
    '                    start at all (current INTO the battery at the dip -',
    '                    a monitor fault; r_int_ohm_RAW is kept as recorded).',
    '  t_ms              ms from the TRIGGER. NEGATIVE values are the pre-trigger',
    '                    history the board keeps so the start of the dip is',
    '                    captured; pre_points on the crank row is how many.',
    '                    Rebuilt as (index - pre_points) x bucket_ms whenever',
    '                    the crank reports a bucket (0.256 ms at full rate).',
    '                    A crank with no bucket_ms keeps the time it was',
    '                    cached with, and one cached before build 38 was',
    '                    rounded to whole ms, so several points share a value;',
    '                    for those use (index - pre_points) x the bucket the',
    '                    firmware ran at.',
    '  uptime_ms         board millis() at the event; restarts at every boot',
    '  v_rest_V v_min_V v_max_V  rest before the crank, lowest during it, highest',
    '                    after (the alternator); blank where the firmware did',
    '                    not report it',
    '  i_peak_A i_at_vmin_A i_max_A  peak starter current, the current at the',
    '                    voltage minimum (the pair r_int is computed from), and',
    '                    peak charge current after the start',
    '  duration_ms sample_count  length of the crank and conversions in it',
    '  bucket_ms         ms per stored waveform point; doubles past 8192 points',
    `  flags             crank flag bits, decimal: ${CFLAG_DOC}`,
    '  t_vmin_ms t_ipeak_ms t_recover_ms t_catch_ms  phase times from the trigger',
    '  battery_id        the battery this crank is attributed to; blank =',
    '                    unattributed, and then rated_cca is blank too',
    '  rated_cca         the rating of THAT battery (batteries.csv), not of',
    '                    whichever battery is fitted now',
    '  removed_at_iso    when a battery came out; splits a vehicle\'s cranks',
    '  temp_C (samples)  blank = no sensor reading. Firmware before 0.28 wrote',
    '                    0 for "no sensor", indistinguishable from 0.00 C.',
    '  soc_*_pct         percent, 0-100',
    '  soc_method        the OCV -> SoC curve that produced soc_device_pct at the',
    '                    time, as the writing code labelled it (provenance):',
    '                    bci-v1 = the flooded BCI table from 2026-10-01;',
    '                    agm-v1 / efb-v1 / gel-v1 = that chemistry\'s table',
    '                    (from E45). Before E45 every board copy was labelled',
    '                    bci-v1 whatever the chemistry: an AGM, EFB or gel',
    '                    battery\'s bci-v1 row was converted on ITS OWN table.',
    '                    phone-live-v2 = a phone\'s own 12 h reading, on the',
    '                    battery\'s table. legacy-table = written before the',
    '                    column existed, on the superseded curve. Stored SOC is',
    '                    never recomputed.',
    '  rested_s          seconds the battery had rested when the reading was taken',
    '                    (the board\'s 12-hour reading from firmware 0.47.0: QUIET',
    '                    time: short parked wakes (<= 15 min, <= 0.5 Ah, drawing',
    '                    current only) are left out, not restarted from, so it is',
    '                    43200 or a little more, and far more for a second',
    '                    12-hour reading after a later wake; the time since the',
    '                    engine stopped is longer. Before 0.47.0 it was one',
    '                    uninterrupted rest since the last load of 0.5 A or more)',
    '  hour_s n          rollup hour as raw epoch, and the samples it summarises',
    '  a_min a_max a_avg current envelope and mean over the hour',
    '  anchored          estimator: 1 = the board\'s coulomb counter had been',
    '                    anchored to a resting-voltage state of charge (the flag',
    '                    survives a reboot) when the row was read; 0 = not',
    '                    anchored, so its charge figures have no known start.',
    '  trip_*_As         amp-seconds since the trip began, NOT divided by',
    '                    capacity. rated_cca is on the same row so the',
    '                    percentage can be re-derived with any model.',
    '  gain_*            learned coulombic efficiency per temperature band:',
    '                    cold <=-10 C, cool <=10 C, mild <=32 C, warm above.',
    '  reboots           a jump between rows means the board lost power, which',
    '                    is the context for a coulomb count that went backwards.',
    '  ocv_method        how the resting voltage was arrived at:',
    '                      extrapolated_65min - the CDR fit through V0/V1/V2,',
    '                        averaged over 5-25, 25-45 and 45-65 minutes:',
    '                        V = (V0*V2 - V1^2) / (V0 - 2*V1 + V2)',
    '                      true_rested_12h    - measured directly after a',
    '                        12-hour rest, which is the CDR\'s source of truth',
    '                      settled terminal voltage at 65 min (curve too flat to',
    '                        fit) - the windows were too flat to extrapolate, so',
    '                        the 65-minute reading is given as measured',
    '  ocv_extrapolated  the fit, KEPT even once the 12-hour reading replaced',
    '                    it, so prediction and truth sit on the same row',
    '  ocv_prediction_error_mV  truth minus prediction, filled only when both',
    '                    exist for one rest. This is the 0.3% claim, measured.',
    '  park_as park_seconds  all charge out while parked, and the time',
    '  park_rest_as park_rest_seconds  the same over quiescent passes only',
    '                    No parked-draw figure is computed from them: the',
    '                    current channel\'s zero offset is as large as a parked',
    '                    car\'s draw, so the parked current cannot be measured.',
    '  park_rest_semantics  net = a signed integral of both directions (firmware',
    '                    0.28+); rectified = discharge passes only (earlier, or',
    '                    not reported), so the integral is an upper bound that',
    '                    sensor noise inflates.',
    '  park_open         1 = a park (engine off) was still in progress when the',
    '                    row was read, so park_* are a running total; 0 = the',
    '                    engine had started; blank = not reported (firmware',
    '                    before 0.21).',
    '  accuracy_m speed_mps altitude_m  as the phone\'s location service gave them;',
    '                    in the GPX, speed_mps and accuracy_m are in each trkpt\'s',
    '                    <extensions> under xmlns:bb="urn:batterybuddy:gpx:1"',
    '  matched_within_s  seconds between the location and the sample joined to it',
    '  reset_reason      esp_reset_reason() code on an \'up\' (firmware 0.26+); see',
    '                    devices.csv reset_reason for the words',
    '  crash_flags ...   samples/*-link.csv, on an \'up\' from firmware 0.29+: the',
    '                    board\'s own crash report (DeviceInfo bytes 16-29).',
    '                    crash_flags is byte 17 in decimal (1 present, 2 core-dump',
    '                    summary ok, 4 phases valid, 8/16/32 loopTask/sampler/',
    '                    IDLE0 starved, 64 core dump stale, 128 was connected).',
    '                    loop_phase ble_phase sampler_phase bulk_op are "code',
    '                    name" for where each task was when the watchdog fired;',
    '                    blank when the reset was not a crash. exc_pc is the core',
    '                    dump\'s exception PC; coredump_stale 1 = from an EARLIER',
    '                    crash. s_since_connect / s_since_bulk: seconds from the',
    '                    last connect / sync request to the death. IDLE0 starved',
    '                    is an inference by elimination, not an observation.',
    '                    Blank everywhere = firmware before 0.29 (not reported).',
    '  zeroed            devices.csv: 1 zeroed, 0 not, blank = never read',
    '  calibration.csv   one row per Config read (read_at is the PHONE clock):',
    '                    the zero and its board temperature, the voltage trims,',
    '                    calibrated_at (blank = never bench-calibrated) and, from',
    '                    firmware 0.28, the ADC integrity counters - crc_proven',
    '                    / crc_enforced 1 or 0, crc_bad bad frames and reinits',
    '                    since boot, zero_counts the zero in raw counts. Blank =',
    '                    not reported by that firmware, never zero. Match a',
    '                    current to the newest row at or before its time.',
    '                    temp_trim_C (firmware 0.47+): the board\'s `cal temp`',
    '                    trim, ADDED to every temperature it reports - boards',
    '                    with different trims are on different scales. Blank =',
    '                    not reported (older firmware), 0 = no trim.',
    '  last_error_code   devices.csv: the reset reason code at the last status',
    '                    read; 0 or blank = not reported',
    '  dq_flags          plan 4.2 data-quality bits, decimal, OR of every live',
    '                    annotation covering the row (rollups: overlapping the hour;',
    '                    estimator: also every one overlapping the spans its',
    `                    integrals cover, see park_dq_flags): ${dqBitDoc()}.`,
    '                    annotations.csv holds the annotations themselves (and,',
    '                    only with the drive routes, the ROUTE_NOT_THIS_CAR rows',
    '                    naming a route that was another car\'s, by fix count).',
    '  fault dq_kinds    the annotation kinds covering the row, by name',
    '  current_implausible  samples: 1 = the current is excluded there (a dq kind',
    '                    excluding current) or the current guard refuses it;',
    '                    locations: the same for the joined sample, with its',
    '                    dq_flags (blank where no sample was joined)',
    '  temp_valid        1 = the temperature is a measurement (not frozen, not',
    '                    under a temperature annotation); 0 = it is not',
    '  i_offset_unc_ma   samples: the current-offset band at that row, mA either',
    '                    way (plan 4.5), from the calibration in force and the',
    '                    row\'s temperature (an invalid one takes |dT| = 35 C)',
    '  implied_soc_pct   ocv: the state of charge the reading implies, qualified',
    '                    (settling to 12 h at the shorter of the board\'s rested_s',
    '                    and the log\'s time since the engine stop, when the log',
    '                    holds that stop - beyond-12 h, tempco, the table, the gain);',
    '                    rest_clock_s is the clock it used. Nothing is taken off',
    '                    for settling: a board-65 row is the board\'s 65-minute',
    '                    result, and any other row read before 12 h is the reading',
    '                    as read, which reads high. The app\'s Charge figure takes',
    '                    the typical settling still to come off a parked reading',
    '                    after 10 minutes without a load that the log or the',
    '                    phone saw, and off a reading the battery gave directly',
    '                    (not a 65-minute result) in a rest whose engine stop the',
    '                    log saw, timed from that stop and under 12 h after it',
    '                    (E52); this column does not',
    '  source            ocv: board-65 (the board\'s 65-minute result, capped as a',
    '                    prediction), board-12h (rested_s within 60 s of 43200,',
    '                    or 43140 and up from firmware 0.47.0), or phone',
    '  v_abs_unc_mv      ocv: the voltage gain band, mV either way',
    '  ocv_temp_band_mv_lo/hi  ocv: the OCV tempco term, mV (lo = the corrected',
    '                    value may read high)',
    '  soc_band_pts_lo/hi  ocv: the implied charge band, points below / above',
    '  r_app_ohm         cranks: the app\'s own resistance (v_rest - v_min) /',
    '                    |i_at_vmin|, the one every derived column uses; blank where',
    '                    r_int_raw_excluded names a reason (and so are the',
    '                    *_unadmitted columns there). For a loaded start',
    '                    (loaded_start 1) it is (v_rest - v_min) / (I_pre - i_at_vmin),',
    '                    the board\'s r_int: dI is taken from the load already flowing',
    '  loaded_start      cranks: 1 = REST_UNCERTAIN whose only flaw was a steady load',
    '                    before the starter (OPEN_WORK E34): more than 120 s after the',
    '                    board\'s previous crank, more than 120 s of uptime, and more',
    '                    than 5 A already flowing by the board\'s own r_int. It is',
    '                    graded (refusal_reason blank) unless another reason applies;',
    '                    its charge comes only from a rested reading, never its own',
    '                    loaded v_rest (loaded-no-anchor without one), and any health',
    '                    figure that includes it is Estimated at best',
    '  capture_rev capture_rev_source  plan 4.3 capture revision, from the',
    '                    record\'s bits, the stored column or the firmware timeline;',
    '                    blank inside an OTA ambiguity window',
    '  rest_class        rested (8 h or more since the engine ran), restart, unknown',
    '  t_lag3h_c         the board temperature lagged 3 h: an estimate, unvalidated,',
    '                    not measured at the battery and never used for a figure',
    '  thermally_settled 1 = |temp_C - t_lag3h_c| <= 5 C (a label, not a gate)',
    '  board_seq         the number the monitor gave the crank. seq equals it, except',
    '                    for a start recorded after the monitor restarted its',
    '                    numbering under a number already held: that seq is',
    '                    -(epoch_s * 1000000 + board_seq), so it is never lost',
    '                    and never mistaken for the earlier start',
    '  anchor_kind anchor_age_max_s current_refused ocv_unanchored  estimator:',
    '                    the RawState anchor report (firmware 0.34+); blank = not',
    '                    reported by that firmware, never 0 or false',
    '  board_count_soc_pct  estimator: the board\'s coulomb count, qualified as the',
    '                    home screen\'s tier 1 would be at that read',
    '  park_dq_flags trip_dq_flags count_dq_flags  estimator: the dq bits over the',
    '                    span each integral on the row covers, ending at the read:',
    '                    park_as / park_rest_as (since the',
    '                    engine stopped), trip_chg_As / trip_dsg_As (since the trip',
    '                    began) and board_count_soc_pct (since its anchor). The',
    '                    *_span_from_iso beside each is where that span starts,',
    '                    never later than the truth (from park_seconds or the',
    '                    reads before it; a closed park is taken to end at the',
    '                    read): \'unbounded\' when nothing bounds it, blank when that',
    '                    integral is not reported. estimator dq_flags is the read',
    '                    instant\'s bits OR all three, so a park read after the',
    '                    ground test it ran through carries bit 256.',
    '  health/*.csv      the health headline as it stood after each admitted crank;',
    '                    dq_flags is the entering crank\'s, window_dq_flags the',
    '                    union over every crank of the window it was computed from.',
    '                    segment (health, eol): the capture segment pooled - A, B,',
    '                    C, D; ota-ambiguity = the newest starts lie in an OTA',
    '                    ambiguity window (never pooled with a known segment);',
    '                    undetermined = no capture revision was determined',
    '  eol/*.csv         the wear trend and the months to the condemn line;',
    '                    dq_flags covers the span of the battery\'s cranks',
    '  alerts.csv        every alert for the selected vehicles, open or resolved.',
    '                    parasitic_drain rows predate E52, which retired that',
    '                    alert: their mA figures were never measurements (the',
    '                    current channel\'s zero offset is the size of a parked',
    '                    draw).',
    '  soc_band/*.csv    the board count\'s band per hour: w_pts is the larger',
    '                    half-width; term_<id>_lo/hi_pts each term\'s contribution',
    '                    to that side (a sigma term at 2 sigma, as combined);',
    '                    dq_flags at the read',
    '  ocv_projection/*.csv  the 6-hour projection of the 12-hour voltage on every',
    '                    rest; formula_not_used_v is a refused row\'s formula value,',
    '                    shown only after refusals 7-8 and NEVER a value',
    '  ocv_methods value_v  the row\'s published 12-hour value (blank when withheld);',
    '                    ocv_12h_v_at_25c holds the same (historical name, kept one',
    '                    release), blank on a raw row (space = raw: not at 25 C);',
    '                    method_answer_v is the method\'s own answer, published or',
    '                    not, for scoring only. error_mv / method_error_mv pair each',
    '                    with the truth in its own space (truth_space);',
    '                    error_vs_25c_truth_mv scores every row against the 25 C',
    '                    truth; old_truth_error_mv against the pre-B3.1 truth (the',
    '                    mean of every reading from 12 h on), kept one release.',
    '                    cdr_formula_status: used, or not used and why.',
    '  charge_now.csv    the phone\'s own coulomb count as last saved, qualified;',
    '                    withheld while its gap is unchecked (gap_unverified_from_iso)',
    '                    or when a 12-hour seed\'s temperature was not a measurement;',
    '                    dq_flags covers [count_anchor_iso, saved_at_iso]',
    '  empty cell        not recorded, which is not the same as zero.',
  ].filter((l) => l !== '').join('\n') + '\n';
}

/**
 * A crank waveform as an ANNOTATED chart — the trace plus the numbers that
 * make it a measurement rather than a squiggle.
 *
 * Chris asked whether the export could carry the graph he sees on the crank
 * screen, with the values labelled on it. This is that: axes with real units,
 * the rest voltage, the dip and the peak current marked ON the curve where
 * they occur, and a value block giving date, temperature, resistance and
 * cranking amps.
 *
 * ⚠️ SVG RATHER THAN PNG, AND NOT ONLY BECAUSE THERE IS NO RASTERISER HERE.
 * A PNG of this would be fixed at whatever size it was drawn; the numbers are
 * the point, and in a report printed at half scale they would be unreadable.
 * SVG is text, opens in a browser, Word, Pages or Illustrator, prints at any
 * size, and can be edited. A screenshot of the phone screen would be 390 px
 * wide and carry the surrounding UI.
 *
 * ⚠️ IT LABELS WHAT IT CAN AND SAYS NOTHING ABOUT THE REST. A v1 device has no
 * iAtVmin and no phase timings; drawing a marker at a guessed position would
 * make a missing measurement look like a taken one.
 */
export function waveformSvg(
  points: { tMs?: number; volts: number; amps: number }[],
  title: string,
  meta?: {
    epochIso?: string; tempC?: number | null; vRest?: number; vMin?: number;
    iPeak?: number; iAtVmin?: number | null; durationMs?: number;
    rIntOhm?: number; ccaEst?: number; ratedCca?: number | null;
    /** The crank file's r_int_raw_excluded: when set, neither r_int nor the board's CCA is printed. */
    rIntExcluded?: string | null;
    /** Why the temperature is not a measurement (tempNotMeasured): when set, it is not printed. */
    tempNotMeasured?: string | null;
    /** The data-quality windows covering the crank, with what each excludes. */
    dqWindows?: string | null;
    /** Why the crank is not a health measurement (the crank file's refusal_reason), or null. */
    refusal?: string | null;
    /** The crank lies in a window that excludes current (the 10-18 ground test, a rail...). */
    currentExcluded?: boolean;
  },
): string {
  // ⚠️ THE FLAGS GO ON THE CHART, under the value block (B4.5 review round 2): a reader who has only the
  // SVG must see that a figure is not a measurement. The plot itself keeps its size; each warning line
  // adds a row below it.
  const warn: string[] = [];
  if (meta?.refusal) warn.push(`Not a health measurement: ${meta.refusal}.`);
  if (meta?.rIntExcluded) warn.push(`Internal resistance and the device's cranking amps not printed - not a measurement: ${meta.rIntExcluded.split(';').join(', ')}.`);
  if (meta?.tempNotMeasured) warn.push(`Temperature not printed - not a measurement: ${meta.tempNotMeasured}.`);
  if (meta?.dqWindows) warn.push(`Data-quality windows covering this crank: ${meta.dqWindows} - see annotations.csv.`);
  if (meta?.currentExcluded) warn.push('The current figures lie in a window excluded for current: a different measurement setup, not comparable with readings outside it.');
  const wrapped = warn.flatMap((wl) => {
    const lines: string[] = [];
    let cur = '';
    for (const word of wl.split(' ')) {
      if (cur && (cur + ' ' + word).length > 150) { lines.push(cur); cur = word; } else cur = cur ? `${cur} ${word}` : word;
    }
    if (cur) lines.push(cur);
    return lines;
  });
  const EXTRA = wrapped.length ? 10 + wrapped.length * 17 : 0;
  const W = 1000, H = 460 + EXTRA, L = 70, R = 70, TOP = 70, BOT = 150 + EXTRA;
  if (!points.length) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="120">`
         + `<rect width="${W}" height="120" fill="#fff"/>`
         + `<text x="20" y="40" font-family="sans-serif" font-size="14">${xml(title)}: no waveform stored</text></svg>`;
  }

  const vs = points.map((p) => p.volts).filter(Number.isFinite);
  const as = points.map((p) => p.amps).filter(Number.isFinite);
  const vLo = Math.min(...vs), vHi = Math.max(...vs);
  const vSpan = (vHi - vLo) || 1;
  const aLo = Math.min(0, ...as), aHi = Math.max(0, ...as);
  const aSpan = (aHi - aLo) || 1;
  const tLast = points[points.length - 1]?.tMs ?? points.length - 1;
  const tSpan = tLast || 1;

  const x = (i: number) => L + ((points[i].tMs ?? i) / tSpan) * (W - L - R);
  const yV = (v: number) => TOP + (1 - (v - vLo) / vSpan) * (H - TOP - BOT);
  const yA = (a: number) => TOP + (1 - (a - aLo) / aSpan) * (H - TOP - BOT);

  const vPath = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${yV(p.volts).toFixed(1)}`).join(' ');
  const aPath = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${yA(p.amps).toFixed(1)}`).join(' ');

  // Where the dip actually happened, so the marker sits on the curve rather
  // than at a position inferred from a summary field.
  let dipI = 0;
  for (let i = 1; i < points.length; i++) if (points[i].volts < points[dipI].volts) dipI = i;
  const dip = points[dipI];

  const o: string[] = [];
  const text = (tx: number, ty: number, str: string, size = 12, fill = '#333', anchor = 'start', weight = 'normal') =>
    o.push(`<text x="${tx}" y="${ty}" font-family="sans-serif" font-size="${size}" fill="${fill}" text-anchor="${anchor}" font-weight="${weight}">${xml(str)}</text>`);

  o.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`);
  o.push(`<rect width="${W}" height="${H}" fill="#ffffff"/>`);
  text(L, 30, title, 17, '#111', 'start', 'bold');
  if (meta?.epochIso) {
    text(L, 50, meta.epochIso + (meta.tempNotMeasured ? '   ·   temperature not a measurement'
      : meta.tempC != null && Number.isFinite(meta.tempC) ? `   ·   ${meta.tempC.toFixed(1)} °C` : ''), 12, '#666');
  }

  // Plot frame and gridlines, labelled on both axes.
  o.push(`<rect x="${L}" y="${TOP}" width="${W - L - R}" height="${H - TOP - BOT}" fill="none" stroke="#ddd"/>`);
  for (let g = 0; g <= 4; g++) {
    const yy = TOP + (g / 4) * (H - TOP - BOT);
    o.push(`<line x1="${L}" y1="${yy}" x2="${W - R}" y2="${yy}" stroke="#eee"/>`);
    text(L - 8, yy + 4, (vHi - (g / 4) * vSpan).toFixed(2), 11, '#1b6ef3', 'end');
    text(W - R + 8, yy + 4, (aHi - (g / 4) * aSpan).toFixed(0), 11, '#c2410c', 'start');
  }
  for (let g = 0; g <= 4; g++) {
    const xx = L + (g / 4) * (W - L - R);
    text(xx, H - BOT + 18, ((g / 4) * tSpan).toFixed(0) + ' ms', 11, '#666', 'middle');
  }
  text(L - 8, TOP - 12, 'volts', 11, '#1b6ef3', 'end');
  text(W - R + 8, TOP - 12, 'amps', 11, '#c2410c', 'start');

  o.push(`<path d="${aPath}" fill="none" stroke="#c2410c" stroke-width="1" opacity="0.55"/>`);
  o.push(`<path d="${vPath}" fill="none" stroke="#1b6ef3" stroke-width="1.6"/>`);

  // The dip, marked where it happened.
  o.push(`<circle cx="${x(dipI).toFixed(1)}" cy="${yV(dip.volts).toFixed(1)}" r="4" fill="#dc2626"/>`);
  text(x(dipI) + 8, yV(dip.volts) - 8, `${dip.volts.toFixed(2)} V at ${(dip.tMs ?? dipI).toFixed(0)} ms`, 12, '#dc2626');

  if (meta?.vRest != null && Number.isFinite(meta.vRest)) {
    const yy = yV(meta.vRest);
    if (yy > TOP && yy < H - BOT) {
      o.push(`<line x1="${L}" y1="${yy.toFixed(1)}" x2="${W - R}" y2="${yy.toFixed(1)}" stroke="#16a34a" stroke-dasharray="4 3"/>`);
      text(W - R - 4, yy - 6, `rest ${meta.vRest.toFixed(2)} V`, 11, '#16a34a', 'end');
    }
  }

  // The value block: what the crank screen shows, under the chart.
  const rows: [string, string][] = [];
  const num = (v: number | null | undefined, unit: string, dp = 2) =>
    v == null || !Number.isFinite(v) ? 'not recorded' : `${v.toFixed(dp).replace(/^-(0(\.0+)?)$/, '$1')} ${unit}`;
  if (meta) {
    const amps = (v: number | null | undefined) => {
      const s = num(v, 'A', 0);
      return meta.currentExcluded && s !== 'not recorded' ? `${s} (flagged)` : s;
    };
    // The board's r_int and its CCA estimate: 0 or null is the board's "not computed", never a value.
    const rOk = meta.rIntOhm != null && Number.isFinite(meta.rIntOhm) && meta.rIntOhm > 0;
    rows.push(['Terminal voltage at rest', num(meta.vRest, 'V')]);
    rows.push(['Lowest point', num(meta.vMin, 'V')]);
    rows.push(['Starter current (peak)', amps(meta.iPeak)]);
    rows.push(['Current at the lowest point', amps(meta.iAtVmin)]);
    rows.push(['Duration', num(meta.durationMs, 'ms', 0)]);
    // Short cells (the value is right-aligned in a fixed column); the reasons are in the lines below.
    rows.push(['Temperature', meta.tempNotMeasured ? 'excluded, see below' : num(meta.tempC, '°C', 1)]);
    rows.push(['Internal resistance (as measured)',
               meta.rIntExcluded ? 'excluded, see below'
                 : rOk ? `${(meta.rIntOhm! * 1000).toFixed(3)} mΩ` : 'not recorded']);
    rows.push(['Cranking amps (device estimate)',
               meta.rIntExcluded ? 'excluded, see below'
                 : rOk && meta.ccaEst != null && Number.isFinite(meta.ccaEst) && meta.ccaEst > 0 ? num(meta.ccaEst, 'A', 0) : 'not computed']);
    if (meta.ratedCca) rows.push(['Battery rating', `${meta.ratedCca} CCA`]);
  }
  // ⚠️ VALUES ARE RIGHT-ALIGNED TO THE COLUMN EDGE, not placed at a fixed
  // offset from the label. "Internal resistance (as measured)" is twice the
  // width of "Duration"; a fixed offset either overlaps the long labels or
  // wastes half the width avoiding it. There is no text measurement in an SVG
  // writer, so the layout has to be one that cannot collide by construction.
  const colW = (W - L - R) / 2;
  rows.forEach(([k, v], i) => {
    const col = i < 5 ? 0 : 1;
    const ry = H - BOT + 46 + (i % 5) * 19;
    const cx = L + col * colW;
    text(cx, ry, k, 11.5, '#666');
    text(cx + colW - 24, ry, v, 12, '#111', 'end', 'bold');
  });
  wrapped.forEach((wl, i) => text(L, 460 + 4 + i * 17, wl, 11.5, '#b91c1c'));

  o.push('</svg>');
  return o.join('');
}

/**
 * Resting voltage over time, with each reading labelled.
 *
 * ⚠️ IT PLOTS AGAINST REAL TIME, NOT READING NUMBER. Rest readings arrive
 * whenever the car happens to sit still, so evenly spacing them would make a
 * fortnight's gap look like a steady decline.
 */
export function ocvSvg(
  rows: { epoch_s: number; volts: number; temp_c: number | null; rested_s: number; tempValid?: boolean }[],
  title: string,
): string {
  const W = 1000, H = 380, L = 70, R = 30, TOP = 70, BOT = 70;
  // ⚠️ SORTED HERE TOO, ON A COPY: this is exported, its 'first' and 'latest'
  // labels mean time order, and DB.listOcv hands rows over newest first.
  rows = [...rows].sort((a, b) => a.epoch_s - b.epoch_s);
  if (!rows.length) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="120">`
         + `<rect width="${W}" height="120" fill="#fff"/>`
         + `<text x="20" y="40" font-family="sans-serif" font-size="14">${xml(title)}: no resting readings</text></svg>`;
  }
  const t0 = rows[0].epoch_s, t1 = rows[rows.length - 1].epoch_s;
  const tSpan = (t1 - t0) || 1;
  const vs = rows.map((r) => r.volts);
  const lo = Math.min(...vs) - 0.05, hi = Math.max(...vs) + 0.05;
  const span = (hi - lo) || 1;
  const x = (e: number) => L + ((e - t0) / tSpan) * (W - L - R);
  const y = (v: number) => TOP + (1 - (v - lo) / span) * (H - TOP - BOT);

  const o: string[] = [];
  const text = (tx: number, ty: number, str: string, size = 12, fill = '#333', anchor = 'start', weight = 'normal') =>
    o.push(`<text x="${tx}" y="${ty}" font-family="sans-serif" font-size="${size}" fill="${fill}" text-anchor="${anchor}" font-weight="${weight}">${xml(str)}</text>`);

  o.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`);
  o.push(`<rect width="${W}" height="${H}" fill="#fff"/>`);
  text(L, 30, title, 17, '#111', 'start', 'bold');
  text(L, 50, `${rows.length} readings   ·   ${new Date(t0 * 1000).toISOString().slice(0, 10)} to ${new Date(t1 * 1000).toISOString().slice(0, 10)}`, 12, '#666');

  o.push(`<rect x="${L}" y="${TOP}" width="${W - L - R}" height="${H - TOP - BOT}" fill="none" stroke="#ddd"/>`);
  // ⚠️ THE BANDS ARE THE SOC SCALE, so a reader can see charge without doing
  // the arithmetic: 12.80 V is full and 11.82 V is empty on this curve.
  for (const [v, label] of [[12.80, '100%'], [12.50, '~75%'], [12.20, '~50%'], [11.82, 'empty']] as [number, string][]) {
    if (v < lo || v > hi) continue;
    const yy = y(v);
    o.push(`<line x1="${L}" y1="${yy.toFixed(1)}" x2="${W - R}" y2="${yy.toFixed(1)}" stroke="#eee" stroke-dasharray="3 3"/>`);
    text(L - 8, yy + 4, `${v.toFixed(2)}`, 11, '#999', 'end');
    text(W - R + 4, yy + 4, label, 10, '#bbb', 'start');
  }
  o.push(`<path d="${rows.map((r, i) => `${i ? 'L' : 'M'}${x(r.epoch_s).toFixed(1)} ${y(r.volts).toFixed(1)}`).join(' ')}" fill="none" stroke="#1b6ef3" stroke-width="1.6"/>`);
  for (const r of rows) {
    o.push(`<circle cx="${x(r.epoch_s).toFixed(1)}" cy="${y(r.volts).toFixed(1)}" r="3" fill="#1b6ef3"/>`);
  }
  // Label the first, last and lowest, rather than all of them — a year of
  // readings labelled individually is unreadable.
  const lowest = rows.reduce((a, b) => (b.volts < a.volts ? b : a), rows[0]);
  for (const [r, tag] of [[rows[0], 'first'], [rows[rows.length - 1], 'latest'], [lowest, 'lowest']] as [typeof rows[0], string][]) {
    text(x(r.epoch_s), y(r.volts) - 10,
         `${tag} ${r.volts.toFixed(2)} V${r.temp_c == null ? '' : r.tempValid === false ? ' (temperature not a measurement)' : ` @ ${r.temp_c.toFixed(0)}°C`}`,
         11, '#111', 'middle');
  }
  text(L, H - 20, new Date(t0 * 1000).toISOString().slice(0, 16).replace('T', ' '), 11, '#666');
  text(W - R, H - 20, new Date(t1 * 1000).toISOString().slice(0, 16).replace('T', ' '), 11, '#666', 'end');
  o.push('</svg>');
  return o.join('');
}
