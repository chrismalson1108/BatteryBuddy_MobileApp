/**
 * A qualified figure: the number, its range and a tier pill (B1.5, PRE-1).
 * Tapping it opens a sheet listing every term (label, ± value, source kind,
 * citation) and "To improve: ...".
 *
 * ⚠️ THE RANGE IS PART OF THE NUMBER. A figure shown without its range or tier
 * reads as a measurement whatever it really is; this component is the only
 * way a qualified figure reaches a screen, so it always shows all three, and a
 * withheld figure shows '—' with the reason rather than a blank.
 */
import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { PROVENANCE } from '../domain/provenance';
import {
  displayRange, displayText, tierText, type Qualified, type Term, type Tier,
} from '../domain/qualifier';
import { Caption, Pill, Row } from './components';
import { radius, space, type as T, useTheme, type Theme } from './theme';

export const TIER_LABEL: Readonly<Record<Tier, string>> = {
  confirmed: 'Confirmed', good: 'Good', estimated: 'Estimated', rough: 'Rough', withheld: 'Withheld',
};

export function tierColor(t: Theme, tier: Tier): string {
  switch (tier) {
    case 'confirmed': case 'good': return t.good;
    case 'estimated': return t.watch;
    case 'rough': return t.bad;
    default: return t.unknown;
  }
}

/** A term's size as text in the figure's own units ("−162 mV / +0"). */
export function termText(q: Pick<Qualified, 'quantity'>, term: Term): string {
  const k = term.kind === 'sigma' ? 2 : 1;
  const f = (x: number) => {
    const v = x * k;
    if (!Number.isFinite(v)) return '∞';
    switch (q.quantity) {
      case 'charge_pct': case 'health_pct': return `${v.toFixed(1)} pts`;
      case 'rest_volts': return `${Math.round(v * 1000)} mV`;
      case 'amps': return `${(v * 1000).toFixed(0)} mA`;
      case 'amp_hours': return `${v.toFixed(2)} Ah`;
      case 'cca': return `${Math.round(v)} CCA`;
      case 'r_mohm': return `${v.toFixed(2)} mΩ`;
      case 'eol_months': return `${v.toFixed(0)} months`;
    }
  };
  if (term.lo === term.hi) return `±${f(term.lo)}`;
  return `−${f(term.lo)} / +${f(term.hi)}`;
}

export function QualifiedFigure({
  q, label, big = false,
}: { q: Qualified; label?: string; big?: boolean }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const range = displayRange(q);
  const text = q.tier === 'withheld' ? '—' : displayText(q);
  return (
    <Pressable
      onPress={() => setOpen((o) => !o)}
      accessibilityRole="button"
      accessibilityLabel={`${label ? `${label}, ` : ''}${displayText(q)}${range ? `, range ${range}` : ''}, ${TIER_LABEL[q.tier]}. Tap for what the range is made of.`}
    >
      <Row style={{ alignItems: 'baseline', justifyContent: 'space-between' }}>
        <View style={{ flexShrink: 1 }}>
          {label ? <Caption>{label}</Caption> : null}
          <Text style={[big ? T.display : T.title, { color: q.tier === 'withheld' ? t.textDim : t.text }]}>{text}</Text>
          {range ? <Caption style={{ marginTop: 2 }}>{`Range ${range}`}</Caption> : null}
          {q.tier === 'withheld' ? (
            <Caption style={{ marginTop: 2, color: t.watch }}>{tierText(q)}</Caption>
          ) : null}
        </View>
        <Pill label={TIER_LABEL[q.tier]} color={tierColor(t, q.tier)} />
      </Row>
      {open ? (
        <View testID="qualified-sheet" style={{ marginTop: space.sm, padding: 10, borderRadius: radius.md, backgroundColor: t.surfaceAlt }}>
          <Caption>{tierText(q)}</Caption>
          {q.terms.map((term, i) => {
            const p = PROVENANCE[term.id];
            return (
              <View key={`${term.id}:${i}`} style={{ marginTop: 6 }}>
                <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <Caption style={{ flexShrink: 1, color: t.text }}>
                    {`${term.label}${term.resolved ? '' : ' (not yet resolved)'}`}
                  </Caption>
                  <Caption style={{ flexShrink: 0, color: t.text }}>{termText(q, term)}</Caption>
                </Row>
                <Caption style={{ color: t.textFaint }}>{`${p.kind}: ${p.citation}`}</Caption>
              </View>
            );
          })}
          {q.unlocks.length ? (
            <Caption style={{ marginTop: 8, color: t.accent }}>{`To improve: ${q.unlocks.join(' ')}`}</Caption>
          ) : null}
        </View>
      ) : null}
    </Pressable>
  );
}
