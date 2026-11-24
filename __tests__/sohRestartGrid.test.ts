/**
 * B4.4 review round 1 (note, C2): on a car that never rests 8 h (restarts only), no health alert is lost or
 * made shallower against batch-1 head - pinned over a 495-scenario grid run through each version's own
 * computeSoh and evaluateAlerts (test-support/sohRestartGrid.ts; the before column is
 * __tests__/fixtures/sohRestartGrid_before.json, produced in a `git archive` of 349b78c).
 *
 * ⚠️ SYNTHETIC (model-conditional): a regression comparison, not evidence.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { sohRestartGrid } from '../test-support/sohRestartGrid';

const BEFORE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'sohRestartGrid_before.json'), 'utf8')) as {
  script_sha256: string; cells: [string, string[]][];
};
const depth = (cs: readonly string[]) => Math.max(0, ...cs.map((c) => (c.startsWith('soh_replace') ? 2 : c.startsWith('soh_watch') ? 1 : 0)));

test('the before column belongs to this harness', () => {
  const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', 'test-support', 'sohRestartGrid.ts'))).digest('hex');
  expect(BEFORE.script_sha256).toBe(sha);
});

test('restarts only, 495 scenarios: no soh alert shallower than batch-1 head; the deeper ones, pinned', () => {
  const after = sohRestartGrid();
  expect(after.map((c) => c.key)).toEqual(BEFORE.cells.map((c) => c[0]));
  const lower = after.filter((c, i) => depth(c.cands) < depth(BEFORE.cells[i][1])).map((c) => c.key);
  const higher = after.map((c, i) => ({ c, b: BEFORE.cells[i][1] })).filter(({ c, b }) => depth(c.cands) > depth(b))
    .map(({ c, b }) => `${c.key}:${b.join(',')}->${c.cands.join(',')}`);
  expect(lower).toEqual([]);
  // watch -> replace where B3.3's precision interval reaches the replace line ('threshold', D12).
  expect([...higher].sort()).toEqual([
    'k1.45|5|12.4:soh_watch:warn->soh_replace:critical', 'k1.45|5|12.525:soh_watch:warn->soh_replace:critical',
    'k1.45|5|12.65:soh_watch:warn->soh_replace:critical', 'k1.50|5|12.4:soh_watch:warn->soh_replace:critical',
    'k1.50|5|12.525:soh_watch:warn->soh_replace:critical', 'k1.50|5|12.65:soh_watch:warn->soh_replace:critical',
    'k1.50|mixed|12.525:soh_watch:warn->soh_replace:critical', 'k1.50|mixed|12.65:soh_watch:warn->soh_replace:critical',
    // OPEN_WORK E45: COLD_CURVE.factor 0.5 -> 1.0 (a tightening) widens each cold start's per-crank width in the
    // precision interval, which now reaches the replace line on eight more cells (D12): deeper, never shallower.
    'k1.40|5|12.4:soh_watch:warn->soh_replace:critical', 'k1.40|5|12.525:soh_watch:warn->soh_replace:critical',
    'k1.40|5|12.65:soh_watch:warn->soh_replace:critical', 'k1.45|mixed|12.525:soh_watch:warn->soh_replace:critical',
    'k1.45|mixed|12.65:soh_watch:warn->soh_replace:critical', 'k1.50|15|12.4:soh_watch:warn->soh_replace:critical',
    'k1.50|15|12.525:soh_watch:warn->soh_replace:critical', 'k1.50|15|12.65:soh_watch:warn->soh_replace:critical',
  ].sort());
  const tally = (cells: readonly string[][]) => [0, 1, 2].map((d) => cells.filter((cs) => depth(cs) === d).length);
  expect(tally(BEFORE.cells.map((c) => c[1]))).toEqual([161, 70, 264]);
  expect(tally(after.map((c) => c.cands))).toEqual([161, 54, 280]); // E45: was [161, 62, 272]
});
