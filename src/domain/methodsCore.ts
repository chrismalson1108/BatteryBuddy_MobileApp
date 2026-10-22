/**
 * The shared shape of a method row, and the age formatter every panel
 * uses. Split verbatim out of methods.ts (B0.2 SEAMS); methods.ts re-exports
 * everything here, so importers keep the barrel path.
 */

import type { CdrWorkings } from './ocvFit';
import type { Qualified } from './qualifier';

export interface MethodResult {
  id: string;
  label: string;
  /** One line: what this method actually measures. */
  basis: string;
  /** Its known weakness, stated on the same screen as its number. */
  caveat: string;
  /** null when the inputs are not there. Never a fallback. */
  value: number | null;
  unit: '%' | 'days' | 'mohm' | 'volts';
  /** The team's own algorithm, to be rendered as the headline. */
  primary?: boolean;
  /**
   * The CDR OCV rows only: the V0/V1/V2 it computed and why it refused, if it
   * did. Inputs shown for diagnosis - never a value of their own.
   */
  cdr?: CdrWorkings;
  /**
   * The row's value qualified (plan B3.1, PRE-5; B1.5 qualifier): its range,
   * tier and caps. Display only; nothing reads it as a value.
   */
  qualified?: Qualified;
  /**
   * A refused row's formula value, SHOWN AND NEVER USED (the CDR
   * formulaVolts rule, extended by B3.1): MethodComparison prints it as
   * "(formula X.XXX V - not accepted: <reason>)" while `value` stays null.
   * The 6-hour projection sets it only for refusals 7-8 (C19).
   */
  shownNotUsed?: { volts: number; reason: string };
  /**
   * B5.4 review round 2 (D14): a REJECTED method's figure whose own qualifier is withheld (the Arrhenius rows: their
   * own 13.7 % crank-to-crank scatter puts the range past the Rough bar), SHOWN FOR COMPARISON AND NEVER USED.
   * MethodComparison prints `value` with "not used" and this reason, and no tier and no range: D14 keeps the row
   * visible, and a tier on a band that is not the method's own would be a widened qualifier. Set only when the
   * row's `qualified` is withheld by its own range; a refused input (a resistance that is not a measurement)
   * withholds the row outright and never sets it.
   */
  comparisonOnly?: string;
}

export function fmtAge(s: number): string {
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${(s / 3600).toFixed(1)} h ago`;
  return `${Math.round(s / 86400)} day${Math.round(s / 86400) === 1 ? '' : 's'} ago`;
}
