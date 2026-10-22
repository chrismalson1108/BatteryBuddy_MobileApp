/**
 * The real-data backtest fixtures stay small (plan B1.1 budget): each .gz <= 400 KB, each decoded JSON
 * <= 1.5 MB, all fixtures <= 4 MB, and the waveforms of one file <= 300 KB gzipped. 1 KB = 1000 B.
 *
 * ⚠️ THE LIMITS ARE PINNED AS LITERALS HERE, NOT READ BACK FROM THE CODEC, so raising BUDGET in
 * test-support/backtest/bbfxCodec.js to make a big pull fit fails this test instead of passing it. A
 * pull that does not fit is split into shorter periods (one file per device per pull, 31 days or less).
 */
import * as fs from 'fs';
import * as path from 'path';
import * as codec from '../test-support/backtest/bbfxCodec';
import { FIXTURE_DIR, readManifest } from '../test-support/backtest/load';

const GZ_MAX = 400_000;
const JSON_MAX = 1_500_000;
const TOTAL_GZ_MAX = 4_000_000;
const WAVEFORMS_GZ_MAX = 300_000;

describe('backtest fixture budget', () => {
  const files = readManifest().files;

  it('the codec enforces exactly the plan\'s limits', () => {
    expect(codec.BUDGET).toEqual({
      gzBytesMax: GZ_MAX, jsonBytesMax: JSON_MAX, totalGzBytesMax: TOTAL_GZ_MAX, waveformsGzBytesMax: WAVEFORMS_GZ_MAX,
      maxPeriodDays: 31,
    });
  });

  it('there is at least one fixture to measure', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files.map((f) => [f.file]))('%s is within every per-file limit', (file) => {
    const buf = fs.readFileSync(path.join(FIXTURE_DIR, file));
    expect(buf.length).toBeLessThanOrEqual(GZ_MAX);
    const text = codec.gunzip(buf);
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(JSON_MAX);
    // Re-measured here rather than trusted from the manifest: gzip -9 of the waveforms section alone.
    const { body } = codec.parseFixtureText(text);
    expect(codec.gzip(JSON.stringify(body.waveforms)).length).toBeLessThanOrEqual(WAVEFORMS_GZ_MAX);
  });

  it('all fixtures together are within 4 MB, and the manifest\'s sizes are the files\' own', () => {
    let total = 0;
    for (const f of files) {
      const size = fs.statSync(path.join(FIXTURE_DIR, f.file)).size;
      expect([f.file, f.gz_bytes]).toEqual([f.file, size]);
      total += size;
    }
    expect(total).toBeLessThanOrEqual(TOTAL_GZ_MAX);
  });

  it('nothing else is stored in the fixture directory', () => {
    const allowed = new Set(['MANIFEST.json', ...files.map((f) => f.file)]);
    expect(fs.readdirSync(FIXTURE_DIR).filter((n) => !allowed.has(n))).toEqual([]);
  });
});
