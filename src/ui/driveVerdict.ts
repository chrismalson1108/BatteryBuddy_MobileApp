/**
 * The one plain line on a drive in the Trips tab, and the colour of its net charge (Chris, 2026-11-10, OPEN_WORK E30:
 * "cleaner, easier to read ... easy to use for a normal individual. But if someone wants to see more detail, then
 * they certainly can").
 *
 * ⚠️ NOT A NEW JUDGEMENT. It is the list's existing colour rule put into words, the same rule the drive screen's
 * sentence uses (trip/[id].tsx): no band, or a band that spans zero (tripBands.netVerdict 'unknown'), or a drive in a
 * window excluded for current, gives no direction; otherwise the band's side of zero is the direction. The words and
 * the colour come from one verdict, so they never disagree.
 *
 * ⚠️ AND THE COLOUR FOLLOWS THE PRINTED NUMBER (E24's rule, as on the car screen): a net that prints as 0.0 or 0.00
 * is not shown as a gain or a loss, whatever the unrounded value. That can only turn a coloured figure grey.
 *
 * Pure: it computes no figure, it only labels or withholds.
 */
import { fmtChargeAh } from '../domain/currentCaveat';
import type { TripBands } from '../domain/tripBands';
import type { Trip } from '../domain/trips';
import type { Theme } from './theme';

export type DriveNetVerdict = 'gained' | 'lost' | 'unclear' | 'excluded' | 'unbanded';

export function driveNetVerdict(
  trip: Pick<Trip, 'netAh'>,
  bands: Pick<TripBands, 'netVerdict' | 'currentExcludedBy' | 'calApplied'> | null | undefined,
): DriveNetVerdict {
  if (!bands) return 'unbanded';
  if (bands.currentExcludedBy.length > 0) return 'excluded';
  if (bands.netVerdict === 'unknown') return 'unclear';
  if (Number(fmtChargeAh(trip.netAh, bands.calApplied.zeroed === true)) === 0) return 'unclear';
  return bands.netVerdict === 'in' ? 'gained' : 'lost';
}

/** The net figure's colour, and the line's: a direction in its colour, anything else dim (as the list always was). */
export function driveNetColor(t: Theme, v: DriveNetVerdict): string {
  return v === 'gained' ? t.good : v === 'lost' ? t.bad : t.textDim;
}

/**
 * The words for the simple view. Null for a drive in an excluded window: that drive shows its refusal sentence
 * instead, in full, never a shortened word for it.
 */
export function driveNetWords(v: DriveNetVerdict): string | null {
  switch (v) {
    case 'gained': return 'Battery gained charge';
    case 'lost': return 'Battery lost charge';
    case 'unclear': return 'No clear gain or loss';
    case 'unbanded': return 'Not judged yet';
    default: return null;
  }
}

/** A drive in a window excluded for current (the 10-18 ground test, an install change, a rail, interleaving). */
export function driveExcludedText(bands: Pick<TripBands, 'currentExcludedBy'> | null | undefined): string | null {
  if (!bands || bands.currentExcludedBy.length === 0) return null;
  return `In a window excluded for current (${bands.currentExcludedBy.map((k) => k.toLowerCase().replace(/_/g, ' ')).join(', ')}) - not comparable`;
}
