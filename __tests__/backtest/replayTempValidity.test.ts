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
 */
import { loadFixture } from '../../test-support/backtest/load';
import {
  replayAt, replayChargeHourly, replaySohAtEachCrank, replayTempGate, replayTempValidAt, viewAnnotations,
} from '../../test-support/backtest/replay';

const F733 = '441d644f733a_20260929_20261020';
/** 10-18 11:00Z (true clock), the first replay hour after the sensor stopped. */
const FREEZE_HOUR = 1792321200;
/** The fixture's TEMP_INVALID lead-up start: the app's seed (board 1792320845) + the 261 s clock shift. */
const LEAD_UP_TRUE_S = 1792321106;

describe('replay temperature validity (B1.6 x B1.2)', () => {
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
    const hours = replayChargeHourly(fx, mode);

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
      // The boot-burst hour: a live count from before it, shown, but capped (store.ts withTempValidity).
      const burst = hours.find((h) => h.t === 1792292400)!;
      if (mode === 'connected') expect([burst.figure.kind, burst.figure.label]).toEqual(['measured', 'Rough']);
    });

    it('a working sensor still anchors and quotes (control; in-sample pin)', () => {
      const pre = hours.filter((h) => h.t < FREEZE_HOUR - 24 * 3600);
      // Observed: connected 307 measured hours, disconnected 328 over the whole fixture, all before the freeze.
      expect(pre.filter((h) => h.figure.kind === 'measured' && h.state?.anchored).length).toBeGreaterThan(200);
    });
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
