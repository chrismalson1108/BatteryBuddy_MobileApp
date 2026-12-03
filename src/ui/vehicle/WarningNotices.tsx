/**
 * The two warnings that sit beside the health figure (E46 spec A.8.2 "Warning notices"): a sharp internal-resistance
 * rise (firmware 0.31.0+, RawFlag.RIN_JUMP: the same verdict the rin_jump alert raises) and a stuck temperature
 * sensor. Their text is unchanged.
 *
 * ⚠️ THE RISE IS A CALM LINE IN THE HERO, NOT AN AMBER CARD (the delegated decision taken after the spec: on consumer
 * default views a calm inline label over any amber warning card, in the spirit of Chris's "remove the warnings
 * period"). Whenever the rise decides the status (R9) the strip above it already says so in amber, so a card said it
 * twice. The words "Sharp internal-resistance rise" stay on the default view whatever rule the status is on (Chris,
 * 2026-11-04: "a warning is not an explanation"), and the paragraph is one tap away, word for word: nothing leaves
 * reach.
 *
 * ⚠️ THE STUCK SENSOR STAYS A CARD. It is a fault, not amber news: it is red, no status rule carries it (batteryStatus
 * has none), so this card is the only thing on the default view that says it, and it asks for something to be done
 * (power-cycle the monitor). Hiding that behind a tap would leave starts silently dropped from the health figure.
 */
import React from 'react';
import { View } from 'react-native';

import { Caption, MoreText, Notice } from '../components';
import { Glyph } from '../icons';
import type { Layout } from '../layout';
import { space, type Theme } from '../theme';

export const RIN_RISE_TITLE = 'Sharp internal-resistance rise';
export const RIN_RISE_TEXT = "The last qualifying start measured internal resistance more than 20% above this battery's own "
  + 'baseline, after correcting for temperature. A sudden rise is an early sign of a failing cell or a loose or corroded '
  + 'connection, often before the health figure moves. Check the terminals and clamps, and watch the next few starts; '
  + 'this clears by itself if the next qualifying start reads normally.';

/** The rise, as one calm line under the status: a small watch glyph, the title in body text, the paragraph one tap away. */
export function RinRiseLine({ t }: { t: Theme }) {
  return (
    <View testID="vehicle-rin-rise" style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingVertical: space.xs }}>
      <View style={{ paddingTop: 1 }}><Glyph name="triangle" color={t.watchText} /></View>
      <MoreText testID="vehicle-rin-rise-about-toggle" title={RIN_RISE_TITLE} color={t.text} style={{ flex: 1, minWidth: 0 }}>
        <Caption style={{ color: t.textDim }}>{RIN_RISE_TEXT}</Caption>
      </MoreText>
    </View>
  );
}

export function WarningNotices({ L, stuckByBoard, stuckByLog }: {
  L: Layout; stuckByBoard: boolean; stuckByLog: boolean;
}) {
  if (!stuckByBoard && !stuckByLog) return null;
  return (
    <View testID="vehicle-warnings" style={{ gap: L.gap }}>
      <Notice tone="bad" glyph="triangle" title="Temperature sensor stuck" testID="vehicle-temp-stuck">
        {(stuckByLog
          ? "The monitor's temperature reading has held one value for hours, through drives, so it is not measuring. "
          : 'The monitor reports its temperature sensor stuck and is withholding temperature. ')
          + 'Starts taken while it is stuck are left out of the health figure, because they cannot be corrected to 25 °C. '
          + 'Disconnect the monitor from the battery for a few seconds to power-cycle the sensor; if it comes back '
          + 'stuck, the sensor needs looking at.'}
      </Notice>
    </View>
  );
}
