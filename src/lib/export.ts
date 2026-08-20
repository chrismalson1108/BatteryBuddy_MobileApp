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
  const vehicles = await DB.listVehicles();
  if (!vehicles.length) return null;

  const lines: string[] = [];
  lines.push('# BatteryBuddy export');
  lines.push(`# generated,${new Date().toISOString()}`);
  lines.push('');
  lines.push('section,vehicle,device,timestamp,field1,field2,field3,field4,field5,field6');

  for (const v of vehicles) {
    const device = await DB.getDeviceForVehicle(v.id);
    if (!device) continue;
    const battery = await DB.currentBattery(v.id);

    lines.push([
      'battery', esc(v.name), esc(device.device_id),
      battery?.installed_at ? new Date(battery.installed_at * 1000).toISOString() : '',
      esc(battery?.brand), esc(battery?.rated_cca), esc(battery?.rated_ah),
      esc(battery?.group_size), esc(battery?.chemistry),
      esc(battery?.baseline_resistance),
    ].join(','));

    const cranks = await DB.listCranks(device.device_id, 500);
    for (const c of cranks) {
      const r = internalResistance(c);
      lines.push([
        'crank', esc(v.name), esc(device.device_id),
        c.epochS ? new Date(c.epochS * 1000).toISOString() : '',
        c.vRest.toFixed(3), c.vMin.toFixed(3), c.iPeak.toFixed(1),
        String(c.durationMs), r ? (r * 1000).toFixed(3) : '', c.tempC?.toFixed(1) ?? '',
      ].join(','));
    }

    const samples = await DB.listSamples(device.device_id, 0);
    for (const s of samples) {
      lines.push([
        'sample', esc(v.name), esc(device.device_id),
        new Date(s.epoch_s * 1000).toISOString(),
        s.volts.toFixed(3), s.amps.toFixed(3), s.temp_c?.toFixed(2) ?? '',
        s.soc != null ? (s.soc * 100).toFixed(1) : '', '', '',
      ].join(','));
    }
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
