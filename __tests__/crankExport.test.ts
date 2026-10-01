/**
 * The per-crank export. ⚠️ THE WAVEFORM IS THE ONLY THING IN THIS APP THAT
 * CANNOT BE RE-DERIVED, and until it could be exported it existed on one phone
 * and nowhere else. These assert the two properties that make the files usable
 * away from the app: the CSV is self-describing, and the SVG is well-formed at
 * any trace shape — including the one that used to crash it.
 */
import { buildCrankCsv, buildCrankSvg } from '../src/lib/export';
import { CFlag, type CrankEvent, type WaveformPoint } from '../src/device/contract';

const EVENT: CrankEvent = {
  seq: 1, uptimeMs: 60437, epochS: 1790293006,
  vRest: 12.33, vMin: 6.971, vMax: 14.144,
  iPeak: -592.6, iMax: 79.84, iAtVmin: -592.6,
  durationMs: 1347, rInt: 0.009043, ccaEst: 567, tempC: 37.75,
  sampleCount: 5253, bucketMs: 0.256, prePoints: 250,
  tVminMs: -12, tIpeakMs: -12, tRecoverMs: 797, tCatchMs: 880,
  flags: CFlag.WAVEFORM_STORED | CFlag.TEMP_VALID,
};

/**
 * A trace that actually spans the event. ⚠️ 600 points at 0.256 ms is only
 * 153 ms, and tCatchMs is 880 - the first version of this fixture put the catch
 * outside the plotted range, and the SVG correctly declined to draw a marker
 * there. The guard was right and the fixture was wrong.
 */
const wave = (n: number): WaveformPoint[] => {
  const pre = Math.min(250, Math.floor(n / 4));
  const step = 1200 / Math.max(1, n - pre);        // ms per point, spans the catch
  return Array.from({ length: n }, (_, i) => ({
    tMs: (i - pre) * step,
    volts: 12.33 - 5 * Math.exp(-Math.abs(i - pre - 10) / (n / 20)),
    amps: -600 * Math.exp(-Math.abs(i - pre - 10) / (n / 20)),
  }));
};

describe('crank CSV', () => {
  const csv = buildCrankCsv(EVENT, wave(600), 'Toyota grandpa car');

  it('carries every measurement in its header, so the file stands alone', () => {
    for (const k of ['v_rest_v', 'v_min_v', 'v_max_v', 'i_peak_a', 'i_at_vmin_a',
                     'i_max_a', 't_vmin_ms', 't_catch_ms', 'r_int_mohm', 'bucket_ms']) {
      expect(csv).toContain(`# ${k},`);
    }
    expect(csv).toContain('Toyota grandpa car');
  });

  it('says the temperature is the board, not the battery', () => {
    // A column labelled just "temp" in a spreadsheet WILL be read as battery
    // temperature, and the health maths is temperature-normalised.
    expect(csv).toMatch(/board_temp_c.*NOT battery temperature/);
  });

  it('keeps negative times and explains them', () => {
    expect(csv).toContain('# t_vmin_ms,-12');
    expect(csv).toMatch(/Negative t_ms is BEFORE the trigger/);
    const rows = csv.split('\n').filter((l) => /^-?\d/.test(l));
    expect(rows.length).toBe(600);
    expect(parseFloat(rows[0].split(',')[0])).toBeLessThan(0);
  });

  it('leaves an unmeasured field empty rather than writing 0', () => {
    // 0 A of peak charge is a real reading; a v1 device simply never took one.
    const v1 = buildCrankCsv({ ...EVENT, iMax: null, vMax: null, tCatchMs: null }, wave(10), 'x');
    expect(v1).toContain('# i_max_a,\n');
    expect(v1).toContain('# v_max_v,\n');
    expect(v1).toContain('# t_catch_ms,\n');
  });
});

describe('crank SVG', () => {
  it('is well-formed and marks the trigger and the catch', () => {
    const svg = buildCrankSvg(EVENT, wave(600), 'Toyota grandpa car — crank #1');
    expect(svg.startsWith('<?xml')).toBe(true);
    expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
    expect((svg.match(/<svg/g) ?? []).length).toBe(1);
    expect(svg).toContain('trigger');
    expect(svg).toContain('engine caught');
    expect(svg).toContain('6.971 V');
  });

  it('escapes a vehicle name that would otherwise break the document', () => {
    const svg = buildCrankSvg(EVENT, wave(20), 'Bob & Sons <Garage>');
    expect(svg).toContain('Bob &amp; Sons &lt;Garage&gt;');
    expect(svg).not.toContain('<Garage>');
  });

  it('survives a flat trace without emitting NaN coordinates', () => {
    // A zero-range axis divides by zero unless it is guarded, and an SVG with
    // NaN in a path renders as nothing at all — silently.
    const flat = Array.from({ length: 8 }, (_, i) => ({ tMs: i, volts: 12.6, amps: 0 }));
    const svg = buildCrankSvg({ ...EVENT, vMin: 12.6, vMax: 12.6 }, flat, 'flat');
    expect(svg).not.toMatch(/NaN|Infinity/);
  });
});

/* ------------------------------------------------------------------------ *
 * What the archive READS (gatherExportInput) and the legacy Settings CSV,   *
 * against a mocked repository. The builder is pure and tested on its own;  *
 * these pin the read bounds that decide what reaches it (APP-EXP-2).        *
 * ------------------------------------------------------------------------ */

jest.mock('../src/db', () => ({
  listAllVehicles: jest.fn(), listDevices: jest.fn(), batteryHistory: jest.fn(),
  currentBattery: jest.fn(), listCranks: jest.fn(), listCranksForSyncSince: jest.fn(),
  waveformSeqs: jest.fn(), getWaveform: jest.fn(), listOcv: jest.fn(), listSamples: jest.fn(),
  listLinkEvents: jest.fn(), listRollups: jest.fn(), listEstimatorState: jest.fn(),
  listLocations: jest.fn(), listAlerts: jest.fn(), listDeviceCalibration: jest.fn(),
}));
/** What writeAndShare handed the File API ('mock' prefix: jest.mock may close over it). */
const mockWritten: string[] = [];
jest.mock('expo-file-system', () => ({
  Paths: { cache: { uri: 'file:///cache/' } },
  File: class { delete() {} create() {}
                write(b: any) { mockWritten.push(typeof b === 'string' ? b : `<${b.length} bytes>`); } },
}));
jest.mock('expo-sharing', () => ({ isAvailableAsync: async () => false, shareAsync: async () => {} }));

/* eslint-disable @typescript-eslint/no-var-requires */
const DBM = require('../src/db') as Record<string, jest.Mock>;
const { gatherExportInput, exportCsv } = require('../src/lib/export');
const { buildExport } = require('../src/domain/exportBuilder');
const { DEFAULT_SELECTION } = require('../src/domain/exportSelection');

const VEH = { id: 'v1', name: 'Toyota grandpa car', make: 'Toyota', model: null, year: null,
              vin: null, plate: null, archived_at: null };
const DEV = { device_id: '441d644f733a', vehicle_id: 'v1', label: null, firmware: '0.25.0',
              hardware: null, transport: 'ble', zeroed: 0, last_error_code: 0, replaced_at: null,
              clock_epoch_s: null, clock_uptime_ms: null };

function seedRepo(over: Partial<Record<string, any>> = {}) {
  for (const m of Object.values(DBM)) m.mockReset();
  DBM.listAllVehicles.mockResolvedValue([VEH]);
  DBM.listDevices.mockResolvedValue([DEV]);
  DBM.batteryHistory.mockResolvedValue([]);
  DBM.currentBattery.mockResolvedValue(null);
  DBM.listCranks.mockResolvedValue([]);
  DBM.listCranksForSyncSince.mockResolvedValue([]);
  DBM.waveformSeqs.mockResolvedValue(new Set());
  DBM.getWaveform.mockResolvedValue(null);
  DBM.listOcv.mockResolvedValue([]);
  DBM.listSamples.mockResolvedValue([{ epoch_s: 1_790_000_000, volts: 12.5, amps: -0.1, temp_c: 20, soc: null }]);
  DBM.listLinkEvents.mockResolvedValue([]);
  DBM.listRollups.mockResolvedValue([]);
  DBM.listEstimatorState.mockResolvedValue([]);
  DBM.listLocations.mockResolvedValue([]);
  DBM.listAlerts.mockResolvedValue([]);
  DBM.listDeviceCalibration.mockResolvedValue([]);
  for (const [k, v] of Object.entries(over)) DBM[k].mockImplementation(v);
  mockWritten.length = 0;
}
const sel = (kinds: string[]) => ({ ...DEFAULT_SELECTION, kinds });

describe('gatherExportInput reads what the selection depends on (W2-073, W2-074)', () => {
  test('estimator without samples: the slow log is read, unbounded, and not written', async () => {
    seedRepo();
    const s = sel(['estimator']);
    const d = await gatherExportInput(s, 'test');
    // ocv_methods and the locations join are built from the slow log, so it is
    // loaded for them; the upper bound is open, never "the phone's now".
    expect(DBM.listSamples).toHaveBeenCalledWith(DEV.device_id, 0, 2 ** 40);
    expect(DBM.listLinkEvents).not.toHaveBeenCalled();
    const names = buildExport(s, d).map((e: any) => e.name);
    expect(names.some((n: string) => n.startsWith('samples/'))).toBe(false);
  });

  test('routes without samples load the slow log too, for the volts/amps join', async () => {
    seedRepo();
    await gatherExportInput(sel(['locations']), 'test');
    expect(DBM.listSamples).toHaveBeenCalledWith(DEV.device_id, 0, 2 ** 40);
  });

  test('samples selected: the slow log and its link events, both unbounded above', async () => {
    seedRepo();
    await gatherExportInput(sel(['samples']), 'test');
    expect(DBM.listSamples).toHaveBeenCalledWith(DEV.device_id, 0, 2 ** 40);
    expect(DBM.listLinkEvents).toHaveBeenCalledWith(DEV.device_id, 0, 2 ** 40);
  });

  test('neither: no slow log read at all', async () => {
    seedRepo();
    await gatherExportInput(sel(['vehicles', 'cranks']), 'test');
    expect(DBM.listSamples).not.toHaveBeenCalled();
  });
});

describe('gatherExportInput loads the calibration history (W1-051)', () => {
  // ⚠️ THE BUILDER WROTE calibration.csv AND NOTHING FED IT. exportBuilder only
  // emits the file when ExportInput.calibration has rows, and gatherExportInput
  // never read them, so a real archive could not show which zero a current
  // figure was measured under - the one question the file exists to answer.
  test('every device in scope has its Config-read history loaded, and the archive carries it', async () => {
    const cal = { read_at: 1_790_000_000, calibrated_at: 0, volts_calibrated: 1, zeroed: 0, zero_temp_c: null,
      shunt_micro_ohm: 100, v_gain_ppm: 0, v_offset_uv: 0, zero_counts: -726, crc_proven: 1, crc_enforced: 1,
      crc_bad: 0, reinits: 0 };
    seedRepo({ listDeviceCalibration: async () => [cal] });
    const s = sel(['vehicles']);
    const d = await gatherExportInput(s, 'test');
    expect(DBM.listDeviceCalibration).toHaveBeenCalledWith(DEV.device_id);
    expect(d.calibration?.[DEV.device_id]).toEqual([cal]);
    const names = buildExport(s, d).map((e: any) => e.name);
    expect(names).toContain('calibration.csv');
  });
});

describe('gatherExportInput keeps each crank\'s battery and every crank (W2-071, W2-078)', () => {
  test('cranks arrive with batteryId, paged until the device has no more', async () => {
    const PAGE = 5000;
    const mk = (seq: number) => ({ ...EVENT, seq, batteryId: seq % 2 ? 'b1' : null });
    seedRepo({
      listCranksForSyncSince: async (_id: string, since: number, limit: number) => {
        const all = Array.from({ length: PAGE + 3 }, (_, i) => mk(i + 1));
        return all.filter((c) => c.seq > since).slice(0, limit);
      },
    });
    const d = await gatherExportInput(sel(['cranks']), 'test');
    const cs = d.cranks[DEV.device_id];
    expect(cs).toHaveLength(PAGE + 3);
    expect(cs[0].batteryId).toBe('b1');
    expect(cs[1].batteryId).toBeNull();
    expect(d.truncated ?? []).toEqual([]);
  });

  test('an OCV read that hits its limit is reported as truncated', async () => {
    seedRepo({ listOcv: async () => Array.from({ length: 5000 }, (_, i) => (
      { device_id: DEV.device_id, epoch_s: 1_790_000_000 - i, volts: 12.5, temp_c: 20, soc: 0.7,
        rested_s: 7200, soc_method: null })) });
    const d = await gatherExportInput(sel(['ocv']), 'test');
    expect(d.truncated).toEqual([{ kind: 'ocv', device_id: DEV.device_id, limit: 5000 }]);
  });
});

describe('the legacy one-file CSV (Settings) (W2-074, W2-075, W2-078, W2-069)', () => {
  test('reads 5000 cranks and SAYS so when the cap is hit', async () => {
    seedRepo({ listCranks: async () => Array.from({ length: 5000 }, (_, i) => ({ ...EVENT, seq: i + 1 })) });
    await exportCsv();
    expect(DBM.listCranks).toHaveBeenCalledWith(DEV.device_id, 5000);
    expect(mockWritten[0]).toContain(`note,Toyota grandpa car,${DEV.device_id},,cranks truncated at 5000`);
  });

  test('no note when the device has fewer', async () => {
    seedRepo({ listCranks: async () => [EVENT] });
    await exportCsv();
    expect(mockWritten[0]).not.toContain('truncated');
  });

  test('samples are read with an open upper bound, not capped at the phone\'s now', async () => {
    seedRepo();
    await exportCsv();
    expect(DBM.listSamples).toHaveBeenCalledWith(DEV.device_id, 0, 2 ** 40);
  });

  test('the waveform time axis keeps its sub-millisecond resolution', async () => {
    seedRepo({ listCranks: async () => [EVENT],
               getWaveform: async () => [{ tMs: 0.256, volts: 12.3, amps: -10 }] });
    await exportCsv();
    expect(mockWritten[0]).toMatch(/^waveform,.*,1,0\.256,12\.300,-10\.0,/m);
  });

  test('a carriage return in a vehicle name is quoted', async () => {
    seedRepo({ listAllVehicles: async () => [{ ...VEH, name: 'CR\rcar' }] });
    await exportCsv();
    expect(mockWritten[0]).toContain('"CR\rcar"');
  });
});

describe('writing the archive (APP-EXP-3, W2-070)', () => {
  test('the File API path writes the bytes and never builds a base64 copy', async () => {
    // ⚠️ toBase64 ran unconditionally and its result was used only by the
    // legacy writeAsStringAsync branch: on SDK 57's File path it was a second
    // full copy of the archive (as a string, ~1.33x) made for nothing.
    seedRepo();
    const zip = require('../src/lib/zip');
    const spy = jest.spyOn(zip, 'toBase64');
    try {
      const { exportArchive } = require('../src/lib/export');
      const r = await exportArchive(sel(['vehicles', 'samples']), 'test');
      expect(spy).not.toHaveBeenCalled();
      expect(mockWritten).toEqual([`<${r.bytes} bytes>`]);
    } finally {
      spy.mockRestore();
    }
  });
});
