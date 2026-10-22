/**
 * The simulated wifi16 board's uplink: what GATT.WIFI and GATT.WIFI_SCAN
 * would say, and what the five WiFi opcodes do to it.
 *
 * ⚠️ A SIMULATOR OF THE BOARD'S STATE MACHINE, NOT OF A RADIO. It exists so
 * the setup screen's every branch - scan, connect, wrong password, forget -
 * can be walked with no hardware, through the real codec (SimTransport
 * encodes what this returns and decodes it again). Nothing here touches a
 * network, and nothing it reports is a measurement: the RSSI, the heap
 * figures and the address are fixed, plausible values.
 *
 * ⚠️ TIME IS PASSED IN, NOT READ. Every method takes `nowMs` and the state is
 * worked out from timestamps, so there are no timers to leak from a test or
 * to keep a disconnected simulator ticking. Deterministic outcomes, for the
 * screen and the tests:
 *   - StartWifiProv: Scanning, then SIM_SCAN after SCAN_MS.
 *   - SetUplinkToken / SetWifi: a test TEST_DEBOUNCE_MS later (the firmware's
 *     "test in 2 s" debounce, so the token and the credentials sent back to
 *     back share one test); Connecting for CONNECT_MS, Uploading for
 *     UPLOAD_MS, then the result.
 *   - The password 'wrongpass' ends AuthFail; an SSID of 'nowhere' ends
 *     NoSsid; everything else ends Ok.
 *   - ForgetWifi: back to Unconfigured (counters are this boot's, and stay).
 * The firmware's rules decide what is stored: a SetWifi argument it would
 * refuse is dropped here too (codec.parseSetWifiArg), and so is an all-zero
 * token.
 */

import {
  UplinkHold, UplinkResult, WifiLinkFlag, WifiLinkState, WifiScanState, WifiVariant,
  type WifiLink, type WifiScan, type WifiScanEntry,
} from './contract';
import { parseSetWifiArg, UPLINK_TOKEN_BYTES } from './codec';

export const SIM_WIFI = {
  SCAN_MS: 1500,
  TEST_DEBOUNCE_MS: 2000,
  CONNECT_MS: 600,
  UPLOAD_MS: 600,
  /** wifipol::kParkedIntervalS: the next scheduled attempt after one ends. */
  PARKED_INTERVAL_MS: 15 * 60_000,
  /** 3 MiB: the wifi16 app slot (partitions_wifi16.csv). */
  APP_SLOT_BYTES: 0x300000,
  WRONG_PASSWORD: 'wrongpass',
  MISSING_SSID: 'nowhere',
} as const;

/** What the simulated engine bay hears: strongest first, one per SSID, as the board sorts it. */
export const SIM_SCAN: readonly WifiScanEntry[] = [
  { rssi: -58, auth: 3, ssid: 'Garage WiFi' },
  { rssi: -66, auth: 7, ssid: 'ImpulseLab' },
  { rssi: -74, auth: 4, ssid: 'Neighbour' },
  { rssi: -81, auth: 0, ssid: 'xfinitywifi' },
  { rssi: -88, auth: 6, ssid: 'DIRECT-roku-123' },
];

interface Attempt { startedAt: number; outcome: UplinkResult }

export class SimWifi {
  private ssid: string | null = null;
  private psk: string | null = null;
  private hasToken = false;
  private authRejected = false;

  private scanStartedAt: number | null = null;
  private scanDone = false;

  private testDueAt: number | null = null;
  private attempt: Attempt | null = null;

  private result = UplinkResult.None;
  private lastHttp: number | null = null;
  private lastAttemptEndAt: number | null = null;
  private lastSuccessAt: number | null = null;
  private okCount = 0;
  private failCount = 0;
  private consecutiveFails = 0;
  private rssi: number | null = null;
  private ip: string | null = null;
  private heapBefore: number | null = null;
  private heapMin: number | null = null;
  private durationDs = 0;
  private configuredAt: number | null = null;

  /* ---------------------------- commands ---------------------------- */

  startScan(nowMs: number): void {
    this.advance(nowMs);
    this.scanStartedAt = nowMs;
    this.scanDone = false;
  }

  /** SetWifi. false = refused (the board would log and drop it). */
  setCredentials(arg: Uint8Array, nowMs: number): boolean {
    this.advance(nowMs);
    const c = parseSetWifiArg(arg);
    if (!c) return false;
    this.ssid = c.ssid;
    this.psk = c.psk;
    this.consecutiveFails = 0;
    this.configuredAt = nowMs;
    this.testDueAt = nowMs + SIM_WIFI.TEST_DEBOUNCE_MS;
    return true;
  }

  /** SetUplinkToken. false = refused (not 32 bytes, or all zero). */
  setToken(arg: Uint8Array, nowMs: number): boolean {
    this.advance(nowMs);
    if (arg.length !== UPLINK_TOKEN_BYTES || arg.every((b) => b === 0)) return false;
    this.hasToken = true;
    this.authRejected = false;
    this.consecutiveFails = 0;
    this.testDueAt = nowMs + SIM_WIFI.TEST_DEBOUNCE_MS;
    return true;
  }

  testNow(nowMs: number): void {
    this.advance(nowMs);
    this.testDueAt = nowMs;
  }

  forget(nowMs: number): void {
    this.advance(nowMs);
    this.ssid = null;
    this.psk = null;
    this.hasToken = false;
    this.authRejected = false;
    this.testDueAt = null;
    this.attempt = null;
    this.configuredAt = null;
    this.rssi = null;
    this.ip = null;
  }

  /* ----------------------------- reads ------------------------------ */

  link(nowMs: number): WifiLink {
    this.advance(nowMs);
    const configured = this.ssid != null && this.hasToken;
    let state: WifiLinkState;
    if (this.attempt) {
      state = nowMs - this.attempt.startedAt < SIM_WIFI.CONNECT_MS ? WifiLinkState.Connecting : WifiLinkState.Uploading;
    } else if (this.scanStartedAt != null && !this.scanDone) {
      state = WifiLinkState.Scanning;
    } else if (!configured) {
      state = WifiLinkState.Unconfigured;
    } else if (this.authRejected) {
      state = WifiLinkState.AuthRejected;
    } else {
      state = WifiLinkState.Idle;
    }
    const flags = (this.ssid != null ? WifiLinkFlag.SSID_SET : 0)
      | (this.hasToken ? WifiLinkFlag.TOKEN_SET : 0)
      | (this.testDueAt != null || this.attempt ? WifiLinkFlag.TEST_PENDING : 0)
      | (this.scanDone ? WifiLinkFlag.SCAN_READY : 0)
      | (this.attempt && state === WifiLinkState.Uploading ? WifiLinkFlag.ASSOCIATED : 0)
      | WifiLinkFlag.UPLINK_BUILD;
    const ageS = (at: number | null) => (at == null ? null : Math.max(0, Math.floor((nowMs - at) / 1000)));
    let nextAttemptInS: number | null = null;
    if (configured && !this.authRejected && !this.attempt) {
      const due = this.testDueAt ?? (this.lastAttemptEndAt ?? this.configuredAt ?? nowMs) + SIM_WIFI.PARKED_INTERVAL_MS;
      nextAttemptInS = Math.max(0, Math.ceil((due - nowMs) / 1000));
    }
    return {
      version: 1,
      variant: WifiVariant.WIFI16,
      state,
      result: this.result,
      flags,
      ssidSet: (flags & WifiLinkFlag.SSID_SET) !== 0,
      tokenSet: (flags & WifiLinkFlag.TOKEN_SET) !== 0,
      testPending: (flags & WifiLinkFlag.TEST_PENDING) !== 0,
      scanReady: (flags & WifiLinkFlag.SCAN_READY) !== 0,
      associated: (flags & WifiLinkFlag.ASSOCIATED) !== 0,
      uplinkBuild: true,
      rssi: this.rssi,
      lastHttp: this.lastHttp,
      lastAttemptAgeS: ageS(this.lastAttemptEndAt),
      lastSuccessAgeS: ageS(this.lastSuccessAt),
      okCount: this.okCount,
      failCount: this.failCount,
      consecutiveFails: this.consecutiveFails,
      nextAttemptInS,
      ip: this.ip,
      appSlotBytes: SIM_WIFI.APP_SLOT_BYTES,
      heapBefore: this.heapBefore,
      heapMin: this.heapMin,
      lastDurationDs: this.durationDs,
      hold: UplinkHold.None,
      ssid: this.ssid ?? '',
    };
  }

  scan(nowMs: number): WifiScan {
    this.advance(nowMs);
    const state = this.scanStartedAt == null ? WifiScanState.Never
      : this.scanDone ? WifiScanState.Done : WifiScanState.Scanning;
    const networks = state === WifiScanState.Done ? [...SIM_SCAN] : [];
    return { version: 1, state, count: networks.length, seen: networks.length, networks };
  }

  /* --------------------------- the clock ---------------------------- */

  /** Apply every transition due by `nowMs`, in order. */
  private advance(nowMs: number): void {
    if (this.scanStartedAt != null && !this.scanDone && nowMs - this.scanStartedAt >= SIM_WIFI.SCAN_MS) {
      this.scanDone = true;
    }
    if (!this.attempt && this.testDueAt != null && nowMs >= this.testDueAt) {
      // wifipol::Scheduler::decide: with no SSID or no token the test stays
      // pending and nothing runs - exactly what the setup screen must survive.
      if (this.ssid != null && this.hasToken) {
        const startedAt = this.testDueAt;
        this.testDueAt = null;
        this.attempt = {
          startedAt,
          outcome: this.ssid === SIM_WIFI.MISSING_SSID ? UplinkResult.NoSsid
            : this.psk === SIM_WIFI.WRONG_PASSWORD ? UplinkResult.AuthFail
              : UplinkResult.Ok,
        };
      }
    }
    // A failure to associate ends at the end of Connecting; only a success uploads.
    const endAt = this.attempt
      ? this.attempt.startedAt + SIM_WIFI.CONNECT_MS + (this.attempt.outcome === UplinkResult.Ok ? SIM_WIFI.UPLOAD_MS : 0)
      : null;
    if (this.attempt && endAt != null && nowMs >= endAt) {
      const { startedAt, outcome } = this.attempt;
      this.attempt = null;
      this.result = outcome;
      this.lastAttemptEndAt = endAt;
      this.heapBefore = 81_234;
      this.heapMin = 30_112;
      this.durationDs = Math.round((endAt - startedAt) / 100);
      if (outcome === UplinkResult.Ok) {
        this.okCount++;
        this.consecutiveFails = 0;
        this.lastSuccessAt = endAt;
        this.lastHttp = 200;
        this.rssi = SIM_SCAN.find((n) => n.ssid === this.ssid)?.rssi ?? -61;
        this.ip = '192.168.1.87';
      } else {
        this.failCount++;
        this.consecutiveFails++;
        this.rssi = outcome === UplinkResult.NoSsid ? null : SIM_SCAN.find((n) => n.ssid === this.ssid)?.rssi ?? -61;
        this.ip = null;
      }
    }
  }
}
