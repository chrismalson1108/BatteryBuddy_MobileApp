/**
 * The two warnings that sit beside the health figure (E46 spec A.8.2 "Warning notices"): a sharp internal-resistance
 * rise (firmware 0.31.0+, RawFlag.RIN_JUMP: the same verdict the rin_jump alert raises) and a stuck temperature
 * sensor. Their text is unchanged; they are the shared Notice now, in the watch and bad tones.
 *
 * ⚠️ A WARNING, SO NOT BEHIND A TAP: only the jump check's routine states moved into "How sure is this?".
 */
import React from 'react';
import { View } from 'react-native';

import { Notice } from '../components';
import type { Layout } from '../layout';

export function WarningNotices({ L, rinRise, stuckByBoard, stuckByLog }: {
  L: Layout; rinRise: boolean; stuckByBoard: boolean; stuckByLog: boolean;
}) {
  if (!rinRise && !stuckByBoard && !stuckByLog) return null;
  return (
    <View testID="vehicle-warnings" style={{ gap: L.gap }}>
      {rinRise ? (
        <Notice tone="watch" title="Sharp internal-resistance rise" testID="vehicle-rin-rise">
          The last qualifying start measured internal resistance more than 20% above this battery's own baseline,
          after correcting for temperature. A sudden rise is an early sign of a failing cell or a loose or corroded
          connection, often before the health figure moves. Check the terminals and clamps, and watch the next
          few starts; this clears by itself if the next qualifying start reads normally.
        </Notice>
      ) : null}
      {stuckByBoard || stuckByLog ? (
        <Notice tone="bad" glyph="triangle" title="Temperature sensor stuck" testID="vehicle-temp-stuck">
          {(stuckByLog
            ? "The monitor's temperature reading has held one value for hours, through drives, so it is not measuring. "
            : 'The monitor reports its temperature sensor stuck and is withholding temperature. ')
            + 'Starts taken while it is stuck are left out of the health figure, because they cannot be corrected to 25 °C. '
            + 'Disconnect the monitor from the battery for a few seconds to power-cycle the sensor; if it comes back '
            + 'stuck, the sensor needs looking at.'}
        </Notice>
      ) : null}
    </View>
  );
}
