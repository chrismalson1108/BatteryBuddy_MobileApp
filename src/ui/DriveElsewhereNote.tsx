/**
 * E43 (Chris, 2026-11-15): the user's choice of board wins the one Bluetooth
 * link - Developer Mode on a bench board, Live Diagnostics on another board -
 * while a car's drive keeps recording its route on GPS. This one line says so,
 * so a car whose live numbers stop updating mid-drive is not mistaken for a
 * fault.
 *
 * It reads the recording board through linkKeeper (which asks the trip
 * tracker), every few seconds while shown: the tracker is not a store.
 */
import React, { useEffect, useState } from 'react';

import { useApp } from '../state/store';
import { recordingElsewhere } from '../state/linkKeeper';
import { Caption } from './components';
import { useTheme } from './theme';

const RECHECK_MS = 3_000;

export function DriveElsewhereNote() {
  const t = useTheme();
  const activeDeviceId = useApp((s) => s.activeDeviceId);
  const fleet = useApp((s) => s.fleet);
  const [rec, setRec] = useState<string | null>(() => recordingElsewhere(activeDeviceId));
  useEffect(() => {
    setRec(recordingElsewhere(activeDeviceId));
    if (!activeDeviceId) return undefined;
    const timer = setInterval(() => setRec(recordingElsewhere(activeDeviceId)), RECHECK_MS);
    return () => clearInterval(timer);
  }, [activeDeviceId]);
  if (!rec) return null;
  const name = fleet.find((f) => f.device?.device_id === rec)?.vehicle.name ?? 'the car';
  return (
    <Caption testID="drive-elsewhere-note" style={{ color: t.watch }}>
      {`${name}'s drive is still recording its route; its live data pauses while this board is connected.`}
    </Caption>
  );
}
