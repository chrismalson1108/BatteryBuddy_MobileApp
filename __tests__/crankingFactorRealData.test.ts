/// <reference types="node" />
/**
 * The real-data evidence behind judging the health factor "Cranking voltage" on the sustained voltage (OPEN_WORK
 * E46 D1). Opt-in: BB_PERF_DATA=<dir> (test-utils/perfRealData.ts says what goes in it; only the
 * `<device>.crank_events.json` and `<device>.waveforms.json` files and batteries.json are read here). Skipped
 * without it - the rows are a user's production data and are never committed.
 *
 * For every crank of every board in BB_PERF_DEVICES it prints one row: the battery it is stamped to, vMin, the
 * sustained voltage and trough after inrush (crankQuality), the factor's OLD verdict (the instantaneous vMin against
 * CRANK_FLOOR_V) and its NEW one (crankVerdict: isWeakCrank, with no verdict on a record without phase timing), and
 * the counts per battery. A no-start or a record that is not a start is listed as "left out": the factor does not
 * judge it (sohEstimation.computeSoh).
 *
 * What it asserts can fail (D1 review: the earlier "cleared starts are above the floor" check restated isWeakCrank's
 * definition and could not): the new rule never warns where the old one did not; every cleared start (old WARN, new
 * ok) had a window bounded by its own tVminMs and tCatchMs, so its sustained figure is a cranking mean and not one
 * that runs on into the alternator; and the cleared starts' lowest sustained voltage is the margin the PR quotes.
 *
 * ⚠️ COVERAGE: this data has no cold start (coldest 7.6 °C) and no fully recorded start rested below 12.05 V, so it
 * says nothing about cold or low-charge starts; those rest on the synthetic cases in crankingVoltageFactor.test.ts.
 */
import * as fs from 'fs';
import * as path from 'path';
import { PERF_DIR } from '../test-utils/perfRealData';
import { CRANK_FLOOR_V } from '../src/domain/chemistry';
import { crankQuality, crankVerdict } from '../src/domain/crankQuality';
import { notAStart, partlyRecorded } from '../src/domain/sohEstimation';
import { CFlag, type CrankEvent, type WaveformPoint } from '../src/device/contract';

const run = PERF_DIR ? test : test.skip;
const DEVICES = (process.env.BB_PERF_DEVICES ?? '1c8f5733cfae,1c8f5733ce4a,441d644f733a,1cc3abf50692').split(',');

/** db/index.ts getWaveform's reconstruction of the time axis from bucket_ms / pre_points. */
function traceOf(points: string | unknown[], bucketMs: number | null, prePoints: number | null): WaveformPoint[] {
  const arr = (typeof points === 'string' ? JSON.parse(points) : points) as [number, number, number][];
  const pre = prePoints ?? 0;
  return arr.map(([tMs, volts, amps], i) => ({
    tMs: bucketMs ? Math.round((i - pre) * bucketMs * 1000) / 1000 : tMs, volts, amps,
  }));
}

run('every real crank: the old factor verdict (vMin), the new one (crankVerdict), per battery', () => {
  const { rowToCrank } = require('../src/db');
  const read = (f: string) => JSON.parse(fs.readFileSync(path.join(PERF_DIR, f), 'utf8')) as Record<string, any>[];
  const batteries = new Map(read('batteries.json').map((b) => [b.id as string, b]));
  type Row = {
    device: string; seq: number; epochS: number | null; battery: string; vMin: number; sustained: number | null;
    trough: number | null; partly: boolean; hasTrace: boolean; old: boolean; weak: boolean | null; rInt: number | null;
    /** A no-start or not a start: the factor leaves it out. */
    leftOut: boolean; tVminMs: number | null; tCatchMs: number | null; tempC: number | null; vRest: number;
  };
  const rows: Row[] = [];
  for (const d of DEVICES) {
    const cranks = read(`${d}.crank_events.json`);
    const waves = new Map(read(`${d}.waveforms.json`).map((w) => [Number(w.seq), w]));
    for (const r of cranks) {
      const c: CrankEvent = rowToCrank(r as any);
      const w = waves.get(Number(r.seq));
      const wave = w ? traceOf(w.points, r.bucket_ms ?? null, r.pre_points ?? null) : null;
      const q = crankQuality(c, wave);
      rows.push({
        device: d, seq: c.seq, epochS: c.epochS, battery: (r.battery_id as string | null) ?? 'none', vMin: c.vMin,
        sustained: partlyRecorded(c) ? null : q.sustained, trough: partlyRecorded(c) ? null : q.trough,
        partly: partlyRecorded(c), hasTrace: !!wave?.length, old: c.vMin < CRANK_FLOOR_V, weak: crankVerdict(c, wave).weak, rInt: c.rInt,
        leftOut: !!(c.flags & CFlag.NO_START) || notAStart(c), tVminMs: c.tVminMs, tCatchMs: c.tCatchMs, tempC: c.tempC, vRest: c.vRest,
      });
    }
  }
  const f2 = (x: number | null) => (x == null ? '-' : x.toFixed(2));
  const verdict = (r: Row) => (r.leftOut ? 'left out (no start)' : r.weak == null ? 'not judged' : r.weak ? 'WARN' : 'ok');
  const lines = ['| Board | Seq | Board time (UTC) | Battery | vMin V | Sustained V | Trough V | Old (vMin) | New (crankVerdict) |',
    '|---|---|---|---|---|---|---|---|---|'];
  for (const r of rows) {
    lines.push(`| ${r.device} | ${r.seq} | ${r.epochS ? new Date(r.epochS * 1000).toISOString().slice(0, 16).replace('T', ' ') : '-'} `
      + `| ${r.battery.slice(0, 8)} | ${f2(r.vMin)} | ${f2(r.sustained)}${r.partly ? ' (partly recorded)' : !r.hasTrace ? ' (no trace)' : ''} `
      + `| ${f2(r.trough)} | ${r.old ? 'WARN' : 'ok'} | ${verdict(r)} |`);
  }
  const per = new Map<string, Row[]>();
  for (const r of rows) per.set(r.battery, [...(per.get(r.battery) ?? []), r]);
  const summary = ['| Battery | Vehicle | Removed | Cranks | Left out (no start) | Old WARN | New WARN | New ok | New not judged | Cleared (old WARN, new ok) | Old WARN, new not judged | vMin range V | Sustained range V | Median R mΩ |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|'];
  const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
  for (const [b, all] of per) {
    const bat = batteries.get(b);
    const rs = all.filter((r) => !r.leftOut);
    const sus = rs.map((r) => r.sustained).filter((x): x is number => x != null);
    const vm = rs.map((r) => r.vMin);
    const rr = rs.map((r) => r.rInt).filter((x): x is number => x != null && x > 0);
    summary.push(`| ${b.slice(0, 8)} | ${bat?.vehicle_id?.slice(0, 8) ?? '-'} | ${bat?.removed_at ? new Date(bat.removed_at * 1000).toISOString().slice(0, 10) : '-'} `
      + `| ${all.length} | ${all.length - rs.length} | ${rs.filter((r) => r.old).length} | ${rs.filter((r) => r.weak === true).length} | ${rs.filter((r) => r.weak === false).length} `
      + `| ${rs.filter((r) => r.weak == null).length} | ${rs.filter((r) => r.old && r.weak === false).length} | ${rs.filter((r) => r.old && r.weak == null).length} `
      + `| ${f2(Math.min(...vm))}-${f2(Math.max(...vm))} | ${sus.length ? `${f2(Math.min(...sus))}-${f2(Math.max(...sus))}` : '-'} `
      + `| ${rr.length ? (med(rr)! * 1000).toFixed(2) : '-'} |`);
  }
  // The starts the old rule warned on that the new one cannot judge (no trace, partly recorded): not cleared, UNJUDGED.
  // Listed beside what their own battery's judged starts did, so a reader can weigh them; nothing is asserted about them.
  const unjudged = ['| Board | Seq | Battery | vMin V | R mΩ | Why no verdict | Same battery, judged: n, lowest sustained V, R range mΩ |',
    '|---|---|---|---|---|---|---|'];
  for (const r of rows.filter((x) => x.old && x.weak == null && !x.leftOut)) {
    const sib = rows.filter((x) => x.battery === r.battery && x.weak != null && !x.leftOut);
    const rs = sib.map((x) => x.rInt).filter((x): x is number => x != null && x > 0);
    unjudged.push(`| ${r.device} | ${r.seq} | ${r.battery.slice(0, 8)} | ${f2(r.vMin)} | ${r.rInt ? (r.rInt * 1000).toFixed(2) : '-'} `
      + `| ${r.partly ? 'partly recorded' : 'no stored trace'} | ${sib.length}, ${sib.length ? f2(Math.min(...sib.map((x) => x.sustained!))) : '-'}, `
      + `${rs.length ? `${(Math.min(...rs) * 1000).toFixed(2)}-${(Math.max(...rs) * 1000).toFixed(2)}` : '-'} |`);
  }
  const out = process.env.BB_D1_TABLE_OUT;
  if (process.env.BB_D1_ROWS_OUT) fs.writeFileSync(process.env.BB_D1_ROWS_OUT, JSON.stringify(rows));
  if (out) fs.writeFileSync(out, `${summary.join('\n')}\n\n${unjudged.join('\n')}\n\n${lines.join('\n')}\n`);
  const judged = rows.filter((r) => !r.leftOut && r.partly === false && r.tVminMs != null && r.tCatchMs != null);
  const temps = judged.map((r) => r.tempC).filter((t): t is number => t != null);
  const coverage = `Coverage: ${judged.length} fully recorded starts with phase timing; coldest ${f2(Math.min(...temps))} °C, `
    + `lowest resting voltage ${judged.length ? f2(Math.min(...judged.map((r) => r.vRest))) : '-'} V.`;
  console.log(`${summary.join('\n')}\n\n${unjudged.join('\n')}\n\n${coverage}\n\n${lines.length - 2} cranks`);
  if (process.env.BB_D1_COVERAGE_OUT) fs.writeFileSync(process.env.BB_D1_COVERAGE_OUT, `${coverage}\n`);

  expect(rows.length).toBeGreaterThan(0);
  // Nothing the new rule calls weak was passed by the old one: sustained >= vMin always, so a weak sustained crank
  // was already under the floor at its dip. The new rule only ever REMOVES warnings.
  for (const r of rows) if (r.weak === true) expect(r.old).toBe(true);
  // ⚠️ NO REAL WEAKNESS HIDDEN, as far as this data reaches. Every start the old rule warned on and the new rule calls
  // 'ok' had a window bounded at both ends by its own record (the dip, and the catch), so the figure it was cleared on
  // is a cranking mean - not one that runs on into the alternator, as a record without phase timing would.
  const cleared = rows.filter((x) => x.old && x.weak === false && !x.leftOut);
  expect(cleared.length).toBeGreaterThan(0);
  for (const r of cleared) {
    expect(r.tVminMs).not.toBeNull();
    expect(r.tCatchMs).not.toBeNull();
  }
  // And the margin the PR quotes: the lowest sustained voltage of a cleared start is at least 10.4 V (it was 10.41 V,
  // d836d453's #32, on 2026-12-02's pull) - 0.8 V above the floor, not a hair.
  expect(Math.min(...cleared.map((r) => r.sustained!))).toBeGreaterThanOrEqual(10.4);
});

/*
 * The factor as a person sees it: the REAL sync pulls the boards onto a fresh phone database (test-utils/perfRealData.ts)
 * and the real refreshFleet grades each vehicle; then Luke's replaced battery (d836d453) is graded as of its last start,
 * as the store grades a battery whose board has moved on. Prints each vehicle's "Cranking voltage" factor and health.
 * Run on the code before and after the change to compare.
 */
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));

const fleetRun = PERF_DIR && fs.existsSync(path.join(PERF_DIR, '1c8f5733cfae.samples.json')) ? test : test.skip;

fleetRun('the factor on each vehicle, through the real sync and refreshFleet', async () => {
  const { realCloud } = require('../test-utils/perfRealData');
  const { loadStore } = require('../test-utils/storeHarness');
  const read = (f: string) => JSON.parse(fs.readFileSync(path.join(PERF_DIR, f), 'utf8')) as Record<string, any>[];
  const lastS = Math.max(...DEVICES.flatMap((d) => read(`${d}.crank_events.json`).map((r) => r.epoch_s ?? 0)));
  const nowS = Number(process.env.BB_PERF_NOW ?? lastS + 600);
  jest.spyOn(Date, 'now').mockReturnValue(nowS * 1000);
  const { cloud } = realCloud(PERF_DIR, DEVICES, nowS * 1000);
  const h = loadStore({ cloud, realSync: true, online: true });
  try {
    // A sync pulls the WAVEFORM_PULL_PER_RUN (60) newest missing traces per board, so a fresh phone fills in over a few
    // (lib/sync.ts); four syncs bring every trace of these boards, as on a phone that has synced for a while.
    for (let i = 0; i < 4; i++) await h.fakes.syncToCloud();
    await h.useApp.getState().refreshFleet();
    const out: string[] = [];
    const show = (name: string, soh: any) => {
      const f = soh?.factors?.find((x: any) => x.label === 'Cranking voltage');
      out.push(`| ${name} | ${soh ? (Number.isFinite(soh.soh) ? `${(soh.soh * 100).toFixed(1)} % (${soh.band})` : soh.band) : '-'} `
        + `| ${f ? `${f.value} [${f.state ?? 'ok'}]` : '(no factor)'} |`);
    };
    for (const v of h.useApp.getState().fleet) if (v.soh) show(`${v.vehicle.name} (${v.device?.device_id ?? '-'})`, v.soh);
    const { vehicleHealth } = require('../src/state/fleetHealth');
    const old = await h.DB.batteryById('d836d453-471a-4aab-8cf8-ae348e0c42c4');
    if (old) {
      const vehicle = await h.DB.getVehicle(old.vehicle_id);
      const device = (await h.DB.listDevices()).find((d: any) => d.device_id === '1c8f5733cfae');
      const lastCrank = Math.max(...read('1c8f5733cfae.crank_events.json')
        .filter((r) => r.battery_id === old.id).map((r) => r.epoch_s ?? 0));
      const hh = await vehicleHealth({ vehicle, battery: old, device, atS: lastCrank });
      show(`Luke v2.2, replaced battery d836d453 as of its last start`, hh.soh);
    }
    const text = `| Vehicle | Health | Cranking voltage [state] |\n|---|---|---|\n${out.join('\n')}`;
    if (process.env.BB_D1_FLEET_OUT) fs.writeFileSync(process.env.BB_D1_FLEET_OUT, `${text}\n`);
    console.log(text);
    expect(out.length).toBeGreaterThan(0);
  } finally {
    await h.dispose();
  }
}, 1_800_000);
