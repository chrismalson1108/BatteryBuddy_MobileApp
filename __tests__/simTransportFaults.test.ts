/**
 * appA:APP-13 (W1-066). The simulator used to hand engine objects straight to
 * the app - no bytes, no frames, no CRC, no xferId - so a contract change
 * broke nothing in development and every bulk-path bug in the audit was
 * invisible by construction. It now encodes with the same encoders the
 * firmware's packers mirror, frames with encodeBulkFrame, reassembles through
 * BulkAssembler and decodes with the decoders bleTransport uses. And it can
 * misbehave on demand: drop the link after N ms (the 13-14 s fault, on a
 * desk), corrupt one chunk's CRC, and count reboots.
 */
import { SimTransport } from '../src/device/simTransport';
import { ContractError } from '../src/device/codec';

const quiet = { seedHistory: false as const, deviceId: 'aabbcc010203' };

describe('the simulator goes through the codec', () => {
  it('a corrupted chunk fails the transfer with the bulk CRC error, exactly as the radio would', async () => {
    const sim = new SimTransport({ ...quiet, seedHistory: true, corruptChunk: 1 });
    await expect(sim.getSamples(0)).rejects.toThrow(ContractError);
    await expect(sim.getSamples(0)).rejects.toThrow(/CRC mismatch on chunk 1/);
  });

  it('a sim waveform round-trips through encode/frame/assemble/decode equal to the engine points', async () => {
    const sim = new SimTransport(quiet);
    sim.engine.startEngine(5);
    // Drive the crank to completion: the engine runs on tick(dt).
    for (let i = 0; i < 400; i++) sim.engine.tick(0.005);
    const [ev] = sim.engine.listCranks(0);
    expect(ev).toBeDefined();
    const want = sim.engine.getWaveform(ev.seq)!;
    const got = await sim.getWaveform(ev.seq, { bucketMs: 0.5, prePoints: 10, durationMs: ev.durationMs });
    expect(got).toHaveLength(want.length);
    got.forEach((p, i) => {
      // The wire quantises to millivolts and deci-amps; nothing else may move.
      expect(p.volts).toBeCloseTo(want[i].volts, 3);
      expect(p.amps).toBeCloseTo(want[i].amps, 1);
      // The axis follows the record the caller holds, as it does over BLE.
      expect(p.tMs).toBeCloseTo((i - 10) * 0.5, 9);
    });
  });

  it('cranks and samples come back through the record and log-sample codecs', async () => {
    const sim = new SimTransport({ ...quiet, seedHistory: true });
    const cranks = await sim.listCranks(0);
    const engineCranks = sim.engine.listCranks(0);
    expect(cranks).toHaveLength(engineCranks.length);
    expect(cranks[0].seq).toBe(engineCranks[0].seq);
    expect(cranks[0].vRest).toBeCloseTo(engineCranks[0].vRest, 5);     // micro-volts
    expect(cranks[0].epochS).toBe(engineCranks[0].epochS);
    const samples = await sim.getSamples(0);
    const engineSamples = sim.engine.getSamples(0);
    expect(samples).toHaveLength(engineSamples.length);
    expect(samples[0].epochS).toBe(engineSamples[0].epochS);
    expect(samples[0].volts).toBeCloseTo(engineSamples[0].volts, 3);   // millivolts
    // ⚠️ DECI-AMPS. A 28 mA parasitic draw is 0.0 A in the slow log, on the
    // simulator exactly as on the board - which is the point of going through
    // the codec: the sim can no longer show a current the wire cannot carry.
    expect(Math.abs(engineSamples[0].amps)).toBeLessThan(0.05);              // a healthy parasitic draw...
    expect(samples[0].amps).toBeCloseTo(0, 10);                               // ...is 0.0 A in deci-amps (-0 and 0 alike)
    expect(samples[0].amps).toBeCloseTo(Math.round(engineSamples[0].amps * 10) / 10, 10);
  });

  it('DeviceInfo, Status and RawState round-trip through their encoders', async () => {
    const sim = new SimTransport({ ...quiet, firmware: '0.6.0' });
    const info = await sim.readInfo();
    expect(info).toEqual(sim.engine.info);
    const st = await sim.readStatus();
    expect(st.freeHeap).toBe(sim.engine.status.freeHeap);
    const raw = await sim.readRawState();
    expect(raw?.reboots).toBe(3);
    expect(raw?.estimatorsRan).toBe(true);
    expect(raw?.capacityAh).toBe(sim.engine.config.ratedAh);
  });
});

describe('failure injection', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('dropAfterMs emits disconnected that long after connect - the 13-14 s fault on a desk', async () => {
    const sim = new SimTransport({ ...quiet, dropAfterMs: 50 });
    const phases: string[] = [];
    sim.onConnectionChange((s) => phases.push(s.phase));
    const c = sim.connect();
    // connect() sleeps 3x and 2x the 120 ms simulated latency = 600 ms, and the
    // drop is armed from 'ready', so step exactly to it.
    await jest.advanceTimersByTimeAsync(600);
    await c;
    expect(phases[phases.length - 1]).toBe('ready');
    await jest.advanceTimersByTimeAsync(49);
    expect(phases[phases.length - 1]).toBe('ready');
    await jest.advanceTimersByTimeAsync(2);
    expect(phases[phases.length - 1]).toBe('disconnected');
  });

  it('rebootOnDrop advances the reboots the raw state reports, instead of a constant 3', async () => {
    const sim = new SimTransport({ ...quiet, dropAfterMs: 1000, rebootOnDrop: true });
    const c = sim.connect();
    await jest.advanceTimersByTimeAsync(600);
    await c;
    const before = sim.readRawState(); await jest.advanceTimersByTimeAsync(200);   // one 120 ms read
    expect((await before)?.reboots).toBe(3);
    await jest.advanceTimersByTimeAsync(1000);                                      // the drop fires at +1000
    expect(sim.state.phase).toBe('disconnected');
    const after = sim.readRawState(); await jest.advanceTimersByTimeAsync(200);
    expect((await after)?.reboots).toBe(4);
  });

  it('with the options off, nothing drops and nothing is corrupted', async () => {
    const sim = new SimTransport({ ...quiet, seedHistory: true });
    const phases: string[] = [];
    sim.onConnectionChange((s) => phases.push(s.phase));
    const c = sim.connect();
    await jest.advanceTimersByTimeAsync(2000);
    await c;
    await jest.advanceTimersByTimeAsync(60_000);
    expect(phases[phases.length - 1]).toBe('ready');
    const p = sim.listCranks(0);
    await jest.advanceTimersByTimeAsync(10_000);
    expect((await p).length).toBeGreaterThan(0);
    await sim.disconnect();
  });
});
