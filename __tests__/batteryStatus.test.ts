/**
 * E46 spec A.7 / B.5: "Is my battery OK?" - batteryStatus, its rules R1-R17 in order, every boundary, the ten fixture
 * cases on real rows, and the honesty properties over 2,000 random inputs.
 *
 * ⚠️ GREEN NEEDS EVERYTHING ELSE TO HAVE FAILED. The property test is the guard that matters: no provisional, withheld,
 * wide or Unknown health is ever 'good', and 'good' needs a Good label, no open warn or critical alert, fresh data, a
 * health figure re-measured within 14 days and a monitor that can see a battery.
 *
 * Real rows (read-only, never written back anywhere):
 *  - fixtures/e46Status_2026-12-02.json.gz: every row of the vehicle, battery, device, crank, sample, OCV, estimator,
 *    calibration, annotation and sync tables of the 2026-12-02 real-data QA seed (battery-buddy-expo-shots/seed,
 *    JS 81 schema), inserted as the phone stored them; the real refreshFleet builds the summaries;
 *  - the committed bbfx fixtures 441d644f733a (Lukesmobile, Sep-Oct) and 441d644f7402 (a bench monitor), through
 *    test-utils/fixtureDb.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';

import {
  batteryStatus, openAttention, STATUS_FRESH_S, STATUS_REPLACE_PCT, STATUS_WATCH_PCT,
  type BatteryStatus, type BatteryStatusInput, type StatusAlert, type StatusHealthLabel,
} from '../src/domain/batteryStatus';
import { SOC_GOOD_FROM_PCT, SOC_LOW_PCT } from '../src/domain/alerts';
import { MIN_CRANKS_FOR_A_BAND, SOH_REPLACE_BELOW, SOH_WATCH_BELOW } from '../src/domain/sohEstimation';
import { HEALTH_STALE_AFTER_S } from '../src/domain/vehicleView';
import { fmtAgo, fmtWhen } from '../src/ui/format';
import type { HealthLabel } from '../src/ui/theme';
import { fixtureClockS, seedFixture } from '../test-utils/fixtureDb';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';

jest.setTimeout(120_000);

/* ------------------------------------------------------------------ compile-time: the two unions are one */

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const labelsAgree: Same<StatusHealthLabel, HealthLabel> = true;
const toStatus = (l: HealthLabel): StatusHealthLabel => l;
const toTheme = (l: StatusHealthLabel): HealthLabel => l;

const LABELS: readonly StatusHealthLabel[] = ['Good', 'At watch line', 'Watch', 'At replace line', 'Watch or replace - undetermined', 'Replace', 'Unknown'];
const FORBIDDEN = /\bwill\b|watch line|replace line|threshold/i;

/* ------------------------------------------------------------------ a base input: Good, fresh, well charged */

const NOW = 1796234983; // 2026-12-02 18:09:43Z, when the QA seed was pulled
const V = 'veh-1';

function base(over: Partial<BatteryStatusInput> = {}): BatteryStatusInput {
  return {
    nowS: NOW, vehicleId: V, vehicleName: 'Luke v2.2', movedBoardText: null, alerts: [], alertsCheckedAtS: null,
    healthLabel: 'Good', healthToneIfLabelled: 'good', healthWordsForR1: 'Healthy', healthAsOfS: NOW - 3600,
    provisional: false, healthWithheld: false, healthWide: false, cranksSeen: 40, cranksUsable: 30,
    charge01: 0.9, chargeWide: false, chargeFromRest: false, chargeAgeHint: null, updatedAtS: NOW - 300,
    rinRise: false, whyHealthLine: null, ...over,
  };
}

let alertSeq = 0;
function alert(over: Partial<StatusAlert> = {}): StatusAlert {
  alertSeq += 1;
  return {
    vehicle_id: V, kind: 'soh_watch', severity: 'warn', title: `Luke v2.2: alert ${alertSeq}`, created_at: NOW - 1000 - alertSeq,
    acknowledged_at: null, snoozed_until: null, resolved_at: null, ...over,
  };
}

const ruleOf = (over: Partial<BatteryStatusInput>) => batteryStatus(base(over)).rule;

/* ------------------------------------------------------------------ every rule */

describe('the rules, first match wins', () => {
  it('the union types agree (compile-time) and the zone numbers come from the constants', () => {
    expect(labelsAgree).toBe(true);
    expect(LABELS.map(toTheme).map(toStatus)).toEqual(LABELS);
    expect(STATUS_WATCH_PCT).toBe(Math.round(SOH_WATCH_BELOW * 100));
    expect(STATUS_REPLACE_PCT).toBe(Number((SOH_REPLACE_BELOW * 100).toFixed(1)));
    // 46.2, not 46: a 46.1 % reading must not sit under "below 46".
    expect(STATUS_REPLACE_PCT).toBe(46.2);
  });

  it('R1: a monitor that moved on is history only, in the health tone only when the label is not Good or Unknown', () => {
    const moved = 'This monitor is on Lukesmobile now. Everything it recorded here is kept and shown, through its last start here on Nov 2.';
    const good = batteryStatus(base({ movedBoardText: moved }));
    expect(good).toMatchObject({ rule: 'R1', tone: 'neutral', glyph: 'clock', headline: 'History only', detail: `Last health reading: Healthy. ${moved}` });
    const watch = batteryStatus(base({ movedBoardText: moved, healthLabel: 'Watch', healthToneIfLabelled: 'watch', healthWordsForR1: 'Wearing' }));
    expect(watch).toMatchObject({ rule: 'R1', tone: 'watch', detail: `Last health reading: Wearing. ${moved}` });
    const unknown = batteryStatus(base({ movedBoardText: moved, healthLabel: 'Unknown', healthToneIfLabelled: 'neutral', healthWordsForR1: null }));
    expect(unknown).toMatchObject({ rule: 'R1', tone: 'neutral', detail: moved });
    // Never green: healthColor is never green for a labelled (non-Good) health, and a caller that says so gets neutral.
    expect(batteryStatus(base({ movedBoardText: moved, healthLabel: 'At watch line', healthToneIfLabelled: 'good' })).tone).toBe('neutral');
    // Before every alert: a moved monitor's car is not judged by alerts raised against it.
    expect(ruleOf({ movedBoardText: moved, alerts: [alert({ severity: 'critical' })] })).toBe('R1');
  });

  it('R2: nothing at all yet - and only then', () => {
    const none = base({
      healthLabel: 'Unknown', healthToneIfLabelled: 'neutral', healthWordsForR1: null, healthAsOfS: null, cranksSeen: null, cranksUsable: null,
      charge01: null, chargeAgeHint: 'no reading yet', updatedAtS: null,
    });
    expect(batteryStatus(none)).toMatchObject({
      rule: 'R2', tone: 'neutral', glyph: 'hourglass', headline: 'Waiting for the first reading',
      detail: 'Readings start once the monitor is fitted and the car is started.',
    });
    // Recorded starts, a provisional or withheld health, a charge or a charge hint that is a reading are data.
    expect(batteryStatus({ ...none, cranksSeen: 2, cranksUsable: 0 }).rule).toBe('R12');
    expect(batteryStatus({ ...none, provisional: true }).rule).toBe('R12');
    expect(batteryStatus({ ...none, healthWithheld: true }).rule).toBe('R12');
    expect(batteryStatus({ ...none, chargeAgeHint: 'withheld' }).rule).toBe('R12');
    expect(batteryStatus({ ...none, chargeAgeHint: 'no battery connected' }).rule).toBe('R7d');
    expect(batteryStatus({ ...none, updatedAtS: NOW }).rule).toBe('R12');
  });

  it('R3: an open critical alert, the newest one named', () => {
    const s = batteryStatus(base({
      alerts: [
        alert({ severity: 'critical', kind: 'parasitic_drain', title: 'Luke v2.2: something is draining the battery', created_at: NOW - 50 }),
        alert({ severity: 'critical', kind: 'no_start', title: 'Luke v2.2: failed to start', created_at: NOW - 10 }),
      ],
    }));
    expect(s).toMatchObject({ rule: 'R3', tone: 'bad', glyph: 'octagon', headline: 'Needs attention now', detail: 'Failed to start' });
  });

  it('R4-R6: health below or across the replace line is red, never softer than healthColor', () => {
    expect(batteryStatus(base({ healthLabel: 'Replace' }))).toMatchObject({
      rule: 'R4', tone: 'bad', glyph: 'octagon', headline: 'Plan to replace this battery', detail: 'Its health is below 46.2 %.',
    });
    expect(batteryStatus(base({ healthLabel: 'At replace line' }))).toMatchObject({
      rule: 'R5', tone: 'bad', glyph: 'triangle', headline: 'This battery may need replacing soon', detail: 'Its health may be below 46.2 %. Have it tested.',
    });
    expect(batteryStatus(base({ healthLabel: 'Watch or replace - undetermined' }))).toMatchObject({
      rule: 'R6', tone: 'bad', glyph: 'triangle', headline: 'Battery health is uncertain', detail: 'It could be worn or still healthy. Have it tested.',
    });
  });

  it('R7a-R7c: a low charge - "may" when wide, "was" at a rest, "is" only when firm and current', () => {
    // RE-PINNED (OPEN_WORK E56): the detail was the whole hint, range first. It is the figure's age without the range.
    // RE-PINNED (E59, Chris 2026-12-09: "I said get rid of these"): chargeClosedHint gives a wide figure its age alone,
    // so the hint IS that age (the separate chargeWideLabel input it needed under E56 is gone).
    const hint = 'estimate, reads high · 5h after engine off';
    expect(batteryStatus(base({ charge01: 0.45, chargeWide: true, chargeAgeHint: hint }))).toMatchObject({
      rule: 'R7a', tone: 'watch', glyph: 'triangle', headline: 'Charge may be low', detail: hint,
    });
    expect(batteryStatus(base({ charge01: 0.45, chargeWide: true, chargeAgeHint: hint })).detail).not.toMatch(/\d+–\d+%/);
    expect(batteryStatus(base({ charge01: 0.45, chargeWide: true })).detail).toBeNull();
    const rest = 'last rest, 3 days ago · has been driven since';
    expect(batteryStatus(base({ charge01: 0.4, chargeFromRest: true, chargeAgeHint: rest }))).toMatchObject({
      rule: 'R7b', tone: 'watch', headline: 'Charge was low at the last rest', detail: `Drive or charge it soon · ${rest}`,
    });
    expect(batteryStatus(base({ charge01: 0.4 }))).toMatchObject({ rule: 'R7c', tone: 'bad', glyph: 'triangle', headline: 'Charge is low', detail: 'Drive or charge it soon' });
    expect(batteryStatus(base({ charge01: 0.4, chargeAgeHint: 'x' })).detail).toBe('Drive or charge it soon · x');
    // Below the health rules, above the alerts: a red health still says so first.
    expect(ruleOf({ charge01: 0.4, healthLabel: 'Replace' })).toBe('R4');
    expect(ruleOf({ charge01: 0.4, alerts: [alert({ severity: 'warn' })] })).toBe('R7c');
  });

  it('R7d: a monitor that reads no battery is never green', () => {
    expect(batteryStatus(base({ charge01: null, chargeAgeHint: 'no battery connected' }))).toMatchObject({
      rule: 'R7d', tone: 'watch', glyph: 'triangle', headline: 'The monitor can\'t see a battery',
      detail: 'It reads no battery voltage. Check that it is connected to the battery.',
    });
  });

  it('R8: an open warn alert, the newest named; R9: a resistance rise', () => {
    const s = batteryStatus(base({ alerts: [alert({ severity: 'warn', kind: 'crank_weak', title: 'Luke v2.2: weak start' })] }));
    expect(s).toMatchObject({ rule: 'R8', tone: 'watch', glyph: 'triangle', headline: 'Check soon', detail: 'Weak start' });
    expect(batteryStatus(base({ rinRise: true }))).toMatchObject({
      rule: 'R9', tone: 'watch', headline: 'Keep an eye on this battery',
      detail: 'Its last engine start showed a sudden jump in resistance. Check that the terminals are clean and tight.',
    });
  });

  it('R10-R11: wearing, in amber', () => {
    expect(batteryStatus(base({ healthLabel: 'Watch' }))).toMatchObject({
      rule: 'R10', tone: 'watch', glyph: 'triangle', headline: 'Battery is wearing', detail: 'Its health is below 75 %. No action needed yet.',
    });
    expect(batteryStatus(base({ healthLabel: 'At watch line' }))).toMatchObject({
      rule: 'R11', tone: 'watch', glyph: 'triangle', headline: 'This battery may be starting to wear', detail: 'Its health is close to 75 %. Keep an eye on it.',
    });
  });

  it('R12: still learning, neutral, in the first words that apply', () => {
    const u = (over: Partial<BatteryStatusInput>) => batteryStatus(base({ healthLabel: 'Unknown', healthToneIfLabelled: 'neutral', ...over }));
    expect(u({ provisional: true })).toMatchObject({ rule: 'R12', tone: 'neutral', glyph: 'hourglass', headline: 'Still learning this battery\'s health', detail: 'Early estimate only so far' });
    expect(u({ healthWide: true }).detail).toBe('Early estimate only so far');
    expect(u({ healthWithheld: true }).detail).toBe('Not certain enough for a number yet');
    expect(u({ cranksSeen: 0, cranksUsable: 0 }).detail).toBe('No engine starts recorded yet');
    expect(u({ cranksSeen: null, cranksUsable: null }).detail).toBe('No engine starts recorded yet');
    expect(u({ cranksSeen: 1, cranksUsable: 0 }).detail).toBe('1 engine start so far; none could be measured yet');
    expect(u({ cranksSeen: 5, cranksUsable: 0 }).detail).toBe('5 engine starts so far; none could be measured yet');
    expect(u({ cranksSeen: 5, cranksUsable: MIN_CRANKS_FOR_A_BAND - 1 }).detail).toBe(`${MIN_CRANKS_FOR_A_BAND - 1} of ${MIN_CRANKS_FOR_A_BAND} measurable engine starts so far`);
    expect(u({ cranksSeen: 9, cranksUsable: MIN_CRANKS_FOR_A_BAND }).detail).toBe('Not certain enough for a number yet');
    expect(u({ cranksSeen: 12, cranksUsable: 8 }).detail).toBe('Not certain enough for a number yet');
  });

  // Chris, 2026-12-03: "Nothing should turn grey after day old". The age is in the words and the glyph, not the colour.
  it('R13 / R13b: old data and an old health figure are in the past tense, and keep the good tone', () => {
    expect(batteryStatus(base({ updatedAtS: null }))).toMatchObject({
      rule: 'R13', tone: 'good', glyph: 'clock', headline: 'No recent readings',
      detail: 'When this data arrived is not known. Health was good when last measured.',
    });
    const old = NOW - 3 * 86400;
    expect(batteryStatus(base({ updatedAtS: old }))).toMatchObject({
      rule: 'R13', tone: 'good', glyph: 'clock', detail: `Last data ${fmtAgo(old, NOW)}. Health was good then.`,
    });
    const asOf = NOW - 20 * 86400;
    expect(batteryStatus(base({ healthAsOfS: asOf }))).toMatchObject({
      rule: 'R13b', tone: 'good', glyph: 'clock', headline: 'Health was good when last measured',
      detail: `Last measured ${fmtWhen(asOf, 'day', { nowS: NOW })}. No engine start since then has been used for health.`,
    });
  });

  it('R14-R16: green, and what is said about the charge beside it', () => {
    expect(batteryStatus(base())).toMatchObject({ rule: 'R14', tone: 'good', glyph: 'check', headline: 'Battery looks healthy', detail: 'Well charged' });
    const rest = 'last rest, 14 min ago · has been driven since';
    expect(batteryStatus(base({ chargeFromRest: true, chargeAgeHint: rest })).detail).toBe(`Well charged · ${rest}`);
    expect(batteryStatus(base({ charge01: 0.6 }))).toMatchObject({ rule: 'R15', tone: 'good', headline: 'Battery health looks good', detail: 'Partly charged. A longer drive helps.' });
    expect(batteryStatus(base({ charge01: 0.6, chargeAgeHint: rest })).detail).toBe(`Partly charged · ${rest}`);
    expect(batteryStatus(base({ charge01: null, chargeAgeHint: 'no reading yet' }))).toMatchObject({ rule: 'R16', tone: 'good', headline: 'Battery health looks good', detail: 'No charge reading yet' });
    expect(batteryStatus(base({ charge01: null, chargeAgeHint: 'withheld' })).detail).toBe('State of charge: no number yet');
    // E59: a wide figure's hint is its age alone (chargeClosedHint).
    const wide = 'last rest, 21 h ago';
    // RE-PINNED (OPEN_WORK E56, Chris 2026-12-09: "Get rid of the wide range part. Get rid of it on the my vehicles
    // screen too"). The detail was `State of charge has a wide range: ${wide}`. A wide charge now adds no line: the
    // figure under the status line prints its number with its age (its range one tap away, E59). Still R16, still
    // never "Well charged".
    const w = batteryStatus(base({ charge01: 0.95, chargeWide: true, chargeAgeHint: wide }));
    expect(w).toMatchObject({ rule: 'R16', tone: 'good', headline: 'Battery health looks good', detail: null });
    expect(batteryStatus(base({ charge01: 0.95, chargeWide: true, chargeAgeHint: wide })).detail).toBeNull();
  });

  it('R17: a Good label that arrives with a provisional, withheld or wide flag is not green (defensive)', () => {
    for (const flag of ['provisional', 'healthWithheld', 'healthWide'] as const) {
      expect(batteryStatus(base({ [flag]: true }))).toMatchObject({ rule: 'R17', tone: 'neutral', glyph: 'hourglass', headline: 'No verdict yet', detail: null });
    }
  });
});

/* ------------------------------------------------------------------ boundaries */

describe('every boundary', () => {
  it(`SOC_LOW_PCT (${SOC_LOW_PCT}) ± 0.5: low below, partly charged at and above`, () => {
    expect(ruleOf({ charge01: (SOC_LOW_PCT - 0.5) / 100 })).toBe('R7c');
    expect(ruleOf({ charge01: SOC_LOW_PCT / 100 })).toBe('R15');
    expect(ruleOf({ charge01: (SOC_LOW_PCT + 0.5) / 100 })).toBe('R15');
  });
  it(`SOC_GOOD_FROM_PCT (${SOC_GOOD_FROM_PCT}) ± 0.5: partly below, well charged at and above`, () => {
    expect(ruleOf({ charge01: (SOC_GOOD_FROM_PCT - 0.5) / 100 })).toBe('R15');
    expect(ruleOf({ charge01: SOC_GOOD_FROM_PCT / 100 })).toBe('R14');
    expect(ruleOf({ charge01: (SOC_GOOD_FROM_PCT + 0.5) / 100 })).toBe('R14');
  });
  it('STATUS_FRESH_S ± 1: fresh at the limit, old one second past it', () => {
    expect(STATUS_FRESH_S).toBe(86_400);
    expect(ruleOf({ updatedAtS: NOW - STATUS_FRESH_S + 1 })).toBe('R14');
    expect(ruleOf({ updatedAtS: NOW - STATUS_FRESH_S })).toBe('R14');
    expect(ruleOf({ updatedAtS: NOW - STATUS_FRESH_S - 1 })).toBe('R13');
  });
  it('HEALTH_STALE_AFTER_S ± 1: re-measured at the limit, stale one second past it', () => {
    expect(HEALTH_STALE_AFTER_S).toBe(14 * 86400);
    expect(ruleOf({ healthAsOfS: NOW - HEALTH_STALE_AFTER_S + 1 })).toBe('R14');
    expect(ruleOf({ healthAsOfS: NOW - HEALTH_STALE_AFTER_S })).toBe('R14');
    expect(ruleOf({ healthAsOfS: NOW - HEALTH_STALE_AFTER_S - 1 })).toBe('R13b');
    expect(ruleOf({ healthAsOfS: null })).toBe('R14');
  });
  it('open: acknowledged, resolved and snoozed-past-now rows hide only R3 and R8, never a figure rule', () => {
    const crit = (o: Partial<StatusAlert>) => base({ alerts: [alert({ severity: 'critical', ...o })] });
    expect(batteryStatus(crit({})).rule).toBe('R3');
    expect(batteryStatus(crit({ acknowledged_at: NOW - 5 })).rule).toBe('R14');
    expect(batteryStatus(crit({ resolved_at: NOW - 5 })).rule).toBe('R14');
    expect(batteryStatus(crit({ snoozed_until: NOW + 1 })).rule).toBe('R14');
    expect(batteryStatus(crit({ snoozed_until: NOW })).rule).toBe('R3');
    expect(batteryStatus(crit({ vehicle_id: 'other' })).rule).toBe('R14');
    // An acknowledged soh_replace with a Replace label is still R4: the figure speaks, not the alert.
    expect(batteryStatus(base({ healthLabel: 'Replace', alerts: [alert({ severity: 'critical', kind: 'soh_replace', acknowledged_at: NOW - 5 })] })).rule).toBe('R4');
    expect(openAttention([alert({ severity: 'info' }), alert({ severity: 'warn' }), alert({ severity: 'critical', vehicle_id: 'x' })], V, NOW))
      .toMatchObject({ critical: [], warn: [{ severity: 'warn' }] });
  });
});

/* ------------------------------------------------------------------ why and note */

describe('"Why this status" and the Note line', () => {
  it('lists the inputs in the A.7 order', () => {
    const s = batteryStatus(base({
      whyHealthLine: 'State of health: 100% · Healthy (Good) · Tier: Rough', healthAsOfS: NOW - 2 * 86400,
      chargeFromRest: true, chargeAgeHint: 'last rest, 14 min ago', alertsCheckedAtS: NOW - 600,
      alerts: [alert({ severity: 'warn', acknowledged_at: NOW - 1 }), alert({ severity: 'info' })],
    }));
    expect(s.why).toEqual([
      'State of health: 100% · Healthy (Good) · Tier: Rough',
      `Health last measured ${fmtWhen(NOW - 2 * 86400, 'day', { nowS: NOW })}`,
      'State of charge 90% · last rest, 14 min ago',
      'No open alerts',
      'Alerts you dismissed or snoozed are not counted.',
      `Alerts last checked ${fmtAgo(NOW - 600, NOW)}`,
      `Updated ${fmtAgo(NOW - 300, NOW)}`,
    ]);
    const two = batteryStatus(base({ alerts: [alert({ severity: 'warn' }), alert({ severity: 'critical' }), alert({ severity: 'info' })] }));
    expect(two.why).toContain('2 open alerts');
    expect(two.why).toContain('No alert check has run on this device since the app opened');
    expect(batteryStatus(base({ alerts: [alert({ severity: 'warn' })] })).why).toContain('1 open alert');
  });

  it('an open info alert never changes the status; the newest is the Note', () => {
    const infos = [
      alert({ severity: 'info', kind: 'agm_undercharge', title: 'Luke v2.2: AGM battery not reaching full charge', created_at: NOW - 100 }),
      alert({ severity: 'info', kind: 'battery_age', title: 'Luke v2.2: battery is 4.2 years old', created_at: NOW - 50 }),
      alert({ severity: 'info', kind: 'temperature_extreme', title: 'Luke v2.2: monitor board running hot', created_at: NOW - 10, acknowledged_at: NOW - 5 }),
    ];
    const s = batteryStatus(base({ alerts: infos }));
    const plainS = batteryStatus(base());
    expect({ ...s, why: [], note: null }).toEqual({ ...plainS, why: [], note: null });
    expect(s.note?.kind).toBe('battery_age');
  });

  it('the relative and day texts are the shared formatter\'s, including across a year', () => {
    for (const age of [0, 89, 90, 600, 5400, 36 * 3600, 3 * 86400, 20 * 86400, 400 * 86400]) {
      const st = batteryStatus(base({ updatedAtS: NOW - age, healthAsOfS: null }));
      if (age > STATUS_FRESH_S) expect(st.detail).toBe(`Last data ${fmtAgo(NOW - age, NOW)}. Health was good then.`);
      expect(st.why[st.why.length - 1]).toBe(`Updated ${fmtAgo(NOW - age, NOW)}`);
    }
    const lastYear = NOW - 400 * 86400;
    expect(batteryStatus(base({ healthAsOfS: lastYear })).detail).toBe(`Last measured ${fmtWhen(lastYear, 'day', { nowS: NOW })}. No engine start since then has been used for health.`);
    expect(fmtWhen(lastYear, 'day', { nowS: NOW })).toMatch(/2025/);
  });
});

/* ------------------------------------------------------------------ the honesty properties */

/** mulberry32: a fixed sequence, so a failure reproduces. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every title the domain's alert pass can write (src/domain/alerts.ts), so a headline is checked against real words. */
const DOMAIN_TITLES: string[] = (() => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'domain', 'alerts.ts'), 'utf8');
  const out = new Set<string>();
  for (const m of src.matchAll(/`\$\{v\}: ([^`]+)`/g)) out.add(m[1].replace(/\$\{[^}]+\}/g, '3'));
  for (const m of src.matchAll(/v \+ ': ([^']+)'/g)) out.add(m[1]);
  for (const m of src.matchAll(/title: '([^']+)'/g)) out.add(m[1]);
  return [...out];
})();

function randomInput(r: () => number): BatteryStatusInput {
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
  const chance = (p: number) => r() < p;
  const label = pick(LABELS);
  const hints = [null, null, 'no reading yet', 'withheld', 'no battery connected', 'monitor moved', 'last rest, 3 days ago · has been driven since',
    '35–100% · last rest, 21 h ago', '20–70% · estimate, reads high · 5h after engine off'] as const;
  const charge01 = chance(0.15) ? null
    : chance(0.3) ? pick([SOC_LOW_PCT - 0.5, SOC_LOW_PCT, SOC_LOW_PCT + 0.5, SOC_GOOD_FROM_PCT - 0.5, SOC_GOOD_FROM_PCT, SOC_GOOD_FROM_PCT + 0.5]) / 100
      : Math.round(r() * 100) / 100;
  const alerts: StatusAlert[] = Array.from({ length: Math.floor(r() * 4) }, () => ({
    vehicle_id: pick([V, V, 'other', null]),
    kind: pick(['soh_replace', 'soh_watch', 'parasitic_drain', 'agm_undercharge', 'no_start', 'battery_age']),
    severity: pick(['info', 'warn', 'critical'] as const),
    title: `${pick(['Luke v2.2', 'Other car'])}: ${pick(DOMAIN_TITLES)}`,
    created_at: NOW - Math.floor(r() * 30 * 86400),
    acknowledged_at: chance(0.25) ? NOW - 10 : null,
    snoozed_until: chance(0.2) ? NOW + pick([-100, 0, 1, 3600]) : null,
    resolved_at: chance(0.15) ? NOW - 5 : null,
  }));
  const usable = chance(0.2) ? null : Math.floor(r() * 12);
  return {
    nowS: NOW, vehicleId: V, vehicleName: 'Luke v2.2',
    movedBoardText: chance(0.08) ? 'This monitor is no longer on this vehicle. Everything it recorded here is kept and shown, through its last start here on Nov 2.' : null,
    alerts, alertsCheckedAtS: chance(0.5) ? NOW - Math.floor(r() * 86400) : null,
    healthLabel: label, healthToneIfLabelled: pick(['good', 'watch', 'bad', 'neutral'] as const),
    healthWordsForR1: chance(0.7) ? 'Healthy' : null,
    healthAsOfS: chance(0.2) ? null : NOW - Math.floor(r() * 30 * 86400) + pick([0, 0, 1, -1]),
    provisional: chance(0.2), healthWithheld: chance(0.15), healthWide: chance(0.15),
    cranksSeen: usable == null ? null : usable + Math.floor(r() * 5), cranksUsable: usable,
    charge01, chargeWide: chance(0.25), chargeFromRest: chance(0.3), chargeAgeHint: pick(hints),
    updatedAtS: chance(0.15) ? null : NOW - pick([0, 60, 3600, STATUS_FRESH_S - 1, STATUS_FRESH_S, STATUS_FRESH_S + 1, 3 * 86400]),
    rinRise: chance(0.15),
    whyHealthLine: null,
  };
}

describe('the honesty properties, over 2,000 random inputs', () => {
  const r = rng(0xe46f1);
  const cases: { i: BatteryStatusInput; s: BatteryStatus }[] = [];
  for (let n = 0; n < 2000; n += 1) {
    const i = randomInput(r);
    cases.push({ i, s: batteryStatus(i) });
  }

  it('the sample reaches every rule that random inputs can reach, green included', () => {
    const seen = new Set(cases.map((c) => c.s.rule));
    for (const rule of ['R1', 'R3', 'R4', 'R5', 'R6', 'R7a', 'R7b', 'R7c', 'R7d', 'R8', 'R9', 'R10', 'R11', 'R12', 'R13', 'R13b', 'R14', 'R15', 'R16', 'R17']) {
      expect([rule, seen.has(rule as BatteryStatus['rule'])]).toEqual([rule, true]);
    }
  });

  it('good implies: a Good label, no open warn or critical alert, a battery seen, a charge that is not low', () => {
    for (const { i, s } of cases) {
      if (s.tone !== 'good') continue;
      const open = openAttention(i.alerts, i.vehicleId, i.nowS);
      expect(i.healthLabel).toBe('Good');
      expect(open.critical.length + open.warn.length).toBe(0);
      expect(i.chargeAgeHint).not.toBe('no battery connected');
      expect(i.movedBoardText).toBeNull();
      expect(i.charge01 == null || i.charge01 * 100 >= SOC_LOW_PCT).toBe(true);
    }
  });

  // Chris, 2026-12-03: old data keeps the good tone (R13, R13b), so the honesty is in the words: only fresh data and a
  // health figure re-measured within 14 days say "looks healthy" / "health looks good" in the present tense.
  it('old data or an old health figure is good only in the past tense, with the clock glyph (R13, R13b)', () => {
    let old = 0; let present = 0;
    for (const { i, s } of cases) {
      if (s.tone !== 'good') continue;
      const dataOld = i.updatedAtS == null || i.nowS - i.updatedAtS > STATUS_FRESH_S;
      const healthOld = i.healthAsOfS != null && i.nowS - i.healthAsOfS > HEALTH_STALE_AFTER_S;
      if (dataOld || healthOld) {
        old += 1;
        expect([s.rule, s.glyph]).toEqual([dataOld ? 'R13' : 'R13b', 'clock']);
        expect(s.headline).not.toMatch(/looks|is good|healthy/i);
        expect(s.detail ?? '').toMatch(/Health was good (then|when last measured)\.|No engine start since then/);
      } else {
        present += 1;
        expect(['R14', 'R15', 'R16']).toContain(s.rule);
        expect(s.glyph).toBe('check');
      }
    }
    // Both branches are exercised, or this test proves nothing.
    expect(old).toBeGreaterThan(0);
    expect(present).toBeGreaterThan(0);
  });

  it('provisional, withheld, wide or Unknown health never gives good', () => {
    for (const { i, s } of cases) {
      if (i.provisional || i.healthWithheld || i.healthWide || i.healthLabel === 'Unknown') expect([s.rule, s.tone]).not.toEqual([s.rule, 'good']);
    }
  });

  it('no headline or detail says "will", "watch line", "replace line" or "threshold"', () => {
    for (const { s } of cases) {
      expect(s.headline).not.toMatch(FORBIDDEN);
      if (s.detail) expect(s.detail).not.toMatch(FORBIDDEN);
    }
  });

  it('every detail with "charged" carries chargeAgeHint when there is one', () => {
    for (const { i, s } of cases) {
      if (s.detail && /charged/.test(s.detail) && i.chargeAgeHint) expect(s.detail).toContain(i.chargeAgeHint);
    }
  });

  it('R12 never prints "{n} of {MIN}" with n >= MIN', () => {
    for (const { s } of cases) {
      const m = /^(\d+) of (\d+) /.exec(s.detail ?? '');
      if (s.rule === 'R12' && m) expect(Number(m[1])).toBeLessThan(Number(m[2]));
    }
  });
});

/* ------------------------------------------------------------------ the ten A.7 fixtures, on real rows */

const LUKE_ID = 'ca558784-c258-4665-9dbc-5a0746aa5190';
const COROLLA_ID = 'a948a1f9-1ff7-4514-92c9-98aa97af9d71';

/** Insert every stored row of the 2026-12-02 fixture into the harness's fresh database, as the phone stored them. */
async function seedDec2(h: StoreHarness): Promise<void> {
  const fx = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'fixtures', 'e46Status_2026-12-02.json.gz'))).toString('utf8'));
  const d = await h.DB.db();
  for (const [table, v] of Object.entries(fx) as [string, any][]) {
    if (!v || !Array.isArray(v.cols)) continue;
    const have = new Set((await d.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`)).map((c) => c.name));
    const idx = (v.cols as string[]).map((c, k) => (have.has(c) ? k : -1)).filter((k) => k >= 0);
    const cols = idx.map((k) => v.cols[k]);
    await d.runAsync(`DELETE FROM ${table}`);
    const sql = `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`;
    for (const row of v.rows as unknown[][]) await d.runAsync(sql, idx.map((k) => row[k] as any));
  }
}

type Summary = any;
interface Real { h: StoreHarness; fleet: Summary[]; nowS: number }

async function realFleet(nowS: number, seed: (h: StoreHarness) => Promise<void>): Promise<Real> {
  jest.spyOn(Date, 'now').mockReturnValue(nowS * 1000);
  const h = loadStore();
  await seed(h);
  await h.useApp.getState().refreshFleet();
  return { h, fleet: h.useApp.getState().fleet, nowS };
}

/** The ui side, from the harness's module registry (loadStore resets modules). */
const ui = () => ({
  statusInputFor: require('../src/ui/statusWords').statusInputFor as typeof import('../src/ui/statusWords').statusInputFor,
  words: require('../src/ui/statusWords') as typeof import('../src/ui/statusWords'),
  theme: require('../src/ui/theme') as typeof import('../src/ui/theme'),
  vv: require('../src/domain/vehicleView') as typeof import('../src/domain/vehicleView'),
  status: require('../src/domain/batteryStatus').batteryStatus as typeof batteryStatus,
  shown: require('../src/domain/shownCharge') as typeof import('../src/domain/shownCharge'),
});

describe('the ten A.7 fixtures, on real rows', () => {
  let dec2: Real;
  beforeAll(async () => { dec2 = await realFleet(NOW, seedDec2); }, 240_000);
  afterAll(async () => { await dec2?.h.dispose(); jest.restoreAllMocks(); });

  const luke = () => dec2.fleet.find((f) => f.vehicle.id === LUKE_ID);
  const corolla = () => dec2.fleet.find((f) => f.vehicle.id === COROLLA_ID);
  const statusOf = (f: Summary, o: Partial<Parameters<ReturnType<typeof ui>['statusInputFor']>[2]> = {}) => {
    const { statusInputFor, theme, status } = ui();
    const input = statusInputFor(theme.lightTheme, f, { nowS: NOW, alerts: [], alertsCheckedAtS: null, ...o });
    return { input, s: status(input) };
  };

  it('1. Luke v2.2 today -> R14, green, its rest age beside "Well charged"', () => {
    const { input, s } = statusOf(luke());
    expect(input).toMatchObject({ healthLabel: 'Good', provisional: false, healthWide: false, chargeWide: false, chargeFromRest: true });
    expect(s).toMatchObject({ rule: 'R14', tone: 'good', glyph: 'check', headline: 'Battery looks healthy' });
    expect(s.detail).toBe(`Well charged · ${input.chargeAgeHint}`);
    expect(input.chargeAgeHint).toMatch(/^last rest, /);
  });

  it('2. Silverback Corolla, provisional 80 % -> R12, "Early estimate only so far"; not green in the status, the number or the words', () => {
    const f = corolla();
    const { input, s } = statusOf(f);
    expect(input).toMatchObject({ healthLabel: 'Unknown', provisional: true });
    expect(s).toMatchObject({ rule: 'R12', tone: 'neutral', glyph: 'hourglass', detail: 'Early estimate only so far' });
    const { words, theme, vv } = ui();
    const prov = f.sohProvisional;
    const printed = theme.shownFraction(vv.plainFigure(prov.q ? vv.gaugeView(prov.q).label : `${Math.round(prov.soh * 100)}%`), prov.soh);
    expect(printed).toBeGreaterThanOrEqual(SOH_WATCH_BELOW);
    // The number: grey, not green, though E24's colour by the number would be green.
    expect(theme.healthFigureColor(theme.lightTheme, printed)).toBe(theme.lightTheme.good);
    expect(words.healthFigureShade(theme.lightTheme, printed, 'Unknown')).toBe(theme.lightTheme.unknown);
    // The words: never "Healthy".
    expect(words.healthDialWords('Unknown', printed, true)).toBe('Early estimate - too soon to call');
    expect(words.healthLabelWords('Unknown')).toBeNull();
  });

  it('3. an acknowledged soh_replace with a Replace label -> R4', () => {
    const f = luke();
    // The same summary with a health interval wholly under the replace line (healthLabel computes 'Replace' from it).
    const worn = { ...f, soh: { ...f.soh, q: { ...f.soh.q, tier: 'estimated', value: 40, lo: 37, hi: 43 } } };
    const replace = { vehicle_id: LUKE_ID, kind: 'soh_replace', severity: 'critical' as const, title: 'Luke v2.2: replace the battery', created_at: NOW - 86400, acknowledged_at: NOW - 3600, snoozed_until: null, resolved_at: null };
    const { input, s } = statusOf(worn, { alerts: [replace] });
    expect(input.healthLabel).toBe('Replace');
    expect(s).toMatchObject({ rule: 'R4', tone: 'bad', glyph: 'octagon', headline: 'Plan to replace this battery' });
  });

  it('4. only info alerts -> no effect on the status; the hero shows the Note', () => {
    const info = { vehicle_id: LUKE_ID, kind: 'agm_undercharge', severity: 'info' as const, title: 'Luke v2.2: AGM battery not reaching full charge', created_at: NOW - 600, acknowledged_at: null, snoozed_until: null, resolved_at: null };
    const plainS = statusOf(luke()).s;
    const { s } = statusOf(luke(), { alerts: [info] });
    expect(s.rule).toBe('R14');
    expect({ ...s, note: null }).toEqual({ ...plainS, note: null });
    expect(s.note).toEqual(info);
  });

  it('5. live 45 % beside a stored 80 % -> R7c (the status follows the dial the screen prints)', () => {
    const { input: stored } = statusOf(corolla());
    expect(Math.round(stored.charge01! * 100)).toBe(80);
    // While live, the vehicle screen passes the figure its gauge prints (shownChargeFigure with the live inputs). Here:
    // a live parked frame of 12.28 V at the Corolla's own last temperature, the phone watching since the log's end, so
    // the stop is the logged one, 23 h back. Nothing else of the summary is changed.
    const f = corolla();
    const { shown, theme, vv } = ui();
    const live = {
      socState: null, board: null,
      reading: { epochS: NOW - 30, volts: 12.28, amps: -0.03, tempC: f.lastSample.temp_c },
      engine: { sinceS: f.chargeInputs.stop.asOfS, lastEngineS: null },
    };
    const charge = shown.shownChargeFigure(f, NOW, live);
    expect(charge.kind).toBe('voltage');
    const dial = vv.gaugeView(charge.q);
    expect(theme.shownFraction(vv.plainFigure(dial.label), dial.value01)).toBe(0.45);
    const { input, s } = statusOf(f, { charge });
    expect(input).toMatchObject({ charge01: 0.45, chargeWide: false, chargeFromRest: false, chargeAgeHint: null });
    expect(s).toMatchObject({ rule: 'R7c', tone: 'bad', headline: 'Charge is low', detail: 'Drive or charge it soon' });
  });

  it('6. a JS-50-shaped Luke (70 %, Watch) -> R10', () => {
    const f = luke();
    const wearing = { ...f, soh: { ...f.soh, q: { ...f.soh.q, tier: 'estimated', value: 70, lo: 66, hi: 73 } } };
    const { input, s } = statusOf(wearing);
    expect(input.healthLabel).toBe('Watch');
    expect(s).toMatchObject({ rule: 'R10', tone: 'watch', headline: 'Battery is wearing', detail: 'Its health is below 75 %. No action needed yet.' });
  });

  it('7. a last rest 3 days ago at 40 %, driven since -> R7b, "Charge was low at the last rest"', () => {
    // Luke's real summary with its last rest moved: 3 days back, 12.16 V at its own 18.7 °C (40 % on the flooded
    // curve), driven since, and no older rest behind it. Its board count is already withheld and its newest row is a
    // charging 14.1 V, so nothing outranks the rest; statusInputFor derives the rest, its hint and its tier.
    const f = luke();
    const moved = { ...f, lastRest: { ...f.lastRest, epochS: NOW - 3 * 86400, volts: 12.16, drivenSince: true, prior: null } };
    const { input, s } = statusOf(moved);
    expect(input).toMatchObject({ charge01: 0.4, chargeWide: false, chargeFromRest: true });
    expect(input.chargeAgeHint).toMatch(/^last rest, 3 days ago · has been driven since/);
    expect(s).toMatchObject({ rule: 'R7b', tone: 'watch', headline: 'Charge was low at the last rest', detail: `Drive or charge it soon · ${input.chargeAgeHint}` });
  });

  it('9. good health last measured 20 days ago, data from today -> R13b', () => {
    const f = luke();
    const asOf = NOW - 20 * 86400;
    const { input, s } = statusOf({ ...f, soh: { ...f.soh, asOfEpochS: asOf } });
    expect(input).toMatchObject({ healthLabel: 'Good', healthAsOfS: asOf });
    expect(NOW - input.updatedAtS!).toBeLessThan(STATUS_FRESH_S);
    expect(s).toMatchObject({ rule: 'R13b', tone: 'good', glyph: 'clock', headline: 'Health was good when last measured' });
  });

  // E56 (Chris, 2026-12-09: "Get rid of the wide range part. Get rid of it on the my vehicles screen too"). The Camry's
  // status read "State of charge has a wide range: 40–100% · last rest, 35 h ago · has been driven since" on both
  // screens: a stored 65-minute reading, 35 h old, withheld for width and shown with its range (E40). Luke's real
  // summary with its last rest moved to that shape; the status line now adds nothing about a wide charge, on the
  // vehicle screen (statusInputFor) and on My Vehicles' card (fleetCardModel). Since E59 the figure keeps its age and
  // its range is one tap away.
  it('E56: a last rest past the Rough bar -> R16 with no charge line on both screens; low -> R7a with its age, never its range', () => {
    const f = luke();
    const wideRest = (volts: number) => ({ ...f, lastRest: { ...f.lastRest, epochS: NOW - 35 * 3600, volts, restedS: 65 * 60, drivenSince: true, prior: null, sinceEarliestStopS: undefined } });
    const { theme, vv } = ui();
    const card = require('../src/ui/fleet/VehicleCard') as typeof import('../src/ui/fleet/VehicleCard');

    const good = wideRest(12.66);
    const { input, s } = statusOf(good);
    expect(input).toMatchObject({ healthLabel: 'Good', chargeWide: true, chargeFromRest: false });
    // RE-PINNED (E59, Chris 2026-12-09: "I said get rid of these"): the figure's line is its age alone; its range is
    // behind "How sure is this?" / Details (screens.smoke, fleetChargeMatchesVehicle).
    expect(input.chargeAgeHint).toBe('last rest, 35 h ago · has been driven since');
    // E59: Why this status (inside "How sure is this?", under the charge row's "Withheld · Range") gives the number
    // and its age, no range a second time.
    expect(s.why).toContain(`State of charge ${Math.round(input.charge01! * 100)}% · last rest, 35 h ago · has been driven since`);
    expect(s.why.join(' ')).not.toMatch(/\d+–\d+%/);
    expect(s).toMatchObject({ rule: 'R16', tone: 'good', glyph: 'check', headline: 'Battery health looks good', detail: null });
    const m = card.fleetCardModel(theme.lightTheme, good, { nowS: NOW, alerts: [], alertsCheckedAtS: null });
    expect(m.showStatus).toBe(true);
    expect(m.status).toMatchObject({ rule: 'R16', headline: 'Battery health looks good', detail: null });
    expect(m.a11yLabel).not.toMatch(/wide range/i);
    // My Vehicles' figure: its number and its age, no range (E59), no words (E56).
    expect(m.charge.hint).toBe(input.chargeAgeHint);
    expect(m.charge.words).toBeNull();
    expect(vv.wideFigureRange(vv.gaugeView(require('../src/domain/shownCharge').shownChargeFigure(good, NOW).q))).toBeTruthy();

    const low = wideRest(12.2);
    const lo = statusOf(low);
    expect(lo.input).toMatchObject({ chargeWide: true });
    expect(lo.input.charge01! * 100).toBeLessThan(SOC_LOW_PCT);
    expect(lo.s).toMatchObject({ rule: 'R7a', tone: 'watch', headline: 'Charge may be low', detail: 'last rest, 35 h ago · has been driven since' });
    const ml = card.fleetCardModel(theme.lightTheme, low, { nowS: NOW, alerts: [], alertsCheckedAtS: null });
    expect(ml.status.detail).toBe('last rest, 35 h ago · has been driven since');
    for (const t of [s.detail ?? '', m.status.detail ?? '', lo.s.detail ?? '', ml.status.detail ?? '']) {
      expect(t).not.toMatch(/wide range|\d+–\d+%/);
    }
  });

  describe('on the committed bbfx fixtures', () => {
    let other: Real | null = null;
    afterEach(async () => { await other?.h.dispose(); other = null; });

    it('8. a wide-range health with 8 or more measurable starts -> R12, "Early estimate only so far" (never "8 of 3")', async () => {
      const name = '441d644f733a_20260929_20261020';
      const nowS = fixtureClockS(name);
      let vehicleId = '';
      other = await realFleet(nowS, async (h) => { vehicleId = (await seedFixture(h, name)).vehicleId; });
      const f = other.fleet.find((x) => x.vehicle.id === vehicleId);
      const { statusInputFor, theme, status } = ui();
      const input = statusInputFor(theme.lightTheme, f, { nowS, alerts: [], alertsCheckedAtS: null });
      expect(input).toMatchObject({ healthWide: true, healthLabel: 'Unknown', provisional: false });
      const s = status(input);
      expect(s).toMatchObject({ rule: 'R12', tone: 'neutral', detail: 'Early estimate only so far' });
      // The same health with exactly 8 measurable starts: still the early-estimate words, never "8 of 3".
      const eight = status({ ...input, cranksSeen: Math.max(8, input.cranksSeen ?? 0), cranksUsable: 8 });
      expect(eight.detail).toBe('Early estimate only so far');
      expect(eight.detail).not.toMatch(/\d+ of \d+/);
    });

    it('10. a bench monitor reading under 3 V -> R7d', async () => {
      const name = '441d644f7402_20260925_20261002';
      const nowS = fixtureClockS(name);
      let vehicleId = '';
      other = await realFleet(nowS, async (h) => { vehicleId = (await seedFixture(h, name)).vehicleId; });
      const f = other.fleet.find((x) => x.vehicle.id === vehicleId);
      expect(f.lastSample.volts).toBeLessThan(3);
      const { statusInputFor, theme, status } = ui();
      const input = statusInputFor(theme.lightTheme, f, { nowS, alerts: [], alertsCheckedAtS: null });
      expect(input.chargeAgeHint).toBe('no battery connected');
      expect(status(input)).toMatchObject({ rule: 'R7d', tone: 'watch', headline: 'The monitor can\'t see a battery' });
    });
  });
});
