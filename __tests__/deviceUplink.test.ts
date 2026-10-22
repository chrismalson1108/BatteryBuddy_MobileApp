/**
 * The cloud half of the WiFi uplink as the app calls it (src/lib/deviceUplink.ts):
 * minting the board's token through the device-uplink-token edge function, and
 * reading the newest device_live snapshot.
 *
 * ⚠️ supabase-js RESOLVES { error } FOR A NON-2xx, it does not throw, and the
 * status lives on error.context (the Response). Each answer the function can
 * give is driven through that shape here - with the library's own
 * FunctionsHttpError class, so a rename on its side fails this file.
 */
import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js';

let mockSession: string | null = 'user-1';
let mockInvoke: jest.Mock;
let mockQuery: { data: any; error: any; status?: number };
const mockCalls: { table?: string; select?: string; eq?: [string, unknown]; order?: [string, unknown]; limit?: number } = {};
let mockConfigured = true;

jest.mock('../src/lib/supabase', () => ({
  ensureSession: async () => mockSession,
  supabase: () => (mockConfigured ? {
    functions: { invoke: (...a: unknown[]) => mockInvoke(...a) },
    from: (table: string) => {
      mockCalls.table = table;
      const chain: any = {
        select: (s: string) => { mockCalls.select = s; return chain; },
        eq: (k: string, v: unknown) => { mockCalls.eq = [k, v]; return chain; },
        order: (k: string, o: unknown) => { mockCalls.order = [k, o]; return chain; },
        limit: (n: number) => { mockCalls.limit = n; return Promise.resolve(mockQuery); },
      };
      return chain;
    },
  } : null),
}));

import { fetchDeviceLive, mintUplinkToken, UplinkTokenError } from '../src/lib/deviceUplink';

const DEV = '441d644f733a';
const TOKEN = '0123456789abcdef'.repeat(4);

/** A Response-like with a status and a JSON body, as the edge function would send. */
const res = (status: number, body: unknown) => ({
  status,
  json: async () => body,
  clone() { return res(status, body); },
});

async function mintError(): Promise<UplinkTokenError> {
  try {
    await mintUplinkToken(DEV);
  } catch (e) {
    expect(e).toBeInstanceOf(UplinkTokenError);
    return e as UplinkTokenError;
  }
  throw new Error('mintUplinkToken resolved');
}

beforeEach(() => {
  mockSession = 'user-1';
  mockConfigured = true;
  mockInvoke = jest.fn();
});

describe('mintUplinkToken', () => {
  test('success: POSTs {device_id} to device-uplink-token and returns the 64-hex token', async () => {
    mockInvoke.mockResolvedValue({ data: { token: TOKEN, device_id: DEV }, error: null });
    await expect(mintUplinkToken(DEV)).resolves.toBe(TOKEN);
    expect(mockInvoke).toHaveBeenCalledWith('device-uplink-token', { body: { device_id: DEV } });
  });

  test('404 {error: device_not_found}: the board is not in this account yet - its own code, for the flow to push and retry', async () => {
    const r = res(404, { error: 'device_not_found' });
    mockInvoke.mockResolvedValue({ data: null, error: new FunctionsHttpError(r), response: r });
    const e = await mintError();
    expect(e.code).toBe('device_not_found');
    expect(e.status).toBe(404);
    expect(e.message).toMatch(/not saved to your account/);
  });

  test('a bare 404 is the function not being deployed - a different fix, a different sentence', async () => {
    const r = res(404, null);
    mockInvoke.mockResolvedValue({ data: null, error: new FunctionsHttpError(r) });   // status read from error.context
    const e = await mintError();
    expect(e.code).toBe('unavailable');
    expect(e.message).toMatch(/not been deployed/);
  });

  test('401: the sign-in was not accepted', async () => {
    const r = res(401, { error: 'unauthorized' });
    mockInvoke.mockResolvedValue({ data: null, error: new FunctionsHttpError(r), response: r });
    const e = await mintError();
    expect(e.code).toBe('not_signed_in');
    expect(e.message).toMatch(/sign-in/);
  });

  test('400: refused, with what the function said, and "nothing was changed"', async () => {
    const r = res(400, { error: 'device_id must be 12 hex' });
    mockInvoke.mockResolvedValue({ data: null, error: new FunctionsHttpError(r), response: r });
    const e = await mintError();
    expect(e.code).toBe('bad_request');
    expect(e.message).toMatch(/device_id must be 12 hex/);
    expect(e.message).toMatch(/Nothing was changed/);
  });

  test('a network failure says so', async () => {
    mockInvoke.mockResolvedValue({ data: null, error: new FunctionsFetchError(new Error('Network request failed')) });
    expect((await mintError()).code).toBe('network');
  });

  test('no session: refused before any request', async () => {
    mockSession = null;
    expect((await mintError()).code).toBe('not_signed_in');
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  test('no cloud configured: refused before any request', async () => {
    mockConfigured = false;
    expect((await mintError()).code).toBe('not_configured');
  });

  test('a token that is not 64 hex, or for ANOTHER board, is refused before the monitor is touched', async () => {
    mockInvoke.mockResolvedValue({ data: { token: 'abc', device_id: DEV }, error: null });
    expect((await mintError()).code).toBe('bad_response');
    mockInvoke.mockResolvedValue({ data: { token: TOKEN, device_id: 'aabbccddeeff' }, error: null });
    const e = await mintError();
    expect(e.code).toBe('bad_response');
    expect(e.message).toMatch(/aabbccddeeff/);
  });
});

describe('fetchDeviceLive', () => {
  const ROW = {
    owner_id: 'user-1', device_id: DEV, received_at: '2026-10-22T12:00:00+00:00', firmware: '0.35.0', variant: 1,
    uplink_seq: 12, boots: 3, uptime_ms: 123456000, device_epoch_s: 1792670400, time_synced: true, rssi: -63,
    free_heap: 81234, consecutive_fails: 0, volts: 12.61, amps: -0.12, temp_c: 18.5, soc_pct: 82.4, soh_pct: null,
    telemetry_flags: 0xd2, crank_count: 79,
    telemetry_b64: 'AtIAylsH0GnAAEAr/v86BzgDAAAk+v//TwAHbA==', raw_state_b64: null, status_b64: null,
  };

  test('decodes the board\'s own telemetry frame, stamped with the SERVER\'S receipt time, never "now"', async () => {
    mockQuery = { data: [ROW], error: null };
    const s = await fetchDeviceLive(DEV);
    expect(mockCalls.table).toBe('device_live');
    expect(mockCalls.eq).toEqual(['device_id', DEV]);
    expect(mockCalls.select).toContain('telemetry_b64');
    expect(s).not.toBeNull();
    expect(s!.receivedAtMs).toBe(Date.parse('2026-10-22T12:00:00Z'));
    expect(s!.telemetry).toMatchObject({ volts: 12.61, amps: -0.12, tempC: 18.5, soc: 0.824, crankCount: 79 });
    expect(s!.telemetry!.receivedAt).toBe(s!.receivedAtMs);
    expect(s!).toMatchObject({ rssi: -63, firmware: '0.35.0', variant: 1, timeSynced: true, telemetryError: null });
  });

  test('a frame that will not decode is said, not shown as numbers', async () => {
    mockQuery = { data: [{ ...ROW, telemetry_b64: 'AAAA' }], error: null };
    const s = await fetchDeviceLive(DEV);
    expect(s!.telemetry).toBeNull();
    expect(s!.telemetryError).toMatch(/could not be decoded/);
  });

  test('no row, no cloud: null', async () => {
    mockQuery = { data: [], error: null };
    await expect(fetchDeviceLive(DEV)).resolves.toBeNull();
    mockConfigured = false;
    await expect(fetchDeviceLive(DEV)).resolves.toBeNull();
  });

  test('THE TABLE NOT EXISTING YET (migration not pushed) is quietly null, not an error', async () => {
    mockQuery = { data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.device_live' in the schema cache" }, status: 404 };
    await expect(fetchDeviceLive(DEV)).resolves.toBeNull();
    mockQuery = { data: null, error: { code: '42P01', message: 'relation "public.device_live" does not exist' } };
    await expect(fetchDeviceLive(DEV)).resolves.toBeNull();
  });

  test('any other failure throws, so the screen can say it could not refresh', async () => {
    mockQuery = { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
    await expect(fetchDeviceLive(DEV)).rejects.toThrow(/statement timeout/);
  });
});
