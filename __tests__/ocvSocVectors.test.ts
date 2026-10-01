/**
 * The ONE OCV -> SOC curve, pinned on both sides of the wire.
 *
 * ⚠️ THE BOARD AND THE APP USED TO MAP THE SAME VOLTAGE 13-18 POINTS APART.
 * Lukesmobile's real anchor, 12.629 V at 32.6 C: the firmware's CDR line
 * published 82.7 %, the app's unsourced table stored 95.5 %, and the fact-
 * checked BCI table says 96.2 %. Millennium Falcon's 12.276 V at 42.6 C read
 * 46.9 % on the board and 64.4 % in the app; BCI says 51.6 %. One screen could
 * print both. Decision D1 (2026-10-01): the BCI table, per chemistry where the
 * research doc supports it, with the doc's +0.0013 V/C tempco, implemented
 * identically in src/domain/chemistry.ts and the firmware's src/Estimate.h.
 *
 * The fixture is shared: __tests__/fixtures/ocvSocVectors.json here, the same
 * rows hard-coded in firmware test/ocvsoc_vectors.cpp. Both assert to 0.1 %.
 *
 * ⚠️ THE 32.625 C AND -10 C ROWS PIN THE SIGN OF THE TEMPCO. The app shipped
 * -0.0022 V/C, which added voltage when hot - the direction that calls a tired
 * battery charged. soc-soh-science.md:322 and :424: the OCV coefficient is
 * small and POSITIVE and is not the -3..-5 mV/C/cell CHARGING coefficient.
 */
import fixture from './fixtures/ocvSocVectors.json';
import {
  OCV_TABLE, OCV_TEMPCO_V_PER_C, isChemistry, ocvFromSoc, socFromOcv, socFromOcvCdrLine,
} from '../src/domain/chemistry';
import * as methods from '../src/domain/methods';
import { Chemistry } from '../src/device/contract';

type Row = [number, number, number | null, number];
const rows = (fixture as unknown as { rows: Row[] }).rows;

describe('the shared OCV -> SOC golden vectors', () => {
  test.each(rows)('chem %i, %f V at %s C -> %f %%', (chem, volts, tempC, pct) => {
    const got = socFromOcv(volts, chem as Chemistry, tempC ?? undefined) * 100;
    expect(Math.abs(got - pct)).toBeLessThanOrEqual(0.05 + 1e-9);
  });

  test('every row in the fixture is covered - none is skipped by a filter', () => {
    expect(rows.length).toBeGreaterThanOrEqual(22);
    for (const [chem] of rows) expect(isChemistry(chem)).toBe(true);
  });

  test('a null temperature means 25 C, not 0 C', () => {
    expect(socFromOcv(12.45, Chemistry.Flooded, undefined)).toBeCloseTo(socFromOcv(12.45, Chemistry.Flooded, 25), 9);
    expect(socFromOcv(12.45, Chemistry.Flooded, NaN)).toBeCloseTo(socFromOcv(12.45, Chemistry.Flooded, 25), 9);
  });
});

describe('the table itself', () => {
  test('flooded is the BCI table, verbatim', () => {
    expect(OCV_TABLE[Chemistry.Flooded]).toEqual([11.89, 12.06, 12.24, 12.45, 12.65]);
  });

  test('is mapped by NAME onto the wire enum, not by the research doc order', () => {
    // The doc's chem_t is {FLOODED, EFB, AGM, GEL}; the wire is Flooded 0,
    // AGM 1, EFB 2, Gel 3. AGM's 100 % anchor is 12.85 V; EFB's is 12.68 V.
    expect(OCV_TABLE[Chemistry.AGM][4]).toBeCloseTo(12.85, 9);
    expect(OCV_TABLE[Chemistry.EFB][4]).toBeCloseTo(12.68, 9);
    expect(OCV_TABLE[Chemistry.EFB]).toEqual([11.92, 12.09, 12.27, 12.48, 12.68]);
  });

  test('every chemistry has five strictly ascending points', () => {
    for (const chem of [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB, Chemistry.Gel]) {
      const t = OCV_TABLE[chem];
      expect(t).toHaveLength(5);
      for (let i = 1; i < t.length; i++) expect(t[i]).toBeGreaterThan(t[i - 1]);
    }
  });

  test('the tempco is the research value, positive', () => {
    expect(OCV_TEMPCO_V_PER_C).toBeCloseTo(0.0013, 9);
    expect(OCV_TEMPCO_V_PER_C).toBeGreaterThan(0);
  });

  test('70 % flooded is 12.408 V at 25 C - the SOH admission voltage, tightened from 12.36', () => {
    expect(ocvFromSoc(0.70, Chemistry.Flooded, 25)).toBeCloseTo(12.408, 3);
  });

  test('ocvFromSoc is the exact inverse, temperature included', () => {
    for (const chem of [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB, Chemistry.Gel]) {
      for (const soc of [0, 0.1, 0.25, 0.5, 0.7, 0.75, 0.9, 1]) {
        for (const t of [-10, 25, 45]) {
          expect(socFromOcv(ocvFromSoc(soc, chem, t), chem, t)).toBeCloseTo(soc, 9);
        }
      }
    }
  });
});

describe('an unknown chemistry is refused, never silently Flooded', () => {
  // ⚠️ A FLOODED NUMBER FOR AN AGM BATTERY IS A WRONG NUMBER THAT LOOKS RIGHT.
  // The DB check constraint, the barcode mapper and decodeConfig guard their
  // own boundaries; this is the last line, and it throws rather than guesses.
  test('socFromOcv throws RangeError', () => {
    expect(() => socFromOcv(12.4, 5 as Chemistry)).toThrow(RangeError);
    expect(() => socFromOcv(12.4, -1 as Chemistry)).toThrow(RangeError);
    expect(() => socFromOcv(12.4, 1.5 as Chemistry)).toThrow(RangeError);
    expect(() => ocvFromSoc(0.5, 4 as Chemistry)).toThrow(RangeError);
  });
  test('isChemistry is the guard callers use', () => {
    expect([0, 1, 2, 3].every(isChemistry)).toBe(true);
    expect([4, 5, -1, 0.5, NaN, null, undefined, '0'].some(isChemistry)).toBe(false);
  });
});

describe('the superseded CDR line survives only as a labelled comparison', () => {
  test('socFromOcvCdrLine is the old 11.82-12.80 V line', () => {
    expect(socFromOcvCdrLine(11.82)).toBeCloseTo(0, 9);
    expect(socFromOcvCdrLine(12.80)).toBeCloseTo(1, 9);
    expect(socFromOcvCdrLine(12.31)).toBeCloseTo(0.5, 9);
    // Lukesmobile's anchor on the old line - the 82.6 % the board showed.
    expect(socFromOcvCdrLine(12.6295) * 100).toBeCloseTo(82.6, 1);
  });
  test('methods.ts no longer carries its own copy of the curve', () => {
    expect((methods as Record<string, unknown>).socFromOcv).toBeUndefined();
  });
});
