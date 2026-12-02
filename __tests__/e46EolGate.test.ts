/**
 * The end-of-life card gives no verdict the health figure above it withheld (PR #149 question 2, decided under Chris's
 * delegation on 2026-12-02). Before this, the gate read only `soh.band`, and a health figure withheld for width (E12)
 * still carries a band: with 30 days of log the Silverback Corolla's figure was withheld (range 52-100 %) while its
 * End-of-life row still showed.
 */
import { eolGate, EOL_WITHHELD_HEALTH, EOL_WITHHELD_LEARNED } from '../src/state/fleetHealth';

const q = (tier: 'confirmed' | 'good' | 'estimated' | 'rough' | 'withheld') => ({ tier }) as never;

describe('eolGate', () => {
  test('a health figure withheld for width: no card, and it says why', () => {
    expect(eolGate({ band: 'good', basis: 'rated', q: q('withheld') }, false)).toEqual({ compute: false, withheld: EOL_WITHHELD_HEALTH });
    expect(eolGate({ band: 'watch', basis: 'baseline', q: q('withheld') }, false)).toEqual({ compute: false, withheld: EOL_WITHHELD_HEALTH });
  });

  test('a health figure with a tier: the card is computed, as before', () => {
    for (const t of ['confirmed', 'good', 'estimated', 'rough'] as const)
      expect(eolGate({ band: 'good', basis: 'rated', q: q(t) }, false)).toEqual({ compute: true, withheld: null });
  });

  test('unknown band, no figure, or the learned basis: as before', () => {
    expect(eolGate({ band: 'unknown', basis: 'insufficient-data', q: null }, false)).toEqual({ compute: false, withheld: null });
    expect(eolGate(null, false)).toEqual({ compute: false, withheld: null });
    expect(eolGate({ band: 'good', basis: 'learned', q: q('rough') }, false)).toEqual({ compute: false, withheld: null });
    expect(eolGate({ band: 'good', basis: 'rated', q: q('good') }, true)).toEqual({ compute: false, withheld: EOL_WITHHELD_LEARNED });
  });

  test('a band with no qualified figure yet (q null) keeps today\'s behaviour', () => {
    expect(eolGate({ band: 'good', basis: 'rated', q: null }, false)).toEqual({ compute: true, withheld: null });
  });
});
