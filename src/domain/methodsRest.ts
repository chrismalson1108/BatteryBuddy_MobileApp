/**
 * Open-circuit and resting-voltage methods. Split verbatim out of methods.ts
 * (B0.2 SEAMS); methods.ts re-exports everything here, so importers keep the
 * barrel path.
 */

import { ocvEstimates, type RestPoint } from './ocvFit';
import type { RestEma } from './ocvEma';
import type { Reading65 } from './restReadings';
import type { MethodResult } from './methodsCore';

/* ------------------------------------------------------------------ *
 * Open-circuit voltage - every way we know how to estimate it
 * ------------------------------------------------------------------ */

/**
 * ⚠️ THE CDR'S OWN METHOD IS MARKED primary AND IS NOT THE MOST ACCURATE ONE
 * HERE, DELIBERATELY. `primary` means "the algorithm this project shipped",
 * which is what the headline must show so the comparison is honest about whose
 * number is on the rest of the screen. Promoting whichever method currently
 * wins would make the panel agree with itself and quietly change what the app
 * claims without anybody deciding to.
 *
 * All six estimate the SAME quantity - the 12-hour rested OCV at 25 C - so the
 * column is directly comparable. See src/domain/ocvFit.ts for why that horizon
 * rather than an asymptote at infinity.
 */
export function ocvMethods(rest: RestPoint[]): MethodResult[] {
  return ocvEstimates(rest).map((e) => ({
    id: e.id,
    label: e.label,
    basis: e.basis,
    caveat: e.caveat
      + (e.fitRmsMv != null ? ` Fit residual ${e.fitRmsMv.toFixed(2)} mV.` : ''),
    value: e.volts,
    unit: 'volts' as const,
    primary: e.id === 'cdr-aitken-raw',
    ...(e.cdr ? { cdr: e.cdr } : {}),
  }));
}


/* ------------------------------------------------------------------ *
 * Resting voltage - the board's 65-minute reading beside the EMA
 * ------------------------------------------------------------------ */

/**
 * The two resting-voltage numbers a rest has, side by side.
 *
 * ⚠️ THE BOARD'S 65-MINUTE READING IS primary BECAUSE IT IS THE CDR'S METHOD,
 * NOT BECAUSE IT WON. On three real overnight rests a value frozen at 65-85
 * minutes was 117-154 mV RMS off the later curve and the EMA 1.9-8.8 mV
 * (__tests__/ocvEma.test.ts) - but they answer different questions: one
 * predicts where the voltage is heading from the first hour, the other reports
 * where it has been for the last ten minutes. Neither replaces the reading
 * that counts (restReadings.ts bestOf), which this panel does not touch.
 */
export function restVoltageMethods(r65: Reading65 | null, ema: RestEma | null): MethodResult[] {
  const boardLabel = !r65 ? "65-minute reading"
    : r65.source === 'log' ? '65-minute reading, rebuilt from the log'
    : r65.verdict?.kind === 'settled' ? "Board's 65-minute reading (settled)"
    : "Board's 65-minute prediction";
  return [
    {
      id: 'rest-65min',
      label: boardLabel,
      basis: "The board's three 20-minute averages (5-25, 25-45, 45-65 min) extrapolated with (V0·V2 − V1²) / (V0 − 2·V1 + V2), or V2 when it has settled. Taken once, at 65 minutes.",
      caveat: 'Frozen at 65 minutes. On every real rest recorded the voltage kept moving for hours afterwards - 20-115 mV after 4-12 h.',
      value: r65?.volts ?? null,
      unit: 'volts',
      primary: true,
    },
    {
      id: 'rest-ema',
      label: ema?.recovering ? 'Tracking average, 10-min EMA · recovering from a wake-up'
        : ema && !ema.settled ? 'Tracking average, 10-min EMA · still settling' : 'Tracking average, 10-min EMA',
      basis: 'Every quiet logged reading, smoothed with a 10-minute exponential moving average, right up to the latest. A wake-up under 3 minutes and 2 A pauses it; anything bigger starts it again.',
      caveat: (ema?.recovering
        ? 'Started again under 30 minutes ago after a wake-up, so it still reads low. '
        : ema && !ema.settled
          ? 'Under 12 hours since the engine stopped, so it still reads high: on 26 real rests it sat 79-165 mV above the 12-hour value at 4 h. '
          : '')
        + 'A smoothed reading of the terminal, not a prediction - it follows the car\'s own parked draw and the engine bay cooling as well as the battery settling.',
      value: ema?.volts ?? null,
      unit: 'volts',
    },
  ];
}
