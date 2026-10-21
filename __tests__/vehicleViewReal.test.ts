/**
 * B4.1 on the real fixtures: what the vehicle screen and the fleet card would say on 733a and the Falcon
 * (7402), through the same replay of fleetHealth the B3.3 backtests use (test-support/backtest/replay.ts).
 *
 * ⚠️ LABELS. Every number here is an IN-SAMPLE REGRESSION PIN on the committed fixtures
 * (441d644f733a_20260929_20261020, 441d644f7402_20260925_20261002): it guards against drift, it is not
 * accuracy evidence. 7402 is a CROSS-BOARD REFUSAL check only (CLOCK_UNRELIABLE, plan B1.2).
 *
 * The current channel of both boards has never been zeroed: nothing here judges a current, and the ground
 * test window (D20, provisional) is already excluded upstream (B3.3's dq-setup, B3.4's GROUND_TEST).
 */
import { loadFixture } from '../test-support/backtest/load';
import { headlineEntries, replaySohAtEachCrank } from '../test-support/backtest/replay';
import { measurementRefusal, restedAnchorBefore } from '../src/domain/estimation';
import {
  HEALTH_STALE_AFTER_S, ccaRangeText, gaugeView, headlineSubset, healthTempCaption, healthTermLines, reanchorEpochs,
  rinJumpCard, staleHealthLine,
} from '../src/domain/vehicleView';
import { CFlag } from '../src/device/contract';
import { healthLabel } from '../src/ui/theme';

const F733 = '441d644f733a_20260929_20261020';
const F7402 = '441d644f7402_20260925_20261002';
// The B3.3 replay mirror needs B3.3's entry points (always present on this branch; absent on main in baseline mode).
const B33 = headlineEntries() != null;
const maybe = B33 ? describe : describe.skip;

maybe('733a: the health surfaces after the newest crank (IN-SAMPLE REGRESSION PINS)', () => {
  const fx = loadFixture(F733);
  const pts = replaySohAtEachCrank(fx);
  const last = pts[pts.length - 1];

  it('"≈64%, range 53-77%, Estimated, At replace line" (plan section 10: "≈65 % (54-77 %), Estimated, At replace line")', () => {
    const v = gaugeView(last.soh.q);
    expect([last.soh.band, last.soh.headlineSet, v.label, v.range, v.tier]).toEqual(['threshold', 'rested', '≈64%', '53–77%', 'estimated']);
    expect(healthLabel(last.soh.q)).toBe('At replace line');
    expect(ccaRangeText(last.soh.resistance)).toBe('cranks like 340–490 CCA');
  });

  it('the "Why" card\'s terms and temperature caption', () => {
    expect(healthTermLines(last.soh.q, headlineSubset(last.soh))).toEqual([
      'spread of the newest 10 overnight starts: −1.1/+2.1 points',
      'CCA rule-of-thumb constant 0.35-0.50: −11/+12 points',
      'temperature curve: ±1.5 points',
    ]);
    const sub = headlineSubset(last.soh)!;
    const temps = sub.seqs.map((s) => last.marked!.find((c) => c.seq === s)!.tempC);
    expect(healthTempCaption(temps, fx.header.device)).toBe('Temperature correction checked against this battery\'s starts at 21-67 °C');
  });

  it('across all 95 replay points the label never claims a side its interval spans; every banded point reads "At replace line"', () => {
    const labelled = pts.filter((p) => p.soh.band !== 'unknown' && p.soh.q);
    for (const p of labelled) {
      const lo = p.soh.q!.lo! / 100, hi = p.soh.q!.hi! / 100;
      const label = healthLabel(p.soh.q);
      if (label === 'Good') expect(lo).toBeGreaterThanOrEqual(0.8);
      if (label === 'Replace') expect(hi).toBeLessThan(0.65);
    }
    expect([labelled.length, [...new Set(labelled.map((p) => healthLabel(p.soh.q)))]]).toEqual([70, ['At replace line']]);
  });

  it('opened 15 days after the newest headline start: 2 newer restarts not used, 18 refused, mostly temperature not a measurement', () => {
    const asOf = last.soh.asOfEpochS!;
    const newer = last.marked!.filter((c) => c.epochS != null && c.epochS > asOf)
      .map((c) => ({ refusal: measurementRefusal(c, fx.header.battery.chemistry, restedAnchorBefore(last.crankAnchors ?? [], c.epochS)) }));
    // At the fixture's end (3.1 days after the start) the card says nothing.
    const endS = Math.max(...fx.samples.map((s) => s.epoch_s));
    expect(staleHealthLine(asOf, newer, endS)).toBeNull();
    const line = staleHealthLine(asOf, newer, asOf + HEALTH_STALE_AFTER_S + 86400);
    // B4.1 review: wording - "known to follow", and the rest-not-determined case named.
    expect(line).toMatch(/^No start known to follow 8 h of rest since .+: 2 newer measurement-grade starts were not used \(not after 8 h of rest, rest not determined, or a different firmware capture\); 18 refused, mostly temperature not a measurement\.$/);
    expect([newer.length, newer.filter((x) => x.refusal != null).length]).toEqual([20, 18]);
    // What the two admitted starts are, by rest class (in-sample regression pin).
    const admitted = last.marked!.filter((c) => c.epochS != null && c.epochS > asOf
      && measurementRefusal(c, fx.header.battery.chemistry, restedAnchorBefore(last.crankAnchors ?? [], c.epochS)) == null);
    expect(admitted.map((c) => [c.seq, c.restClass ?? null])).toEqual([[78, 'restart'], [77, 'restart']]);
  });

  it('SOH-3 Phase A: on 0.33 with SOH_VALID clear, "Not evaluated ... (every start since #14 carries SAMPLES_LOST)"', () => {
    const newestFirst = [...fx.cranks].sort((a, b) => b.seq - a.seq);
    expect(rinJumpCard({ firmware: '0.33.0', rawFlags: 0x03, liveFlags: 0, cranks: newestFirst })!.text)
      .toBe('Not evaluated: the board\'s own health gate has not admitted a start since it restarted (every start since #14 carries SAMPLES_LOST).');
  });

  it('B4.1 review round 4: the newest 40 alone (what the screen holds before the history list loads) name no start', () => {
    // In-sample regression pin. The screen passes the full history list once loaded (the pin above). Before
    // that it holds DB.listCranks(deviceId, 40): every one carries SAMPLES_LOST on 733a, so the walk reaches
    // the end and the run's start (#14) is not among them. Old code named #56 there.
    const newestFirst = [...fx.cranks].sort((a, b) => b.seq - a.seq);
    const newest40 = newestFirst.slice(0, 40);
    expect(newest40[newest40.length - 1].seq).toBe(56);
    expect(rinJumpCard({ firmware: '0.33.0', rawFlags: 0x03, liveFlags: 0, cranks: newest40, partial: true })!.text)
      .toBe('Not evaluated: the board\'s own health gate has not admitted a start since it restarted (every one of the newest 40 starts held here carries SAMPLES_LOST).');
    // The run's length on the full list (in-sample): 82 starts, from #14.
    const run = newestFirst.findIndex((c) => (c.flags & CFlag.SAMPLES_LOST) === 0);
    expect([run, newestFirst[run - 1].seq]).toEqual([82, 14]);
  });

  it('re-anchor marks: every board reading is pre-0.34 here, so the marks equal today\'s (12 of 12)', () => {
    const readings = [...new Set(fx.estimator.map((r) => r.last_ocv_epoch).filter((e): e is number => e != null && e > 0))].map((e) => ({ epoch_s: e }));
    expect([readings.length, reanchorEpochs(readings, fx.estimator).length]).toEqual([12, 12]);
  });
});

maybe('7402 (Falcon): cross-board refusal (IN-SAMPLE REGRESSION PINS, never accuracy)', () => {
  const fx = loadFixture(F7402);
  const pts = replaySohAtEachCrank(fx);
  const last = pts[pts.length - 1];
  it('no health figure: "—", label Unknown, no CCA range', () => {
    expect(last.soh.band).toBe('unknown');
    expect(gaugeView(Number.isFinite(last.soh.soh) ? last.soh.q : null).label).toBe('—');
    expect(healthLabel(null)).toBe('Unknown');
    expect(ccaRangeText(last.soh.resistance)).toBeNull();
  });
  it('re-anchor marks unchanged (6 of 6, pre-0.34)', () => {
    const readings = [...new Set(fx.estimator.map((r) => r.last_ocv_epoch).filter((e): e is number => e != null && e > 0))].map((e) => ({ epoch_s: e }));
    expect([readings.length, reanchorEpochs(readings, fx.estimator).length]).toEqual([6, 6]);
  });
});
