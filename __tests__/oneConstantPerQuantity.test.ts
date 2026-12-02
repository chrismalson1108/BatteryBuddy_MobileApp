/**
 * One constant per quantity (W2-098), for the pairs this lane owns.
 *
 * ⚠️ A COPY THAT HAPPENS TO AGREE TODAY IS STILL A COPY. chemistry.ts carried
 * its own {50, 85, 150} mA parasitic table beside parasitic.ts's amps; they
 * agreed by hand, and an edit to one would silently move one screen and not
 * the other. The milliamp table is now DERIVED from parasitic.ts, and the
 * source is checked so a literal cannot creep back in.
 *
 * The OCV-seed age bound is the other kind of pair: it mirrors a FIRMWARE
 * constant this repo cannot import, so it is pinned by value with the file
 * named, and its behaviour at the boundary is pinned too.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { PARASITIC } from '../src/domain/chemistry';
import {
  PARASITIC_CONCERN_A, PARASITIC_ELEVATED_A, PARASITIC_NORMAL_A,
} from '../src/domain/parasitic';
import { MAX_OCV_SEED_AGE_S, seedSocFromOcv } from '../src/domain/estimation';
import { CHARGING_VOLTS as TRIPS_CHARGING_VOLTS } from '../src/domain/trips';
import { CHARGING_VOLTS, CarState, TFlag, telemetryFlagsForCarState } from '../src/device/contract';
import FW from './fixtures/firmware_vectors.json';

/** Little-endian bytes from the firmware's own test/wire_vectors.cpp emission. */
const fwBytes = (hex: string) => {
  const b = new Uint8Array((hex.match(/../g) ?? []).map((h) => parseInt(h, 16)));
  return new DataView(b.buffer);
};

describe('parasitic thresholds: one table', () => {
  test('chemistry PARASITIC is exactly parasitic.ts in whole milliamps', () => {
    expect(PARASITIC).toEqual({
      normalMa: Math.round(PARASITIC_NORMAL_A * 1000),
      concernMa: Math.round(PARASITIC_CONCERN_A * 1000),
      severeMa: Math.round(PARASITIC_ELEVATED_A * 1000),
    });
    // Whole numbers: they are printed ("normal is under 50 mA").
    for (const v of Object.values(PARASITIC)) expect(Number.isInteger(v)).toBe(true);
  });

  test('[source-text] chemistry.ts derives the table rather than restating it', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'domain', 'chemistry.ts'), 'utf8');
    const decl = src.slice(src.indexOf('export const PARASITIC'));
    const body = decl.slice(0, decl.indexOf(';'));
    expect(body).toMatch(/PARASITIC_NORMAL_A/);
    expect(body).toMatch(/PARASITIC_CONCERN_A/);
    expect(body).toMatch(/PARASITIC_ELEVATED_A/);
    // No milliamp literal of its own (the * 1000 conversion is the only number).
    expect(body.replace(/\* 1000/g, '')).not.toMatch(/\b\d+\b/);
  });
});

describe('the OCV seed age bound mirrors the firmware', () => {
  test('MAX_OCV_SEED_AGE_S equals kMaxRestoreAgeS', () => {
    // Firmware repo (LukeVoelker/Senior-Design-2336-BatteryBuddy),
    // src/SocStore.h: `constexpr int32_t kMaxRestoreAgeS = 12 * 3600;` -
    // past it SocStore refuses to restore a saved SOC (SocStore.cpp, the
    // `age > kMaxRestoreAgeS` branch). Change both or neither: a board
    // refusing a state the app is displaying is a disagreement nobody notices
    // until the numbers differ.
    expect(MAX_OCV_SEED_AGE_S).toBe(12 * 3600);
  });

  test('and the seed honours it at the boundary, as the firmware does (age > max refused)', () => {
    const now = 1_790_000_000;
    const row = (ageS: number) => ({ epoch_s: now - ageS, volts: 12.6, temp_c: 25, rested_s: 3900 });
    expect(seedSocFromOcv(row(MAX_OCV_SEED_AGE_S), 0, now)).not.toBeNull();
    expect(seedSocFromOcv(row(MAX_OCV_SEED_AGE_S + 1), 0, now)).toBeNull();
  });
});

/**
 * ⚠️ THESE WERE COMMENT-ONLY MIRRORS (W2-098, re-audit round 2). This file
 * pinned the app's copy by value and the firmware pinned nothing, so an edit
 * on the firmware side failed no test anywhere. The firmware's
 * test/wire_vectors.cpp now asserts the same little-endian literals from its
 * own constants and emits them into fixtures/firmware_vectors.json: change one
 * side and that side's suite fails.
 */
describe('constants the firmware emits, read from its own vectors', () => {
  test('MAX_OCV_SEED_AGE_S is socstore::kMaxRestoreAgeS as the firmware encodes it', () => {
    expect(FW.vectors.socRestoreMaxAge.hex).toBe('c0a80000');
    expect(fwBytes(FW.vectors.socRestoreMaxAge.hex).getUint32(0, true)).toBe(MAX_OCV_SEED_AGE_S);
  });

  test('CHARGING_VOLTS is car::Thresholds::chargingVolts as the firmware encodes it', () => {
    expect(FW.vectors.chargingVolts.hex).toBe('33335341');
    expect(fwBytes(FW.vectors.chargingVolts.hex).getFloat32(0, true)).toBe(Math.fround(CHARGING_VOLTS));
    expect(CHARGING_VOLTS).toBe(13.2);
  });

  test('trips.ts uses that one constant, not a copy', () => {
    expect(TRIPS_CHARGING_VOLTS).toBe(CHARGING_VOLTS);
    const src = readFileSync(join(__dirname, '..', 'src', 'domain', 'trips.ts'), 'utf8');
    expect(src).not.toMatch(/CHARGING_VOLTS\s*=\s*13/);
  });

  test('[source-text] ocvFit.ts and contract.ts restate no 13.2 of their own', () => {
    const ocv = readFileSync(join(__dirname, '..', 'src', 'domain', 'ocvFit.ts'), 'utf8');
    expect(ocv).not.toMatch(/chargingVolts\s*=\s*13/);
    // Three defaults, all the shared constant: currentRest, allRests, and currentRestStop (B4.1: the
    // vehicle screen's "was the engine stop seen" for its OCV hint, the same walk-back currentRest makes).
    expect(ocv.match(/chargingVolts = CHARGING_VOLTS/g)).toHaveLength(3);
    const contract = readFileSync(join(__dirname, '..', 'src', 'device', 'contract.ts'), 'utf8');
    const fn = contract.slice(contract.indexOf('export function telemetryFlagsForCarState'));
    expect(fn.slice(0, fn.indexOf('\n}\n'))).not.toMatch(/13\.2/);
  });

  test("the Unknown-state fallback is strictly above the threshold, as the firmware's", () => {
    expect(telemetryFlagsForCarState(CarState.Unknown, 13.2)).toBe(TFlag.AT_REST);
    expect(telemetryFlagsForCarState(CarState.Unknown, 13.25)).toBe(TFlag.CHARGING | TFlag.ENGINE_RUNNING);
  });
});

/*
 * B3.4 (plan TEM-6(3)): the current offset is ONE quantity with ONE source,
 * bands.ts currentOffsetBandA, and every caption that sizes it is generated
 * from it (currentCaveat.ts). The captions used to restate three different
 * figures for it - "up to 200 mA", "a few percent a day", "8 % of a 64 Ah
 * battery a day" - none of them the measured 9-13 %/day on 733a.
 *
 * The scan reads every .ts/.tsx under src/ with its comments removed, so it
 * checks what can reach a screen, an alert or an export (string literals,
 * template text, JSX text), not the engineering notes in comments.
 */
describe('[source-text] no caption restates a fixed offset figure (B3.4)', () => {
  /** Remove // and /* *\/ comments, keeping strings, templates and JSX text. */
  function stripComments(src: string): string {
    let out = '';
    let i = 0;
    type St = 'code' | 'sq' | 'dq' | 'tpl';
    const stack: { st: St; depth: number }[] = [{ st: 'code', depth: 0 }];
    while (i < src.length) {
      const top = stack[stack.length - 1];
      const c = src[i];
      const d = src[i + 1];
      if (top.st === 'code') {
        if (c === '/' && d === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
        if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 2; out += ' '; continue; }
        if (c === "'") stack.push({ st: 'sq', depth: 0 });
        else if (c === '"') stack.push({ st: 'dq', depth: 0 });
        else if (c === '`') stack.push({ st: 'tpl', depth: 0 });
        else if (c === '{') top.depth++;
        else if (c === '}') {
          if (top.depth === 0 && stack.length > 1) { stack.pop(); out += c; i++; continue; }
          top.depth--;
        }
        out += c; i++; continue;
      }
      if (c === '\\') { out += c + (d ?? ''); i += 2; continue; }
      // A quote in JSX text ("the board's") opens a "string" that ends at the line.
      if (top.st === 'sq' && (c === "'" || c === '\n')) stack.pop();
      else if (top.st === 'dq' && (c === '"' || c === '\n')) stack.pop();
      else if (top.st === 'tpl' && c === '`') stack.pop();
      else if (top.st === 'tpl' && c === '$' && d === '{') { out += '${'; i += 2; stack.push({ st: 'code', depth: 0 }); continue; }
      out += c; i++;
    }
    return out;
  }
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
  const SRC = join(__dirname, '..', 'src');
  const BANNED = /200\s*mA|few percent|(^|[^\d.])8\s?%/i;
  /**
   * The one use left, with its reason. Each entry must still match, so the
   * list can only shrink.
   */
  // B4.2 emptied it: the history screen's resistance caption no longer says "a few percent" (it names the
  // 1.2 % repeatability the whiskers are drawn from instead).
  const ALLOWED: { file: string; text: string; why: string }[] = [];

  test('the scanner sees captions and ignores comments', () => {
    const probe = [
      '// up to 200 mA in a comment',
      '/* a few percent a day, in a block */',
      "const a = 'can be out by 200 mA';",
      'const b = <Caption>drift by up to a few percent a day</Caption>;',
      'const c = `about ${x} 8 % of a 64 Ah battery`;',
      "const d = 'the board\\'s 0.8 % and 18 % are fine';",
    ].join('\n');
    const lines = stripComments(probe).split('\n').filter((l) => BANNED.test(l));
    expect(lines).toEqual([
      "const a = 'can be out by 200 mA';",
      'const b = <Caption>drift by up to a few percent a day</Caption>;',
      'const c = `about ${x} 8 % of a 64 Ah battery`;',
    ]);
  });

  test("no caption in src/ restates '200 mA', 'few percent' or '8 %'", () => {
    const hits: string[] = [];
    for (const f of files(SRC)) {
      const rel = relative(SRC, f).split('\\').join('/');
      for (const line of stripComments(readFileSync(f, 'utf8')).split('\n')) {
        if (!BANNED.test(line)) continue;
        if (ALLOWED.some((a) => a.file === rel && line.includes(a.text))) continue;
        hits.push(`${rel}: ${line.trim()}`);
      }
    }
    expect(hits).toEqual([]);
    for (const a of ALLOWED) {
      expect(stripComments(readFileSync(join(SRC, a.file), 'utf8'))).toContain(a.text);
    }
  });

  test('the fixed 200 mA constant feeds no caption: only its deprecated definition is left (shrink-only)', () => {
    const users = files(SRC)
      .filter((f) => stripComments(readFileSync(f, 'utf8')).includes('CURRENT_OFFSET_WORST_CASE_A'))
      .map((f) => relative(SRC, f).split('\\').join('/'))
      .sort();
    // B4.2: history.ts's band is bands.counterTerms (SOC-6), so its last user is gone.
    expect(users).toEqual(['domain/parasitic.ts']);
  });
});

/**
 * Plan B1.6: ONE charging threshold. chemistry.ts carried CHARGING_VOLTAGE =
 * 13.3 V beside the board's CHARGING_VOLTS = 13.2 V; the simulator used the
 * first and every other path the second. It is deleted, and no second copy may
 * come back as a literal.
 */
describe('one charging threshold (plan B1.6)', () => {
  const { readdirSync, statSync } = require('node:fs') as typeof import('node:fs');
  const strip = (src: string) => {
    let out = '';
    let q: string | null = null;
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      const n = src[i + 1];
      if (q) { out += c; if (c === '\\') { out += n ?? ''; i++; } else if (c === q) q = null; continue; }
      if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; out += '\n'; continue; }
      if (c === '/' && n === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 1; out += ' '; continue; }
      if (c === '"' || c === "'" || c === '`') q = c;
      out += c;
    }
    return out;
  };
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
  });

  test('chemistry.ts exports no CHARGING_VOLTAGE', () => {
    const chem = require('../src/domain/chemistry');
    expect(chem.CHARGING_VOLTAGE).toBeUndefined();
    const src = readFileSync(join(__dirname, '..', 'src', 'domain', 'chemistry.ts'), 'utf8');
    expect(strip(src)).not.toMatch(/CHARGING_VOLTAGE/);
  });

  test('[source-text] there is no 13.3 literal under src/ outside comments', () => {
    const root = join(__dirname, '..', 'src');
    const hits = walk(root).filter((p) => /(^|[^\d.])13\.3(?!\d)/.test(strip(readFileSync(p, 'utf8'))))
      .map((p) => p.slice(root.length + 1));
    expect(hits).toEqual([]);
  });

  test('[source-text] the simulator decides CHARGING from CHARGING_VOLTS', () => {
    const sim = strip(readFileSync(join(__dirname, '..', 'src', 'device', 'simEngine.ts'), 'utf8'));
    expect(sim).toMatch(/volts > CHARGING_VOLTS \? TFlag\.CHARGING : 0/);
    expect(sim).not.toMatch(/CHARGING_VOLTAGE/);
  });
});

/**
 * Plan B4.1 (TEM-6(2), SOH-8): the health lines live in ONE place,
 * sohEstimation's SOH_REPLACE_BELOW / SOH_WATCH_BELOW. theme.ts compared a
 * point with its own 0.65 and 0.8, so a change to the lines would have moved
 * the alerts and left every pill and edge bar where it was.
 *
 * ⚠️ SCOPE, AND WHY NOT "NO 0.8 ANYWHERE IN src/ui". The plan's sentence is "a
 * source test asserts that src/ui contains no 0.65 or 0.8". src/ui carries two
 * 0.8 literals that are opacities (components.tsx pressed state, charts.tsx
 * floor line), not health lines; a blanket scan would fail on them, and
 * renaming them would prove nothing. So: no 0.65 anywhere in src/ui, no
 * comparison against 0.65 or 0.8 anywhere in src/ui or src/app, no number at
 * all in theme.ts's health functions, and theme.ts imports the two constants.
 */
describe('[source-text] the health lines are named, never restated (B4.1, TEM-6(2))', () => {
  const { readdirSync: rd, statSync: st } = require('node:fs') as typeof import('node:fs');
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  const walk = (dir: string): string[] => rd(dir).flatMap((f) => {
    const p = join(dir, f);
    return st(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
  const UI = join(__dirname, '..', 'src', 'ui');
  const APP = join(__dirname, '..', 'src', 'app');

  test('the scan finds the files it scans', () => {
    expect(walk(UI).some((p) => p.endsWith('theme.ts'))).toBe(true);
    expect(walk(APP).length).toBeGreaterThan(15);
  });

  test('theme.ts imports SOH_REPLACE_BELOW and SOH_WATCH_BELOW, and its health functions hold no number', () => {
    const src = readFileSync(join(UI, 'theme.ts'), 'utf8');
    expect(src).toMatch(/import \{[^}]*SOH_REPLACE_BELOW[^}]*SOH_WATCH_BELOW[^}]*\} from '\.\.\/domain\/sohEstimation'/);
    const code = strip(src);
    for (const fn of ['export function healthLabel(', 'export function healthColor(', 'function healthInterval(']) {
      const at = code.indexOf(fn);
      expect(at).toBeGreaterThanOrEqual(0);
      const body = code.slice(at, code.indexOf('\n}\n', at));
      // Only the percent-to-fraction 100 may appear.
      expect(body.replace(/\b100\b/g, '')).not.toMatch(/\d/);
    }
  });

  test('no 0.65 in src/ui, and no comparison against 0.65 or 0.8 in src/ui or src/app', () => {
    const hits: string[] = [];
    for (const p of [...walk(UI), ...walk(APP)]) {
      const code = strip(readFileSync(p, 'utf8'));
      if (p.startsWith(UI) && /(^|[^\d.])0?\.65(?!\d)/.test(code)) hits.push(`${p}: 0.65`);
      if (/[<>]=?\s*0?\.(65|80?)(?!\d)/.test(code)) hits.push(`${p}: comparison`);
    }
    expect(hits).toEqual([]);
  });

  test('self-test: the comparison pattern sees `soh < 0.8` and `x >= .65`, not an opacity', () => {
    const re = /[<>]=?\s*0?\.(65|80?)(?!\d)/;
    expect(re.test('if (soh < 0.8) return')).toBe(true);
    expect(re.test('x >= .65')).toBe(true);
    expect(re.test('opacity: pressed ? 0.8 : 1')).toBe(false);
  });
});

/**
 * Plan 14.1 C4: batch 3 deprecated old helpers in place, and the batch-4 owners
 * remove them. B4.1 removed every use from the vehicle screen and the fleet
 * home. The wrappers stay exported while other files still call them (B4.2's
 * history.ts, B4.4's alerts.ts, the backtests that must load on main in
 * baseline mode, C21); this list of remaining src users can only shrink.
 * (B2.2 hand-off: the backtests that still import them are
 * __tests__/backtest/{cranks,soh,eol}.backtest.test.ts and baselineImports.)
 */
describe('[source-text] C4: the deprecated names are gone from the vehicle screen and the fleet home', () => {
  const { readdirSync: rd, statSync: st } = require('node:fs') as typeof import('node:fs');
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  const walk = (dir: string): string[] => rd(dir).flatMap((f) => {
    const p = join(dir, f);
    return st(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
  const SRC = join(__dirname, '..', 'src');
  const NAMES = [
    'MONTHS_REMAINING_MIN_CRANKS', 'MONTHS_REMAINING_MIN_SPAN_DAYS', 'monthsRemaining', 'projectMonthsRemaining',
    'restedVoltsBefore', 'assessParasitic', 'liveDrainConcern', 'quiescentDrawAmps',
  ];
  const re = (n: string) => new RegExp(`\\b${n}\\b`);

  test('vehicle/[id].tsx and (tabs)/index.tsx use none of them, nor SETTLED_REST_S nor an invented 600 CCA', () => {
    for (const f of ['app/vehicle/[id].tsx', 'app/(tabs)/index.tsx']) {
      const code = strip(readFileSync(join(SRC, f), 'utf8'));
      for (const n of NAMES) expect([f, n, re(n).test(code)]).toEqual([f, n, false]);
      expect(code).not.toMatch(/\bSETTLED_REST_S\b/);
      expect(code).not.toMatch(/rated_cca\s*\?\?\s*600/);
    }
  });

  test('the remaining src users of each deprecated name (shrink-only)', () => {
    const users: Record<string, string[]> = {};
    for (const p of walk(SRC)) {
      const code = strip(readFileSync(p, 'utf8'));
      const rel = relative(SRC, p).split('\\').join('/');
      for (const n of NAMES) if (re(n).test(code)) (users[n] ??= []).push(rel);
    }
    for (const n of NAMES) users[n] = (users[n] ?? []).sort();
    // Each list may only lose entries. The definitions stay until their last caller goes.
    // B5.3 (report draft 3, Appendix C.2 item 15): shrunk to the users left. history.ts no longer uses
    // MONTHS_REMAINING_MIN_SPAN_DAYS or restedVoltsBefore (B4.2), and alerts.ts names monthsRemaining only in a
    // comment (B4.4). No definition is removed: each still has callers outside src that must keep loading
    // (C21: the backtest harness in test-support/backtest and eol.backtest run the main column through them;
    // parasitic.test.ts / liveDrainConcern.test.ts hold the parasitic wrappers' assertions).
    const ALLOWED: Record<string, string[]> = {
      MONTHS_REMAINING_MIN_CRANKS: ['domain/sohEstimation.ts'],
      MONTHS_REMAINING_MIN_SPAN_DAYS: ['domain/sohEstimation.ts'],
      monthsRemaining: ['domain/sohEstimation.ts'],
      projectMonthsRemaining: [],
      restedVoltsBefore: ['domain/sohEstimation.ts'],
      assessParasitic: ['domain/parasitic.ts'],
      liveDrainConcern: ['domain/parasitic.ts'],
      quiescentDrawAmps: ['domain/parasitic.ts'],
    };
    for (const n of NAMES) {
      for (const u of users[n]) expect([n, u, ALLOWED[n].includes(u)]).toEqual([n, u, true]);
    }
    // B5.3: the list is exact, so a user that goes away must be taken off it (it cannot sit there as a free slot).
    for (const n of NAMES) expect([n, users[n]]).toEqual([n, ALLOWED[n]]);
  });
});

describe('the sustained cranking voltage: one window', () => {
  test('[source-text] the crank screen takes it from crankQuality, with no inrush literal of its own', () => {
    // E46 D1 review: the health factor "Cranking voltage" quotes crankQuality's sustained mean, and the start it points
    // to showed a re-implementation with a literal 50 ms. Changing INRUSH_MS would have moved one and not the other.
    const src = readFileSync(join(__dirname, '..', 'src', 'app', 'crank', '[id].tsx'), 'utf8');
    expect(src).not.toMatch(/tVminMs \?\? 0\) \+ \d/);
    expect(src).toMatch(/crankQuality\(event, wave\)/);
  });
});
