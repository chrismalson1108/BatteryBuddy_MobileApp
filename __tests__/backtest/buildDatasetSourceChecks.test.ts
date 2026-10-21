/**
 * Runs the data-free half of scripts/backtest/test_build_dataset.py (its SourceChecks class) inside the
 * jest gate, so CI exercises the Python fixture builder too: the export columns it reads still exist in
 * exportBuilder.ts, the dq bits match the codec, forbidden columns are refused, and soaked/rested8h are
 * never assumed across a log hole.
 *
 * The data tests need the raw bb-read pull, which is not committed; they are not run here (the raw
 * variables are removed from the child's environment). Without a python3 >= 3.11 (datetime.UTC) this is reported
 * SKIPPED, never passed.
 */
import { spawnSync } from 'child_process';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'backtest', 'test_build_dataset.py');

const probe = spawnSync('python3', ['-I', '-c', 'import sys; print(sys.version_info >= (3, 11))'], { encoding: 'utf8' });
const havePython = probe.status === 0 && probe.stdout.trim() === 'True';

describe('scripts/backtest/test_build_dataset.py SourceChecks (no data needed)', () => {
  (havePython ? it : it.skip)('pass under python3 -I', () => {
    const env = { ...process.env };
    delete env.BB_BACKTEST_RAW;
    delete env.BB_BACKTEST_REFERENCE;
    const r = spawnSync('python3', ['-I', SCRIPT, 'SourceChecks'], { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 });
    const out = `${r.stdout}\n${r.stderr}`;
    expect([r.status, out.match(/^(OK|FAILED).*$/m)?.[0]]).toEqual([0, 'OK']);
    // every source check ran; none was skipped
    expect(out).toMatch(/^Ran 7 tests/m);
    expect(out).not.toMatch(/skipped/);
  });
});
