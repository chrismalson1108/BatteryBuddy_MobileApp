/**
 * CSV export. Writes to the app's cache directory and hands the file to the OS
 * share sheet — the sandbox on both platforms means a file the app writes is
 * not reachable by anything else until it is explicitly shared.
 */

import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import * as DB from '../db';
import { internalResistance } from '../domain/estimation';

function esc(v: unknown): string {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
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
  const vehicles = await DB.listVehicles();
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
  lines.push('# waveform field1..6 = seq,tMs,volts,amps,tempC,-');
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

    const cranks = await DB.listCranks(device.device_id, 500);
    for (const c of cranks) {
      const r = internalResistance(c);
      lines.push([
        'crank', esc(vname), esc(device.device_id),
        c.epochS ? new Date(c.epochS * 1000).toISOString() : '',
        c.vRest.toFixed(3), c.vMin.toFixed(3), c.iPeak.toFixed(1),
        String(c.durationMs), r ? (r * 1000).toFixed(3) : '', c.tempC?.toFixed(1) ?? '',
        sim,
      ].join(','));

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
            String(c.seq), pt.tMs.toFixed(0), pt.volts.toFixed(3),
            pt.amps.toFixed(1), c.tempC?.toFixed(1) ?? '', '', sim,
          ].join(','));
        }
      }
    }

    const samples = await DB.listSamples(device.device_id, 0);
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

  const csv = lines.join('\n');
  const dir = FileSystem.Paths?.cache?.uri ?? (FileSystem as any).cacheDirectory;
  const uri = `${dir}${dir.endsWith('/') ? '' : '/'}batterybuddy-export.csv`;

  // expo-file-system exposes a new File API in SDK 54+; fall back to the legacy
  // writeAsStringAsync so this keeps working across either.
  if ((FileSystem as any).File) {
    const f = new (FileSystem as any).File(uri);
    try { f.delete(); } catch {}
    f.create();
    f.write(csv);
  } else {
    await (FileSystem as any).writeAsStringAsync(uri, csv);
  }

  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(uri, { mimeType: 'text/csv', dialogTitle: 'Export BatteryBuddy data' });
  }
  return uri;
}
