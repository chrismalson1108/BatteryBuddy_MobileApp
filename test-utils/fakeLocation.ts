/**
 * expo-location and expo-task-manager as iOS and Expo actually behave for the
 * trip tracker, so its geofence logic can be driven end to end in jest: a phone
 * with a position, registered regions, and the Enter/Exit events iOS delivers.
 *
 * ⚠️ IT RESTATES EVERY REGION ON REGISTRATION, AS EXPO DOES. startGeofencingAsync
 * replaces the task's regions, sets each one's state to Unknown and calls
 * requestStateForRegion (EXGeofencingTaskConsumer.m startMonitoringRegionsForTask),
 * so every region's CURRENT state arrives at the task as an Enter or an Exit -
 * opening the app away from the car arrives as an "Exit". A fake that only
 * delivered boundary crossings would hide the very thing the tracker's per-car
 * inside/outside keys exist for. `restateAs` makes iOS disagree with the
 * geometry, as a coarse cell-tower estimate can.
 *
 * ⚠️ AFTER THAT, ONLY CROSSINGS. move() delivers an event for a region only when
 * the phone's side of its boundary changes from what iOS last said
 * (didDetermineState / didEnterRegion / didExitRegion), never a repeat.
 *
 * Events are delivered asynchronously, as the native side does; `flush()` waits
 * for every delivered task run to finish.
 *
 * Usage, without the store (the factory runs inside jest.mock, so it must be
 * the one shared instance):
 *   jest.mock('expo-location', () => require('../test-utils/fakeLocation').sharedFakeLocation().location);
 *   jest.mock('expo-task-manager', () => require('../test-utils/fakeLocation').sharedFakeLocation().taskManager);
 * With the store: loadStore({ realTripTracker: createFakeLocation() }).
 */

/**
 * Great-circle metres. Its own copy, not routeSession's: the fake stands for
 * iOS and must not change with the code under test (and the E42 scenario test
 * has to run against the code from before the fix to show it failing).
 */
function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface FakePhone {
  lat: number;
  lng: number;
  accuracyM: number;
  /** m/s; null = iOS reported none. */
  speedMps: number | null;
}

export interface FakeRegion {
  identifier: string;
  latitude: number;
  longitude: number;
  radius: number;
  notifyOnEnter?: boolean;
  notifyOnExit?: boolean;
}

type TaskFn = (arg: { data: any; error: any }) => Promise<void> | void;

export const HOME = { lat: 33.0767, lng: -96.7845 };

/** A point `north` metres north and `east` metres east of `from`. */
export function offset(from: { lat: number; lng: number }, north: number, east = 0): { lat: number; lng: number } {
  return {
    lat: from.lat + north / 111_320,
    lng: from.lng + east / (111_320 * Math.cos((from.lat * Math.PI) / 180)),
  };
}

export function createFakeLocation() {
  const tasks = new Map<string, TaskFn>();
  const phone: FakePhone = { ...HOME, accuracyM: 10, speedMps: 0 };
  const perms = { foreground: 'granted' as string, background: 'granted' as string, precise: true };
  let regions: FakeRegion[] = [];
  let geofenceTask: string | null = null;
  /** What iOS last said about each region. */
  const iosSide = new Map<string, 'inside' | 'outside'>();
  let restateAs: ((r: FakeRegion) => 'inside' | 'outside') | null = null;
  let updatesStarted = false;
  const pending: Promise<unknown>[] = [];

  const sideOf = (r: FakeRegion): 'inside' | 'outside' =>
    metres(phone, { lat: r.latitude, lng: r.longitude }) <= r.radius ? 'inside' : 'outside';

  function deliver(r: FakeRegion, side: 'inside' | 'outside') {
    const fn = geofenceTask ? tasks.get(geofenceTask) : undefined;
    if (!fn) return;
    const data = { eventType: side === 'inside' ? 1 : 2, region: { ...r, state: side === 'inside' ? 1 : 2 } };
    pending.push(Promise.resolve().then(() => fn({ data, error: null })).catch(() => { /* a task's own failure */ }));
  }

  const location = {
    getForegroundPermissionsAsync: jest.fn(async () => ({
      status: perms.foreground, granted: perms.foreground === 'granted', canAskAgain: true,
      ios: { accuracy: perms.precise ? 'full' : 'reduced' },
    })),
    requestForegroundPermissionsAsync: jest.fn(async () => ({ status: perms.foreground })),
    getBackgroundPermissionsAsync: jest.fn(async () => ({ status: perms.background })),
    requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: perms.background })),
    hasServicesEnabledAsync: jest.fn(async () => true),
    getCurrentPositionAsync: jest.fn(async (_opts?: unknown) => ({
      timestamp: Date.now(),
      coords: {
        latitude: phone.lat, longitude: phone.lng, accuracy: phone.accuracyM, speed: phone.speedMps,
        altitude: 30, altitudeAccuracy: 5, heading: 0,
      },
    })),
    startLocationUpdatesAsync: jest.fn(async (_task: string, _opts?: unknown) => { updatesStarted = true; }),
    hasStartedLocationUpdatesAsync: jest.fn(async (_task?: string) => updatesStarted),
    stopLocationUpdatesAsync: jest.fn(async (_task?: string) => { updatesStarted = false; }),
    watchPositionAsync: jest.fn(async () => ({ remove: jest.fn() })),
    startGeofencingAsync: jest.fn(async (task: string, rs: FakeRegion[]) => {
      geofenceTask = task;
      regions = rs.map((r) => ({ ...r }));
      iosSide.clear();
      for (const r of regions) {
        const side = restateAs ? restateAs(r) : sideOf(r);
        iosSide.set(r.identifier, side);
        deliver(r, side);
      }
    }),
    hasStartedGeofencingAsync: jest.fn(async (_task?: string) => regions.length > 0),
    stopGeofencingAsync: jest.fn(async (_task?: string) => { regions = []; iosSide.clear(); }),
    Accuracy: { Lowest: 1, Low: 2, Balanced: 3, High: 4, Highest: 5, BestForNavigation: 6 },
    ActivityType: { Other: 1, AutomotiveNavigation: 2, Fitness: 3, OtherNavigation: 4, Airborne: 5 },
    GeofencingEventType: { Enter: 1, Exit: 2 },
    GeofencingRegionState: { Unknown: 0, Inside: 1, Outside: 2 },
  };

  const taskManager = {
    defineTask: jest.fn((name: string, fn: TaskFn) => { tasks.set(name, fn); }),
    isTaskDefined: jest.fn((name: string) => tasks.has(name)),
  };

  return {
    location,
    taskManager,
    phone,
    perms,
    /** The regions iOS is monitoring now. */
    get regions(): readonly FakeRegion[] { return regions; },
    /** The task the module under test defined under `name`, to call directly. */
    task(name: string): TaskFn | undefined { return tasks.get(name); },
    /** Move the phone; iOS delivers Enter or Exit for every region whose side changed. */
    move(to: Partial<FakePhone>) {
      Object.assign(phone, to);
      for (const r of regions) {
        const side = sideOf(r);
        if (iosSide.get(r.identifier) !== side) { iosSide.set(r.identifier, side); deliver(r, side); }
      }
    },
    /** Make the restatement on the next registrations say this instead of the geometry (null: the geometry). */
    restateAs(fn: ((r: FakeRegion) => 'inside' | 'outside') | null) { restateAs = fn; },
    /** Wait for every delivered event's task run, including runs those start. */
    async flush(): Promise<void> {
      for (let i = 0; i < 50; i++) {
        if (pending.length) await Promise.all(pending.splice(0));
        await new Promise<void>((r) => setImmediate(r));
        if (!pending.length) return;
      }
    },
    /** Back to a phone at HOME with every permission and nothing registered. The defined tasks stay. */
    reset() {
      Object.assign(phone, { ...HOME, accuracyM: 10, speedMps: 0 });
      Object.assign(perms, { foreground: 'granted', background: 'granted', precise: true });
      regions = [];
      geofenceTask = null;
      iosSide.clear();
      restateAs = null;
      updatesStarted = false;
      pending.length = 0;
      for (const v of Object.values(location)) if (typeof v === 'function' && 'mockClear' in v) (v as jest.Mock).mockClear();
    },
  };
}

export type FakeLocation = ReturnType<typeof createFakeLocation>;

let shared: FakeLocation | null = null;
/** One instance per test file's module registry, for jest.mock factories. */
export function sharedFakeLocation(): FakeLocation {
  if (!shared) shared = createFakeLocation();
  return shared;
}
