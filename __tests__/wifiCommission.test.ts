/**
 * WiFi setup at the end of commissioning, as the screens run it: the offer
 * decision, then the setup flow with the REAL token client
 * (lib/deviceUplink.mintUplinkToken) against a cloud that does not know the
 * board yet.
 *
 * ⚠️ A JUST-COMMISSIONED BOARD IS USUALLY NOT IN THE CLOUD YET. commission.tsx
 * writes the devices row on the phone; it reaches Supabase only on the next
 * push. device-uplink-token refuses a board with no devices row (404
 * {error:'device_not_found'}), so the very first Connect after commissioning
 * hits exactly that - and the flow must push once and mint again, not hand the
 * person a dead end. The cloud below behaves that way: it knows the board only
 * after pushToCloud has run.
 */
const mockCloudDevices = new Set<string>();
const mockInvokes: unknown[] = [];

jest.mock('../src/lib/supabase', () => ({
  ensureSession: async () => 'user-1',
  supabase: () => ({
    functions: {
      invoke: async (name: string, opts: { body: { device_id: string } }) => {
        mockInvokes.push([name, opts.body]);
        const id = opts.body.device_id;
        if (!mockCloudDevices.has(id)) {
          const res = { status: 404, json: async () => ({ error: 'device_not_found' }), clone() { return this; } };
          // The library's own error class, required inside the factory (jest hoists it above imports).
          const { FunctionsHttpError } = require('@supabase/supabase-js');
          return { data: null, error: new FunctionsHttpError(res), response: res };
        }
        return { data: { token: 'c3'.repeat(32), device_id: id }, error: null };
      },
    },
  }),
}));

import { Command, UplinkResult, type WifiLink } from '../src/device/contract';
import { decodeWifiLink, encodeWifiLink } from '../src/device/codec';
import { SimWifi } from '../src/device/simWifi';
import { mintUplinkToken } from '../src/lib/deviceUplink';
import { runWifiSetup } from '../src/lib/wifiSetup';
import { commissionOfferPath, wifiSetupOffer } from '../src/domain/wifiUplink';

const NEW_DEV = 'aabbccddee01';

/** A just-flashed wifi16 board (Unconfigured), on a virtual clock, through the codec. */
function freshWifi16Board() {
  const c = { t: 1_800_000_000_000 };
  const wifi = new SimWifi();
  const sent: Command[] = [];
  return {
    sent,
    now: () => c.t,
    sleep: async (ms: number) => { c.t += ms; },
    async sendCommand(cmd: Command, arg?: Uint8Array) {
      sent.push(cmd);
      if (cmd === Command.SetUplinkToken) wifi.setToken(arg!, c.t);
      if (cmd === Command.SetWifi) wifi.setCredentials(arg!, c.t);
    },
    async readWifiLink(): Promise<WifiLink | null> { return decodeWifiLink(encodeWifiLink(wifi.link(c.t))); },
  };
}

beforeEach(() => { mockCloudDevices.clear(); mockInvokes.length = 0; });

test('new vehicle + wifi16 board: offered; the first mint is refused (not in the cloud yet), one push, mint again, Ok', async () => {
  const board = freshWifi16Board();

  // commission.tsx, after its save: the path and the board's own answer decide the offer.
  const path = commissionOfferPath({ existingVehicle: false, hadBattery: false, replacingBattery: false });
  const offer = wifiSetupOffer({ path, link: await board.readWifiLink() });
  expect(offer).toEqual({ offer: true, configured: false, ssid: '' });

  // wifi.tsx's Connect, with the store's pushToCloud - which is what puts the devices row in the cloud.
  const push = jest.fn(async () => { mockCloudDevices.add(NEW_DEV); });
  const out = await runWifiSetup(NEW_DEV, { ssid: 'Garage WiFi', psk: 'password1' }, {
    ...board, mintToken: mintUplinkToken, pushToCloud: push,
  });

  expect(push).toHaveBeenCalledTimes(1);
  expect(mockInvokes).toEqual([
    ['device-uplink-token', { device_id: NEW_DEV }],
    ['device-uplink-token', { device_id: NEW_DEV }],
  ]);
  // Nothing reached the board until a token existed.
  expect(board.sent).toEqual([Command.SetUplinkToken, Command.SetWifi]);
  expect(out.kind).toBe('ok');
  if (out.kind === 'ok') expect(out.link.result).toBe(UplinkResult.Ok);
});

test('if the push cannot register it either (offline, signed out), the person is told, and the board is untouched', async () => {
  const board = freshWifi16Board();
  const push = jest.fn(async () => { /* the push could not reach the cloud: nothing registered */ });
  const out = await runWifiSetup(NEW_DEV, { ssid: 'Garage WiFi', psk: 'password1' }, {
    ...board, mintToken: mintUplinkToken, pushToCloud: push,
  });
  expect(push).toHaveBeenCalledTimes(1);
  expect(out).toMatchObject({ kind: 'refused', stage: 'token', code: 'device_not_found' });
  expect(out.message).toMatch(/not saved to your account in the cloud yet/);
  expect(board.sent).toEqual([]);
});

test('a board the cloud already knows: one mint, no push', async () => {
  mockCloudDevices.add(NEW_DEV);
  const board = freshWifi16Board();
  const push = jest.fn(async () => {});
  const out = await runWifiSetup(NEW_DEV, { ssid: 'Garage WiFi', psk: 'password1' }, {
    ...board, mintToken: mintUplinkToken, pushToCloud: push,
  });
  expect(out.kind).toBe('ok');
  expect(push).not.toHaveBeenCalled();
  expect(mockInvokes).toHaveLength(1);
});

test('a battery replacement on the same wifi16 board offers nothing; a 4 MB board on a new vehicle offers nothing', async () => {
  const board = freshWifi16Board();
  expect(wifiSetupOffer({
    path: commissionOfferPath({ existingVehicle: true, hadBattery: true, replacingBattery: true }),
    link: await board.readWifiLink(),
  })).toEqual({ offer: false });
  expect(wifiSetupOffer({
    path: commissionOfferPath({ existingVehicle: false, hadBattery: false, replacingBattery: false }),
    link: null,
  })).toEqual({ offer: false });
});
