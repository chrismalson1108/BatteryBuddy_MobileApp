/**
 * Ask for Bluetooth and location once there is a reason to (E41): at app start and on every return to the
 * foreground, while the fleet has a vehicle with a monitor. lib/permissions askOnceThereIsAReason does the asking -
 * once per install for each, only for one iOS has not decided, only with the app on screen - so calling it often
 * costs a storage read.
 *
 * Chris, 2026-11-12: "It should just always ask". Waiting for a drive meant a phone restored from the cloud never
 * asked at all - its boards have no peripheral id until they pair, so nothing ever made the BleManager or started a
 * route - and Settings › BatteryBuddy had no row to switch on.
 */
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { useApp } from '../state/store';
import { askOnceThereIsAReason, fleetHasMonitor } from './permissions';

export function useAskOnceThereIsAReason(enabled: boolean): void {
  // A boolean selector: the root layout re-renders when a monitor appears or goes, not on every store write.
  const hasMonitor = useApp((s) => fleetHasMonitor(s.fleet));
  useEffect(() => {
    if (!enabled || !hasMonitor) return;
    const ask = () => { void askOnceThereIsAReason(true).catch(() => {}); };
    ask();
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') ask(); });
    return () => sub.remove();
  }, [enabled, hasMonitor]);
}
