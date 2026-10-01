/**
 * cross:X-05. From firmware 0.28 the telemetry flag bits come from the car
 * classifier, so ENGINE_RUNNING without CHARGING means "the alternator is not
 * charging" rather than nothing at all, and AT_REST is never set during a
 * crank. This pins the semantic table (car::telemetryFlags in CarState.h) and
 * the codec's use of the named bits.
 */
import { decodeTelemetry, encodeTelemetry } from '../src/device/codec';
import {
  CAR_STATE_LABEL, CarState, TFlag, telemetryFlagsForCarState, type Telemetry,
} from '../src/device/contract';

describe('CarState mirrors car::State byte for byte', () => {
  it('pins every wire value', () => {
    expect(Object.fromEntries(Object.entries(CarState).filter(([, v]) => typeof v === 'number'))).toEqual({
      Unknown: 0, Resting: 1, ParkedActive: 2, KeyOn: 3, Cranking: 4, Charging: 5, RunningNotCharging: 6,
    });
  });

  it('has a label for every state', () => {
    for (const v of [0, 1, 2, 3, 4, 5, 6] as CarState[]) expect(CAR_STATE_LABEL[v]).toBeTruthy();
    expect(CAR_STATE_LABEL[CarState.RunningNotCharging]).toMatch(/not charging/i);
  });
});

describe('state -> flags, the table car::telemetryFlags implements', () => {
  const E = TFlag.ENGINE_RUNNING, R = TFlag.AT_REST, C = TFlag.CHARGING;
  it.each([
    [CarState.Resting, R],
    [CarState.ParkedActive, R],
    [CarState.KeyOn, 0],
    [CarState.Cranking, E],
    [CarState.Charging, E | C],
    [CarState.RunningNotCharging, E],
  ])('state %i -> 0x%s', (s, want) => {
    expect(telemetryFlagsForCarState(s, 12.5)).toBe(want);
  });

  it('AT_REST is never set while cranking, and CHARGING only when Charging', () => {
    expect(telemetryFlagsForCarState(CarState.Cranking, 9.0) & R).toBe(0);
    expect(telemetryFlagsForCarState(CarState.RunningNotCharging, 12.3) & C).toBe(0);
    // ⚠️ THIS IS THE DEAD-ALTERNATOR SIGNATURE: engine running, not charging.
    // Unreachable on 0.22-0.27 boards, which set both bits together.
    expect(telemetryFlagsForCarState(CarState.RunningNotCharging, 12.3)).toBe(E);
  });

  it("Unknown keeps today's voltage fallback: > 13.2 V charging, else at rest when finite", () => {
    expect(telemetryFlagsForCarState(CarState.Unknown, 14.1)).toBe(E | C);
    expect(telemetryFlagsForCarState(CarState.Unknown, 12.6)).toBe(R);
    expect(telemetryFlagsForCarState(CarState.Unknown, null)).toBe(0);
    expect(telemetryFlagsForCarState(CarState.Unknown, NaN)).toBe(0);
  });
});

describe('decodeTelemetry reads validity through TFlag, not literals', () => {
  const t: Telemetry = {
    uptimeMs: 1000, volts: 12.6, amps: -0.03, tempC: 21, soc: 0.8, soh: 0.9,
    netAh: 0, crankCount: 1, flags: 0, receivedAt: 0,
  };
  it('SOC_VALID and SOH_VALID gate soc and soh independently', () => {
    expect(decodeTelemetry(encodeTelemetry({ ...t, flags: TFlag.SOC_VALID })).soc).toBeCloseTo(0.8, 3);
    expect(decodeTelemetry(encodeTelemetry({ ...t, flags: TFlag.SOC_VALID })).soh).toBeNull();
    expect(decodeTelemetry(encodeTelemetry({ ...t, flags: TFlag.SOH_VALID })).soh).toBeCloseTo(0.9, 3);
    expect(decodeTelemetry(encodeTelemetry({ ...t, flags: TFlag.SOH_VALID })).soc).toBeNull();
    expect(decodeTelemetry(encodeTelemetry({ ...t, flags: 0 })).soc).toBeNull();
  });
});
