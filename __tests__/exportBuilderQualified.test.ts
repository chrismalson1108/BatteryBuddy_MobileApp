/**
 * Plan B4.5 (PRE-15): the export carries tiers, bands, faults and provenance.
 *
 * ⚠️ LABELS. Three kinds of test here:
 *  - SYNTHETIC unit cases (hand-built rows): what each column must say, cell by cell;
 *  - SYNTHETIC, MODEL-CONDITIONAL universality (B2.3's generator over CCA, Ah and chemistry): the
 *    qualifier columns are built the same way for every battery - construction, not field evidence (C13);
 *  - REAL DATA (the committed 733a and 7402 fixtures, board clock, the app's own seeded annotations):
 *    every number is an IN-SAMPLE REGRESSION PIN, never an accuracy figure.
 */
import { CFlag, Chemistry } from '../src/device/contract';
import {
  ANNOTATION_COLUMNS, EXPORT_FORMAT_VERSION, buildExport, type ExportInput,
} from '../src/domain/exportBuilder';
import { FIGURE_SUFFIXES, companionHead, figureCells } from '../src/domain/exportFigures';
import { emptyPhoneCount, initialSocState, type PhoneCount, type SocState } from '../src/domain/socEstimation';
import { GAP_UNCHECKED_REASON } from '../src/domain/socCharge';
import { DEFAULT_SELECTION, type ExportSelection } from '../src/domain/exportSelection';
import {
  DQ_POLICY, GROUND_TEST_733A, KNOWN_ANNOTATIONS, KNOWN_CONTINUATIONS, annotationId, dqFlagsFor, knownAnnotationRow,
  knownContinuationRow, type DqAnnotation, type DqKind,
} from '../src/domain/dataQuality';
import { CAPS, LINEAR_FALLBACK, TIER_ORDER, combine, qualify, type Term } from '../src/domain/qualifier';
import { PROVENANCE_IDS } from '../src/domain/provenance';
import { currentOffsetBandA } from '../src/domain/bands';
import { encodeAnchorByte } from '../src/domain/rawState';
import { PROJECTION_REFUSAL_TEXT, PROJECTION_SHOW_FORMULA_ON } from '../src/domain/ocvProjection';
import { buildCrankCsv, rIntExclusions } from '../src/lib/export';
import { loadFixture } from '../test-support/backtest/load';
import type { Fixture } from '../test-support/backtest/types';
import { asFixture, makeScenario } from '../test-support/synth/scenario';
import { makeBattery } from '../test-support/synth/battery';
import { OCTOBER_NORTH_TEXAS } from '../test-support/synth/thermal';

/* ------------------------------------------------------------------ helpers */

/** RFC 4180: quoted fields, doubled quotes, CR/LF inside quotes. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let f = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(f); f = ''; }
    else if (ch === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else f += ch;
  }
  row.push(f);
  rows.push(row);
  return rows;
}

interface Table { head: string[]; rows: string[][]; col: (r: number, c: string) => string; all: (c: string) => string[] }
function table(es: { name: string; data: Uint8Array }[], name: string): Table {
  const e = es.find((x) => x.name === name);
  if (!e) throw new Error(`no ${name} in ${es.map((x) => x.name).join(', ')}`);
  const [head, ...rows] = parseCsv(new TextDecoder().decode(e.data));
  return {
    head, rows,
    col: (r, c) => { const k = head.indexOf(c); if (k < 0) throw new Error(`no column ${c} in ${name}`); return rows[r][k]; },
    all: (c) => { const k = head.indexOf(c); if (k < 0) throw new Error(`no column ${c} in ${name}`); return rows.map((r) => r[k]); },
  };
}
const text = (es: { name: string; data: Uint8Array }[], n: string) => new TextDecoder().decode(es.find((e) => e.name === n)!.data);
const sel = (kinds: string[]): ExportSelection => ({ ...DEFAULT_SELECTION, kinds: kinds as ExportSelection['kinds'] });

/** The text nodes of an SVG, in order (the value block is label, value, label, value...). */
const svgTexts = (svg: string) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
/** The value printed beside a label in the SVG's value block. */
const svgValue = (svg: string, label: string) => { const t = svgTexts(svg); const i = t.indexOf(label); return i < 0 ? undefined : t[i + 1]; };
/** A placeholder trace: the value block comes from the crank record, not from the points. */
const PTS = [{ tMs: 0, volts: 12.6, amps: 0 }, { tMs: 40, volts: 9.1, amps: -420 }, { tMs: 600, volts: 12.4, amps: -5 }];

/** Every figure column a file carries (its value column has the six companions). */
function figureColumns(t: Table): string[] {
  return t.head.filter((c) => t.head.includes(`${c}_tier`));
}

/**
 * The companion contract on one file: every figure column has all six companions; a withheld figure is
 * blank with a reason (never 0); a shown one lies inside its band and every term id is a provenance id.
 */
function checkCompanions(t: Table, name: string): void {
  for (const c of figureColumns(t)) {
    for (const s of FIGURE_SUFFIXES) expect([name, `${c}${s}`, t.head.includes(`${c}${s}`)]).toEqual([name, `${c}${s}`, true]);
    t.rows.forEach((_, i) => {
      const tier = t.col(i, `${c}_tier`);
      const v = t.col(i, c);
      expect(TIER_ORDER).toContain(tier);
      if (tier === 'withheld') {
        expect([name, c, i, v]).toEqual([name, c, i, '']);
        expect(t.col(i, `${c}_reason`).length).toBeGreaterThan(0);
        expect([t.col(i, `${c}_lo`), t.col(i, `${c}_hi`)]).toEqual(['', '']);
      } else {
        expect(v).not.toBe('');
        const [x, lo, hi] = [Number(v), Number(t.col(i, `${c}_lo`)), Number(t.col(i, `${c}_hi`))];
        expect(lo).toBeLessThanOrEqual(x + 1e-9);
        expect(hi).toBeGreaterThanOrEqual(x - 1e-9);
      }
      for (const id of t.col(i, `${c}_terms`).split(';').filter(Boolean)) expect(PROVENANCE_IDS).toContain(id);
      for (const cap of t.col(i, `${c}_caps`).split(';').filter(Boolean)) expect(CAPS).toContain(cap);
    });
  }
}

function ann(over: Partial<DqAnnotation> & { kind: DqKind; from_s: number; to_s: number | null }): DqAnnotation {
  const device_id = over.device_id ?? 'dev1';
  return {
    id: annotationId(device_id, over.kind, over.from_s), device_id, source: 'analysis', detector: null, detector_version: 1,
    params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0, ...over,
  };
}

const T0 = 1_790_000_000;
function crank(over: Partial<any> = {}): any {
  return {
    seq: 1, uptimeMs: 1000, epochS: T0, vRest: 12.6, vMin: 9.1, iPeak: -420,
    durationMs: 620, rInt: 0.0062, ccaEst: 540, tempC: 38, sampleCount: 2400,
    bucketMs: 0.256, vMax: 14.2, iMax: 65, iAtVmin: -395, tVminMs: 40, tIpeakMs: 50, tRecoverMs: 300, tCatchMs: 500,
    prePoints: 0, flags: 0, batteryId: 'b1', ...over,
  };
}

function input(over: Partial<ExportInput> = {}): ExportInput {
  return {
    generatedAt: new Date('2026-10-21T00:00:00Z'),
    appVersion: 'test',
    vehicles: [{ id: 'v1', name: 'car', make: null, model: null, year: null, vin: null, plate: null, archived_at: null }],
    batteries: [{ id: 'b1', vehicle_id: 'v1', chemistry: 0, rated_cca: 640, rated_ah: 50,
                  group_size: null, brand: null, installed_at: T0 - 86400 * 30, baseline_resistance: null }],
    devices: [{ device_id: 'dev1', vehicle_id: 'v1', firmware: '0.31.2', transport: 'ble', zeroed: 0 }],
    cranks: { dev1: [crank()] },
    waveforms: {},
    ocv: { dev1: [{ epoch_s: T0 + 100, volts: 12.55, temp_c: 25, soc: 0.8, rested_s: 43200 }] },
    samples: { dev1: [{ epoch_s: T0 + 200, volts: 12.5, amps: -0.05, temp_c: 25, soc: 0.73 }] },
    rollups: { dev1: [{ hour_s: T0, v_min: 12.4, v_max: 12.6, v_avg: 12.5, a_avg: -0.05, temp_avg: 25, soc_avg: 0.75, n: 60 }] },
    estimator: { dev1: [{ read_at: T0 + 300, anchored: 1, trip_chg_as: 0, trip_dsg_as: 0, gains_chg: null, gains_dsg: null,
      last_ocv_volts: 12.55, last_ocv_temp_c: 25, last_ocv_epoch: T0 + 100, last_ocv_rested_s: 43200,
      state_saved_at: null, reboots: 0, rated_cca: 640 }] },
    alerts: [],
    ...over,
  };
}

const ALL = sel(['vehicles', 'batteries', 'cranks', 'ocv', 'samples', 'rollups', 'estimator', 'alerts']);

/* ------------------------------------------------------------------ synthetic unit cases */

describe('B4.5 synthetic: the format marker', () => {
  it('EXPORT_FORMAT_VERSION is 2 (the backtests read it to tell a B4.5 checkout from main)', () => {
    expect(EXPORT_FORMAT_VERSION).toBe(2);
  });
});

describe('B4.5 synthetic: every figure column carries its qualifier', () => {
  const es = buildExport(ALL, input());

  it.each([
    ['cranks/car.csv', ['r_int_at25_arrhenius_ohm', 'r_int_at25_cdr_ohm', 'cca_from_r_arrhenius', 'cca_from_r_cdr']],
    ['ocv/car.csv', ['implied_soc_pct']],
    ['estimator/car.csv', ['board_count_soc_pct']],
    ['soc_band/car.csv', ['soc_pct']],
  ])('%s: the named figure columns have all six companions, and the companion contract holds', (name, figs) => {
    const t = table(es, name);
    expect(figureColumns(t)).toEqual(expect.arrayContaining(figs));
    checkCompanions(t, name);
  });

  it('companionHead names the six companions in order', () => {
    expect(companionHead('x')).toEqual(['x_tier', 'x_lo', 'x_hi', 'x_terms', 'x_caps', 'x_reason']);
  });

  it('an admitted crank: R25 and the implied CCA are qualified Rough at best (one observation, unverified shunt), never Good or Confirmed', () => {
    const t = table(es, 'cranks/car.csv');
    expect(t.col(0, 'refusal_reason')).toBe('');
    for (const c of ['r_int_at25_cdr_ohm', 'cca_from_r_cdr']) {
      expect(['rough', 'estimated']).toContain(t.col(0, `${c}_tier`));
      expect(t.col(0, `${c}_caps`).split(';')).toEqual(expect.arrayContaining(['single-observation', 'unverified-shunt']));
    }
    expect(t.col(0, 'r_int_at25_cdr_ohm_terms').split(';')).toEqual(expect.arrayContaining(['r-repeat', 'r25-condition']));
    expect(t.col(0, 'cca_from_r_cdr_terms').split(';')).toEqual(expect.arrayContaining(['derate', 'r-repeat', 'r25-condition']));
    // The Arrhenius comparison is capped outside the validated domain (D14: rejected by this battery's data).
    expect(t.col(0, 'r_int_at25_arrhenius_ohm_caps').split(';')).toContain('outside-validated-domain');
    expect(t.col(0, 'r_int_at25_arrhenius_ohm_tier')).toBe('rough');
  });

  it('cca_from_r_arrhenius is the deprecated name of cca_from_r_cdr: the same value and the same qualifier', () => {
    const t = table(es, 'cranks/car.csv');
    expect(t.col(0, 'cca_from_r_arrhenius')).toBe(t.col(0, 'cca_from_r_cdr'));
    for (const s of FIGURE_SUFFIXES) expect(t.col(0, `cca_from_r_arrhenius${s}`)).toBe(t.col(0, `cca_from_r_cdr${s}`));
    expect(text(es, 'README.txt')).toMatch(/cca_from_r_arrhenius is the SAME value[\s\S]*DEPRECATED/);
  });

  it('r_app_ohm is internalResistance and the derived columns use it, not the board r_int (kept raw)', () => {
    const t = table(es, 'cranks/car.csv');
    expect(Number(t.col(0, 'r_app_ohm'))).toBeCloseTo(3.5 / 395, 7);
    expect(t.col(0, 'r_int_ohm_RAW')).toBe('0.0062');
  });
});

describe('E34: a loaded start in the archive\'s crank file (OPEN_WORK E34, Chris 2026-11-11)', () => {
  // 1c8f5733ce4a #2's record (REST_UNCERTAIN, 10.6 A already flowing by the board's r_int), on this file's battery.
  const loaded = (over: Partial<any> = {}) => crank({
    seq: 2, uptimeMs: 3528794, vRest: 12.529508, vMin: 9.426, iPeak: -813, iAtVmin: -810.700012, rInt: 0.003879,
    tempC: 44.31, flags: 0x444e, ...over,
  });
  const ocv = { dev1: [{ epoch_s: T0 + 100, volts: 12.70, temp_c: 25, soc: 0.9, rested_s: 43200 }] };
  const file = (cs: any[]) => table(buildExport(sel(['cranks']), input({ cranks: { dev1: cs }, ocv })), 'cranks/car.csv');

  it('with a rested reading 3 h before it: admitted, loaded_start 1, r_app_ohm the board\'s r_int (dI from the pre-load)', () => {
    const t = file([loaded({ epochS: T0 + 3 * 3600 })]);
    expect([t.col(0, 'refusal_reason'), t.col(0, 'gate_refusal'), t.col(0, 'loaded_start')]).toEqual(['', '', '1']);
    expect(Number(t.col(0, 'r_app_ohm'))).toBeCloseTo(0.003879, 7);
    expect(t.col(0, 'r_int_at25_cdr_ohm')).not.toBe('');
  });

  it('with no rested reading before it: refused "loaded-no-anchor", still a loaded start with its R', () => {
    const t = file([loaded({ epochS: T0 - 3600 })]);
    expect([t.col(0, 'refusal_reason'), t.col(0, 'loaded_start')]).toEqual(['loaded-no-anchor', '1']);
    expect(Number(t.col(0, 'r_app_ohm'))).toBeCloseTo(0.003879, 7);
    expect(t.col(0, 'r_int_at25_cdr_ohm')).toBe('');
  });

  it('30 s after the previous start: a re-crank, refused "rest-uncertain", not a loaded start, R dV / |i_at_vmin|', () => {
    const t = file([crank({ seq: 1, epochS: T0 + 3 * 3600 - 30 }), loaded({ epochS: T0 + 3 * 3600 })]);
    const row = t.all('seq').indexOf('2');
    expect([t.col(row, 'refusal_reason'), t.col(row, 'loaded_start')]).toEqual(['rest-uncertain', '0']);
    expect(Number(t.col(row, 'r_app_ohm'))).toBeCloseTo((12.529508 - 9.426) / 810.700012, 7);
  });
});

describe('B4.5 synthetic: refused cranks export blank derived columns with the reason', () => {
  const derived = ['r_int_at25_arrhenius_ohm', 'r_int_at25_cdr_ohm', 'cca_from_r_arrhenius', 'cca_from_r_cdr'];
  const one = (c: any, over: Partial<ExportInput> = {}) => table(buildExport(sel(['cranks']), input({ cranks: { dev1: [c] }, ...over })), 'cranks/car.csv');

  it('REST_UNCERTAIN: blank, reason rest-uncertain, and the C30 unadmitted columns carry the value', () => {
    const t = one(crank({ flags: CFlag.REST_UNCERTAIN }));
    for (const c of derived) { expect(t.col(0, c)).toBe(''); expect(t.col(0, `${c}_tier`)).toBe('withheld'); expect(t.col(0, `${c}_reason`)).toBe('rest-uncertain'); }
    expect(t.col(0, 'refusal_reason')).toBe('rest-uncertain');
    expect(t.col(0, 'r25_cdr_unadmitted')).not.toBe('');
    expect(t.col(0, 'cca_from_r_cdr_unadmitted')).not.toBe('');
  });

  it('a frozen temperature (log mark): blank R25 with temp-frozen, and NO unadmitted value (no temperature to normalise with)', () => {
    const t = one(crank({ tempFrozen: true }));
    for (const c of derived) expect(t.col(0, c)).toBe('');
    expect(t.col(0, 'refusal_reason')).toBe('temp-frozen');
    expect([t.col(0, 'r25_cdr_unadmitted'), t.col(0, 'cca_from_r_cdr_unadmitted')]).toEqual(['', '']);
  });

  it('a TEMP_FROZEN annotation: dq-temperature with its kind, flagged dq bit 1', () => {
    const t = one(crank(), { annotations: { dev1: [ann({ kind: 'TEMP_FROZEN', from_s: T0 - 10, to_s: T0 + 10 })] } });
    expect([t.col(0, 'refusal_reason'), t.col(0, 'refusal_kinds')]).toEqual(['dq-temperature', 'TEMP_FROZEN']);
    expect(Number(t.col(0, 'dq_flags')) & 1).toBe(1);
    expect(t.col(0, 'r25_cdr_unadmitted')).toBe('');
  });

  it('not a start (current INTO the battery, the 10-18 rail fault): reason not-a-start; the raw r_int is kept and flagged', () => {
    const t = one(crank({ iAtVmin: 1200, iPeak: -0.45, rInt: 0.000711, tempC: 53.69, flags: 95 }));
    for (const c of derived) expect(t.col(0, c)).toBe('');
    expect(t.col(0, 'refusal_reason')).toBe('not-a-start');
    expect(t.col(0, 'r_int_ohm_RAW')).toBe('0.000711');
    expect(t.col(0, 'r_int_raw_excluded').split(';')).toEqual(expect.arrayContaining(['not-a-start', 'current-clipped']));
  });

  it('a GROUND_TEST window: refusal dq-setup, the raw r_int flagged GROUND_TEST, dq bit 256', () => {
    const t = one(crank(), { annotations: { dev1: [ann({ kind: 'GROUND_TEST', from_s: T0 - 100, to_s: T0 + 100 })] } });
    expect(t.col(0, 'refusal_reason')).toBe('dq-setup');
    expect(t.col(0, 'r_int_raw_excluded')).toBe('GROUND_TEST');
    expect(Number(t.col(0, 'dq_flags')) & 256).toBe(256);
    expect(t.col(0, 'r_int_ohm_RAW')).toBe('0.0062');
    // The app's own R and the C30 unadmitted columns are blank where the resistance itself is excluded.
    expect([t.col(0, 'r_app_ohm'), t.col(0, 'r25_cdr_unadmitted'), t.col(0, 'cca_from_r_cdr_unadmitted')]).toEqual(['', '', '']);
  });

  it('an export of chosen cranks (the crank screen) writes no health history or end of life', () => {
    const names = buildExport({ ...sel(['cranks']), crankSeqs: [1] }, input()).map((e) => e.name);
    expect(names).toContain('cranks/car.csv');
    expect(names.some((n) => n.startsWith('health/') || n.startsWith('eol/'))).toBe(false);
  });

  it('a retracted annotation flags nothing (it stays in annotations.csv)', () => {
    const a = ann({ kind: 'GROUND_TEST', from_s: T0 - 100, to_s: T0 + 100, retracted_at: T0 + 5 });
    const es = buildExport(sel(['cranks']), input({ annotations: { dev1: [a] } }));
    const t = table(es, 'cranks/car.csv');
    expect([t.col(0, 'refusal_reason'), t.col(0, 'r_int_raw_excluded'), t.col(0, 'dq_flags')]).toEqual(['', '', '0']);
    expect(table(es, 'annotations.csv').col(0, 'retracted_at')).toBe(String(T0 + 5));
  });

  it('an unattributed crank: no battery, no chemistry, no grade', () => {
    const t = one(crank({ batteryId: null }));
    expect(t.col(0, 'refusal_reason')).toBe('no-battery');
    for (const c of derived) expect(t.col(0, c)).toBe('');
  });
});

describe('B4.5 review round 2: the crank chart (graphs/*.svg) carries the crank file\'s flags (SYNTHETIC)', () => {
  const svgOf = (c: any, over: Partial<ExportInput> = {}) => text(buildExport(sel(['graphs']), input({
    cranks: { dev1: [c] }, waveforms: { dev1: [{ seq: c.seq, points: PTS }] }, ...over,
  })), `graphs/car-crank-${c.seq}.svg`);
  const R = 'Internal resistance (as measured)';
  const CCA = 'Cranking amps (device estimate)';

  it('control: an admitted crank prints the board\'s r_int, its CCA and the temperature, with no warning', () => {
    const svg = svgOf(crank());
    expect([svgValue(svg, R), svgValue(svg, CCA), svgValue(svg, 'Temperature')]).toEqual(['6.200 mΩ', '540 A', '38.0 °C']);
    expect(svg).not.toMatch(/Not a health measurement|Data-quality windows|not printed/);
  });

  it('not a start (#79-84\'s shape): no resistance and no CCA printed, the reasons and the refusal written', () => {
    const svg = svgOf(crank({ iAtVmin: 1200, iPeak: -0.45, rInt: 0.000711, ccaEst: 7665, tempC: 38, flags: 95 }));
    expect([svgValue(svg, R), svgValue(svg, CCA)]).toEqual(['excluded, see below', 'excluded, see below']);
    expect(svg).not.toMatch(/0\.711 mΩ|7665 A/);
    expect(svg).toContain('not printed - not a measurement: not-a-start, current-clipped');
    expect(svg).toContain('Not a health measurement: not-a-start.');
  });

  it('a GROUND_TEST window: the resistance and CCA withheld, the currents flagged, the window named', () => {
    const svg = svgOf(crank(), { annotations: { dev1: [ann({ kind: 'GROUND_TEST', from_s: T0 - 100, to_s: T0 + 100 })] } });
    expect([svgValue(svg, R), svgValue(svg, CCA)]).toEqual(['excluded, see below', 'excluded, see below']);
    expect(svg).not.toContain('6.200 mΩ');
    expect(svgValue(svg, 'Starter current (peak)')).toBe('-420 A (flagged)');
    expect(svg).toContain('Data-quality windows covering this crank: GROUND_TEST (current, charge, crank_r, trend_boundary)');
    expect(svg).toContain('excluded for current');
  });

  it('a TEMP_FROZEN window or the log\'s frozen mark: the temperature is not printed, in the header or the block', () => {
    for (const [c, over] of [
      [crank(), { annotations: { dev1: [ann({ kind: 'TEMP_FROZEN', from_s: T0 - 10, to_s: T0 + 10 })] } }],
      [crank({ tempFrozen: true }), {}],
    ] as [any, Partial<ExportInput>][]) {
      const svg = svgOf(c, over);
      expect(svgValue(svg, 'Temperature')).toBe('excluded, see below');
      expect(svg).not.toContain('38.0 °C');
      expect(svg).toContain('temperature not a measurement');
      expect(svgValue(svg, R)).toBe('6.200 mΩ'); // the resistance itself is not excluded by a temperature window
    }
  });

  it('the board\'s 0 "not computed" CCA is not printed as 0 A, on the chart or in cca_est_device', () => {
    const c = crank({ rInt: 0, ccaEst: 0 });
    const svg = svgOf(c);
    expect([svgValue(svg, R), svgValue(svg, CCA)]).toEqual(['not recorded', 'not computed']);
    const t = table(buildExport(sel(['cranks']), input({ cranks: { dev1: [c] } })), 'cranks/car.csv');
    expect([t.col(0, 'r_int_ohm_RAW'), t.col(0, 'cca_est_device')]).toEqual(['', '']);
    // control: a computed one is kept as recorded
    expect(table(buildExport(sel(['cranks']), input()), 'cranks/car.csv').col(0, 'cca_est_device')).toBe('540');
  });
});

describe('B4.5 review round 2: the unadmitted columns never normalise with a temperature that is not a measurement (SYNTHETIC)', () => {
  const one = (c: any, over: Partial<ExportInput> = {}) => table(buildExport(sel(['cranks']), input({ cranks: { dev1: [c] }, ...over })), 'cranks/car.csv');
  // Six log rows in the ten minutes before the crank at 25 °C: the pre-crank median (TEMP_IMPLAUSIBLE_MIN_ROWS = 5).
  const log25 = { dev1: Array.from({ length: 6 }, (_, i) => ({ epoch_s: T0 - 540 + i * 100, volts: 12.6, amps: -0.05, temp_c: 25, soc: 0.8 })) };

  it('REST_UNCERTAIN at 60 °C beside a 25 °C log: refused rest-uncertain first, and still no unadmitted value', () => {
    const t = one(crank({ flags: CFlag.REST_UNCERTAIN, tempC: 60 }), { samples: log25 });
    expect(t.col(0, 'refusal_reason')).toBe('rest-uncertain');
    expect([t.col(0, 'r25_cdr_unadmitted'), t.col(0, 'cca_from_r_cdr_unadmitted')]).toEqual(['', '']);
  });

  it('control: the same crank at 30 °C (within 15 °C of the log) keeps its unadmitted value', () => {
    const t = one(crank({ flags: CFlag.REST_UNCERTAIN, tempC: 30 }), { samples: log25 });
    expect(t.col(0, 'refusal_reason')).toBe('rest-uncertain');
    expect(t.col(0, 'r25_cdr_unadmitted')).not.toBe('');
  });

  it('a crank with no battery inside a TEMP_FROZEN annotation: no unadmitted value (no refusal ever ran)', () => {
    const t = one(crank({ batteryId: null }), { annotations: { dev1: [ann({ kind: 'TEMP_FROZEN', from_s: T0 - 10, to_s: T0 + 10 })] } });
    expect(t.col(0, 'refusal_reason')).toBe('no-battery');
    expect(t.col(0, 'r25_cdr_unadmitted')).toBe('');
  });

  it('control: a crank with no battery and a measured temperature keeps its unadmitted value', () => {
    expect(one(crank({ batteryId: null })).col(0, 'r25_cdr_unadmitted')).not.toBe('');
  });
});

describe('B4.5 review round 2: the implied percentage\'s rest clock is never longer than the log\'s (SYNTHETIC)', () => {
  // The engine runs (14.2 V) for an hour, stops at T0, and the battery rests 6 h; the board then stores a
  // "12-hour" reading - its quiet clock overcounted, as 7402's 2026-09-26T07:08:14 row did (log: 6.2 h).
  const stopS = T0;
  const at = stopS + 6 * 3600;
  const log = [
    ...Array.from({ length: 60 }, (_, i) => ({ epoch_s: stopS - 3600 + i * 60, volts: 14.2, amps: 20, temp_c: 25, soc: 0.8 })),
    ...Array.from({ length: 361 }, (_, i) => ({ epoch_s: stopS + i * 60, volts: 12.6, amps: -0.03, temp_c: 25, soc: 0.8 })),
  ];
  const ocv = { dev1: [{ epoch_s: at, volts: 12.6, temp_c: 25, soc: 0.8, rested_s: 43200 }] };

  it('with the log: the clock is the 6 h since the stop, so the reading is capped under 12 h', () => {
    const t = table(buildExport(sel(['ocv']), input({ ocv, samples: { dev1: log } })), 'ocv/car.csv');
    expect(t.col(0, 'rested_s')).toBe('43200'); // the record, as stored
    expect(Number(t.col(0, 'rest_clock_s'))).toBe(6 * 3600);
    expect(t.col(0, 'implied_soc_pct_caps').split(';')).toContain('rest-under-12h');
  });

  it('control: without the log, the board\'s rested_s is the clock (no stop to bound it by)', () => {
    const t = table(buildExport(sel(['ocv']), input({ ocv, samples: {} })), 'ocv/car.csv');
    expect(t.col(0, 'rest_clock_s')).toBe('43200');
    expect(t.col(0, 'implied_soc_pct_caps').split(';')).not.toContain('rest-under-12h');
  });
});

describe('B4.5 review round 2: ocv_methods ocv_12h_v_at_25c is blank on a raw row (B1.7 hand-off, SYNTHETIC)', () => {
  it('a clean single-exponential rest: the raw CDR row is published in value_v (space raw), and at_25c stays blank', () => {
    // Ten minutes of engine (14.2 V), then 80 minutes of V = 12.6 - 0.2 exp(-t / 20 min) at 25 °C with no load:
    // the CDR's own assumption, so the raw row answers and qualifyOcvRow publishes it (Rough).
    const t0 = T0 + 10_000;
    const samples = [
      ...Array.from({ length: 10 }, (_, i) => ({ epoch_s: t0 - 600 + i * 60, volts: 14.2, amps: 20, temp_c: 25, soc: 0.8 })),
      ...Array.from({ length: 80 }, (_, i) => ({ epoch_s: t0 + i * 60, volts: 12.6 - 0.2 * Math.exp(-i / 20), amps: -0.03, temp_c: 25, soc: 0.8 })),
    ];
    const m = table(buildExport(sel(['estimator']), input({ samples: { dev1: samples } })), 'ocv_methods/car.csv');
    const raw = m.rows.findIndex((r) => r[m.head.indexOf('method')] === 'cdr-aitken-raw');
    expect(raw).toBeGreaterThanOrEqual(0);
    expect(m.col(raw, 'space')).toBe('raw');
    expect(m.col(raw, 'value_v')).not.toBe('');
    expect(m.col(raw, 'ocv_12h_v_at_25c')).toBe('');
    // control: the 25 °C CDR row keeps the historical column equal to value_v
    const c25 = m.rows.findIndex((r) => r[m.head.indexOf('method')] === 'cdr-aitken-25c');
    expect(m.col(c25, 'ocv_12h_v_at_25c')).toBe(m.col(c25, 'value_v'));
    expect(m.col(c25, 'value_v')).not.toBe('');
  });
});

describe('B4.5 synthetic: the per-crank CSV never prints an excluded r_int as the resistance (B2.2 hand-off)', () => {
  const line = (csv: string, k: string) => csv.split('\n').find((l) => l.startsWith(`# ${k},`));

  it('not a start: # r_int_mohm blank, the value under # r_int_mohm_excluded with the reasons', () => {
    const csv = buildCrankCsv(crank({ iAtVmin: 1200, iPeak: -0.45, rInt: 0.000711, flags: 95 }), [], 'car');
    expect(line(csv, 'r_int_mohm')).toBe('# r_int_mohm,');
    expect(line(csv, 'r_int_mohm_excluded')).toMatch(/^# r_int_mohm_excluded,0\.711,not-a-start;current-clipped/);
  });

  it('a GROUND_TEST annotation flags an otherwise good record, and dq_flags is printed', () => {
    const anns = [ann({ kind: 'GROUND_TEST', from_s: T0 - 100, to_s: T0 + 100 })];
    const csv = buildCrankCsv(crank(), [], 'car', { annotations: anns, deviceId: 'dev1' });
    expect(line(csv, 'r_int_mohm')).toBe('# r_int_mohm,');
    expect(line(csv, 'r_int_mohm_excluded')).toMatch(/,GROUND_TEST /);
    expect(line(csv, 'dq_flags')).toBe('# dq_flags,256');
    expect(rIntExclusions(crank(), anns, 'dev1')).toEqual(['GROUND_TEST']);
  });

  it('a good record keeps # r_int_mohm and has no excluded line', () => {
    const csv = buildCrankCsv(crank(), [], 'car');
    expect(line(csv, 'r_int_mohm')).toBe('# r_int_mohm,6.200');
    expect(line(csv, 'r_int_mohm_excluded')).toBeUndefined();
  });
});

describe('B4.5 synthetic: OCV readings carry their qualified implied percentage', () => {
  it('a 12-hour board reading: a percentage with its band, capped (uncalibrated volts, unresolved beyond-12 h term)', () => {
    const t = table(buildExport(sel(['ocv']), input()), 'ocv/car.csv');
    expect(t.col(0, 'source')).toBe('board-12h');
    expect(t.col(0, 'implied_soc_pct')).not.toBe('');
    expect(t.col(0, 'implied_soc_pct_caps').split(';')).toEqual(expect.arrayContaining(['uncalibrated-volts', 'unresolved-term']));
    expect(Number(t.col(0, 'soc_band_pts_lo'))).toBeGreaterThan(0);
    expect(Number(t.col(0, 'v_abs_unc_mv'))).toBeCloseTo(0.005 * 12.55 * 1000, 0);
    checkCompanions(t, 'ocv');
  });

  it('a 65-minute board result is capped as a prediction', () => {
    const t = table(buildExport(sel(['ocv']), input({ ocv: { dev1: [{ epoch_s: T0, volts: 12.6, temp_c: 25, soc: 0.9, rested_s: 3900 }] } })), 'ocv/car.csv');
    expect(t.col(0, 'source')).toBe('board-65');
    expect(t.col(0, 'implied_soc_pct_caps').split(';')).toContain('board-65-prediction');
    expect(['rough', 'withheld']).toContain(t.col(0, 'implied_soc_pct_tier'));
  });

  it('no implied percentage from a reading whose temperature is not a measurement (refusal), the stored soc kept raw', () => {
    const t = table(buildExport(sel(['ocv']), input({
      annotations: { dev1: [ann({ kind: 'TEMP_FROZEN', from_s: T0, to_s: T0 + 1000 })] },
    })), 'ocv/car.csv');
    expect([t.col(0, 'temp_valid'), t.col(0, 'implied_soc_pct'), t.col(0, 'implied_soc_pct_tier')]).toEqual(['0', '', 'withheld']);
    expect(t.col(0, 'implied_soc_pct_reason')).toMatch(/temperature/);
    expect([t.col(0, 'ocv_temp_band_mv_lo'), t.col(0, 'soc_band_pts_lo')]).toEqual(['', '']);
    expect(t.col(0, 'soc_device_pct')).toBe('80.0');
  });
});

describe('B4.5 synthetic: samples, rollups and estimator rows carry the faults and the bands', () => {
  it('samples: dq_flags, fault, current_implausible and the offset band at the row\'s calibration and temperature', () => {
    const d = input({
      samples: { dev1: [
        { epoch_s: T0 + 200, volts: 12.5, amps: -0.05, temp_c: 25, soc: 0.73 },
        { epoch_s: T0 + 260, volts: 11.48, amps: 1200, temp_c: 41, soc: 0.73 },
      ] },
      annotations: { dev1: [ann({ kind: 'RAIL', from_s: T0 + 260, to_s: T0 + 260 })] },
    });
    const t = table(buildExport(sel(['samples']), d), 'samples/car.csv');
    expect([t.col(0, 'dq_flags'), t.col(0, 'fault'), t.col(0, 'current_implausible'), t.col(0, 'temp_valid')]).toEqual(['0', '', '0', '1']);
    expect([t.col(1, 'dq_flags'), t.col(1, 'fault'), t.col(1, 'current_implausible')]).toEqual(['4', 'RAIL', '1']);
    // dev1 is not in the offset fit and never zeroed: the C10 envelope at 25 °C (bands.ts).
    expect(Number(t.col(0, 'i_offset_unc_ma'))).toBe(Math.round(currentOffsetBandA({ deviceId: 'dev1', zeroed: false }, 25).a * 1000));
  });

  it('samples: an invalid temperature takes the wider band (|dT| = 35)', () => {
    const d = input({ samples: { dev1: [{ epoch_s: T0 + 200, volts: 12.5, amps: -0.05, temp_c: null, soc: null }] } });
    const t = table(buildExport(sel(['samples']), d), 'samples/car.csv');
    expect(t.col(0, 'temp_valid')).toBe('0');
    expect(Number(t.col(0, 'i_offset_unc_ma'))).toBe(Math.round(currentOffsetBandA({ deviceId: 'dev1', zeroed: false }, null).a * 1000));
  });

  it('rollups: the hour is flagged by any annotation overlapping it', () => {
    const d = input({ annotations: { dev1: [ann({ kind: 'BOOT_BURST', from_s: T0 + 3000, to_s: T0 + 3200 })] } });
    expect(table(buildExport(sel(['rollups']), d), 'rollups/car.csv').col(0, 'dq_flags')).toBe('16');
  });

  it('estimator before 0.34: the anchor columns are blank (not reported), never 0 or false; the board count is withheld with the reason', () => {
    const t = table(buildExport(sel(['estimator']), input()), 'estimator/car.csv');
    expect(['anchor_kind', 'anchor_age_max_s', 'current_refused', 'ocv_unanchored', 'itc_counts_per_c'].map((c) => t.col(0, c))).toEqual(['', '', '', '', '']);
    expect(t.col(0, 'board_count_soc_pct')).toBe('');
    expect(t.col(0, 'board_count_soc_pct_reason')).toMatch(/0\.34\.0 or later/);
  });

  it('estimator on 0.34: the anchor byte decoded, the byte-2 bits reported', () => {
    const e = input().estimator.dev1[0];
    const d = input({ estimator: { dev1: [{ ...e, firmware: '0.34.0', anchor_byte: encodeAnchorByte(true, 'rested12h', 6 * 3600), flags: 1 << 6, capacity_ah: 50 }] } });
    const t = table(buildExport(sel(['estimator']), d), 'estimator/car.csv');
    expect([t.col(0, 'anchor_kind'), t.col(0, 'current_refused'), t.col(0, 'ocv_unanchored')]).toEqual(['rested12h', '1', '0']);
    expect(Number(t.col(0, 'anchor_age_max_s'))).toBeGreaterThanOrEqual(6 * 3600);
    checkCompanions(t, 'estimator');
  });

  it('itc_counts_per_c comes from the calibration in force at the read (blank when not reported)', () => {
    const cal = { device_id: 'dev1', read_at: T0, calibrated_at: null, volts_calibrated: 0, zeroed: 1, zero_temp_c: 20,
      shunt_micro_ohm: 100, v_gain_ppm: 0, v_offset_uv: 0, zero_counts: null, crc_proven: null, crc_enforced: null,
      crc_bad: null, reinits: null, itc_counts_per_c: 7.7 };
    const t = table(buildExport(sel(['estimator']), input({ calibration: { dev1: [cal] } })), 'estimator/car.csv');
    expect(t.col(0, 'itc_counts_per_c')).toBe('7.7');
  });
});

/* ------------------------------------------------------------------ B4.5 review fixes (synthetic) */

describe('B4.5 review: charge_now.csv applies the guards the home card applies (SYNTHETIC unit cases)', () => {
  /** A phone count anchored on a reading at T0 + 100 (the default input's stored 12-hour reading). */
  const count = (over: Partial<PhoneCount> = {}): PhoneCount => ({
    ...emptyPhoneCount(), soc: 0.82, anchored: true, anchorKind: 'rested12h', anchorEpochS: T0 + 100, anchorParkedS: 43200,
    anchorTempC: 25, anchorTempValid: true, anchorVoltsCalibrated: false, anchorVolts: 12.55, anchorSoc: 0.82,
    sinceAnchorS: 600, countedS: 600, validS: 600, tMinC: 25, tMaxC: 25, ...over,
  });
  const state = (c: PhoneCount): SocState => ({ ...initialSocState(0.82, 0.5, true), tempValid: true, count: c });
  const charge = (c: PhoneCount, over: Partial<ExportInput> = {}, unverifiedFromS: number | null = null) => table(buildExport(sel(['estimator']), input({
    socState: { dev1: { state: state(c), savedAtS: T0 + 700, unverifiedFromS } }, ...over,
  })), 'charge_now.csv');

  it('a valid rested12h count is published with its qualifier, and the row carries dq_flags (0 here)', () => {
    const t = charge(count());
    expect(t.col(0, 'count_soc_pct')).not.toBe('');
    expect(t.col(0, 'count_soc_pct_tier')).not.toBe('withheld');
    expect([t.col(0, 'dq_flags'), t.col(0, 'gap_unverified_from_iso')]).toEqual(['0', '']);
    checkCompanions(t, 'charge_now.csv');
  });

  it('C5: a count whose gap has not been checked is WITHHELD (GAP_UNCHECKED_REASON), not published', () => {
    const t = charge(count(), {}, T0 + 400);
    expect([t.col(0, 'count_soc_pct'), t.col(0, 'count_soc_pct_tier')]).toEqual(['', 'withheld']);
    expect(t.col(0, 'count_soc_pct_reason')).toBe(GAP_UNCHECKED_REASON);
    expect(t.col(0, 'gap_unverified_from_iso')).toBe(new Date((T0 + 400) * 1000).toISOString());
    checkCompanions(t, 'charge_now.csv');
  });

  it('a seed12h count anchored inside a TEMP_FROZEN window is WITHHELD (fleetCharge re-judges it on every read)', () => {
    const fz = ann({ kind: 'TEMP_FROZEN', from_s: T0, to_s: T0 + 1000 });
    const t = charge(count({ anchorKind: 'seed12h', anchorTempC: 19.625, tMinC: 19.625, tMaxC: 19.625 }), { annotations: { dev1: [fz] } });
    expect([t.col(0, 'count_soc_pct'), t.col(0, 'count_soc_pct_tier')]).toEqual(['', 'withheld']);
    expect(t.col(0, 'count_soc_pct_reason')).toMatch(/no measured temperature/);
    expect(t.col(0, 'count_soc_pct_caps').split(';')).toContain('temperature-invalid');
    // The window the count integrated over carries the freeze's bit.
    expect(Number(t.col(0, 'dq_flags')) & DQ_POLICY.TEMP_FROZEN.bit!).toBe(DQ_POLICY.TEMP_FROZEN.bit);
    checkCompanions(t, 'charge_now.csv');
  });

  it('...and the same seed count outside any freeze is published (the re-judgement is what withheld it)', () => {
    const t = charge(count({ anchorKind: 'seed12h' }));
    expect(t.col(0, 'count_soc_pct')).not.toBe('');
  });

  it('a seed12h count whose temperature was marked invalid when it was saved stays withheld', () => {
    const t = charge(count({ anchorKind: 'seed12h', anchorTempValid: false }));
    expect(t.col(0, 'count_soc_pct')).toBe('');
  });
});

describe('B4.5 review: the SOC gate\'s log anchors are judged on the whole log (SYNTHETIC unit case)', () => {
  // A 13.5 h park ending in a crank whose own v_rest is below the 70 % gate (12.25 V at 25-30 °C). The park's
  // settled reading (12.70 V) would lift the gate - IF its temperature is a measurement. From 1.5 h before the
  // crank the logged temperature sits at exactly 30.00 °C. In the 26 h before the crank that run is 1.5 h with
  // no engine (not frozen); with the drive AFTER the crank it is 2.5 h with an hour of engine: frozen
  // (frozenTemp FROZEN_RUN_MIN_S, FROZEN_ENGINE_MIN_S). No annotation says so (a phone whose detectors have
  // not run). The app (markFrozenAnchors) judges the anchor on both sides and refuses the crank.
  const C = T0 + 20 * 3600;
  function logRows(frozenAfter: boolean): any[] {
    const rows: any[] = [];
    for (let t = C - 14.5 * 3600; t <= C + 3600; t += 60) {
      const driving = t < C - 14 * 3600 || t > C;
      const inRun = t >= C - 1.5 * 3600;
      // Before the run the temperature wanders by a step each minute; after the crank it keeps the run's
      // value (frozen) or wanders again (a working sensor).
      const temp = inRun && (t <= C || frozenAfter) ? 30 : 28 + ((t / 60) % 2) * 0.1;
      rows.push({ epoch_s: t, volts: driving ? 14.2 : 12.7, amps: driving ? 20 : -0.03, temp_c: temp, soc: null });
    }
    return rows;
  }
  const build = (frozenAfter: boolean) => table(buildExport(sel(['cranks']), input({
    cranks: { dev1: [crank({ epochS: C, vRest: 12.25, tempC: 30.5 })] }, ocv: { dev1: [] },
    samples: { dev1: logRows(frozenAfter) }, rollups: { dev1: [] },
  })), 'cranks/car.csv');

  it('control: with a working sensor after the crank, the park\'s reading lifts the gate and the crank is admitted', () => {
    const t = build(false);
    expect(t.col(0, 'refusal_reason')).toBe('');
    expect(t.col(0, 'cca_from_r_cdr')).not.toBe('');
  });

  it('a freeze visible only with the rows after the crank: the anchor is not a measurement, the crank stays below-soc-gate', () => {
    const t = build(true);
    expect(t.col(0, 'refusal_reason')).toBe('below-soc-gate');
    expect([t.col(0, 'r_int_at25_cdr_ohm'), t.col(0, 'cca_from_r_cdr')]).toEqual(['', '']);
  });
});

describe('B4.5 review: the SOC gate\'s stored anchors start at attributionStart, as fleetHealth\'s do (SYNTHETIC)', () => {
  it('a rested reading taken before the previous battery came out does not lift the new battery\'s gate', () => {
    const old = { id: 'b0', vehicle_id: 'v1', chemistry: 0, rated_cca: 640, rated_ah: 50, group_size: null, brand: null,
      installed_at: T0 - 86400 * 60, removed_at: T0 - 3 * 3600, baseline_resistance: null };
    const cur = { id: 'b1', vehicle_id: 'v1', chemistry: 0, rated_cca: 640, rated_ah: 50, group_size: null, brand: null,
      installed_at: null, removed_at: null, baseline_resistance: null };
    const reading = { epoch_s: T0 - 5 * 3600, volts: 12.7, temp_c: 25, soc: 0.95, rested_s: 43200 };
    const one = (batteries: any[]) => table(buildExport(sel(['cranks']), input({
      batteries, cranks: { dev1: [crank({ vRest: 12.25, tempC: 25 })] }, ocv: { dev1: [reading] },
    })), 'cranks/car.csv');
    // Control: the same reading on a vehicle's only battery is its anchor, and the crank is admitted.
    expect(one([{ ...cur, installed_at: null }]).col(0, 'refusal_reason')).toBe('');
    expect(one([old, cur]).col(0, 'refusal_reason')).toBe('below-soc-gate');
  });
});

describe('B4.5 review: the new figure files carry dq_flags (SYNTHETIC)', () => {
  it('soc_band: dq_flags at the read', () => {
    const es = buildExport(ALL, input({ annotations: { dev1: [ann({ kind: 'GROUND_TEST', from_s: T0 + 250, to_s: T0 + 350 })] } }));
    const t = table(es, 'soc_band/car.csv');
    expect(t.head).toContain('dq_flags');
    expect(Number(t.col(0, 'dq_flags')) & 256).toBe(256);
  });

  it('eol: dq_flags covers the span of the battery\'s cranks', () => {
    const cs = [crank({ seq: 1, epochS: T0 }), crank({ seq: 2, epochS: T0 + 86400 })];
    const ic = ann({ kind: 'INSTALL_CHANGE', from_s: T0 - 10, to_s: T0 + 10 });
    const es = buildExport(sel(['cranks']), input({ cranks: { dev1: cs }, annotations: { dev1: [ic] } }));
    const bit = DQ_POLICY.INSTALL_CHANGE.bit!;
    const eol = table(es, 'eol/car.csv');
    expect(Number(eol.col(0, 'dq_flags')) & bit).toBe(bit);
    checkCompanions(eol, 'eol');
  });

  it('health rows exist for admitted cranks and the window union carries a flag from an earlier crank', () => {
    const cs = [crank({ seq: 1, epochS: T0 }), crank({ seq: 2, epochS: T0 + 86400 })];
    // A boundary-only kind on the first crank: flagged, not refused (EARLY_FW_ERA excludes nothing).
    const era = ann({ kind: 'EARLY_FW_ERA', from_s: T0 - 10, to_s: T0 + 10 });
    const es = buildExport(sel(['cranks']), input({ cranks: { dev1: cs }, annotations: { dev1: [era] } }));
    const h = table(es, 'health/car.csv');
    const bit = DQ_POLICY.EARLY_FW_ERA.bit!;
    const second = h.rows.findIndex((r) => r[h.head.indexOf('crank_seq')] === '2');
    expect(second).toBeGreaterThanOrEqual(0);
    expect(Number(h.col(second, 'dq_flags')) & bit).toBe(0);
    expect(Number(h.col(second, 'window_dq_flags')) & bit).toBe(bit);
    checkCompanions(h, 'health');
  });
});

describe('B4.5 review: an OCV reading under an \'ocv\' exclusion quotes no percentage (plan 4.2, SYNTHETIC)', () => {
  it('CLOCK_UNRELIABLE over a 12-hour board reading: implied_soc_pct withheld with the kind, the stored soc kept raw', () => {
    const t = table(buildExport(sel(['ocv']), input({
      annotations: { dev1: [ann({ kind: 'CLOCK_UNRELIABLE', from_s: T0, to_s: T0 + 1000 })] },
    })), 'ocv/car.csv');
    expect([t.col(0, 'implied_soc_pct'), t.col(0, 'implied_soc_pct_tier')]).toEqual(['', 'withheld']);
    expect(t.col(0, 'implied_soc_pct_reason')).toMatch(/excluded for OCV \(CLOCK_UNRELIABLE\)/);
    expect([t.col(0, 'soc_band_pts_lo'), t.col(0, 'soc_band_pts_hi')]).toEqual(['', '']);
    expect(t.col(0, 'soc_device_pct')).toBe('80.0');
    checkCompanions(t, 'ocv');
  });

  it('a GROUND_TEST window (current only) does not withhold it', () => {
    const t = table(buildExport(sel(['ocv']), input({
      annotations: { dev1: [ann({ kind: 'GROUND_TEST', from_s: T0, to_s: T0 + 1000 })] },
    })), 'ocv/car.csv');
    expect(t.col(0, 'implied_soc_pct')).not.toBe('');
  });
});

describe('B4.5 review: a withheld figure with no number says the method\'s own refusal, not "no value"', () => {
  it('figureCells: qualify\'s generic reason yields to the caller\'s; a real qualifier reason is kept', () => {
    const none = { ...qualify('charge_pct', null, [], []) };
    expect(none.reason).toBe('no value');
    expect(figureCells(none, String, 'not-slowing').companions[5]).toBe('not-slowing');
    expect(figureCells(none, String).companions[5]).toBe('no value');
    const wide = { ...none, reason: 'wider than the Rough bar' };
    expect(figureCells(wide, String, 'not-slowing').companions[5]).toBe('wider than the Rough bar');
  });
});

describe('B4.5 synthetic: annotations.csv and qualifiers/README.txt', () => {
  const anns = [
    ann({ kind: 'CLOCK_SHIFTED', from_s: T0, to_s: T0 + 50, params: { offset_s: 261 }, note: 'a "quoted", comma note' }),
    ann({ kind: 'TEMP_FROZEN', from_s: T0 + 100, to_s: null, source: 'detector', detector: 'detectFrozen', detector_version: 0 }),
    ann({ kind: 'GROUND_TEST', from_s: T0 - 50, to_s: T0 + 500, retracted_at: T0 + 9 }),
  ];
  const es = buildExport(sel(['vehicles']), input({ annotations: { dev1: anns } }));

  it('parses back into exactly the rows it was written from (params as JSON, open intervals blank)', () => {
    const t = table(es, 'annotations.csv');
    expect(t.head).toEqual([...ANNOTATION_COLUMNS]);
    const back = t.rows.map((r) => {
      const g = (c: string) => r[t.head.indexOf(c)];
      const n = (c: string) => (g(c) === '' ? null : Number(g(c)));
      return {
        id: g('id'), device_id: g('device_id'), kind: g('kind'), from_s: Number(g('from_s')), to_s: n('to_s'),
        source: g('source'), detector: g('detector') || null, detector_version: n('detector_version'),
        params: g('params_json') ? JSON.parse(g('params_json')) : null, note: g('note') || null,
        retracted_at: n('retracted_at'), created_at: Number(g('created_at')), updated_at: Number(g('updated_at')),
      };
    });
    expect(back).toEqual(anns);
    expect(t.all('bit')).toEqual(anns.map((a) => String(DQ_POLICY[a.kind].bit)));
  });

  it('is written whatever is selected (it is the provenance of every dq column)', () => {
    expect(es.map((e) => e.name)).toContain('annotations.csv');
  });

  it('qualifiers/README.txt explains every tier and cap and lists every provenance id', () => {
    const r = text(es, 'qualifiers/README.txt');
    for (const t of TIER_ORDER) expect(r).toContain(`  ${t}`);
    for (const c of CAPS) expect(r).toContain(`  ${c}`);
    for (const id of PROVENANCE_IDS) expect(r).toMatch(new RegExp(`^  ${id.replace(/[-]/g, '\\-')}$`, 'm'));
  });

  // B4.8 review round 4: the combination sentence follows qualifier.ts. A quantity on LINEAR_FALLBACK
  // is built as a linear sum, so the README must name it on the linear-fallback line (and the line
  // must not exist when the list is empty), or the archive misdescribes how its band was built.
  it('the README names every LINEAR_FALLBACK quantity on its linear-fallback line (generated, never stale)', () => {
    const r = text(es, 'qualifiers/README.txt');
    const line = r.split('\n').find((l) => l.startsWith('Linear fallback'));
    if (!LINEAR_FALLBACK.length) { expect(line).toBeUndefined(); return; }
    expect(line).toBeDefined();
    for (const qn of LINEAR_FALLBACK) expect(line).toContain(qn);
    expect(r).toMatch(/every term and group adds linearly per side; no root-sum-square across groups/);
  });

  it('a LINEAR_FALLBACK quantity really is combined linearly (the README line describes qualify(), not a wish)', () => {
    expect(LINEAR_FALLBACK).toContain('health_pct');
    const terms: Term[] = [
      { id: PROVENANCE_IDS[0], label: 'a', kind: 'bound', lo: 3, hi: 3, resolved: true },
      { id: PROVENANCE_IDS[1], label: 'b', kind: 'bound', lo: 4, hi: 4, resolved: true },
    ];
    const lin = qualify('health_pct', 60, terms);
    expect(lin.hi! - 60).toBeCloseTo(7, 9);
    expect(lin.hi! - 60).toBeCloseTo(combine(terms, true).hi, 9);
    expect(combine(terms, false).hi).toBeCloseTo(5, 9);
  });

  it('the README names every provenance id used in any _terms cell of the archive', () => {
    const full = buildExport(ALL, input());
    const used = new Set<string>();
    for (const e of full.filter((x) => x.name.endsWith('.csv'))) {
      const t = table(full, e.name);
      for (const c of t.head.filter((h) => h.endsWith('_terms'))) for (const v of t.all(c)) for (const id of v.split(';').filter(Boolean)) used.add(id);
    }
    expect(used.size).toBeGreaterThan(5);
    const line = text(full, 'qualifiers/README.txt').split('\n').find((l) => l.startsWith('Provenance ids used in this archive:'))!;
    for (const id of used) expect(line).toContain(id);
  });
});

describe('B4.5 synthetic: the README', () => {
  it('lists the ground test as a separate measurement setup when the annotation exists', () => {
    const r = text(buildExport(sel(['vehicles']), input({ annotations: { dev1: [ann({ kind: 'GROUND_TEST', from_s: T0, to_s: T0 + 10 })] } })), 'README.txt');
    expect(r).toMatch(/GROUND TEST - device dev1/);
    expect(r).toMatch(/SEPARATE MEASUREMENT SETUP/);
    expect(r).toMatch(/dq_flags bit 256/);
  });

  it('gives the offset band at the logged temperatures and this board\'s calibration (B3.4 hand-off)', () => {
    const r = text(buildExport(sel(['vehicles']), input({ samples: { dev1: [
      { epoch_s: T0, volts: 12.6, amps: 0, temp_c: 20, soc: null }, { epoch_s: T0 + 60, volts: 12.6, amps: 0, temp_c: 45, soc: null },
    ] } })), 'README.txt');
    expect(r).toMatch(/logged as measurements \(20\.0 to 45\.0 C\)/);
    expect(r).toContain(`${Math.round(currentOffsetBandA({ deviceId: 'dev1', zeroed: false }, 45).a * 1000)} mA at 45.0 C`);
  });

  it('a zeroed board with no itc carries the drift caveat (zeroDriftCaveat wherever currentCaveat appears)', () => {
    const cal = { device_id: 'dev1', read_at: T0, calibrated_at: null, volts_calibrated: 0, zeroed: 1, zero_temp_c: 20,
      shunt_micro_ohm: 100, v_gain_ppm: 0, v_offset_uv: 0, zero_counts: null, crc_proven: null, crc_enforced: null, crc_bad: null, reinits: null };
    const r = text(buildExport(sel(['vehicles']), input({
      devices: [{ device_id: 'dev1', vehicle_id: 'v1', firmware: '0.31.2', transport: 'ble', zeroed: 1 }],
      calibration: { dev1: [cal] },
    })), 'README.txt');
    expect(r).not.toContain('never been zeroed');
    expect(r).toMatch(/CURRENT ZEROED - device dev1:[\s\S]*Zeroed at 20 °C; the current channel drifts about \d+ mA per °C/);
  });
});

/* ------------------------------------------------------------------ B4.5 review round 3 (synthetic) */

describe('B4.5 review round 3: estimator integrals are flagged over the span they integrate (SYNTHETIC unit cases)', () => {
  const base = input().estimator.dev1[0];
  const est = (over: Partial<typeof base>) => ({ ...base, ...over });
  const GT = (from: number, to: number) => ann({ kind: 'GROUND_TEST', from_s: from, to_s: to });
  const build = (rows: any[], anns: DqAnnotation[] = [], s: ExportSelection = sel(['estimator'])) =>
    table(buildExport(s, input({ estimator: { dev1: rows }, annotations: { dev1: anns } })), 'estimator/car.csv');
  const isoOf = (t: number) => new Date(t * 1000).toISOString();

  it('a CLOSED park read after a ground test it ran through carries bit 256 (the read instant alone does not)', () => {
    const rows = [
      est({ read_at: T0 + 100, park_seconds: 0, park_as: 0, park_open: 0 }),
      est({ read_at: T0 + 100_000, park_seconds: 50_000, park_as: -9000, park_rest_as: -8000, park_rest_seconds: 45_000, park_open: 0 }),
    ];
    const t = build(rows, [GT(T0 + 20_000, T0 + 30_000)]);
    // The span starts at the read showing no park (T0 + 100): never later than the true start.
    expect(t.col(1, 'park_span_from_iso')).toBe(isoOf(T0 + 100));
    expect(Number(t.col(1, 'park_dq_flags')) & 256).toBe(256);
    expect(Number(t.col(1, 'dq_flags')) & 256).toBe(256);
    // Before round 3 dq_flags was the read instant's: 0 here.
    expect(dqFlagsFor([GT(T0 + 20_000, T0 + 30_000)], 'dev1', T0 + 100_000)).toBe(0);
  });

  it('an OPEN park spans exactly park_seconds before the read', () => {
    const r = est({ read_at: T0 + 100_000, park_seconds: 50_000, park_as: -9000, park_open: 1 });
    const before = build([r], [GT(T0 + 20_000, T0 + 30_000)]);
    expect(before.col(0, 'park_span_from_iso')).toBe(isoOf(T0 + 50_000));
    expect(before.col(0, 'park_dq_flags')).toBe('0');
    const inside = build([r], [GT(T0 + 60_000, T0 + 61_000)]);
    expect(Number(inside.col(0, 'park_dq_flags')) & 256).toBe(256);
  });

  it('a closed park walks back over reads of the same frozen park to the open read that dates it', () => {
    const rows = [
      est({ read_at: T0 + 10_000, park_seconds: 4000, park_open: 1 }),
      est({ read_at: T0 + 20_000, park_seconds: 9000, park_open: 0 }),
      est({ read_at: T0 + 30_000, park_seconds: 9000, park_open: 0 }),
    ];
    const t = build(rows);
    expect(t.all('park_span_from_iso')).toEqual([isoOf(T0 + 6000), isoOf(T0 + 6000), isoOf(T0 + 6000)]);
  });

  it('a closed park with no earlier read is unbounded (every earlier window flags it); no park report is blank', () => {
    const t = build([est({ read_at: T0 + 100_000, park_seconds: 500, park_open: 0 })], [GT(T0 - 50_000, T0 - 40_000)]);
    expect(t.col(0, 'park_span_from_iso')).toBe('unbounded');
    expect(Number(t.col(0, 'park_dq_flags')) & 256).toBe(256);
    const pre = build([est({ read_at: T0 + 100_000 })]);
    expect([pre.col(0, 'park_dq_flags'), pre.col(0, 'park_span_from_iso')]).toEqual(['', '']);
  });

  it('trip: a fall in either sum is a reset after the read before it - unless the board rebooted across it (NVS restore)', () => {
    const a = est({ read_at: T0 + 1000, trip_chg_as: 500, trip_dsg_as: -100, reboots: 3 });
    const reset = build([a, est({ read_at: T0 + 9000, trip_chg_as: 10, trip_dsg_as: -2, reboots: 3 })]);
    expect(reset.col(1, 'trip_span_from_iso')).toBe(isoOf(T0 + 1000));
    // Across a reboot the fall may be SocStore restoring an older value: the walk goes on (here, to unbounded).
    const reboot = build([a, est({ read_at: T0 + 9000, trip_chg_as: 10, trip_dsg_as: -2, reboots: 4 })]);
    expect(reboot.col(1, 'trip_span_from_iso')).toBe('unbounded');
    // A read with both sums at zero bounds the next trip.
    const zero = build([est({ read_at: T0 + 1000, trip_chg_as: 0, trip_dsg_as: 0 }), est({ read_at: T0 + 9000, trip_chg_as: 50, trip_dsg_as: -1 })]);
    expect(zero.col(1, 'trip_span_from_iso')).toBe(isoOf(T0 + 1000));
  });

  it('the board count spans from its anchor (last_ocv_epoch); a window between the anchor and the read flags it', () => {
    const t = build([est({ read_at: T0 + 100_000, last_ocv_epoch: T0 + 100 })], [GT(T0 + 5000, T0 + 6000)]);
    expect(t.col(0, 'count_span_from_iso')).toBe(isoOf(T0 + 100));
    expect(Number(t.col(0, 'count_dq_flags')) & 256).toBe(256);
    expect(Number(t.col(0, 'dq_flags')) & 256).toBe(256);
  });

  it('a date range does not cut the walk back short', () => {
    const rows = [
      est({ read_at: T0 + 100, park_seconds: 0, park_open: 0 }),
      est({ read_at: T0 + 100_000, park_seconds: 50_000, park_open: 0 }),
    ];
    const t = build(rows, [GT(T0 + 20_000, T0 + 30_000)], { ...sel(['estimator']), from: T0 + 50_000 });
    expect(t.rows.length).toBe(1);
    expect([t.col(0, 'park_span_from_iso'), Number(t.col(0, 'dq_flags')) & 256]).toEqual([isoOf(T0 + 100), 256]);
  });
});

describe('B4.5 review round 3: the remaining notes (SYNTHETIC unit cases)', () => {
  it('locations: the joined sample\'s dq_flags and current verdict; blank where nothing was joined', () => {
    const t = table(buildExport(sel(['locations']), input({
      samples: { dev1: [
        { epoch_s: T0 + 200, volts: 12.5, amps: -0.05, temp_c: 25, soc: 0.73 },
        { epoch_s: T0 + 260, volts: 11.48, amps: 1200, temp_c: 41, soc: 0.73 },
      ] },
      locations: { dev1: [
        { epoch_s: T0 + 201, lat: 33, lng: -97, accuracy_m: 5, speed_mps: 0, altitude_m: 200 },
        { epoch_s: T0 + 262, lat: 33, lng: -97, accuracy_m: 5, speed_mps: 0, altitude_m: 200 },
        { epoch_s: T0 + 5000, lat: 33, lng: -97, accuracy_m: 5, speed_mps: 0, altitude_m: 200 },
      ] },
      annotations: { dev1: [ann({ kind: 'RAIL', from_s: T0 + 260, to_s: T0 + 260 })] },
    } as Partial<ExportInput>)), 'locations/car.csv');
    expect([t.col(0, 'dq_flags'), t.col(0, 'current_implausible')]).toEqual(['0', '0']);
    expect([t.col(1, 'amps'), t.col(1, 'dq_flags'), t.col(1, 'current_implausible')]).toEqual(['1200', '4', '1']);
    expect([t.col(2, 'amps'), t.col(2, 'dq_flags'), t.col(2, 'current_implausible')]).toEqual(['', '', '']);
  });

  it('ocv: a window excluded for OCV over part of the rest (not its end) withholds the percentage; one before the rest does not', () => {
    const r = { epoch_s: T0 + 50_000, volts: 12.55, temp_c: 25, soc: 0.8, rested_s: 43200 };
    const inRest = table(buildExport(sel(['ocv']), input({ ocv: { dev1: [r] },
      annotations: { dev1: [ann({ kind: 'MULTISTREAM_WINDOW', from_s: T0 + 20_000, to_s: T0 + 21_000 })] } })), 'ocv/car.csv');
    expect([inRest.col(0, 'implied_soc_pct'), inRest.col(0, 'implied_soc_pct_tier')]).toEqual(['', 'withheld']);
    expect(inRest.col(0, 'implied_soc_pct_reason')).toBe('the rest behind the reading overlaps a window excluded for OCV (MULTISTREAM_WINDOW)');
    const beforeRest = table(buildExport(sel(['ocv']), input({ ocv: { dev1: [r] },
      annotations: { dev1: [ann({ kind: 'MULTISTREAM_WINDOW', from_s: T0, to_s: T0 + 1000 })] } })), 'ocv/car.csv');
    expect(beforeRest.col(0, 'implied_soc_pct')).not.toBe('');
  });

  it('README: the scoring columns are named as not published; the segment values and the span columns are explained', () => {
    const rd = text(buildExport(ALL, input()), 'README.txt');
    expect(rd).toMatch(/method_answer_v, method_error_mv,\s+error_vs_25c_truth_mv and old_truth_error_mv/);
    expect(rd).toContain('ota-ambiguity');
    expect(rd).toContain('park_dq_flags trip_dq_flags count_dq_flags');
  });
});

/* ------------------------------------------------------------------ fixtures -> ExportInput */

/** A fixture as a phone holds it: board clock, the logged temperature (stuck or not), the app's seeded annotations. */
function fixtureInput(fx: Fixture, opts: { withAnnotations?: boolean; sampleWindow?: [number, number] } = {}): ExportInput {
  const dev = fx.header.device;
  const anns = opts.withAnnotations === false ? [] : [
    ...KNOWN_ANNOTATIONS.filter((a) => a.device_id === dev).map((a) => knownAnnotationRow(a, 0)),
    ...KNOWN_CONTINUATIONS.filter((a) => a.device_id === dev).map((a) => knownContinuationRow(a, 0)),
  ];
  const [lo, hi] = opts.sampleWindow ?? [-Infinity, Infinity];
  return {
    generatedAt: new Date('2026-10-21T00:00:00Z'), appVersion: 'B4.5 test',
    vehicles: [{ id: 'v', name: 'car', make: null, model: null, year: null, vin: null, plate: null }],
    batteries: [{ id: fx.header.battery.id, vehicle_id: 'v', chemistry: fx.header.battery.chemistry, rated_cca: fx.header.battery.rated_cca,
      rated_ah: fx.header.battery.rated_ah, group_size: null, brand: null, installed_at: fx.header.battery.installed_at, baseline_resistance: null }],
    devices: [{ device_id: dev, vehicle_id: 'v', firmware: null, transport: 'ble', zeroed: 0 }],
    // tempFrozen: lib/tempHealth.markFrozenTemps' mark, which the fixture's ctx records (B2.2: it equals the app's judgement).
    cranks: { [dev]: fx.cranks.map(({ ctx, row: _row, ...c }) => ({ ...c, tempFrozen: ctx.tempFrozen })) },
    waveforms: {}, rollups: {}, alerts: [],
    samples: { [dev]: fx.samples.filter((s) => s.volts != null && s.board_epoch_s >= lo && s.board_epoch_s <= hi)
      .map((s) => ({ epoch_s: s.board_epoch_s, volts: s.volts as number, amps: s.amps ?? 0, temp_c: s.temp_raw, soc: s.soc })) },
    ocv: { [dev]: fx.ocvReadings.map((r) => ({ epoch_s: r.epoch_s, volts: r.volts, temp_c: r.temp_c, soc: r.soc, rested_s: r.rested_s, soc_method: r.soc_method })) },
    estimator: { [dev]: fx.estimator.map(({ last_ocv_epoch_true_s: _a, state_saved_at_true_s: _b, last_ocv_temp_frozen: _c, ...r }) => r) },
    calibration: { [dev]: fx.calibration.map((c) => ({
      device_id: dev, read_at: c.read_at, calibrated_at: c.calibrated_at, volts_calibrated: c.volts_calibrated == null ? null : c.volts_calibrated ? 1 : 0,
      zeroed: c.zeroed ? 1 : 0, zero_temp_c: c.zero_temp_c, shunt_micro_ohm: c.shunt_micro_ohm, v_gain_ppm: c.v_gain_ppm, v_offset_uv: c.v_offset_uv,
      zero_counts: c.zero_counts, crc_proven: c.crc_proven == null ? null : c.crc_proven ? 1 : 0, crc_enforced: c.crc_enforced == null ? null : c.crc_enforced ? 1 : 0,
      crc_bad: c.crc_bad, reinits: c.reinits,
    })) },
    annotations: { [dev]: anns },
  };
}

/* ------------------------------------------------------------------ universality (synthetic) */

describe('B4.5 universality (SYNTHETIC, MODEL-CONDITIONAL: B2.3 generator; construction, not evidence - C13)', () => {
  const SPECS = [
    { cca: 300, ah: 35, chem: Chemistry.Flooded, tag: 'ocv-table-flooded' },
    { cca: 640, ah: 50, chem: Chemistry.EFB, tag: 'ocv-table-efb' },
    { cca: 1000, ah: 100, chem: Chemistry.AGM, tag: 'ocv-table-agm' },
  ];
  const built = SPECS.map((sp, i) => {
    const sc = makeScenario({
      battery: makeBattery({ cca: sp.cca, ah: sp.ah, chem: sp.chem, seed: 4500 + i, derateTrue: 0.42, sohTrue: 0.8, curveVariant: 'cdr' }),
      vehicle: 'camry', climate: OCTOBER_NORTH_TEXAS, days: 5, drivesPerDay: 2, seed: 4600 + i,
    });
    const fx = asFixture(sc.fixture);
    const d = fixtureInput(fx, { withAnnotations: false });
    // The generator writes no stored readings: one 12-hour reading per scenario, taken from the log's
    // quietest row, so the ocv file is built (the chemistry term is what is checked, not the value).
    const dev = fx.header.device;
    const quiet = d.samples[dev].filter((r) => Math.abs(r.amps) < 0.5 && r.volts < 13).slice(-1)[0];
    d.ocv[dev] = [{ epoch_s: quiet.epoch_s, volts: quiet.volts, temp_c: quiet.temp_c, soc: null, rested_s: 43200 }];
    const es = buildExport(sel(['cranks', 'ocv', 'samples']), d);
    return { sp, fx, es };
  });

  it.each(SPECS.map((s, i) => [`${s.cca} CCA / ${s.ah} Ah / chem ${s.chem}`, i]))('%s: every file keeps the companion contract', (_n, i) => {
    const { es } = built[i as number];
    for (const e of es.filter((x) => x.name.endsWith('.csv') && !x.name.startsWith('samples/') && x.name !== 'annotations.csv')) checkCompanions(table(es, e.name), e.name);
  });

  it('a crank\'s CCA band is the same FRACTION of its value at every rating (the derate range scales with 1/R25)', () => {
    const fr = built.map(({ es }) => {
      const t = table(es, 'cranks/car.csv');
      const i = t.rows.findIndex((_, k) => t.col(k, 'cca_from_r_cdr') !== '');
      expect(i).toBeGreaterThanOrEqual(0);
      const v = Number(t.col(i, 'cca_from_r_cdr'));
      return (Number(t.col(i, 'cca_from_r_cdr_hi')) - v) / v;
    });
    for (const f of fr) expect(f).toBeCloseTo(fr[0], 1);
  });

  it('no synthetic battery gets a Good or Confirmed crank figure, and every one outside the validated box is capped there', () => {
    for (const { es } of built) {
      const t = table(es, 'cranks/car.csv');
      for (const c of ['r_int_at25_cdr_ohm', 'cca_from_r_cdr']) {
        for (const tier of t.all(`${c}_tier`)) expect(['estimated', 'rough', 'withheld']).toContain(tier);
        t.rows.forEach((_, k) => { if (t.col(k, c) !== '') expect(t.col(k, `${c}_caps`).split(';')).toContain('outside-validated-domain'); });
      }
    }
  });

  it('the implied percentage carries the battery\'s own chemistry table term', () => {
    for (const { sp, es } of built) {
      const t = table(es, 'ocv/car.csv');
      const terms = t.all('implied_soc_pct_terms').filter(Boolean);
      expect(terms.length).toBeGreaterThan(0);
      for (const v of terms) expect(v.split(';')).toContain(sp.tag);
    }
  });
});

/* ------------------------------------------------------------------ real data */

describe('B4.5 real data, 733a (IN-SAMPLE REGRESSION PINS on the committed fixture)', () => {
  const fx = loadFixture('441d644f733a_20260929_20261020');
  const dev = fx.header.device;
  const es = buildExport(sel(['cranks', 'ocv', 'samples']), fixtureInput(fx));
  const cr = table(es, 'cranks/car.csv');
  const bySeq = (s: number) => cr.rows.findIndex((r) => r[cr.head.indexOf('seq')] === String(s));
  const derived = ['r_int_at25_arrhenius_ohm', 'r_int_at25_cdr_ohm', 'cca_from_r_arrhenius', 'cca_from_r_cdr'];

  it('#79-84 (the 10-18 front-end fault): blank R and CCA with reason not-a-start; the raw r_int kept and flagged GROUND_TEST', () => {
    for (const s of [79, 80, 81, 82, 83, 84]) {
      const i = bySeq(s);
      expect(derived.map((c) => cr.col(i, c))).toEqual(['', '', '', '']);
      expect(cr.col(i, 'refusal_reason')).toBe('not-a-start');
      expect(cr.col(i, 'r_int_raw_excluded').split(';')).toEqual(expect.arrayContaining(['not-a-start', 'GROUND_TEST']));
      expect(Number(cr.col(i, 'dq_flags')) & 256).toBe(256);
      expect([cr.col(i, 'r25_cdr_unadmitted'), cr.col(i, 'cca_from_r_cdr_unadmitted')]).toEqual(['', '']);
    }
  });

  it('the frozen cranks #85-95: blank R25, refused on the frozen temperature (dq-temperature TEMP_FROZEN), no unadmitted value', () => {
    for (let s = 85; s <= 95; s++) {
      const i = bySeq(s);
      expect(derived.map((c) => cr.col(i, c))).toEqual(['', '', '', '']);
      expect([cr.col(i, 'refusal_reason'), cr.col(i, 'refusal_kinds')]).toEqual(['dq-temperature', 'TEMP_FROZEN']);
      expect(cr.col(i, 'r25_cdr_unadmitted')).toBe('');
    }
  });

  it('...and with the annotation store empty, the log mark alone refuses them as temp-frozen (the plan\'s reason)', () => {
    const bare = table(buildExport(sel(['cranks']), fixtureInput(fx, { withAnnotations: false })), 'cranks/car.csv');
    for (let s = 85; s <= 95; s++) {
      const i = bare.rows.findIndex((r) => r[bare.head.indexOf('seq')] === String(s));
      expect([s, bare.col(i, 'refusal_reason'), bare.col(i, 'r_int_at25_cdr_ohm')]).toEqual([s, 'temp-frozen', '']);
    }
  });

  it('the admitted set is B3.3\'s: 67 of 95 (in-sample regression pin), every one Rough on R25 and CCA', () => {
    const admitted = cr.rows.filter((_, i) => cr.col(i, 'refusal_reason') === '');
    expect(admitted.length).toBe(67);
    for (let i = 0; i < cr.rows.length; i++) {
      if (cr.col(i, 'refusal_reason') !== '') continue;
      expect([cr.col(i, 'r_int_at25_cdr_ohm_tier'), cr.col(i, 'cca_from_r_cdr_tier')]).toEqual(['rough', 'rough']);
    }
    expect(cr.col(bySeq(71), 'refusal_reason')).toBe('below-soc-gate');
  });

  it('every crank file row keeps the companion contract', () => {
    checkCompanions(cr, 'cranks/car.csv');
  });

  it('the 10-18 fault windows are populated in samples.csv: ground test, rail rows, boot burst, the freeze', () => {
    const sm = table(es, 'samples/car.csv');
    const at = (iso: string) => sm.rows.findIndex((r) => r[0] === iso);
    const flags = (iso: string) => Number(sm.col(at(iso), 'dq_flags'));
    // The two +1200 A rows (board 10-18 02:52:23 and 02:52:42): RAIL, BOOT_BURST, GROUND_TEST; the current refused.
    for (const t of ['2026-10-18T02:52:23.000Z', '2026-10-18T02:52:42.000Z']) {
      expect(at(t)).toBeGreaterThanOrEqual(0);
      expect(flags(t) & (4 | 16 | 256)).toBe(4 | 16 | 256);
      expect(sm.col(at(t), 'current_implausible')).toBe('1');
      expect(sm.col(at(t), 'fault').split(';')).toEqual(expect.arrayContaining(['BOOT_BURST', 'GROUND_TEST', 'RAIL']));
    }
    const ground = sm.rows.filter((r) => (Number(r[sm.head.indexOf('dq_flags')]) & 256) !== 0);
    const frozen = sm.rows.filter((r) => (Number(r[sm.head.indexOf('dq_flags')]) & 1) !== 0);
    expect(ground.length).toBeGreaterThan(1000);
    expect(frozen.length).toBeGreaterThan(10_000);
    for (const r of frozen) expect(r[sm.head.indexOf('temp_valid')]).toBe('0');
    // Every row inside the seeded GROUND_TEST window carries the bit, and none outside it.
    const g = KNOWN_ANNOTATIONS.find((a) => a.device_id === dev && a.kind === 'GROUND_TEST')!;
    for (const r of sm.rows) {
      const t = Date.parse(r[0]) / 1000;
      expect([r[0], (Number(r[sm.head.indexOf('dq_flags')]) & 256) !== 0]).toEqual([r[0], t >= g.from_s && t <= g.to_s!]);
    }
  });

  it('the unzeroed board: every sample carries a positive offset band, wider at an invalid temperature', () => {
    const sm = table(buildExport(sel(['samples']), fixtureInput(fx, { sampleWindow: [1792300000, 1792323000] })), 'samples/car.csv');
    const valid = sm.rows.filter((r) => r[sm.head.indexOf('temp_valid')] === '1').map((r) => Number(r[sm.head.indexOf('i_offset_unc_ma')]));
    const invalid = sm.rows.filter((r) => r[sm.head.indexOf('temp_valid')] === '0').map((r) => Number(r[sm.head.indexOf('i_offset_unc_ma')]));
    expect(valid.length).toBeGreaterThan(0);
    expect(invalid.length).toBeGreaterThan(0);
    expect(Math.min(...invalid)).toBeGreaterThanOrEqual(Math.max(...valid));
    expect(Math.min(...valid)).toBeGreaterThan(300);
  });

  it('the stored OCV readings: no implied percentage from the frozen 19.625 °C rows; nothing above Rough', () => {
    const o = table(es, 'ocv/car.csv');
    o.rows.forEach((_, i) => {
      expect(['rough', 'withheld']).toContain(o.col(i, 'implied_soc_pct_tier'));
      if (o.col(i, 'temp_C') === '19.625') expect([o.col(i, 'temp_valid'), o.col(i, 'implied_soc_pct')]).toEqual(['0', '']);
    });
    checkCompanions(o, 'ocv');
  });

  it('the stored OCV readings, pinned (B4.5 review round 2): 5 Rough board-12h readings, the first 85.0 % (63.7-94.2); every 65-minute result withheld', () => {
    const o = table(es, 'ocv/car.csv');
    const idx = (src: string) => o.rows.map((_, i) => i).filter((i) => o.col(i, 'source') === src);
    const rough12 = idx('board-12h').filter((i) => o.col(i, 'implied_soc_pct_tier') === 'rough');
    expect(rough12.length).toBe(5);
    const f = rough12[0];
    expect([o.col(f, 'epoch_iso'), o.col(f, 'implied_soc_pct'), o.col(f, 'implied_soc_pct_lo'), o.col(f, 'implied_soc_pct_hi')])
      .toEqual(['2026-10-03T16:15:22.000Z', '85.0', '63.7', '94.2']);
    // The sixth board-12h row is the frozen 10-19 one (withheld above); the log bounds none of the clocks.
    expect(idx('board-12h').length).toBe(6);
    for (const i of idx('board-12h')) expect(o.col(i, 'rest_clock_s')).toBe('43200');
    const b65 = idx('board-65');
    expect(b65.length).toBe(6);
    for (const i of b65) expect([o.col(i, 'implied_soc_pct'), o.col(i, 'implied_soc_pct_tier')]).toEqual(['', 'withheld']);
  });

  it('the crank charts (B4.5 review round 2): #79 and #85 print no resistance, CCA or temperature, and name why', () => {
    // The points are a PLACEHOLDER trace (the fixture holds no waveforms; bb-read shows #79-84 have them in
    // the cloud): the value block is read from the real crank records, which is what is pinned here.
    const g = buildExport({ ...sel(['graphs']), crankSeqs: [79, 85] }, { ...fixtureInput(fx),
      waveforms: { [dev]: [79, 85].map((seq) => ({ seq, points: PTS })) } });
    for (const seq of [79, 85]) {
      const svg = text(g, `graphs/car-crank-${seq}.svg`);
      for (const label of ['Internal resistance (as measured)', 'Cranking amps (device estimate)', 'Temperature']) {
        expect([seq, label, svgValue(svg, label)]).toEqual([seq, label, 'excluded, see below']);
      }
      expect(svg).not.toMatch(/mΩ|°C<\/text>/);
      expect(svg).toContain('GROUND_TEST');
      expect(svg).toContain('excluded for current');
    }
    expect(text(g, 'graphs/car-crank-79.svg')).toContain('not a measurement: not-a-start, current-clipped, GROUND_TEST');
    expect(text(g, 'graphs/car-crank-85.svg')).toContain('Temperature not printed - not a measurement: dq-temperature (TEMP_FROZEN).');
  });

  it('the resting-voltage chart does not print the frozen 19.625 °C beside the latest reading', () => {
    const svg = text(buildExport(sel(['ocv', 'graphs']), fixtureInput(fx)), 'graphs/car-resting-voltage.svg');
    expect(svg).toContain('latest 12.61 V (temperature not a measurement)');
    expect(svg).not.toContain('@ 20°C');
  });

  it('annotations.csv parses back to the seeded table', () => {
    const t = table(es, 'annotations.csv');
    const seeded = [
      ...KNOWN_ANNOTATIONS.filter((a) => a.device_id === dev).map((a) => knownAnnotationRow(a, 0)),
      ...KNOWN_CONTINUATIONS.filter((a) => a.device_id === dev).map((a) => knownContinuationRow(a, 0)),
    ];
    expect(t.all('id')).toEqual(seeded.map((a) => a.id));
    expect(t.all('params_json').map((p) => (p ? JSON.parse(p) : null))).toEqual(seeded.map((a) => a.params ?? null));
    expect(t.all('to_s')).toEqual(seeded.map((a) => (a.to_s == null ? '' : String(a.to_s))));
  });

  it('the health history: one row per admitted crank, the final headline 64.1 % Rough (rated basis, D1 linear fallback), never Good', () => {
    // SUPERSEDES B4.5's 'estimated' (band 53.2-76.5, root-sum-square). B4.8 applied plan D1's fallback: health
    // failed its synthetic coverage bar at RSS (85.9 % of 248 in-box figures, bar 93 %; linear 98.0 %), so health
    // now sums its terms linearly (OPEN_WORK E4, "B4.8 ... health now sums its terms linearly"). The value is
    // unchanged; the band only widens, so the tier can only drop. Integration pin from the B4.5 x B4.8 merge.
    // ⚠️ RE-PINNED (OPEN_WORK.md E8, firmware 0.40.0), the safe direction: the same final median is 43.9 % on the
    // linear scale and its rated-basis range (derate -31/+25 points) is wider than the Rough bar, so the export,
    // like the screen, withholds it: an empty figure, tier 'withheld'. Was '64.1' Rough [50.8-79.9] as the ratio.
    const h = table(es, 'health/car.csv');
    expect(h.rows.length).toBe(67);
    const last = h.rows.length - 1;
    expect([h.col(last, 'crank_seq'), h.col(last, 'health_pct'), h.col(last, 'health_pct_tier')]).toEqual(['78', '', 'withheld']);
    expect([h.col(last, 'health_pct_lo'), h.col(last, 'health_pct_hi')]).toEqual(['', '']);
    expect(h.col(last, 'health_pct_caps').split(';')).toContain('rated-basis');
    for (const t of h.all('health_pct_tier')) expect(['estimated', 'rough', 'withheld']).toContain(t);
    checkCompanions(h, 'health');
  });

  it('the end of life is withheld with the wear trend\'s reason (too few days of rested starts)', () => {
    const e = table(es, 'eol/car.csv');
    expect([e.col(0, 'status'), e.col(0, 'eol_months'), e.col(0, 'eol_months_tier')]).toEqual(['too-few-days', '', 'withheld']);
    expect(e.col(0, 'eol_months_reason')).toMatch(/days of rested starts/);
  });

  it('the README names the ground-test window', () => {
    expect(text(es, 'README.txt')).toMatch(/GROUND TEST - device 441d644f733a: 2026-10-18T02:50:00\.000Z \.\. 2026-10-20T04:59:59\.000Z/);
  });
});

describe('B4.5 review round 3, real data 733a (IN-SAMPLE REGRESSION PINS on the committed fixture)', () => {
  const fx = loadFixture('441d644f733a_20260929_20261020');
  const dev = fx.header.device;
  const d = fixtureInput(fx);
  const es = buildExport(sel(['cranks', 'estimator']), d);
  const e = table(es, 'estimator/car.csv');
  const PARK_READS = ['2026-10-20T18:14:26.000Z', '2026-10-20T18:15:52.000Z', '2026-10-20T18:17:52.000Z',
    '2026-10-20T18:19:54.000Z', '2026-10-20T18:21:54.000Z', '2026-10-20T18:23:53.000Z'];

  // RE-PINNED by E52: the park was also identified by its park_quiescent_mean_mA, a column E52 removed (no computed
  // parked draw is exported); the raw park integrals it came from identify it instead.
  it('the six reads after the 10-20 park (62915 s) carry GROUND_TEST bit 256; the read instant alone did not', () => {
    const live = d.annotations![dev];
    expect(e.head).not.toContain('park_quiescent_mean_mA');
    for (const t of PARK_READS) {
      const i = e.all('read_at_iso').indexOf(t);
      // The raw integrals the removed 182.6 mA mean was computed from (-11367.68 A s over 62241 s) are still
      // exported unchanged, so this stays as strong a pin on the park as before.
      expect([t, e.col(i, 'park_seconds'), e.col(i, 'park_as'), e.col(i, 'park_rest_as'), e.col(i, 'park_rest_seconds'), e.col(i, 'park_rest_semantics')])
        .toEqual([t, '62915', '-12196.34375', '-11367.6826171875', '62241', 'net']);
      expect([t, Number(e.col(i, 'dq_flags')) & 256, Number(e.col(i, 'park_dq_flags')) & 256]).toEqual([t, 256, 256]);
      // The park began after the last read showing none (10-19T21:11:48, park_seconds 0) - no later than the
      // engine stop after crank #94 (~10-20T00:41), so the span is never shorter than the truth.
      expect(e.col(i, 'park_span_from_iso')).toBe('2026-10-19T21:11:48.000Z');
      expect(dqFlagsFor(live, dev, Date.parse(t) / 1000) & 256).toBe(0);
    }
  });

  it('no estimator read whose park, trip or count span overlaps the ground test lacks bit 256 in dq_flags', () => {
    const lo = (c: string, i: number) => { const v = e.col(i, c); return v === '' ? null : v === 'unbounded' ? -Infinity : Date.parse(v) / 1000; };
    let overlapping = 0;
    e.rows.forEach((_, i) => {
      const at = Date.parse(e.col(i, 'read_at_iso')) / 1000;
      const hit = ['park_span_from_iso', 'trip_span_from_iso', 'count_span_from_iso']
        .some((c) => { const l = lo(c, i); return l != null && l <= GROUND_TEST_733A.hi && at >= GROUND_TEST_733A.lo; });
      if (hit) { overlapping++; expect([e.col(i, 'read_at_iso'), Number(e.col(i, 'dq_flags')) & 256]).toEqual([e.col(i, 'read_at_iso'), 256]); }
    });
    expect(overlapping).toBeGreaterThanOrEqual(PARK_READS.length);
  });

  it('health: the OTA-ambiguity segment is named, never the string null (#14, #15, #17, #18)', () => {
    const h = table(es, 'health/car.csv');
    expect(h.all('segment')).not.toContain('null');
    const amb = h.rows.map((_, i) => i).filter((i) => h.col(i, 'segment') === 'ota-ambiguity').map((i) => h.col(i, 'crank_seq'));
    expect(amb).toEqual(['14', '15', '17', '18']);
  });

  it('ocv_methods over the whole fixture: no row says the bare refusal code or qualify\'s "no value"', () => {
    const m = table(es, 'ocv_methods/car.csv');
    expect(m.all('value_v_reason')).not.toContain('no value');
    expect(m.all('value_v_reason')).not.toContain('temperature-invalid');
    expect(m.all('value_v_reason').some((r) => r.startsWith('not computed: more than 10 %'))).toBe(true);
  });
});

describe('B4.5 real data, 733a: the OCV scoreboard and the projection on two days of log (IN-SAMPLE REGRESSION PINS)', () => {
  const fx = loadFixture('441d644f733a_20260929_20261020');
  // Board clock 2026-10-15T00:00Z to 10-17T00:00Z ([1792022400, 1792195200]): the rests it scores start
  // 10-15 00:00, 10-16 15:57 and 10-16 23:18, before the 10-18 fault windows. (B4.5 review: the comment used to name
  // 10-12..10-14, which is not this window; the assertions are structural and unchanged.)
  const es = buildExport(sel(['estimator']), fixtureInput(fx, { sampleWindow: [1792022400, 1792195200] }));
  const m = table(es, 'ocv_methods/car.csv');

  it('the companion contract holds on every method row', () => {
    expect(m.rows.length).toBeGreaterThan(0);
    checkCompanions(m, 'ocv_methods');
  });

  it('error_mv pairs the published value with the truth in its own space; the raw CDR row is also scored against the 25 °C truth', () => {
    m.rows.forEach((_, i) => {
      expect(m.col(i, 'truth_space')).toBe(m.col(i, 'space'));
      // B4.5 review round 2 (B1.7 hand-off): a column named at_25c is blank on a raw row; the raw figure
      // stays in value_v with space = raw. Every other row: the same value as value_v.
      expect(m.col(i, 'ocv_12h_v_at_25c')).toBe(m.col(i, 'space') === 'raw' ? '' : m.col(i, 'value_v'));
      if (m.col(i, 'value_v') === '') expect(m.col(i, 'error_mv')).toBe('');
      const ans = m.col(i, 'method_answer_v');
      const c25 = m.col(i, 'measured_12h_25c_v');
      if (ans !== '' && c25 !== '') expect(Number(m.col(i, 'error_vs_25c_truth_mv'))).toBeCloseTo((Number(ans) - Number(c25)) * 1000, 0);
    });
    const raw = m.rows.filter((_, i) => m.col(i, 'method') === 'cdr-aitken-raw');
    expect(raw.length).toBeGreaterThan(0);
  });

  it('a refused CDR row: cdr_formula_status says not used; the refusal text is cdrRefusalText\'s', () => {
    m.rows.forEach((_, i) => {
      if (!m.col(i, 'method').startsWith('cdr-')) { expect(m.col(i, 'cdr_formula_status')).toBe(''); return; }
      const ref = m.col(i, 'cdr_refusal');
      if (ref) {
        expect(m.col(i, 'cdr_formula_status')).toBe(`not used: ${ref}`);
        expect(m.col(i, 'cdr_refusal_text').length).toBeGreaterThan(10);
        expect(m.col(i, 'value_v')).toBe('');
        // B4.5 review: the reason is the refusal, not qualify's generic 'no value'.
        expect(m.col(i, 'value_v_reason')).toBe(m.col(i, 'cdr_refusal_text'));
      }
    });
    expect(m.rows.some((_, i) => m.col(i, 'cdr_refusal') !== '')).toBe(true);
    expect(m.all('value_v_reason')).not.toContain('no value');
  });

  it('ocv_projection: every rest scored; a refused rest has no projected value, and a formula value appears only after refusals 7-8 (C19)', () => {
    const p = table(es, 'ocv_projection/car.csv');
    expect(p.rows.length).toBeGreaterThan(0);
    p.rows.forEach((_, i) => {
      const ref = p.col(i, 'refusal');
      if (ref) expect(p.col(i, 'projected_12h_v')).toBe('');
      // B4.5 review: a refused rest's reason is its refusal text, never 'no value'.
      if (ref) expect(p.col(i, 'projected_12h_v_reason')).toBe(PROJECTION_REFUSAL_TEXT[ref as keyof typeof PROJECTION_REFUSAL_TEXT]);
      if (p.col(i, 'formula_not_used_v') !== '') expect(PROJECTION_SHOW_FORMULA_ON).toContain(ref);
      if (ref === 'slope-not-falling') expect(p.col(i, 'formula_not_used_v')).toBe('');
    });
    checkCompanions(p, 'ocv_projection');
  });
});

describe('B4.5 real data, 7402 Falcon (cross-board; IN-SAMPLE REGRESSION PINS)', () => {
  const fx = loadFixture('441d644f7402_20260925_20261002');
  const es = buildExport(sel(['cranks', 'ocv']), fixtureInput(fx));

  it('every record refused (B3.3: no-start, interleaved streams), so every derived column is blank with a reason', () => {
    const t = table(es, 'cranks/car.csv');
    expect(t.rows.length).toBeGreaterThan(0);
    t.rows.forEach((_, i) => {
      expect(t.col(i, 'refusal_reason')).not.toBe('');
      for (const c of ['r_int_at25_cdr_ohm', 'cca_from_r_cdr']) expect(t.col(i, c)).toBe('');
    });
    checkCompanions(t, 'cranks/car.csv');
  });

  it('every stored OCV reading is withheld under the \'ocv\' exclusion, 09-27T20:45:51 (CLOCK_UNRELIABLE only) included (B4.5 review round 2)', () => {
    const o = table(es, 'ocv/car.csv');
    expect(o.rows.length).toBe(6);
    o.rows.forEach((_, i) => {
      expect([o.col(i, 'implied_soc_pct'), o.col(i, 'implied_soc_pct_tier')]).toEqual(['', 'withheld']);
      expect(o.col(i, 'implied_soc_pct_reason')).toMatch(/^the reading lies in a window excluded for OCV \(.*CLOCK_UNRELIABLE/);
    });
    const r = o.rows.findIndex((x) => x[0] === '2026-09-27T20:45:51.000Z');
    expect(o.col(r, 'implied_soc_pct_reason')).toBe('the reading lies in a window excluded for OCV (CLOCK_UNRELIABLE)');
    // The board-12h row of 09-26T07:08:14: rested_s says 12 h, the log 6.2 h since the stop - the clock is the log's.
    const b = o.rows.findIndex((x) => x[0] === '2026-09-26T07:08:14.000Z');
    expect([o.col(b, 'source'), o.col(b, 'rested_s')]).toEqual(['board-12h', '43200']);
    expect(Number(o.col(b, 'rest_clock_s'))).toBeLessThan(6.5 * 3600);
    expect(Number(o.col(b, 'rest_clock_s'))).toBeGreaterThan(6 * 3600);
  });
});
