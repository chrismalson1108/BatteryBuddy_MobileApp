/**
 * What the phone lets BatteryBuddy use, and the one way to turn each of them on (E41).
 *
 * ⚠️ iOS LISTS A PERMISSION UNDER Settings › BatteryBuddy ONLY AFTER THE APP HAS ASKED FOR IT ONCE. Location used to be
 * asked for only when a drive began with a monitor connected (tripTracker ensurePermission), and Bluetooth only when
 * the BleManager was first made. So on a fresh phone the Drive screen said "Location is off for BatteryBuddy ... Allow
 * it in Settings - tap here", and the tap opened a Settings page with NO Location row on it (Chris, 2026-11-12: "when
 * I click open settings, the location services just isn't there, so it can't log trips"). Every control that turns a
 * permission on now goes through enablePermission(), which does the one thing that works for the state it finds:
 *   - never asked: the system prompt (and from then on iOS shows the row);
 *   - refused, or iOS will not ask again: Linking.openSettings(), where the row now exists;
 *   - location "While Using": ask for "Always" - iOS shows that prompt once; after that only Settings can change it.
 *
 * Its own module, importing only expo-location at the top: the native pieces it does not always need (Bluetooth,
 * notifications, the camera, storage) are required when used, so a screen can show the settings without loading the
 * BLE stack or registering anything. It must not import tripTracker, which registers background tasks at import.
 */
import { AppState, Linking } from 'react-native';
import * as Location from 'expo-location';

export type PermissionKey = 'bluetooth' | 'location' | 'notifications' | 'camera';

/** Every permission the app uses, in the order "Turn on everything" asks for them. */
export const PERMISSION_ORDER: readonly PermissionKey[] = ['bluetooth', 'location', 'notifications', 'camera'];

/**
 * One permission's state, as far as the app can read it.
 *
 * ⚠️ 'restricted' IS NEVER REPORTED TODAY. Screen Time or a profile blocking a permission is its own state in iOS, but
 * every module the app has folds it into "denied" (expo-location, expo-camera) or "Unauthorized" (react-native-ble-plx),
 * so it reads as 'denied' and is handled the same way. It is in the type so a reader that can tell has a place to say so.
 */
export type Access =
  | 'undetermined'   // never asked: enable shows the system prompt
  | 'while-using'    // location only: When In Use
  | 'always'         // location only: Always
  | 'granted'        // Bluetooth, notifications, the camera: allowed
  | 'denied'         // refused, or switched off in Settings: enable opens Settings
  | 'restricted'     // see above
  | 'unavailable'    // location: Location Services is off for the whole phone; Bluetooth: no radio the app can use
  | 'unknown';       // the read itself failed

/** Allowed as far as it goes: nothing left to ask for (location "While Using" still has "Always" to ask for). */
export const isOn = (a: Access) => a === 'always' || a === 'granted';

export interface PermissionSnapshot {
  bluetooth: Access;
  location: Access;
  notifications: Access;
  camera: Access;
  /** Location's Precise switch (iOS 14+), when location is allowed: false = approximate only. null = not readable. */
  precise: boolean | null;
}

/** What each permission is for, in the Settings card's words. */
export const PERMISSION_INFO: Record<PermissionKey, { title: string; purpose: string }> = {
  bluetooth: { title: 'Bluetooth', purpose: 'Connect to your monitor' },
  location: { title: 'Location', purpose: 'Trip routes: record where each drive went' },
  notifications: { title: 'Notifications', purpose: 'Battery alerts' },
  camera: { title: 'Camera', purpose: 'Scan your battery label' },
};

/** The plain status words: "Not asked yet", "While using the app", "Always", "Allowed", "Off". */
export function accessLabel(key: PermissionKey, a: Access): string {
  switch (a) {
    case 'undetermined': return 'Not asked yet';
    case 'while-using': return 'While using the app';
    case 'always': return 'Always';
    case 'granted': return 'Allowed';
    case 'denied': return 'Off';
    case 'restricted': return 'Off (restricted on this phone)';
    case 'unavailable': return key === 'location' ? 'Location Services is off' : 'Not available on this phone';
    case 'unknown': return 'Could not be read';
  }
}

/* ---- small pieces ------------------------------------------------------- */

/** Settings › BatteryBuddy. For a control that only shows a setting, use enablePermission, which asks first when iOS has not. */
export async function openAppSettings(): Promise<void> {
  try { await Linking.openSettings(); } catch { /* nothing else to try */ }
}
const openSettings = openAppSettings;

type Storage = { getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<void> };
/** AsyncStorage, required when used: its import throws where the native module is missing (the test runner). */
function storage(): Storage | null {
  try {
    const m = require('@react-native-async-storage/async-storage') as { default?: Storage } & Partial<Storage>;
    return m.default ?? (m as Storage);
  } catch { return null; }
}
async function stored(key: string): Promise<boolean> {
  try { return (await storage()?.getItem(key)) != null; } catch { return false; }
}
async function remember(key: string): Promise<void> {
  try { await storage()?.setItem(key, String(Date.now())); } catch { /* a lost marker costs one extra ask */ }
}

/**
 * Run `work` and say whether iOS put a dialog on screen while it ran.
 *
 * ⚠️ A REFUSAL READS THE SAME WITH OR WITHOUT A PROMPT. Asking for "Always" after "While Using" shows iOS's upgrade
 * prompt ONCE; every later request returns at once, refused, and so does creating a BleManager after Bluetooth was
 * refused. Opening Settings is right in the second case and wrong in the first (the person has just answered). A
 * system dialog makes the app inactive while it is up - expo-location's own background requester relies on the same
 * signal - so a refusal with no inactive moment is one iOS gave without asking.
 */
async function watchForPrompt<T>(work: () => Promise<T>): Promise<{ value: T; prompted: boolean }> {
  let prompted = false;
  const sub = AppState.addEventListener('change', (s) => { if (s !== 'active') prompted = true; });
  try {
    const value = await work();
    return { value, prompted };
  } finally { sub.remove(); }
}

/* ---- location ----------------------------------------------------------- */

/** Who may be asked again, when. tripTracker passes its once-per-process gates; a tap passes none. */
export interface LocationAskGate {
  /** Called just before the When-In-Use prompt; false skips it. */
  mayAskForeground?: () => boolean;
  /** Called just before the Always request; false skips it. */
  mayAskBackground?: () => boolean;
}

/**
 * When In Use, then Always: the one place the app asks iOS for location.
 *
 * ⚠️ THE ALWAYS REQUEST IS MADE EVEN WHEN "WHEN IN USE" WAS ALREADY GRANTED. This used to return as soon as foreground
 * was granted, and that is why nobody was ever asked for "Always" (tripTracker, build 46). A request iOS will not
 * answer (asked before, or "Allow Once") resolves refused, and the caller carries on in the foreground.
 */
export async function askLocation(gate: LocationAskGate = {}): Promise<{ foreground: boolean; background: boolean }> {
  const fg = await Location.getForegroundPermissionsAsync();
  let granted = fg.status === 'granted';
  if (!granted) {
    if (!fg.canAskAgain || (gate.mayAskForeground && !gate.mayAskForeground())) return { foreground: false, background: false };
    const { status } = await Location.requestForegroundPermissionsAsync();
    granted = status === 'granted';
    if (!granted) return { foreground: false, background: false };
  }
  let background = (await Location.getBackgroundPermissionsAsync()).status === 'granted';
  if (!background && (!gate.mayAskBackground || gate.mayAskBackground())) {
    try {
      background = (await Location.requestBackgroundPermissionsAsync()).status === 'granted';
    } catch { /* an older build without the entitlement just stays foreground */ }
  }
  return { foreground: true, background };
}

async function servicesOff(): Promise<boolean> {
  try { return (await Location.hasServicesEnabledAsync()) === false; } catch { return false; }
}

/**
 * Location as the app can read it. iOS reports "Location Services off for the whole phone" as this app being refused,
 * so a refusal asks whether the services are on before calling it this app's switch.
 */
export async function readLocation(): Promise<{ access: Access; precise: boolean | null }> {
  try {
    const fg = await Location.getForegroundPermissionsAsync();
    if (fg.status === 'granted') {
      const precise = fg.ios?.accuracy ? fg.ios.accuracy === 'full' : null;
      const bg = await Location.getBackgroundPermissionsAsync();
      return { access: bg.status === 'granted' ? 'always' : 'while-using', precise };
    }
    if (fg.status === 'undetermined' && fg.canAskAgain !== false) return { access: 'undetermined', precise: null };
    return { access: (await servicesOff()) ? 'unavailable' : 'denied', precise: null };
  } catch {
    return { access: 'unknown', precise: null };
  }
}

/** 'always': routes record with the phone locked; 'while-using': only on screen; 'off': none (build 46). */
export type RoutePermission = 'always' | 'while-using' | 'off';
export async function routePermission(): Promise<RoutePermission> {
  const { access } = await readLocation();
  return access === 'always' ? 'always' : access === 'while-using' ? 'while-using' : 'off';
}

async function enableLocation(): Promise<Access> {
  const { access, precise } = await readLocation();
  switch (access) {
    case 'undetermined':
      try { await askLocation(); } catch { /* read below says what happened */ }
      return (await readLocation()).access;
    case 'while-using': {
      const { value, prompted } = await watchForPrompt(
        () => Location.requestBackgroundPermissionsAsync().catch(() => null));
      if (value?.status === 'granted') return 'always';
      // iOS showed nothing: its one "Change to Always Allow?" prompt is spent, and only Settings can change it now.
      // Shown and answered "Keep Only While Using": that is the person's answer, not a reason to open Settings.
      if (!prompted) await openSettings();
      return (await readLocation()).access;
    }
    case 'always':
      // Approximate fixes are dropped as too coarse to draw (tripTracker MAX_ACCURACY_M): the switch is in Settings.
      if (precise === false) await openSettings();
      return access;
    default:
      await openSettings();
      return access;
  }
}

/* ---- Bluetooth ---------------------------------------------------------- */

/**
 * The shared BleManager has been made on this install, so iOS has been asked. Without it the app cannot tell "never
 * asked" from a decision without making the manager - which IS the asking.
 */
export const BT_ASKED_KEY = 'permissions.bluetooth.asked';
/** How long a manager's state may stay Unknown before it is called undecided (the clock stops while a prompt is up). */
const BT_SETTLE_MS = 2_000;
/** And the most a settle can take in all, prompt included. */
const BT_SETTLE_CAP_MS = 120_000;

type BleModule = typeof import('../device/bleTransport');
type BleMgr = ReturnType<BleModule['bleManager']>;
function bleModule(): BleModule | null {
  try { return require('../device/bleTransport') as BleModule; } catch { return null; }
}

function bleAccess(state: string): Access {
  switch (state) {
    case 'PoweredOn':
    case 'PoweredOff':          // allowed; the radio switch is the connect screen's business
      return 'granted';
    case 'Unauthorized': return 'denied';
    case 'Unsupported': return 'unavailable';
    default: return 'undetermined';   // Unknown / Resetting: iOS has not answered yet
  }
}

/** The manager's first settled state; 'Unknown' if it has none within the bound. A prompt on screen stops the clock. */
function settledBleState(mgr: BleMgr): Promise<string> {
  return new Promise((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stateSub: { remove(): void } | undefined;
    const finish = (s: string) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      clearTimeout(cap);
      stateSub?.remove();
      appSub.remove();
      resolve(s);
    };
    const arm = () => { if (timer) clearTimeout(timer); timer = setTimeout(() => finish('Unknown'), BT_SETTLE_MS); };
    const cap = setTimeout(() => finish('Unknown'), BT_SETTLE_CAP_MS);
    const appSub = AppState.addEventListener('change', (s) => {
      if (s === 'active') arm();
      else if (timer) clearTimeout(timer);
    });
    arm();
    try {
      const sub = mgr.onStateChange((s) => { if (s !== 'Unknown' && s !== 'Resetting') finish(s); }, true);
      if (done) sub.remove(); else stateSub = sub;
    } catch { finish('Unknown'); }
  });
}

export async function readBluetooth(): Promise<Access> {
  const ble = bleModule();
  if (!ble) return 'unknown';
  let mgr = ble.bleManagerIfCreated();
  if (mgr) {
    void remember(BT_ASKED_KEY);
  } else {
    // Never made on this install: not asked yet, and making it to find out would ask.
    if (!(await stored(BT_ASKED_KEY))) return 'undetermined';
    try { mgr = ble.bleManager(); } catch { return 'unknown'; }
  }
  return bleAccess(await settledBleState(mgr));
}

/** Make the shared manager - iOS's Bluetooth prompt when it has not asked - and say what iOS decided. */
async function askBluetooth(): Promise<{ access: Access; prompted: boolean }> {
  const ble = bleModule();
  if (!ble) return { access: 'unknown', prompted: false };
  await remember(BT_ASKED_KEY);
  const { value, prompted } = await watchForPrompt(async () => {
    try { return bleAccess(await settledBleState(ble.bleManager())); } catch { return 'unknown' as Access; }
  });
  return { access: value, prompted };
}

async function enableBluetooth(): Promise<Access> {
  const now = await readBluetooth();
  if (now === 'undetermined') {
    const { access, prompted } = await askBluetooth();
    // Refused without a prompt: refused on an earlier launch this install did not record. Settings has the row.
    if (access === 'denied' && !prompted) await openSettings();
    return access;
  }
  if (now === 'denied' || now === 'restricted' || now === 'unknown') await openSettings();
  return now;
}

/* ---- notifications and the camera ---------------------------------------- */

type PermissionResponseLike = { status: string; granted?: boolean; canAskAgain?: boolean; ios?: { status?: number } };

/** The common shape: granted, never asked, or refused. */
function simpleAccess(r: PermissionResponseLike): Access {
  if (r.granted || r.status === 'granted') return 'granted';
  if (r.status === 'undetermined' && r.canAskAgain !== false) return 'undetermined';
  return 'denied';
}

/**
 * ⚠️ THE PERMISSIONS FILE ALONE, NOT THE PACKAGE. expo-notifications' index registers a push-token listener at import
 * (DevicePushTokenAutoRegistration.fx). The app sends no notifications (OPEN_WORK "Push / local notifications are NOT
 * implemented"); reading and asking for the permission must not start anything else.
 */
type NotificationPerms = typeof import('expo-notifications/build/NotificationPermissions');
function notificationPerms(): NotificationPerms | null {
  try { return require('expo-notifications/build/NotificationPermissions') as NotificationPerms; } catch { return null; }
}
/** iOS PROVISIONAL (3) and EPHEMERAL (4) deliver quietly: allowed. */
function notificationAccess(r: PermissionResponseLike): Access {
  const ios = r.ios?.status;
  if (ios === 3 || ios === 4) return 'granted';
  return simpleAccess(r);
}

type CameraApi = { getCameraPermissionsAsync(): Promise<PermissionResponseLike>; requestCameraPermissionsAsync(): Promise<PermissionResponseLike> };
function cameraApi(): CameraApi | null {
  try { return ((require('expo-camera') as { Camera?: CameraApi }).Camera) ?? null; } catch { return null; }
}

const SIMPLE: Record<'notifications' | 'camera', { read(): Promise<Access>; prompt(): Promise<Access> }> = {
  notifications: {
    async read() {
      try {
        const n = notificationPerms();
        return n ? notificationAccess(await n.getPermissionsAsync()) : 'unknown';
      } catch { return 'unknown'; }
    },
    async prompt() {
      try {
        const n = notificationPerms();
        if (!n) return 'unknown';
        return notificationAccess(await n.requestPermissionsAsync({ ios: { allowAlert: true, allowBadge: true, allowSound: true } }));
      } catch { return 'unknown'; }
    },
  },
  camera: {
    async read() {
      try {
        const c = cameraApi();
        return c ? simpleAccess(await c.getCameraPermissionsAsync()) : 'unknown';
      } catch { return 'unknown'; }
    },
    async prompt() {
      try {
        const c = cameraApi();
        return c ? simpleAccess(await c.requestCameraPermissionsAsync()) : 'unknown';
      } catch { return 'unknown'; }
    },
  },
};

/* ---- the API ------------------------------------------------------------ */

export async function readPermission(key: PermissionKey): Promise<Access> {
  switch (key) {
    case 'location': return (await readLocation()).access;
    case 'bluetooth': return readBluetooth();
    default: return SIMPLE[key].read();
  }
}

/** Every permission, read in parallel (none of the reads asks). */
export async function readAllPermissions(): Promise<PermissionSnapshot> {
  const [bluetooth, loc, notifications, camera] = await Promise.all([
    readBluetooth(), readLocation(), SIMPLE.notifications.read(), SIMPLE.camera.read(),
  ]);
  return { bluetooth, location: loc.access, notifications, camera, precise: loc.precise };
}

/**
 * Turn one permission on, as far as the app can: the system prompt if iOS has not asked, Settings if it has and the
 * answer was no, the "Always" request for location "While Using". Returns the state afterwards (a trip to Settings
 * comes back later: the screens read again on resume).
 */
export async function enablePermission(key: PermissionKey): Promise<Access> {
  switch (key) {
    case 'location': return enableLocation();
    case 'bluetooth': return enableBluetooth();
    default: {
      const now = await SIMPLE[key].read();
      if (now === 'undetermined') return SIMPLE[key].prompt();
      if (now === 'granted' || now === 'unavailable') return now;
      await openSettings();
      return now;
    }
  }
}

/* ---- "Turn on everything" ------------------------------------------------- */

export interface EnableAllResult {
  /** The system prompts shown, in order. */
  asked: PermissionKey[];
  /** What only Settings can turn on, in the card's words; Settings was opened once when this is not empty. */
  inSettings: string[];
  /** Every permission the app can read is on now. */
  allOn: boolean;
  /** What is still not on afterwards, with its status: "Notifications (Off)". */
  stillOff: string[];
  /** ...and was before the walk began: nothing was asked and nothing was opened. */
  alreadyOn: boolean;
}

/**
 * Every permission still to be asked for, one system prompt at a time: Bluetooth, location (When In Use, then Always),
 * notifications, the camera. Then, if any were refused before this walk (or iOS will no longer ask), Settings once.
 *
 * ⚠️ A NO GIVEN TO A PROMPT IN THIS WALK IS AN ANSWER, NOT A REASON TO OPEN SETTINGS. Only what iOS would not ask about
 * goes to the Settings list; something refused just now stays off, and its own button opens Settings later.
 */
export async function enableAll(): Promise<EnableAllResult> {
  const asked: PermissionKey[] = [];
  const inSettings: string[] = [];
  let changed = false;

  // Bluetooth.
  const bt = await readBluetooth();
  if (bt === 'undetermined') {
    asked.push('bluetooth');
    changed = true;
    const r = await askBluetooth();
    if (r.access === 'denied' && !r.prompted) inSettings.push('Bluetooth');
  } else if (bt === 'denied' || bt === 'restricted' || bt === 'unknown') {
    inSettings.push('Bluetooth');
  }

  // Location: When In Use, then Always.
  let loc = await readLocation();
  if (loc.access === 'undetermined') {
    asked.push('location');
    changed = true;
    try { await askLocation(); } catch { /* read below */ }
    loc = await readLocation();
  } else if (loc.access === 'while-using') {
    asked.push('location');
    changed = true;
    const { value, prompted } = await watchForPrompt(
      () => Location.requestBackgroundPermissionsAsync().catch(() => null));
    if (value?.status !== 'granted' && !prompted) inSettings.push('Location: Always');
    loc = await readLocation();
  } else if (loc.access === 'unavailable') {
    inSettings.push('Location Services (Privacy & Security)');
  } else if (loc.access !== 'always') {
    inSettings.push('Location: Always');
  }
  if ((loc.access === 'always' || loc.access === 'while-using') && loc.precise === false) inSettings.push('Precise Location');

  // Notifications, then the camera.
  for (const key of ['notifications', 'camera'] as const) {
    const now = await SIMPLE[key].read();
    if (now === 'undetermined') {
      asked.push(key);
      changed = true;
      await SIMPLE[key].prompt();
    } else if (now !== 'granted' && now !== 'unavailable') {
      inSettings.push(PERMISSION_INFO[key].title);
    }
  }

  if (inSettings.length) await openSettings();
  const after = await readAllPermissions();
  const stillOff = PERMISSION_ORDER.filter((k) => !isOn(after[k]))
    .map((k) => `${PERMISSION_INFO[k].title} (${accessLabel(k, after[k])})`);
  if (after.precise === false) stillOff.push('Precise Location (Off)');
  const allOn = !stillOff.length;
  return { asked, inSettings, allOn, stillOff, alreadyOn: allOn && !changed && !inSettings.length };
}

/** The line the card shows after "Turn on everything". */
export function enableAllSummary(r: EnableAllResult): string {
  if (r.alreadyOn) return 'Everything the app can check is already on.';
  if (r.inSettings.length) return `Switch these on in Settings › BatteryBuddy: ${r.inSettings.join(', ')}.`;
  if (r.allOn) return 'Everything the app can check is on now.';
  return `Still not on: ${r.stillOff.join(', ')}.`;
}

/* ---- asking once there is a reason ------------------------------------- */

/** Once per install, so it never nags: set when the proactive ask has shown that prompt. */
export const PROACTIVE_KEYS = { bluetooth: 'permissions.proactive.bluetooth', location: 'permissions.proactive.location' } as const;

/** The parts of a fleet entry that say whether it has a real monitor. */
export interface FleetEntryLike {
  vehicle: { deleted_at?: number | null };
  device: { transport: string; replaced_at: number | null } | null;
}

/**
 * A vehicle with a real monitor: a device row that is not simulated, not retired and not on a deleted vehicle. The
 * peripheral id is NOT required - a phone restored from the cloud has none until it pairs, and that is the phone that
 * needs asking (E41).
 */
export function fleetHasMonitor(fleet: readonly FleetEntryLike[]): boolean {
  return fleet.some((f) => f.device != null && f.device.transport !== 'sim' && f.device.replaced_at == null
    && f.vehicle.deleted_at == null);
}

let proactiveInFlight: Promise<PermissionKey[]> | null = null;

/**
 * Ask for Bluetooth and location once there is a reason to: a vehicle with a monitor. Once per install for each, and
 * only for one iOS has not decided. Returns what it asked.
 *
 * ⚠️ NOT ON A BRAND-NEW INSTALL. A prompt before the app has shown what it does is the one most people deny, and a
 * denial is sticky (tripTracker, "NOT AT LAUNCH"). A monitor in the fleet is that reason; with none this does nothing.
 *
 * ⚠️ AND ONLY WITH THE APP ON SCREEN. iOS relaunches the app in the background for a geofence or a location fix; a
 * prompt cannot show then, and the once-per-install marker would be spent on nothing.
 */
export function askOnceThereIsAReason(hasMonitor: boolean): Promise<PermissionKey[]> {
  if (!hasMonitor || AppState.currentState !== 'active') return Promise.resolve([]);
  if (proactiveInFlight) return proactiveInFlight;
  proactiveInFlight = (async () => {
    const asked: PermissionKey[] = [];
    if (!(await stored(PROACTIVE_KEYS.bluetooth)) && (await readBluetooth()) === 'undetermined') {
      await remember(PROACTIVE_KEYS.bluetooth);
      asked.push('bluetooth');
      await askBluetooth();
    }
    if (!(await stored(PROACTIVE_KEYS.location)) && (await readLocation()).access === 'undetermined') {
      await remember(PROACTIVE_KEYS.location);
      asked.push('location');
      try { await askLocation(); } catch { /* the in-drive request is still the fallback */ }
    }
    return asked;
  })().finally(() => { proactiveInFlight = null; });
  return proactiveInFlight;
}
