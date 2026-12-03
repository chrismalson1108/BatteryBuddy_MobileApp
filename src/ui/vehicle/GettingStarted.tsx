/**
 * "What happens next" (E46 spec A.8.2), only while the status is R2: no data at all, so there are no charts to push
 * down. Each row comes from an existing value and states a CONDITION, never a date or a count of starts (no sentence
 * here promises what will happen next, vehicleView.ts).
 */
import React from 'react';
import { Text, View } from 'react-native';

import { Button, Card, Heading, MAX_FONT_SCALE } from '../components';
import { Glyph } from '../icons';
import { space, type as T, type Theme } from '../theme';

function Step({ t, done, text, action }: { t: Theme; done: boolean; text: string; action?: React.ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.sm }} accessible={!action}
      accessibilityLabel={`${done ? 'Done' : 'Not yet'}: ${text}`}>
      <View style={{ paddingTop: 1 }}><Glyph name={done ? 'check' : 'hourglass'} color={done ? t.goodText : t.textDim} /></View>
      <View style={{ flex: 1, minWidth: 0, gap: space.xs, alignItems: 'flex-start' }}>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.subhead, { color: t.text }]}>{text}</Text>
        {action}
      </View>
    </View>
  );
}

export function GettingStarted({ t, connected, chargeKnown, healthKnown, onConnect }: {
  t: Theme; connected: boolean; chargeKnown: boolean; healthKnown: boolean; onConnect: () => void;
}) {
  return (
    <Card testID="vehicle-getting-started">
      <Heading>What happens next</Heading>
      <View style={{ marginTop: space.md, gap: space.md }}>
        <Step t={t} done={connected} text={connected ? 'Monitor connected' : 'Connect the monitor'}
          action={connected ? null : <Button label="Connect" variant="secondary" size="compact" fullWidth={false} onPress={onConnect} />} />
        <Step t={t} done={chargeKnown} text="First charge reading: after the car has been parked for about an hour" />
        <Step t={t} done={healthKnown} text="State of health: after a few measurable engine starts" />
      </View>
    </Card>
  );
}
