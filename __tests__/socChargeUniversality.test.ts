/**
 * Universality of the phone count's band on B2.3's synthetic batteries (plan B3.2 "Synthetic Monte Carlo",
 * with amendment C13). SYNTHETIC, MODEL-CONDITIONAL: none of this is field evidence, and in-box coverage is
 * never quoted as evidence (C13) - the generator's boxes are the bands' boxes. What gives the check power:
 *  - the offsets are drawn from the two REAL parked-offset fits (noise.ts drawOffset), not "within the band";
 *  - an out-of-box stratum (K 4.3-6 mV/°C, derate 0.30/0.55, offset slope x1.5, relaxation tau x2) is reported
 *    apart and must be capped, withheld or visibly lower, never silently in-band;
 *  - a power mutation (every band x 0.5) must FAIL the coverage bar;
 *  - the median half-width is reported beside every coverage figure.
 *
 * The histories: 7 days each, CCA 300-1000, Ah 35-100 (CCA/Ah inside the generator's 3-28), flooded / AGM /
 * EFB, a seasonal mean -20..40 °C with ±10 °C diurnal, two vehicle profiles, 1-2 drives a day with skipped
 * days (so 12-hour parks happen), offsets unzeroed or zeroed at 25 °C. The phone counts connected throughout,
 * re-anchoring only at 12 h of quiet it watched (SOC-7). Scored: every hour the count is anchored and its
 * figure is not withheld, against the generator's true SoC.
 *
 * The gate runs B32_MC_GATE_N histories (default 48: 40 in-box, 8 out-of-box, ~17 %); B32_MC_N=2000 runs the
 * plan's full 2,000 offline (B32_DUMP_MC writes the numbers).
 */
import * as fs from 'fs';
import { Chemistry } from '../src/device/contract';
import { initialSocState, stepSoc, type SocState } from '../src/domain/socEstimation';
import { phoneCountQualified } from '../src/domain/socCharge';
import { CHARGING_VOLTS } from '../src/device/contract';
import { LOG_GAP_S } from '../src/domain/restClock';
import { makeBattery, CCA_PER_AH_BOX } from '../test-support/synth/battery';
import { asFixture, makeScenario, type Scenario } from '../test-support/synth/scenario';
import { makeRng } from '../test-support/synth/noise';

const N = Number(process.env.B32_MC_N ?? process.env.B32_MC_GATE_N ?? 48);
const OUT_FRACTION = 1 / 6;
const DUMP = process.env.B32_DUMP_MC;

interface Score {
  seed: number; stratum: 'in-box' | 'out-of-box'; calibrated: boolean; cca: number; ah: number; chem: Chemistry; meanC: number;
  scored: number; covered: number; coveredHalf: number; halfWidths: number[]; overCover: number[];
  tiers: Record<string, number>; withheldHours: number; anchoredHours: number; confirmedBad: number;
  /** Hours whose figure carried the 'uncalibrated-volts' cap. */
  uncalCapped: number;
}

/** One history, drawn deterministically from `seed`. Retries a draw the generator's thermal pre-flight refuses. */
function history(seed: number, outOfBox: boolean): { sc: Scenario; meta: Pick<Score, 'cca' | 'ah' | 'chem' | 'meanC'> } {
  let lastErr = '';
  for (let attempt = 0; attempt < 8; attempt++) {
    const r = makeRng(seed * 101 + attempt);
    const ah = Math.round(r.uniform(35, 100));
    const ccaLo = Math.max(300, CCA_PER_AH_BOX.lo * ah);
    const ccaHi = Math.min(1000, CCA_PER_AH_BOX.hi * ah);
    const cca = Math.round(r.uniform(ccaLo, ccaHi));
    const chem = r.pick([Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB]);
    // A retry after a thermal refusal narrows the draw from both ends (the generator refuses -30 / +70 °C worst cases).
    const meanC = r.uniform(-20 + 2 * attempt, 40 - 6 * attempt);
    try {
      const battery = makeBattery({ cca, ah, chem, seed, stratum: outOfBox ? 'out-of-box' : 'in-box' });
      const zeroed = r.uniform(0, 1) < 0.3;
      const sc = makeScenario({
        battery, vehicle: r.pick(['quiet', 'camry'] as const),
        climate: { label: `mean ${meanC.toFixed(0)}`, minC: meanC - 10, ampC: 20, tzOffsetH: -5, dailyJitterC: 1.5 },
        days: 7, drivesPerDay: r.pick([1, 2]), skipDayP: 0.3, seed, initialSoc: r.uniform(0.4, 0.95),
        offset: zeroed
          ? { kind: 'zeroed', fit: r.pick(['733a', 'falcon'] as const), zeroTempC: 25, itc: false, slopeScale: outOfBox ? 1.5 : 1 }
          : { kind: 'unzeroed', fit: r.pick(['733a', 'falcon'] as const), slopeScale: outOfBox ? 1.5 : 1 },
        relaxTauScale: outOfBox ? 2 : 1,
      });
      return { sc, meta: { cca, ah, chem, meanC } };
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      lastErr = String(e);
    }
  }
  throw new Error(`no admissible history for seed ${seed}: ${lastErr}`);
}

/** The phone counting connected through the history; each hour, its figure against the true SoC. */
function score(seed: number, outOfBox: boolean, calibrated = false): Score {
  const { sc, meta } = history(seed, outOfBox);
  const fx = asFixture(sc.fixture);
  const rows = fx.samples;
  const truth = sc.truth.samples.soc;
  const zeroed = sc.truth.offset.kind === 'zeroed';
  const cal = { deviceId: fx.header.device, shuntMicroOhm: 100, zeroed, zeroTempC: zeroed ? sc.truth.offset.zeroTempC : null };
  const battery = { rated_ah: meta.ah, rated_cca: meta.cca };
  let s: SocState = initialSocState();
  const out: Score = {
    seed, stratum: outOfBox ? 'out-of-box' : 'in-box', calibrated, ...meta, scored: 0, covered: 0, coveredHalf: 0, halfWidths: [], overCover: [],
    tiers: {}, withheldHours: 0, anchoredHours: 0, confirmedBad: 0, uncalCapped: 0,
  };
  let nextHour = Math.ceil(rows[0].epoch_s / 3600) * 3600;
  for (let k = 0; k < rows.length; k++) {
    const r = rows[k];
    const dt = k > 0 ? r.epoch_s - rows[k - 1].epoch_s : 0;
    const a = Number.isFinite(r.amps) ? (r.amps as number) : 0;
    const v = r.volts as number;
    s = stepSoc(s, {
      volts: v, amps: a, tempC: r.temp_c ?? NaN, tempValid: r.temp_c != null && Number.isFinite(r.temp_c), dtSeconds: dt > 0 && dt <= LOG_GAP_S ? dt : 0,
      chemistry: meta.chem, capacityAh: meta.ah, counterCapacityAh: meta.ah, engineRunning: v >= CHARGING_VOLTS, charging: v >= CHARGING_VOLTS,
      nowS: r.epoch_s, shuntMicroOhm: 100, voltsCalibrated: calibrated,
    });
    if (r.epoch_s < nextHour || !sc.truth.samples.generated[k]) continue;
    nextHour += 3600;
    if (!s.count?.anchored) continue;
    out.anchoredHours++;
    const q = phoneCountQualified(s, { battery, cal, chem: meta.chem });
    out.tiers[q.tier] = (out.tiers[q.tier] ?? 0) + 1;
    if (q.caps.includes('uncalibrated-volts')) out.uncalCapped++;
    // Confirmed needs a 12-hour anchor, calibrated volts, a valid temperature and resolved terms; the beyond-12 h
    // term is unresolved (and the main run's board is uncalibrated), so any Confirmed (or Good) is a fault.
    if (q.tier === 'confirmed' || q.tier === 'good') out.confirmedBad++;
    if (q.tier === 'withheld' || q.value == null) { out.withheldHours++; continue; }
    const t = truth[k] * 100;
    const lo = q.lo!;
    const hi = q.hi!;
    const half = Math.max(q.value - lo, hi - q.value);
    out.scored++;
    out.halfWidths.push(half);
    if (t >= lo - 1e-9 && t <= hi + 1e-9) {
      out.covered++;
      const err = Math.abs(q.value - t);
      out.overCover.push(err > 0 ? half / err : Infinity);
    }
    // The power mutation: every band halved about its value.
    if (t >= q.value - 0.5 * (q.value - lo) - 1e-9 && t <= q.value + 0.5 * (hi - q.value) + 1e-9) out.coveredHalf++;
  }
  return out;
}

const median = (xs: number[]) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};

describe('the phone count\'s band on synthetic batteries across ratings, chemistries and climates (synthetic, model-conditional)', () => {
  const nOut = Math.max(1, Math.round(N * OUT_FRACTION));
  const scores: Score[] = [];
  /** The out-of-box histories again with the voltage gain calibrated, so the Rough ceiling is not the uncalibrated cap's. */
  const scoresCal: Score[] = [];
  beforeAll(() => {
    for (let i = 0; i < N; i++) scores.push(score(1000 + i, i >= N - nOut));
    for (let i = N - nOut; i < N; i++) scoresCal.push(score(1000 + i, true, true));
    if (DUMP) fs.writeFileSync(DUMP, JSON.stringify(scores.map((x) => ({ ...x, halfWidths: undefined, overCover: undefined, medianHalf: median(x.halfWidths) })), null, 1));
  }, Math.max(120_000, N * 2_400));
  const pool = (stratum: Score['stratum']) => {
    const xs = scores.filter((x) => x.stratum === stratum);
    const scored = xs.reduce((a, x) => a + x.scored, 0);
    return {
      n: xs.length, scored, coverage: scored ? xs.reduce((a, x) => a + x.covered, 0) / scored : NaN,
      halfCoverage: scored ? xs.reduce((a, x) => a + x.coveredHalf, 0) / scored : NaN,
      medianHalf: median(xs.flatMap((x) => x.halfWidths)), overCover: median(xs.flatMap((x) => x.overCover)),
      withheld: xs.reduce((a, x) => a + x.withheldHours, 0), anchored: xs.reduce((a, x) => a + x.anchoredHours, 0),
      ratings: xs.map((x) => [x.cca, x.ah]),
    };
  };

  test('the draws span the box: CCA 300-1000, Ah 35-100, three chemistries, mean temperature -20..40 °C', () => {
    const inBox = scores.filter((x) => x.stratum === 'in-box');
    expect(Math.min(...inBox.map((x) => x.cca))).toBeLessThan(450);
    expect(Math.max(...inBox.map((x) => x.cca))).toBeGreaterThan(800);
    expect(Math.min(...inBox.map((x) => x.ah))).toBeLessThan(50);
    expect(Math.max(...inBox.map((x) => x.ah))).toBeGreaterThan(80);
    expect(new Set(inBox.map((x) => x.chem)).size).toBe(3);
    expect(Math.min(...inBox.map((x) => x.meanC))).toBeLessThan(0);
    expect(Math.max(...inBox.map((x) => x.meanC))).toBeGreaterThan(20);
  });

  test('in-box: at least 95 % of the scored hourly true SoC lies inside the band (reported with the median half-width; not evidence, C13)', () => {
    const p = pool('in-box');
    // eslint-disable-next-line no-console
    if (DUMP) console.log('in-box', JSON.stringify({ ...p, ratings: undefined }));
    expect(p.scored).toBeGreaterThan(100);
    expect(p.coverage).toBeGreaterThanOrEqual(0.95);
    expect(p.medianHalf).toBeGreaterThan(5);
    expect(p.overCover).toBeGreaterThan(1);
  });

  test('never Confirmed (nor Good) without a 12-hour anchor, calibrated volts, a valid temperature and resolved terms', () => {
    expect([...scores, ...scoresCal].reduce((a, x) => a + x.confirmedBad, 0)).toBe(0);
  });

  test('the power mutation (every band x 0.5) fails the 95 % bar: the bar has teeth', () => {
    expect(pool('in-box').halfCoverage).toBeLessThan(0.95);
  });

  test('out-of-box (C13: K 4.3-6 mV/°C, derate 0.30/0.55, offset slope x1.5, relaxation tau x2): capped, withheld or visibly lower, never silently in-band', () => {
    const o = pool('out-of-box');
    const i = pool('in-box');
    // eslint-disable-next-line no-console
    if (DUMP) console.log('out-of-box', JSON.stringify({ ...o, ratings: undefined }));
    expect(o.n).toBeGreaterThan(0);
    // Every out-of-box figure that was shown is capped at Rough or below (no tier above it on this board).
    // ⚠️ CHECKED CALIBRATED TOO (B3.2 review round 2): on the uncalibrated board the 'uncalibrated-volts' cap
    // alone holds every figure at Rough, in-box or not, so that half of the check could not fail. With the
    // gain calibrated the cap is gone (asserted), and Rough-or-below has to come from the band itself.
    expect(scoresCal.length).toBe(o.n);
    expect(scoresCal.reduce((a, x) => a + x.uncalCapped, 0)).toBe(0);
    expect(scoresCal.reduce((a, x) => a + x.anchoredHours - x.withheldHours, 0)).toBeGreaterThan(0);
    for (const x of [...scores.filter((s) => s.stratum === 'out-of-box'), ...scoresCal]) {
      expect(x.tiers.confirmed ?? 0).toBe(0);
      expect(x.tiers.good ?? 0).toBe(0);
      expect(x.tiers.estimated ?? 0).toBe(0);
    }
    // And its coverage is reported apart; if it is not lower, its figures are withheld more often or wider.
    const lower = o.scored === 0 || o.coverage < i.coverage;
    const withheldMore = o.anchored > 0 && o.withheld / o.anchored > i.withheld / Math.max(1, i.anchored);
    const wider = o.medianHalf > i.medianHalf;
    expect(lower || withheldMore || wider).toBe(true);
  });
});
