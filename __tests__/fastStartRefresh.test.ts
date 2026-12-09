/**
 * F1 part B: making refreshFleet cheaper changed no figure. The REAL refreshFleet, over the real src/db,
 * on the two committed real fixtures (733a and the Falcon, 7402), must produce summaries identical to the
 * ones the code BEFORE F1 produced (base d38b014), byte for byte through the fleet cache's codec - every
 * figure, tier, range, reason, anchor and input - on the first refresh of a launch (cold session caches)
 * and on the second (warm).
 *
 * The "before" file __tests__/fixtures/fastStart_summaries_before.json was written by this test with
 * F1_WRITE_GOLDEN=1 on the code before F1's speed-ups: first at d38b014; re-written at the merge with B5.5
 * (which changes summaries, e.g. lastRest.excluded) on B5.5's head f6c65d4, with only this test, its two
 * helpers and the cache codec added, so it still proves F1 changes no figure. Re-written again for OPEN_WORK.md
 * E8 (firmware 0.40.0's linear SOH): checked field by field against the previous file, only 733a's `soh`
 * object moved (values, precision edges, terms, tiers - Rough to withheld); every band, legacy band and subset
 * band is identical, the Falcon's summaries and every non-health field are byte-identical. Random row ids are replaced
 * by placeholders; the clock is held at the fixture's last row + 600 s. Re-written again for OPEN_WORK.md
 * E12 (Chris, 2026-11-04, "Show the health. I don't care."): checked field by field against the previous
 * file, only 733a's withheld health_pct `q` objects (the headline and all three subsets) gained
 * `wideRangeFigure` - no value, tier, band, cap, term or reason moved, and the Falcon's summaries and every
 * non-health field are still byte-identical. Re-written again for OPEN_WORK.md E35 (Chris, 2026-11-11: My Vehicles
 * must show the vehicle screen's state of charge): checked field by field against the previous file, only `lastRest`
 * moved, to the rest the vehicle screen quotes (state/restInputs.ts loadShownLastRest). 733a's is the same reading
 * and gained `tempValid: false` (its tempC was already null); the Falcon's moved from the stored 65-minute reading
 * (12.276 V, rested 3,900 s, temperature not measured) to the settled 09-28 rest the screen shows (12.151 V, rested
 * 54,031 s, 29.94 C), still excluded by the same window. Every other field of both summaries is byte-identical.
 * Re-written again for OPEN_WORK.md E40 (Chris, 2026-11-11: "It should always be showing the latest SOC"): checked
 * field by field against the previous file, the one change is 733a's `lastRest` gaining `prior` (cold and warm alike),
 * the newest older rest the charge figure may quote while the newest is excluded: the board's 12-hour reading of
 * 10-16 (1792100027, 12.551 V, 44.375 C, rested 43,200 s, driven since). The Falcon's summaries and every other field
 * of 733a's are byte-identical.
 * Re-written again for OPEN_WORK.md E45 (A4: a new battery's rated-basis health alert says to check the rating): checked
 * field by field against the previous file, the one change is 733a's `soh.legacy` gaining `basis: "rated"` (cold and
 * warm alike) - the reference today's rule graded against, which the alert words a new battery by. Every value, band
 * and every other field of both fixtures is byte-identical (the cold-curve factor moved nothing: 733a's cranks are
 * 21-45 C, all at or above COLD_CURVE.checkedMinC).
 * Re-written again for OPEN_WORK.md E45 F2 (schema v25: devices.temp_trim_c / largest_free_block / min_free_heap):
 * checked string by string against the previous file, the ONLY change in all four summaries is the device row gaining
 * `"temp_trim_c":null,"largest_free_block":null,"min_free_heap":null` (the fixtures predate firmware 0.47.0); with
 * those three keys removed every summary is byte-identical. No figure moved.
 * Edited for OPEN_WORK.md E46 D1 (the factor "Cranking voltage" judges isWeakCrank's sustained voltage, not vMin):
 * checked string by string against the previous file, the ONLY change is 733a's factor (cold and warm alike), from
 * `dips to 7.65 V — below the 9.6 V floor` [warn] to `not judged: no full stored trace of these starts` [context],
 * because fixtureDb loads no traces and a start without one has no verdict (isWeakCrank never falls back to vMin).
 * With that one factor object removed every summary is byte-identical; the Falcon's summaries did not move at all.
 * Then, for the D1 review (the factor judges every start of the last 45 days, not only the headline's), that factor's
 * value only: `not judged: no full stored trace of the starts in the last 45 days`. Still no trace, so still not judged.
 * Re-written again for OPEN_WORK.md E46 (PR #149, question 2, decided under Chris's delegation 2026-12-02: no
 * end-of-life verdict beside a withheld health figure): checked field by field against the previous file, the ONLY
 * change is 733a's summary (cold and warm alike) losing `eol` (it read "at" the replace line, 101 % of it, beside a
 * health figure withheld at 6-78 %) and gaining `eolWithheld` with fleetHealth's EOL_WITHHELD_HEALTH reason. The
 * Falcon's summaries and every other field of 733a's are byte-identical.
 * Both re-writes above were merged on batch/js-build-82 and the golden regenerated there: checked field by field
 * against origin/main's file, 733a's summaries differ ONLY in those two ways and the Falcon's are byte-identical.
 * Re-written again for OPEN_WORK.md E52 (Chris, 2026-12-05: the charge estimate uses the in-car resting-voltage
 * predictor with the best error, the settling correction): checked field by field against the previous file, the ONLY
 * changes are two added fields in all four summaries, the correction's clock: `chargeInputs.stop.earliestS` (733a
 * 1792520631, its newest 13.2 V row; the Falcon null, none in its log) and `lastRest.sinceEarliestStopS` (733a 61,878 s,
 * the Falcon 54,032 s; both rests read after 12 h, so neither is corrected). With those two keys removed every summary
 * is byte-identical. No figure moved. Then, for E52's third review (a parked reading is corrected only after 10 minutes
 * without a load), one more added field in all four, `chargeInputs.stop.quietSinceS`, where the run of quiet rows that
 * ends at the log's newest row begins (733a null, its newest row not quiet; the Falcon 1790915807). With it removed
 * every summary is byte-identical to the previous file. No figure moved.
 * Re-written again for OPEN_WORK.md E54 (Luke's review, 2026-12-08: show R against a new battery's R behind the health
 * %): checked field by field against the previous file, the ONLY change is 733a's `soh` gaining `reference` (cold and
 * warm alike, 0.0035437 ohm: the rated-basis R_ref its 43.9 % was taken against). With that key removed every summary
 * is byte-identical; the Falcon's (no headline health figure) did not move at all. No figure moved.
 *
 * ⚠️ LABELS. These are IN-SAMPLE REGRESSION PINS: "the same inputs give the same outputs as before". They
 * say nothing about accuracy. The fixtures are loaded as test-utils/fixtureDb.ts approximates a phone's
 * database (board-clock samples, cranks and readings; the analysis annotations).
 */
import * as fs from 'fs';
import * as path from 'path';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { fixtureClockS, seedFixture } from '../test-utils/fixtureDb';

jest.setTimeout(300_000);

const GOLDEN = path.join(__dirname, 'fixtures', 'fastStart_summaries_before.json');
const NAMES = ['441d644f733a_20260929_20261020', '441d644f7402_20260925_20261002'];
const WRITE = process.env.F1_WRITE_GOLDEN === '1';

let h: StoreHarness | null = null;
afterEach(async () => { await h?.dispose(); h = null; jest.restoreAllMocks(); });

async function summariesOf(name: string): Promise<{ cold: string; warm: string }> {
  const nowS = fixtureClockS(name);
  jest.spyOn(Date, 'now').mockReturnValue(nowS * 1000);
  h = loadStore();
  const s = await seedFixture(h, name);
  const { encodeFleet } = require('../src/state/fleetCache') as typeof import('../src/state/fleetCache');
  const norm = (text: string) => text.split(s.vehicleId).join('<vehicle>').split(s.batteryId).join('<battery>');
  await h.useApp.getState().refreshFleet();
  const cold = norm(encodeFleet(h.useApp.getState().fleet));
  await h.useApp.getState().refreshFleet();
  const warm = norm(encodeFleet(h.useApp.getState().fleet));
  return { cold, warm };
}

describe('refreshFleet on the real fixtures: identical to the code before F1 (in-sample regression pin)', () => {
  const golden: Record<string, { cold: string; warm: string }> = WRITE || !fs.existsSync(GOLDEN) ? {} : JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const written: Record<string, { cold: string; warm: string }> = {};
  afterAll(() => { if (WRITE) fs.writeFileSync(GOLDEN, `${JSON.stringify(written, null, 1)}\n`); });

  for (const name of NAMES) {
    test(`${name}: cold and warm summaries equal the base commit's`, async () => {
      const got = await summariesOf(name);
      // The fixture really exercises the figures: a vehicle with a device, a battery and graded cranks.
      const fleet = h!.useApp.getState().fleet;
      expect(fleet).toHaveLength(1);
      expect(fleet[0].device?.device_id).toBe(name.slice(0, 12));
      expect(fleet[0].soh?.cranksSeen ?? 0).toBeGreaterThan(5);
      if (WRITE) { written[name] = got; return; }
      expect(golden[name]).toBeDefined();
      expect(got.cold).toBe(golden[name].cold);
      expect(got.warm).toBe(golden[name].warm);
    });
  }
});
