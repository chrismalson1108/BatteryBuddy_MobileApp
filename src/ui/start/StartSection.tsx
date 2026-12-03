/**
 * One section of the engine-start screen (E46 spec A.8.3): a SectionRow that owns whether it is open. Closed by default
 * on compact and medium, open by default at expanded (`defaultOpen`), and kept open or closed across a resize: the
 * screen renders the same tree at every width (Columns), so this state is never remounted.
 *
 * Its own hook, not the screen's: the screen adds no hook for it (spec C.0).
 * ⚠️ NAME testID `crank-<thing>-toggle`, so the screen tests' disclosure helper opens it (test-utils/vehicleDisclosures).
 */
import React, { useState } from 'react';
import { View } from 'react-native';

import { SectionRow } from '../components';
import { space } from '../theme';

export function StartSection({ testID, title, summary, summaryColor, defaultOpen, children }: {
  testID: string; title: string; summary?: string | null; summaryColor?: string; defaultOpen: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <View style={{ gap: space.sm }}>
      <SectionRow testID={testID} title={title} summary={summary} summaryColor={summaryColor} open={open} onToggle={() => setOpen((o) => !o)} />
      {open ? children : null}
    </View>
  );
}
