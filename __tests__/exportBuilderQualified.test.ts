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
import { FIGURE_SUFFIXES, companionHead } from '../src/domain/exportFigures';
import { DEFAULT_SELECTION, type ExportSelection } from '../src/domain/exportSelection';
import {
  DQ_POLICY, KNOWN_ANNOTATIONS, KNOWN_CONTINUATIONS, annotationId, knownAnnotationRow, knownContinuationRow,
  type DqAnnotation, type DqKind,
} from '../src/domain/dataQuality';
import { CAPS, TIER_ORDER } from '../src/domain/qualifier';
import { PROVENANCE_IDS } from '../src/domain/provenance';
import { currentOffsetBandA } from '../src/domain/bands';
import { encodeAnchorByte } from '../src/domain/rawState';
import { PROJECTION_SHOW_FORMULA_ON } from '../src/domain/ocvProjection';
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

  it('the health history: one row per admitted crank, the final headline 64.1 % Estimated (rated basis), never Good', () => {
    const h = table(es, 'health/car.csv');
    expect(h.rows.length).toBe(67);
    const last = h.rows.length - 1;
    expect([h.col(last, 'crank_seq'), h.col(last, 'health_pct'), h.col(last, 'health_pct_tier')]).toEqual(['78', '64.1', 'estimated']);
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

describe('B4.5 real data, 733a: the OCV scoreboard and the projection on two days of log (IN-SAMPLE REGRESSION PINS)', () => {
  const fx = loadFixture('441d644f733a_20260929_20261020');
  // Board 10-12 00:00Z to 10-14 00:00Z: the #61-65 rest of 10-12 / 10-13 and its 12-hour truth, before any fault window.
  const es = buildExport(sel(['estimator']), fixtureInput(fx, { sampleWindow: [1792022400, 1792195200] }));
  const m = table(es, 'ocv_methods/car.csv');

  it('the companion contract holds on every method row', () => {
    expect(m.rows.length).toBeGreaterThan(0);
    checkCompanions(m, 'ocv_methods');
  });

  it('error_mv pairs the published value with the truth in its own space; the raw CDR row is also scored against the 25 °C truth', () => {
    m.rows.forEach((_, i) => {
      expect(m.col(i, 'truth_space')).toBe(m.col(i, 'space'));
      expect(m.col(i, 'ocv_12h_v_at_25c')).toBe(m.col(i, 'value_v'));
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
      }
    });
  });

  it('ocv_projection: every rest scored; a refused rest has no projected value, and a formula value appears only after refusals 7-8 (C19)', () => {
    const p = table(es, 'ocv_projection/car.csv');
    expect(p.rows.length).toBeGreaterThan(0);
    p.rows.forEach((_, i) => {
      const ref = p.col(i, 'refusal');
      if (ref) expect(p.col(i, 'projected_12h_v')).toBe('');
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
});
