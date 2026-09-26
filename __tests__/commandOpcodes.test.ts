import { Command, BulkOp } from '../src/device/contract';

/**
 * ⚠️ A DUPLICATE ENUM VALUE COMPILES SILENTLY AND AIMS THE WRONG WEAPON.
 * `ForgetWifi` was 0x0a, which is `OtaBegin` — so sending it would have written
 * the opcode that STARTS A FIRMWARE TRANSFER, with whatever followed read as
 * its size and CRC. Nothing sent it, so it never fired, but the enum exists
 * precisely so that cannot happen.
 */
describe('Command opcodes are unique', () => {
  const entries = Object.entries(Command).filter(([, v]) => typeof v === 'number') as [string, number][];

  it('no two commands share a value', () => {
    const byValue = new Map<number, string[]>();
    for (const [name, v] of entries) byValue.set(v, [...(byValue.get(v) ?? []), name]);
    const clashes = [...byValue.entries()]
      .filter(([, names]) => names.length > 1)
      .map(([v, names]) => `0x${v.toString(16)}: ${names.join(' + ')}`);
    expect(clashes).toEqual([]);
  });

  it('pins the opcodes the firmware switch implements', () => {
    // These are a wire protocol shared with Ble.cpp's CMD_* constants. Changing
    // one renumbers a live device's meaning of the byte, so they are asserted
    // rather than left to drift.
    expect(Command.SetTime).toBe(0x01);
    expect(Command.ZeroCoulomb).toBe(0x02);
    expect(Command.ForceOcv).toBe(0x03);
    expect(Command.Reboot).toBe(0x04);
    expect(Command.OtaBegin).toBe(0x0a);
    expect(Command.SetDurableSeq).toBe(0x0e);
    expect(Command.ZeroCurrent).toBe(0x10);
  });

  it('BulkOp values are unique too', () => {
    const vals = Object.values(BulkOp).filter((v) => typeof v === 'number');
    expect(new Set(vals).size).toBe(vals.length);
  });
});
