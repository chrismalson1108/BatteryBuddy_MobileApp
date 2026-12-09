/**
 * State-of-charge methods, side by side. Split verbatim out of methods.ts
 * (B0.2 SEAMS); methods.ts re-exports everything here, so importers keep the
 * barrel path.
 */

import { isChemistry, socFromOcvChecked, socFromOcvCdrLine } from './chemistry';
import { CHEMISTRY_LABEL, type Chemistry } from '../device/contract';
import { fmtAge, type MethodResult } from './methodsCore';
import { restingVoltsFigure, restingVoltsQualified, withheldCharge, type NoCorrectionWhy } from './socCharge';
import type { Qualified } from './qualifier';

/**
 * E52: why the settling-corrected row has no correction, in words (restingVoltsFigure's `why`). 'not-asked' never
 * reaches the row, which always asks; it is here so every reason has words.
 */
export const NO_CORRECTION_TEXT: Readonly<Record<NoCorrectionWhy, string>> = {
  'not-asked': 'No correction was asked for',
  'no-stop': 'How long it had rested is not known, so no correction is applied',
  'under-65-min': 'Read under 65 minutes after the engine stopped, too early for the correction',
  'no-engine-sighting': 'The log did not see the engine stop before this reading, so no correction is applied',
  'prediction': 'This is a 65-minute result (the board’s, or rebuilt from its log with its rules), already an estimate of the 12-hour voltage, so no correction is applied',
  'lower-bound': 'How long it had rested is known only as a lower bound (it was not timed from the engine stop), so no correction is applied',
  'rested-12h': 'It had rested 12 hours or more before this reading, or so close to it that under 1 mV of settling was left to come, so there is nothing to correct',
  'clocks-disagree': 'The log’s times for this rest disagree (it would have rested longer than the engine had been off), so no correction is applied',
  'none-left': 'The engine was last seen running 12 hours or more before this reading, or so close to 12 hours before it that under 1 mV of settling was left to come, so there is nothing to correct',
  'withheld': 'The figure is withheld for a reason a correction cannot change, so there is no number to correct',
  'less-certain': 'Not corrected: here the corrected figure would be less certain than the plain one, so the plain one is shown',
};

/* ------------------------------------------------------------------ *
 * State of charge
 * ------------------------------------------------------------------ */

export interface SocInputs {
  /** Continuous coulomb count, percent - already gated on `anchored` by the caller. */
  coulombPct: number | null;
  /**
   * Which integrator produced coulombPct. The board's and the phone's are
   * different accumulators, and after D1 they anchor on the SAME curve, so a
   * gap between them is coulomb drift, not method drift - but only if the
   * screen says which one it is printing.
   */
  coulombSource: 'device' | 'app' | null;
  /** Most recent SETTLED open-circuit voltage, volts. */
  restedOcv: number | null;
  /** Board temperature when restedOcv was taken; null (not measured) gives no charge figure, never a 25 C one (plan B1.6). */
  restedOcvTempC: number | null;
  /**
   * Is restedOcvTempC a measurement? (plan B1.6: the rest's Best.tempValid, or
   * tempInvalidAt / tempValidAt for a stored row.) REQUIRED, so no caller can
   * hand over a stuck value - which is still a finite number - and get a
   * percentage from it (B1.6 review round 2: 733a's 10-19 reading at a frozen
   * 19.625 C printed "88.4 %" here while every other surface withheld it).
   */
  restedOcvTempValid: boolean;
  /** How old restedOcv is, seconds, so the row can say "measured 3 days ago". */
  restedOcvAgeS?: number | null;
  /** Terminal voltage right now - not rested, and that is the point. */
  liveVolts: number | null;
  liveTempC: number | null;
  /** Is liveTempC a measurement right now? (the live gate: TEMP_STUCK, an open temperature annotation or frozen run). REQUIRED, as above. */
  liveTempValid: boolean;
  /** The battery's chemistry; every voltage row maps through its own curve. */
  chemistry: Chemistry;
  /**
   * The coulomb row's qualifier: chargeFigure's q when the count shown is the
   * one it qualified (B3.2). Absent: the row's value has no band here, so its
   * qualified is withheld with that reason.
   */
  coulombQualified?: Qualified | null;
  /**
   * The phone's SOC-7 count, when the row above is the MONITOR's (B3.2 Risk:
   * "Both sources are shown in the methods panel with their basis"; section 1
   * rule 2, the board's count next to the phone's). A 0.34.0+ board's count
   * can be the headline, and without this the phone's count appeared nowhere
   * on the vehicle screen (B3.2 review round 4). pct: null while the count is
   * not showable (its gap not yet checked); qualified: chargeFigure's q when
   * the phone's count is the headline, else phoneCountQualified. Ignored when
   * coulombSource is not 'device' - the row above is then the phone's own.
   */
  phoneCount?: { pct: number | null; qualified: Qualified } | null;
  /** How long restedOcv had rested when read, s (its settling term); unknown takes the unknown-stop bound. */
  restedOcvRestedS?: number | null;
  /**
   * E52: how long restedOcv had rested counted from the EARLIEST the engine can have stopped (ShownRest.sinceEarliestStopS),
   * s, or null/absent: the settling-corrected row's clock. Absent: that row applies no correction.
   */
  restedOcvSinceEarliestStopS?: number | null;
  /**
   * E52 (review round 3): why restedOcv has no such clock when the log says (ShownRest.noClockWhy): 'prediction' or
   * 'lower-bound'. Absent: the log did not see the engine stop. The settling-corrected row's caption says which.
   */
  restedOcvNoClockWhy?: 'prediction' | 'lower-bound' | null;
  /** Was the board's voltage gain calibrated (`cal volts`)? Unknown counts as not. */
  voltsCalibrated?: boolean;
  /**
   * B5.5 (NEW-1): why a data-quality window excludes restedOcv's rest for 'ocv' or 'charge'
   * (vehicleView.restChargeExclusion), or null/absent. Set: the rested rows give no percentage, with this reason.
   */
  restedOcvExcluded?: string | null;
}

/**
 * ⚠️ THERE IS NO socFromOcv IN THIS FILE ANY MORE. It carried a hand-copied
 * 11.82-12.80 V line while chemistry.ts carried a table, so one scroll of the
 * vehicle screen showed 82.6 % and 96 % for the same 12.63 V reading, both
 * labelled as charge from resting voltage. Every voltage row now imports the
 * one curve; the old line survives below as an explicitly superseded row.
 */
export function socMethods(i: SocInputs): MethodResult[] {
  const chemOk = isChemistry(i.chemistry);
  // B5.5 (NEW-1): an excluded rest gives no percentage on either rested row (the gauge and the resting card agree).
  const restEx = i.restedOcv != null && i.restedOcvExcluded ? i.restedOcvExcluded : null;
  // ⚠️ NO TEMPERATURE, NO PERCENTAGE (plan B1.6, D6). This read `tempC ?? 25`.
  // ⚠️ AND NO STUCK TEMPERATURE EITHER (B1.6 review round 2): the caller's
  // validity verdict is passed through, never a hard-coded true.
  const pct = (v: number | null, tempC: number | null, tempValid: boolean) => {
    if (v == null || !chemOk) return null;
    const soc = socFromOcvChecked(v, i.chemistry, tempC, tempValid === true);
    return soc == null ? null : soc * 100;
  };
  const PHONE_BASIS = 'The phone’s integrator: charge in and out, corrected against rested voltage on the BCI curve.';
  const coulombRow = (id: string, label: string, basis: string, value: number | null, q: Qualified | null | undefined, primary: boolean): MethodResult => ({
    id,
    label,
    basis,
    caveat: value == null
      ? (q?.tier === 'withheld' && q.reason
        ? `Not shown: ${q.reason}.`
        : 'Not anchored yet - the battery has not rested long enough for a measurement, so there is no charge figure to drift from.')
      : 'Drifts between corrections; needs the monitor to have been powered throughout. The current channel’s zero offset integrates straight into it.',
    value,
    unit: '%',
    primary,
    // A count withheld upstream keeps its own reason (review round 3: a connect count before its gap check).
    qualified: value == null ? (q?.tier === 'withheld' ? q : withheldCharge('not anchored'))
      : (q ?? withheldCharge('no band was computed for this count on this screen')),
  });
  const out: MethodResult[] = [
    coulombRow('coulomb',
      i.coulombSource === 'device' ? 'Coulomb counting (monitor)'
        : i.coulombSource === 'app' ? 'Coulomb counting (phone)' : 'Coulomb counting',
      i.coulombSource === 'device'
        ? 'The monitor’s own integrator: charge in and out since its last rested-voltage anchor. Since firmware 0.28 it anchors on the same BCI curve as the rows below; before that on the superseded CDR line.'
        : PHONE_BASIS,
      i.coulombPct, i.coulombQualified, true),
    // Both counts, each with its own basis and qualifier (B3.2 Risk line): the
    // phone's sits under the monitor's, never folded into it.
    ...(i.coulombSource === 'device' && i.phoneCount
      ? [coulombRow('coulomb-phone', 'Coulomb counting (phone)',
        `${PHONE_BASIS} A separate accumulator from the monitor’s row above, over the time this phone watched; a gap between the two is drift in one or both.`,
        i.phoneCount.pct, i.phoneCount.qualified, false)]
      : []),
    {
      id: 'ocv',
      label: 'Rested voltage (BCI curve, 25 °C-corrected)',
      basis: `BCI resting-voltage table for this chemistry${chemOk ? ` (${CHEMISTRY_LABEL[i.chemistry]})` : ''}, corrected to 25 °C at +1.3 mV/°C, applied to the newest reading taken after at least 65 minutes of rest.`,
      caveat: !chemOk ? 'Battery chemistry is not one the app knows, so no curve applies.'
        : i.restedOcv == null ? 'No settled resting reading recorded yet.'
        : restEx ? `Withheld: the reading is ${restEx}, so no charge is computed from it.`
        : i.restedOcvTempC == null || !Number.isFinite(i.restedOcvTempC) || i.restedOcvTempValid !== true ? 'The temperature was not measured with this reading (the sensor was missing or stuck), so no charge is computed from it - assuming 25 °C could be off by 3-10 points.'
        : `Only valid at rest${i.restedOcvAgeS != null ? ` - measured ${fmtAge(i.restedOcvAgeS)}` : ''}; the car has been driven since, so this is what the charge WAS.`,
      value: restEx ? null : pct(i.restedOcv, i.restedOcvTempC, i.restedOcvTempValid),
      unit: '%',
      // A single observation, as chargeFigure's last-rest tier.
      qualified: restEx ? withheldCharge(`the reading is ${restEx}`, ['fault-in-window'])
        : chemOk
        ? restingVoltsQualified({
          volts: i.restedOcv, tempC: i.restedOcvTempC, tempValid: i.restedOcvTempValid === true, restedS: i.restedOcvRestedS,
          chem: i.chemistry, voltsCalibrated: i.voltsCalibrated, extraCaps: ['single-observation'],
        })
        : withheldCharge('the battery chemistry is not one the app knows'),
    },
    // E52: the same reading less the typical settling still to come, i.e. the Charge figure's own method. Beside the
    // row above, so the size of the correction is visible. The figure, its value and the millivolts it names are the
    // one restingVoltsFigure computes, so the row cannot print a correction the figure did not apply.
    ((): MethodResult => {
      const finiteS = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);
      const since = finiteS(i.restedOcvSinceEarliestStopS) ? i.restedOcvSinceEarliestStopS : null;
      const noClockWhy = i.restedOcvNoClockWhy === 'prediction' || i.restedOcvNoClockWhy === 'lower-bound' ? i.restedOcvNoClockWhy : null;
      // showWide as chargeFigure's last-rest tier asks it, so a figure withheld for width alone is corrected here exactly
      // when the gauge corrects it.
      const fig = chemOk && !restEx
        ? restingVoltsFigure({
          volts: i.restedOcv, tempC: i.restedOcvTempC, tempValid: i.restedOcvTempValid === true, restedS: i.restedOcvRestedS,
          chem: i.chemistry, voltsCalibrated: i.voltsCalibrated, extraCaps: ['single-observation'], settlingCorrected: true,
          sinceEarliestStopS: since, showWide: true, noClockWhy,
        })
        : null;
      const corr = fig?.corrV ?? 0;
      return {
        id: 'ocv-settling-corrected',
        label: 'Rested voltage, settling-corrected (the Charge figure’s method)',
        basis: 'The same BCI table at 25 °C, applied to the reading less how much further a resting voltage typically falls by 12 hours after the engine stops (the median of 47 rests in two cars). Scored on in-car rests against every resting-voltage method the app has used, none had a clearly lower error. The one nominally lower, by up to 12 mV, pulls every reading toward the fleet’s typical voltage, so a weak battery would read healthier than it is (E52).',
        caveat: !chemOk ? 'Battery chemistry is not one the app knows, so no curve applies.'
          : i.restedOcv == null ? 'No settled resting reading recorded yet.'
          : restEx ? `Withheld: the reading is ${restEx}, so no charge is computed from it.`
          : i.restedOcvTempC == null || !Number.isFinite(i.restedOcvTempC) || i.restedOcvTempValid !== true ? 'The temperature was not measured with this reading (the sensor was missing or stuck), so no charge is computed from it - assuming 25 °C could be off by 3-10 points.'
          : corr > 0 ? `${Math.round(corr * 1000)} mV taken off for the settling still to come; the range still reaches past the largest fall seen, and the tier is the row above's.`
          : `${NO_CORRECTION_TEXT[fig?.why ?? 'not-asked']}: the same as the row above.`,
        value: restEx || i.restedOcv == null ? null : pct(i.restedOcv - corr, i.restedOcvTempC, i.restedOcvTempValid),
        unit: '%',
        qualified: restEx ? withheldCharge(`the reading is ${restEx}`, ['fault-in-window'])
          : fig ? fig.q
          : withheldCharge('the battery chemistry is not one the app knows'),
      };
    })(),
    {
      id: 'terminal',
      label: 'Terminal voltage',
      basis: 'The same BCI curve applied to the voltage right now, with no rest.',
      caveat: i.liveVolts != null && chemOk && (i.liveTempC == null || !Number.isFinite(i.liveTempC) || i.liveTempValid !== true)
        ? 'The temperature is not being measured right now (the sensor is missing or stuck), so no charge is computed from the voltage.'
        : 'Reads low under any load and high while charging. Shown to make that error visible, not to be trusted.',
      value: pct(i.liveVolts, i.liveTempC, i.liveTempValid),
      unit: '%',
      // Not a resting voltage: shown to make the error visible, never qualified as a charge.
      qualified: withheldCharge('a terminal voltage under load or charge is not a resting voltage'),
    },
    {
      id: 'ocv-cdr-line',
      label: 'CDR linear 11.82–12.80 V (superseded)',
      basis: 'The CDR’s straight-line map on the same rested reading: no chemistry curve and no temperature correction. This is what firmware before 0.28 reports as the device’s own charge.',
      caveat: 'Superseded by decision D1 (2026-10-01). Kept so the change of method is visible: the gap to the row above is the size of the correction, about 13 points at 12.63 V.',
      value: i.restedOcv != null && !restEx ? socFromOcvCdrLine(i.restedOcv) * 100 : null,
      unit: '%',
      qualified: withheldCharge('superseded by decision D1 (the BCI table)'),
    },
  ];
  return out;
}
