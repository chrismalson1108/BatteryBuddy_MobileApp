/**
 * Firmware 0.31.0's "sharp internal-resistance rise" (RawState byte 2 bit 3,
 * RawFlag.RIN_JUMP / live::kRawRinJump) as the app reads and raises it. The
 * wire side - the bit moves no other byte - is in contractVectors.test.ts.
 */
import { RawFlag } from '../src/device/contract';
import { rinJumpFromFlags } from '../src/device/codec';
import { evaluateAlerts, kindsToKeepOpen, HYSTERESIS_KINDS, type AlertContext } from '../src/domain/alerts';

const ctx = (over: Partial<AlertContext> = {}): AlertContext => ({
  vehicleName: 'Truck', telemetry: null, socState: null, soh: null,
  recentCranks: [], installedAt: null, lastSeenAt: null, ...over,
});
const kinds = (over: Partial<AlertContext>) => evaluateAlerts(ctx(over)).map((a) => a.kind);

describe('rinJumpFromFlags (byte 2, decoded version-free)', () => {
  it('reads bit 3 alone, whatever the other bits are', () => {
    expect(rinJumpFromFlags(RawFlag.PARK_REST_IS_NET | RawFlag.RIN_JUMP)).toBe(true);   // 0x0A, the firmware's vector
    expect(rinJumpFromFlags(0x0f)).toBe(true);
    expect(rinJumpFromFlags(0x07)).toBe(false);
    expect(rinJumpFromFlags(RawFlag.PARK_REST_IS_NET)).toBe(false);
  });

  it('0 (firmware before 0.28) and a missing stored column are null, not false', () => {
    expect(rinJumpFromFlags(0)).toBeNull();
    expect(rinJumpFromFlags(null)).toBeNull();
    expect(rinJumpFromFlags(undefined)).toBeNull();
  });
});

describe('rin_jump alert', () => {
  it('is raised as a warning when the board reports the jump', () => {
    const out = evaluateAlerts(ctx({ rinJump: true }));
    expect(out).toHaveLength(1);
    expect(out[0].kind).toBe('rin_jump');
    expect(out[0].severity).toBe('warn');
    expect(out[0].title).toBe('Truck: sharp internal-resistance rise');
  });

  it('says nothing for false, null or absent - only true is evidence', () => {
    expect(kinds({ rinJump: false })).not.toContain('rin_jump');
    expect(kinds({ rinJump: null })).not.toContain('rin_jump');
    expect(kinds({})).not.toContain('rin_jump');
  });

  it('resolves once a later gated crank clears the latch (not a hysteresis kind)', () => {
    expect(HYSTERESIS_KINDS.has('rin_jump')).toBe(false);
    expect(kindsToKeepOpen(['rin_jump'], [], ctx({ rinJump: false }))).toEqual([]);
  });
});
