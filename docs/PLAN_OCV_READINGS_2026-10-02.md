# Resting-voltage (OCV) readings you can see - plan, 2026-10-02

Chris: "show more information about the OCV readings, similar to cranks ... see
all the OCV readings, predictions, if the car is rested and OCV keeps updated to
be more accurate past the 65 min prediction, use that, see the OCV prediction
values ... Is the firmware already up to date ... for just a new mobile app
update?"

## What the board and the database already hold

Per rested reading, firmware 0.30.x sends in RawState (over BLE, read on every
sync) and the app stores in `estimator_state` (local and cloud, one row per
read):

- the volts, temperature, time, and how long it had rested;
- the method: 1 = the 65-minute three-window prediction, 2 = measured after a
  12-hour rest, 3 = "settled" (both window steps under 4 mV, so V2 is used);
- the three window averages V0 (5-25 min), V1 (25-45), V2 (45-65);
- the prediction itself, kept even after a 12-hour reading supersedes it.

`ocv_readings` keeps only volts/temperature/rested time per reading. The board
also logs the whole recovery curve: every 10 s for the first 70 minutes of each
rest, then every 60 s (`samples`, synced; raw rows kept 14 days on the phone).

## What the real data says (both boards, 09-26 .. 10-02)

1. **The 0.30.x crash fix worked.** Lukesmobile ran 04:40 -> 15:55 on 10-02
   without a restart and produced its first reading in three days at 06:23
   (12.6225 V, "settled"); his phone synced it at 15:42.
2. **The log reproduces the board's windows.** Averaging the logged samples over
   the board's own windows (rest start = reading time - rested time) gives V0/V1/V2
   within 0.5-0.8 mV of what the board computed, on every current-firmware
   reading. So the app can rebuild a reading the board lost.
3. **Readings went missing two ways.** The result is RAM-only, so the 0.29.x
   restarts wiped some. But on 09-30 Lukesmobile sat 13 h with NO restart and
   its board refused all three of its 65-minute measurements: the voltage was
   falling faster each window (the car's own draw), which its rules reject.
   The log still has every curve, and the board's reads say which happened.
4. **The voltage keeps falling after the 65-minute prediction - by a lot:**

   | rest | 65-min reading | 2 h | 4 h | 8 h | 12 h |
   |---|---|---|---|---|---|
   | Falcon 09-26 | 12.187 (bad fit, now refused) | 12.137 | 12.137 | 12.133 | 12.119 |
   | Falcon 09-28 | 12.276 | 12.222 | 12.206 | 12.181 | 12.161 |
   | Lukesmobile 09-29 | 12.630 | 12.621 | 12.607 | 12.603 (6 h) | - |
   | Lukesmobile 10-02 | 12.623 | 12.614 | 12.603 | 12.580 | - |

   20-115 mV below the prediction after 4-12 h, which is 3-14 points of charge.
   Part is the prediction reading high (the firmware's own notes say the
   three-window fit does), part is the parked drain and the engine bay cooling.
   Either way the later direct reading is the better number for "how charged is
   it", which is what Chris asked for.
5. **Lukesmobile wakes itself about every two hours** (~0.5-0.7 A for 1-2
   minutes: 09:47, 11:47, 14:18 on 10-02). The board treats any 0.5 A as the end
   of the rest, so its 12-hour reading can never happen on that car, and the
   65-minute measurement it restarts after each wake-up has so far always been
   refused (the curve after a wake-up is a recovery, not a settling).

## Answer: no firmware update is needed for this

Everything the app needs is already on the phone and in the database: the
board's readings with their prediction values, and the logged curves. The app
can rebuild lost readings and take the later direct readings from the log.

Worth doing in a later firmware release (not needed for this app update):
keep the last few readings in NVS so a restart or the next rest does not erase
them, and let a short (< 3 min, < 2 A) wake-up pause the rest clock instead of
restarting it, so the 12-hour reading can happen on cars like Luke's. Recorded
in OPEN_WORK.

## Design

**A rest = the car parked**: from the engine stopping (the log drops below
13.2 V) to it running again. Inside it, the log is split at wake-ups
(|I| >= 0.5 A, the board's own `restingAmps`) into quiet stretches.

Readings inside one rest, all shown:
- the board's 65-minute reading(s), with V0/V1/V2, the steps, the decay ratio and
  the prediction - and the app's own V0/V1/V2 from the log beside them;
- for every quiet stretch of 65+ minutes the board has no reading for, the
  app's rebuild with the board's exact rules (settled / fitted / refused, and
  why), marked "rebuilt from the log" - unless a later read of the board, with
  no restart in between, shows it still holding an older reading: then the
  board measured and refused it, and the rebuild is reference only (the log is
  1 mV every 10 s, the board averages every pass, and they can differ at a
  threshold - Lukesmobile 10-02 09:49 by 0.2 mV);
- the board's 12-hour reading, if any;
- direct readings from the log: the latest one at least 30 minutes after a
  wake-up, and the one at 12 hours after the engine stopped;
- the phone's own readings (taken while connected after 4 h of quiet).

**Which one counts ("use that")**: the newest DIRECT reading taken at least 4 h
after the engine stopped (`SETTLED_REST_S`, the same bar the phone's own
readings use); otherwise the 65-minute reading (the board's, else the
rebuild). When a 12-hour value exists, the prediction's error against it is
shown in mV and in points of charge.

Computed at display time from what is stored - nothing new is written, no
schema change. `ocv_readings` keeps meaning what it means today (board and
phone readings); a rebuilt or log reading is never stored as if the board had
taken it.

**Screens**
- `rests/[id]` - every rest for a vehicle, newest first: the reading that counts,
  its charge, how it was measured, and "predicted X -> measured Y" when both
  exist. Reached from a "See all" on the vehicle screen's Resting voltage card.
- `rest/[id]` - one rest: the reading that counts; every reading in a timeline;
  the board's prediction workings; the recovery curve (first 70 min with the
  three windows shaded, and the whole rest with the wake-ups marked); the
  existing six-method comparison run on THIS rest; checks.
- Vehicle screen: the Resting voltage card shows the reading that counts for the
  latest rest, and taps through to it.
- Home card / gauges: `lastRest` (the "last rest" charge fallback) uses the
  same pick, so a later direct reading replaces a stale 65-minute one.

## What can go wrong, and the guard

- The board's clock was corrected mid-rest (old firmware): its windows then do
  not line up with the log. Detected (window start outside the log's quiet
  stretch, or log windows > 3 mV off) and said, not drawn on the curve.
- A "12-hour" reading that the log contradicts (Falcon 09-26: the log shows the
  engine 6.2 h before it) - shown as a direct reading at its real rest length.
- No log for a rest (older than 14 days, or never synced): the board's numbers
  alone, and the page says the curve is not on this phone.
- Dead-converter 0 V frames: skipped, as everywhere else (MIN_PLAUSIBLE_VOLTS).
- A wake-up just before the last sample: the reading comes from the previous
  quiet stretch (30-minute bar), never from a voltage still recovering.
- Performance: the screens read all raw samples for one board, the same as the
  Trips tab; the fleet refresh reads only the last 26 h.

## Tests and simulation

Pure domain tests on real fixtures (trimmed logs and readings from both boards),
screen smoke tests for both screens and the vehicle card, and the fleet pick.
Simulation: a fresh simulator, never signed in, no cloud config, seeded through
the simulator transport only (memory: a synced simulator writes to production).
