/**
 * E46 P2, the engine-start screen (spec A.8.3, A.5, C.4 acceptance):
 *   - the one sentence follows A.8.3's precedence over Normal, Weak, partly recorded, not-a-start and NO_START-with-
 *     weak-false starts, and the dip line appears only beside a Normal or Weak sentence with vMin under the minimum;
 *   - sameInstant is { vMin, |iAtVmin|, tVminMs } exactly when A.5's conditions hold, else null with its caption;
 *     never crankFormula's atDipA (the peak current when iAtVmin is null);
 *   - judged is null in every no-verdict case;
 *   - on the screen: a v1-shaped start (iAtVmin null, iPeak set) prints no "same instant" anywhere and shows the
 *     firmware caption under the formula box; a v2 start passes the pair and the judged window to the stacked graph;
 *     the sections are closed rows on a phone and open in two columns at expanded.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(60_000);

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/supabase', () => ({ supabase: () => null, isCloudConfigured: () => false, signOutCloud: async () => {} }));
jest.mock('../src/lib/sync', () => ({
  fetchCloudWaveform: jest.fn(async () => null),
  syncToCloud: jest.fn(async () => ({ skipped: 'not configured' })),
  isTransportFailure: () => false,
}));
jest.mock('expo-router', () => {
  const params: { current: Record<string, string> } = { current: {} };
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  const nav = { setOptions: jest.fn() };
  return {
    __params: params, __nav: nav,
    useLocalSearchParams: () => params.current,
    useRouter: () => router,
    useNavigation: () => nav,
    useFocusEffect: () => {},
  };
});
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

import * as DB from '../src/db';
import { CFlag, type CrankEvent, type WaveformPoint } from '../src/device/contract';
import { CRANK_FLOOR_V } from '../src/domain/chemistry';
import { crankFormula } from '../src/domain/crankShown';
import { crankVerdict, INRUSH_MS, isWeakCrank, unjudgedDipV } from '../src/domain/crankQuality';
import { FIX, FIXTURE_CRANKS, fixtureStore, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { openVehicleDisclosures, vehicleToggle } from '../test-utils/vehicleDisclosures';
import { withWindow } from '../test-utils/window';
import { layoutFor } from '../src/ui/layout';
import {
  dipLine, judgedFor, NO_LINE_FIRMWARE, NO_LINE_NO_TIME, NO_LINE_REDUCED, NO_PAIR_FORMULA_CAPTION, NO_START_SENTENCE,
  sameInstantFor, startSentence, type StartFacts,
} from '../src/ui/start/startGraph';
import { CrankWaveformChart } from '../src/ui/charts';

const NOW = Math.floor(Date.now() / 1000);

/* ------------------------------------------------------------------ the pure rules */

const facts = (over: Partial<StartFacts> = {}): StartFacts =>
  ({ notAStart: false, partial: false, noStart: false, weak: false, sustained: 10.21, ...over });

describe('the summary sentence (A.8.3 precedence)', () => {
  const cases: [string, StartFacts, RegExp | string | null][] = [
    ['Normal', facts(), /^Normal start\. While the starter turned the engine, the voltage averaged 10\.21 V, above the 9\.6 V minimum\.$/],
    ['Weak', facts({ weak: true, sustained: 9.12 }), /^Weak start\. While the starter turned the engine, the voltage averaged only 9\.12 V, below the 9\.6 V minimum\.$/],
    ['partly recorded', facts({ partial: true, weak: null, sustained: null }), null],
    ['not a start', facts({ notAStart: true }), null],
    ['NO_START with weak === false', facts({ noStart: true, weak: false }), NO_START_SENTENCE],
    ['no verdict (no trace)', facts({ weak: null, sustained: null }), null],
  ];
  it.each(cases)('%s', (_name, f, want) => {
    const s = startSentence(f);
    if (want == null) expect(s).toBeNull();
    else if (typeof want === 'string') expect(s).toBe(want);
    else expect(s).toMatch(want);
    // "averaged ... above" exactly when weak is false and not NO_START; "below" exactly when weak is true.
    expect(/averaged .* above/.test(s ?? '')).toBe(f.weak === false && !f.noStart && !f.partial && !f.notAStart);
    expect(/below/.test(s ?? '')).toBe(f.weak === true && !f.noStart && !f.partial && !f.notAStart);
    expect(s === NO_START_SENTENCE).toBe(f.noStart && !f.partial && !f.notAStart);
  });

  it('the minimum is the constant, never a literal', () => {
    expect(startSentence(facts())).toContain(`${CRANK_FLOOR_V.toFixed(1)} V minimum`);
  });

  it('the dip line: only beside a Normal or Weak sentence, and only when there is an unjudged dip to explain', () => {
    const under = CRANK_FLOOR_V - 1.93;
    expect(dipLine(facts(), under)).toBe(`The brief dip to ${under.toFixed(2)} V as the starter kicked in is expected, and isn't judged.`);
    expect(dipLine(facts({ weak: true, sustained: 9.1 }), under)).not.toBeNull();
    expect(dipLine(facts(), null)).toBeNull();
    expect(dipLine(facts({ noStart: true }), under)).toBeNull();
    expect(dipLine(facts({ partial: true, weak: null, sustained: null }), under)).toBeNull();
    expect(dipLine(facts({ notAStart: true }), under)).toBeNull();
    expect(dipLine(facts({ weak: null, sustained: null }), under)).toBeNull();
  });
});

/** A clean trace whose sample at 12 ms is the dip: 7.67 V at -871 A. */
const TRACE: WaveformPoint[] = [
  { tMs: -20, volts: 12.43, amps: -1 }, { tMs: 0, volts: 11.2, amps: -300 }, { tMs: 12, volts: 7.67, amps: -871 },
  { tMs: 60, volts: 9.9, amps: -600 }, { tMs: 200, volts: 10.3, amps: -350 }, { tMs: 500, volts: 10.4, amps: -300 },
  { tMs: 900, volts: 13.9, amps: 20 },
];
const V2 = { vMin: 7.67, iAtVmin: -871, tVminMs: 12, tCatchMs: 850 };
const OK = { formulaRefused: false, currentMark: null, clipped: false };

describe('sameInstant and judged (A.5)', () => {
  it('a v2 start whose trace agrees: exactly { vMin, |iAtVmin|, tVminMs }', () => {
    expect(sameInstantFor(V2, TRACE, facts(), OK)).toEqual({ sameInstant: { volts: 7.67, amps: 871, tMs: 12 }, noLineReason: null });
  });

  it('never the peak current: a v1-shaped start (iAtVmin null, iPeak set) has no pair, though crankFormula has an atDipA', () => {
    const v1 = { vRest: 12.43, vMin: 7.67, iPeak: -942, iAtVmin: null, tVminMs: null, rInt: null, flags: 0 } as unknown as CrankEvent;
    expect(crankFormula(v1)!.atDipA).toBe(942);
    expect(sameInstantFor(v1, TRACE, facts(), OK)).toEqual({ sameInstant: null, noLineReason: NO_LINE_FIRMWARE });
  });

  it('null for partial, not a start, NO_START, a refused formula, no time for the dip, a marked or clipped current', () => {
    for (const f of [facts({ partial: true }), facts({ notAStart: true }), facts({ noStart: true })]) {
      expect(sameInstantFor(V2, TRACE, f, OK).sameInstant).toBeNull();
    }
    expect(sameInstantFor(V2, TRACE, facts(), { ...OK, formulaRefused: true }).sameInstant).toBeNull();
    expect(sameInstantFor({ ...V2, tVminMs: null }, TRACE, facts(), OK)).toEqual({ sameInstant: null, noLineReason: NO_LINE_NO_TIME });
    const marked = sameInstantFor(V2, TRACE, facts(), { ...OK, currentMark: 'not a measurement (ground test window)' });
    expect(marked.sameInstant).toBeNull();
    expect(marked.noLineReason).toContain('not a measurement (ground test window)');
    expect(sameInstantFor(V2, TRACE, facts(), { ...OK, clipped: true }).sameInstant).toBeNull();
  });

  it('a failed sample check (a decimated trace off the event) gives no pair and says the graph is a reduced copy', () => {
    const offV = TRACE.map((p) => (p.tMs === 12 ? { ...p, volts: 7.67 + 0.06 } : p));
    expect(sameInstantFor(V2, offV, facts(), OK)).toEqual({ sameInstant: null, noLineReason: NO_LINE_REDUCED });
    // |a| - |iAtVmin| over max(5 A, 1 %): 871 A allows 8.71 A.
    const offA = TRACE.map((p) => (p.tMs === 12 ? { ...p, amps: -871 - 9 } : p));
    expect(sameInstantFor(V2, offA, facts(), OK).sameInstant).toBeNull();
    const withinA = TRACE.map((p) => (p.tMs === 12 ? { ...p, amps: -871 - 8 } : p));
    expect(sameInstantFor(V2, withinA, facts(), OK).sameInstant).toEqual({ volts: 7.67, amps: 871, tMs: 12 });
    expect(sameInstantFor(V2, [], facts(), OK)).toEqual({ sameInstant: null, noLineReason: NO_LINE_REDUCED });
  });

  it('judged: from INRUSH_MS after the dip to the catch, with the sustained mean; null in every no-verdict case', () => {
    expect(judgedFor(V2, TRACE, facts())).toEqual({ fromMs: 12 + INRUSH_MS, toMs: 850, avgV: 10.21 });
    // No catch time (or no dip time): crankQuality's window would run to the end of the trace, the 900 ms charge sample
    // included, so there is no judged bracket whatever mean is passed (crankVerdict; E46 P2 review).
    expect(judgedFor({ ...V2, tCatchMs: null }, TRACE, facts())).toBeNull();
    expect(judgedFor({ ...V2, tVminMs: null }, TRACE, facts())).toBeNull();
    for (const f of [facts({ partial: true }), facts({ notAStart: true }), facts({ noStart: true }), facts({ weak: null, sustained: null })]) {
      expect(judgedFor(V2, TRACE, f)).toBeNull();
    }
    expect(judgedFor(V2, null, facts())).toBeNull();
  });
});

describe('unjudgedDipV (crankQuality.ts owns the floor comparison)', () => {
  const ev = (over: object = {}) => ({ ...FIXTURE_CRANKS[1], flags: 0, ...V2, ...over }) as unknown as CrankEvent;
  it('the dip under the minimum of a start crankVerdict judged, Normal or Weak', () => {
    expect(crankVerdict(ev(), TRACE).weak).toBe(false);
    expect(unjudgedDipV(ev(), TRACE)).toBe(V2.vMin);
    const low = TRACE.map((p) => ({ ...p, volts: Math.min(p.volts, CRANK_FLOOR_V - 0.5) }));
    expect(crankVerdict(ev(), low).weak).toBe(true);
    expect(unjudgedDipV(ev(), low)).toBe(V2.vMin);
  });
  it('null when the dip is at or over the minimum, or is not a number', () => {
    for (const vMin of [CRANK_FLOOR_V, CRANK_FLOOR_V + 0.2, NaN]) expect(unjudgedDipV(ev({ vMin }), TRACE)).toBeNull();
  });
  it('null for every start with no verdict, so it never stands in for one: no trace, no phase timing, partly recorded', () => {
    expect(unjudgedDipV(ev(), null)).toBeNull();
    expect(unjudgedDipV(ev({ tVminMs: null }), TRACE)).toBeNull();
    expect(unjudgedDipV(ev({ tCatchMs: null }), TRACE)).toBeNull();
    // isWeakCrank does answer for that last one (the pill); the dip line follows crankVerdict, as the sentence does.
    expect(isWeakCrank(ev({ tCatchMs: null }), TRACE)).not.toBeNull();
  });
});

describe('no phase timing: no "while the starter turned" figure (crankVerdict, D1)', () => {
  // The v1 record the screen tests use: no current at the dip, no phase times. Its whole-trace mean (11.13 V) includes
  // the 900 ms charge sample at 13.9 V; the cranking samples (60, 200, 500 ms) average 10.20 V.
  const v1 = { ...FIXTURE_CRANKS[1], vRest: 12.5, vMin: 8, iPeak: -800, iAtVmin: null, tVminMs: null, tCatchMs: null, flags: 0 } as unknown as CrankEvent;
  it('crankVerdict withholds, so the sentence, the dip line and the judged bracket are all absent', () => {
    expect(crankVerdict(v1, TRACE)).toEqual({ weak: null, sustained: null });
    const cv = crankVerdict(v1, TRACE);
    const f = facts({ weak: cv.weak, sustained: cv.sustained });
    expect(startSentence(f)).toBeNull();
    expect(unjudgedDipV(v1, TRACE)).toBeNull();
    expect(dipLine(f, v1.vMin)).toBeNull();
    expect(judgedFor(v1, TRACE, f)).toBeNull();
  });
  it('a v2 start with no catch (not flagged NO_START) gets no sentence either; NO_START still gets its own', () => {
    const noCatch = { ...v1, iAtVmin: -700, tVminMs: 12, tCatchMs: null } as CrankEvent;
    const cv = crankVerdict(noCatch, TRACE);
    expect(cv).toEqual({ weak: null, sustained: null });
    expect(startSentence(facts({ weak: cv.weak, sustained: cv.sustained }))).toBeNull();
    expect(startSentence(facts({ noStart: true, weak: cv.weak, sustained: cv.sustained }))).toBe(NO_START_SENTENCE);
  });
});

/* ------------------------------------------------------------------ the screen */

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
async function settle() {
  for (let i = 0; i < 10; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}
let tree: ReactTestRenderer | null = null;
async function mount(id: string): Promise<ReactTestRenderer> {
  require('expo-router').__params.current = { id };
  fixtureStore.setState({ transport: null });
  const C = require('../src/app/crank/[id]').default;
  await act(async () => { tree = TestRenderer.create(<C />); });
  await settle();
  return tree!;
}
const flat = (r: ReactTestRenderer) => textOf(r.toJSON()).replace(/\s+/g, ' ');
const chartProps = (r: ReactTestRenderer) => r.root.findAllByType(CrankWaveformChart)[0]?.props;

const V2_SEQ = 41;
const V1_SEQ = 42;
const NOSTART_SEQ = 43;

beforeAll(async () => {
  require('../src/app/crank/[id]');
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
  // No bucketMs / prePoints: the stored trace keeps its own times (DB.getWaveform re-times a bucketed one).
  const base = { ...FIXTURE_CRANKS[1], bucketMs: null, prePoints: null };
  await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, [
    { ...base, seq: V2_SEQ, epochS: NOW - 3 * 86400, vRest: 12.43, vMin: 7.67, iPeak: -942, iAtVmin: -871, tVminMs: 12, tCatchMs: 850 },
    // v1: no current at the dip, no phase times; the peak current is set.
    { ...base, seq: V1_SEQ, epochS: NOW - 2 * 86400, vRest: 12.43, vMin: 7.67, iPeak: -942, iAtVmin: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null },
    // NO_START whose sustained voltage holds up (isWeakCrank false): "No start", never "Normal".
    { ...base, seq: NOSTART_SEQ, epochS: NOW - 1 * 86400, vRest: 12.43, vMin: 7.67, iPeak: -942, iAtVmin: -871, tVminMs: 12, tCatchMs: null, flags: CFlag.NO_START },
  ] as any);
  for (const seq of [V2_SEQ, V1_SEQ, NOSTART_SEQ]) await DB.saveWaveform(FIX.deviceId, seq, TRACE);
}, 180_000);

afterEach(async () => {
  if (tree) { const r = tree; tree = null; await act(async () => { r.unmount(); }); }
  jest.clearAllTimers();
});
afterAll(() => { jest.useRealTimers(); });

describe('the engine-start screen', () => {
  it('sets the title "Engine start" (copy row 2)', async () => {
    const nav = require('expo-router').__nav;
    nav.setOptions.mockClear();
    await mount(`${FIX.deviceId}:${V2_SEQ}`);
    expect(nav.setOptions).toHaveBeenCalledWith({ title: 'Engine start' });
  });

  it('a v2 start: the stacked graph gets the monitor\'s own pair, the judged window, L.chart.crank* and the measured width', async () => {
    const r = await mount(`${FIX.deviceId}:${V2_SEQ}`);
    const p = chartProps(r);
    const L = layoutFor(390, 844);
    expect(p.layout).toBe('stacked');
    expect(p.sameInstant).toEqual({ volts: 7.67, amps: 871, tMs: 12 });
    expect(p.sameInstant.amps).not.toBe(942);
    expect(p.judged).toEqual({ fromMs: 12 + INRUSH_MS, toMs: 850, avgV: expect.any(Number) });
    expect(p.noLineReason).toBeNull();
    expect(p.width).toBe(L.innerWidth('detail'));
    expect(p.panelHeights).toEqual({ voltage: L.chart.crankVoltage, current: L.chart.crankCurrent, gap: L.chart.crankGap });
    const text = flat(r);
    expect(text).toContain('7.67 V · 871 A at the same instant');
    expect(text).toMatch(/Normal start\. While the starter turned the engine, the voltage averaged \d+\.\d\d V, above the 9\.6 V minimum\. The brief dip to 7\.67 V as the starter kicked in is expected, and isn't judged\./);
    // C.0, no vacuous absence: the caption lives in "How this was measured", closed on a phone, so open it first and
    // prove it is open (the formula box) before asserting the v1 caption is not there.
    await openVehicleDisclosures(r);
    await settle();
    const opened = flat(r);
    expect(opened).toContain('R = ΔV / ΔI');
    expect(opened).not.toContain(NO_PAIR_FORMULA_CAPTION);
    expect(opened).toContain('mean while cranking');
    // E46 QA defect 18: the lowest point is not judged, so it takes no verdict colour; the judged figure, Sustained, does.
    const stat = (label: string) => r.root.findAll((n) => n.props?.label === label && 'value' in n.props)[0].props;
    const { lightTheme } = require('../src/ui/theme');
    expect(stat('Lowest').color).toBeUndefined();
    expect(stat('Sustained').color).toBe(lightTheme.goodText);
  });

  it('a v1-shaped start: no "same instant" anywhere on the screen, opened, and the firmware caption under the formula box', async () => {
    const r = await mount(`${FIX.deviceId}:${V1_SEQ}`);
    // The closed Voltage row says the lowest voltage only: no whole-trace "sustained" figure (crankVerdict).
    const closed = flat(r);
    expect(closed).toContain('Lowest 7.67 V');
    expect(closed).not.toMatch(/· sustained/);
    await openVehicleDisclosures(r);
    await settle();
    const text = flat(r);
    expect(text).toContain('R = ΔV / ΔI');
    expect(text).toContain(NO_PAIR_FORMULA_CAPTION);
    // E46 QA defect 18: no phase timing, no verdict from crankVerdict - neither tile takes a verdict colour.
    const stat = (label: string) => r.root.findAll((n) => n.props?.label === label && 'value' in n.props)[0].props;
    expect([stat('Lowest').color, stat('Sustained').color]).toEqual([undefined, undefined]);
    expect(text).not.toMatch(/same instant/i);
    expect(text).not.toContain('942 A at the same');
    const p = chartProps(r);
    expect(p.sameInstant).toBeNull();
    expect(p.noLineReason).toBe(NO_LINE_FIRMWARE);
    // No phase timing: crankVerdict withholds, so no "averaged" sentence, no judged bracket and no figure in the chart's
    // spoken label (its whole-trace mean, 11.13 V, includes the alternator charge at 900 ms).
    expect(text).not.toContain('While the starter turned');
    expect(text).not.toMatch(/averaged/);
    expect(p.judged).toBeNull();
    expect(String(p.accessibilityLabel ?? '')).not.toMatch(/averaged|11\.1\d/);
    // Opened, the Sustained figure (the mean the pill was reached on) does not call itself a cranking mean.
    expect(text).toContain('mean to the end of the trace, not only cranking');
    expect(text).not.toContain('mean while cranking');
    // The caption sits under the formula box, inside "How this was measured".
    const at = (s: string) => text.indexOf(s);
    expect(at(NO_PAIR_FORMULA_CAPTION)).toBeGreaterThan(at('R = ΔV / ΔI'));
  });

  it('a NO_START start whose sustained voltage holds: "No start", no Normal sentence, no pair, no judged window', async () => {
    const r = await mount(`${FIX.deviceId}:${NOSTART_SEQ}`);
    await openVehicleDisclosures(r);
    await settle();
    const text = flat(r);
    expect(text).toContain(NO_START_SENTENCE);
    expect(text).not.toContain('Normal start');
    expect(text).not.toContain("isn't judged");
    expect(r.root.findAll((n) => n.props?.label === 'Normal')).toHaveLength(0);
    const p = chartProps(r);
    expect(p.sameInstant).toBeNull();
    expect(p.judged).toBeNull();
  });

  it('a read that throws says "Couldn\'t load this start." (A.6), never "not found"', async () => {
    const spy = jest.spyOn(DB, 'getCrank').mockRejectedValueOnce(new Error('database is locked'));
    try {
      const r = await mount(`${FIX.deviceId}:${V2_SEQ}`);
      const text = flat(r);
      expect(text).toContain("Couldn't load this start.");
      expect(text).not.toContain('not found');
      expect(r.root.findAll((n) => typeof n.type === 'string' && n.props?.testID === 'crank-failed')).toHaveLength(1);
    } finally { spy.mockRestore(); }
    // A start that is really missing still says so: the failed state is only for a read that threw.
    const missing = await mount(`${FIX.deviceId}:9999`);
    expect(flat(missing)).toContain('Crank event not found.');
    expect(flat(missing)).not.toContain("Couldn't load");
  });

  it('on a phone the four sections are closed rows; their content is there once opened', async () => {
    const r = await mount(`${FIX.deviceId}:2`);
    for (const id of ['crank-measured-toggle', 'crank-voltage-toggle', 'crank-current-toggle', 'crank-timing-toggle']) {
      expect([id, vehicleToggle(r, id)?.props.accessibilityState.expanded]).toEqual([id, false]);
    }
    const closed = flat(r);
    expect(closed).not.toContain('R = ΔV / ΔI');
    expect(closed).not.toContain('Rest, before');
    expect(closed).toContain('Share graph and data');
    expect(r.root.findAll((n) => typeof n.type === 'string' && n.props?.testID === 'crank-columns')).toHaveLength(0);
    await openVehicleDisclosures(r);
    await settle();
    const opened = flat(r);
    expect(opened).toContain('R = ΔV / ΔI');
    expect(opened).toContain('Rest, before');
    expect(opened).toContain('Peak draw');
    expect(opened).toContain('Engine caught');
    expect(opened).toContain('The monitor samples terminal voltage');
    expect(opened).not.toContain('The board samples');
    // A.2.2 order: the graph, Share, How this was measured, then Voltage / Current / What happened.
    const at = (s: string) => opened.indexOf(s);
    expect(at('Share graph and data')).toBeLessThan(at('How this was measured'));
    expect(at('How this was measured')).toBeLessThan(at('Rest, before'));
    expect(at('Rest, before')).toBeLessThan(at('Peak draw'));
    expect(at('Peak draw')).toBeLessThan(at('Engine caught'));
  });

  it('QA pass 2: at expanded the two columns are balanced - How this was measured, Voltage, Current left; What happened right', async () => {
    await withWindow(1032, 1376, async () => {
      const r = await mount(`${FIX.deviceId}:2`);
      const cols = r.root.findAll((n) => typeof n.type === 'string' && n.props?.testID === 'crank-columns');
      expect(cols).toHaveLength(1);
      const halves = (cols[0].children as any[]).filter((c) => typeof c !== 'string');
      expect(halves).toHaveLength(2);
      const has = (half: any, id: string) => half.findAll((n: any) => n.props?.testID === id).length > 0;
      // Was: How this was measured (closed, ~100 pt) alone on the left, the three open sections on the right
      // (~1,550 pt), so the iPad's left half was empty for most of the page (ipad13-light-start-luke-1, -2).
      for (const id of ['crank-measured-toggle', 'crank-voltage-toggle', 'crank-current-toggle']) expect([id, has(halves[0], id)]).toEqual([id, true]);
      expect(has(halves[0], 'crank-timing-toggle')).toBe(false);
      expect(has(halves[1], 'crank-timing-toggle')).toBe(true);
      for (const id of ['crank-measured-toggle', 'crank-voltage-toggle', 'crank-current-toggle']) expect([id, has(halves[1], id)]).toEqual([id, false]);
      // How this was measured stays closed and one tap away (Chris: no jargon in the default view).
      expect(vehicleToggle(r, 'crank-measured-toggle').props.accessibilityState.expanded).toBe(false);
    });
  });

  it('QA pass 2: the At-the-dip tile says "at the same instant as the lowest voltage", not "Vmin"; the tiles keep three decimals', async () => {
    await withWindow(1032, 1376, async () => {
      const r = await mount(`${FIX.deviceId}:2`);
      const text = flat(r);
      expect(text).toContain('at the same instant as the lowest voltage');
      expect(text).not.toContain('same instant as Vmin');
      // The judges check the formula's arithmetic from these tiles, so their precision stays at three decimals.
      expect(text).toContain('12.620');   // Rest, before
      expect(text).toContain('9.900');    // Lowest
      expect(text).toContain('2.720');    // Sag
    });
  });

  it('at expanded the sections are open, in two columns, and stay open across a resize to a phone', async () => {
    await withWindow(1032, 1376, async () => {
      const r = await mount(`${FIX.deviceId}:2`);
      expect(r.root.findAll((n) => typeof n.type === 'string' && n.props?.testID === 'crank-columns')).toHaveLength(1);
      for (const id of ['crank-voltage-toggle', 'crank-current-toggle', 'crank-timing-toggle']) {
        expect([id, vehicleToggle(r, id)?.props.accessibilityState.expanded]).toEqual([id, true]);
      }
      // RE-PINNED by E46 QA defect 8 (was: crank-measured-toggle open at expanded, as A.8.3 had it): "How this was
      // measured" is closed at every width, so the default view carries no Vmin / ADC / CDR jargon. It is one tap away.
      expect(vehicleToggle(r, 'crank-measured-toggle').props.accessibilityState.expanded).toBe(false);
      expect(flat(r)).not.toContain('R = ΔV / ΔI');
      await act(async () => { vehicleToggle(r, 'crank-measured-toggle').props.onPress(); });
      await settle();
      expect(flat(r)).toContain('R = ΔV / ΔI');
      const L = layoutFor(1032, 1376);
      expect(chartProps(r).width).toBe(L.innerWidth('detail'));
      expect(chartProps(r).panelHeights).toEqual({ voltage: 260, current: 170, gap: 8 });
      const { setWindow } = require('../test-utils/window');
      await act(async () => { setWindow(834, 1194); });
      await settle();
      expect(r.root.findAll((n) => typeof n.type === 'string' && n.props?.testID === 'crank-columns')).toHaveLength(0);
      expect(vehicleToggle(r, 'crank-measured-toggle').props.accessibilityState.expanded).toBe(true);
    });
  });
});
