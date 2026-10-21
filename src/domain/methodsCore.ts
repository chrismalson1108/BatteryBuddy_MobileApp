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
  /** The row's figure as the qualifier sees it (B3.1 adds this field; B3.2's SoC rows fill it). */
  qualified?: Qualified;
  /** A value computed but not used, and why (B3.1). */
  shownNotUsed?: { volts: number; reason: string };
}

export function fmtAge(s: number): string {
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${(s / 3600).toFixed(1)} h ago`;
  return `${Math.round(s / 86400)} day${Math.round(s / 86400) === 1 ? '' : 's'} ago`;
}
