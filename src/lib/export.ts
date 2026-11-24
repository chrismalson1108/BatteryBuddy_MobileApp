/**
 * CSV export. Writes to the app's cache directory and hands the file to the OS
 * share sheet — the sandbox on both platforms means a file the app writes is
 * not reachable by anything else until it is explicitly shared.
 */

import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import { attributeFixes } from '../domain/routeAttribution';
import { boardRouteContext, hoursOver } from './routeHolds';
import * as DB from '../db';
import { ALL_CRANKS_SINCE, boardSeqOf, crankFileStem, crankRef, isRekeyed } from '../domain/crankKey';
import { markFrozenTemps, markStartGaps } from './tempHealth';
import type { CrankEvent, WaveformPoint } from '../device/contract';
import { internalResistance, notAStart, partlyRecorded } from '../domain/estimation';
import { buildExport, type ExportInput } from '../domain/exportBuilder';
import { coveringAnnotations, dqFlagsFor, excludedAt, type DqAnnotation } from '../domain/dataQuality';
import { CFlag } from '../device/contract';
import { loadPersistedSocState } from '../state/socPersist';
import { has, type ExportSelection } from '../domain/exportSelection';
import { buildZip, toBase64 } from './zip';

// ⚠️ CR AS WELL AS LF: a bare CR ends the record for a strict RFC 4180
// reader, shifting every later field of the row (W2-075).
function esc(v: unknown): string {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * An upper bound past any real epoch. listSamples / listLinkEvents default
 * their upper bound to the phone's NOW, which silently drops anything the
 * board stamped ahead of the phone; an export is bounded by the user's date
 * range (applied in the builder) and by nothing else (W2-074).
 */
const NO_UPPER_BOUND = 2 ** 40;

/** Cranks per read. The archive pages past it; the legacy CSV caps at it and says so. */
const CRANK_PAGE = 5000;
/** Resting-voltage rows per device. A hit is reported in the README. */
const OCV_LIMIT = 5000;
/** Estimator reads per page, and the most pages read (200,000 reads, years at ~30 a day); a hit is reported. */
const ESTIMATOR_PAGE = 5000;
const ESTIMATOR_MAX_PAGES = 40;

/**
 * Every estimator read of a device, oldest first, PAGED (B4.5 review round 2). listEstimatorState is
 * ORDER BY read_at ASC LIMIT n, so one call kept the OLDEST 5000 reads and said nothing: past ~5 months
 * on 733a the crank grading's firmware timeline (TEM-8 capture_rev) would have missed the later OTAs and
 * estimator/*.csv its newest reads. Pages on read_at (>=, so rows sharing the boundary second are read
 * again and dropped by identity of position); stops at ESTIMATOR_MAX_PAGES and reports it.
 * No tie order can duplicate or drop a read across pages: estimator_state's primary key is
 * (device_id, read_at) (src/db/schema.ts), so at most one read of a device shares a second and the
 * skip count at the boundary is 0 or 1 (B4.5 review round 3).
 */
async function listAllEstimatorState(deviceId: string): Promise<{ rows: any[]; truncated: boolean }> {
  const rows: any[] = [];
  let since = 0;
  let skipAtSince = 0;
  for (let p = 0; p < ESTIMATOR_MAX_PAGES; p++) {
    const page: any[] = await DB.listEstimatorState(deviceId, since, ESTIMATOR_PAGE);
    // The first skipAtSince rows at read_at === since were already taken by the previous page.
    const fresh = page.slice(Math.min(skipAtSince, page.filter((r) => r.read_at === since).length));
    rows.push(...fresh);
    if (page.length < ESTIMATOR_PAGE) return { rows, truncated: false };
    const last = page[page.length - 1].read_at;
    // A whole page at one second cannot be paged past by read_at: stop and say so.
    if (last === since) return { rows, truncated: true };
    skipAtSince = page.filter((r) => r.read_at === last).length;
    since = last;
  }
  return { rows, truncated: true };
}

export async function exportCsv(): Promise<string | null> {
  // ⚠️ DEVICE-FIRST, NOT VEHICLE-FIRST. This walked vehicles and did
  // `const device = await getDeviceForVehicle(v.id); if (!device) continue;` —
  // but every measurement in this database hangs off device_id, not vehicle_id,
  // and devices.vehicle_id is ON DELETE SET NULL. So a device whose vehicle had
  // been deleted or re-created kept all its cranks and contributed NOTHING to
  // the export, silently, while the seeded demo fleet — three fake vehicles
  // that are created whenever the database is empty — exported in full. The
  // file then looked like a successful export of the wrong car.
  const devices = await DB.listDevices();
  // ⚠️ listAllVehicles, NOT listVehicles. The active list excludes archived
  // ones, and an export whose whole purpose is retaining every measurement for
  // later analysis must not drop a car the moment it is filed away - archiving
  // is how a finished test vehicle is retired, which makes its data MORE
  // interesting to the algorithm work, not less.
  const vehicles = await DB.listAllVehicles();
  if (!devices.length && !vehicles.length) return null;

  const vehicleById = new Map(vehicles.map((v) => [v.id, v]));
  const claimed = new Set<string>();

  const lines: string[] = [];
  lines.push('# BatteryBuddy export');
  lines.push(`# generated,${new Date().toISOString()}`);
  lines.push(`# devices,${devices.length},vehicles,${vehicles.length}`);

  // ⚠️ SAY WHICH ROWS ARE FAKE. seedDemoFleet() writes three vehicles of
  // generated data the first time the app opens on an empty database, and
  // nothing on the row distinguished them from a real measurement once they
  // were in a spreadsheet. Anything written by the simulator carries
  // transport = 'sim'; that is now a column, and it is called out up here too.
  const simCount = devices.filter((d) => d.transport === 'sim').length;
  if (simCount) {
    lines.push(`# WARNING,${simCount} of these devices are SIMULATED demo data (simulated=1), not measurements`);
  }
  lines.push('');
  // The columns mean different things per section, so each one says so rather
  // than leaving a reader to infer it from a header written for the first.
  lines.push('section,vehicle,device,timestamp,field1,field2,field3,field4,field5,field6,simulated');
  lines.push('# battery  field1..6 = brand,ratedCca,ratedAh,groupSize,chemistry,baselineOhms');
  lines.push('# crank    field1..6 = vRest,vMin,iPeak,durationMs,rIntMilliOhm,tempC');
  // B4.5 review round 2: the legacy file carries the archive's refusals in the only way its fixed six
  // fields allow - a blank cell, and a note row naming why.
  lines.push('#          rIntMilliOhm is blank where the resistance is not a measurement (not a start, a clipped');
  lines.push('#          current, or a data-quality window excluding crank resistance such as the 2026-10-18 ground');
  lines.push('#          test); tempC is blank where the temperature is not a measurement (a frozen sensor, a');
  lines.push('#          temperature annotation). A note row after the crank names the data-quality windows covering');
  lines.push('#          it. The archive (Settings > Export) carries the reasons and the qualifiers in columns.');
  lines.push('# waveform field1..6 = seq,tMs,volts,amps,tempC,-');
  lines.push('# ocv      field1..6 = volts,tempC,socPct,restedSeconds,-,-');
  lines.push('# rollup   field1..6 = vMin,vMax,vAvg,aAvg,tempAvg,socAvgPct');
  lines.push('# sample   field1..6 = volts,amps,tempC,socPercent,-,-');

  for (const device of devices) {
    const v = device.vehicle_id ? vehicleById.get(device.vehicle_id) ?? null : null;
    if (v) claimed.add(v.id);
    // A device with no vehicle still has its cranks exported, under a name that
    // says what happened rather than vanishing.
    const vname = v?.name ?? `(unassigned device ${device.label ?? device.device_id})`;
    const sim = device.transport === 'sim' ? '1' : '0';
    const battery = v ? await DB.currentBattery(v.id) : null;

    lines.push([
      'battery', esc(vname), esc(device.device_id),
      battery?.installed_at ? new Date(battery.installed_at * 1000).toISOString() : '',
      esc(battery?.brand), esc(battery?.rated_cca), esc(battery?.rated_ah),
      esc(battery?.group_size), esc(battery?.chemistry),
      esc(battery?.baseline_resistance), sim,
    ].join(','));

    // ⚠️ A CAP THAT IS HIT IS WRITTEN DOWN. This read 500, newest first, with
    // no marker, so past 500 the OLDEST cranks - the previous battery's, the
    // baseline any SOH trend is measured against - vanished from a file
    // labelled "everything" (W2-078). The full archive on the Export screen
    // pages through every crank.
    const listed = await DB.listCranks(device.device_id, CRANK_PAGE);
    // ⚠️ NOT CAUGHT, as in the archive: a file whose flags were silently left off would look clean.
    const anns = await DB.listAnnotations(device.device_id);
    // A stuck temperature is not printed as a temperature here either (tempHealth.ts). E34: with the gap to the board's
    // previous crank, so a loaded start's R is the one the app shows (dI from the load already flowing).
    const cranks = await markStartGaps(device.device_id, await markFrozenTemps(device.device_id, listed));
    if (cranks.length >= CRANK_PAGE) {
      lines.push(['note', esc(vname), esc(device.device_id), '',
                  `cranks truncated at ${CRANK_PAGE}`].join(','));
    }
    for (const c of cranks) {
      // ⚠️ B4.5 review round 2: #85-94 on 733a are real starts inside the 10-18 ground test at the frozen
      // 19.6 °C; this row printed their ~5.5 mΩ and 19.6 °C bare. internalResistance already refuses a
      // record that is not a start (#79-84); rIntExclusions adds the windows that exclude crank_r.
      const excl = rIntExclusions(c, anns, device.device_id);
      const r = excl.length ? null : internalResistance(c);
      // B4.5 review round 3: a crank under any live annotation excluding the temperature purpose
      // (INTERLEAVED, BOOT_BURST, BENCH, TEMP_INVALID... - 733a #4 and #79-84) is not printed as a
      // temperature either, as the archive's crank file and chart already do.
      const tempExcluded = c.epochS != null && Number.isFinite(c.epochS)
        && excludedAt(anns, device.device_id, c.epochS, 'temperature');
      const tempC = c.tempFrozen || tempExcluded ? '' : c.tempC?.toFixed(1) ?? '';
      lines.push([
        'crank', esc(vname), esc(device.device_id),
        c.epochS ? new Date(c.epochS * 1000).toISOString() : '',
        c.vRest.toFixed(3), c.vMin.toFixed(3), c.iPeak.toFixed(1),
        String(c.durationMs), r ? (r * 1000).toFixed(3) : '', tempC,
        sim,
      ].join(','));
      const kinds = c.epochS != null && Number.isFinite(c.epochS)
        ? [...new Set(anns.filter((a) => a.retracted_at == null && a.from_s <= c.epochS! && (a.to_s == null || a.to_s >= c.epochS!)).map((a) => a.kind))].sort()
        : [];
      if (excl.length || c.tempFrozen || tempExcluded || kinds.length) {
        const why = [
          ...(excl.length ? [`resistance not a measurement (${excl.join('; ')})`] : []),
          ...(c.tempFrozen || tempExcluded ? ['temperature not a measurement'] : []),
          ...(kinds.length ? [`data-quality windows: ${kinds.join('; ')}`] : []),
        ];
        lines.push(['note', esc(vname), esc(device.device_id),
                    c.epochS ? new Date(c.epochS * 1000).toISOString() : '',
                    esc(`${isRekeyed(c.seq) ? crankRef(c) : `crank ${c.seq}`}: ${why.join(' - ')}`)].join(','));
      }

      // ⚠️ THE WAVEFORM IS THE ONLY THING HERE THAT CANNOT BE RE-DERIVED. The
      // summary row above is six numbers about a 2-second event sampled at
      // 3906 SPS; the shape of the dip — how fast it fell, whether it recovered
      // between compression strokes, where the current peaked against it — is
      // the measurement, and it was already sitting in the waveforms table and
      // being dropped on the floor by this export. Emitted per point with the
      // crank's seq in field1 so a spreadsheet can filter one event out of
      // several. Only cranks whose waveform has actually been downloaded have a
      // row; tapping the event in the app is what fetches it.
      const wave = await DB.getWaveform(device.device_id, c.seq);
      if (wave) {
        for (const pt of wave) {
          lines.push([
            'waveform', esc(vname), esc(device.device_id),
            c.epochS ? new Date(c.epochS * 1000).toISOString() : '',
            // Three decimals: points are 0.256 ms apart at full rate, and
            // whole ms put four of them on one timestamp (W2-069).
            String(c.seq), pt.tMs.toFixed(3), pt.volts.toFixed(3),
            pt.amps.toFixed(1), tempC, '', sim,
          ].join(','));
        }
      }
    }

    // ⚠️ RESTING VOLTAGE WAS NEVER EXPORTED, AND IT IS THE ONE DIRECT READ OF
    // STATE OF CHARGE THIS PRODUCT HAS. Everything else infers charge; an OCV
    // row measures it. It is also what the error-learning step corrects the
    // coulomb count against, so a dataset without it cannot be used to tune the
    // gains offline - which is most of the reason this export exists.
    const ocvRows = await DB.listOcv(device.device_id, 0, 100000);
    for (const o of ocvRows) {
      lines.push([
        'ocv', esc(vname), esc(device.device_id),
        new Date(o.epoch_s * 1000).toISOString(),
        o.volts.toFixed(4), o.temp_c?.toFixed(2) ?? '',
        o.soc != null ? (o.soc * 100).toFixed(1) : '',
        o.rested_s != null ? String(o.rested_s) : '', '', '', sim,
      ].join(','));
    }

    // Hourly aggregates outlive the raw samples the phone prunes at 30 days, so
    // they are the only long-range record on this device.
    const rollups = await DB.listRollups(device.device_id, 0);
    for (const r of rollups) {
      lines.push([
        'rollup', esc(vname), esc(device.device_id),
        new Date(r.hour_s * 1000).toISOString(),
        r.v_min?.toFixed(3) ?? '', r.v_max?.toFixed(3) ?? '', r.v_avg?.toFixed(3) ?? '',
        r.a_avg?.toFixed(3) ?? '', r.temp_avg?.toFixed(2) ?? '',
        r.soc_avg != null ? (r.soc_avg * 100).toFixed(1) : '', sim,
      ].join(','));
    }

    const samples = await DB.listSamples(device.device_id, 0, NO_UPPER_BOUND);
    for (const sm of samples) {
      lines.push([
        'sample', esc(vname), esc(device.device_id),
        new Date(sm.epoch_s * 1000).toISOString(),
        sm.volts.toFixed(3), sm.amps.toFixed(3), sm.temp_c?.toFixed(2) ?? '',
        sm.soc != null ? (sm.soc * 100).toFixed(1) : '', '', '', sim,
      ].join(','));
    }
  }

  // A vehicle no device is bound to has no measurements, but leaving it out
  // entirely is what made the old export look like it had covered everything.
  for (const v of vehicles) {
    if (claimed.has(v.id)) continue;
    lines.push([
      'vehicle-no-device', esc(v.name), '', '',
      esc(v.make), esc(v.model), esc(v.year), '', '', '', '0',
    ].join(','));
  }

  return writeAndShare('batterybuddy-export.csv', lines.join('\n'), 'text/csv');
}

/** Write into the cache directory and hand the file to the OS share sheet. */
async function writeAndShare(name: string, body: string, mime: string): Promise<string> {
  const dir = FileSystem.Paths?.cache?.uri ?? (FileSystem as any).cacheDirectory;
  const uri = `${dir}${dir.endsWith('/') ? '' : '/'}${name}`;

  // expo-file-system exposes a new File API in SDK 54+; fall back to the legacy
  // writeAsStringAsync so this keeps working across either.
  if ((FileSystem as any).File) {
    const f = new (FileSystem as any).File(uri);
    try { f.delete(); } catch {}
    f.create();
    f.write(body);
  } else {
    await (FileSystem as any).writeAsStringAsync(uri, body);
  }

  if (await Sharing.isAvailableAsync()) {
    // The MIME type is the caller's, not a constant: sharing an SVG as
    // text/csv makes the OS offer the wrong apps and some refuse it outright.
    await Sharing.shareAsync(uri, { mimeType: mime, dialogTitle: name });
  }
  return uri;
}

/* ------------------------- one crank, on its own ------------------------- */

/**
 * Export a single crank: its full waveform as CSV, and the same trace as an SVG.
 *
 * ⚠️ SVG RATHER THAN A SCREENSHOT. There is no rasteriser in this app, and a
 * screenshot of a phone-width chart is useless in a report — it is 390 px wide
 * and carries the surrounding UI. SVG is text, opens in a browser, Word, Pages
 * or Illustrator, prints at any size, and can be written with nothing but
 * string concatenation.
 *
 * The CSV is the waveform at full stored resolution with a header block of
 * everything the record measured, so the file is self-describing once it has
 * left the phone.
 */
export function buildCrankSvg(e: CrankEvent, pts: WaveformPoint[], title: string): string {
  const W = 960, H = 480, L = 68, R = 64, T = 48, B = 56;
  const pw = W - L - R, ph = H - T - B;
  const ts = pts.map((p) => p.tMs), vs = pts.map((p) => p.volts), as = pts.map((p) => p.amps);
  const t0 = Math.min(...ts), t1 = Math.max(...ts);
  // Voltage axis padded a little so the trace never touches the frame.
  const v0 = Math.min(...vs, e.vMin) - 0.4, v1 = Math.max(...vs, e.vRest, e.vMax ?? 0) + 0.4;
  const a0 = Math.min(...as), a1 = Math.max(...as);
  const x = (t: number) => L + ((t - t0) / Math.max(1e-6, t1 - t0)) * pw;
  const yv = (v: number) => T + ph - ((v - v0) / Math.max(1e-6, v1 - v0)) * ph;
  const ya = (a: number) => T + ph - ((a - a0) / Math.max(1e-6, a1 - a0)) * ph;
  const path = (f: (i: number) => number) =>
    pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.tMs).toFixed(1)},${f(i).toFixed(1)}`).join('');
  const esc = (v: string) => v.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]!));

  // Gridlines every whole volt, and the trigger at t = 0 when there is history
  // in front of it — that line is the whole point of the pre-trigger buffer.
  const grid: string[] = [];
  for (let v = Math.ceil(v0); v <= v1; v++) {
    grid.push(`<line x1="${L}" y1="${yv(v).toFixed(1)}" x2="${W - R}" y2="${yv(v).toFixed(1)}" stroke="#e5e7eb"/>`);
    grid.push(`<text x="${L - 8}" y="${(yv(v) + 4).toFixed(1)}" text-anchor="end" font-size="12" fill="#6b7280">${v} V</text>`);
  }
  const trigger = t0 < 0
    ? `<line x1="${x(0).toFixed(1)}" y1="${T}" x2="${x(0).toFixed(1)}" y2="${T + ph}" stroke="#9ca3af" stroke-dasharray="4 3"/>
       <text x="${(x(0) + 5).toFixed(1)}" y="${T + 14}" font-size="11" fill="#6b7280">trigger</text>`
    : '';
  const catchLine = e.tCatchMs != null && e.tCatchMs >= t0 && e.tCatchMs <= t1
    ? `<line x1="${x(e.tCatchMs).toFixed(1)}" y1="${T}" x2="${x(e.tCatchMs).toFixed(1)}" y2="${T + ph}" stroke="#16794a" stroke-dasharray="6 3"/>
       <text x="${(x(e.tCatchMs) + 5).toFixed(1)}" y="${T + 30}" font-size="11" fill="#16794a">engine caught</text>`
    : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="-apple-system, Helvetica, Arial, sans-serif">
  <rect width="${W}" height="${H}" fill="#ffffff"/>
  <text x="${L}" y="26" font-size="16" font-weight="600" fill="#111827">${esc(title)}</text>
  <text x="${L}" y="${H - 18}" font-size="12" fill="#6b7280">Time from trigger (ms)${
    e.bucketMs != null ? ` · ${e.bucketMs.toFixed(3)} ms per point` : ''
  } · ${pts.length} points</text>
  ${grid.join('\n  ')}
  ${trigger}
  ${catchLine}
  <path d="${path((i) => ya(as[i]))}" fill="none" stroke="#d94545" stroke-width="1.4" opacity="0.85"/>
  <path d="${path((i) => yv(vs[i]))}" fill="none" stroke="#1f4fd8" stroke-width="2"/>
  <text x="${W - R + 8}" y="${T + 12}" font-size="12" fill="#d94545">A</text>
  <text x="${W - R + 8}" y="${T + 28}" font-size="11" fill="#6b7280">${a0.toFixed(0)}…${a1.toFixed(0)}</text>
  <circle cx="${x(e.tVminMs ?? 0).toFixed(1)}" cy="${yv(e.vMin).toFixed(1)}" r="4" fill="#1f4fd8"/>
  <text x="${(x(e.tVminMs ?? 0) + 8).toFixed(1)}" y="${(yv(e.vMin) + 16).toFixed(1)}" font-size="12" font-weight="600" fill="#1f4fd8">${e.vMin.toFixed(3)} V</text>
</svg>`;
}

/**
 * Why the board's own r_int on this record is not a measurement (B4.5, the B2.2 hand-off): the record is
 * not a start (current INTO the battery at the dip), it is partly recorded (sohEstimation.partlyRecorded: the
 * monitor missed part of the event), the current clipped, or a live data-quality
 * annotation that excludes crank resistance covers it (the 2026-10-18 ground test, a rail, a boot burst,
 * the bench, an install change). Empty when none applies. The same reasons the archive's
 * r_int_raw_excluded column gives.
 */
export function rIntExclusions(e: CrankEvent, annotations: readonly DqAnnotation[] = [], deviceId?: string | null): string[] {
  const out: string[] = [];
  if (notAStart(e)) out.push('not-a-start');
  if (partlyRecorded(e)) out.push('partly-recorded');
  if (e.flags & CFlag.CURRENT_CLIPPED) out.push('current-clipped');
  if (deviceId && e.epochS != null && Number.isFinite(e.epochS)) {
    for (const a of coveringAnnotations(annotations, deviceId, e.epochS, e.epochS, 'crank_r')) if (!out.includes(a.kind)) out.push(a.kind);
  }
  return out;
}

/**
 * The CSV text for one crank. Split out so it can be tested without a filesystem.
 *
 * ⚠️ AN EXCLUDED r_int IS NEVER PRINTED AS THE RESISTANCE (B4.5, B2.2 hand-off). When rIntExclusions
 * names a reason, '# r_int_mohm' is blank and the board's value moves to '# r_int_mohm_excluded' with the
 * reasons beside it: kept as recorded, never read as a measurement. `ctx` carries the device's
 * annotations; without them only the record's own evidence (not a start, clipped) can flag it.
 */
export function buildCrankCsv(
  e: CrankEvent, pts: WaveformPoint[], vehicleName: string,
  ctx: { annotations?: readonly DqAnnotation[]; deviceId?: string | null } = {},
): string {
  const when = e.epochS ? new Date(e.epochS * 1000).toISOString() : `uptime ${e.uptimeMs} ms`;
  const n = (v: number | null | undefined, d = 3) => (v == null ? '' : v.toFixed(d));
  const excluded = rIntExclusions(e, ctx.annotations ?? [], ctx.deviceId);
  const rMohm = e.rInt ? (e.rInt * 1000).toFixed(3) : '';

  const L: string[] = [];
  L.push(`# BatteryBuddy crank event`);
  L.push(`# vehicle,${esc(vehicleName)}`);
  L.push(`# seq,${e.seq}`);
  if (isRekeyed(e.seq)) L.push(`# board_seq,${boardSeqOf(e.seq)}`);
  L.push(`# captured,${when}`);
  L.push(`# v_rest_v,${n(e.vRest)}`);
  L.push(`# v_min_v,${n(e.vMin)}`);
  L.push(`# v_max_v,${n(e.vMax)}`);
  L.push(`# sag_v,${n(e.vRest - e.vMin)}`);
  L.push(`# i_peak_a,${n(e.iPeak, 2)}`);
  L.push(`# i_at_vmin_a,${n(e.iAtVmin, 2)}`);
  L.push(`# i_max_a,${n(e.iMax, 2)}`);
  L.push(`# t_vmin_ms,${e.tVminMs ?? ''}`);
  L.push(`# t_ipeak_ms,${e.tIpeakMs ?? ''}`);
  L.push(`# t_recover_ms,${e.tRecoverMs ?? ''}`);
  L.push(`# t_catch_ms,${e.tCatchMs ?? ''}`);
  L.push(`# duration_ms,${e.durationMs}`);
  L.push(`# raw_samples,${e.sampleCount}`);
  L.push(`# r_int_mohm,${excluded.length ? '' : rMohm}`);
  if (excluded.length) L.push(`# r_int_mohm_excluded,${rMohm},${excluded.join(';')}   board value, NOT a measurement`);
  if (ctx.deviceId && e.epochS != null && Number.isFinite(e.epochS)) {
    L.push(`# dq_flags,${dqFlagsFor(ctx.annotations ?? [], ctx.deviceId, e.epochS)}`);
  }
  // ⚠️ SAY WHOSE TEMPERATURE THIS IS. A column called "temp" in a spreadsheet
  // is read as the battery's, and the health maths is temperature-normalised -
  // so a board reading used as a battery reading biases the result silently.
  L.push(`# board_temp_c,${n(e.tempC, 2)}   NOT battery temperature`);
  L.push(`# bucket_ms,${e.bucketMs ?? ''}`);
  L.push(`# pre_trigger_points,${e.prePoints}`);
  L.push(`# flags,0x${e.flags.toString(16)}`);
  L.push(`#`);
  L.push(`# Negative t_ms is BEFORE the trigger: the detector needs ~80 ms of`);
  L.push(`# fall to recognise a crank, so the board keeps a rolling history.`);
  L.push(`# Current is signed: negative = out of the battery.`);
  L.push(`# Every current scales linearly with the shunt, which is a chosen`);
  L.push(`# 100 uOhm and has not been verified against a clamp meter.`);
  L.push(`t_ms,volts,amps`);
  for (const p of pts) L.push(`${p.tMs.toFixed(3)},${p.volts.toFixed(3)},${p.amps.toFixed(2)}`);
  return L.join('\n');
}

export async function exportCrank(
  e: CrankEvent,
  pts: WaveformPoint[],
  vehicleName: string,
  /** The crank's device, so its data-quality annotations can flag the r_int (B4.5; B4.2 passes it). */
  deviceId?: string | null,
): Promise<string | null> {
  const when = e.epochS ? new Date(e.epochS * 1000).toISOString() : `uptime ${e.uptimeMs} ms`;
  const stem = `crank-${crankFileStem(e.seq)}`;
  // Not caught, as in gatherExportInput: an empty list on a failed read would print an excluded r_int as
  // the resistance.
  const annotations: DqAnnotation[] = deviceId ? await DB.listAnnotations(deviceId) : [];
  const csv = await writeAndShare(`${stem}.csv`, buildCrankCsv(e, pts, vehicleName, { annotations, deviceId }), 'text/csv');
  if (pts.length > 1) {
    await writeAndShare(
      `${stem}.svg`,
      buildCrankSvg(e, pts, `${vehicleName} — ${crankRef(e)}  ·  ${when}`),
      'image/svg+xml',
    );
  }
  return csv;
}

/* ------------------------- the selectable export ------------------------- */

/**
 * Read everything the selection could need, then hand it to the pure builder.
 *
 * ⚠️ THE READ IS SEPARATE FROM THE BUILD ON PURPOSE. The old exportCsv did both
 * in one function and its output was therefore untestable, which is how it
 * spent months exporting the demo fleet while silently skipping a real car.
 * Everything that DECIDES anything lives in exportBuilder and is covered by
 * __tests__/exportBuilder.test.ts; this function only fetches.
 */
export async function gatherExportInput(
  sel: ExportSelection, appVersion: string,
): Promise<ExportInput> {
  const vehicles = await DB.listAllVehicles();
  const devices = await DB.listDevices();

  const batteries: any[] = [];
  for (const v of vehicles) batteries.push(...await DB.batteryHistory(v.id));

  const cranks: Record<string, any[]> = {};
  const truncated: NonNullable<ExportInput['truncated']> = [];
  const waveforms: Record<string, { seq: number; points: any[] }[]> = {};
  const ocv: Record<string, any[]> = {};
  const samples: Record<string, any[]> = {};
  const rollups: Record<string, any[]> = {};
  const estimator: Record<string, any[]> = {};
  const locations: Record<string, any[]> = {};
  const locationsExcluded: NonNullable<ExportInput['locationsExcluded']> = {};
  const linkEvents: Record<string, any[]> = {};
  // ⚠️ READ FOR EVERY DEVICE, WHATEVER IS SELECTED. calibration.csv sits beside
  // devices.csv and is what places every amp figure against the zero it was
  // measured under (W1-051); the builder writes it only when these rows exist,
  // and nothing used to read them. One row per Config read, so it is small.
  const calibration: NonNullable<ExportInput['calibration']> = {};
  // B4.5: every annotation (retracted ones too: annotations.csv is the record) and, for the charge
  // file, the phone's persisted count.
  const annotations: NonNullable<ExportInput['annotations']> = {};
  const socState: NonNullable<ExportInput['socState']> = {};

  // A chosen vehicle brings the vehicles merged into it (OPEN_WORK E16), each still under its own name and battery.
  const mergedVehicleIds: string[] = [];
  for (const id of sel.vehicleIds) mergedVehicleIds.push(...(await DB.vehiclesMergedInto(id)).map((v) => v.id));
  const chosen = [...sel.vehicleIds, ...mergedVehicleIds];
  const wantVehicle = (id: string | null) => !chosen.length
    || (id != null && chosen.includes(id));

  // ⚠️ A CHOSEN VEHICLE'S RECORDS, EVEN IF ITS BOARD HAS GONE ON TO ANOTHER ONE (DB.movedBoardForVehicle). Choosing it used to
  // export nothing of its own. The board is whole: an export retains everything, and each crank row names its battery.
  const movedBoards: NonNullable<ExportInput['movedBoards']> = {};
  for (const id of chosen) {
    const moved = await DB.movedBoardForVehicle(id);
    if (moved) movedBoards[moved.device.device_id] = { vehicleId: id, lastCrankS: moved.lastCrankS };
  }

  for (const d of devices) {
    if (!wantVehicle(d.vehicle_id) && !movedBoards[d.device_id]) continue;

    if (has(sel, 'cranks') || has(sel, 'waveforms') || has(sel, 'graphs')) {
      // ⚠️ NO battery filter AND a high limit. An export exists to retain
      // everything; scoping to the current battery is what the SCREENS do, and
      // it would drop the previous battery's history - which on a project that
      // swaps batteries to test SOH is the most interesting data in the file.
      //
      // ⚠️ listCranksForSyncSince, NOT listCranks, AND PAGED. rowToCrank drops
      // battery_id, so every crank used to be given the vehicle's NEWEST
      // battery's rating, and a two-battery vehicle's cranks could not be
      // split (W2-071). This read carries batteryId, runs oldest first by seq,
      // and pages on the last seq until the device has no more - so there is
      // no cap to hit.
      const all: any[] = [];
      // From ALL_CRANKS_SINCE, not -1: a re-keyed start (seq < 0, crankKey.ts) sorts first.
      for (let since = ALL_CRANKS_SINCE; ;) {
        const page = await DB.listCranksForSyncSince(d.device_id, since, CRANK_PAGE);
        all.push(...page);
        if (page.length < CRANK_PAGE) break;
        since = page[page.length - 1].seq;
      }
      // A stuck temperature corrects nothing in the export either (tempHealth.ts).
      cranks[d.device_id] = await markFrozenTemps(d.device_id, all);
    }
    if (has(sel, 'waveforms') || has(sel, 'graphs')) {
      const have = await DB.waveformSeqs(d.device_id);
      const list: { seq: number; points: any[] }[] = [];
      for (const c of cranks[d.device_id] ?? []) {
        if (!have.has(c.seq)) continue;
        if (sel.crankSeqs && !sel.crankSeqs.includes(c.seq)) continue;
        const pts = await DB.getWaveform(d.device_id, c.seq);
        if (pts?.length) list.push({ seq: c.seq, points: pts });
      }
      waveforms[d.device_id] = list;
    }
    // B4.5 review: read for the cranks too. The SOC gate's stored anchors come from these readings, so
    // grading a crank without them could only differ from fleetHealth (which reads them) - the builder
    // writes ocv/*.csv only when 'ocv' is selected.
    if (has(sel, 'ocv') || has(sel, 'cranks')) {
      // listOcv is NEWEST first and the builder sorts; a full read means the
      // oldest rows may be missing, which only the README can say.
      ocv[d.device_id] = await DB.listOcv(d.device_id, 0, OCV_LIMIT);
      if (has(sel, 'ocv') && ocv[d.device_id].length >= OCV_LIMIT) {
        truncated.push({ kind: 'ocv', device_id: d.device_id, limit: OCV_LIMIT });
      }
    }
    // ⚠️ THE SLOW LOG IS READ FOR THREE SELECTIONS, AND WRITTEN FOR ONE. The
    // ocv_methods scoreboard (estimator) finds its rests in it and the routes
    // join their volts and amps against it, so unticking "Slow log" silently
    // emptied both (W2-073). The builder still writes samples/*.csv only when
    // 'samples' is selected; this only makes the data the others need exist.
    // B4.5: and for the cranks, whose rest class, pre-crank temperature, SOC-gate anchors and lagged
    // temperature are read from it (exactly as fleetHealth grades them).
    if (has(sel, 'samples') || has(sel, 'estimator') || has(sel, 'locations') || has(sel, 'cranks')) {
      samples[d.device_id] = await DB.listSamples(d.device_id, 0, NO_UPPER_BOUND);
    }
    if (has(sel, 'samples')) {
      // Shipped with the samples rather than as its own selection: it is the
      // caveat ON that file, and an archive that carries the gaps without the
      // explanation is the case this exists to prevent.
      linkEvents[d.device_id] = await DB.listLinkEvents(d.device_id, 0, NO_UPPER_BOUND);
    }
    if (has(sel, 'rollups')) rollups[d.device_id] = await DB.listRollups(d.device_id, 0);
    // B4.5 review: for the cranks too - the capture revision of a crank that does not carry its own is
    // read off the firmware timeline these reads give (TEM-8). Written only when 'estimator' is selected.
    if (has(sel, 'estimator') || has(sel, 'cranks')) {
      const est = await listAllEstimatorState(d.device_id);
      estimator[d.device_id] = est.rows;
      if (est.truncated) {
        truncated.push({ kind: 'estimator', device_id: d.device_id, limit: ESTIMATOR_PAGE * ESTIMATOR_MAX_PAGES, missing: 'newest' });
      }
    }
    // The range filter is applied in the builder, so the read is unbounded and
    // one code path decides what "in range" means for every kind.
    // ⚠️ E45: ONLY THE FIXES THAT ARE THIS CAR'S. A phone that left the car's parked spot in another car
    // recorded that car's drive under this board (the Silverback Corolla's 11 ghost sessions, E44); the
    // board's own log shows the car parked through them. They stay in the database and are left out here,
    // as on every screen; the README says how many and why (routeAttribution.attributeFixes).
    if (has(sel, 'locations')) {
      const raw = await DB.listLocations(d.device_id, 0, NO_UPPER_BOUND);
      const log = (samples[d.device_id] ?? []).map((r: DB.SampleRow) => ({ epoch_s: r.epoch_s, volts: r.volts, amps: r.amps }));
      const hours = raw.length ? await hoursOver(d.device_id, raw[0].epoch_s - 3600, raw[raw.length - 1].epoch_s + 3600) : [];
      const a = attributeFixes(d.device_id, raw, log, hours, await boardRouteContext(d.device_id));
      locations[d.device_id] = a.kept;
      if (a.excluded.length) locationsExcluded[d.device_id] = a.excluded;
    }
    calibration[d.device_id] = await DB.listDeviceCalibration(d.device_id);
    // ⚠️ NOT CAUGHT: an archive whose dq columns were silently left empty would look clean. A failed read
    // fails the export, which the screen reports.
    annotations[d.device_id] = await DB.listAnnotations(d.device_id, { includeRetracted: true });
    if (has(sel, 'estimator')) {
      try {
        const p = await loadPersistedSocState(d.device_id);
        // unverifiedFromS travels too (C5): decodeCount never restores the unchecked gap, and without it
        // the builder could not withhold a count the home card withholds (B4.5 review).
        if (p.state) socState[d.device_id] = { state: p.state, savedAtS: p.savedAtS, unverifiedFromS: p.unverifiedFromS };
      } catch { /* no persisted count: charge_now.csv leaves the device out */ }
    }
    // The rollups too when cranks are exported: the rest class falls back to them once the raw log is pruned.
    if (has(sel, 'cranks') && !has(sel, 'rollups')) rollups[d.device_id] = await DB.listRollups(d.device_id, 0);
  }

  return {
    movedBoards,
    mergedVehicleIds,
    generatedAt: new Date(),
    appVersion,
    vehicles, batteries, devices, cranks, waveforms, ocv, samples, rollups, estimator, locations, locationsExcluded, linkEvents,
    calibration,
    annotations,
    socState,
    truncated,
    // true = include acknowledged. An export that dropped dismissed alerts
    // would hide exactly the ones that were dealt with.
    alerts: has(sel, 'alerts') ? await DB.listAlerts(true) : [],
  } as ExportInput;
}

/** Build the archive and hand it to the share sheet. Returns its uri. */
export async function exportArchive(
  sel: ExportSelection, appVersion: string,
): Promise<{ uri: string; files: number; bytes: number }> {
  const data = await gatherExportInput(sel, appVersion);
  const entries = buildExport(sel, data);
  const zip = buildZip(entries, data.generatedAt);
  const stamp = data.generatedAt.toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const uri = await writeBinaryAndShare(
    `batterybuddy-${stamp}.zip`, zip, 'application/zip');
  return { uri, files: entries.length, bytes: zip.length };
}

/**
 * Binary sibling of writeAndShare.
 *
 * ⚠️ BASE64, NOT A STRING. writeAndShare's f.write(body) takes text; handing
 * it a Uint8Array coerced to a string mangles every byte above 0x7F and the
 * archive is corrupt in a way no test of the BUILDER can catch.
 */
async function writeBinaryAndShare(name: string, bytes: Uint8Array, mime: string): Promise<string> {
  const dir = FileSystem.Paths?.cache?.uri ?? (FileSystem as any).cacheDirectory;
  const uri = `${dir}${dir.endsWith('/') ? '' : '/'}${name}`;

  if ((FileSystem as any).File) {
    const f = new (FileSystem as any).File(uri);
    try { f.delete(); } catch {}
    f.create();
    f.write(bytes);
  } else {
    // ⚠️ BASE64 ONLY HERE, on the legacy API that needs it. It was computed
    // unconditionally, so the File path - SDK 57's, the one that ships - paid
    // for a second full copy of the archive as a string and threw it away
    // (W2-070).
    await (FileSystem as any).writeAsStringAsync(uri, toBase64(bytes), { encoding: 'base64' });
  }
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(uri, { mimeType: mime, dialogTitle: name });
  }
  return uri;
}
