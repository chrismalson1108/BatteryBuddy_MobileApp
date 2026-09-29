/**
 * The same quantity by several methods, side by side.
 *
 * ⚠️ THE HEADLINE IS THE TEAM'S METHOD AND THE OTHERS ARE SUBORDINATE TO IT
 * VISUALLY. Three equal-weight numbers read as "the app cannot decide"; one
 * figure with its workings underneath reads as a measurement with evidence.
 * The comparison exists to validate the algorithm, not to hedge about it.
 */
import React, { useState } from 'react';
import { View, Text, Pressable } from 'react-native';

import type { MethodResult } from '../domain/methods';
import { Body, Caption, Card, Divider, Row } from './components';
import { radius, space, type as T, useTheme } from './theme';

function fmt(m: MethodResult): string {
  if (m.value == null) return '—';
  if (m.unit === 'days') {
    return m.value >= 365 ? `${(m.value / 365).toFixed(1)} yr` : `${Math.round(m.value)} d`;
  }
  // Milliohms carry two decimals: a crank R0 is around 5 mOhm and the whole
  // point of showing two temperature curves side by side is the gap between
  // them, which one decimal would round away.
  if (m.unit === 'mohm') return `${m.value.toFixed(2)} mΩ`;
  // ⚠️ THREE DECIMALS. These methods differ by tens of millivolts and the
  // flooded OCV curve runs about 8 mV per 1 % SoC, so rounding to two would
  // collapse a 3-point disagreement in state of charge into a shared number.
  if (m.unit === 'volts') return `${m.value.toFixed(3)} V`;
  return `${m.value.toFixed(1)}%`;
}

export function MethodComparison({
  title, methods, hint,
}: { title: string; methods: MethodResult[]; hint?: string }) {
  const t = useTheme();
  const [openId, setOpenId] = useState<string | null>(null);
  const primary = methods.find((m) => m.primary) ?? methods[0];
  const others = methods.filter((m) => m !== primary);

  return (
    <Card>
      <Row style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
        <Caption>{title}</Caption>
        <Text style={[T.title, { color: primary.value == null ? t.textDim : t.text }]}>
          {fmt(primary)}
        </Text>
      </Row>
      <Caption style={{ marginTop: 2 }}>{primary.label}</Caption>
      {/* ⚠️ WHY IT IS BLANK, NOT JUST THAT IT IS. A dash with no explanation on
          a health screen reads as a broken app; the caveat says which input is
          missing, which is usually something the user can supply. */}
      {primary.value == null ? (
        <Caption style={{ marginTop: space.xs, color: t.watch }}>{primary.caveat}</Caption>
      ) : null}

      {others.length ? (
        <>
          <Divider />
          <Caption style={{ marginBottom: space.xs }}>Compared with</Caption>
          {others.map((m) => {
            const open = openId === m.id;
            return (
              <Pressable
                key={m.id}
                onPress={() => setOpenId(open ? null : m.id)}
                accessibilityRole="button"
                accessibilityLabel={`${m.label}, ${fmt(m)}. Tap for how it is calculated.`}
                style={{ paddingVertical: 8 }}
              >
                {/* ⚠️ THE LABEL SHRINKS, THE NUMBER NEVER DOES. flexShrink
                    defaults to 0 in React Native, so without this a long label
                    is laid out at its intrinsic width and pushes the value off
                    the right edge. MEASURED on an iPhone 16e: the card's inner
                    width is 326pt (390 − 2x16 screen − 2x16 card) and
                    "Resistance vs rating, CDR temperature curve" alone is
                    306.9pt at 15pt — this is Luke's "text runs off page with
                    16e for resistance section". With flexShrink the label
                    re-measures to 259.7pt, wraps to two lines, and the value
                    sits flush at the edge.
                    alignItems flex-start so a wrapped label top-aligns with its
                    number instead of centring against it. */}
                <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <Body dim style={{ flexShrink: 1 }}>{m.label}</Body>
                  <Body style={{ color: m.value == null ? t.textDim : t.text, fontWeight: '600', flexShrink: 0 }}>
                    {fmt(m)}
                  </Body>
                </Row>
                {open ? (
                  <View style={{
                    marginTop: 6, padding: 10, borderRadius: radius.md, backgroundColor: t.surfaceAlt,
                  }}>
                    <Caption>{m.basis}</Caption>
                    <Caption style={{ marginTop: 4, color: t.watch }}>{m.caveat}</Caption>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </>
      ) : null}
      {hint ? <Caption style={{ marginTop: space.sm }}>{hint}</Caption> : null}
    </Card>
  );
}
