/**
 * A qualified figure: the number, its range and a tier pill (B1.5, PRE-1).
 * Tapping it opens a sheet listing every term (label, ± value, source kind,
 * citation), the constituents of a mapped term (the volts terms behind
 * 'ocv-band', in volts) and "To improve: ...".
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
  displayRange, displayText, TIER_LABEL, tierText, wideRangeDisplay, type Qualified, type Term, type Tier,
} from '../domain/qualifier';
import { Caption, Pill, Row } from './components';
import { radius, space, type as T, useTheme, type Theme } from './theme';

/** The tier's word: defined once in qualifier.ts (B4.1 review), re-exported for the screens that import it here. */
export { TIER_LABEL };

export function tierColor(t: Theme, tier: Tier): string {
  switch (tier) {
    case 'confirmed': case 'good': return t.good;
    // ⚠️ NOT RED. Rough describes the figure, not the battery: a red pill under a healthy 95 % reads as a fault.
    // Red stays for faults and for a figure actually below a line.
    case 'estimated': case 'rough': return t.watch;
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

/** A constituent's size: volts terms in mV, otherwise the figure's own units. */
function constituentText(q: Pick<Qualified, 'quantity'>, term: Term): string {
  return termText(q.quantity === 'charge_pct' ? { quantity: 'rest_volts' } : q, term);
}

function TermRow({ q, term, text }: { q: Qualified; term: Term; text: string }) {
  const t = useTheme();
  const p = PROVENANCE[term.id];
  return (
    <View style={{ marginTop: 6 }}>
      <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <Caption style={{ flexShrink: 1, color: t.text }}>
          {`${term.label}${term.resolved ? '' : ' (not yet resolved)'}`}
        </Caption>
        <Caption style={{ flexShrink: 0, color: t.text }}>{text}</Caption>
      </Row>
      <Caption style={{ color: t.textFaint }}>{`${p.kind}: ${p.citation}`}</Caption>
    </View>
  );
}

export function QualifiedFigure({
  q, label, big = false,
}: { q: Qualified; label?: string; big?: boolean }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  // E12 (Chris, 2026-11-04): a health_pct withheld only for width still shows its number and range here.
  const wide = wideRangeDisplay(q);
  // No health range on screen (Chris, 2026-11-05, OPEN_WORK E21). The tier and the terms stay behind the tap.
  const range = q.quantity === 'health_pct' ? null : wide ? wide.range : displayRange(q);
  const text = q.tier === 'withheld' ? (wide ? wide.text : '—') : displayText(q);
  const a11yNumber = wide ? wide.text : displayText(q);
  return (
    <Pressable
      onPress={() => setOpen((o) => !o)}
      accessibilityRole="button"
      accessibilityLabel={`${label ? `${label}, ` : ''}${a11yNumber}${range ? `, range ${range}` : ''}, ${TIER_LABEL[q.tier]}. Tap for what the range is made of.`}
    >
      <Row style={{ alignItems: 'baseline', justifyContent: 'space-between' }}>
        <View style={{ flexShrink: 1 }}>
          {label ? <Caption>{label}</Caption> : null}
          <Text style={[big ? T.display : T.title, { color: q.tier === 'withheld' && !wide ? t.textDim : t.text }]}>{text}</Text>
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
          {q.terms.map((term, i) => <TermRow key={`${term.id}:${i}`} q={q} term={term} text={termText(q, term)} />)}
          {q.constituents && q.constituents.length ? (
            <View testID="qualified-constituents" style={{ marginTop: 8, paddingLeft: 8 }}>
              <Caption style={{ color: t.textDim }}>Made of (resting-voltage terms, combined before mapping):</Caption>
              {q.constituents.map((term, i) => (
                <TermRow key={`c:${term.id}:${i}`} q={q} term={term} text={constituentText(q, term)} />
              ))}
            </View>
          ) : null}
          {q.unlocks.length ? (
            <Caption style={{ marginTop: 8, color: t.accent }}>{`To improve: ${q.unlocks.join(' ')}`}</Caption>
          ) : null}
        </View>
      ) : null}
    </Pressable>
  );
}
