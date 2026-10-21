/**
 * How the rest screens label a resting reading (plan B4.2, OCV-1): a tier
 * pill from the reading's own qualifier (restReadings Best.quality.socQ,
 * ocvQuality.qualifiedReading) in place of the old "Settled" and
 * "Rested 4 h+ - may read high" pills, its charge only when the qualifier
 * gives one, and its time on B3.1's single rest clock.
 *
 * ⚠️ NO PERCENTAGE WHERE THE QUALIFIER WITHHOLDS ONE. A 4-10 h reading on
 * 733a is withheld (the settling bound plus the unresolved beyond-12 h term
 * is wider than the Rough bar); printing impliedSocPct beside a "may read
 * high" hint was publishing the number the qualifier refuses.
 */
import type { Best } from '../domain/restReadings';
import { displayRange, displayText, type Qualified } from '../domain/qualifier';
import { tierWord } from '../domain/socCharge';

/** The caps that mean "the battery had not settled yet" (rest clock, or the board's 65-minute prediction). */
const SETTLING_CAPS = new Set(['rest-under-12h', 'settling-under-65min', 'board-65-prediction']);

export interface RestTierPill { label: string; tone: 'good' | 'watch' | 'unknown'; filled: boolean }

/** The qualifier of a Best's charge figure, or null when buildRests was not given the chemistry. */
export function restSocQ(b: Pick<Best, 'quality'> | null | undefined): Qualified | null {
  return b?.quality?.socQ ?? null;
}

/** The tier pill for a Best (null for no Best). */
export function restTierPill(b: Pick<Best, 'kind' | 'quality'> | null | undefined): RestTierPill | null {
  if (!b) return null;
  if (b.kind === 'settling') return { label: 'Still settling', tone: 'unknown', filled: true };
  const q = restSocQ(b);
  if (!q) return { label: 'Not qualified', tone: 'unknown', filled: false };
  const settling = q.caps.some((c) => SETTLING_CAPS.has(c));
  switch (q.tier) {
    case 'confirmed': case 'good': return { label: tierWord(q.tier), tone: 'good', filled: true };
    case 'estimated': return { label: 'Estimated', tone: 'good', filled: false };
    case 'rough': return { label: settling ? 'Rough - still settling' : 'Rough', tone: 'watch', filled: false };
    case 'withheld':
      if (q.caps.includes('temperature-invalid')) return { label: 'No charge figure - temperature not measured', tone: 'unknown', filled: false };
      return { label: settling ? 'No charge figure - still settling' : 'No charge figure', tone: 'unknown', filled: false };
  }
}

/** "≈85%" when the qualifier gives a charge figure; null otherwise (and for a reading still settling). */
export function restChargeText(b: Pick<Best, 'kind' | 'quality'> | null | undefined): string | null {
  const q = restSocQ(b);
  if (!b || b.kind === 'settling' || !q || q.tier === 'withheld' || q.value == null) return null;
  return displayText(q);
}

/** "Rough, 70-95%" / "no charge figure - <why>" for a hint line. */
export function restChargeHint(b: Pick<Best, 'kind' | 'quality'> | null | undefined): string | null {
  const q = restSocQ(b);
  if (!b || !q) return null;
  if (q.tier === 'withheld' || q.value == null) {
    const settling = q.caps.some((c) => SETTLING_CAPS.has(c)) && !q.caps.includes('temperature-invalid');
    return settling ? `no charge figure yet - still settling (${q.reason || 'not computed'})` : `no charge figure - ${q.reason || 'not computed'}`;
  }
  const r = displayRange(q);
  return `${tierWord(q.tier)}${r ? `, ${r}` : ''}${q.reason ? ` - ${q.reason}` : ''}`;
}

/**
 * "5.0 h after engine stop" on B3.1's single rest clock: the time since the
 * engine stopped when the log saw the stop, else since the log on this phone
 * began (a lower bound).
 */
export function hoursAfterStopText(sinceS: number | null | undefined, engineOff: boolean): string | null {
  if (sinceS == null || !Number.isFinite(sinceS) || sinceS < 0) return null;
  const h = sinceS < 3600 ? `${Math.max(1, Math.round(sinceS / 60))} min` : `${(sinceS / 3600).toFixed(1)} h`;
  return engineOff ? `${h} after engine stop` : `${h} after the log on this phone began`;
}
