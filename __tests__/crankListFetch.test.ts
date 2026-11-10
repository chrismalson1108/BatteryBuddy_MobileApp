/**
 * C1 CRANK-STALL: the pure parts of src/state/crankListFetch.ts. The store-level
 * behaviour is in crankListStall.test.ts and the real transport's stall in
 * bleCrankStall.test.ts. Behaviour tests; no real-data pin.
 */
jest.mock('../src/lib/eventLog', () => {
  const actual = jest.requireActual('../src/lib/eventLog');
  return { ...actual, logEvent: jest.fn(), logError: jest.fn() };
});

import { BulkRefusedError } from '../src/device/bulkAssembler';
import type { CrankEvent } from '../src/device/contract';
import { logError, logEvent } from '../src/lib/eventLog';
import {
  CRANK_RESTART_FAILED, CRANK_RESTART_OK, CrankListFailedError, isCrankListStall, isLinkLoss,
  listCranksRestartingOnStall,
} from '../src/state/crankListFetch';

const STALLED = 'Reading crank events stalled';
const crank = (seq: number) => ({ seq } as CrankEvent);

beforeEach(() => { (logEvent as jest.Mock).mockClear(); (logError as jest.Mock).mockClear(); });

describe('crankListFetch helpers', () => {
  test('isCrankListStall: the transport\'s stall and first-frame timeout, with or without the stale-frame suffix', () => {
    expect(isCrankListStall(new Error('Reading crank events stalled'))).toBe(true);
    expect(isCrankListStall(new Error('Reading crank events timed out'))).toBe(true);
    expect(isCrankListStall(new Error('Reading crank events stalled (2 stale frames ignored)'))).toBe(true);
    expect(isCrankListStall(new BulkRefusedError(4, 'Reading crank events'))).toBe(false);
    expect(isCrankListStall(new Error('Reading crank events: missing chunk 3'))).toBe(false);
    expect(isCrankListStall(new Error('Not connected'))).toBe(false);
  });

  test('isCrankListStall is anchored to the transfer\'s words: a GATT write timeout (which drops the link) is not a stall', () => {
    expect(isCrankListStall(new Error('write 0000ff12-0000-1000-8000-00805f9b34fb timed out after 5000 ms'))).toBe(false);
    expect(isCrankListStall(new Error('Reading crank events timed out after 5000 ms'))).toBe(false);
    expect(isCrankListStall(new Error('Reading the log stalled'))).toBe(false);
    expect(isCrankListStall(new Error('Downloading: Reading crank events stalled'))).toBe(false);
  });

  test('the restart events are worded from the first error', async () => {
    const ok = async (s: number) => { if (s > 0) throw new Error('Reading crank events timed out'); return [crank(1), crank(2)]; };
    await listCranksRestartingOnStall(ok, 1, 'dev', undefined, 0);
    expect((logEvent as jest.Mock).mock.calls[0][0].message)
      .toBe('The crank list (newer than seq 1) timed out before its first frame; re-listed from the start: 1 crank event newer than seq 1');
    const bad = async () => { throw new Error(STALLED); };
    await expect(listCranksRestartingOnStall(bad, 4, 'dev', undefined, 0)).rejects.toThrow(STALLED);
    expect((logError as jest.Mock).mock.calls[0][1].message)
      .toBe('The crank list (newer than seq 4) stalled, and re-listing from the start failed too');
  });

  test('isLinkLoss', () => {
    expect(isLinkLoss(new Error('Not connected'))).toBe(true);
    expect(isLinkLoss(new Error('Device was disconnected'))).toBe(true);
    expect(isLinkLoss(new Error(STALLED))).toBe(false);
    // Review round 3: a GATT read/write timeout drops the link (bleTransport readChar/writeChar -> dropLink).
    expect(isLinkLoss(new Error('write 0000ff12-0000-1000-8000-00805f9b34fb timed out after 5000 ms'))).toBe(true);
    expect(isLinkLoss(new Error('read 0000ff13-0000-1000-8000-00805f9b34fb timed out after 5000 ms'))).toBe(true);
    // ...but the quiet Abort write keeps the link, and the transfer's own timeouts are the stall.
    expect(isLinkLoss(new Error('quiet write 0000ff12-0000-1000-8000-00805f9b34fb timed out after 5000 ms'))).toBe(false);
    expect(isLinkLoss(new Error('Reading crank events timed out'))).toBe(false);
    expect(isLinkLoss(new Error('Reading crank events timed out after 5000 ms'))).toBe(false);
  });

  test('CrankListFailedError claims only the history was saved (review round 3: other reads in the pass may fail quietly)', () => {
    const e = new CrankListFailedError(new Error(STALLED));
    expect(e.message).toBe(`${STALLED} (crank list only: the board's history was saved; the app will retry the cranks)`);
    expect(e.message).not.toMatch(/readings/);
  });

  test('the restart is filtered back to seq > since, and a second stall is thrown', async () => {
    const calls: number[] = [];
    const list = async (s: number) => {
      calls.push(s);
      if (s > 0) throw new Error(STALLED);
      return [crank(5), crank(6), crank(7)];
    };
    const got = await listCranksRestartingOnStall(list, 6, 'dev', undefined, 0);
    expect(got.map((c) => c.seq)).toEqual([7]);
    expect(calls).toEqual([6, 0]);

    const always = async () => { throw new Error(STALLED); };
    await expect(listCranksRestartingOnStall(always, 6, 'dev', undefined, 0)).rejects.toThrow(STALLED);
  });

  test('one info event on a restart that worked, none of the failure kind', async () => {
    const list = async (s: number) => { if (s > 0) throw new Error(STALLED); return [crank(1), crank(2)]; };
    await listCranksRestartingOnStall(list, 1, 'dev', undefined, 0);
    expect((logEvent as jest.Mock).mock.calls.map((c) => [c[0].code, c[0].severity])).toEqual([[CRANK_RESTART_OK, 'info']]);
    expect(logError).not.toHaveBeenCalled();
  });

  test('one warning, rate-limited per hour, on a restart that failed; the last error is thrown', async () => {
    let n = 0;
    const list = async () => { n++; throw new Error(n === 1 ? STALLED : 'Reading crank events timed out'); };
    await expect(listCranksRestartingOnStall(list, 9, 'dev', undefined, 0)).rejects.toThrow(/timed out/);
    const calls = (logError as jest.Mock).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toMatchObject({ code: CRANK_RESTART_FAILED, severity: 'warning', windowMs: 3_600_000 });
    expect(calls[0][1].detail).toContain(STALLED);
    expect(logEvent).not.toHaveBeenCalled();
  });

  test('no restart, no event: since 0, a refusal, or any other error', async () => {
    for (const [since, err] of [
      [0, new Error(STALLED)],
      [5, new BulkRefusedError(2, 'Reading crank events')],
      [5, new Error('Reading crank events: missing chunk 3')],
    ] as const) {
      const calls: number[] = [];
      const list = async (s: number) => { calls.push(s); throw err; };
      await expect(listCranksRestartingOnStall(list, since, 'dev', undefined, 0)).rejects.toBe(err);
      expect(calls).toEqual([since]);
    }
    expect(logEvent).not.toHaveBeenCalled();
    expect(logError).not.toHaveBeenCalled();
  });

  test('the restart waits its pause before asking again', async () => {
    jest.useFakeTimers();
    try {
      const calls: number[] = [];
      const list = async (s: number) => { calls.push(s); if (s > 0) throw new Error(STALLED); return []; };
      const p = listCranksRestartingOnStall(list, 3, 'dev');
      await jest.advanceTimersByTimeAsync(999);
      expect(calls).toEqual([3]);
      await jest.advanceTimersByTimeAsync(1);
      await p;
      expect(calls).toEqual([3, 0]);
    } finally { jest.useRealTimers(); }
  });

  test('a restart that stalls too waits the same pause before it throws (its own Abort went out); a link loss does not', async () => {
    jest.useFakeTimers();
    try {
      const always = async () => { throw new Error(STALLED); };
      let settled = false;
      const p = listCranksRestartingOnStall(always, 3, 'dev').catch((e) => e).finally(() => { settled = true; });
      await jest.advanceTimersByTimeAsync(1000);   // the pause before the restart
      await jest.advanceTimersByTimeAsync(999);
      expect(settled).toBe(false);                   // still in the pause after the second Abort
      await jest.advanceTimersByTimeAsync(1);
      expect(((await p) as Error).message).toBe(STALLED);

      let n = 0;
      const thenDrop = async () => { n += 1; throw new Error(n === 1 ? STALLED : 'Not connected'); };
      settled = false;
      const q = listCranksRestartingOnStall(thenDrop, 3, 'dev').catch((e) => e).finally(() => { settled = true; });
      await jest.advanceTimersByTimeAsync(1000);
      expect(settled).toBe(true);                    // no second pause: nothing was aborted
      expect(((await q) as Error).message).toBe('Not connected');
    } finally { jest.useRealTimers(); }
  });

  test('CrankListFailedError keeps the transfer\'s own words first', () => {
    const e = new CrankListFailedError(new Error(STALLED));
    expect(e.name).toBe('CrankListFailedError');
    expect(e.message.startsWith(STALLED)).toBe(true);
    expect(e.message).toMatch(/crank list only/);
  });
});
