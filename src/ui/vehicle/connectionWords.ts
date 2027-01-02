/**
 * The connection row's words (E46 spec A.8.2 "Connection row", A.9 rows 18-21).
 *
 * ⚠️ lastError WAS SET AND NEVER RENDERED. store.connectTo stores the transport's reason (bleTransport.waitForPoweredOn:
 * "Bluetooth is turned off", "Bluetooth permission denied") and the old banner showed none of it, so [Connect] on the
 * device that does not hold the link did nothing visible. Each reason now has a row that says what is wrong in plain
 * words; the raw message stays for Developer Mode and Problems & events.
 *
 * ⚠️ NO STATE MAKES THE ROW ITSELF PRESSABLE. The old banner disconnected on a tap of "Live": a visitor at the booth
 * tapping the status ended the demo. Actions are named buttons only, and Disconnect lives in Battery and monitor,
 * behind a confirmation.
 */

/** The exact reasons bleTransport throws (waitForPoweredOn, :196-198 and :1023) and store.connectTo stores in lastError. */
export const BLUETOOTH_OFF_ERROR = 'Bluetooth is turned off';
export const BLUETOOTH_DENIED_ERROR = 'Bluetooth permission denied';
/** The adapter reports Unsupported (an iOS simulator does): no attempt can succeed, so the row offers none. */
export const BLUETOOTH_UNAVAILABLE_ERROR = 'Bluetooth is not available on this device';

/** The reasons that are about this phone's Bluetooth, not about one monitor: true for every vehicle on the screen. */
const ADAPTER_ERRORS: ReadonlySet<string> = new Set([BLUETOOTH_OFF_ERROR, BLUETOOTH_DENIED_ERROR, BLUETOOTH_UNAVAILABLE_ERROR]);

/**
 * The lastError this vehicle's row may speak of.
 *
 * ⚠️ lastError IS ONE STORE-WIDE STRING (store.ts), set by whichever board's attempt failed last, including
 * autoConnectNearby's walk over every paired monitor. So "Couldn't connect" on a vehicle nobody tried would be false:
 * a generic failure is shown only once this row's own Connect / Try again has failed (`ownFailed`). The adapter-level
 * reasons (Bluetooth off, not allowed, not available) are true of every vehicle and always speak.
 */
export function rowError(lastError: string | null, ownFailed: boolean): string | null {
  const err = lastError?.trim() || null;
  if (err == null) return null;
  return ADAPTER_ERRORS.has(err) || ownFailed ? err : null;
}

export type ConnectionKind = 'live' | 'connecting' | 'reconnecting' | 'bluetooth-off' | 'bluetooth-denied' | 'bluetooth-unavailable'
  | 'failed' | 'idle' | 'no-monitor' | 'asleep' | 'waking';
export type ConnectionAction = 'stop' | 'open-settings' | 'try-again' | 'connect' | 'add-monitor' | null;

export interface ConnectionWords {
  kind: ConnectionKind;
  /** The chip's words. */
  chip: string;
  /** The one button the row offers (44 pt), if any. */
  action: ConnectionAction;
  actionLabel: string | null;
  /** The plain second line, if any. */
  line: string | null;
}

/** Phases in which a link is being made (the store's connection.phase). */
const CONNECTING_PHASES = new Set(['connecting', 'discovering', 'scanning']);

/**
 * The row for the state the screen is in. `hasMonitor`: this vehicle has a paired monitor (a device row). `lastError`
 * only speaks when nothing is connected or connecting: a reason from an attempt that has since succeeded, or is being
 * retried, is not the current state.
 */
export interface ConnectionInput {
  isLive: boolean; phase: string; reconnecting: boolean; hasMonitor: boolean; lastError: string | null;
  /** The monitor's own label, never its hardware ID (that is under Technical details > For testers). */
  monitorLabel: string | null;
  /** wakeWaitWords(periodS) when likelyAsleep() says so or a scan showed the mark; null otherwise. */
  asleepWait?: string | null;
}

export function connectionWords(o: ConnectionInput): ConnectionWords {
  if (o.isLive) {
    return { kind: 'live', chip: 'Live', action: null, actionLabel: null, line: o.monitorLabel ? `Live from ${o.monitorLabel}` : 'Live from the monitor' };
  }
  if (o.asleepWait && o.hasMonitor && (o.phase === 'connecting' || o.phase === 'scanning' || o.reconnecting)) {
    return {
      kind: 'waking', chip: 'Waking the monitor…', action: 'stop', actionLabel: 'Stop',
      line: `It is asleep to save the battery. This can take ${o.asleepWait}. Stay near the car.`,
    };
  }
  if (CONNECTING_PHASES.has(o.phase)) return { kind: 'connecting', chip: 'Connecting…', action: null, actionLabel: null, line: null };
  if (o.reconnecting) {
    return {
      kind: 'reconnecting', chip: 'Looking for the monitor…', action: 'stop', actionLabel: 'Stop',
      line: 'It may be out of range, or connected to another phone or iPad.',
    };
  }
  if (!o.hasMonitor) return { kind: 'no-monitor', chip: 'No monitor yet', action: 'add-monitor', actionLabel: 'Add a monitor', line: null };
  const err = o.lastError?.trim() || null;
  if (err === BLUETOOTH_OFF_ERROR) {
    return { kind: 'bluetooth-off', chip: 'Bluetooth is off', action: null, actionLabel: null, line: 'Turn on Bluetooth in Control Center to connect.' };
  }
  if (err === BLUETOOTH_DENIED_ERROR) {
    return {
      kind: 'bluetooth-denied', chip: 'Bluetooth not allowed', action: 'open-settings', actionLabel: 'Open Settings',
      line: 'BatteryBuddy needs Bluetooth to read the monitor.',
    };
  }
  if (err === BLUETOOTH_UNAVAILABLE_ERROR) {
    return {
      kind: 'bluetooth-unavailable', chip: 'No Bluetooth', action: null, actionLabel: null,
      line: "This device can't use Bluetooth, so it can't read the monitor.",
    };
  }
  if (o.asleepWait) {
    return {
      kind: 'asleep', chip: err ? "Couldn't connect" : 'Asleep', action: err ? 'try-again' : 'connect', actionLabel: err ? 'Try again' : 'Connect',
      line: `The monitor is probably asleep to save the battery. Connecting can take ${o.asleepWait}, near the car.`,
    };
  }
  if (err) {
    return {
      kind: 'failed', chip: "Couldn't connect", action: 'try-again', actionLabel: 'Try again',
      line: 'The monitor may be out of range, or connected to another phone or iPad.',
    };
  }
  return { kind: 'idle', chip: 'Not connected', action: 'connect', actionLabel: 'Connect', line: null };
}
