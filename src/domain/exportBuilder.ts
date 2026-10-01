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
import { resistanceAt25C, resistanceAt25C_Cdr, ccaFromResistance } from './estimation';
import { textEntry, type ZipEntry } from '../lib/zip';
import { allRests, ocvEstimates } from './ocvFit';

export interface ExportInput {
  generatedAt: Date;
  appVersion: string;
  vehicles: { id: string; name: string; make: string | null; model: string | null;
              year: number | null; vin: string | null; plate: string | null;
              archived_at?: number | null }[];
  batteries: { id: string; vehicle_id: string; chemistry: number; rated_cca: number | null;
               rated_ah: number | null; group_size: string | null; brand: string | null;
               installed_at: number | null; baseline_resistance: number | null }[];
  devices: { device_id: string; vehicle_id: string | null; firmware: string | null;
             transport: string }[];
  /** Keyed by device_id. */
  cranks: Record<string, CrankEvent[]>;
  waveforms: Record<string, { seq: number; points: WaveformPoint[] }[]>;
  ocv: Record<string, { epoch_s: number; volts: number; temp_c: number | null;
                        soc: number | null; rested_s: number }[]>;
  samples: Record<string, { epoch_s: number; volts: number; amps: number;
                            temp_c: number | null; soc: number | null }[]>;
  rollups: Record<string, { hour_s: number; v_min: number; v_max: number; v_avg: number;
                            a_avg: number; temp_avg: number | null; soc_avg: number | null }[]>;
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
                              park_open?: number | null }[]>;
  /**
   * When the PHONE could hear the board, keyed by device_id.
   *
   * ⚠️ WITHOUT THIS A HOLE IN samples.csv IS INDISTINGUISHABLE FROM A PARKED
   * CAR, and this archive exists to be analysed away from the app. Anyone
   * fitting a coulomb count or an OCV recovery across an unexplained gap would
   * be fitting through a stretch that was never measured, and nothing in the
   * data would say so.
   */
  linkEvents?: Record<string, { epoch_s: number; event: string; reason: string | null }[]>;
  /** Keyed by device_id. Empty unless the user asked for routes. */
  locations?: Record<string, { epoch_s: number; lat: number; lng: number;
                               accuracy_m: number | null; speed_mps: number | null;
                               altitude_m: number | null }[]>;
  alerts: { id: string; vehicle_id: string | null; kind: string; severity: string;
            title: string; body: string | null; created_at: number;
            acknowledged_at: number | null; resolved_at: number | null }[];
}

const esc = (v: unknown): string => {
  if (v == null) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const row = (...cells: unknown[]) => cells.map(esc).join(',');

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
};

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
  for (const dv of devices) {
    if (stems.has(dv.device_id)) continue;
    const v = dv.vehicle_id ? vehicles.find((x) => x.id === dv.vehicle_id) : null;
    const base = slug(v?.name ?? dv.device_id);
    let stem = taken.has(base) ? `${base}-${dv.device_id.slice(-6).replace(/[^A-Za-z0-9]/g, '')}` : base;
    for (let k = 2; taken.has(stem); k++) stem = `${base}-${dv.device_id.slice(-6)}-${k}`;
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
    const lines = [row('id', 'vehicle_id', 'chemistry', 'rated_cca', 'rated_ah',
                       'group_size', 'brand', 'installed_at_iso', 'baseline_resistance_ohm')];
    for (const b of bs) {
      lines.push(row(b.id, b.vehicle_id, b.chemistry, b.rated_cca, b.rated_ah,
                     b.group_size, b.brand, iso(b.installed_at), b.baseline_resistance));
    }
    add('batteries.csv', lines.join('\n'), bs.length);
  }

  if (has(sel, 'cranks')) {
    for (const dv of devices) {
      const all = (d.cranks[dv.device_id] ?? [])
        .filter((c) => inRange(sel, c.epochS))
        .filter((c) => !sel.crankSeqs || sel.crankSeqs.includes(c.seq));
      if (!all.length) continue;
      const rated = d.batteries.find((b) => b.vehicle_id === dv.vehicle_id)?.rated_cca ?? null;
      const lines = [row(
        // --- as measured, straight off the device -------------------------
        'seq', 'epoch_iso', 'uptime_ms', 'v_rest_V', 'v_min_V', 'v_max_V',
        'i_peak_A', 'i_at_vmin_A', 'i_max_A', 'duration_ms', 'temp_C',
        'r_int_ohm_RAW', 'sample_count', 'bucket_ms', 'pre_points',
        // --- derived, each next to the assumption behind it ---------------
        'r_int_at25_arrhenius_ohm', 'r_int_at25_cdr_ohm',
        'cca_est_device', 'cca_from_r_arrhenius', 'rated_cca',
      )];
      for (const c of all) {
        const t = c.tempC ?? 25;
        lines.push(row(
          c.seq, iso(c.epochS), c.uptimeMs, c.vRest, c.vMin, c.vMax,
          c.iPeak, c.iAtVmin, c.iMax, c.durationMs, c.tempC,
          c.rInt, c.sampleCount, c.bucketMs, c.prePoints,
          c.rInt > 0 ? ohm7(resistanceAt25C(c.rInt, t)) : '',
          c.rInt > 0 ? ohm7(resistanceAt25C_Cdr(c.rInt, t)) : '',
          c.ccaEst,
          c.rInt > 0 ? ccaFromResistance(c.rInt, t) : '',
          rated,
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
          const rated = d.batteries.find((b) => b.vehicle_id === dv.vehicle_id)?.rated_cca ?? null;
          out.push(textEntry(`graphs/${stem}.svg`, waveformSvg(w.points, stem, {
            epochIso: iso(c?.epochS), tempC: c?.tempC ?? null,
            vRest: c?.vRest, vMin: c?.vMin, iPeak: c?.iPeak,
            iAtVmin: c?.iAtVmin ?? null, durationMs: c?.durationMs,
            rIntOhm: c?.rInt, ccaEst: c?.ccaEst, ratedCca: rated,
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
      const lines = [row('epoch_iso', 'volts_RAW', 'temp_C', 'rested_s', 'soc_device_pct')];
      for (const r of rows) lines.push(row(iso(r.epoch_s), r.volts, r.temp_c, r.rested_s, pct(r.soc)));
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
        const ll = [row('epoch_s', 'iso', 'event', 'reason')];
        for (const e of le) ll.push(row(e.epoch_s, iso(e.epoch_s), e.event, e.reason));
        add(`samples/${nameFor(dv.device_id)}-link.csv`, ll.join('\n'), le.length);
      }
    }
  }

  if (has(sel, 'rollups')) {
    for (const dv of devices) {
      const rows = (d.rollups[dv.device_id] ?? []).filter((r) => inRange(sel, r.hour_s));
      if (!rows.length) continue;
      const lines = [row('hour_iso', 'v_min', 'v_max', 'v_avg', 'a_avg', 'temp_avg_C', 'soc_avg_pct')];
      for (const r of rows) {
        lines.push(row(iso(r.hour_s), r.v_min, r.v_max, r.v_avg, r.a_avg, r.temp_avg, pct(r.soc_avg)));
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
        'park_quiescent_mean_mA', 'park_open')];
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
      const rests = allRests(d.samples[dv.device_id] ?? []);
      if (rests.length) {
        const ll = [row('rest_started_iso', 'rest_minutes', 'method', 'ocv_12h_v_at_25c',
                        'fit_rms_mv', 'measured_12h_v', 'error_mv')];
        for (const r of rests) {
          const mins = r.points[r.points.length - 1].t;
          const est = ocvEstimates(r.points);
          const truth = est.find((e) => e.id === 'measured-12h')?.volts ?? null;
          for (const e of est) {
            if (e.id === 'measured-12h') continue;
            ll.push(row(iso(r.startedAt), mins.toFixed(1), e.id,
              e.volts?.toFixed(4) ?? '', e.fitRmsMv?.toFixed(2) ?? '',
              truth?.toFixed(4) ?? '',
              (truth != null && e.volts != null) ? ((e.volts - truth) * 1000).toFixed(1) : ''));
          }
        }
        add(`ocv_methods/${nameFor(dv.device_id)}.csv`, ll.join('\n'), rests.length);
      }
    }
  }

  if (has(sel, 'locations')) {
    for (const dv of devices) {
      const rows = (d.locations?.[dv.device_id] ?? []).filter((r) => inRange(sel, r.epoch_s));
      if (!rows.length) continue;
      const log = d.samples[dv.device_id] ?? [];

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
      const gpx = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gpx version="1.1" creator="BatteryBuddy" xmlns="http://www.topografix.com/GPX/1/1">',
        `  <trk><name>${xml(dv.device_id)}</name><trkseg>`,
        ...rows.map((r) =>
          `    <trkpt lat="${r.lat}" lon="${r.lng}">` +
          (r.altitude_m != null ? `<ele>${r.altitude_m}</ele>` : '') +
          `<time>${new Date(r.epoch_s * 1000).toISOString()}</time></trkpt>`),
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
  out.unshift(textEntry('README.txt', readme(sel, d, counts)));

  // ⚠️ REFUSED, NOT WRITTEN, IF ANY TWO ENTRIES SHARE A NAME. deviceStems makes
  // that impossible today; this is what stops a future section from bringing
  // the silent overwrite back. A thrown export reaches the screen's
  // "Export failed"; a duplicate entry reaches nobody until data is missing.
  const seen = new Set<string>();
  for (const e of out) {
    if (seen.has(e.name)) throw new Error(`duplicate archive entry: ${e.name}`);
    seen.add(e.name);
  }
  return out;
}

function readme(sel: ExportSelection, d: ExportInput, counts: string[]): string {
  const sim = d.devices.filter((x) => x.transport === 'sim').map((x) => x.device_id);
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
    '',
    'Files',
    ...counts.map((c) => '  ' + c),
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
    '  ocv_extrapolated  the fit, KEPT even once the 12-hour reading replaced',
    '                    it, so prediction and truth sit on the same row',
    '  ocv_prediction_error_mV  truth minus prediction, filled only when both',
    '                    exist for one rest. This is the 0.3% claim, measured.',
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
