/**
 * How BatteryBuddy measures (E46 spec C.6, reached from Settings › Advanced): three short cards and what the app does
 * not claim yet. ⚠️ NO LIVE NUMBERS, AND NO TIER SENTENCE RETYPED: the tiers are rendered from TIER_LABEL / TIER_TEXT
 * (domain/qualifier.ts), so this page can never describe a tier differently from the figure that carries it. The
 * current offset comes from CURRENT_OFFSET_WORST_CASE_A, the same constant the parked-current verdict uses.
 * Every sentence is pinned by __tests__/e46P4How.test.tsx.
 */
import React, { useEffect } from 'react';
import { ScrollView, View } from 'react-native';
import { useNavigation } from 'expo-router';

import { CURRENT_OFFSET_WORST_CASE_A } from '../domain/parasitic';
import { TIER_LABEL, TIER_TEXT, type Tier } from '../domain/qualifier';
import { Body, Card, Heading, Screen } from '../ui/components';
import { contentStyle, MEASURE, useLayout } from '../ui/layout';
import { space, useTheme } from '../ui/theme';

export const HOW_TITLE = 'How BatteryBuddy measures';

export const HOW_ENGINE_START = 'Voltage and current are sampled at the same instant, so R = ΔV ÷ ΔI.';
export const HOW_CHARGE = [
  'The resting voltage after the battery settles, and between rests the monitor\'s count of current in and out, which '
    + 'drifts until the monitor is zeroed.',
  'A resting reading is refused when the settling curve does not look like a battery\'s.',
] as const;
export const HOW_NOT_CLAIMED = [
  `Current readings can be out by about ±${CURRENT_OFFSET_WORST_CASE_A.toFixed(1)} A until the monitor is zeroed.`,
  'A new battery\'s health starts as an early estimate, and the app says how sure it is each time.',
] as const;

/** The tiers in the order a figure falls through them. Withheld's sentence carries a '<reason>' slot: here, no reason. */
export const HOW_TIERS: readonly Tier[] = ['confirmed', 'good', 'estimated', 'rough', 'withheld'];
export function howTierSentence(tier: Tier): string {
  return TIER_TEXT[tier].replace(/:\s*<reason>\.?$/, '.');
}

export default function HowScreen() {
  const t = useTheme();
  const L = useLayout();
  const nav = useNavigation();
  useEffect(() => { nav.setOptions({ title: HOW_TITLE }); }, [nav]);
  const prose = { maxWidth: MEASURE };

  return (
    <Screen>
      <ScrollView testID="how-scroll" contentContainerStyle={[contentStyle(L, 'reading'), { paddingTop: L.pad, paddingBottom: 60, gap: L.gap }]}>
        <Card testID="how-engine-start">
          <Heading>Engine start</Heading>
          <Body dim style={[prose, { marginTop: space.xs }]}>{HOW_ENGINE_START}</Body>
        </Card>
        <Card testID="how-charge">
          <Heading>State of charge</Heading>
          {HOW_CHARGE.map((s) => <Body key={s} dim style={[prose, { marginTop: space.xs }]}>{s}</Body>)}
        </Card>
        <Card testID="how-tiers">
          <Heading>How sure each number is</Heading>
          {HOW_TIERS.map((tier) => (
            <View key={tier} style={[prose, { marginTop: space.sm }]}>
              <Body style={{ fontWeight: '600', color: t.text }}>{TIER_LABEL[tier]}</Body>
              <Body dim>{howTierSentence(tier)}</Body>
            </View>
          ))}
        </Card>
        <View testID="how-not-claimed" style={{ marginTop: space.sm }}>
          <Heading>What we don't claim yet</Heading>
          {HOW_NOT_CLAIMED.map((s) => <Body key={s} dim style={[prose, { marginTop: space.xs }]}>{s}</Body>)}
        </View>
      </ScrollView>
    </Screen>
  );
}
