/**
 * The WiFi uplink in words, and the one decision about showing its data
 * (src/domain/wifiUplink.ts).
 *
 * ⚠️ A SNAPSHOT THAT CAME OVER WiFi IS NEVER LIVE. The vehicle screen shows
 * it only with no BLE link, and always with its age; past three missed parked
 * check-ins it says it is old and what that can mean.
 */
import { TFlag, UplinkHold, UplinkResult, WifiLinkState, type Telemetry } from '../src/device/contract';
import {
  VIA_WIFI_STALE_S, agoText, commissionOfferPath, showWifiPromptCard, signalWord, snapshotStateLabel, uplinkHoldText,
  uplinkResultText, viaWifiView, wifiSetupOffer, wifiStateText, type DeviceLiveSnapshot,
} from '../src/domain/wifiUplink';
import { decodeWifiLink } from '../src/device/codec';
import FW from './fixtures/firmware_vectors.json';

const NOW = Date.parse('2026-10-22T12:00:00Z');

const tele = (over: Partial<Telemetry> = {}): Telemetry => ({
  uptimeMs: 1, volts: 12.61, amps: -0.12, tempC: 18.5, soc: 0.824, soh: null, netAh: -1.5, crankCount: 79,
  flags: TFlag.AT_REST, receivedAt: NOW - 180_000, ...over,
});

const snap = (ageS: number, over: Partial<DeviceLiveSnapshot> = {}): DeviceLiveSnapshot => ({
  deviceId: '441d644f733a', receivedAtMs: NOW - ageS * 1000, telemetry: tele({ receivedAt: NOW - ageS * 1000 }),
  telemetryError: null, rssi: -63, firmware: '0.35.0', variant: 1, consecutiveFails: 0, timeSynced: true,
  freeHeap: 81234, ...over,
});

describe('viaWifiView: the live-card selection', () => {
  test('no snapshot: nothing', () => {
    expect(viaWifiView({ bleLive: false, snapshot: null, nowMs: NOW })).toEqual({ kind: 'hidden', why: 'no-snapshot' });
  });

  test('BLE LIVE: hidden, however fresh the snapshot - the BLE card is never replaced', () => {
    expect(viaWifiView({ bleLive: true, snapshot: snap(5), nowMs: NOW })).toEqual({ kind: 'hidden', why: 'ble-live' });
  });

  test('fresh: shown, with its age and the board\'s state, not stale', () => {
    const v = viaWifiView({ bleLive: false, snapshot: snap(180), nowMs: NOW });
    expect(v.kind).toBe('snapshot');
    if (v.kind !== 'snapshot') return;
    expect(v.ageS).toBe(180);
    expect(v.ageText).toBe('3 min ago');
    expect(v.stale).toBe(false);
    expect(v.staleText).toBeNull();
    expect(v.stateLabel).toBe('Parked');
    expect(v.telemetry.volts).toBe(12.61);
    expect(v.signal).toBe('fair (-63 dBm)');
  });

  test('stale: past 45 min (three missed 15-min parked check-ins) it says so, in words', () => {
    expect(VIA_WIFI_STALE_S).toBe(45 * 60);
    const atEdge = viaWifiView({ bleLive: false, snapshot: snap(VIA_WIFI_STALE_S), nowMs: NOW });
    expect(atEdge.kind === 'snapshot' && atEdge.stale).toBe(false);
    const v = viaWifiView({ bleLive: false, snapshot: snap(VIA_WIFI_STALE_S + 1), nowMs: NOW });
    expect(v.kind).toBe('snapshot');
    if (v.kind !== 'snapshot') return;
    expect(v.stale).toBe(true);
    expect(v.staleText).toMatch(/last known readings, not current ones/);
    expect(v.staleText).toMatch(/11\.8 V/);
  });

  test('a server clock ahead of the phone reads "just now", never a negative age', () => {
    const v = viaWifiView({ bleLive: false, snapshot: snap(-20), nowMs: NOW });
    expect(v.kind === 'snapshot' && [v.ageS, v.ageText]).toEqual([0, 'just now']);
  });

  test('a snapshot whose frame would not decode is said, with its age, never shown as numbers', () => {
    const v = viaWifiView({ bleLive: false, snapshot: snap(60, { telemetry: null, telemetryError: 'bad CRC' }), nowMs: NOW });
    expect(v).toEqual({ kind: 'unreadable', ageS: 60, ageText: '1 min ago', reason: 'bad CRC' });
  });

  test('the state label reads the snapshot\'s flags as LiveCard does', () => {
    expect(snapshotStateLabel(TFlag.CRANK_IN_PROGRESS | TFlag.ENGINE_RUNNING)).toBe('Cranking');
    expect(snapshotStateLabel(TFlag.ENGINE_RUNNING | TFlag.CHARGING)).toBe('Running · charging');
    expect(snapshotStateLabel(TFlag.ENGINE_RUNNING)).toBe('Running');
    expect(snapshotStateLabel(TFlag.AT_REST)).toBe('Parked');
    expect(snapshotStateLabel(0)).toBe('Idle');
  });
});

describe('words for what the board reports', () => {
  test('signal words: good >= -60, fair >= -70, weak >= -80, else too weak (the firmware\'s steps)', () => {
    expect([-40, -60, -61, -70, -71, -80, -81, -95].map(signalWord))
      .toEqual(['good', 'good', 'fair', 'fair', 'weak', 'weak', 'too weak', 'too weak']);
    expect(signalWord(null)).toBe('unknown');
    expect(signalWord(0)).toBe('unknown');   // the board's "no association" value
  });

  test('every UplinkResult has its own sentence', () => {
    const values = Object.values(UplinkResult).filter((v): v is number => typeof v === 'number');
    expect(values).toHaveLength(12);
    const texts = values.map((r) => uplinkResultText(r));
    for (const s of texts) expect(s).not.toMatch(/^Unknown result/);
    expect(new Set(texts).size).toBe(texts.length);
    expect(uplinkResultText(UplinkResult.NoSsid)).toMatch(/can't hear that network from where it is/);
    expect(uplinkResultText(UplinkResult.AuthFail)).toMatch(/^Wrong password/);
    expect(uplinkResultText(UplinkResult.TokenRejected)).toMatch(/didn't recognise this monitor.*Run setup again/);
    expect(uplinkResultText(UplinkResult.LowMemory)).toMatch(/did not have enough free memory/);
    expect(uplinkResultText(UplinkResult.HttpError, 503)).toMatch(/HTTP 503/);
    expect(uplinkResultText(99 as UplinkResult)).toMatch(/Unknown result \(99\)/);
  });

  test('every hold but None has a sentence; None has none', () => {
    const values = Object.values(UplinkHold).filter((v): v is number => typeof v === 'number');
    expect(uplinkHoldText(UplinkHold.None)).toBeNull();
    for (const h of values.filter((v) => v !== UplinkHold.None)) expect(uplinkHoldText(h)).toMatch(/\w/);
    expect(uplinkHoldText(UplinkHold.LowBattery)).toMatch(/battery is low/);
  });

  test('every state has words', () => {
    for (const s of Object.values(WifiLinkState).filter((v): v is number => typeof v === 'number')) {
      expect(wifiStateText(s)).not.toMatch(/^Unknown state/);
    }
  });

  test('ages', () => {
    expect(agoText(0)).toBe('just now');
    expect(agoText(59)).toBe('just now');
    expect(agoText(125)).toBe('2 min ago');
    expect(agoText(-1)).toBe('at an unknown time');
  });
});

/* ------------------------------------------------------------------ *
 * Offering WiFi when a monitor is new to a vehicle (lead, 2026-10-22)
 * ------------------------------------------------------------------ */

const unhex = (h: string) => Uint8Array.from((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
const CONFIGURED = decodeWifiLink(unhex((FW.vectors as any).wifiLinkOk.hex));            // ssid + token set
const UNCONFIGURED = decodeWifiLink(unhex((FW.vectors as any).wifiLinkUnconfigured.hex)); // neither

describe('the commission decision: which path offers WiFi setup', () => {
  test('commission.tsx\'s path from what it knows at save', () => {
    expect(commissionOfferPath({ existingVehicle: false, hadBattery: false, replacingBattery: false })).toBe('new-vehicle');
    expect(commissionOfferPath({ existingVehicle: true, hadBattery: false, replacingBattery: false })).toBe('first-battery');
    expect(commissionOfferPath({ existingVehicle: true, hadBattery: true, replacingBattery: false })).toBe('battery-edit');
    expect(commissionOfferPath({ existingVehicle: true, hadBattery: true, replacingBattery: true })).toBe('battery-replaced');
  });

  test('a wifi16 board on a new vehicle, a first battery or a replaced monitor: offered', () => {
    for (const path of ['new-vehicle', 'first-battery', 'new-monitor'] as const) {
      expect([path, wifiSetupOffer({ path, link: UNCONFIGURED })]).toEqual([path, { offer: true, configured: false, ssid: '' }]);
    }
  });

  test('a board that already reports a network is offered a check, and says which', () => {
    expect(wifiSetupOffer({ path: 'new-vehicle', link: CONFIGURED })).toEqual({ offer: true, configured: true, ssid: 'ImpulseLab' });
  });

  test('a 4 MB board (no GATT.WIFI): no offer, on any path', () => {
    for (const path of ['new-vehicle', 'first-battery', 'new-monitor', 'battery-edit', 'battery-replaced'] as const) {
      expect([path, wifiSetupOffer({ path, link: null })]).toEqual([path, { offer: false }]);
    }
  });

  test('a battery replacement (replace=1) or an edit: no offer, even on a wifi16 board - the monitor did not change', () => {
    expect(wifiSetupOffer({ path: 'battery-replaced', link: UNCONFIGURED })).toEqual({ offer: false });
    expect(wifiSetupOffer({ path: 'battery-edit', link: UNCONFIGURED })).toEqual({ offer: false });
  });

  test('a board that was not asked (not connected, or the read failed): no offer, not a guess', () => {
    expect(wifiSetupOffer({ path: 'new-vehicle', link: undefined })).toEqual({ offer: false });
  });
});

describe('the vehicle screen\'s prompt card', () => {
  const base = { bleLive: true, hasWifi: true, configured: false, dismissed: false as boolean | null };

  test('connected wifi16 board, unconfigured, not dismissed: shown', () => {
    expect(showWifiPromptCard(base)).toBe(true);
  });

  test('a 4 MB board: never', () => {
    expect(showWifiPromptCard({ ...base, hasWifi: false })).toBe(false);
  });

  test('configured: not shown', () => {
    expect(showWifiPromptCard({ ...base, configured: true })).toBe(false);
  });

  test('dismissed for this device: not shown; not read yet: not shown (no flash)', () => {
    expect(showWifiPromptCard({ ...base, dismissed: true })).toBe(false);
    expect(showWifiPromptCard({ ...base, dismissed: null })).toBe(false);
  });

  test('not connected: not shown (setup needs the link)', () => {
    expect(showWifiPromptCard({ ...base, bleLive: false })).toBe(false);
  });
});
