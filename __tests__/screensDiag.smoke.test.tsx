/**
 * B4.3 UI-DIAG: Diagnostics and commissioning, actually rendered.
 *
 * Every new screen state B4.3 introduces is rendered here against the shared
 * fixture (test-utils/storeFixture.ts: a 625 CCA flooded battery on a board
 * running 0.25.0, never zeroed, parked two hours):
 *   - no "Re-anchor charge counter to 100 %" button (D11);
 *   - "App SoC" is "—" unless the SOC-7 count is anchored (B3.2 hand-off);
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
import { Command, OcvMethod, TFlag } from '../src/device/contract';
import { FIX, fixtureStore, fixtureTransport, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { fakeConfig } from '../test-utils/fakeTransport';
import { ZERO_REFUSAL_HEAD } from '../src/domain/diagnosticsView';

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

const ROUTES = ['../src/app/diagnostics', '../src/app/commission'];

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
    // The fixture's liveSoc is a legacy state (anchored: true, no count): "—".
    expect(t).toMatch(/App SoC — %/);
    expect(t).toContain('App count anchor none');
    expect(t).toContain('quiet watched — of 12h');
  });

  test('App SoC shows the SOC-7 count only while it is anchored', async () => {
    fixtureStore.setState({ liveSoc: { ...fixtureStore.getState().liveSoc, count: { soc: 0.712, anchored: true, anchorKind: 'rested12h', quietS: 1800, sinceAnchorS: 7200 } } });
    const Screen = D();
    const { text } = await render(<Screen />);
    expect(text()).toContain('App SoC 71.2 %');
    expect(text()).toContain('App count anchor 12-h rest');

    fixtureStore.setState({ liveSoc: { ...fixtureStore.getState().liveSoc, count: { soc: 0.712, anchored: false, quietS: 1800 } } });
    const again = await render(<Screen />);
    expect(again.text()).toMatch(/App SoC — %/);
  });

  describe('calibration provenance, three states', () => {
    test('pre-0.34 (the fixture board): not reported, never "not verified"', async () => {
      const Screen = D();
      const t = (await render(<Screen />)).text();
      expect(t).toContain('Calibration provenance');
      expect(t).toContain('Current tempco (itc) not reported (firmware before 0.34)');
      expect(t).toContain('firmware before 0.34 does not say whether it was checked');
      expect(t).not.toContain('Zero forced');
    });

    test('0.34, nothing set', async () => {
      const tr = fixtureTransport({ firmware: '0.34.0' });
      tr.config = fakeConfig({ ratedCca: FIX.ratedCca, itcCountsPerC: 0, shuntVerified: false, zeroForced: false, selfCurrentSet: false });
      fixtureStore.setState({ transport: tr });
      const Screen = D();
      const t = (await render(<Screen />)).text();
      expect(t).toContain('Current tempco (itc) off');
      expect(t).toContain('assumed - not checked against a reference meter');
      expect(t).toContain('Self-current not measured');
      expect(t).not.toContain('Zero forced');
    });

    test('0.34, everything set: itc in mA/°C at the shunt, verified, forced, self measured, holding under a freeze', async () => {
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
        expect(t).toContain('holding the last temperature-corrected zero');
        expect(t).toContain('sets no time limit');
      } finally {
        await DB.retractAnnotation(frozen.id);
      }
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
    await press(tree, 'EN');
    await press(tree, 'Finish setup');
    const b = await DB.currentBattery(FIX.vehicleId);
    expect(b?.rated_cca).toBe(800);
    expect(b?.rated_cca_source).toBe('catalog-midpoint');
    expect(b?.rating_standard).toBe('EN');
  });

  test('a typed rating marked as read off the label stores label', async () => {
    setParams({ deviceId: FIX.deviceId, vehicleId: FIX.vehicleId, replace: '1' });
    const C = require('../src/app/commission').default;
    const { tree } = await render(<C />);
    await press(tree, 'Next');
    const field = tree.root.findAll((n) => n.props?.placeholder === '650' && typeof n.props?.onChangeText === 'function')[0];
    await act(async () => { field.props.onChangeText('640'); });
    await press(tree, 'Read off the label');
    await press(tree, 'Finish setup');
    const b = await DB.currentBattery(FIX.vehicleId);
    expect(b?.rated_cca).toBe(640);
    expect(b?.rated_cca_source).toBe('label');
    expect(b?.rating_standard).toBeNull();
  });
});

// Keep TFlag referenced for readers grepping the SOH_VALID cases.
void TFlag;
