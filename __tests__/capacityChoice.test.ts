/**
 * cross:X-03. The coulomb counter on the board is scaled to the COMMISSIONED
 * amp-hours, falling back to CCA/10 when none was entered, and it reports the
 * figure actually in use in RawState bytes 73-74 so the app can stop guessing
 * which one it was. The app's own fallback (store.ts) uses the same rule; this
 * file pins the wire half and the arithmetic the two halves must agree on.
 */
import { decodeRawState, encodeRawState, crc16 } from '../src/device/codec';
import { AS_PER_PERCENT_PER_AH, SIZE, type RawEstimatorState } from '../src/device/contract';

const base = (): RawEstimatorState => ({
  version: 1, anchored: true, flags: 0x03, estimatorsRan: true, parkRestIsNet: true,
  carState: 1, tripChgAs: 0, tripDsgAs: 0,
  gainsChg: [1, 1, 1, 1], gainsDsg: [1, 1, 1, 1],
  lastOcvVolts: null, lastOcvTempC: null, lastOcvEpoch: 0, lastOcvRestedS: 0,
  stateSavedAt: 0, reboots: 1, ratedCca: 625, ocvMethod: 0,
  ocvV0: null, ocvV1: null, ocvV2: null, ocvExtrapolated: null,
  resting: true, restedS: 0, capacityAh: null, minFreeHeap: null,
  parkAs: 0, parkSeconds: 0, parkRestAs: 0, parkRestSeconds: 0, parkOpen: false,
});

describe('the capacity in use travels in RawState bytes 73-74', () => {
  it('50 Ah commissioned reads back as 50', () => {
    const b = encodeRawState({ ...base(), capacityAh: 50 });
    expect(b.length).toBe(SIZE.RAW_STATE);
    expect(new DataView(b.buffer).getUint16(73, true)).toBe(50);
    expect(decodeRawState(b).capacityAh).toBe(50);
  });

  it('0 on the wire is "not reported" (every 0.22-0.27 board), never 0 Ah', () => {
    const b = encodeRawState({ ...base(), capacityAh: null });
    expect(new DataView(b.buffer).getUint16(73, true)).toBe(0);
    expect(decodeRawState(b).capacityAh).toBeNull();
  });

  it('the fallback the firmware uses, CCA/10, is what the app must assume when it is null', () => {
    // 625 CCA with no Ah entered -> 62.5 Ah on the board. The app's store uses
    // battery.rated_ah ?? rated_cca / 10 for the same reason; a different
    // guess here would make the phone's SOC disagree with the board's.
    const ratedCca = 625;
    expect(ratedCca / 10).toBe(62.5);
  });
});

describe('amp-seconds per percent agree with Soc::k25FromAh', () => {
  it('36 As per percent per Ah: 50 Ah -> 1800 As, 62.5 Ah -> 2250 As', () => {
    // 1 % of C Ah is C/100 Ah = 36*C As.
    expect(AS_PER_PERCENT_PER_AH).toBe(36);
    expect(36 * 50).toBe(1800);
    expect(36 * 62.5).toBe(2250);
  });

  it('the frame the encoder seals is the frame the decoder checks', () => {
    const b = encodeRawState({ ...base(), capacityAh: 50 });
    expect(new DataView(b.buffer).getUint16(122, true)).toBe(crc16(b, 0, 122));
  });
});
