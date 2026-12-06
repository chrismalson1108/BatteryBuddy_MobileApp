/**
 * State-of-charge invariants: the integrator, the rest clock, the OCV
 * bookkeeping and the unzeroed-channel caveat. Split by describe block,
 * verbatim, out of estimation.test.ts (B0.2 SEAMS).
 */

import { Chemistry } from '../src/device/contract';
import {
  initialSocState,
  stepSoc,
  shouldRecordOcv,
} from '../src/domain/socEstimation';
import { REST, ocvFromSoc, socFromOcv } from '../src/domain/chemistry';

const CHEM = Chemistry.Flooded;

describe('state of charge', () => {
  it('reads a rested battery straight off the OCV curve', () => {
    expect(socFromOcv(12.7, Chemistry.Flooded)).toBeCloseTo(1, 1);
    // RE-PINNED 2026-10-01 (D1): the probe was 12.1 V -> 0.5 on the unsourced
    // table. On the BCI table 12.1 V is 0.306 and 50 % is 12.24 V, so the
    // probe moved to the table's own midpoint rather than the expectation
    // being widened. See __tests__/ocvSocVectors.test.ts for the full set.
    expect(socFromOcv(12.24, Chemistry.Flooded)).toBeCloseTo(0.5, 1);
    expect(socFromOcv(12.1, Chemistry.Flooded)).toBeCloseTo(0.306, 2);
  });

  it('does not read an AGM battery on the flooded curve', () => {
    // AGM rests higher at the same charge, so a flooded table applied to an
    // AGM battery reads HIGH: 12.7 V is 100 % flooded and 85.7 % AGM.
    expect(socFromOcv(12.7, Chemistry.AGM)).toBeLessThan(socFromOcv(12.7, Chemistry.Flooded));
  });

  it('round-trips OCV ↔ SoC', () => {
    for (const soc of [0.2, 0.5, 0.8, 1.0]) {
      expect(socFromOcv(ocvFromSoc(soc, CHEM), CHEM)).toBeCloseTo(soc, 2);
    }
  });

  it('discharges the integrator when current flows out', () => {
    let s = initialSocState(0.8, 0.9);
    for (let i = 0; i < 60; i++) {
      s = stepSoc(s, { volts: 12.4, amps: -10, tempC: 25, tempValid: true, dtSeconds: 60, chemistry: CHEM, capacityAh: 60 });
    }
    expect(s.soc).toBeLessThan(0.8);
    expect(s.soc).toBeGreaterThan(0.5);
  });

  it('does not credit a full amp-hour for every amp-hour pushed in', () => {
    // Lead-acid charge acceptance is well under 100%; ignoring it makes the
    // estimate drift optimistic, which is the dangerous direction.
    const chargeIn = stepSoc(initialSocState(0.5, 0.9), {
      volts: 14.2, amps: 10, tempC: 25, tempValid: true, dtSeconds: 3600, chemistry: CHEM, capacityAh: 60,
    });
    const idealGain = 10 / 60;
    expect(chargeIn.soc - 0.5).toBeLessThan(idealGain);
  });

  it('will not trust an OCV reading taken before the battery has rested', () => {
    // Immediately after a heavy draw the terminals read low; correcting to that
    // would import the surface-charge error straight into the estimate.
    const s = stepSoc(initialSocState(0.9, 0.9), {
      volts: 11.9, amps: 0, tempC: 25, tempValid: true, dtSeconds: 60, chemistry: CHEM, capacityAh: 60,
    });
    expect(s.restedSeconds).toBeLessThan(REST.minSeconds);
    expect(s.soc).toBeGreaterThan(0.85);
  });

  it('pulls toward the OCV reading once the battery is genuinely settled', () => {
    let s = initialSocState(0.9, 0.5);
    // Sit quiet for well past the settling window at an OCV meaning ~50%.
    for (let i = 0; i < 400; i++) {
      s = stepSoc(s, { volts: 12.1, amps: 0.0, tempC: 25, tempValid: true, dtSeconds: 60, chemistry: CHEM, capacityAh: 60 });
    }
    expect(s.restedSeconds).toBeGreaterThan(REST.goodSeconds);
    expect(s.soc).toBeLessThan(0.7);
  });

  it('loses confidence as the integrator runs unanchored', () => {
    let s = initialSocState(0.8, 0.9);
    for (let i = 0; i < 200; i++) {
      s = stepSoc(s, { volts: 12.5, amps: -2, tempC: 25, tempValid: true, dtSeconds: 300, chemistry: CHEM, capacityAh: 60 });
    }
    expect(s.confidence).toBeLessThan(0.9);
  });
});

describe('stepSoc will not read the alternator rail as an open-circuit voltage', () => {
  const base = { tempC: 25, tempValid: true, dtSeconds: 60, chemistry: CHEM, capacityAh: 60 };
  // 14.4 V at 0.3 A: a full battery on a running engine. |amps| < 0.5 passes
  // the current test on its own, which is all `quiet` used to be.
  const running = { volts: 14.4, amps: 0.3, ...base };

  it('does not accumulate rest time while the engine is running', () => {
    let s = initialSocState(0.5);
    for (let i = 0; i < 200; i++) s = stepSoc(s, { ...running, engineRunning: true, charging: true });
    expect(s.restedSeconds).toBe(0);
  });

  it('still rests normally with the engine off', () => {
    let s = initialSocState(0.5);
    for (let i = 0; i < 200; i++) s = stepSoc(s, { ...running, volts: 12.6, amps: 0.01 });
    expect(s.restedSeconds).toBeGreaterThan(0);
  });
});

/**
 * ⚠️ OCV IS THE ONLY DIRECT READ OF STATE OF CHARGE THIS PRODUCT HAS, and the
 * window in which it can be taken is not reproducible — the battery has to
 * actually be rested. These pin the bound, because a parked car rests for days
 * while telemetry arrives twice a second: unbounded this writes ~170,000
 * near-identical rows a day.
 */
describe('shouldRecordOcv', () => {
  const H = 3600;

  it('refuses a reading taken before the battery has settled', () => {
    // Below REST.minSeconds the voltage is still relaxing and is not an OCV.
    expect(shouldRecordOcv(null, { epochS: 1000, restedS: 60 })).toBe(false);
    expect(shouldRecordOcv(null, { epochS: 1000, restedS: 29 * 60 })).toBe(false);
    expect(shouldRecordOcv(null, { epochS: 1000, restedS: 31 * 60 })).toBe(true);
  });

  it('bounds the rate against what is already stored', () => {
    const last = { epochS: 10_000, restedS: 2 * H };
    expect(shouldRecordOcv(last, { epochS: 10_000 + 60, restedS: 2 * H + 60 })).toBe(false);
    expect(shouldRecordOcv(last, { epochS: 10_000 + H, restedS: 3 * H })).toBe(true);
  });

  it('lets a much better-rested reading supersede a recent one', () => {
    // 30 min of quiet is usable; 4 hours is settled. Waiting out the cooldown
    // would keep the relaxing reading and discard the good one.
    const last = { epochS: 10_000, restedS: 31 * 60 };
    expect(shouldRecordOcv(last, { epochS: 10_600, restedS: 4 * H })).toBe(true);
    // ...but only when it is genuinely better, not merely later.
    expect(shouldRecordOcv(last, { epochS: 10_600, restedS: 40 * 60 })).toBe(false);
  });

  it('does not write a row per frame on a car parked for a week', () => {
    // The real shape: one reading a second for seven days, rest time climbing.
    let last: { epochS: number; restedS: number } | null = null;
    let written = 0;
    for (let s = 0; s < 7 * 24 * H; s += 1) {
      const cand = { epochS: s, restedS: s };
      if (shouldRecordOcv(last, cand)) { last = cand; written++; }
    }
    // Hourly after the first, plus the early supersessions while rest doubles.
    expect(written).toBeLessThan(200);
    expect(written).toBeGreaterThan(100);
  });
});

/**
 * ⚠️ HOUSED HERE BECAUSE parasitic.test.ts BELONGS TO ANOTHER LANE. The
 * helpers are in src/domain/currentCaveat.ts; a dedicated test file is the
 * natural home once file ownership allows it.
 */
describe('the unzeroed-channel caveat on every amp and amp-hour surface (W1-079)', () => {
  // Chris's live board: devices.zeroed is not set and Config reports NEVER
  // SET. ParkedDrawCard refused a verdict with a 'Not calibrated' pill while
  // LiveCard, two cards up, coloured the SAME channel's 97 mA amber and said it
  // was 'drawing with everything off'. Trips printed amp-hours to two decimals
  // from a channel with a +/-200 mA offset. (E52, 2026-12-05: ParkedDrawCard
  // and every parked-draw figure have since been removed.)
  const { currentCaveat, fmtChargeAh } = require('../src/domain/currentCaveat');

  it('names the offset for an unzeroed (0) and an unknown (null/undefined) board', () => {
    // RE-PINNED by B3.4 (plan TEM-6(3)): the figure is generated from
    // bands.ts currentOffsetBandA, never the old fixed "200 mA"; the full
    // pins are in currentCaveat.test.ts.
    for (const z of [0, null, undefined, false]) {
      const s = currentCaveat(z);
      expect(s).toMatch(/can be out by up to \d+(\.\d+)? (mA|A) either way/);
      expect(s).not.toMatch(/200 mA/);
      expect(s).toMatch(/never been zeroed/);
      expect(s).toMatch(/cable off the busbar/);
    }
  });
  it('is null once the channel has been zeroed (1 / true)', () => {
    expect(currentCaveat(1)).toBeNull();
    expect(currentCaveat(true)).toBeNull();
  });
  it('fmtChargeAh gives one decimal unzeroed and two zeroed', () => {
    expect(fmtChargeAh(0.0667, 0)).toBe('0.1');
    expect(fmtChargeAh(0.0667, 1)).toBe('0.07');
    expect(fmtChargeAh(0.0667, null)).toBe('0.1');
    expect(fmtChargeAh(-1.234, true)).toBe('-1.23');
  });
  it('[source-text] LiveCard never accuses: an instant reading with its band, the caveat, no drain verdict (RE-PINNED by B4.1)', () => {
    // RE-PINNED by B4.1 (plan TEM-5): this pinned the zeroed + quiescent gate
    // on LiveCard's "drawing with everything off" accusation. The plan removes
    // the accusation on every board ("LiveCard shows 'instant reading, N mA
    // (not a verdict)' with the band. It has no colour and no 'drawing with
    // everything off' claim"), so the pin is now that it stays removed, that
    // the caveat is still generated, and that the temperature it is banded at
    // comes through the B1.6 gate (B3.4 hand-off), never telemetry.tempC.
    // The rendered behaviour is pinned in screens.smoke.test.tsx.
    const fs = require('fs');
    const src = fs.readFileSync(require.resolve('../src/app/vehicle/[id].tsx'), 'utf8');
    const live = src.slice(src.indexOf('function LiveCard('), src.indexOf('export function CrankCard('));
    expect(live).not.toMatch(/drainConcern/);
    expect(live).not.toMatch(/drawing with everything off/);
    expect(live).toMatch(/liveCurrentText\(/);
    expect(live).toMatch(/currentCaveat\(/);
    expect(live).toMatch(/zeroDriftCaveat\(/);
    expect(live).not.toMatch(/telemetry\.tempC\s*[,)]/);
    expect(src).toMatch(/<LiveCard[^>]*zeroed=/);
    expect(src).toMatch(/<LiveCard[^>]*tempC=\{liveTempC\}/);
  });
  it('[source-text] LiveCard\'s altBad uses the temperature-compensated floor, not the flat 13.6 V (R4)', () => {
    // Same reasoning as the alert this mirrors (domain/alerts.ts
    // alternatorLowFloorV, pinned directly in alerts.test.ts) - a render
    // harness would duplicate that coverage for a one-line expression, so
    // this is pinned in the source instead, until APP-TEST-2's harness exists.
    const fs = require('fs');
    const src = fs.readFileSync(require.resolve('../src/app/vehicle/[id].tsx'), 'utf8');
    const live = src.slice(src.indexOf('function LiveCard('));
    // RE-PINNED by B4.1 (B3.4 hand-off): the floor takes the GATED temperature (the card's tempC prop,
    // null unless the B1.6 live gate says it is a measurement), so a stuck high reading cannot lower it.
    expect(live).toMatch(/alternatorLowFloorV\(tempC\)/);
    expect(live).not.toMatch(/volts < ALTERNATOR_OK\.min/);
  });
});
