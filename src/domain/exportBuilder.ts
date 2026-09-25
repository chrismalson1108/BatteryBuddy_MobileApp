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
const iso = (e: number | null | undefined) =>
  e == null || e === 0 ? '' : new Date(e * 1000).toISOString();

/** Filesystem-safe, so a car called "Dad's / Truck" cannot create a directory. */
export function slug(s: string): string {
  return (s || 'unnamed').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48)
      || 'unnamed';
}

export function buildExport(sel: ExportSelection, d: ExportInput): ZipEntry[] {
  const out: ZipEntry[] = [];
  const wantedVehicles = d.vehicles.filter(
    (v) => !sel.vehicleIds.length || sel.vehicleIds.includes(v.id));
  const wantedIds = new Set(wantedVehicles.map((v) => v.id));
  const devices = d.devices.filter((dv) => !dv.vehicle_id || wantedIds.has(dv.vehicle_id));
  const nameFor = (deviceId: string) => {
    const dv = d.devices.find((x) => x.device_id === deviceId);
    const v = dv?.vehicle_id ? d.vehicles.find((x) => x.id === dv.vehicle_id) : null;
    return slug(v?.name ?? deviceId);
  };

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
        'r_int_ohm_RAW', 'sample_count', 'bucket_ms',
        // --- derived, each next to the assumption behind it ---------------
        'r_int_at25_arrhenius_ohm', 'r_int_at25_cdr_ohm',
        'cca_est_device', 'cca_from_r_arrhenius', 'rated_cca',
      )];
      for (const c of all) {
        const t = c.tempC ?? 25;
        lines.push(row(
          c.seq, iso(c.epochS), c.uptimeMs, c.vRest, c.vMin, c.vMax,
          c.iPeak, c.iAtVmin, c.iMax, c.durationMs, c.tempC,
          c.rInt, c.sampleCount, c.bucketMs,
          c.rInt > 0 ? resistanceAt25C(c.rInt, t) : '',
          c.rInt > 0 ? resistanceAt25C_Cdr(c.rInt, t) : '',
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
          out.push(textEntry(`graphs/${stem}.svg`, waveformSvg(w.points, stem)));
        }
      }
    }
  }

  if (has(sel, 'ocv')) {
    for (const dv of devices) {
      const rows = (d.ocv[dv.device_id] ?? []).filter((r) => inRange(sel, r.epoch_s));
      if (!rows.length) continue;
      const lines = [row('epoch_iso', 'volts_RAW', 'temp_C', 'rested_s', 'soc_device_pct')];
      for (const r of rows) lines.push(row(iso(r.epoch_s), r.volts, r.temp_c, r.rested_s, r.soc));
      add(`ocv/${nameFor(dv.device_id)}.csv`, lines.join('\n'), rows.length);
    }
  }

  if (has(sel, 'samples')) {
    for (const dv of devices) {
      const rows = (d.samples[dv.device_id] ?? []).filter((r) => inRange(sel, r.epoch_s));
      if (!rows.length) continue;
      const lines = [row('epoch_iso', 'volts', 'amps', 'temp_C', 'soc_pct')];
      for (const r of rows) lines.push(row(iso(r.epoch_s), r.volts, r.amps, r.temp_c, r.soc));
      add(`samples/${nameFor(dv.device_id)}.csv`, lines.join('\n'), rows.length);
    }
  }

  if (has(sel, 'rollups')) {
    for (const dv of devices) {
      const rows = (d.rollups[dv.device_id] ?? []).filter((r) => inRange(sel, r.hour_s));
      if (!rows.length) continue;
      const lines = [row('hour_iso', 'v_min', 'v_max', 'v_avg', 'a_avg', 'temp_avg_C', 'soc_avg_pct')];
      for (const r of rows) {
        lines.push(row(iso(r.hour_s), r.v_min, r.v_max, r.v_avg, r.a_avg, r.temp_avg, r.soc_avg));
      }
      add(`rollups/${nameFor(dv.device_id)}.csv`, lines.join('\n'), rows.length);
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
    '  t_ms              ms from the start of the captured window, derived from',
    '                    the device\'s own bucket size, which is fractional',
    '                    (0.256 ms at full rate).',
    '  empty cell        not recorded, which is not the same as zero.',
  ].filter((l) => l !== '').join('\n') + '\n';
}

/**
 * A waveform as SVG.
 *
 * ⚠️ SVG RATHER THAN A RASTER IMAGE. There is no rasteriser in this app, and a
 * screenshot would be 390 px of phone-width chart with the UI around it. SVG is
 * text, opens in a browser, Word or Illustrator, and prints at any size.
 */
export function waveformSvg(points: { volts: number; amps: number }[], title: string): string {
  const W = 900, H = 320, PAD = 44;
  if (!points.length) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><text x="20" y="40">no data</text></svg>`;
  }
  const vs = points.map((p) => p.volts).filter(Number.isFinite);
  const lo = Math.min(...vs), hi = Math.max(...vs);
  const span = hi - lo || 1;
  const x = (i: number) => PAD + (i / (points.length - 1 || 1)) * (W - PAD * 2);
  const y = (v: number) => H - PAD - ((v - lo) / span) * (H - PAD * 2);
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.volts).toFixed(1)}`).join(' ');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `<rect width="${W}" height="${H}" fill="#fff"/>`,
    `<text x="${PAD}" y="24" font-family="sans-serif" font-size="14">${esc(title)}</text>`,
    `<text x="4" y="${PAD}" font-family="sans-serif" font-size="11">${hi.toFixed(2)} V</text>`,
    `<text x="4" y="${H - PAD}" font-family="sans-serif" font-size="11">${lo.toFixed(2)} V</text>`,
    `<path d="${path}" fill="none" stroke="#1b6ef3" stroke-width="1.4"/>`,
    `</svg>`,
  ].join('');
}
