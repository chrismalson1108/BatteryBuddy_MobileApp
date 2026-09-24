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
