/**
 * B4.4 ALERTS - the alert replay on the real fixtures, against batch-1 head and main (plan B4.4
 * acceptance; amendments C1, C2, C14; decisions D51, D52).
 *
 * ⚠️ EVERY REAL-DATA NUMBER HERE IS AN IN-SAMPLE REGRESSION PIN, NOT ACCURACY EVIDENCE. The alerts are
 * replayed on the same 733a and 7402 records the rules were read against; the pins guard against drift
 * and prove the D51 direction (no alert rarer, no severity lower), nothing more. 7402 (the Falcon) is a
 * CLOCK_UNRELIABLE fixture: refusal and cross-board use only.
 *
 * BEFORE: __tests__/fixtures/alertReplay_before.json, produced by test-support/alertReplay.ts run inside
 * `git archive`s of batch-1 head (349b78c) and main (5fb267f) - see that file's _note. AFTER: the same
 * module, run live on this checkout.
 *
 * Lives outside __tests__/backtest/ on purpose: the baseline harness there must load on main
 * (baselineImports), and this file imports B4.4 entry points.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  crankAlertReplay, episodesOf, parkedReplay, sohCrankReplay, socHourlyReplay, telemetryReplay, tempSensorReplay,
  type CrankStep, type ParkedStep, type SocStep, type SohStep, type TelemetryReplay,
} from '../test-support/alertReplay';
import { loadFixture } from '../test-support/backtest/load';
import { replaySohAtEachCrank } from '../test-support/backtest/replay';
import { computeSoh, HEADLINE_CRANK_WINDOW, LEGACY_ASSUMED_RATED_CCA, type GradedCrank } from '../src/domain/estimation';
import { alertPassPlan, evaluateAlerts, type AlertContext } from '../src/domain/alerts';

jest.setTimeout(600_000);

const F733 = '441d644f733a_20260929_20261020';
const F7402 = '441d644f7402_20260925_20261002';
type Col = 'batch1_349b78c' | 'main_5fb267f';
interface BeforeCol {
  soh: { seq: number; cands: string[]; open: string[] }[];
  crank: { seq: number; cands: string[] }[];
  soc: { connected: { t: number; cands: string[]; open: string[] }[]; disconnected: { t: number; cands: string[]; open: string[] }[] };
  telemetry: { episodes: Record<string, number>; intervals: Record<string, [number, number][]> };
}
const BEFORE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'alertReplay_before.json'), 'utf8')) as {
  script_sha256: string; fixtures: Record<string, Record<Col, BeforeCol>>;
};
const COLS: Col[] = ['batch1_349b78c', 'main_5fb267f'];

const SEV: Record<string, number> = { soh_watch: 1, soh_replace: 2, soc_low: 1, soc_critical: 2 };
/** The family's depth in a list of kinds or kind:severity tags: 0 none, 1 watch/low, 2 replace/critical. */
const depth = (xs: readonly string[], fam: 'soh' | 'soc') =>
  Math.max(0, ...xs.map((x) => x.split(':')[0]).filter((k) => k.startsWith(`${fam}_`)).map((k) => SEV[k] ?? 0));
/** Seqs whose step carries `tag` (a kind or kind:severity) in `field`. */
const seqsWith = (steps: readonly { seq: number; cands: string[]; open: string[] }[], field: 'cands' | 'open', kind: string) =>
  steps.filter((s) => s[field].some((x) => x.split(':')[0] === kind)).map((s) => s.seq);
/** [a..b] inclusive, as a list. */
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

interface After {
  soh: SohStep[]; crank: CrankStep[]; soc: { connected: SocStep[]; disconnected: SocStep[] }; telemetry: TelemetryReplay;
  parked: ParkedStep[] | null; temp: { t: number; cands: string[]; body: string | null }[] | null;
}
const AFTER: Record<string, After> = {};

beforeAll(() => {
  for (const name of [F733, F7402]) {
    const fx = loadFixture(name);
    AFTER[name] = {
      soh: sohCrankReplay(fx), crank: crankAlertReplay(fx),
      soc: { connected: socHourlyReplay(fx, 'connected'), disconnected: socHourlyReplay(fx, 'disconnected') },
      telemetry: telemetryReplay(fx), parked: parkedReplay(fx), temp: tempSensorReplay(fx),
    };
  }
});

describe('D51 on the real fixtures: no alert rarer and no severity lower than batch-1 head or main (in-sample regression pins)', () => {
  for (const name of [F733, F7402]) {
    for (const col of COLS) {
      test(`${name.slice(0, 12)} vs ${col}: health, crank by crank (candidates and the open alert)`, () => {
        const b = BEFORE.fixtures[name][col].soh;
        const a = AFTER[name].soh;
        expect(a.map((s) => s.seq)).toEqual(b.map((s) => s.seq));
        const lower = a.filter((s, i) => depth(s.cands, 'soh') < depth(b[i].cands, 'soh') || depth(s.open, 'soh') < depth(b[i].open, 'soh'));
        expect(lower.map((s) => s.seq)).toEqual([]);
      });
      test(`${name.slice(0, 12)} vs ${col}: charge, hour by hour, connected and disconnected`, () => {
        for (const mode of ['connected', 'disconnected'] as const) {
          const b = BEFORE.fixtures[name][col].soc[mode];
          const a = AFTER[name].soc[mode];
          expect(a.map((s) => s.t)).toEqual(b.map((s) => s.t));
          const lower = a.filter((s, i) => depth(s.cands, 'soc') < depth(b[i].cands, 'soc') || depth(s.open, 'soc') < depth(b[i].open, 'soc'));
          if (col === 'batch1_349b78c') { expect(lower.map((s) => s.t)).toEqual([]); continue; }
          // Against MAIN only: the Falcon's alert opened 7 h (connected) / 4 h (disconnected) later on
          // batch-1 head than on main, on 2026-09-26 (the pinned epochs below: from 03:00Z connected, 05:00Z
          // disconnected; B5.3 corrected the date, which read 2026-10-02 01:00Z) - B1.6's frozen-temperature refusal (batch 1),
          // not B4.4: batch-1 head is exactly as low at every one of those hours. B4.4 equals it there except
          // the 7th connected hour, which today's seed (AlertContext.legacySeed, review round 1) now raises
          // while the live integrator is still unanchored - one hour sooner than batch-1 head.
          const b1 = BEFORE.fixtures[name].batch1_349b78c.soc[mode];
          const b1Lower = new Set(b1.filter((s, i) => depth(s.cands, 'soc') < depth(b[i].cands, 'soc') || depth(s.open, 'soc') < depth(b[i].open, 'soc')).map((s) => s.t));
          expect(lower.filter((s) => !b1Lower.has(s.t)).map((s) => s.t)).toEqual([]);
          expect(lower.map((s) => s.t)).toEqual(name === F7402
            ? (mode === 'connected' ? range(0, 5).map((k) => 1790391600 + 3600 * k) : range(0, 3).map((k) => 1790398800 + 3600 * k))
            : []);
        }
      });
      test(`${name.slice(0, 12)} vs ${col}: no_start and crank_weak, crank by crank`, () => {
        const b = BEFORE.fixtures[name][col].crank;
        const a = AFTER[name].crank;
        expect(a.map((s) => s.seq)).toEqual(b.map((s) => s.seq));
        for (let i = 0; i < a.length; i++) {
          for (const tag of b[i].cands) expect([a[i].seq, a[i].cands]).toEqual([b[i].seq, expect.arrayContaining([tag])]);
        }
      });
      test(`${name.slice(0, 12)} vs ${col}: every live-frame alert's open time is still open (alternator, temperature, sensor, parasitic)`, () => {
        const b = BEFORE.fixtures[name][col].telemetry.intervals;
        const a = AFTER[name].telemetry.intervals;
        for (const [kind, ivs] of Object.entries(b)) {
          for (const [s, e] of ivs) {
            const covered = (a[kind] ?? []).some(([as, ae]) => as <= s && ae >= e);
            expect([kind, s, e, covered]).toEqual([kind, s, e, true]);
          }
        }
      });
    }
  }

  test('the before/after count per alert kind (in-sample): raise episodes and steps open', () => {
    const table = (name: string) => {
      const a = AFTER[name];
      const b = BEFORE.fixtures[name].batch1_349b78c;
      const m = BEFORE.fixtures[name].main_5fb267f;
      return {
        sohEpisodes: { main: episodesOf(m.soh), batch1: episodesOf(b.soh), after: episodesOf(a.soh) },
        socEpisodesConnected: { main: episodesOf(m.soc.connected), batch1: episodesOf(b.soc.connected), after: episodesOf(a.soc.connected) },
        socEpisodesDisconnected: { main: episodesOf(m.soc.disconnected), batch1: episodesOf(b.soc.disconnected), after: episodesOf(a.soc.disconnected) },
        telemetry: { main: m.telemetry.episodes, batch1: b.telemetry.episodes, after: a.telemetry.episodes },
      };
    };
    // 733a. The soh episode counts are equal (one watch, one replace) but WHEN differs: batch-1 held watch
    // open beside replace from #54 on; B4.4 raises replace from #24 and resolves the watch as superseded.
    // ⚠️ GROUND_TEST DATA (plan D20, provisional [2026-10-18T02:50Z, 2026-10-20T05:00Z): a separate
    // measurement setup for current). EVERY alternator_low episode below lies inside it - batch-1's three at
    // 18:30:35-18:31:46, 18:32:16-18:34:48 and 18:36:09-18:37:29Z on 10-18, B4.4's one at 18:30:25-18:42:01Z -
    // and so do 4 of the 9 sensor_fault episodes (10-18 02:52:23Z and 02:52:42Z, 10-19 21:45:52Z, 10-20
    // 00:39:15Z). Both verdicts read current, so these pins say nothing about either rule on a normal install.
    // alternator_low 3 -> 1: batch-1's three are ONE 7-minute flap of the raise. Either B4.4 change alone keeps
    // one alert open over all three (round-2 review, reproduced): the raise (an inconclusive band no longer
    // suppresses, so the candidate stays up through the 30 s and 81 s gaps) or the stricter clear (the whole
    // offset band must show charging). Reverting both gives batch-1's 3. Open time is a superset (pinned by
    // the open-time test above).
    expect(table(F733)).toEqual({
      sohEpisodes: { main: { soh_watch: 1, soh_replace: 1 }, batch1: { soh_watch: 1, soh_replace: 1 }, after: { soh_watch: 1, soh_replace: 1 } },
      socEpisodesConnected: { main: {}, batch1: {}, after: {} },
      socEpisodesDisconnected: { main: {}, batch1: {}, after: {} },
      telemetry: {
        main: { alternator_low: 3, alternator_high: 0, alternator_fault: 0, temperature_extreme: 53, sensor_fault: 9, parasitic_drain: 0 },
        batch1: { alternator_low: 3, alternator_high: 0, alternator_fault: 0, temperature_extreme: 53, sensor_fault: 9, parasitic_drain: 0 },
        after: { alternator_low: 1, alternator_high: 0, alternator_fault: 0, temperature_extreme: 53, sensor_fault: 9, parasitic_drain: 0 },
      },
    });
    // 7402 (Falcon; cross-board refusal use only). soc_low no longer opens as its own episode: soc_critical
    // is held for the whole stretch and supersedes it (SOH-10's rule applied to the charge pair).
    expect(table(F7402)).toEqual({
      sohEpisodes: { main: {}, batch1: {}, after: {} },
      socEpisodesConnected: { main: { soc_low: 1, soc_critical: 1 }, batch1: { soc_critical: 1, soc_low: 1 }, after: { soc_critical: 1 } },
      socEpisodesDisconnected: { main: { soc_low: 1, soc_critical: 1 }, batch1: { soc_critical: 1, soc_low: 1 }, after: { soc_critical: 1 } },
      telemetry: {
        main: { alternator_low: 0, alternator_high: 0, alternator_fault: 0, temperature_extreme: 0, sensor_fault: 6, parasitic_drain: 0 },
        batch1: { alternator_low: 0, alternator_high: 0, alternator_fault: 0, temperature_extreme: 0, sensor_fault: 6, parasitic_drain: 0 },
        after: { alternator_low: 0, alternator_high: 0, alternator_fault: 0, temperature_extreme: 0, sensor_fault: 6, parasitic_drain: 0 },
      },
    });
  });
});

describe('733a current-based live-frame alerts lie inside GROUND_TEST (a separate measurement setup for current)', () => {
  test('every alternator_low episode (batch-1 head, main, B4.4) and 4 of the 9 sensor_fault episodes are inside the window', () => {
    const gt = loadFixture(F733).annotations.find((a) => a.kind === 'GROUND_TEST')!;
    // The fixture's own annotation is plan D20's provisional [2026-10-18T02:50Z, 2026-10-20T05:00Z).
    expect([new Date(gt.from_s * 1000).toISOString().slice(0, 16), new Date(gt.to_s! * 1000).toISOString().slice(0, 16)])
      .toEqual(['2026-10-18T02:50', '2026-10-20T05:00']);
    const inside = ([s, e]: [number, number]) => s >= gt.from_s && e < gt.to_s!;
    for (const iv of [...COLS.map((c) => BEFORE.fixtures[F733][c].telemetry.intervals), AFTER[F733].telemetry.intervals]) {
      expect((iv.alternator_low ?? []).length).toBeGreaterThan(0);
      expect((iv.alternator_low ?? []).every(inside)).toBe(true);
      expect([(iv.sensor_fault ?? []).length, (iv.sensor_fault ?? []).filter(inside).length]).toEqual([9, 4]);
    }
  });
});

describe('733a health alerts, crank by crank (in-sample regression pins)', () => {
  test('batch-1 head and main raised NOTHING at #1-7: the first soh alert is #8 (settles the B3.3 round-1 record)', () => {
    for (const col of COLS) {
      const b = BEFORE.fixtures[F733][col].soh;
      // #5-7 had a 'watch' point band at confidence 0.25-0.34, under the 0.4 gate; #8 reached 0.42.
      expect(b.filter((s) => s.seq <= 7).flatMap((s) => s.cands)).toEqual([]);
      expect(seqsWith(b, 'cands', 'soh_watch')[0]).toBe(8);
    }
    expect(AFTER[F733].soh.filter((s) => s.seq <= 7).flatMap((s) => s.cands)).toEqual([]);
  });

  test('batch-1 head: watch from #8, replace at #54-55, #60, #73-95, and BOTH open from #54 (the defect SOH-10 removes)', () => {
    const b = BEFORE.fixtures[F733].batch1_349b78c.soh;
    expect(seqsWith(b, 'cands', 'soh_replace')).toEqual([54, 55, 60, ...range(73, 95)]);
    expect(seqsWith(b, 'cands', 'soh_watch')).toEqual([...range(8, 53), ...range(56, 59), ...range(61, 72)]);
    expect(b.filter((s) => s.open.includes('soh_watch') && s.open.includes('soh_replace')).map((s) => s.seq)).toEqual(range(54, 95));
    expect(BEFORE.fixtures[F733].main_5fb267f.soh).toEqual(b);
  });

  test('B4.4: watch #8-23, replace from the first threshold update (#24) and never cleared, 0 updates with both open', () => {
    const a = AFTER[F733].soh;
    expect(seqsWith(a, 'cands', 'soh_replace')).toEqual([...range(24, 26), ...range(40, 95)]);
    // #27-28 (no rested band) and #29-39 (threshold on 3-7 rested starts, confidence under 0.4): only
    // today's rule (legacy) raises, and it raises soh_watch - swallowed by the held soh_replace (E4 item 2).
    expect(seqsWith(a, 'cands', 'soh_watch')).toEqual([...range(8, 23), ...range(27, 39)]);
    expect(seqsWith(a, 'open', 'soh_watch')).toEqual(range(8, 23));
    expect(seqsWith(a, 'open', 'soh_replace')).toEqual(range(24, 95));
    expect(a.filter((s) => s.open.includes('soh_watch') && s.open.includes('soh_replace'))).toEqual([]);
    const firstThreshold = a.find((s) => s.band === 'threshold' && s.confidence >= 0.4)!;
    expect(firstThreshold.seq).toBe(24);
    expect(firstThreshold.cands).toEqual(['soh_replace:critical']);
    // #18 (inside the 0.28/0.29 firmware-change window, no band): today's soh_watch (E4 item 3).
    expect(a.find((s) => s.seq === 18)!.cands).toEqual(['soh_watch:warn']);
  });

  test('the ranges in the bodies are SohResult\'s precision interval rounded OUTWARD (never narrower); no body prints a months figure', () => {
    // Review round 1: rounded to nearest, #24's 64.6-66.1 % printed as 65-66 %, narrower than the interval.
    const edge = (x: number, dir: 'down' | 'up') => {
      const n = x * 100;
      return Math.abs(n - Math.round(n)) < 1e-9 ? Math.round(n) : dir === 'down' ? Math.floor(n) : Math.ceil(n);
    };
    let checked = 0;
    for (const s of AFTER[F733].soh) {
      for (const body of s.bodies) {
        expect(body).not.toMatch(/month/i);
        // E8/L-0119: a figure withheld for width alone raises from its own precision band but, per D16,
        // never prints a number from it (sohReplaceCeiling/sohWatchCeiling) - no range to check here. Nor
        // does the legacy path (sohReplaceLegacy/sohWatchLegacy), which can fire beside a known, confident
        // band that isn't what actually raised this candidate. Only the qualified path (healthWithRange,
        // "Health ...") ever prints a range, so gate on its exact prefix rather than on band/confidence.
        const isRanged = body.startsWith('Health ');
        if (!isRanged) expect(body).not.toMatch(/\(range /);
        if (isRanged && s.band !== 'unknown' && s.confidence >= 0.4 && s.precisionLo != null && s.precisionHi != null) {
          const lo = edge(s.precisionLo, 'down');
          const hi = edge(s.precisionHi, 'up');
          expect(body).toContain(`(range ${lo}-${hi} %)`);
          expect(lo / 100).toBeLessThanOrEqual(s.precisionLo + 1e-9);
          expect(hi / 100).toBeGreaterThanOrEqual(s.precisionHi - 1e-9);
          checked++;
        }
      }
    }
    // RE-PINNED by E8/L-0119 (2026-11-04): the linear formula's wider combined uncertainty (health_pct's
    // LINEAR_FALLBACK sum, OPEN_WORK.md E8) puts EVERY one of 733a's rated-basis figures over the Rough
    // bar - none is ever shown with a number any more (checked stays 0; this was already true the moment
    // firmware PR #42 / app PR #77's formula landed, independent of this decision). The outward-rounding
    // logic itself (healthWithRange / edgePct) is unit-tested on synthetic fixtures instead:
    // __tests__/alertsQualified.test.ts ('SOH-10: soh alert bodies follow the qualified figure', 'B5.3
    // review round 2: a Rough point is never printed outside its own range').
    expect(checked).toBe(0);
    const s24 = AFTER[F733].soh.find((s) => s.seq === 24)!;
    // RE-PINNED by E8/L-0119: #24's band is 'threshold' (straddles the replace line) but its full combined
    // range is now withheld for width, so it raises from the band alone (sohReplaceCeiling), never a number.
    expect(s24.bodies[0]).toBe('The health figure is too uncertain to show a number: the range this figure would have been judged on straddles the replacement line. No measured figure with a range is published for it.');
  });

  test('C2: sixty days after the last crank with no admitted crank, soh_replace stays open (and batch-1 still raised)', () => {
    const fx = loadFixture(F733);
    const pts = replaySohAtEachCrank(fx);
    const last = pts[pts.length - 1];
    const later = last.tS + 60 * 86400;
    const marked = last.marked as GradedCrank[];
    const soh = computeSoh({
      cranks: [], legacyCranks: marked.slice(0, HEADLINE_CRANK_WINDOW), ratedCca: fx.header.battery.rated_cca,
      chemistry: fx.header.battery.chemistry, restedOcv: last.crankAnchors, now: later, ratedAh: fx.header.battery.rated_ah,
      deviceId: fx.header.device, legacyAssumedRatedCca: LEGACY_ASSUMED_RATED_CCA,
    });
    expect(soh.band).toBe('unknown');
    const ctx: AlertContext = { vehicleName: 'V', telemetry: null, socState: null, soh, recentCranks: [], installedAt: null, lastSeenAt: null, now: later };
    const plan = alertPassPlan(['soh_replace'], evaluateAlerts(ctx), ctx);
    expect([...plan.raise.map((c) => c.kind), ...plan.keepOpen]).toContain('soh_replace');
    // Batch-1 head's alert at #95 was soh_replace; its computeSoh had no window, so 60 days later it read the same.
    expect(BEFORE.fixtures[F733].batch1_349b78c.soh.at(-1)!.cands).toEqual(['soh_replace:critical']);
  });
});

describe('charge, crank, parked-draw and sensor alerts on the real fixtures (in-sample regression pins)', () => {
  test('733a: no soc alert in any hour, before or after (12-hour truths 87.5-100 %; lowest board SoC 78.3 %) - none changes', () => {
    for (const mode of ['connected', 'disconnected'] as const) {
      expect(AFTER[F733].soc[mode].filter((s) => s.cands.length)).toEqual([]);
      for (const col of COLS) expect(BEFORE.fixtures[F733][col].soc[mode].filter((s) => s.cands.length)).toEqual([]);
    }
  });

  test('7402 (the Falcon at 12.0-12.1 V): soc_critical is raised and held, before and after (C1 acceptance 1)', () => {
    for (const mode of ['connected', 'disconnected'] as const) {
      const a = AFTER[F7402].soc[mode];
      expect(a.some((s) => s.cands.includes('soc_critical:critical'))).toBe(true);
      // Every hour the band rule raises on its own is one today's rule left silent: pinned, all extra.
      const bandOnly = a.filter((s) => s.by.includes('band') && !s.by.includes('legacy'));
      const b = BEFORE.fixtures[F7402].batch1_349b78c.soc[mode];
      for (const s of bandOnly) expect(depth(b.find((x) => x.t === s.t)!.cands, 'soc')).toBeLessThanOrEqual(depth(s.cands, 'soc'));
      expect(bandOnly.length).toBe(mode === 'connected' ? 2 : 3);
    }
  });

  test('no_start / crank_weak: none on either fixture, before or after', () => {
    for (const name of [F733, F7402]) {
      expect(AFTER[name].crank.filter((s) => s.cands.length)).toEqual([]);
      for (const col of COLS) expect(BEFORE.fixtures[name][col].crank.filter((s) => s.cands.length)).toEqual([]);
    }
  });

  test('parasitic_drain: 0 alerts on the unzeroed 733a, from the live frames and from every open-park accumulator read', () => {
    expect(AFTER[F733].telemetry.episodes.parasitic_drain).toBe(0);
    const p = AFTER[F733].parked!;
    expect(p.length).toBeGreaterThan(0);
    expect(p.filter((s) => s.cands.length)).toEqual([]);
    // Unzeroed: never judged (inconclusive), or not a judgeable park at all.
    expect([...new Set(p.map((s) => s.kind))].every((k) => k !== 'assessed')).toBe(true);
  });

  // OPEN_WORK E45: re-worded deliberately - the BOARD's own temperature, not "air"; the replay context does not say
  // the board is on a car (ctx.onCar absent), so it takes the board-only wording. The open times are unchanged.
  test('temperature_extreme: the same open times, with the board-temperature wording', () => {
    const t = AFTER[F733].telemetry;
    expect(t.episodes.temperature_extreme).toBe(53);
    expect(t.bodies.temperature_extreme).toMatch(/^The monitor's board reads \d+ °C\. This is the board's own temperature - it can run several degrees warmer than the air around it - not the battery's\. Sustained heat shortens a battery's life\.$/);
  });

  test('temp_sensor_fault: raised every hour while 733a\'s TEMP_FROZEN annotation is open (the fixture\'s, from 2026-10-18 11:12:37Z), never before', () => {
    const fx = loadFixture(F733);
    const frozen = fx.annotations.filter((x) => x.kind === 'TEMP_FROZEN');
    expect(frozen.map((x) => [x.from_s, x.to_s])).toEqual([[1792321957, null]]);
    const t = AFTER[F733].temp!;
    const raised = t.filter((s) => s.cands.length);
    expect(raised.length).toBe(t.filter((s) => s.t >= 1792321957).length);
    expect(t.filter((s) => s.t < 1792321957 && s.cands.length)).toEqual([]);
    expect(t.filter((s) => s.t >= 1792321957).every((s) => s.cands.length === 1)).toBe(true);
    expect(raised[0].body).toBe('The monitor\'s temperature sensor has not produced a usable reading since 2026-10-18 11:12 UTC. Health and resting-charge figures that need temperature are paused.');
  });

  test('the before columns were produced by this module, as it stands (provenance)', () => {
    // An edit to test-support/alertReplay.ts must re-run it in the two archives and rewrite the fixture
    // (the procedure is in that file's header and in the fixture's _note).
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sha = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', 'test-support', 'alertReplay.ts'))).digest('hex');
    expect(BEFORE.script_sha256).toBe(sha);
    expect(Object.keys(BEFORE.fixtures).sort()).toEqual([F733, F7402].sort());
  });
});
