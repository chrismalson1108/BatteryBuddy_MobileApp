/**
 * The WiFi setup flow, with everything it touches injected - the board
 * (sendCommand / readWifiLink / readWifiScan), the cloud (mintToken,
 * pushToCloud) and the clock - so every branch runs in jest with no radio
 * and no network (__tests__/wifiSetup.test.ts). app/wifi.tsx is a thin
 * screen over these three functions.
 *
 * Connect, in order (firmware docs/PLAN_WIFI_UPLINK.md section 5.3):
 *   0. refuse credentials the board would refuse (codec.argSetWifi) - before
 *      anything else, because...
 *   1. ...the board must publish GATT.WIFI, and...
 *   2. minting a token REVOKES the board's current one (lib/deviceUplink.ts).
 *      So nothing is minted until the credentials are known good and the
 *      board is known to take them, and the token goes to the board at once.
 *   3. SetUplinkToken, then SetWifi, back to back: the board debounces its
 *      test by 2 s, so one test covers both.
 *   4. poll GATT.WIFI until the test has run and finished (TEST_PENDING clear,
 *      not Connecting / Uploading, AND evidence an attempt happened since the
 *      commands went - see testFinished), or 45 s.
 *   5. the board's result, as a sentence (domain/wifiUplink.ts).
 *
 * ⚠️ THE PASSWORD IS NOT KEPT. It is turned into the SetWifi argument at step
 * 0, that buffer is zeroed as soon as the write returns, and no outcome or
 * progress event carries it. (A JS string cannot be wiped; the screen drops
 * its own copy when the flow starts. Nothing here logs, and nothing here
 * writes SQLite or app_events.)
 */

import { Command, UplinkResult, WifiLinkState, WifiScanState, type WifiLink, type WifiScan } from '../device/contract';
import { argSetWifi, argUplinkToken } from '../device/codec';
import { attemptInFlight, uplinkHoldText, uplinkResultText } from '../domain/wifiUplink';

/** How long Connect and Test again wait for the board's answer. */
export const WIFI_TEST_TIMEOUT_MS = 45_000;
/** How often the board is asked while waiting. */
export const WIFI_POLL_MS = 1_500;
/** How long a scan may take before the screen stops waiting. */
export const WIFI_SCAN_TIMEOUT_MS = 20_000;
/** A scan result is accepted without having seen "scanning" only after this long (see scanNetworks). */
export const WIFI_SCAN_MIN_MS = 6_000;
/** Consecutive failed reads after which the link is treated as gone. */
const MAX_READ_FAILURES = 3;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface WifiBoard {
  sendCommand(cmd: Command, arg?: Uint8Array): Promise<void>;
  readWifiLink(): Promise<WifiLink | null>;
}

export interface WifiClock {
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

export interface WifiSetupDeps extends WifiBoard, WifiClock {
  /** lib/deviceUplink.mintUplinkToken, or the simulator's stand-in. */
  mintToken(deviceId: string): Promise<string>;
  /**
   * store.pushToCloud: the board's `devices` row reaches the cloud on a push,
   * and the token function refuses a board it cannot find there. Tried once,
   * then minting is tried once more.
   */
  pushToCloud?(): Promise<void>;
  onProgress?(p: WifiProgress): void;
}

export type WifiStage = 'checking' | 'minting' | 'registering' | 'sending' | 'testing';

export interface WifiProgress {
  stage: WifiStage;
  message: string;
  link?: WifiLink | null;
}

export type WifiOutcome =
  | { kind: 'ok'; link: WifiLink; message: string }
  /** The board ran its test and reported a result other than Ok. */
  | { kind: 'failed'; link: WifiLink; result: UplinkResult; message: string }
  /** No answer in time: `link` is the last thing the board said. */
  | { kind: 'timeout'; link: WifiLink | null; message: string }
  /** Stopped before or while talking to the board; `stage` says where. */
  | { kind: 'refused'; stage: 'credentials' | 'no-wifi' | 'token' | 'send' | 'link-lost'; message: string; code?: string };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Has the attempt the app asked for run and finished?
 *
 * ⚠️ "NOT PENDING AND NOT CONNECTING" IS NOT ENOUGH ON ITS OWN. The board
 * applies a command on its next loop pass and debounces the test by 2 s, so
 * the first read after SetWifi can show the PREVIOUS attempt's result with
 * nothing pending yet - and reporting that as this test's answer would tell
 * someone with a wrong password that it worked. So it also needs evidence:
 * the test was seen pending or running, or the boot's attempt counters
 * moved, or the last attempt is younger than the commands.
 */
export function testFinished(
  link: WifiLink, baseline: WifiLink, ctx: { seenActive: boolean; sinceSentS: number; sinceBaselineS: number },
): boolean {
  if (attemptInFlight(link)) return false;
  if (ctx.seenActive) return true;
  if (link.okCount + link.failCount !== baseline.okCount + baseline.failCount) return true;
  if (link.lastAttemptAgeS == null) return false;
  if (baseline.lastAttemptAgeS == null) return true;
  // The old attempt has aged by the time since the baseline read; a new one is younger than that, with slack
  // for whole-second rounding on the board.
  return link.lastAttemptAgeS + 2 < baseline.lastAttemptAgeS + ctx.sinceBaselineS
    && link.lastAttemptAgeS <= ctx.sinceSentS + 1;
}

function outcomeOf(link: WifiLink): WifiOutcome {
  if (link.result === UplinkResult.Ok) {
    return { kind: 'ok', link, message: 'Connected. The monitor sent a snapshot to the cloud.' };
  }
  return { kind: 'failed', link, result: link.result, message: uplinkResultText(link.result, link.lastHttp) };
}

function timeoutMessage(last: WifiLink | null): string {
  const tail = ' It keeps trying on its own schedule; this screen and the vehicle page will show when it gets through.';
  if (!last) return `The monitor did not answer within ${WIFI_TEST_TIMEOUT_MS / 1000} s.${tail}`;
  if (!last.tokenSet) return 'The monitor did not keep the cloud token, so it cannot test. Run setup again.';
  if (!last.ssidSet) return 'The monitor did not keep the network name and password, so it cannot test. Run setup again.';
  const hold = uplinkHoldText(last.hold);
  if (hold) return `The monitor has not run its test yet: ${hold}${tail}`;
  return `The monitor did not finish its test within ${WIFI_TEST_TIMEOUT_MS / 1000} s.${tail}`;
}

/**
 * Wait for the test the app just asked for. `baseline` is GATT.WIFI read
 * before the commands went; `sentAt` is when they did.
 */
async function awaitTest(
  board: WifiBoard & WifiClock, baseline: WifiLink, baselineAt: number, sentAt: number,
  onProgress?: (p: WifiProgress) => void,
): Promise<WifiOutcome> {
  const sleep = board.sleep ?? defaultSleep;
  const now = board.now ?? Date.now;
  let last: WifiLink | null = null;
  let seenActive = false;
  let failures = 0;
  while (now() - sentAt < WIFI_TEST_TIMEOUT_MS) {
    await sleep(WIFI_POLL_MS);
    let link: WifiLink | null;
    try {
      link = await board.readWifiLink();
      failures = 0;
    } catch (e) {
      if (++failures >= MAX_READ_FAILURES) {
        return { kind: 'refused', stage: 'link-lost',
          message: `Lost touch with the monitor while it was testing (${errText(e)}). Reconnect and use Test again.` };
      }
      continue;
    }
    if (!link) {
      return { kind: 'refused', stage: 'link-lost', message: 'The monitor stopped reporting WiFi while it was testing. Reconnect and check its firmware.' };
    }
    last = link;
    onProgress?.({ stage: 'testing', link, message: testingMessage(link) });
    if (attemptInFlight(link)) { seenActive = true; continue; }
    const t = now();
    if (testFinished(link, baseline, { seenActive, sinceSentS: (t - sentAt) / 1000, sinceBaselineS: (t - baselineAt) / 1000 })) {
      return outcomeOf(link);
    }
  }
  return { kind: 'timeout', link: last, message: timeoutMessage(last) };
}

function testingMessage(link: WifiLink): string {
  const hold = uplinkHoldText(link.hold);
  if (hold && link.testPending) return `Waiting to test: ${hold}`;
  switch (link.state) {
    case WifiLinkState.Connecting: return 'Joining the network…';
    case WifiLinkState.Uploading: return 'Sending a test snapshot to the cloud…';
    default: return link.testPending ? 'The monitor is about to test…' : 'Waiting for the monitor…';
  }
}

/** Steps 0-5 above. Never throws: every failure is an outcome with a sentence. */
export async function runWifiSetup(
  deviceId: string, creds: { ssid: string; psk: string }, deps: WifiSetupDeps,
): Promise<WifiOutcome> {
  const now = deps.now ?? Date.now;
  const progress = (stage: WifiStage, message: string, link?: WifiLink | null) => deps.onProgress?.({ stage, message, link });

  // 0. The board's own rules, before anything is minted or sent.
  let wifiArg: Uint8Array;
  try {
    wifiArg = argSetWifi(creds.ssid, creds.psk);
  } catch (e) {
    return { kind: 'refused', stage: 'credentials', message: errText(e) };
  }
  let tokenArg: Uint8Array | null = null;
  try {
    // 1. The board must take WiFi at all.
    progress('checking', 'Checking the monitor…');
    let baseline: WifiLink | null;
    try {
      baseline = await deps.readWifiLink();
    } catch (e) {
      return { kind: 'refused', stage: 'send', message: `Could not read the monitor's WiFi state: ${errText(e)}` };
    }
    if (!baseline) {
      return { kind: 'refused', stage: 'no-wifi', message: "This monitor's firmware has no WiFi. Nothing was changed." };
    }
    const baselineAt = now();

    // 2. Mint - and only now, since it revokes the board's current token.
    progress('minting', 'Registering the monitor with the cloud…', baseline);
    let token: string;
    try {
      token = await deps.mintToken(deviceId);
    } catch (e: any) {
      if (e?.code === 'device_not_found' && deps.pushToCloud) {
        progress('registering', 'Saving the monitor to your account first…', baseline);
        try { await deps.pushToCloud(); } catch { /* store.pushToCloud never throws; a stand-in might */ }
        try {
          token = await deps.mintToken(deviceId);
        } catch (e2: any) {
          return { kind: 'refused', stage: 'token', message: errText(e2), code: e2?.code };
        }
      } else {
        return { kind: 'refused', stage: 'token', message: errText(e), code: e?.code };
      }
    }
    try {
      tokenArg = argUplinkToken(token);
    } catch (e) {
      return { kind: 'refused', stage: 'token', message: errText(e) };
    }

    // 3. Token, then credentials, back to back.
    progress('sending', 'Sending the settings to the monitor…', baseline);
    try {
      await deps.sendCommand(Command.SetUplinkToken, tokenArg);
      await deps.sendCommand(Command.SetWifi, wifiArg);
    } catch (e) {
      return { kind: 'refused', stage: 'send',
        message: `Could not send the settings to the monitor (${errText(e)}). Move the phone closer and try again.` };
    }
    const sentAt = now();
    progress('testing', 'Waiting for the monitor to test the connection…', baseline);

    // 4-5.
    return await awaitTest(deps, baseline, baselineAt, sentAt, deps.onProgress);
  } finally {
    // ⚠️ THE ARGUMENT BUFFERS HOLD THE PASSWORD AND THE TOKEN IN CLEAR. The
    // BLE write has base64-encoded its own copy by the time it returns.
    wifiArg.fill(0);
    tokenArg?.fill(0);
  }
}

/** "Test again": one attempt now (Command.WifiTestNow), then the same wait. Never throws. */
export async function testWifiNow(board: WifiBoard & WifiClock, onProgress?: (p: WifiProgress) => void): Promise<WifiOutcome> {
  const now = board.now ?? Date.now;
  let baseline: WifiLink | null;
  try {
    baseline = await board.readWifiLink();
  } catch (e) {
    return { kind: 'refused', stage: 'send', message: `Could not read the monitor's WiFi state: ${errText(e)}` };
  }
  if (!baseline) return { kind: 'refused', stage: 'no-wifi', message: "This monitor's firmware has no WiFi." };
  const baselineAt = now();
  try {
    await board.sendCommand(Command.WifiTestNow);
  } catch (e) {
    return { kind: 'refused', stage: 'send', message: `Could not ask the monitor to test (${errText(e)}).` };
  }
  onProgress?.({ stage: 'testing', link: baseline, message: 'Waiting for the monitor to test the connection…' });
  return awaitTest(board, baseline, baselineAt, now(), onProgress);
}

export type ScanOutcome =
  | { kind: 'done'; scan: WifiScan }
  | { kind: 'failed'; scan: WifiScan; message: string }
  | { kind: 'timeout'; scan: WifiScan | null; message: string }
  | { kind: 'refused'; message: string };

/**
 * Ask the BOARD what it hears (StartWifiProv), and wait for GATT.WIFI_SCAN.
 *
 * ⚠️ THE PREVIOUS SCAN IS STILL ON THE CHARACTERISTIC until the board starts
 * the new one on its next loop pass, so a "done" read straight after the
 * command can be the last scan's. A result is accepted once this scan was
 * seen running, or after WIFI_SCAN_MIN_MS (longer than a missed "scanning"
 * window could be).
 */
export async function scanNetworks(
  board: { sendCommand: WifiBoard['sendCommand']; readWifiScan(): Promise<WifiScan | null> } & WifiClock,
): Promise<ScanOutcome> {
  const sleep = board.sleep ?? defaultSleep;
  const now = board.now ?? Date.now;
  try {
    await board.sendCommand(Command.StartWifiProv);
  } catch (e) {
    return { kind: 'refused', message: `Could not ask the monitor to scan (${errText(e)}).` };
  }
  const sentAt = now();
  let last: WifiScan | null = null;
  let seenScanning = false;
  let failures = 0;
  while (now() - sentAt < WIFI_SCAN_TIMEOUT_MS) {
    await sleep(1_000);
    let s: WifiScan | null;
    try {
      s = await board.readWifiScan();
      failures = 0;
    } catch (e) {
      if (++failures >= MAX_READ_FAILURES) return { kind: 'refused', message: `Lost touch with the monitor while it scanned (${errText(e)}).` };
      continue;
    }
    if (!s) return { kind: 'refused', message: "This monitor's firmware has no WiFi." };
    last = s;
    if (s.state === WifiScanState.Scanning) { seenScanning = true; continue; }
    const settled = seenScanning || now() - sentAt >= WIFI_SCAN_MIN_MS;
    if (!settled) continue;
    if (s.state === WifiScanState.Done) return { kind: 'done', scan: s };
    if (s.state === WifiScanState.Failed) {
      return { kind: 'failed', scan: s, message: 'The monitor could not scan just now (it may be busy or short of memory). Try again.' };
    }
  }
  return { kind: 'timeout', scan: last, message: 'The monitor did not finish scanning in time. Try again.' };
}

/**
 * The simulator's stand-in for mintUplinkToken.
 *
 * ⚠️ SIMULATOR ONLY. A simulated board never reaches the cloud - its rows are
 * never pushed (sync.pushableDevices refuses transport 'sim'), so the real
 * function would refuse it as device_not_found every time. This hands the sim
 * board 32 random, non-zero bytes so the setup screen can be walked end to
 * end; nothing is stored anywhere. Math.random is fine for a token nobody
 * will ever present to a server.
 */
export async function simulatorToken(): Promise<string> {
  let hex = '';
  for (let i = 0; i < 32; i++) hex += Math.floor(1 + Math.random() * 255).toString(16).padStart(2, '0');
  return hex;
}
