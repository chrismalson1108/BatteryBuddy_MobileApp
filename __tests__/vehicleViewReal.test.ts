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
import { measurementRefusal, restedAnchorBefore, SOH_REPLACE_BELOW, SOH_WATCH_BELOW } from '../src/domain/estimation';
import {
  HEALTH_STALE_AFTER_S, ccaRangeText, gaugeView, headlineSubset, healthTempCaption, healthTermLines, historyCountAnchors, reanchorEpochs,
  rinJumpCard, staleHealthLine,
} from '../src/domain/vehicleView';
import { CFlag } from '../src/device/contract';
import { healthLabel } from '../src/ui/theme';
import { socAnchorsFrom } from '../src/domain/history';
import type { DqAnnotation } from '../src/domain/dataQuality';
import type { Fixture } from '../test-support/backtest/types';

/**
 * B4.1 x B4.2 integration: the history chart's re-anchors as the vehicle screen builds them - socAnchorsFrom over
 * the board's reads and published readings (grouped as DB.listBoardOcv groups them), held by historyCountAnchors
 * to reanchorEpochs and to the fixture's 'ocv'-excluding annotations. Counts only (in-sample regression pins).
 */
function historyAnchorCounts(fx: Fixture): { readings: number; fromSocAnchors: number; banding: number; breaks: number } {
  const seen = new Map<string, { epoch_s: number; method: number | null; volts: number; temp_c: number | null; rested_s: number }>();
  for (const r of fx.estimator) {
    if (r.last_ocv_epoch == null || r.last_ocv_epoch <= 0 || r.last_ocv_volts == null) continue;
    const k = `${r.last_ocv_epoch}:${r.ocv_method}`;
    if (!seen.has(k)) seen.set(k, { epoch_s: r.last_ocv_epoch, method: r.ocv_method, volts: r.last_ocv_volts, temp_c: r.last_ocv_temp_c, rested_s: r.last_ocv_rested_s ?? 0 });
  }
  const readings = [...seen.values()];
  const anns: DqAnnotation[] = fx.annotations.map((a, i) => ({
    id: `fx:${i}`, device_id: fx.header.device, kind: a.kind, from_s: a.from_s, to_s: a.to_s, source: 'detector', detector: null,
    detector_version: null, params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0,
  }) as DqAnnotation);
  const from = socAnchorsFrom({ reads: fx.estimator, readings, tempInvalidAt: () => false });
  const held = historyCountAnchors(from, reanchorEpochs(readings, fx.estimator), { annotations: anns, deviceId: fx.header.device });
  const banding = held.filter((x) => x.volts != null).length;
  return { readings: new Set(readings.map((r) => r.epoch_s)).size, fromSocAnchors: from.filter((x) => x.volts != null).length, banding, breaks: held.length - banding };
}

const F733 = '441d644f733a_20260929_20261020';
const F7402 = '441d644f7402_20260925_20261002';
// The B3.3 replay mirror needs B3.3's entry points (always present on this branch; absent on main in baseline mode).
const B33 = headlineEntries() != null;
const maybe = B33 ? describe : describe.skip;

maybe('733a: the health surfaces after the newest crank (IN-SAMPLE REGRESSION PINS)', () => {
  const fx = loadFixture(F733);
  const pts = replaySohAtEachCrank(fx);
  const last = pts[pts.length - 1];

  // ⚠️ RE-PINNED in the B4.8 merge (B4.8 review round 4), the SAFE direction only. B4.1 pinned "≈64%, 53–77%,
  // Estimated, At replace line" (plan section 10: "≈65 % (54-77 %), Estimated, At replace line"), an RSS band.
  // Plan D1's linear fallback for health (qualifier.ts LINEAR_FALLBACK, B4.8: RSS held 85.9 % of synthetic health
  // figures against the 93 % bar, linear 98.0 %) widens the band to 50.8-79.9: Rough (larger half-width 15.8
  // points), shown to the nearest 5 % as "≈65%, 50–80%", and the shown range touches the watch line, so the label
  // is the less definite "Watch or replace - undetermined". The shown range still contains B4.1's 53–77 %.
  // ⚠️ RE-PINNED AGAIN (OPEN_WORK.md E8, firmware 0.40.0), the safe direction: the same median is 43.9 % on the
  // linear scale, the band (same resistance lines) is still 'threshold', and the rated-basis range is now wider
  // than the Rough bar (derate -31/+25 points), so the gauge showed "—", withheld, and the label was 'Unknown'.
  // ⚠️ RE-PINNED AGAIN (OPEN_WORK.md E12, Chris, 2026-11-04: "Show the health. I don't care."): the tier, band
  // and reason are UNCHANGED - this figure is still withheld by qualify()'s own rules, still pilled "Withheld",
  // still 'Unknown' on the fleet pill (healthLabel never promotes a wide-range estimate to a confident verdict).
  // Only the gauge's number and range change: qualify() now keeps the point estimate and range it already had
  // before withholding a health_pct figure for exceeding the Rough bar (wideRangeFigure), so the SAME 43.9 % /
  // 6.6-77.5 points now shows as "≈45%, 5–80%" (Rough's own nearest-5 rounding and grid) instead of "—", null.
  it('"≈45%, 5–80%" (was "—", withheld, since E12; was "≈65%, 50–80%, Rough" as the D3 ratio before that), band still threshold, tier still withheld', () => {
    const v = gaugeView(last.soh.q);
    expect([last.soh.band, last.soh.headlineSet, v.label, v.range, v.tier]).toEqual(['threshold', 'rested', '≈45%', '5–80%', 'withheld']);
    expect(last.soh.soh * 100).toBeCloseTo(43.91, 1);
    expect(healthLabel(last.soh.q)).toBe('Unknown');
    expect(last.soh.q!.reason).toBe('the range is wider than the Rough bar');
    expect(last.soh.q!.wideRangeFigure!.value).toBeCloseTo(43.91, 1);
    expect(ccaRangeText(last.soh.resistance)).toBe('cranks like 340–490 CCA');
  });

  it('the "Why" card\'s terms and temperature caption', () => {
    // E8: the same resistance terms in linear points - rho = 1.56 times wider than v x them under the ratio.
    expect(healthTermLines(last.soh.q, headlineSubset(last.soh))).toEqual([
      'spread of the newest 10 overnight starts: −2.6/+4.9 points',
      'CCA rule-of-thumb constant 0.35-0.50: −31/+25 points',
      'temperature curve: ±3.7 points',
    ]);
    const sub = headlineSubset(last.soh)!;
    const temps = sub.seqs.map((s) => last.marked!.find((c) => c.seq === s)!.tempC);
    expect(healthTempCaption(temps, fx.header.device)).toBe('Temperature correction checked against this battery\'s starts at 21-67 °C');
  });

  it('across all 95 replay points the label never claims a side its interval spans; every banded point reads "At replace line" or the less definite "Watch or replace - undetermined"', () => {
    const labelled = pts.filter((p) => p.soh.band !== 'unknown' && p.soh.q);
    for (const p of labelled.filter((x) => x.soh.q!.tier !== 'withheld')) {
      const lo = p.soh.q!.lo! / 100, hi = p.soh.q!.hi! / 100;
      const label = healthLabel(p.soh.q);
      if (label === 'Good') expect(lo).toBeGreaterThanOrEqual(SOH_WATCH_BELOW);
      if (label === 'Replace') expect(hi).toBeLessThan(SOH_REPLACE_BELOW);
    }
    // ⚠️ RE-PINNED in the B4.8 merge (B4.8 review round 4), the SAFE direction only: every one of the 70 read
    // "At replace line" under RSS. Under plan D1's linear health band 65 shown ranges reach the watch line and read
    // the less definite "Watch or replace - undetermined"; 5 (Estimated, 50.8-78.8) still read "At replace line".
    // No label is more definite than before.
    // ⚠️ RE-PINNED AGAIN (OPEN_WORK.md E8): on the linear scale all 70 banded points are withheld on the rated
    // basis and read 'Unknown' - never a more definite label than before.
    const labels = labelled.map((p) => healthLabel(p.soh.q));
    expect(labelled.length).toBe(70);
    expect(labels.every((l) => l === 'At replace line' || l === 'Watch or replace - undetermined' || l === 'Unknown')).toBe(true);
    expect([labels.filter((l) => l === 'At replace line').length, labels.filter((l) => l === 'Watch or replace - undetermined').length, labels.filter((l) => l === 'Unknown').length]).toEqual([0, 0, 70]);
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

  it('B4.1 x B4.2 integration: the history chart\'s count anchors (socAnchorsFrom held by historyCountAnchors)', () => {
    // In-sample: every one of the 12 readings is pre-0.34 and outside every 'ocv'-excluding window, so the
    // stricter hold changes nothing on 733a - all 12 stay banding anchors.
    expect(historyAnchorCounts(fx)).toEqual({ readings: 12, fromSocAnchors: 12, banding: 12, breaks: 0 });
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

  it('B4.1 x B4.2 integration: the history chart\'s count anchors (socAnchorsFrom held by historyCountAnchors)', () => {
    // In-sample, cross-board refusal: every Falcon reading lies under CLOCK_UNRELIABLE (plan B1.2), which
    // excludes 'ocv', so every one of its 6 readings is held as a break and the history bands nothing from them.
    expect(historyAnchorCounts(fx)).toEqual({ readings: 6, fromSocAnchors: 6, banding: 0, breaks: 6 });
  });
});
