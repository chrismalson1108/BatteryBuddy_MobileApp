/**
 * Alerts are the only part of this app that tells someone to go do something,
 * so a wrong one costs them a morning or a garage visit. These cover the cases
 * where the app would otherwise be confidently wrong rather than silent.
 */

import { DatabaseSync } from 'node:sqlite';
import type { Telemetry } from '../src/device/contract';
import { MIGRATIONS } from '../src/db/schema';
import { SQL_LIST_OPEN } from '../src/db/alertSql';
import {
  evaluateAlerts, kindsToKeepOpen, updateFirstSeen, sustainObservations,
  SUSTAIN_ALTERNATOR_LOW_S, SUSTAIN_ALTERNATOR_FAULT_S, ALTERNATOR_LOW_NOT_CHARGING_A, alternatorLowFloorV, type AlertContext,
} from '../src/domain/alerts';
import type { SocState } from '../src/domain/estimation';
import {
  MIN_QUIESCENT_S, PARASITIC_CONCERN_A, PARASITIC_ELEVATED_A,
} from '../src/domain/parasitic';

const AT_REST = 0x02;

const telem = (amps: number, over: Partial<Telemetry> = {}): Telemetry => ({
  uptimeMs: 0, volts: 12.4, amps, tempC: 25, soc: null, soh: null,
  netAh: 0, crankCount: 0, flags: AT_REST, receivedAt: 0, ...over,
});

const rested = (): SocState => ({
  soc: 0.9, confidence: 0.9, restedSeconds: 6 * 3600, secondsSinceAnchor: 0, driftAh: 0,
  anchored: true,
});

const ctx = (
  t: Telemetry | null, socState: SocState | null = rested(), over: Partial<AlertContext> = {},
): AlertContext => ({
  vehicleName: 'Truck', telemetry: t, socState, soh: null,
  recentCranks: [], installedAt: null, lastSeenAt: null, ...over,
});

const kinds = (t: Telemetry | null, s?: SocState | null, over: Partial<AlertContext> = {}) =>
  evaluateAlerts(ctx(t, s === undefined ? rested() : s, over)).map((a) => a.kind);

describe('current-sensor plausibility', () => {
  /**
   * A shunt amp that loses its zero reads a fixed offset forever and the
   * coulomb integrator accumulates it. Measured before this existed: a stuck
   * +50 A drove the charge estimate to 100 % and pinned it there, with no alert
   * of any kind — the app reported a full battery while measuring nothing.
   */
  it('flags a charging current with the engine off, which cannot happen', () => {
    expect(kinds(telem(50))).toContain('sensor_fault');
  });

  it('flags a parked car apparently drawing a starter-sized current', () => {
    expect(kinds(telem(-60))).toContain('sensor_fault');
  });

  it('does not blame the car for a broken sensor', () => {
    // Without suppression this also trips parasitic_drain, sending the owner to
    // hunt a draw that does not exist.
    expect(kinds(telem(-60))).not.toContain('parasitic_drain');
  });

  it('still reports a genuine parasitic drain', () => {
    // RE-PINNED 2026-10-01 (W2-085): zeroed: true added. A drain alert now
    // requires a board whose current channel has been zeroed - the ±200 mA
    // unzeroed offset is larger than every parasitic threshold - so this case
    // is only "genuine" on a zeroed board. The unzeroed case is pinned below.
    // E45: and a park quiet for 30 min by this connection's evidence (parkQuietS), not the legacy rest clock.
    const k = kinds(telem(-0.6), undefined, { zeroed: true, parkQuietS: 3600 });
    expect(k).toContain('parasitic_drain');
    expect(k).not.toContain('sensor_fault');
  });

  it('leaves a normal key-off current alone', () => {
    expect(kinds(telem(-0.02))).toEqual([]);
  });

  it('does not fire while the engine is running, when charging is expected', () => {
    expect(kinds(telem(50, { flags: 0x01, volts: 14.2 }))).not.toContain('sensor_fault');
  });
});

/**
 * ⚠️ SNOOZE WROTE A COLUMN NOTHING READ. listAlerts filtered on
 * acknowledged_at only, so tapping "3 days" left the row exactly where it was —
 * and the only reasonable conclusion a user draws from that is that the button
 * is broken. Acknowledge and snooze are different intents and the list has to
 * honour both.
 */
describe('the alert list predicate', () => {
  const nowS = 1_800_000_000;
  const rows = [
    { id: 'a', acknowledged_at: null, snoozed_until: null },
    { id: 'b', acknowledged_at: nowS, snoozed_until: null },
    { id: 'c', acknowledged_at: null, snoozed_until: nowS + 3 * 86400 },
    { id: 'd', acknowledged_at: null, snoozed_until: nowS - 86400 },
  ];
  // ⚠️ THE REAL QUERY, AGAINST A REAL SQLITE. This used to restate the
  // predicate as a lambda and test the lambda, so inverting the snooze test in
  // SQL_LIST_OPEN (`snoozed_until > ?` - the original 49-alert inversion) left
  // every case here green. Mutation checked 2026-10-01: with that inversion,
  // the 'snoozed into the future' and 'expired snooze' cases fail.
  const listed = (() => {
    const db = new DatabaseSync(':memory:');
    for (const m of MIGRATIONS) db.exec(m);
    db.prepare('INSERT INTO vehicles (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('v', 'v', nowS, nowS);
    for (const r of rows) {
      db.prepare(
        'INSERT INTO alerts (id,vehicle_id,device_id,kind,severity,title,body,created_at,acknowledged_at,snoozed_until) VALUES (?,?,?,?,?,?,?,?,?,?)',
      ).run(r.id, 'v', 'dev', `k-${r.id}`, 'warn', 't', 'b', nowS - 60, r.acknowledged_at, r.snoozed_until);
    }
    return new Set((db.prepare(SQL_LIST_OPEN).all(nowS) as { id: string }[]).map((x) => x.id));
  })();
  const visible = (r: typeof rows[number]) => listed.has(r.id);

  it('hides an acknowledged alert', () => expect(visible(rows[1])).toBe(false));
  it('hides one snoozed into the future', () => expect(visible(rows[2])).toBe(false));
  it('shows one whose snooze has expired', () => expect(visible(rows[3])).toBe(true));
  it('shows an ordinary open alert', () => expect(visible(rows[0])).toBe(true));
});

/**
 * ⚠️ AN UNZEROED BOARD MAY NOT ACCUSE THE CAR, AND NEITHER MAY A CAR THAT HAS
 * ONLY JUST BEEN PARKED. The alert used to fire from one instantaneous reading
 * after 15 minutes of rest with no calibration gate at all, while the parked-
 * draw card (parasitic.ts) said "uncalibrated" for the same board and
 * "settling" for anything under 30 minutes. An unzeroed +200 mA offset on a
 * healthy car would have produced a critical "something is draining the
 * battery... flattens in days". One threshold table, one rest gate, one
 * calibration gate now.
 */
describe('parasitic_drain is gated on a zeroed board and 30 minutes of rest', () => {
  // ⚠️ E45: THE 30 MINUTES ARE THIS PARK'S (AlertContext.parkQuietS: the board's park clock from this connection,
  // or this phone's watched quiet). They were socState.restedSeconds, which carried a seed's 12 h rest into a park
  // five minutes old (the Corolla, 2026-11-17 00:25:26Z, a false critical open ~45 h). The legacy clock now says
  // nothing either way: it is held at 6 h here.
  const drain = (zeroed: boolean | null | undefined, restS: number | null, amps = -0.2) =>
    evaluateAlerts(ctx(telem(amps), rested(), { zeroed, parkQuietS: restS }))
      .filter((a) => a.kind === 'parasitic_drain');

  it('E45: the legacy rest clock alone never settles a park', () => {
    const legacy = (s: number): SocState => ({ ...rested(), restedSeconds: s });
    for (const q of [undefined, null, 235]) {
      expect(evaluateAlerts(ctx(telem(-0.2), legacy(43200), { zeroed: true, parkQuietS: q }))
        .filter((a) => a.kind === 'parasitic_drain')).toEqual([]);
    }
    // ... and a short legacy clock does not hold back a park the board says is settled.
    expect(evaluateAlerts(ctx(telem(-0.2), legacy(0), { zeroed: true, parkQuietS: 1800 }))
      .filter((a) => a.kind === 'parasitic_drain').map((a) => a.severity)).toEqual(['critical']);
  });

  it('an unzeroed board says nothing, however long it has rested', () => {
    // Before: critical. 200 mA IS the channel's worst-case offset.
    expect(drain(false, 2 * 3600)).toEqual([]);
    expect(drain(null, 2 * 3600)).toEqual([]);
    expect(drain(undefined, 2 * 3600)).toEqual([]);
  });

  it('a zeroed board says nothing until the car has settled for 30 minutes', () => {
    // Before: critical at 20 min (the old gate was 15).
    expect(drain(true, 20 * 60)).toEqual([]);
    expect(drain(true, MIN_QUIESCENT_S - 1)).toEqual([]);
  });

  it('a zeroed, settled board with 200 mA raises a critical', () => {
    const a = drain(true, 40 * 60);
    expect(a).toHaveLength(1);
    expect(a[0].severity).toBe('critical');
  });

  it('uses the one threshold table in parasitic.ts', () => {
    const sev = (amps: number) => drain(true, 3600, amps).map((a) => a.severity);
    expect(sev(-(PARASITIC_ELEVATED_A + 0.001))).toEqual(['critical']);
    expect(sev(-(PARASITIC_CONCERN_A + 0.001))).toEqual(['warn']);
    expect(sev(-(PARASITIC_CONCERN_A - 0.001))).toEqual([]);
  });
});

/**
 * ⚠️ THE HYSTERESIS THE HEADER PROMISED WAS DEAD CODE. shouldClear() had no
 * caller, so the only clear path was "no longer a candidate this pass", and an
 * alternator idling around 13.5 V with the fan and headlights on raised and
 * cleared alternator_low on every pass it crossed 13.6 V: five rows for
 * Lukesmobile at 13.52, 13.43, 13.55, 13.52 and 13.44 V. kindsToKeepOpen is
 * the clear path now: an open hysteresis alert stays open until its clear
 * point (13.75 V) or until it no longer applies (the engine stopped).
 */
describe('hysteresis: an open alert clears at its clear point, not its raise point', () => {
  const RUNNING = 0x01 | 0x04;         // ENGINE_RUNNING | CHARGING, as 0.22-0.27 send it
  const live = (volts: number | null, flags = RUNNING) => telem(10, { volts, flags });
  const keep = (t: Telemetry | null, open = ['alternator_low']) =>
    kindsToKeepOpen(open, [], ctx(t));

  it('13.62 V with the engine running keeps alternator_low open', () => {
    // Before: not a candidate at 13.62, so resolveMissingAlerts closed it.
    expect(keep(live(13.62))).toEqual(['alternator_low']);
  });

  it('13.80 V clears it (above 13.6 + 0.15)', () => {
    expect(keep(live(13.80))).toEqual([]);
  });

  it('engine-off telemetry clears it - the condition no longer applies', () => {
    // ⚠️ WITHOUT THIS, shouldClear alone would leave it open forever once the
    // car is parked at 12.7 V: it only clears above 13.75 V.
    expect(keep(live(12.76, AT_REST))).toEqual([]);
  });

  it('no telemetry, or no voltage, keeps it open - not seeing it is not evidence it went away', () => {
    expect(keep(null)).toEqual(['alternator_low']);
    expect(keep(live(null))).toEqual(['alternator_low']);
  });

  it('a parasitic_drain alert is not applicable with the engine running', () => {
    expect(kindsToKeepOpen(['parasitic_drain'], [], ctx(live(14.1)))).toEqual([]);
    // Parked, still drawing 200 mA: stays open.
    expect(kindsToKeepOpen(['parasitic_drain'], [], ctx(telem(-0.2)))).toEqual(['parasitic_drain']);
    // Parked, 30 mA (< 0.8 x 50 mA): clears.
    expect(kindsToKeepOpen(['parasitic_drain'], [], ctx(telem(-0.03)))).toEqual([]);
  });

  it('a kind that is still a candidate is not returned, and non-hysteresis kinds resolve as before', () => {
    const c = evaluateAlerts(ctx(live(13.62)));
    expect(kindsToKeepOpen(['alternator_low'], [{ kind: 'alternator_low', severity: 'warn', title: '', body: '' }], ctx(live(13.62)))).toEqual([]);
    expect(kindsToKeepOpen(['crank_weak', 'sensor_fault', 'no_start'], c, ctx(live(13.62)))).toEqual([]);
  });

  it('every documented hysteresis kind is held while its clear condition is unmet', () => {
    const soc = { ...rested(), soc: 0.55 };      // below the 0.62 clear point
    const hot = telem(-0.02, { tempC: 50 });     // below the 55 raise, above the 48 clear
    const c: AlertContext = {
      ...ctx(hot, soc),
      soh: { soh: 0.82, band: 'watch', confidence: 0.9 } as any,   // < 0.80 + 0.05
    };
    // Each kind on its own (or beside kinds of other families) is held.
    const shallow = ['soc_low', 'soh_watch', 'temperature_extreme'];
    expect(kindsToKeepOpen(shallow, [], c).sort()).toEqual([...shallow].sort());
    const deep = ['soc_critical', 'soh_replace', 'temperature_extreme'];
    expect(kindsToKeepOpen(deep, [], c).sort()).toEqual([...deep].sort());
    // B4.4 / SOH-10: with both depths of one condition open, the deeper one is
    // held and SUPERSEDES the shallower, which resolves (never both open).
    const all = ['soc_low', 'soc_critical', 'soh_watch', 'soh_replace', 'temperature_extreme'];
    expect(kindsToKeepOpen(all, [], c).sort()).toEqual([...deep].sort());
  });
});

/**
 * ⚠️ SUSTAIN.alternator WAS DECLARED AND NEVER READ. A single out-of-band frame
 * raised the alert. It now needs the condition seen continuously for 60 s.
 */
describe('alternator alerts need the condition sustained', () => {
  const NOW = 1_800_000_000;
  // R4 (2026-10-06): alternator_low needs SUSTAIN_ALTERNATOR_LOW_S (10 min),
  // not the shared 60 s, AND a mean current at or below
  // ALTERNATOR_LOW_NOT_CHARGING_A over that window - amps 0.1 satisfies it.
  const low = telem(0.1, { volts: 13.4, flags: 0x01 | 0x04 });

  it('is observed on the first pass but raises nothing', () => {
    expect(sustainObservations(ctx(low))).toEqual(['alternator_low']);
    const first = updateFirstSeen({}, sustainObservations(ctx(low)), NOW);
    expect(kinds(low, undefined, { now: NOW, firstSeen: first, altLowMeanAmps: 0.1 })).not.toContain('alternator_low');
    // And with no firstSeen at all (an unwired caller), never.
    expect(kinds(low, undefined, { now: NOW, altLowMeanAmps: 0.1 })).not.toContain('alternator_low');
  });

  it(`raises once it was first seen ${SUSTAIN_ALTERNATOR_LOW_S + 1} s earlier, with a qualifying mean current`, () => {
    expect(kinds(low, undefined, {
      now: NOW, firstSeen: { alternator_low: NOW - (SUSTAIN_ALTERNATOR_LOW_S + 1) }, altLowMeanAmps: 0.1,
    })).toContain('alternator_low');
    expect(kinds(low, undefined, {
      now: NOW, firstSeen: { alternator_low: NOW - (SUSTAIN_ALTERNATOR_LOW_S - 1) }, altLowMeanAmps: 0.1,
    })).not.toContain('alternator_low');
  });

  it('does NOT raise, however long sustained, once the mean current shows the battery gaining charge', () => {
    // Exactly the field case (R4): 13.3-13.5 V on a hot afternoon while still
    // taking +1.2 to +2.0 A - a temperature-compensated/smart charger, not a
    // weak alternator. B4.4: "shows" now means the WHOLE offset band is above
    // the 0.2 A line. On 733a's own calibration (unzeroed, in the offset fit)
    // at a measured 25 C the band is (37.5 uV) / 100 uOhm = 375 mA, so +1.5 A
    // shows charging.
    const firstSeen = { alternator_low: NOW - (SUSTAIN_ALTERNATOR_LOW_S + 1) };
    const cal733a = { offsetCal: { deviceId: '441d644f733a', zeroed: false }, tempValid: true };
    expect(kinds(low, undefined, { now: NOW, firstSeen, altLowMeanAmps: 1.5, ...cal733a })).not.toContain('alternator_low');
    expect(kinds(low, undefined, { now: NOW, firstSeen, altLowMeanAmps: ALTERNATOR_LOW_NOT_CHARGING_A }))
      .toContain('alternator_low');
  });

  it('B4.4: a mean current whose offset band straddles the 0.2 A line no longer suppresses it', () => {
    // Before B4.4 +0.21 A suppressed the alert on an unzeroed channel whose
    // offset alone is hundreds of mA. Now only 'above' suppresses; the alert
    // fires as often as before or more, never less.
    const firstSeen = { alternator_low: NOW - (SUSTAIN_ALTERNATOR_LOW_S + 1) };
    const cal733a = { offsetCal: { deviceId: '441d644f733a', zeroed: false }, tempValid: true };
    expect(kinds(low, undefined, { now: NOW, firstSeen, altLowMeanAmps: ALTERNATOR_LOW_NOT_CHARGING_A + 0.01, ...cal733a }))
      .toContain('alternator_low');
    expect(kinds(low, undefined, { now: NOW, firstSeen, altLowMeanAmps: 0.5, ...cal733a })).toContain('alternator_low');
    // A zeroed channel at its zero temperature: U = 5 uV / 100 uOhm = 50 mA.
    const zeroed = { offsetCal: { deviceId: '441d644f733a', zeroed: true, zeroTempC: 25 }, tempValid: true };
    expect(kinds(low, undefined, { now: NOW, firstSeen, altLowMeanAmps: 0.24, ...zeroed })).toContain('alternator_low');
    expect(kinds(low, undefined, { now: NOW, firstSeen, altLowMeanAmps: 0.26, ...zeroed })).not.toContain('alternator_low');
    // No calibration passed, or a temperature that is not a measurement: the
    // widest band, which suppresses least (+1.5 A is not enough).
    expect(kinds(low, undefined, { now: NOW, firstSeen, altLowMeanAmps: 1.5 })).toContain('alternator_low');
    // 733a at an unmeasured temperature: |dT| = 35 C, U = 79.5 uV / 100 uOhm =
    // 795 mA, so +0.9 A no longer shows charging; at a measured 25 C it does.
    expect(kinds(low, undefined, { now: NOW, firstSeen, altLowMeanAmps: 0.9, ...cal733a, tempValid: false })).toContain('alternator_low');
    expect(kinds(low, undefined, { now: NOW, firstSeen, altLowMeanAmps: 0.9, ...cal733a })).not.toContain('alternator_low');
  });

  it('an unknown mean current (nothing observed long enough yet) does not raise either', () => {
    const firstSeen = { alternator_low: NOW - (SUSTAIN_ALTERNATOR_LOW_S + 1) };
    expect(kinds(low, undefined, { now: NOW, firstSeen, altLowMeanAmps: null }))
      .not.toContain('alternator_low');
    expect(kinds(low, undefined, { now: NOW, firstSeen }))
      .not.toContain('alternator_low');
  });

  it('alternator_high is gated the same way, still at 60 s and with no current requirement', () => {
    const high = telem(10, { volts: 15.3, flags: 0x01 | 0x04 });
    expect(kinds(high, undefined, { now: NOW, firstSeen: {} })).not.toContain('alternator_high');
    expect(kinds(high, undefined, { now: NOW, firstSeen: { alternator_high: NOW - 60 } }))
      .toContain('alternator_high');
  });

  it('updateFirstSeen keeps the first time, and forgets a kind the moment it is not observed', () => {
    const a = updateFirstSeen({}, ['alternator_low'], 100);
    const b = updateFirstSeen(a, ['alternator_low'], 220);
    expect(b).toEqual({ alternator_low: 100 });
    const c = updateFirstSeen(b, [], 340);
    expect(c).toEqual({});
    expect(updateFirstSeen(c, ['alternator_low'], 460)).toEqual({ alternator_low: 460 });
    // Pure: the input is not mutated.
    expect(a).toEqual({ alternator_low: 100 });
  });
});

describe('R4: the 13.6 V floor is temperature-compensated above 25 C', () => {
  const NOW = 1_800_000_000;
  const SUSTAINED_SINCE = { alternator_low: NOW - (SUSTAIN_ALTERNATOR_LOW_S + 1) };

  it('alternatorLowFloorV: flat below/at 25 C, -18 mV/C above it, floored at 13.0 V', () => {
    expect(alternatorLowFloorV(25)).toBeCloseTo(13.6, 5);
    expect(alternatorLowFloorV(0)).toBeCloseTo(13.6, 5);          // not raised when cold
    expect(alternatorLowFloorV(null)).toBeCloseTo(13.6, 5);
    expect(alternatorLowFloorV(45)).toBeCloseTo(13.6 - 0.018 * 20, 5);   // 13.24
    expect(alternatorLowFloorV(200)).toBe(13.0);                  // never below the fault line
  });

  it('the exact field case: 13.38 V at 50 C, still gaining +1.5 A, must NOT raise', () => {
    // 10-05 15:42 ("Only 13.38 V"), board 41-54 C, battery averaging +1.2 to
    // +2.0 A over the window and finishing full.
    const hot = telem(1.5, { volts: 13.38, tempC: 50, flags: 0x01 | 0x04 });
    expect(alternatorLowFloorV(50)).toBeLessThan(13.38);
    expect(sustainObservations(ctx(hot))).toEqual([]);             // not even a candidate
    expect(kinds(hot, undefined, { now: NOW, firstSeen: SUSTAINED_SINCE, altLowMeanAmps: 1.5 }))
      .not.toContain('alternator_low');
  });

  it('the same 13.38 V at 25 C, not gaining charge, DOES raise - the floor only moves above 25 C', () => {
    const cool = telem(0.1, { volts: 13.38, tempC: 25, flags: 0x01 | 0x04 });
    expect(sustainObservations(ctx(cool))).toEqual(['alternator_low']);
    expect(kinds(cool, undefined, { now: NOW, firstSeen: SUSTAINED_SINCE, altLowMeanAmps: 0.1 }))
      .toContain('alternator_low');
  });

  it('shouldClear uses the same compensated floor, so a hot day does not need an uncompensated 13.75 V to clear', () => {
    const { shouldClear } = require('../src/domain/alerts');
    const hotClearing = ctx(telem(0.1, { volts: 13.45, tempC: 50, flags: 0x01 | 0x04 }));
    // 13.45 V is below the flat 13.75 V clear point but above the
    // compensated one (13.24 + 0.15 = 13.39) at 50 C.
    expect(shouldClear('alternator_low', hotClearing)).toBe(true);
  });

  it('B4.4 (round-2 review, M6): an open alternator_low does not clear on a mean above 0.4 A whose offset band is inconclusive', () => {
    const { shouldClear } = require('../src/domain/alerts');
    // 13.4 V at 25 C, engine running, stays under the voltage clear point, so only the current path can clear it.
    const low = telem(0.1, { volts: 13.4, flags: 0x01 | 0x04 });
    const firstSeen = { alternator_low: NOW - (SUSTAIN_ALTERNATOR_LOW_S + 1) };
    const cal733a = { offsetCal: { deviceId: '441d644f733a', zeroed: false }, tempValid: true };
    // 733a unzeroed at a measured 25 C: U = 375 mA, so +0.5 A is not wholly above the 0.4 A margin.
    expect(shouldClear('alternator_low', ctx(low, undefined, { now: NOW, firstSeen, altLowMeanAmps: 0.5, ...cal733a }))).toBe(false);
    // The same mean on a zeroed channel (U = 50 mA) is wholly above it, and clears; so does +1.5 A on 733a.
    const zeroed = { offsetCal: { deviceId: '441d644f733a', zeroed: true, zeroTempC: 25 }, tempValid: true };
    expect(shouldClear('alternator_low', ctx(low, undefined, { now: NOW, firstSeen, altLowMeanAmps: 0.5, ...zeroed }))).toBe(true);
    expect(shouldClear('alternator_low', ctx(low, undefined, { now: NOW, firstSeen, altLowMeanAmps: 1.5, ...cal733a }))).toBe(true);
  });
});

/**
 * ⚠️ ENGINE_RUNNING WITHOUT CHARGING IS A DEAD ALTERNATOR. On firmware 0.28 the
 * telemetry bits come from the car-state classifier: RunningNotCharging sets
 * ENGINE_RUNNING alone. Before that both bits were derived from voltage and
 * always set together, so this alert cannot fire on 0.22-0.27 - and on those
 * boards a dead alternator at 12.3 V read as AT_REST, which made a 35 A
 * ignition load look like a broken current sensor.
 */
// E45: five minutes (SUSTAIN_ALTERNATOR_FAULT_S), was 60 s - a key-on engine stop reads the same for as long as the
// key stays on (the Camry, 2026-11-09 ~00:55Z, a false critical). Pinned deliberately at the new sustain.
describe('alternator_fault: running, not charging, below 13.0 V for SUSTAIN_ALTERNATOR_FAULT_S (5 min)', () => {
  const NOW = 1_800_000_000;
  const dead = telem(-35, { volts: 12.3, flags: 0x01 });          // ENGINE_RUNNING only
  const at = (t: Telemetry, firstSeen: AlertContext['firstSeen'], over: Partial<AlertContext> = {}) =>
    evaluateAlerts(ctx(t, rested(), { now: NOW, firstSeen, ...over }));

  it('raises a critical alternator_fault, and NOT sensor_fault', () => {
    expect(SUSTAIN_ALTERNATOR_FAULT_S).toBe(300);
    // E45 review S3: critical only with the car seen moving in the window (the warn without it: e45Alerts.test.ts).
    const out = at(dead, { alternator_fault: NOW - 301, alternator_low: NOW - 301 }, { movingDuringFault: true });
    const k = out.map((a) => a.kind);
    expect(k).toContain('alternator_fault');
    expect(out.find((a) => a.kind === 'alternator_fault')!.severity).toBe('critical');
    expect(k).not.toContain('sensor_fault');
    // The fault says it more precisely than "undercharging"; one alert, not two.
    expect(k).not.toContain('alternator_low');
  });

  it('is observed at once but needs 5 min (60 s and the firmware\'s 120 s hold are not enough)', () => {
    expect(sustainObservations(ctx(dead))).toContain('alternator_fault');
    expect(at(dead, {}).map((a) => a.kind)).not.toContain('alternator_fault');
    for (const held of [59, 61, 120, 180, 299]) {
      expect(at(dead, { alternator_fault: NOW - held }).map((a) => a.kind)).not.toContain('alternator_fault');
    }
    expect(at(dead, { alternator_fault: NOW - 300 }).map((a) => a.kind)).toContain('alternator_fault');
  });

  it('is unreachable on 0.22-0.27, where CHARGING always accompanies ENGINE_RUNNING', () => {
    const old = telem(-35, { volts: 12.3, flags: 0x01 | 0x04 });
    expect(sustainObservations(ctx(old))).not.toContain('alternator_fault');
    expect(at(old, { alternator_fault: NOW - 600 }).map((a) => a.kind)).not.toContain('alternator_fault');
  });

  it('needs the voltage below 13.0 V', () => {
    const t = telem(-5, { volts: 13.0, flags: 0x01 });
    expect(sustainObservations(ctx(t))).not.toContain('alternator_fault');
  });

  it('clears when charging resumes or the engine stops, not on a missing reading', () => {
    expect(kindsToKeepOpen(['alternator_fault'], [], ctx(telem(10, { volts: 14.1, flags: 0x01 | 0x04 })))).toEqual([]);
    expect(kindsToKeepOpen(['alternator_fault'], [], ctx(telem(-0.02, { volts: 12.6, flags: 0x02 })))).toEqual([]);
    expect(kindsToKeepOpen(['alternator_fault'], [], ctx(null))).toEqual(['alternator_fault']);
    // Still running on the battery at 13.05 V: not cleared.
    expect(kindsToKeepOpen(['alternator_fault'], [], ctx(telem(-30, { volts: 13.05, flags: 0x01 }))))
      .toEqual(['alternator_fault']);
  });
});

describe('sensor_fault names the dead-alternator misfire on boards that cannot tell', () => {
  // 0.25.0 sees a running engine on a dead alternator at 12.3 V as AT_REST.
  const misread = telem(-35, { volts: 12.3, flags: AT_REST });
  const body = (firmware?: string | null) =>
    evaluateAlerts(ctx(misread, rested(), { firmware }))
      .find((a) => a.kind === 'sensor_fault')!.body;

  it('says so before 0.28, and when the firmware is unknown', () => {
    expect(body('0.25.0')).toMatch(/failed alternator/);
    expect(body(null)).toMatch(/failed alternator/);
    expect(body(undefined)).toMatch(/failed alternator/);
  });

  it('does not on 0.28, where AT_REST is never set with the engine running', () => {
    expect(body('0.28.0')).not.toMatch(/alternator/);
  });
});


test('R4 recovery: sustained positive current clears low-voltage warning', () => {
  const c = ctx(telem(1.5, { volts: 13.3, flags: 1, tempC: 25 }), null,
    { now: 2000, firstSeen: { alternator_low: 1000 }, altLowMeanAmps: 1.5 });
  expect(kindsToKeepOpen(['alternator_low'], evaluateAlerts(c), c)).toEqual([]);
  for (const over of [{ firstSeen: {} }, { altLowMeanAmps: null }, { altLowMeanAmps: Infinity }]) {
    const partial = { ...c, ...over };
    expect(kindsToKeepOpen(['alternator_low'], evaluateAlerts(partial), partial)).toEqual(['alternator_low']);
  }
});

/**
 * Round-2 review of build 58: the 10-18 rail fault on 733a (#79-84: current
 * pinned at +1200 A INTO the battery, flagged NO_START) passes the |i| >= 50 A
 * admission, and raised a critical "failed to start" about a monitor fault
 * every screen calls "Not a start". The real #84 row.
 */
describe('a record with current into the battery is not a failed start', () => {
  const c84 = {
    seq: 84, uptimeMs: 0, epochS: 1792292024, vRest: 12.656697, vMin: 11.803, iPeak: -0.45476, iAtVmin: 1200,
    durationMs: 900, rInt: 0.000711, ccaEst: 0, tempC: 53.69, sampleCount: 4000, flags: 95, bucketMs: 0.256,
    prePoints: 0, vMax: 12.66, iMax: 1200, tVminMs: 0, tIpeakMs: 0, tRecoverMs: null, tCatchMs: null,
  } as any;
  test('no no_start alert for the real #84', () => {
    expect(kinds(null, rested(), { recentCranks: [c84] })).not.toContain('no_start');
  });
  test('control: a real failed start (current out of the battery) still raises it', () => {
    const failed = { ...c84, vMin: 9.1, iPeak: -640, iAtVmin: -640, flags: 0x14 };
    expect(kinds(null, rested(), { recentCranks: [failed] })).toContain('no_start');
  });
});
