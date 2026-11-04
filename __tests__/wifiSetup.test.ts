/**
 * The WiFi setup flow (src/lib/wifiSetup.ts) against the simulated wifi16
 * board's state machine (src/device/simWifi.ts), on a virtual clock - every
 * frame still goes through the real 84-byte codec - plus scripted boards for
 * the cases the simulator never produces.
 *
 * What is pinned:
 *   - ORDER: credentials checked, board checked, THEN mint (it revokes the
 *     board's current token), then SetUplinkToken, then SetWifi;
 *   - the wait ends on the board's OWN result, Ok or otherwise, and never on a
 *     previous attempt's result still sitting on the characteristic;
 *   - the password is not kept: not in any outcome or progress event, and the
 *     argument buffer that carried it is zeroed once the write returns.
 */
import { Command, UplinkResult, WifiLinkState, WifiScanState, type WifiLink, type WifiScan } from '../src/device/contract';
import {
  decodeWifiLink, decodeWifiScan, encodeWifiLink, encodeWifiScan, utf8Encode,
} from '../src/device/codec';
import { SimWifi, SIM_SCAN, SIM_WIFI } from '../src/device/simWifi';
import { SimTransport } from '../src/device/simTransport';
import {
  WIFI_SCAN_MIN_MS, WIFI_TEST_TIMEOUT_MS, runWifiSetup, scanNetworks, simulatorToken, testFinished, testWifiNow,
  type WifiProgress,
} from '../src/lib/wifiSetup';
import FW from './fixtures/firmware_vectors.json';

const DEV = 'aabbcc0a0b0c';
const TOKEN = 'a5'.repeat(32);
const unhex = (h: string) => Uint8Array.from((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));

/** A virtual clock: sleep advances it, nothing waits. */
function clock(start = 1_800_000_000_000) {
  const c = { t: start, now: () => c.t, sleep: async (ms: number) => { c.t += ms; } };
  return c;
}

interface Sent { cmd: Command; arg: Uint8Array | undefined; atCall: number[] | null }

/** The simulated wifi16 board, reached through the codec, on a virtual clock. */
function simBoard(c = clock(), wifi = new SimWifi()) {
  const sent: Sent[] = [];
  const journal: string[] = [];
  const board = {
    wifi, sent, journal, clock: c,
    now: c.now,
    sleep: c.sleep,
    async sendCommand(cmd: Command, arg?: Uint8Array) {
      journal.push(`cmd:${cmd}`);
      sent.push({ cmd, arg, atCall: arg ? [...arg] : null });
      switch (cmd) {
        case Command.StartWifiProv: wifi.startScan(c.t); break;
        case Command.SetWifi: wifi.setCredentials(arg!, c.t); break;
        case Command.SetUplinkToken: wifi.setToken(arg!, c.t); break;
        case Command.WifiTestNow: wifi.testNow(c.t); break;
        case Command.ForgetWifi: wifi.forget(c.t); break;
        default: break;
      }
    },
    async readWifiLink(): Promise<WifiLink | null> {
      journal.push('read');
      return decodeWifiLink(encodeWifiLink(wifi.link(c.t)));
    },
    async readWifiScan(): Promise<WifiScan | null> {
      const s = wifi.scan(c.t);
      return decodeWifiScan(encodeWifiScan(s.state, s.networks, s.seen));
    },
  };
  return board;
}

function deps(board: ReturnType<typeof simBoard>, over: Partial<Parameters<typeof runWifiSetup>[2]> = {}) {
  const progress: WifiProgress[] = [];
  const mintToken = jest.fn(async (id: string) => { board.journal.push(`mint:${id}`); return TOKEN; });
  return {
    progress,
    mintToken,
    d: { ...board, mintToken, onProgress: (p: WifiProgress) => progress.push(p), ...over },
  };
}

describe('Connect: the order, and the board\'s own answer', () => {
  test('read the board, mint, SetUplinkToken, SetWifi - in that order - then wait for Ok', async () => {
    const b = simBoard();
    const { d, mintToken, progress } = deps(b);
    const out = await runWifiSetup(DEV, { ssid: 'Garage WiFi', psk: 'correct horse' }, d);

    expect(out.kind).toBe('ok');
    expect(mintToken).toHaveBeenCalledWith(DEV);
    // One read of the board, the mint, the two commands - nothing in between - then the polling reads.
    expect(b.journal.slice(0, 4)).toEqual(['read', `mint:${DEV}`, `cmd:${Command.SetUplinkToken}`, `cmd:${Command.SetWifi}`]);
    expect(b.journal.slice(4).every((j) => j === 'read')).toBe(true);
    // The token went as its 32 raw bytes; the credentials as argSetWifi lays them out.
    expect(b.sent[0].atCall).toEqual([...unhex(TOKEN)]);
    expect(b.sent[1].atCall).toEqual([11, ...utf8Encode('Garage WiFi'), 13, ...utf8Encode('correct horse')]);
    if (out.kind !== 'ok') return;
    expect(out.link.result).toBe(UplinkResult.Ok);
    expect(out.link.ssid).toBe('Garage WiFi');
    expect(out.link.okCount).toBe(1);
    expect(progress.map((p) => p.stage)).toEqual(expect.arrayContaining(['checking', 'minting', 'sending', 'testing']));
  });

  test('a wrong password ends AuthFail, explained', async () => {
    const b = simBoard();
    const out = await runWifiSetup(DEV, { ssid: 'Garage WiFi', psk: SIM_WIFI.WRONG_PASSWORD }, deps(b).d);
    expect(out.kind).toBe('failed');
    if (out.kind !== 'failed') return;
    expect(out.result).toBe(UplinkResult.AuthFail);
    expect(out.message).toMatch(/^Wrong password/);
    expect(out.link.failCount).toBe(1);
  });

  test('a network the board cannot hear ends NoSsid, in words', async () => {
    const out = await runWifiSetup(DEV, { ssid: SIM_WIFI.MISSING_SSID, psk: 'password1' }, deps(simBoard()).d);
    expect(out.kind === 'failed' && out.message).toMatch(/can't hear that network/);
  });

  test('the board never storing the token: no test can run, and the timeout says why', async () => {
    const b = simBoard();
    const { d } = deps(b);
    const dropToken = { ...d, sendCommand: async (cmd: Command, arg?: Uint8Array) => { if (cmd !== Command.SetUplinkToken) await b.sendCommand(cmd, arg); } };
    const t0 = b.clock.t;
    const out = await runWifiSetup(DEV, { ssid: 'Garage WiFi', psk: 'password1' }, dropToken);
    expect(out.kind).toBe('timeout');
    expect(out.message).toMatch(/did not keep the cloud token/);
    expect(b.clock.t - t0).toBeGreaterThanOrEqual(WIFI_TEST_TIMEOUT_MS);
  });
});

describe('the wait never reports a PREVIOUS attempt\'s result', () => {
  /** A board frozen on the firmware's own wifiLinkOk golden: Idle, last result Ok, 125 s ago. */
  function frozenOkBoard(c = clock()) {
    const golden = decodeWifiLink(unhex((FW.vectors as any).wifiLinkOk.hex));
    const t0 = c.t;
    return {
      now: c.now, sleep: c.sleep, clock: c,
      sendCommand: jest.fn(async () => {}),
      // Its ages advance with the clock, as a real idle board's do; nothing else moves.
      readWifiLink: async () => ({ ...golden, lastAttemptAgeS: 125 + Math.floor((c.t - t0) / 1000), lastSuccessAgeS: 125 + Math.floor((c.t - t0) / 1000) }),
    };
  }

  test('"Idle, last result Ok" left over from before is NOT this test passing', async () => {
    const b = frozenOkBoard();
    const out = await runWifiSetup(DEV, { ssid: 'ImpulseLab', psk: 'definitely-wrong' }, { ...b, mintToken: async () => TOKEN });
    expect(out.kind).toBe('timeout');
  });

  test('testFinished needs evidence: pending/running seen, counters moved, or a younger attempt', () => {
    const base = decodeWifiLink(unhex((FW.vectors as any).wifiLinkOk.hex));
    const ctx = { seenActive: false, sinceSentS: 3, sinceBaselineS: 4 };
    // Same attempt, aged 4 s: not finished.
    expect(testFinished({ ...base, lastAttemptAgeS: 129 }, base, ctx)).toBe(false);
    // Seen pending or running before: finished once idle.
    expect(testFinished(base, base, { ...ctx, seenActive: true })).toBe(true);
    // Still pending: never finished, whatever else.
    expect(testFinished({ ...base, testPending: true, okCount: 9 }, base, { ...ctx, seenActive: true })).toBe(false);
    expect(testFinished({ ...base, state: WifiLinkState.Connecting }, base, { ...ctx, seenActive: true })).toBe(false);
    // Counters moved.
    expect(testFinished({ ...base, failCount: base.failCount + 1 }, base, ctx)).toBe(true);
    // A younger attempt than the commands.
    expect(testFinished({ ...base, lastAttemptAgeS: 1 }, base, ctx)).toBe(true);
    // No attempt before (a fresh boot) and one now.
    const fresh = { ...base, lastAttemptAgeS: null, okCount: 0, failCount: 0 };
    expect(testFinished({ ...fresh, lastAttemptAgeS: 2 }, fresh, ctx)).toBe(true);
    expect(testFinished(fresh, fresh, ctx)).toBe(false);
  });
});

describe('the password is not kept', () => {
  test('no outcome or progress event carries it, and the buffer that did is zeroed after the write', async () => {
    const psk = 'Sup3r-Secret-Passphrase';
    const b = simBoard();
    const { d, progress } = deps(b);
    const out = await runWifiSetup(DEV, { ssid: 'Garage WiFi', psk }, d);
    expect(out.kind).toBe('ok');
    expect(JSON.stringify(out)).not.toContain(psk);
    expect(JSON.stringify(progress)).not.toContain(psk);
    const setWifi = b.sent.find((s) => s.cmd === Command.SetWifi)!;
    // What reached the board had it...
    expect(String.fromCharCode(...setWifi.atCall!)).toContain(psk);
    // ...and the buffer it travelled in is all zeros now; so is the token's.
    expect([...setWifi.arg!].every((x) => x === 0)).toBe(true);
    expect([...b.sent.find((s) => s.cmd === Command.SetUplinkToken)!.arg!].every((x) => x === 0)).toBe(true);
  });

  test('zeroed on a failure path too (the send fails)', async () => {
    const b = simBoard();
    const args: Uint8Array[] = [];
    const out = await runWifiSetup(DEV, { ssid: 'Garage WiFi', psk: 'password1' }, {
      ...deps(b).d,
      sendCommand: async (cmd: Command, arg?: Uint8Array) => {
        if (arg) args.push(arg);
        if (cmd === Command.SetWifi) throw new Error('write timed out');
      },
    });
    expect(out).toMatchObject({ kind: 'refused', stage: 'send' });
    expect(out.message).toMatch(/write timed out/);
    for (const a of args) expect([...a].every((x) => x === 0)).toBe(true);
  });
});

describe('refusals happen BEFORE a token is minted (minting revokes the board\'s current one)', () => {
  test('credentials the board would refuse: nothing minted, nothing sent', async () => {
    const b = simBoard();
    const { d, mintToken } = deps(b);
    const out = await runWifiSetup(DEV, { ssid: 'Garage WiFi', psk: 'short' }, d);
    expect(out).toMatchObject({ kind: 'refused', stage: 'credentials' });
    expect(out.message).toMatch(/8 to 63 characters/);
    expect(mintToken).not.toHaveBeenCalled();
    expect(b.sent).toEqual([]);
  });

  test('a board with no WiFi (a 4 MB build): nothing minted, nothing sent', async () => {
    const b = simBoard();
    const { d, mintToken } = deps(b, { readWifiLink: async () => null });
    const out = await runWifiSetup(DEV, { ssid: 'Garage WiFi', psk: 'password1' }, d);
    expect(out).toMatchObject({ kind: 'refused', stage: 'no-wifi' });
    expect(mintToken).not.toHaveBeenCalled();
    expect(b.sent).toEqual([]);
  });

  test('a minting failure leaves the board untouched', async () => {
    const b = simBoard();
    const err = Object.assign(new Error('Could not reach the cloud.'), { code: 'network' });
    const out = await runWifiSetup(DEV, { ssid: 'Garage WiFi', psk: 'password1' }, deps(b, { mintToken: async () => { throw err; } }).d);
    expect(out).toMatchObject({ kind: 'refused', stage: 'token', code: 'network', message: 'Could not reach the cloud.' });
    expect(b.sent).toEqual([]);
  });

  test('device_not_found: push the board to the cloud once, mint once more, carry on', async () => {
    const b = simBoard();
    const notFound = Object.assign(new Error('not saved to your account'), { code: 'device_not_found' });
    const mint = jest.fn().mockRejectedValueOnce(notFound).mockResolvedValueOnce(TOKEN);
    const push = jest.fn(async () => {});
    const out = await runWifiSetup(DEV, { ssid: 'Garage WiFi', psk: 'password1' }, { ...deps(b).d, mintToken: mint, pushToCloud: push });
    expect(push).toHaveBeenCalledTimes(1);
    expect(mint).toHaveBeenCalledTimes(2);
    expect(out.kind).toBe('ok');
  });

  test('device_not_found twice: refused with the function\'s sentence, board untouched', async () => {
    const b = simBoard();
    const notFound = Object.assign(new Error('This monitor is not saved to your account in the cloud yet.'), { code: 'device_not_found' });
    const out = await runWifiSetup(DEV, { ssid: 'Garage WiFi', psk: 'password1' },
      { ...deps(b).d, mintToken: async () => { throw notFound; }, pushToCloud: async () => {} });
    expect(out).toMatchObject({ kind: 'refused', stage: 'token', code: 'device_not_found' });
    expect(b.sent).toEqual([]);
  });
});

describe('losing the board mid-test', () => {
  test('three failed reads in a row: link-lost, not a timeout', async () => {
    const b = simBoard();
    let reads = 0;
    const out = await runWifiSetup(DEV, { ssid: 'Garage WiFi', psk: 'password1' }, {
      ...deps(b).d,
      readWifiLink: async () => { if (reads++ === 0) return b.readWifiLink(); throw new Error('Not connected'); },
    });
    expect(out).toMatchObject({ kind: 'refused', stage: 'link-lost' });
    expect(out.message).toMatch(/Not connected/);
  });
});

describe('Test again and Scan', () => {
  test('Test again on a configured board: WifiTestNow, then Ok', async () => {
    const b = simBoard();
    await runWifiSetup(DEV, { ssid: 'Garage WiFi', psk: 'password1' }, deps(b).d);
    b.sent.length = 0;
    const out = await testWifiNow(b);
    expect(b.sent.map((s) => s.cmd)).toEqual([Command.WifiTestNow]);
    expect(out.kind).toBe('ok');
    if (out.kind === 'ok') expect(out.link.okCount).toBe(2);
  });

  test('Scan: StartWifiProv, then the networks the BOARD heard', async () => {
    const b = simBoard();
    const out = await scanNetworks(b);
    expect(b.sent.map((s) => s.cmd)).toEqual([Command.StartWifiProv]);
    expect(out.kind).toBe('done');
    if (out.kind === 'done') expect(out.scan.networks.map((n) => n.ssid)).toEqual(SIM_SCAN.map((n) => n.ssid));
  });

  test('Scan: a previous scan still on the characteristic is not taken for this one too early', async () => {
    const c = clock();
    const old: WifiScan = { version: 1, state: WifiScanState.Done, count: 1, seen: 1, networks: [{ rssi: -50, auth: 3, ssid: 'Old' }] };
    const reads: number[] = [];
    const out = await scanNetworks({
      now: c.now, sleep: c.sleep,
      sendCommand: async () => {},
      readWifiScan: async () => { reads.push(c.t); return old; },   // never shows "scanning"
    });
    expect(out.kind).toBe('done');
    // Accepted only once WIFI_SCAN_MIN_MS had passed, not on the first read.
    expect(reads.length).toBeGreaterThan(1);
    expect(reads[reads.length - 1] - reads[0]).toBeGreaterThanOrEqual(WIFI_SCAN_MIN_MS - 1000);
  });

  test('ForgetWifi on the simulated board: back to Unconfigured', async () => {
    const b = simBoard();
    await runWifiSetup(DEV, { ssid: 'Garage WiFi', psk: 'password1' }, deps(b).d);
    await b.sendCommand(Command.ForgetWifi);
    const l = (await b.readWifiLink())!;
    expect([l.state, l.ssidSet, l.tokenSet, l.ssid]).toEqual([WifiLinkState.Unconfigured, false, false, '']);
  });
});

describe('end to end on the real SimTransport (real timers, faked)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  async function drive<T>(p: Promise<T>): Promise<T> {
    let done = false;
    let value: T;
    p.then((v) => { done = true; value = v; });
    for (let i = 0; i < 400 && !done; i++) await jest.advanceTimersByTimeAsync(250);
    expect(done).toBe(true);
    return value!;
  }

  test('a wifi16 sim board is set up through the transport, with the simulator\'s own token', async () => {
    const tr = new SimTransport({ seedHistory: false, wifi16: true });
    const out = await drive(runWifiSetup(DEV, { ssid: 'ImpulseLab', psk: 'password1' }, {
      sendCommand: (c, a) => tr.sendCommand(c, a), readWifiLink: () => tr.readWifiLink(), mintToken: simulatorToken,
    }));
    expect(out.kind).toBe('ok');
    if (out.kind === 'ok') expect([out.link.ssid, out.link.rssi]).toEqual(['ImpulseLab', -66]);
  });

  test('a 4 MB sim board has no WiFi, and the opcodes do nothing to it', async () => {
    const tr = new SimTransport({ seedHistory: false });
    expect(await drive(tr.readWifiLink())).toBeNull();
    expect(await drive(tr.readWifiScan())).toBeNull();
    const before = await drive(tr.readStatus());
    await drive(tr.sendCommand(Command.SetWifi, Uint8Array.from([1, 0x41, 0])));
    expect(await drive(tr.readStatus())).toEqual(before);
  });
});
