/**
 * The spreadsheet pages (docs/PLAN_SHEET_EXPORT_2026-10-02.md), on real data.
 *
 * ⚠️ THE HEADERS ARE A CONTRACT. The Google Sheet's Tester log finds our
 * numbers by column NAME, so a renamed header silently blanks a lookup there.
 * The ones it uses are pinned here; change one and change the sheet with it.
 *
 * ⚠️ EVERY DERIVED CELL IS THE APP'S OWN FUNCTION. The cranking and OCV rows
 * are checked against direct calls into estimation.ts / methods.ts /
 * restReadings.ts, so the sheet cannot quietly grow a second copy of a curve.
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  boardReadings, boardReads, buildSheet, buildSheetTab, CRANKING_COLUMNS, COULOMB_COLUMNS, isTabId, isTimeZone,
  localTime, OCV_COLUMNS, sheetSerial, TAB_IDS, toCrankEvent, toCsv, VEHICLE_COLUMNS,
  type SheetCrank, type SheetEstimator, type SheetInput, type SheetSample,
} from '../src/domain/sheetExport';
import { internalResistance, resistanceAt25C, resistanceAt25C_Cdr } from '../src/domain/estimation';
import { sohMethods } from '../src/domain/methods';
import { Chemistry } from '../src/device/contract';
import RESTS from './fixtures/rests_2026-10-02.json';
import CRANKS from './fixtures/cranks_2026-10-02.json';

const LUKE = '441d644f733a';
const FALCON = '441d644f7402';
const NOW = Math.floor(Date.parse('2026-10-02T19:30:00Z') / 1000);
const TZ = 'America/Chicago';

/** The fixtures, in the cloud's own row shapes. */
function input(over: Partial<SheetInput> = {}): SheetInput {
  const r = RESTS as any;
  const samples: SheetSample[] = [];
  for (const [dev, key] of [[LUKE, 'lukesmobile'], [FALCON, 'falcon']] as const) {
    for (const [e, v, a, t] of r[key].log as number[][]) samples.push({ device_id: dev, epoch_s: e, volts: v, amps: a, temp_c: t, soc: null });
  }
  // estimator_state rows that reproduce the fixture's board readings and read groups.
  const estimator: SheetEstimator[] = [];
  for (const [dev, key] of [[LUKE, 'lukesmobile'], [FALCON, 'falcon']] as const) {
    for (const g of r[key].reads) {
      const b = r[key].board.find((x: any) => x.epoch_s === g.ocv_epoch);
      for (const readAt of g.first_read === g.last_read ? [g.first_read] : [g.first_read, g.last_read]) {
        estimator.push({
          device_id: dev, read_at: readAt, reboots: g.reboots, last_ocv_epoch: g.ocv_epoch,
          last_ocv_volts: b?.volts ?? null, last_ocv_temp_c: b?.temp_c ?? null, last_ocv_rested_s: b?.rested_s ?? 0,
          ocv_method: b?.method ?? 0, ocv_v0: b?.v0 ?? null, ocv_v1: b?.v1 ?? null, ocv_v2: b?.v2 ?? null,
          ocv_extrapolated: b?.extrapolated ?? null,
        });
      }
    }
  }
  const cranks: SheetCrank[] = (CRANKS as any).cranks.map((c: any) => ({
    device_id: c.d === 'L' ? LUKE : FALCON, seq: c.seq, battery_id: c.d === 'L' ? 'bat-l' : 'bat-f', epoch_s: c.e,
    v_rest: c.vr, v_min: c.vm, i_peak: c.ip, i_at_vmin: c.iv, duration_ms: 1000, r_int: 0, cca_est: 0,
    temp_c: c.t, flags: c.f,
  }));
  return {
    nowS: NOW, tz: TZ,
    vehicles: [{ id: 'veh-l', name: 'Lukesmobile', make: 'Toyota', model: 'Camry', year: 2015 },
               { id: 'veh-f', name: 'Millennium Falcon' }],
    batteries: [{ id: 'bat-l', vehicle_id: 'veh-l', chemistry: Chemistry.Flooded, rated_cca: 625, rated_ah: 50, installed_at: 1685577600 },
                { id: 'bat-f', vehicle_id: 'veh-f', chemistry: Chemistry.Flooded, rated_cca: 640, rated_ah: 60 }],
    devices: [{ device_id: LUKE, vehicle_id: 'veh-l', firmware: '0.30.1', last_seen_at: NOW - 3600 },
              { device_id: FALCON, vehicle_id: 'veh-f', firmware: '0.30.1' }],
    cranks, estimator, ocv: [...r.lukesmobile.stored.map((s: any) => ({ ...s, device_id: LUKE })),
                             ...r.falcon.stored.map((s: any) => ({ ...s, device_id: FALCON }))],
    samples,
    ...over,
  };
}

const col = (t: { columns: string[] }, name: string) => {
  const i = t.columns.indexOf(name);
  if (i < 0) throw new Error(`no column ${name}`);
  return i;
};

describe('the contract the Google Sheet relies on', () => {
  test('five pages, each with its header row', () => {
    const s = buildSheet(input());
    expect(Object.keys(s)).toEqual([...TAB_IDS]);
    for (const id of TAB_IDS) expect(s[id].rows.every((row) => row.length === s[id].columns.length)).toBe(true);
    expect(isTabId('ocv')).toBe(true);
    expect(isTabId('passwords')).toBe(false);
  });

  test('the headers the Tester log looks up are pinned', () => {
    for (const h of ['Time', 'Vehicle', 'R @25°C, CDR curve (mΩ)', 'CCA implied (app)',
      'Health % · R ratio vs 2.268/CCA (headline method)', 'Counts toward health']) expect(CRANKING_COLUMNS).toContain(h);
    for (const h of ['Taken at', 'Vehicle', 'Reading that counts (V)', 'Charge % · BCI curve, temp-corrected'])
      expect(OCV_COLUMNS).toContain(h);
    for (const h of ['Hour', 'Vehicle', 'Board counter % (average)', 'Hour (sheet serial)']) expect(COULOMB_COLUMNS).toContain(h);
    expect(CRANKING_COLUMNS).toContain('Time (sheet serial)');
    expect(OCV_COLUMNS).toContain('Taken at (sheet serial)');
    for (const h of ['Vehicle', 'Health % (headline)', 'Resting voltage that counts (V)']) expect(VEHICLE_COLUMNS).toContain(h);
  });

  test('times are written in the sheet\'s zone, through daylight saving', () => {
    expect(localTime(Date.parse('2026-10-02T15:38:20Z') / 1000, TZ)).toBe('2026-10-02 10:38:20');   // CDT, UTC-5
    expect(localTime(Date.parse('2026-01-15T15:38:20Z') / 1000, TZ)).toBe('2026-01-15 09:38:20');   // CST, UTC-6
    expect(localTime(Date.parse('2026-10-02T15:38:20Z') / 1000, TZ, false)).toBe('2026-10-02 10:38');
    expect(localTime(0, TZ)).toBeNull();
    // The spreadsheet date number for the same local moment (days since 1899-12-30).
    // 2026-10-02 10:38:20 local = 46297 + (10*3600 + 38*60 + 20)/86400.
    expect(sheetSerial(Date.parse('2026-10-02T15:38:20Z') / 1000, TZ)).toBeCloseTo(46297 + 38300 / 86400, 5);
    expect(sheetSerial(Date.parse('2026-01-15T15:38:20Z') / 1000, TZ)).toBeCloseTo(46037 + 34700 / 86400, 5);
    expect(isTimeZone(TZ)).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
  });

  test('CSV: commas, quotes and line breaks are quoted; blanks stay blank', () => {
    const csv = toCsv({ id: 'vehicles', columns: ['a', 'b, c', 'd'], rows: [['x "y"', null, 1.5], ['line\nbreak', NaN, 0]] });
    expect(csv).toBe('a,"b, c",d\n"x ""y""",,1.5\n"line\nbreak",,0\n');
  });
});

describe('Cranking: every number is the app\'s own', () => {
  const t = buildSheetTab('cranking', input());
  const row = t.rows.find((x) => x[col(t, 'Vehicle')] === 'Lukesmobile' && x[col(t, 'Crank #')] === 20)!;
  const c = (CRANKS as any).cranks.find((x: any) => x.d === 'L' && x.seq === 20);
  const ev = toCrankEvent({ device_id: LUKE, seq: 20, epoch_s: c.e, v_rest: c.vr, v_min: c.vm, i_peak: c.ip, i_at_vmin: c.iv,
    duration_ms: 1000, r_int: 0, cca_est: 0, temp_c: c.t, flags: c.f });
  const rApp = internalResistance(ev)!;

  test('resistance raw and at 25 °C on both curves', () => {
    expect(row[col(t, 'R measured (mΩ)')]).toBeCloseTo(rApp * 1000, 2);
    expect(row[col(t, 'R @25°C, CDR curve (mΩ)')]).toBeCloseTo(resistanceAt25C_Cdr(rApp, c.t) * 1000, 2);
    expect(row[col(t, 'R @25°C, Arrhenius (mΩ)')]).toBeCloseTo(resistanceAt25C(rApp, c.t) * 1000, 2);
    expect(row[col(t, 'R board (mΩ)')]).toBeNull();                 // the fixture carries no board r_int
  });

  test('every health method is sohMethods, by id', () => {
    const m = sohMethods({ r0At25: resistanceAt25C(rApp, c.t), ratedCca: 625, measuredCca: 0,
      r0At25Cdr: resistanceAt25C_Cdr(rApp, c.t), baselineResistance: null, r0Raw: rApp, tempC: c.t, chemistry: Chemistry.Flooded });
    expect(row[col(t, 'Health % · R ratio vs 2.268/CCA (headline method)')]).toBeCloseTo(m.find((x) => x.id === 'r0-endpoint')!.value!, 1);
    expect(row[col(t, 'Health % · same, Arrhenius curve')]).toBeCloseTo(m.find((x) => x.id === 'r0-endpoint-arrhenius')!.value!, 1);
    expect(row[col(t, 'Health % · R ratio vs 2160/CCA (CDR slide)')]).toBeCloseTo(m.find((x) => x.id === 'r0-cdr-slide')!.value!, 1);
  });

  test('whether it counts, and why not, in words', () => {
    expect(row[col(t, 'Counts toward health')]).toBe('Yes');
    expect(row[col(t, 'Flags')]).toBe('waveform, temp, samples lost');
    // Newest first.
    const times = t.rows.map((x) => x[col(t, 'Epoch (s)')] as number);
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });
});

describe('OCV: one row per rest, the same answer as the app', () => {
  const t = buildSheetTab('ocv', input());
  const luke = t.rows.find((x) => x[col(t, 'Vehicle')] === 'Lukesmobile' && String(x[col(t, 'Rest start')]).startsWith('2026-10-01 23:47'))!;

  test('Lukesmobile 10-02: the latest settled reading counts, the board refused three', () => {
    expect(luke[col(t, 'Reading that counts (V)')]).toBe(12.567);
    expect(luke[col(t, 'Which reading')]).toBe('latest from the log, parked 4 h+');
    expect(luke[col(t, '65-min reading (V)')]).toBe(12.6225);
    expect(luke[col(t, '65-min source')]).toBe('board');
    expect(luke[col(t, '65-min method')]).toBe('settled');
    expect(luke[col(t, 'Board measured and refused')]).toBe(3);
    expect(luke[col(t, '65-min vs later (mV)')]).toBeCloseTo(-55.5, 1);
    expect(luke[col(t, 'Ended by')]).toBe('engine');
  });

  test('the counter column is blank, not zero, when the log carried no SoC', () => {
    expect(luke[col(t, 'Board counter % at that moment')]).toBeNull();
  });
});

describe('Coulomb counting: charge in and out, hour by hour', () => {
  const t0 = Math.floor(Date.parse('2026-10-02T15:00:00Z') / 1000);
  const samples: SheetSample[] = [];
  // An hour driving at +10 A every 60 s, then a 10-minute hole, then parked at -0.1 A.
  for (let s = 0; s < 3600; s += 60) samples.push({ device_id: LUKE, epoch_s: t0 + s, volts: 14.0, amps: 10, temp_c: 30, soc: 0.8 });
  for (let s = 3600 + 600; s < 7200; s += 60) samples.push({ device_id: LUKE, epoch_s: t0 + s, volts: 12.6, amps: -0.1, temp_c: 28, soc: 0.81 });
  const t = buildSheetTab('coulomb', input({ samples, estimator: [], ocv: [] }));

  test('trapezoid integration, with a long gap never bridged', () => {
    const [drive, parked] = t.rows;
    expect(drive[col(t, 'State')]).toBe('driving');
    expect(drive[col(t, 'Charge in (Ah, from log)')]).toBeCloseTo(10 * (59 / 60), 3);
    expect(drive[col(t, 'Board counter % (average)')]).toBe(80);
    expect(parked[col(t, 'State')]).toBe('parked');
    // 50 readings a minute apart: 49 minutes at 0.1 A; the 10-minute hole contributes nothing.
    expect(parked[col(t, 'Charge out (Ah, from log)')]).toBeCloseTo(0.1 * (49 / 60), 3);
    expect(parked[col(t, 'Charge % · terminal V while parked (BCI, not rested)')]).not.toBeNull();
    expect(drive[col(t, 'Charge % · terminal V while parked (BCI, not rested)')]).toBeNull();
  });
});

describe('the board-reading helpers match the phone\'s queries', () => {
  test('one reading per (time, method); reads grouped per uptime', () => {
    const rows: SheetEstimator[] = [100, 200, 300].map((readAt) => ({
      device_id: LUKE, read_at: readAt, reboots: 7, last_ocv_epoch: 50, last_ocv_volts: 12.6, last_ocv_temp_c: 25,
      last_ocv_rested_s: 3900, ocv_method: 3, ocv_v0: 12.61, ocv_v1: 12.605, ocv_v2: 12.6, ocv_extrapolated: 12.6,
    }));
    rows.push({ ...rows[0], read_at: 400, reboots: 8, last_ocv_epoch: 0, last_ocv_volts: null });
    expect(boardReadings(rows)).toHaveLength(1);
    expect(boardReads(rows)).toEqual([
      { reboots: 7, ocv_epoch: 50, first_read: 100, last_read: 300 },
      { reboots: 8, ocv_epoch: 0, first_read: 400, last_read: 400 },
    ]);
  });
});

describe('Vehicles: the headline per car', () => {
  test('health from computeSoh, and the reading that counts', () => {
    const t = buildSheetTab('vehicles', input());
    const luke = t.rows.find((x) => x[0] === 'Lukesmobile')!;
    expect(luke[col(t, 'Resting voltage that counts (V)')]).toBe(12.567);
    expect(luke[col(t, 'Health band')]).not.toBeNull();
    expect(luke[col(t, 'Rated CCA')]).toBe(625);
  });
});

describe('the server bundle is the code it was built from', () => {
  test('supabase/functions/sheet-export/domain.js is current (run scripts/build-sheet-export.sh)', () => {
    const dir = path.join(__dirname, '..', 'supabase', 'functions', 'sheet-export');
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'domain.sources.json'), 'utf8')) as { files: Record<string, string> };
    const stale: string[] = [];
    for (const [rel, sha] of Object.entries(manifest.files)) {
      const now = crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', rel))).digest('hex');
      if (now !== sha) stale.push(rel);
    }
    expect(stale).toEqual([]);
    expect(Object.keys(manifest.files)).toContain('src/domain/sheetExport.ts');
  });
});
