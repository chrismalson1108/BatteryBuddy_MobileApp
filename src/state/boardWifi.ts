/**
 * What each board said on GATT.WIFI, the last time a screen asked this session.
 *
 * ⚠️ IN MEMORY ONLY, AND ONLY WHAT THE BOARD ITSELF SAID. The setup screen,
 * the vehicle screen, Diagnostics and the firmware screen each read GATT.WIFI
 * over the live link; this keeps the answer so a screen opened later, or with
 * the link gone, knows whether the board runs the wifi16 build without
 * guessing from its flash size. Nothing here is persisted (a reflash over USB
 * can change the answer between launches), and `undefined` - never asked
 * this session - is not the same as `null` - asked, and the board has no WiFi.
 *
 * The firmware screen never installs on this memory alone: it reads the
 * board again before every install (firmwareUpdate.buildRefusal).
 */

import { create } from 'zustand';
import * as DB from '../db';
import type { WifiLink } from '../device/contract';

export interface BoardWifiRead {
  /** null = the board has no GATT.WIFI (a 4 MB build). */
  link: WifiLink | null;
  readAtMs: number;
}

export const useBoardWifi = create<{ byDevice: Record<string, BoardWifiRead> }>(() => ({ byDevice: {} }));

export function rememberBoardWifi(deviceId: string, link: WifiLink | null, nowMs: number = Date.now()): void {
  useBoardWifi.setState((s) => ({ byDevice: { ...s.byDevice, [deviceId]: { link, readAtMs: nowMs } } }));
}

/** This session's last read for the board, or undefined when none was made. */
export function knownBoardWifi(deviceId: string | null | undefined): BoardWifiRead | undefined {
  return deviceId ? useBoardWifi.getState().byDevice[deviceId] : undefined;
}

/** For tests. */
export function forgetBoardWifi(): void {
  useBoardWifi.setState({ byDevice: {} }, true);
}

/**
 * The vehicle screen's "WiFi reporting is available" card, dismissed per
 * device (domain/wifiUplink.showWifiPromptCard). Kept in sync_state like
 * problems:seen - local to this install, never pushed (sync_state is
 * per-install cursors, cloudSchemaDrift.test.ts) - as the epoch second of the
 * dismissal. "Not now" at the end of commissioning sets it too, so the card
 * does not ask again a moment later.
 */
export const WIFI_PROMPT_DISMISSED_SCOPE = 'wifi:prompt_dismissed';

/** Was the card dismissed for this board? A failed read is "no": the card is dismissible, never stuck. */
export async function wifiPromptDismissed(deviceId: string): Promise<boolean> {
  try {
    return (await DB.syncWatermark(WIFI_PROMPT_DISMISSED_SCOPE, deviceId)) > 0;
  } catch {
    return false;
  }
}

export async function dismissWifiPrompt(deviceId: string, nowS: number = Math.floor(Date.now() / 1000)): Promise<void> {
  await DB.setSyncWatermark(WIFI_PROMPT_DISMISSED_SCOPE, deviceId, nowS);
}
