/**
 * Plan B4.2 acceptance on real data: no "Settled" pill on any 733a rest. The
 * rest screens now show each reading's own tier (src/ui/restTier.ts) from its
 * qualifier (buildRests `quality`); on 733a's uncalibrated voltage with the
 * unresolved beyond-12 h term nothing reaches Good, so no pill is filled.
 * IN-SAMPLE REGRESSION PIN (fixture 441d644f733a_20260929_20261020).
 *
 * ⚠️ THE TALLY IS BEFORE THE FROZEN-RUN JUDGE (B4.2 review round 4). These rests
 * are built without a `tempInvalidAt`; the screens (loadRestsQualified) pass a
 * fail-closed judge that also refuses readings in a frozen run, so what the
 * screens show can only have MORE refusals than PIN. The acceptance - no
 * Settled, Good or Confirmed pill - holds a fortiori, because judging only
 * refuses; PIN is not the screens' own tally.
 */
import { buildRests } from '../src/domain/restReadings';
import { restChargeText, restTierPill } from '../src/ui/restTier';
import { loadFixture } from '../test-support/backtest/load';
import { boardOcvOf, boardReadsOf, harnessRows, storedOcvOf } from '../test-support/backtest/rests';

test('733a: every rest\'s pill is its tier - none Good, Confirmed or "Settled" - and no figure where the qualifier withholds one', () => {
  const fx = loadFixture('441d644f733a_20260929_20261020');
  const log = harnessRows(fx).map((r) => ({ epoch_s: r.epoch_s, volts: r.volts, amps: r.amps, temp_c: r.temp_c }));
  const rests = buildRests({
    log, board: boardOcvOf(fx.estimator), stored: storedOcvOf(fx.ocvReadings), reads: boardReadsOf(fx.estimator),
    quality: { chemistry: fx.header.battery.chemistry, voltsCalibrated: false },
  });
  const tally: Record<string, number> = {};
  for (const r of rests) {
    const pill = restTierPill(r.best);
    if (!pill) continue;
    tally[pill.label] = (tally[pill.label] ?? 0) + 1;
    expect(pill.filled && pill.tone === 'good').toBe(false);
    expect(['Settled', 'Good', 'Confirmed']).not.toContain(pill.label);
    const q = r.best?.quality?.socQ;
    if (!q || q.tier === 'withheld') expect(restChargeText(r.best)).toBeNull();
  }
  expect(Object.values(tally).reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
  expect(tally).toEqual(PIN);
}, 120000);

/** 733a's rests by pill (computed on this branch; regression pin). */
const PIN: Record<string, number> = {
  'No charge figure - still settling': 8,
  'No charge figure - temperature not measured': 4,
  Rough: 13,
  'Rough - still settling': 2,
  'Still settling': 27,
};
