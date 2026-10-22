/**
 * The WiFi uplink's half of the BLE contract (firmware 0.35.0, wifi16 build):
 * GATT.WIFI (84 B), GATT.WIFI_SCAN (184 B), and the SetWifi / SetUplinkToken
 * arguments.
 *
 * ⚠️ THE GOLDENS ARE THE FIRMWARE'S, NOT OURS. wifiLinkOk, wifiLinkUnconfigured
 * and wifiScan3 in fixtures/firmware_vectors.json were EMITTED by the
 * firmware's packWifiLink / packWifiScan (lib/Ble/src/BleWire.h) and its
 * test/wire_vectors.cpp asserts the identical literals. So decoding them pins
 * the app to the board, and re-encoding them byte for byte pins the simulator's
 * encoders to the board too - a moved offset on either side fails here.
 */
import FW from './fixtures/firmware_vectors.json';
import {
  GATT, SIZE, UplinkHold, UplinkResult, WIFI_AUTH_LABEL, WifiLinkFlag, WifiLinkState, WifiScanState, WifiVariant,
} from '../src/device/contract';
import {
  ContractError, argSetWifi, argUplinkToken, crc16, decodeStatus, decodeWifiLink, decodeWifiScan, encodeWifiLink,
  encodeWifiScan, ipv4FromWire, parseSetWifiArg, utf8Decode, utf8Encode,
} from '../src/device/codec';

const V = FW.vectors as unknown as Record<string, { hex: string; fields: any }>;
const unhex = (h: string) => Uint8Array.from((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
/** Re-seal a frame after a test edits a byte, so the CRC is not what fails. */
const reseal = (b: Uint8Array) => {
  const c = crc16(b, 0, b.length - 2);
  b[b.length - 2] = c & 0xff; b[b.length - 1] = c >> 8;
  return b;
};

describe('GATT, sizes and enums match the firmware (BleWire.h, WifiPolicy.h)', () => {
  it('two new characteristics, b0a7000c and b0a7000d, and their sizes', () => {
    expect(GATT.WIFI).toBe('b0a7000c-9e1f-4b3a-8c2d-1f4e5a6b7c8d');
    expect(GATT.WIFI_SCAN).toBe('b0a7000d-9e1f-4b3a-8c2d-1f4e5a6b7c8d');
    expect(SIZE.WIFI_LINK).toBe(84);
    expect(SIZE.WIFI_SCAN).toBe(184);
    // No other characteristic was given either UUID.
    const uuids = Object.values(GATT);
    expect(new Set(uuids).size).toBe(uuids.length);
  });

  const numeric = (e: Record<string, unknown>) => Object.fromEntries(Object.entries(e).filter(([, v]) => typeof v === 'number'));

  it('wifipol::State, Result and Hold, every value', () => {
    expect(numeric(WifiLinkState)).toEqual({
      Unconfigured: 0, Idle: 1, Scanning: 2, Connecting: 3, Uploading: 4, Held: 5, AuthRejected: 6,
    });
    expect(numeric(UplinkResult)).toEqual({
      None: 0, Ok: 1, NoSsid: 2, AuthFail: 3, ConnectTimeout: 4, DnsFail: 5, TlsFail: 6, HttpError: 7, Timeout: 8,
      LowMemory: 9, TokenRejected: 10, Aborted: 11,
    });
    expect(numeric(UplinkHold)).toEqual({ None: 0, Ble: 1, Ota: 2, Crank: 3, LowBattery: 4, LowMemory: 5, Bulk: 6 });
    expect(numeric(WifiScanState)).toEqual({ Never: 0, Scanning: 1, Done: 2, Failed: 3 });
  });

  it('WLF_* flag bits and the wifi16 variant', () => {
    expect({ ...WifiLinkFlag }).toEqual({
      SSID_SET: 0x01, TOKEN_SET: 0x02, TEST_PENDING: 0x04, SCAN_READY: 0x08, ASSOCIATED: 0x10, UPLINK_BUILD: 0x20,
    });
    expect(WifiVariant.WIFI16).toBe(1);
  });

  it('wifi_auth_mode_t labels 0-8', () => {
    expect(Object.keys(WIFI_AUTH_LABEL).map(Number)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(WIFI_AUTH_LABEL[0]).toBe('open');
  });
});

describe('GATT.WIFI decodes the firmware goldens', () => {
  it('wifiLinkOk: every field', () => {
    expect(decodeWifiLink(unhex(V.wifiLinkOk.hex))).toEqual({
      version: 1,
      variant: 1,
      state: WifiLinkState.Idle,
      result: UplinkResult.Ok,
      flags: 0x23,
      ssidSet: true, tokenSet: true, testPending: false, scanReady: false, associated: false, uplinkBuild: true,
      rssi: -63,
      lastHttp: 200,
      lastAttemptAgeS: 125,
      lastSuccessAgeS: 125,
      okCount: 7,
      failCount: 2,
      consecutiveFails: 0,
      nextAttemptInS: 775,
      ip: '192.168.1.87',
      appSlotBytes: 3145728,
      heapBefore: 81234,
      heapMin: 30112,
      lastDurationDs: 52,
      hold: UplinkHold.None,
      ssid: 'ImpulseLab',
    });
  });

  it('the fixture\'s own field list agrees with the decode', () => {
    const d = decodeWifiLink(unhex(V.wifiLinkOk.hex));
    expect(d).toMatchObject(V.wifiLinkOk.fields);
    expect(decodeWifiLink(unhex(V.wifiLinkUnconfigured.hex))).toMatchObject(V.wifiLinkUnconfigured.fields);
  });

  it('wifiLinkUnconfigured: "not this boot" and "none" are null, never 4294967295 s or 0', () => {
    const d = decodeWifiLink(unhex(V.wifiLinkUnconfigured.hex));
    expect(d.state).toBe(WifiLinkState.Unconfigured);
    expect(d.result).toBe(UplinkResult.None);
    expect(d.flags).toBe(0x20);
    expect([d.ssidSet, d.tokenSet, d.uplinkBuild]).toEqual([false, false, true]);
    expect([d.lastAttemptAgeS, d.lastSuccessAgeS, d.nextAttemptInS]).toEqual([null, null, null]);
    expect([d.rssi, d.lastHttp, d.ip, d.heapBefore, d.heapMin]).toEqual([null, null, null, null, null]);
    expect(d.appSlotBytes).toBe(3145728);
    expect(d.ssid).toBe('');
  });

  it('re-encodes both goldens BYTE FOR BYTE (the simulator speaks the board\'s exact frame)', () => {
    for (const name of ['wifiLinkOk', 'wifiLinkUnconfigured']) {
      expect([name, hex(encodeWifiLink(decodeWifiLink(unhex(V[name].hex))))]).toEqual([name, V[name].hex]);
    }
  });

  it('a corrupted byte is a CRC failure, not a plausible number', () => {
    const b = unhex(V.wifiLinkOk.hex);
    b[16] ^= 0x01;   // okCount 7 -> 6
    expect(() => decodeWifiLink(b)).toThrow(ContractError);
    expect(() => decodeWifiLink(b)).toThrow(/CRC mismatch/);
  });

  it('a short frame throws', () => {
    expect(() => decodeWifiLink(unhex(V.wifiLinkOk.hex).subarray(0, 83))).toThrow(/expected 84 bytes/);
  });

  it('a version other than 1 throws ("update the app") rather than reading a new layout at old offsets', () => {
    const b = unhex(V.wifiLinkOk.hex);
    b[0] = 2;
    expect(() => decodeWifiLink(reseal(b))).toThrow(/version 2 .*Update the app/);
  });

  it('an SSID length over 32 is clamped, never read into the reserved bytes', () => {
    const b = unhex(V.wifiLinkOk.hex);
    b[47] = 40;
    b[80] = 0x41;   // a reserved byte the over-long length would reach
    const s = decodeWifiLink(reseal(b)).ssid;
    // Exactly bytes 48-79: the name and its zero padding, never byte 80.
    expect(s.length).toBe(32);
    expect(s).toBe('ImpulseLab' + '\u0000'.repeat(22));
  });

  it('the IPv4 helper keeps Status\'s byte order: first octet in the LOW byte', () => {
    expect(ipv4FromWire(0x5701a8c0)).toBe('192.168.1.87');
    expect(ipv4FromWire(0)).toBeNull();
    // Status still decodes its golden exactly as before the helper moved.
    const s = decodeStatus(unhex(V.statusReset6.hex));
    expect(s.ip).toBeNull();
  });

  it('a UTF-8 SSID survives the round trip', () => {
    const base = decodeWifiLink(unhex(V.wifiLinkOk.hex));
    const out = decodeWifiLink(encodeWifiLink({ ...base, ssid: 'Café Señor' }));
    expect(out.ssid).toBe('Café Señor');
  });
});

describe('GATT.WIFI_SCAN decodes the firmware golden', () => {
  it('wifiScan3 is 184 bytes and decodes to the three networks, UTF-8 included', () => {
    const b = unhex(V.wifiScan3.hex);
    expect(b.length).toBe(184);
    expect(decodeWifiScan(b)).toEqual({
      version: 1,
      state: WifiScanState.Done,
      count: 3,
      seen: 3,
      networks: [
        { rssi: -55, auth: 3, ssid: 'Home' },
        { rssi: -71, auth: 7, ssid: 'Café WiFi' },
        { rssi: -80, auth: 4, ssid: 'Neighbour' },
      ],
    });
    expect(decodeWifiScan(b)).toMatchObject(V.wifiScan3.fields);
  });

  it('re-encodes byte for byte', () => {
    const d = decodeWifiScan(unhex(V.wifiScan3.hex));
    expect(hex(encodeWifiScan(d.state, d.networks, d.seen))).toBe(V.wifiScan3.hex);
  });

  it('packs as the firmware does: five 32-byte SSIDs fit, the sixth does not (35 bytes each, 178 available)', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ rssi: -50 - i, auth: 3, ssid: 'N'.repeat(32) }));
    const d = decodeWifiScan(encodeWifiScan(WifiScanState.Done, many, 12));
    expect(d.count).toBe(5);
    expect(d.networks.length).toBe(5);
    expect(d.seen).toBe(12);
  });

  it('stops at `count`, at an entry that would cross byte 182, and at a zero-length SSID', () => {
    // count says 5 but only 3 entries are present: the zero padding is not a network.
    const b = unhex(V.wifiScan3.hex);
    b[2] = 5;
    expect(decodeWifiScan(reseal(b)).networks.map((n) => n.ssid)).toEqual(['Home', 'Café WiFi', 'Neighbour']);
    // An entry whose length runs past 181 is dropped, not read into the CRC.
    const c = unhex(V.wifiScan3.hex);
    c[2] = 4;
    const o = 4 + (3 + 4) + (3 + 10) + (3 + 9);   // after the three real entries
    c[o] = 0xc0; c[o + 1] = 3; c[o + 2] = 32;      // claims 32 bytes from offset o+3...
    const d = decodeWifiScan(reseal(c));
    expect(d.networks.length).toBe(4);             // ...which still fits (o + 35 = 85 < 182)
    const e = unhex(V.wifiScan3.hex);
    e[2] = 1; e[6] = 200;                            // first entry claims 200 bytes: past 182
    expect(decodeWifiScan(reseal(e)).networks).toEqual([]);
  });

  it('a scan in progress or never run has no networks', () => {
    expect(decodeWifiScan(encodeWifiScan(WifiScanState.Scanning, [])).networks).toEqual([]);
    expect(decodeWifiScan(encodeWifiScan(WifiScanState.Never, [])).state).toBe(WifiScanState.Never);
  });
});

describe('argSetWifi enforces the board\'s own refusals (wifipol::parseSetWifi)', () => {
  it('lays out [ssidLen][ssid][pskLen][psk]', () => {
    expect(hex(argSetWifi('Home', 'password1'))).toBe(`04${hex(utf8Encode('Home'))}09${hex(utf8Encode('password1'))}`);
    // An open network: pskLen 0, nothing after it.
    expect(hex(argSetWifi('Cafe', ''))).toBe(`04${hex(utf8Encode('Cafe'))}00`);
  });

  it('the SSID limit is 32 BYTES of UTF-8, not 32 characters', () => {
    expect(argSetWifi('a'.repeat(32), '')[0]).toBe(32);
    expect(() => argSetWifi('a'.repeat(33), '')).toThrow(/33 bytes/);
    // 16 x 'é' is 16 characters but 32 bytes: allowed. 17 is 34 bytes: refused.
    expect(argSetWifi('é'.repeat(16), '')[0]).toBe(32);
    expect(() => argSetWifi('é'.repeat(17), '')).toThrow(/34 bytes/);
    // An emoji is 4 bytes: 8 of them fit exactly, 9 do not.
    expect(argSetWifi('📶'.repeat(8), '')[0]).toBe(32);
    expect(() => argSetWifi('📶'.repeat(9), '')).toThrow(/36 bytes/);
  });

  it('refuses an empty SSID, a NUL, and an unpaired surrogate', () => {
    expect(() => argSetWifi('', 'password1')).toThrow(/network name/);
    expect(() => argSetWifi('Ho\u0000me', 'password1')).toThrow(/NUL/);
    expect(() => argSetWifi('bad\ud800', 'password1')).toThrow(/cannot be sent exactly/);
  });

  it('passwords: 7 refused, 8 and 63 accepted, 64 only as hex, 65 refused', () => {
    expect(() => argSetWifi('Home', 'x'.repeat(7))).toThrow(/8 to 63 characters.*this one is 7/);
    expect(argSetWifi('Home', 'x'.repeat(8))[5]).toBe(8);
    expect(argSetWifi('Home', 'x'.repeat(63))[5]).toBe(63);
    expect(argSetWifi('Home', 'aB3'.repeat(21) + 'f')[5]).toBe(64);
    expect(() => argSetWifi('Home', 'g'.repeat(64))).toThrow(/64 hex digits/);
    expect(() => argSetWifi('Home', 'x'.repeat(65))).toThrow(/this one is 65/);
  });

  it('refuses a password character outside printable ASCII', () => {
    expect(() => argSetWifi('Home', 'pässword1')).toThrow(/printable ASCII/);
    expect(() => argSetWifi('Home', 'pass\tword')).toThrow(/printable ASCII/);
    // A space and a tilde are the ends of the printable range, and are fine.
    expect(argSetWifi('Home', ' passw0rd~')[5]).toBe(10);
  });

  it('everything argSetWifi builds, the board-side parser accepts unchanged', () => {
    for (const [ssid, psk] of [['Home', 'password1'], ['Café WiFi', ''], ['x'.repeat(32), 'a'.repeat(63)], ['n', 'ABCDEF0123456789'.repeat(4)]]) {
      expect(parseSetWifiArg(argSetWifi(ssid, psk))).toEqual({ ssid, psk });
    }
  });

  it('the board-side parser refuses what the firmware refuses (trailing bytes, short psk, bad hex)', () => {
    const ok = argSetWifi('Home', 'password1');
    expect(parseSetWifiArg(Uint8Array.from([...ok, 0]))).toBeNull();
    expect(parseSetWifiArg(Uint8Array.from([4, ...utf8Encode('Home'), 3, 0x61, 0x62, 0x63]))).toBeNull();
    expect(parseSetWifiArg(Uint8Array.from([1, 0x41, 64, ...new Array(64).fill(0x67)]))).toBeNull();
    expect(parseSetWifiArg(Uint8Array.from([0, 0]))).toBeNull();
  });
});

describe('argUplinkToken', () => {
  it('64 hex digits become their 32 raw bytes', () => {
    const t = '00112233445566778899aabbccddeeff' + 'FFEEDDCCBBAA99887766554433221100';
    const b = argUplinkToken(t);
    expect(b.length).toBe(32);
    expect(hex(b)).toBe(t.toLowerCase());
  });

  it('refuses anything else, and all-zero (the board refuses an erased buffer)', () => {
    expect(() => argUplinkToken('ab'.repeat(31))).toThrow(/64 hex digits/);
    expect(() => argUplinkToken('zz'.repeat(32))).toThrow(/64 hex digits/);
    expect(() => argUplinkToken('00'.repeat(32))).toThrow(/all zeros/);
  });
});

describe('UTF-8 by hand', () => {
  it('matches the platform encoder on ordinary text', () => {
    for (const s of ['', 'ascii', 'Café', 'Señor 📶 net', '日本語']) {
      expect(hex(utf8Encode(s))).toBe(hex(new TextEncoder().encode(s)));
      expect(utf8Decode(utf8Encode(s))).toBe(s);
    }
  });

  it('decodes malformed bytes as U+FFFD instead of throwing (real SSIDs are not always UTF-8)', () => {
    expect(utf8Decode(Uint8Array.from([0x41, 0xff, 0x42]))).toBe('A�B');
    expect(utf8Decode(Uint8Array.from([0xc3]))).toBe('�');            // truncated sequence
    expect(utf8Decode(Uint8Array.from([0xc0, 0xaf]))).toBe('��'); // overlong '/'
    expect(utf8Decode(Uint8Array.from([0xed, 0xa0, 0x80]))).toBe('���'); // a surrogate
  });
});
