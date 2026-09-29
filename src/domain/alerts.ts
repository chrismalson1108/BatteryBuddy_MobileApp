/**
 * Alert rules.
 *
 * Two principles run through all of these:
 *  - HYSTERESIS. A condition sitting right on a threshold must not raise and
 *    clear repeatedly; every rule has a separate clear point, and raiseAlert()
 *    in the db layer refuses to open a second alert of a kind already open.
 *  - EARNED CONFIDENCE. Nothing fires off a single reading. A low state of
 *    charge measured thirty seconds after the engine stopped is not a low
 *    battery, it is a warm battery, and telling the owner otherwise once is
 *    enough for them to stop believing the app.
 */

import { ALTERNATOR_OK, OVERCHARGE_VOLTAGE, PARASITIC, CRANK_FLOOR_V } from './chemistry';
import { MIN_SOC_FOR_SOH, SOH_REPLACE_BELOW, SOH_WATCH_BELOW, type SocState, type SohResult } from './estimation';
import type { WaveformPoint, CrankEvent, Telemetry } from '../device/contract';
import { crankQuality } from './crankQuality';

export type AlertKind =
  | 'soh_replace' | 'soh_watch' | 'soc_low' | 'soc_critical'
  | 'crank_weak' | 'no_start' | 'parasitic_drain' | 'alternator_low'
  | 'alternator_high' | 'device_silent' | 'battery_age' | 'temperature_extreme'
  | 'sensor_fault';

export type Severity = 'info' | 'warn' | 'critical';

export interface Candidate {
  kind: AlertKind;
  severity: Severity;
  title: string;
  body: string;
}

export interface AlertContext {
  vehicleName: string;
  telemetry: Telemetry | null;
  socState: SocState | null;
  soh: SohResult | null;
  recentCranks: CrankEvent[];
  /**
   * The newest crank's waveform, when the phone holds one.
   *
   * ⚠️ WITHOUT IT THE WEAK-CRANK ALERT IS SUPPRESSED, DELIBERATELY. See
   * isWeakCrank: judging on vMin was wrong 10 times out of 10 in production,
   * and a crank whose trace has rotated out of the ring is one we have no
   * verdict on. Silence is the honest output.
   */
  lastCrankWave?: WaveformPoint[] | null;
  installedAt: number | null;
  lastSeenAt: number | null;
  now?: number;
}

/** Sustained-condition thresholds, in seconds. */
const SUSTAIN = { parasitic: 15 * 60, alternator: 60, socLow: 30 * 60 } as const;

/**
 * Currents that cannot physically occur in a PARKED car, in amps.
 *
 * A shunt amplifier that loses its zero reference reads a constant offset
 * forever, and the coulomb integrator faithfully accumulates it: a stuck +50 A
 * drives the charge estimate to 100 % and pins it there, so the app reports a
 * full battery while measuring nothing at all. HARDWARE_FINDINGS.md predicts
 * exactly this failure on the MAX40056 REF pin, so it is a fault to report,
 * not an edge case to tolerate.
 *
 * Both bounds are set where no healthy vehicle can reach them rather than to be
 * sensitive: with the engine off nothing charges the battery, and nothing
 * legitimately draws a starter's worth of current either.
 */
const IMPLAUSIBLE_AT_REST = { charging: 2, draw: 30 } as const;

export function evaluateAlerts(ctx: AlertContext): Candidate[] {
  const now = ctx.now ?? Math.floor(Date.now() / 1000);
  const out: Candidate[] = [];
  const v = ctx.vehicleName;

  /* ---------------------------- health ---------------------------- */
  if (ctx.soh && ctx.soh.band !== 'unknown' && ctx.soh.confidence >= 0.4) {
    const pct = Math.round(ctx.soh.soh * 100);
    if (ctx.soh.soh < SOH_REPLACE_BELOW) {
      out.push({
        kind: 'soh_replace',
        severity: 'critical',
        title: `${v}: replace the battery`,
        body: `Health is ${pct}%${ctx.soh.estimatedCca ? `, cranking like a ${ctx.soh.estimatedCca} CCA battery` : ''}. Below the point where a cold morning is likely to leave you stranded.`,
      });
    } else if (ctx.soh.soh < SOH_WATCH_BELOW) {
      out.push({
        kind: 'soh_watch',
        severity: 'warn',
        title: `${v}: battery is weakening`,
        body: `Health is ${pct}%. Still starting reliably, but plan a replacement${ctx.soh.monthsRemaining != null ? ` within about ${ctx.soh.monthsRemaining} months` : ''}.`,
      });
    }
  }

  /* ------------------------- state of charge ----------------------- */
  // Only trustworthy once the battery has actually rested, so this is gated on
  // both the filter's confidence and real rest time.
  if (ctx.socState && ctx.socState.confidence >= 0.5 && ctx.socState.restedSeconds > SUSTAIN.socLow) {
    const pct = Math.round(ctx.socState.soc * 100);
    if (ctx.socState.soc < 0.35) {
      out.push({
        kind: 'soc_critical',
        severity: 'critical',
        title: `${v}: battery is very low`,
        body: `Charge is ${pct}%. At this level a lead-acid battery starts sulfating, which permanently costs it capacity. Charge it now.`,
      });
    } else if (ctx.socState.soc < 0.5) {
      out.push({
        kind: 'soc_low',
        severity: 'warn',
        title: `${v}: battery is low`,
        body: `Charge is ${pct}%. A longer drive or a charger would bring it back up.`,
      });
    }
  }

  /* ---------------------------- cranking --------------------------- */
  const lastCrank = ctx.recentCranks[0];
  if (lastCrank) {
    if (lastCrank.flags & 0x10 /* NO_START */) {
      out.push({
        kind: 'no_start',
        severity: 'critical',
        title: `${v}: failed to start`,
        body: `The starter turned but the engine did not catch. Terminal voltage fell to ${lastCrank.vMin.toFixed(1)} V.`,
      });
    } else {
      // ⚠️ THE SUSTAINED MEAN, NOT vMin - AND NOTHING AT ALL WITHOUT A WAVEFORM.
      // This compared `lastCrank.vMin < CRANK_FLOOR_V`, and measured across
      // every production crank that has a trace, that fired on 10 of 10 healthy
      // cranks and zero of them failed the sustained test. crank_weak was 75 of
      // the 80 alerts this app has ever raised. The crank detail screen already
      // computed it correctly; the alert never got the fix.
      const q = crankQuality(lastCrank, ctx.lastCrankWave);
      if (q.sustained != null && q.sustained < CRANK_FLOOR_V) {
        // ⚠️ A LOW BATTERY IS NOT A WORN ONE. The 9.6 V load test is only valid
        // on a battery charged to roughly 75 % or more - the standard procedure
        // charges first - and a partly discharged one sags further on the same starter by chemistry
        // alone - which is why the CDR refuses SOH readings below 70 % charge
        // (MIN_SOC_FOR_SOH). Luke: the dip alert "should account for SoC".
        // The measurement and threshold are unchanged; what changes is the
        // claim. Below 70 % the alert says "charge it and see", not "this
        // battery is failing". Only an ANCHORED SoC is used - a placeholder
        // must not talk anybody out of a real warning.
        const soc = ctx.socState?.anchored ? ctx.socState.soc : null;
        const lowCharge = soc != null && soc < MIN_SOC_FOR_SOH;
        out.push({
          kind: 'crank_weak',
          severity: 'warn',
          title: lowCharge ? `${v}: weak start, battery low on charge` : `${v}: weak start`,
          body: lowCharge
            ? `Terminal voltage held ${q.sustained.toFixed(2)} V while the starter was turning, below the ${CRANK_FLOOR_V} V floor - but the battery is at ${Math.round(soc! * 100)}% charge, and a partly charged battery sags further on every start. Charge it before reading this as wear; the next start will tell.`
            : `Terminal voltage held ${q.sustained.toFixed(2)} V while the starter was turning — below the ${CRANK_FLOOR_V} V a healthy battery should sustain.`,
        });
      }
    }
  }

  /* --------------------------- electrical -------------------------- */
  const t = ctx.telemetry;
  // ⚠️ A MISSING READING MUST NOT BE EVALUATED. volts and amps are null when the
  // device has no ADC answering - a bench dev kit, or a failed sensor - and
  // every rule below is a threshold comparison. Treating null as 0 would raise
  // "voltage critically low" on a board that is not measuring anything, which
  // is the loudest possible way to say nothing.
  if (t && t.volts != null && t.amps != null) {
    const volts = t.volts;
    const amps = t.amps;
    const running = (t.flags & 0x01) !== 0;
    const atRest = (t.flags & 0x02) !== 0;

    if (running) {
      if (volts > OVERCHARGE_VOLTAGE) {
        out.push({
          kind: 'alternator_high',
          severity: 'critical',
          title: `${v}: charging voltage too high`,
          body: `${volts.toFixed(2)} V with the engine running. A regulator fault at this level boils the electrolyte and will destroy the battery.`,
        });
      } else if (volts < ALTERNATOR_OK.min) {
        out.push({
          kind: 'alternator_low',
          severity: 'warn',
          title: `${v}: charging system is undercharging`,
          body: `Only ${volts.toFixed(2)} V with the engine running — a healthy alternator holds ${ALTERNATOR_OK.min}–${ALTERNATOR_OK.max} V. The battery is not being refilled.`,
        });
      }
    }

    // Checked BEFORE the drain rules below, and suppressing them: telling
    // someone "something is draining your battery" when the sensor has simply
    // lost its zero sends them hunting a fault in the car that is not there.
    const sensorFault = atRest &&
      (amps > IMPLAUSIBLE_AT_REST.charging || Math.abs(amps) > IMPLAUSIBLE_AT_REST.draw);
    if (sensorFault) {
      out.push({
        kind: 'sensor_fault',
        severity: 'warn',
        title: v + ': current readings are not believable',
        body: amps > 0
          ? `Reading ${amps.toFixed(1)} A INTO the battery with the engine off — nothing charges a parked car. The current sensor has probably lost its zero, and while it reads like this the charge estimate means nothing.`
          : `Reading ${Math.abs(amps).toFixed(0)} A out of the battery with the engine off, which no parked car draws. Suspect the current sensor rather than the car.`,
      });
    }

    if (!sensorFault && atRest && ctx.socState && ctx.socState.restedSeconds > SUSTAIN.parasitic) {
      const drainMa = Math.abs(amps) * 1000;
      if (drainMa > PARASITIC.severeMa) {
        out.push({
          kind: 'parasitic_drain',
          severity: 'critical',
          title: `${v}: something is draining the battery`,
          body: `${drainMa.toFixed(0)} mA with everything off. Normal is under ${PARASITIC.normalMa} mA. At this rate the battery flattens in days.`,
        });
      } else if (drainMa > PARASITIC.concernMa) {
        out.push({
          kind: 'parasitic_drain',
          severity: 'warn',
          title: `${v}: higher key-off draw than expected`,
          body: `${drainMa.toFixed(0)} mA with everything off, against a ${PARASITIC.normalMa} mA budget. Worth investigating if the car sits for more than a week.`,
        });
      }
    }

    // ⚠️ null IS NOT COLD, AND IT IS NOT HOT EITHER. A missing sensor must not
    // decide a temperature alert in either direction.
    if (t.tempC != null && t.tempC > 55) {
      out.push({
        kind: 'temperature_extreme',
        severity: 'warn',
        title: `${v}: battery is running hot`,
        body: `${t.tempC.toFixed(0)} °C at the battery. Heat is what actually kills lead-acid — sustained high temperature roughly halves service life for every 10 °C.`,
      });
    }
  }

  /* ------------------------------ age ------------------------------ */
  if (ctx.installedAt) {
    const years = (now - ctx.installedAt) / (365.25 * 86400);
    if (years >= 5) {
      out.push({
        kind: 'battery_age',
        severity: 'info',
        title: `${v}: battery is ${years.toFixed(1)} years old`,
        body: `Most starter batteries are replaced between 3 and 5 years. Health readings matter more than age, but this one is past the usual window.`,
      });
    }
  }

  /* --------------------------- connectivity ------------------------ */
  if (ctx.lastSeenAt) {
    const days = (now - ctx.lastSeenAt) / 86400;
    if (days >= 7) {
      out.push({
        kind: 'device_silent',
        severity: 'info',
        title: `${v}: no data for ${Math.floor(days)} days`,
        body: `The monitor has not been reachable. Open the app near the vehicle to catch up, or check that the device still has power.`,
      });
    }
  }

  return out;
}

/** Clear points sit meaningfully away from raise points so alerts do not flap. */
export function shouldClear(kind: AlertKind, ctx: AlertContext): boolean {
  const t = ctx.telemetry;
  switch (kind) {
    case 'soh_watch':
    case 'soh_replace':
      return !!ctx.soh && ctx.soh.soh > SOH_WATCH_BELOW + 0.05;
    case 'soc_low':
    case 'soc_critical':
      return !!ctx.socState && ctx.socState.soc > 0.62;
    // ⚠️ A MISSING READING DOES NOT CLEAR AN ALERT. These decide whether a
    // raised alert has resolved, so `null` must answer false: "we cannot see
    // the value any more" is not evidence that the problem went away, and
    // silently clearing a parasitic-drain warning because the ADC dropped out
    // is the worst direction to fail in.
    case 'parasitic_drain':
      return t?.amps != null && Math.abs(t.amps) * 1000 < PARASITIC.normalMa * 0.8;
    case 'alternator_low':
      return t?.volts != null && t.volts > ALTERNATOR_OK.min + 0.15;
    case 'alternator_high':
      return t?.volts != null && t.volts < OVERCHARGE_VOLTAGE - 0.2;
    case 'temperature_extreme':
      // A missing reading does not clear a heat alert - see the other
      // clear-conditions above.
      return t?.tempC != null && t.tempC < 48;
    case 'device_silent':
      return !!ctx.lastSeenAt && (ctx.now ?? Date.now() / 1000) - ctx.lastSeenAt < 86400;
    default:
      return false;
  }
}

export const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, warn: 1, info: 2 };
