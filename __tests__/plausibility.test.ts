/**
 * The current plausibility guard (plan B3.2 with B4.7's exact rules and constants, SOC-2): a sample the
 * guard refuses adds no charge to the phone's count and no amp-hours to a log-derived trip.
 *
 * Real-data pins here are IN-SAMPLE REGRESSION PINS (the rules were written knowing the 10-18 rail rows),
 * not accuracy evidence. B4.7 added the cross-repo equality test against firmware_vectors.json
 * `currentGuard` (the firmware's src/CurrentGuard.h constants as compiled) and the stored-waveform pins.
 */
import { CURRENT_GUARD, currentFullScaleA, currentVerdict, isImplausibleCurrentSample } from '../src/domain/plausibility';
import { deriveTrips, type LogPoint } from '../src/domain/trips';
import { isAdmissibleCrankRecord } from '../src/domain/crankAdmission';
import { GROUND_TEST_733A } from '../src/domain/dataQuality';
import { loadFixture } from '../test-support/backtest/load';
import FW from './fixtures/firmware_vectors.json';

describe('B4.7: the firmware guard and this one are the same guard (firmware_vectors.json currentGuard)', () => {
  const unhex = (h: string) => Uint8Array.from(h.match(/../g)!.map((b) => parseInt(b, 16)));
  const v = FW.vectors.currentGuard as { hex: string; fields: Record<string, number> };
  const b = unhex(v.hex);
  const dv = new DataView(b.buffer);
  const ORDER = ['railFrac', 'rFloorOhm', 'ocvFloorV', 'ocvCeilV', 'noiseA', 'adcFsrV', 'ampGain'] as const;

  test('29 bytes: seven float32 constants then the blanking count, emitted by the firmware', () => {
    expect(b.length).toBe(29);
    expect(b[28]).toBe(8);                       // iguard::kBlankConversions
    expect(v.fields.blankConversions).toBe(8);
  });

  test.each(ORDER.map((k, i) => [k, i]))('%s: the firmware\'s float32 is Math.fround of CURRENT_GUARD', (k, i) => {
    const fw = dv.getFloat32((i as number) * 4, true);
    expect(fw).toBe(Math.fround(CURRENT_GUARD[k as typeof ORDER[number]]));
    expect(v.fields[k as string]).toBe(CURRENT_GUARD[k as typeof ORDER[number]]);
  });

  test('a moved app constant would fail: 0.96 is not the firmware\'s rail fraction', () => {
    expect(dv.getFloat32(0, true)).not.toBe(Math.fround(0.96));
    expect(Object.keys(CURRENT_GUARD).sort()).toEqual([...ORDER].sort());
  });
});

describe('the rules, in order (B4.7)', () => {
  test('the constants are B4.7\'s, exactly', () => {
    expect(CURRENT_GUARD).toEqual({ railFrac: 0.95, rFloorOhm: 0.001, ocvFloorV: 11.6, ocvCeilV: 13.1, noiseA: 5.0, adcFsrV: 1.2, ampGain: 10 });
    expect(currentFullScaleA(100)).toBeCloseTo(1200, 9);
    expect(currentFullScaleA(null)).toBeCloseTo(1200, 9);          // no shunt reported: 100 µΩ
    expect(currentFullScaleA(50)).toBeCloseTo(2400, 9);
  });

  test('1. a positive rail: amps >= 0.95 x full scale', () => {
    expect(currentVerdict(12.6, 1140, 100)).toBe('pos-rail');
    expect(currentVerdict(12.6, 1139.9, 100)).not.toBe('pos-rail');
    expect(currentVerdict(14.2, 2280, 50)).toBe('pos-rail');
  });

  test('2. a negative rail with no voltage collapse (11.96 V at 1200 A)', () => {
    expect(currentVerdict(11.96, -1140, 100)).toBe('neg-rail-no-collapse');
    expect(currentVerdict(11.95, -1140, 100)).toBe('accept');      // a real crank collapses the voltage
    expect(currentVerdict(8.1, -1200, 100)).toBe('accept');
    expect(currentVerdict(12.6, -1139, 100)).toBe('accept');
  });

  test('3. charge the battery could not accept: amps > max(5 A, (V - 11.6 V) / 1 mΩ)', () => {
    expect(currentVerdict(12.6, 5, 100)).toBe('accept');            // the 5 A noise floor
    expect(currentVerdict(11.0, 5.01, 100)).toBe('charge-implausible');
    expect(currentVerdict(14.2, 60, 100)).toBe('accept');           // (14.2 - 11.6) / 0.001 = 2600 A
    expect(currentVerdict(11.75, 150, 100)).toBe('accept');         // on the line (150 A at 11.75 V) is accepted
    expect(currentVerdict(11.75, 150.01, 100)).toBe('charge-implausible');
    // A missing voltage drops out of the max (fmaxf ignores NaN): only the 5 A floor is left.
    expect(currentVerdict(null, 6, 100)).toBe('charge-implausible');
    expect(currentVerdict(NaN, 4, 100)).toBe('accept');
  });

  test('4. otherwise accept; a missing current is accepted (nothing to integrate)', () => {
    expect(currentVerdict(12.5, -3, 100)).toBe('accept');
    expect(currentVerdict(12.5, null, 100)).toBe('accept');
    expect(isImplausibleCurrentSample(12.5, NaN, 100)).toBe(false);
  });
});

// ⚠️ THE 2026-10-18 GROUND TEST IS A SEPARATE CURRENT SETUP (plan D20 GROUND_TEST, PROVISIONAL:
// [2026-10-18T02:50Z, 2026-10-20T05:00Z), dataQuality.ts GROUND_TEST_733A). Every current figure below is
// split at that window: the rows and records inside it were measured with S- on the battery negative, so
// they are reported apart and are never the evidence for a pin on the normal setup. Every current here also
// carries the unzeroed-offset band (bands.ts); the guard's thresholds sit far outside it.
const inGroundTest = (epochTrueS: number) => epochTrueS >= GROUND_TEST_733A.lo && epochTrueS <= GROUND_TEST_733A.hi;

describe('real data (in-sample regression pins)', () => {
  const fx = loadFixture('441d644f733a_20260929_20261020');

  test('733a: exactly the two +1200 A rail rows of the 10-18 ground test are refused, none of the others', () => {
    const rows = fx.samples.filter((r) => r.amps != null && Number.isFinite(r.amps));
    const shunt = fx.calibration.find((c) => c.shunt_micro_ohm != null)?.shunt_micro_ohm ?? null;
    const refused = rows.filter((r) => isImplausibleCurrentSample(r.volts, r.amps, shunt));
    // True clock 10-18 02:56:44Z and 02:57:03Z (board 02:52:23 / 02:52:42), 11.478 V and 11.912 V.
    expect(refused.map((r) => [r.epoch_s, r.volts, r.amps])).toEqual([[1792292204, 11.478, 1200], [1792292223, 11.912, 1200]]);
    expect(refused.map((r) => currentVerdict(r.volts, r.amps, shunt))).toEqual(['pos-rail', 'pos-rail']);
    expect(rows.length - refused.length).toBe(rows.length - 2);
    expect(rows.length).toBeGreaterThan(87000);
    // Split at the provisional GROUND_TEST window: both refusals are inside it (the rail IS the ground
    // test); outside it, on the normal setup, 0 of 77,403 rows are refused.
    const inside = rows.filter((r) => inGroundTest(r.epoch_s));
    const outside = rows.filter((r) => !inGroundTest(r.epoch_s));
    expect([inside.length, outside.length]).toEqual([10030, 77403]);
    expect(refused.every((r) => inGroundTest(r.epoch_s))).toBe(true);
    expect(outside.filter((r) => isImplausibleCurrentSample(r.volts, r.amps, shunt))).toEqual([]);
  });

  test('7402 (the other board; in-sample regression pin, not evidence): exactly the one 0.003 V / +1084 A bench row is refused, every other row accepted', () => {
    // The plan's B4.7 acceptance "logs: ... the 1 bench row on 7402". The other board, firmware <= 0.22, no
    // ground test in its window. The row is flagged BENCH and RAIL in the dataset (dq 68 = 64 + 4), refused
    // by rule 3: +1084 A > max(5 A, (0.003 - 11.6) / 1 mΩ).
    const f2 = loadFixture('441d644f7402_20260925_20261002');
    const rows = f2.samples.filter((r) => r.amps != null && Number.isFinite(r.amps));
    const shunt = f2.calibration.find((c) => c.shunt_micro_ohm != null)?.shunt_micro_ohm ?? null;
    const refused = rows.filter((r) => isImplausibleCurrentSample(r.volts, r.amps, shunt));
    expect(rows.length).toBe(9651);
    expect(rows.filter((r) => inGroundTest(r.epoch_s))).toEqual([]);
    expect(refused.map((r) => [r.epoch_s, r.volts, r.amps, currentVerdict(r.volts, r.amps, shunt)]))
      .toEqual([[1790887516, 0.003, 1084, 'charge-implausible']]);
    expect(rows.length - refused.length).toBe(9650);
  });

  test('Lukesmobile\'s 04:40 drive: no row refused, and the trip\'s amp-hours are what they were', () => {
    const FX = require('./fixtures/lukesmobile_2026-10-02_drive.json') as { log: [number, number, number][]; cranks: [number, number][] };
    const log: LogPoint[] = FX.log.map(([e, v, a]) => ({ epoch_s: e, volts: v, amps: a, temp_c: 25, soc: null }));
    expect(log.filter((p) => isImplausibleCurrentSample(p.volts, p.amps, null))).toEqual([]);
    const trips = deriveTrips('L', log, FX.cranks.map(([seq, epochS]) => ({ seq, epochS })) as never);
    expect(trips.length).toBeGreaterThan(0);
    for (const t of trips) {
      expect(t.flaggedSamples).toBe(0);
      // The trapezoid as it was before the guard (every pair within MAX_GAP_S), recomputed independently.
      const run = log.filter((p) => p.epoch_s >= t.startedAt && p.epoch_s <= t.endedAt);
      let chg = 0, dsg = 0;
      for (let i = 1; i < run.length; i++) {
        const dt = run[i].epoch_s - run[i - 1].epoch_s;
        if (!(dt > 0 && dt <= 300)) continue;
        const a = (run[i].amps + run[i - 1].amps) / 2;
        if (a >= 0) chg += a * dt; else dsg += a * dt;
      }
      expect(t.chargeAs).toBeCloseTo(chg, 9);
      expect(t.dischargeAs).toBeCloseTo(dsg, 9);
    }
  });
});

describe('real stored waveforms, both boards (B4.7; IN-SAMPLE REGRESSION PINS)', () => {
  // The B1.1 fixtures keep [-50, +500] ms of each stored waveform at full rate. The firmware guard judges
  // every conversion; these are the same samples the record kept around the dip.
  const boards = ['441d644f733a_20260929_20261020', '441d644f7402_20260925_20261002'];
  const fs = 1200;

  test('every point of every record the gate keeps is accepted; every rail point of #79-84 is refused', () => {
    // Kept records are split at the provisional GROUND_TEST window: 733a #85-94 are genuine starts measured
    // on the ground-test setup, so they are counted apart and the headroom is taken outside the window.
    const out = { recs: 0, pts: 0, minHead: Infinity }, gt = { recs: 0, pts: 0, minHead: Infinity, seqs: [] as number[] };
    let railPts = 0, railRefused = 0;
    const railSeqs: number[] = [];
    const refusedGenuine: [string, number, number, string][] = [];
    for (const name of boards) {
      const fx = loadFixture(name);
      for (const w of fx.waveforms) {
        const c = fx.cranks.find((k) => k.seq === w.seq);
        if (!c) continue;
        if (isAdmissibleCrankRecord(c)) {
          const bin = c.ctx.groundTest ? gt : out;
          expect(c.ctx.groundTest).toBe(inGroundTest(c.ctx.epochTrueS) && name.startsWith('441d644f733a'));
          bin.recs++;
          if (c.ctx.groundTest) gt.seqs.push(w.seq);
          for (let k = 0; k < w.v.length; k++) {
            bin.pts++;
            const verdict = currentVerdict(w.v[k], w.i[k], 100);
            if (verdict !== 'accept') refusedGenuine.push([name, w.seq, k, verdict]);
            if (w.i[k] > CURRENT_GUARD.noiseA) bin.minHead = Math.min(bin.minHead, Math.max(CURRENT_GUARD.noiseA, (w.v[k] - CURRENT_GUARD.ocvFloorV) / CURRENT_GUARD.rFloorOhm) - w.i[k]);
          }
        } else if (c.ctx.railFault) {
          railSeqs.push(w.seq);
          for (let k = 0; k < w.v.length; k++) {
            if (w.i[k] >= CURRENT_GUARD.railFrac * fs) {
              railPts++;
              if (currentVerdict(w.v[k], w.i[k], 100) === 'pos-rail') railRefused++;
            }
          }
        }
      }
    }
    expect(refusedGenuine).toEqual([]);
    expect(railSeqs.sort((a, b) => a - b)).toEqual([79, 80, 81, 82, 83, 84]);
    expect(railPts).toBeGreaterThan(0);
    expect(railRefused).toBe(railPts);
    // Outside the window (the normal setup): 76 kept records, 73 on 733a and 7402 #4, #9, #10.
    expect(out.recs).toBe(76);
    expect(out.pts).toBeGreaterThan(100000);
    expect(out.minHead).toBeGreaterThan(100);    // charge-side headroom above the 5 A floor, amps
    // Inside it, reported apart: the 10 genuine starts 733a #85-94, 0 points refused (asserted above).
    expect(gt.seqs).toEqual([85, 86, 87, 88, 89, 90, 91, 92, 93, 94]);
    expect(gt.pts).toBeGreaterThan(0);
  });
});

describe('trips: a refused row is skipped as a gap is, and counted (synthetic)', () => {
  test('a +1200 A row inside a drive adds nothing and is counted; the rest integrates as before', () => {
    const T = 1_800_000_000;
    const base: LogPoint[] = Array.from({ length: 30 }, (_, i) => ({ epoch_s: T + 10 * i, volts: 14.2, amps: 20, temp_c: 30, soc: null }));
    const clean = deriveTrips('D', base, [])[0];
    // (A trip's run holds only rows at the engine's rail, so the refused row is one at 14.2 V: rule 1.)
    const railed = deriveTrips('D', base.map((p, i) => (i === 10 ? { ...p, amps: 1200 } : p)), [])[0];
    expect(clean.flaggedSamples).toBe(0);
    expect(railed.flaggedSamples).toBe(1);
    // Two 10 s intervals touch the refused row; both are skipped (20 A x 20 s), never 1200 A x anything.
    expect(railed.chargeAs).toBeCloseTo(clean.chargeAs - 20 * 20, 9);
    expect(railed.peakChargeA).toBe(20);
    // A larger shunt moves the rail: the same 1200 A at 50 µΩ (2400 A full scale) on 14.2 V is accepted.
    const wide = deriveTrips('D', base.map((p, i) => (i === 10 ? { ...p, amps: 1200 } : p)), [], { shuntMicroOhm: 50 })[0];
    expect(wide.flaggedSamples).toBe(0);
  });
});
