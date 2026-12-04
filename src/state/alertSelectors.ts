/**
 * The store-level alert selectors for the UI (OPEN_WORK E46): the pure rules are domain/openAlerts.ts, these read the
 * store's own `alerts` and `fleet` and recompute only when either changes.
 */
import { useMemo } from 'react';

import type * as DB from '../db';
import { alertCounts, selectOpenAlerts, type AlertCounts } from '../domain/openAlerts';
import { useApp } from './store';

export { activeVehicleIds, alertCounts, attentionBannerText, selectOpenAlerts, type AlertCounts } from '../domain/openAlerts';

/** The store's open alerts, deduplicated and sorted, for active vehicles only. Recomputed only when either input changes. */
export function useOpenAlerts(): DB.AlertRow[] {
  const alerts = useApp((s) => s.alerts);
  const fleet = useApp((s) => s.fleet);
  return useMemo(() => selectOpenAlerts(alerts, fleet), [alerts, fleet]);
}

/** Counts for the home banner and the tab badge. */
export function useAlertCounts(): AlertCounts {
  const open = useOpenAlerts();
  return useMemo(() => alertCounts(open), [open]);
}
