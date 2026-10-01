/**
 * cross:X-10. The OCV windows gained a fourth outcome: the terminal voltage
 * itself, published only when the three windows are flat AND not accelerating.
 * This pins the wire value; the human labels live with the diagnostics and
 * export screens, which own the words.
 */
import { OcvMethod } from '../src/device/contract';

describe('OcvMethod mirrors ocvw::Method', () => {
  it('pins every wire value, including the new SettledTerminal = 3', () => {
    expect(Object.fromEntries(Object.entries(OcvMethod).filter(([, v]) => typeof v === 'number'))).toEqual({
      None: 0, Extrapolated: 1, TrueRested: 2, SettledTerminal: 3,
    });
  });
});
