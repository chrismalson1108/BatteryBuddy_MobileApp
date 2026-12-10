/**
 * The highest-risk screens, actually rendered.
 *
 * ⚠️ A GREEN SUITE COULD NOT SEE A SCREEN (W2-042). No test imported any of the
 * route files, so a screen that threw on open - an unbound field, a read of
 * `batteries[0]` on an empty array - passed tsc and jest and crashed on
 * Chris's phone, which was the only place anyone could find out. These
 * render the screens most likely to break against one populated fixture
 * (test-utils/storeFixture.ts) and assert they produce a tree, plus the few
 * sentences whose presence or absence IS the fix:
 *
 *   - vehicle: the LiveCard does not accuse the car of a 97 mA drain on a board
 *     whose current channel was never zeroed (appB:APP-CURRENT) - and DOES on
 *     a zeroed one, so the assertion can fail;
 *   - connect: no "simulated monitors" copy (appB:APP-ID item 6);
 *   - diagnostics: a 'Last reset' row that refuses to interpret firmware
 *     0.25.0's byte, and names a task watchdog on 0.27.0 (appB:APP-RESET);
 *   - crank: no CCA implied for a crank with no temperature (W2-091);
 *   - fleet tab: a database that would not open is a card with a Retry, not
 *     "No vehicles yet" (W2-056, appA:APP-15);
 *   - vehicle, again: a sync that missed traces says so (APP-11), a rectified
 *     park integral is never banded 'Too high' while a net one can be
 *     (W2-085), a charging current is not "drawing", and a fault restart is
 *     named while reconnecting (APP-RESET item 3).
 *
 * This is a smoke test, not a substitute for opening the screens on a phone:
 * the mocks below stand in for the router, the radio and the cloud.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

// ⚠️ A COLD TRANSFORM CACHE TOOK THE WHOLE FILE DOWN. Requiring the first
// route pulls in and Babel-transforms the screen tree (about 8 s after
// `npm ci`, under `--no-cache`, or on a fresh CI box), which overran Jest's
// 5 s default; the timed-out render kept running into the next test and
// every later one failed. The modules are now pre-required in beforeAll
// (ROUTES below, with its own budget), and this ceiling is the backstop so a
// slow machine fails on a real hang rather than on the transformer.
jest.setTimeout(60_000);

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/supabase', () => ({
  supabase: () => null,
  isCloudConfigured: () => false,
  signOutCloud: async () => {},
}));
jest.mock('../src/lib/sync', () => ({
  fetchCloudWaveform: jest.fn(async () => null),
  syncToCloud: jest.fn(async () => ({ skipped: 'not configured' })),
  isTransportFailure: () => false,
}));
jest.mock('expo-router', () => {
  const R = require('react');
  const params: { current: Record<string, string> } = { current: {} };
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    __params: params,
    __router: router,
    useLocalSearchParams: () => params.current,
    useRouter: () => router,
    useNavigation: () => ({ setOptions: () => {} }),
    useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]),
    Stack: Object.assign(({ children }: any) => children ?? null, { Screen: () => null }),
    Link: ({ children }: any) => children ?? null,
  };
});
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));
jest.mock('expo-location', () => ({}));
jest.mock('react-native-maps', () => ({}));
jest.mock('expo-camera', () => ({}));
jest.mock('expo-file-system', () => ({}));
jest.mock('expo-sharing', () => ({}));
// The fleet tab reads insets; the library ships this mock for exactly that.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

import { Alert } from 'react-native';
import { isFullVehicleScreen, openVehicleDisclosures, vehicleToggle } from '../test-utils/vehicleDisclosures';
import * as DB from '../src/db';
import { CFlag, TFlag } from '../src/device/contract';
import {
  FIX, fixtureStore, fixtureTelemetry, fixtureTransport, patchFixtureDevice, resetFixture, seedDatabase,
} from '../test-utils/storeFixture';
import { fakeRawState } from '../test-utils/fakeTransport';
import type { VehicleSummary } from '../src/state/store';
import { parkedCurrentText } from '../src/domain/vehicleView';

const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };

/** Every string in the rendered tree, joined - what a person could read. */
function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}

/** Let effects that read SQLite or the fake transport settle. */
async function settle() {
  for (let i = 0; i < 8; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}

/** Every renderer still mounted, so afterEach can tear down all of them. */
const mounted = new Set<ReactTestRenderer>();

async function unmountAll() {
  for (const r of [...mounted]) {
    mounted.delete(r);
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { r.unmount(); });
  }
}

/**
 * ⚠️ THE RENDERER IS LOCAL TO THE CALL. It used to live in one module-level
 * `let`, so a render that outlived its test (a timeout) was read - or
 * overwritten - by the next test, and one failure became ten. Anything left
 * from an earlier test is unmounted before this one mounts.
 */
async function render(el: React.ReactElement, { collapsed = false } = {}): Promise<{ tree: ReactTestRenderer; text: string }> {
  await unmountAll();
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(el); });
  const r = tree as ReactTestRenderer | null;
  if (r) mounted.add(r);
  await settle();
  if (r && !collapsed) { await openVehicleDisclosures(r); await settle(); }
  const json = r ? r.toJSON() : null;
  expect(json).not.toBeNull();
  return { tree: r!, text: textOf(json) };
}

/** Every route this file renders, required once up front (see the header). */
const ROUTES = [
  '../src/app/vehicle/[id]',
  '../src/app/diagnostics',
  '../src/app/connect',
  '../src/app/commission',
  '../src/app/crank/[id]',
  '../src/app/history/[id]',
  '../src/app/(tabs)/trips',
  '../src/app/(tabs)/index',
  '../src/app/problems',
  '../src/app/rests/[id]',
  '../src/app/rest/[id]',
];

beforeAll(async () => {
  // Charged here, under its own budget, rather than to the first test.
  for (const m of ROUTES) require(m);
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
}, 180_000);

beforeEach(() => { resetFixture(); setParams({}); });

afterEach(async () => {
  // Unmounting clears each screen's own intervals (diagnostics polls every 5 s).
  await unmountAll();
  jest.clearAllTimers();
});

afterAll(() => { jest.useRealTimers(); });

describe('vehicle/[id]', () => {
  const Screen = () => require('../src/app/vehicle/[id]').default;

  it('renders, and the LiveCard does not accuse the car on an unzeroed board', async () => {
    setParams({ id: FIX.vehicleId });
    const V = Screen();
    const { text } = await render(<V />);
    expect(text).toContain('Right now');
    expect(text).not.toContain('drawing with everything off');
    expect(text).toContain('never been zeroed');
    // RE-PINNED by E52 (OPEN_WORK.md, Chris 2026-12-05): the fixture's 97 mA parked draw is no longer shown
    // (isParkedQuietCurrent); the reason is, in its place.
    expect(text.replace(/\s+/g, ' ')).toContain(parkedCurrentText());
    expect(text).not.toMatch(/instant reading/);
    // B4.1 (TEM-5): a reading that IS shown (a parked load of 800 mA, a light left on) is the instant reading with the
    // unzeroed band, not a verdict.
    fixtureStore.setState({ telemetry: fixtureTelemetry({ amps: -0.8 }) });
    const { text: load } = await render(<V />);
    expect(load).not.toContain('drawing with everything off');
    expect(load.replace(/\s+/g, ' ')).toMatch(/instant reading, 800 mA ± [\d.]+ m?A out of the battery \(not a verdict\)/);
  });

  it('build 45: the Charge gauge reads the live voltage when nothing is measured, and says it is an estimate', async () => {
    fixtureStore.setState({
      liveSoc: { ...(fixtureStore.getState().liveSoc as object), anchored: false, soc: 0.5 } as any,
      telemetry: { ...(fixtureStore.getState().telemetry as object), volts: 12.61, amps: -0.097 } as any,
    });
    setParams({ id: FIX.vehicleId });
    const V = Screen();
    const { text } = await render(<V />);
    // RE-PINNED (plan B3.2, SOC-8): the voltage tier carries its settling bound. This fixture's summary has
    // no chargeInputs (fleetCharge chargeInputsFor builds them from the log), which is the unknown-stop case:
    // the reading is taken as 65 min after the stop - a 313 mV bound - and the percentage is withheld, with
    // the tier's label and the reason. Before B3.2 this asserted a bare "≈N%" from a voltage that reads high
    // for hours after a drive. The known-stop case is the next test.
    expect(text).toContain('estimate, reads high');
    expect(text).toContain('engine-off time unknown');
    expect(text).toContain('Estimated from 12.61 V while parked');
    // RE-PINNED (OPEN_WORK E40, Chris 2026-11-11: "It should always be showing the latest SOC"). This asserted "Not
    // shown: the range is wider than the Rough bar": the percentage withheld, '—' on the dial. E40 applies E12's rule
    // to charge: a figure withheld for width alone shows its number with its range beside it, its tier still Withheld
    // and the same reason stated. A withheld figure with NO number is still '—' (the B4.1 test below).
    // RE-PINNED (OPEN_WORK E59, Chris 2026-12-09: "I said get rid of these"): was "Shown only with its range: ...", untrue once the range left the number's side.
    expect(text).toContain('Worse than Rough: the range is wider than the Rough bar');
    expect(text).not.toContain('Shown only with its range');
    // E46 P1a (spec A.8.2 "Under State of charge: chargeWords, then the age hint. Plain words first"): the plain words
    // now sit between the number and its range; the range is still beside the number at Glance (E40).
    // RE-PINNED (OPEN_WORK E56, Chris 2026-12-09: "Get rid of the wide range part"): the words "<words> (wide range)"
    // sat between the number and its range. A wide figure has no words now (My Vehicles never printed them), and the
    // status line no longer says "State of charge has a wide range". The range is still beside the number (E40).
    // RE-PINNED (OPEN_WORK E59, Chris 2026-12-09, of "40–100% · last rest, 2 days ago": "I said get rid of these"): no
    // range beside the number either. The number and its age stay; the range is under "How sure is this?" (Withheld,
    // Range N–M%), as a wide health figure's has been since E21.
    const flatText = text.replace(/\s+/g, ' ');
    expect(flatText).toMatch(/State of charge \d+% estimate, reads high · engine-off time unknown \(taken as 65 min\)/);
    expect(flatText).toMatch(/How sure is this\? State of charge Withheld Range \d+–\d+%/);
    expect(flatText.split('How sure is this?')[0]).not.toMatch(/\d+–\d+%/);
    expect(text).not.toMatch(/wide range/i);
  });

  it('B3.2 review: the methods panel\'s phone row is the SOC-7 count, never the legacy fields (alerts only, D51)', async () => {
    // The fixture's live state is legacy-anchored at 78 % with no count: the row has no phone value.
    setParams({ id: FIX.vehicleId });
    let V = Screen();
    let { text } = await render(<V />);
    expect(text).toContain('Coulomb counting');
    expect(text).not.toContain('Coulomb counting (phone)');
    // With an anchored count the row is the count.
    const est = require('../src/domain/estimation') as typeof import('../src/domain/estimation');
    fixtureStore.setState({
      liveSoc: { ...(fixtureStore.getState().liveSoc as object), count: { ...est.emptyPhoneCount(), anchored: true, soc: 0.66, anchorKind: 'seed12h' } } as any,
    });
    V = Screen();
    ({ text } = await render(<V />));
    expect(text).toContain('Coulomb counting (phone)');
  });

  it('B3.2 review: the summary\'s engine stop reaches the gauge - a parked reading 14 h after the stop is quoted with its hours', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const base = (fixtureStore.getState().fleet as VehicleSummary[])[0];
    fixtureStore.setState({
      liveSoc: { ...(fixtureStore.getState().liveSoc as object), anchored: false, soc: 0.5 } as any,
      telemetry: { ...(fixtureStore.getState().telemetry as object), volts: 12.61, amps: -0.097, tempC: 21 } as any,
      fleet: [{ ...base, chargeInputs: { stop: { stopS: nowS - 14 * 3600, asOfS: nowS - 60 }, board: null, cal: null } }],
    });
    setParams({ id: FIX.vehicleId });
    const V = Screen();
    const { text } = await render(<V />);
    expect(text).toContain('reads high · 14h after engine off');
    expect(text).not.toContain('engine-off time unknown');
  });

  it('RE-PINNED by B4.1 (plan TEM-5): a zeroed board is not accused either - the live card gives the instant reading with its band, not a verdict', async () => {
    // This used to assert that a zeroed board DID print "drawing with
    // everything off" (the control for the test above). Plan B4.1: "LiveCard
    // shows 'instant reading, N mA (not a verdict)' with the band. It has no
    // colour and no 'drawing with everything off' claim" - the one parked-draw
    // verdict is parkedDraw's. The control now is that the caveat CHANGES with
    // the zero (so the first test's 'never been zeroed' can fail) and the
    // instant line is rendered (so 'not.toContain' cannot pass on an empty card).
    patchFixtureDevice({ zeroed: 1 });
    // RE-PINNED by E52: a parked load of 800 mA, since the fixture's 97 mA parked draw is no longer shown.
    fixtureStore.setState({ telemetry: fixtureTelemetry({ amps: -0.8 }) });
    setParams({ id: FIX.vehicleId });
    const V = Screen();
    const { text } = await render(<V />);
    const flat = text.replace(/\s+/g, ' ');
    expect(flat).not.toContain('drawing with everything off');
    expect(flat).toMatch(/instant reading, 800 mA ± [\d.]+ m?A out of the battery \(not a verdict\)/);
    expect(flat).not.toContain('never been zeroed');
    expect(flat).toContain('the zero temperature was not recorded');
  });
});

describe('diagnostics', () => {
  const Screen = () => require('../src/app/diagnostics').default;

  it("renders 'Last reset' and refuses to interpret 0.25.0's reset byte", async () => {
    const D = Screen();
    const { text } = await render(<D />);
    expect(text).toContain('Last reset');
    // Code 6 from a board before 0.26.0 is not a reset cause (resetReasonLabel).
    expect(text).toContain('not reported (firmware before 0.26)');
    expect(text).not.toContain('task watchdog');
    expect(text).toContain('Lifetime restarts');
    expect(text).toContain('RAM summary slots');
    expect(text).toContain('Waveforms kept on flash');
    expect(text).toContain('never been zeroed');
    // 0.25.0: the board's SoC uses its older line, so the caption must not
    // claim the two sides share a curve.
    expect(text).not.toContain('same curve');
    expect(text).toContain('CDR straight line');
  });

  it('names a task-watchdog reset on firmware that reports one', async () => {
    fixtureStore.setState({ transport: fixtureTransport({ firmware: '0.27.0', lastErrorCode: 6 }) });
    const D = Screen();
    const { text } = await render(<D />);
    expect(text).toContain('task watchdog');
    // Re-pinned from 'main loop was blocked': firmware subscribes BOTH loop()
    // (main.cpp enableLoopWDT) and the sampler task (Sampler.cpp
    // esp_task_wdt_add) to the 10 s watchdog, so either can have hung.
    // Re-pinned again: the watchdog also watches the core-0 idle task (sdkconfig
    // CHECK_IDLE_TASK_CPU0), so the sentence names all three.
    expect(text).toContain('the main loop, the sampler task, or the core-0 idle task');
  });

  // The board's own SOH is labelled as the model that produced it, and only
  // firmware KNOWN to be 0.28+ earns the ratio-model label without a caveat.
  // An unparseable version (or one not read yet) may be a 0.25.0 board's CDR
  // formula behind a gate that fails open, so it gets neutral wording and the
  // comparison-only caveat (cross:X-02).
  const withSoh = (firmware: string) => {
    const tel = fixtureStore.getState().telemetry;
    fixtureStore.setState({
      transport: fixtureTransport({ firmware }),
      telemetry: { ...tel, soh: 1.0, flags: tel.flags | TFlag.SOH_VALID },
    });
  };

  it('does not call an unknown firmware\'s SOH the ratio model', async () => {
    withSoh('dev-build');
    const D = Screen();
    const { text } = await render(<D />);
    expect(text).toContain('Device SOH');
    expect(text).toContain('100.0 %');
    expect(text).not.toContain('ratio model');
    expect(text).not.toContain('linear model');
    expect(text).toContain('Shown for comparison only');
  });

  // ⚠️ RE-PINNED (OPEN_WORK.md E8, firmware 0.40.0): the app's health is now
  // linear, 2 - R25/R_new, so a 0.28-0.39 board's ratio is no longer the app's
  // formula and is captioned as a comparison; only 0.40+ earns the bare label.
  it('0.28.0 is the ratio model, captioned as reading higher than the app', async () => {
    withSoh('0.28.0');
    const D = Screen();
    const { text } = await render(<D />);
    expect(text).toContain('ratio model');
    expect(text).not.toContain('linear model');
    expect(text).toContain('Shown for comparison only');
    expect(text).toContain('reads higher than the app');
  });

  it('control: 0.39.0 is still the ratio model', async () => {
    withSoh('0.39.0');
    const D = Screen();
    const { text } = await render(<D />);
    expect(text).toContain('ratio model');
    expect(text).toContain('Shown for comparison only');
  });

  it('control: 0.40.0 earns the linear-model label and no caveat', async () => {
    withSoh('0.40.0');
    const D = Screen();
    const { text } = await render(<D />);
    expect(text).toContain('linear model');
    expect(text).not.toContain('ratio model');
    expect(text).not.toContain('Shown for comparison only');
    // Code review (E8): the learned-R_new gap after a swap is said on screen, not only in a comment.
    expect(text).toContain('learns the new battery');
  });

  /*
   * B3.4 review: the offset caption took telemetry.tempC with no validity
   * check, so a board under an open TEMP_FROZEN annotation (733a since 10-18)
   * read "at the current temperature (20 °C)" with a band narrower than the
   * honest unknown-temperature one.
   */
  describe('the offset caption uses the board temperature only while it is valid', () => {
    const frozen = {
      id: `${FIX.deviceId}:TEMP_FROZEN:1700000000`, device_id: FIX.deviceId, kind: 'TEMP_FROZEN' as const,
      from_s: 1_700_000_000, to_s: null, source: 'analysis' as const, detector: null, detector_version: 1,
      params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0,
    };

    it('control: a valid reading is quoted as the current temperature', async () => {
      const D = Screen();
      const flat = (await render(<D />)).text.replace(/\s+/g, ' ');
      expect(flat).toMatch(/either way at the current temperature \(20 °C\)/);
      expect(flat).not.toContain('unknown board temperature');
    });

    it('a TEMP_FROZEN-covered board gets the unknown-temperature figure', async () => {
      await DB.upsertAnnotation(frozen);
      try {
        const D = Screen();
        const flat = (await render(<D />)).text.replace(/\s+/g, ' ');
        expect(flat).toContain('either way at an unknown board temperature');
        expect(flat).not.toMatch(/at the current temperature \(/);
      } finally {
        await DB.retractAnnotation(frozen.id);
      }
    });

    it("the board's own TEMP_STUCK flag does the same", async () => {
      const t = fixtureTransport({ firmware: '0.33.0' });
      t.rawState = { ...t.rawState!, tempStuck: true } as any;
      fixtureStore.setState({ transport: t } as any);
      const D = Screen();
      const flat = (await render(<D />)).text.replace(/\s+/g, ' ');
      expect(flat).toContain('either way at an unknown board temperature');
      expect(flat).not.toMatch(/at the current temperature \(/);
    });

    /*
     * B1.6 x B3.4 integration: the B1.6 live gate (lib/tempHealth liveTempGate)
     * also closes on an open frozen run in the stored log before any
     * TEMP_FROZEN annotation exists. The caption follows it, and a gate that
     * cannot be judged is not a valid temperature either. liveTempGate's own
     * log rule is B1.6's and is tested there; this pins the screen's wiring.
     */
    it('a frozen run in the log with no annotation (the B1.6 live gate) does the same', async () => {
      const TH = require('../src/lib/tempHealth') as typeof import('../src/lib/tempHealth');
      const spy = jest.spyOn(TH, 'liveTempGate').mockResolvedValue({ valid: false, reason: 'frozen-parked', sinceS: 1_700_000_000 });
      try {
        const D = Screen();
        const flat = (await render(<D />)).text.replace(/\s+/g, ' ');
        expect(spy).toHaveBeenCalled();
        expect(flat).toContain('either way at an unknown board temperature');
        expect(flat).not.toMatch(/at the current temperature \(/);
      } finally {
        spy.mockRestore();
      }
    });

    it('a live gate that fails to judge gives the unknown-temperature figure', async () => {
      const TH = require('../src/lib/tempHealth') as typeof import('../src/lib/tempHealth');
      const spy = jest.spyOn(TH, 'liveTempGate').mockRejectedValue(new Error('no db'));
      try {
        const D = Screen();
        const flat = (await render(<D />)).text.replace(/\s+/g, ' ');
        expect(flat).toContain('either way at an unknown board temperature');
      } finally {
        spy.mockRestore();
      }
    });
  });

  it('says "not connected" rather than throwing with no transport', async () => {
    fixtureStore.setState({ transport: null });
    const D = Screen();
    const { text } = await render(<D />);
    expect(text).toContain('Not connected');
  });
});

describe('connect', () => {
  it('renders without promising simulated monitors', async () => {
    const C = require('../src/app/connect').default;
    const { text } = await render(<C />);
    // RE-PINNED (E46 A.9 row 55): the "Nearby monitors" title is gone (the header says "Add a monitor"). The step strip is
    // the screen's first line now, so the render is still proven.
    expect(text).toContain('Find the monitor');
    expect(text).not.toContain('Nearby monitors');
    expect(text.toLowerCase()).not.toContain('simulated monitors');
    expect(text).toContain('development client');
  });
});

describe('commission', () => {
  it('renders for the fixture board', async () => {
    setParams({ deviceId: FIX.deviceId, vehicleId: FIX.vehicleId });
    const C = require('../src/app/commission').default;
    const { tree } = await render(<C />);
    expect(tree.toJSON()).not.toBeNull();
  });
});

describe('crank/[id]', () => {
  const Screen = () => require('../src/app/crank/[id]').default;

  it('implies no CCA for a crank recorded without a temperature', async () => {
    setParams({ id: `${FIX.deviceId}:3` });
    fixtureStore.setState({ transport: null });
    const K = Screen();
    const { text } = await render(<K />);
    expect(text).toMatch(/Event #\s*3/);
    expect(text).not.toMatch(/≈ \d+ CCA/);
    expect(text).toContain('not without a temperature');
  });

  it('a link drop mid-download does not say the trace was never stored (W2-062)', async () => {
    // The board holds crank 1's trace; the phone and the cloud do not. The
    // download starts, the link drops (transport -> null re-runs the effect
    // and cancels the first run), then the transfer rejects.
    let cut: (e: Error) => void = () => {};
    const t = fixtureTransport();
    const getWaveform = jest.fn(() => new Promise<never>((_, reject) => { cut = reject; }));
    (t as any).getWaveform = getWaveform;
    setParams({ id: `${FIX.deviceId}:1` });
    fixtureStore.setState({ transport: t });
    const K = Screen();
    const { tree } = await render(<K />);
    expect(getWaveform).toHaveBeenCalledTimes(1);
    await act(async () => { fixtureStore.setState({ transport: null }); });
    cut(new Error('Disconnected'));
    await settle();
    const text = textOf(tree.toJSON());
    expect(text).toMatch(/Event #\s*1/);
    expect(text).not.toContain('before the app connected');
    expect(text).toContain('did not finish');
  });

  it('a trace-less crank never asks a DIFFERENT connected board: its same-numbered crank is not this one', async () => {
    const t = fixtureTransport();
    const getWaveform = jest.fn(() => new Promise<never>(() => {}));
    (t as any).getWaveform = getWaveform;
    setParams({ id: `${FIX.deviceId}:1` });
    fixtureStore.setState({ transport: t, activeDeviceId: 'aaaaaaaaaaaa' });
    const K = Screen();
    await render(<K />);
    expect(getWaveform).not.toHaveBeenCalled();
  });

  it('control: opening a trace-less crank with no link does say it was never stored', async () => {
    setParams({ id: `${FIX.deviceId}:1` });
    fixtureStore.setState({ transport: null });
    const K = Screen();
    const { text } = await render(<K />);
    expect(text).toContain('before the app connected');
  });

  it('control: a crank with a temperature does imply one', async () => {
    setParams({ id: `${FIX.deviceId}:2` });
    fixtureStore.setState({ transport: null });
    const K = Screen();
    const { text } = await render(<K />);
    expect(text).toMatch(/≈ \d+ CCA/);
  });
});

describe('history/[id] and the drive list', () => {
  it('history renders the fixture cranks', async () => {
    setParams({ id: FIX.vehicleId });
    const H = require('../src/app/history/[id]').default;
    const { text } = await render(<H />);
    expect(text).toContain('3 recorded starts');
  });

  it('trips renders', async () => {
    const T = require('../src/app/(tabs)/trips').default;
    const { tree } = await render(<T />);
    expect(tree.toJSON()).not.toBeNull();
  });

  /** A drive in the board's log: `mins` charging, then `restMins` parked (0 = the log stops). */
  async function seedDrive(t0: number, mins: number, restMins: number) {
    const rows: { epochS: number; volts: number; amps: number; tempC: number | null; soc: number | null }[] = [];
    for (let s = 0; s <= mins * 60; s += 10) rows.push({ epochS: t0 + s, volts: 14.1, amps: 18, tempC: 25, soc: null });
    for (let s = 60; s <= restMins * 60; s += 60) rows.push({ epochS: t0 + mins * 60 + s, volts: s < 600 ? 12.9 : 12.62, amps: -0.05, tempC: 25, soc: null });
    await DB.insertSamples(FIX.deviceId, rows as any);
  }

  it('build 46: a drive tells its story - started, ended, how it rested - and a phone disconnect is not a warning', async () => {
    const t0 = Math.floor(Date.now() / 1000) - 9 * 86400;
    await seedDrive(t0, 20, 70);
    await DB.recordLinkEvent(FIX.deviceId, 'down', 'link lost', t0 + 300);   // the phone dropped mid-drive
    setParams({ id: `${FIX.deviceId}:${t0}` });
    const D = require('../src/app/trip/[id]').default;
    const { text } = await render(<D />);
    expect(text).toContain('Started');
    expect(text).toContain('Ended');
    expect(text).toContain('Engine off');
    expect(text).toContain('At the stop');
    // RE-PINNED by B3.4 (D31): the "Drawing while parked" figure was the
    // median of the log's 0.1 A amps (here -0.05 A, an unzeroed offset), shown
    // as Math.abs. It is gone.
    expect(text).not.toContain('Drawing while parked');
    // RE-PINNED by E52 (OPEN_WORK.md, Chris 2026-12-05): the "Parked draw not measured: ..." line that replaced it
    // is gone too - the trip screen says nothing about a parked draw, measured or not.
    expect(text).not.toMatch(/parked draw|park accumulator/i);
    // B4.2: the voltages after the drive are terminal readings, not rested ones; every amp-hour has its band.
    expect(text).toContain('At the stop: terminal voltage (not rested)');
    expect(text).toMatch(/Net charge \+\d+\.\d Ah ± \d\.\d\d Ah/);
    expect(text).toContain('the board kept recording on its own, so');
    expect(text).not.toContain('The rest of this drive is not here yet');
    // E47: an ended drive carries no end label at all.
    expect(text).not.toContain('at least');
    expect(text).not.toContain('so far');
    expect(text).not.toContain('Last reading');
  });

  it('E47: control - when the board\'s own readings stop with the engine running, the figures say so, with no card', async () => {
    // RE-PINNED by E47 (Chris, 2026-12-02: "Can you just remove the warnings period"): this was the "The rest of this
    // drive is not here yet" card. The end is still not known, and the figures carry it: "at least" on the duration,
    // "so far" on the battery words, and the last reading with its reason one tap away (domain/driveEnd.ts).
    const t0 = Math.floor(Date.now() / 1000) - 3600;
    await seedDrive(t0, 15, 0);
    setParams({ id: `${FIX.deviceId}:${t0}` });
    const D = require('../src/app/trip/[id]').default;
    const { text } = await render(<D />);
    expect(text).not.toContain('The rest of this drive is not here yet');
    expect(text).not.toContain('Drive in progress');
    expect(text).toContain('at least 15 min');
    expect(text).toContain('so far');
    expect(text).toContain('Last reading');
    expect(text).toContain('details below');
  });
});

describe('(tabs)/index - the fleet tab', () => {
  const Screen = () => require('../src/app/(tabs)/index').default;

  /** The <Button> whose label is `label`. */
  const button = (tree: ReactTestRenderer, label: string) =>
    tree.root.findAll((n) => n.props?.label === label && typeof n.props?.onPress === 'function')[0];

  it('a database that would not open is a card with a Retry, not an empty fleet (W2-056)', async () => {
    // startupPhase 'open': init() records which step failed (re-audit round 2).
    fixtureStore.setState({ fleet: [], startupError: 'database is locked', startupPhase: 'open' });
    const F = Screen();
    const { tree, text } = await render(<F />);
    expect(text).toContain('The app could not open its database: database is locked');
    // Not the empty state: "Add a monitor" would fail at the first write.
    expect(text).not.toContain('No vehicles yet');
    const retry = button(tree, 'Retry');
    expect(retry).toBeDefined();
    const init = fixtureStore.getState().init as jest.Mock;
    await act(async () => { retry.props.onPress(); });
    expect(init).toHaveBeenCalledTimes(1);
  });

  it('the card also heads a populated fleet', async () => {
    fixtureStore.setState({ startupError: 'no such table: vehicles', startupPhase: 'open' });
    const F = Screen();
    const { text } = await render(<F />);
    expect(text).toContain('The app could not open its database: no such table: vehicles');
    expect(text).toContain(FIX.vehicleName);
  });

  it('a failure after the database opened does not blame the database', async () => {
    // ⚠️ The card said "could not open its database" for any init() failure,
    // including a refreshFleet error after a good open (re-audit round 2).
    fixtureStore.setState({ fleet: [], startupError: 'malformed row', startupPhase: 'load' });
    const F = Screen();
    const { tree, text } = await render(<F />);
    expect(text).toContain('The app opened its database but could not load your vehicles: malformed row');
    expect(text).not.toContain('could not open its database');
    expect(button(tree, 'Retry')).toBeDefined();
  });

  it('build 45: an unmeasured charge shows an estimate and a no-band health a provisional figure, both saying what they are', async () => {
    const base = (fixtureStore.getState().fleet as VehicleSummary[])[0];
    const nowS = Math.floor(Date.now() / 1000);
    fixtureStore.setState({
      startupError: null,
      fleet: [{
        ...base,
        socState: { ...base.socState!, anchored: false, soc: 0.5 },
        lastSample: { epoch_s: nowS - 300, volts: 12.6, amps: -0.05, temp_c: 25, soc: null },
        soh: null,
        sohProvisional: { soh: 0.38, estimatedCca: 242, reason: 'tested at ~25% charge; reads low below 70%' },
      }],
    });
    const F = Screen();
    const { text } = await render(<F />);
    expect(text).toContain('38%');
    // textOf joins text nodes with a space; on screen it is one string.
    expect(text).toMatch(/provisional ·\s+tested at ~25% charge; reads low below 70%/);
    expect(text).toMatch(/State of health\s+\d+%/);
    expect(text).toContain('estimate');
    expect(text).not.toContain('50%');            // never the unanchored placeholder
    expect(text).not.toContain('not measured');
  });

  it('build 45: a board reading ~0 V says there is no battery, not a charge', async () => {
    const base = (fixtureStore.getState().fleet as VehicleSummary[])[0];
    const nowS = Math.floor(Date.now() / 1000);
    fixtureStore.setState({
      startupError: null,
      fleet: [{
        ...base,
        socState: null,
        lastSample: { epoch_s: nowS - 300, volts: 0.003, amps: -0.1, temp_c: 28.6, soc: null },
        lastRest: { epochS: nowS - 4 * 86400, volts: 12.276, tempC: 42.6 },
      }],
    });
    const F = Screen();
    const { text } = await render(<F />);
    expect(text).toContain('no battery connected');
  });

  it('control: no startup error, no card - the empty state as before', async () => {
    fixtureStore.setState({ fleet: [], startupError: null });
    const F = Screen();
    const { text } = await render(<F />);
    expect(text).toContain('No vehicles yet');
    expect(text).not.toContain('could not open its database');
  });
});

/*
 * Plan B4.1 (UI-VEHICLE): every new state of the vehicle screen and the fleet card, rendered. The health
 * figures are SYNTHETIC (computeSoh over constructed cranks on the fixture's 625 CCA battery); a device
 * other than 733a is outside the validated box, so its figures are capped Rough (C11).
 */
describe('B4.1 - the vehicle screen and the fleet card', () => {
  const V = () => require('../src/app/vehicle/[id]').default;
  const F = () => require('../src/app/(tabs)/index').default;
  const SE = () => require('../src/domain/sohEstimation') as typeof import('../src/domain/sohEstimation');
  const flatOf = (t: string) => t.replace(/\s+/g, ' ');

  /**
   * computeSoh over ten rested cranks (21-60 °C) of a battery at health h on the fixture's rating.
   * ⚠️ E8 (firmware 0.40.0): h is LINEAR health, R25 = R_new (2 - h) (it was the ratio, R_new / h). On the
   * rated basis a range is wider than the Rough bar below about h = 0.65, so the straddling Rough figure
   * these tests render is h = 0.70 (it was the ratio 0.64).
   */
  function sohAt(h: number, newestS: number): import('../src/domain/sohEstimation').SohResult {
    const se = SE();
    const r25 = se.expectedNewResistance(FIX.ratedCca, 0) * (2 - h);
    const temps = [21, 30, 45, 60, 25];
    const cranks = Array.from({ length: 10 }, (_, i) => {
      const T = temps[i % temps.length];
      const r = r25 * se.cdrTempFactor(T);
      return {
        seq: 900 - i, uptimeMs: 0, epochS: newestS - i * 86400, vRest: 12.65, vMin: 12.65 - 600 * r, iPeak: -600, iAtVmin: -600,
        durationMs: 900, rInt: r, ccaEst: 0, tempC: T, sampleCount: 4000, flags: 4, bucketMs: 0.256,
        prePoints: 250, vMax: null, iMax: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
        restClass: 'rested', captureRev: 3,
      } as any;
    });
    return se.computeSoh({ cranks, ratedCca: FIX.ratedCca, chemistry: 0, ratedAh: 60, deviceId: FIX.deviceId, now: newestS + 60 });
  }
  const withSummary = (over: Partial<VehicleSummary>) => {
    const base = (fixtureStore.getState().fleet as VehicleSummary[])[0];
    fixtureStore.setState({ startupError: null, fleet: [{ ...base, ...over }] });
  };

  it('health: the figure with its full band and tier, the label from the interval, the CCA range; the Why card lists the terms', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const soh = sohAt(0.70, nowS - 3600);
    expect(soh.q && soh.q.tier).toBe('rough');
    withSummary({ soh });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const { text, tree } = await render(<Vs />);
    const flat = flatOf(text);
    // RE-PINNED by B4.1 review round 3 (the label is judged on the range AS SHOWN): this Rough 64 % figure's
    // band is about [54, 77] and is shown on the 5-point grid as "Range 50–80%", which touches the watch line.
    // It read "At replace line" beside a range reaching 80; it now reads "Watch or replace - undetermined",
    // the less definite label (theme.healthInterval uses displayEdges).
    // E46 P1a (spec A.7 dial words, A.9 rows 16-17): the hero prints the interval's plain words; the exact label is in
    // "How sure is this?" (opened by render()).
    expect(flat).toMatch(/State of health \d+% Uncertain - have it tested/);
    expect(flat).toContain('Watch or replace - undetermined');
    expect(flat).not.toContain('At replace line');
    // E8: the h = 0.70 figure's range is shown "40–95%" on the 5-point grid (the ratio 0.64 showed "50–80%").
    // E21 (Chris, 2026-11-05): no health range on screen. The tier stays.
    expect(flat).not.toContain('40–95%');
    expect(flat).not.toMatch(/State of health[^%]{0,40}Range \d+–\d+%/);
    expect(flat).toMatch(/cranks like \d+–\d+ CCA/);
    // E54 (Luke, 2026-12-08): the % shows its derivation - R25 against the rated-basis new resistance, 2 − ratio, the
    // same % as the dial - and the CCA range names the rating it is compared with, and why it is wide.
    const derivation = flatOf(textOf(tree.root.findAll((n) => n.props?.testID === 'gauge-health-derivation' && typeof n.type === 'string')[0]));
    const dial = /State of health (\d+)%/.exec(flat)![1];
    expect(derivation).toMatch(new RegExp(`^Resistance \\d+\\.\\d{2} mΩ at 25 °C = (\\d\\.\\d{2}) × new \\(\\d+\\.\\d{2} mΩ, rule of thumb for its ${FIX.ratedCca} CCA rating\\): 2 − \\1 = \\d\\.\\d{2}, so health ${dial}%$`));
    expect(flat).toMatch(new RegExp(`cranks like \\d+–\\d+ CCA \\(rated ${FIX.ratedCca} CCA\\)`));
    expect(flat).toContain('Wide because resistance becomes CCA through a rule of thumb');
    expect(flat).toMatch(/Why \d+%/);
    expect(flat).toContain('CCA rule-of-thumb constant 0.35-0.50:');
    // B4.1 review round 2: the rated-basis caption reads the constants. E21: with no range shown, it points at none.
    expect(flat).toContain("rule-of-thumb derate (0.42) never calibrated on this hardware");
    expect(flat).toContain("That constant's plausible spread is 0.35-0.50.");
    expect(flat).toContain('temperature curve: ±');
    expect(flat).toContain('spread of the newest 10 overnight starts');
    expect(flat).toMatch(/As of the start on /);
    // The plan's refusals: no "N% confident", no Arrhenius range under the headline, no Confirmed with caps.
    expect(flat).not.toMatch(/\d+% confident/);
    expect(flat).not.toContain('depending on the temperature curve');
    // E46 P1a (A.9 row 7, spec A.5): the charge chart's "About this chart" now opens with the legend's tier mapping,
    // "Measured directly means the Confirmed or Good tier; ...", which names the word without giving any figure that
    // tier. The refusal pinned here (no Confirmed for this capped figure) is checked on everything else on the screen.
    const { SOC_ABOUT_LEAD } = require('../src/ui/vehicle/HistoryCard');
    expect(flat).toContain(SOC_ABOUT_LEAD);
    expect(flat.split(SOC_ABOUT_LEAD).join(' ')).not.toContain('Confirmed');
    expect(tree.root.findAll((n) => n.props?.label === 'Confirmed')).toHaveLength(0);
    // E21: the health gauge's arc no longer draws the range.
    const healthArc = tree.root.findAll((n) => n.props?.testID === 'gauge-health')[0];
    expect(healthArc.findAll((n) => n.props?.testID === 'arc-band')).toHaveLength(0);
  });

  // ⚠️ E54 review 1: the derivation ends with the DIAL'S figure. A Rough figure is printed to the nearest 5 %, so a %
  // worked out in the line read "72 %" beside a dial at "70%" - on every board since firmware 0.43 (segment D, Rough).
  it('health (E54): a Rough 72 % reads "so health 70%" like the dial, and a width-withheld figure gets no derivation', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const soh = sohAt(0.72, nowS - 3600);
    expect(soh.q && soh.q.tier).toBe('rough');
    expect(Math.round(soh.q!.value!)).toBe(72);
    withSummary({ soh });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const { text, tree } = await render(<Vs />);
    const flat = flatOf(text);
    expect(flat).toMatch(/State of health 70%/);
    const derivation = flatOf(textOf(tree.root.findAll((n) => n.props?.testID === 'gauge-health-derivation' && typeof n.type === 'string')[0]));
    expect(derivation).toMatch(/: 2 − 1\.28 = 0\.72, so health 70%$/);
    expect(flat).not.toMatch(/72 ?%/);
    // E12's wide figure: the dial shows a number beside a Withheld pill; the line would print a point it may not claim.
    const wide = { ...soh, q: { ...soh.q!, tier: 'withheld' as const, value: null, lo: null, hi: null, reason: 'the range is wider than the Rough bar',
      wideRangeFigure: { value: 72, lo: 35, hi: 95 } } };
    withSummary({ soh: wide as any });
    const again = await render(<Vs />);
    expect(flatOf(again.text)).toMatch(/State of health \d+%/);
    expect(again.tree.root.findAll((n) => n.props?.testID === 'gauge-health-derivation')).toHaveLength(0);
    expect(flatOf(again.text)).not.toMatch(/× new \(/);
  });

  it('health: the temperature caption is read off the headline\'s own starts - two at 18 °C are said, never hidden', async () => {
    // The headline's three starts are the fixture's own cranks #3, #2, #1 (the screen looks them up by seq in
    // what it holds): #1 and #2 were logged at 18 °C, #3 with no temperature. SYNTHETIC wiring check.
    const se = SE();
    const nowS = Math.floor(Date.now() / 1000);
    const r25 = se.expectedNewResistance(FIX.ratedCca, 0) / 0.75;
    const cranks = [3, 2, 1].map((seq, i) => {
      const r = r25 * se.cdrTempFactor(30);
      return { seq, uptimeMs: 0, epochS: nowS - 3600 - i * 86400, vRest: 12.65, vMin: 12.65 - 600 * r, iPeak: -600, iAtVmin: -600,
        durationMs: 900, rInt: r, ccaEst: 0, tempC: 30, sampleCount: 4000, flags: 4, bucketMs: 0.256, prePoints: 250,
        vMax: null, iMax: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null, restClass: 'rested', captureRev: 3 } as any;
    });
    const soh = se.computeSoh({ cranks, ratedCca: FIX.ratedCca, chemistry: 0, ratedAh: 60, deviceId: FIX.deviceId, now: nowS });
    expect(soh.headlineSet).toBe('rested');
    withSummary({ soh });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const flat = flatOf((await render(<Vs />)).text);
    expect(flat).toContain('2 of these starts were colder than 21 °C, outside the range the correction has been checked in; the range shown is widened for that');
    const { healthLabel } = require('../src/ui/theme');
    expect(flat).toContain(healthLabel(soh.q));
  });

  it('health: a wide interval is labelled as spanning the lines, never one side', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const soh = sohAt(0.75, nowS - 3600);
    withSummary({ soh });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const flat = flatOf((await render(<Vs />)).text);
    // 75 % with the derate term: [60-90 %] spans both lines.
    expect(flat).toContain('Watch or replace - undetermined');
    expect(flat).not.toMatch(/State of health \S+ Watch(?! or replace)/);
  });

  it('health: stale headline - "No ... start since <date>" with the refusals, past 14 days', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    // The headline's newest start 30 days ago; the fixture's own cranks (1-3 weeks old) are newer and refused.
    const soh = sohAt(0.85, nowS - 30 * 86400);
    withSummary({ soh });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const flat = flatOf((await render(<Vs />)).text);
    // B4.1 review: an admitted start whose rest was not determined may have followed 8 h of rest, so the
    // sentence says "known to follow", and names that case in its list.
    expect(flat).toMatch(/No (measurement-grade start|start known to follow 8 h of rest) since [^:]+: .*refused, mostly /);
    expect(flat).not.toContain('No start after 8 h of rest');
  });

  // Chris, 2026-11-05: Health evidence moved into the closed Technical details group, so the group's own closed
  // summary carries its first warning, in the same colour - a closed row still says the bad news.
  it('Technical details, closed, carries the Health evidence warning in its colour', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    withSummary({ soh: sohAt(0.85, nowS - 30 * 86400) });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const { tree, text } = await render(<Vs />, { collapsed: true });
    // The Health evidence row itself is not on the closed screen (it is inside Technical details).
    expect(tree.root.findAll((n) => n.props?.testID === 'vehicle-health-toggle')).toHaveLength(0);
    const row = () => tree.root.findAll((n) => n.props?.testID === 'vehicle-technical-toggle' && typeof n.props?.summary === 'string')[0];
    // E46 P1a (spec A.8.2 "Technical details", A.9 row 24): the closed summary counts the items to review, in watchText
    // (it was healthWarnings[0], in the watch fill); the sentence itself is the first line inside Health evidence.
    expect(row().props.summary).toMatch(/^Health evidence: \d+ items? to review$/);
    const { lightTheme, darkTheme } = require('../src/ui/theme');
    expect([lightTheme.watchText, darkTheme.watchText]).toContain(row().props.summaryColor);
    expect(flatOf(text)).toContain(row().props.summary);
    expect(flatOf(text)).not.toMatch(/No (measurement-grade start|start known to follow 8 h of rest) since /);
    // The same sentence the Health evidence row leads with, once the group is open, in the same colour.
    const toggle = vehicleToggle(tree, 'vehicle-technical-toggle');
    await act(async () => { toggle.props.onPress(); });
    const health = tree.root.findAll((n) => n.props?.testID === 'vehicle-health-toggle' && typeof n.props?.summary === 'string')[0];
    const warning = health.props.summary as string;
    expect(warning).toMatch(/^No (measurement-grade start|start known to follow 8 h of rest) since [^:]+: .*refused, mostly /);
    expect(health.props.summaryColor).toBe(row().props.summaryColor);
    // And opening Health evidence shows the sentence in full as its first line.
    const hToggle = vehicleToggle(tree, 'vehicle-health-toggle');
    await act(async () => { hToggle.props.onPress(); });
    const stale = tree.root.findAll((n) => n.props?.testID === 'vehicle-health-stale' && typeof n.props?.children === 'string')[0];
    expect(warning.startsWith(stale.props.children)).toBe(true);
  });

  it('control: with no health warning the Technical details summary is neutral and uncoloured', async () => {
    withSummary({ soh: null, sohProvisional: null, wear: null });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const { tree } = await render(<Vs />, { collapsed: true });
    const row = tree.root.findAll((n) => n.props?.testID === 'vehicle-technical-toggle' && typeof n.props?.summary === 'string')[0];
    expect(row.props.summary).toBe('Resting voltage, health evidence, charts, method');
    expect(row.props.summaryColor).toBeUndefined();
  });

  // Chris, 2026-11-05: one plain line under each gauge on the default view, chosen by the number on the colour lines.
  it('collapsed: a plain-English line under each gauge, by the number shown', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const soh = sohAt(0.85, nowS - 3600);
    fixtureStore.setState({
      liveSoc: { ...(fixtureStore.getState().liveSoc as object), anchored: false, soc: 0.5 } as any,
      telemetry: { ...(fixtureStore.getState().telemetry as object), volts: 12.61, amps: -0.097, tempC: 21 } as any,
    });
    withSummary({ soh, tempValid: true, chargeInputs: { stop: { stopS: nowS - 14 * 3600, asOfS: nowS - 60 }, board: null, cal: null } as any });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const { tree } = await render(<Vs />, { collapsed: true });
    const { chargeWords, healthLabel } = require('../src/ui/theme');
    const { healthDialWords } = require('../src/ui/statusWords');
    const textOfId = (id: string) => tree.root.findAll((n) => n.props?.testID === id && typeof n.props?.children === 'string')[0]?.props.children;
    const chargeArc = tree.root.findAll((n) => n.props?.testID === 'gauge-charge' && n.props?.value !== undefined)[0];
    const healthArc = tree.root.findAll((n) => n.props?.testID === 'gauge-health' && n.props?.value !== undefined)[0];
    expect(chargeArc.props.value).not.toBeNull();
    expect(healthArc.props.value).not.toBeNull();
    expect(textOfId('gauge-charge-words')).toBe(chargeWords(chargeArc.props.value));
    // E46 P1a (spec A.7 "Plain words for each health label", A.9 row 16): the words follow the interval (healthDialWords),
    // never "Healthy" unless the label is Good. This 85 % reads "At watch line": it read "Healthy" beside that pill.
    expect(textOfId('gauge-health-words')).toBe(healthDialWords(healthLabel(soh.q), healthArc.props.value, soh.q?.tier === 'withheld'));
    expect(['Well charged', 'Partly charged', 'Low - drive or charge it soon']).toContain(textOfId('gauge-charge-words'));
    expect(textOfId('gauge-health-words')).toMatch(/^(Healthy|Wearing - keep an eye on it|Worn - plan to replace it|May be wearing - keep an eye on it|Uncertain - have it tested|May need replacing - have it tested)( \(early estimate\))?$/);
    if (healthLabel(soh.q) !== 'Good') expect(textOfId('gauge-health-words')).not.toContain('Healthy');
  });

  it('a provisional health figure says "(early estimate)"; no number, no line', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const input = { cranks: cranksAt(0.95, nowS - 3600, { vRest: 12.3 }), ratedCca: FIX.ratedCca, chemistry: 0, ratedAh: 60, deviceId: FIX.deviceId, now: nowS } as any;
    const soh = SE().computeSoh(input);
    const sohProvisional = SE().provisionalSoh(input, soh)!;
    withSummary({ soh, sohProvisional });
    setParams({ id: FIX.vehicleId });
    let Vs = V();
    let tree = (await render(<Vs />, { collapsed: true })).tree;
    const words = tree.root.findAll((n) => n.props?.testID === 'gauge-health-words' && typeof n.props?.children === 'string')[0];
    // E46 P1a (spec A.7, A.9 row 16): a provisional figure at or above the watch line is "too soon to call", never
    // "Healthy (early estimate)" (it read so in green on the Corolla). Below the watch line it keeps "(early estimate)".
    const { SOH_WATCH_BELOW } = require('../src/domain/sohEstimation');
    expect(sohProvisional.soh).toBeGreaterThanOrEqual(SOH_WATCH_BELOW);
    expect(words.props.children).toBe('Early estimate - too soon to call');
    expect(words.props.children).not.toContain('Healthy');
    withSummary({ soh: null, sohProvisional: null });
    Vs = V();
    tree = (await render(<Vs />, { collapsed: true })).tree;
    expect(tree.root.findAll((n) => n.props?.testID === 'gauge-health-words')).toHaveLength(0);
  });

  it('projected life: accepted range, at-the-line, refused with days left; the fleet card never shows "~N mo"', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const wear = {
      status: 'published', reason: 'published', slopePctPerYr: 20, sePctPerYr: 5, t: 4, nDays: 30, spanDays: 120, usedCovariate: false,
      monthsLo: 14.2, monthsMid: 22.6, monthsHi: 41.3, atThresholdNow: false, rNowOhm: 0.006, segment: 'B', fromS: nowS - 120 * 86400,
    } as any;
    withSummary({ soh: sohAt(0.85, nowS - 3600), wear });
    setParams({ id: FIX.vehicleId });
    let Vs = V();
    let flat = flatOf((await render(<Vs />)).text);
    expect(flat).toContain('Between 14 and 42 months (central 23)');
    expect(flat).toContain('A projection of the measured trend, not a failure date');
    expect(flat).not.toMatch(/About \d+ months? of service left/);
    const Fs = F();
    const home = flatOf((await render(<Fs />)).text);
    expect(home).not.toMatch(/~\d+ mo/);
    expect(home).not.toContain('Est. life left');

    withSummary({ soh: sohAt(0.62, nowS - 3600), wear: { ...wear, monthsLo: -2 } });
    Vs = V();
    flat = flatOf((await render(<Vs />)).text);
    expect(flat).toContain('May already be at the replacement threshold - no date can be given yet');

    withSummary({ wear: { ...wear, status: 'span', reason: 'Only 16 days of overnight starts.', spanDays: 16, monthsLo: null, monthsMid: null, monthsHi: null } });
    Vs = V();
    flat = flatOf((await render(<Vs />)).text);
    expect(flat).toContain('No service-life projection yet');
    expect(flat).toContain('Only 16 days of overnight starts. 74 more days before 90 days of data.');
  });

  it('fleet card: the same health rendering, and the CCA as a range, never "≈N CCA"', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    withSummary({ soh: sohAt(0.70, nowS - 3600) });
    const Fs = F();
    const home = flatOf((await render(<Fs />)).text);
    // RE-PINNED by B4.1 review round 3: the same Rough "50–80%" range as the vehicle screen, so the same
    // label judged on the shown range (was 'At replace line' beside a range reaching the watch line).
    expect(home).toContain('Watch or replace - undetermined');
    expect(home).not.toContain('At replace line');
    expect(home).not.toContain('40–95%');   // E21, as the vehicle screen
    expect(home).toContain('Rough');
    expect(home).toMatch(/State of health \d+%/);
    expect(home).not.toMatch(/\d+–\d+% · Rough/);
    expect(home).toMatch(/\d+–\d+ CCA/);
    expect(home).not.toMatch(/≈\d+ CCA/);
  });

  it('live card: the board temperature only through the B1.6 gate - a closed gate is an unknown temperature, never telemetry.tempC', async () => {
    setParams({ id: FIX.vehicleId });
    withSummary({ tempValid: true });
    let Vs = V();
    let flat = flatOf((await render(<Vs />)).text);
    // E46 P1a (A.9 row 26b): the tile is "Monitor temp" (the board's own sensor).
    expect(flat).toMatch(/Monitor temp 19\.5 °C/);
    expect(flat).toContain('either way at the current temperature (20 °C)');
    // The fleet's gate closed (TEMP_STUCK, an open temperature annotation or an open frozen run): the same
    // frame's 19.5 °C is not a measurement, so the band takes its unknown-temperature form.
    withSummary({ tempValid: false });
    Vs = V();
    flat = flatOf((await render(<Vs />)).text);
    expect(flat).toContain('Monitor temp — °C not a measurement right now');
    expect(flat).toContain('either way at an unknown board temperature');
    expect(flat).not.toContain('at the current temperature (');
  });

  it('charge: withheld for width alone shows its number (E40), with Withheld, its range (E59), the reason and what would unlock it behind the tap', async () => {
    fixtureStore.setState({
      liveSoc: { ...(fixtureStore.getState().liveSoc as object), anchored: false, soc: 0.5 } as any,
      telemetry: { ...(fixtureStore.getState().telemetry as object), volts: 12.61, amps: -0.097 } as any,
    });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const flat = flatOf((await render(<Vs />)).text);
    // RE-PINNED (OPEN_WORK E40). This was 'charge: withheld is "—" ...' and asserted "State of charge — " and "No
    // number: the range is wider than the Rough bar.": the unknown-stop voltage figure (a 313 mV settling bound) is
    // withheld for width alone. E40 shows that number with its range beside it (E12's rule); the tier, the reason and
    // "To improve" stay. The '—' with "No number:" is pinned on a figure that has no number, in the next test.
    // E46 P1a (spec A.8.2: plain words first, then the age hint with E40's range).
    // RE-PINNED (OPEN_WORK E56): no "<words> (wide range)" between the number and its range, and no wide-range
    // wording anywhere on the screen; the range is still beside the number.
    // RE-PINNED (OPEN_WORK E59, Chris 2026-12-09: "I said get rid of these"): no range beside the number; it is under
    // "How sure is this?" with the tier.
    expect(flat).toMatch(/State of charge \d+% estimate, reads high/);
    expect(flat.split('How sure is this?')[0]).not.toMatch(/\d+–\d+%/);
    expect(flat).toMatch(/State of charge Withheld Range \d+–\d+%/);
    expect(flat).not.toMatch(/wide range/i);
    expect(flat).toContain('Withheld');
    expect(flat).toContain('Worse than Rough: the range is wider than the Rough bar.'); // E59 re-pin (tierText)
    expect(flat).not.toContain('Shown only with its range');
    expect(flat).not.toContain('No number: the range is wider than the Rough bar.');
    expect(flat).toMatch(/To improve: \S/);
  });

  it('charge: withheld with NO number is "—" with the reason and what would unlock it (unchanged by E40)', async () => {
    // The same parked reading, but the fleet's live gate says the temperature is not a measurement (B1.6): no
    // conversion at all, so there is no number to show and the dial keeps its dash.
    fixtureStore.setState({
      liveSoc: { ...(fixtureStore.getState().liveSoc as object), anchored: false, soc: 0.5 } as any,
      telemetry: { ...(fixtureStore.getState().telemetry as object), volts: 12.61, amps: -0.097 } as any,
    });
    withSummary({ tempValid: false });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const flat = flatOf((await render(<Vs />)).text);
    // E46 P1a (A.9 row 12a): chargeClosedHint's 'withheld' reads "No number yet" at Glance; the tier pill keeps
    // "Withheld" and the reason, one tap away (render() opens it).
    expect(flat).toMatch(/State of charge — No number yet/);
    expect(flat).toContain('Withheld');
    expect(flat).toContain('No number: the temperature was not measured.');
    expect(flat).toMatch(/To improve: \S/);
    expect(flat).not.toMatch(/State of charge \d/);
  });

  it('charge: a figure shows its band, range and tier (a parked reading 14 h after the stop)', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    fixtureStore.setState({
      liveSoc: { ...(fixtureStore.getState().liveSoc as object), anchored: false, soc: 0.5 } as any,
      telemetry: { ...(fixtureStore.getState().telemetry as object), volts: 12.61, amps: -0.097, tempC: 21 } as any,
    });
    withSummary({ tempValid: true, chargeInputs: { stop: { stopS: nowS - 14 * 3600, asOfS: nowS - 60 }, board: null, cal: null } as any });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const { text, tree } = await render(<Vs />);
    const flat = flatOf(text);
    expect(flat).toMatch(/State of charge \d+%/);
    expect(flat).toMatch(/Range \d+–\d+%/);
    expect(flat).toContain('Rough');
    expect(flat).toContain('An indication only; the true value may lie outside the range on this battery.');
    expect(tree.root.findAll((n) => n.props?.testID === 'arc-band').length).toBeGreaterThanOrEqual(1);
  });

  /** A 0.34-style board count read a minute ago, anchored on a 12-hour reading at most 2 h old. */
  const boardCount = (firmware: string, nowS: number) => ({
    firmware, soc: 0.8, atS: nowS - 60, socAtS: nowS - 60, anchored: true, anchorKind: 'rested12h', anchorAgeMaxS: 2 * 3600,
    lastOcvVolts: 12.62, lastOcvTempC: 25, lastOcvTempStuck: false, capacityAh: 60, statusBitsKnown: true,
    ocvUnanchored: false, currentRefused: false, anchorVoltsCalibrated: true,
    window: { fromS: nowS - 2 * 3600 - 60, toS: nowS - 60, intervals: [{ dtS: 2 * 3600, tC: 25 }], chargeAh: 0, dischargeAh: 0.1, faultInWindow: false },
  });

  // Chris, 2026-11-04: "It should just show the charge and show the health. We obviously know it's rough." The
  // approximate sign stays on the number; the tier, the range and the sentence are one tap away, none of them gone.
  it('the vehicle screen prints no approximate sign on a figure, opened all the way (Chris, 2026-11-05)', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    fixtureStore.setState({
      liveSoc: { ...(fixtureStore.getState().liveSoc as object), anchored: false, soc: 0.5 } as any,
      telemetry: { ...(fixtureStore.getState().telemetry as object), volts: 12.61, amps: -0.097, tempC: 21 } as any,
    });
    withSummary({ tempValid: true, chargeInputs: { stop: { stopS: nowS - 14 * 3600, asOfS: nowS - 60 }, board: null, cal: null } as any });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const flat = flatOf((await render(<Vs />)).text);
    expect(flat).toMatch(/State of charge \d+%/);
    expect(flat).not.toMatch(/≈\s?\d+\s?%/);
    // The tier and range it dropped the sign in favour of.
    expect(flat).toMatch(/Range \d+–\d+%/);
    expect(flat).toContain('Rough');
  });

  it('collapsed the gauge is the number alone; Details brings back the tier pill, the range and the sentence', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    fixtureStore.setState({
      liveSoc: { ...(fixtureStore.getState().liveSoc as object), anchored: false, soc: 0.5 } as any,
      telemetry: { ...(fixtureStore.getState().telemetry as object), volts: 12.61, amps: -0.097, tempC: 21 } as any,
    });
    withSummary({ tempValid: true, chargeInputs: { stop: { stopS: nowS - 14 * 3600, asOfS: nowS - 60 }, board: null, cal: null } as any });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const { text, tree } = await render(<Vs />, { collapsed: true });
    const flat = flatOf(text);
    expect(flat).toMatch(/State of charge \d+%/);
    expect(flat).not.toMatch(/Range \d+–\d+%/);
    expect(tree.root.findAll((n) => n.props?.label === 'Rough' && n.props?.color != null)).toHaveLength(0);
    expect(flat).not.toContain('An indication only');
    const toggle = vehicleToggle(tree, 'vehicle-gauge-details-toggle');
    await act(async () => { toggle.props.onPress(); });
    const open = flatOf(textOf(tree.toJSON()));
    expect(open).toMatch(/Range \d+–\d+%/);
    expect(tree.root.findAll((n) => n.props?.label === 'Rough' && n.props?.color != null).length).toBeGreaterThan(0);
    expect(open).toContain('An indication only');
  });

  it('charge: the board count names its anchor kind and age (firmware 0.34.0)', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    fixtureStore.setState({ activeDeviceId: null, connection: { phase: 'idle' } as any });
    withSummary({ chargeInputs: { stop: { stopS: nowS - 3 * 3600, asOfS: nowS - 60 }, board: boardCount('0.34.0', nowS), cal: { deviceId: FIX.deviceId, zeroed: false } } as any });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const flat = flatOf((await render(<Vs />)).text);
    expect(flat).toContain('Counted since a 12-hour rested reading at most 3 h ago.');
  });

  it('charge: a firmware without the anchor byte falls back to the phone and voltage tiers', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    fixtureStore.setState({ activeDeviceId: null, connection: { phase: 'idle' } as any });
    withSummary({ chargeInputs: { stop: { stopS: nowS - 3 * 3600, asOfS: nowS - 60 }, board: boardCount('0.33.0', nowS), cal: { deviceId: FIX.deviceId, zeroed: false } } as any });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const flat = flatOf((await render(<Vs />)).text);
    expect(flat).not.toContain('Counted since');
    expect(flat).not.toContain("The monitor's own count");
  });

  /** Ten rested cranks of a battery at health h, each with the given overrides (SYNTHETIC wiring check). */
  function cranksAt(h: number, newestS: number, over: Record<string, unknown> = {}) {
    const se = SE();
    const r25 = se.expectedNewResistance(FIX.ratedCca, 0) * (2 - h);   // E8: linear health, as sohAt
    const temps = [21, 30, 45, 60, 25];
    return Array.from({ length: 10 }, (_, i) => {
      const T = temps[i % temps.length];
      const r = r25 * se.cdrTempFactor(T);
      return {
        seq: 900 - i, uptimeMs: 0, epochS: newestS - i * 86400, vRest: 12.65, vMin: 12.65 - 600 * r, iPeak: -600, iAtVmin: -600,
        durationMs: 900, rInt: r, ccaEst: 0, tempC: T, sampleCount: 4000, flags: 4, bucketMs: 0.256,
        prePoints: 250, vMax: null, iMax: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
        restClass: 'rested', captureRev: 3, ...over,
      } as any;
    });
  }

  it('B4.1 review: a WITHHELD health headline is "—" with the Withheld pill, its reason and the "Why there is no health figure" card - no percentage', async () => {
    // computeSoh's own path: a banded battery whose rating is not known (ratedCcaSource 'none') carries the
    // 'no-rating' cap, which withholds the figure while the band is computed.
    const nowS = Math.floor(Date.now() / 1000);
    const soh = SE().computeSoh({ cranks: cranksAt(0.64, nowS - 3600), ratedCca: FIX.ratedCca, ratedCcaSource: 'none', chemistry: 0, ratedAh: 60, deviceId: FIX.deviceId, now: nowS } as any);
    expect([soh.band !== 'unknown', soh.q?.tier, soh.q?.reason]).toEqual([true, 'withheld', 'no battery rating']);
    withSummary({ soh });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const { text, tree } = await render(<Vs />);
    const flat = flatOf(text);
    expect(flat).toMatch(/State of health — /);
    expect(flat).toMatch(/State of health Withheld/);
    expect(flat).toContain('No number: no battery rating.');
    expect(flat).toContain('Why there is no health figure');
    // No health percentage anywhere near the gauge or in the card: not the point, not a range.
    expect(flat).not.toMatch(/State of health \d/);
    expect(flat).not.toMatch(/Why \d+%/);
    expect(flat).not.toMatch(/Range \d+–\d+% cranks like/);
    // E54: the derivation line carries the % it derives, so it is not shown beside a withheld figure.
    expect(tree.root.findAll((n) => n.props?.testID === 'gauge-health-derivation')).toHaveLength(0);
    expect(flat).not.toMatch(/× new \(/);
    // The CCA implied by the measured resistance is its own range (no rating needed), so it stays.
    expect(flat).toMatch(/cranks like \d+–\d+ CCA/);
    // The gauge's arc carries no band for a withheld figure (the charge gauge here may carry one).
    const arcs = tree.root.findAll((n) => n.props?.testID === 'gauge-health');
    expect(arcs.length).toBeGreaterThanOrEqual(1);
    expect(arcs[0].props.band).toBeUndefined();
    expect(arcs[0].props.value).toBeNull();
    // B4.1 review round 2: the rated-basis caption never points at "the range above" when none is shown.
    expect(soh.basis).toBe('rated');
    expect(flat).not.toContain('The range above includes');
    expect(flat).toContain("That constant's plausible spread is 0.35-0.50.");
  });

  it('B4.1 review: a PROVISIONAL health with its own Qualified shows its tier pill and range on the vehicle screen, as on the fleet card', async () => {
    // D53 / C18 (the Falcon case): only below-gate starts (about 56 % charge) - provisionalSoh's 'soft'
    // source, capped Rough, with the one-sided charge term. SYNTHETIC wiring check.
    const nowS = Math.floor(Date.now() / 1000);
    // E8: h = 0.95 linear (was the ratio 0.6): below about 0.9 a soft rated-basis range is now withheld.
    const input = { cranks: cranksAt(0.95, nowS - 3600, { vRest: 12.3 }), ratedCca: FIX.ratedCca, chemistry: 0, ratedAh: 60, deviceId: FIX.deviceId, now: nowS } as any;
    const soh = SE().computeSoh(input);
    const sohProvisional = SE().provisionalSoh(input, soh)!;
    expect([soh.band, sohProvisional.source, sohProvisional.q?.tier]).toEqual(['unknown', 'soft', 'rough']);
    const { gaugeView } = require('../src/domain/vehicleView');
    const pv = gaugeView(sohProvisional.q);
    withSummary({ soh, sohProvisional });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const { text, tree } = await render(<Vs />);
    const flat = flatOf(text);
    // E46 P1a (A.9 row 11): "Early estimate" under the dial; "Provisional" and the reason are in "How sure is this?".
    expect(flat).toContain(`State of health ${pv.label.replace(/^≈/, '')} Early estimate`);
    expect(flat).toContain('State of health Rough Provisional');
    // E21: the tier stays, the range does not.
    expect(flat).toContain('State of health Rough');
    expect(flat).not.toContain(`Range ${pv.range}`);
    expect(flat).toContain(sohProvisional.reason);
    expect(flat).toContain('Rough: outside the range this method was checked on.');
    const arc = tree.root.findAll((n) => n.props?.testID === 'gauge-health')[0];
    expect(arc.props.band).toBeUndefined();   // E21: the arc drew the same range
    // The fleet card: the same figure with its range and tier word.
    const Fs = F();
    const home = flatOf((await render(<Fs />)).text);
    expect(home).toContain(`provisional · Rough · ${sohProvisional.reason}`);
  });

  // RE-PINNED by B5.3 (closing the OPEN_WORK E4 item B4.1 tracked to closure): a 'rested-few' provisional health
  // now carries a Qualified (reference terms, one start's resistance scatter, cap few-starts: Rough at best), so it
  // shows its tier pill, range and reason like every other provisional source, and no longer needs the "no tier"
  // line. That line stays for a hand-built provisional with no Qualified (build 45's '≈38%' above is unchanged).
  it('B5.3 (was B4.1 review round 2): a "rested-few" provisional health shows its own tier and range, on both screens', async () => {
    // provisionalSoh's own path: two rested starts, fewer than a band needs. SYNTHETIC wiring check.
    const nowS = Math.floor(Date.now() / 1000);
    // E8: h = 1.0 linear (was the ratio 0.6): with one start's scatter a rated-basis 0.95 is past the Rough bar.
    const input = { cranks: cranksAt(1.0, nowS - 3600).slice(0, 2), ratedCca: FIX.ratedCca, chemistry: 0, ratedAh: 60, deviceId: FIX.deviceId, now: nowS } as any;
    const soh = SE().computeSoh(input);
    const sohProvisional = SE().provisionalSoh(input, soh)!;
    expect(sohProvisional.source).toBe('rested-few');
    expect(sohProvisional.q?.caps).toContain('few-starts');
    expect(sohProvisional.q?.tier).toBe('rough');
    const { UNTIERED_PROVISIONAL_TEXT, gaugeView } = require('../src/domain/vehicleView');
    const pv = gaugeView(sohProvisional.q);
    withSummary({ soh, sohProvisional });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const flat = flatOf((await render(<Vs />)).text);
    expect(flat).toContain(sohProvisional.reason);
    expect(flat).not.toContain(UNTIERED_PROVISIONAL_TEXT);
    // E46 P1a (A.9 row 11): "Early estimate" under the dial; "Provisional" and the reason are in "How sure is this?".
    expect(flat).toContain(`State of health ${pv.label.replace(/^≈/, '')} Early estimate`);
    expect(flat).toContain('State of health Rough Provisional');
    // E21: the tier stays, the range does not.
    expect(flat).toContain('State of health Rough');
    expect(flat).not.toContain(`Range ${pv.range}`);
    const Fs = F();
    const home = flatOf((await render(<Fs />)).text);
    expect(home).not.toContain(UNTIERED_PROVISIONAL_TEXT);
    expect(home).toContain(`provisional · Rough · ${sohProvisional.reason}`);
  });

  it('B4.1 review: a shown charge figure says WHY it has its tier (the parked reading 14 h after the stop)', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    fixtureStore.setState({
      liveSoc: { ...(fixtureStore.getState().liveSoc as object), anchored: false, soc: 0.5 } as any,
      telemetry: { ...(fixtureStore.getState().telemetry as object), volts: 12.61, amps: -0.097, tempC: 21 } as any,
    });
    withSummary({ tempValid: true, chargeInputs: { stop: { stopS: nowS - 14 * 3600, asOfS: nowS - 60 }, board: null, cal: null } as any });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const flat = flatOf((await render(<Vs />)).text);
    // The parked-voltage figure's dominant cap: its volts have not been checked against a meter (no
    // calibration) - the reason the qualifier gives, printed under the tier sentence.
    expect(flat).toMatch(/An indication only; the true value may lie outside the range on this battery\. Rough: [^.]+\./);
    const reason = flat.match(/on this battery\. Rough: ([^.]+)\./)![1];
    expect(reason.length).toBeGreaterThan(5);
    // The fleet card: the same figure's reason under its range and tier.
    const base = (fixtureStore.getState().fleet as VehicleSummary[])[0];
    withSummary({
      socState: { ...base.socState!, anchored: false, soc: 0.5 },
      lastSample: { epoch_s: nowS - 300, volts: 12.61, amps: -0.097, temp_c: 21, soc: null },
    });
    const Fs = F();
    const home = flatOf((await render(<Fs />)).text);
    expect(home).toMatch(/\d+–\d+% · Rough/);
    expect(home).toContain(`Rough: ${reason}.`);
  });

  it('B4.1 review round 3: a WITHHELD charge figure on the fleet card says "Withheld" and why, as Health does', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const base = (fixtureStore.getState().fleet as VehicleSummary[])[0];
    // Parked, the engine stop not known: the voltage path's range is over the Rough bar, so it is withheld.
    withSummary({
      tempValid: true,
      socState: { ...base.socState!, anchored: false, soc: 0.5 },
      lastSample: { epoch_s: nowS - 300, volts: 12.61, amps: -0.097, temp_c: 21, soc: null },
      chargeInputs: { stop: null, board: null, cal: null } as any,
    });
    const Fs = F();
    const home = flatOf((await render(<Fs />)).text);
    const m = home.match(/State of charge Withheld · ([^·]+?) Range \d+–\d+% (estimate, reads high|State of health)/);
    expect(m).not.toBeNull();
    expect(m![1].length).toBeGreaterThan(5);
    // RE-PINNED (OPEN_WORK E40). This asserted no number on the card (not /State of charge \d/). The figure is
    // withheld for width alone, so E40 shows its number with its range under it; Details still says Withheld and why
    // (above). A card with no number to show is pinned in the next test.
    // RE-PINNED (OPEN_WORK E59, Chris 2026-12-09: "I said get rid of these"): the number and its age, no range beside
    // it; the range is in Details, after "Withheld" and why.
    expect(home).toMatch(/State of charge \d+% estimate, reads high · engine-off time unknown \(taken as 65 min\)/);
    expect(home).toMatch(/State of charge Withheld · [^·]+? Range \d+–\d+% estimate, reads high/);
  });

  it('E40: a withheld charge figure with NO number keeps "—" on the fleet card, saying "Withheld" and why', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const base = (fixtureStore.getState().fleet as VehicleSummary[])[0];
    // The same parked reading at a temperature that is not a measurement (B1.6): nothing to convert, no number.
    withSummary({
      tempValid: false,
      socState: { ...base.socState!, anchored: false, soc: 0.5 },
      lastSample: { epoch_s: nowS - 300, volts: 12.61, amps: -0.097, temp_c: 21, soc: null },
      chargeInputs: { stop: null, board: null, cal: null } as any,
    });
    const Fs = F();
    const home = flatOf((await render(<Fs />)).text);
    // RE-PINNED (E46 A.9 row 12a): the Glance word for a withheld charge is "No number yet"; "Withheld" and the reason
    // stay one tap away (the next line reads the opened card).
    expect(home).toMatch(/State of charge — No number yet/);
    expect(home).toContain('State of charge Withheld · the temperature was not measured');
    expect(home).not.toMatch(/State of charge \d/);
  });
});

/*
 * These write estimator rows into the shared database, so they run last: the
 * newest row wins latestEstimatorState, and each test writes a newer one.
 */
describe('vehicle/[id] - sync result, no parked draw (E52), live caption, last restart', () => {
  const Screen = () => require('../src/app/vehicle/[id]').default;
  let readAt = Math.floor(Date.now() / 1000) + 1000;

  /** A park of two hours at 200 mA out of the battery, as the board reports it (E52: the screen shows none of it). */
  async function parkedAt200mA(parkRestIsNet: boolean | null) {
    readAt += 10;
    await DB.recordEstimatorState(FIX.deviceId, {
      ...fakeRawState({ parkRestAs: -0.2 * 7200, parkRestSeconds: 7200, parkAs: -0.2 * 7200, parkSeconds: 7200 }),
      parkRestIsNet,
    }, readAt);
  }

  it('a sync that could not fetch every trace says so (APP-11 item 4)', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      fixtureStore.setState({
        sync: jest.fn(async () => ({ cranks: 1, samples: 40, waveforms: 1, waveformsMissed: 2 })),
      });
      setParams({ id: FIX.vehicleId });
      const V = Screen();
      const { tree } = await render(<V />);
      // E46 P1a (A.9 row 22): the Bluetooth pull is "Download from monitor" ("Sync" is device <-> account).
      const button = tree.root.findAll((n) => n.props?.label === 'Download from monitor' && typeof n.props?.onPress === 'function')[0];
      expect(button).toBeDefined();
      await act(async () => { await button.props.onPress(); });
      const [, body] = alert.mock.calls[alert.mock.calls.length - 1];
      expect(body).toContain('2 traces could not be downloaded; will retry');
    } finally { alert.mockRestore(); }
  });

  it('control: a sync that missed nothing does not mention it', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      fixtureStore.setState({
        sync: jest.fn(async () => ({ cranks: 1, samples: 40, waveforms: 1, waveformsMissed: 0 })),
      });
      setParams({ id: FIX.vehicleId });
      const V = Screen();
      const { tree } = await render(<V />);
      // E46 P1a (A.9 row 22): the Bluetooth pull is "Download from monitor" ("Sync" is device <-> account).
      const button = tree.root.findAll((n) => n.props?.label === 'Download from monitor' && typeof n.props?.onPress === 'function')[0];
      await act(async () => { await button.props.onPress(); });
      const [, body] = alert.mock.calls[alert.mock.calls.length - 1];
      expect(body).not.toContain('could not be downloaded');
    } finally { alert.mockRestore(); }
  });

  // E52 (OPEN_WORK.md, Chris 2026-12-05): "The idle current draw should also be removed since we cannot measure that
  // effectively". These replace B3.4/B4.1's three parked-draw card tests (a net park "Inconclusive", a rectified park an
  // "upper bound", a park under an annotation "Not judged"): the same board reads, and no Parked current row, figure or
  // verdict at all.
  it.each([['net (0.28+)', true], ['rectified (pre-0.28)', false], ['unknown integral', null]] as const)(
    'E52: a zeroed board reporting a 2 h park at 200 mA (%s) shows no Parked current row, figure or verdict', async (_n, net) => {
      await parkedAt200mA(net);
      patchFixtureDevice({ zeroed: 1 });
      setParams({ id: FIX.vehicleId });
      const V = Screen();
      const { text, tree } = await render(<V />);
      const flat = text.replace(/\s+/g, ' ');
      // The positive control: a full vehicle screen, opened by openVehicleDisclosures (its checks ran), so the
      // absences below are not read off a blank or collapsed render.
      expect(isFullVehicleScreen(tree)).toBe(true);
      expect(vehicleToggle(tree, 'vehicle-technical-toggle').props.accessibilityState).toEqual({ expanded: true });
      expect(flat).toContain('How this is calculated');
      expect(flat).not.toMatch(/Parked current|parked draw|parked-draw/i);
      expect(flat).not.toContain('200 mA');
      for (const w of ['Too high', 'Elevated', 'Inconclusive', 'upper bound', 'Taken out', 'not a judged draw']) expect(flat).not.toContain(w);
      expect(tree.root.findAll((n) => n.props?.testID === 'vehicle-parked-toggle')).toHaveLength(0);
    });

  it('a charging current at rest is not "drawing with everything off"', async () => {
    // Zeroed and rested two hours, so only the sign stands between +200 mA
    // (a trickle charger) and an accusation.
    patchFixtureDevice({ zeroed: 1 });
    fixtureStore.setState({ telemetry: fixtureTelemetry({ amps: 0.2 }) });
    setParams({ id: FIX.vehicleId });
    const V = Screen();
    const { text } = await render(<V />);
    expect(text).toContain('Right now');
    expect(text).not.toContain('drawing with everything off');
    // E52: parked and under 0.5 A, either sign, the current is not shown at all; the reason is.
    expect(text.replace(/\s+/g, ' ')).toContain(parkedCurrentText());
    expect(text).not.toMatch(/instant reading|200 mA/);
  });

  it('names a fault restart while reconnecting, on firmware that reports one (APP-RESET item 3)', async () => {
    patchFixtureDevice({ firmware: '0.27.0', last_error_code: 6 });
    fixtureStore.setState({ reconnecting: true, connection: { phase: 'idle' }, activeDeviceId: null });
    setParams({ id: FIX.vehicleId });
    const V = Screen();
    const { text } = await render(<V />);
    // E46 P1a (A.9 row 19): "Looking for the monitor…" in grey with [Stop]; the attempt count is in Explain.
    expect(text).toContain('Looking for the monitor');
    // RE-PINNED: the line now says "reported" and when that boot was, because the
    // stored code is an earlier boot's cause, not this drop's (lastRestart.ts).
    expect(text).toContain('Last reported restart: task watchdog');
    // The board does not know WHICH task starved; the screen must not say.
    expect(text).not.toContain('main loop blocked');
  });

  it("control: 0.25.0's reset byte is not interpreted, and a power-on is not a fault", async () => {
    fixtureStore.setState({ reconnecting: true, connection: { phase: 'idle' }, activeDeviceId: null });
    setParams({ id: FIX.vehicleId });
    const V = Screen();
    const { text } = await render(<V />);        // fixture: 0.25.0, code 6
    expect(text).toContain('Looking for the monitor');
    expect(text).not.toContain('Last reported restart');

    patchFixtureDevice({ firmware: '0.27.0', last_error_code: 1 });
    const { text: t2 } = await render(<V />);
    expect(t2).not.toContain('Last reported restart');
  });

  it('B4.1 review: the live caveat follows the newest calibration - Config "unzeroed" over a stale devices.zeroed = 1', async () => {
    patchFixtureDevice({ zeroed: 1 });
    // RE-PINNED by E52: a parked load of 800 mA, so the instant reading and its ± line are on the card.
    fixtureStore.setState({ telemetry: fixtureTelemetry({ amps: -0.8 }) });
    const base = (fixtureStore.getState().fleet as VehicleSummary[])[0];
    fixtureStore.setState({ fleet: [{ ...base, chargeInputs: { ...(base.chargeInputs ?? {}), cal: { deviceId: FIX.deviceId, zeroed: false } } as any }] });
    setParams({ id: FIX.vehicleId });
    const V = Screen();
    const flat = (await render(<V />)).text.replace(/\s+/g, ' ');
    // On the live card itself, right under the instant reading (the sentence also appears elsewhere).
    // E46 P1a (A.9 row 26d): the plain ± line follows the instant reading; the verbatim sentence is behind "About this
    // reading" (render() opens it), directly after it.
    expect(flat).toMatch(/\(not a verdict\) Current readings can be off by up to ± [\d.]+ m?A until the monitor's current sensor is zeroed\. About this reading This monitor's current channel has never been zeroed/);
  });

  it('B4.1 review round 2: with no zeroed in the charge inputs, the newest Config snapshot decides before the devices row', async () => {
    patchFixtureDevice({ zeroed: 1 });
    // RE-PINNED by E52: a parked load of 800 mA, so the instant reading and its ± line are on the card.
    fixtureStore.setState({ telemetry: fixtureTelemetry({ amps: -0.8 }) });
    const base = (fixtureStore.getState().fleet as VehicleSummary[])[0];
    fixtureStore.setState({ fleet: [{ ...base, chargeInputs: { ...(base.chargeInputs ?? {}), cal: { deviceId: FIX.deviceId } } as any }] });
    const spy = jest.spyOn(DB, 'latestDeviceCalibration').mockResolvedValue({
      device_id: FIX.deviceId, read_at: Math.floor(Date.now() / 1000) - 60, calibrated_at: null, volts_calibrated: 0, zeroed: 0,
      zero_temp_c: null, shunt_micro_ohm: null, v_gain_ppm: null, v_offset_uv: null, zero_counts: null, crc_proven: null,
      crc_enforced: null, crc_bad: null, reinits: null,
    } as any);
    try {
      setParams({ id: FIX.vehicleId });
      const V = Screen();
      const flat = (await render(<V />)).text.replace(/\s+/g, ' ');
      // E46 P1a (A.9 row 26d): as above, the verbatim sentence behind "About this reading".
      expect(flat).toMatch(/\(not a verdict\) Current readings can be off by up to ± [\d.]+ m?A until the monitor's current sensor is zeroed\. About this reading This monitor's current channel has never been zeroed/);
    } finally {
      spy.mockRestore();
      fixtureStore.setState({ fleet: [base] });
    }
  });
});

describe('problems - Settings -> Problems & events (JS build 40)', () => {
  const Screen = () => require('../src/app/problems').default;

  it('lists app errors and board restarts, newest first, and filters by category', async () => {
    const now = Date.now();
    await DB.insertAppEvent({
      id: 'smoke-1', epoch_ms: now - 60_000, category: 'sync', severity: 'error', code: 'sync.failed',
      message: 'Downloading from the board failed: GATT timeout', detail: 'bulk Samples stalled',
      device_id: FIX.deviceId, js_build: 40, firmware: '0.29.1',
    });
    await DB.recordLinkEvent(FIX.deviceId, 'up', 'boot=TASK_WDT', Math.floor(now / 1000) - 30,
      { resetReason: 6, uptimeMs: 11_000 });
    const P = Screen();
    const { tree, text } = await render(<P />);
    expect(text).toContain('Downloading from the board failed: GATT timeout');
    expect(text).toContain('Board restarted');
    // Newest first: the restart (30 s ago) above the sync failure (60 s ago).
    expect(text.indexOf('Board restarted')).toBeLessThan(text.indexOf('Downloading from the board failed'));

    const syncChip = tree.root.findAll((n) => n.props?.testID === 'problems-filter-sync' && typeof n.props?.onPress === 'function')[0];
    await act(async () => { syncChip.props.onPress(); });
    await settle();
    const filtered = textOf(tree.toJSON());
    expect(filtered).toContain('Downloading from the board failed');
    expect(filtered).not.toContain('Board restarted');
  });

  it('hides attempts to reach a board that was not nearby until the switch is on, and remembers it', async () => {
    const now = Date.now();
    await DB.setSyncWatermark('problems:show-routine', '', 0);
    await DB.insertAppEvent({
      id: 'smoke-away', epoch_ms: now - 10_000, category: 'connection', severity: 'warning', code: 'connect.failed',
      message: 'Could not connect to the board: Operation timed out', detail: null,
      device_id: FIX.deviceId, js_build: 44, firmware: null,
    });
    const P = Screen();
    const { tree, text } = await render(<P />);
    expect(text).toContain('Show connection attempts');
    expect(text).not.toContain('Could not connect to the board: Operation timed out');

    const sw = tree.root.findAll((n) => n.props?.testID === 'problems-show-routine' && typeof n.props?.onValueChange === 'function')[0];
    await act(async () => { sw.props.onValueChange(true); });
    await settle();
    expect(textOf(tree.toJSON())).toContain('Could not connect to the board: Operation timed out');
    expect(await DB.syncWatermark('problems:show-routine', '')).toBe(1);

    // Remembered: a fresh render opens with them shown.
    const again = await render(<P />);
    expect(again.text).toContain('Could not connect to the board: Operation timed out');
    await DB.setSyncWatermark('problems:show-routine', '', 0);
  });

  it('hides ordinary lost connections until "Show lost connections" is on, says how many, and remembers it', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    expect(await DB.syncWatermark('problems:show-link-lost', '')).toBe(0);   // default off
    // A walk away from the car: connected to a board up for days, lost, back an hour later.
    await DB.recordLinkEvent(FIX.deviceId, 'up', 'boot=POWERON uptime=418434.2s', nowS - 7200,
      { resetReason: 1, uptimeMs: 418_434_222 });
    await DB.recordLinkEvent(FIX.deviceId, 'down', 'link lost; BLE stack gave no error', nowS - 6000);
    await DB.recordLinkEvent(FIX.deviceId, 'up', 'boot=POWERON uptime=421340.1s', nowS - 3000,
      { resetReason: 1, uptimeMs: 418_434_222 + 4_200_000 });
    const P = Screen();
    const { tree, text } = await render(<P />);
    // Earlier tests in this file leave other drops in the shared database (some
    // of them kept), so count: turning the switch on adds exactly this one.
    const lostCount = (s: string) => s.split('Lost the connection to the board').length - 1;
    expect(text).toContain('Show lost connections');
    const hiddenCount = lostCount(text);
    // Firmware with no crash report: the reconnect after the drop goes with it.
    expect(text).toMatch(/1 routine disconnect and 1 reconnect hidden\./);
    // The caption says what is hidden and that everything else is shown.
    expect(text).toContain('Every other drop is shown');

    // A shared list says rows were hidden.
    const { Share } = require('react-native');
    const shareSpy = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as any);
    try {
      const shareBtn = () => tree.root.findAll((n) => n.props?.label === 'Share this list' && typeof n.props?.onPress === 'function')[0];
      await act(async () => { await shareBtn().props.onPress(); });
      expect(shareSpy).toHaveBeenCalledTimes(1);
      expect((shareSpy.mock.calls[0][0] as { message: string }).message)
        .toContain('1 routine disconnect and 1 reconnect hidden ("Show lost connections" is off)');

      const sw = tree.root.findAll((n) => n.props?.testID === 'problems-show-link-lost' && typeof n.props?.onValueChange === 'function')[0];
      expect(sw.props.value).toBe(false);
      await act(async () => { sw.props.onValueChange(true); });
      await settle();
      expect(lostCount(textOf(tree.toJSON()))).toBe(hiddenCount + 1);
      expect(await DB.syncWatermark('problems:show-link-lost', '')).toBe(1);
      // ...and it is its own switch: "Show connection attempts" did not move, on screen or on disk.
      const attempts = tree.root.findAll((n) => n.props?.testID === 'problems-show-routine' && typeof n.props?.onValueChange === 'function')[0];
      expect(attempts.props.value).toBe(false);
      expect(await DB.syncWatermark('problems:show-routine', '')).toBe(0);

      // Shown now, so the shared list no longer says they were hidden.
      await act(async () => { await shareBtn().props.onPress(); });
      expect((shareSpy.mock.calls[1][0] as { message: string }).message).not.toContain('"Show lost connections" is off');
    } finally {
      shareSpy.mockRestore();
    }

    // Remembered: a fresh render opens with them shown.
    const again = await render(<P />);
    expect(lostCount(again.text)).toBe(hiddenCount + 1);
    await DB.setSyncWatermark('problems:show-link-lost', '', 0);
  });

  it('opening the screen marks everything seen', async () => {
    await DB.setSyncWatermark('problems:seen', '', 0);
    const P = Screen();
    await render(<P />);
    expect(await DB.syncWatermark('problems:seen', '')).toBeGreaterThan(0);
  });
});

describe('diagnostics - Problems & events link', () => {
  it('the Last reset card links to every restart and problem', async () => {
    const D = require('../src/app/diagnostics').default;
    const { tree } = await render(<D />);
    const btn = tree.root.findAll((n) => n.props?.label === 'See every restart and problem' && typeof n.props?.onPress === 'function')[0];
    expect(btn).toBeDefined();
    await act(async () => { btn.props.onPress(); });
    expect(require('expo-router').__router.push).toHaveBeenCalledWith('/problems');
  });
});

describe('diagnostics - board storage (firmware 0.30.0, build 41)', () => {
  it('shows the board\'s own storage report, and says when firmware does not send one', async () => {
    const D = require('../src/app/diagnostics').default;
    // The fixture board (0.25.0) sends no storage report.
    const { text: before } = await render(<D />);
    expect(before).toContain('Board storage');
    expect(before).toContain('not reported (firmware before 0.30.0)');

    // A 0.30.0 board that refused its last save for lack of space.
    const t = fixtureTransport({ firmware: '0.30.0' });
    t.rawState = { ...t.rawState!, storage: {
      freeBlocks: 12, freeMinBlocks: 9, wavesStored: 12, lastSaveResult: 2, savesRefused: 3 } } as any;
    fixtureStore.setState({ transport: t } as any);
    const { text } = await render(<D />);
    const flat = text.replace(/\s+/g, ' ');
    expect(flat).toContain('The board had no room to save the last crank');
    expect(flat).toContain('48 KB free of 896 KB');
    expect(flat).toContain('3 writes were refused for lack of space');
  });
});

/**
 * Build 47: resting voltage, the way cranks have always been shown - a list,
 * a detail page, and the vehicle card that leads to both. Appended LAST on
 * purpose: these seed a day's rest into the shared database, and nothing
 * after them reads the vehicle screen's last 24 hours.
 */
describe('build 47 - resting voltage (OCV) readings', () => {
  /**
   * A drive, then `hours` parked: the board's 10 s capture for 70 minutes of
   * a battery relaxing from +40 mV, then a reading a minute with a slow drain.
   * With `board`, the board's own 65-minute reading is recorded as a sync
   * would record it. Returns when the rest began.
   */
  async function seedRest(t0: number, hours: number, board: boolean): Promise<number> {
    const rows: { epochS: number; volts: number; amps: number; tempC: number | null; soc: number | null }[] = [];
    for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: t0 + s, volts: 14.1, amps: 18, tempC: 30, soc: null });
    const rest0 = t0 + 20 * 60 + 10;
    const v = (s: number) => 12.62 + 0.04 * Math.exp(-s / 900) - 0.002 * (s / 3600);
    for (let s = 0; s <= hours * 3600; s += s < 70 * 60 ? 10 : 60) {
      rows.push({ epochS: rest0 + s, volts: +v(s).toFixed(3), amps: -0.05, tempC: 28, soc: null });
    }
    await DB.insertSamples(FIX.deviceId, rows as any);
    if (board) {
      const mean = (a: number, b: number) => { let n = 0, sum = 0; for (let s = a * 60; s < b * 60; s += 10) { sum += v(s); n++; } return sum / n; };
      const v0 = mean(5, 25), v1 = mean(25, 45), v2 = mean(45, 65);
      const ext = (v0 * v2 - v1 * v1) / (v0 - 2 * v1 + v2);
      await DB.recordEstimatorState(FIX.deviceId, fakeRawState({
        lastOcvEpoch: rest0 + 3900, lastOcvVolts: ext, lastOcvTempC: 28, lastOcvRestedS: 3900,
        ocvMethod: 1 as any, ocvV0: v0, ocvV1: v1, ocvV2: v2, ocvExtrapolated: ext, reboots: 7,
      }), rest0 + 3900 + 120);
    }
    return rest0;
  }

  it('the list shows each rest with the reading that counts, and how the prediction did', async () => {
    const rest0 = await seedRest(Math.floor(Date.now() / 1000) - 6 * 86400, 5, true);
    setParams({ id: FIX.vehicleId });
    const L = require('../src/app/rests/[id]').default;
    const { text, tree } = await render(<L />);
    const flat = text.replace(/\s+/g, ' ');
    expect(flat).toContain('The reading that counts now');
    // A 5-hour reading is counted but not called settled (12 h, data review 2026-10-20 3.3).
    // RE-PINNED by B4.2 (plan OCV-1): the reading's own tier pill replaces "Settled" and "Rested 4 h+ - may read
    // high". This seeded rest holds one temperature for 5 h - a stuck sensor under B1.6's parked rule - so its
    // charge figure is withheld for the temperature, and no percentage is printed.
    expect(flat).toContain('No charge figure - temperature not measured');
    expect(flat).not.toContain('Rested 4 h+');
    expect(flat).not.toMatch(/\bSettled\b/);
    expect(flat).not.toMatch(/\d+ ?% charge/);
    expect(flat).toMatch(/65-min 12\.\d{3} V → 12\.\d{3} V later \(-\d+ mV\)/);
    // A row opens its rest.
    const row = tree.root.findAll((n) => typeof n.props?.onPress === 'function'
      && textOf((n as any).children ?? null).includes('Parked'))[0];
    await act(async () => { row.props.onPress(); });
    expect(require('expo-router').__router.push).toHaveBeenCalledWith(`/rest/${FIX.deviceId}:${rest0}?vehicle=${FIX.vehicleId}`);
  });

  it('the detail page shows every reading, the board\'s workings and the curve', async () => {
    const rest0 = await seedRest(Math.floor(Date.now() / 1000) - 4 * 86400, 5, true);
    setParams({ id: `${FIX.deviceId}:${rest0}` });
    const D = require('../src/app/rest/[id]').default;
    const { text } = await render(<D />);
    const flat = text.replace(/\s+/g, ' ');
    expect(flat).toContain('Every reading in this rest');
    expect(flat).toContain('Board · 65-min prediction');
    expect(flat).toContain('From the log · latest quiet reading');
    expect(flat).toContain('Counts');
    expect(flat).toContain('V0 · 5–25 min');
    expect(flat).toMatch(/\(V0·V2 − V1²\) \/ \(V0 − 2·V1 \+ V2\) = 12\.\d{3} V/);
    expect(flat).toContain('The logged readings give the same windows to within 3 mV');
    expect(flat).toContain('The first 70 minutes');
    expect(flat).toContain('Other ways to predict it');
    // GONE by E58 (Chris, 2026-12-09, after Luke asked "Why is this here again?"): the "Resting voltage, two ways"
    // panel - the board's 65-minute reading beside the EMA tracking average and the EMA-slope projection. It led
    // with the uncorrected 65-minute reading, which E52 found reads high in a car. The 65-minute reading stays in
    // the list above with its workings (and how far it reads high, below); the reading that counts is unchanged.
    expect(flat).not.toContain('Resting voltage, two ways');
    expect(flat).not.toMatch(/EMA|tracking average|Tracking average/);
    // E58 (moved from that panel): the 65-minute number keeps how far it read high, in its own workings (open on arrival).
    expect(flat).toContain('Taken once, at 65 minutes. On one car it read 17-42 mV above the voltage 4 h after the rest began, 42-116 mV above it at 8 h and 75-186 mV above it at 12 h (10 rests, data review 2026-10-20).');
  });

  /**
   * Plan B1.7: the comparison rows' caveats, as a person opening them reads
   * them. The old ones ("Best fit measured so far", "genuinely rested",
   * "20-115 mV") said the opposite of the 2026-10-20 data.
   */
  it('B1.7: opening a comparison row shows the 12-hour bias, not the old reassurance', async () => {
    const rest0 = await seedRest(Math.floor(Date.now() / 1000) - 3 * 86400, 5, true);
    setParams({ id: `${FIX.deviceId}:${rest0}` });
    const D = require('../src/app/rest/[id]').default;
    const { tree } = await render(<D />);
    const open = async (label: string) => {
      const row = tree.root.findAll((n) => typeof n.props?.onPress === 'function'
        && typeof n.props?.accessibilityLabel === 'string' && n.props.accessibilityLabel.startsWith(`${label},`))[0];
      expect(row).toBeDefined();
      await act(async () => { row.props.onPress(); });
      return textOf(tree.toJSON()).replace(/\s+/g, ' ');
    };
    const power = await open('Power law, every sample');
    // B3.1: 10 rests - a fit is refused on the 2 whose readings have no measured temperature.
    expect(power).toContain('Fits the first hours closely, but fitted to the first 65 minutes it read 76-205 mV above the 12-hour value and fitted to 4 h 60-170 mV (10 rests, one car). Its infinite-time value is not meaningful - a power law never settles.');
    expect(power).not.toContain('Best fit measured so far');
    const str = await open('Stretched exponential, every sample');
    expect(str).toContain('Reads high at 12 h like the power law (77-206 mV from 65 minutes).');
    // B3.1 (OCV-3): the truth row is the quiet median 12 h after the stop, raw and at 25 °C.
    const m12 = await open('Measured 12 h after the engine stopped (raw)');
    expect(m12).toContain('The quiet terminal voltage 12 h after the engine stopped (median of the readings within 5 minutes). Not the settled OCV: on this car it was still falling 5-17 mV/h at 12 h');
    expect(m12).not.toMatch(/ground truth/i);
    expect(m12).not.toContain('genuinely rested');
    expect(m12).not.toContain('20-115');
  });

  it('B1.7: a rest with no 65-minute reading explains the blank with the data review\'s ranges', async () => {
    // A straight-line fall for 3 h: the board's rules refuse it (no 65-minute
    // reading), so the row's caveat is what the panel prints under the dash.
    const t0 = Math.floor(Date.now() / 1000) - 5 * 86400;
    const rows: { epochS: number; volts: number; amps: number; tempC: number | null; soc: number | null }[] = [];
    for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: t0 + s, volts: 14.1, amps: 18, tempC: 30, soc: null });
    const rest0 = t0 + 20 * 60 + 10;
    for (let s = 0; s <= 3 * 3600; s += s < 70 * 60 ? 10 : 60) {
      rows.push({ epochS: rest0 + s, volts: +(12.78 - 0.015 * (s / 3600)).toFixed(4), amps: -0.03, tempC: 28 + (Math.floor(s / 600) % 2) * 0.0625, soc: null });
    }
    await DB.insertSamples(FIX.deviceId, rows as any);
    setParams({ id: `${FIX.deviceId}:${rest0}` });
    const D = require('../src/app/rest/[id]').default;
    // RE-PINNED by E58: the two-ways panel that printed the data review's ranges under its dash is gone. The blank is
    // explained by the reading's own row (why the board's rules refused it); the ranges are about a 65-minute number,
    // so they sit in the workings of a reading that has one (the detail-page test above), never under a blank.
    const flat = (await render(<D />)).text.replace(/\s+/g, ' ');
    expect(flat).toMatch(/Every reading in this rest No 65-min reading .* · it was not slowing down enough to predict where it would settle —/);
    expect(flat).toContain('How the 65-minute reading works No 65-min reading');
    expect(flat).not.toContain('Taken once, at 65 minutes');
    expect(flat).not.toContain('20-115');
    expect(flat).not.toContain('Resting voltage, two ways');
  });

  it('control: a rest the board never reported is rebuilt from its log, and says so', async () => {
    const rest0 = await seedRest(Math.floor(Date.now() / 1000) - 2 * 86400, 3, false);
    setParams({ id: `${FIX.deviceId}:${rest0}` });
    const D = require('../src/app/rest/[id]').default;
    const { text } = await render(<D />);
    const flat = text.replace(/\s+/g, ' ');
    expect(flat).toContain('Rebuilt from the log · 65-min');
    expect(flat).toContain('rebuilt it from the board\'s log with the board\'s own rules');
    expect(flat).not.toContain('Board · 65-min prediction');
  });

  it('the vehicle card shows the latest settled reading - not the 65-minute one - and links to all of them', async () => {
    const rest0 = await seedRest(Math.floor(Date.now() / 1000) - 6 * 3600, 5, true);
    setParams({ id: FIX.vehicleId });
    const V = require('../src/app/vehicle/[id]').default;
    const { text, tree } = await render(<V />);
    const flat = text.replace(/\s+/g, ' ');
    expect(flat).toContain('Resting voltage');
    expect(flat).toContain('See all');
    expect(flat).toContain('Every reading in this rest, and how it was worked out');
    // 4-5 h: a drive seeded earlier in this file, an hour ago, ends the rest.
    expect(flat).toMatch(/Latest 12\.\d{3} V .* Read from the log \(10-min average\) [45]\.\d h after the engine stopped/);
    expect(flat).toMatch(/The 65-minute reading was 12\.\d{3} V; the battery read \d+ mV lower later\./);
    // B4.1 (OCV-1), 4-12 h: the newest direct reading with its volts tier and the hours since the stop; the
    // percentage withheld while its range is wider than the Rough bar (section 10: "Charge withheld").
    expect(flat).toMatch(/The newest reading off the rested battery: 12\.\d\d V, [45]\.\d h after engine stop \((Rough|Estimated|Good)\)/);
    // This seeded rest's temperature is one flat 28 °C for 5 h - a stuck sensor under B1.6's parked rule - so
    // the percentage is refused for the temperature before its width is even asked.
    expect(flat).toMatch(/Implies — (withheld - |temperature not measured)/);
    // GONE by E58 (Luke, 2026-12-09: "Why is this here again?"): the two-ways panel under the card. The card above
    // (the reading that counts, and the 65-minute reading's measured gap) is what stays.
    expect(flat).not.toContain('Resting voltage, two ways');
    expect(flat).not.toMatch(/EMA/);
    const card = tree.root.findAll((n) => typeof n.props?.onPress === 'function'
      && textOf((n as any).children ?? null).includes('Every reading in this rest'))[0];
    await act(async () => { card.props.onPress(); });
    // Audit #8: the reading's own time travels with the windowed id, so the
    // detail screen (built from the whole log) can find it either way.
    expect(require('expo-router').__router.push).toHaveBeenCalledWith({
      pathname: '/rest/[id]', params: { vehicle: FIX.vehicleId, id: `${FIX.deviceId}:${rest0}`, at: expect.stringMatching(/^\d+$/) },
    });
  });

  /**
   * E58 (OPEN_WORK.md, Chris 2026-12-09: "remove that text jargon and the extra text that we don't need to see"): with
   * every section open, the method panels hold no superseded row (each was withheld with a decision number as its
   * reason) and there is no two-ways panel. The rows that stay are still there. SYNTHETIC rest.
   */
  it('E58: every section open - no superseded method row, no two-ways panel, the other rows kept', async () => {
    await seedRest(Math.floor(Date.now() / 1000) - 6 * 3600, 5, true);
    setParams({ id: FIX.vehicleId });
    const V = require('../src/app/vehicle/[id]').default;
    const { tree, text } = await render(<V />);
    const panels = tree.root.findAll((n) => typeof n.type !== 'string' && Array.isArray(n.props?.methods) && typeof n.props?.title === 'string');
    const byTitle = new Map(panels.map((p) => [p.props.title as string, (p.props.methods as { id: string }[]).map((m) => m.id)]));
    expect([...byTitle.keys()]).toEqual(expect.arrayContaining(['State of charge', 'State of health', 'End of life']));
    expect(byTitle.has('Resting voltage, two ways')).toBe(false);
    const ids = [...byTitle.values()].flat();
    for (const gone of ['ocv-cdr-line', 'r0-sae-endpoint', 'soh-regression', 'r0-endpoint-arrhenius', 'temp-arrhenius']) expect(ids).not.toContain(gone);
    expect(byTitle.get('State of charge')).toEqual(expect.arrayContaining(['ocv', 'ocv-settling-corrected', 'terminal']));
    expect(byTitle.get('End of life')).toEqual(['wear-trend']);
    const flat = text.replace(/\s+/g, ' ');
    expect(flat).not.toMatch(/superseded|decision D\d|ledger row|\(D3[45]\)/);
  });

  /**
   * R2 (field data 2026-10-06): an hour or two after a drive the newest rest
   * is surface charge - 12.778 V "100%" on Lukesmobile 1.3 h after a hot
   * drive. The card and the list's header lead with the last rest that
   * settled and name the newer one as still settling. Three days ahead of the
   * rests above, so none of them is in the screen's 24 hours.
   */
  it('R2: after a drive the card and the list lead with the last settled reading, and say the newer one is settling', async () => {
    const realNow = Date.now();
    const later = realNow + 3 * 86400 * 1000;
    const nowS = Math.floor(later / 1000);
    const rows: { epochS: number; volts: number; amps: number; tempC: number | null; soc: number | null }[] = [];
    // The temperature steps one sensor LSB (0.0625 C) every 10 minutes: a working
    // sensor. A flat 28.00 C for 5 h is a stuck one under B1.6's parked rule,
    // and its percentage would rightly be withheld.
    const park = (t0: number, hours: number, v: (s: number) => number) => {
      for (let s = 0; s <= hours * 3600; s += s < 70 * 60 ? 10 : 60) {
        rows.push({ epochS: t0 + s, volts: +v(s).toFixed(4), amps: -0.03, tempC: 28 + (Math.floor(s / 600) % 2) * 0.0625, soc: null });
      }
    };
    const restB0 = nowS - 3 * 3600;
    const driveT0 = restB0 - 20 * 60 - 10;
    const restA0 = driveT0 - 5 * 3600 - 60;
    for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: restA0 - 20 * 60 - 10 + s, volts: 14.1, amps: 15, tempC: 35, soc: null });
    park(restA0, 5, (s) => 12.60 + 0.06 * Math.exp(-s / 1800));
    for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: driveT0 + s, volts: 14.1, amps: 15, tempC: 40, soc: null });
    // A straight-line fall: the board's rules refuse it, so no 65-minute reading - 'settling'.
    park(restB0, 3, (s) => 12.78 - 0.015 * (s / 3600));
    await DB.insertSamples(FIX.deviceId, rows as any);
    jest.setSystemTime(later);
    try {
      setParams({ id: FIX.vehicleId });
      const V = require('../src/app/vehicle/[id]').default;
      const v = (await render(<V />)).text.replace(/\s+/g, ' ');
      expect(v).toMatch(/Latest 12\.60\d V .* Read from the log \(10-min average\) 5\.0 h after the engine stopped/);
      expect(v).toMatch(/Driven since\. Parked 3\.0 h now; it last read 12\.73\d V at .+, 3\.0 h in, still settling/);
      expect(v).not.toMatch(/Latest 12\.7\d{2} V/);
      await unmountAll();
      const L = require('../src/app/rests/[id]').default;
      const l = (await render(<L />)).text.replace(/\s+/g, ' ');
      // RE-PINNED by B4.2 (plan OCV-1): a 5-hour reading's charge is its qualified figure, and at 5 h the
      // settling bound with the beyond-12 h term is wider than the Rough bar - so no percentage, and the reason.
      expect(l).toMatch(/The reading that counts now 12\.60\d V no charge figure yet - still settling \(the range is wider than the Rough bar\) Read from the log \(10-min average\) 5\.0 h after the engine stopped/);
      expect(l).not.toMatch(/\d+ ?% charge/);
      expect(l).toMatch(/Driven since\. Parked 3\.0 h now; it last read 12\.73\d V at .+, 3\.0 h in, still settling/);
      await unmountAll();
      // Audit #11: an hour on with no new reading, "now" moves and the reading's age does not.
      jest.setSystemTime(later + 3600 * 1000);
      const v2 = (await render(<V />)).text.replace(/\s+/g, ' ');
      expect(v2).toMatch(/Driven since\. Parked 4\.0 h now; it last read 12\.73\d V at .+, 3\.0 h in, still settling/);
    } finally {
      jest.setSystemTime(realNow);
    }
  });
});


/*
 * B4.1 (OCV-1 and the B3.1 hand-off): the resting card under 65 minutes, and the OCV methods' hint when the
 * log did not see the engine stop. Each moves "now" well past everything seeded above, so the screen's 24 h
 * log holds only its own rows.
 */
describe('B4.1 - the resting-voltage card by the time since the stop', () => {
  const V = () => require('../src/app/vehicle/[id]').default;
  const park = (rows: any[], t0: number, mins: number, v: (s: number) => number) => {
    for (let s = 0; s <= mins * 60; s += 10) {
      rows.push({ epochS: t0 + s, volts: +v(s).toFixed(4), amps: -0.03, tempC: 28 + (Math.floor(s / 600) % 2) * 0.0625, soc: null });
    }
  };

  it('0-65 min: "Terminal now (10-min average) - settling", no percentage', async () => {
    const realNow = Date.now();
    const later = realNow + 20 * 86400 * 1000;
    const nowS = Math.floor(later / 1000);
    const rows: any[] = [];
    const rest0 = nowS - 40 * 60;
    for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: rest0 - 20 * 60 - 10 + s, volts: 14.1, amps: 15, tempC: 35, soc: null });
    park(rows, rest0, 40, (s) => 12.70 + 0.08 * Math.exp(-s / 900));
    await DB.insertSamples(FIX.deviceId, rows);
    jest.setSystemTime(later);
    // No earlier settled reading anywhere (a first rest): the board's and the stored readings seeded by the
    // tests above would otherwise lead the card (R2), with this rest named under them as still settling.
    const b1 = jest.spyOn(DB, 'listBoardOcv').mockResolvedValue([]);
    const b2 = jest.spyOn(DB, 'listOcv').mockResolvedValue([]);
    try {
      setParams({ id: FIX.vehicleId });
      const Vs = V();
      const flat = (await render(<Vs />)).text.replace(/\s+/g, ' ');
      // A rest under 65 minutes has no reading yet (none before the CDR windows end): the card says what the
      // terminal reads now, that it is settling, and gives no percentage.
      expect(flat).toMatch(/Terminal now \(10-min average\) - settling: 12\.\d\d V, 0\.\d h after engine stop\. No percentage until it has rested/);
      expect(flat).not.toContain('No resting readings yet');
      expect(flat).not.toMatch(/Implies \d/);
    } finally {
      b1.mockRestore();
      b2.mockRestore();
      jest.setSystemTime(realNow);
    }
  });

  it('the OCV methods count from the log\'s first row when the stop was not seen (and from the stop when it was)', async () => {
    const realNow = Date.now();
    const later = realNow + 40 * 86400 * 1000;
    const nowS = Math.floor(later / 1000);
    const rows: any[] = [];
    // Parked rows only: the log never shows the engine running before them.
    park(rows, nowS - 2 * 3600, 115, (s) => 12.66 + 0.03 * Math.exp(-s / 1800));
    await DB.insertSamples(FIX.deviceId, rows);
    jest.setSystemTime(later);
    try {
      setParams({ id: FIX.vehicleId });
      const Vs = V();
      const flat = (await render(<Vs />)).text.replace(/\s+/g, ' ');
      expect(flat).toContain('Each predicts the voltage 12 hours after the log on this phone began (the engine stop was not seen');
      expect(flat).not.toContain('Each predicts the voltage 12 hours after the engine stopped');
    } finally {
      jest.setSystemTime(realNow);
    }
  });

  /*
   * B4.1 review round 2: a calibration made AFTER a reading never calibrates it. The reviewer's case: a
   * voltage calibration 5 days ago, the shown rest a settled board 65-minute reading 10 days ago, and a 24 h
   * log (whose oldest row the screen used to judge every reading by). SYNTHETIC wiring check.
   * RE-PINNED by E58: this read the caps off the two-ways panel, which is gone (Chris, 2026-12-09). The same rule now
   * reaches the screen only through the resting-voltage card's restVoltsCalibrated call on the shown rest, so the
   * check reads that call's verdict for the rest holding the board's 12.58 V reading (the rule's own cases are in
   * vehicleView.test.ts).
   */
  const cardCalibrated = async (calAgeDays: number) => {
    const realNow = Date.now();
    const later = realNow + (60 + calAgeDays) * 86400 * 1000;
    const nowS = Math.floor(later / 1000);
    const rows: any[] = [];
    // A drive and 20 minutes parked in the last hour: the log is current but holds no reading of its own.
    for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: nowS - 40 * 60 + s, volts: 14.1, amps: 15, tempC: 35, soc: null });
    park(rows, nowS - 20 * 60 + 10, 19, (s) => 12.75 + 0.05 * Math.exp(-s / 900));
    await DB.insertSamples(FIX.deviceId, rows);
    jest.setSystemTime(later);
    const readAt = nowS - 10 * 86400;
    const b1 = jest.spyOn(DB, 'listBoardOcv').mockResolvedValue([{
      epoch_s: readAt, method: 3, volts: 12.58, temp_c: 25, rested_s: 65 * 60, v0: 12.6, v1: 12.59, v2: 12.58, extrapolated: null,
    }] as any);
    const b2 = jest.spyOn(DB, 'listOcv').mockResolvedValue([]);
    const base = (fixtureStore.getState().fleet as VehicleSummary[])[0];
    fixtureStore.setState({
      startupError: null,
      fleet: [{
        ...base,
        chargeInputs: {
          ...(base.chargeInputs ?? {}),
          cal: { deviceId: FIX.deviceId, zeroed: false, voltsCalibrated: true, voltsCalibratedAtS: nowS - calAgeDays * 86400 },
        } as any,
      }],
    });
    const VV = require('../src/domain/vehicleView');
    const spy = jest.spyOn(VV, 'restVoltsCalibrated');
    // And what the card shows from it: the qualified reading the card builds for the board's 12.58 V.
    const OQ = require('../src/domain/ocvQuality');
    const qr = jest.spyOn(OQ, 'qualifiedReading');
    try {
      setParams({ id: FIX.vehicleId });
      const Vs = V();
      const { tree, text } = await render(<Vs />);
      expect(tree.root.findAll((n) => n.props?.title === 'Resting voltage, two ways')).toHaveLength(0);
      // The card shows the board's reading (the shown rest), so its verdict is the one on screen.
      expect(text.replace(/\s+/g, ' ')).toMatch(/Resting voltage 12\.58 V/);
      const verdicts = spy.mock.calls
        .map((c, i) => ({ rest: c[1] as any, out: spy.mock.results[i].value as boolean }))
        .filter((x) => (x.rest?.readings65 ?? []).some((r: any) => r.volts === 12.58))
        .map((x) => x.out);
      expect(verdicts.length).toBeGreaterThan(0);
      expect(new Set(verdicts).size).toBe(1);
      const shown = qr.mock.calls
        .map((c, i) => ({ volts: c[0] as number, opts: c[1] as any, out: qr.mock.results[i].value as any }))
        // The card's own call carries the battery's domain with its device id; the rest builder's paired calls
        // (shownCharge.shownRests builds every rest both uncalibrated and calibrated, then keeps one per rest) do not.
        .filter((x) => x.volts === 12.58 && x.opts?.source === 'board-65' && x.opts?.domain?.device === FIX.deviceId);
      expect(shown.length).toBeGreaterThan(0);
      for (const x of shown) {
        expect(x.opts.voltsCalibrated).toBe(verdicts[0]);
        expect((x.out.voltsQ.caps as string[]).includes('uncalibrated-volts')).toBe(!verdicts[0]);
      }
      return verdicts[0];
    } finally {
      qr.mockRestore();
      spy.mockRestore();
      b1.mockRestore();
      b2.mockRestore();
      fixtureStore.setState({ fleet: [base] });
      jest.setSystemTime(realNow);
    }
  };

  it('B4.1 review round 2: a calibration 5 days ago does not calibrate a board reading 10 days old (the resting-voltage card)', async () => {
    expect(await cardCalibrated(5)).toBe(false);
  });

  it('B4.1 review round 2, control: a calibration 11 days ago, before the reading, is credited', async () => {
    expect(await cardCalibrated(11)).toBe(true);
  });

  /*
   * B4.1 review round 3: the 65 min-4 h row is "Rough at best" for the WHOLE line (plan B4.1 table), the volts
   * as well as the percentage. The reviewer's case: a board 65-minute reading taken 2 h ago leads the card
   * (R2), and the line used to end in voltsQ's own "(Estimated)" under a "(Rough at best)" headline, while the
   * two-ways panel below rated the same reading Rough. SYNTHETIC wiring check.
   */
  it('B4.1 review round 3: 65 min-4 h - a board 65-minute reading 2 h old is Rough at best on the whole line', async () => {
    const realNow = Date.now();
    const later = realNow + 120 * 86400 * 1000;
    const nowS = Math.floor(later / 1000);
    jest.setSystemTime(later);
    const b1 = jest.spyOn(DB, 'listBoardOcv').mockResolvedValue([{
      epoch_s: nowS - 2 * 3600, method: 3, volts: 12.62, temp_c: 25, rested_s: 65 * 60, v0: 12.64, v1: 12.63, v2: 12.625, extrapolated: null,
    }] as any);
    const b2 = jest.spyOn(DB, 'listOcv').mockResolvedValue([]);
    try {
      setParams({ id: FIX.vehicleId });
      const Vs = V();
      const flat = (await render(<Vs />)).text.replace(/\s+/g, ' ');
      const line = flat.match(/The board's 65-minute reading \(Rough at best\): 12\.62 V, [^()]*?(\([^)]*\) )?\(([A-Za-z]+)\)/);
      expect(line).not.toBeNull();
      // The volts tier is never better than the row: Rough (the cap only lowers).
      expect(line![2]).toBe('Rough');
      expect(flat).not.toMatch(/The board's 65-minute reading \(Rough at best\): [^.]*\((Estimated|Good|Confirmed)\)/);
    } finally {
      b1.mockRestore();
      b2.mockRestore();
      jest.setSystemTime(realNow);
    }
  });

  /*
   * B4.1 review round 4: a board 65-minute reading whose LOG clock is under 65 min (the board's clock behind the
   * log, or a log hole opened the rest; 7402 has such readings 1.4 and 19 min after the logged rest start). It
   * is named as the board's reading, never headlined as a terminal 10-minute average, and no percentage.
   */
  it('B4.1 review round 4: a board 65-minute reading 19 min into the logged rest is not "Terminal (10-min average)"', async () => {
    const realNow = Date.now();
    const later = realNow + 130 * 86400 * 1000;
    const nowS = Math.floor(later / 1000);
    const rows: any[] = [];
    // 40 min of logged rest: the log cannot rebuild a 65-minute reading, so the board's is the one shown.
    const rest0 = nowS - 40 * 60;
    for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: rest0 - 20 * 60 - 10 + s, volts: 14.1, amps: 15, tempC: 35, soc: null });
    park(rows, rest0, 40, (s) => 12.66 + 0.06 * Math.exp(-s / 900));
    await DB.insertSamples(FIX.deviceId, rows);
    jest.setSystemTime(later);
    const b1 = jest.spyOn(DB, 'listBoardOcv').mockResolvedValue([{
      epoch_s: rest0 + 19 * 60, method: 3, volts: 12.68, temp_c: 28, rested_s: 65 * 60, v0: 12.70, v1: 12.69, v2: 12.685, extrapolated: null,
    }] as any);
    const b2 = jest.spyOn(DB, 'listOcv').mockResolvedValue([]);
    try {
      setParams({ id: FIX.vehicleId });
      const Vs = V();
      const flat = (await render(<Vs />)).text.replace(/\s+/g, ' ');
      expect(flat).toMatch(/The board's 65-minute reading - the clock here shows under 65 min of rest: 12\.68 V, 0\.3 h after engine stop \(Rough\)/);
      expect(flat).toContain('withheld - the rest behind it cannot be placed (under 65 min on the clock here)');
      // Never headlined as a terminal average (the live terminal line below is the log's own, 12.67 V).
      expect(flat).not.toMatch(/Terminal (now )?\(10-min average\) - settling: 12\.68 V/);
      expect(flat).not.toMatch(/Implies \d/);
    } finally {
      b1.mockRestore();
      b2.mockRestore();
      jest.setSystemTime(realNow);
    }
  });

  /*
   * B4.5's hand-off (round 4): the export withholds implied_soc_pct for a reading whose REST lies under a
   * window excluding 'ocv'; the vehicle card does the same. The window covers the rest behind the reading but
   * not the reading's instant, so a check at the instant alone would let the percentage through.
   */
  it('B4.1 review round 4: a reading whose rest lies under an ocv-excluding window prints no percentage', async () => {
    const realNow = Date.now();
    const later = realNow + 150 * 86400 * 1000;
    const nowS = Math.floor(later / 1000);
    const rows: any[] = [];
    const rest0 = nowS - 14 * 3600;
    for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: rest0 - 20 * 60 - 10 + s, volts: 14.1, amps: 15, tempC: 25, soc: null });
    park(rows, rest0, 14 * 60, (s) => 12.62 + 0.04 * Math.exp(-s / 900) - 0.002 * (s / 3600));
    await DB.insertSamples(FIX.deviceId, rows);
    jest.setSystemTime(later);
    const b1 = jest.spyOn(DB, 'listBoardOcv').mockResolvedValue([]);
    const b2 = jest.spyOn(DB, 'listOcv').mockResolvedValue([]);
    const id = `${FIX.deviceId}:MULTISTREAM_WINDOW:${rest0 + 3600}`;
    try {
      setParams({ id: FIX.vehicleId });
      const Vs = V();
      const before = (await render(<Vs />)).text.replace(/\s+/g, ' ');
      // Control: without the window the card prints its qualified percentage.
      expect(before).toMatch(/Resting voltage [\d.]+ V · [^·]+ · [^·]+ See all Latest 12\.\d{3} V Implies \d+%/);
      await DB.upsertAnnotation({
        id, device_id: FIX.deviceId, kind: 'MULTISTREAM_WINDOW', from_s: rest0 + 3600, to_s: rest0 + 2 * 3600, source: 'owner', detector: null,
        detector_version: null, params: null, note: 'B4.1 round 4 smoke', retracted_at: null, created_at: nowS, updated_at: nowS,
      });
      const after = (await render(<Vs />)).text.replace(/\s+/g, ' ');
      // RE-PINNED (B5.4, Simulator check): the window in plain words; the raw kind name reached the user.
      expect(after).toMatch(/Resting voltage [\d.]+ V · [^·]+ · [^·]+ See all Latest 12\.\d{3} V Implies — withheld - inside a data-quality window that excludes resting voltage \(two log streams from one board\)/);
      expect(after).not.toContain('MULTISTREAM_WINDOW');
      expect(after).not.toMatch(/Implies \d+%/);
    } finally {
      await DB.retractAnnotation(id);
      b1.mockRestore();
      b2.mockRestore();
      jest.setSystemTime(realNow);
    }
  });

  /* B4.1 review round 3: the 12 h+ state, a 14 h logged rest after a drive, with no board or stored reading. */
  it('B4.1 review round 3: 12 h or more - "Rested 12 h or more" with the volts, the time since the stop and the tier', async () => {
    const realNow = Date.now();
    const later = realNow + 140 * 86400 * 1000;
    const nowS = Math.floor(later / 1000);
    const rows: any[] = [];
    const rest0 = nowS - 14 * 3600;
    for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: rest0 - 20 * 60 - 10 + s, volts: 14.1, amps: 15, tempC: 35, soc: null });
    park(rows, rest0, 14 * 60, (s) => 12.62 + 0.04 * Math.exp(-s / 900) - 0.002 * (s / 3600));
    await DB.insertSamples(FIX.deviceId, rows);
    jest.setSystemTime(later);
    const b1 = jest.spyOn(DB, 'listBoardOcv').mockResolvedValue([]);
    const b2 = jest.spyOn(DB, 'listOcv').mockResolvedValue([]);
    try {
      setParams({ id: FIX.vehicleId });
      const Vs = V();
      const flat = (await render(<Vs />)).text.replace(/\s+/g, ' ');
      expect(flat).toMatch(/Rested 12 h or more: 12\.\d\d V, 1[34]\.\d h after engine stop \((Rough|Estimated|Good|Confirmed)\)/);
      expect(flat).not.toContain('(Rough at best)');
    } finally {
      b1.mockRestore();
      b2.mockRestore();
      jest.setSystemTime(realNow);
    }
  });
});

describe('B4.1 - MethodComparison renders a withheld qualifier as "—" with its reason', () => {
  it('a row whose own qualifier is withheld never prints its value', async () => {
    const { MethodComparison } = require('../src/ui/MethodComparison');
    const w = { quantity: 'charge_pct', value: null, lo: null, hi: null, tier: 'withheld', caps: [], terms: [], reason: 'the monitor\'s count is withheld: fault in window', unlocks: [] };
    const ok = { quantity: 'charge_pct', value: 64, lo: 50, hi: 80, tier: 'rough', caps: [], terms: [], reason: '', unlocks: [] };
    const methods = [
      { id: 'coulomb', label: 'Coulomb counting (monitor)', basis: 'b', caveat: 'c', value: 42, unit: '%', primary: true, qualified: w },
      { id: 'coulomb-phone', label: 'Coulomb counting (phone)', basis: 'b', caveat: 'c', value: 64, unit: '%', qualified: ok },
    ];
    const flat = (await render(<MethodComparison title="State of charge" methods={methods} />)).text.replace(/\s+/g, ' ');
    expect(flat).not.toContain('42.0%');
    expect(flat).toMatch(/State of charge — Coulomb counting \(monitor\)/);
    expect(flat).toContain("Not shown: the monitor's count is withheld: fault in window.");
    // B4.1 review: a qualified compared row shows its tier and its qualifier's grid - "≈65%" for a Rough
    // 64 (5-point steps), never "64.0%", which claims a precision the range does not carry.
    expect(flat).toContain('Coulomb counting (phone) · Rough ≈65%');
    expect(flat).not.toContain('64.0%');
    // The vehicle screen's panels print it without the sign (OPEN_WORK E15): same grid, same tier word beside it.
    const plain = (await render(<MethodComparison plain title="State of charge" methods={methods} />)).text.replace(/\s+/g, ' ');
    expect(plain).toContain('Coulomb counting (phone) · Rough 65%');
    expect(JSON.stringify((await render(<MethodComparison plain title="State of charge" methods={methods} />)).tree.toJSON())).not.toContain('≈');
    expect(plain).not.toContain('≈');
    expect(plain).not.toContain('64.0%');
  });

  it('control: a row without a qualifier keeps its one-decimal value and no tier word', async () => {
    const { MethodComparison } = require('../src/ui/MethodComparison');
    const methods = [
      { id: 'a', label: 'Primary', basis: 'b', caveat: 'c', value: 96, unit: '%', primary: true },
      { id: 'b', label: 'Board dV/dI', basis: 'b', caveat: 'c', value: 64, unit: '%' },
    ];
    const flat = (await render(<MethodComparison title="T" methods={methods} />)).text.replace(/\s+/g, ' ');
    expect(flat).toContain('Board dV/dI 64.0%');
    expect(flat).not.toMatch(/Board dV\/dI · /);
  });
});

test('vehicle survives missing -> loaded -> missing fleet without changing hook order', async () => {
  setParams({ id: FIX.vehicleId });
  const fleet = fixtureStore.getState().fleet;
  fixtureStore.setState({ fleet: [] });
  const C = require('../src/app/vehicle/[id]').default;
  const { tree } = await render(<C />);
  // E46 P1a (A.9 row 27): "Vehicle not found." became a sentence that says what is probably true, and the way back.
  expect(textOf(tree.toJSON())).toContain("This vehicle isn't on this device. It may have been archived.");
  await act(async () => { fixtureStore.setState({ fleet }); });
  await settle();
  expect(textOf(tree.toJSON())).toContain('Manage this vehicle');
  await act(async () => { fixtureStore.setState({ fleet: [] }); });
  expect(textOf(tree.toJSON())).toContain("This vehicle isn't on this device. It may have been archived.");
});

/*
 * My Vehicles (Chris, 2026-11-04): "congested... if charge is 95%, don't you think it should be green?" and "Updated 6
 * days ago" on a car another phone on the account was feeding. Two numbers and when they are from; the rest on a tap.
 */
describe('the fleet card', () => {
  const NOW = () => Math.floor(Date.now() / 1000);
  const card = async (over: any) => {
    const base = fixtureStore.getState().fleet[0];
    fixtureStore.setState({ fleet: [{ ...base, ...over }] });
    const F = require('../src/app/(tabs)/index').default;
    return render(<F />, { collapsed: true });
  };
  const flat = (t: string) => t.replace(/\s+/g, ' ');

  it('says when the newest data is from, not when this phone last synced', async () => {
    const nowS = NOW();
    // RE-SCOPED (E46 QA-D): the fixture holds a live link whose frame was received now, and a live frame is a reading on
    // My Vehicles too ("Updated just now", e46QaFixesD.test.tsx). This case is about data ANOTHER phone took, so it runs
    // with no link here; its assertions are unchanged.
    fixtureStore.setState({ activeDeviceId: null, connection: { phase: 'idle' } as any });
    const { text } = await card({
      syncHealth: { okAt: nowS - 6 * 86400, failedAt: null },
      lastSample: { epoch_s: nowS - 32 * 60, volts: 12.49, amps: -8.9, temp_c: 37, soc: 0.947 },
    });
    // RE-PINNED (E46 A.8.1, B.4): "Updated" uses the one relative format, fmtAgo ("32 min ago"; it read "32m ago").
    expect(flat(text)).toContain('Updated 32 min ago');
    expect(flat(text)).not.toContain('6d ago');
    expect(flat(text)).not.toContain('6 days ago');
  });

  it('collapsed: both figures named in full, no tier, range or reason; Details has them all', async () => {
    const nowS = NOW();
    const { text, tree } = await card({
      tempValid: true,
      lastSample: { epoch_s: nowS - 300, volts: 12.61, amps: -0.097, temp_c: 21, soc: null },
      chargeInputs: { stop: { stopS: nowS - 14 * 3600, asOfS: nowS - 60 }, board: null, cal: null },
    });
    const closed = flat(text);
    expect(closed).toContain('State of charge');
    expect(closed).toContain('State of health');
    expect(closed).toMatch(/State of charge \d+%/);
    expect(closed).not.toMatch(/\d+–\d+%/);
    expect(closed).not.toContain('Rough');
    expect(closed).not.toContain('CCA');
    const toggle = vehicleToggle(tree, 'fleet-card-details-toggle');
    await act(async () => { toggle.props.onPress(); });
    const open = flat(textOf(tree.toJSON()));
    expect(open).toMatch(/\d+–\d+% · Rough/);
    expect(open).toContain('Battery');
  });

  it('colours the charge by its level, and opening Details does not navigate', async () => {
    const nowS = NOW();
    const { tree } = await card({
      tempValid: true,
      lastSample: { epoch_s: nowS - 300, volts: 12.61, amps: -0.097, temp_c: 21, soc: null },
      chargeInputs: { stop: { stopS: nowS - 14 * 3600, asOfS: nowS - 60 }, board: null, cal: null },
    });
    const { lightTheme, chargeColor, textOn } = require('../src/ui/theme');
    const num = tree.root.findAll((n) => (n.type as unknown as string) === 'Text' && /^\d+%$/.test(String(n.props.children)))[0];
    const pct = Number(/\d+/.exec(String(num.props.children))![0]);
    const styles = [num.props.style].flat(5).filter(Boolean);
    // RE-PINNED (E46 A.4.2, A.8.1): the colour is still CHOSEN by chargeColor; the number is its text shade (textOn).
    expect(styles.some((x: any) => x.color === textOn(lightTheme, chargeColor(lightTheme, pct / 100)))).toBe(true);
  });

  // The review of this card, 2026-11-04: a closed view must not say less than the truth about a figure it is showing.
  it('a withheld charge says withheld, not "no reading yet"', async () => {
    const nowS = NOW();
    const { text } = await card({
      tempValid: false,
      lastSample: { epoch_s: nowS - 300, volts: 12.61, amps: -0.097, temp_c: 21, soc: null },
      chargeInputs: { stop: null, board: null, cal: null },
    });
    // RE-PINNED (E46 A.9 row 12a): "withheld" reads "No number yet" at Glance ("Withheld" stays in the details).
    expect(flat(text)).toContain('State of charge — No number yet');
    expect(flat(text)).not.toContain('no reading yet');
    expect(flat(text)).not.toContain('No reading yet');
  });

  it('a board reading ~0 V says no battery connected, not "no reading yet"', async () => {
    const nowS = NOW();
    const { text } = await card({
      tempValid: true,
      lastSample: { epoch_s: nowS - 300, volts: 0.003, amps: 0, temp_c: 21, soc: null },
      chargeInputs: { stop: null, board: null, cal: null },
    });
    // RE-PINNED (E46 A.9 row 12a): "No battery connected".
    expect(flat(text)).toContain('No battery connected');
    expect(flat(text)).not.toContain('no reading yet');
    expect(flat(text)).not.toContain('No reading yet');
  });

  it('nothing measured at all does say "no reading yet"', async () => {
    const { text } = await card({ lastSample: null, lastRest: null, socState: null, chargeInputs: { stop: null, board: null, cal: null } });
    // RE-PINNED (E46 A.9 row 12a): "No reading yet".
    expect(flat(text)).toContain('No reading yet');
  });

  // E24 (Chris, 2026-11-05: "just color by the number anyways"): this used to stay muted. The age stays beside it.
  it('a rest of any age keeps its age beside it and is coloured by its number', async () => {
    const nowS = NOW();
    const { text, tree } = await card({
      tempValid: true,
      lastSample: { epoch_s: nowS - 60, volts: 14.1, amps: 8, temp_c: 40, soc: null },
      lastRest: { epochS: nowS - 23 * 86400, volts: 12.78, tempC: 21, tempValid: true, restedS: 12 * 3600, drivenSince: true, excluded: null },
      chargeInputs: { stop: null, board: null, cal: null },
    });
    // E35 (Chris, 2026-11-11: "5 days ago, 20 hours ago"): 23 days reads in weeks (chargeAgoText); it read "23 d ago".
    expect(flat(text)).toMatch(/last rest, 3 weeks ago/);
    const { lightTheme } = require('../src/ui/theme');
    const num = tree.root.findAll((n) => (n.type as unknown as string) === 'Text' && /^\d+%$/.test(String(n.props.children)))[0];
    expect(num).toBeDefined();
    const styles = [num.props.style].flat(5).filter(Boolean);
    // 12.78 V rested reads full, so the number is green, and the age line is still there to say it is a rest.
    // RE-PINNED (E46 A.4.2, A.8.1): green as TEXT is goodText (textOn of the good fill), not the fill itself.
    expect(styles.some((x: any) => x.color === lightTheme.goodText)).toBe(true);
    expect(styles.some((x: any) => x.color === lightTheme.textDim)).toBe(false);
  });

  // Chris, 2026-11-05: "it's obviously rough, just say 95 %". The number loses its sign; its tier and range stay in Details.
  it('prints no approximate sign anywhere, closed or open, and the tier and range are still in Details', async () => {
    const nowS = NOW();
    const { text, tree } = await card({
      tempValid: true,
      lastSample: { epoch_s: nowS - 300, volts: 12.61, amps: -0.097, temp_c: 21, soc: null },
      chargeInputs: { stop: { stopS: nowS - 14 * 3600, asOfS: nowS - 60 }, board: null, cal: null },
    });
    expect(flat(text)).toMatch(/State of charge \d+%/);
    expect(flat(text)).not.toContain('≈');
    const toggle = vehicleToggle(tree, 'fleet-card-details-toggle');
    await act(async () => { toggle.props.onPress(); });
    const open = flat(textOf(tree.toJSON()));
    expect(open).not.toContain('≈');
    expect(open).toMatch(/\d+–\d+% · Rough/);
  });

  // Chris, 2026-11-04: a restored vehicle whose board has moved on still shows what it recorded.
  it('a board that has moved on: when the data stops, and why no charge', async () => {
    const { text } = await card({
      device: null, lastSample: null, socState: null, lastRest: null, chargeInputs: { stop: null, board: null, cal: null },
      movedBoard: { deviceId: '441d644f733a', movedToName: 'LukesmobileN16', lastCrankS: 1792967460 },
    });
    expect(flat(text)).toMatch(/Last data Oct \d+/);
    // RE-PINNED (E46 A.9 row 12a): "Monitor moved to another vehicle".
    expect(flat(text)).toContain('Monitor moved to another vehicle');
    expect(flat(text)).not.toContain('No reading yet');
    expect(flat(text)).not.toContain('never connected');
    expect(flat(text)).not.toContain('no reading yet');
  });

  it('a verdict of Unknown prints no pill; the number stands on its own', async () => {
    const { text } = await card({ soh: null, sohProvisional: null });
    expect(flat(text)).not.toContain('Unknown');
    // RE-PINNED (E46 A.9 row 8): "no starts recorded" reads "No engine starts recorded yet".
    expect(flat(text)).toContain('No engine starts recorded yet');
  });
});

/**
 * Luke-feedback audit #26: a failed sync used to be visible only in the
 * zero-cranks empty state, and the fleet card's "Updated" came from
 * last_seen_at, which connect writes before any download.
 */
test('a failed last sync is said on the fleet card and the vehicle screen; a good one says nothing', async () => {
  const nowS = Math.floor(Date.now() / 1000);
  const withHealth = (syncHealth: any) => fixtureStore.setState({
    fleet: fixtureStore.getState().fleet.map((f: any) => ({ ...f, syncHealth })),
  });
  withHealth({ okAt: nowS - 2 * 86400, failedAt: nowS - 300 });
  // RE-SCOPED (E46 QA-D): no link, so "Updated" is the last good sync's; with the fixture's live frame it would read
  // "Updated just now" (a live frame is a reading). e46QaFixesD.test.tsx shows the failure is still said while live.
  fixtureStore.setState({ activeDeviceId: null, connection: { phase: 'idle' } as any });
  const F = require('../src/app/(tabs)/index').default;
  const home = (await render(<F />)).text.replace(/\s+/g, ' ');
  // RE-PINNED (E46 A.8.1, B.4): fmtAgo, the one relative format ("2 days ago"; it read "2d ago").
  expect(home).toContain('Updated 2 days ago');
  expect(home).toContain('Last sync failed 5m ago');
  setParams({ id: FIX.vehicleId });
  const V = require('../src/app/vehicle/[id]').default;
  const v = (await render(<V />)).text.replace(/\s+/g, ' ');
  expect(v).toContain('Last sync failed 5m ago - data shown is from the last good sync, 2d ago.');

  withHealth({ okAt: nowS - 60, failedAt: nowS - 300 });
  const home2 = (await render(<F />)).text;
  expect(home2).not.toContain('Last sync failed');
  const v2 = (await render(<V />)).text;
  expect(v2).not.toContain('Last sync failed');
});

/**
 * Chris, 2026-10-20: state of charge and state of health over time
 * (src/domain/history.ts). Writes cranks and samples, so it sits just before
 * the estimator-row block that has to stay last.
 */
describe('charge and health over time on the vehicle screen', () => {
  it('draws both histories with their captions once there is enough of each', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    // Three more measurement-grade cranks on the fixture battery (it has two
    // with a temperature): five usable, so the health line has three points.
    const base = { uptimeMs: 1, vRest: 12.62, vMin: 9.9, iPeak: -560, iAtVmin: -560, durationMs: 900, rInt: 0.0049, ccaEst: 600,
      tempC: 18, sampleCount: 3500, flags: 0, bucketMs: 0.256, prePoints: 40, vMax: 14.1, iMax: 0, tVminMs: 0, tIpeakMs: 0,
      tRecoverMs: null, tCatchMs: 300 };
    await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, [101, 102, 103].map((seq, i) => ({
      ...base, seq, epochS: nowS - (3 - i) * 86400, vMin: 9.9 - i * 0.05,
    })) as any);
    // Six hours of the board's coulomb count.
    const rows: { epochS: number; volts: number; amps: number; tempC: number | null; soc: number | null }[] = [];
    for (let s = 0; s <= 6 * 3600; s += 600) rows.push({ epochS: nowS - 8 * 3600 + s, volts: 12.6, amps: -0.05, tempC: 20, soc: 0.9 - s / 3600 * 0.002 });
    await DB.insertSamples(FIX.deviceId, rows as any);
    // B4.1 x B4.2 integration: the screen now marks the history's cranks exactly as fleetHealth marks the
    // headline's (markCrankContext with the firmware timeline and every crank record). On this fixture the real
    // marks refuse every point, as the headline would: no firmware observation before the cranks (an ambiguity
    // window, no band - B3.3) and no log before them (rest class 'unknown', so 0 of the 3 rested starts the
    // headline needs). The test below pins that refusal. Here the marks stand in for a board whose history is
    // known - capture rev 1 (the fixture's 0.25.0) and a logged 8 h rest before each start - so the chart and its
    // captions can be checked.
    const th = require('../src/lib/tempHealth');
    const mk = jest.spyOn(th, 'markCrankContext').mockImplementation(async (_d: any, cs: any) =>
      cs.map((c: any) => ({ ...c, dqKinds: [], restClass: 'rested', captureRev: 1 })));
    try {
      setParams({ id: FIX.vehicleId });
      const V = require('../src/app/vehicle/[id]').default;
      const { text: shown, tree } = await render(<V />);
      const flat = shown.replace(/\s+/g, ' ');
      // E46 P1a (A.9 rows 5-7): each chart is a ChartFrame titled "State of charge, %" / "State of health, %", and the
      // legend says "measured directly" / "estimated"; the tier mapping is the first line of the charge chart's About.
      expect(flat).toContain('State of charge, % How full the battery has been.');
      expect(tree.root.findAll((n) => n.props?.testID === 'vehicle-soc-chart').length).toBeGreaterThan(0);
      expect(flat).toContain("The line is the monitor's own coulomb count");
      expect(flat).toContain('never been zeroed');
      expect(flat).toContain('State of health, % Measured at engine starts that could be measured cleanly.');
      expect(tree.root.findAll((n) => n.props?.testID === 'vehicle-soh-chart').length).toBeGreaterThan(0);
      expect(flat).toMatch(/Health as the headline stood after each usable crank: \d+ points/);
      // B4.2 hand-off: the legend names the dots by tier (OCV-1), not by rest length.
      expect(flat).toContain('Resting reading, measured directly');
      expect(flat).toContain('Resting reading, estimated');
      expect(flat).toContain('Measured directly means the Confirmed or Good tier; estimated means Estimated or Rough.');
      expect(flat).not.toContain('resting 12 h+');
    } finally {
      mk.mockRestore();
    }
  });

  it('B4.1 x B4.2 integration: under the real marks (capture unplaced, rest not determined) the headline refuses, so no health point is drawn', async () => {
    // The rows the test above seeded are still in the database. The real timeline: devices.firmware observed
    // only now, so every older crank sits in an ambiguity window and the headline would refuse it (B3.3).
    setParams({ id: FIX.vehicleId });
    const V = require('../src/app/vehicle/[id]').default;
    const { text, tree } = await render(<V />);
    const flat = text.replace(/\s+/g, ' ');
    // E46 P1a (A.9 rows 5-6, spec A.6): the health chart's frame and title stay, with its empty text instead of a plot.
    expect(flat).toContain('State of charge, %');
    expect(tree.root.findAll((n) => n.props?.testID === 'vehicle-soc-chart').length).toBeGreaterThan(0);
    expect(flat).not.toContain('State of health over time');
    expect(tree.root.findAll((n) => n.props?.testID === 'vehicle-soh-chart')).toHaveLength(0);
    expect(flat).toMatch(/No health history yet\. The chart needs two health readings; there (is|are) \d+ so far\./);
    expect(flat).not.toMatch(/Health as the headline stood after each usable crank/);
  });

  it('B4.1 review round 3: the history caption takes the same zero flag as the live and parked cards - Config "unzeroed" over a stale devices.zeroed = 1', async () => {
    // The rows the test above seeded are still in the database: the coulomb-count line is drawn.
    patchFixtureDevice({ zeroed: 1 });
    const base = (fixtureStore.getState().fleet as VehicleSummary[])[0];
    fixtureStore.setState({ fleet: [{ ...base, chargeInputs: { ...(base.chargeInputs ?? {}), cal: { deviceId: FIX.deviceId, zeroed: false } } as any }] });
    setParams({ id: FIX.vehicleId });
    const V = require('../src/app/vehicle/[id]').default;
    const captionOf = async () => {
      const { tree } = await render(<V />);
      return tree.root.findAll((n) => typeof n.props?.children === 'string'
        && n.props.children.startsWith("The line is the monitor's own coulomb count"))[0];
    };
    const caption = await captionOf();
    expect(caption).toBeDefined();
    // devices.zeroed alone said "zeroed", so the history took the board as zeroed. The newest calibration says it
    // never was zeroed: the caption says so.
    // RE-PINNED (B4.1 x B4.2 integration): this asserted 'The shaded band is how far a 200 mA current offset', a
    // sentence B4.2 deleted with the fixed 200 mA band (SOC-6: the band is bands.counterTerms from the count's last
    // re-anchor now, and a zeroed board is banded too, so "no band when zeroed" no longer exists to catch). The
    // zero flag still decides which current caveat the caption carries; the control below shows the assertion
    // discriminates.
    expect(caption.props.children).toContain('current channel has never been zeroed');
    expect(caption.props.children).not.toMatch(/Zeroed at \d+ °C/);
    // Control: a calibration that says zeroed (the snapshots and the charge inputs agree) gives the zeroed drift
    // caveat and no unzeroed one.
    const nowS = Math.floor(Date.now() / 1000);
    const snap = {
      device_id: FIX.deviceId, read_at: nowS - 40 * 86400, calibrated_at: null, volts_calibrated: 0, zeroed: 1, zero_temp_c: 22,
      shunt_micro_ohm: 100, v_gain_ppm: null, v_offset_uv: null, zero_counts: null, crc_proven: null, crc_enforced: null, crc_bad: null, reinits: null,
    };
    const cs = jest.spyOn(DB, 'listDeviceCalibration').mockResolvedValue([snap] as any);
    try {
      fixtureStore.setState({ fleet: [{ ...base, chargeInputs: { ...(base.chargeInputs ?? {}), cal: { deviceId: FIX.deviceId, zeroed: true, zeroTempC: 22, zeroedAtS: snap.read_at } } as any }] });
      const zeroed = await captionOf();
      expect(zeroed).toBeDefined();
      expect(zeroed.props.children).toMatch(/Zeroed at 22 °C/);
      expect(zeroed.props.children).not.toContain('current channel has never been zeroed');
    } finally {
      cs.mockRestore();
      fixtureStore.setState({ fleet: [{ ...base, chargeInputs: { ...(base.chargeInputs ?? {}), cal: { deviceId: FIX.deviceId, zeroed: false } } as any }] });
    }
  });
});

/**
 * Firmware 0.31.0's sharp internal-resistance rise (RawState byte 2 bit 3,
 * RawFlag.RIN_JUMP). LAST because it writes estimator rows, and the newest
 * row wins latestEstimatorState for every vehicle-screen test after it.
 */
describe('firmware 0.31.0 - sharp internal-resistance rise', () => {
  let readAt = Math.floor(Date.now() / 1000) + 100_000;
  const withFlags = async (flags: number) => {
    readAt += 10;
    await DB.recordEstimatorState(FIX.deviceId, fakeRawState({ flags }), readAt);
  };

  it('the vehicle screen shows a card beside the health figure when the board latches it', async () => {
    await withFlags(0x0b);   // ESTIMATORS_RAN | PARK_REST_IS_NET | RIN_JUMP
    setParams({ id: FIX.vehicleId });
    const V = require('../src/app/vehicle/[id]').default;
    const flat = (await render(<V />)).text.replace(/\s+/g, ' ');
    expect(flat).toContain('Sharp internal-resistance rise');
    expect(flat).toContain('more than 20% above this battery\'s own baseline');
  });

  /*
   * Chris, 2026-11-04: the two gauges are the default view; the rest is opt-in and none of it is lost. A warning
   * is not an explanation: the sharp-rise and stuck-sensor cards stay on the default view.
   */
  const press = async (tree: ReactTestRenderer, id: string) => {
    const toggle = vehicleToggle(tree, id);
    await act(async () => { toggle.props.onPress(); });
    await settle();
    return textOf(tree.toJSON()).replace(/\s+/g, ' ');
  };
  const DEFINITION = 'is how full the battery is right now';

  it('by default: both gauges and every section closed, no definition box, jump check or methods panels', async () => {
    await withFlags(0x03);
    patchFixtureDevice({ firmware: '0.31.0' });
    setParams({ id: FIX.vehicleId });
    const V = require('../src/app/vehicle/[id]').default;
    const { tree, text } = await render(<V />, { collapsed: true });
    const flat = text.replace(/\s+/g, ' ');
    expect(flat).toContain('State of charge');
    expect(flat).toContain('State of health');
    expect(tree.root.findAll((n) => n.props?.testID === 'gauge-charge' && n.props?.value !== undefined).length).toBeGreaterThan(0);
    expect(tree.root.findAll((n) => n.props?.testID === 'gauge-health' && n.props?.value !== undefined).length).toBeGreaterThan(0);
    // E46 P1a (A.9 row 23): the gauge card's "Details" is "How sure is this?" (same testID).
    expect(flat).toContain('How sure is this?');
    // Chris, 2026-11-05 ("easy to read for customers ... but also allow for detail that is for us testers"): Resting
    // voltage, Health evidence and How this is calculated moved into one closed Technical details group, deliberately.
    for (const row of ['Last start', 'Technical details', 'Battery and monitor', 'Manage this vehicle']) expect(flat).toContain(row);
    // E52 (OPEN_WORK.md, Chris 2026-12-05): no Parked current row - the parked current cannot be measured.
    expect(flat).not.toContain('Parked current');
    // E32 (Chris, 2026-11-10): the drop-downs, then Battery and monitor in full with no toggle, then Manage this vehicle
    // as the last drop-down.
    expect(flat.indexOf('Technical details')).toBeLessThan(flat.indexOf('Battery and monitor'));
    expect(flat.indexOf('Battery and monitor')).toBeLessThan(flat.indexOf('Manage this vehicle'));
    const rowTitled = (title: string) => tree.root.findAll((n) => n.props?.title === title && typeof n.props?.testID === 'string' && typeof n.props?.onToggle === 'function');
    for (const row of ['Resting voltage', 'Health evidence', 'How this is calculated']) expect(rowTitled(row)).toHaveLength(0);
    expect(flat).not.toContain('Health evidence');
    expect(flat).not.toContain('How this is calculated');
    // The customer's view stays on the default screen: the history card and the plain line under the charge gauge.
    expect(flat).toContain('Charge and health over time');
    expect(tree.root.findAll((n) => n.props?.testID === 'vehicle-history-card').length).toBeGreaterThan(0);
    expect(tree.root.findAll((n) => n.props?.testID === 'vehicle-soc-history').length).toBeGreaterThan(0);
    expect(tree.root.findAll((n) => n.props?.testID === 'vehicle-soh-history').length).toBeGreaterThan(0);
    expect(flat).not.toContain('Archive this vehicle');
    // ⚠️ CHANGED ON PURPOSE (E32, Chris 2026-11-10): "the battery and monitor part not as a drop down and there all
    // the time". This was `not.toContain` while Battery and monitor was a closed row; it is now open by default.
    expect(flat).toContain('Rated cold cranking amps');
    expect(flat).not.toContain(DEFINITION);
    expect(flat).not.toContain('Resistance-jump check');
    expect(tree.root.findAll((n) => n.props?.title === 'State of charge' && Array.isArray(n.props?.methods))).toHaveLength(0);
    // Opening only Technical details shows the three rows it holds, each still closed.
    const technical = await press(tree, 'vehicle-technical-toggle');
    for (const row of ['Resting voltage', 'Health evidence', 'How this is calculated']) {
      expect(technical).toContain(row);
      expect(rowTitled(row)).toHaveLength(1);
    }
    expect(tree.root.findAll((n) => n.props?.title === 'State of charge' && Array.isArray(n.props?.methods))).toHaveLength(0);
  });

  it('Details opens the explanations and the definition box, Why this status the jump check (E54), and it closes again', async () => {
    await withFlags(0x03);
    patchFixtureDevice({ firmware: '0.31.0' });
    setParams({ id: FIX.vehicleId });
    const V = require('../src/app/vehicle/[id]').default;
    const { tree } = await render(<V />, { collapsed: true });
    const open = await press(tree, 'vehicle-gauge-details-toggle');
    expect(open).toContain(DEFINITION);
    // E54 (Luke, 2026-12-08: "cut back on the text"): the jump check and Why this status are one tap further.
    expect(open).not.toContain('Resistance-jump check');
    expect(await press(tree, 'vehicle-status-why-toggle')).toContain('Resistance-jump check');
    const closed = await press(tree, 'vehicle-gauge-details-toggle');
    expect(closed).not.toContain(DEFINITION);
    expect(closed).not.toContain('Resistance-jump check');
  });

  // Temperature normalisation and Open-circuit voltage need a measurable crank or a rest curve; uiFixesB54 and
  // the resting-voltage tests above pin those through this same toggle.
  it('How this is calculated opens the methods panels', async () => {
    setParams({ id: FIX.vehicleId });
    const V = require('../src/app/vehicle/[id]').default;
    const { tree } = await render(<V />, { collapsed: true });
    // Inside Technical details since Chris's 2026-11-05 redesign: open the group, then the row.
    await press(tree, 'vehicle-technical-toggle');
    await press(tree, 'vehicle-how-calculated-toggle');
    for (const title of ['State of charge', 'State of health', 'End of life']) {
      expect(tree.root.findAll((n) => n.props?.title === title && Array.isArray(n.props?.methods)).length).toBeGreaterThan(0);
    }
  });

  it('a section row names its one line closed, opens to its body, and closes again', async () => {
    setParams({ id: FIX.vehicleId });
    const V = require('../src/app/vehicle/[id]').default;
    const { tree, text } = await render(<V />, { collapsed: true });
    // E32 (Chris, 2026-11-10): Battery and monitor is no longer a row. It is open from the start with no toggle, so
    // the open-and-close check that used it moves to Manage this vehicle, the drop-down at the bottom.
    expect(text).toContain('Rated cold cranking amps');
    expect(vehicleToggle(tree, 'vehicle-battery-toggle')).toBeUndefined();
    expect(text).not.toContain('Archive this vehicle');
    expect(await press(tree, 'vehicle-manage-toggle')).toContain('Archive this vehicle');
    expect(await press(tree, 'vehicle-manage-toggle')).not.toContain('Archive this vehicle');
    // Opening and closing Manage leaves Battery and monitor shown.
    expect(textOf(tree.toJSON())).toContain('Rated cold cranking amps');
  });

  // E32: the closed Battery and monitor row said "Monitor update available" with or without a battery set up. The row is
  // gone, so the card has to say it in both cases, or a vehicle with no battery configured stops hearing about updates.
  it('Battery and monitor says an update is waiting, with a battery set up and without one', async () => {
    const FU = require('../src/lib/firmwareUpdate');
    const latest = { version: '0.99.0', version_code: 9900, bin_path: 'x.bin', size_bytes: 1, sha256: 'x', crc32: 1, notes: null, published_at: null };
    const spy = jest.spyOn(FU, 'checkForUpdate').mockResolvedValue({ state: 'available', installed: '0.31.0', latest });
    try {
      patchFixtureDevice({ firmware: '0.31.0' });
      setParams({ id: FIX.vehicleId });
      const V = require('../src/app/vehicle/[id]').default;
      const withBattery = (await render(<V />, { collapsed: true })).text.replace(/\s+/g, ' ');
      expect(withBattery).toContain('Rated cold cranking amps');
      expect(withBattery.match(/v ?0\.99\.0 is available/g)).toHaveLength(1);
      const s = fixtureStore.getState();
      await act(async () => { fixtureStore.setState({ fleet: s.fleet.map((f: any) => ({ ...f, battery: null })) }); });
      const noBattery = (await render(<V />, { collapsed: true })).text.replace(/\s+/g, ' ');
      expect(noBattery).toContain('No battery configured for this vehicle.');
      expect(noBattery).not.toContain('Rated cold cranking amps');
      expect(noBattery.match(/v ?0\.99\.0 is available/g)).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('a sharp rise and a stuck sensor are warnings: both stay on the default view', async () => {
    await withFlags(0x1b);   // ESTIMATORS_RAN | PARK_REST_IS_NET | RIN_JUMP | TEMP_STUCK
    setParams({ id: FIX.vehicleId });
    const V = require('../src/app/vehicle/[id]').default;
    const flat = (await render(<V />, { collapsed: true })).text.replace(/\s+/g, ' ');
    expect(flat).toContain('Sharp internal-resistance rise');
    expect(flat).toContain('Temperature sensor stuck');
  });

  it('firmware 0.33.0: the board\'s stuck-temperature bit shows the fault card', async () => {
    await withFlags(0x13);   // ESTIMATORS_RAN | PARK_REST_IS_NET | TEMP_STUCK
    setParams({ id: FIX.vehicleId });
    const V = require('../src/app/vehicle/[id]').default;
    const flat = (await render(<V />)).text.replace(/\s+/g, ' ');
    expect(flat).toContain('Temperature sensor stuck');
    expect(flat).toContain('power-cycle the sensor');
  });

  it('control: the same board with the bit clear shows no card', async () => {
    await withFlags(0x03);
    setParams({ id: FIX.vehicleId });
    const V = require('../src/app/vehicle/[id]').default;
    const plain = (await render(<V />)).text;
    expect(plain).not.toContain('Sharp internal-resistance rise');
    expect(plain).not.toContain('Temperature sensor stuck');
  });

  /*
   * B4.1 (SOH-3 Phase A): "No sharp rise reported" only when the board's own health gate ran (TFlag.SOH_VALID
   * on the live frame); otherwise "Not evaluated", and with no live frame, not evaluated on this screen.
   */
  it('B4.1: 0.31+ with the bit clear and SOH_VALID on the live frame says "No sharp rise reported"', async () => {
    await withFlags(0x03);
    patchFixtureDevice({ firmware: '0.31.0' });
    fixtureStore.setState({ telemetry: fixtureTelemetry({ flags: TFlag.AT_REST | TFlag.SOH_VALID }) });
    setParams({ id: FIX.vehicleId });
    const V = require('../src/app/vehicle/[id]').default;
    const flat = (await render(<V />)).text.replace(/\s+/g, ' ');
    expect(flat).toContain('Resistance-jump check');
    expect(flat).toContain('No sharp rise reported');
    expect(flat).not.toContain('Sharp internal-resistance rise');
  });

  it('B4.1: SOH_VALID clear on the live frame: "Not evaluated", never "No sharp rise"', async () => {
    await withFlags(0x03);
    patchFixtureDevice({ firmware: '0.33.0' });
    fixtureStore.setState({ telemetry: fixtureTelemetry({ flags: TFlag.AT_REST }) });
    setParams({ id: FIX.vehicleId });
    const V = require('../src/app/vehicle/[id]').default;
    const flat = (await render(<V />)).text.replace(/\s+/g, ' ');
    expect(flat).toContain("Not evaluated: the board's own health gate has not admitted a start since it restarted");
    expect(flat).not.toContain('No sharp rise reported');
  });

  it('B4.1: not connected: not evaluated on this screen', async () => {
    await withFlags(0x03);
    patchFixtureDevice({ firmware: '0.31.0' });
    fixtureStore.setState({ activeDeviceId: null, connection: { phase: 'idle' } as any });
    setParams({ id: FIX.vehicleId });
    const V = require('../src/app/vehicle/[id]').default;
    const flat = (await render(<V />)).text.replace(/\s+/g, ' ');
    // RE-PINNED by E58: the not-connected line is now one plain sentence, under the row's own "Not evaluated".
    expect(flat).toContain('Resistance-jump check Not evaluated A clear result is read only while the monitor is connected.');
    expect(flat).not.toContain('Not evaluated on this screen');
    expect(flat).not.toContain('No sharp rise reported');
  });

  it('Diagnostics reports it, and does not call a clear bit "no rise" on older firmware', async () => {
    const D = require('../src/app/diagnostics').default;
    const old = fixtureTransport({ firmware: '0.30.0' });
    old.rawState = { ...old.rawState!, flags: 0x03, rinJump: false } as any;
    fixtureStore.setState({ transport: old } as any);
    const before = (await render(<D />)).text.replace(/\s+/g, ' ');
    expect(before).toContain('jump check not reported (firmware before 0.31.0)');

    const ok = fixtureTransport({ firmware: '0.31.0' });
    ok.rawState = { ...ok.rawState!, flags: 0x03, rinJump: false } as any;
    // B4.3 (SOH-3 Phase A): a clear bit is "no rise" only once the board's
    // health gate has passed (TFlag.SOH_VALID); without it the line reads "not
    // evaluated" (pinned in screensDiag.smoke.test.tsx).
    const tel = fixtureStore.getState().telemetry;
    fixtureStore.setState({ transport: ok, telemetry: { ...tel, flags: tel.flags | TFlag.SOH_VALID } } as any);
    expect((await render(<D />)).text).toContain('No sharp rise reported');

    const t = fixtureTransport({ firmware: '0.31.0' });
    t.rawState = { ...t.rawState!, flags: 0x0b, rinJump: true } as any;
    fixtureStore.setState({ transport: t } as any);
    const flat = (await render(<D />)).text.replace(/\s+/g, ' ');
    expect(flat).toContain('Sharp rise at the last qualifying start');
  });

  /*
   * B4.1 review round 4: the SAMPLES_LOST run is walked over every crank on the battery, not the newest 40.
   * On 733a the run is 82 starts long (from #14); the newest 40 named #56. Here 45 newer starts all carry
   * SAMPLES_LOST over older ones that do not: the card names the first of the 45, never the 6th (the oldest
   * of the newest 40). LAST in the file: it writes cranks newer than every other test's.
   */
  it('B4.1 review round 4: a SAMPLES_LOST run longer than 40 starts is dated from where it began', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const base = { uptimeMs: 1, vRest: 12.62, vMin: 9.9, iPeak: -560, iAtVmin: -560, durationMs: 900, rInt: 0.0049, ccaEst: 600,
      tempC: 18, sampleCount: 3500, bucketMs: 0.256, prePoints: 40, vMax: 14.1, iMax: 0, tVminMs: 0, tIpeakMs: 0,
      tRecoverMs: null, tCatchMs: 300 };
    await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, Array.from({ length: 45 }, (_, i) => ({
      ...base, seq: 3001 + i, epochS: nowS + 50_000 + i * 60, flags: CFlag.SAMPLES_LOST,
    })) as any);
    await withFlags(0x03);
    patchFixtureDevice({ firmware: '0.33.0' });
    fixtureStore.setState({ telemetry: fixtureTelemetry({ flags: TFlag.AT_REST }) });
    setParams({ id: FIX.vehicleId });
    const V = require('../src/app/vehicle/[id]').default;
    const flat = (await render(<V />)).text.replace(/\s+/g, ' ');
    expect(flat).toContain("Not evaluated: the board's own health gate has not admitted a start since it restarted (every start since #3001 carries SAMPLES_LOST).");
    expect(flat).not.toContain('since #3006');
    expect(flat).not.toContain('No sharp rise reported');
  });
});
