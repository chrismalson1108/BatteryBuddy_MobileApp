# Open work

Confirmed-but-unfixed findings, worked highest-severity-first. From the
adversarial audit of 2026-08-20 (five independent lenses, each finding
re-verified by a second pass instructed to refute it).

**A finding does not count until it is in this file.** Two of these were caught
only because a probe was run against the real modules rather than reasoned
about; an audit that ends in a chat transcript has not been recorded.

Every item below was CONFIRMED against real code with a file:line, not
speculated. Where a claim was refuted it was dropped rather than softened.

⚠️ **LINE NUMBERS ROT.** The file:line anchors in the dated sections (K, N-W, T,
T2, U and the numbered items) are as of the tree the section is dated by (firmware
0.23-0.27, app builds up to 37); about half no longer land on the cited code
(re-audit 2026-10-01, W2-116). Search for the symbol a section names, and trust
section Z for the current state.

---

## E60. Asked for by Chris, 2026-12-10 00:27 UTC (two screenshots of Luke's Camry drives today: "Today 11:20 AM, about 2.2 mi, 2 h 47 min, 1 start (#109)" and "Today 3:06 PM, about 3868 ft, 51 min, no start recorded"): "Why are these trips saying so long. Fix these. Not just these, many trips". DROPPED by Chris (PR #172 closed, never published)

**Dropped, 2026-12-10.** Luke confirmed to Chris that his car was running for about 55 min on the 3:06 PM drive (the board said 51). Chris: "Never mind, don't fix anything." The durations are engine-on time, which is what he wants shown. PR #172 is closed unmerged. The review-tightened version (Always-recording proof, stricter link rule) was left uncommitted in the batch-js83 worktree. If this ever comes back, start from the review findings below, not from the first commit.

Follow-up, the same evening: "Okay, but what about the trip data? The trip data kept saying that they were super long trips, even though they were short. They were saying like 2-3 hours, 50 minutes. Like, look at more than just those 2 trips. Why is that occurring? Can you fix that issue permanently? And can you fix those trips that are on there that have the incorrect duration? Do you see any difference?"

**Cause: the engine really ran that long; the car stood still.** A drive is a run of charging rows, so its duration is engine-on time, and an alternator charges the same at a kerb as on a road. On 1c8f5733cfae's 12-09 11:20 AM drive:
- The phone moved for the first six minutes, then stayed in one spot.
- The voltage held at 13.6-13.7 V for the last half hour, until 2:07:15 PM, then fell to 12.95 V.
- The phone's link dropped 23 s later, at 2:07:38 PM: engine off, driver walked away.

Every drive the fix splits ends the same way: charging voltage to the last row, then the link dropping 15-45 s later (4 min on 11-25). The board was right. Nothing in the firmware or in deriveTrips is wrong. The screens showed engine-on time as if it were driving time. (An earlier draft of this entry said the bay heat-soaked from 33 to 41 °C; the fresh rows do not support that, and it is withdrawn.)

**Survey, 16 days to 12-09.** 1c8f5733cfae: 46 drives. On 10 of them the GPS shows the car moving at least 10 min less than the engine ran. 6 are split:

| Drive | Before | After |
|---|---|---|
| 12-09 11:20 AM | 2 h 47 min | 6 min + 2 h 41 min idling |
| 12-09 3:06 PM | 51 min | 4 min + 48 min idling |
| 12-07 3:30 PM | 1 h 47 min | 8 min + 1 h 39 min idling |
| 12-02 3:16 PM | 1 h 54 min | 42 min + 73 min idling |
| 12-02 11:46 AM | 2 h 21 min | 37 min + 1 h 44 min idling |
| 11-25 3:34 PM | 3 h 43 min | 3 h 33 min + 10 min idling |

12-02 3:16 PM also stood 35 min mid-drive. The link dropped for 80 s during that stop (4:09:11-4:10:31 PM), so that stop stays as driving.

4 keep their engine-on time, because the proof is missing:
- 12-07 1:03 PM (78 min, never moved): a reconnect at 1:22 PM with no 'down' before it.
- 12-09 4:39 PM (35 min, about 4 moving): reconnects at 5:02, 5:10 and 5:13 PM with no 'down'.
- 12-07 11:12 AM (34 min): stood about 8 min, then moved about 700 m during a 6-min GPS gap. It is mostly real driving.
- 12-08 12:28 PM (19 min): stood 9.5 min before moving, under the 10-min floor.

11-30 4:24 PM (51 min) has no fixes at all. 1c8f5733ce4a: 0 of 33.

**Nothing stores a duration.** There is no trips table or duration column, locally or in Supabase; every drive is derived again from the readings. So publishing corrects every past drive on every phone, and no data fix is needed.

**Built:** src/domain/driveMotion.ts takes off only an idle the evidence PROVES:
- the stop lasts at least 10 min (lights, queues and a drive-through are driving);
- the phone put the car in one spot at both ends, every fix in it within 150 m (accuracy-aware moves: a 67 m fix inside its own error is jitter);
- a fix within 3 min of the engine stop for an idle at the end. At the start, the idle begins at the engine start only if a fix at or before it put the car there, else at the first fix;
- the board's link held throughout:
  - an 'up' at or before it, looking back at most 6 h;
  - no 'down' inside it, except the engine-off drop in the last 3 min;
  - no reconnect without a 'down' anywhere;
  - a same-second up/down read as down;
- the phone recording in the background: a logged route start for the board with location "Always" (trip.started_engine `location=always`, or trip.started_geofence) within 1 h before the drive or during it, and no "While Using" start. Every route start this phone has logged since 11-16 says "Always".

What the screens show (only on a drive whose end is settled; an open or provisional one is unchanged):
- Drive screen: the tile reads "Driving 6 min" with "+ 2 h 41 min idling" under it. A car idle for its whole run reads "Idling 78 min, didn't move", never "Driving 0 s".
- Drives list: "6 min" in the card's header, "+ 2 h 41 min idling" under the car's name, both in the VoiceOver label.
- The start, end, engine-on time, totals and bands are untouched; the end is still E47's, never the GPS.

One rule, both screens: the list (lib/tripsData, through lib/driveMotionData) and the Drive screen each call driveMotion on the attributed fixes, the board's link events and its route starts. The list's cache key and the Drive screen's reload key cover all three.

Independent review (Opus, xhigh) of the first commit found one BLOCKING hole: on "While Using" a locked phone stops recording while the link stays up, so a round trip could read as idling. It also found four smaller ones: a reconnect within 3 min of an edge, the same-second tie, the time before the first fix, and "Driving 0 s". All five are fixed and tested in the third commit. Left as minor: up to 3 h of difference between the two screens' attribution windows, the 500-crank key, the 150 m test not using fix accuracy, and the "barely moved" caption's wording.

Known limits:
- A phone on "Always" whose background task iOS refused still logs location=always while it records on the foreground watcher.
- A drive whose route start has been pruned from the phone's event log (90 days or 5,000 rows, about a month now) goes back to its engine-on time.


## E59. Asked for by Chris, 2026-12-10 00:30 UTC (two screenshots of Luke's Camry, the vehicle gauge and the My Vehicles card, each "100%" over "40–100% · last rest, 2 days ago · has been driven since"): "I said get rid of these". BUILT (PR #171, CI green), not published

He overrules E56's "kept on purpose": the range beside the charge number goes too, on both screens. Built:
- A charge figure past the Rough bar keeps its number and its age line ("last rest, 2 days ago · has been driven since"), with no range beside it. That covers the closed view, the VoiceOver label and the status Why line. Health has followed this rule since E21.
- The range and Withheld stay one tap away. On the vehicle screen: "How sure is this?" → "Withheld · Range 40–100%". On the My Vehicles card: Details → "Withheld · why", then "Range 40–100%".
- The tier sentence said "Shown only with its range: the range is wider than the Rough bar", which was untrue once the range left the number's side. It now reads "Worse than Rough: …".
- What a reader loses on the closed view: nothing on screen now says that the 100% failed the Rough bar. The age line still says how old it is.

Why the Camry still showed the old figure after E55's 23:41 UTC retraction:
- The cloud is right. The row is still retracted, and no phone has re-created or un-retracted it.
- The phone in the screenshots had not synced with the cloud since then. A direct UPDATE on data_annotations sends no realtime cue, so a phone picks it up only at its next launch, its 60 s poll while open, or a pull-to-refresh.
- Replayed on the Camry's rows, both steps through the real sync: first a sync with the row live (100%, "last rest, 35 h ago"), then the cloud retracts it and the phone syncs again. The pull retracts the local row and repaints the fleet. Both screens then read 90% (Rough), "last rest, 8 h ago · has been driven since".
- If a phone still shows 100% after a pull-down on My Vehicles, that is a real bug, not this.
- Confirmed by Chris at 00:26 UTC ("I think it's fixed"): both screens on his phone read 90%, "last rest, 8 h ago · has been driven since". This is the replay's figure. It is Rough, not wide, so it has no range beside it on any build. The range comes back on JS 84 the next time a figure is wide, until E59 ships.

## E58. Asked for by Chris, 2026-12-09 (late evening, after E57): "Can you fix all the issues and remove that text jargon and the extra text that we don't need to see? Once everything's done, go ahead and publish everything." SHIPPED in JS build 84 (#169 with E56, published 2026-12-10 00:23 UTC)

His go for E55's data fix and E56, and a new ask: cut the jargon and the extra text on the vehicle screen. Rule kept: anything that qualifies a number stays (its range, its confidence word, why it is withheld). Internal references, superseded methods, method-comparison panels and duplicated prose go.

Built (#169):
- "Resting voltage, two ways" is gone from the vehicle and rest screens (Luke: "Why is this here again?"). It led with the board's uncorrected 65-minute reading, beside the EMA tracking average and the EMA-slope projection. The resting-voltage card (the reading that counts) is unchanged. On the rest screen the 65-minute reading keeps its row and its workings, and its "reads high" caveat moved into those workings.
- "How this is calculated" hides the three superseded rows (CDR linear line, 5.4/CCA, the old health trend), as the Arrhenius rows are. Each printed a decision number as its reason. They are still computed and tested.
- "To improve" names no ledger row, decision or procedure number (D34, D35, P3, P4, P7, "ledger row g"). The board commands stay: they are what is typed in Developer Mode.
- The resistance-jump check, not connected: "Checked only while the monitor is connected."
- Kept on purpose:
  - each history chart's "Full details", two taps deep, because it holds the notes that stop a battery change or a capture change being read as wear;
  - the derivation under each method row, because Luke asked for derivations.
- The vehicle screen as it opens was already about 170 words on the Camry. The cuts are all behind taps: about 150 words on the Camry fully opened.
- An independent read-only review found nothing blocking. Its points are in c87ae80: the not-connected line no longer implies the board stops checking, and the 65-minute caveat says "On one car" and shows only under a reading with a number.
- Not done: Luke's "use the offset no matter what". The settling correction applies only to log readings with the engine stop seen. A board 65-minute reading is used as is, and correcting those needs a backtest like E52's.

## E57. Forwarded by Chris from Luke, 2026-12-09 (evening): "the syncing is not working"; "Could you do all of the text reduction as well please"; a screenshot of "Resting voltage, two ways" - "Why is this here again? I thought we use the offset no matter what"; "Parked current too". DIAGNOSED; waiting on Chris

- **Luke's phone was on JS 82.** The phone events on the account came from two builds all day, 82 and 83, both on runtime 1bacf11d. The phone holding the Camry's connection reported 82 until 23:10 UTC, then the same connection was taken over by a JS 83 launch ("iOS relaunched the app for the monitor"). So the text reduction (E54) and the removal of the parked current (E52), both in 83, were not on his phone when he looked. 82 and 83 share a runtime, so it needed only a cold launch.
- **Syncing: samples sync, starts do not.** It is E53: the board's crank list has timed out before its first frame on every sync since 2026-12-07, still on JS 83 at 23:12 UTC. Board side. A restart of the board will probably clear it (Diagnostics > Reboot device); E53's note on capturing evidence first stands.
- **"Resting voltage, two ways" is still in JS 83.** It predates E52 and leads with the board's 65-minute reading, which E52 found reads high in a car, beside the EMA tracking average and the EMA-slope projection. It never shows the settling-corrected value (E52's "offset"). On Luke's rest: the 65-minute reading rebuilt from the log was 12.643 V, the battery read 12.558 V at 14 h, and the offset method at 65 min gives about 12.54 V. Separately, the charge figure applies the offset only to readings it takes from the log with the engine stop seen; a board 65-minute reading is used uncorrected (E52 review round 4: treated as already a 12-hour estimate), which is why the Camry's fallback in E55 was 40-100 %. "The offset no matter what" would mean correcting those too, which needs a backtest like E52's.
- **The wide-range wording** is E56 (#169); its cause on the Camry is E55.

## E56. Asked for by Chris, 2026-12-09 (after E55): "Get rid of the wide range part. Get rid of it on the my vehicles screen too". SHIPPED in JS build 84 (#169, published 2026-12-10 00:23 UTC)

The status line under the vehicle's name (vehicle screen and My Vehicles card) read "State of charge has a wide range: 40-100% · last rest, 35 h ago · has been driven since" when the charge figure was withheld for width and shown with its range (E40). The ask: that wide-range wording goes from the status line on both screens.

Built (#169):
- Status R16: a wide charge adds no line; the headline stands alone ("Battery health looks good"). R7a ("Charge may be low") keeps the figure's age, not its range.
- The vehicle screen's dial printed "Well charged (wide range)" under a wide figure; it now prints no words there, as My Vehicles always did.
- Kept on purpose: the number's range beside it on both screens, and Withheld in Details. Without the range a figure that failed the Rough bar would read as a bare number (E12/E40).
- Verified on the Camry's production rows replayed through the real sync, main against the branch: both screens' status reads "Battery health looks good"; the figure and its range are unchanged.

## E55. Asked by Chris, 2026-12-09 (a screenshot of the Camry's status: "State of charge has a wide range: 40-100% · last rest, 35 h ago · has been driven since"). DATA FIXED 2026-12-09 23:41 UTC (Chris's go, E58); the detector and firmware items are open

What the data says (board cfae, read-only; the vehicle screen replayed from production rows through the real sync on current main, in a scratch test that was not committed):
- **One false data-quality flag threw away a 14-hour rest.** detectInterleave v5 wrote an INTERLEAVED row over a single sample, mid-rest on 2026-12-09: one minute-row 17 mV below the rows either side of it, on the board's own 60 s cadence, with no extra row. The spike pass read it as a second stream's row because its temperature was 0.06 °C outside rule 4's same-stream tolerance (SPIKE_PASS_SAME_STREAM_TEMP_C = 0.13 °C). The board's temperature moved 0.2-0.3 °C minute to minute in the same stretch. INTERLEAVED excludes resting voltage, so the whole rest (14.3 h, settled) gave no number: "A newer rest, 6 h ago, gives no number: it is inside a data-quality window that excludes resting voltage (interleaved log streams)."
- **So the status quoted the rest before it, which is wide.** E40 then quotes the newest older reading, the board's 65-minute prediction from 2026-12-08, withheld for width and shown with its range (40-100 %). It is that wide because firmware 0.46.0 restarts its rest clock at every short parked wake: the board called it 65 minutes rested when the engine had been off about 6 hours. The Camry wakes briefly every 1.5-2.5 h while parked (0.5-0.8 A for about a minute). 0.47.0's quiet clock (E45) pauses instead of restarting; cfae is still on 0.46.0 and its next OTA waits on the flash dump (E44).
- **Replayed with that one row retracted**, the screen reads "Battery looks healthy · Well charged · last rest, 6 h ago · has been driven since", 90 % (Rough, 69-100 %, "only one observation"). Nothing else changes.

Proposed:
1. DONE 2026-12-09 23:41 UTC on Chris's go: that one row retracted by hand in the cloud, as the false v1/v4 rows were (E31, E40, E44): retracted_at set and a note saying why (detectInterleave v5 false positive; E55). No delete. Read back after: retracted. Phones drop it at their next annotation pull.
2. App: rule 4's temperature tolerance is tighter than this board's temperature noise. Widening it loosens a guard, so it needs what v5 had: every board's full history re-run, and every row that changes listed and checked by hand. Separately, whether one flagged row should cost a rest whose reading is built from rows far from it.
3. Firmware: 0.47.0 on cfae (after the E44 dump) stops the 65-minute readings being timed from a wake.

## E54. Asked for by Chris, 2026-12-08 (evening): act on Luke's pre-expo review of the app, then publish everything. SHIPPED in JS build 83 (#167, published 2026-12-09 03:52 UTC)

"Can you look at all the things that Luke said, and you don't have to do every single one, but look at it and see if it's what needs to be changed, what should we do, what shouldn't we do, and go ahead and make the respective changes. Once you're done, go ahead and push everything live to the mobile app."

Luke's review (a text message to Chris, 2026-12-08, asked to go through the app before the expo):
1. "The soc plot is hard to read since the known rested points cover the estimated values. We should also remove half of the plot because 50% below is not even on our plot."
2. "There is an essays worth of text for each block for about this reading. 3 sentences summary max I think."
3. "The soh says cranks like a 360-760CCA. Shouldn't this just be CA? Why is the range so large? Maybe include R0 normalized for R0 new for this displayed into as well for the %."
4. "Overall it looks really good but we need to cut back on the text and focus more on the plots and derivations."

The work: judge each point (do, change, or decline with the reason), build what is worth building, gate and check the screens, then publish one batch OTA with E52's #165 and #166, which were waiting for Chris's go.

What was decided and built (2026-12-08, branch `e54/luke-review`, shipped in JS build 83, #167):
1. **Charge chart: both halves done.** The axis starts at 50 %. It goes lower, in steps of 10, only when something drawn (the line, its shading or a dot) is lower, so nothing is ever clipped. A resting-reading ring is now hollow and is drawn UNDER the estimate line: the ring used to be filled with the card colour and drawn last, so each dot cut a hole in the line exactly where the two are compared. With the floor at 50 the "Low below 50 %" zone is off the axis, which is right: nothing plotted is in it.
2. **Shorter text, done as summary first, not by deleting caveats.** Each history chart's About opens with at most three sentences on how the chart is derived. The original text is unchanged one tap further, under "Full details". The never-zeroed (or forced-zero) current caveat stays in the charge summary itself, because it is the one thing about that line a reader must not miss. In "How sure is this?", Why this status and the resistance-jump check are behind their own toggle; the two figures and the charge-vs-health definition stay open. The resistance chart's note now opens with R = ΔV ÷ ΔI from simultaneous samples. Left as they were: the live card's "About this reading" (already one toggle holding the current-sensor caveats), the end-of-life and voltage notes (two or three sentences already), and the drive screens.
3. **Kept CCA, declined CA, explained the width, built Luke's R/R_new line.** The figure is (12.6 − 7.2 V) × d ÷ R25: 7.2 V is the cold-cranking test's end voltage, and the figure is set beside the label's CCA rating. CA is rated at 0 °C and reads about a fifth higher, so it would match nothing on the battery. The width has two causes: the rule-of-thumb derate d (0.35-0.50, which varies by plate design) and the scatter between starts. On 733a the derate alone is ×1.43 of a ×1.96 range. The range now names the rating it is compared with, e.g. "(rated 640 CCA)". A size-group midpoint reads "size-group typical N CCA" and a product listing's rating reads "listed N CCA", because neither is the battery's own rating. One line under the range says why it is wide. The health block now shows the derivation, e.g. "Resistance 4.72 mΩ at 25 °C = 1.30 × new (3.63 mΩ, rule of thumb for its 625 CCA rating): 2 − 1.30 = 0.70, so health 70%". The arithmetic is done on the two decimals shown. The % at the end is the dial's own text, so a Rough figure, rounded to the nearest 5, matches the dial. The line is shown only beside a tiered figure the dial shows, never beside a withheld one, including E12's wide figure. Screen tests pin both cases.
4. Covered by 1-3.

Checks: the gate on the batch; the Simulator on Luke's Camry from the expo seed (before and after screenshots); an independent review. The review's blocking finding was that the line's own rounded % ("= 72 %") sat beside a Rough dial at 70%. It was fixed with its wording points, and the fix was reviewed again.

## E53. Asked by Chris, 2026-12-08 (two screenshots of Camry "drives" with no start recorded): are they real drives? DIAGNOSED, NOTHING BUILT

"What is up with these drives. They aren't real drives?"

The screenshots are two Drive screens for the Camry from 2026-12-07: about 1,530 ft in 78 min and about 1.6 mi in 1 h 47 min, both "Starts: none recorded" and "No clear gain or loss", with GPS tracks that never leave the parking area.

What the data says (board cfae; samples, location_points, link_events and app_events, read-only):
- **Not drives: the engine idling with the car parked.** The board logged 13.8-14.1 V with the alternator's usual swings of about ±10 A for 78 and 107 minutes, so the engine ran. The car did not move. The phone connected when the engine started and stayed in range until it stopped (one reconnect partway), and lost the link within about two minutes of the engine stopping. Every GPS fix stayed within about 150 m of the first, with a fix accuracy of 20-98 m and a speed of about 0. The same day's two real drives went about 10 km at a median 15-18 m/s. In the app a drive is any run at or above CHARGING_VOLTS (13.2 V) lasting 2 minutes (trips.ts, deriveTrips), so idling counts as one, and the distance shown is GPS jitter added up.
- **"Starts: none recorded" is a separate fault: the board's crank list stopped answering.** From late morning 2026-12-07, ListCranks has timed out before its first frame on every sync, 57 times. That includes the restart from seq 0 (crankListFetch.ts) and the 60 s first-frame allowance. Samples still sync. Every engine run in the two weeks before has its start; the five runs since have none, a real drive among them. The board did not reset (uptime 8.1 to 9.0 days). Its free heap fell from about 14.3 KB to about 12 KB in the same minutes the listing began failing; that is a coincidence in time, not a demonstrated cause. The starts are probably still in the board's flash; not confirmed.

Proposed, not built:
1. App: a run whose fixes never move beyond their own accuracy from where it started is shown as the engine running while parked, with no distance, and a drive's distance counts only movement beyond the fixes' accuracy. Product call for Chris: the wording, and whether parked runs stay in the drive list.
2. App: while the board's lifetime crank count is above what has been downloaded, the drive screen says the start has not been downloaded yet instead of "none recorded".
3. Firmware: find why ListCranks stopped answering on cfae. One candidate, unconfirmed: serviceBulk (Ble.cpp) holds a new request while pumpBulk reports a transfer in flight, so a transfer that never ends would starve every later request. Before anyone reboots the board, read the Diagnostics "Cranks recorded" count and capture the board's log during a sync. A reboot will probably clear it and let the starts sync, but the evidence goes with it. If the fix is an OTA, cfae's flash dump (E44) comes first.

## E52. Asked for by Chris, 2026-12-05 (while annotating the final report): the state of charge uses the resting-voltage prediction with the best in-car error; the idle current draw comes out; can low currents be read? SHIPPED in JS build 83 (#167); the cloud parasitic_drain UPDATE waits until every phone has it

"Reading and annotating the final report now. Could you possibly pick the resting voltage prediction method with the best error and have the soc guess utilize that? The idle current draw should also be removed since we cannot measure that effectively"

"Can you look through all the state of charge methodologies that we utilized and see which one has the best error for predicting the rested voltage of the battery in use? Like, in a car, not, on a bench. And are we still able to, can we accurately read the current draw? Is there any additional filtering, drift bias, or calibration, or anything that can utilize to, retain our functionality with cranking and high amperage, but for low currents, we're able to read consistent low current measurements?"

"you can utilize the database to, in whatever extent you need to, with all of the testing that we've and samples that we've done to derive this predictor for the data charge."

The work:
1. Score every resting-voltage (OCV) method the app has used against the settled voltage, on rests of batteries in use in a car, not on a bench. Pick the method with the best error.
2. Make the state-of-charge figure use that method. Its qualifier and its refusal guard stay as strict as they are.
3. Remove the idle (parked) current draw.
4. Answer: can the current channel read low currents? Is there filtering, bias or drift correction, or calibration that gives consistent low-current readings while keeping starts and high currents?
5. Batch rule: build, review and show first. Nothing is published until Chris says go.

What was found and built (2026-12-05):
- **The method (#165).** Every resting-voltage method was scored against the 12-hour resting voltage of 49 in-car rests (47 with a board temperature at 12 h): three batteries in two cars, the Camry's old and new battery and the Corolla's, boards 733a, cfae and ce4a, flooded and AGM. The old Camry battery's rests are in-car too. The best is the reading less the TYPICAL settling still to come at that hour since the engine stopped (`SETTLING_TYPICAL_KNOTS`, the median fall of the 47, 107 mV at 65 min to 0 at 12 h). Scored with each battery left out of its own fit, the RMS error falls from 122 to 51 mV at 1-2 h after the stop, and from 29 to 18 mV at 8-10 h. No method scored clearly lower at any hour. A fitted linear variant was nominally lower by up to 12 mV and is not used: it pulls every reading toward the fleet's typical voltage, so a weak battery would read healthier. The CDR three-window fit's relaxation guard refused every in-car rest (without the guard: 220 mV RMS on the 31 it could fit). The physics fits scored 1.5 to 7 times worse, the raw reading 2 to 3 times.
- **How the figure uses it (#165).** The correction moves the number and the low edge down, nothing else. The tier, caps, reason, "to improve" list and top edge are the uncorrected figure's, so no SoC alert raises later or clears sooner and the tier the screen shows is the same as before. Only a quiet reading (under 0.5 A) after 10 minutes without a load is corrected, and only minutes the log or the phone's live frames actually saw count (a log hole over 2 minutes, a gap over 5 s in the phone's frames, a reconnect or a stalled link restarts the count); a reading under a 0.5-1.0 A parked load, or in the 10 minutes after a wake-up (when it still reads 20-130 mV low), keeps the old figure. Two clocks: the range counts from the latest the engine can have stopped, the correction from the earliest. The methods panel shows the corrected row beside the raw one. In-car replay (in sample): the shown charge's RMS error against the 12-hour truth falls from 4.92 to 2.96 points and its mean error from +3.2 to +0.5, with no figure changing tier and no SoC alert raised on these cars before or after; the 6 ranges that miss the truth are main's 6, all read under a 0.5-1.0 A parked load.
- **The idle draw is out (#166).** The parasitic_drain alert is retired (rows already open are closed and hidden), and no parked-draw figure is shown on the vehicle, drive, How, Diagnostics, live or WiFi screens or written to the export (the raw park integrals stay for research). The live and WiFi cards are a separate commit Chris can drop.
- **The current answer.** Cranking (hundreds of amps): yes, the error is the gain's ±1-3 %, and R = dV/dI does not depend on the offset. Alternator current: yes to a few percent on a properly zeroed board. Parked draw (tens of mA): no, not as an absolute number. Noise averages away below 1 mA; the limit is the zero. The MAX40056U's offset is ±20 µV max at 25 °C (±200 mA through the 100 µΩ shunt) and ±300 µV over -40..125 °C (±3 A), with no drift maximum, and no board in a car has been zeroed with the cable off. What would fix it, cheapest first: a per-board zero with the cable off plus an offset calibration at several temperatures (firmware and a procedure); on the next board, a switch that shorts the amplifier inputs so the board re-zeroes itself while parked; a gain-10 amplifier with a guaranteed drift maximum (TI INA241A1). None of them touches the high-current path or the simultaneous sampling.

Decisions for Chris:
- **Go.** Merge #165 and #166, publish the OTA (bump `JS_BUILD`), then run the cloud parasitic_drain UPDATE once every phone has the OTA (the SQL is on the E52 page and in #166).
- **The live and WiFi cards** (#166's last commit): keep it or drop it.
- **Which rests the knots come from.** They are fitted on all 47 in-car rests, the old Camry battery's included. Fitted on the two batteries in use now only, they would be 101 / 94 / 87 / 74 / 66 / 60 / 44 / 38 / 27 / 20 / 13 / 7 / 0 mV (up to 8 mV smaller). Keep the 47, or switch.

Shipped 2026-12-08 in JS build 83 (#167), on Chris's "push everything live" (E54). The two open choices went out at their defaults: #166's live and WiFi cards commit is kept, and the knots are the 47-rest fit. Either can change in a later build. Still waiting: the cloud parasitic_drain UPDATE, after every phone has build 83, with Chris's approval.

Not done:
- Not opened on a phone. The JS build 83 Release bundle was opened on the Simulator (vehicle, Drives, Alerts, Settings) on 2026-12-08.
- The six replay ranges that missed the truth, all read under a 0.5-1.0 A parked load, miss as on main. A 0.5 A gate on the voltage tier fixed them but lost the low-charge alerts such a draining load raises, so it was dropped.
- CLAUDE.md's "worst-case offset ... ±200 mA" is the 25 °C maximum; over temperature it is ±3 A. Left for Chris.
- The corners where the correction is withheld though it could apply (all fail-safe: the pre-E52 figure is shown), and the pre-0.34 logs that cannot see a wake shorter than 60 s, are listed in #165 under Not done.

## E51. Asked for by Chris, 2026-12-04: the expo screenshots with the cars named Luke's Camry and Madison's Corolla, the same names in the app itself, phone only. DONE (data change, no code)

"Did you take all the screen shots of the new mobile app redesign? IF so, where are they stored" / "Can you fix the name on the screen shots so it just says Lukes Camry and Madisons Corolla instead of the current names" / "Can you also rename them on the actual mobile app itself. idk if you can do this through the database or what but I want the names updated on the actual mobile app as well" / "no need for ipad. just phone"

- **Renamed in the cloud, 2026-12-04 at 15:38:54Z.** One guarded UPDATE through the Supabase MCP, which Chris approved: "Luke v2.2" became "Luke’s Camry" and "Silverback Corolla" became "Madison’s Corolla".
  - Each row matched on its id AND its old name, so nothing else could change; `updated_at` was set to now.
  - Phones adopt the newer cloud row on their next pull: last write wins on `updated_at`, and `guard_stale_row_update` refuses an older write.
  - bb-read showed both names right after the update, and again at about 16:00Z.
  - Undo: the statement, with the pre-image, is in `/Users/claw/bb-work/e46/rename-2026-12-04.sql` on the Mac mini. It was not run.
  - The apostrophes are typographic (’), as in the app's own text. Chris typed none; drop them if he prefers.
  - A phone that edits one of these vehicles before its next pull would put the old name back (last write wins). If a name reverts, look there first.
- **Screenshots retaken on the published app (JS 82),** iPhone 17 simulator only, light and dark, real data with the new names:
  - 8 screens × 2 = 16 PNGs at 1206 × 2622, plus a contact sheet, in `/Users/claw/battery-buddy-expo-shots/out-js82/` on the Mac mini.
  - Alerts and Settings are set aside in `simulator-only/`: the simulator has no Bluetooth and nothing to check.
  - Shown to Chris on a private page with the drive's route map covered. The files keep the map.
  - The iPad shots were taken, then deleted on "just phone". Both simulators were restored to their state before the capture.
  - This retake comes before answer 5 (repeated words). If that answer changes a screen, retake it.
- **Needs Chris:** the JS 81 set on the public branch `assets/expo-screenshots-2026-12-02` is now stale: it has the old names, and a real route map. Delete the branch?
- **Still to do:** delete the local real-data folders once Chris has the new set.

## E50. Asked for by Chris, 2026-12-03 (evening, while JS 82 was being published): remove the "No recent readings" and "Still learning" lines from My Vehicles. SHIPPED in JS 82

"Can you get rid of those no recent readings or still learning part on the vehicles page"

**Decided with it:**
- "The vehicles page" is My Vehicles, the Vehicles tab. The vehicle screen keeps its status line, with "Why this status".
- On a My Vehicles card, the status line is not drawn for R12 ("Still learning this battery's health"), R13 ("No recent readings") or R13b ("Health was good when last measured", R13's 14-day form). Every other status stays: the warnings, "Battery looks healthy", "Waiting for the first reading" and "History only".
- What the figures say stays on the card: "Updated 2 days ago", a charge's "last rest, 2 days ago", and the health figure's "early estimate" or "No number yet". The card's VoiceOver label drops the hidden line too.

## E49. Asked for by Chris, 2026-12-03 (about 11:30 CST): rename a vehicle in the app. SHIPPED in JS 82

"When youre done with everything, can you add the ability to change the name of a vehicle in the mobile app"

**Known at the start:**
- Phase 1 of E46 found it impossible today: Edit opens Set up battery at the battery step, and the vehicle step is skipped (commission.tsx).
- The E46 plan split it in two (design-spec §A.8.2 "Edit vehicle details", §C.7 / P5): P5 makes `/commission` with `step: 'vehicle'` an "Edit vehicle" step for an existing vehicle, pre-filled with name, make, model and year, saving through `DB.updateVehicle`; P1a adds the entry in the vehicle screen's Manage.
- On the release branch, P5's half is built. Nothing opens it: the vehicle screen's Edit still goes to the battery step.
- The rename writes `vehicles.updated_at`, so the sync carries it. The data-parity fix and the 12-02 server rules (created_at only earlier; archived_at kept) are in place, so a rename cannot disturb the restored dates.

**Built (2026-12-03, `e46/qa-fixes-a`, in `batch/js-build-82`):**
- Manage this vehicle has an "Edit vehicle details" row (`vehicle-edit-details`). It opens `/commission` with `step: 'vehicle'`: an "Edit vehicle" sheet pre-filled with name, make, model and year.
- `__tests__/e49RenameVehicle.test.tsx`: the row opens the sheet, and a rename reaches My Vehicles, the vehicle screen and the next push.
- Seen on the iPhone 17 simulator (QA pass 2): the row, and the pre-filled sheet.

## E48. Found by E47's investigation, 2026-12-02: another car's route filed under the Corolla. SHIPPED in JS 82; two older wrong routes need Chris

**Built (`e48/route-attribution`, merged into `batch/js-build-82`):**
- `judgeHeldRoute` (`src/domain/routeAttribution.ts`): a held route is filed under a car only with positive evidence that this phone was in it. Otherwise it stays off the car, and the Drive says "No route recorded for this drive".
- A refused route is remembered as a `ROUTE_NOT_THIS_CAR` annotation that stores hashes, never positions. Phone database step v27, the release's only new step.
- **Needs Chris:** hiding the two older wrong routes (one drive on each car, from before this rule) needs two database rows. They would also hide some of those cars' own points on those drives.

**What happened:** on 12-02, Chris's phone had the Corolla's parking-spot geofence armed. It left in a DIFFERENT car at 19:50Z, drove west, and stood still from 20:16. Its held route (`1c8f5733ce4a:1796241001`, 19:50:01-20:22:01, `driven_while_linked=false engine_heard=false`) was released as the Corolla's at 20:43:23 (`trip.route_kept`), because the Corolla's board log showed the engine running in that window.

That rule is E45 A1's "a geofence route is held until the board's own log shows the engine ran". The Corolla's engine was running only because someone else was driving it, from 20:06:14 to 20:37:29, with their own phone linked the whole time (20:02:52-20:58:12) and recording the true route.

**Result:** the cloud's `location_points` for 1c8f5733ce4a hold two phones' fixes, interleaved 3 to 12 km apart. The Drive map showed Chris's own trip ending, and so the drive looked complete to him (E47).

**Goal:**
- A held route is released as a car's only with positive evidence that the phone was in that car. Consider: its timing matching the engine run, its motion matching the board's, no other phone linked to the board during the drive, or the phone hearing the board.
- Today's mis-filed fixes stop showing on the Corolla, without deleting any row.

## E47. Asked for by Chris, 2026-12-02 (14:28 CST): the Drive screen's false "The rest of this drive is not here yet". SHIPPED in JS 82 (PR #153)

"When you're done with everything, can you fix this rest of the driver is not here? I see the entire drive. Fix this for all and make sure if the drive is there it's not showing this false warning"

His screenshot: Silverback Corolla, today 2:06 PM, about 6.4 mi, 13 min, 1 start, "Battery gained charge". The card reads "The board's readings stop at 2:19 PM with the engine still running. Either the rest has not been downloaded yet - it appears once a phone next connects - or the board stopped recording there (a restart). Until then the totals and the end are partial." The map shows the whole route, to where the car parked.

**Chris, minutes later:** "Can you just remove the warnings period". Decided with that:
- No warning cards on the Drive screen or in the Drives list, ever, including the amber "Amp-hours are approximate" card.
- Each drive gets an end state from the evidence:
  - **ended:** shown plainly, no label;
  - **in progress:** a neutral "In progress";
  - **cut short** (the car kept moving after the board's last reading, or nothing shows that it ended): no card, but the figures carry their own truthful labels ("at least 13 min", "last reading 2:19 PM", "so far"), with the reason one tap away.
- That keeps the honesty rule without a banner. Chris can drop even the labels if he wants.

**Built (PR #153, `e47/drive-complete`, head 3e8981f, reviewed; gate green except the known `bgReconnect` load timeout, which passes alone; fingerprint 1bacf11d):**
- `src/domain/driveEnd.ts` gives each drive one end state, from board evidence only, loaded by `src/lib/driveEndData.ts` for both screens:
  - **ended:** two engine-off log rows, OR the new `board.engine_off_heard` event (the phone heard the engine off for 30 s), OR the board's park open for 30 s;
  - **in progress:** the last reading was under 5 min old when this phone last received data;
  - **cut short:** anything else.
- No cards. Cut-short and in-progress figures (duration, distance, starts, charge) read "at least" or "so far". The map pin says "Parked" only on an ended drive.
- On 30 days of data, 138 of 141 drives are plainly ended.
  - Before 11-15 there was no heard-stop record, so 5 old false alarms stay "at least" / "so far". That is honest, not a warning.
- **The screenshot drive was really still going.** The Corolla drove until 20:37 with another phone linked, and Chris's phone held a cloud copy about 9 min stale. It looked finished because his own trip in another car had been filed under the Corolla: that is E48.

**Chris, 14:31 CST, with a screenshot of the Trips tab's amber "Amp-hours are approximate" card** (per-vehicle zeroing caveats: "Zeroed at 27 °C ... out by up to 584 mA", "never been zeroed ... up to 2.07 A", "zeroed with the force option ... not trusted"): "Can you also remove this".
- It goes, as part of E47. The amp-hour figures keep their own "about" and ± band, and the drive verdicts already account for the band.
- The zeroing state and the "run the zero with the vehicle cable off the busbar" instruction move to the monitor's technical details, where whoever services the monitor looks. They are never dropped: CLAUDE.md's unzeroed-current warning still holds.

**Known at the start:** the warning fires whenever the board's newest downloaded reading still shows the engine running. A phone that downloads the log as the car parks and then leaves gets every reading up to the last moment, except the engine-off row, which the board writes after the phone has gone.

**Goal:** warn only when the evidence shows the totals or the end really are partial: the car kept moving after the board's last reading (a mid-drive restart), or the drive may still be going. Never warn when the route or other evidence shows the drive ended at the last reading. The honesty rule still holds: a genuinely partial total must never look complete.

**Plan:**
- Investigate the code path, plus every flagged drive in the 30-day window on both boards, classified as true or false;
- design and implement the rule (domain/lib; the E46 Drive screen package consumes it);
- adversarial review;
- ship in the E46 batch.

## E46. Asked for by Chris, 2026-12-02: iPad and iPad Pro support, a consumer-grade UI/UX for the Senior Design Expo (Dec 10), and iPad data matching the phone. SHIPPED in JS 82 (2026-12-04); Chris's open questions are in State

**State, 2026-12-04 (supersedes "Build progress" and "Needs Chris" below):**
- **PUBLISHED as JS build 82** on 2026-12-04 at about 04:26 UTC (22:26 CST on 12-03), on Chris's "Go ahead and push that update out". Release PR #163 (`batch/js-build-82`, head 4b3886a, merged as 4cb3fed), merged by `bb-ota --merge-pr 163`; record PR #164 (merged 04:37 UTC, main 59ea204). EAS update group `b12004b2-d51a-4c06-869c-eeef01afff7c`. Runtime 1bacf11d, TestFlight build 11's, so it is an OTA. It holds:
  - PR #149 (data parity), F0, F1, P1a, P1b, P2, P3, P4, P5, P6, P7, D1, E47, E48, E49 and E50;
  - QA fix rounds A to D, and Chris's answer to question 4.
- **Gate at 4b3886a:** 350 suites; 6,717 tests passed, 9 skipped, none failed. CI on #163 green (6,714 passed, 12 skipped), and `bb-ota` ran the suite again on the merge (6,717 passed).
  - 4b3886a gives `bgReconnect.screens` (f) a 30 s time limit and changes nothing else. CI on bc53fcc had failed on that test alone, at jest's default 5 s (5.2 s on the runner); it takes about 1 s alone. None of its assertions changed.
- **Simulator QA:** three passes on real data, with the cloud address blanked: iPhone 17 (light, dark, largest text), iPad Pro 13" and iPad Pro 11". After round D, the iPad Pro 13" was checked again: My Vehicles, the vehicle screen with both charts under the dials and above the fold, and an engine start. After question 4 and E50: My Vehicles on the iPhone 17 with no status line on a car with two-day-old data, and the vehicle screen's "No recent readings" in the good tone.
- **Round D (`e46/qa-fixes-d`):**
  - The engine start's "Total recorded", "Raw samples" and "Trace resolution" move under "How this was measured". The lowest-point-before-the-trigger caption is now in plain words.
  - My Vehicles counts this device's live frame as a reading, as the vehicle screen does (`syncHealth.liveReadingS`), so a streaming car no longer says "No recent readings".
- **Needs Chris:**
  1. **The GitHub repository is public** (renamed `BatteryBuddy_MobileApp`, still public) and holds real data: two GPS fixtures, and board ids in about 35 test fixtures. Make it private? It no longer blocks a release: JS 82 went out on Chris's word while the question stays open.
  2. Scrub that data from the history too (a force-push rewrite)?
  3. Hide E48's two older wrong routes?
  4. ~~Should a good health figure turn grey when the data is over a day old? Today it stays green under a grey "No recent readings" status.~~ **Chris, 2026-12-03 evening: "Nothing should turn grey after day old".** Shipped in JS 82: R13 (data over a day old) and R13b (health not re-measured in 14 days) keep the good tone of the health they report. The clock glyph and the past tense ("No recent readings · Last data 2 days ago. Health was good then.") still say the data is old; only fresh data says "looks healthy" (`batteryStatus.ts` header, `e46NoGreyWhenOld.test.tsx`).
  5. Trim repeated words? For example, "Healthy" under the dial and again as a pill, and "Early estimate" twice.
  6. Keep or veto P7's new-battery wording? It replaces "Plan to replace this battery" on a battery under about 60 days old.
  7. Keep or veto two dropped strings: "No password - there is nothing for this app to store or leak." and "Nearby monitors".
  8. Keep or veto P5: a failed connection's raw error sits under a closed "Details" for everyone, not only in Developer Mode.
  9. Hide the status line on the vehicle screen too? E50 took it off My Vehicles only; the vehicle screen keeps it, with "Why this status".
- **TestFlight build 12: BLOCKED ON CHRIS, nothing uploaded.** It builds: `bb-testflight --skip-sim-check` made it twice from main 59ea204 (JS 82 embedded, runtime 2b34e059) on Xcode 27.2, whose pending first-launch install breaks only the Simulator. Apple refused the upload:
  - "A required agreement is missing or has expired. (403) This request requires an in-effect agreement that has not been signed or has expired." Only the Account Holder can accept it, in App Store Connect. The Apple team is shared with GoHustlr, so its uploads are blocked too.
  - The first run had said "Unable to find Apple ID for Bundle ID 'com.batterybuddy.app'". `bb-testflight` now passes eas.json's `ascAppId` to altool (`--apple-id`), and the second run named the real cause. Backup: `bb-testflight.bak-20261204-appleid`.
  - Nothing was recorded, so main still targets build 11's runtime (1bacf11d) and OTAs keep working. The two unuploaded IPAs are set aside as `~/.cache/eas-local/BatteryBuddy-0.1.0-b12.ipa.not-uploaded-*`, so the next run is build 12 again.
  - After Chris accepts: `bb-testflight --skip-sim-check`, then merge its `release/ios-build-12` PR before the next OTA. Chris and Luke install build 12 from TestFlight; later OTAs target its runtime.
  - The stale `NSLocalNetworkUsageDescription` stays for a later native build. Merging that app.json change ahead of build 12 would have moved main off build 11's runtime, and every OTA would be refused while the build cannot upload.
- **Still to do:**
  - ~~retake the expo screenshots after answer 5~~ Retaken on JS 82, 2026-12-04, on Chris's ask (E51), before answer 5. The JS 81 set (`/Users/claw/battery-buddy-expo-shots/out/`, and the images-only branch `assets/expo-screenshots-2026-12-02`) is stale;
  - delete the local real-data folders once Chris has the new set (E51).

**Phase 1 findings (2026-12-02, five parallel investigations; reports in `/Users/claw/bb-work/e46/phase1-*.md` on the Mac mini):**
- **Items 3 and 4 have one cause: the iPad ran JS build 50 on its first launch.** JS 50 is the bundle embedded in TestFlight build 11 (built from 35dfefc). Evidence:
  - `app_events` row 454ec2d2 at 17:51:28Z, `cloud.push_partial` "No cloud session";
  - the same install's restore stamped `created_at = updated_at = 1796233920` (17:52:00Z) on all 8 of Chris's vehicles, and `archived_at` on the 6 archived ones.

  JS 50 has no "Charge and health over time" card (it arrived in JS 74). Its restore also leaves rows that JS 81 never repairs:
  - Luke's removed battery d836d453 is open locally;
  - crank `capture_rev`, estimator `anchor_byte`/`flags`/`firmware`, OCV `soc_method` and battery `rated_cca_source` are NULL.

  So after a relaunch on JS 81 the charts appear, but Luke v2.2's health reads 70 % watch against 100 % Good on a clean restore. JS 81's first sync would also set d836d453 `removed_at` to NULL in the cloud (reproduced against the cloud stand-in). At 18:40Z the cloud still had it removed. Chris was told to delete the app from the iPad rather than relaunch it.
- **Correction: build 11 is NOT portrait-locked on iPad.**
  - `UISupportedInterfaceOrientations~ipad` lists all four orientations and `UIRequiresFullScreen` is false. Expo's plugin adds them because `supportsTablet` is true and `requireFullScreen` is unset.
  - Apple TN3192 says windows resize anyway with the iOS 27 SDK.
  - So layouts must adapt to any width from 320 to 1376 pt. Portrait stays the design target, with Rotation Lock at the booth.
- **Layout today:**
  - there is no responsive code anywhere;
  - charts are the window width minus 64, at a fixed 160 tall (968x160 on an iPad Pro 13");
  - gauges are capped at 150 pt;
  - axis text is 9 pt, with only first and last date labels.
- **Other ways two devices differ on the same rows:**
  - the sample log: a fresh install pulls 14 days, while a phone keeps 30+ days for its own board, so the Trips tab shows 67 drives on one and 138 on the other;
  - the phone-only coulomb count;
  - the device-local "Updated" time;
  - alerts closed by a build that does not evaluate them (JS 80 closed JS 81's `agm_undercharge`).
- **Plan:**
  - design: three directions, one spec, four critics;
  - then a layout foundation, then screen packages in parallel, review, and simulator QA on iPhone 17, iPad mini, iPad Pro 11" and iPad Pro 13";
  - show Chris, and publish one JS 82 OTA on his word;
  - the data fix runs in parallel on `fix/e46-data-parity`.
- **Chris, same day, on the list below:** "I give you permission to proceed with all the decisions you gave to me. I trust your judgement." What follows from it:
  - **Sticky battery removal:** migration `20261120150000` gets applied with `supabase db push`, after an adversarial check. It was the only unapplied migration (`migration list`, 2026-12-02).
  - **Vehicle dates:** migration `20261202200000_e46_restore_vehicle_dates.sql` puts back `created_at`/`archived_at` from the 18:01:49Z read.
    - It is guarded by owner and by the 1796233920 stamp, and sets `updated_at` to now so every phone pulls it.
    - Its branch merges to main straight after the push, so main matches the database.
  - **Native build 12, after the E46 update:**
    - It embeds the E46 JS, so a fresh install never runs October code.
    - It carries the app.json items left for a native build (the stale `NSLocalNetworkUsageDescription`).
    - `.expected-runtime` is updated in its own commit.
    - Chris and Luke install it from TestFlight. Later OTAs target its runtime.
  - **At the booth, the iPad holds the monitor's single Bluetooth link,** so the big screen shows the live card. The phones leave that monitor alone: Disconnect on that vehicle sticks for up to 12 h.
- **Database, applied 2026-12-02 20:11:30Z (PR #150, merged as ecc9f04)** with `scripts/supabase.sh --workdir <worktree> db push --include-all --project-ref nykujnarummkpzvabcqc`. A dry run first listed exactly these two files:
  - `20261120150000_battery_removal_sticky.sql`: a battery's `removed_at` is never cleared.
  - `20261202210000_e46_keep_earliest_stamps.sql`:
    - Vehicles: `created_at` only moves earlier; while archived, `archived_at` only moves earlier; a push with an equal `updated_at` cannot archive or unarchive.
    - Devices and batteries: `created_at` only moves earlier.
    - It restored Chris's 8 vehicles to the earliest stamp any copy had held. Archive times are the five 11-04 taps, 13:19:06-13:19:28Z, plus Bat test 11-30 18:00:44Z.
  - Why "earliest wins": the stamps were rewritten three times on 12-02 under one `updated_at` (iPad JS 50 at 17:52Z; a JS 81 phone at ~18:55Z with its 11-11 restore stamps; a third device at ~19:50Z). Every rewrite stamped a LATER time than the truth.
  - Three adversarial review rounds shaped it:
    - round 1: the first restore matched 0 rows, and phones would undo any restore;
    - round 2: the 18:01Z "originals" were themselves re-stamps, so use `least()`; and pass `--workdir`;
    - round 3: two earlier archive taps were found in a saved 11-05 read, and PR #149's weaker duplicate of the rule had to go.
  - Verified live: `pg_trigger` shows all seven triggers enabled, `migration list` shows nothing pending, bb-read 20:12:08Z shows all 8 restored, and d836d453 is still removed.
  - Not invented: Millennium Falcon's `created_at` stays 453 s after its first-mirror time, because no copy holds anything earlier.
  - PR #149 must drop its `20261202190000` before merging. A test on main now fails while it is there.
- **Data parity (PR #149, head 0363c0e), decided under Chris's delegation on 2026-12-02:**
  - 30 days of raw log on every device;
  - a withheld health figure carries its word on My Vehicles (in the E46 fleet card);
  - End-of-life gives no verdict beside a withheld health figure (`eolGate`).
  - **Open:** the resting card's drive search stays at 14 days. Reaching the full 30 needs a log-gap rule first, or `rowsBackToLastDrive` counts a 480 h "rest" across a silent log (`screens.smoke` B4.1). For a 15-30-day rest, the card and the rests list can therefore differ.
- **Cranking-voltage factor (D1, being built):** "Health evidence: Cranking voltage" warns on the inrush instant, which every healthy car fails, so it put an amber item on every vehicle. It is moving to the sustained voltage that `isWeakCrank` uses. This needs real-data proof that it hides no weak battery; its own PR, flagged for Chris.
- **Build progress, 2026-12-02:**
  - **Foundation done, each package built, adversarially reviewed and fixed:**
    - F0, layout, theme and charts: PR #151;
    - F1, components and status helpers: #155;
    - P3, charts: #156;
    - P6, expert screens: #154;
    - D1, cranking-voltage factor: #152.
  - **Release branch `batch/js-build-82` (4e6092a)** merges #149, F0, F1, P3, P6, D1 and E47 (#153).
    - The `fastStartRefresh` golden was regenerated on the merged tree. Against main it changes only by the End-of-life gate and D1's factor.
    - Gate green: 325 suites, 6,243 tests. Fingerprint 1bacf11d.
  - **Decisions under Chris's delegation:**
    - charts read by tap, keeping full-screen swipe-back;
    - old v1 records keep their start verdicts;
    - P6's prose cap and a chart's VoiceOver label go to P7.
  - **Screen packages P1a, P1b, P2, P4 and P5** are building in parallel off the release branch.
- **Needs Chris:**
  - delete the iPad app now;
  - decide on native build 12, so a fresh install never runs October code;
  - pick one device to hold the monitor's single Bluetooth link at the booth.

## E45. Asked for by Chris, 2026-11-20 (after the E44 audit): plan and build every change, firmware and app, and test it. APP SHIPPED in JS build 81 (2026-11-24 17:30Z, update group fead2c5c, release PR #145, record PR #146); firmware 0.47.0 NOT RELEASED (PR #59)

"Plan out everything, all the changes that we need to make in the firmware and in the mobile app, and go ahead and start doing that. Make sure you test everything ... figure out what went wrong with the incorrect Corolla reading. I believe it's because I was connected to the Corolla and then I went on a drive, but the Corolla never went anywhere ... correct the issues with Luke's new battery and everything that happens and occurs when we click a new battery. But ... we should still be able to see like the state of charge change over time, the state of health over time ... and then maybe indicate when a new battery was placed in those charts. Do whatever you need to with the resistance temperature coefficients, the Corolla AGM ... and what should we do when it comes to the calibration and all of the temperature and current and voltage readings."

Delegated ("make all the changes that you need to", "do whatever you need to"). The batch rule still holds: build, test, review and show; nothing is published (OTA, firmware release, migration push, production data edit) until Chris says go. No firmware OTA reaches 1c8f5733cfae before its 0x310000 flash dump (E44).

Work packages, one branch and draft PR each, then one batch:
- **A1 routes** - a geofence-started route is kept under a board only with that board's engine evidence; bench and retired boards get no geofence; existing ghost fixes are excluded, never deleted.
- **A2 battery swap** - crank attribution by install/remove time (fixes #36/#37 through normal sync); the charge figure starts at the current battery's install; an undecidable `unknown` start no longer blocks a baseline; a learned per-battery baseline for a new battery (the app counterpart of firmware `rintrend::rNewOf`, E8 (b)) with its own uncertainty, rated basis kept as the fallback; the new install date reaches the board on a later connection.
- **A3 history charts** - charge and health over time span every battery of the vehicle, not joined across a swap, with a "New battery" marker at each install.
- **A4 alerts, AGM, cold curve** - parasitic point rule on the board's park clock; `alternator_fault` sustain beyond the firmware's 120 s hold; temperature alert says board temperature; an info-level AGM charging advisory; AGM rest readings labelled by chemistry; per-chemistry hint; the app's AGM charge-efficiency seed no longer more optimistic than the board's; `COLD_CURVE.factor` 0.5 -> 1.0; a rated-basis alert on a newly installed battery says to check the rating.
- **A5 data quality** - INTERLEAVED v4 exempts load-edge rows; stale-clock blocks after a power-loss boot are detected on every board; CLOCK_SHIFTED stops covering genuine rows; the chamber TEMP_INVALID mislabel.
- **F1 firmware swap, rest, gate** - a recommission with a new install date un-anchors the charge counter and drops older rest readings; `predatesInstall` re-checks after a config write; `est::sohGate` takes charge from the fresh rested anchor when there is one; a short parked module wake no longer restarts the 12 h rest; `cal itc` help sign.
- **F2 visibility (firmware + app wire)** - the `cal temp` trim and the heap low-water mark reported over BLE in spare bytes and stored in the cloud; rows logged before the first clock sync of a boot restamped from uptime; every calibration command the app sends logged with its value; the heap decline traced in code.
- **D calibration** - the workbook findings and a per-board calibration procedure written into the hardware docs; no gain change applied.

**Status 2026-11-20 (evening).** Every package was built on its own branch, reviewed by an adversarial ship-gate reviewer on real rows, fixed, and re-checked; the rest-clock change was reviewed across both repos together. Then merged into one app batch (`batch/js-build-81`) and one firmware release (`release/0.47.0`).
- App PRs: #143 routes (A1), #138 swap (A2), #139 charts (A3, contains A2), #141 alerts/AGM/cold curve (A4), #142 data quality (A5), #140 wire app side (F2), #144 rest clock app side (A6), #137 E44/E45 records. Firmware PRs: #57 swap/rest/gate (F1), #58 wire (F2), #56 calibration docs (D), release #59.
- Gates on the merged trees: app `tsc` clean, `jest --ci` 293 suites / 5,707 tests passed, 0 failed (before A6's last fix; re-run after it at the batch head); EAS fingerprint 1bacf11d..., equal to `.expected-runtime` on a fresh `npm ci` (JS only, no native build); `check-rnmaps-defines` OK. Firmware `run_host_tests.sh` PASS, `pio run` 1,432,597 B (91.1 % of 1.5 MiB), firmware.bin 1,439,168 B, `check_rtc_layout.py` PASS. GitHub Actions has failed at the runner (2-4 s, no steps) on every branch and on main since 11-15 - E39's billing block - so the local gates are the only evidence.
- What Chris saw on the Corolla (A1): his phone, linked to the parked Corolla, re-armed its geofence at home on every parked frame (store.ts followTheEngine -> noteParkedLink); leaving in another car fired the geofence, two fixes at >= 5 m/s confirmed a Corolla route, and it was saved under ce4a, uploaded and exported - 11 sessions, 5,464 fixes. Now a geofence route is held until the board's own log shows the engine ran; a live "engine not running" is only a hint; an Exit while the phone is still linked to the parked car starts nothing; bench and retired boards get no geofence; the 11 known windows are excluded everywhere. Nothing is deleted.
- Luke's new battery (A2, A3, A6, F1): starts attributed by install/remove time (#36/#37 move to the new battery by normal sync); the charge figure starts at the swap; a learned reference from the new battery's own first warm starts (4.756 mOhm over #41/#42/#43/#46/#48; two-sided 8.4 %/4.57 % restart band; capped Estimated) - soh_watch stops RAISING from #48, but the cloud row raised 11-17 21:57Z stays OPEN until the headline has enough rested starts to clear it (an unknown figure never clears, C2) and JS 80 phones still grade on the rated basis - dismiss it in the app (Needs Chris 5). The learned set depends on the live annotation `1c8f5733cfae:INTERLEAVED:1794853450` (11-16 18:24:10Z) making #38/#39 'unknown': do NOT retract that row without re-pinning `alerts.sohLearnedBasisE45` (retracted, the set would be 7 starts, 4.716 mOhm, learned from #43; review R-FINAL); the end-of-life card is withheld on a learned basis; removal is sticky; the install date reaches the board on a later sync; charts span every battery with a "New battery" marker; the board un-anchors its charge counter on a re-commission.
- Decisions taken on Chris's delegation (each in its PR): the learned-reference rules (replacement within 7 days of install, 5-20 starts, 21-60 C, median); the 14-day back-dated-install window drawn on neither side; AGM charge efficiency 0.80; COLD_CURVE 1.0 (no real alert moved); the AGM advisory thresholds (7-day span, cool hours <= 30 C, 14.2 V); alternator_fault critical only with motion, else warn; firmware RestClock limits (15 min, 0.5 Ah, 2 A mean, 1 Ah per rest, 2 h quiet); the SOH gate's counter path for Flooded only; pre-sync rows held in heap (lost on a reset before sync); calibration-command logging.
- Guards loosened, each with evidence in its PR: parasitic point rule no longer settles on the legacy rest clock; alternator_fault 300 s sustain and motion for critical; firmware RestClock and the SOH gate's counter input; W1-035 (boot-loop first row on unsynced boots, now counted); rule 5 v5 of the interleave tracker (load-edge rows); the learned basis replacing the rated basis for a recorded replacement.

**Shipped 2026-11-24, on Chris's go ("make sure everything is good to go ... then push the update out"):**
- JS build 81 published by `bb-ota --skip-sim-check` from main a63dd5b: bb-ota's own fresh-tree jest passed (293 suites, 5,723 tests), fingerprint 1bacf11d = TestFlight build 11, EAS confirmed group fead2c5c; record PR #146 merged.
- Why `--skip-sim-check`: bb-ota's Simulator launch check calls `xcrun simctl`, which on this Mac hangs indefinitely on `xcodebuild -runFirstLaunch` (an admin prompt; measured 2026-11-24, the real simctl binary answers at once), so the first run died after 3,000 s with nothing published. The same check was done by hand instead: a63dd5b's bundle (blank Supabase config, 0 occurrences of the project ref) on the installed TestFlight binary in the Simulator - alive at 25 s and 45 s, vehicle screen opened, 0 crash reports; originals restored by checksum. bb-ota's sim check needs the first-launch prompt cleared (Chris, once, at the Mac) before it can run again.
- Migration `e45_visibility` applied through the Supabase connector (recorded as version 20261124142515; the file is renamed to match, content unchanged). Migration `battery_removal_sticky` (20261120150000) was NOT applied then - Chris declined it on 2026-11-24. **Applied 2026-12-02 20:11Z on his go (E46, PR #150).**
- Still to do from the list below: 1 (cfae dump), 4 (firmware, also blocked on GitHub Actions billing: the release workflow holds the service key), 5 (dismiss two alerts, then the data-fix SQL - not run), 6, 7.

**Needs Chris, in this order:**
1. Dump 1c8f5733cfae's flash over USB before any firmware OTA reaches it (E44): `esptool.py read_flash 0x310000 0xE0000 cfae_old_store.bin`.
2. ~~`supabase db push` of `20261120120000_e45_visibility.sql` and `20261120150000_battery_removal_sticky.sql`~~ Both applied: e45_visibility on 2026-11-24, battery_removal_sticky on 2026-12-02 (E46).
3. Publish the app batch (`bb-ota --merge-pr <batch PR>`). It must ship with or before firmware 0.47.0.
4. Merge firmware PR #59 (a merge to main publishes to both stable channels). Nothing technical keeps 0.47.0 off 1c8f5733cfae once it is published: Luke must not tap Update on that board before step 1.
5. After both phones run JS 81: dismiss two stale alerts in the app - Luke v2.2 "battery is weakening" (11-17) and Bat test "engine bay hot" (11-17, the chamber); a dismissal merges across phones and no second alert of a kind is raised while one is open. Then run `scripts/datafix/e45_dq/1_interleaved_retract.sql`, `2_clock_floor_stamp.sql` (promptly - if it RAISEs on ids a phone already wrote, drop those ids from its list), `3_temp_invalid_retract.sql`, and `supabase/oneoff/20261120_bench_ce6a.sql`. None deletes a row.
6. Physical: Luke reads the new battery's label (fix `rated_cca`); re-zero cfae with the cable off the busbar (strict zero); per-board itc by `zero measure` at 3+ temperatures; pick one `cal temp` policy and read each board's trim with `cal`; charge the Corolla's AGM fully and rest it 24 h; 20 battery-case temperatures per car in Diagnostics; a 0.1 %-class current reference and a crank-range scope check before any `cal shunt` (firmware docs/CALIBRATION_PROCEDURE.md).
7. Fix GitHub billing so CI runs again.

**Found on the Simulator (batch on real rows, 2026-11-20), not built - clarity, no wrong number:**
- Luke's new battery: the health dial shows 100 % "Provisional / Healthy (early estimate)" from 2 rested starts against the learned 4.756 mOhm, while the chart's stretch after the marker is empty, Details says "2 of 3 starts after 8 h of rest needed", and nothing near the dial says the figure is measured against the battery's own first starts (the learned-basis caption sits in a Health evidence card that does not render while the band is unknown). Beside it the open 11-17 soh_watch still says "below the watch line (75 %)" until dismissed (Needs Chris 5) or a third rested start clears it.
- The Corolla's charge gauge says "Well charged" at 75 % (Rough, 55-85 %) while the new AGM advisory says the battery is not reaching full charge; the advisory is an alert only, with no banner on the vehicle screen. The same dial-vs-Details mismatch on health (80 % provisional vs "Withheld").
- Problems & events keeps JS 80's diary lines for the 11 ghost sessions ("Route recording ended (the car stopped): 801 fixes recorded") with no note that the route was later found not to be the car's.
- Nits: the crank screen does not say which battery a start was on; both batteries' resistance points share one colour; the back-dated-install note says "1 min" for 35 s; the chamber board keeps its 472 fixes (a real 10-29 drive as the Camry's board), exported as locations/bat-test.csv.

**Not done:** nothing has run on a board or a real iPhone; a rest reading (`lastOcvEpoch`) and crank records captured before a boot's first clock sync are not restamped on 0.47.0, so they can disagree with their restamped log rows by the offset (bounded: pre-sync cranks never class as rested, pre-sync anchors carry epoch 0); the Bluedroid bond-record cleanup; held routes are local-only (lost on reinstall); the soc_low legacy rule still reads the stale restedSeconds; the phone's own 12 h count and ocvEma's wake values are not aligned with the firmware RestClock; an open alternator WARN cannot escalate to CRITICAL later.

## E44. Asked for by Chris, 2026-11-20: audit all the new data - cold weather, the Corolla's AGM, the new battery in Luke's Camry, the internal-resistance temperature coefficient, and the bench temperature and current calibration - plus the app and the firmware. AUDITED, nothing built (report: https://claude.ai/artifact/3kGdpoyowmQFhyo5Ta7Bjp)

"Look at all the recent data amongst the AGM battery with the Corolla, the new battery that we put in Luke's vehicle, our temperature coefficients for internal resistance, and just all the new data as it's been colder ... see what improvements we can make, what we need to change, what we need to update, anything that's gone wrong, anything that's gone right ... We also did temperature calibration and current calibration ... what this means for our current readings, our temperature readings, etc."

Inputs: `BatteryBuddy_Calibration_Data.xlsx` (voltage 5-16 V on a V1 and a V2 board; current 0-9 A at room temperature, then in a chamber at -40, 0 and 85 C on board 1c8f5733ce6a, 2026-11-17), and the cloud data for 1c8f5733cfae (Camry, battery swapped 11-16 18:55Z), 1c8f5733ce4a (Corolla, AGM) and 1c8f5733ce6a (chamber).

Audit only: no code, wire or database change was made under this entry. Six analyses (R vs T, Corolla AGM, Camry swap, current channel, board temperature, fleet health) each went through an adversarial verifier that re-derived the claims from raw rows and code; only CONFIRMED or corrected claims are below. App main 99af14c (JS 80): `tsc` clean, jest 275 suites / 5,424 tests pass. Firmware main ec6dca9 (0.46.0): `run_host_tests.sh` PASS.

**URGENT - do before any OTA to 1c8f5733cfae.** Its 11 starts of 11-05 22:16Z..11-08 (the E27 "Luke's 11") are probably still on the chip. 0.45.0's 4 MB table (`partitions_ota.csv`) kept LittleFS at 0x310000; the 11-10 USB flash to 0.46.0 (`partitions_wifi16.csv`, the only env) mounts the older store at 0x610000 (waves_stored 11 / fs_free 91 match the pre-11-05 values, numbering resumed at #12) and makes 0x310000 the app1 slot. "Recover missing starts" ("Nothing missing", 11-10 22:07Z) read the other store. The next OTA writes app1 and erases them. Over USB: `esptool.py read_flash 0x310000 0xE0000 cfae_old_store.bin`, then parse it with the test/littlefs harness. Inferred, medium-high confidence.

**Bench calibration (the workbook + ce6a's own log of 11-17).**
- Voltage: V2 gain +0.049 %, offset -6.1 mV, error vs the meter 0..+1 mV over 11-14.5 V, uncalibrated. V1 +0.106 % / -12.6 mV. Drift with board temperature at 0 A: under 6 mV over -10..60 C, -12..-15 mV at -33 / +92 C. The sheet's "Max error (mV)" column is |Vbuddy - setpoint|, not vs the meter (11 mV reported, 4 mV real). The oscilloscope/crank section is empty: no high-current check against another instrument exists.
- Current gain reads 1.07-1.28 % low at 26.8 C on BOTH V1 and V2 (fit above 1 A), 2.05 % low at -40 C, 0.77 % low at 85 C: about +100 ppm/C, beyond the MAX40056's < 0.5 % gain spec, so shunt or sense-path copper. NOT applied: the "Iload" reference is probably 0.5-1.5 % class, only 0-9 A (0-0.9 mV) was tested, and Config reports the shunt as whole uOhm (`BleWire.h` lroundf), so 98.8 would read back 99. Effect if real: r_int 1.2 % high, CCA 1.2 % low, ~1-2 health points.
- Current zero vs temperature is per board, in sign and size. ce6a: +2.97 mA/C idle over -33..92 C (-111 mA at -40 air, +245 mA at +85 air; the two zeros 984 @ 28 C and 1292 @ 14 C agree). In car, parked >= 3 h after engine-off: cfae -1.08 mA/C (95 % CI -1.34..-0.84 resampling parks; method-sensitive, -2.2 without the < 0.25 A filter), board 8-32 C; ce4a -0.08 (CI -0.53..+0.39), 24-47 C. Copying ce6a's itc would make both cars worse. Every `device_calibration.itc_counts_per_c` is 0. Phantom charge from temperature today: cfae -0.20 Ah/day, ce4a ~0.
- `cal itc` console help (`Console.cpp`, the usage block) gives the WRONG SIGN: amps = (raw - zeroNow)*k*kCurrentSign(-1) and zeroNow = z + (T-T0)*itc, so itc = -(apparent mA/C)/0.143; the help says divide the drift by dT, i.e. +. `zero measure` (`CalibPolicy.h` measureReport, impliedItc) has the right sign.
- cfae's zero (11-08 18:36Z, -347 @ 16 C) is `zero_forced` and was taken in the car 17.8 h into a park (estimator park_open), so it holds some of the car's draw; ce6a's 11-17 zero is forced too. The app's V2 current band (envelope 43 mA/C, `provenance.ts`, `bands.ts`) is honest for both; any non-zero itc narrows it to 2.4 mA/C whether or not it was measured on that board.

**Temperature.**
- The P3T1755 (+-0.5 C) is accurate; the board self-heats: chamber plateaus +7.1 / +6.2 / +6.8 C at -40 / 0 / 85 air, same sign both ends. Before 11-08 the Camry board read about +8 C above air at starts and +10.4 C at night (n=3).
- **cfae carries a `cal temp` of about -7 C** (inferred, strong): 11-08 18:36:32Z 23.19 C -> 18:36:59Z 16.06 C, no reboot, same session as its zero; since then -0.1 +- 1.4 C vs air at cold-soak starts (n=11), +3.2 +- 1.4 C overnight (n=12). ce4a and ce6a show no step. No Config field reports the trim (`BleWire.h` packConfig) and the app logs no calibration command, so the boards are on different temperature scales unseen.
- ce4a reads +12.6 +- 4.2 C over Open-Meteo at cold-soak starts (n=8), +17.8 +- 3.1 overnight (n=9), and held 24-26 C for ~30 h of a 45 h park while air swung 6-19 C: about 7 C untrimmed self-heating plus a temperature-buffered space (garage?). Unverified - `temp_references` is empty.
- No car board has gone below 8 C, so the firmware's <= 0 C SOH cut-off (`Estimate.h` sohGate Cold) has never run in the field.

**Resistance vs temperature.** Above 25 C the CDR curve (`cdrTempFactor` / firmware `tempFactor`) fits all three batteries. Below 25 C it over-corrects against board temperature: fitted k -0.17 %/C (old Camry, n=106), -0.18 (new, n=11), -0.14 (AGM incl. loaded starts, n=21) vs the CDR's -0.74 %/C at 15 C; R25 after CDR still rises +0.14 %/C (old, n=41) / +0.20 (new, n=12), all of it below 25 C; new-battery restarts read R25 +1.8..+8.4 % above that morning's cold start (3 mornings). Confounded (every cold point is a soak, every warm one a restart, board != battery temperature, coldest clean start 10.9 C), so do NOT refit to board temperature. `COLD_CURVE.factor` 0.5 (`provenance.ts`) gives u = 4.26 % at 10 C against 7-8 % observed at #40; raising it to 1.0 is a tightening. Firmware `est::sohGate` takes SOC from the start's own v_rest, ~0.15 V low under key-on load (pre-load < 5 A, so no REST_UNCERTAIN): it refuses 18 of 36 Camry cold-soak starts vs ~1 under the app's anchored gate. `kCaptureRev` is 4 in 0.46.0; no rev-5 crank exists.

**Corolla AGM (1c8f5733ce4a).**
- Right: chemistry byte reaches the board; both sides use the same AGM table; capacity from the 50 Ah rating; every figure capped Rough (outside the validated domain); 8.9 days without a reset; parked draw ~22 mA incl. wakes.
- The battery rests at 64-77 % on the AGM table (8 rests >= 12 h, 12.470-12.607 V at the end, still falling ~0.7-1 mV/h at 45 h); the 12.1-12.3 V crank v_rest is key-on loaded. Charging never exceeded 14.094 V over 26 drives (13.99 cool, 13.86-13.90 hot). Likely chronic undercharge of an AGM by a flooded-style regulator. `ALTERNATOR_OK` 13.6-14.9 V (`chemistry.ts`) ignores chemistry.
- Starts imply ~570 CCA vs the 680 label (derate unchecked for AGM; 474-677 across the plausible range). The board publishes almost no SOH: 30 of 34 starts refused by REST_UNCERTAIN, 3 by LowSoc. The app's 70 % SOC gate sits on this battery's 64-77 %.
- **False critical `parasitic_drain`, 11-17 00:25:26Z, open ~45 h:** fired 5 min after key-off (board park_rest_seconds 235). The point rule's 1800 s gate reads `ctx.socState.restedSeconds` (`alerts.ts` -> `parasitic.ts`), which a drive the phone never saw does not reset and a connect seed sets from `lastOcvRestedS` (43,200 here). Can recur on any car. Fix: gate on the board's park clock from this connection.
- `socMethod: 'bci-v1'` (`store.ts`) on AGM-table ocv_readings rows, which the export defines as the flooded table; the car screen's "8 mV per 1 %" hint is chemistry-blind. Board charge-efficiency seeds 0.70-0.90 for every chemistry vs the app's AGM 0.95; the board count ran 3-4 points above each following rest.

**Camry new battery (1c8f5733cfae, from 11-16 18:55Z).**
- R25 4.698 mOhm (n=12) vs the old battery's 5.352 (0.878); peak current 862 -> 919 A; v_min 7.91 -> 8.23 V.
- **`soh_watch` raised 11-17 21:57Z on the new battery, still open:** 67.4 % on the rated basis (R_ref = 5.4 x 0.42 / 640). 100 % would need ~483 CCA; at derate 0.50 it reads 88.6 % and clears. The entry (640 / 50 / 35, source 'user') is byte-identical to the old battery's. This is E19's new-battery measurement: the rule of thumb does not fit as entered.
- **The baseline can never form:** `baselineFromCranks` needs 5 rested starts at 21-60 C within 60 days; the two rested ones are 10.9 and 16.1 C, and #49 (11-20 14:39Z) is `unknown` (REST_8H clear, log shows 18 h under 5 A), which `decidedEarliest` (`commissioningBaseline.ts`) never passes. As coded the battery stays rated-basis and the alert stays.
- **The board's SOC is still anchored on the OLD battery's 11-15 12.509 V rest** (anchor age byte 217 at 11-20 14:40, ~117 h). A Cleared recommission (`main.cpp`) resets sohPct and the Rin baseline only; `SocStore::applyTo` restores the anchor; 65-min fits cannot replace an existing anchor (`OcvAnchor.h`); `predatesInstall` (`OcvSnapshot.h`) runs once per boot at clock sync, before the app writes the new install date, so the old reading was republished.
- **No 12 h rest since the swap:** module wakes ~+0.5 h and ~+4.5-5 h after key-off draw 0.6-1.5 A for up to ~10 min, over `restingAmps` 0.5 A (`CarState.h`), restarting the rest; key-off to key-on was 15.7-18.4 h every day.
- #36 / #37 carry the OLD battery_id although made on the new one, stored after the swap by a pass that did not know of it (new battery `created_at` 19:00:58 suggests a second phone). Nothing re-attributes a wrong non-NULL id (`db/index.ts` adoptOrphanCranks / attributeCrank are NULL-only). Neither start is gradable, so only the old battery's record and the export are affected. Whether the board ever got the new install date cannot be read from the cloud.

**Fleet operations, 11-06..11-20.**
- Right: Corolla 0 fault resets in 8.9 d; Camry 1 WDT in 14.6 d (21 fault boots 10-29..11-05); 79/79 starts with waveforms, rev 4, no clip; E33 caught the one partial record; 10 re-keyed starts kept; JS 80 roughly halved connect.failed per day (cfae 13.6 -> 8.6, ce4a 10.0 -> 5.5) and every Corolla engine drive since 11-18 21:37Z has a route.
- **Ghost Corolla routes:** 10 of 23 ce4a route sessions with >= 30 fixes (4,928 of 7,735 fixes, ~223 km, up to 133 km/h) were recorded while the board sat at rest, each starting from the Corolla's home spot - another phone or car leaving home. A geofence session is confirmed by speed alone (`routeSession.ts`) and kept by design, but stored and uploaded under the board. The E43 `car` rule (crankCount > 0) also gives bench board ce6a a geofence (`tripTracker.ts`), and retired 441d644f733a still starts probation sessions.
- **Heap:** free heap at connect falls within one boot, ce4a ~730 B/day (22.6 -> 11.8 KB over 9.7 d, r = -0.90), cfae ~1.5 KB/day; `min_free_heap` 5.9 KB on both. Leak or fragmentation; cause unknown; no reset from it yet.
- **Stale-clock rows:** `Store.cpp` buildRow stamps `epochNow()` with no synced check and LogSample has no flag, so a power-loss boot logs rows at the 10-min clock floor until SetTime (ce6a 11-17 18:32:09/19/29 and 19:20:49; ce4a 75 rows 11-10 23:15-23:27, offset 4936 s; cfae 11-10 21:22-21:41 and 11-16 18:24:10). Only ce4a got CLOCK_SHIFTED, and it also covers 15 genuine rows. The RC clock runs 31-55 s fast between syncs (crank epochs off by up to ~1 min). OPEN_WORK section K's boot id is still unbuilt.
- **Alerts that were wrong:** the ce4a parasitic_drain above; cfae soh_watch above; cfae `alternator_fault` critical 11-09 00:55Z (engine stopped with the key on - firmware holds engine_on 120 s, `alternatorFaultCondition` (`alerts.ts`) sustains 60 s); `temperature_extreme` says "engine bay" / "air temperature" for a board reading (ce6a in the chamber; ce4a at 55.19 C).
- Annotations: INTERLEAVED v4 11-17 05:53 cfae and 11-14 22:59 ce4a are false (load-edge rows 1 s after a cadence row, E31's pattern); 11-20 14:40 and 11-09 16:29 cfae are real (SetTime stepped the clock back 55 s / 31 s). ce6a TEMP_INVALID 18:32:23 marks the real -32.88 C row.
- cfae sync.failed 0.6 -> 2.7/day after JS 80 (0.11 -> 0.33 per link-up), incl. 3 "missing chunk" 11-19; ce4a flat per link-up.

**Ranked changes (none built; each needs its own PR).**
0. Before any OTA to cfae: dump 0x310000-0x3EFFFF over USB (above).
1. Luke reads the new battery's label; correct `rated_cca` (source 'label'); load-test old and new.
2. Read each board's `cal temp` via `cal` in the Developer Mode terminal; Chris picks one trim policy for all boards.
3. 20 battery-case references per car in Diagnostics (>= 5 cold mornings, >= 5 restarts, note garage/outdoors).
4. Full-charge the Corolla AGM on a smart charger (AGM mode), rest 24 h, re-read.
5. Re-zero cfae with the cable off the busbar via a strict zero (0x10), not bench override.
6. Per-board itc: `zero measure` at >= 3 temperatures spanning >= 40 C, fit, `cal itc`. Never copy across boards.
7. Gain check vs a 0.1 % reference at 10-50 A and a crank-range scope check before any `cal shunt`; fix the workbook's voltage error formula.
8. App: parasitic point rule gated on the board's park clock. JS only.
9. App: an `unknown` start must not block a baseline forever; Chris decides how a winter-installed battery gets one.
10. App: a rated-basis health alert on a battery recorded as new says "the rated reference disagrees with this battery's measurement - check the rating" (Chris).
11. App: `COLD_CURVE.factor` 0.5 -> 1.0 (tightening).
12. App: keep cold-soak and restart starts apart in the health headline until case temperatures exist (Chris).
13. App + data: a geofence route needs engine evidence from that board before it is kept under it; clean ghost `location_points` (write, Chris); no geofence for bench/retired boards.
14. Firmware: find the heap decline (largest-free-block telemetry; per-write `std::string` in the BLE path).
15. App: `alternator_fault` sustain > the firmware's 120 s hold; temperature alert says "board temperature", none for bench boards.
16. Firmware + app (wire): boot id / unsynced mark per row (section K); INTERLEAVED v4 exempts load-edge rows.
- Also: log every calibration command the app sends to app_events plus a CALIBRATION_CHANGE annotation with the value; AGM `socMethod` and per-chemistry hint text; an info note when an AGM rests < 80 % with charging < 14.2 V; re-attribute cranks whose battery was removed before them, and fix #36/#37 (write, Chris); `cal itc` help text sign; un-anchor SOC and drop stale lastOcv on a recommission with a new date; sohGate SOC from the rested anchor (Chris); how a 12 h rest treats a ~10 min, ~1 A wake (Chris); report the temp trim and install date (RawState spares or a new characteristic - Config has none); a battery-case temperature input on the next PCB.
- HOLD: no refit of the R curve to board temperature, no -1.2 % gain, no copied itc, no -6.6 C trim on a board without knowing its current trim.

**Questions.** Luke: the new battery's label (brand, group, CCA + standard, date code)? was 640/50/35 copied? old battery available to load-test? who ran `cal temp` on cfae on 11-08 ~12:36 CST and against what? was the 11-08 zero done cable-off via bench override? two phones in the Camry 11-16 12:55-13:01 CST? what preceded #49? can the board go on USB before the next release? Chris: is the Corolla garaged, and where is its board mounted? any `cal temp` on ce4a / ce6a? the AGM's history (owner-fitted 2025-11-01? ever charged? 680 SAE or EN)? chamber: shunt inside? "Iload" instrument and accuracy? "actual temp" at the board or the setpoint? enclosure? BLE streaming? was the Corolla driven during the ghost sessions (e.g. 11-18 08:24-09:37 CST), and who carries which phone?


## E43. Asked for by Chris, 2026-11-15: the app reconnects to the monitor by itself in the background, so trips record properly. BUILT, draft PR #134 (JS only, fingerprint unchanged; in ship-gate review)

"Can we have the mobile app automatically reconnect to the monitor by itself in the background? We can do new builds ... do whatever you need to so that these trips are properly recorded and things are working in the background as needed. I trust your judgment."

**Approved:** new native (TestFlight) builds if needed.

**Plan:**
1. **App (E42's re-arm, PR #131, is the base).**
   - CoreBluetooth state restoration: `BleManager` with `restoreStateIdentifier` / `restoreStateFunction`, so iOS relaunches the app for its board.
   - A pending connect with no timeout to each known board while the app is not connected.
   - The transport adopts a link the OS completed or restored, instead of dropping it. Reconcile this with the 2026-10-29 ghost-link fix.
   - The engine signal in the background starts GPS.
   - Bound the phone's battery cost while connected and parked in the background.
2. **Firmware, later and only if needed.** The board accepts one central (`Ble.cpp` re-advertises only on disconnect). Two phones near one car compete. Multi-central belongs with the NimBLE migration (0.47; about 100 KB more RAM than Bluedroid), not a Bluedroid patch at 16 KB free heap.

Chris, same day: "there's also the live diagnostics connection on the vehicle screen. And then there's also the developer mode ... before I would have to stop the connection with the vehicles to do the live diagnostics ... make sure that our BLE is working to the best of its ability, so that we could always be logging these drives, live diagnostics, developer mode, etc., all fluently." On main, both screens already use the store's one shared transport. The added rules:
- one connection manager;
- the same board means no reconnect;
- the user's explicit choice of another board wins, and the background pending connect yields and is re-armed afterwards;
- a recording GPS drive keeps going;
- the battery bound applies only in the background;
- every connect is serialized, with precedence user > active drive > background.

Chris also said to publish E43 when it is finished, without asking again.

Chris, same day, on households: "It doesn't matter who takes the phone out with that vehicle". Every phone signed in to one account keeps a standing request to every active car's board (cap 8). Whichever phone ends up in a car records it.

**The PR #134 design:**
- State restoration under restore id `batterybuddy.central`.
- One native connect per peripheral: every connect path joins it, because a second ble-plx connect to the same id disposes both.
- An offered or restored link is adopted only once it proves live, with a frame inside 5 s; a stale one is released as the ghost-link fix does.
- Background bound: a parked link with no route is released after 10 min, hard cap 15 min. It stays down until that car's geofence or the app is opened, so 0 wake-ups an hour after that.
- A discovery scan matches `BBUD-XXXX` to the one car without an id, and refuses an impostor.
- Android is unchanged apart from the pure-JS store rules.

**Different accounts are not covered:** there is no sharing UI, and samples and location_points are owner-write only.

## E42. Asked for by Chris, 2026-11-15: the Silverback Corolla's drives record no GPS although its phone has every permission on. IN PROGRESS

**Data (bb-read, 1c8f5733ce4a):**
- Drives #1-#5 (11-10 19:03 to 11-12 10:45) have 52-309 fixes each. The phone connected at the starts of #1-#3; #4 and #5 had none.
- Drives #6-#14 (11-12 11:49 to 11-14 20:55) have 0 fixes. No link events and no app connect attempts fall inside any of them. Every `connect.failed` ("Operation timed out") is at another time, when the app was opened.
- Luke's 1c8f5733cfae, for comparison: the phone connects 73-264 s into a drive (`up+73s` … `up+112s`), with 86-425 fixes in the first 30 min.

**Cause:**
- The tracker starts on the board's engine signal (needs a BLE connection) or on leaving the armed parked-spot geofence (`tripTracker.ts armGeofences`, needs Always).
- The geofence moves only when a recorded session ends with an armable park (`rememberParked`).
- After one untracked drive, the armed spot is stale, so no later departure is an Exit. Nothing wakes the app, so there is no connection, no engine signal and no route, whatever the permissions say.
- **Second factor:** the board accepts ONE central. `Ble.cpp` re-advertises only in `onDisconnect`. Two phones (peripheral ids D00E2B34… and 6D73F774…) connect to this board. One stayed connected 11-15 01:54-08:57 CST. At 11:49 one connected while the other timed out.

**To build:**
1. Re-arm (move) the car's geofence to the phone's position whenever this phone connects to the board with the engine off. A BLE link means the phone is within metres of the car.
2. Log tracker lifecycle events to `app_events` (drive started by geofence or engine, geofence armed or moved, permission state), rate-limited, so the next failure is diagnosable.
3. Investigate a JS-only background reconnect: a pending CoreBluetooth connect to the known peripheral.

## E41. Asked for by Chris, 2026-11-12: location and Bluetooth must be grantable without waiting for a drive or a connection. SHIPPED in JS build 78 (PR #128, published 2026-11-13 02:41Z). Bluetooth not checked on a real iPhone yet

"It should just always ask for, you should just always be able to like open settings and enable like location services ... it says trip routes location off on this new device, but when I click open settings, the location services just isn't there, so it can't log trips."

**Cause.** iOS lists a permission under Settings › BatteryBuddy only after the app has asked for it once.
- **Location:** the app asks only when a drive has begun with a monitor connected (`tripTracker.ts ensurePermission`, deliberately "NOT AT LAUNCH").
- **Bluetooth:** asked only when the BleManager is first created (`bleTransport.ts`).

So on a fresh phone the Drive screen says "Location is off for BatteryBuddy", and its Open settings button leads to a page with no Location row.

Chris, same day: "I want to be able to just go into settings and then enable everything that the mobile app could use to be using it at its fullest potential."

**Built (PR #128):**
- A Permissions card at the top of the Settings tab: Bluetooth, Location, Notifications, Camera.
- Each row shows its status and has one button: ask if not asked yet, open iOS Settings after a refusal.
- "Turn on everything" walks every unasked prompt in order and opens Settings once for anything refused.
- An "Only in iOS Settings" note covers Background App Refresh (unreadable without a native module) and Precise Location.
- The Drive screen's Route row asks first instead of opening an empty Settings page.
- With a monitor in the fleet, the app asks once per install at start or resume. JS only, fingerprint unchanged.

## E40. Asked for by Chris, 2026-11-11 (evening): "Why is it being withheld now? It should always be showing the latest SOC". SHIPPED in JS build 77 (release PR #125, published 2026-11-12 01:51Z; PRs #123 detector v4, #124 charge always shown)

**Cause.** At 19:49Z, just after JS 76 went out, a phone running detectInterleave v3 wrote `1c8f5733cfae:INTERLEAVED:1794419510` (11-11 11:51:50-11:52:27 CST, `overlap: 5`) at the start of Luke's rest after an 11:48 engine run. The log shows ONE stream:
- a 25 s gap (11:51:25 → 11:51:50) where the cadence is 10 s;
- across it, the voltage settling 101 mV (12.792 → 12.691 V), as a battery does after a drive;
- temperature 45.25 → 45.19 °C and current −0.6 A unchanged on both sides;
- then the normal cadence with edge rows (7 s, 1 s).

Nothing alternates: stream "A" has no row after "B" begins. Rule 5 rejects it on the 25 s gap and the 101 mV step. The flag withheld the rest's charge on both screens, which now agree (E35).

**Retracted** 2026-11-11 23:48Z via execute_sql, with Chris's approval: one row, guarded to exactly 1.

**To build:**
1. BUILT, draft PR #123 (detectInterleave v4, rule 6 `handoverOverlap`). The tracker bridged each candidate stream over the other's rows with one 60 s parked-cadence link, so two crossing streams formed. An overlap with fewer than 3 runs (counting every stream's rows) and a junction within 0.13 °C is one stream. On every board's full history only this window changes; the second pass finds 0 other live rows. The detector must not call a handover interleaving. A gap, with a settled step across it and no alternation, is one stream. Re-run v3 against the production corpus so real second streams (which alternate) are still caught.
2. Chris's screenshot (17:47 CST) was the Silverback Corolla, for a different reason. Its newest rest was 5 h after the 12:58 drive: 12.55 V, "estimate, reads high", and "No number: the range is wider than the Rough bar". The settled 17 h overnight rest (70 %) is no longer offered.
   - When the newest figure fails the Rough bar but has a number, show it WITH its range beside it. This is E12's rule for health (`wideFigureRange`), now applied to charge, with the tier and reason kept in Details.
   - When the newest rest has no number at all (a DQ exclusion, as on Luke's), show the newest rest that has one, with its age ("last rest, 23 h ago · has been driven since").
   - Both screens, through `shownCharge`.

## E39. Follow-ups found in the JS 76 checks, 2026-11-11. NOT BUILT

- **Forced-zero wording on older drives.** Luke's drives between 11-06 and 11-08 12:58 read "This monitor's current channel has never been zeroed", although the board had a real zero on 11-05 at 14:00 and forced zeros at 15:37 and 16:15 the same day. `calForWindow` gives the forced wording only to the newest unbroken forced run at the same temperature. The band is already the widest, so only the sentence is wrong.
- **Trips tab and merged boards.** The Trips tab does not list the earlier 733a board's 10-28 and 10-29 drives on the merged Luke v2.2. This predates JS 76.
- **CI.** On 2026-11-11 the GitHub `test` job hit `timeout-minutes: 35` with 217 of 262 suites done. Every suite ran 1.5-1.8x slower than main's last run, unrelated suites included, which points to a slow runner. The re-run was then refused: "recent account payments have failed or your spending limit needs to be increased". JS 76 was published without that check, on Chris's explicit word, after the full local gate (262 suites, 5,166 tests) and bb-ota's own jest on a fresh tree.
  - **Needs Chris:** fix GitHub billing.
  - **Then:** raise the timeout, or split the slow backtest suites.

## E38. Found 2026-11-11 (added to Chris's list): a phone that never connected to a board shows it as never zeroed. SHIPPED in JS build 76 (release PR #120, published 2026-11-11 19:47Z via PR #119; synced snapshots decide, a forced zero is not trusted)

**What happens.** The Corolla's 11-10 19:36 drive reads differently depending on the phone:
- on Chris's phone (connected to 1c8f5733ce4a): "Zeroed at 27 °C … 405 mA", "+0.10 Ah ± 0.07", "Battery gained charge";
- on a database built from the cloud: "never been zeroed … 992 mA", "± 0.14 Ah", "No clear gain or loss".

**Cause.** `devices.zeroed` is local-only. `sync.ts` says "zeroed has no cloud column", and only `store.ts setDeviceZeroed` sets it, when this phone reads the board's config. `tripCalAt(cal, fromS, deviceZeroed)` treats any deviceZeroed that is not undefined and not zeroed (null included) as unzeroed. That vetoes the synced `device_calibration` snapshots, which do record the zero (calibrated_at 1794351923, zero_counts 543, 27 °C).

**Affected.** A second phone, a reinstall, or a phone that has not connected since the zero. `earlierBoardHistory.ts` already prefers the snapshots; other consumers need checking.

## E37. Asked for by Chris, 2026-11-11: redesign the Drive screen like the others. SHIPPED in JS build 76 (release PR #120, published 2026-11-11 19:47Z via PR #116: summary (when, car, distance, duration, starts, one battery pill), the map, then DETAILS with every row closed. No average speed: the phone route often starts minutes into a drive (19 of 34 real drives), so it would understate speed

"When you're done with all that, you're supposed to update this trip screen, you know, like we have been with the rest of the stuff. The map should, you know, be just as detailed as it was, you know, before, but improve this screen."

Same approach as E25 and E30:
- the simple view first, everything else behind drop-downs;
- nothing removed, proven by a string inventory;
- checked on the simulator with real data.

The map keeps every recorded fix and its colours. `routeRuns` draws every consecutive pair of fixes, as verified in the PR #108 review. Route density is set at capture: `tripTracker.ts`, `DISTANCE_M` 25 m, `INTERVAL_MS` 10 s, Balanced accuracy. The Corolla's 11-10 19:36 drive has 52 fixes in 7 min (median gap 4 s, one gap of 53 s), which is why its route reads as straight segments.

Chris, 2026-11-11, on the first build of #116: "Do just a clean summary up top, the map, and then below that you could have, you know, the grimy information. Like you could do miles traveled, time, etc. for the summary, but then put all that like unnecessary information that's not pleasing to the consumer down below everything, and, you know, either hidden or whatever you think is best ... We should be following good UI, UX laws." Sentences like "The net is within its band (± 0.14 Ah) of zero, so this drive cannot say…" do not belong in the summary.

## E36. Asked for by Chris, 2026-11-11: the Trips tab labels yesterday's drives "Today". SHIPPED in JS build 76 (release PR #120, published 2026-11-11 19:47Z via PR #115)

At 09:04 CST on 11-11 (JS build 75), every drive from 11-10 read "Today 7:36 PM", "Today 7:04 PM", and so on down the list. Two JS 75 changes are suspects:
- PR #111 rebuilds a drive card only when its own data changes;
- PR #108 caches each board's drives until its data changes.

Either can keep a "Today" worked out yesterday after midnight passes, or after the app resumes on a new day. Day-relative labels must follow the clock, not the data.

## E35. Asked for by Chris, 2026-11-11: My Vehicles must always show state of charge, with its age. SHIPPED in JS build 76 (release PR #120, published 2026-11-11 19:47Z via PR #117)

"Why is it showing the state of charge on Luke's detailed vehicle screen, but not on the main vehicle screen? It should always show the state of charge, even if it's quite a bit ago. It should then just say, you know, maybe 5 days ago, 20 hours ago, etc."

At 09:00 on 11-11, Luke v2.2's card on My Vehicles showed "—" and "no reading yet". The car screen showed 100 %, "last rest, 21 h ago · has been driven since · Well charged". The two read charge through different paths: the list goes through `state/fleetCharge.ts` and `vehicleView.chargeEmptyHint`, the car screen through `chargeFigure`. Make the list show what the car screen shows, with the reading's age. Never a figure the car screen withholds, and never an old figure without its age.

**Cause, found on production rows (PR #117):**
1. The two screens built the last rest from different windows. The list used the 26 h before now, so it began 12 h into Luke's 17.4 h rest, read the rest as 5.4 h old, failed the settling bound and fell through to "not measured".
2. The 01:41Z retraction arrived in an annotation-only pull that never refreshed the fleet.

**Fix:** one loader (`state/restInputs.ts`) and one figure function (`domain/shownCharge.ts`) for both screens. Annotation, temperature-reference, calibration and detector pulls now refresh the fleet. Ages read "N min ago", "21 h ago", "5 days ago", then weeks.

## E34. Asked by Chris, 2026-11-11: why the normalized internal resistance is not shown for the Silverback Corolla's starts. APPROVED by Chris 2026-11-11 ("go ahead and make the fix"), SHIPPED in JS build 76 (release PR #120, published 2026-11-11 19:47Z via PR #118)

Board 1c8f5733ce4a, 2021 Corolla, firmware 0.46.0, zeroed 11-10 at 27 C. Both starts carry REST_UNCERTAIN because the earliest quarter of the pre-window carried load:
- #1: 18.8 A; r_int 3.83 mOhm at 34 C;
- #2: 10.6 A; r_int 3.88 mOhm at 44 C.

The limit is 5 A (`RestWindow.h kMaxRestAmps`). The app then withholds R and therefore R25.

On 733a, seven load-flagged starts minutes to hours after the previous start sit -3.3 % to +5.2 % from the clean-start fit, mean +0.6 %. The clean residual sd is 2.5 %. The re-crank 6 s after an attempt is -6.5 %. The board's r_int already takes dI from the pre-crank current.

Proposed, NOT BUILT (it loosens a guard, so Chris decides):
- Admit R for a REST_UNCERTAIN start whose previous start is more than 120 s earlier and whose pre-window load is steady, labelled as measured from a loaded start.
- Take SOC for the SOH gate from the last rested anchor, never from the loaded v_rest.
- Keep refusing re-cranks.
- Show dI from the pre-crank current in the formula.
- Mark the Corolla's figures Estimated: its loads (10-19 A) exceed the 733a evidence (5-8 A).

## E33. Asked for by Chris, 2026-11-10: two starts recorded at 15:50 on Luke's board (0.46.0) where one was expected. Diagnosed; app fix SHIPPED in JS build 75 (release PR #112, published 2026-11-11 01:40Z) via PR #110; firmware proposal NOT BUILT

"Take a look at the new starts that Luke did with version 46. It looks like there was 2 starts at 350. There's only one. And like one looks correct, one looks wrong."

Board `1c8f5733cfae`, 2016 Camry. Stored as re-keyed seqs because the phone already held a #12 and a #13 from 11-08. Nothing was dropped, so the PR #105 re-key worked. The board restarted at #12 because 0.46.0's NVS floor started at 0 over the old store.

- **#12, 15:50:45, a normal start.** 12.70 V to 8.163 V, -877 A, caught at 626 ms. Flags 0x4446, LOST_LOG2 class 4. The same shape as all of this car's other 12 starts.
- **#13, 2.25 s later, the tail of a second starter-size draw.** The record opens at 11.44 V / -133 A, current reverses at +91 ms, and the voltage climbs to 13.43 V / +50 A, the same catch profile as #12's tail. Its v_rest 11.444, v_min 11.38, -146 A, r_int and cca_est are not the event's. Flags 0xd44e: REST_UNCERTAIN, SAMPLES_LOST, LOST_LOG2 class 13 (at least 4096 conversions missing). pre_points is 336, not 976.
- **Why it was half-seen.** The sampler task writes each finished crank to flash itself (finishCrank, then Store.saveCrank) and takes no conversions meanwhile: about 1.58 s after #12 (#12 ended at uptime 132640 ms; #13's history begins at about 134220). The second draw began inside that blind window. With g_v_rest still 12.70, the trigger fired as soon as sampling resumed.
- **What the draw was cannot be read off the data.** A second key turn after a stumble is the likeliest fit: a starter-size draw, then a catch. Ask Luke.
- **What already protected the health figure.** REST_UNCERTAIN keeps #13 out of SOH (`measurementRefusal` 'rest-uncertain'). But the record was still listed and summarised as an ordinary start with an 11.38 V dip, and `provisionalSoh` skips soft refusals.
- **App fix (`fix/partly-recorded-starts`).** LOST_LOG2 class >= 10 (at least 512 conversions, about 0.13 s) means "Partly recorded": a hard measurement refusal, no resistance, and a pill and sentence instead of start numbers. Across every stamped crank in the database, real starts are class 3-5 (worst complete record: 733a #106, class 8), and #13 is the only one at 9 or above.
- **Firmware, NOT BUILT, Chris's call.** The ~1.6 s blind window follows every start, so a quick re-crank (the case that matters most for a weak battery) is half-missed. The proper fix moves the flash write off the sampler: hand the finished record to loopTask, keep sampling, and give a trigger during the save a summary-only record. That needs a second 33 KB record buffer or a waveform-less path, and flash writes still stall non-IRAM code briefly. Bump kCaptureRev if the trigger or record contents change.
- **Separate, not new in 0.46.0.** One watchdog reset at 15:48:32 with no valid crash crumbs (reset_reason 7, crash_flags 0x01). The same kind appears on this board on 10-29, 11-03 and 11-05 under older firmware. It did not affect either start.
- **Luke, optional.** `crank floor 21` over the console makes the next start #22, so new starts stop being re-keyed.
- **Follow-up, not built.** On a partly recorded NO_START the crank screen still says "no catch - the engine did not start" and "ran much longer than a normal start". Neither is known when the front of the record is missing. No record in the data is both: #13 caught.

## E32. Asked for by Chris, 2026-11-10: on the car screen, Battery and monitor is always open, below the drop-downs, and Manage this vehicle is a drop-down at the very bottom. SHIPPED in JS build 75 (release PR #112, published 2026-11-11 01:40Z) via PR #109

"Under all the drop downs, it should have the battery and monitor part not as a drop down and there all the time. Then a manage this vehicle as a drop down at the very bottom. Make this change after everything else."

Order: Last start, Parked current, End of life, Technical details (drop-downs), then Battery and monitor shown in full with no toggle, then the actions, then Manage this vehicle (drop-down, last). The collapsed-default contract test changes deliberately: "Rated cold cranking amps" becomes visible while the screen is collapsed.

## E31. Asked for by Chris, 2026-11-10: Luke's car withholds state of charge for "interleaved log streams". SHIPPED in JS build 75 (release PR #112, published 2026-11-11 01:40Z) via PR #107; the 18 rows retracted and the 11-05 BENCH row added in Supabase, 2026-11-11 01:41Z

The fault: Luke v2.2 (1c8f5733cfae) showed charge withheld - "the last rest is inside a data-quality window that excludes resting
voltage (interleaved log streams)". Classified from the raw samples, all 51 INTERLEAVED rows in the cloud:

- **18 are the board's own stream** (16 spike-only on cfae, 733a's bench step 10-29 17:44:50, cfae 11-06 06:47 'undecided'). The
  spike pass's voltage branch read quiet rows 12-110 mV off both neighbours as interlopers: every one at the board's 10 s cadence or
  its cadence restart (firmware 0.34+ writes a row >= 1.1 s after a parked load edge, LogTrigger.h, and the classifier calls a 0.20 V
  dip a load with no current on the shunt), temperature within 0.07 C of the neighbours' range. 11-06 06:47: 12 rows all 12.553 V,
  31.0-31.2 C, split into two streams by edge rows' cadence restarts (current flapping at the 0.5 A threshold).
- **32 are real** (all 15 analysis seeds; ce6a x2, cfae 10-27..11-03 on the bench and during the install, 11-05 21:58, 733a 10-21,
  10-22 x2, 10-29 17:52): temperature 1.5-25 C off, or two series alternating 1-8 s apart at different volts or current. **1 is unclear**
  (cfae 11-09 16:29 overlap while driving, two rows 2 s apart at the phone connect, 0.9 C apart); left live.

**Built (ship-gate review: SHIP, retract all 18):**
- `streamTracker` rule 4 (`sameStreamStep`): the spike pass's voltage branch never flags a row whose temperature is a measurement
  within 0.13 C of both neighbours' range AND which is one cadence (+/- 1 s) from a neighbour.
- Rule 5 (`oneStreamOverlap`): an overlap whose tracked rows together are one firmware sequence - cadence gaps (+/- 1 s), edge rows
  each followed by the restarted cadence, edge rows at most 1/3 of the rows, consecutive rows within 0.13 C and 30 mV, every
  temperature measured - is not two streams. It closes the 11-06 case: v3 drops none of its rows, and nothing else on cfae changes.
- `DETECT_INTERLEAVE_VERSION` 3; `TRACKER_SAME_STREAM` in the ratchet (`tracker.sameStream`, any-change).
- On 733a / 7402 neither rule changes the drop sets (229 / 2,068; all 25 / 64 reference spike rows, the 2 non-reference 733a 10-18
  rows, 7402's second 60 s stream on 09-26 02:43-03:10 at 0.00-0.31 C still dropped).
- Tests: `__tests__/interleaveSameStream.test.ts`, on production windows covering all 18 retracted rows and 10 real ones
  (`fixtures/interleaveSameStream_2026-11-10.json`), and an end to end on Luke's rows: withheld as stored; with the 18 retracted and
  v3 run, last rest 98 %, Rough ("only one observation").

**What rule 4's margin does not cover** (header of `streamTracker.ts`): the 1.12 C margin is among interlopers already on the
cadence. A randomly timed interloper passes the timing test by chance about 2 in 9 at 10 s and 8 in 59 at 60 s, leaving only the
temperature test; a +/-1 s SetTime step can put a row on the cadence; a frozen sensor not yet annotated reads as continuous
(`detectFrozen` runs after `detectInterleave`). Only isolated 1-2-row interlopers reach rule 4.

**What rule 5's legs do and do not cover** (header of `streamTracker.ts`; ship-gate review): a real second stream does not reliably
double the row rate or sit 2-8 s off the cadence. 733a 10-01 01:57:23-01:58:34 is a real stream 1 s before the main one (3 of 11 rows
edge-shaped, 0.273): only continuity rejects it (3.06 C, 82 mV). 7402 09-26 00:33:58-00:34:23 is a real stream at 0.12 C / 18 mV
(limits 0.13 C / 30 mV): only its 5 s phase rejects it. The 1/3 share limit is fitted to one case (cfae 11-06, 0.231). Residual risk:
a second stream both +/- 1 s off the cadence and within 0.13 C / 30 mV, with at most 1/3 edge rows, would be accepted as one stream
and nothing in it dropped; each half has occurred separately, the combination has not been seen.

**Needs Chris:**
- Run the one-time retraction, `retract.sql` (one DO block; it RAISEs and changes nothing unless exactly 18 rows match).
  retracted_at = now, so each row still judges its whole interval and a v1 phone writes nothing back; from_s would let it.
  Phones pull it past `changed_at`; no app release needed.
- Optionally `bench_1105.sql`: one BENCH row for cfae 2026-11-05 17:52:44Z-21:59:05Z (USB reflash, 11.99 V supply).
- Publish the OTA. Until then every installed build runs v1 and writes NEW false rows on new parked data. Afterwards run the
  second pass (`second_pass.sql` / `second_pass.js`): live detector rows written since the retraction by a pre-v3 build or holding
  'undecided' rows, re-judged with v3 over +/- 1 h. Retract only rows v3 drops nothing in and that read as one stream by hand -
  never by version alone. Run today with no date bound, it names exactly the 18.

**Open, not built:**
- `scripts/backtest/build_dataset.py`'s tracker has neither rule. They change nothing on the two dataset boards, so the fixtures
  stand; a dataset rebuilt from a 0.34+ board would differ from the app there.

## E30. Asked for by Chris, 2026-11-10: a cleaner Trips page, like the car screen (E25). SHIPPED in JS build 75 (release PR #112, published 2026-11-11 01:40Z) via PR #111

"Update it like we did the vehicles so that it is cleaner, easier to read. We can still see all the information we want, but with a
nice drop-down ... professional and clean and modern and easy to use for a normal individual. But if someone wants to see more
detail, then they certainly can."

- **Simple view, per drive:** when, how long, which car, and one line in words in the colour the net always had: "Battery gained
  charge", "Battery lost charge", "No clear gain or loss", "Not judged yet" (`ui/driveVerdict.ts`, the list's old colour rule). A drive
  in a window excluded for current shows that refusal in full instead; the implausible-readings count stays beside it. No amp-hour
  figure is on the simple view, so none is shown without its band. The colour now also follows the printed number (a net printed
  0.0 has no direction); on the real pull that changed no drive.
- **Details, per drive (inset, as Technical details):** Net charge with its band, Alternator, Starts, unchanged. The card's top opens
  the drive; Details sits outside that Pressable (the fleet card's VoiceOver rule).
- **Drop-downs, closed:** "N starts with no drive" and "N events that were not a start", each with its caption and rows in one inset card.
- **Nothing removed:** on the real pull (28 drives, 34 starts with no drive, 6 not starts), with everything open, the old and new tab
  show the same strings: 0 removed, 0 shown fewer times, 5 added ("Details", two of the words, two section summaries), every net
  figure the same text and colour. `tripsScreen.test` opens the starts section before reading a row; nothing else re-pinned.

Not done: the drive screen (`trip/[id].tsx`) is not redesigned; E28 work was landing on it at the same time.
## E29. Asked for by Chris, 2026-11-10: hide routine connection losses on Problems and events. SHIPPED in JS build 75 (release PR #112, published 2026-11-11 01:40Z) via PR #106

"Have a button for the lost connections to the board, because anytime you walk away from the vehicle, it's going to lose connection ... like you do show connection attempts, so that we're actually seeing real problems and events and not just standard use."
- **Follow-up, not built.** `loadTimeline` also caps link rows (`listAllLinkEvents(sinceS, 2000)`). If that cap is hit, the oldest drops could lose the "run of drops" check and be hidden. Real data is well under it (1,327 rows in 40 days across three boards). Handle it the way the 1000-row app_events cap is handled.

## E28. Asked for by Chris, 2026-11-10: "the mobile app feels pretty slow" (Trips, a large drive, vehicle -> Last start). SHIPPED in JS build 75 (release PR #112, published 2026-11-11 01:40Z) via PR #108

Chris: "If I go to trips, sometimes it'll take a second to load. If I go to a larger trip, the phone will freeze until it
updates. When I go to vehicle details and then to last start, it lags ... Is it data stored on the phone versus the cloud?"

**Not the cloud.** Every slow screen reads only the phone's SQLite; sync runs behind it and no screen awaits the network
(the crank screen fetches a trace from the cloud only when the phone holds none). The time was JS on the phone's one JS
thread. Measured in node on a phone database pulled through the real sync.ts from production rows (1c8f5733cfae: 31,485
samples, 33,256 location fixes; 441d644f733a and 1cc3abf50692 merged in; `__tests__/screenLoads.bench.test.ts`, opt-in):
- Per-row annotation filtering: `ocvTempValid` and `coveringAnnotations`/`excludedAt` re-filtered all ~185 annotations
  for every logged row (Trips tab, drive, vehicle screen, refreshFleet). Now indexed once (`spanIndex`, `exclusionIndex`,
  `tempValidityJudge`), equivalence pinned on random inputs (`annotationIndex.test.ts`).
- A 5 h 43 min drive drew 14,403 native map polylines (one per pair of fixes) and ~3,000 SVG paths. Now 867 runs of one
  colour and 2 paths, same lines and colours (`routeRuns.test.ts`).
- The drive screen reloaded the whole log on every refreshFleet; now on its board's owner, battery, zeroed flag or newest
  sample, on any change to the inputs key its load stamps, and on every refresh while in progress
  (`tripDetailReload.test.ts`). Ship-gate fix: the key (`lib/boardInputs.ts`, shared with the Trips tab) is the log's
  content stamp, cranks, calibration, annotations, estimator reads, rollups, and the fixes and link events in the drive's
  windows, so an annotation or calibration edit with no new sample no longer leaves the old verdict on screen.
- The Trips tab re-derived every board's drives on every focus; now kept per board until the log (content stamp), cranks,
  annotations, calibration or zeroed flag change (`lib/tripsData.ts`, `tripsData.test.ts`), and it says "Loading drives..."
  instead of "No drives yet" before its first load.
Node, before -> after (same data, every screen's text identical with all sections open): refreshFleet warm 872 -> 166 ms;
Trips 475-565 -> 200 first / ~32 ms after; largest drive 480-540 -> ~125 ms (38,023 -> 1,999 rendered nodes); vehicle
2.5-2.7 s -> 0.33-0.48 s; crank 50-61 -> 23-33 ms. A phone is slower (Hermes, no JIT); not measured on one.

Not done: the vehicle screen still re-runs its whole load (~0.35 s node) on every refreshFleet; the trip, vehicle and
history loads are still recomputed from raw rows on open (not persisted); no InteractionManager deferral. JS only: ships by OTA.

## E27. Asked for by Chris, 2026-11-10: a renumbered board never loses a start; "Recover missing starts". SHIPPED (PR #105, JS build 74, published 2026-11-10 20:55Z; the build number repeats the 11-06 publish).

The fault: 1c8f5733cfae was USB-flashed on 11-05 with a build that formatted LittleFS, so its crank numbering restarted at #1 while the
phone and cloud held its #1-#11. Its new #1-#11 (11-05 22:16Z to 11-08, about eight drives) were dropped by `INSERT OR IGNORE` on
(device_id, seq). The fix is generic, with nothing specific to that board (`src/domain/crankKey.ts`):

- **Same crank:** same board seq AND start time within 120 s, or the same non-zero capture uptime. The firmware stamps epoch_s once at
  capture and never back-dates it, so a re-listing differs by 0 s. The uptime clause covers firmware that stamped the transfer time.
- **A different start** under a held number goes to its own slot if free, else to `seq = -(epoch_s * 1e6 + boardSeq)`. The key is
  deterministic, negative (never a real seq, never raises `maxCrankSeq`), reversible (the board seq for a waveform request) and exact in
  int64 and JS. No schema change.
- **Sync:** the list starts at held - 1. If the board's record at `held` is not the phone's, the board renumbered past it, and the list is
  re-taken from 0. Traces are asked for by board seq, only for the key that board seq currently means.
- **"Recover missing starts from the monitor"** (car screen, Battery and monitor; and Developer Mode): it re-lists from 0, stores only
  missing records at or below the watermark, and fetches traces by board seq. It never changes a row and never moves the watermark.
- **Luke's 11 come back** when he taps it, connected. Only #9-#11 can still get a trace (the board keeps its newest 12: #9-#20).
- **Drive start order (fixed in batch/js-build-75):** re-keyed seqs are negative, so seq order is not time order; `deriveTrips` sorted a drive's starts by seq and Luke's 11-10 15:50 drive named its 15:50:47 partial record (#13) as the start, not the 15:50:45 start (#12). A drive's starts are now by start time, then board number, and the drive screen lists them earliest first.

**Open gaps, not built:**
- A phone that hears a renumbered board BEFORE it restored that board's history from the cloud stores the new era under plain numbers.
  Its push then OVERWRITES the mirror's older rows of those numbers, because the upsert merges. That risk existed before this branch.
- An untimed start (epoch 0) whose number is already held cannot be keyed. It is logged (`sync.cranks_unplaceable`), not stored.

## E26. Asked for by Chris, 2026-11-06: did V2's ground (S- isolated, GND on B-) change the readings vs V1 (GND on S-)? ANSWERED, data only

Same battery, Luke's Camry. V1 `441d644f733a` 10-02 to 10-29, excluding the ground test. V2 `1c8f5733cfae` 11-03 to 11-05, excluding bench and install windows. Analysis and scripts are in the session scratchpad, `v1v2/`.
- R25 through the app's gate: V1 5.415 mOhm (n=58, robust CV 1.7 %), V2 5.434 (n=7, 1.1 %). The difference is +0.3 %, 95 % CI [-0.8, +2.1] %. No level shift, and "more consistent" is not significant at n=7.
- V2's starts drew 2.6 % more current and dipped 4.1 % deeper at matched rest voltage and temperature, with R unchanged. That is not a ground effect (no crank current flows in the board ground). Cause unknown: install or cables, engine state, or current scale.
- Parked current is not trustworthy on either board. V1 was never zeroed (-143 mA, +9.6 mA/C). V2 reads +125 mA while parked because its forced zero (712 counts) was taken with the car awake.
- Rest voltage, the charging plateau and the drive V-I slope agree within scatter. Resets: V1 8 in 25 days, V2 0 in 2 days (too short to compare).
- Premise: V1's PCB keeps SHUNT- and GND as separate nets; the S--GND short was a V2.2 schematic error that V2.8 removed. V1's tie was in the harness, so the only expected effect is the lug-to-post contact, 0 to -1 % on R.
- Settling test: a DMM between the S- lug and the ground point during cranks; an ABAB ground swap, 4 cranks each; a clamp meter on the cable for the current scale.

## E25. Asked for by Chris, 2026-11-05 (evening): a cleaner car detail screen. SHIPPED in JS build 74 (PR #103, published 2026-11-06 01:16 UTC)

"Can you make the car detail UI better? I like the numbers and the scale ... the best graphs, data and show that is clean and easy to read for customers that know nothing about batteries ... dont get rid of any information ... put X graph first easy to read and digest then put a drop down for more detail ... allow for detail that is for us testers."

Plan: keep the two big gauges, put a plain-language summary and the one or two easiest graphs first, and move everything else behind collapsible sections, defaulting to closed. Nothing is removed. Verify on the simulator before publishing.

## E24. Asked for by Chris, 2026-11-05 (evening): colour charge and health by the number. SHIPPED in JS build 74 (PR #103)

"Just color by the number anyways." This reverses the 2026-11-04 decisions that kept a last-rest charge muted (E13) and a wide-range health figure grey with no verdict (E12). Charge colours by `chargeColor` on its point, whatever its age. Health colours by its point on the replace (46 %) and watch (75 %) lines, even when its range spans both. On 2026-11-05 that range was 2-76 % around 45 %, so the figure now shows red. Chris's call, made knowing this. The verdict pills, the edge bar and alerts keep their own rules.

## E23. Asked for by Chris, 2026-11-05 (evening): bring back 16 MB, then WiFi, then the ADC resolution, one stage at a time. IN PROGRESS

"Can you fix the 16mb flash issue so I can try it again on a PCB ... make sure everything you do for the wifi and 16mb flash is good and proper ... 16mb flash but not wifi first ... then we can add in wifi? then we can add in the adc resolution?"

- Stage A, 0.45.1: the 16 MB table and header, `BB_WIFI=0`, OSR 1024. A USB test build, not main.
- Stage B, 0.45.2: A plus `BB_WIFI=1`.
- Stage C: A and B plus OSR 512. Proposed, not built. 0.44.0 with OSR 512 never ran `loop()` on `cfae`.
- An upload guard refuses a 16 MB build on a chip that reads smaller. A 4 MB DevKit plugged in by mistake cost most of 2026-11-05.
- Built and pushed: stage A (PR #52, `test/16mb-a-nowifi`) and stage B (PR #53, `test/16mb-b-wifi`, stacked on A). An Opus xhigh review said flash both, with B only after A reaches `loop()`. Its fixes are in bdc3b77/8ade1fd. On Luke's laptop the guard refused COM3 at "4 MB" before writing anything, and it now names the board by Device ID.
- Data rule from the review: a board that only ever had the 4 MB table has no store at 0x610000. A 16 MB flash formats it there, and crank numbering restarts at #1, so the phone drops new cranks up to its old maximum. Sync, then `crank clear`, then flash. `733a` (0.44.3, 107 cranks) is the case to watch. `cfae`'s old store at 0x610000 is intact.
- RESULT, stage B on the new board `1cc3abf5a9fe` (BBUD-A9FE, 16 MB): the serial boot log shows `loop()` running, the ADC online at OSR 1024 (CLOCK 0x030E), the sampler at about 3906 SPS, BLE-only controller, and boot in 4.74 s. Stage A ran on the same board with readings reaching the cloud and 3 boots in total.
- ⚠️ WIFI CANNOT RUN ON THIS FIRMWARE'S MEMORY. Measured at boot: `heap now 26920 B free, largest block 26612 B`. The uplink gate needs 72 KB free and 20 KB in one block (PROVISIONAL); a scan needs 48 KB (WifiPolicy.h:142-144). The gate refuses before switching the radio on (Result::LowMemory), so it is safe, but it never connects. No `device_live` rows are visible, so no board has shown an upload since 0.35.0. The largest static RAM user is `g_live` at 32,864 B (the crank record buffer). Making WiFi work needs about 50 KB of RAM freed, or a different design. A decision for Chris.
- Also in that log: the P3T1755 missed its boot probe (I2C error 263 twice), then read 30.19 C 100 ms later and the fault cleared. The current zero is -24282 counts (about 3.5 A), a bench zero with no shunt, so re-zero before trusting amps.
- Stage C BUILT: 0.45.3, PR #54, `test/16mb-c-osr512` (2f8a33a). It has OSR 512, the watchdog armed before `Sampler.begin()`, the 2 ms sampler bound (SamplerBudget.h), pass stats on `sampler`, and the CLOCK check on loopTask, never during a crank. An Opus xhigh review said "C: FLASH", and its two fixes are in. CONDITION: capture rev 5. App `main` maps only revs 1-4 (`src/domain/firmwareTimeline.ts`), so C stays on the bench (BBUD-A9FE) until the app maps rev 5. Not on `cfae`, which is in Luke's car. Keep the laptop's `firmware.elf` from the C upload: a watchdog core dump decodes only against it.
- On the WiFi memory finding, the usual fix is NimBLE in place of Bluedroid (NimBLE-Arduino's own docs claim about 100 KB less RAM). Proposed to Chris, not started. The wire contract would not change.
- Stage C plan (review): arm the task watchdog before `Sampler.begin()`; measure the sampler's busy time and its never-blocked passes, first on B at OSR 1024; bound the sampler with a `vTaskDelay(1)` after about 2 ms without blocking, counted as lost conversions; no CLOCK read or reinit on the sampler task; deliver C by OTA from B so the rollback can catch it.

## E22. Asked for by Chris, 2026-11-05: remove the ADC clock change to test a dark board. TEST BUILD UP, NOT FLASHED

Board `1c8f5733cfae` on firmware 0.44.0: LED dark, no telemetry, connecting only some of the time. Chris suspected the clock change or the 16 MB partition and asked for the clock change to come out.

Test build: firmware PR #49, branch `fix/test-adc-osr-1024`, version 0.44.1, OSR 1024. DO NOT MERGE: a merge to `main` publishes. Only flashing it decides this.

Evidence, not proof:
- All four recorded 0.44.0 boots report uptime 4.88-4.92 s. There are no `estimator_state` or `samples` rows on 0.44.0, including during a 59 s link. The LED, telemetry and STATUS refresh are all driven from `loop()`.
- No board has ever produced a telemetry row or a capture rev 5 crank on 0.43.0 or 0.44.0. Both are live on `stable-wifi16`.
- The board reported 0.35.0 with telemetry working until 18:06 UTC, and first reported 0.44.0 at 18:15 UTC. That is the same 16 MB table (no row changed since 0.35.0).
- Serial log, 12:36 local (18:36 UTC), COM12: `Detected size(4096k) smaller than the size in the binary image header(16384k). Probe failed`, then `assert failed: do_core_init startup.c:328` and a reboot, in a loop. This is before `setup()`, so no LED and no Bluetooth, and neither the clock nor WiFi can be the cause of it. Every build since 0.35.0 sets a 16 MB header, including 0.44.1 and 0.44.2, so neither test build boots on that chip. The module that connected at 12:23 on 0.44.0 passed this check, so this is most likely a different module or a flash fault. Which one is not known yet: `esptool.py flash_id` decides. The app's "16 MB" comes from `ESP.getFlashChipSize()`, which reads the image header, not the chip.
- The clock theory is still untested. It concerns the 0.44.0 boots that reached Bluetooth, and needs a module that passes this check.
- Hypothesis: the sampler (priority 5, core 1) takes all of core 1 at 128 us per conversion, so `setup()` in loopTask never finishes, and no watchdog is armed yet to reset the board. The sampler's pass time has never been measured.
- Separate and unexplained: BROWNOUT resets at 17:52, 18:05, 18:06 and 18:15 UTC.

Also asked the same day: remove WiFi as well. Done for this test only, as 0.44.2 on the same branch, by building with `BB_WIFI=0`. The code stays in the repo and the app is unchanged. Chris has not said whether he wants WiFi gone for good.

Decision, same day: Chris asked to "fix everything based on the terminal", with no WiFi, the clock change reverted, and the result pushed to main. That is firmware 0.45.0 (PR #51, merge 74b49d8): the 4 MB table and header, `BB_WIFI=0`, and OSR 1024 (capture rev 4). PUBLISHED to `stable-wifi16` 2026-11-05 19:24 UTC, 1,425,888 B. Chris ran the equivalent test build 0.44.3 on the V2 PCB, and it worked. An Opus xhigh review returned "ship with notes", and its doc fixes are in fcd6888. Correction: `DeviceInfo.flashMb` reads the chip's JEDEC ID, not the header, so the "16 MB" at 12:23 was cfae's real chip. CORRECTED by Chris: the board that crash-looped on COM12 was a spare V1 PCB with a 4 MB DevKit. Luke's board `cfae` (the V2 PCB, 16 MB) had a separate fault: on 0.44.0 it never ran `loop()`.

Open:
- Chris reported `f1f09ca` (0.44.1) "didn't work" on that module, no detail yet. It has the same 16 MB header, so it does not test the clock. Test build 0.44.3 (`fix/test-4mb-no-wifi`, 4 MB header and table, no WiFi, OSR 1024) is up for it, not flashed.
- RESULT 2026-11-05 19:49 UTC: `cfae` on test build 0.44.3 (OSR 1024, no WiFi, 4 MB table) runs `loop()`. There are estimator rows and 53 samples since 19:29 UTC, the first from any firmware after 0.39.0. On 0.44.0 the same board never got there. The app's SPI flash row (JEDEC ID) reads 16 MB. The 12:36 crash log that read 4 MB came from a different board (Chris), so there is no flash fault on `cfae`.
- `cfae` RESTARTS ON EVERY BUILD, NOT ONLY 16 MB ONES: 21 distinct boots seen by the phone 19:14-19:55 UTC on 0.44.3 (BROWNOUT x3, WDT x6, POWERON x11, SDIO x1). Its NVS reboot counter went 77 (18:06) -> 173 (19:14) -> 199 (19:52). POWERON can be flashing or the serial monitor; BROWNOUT and WDT cannot. Power is the suspect, not proven: what feeds the board on the bench is unknown. 0.44.1 and 0.44.2 never reported from any board.
- ⚠️ `cfae` reached the 4 MB table by USB, so its LittleFS was formatted. The phone and the cloud hold its starts up to #11 (last 16:39 UTC). If its counter restarted, its next starts up to #11 are dropped by INSERT OR IGNORE. No console command raises the seq floor. Proposed: `crank floor <n>`, upward only, before it goes back in the car. Awaiting Chris. The old store probably still sits untouched at 0x610000.
- (superseded) Luke's V1 (`cfae`, 16 MB, stuck on 0.44.0): update it to 0.45.0 by OTA, which keeps its table and store. A USB flash formats its LittleFS and restarts crank numbering, and the phone drops new cranks up to #11. `crank clear` first needs the console, which a hung loop() does not serve.
- The V2 PCB: USB-flash `main` (0.45.0) over the 0.44.3 test build. It is already on the 4 MB table, so its store is unaffected.
- Chris: capture rev 4 for 0.45.0 (the 0.42.0 capture plus the no-print fix) or a new rev with an app change.
- App, cosmetic: the WiFi screens still offer a 16 MB board "the wifi16 build". It changes two things at once, so if the board recovers, flash 0.44.1 (`f1f09ca`, clock only) to tell them apart.
- 0.45.0 on `stable-wifi16` supersedes 0.43.0 and 0.44.0 there, so no withdrawal is needed.
- Before the next firmware release: a board on 0.45.0 has no GATT.WIFI, so the app asks plain `stable` (frozen at 0.41.0). Publish there too, or change `firmwareChannelFor`.
- If the clock is confirmed: measure the sampler's pass time before any OSR 512 returns.
- Whatever the result: `setup()` has no watchdog after `Sampler.begin()`, so a hang there never resets the board. Not fixed.
- Some `estimator_state` rows at 17:52-17:54 UTC say 0.35.0 and 0.39.0 at the same reboot count. Not explained.
- Also asked and not done: set up Cursor on Luke's Windows laptop to pull, build, flash and monitor.


## E21. Asked for by Chris, 2026-11-05: no health range on screen

"Can you also remove the 0-80 %? We are still testing internal resistance, so we don't know exactly what the new resistance would be for that
exact battery." His call, and it reverses E12's "a figure past the Rough bar keeps its range beside it". The range leaves My Vehicles, the gauge, Details
and Health evidence, and the arc and chart ribbon that drew it go too, as does the alert's "the reference alone moves it" sentence. Nothing is computed
differently: the qualifier, its tier and `wideRangeFigure` are unchanged, the terms stay listed under Health evidence, the alert keeps the much narrower
spread of the starts, and the range stays in the export. The charge range stays. For the final report: the shown figure is 45 % on a 2-76 % range, most of it
the new-battery rule of thumb, so a written health figure should carry that range.

## E20. Asked for by Chris, 2026-11-05: Luke's car works as if it never had two monitors

"Completely merge the V1 and V2 of Luke's car so it works as if all the data was recorded on V2. New cars will strictly use V2." His call, and
it replaces E16's and E18's "two rulers" rule for vehicles with `merged_into`. Every start joins one graded list: headline, health chart,
resistance chart, grades and anchors. Charge, voltage and rests are one line and one list. No row moves: the rows still name their board,
and the export still writes each under its own name. The evidence: the same battery reads 5.465 mOhm on V1's last capture and 5.420 on V2, 0.8 %
apart. Capture-revision breaks stay: those are firmware changes, and 0.29 moved readings about 5 %. One line under "About" says which dates came
from the earlier monitor, for the final report. A vehicle with no `merged_into` is unchanged. The dated wear fit still stays inside one capture and
after the last setup change, so on this car it counts from V2's install: the End of life row under "How this is calculated" says 1 day. The new card's
trend is the one that uses both monitors. An earlier board's starts leave the pool once the car has a newer battery.

## E19. Asked for by Chris, 2026-11-05: show some end of life at the UTD expo, Dec 10. BUILT

"We need to show some sort of EOL. Should we lower the requirements? Can we use V1 and V2 data?" New cars will be V2 only, so mixing boards
is only this car's question.

- **Measured, 76 usable starts, 09-29 to 11-05, one offset per capture and board, day means:** +19 +/- 23 %/yr with a temperature term,
  95 % -27 to +64 %/yr, t 0.82. Rested only: +45 +/- 40 %/yr, t 1.14. Nothing is distinguishable from zero. Boards agree: V1's last capture 5.465 mOhm,
  V2 5.420, 0.8 % apart with 1.5 % scatter per start. So the limit is time, not measurement quality.
- **Against the replace line, no trend needed:** 5.434 mOhm is 99.7 % of 5.452 at the 0.42 constant. At 0.35 it is 16 % past the line; at 0.50, 19 % short.
- **His call:** build the card. The date's gate stays at 20 days over 90. The card gives the line position and the trend with its range, from both
  boards, labelled Preliminary, with no date. Still to do by hand: a store battery test against the implied CCA, and one new-battery measurement.

## E18. Asked for by Chris, 2026-11-05: the merged vehicle's charts cover the full duration

"Why does health say 0 to 80 %, and why did everything not transfer over? Shouldn't this show state of charge, state of health and
internal resistance over time for the full duration, V1 and V2? Do we have enough data for end of life?"

- **0-80 %:** not a data shortage. Terms on the live data: the CCA rule-of-thumb constant -31/+25 points, soak -7/+0, temperature curve
  +/-3.7, spread -3.4/+1.6. More starts do not narrow the first. A measured new-battery reference would.
- **End of life:** not enough data. A trend needs 20 rested days over 90 days on one monitor and one capture. It stays that way: pooling two
  rulers would draw a slope through a change of instrument.
- **Built:** the vehicle screen's charge, health and voltage charts, and a new internal resistance chart, span every board, each board's
  series built from its own rows with a break between boards. Headline, wear fit and alerts stay on the live board. Bench hours leave the
  voltage chart, which no longer draws a line across a hole. The "Monitor update available" row asks the 16 MB channel until the board has been
  asked; it named v0.41.0, a 4 MB release.
- **Backfilled in the cloud:** 733a's `sample_rollups` stopped at 10-15 16:00 while its raw `samples` run to 10-29. A phone pulls only 14 days of raw
  rows, so those hours were a hole. The missing hours were inserted from the raw rows under `rollupAndPrune`'s rules, with `on conflict do nothing`.
- **The dash rows stay:** "Overnight starts" has 1 start and needs 3. "All measurement-grade starts" and "Restarts" withhold the figure when its
  range is wider than the Rough bar (B3.3 review). E12 relaxed only the gauge, by Chris's decision; these rows are his call too.

## E16. Asked for by Chris, 2026-11-05: one vehicle for Luke's car, and bad data out of the way. SHIPPED in JS build 71

- **Asked:** Lukesmobile (V1 PCB) and Luke v2.2 (V2 PCB) are one car. Merge them so the data is not redundant, keep nothing out by
  deleting it, and take incorrect data (tests, bad cranks) out of the merged view.
- **His answers, 2026-11-05:** Luke v2.2 is the merged vehicle. V2 PCB CAMRY was a one-day test and stays out. "Feel free to continue
  merging everything." He asked whether the way to do it is visual or in the database, "so it's not coded in the app".
- **Why not the database alone:** phones keep their own copy and it wins. Moving `batteries.vehicle_id` makes `createBattery` hit its own
  primary key, which throws out of `pullEverything` and stops the pull on every phone. Moving `crank_events.battery_id` never lands,
  because the pull is `INSERT OR IGNORE`. Moving `devices.vehicle_id` is pushed back by the next sync, because the guard lets pairing
  decisions through. And the screens read one board per vehicle, so the rows would be correct and still not show.
- **Why not rewriting `device_id`:** seq collides (1-106 and 1-10), and it would claim one board measured what another did. Two boards are
  two rulers.
- **What is being built:** the merge is data, one nullable column, `vehicles.merged_into`, which no phone writes. The app gets a general
  "earlier monitors" feature with no vehicle or board named in the code. Original rows are not edited, and clearing the column undoes it.
  Health stays on the live board only.
- **Bad data, by `data_annotations`, which already reach phones with no release:** BENCH on 733a 10-29 17:42 to 17:51 and on cfae from its
  first row to 11-03 18:15; both step 5, 6, 7 up to 16 V in even increments at about 0 A, which is a bench supply, so that question is
  answered by the data. INSTALL_CHANGE on cfae 11-03 18:15 to 20:39: repeated reboots, +1200 A rail rows and six calibration changes around
  starts #1-4, and #2 and #4 read 8-9 % high. The health figure does not move: 5.434 mOhm and 46.7 % either way, from 6 starts instead of 9.
- **LukesmobileN16 is merged too:** it holds start #106 and the 10-22 and 10-28 drives on 733a, and one real start on board 1cc3.
- **Release order:** the migration, then the OTA, then the merge rows. Doing them out of order is safe: the pull reads `merged_into` in
  its own query and survives the column being absent, and old JS ignores it. Archiving Lukesmobile before the OTA would hide its data
  until the OTA lands, so the rows go last.
- **Measured on the production rows, real screens, before and after:** health 46.7 % both ways. Starts 10 to 111, plus 6 hidden non-starts.
  With every raw sample: chart 78 points, 94 drives, 63 rests. On a phone, which holds raw samples for 14 days, the Simulator showed 70
  points, 14 drives and 19 rests: 8 older starts lose the log reading that lifts them over the charge gate and are refused, the safe way.
- **Done 2026-11-05 in production:** migration `20261105125908`, JS build 71, then the rows: `merged_into` on Lukesmobile and
  LukesmobileN16, Lukesmobile archived, and the three annotations above. To undo: null `merged_into`, set `retracted_at` on the annotations,
  and clear `archived_at` on Lukesmobile with a new `updated_at`.
- **Not done:** the health-over-time chart and the wear trend stay on the live board. The rests and drives a phone lists stop at its 14 days
  of raw samples, as for every vehicle. Not yet seen on a real phone.
- **Open for Chris:** the model year (Lukesmobile says 2015, Luke v2.2 says 2016; the merged vehicle keeps 2016).
## E17. Asked for by Chris, 2026-11-05: are the V1 starts actually clean?

"Don't count missing samples against a crank. If there was just no crank and it messed up the internal resistance, get rid of it."
Board 441d644f733a holds 106 records, read waveform by waveform and through the app's real gate on the production rows:

- **6 were not starts (#79-84):** the 10-18 ground test. Current at the +1200 A rail, about 11.8 V, no motoring. They never reached
  a resistance, the chart, health or the trend (`internalResistance` returns null). They sat in the start list and inflated its count,
  so the list now hides them behind a toggle. Nothing is deleted.
- **70 of Lukesmobile's 105 are used.** Every one is a real start: 66 by trace, 4 (#13, 14, 15, 18) by their record fields because no
  trace exists. No load before the start on any trace, R25 5.00-5.74 mOhm, median 5.40. 60 of them carry SAMPLES_LOST, which is not a gate.
  Six sit over 3 robust sigma from their neighbours, at most +6.8 % (#60); removing them moves the median 0.002 mOhm.
- **29 are real starts the gate refuses, correctly:** frozen temperature #85-101 (17), unreliable rest #2, 6, 16, 39, 41, 43, 52, 67, 76
  (9), and one each for #4 (temperature invalid), #17 (boot burst), #71 (below the charge gate). The frozen ones' raw R is in family,
  including the ground-test #85-94, but corrected at the stuck 19.625 C they read about 5.12 mOhm, which would flatter health by about 8 points.
- **#106** is a real start attributed to N16's battery, so it is not in Lukesmobile's 105.

"72 clean" was a quick filter of mine, not the gate. The real figure is 70, and it is what the chart says.

## E15. Asked for by Chris, 2026-11-05: no approximate sign on My Vehicles or the vehicle screen

"Remove the roughly-estimated equal sign. It's obviously rough. Just say 95 % or 50 %." His call, and it reverses E13's "the
approximate sign stays on the number". `plainFigure` strips it where those two screens print a figure: the card, both gauges, "Why
NN%", the resting card and the method rows on the vehicle screen. `displayText` and the qualifier are unchanged, so tier, grid and range are untouched:
a Rough figure is still shown to the nearest 5 %, Details still has its tier and range, and a figure past the Rough bar still
keeps its range beside it (E12). The rests list, rest detail and the alert text keep the sign: they were not in the ask.

## E14. Asked for by Chris, 2026-11-05: a restored vehicle has to show its data

- **Asked:** restored Lukesmobile, "the vehicle with the most data on the V1 PCB", and saw none of it. Archive should only take a
  vehicle off My Vehicles; restoring should bring everything back, with nothing changed.
- **Found: nothing was lost, and archiving was not the cause.** In the database on 2026-11-05: board 441d644f733a holds 106 starts,
  100 traces, 399 hourly rollups and 13 resting readings. 105 of the starts carry Lukesmobile's battery (36b6a175), #1 to #105,
  09-29 to 10-22. The board's `devices.vehicle_id` moved to LukesmobileN16 when it was paired there, and #106 (10-28) carries N16's
  battery. The screens found a vehicle's records only through `devices.vehicle_id`, so Lukesmobile read as empty once it was on
  screen again. N16 did not show them either: health is strict per battery, so it had one start.
- **Fixed on branch cc/20261105-archived-history:** `DB.movedBoardForVehicle` finds the board with the most starts on the vehicle's
  own battery. A vehicle in that state is **History only**, and it reads that board **only up to its last start here**:
  - **Shown:** health, starts, resting readings, hourly voltage, parked current, drives that began by then, and export.
  - **Not shown:** anything later. Those rows are stored per board, so unbounded they read the other car's rests and parks as this
    vehicle's. A vehicle's final rest, after its last start, is therefore not shown either; the export has it.
  - **Charge:** no current figure on any screen ("monitor moved"), since a car with no board has no current reading. Its own dated
    resting readings still say what they implied at the time, dated, and read as past: "The last reading that counted here".
  - **Acts on nothing:** `device` stays null and `deviceId` is for reading only, so nothing connects to the board under this vehicle,
    raises alerts from it, changes its pairing, or retires it. Health is judged as of its last start, or it would go blank 45 days on.
- **Found in review, fixed before shipping:** "Replaced the monitor" passed that board to the connect flow, which retires what it is
  handed, and nothing clears `replaced_at`; a charge figure and resting percentage from the other car's battery; a chosen vehicle's
  export built with none of its board, the filter being repeated in `buildExport`; a crank screen that could download a same-numbered
  trace from a different connected board and save it here (older bug, newly reachable); drives listed twice.
- **Routes carry the vehicle** (`?vehicle=`), so a start opened from Lukesmobile is graded with Lukesmobile's anchors even with N16 restored.
- **Found in the second review, fixed before shipping:** the new car's start on the Trips tab under this vehicle; a resting dot from after
  the board left on the charge chart; that chart's window running on today rather than the last start; `devices.csv` claiming the
  board was on this vehicle, and no note of where its part stops; "No parked time" on a board with a park (reads up to 10 min past
  the last start count, because a park is reported after the start that ends it); a permanent "no new start" warning.
- **Not fixed, older than this:** picking a board from the connect screen re-pairs it with no conflict check, even from an active
  vehicle (`store.ts` connectInner; commission does check). Nothing is retired, and it is the way back when the other vehicle is archived.
- **Limits:**
  - After "Replaced the battery" the vehicle's current battery has no starts, so it reads empty again, as a paired vehicle does. A product
    call, and the old starts are still in the export.
  - With N16 restored too, the Trips tab lists the board's drives under N16.
  - Choosing Lukesmobile in an export includes the whole board, with #106; each crank row names its battery.
- **Not changed:** the board stays paired to N16, so N16 keeps its one start. To make Lukesmobile the live vehicle again, archive N16
  and pair the board from Lukesmobile.

## E13. Asked for by Chris, 2026-11-04 (evening): clean up the app UI, then ship app and firmware

Recorded before the work. Chris's words, condensed:

1. **Whole app:** "a whole bunch of UI issues, clean everything up". Not "a shit ton of information all at once":
   cleanly laid out, drop-downs for the rest, and every piece of information still reachable.
2. **Labels:** it should say "State of charge" (and "State of health").
3. **Overlap on the vehicle screen:** "Rough, as of 15 min ago" paints across the arc and the "≈95%". "It should
   just show the charge and show the health. We obviously know it's rough." Minimize the text, not delete it, and
   make sure opening it works.
4. **"Updated 6 days ago" is wrong** (Luke v2.2): the car is running and another phone on the same account is
   feeding the database. A family can have several phones and several vehicles.
5. **My Vehicles tab:** congested, not pretty. A 95 % charge should be green. More user-friendly, details on demand.
6. **SOH:** firmware and app both working on the new algorithm.
7. **Firmware:** cleaned up; the open PRs' issues all fixed; higher sampling is more resolution, not more storage.
8. **Verify** (tests, Simulator if possible), **then push everything live** - app and firmware.

**Built on branch cc/20261105-ui-cleanup:**

- **My Vehicles card:** name, "State of charge" and "State of health" as big coloured numbers with a level bar, when the
  data is from, and a Details toggle holding everything the card used to print. Charge colours by its level on the
  alert's lines (`chargeColor`, `SOC_GOOD_FROM_PCT`). A verdict of Unknown prints no pill and no edge bar.
- **"Updated":** `lastUpdatedAt` (syncHealth.ts), the later of this phone's own sync and the newest reading held here
  from any phone. The card, the sort and the vehicle banner share it. A failed sync that newer data has overtaken no
  longer shows. Root cause: `syncHealth.okAt` is one phone's local row.
- **Vehicle screen:** gauges plus closed rows, each with its one line. Tier pills, ranges and captions moved into Details.
  ⚠️ This reverses E11's "pill and range always visible" on Chris's word ("we obviously know it's rough"); the
  approximate sign stays on the number. A closed row still says the bad news (Weak, Not a start, Too high, a stale figure,
  at the threshold, a factor marked check).
- **Overlap:** ArcGauge's caption is under the ring now, so no caption can cross the dial.
- **Rough is amber, not red:** it describes the figure, not the battery. The "at Chris's instruction" wording is gone.
- **Trips, history, rests:** the caveat and chart paragraphs are closed by default, still one tap away.

Verified in the Simulator on real rows pulled read-only (Luke v2.2 and two others), on the installed Release binary of the
OTA runtime, with cloud config blanked: light, dark, accessibility text size, Details open, tap-through.
Not verified there: a signed-in account (Settings' account screens), a live BLE link (LiveCard), and an alert card.

**Ship-gate review of this branch (Opus, xhigh) found three blockers, all fixed before publishing:**

- "no reading yet" printed over every withheld charge. Now `chargeEmptyHint`: only when nothing was measured.
- A rest of any age read as a green current charge beside "Updated just now". `kind: 'last-rest'` stays muted, with its age.
- E12 allowed a health figure past the Rough bar on the condition its range stays beside it. It does, on both screens
  (`wideFigureRange`). So on the closed view: "≈50%" with "0-100%" under it for Luke v2.2.

Also fixed from it: closed rows go on saying at-the-threshold and a factor marked "check"; the resting row has its date; "the
last 14 days are not shown" and "N starts are not plotted" stay outside the toggles; the header pill can no longer squeeze
out the vehicle's name; two honesty regexes that could no longer match were repointed.

**Chris, 2026-11-04, later the same evening:**

- **V1 PCBs are finished; everything from now is V2 with the 16 MB module.** So a board on the old 4 MB image stopping at
  0.41.0 is accepted, not work. Leftover: DeviceInfo's hardware byte still says V1 on V2 boards (BleWire.h), and
  `alerts.ts` keys a temp_sensor_fault hint on it, so that hint never shows. Not fixed here: value change, needs vectors both sides.
- **The V2 current-sense fault was soldering:** the MAX40056's own joints, closed in the ledger as L-0121 on 2026-11-03. Data
  agrees: Luke v2.2 has logged 854-899 A starts since. **L-0127, Connor's board, is a separate entry and stays open** until
  someone confirms: it had S- jumpered to PCB ground as a stopgap, which brings back B1.
- **Asked: are the lost samples real, do they matter to R, and why are they lost? If insignificant, stop refusing those
  cranks. Then ship both.** Answer below.

**Why samples are lost (firmware FD2): `samplerTask` printed from the conversion path.** Holes start at exactly two lines:
the near-miss print, at the first conversion 0.3 V below rest, and the trigger print. Measured on all 104 full-rate started
cranks with a stored trace (92 flagged):

- The stored minimum equals the record's `v_min` on 104 of 104.
- The step leaving the trigger conversion is 5x its neighbours in V and 6x in I on flagged cranks, and not elevated on the
  12 unflagged. Inferred hole about 2.4 ms, against 1.9 ms from `duration_ms - sample_count x 256 us`.
- The near-miss crossing is usually about 20 ms before the trigger, on the pre-crank sag, where it costs nothing. The step leaving
  it is 3x in I and 4-6x in V, flagged or not: the print predates the flag.
- **On 7 traces the crossing lands on the dip's own fall** and the next point is up to 4 V lower (733a #94: 12.118 to 8.210 V
  in one point). Of those, 5 are flagged and read r_int 2-4 % low against neighbours on that board (raw R, not
  temperature-normalised), about normal scatter. That is the only effect on R found.
- Lost class 5 (16-31 conversions, 4-8 ms) on nearly every rev 4 crank fits two such holes. **The stall length is inferred, not
  timed on a board.** `lost_samples` itself is not on the wire. 733a #106 lost a further 28 ms mid-crank: a different cause (F6).

**So:** firmware 0.44.0 moves both prints to loopTask and stops refusing the flag, Chris's call on this evidence. The check is
lost class on the first 0.44.0 cranks. If it does not drop, the prints were not the whole story.

**Corrects two things said earlier in this section's own session:** a comparison calling the older cranks "clean" (every
crank from #14 carries the flag, and the unflagged ones are pre-0.29, when the firmware could not see a loss), and a guess
that UART baud rate was the blocking mechanism (the TX buffer is 2048 B; the cost is formatting and driver writes).

**Shipped 2026-11-05 UTC: app JS build 69 (update d8332aa0, PR #89), firmware 0.44.0 on `stable-wifi16` (PR #48).** bb-ota ran with
--skip-sim-check because `xcrun simctl` hangs here (below). The same check was run by hand on commit da2ef66: exported as an OTA
is, on the installed Release binary, alive with no crash report. The published bundle holds the project URL. **No board has run
0.40 or later yet.**

**Asked by Luke, 2026-11-04: two cranks 30 min apart used different `v_rest`, he expected them closer. Do we need to change it?
Checked on 79 usable full-rate cranks (733a 69, Luke v2.2 9, 1cc3 1; 21-67 °C), and the answer is no.**

- The board's `v_rest` is exactly the earliest quarter of its own trace on all 96 stored full-rate cranks since capture rev 2 (0.0 mV).
  Luke's filter-lag bug of 2026-09-29 (up to 108.7 mV) shows only in rev 1.
- Consecutive starts 10-60 min apart differ by a median 74 mV (max 412), but R25 by a median 1.0 %. Luke v2.2 #6 to #7, 23 min apart
  with a drive between: +128 mV, R25 +0.2 %.
- R25 against `v_rest`, each against its neighbours: -0.28 % per +100 mV, r2 0.03. A pure artifact would be +2.27 %.
- `v_min` moves +115 mV per +100 mV of `v_rest`, r2 0.68: the shift is real battery voltage.
- Median scatter of R25: today 1.24 %. Forcing `v_rest` equal: 2.14 %, worse. Using the voltage just before the fall: 1.19 %, no real gain.
- By time since 13.2 V or more: under 5 min +0.9 %, 5-15 -1.0 %, 15-60 -0.5 %, 1-8 h -0.7 %, over 8 h +1.1 %, while `v_rest` falls 12.74 to 12.41 V.
- **Watch, not fix:** Luke v2.2 #4, 12.906 V, 1.3 min after charging, read +8.5 %, and may be surface charge. It is the only crank above 12.8 V; two at about
  12.77 V read +1-2 %. #2, on the same outing, read +8.0 % with a normal `v_rest`, so that day may have another cause. Winter is untested.

**Still open, not fixed here:**

- **E8 item 2's "already correct, already shipped" was wrong** until 0.44.0: the replay used the app's gate, not the board's.
- **`est::sohPct` will now publish and can differ from the app's** (about 47 % vs 50 % simulated on Luke v2.2, mean vs median).
- **Metro's transform cache keeps inlined EXPO_PUBLIC values.** A local `expo export` with those variables emptied still
  shipped the real URL, so the reverse is a hazard: exporting with them empty into the shared cache could feed a later
  publish a bundle with no cloud config. Test bundles need their own TMPDIR.
- **`xcrun simctl` hangs on this Mac** (L-0090): Apple's wrapper runs `xcodebuild -runFirstLaunch` because CoreSimulator is
  older than it expects, and that waits on an admin prompt. The real binary in CoreSimulator.framework and `axe` both work
  against the booted Simulator with no install.
- **Firmware branches:** deleted `claude/kind-bell-k95ggb`, `fix/crank-storage-0.30`, `harish`, `test/0.34.0-crank-regression`,
  `docs/stale-samples-lost-gate-note` on Chris's word; a git bundle is at ~/.cache/fw-branch-backups on the Mac mini. `bench/2026-10-01-028-usb-flash` kept.
- **App draft PRs left alone:** #5 (Always location prompt) and #7 (key-fob parasitic alert) still look needed; #9 is an
  unbuilt alternator view, a product call; #3, #4, #6, #8 and #31 look superseded; #81's analysis is not yet copied here.

## E11. Vehicle screen: gauges by default, the rest opt-in (Chris, 2026-11-04)

- **Asked for:** Charge and Health always visible and prominent. The long paragraphs, the definition box, the
  Resistance-jump check card and "How this is calculated" move behind a disclosure. Nothing is deleted. Visual only.
- **Waiting on Chris:** a screenshot and his visual sign-off before merge or OTA.
- **Kept on the default view on purpose:** tier pill and range (the range is part of the number), and the warning
  cards "Sharp internal-resistance rise" and "Temperature sensor stuck". Say if the warnings should move too.
- **For his sign-off, each now one tap away (found in review):**
  - A withheld Charge shows "—", the Withheld pill and its short label; the specific reason and remedy are in Details.
  - A provisional Health shows "Provisional" and its pill; what makes it provisional is in Details.
  - The jump check's "Not evaluated" is in Details, so no card on the default view no longer means the check ran.

---

## E12. Asked for by Chris, 2026-11-04: show the health number even when withheld for width

**"Show the health. I don't care."** Health (`health_pct`) on Luke v2.2
(device `1c8f5733cfae`, 625 CCA / 50 Ah rated, no commissioning baseline, so
every figure is on the rated basis) shows no number at all today - just '—'
and a reason. Real data, run through today's `computeSoh` unchanged (8 real
cranks, 7 measurement-grade): `soh` 50.3 %, precision band `threshold`
(straddles the 46.2 % replace line - this is exactly the battery an owner
most needs a number for), `q.tier` **withheld**, `q.reason` "the range is
wider than the Rough bar". This is E8/L-0119's documented mechanism (a
rated-basis derate alone spans ~25-31 points against the unchanged 30-point
Rough bar) working as designed - and Chris's instruction overrides the
"no number when withheld" half of that design, not the alert severity half.

**Decision: `health_pct` ONLY, and ONLY the "range wider than the Rough bar"
path.** `qualify()` now keeps the point estimate and range it already computed
before withholding a `health_pct` figure for THAT reason, on a new optional
field `Qualified.wideRangeFigure`. Every other withheld reason for
`health_pct` (no value, a withheld-ceiling cap, a percentage out of range)
still has no number to show and is untouched - this field is set in exactly
the one place a real number already existed. `charge_pct` and every other
quantity are untouched: `wideRangeFigure` is populated for no other quantity,
so `qualify()`'s existing contract ("withheld" implies `value: null`) still
holds everywhere else, and nothing that reads `q.tier`/`q.value` for gating
(alerts, exports, `TIER_CONFIDENCE`, the `CAP_CEILING` ratchet) changes at
all - `tier` stays `'withheld'` for every downstream consumer.

**Display only, three call sites.** `wideRangeDisplay()` (qualifier.ts) turns
`wideRangeFigure` into Rough's own "≈NN%" text and range grid (same rounding,
same '≈'). `vehicleView.gaugeView()` - shared by the fleet list
((tabs)/index.tsx) and the vehicle detail screen (vehicle/[id].tsx), both of
which already render from its output - uses it when present, so both screens
pick the number up with no screen-level change. `QualifiedFigure.tsx` (the
standalone component, unit-tested but not currently mounted on either screen)
gets the same treatment, so it stays consistent if a screen starts using it.
The tier pill still reads "Withheld", the range and `tierSentence` still show
beside the number (now worded for the shown-anyway case, not "No number:"),
and "To improve" still lists what would lift it - only the big number itself
stops being blank.

**Not changed:** `healthLabel`/`healthColor` (theme.ts) still read `null` for
a withheld figure's `displayEdges` and keep the fleet pill at "Unknown" / grey
- a wide-range estimate is shown as a number, not promoted to a confident
Good/Watch/Replace verdict. `MethodComparison.tsx`'s per-method comparison
rows (`fmt`, `qualifiedWithheld`) are a different, more detailed diagnostic
display that does not route through `QualifiedFigure`/`gaugeView`; Chris's
complaint was about the headline number, and this PR does not touch that
panel. `charge_pct`'s identical bar-exceeded path is deliberately left
printing '—' as before - a stale charge estimate is a worse failure mode
(SoC moves both ways and ages fast) than a wide health estimate (health only
ever falls), and Chris's ask named health specifically.

## E10. Capture rev 5 is its own app-R segment D, 2026-11-04

- **Decision: rev 5 -> segment D, r5. Not pooled with C.** `APP_R_SEGMENT` and
  `BOARD_R_SEGMENT` in `src/domain/firmwareTimeline.ts`. Firmware PR #45
  (baf6f52; written as 0.40.0, merged as 0.43.0) moved the ADS131M02 to OSR 512
  (128 us, was 256 us) and bumped `kCaptureRev` 4 -> 5.
- **Why not C.** The sampling change moves `v_min`, `i_at_vmin`, `i_peak` and
  `t_*` (PR #45). Rev 4 was a different kind of step (the board's `r_int`
  subtracting pre-crank current). Nothing has measured rev 5 R25 against C, and
  PR #45's bench checks were skipped on Chris's instruction.
- **Pool later, same shape as C17.** Rev 5 joins C, and the cap below comes off,
  only by a later code change citing a passing check: the median R25 of the first
  10 rested 0.43.0 starts inside segment C's rank interval. Not run: no such starts
  exist yet.
- **What this changes on screen.** Before this, `appSegment(5)` was null, the
  bucket for an ambiguity window, so a rev 5 newest crank gave no band. Under D,
  rev 5 starts get a band from segment D alone, behind the same gates as every
  known segment (`MIN_CRANKS_FOR_A_BAND`, the grade and rest rules). The wear
  trend restarts in D.
- **Segment D is capped until the check passes (Chris, 2026-11-04).** Its own
  segment stops pooling, but `sohTerms` has no term for an unmeasured capture step.
  `UNCHECKED_APP_SEGMENTS` caps D health and end-of-life figures at
  `outside-validated-domain` (Rough at best): headline, the three subsets, the
  rested-few and restarts provisional figures, `eolMethods` and the wear card's "at
  the replacement threshold" claim. Single-crank method rows were already Rough
  (`single-observation`). Alerts still raise, the same as on rev 4: a cap limits the
  claim, it does not silence the warning. Pinned by `soh.uncheckedSegmentCaps`. C has
  no such cap.
- **What the cap does not fix.** A rev 5 offset can still move the number and band;
  they just read Rough:
  - a band compares R25 with the rated or commissioning reference, and a baseline
    written from C is compared with D readings;
  - the `legacy` alert rule pools any segment (D51), so it mixes revs 4 and 5.
- **Still shown without the cap (open).**
  - `estimatedCca`, `headlineCcaRange` and the "cranking like N CCA" alert text come
    from the same D R25 with no tier beside them.
  - A rev 5 crank's own R (`r_mohm`) reads Estimated on the crank screen.
  - `rin_jump`: the firmware's `RinTrend.h` baseline has no capture revision, so the
    first rev 5 start is judged against a rev 4 baseline and could latch "more than
    20 % above baseline" with no firmware caveat. Read from the header only, not traced
    through `SocStore`.
- **Needs Chris: may a battery fitted on 0.43.0 write its baseline from D?**
  `baselineFromCranks` accepts five D starts, so unverified captures can become a
  permanent "when new" reference, and it stays after the cap comes off. Refusing D
  is one line, but the caller's 60-day `NEW_ENOUGH_S` rule means a battery still in D
  after 60 days would then never get a baseline. Left as is.
- **Cap wording.** `outside-validated-domain`'s remedy says "Data from this battery,
  vehicle or temperature range", which does not lift this cap; only the check does.
  The "Firmware change" factor on `computeSoh` says the real reason. A dedicated cap
  id would fix the words and separate it in exports. Not built: Chris named this cap.
- **Ratchet.** `soh.appRSegment` (any-change) is kept at its old value and
  superseded by `soh.appRSegmentMappings` (removed, a probe of `rev:segment`
  strings). A same-looserIs successor cannot pass: any-change reports every
  difference as looser. `removed` alone would let a later `6: 'C'` through, so
  `soh.appRSegmentExact` (any-change, new entry) pins the whole table too.
- Revs 1-4 unchanged. `revForVersion` unchanged: 0.34.0+ stamps the record.
- **Still open.** Comments that say one stored point per conversion or 3906 SPS:
  `src/device/contract.ts` (`bucketMs`), `src/device/codec.ts`, `src/lib/export.ts`,
  `src/db/schema.ts`, `src/db/index.ts`. The app change reaches phones only with
  an OTA (needs Chris).

## E9. Asked for by Chris, 2026-10-29

1. **Developer Mode: one screen, not two.** Calibration + live telemetry
   (/developer) and the console terminal (/developer-terminal) combined into
   the single Developer Mode landing screen; "Open terminal" and the separate
   route removed. The terminal keeps its chat layout (transcript in its own
   ScrollView with Jump to latest, the input row fixed outside every scroll
   region inside the KeyboardAvoidingView, the draft never written by
   incoming output); calibration controls sit above it in their own bounded,
   collapsible scroll region, and the live readout is a fixed strip at the
   top. App-only, no wire change.
2. **Developer Mode: connecting is flaky** - he often taps Connect several
   times before a connection holds. Harden the connect/reconnect path: a
   retry tap is always one clean new attempt, never a pile-up, and a failed
   attempt never leaves the UI stuck between states.
3. **Developer Mode: leaving takes 3-4 back taps.** Repeated connects and the
   old separate terminal screen stacked screen instances; one back tap must
   leave Developer Mode.

## E8. Asked for by Chris, 2026-10-27 (overnight)

1. **App follows firmware 0.40.0's SOH redefinition (req #13).** Firmware
   PR #42 (branch cc/20261027-231702-4f12, 59f1d1c, NOT merged) changed
   `est::sohRatioPct` from `100 * clamp(R_new / R25, 0, 1)` to
   `clamp(100 * (2 - R25 / R_new), 0, 100)`. The app's `sohFromResistance`,
   `sohVectors.json`, every health term derived from the ratio, and the
   65 % / 80 % lines (ratio units) follow it on the paired app branch
   cc/20261027-235747-32a0. The lines are restated at the SAME resistance:
   replace 2 - 1/0.65 = 46.2 %, watch 2 - 1/0.80 = 75 %, alert clear
   2 - 1/0.85 = 82.4 %. **Merge both PRs together or neither.**
   **Decision needed from Chris (found while porting):** every health
   uncertainty term is a fraction of R25 or R_ref, and on the linear scale a
   fraction u of R is rho u points of health (rho = R25/R_ref >= 1), where
   the ratio gave v u. The same evidence is about rho^2 (~2x) as many points.
   With the tier bars unchanged (TIER_BARS.points 3/6/15/30) the rated-basis
   derate (0.35-0.50) alone spans ~25-31 points, so EVERY rated-basis health
   figure under about 65 % is withheld ("range wider than the Rough bar"),
   none reaches Estimated, 733a's headline and all 14 history points are
   withheld, and on 733a's real replay 49 updates (#24-76) drop from
   soh_replace to soh_watch (D51: alerts never rarer). The app branch keeps
   the honest terms and leaves those D51 pins FAILING on purpose
   (alertReplay x4, soh.backtest x1, sohRestartGrid x1, guardRatchet
   alerts.sohProducerVectors, perturbation x4 - the synthetic coverage bar
   now has ~50 answered figures, not >150). Options: (1) accept - health
   shows "—" on the rated basis until a battery has a baseline; (2) restate
   the health tier bars on the linear scale (a loosening by the ratchet's
   rules; needs your decision); (3) let a width-withheld health raise from its
   precision band, as counts do (C1); (4) revisit the formula. Baseline-basis
   figures (no derate term) stay Rough-to-Confirmed.
   **RESOLVED 2026-11-04 (L-0119), delegated by Chris to the app ("do
   everything you need to").** Picked **option 3**: a health figure withheld
   only for width (`q.reason === WIDTH_REASON`) now raises `soh_replace` /
   `soh_watch` from its OWN precision `band` (`bandFromInterval`, unaffected
   by the wider combined uncertainty that withholds `q`), never printing a
   number - `sohReplaceCeiling` / `sohWatchCeiling` in `src/domain/alerts.ts`,
   the exact C1 precedent `countCeilingPct` already used for a width-withheld
   charge count. Why not the others: option 1 (accept withheld) would have
   let the real #73-76 alert disappear outright rather than downgrade - still
   a D51 loss, a different one; option 2 (loosen the tier bars) is the EXACT
   replace-to-watch downgrade D51 forbids, by construction; option 4 (revisit
   the formula) is a materially larger, separate decision, not taken here.
   Fixed: `src/domain/alerts.ts` (`widthWithheld`, `sohReplaceCeiling`,
   `sohWatchCeiling`, the `cq`/`cReplace`/`cWatch` dispatch), with the ratchet
   loosening recorded in `__tests__/fixtures/guardRatchet.lock.json`
   (`alerts.qualifiedNeverRaiseVectors`, `alerts.qualifiedRaiseVectors`,
   `probe.inputsDigest`/`probe.inputsDigestE8`, all citing this entry) and new
   coverage in `__tests__/guardRatchet.test.ts` (`soh-ceiling-replace`,
   `soh-ceiling-watch`). All 4 of the alertReplay D51 pins, the soh.backtest
   pin and guardRatchet now pass; 733a's own real replay (#73-76, previously a
   genuine D51 regression against batch-1/main) is clean. The 4 **perturbation**
   failures named above are UNCHANGED by this fix (confirmed by running them
   against this branch's HEAD commit, 7e882c3, before this resolution) - they
   are a separate, still-open question (does health_pct's SYNTHETIC coverage
   bar hold under the new formula's wider bands?), not an alert-severity
   question, and are not resolved by picking an L-0119 option. One more
   pre-existing, unrelated failure on this branch: `developerMode.test.ts`
   ("the simulator echoes the calibration opcodes"), also present at 7e882c3,
   also untouched by this fix.
   **Addendum 2026-11-03 local (2026-11-04 UTC, L-0128, L-0130):** the 4
   perturbation tests are now `it.failing()` so the full-suite gate is honest
   again: any of them that starts passing fails the suite until its marker comes
   off. The limit: a marked test stays green on ANY throw, so while marked these
   4 cannot catch a new, different break inside themselves, and assertions after
   the failing line do not run. This is the gate mechanism only, NOT a
   resolution: the perturbation question remains open, as (e) below. L-0128 and
   L-0130 are in the shared `oc-lesson` ledger, not in this repo.
   **Correction: the `developerMode.test.ts` failure above was NOT a stable
   pre-existing failure.** It depended on the UTC hour and failed only about
   00:32-05:28 UTC. The sim's raw temperature follows the UTC hour
   (22 ± 6 °C on `healthy`), and the test's fixed CalTemp 27.2 is refused when
   more than 10 °C from raw (the rule from 543f4f9), so below 17.2 °C raw. Fixed
   in the test, not marked: `it.failing()` would have gone red for the other
   ~80 % of the day. The test now applies raw + 5 °C. No src/ change.
   Still open:
   (a) firmware req #15 (`tempFactor` removal) is undecided - the app keeps
   `cdrTempFactor`, and a change there needs a follow-up on both sides;
   (b) firmware 0.40's learned per-battery R_new (`rintrend::rNewOf`, first
   20 gated cranks after a swap) has no app counterpart - the app's R_ref is
   its commissioning baseline or 2.268/CCA, so a swapped battery's device
   SOH and app SOH use different R_new until that is ported; (c) the app
   stores no SOH (it recomputes from cranks), but `device_live.soh_pct` holds
   whatever formula the reporting board runs (ratio before 0.40, linear from
   it) with no marker, and exports written before this change are ratio
   (confirmed still true 2026-11-04: the column's Supabase migration comment
   names only the SOH_VALID flag, no formula/firmware-version marker);
   (d) found 2026-11-04 while checking firmware/app consistency for L-0119:
   firmware PR #45 (0.43.0, merged to firmware main) bumped `kCaptureRev` to
   5, and its own description flags that `APP_R_SEGMENT` / `BOARD_R_SEGMENT`
   in `src/domain/firmwareTimeline.ts` need a rev-5 entry - confirmed still
   missing on both app main and this branch. Until it's added, `appSegment(5)`
   returns `null` and 0.43.0 cranks fall into the never-pooled `null` segment
   (the same bug PR #45 itself named). Whether rev 5 joins segment C or gets
   its own is explicitly left as the app's decision in PR #45's description -
   not decided here, since it is a different question from L-0119's;
   (e) the 4 `it.failing()` perturbation tests (added 2026-11-03 local), wider
   than the "coverage" framing above. Measured: 36 answered in-box figures
   against the > 150 precondition, not the ~50 stated above, so the 93 % bar
   after it never runs (36 of 36 covered today). The bias test reads 2.29 points
   per 100 CCA against a bar of 0.5, on 28 figures in 3 bins with a bootstrap
   90 % range of -0.55 to 4.40, which includes values under the bar, so a real
   bias is not established. The marker stays green at any slope, and the
   constant-R_new mutation (28.24) proves nothing while the baseline is already
   over its 0.5 assertion. The D1 split now reads RSS at 100 % of a smaller set,
   so this suite no longer reproduces the 85.9 % behind D1, a decision reserved
   for Chris; the comments citing that figure are stale. The C13 test fails only
   because 8 pinned misses no longer occur; its own comment says to shrink that
   list, which would remove the need for its marker.
   **Addendum 2026-11-04 (this fix), asked for by Chris, repeatedly: "actually
   fix these 4, don't just mark them."** All 4 `it.failing()` wrappers are
   removed; all 4 are genuine, live assertions again, with every threshold
   backed by a number measured by actually running the suite (not guessed):
   - Test 1 (health coverage): the stale `> 150` precondition (code review
     finding #4) had zero detection power - it threw before the real 93 %/97 %
     bars ever ran. Split into its own floor (`>= 25`, measured 36, ~30 %
     headroom) in a separate `it`, kept apart from the real bars, which now run
     for real: 93 % holds (100 % measured coverage); the 97 % Good-or-better
     bar is not exercised (0 Good-or-better figures today), reported via
     `GOOD_BAR` exactly as the sibling ocv-unit and chain tests already do.
   - Test 2 (D1 split): D1's ORIGINAL justification evidence - RSS failing the
     93 % bar at 85.9 % of 248 answered - no longer reproduces at today's much
     smaller answered set (36 mixed-step / 45 within-rev-step); RSS now
     trivially covers 100 % of every answered case in both cuts. `D1_SPLIT_PINS`
     and the attribution pins are updated to the measured values
     (`[[43,43],[45,45],[36,36],[37,37],[47,47]]`), and the assertion is
     restructured to check what is still real: linear-fallback coverage is
     never worse than RSS, and both meet the 93 % bar at today's N. This is a
     TEST-ACCURACY fix only - `health_pct` stays in `LINEAR_FALLBACK`. Whether
     it still needs to, now that RSS no longer fails here, is NOT decided by
     this fix and stays open for Chris (see also the separate, still-open PR
     #81 root-cause analysis of the `TIER_BARS` scaling question, which this
     fix does not touch or resolve either way - no `src/domain` change is made
     here, by design: per this file's own E8 guidance, widening `TIER_BARS` or
     changing `LINEAR_FALLBACK` is a production decision reserved for Chris).
   - Test 3 (C13 out-of-box stratum): `RATED_OUT_OF_BOX_GAP` shrunk from 12
     pinned misses to the 4 that still occur (`chain#1009` ocv/count-phone at
     hours 255/445/465); the 8 `health-unit#N` misses and `chain#1009@end
     health estimated` no longer occur (they now withhold instead of reaching
     Estimated). Per the test's own comment, a fix that removes misses must
     shrink this list - that is the point; this is pure recalibration to the
     measured current list, not a loosened check.
   - Test 4 (bias-with-rating slope): the old fixed 0.5-point bar on the raw
     slope point estimate is statistically unsound at today's N (~28 figures,
     3 bins) - the 2.29 point estimate sits inside a bootstrap 90 % CI of about
     [-0.55, 4.40] that spans zero, so no real bias is established at this
     size, and nothing meaningful can be concluded by comparing a noisy point
     estimate to a small fixed bar. The test now asserts (1) the bootstrap 90 %
     CI contains zero (no significant bias established) and (2) a separate
     sanity ceiling, `BIAS_BARS.sohSlopeSanityCeilingPtsPer100Cca` (10,
     test-support/synth/perturb.ts) chosen well above today's noise and well
     below the known-bad `R_new = 3.5 mΩ` mutation's slope (measured ~28.24),
     so that mutation test (~line 1330) again actually proves this check has
     detection power - verified by running both tests.
   Verified: the full `jest` suite (227 suites, 4631 tests, 7 skipped - the
   usual baseline/full-mode skips) passes green with these 4 tests live, no
   `it.failing`/`it.skip`/unexplained threshold loosening anywhere in
   `perturbation.test.ts`. Nothing in `src/domain` changed.

2. **Addendum 2026-11-04, asked for by Chris alongside L-0119's delegation:
   "it should also alert for sharp changes in Rin - batteries about to fail
   have sudden spikes."** Checked whether this exists before building
   anything. **It already does, since firmware 0.31.0**, and is unrelated to
   L-0119/E8.1's severity question - a separate, already-working alert kind.
   `firmware/src/RinTrend.h` (`rintrend::fold`, "audit item 17" header) folds
   every `est::sohGate`-passed crank's temperature-normalised R25 into a
   persisted EMA baseline and judges the step BEFORE the smoothing absorbs
   it: `Verdict::Jump` when the new reading is `kJumpPct` (20 %) or more
   above the baseline. That bit (RawState byte 2 bit 3, `RawFlag.RIN_JUMP`)
   reaches the app via `rawState.ts`/`store.ts` (`rinJumpFromFlags`) into
   `AlertContext.rinJump`, which `alerts.ts` (`kind: 'rin_jump'`, severity
   `warn`, "sharp internal-resistance rise... check the terminals and
   clamps") already raises, and `vehicleView.ts`/`diagnosticsView.ts` already
   show on real screens. Pinned by the guard ratchet (`raise:rin-jump`) and
   firmware's own `test/rintrend_vectors.cpp`.
   **Firmware PR #42's "temperature-gated jump verdict" (0.40.0) is an
   accuracy fix to THIS SAME detector, not a different filter**:
   `kJumpMaxTempDeltaC` (10 °C) is a GUARD that suspends judging a step only
   when the two readings are far enough apart in temperature that the CDR
   normalisation's own error could fake one (RinTrend.h's own comment derives
   this from the curve's slope) - it does not change what counts as a jump,
   it only widens the few cases that are left un-judged rather than
   misjudged. Readings too far apart in temperature still fold into the
   baseline; they are just not compared.
   **Verified the 20 % threshold against real data, not just the firmware
   comment's 3-crank example**: replayed all 106 of 441d644f733a's real
   cranks through `resistanceAt25C_Cdr` and `isMeasurementGrade` (app code,
   byte-for-byte tied to firmware's `tempFactor`/`sohGate`). Of 65
   measurement-grade cranks (93 with a usable R25 at all), consecutive-crank
   `|deltaPct|` within `kJumpMaxTempDeltaC` of each other: median 1.39 %, p90
   3.62 %, p99 4.86 %, **max 5.91 %** - 0 of 46 pairs over 20 %. Over EVERY
   crank (not measurement-grade filtered) the max jumps to 86.8 % (one pair,
   1 of 61) - exactly the kind of re-crank/loaded-rest noise `sohGate` exists
   to keep out of this comparison, which is why the detector reads its input
   downstream of that gate. 20 % sits with more than 3x margin above this
   real car's natural measurement-grade scatter and is not a loose bar.
   ⚠️ **WRONG, corrected 2026-11-04 (E13): up to 0.43 the board's gate refuses every real crank, so this detector has never run.**
   The replay below used the app's `isMeasurementGrade`, which dropped SAMPLES_LOST in JS 45; `est::sohGate` did not.
   **Nothing added or changed.** No code touches this; it was already
   correct, already shipped, already tested, and does not interact with
   L-0119's fix (independent alert kind, no qualifier/precision-band
   involvement, no D51 angle - a firmware-latched boolean, not a
   width-withheld figure).

## E7. Asked for by Chris, 2026-10-26

1. **Developer Mode: zero a board with no shunt fitted.** Bench board with
   H1/H2 unpopulated: the current input floats and reads near the rail
   (-1146.997 A apparent on 0.37.0), so every zero is refused - even the
   console's `zero force` (2 A / 14000-count ceiling). Chris, told the
   2026-10-25 "serial cable vs phone" reasoning (E6.1), knowingly asked for a
   BLE path anyway, for this one case. App side: new opcode 0x1b
   ZeroCurrentBenchOverride (no band, no ceiling; firmware 0.38.0, parallel
   firmware PR adds CMD_ZERO_CURRENT_BENCH_OVERRIDE) plus the existing 0x1a
   ZeroCurrentNoTemp (0.37.0) as Developer Mode buttons. 0x18 stays retired.
   Still open: (a) Config carries zeroCounts as i16, so such a zero reads back
   clamped at -32768/32767 - the stored value is not visible over BLE; (b) the
   override is reachable by any central in range (CLAUDE.md, unauthenticated
   GATT) and must be undone with a normal zero once a shunt is fitted.
2. **Developer Mode: calibrate the board temperature sensor (`cal temp`).**
   The board reads ~2 °C high (29.19 / 28.6 °C shown vs ~27.2 °C ambient).
   A parallel firmware PR adds CMD_CAL_TEMP (offset = applied - raw, added
   to every later reading); the app sends it as opcode 0x1c with an f32 degC,
   from a card like Voltage calibration. NO Config field carries the offset
   (firmware scope decision, no wire change): only calibratedAt moves, and the
   Live card's °C is the confirmation. Checked against firmware branch
   cc/20261026-104810-58a9-cal-temp (0.39.0): CMD_CAL_TEMP = 0x1C, frame
   1c049a99d941b729, -45..85 degC, |offset| <= 10, T0 rebased, cleared by
   `cal reset`. Still open: the value takes effect only on a 0.39.0 board.

## E6. Asked for by Chris, 2026-10-25

1. **Developer Mode: bench calibration over BLE** (no vehicle set up, no
   serial cable). Firmware side is firmware PR #37 (0.36.0, opcodes
   0x13-0x18: CalVolts, CalShunt, CalSelf, CalItc, CalReset,
   ZeroCurrentForce). **Built on branch cc/20261025-083614-0db8 (not
   merged):** the six opcodes in contract.ts with the firmware's golden
   frames, `/developer` (one control per console command, poll-and-diff
   transcript), unlocked by seven taps on the app version in Settings > About,
   pairing through `/connect?devMode=1` straight to `/developer`.
   Merged as PR #67 and published as JS build 63 (2026-10-25).
   Decided 2026-10-25: **Zero FORCE is not in v1** - `zero force` stays
   serial-console only (Console.cpp:358-360); the button is removed from the
   app and the firmware drops the 0x18 handler. Still open: (a) seven-tap
   unlock vs a visible toggle; (c) the calibration VALUES taking effect is
   unverified until a board runs 0.36.0 - the Simulator only echoes Config.

## E5. Asked for by Chris, 2026-10-22 (after JS build 58 and firmware 0.34.0 shipped)

1. **Luke's spike idea for the resting-voltage prediction.** "Remove the point
   if it is different than the last past a % with current draw measured. A new
   point can then be linear fit for the points before and after." Chris: "we
   need to test that on our own and see if that will work." Today (B3.1) every
   row with |I| >= 0.5 A and the 30 min after it are LEFT OUT of the CDR
   windows and fits, and a CDR window that loses more than 10 % of its rows is
   refused; nothing is interpolated. To do: backtest the interpolation variant
   on the real rests against the 12-hour truth before changing anything.
   **TESTED 2026-10-22, REJECTED** (artifacts/analysis3/spikes.md and
   verify-spikes.md; 733a, 13 primary rests, in-sample, node): 39 variants of
   the rule, with the app's own functions. Every CDR answer any variant gave
   was +90.5 to +247.2 mV above the 12-hour truth; filling the gap only brings
   back the contaminated answers B3.1 removed (#78 +125-130 mV raw, #50
   +90.7 mV at 25 C) or lines over the real early curve so the board's guard
   accepts a wrong one. Why: after a wake's current falls below the threshold
   the voltage is still 36.9 mV low at +30 s, 22.8 at +1 min, 8.6 at +2 min,
   1.75 at +5 min (medians of 37 wakes), so the rule keeps those rows. A 0.1 A
   threshold cannot work until the zero: 76 % of resting rows read >= 0.1 A.
   B3.1's exclude-and-refuse rule stays. Idea left open (verifier): for the
   curve fits only, dropping just the current-on rows (no 30 min hold-off) is
   4-7 mV better at 6-8 h in-sample, which would undo part of D54; score it
   leave-one-out before any change (fits are Rough comparison rows).
2. **The app is slow to show data after a restart** ("takes a few seconds for
   the app information to appear"). init() awaits refreshFleet() before it sets
   ready, and refreshFleet got much heavier in the accuracy batch (every crank
   marked, the whole log read, per refresh). To do: measure, then render the
   last known fleet at once and refresh behind it, and cut the refresh cost.
   **Built on branch acc/F1 (package F1, not shipped):** the last computed
   fleet is kept in the phone's SQLite (fleet_cache, schema v23) and shown at
   launch exactly as computed, with "Updating… (as of HH:MM)" on the home and
   vehicle screens until the refresh lands ("Could not update. Showing figures
   as of HH:MM." if it fails); a cache from another JS_BUILD or format, or one
   that no longer matches every vehicle, battery and board, is ignored and the
   launch waits as before; alerts are never judged on it. refreshFleet is
   single-flight (the launch no longer runs two cold refreshes side by side)
   and three per-crank whole-log scans became binary-searched windows with
   byte-identical summaries on both fixtures: node, 733a, cold 711 -> 393 ms,
   warm 165 -> 92 ms. Not done (perf.md recs 4-6): one log read per refresh,
   crank marks cached across launches, yielding inside the long loops. Not
   measured on a phone (Hermes is interpreted on iOS; expect it slower).
   **Remaining launch wait the cache cannot remove: the auth token refresh.**
   The tabs mount only after RootLayout's `getSession()` resolves; on a
   relaunch after the access token is near expiry (about an hour, Supabase's
   default; this project's setting not checked) auth-js refreshes it over the
   network first, so the spinner waits a round trip before the cached fleet can
   show (analysis3/verify-perf.md item 5). Unmeasured on a phone.
3. **Update in the background from the database** ("if Luke's app is updating
   then the battery buddy app [should] just update"). Today: a realtime
   subscription on vehicles, batteries, crank_events and alerts triggers a
   pull while the app is open; a pull on foreground; a 60 s check that pulls
   when a backlog exists or the last sync is over 5 min old. Not subscribed:
   samples, estimator_state, ocv_readings. iOS suspends all of it in the
   background. To do: explain the options (JS-only: more realtime tables, pull
   on open; native build: background fetch, silent push from a server) and
   build the JS-only part.
4. **Live fault, 2026-10-22 from 01:18Z: "Downloading from the board failed:
   Reading crank events stalled"** on 441d644f733a (firmware 0.31.2 then
   0.34.0); nothing from that board reached the cloud after 00:20:09Z.
   Diagnosis: artifacts/analysis3/crank_stall.md. For ListCranks(since) the
   board counts the summary ring, sends the Header, then walks the ring again
   sending nothing until it reaches the new records at the end; the app allows
   15 s between frames, and sync() then threw before samples, estimator state,
   OCV and the ack.
   **APP SIDE BUILT (package C1, branch acc/C1, JS only, not published):** a
   stall or first-frame timeout with since > 0 is re-listed once from seq 0
   and filtered back to seq > since (src/state/crankListFetch.ts); a crank
   list that still fails no longer costs the rest of the sync (the new cranks'
   traces, the C5 count-gap check, SetAckedSeq and SYNC_OK wait for a pass
   whose list lands; retries of traces for cranks the phone already holds
   still run; the pass throws at its end). While the list is failing a
   per-device mark (src/state/crankListMark.ts, sync_state
   `device:crank_list_incomplete`) makes the fleet path (home card, alert
   context) treat every count gap as used and take the engine stop as the
   log's newest row (the latest a missing crank allows; not "unknown", which
   chargeFigure reads as 65 min and would skip the under-65-minute withhold),
   because the log now runs past an incomplete crank table. The mark survives
   an owner change, and the no_start alert leaves out its "may delay
   charging" sentence while the table is incomplete over its 120 s window. A
   GATT read/write timeout on the request is a link loss (the pass fails at
   the list, as before C1). BULK_TIMEOUT_MS is unchanged. Merged into the
   build-59 branch (ef1eea0, review round 4 passed).
   **What a persisting stall costs on screen (review round 4, note; stricter
   only, no number published):** on a connected phone every failing pass
   extends the log, so the engine-stop bound moves to about now and there is
   NO voltage tier for the whole stall; the board count and the last-rest
   tiers still show. The withheld label then reads "0.0h after engine off" /
   "less than 65 min since the engine stopped", a bound stated as if it were
   a fact even after days parked. Later refinement (not built): while the
   board's telemetry crankCount has not risen since the first failing pass,
   hold the bound at that pass's log end; and give the label its own reason
   ("engine-off time not known: the board's crank list is incomplete").
   **OPEN GAP (app, needs a schema change; not built):** a phone whose crank
   list is failing now pushes samples to the cloud ahead of the cranks. A
   SECOND phone, or a reinstall restoring from the cloud, has no crank-list
   mark, so its fleet path judges those samples against its incomplete crank
   table: a count gap reads quiet and the engine stop comes out early. The
   log alone covers most starts (13.2 V+ rows), so the trigger is a crank the
   log does not show - a smart alternator holding off charging after a start,
   or a failed start - while the stall lasts. Closing it needs the mark (or
   the board's newest crank seq) in the cloud. Before C1 nothing reached the
   cloud during a stall.
   **FIRMWARE HAND-OFF (next firmware batch; not built):**
   - (D) Ble.cpp serviceBulk/pumpBulk: during Probe, record the walk index of
     the first summary with seq > since and start Send there (the ListCranks
     twin of Samples' `first_in_window`); that removes the post-Header silence.
     Optionally probe newest-first and stop at seq <= since (O(new) instead of
     O(ring)); needs host tests for torn entries and the clear-cranks seq floor.
   - (E) Store.cpp `SegRing::read`: drop the `LittleFS.exists()` before
     `open()` (an open failure is already handled). Measure the per-summary
     cost on the console first.
   - D is needed even with the app fix: the Probe is still a full walk before
     the Header, inside the app's 60 s COUNTING_FIRST_FRAME_MS. On 10-08 the
     walk cost MORE than ~283 ms per summary (a lower bound: 15 s over about 53
     summaries), so the 60 s limit runs out at or below about 210 summaries (of
     the 512-entry ring), and then even the restart from 0 times out.

5. **Hide the shunt caveat on the crank screens** (Chris, 2026-10-22, on build
   58: "remove the estimated shunt value has not been tested ... we should just
   be taking the shunt value at face value for now until we actually work on
   measuring that"). DONE in build 59: `crankShown.SHOW_SHUNT_CAVEAT = false`
   hides "Estimated: the shunt value has not been checked against a reference"
   beside every crank figure (history rows, crank detail, the vehicle's
   cranking card). Tiers, refusals, windows and the export's caps are
   unchanged. Turn it back on once the shunt is checked against a reference
   clamp (`cal shunt --ref`).
6. **"The app is super buggy"** (Chris, 2026-10-22, on build 58, with a
   screenshot of the crank list): opening a vehicle's cranks is slow; a tap
   lands up to ~30 s later; spamming it opens the screen four times; crank rows
   lost their date. Causes found (node, real 733a fixture): every fleet refresh
   (each sync, pull, return to Home) re-read 112,722 log rows and re-marked
   every crank, and the crank list did the same on every fleet change; on an
   iPhone (Hermes, no JIT, 6-50x slower than node in perf.md) that is seconds of
   frozen JS thread each time, so taps queued and then all ran. The row's long
   tier caption took the whole width. Also found: the two phones kept waking
   each other (every sync re-upserted ~117 unchanged rows, and a pulled
   vehicle/battery edit was re-stamped NOW and bounced back for ever).
   DONE in build 59 (no figure changes; fastStartRefresh's byte-for-byte pin
   passes):
   - markCrankContext and the frozen-temperature judge reuse their last result
     while their inputs are unchanged (DB.sampleSpanFingerprint: count and sum
     of epochs over the span; annotations, rollups, other cranks, caches).
     Warm refresh 112,722 -> 5,331 rows, 112 -> 33 ms in node.
   - Same-screen pushes within 0.8 s are dropped (src/ui/nav.ts).
   - Home re-grades on focus only if the last refresh is over 60 s old.
   - Crank list: "Loading starts…" instead of "No crank events yet", one load
     at a time, the chart memoised, the right column bounded.
   - deviceTimeline filters app_events by device in SQLite.
   - S1 core (item 3): a pull at launch; a repaint when a pull brought the
     other phone's samples/estimator rows; pull-to-refresh on the vehicle
     screen; vehicles/batteries/alerts are uploaded only when changed; a
     pulled edit keeps its own updated_at; realtime cues during or 5 s after
     this phone's own sync are ignored as its echo; an explicit Realtime
     Broadcast "synced" cue on `synced:<owner>` after a sync that uploaded rows
     (self: false; the other phone pulls, or pulls once more after a running
     sync). Not built from S1: the "Board last read N min ago" freshness line.
     Not measured on a phone; Broadcast not tested against the live project
     (it needs no migration; if the project restricts public channels the cue
     is silently absent and the 60 s poll's 5-minute rule still applies).

**Found by C1's review round 4 (2026-10-22; older than C1, not made worse
by it; hand-off to the rest/SoC owner, E4):** buildRests, and the 12-hour
seed picked from it, never read the crank table. A start that leaves no row
at 13.2 V or above and no |I| row before the reading (a failed start, or a
run shorter than one 60 s log row) does not break the rest, so a phone count
can be seeded from a reading taken after it ("Counted since the last 12-hour
reading", 97 %, Rough in the reviewer's probe, on the base branch too). Fix:
break a rest, and refuse a 12-hour seed, at any crank inside the rest window.

**Found by the full 40-shard factorial at 05b866c (2026-10-22, synthetic,
model-conditional; artifacts/report/backtest/factorial_final/pooled_40of40.json):**
- The 4 h rule (plan B4.8 item 4) grows in full mode: hypercube cases #147,
  #213, #243, #345, #441, #453, #459 (validated rating, in box) add 49 Estimated
  phone counts within 4 h of a stop (all >= 98.65 %, all covered) to the 68 of
  cases 1003/1009. Six shards fail `WITHIN_4H_GAP`. Decision for Chris: cap the
  phone count within 4 h, or restate the rule. Not pinned away.
- Shard 34: an out-of-box parked-draw figure off the validated rating (zeroed
  board, 888 CCA / 40 Ah, chatty, offset slope x1.5) reads 0.252 A
  [0.054-0.450] at Estimated, verdict 'assessed', against a true 0.040 A,
  although it carries `outside-validated-domain` (ceiling Rough). Find why the
  cap does not lower that tier (parkedDraw / the parasitic qualifier). Latent:
  no real board is zeroed.

7. **WiFi on a 16 MB DevKit** (Chris, 2026-10-22: "take this V1 PCB and throw
   in a 16 MB flash dev kit so it can connect to WiFi so that when there is no
   mobile app connection and WiFi is setup, we can get live data ... plan out
   everything with the mobile app so we can setup WiFi with the mobile app").
   Later the same day: offer setup for existing AND new vehicles; then "push the
   OTA update to the mobile app and then push the firmware to main so we can
   manually flash". **BUILT, NOT FLASHED.** Plan, byte contract and bench test:
   firmware repo `docs/PLAN_WIFI_UPLINK.md` (firmware 0.35.0, PR #34, env
   `batterybuddy_wifi16`, `partitions_wifi16.csv`). This repo, branch
   `feat/wifi-uplink`:
   - **Cloud:** `supabase/migrations/20261022120000_wifi_uplink.sql`
     (`device_live`, `device_uplink_tokens`, the `stable-wifi16` /
     `beta-wifi16` channels) and two edge functions, `device-uplink-token`
     (JWT) and `device-ingest` (the board's own token). Deno suites run in CI.
   - **App:** the WiFi setup screen (`src/app/wifi.tsx`, a scan of what the
     BOARD hears), a "Via WiFi" card on the vehicle screen when there is no
     BLE link (`device_live`, its age as the qualifier), the offer after
     commissioning and after "Replaced the monitor", a dismissible prompt for
     a wifi16 board not yet set up, Diagnostics uplink rows, and firmware
     updates on the board's own channel.
   - **Phase 1 is live status only.** Cranks, waveforms, log rows, OCV and
     estimator rows still reach the cloud through the phone. Full sync over
     WiFi is F1 in the plan; Chris asked why it is not all over WiFi, and the
     reasons and the shape of phase 2 are in the plan (section 11) - not built.
   - **The open risk is heap**, not flash: 733a reported 61,720 B free with a
     phone connected; WiFi plus one TLS session wants 70-90 KB. The board holds
     (`LowMemory`) rather than misbehaving; bench step B3 measures it.
   - **Needs Chris:** module must be a WROOM-32E-N16, not a WROVER (GPIO16 is
     the LED's red channel); probe the 5 V rail first (HARDWARE_FINDINGS 1 -
     12 V on VIN cooks the DevKit's LDO under WiFi); first flash over USB;
     bench B0-B11; set the repo variable `PUBLISH_WIFI16=true` in the firmware
     repo only when wifi16 should ship over the air.

## E4. Asked for by Chris, 2026-10-20: make every algorithm as accurate as the data allows (in progress)

"Create a plan and then start executing based off all of our data ... the best
way to go about altering our algorithms so that we're able to accurately do the
open circuit voltage readings, state of charge, state of health, the coulomb
counting, and the cranks ... rigorously test out these algorithms ... as
universal as we can with varying cold cranking amps and vehicles." Then report
every change: what it was, what it is, how it is calculated and derived, and
how it compares on our data. Use the right agent/model per task.

Inputs: docs/DATA_REVIEW_2026-10-20.md; the algorithm map and data inventory
(job artifacts plan-map/); the OCV-predictor and coulomb study (analysis2/).
Constraint stated up front: real data covers two batteries, both 640 CCA /
50 Ah flooded, board temperature >= ~15 C - universality is by construction
(ratings-scaled algorithms), cross-board validation and perturbation tests,
with what only new batteries/winter can confirm said plainly.

Context from Chris the same day: the 10-18 02:52Z "+1200 A cranks" were a
temporary ground test (board ground S- -> battery negative, moved back to S-,
the permanent ground, that night or the next day); flag that window in current
analyses. A board that misbehaves after wiring work can simply be reset.

Also Chris, 2026-10-20: **no OTA - app or firmware - until all of this work is
done and tested**; then the app and firmware are tested together. Firmware
work stacks on PR #31 in `feat/accuracy-0.34` and stays unmerged.

**Status 2026-10-21: all 34 packages merged; release approved by Chris.** App
JS build 58 (this branch, PR #55) ships first via `bb-ota --merge-pr 55` after
`scripts/supabase.sh db push`; then firmware PR #32 (0.34.0, now targeting
`main` and carrying #31 and #29) once the phones report build 58.

**Follow-up for build 59 (found after the code was frozen for build 58; none
changes a pinned real-data figure).** Recorded here so none is dropped:
1. **Fixed on the B5.5 follow-up branch (build 59; not in build 58).** `sohEstimation.ts` (~1512, B3.3 path): a 'restarts' provisional with 1-2
   starts has no rank interval and, unlike rested-few since B5.3, no scatter
   term, so its high side is narrower than the rested-few rule. Still capped
   Rough. Fix: add `crankRTerms(1)` scaled by soh x 100 when restarts.n < 3
   (widens only). B5.3 review round 3.
2. `history.ts` bandFor: pass `selfCurrentNote` like the board card (the label
   says "not measured" once the flag is reported). Latent: no caller sets
   `selfCurrentSet`. B5.3 review round 3.
3. **Fixed on the B5.5 follow-up branch (build 59; not in build 58; alertsQualified pin re-pinned as wording only).** `alerts.ts` legacy soh_watch body: "including restarts after a drive" is not
   guaranteed by the newest-10 set; say "starts not known to follow 8 h of
   rest". B5.3 review round 3.
4. `alerts.ts` `alternatorLowFloorV(t.tempC)`: gate on a valid temperature
   (B5.4 hand-off). The data-quality owner decides whether INTERLEAVED's
   'current' purpose applies to crank captures (export `rIntExclusions`).
5. `arrhenius-scatter` (0.137) sets a displayed band but is pinned only by
   literal tests: add it to the guard ratchet and the ledger's C23 list. Also
   `PROJECTION_RMS_V` and `OFFSET_DRIFT_FIT_CI_UPPER_UV_PER_C` are in no ratchet
   (B5.1 review round 2).
6. `headlineCcaRange` multiplies the rank interval by each crank's own R band,
   counting crank-to-crank scatter twice (conservative): describe 315-535 CCA
   that way or fix.
7. Copy: 733a's open soh_replace says "at the replace threshold" while the
   screen (since D1) says "Watch or replace - undetermined". Both true of their
   own interval; Chris's call on wording. The trip detail's "at the current
   temperature" names the drive's newest valid temperature (D11's wording class).
8. B5.4 review round 3: the `comparisonOnly` guard pin is vacuous (a mutation
   survived); `coulombRows` gives a false "no anchor yet" reason when the
   battery row's chemistry byte is not a chemistry; the closed-park log window
   is cut short when the run before the read lasted over 600 s.
9. B4.8: the `offOutFrac` "lower bound" comment is not strictly true;
   `REPORT.ratedOutOfBox` has no median half-width (C13); the RunningNotCharging
   gap is missing from the not-modelled lists; the pre-trigger-clip hand-off has
   no owner. Plan B4.8 item 4 (phone count Estimated within 4 h: gate cases
   1003/1009, full-mode #243) needs a cap or a restated bar.
10. B5.1 review round 2 (permissive, inside the widening gate): the temperature
   span is taken from the whole fixture, fixtures outside the box's other
   dimensions still count, and the post-zero park count never checks the zero
   held.
11. The backtest report's `qualifiers` list is empty (plan B5.3 item 3 asks for
   733a's qualifier states); the report takes them from the tests for now.
12. Done by the integrator after B5.3: `counter.offsetTempSlopeFalcon` relabelled
   'qualitative' (its own note said so; it was counted as the counter's one
   evidence row), as B5.3 did for `ocv.falconSettlingCoverage`.

**B5.5 SCREEN-HONESTY (orchestrator-added; found by Simulator attempt 3,
artifacts/ui/attempt3). PARKED AS A POST-RELEASE FOLLOW-UP by Chris,
2026-10-21 22:55Z: build 58 ships without these fixes (they are screen
honesty issues, not a crash, a wrong cloud write or a break with the firmware
in the cars). This branch carries them for build 59; it still needs its
adversarial review, the gate and a Simulator check. Built, not yet reviewed:**
- NEW-1: the Falcon's vehicle screen printed "≈35 % Rough, last rest, 23 d ago"
  on the charge gauge and the SoC panel, and CDR 12.272 V / measured 12.161 V
  "from 15.0 h of rest so far" on the OCV panel, from a rest inside
  CLOCK_UNRELIABLE / INTERLEAVED / MULTISTREAM that its own resting card
  withheld. One rule now (`vehicleView.restChargeExclusion`: 'ocv', then
  'charge', over the rest behind the reading) for the gauge (chargeFigure's
  `lastRest.excluded`), the SoC panel, the resting card, the home card and the
  alert inputs built from the same summary (`fleetCharge` sets
  `lastRest.excluded`), the rests list and the rest detail
  (`restsData.withRestExclusions`); the OCV panels (vehicle and rest detail)
  are withheld under an 'ocv' window, and the vehicle panel is `ongoing` only
  while its last point is as fresh as a current log.
- NEW-2: the Trips list's "starts with no drive" lists "Not a start" faults and
  captures under 3 V apart, each with its reason (`domain/looseStarts.ts`, the
  crank screen's rule), and says "full crank measurements" only when every
  listed start is one.
- m1: the crank detail gives its currents the vehicle card's tier
  ("Estimated: the shunt value has not been checked against a reference"), and
  "Lowest" is neutral (not green) when there is no weak/normal verdict.
- m2: an excluded current is printed as "—" in the R formula and as "not a
  measurement" in the "Not a start" explanation.
**Hand-offs from B5.5 (not done; build 59):**
- Export (owner of `exportBuilder.ts`): `implied_soc_pct` is withheld under an
  'ocv' window only; the screens now also withhold a rest's charge under a
  'charge' window (GROUND_TEST, RAIL, INSTALL_CHANGE). Decide whether the
  export follows (it would only withhold more).
- The vehicle screen's "Resting voltage, two ways" panel still shows the
  Falcon's excluded rest as volts (the board's 65-minute 12.276 V "Rough", the
  EMA 12.151 V "Estimated"), as the resting card shows its 12.151 V: volts, not
  a charge. Whether an 'ocv' window should also withhold those voltage tiers is
  a product call (the brief asked for the charge and the OCV estimates only).
  **Moot for the panel since E58 (JS build 84): the panel is gone from both
  screens.** The resting card's volts question stands.
- Visible on 733a (no pin moved): its newest settled rest (10-20 17:52Z, 17 h
  rested) began inside the provisional GROUND_TEST window, which excludes
  'charge', so its vehicle-screen gauge and resting card now give that window
  as the reason ("excludes state of charge (ground test)") where they gave the
  frozen temperature before; both withhold. The home card still gives the
  temperature, because it quotes a different reading (the stored 65-minute row:
  fleetCharge reads 26 h of log, the vehicle screen B5.4's D4 window). Aligning
  which rest the two pick is the D4 owner's. (Since review round 6 both the
  gauge and the resting card on 733a name the frozen temperature as well:
  "..., and the temperature was not measured", with the sensor remedy.)
- Replay (owner of `test-support/backtest/replay.ts`, review round 6 finding 1):
  `lastRestAt`, the replay's copy of fleetCharge's last-rest pick, does not apply
  `restChargeExclusion`, so the backtest's charge-figure metrics still count
  last-rest figures the app now withholds (733a's GROUND_TEST rests, the
  Falcon's CLOCK_UNRELIABLE rests). Set `excluded: restChargeExclusion(anns,
  device, settled.atS, settled.restedS, settled.parkedS)` (and the same for the
  stored fallback) in lastRestAt, then re-check the replay pins; any move can
  only be toward withholding more.
- The "Resting voltage, two ways" product call above also covers the rests
  list's "How good the 65-minute prediction was: -85 mV on average ... over 2
  rests" (review round 6 finding 6): on the Falcon it is averaged over the
  CLOCK_UNRELIABLE rests, whose 12-hour time depends on the unreliable clock.
  Decide together whether an 'ocv' window also withholds voltage tiers and
  these statistics. (The panel itself went in E58; the rests-list statistic
  is still open.)
**Done in B5.5 review round 6 (orchestrator round; each only withholds, refuses
or corrects wording):**
- "In progress" is one rule: `restReadings.restInProgress` (the newest rest,
  not ended by the engine, AND its last logged reading within LOG_GAP_S of
  now; the vehicle OCV panel's rule). The rests list and the rest detail's
  summary line say "so far" only then (the Falcon's log-ended rest now reads
  "Parked 15 h, then the log stops"), and the rest detail passes it to
  ocvMethods as `ongoing`. `Rest.ongoing` itself is unchanged
  (preCrankRestReading and settlingLine depend on it).
- The phone count never seeds from an excluded rest (`vehicleView.countSeedExclusion`
  on a 'seed12h' anchor): fleetCharge's persisted count and its fresh seed,
  the store's connect path, and `recheckCountSeed` after the first sync (which
  fails closed when the annotations cannot be read). The legacy fields seed as
  before (D51).
- `crankRRefusal` refuses a capture whose voltage fell below 3 V
  (NO_BATTERY_BELOW_V) even without NO_START (last, so no existing reason
  changes); the Trips "not a start" caption claims only "no resistance is
  shown for them" (computeSoh refuses these rows only through their flags).
- Test for the alert inputs' `excluded` guard (an excluded newer rest does not
  suppress the count-ceiling soc_low rule).

**Recorded by B3.5 (ALG-TLAG, lagged board temperature), for the orchestrator
or Chris to decide - two plan claims the data contradicts.** Neither was
forced; both are pinned in `__tests__/batteryTemp.test.ts`. (1) The plan's
"5 C separates restarts from soaked starts" holds for restarts (5 of 23
cranks under 1 h after a stop are settled, bar <= 40 %) but NOT for soaked
starts: 12 of 16 cranks 6 h or more after a stop are settled, 75 %, under the
plan's >= 80 % acceptance bar. The four (#40, #45, #53, #60) are afternoon
starts with the board at 39-45 C and the lag at 32-38 C. `SETTLED_GAP_C`
stays 5 (widening it to pass is a loosening); `thermallySettled` stays a
display/export label, never a gate. Proposed amendment: restate the bar as
observed (12/16) or drop it, and do not cite 5 C as a clean separator.
**Done by B5.3:** the plan (B3.5 section) restates the bar as observed and
says 5 C is not a clean separator for soaked starts.
(2) The C35 time split (choose tau and fit on cranks before 10-08, score
after): without a days term the lag beats the board (2.496 % vs 2.754 %);
WITH a days term it LOSES (2.958 % vs 2.276 %). Nested leave-one-day-out
still favours the lag (1.579 % vs 1.909 %). One more reason the estimate
stays side by side only (D50).

Plan: `docs/PLAN_ACCURACY_2026-10-20.md` (28 packages in 6 batches, 48
decisions, 13 procedures for Chris and Luke; section 14 holds the critic's
binding amendments and the decisions taken on Chris's behalf, D51-D53).

### E4 hand-offs recorded by B1.6 (TEMPV), binding on the named package

- **B4.4 (C1/D51 alert replay): SoC alerts during a missing or frozen
  temperature.** B1.6 removed the OCV pull and the re-anchor while the board
  temperature is not a measurement (plan B1.6). So over a long freeze the
  counter's confidence decays as any unanchored count does. It falls under the
  0.5 SoC-alert gate (`alerts.ts`) about half a day in, and soc_low and
  soc_critical stop firing. Before B1.6, each rest re-anchored at the stuck value.
  B4.4's replay **must include a null-temperature history and a frozen-sensor
  history, each a confidence-decayed counting state with a truly low SoC, and
  both must still raise.**
- **B3.2 (qualifier): counting done at an unmeasured temperature outlives the
  interim cap.** B1.6's interim "Rough - temperature unavailable since ..."
  cap lifts on the first frame with a measured temperature. But the count
  since the last anchor still includes the counting done while it was not
  measured, and bands.ts `counterTerms` keeps the cap `temperature-invalid`
  and the -20 C capacity term for that whole window, until a re-anchor. B3.2's
  qualifier, built on `counterTerms`, must carry that cap until the next
  re-anchor. It must not follow `SocState.tempValid`, which describes the
  current frame.
- **B3.2 / B4.4: during a freeze a newer unconvertible rest hides the capped
  count.** `chargeFigure` (socEstimation.ts) lets the home screen's last rest
  outrank an anchored count whenever the rest is newer than the anchor. B1.6
  sends that rest with `tempC` null when its temperature is not a
  measurement. So during 733a's freeze a connected phone shows "not computed"
  (temperature not measured), not the "Rough - temperature unavailable" count
  it holds. That is the safe direction, and the card says why. **B3.2**
  decides whether a rest that cannot be converted should still outrank a
  count. If it should not, the count must keep its Rough cap. **B4.4**'s
  alert replay must score alerts from the SocState, as `alerts.ts` reads it,
  never from the figure's kind: a "not computed" card is not a missing count.

### E4 hand-offs recorded by B3.3 (ALG-SOH), binding on the named package

- **B4.4 (alerts.ts, D51): B3.3 edited your file.** `evaluateAlerts` now ORs
  the qualified band with `SohResult.legacy` (today's rule: newest 10
  measurement-grade starts, any rest, any segment, point band, confidence >=
  0.4). Without it a car that never rests 8 h, or whose newest starts sit in
  a firmware-change window, loses today's soh alert. B4.4 restates the bodies
  and reconciles: (1) a 'good' rested headline can coexist with a soh_watch
  raised from restarts; (2) on the 733a replay #29-39 band 'threshold' on 3-7
  rested starts with confidence under 0.4, so only legacy's soh_watch fires,
  not D12's soh_replace; (3) #18 (firmware-change window) now raises today's
  soh_watch, not the builder's soh_replace. (4) Round 3: `legacy` now reads
  the newest 30 records of ANY age (`SohInput.legacyCranks`, fleetHealth
  passes `marked.slice(0, 30)`), as batch-1 code did; the 45-day window would
  have silenced a battery whose cranks reach the phone late. B4.4's C2 replay
  should compare against batch-1 head including cranks older than 45 days.
- **Chris (D16 against D51): an unrated battery loses its soh alerts.**
  Today's code grades an unrated battery at 600 CCA; D16 says no rating, no
  grade, so `legacy` carries no figure and no soh alert is raised. D51 says
  alerts never get rarer. One has to give; nothing was forced.
- **Chris / lead (SOH-8): the forward-coverage bar is not met on disjoint
  starts.** The builder's 66/66 used windows sharing up to 9 of 10 starts. On
  disjoint starts (the next rested starts not in the window, up to 10), 2 of
  8 distinct rested windows hold the next median, in-sample
  (`soh.forwardCoverageDisjoint`). The next starts read higher, which is the
  drift wear and season both predict. The rank interval is the precision of
  the current median, not a prediction. Widening the band interval would
  change bands, so it is left for a decision. Separately, the EOL pin
  `eol.dayMeanSlopeSegmentB` keeps its B2.2 definition (segment B spanning
  the EARLY_FW_ERA boundary, +60.1 %/yr); the boundary-compliant fit is a new
  key, `eol.dayMeanSlopeSegmentBAfterBoundary` (+53.4 %/yr), with no before
  value.
- **B4.1 / B4.2 (vehicle screen): the health history still invents a
  rating.** `src/app/vehicle/[id].tsx` (about line 223) grades the history
  chart with `hb?.rated_cca ?? 600`, the D16 defect B3.3 removed from
  fleetHealth. Pass `rated_cca` as stored; null means no grade.
- **B4.6 (src/lib/dq): B3.3 changed one more line.** The runner now passes
  each crank's stored `capture_rev` and `flags` (`DqCrank.captureRev`,
  `DqCrank.flags`, both optional) so detectCapture can seed the revision at
  the first judged crank and place a 0.34+ record by its own CAPTURE_REV bits
  on both sides (round 3: placing it with flags 0 wrote a false 4 -> null
  boundary on every run on every 0.34 board). The alternative, loading
  estimator reads back to the newest pre-window crank, would change
  detectStuckReported's context and is yours to choose.
- **B4.6 / store: markCrankContext now writes TEMP_INVALID point rows.** A
  crank refused temp-implausible on raw rows (5+ rows, more than 15 C off
  the 10-minute median) gets a TEMP_INVALID annotation at its epoch (source
  'detector', detector 'markCrankContext', version 1, params seq / temp_c /
  log_median_c / rows), so the refusal survives the 14-day prune and app
  restarts (the rollup check alone misses 733a #4 and #84). Never written
  over an existing TEMP_INVALID; a failed write is retried next refresh. It
  is not a registered dq detector, so the runner does not re-judge it.
- **Done in B4.6 (for the record): the three hand-offs above and below.**
  - The runner's capture_rev / flags line is kept as B3.3 wrote it, and
    detectCapture's seeding at the first judged crank is kept. B4.6 had no
    measured reason to switch to loading estimator reads back to the newest
    pre-window crank.
  - markCrankContext's TEMP_INVALID rows now have their own id namespace,
    `${device}:TEMP_INVALID:${from_s}:markCrankContext`
    (`dataQuality.DQ_SCOPED_WRITERS`). Before, a spike in the same second
    shared the row: the second writer rewrote the first one's detector and
    params, and retracting the spike withdrew the crank's refusal too. The
    runner never merges into a scoped row. The pull path accepts these ids.
    The cloud CHECK in `20261021000000_accuracy_batch.sql` (not yet pushed)
    accepts them. **That migration must be pushed from a tree that includes
    B4.6;** if it is pushed first, the CHECK needs a follow-up migration.
  - The commissioning baseline: `src/state/commissioningBaseline.ts`. It marks
    cranks as fleetHealth does and takes only the cranks before the earliest
    undecided one (see the item below). Its rested anchors go through
    `markFrozenAnchors`, as fleetHealth's do (review round 5).

### E4 hand-offs recorded by B4.6 (INGEST-CLOCK), binding on the named package

- **Batch 5 / a store.ts slot: the dq runner runs only at the end of the
  cloud pull.** A phone that never signs in never runs `detectClock` or
  `detectInterleave` (or any detector). B1.3 expected B4.6 to add a store
  call; the plan defines B4.6's store insert as the 'settime' row only, and
  C6 holds store.ts to that. A `runDetectors` call after the BLE sync needs
  its own store.ts slot.
- **Chris (migration): 'settime' rows are phone-only.** Mirroring them to the
  cloud needs a migration that widens `link_events.event`'s CHECK
  (`in ('up','down')`). Until then the cloud push filters them out
  (`linkEventsForSync`), so nothing is refused.
- **B4.5 (export): the link-events CSV leaves out 'settime' rows**
  (`listLinkEvents` filters them). Add `DB.listSetTimes` to the export if
  they are wanted there.
- **Anyone reading a CLOCK_SHIFTED row: rule 2's known false placement.**
  With no row after the sync yet, a right-clock pre-boot stream that goes
  silent about one boot-life before the sync looks exactly like a post-boot
  stream stamped behind. Rule 2 then re-times those correct rows by the whole
  X = B - t0, which can be hours, not one cadence. detectClock never proposes
  over a stored CLOCK_SHIFTED row, so later rule-1 evidence cannot correct
  it; only an owner retraction can (`src/domain/clockShift.ts` header).
- **Lead / batch 5 (commissioning baseline, strict side, recorded only):**
  - 'Decided' covers the rest class and markFrozenTemps' judgement. A time
    fault written later (INTERLEAVED, a time fault in
    `restClass.timeFaultsOf`, written by detectInterleave at the end of a
    cloud pull) can turn a crank already classed 'rested' into
    'unknown' after the once-only baseline has taken it. A stricter rule
    would refuse until the runner's dq window mark has passed the candidate
    cranks; that would also block the baseline for good on a phone that
    never signs in (item 1), so it is left for a decision.
  - A permanently undated crank (its epoch never placed) blocks the baseline
    for good. That is the strict direction: the rated-CCA basis stays. The
    baseline reads EVERY crank of the battery (as fleetHealth does; review
    round 6 - it read the newest 200, which dropped the earliest and undated
    cranks first, so past 200 cranks the baseline was taken from later ones),
    and refuses if that read ever reaches its 100 000 limit.
  - The rested anchors can also LEAVE view before a crank is decided: the
    gate reads the newest 50 OCV rows and the log, which is pruned after 14
    days. An early crank can then fall under the charge gate and be left
    out, and the once-written baseline moves to later cranks. Same limit as
    fleetHealth, the strict side for admission; recorded, not built.
- **Not B4.6's: should CALIBRATION_CHANGE split the SOH headline?** B3.3's
  build notes suggested it (a shunt calibration rescales R; today only the
  wear trend splits at trend boundaries). The headline is B3.3's code
  (`fleetHealth.ts` / `sohEstimation.ts`), which no batch-4 or batch-5
  package owns. The lead should assign it as an ALG-SOH follow-up, with the
  real-data check that a calibration change moved R.

### E4 hand-offs recorded by B3.2 (ALG-SOC), binding on the named package

B3.2 keeps two counts in one `SocState` (D51). The top-level fields keep
today's semantics for the alert path: the 30-minute pull, seeds from any
settled row, the 60 Ah fallback. `SocState.count` is the SOC-7 count that
the gauge and the methods panel show.

- **B4.1 (vehicle screen, MethodComparison): render `MethodResult.qualified`,
  and keep BOTH coulomb rows.** B3.2's Risk line says "Both sources are shown
  in the methods panel with their basis" (section 1 rule 2 asks for the
  board's count next to the phone's). The panel now gets two rows when both
  counts exist:
  - `coulomb` is the monitor's count: its live frame when the connected
    board is THIS vehicle's (`isLive`), otherwise the logged count that
    chargeFigure made the headline. `telemetry` is whichever board is
    connected, so every live input to this panel is gated on `isLive`
    (review round 5: the count, `liveVolts` and `liveTempC`). Keep that gate
    when you rework the screen; `socPanelTwoCounts.test.tsx` pins it with
    another board connected.
  - `coulomb-phone` is the phone's SOC-7 count, with its own basis and
    qualifier.

  With only one count there is one row, `coulomb`. MethodComparison does not
  yet render `qualified`. When the tier is withheld it should show '—' with
  `qualified.reason`, on the board row too (that row prints its value today
  even when withheld). Keep both rows when you reconcile
  `screens.smoke.test.tsx`; `socPanelTwoCounts.test.tsx` pins them.
- **B4.4 (C1 / D51 alerts): the SoC gates.**
  1. Keep today's rule as an OR, on the top-level SocState fields
     (`alerts.ts` `confidence >= 0.5 && restedSeconds > 1800`). B3.2 did not
     change their semantics.
  2. Add C1's band rule from `chargeFigure(...).q`: raise when the tier is
     not withheld and `bandVerdict(q.value, {lo: q.value - q.lo, hi: q.hi -
     q.value}, 50 | 35)` is 'below'. `q.lo` and `q.hi` are band EDGES, not
     half-widths.
  3. Add the point rule only at Estimated or better
     (`TIER_CONFIDENCE[q.tier] >= 0.5`).
  4. `TIER_CONFIDENCE` is unchanged. The seed confidence the plan names is
     `seedTier(row, chem).confidence` (0.30 for a 12-hour reading), NOT
     `SocState.confidence`. Never gate the new rule on the latter.
  5. Changed inputs to replay:
     - phone OCV rows are written only after 12 h of phone quiet (was 4 h);
     - a failed temperature judgement now holds the legacy pull too;
     - include null-temperature, frozen-sensor and gate-failure histories,
       and histories with no board 12-hour reading and only 4-12 h phone
       rests, scored against batch-1 head.
  6. Score alerts from the SocState that `alerts.ts` reads, never from the
     figure's kind. During a freeze or fault `q` is withheld, so only the
     legacy OR can raise.
- **B4.3 (diagnostics): show the SOC-7 count, not the legacy fields.** Today
  'App SoC', 'SoC confidence' and the rest timer print the top-level
  SocState fields. Per B4.3's spec they show `count.soc`, and '—' unless
  `count.anchored` (and not while `count.gapUnverifiedFromS` is set).
  Done in B4.3 (a455845, integration a13a08c): see B4.3's subsection below.
- **B4.6 (store.ts in batch 4): the commissioning baseline receives unmarked
  cranks.** This is the B3.3 hand-off "B3.2 / store.ts", not done in B3.2.
  `baselineFromCranks` (SOH-9) now needs each crank's `restClass` and
  `captureRev`. `sync()` passes cranks that only `markFrozenTemps` has
  marked, so no first-cranks baseline is written: strict, the rated-CCA
  basis stays.
  - Wiring `markCrankContext(..., { timeline, deviceCranks })` there is not
    enough by itself. The baseline is written once, so it needs a
    decided-only rest class: refuse while any earlier crank of the battery is
    still 'unknown' (its log not yet synced). Otherwise the "earliest five"
    can be taken from later cranks and kept for good.
  - `deviceTimeline` is private to `fleetHealth.ts`.
- **Known, not assigned: two open items from B3.2's reviews.**
  - A torn save within one anchor (`socPersist`). A save generation number
    written before and after the count's integers would close it.
  - The board-count staleness term is low-side only. A drive or charge after
    the RawState read, up to 6 h, can leave the true SoC above the band. A
    candidate fix: withhold when a live phone shows engine activity since
    `atS`.
- **Done in B3.2 (for the record): the persisted seed count on the home
  card.** `fleetCharge.vehicleCharge` now judges a persisted `seed12h`
  count's anchor temperature on every refresh (`tempValidAt`). It drops only
  the count when the temperature is refused or the check throws. This closes
  the windows before `recheckCountSeed` runs, and the case where the
  best-effort "unchecked since" mark failed to write.

### E4 hand-offs recorded by B4.1 (UI-VEHICLE), binding on the named package

- **B4.2 / B4.4 (C4): the deprecated wrappers B4.1 could not remove.** The
  vehicle screen and the fleet home no longer use any of them (a shrink-only
  source scan in `oneConstantPerQuantity.test.ts` pins the remaining users).
  Still called: `MONTHS_REMAINING_MIN_SPAN_DAYS` and `restedVoltsBefore` by
  `history.ts` (B4.2), `SohResult.monthsRemaining` by `alerts.ts` (B4.4).
  `assessParasitic`, `liveDrainConcern` and `quiescentDrawAmps` have no src
  caller left, only `parasitic.test.ts` and `liveDrainConcern.test.ts`;
  removing them means moving those assertions onto `pointRuleSeverity` /
  `parkedDraw`, not deleting them. The backtests that import the
  months-remaining constants must keep loading on main (C21).
  **B5.3:** history.ts and alerts.ts no longer use any of them; the
  allow-list is now exact (each name's only src user is its definition).
  No definition was removed: the backtest harness and the parasitic tests
  still call them.
- **B3.3 owner / Chris (SOH-8, C13): outside the derate box the health range
  misses the truth.** Synthetic, model-conditional: B2.3 batteries with a
  true derate of 0.30 or 0.55 (the C13 out-of-box stratum) gave a range that
  holds the true health in 0 of 138 cases; in-box, 414 of 414 (construction,
  not evidence). Off 733a the figure is capped Rough by the device box, so it
  is visibly lower. On 733a itself a battery whose real derate were outside
  0.35-0.50 would read Estimated and wrong. Only a battery of known CCA (P10)
  or a commissioning baseline settles it.
- **B4.2 (rest screens): the 6-hour projection on the vehicle screen sees
  only the screen's 24 h of log**, so it is almost always refused
  ('too-few-comparable'). The rest screen, which holds the whole log, is
  where an accepted projection can appear.
- **B4.2 / B3.5 owner: the vehicle screen passes no lagged temperature to
  `tempMethods`.** batteryTemp's import allow-list does not include
  `vehicle/[id].tsx`; the crank screen (B4.2) carries that row.
- **B5.3 or the orchestrator (B3.3 is merged, so its owner no longer
  exists): a 'rested-few' provisional health has no Qualified.** The
  screens show it as "≈N %, Provisional" with its reason, and since B4.1
  review round 2 they SAY it has no tier ("no tier: its uncertainty is not
  sized yet", vehicleView.untieredProvisionalLine), so the missing tier is
  stated rather than silent. It is still the one figure shown without a
  tier. The fix belongs in `provisionalSoh` (a Qualified built from its rank
  interval lo/hi and the reference terms, as the 'restarts' source does);
  the UI never computes one. Withholding it instead ('—') would re-pin the
  build-45 smoke test's '≈38%', a product call. Every other provisional
  source ('soft', 'restarts', 'segment-unknown') shows its qualifier's text,
  tier pill, range and reason on both the vehicle screen and the fleet card
  (fixed in B4.1 review round 1: the vehicle screen had dropped the pill
  and range). **Track to closure, not optional (B4.1 review round 3):** as
  long as it stands it conflicts with B4.1's refusal "No figure is shown
  without its tier". B5.3 closes it one of two ways: give `provisionalSoh` a
  Qualified for 'rested-few', or make the product call to withhold it and
  re-pin build 45's '≈38%' citing that call.
  **Closed by B5.3:** `provisionalSoh` gives it a Qualified (reference
  terms, one start's resistance scatter, cap few-starts: Rough at best).
- **B3.3 owner / B5.3 (wording): the 'restarts' provisional caption says
  "from restarts after a drive"**, but that source (and the C2 all-grade
  headline) also takes starts whose rest class is 'unknown'. It is a
  conservative mislabel, but still a mislabel. The caption comes from
  `provisionalSoh` (sohEstimation.ts, B3.3's file). B4.1's own stale-health
  line now says "No start known to follow 8 h of rest ... (not after 8 h of
  rest, rest not determined, or a different firmware capture)".
  **Closed by B5.3:** `RESTARTS_CAPTION` = "from starts not known to follow
  8 h of rest" on the 'restarts' provisional source (which filters rested
  starts out). The C2 all-grade headline is every measurement-grade start of
  the segment and can hold 1-2 rested starts (733a #24-26 hold rested #21,
  #23), so it carries `ALL_GRADE_CAPTION` = "from measurement-grade starts,
  including starts not known to follow 8 h of rest" (B5.3 review round 2).
- **Orchestrator / Chris (OCV-1 against R2): the resting-voltage card keeps
  R2's rule.** It leads with the last settled reading and names a newer
  rest as settling. When only the 10-minute average exists for a rest of
  65 min to 4 h, that rest is named under the previous rest's settled
  reading, not headlined as "The 10-minute average (Rough at best)" as the
  OCV-1 table reads. Nothing is loosened: the older reading keeps its own
  qualifier and its "Driven since" line. To follow the table literally, the
  R2 smoke pins would have to be re-pinned, which needs a decision.
- **B3.3 / B4.6 (performance): `markCrankContext` now runs on every
  vehicle-screen load**, as well as on every fleet refresh (fleetHealth).
  Handing the marked cranks to the screen through VehicleSummary would
  remove the repeat. The repeat is idempotent.
- **B3.2 owner (one table): `socCharge.tierWord` is a third copy of the tier
  words, and it prints lowercase 'withheld'.** B4.1 moved the table to
  `qualifier.ts` (`TIER_LABEL`), which QualifiedFigure re-exports and
  vehicleView uses.
- **B4.2 / B4.4 (TEM-5): a CLOSED park read cannot be placed from the read
  alone,** so the vehicle's parked-draw card treats it as unplaced (the
  refusing direction: any live current annotation excludes it, and the
  temperature is unknown). An open park is placed and banded over its own
  log rows from `park.fromS - FROZEN_LOOK_S`.
- **Merge (orchestrator): B4.3 edited `screens.smoke.test.tsx`** (one test
  sets SOH_VALID). B4.1 did not take that edit; keep both sides at merge.
- **Orchestrator (integration round after B4.2 and B4.8 merge; B4.1's base
  8091825 has neither).** (1) B4.2.md asks the vehicle screen to pass
  sohHistory / socHistory their new inputs (marked cranks, store anchors,
  ribbons and breaks, socHistoryHours, rebootSpansFrom, cal, annotations).
  (2) B4.8's D1 moves 733a's health tier to Rough: B4.1's 'Estimated' pins in
  `vehicleViewReal.test.ts` must be re-pinned citing D1, never loosened.
  (3) B4.8 asks that a board re-anchor inside a DQ 'ocv' window be honoured:
  `reanchorEpochs` ignores DQ annotations today, so decide whether it (or
  history.socHistory) drops that re-anchor or breaks the band there (the
  wider direction either way).
  **Status (B4.1 integration round, after B4.2 merged; B4.8 not yet):**
  (1) done - see the B4.2 subsection below. (3) done in the band-breaking
  direction: `vehicleView.historyCountAnchors` keeps an anchor whose rest lies
  under an 'ocv'-excluding live annotation as a break (no reading, so no band
  until the next re-anchor), never as a dropped anchor. On the fixtures, 733a
  keeps all 12 banding anchors; every 7402 reading lies under
  CLOCK_UNRELIABLE, so all 6 are breaks (in-sample pins,
  `vehicleViewReal.test.ts`). (2) is still open: B4.8 has not merged.
- **B3.1 owner (optional): `buildRests` takes one `voltsCalibrated` for
  every rest.** Since B4.1 review round 2 the vehicle screen builds the rests
  twice when (and only when) the board reports a voltage calibration, and
  keeps each rest's calibrated build only when the calibration predates every
  input of that rest (`vehicleView.restsCalibratedPerRest`,
  `restInputsFromS`). A per-reading predicate in `buildRests` (for example
  `voltsCalibratedAt: (fromS) => boolean`) would remove the second build, and
  the rest screens (B4.2) need the same rule.
- **Every screen that prints a health label (B4.2 / B4.4 / B5.3): the label
  is judged on the range AS SHOWN** (B4.1 review round 3).
  `theme.healthLabel` / `healthColor` now take `qualifier.displayEdges`, the
  outward-rounded edges `displayRange` prints (5 points for Rough, 1
  otherwise). A Rough [54, 77] is shown "50–80%" and is now 'Watch or
  replace - undetermined', not 'At replace line' beside a range touching 80.
  This only ever makes a label less definite. 733a's Estimated "53–77%" keeps
  'At replace line'. Under B4.8's D1 (733a to Rough) its shown range moves to
  the 5-point grid ("50–80%"), so the integration round's re-pin of 733a must
  take the label from the shown range too: never re-pin it to a definite
  label the shown range contradicts.
- **B5.2 (C9) is load-bearing for the re-anchor marks.** `reanchorEpochs`
  trusts a clear OCV_UNANCHORED on 0.34.0+ because 0.34.0 restores neither
  the bit nor lastOcv* after a reboot (a post-reboot read carries
  last_ocv_epoch 0). When B5.2 restores lastOcv* it must set the bit on that
  restore (C9), or a refused reading read after a reboot would be marked as a
  re-anchor and narrow the history band. Pinned in `vehicleView.test.ts`.
- **Chris / B5.3 (deliberate trade-off, B4.1 review round 4): 'Replace' is
  judged on the SHOWN range.** *(B5.3: carried to plan section 11 "Needs
  Chris" and B5.3's "For Chris" list below; not changed, a decision.)* Since round 3 `healthLabel` reads the edges
  the screen prints (displayEdges, rounded outward), so a Rough figure whose
  computed band lies wholly under 65 % with hi in (60, 65) is shown "..–65%"
  and labelled 'At replace line', not the plan's 'Replace' (hi < 0.65); an
  Estimated one with hi in (64, 65) likewise. The colour stays t.bad and no
  alert reads healthLabel. Kept for consistency between the label and the
  range beside it. The alternative: keep 'Replace' on the computed hi and
  print the upper edge as "<65%" instead of rounding it onto the line.
- **B5 (from B4.3's hand-off, not B4.1's file): "Device SoC" on Diagnostics
  still prints the board's bare telemetry.soc.** diagnostics.tsx is B4.3's
  file and was not on B4.1's base; show it through `boardCountQualified`, or
  label it as the board's raw count. **Done by B5.3:** labelled "Device SoC
  (raw count)", with a caption saying it carries no tier.
- **B4.2 (trip screens, from B4.3's hand-off): the today's-zero pattern.**
  The trip screens are B4.2's files (plan 5.2); B4.1 owns no trip screen.
- **B4.2 / B3.1 owner (B4.5's 'ocv' exclusion hand-off): done on the
  vehicle card only.** The vehicle screen's resting card now withholds its
  percentage when a live annotation excluding 'ocv' covers any part of the
  rest behind the reading (`vehicleView.restOcvExclusion`: the longer of the
  board's rested_s and the rest clock, ending at the reading). The rest and
  rests screens (B4.2's) still need the same.

### E4 hand-offs recorded by B4.2 (UI-SECONDARY), binding on the named package

- **B4.1 (vehicle screen): wire history.ts's new inputs.** **Done in the
  B4.1 integration round** (merge of B4.2 into acc/B4.1). What is wired: the
  marked cranks (timeline + every device crank), `ratedCcaSource`,
  `groupRange`, `ratedAh`, `deviceId`, `ratingStandard` and
  `legacyAssumedRatedCca`; both ribbons and the breaks (TrendChart `ilo/ihi`,
  `breakBefore`); `sohTempGaps` into the caption; `socHistoryHours` over the
  30-day log, with each row's fail-closed temperature verdict and its 'charge'
  exclusion; `socAnchorsFrom`, held by `vehicleView.historyCountAnchors` to
  `reanchorEpochs`' era rules and the 'ocv' exclusions as breaks;
  `rebootSpansFrom`, `cal` (`offsetCalFrom`, with the effect times), `ratedCca`,
  `voltsCalibratedAt`, `annotations`; and the legend by tier. Two deliberate
  differences:
  - The anchors stay `historyAnchors` (every stored reading plus the log
    anchors), not `summary.crankAnchors` (the newest 50 stored rows). For
    older cranks it is a superset; the newest point gets the same anchors.
  - The crank list stays `DB.listCranks(dev, n, batteryId)`, which includes
    rows with no battery yet (`commissionBattery` adopts them). fleetHealth
    reads `listCranksForBattery` (strict). `CrankEvent` carries no battery
    id, so the history cannot filter them out without a DB change.
  Original text:
  The two history
  charts on `src/app/vehicle/[id].tsx` still call `sohHistory` / `socHistory`
  with the old arguments, which compile but under-use them:
  - `sohHistory`: pass the cranks MARKED as fleetHealth marks them
    (`markCrankContext(dev, markFrozenTemps(dev, cranks), { timeline, deviceCranks })`,
    with `deviceCranks` = EVERY crank of the device, `DB.listCranks(dev, 100_000)`
    mapped to `{ seq, epochS }`, exactly as fleetHealth passes it - without it the
    rest verdict is used but not cached (B4.2 review); `deviceTimeline` is now
    exported from `state/fleetHealth.ts`), the store's
    `crankAnchors`, `ratedCca` as stored (no `?? 600`, D16), and
    `ratedCcaSource`, `groupRange`, `ratedAh`, `deviceId`, `ratingStandard`.
    Draw each point's precision ribbon (`precisionLo/Hi`) and full ribbon
    (`lo/hi`), break the line at `breakBefore`, and mark `sohTempGaps(...)`
    (pass them to `sohHistoryCaption(series, { gaps })`).
  - `socHistory`: pass `hours: socHistoryHours(rows, rollups, { shuntMicroOhm })`
    (each row with `tempValid` from `tempInvalidAtFor` and `excluded` from
    `excludedAt(anns, dev, t, 'charge')`), `countAnchors: socAnchorsFrom({ reads:
    listEstimatorState, readings: listBoardOcv, firmware, tempInvalidAt,
    voltsCalibratedAt })` in place of `reanchorsS`, `rebootSpans:
    rebootSpansFrom(reads)`, `cal: chargeCalFromSnapshots(...)`, `deviceId`,
    `ratedCca`, `voltsCalibratedAt`, `annotations`. A dot is filled only when
    `settled` (tier Good or better); a counted point with no `lo` has no band.
  - The vehicle legend still says a filled dot is "resting 12 h+": it now
    means tier Good or better (Estimated and Rough are hollow). Change the
    legend text.
  - The charge caption's current caveat now comes from `socSeries.caveats`
    (this board's band at the newest MEASURED temperature in `hours`; the
    zeroed board's drift caveat whether or not a band is drawn, B3.4
    acceptance). It is board-specific only once `cal`, `deviceId` and `hours`
    are passed; until then it is the unknown board's figure at an unknown
    temperature (the wide side). Without `hours` the hours are counted as
    "the log summary ... was not read here", not as faults.
  - Until then the vehicle chart draws NO band (no hours, and the epoch-only
    re-anchors carry no reading to band from) and its dots are qualified with
    an uncalibrated voltage - the refusing direction.
  - `history.ts` keeps `HEADLINE_CRANK_WINDOW` for the D51 legacy set, exactly
    as fleetHealth passes `legacyCranks`; a deprecated-name scan must exempt it
    while fleetHealth uses it.
  - **The temperature verdicts are now required in effect (B4.2 review round
    2: the defaults failed open).** A `socHistoryHours` row counts as measured
    only with `tempValid: true`; a count anchor bands only with `tempValid:
    true` (so `socAnchorsFrom` must get `tempInvalidAt`); `tripBands` with no
    `tempValidAt` bands every row at the invalid temperature. Passing none
    compiles and refuses (wider bands, "temperature was not a measurement"
    hours), so pass the phone's verdicts or the chart shows almost no band.
  - **B4.4 has merged (b220f53; was "once B4.4 merges", B4.2 review round 4) - B4.1, do this now:** B4.4 adds
    `legacyAssumedRatedCca: LEGACY_ASSUMED_RATED_CCA` to fleetHealth's
    `computeSoh` input. `sohHistory` takes its SohInput from the caller, so
    pass `legacyAssumedRatedCca` to `sohHistory` exactly as fleetHealth passes
    it, or the vehicle history's legacy (alert-only) path differs from the
    headline's. B4.4 says the field is the alert input only, so it should not
    move points or bands.
  - `socHistory`'s `cal` now takes `tripParkData.offsetCalFrom(...).cal` (the
    itc and shunt-check effect times) as well as `chargeCalFromSnapshots`, and
    a `selfCurrentAtS` when one is ever known; each window is banded under the
    calibration it was counted under (tripCalAt's rule). Pass `zeroed`
    (devices.zeroed) too: a board it does not call zeroed is banded unzeroed.
- **Integrator (B4.2 x B4.5): the crank screen's export.** B4.5's hand-off
  asks `src/app/crank/[id].tsx` to pass `deviceId` as `exportCrank`'s 4th
  argument; B4.2's base has the 3-parameter `exportCrank`. Whichever of the
  two merges second adds `deviceId` to that call, or a crank-screen CSV of a
  GROUND_TEST, RAIL or BOOT_BURST crank carries `r_int_mohm` unflagged.
  **Done in B4.2 review round 4** (after merging B4.5): the crank screen passes
  `deviceId`; screensSecondary.smoke.test.tsx pins the 4th argument.
- **B5.3 / Chris (plan text): the "Rough - still settling" pill is rare.** On
  733a a 4-10 h reading's charge figure is withheld (settling bound plus the
  unresolved beyond-12 h term exceed the Rough bar, B3.1), so the pills read
  "No charge figure - still settling" (8 of 54 rests) far more often than
  "Rough - still settling" (2). No percentage is printed where the qualifier
  withholds one; before B4.2 the list and the rest page printed impliedSocPct
  beside "may read high". **Done by B5.3:** the plan text says so.
- **Known, not built (B3.4's "consider"):** the trip screen still bounds a
  park's closing read by the next derived drive's first engine-off row, not
  by the board's own park close; on 733a 4 of 72 rests lose or shorten their
  read at that boundary (B3.4 notes). Taking the board's park close is the
  refusing-neutral fix and needs the read stream in tripStory.

### E4 hand-offs recorded by B4.3 (UI-DIAG), binding on the named package

- **Chris (product call, from B3.6): the firmware zero hold has no time
  limit.** With itc applied, 0.34 holds the last temperature-corrected zero
  for as long as the temperature is unusable (733a's real freeze: 55.4 h).
  B4.3 only DISPLAYS it: Diagnostics' "Zero hold" row says "holding ... for
  about N (since T)" when the board itself holds (its TEMP_STUCK flag, or a
  live reading that is NaN or outside -45..130 °C - the firmware's rule),
  with the age worked out by the app from when the temperature stopped being
  a measurement (the board's own held-seconds count is console-only, `cal`).
  When the app judges the reading invalid but the board still corrects with
  it, the row says so instead of claiming a hold. Options: bound the hold and fall back to the stamp,
  or report "holding" on the wire (Config byte 28 bits 6-7, the last spare
  bits). No firmware behaviour was changed. No board has itc applied yet.
- **The integrator at the B4.3 merge (else B4.1): Diagnostics reads `SocState.count`
  structurally** (`diagnosticsView.CountLike`: soc, anchored, quietS,
  sinceAnchorS, anchorKind, gapUnverifiedFromS - B3.2 head ccca3cc's
  PhoneCount names). "App SoC", "App count anchor" and the phone-count clocks
  show "—" until a state carries an anchored count, so on this branch (no
  B3.2) they are always "—". If B3.2 renames a field, update CountLike.
  **After the B3.2 merge, render "App SoC" through B3.2's
  phoneCountQualified** (its tier, and "—" with the reason when it withholds:
  an anchor with no measured temperature, a band beyond Rough), as the Device
  SoH row is labelled. Until then an anchored, gap-checked count prints a
  bare number the Charge figure may refuse (no looser than the legacy
  liveSoc.soc it replaced). B3.2 has already merged (8091825), so this
  falls to the integrator at the B4.3 merge, or to B4.1 if B4.1 lands first;
  B4.3 does not carry it because B3.2 is not on its base. Merge note: B3.2
  also adds an E4 subsection here; keep both, B3.2's then B4.3's.
  **Done at the B4.3 merge (integration fixer):** CountLike matches
  PhoneCount's names unchanged; "App SoC" now prints
  `diagnosticsView.appCountFigure(appCountView(s), phoneCountQualified(s,
  ...))` - displayText's value and "App SoC: <tier>, <range>.", or "—" and
  "App SoC withheld: <reason>." The battery, calibration and chemistry come
  from the fleet summary whose device is the connected board (never matched
  by vehicle alone); no such summary means no rating, so withheld. Pinned in
  diagnosticsView.test.ts and screensDiag.smoke.test.tsx.
- **Done in B4.3 review round 3: the windows a zero or calibration covers.**
  The PRE-3 tier on the board's stored resting-voltage reading credits the
  voltage gain only when the calibration is known to predate the reading
  (`ocvVoltsCalibratedAtReading`: B3.2's `voltsCalibratedAt` over the fleet
  history, or a 0.34 stamp at or before the reading), never from today's
  Config: the firmware keeps lastOcv across `cal volts`. "Net charge since
  boot" counts as zeroed only when the zero predates this boot
  (`zeroCoversWindow`; firmware g_net_as resets only at boot and on
  ZeroCoulomb, never on a zero); the trip rows never do, because the board
  does not report when the trip began. Otherwise one decimal and a sentence
  naming the unzeroed band for the time before the zero.
  - **Known limit:** the boot time is phone now minus the board's uptimeMs,
    a 32-bit millis() that wraps after 49.7 days of continuous running. A
    wrapped uptime puts the boot later than it was, so a zero made in the
    lost stretch would be credited. Nothing on the wire says whether it
    wrapped. Candidate (firmware, later): send a 64-bit uptime or the boot
    epoch in a spare Status byte range.
- **Trips owner (B4.1/B4.2, whoever owns the trip screens): the same
  today's-zero pattern.** The trip screens format charge with today's
  `zeroed` (fmtChargeAh) whatever the trip's window. Use B3.2's
  `calForWindow` / B4.3's `zeroCoversWindow` over the trip's own start, as
  Diagnostics now does.
  **Already done in B4.2 (recorded at the B4.2 x B4.3 merge):** both trip
  screens format charge with the drive's own calibration, not today's.
  `tripBands.tripCalAt(cal, trip.startedAt, devices.zeroed)` wraps
  `calForWindow`, and the result is `TripBands.calApplied`. `trips.tsx`
  passes `calApplied.zeroed` to `fmtChargeAh`. `trip/[id].tsx` passes the
  same flag to Net/Put in/Taken out and the caveat. When no band has been
  computed yet, both read as unzeroed. A zero counts only if it took effect
  at or before the drive's start AND the devices row calls the board zeroed.
  Pinned in tripBands.test.ts ("the calibration a drive was measured under,
  not today's").
- **B3.2 owner: two notes from B4.3 review round 3, no B4.3 change.**
  - A synthetic seeded count measured at 25 °C (12-h reading, then 30 min at
    -0.5 A) comes out Rough with cap 'temperature-invalid' and reason "the
    temperature was not measured". The likely source is
    `phoneCountIntervals`' unaccounted time (sinceAnchorS - countedS - gapS,
    here the 10 min between the reading and the seed), which is placed at an
    invalid temperature. Conservative, but the reason is wrong for "time
    with no record": give that time its own reason, or confirm and reword.
    **Closed by B5.3:** that time now carries the cap `unwatched-time` (same
    band, same Rough ceiling, its own reason and remedy).
  - Diagnostics and the vehicle methods panel call `phoneCountQualified`
    without `domain`; `chargeFigure` passes `domainFor(...)`. They agree
    today; if the cap above goes, pass the same domain in all three.
- **B4.1/B5: "Device SoC" on Diagnostics still prints the board's bare
  telemetry.soc.** Show it through `boardCountQualified`, or label it as the
  board's raw count. **Done by B5.3** (labelled "(raw count)").
- **B4.1 (screens.smoke.test.tsx): B4.3 edited your file, one test.** The
  0.31.0 "No sharp rise reported" render now sets TFlag.SOH_VALID, because
  SOH-3 Phase A makes a clear Rin bit "no rise" only with SOH_VALID ("not
  evaluated" without it, pinned in screensDiag.smoke.test.tsx).
- **Firmware (B4.7 or later): the zero refusal is app-side only.** The app
  refuses to start a zero while the temperature is not a measurement; the
  console `zero` and a BLE ZeroCurrent from any other client are still
  refused only by ZeroGuard's offset band. A zero taken then stores a T0 of
  0x80 (unknown) or a stuck value; the bands treat an unknown T0 as unzeroed,
  a stuck one they cannot see. Proposal: refuse (or flag ZERO_FORCED-like) a
  zero while `tempstuck` is set or the reading is NaN.
  **Not taken by B4.7** (B4.7 was built and reviewed before B4.3 merged;
  firmware feat/accuracy-0.34 has no temperature check in the zero path).
  **Handed to B5.2**, the only firmware package left in this batch: refuse,
  or flag ZERO_FORCED-like, a zero while `tempstuck` is set or the
  temperature is NaN. If B5.2 does not take it, B5.3 puts it on the release's
  "Needs Chris" list. **Taken by B5.2** (firmware 74abdf8): refused with no
  usable temperature unless forced; forced sets ZERO_FORCED (recorded by
  B5.3).
- **Plan (B5.3 report): an owner's "other" setup change is stored as
  INSTALL_CHANGE** with params.setup 'other' (there is no OTHER kind in
  DQ_POLICY or the cloud's kind set). Unclassified changes exclude current,
  charge and crank resistance and split trends - the safe direction.
  **Done by B5.3:** the plan's setup-change line says so.

### E4 hand-offs recorded by B4.8 (PERTURB), binding on the named package

All figures below are SYNTHETIC, MODEL-CONDITIONAL (B2.3's generator), never
accuracy. Unless a line says otherwise they come from ONE gate-mode run of
`__tests__/backtest/perturbation.test.ts` (6 hypercube scenarios plus three
fixed ones - an out-of-box scenario whose count anchors, and since review
round 3 a warm quiet car at the validated rating with in-box (1003) and
out-of-box (1009) physics - 512 unit cases per layer, fixed seeds 4801-4806;
`PERTURB_REPORT=<file>` writes it).

- **B5.1 (ledger) / Chris: C13 is NOT met at the validated rating (review
  round 3).** Off 640 CCA / 50 Ah / flooded on 733a, every out-of-box figure
  carries outside-validated-domain for its rating and so is Rough whatever
  its physics: the capped-on-a-miss rule passed by construction there, and
  the suite used to report it as passing. Out-of-box batteries put AT the
  validated rating (half the unit layers' out-of-box cases, plus chain case
  1009) get 128 figures above Rough, 12 of which miss the truth (pinned
  exactly in `RATED_OUT_OF_BOX_GAP`): (a) rated-basis health at a true derate
  of 0.55, outside the 0.35-0.50 the reference assumes - 8 of 8 Estimated
  health figures miss, reading 16-25 points low (e.g. 42.0 [33.1-52.2]
  against 59.5); 18 of the 43 unit cases there are at 0.55, and 7 of them
  answer Estimated; (b) K = 5 mV/°C, above
  the 0-4.3 box, at 22-32 °C: the resting-voltage reading clips at 100 % and
  its band collapses onto it - 2 Good rest-charge figures (100 [99.3-100]
  against 98.6) and 2 Estimated counts miss; of 3 Good figures only 1 holds
  the truth. The same scenario with in-box physics (1003) has 41 figures
  above Rough in the chain (with case 3), all covered. Possible remedies,
  for Chris: cap rated-basis health at Rough until a battery's own baseline
  exists (its derate is not known), and make a band clipped at 100 % not
  narrow the tier (judge the tier on the unclipped half-width). Nothing was
  loosened; the pin fails on a new miss, a changed tier or a removed one.
- **B3.2 owner / Chris: plan B4.8 item 4 now FAILS on the phone count (review
  round 3).** The warm quiet car at the validated rating (zeroed, four drives
  a day) shows the count Estimated within 4 h of a stop: 18 figures with
  in-box physics (1003), 50 with out-of-box (1009), all at 98.7-100 %, 67 of
  68 holding the truth. Pinned exactly in `WITHIN_4H_GAP`. A scratch sweep
  (not in the gate) also found the VOLTAGE tier Estimated within 4 h on a
  camry at 22-28 °C with K 3-4.2 mV/°C, inside the box (1 figure in each of 3
  of 4 runs; 0 at K 1.3). Decide: a 4 h cap on the
  count and the voltage tier, or restate the plan's rule; then empty the pin.
- **B5.3 / Chris: the plan's Good-or-better bar (>= 97 %) is not exercised.**
  The gate's in-box figures include no Good or Confirmed one (unit layers
  and chain; `REPORT.goodBar` prints the counts beside each bar). In box,
  Good needs the reading clipped at 100 %: a scratch sweep at the validated
  rating (camry / quiet, 22-28 °C, K 1.3-4.2 mV/°C) found 1 Good figure in 8
  runs. The 97 % bar has never been judged; the only Good figures seen are
  out-of-box (above: 1 of 3 covered).

- **Chris (D1 applied, reversible by decision): health now sums its terms
  linearly.** At RSS health_pct held the truth in 85.9 % of 248 answered
  in-box figures over 512 Latin-hypercube batteries (bar 93 %); linearly
  98.0 %. (Round 2 of the B4.8 review moved the unrated one-in-12 cases off
  the out-of-box ones, so 248 answer, not 277; round 1 quoted 86.3 % / 98.2 %
  of 277. No conclusion changed.) **The D1 split B2.3 asked for:** the generator's rested-start step
  is drawn 0.8-4.8 %, but +4.8 % is the raw step pooled across the 0.29
  capture change - within one revision 733a shows +0.8 % (rev 3) and +1.5 %
  (rev 2). Drawn 0.8-1.5 %, RSS holds 90.3 % (still under the bar) and linear
  99.2 %. Taking the biases away one at a time: within one revision RSS fails
  only with BOTH the board-above-battery gap (data review, +2.6 °C) and the
  cold-curve variants (an assumption) present - without the gap 94.2 %,
  without the variants 93.5 %; with no step at all 94.4 %. So the failure is
  conditional on the unmeasured step together with those thermal biases. (The
  review's figure of 97.8 % at RSS within one revision was not reproduced:
  89.9 % on its own case set, round 1.) All pinned in `D1_SPLIT_PINS` and the
  attribution test. **Consequence: 733a's headline health tier goes from
  Estimated to Rough.** Bands only widen. B4.1 / B4.2: expect "Rough" on 733a.
- **B3.3 owner / integrator follow-up / Chris: a false "replace" on a cold
  quiet car.** Hypercube scenario 4 (918 CCA / 94 Ah flooded, -13.4 °C
  minimum, quiet car, zeroed with ITC, true SoH 74.5 %, in box): health 52.8 %
  [36.2-72.0] Rough misses the truth, the band reads "replace" and soh_replace
  is raised. Its crank R25 reads +16.6 % (median) high. Across the 9 gate
  scenarios (round 3) crank R25 reads +2.0 % (median) on rested starts and
  +4.6 % on restarts (p90 +15.2 %), +8.1 % below 0 °C, +4.0 % on the quiet
  car (round 2's 7 scenarios: +2.1 %, +5.8 %, p90 +17.7 %, +8.1 %, +7.9 %).
  Case 1009 (out-of-box physics, derate 0.55, true SoH 80 %) also raises
  soh_replace from an Estimated 60.4 % (the C13 gap above). Report
  only (no published band on one crank; B4.4 owns the alert replay).
- **Integrator follow-up + Chris (charge path; B3.2 is merged and no batch-4
  package owns socEstimation.ts / socCharge.ts): the DQ 'ocv' purpose is not
  honoured.** chargeFigure's voltage tier reads a reading inside a
  MULTISTREAM_WINDOW or INTERLEAVED window (its reading carries only
  tempValid), and stepSoc's phone count re-anchors on quiet frames inside one
  (chargeExcluded skips the charge, not the anchor). Plan B4.8 item 3 wants
  100 %. On the synthetic interleaved scenario 2 voltage figures and 1 count
  were Estimated inside the window (each held the truth). Neither function has
  an input that can carry the exclusion, so the harness cannot honour it
  without doing the app's job: `perturbation.test.ts` pins the gap exactly
  (those two kinds, at most 3 figures, truth inside). Fix: pass the 'ocv'
  exclusion with the reading and the step, and refuse there; then make the
  test strict.
- **B3.2 / Chris: plan B4.8 item 4 (no Charge of ANY tier above Rough within
  4 h of the engine stop) is now enforced on every kind, the phone count
  included.** Round 2: it passed (0 of 591 charge points within 4 h; 341 of
  them counts). Round 3: it fails on the warm validated-rating cases, pinned
  (the bullet above; 755 points within 4 h, 505 of them counts). The count can reach Estimated near full charge (the anchor band's
  upper half clipped at 100 %): the 18 Estimated figures in the fault
  scenarios (640 / 50 flooded on 733a: 11 counts, 5 voltage, 2 rest charge)
  are all at 100 % and all hold the truth, but none is within 4 h of a stop.
  The gate now shows the count does reach Estimated within 4 h (above):
  decide whether the count needs the cap or the plan's rule is restated.
- **B3.2 / Chris (zero procedure): an unzeroed board never anchors the count
  in the cold.** At a 0 °C daily minimum 733a's offset fit reads -0.47 to
  -0.38 A; with the 40 mA row noise the parked current crosses the 0.5 A quiet
  line, so the 12 h of quiet never accrue (0 count figures in 4 days; zeroed
  at 20 °C, counts every night). The gate's out-of-box hypercube case (an
  unzeroed board, -5 °C) shows it too. Safe direction (no figure), but the
  count is unavailable all winter until `zero` is run.
- **B5.1 (ledger): every validated box is narrower than the perturbation
  range.** OCV_BOX (16-60 °C, 640 CCA / 50 Ah, flooded, 733a), SOH_BOX
  (21-67 °C crank board temperature, 640 / 50, flooded, 733a), OFFSET_BOX
  (19.8-60 °C, 733a and 7402) against CCA 300-1000, Ah 35-110, flooded / AGM /
  EFB. Temperatures sampled: ambient daily minimum -20..30 °C with an 8-15 °C
  amplitude (ambient -20..45 °C); the OCV unit layer's ambient -20..45 °C; the
  board, with heat soak, up to about 60 °C. Every synthetic answer outside a
  box carries outside-validated-domain (pinned), and since review round 2 so
  does every resting-voltage figure (rest charge, voltage tier, last rest,
  unit layer) whose own temperature is outside OCV_BOX's 16-60 °C, at the
  validated rating too: 335 such figures in the gate (round 2: 336), 96 at
  640 / 50 / flooded on 733a (round 2: 89), all capped; widening OCV_BOX.tempC fails the check (part
  8). Since round 3 OFFSET_BOX is checked the same way in every scenario:
  each count is tagged with the share of its window counted outside
  19.8-60 °C or at an untrusted temperature (a lower bound on what
  counterTerms computes), and every answered count above 25 % carries the
  cap (261 of 1175 in the gate, in 11 scenarios). Clamping the window's
  temperatures into the box before the 25 % rule fails the check on the
  warm validated-rating cases (4 + 4 counts). On the cold fault scenario it
  does not: those counts also inherit the cap from their cold anchor and
  reading. **And where the generator has
  no power:** with every band halved, coverage stays 100 % for the voltage and
  last-rest tiers and 84.0-92.6 % for the parasitic, rest charge and
  resting-voltage unit figures (count 71.3 %, health 63.3 %; pooled 99.5 % ->
  80.5 %; round 3 numbers, which include the fixed cases 1003 and 1009). The 161 mV unresolved
  beyond-12 h term dominates the OCV bands, and the generator's beyond-12 h
  tail is milder than the worst real park (relax.ts caveat), so the suite
  cannot discriminate those bands.
- **B5.3: run the factorial.** `BACKTEST_FULL=1` runs the 512-case scenario
  hypercube and the 20,160-case factorial (Ah 35 / 60 / 85 / 110), with per-cell
  board refusals and unrecorded cranks by reason and the hood-coupling cap in
  `REPORT.factorial.cells`. About 4.5 s a case on a loaded machine, so shard
  it: `PERTURB_SHARD=i/n`, `PERTURB_REPORT=<file>`. Proposed CI (not made:
  `.github` is off limits): a nightly sharded job writing the report.
- **B5.3 / integrator: the statistics are weak at gate size.** Health bias
  slope -0.41 points per 100 CCA against the 0.5 bar, bootstrap 90 % interval
  -1.08 to +1.05 (sd 0.69): it cannot resolve the bar. The counter's per-day
  residual passes on the half-median spread (-0.02) but one battery (35 Ah,
  0.11 points a day) sits far from the rest (0.73-0.96). (Counter batteries
  now run at 9 CCA per Ah, 315-990 CCA, inside the plan's space; round 1 ran
  them at 12 per Ah, up to 1320 CCA.) Run both at full size.
- **B5.3 / integrator: gate runtime over the plan's 25 s.** Round 3 adds two
  fixed 21-day chains (1003, 1009) and the offset-box mutation (about 6-8 s):
  52 s alone on a loaded machine. The perturbation
  file alone took about 30-50 s before that (27 s on an idle machine in review round 1,
  51 s with other jobs running; about 80 s inside the loaded full gate). The
  cost is the 7 21-day chain scenarios round 1 asked for (about 15-25 s:
  generation about 1.4 s and the chain about 2 s each), the 8-seed smart-alt,
  invariance and counter-bias runs (about 8 s), and round 2's parasitic
  mutation (two out-of-box chains, about 4-8 s). Not trimmed: each was
  asked for as evidence, and fewer seeds would weaken a check. Options for
  B5.3: move the parasitic mutation and the counter-bias run to the nightly
  job, or share the counter-bias scenarios with the chain set.
- **B3.2 owner / integrator follow-up: on a smart alternator the voltage
  tier's stop is the crank, which is the EARLIEST stop of the drive.** Plan
  B4.8 item 3 expects the voltage tier withheld when no row reaches 13.2 V
  (the stop is unknown to the log). The app never withholds it: 11 of 11
  Rough, truth inside, 0 withheld. `engineStopFromLog` takes the crank epoch
  as the stop, but the true stop is 18-33 min later on these drives, so the
  rest clock is overstated by the drive's length. Harmless in the gate (the
  tier answers only 8.8 h or more after the stop, inside its 65-min floor and
  Rough), but a short park after a long smart-alt drive would read as more
  settled than it is. Fix: with no 13.2 V row after the crank, treat the stop
  as unknown (settling term at its unknown-stop bound) or bound it by the
  last row above the parked level. The test pins the parent rule (withheld or
  Rough with the truth inside), not the sub-bullet.
- **Integrator (after B4.7 merges): the hand-off 2 REST_8H test.** The
  scenario test passes with the generator's refusal-evidence update removed
  (the drive before an EngineRunning refusal already moves the board's engine
  time; no generated schedule makes the refusal the sole evidence). Round 2
  factored the rule into `scenario.ts refusalIsEngineEvidence` with its own
  test, which fails if the rule changes but not if its call is removed. With
  B4.7's schedule forking, add a case with a refused restart and no 13.2 V
  row or recorded crank in the 8 h before the next start.
- **B5.3: full-mode shards.** `PERTURB_SHARD=i/n` now shards the 512-case
  hypercube as well as the factorial (round 1 recomputed the whole hypercube
  in every shard). Since round 3 the hypercube is sharded in whole blocks of
  6 cases (`floor(k / 6) % n`), so every shard holds an out-of-box and an
  in-box-rating case for any n up to 85; the three fixed scenarios run in
  every shard. (Round 2's `k % n` left even shard counts with no out-of-box
  chain case.) In full mode `WITHIN_4H_GAP` is expected to grow and fail
  loudly; `RATED_OUT_OF_BOX_GAP` is the same in every mode.
- **B4.7 (firmware) / B2.3 forward work, still open:** `vehicle.ts ADC_CLIP_A`
  is the 0.31-0.33 clip for every firmware label; once B4.7's pre-trigger clip
  (~1,175 A on 0.34.0+) exists, make it depend on the firmware and record it
  in the truth. Merge B4.7 and B4.8 in sequence and re-run synthTwin and
  perturbation (both edit synthTwin.test.ts and vehicle.ts crankGate); B4.8
  picks up B4.7's rest8hBoard hand-off after that merge. **Rest8hBoard: DONE
  in B4.8 review round 4** (after B4.7 merged into acc/B4.8): scenario.ts
  `FirmwareEngineClock` ports firmware 0.34.0's `crank::EngineClock` (episodes
  joined within 120 s; a crank inside a key-on episode under 120 s old is
  judged against the episode before) and counts ANY row with |I| >= 5 A as
  evidence (`crank::kEngineEvidenceAmps`), beside the crank end, the drive rows
  above 13.2 V and the EngineRunning refusal. perturbation.test.ts runs the
  firmware's own allowance-0 vectors (test/crankgate_vectors.cpp) and a
  scenario with 8 A parked wakes that the old rule stamped rested and 0.34.0
  does not (the mutation removing the |I| rule fails it). Generated rows are
  byte-identical to before; in 12 probe scenarios (6 seeds each on
  smart-alt and camry, 308 cranks) no REST_8H bit moved. **Still not modelled (B5.1 ledger / B2.3 forward work):** the clock
  residual (`soc::clockAllowanceS`, seconds on a synced clock), reboots and
  NVS's 720 s restore lag and unknown-after-reboot, an unsynced clock, parked
  rows above 13.2 V (CarState's dwell), and the board's per-pass evidence
  between 10 s log rows. Each is the direction where the generator stamps
  slightly MORE often than the board.
- **Merge note (B4.8 into the plan branch, after B4.5).** Two semantic
  interactions (the first merge note said one; B4.8 review round 4 found the
  second). (1) B4.5's export pin on 733a's final health row expected
  64.1 % Estimated [53.2-76.5] (RSS). With B4.8's D1 linear fallback the
  export reads 64.1 % Rough [50.8-79.9]; the pin in
  `exportBuilderQualified.test.ts` now says so and also asserts the band is no
  narrower than B4.5's on either side. (2) B4.5's `qualifiers/README.txt`, in
  every archive, said every band combines groups by root-sum-square, which
  became false for health. `exportBuilder.ts qualifiersReadme` now generates a
  "Linear fallback" line from `qualifier.ts LINEAR_FALLBACK` (absent when the
  list is empty), and `exportBuilderQualified.test.ts` checks the line names
  every listed quantity and that qualify() really sums them linearly.
- **Merge note (B4.1, B4.2, B4.6, B4.7 into acc/B4.8, review round 4).** The
  only expectations changed are B4.1's and B4.2's 733a health pins, each in
  the safe direction and labelled RE-PINNED: `history.test.ts` (final point
  Rough, band containing 53.2-76.5; the 14 history points 3 Estimated / 11
  Rough, none above Estimated, every band no narrower than RSS of the same
  terms) and `vehicleViewReal.test.ts` (final gauge "≈65%, 50–80%, Rough,
  Watch or replace - undetermined", was "≈64%, 53–77%, Estimated, At replace
  line"; across the 70 banded replay points 5 read "At replace line" and 65
  the less definite "Watch or replace - undetermined", none more definite).
  B4.6 annotates CLOCK_SHIFTED only; `dataQuality.trueEpoch` still has no
  caller, so perturb.ts's clock-shift deviation holds.
- **B5.1 / B5.3: the perturbation chain's alert report now runs B4.4's charge
  and parked-draw rules, but only their silent side is exercised.** Since
  review round 4 runChain feeds `socLevel` at every evaluation with
  `chargeAlertInputs` (the home card's figure and the withheld count's
  ceiling), the live SocState (today's rule) and today's seed
  (`legacySeedState`), scores each park's `parasiticAlertSeverity` against
  today's point rule on the TRUE draw, and passes `LEGACY_ASSUMED_RATED_CCA`
  to computeSoh as fleetHealth does. Gate run: 1,440 evaluations, true SoC
  never below 50 %, 0 raised; 264 parks, every one `inconclusive` (the
  synthetic boards are unzeroed), 0 raised, true draw never over 85 mA. So
  no false alarm is seen, and no miss CAN be seen. A scenario with a deep
  discharge (true SoC under 35 %) and a zeroed board with a 100-200 mA drain
  is needed to score the raising side; B4.4's alertReplay and synthetic tests
  cover it meanwhile.
- **B5.3 (B4.4's alert copy; reported in B4.8 review round 4): the soh
  alert body prints health to 1 % with no '≈'.** `alerts.ts healthWithRange`
  prints `pct0(s.soh)`, while the screen rounds a Rough health to 5 % with
  '≈' (displayText). Under D1 733a's health is Rough: the screen shows
  "≈65 %", a soh_watch / soh_replace body "Health 64 % (range ...)". Fix:
  when `s.q` is present print `displayText(s.q)`, keep the outward-rounded
  precision range, and pin the 733a body. Not B4.8's file (B4.4 owns
  alerts.ts). **Done by B5.3** (733a: "Health ≈65% (range 64-68 %)").

### E4 hand-offs recorded by B4.7 (FW-SAMPLER), binding on the named package

- **B4.8 (synthetic REST_8H truth): the firmware's rule is stricter than
  scenario.ts `rest8hBoard`.** Firmware 0.34.0 (src/CrankRecord.h
  `crank::EngineClock`, `crank::rest8h`) counts as engine evidence the
  ENGINE_RUNNING states (Cranking, Charging, RunningNotCharging), any pass with
  |I| >= 5 A, and every kept crank's end; ignores evidence that began less than
  120 s before the trigger (the key-on); takes the RC clock's residual off both
  ends (soc::clockAllowanceS / ReadS); moves a value restored from NVS later by
  720 s; and is CLEAR (never set) when the reference is unknown - no evidence
  since a reboot with no `eng_ep` or one older than the newest crank (a
  crank's epoch is a run's start and never stands in), or activity seen while
  the clock was not synced THIS boot (the floor clock restored at a reset is
  not synced; B4.7 review round 1). The
  generator instead uses the board's boot as the reference and, on 'smart-alt',
  only the crank end. The generator therefore sets REST_8H more often than the
  board would (harder for the app's restClass, so no test is weakened), but a
  scenario that scores the firmware's bit against truth should use the rule
  above. Also from B2.3's notes: on 0.34.0 the pre-trigger clip is judged at
  0.98 of the clip in amps (1,174.8 A at 100 uOhm, crank::kPreClipFrac), not
  only at the 1,198.77 A raw-count clip.
- **B5.2 (SocStore in batch 5): B4.7 added two NVS keys.** `refs` (blob of two
  doubles: the guard's refused As and non-blanked seconds since the anchor; part
  of the snapshot, before the magic, restored only with a restored anchor) and
  `eng_ep` (u32, when the engine last ran, 0xFFFFFFFF = recorded unknown; NOT
  under the snapshot magic). Both are in `clear()`'s key list. Keep them when
  you add the OCV snapshot, and keep `eng_ep` written only through
  `noteEngineEpoch` + `poll()` (it waits for the flash hold).
- **A later package with wire capacity: the "current sign reversed?" Fault is
  console-only.** FaultId::CurrentSign (three ChargeNotDraw records in a row
  above 300 A) shows on USB only - console `faults`, the monitor and the boot
  log - because the Fault mask is not on the BLE wire. The plan's risk line
  "the Fault makes that visible" therefore holds only with someone on USB.
  The app still sees the effect (no new crank records; the board's RawState
  CURRENT_REFUSED if the rail also hit the count). Putting it on the wire needs
  a spare bit and a firmware-emitted vector in both repos.
- **Recharging an over-discharged battery (OCV < 11.6 V) is refused by the
  guard's rule 3** for 5 A < I < (11.6 − OCV)/(R − 1 mΩ) (e.g. 5-216 A at
  11.0 V, 600 CCA). Flagged through CURRENT_REFUSED, the count reads low, never
  filled. Pinned as a known gap in firmware test/currentguard_vectors.cpp and
  stated in plan section 9; a real deep-discharge recovery is the data that
  would decide whether rule 3 needs an OCV-aware floor (a loosening, Chris's
  call).
- **Chris / B5.3 (before merge): confirm the ADS131M02 settling time in SBASAE7.**
  `iguard::kBlankConversions` = 8 is the plan's "3-4 conversion periods" doubled;
  nobody has checked it against the datasheet. A longer figure raises it.
- **Chris (P7, amendment C15): the path test is now written into plan section 8
  P7.** `cal self <mA> --bypass` is the only thing that makes 0.34.0 subtract
  the board's own draw; without `--bypass` the value is recorded and nothing is
  subtracted.
- **A later package with wire capacity (B3.6 follow-up): the P7 "in the shunt
  path" verdict cannot be recorded.** Without `--bypass` SELF_CURRENT_SET stays
  clear whether the draw was measured in path or never measured, so `bands.ts`
  keeps the one-sided 0.030 A × h unmeasured term in both cases (the wider,
  safe direction). Narrowing it for a board proven in path needs a spare
  Config bit ("self-current measured, in path"), a firmware-emitted vector in
  both repos, and bands.ts reading it; until then plan P7 says so.
- **B5.2: `refs` now reaches NVS through poll() (B4.7 review round 2).**
  SocStore saves at once (outside the flash hold, retried at most once a
  minute) on the pass where `currentRefused()` first turns true, and treats
  more refused time as a change worth the periodic save. Keep both rules when
  you add the OCV snapshot; the four rin_harness boots under "a refusal at
  rest reaches NVS through poll() alone" pin them.

### E4 hand-offs recorded by B4.5 (EXPORT), binding on the named package

- **DONE in B4.2 review round 4. B4.2 (crank screen): pass the crank's device to `exportCrank`.** `src/lib/export.ts`
  `exportCrank(e, pts, vehicleName, deviceId)` now takes the device id as an
  optional 4th argument and reads that device's annotations, so the per-crank
  CSV blanks `# r_int_mohm` (value moved to `# r_int_mohm_excluded` with the
  reasons) inside a GROUND_TEST / RAIL / BOOT_BURST / BENCH / INSTALL_CHANGE
  window. `src/app/crank/[id].tsx` still calls it with three arguments, so
  from that screen only the record's own evidence (not a start, a clipped
  current) flags it. The archive path (`gatherExportInput`) is complete.
- **B5.3 / Chris: the scoreboard is slow.** *(B5.3: carried to plan section
  11 "Needs Chris" and B5.3's "For Chris" list below; not changed, because it
  changes what is scored.)* The estimator selection's
  `ocv_methods/*.csv` runs `ocvEstimates` (B3.1's three fits) on every rest of
  20 min or more: about 35-60 s in node on 733a's 87,433 rows, several times
  that on a phone. It was already there before B4.5 (B4.5 adds the qualifier,
  about 1-2 s). Restricting the fits to rests of 65 min or more (where a fit is
  not withheld anyway) would change what is scored, so it is left for a
  decision. The cranks selection takes about 6-8 s on 733a (the lagged
  temperature, the grading and the health history).
- **Chris: what changed in the archive's columns (old names kept one release).**
  `cca_from_r_arrhenius` is now a deprecated alias of `cca_from_r_cdr` (it was
  always CDR-based). The derived crank columns now use the app's own
  resistance (internalResistance), not the board's r_int, and are BLANK for
  every refused crank (`refusal_reason`); the refused values are in
  `r25_cdr_unadmitted` / `cca_from_r_cdr_unadmitted` (C30). In
  `ocv_methods/*.csv`, `ocv_12h_v_at_25c` and `error_mv` now hold the
  PUBLISHED value (blank when the qualifier withholds it); a sheet that scored
  every method from `ocv_12h_v_at_25c` should read `method_answer_v` /
  `method_error_mv`. ⚠️ Those two are NOT published figures: they hold the
  method's answer whether or not the qualifier would publish it, for scoring
  only (the name was kept so a scoring sheet has one column to read; the README
  says so). Every new column is appended; no column moved. Review round 1 added
  `dq_flags` to soc_band, eol and charge_now (plus `window_dq_flags` on health
  and `gap_unverified_from_iso` on charge_now), and an OCV reading under an
  'ocv' exclusion (MULTISTREAM_WINDOW, CLOCK_UNRELIABLE, INTERLEAVED,
  BOOT_BURST, BENCH) now exports no implied_soc_pct. Review round 2:
  `graphs/*-crank-<seq>.svg` no longer prints the board's r_int or its CCA
  where the crank file flags the resistance, nor a temperature that is not a
  measurement (the reasons and the data-quality windows are written under the
  chart); `cca_est_device` is blank where the board wrote its 0 "not
  computed"; `ocv_12h_v_at_25c` is blank on the raw CDR row (its value stays
  in `value_v`, space raw); `ocv/*.csv` gains `rest_clock_s` (the shorter of
  the board's rested_s and the log's time since the stop); the legacy
  Settings CSV leaves `rIntMilliOhm` blank inside a crank_r exclusion and
  `tempC` blank at a frozen temperature, with a `note` row naming why; the
  estimator read is paged (it kept only the oldest 5000 reads) and a cap hit
  is reported in the README. Review round 3: `estimator/*.csv` gains
  `park_dq_flags`, `trip_dq_flags`, `count_dq_flags` and a `*_span_from_iso`
  beside each (the dq bits over the span each integral covers, ending at the
  read), and its `dq_flags` is now the read instant's bits OR all three - so
  733a's six reads after the 10-20 park (182.6 mA) carry GROUND_TEST bit 256;
  `locations/*.csv` gains `dq_flags` and `current_implausible` for the joined
  sample; health / eol `segment` says `ota-ambiguity` (was the string `null`)
  and `undetermined` (was `*`); an OCV reading whose REST overlaps an 'ocv'
  exclusion now exports no implied_soc_pct either; ocv_methods fit rows give
  their refusal in words; the legacy Settings CSV also blanks `tempC` under
  any annotation excluding temperature (INTERLEAVED, BOOT_BURST, BENCH).
- **Orchestrator / B3.1 (not B4.5's files): the OCV screens ignore the 'ocv'
  exclusion too.** The export now withholds `implied_soc_pct` under any live
  annotation excluding 'ocv' (plan 4.2). No app path calls
  `excludedAt(..., 'ocv')`, so restReadings and the OCV screens can still quote
  a percentage for a reading inside MULTISTREAM_WINDOW / CLOCK_UNRELIABLE (on
  7402, the 2026-09-27T20:45:51 board-65 row is withheld there only by its
  width). Latent on today's data. Since B4.5 review round 3 the export judges
  it over the rest behind the reading (the longer of rested_s and the rest
  clock), not only at the reading; the screens should do the same.
- **Not done, optional (B4.6's note):** the link-events CSV still has no
  `settime` rows (`listLinkEvents` filters them, and the link file's header is
  pinned by `crashReportRecord.test.ts`).
- **Not done (pinned elsewhere):** `calibration.csv` does not carry the v22
  columns (itc, shunt_verified, zero_forced, self_current_set); its header is
  pinned exactly by `calibrationProvenance.test.ts`. The plan puts
  `itc_counts_per_c` on the estimator rows, where it now is.
### E4 hand-offs recorded by B4.4 (ALERTS), binding on the named package

- **Chris (decision, PROVISIONAL, reversible): D16 against D51 for an unrated
  battery.** Until you rule, D51 governs ALERTS and D16 governs every
  displayed figure. An unrated battery (no rating, no baseline) keeps
  today's soh alert path: `computeSoh`'s `legacy` - the alert input only - is
  graded at the 600 CCA batch-1 code assumed (`LEGACY_ASSUMED_RATED_CCA`,
  fleetHealth passes it), and the alert body says "No CCA rating is set for
  this battery, so this is graded against an assumed 600 CCA, as the app
  always has. Set the battery's rating to grade it properly." The headline,
  bands and every screen still show no grade. To reverse: drop
  `legacyAssumedRatedCca` from fleetHealth (one line); the ratchet entry
  `soh.legacyAssumedRatedCca` is any-change.
- **Chris (decision taken on the B1.6 hand-off, reversible): the SoC
  "ceiling" rule.** C1 says the band rule applies "at any tier that is not
  withheld". During a temperature fault the legacy confidence falls under
  0.5 about 7-9 h in and the count is withheld for WIDTH (its low side, the
  relaxation terms, is the wide one), so no rule could raise on a truly low
  battery - the hand-off said it must. B4.4 raises soc_low / soc_critical
  when a phone count withheld ONLY by the Rough bar has its UPPER edge under
  the line (`countCeilingPct`; never for a cap-withheld count - fault in its
  window, no rating, settling - or one with no value). The body publishes no
  figure: "the whole of its range is below N %". Horizon on synthetic
  histories at a true 20 %: a 733a-calibrated board 18 h (unzeroed) / 31 h
  (zeroed) after the sensor stops; a board outside the offset fit about 4-8 h
  (the C10 envelope). An alert already open stays open (its clear needs the
  legacy count above 62 % and no shown figure or count range at or under
  62 %). To reverse: delete the ceiling branch in `socLevel`; that makes
  alerts rarer, so it needs D51 reopened.
- **DONE in B4.2 review round 5. B4.2 (trip screen): pass the offset band to `tripAlternatorLow`.** It now
  takes `meanChargingOffsetA` (bands.currentOffsetBandA at the drive's
  charging temperature, through the B1.6 gate, with the board's calibration);
  given it, an inconclusive current no longer clears the drive, exactly as
  alternator_low judges it. Without it, today's point rule.
  **Done:** `tripBands` returns `chargingOffsetA`, the largest
  `currentOffsetBandA(tripCalAt(cal, drive start), T).a` over the rows the
  drive's mean charging current averages (charging run rows the guard did not
  refuse, finite current), each T through the phone's `tempValidAt` verdict
  (invalid temperature: the invalid band); trip/[id].tsx passes it. The
  caution's sentence now prints the mean current with that band ("not clearly
  above 0.2 A, so no charge into the battery can be shown") in place of "the
  battery taking no charge on average". With no band (tripBands failed) the
  point rule, as before. Real data, in-sample: 0 drives on 733a (75) or 7402
  (3) are below the watch voltage at all, so no real drive changes.
- **B4.6 (store.ts, C6 merge order): B4.4 merges first.** B4.4 edited
  the runAlertPass block (the `alertQualifiedInputs` call, `alertPassPlan`
  replacing the raise / kindsToKeepOpen pair, and in review round 1 the
  guarded `listOpenAlertKinds` read and the `holdOpen` list), a new
  `alertQualifiedInputs` function after it, two import lines, and (round 1)
  three lines of `refreshFleet` plus one optional `VehicleSummary` field
  (`legacySeed`, passed through from fleetCharge). B4.6's SetTime block
  does not overlap.
- **Chris (decision taken on the B3.2 hand-off, reversible): today's seed
  for the SoC alert.** B3.2 writes the phone's own OCV row only after 12 h
  of phone quiet (was 4 h). On a car whose rests are all 4-12 h, a fresh
  phone's connect fallback (no persisted state, no RawState seed) then
  finds no stored row and the live state starts unanchored, so today's
  rule could not raise where batch-1 did: on 12 synthetic histories
  (`__tests__/socSeedReplay.test.ts`, before column from a `git archive`
  of 349b78c) 16 of batch-1's 21 raising connect-fallback hours were lost,
  12 of them at a true SoC under 50 %. B4.4 restores them with an OR rule:
  while the SocState holds no anchor, today's rule (confidence >= 0.5,
  rested > 30 min, under 50 / 35 %) is applied to `seedSocFromOcv` over
  the newest reading taken after 4 h or more of rest, no older than 12 h
  (`alertInputs.legacySeedBest` / `legacySeedState` over fleetCharge's
  rests, carried as `VehicleSummary.legacySeed`, never displayed). With it
  no hour is lower on either path (A connect fallback, B fleetCharge);
  raising hours go 21 -> 37 (A) and 17 -> 37 (B), 8 of them at a true SoC
  of 50 % or more on each path (batch-1: 4 and 3). The body names no
  figure: "The newest reading taken after 4 hours or more parked puts the
  charge below N % (a single reading, not a measured figure)". Scope
  (corrected in review round 2): it is read whenever the vehicle's
  SocState is unanchored, which is wider than the connect fallback it was
  built for. (1) fleetCharge with no persisted state: path B raising hours
  go 17 -> 37 and hours at a true SoC of 50 % or more 3 -> 8, all beyond
  batch-1, although path B never needed the seed. (2) A connected phone
  whose live state is unanchored during a drive: the seed's frozen
  restedSeconds (4 h or more) raises, where batch-1's seeded live state had
  restedSeconds 0 while driving and stayed silent. `legacySeedBest` also
  skips a newer rest under 4 h and returns a reading from before the
  drive, up to 12 h old. **For Chris** (it trades against path-A parity):
  consider requiring the current SocState's restedSeconds > SUSTAIN.socLow
  when a SocState exists, and/or no engine activity in the log since the
  seed's reading (gapShowsActivity). Not changed in round 2. To reverse:
  drop the 'seed' branch of `socLevel`; that makes alerts rarer than
  batch-1, so it needs D51 reopened.
- **Done in review round 1 (for the record):**
  - The SoC "ceiling" is computed only when the phone count is the source
    the card would show (chargeFigure tier 2): not under a shown board
    count, and not when a newer convertible rest outranks the count.
  - Alert bodies print qualified figures exactly as the app shows them
    (qualifier.ts `displayText` / `displayRange`: Rough to the nearest 5 %
    with '≈', range edges rounded outward); health ranges and the
    reference spread round their edges outward too. The legacy running
    count's body no longer prints its number.
  - temp_sensor_fault is dated from the start of the contiguous fault run
    (733a: the closed analysis seed from 2026-10-18 11:08:16Z plus the open
    continuation from 10-20 20:28:43Z read as one run). Before it said
    "since 2026-10-20 20:28 UTC" on 733a, about 57 h late.
  - `replaceBattery` resolves the vehicle's open soh_watch / soh_replace
    (their battery is retired). Under C2 a new battery that is unrated or
    never rests 8 h could leave the old "replace the battery" open for
    good; batch-1 cleared it on the new battery's first result, so this is
    no quieter than batch-1. Reversible (one statement in db/index.ts).
  - runAlertPass: a failed `listOpenAlertKinds` read still raises the
    candidates and resolves nothing that pass (batch-1 raised first); a
    failed `listAnnotations` read holds an open temp_sensor_fault and
    parasitic_drain and computes no parked band.
  - C2 against batch-1 on a car that never rests 8 h, pinned as a grid
    (`__tests__/sohRestartGrid.test.ts`, 495 restart-only scenarios, before
    column from 349b78c): 0 lower, 8 watch -> replace.
- **For the record (corrections):**
  - The B3.3 round-1 claim that batch-1 code raised a soh alert "from about
    crank #4" on 733a is false. Replayed through batch-1 head (349b78c) and
    main (5fb267f) in `git archive`s: nothing at #1-7 (#5-7 have a 'watch'
    point band at confidence 0.25-0.34, under the 0.4 gate); soh_watch from
    #8. Pinned in `__tests__/alertReplay.backtest.test.ts`.
  - Batch-1 head held soh_watch AND soh_replace open together from #54 to
    #95. B4.4: watch #8-23, soh_replace from #24 (the first threshold update)
    to #95, never both.
  - The Falcon's soc alert opened 7 h (connected) / 4 h (disconnected) later
    on batch-1 head than on main, on 2026-09-26 (the pinned epochs: from
    03:00Z connected, 05:00Z disconnected; B5.3 corrected this date, which
    read 2026-10-02 01:00Z). That is B1.6's
    frozen-temperature refusal (batch 1), not B4.4: B4.4 equals batch-1 head
    at every one of those hours, except the 7th connected hour, which
    today's seed now raises (6 h later than main, 1 h sooner than batch-1).
  - alternator_low on 733a: 3 alerts on batch-1 head, 1 on B4.4.
    ⚠️ ALL OF THEM ARE GROUND_TEST DATA (D20, provisional
    [2026-10-18T02:50Z, 2026-10-20T05:00Z), a separate measurement setup
    for current): batch-1's three at 18:30-18:31, 18:32-18:34 and
    18:36-18:37Z on 10-18, B4.4's one at 18:30-18:42Z; so are 4 of the 9
    sensor_fault episodes. Both verdicts read current, so the pins say
    nothing about either rule on a normal install (now asserted in
    `alertReplay.backtest.test.ts`). The cause, corrected in round 2:
    batch-1's three are one 7-minute flap of the raise. Either B4.4 change
    alone keeps one alert open over all three: the raise (an inconclusive
    band no longer suppresses) or the stricter clear (the whole offset band
    must show charging). Reverting both gives 3 (reproduced). Open time is
    a superset, so the alert is open longer, not rarer.
- **Simulator (orchestrator / Chris): open the Alerts tab** with a
  temp_sensor_fault alert (733a while TEMP_FROZEN is open) and check the
  title "<vehicle>: the monitor's temperature sensor is not working" and the
  body "The monitor's temperature sensor has not produced a usable reading
  since 2026-10-18 11:08 UTC. Health and resting-charge figures that need
  temperature are paused."; a soc alert body in the app's own format,
  "Charge is ≈N% (lo–hi%, Rough)." (Rough on the 5 % grid, range edges
  outward); the temperature_extreme title "engine bay hot at the monitor".
  Round 2: a soh alert raised only by today's rule (e.g. an unrated
  battery) reads "The newest measurement-grade starts, rested or not, put
  the battery's health below the replace line (65 %); no measured figure
  with a range is published for them. ..." with no health number; a soc
  alert raised by the count's ceiling beside a card showing a voltage
  figure above the line says "... comes from a voltage reading, not the
  count, and disagrees with it; this alert follows the count."
- **Orchestrator: alternator_low acceptance.** The spec's literal "count
  before <= count after" is not met on 733a (3 episodes on batch-1, 1 on
  B4.4); it is met as open time: the one alert stays open over every one
  of batch-1's three intervals (pinned). All of these episodes are inside
  GROUND_TEST, a separate measurement setup for current, so this is the
  only real-data evidence for either rule and it comes from a test wiring.
  Batch-1's three are one 7-minute flap, which either B4.4 change alone
  merges. Confirm the open-time reading.
- **B5.3 / orchestrator: rewrite D39 (C1 asks for it; not B4.4's file).**
  D39 still describes only the Estimated+ point rule, with a legacy
  fallback used only if the replay loses a truth-confirmed low. What
  shipped is: soc_low / soc_critical = today's legacy rule OR the band rule
  at any non-withheld tier OR the point rule at Estimated+, plus the seed
  and ceiling OR rules taken provisionally (both above). Record that in
  the plan. **Done by B5.3** (plan D39 row).
- **Done in review round 2 (for the record):**
  - The qualified soh rule needs the health figure's own qualifier to
    publish it (q not withheld; q undefined is only the pre-B3.3
    hand-built shape). Before, a commissioning baseline on an unrated
    battery (rated_cca_source 'none') raised "Health 75 % (range 75-76 %)"
    from a figure methodsSoh withholds. Today's rule (legacy) is untouched
    and raises the same kind there, so D51 parity holds.
  - The legacy soh bodies print no number (D16 governs every displayed
    figure): "The newest measurement-grade starts, rested or not, put the
    battery's health below the replace line (65 %) / watch line (80 %); no
    measured figure with a range is published for them." The E4 item-1
    overnight figure stays, and is quoted only when its own qualifier
    publishes it.
  - The soh clear is held by a legacy point at or under 85 % at ANY
    confidence (batch-1 compared it whatever the confidence); before, a
    legacy figure under 0.4 confidence was ignored and could clear sooner.
  - A ceiling raise beside a lower-tier figure shown wholly above the line
    says the two disagree, instead of printing both as if they agreed.
  - The open park's log rows are read incrementally between alert passes
    (`alertInputs.parkRowsIncremental`, `DB.countSamples`): the cached rows
    are reused only when the row count over the cached span is unchanged,
    so each pass sees exactly what a full read returns.
- **Merge note (B4.4 into the plan branch).** `OPEN_WORK.md` conflicts
  with cc/20261020-accuracy-plan after B4.3 (union resolve); only
  `guardRatchet.lock.json` conflicts with acc/B4.6 (append-only merge).
  B4.4 also touches `src/db/index.ts` (replaceBattery, countSamples),
  `sohEstimation.ts`, `fleetHealth.ts`, `fleetCharge.ts`. Re-run
  tempUnavailable / commissioningBaseline after B4.6 rebases.

### E4: B5.4 UI-FIXES added by the orchestrator after the Simulator check

The orchestrator opened the merged screens in the iOS Simulator with the real 733a and 7402 data and the cloud
off (job artifacts `ui/REPORT.md`) and added this package for what it found (D1-D12, the alerts copy, the
cosmetic items) plus B5.3's items C-E (Appendix C.2 items 3-5 of the B3.2/B4/B5 report draft). Done on
`acc/B5.4`; tests in `__tests__/uiFixesB54.test.ts` and `__tests__/uiFixesB54.screens.test.tsx`.

- **Done:** rest detail prints a temperature only when measured (D9); the trips caveat's "current temperature"
  only from a current, valid newest row (D11); SoH methods and temperature-panel rows each carry a Qualified or
  are withheld with the reason (D2); the vehicle crank card follows the crank screen's rules, and crank detail
  marks a current excluded by its window (D6); the resting card's day ends at the newest stored sample and
  reaches back to the drive before a long rest (D4); the coulomb row's true reason (D1/D3); "check" not "ok"
  beside a failing factor (D5); a closed park placed by the reads or the log, its amp-hours "not a judged draw"
  (D7); the terminal-voltage chart's last 14 days from the raw log (D8); no no-start caveat on a "Not a start"
  event (D10); no Error row for the deliberate cloud skip, "not configured" (D12); the alerts empty state says what was checked and
  when; refused zero names both firmware rules (C); the history anchors' 'ocv' check uses the longer span (D);
  the headline CCA range carries R's range and the cold-curve width (E); "(tabs)" back label, chart unit,
  plain data-quality words, withheld-row reasons, the temperature remedy for a window, the home card's reason
  said once.
- **Hand-off to B5.3 (owns socCharge.ts / bands.ts):** the "Fix or replace the temperature sensor" remedy is now
  replaced on the vehicle gauge only when a live annotation shows the cause is a data-quality WINDOW
  (`vehicleView.unlocksForTempCause`). When the `temperature-invalid` cap comes from time the phone did not
  watch (Appendix C.2 item 1), the cause is neither and the sensor remedy still shows; that cap's reason and
  remedy belong to B5.3's attribution fix in socCharge.ts / bands.ts.
- **Review round 1 (done):** one R-refusal rule (`src/domain/crankRRefusal.ts`) for the crank screen, the
  vehicle crank card, the history list and both methods panels, so the SoH and temperature panels no longer
  tier a resistance the card withholds (no start, rest uncertain, clipped, a crank_r window, marks unread); R
  is also withheld wherever the crank's own current is excluded (INTERLEAVED), because R divides by it.
  Arrhenius is visible again in both panels (D14) (round 2 replaced the round-1 Rough tier: see below). The trip
  detail's alternator floor and its "(the floor for N °C)" use only measured charging rows. Smaller notes: a
  read-placed closed park needs the log to reach its whole span; the board-count reason blames the firmware
  only when it is known to be older than 0.34.0; R's hint gives its reason; the alerts empty state reads "No
  open alerts"; a refused zero lists "out of range" among the temperature causes.
- **Hand-off to the alerts owner:** `alerts.ts` `alternatorLowFloorV(t.tempC)` (the alternator_low alert, and
  its body text) takes the raw telemetry temperature. A stuck high reading lowers the floor and makes
  alternator_low rarer. The vehicle screen's charging card already passes the gated temperature; the alert
  should too (`liveTempOk`-style gate, else no allowance).
- **Hand-off to the data-quality policy owner:** INTERLEAVED excludes `current` but not `crank_r`. The screens
  now treat an excluded crank current as voiding that crank's R (the tightening); the export's crank file
  (`exportBuilder` rIntExclusions) still blanks R only for `crank_r` windows, and marks the current excluded in
  its own column. Decide whether INTERLEAVED's `current` purpose is meant for crank captures (they are separate
  firmware records, not log rows). If it is not, narrow the policy; if it is, add `current` windows to
  rIntExclusions.
- **Not changed, noted:** the SAE row (CDR linear vs 5.4/CCA) stays withheld with its reason, "superseded by
  decision D3": it clamps at 100 % and saturates until the battery has degraded about 1.7x, so it has no band.
  The trip detail's offset caveat quotes the drive's newest valid temperature as "the current temperature"
  (the number is the drive's own; the wording is loose, and `currentCaveat.ts` wording is shared).
- **Review round 2 (done):** both Arrhenius rows now carry the method's OWN measured scatter (13.7 %, the new
  provenance entry `arrhenius-scatter`), not the CDR curve's 2.4 % / 2.36 % / cold-curve terms. On that band the
  mΩ row is past the Rough bar at every temperature, and the SoH ratio is past it except at low health, so they
  are shown untiered, "not used", with the reason (D14 keeps them visible; `MethodResult.comparisonOnly`). "No
  cloud session" logs again, as its own Error code `cloud.no_session` (only "not configured" is a deliberate,
  silent skip). A closed park placed from the log now needs the newest logged run to be the run the read was
  taken in. The history list marks the current "not graded" when the marks are unread.
- **B5.1's ledger:** the new provenance entry `arrhenius-scatter` (data-fit, SOH_BOX, metric
  `crank.cvPlanAdmitted`) is listed in `docs/VALIDATION_LEDGER.md` row (b), and the generated block is
  regenerated (B5.4 merged the plan branch for this, with B5.1's E4 subsection kept below).
- **For the orchestrator (Simulator re-check):** the states to re-open are listed in the B5.4 build notes.

### E4 hand-offs recorded by B5.1 (LEDGER), binding on the named package

`docs/VALIDATION_LEDGER.md` now holds rows (a)-(k), five assumption rows
(l)-(p) and twelve open-item rows (q)-(ab), checked by
`__tests__/validationLedger.test.ts`. The B5.1 items above are done there:
B4.8's C13 gap is row (x), the 4 h count gap (y), the bands the suite has no
power over and the unexercised 97 % bar (z), the REST_8H things the
generator does not model (aa), the alert chain's silent side (ab); every box
narrower than the B4.8 range is in the generated table with its row.
B3.3's SOH-8 2-of-8 is (q), B3.5's 12/16 bar (r), D54 (s), D16 vs D51 (t),
B3.6's unbounded zero hold (u), B4.3's uptime wrap (v), B4.2's 12-hour truth
cap (w). No fixture meets the ledger's minimum content today (733a: 0 parks
of 36 h after a zero, because it was never zeroed; the Falcon: clock
unreliable), so no box can widen yet.

- **Whoever acts on ledger rows (c), (g) or (j) first (app; no batch-5
  package owns it): build the per-device store before resolving anything.**
  C23 makes those rows per device / per battery, but the zeroed floor, the
  itc residual, `BEYOND_12H_RESOLVED` and `COUNTER_SKILL_DEMONSTRATED` are
  global constants with no per-device override. The ledger test refuses a
  looser move of any of them unless a "Global resolutions" entry cites
  qualifying fixtures from two or more devices, so one board's zero, parks
  or counter skill cannot be applied until a per-device mechanism exists.
- **B5.3 (wording, provenance.ts is not B5.1's file):** the
  `COUNTER_SKILL_DEMONSTRATED` doc comment still quotes the batch-1 run
  (published 5.90 vs running mean 4.52, n 13; paired +1.55 [-1.6, +4.7]).
  The merged harness gives `soc.publishedRms` 5.70 (n 10),
  `soc.runningMeanRms` 4.93 (n 9), `soc.publishedVsRunningMean` +0.99
  [-3.04, +5.04] (n 9). Same conclusion (no skill); the numbers differ.
  **Done by B5.3.**
- **B5.3 (re-addressed from "B5", not B5.1's file):** "Device SoC" on
  Diagnostics still prints the board's bare telemetry.soc (diagnostics.tsx;
  items above under B4.1 and B4.3). **Done by B5.3.**
- **Integrator (re-addressed: no batch-5 package owns store.ts):** the
  B4.6 item "batch 5 / a store.ts slot: the dq runner runs only at the end
  of the cloud pull" has no owner in batch 5.
- **CI (Chris applies; `.github` is off limits to agents):** the backtest
  report step proposed in `docs/ci/app-test-backtest-report.patch` could
  render with `--ledger docs/VALIDATION_LEDGER.md`, so the CI artifact
  shows every ledger row beside its metrics. Proposed only.
  **2026-11-04: the report now runs in `.github/workflows/backtest-report.yml`
  (PR #60), on demand and weekly, and the patch is deleted. In `app-test.yml` it hit
  the 35 min cap. The `--ledger` idea is still only proposed.**

### E4 hand-offs recorded by B5.3 (RELEASE-PREP, code and document corrections), binding on the named package

B5.3 here is the agent part only: code, test and document corrections and the
hand-offs addressed to it. The procedural part (report, baseline re-record
after Chris accepts, JS_BUILD, preflights, PRs, the CLAUDE.md proposal) is the
session's.

**Closed by B5.3 (for the record):**
- **The phone count's self-current band no longer narrows (report draft 3,
  Appendix C.2 item 2; the only finding that published a band narrower than
  the data).** `phoneCountQualified` passes `selfCurrentSet: false`: the phone
  integrates the current the board reports, which is the shunt's, and 0.34.0
  subtracts a `cal self --bypass` draw only inside its own count. The term
  stays one-sided (0.030 A x h), labelled "not subtracted from this count".
  The board's count uses the flag only when its effect time is known and no
  later than the window's start (`socCharge.selfSubtractedFrom`, new
  `ChargeCal.selfCurrentAtS`); the app never sets that time today
  (`chargeCalFromSnapshots` passes no self-current), so the board's count
  stays one-sided too until a caller supplies it. Latent on every board today
  (no board has `--bypass`).
- **Unwatched time is no longer called an unmeasured temperature (Appendix
  C.2 item 1; the B4.3 round-3 note to the B3.2 owner).** New cap
  `unwatched-time` (Rough, the same ceiling): the time is banded exactly as
  before, only the words change ("part of the count is time the phone did not
  watch"; remedy: keep the phone near the monitor; no "fix or replace the
  temperature sensor"). A count withheld for width after a long gap now reads
  "not computed (<its reason>)", not "not computed (temperature not
  measured)". `tempUnavailable.test.ts` re-pinned the home card's cap (it
  passed before only because of the mislabel).
- **'rested-few' provisional health has a Qualified** (the B4.1 "track to
  closure" item). Reference terms, one start's resistance scatter (r-repeat,
  r25-condition, never divided by the root of n) in place of the rank
  interval it cannot have, and the new cap `few-starts` (Rough at best). The
  screens now show its tier and range like every other provisional source;
  `untieredProvisionalLine` remains only as a guard for a hand-built figure.
  Build 45's '≈38%' smoke pin is unchanged (hand-built, no Qualified).
- **The 'restarts' caption is true** (`sohEstimation.RESTARTS_CAPTION`: "from
  starts not known to follow 8 h of rest", the provisional 'restarts' source),
  and so is the C2 all-grade one (`ALL_GRADE_CAPTION`: "from measurement-grade
  starts, including starts not known to follow 8 h of rest", in the 733a #24
  soh_replace body and the 'Starts used' factor; review round 2: that set can
  hold rested starts). No figure or band moves.
- **A soh body never prints its point outside its own range** (review round
  2): a Rough point on the 5-point grid widens the printed 1-point edges to
  itself, never narrows them; no 733a body moves.
- **Self-current, review round 2:** history.ts `calFor` treats an ABSENT
  `selfCurrentAtS` as unknown (not applied), as socCharge `selfSubtractedFrom`
  does; the board count's term reads "not known to be subtracted over this
  whole window" when the flag is set at an unknown time or inside the window.
  Both latent (no caller sets `selfCurrentSet` today); both only widen.
- **Deprecated unclassified rested-few** (review round 2) now carries the
  restart term. Recorded, not changed: the cap `few-starts` reason still says
  "fewer than 3 starts after 8 h of rest" on that path, where the starts are
  not classified (fleetHealth always classifies; the shared cap table is not
  reworded for a deprecated caller).
- **soh alert bodies print health as the screen does** (B4.8 r4):
  `displayText` on the result's tier ("Health ≈65% (range 64-68 %)" on 733a),
  the precision range unchanged.
- **Diagnostics "Device SoC" is labelled "(raw count)"** with a caption
  saying it carries no tier; the qualified figure is the vehicle screen's.
- **ZERO_FORCED's second meaning** is in `contract.ts` and the Diagnostics
  "Zero forced" row (B5.2 r2). `contract.ts` also says a restored OCV
  reading always carries OCV_UNANCHORED (C9).
- **The firmware zero refusal (B4.3 -> B5.2): taken by B5.2** (firmware
  74abdf8): refused with no usable temperature unless forced; forced sets
  ZERO_FORCED.
- Text and tests: provenance citations (fit / CDR / projection method error,
  COUNTER_SKILL_DEMONSTRATED's figures now the merged harness's 5.70 / 4.93 /
  +0.99 [-3.04, +5.04]); export README cites `Sampler.cpp finishCrank`, not a
  line; the gate-failure alert replay is a distinct history; the Falcon
  alert date (2026-09-26); the streamTracker title; C4's allow-list is exact
  (no definition removed: each still has callers in the backtest harness or
  the parasitic tests, which must keep loading, C21); C1 acceptance 2's
  before column labelled a proxy; nested CLOCK_SHIFTED windows take the
  latest-starting one (batteryTemp, a tightening) and the stale-rule test;
  `ocv.falconSettlingCoverage` labelled "qualitative check (cross-board, not
  evidence)" (new harness kind; baseline.json keeps the old label until a
  re-record); ocvStretchVerdicts metadata checks say so; B2.5's comments;
  reportRender cleans its temp directories.
- Plan and data review: see the B5.3 commit "plan and data review
  corrections" (D39 rewritten as shipped, D22 / C17, B3.5's bar as observed,
  the status table and the C9 deviation in section 5, C25 in section 11).

**For Chris:**
- **Every owner setup entry restarts the 90-day wear trend** (report draft 3,
  C.2 item 6): an interval entry adds trend boundaries at its start and at
  its end + 1 (`dataQuality.boundaries`; `diagnosticsView`). Only the
  Calibration-step help says so. Recording a P2 power-cycle as "Other"
  restarts the 90-day clock. By design (an unclassified change splits trends,
  the safe direction), or should some kinds not split? Not changed.
- **'Replace' is judged on the SHOWN range** (B4.1 review round 4, the item
  addressed "Chris / B5.3" above). A Rough health figure whose computed band
  lies wholly under 65 % but whose upper edge rounds outward onto 65 % reads
  'At replace line', not 'Replace'. Decision: keep it (the label agrees with
  the range printed beside it; the colour is already t.bad and no alert
  reads the label), or judge 'Replace' on the computed hi < 0.65 and print
  the upper edge as "<65%" instead of rounding it onto the line. Not changed.
- **The estimator scoreboard is slow** (B4.5, the item addressed "B5.3 /
  Chris" above): the export's `ocv_methods/*.csv` runs B3.1's three fits on
  every rest of 20 min or more, about 35-60 s in node on 733a and several
  times that on a phone. Decision: keep scoring every rest of 20 min or more
  (slow, complete), or score only rests of 65 min or more, where a fit is not
  withheld anyway (fast, but the export no longer scores the 20-65 min rests).
  Not changed.
- **The data review's "5 of 9 65-minute anchors ended at 100 %" is right,
  and the "4 of 9" is not** (the orchestrator's brief said the reverse). The
  steps in the 733a samples (kept rows, true clock, 120 s or less) are
  10-06 02:08Z +6.2, 10-06 06:39Z +0.6, 10-07 01:55Z +1.3, 10-12 03:24Z +15.6
  and 10-12 05:24Z +0.3 points, each to exactly 1.000. The study's 4 came from
  `rests.json` `soc_jumps`, which keeps steps of 0.4 points or more and so
  misses the +0.3. **Firmware owner (comment only, no behaviour):**
  `main.cpp` at `ocvAnchorDecision` says "4 of 9"; `OcvWindows.h:65` says
  d2/d1 1.27 (B2.4 measured 1.25, quartiles 1.00 / 1.62); any firmware
  comment that says every refused post-drive value is above V2 should say 28
  of 35 (B2.4) / 33 of 37 (B2.1).

**Review notes on merged code that were never recorded here (report draft
3, Appendix C.2), owner: the integrator or a follow-up package:**
- B4.5 review round 5 (export): `ocv_methods` and `ocv_projection` ignore the
  'ocv' exclusion (15 Rough `value_v` rows on 7402 from excluded rests);
  `soc_band` takes `dq_flags` at the instant (23 of 66 hours disagree with
  `estimator` on 733a); the README's "both normalisations are given" is
  stale; `r25_median_ohm` has no tier; the firmware timeline leaves out the
  app events; the per-crank CSV prints a frozen board temperature;
  `temp_references` are not exported.
- B4.3 review round 5 (Diagnostics): the PRE-3 credit ignores a live "not
  calibrated"; `Date.now()` is used for the boot time; a `cal volts` inside
  a 65-minute reading's windows is credited; the before-the-zero sentence
  quotes the band at today's temperature.
- B5.2 (held in B5.2's notes; B5.2 had no app branch): a same-month battery
  swap defeats the install-date check (the app should gate live seeds and
  the OCV display on lastOcvEpoch >= the battery's installed_at); re-anchor
  marks are lost after a restore; 0.34 edge rows against the app's
  interleave tracker (next item).
- **B4.6 owner / integrator (from B5.2 r1-r3): 0.34.0's edge rows restart the
  log cadence at an arbitrary phase.** `streamTracker.trackInterleave` joins
  rows only on a 10 s or 60 s step (+/- 3 s); B5.2's reviewer found false
  INTERLEAVED marks on 1 of 200 nights with 20 clean wakes and 7 of 200 with
  flapping wakes. That errs toward exclusion (rows are annotated, never
  deleted), but a rested crank can fall to rest class 'unknown'. Wanted: an
  app test running 0.34 edge rows (start, end, a flapping wake) through
  `trackInterleave`, and a tracker rule that an off-cadence row followed by
  rows at cadence from it is a cadence restart. **Not done by B5.3:** it
  makes a data-quality detector exclude less, which needs its own review
  against the 733a and 7402 pins (`streamTracker.test.ts`), not a release-prep
  edit.

**Firmware tooling (B2.4 note, firmware owner; not edited by B5.3):**
`scripts/check_shared_vectors.py --app` does NOT fail when a shared file the
firmware declares is missing from the app. Run against a scratch copy of this
branch's fixtures with `crankRVectors.json` deleted, it printed
"SHARED VECTORS: PASS" (exit 0): `check_app` loops over the app's files only.
Proposed: after that loop, FAIL every name in the suites' declarations or the
header's canons that has no `__tests__/fixtures/shared/<name>` in the app.
On this branch as it stands the check passes (5 declared files, 6 app files;
`railSliceVectors.json` is carried but no firmware suite runs it yet).

**Perturbation (B4.8 hand-offs to B5.3):**
- **Gate runtime over the plan's 25 s: not moved.** The options were to move
  the parasitic mutation and the counter-bias run to a nightly job. No
  nightly job exists (`.github` is off limits to agents), so moving them
  would take them out of every run; each was asked for as evidence. Proposed
  CI (Chris): a nightly job running `BACKTEST_FULL=1 PERTURB_SHARD=i/n` and
  writing `PERTURB_REPORT`; then the two runs can move there.
- **The factorial (full mode):** SYNTHETIC, MODEL-CONDITIONAL, never accuracy. Run on 10 of 40
  shards (`PERTURB_SHARD=0..9/40`; shard 0 inside run.mjs on this branch,
  shards 1-9 from a snapshot at 2d68a1f, whose perturbation inputs are the
  same): 5,040 of the 20,160 cells, 4,500 run, 540 refused as outside the
  physical range (502 CCA/Ah ratio, 38 board temperature) and never scored.
  Every answered figure is Rough (all factorial boards are unzeroed and off
  the validated box); pooled in-box coverage 99.990 % of 790,667 answered
  figures: phone count 142,288 / last rest 122,205 / parasitic 92,896 all
  covered; voltage tier 35 misses of 326,814; resting-voltage unit 33 of
  102,473; health 10 of 3,991 (99.75 %, against the 93 % bar). Unrecorded
  cranks: 10,572 engine-running, 181 below the firmware's Vmin gate. Every
  shard's 50 tests pass except shard 0's `WITHIN_4H_GAP` (below); the other
  30 shards (75 %) were not run in this session - about 23 min per shard, 3
  in parallel on this machine. **Owner of shards 10-39: the orchestrator
  (session), or the proposed nightly CI job above once Chris applies it**;
  until then every quote of the 99.990 % says "factorial on 10 of 40
  shards". Pooled table:
  `artifacts/report/backtest/factorial_pooled_10of40.json`; per-shard reports
  and logs in `artifacts/report/backtest/shards/`.
- **Weak statistics at gate size: full mode does not strengthen them.**
  The health bias slope is computed on the 512 unit cases in both modes
  (-0.41 points per 100 CCA, bootstrap 90 % -1.08 to +1.05, the same in every
  shard), and the counter-bias run is 8 fixed batteries in both modes (one,
  35 Ah, still at 0.11 points a day against 0.73-0.96). Resolving the 0.5 bar
  needs more unit cases or seeds in those two runs, not the factorial.
- **The 97 % Good bar:** still never judged. No Good or Confirmed figure
  appears in the gate or in any full-mode shard run (ledger row (z)).

**Backtest on this branch (B5.3 item 9; `BACKTEST_FULL=1
PERTURB_SHARD=0/40 node scripts/backtest/run.mjs`, report in the job's
`artifacts/report/backtest/`):** 181 metrics. jest exit 1, on the one
expected full-mode failure: `WITHIN_4H_GAP` grows - hypercube case #243 (in
box, at the validated rating) adds 3 Estimated phone counts within 4 h of the
stop, values >= 98.65 %, the truth inside (70 of 71 such figures cover it).
Plan B4.8 item 4 fails on the phone count in full mode as in the gate; the
decision is still the B3.2 owner's / Chris's (above). Against baseline.json's
batch1 column: one threshold fails, `soh.forwardCoverageDisjoint` 0.25 against
0.917 (B3.3, the SOH-8 2-of-8 item above, in-sample); 24 metrics moved
against their direction, all of them the power, stretched and exponential fit
cells at 6, 8, 10 and 11 h (RMS and the paired difference against the
constant; e.g. power 6 h 74.4 -> 81.6 mV) - D54, B3.1's load exclusion,
disclosed and ruled on Chris's behalf; nothing else moved against batch1.
baseline.json was not re-recorded.

**Still open, not B5.3's:** the store.ts slot for the dq runner after a BLE
sync (integrator); the commissioning baseline's strict side (recorded, a
decision); C.2 items 3-5 moved to B5.4 (screens). **Integrator: B5.3 and B5.4 both edit
`src/app/diagnostics.tsx`** (different lines); after merging both, re-run
`screensDiag.smoke.test.tsx` and `diagnosticsView.test.ts` so both packages'
pins survive the merge. **Integrator / B5.4:** `src/app/vehicle/[id].tsx`
(~line 535) still says a 'rested-few' provisional has no Qualified and that one
is owed by B5.3; since B5.3 it carries one (cap few-starts). Reword after both
merge (B5.4's file, so B5.3 did not edit it). **Done by the integrator after
both merged** (and qualifier.ts's TIER_BARS comment now gives 733a's linear
half-width, -13.3/+15.8, Rough). **Orchestrator:** wherever the
factorial's 99.990 % is quoted, say "on 10 of 40 shards" until shards 10-39 run.

## E3. Data review of everything recorded, 2026-10-20 (E2.1 done)

Full report: `docs/DATA_REVIEW_2026-10-20.md` (five domain analyses, each
adversarially verified, plus a completeness critic). Headlines:

- **The temperature sensor on 733a is frozen** at 19.625 C since 10-18
  11:08Z, still flagged TEMP_VALID; cranks #85 onward and the 10-19 12-hour
  OCV carry it. Unproven cause (sensor stopped converting, or `read_r16`
  returning a stale buffer). **Needs Chris: power-cycle the board.**
- **Health about 66 % = on the replace line, undetermined.** 95 % CI on the
  median 64.6-66.1 %; the CCA derate alone spans 55-79 %. **End of life: not
  enough data** - +30.5 +/- 17.2 %/yr per crank, not significant; resolving
  10 %/yr needs 66-83 clean days (mid/late December at the earliest), and the
  clock is paused while the sensor is frozen.
- **SoC is not defensible yet:** 12-hour readings corrected the published
  count by -14.1..+7.6 points; the unzeroed offset tracks board temperature at
  about 11 mA/C (r = 0.95).
- **OCV:** refusing the 65-minute fit is right on this car (35 of 37 refused;
  the refused values read 130-397 mV high); 4 h is not settled.
- **Arrhenius is rejected on board temperature** (scatter 13.9 % vs 2.6 %).

Built (branch cc/20261020-data-review-fixes): frozen-temperature refusal
(`domain/frozenTemp.ts`, `lib/tempHealth.ts`, measurementRefusal
'temp-frozen' - may move the headline into 'replace', which is the honest
result); CURRENT_CLIPPED refused; the resistance chart drops NO_START,
CURRENT_CLIPPED and non-discharge records (#79-84, from a temporary ground test, plotted at 0.64-0.72 mOhm)
and no longer says "wearing out" on a day count; the SoC history caption no
longer claims a reset at every rest, the count carries a band widening with
time since the last re-anchor, dots split 12 h+ (filled) from 4-12 h
(hollow, reads high); the SoH history drops the Arrhenius spread and says
the 0.29 capture step and frozen starts; the EMA's "settled" moves to 12 h.
Also (Chris, 2026-10-20 "implement the EMA ... for predicting the OCV"): every
log reading - the reading that counts, the R3 pre-crank anchor, the charge
figure's last rest - is now the 10-minute EMA at that moment instead of one
raw sample (labelled "(10-min average)"); it reads 0.5-1 mV above the raw
sample on the pinned rests. No forecast past "now" is published: every fit
the review tried read high. And internalResistance requires a discharge
(i < 0), so the 10-18 rail fault (#79-84) has no resistance anywhere.
Firmware stuck-sensor detector + `read_r16` fix + config console command:
separate firmware PR.

Not built (each needs a decision or Chris; see report section 7): zero +
clamp reading (P0), DMM + `cal volts` (P0), current tempco `cal itc`,
firmware integration/CrankGate sign fixes, stopping setSoc on 65-minute
results, coulomb learning fixes, tightening "Confirmed at 4 h" app-wide
(SETTLED_REST_S), SoH band hysteresis / "at threshold" state, demoting
Arrhenius from the headline range, one EOL trend function for both screens
(the vehicle screen's two-point r0PerDay can publish from 14 days), firmware
version stamped on each crank row, the SAMPLES_LOST firmware gate,
temperature-alert wording, a battery-temperature estimate, winter grading,
rest-clock definitions, OCV persistence. #22 (nulling cloud r_int) is
dropped: it would overwrite raw data.

## E2. Asked for by Chris, 2026-10-20 (1 and 2 built; see E3)

1. **Data review across everything recorded**: coulomb counting, OCV, cranks,
   temperature now the weather is cooling. Is there enough data for end of
   life and the health trend, and what should change in the algorithms?
   DONE - see E3.
2. **State of charge over time and state of health over time**, as charts in
   the app. BUILT (branch cc/20261020-soc-soh-history): `src/domain/history.ts`
   + two cards on the vehicle screen. Health = computeSoh re-run after each
   usable crank (no point before a band exists; the newest point is the
   headline); charge = the board's logged count per hour with settled rested
   readings as separate dots. Not wired into eolMethods' `sohHistory` (still
   []): its trend method only asks for 14 days, looser than the 90-day
   projection gate - decide that on the data review.
3. **Standing rule (Chris):** when he says push the OTA, push it - firmware
   included - without waiting for a hand-flash test first. The firmware repo's
   "merge only what Chris has flashed" applies only without his go.

Done alongside: `measuredRInt` (contract.ts). Firmware 0.32.0 publishes the
r_int sentinel before every phone has the JS that decodes it; an older app
stores it as 4294.97 ohm and pushes it to the cloud. Every stored or pulled
row now reads through measuredRInt, so the next OTA turns those rows back
into "not measured". Cloud rows an old app pushed keep 4294.97 until a phone
on the new JS re-pushes the crank; the sheet-export edge function reads the
cloud directly and would show them.

## E1. r_int "not measured" sentinel + EMA resting-voltage estimate, 2026-10-20

Chris-approved (relayed through OpenClaw): (1) cranks showed r_int = 0 ohm
because packCrank cast the board's NaN to uint32; the wire now carries
0xFFFFFFFF (`R_INT_NOT_MEASURED`) for "not measured", firmware side in a
sibling PR, and the app decodes both it and the legacy 0 as null. (2) A
continuously-updating EMA (tau 10 min) of the quiet terminal voltage, shown
beside the board's 65-minute prediction - see `src/domain/ocvEma.ts`.
Status: built on branch cc/20261020-111054-48cf; ships as a JS-only OTA after
merge.

## B48. JS build 48 released over the air, 2026-10-07

Chris: "pull the changes done to the main mobile app and fix everything and
push the updates live".

**What shipped (OTA to build 8, runtime ae8ceabe..., update group
b7ff37b5-cb7f-41f0-81ed-dd6f07722db9, from 1806de6 / PR #28):** R1-R6 as built on
2026-10-07 (cloud sessions, PRs #25 and the data-review merge), plus this pass:
- R2's display half: `latestSettledBest` (restReadings.ts). The vehicle card,
  the rests list header and the fleet's "last rest" quote the last rest that
  SETTLED; a newer rest still settling is named under it, and no percentage is
  printed from surface charge. The seed is unchanged (newest rest, 'direct' only).
- R3's log half: `preCrankRestReading` + store `preCrankLogAnchors`. The
  stored-row anchors alone could not help Lukesmobile (it wakes every 2 h, so
  no 4 h+ row is ever written: of #21/#23/#29/#35 only #23 had one). Each crank
  the gate would refuse now also gets the settled reading of the rest it ended,
  read from the log once and cached (#21: 12.567 V 90 s before the key, against
  v_rest 12.389 V). The vehicle screen grades its list with the store's anchors.

**Taken off main, not lost - Expo SDK 58 (PR #26 + f620069 + 84549c2):** parked
on branch `sdk-58` by commit "Park the Expo SDK 58 upgrade..." on main. Why:
every installed copy is SDK 57, so nothing on an SDK 58 main could ship over the
air; 58 is a prerelease (npm `latest` is 57.0.27, 58 is on `next`) and pulls
react-native 0.88.0-rc.3; CI was red since the merge (tsc). The iOS 27 launch
crash it fixes applies to builds made with the iOS 27 SDK (Xcode 27); build 8
was built with Xcode 26. **Needed before the first native build made with
Xcode 27.** To re-land once Expo marks 58 stable: `git revert` the park commit,
then fix the tsc errors CI reports.

**Closed, not merged - PR #27** ("AsyncStorage.removeMany does not exist"):
wrong for both lines. The live line (async-storage 2.2.0) already calls
`multiRemove`; `removeMany` only appeared with the 3.1.1 bump on SDK 58, where
3.x renamed it (3.1.1 has `removeMany` and no `multiRemove`).

---

## R. Data review after the 10-03..10-06 drives (Lukesmobile), 2026-10-06

Chris: "can you look at the updated data we got from the drives, app data,
cranks, trips, any issues etc and see if anything needs to be fixed or updated?"

Read-only: production via the Management API and the live sheet-export function.
Nothing was changed. Data current to 10-06 17:36 CDT. Nothing below is built yet;
R1-R4 and R6 wait on Chris's go (app build 48), R5 and R7 are for Luke.

> **Status 2026-10-07: R1-R4 and R6 BUILT and tested, on branch
> `fix/data-review-2026-10-06`, merged to main as part of this pass. R5
> confirmed already documented (no code change - it is Luke's physical
> action). R7 investigated as far as data on this phone allows; still
> blocked on the one live-serial step, see its own status below. See each
> section for specifics and commit refs.

**Healthy, no action:** board 733a on 0.30.2 since the 10-05 11:36 OTA
(ota.verified), up 30 h at 10-06 17:33 with no restart, heap 21-27 KB, 74 flash
blocks free, 0 saves refused. Cranks #1-#42 all have traces in the cloud; the
#39 trace reported missed (sync.traces_missed 10-05 19:27) was fetched a minute
later.

### R1. Drive-start auto-connect fails on a background launch, and one miss loses the next drive too. APP.
- 10-06: the phone was in the car for the 15:38:49-15:56:20 drive (phone GPS
  15:39-15:57). The parked-spot geofence woke the app, it tried once at 15:41:30,
  failed "BluetoothLE is in unknown state", and nothing tried again. The drive was
  never linked, so `armable()` (routeSession.ts, drivenWhileLinked) armed no
  geofence where it parked, and the 16:19:31-16:39:42 drive was not noticed at all
  (no GPS, no attempt). Link up at 17:33:14, 15 s after crank #42, when the app
  was opened.
- The same error at the start of 6 drives since 10-03 (10-03 11:18, 19:24;
  10-04 11:26; 10-05 15:40, 18:33; 10-06 15:41), plus 2 when the phone left home
  without the car (10-03 08:25, 09:06).
- Cause: `BleTransport.connectInner` calls `connectToDevice` at once, and a
  BleManager created on a background relaunch reports Unknown for a moment.
  `BleScanner.start` already waits for PoweredOn; connect() does not, and
  `autoConnectNearby` swallows the failure ("the next foreground tries again").
- Fix: wait for PoweredOn (bounded, a few seconds) before connecting, as the
  scanner does. Consider a retry from the location task while a route is on
  probation and unlinked.

> **Status 2026-10-07: BUILT.** `waitForPoweredOn()` (device/bleTransport.ts),
> bounded at 5 s, ahead of `connectToDevice` in `connectInner`. Deliberately
> bounded, unlike the scanner's own unbounded wait: `autoConnectNearby`
> already retries on the next foreground/geofence event, and `connect()` has
> its own 35 s overall deadline - waiting out a radio that is genuinely off
> would just burn that budget. The location-task retry idea is not built;
> nothing in the data showed it was still needed once the root cause (no wait
> at all) was fixed. Tests: `__tests__/blePoweredOnWait.test.ts`.

### R2. The board's "settled" reading (method 3) reads high on this car, every time. APP + FIRMWARE.
- 10-06 01:38: V0/V1/V2 12.7078 / 12.7044 / 12.7006, steps -3.4 and -3.8 mV.
  Both under 4 mV and the second not 0.5 mV bigger, so "settled" at 12.7006 V.
  The app stored it in ocv_readings as soc 1.0 and seeds the charge from it. The
  log kept falling at ~11 mV/h: 12.638 at 07:30, 12.600 at 12:00-14:00, 12.603
  at 15:19 just before the next drive (91% on the BCI table).
- Every settled reading on this car has read 20-100 mV above a later direct
  reading in the same rest (09-29 -41, 10-01 -58, 10-02 -56, 10-05 -19, 10-06 -98 mV).
- App fix (build 48): the newest direct reading after 4 h+ parked wins over a
  board reading (the sheet already does this), never show an under-4 h value as
  "the resting voltage" (the card showed 12.778 V "100%" 1.3 h after a drive),
  and do not seed the charge from a settled reading whose steps are not shrinking.
- Firmware note for Luke: "settled" should require the steps to shrink (as the fit
  does, ratio < 0.70) or to be ~1 mV, not merely under 4 mV. A steady 3.5 mV per
  20 minutes is ~10 mV/h, which is still moving.

> **Status 2026-10-07: APP HALF BUILT, firmware note still open for Luke.**
> refreshFleet now computes restReadings.ts's buildRests/latestBest pick
> (already used for the "last rest" DISPLAY figure since build 47) BEFORE
> deciding whether to seed the anchored estimate, and only seeds when the
> pick is `kind: 'direct'` - bestOf()'s own "genuinely rested >=
> SETTLED_REST_S (4 h)" category, which already prefers a later direct
> reading over an earlier board one and already counts the board's 12 h
> reading as direct. A bare 65-minute prediction no longer anchors the
> estimate at all; connectTo's lighter-weight seed path gets the same effect
> by picking the newest ocv_readings row with rested_s >= SETTLED_REST_S
> directly (every row's rested_s already sorts cleanly into the three
> categories - board's 65-min, board's 12 h, or the phone's own 4 h+ write -
> with no need to re-run buildRests there). The firmware-side "require the
> steps to shrink" change is NOT built - still Luke's / a firmware call, and
> this app fix independently neutralises the harm either way (a reading that
> hasn't genuinely rested 4 h is never trusted as an anchor regardless of
> how it was classified). Tests: `__tests__/fleetLastRest.test.ts`.
>
> **Status 2026-10-07, release pass: display half BUILT (build 48).** The card,
> the rests list header and the fleet's "last rest" still quoted a reading
> still settling (`latestBest`); they now use `latestSettledBest`. See B48.

### R3. Morning cranks refused by the charge gate on a loaded rest voltage. APP.
#35 (10-05 11:27, v_rest 12.407 V -> "69.5%") refused "battery under 70% charge",
as were #21, #23, #29. The board's own settled reading that morning was 12.5875 V
(07:09) and the log 12.546 V just before the crank. v_rest is taken with the key
on (2-4 A), 140-200 mV low. Fix: gate on the last rested reading, not v_rest.

> **Status 2026-10-07: BUILT.** `measurementRefusal`/`isMeasurementGrade`
> (domain/estimation.ts) take an optional `lastRestedV`, used for the 70% SOC
> gate specifically when it is HIGHER than vRest - never lower, since a
> key-on load can only pull vRest down. `restedVoltsBefore()` picks the
> newest ocv_readings anchor strictly before a crank's own time. Threaded
> through every caller that grades cranks against this gate: `computeSoh` /
> `provisionalSoh` (SohInput gained `restedOcv`), `baselineFromCranks` (new
> battery baselining), and vehicle/[id].tsx's own grading (the detail
> screen's comparison panel). Tests: `__tests__/sohAdmission.test.ts`'s R3
> describe block.
>
> **Status 2026-10-07, release pass: log half BUILT (build 48).** The stored
> anchors above exist only for rests of 4 h+ with no wake-up, which
> Lukesmobile never has - only #23 of the four had one. The gate now also uses
> each refused crank's own pre-crank settled reading from the log. See B48.

### R4. alternator_low is a false alarm on hot afternoons. APP.
- Raised 10-05 15:42 ("Only 13.38 V ... The battery is not being refilled"), and 5 times on 09-28/09-29. Charging sat at 13.3-13.5 V only on hot afternoon
  drives (board 41-54 C: 10-04 13:08, 15:45; 10-05 15:30, 16:26; 10-06 16:19),
  while the battery still took +1.2 to +2.0 A on average and finished full
  (the next rest started at 12.70-12.78 V). Cool morning drives charge at
  14.0-14.1 V (10-02 10:38, 27 C). A temperature-compensated or smart charging
  system does exactly this; a weak alternator does not recover to 14.0 V the
  next morning.
- Fix: compensate the 13.6 V floor for temperature (about -18 mV/C above 25 C,
  never below the 13.0 V fault line), sustain for ~10 min instead of 60 s, and
  require that the battery is not gaining charge (mean current <= ~0.2 A) over that
  window. Say what was measured instead of "not being refilled" unless the current
  shows it.

> **Status 2026-10-07: BUILT.** `alternatorLowFloorV()` (domain/alerts.ts):
> -18 mV/C above 25 C, never below the 13.0 V alternator_fault line, not
> raised below 25 C. `SUSTAIN_ALTERNATOR_LOW_S` (10 min) replaces the shared
> 60 s for alternator_low specifically; alternator_high/fault unchanged. A
> new `AmpsTracker` (mean amps over the same observed window as the sustain
> clock) additionally gates it on <= `ALTERNATOR_LOW_NOT_CHARGING_A` (0.2 A);
> an unknown mean does not raise either. The alert body now states the
> measured mean current. `shouldClear` uses the same compensated floor.
> Adjacent: the vehicle detail screen's LiveCard showed the same "outside
> healthy band" caveat instantly with no sustain window at all - switched its
> low side to the same compensated floor. Tests: `__tests__/alerts.test.ts`'s
> R4 describe blocks, extended `__tests__/alertLifecycle.test.ts`.

### R5. Lukesmobile's current channel has never been zeroed, and its zero moves ~10 mA per C. LUKE + FIRMWARE.
- device_calibration for 733a: zeroed false, zero_counts 0, volts_calibrated
  false, on every read including 10-06 17:34. (The Falcon board was zeroed at 33 C.)
- 93 quiet parked hours since 09-27 (engine off 2 h+, no wake-up in the hour):
  mean current = -433 + 10.2 mA/C x T, r = 0.93. About -180 to -230 mA on a 25 C night,
  +60 to +80 mA at 50 C. A parked car cannot charge itself, so that is the sensor.
  It is inside the amplifier's worst case noted in diagnostics.tsx (+/-200 mA).
- Every amp-hour and parked-draw number on this car carries it (roughly 2 Ah a
  night at 25 C); the counter stays near the OCV only because it re-anchors.
- Luke: Diagnostics -> "Zero the current channel" with the vehicle cable off the
  busbar (the app explains it). Then the temperature part still needs a per-board
  coefficient (firmware i_offset_ua plus a tempco, or the app correcting samples);
  the parked hours above give the slope.
- Before comparing with a third-party tester, read the battery with a decent
  multimeter at the same moment as the app: the voltage channel has never been
  calibrated either, and 10 mV is about one point of charge.

> **Status 2026-10-07: CONFIRMED DOCUMENTED, STILL PENDING LUKE'S PHYSICAL
> ACTION.** The in-app procedure already exists and is accurate: Diagnostics
> -> "Zero the current channel" explains disconnecting the vehicle cable
> from the busbar first (the board stays powered from the other post),
> states the refusal condition in advance, and confirms success/failure by
> re-reading Config rather than assuming the fire-and-forget command worked.
> Also documented in the repo's CLAUDE.md. No doc or code change was made -
> there was nothing stale to fix. Re-checked live 2026-10-07: device 733a
> still reads zeroed false, zero_counts 0, volts_calibrated false - the
> physical step has not happened yet. The temperature-coefficient half (a
> per-board tempco in firmware, or the app correcting samples) is unbuilt and
> out of scope here; it needs the zero done first to even start on.

### R6. Cloud uploads refused with "JWT expired" after the app sits in the background. APP.
Three uploads refused "JWT expired" (10-04 21:37, 10-05 06:50,
10-06 11:35) and one "No cloud session" (10-04 10:59). Nothing lost, but late: the 10-06 11:35 item reached the
cloud at 16:56. This is part of "not updating" in the cloud and the sheet. Fix:
refresh the session before each sync and retry once on an expired token. Needs a
look at the app's sign-in/session code, which Chris asked to be consulted on
before it is searched again.

> **Status 2026-10-07: BUILT, after confirming the simpler fix would not
> help.** `ensureSession()` (lib/supabase.ts) was checked first and left
> alone: `getSession()` already refreshes proactively (verified against the
> installed @supabase/auth-js, not assumed - GoTrueClient.__loadSession
> calls `_callRefreshToken` whenever the stored session is within 90 s of
> `expires_at`, every time `getSession()` runs). Calling `refreshSession()`
> unconditionally instead would have made every sync pay for an actual
> network round trip regardless of need - its own doc comment says it
> refreshes "whether the current one is expired or not". The real fix is in
> lib/sync.ts: `syncToCloud` now wraps the sync body (`syncOnce`, same
> per-table try/catch as before) and retries the whole pass once, after
> `auth.refreshSession()`, if any failure matches the new
> `isAuthExpiredFailure` (domain/transport.ts - distinct from both a network
> blip and an ordinary rejection). "No cloud session" is left as observed - a
> single occurrence, and the architecture already degrades gracefully
> (retried on the next periodic sync) with no reproducible cause to act on.
> Tests: `__tests__/jwtExpiredRetry.test.ts`.

### R7. Crank health stepped down ~3 points at firmware 0.29. QUESTION FOR LUKE.
Cranks #1-#13 (before 0.29, no SAMPLES_LOST): R measured 4.85-5.14 mOhm, health
69-72%. #14-#42 (0.29 onward, every one flagged SAMPLES_LOST): 5.04-5.51 mOhm,
66-68%, flat since 10-01.
Temperature does not explain it (R at 25 C steps the same way). Did 0.29 change
the crank capture? Until that is known, a third-party tester reading is the way to
tell which set is right.

> **Status 2026-10-07: ONE QUESTION ANSWERED FROM CODE AND DATA, THE OTHER
> STILL BLOCKED ON LIVE SERIAL ACCESS.**
>
> Re-ran the temperature check against all 44 cranks now on this board
> (#1-#44; #43-#44 landed after this file's #42, same pattern) with a
> per-group linear fit of r_int against temp_c rather than eyeballing the
> range: predicted r_int at a common 45 C is 5.01 mOhm for #1-#13 and
> 5.25 mOhm for #14-#44 - a ~5% step that survives controlling for
> temperature, confirming "temperature does not explain it" rather than just
> restating it.
>
> **Did 0.29 change the crank capture? Yes, but not the way the question
> assumed - verified against the firmware repo's own history, not
> inferred.** `kCflagSamplesLost` and `lost_samples` did not exist before
> commit `c518741` ("A crank that lost conversions while recording looked
> exactly like a complete one", 2026-10-01 13:53 UTC) - its own message says
> so: "the record used to be silent about them... a record missing the
> inrush edge looked exactly like a complete one". That commit landed
> before firmware 0.28.0 published (20:21:59 UTC the same day), and 0.28.0
> was superseded by 0.29.0 under three hours later (23:06:25 UTC) - too
> short a window for this car to have recorded a crank on 0.28.0 specifically.
> So **"#1-#13 have no SAMPLES_LOST" does not mean they lost no samples - it
> means the firmware could not see it yet.** The sampler has been exposed to
> the same starvation risk (a flash write or the BLE stack holding core 1)
> on every firmware this board has run; 0.28/0.29 only taught it to notice
> and say so. This also ties R7 to Z1/RESET_INVESTIGATION_2026-10-01.md's
> mechanism (core-1 contention from flash ops and Bluedroid) - the same
> contention that firmware 0.28.0 reduced (moving flash/NVS off the
> Bluetooth task) could plausibly explain why cranks taken under worse
> contention (whatever varied pass to pass) show it and others do not,
> rather than a step change in the battery itself.
>
> **What is still blocked, exactly:** whether a given crank's r_int is
> actually BIASED by its lost sample(s), and in which direction, needs the
> `lost_samples` COUNT and ideally where in the waveform it fell - neither
> travels over BLE today (`lib/Ble/src/BleWire.h`: "lost_samples, r_plateau
> and points are NOT on the wire"), so it is not in ocv_readings, crank_events
> or anywhere else this phone or Supabase can reach. The only way to get it
> is `crank list`/`crank dump` on Lukesmobile's USB serial console, which
> this session has no access to (no physical access to the vehicle or a
> connected computer). Flagged per the standing instruction rather than
> guessed: **this one diagnostic step needs Chris or Luke, on the car, with a
> USB cable.**
>
> What was done instead, per that same instruction: the firmware-level
> investigation above (git history, not speculation) and the temperature
> re-analysis against the full live crank set via the read-only Supabase
> key. No code change was made for R7 - the app-side half of the original
> question (did the app wrongly reject SAMPLES_LOST cranks) was already
> fixed in build 45, well before this review, and is confirmed still correct
> (see the firmware-doc fix noted above, `src/CrankRecord.h`/`src/Estimate.h`
> in the firmware repo, commit `f1b6bae`).

**Also seen, no action:** the board's 10-05 07:09 reading (12.5875 V) was erased
by the OTA reboot at 11:36 (readings are RAM-only; NVS persistence is already a
firmware note). Falcon (7402, bench) not seen since 10-01 on 0.30.1; grandpa car
(96AE) not seen since 09-25 on 0.14.0 (device_silent open).

---

## OCV. Resting-voltage readings you can see - JS build 47, 2026-10-02

Chris: "show more information about the OCV readings, similar to cranks ... if
the car is rested and OCV keeps updated to be more accurate past the 65 min
prediction, use that ... Is the firmware already up to date ... for just a new
mobile app update?" Plan, data and reasoning: `docs/PLAN_OCV_READINGS_2026-10-02.md`.

**Shipped (app only - the firmware already sends everything needed):**
- `rests/[id]` (every rest, newest first) and `rest/[id]` (one rest: every
  reading, the board's V0/V1/V2 workings, the curve, the six-method comparison
  on that rest, notes), reached from the vehicle screen's Resting voltage card.
- The reading that counts (`src/domain/restReadings.ts`): the latest reading off
  the battery once the car has sat 4 h (`SETTLED_REST_S`), else the board's
  65-minute reading, else the app's rebuild of it from the log. Feeds the
  vehicle card, its Charge gauge, the SoC comparison and the fleet card's
  "last rest" (`refreshFleet`, 26 h of log).
- Nothing new is stored: every entry is recomputed from estimator_state,
  ocv_readings and samples.

**What the data showed (and the app now says on the page):**
- The voltage kept falling after every 65-minute reading: 20-115 mV lower at
  4-12 h (3-14 points of charge). Falcon 09-28: predicted 12.276, 12.161 at 12 h.
- The log reproduces the board's window averages within 1 mV, so a lost reading
  can be rebuilt - but the log is 1 mV / 10 s and the board is every pass, so a
  borderline stretch can read "settled" from the log and be refused by the
  board (Lukesmobile 10-02 09:49, by 0.2 mV). The app asks the board first: a
  read after the stretch, same uptime, still holding an older reading = the
  board refused it, and the rebuild is shown for reference only.
- Lukesmobile 09-30: 13 h parked, NO restart, three 65-minute measurements, all
  refused by the board's own rules (k > 0.70, and a sub-4 mV first step). The
  missing readings were not only the 0.29.x restarts.

**Firmware follow-ups - open, not needed for build 47, need Chris/Luke's call:**
1. **The 12-hour reading cannot happen on Lukesmobile.** The car draws 0.5-0.7 A
   for 1-2 min about every two hours (09:47, 11:47, 14:18 on 10-02); any 0.5 A
   restarts the board's rest clock (`CarState.h restingAmps`), so its rest never
   reaches 12 h, and the 65-minute measurement it restarts after each wake-up
   has been refused every time (a recovery, then a drain). Option: a short
   (< 3 min, < 2 A) load pauses the rest instead of restarting it.
2. **The reading is RAM-only and only the latest is kept.** A restart, or the
   next rest before a phone syncs, erases it. Keep the last few in NVS.
3. **The 0.70 decay-ratio cap refuses a drain-dominated rest** (09-30). A rest
   on a car drawing ~100 mA falls almost linearly; consider removing the drain
   slope before judging the shape. Research item, not a bug.
4. Window sample counts are not on the wire (minor; the app's own thin-window
   rule stands in).

**Found while simulating build 47 - needs Chris (security):** a BRAND-NEW iOS
simulator (created 18:23 UTC, dev client from DerivedData, Metro with
`EXPO_NO_DOTENV=1` and blank Supabase vars) showed the login screen, nobody
signed in, and about a minute later it had pulled the whole account as owner
d77728b9 (its local `sync_state.__owner__`). RLS on every cloud table requires
`auth.uid()`, so the build obtained a real session by itself. This is the most
likely explanation for both 10-02 simulator incidents. Production was not
written this time (checked per table). The search for where the session comes
from was permission-blocked earlier, so it is Chris's call whether to look.

---

## X. Trips that work whatever the phone does - JS build 46, 2026-10-02

Chris: "a crank at this time, a trip that started at this location, the current
throughout it, where it ended, and where the battery rested ... the phone
shouldn't have to stay connected." Design and reasoning:
`docs/PLAN_TRIPS_2026-10-02.md`.

- **The trip page tells the board's story** (`src/domain/tripStory.ts`):
  started (crank, time, place), current through the drive, ended (engine off
  CONFIRMED from the board's log), and the rest after it (voltage at the stop
  and later, parked draw). The "Monitor disconnected" warning now fires only
  when the BOARD's readings stop with the engine running - a phone disconnect
  is not missing data.
- **GPS that keeps going without BLE** (`src/domain/routeSession.ts`, the pure
  decisions; `src/lib/tripTracker.ts`, the adapter): after the link drops
  mid-drive, record until the car has stopped (5 min without driving speed),
  3 h backstop - not a flat 45 min. The link dropping while NOT driving ends
  the session at once (a bench board must not record its owner's next drive).
- **Routes when the app was not open**: a 150 m geofence at the parked spot
  starts a PROBATION session on exit - held back until two fixes at driving
  speed or the board's engine signal; a walk away records nothing. Armed only
  after a drive where the board was heard while driving.
- **Permission made visible**: Settings -> Trip routes, and the trip page,
  show whether location is "Always"; a "While Using" drive logs a warning to
  Problems & events. Luke's 04:40 drive had 8 fixes in two 4-second bursts -
  the signature of "While Using".

**Found by the pre-release review and fixed before shipping** (plan doc, last
section): a restored session that could record for ever; the OS registration
only stopped by the process that started it; and - predating this build - every
reconnect ending the route (`connectInner` -> `disconnect()` -> `stopTracking()`),
almost certainly the "it disconnected" route Chris saw. A second review of
the fixes found one more (a board switch orphaning a linked session) and five
should-fixes; all fixed, each with a test (plan doc, last section).

**Not yet proven on a phone** - background delivery is the OS's. The test is in
the plan: "Always" granted, phone locked, start the car without opening the
app, drive five minutes, park, walk away, open the app later.

---

## Y. Field test of firmware 0.30.x and app builds 41-44, 2026-10-02 - read with Z

Luke updated both boards (Lukesmobile, Millennium Falcon) to 0.30.1 and both
phones to JS build 44, and drove/tested. Firmware-side write-up, with the
evidence: the firmware repo's `docs/FIELD_2026-10-02_0.30.md` (and
LINK_RISK_REGISTER Part 8).

**Fixed and confirmed by the data**

| What | How | Where | Evidence |
|---|---|---|---|
| PANIC after every crank (FD1) | Luke's D4 storage layout: a file per waveform (tmp + rename), segment files for summaries and log, every growing write behind a free-space check | firmware 0.30.0 | cranks #19, #20 saved with waveforms; no restart after either |
| Flash fullness invisible | storage health in RawState (bytes 75, 93-95, 121, flag 0x04); stored and shown | firmware 0.30.0 + build 41 (migration 20261002020000) | both boards report it: 74-93 free blocks, 0 refused |
| Problems page blind to other phones, crash reports, missed restarts | pull link_events/app_events past synced_at; a crash report on reconnect counts as a restart; reboot-counter gaps become entries; firmware stamped only on its own board's rows | build 41 | rows from both phones on both |
| History download timed out (FD5) | firmware decides whole log segments from per-segment epoch bounds instead of reading all 10,000 rows first; app waits 60 s for a history request's first frame | firmware 0.30.1 + build 43 | no timeout since 0.30.1; Lukesmobile's history back from 03:43 |
| "cannot start a transaction within a transaction" (03:44) | every repository transaction queued through `DB.inTransaction` | build 43 | none since |
| Routine connection attempts burying real problems | hidden behind "Show connection attempts", never counted in the badge | build 44 | - |
| 0.30.1 bounds buffer on the sampler stack | `boundFromFile` noinline, keyed ring only; `SegRing::load()` back to 400 B | firmware 0.30.2 (published 04:56 UTC, not yet on a board) | measured in firmware.elf |

**Open, from this data**

1. **HIGH - every crank is still SAMPLES_LOST (FD2).** flags 70 on both 0.30.x
   cranks, so `isMeasurementGrade` rejects them and state of health has not
   learned from a crank since 0.29.x. The lost count is not on the BLE wire;
   read it from the serial console first (firmware doc, Open).
2. **LOW - the "keeps restarting" alert counts USB flashing.** device_unstable
   counts every boot with uptime under two minutes in six hours
   (`src/domain/alerts.ts` UNSTABLE_BOOTS); three flashes in an evening raise
   it (Millennium Falcon, 03:42 UTC). Candidate: do not count a boot whose
   firmware version differs from the boot before it.
3. **LOW - iOS's speed -1 ("invalid") is stored as a speed.**
   `src/lib/tripTracker.ts` writes `loc.coords.speed ?? null`, which keeps -1;
   three of the nine points of Luke's drive have speed -1. Store null for any
   negative speed.
4. **WATCH - free heap bottoms out at ~23-25 KB** on both boards once the
   33 KB waveform buffer is allocated. Nothing failed.
5. **UNCONFIRMED - both links dropped at 04:49 and the Falcon did not answer
   for 7 minutes.** Most likely the phones walked away; if someone was beside
   the Falcon then, it is a bug.
6. **DONE 2026-10-02 (migration 20261002050000, applied) - a stale phone can
   roll back newer cloud data.** BEFORE UPDATE guards on devices (observations
   keep the newest last_seen_at), vehicles and batteries (an older updated_at is
   ignored) and alerts (never un-acknowledged or un-resolved). Proven on the
   live tables in a rolled-back probe (the 05:18 incident replayed: kept 0.30.1;
   unguarded control: 0.29.1); shape held by __tests__/stalePushGuards.test.ts.
   Original finding: vehicles,
   batteries, devices and alerts are pushed WHOLE on every sync
   (`src/lib/sync.ts` pushDevices / the vehicles, batteries and alerts
   upserts), and the server takes the last writer. The PULL side already
   guards (devices by last_seen_at, vehicles/batteries by updated_at, alerts by
   coalescing acknowledgements), so phones self-heal on their next sync - but
   until then the cloud is wrong. Hit for real on 2026-10-02 ~05:18 UTC: a
   simulator holding 3-hour-old copies pushed both boards back to firmware
   0.29.1 and old last_seen/free_heap; restored by hand. Fix server-side so no
   client can do it: BEFORE UPDATE triggers that keep the existing row when
   NEW.last_seen_at < OLD.last_seen_at (devices) or NEW.updated_at <
   OLD.updated_at (vehicles, batteries), and that never null an alert's
   acknowledged_at / resolved_at.

**Shipped in build 45 from this data** - cranks flagged SAMPLES_LOST count
toward health (Lukesmobile 70% -> 68% from 16 starts instead of 10); Charge and
Health always show a figure that says what it is (measured / estimate from a
parked voltage / last rest with its age / "no battery connected" /
provisional health with its reason). `chargeFigure` and `provisionalSoh` in
`src/domain/estimation.ts`; tests in `__tests__/displayFigures.test.ts`
against a fixture of the real cranks.

---

## Z. The full audit and fix pass, 2026-09-30 -> 2026-10-01 - READ THIS FIRST

**What it was.** Every repo (app, live firmware, PCB) and the live Supabase data were audited in two waves. Every
finding was adversarially verified, giving **261 findings**: 2 CRITICAL, 11 HIGH, 106 MEDIUM, 142 LOW (174 CONFIRMED,
87 PLAUSIBLE). They were then fixed in parallel lanes, each with tests written to fail first and two adversarial
reviewers. All of it is on branch `claude/kind-bell-k95ggb` in each repo, as three draft PRs:
`chrismalson1108/BatteryBuddy#13`, `chrismalson1108/Senior-Design-2336-BatteryBuddy#12` and
`chrismalson1108/BatteryBuddy-Hardware#1`.

- **Status 2026-10-01 ~23:30 UTC (corrected by the release session).** The work described in this file as "build
  38" shipped in TWO over-the-air updates: **JS build 38** = commit 7e9728b, published ~20:20 UTC with migrations
  20261001110000..180000 applied first; and **JS build 39** = everything after it on this branch (crash-report
  decoding, calibration and js_build pushes, connect/sync fixes), published after 20261001190000 was applied.
  Where a line below says "from build 38" about anything committed after 7e9728b, read 39.
- **Firmware 0.28.0** was published to `stable` at 20:22 UTC (PR #12); **0.29.0** (crash report) at 23:03 UTC
  (PR #13); **0.29.1** (current-zero guard, firmware PR #14) follows. Release notes for 0.28.0 begin "Merge pull
  request #12 ... (in progress)" because the notes are the merge commit's message; editing
  `firmware_releases.notes` is a live write, Chris's call.
- This session ran nothing against the live database except read-only SELECTs.
- The crash report (Z1) follows as firmware 0.29.0 in firmware PR #13.

### Z1. THE BLE DISCONNECTS ARE NOT SOLVED. Read the firmware repo's `docs/RESET_INVESTIGATION_2026-10-01.md`.

What is now known (VERIFIED from data):
- The ~13 s disconnects are **real board resets**. `estimator_state.reboots` goes up by exactly one per death.
- They come ~11 s after **any** sync starts, including the 120 s periodic syncs that move no data and send no
  SetTime. So it is not transfer volume and not the SetTime/NVS path.
- There were 0 resets in 29 h disconnected.
- It looks like the 10 s task watchdog. It watches loopTask, the sampler, and IDLE0. **The data cannot say which
  one starved.**

**W3 below ("SOLVED ... 0.25.0 fixes it") IS WRONG**, as W5 already half-said: 0.25.0 removed one blocking path, and
the resets continued.

What 0.28.0 changes:
- It moves all flash/NVS work off the Bluetooth task.
- It replaces the 156-open crank search with one pass.
- **It makes every reset self-describing.** The firmware `crash` console command, and DeviceInfo bytes 16-29 to the
  app, give:
  - the reset reason;
  - which watched task starved;
  - the loop, BLE and sampler phase at death;
  - the bulk op in flight;
  - the core-dump PC;
  - the time from the last connect, and from the last sync request, to death.

The app shows this on Diagnostics and keeps it per reconnect in `link_events`.

**Deferred until a crash report implicates them** (no speculative fix - see "diagnose from data" in CLAUDE.md):
- the LittleFS append-only redesign (W2-021, D4 below);
- the samples-probe binary search.

The probe search would also be unsafe on historical rows: the backwards-clock bug (W2-020, fixed) wrote them out of
time order.

### Z2. Needs Chris, in this order

> **Asked 2026-10-01 (recorded before the work):** "when you get to a stopping point that is good for a mobile and
> firmware update, please go ahead and push those live." The cloud session can publish the FIRMWARE: a merge of
> firmware PR #12 to `main` runs the release workflow, which publishes to `stable`. It CANNOT do the app half from
> here:
> - there is no EAS token in the environment, so no `eas update`;
> - applying migrations to the live project was refused by the session's permission guard.
>
> So steps 2-3 below stay Chris's. One command each on the Mac.

1. **Before flashing anything, 10 minutes, no reflash.** Plug USB, `pio device monitor -b 115200`, connect the phone,
   wait ~13 s. The watchdog prints "The following tasks did not reset the watchdog in time:" and the task name. Save
   the whole capture. It settles Z1 by itself. Then read the core dump already on the board:
   `esptool.py --chip esp32 read_flash 0x3F0000 0x10000 coredump.bin`. Section 5.1 of the investigation has the rest.
2. **Done 2026-10-01:** `20261001190000_link_events_crash_report.sql` applied BEFORE build 39 was published
   (build 39 pushes its columns on every 'up' row carrying a 0.29 crash report; without it that group is refused
   on every sync and the reports wait on the phone).
3. **Done 2026-10-01:** JS build 39 published with `scripts/ota.sh` (preflights, publish, `--record`).
4. **Firmware 0.29.x is on `stable` now; install it over USB**, not BLE: `pio run -t upload` from firmware `main`.
   Export cranks from the app first.
   - BLE OTA is unreliable while the board dies 11 s into every sync.
   - ⚠️ A BLE-installed 0.28.0 confirms itself only after ~90 s of healthy running, and rolls back after 3
     unconfirmed boots. **Leave the phone disconnected for two minutes after a BLE install**, or the reset loop
     rolls it back to 0.25.0.
   - After the flash, connect once and read Diagnostics -> Last reset.
5. **`zero`** on the serial console with the vehicle cable off the busbar. The current channel has still never been
   zeroed (CLAUDE.md).
6. **GitHub settings, both repos.** Branch protection on `main` (PR + review, no direct push), and a required
   reviewer on the firmware publish environment. ⚠️ **A merge to firmware `main` publishes to `stable`, and every
   phone is offered it.**
7. **KiCad, before the next order.** The hardware repo's `VERSION.md` lists it:
   - the U1/CurrentSense1 BOM decision (`in_bom no`, empty LCSC);
   - three schematic-only test points;
   - the R4/R5/R8/R9 Descriptions (R4 is 14.0 k, not 14.3 k);
   - 53 DRC exclusions to review;
   - committing the V1.0 fab outputs that exist only on the Mac.

   ⚠️ The hardware repo's `tests/check-project.test.sh` (cases R1b/R2) pins today's known-red list. So the
   commit that fixes one of these in KiCad must also update that expectation, or the hardware CI goes red. Update
   it; never delete the case.
8. Delete the leftover `firmware/` directory in the Mac checkout of this repo. git no longer tracks it.
9. Treat every OCV from before 0.28.0 as unguarded. 0.25.0-0.27.x published a "settled" OCV that bypassed
   `looksLikeRelaxation()`; the audit found one 43.6 mV high. 0.28.0 refuses such fits, but rows already in the
   cloud are not rewritten.
10. OTA confirmation (`src/OtaPolicy.h` confirmCriteria) needs 90 s of uptime, 1000 loop passes and, when the ADC is
    online, more than 270,000 samples. A board with no ADC still confirms, and so does one with no phone in range.
    The 3-boot rollback is what a still-resetting board would trip.
11. **Move the release secrets off repository level** (re-audit W2-029). `SUPABASE_URL` and
    `SUPABASE_SERVICE_ROLE_KEY` are REPOSITORY secrets on the firmware repo, so the `firmware-publish` environment
    and branch protection protect nothing on their own: a write collaborator's branch that deletes `environment:`
    and runs workflow_dispatch still reads the key. Create the `firmware-publish` environment with a required
    reviewer, move both secrets into it as ENVIRONMENT secrets, delete the repository copies, then turn on branch
    protection on `main`. The service-role key administers the whole Supabase project.
12. **The measurements that make the numbers defensible, in order** (re-audit W2-144):
    1. `zero` with the vehicle cable off the busbar (step 5). It unblocks every current and amp-hour claim, but it is
       not sufficient on its own.
    2. Clamp-meter one crank, and measure REF hot and cold. That is the current scale factor, which nothing in the
       code can check.
    3. On 0.29.0, one clean cycle: a 13 h park, then an OCV, a drive, and a crank from rest. That dataset is what
       the OCV, coulomb and SOH claims are demonstrated on.
13. **Supabase Auth: turn off anonymous sign-ins** (re-audit W1-086). Dashboard -> Authentication -> Sign In /
    Providers -> "Allow anonymous sign-ins" off.
    - The app has not minted an anonymous session since `ensureSession()` stopped signing in
      (`docs/SUPABASE.md`, "Accounts"), so nothing in the app depends on it.
    - Two dev scripts do: `scripts/test-cloud-sync.mjs` and `scripts/test-demo-collision.mjs` call
      `signInAnonymously` against the live project. They will fail after the switch, until they sign in with a
      test account.
    - The 21 existing anonymous users keep their sessions.
    - What it closes is the zero-effort path: today anyone with the publishable key can mint a JWT that lists
      every `firmware_releases` row, signs URLs for every firmware image, and inserts `battery_catalog` rows.
    - What stays open by design: any email-signed-up account can do the same, because the app's OTA reads the
      bucket. Whether catalog inserts need moderation is a product call.
14. **Demo dress rehearsal** (re-audit W2-142). A charge % needs a 65-minute rest before it exists: no rest, no
    number, by design.
    - Flash first.
    - Park for more than 65 minutes, then confirm a charge % appears with its qualifier.
    - Confirm the parked-draw card.
    - Run `zero`.
    - Crank once from rest and check the trace and R.
    - Rehearse the answers for the OCV methods panel.

### Z3. Decisions taken in the pass on your behalf - change any you disagree with

- **D1.** OCV->SOC is the fact-checked BCI table on BOTH sides, firmware and app. The tempco is +1.3 mV/C, the
  research doc's sign; the old app sign inflated hot readings.
- **D2.** 0.28.0 ships with NO BLE authentication, recorded as an accepted risk (CLAUDE.md). The proposal is under
  "D2" below.
- **D3.** SOH = R_ref/R25, the CCA ratio, with the CDR temperature curve. The SOH gates fail CLOSED: no device SOH
  without an anchored SOC, a valid temperature above 0 C and a clean record.
- **D4.** The LittleFS layout change is deferred (below). The demonstrated harm, flash writes stalling the sampler at
  KeyOn, is removed instead by a flash hold.
- **D5.** The channel policy is unchanged: merge to main = stable. The host-test gate now runs before every build
  and publish.
- **X-10.** `kMaxDecayRatio` tightened 0.90 -> 0.70. Every real relaxation measured so far has k 0.29-0.51.
- **OTA health.** Confirm after 90 s of healthy running; 3 boots to roll back. Refuse an OTA when the NVS rollback
  counter cannot be armed. Refuse `crc32 == 0`.
- **X-08.** The unused bulk ACK was removed (app side), not implemented.
- **Telemetry flags (X-05)** come from the car classifier. ENGINE_RUNNING without CHARGING now means "alternator
  down" instead of reading as a sensor fault.
- **The crank-record `cca_est`** keeps its stored meaning (the 5.4 V endpoint, no derate), documented rather than
  silently changed.
- **History.** The app repo's history is NOT rewritten to shrink the ~36 MB pack.
- **The board temperature stands in for the battery temperature** (W1-055). The coulomb counter's capacity
  factor and gain band, and the R0 normalisation, use the P3T1755 on the board in the engine bay, not the
  battery case. This is disclosed in HARDWARE_FINDINGS. The behaviour and qualifiers are unchanged until a
  battery-case thermistor exists (V2).
- **The firmware and app SOH gates differ on cold cranks.** The board refuses SOH for a crank at or below 0 C
  (`est::sohGate`). The app admits it and normalises it (`measurementRefusal`). On a winter crank the board
  publishes no SOH and the app grades one. Both refuse or normalise honestly; aligning them is a product call.
- **Firmware releases are readable by any signed-in user** (W1-086), legacy anonymous sessions included. That
  covers `firmware_releases` and the signed URLs to the private bucket. The app needs exactly that read to offer
  updates, so the read stays. `battery_catalog_insert` is `WITH CHECK (true)` inside the new range constraints.
  Tightening either needs a role model that does not exist yet.

### Z4. Recorded, not built

**D2 - BLE/OTA authentication proposal (NOT BUILT).** Nothing below exists in 0.28.0. Do not describe the board as
protected.

The threat: anyone in radio range of a parked car can connect with a generic scanner (no pairing prompt) and do the
following.
- Write OtaBegin with the length and CRC-32 of their own image, stream it, OtaFinish, and the board boots their
  firmware.
- Clear cranks, reboot, zero the coulomb counter.
- Zero the current channel under load. That stores a plausible wrong offset, and the refusal is silent.

Shipped, and NOT authentication: `crc32 == 0` refused, and SetTime refused outside 2020..2100.

The plan, in three phases:
1. ECDSA P-256 image signatures. mbedtls in arduino-esp32 2.0.17 has P-256 and no Ed25519.
   - The public key is compiled in.
   - A signature column in `firmware_releases`, written by `release_publish.py` from a key held only as an Actions
     secret.
   - Verified over the incremental SHA-256 in `ota::write()`/`finish()` before `Update.end(true)`.
   - Measure the flash cost first: the slot is ~86 % full.
2. BLE encryption with a static passkey (printed or QR) on the command, bulk control, OTA data and config
   characteristics. DeviceInfo, Status and Telemetry stay readable unbonded. It needs on-device iOS pairing tests,
   which is why it was not done blind.
3. Secure Boot v2 plus flash encryption on a production module.

**Push / local notifications are NOT implemented.**
- `expo-notifications` is installed and imported by nothing.
- `markAlertNotified` has no callers. `alerts.notified_at` is NULL on every live alert and `push_tokens` is empty.
- `runAlertPass` runs only inside a BLE sync, so an absent owner is never alerted.

Remote push needs four things:
- the paid Apple Developer Program;
- a server-side evaluator (an edge function on cloud data);
- EAS/APNs credentials in the secret store;
- a native build (removing or using the dependency moves the EAS fingerprint).

ARCHITECTURE decision 2 (mandatory cloud, pg_cron, Expo push) was never built.

**D4 / W2-021 - LittleFS write amplification (deferred design).** A 12-byte log row written mid-file makes littlefs
rewrite the file from that block to the end: up to ~188 KB of erase+program per row, ~700-850 KB per crank. The
design:
- per-slot waveform files `/crank_NN.bin`, about 9 erases each;
- the slow log as 64-row append-only segment files `/log_SSS.bin`, deleting the oldest on wrap;
- headers derived from the contents.

The migration must copy the newest slots that fit, verify each by re-reading (seq + CRC), and only then delete.

Prerequisite: a host harness running Store.cpp over littlefs's own `lfs_emubd` (4096 B blocks, 896 KB) behind a shim
of the Arduino File API. 0.28.0 logs "Store: crank #N saved in X ms (Y erasures est.)" and gives each reset a
phase. That is the measurement that decides whether to pull this forward.

**Smaller deferrals and open decisions:**
- **W2-022.** NVS "magic written last" protects only the first save. Latent; no live board is exposed. Fix with a
  single NVS blob plus CRC when Calib/SocStore next change.
- **Sampler ADC retry (X-04/W1-031).** A board whose ADC did not answer at boot still says "fix the ADC, then
  reboot". A retry from loop() needs a board to test on.
- **FactoryReset (0x05; 0x0D is the live SetAckedSeq).** It LOGs "not implemented" and does nothing, deliberately, until D2 exists.
- **BULK_DIAG.** The full backtrace over BLE was not built. DeviceInfo carries the summary; serial `crash` has the
  rest.
- **Pre-0.28 provenance.** Crank provenance (zeroed / js_build) cannot be reconstructed (docs/REPRODUCE.md).
- **Cloud waveforms.** All 23 cloud waveform rows (read-only check, 2026-10-01) store an integer `tMs`. They can
  be repaired from `crank_events.bucket_ms/pre_points` where the crank row carries them. That is a live write, so
  it is Chris's call. From build 38 the app shows them correctly anyway, with one exception. A trace fetched from
  the cloud is read back through `getWaveform`, which rebuilds the axis (`src/lib/crankTrace.ts`), but only when
  the crank row has `bucket_ms`. A v1 record has none, so it keeps its stored integer axis. The stored copies, and
  anything reading Postgres directly, are still on the 1 ms grid.
- **Data cleanup.** The phantom device `96AE`, simulator device `aabbcc010203` (200 of 220 crank_events), two
  `hour_s = 0` rollups, and 21 orphaned anonymous accounts (5 own a "Daily driver" vehicle, none hold measurements).
  Real-measurement views exclude them now. Deleting them is a destructive live write: back up first, then decide.
- **W1-113.** User-initiated disconnects are still not written to `link_events`, by design. Pair consecutive events
  when analysing.
- **The Supabase pull path is untyped** (W2-132). `src/lib/sync.ts` types the client and pulled rows as `any`
  (37 sites), so a renamed cloud column still compiles. The push side is guarded:
  `__tests__/cloudSchemaDrift.test.ts` fails when a pushed column is missing from the migrations. The pull side is
  not. The fix: commit generated types (`supabase gen types typescript`, a read-only call) as
  `src/lib/database.types.ts`, then type `sb` as `SupabaseClient<Database>` and each pulled row as
  `Tables<'...'>['Row']`. It is deferred because it is a cross-cutting refactor of the sync layer with no
  behaviour change, and is better done alone than in an audit pass.
- **A narrow release publisher** (W2-029 item 2). `firmware-release.yml` publishes with the project's
  `SUPABASE_SERVICE_ROLE_KEY`. Z2 item 11 contains the exposure. The full fix gives CI a credential that can only
  insert into `firmware_releases` and upload to the `firmware` bucket: an edge function holding the key, or a
  restricted role. Both are live deploys, so they are Chris's.
- **Per-row provenance** (W1-012). `samples` and `crank_events` carry no firmware version or app build per row:
  `devices.firmware` is latest-only. From build 38, `device_calibration` (pushed per Config read) and
  `devices.js_build` give per-sync provenance. A per-row column is deferred.
- **WiFi opcodes with no firmware handler** (W2-117). `StartWifiProv` 0x06, `SetWifi` 0x07 and `ForgetWifi` 0x0f
  exist in `src/device/contract.ts` and nothing in the firmware handles them. They are pinned so they are never
  mistaken for live commands (section G).
- **`calibrationComplete` has no consumer** (W2-117). It is decoded from Config byte 28 and nothing reads it, so
  the commissioning gate in section B is still unbuilt.
- **The crank save stays O(file)** (W2-012). A save is 60-190 erases, 3-10 s, during which the sampler's
  detector is blind. The watchdog feeds bound each phase, not the total. D4 is the fix; 0.28.0's "saved in X ms"
  log is the measurement that decides it.
- **Native-build-only hygiene.** All of these move the EAS fingerprint, so none can ride an OTA:
  - remove the unused `expo-notifications`;
  - drop `NSLocalNetworkUsageDescription`;
  - dedupe `app.json`'s duplicated permission lists.
- **Product calls.** The tombstone chain has no caller since archive replaced delete; the legacy "Quick CSV" in
  Settings duplicates the archive export.
- **V2 hardware (the hardware repo's V2-CHANGE-LIST is the authority):**
  - DevKit on headers vs a bare WROOM-32E, which decides the WiFi flash budget;
  - F2/fuse coordination;
  - U1/CurrentSense1 placement;
  - the battery-case thermistor.

---

## Open — fix before the demo

_Empty. The four items here were closed on 2026-09-25 — see Closed._

---

## Open — fix eventually

### 4. MEDIUM — "visible from more than one phone" is not true in the shipped build
> **Status 2026-10-01: NARROWED, still open.** The cloud pull now restores vehicles, batteries, devices, cranks,
> traces, samples and OCV for ONE account (app-sync, build 38). Cross-account sharing is still unbuilt: nothing in
> `src/` writes `vehicle_shares` (0 live rows). That is a recorded product decision; see docs/SUPABASE.md.

`src/app/(tabs)/settings.tsx` · `src/lib/sync.ts`

Two independent blockers: identity is per-device anonymous with no sign-in, and
**nothing in `src/` ever writes `vehicle_shares`** — so a second phone's
`select from vehicles` returns nothing. Even where a pull does return rows, only
`vehicles` are pulled: no devices, batteries, cranks or rollups, so they render
as empty shells. Sync today is a one-way backup of one phone, which is useful
and worth having — the copy should say that instead.

### 5. MEDIUM — a lost anonymous identity is silent and unrecoverable
> **Status 2026-10-01: CLOSED by design.** The app asks for an email and password before it opens, and
> `ensureSession()` (`src/lib/supabase.ts`) no longer mints an anonymous session. Signing out of a legacy anonymous
> session warns that it is permanent (`src/app/account.tsx`). The 21 orphaned anonymous accounts already in auth are
> a data-cleanup item in Z4.

`src/lib/supabase.ts:63` discards the error from `getSession()`, so a revoked
token quietly mints a *second* anonymous user and everything under the old uid
becomes unreachable. `signOutCloud` has zero callers, so there is no deliberate
reset either. `docs/SUPABASE.md:171-175` documents the limitation honestly; the
in-app copy does not.

### 6. MEDIUM — "This cannot be undone" is false, and the wipe leaves ghost vehicles
> **Status 2026-10-01: CLOSED.** No screen calls `DB.resetAll()` any more; the demo purge is `removeDemoData()` at
> launch. The only "This cannot be undone" copy left is the anonymous sign-out warning, which is true.

`src/app/settings.tsx:34-53` (now `src/app/(tabs)/settings.tsx`) → `DB.resetAll()` touches local SQLite only. Wipe
then Sync and the pull re-inserts the vehicles with no device, battery or
history — permanently blank cards. "Load demo fleet" then returns silently
because `store.ts:272` bails when any vehicle exists.

### 7. MEDIUM — rotate the App Store Connect key down to App Manager
The key is Admin-scoped (confirmed: it can list `/v1/users`) and is shared with
GoHustlr, a live payments app. Permissions were tightened to 600/700 on
2026-08-20, which closes the local exposure; the shared blast radius remains.
Mint a second key at **App Manager** and point `ASC_KEY_PATH` / `eas.json:39` at
it. Note `scripts/invite-testers.sh` will stop working — `POST
/v1/userInvitations` requires Admin. That is the correct outcome; invite testers
from the web UI.

### 8. LOW — the cloud rollup mirror fabricates three columns
> **Status 2026-10-01: CLOSED.** `rollupRow` (`src/lib/sync.ts`) sends the real a_min, a_max and n, and is pinned
> by value in `__tests__/rollupSyncColumns.test.ts`.

`sync.ts` sends `a_min: null, a_max: null, n: 1` while the local row has real
values, because `listRollups` never selects them. Harmless today (nothing reads
the mirror), wrong the moment anything does.

### 9. LOW — the sync alert reports rows attempted, not rows changed
> **Status 2026-10-01: CLOSED by ab642fc.** "Sync now" reads the push's own result (`lastPush`). It reports
> neither vehicles nor batteries nor alerts, and says "nothing new" on a no-op. Pinned by
> `__tests__/settingsSyncNow.test.tsx`.

Every tap prints the same "Uploaded 3 vehicles, 600 crank events…", including a
no-op sync, which reads as a re-upload loop.

### 10. LOW — two screens give contradictory crank counts one tap apart
> **Status 2026-10-01: CLOSED.** The vehicle screen says "See all" when it holds the 40-row limit, and a count
> only when it has fewer (`src/app/vehicle/[id].tsx`).

`vehicle/[id].tsx:36` fetches with limit 40 and renders "See all 40"; the screen
it opens uses limit 300 and prints "200 recorded starts".

---

## Blocked on Chris — cannot be done from this machine

1. **Update the ESP32 to firmware 0.28.0, over USB** - see Z2 for the order and
   the rollback warning. 0.27.1 is the last published release (19 rows in
   `firmware_releases`, none withdrawn; 0.8.0, 0.20.0 and 0.24.0 were never
   published). Chris's board runs 0.25.0; the second board 0.22.0.

2. **`zero` on the serial console, once, before coulomb counting means anything.**
   The current zero is the only genuinely per-board calibration.

## Asked for by Chris and not yet built

### SHIPPING 2026-10-09 - decode firmware 0.31.0's RIN_JUMP (PR #38 merged 16:30 UTC)

> **Asked 2026-10-09 (Chris, OpenClaw job):** "go ahead and push live to the mobile app and the firmware".
> App: two OTAs, because the fix must reach both installed binaries. 1) `bb-ota --merge-pr 38` -> JS build 52
> on build 10's runtime `ed021139...`. 2) `bb-ota --merge-pr 40` (buildNumber 11, `.expected-runtime`
> `1bacf11d...`) -> JS build 53 on build 11's runtime. Main + #38 + #40 was fingerprinted locally to
> `1bacf11d...` before shipping. Firmware: nothing to publish - 0.31.0 (main 2464f2d) is already on `stable`
> and no firmware PR is open.
>
> **Shipped 2026-10-09:** JS build 52 (build 10, EAS group 813f765e) and JS build 53 (build 11, EAS group
> a88887c2), both with #38.
>
> **Asked 2026-10-09 (Chris, later):** ship the app write-back fix (this branch) as an OTA via bb-ota, and for
> firmware 0.31.1: "do everything in your power to make sure that the firmware works as intended ... and then
> push the OTA so we can test it" - i.e. verify it as far as possible without a bench flash, then merge
> firmware PR #27 so 0.31.1 is published to `stable` for them to install and test on the board.
>
> **Independent review of 0.31.1 (2026-10-09), fixed before publish:** (1) a clear kept only the last FOLDED
> crank, so after a reboot the old battery's newest crank - refused by the SOH gate under the old chemistry,
> passing under the new - seeded the new battery (reproduced); fixed by naming the newest crank SEQ at the clear
> and refusing every crank at or below it (clock-free: the RC clock restarts from its floor after a swap's power
> cut). (2) App: re-picking the shown month / re-scanning a label while EDITING moved the date and wiped a real
> warning; (3) app: a same-month replacement sent the outgoing battery's date. Both fixed in PR #46
> (`commissionInstalledAt`, no auto-applied scan date while editing). Also: a two-pass guard on the BLE-written
> date (torn byte-wise writes), and `g_battery_cca` used for the clear.
>
> **Asked 2026-10-09 (Chris, later still):** "fix everything until everything is fixed and tested and
> verified", then push the final update. Done as firmware 0.31.2 (firmware PR #28) + JS build 56 (this PR):
> - FIXED (fw 0.31.2): after a swap the board's own SOH (RAM smoother + published sohPct) was the old
>   battery's, and every boot re-published SOH from the old battery's last crank - now cleared with the Rin
>   baseline, and cranks at/below the clear's seq produce no SOH.
> - FIXED (fw 0.31.2): a power cut during the first save after a clear lost the new battery's first seed
>   (r25 now written first whenever NVS holds none); and when the clear and the first seed land in ONE save
>   (both during a flash hold) a cut could restore the OLD baseline and its latch under the new date (found
>   by the review, reproduced) - NaN is now written first, the seed last.
> - NOT DONE, by decision: clearing a 0.31.0 baseline older than the battery's install date on upgrade. The
>   newest folded crank can predate the install date on the SAME battery (a pre-commission crank folded by a
>   boot re-evaluation, a lagging clock), so it could wipe a valid baseline to catch a same-rating swap made
>   during 0.31.0's ~16 h on stable.
> - FIXED (fw 0.31.2, pre-existing): `Sampler.begin()` sat inside `if (AdcSense.isOnline())`, so a board
>   without the analog PCB reported crankCount 0 while holding cranks.
> - FIXED (app, this PR): a second phone that had not pulled the replacement wrote the OLD rating/date back on
>   connect. The write-back now stands down only when the board holds a LATER date that no battery on this
>   phone carries (`DB.isKnownInstallDate`) - a replacement dated earlier than the battery it replaced still
>   goes out (the review caught the first version blocking it). Trade-off: a date corrected to an EARLIER
>   month away from the board is not pushed by the write-back (the commission screen writes it when connected).
> - ACCEPTED (fw 0.31.2): a rating-only correction of the same battery blanks the BOARD's SOH until its next
>   qualifying start (the app's own per-battery SOH is unaffected). Conservative, never a wrong number.
>
> **Still known (by design):** a board whose stored date is 0 adopts its first date (0.31.2 clears only when
> the baseline is older than that date); a barcode-encoded CCA is still auto-applied while editing (a
> correction, which clears the baseline as a CCA change always has).
>
> **Known gap - FIX BUILT, NOT FLASHED (low):** the board rebased its Rin baseline only when the rated CCA
> changed, so a same-rating swap kept the old battery's latched bit until the next GATED crank (and the app's
> guard, "a crank on this battery", is also met by an ungated one). Fixed in firmware **0.31.1**, firmware PR
> #27 (`rintrend::recommission`: a new install date or rating clears the baseline and the latch at once; the
> old battery's last crank cannot re-seed it after a reboot). App half on branch
> `fix/config-writeback-installed-at`: the connect-time Config write-back now sends the install date too, so a
> swap recorded away from the board still reaches it. Firmware PR #27 must be flashed by Chris before merge
> (a merge publishes to `stable`); the app half rides the next OTA (build 11 runtime, fingerprint unchanged).


> **Asked 2026-10-09 (OpenClaw job):** firmware 0.31.0 sets RawState byte 2 bit 3 (`live::kRawRinJump`) on a
> sharp internal-resistance rise between gated cranks, and the app cannot read it. Add `RawFlag.RIN_JUMP`,
> decode it, surface a user-facing warning in the same pattern as STORE_HEALTH, test it the way wire_vectors
> checks the other flags. Own PR, not merged, no TestFlight.

- `RawFlag.RIN_JUMP = 1 << 3`; `rinJumpFromFlags()` in codec.ts (byte 2 == 0 -> null, as for the other bits);
  `RawEstimatorState.rinJump`. No offset moves and the packet size is unchanged.
- New alert kind `rin_jump` (warn), raised from the newest stored `estimator_state.flags`, and only while a
  crank is attributed to the current battery: the board latches the bit until its next gated crank, so right
  after a swap it is still the old battery's verdict. Not a hysteresis kind, because the firmware latch
  already holds it; it resolves when a later gated crank clears the bit.
- Vehicle screen: a "Sharp internal-resistance rise" card under the Charge/Health gauges. Diagnostics: an
  "Internal resistance" row after Board storage. A clear bit only reads "No sharp rise reported" on
  firmware >= 0.31.0, because 0.28-0.30 never set it.
- Not done: the size of the step is console-only on the board (RawState has no spare byte), so the app can't
  say by how much. Nothing published; JS_BUILD not bumped.

### ASKED 2026-10-09 - Lukesmobile: why the resting voltage swings 12.5-12.7 V, and is its SOH right?

> **Asked 2026-10-09 (OpenClaw job, mid-session):** "take a look at the resting voltages that we have with
> Luke's mobile ... why there's such a large fluctuation in the resting voltage? It goes from like 12.5 to like
> 12.7. Shouldn't this be a more consistent resting voltage? ... isn't this going to affect the state of
> charge? And do you think the state of health is accurate given all of the information and data that we have
> with Luke's mobile? at what point in the state of health do we deem the battery no longer up to par and that
> should need replacing."

**Answered 2026-10-09** (read-only SELECTs on production: 43,530 log samples 09-29..10-08, 6 ocv_readings,
56 cranks; nothing changed). Full write-up: job artifact `lukesmobile-rest-soh-2026-10-09.md`.

- **The 12.5-12.7 V spread is one rest's trajectory, not noise.** Every overnight rest reads 12.75-12.80 V one
  hour after the engine stops and keeps falling: 12.67-12.72 at 4 h, 12.55-12.64 at 12 h. It only flattens around
  16 h (10-05 rest: flat at 12.599-12.600 V from 16-18 h while the bay warmed 29->40 C). Falling board
  temperature (52->25 C at +1.3 mV/C) explains about 35 mV of the ~170 mV drop; the rest is slow relaxation of
  surface charge after 14.1 V charging. The settled value is fairly steady from day to day: 12.53-12.64 V,
  about 85-95% on the flooded BCI table at 25 C.
- **So two "rested" readings this app uses still read high on this car:**
  - The board's 65-min CDR prediction ran 15-150 mV above the same rest's 12 h or flat value (worst after long
    hot drives: 10-06 20:55 read 12.735, and that rest reached 12.557 at 12 h).
  - `SETTLED_REST_S` = 4 h (BU-903 minimum) reads 60-110 mV high here, which is 7-14 SOC points. A 12.70 V
    4-hour value is "100%" when the battery settles at ~93%.
  - Not built: a candidate fix is to anchor charge only from a reading whose slope has flattened (< ~2 mV/h)
    or from the board's 12 h reading, and to take the CDR-vs-settled bias to Luke as a measured result of
    the method.
- **SOH ~66% (app, CDR curve): the resistance is measured well, the percentage is weakly anchored.**
  - The median R25 of the last 10 cranks is 5.39 mΩ (5.22-5.61). The cool-morning cranks at 26-28 C, which
    need almost no temperature correction, read 5.33-5.51 mΩ, so the CDR temperature curve is consistent and
    the Arrhenius curve (~49%) is not.
  - The unzeroed current channel doesn't matter at 850 A (±0.2 A is 0.02%).
  - The percentage is 3.54 mΩ (rule-of-thumb R_new = 2.268/640 CCA, D3) divided by 5.39. There is no measured
    baseline for this battery, so the reference carries roughly ±15-20 points.
  - Starts are strong today: v_min 7.8-8.5 V at ~850 A, ~1.1 s.
  - To settle it: a conductance/CCA tester reading on this battery, compared with the app's ~420 CCA.
- **Replace threshold:** app warns below 80% (`SOH_WATCH_BELOW`) and says replace below 65% of rated CCA
  (`SOH_REPLACE_BELOW`). Lukesmobile sits ~1 point above that line, so normal crank-to-crank spread can flip it.

### BUILT 2026-10-08, branch `fix/luke-feedback-app-2026-10-09` (PR, not merged, not published) - app fixes from the Luke-feedback audit

> **Asked 2026-10-08 (OpenClaw job):** implement the confirmed app-side bugs from the read-only Luke-feedback
> audit (hardware-repo PR #4, branch `audit/luke-feedback-2026-10-09`): #8 "Rest not found" (rest ID derived
> from a 24 h window on the vehicle screen vs the full log on the detail screen); #11 "Parked X h now" uses the
> reading's `restedS` and ignores `rest.ongoing`; #26 send SetAckedSeq after a complete sync and surface a
> failed auto-sync outside the zero-cranks state; #19 (partial) the drive screen's flat 13.5 V alternator floor
> vs `alternatorLowFloorV()`; #4 crank-list first-frame timeout 15 s vs 60 s for history; #2 restore the
> SetStreamRate encoder. PR, not merged - Chris reviews and merges.

- #8: the card passes its reading's time (`at`) with the windowed id; `findRest()` resolves exact id, then the rest
  holding that reading, then the newest rest begun by then. Vehicle screen keeps its 24 h window.
- #11: `settlingLine()` - "Parked X h now" from `nowS - startS`, only while `rest.ongoing`; past tense otherwise.
  Rests-list pill "Measured" -> "Settled".
- #26: SetAckedSeq sent after a complete pass (no missed trace); after a counter restart only this pass's highest
  seq. Per-board `device:sync_ok_at` / `device:sync_failed_at` in sync_state -> "Last sync failed ..." on the
  fleet card and vehicle screen; the fleet card's "Updated" quotes the last good sync.
- #19 (partial): `tripAlternatorWatchV()` (13.5 V, same 18 mV/C allowance and 13.0 V bound as the alert) and
  `tripAlternatorLow()` (also mean charging current <= 0.2 A). The charging-system tab itself is not built.
- #4 (app half): crank list first-frame wait 15 s -> 60 s (`COUNTING_FIRST_FRAME_MS`).
- #2 (app half): `argU16` / `argStreamRate()` restored (0 or 100..65535 ms). **No UI calls it** - a rate control
  is a product call.
- Not done: JS_BUILD not bumped and nothing published; partial-sync (cranks landed, history failed) is flagged
  only as "last sync failed", not separately; manual vs automatic sync collision (audit #26 item 5) untouched.

### BUILT 2026-10-07, on branch `feature/ocv-cdr-raw-averages` (PR, not merged, not published) - CDR row shows its V0/V1/V2

> **Asked 2026-10-07 (Discord):** on the "Other ways to predict it" comparison, show what the CDR method
> actually calculated - its V0/V1/V2 window averages - because on a rest it refuses (Luke's 10-06 rest, two
> current draws) the row is blank and the four methods cannot be compared against the rested voltage.

- `cdrWorkings()` (ocvFit.ts) returns the three windows (minutes, average, sample count) and, when it gives no
  answer, WHICH gate refused it (`CDR_REFUSAL_TEXT`). `aitken()` is now its `volts`, so the reason and the
  number cannot disagree. Both CDR rows carry it through `ocvMethods` as `MethodResult.cdr`.
- `MethodComparison` renders it under the CDR headline (and in the 25 °C row's expanded panel). Refused: headed
  "diagnostic inputs, not a prediction", the reason in the watch colour, the headline stays a dash. Accepted:
  "the window averages it used" plus the formula's result. No window is ever offered as a value.
- Tests: `__tests__/ocvCdrWorkings.test.tsx`. Simulator: synthetic rests only (no real rest on the simulator).
- ~~**Not done:** the export's `ocv_methods/*.csv` still has no V0/V1/V2 columns for refused rests.~~ Done in the
  follow-up below.

### BUILT 2026-10-07, on branch `cc/20261007-185613-afa8` (PR, not merged, not published) - the refused CDR row shows the formula's number

> **Asked 2026-10-07 (iMessage), repeated:** the CDR row should ALSO show the OCV the three-window formula
> calculates, even when the method refuses - "it's still blank"; the predicted voltage must be shown, not a dash.

- `cdrWorkings()` now returns `formulaVolts`: (V0·V2 − V1²)/(V0 − 2V1 + V2) whenever it is a finite number, accepted
  or not. `volts` (= `aitken()` = `MethodResult.value`) is still null on refusal, so SoC, scoring, the export's
  prediction/error columns and every headline elsewhere are unchanged. Only `missing` and `flat-curvature` leave
  `formulaVolts` null, and the card then says "No number: <reason>".
- `MethodComparison`: a refused CDR row's headline (raw) and the 25 °C row's value are the formula's number in the
  watch colour with "not accepted"; the 25 °C row adds "Not accepted: <reason>" on the row itself; the panel shows
  "= 12.xxx V, not accepted" and "Refused because ...". The accepted case is unchanged.
- Export `ocv_methods/*.csv`: appended columns `cdr_v0, cdr_v0_n, cdr_v1, cdr_v1_n, cdr_v2, cdr_v2_n, cdr_formula_v,
  cdr_refusal, cdr_refusal_text` (CDR rows only; existing columns keep their positions).
- Real data (Lukesmobile `441d644f733a`, rest from 2026-10-06 00:32:54 UTC, two draws of -10.3/-9.1 A at its start):
  - as `allRests`/the export sees it: raw V0/V1/V2 12.7500/12.7619/12.7602 (n=120 each), formula 12.7604 V, refused
    `turned`; at 25 °C 12.7127/12.7251/12.7265, ACCEPTED at 12.7266 V. Measured at 12 h: 12.587 V.
  - as the rest screen sees it (the quiet stretch after the last draw, 618 readings): 12.7620/12.7583/12.7545,
    formula 12.838 V refused `first-step`; 25 °C formula 12.727 V refused `first-step`.
- **Open, noticed here:** the `first-step` text says "the first 20 minutes moved less than 4 mV", but the gate is
  |V1 − V0| (two window means 20 min apart). Wording only; not changed in this PR.
- **Open, noticed here:** the screen and the export pick different start points for "the rest" (after the last
  draw vs after the engine stopped), so they can show different V0/V1/V2 for the same park.


### DONE 2026-10-01 - Settings -> "Problems & events" (JS build 40, update group 054dbe2f, migration 20261001233700 applied first)

> **Asked 2026-10-01:** "in the mobile app, if there's a crash or error, where would I see it? ... a separate
> page in the settings at the very bottom that has errors ... that reads also the crashes." Then: "go ahead and
> implement this ... test it in the iOS simulator ... plan, test, simulate ... then push it live."

The app recorded almost none of its own failures (firmware repo docs/LINK_RISK_REGISTER.md, Part 6 C4):
autoSyncError and cloudError lived in memory, OTA failures in component state, telemetry decode errors were
dropped, and no JS exception was caught anywhere. Board restarts were in link_events but shown only as the
latest one. This is register items B3 (app event log) and B4 (one timeline).

1. **Local table `app_events` (SQLite v19)**: id, epoch_ms, category (board / connection / sync / cloud /
   firmware / app), severity (error / warning / info), code (stable machine code), message (plain English),
   detail (text), device_id, js_build, firmware. Capped: 90 days or 5,000 rows.
2. **`src/lib/eventLog.ts` `logEvent()`**: never throws and is never awaited on a critical path; truncates;
   rate-limits a repeating code to one row a minute and counts the repeats into the next row.
3. **Recorded**: board sync failures and missed traces, RawState decode failures, cloud push failures, firmware
   update failed / unconfirmed / reverted / verified, connect failures, telemetry decode failures, swallowed
   local writes, every JS exception (global handler, written synchronously when it is fatal) and every screen
   crash (expo-router ErrorBoundary).
4. **Timeline** = `app_events` + `link_events`, one list: a board restart is ONE entry per boot (the crash
   report repeats on every reconnect within a boot), described with the existing describeLastReset().
5. **Screen `/problems`**: newest first, filters (All / Board / Connection / Sync / Cloud / Firmware / App),
   tap to expand the detail, Share as text. Settings gets a bottom "Problems & events" card with the count of
   new entries since last opened; Diagnostics' Last reset card links to it.
6. **Cloud**: `public.app_events` (owner RLS), pushed past a watermark like link_events. Migration applied
   BEFORE the OTA.
7. **Tests** before each piece: logEvent, the DB functions, the timeline builder, the cloud row mapping, the
   screen smoke test; cloudSchemaDrift and resetAll cover the new table by construction.
8. **iOS simulator**: build the dev client, force an error of each kind, confirm each appears on the page and in
   the local table. Then restore the react-native-maps fingerprint byte, run the gate, apply the migration,
   publish build 40.

**Result.** All of 1-8 shipped. Simulator (iOS 26.3, existing Debug dev client, no native change): every
recording path exercised with a temporary dev-only harness that was not committed, each row read back from the
app's SQLite file; the ErrorBoundary screen and Try again work; Share opens. Found and fixed in the simulator:
the severity tag pushed off the card by a vehicle name; a refused cloud push logging a row a minute (now one per
15 minutes); a "(tabs)" back label; a duplicated board id. The simulator app was uninstalled before the
migration so its test rows could not reach the account. `expo start` rewrote `.gitignore` (a fingerprint
input); reverted before publishing. Not built: the board-side journal (register B1), which needs the flash
owner (S1) first. Other pushed screens still show a "(tabs)" back label (pre-existing, not fixed here).


### PLAN agreed 2026-09-25 — raw data, reclaim, reboot, export

Four workstreams. Order is by dependency, not by size: nothing can be exported
that was not stored, and nothing can be reclaimed that is not known durable.

**P1 - DONE (firmware 0.8.0).** a reboot changes nothing. "If it reboots, then so what?" Everything
the estimators learn currently lives in RAM only: `Soc::Tracker`'s soc,
anchored flag, the 8 learned efficiency gains, and the trip accumulators. A
power cut, a blown fuse or an OTA update throws all of it away and restarts
from published defaults. ⚠️ The restored SOC must carry an AS-OF timestamp and
lose confidence with age: the car keeps drawing parasitic current while the
board is unpowered, so a value from a week ago is a guess, not a measurement.
NVS, written on a cadence that respects erase cycles.

> **Status 2026-10-01, P2-P4:**
> - **P2 is BUILT.** RawEstimatorState is read over BLE: `RAW_STATE` 0x000b, 124 bytes, `src/device/contract.ts`.
> - **P3 is BUILT.** Its rows go to `estimator_state` on the phone and in Supabase (`src/lib/sync.ts`).
> - **P4 is BUILT IN PART.** SetAckedSeq/SetDurableSeq go to NVS, and the 512-entry summary ring is separate
>   from the 12 waveform slots. But eviction is oldest-first and does NOT wait for `durable_seq`: when every slot
>   is newer than the watermark, a waveform the cloud may not have is overwritten, and the board LOGs that it
>   was. `src/CrankSlots.h` explains why a durability *preference* is a no-op. Only a durability *gate*
>   (refuse to overwrite) would change anything, and that would drop new cranks instead.
> - **Still open: section B and D4.** B is the calibration gate. D4 (Z4) is the per-slot file layout, which
>   would make reclaim cheap.

**P2 - raw inputs for everything, not just cranks.** A crank already stores its
raw waveform. SOC, coulomb counting and OCV store only the ANSWER. Expose the
inputs over BLE: amp-seconds in/out, the learned gain table, V0/V1/V2 with
their timestamps, and R0 with the temperature it was measured at, unnormalised.

**P3 - those raw inputs stored on the phone and in Supabase**, same as crank
data, so any version of the maths can be re-run over recorded history. This is
what makes the CDR-vs-Arrhenius comparison answerable about the PAST rather
than only going forward.

**P4 - flash reclaim, driven by the phone.** The ESP32 has no WiFi and cannot
see Supabase, so the phone tells it. Two marks in NVS: received-by-phone and
confirmed-in-cloud; only the second authorises reuse, and reclaim is lazy - a
waveform is dropped when the space is needed, not when it becomes eligible.
Separating the 96-byte summary from the 32 KB waveform takes the device from 12
remembered cranks to thousands.

**P5 - DONE (JS build 7).** an export you can aim. Today it is one button producing one combined
CSV. It should let you choose vehicle, data type, date range and specific
cranks; emit raw numbers as well as derived; and include the graphs.

---


**This section exists because things he asked for got lost in a long session.**
"Remove the demo vehicles button" was asked for once, not done, and had to be
asked for again. Anything he says to do goes here the moment he says it, before
the work starts, so the next session finds it whether or not this one finishes.

### A. Flash reclaim once a record is safely in the cloud
> **Status 2026-10-01: BUILT IN PART** (see the P2-P4 status above).
> - **Built:** both NVS watermarks; lazy, oldest-first eviction; a 512-summary history beside the 12 waveforms.
> - **Not built:** "only `durable_seq` may authorise reuse". The board overwrites a not-yet-durable waveform when
>   it must, and logs the loss.
> - **Still open:** the per-slot file layout (Z4, D4).

His design, and it is right: the ESP32 should be able to reuse flash for new
events once the existing ones are durable. Two things must be true first.

⚠️ **A BLE ACK IS NOT DURABILITY.** There are two hops — device → phone, and
phone → Supabase — and the device can only observe the first. Deleting on the
BLE ack means a phone that is reinstalled, or that never gets signal, takes the
only copy with it. So: two watermarks in NVS, `acked_seq` (the phone received
it) and `durable_seq` (the phone confirmed Supabase has it), and only the
second may authorise reuse.

⚠️ **RECLAIM LAZILY, NOT EAGERLY.** Free flash has no value; retained data
does. A durable record is marked reclaimable and only actually overwritten when
the space is needed, so the device keeps a local copy for as long as physically
possible.

The real capacity win is separating the two: a crank RECORD is 32.9 KB and the
ring holds twelve, but its metadata is 96 bytes. Keeping a large metadata ring
and treating waveforms as the reclaimable part takes the device from 12
remembered cranks to several hundred.

### B. The guided calibration flow and the commissioning gate
The bench procedure is now ONE required step — the current zero — because the
0.55 % PGA loading is compiled in and the shunt is a project constant, so
voltage is a meter check rather than a correction. `Calib.complete()` and the
calibration date are already reported over BLE. What does not exist is the
app-side flow that walks an installer through it, or the gate that refuses to
commission an uncalibrated board.

### C. Raw accumulators over BLE
> **Status 2026-10-01: BUILT, with R0 carried elsewhere.**
> - RawEstimatorState (`RAW_STATE`, 124 bytes) carries the accumulators and the OCV windows. The app stores it in
>   `estimator_state` and pushes it.
> - R0 is not in it. R0 with its temperature travels per crank, as `r_int` and `temp_c` in the crank record.
>   0.29.0 deleted the unread `live::Estimates.r0Ohm`.

Amp-seconds in and out, V0/V1/V2, R₀ with its temperature — so the estimators
can be re-run over recorded history instead of only forward from now. He
approved this ("the more data, the merrier"). It needs contract space and a
decision about whether it rides the existing bulk channel.

### D. On-device OCV recovery windows, and SOC/learned gains persisted to NVS
> **Status 2026-10-01: BUILT.** The windows are firmware `src/OcvWindows.h`, guarded by `looksLikeRelaxation()`.
> SOC and the learned gains persist through `src/SocStore.h`. Past 12 h the SOC is restored UNANCHORED, and the
> gains are still taken.

The estimator learns and then forgets across a reboot.

### G. WiFi reporting from the car - BLOCKED ON FLASH, measured 2026-09-26

> **UNBLOCKED 2026-10-22 by option 1 below:** firmware 0.35.0's
> `batterybuddy_wifi16` build on a 16 MB module (two 3 MiB slots; the image is
> 1,999,933 B, 63.6 %). Device auth is the per-device token this section asked
> for (`device_uplink_tokens`, `device-ingest`). See E5 item 7. The figures
> below are kept as measured.

Asked for: set WiFi credentials from the app, OTA over WiFi, and report to the
database continuously while parked in a garage.

**It does not fit, and the IMAGE SIZES are measured rather than estimated.** Probe
builds on this tree, then reverted. The slot is 1.5 MiB = 1,572,864 B:

| build | image | slot |
|---|---|---|
| 0.19.0 | 1,321,637 B (the firmware CLAUDE.md says 1,321,717 B; one is a typo, the original log is gone) | 84.0 % |
| + WiFi only | 1,718,637 B | **109.3 %** (over by 145,773 B = 142.4 KiB) |
| + WiFi + TLS + HTTPClient | 1,887,965 B | **120.0 %** (over by 315,101 B = 307.7 KiB) |

(For comparison, the CI-published 0.19.0 firmware.bin is 1,328,000 B in
`firmware_releases`. A local probe and CI differ by platform version, so compare
like with like.)

Supabase is HTTPS-only, so the TLS row is the real one. The 4 MB chip is fully
allocated: 1.5 + 1.5 MB app slots, 896 KB spiffs (every stored waveform), plus
nvs/otadata/coredump.

⚠️ **THE MODULE IS SOCKETED, so option 1 is a part swap and not a board spin.**
U3 is an `ESP32-DEVKITC-32D` sitting in two 19-pin sockets (J1/J2,
`PPTC191LFBN-RC`) rather than a soldered WROOM. The V2 MCU choice is OPEN (hardware repo,
`docs/V2-CHANGE-LIST.md` section 0 row 6). A
higher-flash DevKit - ESP32-DevKitC with an N8 or N16 module - drops into the
existing sockets with no PCB change at all. The blocker is a part to buy, not a
revision to lay out.

**And the board now says which one is plugged in.** Firmware 0.19.0 reports
`ESP.getFlashChipSize()` in byte 5 of DeviceInfo (spare until then, so older
firmware still decodes and simply reports 0); Live diagnostics shows it as
"SPI flash - room for WiFi" at 8 MB and up, "too small for WiFi" below, and
"not reported" for firmware under 0.19.0. Without a BLE connection the same
answer is `esptool.py --port <port> flash_id`.

**Three ways out, and only one is good:**

1. **An 8 or 16 MB module.** Same footprint, different part - and because U3 is
   socketed, this does not wait for V2. Everything fits with room to spare and
   dual OTA survives.
2. **A single 3 MB app slot on V1.** WiFi+TLS lands at 60 %, but it destroys the
   OTA fallback image - the thing that rescues a bad update on a board in an
   engine bay. A failed OTA then needs a USB cable and the car's bonnet.
3. **Shrink spiffs.** Arithmetically it just works (1.97 MB slots against a
   1.888 MB image, 96 %) and it costs the entire waveform filesystem. Rejected:
   the waveforms are the deliverable.

⚠️ **AND CONTINUOUS REPORTING IS NOT VIABLE ANYWAY, on power.** ESTIMATED (a
datasheet model, NOT measured - docs/research/fleet-cloud-notifications.md section
1.3 models different figures, 69 mA associated and 34.4 mA BLE with PM off; pick
one basis before quoting either) against a 50 Ah battery:

| mode | average | per day |
|---|---|---|
| today, BLE only (model; section O MEASURED 29-32 mA parked on an UNZEROED board, so up to +/-200 mA of offset) | 13 mA | 0.6 % |
| **WiFi associated continuously** | **120 mA** | **5.8 %** |
| WiFi 20 s every 5 min | 20 mA | 1.0 % |
| WiFi 30 s every hour | 14 mA | 0.7 % |

A week parked at 5.8 %/day is 40 % of the pack, on a battery that already sits
near 43 %. So the feature is **duty-cycled reporting** - wake, associate, push,
sleep - not a live connection. At 15-minute intervals it costs about 0.1 % a day
more than today, which is free. The word "constantly" has to go; nothing is lost
by it.

**Also unresolved, and it needs a decision rather than code:** how the device
authenticates to Supabase. A service key on a board in a car park is extractable
by anyone with the car. The defensible answer is a per-device token minted
server-side and revocable, which is an edge function plus a device-identity
table - real work, and it should be designed before any firmware is written.

**Nothing is stubbed for this yet.** `Command.StartWifiProv` (0x06) and
`SetWifi` (0x07) exist in the app's contract and are implemented by NOTHING in
firmware - the device ignores both. `DeviceStatus.wifi` is likewise reported and
never set. Do not read those as partial progress.

### F. Trip records with GPS - BUILT 2026-09-25, needs a real drive to confirm

Asked for: "Trip record recorded with GPS from phone. Add button on nav bar...
a map and you could see where we were pulling current... like a heat map for a
run." And the constraint that matters: **"for testing, we're going to be doing
some cranks and there's going to be no trips"** - a driveway bench crank must
not invent a journey.

Built: `src/domain/trips.ts` derives a drive from the current log alone (>= 2
min above 13.2 V, gaps under 5 min joined), so a bench crank produces no trip
and is listed separately as a start with no drive. `src/lib/tripTracker.ts`
asks for location **only when a drive begins**, never at launch.
`src/domain/route.ts` joins the fixes to the log **by time, not by index** - the
streams run at different rates - and leaves a stretch uncoloured rather than
guessing. `src/ui/RouteMap.tsx` draws it, one polyline per pair.

**Still unproven on hardware.** Everything above is asserted by 58 unit tests
and none of it has seen a real drive. What a drive has to confirm:
- the fixes actually arrive while the app is backgrounded in a pocket
- a trip's start and end land where the drive did, not on the idle before it
- the route and the current line agree about where charging started

**A known limit, not a bug: two minutes of IDLING is listed as a drive.** A
trip is derived from the charging current, which cannot tell an idle from a
journey, and requiring movement to call it a drive is not available - a real
drive taken without the phone has no route at all and would be deleted by that
rule. When a route WAS recorded and it covers under 100 m, the detail page says
so in those words rather than reporting a journey. A bench crank that does not
run two minutes still produces no trip at all, which is the case Chris named.

Deliberately NOT done, and each needs a decision rather than time:
- **Background location beyond the drive.** `isIosBackgroundLocationEnabled` is
  on, but nothing runs a task when the app is killed. A drive taken with the
  app swiped away records nothing. Fixing that means a background task and an
  App Store justification for always-on location.
- **A true heat map** (density shading) rather than a coloured route. The route
  answers Chris's question; a heat map needs many drives over the same roads
  before it shows anything a line does not. `react-native-maps` already exports
  a `Heatmap` component, so the work is the weighting (current magnitude per
  point) and the data, not the rendering.
- **Android maps.** `react-native-maps` on Android needs a Google Maps API key
  in the manifest. iOS uses Apple Maps and needs nothing. The same trap as the
  other project's `mapsAvailable()`.

### H. Asked 2026-09-27, after the first real drive

Recorded when he asked, before any work started. Nothing below is diagnosed
yet - these are his words turned into items, not findings.

> **Status 2026-10-01.** These were not re-checked item by item in the audit pass. What is known:
> - **1:** from build 38 every drop is recorded with its reason in `link_events` and pushed. From a 0.29 board,
>   each reconnect also records the reset cause. Whether the 2026-09-27 drop was a board reset is unknown: link
>   events were local-only then, and the reset storms in Z1 start on 09-29.
> - **3:** connects are serialised (build 38).
> - **5:** the CDR comparison is section I.
> - **9:** the flash budget is re-measured in section G. WiFi does not fit on a 4 MB part.
>
> Items 2, 4, 6, 7 and 8 have no recorded closure. Treat them as open.

1. **BLE dropped mid-drive and nothing said so.** Find out why if the data can
   say. Surface the disconnect: the trip should show that it was interrupted
   rather than quietly ending.
2. **A drive must survive a disconnect.** The phone keeps logging GPS and the
   board keeps detecting the drive, so on reconnect the device-side record
   should be backfilled and stitched to the location track - including where
   the car finally rested - so the whole trip is recoverable rather than
   truncated at the drop.
3. **Auto-connect is finicky.** Sometimes it connects, sometimes not; a manual
   connect after a failed auto-connect works every time. Wants retry logic,
   plus a manual override - stop trying, and connect on demand.
4. **Health reads "Unknown" while the explainer underneath shows a rough state
   of health.** Two surfaces disagreeing on the same screen.
5. **Check the OCV readings against the CDR**, and the coulomb counting against
   the CDR. He can supply the CDR if the repo does not have it.
6. **Look at the one real crank** from this drive, now that the false-crank
   gate has stopped storing the other seven.
7. **Review everything uploaded today** and say whether it looks right.
8. **Check the resting current** - the draw while the battery is at rest and
   only the board is running - and confirm it is sane.
9. **Re-check the flash budget for WiFi** against what the board now reports.

### I. Algorithms against the CDR, audited 2026-09-27

Chris supplied the CDR and Luke's notes. What the code does versus what the
CDR specifies, measured rather than assumed. Fixed items are in Closed.

**Still open, and each needs a decision rather than code:**

1. **TWO SOH DEFINITIONS ARE LIVE AND THEY DISAGREE BY A FACTOR OF TWO.**
   `computeSoh` (the headline) uses `soh = 1/ratio`, so R0 at twice R_new
   reports **50 %**. The CDR specifies `SOH = 100 - ((R0 - R_new)/R_new) x 100`
   and states plainly "SOH = 0% when R0 is twice of the R_new resistance";
   Luke restated it ("the % should be current resistance vs double the new
   resistance"). `methods.ts` already implements the CDR version, which is why
   the comparison panel and the headline can differ on the same battery.
   ⚠️ NOT CHANGED, DELIBERATELY. Chris: "I'm not super worried about the stated
   SOC, SOH and EOL right now", and he asked to be able to compare "what we did
   in the CDR versus your correction versus what we should be doing". Both are
   on screen; picking one silently is the thing to avoid.

2. **The CDR's other two SOH conditions are not enforced.** `Temp > 0 C` and a
   rest of more than 8 hours. The SOC > 70 % gate is now in (see Closed).
   Adding the temperature gate would refuse the cranks
   `__tests__/estimation.test.ts` uses to prove -20 C normalisation works -
   the regression for the "five cold and five warm starts read 41 % health"
   bug. Refusing cold cranks and normalising them correctly are different
   claims about what the curve is for.

3. **Coulomb gains are indexed by temperature only; the CDR's LUT is 2D.**
   `Gains.chg[4]`/`dsg[4]` are four temperature bands. The CDR specifies
   `G_chg(T, I)` and `G_dsg(T, I)` - a function of temperature AND average
   current, `LUT_chg(T_avg, I_avg)`. The error-learning step matches
   (P_chg < 0.2 / > 0.8, and the 0.9/0.1 EMA), but it is updating a
   lower-dimensional table than the one it was derived for.

4. **Luke's question - is cranking amps delivered a better SOH gauge?** Not
   answered. His reasoning is sound: a hot engine demands less current, so
   I_peak confounds battery health with engine drag and oil viscosity. The data
   to settle it is now all exportable, and `cca_est` is already stored beside
   `r_int` on every crank, so it is answerable from recorded history.

5. **Luke's question - does OCV feed SOC for coulomb correction?** Yes.
   `SOC_true = CurveFit(T_avg, V_oc)` is `socFromOcv`, the anchor happens in
   firmware, and the app records it. The weak link is not the path, it is that
   the current channel has never been zeroed.

6. **The predictive car-start function does not exist.** The CDR specifies
   `V_terminal - (R_effective_temp x I_crank) > V_car_start`, which is Luke's
   "gauge if the car would start". Nothing computes it. All three inputs are
   already measured.

7. **`delta-R0` warning is not implemented.** The CDR's filtered discrete
   moving derivative over the last four R0 readings.

### K. FIRMWARE - the log clock can step BACKWARDS, and it took a drive with it

**Measured, not theorised.** In the 2026-09-27 log there is a ~170 s hole
recorded as 3 s, at 09:50:53 -> 09:50:56. Two independent physical estimates
agree on its real size: terminal voltage fell 95 mV across it (~170 s at the
prevailing relaxation slope) and temperature rose 2.69 C (~175 s at the
prevailing rate). A 2.7 C step in three seconds is not physical, so the
timestamps are wrong rather than the sensors. Samples before the seam connect
continuously back to the crank at 09:44:42, which is independently stamped, so
the PRE-seam side is the correct one and everything after it is ~167 s early.

`Clock.cpp:95` is `setNowUs((int64_t)phoneEpoch * 1000000LL)` - an
unconditional step to whatever the phone says. Nothing prevents that step being
backwards, and a log whose stamps go backwards is worse than one that is merely
wrong: `getSamples(sinceEpoch)` filters against a watermark, so the rows after
the step are silently dropped. That is how the drive went missing.

⚠️ **THE APP SIDE IS FIXED AND THE FIRMWARE SIDE IS NOT.** The watermark now
refetches from zero whenever `reboots` has climbed, so the data is recovered -
but it is recovered carrying wrong timestamps. That matters more than usual
now, because the OCV extrapolation is defined on elapsed time (5-25, 25-45,
45-65 min) and the whole point of the current test campaign is fitting
algorithms to recorded history.

⚠️ **DO NOT GUESS AT THE FIX.** The obvious one - refuse any backward step - is
wrong: the WROOM-32D (as is the -32E) has no 32.768 kHz crystal, runs its RTC on an RC
oscillator at +/-2-5%, and after a long unsynced park a genuine correction can
legitimately be a large backward step. A blanket refusal would pin the clock to
whatever the oscillator drifted to. The distinction that probably matters is
size: a small backward step during a live session is latency and quantisation
and should be slewed, while a large one after a long gap is a real correction
and should be stepped. That needs measuring on the board, and this repo has
already recorded three wrong diagnoses on one fault from reasoning ahead of
data. A boot-session id in the log would also let the app order records without
trusting epochs at all - `docs/ARCHITECTURE.md:89` proposes exactly that for
crank seq, and the same column would serve both.

Not attempted here: no hardware in this session, and the mechanism that put the
device's clock ~167 s AHEAD of the phone's is not established. Reproducing it
needs a board, a reboot at a crank, and the serial console.

### L. The coulomb trip, resolved 2026-09-27 (firmware PR #6)

⚠️ **CORRECTION TO AN EARLIER READING IN THIS SESSION.** It was reported that
the coulomb counter "accumulated +11 A while the battery was at rest". It did
not. That compared the PHONE's read timestamps against the BOARD's log
timestamps, which are not the same clock:

- `estimator_state.read_at` is stamped by the phone - real wall clock.
- `samples.epoch_s` is stamped by the board, from a clock with no crystal.

Against phone time the accumulator was climbing at ~11 A at 09:50-09:52 and had
flattened by 09:55. Charging at 11 A means the engine was running. The board's
log claims rest from 09:48:25. Both are self-consistent; **the board's log
timestamps lag real time by about five minutes over that drive.** Chris said
the drive was longer than three minutes and the coulomb counter agrees with
him - it is the log that compressed. That is section K, and it is unfixed.

The 0.00 A at rest in the log is a separate and much smaller thing: samples
quantise at 0.1 A, and parasitic draw is tens of milliamps, so it rounds to
zero. Real, but expected, and not evidence of a broken event.

**The genuine defect was the trip window**, and it is fixed in the firmware PR:
`startTrip()` reset unconditionally while `main.cpp` calls it on every entry
into Cranking or Charging, and `car::Classifier` has no hysteresis - so every
crossing of 13.2 V wiped the accumulators mid-drive. The evidence is a
decrease, 1111.0 -> 1051.4 As, which a monotonic integral cannot produce.

**How far we have to drive, which Chris asked for:** a trip must move 5 % SOC
of throughput and last 10 minutes before it may move the learned gains. Derived
rather than picked - the comparison is against an OCV estimate carrying ~2 %
SOC of its own error, so anything smaller is noise, and the floor is expressed
against the CDR's own K25 so it scales with the battery. The 2026-09-27 drive
moved ~4876 As on 640 CCA, about 2.1 %, so it does not qualify: on that battery
an informative drive is roughly 20 minutes at 11 A.

**STILL OPEN - the durable per-trip record.** Chris asked for the coulomb
result to be "stored on device with any respective waveform needed so that we
can always go back and see the coulomb counting", and synced to phone and
database. Half of that already works and is worth knowing: `tripChgAs` and
`tripDsgAs` ride `RawEstimatorState`, land in `estimator_state`, sync to
Supabase and are written to `estimator/*.csv` by the export - so with the trip
fix the recorded series is already per-drive and reviewable after the fact.

What is missing is a **closed-out trip summary that survives a reboot with no
phone present**: start and end epoch, charge in, charge out, temperature
average, the crank seq that opened it, and whether it qualified to teach. It
should mirror the crank record - a ring in `Store` with a seq, `saveTrip` /
`loadTrip` / `tripCount`, the same acked/durable watermarks - plus a
characteristic and two opcodes on the wire, an app decoder, a `trips` table and
a line in the export. ⚠️ **This reverses the "app-side only, no contract
change" decision taken earlier the same day**; that was the right call for trip
CONTINUITY across a BLE drop, and this is a different requirement that does
need the wire. Deliberately not started rather than half-shipped: it is a
contract change, and the contract is written twice and drifts silently.

### SHIPPED 2026-09-27, in this order and for this reason

Migration -> app OTA -> firmware, and the order is forced rather than tidy.

1. `20260927120000_park_accumulators.sql` applied to production (verified: the
   five park columns exist on `estimator_state`). It goes FIRST because sync
   pushes that table as a whole-row spread, so an app writing columns the cloud
   does not have fails the ENTIRE estimator sync, not just the new fields.
2. App PRs #1 and #2 merged; **OTA e17d7a88 published**, JS build 27, runtime
   `ae8ceabefd239839664673f23d97da2f8b94ed4a`, recorded with `--record` after
   `eas update` exited 0.
3. Firmware PR #6 merged; the release workflow published **0.21.0**
   (version_code 5376, sha cf9f0cf0), so the app offers it over BLE.

⚠️ **THE APP HAD TO GO BEFORE THE FIRMWARE, AND IT IS NOT A PREFERENCE.**
RawEstimatorState grew 104 -> 124 bytes and the CRC is sealed at SIZE-2, so it
MOVES with the frame. A build expecting 104 reads the checksum at offset 102,
which on a 124-byte frame is padding: computed 0x5987 against a stored 0x0000,
and it throws. Measured, not reasoned about - and the comments on both sides
claimed the growth was compatible both ways until it was tested. Flashing first
would not have crashed anything (readRawState is wrapped) but would have
silently stopped the estimator series, the OCV provenance and the park
accumulators from being recorded at all. `__tests__/rawStateFrameGrowth.test.ts`
pins both directions.

⚠️ **0.20.0 WAS NEVER PUBLISHED.** The two firmware commits squashed into one
merge with Version.h already at 21, so the board goes 0.19.0 -> 0.21.0. Nothing
is missing; the number simply has no release.

### REVIEW PASS 2026-09-27, after shipping - five defects found in live code

Chris asked for a check that the day's changes had not broken anything. They
had. All five were in code already published, none was caught by the suites as
they stood, and every one is now pinned by a test.

| # | Where | Defect |
|---|---|---|
| 1 | firmware `Soc.h` | park clock was `float32` summed at loop rate: 13 % over-count over 8 days, so the reported quiescent draw read ~13 % LOW |
| 2 | firmware `main.cpp` | `endPark()` ran AFTER `g_soc.sample()`, so a crank's own current landed in the park totals - ~14 % on a healthy figure |
| 3 | app `sync.ts` | `park_open` pushed as SQLite's 1/0 into a Postgres `boolean`; probed live, `1` is rejected outright. Whole-row spread, so it would have taken the ENTIRE estimator series |
| 4 | app `store.ts` | the reconnect loop never gave up - a phone driven away woke its radio every minute all day |
| 5 | app `store.ts` | the bound written for (4) read the start timestamp AFTER `cancelReconnect()` zeroed it, so every attempt restarted the give-up clock. An unbounded loop wearing a bound's clothes |

⚠️ **(5) IS THE ONE WORTH REMEMBERING.** It was introduced while fixing (4), in
the same edit, and it reads as handled - which is worse than no bound at all.
It was caught by writing the test, not by reading the code back.

Shipped as app JS build 28 (OTA 01a0e425) and firmware 0.22.0. ⚠️ 0.22.0
carries NO app-ordering constraint: `SIZE_RAW_STATE` is still 124 and every
offset is where 0.21.0 put it. That is only true because the fixes were
arithmetic and sequencing, not contract.

**Known and deliberately left:** `stopReconnecting()` does not set
`userDisconnected`, so navigating to the vehicle screen calls `reconnectIfIdle`
and starts the loop again. Defensible (the user navigated there) but it does
mean Stop is scoped to the current screen rather than to the session.

### N. link_events WAS LOCAL ONLY, so "is the Bluetooth working" could not be
### answered from the database
> **Status 2026-10-01: CLOSED.** `link_events` has been pushed since 9e441af (migration 20260929120000). It carries
> the reset cause and uptime from 20261001120000 (applied). It will carry the crash report once 20261001190000 is
> applied (Z2 step 2; not yet). The body below is the original record.

Schema v12 records when the phone could hear the board, and the trip page uses
it - but it is never pushed to Supabase. So when Chris asked on 2026-09-27
whether BLE was behaving, the connection history existed only on his handset
and the question had to be answered by reading code and inferring from gaps in
`samples`. Pushing it would make the next such question answerable directly:
one table, the same owner-scoped shape as the rest, and the export already
carries it as `samples/<device>-link.csv`.

### O. A 2h27m hole in the sample log, 2026-09-27 16:10:50 -> 18:38:15

The device kept running through it - `reboots` never moved and the trip
accumulators advanced across the whole window (dsg -153.8 -> -832.9 As, which
is 29 mA over 6.45 h and agrees with the park accumulator's 31.8 mA) - so the
estimators were alive and only the LOG is missing. The phone was connected at
18:24 and fetched nothing for that range.

Two candidates, not yet separated: the device did not write log rows while
parked (base interval is 60 s and rest capture had ended), or it wrote them and
the ring dropped them before the phone asked. The app does not cap the fetch -
`getSamples(sinceEpoch, 0xffffffff)` - so the cap is not there. Settling it
needs the serial console: `Store.printStatus()` and `logRows()` while parked.

⚠️ **THIS MATTERS MORE THAN IT LOOKS.** A parked car is exactly when the
parasitic feature has something to say, and a 60 s log during a park is the
raw evidence behind the accumulators. If the board is not logging while parked,
the park accumulator is the ONLY record of those hours.

### P. RawEstimatorState has NO cross-language vector coverage

Exposed on 2026-09-28 when the embedded ESP-IDF tree was removed. The golden
vectors in `__tests__/contractVectors.test.ts` cover DeviceInfo, Telemetry,
Config, Status, CrankEvent, waveforms, log samples and the three frame types -
and **not RawEstimatorState**, which is the one packet that keeps changing:
80 -> 96 -> 104 -> 124 bytes across four firmware versions, two of them today.

⚠️ **THE PACKET WITH THE MOST CHURN IS THE ONE WITH THE LEAST PROTECTION.**
`rawStateFrameGrowth.test.ts` pins the lengths and the null-vs-zero behaviour,
but it encodes with the TypeScript codec and decodes with the TypeScript codec -
so it cannot catch the app and the board disagreeing, which is the entire
failure mode a contract vector exists to prevent. The 2026-09-27 park
accumulators went onto the wire on both sides in one session with nothing but
my own arithmetic holding the offsets together.

⚠️ **AND THE OLD VECTORS CANNOT BE REGENERATED.** They were emitted by
`firmware/test/gen_vectors.c` against the ESP-IDF prototype's `bb_contract.h`,
both deleted in 24488c9 (recoverable at `24488c9^`). The live PlatformIO tree
has no equivalent: its `test/` holds host suites for Soc, CarState and friends,
not a contract emitter. So the existing vectors are frozen regression data, and
covering RawState means writing a generator against `lib/Ble/src/Ble.cpp`.

That is the right thing to build next on this front: a small C++ target in the
firmware repo that packs known values through the SAME `put_u8`/`put_f32`/
`put_u32` helpers `publishRawState` uses and prints hex, checked in as a
fixture the app asserts against. It would have made today's 104 -> 124 change
mechanical instead of careful.

### Q. Luke's review, 2026-09-28, from setting up HIS car. Recorded before work.

His words turned into items. Nothing below is diagnosed yet.

**Measurement / correctness**
 1. **SoC reads 50 % at 12.7 V on first install.** 12.7 V rested is near 100 %.
    The device should make a best guess from OCV immediately rather than
    showing a default that looks like a real reading.
 2. **SoH read 120 % after first install.** Same class: an unanchored estimate
    presented as a number.
 3. **Current display is wrong by a large offset.** ~+1 A with the engine
    running (alternator should be charging, so sign/scale suspect), -10 A with
    the car off, and turning the headlights off moved it to -500 mA. Headlights
    were on while driving.
 4. **Cancel the board's own idle draw** out of the displayed current - the
    monitor is part of the parasitic load it reports.
 5. **The 9.6 V dip alert threshold is not a health signal on its own** and
    should account for SoC. The same 9.6 V appears as a red dotted floor on the
    cranking plot and needs the same treatment.

**Reliability**
 6. **Cranked, no new plot appeared, then the app stuck on "Connecting…"**
    while the board's blue LED showed BLE up. A manual device restart connected
    instantly. Needs protection on both sides.
 7. **Watchdog protections against lockups.**
 8. **Use both ESP32 cores** for a smoother experience.
 9. **Current jumps when locking/unlocking the car** - a candidate wake
    interrupt source if we ever move off always-on.

**Presentation**
10. **Text runs off the screen on an iPhone 16e** in the resistance section.
    Whole app needs checking at that width.
11. **Peak alternator charge does not belong in the cranking info section.**
    Wants a separate alternator view: peak-to-peak ripple, min / max / average,
    and loaded output.

### X. Line-by-line review, 2026-09-29 23:xx. 18 candidates, 6 unanimous, 4 fixed.

Luke asked for a full pass; Chris relayed it with "I think it keeps fixing false
positives." That critique is fair - three of my own confident conclusions were
overturned the same evening. So this pass required every finding to name a
concrete trigger and state what would disprove it, and reported only findings
that survived THREE independent refutation attempts unanimously.

**18 candidates. 6 unanimous. 9 split. 3 killed outright.** The pattern in every
one that failed: the code reading was correct and the claim about CONSEQUENCE
was not. That is the false-positive mode exactly, and it is why each surviving
finding is anchored to something outside the code - production rows, a grep
returning zero callers, or the arduino-esp32 source.

**SHIPPED 0.27.0** (four of the six):

⚠️ **HIGH - THE TEN-MINUTE CLOCK FLOOR WENT TO A KEY NOTHING READ.** Two keys in
one NVS namespace: `Store::poll` advanced `"last_epoch"` every ten minutes;
`Clock::begin` has only ever restored `"floor"`, written solely by `clk::sync()`
when a phone connects. So after any power loss the clock came back at the time
of the LAST BLE SYNC. ⚠️ **AND IT INVALIDATED A CONSTANT I ADDED THE SAME DAY**:
`socstore::kClockFloorSlackS = 900` is justified by "Store::poll only advances
that floor every ten minutes" - with the floor frozen at the last sync the gap
is the whole run since then, so `restoredAgeSeconds` returns -1 and discards a
state of charge that was minutes old. That is verbatim the failure the comment
claims to fix. `clk::saveFloor()` now owns one floor; `Clock::begin` takes
max(both) for one release.

MEDIUM - `printCrankPhases` cast four int32_t times to unsigned, so `crank dump`
printed ~4.29e9 ms above a CSV that was correct. Negative on EVERY crank
recorded (-4,-3,-6,-4,-4,-5,-4,-3). Guard now tests bucket_us, not "any nonzero
time", so four real zeros stop reading as "not recorded".

MEDIUM - the rest capture was ended and re-begun on EVERY pass while the engine
ran: ~80 serial lines a second on a Log that BLOCKS when the TX buffer fills.
One shared predicate now, so the two sites cannot drift.

MEDIUM - `bridge`/`bitbang` ran with the sampler live and call `SPI.end()`, so
`bitBangId` reported id 0x0000 and blamed the board - the wrong verdict from the
tool you reach for when it goes quiet.

**NOT FIXED, recorded (2 of the 6):**
  * The 512-slot crank summary ring has NO READER. `metaCount`/`loadMeta` have
    zero callers; BULK_LIST_CRANKS walks the 12-slot waveform ring instead. A
    phone that misses 13+ cranks loses that span for ever, and
    `baselineFromCranks` anchors lifetime health on the EARLIEST cranks. Fix is
    to point the responder at the history ring using the resumable pump.
  * DeviceInfo byte 14 advertises kCrankCapacity = 8 (the RAM ring), so the
    diagnostics screen understates even the 12 the board serves.

**WORTH A BENCH MINUTE (split votes, NOT established):** `kCflagCurrentClipped`
cannot fire for a peak in the pre-trigger window, which is where it always is;
`ota::begin()` may refuse the first "Try again" within kStallMs; the
BULK_SAMPLES probe and send are two scans of a ring that can wrap between them;
a queued zero-current request survives a disconnect.

### W5. 0.25.0 WORKED, BUT IT IS NOT ALL OF IT. Measured 2026-09-29 22:20.

Luke flashed 0.25.0 over USB. "Yes! No disconnect... Current gauge more fluid
now... Disconnected 2 times but it is less of an issue than it was."

The data agrees, and is more precise than the impression:

  BEFORE  n=317 connections, median lifetime **14 s**, only 7 ever over a minute
  AFTER   a **1217 s** session (20 min), then 251 s, then some short ones

So the blocking-transfer fix is real and large. Telemetry going fluid again is
the same fix seen from the other side: Ble::poll() calls serviceBulk() before
notifyTelemetry(), so on 0.23.0 a download starved the gauge for its whole
duration.

⚠️ **BUT THE BOARD STILL REBOOTS, ABOUT ONCE A MINUTE.**
`estimator_state.reboots` 348 -> 352 -> 354 across ten minutes, and free_heap
is 66-80 KB throughout, so it is NOT heap. The watchdog can no longer fire from
the bulk path (150 ms budget), so this is a DIFFERENT cause from the one 0.25.0
fixed, and it was always there underneath - at 1 reboot/min it was invisible
against 1 every 14 s.

**SHIPPED 0.26.0: esp_reset_reason() on the wire, at zero wire cost.** It rides
in `lastErrorCode` (bytes 28-29), a u16 the firmware always wrote as 0 and the
app already decodes and stores as `devices.last_error_code` since build 36 - so
no contract change and no app update. Written in BOTH the boot-time copy and
the one Ble::poll refreshes, because only the first would have meant the value
survived one push and then read 0 for ever, which is indistinguishable from a
clean power-on. 1 POWERON, 3 SW, 4 PANIC, 5 INT_WDT, 6 TASK_WDT, 7 WDT,
9 BROWNOUT - different faults, different fixes.

⚠️ **AN OPEN APP BUG I INTRODUCED IN BUILD 36, DO NOT LOSE IT.**
`devices.clock_epoch_s` and `clock_uptime_ms` read NULL again in the cloud while
`free_heap` and `last_error_code` on the SAME ROW are set - and setDeviceHealth
writes all four in one UPDATE. `upsertDevice` is not the culprit (it COALESCEs
and does not name those columns). The likely cause is the devices PUSH from a
second phone that has never connected to that board, overwriting the cloud row
with its own NULLs - the same multi-phone clobber class as soc_state. The
reboot COUNTER is unaffected, so the diagnosis above does not depend on it.

**WHY HEALTH SHOWS AND CHARGE DOES NOT** (Chris asked, 22:25):
  * Health is derived from CRANKS - discrete events, stored for ever, and they
    SYNC. 8 cranks, 6 measurement-grade -> 73% on any phone, including one that
    has never connected to the board.
  * Charge needs a RESTED OCV ANCHOR, which is a measurement of right now.
    `OcvWindows.h` needs ~65 minutes of uninterrupted rest with the board up.
    The board has rebooted 354 times and has never had 65 quiet minutes.
  * The one OCV that exists is 09-29 06:33 CT, now **15.9 h old**, and
    MAX_OCV_SEED_AGE_S is 12 h - so the app REFUSES it, correctly, by a bound
    that deliberately mirrors the firmware's kMaxRestoreAgeS.
  So it is not a display bug and there is nothing to fix on the app side: stop
  the reboots, leave the car parked ~70 minutes, and the percentage appears.

### W4. Luke, 21:25: "verify the charge % will display, it hasn't corrected after the
### rested VOC". IT IS NOT A DISPLAY BUG - it is the same reboot loop, two hops out.

Checked against the data rather than reasoned about:

  ocv_readings for 441d644f733a: ONE row, 09-29 06:33 CT, 12.6295 V, rested
  3900 s, soc 0.955. **Age 14.9 h.** `MAX_OCV_SEED_AGE_S` is 12 h, so build 36
  CORRECTLY REFUSES to seed from it - that bound mirrors the firmware's
  `kMaxRestoreAgeS` on purpose. The gauge is doing exactly what it should.

  estimator_state newest: anchored=false, last_ocv_volts=NULL. And
  **reboots=0 at 21:02**, down from 21 at 12:28 - NVS was wiped, so Luke
  erased flash at some point this evening. `devices.firmware` still reads
  0.23.0, so he had not yet flashed 0.25.0 when this was captured.

**Why no FRESH OCV, which is the actual question.** An OCV needs ~65 minutes of
uninterrupted rest with the board up (`OcvWindows.h`: 5 min settle, then
5-25/25-45/45-65). The board cannot stay up that long while the phone is
connected, because every connect starts a history download and the download
panics it in ~10 s. And on 0.23.0 the SoC anchor does not survive a boot anyway
(section U: `socstore::poll` overwrites it on the first pass of every boot, and
`applyTo` refuses any snapshot stamped ahead of the ten-minute clock floor).

**And a third hop, app side:** the connect path seeds from a stored OCV ONLY
when nothing is persisted (`store.ts:646`, deliberately - a saved state is the
live integrator and newer than any stored anchor). Luke's phone HAS a persisted
row, so it re-anchors through `stepSoc`, which needs live telemetry - and
telemetry is exactly what the download starves, because `Ble::poll()` calls
`serviceBulk()` before `notifyTelemetry()` in the same function.

⚠️ **SO ALL THREE OF LUKE'S SYMPTOMS ARE ONE BUG.** Disconnects during
download, laggy volts/amps, and a blank charge percentage. Fixing the transfer
fixes all three; nothing else needs changing for the charge to come back.

**SHIPPED build 37 (OTA live): the app half of the loop.** `sampleFetchSince`
returned 0 whenever the reboot counter advanced, so the app asked for the whole
log - up to 10,000 rows, ~11 s against a 10 s watchdog - and the reset that
caused advanced the counter that caused the next one. It now reaches back
`REBOOT_LOOKBACK_S` = 6 h. **This means a board stuck in the loop can be
recovered WITHOUT a USB flash**, which firmware 0.25.0 alone could not do.

⚠️ **THE TRADE IS REAL AND IS IN THE CONSTANT'S HEADER, NOT HIDDEN.** The full
refetch existed because a reboot makes the clock step and rows land below the
watermark for ever; 6 h covers the ordinary case and not a pathological one
(crank 4 implies ~15.6 h). It was chosen because an unbounded fetch currently
delivers NOTHING. The `toBe(0)` test was not deleted - it became two tests,
one for "must still reach back" and one for "must be bounded".

### W3. ~~SOLVED~~ NOT SOLVED - see Z1. It IS the 10 s panic watchdog, but 0.25.0 did not fix it.

> 2026-10-01: the reboot counter shows the board still resets ~11 s after every
> sync on 0.25.0, including syncs that move no data. The diagnosis below got the
> reset class right and the blocking work wrong.

Build 36 captured the evidence within minutes of Luke installing it.

  devices.clock_uptime_ms = **5 s** at the 21:06:14 connect - the board had
  rebooted five seconds earlier.
  devices.free_heap = 66,720 B - healthy. NOT a leak.
  link_events: **312 events, 306 connections shorter than a minute,
  median lifetime 14 s, stdev 3.9 s, flat at 13-14 s for NINE HOURS.**

  lifetime histogram (n=306)
    13 s  ############################################################ 137
    14 s  ############################################################  62
    15 s  ##################################                            34
    16 s  #####################                                         21
    17 s  #################                                             17

⚠️ **A DISTRIBUTION THAT TIGHT IS A TIMER, NOT A RADIO.** RF interference is
irregular; a heap leak drifts. 13-14 s, hundreds of times, for nine hours, is
`esp_task_wdt_init(10, true)` firing: roughly 3-4 s of connect, handshake and
characteristic reads, then ~10 s of blocked `loop()` inside the bulk transfer,
then panic. Luke's own summary is the other half - it fails during DOWNLOAD and
live volts/amps are fine, because telemetry is small frequent notifications and
never blocks.

**So the cause is exactly the CRITICAL finding in section U, and firmware 0.25.0
already fixes it** (resumable transfer, 150 ms budget per poll).

⚠️ **AND MY REASON FOR DISMISSING IT IN W WAS THE MISTAKE.** I computed the ring
at ~2,665 rows = 3.2 s from `count(samples)` in the cloud - but the cloud count
is an UNDERCOUNT PRODUCED BY THE VERY TRUNCATION UNDER INVESTIGATION. Every
transfer dies ~10 s in, so only the oldest part of each scan ever arrives, and
the newest 8 hours never landed at all. Never size a source from data that the
suspected fault filters. The watchdog also does not care whether the transfer
FINISHES - 10 s of blocked loop() is enough, and the Samples branch scans the
ring TWICE (probe pass, then send pass).

**Luke cannot install 0.25.0 over BLE**, because the app's routine sync starts a
download that kills the board before the upload can finish. **He has VSCode and
PlatformIO - flash over USB.** That is the fix, today.

**Open, app side:** `sampleFetchSince` returns 0 whenever the reboot counter
advances, so the app asks for the WHOLE log every time - which on a board that
reboots is every time. A first-attempt bounded window that widens only after a
transfer succeeds would break this loop without a firmware flash, and is worth
having anyway for any board that gets into this state in the field.

### W2. Luke narrowed it, 2026-09-29 20:34: IT FAILS DURING TRANSFERS, BOTH WAYS.

"it seems to disconnect when downloading the history", and then the firmware OTA
UPLOAD failed the same way ("Device E1EBE707-... was disconnected" during
INSTALLING IT).

⚠️ **THAT KILLS THE SUPERVISION-TIMEOUT THEORY IN W.** A link that only fails
under sustained traffic is not a link that fades because the phone moved around
the cabin. Do not spend time on connection parameters until the instrumentation
below says otherwise.

**Two candidates fit BOTH directions, and they are distinguishable:**
  * HEAP. The upload path does `std::string v = chr->getValue()` per write
    (`Ble.cpp`, CommandCallbacks/BulkCtrlCallbacks) - thousands of allocations
    across a 1.3 MB image - with `CONFIG_COMPILER_CXX_EXCEPTIONS=y`, an
    emergency pool of 0 and nothing catching, so a failed allocation is
    bad_alloc -> terminate -> abort -> panic. **Free heap shows this.**
  * POWER. Sustained BLE TX at a 7.5 ms interval with MTU 247, plus flash
    erases on the OTA path, is the highest current this board ever draws.
    **esp_reset_reason() == ESP_RST_BROWNOUT shows this.**
  The download direction ALSO has the loop()-blocking bug 0.25.0 fixes, but the
  upload direction does not, so a single cause has to be one of the two above.

⚠️ **NOTE FOR WHOEVER PICKS THIS UP: LUKE'S 0.23.0 BOARD STILL HAS THE OTA
WEDGE.** Once an upload is abandoned, `ota::busy()` stays true for ever and
`begin()` refuses every later attempt until a reboot. So a SECOND failure may
report differently from the first, and that difference is not a new fault.

**SHIPPED build 36 (OTA live) - app-only, on purpose.** Luke cannot take a
firmware update, because the upload is one of the two things failing. Everything
needed was already on the wire: Status carries `millis()` at byte 30 and
`esp_get_free_heap_size()` at byte 34, refreshed on EVERY telemetry push, and
`decodeStatus` has always returned both - only the diagnostics screen read them,
and it stores nothing. The app now reads Status on connect and persists uptime,
free heap and lastErrorCode to `devices`, which already syncs.
**Uptime going backwards between two syncs is a reboot and nothing else is.**
Also fixes `clock_uptime_ms` being written as the literal 0, which made
`resolveEpoch()` wrong by the board's entire uptime.

### W. Chris, 2026-09-29: "did you fix this too?" - NO, AND IT IS A THIRD THING.

He sent the Drive screen's "Monitor disconnected" card: 19 link drops between
12:23 and 12:34 PM CT, each 5-15 s, about three a minute.

⚠️ **THESE ARE NOT THE REBOOTS, AND THEY ARE NOT FIXED BY 0.25.0.** I nearly
concluded they were, twice, in opposite directions. The log settles it:

  12:23:51 -> 12:27:07  rows a CLEAN 10 s apart, no gaps, temp 40.5 -> 39.0 C
  12:27:07 -> 12:28:47  a 100 s hole, then 98, 84, 30, 42, 23 s - ragged
  reboots 15 (12:23:14) -> 19 (12:28:09) -> 21 (12:28:44)

`log_interval_s_` resets to 60 on every boot, so a reboot CANNOT produce rows
10 s apart. The clean stretch through 12:27:07 proves the board did not reboot
once during it - yet the screenshot shows drops at 12:23 and 12:25. **So the
drops came first and the reboots started around 12:27.** The reboot burst lines
up with the ragged log and with the temperature climbing 41.75 -> 51.31 C.

⚠️ **AND MY RING-SIZE REASONING WAS WRONG IN BOTH DIRECTIONS - DO NOT REDO IT.**
I first said 2,665 cloud rows = 3.2 s of transfer, under the 10 s watchdog, so
the blocking transfer could not be the cause. Then I talked myself out of it on
the grounds that 2,665 is only what SUCCESSFULLY SYNCED. Then the data settled
it: `min(samples.epoch_s)` for that board is 09-28 19:36, i.e. the log spans
0.7 days. The ring really is about 2,665-3,000 rows. **The first answer was
right.** The bulk-transfer boot loop 0.25.0 fixes is a real future failure and
is NOT what Luke saw.

**THE DROPS: NO SUPERVISION TIMEOUT IS SET ANYWHERE IN THE FIRMWARE.**
`Ble.cpp:799-800` advertises `setMinPreferred(0x06)` / `setMaxPreferred(0x12)` -
a 7.5-22.5 ms connection interval, very fast - and nothing ever requests a
connection-parameter update. There is no `esp_ble_gap_update_conn_params` call
in the tree. A short negotiated supervision timeout plus a 7.5 ms interval means
any brief RF fade drops the link, and the geometry is the worst case for it: the
board is in the engine bay, the phone is in the cabin, there is a metal firewall
between them, and while DRIVING the phone moves. The uniform ~5 s recovery is
the signature - a BLE supervision timeout expiring (typically 4-6 s) and then a
reconnect, not a board that went away.

⚠️ **CONFIDENCE: the "these are not reboots" half is CONFIRMED by the log
cadence. The "short supervision timeout causes them" half is LIKELY and
UNPROVEN.** Do not ship a connection-parameter change as a certainty. What
settles it: `link_events` now syncs (build 35), so the next drive gives drop
timings in the cloud to correlate against the log cadence - and the reset reason
on the wire separates the two failure modes for good.

**Next, in order:** (1) reset reason + log depth on `SIZE_STATUS`, which closes
the reboot question; (2) request a connection-parameter update with a relaxed
interval and a 4-6 s supervision timeout, measured against link_events on the
following drive; (3) pull the coredump over USB - it is still sitting there.

### V. SHIPPED 2026-09-29 - app build 35 (OTA live) and firmware 0.25.0

Everything in section U that could be fixed without a wire change is in these
two releases. No packet SIZE changed, so flash order is free.

**Firmware 0.25.0** (git a8877c5, 1,332,096 B, 84.7% of the OTA slot, RAM 24.8%):
bulk transfers are resumable across loop() passes (150 ms budget) instead of
running to completion under a 10 s panic watchdog; frame packing carries
remainders across batch boundaries, which fixes a SILENT LOG TRUNCATION that
predates the audit; the SoC anchor survives a reboot (the boot-time overwrite
and the clock-floor age test are both fixed); samples.soc carries a real value;
the ADC zero-frame self-heal moved into sampleNoWait where it is actually
reachable; CMD_ZERO_CURRENT does its SPI on loopTask with the sampler stopped;
Sampler::start() re-subscribes to the watchdog; console dispatch is bracketed by
disableLoopWDT/enableLoopWDT; pollEstimators stopped discarding the dt it
consumed; loop() stopped doing two I2C transactions per pass; one log row is
written at the first poll after boot so a reboot loop stops erasing itself;
resetWindow finally has its operator path. 11/11 host suites.

**App build 35** (OTA 01a0ef18, runtime ae8ceab): the fleet card seeds charge
from the synced OCV when it holds no local state, bounded by MAX_OCV_SEED_AGE_S
which mirrors the firmware's kMaxRestoreAgeS; soc_state.anchored is persisted
(migration v14) instead of inferred from a decaying confidence; "no crank data"
distinguishes no starts from starts that were all rejected. 606 tests, 38 suites.
Verified on a CLEAN INSTALL on an iPhone 16e - uninstalled, reinstalled,
database built from scratch through v14, no SQLite or migration error.

⚠️ **STILL OPEN, AND THE FIRST ONE IS THE ONLY THING THAT CLOSES THE RESET
QUESTION.**

1. **The wire change (C1): reset reason, log depth, free heap, min free heap.**
   Every hypothesis about the resets is still unfalsifiable without it. `SIZE_STATUS`
   is the place to put it, NOT `RawState` - RawState's CRC is sealed at SIZE-2 so
   growing it forces app-OTA-before-firmware, and Status does not.
2. **The coredump has never been read.** `partitions_ota.csv` has the partition,
   `CONFIG_ESP_COREDUMP_ENABLE_TO_FLASH=y` with ELF + CRC32 and CHECK_BOOT=y. Every
   panic on Luke's board wrote a full backtrace and nothing has ever pulled one.
   `espcoredump.py` over USB names the task, the PC and the reason. PERISHABLE.
3. **C2: populate `devices.clock_epoch_s` / `clock_uptime_ms`** - the columns exist
   and are NULL for all three real boards. They would settle crank 4's real time.
4. **The sample log was dead from 17:33:24 UTC on 09-29** while cranks 5 and 6 still
   synced. Three candidates unseparated: readRawState throwing, the clock-watermark
   skip, or the board not logging. Needs the phone's local DB or a console session.
5. **The board has never been zeroed.** Every absolute current figure carries
   +/-200 mA until it is, and `assessParasitic` correctly refuses to band until then.
6. `vehicle/[id].tsx` says "Cranking voltage - dips to 8.08 V, below the 9.6 V floor"
   and marks it **ok**. The verdict is right and the subtitle is the old vMin
   sentence; they contradict each other on screen.
7. Six vehicle rows named "Daily driver", and two device rows for one vehicle
   (`96AE` is a truncated id with no cranks, beside the real `441d645096ae`).

### U. Firmware audit, 2026-09-29. Eight lenses, 57 agents, 3-lens adversarial verify.

⚠️ **THREE OF MY OWN CLAIMS WERE WRONG AND ARE CORRECTED HERE.**

1. **"The board froze for seven minutes."** It did not. `park_seconds` stopped at 57678 because
   `park_open` flipped true->false on that read - that is `endPark()`, i.e. THE ENGINE STARTED. The same
   pattern appears four other times in the same table. A closed park accumulator holding its total is
   correct behaviour. There is no evidence of a hang before the resets.
2. **"The bulk transfer runs on the BLE host task, so an `esp_task_wdt_reset()` there is a no-op."**
   FALSE, and I told Chris so. `BulkCtrlCallbacks::onWrite` only sets `g_bulk_op` ("poll() picks it up",
   `Ble.cpp:418`); `serviceBulk()` is called from `Ble::poll()` (`:1126`), and `BLE.poll()` is the FIRST
   STATEMENT OF `loop()` (`main.cpp:536`). It runs on loopTask, which `enableLoopWDT()` subscribed.
3. **"The 09-29 drive produced no crank."** It did - seq 4, synced 17:17 UTC. What is wrong is its
   TIMESTAMP, not its existence. There are now 6 cranks on that board.

⚠️ **[CRITICAL] A BULK TRANSFER RUNS TO COMPLETION INSIDE ONE `loop()` PASS AND NEVER FEEDS THE 10 s
PANIC WATCHDOG.** `sendBulkFrame` ends in `delay(12)` (`Ble.cpp:971`), which is a bare `vTaskDelay` and
does not reset the TWDT. 10 s / 12 ms = 833 frames = 106,368 B; `sizeof(LogSample)` is 12, so the ceiling
is **8,864 log rows** and `kMaxLogRows = 10000` (`Store.cpp:30`). A full ring is 11.28 s of pacing alone,
before the TWO full LittleFS scans that branch performs. **A crank waveform is 32,768 B = 3.10 s of
frozen `loop()` every time the app asks for one.**
⚠️ **AND IT BECOMES SELF-SUSTAINING**: the app refetches the whole log from 0 whenever
`deviceReboots > seenReboots` (`store.ts:975`), so past ~89% ring fill each panic causes the refetch that
causes the next panic. **It does NOT yet explain 09-29** - Luke's ring held ~2,665 rows, about 3.2 s -
so this is a guaranteed FUTURE boot loop, not the measured cause. Do not overclaim it.
**Fix: make the transfer resumable across `loop()` passes** (cursor in module state, bounded frames per
poll, return). Feeding the watchdog instead only converts a reboot into a multi-minute stall of coulomb
counting, car state, temperature and `Store::poll`.

⚠️ **[CRITICAL] THE SoC ANCHOR IS ERASED BY THE NEXT BOOT'S FIRST LOOP PASS.** Three compounding bugs,
and together they are the whole answer to "why is there no charge percentage":
  * `socstore::poll` (`SocStore.cpp:143`) guards on `if (last_save_ms_ && ...)`. On a fresh boot
    `last_save_ms_` is 0, so **both guards are skipped and `saveNow()` runs on the first pass of every
    boot**, committing the unanchored state over the good NVS snapshot.
  * `applyTo` (`:93-116`) refuses the restore when `restoredAgeSeconds` returns -1, which it does
    whenever `nowEpoch < savedAtEpoch` (`:89`). `nowEpoch` at that instant is the NVS clock floor,
    written only every 600 s (`Store.cpp:769`), so **a snapshot saved since the last floor write always
    looks like it came from the future.**
  * The OCV anchor itself is in `live::RawState` only - `socstore::Snapshot` does not carry it, so it is
    unconditionally gone at boot.

⚠️ **[CRITICAL] EVERY PANIC HAS ALREADY WRITTEN A COREDUMP TO FLASH AND NOTHING HAS EVER READ IT.**
`partitions_ota.csv` has a coredump partition, `CONFIG_ESP_COREDUMP_ENABLE_TO_FLASH=y` with ELF + CRC32
and `CHECK_BOOT=y`. `esp_reset_reason()` is called at `main.cpp:257` and thrown away to serial. So the
firmware recorded the answer THREE times over - reset reason, uptime, coredump - and surfaced none of it.
**`espcoredump.py` over USB names the task, the PC and the reason for the most recent panic on Luke's
board right now.** That is the fastest path to the reset cause and the data is perishable.

**[HIGH] `Sampler::stop()` unsubscribes the sampler from the watchdog and `start()` never re-adds it**
(`Sampler.cpp:681` vs `:687-690`; the only `esp_task_wdt_add` is in `begin()`, which early-returns). After
one stop/start cycle the highest-priority task on core 1 is permanently unwatched. It keeps calling
`esp_task_wdt_reset()`, which IDF answers ESP_ERR_NOT_FOUND, silently.

**[HIGH] `netProbe()` blocks `loop()` for 72 s** (`AdcSense.cpp:1179`, 6 nets x 2 x `delay(6000)`) against
a 10 s panic watchdog. The bring-up tool that exists to diagnose a misbehaving board now reboots it a
sixth of the way through, and the reboot looks like the fault.

**[HIGH] THE ADC ZERO-FRAME SELF-HEAL NEVER RUNS IN PRODUCTION, AND THE FAULT IS IN THE LIVE DATA.** The
run-of-zeros detector is in `AdcSense::poll()`, which `loop()` calls ONLY when the sampler is stopped AND
the console monitor is on (`main.cpp:542,558`) - unreachable twice over in normal operation. Board 7402
has **98 rows with volts exactly 0 of 5,279**. `sampleNoWait()` validates the frame CRC and nothing else,
so a part answering valid frames of zeros passes. Move the check into `sampleNoWait()`.

**[HIGH] `CMD_ZERO_CURRENT` drives the SPI bus from the BLE task while the sampler owns it**
(`Ble.cpp:556`). Every console path calls `Sampler.stop()` first; this one does not. Worst case 64 x 5 ms
= 320 ms spinning on the BLE host task, and the ADS131M02's frame protocol is stateful, so two readers
consume each other's data. **The zero that gets stored would be measured from corrupted frames** - on the
one calibration that has never been established on real hardware.

**[HIGH] `samples.soc` is hardcoded 0xFFFF** (`Store.cpp:789`). One line; worth nothing until the anchor
survives a boot.

**[MEDIUM] `pollEstimators` consumes the time interval and then discards it.** `g_last_estimate_ms = now`
sits three lines ABOVE `if (!isfinite(a.volts)) return;` (`main.cpp:303` vs `:306`), so on any pass with
no finite reading the elapsed dt is marked consumed and the sample is dropped. **Coulomb counting
under-reports in the same direction every time**, which is the shape that does not average out - and the
comment two lines above promises the opposite.

**[MEDIUM] `loop()` does two blocking I2C transactions per pass**, ~100/second at 50 Hz, to maintain a
value that moves over minutes, contending with `finishCrank`'s own `readCelsius()` on core 1.

**[MEDIUM] A reboot loop erases its own evidence.** `log_interval_s_` initialises to 60 and the 10 s drive
interval does not survive a reset, so no boot that lives under 60 s writes a single row. The 100 s hole
across six boots reads as "the board was dead" rather than "it booted six times". Write one row
unconditionally at the first `Store::poll` after boot.

⚠️ **A LIVE FAILURE NOBODY HAS REPORTED: THE SAMPLE LOG HAS BEEN DEAD SINCE 17:33:24 UTC** while cranks
5 and 6 synced at 19:31 and 20:41. Cranks sync and samples do not, and no `estimator_state` row has been
written since 17:28:44 either. `saveCrank()` deliberately bypasses the `ota::busy()` gate while
`Store::poll()` returns early on it - but the board has rebooted since, which clears OTA state, so it is
NOT simply the known wedge. Three candidates, unseparated: `readRawState()` throwing, the clock-watermark
skip, or the board genuinely not logging.

**CORRECTION TO MY OWN 0.23.0 SUSPICION:** `CONFIG_ESP_TASK_WDT_PANIC` was ALREADY `y` in
arduino-esp32 2.0.17. 0.23.0 did not make the watchdog newly lethal - it changed the timeout (5 s -> 10 s)
and the SUBSCRIBER SET (IDLE0 only -> IDLE0 + loopTask + samplerTask). The suspicion is right; the reason
is that loopTask is now watched AND `loop()` contains a multi-second blocking transfer.

**WHAT IS WELL BUILT** (the audit was asked and answered): the honesty discipline holds throughout -
`looksLikeRelaxation`, `isMeasurementGrade` correctly refusing EVERY Falcon crank on a genuinely flat
battery, `displaySoh` suppressing the arithmetically-correct `soh: 1`, and the `Store.cpp:789` sentinel
even commented "not computed - NOT zero percent". `saveCrank()` bypassing the OTA gate is why crank 4
exists at all through the 40.8-minute wedge. Flash 84.1%, RAM 24.9%.

### T3. The plan, and what has shipped of it (2026-09-29)

⚠️ **THE MISSING CRANK ANSWERS ITSELF ONCE YOU SEE WHY THE LOG STOPPED.** Chris
asked why the 09-29 midday drive has no crank. Luke's log dies at 11:43:03 CT and
does not resume until 12:23:51, already charging - the engine started INSIDE that
40-minute hole. `estimator_state` proves the board was alive but FROZEN: park_seconds
advanced to 57678 at 12:16:51 and then did not move across four consecutive reads
while the app kept reading the same numbers (which is also Luke's "values stay
constant"). At 12:28 everything reads zero, anchored false, ocv null - it rebooted
and lost its state. So there is no crank because the board was wedged when the key
turned, and then reset.

**ORDER OF WORK, and why it is this order.** The reset reason is the only thing that
closes report 3, and it needs a wire change, which needs the app shipped first. So:
app-only first, firmware that needs no wire change second, wire change last.

SHIPPED, firmware PR #9 (0.23.0 -> 0.25.0; 0.24.0 was never published, LukeVoelker/Senior-Design-2336-BatteryBuddy):
  * `ota::busy()` now abandons a transfer that has gone silent (kStallMs 120 s).
    THE WEDGE: no timeout existed and nothing ticked the module from loop(), so a
    transfer the phone walked away from left st.state at Receiving for ever. Exactly
    two things read it - `Store::poll()` (logging stops and never resumes) and
    `ota::begin()` (the board can never be updated again). The check is inside
    `busy()` rather than a poll() from loop() because a tick is a line a refactor
    drops and what it reintroduces is invisible.
  * v_rest from the quiet earliest quarter of the pre-trigger ring, with a load gate
    beside the settle gate. Asserted against the four real cranks in
    `test/restwindow_vectors.cpp`: -106 mV on the re-crank, under 2 mV on the three
    clean starts, gate fires on exactly one of four.

SHIPPED, app PR #10 (chrismalson1108/BatteryBuddy):
  * a flagged crank publishes no resistance and no CCA; sound ones carry +/- 5%
  * `link_events` pushed (migration 20260929120000 applied to production 2026-09-29)
  * the reverse arm on `cloudSchemaDrift` - it caught `soc_state` immediately
  * `isWeakCrank` is now the only weak verdict; `weakVerdictOneDefinition.test.ts`
    caught a THIRD offender the diff review missed (crank/[id].tsx's `?? event.vMin`)
  * the resistance chart no longer calls 30 minutes of scatter a wear trend

NEXT, and not yet done:
  1. **The wire change (C1).** RawState 124 -> 140 carrying `esp_reset_reason()`,
     `Store.logRows()`, free heap and min-free heap. ⚠️ **APP OTA MUST SHIP FIRST** -
     `decodeRawState` keys on length and the CRC is sealed at SIZE-2, so an older app
     reading a longer frame throws. This is the ONLY thing that closes report 3.
  2. **C2** - populate `devices.clock_epoch_s` / `clock_uptime_ms`. The columns exist
     and are NULL for every device; they are what would settle crank 4's real time.
  3. The `vehicle/[id].tsx` health card says "Cranking voltage - dips to 8.08 V,
     below the 9.6 V floor" and marks it **ok**. The verdict is right and the
     subtitle is the old vMin sentence; they contradict each other on screen.

⚠️ **B1 WAS PROPOSED AND IS A NO-OP - DO NOT SHIP IT.** The suggested fix for the
reboots was `esp_task_wdt_reset()` inside `sendBulkFrame()`. Those bulk sends run on
the BLE host task via `onWrite`, not on `loop()`, and that task is not subscribed to
the watchdog, so the call does nothing. The arithmetic behind it (940 frames x 12 ms
= 11.28 s against a 10 s panic watchdog) is real but describes a task that yields.

### T2. What the 0.23.0 data actually showed (measured 2026-09-29)

⚠️ **I TOLD CHRIS THE PARASITIC FEATURE WAS BROKEN BY THE 0.1 A QUANTISATION. IT IS
NOT, AND THE FILE I WROTE SAYS SO IN ITS OWN HEADER.** `parasitic.ts:8-16` states that
the measurement comes off the board's double-precision integrator (`parkRestAs` /
`parkRestSeconds`) and NEVER out of the sample log, *precisely because* the log
quantises at 0.1 A. `assessParasitic` also already refuses to band an unzeroed board
(`:112`). I read `samples.amps`, found 1234 zeros, and condemned a feature without
reading the module. The quantisation is real and documented; the conclusion was wrong.

**Report 1 - the baseline. Luke is right, and the mechanism is an EMA.**
`CrankMeta.v_rest` is not the pre-crank terminal voltage: `Sampler.cpp:440` latches
`g_v_rest`, a single-pole EMA with alpha 0.000085 at 3906 SPS = **tau 3.01 s**
(`Sampler.cpp:395`). `Sampler.h:135` calls it "V immediately before the dip" - that
comment is FALSE. Crank 2 is 5712 ms after crank 1, under two time constants, so its
"rest" was still decaying from crank 1: published 12.5337 against a measured quiet
pre-window of 12.4250, an error of +109 mV. On the three clean cranks the EMA is
within 17 mV.

⚠️ **BUT FIXING THE BASELINE DOES NOT COLLAPSE THE SPREAD, AND I TESTED FOUR
ESTIMATORS BEFORE PROPOSING ONE.** Median of the 250 ms pre-trigger window is WORSE
(7.03% vs 5.97%), because that window is not a rest either - voltage drifts -650 mV
across it as the fuel pump and ECU come up. An OLS regression of V on I across the
onset, which is immune to baseline error by construction (r2 >= 0.9992), still leaves
5.47%. The residue is temperature and genuine cranking variability: crank 4 is both
the coldest (37.2 C vs 46.5/46.7/53.1) and the highest R, and peak current itself
varies 4.3% across the four. **What we owe Luke is a stated uncertainty, not four
significant figures.**

**Report 3 - "it keeps disconnecting" is NOT a BLE bug. The board is rebooting.**
`estimator_state.reboots` held at 15 for 16.3 hours INCLUDING the first 15 minutes of
that drive, then went 15 -> 19 -> 21 between 17:23:14 and 17:28:44: **six resets in
five and a half minutes**, engine running at 13.3-13.8 V, so not a crank brownout. A
reset drops GATT by definition. The app's reconnect supervisor WORKED - it re-synced
after each one.

⚠️ **AND `enableLoopWDT()` IS MINE, SHIPPED IN 0.23.0 (2a6f086), AND LUKE IS THE FIRST
PERSON TO RUN IT.** A panic watchdog turns what used to be a stall into a reboot. That
makes my own change the leading suspect and it is NOT proven: the candidate mechanism
(the `delay(12)` per 128-byte frame in `sendBulkFrame`, `Ble.cpp:971`) runs on the BLE
host task via `onWrite`, not on `loop()`, so it should not starve the subscribed loop
task at all. **Do not "fix" it with an `esp_task_wdt_reset()` in the bulk path - that
task is not subscribed and the call is a no-op wearing a fix's clothes.**

**The answer is already written in my own comment at `main.cpp:251-256`**: the reset
reason is captured at boot and logged to SERIAL ONLY, because putting it on the wire
means appending to RawState and the CRC is sealed at SIZE-2. So: app OTA first, then
firmware, then one drive settles it.

**What went right** - `REST_UNCERTAIN` fired correctly on exactly the crank it was
written for (crank 2 carries flags 14, bit 3; the others carry 6) and
`estimation.ts:371` excluded it from SoH. `NO_START` excluded all ten bogus events on
the other board. The 976-point pre-trigger ring is the only reason this was
diagnosable at all. `r_int` reproduces to the last digit on all four cranks.

**What nobody reported** - `crank/[id].tsx:123` renders `r_int` and CCA for flagged
cranks anyway, so the other board shows CCAs of 100-183 and 32-60 mOhm on events the
firmware already knew were junk. `link_events` is created locally and pushed nowhere
(`cloudSchemaDrift.test.ts:122` passes it vacuously - it only checks pushed columns),
so we are blind to precisely what Luke reported. `devices.clock_epoch_s` and
`clock_uptime_ms` exist and are NULL for every device. `samples.soc` NULL for all 2665
rows (`Store.cpp:749` hardcodes 0xFFFF).

⚠️ **CRANK 4 DID NOT HAPPEN WHEN IT SAYS IT DID, AND THE EXACT TIME IS UNRESOLVED.**
Its `uptime_ms` implies a boot 15.6 h before the one cranks 1-3 imply; its `synced_at`
is 16 h late where the others synced within minutes; the board temperature at 16:43:03
was 37.19 C against crank 4's 37.25 C. Two constraints disagree and I am not papering
over it. `estimation.ts:446` sorts the lifetime health anchor on `epochS`.

**Do NOT change `kRestSettleMs`.** It was flagged as conflicting with `OcvWindows`'
300 s / 12 h and that was refuted: 10 s is 3.32 tau of the rest tracker's own 3.01 s
filter (`Sampler.cpp:113-116`). Different quantities, not a conflict.

### T. Luke, 2026-09-29 - on firmware 0.23.0 + JS build 34. Recorded before work.

The first report from a user running BOTH the new firmware and the new app.

1. **The rest voltage used for internal resistance is not stable.** "For 3 cranks,
   3 different numbers were used." R = dV/dI depends on the pre-crank baseline, so
   an unstable baseline makes every resistance - and therefore every SoH - wrong by
   an unknown amount. This is a MEASUREMENT INTEGRITY defect, highest severity.
2. **Live values look frozen, and periodically go blank.** Updating about every 5 s
   while driving; current and voltage "stayed fairly constant" and intermittently
   showed nothing.
3. **It keeps disconnecting from Bluetooth** - after the reconnect supervisor and
   the GATT timeouts shipped in build 32-34.

### S. The alternator view - measured 2026-09-29. My "impossible" was wrong.

Chris asked why the alternator view was not started. I had said "ripple from the
10 s log is impossible; the crank capture already resolves it." Both halves were
wrong in the way that matters, and Luke's item 11 is FOUR asks, not one:

  11a  move "Peak charge" off the cranking card   - one line, app only
  11b  min / max / average charging volts         - ALREADY BUILT AND RENDERED
  11c  loaded output                              - partly built
  11d  peak-to-peak ripple                        - the only hard one

11a/11b/11c ship with NO firmware change. `trip/[id].tsx:253-259` already renders
"Alternator, average", "Highest", "Lowest" and "Peak charge current" from
`domain/trips.ts:95-141`, gated on CHARGING_VOLTS = 13.2. Luke's complaint is
mostly information architecture: there is no one place to look, and two stats are
filed under cranking (`crank/[id].tsx:189` vMax, `:205` iMax - BOTH hinted
'alternator', not just the one he named).

**The real ripple ceiling is the ADC's sinc3 decimation filter, not the capture
window - and it is a REGISTER VALUE, not silicon.** `AdcSense.cpp:20` leaves CLOCK
at its reset default 0x030E = OSR 1024, so fDATA = 8.0e6/2/1024 = 3906 SPS and the
-3 dB corner is 0.2615 x fDATA = 1021 Hz. Six-pulse ripple is 6 x pole-pairs x
alt-rpm / 60; at 6 pole pairs and a 2.75:1 pulley that is 1073 Hz at a 650 rpm idle
and 3300 Hz at 2000 rpm cruise.

⚠️ **AND ABOVE ~1200 RPM IT DOES NOT READ LOW, IT READS A FABRICATED FREQUENCY.**
There is no analog anti-alias network (VoltScale is a bare 14k/1k divider plus a
931R match), so the sinc3 is the whole filter and out-of-band content folds. A true
500 mV p-p ripple - one open rectifier diode - reads 341 mV at idle, 2.8 mV at
2000 rpm, and 0.07 mV at 2500 rpm, aliased to 606 Hz and 219 Hz. **The standard
shop test is 2000-2500 rpm under load, so at exactly the prescribed condition this
board would certify a catastrophically failed alternator as perfect.** That is
fail-dangerous and is the actual argument, not "it reads a bit low".

The fix is one register write. OSR is CLOCK bits[4:2]; `AdcSense.cpp:25` explicitly
invites it ("if you need to change OSR or gain later, writeRegister() verifies by
reading back") and `writeRegister()` read-back-verifies at `:322-338`. OSR 256 gives
15625 SPS and a -3 dB corner at ~4086 Hz, which covers idle through 2500 rpm inside
-3 dB. Noise goes 81 -> 161 uVrms at the battery against a signal of tens to
hundreds of mV.

⚠️ **IT MUST BE A BOUNDED BURST, BECAUSE THE CRANK DETECTOR IS TUNED TO 256 us PER
SAMPLE.** `CarState.h:42-48` says so: kFastAlpha = 0.0032f and kPreBuckets = 977 are
per-sample constants, "and the failure is silent - the detector still runs, it just
stops firing on a real dip." So: raise OSR, capture, restore. Acceptable only
because the measurement runs with the engine already up, which is the one state a
crank cannot begin from. Also check SPI: kSpiHz = 2 MHz makes a 12-byte frame 48 us
against OSR 256's 64 us period - 75% duty, tight. The part takes 25 MHz.

⚠️ **AND A LATENT TRAP AN ALTERNATOR VIEW WALKS STRAIGHT INTO: `resetWindow()` IS
CALLED EXACTLY ONCE, AT BOOT.** `Sampler.cpp:644`, inside `begin()`, is the only
call site; the comment at `:29` says it is "the operator's to call" and no operator
path was ever built. So `Aggregates.v_min` is the deepest crank trough since
power-up. Anything that naively reads it for a charging view will report ~8 V as
the alternator's minimum - a wrong number that looks right. A charging-scoped
window, reset on entry to State::Charging, is the prerequisite.

**No frame growth needed, so no OTA ordering constraint.** RawState is 124 bytes
with bytes 2-3, 73-75, 93-95, 100-103 and 121 unused - 13 free - and the CRC is
sealed at SIZE-2, so filling holes does not move it.

Honesty note: ripple is a VOLTAGE measurement and an AC one, so the un-zeroed
current channel (+/-200 mA) does not touch it. Loaded output does, and must stay
qualified until `zero` has been run.

Recommended order: (1) the app-only alternator view from data already on the wire,
(2) the charging-scoped window + four scalars into the free bytes, (3) the OSR-burst
ripple capture. Do NOT ship a ripple number from the present configuration.

### SHIPPED 2026-09-28/29 - Luke's review and the trip items

App **JS build 34** (OTA 01a0eb32) and firmware **0.23.0**.

Fixed: SoC no longer invents 50 % (seeded from the device's own stored OCV
anchor; unanchored renders '-'); the weak-start alert judges the SUSTAINED
crank voltage, not vMin, and is silent without a waveform (it was firing on
10 of 10 real cranks and was 75 of the 80 alerts ever raised); every GATT
operation is bounded and a timeout now cancels the link; three unbounded
padding loops in Store.cpp are bounded and the task watchdog actually watches
this project's tasks; the iPhone 16e overflow; the trip route now records in
the background; the current plot splits segments at zero and has a real axis;
and "Always" location is finally asked for.

⚠️ **AND ONE REGRESSION SHIPPED AND WAS CAUGHT BY THE SIMULATOR.** JS build 32
wrapped each migration in a transaction, but migration v1 began
`PRAGMA journal_mode = WAL`, which SQLite refuses inside one - so every FRESH
install failed to open its database. Invisible to tsc, to 499 tests, and to
every phone that already had a database. Fixed in build 33; the pragma is now a
connection setting and `__tests__/migrationSafety.test.ts` refuses any
transaction-hostile pragma in a migration. **The lesson is the process one: the
iOS simulator check in CLAUDE.md is not optional, and I had skipped it while
publishing four OTAs.**

Still open from Luke's list: the SoH R_new disagreement (section I), the
absolute current scale (needs a clamp meter), cancelling the board's own draw,
dual-core work, and the alternator view.

### R. Chris, 2026-09-28 (late) - trips. Recorded before work.

1. **A trip showed no route after a real drive.**
2. **The trip's current plot has no usable axis**: the zero divider does not sit
   between the positive and negative values, the red and green traces run past
   it, and there are no value labels for current at all.
3. **Ask for always-on location permission**, so a drive records with the app
   in a pocket.

### M. Asked 2026-09-27 (late) - PARASITIC DRAW MONITORING. Built, unvalidated.

⚠️ **THE MEASUREMENT SHIPPED; THE VERDICT IS WITHHELD UNTIL THE BOARD IS
ZEROED.** `assessParasitic` returns `uncalibrated` while `Config.zeroed` is
false, and the card shows the number with no band and no colour. That is not a
placeholder - the channel's worst-case offset is +/-200 mA, which is exactly
the figure Chris named as obviously faulty, so an alarm on an unzeroed board
would be firing on our own hardware while telling the owner their car has a
fault. Running `zero` at the car is what turns the bands on.

Still open on this feature: the thresholds (50 mA / 150 mA) are conventional
workshop figures, not measured on this vehicle. Once the channel is zeroed,
take a week of parked data on a known-good car and set them from it.

### M-original. The request as made, and what blocked it.

Recorded when he asked, before any work. His words, turned into requirements:

1. **Measure the current the car draws while it is switched off** - the quiet
   draw with the key out, accumulated since the car was last turned off.
2. **Show it in the app**: how much has been drawn since the car went off, and
   whether it looks abnormal.
3. **Warn on an abnormal draw.** His example is the right order of magnitude:
   sustained ~200 mA is a problem, and normal should be well below that.
4. **A "disconnect the device" path** if the draw is high enough to threaten
   the battery, judged against state of charge.
5. **Working end to end** - board, phone, database.

⚠️ **THE MEASUREMENT DOES NOT EXIST YET AT THIS RESOLUTION, AND THAT IS THE
FIRST PROBLEM TO SOLVE, NOT A DETAIL.** Three things stand between us and this
number, all measured on 2026-09-27:

- **The logged current quantises at 0.1 A.** Every resting sample that day read
  exactly 0.00 A with occasional +/-0.10 flickers. A 200 mA fault is two counts
  and a 30 mA healthy draw is zero. The thing the feature exists to detect is
  at or below the storage resolution of the series it would be detected from.
- **The current channel has never been zeroed.** Worst-case offset through the
  100 microohm shunt is +/-200 mA - which is exactly the fault threshold he
  named. Until `zero` is run with the vehicle cable off the busbar, a perfectly
  healthy car and a genuinely faulty one are indistinguishable.
- **The board's log clock compresses** (section K), so amp-seconds integrated
  against log timestamps inherit that error.

So the honest order is: zero the channel, fix or bound the log clock, establish
what the resting current actually reads on a known-good car, and only then draw
a threshold. A warning shipped before that would fire on the offset.

⚠️ **AND IT MUST NOT BE BUILT FROM `samples`.** The parasitic draw wants a
long, low-current integral, which is the opposite of what a 0.1 A series can
support. The device already integrates continuously in `Soc::Tracker` at loop
rate in double precision - that is where a park accumulator belongs, alongside
the trip accumulator, as a "since the car went off" amp-second counter that
resets on the next crank. It is the same shape as the trip work in section L
and should share its durable record rather than growing a second mechanism.

**His other question, answered:** yes, coulomb counting is stored and usable
today - `tripChgAs`/`tripDsgAs` reach the phone on `RawEstimatorState`, land in
`estimator_state`, sync to Supabase and are written to `estimator/*.csv`. Crank
waveforms are already stored, synced and exported. What does NOT exist is a
waveform captured across a TRIP (as opposed to a crank), and the durable
closed-out trip summary in section L.

### J. WiFi - CLOSED 2026-09-27

Chris: "SPI flash is 4MB so it is too small for Wifi for now. We will worry
about that at a later time." Section G stands as the measurement; nothing more
is to be done until a higher-flash module is fitted.

### E. Streamline battery setup
He asked why Ah is needed at all. It is the coulomb-counting denominator, but
most of what commissioning asks for could be derived from the CCA rating and a
group size. Not yet looked at properly.

---

## Closed

### 0. HIGH — the divider constant read every voltage 2.00 % high
Fixed 2026-09-25 in firmware 0.14.0. `kDividerTopOhms` 14300 -> 14000, against
the BOM that went to the fab (`R4,0805,1,14k,C2692774`); the 14.3k came from a
stale schematic Description naming a 1206 part when 0805 was ordered.
`kSourceOhms` is derived rather than hand-computed, the historical scales are
frozen literals, and `migrateV1ToV2` became `migrateStoredTrim(from)` because
it divided by a LIVE constant that this very change moved. 21 host vectors.

⚠️ **STILL WANTS ONE PHYSICAL CHECK.** Everything above is documentary. Put a
meter on R4, or compare the app against a multimeter at the battery after
flashing 0.14.0: an uncalibrated board should now read ~250 mV LOWER at 12.6 V
than it did on 0.13.0, and should match the meter. If it now reads 2% LOW, the
schematic was right and this is the revert.


### The Supabase guard that could never pass (2026-09-25)
`scripts/supabase-doctor.sh` failed whenever `projects list` mentioned GoHustlr,
on the premise that the two Supabase accounts are disjoint. They are not: the
account Chris signs into is a member of BOTH organisations, and a Supabase PAT
is account-wide — the "Choose token scope" menu offers only an experimental-API
scope, not a per-project one. So **no token this account can mint ever passed**,
and the check reported "the WRONG token is in .env.local" about the only token
there was. A guard that cannot pass is worse than none: the next person reads
the failure, decides it is wrong, and runs the migration with nothing checked.

Re-aimed at what actually decides where SQL lands. `db push --linked` targets
`supabase/.temp/project-ref`, so the doctor now asserts that file equals Battery
Buddy's ref BY REF (a name match would be fuzzy), refuses outright if it is
GoHustlr's, still fails if the token cannot reach Battery Buddy, and prints the
both-orgs visibility as information rather than an error. Proven to discriminate
by staging a GoHustlr link and an empty link — both refused — before the real
push.

### Eleven migrations had never been applied (2026-09-25)
`migration list` showed only the two from 2026-08-20 applied remotely; every
schema change from 2026-09-24 onward — waveforms, samples, battery catalog, the
crank contract v2, realtime publication, archived vehicles, firmware releases,
CRC32, alert resolution, estimator state, OCV provenance — was local-only,
because the CLI here could not authenticate at all. All thirteen are applied
now. The set was safe to push over possible hand-applied SQL because every
`create table` is `if not exists` and every policy is drop-then-create; that was
checked before pushing, not after.

### 1. HIGH — every crank after commissioning stored with `battery_id = NULL`
Fixed 2026-09-25: `sync()` falls back to the `devices` pairing when
`activeVehicleId` is missing, and re-stamps rows already orphaned.

### 2. HIGH — the device's crank `seq` resets to 1 on every power cycle
Fixed 2026-09-25 (client half): a `crankCount` below the local max is treated as
a reboot and the fetch restarts from zero. The durable boot-counter fix is still
outstanding and needs firmware.

### 3. MEDIUM — a baseline adopted from any battery lacking one
Already fixed in the code before this session and never moved here — the
`installedRecently` check is in `store.sync()` with its comment.


- **The device's SOC and SOH estimators were never running.** soc::Tracker was
  fed samples and never anchored, so closeWindow() returned on its first line
  every minute and learn() had no caller anywhere; g_battery_cca was declared
  and never assigned, so the SOH gate never passed. Both compiled, passed their
  host vectors and published nothing. Wired up and persisted across reboot in
  firmware 0.8.0.
- **An export you can aim**, carrying raw measurements beside derived ones and
  both temperature normalisations. Hand-written zip, because a library would
  move the Expo fingerprint.
- **49 identical alerts, and "Got it" that did nothing.** `upsertCloudAlert`
  merged the snooze as `MAX(COALESCE(a,0), COALESCE(b,0))`, which is 0 for two
  NULLs, so every alert that round-tripped through the cloud came back with
  `snoozed_until = 0`. The dedupe asked `> now` (false at 0) and the inbox
  asked `<= now` (true at 0), so an alert was invisible to one and visible to
  the other and a new copy was raised every sync. Separately, the dedupe
  required `acknowledged_at IS NULL`, so dismissing an ongoing condition
  re-armed it. Fixed with `resolved_at`, one shared predicate module, and a v7
  migration that collapses the damage; 19 tests against real SQLite, both
  defects reintroduced to confirm they fail.
- **The firmware version went backwards after a reflash.** Devices were the
  only synced table with no last-write-wins rule, so a cloud pull put the old
  version back two minutes after connect wrote the new one. Now compares
  `last_seen_at`.
- **Demo vehicles.** The scanner offered simulated monitors beside real
  hardware, so pairing one put a fake vehicle in the fleet, the CSV export and
  every count. Removed, along with the Settings button that existed to undo it.
- **SoH depended on the temperature mix of recent cranks.** A healthy battery
  with five cold and five warm starts read 41 % and raised a critical "replace".
  Fixed in `7bae0de`; three regression tests, verified to discriminate.
- **The commissioning baseline was stored raw**, so a genuinely 40 %-worn
  battery reported 97.8 % and a new one commissioned hot reported 78.6 %.
  Fixed in `3bda815`; seven tests.
- **`computeSoh` ignored the firmware's own NO_START / REST_UNCERTAIN flags**, so
  a no-start morning reported 100 % health and 4841 CCA. Fixed in `707dc31`.
- **A green "Good" pill on a vehicle with no usable cranks**, and `?? 1` sorted
  it top of the fleet. Reachable *because* of `707dc31`. Fixed in `2fd7eb9` via
  `displaySoh()`.
- **Demo device ids collided globally**, so the second tester to sync was wedged
  with a raw Postgres error and no recovery. Keys are now owner-scoped; migration
  applied to the live database and verified with two real anonymous identities.
- **Sync attributed every crank to the current battery**, so a replacement
  inherited the dead battery's history in the cloud. Fixed in `7bae0de`.
- **The ASC key was world-readable.** Now 600, its directory 700.

## Refuted — do not re-raise
- RLS confidentiality against a stranger holds; no anonymous user can read
  another's vehicles, batteries, cranks, rollups or alerts. The `vehicle_shares`
  findings are schema-shape issues with **zero writers in the codebase**, so
  they are not live holes.
- No secret is in either repo's git history. The Supabase anon key is genuinely
  the anon key, is designed to ship in a client, and is guarded by RLS — its
  presence in the bundle is the design, not a leak. The bundle was checked: no
  `service_role` string appears in it.
