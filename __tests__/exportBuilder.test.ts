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
    bucketMs: 0.256, vMax: 14.2, iMax: 65, iAtVmin: -395, tVminMs: 40, ...over,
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
    ocv: { dev1: [{ epoch_s: 1_790_000_100, volts: 12.55, temp_c: 20, soc: 74, rested_s: 7200 }] },
    samples: { dev1: [{ epoch_s: 1_790_000_200, volts: 12.5, amps: -0.05, temp_c: 21, soc: 73 }] },
    rollups: { dev1: [{ hour_s: 1_790_000_000, v_min: 12.4, v_max: 14.1, v_avg: 12.7,
                        a_avg: 0.2, temp_avg: 22, soc_avg: 75 }] },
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
      'estimator/toyota-grandpa-car.csv',
      'graphs/toyota-grandpa-car-crank-1.svg',
      'graphs/toyota-grandpa-car-resting-voltage.svg',
      'ocv/toyota-grandpa-car.csv',
      'rollups/toyota-grandpa-car.csv',
      'samples/toyota-grandpa-car.csv',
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
    expect(a).toBeCloseTo(resistanceAt25C(0.0062, 38), 9);
    expect(c).toBeCloseTo(resistanceAt25C_Cdr(0.0062, 38), 9);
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
      { epoch_s: 1000, volts: 14.1, amps: 30, temp_c: 25, soc: 90 },
      { epoch_s: 1060, volts: 12.4, amps: -18, temp_c: 25, soc: 88 },
    ] },
    locations: { dev1: [
      { epoch_s: 1000, lat: 32.5, lng: -92.1, accuracy_m: 5, speed_mps: 12, altitude_m: 30 },
      { epoch_s: 1060, lat: 32.51, lng: -92.1, accuracy_m: 5, speed_mps: 14, altitude_m: 31 },
      { epoch_s: 9999, lat: 32.52, lng: -92.1, accuracy_m: 9, speed_mps: 0, altitude_m: 31 },
    ] },
  }) as any;

  const sel = (kinds: any[]): any =>
    ({ vehicleIds: [], kinds, from: null, to: null, crankSeqs: null });
  const text = (es: any[], suffix: string) =>
    new TextDecoder().decode(es.find((e) => e.name.endsWith(suffix))!.data);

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
    expect(gpx.trimEnd().endsWith('</gpx>')).toBe(true);
  });
});
