/**
 * SOH-4 / TEM-8: capture revisions (plan 4.3, B3.3 firmwareTimeline.ts, detectCapture.ts, tempHealth backfill).
 *
 * Labels: unit tests are synthetic; the 733a / 7402 blocks are IN-SAMPLE REGRESSION PINS against B1.1's
 * timeline-derived ctx.captureRev (the same analysis timeline seeds KNOWN_FIRMWARE_SPANS).
 */
import { CFlag } from '../src/device/contract';
import { stampCrankFlags } from '../src/device/codec';
import {
  APP_R_SEGMENT, BOARD_R_SEGMENT, KNOWN_FIRMWARE_ASOF_S, appSegment, isUncheckedSegment, captureRevFor, firmwareObservations, firmwareTimeline,
  revForVersion, type FirmwareAppEvent,
} from '../src/domain/firmwareTimeline';
import { detectCapture } from '../src/lib/dq/detectCapture';
import { DQ_DETECTORS } from '../src/lib/dq';
import { internalResistance, resistanceAt25C_Cdr } from '../src/domain/sohEstimation';
import { loadFixture } from '../test-support/backtest/load';
import { crankVerdicts, ols } from '../test-support/backtest/sohBacktest';

const mockSetCaptureRev = jest.fn(async (..._a: unknown[]) => true);
jest.mock('../src/db', () => ({ setCaptureRev: (...a: unknown[]) => mockSetCaptureRev(...a) }));

describe('revForVersion (plan 4.3)', () => {
  it('maps versions to revisions and every two-version label to null', () => {
    const cases: [string | null, number | null][] = [
      ['0.23.0', 1], ['0.25.0', 1], ['0.28.0', 1], ['0.29.0', 2], ['0.29.1', 2], ['0.30.2', 2], ['0.31.0', 3], ['0.31.2', 3],
      ['0.33.0', 3], ['0.34.0', null], ['1.0.0', null],
      ['<=0.22.0 (0.14.0-0.22.0 era; not recorded per rest)', 1], ['<=0.30.0', null],
      ['0.28.0/0.29.x', null], ['0.23.0->0.25.0 (USB flash window)', null], ['0.29.1 (bench, no battery)', 2],
      [null, null], ['junk', null],
    ];
    for (const [v, rev] of cases) expect([v, revForVersion(v)]).toEqual([v, rev]);
  });

  it('E10: a new segment is capped until someone says otherwise: every segment but the checked three is unchecked', () => {
    // A rev 6 segment added to APP_R_SEGMENT fails here until it is in UNCHECKED_APP_SEGMENTS.
    const uncapped = [...new Set(Object.values(APP_R_SEGMENT))].filter((s) => !isUncheckedSegment(s)).sort();
    expect(uncapped).toEqual(['A', 'B', 'C']);
    expect([isUncheckedSegment('D'), isUncheckedSegment('null'), isUncheckedSegment('*'), isUncheckedSegment(null)]).toEqual([true, false, false, false]);
  });

  it('C17, E10: revs 4 and 5 are each their own app segment; the board\'s r_int gives every revision its own', () => {
    expect(APP_R_SEGMENT).toEqual({ 1: 'A', 2: 'B', 3: 'B', 4: 'C', 5: 'D' });
    expect([appSegment(1), appSegment(2), appSegment(3), appSegment(4), appSegment(5), appSegment(null), appSegment(9)]).toEqual(['A', 'B', 'B', 'C', 'D', null, null]);
    expect(BOARD_R_SEGMENT).toEqual({ 1: 'r1', 2: 'r2', 3: 'r3', 4: 'r4', 5: 'r5' });
  });
});

describe('captureRevFor: the record first, then the timeline, else null', () => {
  // The app events 733a's phone logged (dataset app_events.json firmware_seen_in_app_events: first and last).
  const ev = (iso: string, firmware: string): FirmwareAppEvent => ({ epoch_ms: Date.parse(iso), device_id: 'phone-only', firmware });
  const events = [
    ev('2026-10-02T01:08:24Z', '0.29.1'), ev('2026-10-02T02:25:04Z', '0.29.1'),
    ev('2026-10-02T03:46:48Z', '0.30.0'), ev('2026-10-02T04:32:39Z', '0.30.0'),
    ev('2026-10-02T04:40:50Z', '0.30.1'), ev('2026-10-05T11:50:05Z', '0.30.1'),
    ev('2026-10-05T16:36:37Z', '0.30.2'), ev('2026-10-11T20:05:46Z', '0.30.2'),
    ev('2026-10-11T20:12:11Z', '0.31.2'), ev('2026-10-20T18:26:08Z', '0.31.2'),
  ];
  const tl = firmwareTimeline('phone-only', [], events);
  const at = (iso: string) => ({ flags: CFlag.TEMP_VALID, epochS: Date.parse(iso) / 1000 });

  it('a stamped record (0.34+) carries its own revision', () => {
    expect(captureRevFor({ flags: stampCrankFlags(CFlag.TEMP_VALID, { captureRev: 4 }), epochS: null }, tl)).toEqual({ rev: 4, source: 'record' });
  });

  it('from app events alone: the span\'s version, and null inside the gap between two versions', () => {
    expect(captureRevFor(at('2026-10-08T12:00:00Z'), tl)).toEqual({ rev: 2, source: 'timeline' });
    expect(captureRevFor(at('2026-10-15T12:00:00Z'), tl)).toEqual({ rev: 3, source: 'timeline' });
    // Plan TEM-8: a crank inside the 10-02 03:45-04:38Z OTA window, between the last 0.30.0 and the first 0.30.1.
    expect(captureRevFor(at('2026-10-02T04:35:00Z'), tl)).toEqual({ rev: null, source: null });
    // Before the first observation, and after the newest one: not placed (no guess).
    expect(captureRevFor(at('2026-09-30T00:00:00Z'), tl)).toEqual({ rev: null, source: null });
    expect(captureRevFor(at('2026-10-21T00:00:00Z'), tl)).toEqual({ rev: null, source: null });
    expect(captureRevFor({ flags: 4, epochS: null }, tl)).toEqual({ rev: null, source: null });
  });

  it('observations merge reads, app events and OTA outcomes of THIS device, oldest first', () => {
    const obs = firmwareObservations('d', [{ read_at: 30, firmware: '0.31.2' }, { read_at: 10, firmware: null }],
      [{ epoch_ms: 20_000, device_id: 'd', firmware: '0.30.2' }, { epoch_ms: 5_000, device_id: 'other', firmware: '0.1.0' }],
      [{ epoch_ms: 25_000, device_id: 'd', firmware: '0.31.2', code: 'ota.verified' }]);
    expect(obs).toEqual([{ atS: 20, version: '0.30.2' }, { atS: 25, version: '0.31.2' }, { atS: 30, version: '0.31.2' }]);
    const t2 = firmwareTimeline('d', [{ read_at: 30, firmware: '0.31.2' }], [{ epoch_ms: 20_000, device_id: 'd', firmware: '0.30.2' }]);
    expect(t2).toEqual([
      { version: '0.30.2', fromS: 20, toS: 20, ambiguousBeforeS: null, source: 'observed' },
      { version: '0.31.2', fromS: 30, toS: 30, ambiguousBeforeS: 20, source: 'observed' },
    ]);
  });

  it('the analysis spans of a known board end at the pull; later observations continue them', () => {
    const t = firmwareTimeline('441d644f733a', [{ read_at: KNOWN_FIRMWARE_ASOF_S + 86400, firmware: '0.31.2' }]);
    expect(t[t.length - 1]).toMatchObject({ version: '0.31.2', toS: KNOWN_FIRMWARE_ASOF_S + 86400 });
    const t2 = firmwareTimeline('441d644f733a', [{ read_at: KNOWN_FIRMWARE_ASOF_S + 86400, firmware: '0.34.0' }]);
    expect(t2[t2.length - 2].toS).toBe(KNOWN_FIRMWARE_ASOF_S);
    expect(t2[t2.length - 1]).toMatchObject({ version: '0.34.0', ambiguousBeforeS: KNOWN_FIRMWARE_ASOF_S });
  });
});

/** The fitted rev-2 step, percent (pinned; reported in the B3.3 notes). */
const CAPTURE_STEP_PCT = 4.97;

describe('733a and 7402 (IN-SAMPLE REGRESSION PIN)', () => {
  const fx = loadFixture('441d644f733a_20260929_20261020');
  const tl = firmwareTimeline(fx.header.device);

  it('rev 1 for #1-13, null for #14-18 (the 0.28/0.29 window), rev 2 for #19-60, rev 3 for #61-95: 95 of 95 as B1.1', () => {
    const revs = fx.cranks.map((c) => captureRevFor(c, tl).rev);
    expect(revs).toEqual(fx.cranks.map((c) => c.ctx.captureRev));
    const seqs = (r: number | null) => fx.cranks.filter((_, i) => revs[i] === r).map((c) => c.seq);
    const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
    expect([seqs(1), seqs(null), seqs(2), seqs(3)]).toEqual([range(1, 13), range(14, 18), range(19, 60), range(61, 95)]);
  });

  it('7402: every car-period crank is rev 1 (firmware 0.22.0 or older)', () => {
    const f2 = loadFixture('441d644f7402_20260925_20261002');
    expect(f2.cranks.map((c) => captureRevFor(c, firmwareTimeline(f2.header.device)).rev)).toEqual(Array(10).fill(1));
  });

  it('an ln R25 fit with a rev-2 indicator and the soaked state gives the capture step: +4.6 ± 1 % (data review 4.5)', () => {
    // Compliant admitted cranks of revs 1 and 2 (B2.2's set), ln(CDR R25) = a + b [rev 2] + c [soaked 6 h+].
    const vs = crankVerdicts(fx).filter((v) => (!v.refusal || v.seq === 71) && v.exclusions.length === 0 && (v.rev === 1 || v.rev === 2));
    const X = vs.map((v) => [v.rev === 2 ? 1 : 0, v.crank.ctx.soaked ? 1 : 0]);
    const y = vs.map((v) => Math.log(resistanceAt25C_Cdr(internalResistance(v.app)!, v.app.tempC!)));
    // Two regressors: partial out the soaked term by OLS on the residuals (Frisch-Waugh).
    const fitOn = (xs: number[], ys: number[]) => ols(xs, ys)!;
    const soaked = X.map((x) => x[1]);
    const rev2 = X.map((x) => x[0]);
    const ry = (() => { const f = fitOn(soaked, y); return y.map((v, i) => v - (f.a + f.b * soaked[i])); })();
    const rx = (() => { const f = fitOn(soaked, rev2); return rev2.map((v, i) => v - (f.a + f.b * soaked[i])); })();
    const step = fitOn(rx, ry);
    const pct = (Math.exp(step.b) - 1) * 100;
    expect(vs.length).toBe(48);
    expect(Math.abs(pct - 4.6)).toBeLessThanOrEqual(1);
    expect(+pct.toFixed(2)).toBe(CAPTURE_STEP_PCT);
  });
});

describe('detectCapture: CAPTURE_CHANGE trend boundaries (TEM-8)', () => {
  const fx = loadFixture('441d644f733a_20260929_20261020');
  const input = (fromS: number, toS: number, estimator: { read_at: number; flags: number | null; firmware?: string | null }[] = []) => ({
    deviceId: fx.header.device, fromS, toS, samples: [], linkEvents: [], calibration: [], annotations: [], estimator,
    cranks: fx.cranks.map((c) => ({ seq: c.seq, epochS: c.epochS, iAtVmin: c.iAtVmin })),
  });

  it('is registered with the runner (B3.3\'s one line)', () => {
    expect(DQ_DETECTORS.map((d) => d.name)).toContain('detectCapture');
  });

  it('733a: points at #14 (1 -> null), #19 (null -> 2) and #61 (2 -> 3), and the same again on a re-run', () => {
    const out = detectCapture(input(0, 2e9));
    expect(out.map((c) => [c.params!.seq, c.params!.prev, c.params!.rev])).toEqual([[14, 1, null], [19, null, 2], [61, 2, 3]]);
    expect(out.every((c) => c.kind === 'CAPTURE_CHANGE' && c.from_s === c.to_s)).toBe(true);
    expect(detectCapture(input(0, 2e9))).toEqual(out);
    // Only boundaries inside the judged window.
    const c61 = fx.cranks.find((c) => c.seq === 61)!.epochS!;
    expect(detectCapture(input(c61, 2e9)).map((c) => c.params!.seq)).toEqual([61]);
  });

  it('never past the newest firmware evidence: an unplaced newest crank writes no boundary until a read places it', () => {
    const dev = { ...input(0, 2e9), deviceId: 'phone-only', cranks: [{ seq: 1, epochS: 1000, iAtVmin: -500 }, { seq: 2, epochS: 5000, iAtVmin: -500 }] };
    expect(detectCapture({ ...dev, estimator: [{ read_at: 900, flags: 0, firmware: '0.31.2' }, { read_at: 1100, flags: 0, firmware: '0.31.2' }] })).toEqual([]);
    expect(detectCapture({ ...dev, estimator: [{ read_at: 900, flags: 0, firmware: '0.31.2' }, { read_at: 6000, flags: 0, firmware: '0.31.2' }] })).toEqual([]);
    const step = detectCapture({ ...dev, estimator: [{ read_at: 900, flags: 0, firmware: '0.30.2' }, { read_at: 1100, flags: 0, firmware: '0.30.2' }, { read_at: 4000, flags: 0, firmware: '0.31.2' }, { read_at: 6000, flags: 0, firmware: '0.31.2' }] });
    expect(step.map((c) => [c.params!.prev, c.params!.rev])).toEqual([[2, 3]]);
  });

  it('never before the oldest firmware evidence: a crank older than the first loaded read writes no null -> rev boundary (B3.3 review)', () => {
    // The runner loads only the reads from about a day before its window, so on a board with no hand-written spans
    // an older crank reads null for want of evidence, not because it sits in an OTA's ambiguity window.
    const dev = { ...input(4000, 10000), deviceId: 'phone-only', cranks: [{ seq: 1, epochS: 1000, iAtVmin: -500 }, { seq: 2, epochS: 5000, iAtVmin: -500 }] };
    expect(detectCapture({ ...dev, estimator: [{ read_at: 3000, flags: 0, firmware: '0.31.2' }, { read_at: 6000, flags: 0, firmware: '0.31.2' }] })).toEqual([]);
    // Many cranks before the reads, judged window over all of them: still nothing.
    const many = { ...dev, fromS: 0, cranks: [100, 500, 900, 1500, 5000].map((t, i) => ({ seq: i + 1, epochS: t, iAtVmin: -500 })) };
    expect(detectCapture({ ...many, estimator: [{ read_at: 3000, flags: 0, firmware: '0.31.2' }, { read_at: 6000, flags: 0, firmware: '0.31.2' }] })).toEqual([]);
    // A real gap BETWEEN two spans is still a boundary into and out of null (never pooled with a known revision).
    const gap = { ...dev, fromS: 0, cranks: [{ seq: 1, epochS: 2000, iAtVmin: -500 }, { seq: 2, epochS: 4000, iAtVmin: -500 }, { seq: 3, epochS: 6000, iAtVmin: -500 }] };
    const out = detectCapture({ ...gap, estimator: [{ read_at: 1500, flags: 0, firmware: '0.30.2' }, { read_at: 2500, flags: 0, firmware: '0.30.2' }, { read_at: 5500, flags: 0, firmware: '0.31.2' }, { read_at: 7000, flags: 0, firmware: '0.31.2' }] });
    expect(out.map((c) => [c.params!.seq, c.params!.prev, c.params!.rev])).toEqual([[2, 2, null], [3, null, 3]]);
  });

  it('the OTA reads lie before the loaded window: the newest earlier crank\'s STORED capture_rev seeds the step (B3.3 review round 2)', () => {
    // The 0.30.2 reads that placed seq 1 were not loaded this run; only the 0.31.2 reads after it were. seq 1 was
    // stamped rev 2 by backfillCaptureRevs on an earlier refresh, so the true 2 -> 3 step at seq 2 is written.
    const reads = [{ read_at: 3000, flags: 0, firmware: '0.31.2' }, { read_at: 6000, flags: 0, firmware: '0.31.2' }];
    const dev = (cranks: { seq: number; epochS: number; iAtVmin: number; captureRev?: number | null }[]) => ({ ...input(4000, 10000), deviceId: 'phone-only', cranks, estimator: reads });
    const step = detectCapture(dev([{ seq: 1, epochS: 1000, iAtVmin: -500, captureRev: 2 }, { seq: 2, epochS: 5000, iAtVmin: -500 }]));
    expect(step.map((c) => [c.params!.seq, c.params!.prev, c.params!.rev])).toEqual([[2, 2, 3]]);
    // Same revision stored: no step. Unstamped: no seed, so no boundary (never a false one).
    expect(detectCapture(dev([{ seq: 1, epochS: 1000, iAtVmin: -500, captureRev: 3 }, { seq: 2, epochS: 5000, iAtVmin: -500 }]))).toEqual([]);
    expect(detectCapture(dev([{ seq: 1, epochS: 1000, iAtVmin: -500, captureRev: null }, { seq: 2, epochS: 5000, iAtVmin: -500 }]))).toEqual([]);
    // Only the NEWEST earlier crank seeds: an older stamped one behind an unstamped one is not used.
    expect(detectCapture(dev([
      { seq: 1, epochS: 500, iAtVmin: -500, captureRev: 2 }, { seq: 2, epochS: 1000, iAtVmin: -500, captureRev: null }, { seq: 3, epochS: 5000, iAtVmin: -500 },
    ]))).toEqual([]);
  });

  it('a 0.34+ board: the seed and the judged cranks are placed by the same rule, so no false 4 -> null boundary (B3.3 review round 3)', () => {
    // The reviewer's reproduction. Every 0.34 record is stamped CAPTURE_REV 4, backfillCaptureRevs stores 4
    // ('record'), and revForVersion('0.34.0') is null. Placing the judged crank with flags 0 read null, and
    // every run wrote a 4 -> null boundary that restarted the wear trend.
    const stamped = stampCrankFlags(CFlag.TEMP_VALID, { captureRev: 4 });
    const reads34 = [{ read_at: 3000, flags: 0, firmware: '0.34.0' }, { read_at: 6000, flags: 0, firmware: '0.34.0' }];
    type C = { seq: number; epochS: number; iAtVmin: number; captureRev?: number | null; flags?: number | null };
    const board = (cranks: C[], estimator = reads34) => ({ ...input(4000, 10000), deviceId: 'new-board', cranks, estimator });
    expect(detectCapture(board([
      { seq: 1, epochS: 1000, iAtVmin: -500, captureRev: 4, flags: stamped }, { seq: 2, epochS: 5000, iAtVmin: -500, flags: stamped },
    ]))).toEqual([]);
    // A run of stamped cranks across the whole judged window: still nothing.
    expect(detectCapture({ ...board([1000, 3500, 4500, 5000, 5500].map((t, i) => ({ seq: i + 1, epochS: t, iAtVmin: -500, captureRev: 4, flags: stamped }))), fromS: 0 })).toEqual([]);
    // The real 0.33 -> 0.34 step is 3 -> 4 at the first stamped crank, on both the seeded and the in-evidence paths.
    expect(detectCapture(board([
      { seq: 1, epochS: 1000, iAtVmin: -500, captureRev: 3, flags: CFlag.TEMP_VALID }, { seq: 2, epochS: 5000, iAtVmin: -500, flags: stamped },
    ])).map((c) => [c.params!.seq, c.params!.prev, c.params!.rev])).toEqual([[2, 3, 4]]);
    const mixed = [{ read_at: 1500, flags: 0, firmware: '0.33.0' }, { read_at: 2500, flags: 0, firmware: '0.33.0' }, { read_at: 4500, flags: 0, firmware: '0.34.0' }, { read_at: 6000, flags: 0, firmware: '0.34.0' }];
    expect(detectCapture({ ...board([
      { seq: 1, epochS: 2000, iAtVmin: -500, flags: CFlag.TEMP_VALID }, { seq: 2, epochS: 5000, iAtVmin: -500, flags: stamped },
    ], mixed), fromS: 0 }).map((c) => [c.params!.seq, c.params!.prev, c.params!.rev])).toEqual([[2, 3, 4]]);
  });

  it('the runner hands detectCapture the stored flags (the line that makes the 0.34 case above real)', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs') as typeof import('fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('path') as typeof import('path');
    const src = fs.readFileSync(path.join(__dirname, '../src/lib/dq/index.ts'), 'utf8');
    expect(src).toMatch(/captureRev: c\.captureRev \?\? null, flags: c\.flags \?\? null/);
  });
});

describe('backfillCaptureRevs writes the derived column only, once per crank per session (TEM-8)', () => {
  it('known revisions only, never null; no second write for the same crank', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { backfillCaptureRevs } = require('../src/lib/tempHealth') as typeof import('../src/lib/tempHealth');
    const fx = loadFixture('441d644f733a_20260929_20261020');
    const tl = firmwareTimeline(fx.header.device);
    const cranks = fx.cranks.slice(10, 22); // #11-22: revs 1, 1, 1, null x5, 2 x4
    const n = await backfillCaptureRevs('dev-x', cranks, tl);
    expect(n).toBe(7);
    expect(mockSetCaptureRev.mock.calls.map((c) => (c as unknown[]).slice(1))).toEqual([
      [11, 1, 'timeline'], [12, 1, 'timeline'], [13, 1, 'timeline'], [19, 2, 'timeline'], [20, 2, 'timeline'], [21, 2, 'timeline'], [22, 2, 'timeline'],
    ]);
    mockSetCaptureRev.mockClear();
    expect(await backfillCaptureRevs('dev-x', cranks, tl)).toBe(0);
    expect(mockSetCaptureRev).not.toHaveBeenCalled();
  });
});
