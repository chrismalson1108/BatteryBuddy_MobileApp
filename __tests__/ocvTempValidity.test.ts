/**
 * Plan B1.6 (OCV-4, D6): no OCV-derived state of charge from a temperature
 * that is not a measurement - never assume 25 °C.
 *
 * Real data: the six 12-hour readings of 733a (fixtures/backtest, ocv_readings
 * as the cloud holds them) with the app's own seeded fault annotations
 * (dataQuality KNOWN_ANNOTATIONS, board clock). These are IN-SAMPLE
 * REGRESSION PINS - the frozen-sensor seed was written knowing this reading -
 * not accuracy evidence. The property and source checks are synthetic.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { loadFixture } from '../test-support/backtest/load';
import { Chemistry, TFlag } from '../src/device/contract';
import { simChargingFlag } from '../src/device/simEngine';
import * as CHEM from '../src/domain/chemistry';
import { socFromOcv, socFromOcvChecked } from '../src/domain/chemistry';
import { KNOWN_ANNOTATIONS, knownAnnotationRow, type DqAnnotation } from '../src/domain/dataQuality';
import {
  chargeFigure, impliedSocPct, qualifiedRestedAnchors, seedSocFromLiveEstimator, seedSocFromOcv, shouldRecordLiveOcv,
} from '../src/domain/estimation';
import { ocvTempValid } from '../src/domain/frozenTemp';
import { socHistory, socHistoryCaption } from '../src/domain/history';
import { PCT_NOT_COMPUTED_TEXT, TEMP_NOT_MEASURED, bestImpliedPct, buildRests } from '../src/domain/restReadings';
import { inTempFault } from '../src/lib/tempHealth';
import { fakeRawState } from '../test-utils/fakeTransport';
import EMA_RESTS from './fixtures/ocvEmaRests_733a.json';
import { frozenRuns } from '../src/domain/frozenTemp';

const DEV = '441d644f733a';
const FX = loadFixture('441d644f733a_20260929_20261020');
const NOW = 1_800_000_000;
const ANNS: DqAnnotation[] = KNOWN_ANNOTATIONS.filter((a) => a.device_id === DEV).map((a) => knownAnnotationRow(a, NOW));
const TWELVE = FX.ocvReadings.filter((r) => r.rested_s >= 43200).sort((a, b) => a.epoch_s - b.epoch_s);
const FLOODED = FX.header.battery.chemistry;
const valid = (r: { epoch_s: number; temp_c: number | null }) =>
  ocvTempValid({ tempC: r.temp_c, atS: r.epoch_s, annotations: ANNS, deviceId: DEV }).valid;

describe('the six 12-hour readings of 733a (in-sample regression pins)', () => {
  test('the fixture holds them as the data review describes', () => {
    expect(TWELVE).toHaveLength(6);
    expect(FLOODED).toBe(Chemistry.Flooded);
    // The stored soc of the 10-19 reading: the review's "90.9 %", converted at the stuck 19.625 C.
    expect(TWELVE[5].temp_c).toBe(19.625);
    expect(Math.round(TWELVE[5].soc! * 1000) / 10).toBe(90.9);
  });

  test('the 10-19 board 12-hour reading: soc null (not computed), the five earlier ones unchanged', () => {
    const pct = TWELVE.map((r) => {
      const s = socFromOcvChecked(r.volts, FLOODED, r.temp_c, valid(r));
      return s == null ? null : Math.round(s * 1000) / 10;
    });
    expect(pct).toEqual([85.0, 82.4, 95.8, 88.6, 84.4, null]);
    // And unchanged means unchanged: the same as the pure conversion at their own temperature.
    for (const r of TWELVE.slice(0, 5)) {
      expect(socFromOcvChecked(r.volts, FLOODED, r.temp_c, true)).toBe(socFromOcv(r.volts, FLOODED, r.temp_c!));
      expect(Math.round(socFromOcv(r.volts, FLOODED, r.temp_c!) * 1000)).toBe(Math.round(r.soc! * 1000));
    }
  });

  test('no 25 °C figure for it either: neither the checked conversion nor impliedSocPct substitutes one', () => {
    const r = TWELVE[5];
    expect(impliedSocPct(r.volts, FLOODED, r.temp_c, valid(r))).toBeNull();
    expect(impliedSocPct(r.volts, FLOODED, null, true)).toBeNull();
    expect(socFromOcvChecked(r.volts, FLOODED, null, true)).toBeNull();
  });

  test('no seed from it: the stored-row seed and the live-frame seed both refuse it', () => {
    const r = TWELVE[5];
    const row = { epoch_s: r.epoch_s, volts: r.volts, temp_c: r.temp_c, rested_s: r.rested_s };
    expect(seedSocFromOcv(row, FLOODED, r.epoch_s + 600, { tempValid: valid(r) })).toBeNull();
    // The control: the same row, had its temperature been measured, would seed.
    expect(seedSocFromOcv(row, FLOODED, r.epoch_s + 600)).not.toBeNull();
    const raw = fakeRawState({ lastOcvEpoch: r.epoch_s, lastOcvVolts: r.volts, lastOcvTempC: r.temp_c, lastOcvRestedS: 43200, reboots: 3 });
    expect(seedSocFromLiveEstimator(raw, FLOODED, r.epoch_s + 600, { tempValid: valid(r) })).toBeNull();
    expect(seedSocFromLiveEstimator(raw, FLOODED, r.epoch_s + 600)).not.toBeNull();
    // A null temperature, or the board's own stuck flag, refuses it with no annotation at all.
    expect(seedSocFromLiveEstimator({ ...raw, lastOcvTempC: null }, FLOODED, r.epoch_s + 600)).toBeNull();
    expect(seedSocFromLiveEstimator({ ...raw, tempStuck: true }, FLOODED, r.epoch_s + 600)).toBeNull();
    // The five earlier readings still seed.
    for (const x of TWELVE.slice(0, 5)) {
      expect(seedSocFromOcv({ epoch_s: x.epoch_s, volts: x.volts, temp_c: x.temp_c, rested_s: x.rested_s },
        FLOODED, x.epoch_s + 600, { tempValid: valid(x) })).not.toBeNull();
    }
  });

  test('no history dot for it, and the caption counts it; the five earlier ones are drawn', () => {
    const anchors = qualifiedRestedAnchors(TWELVE).map((a) => (inTempFault(ANNS, DEV, a.epochS) ? { ...a, tempFrozen: true } : a));
    const h = socHistory({ raw: [], rollups: [], anchors, chemistry: FLOODED, sinceS: 0 });
    expect(h.rested.map((x) => x.t)).toEqual(TWELVE.slice(0, 5).map((r) => r.epoch_s));
    expect(h.rested.map((x) => x.v)).toEqual([85, 82, 96, 89, 84]);
    expect(h.notPlotted).toBe(1);
    const cap = socHistoryCaption(h, 0);
    expect(cap).toContain('1 resting reading not plotted: its temperature was not measured');
    expect(cap).not.toMatch(/assumed 25/);
  });

  test('the rest it belongs to: volts shown, percentage "not computed (temperature not measured)"', () => {
    const r = TWELVE[5];
    const log = FX.samples
      .filter((s) => s.volts != null && s.amps != null && s.board_epoch_s >= r.epoch_s - 26 * 3600 && s.board_epoch_s <= r.epoch_s + 1800)
      .map((s) => ({ epoch_s: s.board_epoch_s, volts: s.volts!, amps: s.amps!, temp_c: s.temp_raw }));
    const tempInvalidAt = (t: number, tempC: number | null) =>
      !ocvTempValid({ tempC, atS: t, annotations: ANNS, deviceId: DEV }).valid;
    const rests = buildRests({ log, board: [], stored: [{ epoch_s: r.epoch_s, volts: r.volts, temp_c: r.temp_c, rested_s: r.rested_s }], tempInvalidAt });
    const rest = rests.find((x) => x.best && x.startS <= r.epoch_s && (x.lastLogS ?? x.startS) >= r.epoch_s - 3600)!;
    expect(rest).toBeDefined();
    expect(rest.best!.volts).toBeGreaterThan(12);
    expect(rest.best!.tempValid).toBe(false);
    expect(rest.best!.pctWithheld).toBe(TEMP_NOT_MEASURED);
    expect(bestImpliedPct(rest.best!, FLOODED)).toBeNull();
    expect(PCT_NOT_COMPUTED_TEXT).toBe('not computed (temperature not measured)');
    // B1.6 review: with NO annotation at all (a phone whose detectors have not
    // run) the log handed to buildRests refuses it by itself - the rest sits in
    // the frozen run. Before the review fix this quoted a percentage at 19.6 C.
    const stored = [{ epoch_s: r.epoch_s, volts: r.volts, temp_c: r.temp_c, rested_s: r.rested_s }];
    const plain = buildRests({ log, board: [], stored });
    const p = plain.find((x) => x.id === rest.id)!;
    expect(p.best!.tempValid).toBe(false);
    expect(p.best!.pctWithheld).toBe(TEMP_NOT_MEASURED);
    expect(bestImpliedPct(p.best!, FLOODED)).toBeNull();
    // Control (synthetic perturbation, not field evidence): the same log with
    // the temperature stepping one LSB row to row - a working sensor - quotes one.
    const moving = log.map((x, i) => ({ ...x, temp_c: x.temp_c == null ? null : x.temp_c + (i % 2) * 0.0625 }));
    const m = buildRests({ log: moving, board: [], stored }).find((x) => x.id === rest.id)!;
    expect(m.best!.tempValid).toBe(true);
    expect(bestImpliedPct(m.best!, FLOODED)).not.toBeNull();
  });
});

describe('ocvEmaRests_733a.json #89 (the 10-19 rest, the plan\'s named fixture): the log alone refuses it', () => {
  const rests = (EMA_RESTS as unknown as { rests: { endsCrankSeq: number; log: [number, number, number, number | null][] }[] }).rests;
  const rowsOf = (seq: number) => rests.find((r) => r.endsCrankSeq === seq)!.log
    .map(([epoch_s, volts, , temp_c]) => ({ epoch_s, volts, temp_c }));

  test('with no annotation at all (a phone whose detectors never ran), the run rules refuse the 12-hour reading', () => {
    const r = TWELVE[5];
    const v = ocvTempValid({ tempC: r.temp_c, atS: r.epoch_s, rows: rowsOf(89) });
    expect(v.valid).toBe(false);
    expect(v.reason).toMatch(/^frozen-/);
    expect(socFromOcvChecked(r.volts, FLOODED, r.temp_c, v.valid)).toBeNull();
  });

  test('control: the two earlier overnight rests in the same fixture hold no frozen run', () => {
    expect(frozenRuns(rowsOf(40))).toEqual([]);
    expect(frozenRuns(rowsOf(57))).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */

describe('property: with the temperature not valid, every checked conversion returns null', () => {
  let seed = 3;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const chems = [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB, Chemistry.Gel];
  test('500 random readings', () => {
    for (let k = 0; k < 500; k++) {
      const volts = 11 + rnd() * 2;
      const chem = chems[Math.floor(rnd() * 4)];
      const t = [-20 + rnd() * 80, null, NaN, Infinity][Math.floor(rnd() * 4)] as number | null;
      expect(socFromOcvChecked(volts, chem, t, false)).toBeNull();
      expect(impliedSocPct(volts, chem, t, false)).toBeNull();
      expect(bestImpliedPct({ volts, tempC: t, tempValid: false }, chem)).toBeNull();
      expect(seedSocFromOcv({ epoch_s: NOW, volts, temp_c: t, rested_s: 43200 }, chem, NOW + 60, { tempValid: false })).toBeNull();
      expect(shouldRecordLiveOcv(43200, TFlag.AT_REST, false)).toBe(false);
      const cf = chargeFigure({
        socState: null, chemistry: chem, nowS: NOW,
        reading: { epochS: NOW, volts: 12.4, amps: 0, tempC: t, tempValid: false },
        lastRest: { volts: 12.5, tempC: t, ageS: 3600, tempValid: false },
      });
      expect(cf.pct).toBeNull();
      expect(cf.label).toBe(PCT_NOT_COMPUTED_TEXT);
      // ...and a measured temperature gives the pure conversion exactly.
      if (t != null && Number.isFinite(t)) expect(socFromOcvChecked(volts, chem, t, true)).toBe(socFromOcv(volts, chem, t));
      else expect(socFromOcvChecked(volts, chem, t, true)).toBeNull();
    }
  });
  test('the checked conversion still refuses a chemistry outside the wire enum, as socFromOcv does', () => {
    expect(() => socFromOcvChecked(12.5, 7 as Chemistry, 25, true)).toThrow(RangeError);
    expect(() => socFromOcvChecked(12.5, 7 as Chemistry, null, false)).toThrow(RangeError);
  });
  test('the golden-vector rule is kept for the pure lookup only (ocvSocVectors.json: null means 25 C)', () => {
    expect(socFromOcv(12.45, Chemistry.Flooded, NaN)).toBe(socFromOcv(12.45, Chemistry.Flooded, 25));
  });
});

/* ------------------------------------------------------------------ */

describe('the simulator uses the one charging threshold', () => {
  test('13.25 V is CHARGING; 13.2 V exactly is not', () => {
    expect(simChargingFlag(13.25)).toBe(TFlag.CHARGING);
    expect(simChargingFlag(13.2)).toBe(0);
    expect(simChargingFlag(13.3)).toBe(TFlag.CHARGING);
  });
  test('chemistry.ts exports no CHARGING_VOLTAGE', () => {
    expect('CHARGING_VOLTAGE' in CHEM).toBe(false);
  });
});

/* ------------------------------------------------------------------ */

/** Source with comments removed (strings and template literals kept). */
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  let q: string | null = null;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (q) {
      out += c;
      if (c === '\\') { out += n ?? ''; i += 2; continue; }
      if (c === q) q = null;
      i++;
      continue;
    }
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 2; out += ' '; continue; }
    if (c === '"' || c === "'" || c === '`') q = c;
    out += c;
    i++;
  }
  return out;
}

function srcFiles(dir: string): string[] {
  const out: string[] = [];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) out.push(...srcFiles(p));
    else if (/\.(ts|tsx)$/.test(f)) out.push(p);
  }
  return out;
}

/** The argument text of every call to `fn(` in `code`, balanced parentheses. */
function callArgs(code: string, fn: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`\\b${fn}\\s*\\(`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    let depth = 1;
    let j = m.index + m[0].length;
    const start = j;
    while (j < code.length && depth > 0) {
      if (code[j] === '(') depth++;
      else if (code[j] === ')') depth--;
      j++;
    }
    out.push(code.slice(start, j - 1));
  }
  return out;
}

describe('[source-text] no OCV conversion assumes 25 °C', () => {
  const SRC = join(__dirname, '..', 'src');
  const files = srcFiles(SRC).map((p) => ({ p, code: stripComments(readFileSync(p, 'utf8')) }));
  const OCV_FNS = ['socFromOcv', 'socFromOcvChecked', 'socStateFromOcv', 'ocvAt25C', 'impliedSocPct', 'seedSocFromOcv', 'socFromVoltsBand'];

  test('no OCV call site under src/ uses `?? 25` on a temperature or passes NaN', () => {
    const bad: string[] = [];
    for (const { p, code } of files) {
      for (const fn of OCV_FNS) {
        for (const args of callArgs(code, fn)) {
          if (/\?\?\s*25\b/.test(args) || /\bNaN\b/.test(args)) bad.push(`${p.slice(SRC.length + 1)}: ${fn}(${args.replace(/\s+/g, ' ')})`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  test('the scan sees the call sites it guards (it is not vacuous)', () => {
    const n = files.reduce((s, f) => s + callArgs(f.code, 'socFromOcvChecked').length, 0);
    expect(n).toBeGreaterThanOrEqual(8);
    expect(callArgs('x = socFromOcv(v, c, t ?? 25);', 'socFromOcv')).toEqual(['v, c, t ?? 25']);
  });

  test('the store\'s two OCV rows and the seed no longer read `?? 25` (the lines plan B1.6 names)', () => {
    const store = files.find((f) => f.p.endsWith(join('state', 'store.ts')))!.code;
    expect(store).not.toMatch(/tempC\s*\?\?\s*25/);
    expect(store).not.toMatch(/lastOcvTempC\s*\?\?\s*25/);
    const soc = files.find((f) => f.p.endsWith(join('domain', 'socEstimation.ts')))!.code;
    expect(soc).not.toMatch(/temp_c\s*\?\?\s*25/);
    expect(soc).not.toMatch(/tempC\s*\?\?\s*25/);
  });

  test('the telemetry handler no longer returns before crank sync and the engine follower on a null tempC', () => {
    const store = files.find((f) => f.p.endsWith(join('state', 'store.ts')))!.code;
    expect(store).not.toMatch(/t\.tempC\s*==\s*null\)\s*\{\s*set\(\{\s*telemetry:\s*t\s*\}\);\s*return;/);
  });
});
