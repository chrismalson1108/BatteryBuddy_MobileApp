/**
 * B1.6's frozen-temperature refusals as baseline numbers (plan B2.5: "where B1.6 did change behaviour
 * (frozen-temperature refusals), the differences are listed").
 *
 * No metric registered by B2.1 or B2.2 moves between main 5fb267f and batch 1: their truths and scores
 * already leave out the frozen rows (fixture DQ bits), so B1.6's change was visible only as the skipped
 * replayTempValidity suite. These metrics measure the change itself, the same way on both columns:
 *   - on the branch the replay applies B1.6's live gate, pick verdicts and parked-rule frozen check;
 *   - in baseline mode on main (tempValidityEntries() == null) the replay mirrors main, which has none of
 *     them (see replay.ts), so the same count records what main would have shown.
 * The difference between the columns is B1.6's.
 *
 * Every number is an IN-SAMPLE REGRESSION PIN on 733a (fixture 441d644f733a_20260929_20261020, true
 * clock, the 10-18 sensor freeze), not accuracy evidence. Only the branch's zeros are asserted: they are
 * the refusal (replayTempValidity.test.ts asserts the same rules per hour). Main's values are recorded,
 * never asserted, beyond being measured over the same hours.
 */
import { loadFixture } from '../../test-support/backtest/load';
import { metric } from '../../test-support/backtest/registry';
import { replayChargeHourly, replaySohAtEachCrank, tempValidityEntries, type ChargeHour } from '../../test-support/backtest/replay';

const F733 = '441d644f733a_20260929_20261020';
/** 10-18 11:00Z (true clock), the first replay hour after the sensor stopped (as replayTempValidity). */
const FREEZE_HOUR = 1792321200;

describe('B1.6 frozen-temperature refusals, measured on both baseline columns (B2.5)', () => {
  const fx = loadFixture(F733);
  /** False only in baseline mode on a checkout without B1.6 (main 5fb267f). */
  const b16 = tempValidityEntries() != null;

  describe.each(['connected', 'disconnected'] as const)('the charge figure after the freeze, %s', (mode) => {
    // In beforeAll, not at collection, so a filtered run does not replay.
    let frozen: ChargeHour[] = [];
    beforeAll(() => { frozen = replayChargeHourly(fx, mode).filter((h) => h.t >= FREEZE_HOUR); });

    it('hours converting the stuck temperature to a percentage, and counts not capped at Rough', () => {
      // A voltage-tier or last-rest figure converts a resting voltage at the stuck 19.63 C. A count may be
      // shown after the freeze only capped at Rough (store.ts withTempValidity).
      const converted = frozen.filter((h) => h.figure.kind === 'voltage' || h.figure.kind === 'last-rest').length;
      const uncapped = frozen.filter((h) => h.figure.kind === 'measured' && h.figure.label !== 'Rough').length;
      const spec = (value: number, note: string) => ({
        algorithm: 'soc', unit: 'hours', value, n: frozen.length, direction: 'lower-is-better' as const, inSample: true,
        role: 'count' as const, fixture: F733, note,
      });
      const convNote = `${mode} replay, hours from 10-18 11:00Z whose figure is 'voltage' or 'last-rest' (a conversion at the stuck temperature)`;
      const capNote = `${mode} replay, hours from 10-18 11:00Z whose 'measured' count is labelled above Rough`;
      if (mode === 'connected') {
        metric('soc.freezeConvertedHoursConnected', { ...spec(converted, convNote), baselineKey: 'soc.freezeConvertedHoursConnected' });
        metric('soc.freezeUncappedCountHoursConnected', { ...spec(uncapped, capNote), baselineKey: 'soc.freezeUncappedCountHoursConnected' });
      } else {
        metric('soc.freezeConvertedHoursDisconnected', { ...spec(converted, convNote), baselineKey: 'soc.freezeConvertedHoursDisconnected' });
        metric('soc.freezeUncappedCountHoursDisconnected', { ...spec(uncapped, capNote), baselineKey: 'soc.freezeUncappedCountHoursDisconnected' });
      }
      expect(frozen.length).toBeGreaterThan(50);
      if (b16) {
        expect(converted).toBe(0);
        expect(uncapped).toBe(0);
      }
    });
  });

  it('cranks the health replay marks frozen by the newest crank of the freeze (#95)', () => {
    const pts = replaySohAtEachCrank(fx);
    const at95 = pts.find((p) => p.seq === 95);
    expect(at95).toBeDefined();
    metric('soh.frozenMarkedAt95', {
      algorithm: 'soh', unit: 'cranks', value: at95!.frozenMarked, n: pts.length, direction: 'none', inSample: true, role: 'count',
      baselineKey: 'soh.frozenMarkedAt95', fixture: F733,
      note: 'headline-window cranks markFrozenTemps marks when #95 arrives; #85-95 sit inside the seeded TEMP_FROZEN',
    });
    // B1.6 (annotations and the parked rule): #85-95, all eleven (replayTempValidity pins the same).
    if (b16) expect(at95!.frozenMarked).toBe(11);
  });
});
