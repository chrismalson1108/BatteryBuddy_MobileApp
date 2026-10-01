/**
 * Where the crank screen gets its trace, and what it says when it cannot.
 *
 * ⚠️ A FAILED DOWNLOAD WAS REPORTED AS "RECORDED BEFORE THE APP CONNECTED".
 * The loader set the transport's error as the note, then unconditionally
 * overwrote it with that sentence whenever no trace came back - so a stall, a
 * timeout or a device refusal all told the user the trace never existed, and
 * the real error was lost (W2-062, verifier point 1).
 */
import { INTERRUPTED_NOTE, resolveCrankTrace } from '../src/lib/crankTrace';
import type { CrankEvent, WaveformPoint } from '../src/device/contract';

const EVENT = {
  seq: 7, uptimeMs: 0, epochS: 1_790_000_000, vRest: 12.6, vMin: 9.1, iPeak: -600,
  durationMs: 1000, rInt: 0.005, ccaEst: 600, tempC: 20, sampleCount: 4000, flags: 0,
  bucketMs: 0.256, prePoints: 40,
} as unknown as CrankEvent;

const TRACE: WaveformPoint[] = [{ tMs: 0, volts: 12.6, amps: -1 }, { tMs: 1, volts: 9.1, amps: -600 }];
const BEFORE = 'before the app connected';

function deps(over: Partial<Parameters<typeof resolveCrankTrace>[0]> = {}) {
  return {
    seq: 7,
    event: EVENT,
    getLocal: jest.fn(async () => null as WaveformPoint[] | null),
    fetchCloud: jest.fn(async () => null as WaveformPoint[] | null),
    saveLocal: jest.fn(async () => {}),
    transport: null as { getWaveform: (...a: any[]) => Promise<WaveformPoint[]> } | null,
    ...over,
  };
}

describe('resolveCrankTrace', () => {
  it('reports the transport error itself, not "recorded before the app connected"', async () => {
    const d = deps({
      transport: { getWaveform: jest.fn(async () => { throw new Error('Downloading waveform stalled'); }) },
    });
    const r = await resolveCrankTrace(d);
    expect(r.wave).toBeNull();
    expect(r.note).toBe('Downloading waveform stalled');
    expect(r.note).not.toContain(BEFORE);
  });

  it('says "before the app connected" only when there was nothing anywhere and nothing failed', async () => {
    const r = await resolveCrankTrace(deps());
    expect(r.wave).toBeNull();
    expect(r.note).toContain(BEFORE);
  });

  it('after an interrupted download, a run with no link does not claim the trace was never stored', async () => {
    // W2-062's own sequence: run 1 starts transport.getWaveform, the link
    // drops mid-transfer, the screen re-runs with transport null and nothing
    // local or cloud. The board still holds the trace; the download was cut.
    const r = await resolveCrankTrace(deps({ interrupted: true }));
    expect(r.wave).toBeNull();
    expect(r.note).not.toContain(BEFORE);
    expect(r.note).toBe(INTERRUPTED_NOTE);
    expect(r.note).toContain('did not finish');
  });

  it('an interrupted download is retried, and its note dropped, once the monitor is back', async () => {
    const getWaveform = jest.fn(async () => TRACE);
    const r = await resolveCrankTrace(deps({ interrupted: true, transport: { getWaveform } }));
    expect(r).toEqual({ wave: TRACE, note: null });
    expect(getWaveform).toHaveBeenCalledTimes(1);
  });

  it('reports a fetch only when one was actually started', async () => {
    const onTransportFetch = jest.fn();
    await resolveCrankTrace(deps({ getLocal: jest.fn(async () => TRACE), onTransportFetch,
      transport: { getWaveform: jest.fn(async () => TRACE) } }));
    expect(onTransportFetch).not.toHaveBeenCalled();
    await resolveCrankTrace(deps({ onTransportFetch,
      transport: { getWaveform: jest.fn(async () => TRACE) } }));
    expect(onTransportFetch).toHaveBeenCalledTimes(1);
  });

  it('a local copy wins and needs no note', async () => {
    const d = deps({ getLocal: jest.fn(async () => TRACE) });
    const r = await resolveCrankTrace(d);
    expect(r).toEqual({ wave: TRACE, note: null });
    expect(d.fetchCloud).not.toHaveBeenCalled();
  });

  it('a cloud copy is saved locally before the monitor is asked', async () => {
    const getWaveform = jest.fn(async () => TRACE);
    const d = deps({ fetchCloud: jest.fn(async () => TRACE), transport: { getWaveform } });
    const r = await resolveCrankTrace(d);
    expect(r).toEqual({ wave: TRACE, note: null });
    expect(d.saveLocal).toHaveBeenCalledWith(TRACE);
    expect(getWaveform).not.toHaveBeenCalled();
  });

  it('a monitor download passes the record axis and is saved', async () => {
    const getWaveform = jest.fn(async () => TRACE);
    const d = deps({ transport: { getWaveform } });
    const r = await resolveCrankTrace(d);
    expect(r).toEqual({ wave: TRACE, note: null });
    expect(getWaveform).toHaveBeenCalledWith(7, { bucketMs: 0.256, prePoints: 40, durationMs: 1000 });
    expect(d.saveLocal).toHaveBeenCalledWith(TRACE);
  });

  it("a legacy cloud trace is shown through the phone's rebuilt axis on its FIRST open", async () => {
    // ⚠️ W1-057 (re-audit round 2): the 23 cloud traces pushed before the
    // axis fix carry integer-millisecond tMs. getWaveform rebuilds the axis
    // from the record's bucket_ms/pre_points on read, but this function
    // returned the cloud points as fetched, so the first open on a second
    // phone drew (and exported) the 1 ms grid; only a re-open was right.
    const legacy: WaveformPoint[] = [{ tMs: 0, volts: 12.6, amps: -1 }, { tMs: 1, volts: 9.1, amps: -600 }];
    const rebuilt: WaveformPoint[] = [{ tMs: -10.24, volts: 12.6, amps: -1 }, { tMs: -9.984, volts: 9.1, amps: -600 }];
    let stored: WaveformPoint[] | null = null;
    const d = deps({
      getLocal: jest.fn(async () => (stored ? rebuilt : null)),
      fetchCloud: jest.fn(async () => legacy),
      saveLocal: jest.fn(async (w: WaveformPoint[]) => { stored = w; }),
    });
    const r = await resolveCrankTrace(d);
    expect(d.saveLocal).toHaveBeenCalledWith(legacy);
    expect(r.wave).toEqual(rebuilt);
    expect(r.note).toBeNull();
  });

  it('...and if the phone cannot read back what it saved, the cloud copy is still shown', async () => {
    const d = deps({ fetchCloud: jest.fn(async () => TRACE) });
    const r = await resolveCrankTrace(d);
    expect(r.wave).toEqual(TRACE);
  });

  it('an unknown event gets no note at all (the screen says "not found")', async () => {
    const r = await resolveCrankTrace(deps({ event: null }));
    expect(r).toEqual({ wave: null, note: null });
  });
});
