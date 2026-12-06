/**
 * The backtest replay applies temperature validity as the app does (plan B1.6, integration of B1.6 with
 * B1.2's test-support/backtest/replay.ts).
 *
 * B1.6 made SocStepInput.tempValid required. The replay's connected mode called stepSoc without it, so
 * under babel-jest (no type check) every step read tempValid as undefined: no OCV pull and no re-anchor,
 * ever - the connected replay never showed a measured figure at all. And its seed, last-rest and frozen-crank
 * mirrors still converted readings at temperatures the app now refuses. These tests hold the replay to the
 * app's rules: the live gate (liveTempGate), the picks' verdicts (fleetCharge confirmBest / tempValidAt)
 * and markFrozenTemps' annotation and parked branches.
 *
 * Every real-data number here is an IN-SAMPLE REGRESSION PIN on 733a (fixture
 * 441d644f733a_20260929_20261020, true clock), not accuracy evidence.
 *
 * Baseline mode (C21) on a checkout without B1.6 (main 5fb267f) skips the suite: these rules are B1.6's,
 * and there the replay mirrors main, which has none of them. Outside baseline mode a missing B1.6 entry
 * point throws while the suite is collected, so the gate fails (tempValidityEntries, adapters.need).
 */
import { baselineMode } from '../../test-support/backtest/adapters';
import { loadFixture } from '../../test-support/backtest/load';
import {
  replayAt, replayChargeHourly, replaySohAtEachCrank, replayTempGate, replayTempValidAt, tempValidityEntries,
  viewAnnotations, type ChargeHour,
} from '../../test-support/backtest/replay';

const F733 = '441d644f733a_20260929_20261020';
/** 10-18 11:00Z (true clock), the first replay hour after the sensor stopped. */
const FREEZE_HOUR = 1792321200;
/** The fixture's TEMP_INVALID lead-up start: the app's seed (board 1792320845) + the 261 s clock shift. */
const LEAD_UP_TRUE_S = 1792321106;

const suite = baselineMode() && tempValidityEntries() == null ? describe.skip : describe;

suite('replay temperature validity (B1.6 x B1.2)', () => {
  const fx = loadFixture(F733);
  const last = fx.samples[fx.samples.length - 1].epoch_s;

  it('the live gate: open before the freeze, closed from the lead-up to the last row (in-sample pin)', () => {
    const before = replayTempGate(replayAt(fx, FREEZE_HOUR - 3600), viewAnnotations(fx, FREEZE_HOUR - 3600));
    expect(before).toEqual({ valid: true, sinceS: null });
    for (let H = FREEZE_HOUR; H <= last; H += 3600) {
      const g = replayTempGate(replayAt(fx, H), viewAnnotations(fx, H));
      expect(g.valid).toBe(false);
      // Walked back from the open TEMP_FROZEN through the TEMP_INVALID lead-up it adjoins.
      expect(g.sinceS).toBe(LEAD_UP_TRUE_S);
    }
  });

  it('the log alone closes the gate too: no annotations, the open frozen run (in-sample pin)', () => {
    const H = FREEZE_HOUR + 48 * 3600;
    const g = replayTempGate(replayAt(fx, H), []);
    expect(g.valid).toBe(false);
    // liveTempGate reads only the last FROZEN_LOOK_S (24 h) of log, so its "since" is where the run enters
    // that window - the oldest row read - not the run's true start (the annotations walk names that).
    const newest = replayAt(fx, H).log.slice(-1)[0].epoch_s;
    expect(g.sinceS).toBeGreaterThanOrEqual(newest - 24 * 3600);
    expect(g.sinceS).toBeLessThan(newest - 24 * 3600 + 300);
    // And a working day before the freeze leaves it open.
    expect(replayTempGate(replayAt(fx, FREEZE_HOUR - 24 * 3600), []).valid).toBe(true);
  });

  it('an open annotation closes the gate from its start, newer than the newest row or with no log at all, as liveTempGate does (synthetic)', () => {
    const tS = last + 3600;
    const view = replayAt(fx, tS);
    const seed = viewAnnotations(fx, tS).find((a) => a.kind === 'TEMP_FROZEN')!;
    // Begun after the newest logged row but by tS: a phone at tS holds it, and liveTempGate counts an open
    // annotation without a from_s bound.
    const after = { ...seed, from_s: last + 60, to_s: null };
    expect(replayTempGate(view, [after])).toEqual({ valid: false, sinceS: last + 60 });
    expect(replayTempGate({ ...view, log: [] }, [after])).toEqual({ valid: false, sinceS: last + 60 });
    // A closed one still has to cover the newest row (no log here, so the frozen-run rule cannot close it).
    expect(replayTempGate({ ...view, log: [] }, [{ ...after, to_s: last + 120 }]).valid).toBe(true);
  });

  it('a stuck reading is refused per reading as tempValidAt refuses it, a pre-freeze one is not', () => {
    const view = replayAt(fx, last);
    const anns = viewAnnotations(fx, last);
    expect(replayTempValidAt(view, anns, fx.header.device, FREEZE_HOUR + 24 * 3600, 19.63)).toBe(false);
    expect(replayTempValidAt(view, [], fx.header.device, FREEZE_HOUR + 24 * 3600, 19.63)).toBe(false);
    // The seeds are on the board clock; the view moves them onto the true clock inside the shift window.
    const lead = anns.find((a) => a.kind === 'TEMP_INVALID' && a.from_s > 1792300000)!;
    expect([lead.from_s, lead.to_s]).toEqual([LEAD_UP_TRUE_S, 1792321695 + 261]);
    expect(replayTempValidAt(view, anns, fx.header.device, FREEZE_HOUR, null)).toBe(false);
    const pre = view.log.find((r) => r.epoch_s >= FREEZE_HOUR - 30 * 3600 && r.temp_c != null)!;
    expect(replayTempValidAt(view, anns, fx.header.device, pre.epoch_s, pre.temp_c)).toBe(true);
  });

  describe.each(['connected', 'disconnected'] as const)('replayChargeHourly %s', (mode) => {
    // In beforeAll, not at collection: a skipped suite (baseline mode on main) must not replay at all.
    let hours: ChargeHour[] = [];
    beforeAll(() => { hours = replayChargeHourly(fx, mode); });

    it('no percentage from a temperature nobody measured once the sensor stopped', () => {
      const frozen = hours.filter((h) => h.t >= FREEZE_HOUR);
      expect(frozen.length).toBeGreaterThan(50);
      for (const h of frozen) {
        // A voltage-tier or last-rest percentage would be a conversion at the stuck 19.63 C. A measured
        // figure may only be a count from an anchor set before the sensor stopped, capped at Rough by the gate.
        expect(h.figure.kind === 'voltage' || h.figure.kind === 'last-rest').toBe(false);
        if (h.figure.kind === 'measured') {
          expect(h.figure.label).toBe('Rough');
          expect(h.state!.secondsSinceAnchor).toBeGreaterThanOrEqual(h.t - LEAD_UP_TRUE_S);
        }
      }
    });

    it('whenever the live gate is closed, no voltage-tier figure and every count is capped at Rough', () => {
      // 733a's gate closes twice: the 10-18 03:00Z boot burst (BOOT_BURST seed) and the freeze.
      let closed = 0;
      for (const h of hours) {
        const g = replayTempGate(replayAt(fx, h.t), viewAnnotations(fx, h.t));
        if (g.valid) continue;
        closed++;
        expect(h.figure.kind).not.toBe('voltage');
        if (h.figure.kind === 'measured') expect(h.figure.label).toBe('Rough');
      }
      expect(closed).toBeGreaterThan(50);
      // The boot-burst hour. RE-PINNED (plan B3.2): before B3.2 the connected replay showed the live count from
      // before the burst, capped at Rough. The phone's SOC-7 count now holds that window's fault: the 10-18
      // 02:52Z +1,200 A rail rows and the GROUND_TEST annotation from 02:50Z (plan 4.2 'charge' purpose) are
      // refused, so the count is withheld as faulted until its next 12-hour re-anchor ("the faulted interval
      // is withheld 100 %"), and the voltage tier is refused at the closed gate: no number, saying why.
      // RE-PINNED (OPEN_WORK E40, Chris 2026-11-11: "It should always be showing the latest SOC"). This asserted the D6
      // label 'not computed (temperature not measured)'. The voltage tier is still refused at the closed gate and the
      // count still withheld; but the last settled rest, read 4 h earlier at a measured temperature before the burst,
      // has a number whose range is wider than the Rough bar, and E40 shows it with that range (E12's rule), its tier
      // still Withheld and pct still null, so nothing reads it as a figure.
      const burst = hours.find((h) => h.t === 1792292400)!;
      expect(burst.figure.pct).toBeNull();
      expect(burst.figure.kind).toBe('none');
      expect(burst.figure.label).toBe('last rest, 4 h ago · has been driven since');
      expect(burst.figure.q!.tier).toBe('withheld');
      expect(burst.figure.q!.reason).toBe('the range is wider than the Rough bar');
      expect(burst.figure.q!.wideRangeFigure).toBeTruthy();
      if (mode === 'connected') {
        expect(burst.state!.count!.anchored).toBe(true);
        expect(burst.state!.count!.refusedS).toBeGreaterThan(0);
      }
    });

    it('a working sensor still anchors and quotes (control; in-sample pin)', () => {
      const pre = hours.filter((h) => h.t < FREEZE_HOUR - 24 * 3600);
      // RE-PINNED (plan B3.2). Before B3.2: connected 307 / disconnected 328 'measured' hours, from the legacy
      // integrator's 30-minute pull and seeds from any settled reading. The figure is now the SOC-7 count
      // (anchored only at 12 h of quiet or a 12-hour seed) and qualified tiers that are withheld when their
      // band passes the Rough bar. Observed on 442 pre-freeze hours: a number quoted in 284 (both modes);
      // the count anchored in 330 connected / 139 disconnected; a 'measured' count shown in 80 / 139.
      // RE-DERIVED after the B3.2 review: the app now passes chargeFigure the engine stop (fleetCharge
      // chargeInputsFor -> socCharge.stopForReading) and the board count, and the replay passes the same
      // through the same functions (replay.ts chargeInputsAt), so these hours describe what the app runs.
      // Unchanged: 284 / 330 / 80 connected, 284 / 139 / 139 disconnected.
      expect(pre.filter((h) => h.figure.pct != null).length).toBeGreaterThan(250);
      expect(pre.filter((h) => h.state?.count?.anchored).length).toBeGreaterThan(100);
      expect(pre.filter((h) => h.figure.kind === 'measured' && h.state?.count?.anchored).length).toBeGreaterThan(50);
    });

    it('every voltage-tier figure quotes a known engine stop, never the unknown-stop bound (in-sample pin)', () => {
      // 733a's log always shows the stop (a 13.2 V row, a crank, a hole's end, or the 26 h log's start), so the
      // voltage tier is never "engine-off time unknown". Observed: 123 connected / 43 disconnected voltage-tier
      // hours, every one Rough, 82-100 % connected / 85-100 % disconnected (the review's scratch replay, with
      // the old newest-13.2 V-row stop rule: 124 / 44). No hour shows the board's count (no 0.34.0 reads).
      const volt = hours.filter((h) => h.figure.kind === 'voltage');
      expect(volt.length).toBeGreaterThan(mode === 'connected' ? 100 : 30);
      for (const h of volt) {
        // E52: under 12 h the label says the reading was corrected for settling; at 12 h or more it reads high as before.
        expect(h.figure.label).toMatch(/^estimate, (reads high|corrected for settling) · \d+(\.\d)?h after engine off/);
        expect(h.figure.q!.tier).toBe('rough');
      }
      expect(hours.filter((h) => h.figure.source === 'board').length).toBe(0);
    });
  });

  it('before the first hour\'s gate the live count is held: no re-anchor until a sync has judged the log (in-sample pin)', () => {
    // store.ts gateUnjudged: frames before the first refreshTempGate step with holdCorrection (counted, no
    // OCV pull, no re-anchor). The replay's first hour is that first sync, so every row before it - here
    // almost sixteen days of rests, 09-29 to 10-15 11:00Z - re-anchors nothing. Mutation-checked: with
    // replay.ts's holdCorrection forced false, the first assertion on `anchored` fails.
    const fromS = FREEZE_HOUR - 3 * 86400;
    const mid = replayChargeHourly(fx, 'connected', { fromS, toS: fromS + 6 * 86400 });
    expect(mid[0].t).toBe(fromS);
    expect(mid[0].state).not.toBeNull();
    expect(mid[0].state!.anchored).toBe(false);
    expect(mid[0].figure.kind).not.toBe('measured');
    // Control: the whole-fixture replay was anchored at that same hour, so the rows before it do carry
    // rests that re-anchor once the gate is judged (a replay that dropped holdCorrection anchors here).
    const whole = replayChargeHourly(fx, 'connected', { toS: fromS });
    const same = whole[whole.length - 1];
    expect(same.t).toBe(fromS);
    expect(same.state!.anchored).toBe(true);
    // And once judged, the mid-fixture replay anchors on its own at a later rest.
    expect(mid.some((h) => h.state?.anchored)).toBe(true);
  });

  it('started inside a long quiet rest at a working sensor, nothing re-anchors before the first hour\'s gate (B3.2; in-sample pin)', () => {
    // The B1.6 review's note: holdCorrection was not mutation-caught on a rest the phone could already
    // re-anchor on. Here the first replay hour H0 falls deep inside a quiet run the whole-fixture replay had
    // already re-anchored on (the phone's own quiet clock past 13 h, and still quiet an hour later): every row
    // before H0 is quiet for more than 12 h, so ONLY the hold (store.ts gateUnjudged) stops a re-anchor of
    // the legacy fields and of the SOC-7 count. Once H0's gate is judged, the next quiet row re-anchors the
    // count. Mutation-checked: with replay.ts's holdCorrection forced false, the assertions at H0 fail.
    const whole = replayChargeHourly(fx, 'connected', { toS: FREEZE_HOUR - 2 * 86400 });
    const i = whole.findIndex((h, k) => {
      const c = h.state?.count;
      const n = whole[k + 1]?.state?.count;
      return c?.anchorKind === 'rested12h' && (c.anchorParkedS ?? 0) >= 13 * 3600
        && n?.anchorKind === 'rested12h' && (n.anchorParkedS ?? 0) >= (c.anchorParkedS ?? 0) + 3000;
    });
    expect(i).toBeGreaterThan(0);
    const H0 = whole[i].t;
    const hrs = replayChargeHourly(fx, 'connected', { fromS: H0, toS: H0 + 3600 });
    expect(hrs[0].t).toBe(H0);
    expect(hrs[0].state!.anchored).toBe(false);
    expect(hrs[0].state!.count?.anchored ?? false).toBe(false);
    // The quiet clock kept running through the hold: the count re-anchors on the first judged quiet row.
    expect(hrs[0].state!.count!.quietS).toBeGreaterThanOrEqual(12 * 3600);
    const c1 = hrs[1].state!.count!;
    expect(c1.anchored).toBe(true);
    expect(c1.anchorKind).toBe('rested12h');
    expect(c1.anchorEpochS!).toBeGreaterThan(H0);
    expect(c1.anchorParkedS!).toBeGreaterThanOrEqual(12 * 3600);
  });

  it('the health replay marks the cranks markFrozenTemps marks: #85-95, inside the seeded TEMP_FROZEN (in-sample pin)', () => {
    const pts = replaySohAtEachCrank(fx);
    const at = (seq: number) => pts.find((p) => p.seq === seq)!;
    // #79-84 sit in the 10-18 boot burst (BOOT_BURST seed; not one of TEMP_FAULT_KINDS), so they stay.
    expect(at(84).frozenMarked).toBe(0);
    expect(at(85).frozenMarked).toBe(1);
    expect(at(95).frozenMarked).toBe(11);
  });

  it('with no annotations the log decides, parked rule included: #85 is refused on arrival (in-sample pin)', () => {
    // Another device id, so no seed applies. The engine rule alone first refuses #85 a crank later, once
    // its run has 10 min of engine; the parked rule (>= 3 h at one value) refuses it when it arrives, as
    // judge() now does in the app.
    const pts = replaySohAtEachCrank({ ...fx, header: { ...fx.header, device: 'no-seeds-for-this-id' } });
    const at = (seq: number) => pts.find((p) => p.seq === seq)!;
    expect(at(84).frozenMarked).toBe(0);
    expect(at(85).frozenMarked).toBe(1);
    expect(at(95).frozenMarked).toBe(11);
  });

  it('the seeded annotation alone marks them when the log shows no run (perturbation, not field evidence)', () => {
    // From the freeze on, the logged temperature toggles 0.25 C row to row, so no frozen run forms at any
    // value; only the TEMP_FROZEN seed (and its continuation) can mark the cranks.
    const samples = fx.samples.map((r, k) => (r.epoch_s >= 1792321696 && r.temp_raw != null
      ? { ...r, temp_raw: r.temp_raw + (k % 2 ? 0.25 : 0) } : r));
    const pts = replaySohAtEachCrank({ ...fx, samples });
    expect(pts.find((p) => p.seq === 95)!.frozenMarked).toBe(11);
    const none = replaySohAtEachCrank({ ...fx, samples, header: { ...fx.header, device: 'no-seeds-for-this-id' } });
    expect(none.find((p) => p.seq === 95)!.frozenMarked).toBe(0);
  });
});
