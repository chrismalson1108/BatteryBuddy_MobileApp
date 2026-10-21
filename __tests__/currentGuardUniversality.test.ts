/**
 * The current plausibility guard (plan B4.7 SOC-2; src/domain/plausibility.ts, the firmware's
 * src/CurrentGuard.h) across B2.3's synthetic batteries and vehicles - CCA 300-1000, 35-100 Ah, flooded / AGM /
 * EFB, the camry, quiet, chatty and smart-alternator profiles, cold to hot - each with the 10-18 rail fault
 * injected (faults.ts RAIL: one logged row and the cranks in a window at +1,200 A).
 *
 * The rules hold no rating and no chemistry, so universality is a property, not a fit: no genuine logged row
 * of any battery is refused, and every injected rail row is; the crank gate (firmware 0.34.0 and the app's
 * admission) refuses exactly the railed records. SYNTHETIC: a property check over batteries the real data
 * does not contain, not accuracy evidence. The firmware's own sweep (test/currentguard_vectors.cpp) covers
 * the 50/100/200 uOhm shunts at conversion level.
 */
import { Chemistry } from '../src/device/contract';
import { isImplausibleCurrentSample } from '../src/domain/plausibility';
import { isAdmissibleCrankRecord } from '../src/domain/crankAdmission';
import { makeBattery } from '../test-support/synth/battery';
import { asFixture, makeScenario, DEFAULT_START_S } from '../test-support/synth/scenario';
import { crankGate, type VehicleProfileId } from '../test-support/synth/vehicle';
import { DQ_BITS } from '../test-support/backtest/types';

jest.setTimeout(120_000);

const CASES: { cca: number; ah: number; chem: Chemistry; vehicle: VehicleProfileId; minC: number }[] = [
  { cca: 300, ah: 35, chem: Chemistry.Flooded, vehicle: 'quiet', minC: -15 },
  { cca: 450, ah: 45, chem: Chemistry.AGM, vehicle: 'camry', minC: 0 },
  { cca: 640, ah: 50, chem: Chemistry.Flooded, vehicle: 'camry', minC: 15 },
  { cca: 700, ah: 70, chem: Chemistry.EFB, vehicle: 'smart-alt', minC: 5 },
  { cca: 850, ah: 80, chem: Chemistry.AGM, vehicle: 'chatty', minC: 25 },
  { cca: 1000, ah: 100, chem: Chemistry.Flooded, vehicle: 'smart-alt', minC: -5 },
];

describe('the current guard over synthetic batteries and vehicles, with the rail fault injected', () => {
  it.each(CASES.map((c, k) => [`${c.cca} CCA / ${c.ah} Ah / chem ${c.chem} / ${c.vehicle} / ${c.minC} C`, c, k]))(
    '%s: no genuine row refused, every rail row refused, the railed cranks rejected', (_label, c, k) => {
      const kase = c as typeof CASES[number];
      const seed = 4700 + (k as number);
      const h = (x: number) => DEFAULT_START_S + Math.round(x * 3600);
      const sc = makeScenario({
        battery: makeBattery({ cca: kase.cca, ah: kase.ah, chem: kase.chem, seed }),
        vehicle: kase.vehicle,
        climate: { label: `min ${kase.minC}`, minC: kase.minC, ampC: 12, tzOffsetH: -5, dailyJitterC: 1 },
        days: 4, drivesPerDay: 2, seed, firmware: '0.34.0',
        faults: [{ kind: 'RAIL', atS: h(30), cranksFromS: h(24), cranksToS: h(48) }],
      });
      const fx = asFixture(sc.fixture);
      const railRows = fx.samples.filter((r) => (r.dq & DQ_BITS.RAIL) !== 0);
      const refused = fx.samples.filter((r) => isImplausibleCurrentSample(r.volts, r.amps, 100));
      expect(railRows.length).toBeGreaterThanOrEqual(1);
      // Exactly the injected rows: nothing a real battery, drive, wake or charge produced.
      expect(refused.map((r) => r.epoch_s)).toEqual(railRows.map((r) => r.epoch_s));
      expect(fx.samples.length).toBeGreaterThan(1000);
      // The cranks: the railed ones are current INTO the battery for both gates; every other one is kept.
      const railed = fx.cranks.filter((x) => x.ctx.railFault);
      expect(railed.length).toBeGreaterThanOrEqual(1);
      for (const x of fx.cranks) {
        const fw = crankGate(x.iAtVmin as number, x.vRest, x.vMin);
        expect([x.seq, fw]).toEqual([x.seq, x.ctx.railFault ? 'charge-not-draw' : null]);
        expect([x.seq, isAdmissibleCrankRecord(x)]).toEqual([x.seq, !x.ctx.railFault]);
      }
    });
});
