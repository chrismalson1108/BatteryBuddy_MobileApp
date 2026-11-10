/**
 * "Recover missing starts from the monitor" (store.recoverMissingCranks).
 *
 * For a tester: a board that restarted its numbering (a USB flash that moved
 * or formatted its crank store) recorded starts under numbers the phone
 * already held, and before src/domain/crankKey.ts the phone dropped every one
 * of them. The normal sync only asks for "newer than my newest number", so
 * starts lost that way never come back on their own; this re-reads the whole
 * list the monitor still holds and stores what is missing.
 *
 * Shown on the car screen (Battery and monitor) and in Developer Mode. Only
 * usable while THIS car's monitor is connected; otherwise it says why.
 */
import React, { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useApp } from '../state/store';
import { recoverUnavailableReason } from '../domain/recoverStarts';
import { Button, Caption } from './components';
import { space } from './theme';

export function RecoverStarts({ deviceId }: { deviceId: string | null | undefined }) {
  const { activeDeviceId, phase, syncing, recover } = useApp(useShallow((s) => ({
    activeDeviceId: s.activeDeviceId, phase: s.connection.phase, syncing: s.syncProgress != null,
    recover: s.recoverMissingCranks,
  })));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const why = recoverUnavailableReason({ deviceId, activeDeviceId, phase, syncing: syncing && !busy });

  const run = async () => {
    setBusy(true);
    setResult(null);
    try {
      const r = await recover();
      setResult(r.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button testID="recover-starts" label="Recover missing starts from the monitor" variant="secondary"
        style={{ marginTop: space.sm }} disabled={why != null} loading={busy} onPress={() => { void run(); }} />
      <Caption testID="recover-starts-note" style={{ marginTop: space.xs }}>
        {result ?? why ?? 'Re-reads every start the monitor still holds and adds any this phone is missing - for example after the monitor restarted its numbering. Nothing already stored is changed.'}
      </Caption>
    </>
  );
}
