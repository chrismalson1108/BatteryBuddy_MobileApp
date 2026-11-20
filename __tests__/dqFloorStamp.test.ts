/**
 * detectClock v2 rule 3 (floor-stamp) and detectSpike v2 (OPEN_WORK.md E44/E45): the rows a power-loss boot logged
 * before its first SetTime, stamped from the persisted clock floor among rows already logged.
 *
 * LABELS (fixtures/dqFloorStamp_2026-11-20.json, PRODUCTION ROWS, read-only bb-read, pulled 2026-11-20). The floor
 * rows of each window were identified by hand from the raw rows and the link events (E44 verify3), independently of
 * the rule, and are written out below as STALE:
 *   - 1c8f5733ce6a 2026-11-17: 18:32:09 / :19 / :29 (12.004 V, -9.4 A, ~7.4 C: the 19:00 run, logged from the
 *     19:00:19 boot) among the -32.8 C chamber rows; 19:20:49 (12.726 V, no temperature) from the 19:41:02 boot;
 *   - 1c8f5733ce4a 2026-11-10: 75 rows 23:15:16-23:27:24 (from the 00:37:30 boot, synced 00:49:49), the first 15 of
 *     them between 15 right-clock rows 23:15:21-23:17:41 that v1's CLOCK_SHIFTED also covered;
 *   - 1c8f5733cfae 2026-11-10: 21:22:52 / 21:23:02 (0.001 V USB, the 21:38:23 boot) and the nine 12.7 V in-car rows
 *     21:39:53-21:41:00 among the USB rows (synced 21:50:00);
 *   - 1c8f5733cfae 2026-11-16: 18:24:10 (12.475 V, no temperature: the new battery, from the 18:54:04 boot).
 * In-sample: rule 3 was written from these windows. What it decides on every board's full history is listed in the
 * PR (each decision inspected on the raw rows); the 733a / 7402 pins in clockShift.test.ts are unchanged.
 *
 * Time bases: rows and annotations are BOARD epochs; link events, boots and syncs are PHONE epochs.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import * as fs from 'fs';
import * as path from 'path';
import { CLOCK_FLOOR_STAMP, FLOOR_BOOT_ROW_REACH_S, FLOOR_LIFE_SLACK_S, detectClockShift, floorStampRule } from '../src/domain/clockShift';
import { annotationId, trueEpoch, type DqAnnotation } from '../src/domain/dataQuality';
import { DETECT_CLOCK_VERSION, detectClock } from '../src/lib/dq/detectClock';
import { SPIKE_DETECTOR_VERSION, detectSpike } from '../src/lib/dq/detectSpike';
import { mergeCandidates } from '../src/lib/dq';
import type { DetectorInput, DqCandidate, DqLinkEvent, DqSample } from '../src/lib/dq/types';

type Row = [number, number, number, number | null];
interface Win {
  label: string; device_id: string; from: string; to: string;
  samples: Row[]; link_events: [number, string, number | null, number | null][]; annotations: DqAnnotation[];
}
const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'dqFloorStamp_2026-11-20.json'), 'utf8')) as { windows: Win[] };
const W = {
  ce6a: FX.windows[0], ce4a: FX.windows[1], cfae10: FX.windows[2], cfae16: FX.windows[3],
};
/** cfae 2026-11-05 on the USB bench: v1's CLOCK_SHIFTED 19:34:45-19:37:06 also covers 3 right-clock rows (11.99 V). */
const CFAE05 = FX.windows[4];
const NOW = 1_795_200_000;
const Z = (iso: string) => Date.parse(iso + 'Z') / 1000;
const samplesOf = (w: Win): DqSample[] => w.samples.map(([epoch_s, volts, amps, temp_c]) => ({ epoch_s, volts, amps, temp_c }));
const linksOf = (w: Win): DqLinkEvent[] => w.link_events.map(([epoch_s, event, reset_reason, uptime_ms]) => ({ epoch_s, event, reset_reason, uptime_ms }));
function input(w: Win, annotations: readonly DqAnnotation[] = w.annotations): DetectorInput {
  return {
    deviceId: w.device_id, fromS: 0, toS: Number.MAX_SAFE_INTEGER, samples: samplesOf(w), cranks: [],
    linkEvents: linksOf(w), estimator: [], calibration: [], annotations,
  };
}
/** The stored annotations without the CLOCK_SHIFTED ones (what a board with no clock row holds). */
const noClock = (w: Win) => w.annotations.filter((a) => a.kind !== 'CLOCK_SHIFTED');

/** The hand-labelled floor rows (header), board epochs. */
const STALE: Record<keyof typeof W, number[]> = {
  ce6a: [Z('2026-11-17T18:32:09'), Z('2026-11-17T18:32:19'), Z('2026-11-17T18:32:29'), Z('2026-11-17T19:20:49')],
  ce4a: W.ce4a.samples.map((r) => r[0]).filter((t) => t >= Z('2026-11-10T23:15:16') && t <= Z('2026-11-10T23:27:24')
    && !(t >= Z('2026-11-10T23:15:21') && t <= Z('2026-11-10T23:17:41') && t % 10 === 1)),
  cfae10: [Z('2026-11-10T21:22:52'), Z('2026-11-10T21:23:02'), ...W.cfae10.samples
    .filter((r) => r[0] >= Z('2026-11-10T21:39:53') && r[0] <= Z('2026-11-10T21:41:00') && r[1] > 1).map((r) => r[0])],
  cfae16: [Z('2026-11-16T18:24:10')],
};
const inside = (c: DqCandidate[], t: number) => c.some((x) => x.from_s <= t && t <= x.to_s!);

describe('the fixture and the constants', () => {
  test('four production windows; the hand labels count 4 / 75 / 11 / 1 floor rows', () => {
    expect(STALE.ce6a).toHaveLength(4);
    expect(STALE.ce4a).toHaveLength(75);
    expect(STALE.cfae10).toHaveLength(11);
    expect(STALE.cfae16).toHaveLength(1);
    // The 15 right-clock rows v1 covered on ce4a.
    const genuine = W.ce4a.samples.filter((r) => r[0] >= Z('2026-11-10T23:15:21') && r[0] <= Z('2026-11-10T23:17:41') && r[0] % 10 === 1);
    expect(genuine).toHaveLength(15);
    // Every boot row the labels name logged no temperature.
    for (const [w, t] of [[W.ce6a, STALE.ce6a[0]], [W.ce6a, STALE.ce6a[3]], [W.ce4a, STALE.ce4a[0]], [W.cfae10, STALE.cfae10[0]],
      [W.cfae10, STALE.cfae10[2]], [W.cfae16, STALE.cfae16[0]]] as [Win, number][]) {
      expect(w.samples.find((r) => r[0] === t)![3]).toBeNull();
    }
  });

  test('versions and rule 3 constants', () => {
    expect(DETECT_CLOCK_VERSION).toBe(2);
    expect(SPIKE_DETECTOR_VERSION).toBe(2);
    expect(CLOCK_FLOOR_STAMP).toEqual({ FLOOR_BOOT_ROW_REACH_S: 60, FLOOR_BOOT_ROW_RUN_S: 13, FLOOR_LIFE_SLACK_S: 2 });
    expect([FLOOR_BOOT_ROW_REACH_S, FLOOR_LIFE_SLACK_S]).toEqual([60, 2]);
  });
});

describe('rule 3 on the production windows: every floor row covered, no right-clock row inside an interval', () => {
  const cases: [keyof typeof W, { offsets: number[]; runs: number }][] = [
    ['ce6a', { offsets: [1692, 1213], runs: 4 }],
    ['ce4a', { offsets: [4936], runs: 16 }],
    ['cfae10', { offsets: [940, 539], runs: 7 }],
    ['cfae16', { offsets: [1802], runs: 1 }],
  ];
  test.each(cases)('%s', (k, want) => {
    const w = W[k];
    const cands = detectClock(input(w, noClock(w)));
    expect(cands.every((c) => c.kind === 'CLOCK_SHIFTED' && c.params!.rule === 'floor-stamp' && c.snapS == null)).toBe(true);
    expect(cands).toHaveLength(want.runs);
    expect([...new Set(cands.map((c) => c.params!.offset_s))]).toEqual(want.offsets);
    const covered = w.samples.map((r) => r[0]).filter((t) => inside(cands, t));
    expect(covered).toEqual(STALE[k]);
    // Each floor row, moved by its offset, lands between its boot and its sync (phone clock), within the uncertainty.
    const ann = mergeCandidates(w.device_id, cands, [], NOW);
    for (const c of cands) {
      const boot = c.params!.boot_s as number;
      const sync = c.params!.settime_s as number;
      const unc = c.params!.uncertainty_s as number;
      for (const t of STALE[k].filter((x) => x >= c.from_s && x <= c.to_s!)) {
        const tt = trueEpoch(ann, w.device_id, t);
        expect(tt).toBeGreaterThanOrEqual(boot - unc);
        expect(tt).toBeLessThanOrEqual(sync + unc);
      }
    }
  });

  test('ce6a: the floor rows carry on into the rows after the sync (7.56 C at 18:32:29 -> 7.88 C at 19:00:51, 12.004 V both)', () => {
    const w = W.ce6a;
    const cands = detectClock(input(w, noClock(w)));
    const ann = mergeCandidates(w.device_id, cands, [], NOW);
    const t29 = trueEpoch(ann, w.device_id, Z('2026-11-17T18:32:29'));
    const next = w.samples.find((r) => r[0] > t29)!;
    expect(next[0]).toBe(Z('2026-11-17T19:00:51'));
    expect(next[0] - t29).toBe(10);
    expect(next[3]! - 7.56).toBeCloseTo(0.32, 2);
  });

  test('ce4a: one run per floor row while the right-clock rows run alongside (15 single rows), then one run of 60', () => {
    const w = W.ce4a;
    const cands = detectClock(input(w, noClock(w)));
    expect(cands.slice(0, 15).every((c) => c.from_s === c.to_s)).toBe(true);
    expect(cands[15]).toMatchObject({ from_s: Z('2026-11-10T23:17:46'), to_s: Z('2026-11-10T23:27:24') });
    expect(cands[15].params).toMatchObject({ rows: 60, gap_s: 4946, cadence_s: 10, uncertainty_s: 10, settime_source: 'up' });
  });

  test('mergeCandidates keeps the runs apart (no snap): one row per run, each under its first row\'s own id', () => {
    for (const w of Object.values(W)) {
      const cands = detectClock(input(w, noClock(w)));
      const rows = mergeCandidates(w.device_id, cands, [], NOW);
      expect(rows.map((r) => r.id).sort()).toEqual(cands.map((c) => annotationId(w.device_id, 'CLOCK_SHIFTED', c.from_s)).sort());
      expect(rows.every((r) => r.detector_version === 2 && r.source === 'detector')).toBe(true);
    }
  });

  test('ce4a as stored: the v1 row (which covers the 15 right-clock rows) stops a new proposal - the fix is by hand (datafix SQL)', () => {
    const w = W.ce4a;
    const v1 = w.annotations.find((a) => a.kind === 'CLOCK_SHIFTED')!;
    expect(v1).toMatchObject({ id: '1c8f5733ce4a:CLOCK_SHIFTED:1794352514', detector_version: 1, retracted_at: null });
    expect(v1.params).toMatchObject({ offset_s: 4936, rule: 'gap' });
    const genuine = w.samples.filter((r) => r[0] >= v1.from_s && r[0] <= v1.to_s! && !STALE.ce4a.includes(r[0]));
    expect(genuine).toHaveLength(15);
    expect(detectClock(input(w))).toEqual([]);
    // Retracted, it still judged its interval: still nothing proposed (a retraction is never overturned), so the
    // datafix inserts rule 3's rows itself.
    expect(detectClock(input(w, w.annotations.map((a) => (a.id === v1.id ? { ...a, retracted_at: NOW } : a))))).toEqual([]);
  });
});

describe('rule 3 refusals (synthetic, the rule as written)', () => {
  const r = (epoch_s: number, volts: number, temp_c: number | null, amps = 0) => ({ epoch_s, volts, amps, temp_c });
  const T = 1_795_000_000;
  /** A right-clock stream every 10 s to T, then a boot at T + 600 synced at T + 630 whose rows were stamped from T - 200. */
  function scene(o: { bootRowTemp?: number | null; bootRowVolts?: number; trueBootRow?: boolean; lastSync?: number } = {}) {
    const rows = [];
    for (let t = T - 1800; t <= T; t += 10) rows.push(r(t, 12.60, 20));
    rows.push(r(T - 197, o.bootRowVolts ?? 12.70, o.bootRowTemp === undefined ? null : o.bootRowTemp));
    rows.push(r(T - 187, 12.70, 22.0));
    rows.push(r(T - 177, 12.70, 22.1));
    for (let t = T + 641; t <= T + 1200; t += 10) rows.push(r(t, 12.70, 22.3));
    if (o.trueBootRow) rows.push(r(T + 603, 12.70, null));
    rows.sort((a, b) => a.epoch_s - b.epoch_s);
    const B = T + 600; const S = T + 630;
    const ups = [{ epoch_s: S, uptime_ms: (S - B) * 1000 }];
    const syncs = [{ epoch_s: o.lastSync ?? T - 3600, source: 'up' as const }, { epoch_s: S, source: 'up' as const }];
    return { rows, ups, syncs, B, S };
  }
  test('the shape it is for: three floor rows among right-clock rows, one run each, re-timed to the boot', () => {
    const sc = scene();
    const out = detectClockShift(sc.rows, sc.ups, sc.syncs);
    expect(out.map((x) => [x.rule, x.fromS, x.toS, x.rows])).toEqual([
      ['floor-stamp', T - 197, T - 197, 1], ['floor-stamp', T - 187, T - 187, 1], ['floor-stamp', T - 177, T - 177, 1]]);
    // One cadence before the first row after the sync: X = (T + 641) - 10 - (T - 177).
    expect(new Set(out.map((x) => x.offsetS))).toEqual(new Set([T + 641 - 10 - (T - 177)]));
    // In a hole (the right-clock stream ended before them) the same three rows are one run.
    const hole = sc.rows.filter((x) => x.epoch_s <= T - 300 || x.epoch_s % 10 !== 0);   // right-clock rows are on the 10 s grid
    const one = detectClockShift(hole, sc.ups, sc.syncs);
    expect(one.map((x) => [x.fromS, x.toS, x.rows])).toEqual([[T - 197, T - 177, 3]]);
  });
  test('the boot row has a temperature: not a boot row, nothing decided', () => {
    const sc = scene({ bootRowTemp: 22.0 });
    expect(detectClockShift(sc.rows, sc.ups, sc.syncs).filter((s) => s.rule === 'floor-stamp')).toEqual([]);
  });
  test('the boot logged its own row on the true clock (no temperature, B + 3 s): the clock was right, nothing decided', () => {
    const sc = scene({ trueBootRow: true });
    expect(detectClockShift(sc.rows, sc.ups, sc.syncs).filter((s) => s.rule === 'floor-stamp')).toEqual([]);
  });
  test('the floor is at least the last sync: a candidate row before it is not looked at', () => {
    const sc = scene({ lastSync: T - 100 });
    expect(detectClockShift(sc.rows, sc.ups, sc.syncs).filter((s) => s.rule === 'floor-stamp')).toEqual([]);
  });
  test('a row with no temperature that continues the stream before it (one cadence, same voltage) is that stream\'s, not a boot', () => {
    const sc = scene({ bootRowVolts: 12.60 });
    const rows = sc.rows.map((x) => (x.epoch_s === T - 197 ? { ...x, epoch_s: T - 190 } : x)).sort((a, b) => a.epoch_s - b.epoch_s);
    // T - 190 is one 10 s cadence after T - 200 at 12.60 V.
    expect(floorStampRule(rows, sc.B, { epoch_s: sc.S, source: 'up' }, sc.S - 30, [T - 3600, sc.S])).toEqual([]);
  });
  test('a floor stream that stops long before the sync (more than a parked cadence plus the proxy lag) is not the boot\'s log', () => {
    const sc = scene();
    const B = T + 400; // a boot-to-sync span of 230 s, the floor stream 20 s long
    const ups = [{ epoch_s: sc.S, uptime_ms: (sc.S - B) * 1000 }];
    expect(detectClockShift(sc.rows, ups, sc.syncs).filter((s) => s.rule === 'floor-stamp')).toEqual([]);
  });
});

describe('detectSpike v2: neighbours on the true clock', () => {
  /** Run detectClock, then detectSpike on what it found merged into the stored rows (the runner's `informs`). */
  function spikes(w: Win, withClock: boolean) {
    const base = noClock(w).filter((a) => a.kind !== 'TEMP_INVALID');
    const clock = withClock ? mergeCandidates(w.device_id, detectClock(input(w, base)), base, NOW) : [];
    return detectSpike(input(w, [...base, ...clock])).map((c) => c.from_s);
  }
  test('ce6a 18:32:23 (-32.88 C, the real chamber row): v1 flagged it between the two floor rows; v2 does not', () => {
    const w = W.ce6a;
    const stored = w.annotations.filter((a) => a.kind === 'TEMP_INVALID').map((a) => a.from_s).sort();
    expect(stored).toEqual([Z('2026-11-17T18:32:19'), Z('2026-11-17T18:32:23'), Z('2026-11-17T18:32:29')]);
    expect(w.samples.find((r) => r[0] === Z('2026-11-17T18:32:23'))![3]).toBe(-32.88);
    // Without the clock rows (what v1 saw): all three.
    expect(spikes(w, false)).toEqual(stored);
    // On the true clock: none - the floor rows sit with the 19:00 rows, and -32.88 C between two -32.8 C rows.
    expect(spikes(w, true)).toEqual([]);
  });
  test('cfae 2026-11-10 21:40: the USB rows (20.8 C) between the in-car floor rows (26-27 C) are not spikes either', () => {
    const w = W.cfae10;
    const usb = [Z('2026-11-10T21:40:21'), Z('2026-11-10T21:40:31'), Z('2026-11-10T21:40:41')];
    expect(w.annotations.filter((a) => a.kind === 'TEMP_INVALID').map((a) => a.from_s)).toEqual(expect.arrayContaining(usb));
    expect(spikes(w, false)).toEqual(expect.arrayContaining(usb));
    expect(spikes(w, true)).toEqual([]);
  });
  test('the window and from_s stay on the board clock: a real spike inside a shifted run is written at its stored stamp', () => {
    const dev = 'aabbccddeeff';
    const xs: DqSample[] = [];
    for (let t = 1000; t <= 1200; t += 10) xs.push({ epoch_s: t, volts: 12.6, amps: 0, temp_c: t === 1100 ? 40 : 20 });
    const shift: DqAnnotation = {
      id: `${dev}:CLOCK_SHIFTED:1000`, device_id: dev, kind: 'CLOCK_SHIFTED', from_s: 1000, to_s: 1200, source: 'detector',
      detector: 'detectClock', detector_version: 2, params: { offset_s: 5000 }, note: null, retracted_at: null, created_at: 1, updated_at: 1,
    };
    const out = detectSpike({ deviceId: dev, fromS: 1000, toS: 1200, samples: xs, cranks: [], linkEvents: [], estimator: [], calibration: [], annotations: [shift] });
    expect(out.map((c) => [c.from_s, c.to_s, c.detector_version])).toEqual([[1100, 1100, 2]]);
  });
});

describe('cfae 2026-11-05 (bench, under BENCH): v1 over-reached there too', () => {
  test('rule 3: four runs at the v1 offset (710 s) that leave out the three 11.99 V right-clock rows v1 covered', () => {
    const w = CFAE05;
    const v1 = w.annotations.find((a) => a.kind === 'CLOCK_SHIFTED')!;
    expect(v1).toMatchObject({ id: '1c8f5733cfae:CLOCK_SHIFTED:1793907285', detector_version: 1, to_s: 1793907426 });
    expect(detectClock(input(w))).toEqual([]);   // stored: nothing proposed
    const cands = detectClock(input(w, noClock(w)));
    expect(cands.map((c) => c.params!.offset_s)).toEqual([710, 710, 710, 710]);
    expect(cands[0].from_s).toBe(v1.from_s);     // the same id: the datafix narrows the v1 row in place
    const right = w.samples.filter((r) => r[0] >= v1.from_s && r[0] <= v1.to_s! && !inside(cands, r[0]));
    expect(right.map((r) => [r[0], r[1]])).toEqual([[1793907290, 11.995], [1793907300, 11.991], [1793907311, 11.995]]);
  });
});

describe('the datafix SQL carries exactly what the detectors decide (scripts/datafix/e45_dq)', () => {
  const dir = path.join(__dirname, '..', 'scripts', 'datafix', 'e45_dq');
  const sql = fs.readFileSync(path.join(dir, '2_clock_floor_stamp.sql'), 'utf8');
  /** The runs list in file 2: one jsonb literal read with jsonb_to_recordset. */
  const runs = JSON.parse(sql.slice(sql.indexOf("runs jsonb := '") + "runs jsonb := '".length, sql.indexOf("]'::jsonb") + 1)) as
    { id: string; device_id: string; from_s: number; to_s: number; offset_s: number; uncertainty_s: number; boot_s: number;
      settime_s: number; gap_s: number | null; cadence_s: number; rows_: number }[];
  test('the list is exactly every rule-3 run of the six windows, field by field; the ce4a v1 row is retracted', () => {
    expect(FX.windows).toHaveLength(6);
    const want = FX.windows.flatMap((w) => detectClock(input(w, noClock(w))).map((c) => {
      const p = c.params as Record<string, number | null>;
      return { id: annotationId(w.device_id, 'CLOCK_SHIFTED', c.from_s), device_id: w.device_id, from_s: c.from_s, to_s: c.to_s,
        offset_s: p.offset_s, uncertainty_s: p.uncertainty_s, boot_s: p.boot_s, settime_s: p.settime_s, gap_s: p.gap_s ?? null,
        cadence_s: p.cadence_s, rows_: p.rows };
    }));
    expect(runs).toEqual(want);
    expect(runs).toHaveLength(38);
    expect(sql).toContain("'1c8f5733ce4a:CLOCK_SHIFTED:1794352514'");
  });
  test('the expected counts are derived from the list (removing ids a phone already wrote needs no other edit)', () => {
    const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    // No count guard compares against a literal larger than 1; the narrowed and inserted counts come from the list.
    expect(code.match(/<>\s*(\d+)/g)!.map((m) => Number(m.replace(/\D/g, ''))).filter((x) => x > 1)).toEqual([]);
    expect(code).toContain('into n_narrow, n_insert from jsonb_to_recordset(runs)');
    expect(code).toContain('if n <> n_narrow then');
    expect(code).toContain('if n <> n_insert then');
    expect(code).not.toMatch(/jsonb_array_length\(runs\)\s*<>/);
  });
  test('no file creates, drops, deletes or truncates anything (the owner\'s standing rule)', () => {
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql'))) {
      const code = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
        .replace(/'(?:[^']|'')*'/g, "''");   // statements only: not comments, not string literals
      expect({ f, hit: /\b(drop|delete|truncate|create)\b/i.exec(code)?.[0] ?? null }).toEqual({ f, hit: null });
    }
  });
});

describe('E45 review constructions on real rows: the two guards added after review', () => {
  type Part = { samples: Row[]; link_events: [number, string, number | null, number | null][] };
  const REV = (JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'dqFloorStamp_2026-11-20.json'), 'utf8')) as {
    review: { cfae_1029: Part; ce4a_1119: Part } }).review;
  const rowsOf = (p: Part) => p.samples.map(([epoch_s, volts, amps, temp_c]) => ({ epoch_s, volts, amps, temp_c }));
  const upsOf = (p: Part) => p.link_events.filter((l) => l[1] === 'up').map(([epoch_s, , , uptime_ms]) => ({ epoch_s, uptime_ms }));

  test('cfae 2026-10-29 17:13:58 boot, back-to-back power cycles: with no right-clock row to seed G, a floor step off the cadence refuses (v2 before the guard took 17:05:51 / 17:06:01, the previous boot\'s 26.7-27.0 C rows, at X = 488 s)', () => {
    const rows = rowsOf(REV.cfae_1029);
    const ups = upsOf(REV.cfae_1029);
    const syncs = ups.map((u) => ({ epoch_s: u.epoch_s, source: 'up' as const }));
    // Nothing with a temperature in the 130 s before the boot row (17:05:48): G cannot be seeded.
    expect(rows.filter((r) => r.epoch_s < Z('2026-10-29T17:05:48') && r.epoch_s >= Z('2026-10-29T17:05:48') - 130 && r.temp_c != null)).toEqual([]);
    expect(detectClockShift(rows, ups, syncs).filter((x) => x.rule === 'floor-stamp')).toEqual([]);
  });

  test('ce4a 2026-11-19 drive: a genuine sensor dropout (15:19:31, no temperature, on cadence and continuous) is not a later reset\'s boot row', () => {
    // Real rows around crank #23 (15:19:24Z) and the real link events; a CONSTRUCTED reset at 15:21:00 that restores
    // the floor to the 15:17:57 sync, its one floor row at 15:17:59 (no temperature), the phone back 60 s later. v2
    // before the guard took 15:19:31 as the boot row and shifted 7 genuine drive rows by +80 s.
    const real = rowsOf(REV.ce4a_1119);
    const B = Z('2026-11-19T15:21:00'); const S = B + 60;
    const floorRow = { epoch_s: Z('2026-11-19T15:17:59'), volts: 13.80, amps: 5, temp_c: null };
    const xs = [...real.filter((r) => r.epoch_s < B), floorRow, ...real.filter((r) => r.epoch_s > S)].sort((a, b) => a.epoch_s - b.epoch_s);
    expect(xs.find((r) => r.epoch_s === Z('2026-11-19T15:19:31'))!.temp_c).toBeNull();
    const ups = [...upsOf(REV.ce4a_1119).filter((u) => u.epoch_s < B), { epoch_s: S, uptime_ms: 60_000 }];
    const syncs = ups.map((u) => ({ epoch_s: u.epoch_s, source: 'up' as const }));
    const out = detectClockShift(xs, ups, syncs).filter((x) => x.rule === 'floor-stamp');
    // No interval covers a genuine drive row (at most the constructed floor row itself).
    for (const s2 of out) expect([s2.fromS, s2.toS]).toEqual([floorRow.epoch_s, floorRow.epoch_s]);
    expect(out.every((s2) => !(s2.fromS <= Z('2026-11-19T15:19:31') && Z('2026-11-19T15:19:31') <= s2.toS))).toBe(true);
  });
});

describe('through the phone\'s detector runner (store harness): detectClock informs detectSpike in one pass', () => {
  type Repo = typeof import('../src/db');
  type Dq = typeof import('../src/lib/dq');
  let nowSpy: jest.SpyInstance<number, []>;
  beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000); });
  afterEach(() => nowSpy.mockRestore());

  test('ce6a 2026-11-17 from scratch: four floor-stamp rows, no TEMP_INVALID on the real -32.88 C row, a second run writes nothing', async () => {
    let DB!: Repo; let dq!: Dq;
    jest.isolateModules(() => { DB = require('../src/db'); dq = require('../src/lib/dq'); });
    const w = W.ce6a;
    await DB.insertSamples(w.device_id, w.samples.map(([epochS, volts, amps, tempC]) => ({ epochS, volts, amps, tempC, soc: null })));
    await DB.insertPulledLinkEvents(w.link_events.map(([epoch_s, event, reset_reason, uptime_ms]) => ({
      device_id: w.device_id, epoch_s, event: event as 'up' | 'down', reason: null, reset_reason, uptime_ms, crash_flags: null,
      loop_phase: null, ble_phase: null, sampler_phase: null, bulk_op: null, exc_pc: null, ds_since_connect: null, ds_since_bulk: null,
    })));
    const r1 = await dq.runDetectors(w.device_id);
    expect(r1.failed).toEqual([]);
    const anns = await DB.listAnnotations(w.device_id, { includeRetracted: true });
    const clock = anns.filter((a) => a.kind === 'CLOCK_SHIFTED');
    expect(clock.map((a) => [a.from_s, a.to_s, a.params!.offset_s])).toEqual(
      STALE.ce6a.map((t, i) => [t, t, i < 3 ? 1692 : 1213]));
    const spikes = anns.filter((a) => a.kind === 'TEMP_INVALID').map((a) => a.from_s);
    expect(spikes).not.toContain(Z('2026-11-17T18:32:23'));
    expect(spikes).toEqual([]);
    expect((await dq.runDetectors(w.device_id, { fromS: 0 })).written).toBe(0);
  });
});
