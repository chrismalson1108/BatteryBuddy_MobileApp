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

import type { CrankEvent, WaveformPoint } from '../device/contract';
import type { ExportSelection } from './exportSelection';
import { has, inRange } from './exportSelection';
import { notAStart, resistanceAt25C, resistanceAt25C_Cdr, ccaFromResistance } from './estimation';
import { textEntry, type ZipEntry } from '../lib/zip';
import { allRests, CDR_REFUSAL_TEXT, ocvEstimates, truthFor, type CdrWorkings } from './ocvFit';
import { currentCaveat } from './currentCaveat';
import { resetReasonLabel } from './resetReason';
import {
  CRASH_FLAG, blePhaseName, bulkOpName, loopPhaseName, samplerPhaseName, starvedFromFlags,
} from './crashReport';

export interface ExportInput {
  generatedAt: Date;
  appVersion: string;
  vehicles: { id: string; name: string; make: string | null; model: string | null;
              year: number | null; vin: string | null; plate: string | null;
              archived_at?: number | null }[];
  batteries: { id: string; vehicle_id: string; chemistry: number; rated_cca: number | null;
               rated_ah: number | null; group_size: string | null; brand: string | null;
               installed_at: number | null; baseline_resistance: number | null;
               removed_at?: number | null }[];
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
  cranks: Record<string, (CrankEvent & { batteryId?: string | null })[]>;
  waveforms: Record<string, { seq: number; points: WaveformPoint[] }[]>;
  ocv: Record<string, { epoch_s: number; volts: number; temp_c: number | null;
                        soc: number | null; rested_s: number;
                        soc_method?: string | null }[]>;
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
                              park_rest_net?: number | null }[]>;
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
                                  reinits: number | null }[]>;
  /** Keyed by device_id. Empty unless the user asked for routes. */
  locations?: Record<string, { epoch_s: number; lat: number; lng: number;
                               accuracy_m: number | null; speed_mps: number | null;
                               altitude_m: number | null }[]>;
  alerts: { id: string; vehicle_id: string | null; kind: string; severity: string;
            title: string; body: string | null; created_at: number;
            acknowledged_at: number | null; resolved_at: number | null }[];
  /**
   * Reads that came back exactly at their row limit, so older rows may be
   * missing. The manifest cannot show an absence, so the README names them.
   */
  truncated?: { kind: string; device_id: string; limit: number }[];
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

/** The ocv_methods CDR columns: blank for every method that is not the CDR's. */
const cdrCells = (w: CdrWorkings | undefined): string[] => {
  if (!w) return Array(9).fill('');
  const win = w.windows.flatMap((x) => [x.volts?.toFixed(4) ?? '', String(x.n)]);
  return [...win, w.formulaVolts?.toFixed(4) ?? '', w.refusal ?? '',
    w.refusal ? CDR_REFUSAL_TEXT[w.refusal] : ''];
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

export function buildExport(sel: ExportSelection, d: ExportInput): ZipEntry[] {
  const out: ZipEntry[] = [];
  const wantedVehicles = d.vehicles.filter(
    (v) => !sel.vehicleIds.length || sel.vehicleIds.includes(v.id));
  const wantedIds = new Set(wantedVehicles.map((v) => v.id));
  const devices = d.devices.filter((dv) => !dv.vehicle_id || wantedIds.has(dv.vehicle_id));
  // Built once over EVERY device, in listDevices order, so a device's stem
  // does not change with which vehicles happen to be selected.
  const stems = deviceStems(d.devices, d.vehicles);
  const nameFor = (deviceId: string) => stems.get(deviceId) ?? slug(deviceId);

  const counts: string[] = [];
  /** Things the manifest cannot express: a file NOT written, and why. */
  const notes: string[] = [];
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
      lines.push(row(dv.device_id, dv.vehicle_id, nameFor(dv.device_id), dv.label, dv.firmware,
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
        'zero_counts', 'crc_proven', 'crc_enforced', 'crc_bad', 'reinits')];
      for (const { dv, c } of cal) {
        cl.push(row(dv.device_id, nameFor(dv.device_id), iso(c.read_at), c.read_at, iso(c.calibrated_at),
          c.volts_calibrated, c.zeroed, c.zero_temp_c, c.shunt_micro_ohm, c.v_gain_ppm, c.v_offset_uv,
          c.zero_counts, c.crc_proven, c.crc_enforced, c.crc_bad, c.reinits));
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
      const all = (d.cranks[dv.device_id] ?? [])
        .filter((c) => inRange(sel, c.epochS))
        .filter((c) => !sel.crankSeqs || sel.crankSeqs.includes(c.seq));
      if (!all.length) continue;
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
      )];
      for (const c of all) {
        // ⚠️ NO TEMPERATURE, NO NORMALISATION. These used `tempC ?? 25`, which
        // wrote the raw value under an "at25" header as if it had been
        // normalised; blank is the honest cell (X-07, tightened).
        // ...and none from a stuck sensor (tempFrozen, lib/tempHealth.ts).
        const t = c.tempC != null && Number.isFinite(c.tempC) && !c.tempFrozen ? c.tempC : null;
        // r_int is null when the board could not measure one: a blank cell, never 0.
        const r = c.rInt != null && c.rInt > 0 ? c.rInt : null;
        // Not a start (current into the battery, the 10-18 rail fault): the raw
        // r_int stays as recorded, nothing is derived from it (round-2 review).
        const derive = r != null && t != null && !notAStart(c);
        lines.push(row(
          c.seq, iso(c.epochS), c.uptimeMs, c.vRest, c.vMin, c.vMax,
          c.iPeak, c.iAtVmin, c.iMax, c.durationMs, c.tempC,
          r, c.sampleCount, c.bucketMs, c.prePoints,
          c.flags, c.tVminMs, c.tIpeakMs, c.tRecoverMs, c.tCatchMs,
          derive ? ohm7(resistanceAt25C(r!, t!)) : '',
          derive ? ohm7(resistanceAt25C_Cdr(r!, t!)) : '',
          c.ccaEst,
          derive ? ccaFromResistance(r!, t!) : '',
          c.batteryId ?? '', ratedFor(c.batteryId),
        ));
      }
      add(`cranks/${nameFor(dv.device_id)}.csv`, lines.join('\n'), all.length);
    }
  }

  if (has(sel, 'waveforms') || has(sel, 'graphs')) {
    for (const dv of devices) {
      const ws = (d.waveforms[dv.device_id] ?? [])
        .filter((w) => !sel.crankSeqs || sel.crankSeqs.includes(w.seq));
      const meta = d.cranks[dv.device_id] ?? [];
      for (const w of ws) {
        const c = meta.find((x) => x.seq === w.seq);
        if (c && !inRange(sel, c.epochS)) continue;
        const stem = `${nameFor(dv.device_id)}-crank-${w.seq}`;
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
          const rated = ratedFor(c?.batteryId);
          out.push(textEntry(`graphs/${stem}.svg`, waveformSvg(w.points, stem, {
            epochIso: iso(c?.epochS), tempC: c?.tempC ?? null,
            vRest: c?.vRest, vMin: c?.vMin, iPeak: c?.iPeak,
            iAtVmin: c?.iAtVmin ?? null, durationMs: c?.durationMs,
            rIntOhm: c?.rInt ?? undefined, ccaEst: c?.ccaEst, ratedCca: rated,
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
      const lines = [row('epoch_iso', 'volts_RAW', 'temp_C', 'rested_s', 'soc_device_pct',
                         'soc_method')];
      for (const r of rows) {
        lines.push(row(iso(r.epoch_s), r.volts, r.temp_c, r.rested_s, pct(r.soc),
                       r.soc_method ?? 'legacy-table'));
      }
      add(`ocv/${nameFor(dv.device_id)}.csv`, lines.join('\n'), rows.length);
      // The same readings as a labelled chart, when graphs were asked for.
      if (has(sel, 'graphs')) {
        out.push(textEntry(`graphs/${nameFor(dv.device_id)}-resting-voltage.svg`,
                           ocvSvg(rows, `${nameFor(dv.device_id)} — resting voltage`)));
      }
    }
  }

  if (has(sel, 'samples')) {
    for (const dv of devices) {
      const rows = (d.samples[dv.device_id] ?? []).filter((r) => inRange(sel, r.epoch_s));
      if (!rows.length) continue;
      const lines = [row('epoch_iso', 'volts', 'amps', 'temp_C', 'soc_pct')];
      for (const r of rows) lines.push(row(iso(r.epoch_s), r.volts, r.amps, r.temp_c, pct(r.soc)));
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
      const lines = [row('hour_iso', 'hour_s', 'n', 'v_min', 'v_max', 'v_avg',
                         'a_min', 'a_max', 'a_avg', 'temp_avg_C', 'soc_avg_pct')];
      for (const r of rows) {
        lines.push(row(iso(r.hour_s), r.hour_s, r.n, r.v_min, r.v_max, r.v_avg,
                       r.a_min, r.a_max, r.a_avg, r.temp_avg, pct(r.soc_avg)));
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
        // Parked draw. The mean is emitted rather than left to be divided out,
        // because the pair it comes from is easy to mix up with the other pair
        // on the same row, and a quiescent mean computed from park_as instead
        // of park_rest_as reads a radio left on as a parasitic fault.
        'park_as', 'park_seconds', 'park_rest_as', 'park_rest_seconds',
        'park_quiescent_mean_mA', 'park_rest_semantics', 'park_open')];
      const four = (j: string | null) => {
        try { const a = JSON.parse(j ?? '[]'); return [0, 1, 2, 3].map((i) => a?.[i] ?? ''); }
        catch { return ['', '', '', '']; }
      };
      for (const r of rows) {
        // Only meaningful once a 12-hour reading has superseded a fit for the
        // same rest; blank otherwise rather than a misleading zero.
        const err = (r.ocv_method === 2 && r.ocv_extrapolated != null && r.last_ocv_volts != null)
          ? ((r.last_ocv_volts - r.ocv_extrapolated) * 1000).toFixed(1) : '';
        lines.push(row(iso(r.read_at), r.anchored ? 1 : 0, r.trip_chg_as, r.trip_dsg_as,
          ...four(r.gains_chg), ...four(r.gains_dsg),
          r.last_ocv_volts, r.last_ocv_temp_c, iso(r.last_ocv_epoch), r.last_ocv_rested_s,
          OCV_METHOD[r.ocv_method ?? 0] ?? r.ocv_method,
          r.ocv_v0, r.ocv_v1, r.ocv_v2, r.ocv_extrapolated, err,
          iso(r.state_saved_at), r.reboots, r.rated_cca,
          r.park_as, r.park_seconds, r.park_rest_as, r.park_rest_seconds,
          // Blank, never zero, when there is not enough quiescent time to
          // divide by - an early mean is the modules going to sleep, not a draw.
          (r.park_rest_as != null && r.park_rest_seconds != null && r.park_rest_seconds > 0)
            ? (-r.park_rest_as / r.park_rest_seconds * 1000).toFixed(1)
            : '',
          // ⚠️ 'rectified' UNLESS THE BOARD SAID 'net'. Before 0.28 park_rest_as
          // counted discharge passes only, so its mean is an UPPER BOUND that
          // noise inflates; 0.28 integrates both signs. Not reported is read
          // as rectified, the direction that refuses to accuse the car.
          r.park_rest_net === 1 ? 'net' : 'rectified',
          r.park_open == null ? '' : (r.park_open ? 1 : 0)));
      }
      add(`estimator/${nameFor(dv.device_id)}.csv`, lines.join('\n'), rows.length);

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
        const ll = [row('rest_started_iso', 'rest_minutes', 'method', 'ocv_12h_v_at_25c',
                        'fit_rms_mv', 'measured_12h_v', 'error_mv',
                        'cdr_v0', 'cdr_v0_n', 'cdr_v1', 'cdr_v1_n', 'cdr_v2', 'cdr_v2_n',
                        'cdr_formula_v', 'cdr_refusal', 'cdr_refusal_text')];
        for (const r of rests) {
          const mins = r.points[r.points.length - 1].t;
          const est = ocvEstimates(r.points);
          // B3.1: two truth rows (raw, 25 °C); each method's error is against the truth IN ITS OWN SPACE
          // (truthFor), so the raw CDR row is never scored against a 25 °C truth, or the reverse.
          for (const e of est) {
            if (e.role === 'truth') continue;
            const truth = truthFor(est, e)?.volts ?? null;
            ll.push(row(iso(r.startedAt), mins.toFixed(1), e.id,
              e.volts?.toFixed(4) ?? '', e.fitRmsMv?.toFixed(2) ?? '',
              truth?.toFixed(4) ?? '',
              (truth != null && e.volts != null) ? ((e.volts - truth) * 1000).toFixed(1) : '',
              ...cdrCells(e.cdr)));
          }
        }
        // Rows WRITTEN - one per rest per method - not rests (W2-073).
        add(`ocv_methods/${nameFor(dv.device_id)}.csv`, ll.join('\n'), ll.length - 1);
      }
    }
  }

  if (has(sel, 'locations')) {
    for (const dv of devices) {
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
      const lines = [row('utc_iso', 'epoch_s', 'lat', 'lng', 'accuracy_m',
                         'speed_mps', 'altitude_m', 'volts', 'amps', 'matched_within_s')];
      let i = 0;
      for (const r of rows) {
        while (i + 1 < log.length
               && Math.abs(log[i + 1].epoch_s - r.epoch_s) <= Math.abs(log[i].epoch_s - r.epoch_s)) i++;
        const near = log[i];
        const gap = near ? Math.abs(near.epoch_s - r.epoch_s) : null;
        const close = gap != null && gap <= 90;
        lines.push(row(iso(r.epoch_s), r.epoch_s, r.lat, r.lng, r.accuracy_m,
          r.speed_mps, r.altitude_m,
          close ? near.volts : '', close ? near.amps : '', close ? gap : ''));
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

  // ⚠️ THE README IS BUILT LAST BECAUSE IT LISTS WHAT WAS ACTUALLY WRITTEN.
  // An export whose manifest is composed up front describes what was intended,
  // which is exactly the wrong thing when a section came back empty.
  out.unshift(textEntry('README.txt', readme(sel, d, devices, counts, notes)));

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
  counts: string[], notes: string[],
): string {
  const sim = d.devices.filter((x) => x.transport === 'sim').map((x) => x.device_id);
  // ⚠️ ONE BLOCK PER UNZEROED DEVICE, AT THE TOP. The unzeroed offset is
  // hundreds of mA - many times a 20 mA parked-draw figure - and the archive
  // is what a professor, a co-author or a later analysis reads instead of the
  // app. A current that cannot be told from its offset must say so where it
  // is read (W2-068). currentCaveat() is the same sentence every screen uses,
  // with its figure from bands.ts currentOffsetBandA (B3.4), so the two
  // cannot disagree.
  const unzeroed: string[] = [];
  for (const dv of devices) {
    const caveat = currentCaveat(dv.zeroed ?? null, { cal: { deviceId: dv.device_id } });
    if (!caveat) continue;
    unzeroed.push(
      `CURRENT NOT ZEROED - device ${dv.device_id}${dv.zeroed == null ? ' (zero state never read)' : ''}:`,
      `  ${caveat}`,
      '  The figure is the offset band of plan 4.5 (src/domain/bands.ts) at an',
      '  unknown board temperature. Until zero is run with the vehicle cable off the',
      '  busbar it applies to amps (samples, locations), a_min, a_max and a_avg',
      '  (rollups), and park_as, park_rest_as, park_quiescent_mean_mA, trip_chg_As',
      '  and trip_dsg_As (estimator) - an amp-second integral carries it per second.',
      '  Crank currents are hundreds of amps, so it is negligible there.',
    );
  }
  const truncated = (d.truncated ?? []).map((t) =>
    `TRUNCATED: the ${t.kind} read for device ${t.device_id} hit its ${t.limit}-row limit;`
    + ' the oldest rows may be missing from this archive.');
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
    ...truncated,
    '',
    'Files',
    ...counts.map((c) => '  ' + c),
    ...(notes.length ? ['Not written, or written incomplete', ...notes.map((n) => '  ' + n)] : []),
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
    '  5.4 V endpoint, no derate (Sampler.cpp:329), on the raw r_int.',
    '  cca_from_r_arrhenius is the app\'s rule of thumb, 2.268 / R25',
    '  = (12.6 - 7.2) V x 0.42 derate / R25, with R25 the',
    '  CDR-normalised resistance (the column keeps its historical name). The',
    '  two are on different bases, about 1/0.42 apart, and are NOT comparable.',
    '  Neither is a rated CCA, which is 30 s of discharge at -18 C.',
    '',
    'Units and conventions',
    '  volts             V at the battery terminals',
    '  amps              A, POSITIVE into the battery (charging), negative out',
    '  r_int_ohm_RAW     ohms, as measured, at the temperature in the same row.',
    '                    NOT normalised. Normalise it yourself, or use the two',
    '                    columns beside it.',
    '  ..._arrhenius     normalised to 25 C with a continuous exponential law,',
    '                    beta 1500 K. This is what the app displays.',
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
    '                    time (bci-v1 = the BCI table from 2026-10-01).',
    '                    legacy-table = written before the column existed, on',
    '                    the superseded curve. Stored SOC is never recomputed.',
    '  rested_s          seconds the battery had rested when the reading was taken',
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
    '  park_quiescent_mean_mA  -park_rest_as / park_rest_seconds, + = draw',
    '  park_rest_semantics  net = a signed integral of both directions (firmware',
    '                    0.28+); rectified = discharge passes only (earlier, or',
    '                    not reported), so the mean is an upper bound that',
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
    '  last_error_code   devices.csv: the reset reason code at the last status',
    '                    read; 0 or blank = not reported',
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
  },
): string {
  const W = 1000, H = 460, L = 70, R = 70, TOP = 70, BOT = 150;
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
  if (meta?.epochIso) text(L, 50, meta.epochIso + (meta.tempC != null ? `   ·   ${meta.tempC.toFixed(1)} °C` : ''), 12, '#666');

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
    v == null || !Number.isFinite(v) ? 'not recorded' : `${v.toFixed(dp)} ${unit}`;
  if (meta) {
    rows.push(['Terminal voltage at rest', num(meta.vRest, 'V')]);
    rows.push(['Lowest point', num(meta.vMin, 'V')]);
    rows.push(['Starter current (peak)', num(meta.iPeak, 'A', 0)]);
    rows.push(['Current at the lowest point', num(meta.iAtVmin, 'A', 0)]);
    rows.push(['Duration', num(meta.durationMs, 'ms', 0)]);
    rows.push(['Temperature', num(meta.tempC, '°C', 1)]);
    rows.push(['Internal resistance (as measured)',
               meta.rIntOhm != null && Number.isFinite(meta.rIntOhm)
                 ? `${(meta.rIntOhm * 1000).toFixed(3)} mΩ` : 'not recorded']);
    rows.push(['Cranking amps (device estimate)', num(meta.ccaEst, 'A', 0)]);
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
  rows: { epoch_s: number; volts: number; temp_c: number | null; rested_s: number }[],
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
         `${tag} ${r.volts.toFixed(2)} V${r.temp_c != null ? ` @ ${r.temp_c.toFixed(0)}°C` : ''}`,
         11, '#111', 'middle');
  }
  text(L, H - 20, new Date(t0 * 1000).toISOString().slice(0, 16).replace('T', ' '), 11, '#666');
  text(W - R, H - 20, new Date(t1 * 1000).toISOString().slice(0, 16).replace('T', ' '), 11, '#666', 'end');
  o.push('</svg>');
  return o.join('');
}
