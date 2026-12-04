/**
 * E46 P5 (spec A.8.10, A.8.11): the labelled step strip shared by Add a monitor ("1 Find the monitor · 2 Set up the
 * battery") and Set up battery ("Vehicle · Battery · Details"). Plain text with the current step bold: it replaces
 * the unlabelled StepDots, whose bars said how far along you were but not what any step was.
 */
import React from 'react';
import { Text } from 'react-native';

import { MAX_FONT_SCALE } from '../components';
import { type as T, useTheme } from '../theme';

export function StepStrip({ steps, current, numbered = false, testID = 'setup-steps' }: {
  steps: readonly string[]; current: number; numbered?: boolean; testID?: string;
}) {
  const t = useTheme();
  const name = (s: string, i: number) => (numbered ? `${i + 1} ${s}` : s);
  const here = Math.max(0, Math.min(steps.length - 1, current));
  return (
    <Text
      testID={testID}
      accessibilityRole="text"
      accessibilityLabel={`Step ${here + 1} of ${steps.length}: ${steps[here]}`}
      maxFontSizeMultiplier={MAX_FONT_SCALE}
      style={[T.caption, { color: t.textDim }]}
    >
      {steps.map((s, i) => (
        <React.Fragment key={s}>
          {i > 0 ? ' · ' : ''}
          <Text testID={i === here ? `${testID}-current` : undefined}
            style={i === here ? { color: t.text, fontWeight: '700' } : null}>
            {name(s, i)}
          </Text>
        </React.Fragment>
      ))}
    </Text>
  );
}
