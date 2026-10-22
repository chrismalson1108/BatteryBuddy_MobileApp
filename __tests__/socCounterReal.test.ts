/**
 * The SOC-7 phone count and the counter's band on the real 733a data (plan B3.2 "Validation and
 * acceptance": the real replays and the B2.6 anchor-policy replay in TypeScript).
 *
 * ⚠️ LABELS. Every number here is an IN-SAMPLE REGRESSION PIN on 733a (fixture 441d644f733a_20260929_20261020,
 * true clock): the band constants were set by people who had seen this car (B1.5's settling knots, 1.2 µV/°C),
 * so a coverage figure is a pin, not evidence, and C13 says it is close to vacuous anyway - the band is about
 * ±20 points a day. The median half-width is reported beside every coverage figure for that reason. Nothing
 * here may be quoted as accuracy.
 *
 * ⚠️ GROUND TEST (D20, provisional [2026-10-18T02:50Z, 2026-10-20T05:00Z)) is its own measurement setup: no
 * truth lies inside it, the counter's steps exclude it (plan 4.2 'charge'), and the faulted interval is
 * pinned as withheld. The current channel was never zeroed: every band carries the unzeroed offset term.
 *
 * Truths: socTruth (the CDR's 12-hour reading, D6: valid temperature only), 10 on 733a (#33-#82), all before
 * the ground test. The plan's "11 of 12" is restated on n = 10.
 */
import * as fs from 'fs';
import { loadFixture } from '../test-support/backtest/load';
import { bias, mean, pairedDiff, rms } from '../test-support/backtest/metrics';
import { runningMeanOfEarlierTruths } from '../test-support/backtest/baselines';
import { boardJumps, counterSteps, replayChargeHourly, replayCounter, type CounterAnchor } from '../test-support/backtest/replay';
import { boardOcvOf, harnessRows, primaryRestsReaching } from '../test-support/backtest/rests';
import { purposeMask } from '../test-support/backtest/exclusions';
import { socTruth, v12Truth } from '../test-support/backtest/truth';
import { CHARGING_VOLTS } from '../src/device/contract';
import { socFromOcv } from '../src/domain/chemistry';
import { chargeFigure, initialSocState, stepSoc } from '../src/domain/socEstimation';
import { frozenRuns } from '../src/domain/frozenTemp';
import { anchorBand, countWindowFromLog, type AnchorBandKind } from '../src/domain/socCharge';
import { counterTerms } from '../src/domain/bands';
import { combine, qualify } from '../src/domain/qualifier';
import { LOG_GAP_S } from '../src/domain/restClock';

const F733 = '441d644f733a_20260929_20261020';
const D733A = '441d644f733a';
const DUMP = process.env.B32_DUMP_SOC;
/**
 * The board's 65-minute and unmatched anchors over the whole data that B2.6's rule drops: 8, with one more
 * (10-02 06:23Z, a 65-minute result) accepted only because the counter starts unanchored - B2.6's "9" assumed
 * the counter anchored from the first reading on. 14 non-rail anchors in all, as B2.6 found.
 */
const DROPPED_65_ALL = 8;
const dump: Record<string, unknown> = {};

const fx = loadFixture(F733);
const rows = harnessRows(fx);
const chem = fx.header.battery.chemistry;
const capAh = fx.header.battery.rated_ah;
const shunt = fx.calibration.find((c) => c.shunt_micro_ohm != null)?.shunt_micro_ohm ?? null;
const CAL = { deviceId: D733A, shuntMicroOhm: shunt, zeroed: false };
const GT = fx.annotations.find((a) => a.kind === 'GROUND_TEST')!;
const chargeMask = purposeMask('charge');

const p12 = primaryRestsReaching(fx, 12);
const truths = p12.map((r) => ({ r, s: socTruth(r, chem), v: v12Truth(r) }))
  .filter((x) => x.s != null)
  .map((x) => ({ idx: x.r.idx, t: x.v!.atS, soc: x.s!.soc * 100, volts: x.s!.volts, tempC: x.s!.tempC }));

/** samples.soc at the last kept row at or before t, points. */
function publishedAt(t: number): number | null {
  let lo = 0;
  let hi = rows.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (rows[m].epoch_s <= t) lo = m; else hi = m - 1; }
  return rows[lo].epoch_s <= t && rows[lo].soc != null ? rows[lo].soc! * 100 : null;
}

/* ------------------------------------------------------------------ the board's anchors */

interface Anchor extends CounterAnchor { kind: AnchorBandKind; volts: number | null; tempC: number | null; tempValid: boolean; method: number | null }
const board = boardOcvOf(fx.estimator);
const frozenAt = new Set(fx.estimator.filter((e) => e.last_ocv_temp_frozen).map((e) => e.last_ocv_epoch_true_s ?? e.last_ocv_epoch));
/** Each non-rail jump in the board's count, paired with the board reading within 120 s (its anchor), as B2.6's replay pairs them. */
const anchors: Anchor[] = boardJumps(fx).filter((j) => !j.railOrBurst).map((j) => {
  const o = board.find((b) => Math.abs(b.epoch_s - j.t) <= 120) ?? null;
  const tempValid = !!o && o.temp_c != null && Number.isFinite(o.temp_c) && !frozenAt.has(o.epoch_s);
  return {
    t: j.t, soc: j.soc, kind: o?.method === 2 ? 'rested12h' : 'rested65orRestored', volts: o?.volts ?? null,
    tempC: o?.temp_c ?? null, tempValid, method: o?.method ?? null,
  };
});

/** The log as countWindowFromLog takes it: measured temperatures only, 'charge'-purpose rows excluded. */
const logRows = rows.map((r) => ({ epoch_s: r.epoch_s, volts: r.volts, amps: Number.isFinite(r.amps) ? r.amps : null, temp_c: r.tempValidC, excluded: (r.dq & chargeMask) !== 0 }));

/** The counter's band at t for a count anchored at `a` (bands.counterTerms over the log since), points; never narrower when unknown. */
function bandAt(a: { t: number; kind: AnchorBandKind; volts: number | null; tempC: number | null; tempValid: boolean }, t: number, value: number) {
  const ab = anchorBand({
    volts: a.volts, tempC: a.tempC, tempValid: a.tempValid, parkedS: a.kind === 'rested12h' ? 43200 : 3900, voltsCalibrated: false, chem,
    kind: a.kind === 'rested12h' ? 'rested12h' : 'seed12h',
  });
  const w = countWindowFromLog(logRows, a.t, t, { shuntMicroOhm: shunt });
  const band = counterTerms({
    anchorTerms: ab ? [ab.term] : [{ id: 'ocv-band', label: 'anchor with no measured temperature', kind: 'bound', lo: Infinity, hi: Infinity, resolved: false }],
    anchorCaps: [...(ab?.caps ?? ['temperature-invalid']), ...(a.kind === 'rested12h' ? [] : ['board-65-prediction' as const])],
    intervals: w.intervals, chargeAh: w.chargeAh, dischargeAh: w.dischargeAh, netDeltaPct: ((w.chargeAh - w.dischargeAh) / capAh) * 100,
    ratedAh: capAh, capacitySource: 'rated', cal: CAL, selfCurrentSet: false, shuntVerified: false,
    tMinC: w.intervals.reduce<number | null>((m, iv) => (iv.tC != null ? (m == null ? iv.tC : Math.min(m, iv.tC)) : m), a.tempValid ? a.tempC : null),
    faultInWindow: w.faultInWindow,
  });
  const u = combine(band.terms);
  const q = qualify('charge_pct', Math.max(0, Math.min(100, value)), band.terms, band.caps);
  return { lo: u.lo, hi: u.hi, tier: q.tier, caps: band.caps, fault: w.faultInWindow };
}
const covers = (value: number, b: { lo: number; hi: number }, truth: number) =>
  truth >= Math.max(0, value - b.lo) - 1e-9 && truth <= Math.min(100, value + b.hi) + 1e-9;
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };

/* ------------------------------------------------------------------ the three counts */

const steps = counterSteps(fx, { tempSource: 'logged' });
const start = rows.find((r) => r.soc != null && r.epoch_s > truths[0].t - 6 * 3600)!;
const asBuilt = replayCounter(steps, anchors, { capacityAh: capAh, start: { t: start.epoch_s, soc: start.soc! * 100 } });
/** B2.6's rule (OcvAnchor.h): anchor = a measured temperature AND (a 12-hour reading OR the counter unanchored). */
let anchoredYet = false;
const policyAccepted: Anchor[] = [];
const policyDropped: Anchor[] = [];
const policy = replayCounter(steps, anchors, {
  capacityAh: capAh, start: { t: start.epoch_s, soc: start.soc! * 100 },
  accept: (a) => {
    const x = a as Anchor;
    const ok = x.tempValid && (x.kind === 'rested12h' || !anchoredYet);
    if (ok) { anchoredYet = true; policyAccepted.push(x); } else policyDropped.push(x);
    return ok;
  },
});
const lastBefore = (list: readonly Anchor[], t: number) => [...list].filter((a) => a.t <= t).pop() ?? null;

describe('the real rests at 2 Hz: the phone count re-anchors only after 12 h of quiet it watched (in-sample)', () => {
  /** stepSoc at 2 Hz from the engine stop, each logged row held until the next (a log hole is not stepped). */
  function phoneFrom(stopS: number, endS: number) {
    const seg = rows.filter((x) => x.epoch_s >= stopS && x.epoch_s <= endS);
    let s = initialSocState();
    let first: { t: number; soc: number; v: number; T: number } | null = null;
    let anchoredBefore12h = false;
    for (let k = 0; k + 1 < seg.length && !first; k++) {
      const a = seg[k];
      const dt = seg[k + 1].epoch_s - a.epoch_s;
      const n = dt > 0 && dt <= LOG_GAP_S ? Math.round(dt / 0.5) : 0;
      for (let i = 0; i < n; i++) {
        const t = a.epoch_s + i * 0.5;
        s = stepSoc(s, {
          volts: a.volts, amps: a.amps, tempC: a.tempValidC ?? NaN, tempValid: a.tempValidC != null, dtSeconds: 0.5, chemistry: chem,
          capacityAh: capAh, counterCapacityAh: capAh, engineRunning: a.volts >= CHARGING_VOLTS, charging: a.volts >= CHARGING_VOLTS, nowS: t,
        });
        if (s.count?.anchored) {
          if (t - stopS < 12 * 3600) anchoredBefore12h = true;
          first = { t, soc: s.count.soc * 100, v: a.volts, T: a.tempValidC as number };
          break;
        }
      }
    }
    return { first, anchoredBefore12h };
  }

  const results = truths.map((x) => {
    const r = p12.find((p) => p.idx === x.idx)!;
    const res = phoneFrom(r.engineStopS!, r.endS);
    const b2 = board.filter((b) => b.method === 2 && b.epoch_s >= r.engineStopS! && b.epoch_s <= r.endS && b.temp_c != null && !frozenAt.has(b.epoch_s));
    return { idx: x.idx, truth: x.soc, ...res, boardTrueRested: b2.length ? 100 * socFromOcv(b2[0].volts, chem, b2[0].temp_c!) : null };
  });
  dump.restReplay = results;

  test('no re-anchor before 12 h after the stop on any rest, and the first anchor is socFromOcv(V) exactly (within 0.5 point)', () => {
    for (const r of results) {
      expect(r.anchoredBefore12h).toBe(false);
      if (r.first) {
        expect(r.first.t - p12.find((p) => p.idx === r.idx)!.engineStopS!).toBeGreaterThanOrEqual(12 * 3600);
        expect(Math.abs(r.first.soc - 100 * socFromOcv(r.first.v, chem, r.first.T))).toBeLessThanOrEqual(0.5);
      }
    }
  });

  test('the phone\'s strict quiet (|I| < 0.5 A, reset by every wake) reaches 12 h on 5 of the 10 truth rests, 17-22 h after the stop', () => {
    const anchoredRests = results.filter((r) => r.first);
    expect(anchoredRests.map((r) => r.idx)).toEqual([33, 71, 73, 78, 82]);
    const hrs = anchoredRests.map((r) => (r.first!.t - p12.find((p) => p.idx === r.idx)!.engineStopS!) / 3600);
    expect(Math.min(...hrs)).toBeGreaterThan(17);
    expect(Math.max(...hrs)).toBeLessThan(22);
  });

  test('bias of that first anchor against target (a), the 12-hour truth: it reads LOW, -2.0 to -9.2 points; against the board\'s own TrueRested: -0.1 to +0.6', () => {
    // Reported, not a coverage claim: the anchor is taken 17-22 h after the stop and target (a) at 12 h, so
    // they are readings of the battery at different times (the voltage keeps falling after 12 h, and the
    // battery drains). The board's TrueRested reading on the same rest is the like-for-like comparison.
    const withFirst = results.filter((r) => r.first);
    const errs = withFirst.map((r) => r.first!.soc - r.truth);
    const vsBoard = withFirst.filter((r) => r.boardTrueRested != null).map((r) => r.first!.soc - r.boardTrueRested!);
    dump.firstAnchorBias = { errs, mean: mean(errs), rms: rms(errs), vsBoard, vsBoardMean: mean(vsBoard) };
    expect(errs.every((e) => e < 0)).toBe(true);
    expect(Math.min(...errs)).toBeGreaterThan(-9.5);
    expect(mean(errs)!).toBeCloseTo(-5.2, 0);
    expect(vsBoard.length).toBe(5);
    expect(vsBoard.every((e) => e >= -0.1 && e <= 0.65)).toBe(true);
    expect(mean(vsBoard)!).toBeCloseTo(0.33, 1);
  });
});

describe('the plan\'s two rest fixtures at 2 Hz (ocvEmaRests_733a, rests_2026-10-02 incl. the Falcon): no pull and no Confirmed before 12 h (in-sample)', () => {
  const logs: { name: string; log: [number, number, number, number | null][] }[] = [
    ...(require('./fixtures/ocvEmaRests_733a.json').rests as { endsCrankSeq: number; log: [number, number, number, number | null][] }[])
      .map((r) => ({ name: `733a/#${r.endsCrankSeq}`, log: r.log })),
    { name: 'lukesmobile', log: require('./fixtures/rests_2026-10-02.json').lukesmobile.log },
    { name: 'falcon', log: require('./fixtures/rests_2026-10-02.json').falcon.log },
  ];
  test.each(logs.map((l) => [l.name, l] as const))('%s', (_n, l) => {
    // The temperature is a measurement unless the log shows it frozen (frozenRuns, B1.6's rules, as the live
    // gate would): #89 is the night the 733a sensor stopped.
    const runs = frozenRuns(l.log.map(([t, v, , T]) => ({ epoch_s: t, volts: v, temp_c: T })));
    const frozen = (t: number) => runs.some((r) => t >= r.fromS && (r.open || t <= r.toS));
    let s = initialSocState(0.9, 0.9, true);
    let lastAnchor: number | null = null;
    let anchorings = 0;
    for (let k = 0; k + 1 < l.log.length; k++) {
      const [t, v, a, T] = l.log[k];
      const dt = l.log[k + 1][0] - t;
      const n = dt > 0 && dt <= LOG_GAP_S ? Math.round(dt / 0.5) : 0;
      for (let i = 0; i < n; i++) {
        s = stepSoc(s, {
          volts: v, amps: a, tempC: T ?? NaN, tempValid: T != null && !frozen(t), dtSeconds: 0.5, chemistry: chem, capacityAh: capAh, counterCapacityAh: capAh,
          engineRunning: v >= CHARGING_VOLTS, charging: v >= CHARGING_VOLTS, nowS: t + i * 0.5,
        });
        const c = s.count!;
        if (c.anchored && c.anchorEpochS !== lastAnchor) {
          // Every (re-)anchor happens at 12 h or more of quiet the phone watched, at a measured temperature,
          // and is exactly the OCV table at that reading.
          expect(c.quietS).toBeGreaterThanOrEqual(12 * 3600);
          expect(c.anchorTempValid).toBe(true);
          expect(c.soc).toBe(socFromOcv(v, chem, T as number));
          lastAnchor = c.anchorEpochS;
          anchorings++;
        }
      }
    }
    dump[`fixtureRest:${l.name}`] = { anchorings };
    // Only 733a's #89 night holds 12 h of unbroken phone-observed quiet in these logs, and its temperature was
    // frozen (the sensor stopped that night): so the count anchors on none of them.
    expect(anchorings).toBe(0);
  });
});

describe('counter band coverage at the 12-hour truths (in-sample; close to vacuous, C13)', () => {
  const rowsFor = (valueAt: (t: number) => number | null, anchorFor: (t: number) => Anchor | null) => truths.map((x) => {
    const v = valueAt(x.t);
    const a = anchorFor(x.t);
    if (v == null || !a) return { idx: x.idx, covered: null as boolean | null, half: null as number | null, tier: null as string | null, err: null as number | null };
    const b = bandAt(a, x.t, v);
    return { idx: x.idx, covered: covers(v, b, x.soc), half: Math.max(b.lo, b.hi), tier: b.tier, err: v - x.soc };
  });
  const published = rowsFor(publishedAt, (t) => lastBefore(anchors, t));
  const railRemoved = rowsFor((t) => asBuilt.at(t), (t) => lastBefore(anchors, t));
  const anchorPolicy = rowsFor((t) => policy.at(t), (t) => lastBefore(policyAccepted, t));
  dump.coverage = { published, railRemoved, anchorPolicy };

  test.each([
    ['the published count', published],
    ['the rail-removed replay', railRemoved],
    ['the B2.6 anchor-policy replay', anchorPolicy],
  ] as const)('%s: the band covers at least 92 %% of the scored truths (the plan\'s 11 of 12, on n = 10: all 10)', (_name, r) => {
    const scored = r.filter((x) => x.covered != null);
    expect(scored.length).toBeGreaterThanOrEqual(9);
    expect(scored.filter((x) => x.covered).length).toBeGreaterThanOrEqual(Math.ceil((11 / 12) * scored.length));
    // C13: the coverage is near-vacuous; the median half-width says how wide the band is.
    expect(median(scored.map((x) => x.half!))).toBeGreaterThan(10);
  });

  test('the counter alone between consecutive truths: re-anchored at truth k-1, its band covers truth k every time (100 %)', () => {
    const out = truths.slice(1).map((b, i) => {
      const a = truths[i];
      const rep = replayCounter(steps, [], { capacityAh: capAh, start: { t: a.t, soc: a.soc }, clamp: false });
      const v = rep.at(b.t)!;
      const band = bandAt({ t: a.t, kind: 'rested12h', volts: a.volts, tempC: a.tempC, tempValid: true }, b.t, v);
      return { from: a.idx, to: b.idx, err: v - b.soc, half: Math.max(band.lo, band.hi), covered: covers(v, band, b.soc) };
    });
    dump.drift = out;
    expect(out.every((x) => x.covered)).toBe(true);
    expect(median(out.map((x) => x.half))).toBeGreaterThan(15);
  });
});

describe('refusals on the real data', () => {
  test('the faulted interval (10-18 02:50Z, the ground test, to the end of the data) is withheld 100 %: no counted figure there', () => {
    for (const mode of ['connected', 'disconnected'] as const) {
      const hrs = replayChargeHourly(fx, mode).filter((h) => h.t >= GT.from_s);
      expect(hrs.length).toBeGreaterThan(50);
      expect(hrs.filter((h) => h.figure.kind === 'measured')).toEqual([]);
    }
    // And the board's own count over that window: the rail rows fault it (fault-in-window: withheld).
    const a = lastBefore(anchors, GT.from_s)!;
    const b = bandAt(a, GT.from_s + 3600, publishedAt(GT.from_s + 3600)!);
    expect(b.fault).toBe(true);
    expect(b.tier).toBe('withheld');
  });

  test('no Good or Confirmed charge figure anywhere on 733a, in either replay mode', () => {
    for (const mode of ['connected', 'disconnected'] as const) {
      const tiers = new Set(replayChargeHourly(fx, mode).map((h) => h.figure.q!.tier));
      expect(tiers.has('confirmed')).toBe(false);
      expect(tiers.has('good')).toBe(false);
    }
  });
});

describe('the freeze decision on 733a (B1.6 hand-off; in-sample regression pins)', () => {
  // 10-18 11:00Z, the first replay hour after the sensor stopped.
  const FREEZE_HOUR = 1792321200;
  test('connected: the newer unconvertible rest no longer hides the count - the count answers, keeps its Rough cap, and is withheld (fault and width), 56 of 56 hours', () => {
    const hrs = replayChargeHourly(fx, 'connected').filter((h) => h.t >= FREEZE_HOUR);
    expect(hrs.length).toBe(56);
    for (const h of hrs) {
      expect(h.figure.kind).toBe('none');
      expect(h.figure.label).toBe('not computed (temperature not measured)');
      // The q is the COUNT's (it was evaluated, not outranked): its caps carry temperature-invalid and the fault.
      expect(h.figure.q!.caps).toEqual(expect.arrayContaining(['temperature-invalid', 'fault-in-window']));
      expect(h.state!.count!.anchored).toBe(true);
      expect(h.state!.count!.refusedS).toBeGreaterThan(0);
    }
    // Counterfactual on the real first freeze hour: the same count WITHOUT the ground test's refused time is
    // still withheld - by its width: anchored 10-16 15:40Z, it has counted about 43 h on an unzeroed channel,
    // so its offset band alone is past the Rough bar. On 733a the decision changes the reason, not the card.
    const h0 = hrs[0];
    const s = { ...initialSocState(), ...h0.state!, tempValid: false, tempInvalidSinceS: FREEZE_HOUR, count: { ...h0.state!.count!, refusedS: 0 } };
    const f = chargeFigure({
      socState: s as never, reading: null, lastRest: { volts: 12.6, tempC: null, ageS: 600, restedS: 43200 }, chemistry: chem, nowS: h0.t,
      battery: fx.header.battery, cal: CAL,
    });
    expect(f.kind).toBe('none');
    expect(f.q.caps).toContain('temperature-invalid');
    expect(f.q.caps).not.toContain('fault-in-window');
    expect(f.q.reason).toBe('the range is wider than the Rough bar');
    dump.freezeCounterfactual = { kind: f.kind, tier: f.q.tier, reason: f.q.reason, lo: f.q.lo, hi: f.q.hi };
  });

  test('disconnected: no count at all (the seed is refused at the stuck temperature), the same caption', () => {
    const hrs = replayChargeHourly(fx, 'disconnected').filter((h) => h.t >= FREEZE_HOUR);
    expect(hrs.every((h) => h.figure.kind === 'none' && h.figure.label === 'not computed (temperature not measured)')).toBe(true);
    expect(hrs.every((h) => !(h.state?.count?.anchored ?? false))).toBe(true);
  });
});

describe('the B2.6 anchor policy in TypeScript (in-sample; acceptance is the event pins plus coverage, not an RMS gain)', () => {
  test('over every non-rail board anchor in the data: the 4 TrueRested with a valid temperature kept, every 65-minute or unmatched one dropped, the 10-19 TrueRested refused', () => {
    // B2.6's rule applied to the whole data, from the first anchor (B2.6's own replay counted the same
    // events from rests.json: 4 kept, 9 dropped as 65-minute or unmatched - the extraction here, boardJumps'
    // 0.4-point steps between kept rows, finds the 65-minute and unmatched ones listed in dump.policyAll).
    let anchored = false;
    const all = anchors.map((a) => {
      const ok = a.tempValid && (a.kind === 'rested12h' || !anchored);
      const firstUnanchored = ok && a.kind !== 'rested12h';
      if (ok) anchored = true;
      return { ...a, ok, firstUnanchored };
    });
    dump.policyAll = all.map((a) => ({ t: a.t, kind: a.kind, method: a.method, tempValid: a.tempValid, ok: a.ok }));
    const kept = all.filter((a) => a.ok && a.kind === 'rested12h');
    const dropped65 = all.filter((a) => !a.ok && a.kind !== 'rested12h');
    expect(all.length).toBe(14);
    expect(kept.length).toBe(4);
    expect(dropped65.length).toBe(DROPPED_65_ALL);
    // First anchors taken only because the counter was unanchored (its start, or a restore that cleared it): 0-1.
    const firstUnanchored = all.filter((a) => a.firstUnanchored).length;
    expect(firstUnanchored).toBe(1);
    expect(new Date(all.find((a) => a.firstUnanchored)!.t * 1000).toISOString().slice(0, 16)).toBe('2026-10-02T06:23');
    // The 10-19 TrueRested reading was taken at the frozen 19.625 °C: refused.
    const t1019 = all.filter((a) => a.kind === 'rested12h' && !a.tempValid);
    expect(t1019.map((a) => new Date(a.t * 1000).toISOString().slice(0, 10))).toEqual(['2026-10-19']);
    expect(t1019[0].ok).toBe(false);
    // In the replayed window (from 6 h before the first truth): the same verdicts.
    expect(policyAccepted.filter((a) => a.kind === 'rested12h').length).toBe(4);
    expect(policyDropped.some((a) => a.kind === 'rested12h' && !a.tempValid)).toBe(true);
  });

  test('its errors against the 10 truths, beside the published count and the running mean (paired, with CIs; reported, not gated)', () => {
    const ePol = truths.map((x) => policy.at(x.t)! - x.soc);
    const ePub = truths.map((x) => publishedAt(x.t)! - x.soc);
    const eRun = runningMeanOfEarlierTruths(truths.map((x) => ({ t: x.t, truth: x.soc }))).map((p, i) => (p == null ? null : p - truths[i].soc));
    const vsPub = pairedDiff(ePol, ePub);
    const vsRun = pairedDiff(ePol.map((e, i) => (i === 0 ? null : e)), eRun);
    dump.policyErrors = { rms: rms(ePol), mean: bias(ePol), vsPub, vsRun, rmsPub: rms(ePub), rmsRun: rms(eRun) };
    expect(Number.isFinite(rms(ePol)!)).toBe(true);
    expect(vsPub.n).toBe(10);
    expect(vsRun.n).toBe(9);
  });
});

afterAll(() => {
  if (DUMP) fs.writeFileSync(DUMP, JSON.stringify(dump, null, 1));
});
