import { decodeTelemetry, encodeTelemetry } from '../src/device/codec';
import { CONTRACT_VERSION } from '../src/device/contract';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const base = {
  uptimeMs: 1000, volts: 12.6, amps: -1.2, tempC: 25, soc: 0.9, soh: 0.95,
  netAh: 0, crankCount: 0, flags: 0x42, receivedAt: 0,
};

describe('a missing sensor and a zero reading must stay distinguishable', () => {
  // This is the distinction the whole 2026-09-25 diagnosis turned on. If these
  // ever collapse into each other, "0.0000 V" stops meaning "the ADC converted
  // zero" and the impossible-reading warning becomes a lie.
  it('no reading decodes to null, not 0', () => {
    const t = decodeTelemetry(encodeTelemetry({ ...base, volts: null, amps: null }, CONTRACT_VERSION), 0);
    expect(t.volts).toBeNull();
    expect(t.amps).toBeNull();
  });

  it('a genuine zero conversion decodes to 0, not null', () => {
    const t = decodeTelemetry(encodeTelemetry({ ...base, volts: 0, amps: 0 }, CONTRACT_VERSION), 0);
    expect(t.volts).toBe(0);
    expect(t.amps).toBe(0);
  });

  it('a real reading survives the round trip', () => {
    const t = decodeTelemetry(encodeTelemetry(base, CONTRACT_VERSION), 0);
    expect(t.volts).toBeCloseTo(12.6, 5);
    expect(t.amps).toBeCloseTo(-1.2, 5);
  });
});

describe('the diagnostics screen warns on an impossible voltage', () => {
  const src = readFileSync(join(__dirname, '..', 'src', 'app', 'diagnostics.tsx'), 'utf8');

  it('triggers on an exact 0 and not on null', () => {
    expect(src).toContain('telemetry.volts === 0');
  });

  // ⚠️ CURRENT MUST NOT BE IN THE CONDITION. Engine off, parasitic draw through
  // a ~100 uOhm shunt is single-digit microvolts, so 0.0000 A at rest is
  // CORRECT. Warning on it would fire on every healthy resting board and train
  // the reader to ignore the one warning that matters.
  it('does not flag a resting current of zero', () => {
    expect(src).not.toMatch(/telemetry\.amps\s*===\s*0/);
  });

  it('names the measurement that splits the fault in two', () => {
    expect(src).toMatch(/R5/);
    expect(src).toMatch(/0\.84/);
  });
});
