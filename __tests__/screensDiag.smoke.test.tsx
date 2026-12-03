/**
 * B4.3 UI-DIAG: Diagnostics and commissioning, actually rendered.
 *
 * Every new screen state B4.3 introduces is rendered here against the shared
 * fixture (test-utils/storeFixture.ts: a 625 CCA flooded battery on a board
 * running 0.25.0, never zeroed, parked two hours):
 *   - no "Re-anchor charge counter to 100 %" button (D11);
 *   - "App SoC" is "—" unless the SOC-7 count is anchored (B3.2 hand-off),
 *     and is shown through phoneCountQualified: its tier and range, or "—"
 *     with the reason (B3.2 x B4.3 integration);
 *   - "Net charge since boot", at the precision the channel allows;
 *   - the calibration provenance in all three states (pre-0.34, 0.34 with
 *     nothing set, 0.34 with everything set) and the zero hold's age;
 *   - the zero refuses to start under an open TEMP_FROZEN annotation, the
 *     board's stuck flag, a frozen log, or no reading - and a refusal on an
 *     already-zeroed board no longer reads as "Re-zeroed";
 *   - "not evaluated" for the Rin-jump line without SOH_VALID (SOH-3 Phase A);
 *   - the OCV line's tier (PRE-3);
 *   - a setup change is written as an owner annotation and can be retracted;
 *   - a reference case temperature is written to temp_references;
 *   - the temperature verdict is reset on a device change and re-judged
 *     when a sync ends (B3.4 hand-off);
 *   - commissioning from a group default stores 'catalog-midpoint' (SOH-9).
 *
 * A smoke test, not a substitute for opening the screens on a phone.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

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
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

import { Alert } from 'react-native';
import * as DB from '../src/db';
import { Chemistry, Command, OcvMethod, TFlag } from '../src/device/contract';
import { FIX, fixtureStore, fixtureTransport, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { fakeConfig } from '../test-utils/fakeTransport';
import { ZERO_REFUSAL_HEAD, fmtLocalDateTimeExact, parseLocalDateTime } from '../src/domain/diagnosticsView';
import { seedSocFromOcv, stepSoc } from '../src/domain/socEstimation';
import { phoneCountQualified } from '../src/domain/socCharge';
import { displayRange, displayText } from '../src/domain/qualifier';
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';

const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };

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

const mounted = new Set<ReactTestRenderer>();
async function unmountAll() {
  for (const r of [...mounted]) {
    mounted.delete(r);
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { r.unmount(); });
  }
}

async function render(el: React.ReactElement): Promise<{ tree: ReactTestRenderer; text: () => string }> {
  await unmountAll();
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(el); });
  const r = tree as ReactTestRenderer | null;
  if (r) mounted.add(r);
  await settle();
  // E46 (spec A.8.12, C.8): the research forms sit under Diagnostics' closed "Research tools" row
  // (diagnostics-research-toggle, which IS_TOGGLE matches), so every test reads the screen with it open. The closed
  // default is pinned in e46P6Diagnostics.test.tsx.
  if (r) { await openVehicleDisclosures(r); await settle(); }
  expect(r!.toJSON()).not.toBeNull();
  return { tree: r!, text: () => textOf(r!.toJSON()).replace(/\s+/g, ' ') };
}

/** The pressable control with this label (Button's `label` or a chip's accessibilityLabel). */
function control(tree: ReactTestRenderer, label: string) {
  const hits = tree.root.findAll((n) => (n.props?.label === label || n.props?.accessibilityLabel === label)
    && typeof n.props?.onPress === 'function');
  if (!hits.length) throw new Error(`no control labelled ${label}`);
  return hits[0];
}
async function press(tree: ReactTestRenderer, label: string) {
  const c = control(tree, label);
  await act(async () => { await c.props.onPress(); });
  await settle();
}
async function type(tree: ReactTestRenderer, testID: string, value: string) {
  const input = tree.root.findAll((n) => n.props?.testID === testID && typeof n.props?.onChangeText === 'function')[0];
  if (!input) throw new Error(`no input ${testID}`);
  await act(async () => { input.props.onChangeText(value); });
}

const frozen = {
  id: `${FIX.deviceId}:TEMP_FROZEN:1700000000`, device_id: FIX.deviceId, kind: 'TEMP_FROZEN' as const,
  from_s: 1_700_000_000, to_s: null, source: 'analysis' as const, detector: null, detector_version: 1,
  params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0,
};

const ROUTES = ['../src/app/diagnostics', '../src/app/commission', '../src/app/developer'];

beforeAll(async () => {
  for (const m of ROUTES) require(m);
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
}, 180_000);

let alertSpy: jest.SpyInstance;
beforeEach(() => {
  resetFixture(); setParams({});
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
  await unmountAll();
  jest.clearAllTimers();
  alertSpy.mockRestore();
});
afterAll(() => { jest.useRealTimers(); });

const D = () => require('../src/app/diagnostics').default;

describe('Diagnostics (B4.3)', () => {
  test('no re-anchor button (D11); net charge since boot at the channel\'s precision; App SoC "—" with no count', async () => {
    const Screen = D();
    const { tree, text } = await render(<Screen />);
    const t = text();
    expect(t).not.toContain('Re-anchor');
    expect(t).not.toContain('Anchor at 100');
    expect(tree.root.findAll((n) => typeof n.props?.label === 'string' && /100\s*%/.test(n.props.label))).toHaveLength(0);
    // Unzeroed fixture board: one decimal (fmtChargeAh), netAh -0.19.
    expect(t).toContain('Net charge since boot -0.2 Ah');
    expect(t).toContain('The app runs its own counter while connected; the board counts all the time.');
    // B5.3: the board's bare count is labelled as raw, never presented as a qualified figure.
    expect(t).toMatch(/Device SoC \(raw count\) (\d+(\.\d)?|—) %/);
    expect(t).toContain('Device SoC is the board\'s raw count, shown without a tier or range');
    // The fixture's liveSoc is a legacy state (anchored: true, no count): "—".
    expect(t).toMatch(/App SoC — %/);
    expect(t).toContain('App count anchor none');
    expect(t).toContain('quiet watched — of 12h');
  });

  test('App SoC shows the SOC-7 count only while it is anchored, and only through its qualifier', async () => {
    // B3.2 x B4.3 integration: an anchored count whose anchor has no measured
    // temperature (this partial count carries none) is withheld by B3.2's
    // phoneCountQualified, so the screen shows "—" with the reason - before
    // the integration it printed the bare 71.2 % (E4 hand-off).
    fixtureStore.setState({ liveSoc: { ...fixtureStore.getState().liveSoc, count: { soc: 0.712, anchored: true, anchorKind: 'rested12h', quietS: 1800, sinceAnchorS: 7200 } } });
    const Screen = D();
    const { text } = await render(<Screen />);
    expect(text()).toMatch(/App SoC — %/);
    expect(text()).not.toContain('71.2');
    expect(text()).toContain('App SoC withheld: the reading the count was anchored on has no measured temperature.');
    expect(text()).toContain('App count anchor 12-h rest');

    fixtureStore.setState({ liveSoc: { ...fixtureStore.getState().liveSoc, count: { soc: 0.712, anchored: false, quietS: 1800 } } });
    const again = await render(<Screen />);
    expect(again.text()).toMatch(/App SoC — %/);
    expect(again.text()).not.toContain('App SoC withheld');
  });

  test('B3.2 x B4.3: a qualified count shows its tier and range; no battery for this board withholds it', async () => {
    const FIX_NOW_S = Math.floor(Date.now() / 1000);
    // A real PhoneCount from B3.2's seed and step: a 12-hour reading at 25 °C,
    // then 30 min at -0.5 A on the fixture's 60 Ah flooded battery.
    let s = seedSocFromOcv({ epoch_s: FIX_NOW_S - 2400, volts: 12.6, temp_c: 25, rested_s: 43200 }, Chemistry.Flooded, FIX_NOW_S - 1800)!;
    for (let i = 0; i < 30; i++) {
      s = stepSoc(s, {
        volts: 12.55, amps: -0.5, tempC: 25, tempValid: true, dtSeconds: 60, chemistry: Chemistry.Flooded,
        capacityAh: 60, counterCapacityAh: 60, nowS: FIX_NOW_S - 1800 + 60 * (i + 1),
      });
    }
    const q = phoneCountQualified(s, { battery: { rated_ah: 60 }, cal: { deviceId: FIX.deviceId }, chem: Chemistry.Flooded });
    expect(q.tier).not.toBe('withheld');
    fixtureStore.setState({ liveSoc: s });
    const Screen = D();
    const t = (await render(<Screen />)).text();
    expect(t).toContain(`App SoC ${displayText(q).replace(/%$/, '')} %`);
    expect(t).toContain(`App SoC: ${q.tier[0].toUpperCase()}${q.tier.slice(1)}, ${displayRange(q)}.`);
    expect(t).toContain('App count anchor 12-h reading');

    // The fleet has no summary for the connected board (not loaded yet, or no
    // vehicle has it): no qualifier - "—" with that reason, never the bare
    // count, and never a different board's battery. Review round 3: the reason
    // says the battery has not loaded rather than "no battery rating".
    const fleet0 = fixtureStore.getState().fleet;
    fixtureStore.setState({ fleet: fleet0.map((f: any) => ({ ...f, device: { ...f.device, device_id: 'aaaaaaaaaaaa' } })) });
    const t2 = (await render(<Screen />)).text();
    expect(t2).toMatch(/App SoC — %/);
    expect(t2).toContain('App SoC withheld: no vehicle\'s battery is loaded for this board yet.');

    // This board's summary with no battery: no battery rating.
    fixtureStore.setState({ fleet: fleet0.map((f: any) => ({ ...f, battery: null })) });
    const t3 = (await render(<Screen />)).text();
    expect(t3).toMatch(/App SoC — %/);
    expect(t3).toContain('App SoC withheld: no battery rating.');

    // Review round 3: a chemistry code out of range withholds it, with that reason.
    fixtureStore.setState({ fleet: fleet0.map((f: any) => ({ ...f, battery: { ...f.battery, chemistry: 99 } })) });
    const t4 = (await render(<Screen />)).text();
    expect(t4).toMatch(/App SoC — %/);
    expect(t4).toContain('App SoC withheld: the battery chemistry is unknown.');
  });

  describe('review round 3: a zero or calibration made inside a window does not cover the whole window', () => {
    const nowS = () => Math.floor(Date.now() / 1000);
    const board34 = (calibratedAt: number) => {
      const tr = fixtureTransport({ firmware: '0.34.0' });
      tr.config = fakeConfig({ ratedCca: FIX.ratedCca, itcCountsPerC: 77, zeroed: true, zeroTempC: 25, voltsCalibrated: true, calibratedAt });
      return tr;
    };

    test('net charge since boot: a zero made during this boot gives one decimal and the before-the-zero sentence', async () => {
      // Fixture uptime 7200 s, so this boot began about 2 h ago; the zero 10 min ago.
      fixtureStore.setState({ transport: board34(nowS() - 600) });
      const Screen = D();
      const t = (await render(<Screen />)).text();
      expect(t).toContain('Net charge since boot -0.2 Ah');
      expect(t).toContain('Net charge since boot may include time before the zero: the channel is zeroed now, but the zero is not known to predate this boot');
      expect(t).not.toContain('Net charge integrates the offset left after the zero');
    });

    test('control: a zero a day before this boot is credited (two decimals, the floor sentence)', async () => {
      fixtureStore.setState({ transport: board34(nowS() - 86400) });
      const Screen = D();
      const t = (await render(<Screen />)).text();
      expect(t).toContain('Net charge since boot -0.19 Ah');
      expect(t).toContain('Net charge integrates the offset left after the zero');
      expect(t).not.toContain('Net charge since boot may include time before the zero');
    });

    test('the trip rows: the board does not report when the trip began, so a zeroed board shows one decimal and says why', async () => {
      fixtureStore.setState({ transport: board34(nowS() - 86400) });
      const Screen = D();
      const t = (await render(<Screen />)).text();
      const tr = fixtureStore.getState().transport as any;
      const chg = 4820.5 / 3600;
      tr.rawState = { ...tr.rawState, tripChgAs: 4820.5 };
      fixtureStore.setState({ transport: tr });
      const t1 = (await render(<Screen />)).text();
      expect(t1).toContain(`Charge in, this trip ${chg.toFixed(1)} Ah`);
      expect(t1).not.toContain(`Charge in, this trip ${chg.toFixed(2)} Ah`);
      expect(t1).toContain('The trip\'s charge in and out may include time before the zero');
      expect(t).toContain('Charge in, this trip 0.0 Ah');
    });

    test('PRE-3: a board calibrated now, but after its stored reading, shows the uncalibrated tier', async () => {
      const R = nowS() - 3 * 86400;
      const ocv = { lastOcvVolts: 12.70, lastOcvTempC: 25, lastOcvEpoch: R, lastOcvRestedS: 43200, ocvMethod: OcvMethod.TrueRested };
      const { boardOcvQualified, ocvTierText } = require('../src/domain/diagnosticsView') as typeof import('../src/domain/diagnosticsView');
      const uncal = ocvTierText(boardOcvQualified(ocv, { chemistry: Chemistry.Flooded }, true, false))!;
      const cal = ocvTierText(boardOcvQualified(ocv, { chemistry: Chemistry.Flooded }, true, true))!;
      expect(cal).not.toBe(uncal);
      const Screen = D();

      const after = board34(R + 3600);
      after.rawState = { ...after.rawState!, ...ocv } as any;
      fixtureStore.setState({ transport: after });
      const t = (await render(<Screen />)).text();
      expect(t).toContain(uncal);
      expect(t).not.toContain(cal);

      // Control: calibrated before the reading, the gain is credited.
      const before = board34(R - 3600);
      before.rawState = { ...before.rawState!, ...ocv } as any;
      fixtureStore.setState({ transport: before });
      const t2 = (await render(<Screen />)).text();
      expect(t2).toContain(cal);
    });
  });

  describe('calibration provenance, three states', () => {
    test('pre-0.34 (the fixture board): not reported, never "not verified"', async () => {
      const Screen = D();
      const t = (await render(<Screen />)).text();
      expect(t).toContain('Calibration provenance');
      expect(t).toContain('Current tempco (itc) not reported (firmware before 0.34)');
      expect(t).toContain('firmware before 0.34 does not say whether it was checked');
      expect(t).not.toContain('Zero forced');
      // Review round 2: pre-0.34 never stamps, so its 0 is not reported - never "never calibrated".
      expect(t).toContain('Calibrated not reported (firmware before 0.34 never stamps a calibration)');
      expect(t).not.toContain('never calibrated');
    });

    test('0.34, nothing set', async () => {
      const tr = fixtureTransport({ firmware: '0.34.0' });
      tr.config = fakeConfig({ ratedCca: FIX.ratedCca, itcCountsPerC: 0, shuntVerified: false, zeroForced: false, selfCurrentSet: false });
      fixtureStore.setState({ transport: tr });
      const Screen = D();
      const t = (await render(<Screen />)).text();
      expect(t).toContain('Current tempco (itc) off');
      expect(t).toContain('assumed - not checked against a reference meter');
      expect(t).toContain('Self-current not set (not measured, or its path around the shunt not confirmed: P7) - not subtracted');
      expect(t).toContain('Calibrated no stamp (not calibrated on 0.34');
      expect(t).not.toContain('Zero forced');
    });

    test('0.34, everything set: itc in mA/°C at the shunt, verified, forced, self measured; correcting, not holding, under an app-judged freeze', async () => {
      const tr = fixtureTransport({ firmware: '0.34.0' });
      tr.config = fakeConfig({
        ratedCca: FIX.ratedCca, itcCountsPerC: 77, zeroed: true, zeroTempC: 25, shuntVerified: true, zeroForced: true,
        selfCurrentSet: true, calibratedAt: 1_792_500_000,
      });
      fixtureStore.setState({ transport: tr });
      await DB.upsertAnnotation(frozen);
      try {
        const Screen = D();
        const t = (await render(<Screen />)).text();
        expect(t).toContain('77.0 counts/°C ≈ 77.0 × 0.143 mA/°C = 11.0 mA/°C at the reported 100 µΩ shunt');
        expect(t).toContain('verified against a reference meter');
        expect(t).toContain('Zero forced yes');
        expect(t).toContain('measured and subtracted');
        // E38 review 119-1 (the one assertion changed here, on purpose): this Config is a FORCED zero (zeroForced: true), which is
        // not a zero the app credits, so beside the net charge it says what happened instead of the zeroed board's
        // "offset left after the zero" floor. That floor, for an unforced zero, is __tests__/zeroForcedLive.test.tsx's control.
        expect(t).toContain('This monitor was zeroed with the force option');
        expect(t).not.toContain('Net charge integrates the offset left after the zero');
        // B4.3 review: the board still reports a finite 19.5 °C, so by the FIRMWARE's rule it corrects with it;
        // the app's frozen verdict is said, not passed off as a hold.
        expect(t).toContain('Zero hold not holding: the board is correcting its zero with its reading of 19.5 °C, a temperature this app judges not a measurement');
        expect(t).not.toContain('holding the last temperature-corrected zero');
      } finally {
        await DB.retractAnnotation(frozen.id);
      }
    });

    test('0.34, itc applied, the board flags its sensor stuck: holding, with no time limit (review)', async () => {
      const tr = fixtureTransport({ firmware: '0.34.0' });
      tr.config = fakeConfig({ ratedCca: FIX.ratedCca, itcCountsPerC: 77, zeroed: true, zeroTempC: 25 });
      tr.rawState = { ...tr.rawState!, tempStuck: true } as any;
      fixtureStore.setState({ transport: tr });
      const Screen = D();
      const t = (await render(<Screen />)).text();
      expect(t).toContain('Zero hold holding the last temperature-corrected zero');
      expect(t).toContain('its sensor is flagged stuck');
      expect(t).toContain('sets no time limit');
    });

    test('0.34, stuck flag, a split annotation chain: the hold is dated from the closed row, not the continuation (review round 2)', async () => {
      const tr = fixtureTransport({ firmware: '0.34.0' });
      tr.config = fakeConfig({ ratedCca: FIX.ratedCca, itcCountsPerC: 77, zeroed: true, zeroTempC: 25 });
      tr.rawState = { ...tr.rawState!, tempStuck: true } as any;
      fixtureStore.setState({ transport: tr });
      const seed = { ...frozen, id: `${FIX.deviceId}:TEMP_FROZEN:1600000000`, from_s: 1_600_000_000, to_s: 1_650_000_000 };
      const cont = { ...frozen, id: `${FIX.deviceId}:TEMP_FROZEN:1650000001`, from_s: 1_650_000_001, to_s: null };
      await DB.upsertAnnotation(seed);
      await DB.upsertAnnotation(cont);
      try {
        const Screen = D();
        const t = (await render(<Screen />)).text();
        expect(t).toContain(`(since ${new Date(1_600_000_000 * 1000).toISOString().slice(0, 16)}Z)`);
        expect(t).not.toContain(`(since ${new Date(1_650_000_001 * 1000).toISOString().slice(0, 16)}Z)`);
      } finally {
        await DB.retractAnnotation(cont.id);
        await DB.retractAnnotation(seed.id);
      }
    });

    test('0.34, itc applied, temperature valid: not holding (review control)', async () => {
      const tr = fixtureTransport({ firmware: '0.34.0' });
      tr.config = fakeConfig({ ratedCca: FIX.ratedCca, itcCountsPerC: 77, zeroed: true, zeroTempC: 25 });
      fixtureStore.setState({ transport: tr });
      const Screen = D();
      const t = (await render(<Screen />)).text();
      expect(t).toContain('Zero hold not holding: the board temperature is a measurement, so the zero follows it');
    });
  });

  describe('the zero refuses without a measured temperature (TEM-7)', () => {
    test('under an open TEMP_FROZEN annotation: refused before anything is sent', async () => {
      await DB.upsertAnnotation({ ...frozen, id: `${FIX.deviceId}:TEMP_FROZEN:1700000001`, from_s: 1_700_000_001 });
      try {
        const Screen = D();
        const { tree, text } = await render(<Screen />);
        expect(text()).toContain(ZERO_REFUSAL_HEAD);
        await press(tree, 'Zero the current channel');
        expect(alertSpy).toHaveBeenCalledTimes(1);
        expect(alertSpy.mock.calls[0][0]).toBe('Zero refused');
        expect(alertSpy.mock.calls[0][1]).toContain(ZERO_REFUSAL_HEAD);
        expect(fixtureStore.getState().sendCommand).not.toHaveBeenCalled();
      } finally {
        await DB.retractAnnotation(`${FIX.deviceId}:TEMP_FROZEN:1700000001`);
      }
    });

    test('control: with a valid temperature the confirmation opens', async () => {
      const Screen = D();
      const { tree, text } = await render(<Screen />);
      expect(text()).not.toContain(ZERO_REFUSAL_HEAD);
      await press(tree, 'Zero the current channel');
      expect(alertSpy.mock.calls[0][0]).toBe('Zero the current channel?');
    });

    test('the board\'s stuck flag, a frozen log and a missing reading also refuse', async () => {
      const Screen = D();
      const stuck = fixtureTransport({ firmware: '0.33.0' });
      stuck.rawState = { ...stuck.rawState!, tempStuck: true } as any;
      fixtureStore.setState({ transport: stuck });
      let r = await render(<Screen />);
      await press(r.tree, 'Zero the current channel');
      expect(alertSpy.mock.calls.at(-1)![0]).toBe('Zero refused');

      resetFixture();
      const TH = require('../src/lib/tempHealth') as typeof import('../src/lib/tempHealth');
      const spy = jest.spyOn(TH, 'liveTempGate').mockResolvedValue({ valid: false, reason: 'frozen-parked', sinceS: 1_700_000_000 });
      try {
        r = await render(<Screen />);
        await press(r.tree, 'Zero the current channel');
        expect(alertSpy.mock.calls.at(-1)![1]).toContain('have not moved for hours');
      } finally { spy.mockRestore(); }

      resetFixture();
      fixtureStore.setState({ telemetry: { ...fixtureStore.getState().telemetry, tempC: null } });
      r = await render(<Screen />);
      await press(r.tree, 'Zero the current channel');
      expect(alertSpy.mock.calls.at(-1)![1]).toContain('not sending a temperature reading');
    });

    test('a refused re-zero on a board already zeroed says "Not changed", not "Re-zeroed"', async () => {
      const tr = fixtureTransport({ firmware: '0.31.0' });
      tr.config = fakeConfig({ ratedCca: FIX.ratedCca, zeroed: true, zeroTempC: 22, zeroCounts: 300, calibratedAt: 0 });
      fixtureStore.setState({ transport: tr });
      const Screen = D();
      const { tree } = await render(<Screen />);
      await press(tree, 'Re-zero the current channel');
      const buttons = alertSpy.mock.calls[0][2] as { text: string; onPress?: () => Promise<void> }[];
      const go = buttons.find((b) => b.text === 'Zero it')!;
      let done: Promise<void> = Promise.resolve();
      await act(async () => { done = go.onPress!(); });
      await act(async () => { jest.advanceTimersByTime(1600); });
      await act(async () => { await done; });
      expect(fixtureStore.getState().sendCommand).toHaveBeenCalledWith(Command.ZeroCurrent);
      expect(alertSpy.mock.calls.at(-1)![0]).toBe('Not changed');
    });
  });

  test('SOH-3 Phase A: a clear Rin bit without SOH_VALID is "not evaluated"', async () => {
    const tr = fixtureTransport({ firmware: '0.31.0' });
    tr.rawState = { ...tr.rawState!, rinJump: false } as any;
    fixtureStore.setState({ transport: tr });
    const Screen = D();
    const t = (await render(<Screen />)).text();
    expect(t).toContain('Internal resistance not evaluated');
    expect(t).not.toContain('No sharp rise reported');
  });

  test('PRE-3: the OCV line carries the reading\'s tier', async () => {
    const tr = fixtureTransport({ firmware: '0.31.0' });
    tr.rawState = { ...tr.rawState!, lastOcvVolts: 12.63, lastOcvTempC: 30, lastOcvEpoch: 1_790_681_588, lastOcvRestedS: 3900, ocvMethod: OcvMethod.Extrapolated } as any;
    fixtureStore.setState({ transport: tr });
    const Screen = D();
    const t = (await render(<Screen />)).text();
    expect(t).toContain('12.630 V · extrapolated from three windows');
    expect(t).toMatch(/as a charge reading: (Rough|Withheld) - /);
  });

  test('TEM-1: a setup change is written as an owner annotation, and retracting sets retracted_at', async () => {
    const Screen = D();
    const { tree, text } = await render(<Screen />);
    await press(tree, 'Ground test');
    await type(tree, 'setup-from', '2026-10-18 02:50');
    await type(tree, 'setup-to', '2026-10-18 23:30');
    await type(tree, 'setup-note', 'board ground on battery negative');
    await press(tree, 'Record setup change');
    expect(text()).toContain('Recorded: Ground test');
    const rows = (await DB.listAnnotations(FIX.deviceId)).filter((a) => a.source === 'owner' && a.kind === 'GROUND_TEST');
    expect(rows).toHaveLength(1);
    expect(rows[0].note).toBe('board ground on battery negative');
    expect(rows[0].to_s).toBeGreaterThan(rows[0].from_s);
    expect(text()).toContain('- you: board ground on battery negative');

    await press(tree, 'Retract');
    const confirm = (alertSpy.mock.calls.at(-1)![2] as { text: string; onPress?: () => Promise<void> }[]).find((b) => b.text === 'Retract')!;
    await act(async () => { await confirm.onPress!(); });
    await settle();
    const after = (await DB.listAnnotations(FIX.deviceId, { includeRetracted: true })).find((a) => a.id === rows[0].id)!;
    expect(after.retracted_at).not.toBeNull();
    expect(text()).toContain('(retracted)');
  });

  test('TEM-1: an "other" change needs a note, and a still-open one can be marked ended', async () => {
    const Screen = D();
    const { tree, text } = await render(<Screen />);
    await press(tree, 'Other');
    await press(tree, 'Still open');
    // E46 P7: the form names what an open change leaves out (DQ_POLICY), as the closed row does - never "everything".
    expect(text()).toContain('Still open: current, charge and crank resistance from the start on are left out until you mark it ended.');
    expect(text()).not.toContain('everything from the start on');
    await type(tree, 'setup-from', '2026-10-19 08:00');
    await press(tree, 'Record setup change');
    expect(text()).toContain('Say what changed');
    await type(tree, 'setup-note', 'power-cycled the board (P2)');
    await press(tree, 'Record setup change');
    const row = (await DB.listAnnotations(FIX.deviceId)).find((a) => a.source === 'owner' && a.note === 'power-cycled the board (P2)')!;
    expect(row.kind).toBe('INSTALL_CHANGE');
    expect(row.to_s).toBeNull();
    expect(row.params).toMatchObject({ setup: 'other' });
    await press(tree, 'Mark ended now');
    const ended = (await DB.listAnnotations(FIX.deviceId)).find((a) => a.id === row.id)!;
    expect(ended.to_s).not.toBeNull();
  });

  test('TEM-9: a reference case temperature is written to temp_references', async () => {
    const Screen = D();
    const { tree, text } = await render(<Screen />);
    await type(tree, 'ref-when', '2026-10-20 07:30');
    await type(tree, 'ref-case', '18.5');
    await press(tree, 'IR thermometer');
    await press(tree, 'Save reference reading');
    expect(text()).toContain('Saved 18.5 °C');
    const refs = await DB.listTempReferences(FIX.deviceId);
    expect(refs.some((r) => r.case_c === 18.5 && r.method === 'ir-thermometer')).toBe(true);
    expect(text()).toContain('Readings on record 1');
    // The lagged estimate is checked against it, display only (no rows, so no pair).
    expect(text()).toContain('Not yet enough to judge the estimate');
  });

  test('TEM-9 (review block): two saves without editing When are two readings at their own times', async () => {
    const t0 = Date.now();
    try {
      const before = (await DB.listTempReferences(FIX.deviceId)).length;
      const Screen = D();
      const { tree, text } = await render(<Screen />);
      // The field defaults to "now", not the time the screen was opened.
      const when = () => tree.root.findAll((n) => n.props?.testID === 'ref-when' && typeof n.props?.onChangeText === 'function')[0].props.value;
      expect(when()).toBe('now');
      const firstS = Math.floor(Date.now() / 1000);
      await type(tree, 'ref-case', '18.5');
      await press(tree, 'Save reference reading');
      expect(when()).toBe('now');
      // An hour and five minutes later, the screen still open (procedure P8).
      jest.setSystemTime(t0 + 65 * 60 * 1000);
      const secondS = Math.floor(Date.now() / 1000);
      await type(tree, 'ref-case', '27');
      await press(tree, 'Save reference reading');
      expect(alertSpy).not.toHaveBeenCalled();
      const refs = await DB.listTempReferences(FIX.deviceId);
      expect(refs).toHaveLength(before + 2);
      expect(refs.find((r) => r.epoch_s === firstS)?.case_c).toBe(18.5);
      expect(refs.find((r) => r.epoch_s === secondS)?.case_c).toBe(27);
      expect(secondS - firstS).toBe(65 * 60);
      expect(text()).toContain(`Saved 27 °C at ${fmtLocalDateTimeExact(secondS)}`);
    } finally { jest.setSystemTime(t0); }
  });

  test('TEM-9 (review block): a reading at a moment already on record asks before replacing it', async () => {
    const Screen = D();
    const { tree, text } = await render(<Screen />);
    await type(tree, 'ref-when', '2026-10-20 09:15');
    await type(tree, 'ref-case', '18.5');
    await press(tree, 'Save reference reading');
    expect(alertSpy).not.toHaveBeenCalled();
    const atS = parseLocalDateTime('2026-10-20 09:15', 0)!;
    const n = (await DB.listTempReferences(FIX.deviceId)).length;

    // The same minute again: nothing is written until the person confirms.
    await type(tree, 'ref-when', '2026-10-20 09:15');
    await type(tree, 'ref-case', '21');
    await press(tree, 'Save reference reading');
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0][0]).toBe(`Replace 18.5 °C at ${fmtLocalDateTimeExact(atS)}?`);
    let rows = await DB.listTempReferences(FIX.deviceId);
    expect(rows.find((r) => r.epoch_s === atS)?.case_c).toBe(18.5);
    const buttons = alertSpy.mock.calls[0][2] as { text: string; onPress?: () => void }[];
    await act(async () => { buttons.find((b) => b.text === 'Cancel')!.onPress!(); });
    await settle();
    expect(text()).toContain('Not saved: the reading on record is unchanged.');
    rows = await DB.listTempReferences(FIX.deviceId);
    expect(rows).toHaveLength(n);
    expect(rows.find((r) => r.epoch_s === atS)?.case_c).toBe(18.5);

    // Confirmed as a correction: replaced, still one row at that moment.
    await type(tree, 'ref-when', '2026-10-20 09:15');
    await type(tree, 'ref-case', '21');
    await press(tree, 'Save reference reading');
    const again = alertSpy.mock.calls[1][2] as { text: string; onPress?: () => void }[];
    await act(async () => { again.find((b) => b.text === 'Replace')!.onPress!(); });
    await settle();
    rows = await DB.listTempReferences(FIX.deviceId);
    expect(rows).toHaveLength(n);
    expect(rows.find((r) => r.epoch_s === atS)?.case_c).toBe(21);
  });

  describe('TEM-9: the paired check, rendered (review)', () => {
    const BT = require('../src/domain/batteryTemp') as typeof import('../src/domain/batteryTemp');
    const pair = (i: number, settled: boolean) => ({
      atS: 1_792_500_000 + i * 3600, caseC: 20 + i * 0.1, lagC: 20.5 + i * 0.1, boardC: 23, settled, method: 'ir-thermometer',
    });
    // The check runs only when a reading is on record: one at a fixed moment (a re-save is a no-op correction).
    beforeEach(async () => {
      await DB.insertTempReference({ device_id: FIX.deviceId, epoch_s: 1_792_400_000, case_c: 20, method: 'thermocouple', note: null });
    });
    test('pairs, refusals, RMS, bias, board RMS and the classes; not yet enough to judge', async () => {
      const spy = jest.spyOn(BT, 'checkAgainstReferences').mockReturnValue({
        pairs: [pair(0, false), pair(1, true), pair(2, true)], refused: { 'no-history': 2 } as any,
        rmsC: 1.234, biasC: -0.46, boardRmsC: 3.04, hotRestarts: 1, settled: 2, meetsD50Bar: false,
      });
      try {
        const Screen = D();
        const { text } = await render(<Screen />);
        expect(spy.mock.calls.at(-1)![3]).toEqual({ deviceId: FIX.deviceId });
        // textOf joins a Text's children with a space; the screen renders them adjacent.
        expect(text().replace(/ ,/g, ',')).toContain(
          `${BT.LAG_TEMP_LABEL}, against these readings: 3 paired, 2 with no estimate at that moment · RMS error 1.2 °C (bias -0.5 °C) · the board itself 3.0 °C · 1 hot restarts, 2 settled.`);
        expect(text()).toContain('Not yet enough to judge the estimate');
        expect(text()).not.toContain('Meets the check');
      } finally { spy.mockRestore(); }
    });
    test('meeting the D50 bar is said, and is display only', async () => {
      const pairs = Array.from({ length: 22 }, (_, i) => pair(i, i % 2 === 0));
      const spy = jest.spyOn(BT, 'checkAgainstReferences').mockReturnValue({
        pairs, refused: {}, rmsC: 1.8, biasC: 0.3, boardRmsC: 4.1, hotRestarts: 11, settled: 11, meetsD50Bar: true,
      });
      try {
        const Screen = D();
        const { text } = await render(<Screen />);
        expect(text().replace(/ ,/g, ',')).toContain('against these readings: 22 paired · RMS error 1.8 °C (bias 0.3 °C) · the board itself 4.1 °C · 11 hot restarts, 11 settled.');
        expect(text()).toContain(`Meets the check (${BT.PROBE_MIN_PAIRS}+ readings, RMS under ${BT.PROBE_MAX_RMS_C} °C, ${BT.PROBE_MIN_EACH_CLASS}+ of each kind). Display only`);
        expect(text()).not.toContain('Not yet enough to judge');
      } finally { spy.mockRestore(); }
    });
  });

  test('B3.4 hand-off: the temperature verdict resets on a device change and is re-judged when a sync ends', async () => {
    const TH = require('../src/lib/tempHealth') as typeof import('../src/lib/tempHealth');
    const spy = jest.spyOn(TH, 'liveTempGate');
    try {
      const Screen = D();
      const { text } = await render(<Screen />);
      expect(spy).toHaveBeenLastCalledWith(FIX.deviceId, expect.anything());
      expect(text()).not.toContain(ZERO_REFUSAL_HEAD);

      // Another board: the gate runs for it, and nothing of the first board's verdict is reused.
      await act(async () => { fixtureStore.setState({ activeDeviceId: '441d64000000' }); });
      await settle();
      expect(spy).toHaveBeenLastCalledWith('441d64000000', expect.anything());

      // A sync starts (the verdict stands) and ends (re-judged).
      const n = spy.mock.calls.length;
      await act(async () => { fixtureStore.setState({ syncProgress: { fraction: 0.2, label: 'Samples' } }); });
      await settle();
      expect(spy.mock.calls.length).toBe(n);
      await act(async () => { fixtureStore.setState({ syncProgress: null }); });
      await settle();
      expect(spy.mock.calls.length).toBe(n + 1);
    } finally { spy.mockRestore(); }
  });

  test('B3.4 hand-off: while a new board\'s annotations load, the old verdict is not used (refused, not valid)', async () => {
    const DBm = require('../src/db') as typeof import('../src/db');
    const Screen = D();
    const { text } = await render(<Screen />);
    expect(text()).not.toContain(ZERO_REFUSAL_HEAD);
    // The next board's annotation read never answers: its temperature stays unjudged.
    const spy = jest.spyOn(DBm, 'listAnnotations').mockImplementation(() => new Promise(() => {}));
    try {
      await act(async () => { fixtureStore.setState({ activeDeviceId: '441d64000001' }); });
      await settle();
      expect(text()).toContain(ZERO_REFUSAL_HEAD);
      expect(text()).toContain('either way at an unknown board temperature');
    } finally { spy.mockRestore(); }
  });
});

describe('Commissioning (B4.3, SOH-9)', () => {
  test('commissioning from a group default stores catalog-midpoint, with the standard picked', async () => {
    setParams({ deviceId: FIX.deviceId, vehicleId: FIX.vehicleId, replace: '1' });
    const C = require('../src/app/commission').default;
    const { tree, text } = await render(<C />);
    const search = tree.root.findAll((n) => n.props?.placeholder === 'Search group size or car make' && typeof n.props?.onChangeText === 'function')[0];
    await act(async () => { search.props.onChangeText('94R'); });
    await settle();
    const row = tree.root.findAll((n) => typeof n.props?.onPress === 'function' && textOf(n.children).includes('94R'))[0];
    await act(async () => { row.props.onPress(); });
    await press(tree, 'Next');
    expect(text()).toContain('The middle of group 94R');
    // E46 (spec A.8.11): the rating standard is under the closed "More details" (commission-more-toggle).
    await openVehicleDisclosures(tree); await settle();
    await press(tree, 'EN');
    await press(tree, 'Finish setup');
    const b = await DB.currentBattery(FIX.vehicleId);
    expect(b?.rated_cca).toBe(800);
    expect(b?.rated_cca_source).toBe('catalog-midpoint');
    expect(b?.rating_standard).toBe('EN');
  });

  test('picking 24F then 94R stores 94R\'s own midpoint, not 24F\'s (review)', async () => {
    setParams({ deviceId: FIX.deviceId, vehicleId: FIX.vehicleId, replace: '1' });
    const C = require('../src/app/commission').default;
    const { tree, text } = await render(<C />);
    const pick = async (q: string) => {
      const search = tree.root.findAll((n) => n.props?.placeholder === 'Search group size or car make' && typeof n.props?.onChangeText === 'function')[0];
      await act(async () => { search.props.onChangeText(q); });
      await settle();
      const row = tree.root.findAll((n) => typeof n.props?.onPress === 'function' && textOf(n.children).includes(q))[0];
      await act(async () => { row.props.onPress(); });
      await settle();
    };
    await pick('24F');
    await pick('94R');
    await press(tree, 'Next');
    const field = tree.root.findAll((n) => n.props?.placeholder === '650' && typeof n.props?.onChangeText === 'function')[0];
    expect(field.props.value).toBe('800');
    expect(text()).toContain("The middle of group 94R's typical 750–850 CCA");
    await press(tree, 'Finish setup');
    const b = await DB.currentBattery(FIX.vehicleId);
    expect(b?.rated_cca).toBe(800);
    expect(b?.rated_cca_source).toBe('catalog-midpoint');
    expect(b?.group_size).toBe('94R');
  });

  test('a typed rating marked as read off the label stores label', async () => {
    setParams({ deviceId: FIX.deviceId, vehicleId: FIX.vehicleId, replace: '1' });
    const C = require('../src/app/commission').default;
    const { tree } = await render(<C />);
    await press(tree, 'Next');
    const field = tree.root.findAll((n) => n.props?.placeholder === '650' && typeof n.props?.onChangeText === 'function')[0];
    await act(async () => { field.props.onChangeText('640'); });
    // E46 (spec A.8.11): "Read off the label / My own figure" is under the closed "More details" (commission-more-toggle).
    await openVehicleDisclosures(tree); await settle();
    await press(tree, 'Read off the label');
    await press(tree, 'Finish setup');
    const b = await DB.currentBattery(FIX.vehicleId);
    expect(b?.rated_cca).toBe(640);
    expect(b?.rated_cca_source).toBe('label');
    expect(b?.rating_standard).toBeNull();
  });
});

/*
 * Developer Mode's zero controls (/developer): the plain Zero keeps its
 * shunt-must-be-idle confirmation; the no-temperature zero (0x1a) and the
 * bench override (0x1b, Chris 2026-10-26, a board with no shunt) each confirm
 * first, send their own opcode, and show the poll-and-diff under the button.
 */
describe('Developer Mode: the zero controls', () => {
  const Dev = () => require('../src/app/developer').default;

  /** Confirm the last alert's button `label`, let the screen's settle elapse, and wait for the re-read. */
  async function confirm(label: string) {
    const buttons = alertSpy.mock.calls.at(-1)![2] as { text: string; style?: string; onPress?: () => void }[];
    const go = buttons.find((b) => b.text === label)!;
    await act(async () => { go.onPress!(); });
    await settle();
    await act(async () => { jest.advanceTimersByTime(1600); });
    await settle();
    return go;
  }

  test('the bench override warns with no shunt invariant, sends 0x1b, and shows the zero it stored', async () => {
    const tr = fixtureTransport({ firmware: '0.38.0' });
    tr.config = { ...tr.config!, zeroed: false, zeroForced: false, zeroCounts: 0, zeroTempC: null };   // a 0.34+ Config
    fixtureStore.setState({ transport: tr });
    (fixtureStore.getState().sendCommand as jest.Mock).mockImplementation(async (cmd: Command) => {
      if (cmd === Command.ZeroCurrentBenchOverride) tr.config = { ...tr.config!, zeroed: true, zeroForced: true, zeroTempC: null, zeroCounts: -32768 };
    });
    const { tree, text } = await render(React.createElement(Dev()));
    expect(text()).toContain('No shunt fitted only');
    expect(text()).toContain('`zero force` (the band override up to 2 A) is still serial-console only');
    expect(control(tree, 'Bench override: zero with no shunt').props.variant).toBe('danger');

    await press(tree, 'Bench override: zero with no shunt');
    expect(alertSpy.mock.calls.at(-1)![0]).toBe('Store a zero with no check at all?');
    expect(alertSpy.mock.calls.at(-1)![1]).toContain('no plausibility check at all');
    expect(alertSpy.mock.calls.at(-1)![1]).not.toContain('Nothing may be flowing through the shunt');
    expect(fixtureStore.getState().sendCommand).not.toHaveBeenCalled();

    const go = await confirm('Store anyway');
    expect(go.style).toBe('destructive');
    expect(fixtureStore.getState().sendCommand).toHaveBeenCalledWith(Command.ZeroCurrentBenchOverride, undefined);
    expect(fixtureStore.getState().sendCommand).not.toHaveBeenCalledWith(Command.ZeroCurrentForce, expect.anything());
    const t = text();
    expect(t).toContain('zeroed: no -> yes');
    expect(t).toContain('zeroForced: no -> yes');
    expect(t).toContain('zeroCounts: 0 counts -> -32768 counts (wire limit - the stored zero may be larger)');
    expect(t).toContain('Now: zeroed yes · zeroCounts -32768 counts (wire limit - the stored zero may be larger) · zeroTempC not reported · zeroForced yes');
  });

  test('cancelling the bench override sends nothing', async () => {
    fixtureStore.setState({ transport: fixtureTransport({ firmware: '0.38.0' }) });
    const { tree } = await render(React.createElement(Dev()));
    await press(tree, 'Bench override: zero with no shunt');
    const buttons = alertSpy.mock.calls.at(-1)![2] as { text: string; style?: string; onPress?: () => void }[];
    expect(buttons.find((b) => b.text === 'Cancel')!.onPress).toBeUndefined();
    expect(fixtureStore.getState().sendCommand).not.toHaveBeenCalled();
  });

  test('on a board known to be too old, the new zeros are refused before anything is sent', async () => {
    fixtureStore.setState({ transport: fixtureTransport({ firmware: '0.37.0' }) });
    let r = await render(React.createElement(Dev()));
    await press(r.tree, 'Bench override: zero with no shunt');
    expect(alertSpy.mock.calls.at(-1)![0]).toBe('Firmware too old');
    expect(alertSpy.mock.calls.at(-1)![1]).toBe('This board runs 0.37.0; the bench override needs 0.38.0 or later. Nothing was sent.');
    expect(alertSpy.mock.calls.at(-1)![2]).toBeUndefined();

    resetFixture();
    fixtureStore.setState({ transport: fixtureTransport({ firmware: '0.36.0' }) });
    r = await render(React.createElement(Dev()));
    await press(r.tree, 'Zero (no temperature needed)');
    expect(alertSpy.mock.calls.at(-1)![1]).toContain('needs 0.37.0 or later');
    expect(fixtureStore.getState().sendCommand).not.toHaveBeenCalled();
  });

  test('the no-temperature zero keeps the shunt rule and sends 0x1a; the plain Zero is unchanged', async () => {
    fixtureStore.setState({ transport: fixtureTransport({ firmware: '0.37.0' }) });
    const { tree, text } = await render(React.createElement(Dev()));
    await press(tree, 'Zero (no temperature needed)');
    expect(alertSpy.mock.calls.at(-1)![0]).toBe('Zero without a board temperature?');
    expect(alertSpy.mock.calls.at(-1)![1]).toContain('Nothing may be flowing through the shunt');
    expect(alertSpy.mock.calls.at(-1)![1]).toContain('with one it is stored exactly as the plain Zero');
    await confirm('Zero');
    expect(fixtureStore.getState().sendCommand).toHaveBeenCalledWith(Command.ZeroCurrentNoTemp, undefined);
    expect(text()).toContain('refused: still outside the normal offset band');

    await press(tree, 'Zero');
    expect(alertSpy.mock.calls.at(-1)![0]).toBe('Zero the current channel?');
    expect(alertSpy.mock.calls.at(-1)![1]).toContain('Nothing may be flowing through the shunt');
  });
});

/*
 * Developer Mode's board-temperature calibration (/developer, `cal temp`,
 * opcode 0x1c). No Config field carries the offset, so the diff can show only
 * calibratedAt; the card says to watch the Live °C instead, and that is where
 * the applied value appears.
 */
describe('Developer Mode: board temperature calibration', () => {
  const Dev = () => require('../src/app/developer').default;
  const applyTemp = (tree: ReactTestRenderer) => tree.root.findAll((n) => n.props?.testID === 'dev-temp-apply'
    && typeof n.props?.onPress === 'function')[0];

  test('sends cal temp with the typed value, diffs only calibratedAt, and the Live card reads the applied value', async () => {
    const tr = fixtureTransport({ firmware: '0.39.0' });
    fixtureStore.setState({ transport: tr });
    (fixtureStore.getState().sendCommand as jest.Mock).mockImplementation(async (cmd: Command) => {
      if (cmd !== Command.CalTemp) return;
      tr.config = { ...tr.config!, calibratedAt: 1_792_000_000 };
      fixtureStore.setState({ telemetry: { ...fixtureStore.getState().telemetry, tempC: 27.2 } });
    });
    const { tree, text } = await render(React.createElement(Dev()));
    expect(text()).toContain('Board temperature calibration');
    expect(text()).toContain('not the dashboard or cabin ambient');
    expect(text()).toContain('Watch the live °C at the top of the screen');
    expect(text()).toContain('Now: only the calibration date is reported');
    expect(text()).toContain('19.5');

    await type(tree, 'dev-temp', '27,2');
    await act(async () => { applyTemp(tree).props.onPress(); });
    // Nothing on the wire shows the offset, so it confirms against the board's reading first.
    expect(alertSpy.mock.calls.at(-1)![0]).toBe('Set the board temperature to 27.2 °C?');
    expect(alertSpy.mock.calls.at(-1)![1]).toContain('The board reads 19.5 °C now.');
    expect(alertSpy.mock.calls.at(-1)![1]).toContain('refuses an offset over 10 °C');
    expect(alertSpy.mock.calls.at(-1)![1]).toContain('The current zero is kept');
    expect(fixtureStore.getState().sendCommand).not.toHaveBeenCalled();
    const go = (alertSpy.mock.calls.at(-1)![2] as { text: string; onPress?: () => void }[]).find((b) => b.text === 'Apply')!;
    await act(async () => { go.onPress!(); });
    await settle();
    await act(async () => { jest.advanceTimersByTime(1600); });
    await settle();

    expect(fixtureStore.getState().sendCommand).toHaveBeenCalledTimes(1);
    const [cmd, arg] = (fixtureStore.getState().sendCommand as jest.Mock).mock.calls[0];
    expect(cmd).toBe(Command.CalTemp);
    expect(Array.from(arg as Uint8Array, (x: number) => x.toString(16).padStart(2, '0')).join('')).toBe('9a99d941');
    const t = text();
    expect(t).toContain('calibratedAt: never -> 2026-10-14T17:46:40Z');
    expect(t).toContain('27.2 °C');
    expect(t).not.toContain('19.5');
  });

  test('a value that is not a number, or outside the board\'s -45..85 °C (a typo like 272), is refused before anything is sent', async () => {
    const { tree } = await render(React.createElement(Dev()));
    await type(tree, 'dev-temp', '27.2C');
    await act(async () => { applyTemp(tree).props.onPress(); });
    expect(alertSpy.mock.calls.at(-1)![0]).toBe('Not a number');
    expect(alertSpy.mock.calls.at(-1)![1]).toBe('Enter the applied temperature in °C as a number.');
    for (const bad of ['272', '-45.1', '85.1']) {
      await type(tree, 'dev-temp', bad);
      await act(async () => { applyTemp(tree).props.onPress(); });
      expect(alertSpy.mock.calls.at(-1)![0]).toBe('Out of range');
    }
    expect(fixtureStore.getState().sendCommand).not.toHaveBeenCalled();
  });
});

// Keep TFlag referenced for readers grepping the SOH_VALID cases.
void TFlag;
