/**
 * The real-data backtest fixtures (plan B1.1): integrity, flags, context and the codec's round trip.
 *
 * ⚠️ LABELS. Every count pinned here is an IN-SAMPLE REGRESSION PIN: it checks that the packed fixture
 * still carries exactly the rows and flags of the independently built analysis2 dataset (its README and
 * counts.json, 2026-10-20 pull at 19:04Z), so a packer or flag change cannot drift silently. None of
 * them is an accuracy figure, and none may be quoted as one. The board-clock checks are data-QA pins on
 * the same data (they show the logged samples carry the board's own voltage on 733a and not on 7402).
 */
jest.mock('expo-sqlite', () => require('../../test-utils/expoSqliteShim'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { rowToCrank, type CrankRow } from '../../src/db';
import * as codec from '../../test-support/backtest/bbfxCodec';
import {
  FIXTURE_DIR, decodeFixtureText, fixtureNames, keptSamples, loadFixture, readFixtureText, readManifest,
} from '../../test-support/backtest/load';
import { DQ_BITS, type DqKind, type Fixture } from '../../test-support/backtest/types';

jest.setTimeout(60_000);

const F733 = '441d644f733a_20260929_20261020.bbfx.json.gz';
const F7402 = '441d644f7402_20260925_20261002.bbfx.json.gz';
const at = (isoZ: string) => Date.parse(isoZ) / 1000;
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const r1 = (x: number) => Math.round(x * 10) / 10;

// D20 (plan 14.0, provisional): the temporary ground test, [from, to).
const GROUND_FROM = at('2026-10-18T02:50:00Z');
const GROUND_TO = at('2026-10-20T05:00:00Z');

describe('the manifest and the directory agree, and every file verifies', () => {
  const manifest = readManifest();

  it('lists exactly the fixture files on disk, both of them', () => {
    const onDisk = fs.readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.bbfx.json.gz')).sort();
    expect(manifest.files.map((f) => f.file)).toEqual(onDisk);
    expect(fixtureNames()).toEqual([F733, F7402]);
  });

  it.each([F733, F7402])('%s: sha256, sizes and file name match its manifest entry and header', (file) => {
    const { entry, text } = readFixtureText(file);
    expect(Buffer.byteLength(text, 'utf8')).toBe(entry.json_bytes);
    expect(fs.statSync(path.join(FIXTURE_DIR, file)).size).toBe(entry.gz_bytes);
    const fx = loadFixture(file);
    expect(codec.fixtureFileName(fx.header)).toBe(file);
    expect(fx.header.sha256_rows).toBe(entry.sha256_rows);
    expect(fx.header.device).toBe(entry.device);
    expect(fx.header.period).toEqual(entry.period);
    expect(fx.header.row_counts).toEqual(entry.row_counts);
    expect(fx.header.dq_counts).toEqual(entry.dq_counts);
  });

  it('a fixture whose bytes changed is refused, never decoded', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bbfx-'));
    try {
      fs.copyFileSync(path.join(FIXTURE_DIR, 'MANIFEST.json'), path.join(dir, 'MANIFEST.json'));
      const { text } = readFixtureText(F7402);
      // one character of the header changes: same length, same structure, different data
      const tampered = text.replace('"pulled_at":"2026-10-20T19:04:29Z"', '"pulled_at":"2026-10-20T19:04:28Z"');
      expect(tampered).not.toBe(text);
      fs.writeFileSync(path.join(dir, F7402), codec.gzip(tampered));
      expect(() => readFixtureText(F7402, dir)).toThrow(/does not match MANIFEST\.json/);
      // ...and a body edit is caught by sha256_rows even when someone re-hashes the manifest
      const body = text.replace(/"calibration":\[\{"read_at":(\d+)/, (_m, n) => `"calibration":[{"read_at":${Number(n) + 1}`);
      expect(body).not.toBe(text);
      expect(() => decodeFixtureText(F7402, body)).toThrow(/sha256_rows/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a name the manifest does not list is refused', () => {
    expect(() => loadFixture('441d644f733a_20991231_20991231')).toThrow(/not in MANIFEST/);
  });
});

describe('headers: ratings, chemistry and vehicle travel with the data', () => {
  it.each([
    [F733, '441d644f733a', '36b6a175-9e15-484f-b877-8c6eb1d7b1da', 640, 50, 1685638800, '2015 Toyota Camry'],
    [F7402, '441d644f7402', 'b37e3811-cffe-44df-a508-81af80fd3ed4', 640, 50, 1635786000, 'Honda Beats me'],
  ])('%s', (file, device, batteryId, cca, ah, installedAt, vehicle) => {
    const h = loadFixture(file).header;
    expect(h.format).toBe('bbfx/1');
    expect(h.device).toBe(device);
    expect(h.battery).toEqual({ id: batteryId, chemistry: 0, rated_cca: cca, rated_ah: ah, installed_at: installedAt });
    expect(h.vehicle.make_model_year).toBe(vehicle);
    expect(h.source).toBe('bb-read');
    expect(h.pulled_at).toBe('2026-10-20T19:04:29Z');
    // the waveforms were re-pulled read-only by B1.1 ~5 h after the analysis2 pull; each section says when
    expect(h.pulled_at_by_section).toEqual({ samples: '2026-10-20T19:04:29Z', cranks: '2026-10-20T19:04:29Z',
      waveforms: '2026-10-20T23:56:46Z', estimator: '2026-10-20T19:04:29Z', calibration: '2026-10-20T19:04:29Z',
      ocvReadings: '2026-10-20T19:04:29Z' });
    expect(h.period.to_s - h.period.from_s).toBeLessThanOrEqual(codec.BUDGET.maxPeriodDays * 86400);
  });
});

describe('never packed: locations, GPX, owner, email, the simulator devices', () => {
  it.each([F733, F7402])('%s', (file) => {
    const { text } = readFixtureText(file);
    expect(codec.findForbidden(JSON.parse(text), '$')).toBeNull();
    expect(codec.findForbidden(loadFixture(file), '$')).toBeNull();
    for (const sim of codec.EXCLUDED_DEVICES) expect(text).not.toContain(sim);
    // as JSON keys: the Rice streams are base64, which spells any short word somewhere
    expect(text).not.toMatch(/"[a-z_]*(owner|email|latitude|longitude|gpx|location)[a-z_]*"\s*:/i);
  });
});

describe('flag counts reproduce the analysis2 dataset (in-sample regression pins)', () => {
  const count = (fx: Fixture, bit: number) => fx.samples.filter((s) => s.dq & bit).length;

  it('733a: 87,433 rows, 87,206 kept; frozen 10,968; shifted 3,279; interleave-dropped 227; rail 2', () => {
    const fx = loadFixture(F733);
    expect(fx.samples).toHaveLength(87433);
    expect(keptSamples(fx)).toHaveLength(87206);
    expect(count(fx, DQ_BITS.TEMP_FROZEN)).toBe(10968);
    expect(count(fx, DQ_BITS.CLOCK_SHIFTED)).toBe(3279);
    expect(count(fx, DQ_BITS.INTERLEAVED)).toBe(227);
    expect(count(fx, DQ_BITS.RAIL)).toBe(2);
    expect(count(fx, DQ_BITS.BENCH)).toBe(0);
    expect(count(fx, DQ_BITS.TEMP_INVALID)).toBe(119); // 85 in the lead-up (44 nulls, the 41.25 C read, 40 others) + 34 in the boot burst
    expect(count(fx, DQ_BITS.BOOT_BURST)).toBe(34);
    expect(count(fx, DQ_BITS.MULTISTREAM_WINDOW)).toBe(308);
    expect(count(fx, DQ_BITS.GROUND_TEST)).toBe(10030);
    expect(count(fx, DQ_BITS.EARLY_FW_ERA)).toBe(12830);
    expect(count(fx, DQ_BITS.CLOCK_UNRELIABLE)).toBe(0);
  });

  it('7402: 9,651 rows, 4,777 kept; interleave-dropped 2,062; bench 2,812; every car row clock-unreliable', () => {
    const fx = loadFixture(F7402);
    expect(fx.samples).toHaveLength(9651);
    expect(keptSamples(fx)).toHaveLength(4777);
    expect(count(fx, DQ_BITS.INTERLEAVED)).toBe(2062);
    expect(count(fx, DQ_BITS.BENCH)).toBe(2812);
    // One bench row at 1084 A with no battery: RAIL by the definition (|I| >= 1000 A, V < 13.2), and BENCH.
    expect(fx.samples.filter((s) => s.dq & DQ_BITS.RAIL).map((s) => s.dq & DQ_BITS.BENCH)).toEqual([DQ_BITS.BENCH]);
    expect(count(fx, DQ_BITS.CLOCK_UNRELIABLE)).toBe(6950);
    expect(count(fx, DQ_BITS.TEMP_FROZEN)).toBe(0);
    expect(count(fx, DQ_BITS.CLOCK_SHIFTED)).toBe(0);
  });

  it.each([F733, F7402])('%s: header dq_counts are a recount of the rows', (file) => {
    const fx = loadFixture(file);
    for (const [k, bit] of Object.entries(DQ_BITS)) expect([k, count(fx, bit)]).toEqual([k, fx.header.dq_counts[k as keyof typeof DQ_BITS]]);
  });
});

describe('flag semantics, row by row', () => {
  it.each([F733, F7402])('%s: true-clock order, board clock, bench, rail and temperature validity', (file) => {
    const fx = loadFixture(file);
    const bad: string[] = [];
    let prev = -Infinity;
    for (const s of fx.samples) {
      const why = (msg: string) => bad.push(`${s.epoch_s}: ${msg}`);
      if (s.epoch_s < prev) why('out of time order');
      prev = s.epoch_s;
      if (s.epoch_s - s.board_epoch_s !== (s.dq & DQ_BITS.CLOCK_SHIFTED ? 261 : 0)) why('board clock');
      if (Boolean(s.dq & DQ_BITS.BENCH) !== (s.volts == null || s.volts < 6)) why('BENCH is not V < 6');
      if (s.dq & DQ_BITS.RAIL && !(Math.abs(s.amps!) >= 1000 && s.volts! < 13.2)) why('RAIL row is not at the rail');
      if (s.temp_c !== (s.dq & codec.TEMP_NOT_MEASURED ? null : s.temp_raw)) why('temp_c validity');
      if (Boolean(s.dq & DQ_BITS.GROUND_TEST)
          !== (fx.header.device === '441d644f733a' && s.epoch_s >= GROUND_FROM && s.epoch_s < GROUND_TO)) why('GROUND_TEST');
    }
    expect(bad).toEqual([]);
  });

  it('733a: the freeze is 19.63 from true 10-18 11:12:37Z (board 11:08:16Z) to the last row, and temp_c is null there', () => {
    const fx = loadFixture(F733);
    const frozen = fx.samples.filter((s) => s.dq & DQ_BITS.TEMP_FROZEN);
    expect(new Set(frozen.map((s) => s.temp_raw))).toEqual(new Set([19.63]));
    expect(frozen.every((s) => s.temp_c === null)).toBe(true);
    expect(frozen[0].epoch_s).toBe(at('2026-10-18T11:12:37Z'));
    expect(frozen[0].board_epoch_s).toBe(at('2026-10-18T11:08:16Z'));
    const lastWithTemp = [...fx.samples].reverse().find((s) => s.temp_raw != null)!;
    expect(lastWithTemp.dq & DQ_BITS.TEMP_FROZEN).toBeTruthy();
    // the one spurious 41.25 C read of the lead-up is in the fixture, flagged invalid
    const spike = fx.samples.filter((s) => s.temp_raw === 41.25 && s.epoch_s > at('2026-10-18T10:00:00Z') && s.epoch_s < at('2026-10-18T12:00:00Z'));
    expect(spike).toHaveLength(1);
    expect(spike[0].dq & DQ_BITS.TEMP_INVALID).toBeTruthy();
  });

  it('733a: the two rail rows are the first rows after the 10-18 WDT reboot, on the true clock', () => {
    const fx = loadFixture(F733);
    const rail = fx.samples.filter((s) => s.dq & DQ_BITS.RAIL);
    expect(rail.map((s) => s.epoch_s)).toEqual([at('2026-10-18T02:56:44Z'), at('2026-10-18T02:57:03Z')]);
    expect(rail.map((s) => s.amps)).toEqual([1200, 1200]);
    expect(rail.every((s) => s.dq & DQ_BITS.BOOT_BURST && s.dq & DQ_BITS.CLOCK_SHIFTED)).toBe(true);
  });

  it('seeded eras: EARLY_FW_ERA and CLOCK_UNRELIABLE cover exactly their windows', () => {
    const a = loadFixture(F733);
    const end733 = at('2026-10-02T04:38:53Z');
    expect(a.samples.filter((s) => Boolean(s.dq & DQ_BITS.EARLY_FW_ERA) !== s.epoch_s < end733)).toEqual([]);
    const b = loadFixture(F7402);
    const car7402 = at('2026-10-01T20:32:49Z');
    expect(b.samples.filter((s) => Boolean(s.dq & DQ_BITS.CLOCK_UNRELIABLE) !== s.epoch_s < car7402)).toEqual([]);
    expect(b.samples.filter((s) => Boolean(s.dq & DQ_BITS.EARLY_FW_ERA) !== s.epoch_s < car7402)).toEqual([]);
  });
});

describe('board clock check: the logged samples carry the board\'s own voltage (data-QA pins)', () => {
  /** Distinct board readings (last_ocv_epoch, ocv_method) and the logged rows around each, on the true clock. */
  function readings(fx: Fixture) {
    const seen = new Map<string, Fixture['estimator'][number]>();
    for (const x of fx.estimator) {
      if (!x.last_ocv_epoch) continue;
      const k = `${x.last_ocv_epoch}:${x.ocv_method}`;
      if (!seen.has(k)) seen.set(k, x);
    }
    const kept = keptSamples(fx);
    return [...seen.values()].map((x) => {
      const et = x.last_ocv_epoch_true_s!;
      const w = kept.filter((s) => Math.abs(s.epoch_s - et) <= 120 && s.volts! < 13.2 && (s.amps == null || Math.abs(s.amps) < 0.5));
      const loggedMinusBoardMv = w.length ? r1((median(w.map((s) => s.volts!)) - x.last_ocv_volts!) * 1000) : null;
      let w2MinusV2Mv: number | null = null;
      if ((x.ocv_method === 1 || x.ocv_method === 3) && x.last_ocv_rested_s != null && x.ocv_v2) {
        const s0 = et - x.last_ocv_rested_s;
        const ww = kept.filter((s) => s.epoch_s >= s0 + 2700 && s.epoch_s < s0 + 3900).map((s) => s.volts!);
        if (ww.length) w2MinusV2Mv = r1((ww.reduce((a, b) => a + b, 0) / ww.length - x.ocv_v2) * 1000);
      }
      return { method: x.ocv_method, loggedMinusBoardMv, w2MinusV2Mv };
    });
  }

  it('733a: every board TrueRested value is within -1.2..+5.1 mV of the logged quiet median (6/6)', () => {
    const tr = readings(loadFixture(F733)).filter((r) => r.method === 2);
    expect(tr).toHaveLength(6);
    for (const r of tr) {
      expect(r.loggedMinusBoardMv).toBeGreaterThanOrEqual(-1.2);
      expect(r.loggedMinusBoardMv).toBeLessThanOrEqual(5.1);
    }
  });

  it('733a: the logged mean over the board\'s 45-65 min window equals its V2 within -0.8..-0.6 mV (6/6)', () => {
    const w = readings(loadFixture(F733)).filter((r) => r.method === 1 || r.method === 3);
    expect(w).toHaveLength(6);
    for (const r of w) {
      expect(r.w2MinusV2Mv).toBeGreaterThanOrEqual(-0.8);
      expect(r.w2MinusV2Mv).toBeLessThanOrEqual(-0.6);
    }
  });

  it('7402 fails it: 3 of its 6 readings disagree with its kept samples by more than 40 mV (fault 7)', () => {
    const rs = readings(loadFixture(F7402));
    expect(rs).toHaveLength(6);
    expect(rs.filter((r) => r.loggedMinusBoardMv != null && Math.abs(r.loggedMinusBoardMv) > 40).map((r) => r.loggedMinusBoardMv))
      .toEqual([-100.4, 168.3, -46.1]);
  });
});

describe('cranks: every column, the app\'s CrankEvent, and the context', () => {
  it.each([[F733, 95], [F7402, 10]])('%s: %i records, mapped exactly as db rowToCrank maps them', (file, n) => {
    const fx = loadFixture(file);
    expect(fx.cranks).toHaveLength(n);
    for (const c of fx.cranks) {
      const { ctx, row, batteryId, ...ev } = c;
      expect(ev).toEqual(rowToCrank({ device_id: fx.header.device, ...row } as CrankRow));
      expect(batteryId).toBe(row.battery_id);
      expect(ctx.epochTrueS).toBeGreaterThan(codec.MIN_TRUE_EPOCH_S);
    }
  });

  it('733a ctx: rail #79-84, frozen #85-95, shifted #79-85, capture rev null #14-18, ground test by window', () => {
    const fx = loadFixture(F733);
    const seqs = (pred: (c: Fixture['cranks'][number]) => boolean) => fx.cranks.filter(pred).map((c) => c.seq);
    const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, k) => a + k);
    expect(seqs((c) => c.ctx.railFault)).toEqual(range(79, 84));
    expect(seqs((c) => c.ctx.tempFrozen)).toEqual(range(85, 95));
    expect(seqs((c) => c.ctx.epochTrueS - (c.epochS ?? 0) === 261)).toEqual(range(79, 85));
    expect(seqs((c) => c.ctx.captureRev === null)).toEqual(range(14, 18));
    expect(seqs((c) => c.ctx.groundTest)).toEqual(seqs((c) => c.ctx.epochTrueS >= GROUND_FROM && c.ctx.epochTrueS < GROUND_TO));
    expect(seqs((c) => c.ctx.groundTest)).toEqual(range(79, 94)); // #95 is 10-20 after 05:00Z, past the window
    // capture revisions follow plan 4.3 through the timeline
    for (const c of fx.cranks) {
      const fw = c.ctx.firmware;
      const want = fw === '0.31.2' ? 3 : fw && fw.startsWith('0.30.') ? 2 : fw === '0.23.0' || fw === '0.25.0' ? 1 : null;
      expect([c.seq, c.ctx.captureRev]).toEqual([c.seq, want]);
    }
    // soaked / rested8h: hSinceEngine is the time since the last LOGGED engine row, so across a log hole
    // (> 1200 s) it is only an upper bound. False when h is short; true when the log has no hole since the
    // engine row, or when the hole-free tail alone reaches the threshold; otherwise null, never assumed.
    // Recomputed here from the packed kept rows, independently of the builder.
    const kept = keptSamples(fx).map((s) => s.epoch_s);
    const nullWithH: number[] = [];
    for (const c of fx.cranks) {
      const h = c.ctx.hSinceEngine;
      if (h == null) continue;
      const t = c.ctx.epochTrueS;
      const engineT = t - h * 3600;
      const ends = [...kept.filter((x) => x >= engineT - 1 && x <= t - 120), t - 120];
      let tailFrom: number | null = null;
      for (let k = 1; k < ends.length; k++) if (ends[k] - ends[k - 1] > 1200) tailFrom = k < ends.length - 1 ? ends[k] : t;
      const sureH = tailFrom == null ? h : (t - tailFrom) / 3600;
      for (const [key, thr] of [['soaked', 6], ['rested8h', 8]] as const) {
        const want = h < thr ? false : sureH >= thr ? true : null;
        expect([c.seq, key, c.ctx[key]]).toEqual([c.seq, key, want]);
      }
      if (c.ctx.soaked === null || c.ctx.rested8h === null) nullWithH.push(c.seq);
    }
    // In-sample pin: exactly one crank has a logged engine row but an unknown rest. #14 (10-01 23:12Z) is
    // 19.77 h after the last engine row, across a 2.12 h log hole (20:56:20-23:03:42Z) that ends 8 min before it.
    expect(nullWithH).toEqual([14]);
    expect(fx.cranks.find((c) => c.seq === 14)!.ctx).toEqual({ epochTrueS: 1790896324, firmware: '0.28.0/0.29.x',
      captureRev: null, tempFrozen: false, railFault: false, groundTest: false, hSinceEngine: 19.7739, soaked: null,
      rested8h: null, preQuietV: 12.463, pairId: null });
    expect(fx.cranks[0].ctx).toMatchObject({ hSinceEngine: null, soaked: null, rested8h: null }); // the log starts 6 min before it
    // back-to-back groups share the first crank's seq
    const pair = (s: number) => fx.cranks.find((c) => c.seq === s)!.ctx.pairId;
    expect([pair(79), pair(84), pair(85)]).toEqual([79, 79, null]);
  });
});

describe('waveforms: [trigger - 50 ms, trigger + 500 ms] at full rate, one per crank record that has one', () => {
  it.each([[F733, 89, 1], [F7402, 10, 0]])('%s: %i waveforms; %i stored waveform(s) with no crank record, counted', (file, n, orphans) => {
    const fx = loadFixture(file);
    expect(fx.waveforms).toHaveLength(n);
    // 733a: the raw waveform pull holds 90; #96 came after the 19:04Z crank pull and has no record to hang on
    expect(fx.header.row_counts.waveforms_dropped_no_crank).toBe(orphans);
    expect(fx.header.row_counts.waveforms_dropped_empty_window).toBe(0);
    expect(fx.cranks.filter((c) => c.seq === 96)).toEqual([]);
    const bySeq = new Map(fx.cranks.map((c) => [c.seq, c]));
    for (const w of fx.waveforms) {
      const c = bySeq.get(w.seq)!;
      expect(c).toBeDefined();
      expect(w.v).toHaveLength(w.tMs.length);
      expect(w.i).toHaveLength(w.tMs.length);
      expect(w.tMs[0]).toBeGreaterThanOrEqual(-50);
      expect(w.tMs[w.tMs.length - 1]).toBeLessThanOrEqual(500);
      expect(w.tMs.filter((t, j) => j > 0 && t < w.tMs[j - 1])).toEqual([]);
      expect(w.preIndex).toBe(c.row.pre_points);
      // full rate: one point per bucket across the whole window
      if (c.bucketMs) expect(Math.abs(w.tMs.length - 550 / c.bucketMs)).toBeLessThanOrEqual(5);
    }
  });
});

describe('annotations: plan 4.2 kinds, and the rows agree with them', () => {
  const kinds: DqKind[] = [...(Object.keys(DQ_BITS) as DqKind[]), 'CALIBRATION_CHANGE', 'CAPTURE_CHANGE'];
  const inside = (a: { from_s: number; to_s: number | null }, t: number) => t >= a.from_s && (a.to_s == null || t < a.to_s);

  it.each([F733, F7402])('%s: every kind is a 4.2 kind, every source is analysis', (file) => {
    for (const a of loadFixture(file).annotations) {
      expect(kinds).toContain(a.kind);
      expect(a.source).toBe('analysis');
    }
  });

  it('733a: GROUND_TEST is D20\'s provisional window; TEMP_FROZEN is open; CLOCK_SHIFTED is +261 s on the board clock', () => {
    const fx = loadFixture(F733);
    const one = (k: DqKind) => fx.annotations.filter((a) => a.kind === k);
    expect(one('GROUND_TEST')).toEqual([{ kind: 'GROUND_TEST', from_s: GROUND_FROM, to_s: GROUND_TO, source: 'analysis', params: { provisional: 1 } }]);
    expect(one('TEMP_FROZEN')).toEqual([{ kind: 'TEMP_FROZEN', from_s: at('2026-10-18T11:12:37Z'), to_s: null, source: 'analysis', params: { value_c: 19.63 } }]);
    expect(one('CLOCK_SHIFTED')).toEqual([{ kind: 'CLOCK_SHIFTED', from_s: at('2026-10-18T02:52:23Z'), to_s: at('2026-10-18T16:22:54Z') + 1,
      source: 'analysis', params: { offset_s: 261, board_clock: 1, old_stream_board_to: at('2026-10-18T02:53:54Z') + 1, old_stream_soc: 0.826 } }]);
    expect(one('RAIL').map((a) => a.from_s)).toEqual([at('2026-10-18T02:56:44Z'), at('2026-10-18T02:57:03Z')]);
  });

  it.each([F733, F7402])('%s: interval kinds hold exactly their rows; row kinds sit inside an annotation', (file) => {
    const fx = loadFixture(file);
    const byKind = (k: DqKind) => fx.annotations.filter((a) => a.kind === k);
    for (const k of ['GROUND_TEST', 'EARLY_FW_ERA', 'CLOCK_UNRELIABLE', 'BOOT_BURST'] as const) {
      const anns = byKind(k);
      expect(fx.samples.filter((s) => Boolean(s.dq & DQ_BITS[k]) !== anns.some((a) => inside(a, s.epoch_s)))
        .map((s) => `${k} ${s.epoch_s}`)).toEqual([]);
    }
    for (const k of ['INTERLEAVED', 'MULTISTREAM_WINDOW', 'RAIL', 'BENCH', 'TEMP_FROZEN', 'TEMP_INVALID'] as const) {
      const anns = byKind(k);
      expect(fx.samples.filter((s) => s.dq & DQ_BITS[k] && !anns.some((a) => inside(a, s.epoch_s)))
        .map((s) => `${k} ${s.epoch_s}`)).toEqual([]);
    }
    const shifted = byKind('CLOCK_SHIFTED');
    expect(fx.samples.filter((s) => s.dq & DQ_BITS.CLOCK_SHIFTED && !shifted.some((a) => inside(a, s.board_epoch_s)))).toEqual([]);
    // ...and the reverse: re-timing every row from the annotation, with its old-stream exception, gives
    // back exactly the rows' own bits and true clock
    const oldStream = (a: (typeof shifted)[number], s: Fixture['samples'][number]) =>
      s.board_epoch_s < a.params!.old_stream_board_to && s.soc === a.params!.old_stream_soc;
    const retimed = (s: Fixture['samples'][number]) => {
      const a = shifted.find((x) => inside(x, s.board_epoch_s));
      return a && !oldStream(a, s) ? s.board_epoch_s + a.params!.offset_s : s.board_epoch_s;
    };
    expect(fx.samples.filter((s) => retimed(s) !== s.epoch_s || (retimed(s) !== s.board_epoch_s) !== Boolean(s.dq & DQ_BITS.CLOCK_SHIFTED))
      .map((s) => s.board_epoch_s)).toEqual([]);
  });

  it('733a: the CLOCK_SHIFTED board window holds 5 unshifted pre-reboot rows (board 02:52:56-02:53:50Z, soc 0.826)', () => {
    const fx = loadFixture(F733);
    const [a] = fx.annotations.filter((x) => x.kind === 'CLOCK_SHIFTED');
    const unshifted = fx.samples.filter((s) => inside(a, s.board_epoch_s) && !(s.dq & DQ_BITS.CLOCK_SHIFTED));
    expect(unshifted.map((s) => [s.board_epoch_s, s.epoch_s, s.soc])).toEqual(unshifted.map((s) => [s.board_epoch_s, s.board_epoch_s, 0.826]));
    expect(unshifted).toHaveLength(5);
    expect([unshifted[0].board_epoch_s, unshifted[4].board_epoch_s]).toEqual([at('2026-10-18T02:52:56Z'), at('2026-10-18T02:53:50Z')]);
    expect(unshifted.every((s) => s.board_epoch_s < a.params!.old_stream_board_to)).toBe(true);
    expect(fx.header.units.clock_shift).toMatch(/never re-apply/);
    expect(fx.header.units.annotations_authority).toMatch(/row dq bits are authoritative/);
  });
});

describe('estimator, calibration and OCV rows', () => {
  it.each([[F733, 617, 86, 12], [F7402, 194, 18, 6]])('%s: %i estimator reads, %i calibration reads, %i OCV rows', (file, ne, nc, no) => {
    const fx = loadFixture(file);
    expect(fx.estimator).toHaveLength(ne);
    expect(fx.calibration).toHaveLength(nc);
    expect(fx.ocvReadings).toHaveLength(no);
    for (const x of fx.estimator) {
      expect(x.device_id).toBe(fx.header.device);
      expect([0, 1]).toContain(x.anchored);
      expect(x.flags).toBeNull(); // local-only in the app; the cloud never had it
    }
    for (const o of fx.ocvReadings) expect(o.soc_method).toBeNull();
  });

  it('733a was never zeroed and never voltage-calibrated on any of its 86 reads (fault 12)', () => {
    const cal = loadFixture(F733).calibration;
    expect(cal.every((c) => c.zeroed === false && c.v_gain_ppm === 0)).toBe(true);
  });
});

describe('the fixture bits are plan 4.2\'s, and match src/domain/dataQuality.ts once it exists', () => {
  it('bit values', () => {
    expect(DQ_BITS).toEqual({
      TEMP_FROZEN: 1, TEMP_INVALID: 2, RAIL: 4, CLOCK_SHIFTED: 8, BOOT_BURST: 16, INTERLEAVED: 32, BENCH: 64,
      MULTISTREAM_WINDOW: 128, GROUND_TEST: 256, INSTALL_CHANGE: 512, TEMP_STUCK_REPORTED: 1024, TEMP_ABSENT: 2048,
      EARLY_FW_ERA: 4096, CLOCK_UNRELIABLE: 8192,
    });
  });

  // B1.3 merges after B1.1: until src/domain/dataQuality.ts exists this pin is reported SKIPPED, not passed
  const dqPath = path.resolve(__dirname, '..', '..', 'src', 'domain', 'dataQuality.ts');
  (fs.existsSync(dqPath) ? it : it.skip)('agrees with dataQuality.ts (B1.3) when present', () => {
    const p = dqPath;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const dq = require(p);
    const table = dq.DQ_BITS ?? dq.DQ_BIT ?? Object.fromEntries(Object.entries(dq.DQ_POLICY ?? {}).map(([k, v]: [string, any]) => [k, v.bit]));
    for (const [k, bit] of Object.entries(DQ_BITS)) expect([k, table[k]]).toEqual([k, bit]);
  });
});

describe('codec: decode(encode(rows)) equals rows', () => {
  it.each([F733, F7402])('%s: re-encoding the decoded rows gives back the identical file text', (file) => {
    const { text } = readFixtureText(file);
    const raw = codec.decodeFixture(text);
    const input = {
      format: 'bbfx-input/1', device: raw.header.device, source: raw.header.source, pulled_at: raw.header.pulled_at,
      pulled_at_by_section: raw.header.pulled_at_by_section,
      dropped: { waveforms_no_crank: raw.header.row_counts.waveforms_dropped_no_crank,
        waveforms_empty_window: raw.header.row_counts.waveforms_dropped_empty_window },
      period: raw.header.period, battery: raw.header.battery, vehicle: raw.header.vehicle,
      samples: raw.samples.map((s) => [s.epoch_s, s.board_epoch_s, s.volts, s.amps, s.temp_raw, s.soc, s.dq]),
      cranks: raw.cranks,
      waveforms: raw.waveforms.map((w) => ({ seq: w.seq, i0: w.i0, nStored: w.nStored, preIndex: w.preIndex,
        points: w.tMs.map((t, j) => [t, w.v[j], w.i[j]]) })),
      estimator: raw.estimator, calibration: raw.calibration, ocvReadings: raw.ocvReadings,
      annotations: raw.annotations, firmware_timeline: raw.header.firmware_timeline,
    };
    expect(codec.encodeFixture(input).text).toBe(text);
  });

  it('VLQ and Rice round-trip edge values', () => {
    const xs = [0, 1, -1, 15, -15, 16, -16, 31, 32, -33, 1000, -1000, 2 ** 31, -(2 ** 31), 1792520631, 2 ** 38, -(2 ** 39), 0];
    const big = [2 ** 51, -(2 ** 51), 2 ** 52 - 1];
    expect(codec.vlqDecode(codec.vlqEncode([...xs, ...big]))).toEqual([...xs, ...big]);
    expect(() => codec.vlqEncode([-(2 ** 52)])).toThrow(/out of range/); // its zig-zag is not exact: refused
    const ys = [...xs, ...Array.from({ length: 300 }, (_, k) => ((k * 7919) % 201) - 100)];
    expect(codec.riceDecode(codec.riceEncode(ys), ys.length)).toEqual(ys);
    expect(() => codec.riceEncode([2 ** 39])).toThrow(/out of range/); // zig-zag needs 41 bits: refused, not wrapped
    expect(codec.riceDecode(codec.riceEncode([]), 0)).toEqual([]);
  });

  it('samples with nulls, a clock shift, negatives and big jumps', () => {
    const rows: codec.PackSampleRow[] = [
      [1792291000, 1792291000, 12.659, -1.2, 41.19, null, 0],
      [1792291010, 1792291010, null, null, null, 0.826, 2],
      [1792292204, 1792291943, 12.101, 1200, 69.5, 0.941, 8 | 16 | 2 | 4],
      [1792292214, 1792291953, 0.002, -873.8, -5.06, 1, 64],
      [1792300000, 1792300000, 14.25, 60.2, 19.63, 0.5, 1],
    ];
    const back = codec.decodeSamples(codec.encodeSamples(rows));
    expect(back.map((s) => [s.epoch_s, s.board_epoch_s, s.volts, s.amps, s.temp_raw, s.soc, s.dq])).toEqual(rows);
    expect(back.map((s) => s.temp_c)).toEqual([41.19, null, null, -5.06, null]);
  });

  it('temperature decodes as the firmware logs it: lroundf, half away from zero, sub-zero included', () => {
    // firmware LogCodec.h encodeCentiC: (int16_t)lroundf(celsius * 100). q * 6.25 is exact in a float.
    const lroundf = (x: number) => (x < 0 ? -Math.round(-x) : Math.round(x));
    const logged = (q: number) => lroundf((q / 16) * 100) / 100;
    const bad: number[] = [];
    for (let q = -640; q <= 1280; q++) {
      const x = logged(q);
      const back = codec.quantiseTemp([x], 'temp_c')[0];
      if (back !== q || codec.tempFrom16(q) !== x) bad.push(q);
    }
    expect(bad).toEqual([]);
    // the half steps the old half-up decode refused
    expect(codec.quantiseTemp([-5.13, -0.13, -0.38, -10.63, -40.88], 'temp_c')).toEqual([-82, -2, -6, -170, -654]);
    expect([codec.tempFrom16(-82), codec.tempFrom16(-2), codec.tempFrom16(-1), codec.tempFrom16(0), codec.tempFrom16(2)])
      .toEqual([-5.13, -0.13, -0.06, 0, 0.13]);
    // a sub-zero row packs and decodes back exactly
    const rows: codec.PackSampleRow[] = [[1792291000, 1792291000, 12.7, -0.1, -5.13, 0.8, 0], [1792291010, 1792291010, 12.7, -0.1, -0.13, 0.8, 0]];
    const back = codec.decodeSamples(codec.encodeSamples(rows));
    expect(back.map((s) => s.temp_raw)).toEqual([-5.13, -0.13]);
    // and a value off the 1/16 grid is still refused
    expect(() => codec.quantiseTemp([-5.12], 'temp_c')).toThrow(/1\/16 degC/);
  });

  it('a waveform whose axis is not the predicted one still comes back exactly', () => {
    const w = { seq: 7, i0: 3, nStored: 20, preIndex: 5,
      points: [[-0.512, 12.6, -5.9], [-0.256, 12.5, -100.1], [0, 9.1, -800], [0.3, 9.2, -790.5], [7, 11, -150]] as [number, number, number][] };
    for (const bucket of [0.256, null]) {
      const back = codec.decodeWaveform(codec.encodeWaveform(w, bucket));
      expect(back.tMs.map((t, j) => [t, back.v[j], back.i[j]])).toEqual(w.points);
    }
  });
});

describe('packer refusals (plan B1.1)', () => {
  const base = () => ({
    format: 'bbfx-input/1', device: '441d644f733a', source: 'bb-read', pulled_at: '2026-10-20T19:04:29Z',
    period: { from_s: 1792291000, to_s: 1792291010 },
    battery: { id: 'b', chemistry: 0, rated_cca: 640, rated_ah: 50, installed_at: null },
    vehicle: { make_model_year: '2015 Toyota Camry' },
    samples: [[1792291000, 1792291000, 12.6, -0.1, 20, 0.8, 0], [1792291010, 1792291010, 12.6, -0.1, 20, 0.8, 0]],
    cranks: [], waveforms: [], estimator: [], calibration: [], ocvReadings: [], annotations: [], firmware_timeline: [],
  });
  const refuses = (mut: (x: any) => void, code: string) => {
    const x: any = base();
    mut(x);
    let err: any = null;
    try {
      codec.encodeFixture(x);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(codec.Refusal);
    expect(err.code).toBe(code);
  };

  it('accepts the minimal valid input', () => {
    expect(() => codec.encodeFixture(base())).not.toThrow();
  });
  it('a row with no true-clock time', () => {
    refuses((x) => { x.samples[0][0] = 512; }, 'NO_TRUE_CLOCK');
    refuses((x) => { x.cranks = [{ row: { seq: 1 }, ctx: { epochTrueS: null } }]; }, 'NO_TRUE_CLOCK');
  });
  it('a device with no ratings', () => {
    refuses((x) => { x.battery = null; }, 'NO_RATINGS');
    refuses((x) => { x.battery.rated_ah = 0; }, 'NO_RATINGS');
    refuses((x) => { x.battery.chemistry = 9; }, 'NO_RATINGS');
  });
  it('any location or owner column', () => {
    refuses((x) => { x.estimator = [{ read_at: 1, owner_id: 'u' }]; }, 'FORBIDDEN_COLUMN');
    refuses((x) => { x.calibration = [{ read_at: 1, lat: 41.0 }]; }, 'FORBIDDEN_COLUMN');
    refuses((x) => { x.locations = []; }, 'FORBIDDEN_COLUMN');
  });
  it('a simulator device, a period over 31 days, a value that would not decode back exactly', () => {
    refuses((x) => { x.device = 'aabbcc010203'; }, 'EXCLUDED_DEVICE');
    refuses((x) => { x.period.to_s = x.period.from_s + 31 * 86400 + 1; }, 'PERIOD_TOO_LONG');
    refuses((x) => { x.samples[1][2] = 12.6004; }, 'LOSSY');
    refuses((x) => { x.samples[1][4] = 20.01; }, 'LOSSY');
  });
  it('any file over budget', () => {
    const ok = { jsonBytes: 1, gzBytes: 1, waveformsGzBytes: 1 };
    expect(() => codec.checkBudget(ok, 0)).not.toThrow();
    for (const bad of [{ ...ok, gzBytes: 400_001 }, { ...ok, jsonBytes: 1_500_001 }, { ...ok, waveformsGzBytes: 300_001 }]) {
      expect(() => codec.checkBudget(bad, 0)).toThrow(/OVER_BUDGET/);
    }
    expect(() => codec.checkBudget(ok, 4_000_000)).toThrow(/OVER_BUDGET/);
  });
});
