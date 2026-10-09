/**
 * Luke-feedback audit #26: SetAckedSeq ("the phone has received up to N") was
 * implemented on the board and never sent. sync() now sends it after a pass
 * that landed the crank list, the history and every wanted trace - and not
 * after one that did not.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport } from '../test-utils/fakeTransport';
import { Command, type CrankEvent, type WaveformPoint } from '../src/device/contract';

const tick = () => new Promise<void>((r) => setImmediate(r));
async function settle(n = 20) { for (let i = 0; i < n; i++) await tick(); }
const BLE = { id: 'p1', deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' as const };

function crank(seq: number): CrankEvent {
  return {
    seq, epochS: 1_790_000_000 + seq, uptimeMs: 1000 * seq, vRest: 12.5, vMin: 10.2, iPeak: -420,
    durationMs: 900, rInt: 0.0052, ccaEst: 500, tempC: 20, sampleCount: 400, flags: 0,
    bucketMs: 2, prePoints: 50, vMax: 14.0, iMax: 10, iAtVmin: -400, tVminMs: 100,
    tIpeakMs: 90, tRecoverMs: 400, tCatchMs: 300,
  } as CrankEvent;
}
const trace = (): WaveformPoint[] => [{ tMs: 0, volts: 12.5, amps: 0 }, { tMs: 2, volts: 10.2, amps: -400 }];
const acks = (fake: FakeTransport) => fake.calls.sendCommand
  .filter((a) => a[0] === Command.SetAckedSeq)
  .map((a) => new DataView((a[1] as Uint8Array).buffer).getUint32(0, true));

let h: StoreHarness;
beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  FakeTransport.reset();
  h = loadStore();
});
afterEach(async () => { await h.dispose(); jest.useRealTimers(); });

test('a complete pass acks the highest crank held, once', async () => {
  const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
  await h.useApp.getState().connectTo(BLE, null);
  await settle();
  fake.cranks = [crank(7), crank(8)];
  fake.waveforms = new Map([[7, trace()], [8, trace()]]);
  fake.calls.sendCommand.length = 0;

  await h.useApp.getState().sync();
  expect(acks(fake)).toEqual([8]);

  // Nothing new: the same watermark is not written to the board again.
  await h.useApp.getState().sync();
  expect(acks(fake)).toEqual([8]);
});

test('a pass that missed a trace acks nothing', async () => {
  const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
  await h.useApp.getState().connectTo(BLE, null);
  await settle();
  fake.cranks = [crank(3)];
  fake.waveforms = new Map([[3, trace()]]);
  fake.on('getWaveform', () => { throw new Error('Downloading waveform stalled'); });
  fake.calls.sendCommand.length = 0;

  const r = await h.useApp.getState().sync();
  expect(r.waveformsMissed).toBe(1);
  expect(acks(fake)).toEqual([]);
});

test('a pass whose history download failed acks nothing', async () => {
  const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
  await h.useApp.getState().connectTo(BLE, null);
  await settle();
  fake.cranks = [crank(4)];
  fake.waveforms = new Map([[4, trace()]]);
  fake.on('getSamples', () => { throw new Error('Downloading history timed out'); });
  fake.calls.sendCommand.length = 0;

  await expect(h.useApp.getState().sync()).rejects.toThrow(/history timed out/);
  expect(acks(fake)).toEqual([]);
});

test('after the board\'s counter restarts, only what this pass listed is acked - never the old, higher seq', async () => {
  const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
  await h.useApp.getState().connectTo(BLE, null);
  await settle();
  fake.cranks = [crank(40)];
  fake.waveforms = new Map([[40, trace()]]);
  await h.useApp.getState().sync();
  // The board restarted its numbering: it now reports 2 cranks and holds seq 1-2.
  fake.cranks = [crank(1), crank(2)];
  fake.waveforms = new Map([[1, trace()], [2, trace()]]);
  fake.emitTelemetry({ crankCount: 2 });
  fake.calls.sendCommand.length = 0;
  await h.useApp.getState().sync();
  // The board's watermark only moves forward: 40 would have stuck for ever.
  expect(acks(fake)).toEqual([2]);
});
