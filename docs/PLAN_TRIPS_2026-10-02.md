# Trips that work whatever the phone does - plan, 2026-10-02

Chris: "a cranking event at this time, a trip that started at this location,
the current throughout it, where it ended, and where the battery rested ... the
phone shouldn't have to stay connected for the entire trip."

## What the data says (Lukesmobile, 2026-10-01/02)

- **The trip itself is already independent of the phone.** `deriveTrips` builds
  it from the board's own log and crank events, which the board records whether
  or not anyone is connected. The 04:40 drive is complete in that data: crank
  #20 at 04:40:29, engine off at ~04:47:26, every current reading.
- **The route is what fails, two ways:**
  1. GPS only starts when the phone hears the engine running over BLE
     (`followTheEngine` in `src/state/store.ts`). BLE connects only while the
     app is active, so a drive started with the app closed has no route at all.
  2. The 04:40 drive has 8 fixes, in two bursts of 4 seconds each at 04:40 and
     04:46; the 23:12 drive the night before has 118, one every ~6 s. Fixes only
     while the app is on screen is the signature of "While Using" location
     permission: the foreground watcher is suspended when the phone locks.
- **After a BLE drop** the route keeps recording for a flat 45 minutes, so a
  long drive is cut off and a parked phone tracks for 45 minutes for nothing.

## Design

The board says WHEN a drive was; the phone only has to say WHERE. They are
joined by time, so the phone never needs to be connected during the drive.

1. **The trip page tells the board's story** (pure `domain/tripStory.ts`):
   - *Started*: the crank's time and dip, and where - the fix nearest the crank,
     else the car's last parked spot when no board trip happened in between.
   - *Current through the drive*: unchanged, from the board's log.
   - *Ended*: engine off, CONFIRMED when the board's log has readings after the
     drive showing the engine off; otherwise "the board's data stops here" -
     the only case that earns a warning (the old banner fired on any phone
     disconnect, which is not missing data).
   - *Rested*: where it parked, the voltage at engine off and an hour later
     (the recovery curve the board logs every 10 s after a drive), and the
     parked draw.
2. **GPS that keeps going without BLE** (`src/lib/tripTracker.ts`): after the
   link drops, record until the car has been stationary for 5 minutes (it is
   parked) rather than for a flat 45; hard cap 3 hours. Remember where it
   stopped: that is where the battery rests and where the next drive starts.
3. **Routes when the app was not open**: a 150 m geofence around the parked
   spot. Leaving it starts recording on PROBATION: fixes are held back until the
   phone moves at driving speed, and discarded after 6 minutes if it never does
   (walking away from the car records nothing). Armed only for vehicles that
   have had a real drive, so a bench board never tracks anyone. Needs "Always"
   location.
4. **Permission made visible**: Settings shows whether routes can record in the
   background, with a button to iOS Settings; the trip page says why a route is
   partial. The permission state is logged once per launch, so the next "why is
   the route short" is answerable from the data.

## What can go wrong, and the guard for each

- Battery: geofences cost nothing until they fire; recording stops 5 minutes
  after the car stops, and never runs more than 3 h unconfirmed by BLE.
- A walk recorded as a drive: probation discards it.
- Another car's drive shown as this one: a route is only drawn inside a drive
  the BOARD recorded, so a drive in another car never overlaps one.
- Background crashes nobody sees: every task path is wrapped and reports to
  Problems & events.
- Two phones on one account: each records only what it saw; both are joined by
  time.

## What only a real drive can prove

Background delivery is the OS's, and the simulator cannot be trusted
(memory: simulator writes to production). Test: with "Always" granted, lock
the phone, start the car without opening the app, drive five minutes, park,
walk away; open the app later. Expected: a trip with a route from near the
parked spot, an end where the car stopped, and the rest after it.

## What the pre-release review caught (all fixed before shipping)

An independent read-only review drove the real tracker through relaunches and
found three blockers - the plan above would have shipped with all three:

1. **A restored session could record for ever.** A session saved while
   connected came back "linked" in a relaunched process, waiting for an engine
   signal that could not arrive; and only the process that STARTED the OS
   location registration ever stopped it. Now a restored session is never
   linked, every stop checks the OS registration directly, and fixes arriving
   with no session stop it.
2. **Every reconnect ended the route - and this predates build 46.**
   `connectInner` calls `disconnect()` before every connection attempt, and
   `disconnect()` called `stopTracking()`. So the automatic reconnect two
   seconds after a mid-drive drop ended the drive's route: almost certainly
   the "it disconnected" Chris saw. `disconnect()` no longer stops the route;
   Disconnect, removing the vehicle and sign-out do.
3. **Opening the app away from the car looked like the car leaving.** Expo
   restates each region's state on every launch and registration as an
   Enter/Exit event. Only an Exit after a known "inside" starts a recording now.

And: speed-only (no board) drives no longer move the geofence; idling no
longer disarms it; sign-out forgets all parked spots; a walk of Wi-Fi fixes
cannot measure "driving speed"; the start pin is the previous drive's end, not
where the owner walked to; a restored session restarts its updates.
Each has a test; the reviewer's own reproductions now show the session stopping.

### The second review (of the fixes)

Found one new blocker the reconnect fix created, and it is fixed: with
`disconnect()` no longer stopping the route, a board SWITCH (car A idling and
connected, the user connects to car B) told the tracker nothing, and A's
linked session waited for ever for an engine signal. `disconnect()` now tells
the tracker the link is gone (a no-op after a real drop, so the reconnect fix
holds), and a linked session that hears no engine signal for 5 minutes is
treated as lost. Also: one geofence-state key per car (two cars' restatements
raced on one map), sign-out by an expired session forgets routes too,
archiving a car forgets its spot, stop-and-go traffic counts as mid-drive for
5 minutes, a restored stale session ends before a new fix can revive it and
parks nowhere (it never saw the car stop), the trip page loads fixes from just
before the previous drive's end, and "in progress" outlasts the 120 s autosync.
The reviewer's reproductions now fail - they asserted the bugs.

