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
    expect(ocv.match(/chargingVolts = CHARGING_VOLTS/g)).toHaveLength(2);
    const contract = readFileSync(join(__dirname, '..', 'src', 'device', 'contract.ts'), 'utf8');
    const fn = contract.slice(contract.indexOf('export function telemetryFlagsForCarState'));
    expect(fn.slice(0, fn.indexOf('\n}\n'))).not.toMatch(/13\.2/);
  });

  test("the Unknown-state fallback is strictly above the threshold, as the firmware's", () => {
    expect(telemetryFlagsForCarState(CarState.Unknown, 13.2)).toBe(TFlag.AT_REST);
    expect(telemetryFlagsForCarState(CarState.Unknown, 13.25)).toBe(TFlag.CHARGING | TFlag.ENGINE_RUNNING);
  });
});
