/**
 * What ends up in the archive, asserted cell by cell.
 *
 * ⚠️ THE OLD EXPORT COULD NOT BE TESTED AT ALL. It read the database and
 * handed the OS a file in one function, so its CONTENT was unobservable — and
 * it spent months exporting the demo fleet in full while silently skipping a
 * real car whose vehicle row had been re-created. The builder is pure so that
 * class of defect is visible here instead of in a spreadsheet weeks later.
 */
import { buildExport, slug, waveformSvg, ocvSvg, type ExportInput } from '../src/domain/exportBuilder';
import { DEFAULT_SELECTION, toggle, inRange, type ExportSelection } from '../src/domain/exportSelection';
import { resistanceAt25C, resistanceAt25C_Cdr } from '../src/domain/estimation';

const AT = new Date('2026-09-25T12:00:00Z');

function crank(over: Partial<any> = {}): any {
  return {
    seq: 1, uptimeMs: 1000, epochS: 1_790_000_000, vRest: 12.6, vMin: 9.1, iPeak: -420,
    durationMs: 620, rInt: 0.0062, ccaEst: 540, tempC: 38, sampleCount: 2400,
    bucketMs: 0.256, vMax: 14.2, iMax: 65, iAtVmin: -395, tVminMs: 40,
    // Attributed to the fixture's one battery. rated_cca now comes from the
    // crank's OWN battery_id (W2-071), so an unattributed crank has none.
    batteryId: 'b1', ...over,
  };
}

function input(over: Partial<ExportInput> = {}): ExportInput {
  return {
    generatedAt: AT,
    appVersion: '0.1.0 (build 7)',
    vehicles: [{ id: 'v1', name: 'Toyota grandpa car', make: 'Toyota', model: 'Camry',
                 year: 2004, vin: null, plate: null, archived_at: null }],
    batteries: [{ id: 'b1', vehicle_id: 'v1', chemistry: 0, rated_cca: 600, rated_ah: 60,
                  group_size: '35', brand: 'Acme', installed_at: 1_780_000_000,
                  baseline_resistance: 0.005 }],
    devices: [{ device_id: 'dev1', vehicle_id: 'v1', firmware: '0.8.0', transport: 'ble' }],
    cranks: { dev1: [crank()] },
    waveforms: { dev1: [{ seq: 1, points: [{ tMs: 0, volts: 12.6, amps: 0 }, { tMs: 0.256, volts: 9.1, amps: -420 }] }] },
    // ⚠️ soc IS A 0..1 FRACTION IN EVERY TABLE IT COMES FROM. This fixture fed
    // 74 / 73 / 75 here, i.e. percentages into a fraction field, which is the
    // one input under which the old export's missing *100 looked right - so
    // the test could not catch W2-065. Fractions, and the cells asserted below.
    ocv: { dev1: [{ epoch_s: 1_790_000_100, volts: 12.55, temp_c: 20, soc: 0.74, rested_s: 7200 }] },
    samples: { dev1: [{ epoch_s: 1_790_000_200, volts: 12.5, amps: -0.05, temp_c: 21, soc: 0.73 }] },
    rollups: { dev1: [{ hour_s: 1_790_000_000, v_min: 12.4, v_max: 14.1, v_avg: 12.7,
                        a_avg: 0.2, temp_avg: 22, soc_avg: 0.75 }] },
    estimator: { dev1: [{ read_at: 1_790_000_300, anchored: 1, trip_chg_as: 4820.5,
                          trip_dsg_as: -1260.25, gains_chg: '[0.7,0.8,0.91,0.88]',
                          gains_dsg: '[1,1,1,1]', last_ocv_volts: 12.55,
                          last_ocv_temp_c: 21.5, last_ocv_epoch: 1_790_000_100,
                          last_ocv_rested_s: 7200, state_saved_at: 1_790_000_250,
                          reboots: 3, rated_cca: 600,
                          ocv_method: 2, ocv_v0: 12.264, ocv_v1: 12.296,
                          ocv_v2: 12.310, ocv_extrapolated: 12.3209 }] },
    alerts: [{ id: 'a1', vehicle_id: 'v1', kind: 'crank_weak', severity: 'warn',
               title: 'weak start', body: 'dipped to 6.97 V', created_at: 1_790_000_000,
               acknowledged_at: null, resolved_at: null }],
    ...over,
  };
}

const all: ExportSelection = { ...DEFAULT_SELECTION, kinds: [
  'vehicles', 'batteries', 'cranks', 'waveforms', 'ocv', 'samples', 'rollups',
  'alerts', 'graphs', 'estimator'] };
const names = (es: { name: string }[]) => es.map((e) => e.name).sort();
const text = (es: any[], n: string) =>
  new TextDecoder().decode(es.find((e) => e.name === n)!.data);

describe('the file set follows the selection', () => {
  test('everything selected produces every section', () => {
    expect(names(buildExport(all, input()))).toEqual([
      'README.txt', 'alerts.csv', 'batteries.csv',
      'cranks/toyota-grandpa-car.csv',
      // Written whenever a device is in scope: it is the provenance (firmware,
      // zero state, clock) of every per-device file (W2-071).
      'devices.csv',
      // B4.5 (plan B4.5 "New files"): the end of life and the health history per battery, the
      // board count's band per hour, and the generated qualifier key - always written.
      'eol/toyota-grandpa-car.csv',
      'estimator/toyota-grandpa-car.csv',
      'graphs/toyota-grandpa-car-crank-1.svg',
      'graphs/toyota-grandpa-car-resting-voltage.svg',
      'health/toyota-grandpa-car.csv',
      'ocv/toyota-grandpa-car.csv',
      'qualifiers/README.txt',
      'rollups/toyota-grandpa-car.csv',
      'samples/toyota-grandpa-car.csv',
      'soc_band/toyota-grandpa-car.csv',
      'vehicles.csv',
      'waveforms/toyota-grandpa-car-crank-1.csv',
    ]);
  });

  test('deselecting a kind removes exactly that kind', () => {
    const sel = toggle(toggle(all, 'waveforms'), 'graphs');
    const got = names(buildExport(sel, input()));
    expect(got).not.toContain('waveforms/toyota-grandpa-car-crank-1.csv');
    expect(got).not.toContain('graphs/toyota-grandpa-car-crank-1.svg');
    expect(got).toContain('cranks/toyota-grandpa-car.csv');
  });

  test('the default leaves out the two that dominate the size', () => {
    // A first export should be complete and quick. One crank is 8192 points.
    expect(DEFAULT_SELECTION.kinds).not.toContain('waveforms');
    expect(DEFAULT_SELECTION.kinds).not.toContain('graphs');
    expect(DEFAULT_SELECTION.kinds).toContain('cranks');
  });

  test('picking one vehicle excludes the other one entirely', () => {
    const d = input({
      vehicles: [
        { id: 'v1', name: 'Toyota', make: null, model: null, year: null, vin: null, plate: null },
        { id: 'v2', name: 'Truck', make: null, model: null, year: null, vin: null, plate: null },
      ],
      devices: [
        { device_id: 'dev1', vehicle_id: 'v1', firmware: '0.8.0', transport: 'ble' },
        { device_id: 'dev2', vehicle_id: 'v2', firmware: '0.8.0', transport: 'ble' },
      ],
      cranks: { dev1: [crank()], dev2: [crank({ seq: 9 })] },
    });
    const got = names(buildExport({ ...all, vehicleIds: ['v1'] }, d));
    expect(got).toContain('cranks/toyota.csv');
    expect(got).not.toContain('cranks/truck.csv');
  });

  test('an empty section is omitted rather than written as a header alone', () => {
    const got = names(buildExport(all, input({ ocv: {}, samples: {} })));
    expect(got).not.toContain('ocv/toyota-grandpa-car.csv');
    expect(got).not.toContain('samples/toyota-grandpa-car.csv');
  });
});

describe('raw beside derived, never instead of it', () => {
  const es = buildExport(all, input());
  const csv = text(es, 'cranks/toyota-grandpa-car.csv');
  const header = csv.split('\n')[0].split(',');
  const cells = csv.split('\n')[1].split(',');
  const at = (col: string) => cells[header.indexOf(col)];

  test('the measured resistance is present, unnormalised', () => {
    expect(header).toContain('r_int_ohm_RAW');
    expect(Number(at('r_int_ohm_RAW'))).toBeCloseTo(0.0062, 6);
  });

  test('the temperature it was measured at is on the same row', () => {
    // Without this the raw resistance cannot be normalised by anyone later,
    // which makes it raw and useless rather than raw and valuable.
    expect(Number(at('temp_C'))).toBe(38);
  });

  test('BOTH normalisations are emitted, and they differ at 38 C', () => {
    const a = Number(at('r_int_at25_arrhenius_ohm'));
    const c = Number(at('r_int_at25_cdr_ohm'));
    // RE-PINNED from 9 to 7 digits by design (W2-076): the two derived
    // columns are now written at 7 decimals (0.1 micro-ohm) instead of float64
    // noise, so 9 digits would assert the false precision that was removed.
    // RE-PINNED by plan B4.5 ("Derived columns use internalResistance; the raw board r_int column is
    // kept"): the normalised columns are now the app's own resistance (v_rest - v_min) / |i_at_vmin|
    // = 3.5 V / 395 A, not the board's r_int (0.0062, still in r_int_ohm_RAW).
    const rApp = (12.6 - 9.1) / 395;
    expect(a).toBeCloseTo(resistanceAt25C(rApp, 38), 7);
    expect(c).toBeCloseTo(resistanceAt25C_Cdr(rApp, 38), 7);
    expect(Math.abs(a - c)).toBeGreaterThan(1e-4);
  });

  test('the device CCA estimate and the recomputed one are separate columns', () => {
    expect(Number(at('cca_est_device'))).toBe(540);
    expect(header).toContain('cca_from_r_arrhenius');
  });

  test('the raw per-phase currents survive — iAtVmin is not the same as iPeak', () => {
    expect(Number(at('i_peak_A'))).toBe(-420);
    expect(Number(at('i_at_vmin_A'))).toBe(-395);
  });
});

describe('the raw estimator series', () => {
  test('the learned gains are split into plottable columns', () => {
    // Stored as JSON because they are read and written as a set; exported as
    // columns because a spreadsheet cannot plot a JSON array, and watching a
    // gain converge over weeks is the main reason to keep the series.
    const csv = text(buildExport(all, input()), 'estimator/toyota-grandpa-car.csv');
    const head = csv.split('\n')[0];
    expect(head).toContain('gain_chg_mild');
    expect(csv.split('\n')[1]).toContain('0.91');
  });

  test('amp-seconds are exported undivided, with the capacity beside them', () => {
    const csv = text(buildExport(all, input()), 'estimator/toyota-grandpa-car.csv');
    const head = csv.split('\n')[0].split(',');
    const cells = csv.split('\n')[1].split(',');
    expect(Number(cells[head.indexOf('trip_chg_As')])).toBe(4820.5);
    expect(Number(cells[head.indexOf('rated_cca')])).toBe(600);
  });

  test('the OCV method is spelled out, not left as a wire number', () => {
    const csv = text(buildExport(all, input()), 'estimator/toyota-grandpa-car.csv');
    expect(csv.split('\n')[1]).toContain('true_rested_12h');
  });

  test('the prediction error is computed when both the fit and the truth exist', () => {
    // ⚠️ THIS IS THE CDR'S 0.3%, MEASURED ON REAL DATA RATHER THAN CITED. A
    // rest that runs past 12 hours carries the 65-minute fit AND the direct
    // reading on the same row, so the error is arithmetic rather than a claim.
    const csv = text(buildExport(all, input()), 'estimator/toyota-grandpa-car.csv');
    const head = csv.split('\n')[0].split(',');
    const cells = csv.split('\n')[1].split(',');
    // last_ocv_volts 12.55 against an extrapolation of 12.3209 = 229.1 mV
    expect(Number(cells[head.indexOf('ocv_prediction_error_mV')])).toBeCloseTo(229.1, 1);
  });

  test('...and left blank when only the fit exists, never zero', () => {
    // A zero would read as a perfect prediction rather than as "no truth yet".
    const d = input({ estimator: { dev1: [{ ...input().estimator.dev1[0], ocv_method: 1 }] } });
    const csv = text(buildExport(all, d), 'estimator/toyota-grandpa-car.csv');
    const head = csv.split('\n')[0].split(',');
    expect(csv.split('\n')[1].split(',')[head.indexOf('ocv_prediction_error_mV')]).toBe('');
  });

  test('a malformed gain blob yields empty cells, not a crash', () => {
    const d = input({ estimator: { dev1: [{ ...input().estimator.dev1[0], gains_chg: 'not json' }] } });
    expect(() => buildExport(all, d)).not.toThrow();
  });
});

describe('the awkward cases', () => {
  test("the waveform time axis is the point's own tMs, not index x bucket", () => {
    // The bucket DOUBLES once the 8192-point buffer fills, so index x bucket
    // drifts from real time on any crank over ~2.1 s.
    const csv = text(buildExport(all, input()), 'waveforms/toyota-grandpa-car-crank-1.csv');
    const second = csv.split('\n')[2].split(',');
    expect(Number(second[1])).toBeCloseTo(0.256, 4);
    expect(csv.split('\n')[0]).toContain('bucket_ms');
  });

  test('an undated crank is INCLUDED by a date filter, not dropped', () => {
    // Cranks captured before the device had a time sync have epochS null, and
    // those are the earliest measurements on any install — exactly the rows a
    // date filter would quietly discard while appearing to work.
    const sel = { ...all, from: 1_790_000_000, to: 1_790_999_999 };
    const d = input({ cranks: { dev1: [crank({ seq: 2, epochS: null })] } });
    const csv = text(buildExport(sel, d), 'cranks/toyota-grandpa-car.csv');
    expect(csv.split('\n')).toHaveLength(2);
    expect(inRange(sel, null)).toBe(true);
  });

  test('a date range outside the data yields no crank file', () => {
    const sel = { ...all, from: 1_700_000_000, to: 1_700_000_001 };
    expect(names(buildExport(sel, input()))).not.toContain('cranks/toyota-grandpa-car.csv');
  });

  test('selecting specific cranks takes only those', () => {
    const d = input({ cranks: { dev1: [crank({ seq: 1 }), crank({ seq: 2 }), crank({ seq: 3 })] } });
    const csv = text(buildExport({ ...all, crankSeqs: [2] }, d), 'cranks/toyota-grandpa-car.csv');
    const rows = csv.trim().split('\n');
    expect(rows).toHaveLength(2);
    expect(rows[1].startsWith('2,')).toBe(true);
  });

  test('a comma or a quote in a name cannot break the CSV', () => {
    const d = input({ vehicles: [{ id: 'v1', name: 'Dad\'s "Truck", red', make: null,
                                   model: null, year: null, vin: null, plate: null }] });
    const csv = text(buildExport(all, d), 'vehicles.csv');
    expect(csv).toContain('"Dad\'s ""Truck"", red"');
    expect(csv.trim().split('\n')).toHaveLength(2);
  });

  test('a slash in a vehicle name cannot create a directory', () => {
    expect(slug('Dad\'s / Truck')).toBe('dad-s-truck');
    expect(slug('')).toBe('unnamed');
    expect(slug('///')).toBe('unnamed');
  });

  test('simulated devices are called out in the README', () => {
    const d = input({ devices: [{ device_id: 'sim1', vehicle_id: 'v1', firmware: 'x', transport: 'sim' }] });
    expect(text(buildExport(all, d), 'README.txt')).toMatch(/WARNING.*SIMULATED/);
  });

  test('the README lists what was actually written, not what was asked for', () => {
    // Composed last, so a section that came back empty is absent from the
    // manifest rather than promised in it.
    const readme = text(buildExport(all, input({ ocv: {} })), 'README.txt');
    expect(readme).toContain('cranks/toyota-grandpa-car.csv');
    expect(readme).not.toContain('ocv/');
  });

  test('the README explains both temperature curves', () => {
    expect(text(buildExport(all, input()), 'README.txt')).toMatch(/arrhenius[\s\S]*cdr/i);
  });

  test('the crank graph carries the values, not just the trace', () => {
    // Chris asked whether the export could include the chart he sees on the
    // crank screen WITH its numbers. A trace alone is a squiggle; the labels
    // are what make it a measurement.
    const svg = new TextDecoder().decode(
      buildExport(all, input()).find((e) => e.name.endsWith('crank-1.svg'))!.data);
    for (const label of ['Terminal voltage at rest', 'Lowest point',
                         'Starter current (peak)', 'Duration', 'Temperature',
                         'Internal resistance (as measured)', 'Battery rating']) {
      expect(svg).toContain(label);
    }
    expect(svg).toContain('12.60');      // v_rest, from the fixture
    expect(svg).toContain('6.200 m');    // r_int 0.0062 ohm rendered in milliohms
  });

  test('a value the device never recorded says so instead of showing zero', () => {
    // A v1 board has no iAtVmin. Printing "0 A" would make a missing
    // measurement look like a taken one.
    const d = input({ cranks: { dev1: [crank({ iAtVmin: null })] },
                      waveforms: { dev1: [{ seq: 1, points: [
                        { tMs: 0, volts: 12.6, amps: 0 },
                        { tMs: 0.256, volts: 9.1, amps: -420 }] }] } });
    const svg = new TextDecoder().decode(
      buildExport(all, d).find((e) => e.name.endsWith('crank-1.svg'))!.data);
    expect(svg).toContain('not recorded');
  });

  test('the dip marker sits where the dip actually is, not where a field says', () => {
    const pts = [{ tMs: 0, volts: 12.6, amps: 0 }, { tMs: 1, volts: 7.2, amps: -500 },
                 { tMs: 2, volts: 11.9, amps: -60 }];
    const svg = waveformSvg(pts, 'x', { vRest: 12.6, vMin: 7.2 });
    expect(svg).toContain('7.20 V at 1 ms');
  });

  test('the resting-voltage chart labels first, latest and lowest', () => {
    const svg = ocvSvg([
      { epoch_s: 1_790_000_000, volts: 12.6, temp_c: 20, rested_s: 7200 },
      { epoch_s: 1_790_086_400, volts: 12.1, temp_c: 18, rested_s: 7200 },
      { epoch_s: 1_790_172_800, volts: 12.4, temp_c: 19, rested_s: 7200 },
    ], 'resting');
    expect(svg).toContain('first 12.60 V');
    expect(svg).toContain('lowest 12.10 V');
    expect(svg).toContain('latest 12.40 V');
  });

  test('the SVG is well-formed and nothing escapes the viewBox', () => {
    // A hand-written SVG that a browser refuses to open fails at the reader's
    // end, days later, with nothing here to have caught it.
    const svg = new TextDecoder().decode(
      buildExport(all, input()).find((e) => e.name.endsWith('crank-1.svg'))!.data);
    const w = Number(/width="(\d+)"/.exec(svg)![1]);
    const xs = [...svg.matchAll(/[xc]x?="([\d.]+)"/g)].map((m) => Number(m[1]));
    expect(Math.max(...xs)).toBeLessThanOrEqual(w);
    // Balanced tags: every <text> closes, and the root closes.
    expect((svg.match(/<text /g) || []).length).toBe((svg.match(/<\/text>/g) || []).length);
    expect(svg.endsWith('</svg>')).toBe(true);
  });

  test('an ampersand in a name cannot malform the SVG', () => {
    // ⚠️ I HAD THIS USING THE CSV ESCAPER. That quotes commas and doubles
    // quote marks and leaves & and < alone, so "Mum & Dad's" produced a file
    // a browser refuses to open — and nothing about the export would say so.
    const svg = waveformSvg([{ tMs: 0, volts: 12, amps: 0 }, { tMs: 1, volts: 9, amps: -400 }],
                            "Mum & Dad's <Truck>", { vRest: 12 });
    expect(svg).toContain('Mum &amp; Dad');
    expect(svg).toContain('&lt;Truck&gt;');
  });

  test('a single resting reading does not divide by zero', () => {
    const svg = ocvSvg([{ epoch_s: 1_790_000_000, volts: 12.6, temp_c: null, rested_s: 60 }], 'one');
    expect(svg).not.toContain('NaN');
  });

  test('an empty waveform still produces valid SVG', () => {
    expect(waveformSvg([], 'x')).toContain('<svg');
  });

  test('a flat waveform does not divide by zero', () => {
    const svg = waveformSvg([{ volts: 12.6, amps: 0 }, { volts: 12.6, amps: 0 }], 'flat');
    expect(svg).not.toContain('NaN');
  });
});

describe('drive routes', () => {
  const base = () => ({
    generatedAt: new Date('2026-09-25T12:00:00Z'),
    appVersion: '1.0.0',
    vehicles: [{ id: 'v1', name: 'Truck', make: null, model: null, year: null, vin: null, plate: null }],
    batteries: [], devices: [{ device_id: 'dev1', vehicle_id: 'v1', firmware: null, transport: 'ble' }],
    cranks: {}, waveforms: {}, ocv: {}, rollups: {}, estimator: {}, alerts: [],
    samples: { dev1: [
      { epoch_s: 1000, volts: 14.1, amps: 30, temp_c: 25, soc: 0.90 },
      { epoch_s: 1060, volts: 12.4, amps: -18, temp_c: 25, soc: 0.88 },
    ] },
    locations: { dev1: [
      { epoch_s: 1000, lat: 32.5, lng: -92.1, accuracy_m: 5, speed_mps: 12, altitude_m: 30 },
      { epoch_s: 1060, lat: 32.51, lng: -92.1, accuracy_m: 5, speed_mps: 14, altitude_m: 31 },
      { epoch_s: 9999, lat: 32.52, lng: -92.1, accuracy_m: 9, speed_mps: 0, altitude_m: 31 },
    ] },
  }) as any;

  const sel = (kinds: any[]): any =>
    ({ vehicleIds: [], kinds, from: null, to: null, crankSeqs: null });
  // Within locations/ only: devices.csv is now written beside every
  // per-device section, so a bare '.csv' suffix would match it first.
  const text = (es: any[], suffix: string) =>
    new TextDecoder().decode(es.find((e) => e.name.startsWith('locations/') && e.name.endsWith(suffix))!.data);

  it('is NOT in the default selection, because an export gets shared', () => {
    expect(DEFAULT_SELECTION.kinds).not.toContain('locations');
  });

  it('writes nothing at all when not selected', () => {
    const names = buildExport(sel(['samples']), base()).map((e) => e.name);
    expect(names.some((n) => n.startsWith('locations/'))).toBe(false);
  });

  it('writes a CSV and a GPX when selected', () => {
    const names = buildExport(sel(['locations']), base()).map((e) => e.name);
    expect(names).toEqual(expect.arrayContaining([
      expect.stringMatching(/^locations\/.*\.csv$/),
      expect.stringMatching(/^locations\/.*\.gpx$/),
    ]));
  });

  it('joins the current by time and leaves it BLANK when nothing is close', () => {
    const csv = text(buildExport(sel(['locations']), base()), '.csv').trim().split('\n');
    expect(csv[1]).toContain('14.1');
    expect(csv[2]).toContain('-18');
    // 9999 is 8939 s from the nearest sample: blank, not a zero that would read
    // as "no current was flowing here".
    expect(csv[3].split(',').slice(-3)).toEqual(['', '', '']);
  });

  it('honours the date range', () => {
    const out = buildExport(
      { vehicleIds: [], kinds: ['locations'], from: 1050, to: 2000, crankSeqs: null } as any, base());
    const csv = text(out, '.csv').trim().split('\n');
    expect(csv).toHaveLength(2);
    expect(csv[1]).toContain('32.51');
  });

  it('produces GPX a mapping tool can read', () => {
    const gpx = text(buildExport(sel(['locations']), base()), '.gpx');
    expect(gpx.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(gpx).toContain('xmlns="http://www.topografix.com/GPX/1/1"');
    expect(gpx).toContain('<trkpt lat="32.5" lon="-92.1">');
    expect(gpx).toContain('<time>1970-01-01T00:16:40.000Z</time>');
    expect(gpx.match(/<trkpt /g) ?? []).toHaveLength(3);
    // W2-077: the track is named for the vehicle, the device id is kept in
    // <desc>, and nothing is forced into <hdop> (a unitless DOP, not metres).
    expect(gpx).toContain('<trk><name>Truck</name><desc>BatteryBuddy device dev1</desc>');
    expect(gpx).toContain('<metadata><time>2026-09-25T12:00:00.000Z</time></metadata>');
    expect(gpx).not.toContain('hdop');
    expect(gpx.trimEnd().endsWith('</gpx>')).toBe(true);
  });
});

/* ------------------------------------------------------------------------ *
 * APP-EXP-1: the numbers in the archive are the right numbers.              *
 * ------------------------------------------------------------------------ */

/** Header + rows of one CSV entry, as cells. Quoted cells are not used here. */
function table(es: any[], n: string): { head: string[]; rows: string[][]; col: (r: number, c: string) => string } {
  const lines = text(es, n).trim().split('\n');
  const head = lines[0].split(',');
  const rows = lines.slice(1).map((l) => l.split(','));
  return { head, rows, col: (r, c) => rows[r][head.indexOf(c)] };
}

describe('state of charge is exported in percent, as the column names say (W2-065)', () => {
  const es = buildExport(all, input());

  test('ocv soc_device_pct', () => {
    expect(table(es, 'ocv/toyota-grandpa-car.csv').col(0, 'soc_device_pct')).toBe('74.0');
  });

  test('samples soc_pct', () => {
    expect(table(es, 'samples/toyota-grandpa-car.csv').col(0, 'soc_pct')).toBe('73.0');
  });

  test('rollups soc_avg_pct', () => {
    expect(table(es, 'rollups/toyota-grandpa-car.csv').col(0, 'soc_avg_pct')).toBe('75.0');
  });

  test('a missing SOC is blank, never 0.0', () => {
    const d = input({ ocv: { dev1: [{ ...input().ocv.dev1[0], soc: null }] } });
    expect(table(buildExport(all, d), 'ocv/toyota-grandpa-car.csv').col(0, 'soc_device_pct')).toBe('');
  });
});

describe('resting voltage reads forward in time (W2-066)', () => {
  // A battery losing charge over four days, as DB.listOcv returns it: NEWEST
  // first. DB.listOcv's DESC order is relied on by sync and the store, so the
  // builder sorts a copy rather than the query changing.
  const desc = [
    { epoch_s: 1_790_345_600, volts: 12.20, temp_c: 20, soc: 0.5, rested_s: 7200 },
    { epoch_s: 1_790_172_800, volts: 12.50, temp_c: 20, soc: 0.75, rested_s: 7200 },
    { epoch_s: 1_790_000_000, volts: 12.78, temp_c: 20, soc: 0.95, rested_s: 7200 },
  ];

  test('the first CSV data row is the oldest reading', () => {
    const t = table(buildExport(all, input({ ocv: { dev1: desc } })), 'ocv/toyota-grandpa-car.csv');
    expect(t.col(0, 'volts_RAW')).toBe('12.78');
    expect(t.col(2, 'volts_RAW')).toBe('12.2');
  });

  test("the chart's 'first' label is the oldest voltage and 'latest' the newest", () => {
    const svg = text(buildExport(all, input({ ocv: { dev1: desc } })),
                     'graphs/toyota-grandpa-car-resting-voltage.svg');
    expect(svg).toContain('first 12.78 V');
    expect(svg).toContain('latest 12.20 V');
  });

  test('ocvSvg sorts on its own, and does not reorder the caller\'s array', () => {
    const copy = desc.map((r) => ({ ...r }));
    const svg = ocvSvg(copy, 'x');
    expect(svg).toContain('first 12.78 V');
    expect(svg).toContain('2026-09-21 to 2026-09-25');
    expect(copy.map((r) => r.epoch_s)).toEqual(desc.map((r) => r.epoch_s));
  });
});

describe('every archive entry name is unique (W2-067)', () => {
  const v = (id: string, name: string) =>
    ({ id, name, make: null, model: null, year: null, vin: null, plate: null });
  const allNamesUnique = (es: { name: string }[]) =>
    expect(new Set(es.map((e) => e.name)).size).toBe(es.length);

  test('two vehicles whose names slug identically get two files', () => {
    const d = input({
      vehicles: [v('v1', '車'), v('v2', 'คร')],
      devices: [
        { device_id: '441d644f733a', vehicle_id: 'v1', firmware: '0.8.0', transport: 'ble' },
        { device_id: '441d645096ae', vehicle_id: 'v2', firmware: '0.8.0', transport: 'ble' },
      ],
      cranks: { '441d644f733a': [crank()], '441d645096ae': [crank({ seq: 9 })] },
      ocv: {}, samples: {}, rollups: {}, estimator: {}, waveforms: {},
    });
    const es = buildExport(all, d);
    const cr = es.map((e) => e.name).filter((n) => n.startsWith('cranks/')).sort();
    // The first device keeps the plain stem, so existing filenames stay stable.
    expect(cr).toEqual(['cranks/unnamed-5096ae.csv', 'cranks/unnamed.csv']);
    allNamesUnique(es);
  });

  test('two devices on ONE vehicle (a swap or a re-pair) get two files', () => {
    const d = input({
      devices: [
        { device_id: '441d645096ae', vehicle_id: 'v1', firmware: '0.8.0', transport: 'ble' },
        { device_id: '96AE', vehicle_id: 'v1', firmware: '0.8.0', transport: 'ble' },
      ],
      cranks: { '441d645096ae': [crank()], '96AE': [crank({ seq: 2 })] },
      waveforms: {
        '441d645096ae': [{ seq: 1, points: [{ tMs: 0, volts: 12.6, amps: 0 }] }],
        '96AE': [{ seq: 2, points: [{ tMs: 0, volts: 12.6, amps: 0 }] }],
      },
      ocv: { '441d645096ae': input().ocv.dev1, '96AE': input().ocv.dev1 },
      samples: {}, rollups: {}, estimator: {},
    });
    const es = buildExport(all, d);
    const cr = es.map((e) => e.name).filter((n) => n.startsWith('cranks/')).sort();
    expect(cr).toEqual(['cranks/toyota-grandpa-car-96AE.csv', 'cranks/toyota-grandpa-car.csv']);
    allNamesUnique(es);
  });
});

describe('the waveform time axis is described as it is (W2-069)', () => {
  test('the README says t_ms is from the TRIGGER and negative is pre-trigger', () => {
    const r = text(buildExport(all, input()), 'README.txt');
    expect(r).toMatch(/t_ms\s+ms from the TRIGGER/);
    expect(r).toMatch(/NEGATIVE[\s\S]*pre-trigger/);
    expect(r).not.toContain('from the start of the captured window');
  });

  test('pre_points is on the crank row, so t = 0 can be reconstructed', () => {
    const t = table(buildExport(all, input({ cranks: { dev1: [crank({ prePoints: 250 })] } })),
                    'cranks/toyota-grandpa-car.csv');
    expect(t.col(0, 'pre_points')).toBe('250');
  });
});

describe('derived resistances carry no false precision (W2-076)', () => {
  test('r_int_at25 columns have at most 7 decimals; the raw column is untouched', () => {
    // 0.00663 ohm at 22.5 C normalised to 0.0063538615031738565 before.
    const t = table(buildExport(all, input({ cranks: { dev1: [crank({ rInt: 0.00663, tempC: 22.5 })] } })),
                    'cranks/toyota-grandpa-car.csv');
    for (const c of ['r_int_at25_arrhenius_ohm', 'r_int_at25_cdr_ohm']) {
      const cell = t.col(0, c);
      expect(cell).toMatch(/^\d+\.\d{1,7}$/);
      // RE-PINNED by plan B4.5: derived from internalResistance (3.5 V / 395 A), not the board's r_int.
      const rApp = (12.6 - 9.1) / 395;
      expect(Number(cell)).toBeCloseTo(c.includes('cdr')
        ? resistanceAt25C_Cdr(rApp, 22.5) : resistanceAt25C(rApp, 22.5), 7);
    }
    expect(t.col(0, 'r_int_ohm_RAW')).toBe('0.00663');
  });
});

/* ------------------------------------------------------------------------ *
 * APP-EXP-2: the archive says where its numbers came from and what they     *
 * cannot tell you.                                                          *
 * ------------------------------------------------------------------------ */

/** A 30-minute rest logged once a minute: enough for allRests (>= 20 min). */
const restSamples = (t0: number) => Array.from({ length: 31 }, (_, i) => ({
  epoch_s: t0 + i * 60, volts: 12.40 + 0.002 * Math.sqrt(i), amps: -0.05, temp_c: 20, soc: null,
}));

describe('devices.csv carries the provenance of every other file (W2-071)', () => {
  const d = input({
    devices: [{ device_id: 'dev1', vehicle_id: 'v1', firmware: '0.8.0', transport: 'ble',
                label: 'BB-733A', hardware: 'v1', zeroed: 0, last_error_code: 6,
                replaced_at: null, clock_epoch_s: 1_790_000_000, clock_uptime_ms: 60_000 }],
  });

  test('exists and names the firmware', () => {
    const t = table(buildExport(all, d), 'devices.csv');
    expect(t.col(0, 'device_id')).toBe('dev1');
    expect(t.col(0, 'firmware')).toBe('0.8.0');
    for (const c of ['vehicle_id', 'label', 'hardware', 'transport', 'zeroed',
                     'last_error_code', 'reset_reason', 'replaced_at_iso',
                     'clock_epoch_s', 'clock_uptime_ms']) expect(t.head).toContain(c);
    expect(t.col(0, 'clock_epoch_s')).toBe('1790000000');
  });

  test('the reset reason is named only when the firmware could report one', () => {
    // 0.8.0 predates 0.26.0, when STATUS byte 28 began carrying the cause.
    expect(table(buildExport(all, d), 'devices.csv').col(0, 'reset_reason'))
      .toBe('not reported (firmware before 0.26)');
    const d26 = input({ devices: [{ ...d.devices[0], firmware: '0.26.0' }] });
    expect(table(buildExport(all, d26), 'devices.csv').col(0, 'reset_reason'))
      // Re-pinned: the label no longer guesses WHICH task starved (resetReason.ts).
      .toBe('task watchdog');
  });
});

describe('each crank carries its own battery (W2-071)', () => {
  const d = input({
    batteries: [
      // batteryHistory order: installed_at DESC, so the NEWEST battery is first.
      { id: 'b2', vehicle_id: 'v1', chemistry: 0, rated_cca: 750, rated_ah: 70, group_size: '35',
        brand: 'New', installed_at: 1_795_000_000, baseline_resistance: null, removed_at: null },
      { id: 'b1', vehicle_id: 'v1', chemistry: 0, rated_cca: 600, rated_ah: 60, group_size: '35',
        brand: 'Old', installed_at: 1_780_000_000, baseline_resistance: 0.005, removed_at: 1_795_000_000 },
    ],
    cranks: { dev1: [crank({ seq: 1, batteryId: 'b1' }), crank({ seq: 2, batteryId: 'b2' }),
                     crank({ seq: 3, batteryId: null })] },
  });
  const t = table(buildExport(all, d), 'cranks/toyota-grandpa-car.csv');

  test('battery_id is a column, and rated_cca is that battery\'s, not the newest', () => {
    expect(t.head).toContain('battery_id');
    expect([t.col(0, 'battery_id'), t.col(0, 'rated_cca')]).toEqual(['b1', '600']);
    expect([t.col(1, 'battery_id'), t.col(1, 'rated_cca')]).toEqual(['b2', '750']);
  });

  test('an unattributed crank has no rating rather than a guessed one', () => {
    expect([t.col(2, 'battery_id'), t.col(2, 'rated_cca')]).toEqual(['', '']);
  });

  test('the flags and the four phase timings the single-crank CSV already had', () => {
    for (const c of ['flags', 't_vmin_ms', 't_ipeak_ms', 't_recover_ms', 't_catch_ms']) {
      expect(t.head).toContain(c);
    }
    expect(t.col(0, 't_vmin_ms')).toBe('40');
  });

  test('batteries.csv says when each was removed', () => {
    const b = table(buildExport(all, d), 'batteries.csv');
    expect(b.head).toContain('removed_at_iso');
    expect(b.rows.find((r) => r[0] === 'b1')![b.head.indexOf('removed_at_iso')])
      .toBe(new Date(1_795_000_000 * 1000).toISOString());
  });
});

describe('rollups carry their size and their raw hour (W2-071, W2-075)', () => {
  test('n, hour_s, a_min and a_max are columns', () => {
    const d = input({ rollups: { dev1: [{ ...input().rollups.dev1[0], a_min: -3.5, a_max: 41.2, n: 120 }] } });
    const t = table(buildExport(all, d), 'rollups/toyota-grandpa-car.csv');
    expect(t.col(0, 'n')).toBe('120');
    expect(t.col(0, 'hour_s')).toBe('1790000000');
    expect(t.col(0, 'a_min')).toBe('-3.5');
    expect(t.col(0, 'a_max')).toBe('41.2');
  });
});

describe('the README states the caveats a reader needs (W2-068, W2-072)', () => {
  const readme = (zeroed: number | null) => text(buildExport(all, input({
    devices: [{ device_id: 'dev1', vehicle_id: 'v1', firmware: '0.8.0', transport: 'ble', zeroed }],
  })), 'README.txt');

  test('an unzeroed board: the offset warning names the columns it applies to', () => {
    const r = readme(0);
    expect(r).toContain('never been zeroed');
    // B3.4: the figure is generated from bands.ts currentOffsetBandA (here at an
    // unknown temperature, for a board outside the offset fit), never the old
    // fixed "+/-200 mA".
    expect(r).toMatch(/can be out by up to \d+(\.\d+)? (mA|A) either way at an unknown board temperature/);
    expect(r).not.toContain('200 mA');
    for (const c of ['amps', 'a_avg', 'park_as', 'park_rest_as',
                     'trip_chg_As', 'trip_dsg_As']) expect(r).toContain(c);
    expect(r).not.toContain('park_quiescent_mean_mA');   // E52: the column is gone
  });

  test('an unknown zero state is treated as unzeroed', () => {
    expect(readme(null)).toContain('never been zeroed');
  });

  test('a zeroed board carries no such warning', () => {
    expect(readme(1)).not.toContain('never been zeroed');
  });

  test('the crank caveats: shunt unverified, board temperature, two CCA bases', () => {
    const r = readme(1);
    expect(r).toMatch(/clamp meter/);
    expect(r).toMatch(/BOARD temperature/);
    // RE-PINNED by plan B4.5 README fixes: "Sampler.cpp:329" became 366-371. RE-PINNED by B5.3 (report draft 3,
    // Appendix C.2 item 7): B4.7 moved the code to line 405, so the README cites the function and the symbol, which
    // do not move with every edit, and no line number at all.
    expect(r).toContain('5.4 V endpoint, no derate (Sampler.cpp finishCrank, g_live.cca_est)');
    expect(r).not.toMatch(/\.(cpp|h):\d/);
    expect(r).toContain('2.268');
  });

  test('the estimator flags anchored and park_open have a units line (W2-068)', () => {
    const r = readme(1);
    expect(r).toMatch(/^  anchored /m);
    expect(r).toMatch(/^  park_open /m);
  });

  test('says which clock stamped which file', () => {
    const r = readme(1);
    expect(r).toContain('board clock');
    expect(r).toContain('phone clock');
  });
});

describe('a bare carriage return cannot split a CSV row (W2-075)', () => {
  test('a vehicle label containing CR is quoted', () => {
    const d = input({ vehicles: [{ id: 'v1', name: 'CR only\rlabel', make: null, model: null,
                                   year: null, vin: null, plate: null }] });
    expect(text(buildExport(all, d), 'vehicles.csv')).toContain('"CR only\rlabel"');
  });
});

describe('the OCV columns say which curve and which method (X-01, X-10)', () => {
  test('soc_method is exported, and a NULL one is the legacy table', () => {
    const base = input().ocv.dev1[0];
    const d = input({ ocv: { dev1: [{ ...base, soc_method: 'bci-v1' },
                                    { ...base, epoch_s: base.epoch_s + 9000, soc_method: null }] } });
    const t = table(buildExport(all, d), 'ocv/toyota-grandpa-car.csv');
    expect(t.col(0, 'soc_method')).toBe('bci-v1');
    expect(t.col(1, 'soc_method')).toBe('legacy-table');
  });

  test('ocv_method 3 is spelled out, and the error column stays blank for it', () => {
    const d = input({ estimator: { dev1: [{ ...input().estimator.dev1[0], ocv_method: 3 }] } });
    const csv = text(buildExport(all, d), 'estimator/toyota-grandpa-car.csv');
    expect(csv).toContain('settled terminal voltage at 65 min (curve too flat to fit)');
    const t = table(buildExport(all, d), 'estimator/toyota-grandpa-car.csv');
    expect(t.col(0, 'ocv_prediction_error_mV')).toBe('');
  });
});

describe('the park integral says what kind it is (X-09); E52: no parked-draw figure is computed from it', () => {
  const est = (over: any) => input({ estimator: { dev1: [{ ...input().estimator.dev1[0],
    park_rest_as: -36, park_rest_seconds: 1800, ...over }] } });

  test('a 0.28 net integral is labelled net', () => {
    const t = table(buildExport(all, est({ park_rest_net: 1 })), 'estimator/toyota-grandpa-car.csv');
    expect(t.col(0, 'park_rest_semantics')).toBe('net');
  });

  test('E52: the raw integrals are kept; the computed mean (park_quiescent_mean_mA) is not exported', () => {
    const es = buildExport(all, est({ park_rest_net: 1 }));
    const t = table(es, 'estimator/toyota-grandpa-car.csv');
    expect(t.head).not.toContain('park_quiescent_mean_mA');
    expect([t.col(0, 'park_rest_as'), t.col(0, 'park_rest_seconds')]).toEqual(['-36', '1800']);
    for (const c of ['park_as', 'park_seconds', 'park_rest_as', 'park_rest_seconds', 'park_rest_semantics', 'park_open']) expect(t.head).toContain(c);
    // -36 A·s over 1800 s is the 20 mA the column printed; nowhere in the archive now.
    for (const e of es) {
      const body = new TextDecoder().decode(e.data);
      expect([e.name, /\b20\.0\b.*mA|park_quiescent_mean/.test(body)]).toEqual([e.name, false]);
    }
    expect(text(es, 'README.txt')).toContain('No parked-draw figure is computed from them');
  });

  test('older firmware, or not reported, is rectified - an upper bound', () => {
    for (const v of [0, null, undefined]) {
      const t = table(buildExport(all, est({ park_rest_net: v })), 'estimator/toyota-grandpa-car.csv');
      expect(t.col(0, 'park_rest_semantics')).toBe('rectified');
    }
    expect(text(buildExport(all, est({})), 'README.txt')).toMatch(/rectified[\s\S]*upper bound/);
  });
});

describe('a missing temperature is blank, never 25 C (X-07)', () => {
  test('a sample with no sensor reading exports an empty temp_C', () => {
    const d = input({ samples: { dev1: [{ ...input().samples.dev1[0], temp_c: null }] } });
    expect(table(buildExport(all, d), 'samples/toyota-grandpa-car.csv').col(0, 'temp_C')).toBe('');
  });

  test('a crank with no temperature has no temperature-normalised figures', () => {
    // ⚠️ TIGHTENED. These were computed at an assumed 25 C and written under
    // an "at25" header, i.e. a normalisation that was never done.
    const t = table(buildExport(all, input({ cranks: { dev1: [crank({ tempC: null })] } })),
                    'cranks/toyota-grandpa-car.csv');
    expect(t.col(0, 'temp_C')).toBe('');
    expect(t.col(0, 'r_int_at25_arrhenius_ohm')).toBe('');
    expect(t.col(0, 'r_int_at25_cdr_ohm')).toBe('');
    expect(t.col(0, 'cca_from_r_arrhenius')).toBe('');
    expect(t.col(0, 'r_int_ohm_RAW')).toBe('0.0062');
  });

  test('a record that is not a start (current INTO the battery, the 10-18 rail fault) has no derived figures', () => {
    // Real #84 on 733a: i_at_vmin +1200 A, r_int 0.711 mOhm. Round-2 review: the
    // derived columns read about 3,000 CCA for a 640 CCA battery.
    const t = table(buildExport(all, input({ cranks: { dev1: [crank({ iAtVmin: 1200, iPeak: -0.45, rInt: 0.000711, tempC: 53.69, flags: 95 })] } })),
                    'cranks/toyota-grandpa-car.csv');
    expect(t.col(0, 'r_int_at25_arrhenius_ohm')).toBe('');
    expect(t.col(0, 'r_int_at25_cdr_ohm')).toBe('');
    expect(t.col(0, 'cca_from_r_arrhenius')).toBe('');
    expect(t.col(0, 'r_int_ohm_RAW')).toBe('0.000711');
  });
});

describe('link events carry the board\'s reset cause (APP-02 / X-06)', () => {
  test('reset_reason and uptime_ms are columns of the link file', () => {
    const d = input({ linkEvents: { dev1: [
      { epoch_s: 1_790_000_500, event: 'up', reason: 'reconnected', reset_reason: 9, uptime_ms: 4000 },
    ] } });
    const t = table(buildExport(all, d), 'samples/toyota-grandpa-car-link.csv');
    expect(t.col(0, 'reset_reason')).toBe('9');
    expect(t.col(0, 'uptime_ms')).toBe('4000');
  });
});

describe('sections that depend on the slow log say so when it is missing (W2-073)', () => {
  test('the ocv_methods row count is rows written, not rests', () => {
    const d = input({ samples: { dev1: restSamples(1_790_100_000) } });
    const es = buildExport(all, d);
    const t = table(es, 'ocv_methods/toyota-grandpa-car.csv');
    expect(t.rows.length).toBeGreaterThan(1);
    expect(text(es, 'README.txt'))
      .toContain(`ocv_methods/toyota-grandpa-car.csv  ${t.rows.length} rows`);
  });

  test('ocv_methods carries the CDR workings, and a refused rest\'s formula value is not scored', () => {
    // 70 minutes of rest that turns between V1 and V2: the CDR refuses it.
    const t0 = 1_790_200_000;
    const lvl = (m: number) => (m < 25 ? 12.30 : m < 45 ? 12.25 : 12.27);
    const samples = Array.from({ length: 71 }, (_, i) => ({
      epoch_s: t0 + i * 60, volts: lvl(i), amps: -0.05, temp_c: null, soc: null,
    }));
    const t = table(buildExport(all, input({ samples: { dev1: samples } })), 'ocv_methods/toyota-grandpa-car.csv');
    const at = (id: string) => t.rows.findIndex((r) => r[t.head.indexOf('method')] === id);
    const raw = at('cdr-aitken-raw');
    expect(t.col(raw, 'ocv_12h_v_at_25c')).toBe('');
    expect(t.col(raw, 'error_mv')).toBe('');
    expect(t.col(raw, 'cdr_v0')).toBe('12.3000');
    expect(t.col(raw, 'cdr_v0_n')).toBe('20');
    expect(t.col(raw, 'cdr_v1')).toBe('12.2500');
    expect(t.col(raw, 'cdr_v2')).toBe('12.2700');
    expect(t.col(raw, 'cdr_formula_v'))
      .toBe(((12.30 * 12.27 - 12.25 ** 2) / (12.30 - 2 * 12.25 + 12.27)).toFixed(4));
    expect(t.col(raw, 'cdr_refusal')).toBe('turned');
    expect(t.col(raw, 'cdr_refusal_text')).toMatch(/changed direction/);
    // Every other method leaves the CDR columns blank.
    const pw = at('power-25c');
    for (const c of ['cdr_v0', 'cdr_v0_n', 'cdr_formula_v', 'cdr_refusal']) expect(t.col(pw, c)).toBe('');
  });

  test('estimator with no samples loaded: the README says ocv_methods was not built', () => {
    const r = text(buildExport(all, input({ samples: {} })), 'README.txt');
    expect(r).toMatch(/ocv_methods.*not built.*slow log/i);
  });

  test('routes with no samples loaded: the README says volts and amps are blank', () => {
    const d = input({ samples: {}, locations: { dev1: [
      { epoch_s: 1_790_000_200, lat: 32.5, lng: -92.1, accuracy_m: 5, speed_mps: 1, altitude_m: 3 }] } });
    const r = text(buildExport({ ...all, kinds: [...all.kinds, 'locations'] }, d), 'README.txt');
    expect(r).toMatch(/locations.*volts and amps.*blank.*slow log/i);
  });
});

describe('truncated reads are announced (W2-078)', () => {
  test('a device whose OCV read hit its limit is named in the README', () => {
    const r = text(buildExport(all, input({ truncated: [{ kind: 'ocv', device_id: 'dev1', limit: 5000 }] })),
                   'README.txt');
    expect(r).toMatch(/TRUNCATED.*ocv.*dev1.*5000/);
  });
});

describe('deviceStems', () => {
  test('a third device on a taken stem still gets a unique, filesystem-safe name', () => {
    const { deviceStems } = require('../src/domain/exportBuilder');
    const st = deviceStems([
      // The last six characters are shared and carry a ':' that must not
      // reach a filename.
      { device_id: 'A1-bb:96AE', vehicle_id: 'v1' },
      { device_id: 'B2-bb:96AE', vehicle_id: 'v1' },
      { device_id: 'C3-bb:96AE', vehicle_id: 'v1' },
    ], [{ id: 'v1', name: 'Truck' }]);
    expect([...st.values()]).toEqual(['truck', 'truck-b96AE', 'truck-b96AE-2']);
  });

  test('a vehicle named like another\'s link file cannot collide with it', () => {
    // 'Truck' writes samples/truck-link.csv for its link events; a vehicle
    // called 'Truck link' slugs to the same stem. Before, the duplicate check
    // refused the whole export - in either listing order.
    const veh = (id: string, name: string) =>
      ({ id, name, make: null, model: null, year: null, vin: null, plate: null, archived_at: null });
    const s = (t: number) => [{ epoch_s: t, volts: 12.5, amps: -0.05, temp_c: 21, soc: 0.73 }];
    const ev = [{ epoch_s: 1_790_000_500, event: 'up', reason: 'reconnected' }];
    for (const order of [['v1', 'v2'], ['v2', 'v1']]) {
      const devs = order.map((v) => ({ device_id: `dev-${v}`, vehicle_id: v,
                                       firmware: '0.27.1', transport: 'ble' }));
      const d = input({
        vehicles: [veh('v1', 'Truck'), veh('v2', 'Truck link')],
        devices: devs,
        samples: { 'dev-v1': s(1_790_000_200), 'dev-v2': s(1_790_000_300) },
        linkEvents: { 'dev-v1': ev, 'dev-v2': ev } as any,
      });
      const es = buildExport(all, d);
      const sampleFiles = names(es).filter((n) => n.startsWith('samples/'));
      expect(sampleFiles).toHaveLength(4);
      expect(new Set(sampleFiles).size).toBe(4);
    }
  });
});
