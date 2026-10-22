#!/usr/bin/env node
/**
 * Pack one device's real data into a bbfx/1 backtest fixture (plan B1.1).
 *
 *   node scripts/backtest/pack_fixture.mjs <pack_input_<device>.json> [--out-dir DIR] [--dry-run] [--json]
 *   node scripts/backtest/pack_fixture.mjs --decode <file.bbfx.json.gz>      (prints the decoded rows)
 *
 * The input comes from `python3 -I scripts/backtest/build_dataset.py build <in> <out>`. The output is
 * <device>_<from YYYYMMDD>_<to YYYYMMDD>.bbfx.json.gz (gzip -9) in --out-dir (default
 * __tests__/fixtures/backtest), and an entry appended to MANIFEST.json there.
 *
 * ⚠️ A NEW PULL ADDS A FILE AND NEVER REWRITES AN OLD ONE. An existing file of the same name is left
 * alone if its content is identical and refused otherwise; an existing manifest entry is never edited.
 *
 * Refuses (exit 2, nothing written): a row with no true-clock time, a device with no ratings, a
 * simulator/bench device, a location or owner column, a period over 31 days, any value that would not
 * decode back exactly (LOSSY), and any file over budget (test-support/backtest/bbfxCodec.js BUDGET).
 *
 * The sha256 in the manifest is of the DECOMPRESSED JSON: the gzip bytes carry the zlib build's OS byte,
 * so they are not portable between macOS and Linux, while the JSON is.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const codec = require(path.join(ROOT, 'test-support', 'backtest', 'bbfxCodec.js'));

function usage(msg) {
  if (msg) console.error(msg);
  console.error('usage: node scripts/backtest/pack_fixture.mjs <pack_input.json> [--out-dir DIR] [--dry-run] [--json]\n'
    + '       node scripts/backtest/pack_fixture.mjs --decode <file.bbfx.json.gz>');
  process.exit(64);
}

function readManifest(dir) {
  const p = path.join(dir, 'MANIFEST.json');
  if (!fs.existsSync(p)) return { format: codec.MANIFEST_FORMAT, files: [] };
  const m = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (m.format !== codec.MANIFEST_FORMAT) throw new Error(`${p} is not ${codec.MANIFEST_FORMAT}`);
  return m;
}

function main(argv) {
  const args = [...argv];
  if (args[0] === '--decode') {
    if (!args[1]) usage('--decode needs a file');
    const fx = codec.decodeFixture(codec.gunzip(fs.readFileSync(args[1])));
    process.stdout.write(JSON.stringify(fx));
    return 0;
  }
  let outDir = path.join(ROOT, '__tests__', 'fixtures', 'backtest');
  let dry = false;
  let asJson = false;
  const pos = [];
  while (args.length) {
    const a = args.shift();
    if (a === '--out-dir') outDir = path.resolve(args.shift() ?? usage('--out-dir needs a value'));
    else if (a === '--dry-run') dry = true;
    else if (a === '--json') asJson = true;
    else if (a.startsWith('--')) usage(`unknown option ${a}`);
    else pos.push(a);
  }
  if (pos.length !== 1) usage();
  const input = JSON.parse(fs.readFileSync(pos[0], 'utf8'));

  const { text, header, body } = codec.encodeFixture(input);
  const gz = codec.gzip(text);
  const sizes = {
    jsonBytes: Buffer.byteLength(text, 'utf8'),
    gzBytes: gz.length,
    waveformsGzBytes: codec.gzip(JSON.stringify(body.waveforms)).length,
  };
  const file = codec.fixtureFileName(header);
  const manifest = readManifest(outDir);
  const others = manifest.files.filter((f) => f.file !== file);
  const otherGz = others.reduce((n, f) => n + f.gz_bytes, 0);
  codec.checkBudget(sizes, otherGz);

  const entry = {
    file,
    device: header.device,
    period: header.period,
    source: header.source,
    pulled_at: header.pulled_at,
    sha256: codec.sha256(text),
    sha256_rows: header.sha256_rows,
    json_bytes: sizes.jsonBytes,
    gz_bytes: sizes.gzBytes,
    waveforms_gz_bytes: sizes.waveformsGzBytes,
    row_counts: header.row_counts,
    dq_counts: header.dq_counts,
    clock_unreliable: header.dq_counts.CLOCK_UNRELIABLE > 0,
  };

  const report = () => {
    if (asJson) process.stdout.write(`${JSON.stringify(entry)}\n`);
    else {
      console.log(`${file}\n  json ${sizes.jsonBytes} B, gz ${sizes.gzBytes} B, waveforms gz ${sizes.waveformsGzBytes} B`
        + `\n  sha256 ${entry.sha256}\n  rows ${JSON.stringify(header.row_counts)}`);
    }
  };
  if (dry) {
    report();
    return 0;
  }

  const target = path.join(outDir, file);
  const existing = manifest.files.find((f) => f.file === file);
  if (fs.existsSync(target)) {
    const old = codec.gunzip(fs.readFileSync(target));
    if (codec.sha256(old) !== entry.sha256) {
      throw new codec.Refusal('NO_REWRITE', `${file} exists with different content; a new pull must get a new file`);
    }
  }
  if (existing && existing.sha256 !== entry.sha256) {
    throw new codec.Refusal('NO_REWRITE', `MANIFEST.json already lists ${file} with sha256 ${existing.sha256}`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  if (!fs.existsSync(target)) fs.writeFileSync(target, gz);
  if (!existing) {
    manifest.files = [...manifest.files, entry].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
    fs.writeFileSync(path.join(outDir, 'MANIFEST.json'), `${JSON.stringify(manifest, null, 1)}\n`);
  }
  report();
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  if (e instanceof codec.Refusal) {
    console.error(`refused: ${e.message}`);
    process.exitCode = 2;
  } else {
    throw e;
  }
}
