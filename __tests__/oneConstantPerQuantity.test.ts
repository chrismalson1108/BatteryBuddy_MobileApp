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
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PARASITIC } from '../src/domain/chemistry';
import {
  PARASITIC_CONCERN_A, PARASITIC_ELEVATED_A, PARASITIC_NORMAL_A,
} from '../src/domain/parasitic';
import { MAX_OCV_SEED_AGE_S, seedSocFromOcv } from '../src/domain/estimation';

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
