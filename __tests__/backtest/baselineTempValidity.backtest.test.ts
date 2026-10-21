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
 * clock, the 10-18 sensor freeze), not accuracy evidence. On the branch only the refusals are asserted
 * (no conversion at the stuck temperature, no count above Rough, and an hour with no figure says why);
 * replayTempValidity.test.ts asserts the same rules per hour. The Rough-count and no-figure counts are
 * recorded, not asserted, so a later package that shows the Rough-capped count (B3.2) moves them in the
 * report without editing this file. Main's values are recorded, never asserted, beyond being measured
 * over the same hours.
 */
import { loadFixture } from '../../test-support/backtest/load';
import { metric } from '../../test-support/backtest/registry';
import { replayChargeHourly, replaySohAtEachCrank, tempValidityEntries, type ChargeHour } from '../../test-support/backtest/replay';

const F733 = '441d644f733a_20260929_20261020';
/**
 * 10-18 11:00Z (true clock), the replay hour in which the sensor stopped (as replayTempValidity). B5.3 made the
 * wording exact: the 56 replay hours from here are that 11:00Z hour, whose temperature is null from the TEMP_INVALID
 * lead-up (44 null readings and a 41.25 C spike) that starts at board 10:54:05Z (dataset README flag 2;
 * dataQuality.ts), plus 55 hours with the sensor stuck at 19.63 C (the freeze is about 55.4 h long, B3.6/B4.3). The
 * first STUCK reading, the date alerts.ts gives the fault, is 11:08:16Z.
 */
const FREEZE_HOUR = 1792321200;

describe('B1.6 frozen-temperature refusals, measured on both baseline columns (B2.5)', () => {
  const fx = loadFixture(F733);
  /** False only in baseline mode on a checkout without B1.6 (main 5fb267f). */
  const b16 = tempValidityEntries() != null;

  describe.each(['connected', 'disconnected'] as const)('the charge figure after the freeze, %s', (mode) => {
    // In beforeAll, not at collection, so a filtered run does not replay.
    let frozen: ChargeHour[] = [];
    beforeAll(() => { frozen = replayChargeHourly(fx, mode).filter((h) => h.t >= FREEZE_HOUR); });

    it('hours converting the stuck temperature, counts above Rough, Rough counts, and hours with no figure', () => {
      // A voltage-tier or last-rest figure converts a resting voltage at the stuck 19.63 C (refused by
      // B1.6). A count shown after the freeze must be capped at Rough (store.ts withTempValidity).
      //
      // What batch 1 actually shows (B2.5 review, checked per hour): no charge figure at all, in every
      // freeze hour of both modes. Connected: the live count is anchored but marked tempValid false, and
      // chargeFigure's stale-anchor rule lets the newer last rest outrank it; that rest has tempC null,
      // so it is not converted and the card reads "not computed (temperature not measured)". The count
      // is therefore never re-anchored at the stuck temperature and never shown, capped or not.
      // Disconnected: the seed is refused, there is no state, and the card reads the same. So the
      // batch-1 zero in the "above Rough" count is vacuous (there is no count to cap); the change B1.6
      // made is recorded by the no-figure count, which main (no B1.6) has at 0.
      const converted = frozen.filter((h) => h.figure.kind === 'voltage' || h.figure.kind === 'last-rest').length;
      const uncapped = frozen.filter((h) => h.figure.kind === 'measured' && h.figure.label !== 'Rough').length;
      const rough = frozen.filter((h) => h.figure.kind === 'measured' && h.figure.label === 'Rough').length;
      const none = frozen.filter((h) => h.figure.kind === 'none');
      const spec = (value: number, note: string) => ({
        algorithm: 'soc', unit: 'hours', value, n: frozen.length, direction: 'none' as const, inSample: true,
        role: 'count' as const, fixture: F733, note,
      });
      const from = `${mode} replay, hours from 10-18 11:00Z`;
      const M = mode === 'connected' ? 'Connected' : 'Disconnected';
      const rows: [string, number, 'lower-is-better' | 'none', string][] = [
        [`soc.freezeConvertedHours${M}`, converted, 'lower-is-better', `${from} whose figure is 'voltage' or 'last-rest' (a conversion at the stuck temperature)`],
        [`soc.freezeUncappedCountHours${M}`, uncapped, 'lower-is-better', `${from} whose 'measured' count is labelled above Rough (vacuous where no count is shown: see freezeNoFigureHours)`],
        [`soc.freezeRoughCountHours${M}`, rough, 'none', `${from} whose 'measured' count is shown capped at Rough`],
        [`soc.freezeNoFigureHours${M}`, none.length, 'none', `${from} whose figure kind is 'none' (no charge shown)`],
      ];
      for (const [id, value, direction, note] of rows) metric(id, { ...spec(value, note), direction, baselineKey: id });
      expect(frozen.length).toBeGreaterThan(50);
      // The four counts partition the hours (a figure is one of measured, voltage, last-rest, none).
      expect(converted + uncapped + rough + none.length).toBe(frozen.length);
      if (b16) {
        // The refusals: nothing converted at the stuck temperature, no count above Rough.
        expect(converted).toBe(0);
        expect(uncapped).toBe(0);
        // An hour with no figure must say why (D6), never the generic "not measured".
        expect([...new Set(none.map((h) => h.figure.label))]).toEqual(none.length ? ['not computed (temperature not measured)'] : []);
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
