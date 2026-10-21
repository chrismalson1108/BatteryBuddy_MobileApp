/**
 * SOH-7 / C16: is a crank a RESTED start (8 h or more since the engine ran)? (plan B3.3, restClass.ts)
 *
 * Labels: the synthetic-row blocks are unit tests; the 733a / 7402 block is an IN-SAMPLE REGRESSION PIN (the
 * fixture's rested8h was computed by B1.1 on the same log); the B2.3 block is SYNTHETIC, MODEL-CONDITIONAL.
 */
import { CFlag, Chemistry } from '../src/device/contract';
import { stampCrankFlags } from '../src/device/codec';
import {
  REST_8H_S, REST_MAX_GAP_S, RESTART_AMPS, ROLLUP_PARKED_N, restFromLog, restedStart, timeFaultsOf,
  type RestHour, type RestLogRow,
} from '../src/domain/restClass';
import { KNOWN_ANNOTATIONS, knownAnnotationRow } from '../src/domain/dataQuality';
import { loadFixture } from '../test-support/backtest/load';
import { harnessRows } from '../test-support/backtest/rests';
import { restHoursOf, viewAnnotations } from '../test-support/backtest/replay';
import { makeBattery } from '../test-support/synth/battery';
import { makeScenario, type Scenario } from '../test-support/synth/scenario';
import { OCTOBER_NORTH_TEXAS } from '../test-support/synth/thermal';

const T = 1_790_000_000;
const H = 3600;
/** A parked log at the 60 s cadence over [from, to], 12.6 V, -0.03 A. */
const parked = (from: number, to: number, step = 60): RestLogRow[] => {
  const out: RestLogRow[] = [];
  for (let t = from; t <= to; t += step) out.push({ epoch_s: t, volts: 12.6, amps: -0.03 });
  return out;
};
const crank = (over: { flags?: number; seq?: number; epochS?: number } = {}) => ({ seq: 1, epochS: T, flags: CFlag.TEMP_VALID, ...over });

describe('the rule (synthetic rows)', () => {
  const full = parked(T - 9 * H, T);

  it('a full 8 h of quiet log: rested', () => {
    expect(restedStart(crank(), full)).toBe('rested');
  });

  it('an engine row (>= 13.2 V) inside the 8 h: restart; before the window or in the last 120 s: not evidence', () => {
    const at = (s: number, volts: number) => [...full.filter((r) => r.epoch_s !== s), { epoch_s: s, volts, amps: 0 }];
    expect(restedStart(crank(), at(T - 7 * H, 13.6))).toBe('restart');
    expect(restedStart(crank(), at(T - 9 * H, 14.2))).toBe('rested');
    expect(restedStart(crank(), at(T - 60, 13.4))).toBe('rested');
    expect(restedStart(crank(), at(T - 7 * H, 13.19))).toBe('rested');
  });

  it('C16: |I| >= 5 A inside the 8 h is an engine run even at 12.9 V (a smart alternator); 4.9 A is not', () => {
    expect(RESTART_AMPS).toBe(5);
    const amps = (a: number) => full.map((r) => (r.epoch_s === T - 3 * H ? { ...r, volts: 12.9, amps: a } : r));
    expect(restedStart(crank(), amps(18))).toBe('restart');
    expect(restedStart(crank(), amps(-5))).toBe('restart');
    expect(restedStart(crank(), amps(4.9))).toBe('rested');
  });

  it('C16: another crank record inside the 8 h is a drive, with or without a log', () => {
    const cranks = [{ seq: 1, epochS: T }, { seq: 2, epochS: T - 2 * H }];
    expect(restedStart(crank(), full, { cranks })).toBe('restart');
    expect(restedStart(crank(), [], { cranks })).toBe('restart');
    // The same start event's own earlier attempt, inside the last 120 s, is not evidence about the rest.
    expect(restedStart(crank(), full, { cranks: [{ seq: 2, epochS: T - 60 }] })).toBe('rested');
  });

  it('coverage: a gap over 1200 s anywhere in the window is unknown; exactly 1200 s is covered', () => {
    expect(REST_MAX_GAP_S).toBe(1200);
    const gap = (g: number) => full.filter((r) => !(r.epoch_s > T - 4 * H && r.epoch_s < T - 4 * H + g));
    expect(restedStart(crank(), gap(1201 + 60))).toBe('unknown');
    expect(restedStart(crank(), gap(1200))).toBe('rested');
    // No row at or before t - 8 h: the window's start is not covered.
    expect(restedStart(crank(), parked(T - 7 * H, T))).toBe('unknown');
  });

  it('the record\'s REST_8H bit (0.34+): set is rested unless the log shows a restart; clear never makes rested from the log', () => {
    const set = stampCrankFlags(CFlag.TEMP_VALID, { captureRev: 4, rest8h: true });
    const clear = stampCrankFlags(CFlag.TEMP_VALID, { captureRev: 4, rest8h: false });
    expect(restedStart(crank({ flags: set }), [])).toBe('rested');
    expect(restedStart(crank({ flags: set }), full)).toBe('rested');
    // B3.3 review: a set bit with restart evidence in [t - 8 h, t - 120 s] (C16: an engine row at 13.2 V or 5 A, or a
    // crank record) is a disagreement, never 'rested'.
    expect(restedStart(crank({ flags: set }), [...full, { epoch_s: T - 2 * H, volts: 14, amps: 20 }])).toBe('unknown');
    expect(restedStart(crank({ flags: set }), full.map((r) => (r.epoch_s === T - 3 * H ? { ...r, volts: 12.9, amps: 18 } : r)))).toBe('unknown');
    expect(restedStart(crank({ flags: set }), [], { cranks: [{ seq: 2, epochS: T - 2 * H }] })).toBe('unknown');
    // The crank's own key-on rows in the last 120 s are still not evidence.
    expect(restedStart(crank({ flags: set }), [...full, { epoch_s: T - 60, volts: 13.4, amps: 0 }])).toBe('rested');
    expect(restedStart(crank({ flags: clear }), full)).toBe('unknown');
    expect(restedStart(crank({ flags: clear }), [...full, { epoch_s: T - 2 * H, volts: 14, amps: 20 }])).toBe('restart');
    // Unstamped (0.33 and older): the bit is not reported, the log decides.
    expect(restedStart(crank({ flags: CFlag.TEMP_VALID | CFlag.REST_8H }), [])).toBe('unknown');
  });

  it('a time-excluding annotation over the window (INTERLEAVED, BENCH, CLOCK_UNRELIABLE): unknown; CLOCK_SHIFTED is not one', () => {
    expect(restedStart(crank(), full, { timeFaults: [{ fromS: T - 5 * H, toS: T - 4 * H }] })).toBe('unknown');
    expect(restedStart(crank(), full, { timeFaults: [{ fromS: T - 20 * H, toS: T - 9 * H }] })).toBe('rested');
    const ann = (kind: string, fromS: number, toS: number | null) => ({
      id: `d:${kind}:${fromS}`, device_id: 'd', kind, from_s: fromS, to_s: toS, source: 'analysis', detector: null,
      detector_version: null, params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0,
    }) as never;
    expect(timeFaultsOf([ann('INTERLEAVED', 1, 2), ann('CLOCK_SHIFTED', 3, 4), ann('BENCH', 5, null), ann('TEMP_FROZEN', 6, 7)], 'd'))
      .toEqual([{ fromS: 1, toS: 2 }, { fromS: 5, toS: null }]);
  });

  it('REST_8H_S is the CDR\'s 8 hours', () => {
    expect(REST_8H_S).toBe(8 * H);
  });
});

describe('the rollup fallback (raw rows pruned after 14 days)', () => {
  // The crank at 10:30 of its hour: the window starts at 02:30 of an earlier day.
  const t = Math.floor(T / H) * H + 1800;
  const hours = (over: (h: number) => Partial<RestHour> = () => ({})): RestHour[] => {
    const out: RestHour[] = [];
    for (let h = Math.floor((t - REST_8H_S) / H) * H - H; h <= Math.floor(t / H) * H; h += H) {
      out.push({ hour_s: h, v_max: 12.7, a_min: -0.05, a_max: 0.1, n: 60, ...over(h) });
    }
    return out;
  };
  const c = { seq: 1, epochS: t, flags: CFlag.TEMP_VALID };

  it('every hour of the window at the parked cadence with no engine: rested', () => {
    expect([ROLLUP_PARKED_N.min, ROLLUP_PARKED_N.max]).toEqual([51, 66]);
    expect(restFromLog(c, [], { hours: hours() })).toBe('rested');
  });

  it('a full hour inside the window with an engine or 5 A: restart', () => {
    const inside = Math.floor((t - 4 * H) / H) * H;
    expect(restFromLog(c, [], { hours: hours((h) => (h === inside ? { v_max: 14.1 } : {})) })).toBe('restart');
    expect(restFromLog(c, [], { hours: hours((h) => (h === inside ? { a_max: 22 } : {})) })).toBe('restart');
  });

  it('a gappy or fast-cadence hour, a missing hour, or an engine in the hour the window starts in: unknown (never rested)', () => {
    const inside = Math.floor((t - 4 * H) / H) * H;
    const first = Math.floor((t - REST_8H_S) / H) * H;
    expect(restFromLog(c, [], { hours: hours((h) => (h === inside ? { n: 50 } : {})) })).toBe('unknown');
    expect(restFromLog(c, [], { hours: hours((h) => (h === inside ? { n: 67 } : {})) })).toBe('unknown');
    expect(restFromLog(c, [], { hours: hours().filter((h) => h.hour_s !== inside) })).toBe('unknown');
    // The start hour holds rows before the window: an engine there may be before or after t - 8 h.
    expect(restFromLog(c, [], { hours: hours((h) => (h === first ? { v_max: 14 } : {})) })).toBe('unknown');
    // The crank's own hour holds the crank and the drive: it never speaks.
    const own = Math.floor((t - 120) / H) * H;
    expect(restFromLog(c, [], { hours: hours((h) => (h === own ? { v_max: 14.4, a_min: -600, n: 300 } : {})) })).toBe('rested');
  });

  it('raw rows cover the hours not yet rolled up (prune is floored to whole hours)', () => {
    const cut = Math.floor((t - 3 * H) / H) * H;
    const rolled = hours().filter((h) => h.hour_s < cut);
    expect(restFromLog(c, parked(cut, t), { hours: rolled })).toBe('rested');
  });
});

describe('733a and 7402 (IN-SAMPLE REGRESSION PIN: B1.1 computed rested8h on the same log)', () => {
  const fx = loadFixture('441d644f733a_20260929_20261020');
  const rows = harnessRows(fx);
  const anns = viewAnnotations(fx, Infinity);
  const timeFaults = timeFaultsOf(anns, fx.header.device);
  const cranks = fx.cranks.map((c) => ({ seq: c.seq, epochS: c.ctx.epochTrueS }));
  const hours = restHoursOf(rows);
  const verdicts = fx.cranks.map((c) => ({
    seq: c.seq, rested8h: c.ctx.rested8h, hSince: c.ctx.hSinceEngine,
    rc: restedStart({ seq: c.seq, epochS: c.ctx.epochTrueS, flags: c.flags }, rows, { cranks, hours, timeFaults }),
  }));

  it('agrees with the fixture\'s rested8h on all 95: 17 rested, 59 restarts, 19 unknown', () => {
    expect(verdicts.filter((v) => (v.rc === 'rested') !== (v.rested8h === true)).map((v) => v.seq)).toEqual([]);
    const count = (k: string) => verdicts.filter((v) => v.rc === k).length;
    expect([count('rested'), count('restart'), count('unknown')]).toEqual([17, 59, 19]);
    // Plan SOH-7: matches hSinceEngine >= 8 wherever the log can say; none classed rested under 8 h.
    expect(verdicts.filter((v) => v.rc === 'rested' && v.hSince != null && v.hSince < 8)).toEqual([]);
    expect(verdicts.filter((v) => v.rc === 'restart' && v.hSince != null && v.hSince >= 8).map((v) => v.seq)).toEqual([]);
  });

  it('the rollup fallback alone never calls a restart rested on 733a (raw rows withheld)', () => {
    const fromRollups = fx.cranks.map((c) => restFromLog({ seq: c.seq, epochS: c.ctx.epochTrueS }, [], { cranks, hours, timeFaults }));
    const falseRested = verdicts.filter((v, i) => fromRollups[i] === 'rested' && v.rc !== 'rested').map((v) => v.seq);
    expect(falseRested).toEqual([]);
    // It recovers some rested starts (in-sample count, the rest are unknown, never restart where raw says rested).
    expect(verdicts.filter((v, i) => v.rc === 'rested' && fromRollups[i] === 'restart')).toEqual([]);
    expect(fromRollups.filter((x, i) => x === 'rested' && verdicts[i].rc === 'rested').length).toBeGreaterThan(0);
  });

  it('7402: every crank unknown (its car-period clock is CLOCK_UNRELIABLE, its streams interleaved)', () => {
    const f2 = loadFixture('441d644f7402_20260925_20261002');
    const r2 = harnessRows(f2);
    const tf = timeFaultsOf(KNOWN_ANNOTATIONS.filter((a) => a.device_id === f2.header.device).map((a) => knownAnnotationRow(a, 0)), f2.header.device);
    const c2 = f2.cranks.map((c) => ({ seq: c.seq, epochS: c.ctx.epochTrueS }));
    expect(f2.cranks.map((c) => restedStart({ seq: c.seq, epochS: c.ctx.epochTrueS, flags: c.flags }, r2, { cranks: c2, hours: restHoursOf(r2), timeFaults: tf })))
      .toEqual(Array(10).fill('unknown'));
  });
});

describe('B2.3 synthetic vehicles, including a smart alternator (SYNTHETIC, MODEL-CONDITIONAL)', () => {
  // C16's own case: a smart-alternator car never crosses 13.2 V while running. B4.8 owns the full scenario
  // suite; here the classifier alone, on the generator's logs, against its truth (hours since the engine ran).
  const run = (vehicle: 'smart-alt' | 'camry' | 'chatty', seed: number): Scenario => makeScenario({
    battery: makeBattery({ cca: 600, ah: 55, chem: Chemistry.Flooded, seed }), vehicle, climate: OCTOBER_NORTH_TEXAS,
    days: 10, drivesPerDay: 4, seed,
  });
  const judge = (sc: Scenario) => {
    const rows = sc.fixture.samples.map((s) => ({ epoch_s: s.epoch_s, volts: s.volts, amps: s.amps }));
    const cs = sc.fixture.cranks.map((c) => ({ seq: c.seq, epochS: c.epochS }));
    return sc.fixture.cranks.map((c, i) => ({ truthH: sc.truth.cranks[i].hSinceEngine, rc: restedStart(c, rows, { cranks: cs }) }));
  };

  it.each([['smart-alt', 21], ['camry', 22], ['chatty', 23]] as const)('%s: no start within 8 h of the engine is classed rested', (vehicle, seed) => {
    const v = judge(run(vehicle, seed));
    expect(v.length).toBeGreaterThan(20);
    expect(v.filter((x) => x.rc === 'rested' && x.truthH < 8)).toEqual([]);
    // And the classifier is not vacuous: most cranks get a verdict.
    expect(v.filter((x) => x.rc !== 'unknown').length).toBeGreaterThan(v.length / 2);
  });

  it('smart-alt: its restarts are caught by the current rule, not the voltage rule (C16 is what holds it)', () => {
    const sc = run('smart-alt', 21);
    const rows = sc.fixture.samples.map((s) => ({ epoch_s: s.epoch_s, volts: s.volts, amps: s.amps }));
    const voltsOnly = rows.map((r) => ({ ...r, amps: 0 }));
    const restarts = sc.fixture.cranks.filter((_, i) => sc.truth.cranks[i].hSinceEngine < 8);
    const byVolts = restarts.map((c) => restFromLog(c, voltsOnly)).filter((x) => x === 'rested').length;
    const byBoth = restarts.map((c) => restFromLog(c, rows)).filter((x) => x === 'rested').length;
    expect(byBoth).toBe(0);
    expect(byVolts).toBeGreaterThan(0); // without the 5 A rule these restarts would read as rested
  });
});
