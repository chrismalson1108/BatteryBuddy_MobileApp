# Feature map

What a person can do in the app, screen by screen: how to get there, and what should be on the screen when it works, when
it is cancelled, when it fails, when there is nothing to show, and when there is no connection. Use it to check a build
the way a user would, and to see which states a change could break.

**Nothing in this file has been confirmed by running the app.** It was read from the code at commit 0bb5f87 (JS build 84,
2027-01-01), and every row says `not run`.

## How to use it

1. Find the screen in the index. Follow its "Reach" steps from a cold start. If a step does not work as written, that is
   a finding too.
2. Walk the rows you need. "What you should see" is what the code says will happen. It is not proof that this is right.
3. When you have seen a row on a real screen, change `not run` to what you saw it on: `seen 2027-02-01, iPhone 17
   Simulator, JS 85`. A passing test is not a sighting. Change it back to `not run` when that screen's code changes.
4. If the screen and the row disagree, find out which one is wrong before you change either.

`Source` is a file and line at commit 0bb5f87, with a few words from that line. Lines move, so search for the words.
Messages are quoted with plain hyphens and three dots, where the app may use a dash or an ellipsis.

"Disconnected" means no Bluetooth link to the monitor, or a phone with no internet for the cloud features. Each row says
which. "none in the code" means the screen has no such state; the row says where that was looked for.

**When you add a screen, add its section.** `__tests__/everyScreenOpened.test.ts` fails if a file under `src/app` is
missing here or if no test opens it.

**What the Simulator cannot show:** anything that needs a Bluetooth link, the camera or a real drive. Each section ends with what needs
hardware. Developer Mode offers simulated monitors there, because the Simulator has no radio.

## Index

| Screen | Route | File |
|---|---|---|
| [App start, crash screen and sign-in gate](#app-start-crash-screen-and-sign-in-gate---srcapp_layouttsx) | - | `src/app/_layout.tsx` |
| [Sign in](#sign-in---srcuiloginscreentsx) | - | `src/ui/LoginScreen.tsx` |
| [Tab bar](#tab-bar---srcapptabs_layouttsx) | - | `src/app/(tabs)/_layout.tsx` |
| [My vehicles](#my-vehicles---srcapptabsindextsx) | `/` | `src/app/(tabs)/index.tsx` |
| [Drives](#drives---srcapptabstripstsx) | `/trips` | `src/app/(tabs)/trips.tsx` |
| [Alerts](#alerts---srcapptabsalertstsx) | `/alerts` | `src/app/(tabs)/alerts.tsx` |
| [Settings](#settings---srcapptabssettingstsx) | `/settings` | `src/app/(tabs)/settings.tsx` |
| [Vehicle (the header shows the vehicle's name)](#vehicle-the-header-shows-the-vehicles-name---srcappvehicleidtsx) | `/vehicle/[id]` | `src/app/vehicle/[id].tsx` |
| [Engine starts](#engine-starts---srcapphistoryidtsx) | `/history/[id]` | `src/app/history/[id].tsx` |
| [Engine start](#engine-start---srcappcrankidtsx) | `/crank/[id]` | `src/app/crank/[id].tsx` |
| [Resting voltage (the header shows "[vehicle name] resting voltage")](#resting-voltage-the-header-shows-vehicle-name-resting-voltage---srcapprestsidtsx) | `/rests/[id]` | `src/app/rests/[id].tsx` |
| [Rest (the header shows "Rest" and its date)](#rest-the-header-shows-rest-and-its-date---srcapprestidtsx) | `/rest/[id]` | `src/app/rest/[id].tsx` |
| [Drive](#drive---srcapptripidtsx) | `/trip/[id]` | `src/app/trip/[id].tsx` |
| [Add a monitor](#add-a-monitor---srcappconnecttsx) | `/connect` | `src/app/connect.tsx` |
| [Set up battery (title "Edit vehicle" for the vehicle form)](#set-up-battery-title-edit-vehicle-for-the-vehicle-form---srcappcommissiontsx) | `/commission` | `src/app/commission.tsx` |
| [Scan battery label](#scan-battery-label---srcappscantsx) | `/scan` | `src/app/scan.tsx` |
| [Monitor firmware](#monitor-firmware---srcappfirmwaretsx) | `/firmware` | `src/app/firmware.tsx` |
| [WiFi](#wifi---srcappwifitsx) | `/wifi` | `src/app/wifi.tsx` |
| [Live diagnostics](#live-diagnostics---srcappdiagnosticstsx) | `/diagnostics` | `src/app/diagnostics.tsx` |
| [Developer Mode - Bench Only](#developer-mode---bench-only---srcappdevelopertsx) | `/developer` | `src/app/developer.tsx` |
| [Account](#account---srcappaccounttsx) | `/account` | `src/app/account.tsx` |
| [Export data](#export-data---srcappexporttsx) | `/export` | `src/app/export.tsx` |
| [How BatteryBuddy measures](#how-batterybuddy-measures---srcapphowtsx) | `/how` | `src/app/how.tsx` |
| [Problems & events](#problems--events---srcappproblemstsx) | `/problems` | `src/app/problems.tsx` |

## True on every screen

- When the app has a cloud account set up and nobody is signed in, only the sign-in screen exists. No route below can be opened, by tap or by link. `src/app/_layout.tsx:145` "if (!authed) {"
- A screen that crashes is replaced by "Something went wrong" with a "Try again" button. `src/app/_layout.tsx:43` "Something went wrong"<br>`src/app/_layout.tsx:50` "Try again"
- The app's link scheme is `batterybuddy`. Opening a route below by link is possible from the code; it has not been tried. `app.json:8` "batterybuddy"
- A second push of the same route within 800 ms is dropped. `src/ui/nav.ts:11` "PUSH_GUARD_MS = 800"

## How a figure gets its tier

Used by My vehicles, the vehicle screen and the history screens.

- The tier is the lower of two things: how wide the range is, and the ceiling of every cap on the figure `src/domain/qualifier.ts:477` "for (const c of cs) tier = lowerTier(tier, CAP_CEILING[c]);".
- Width bars for a percentage are 3, 6, 15 and 30 points for Confirmed, Good, Estimated and Rough. Wider than 30 is Withheld `src/domain/qualifier.ts:164` "points: [3, 6, 15, 30]".
- Words: `src/domain/qualifier.ts:289` "confirmed: 'Confirmed', good: 'Good', estimated: 'Estimated'".
- A Rough percentage is printed to the nearest 5 % `src/domain/qualifier.ts:549` "q.tier === 'rough' ? Math.round(x / 5) * 5".
- A health figure, or a charge from a parked reading or a last rest, that is Withheld only for its width still prints its number. Charge then shows its range beside the number; health shows "early estimate" `src/domain/qualifier.ts:473` "const keep = quantity === 'health_pct'".
- The approximate sign is removed on My vehicles and on the vehicle screen `src/domain/vehicleView.ts:75` "return text.replace(". It stays on the Resting voltage and Rest screens `src/ui/restTier.ts:48` "return displayText(q);".

## Starting the app

### App start, crash screen and sign-in gate - `src/app/_layout.tsx`

Reach:
1. Cold start the app. This is the shell around every screen, so there is no route of its own.
2. Signed out: the sign-in screen is shown in place of every route. `src/app/_layout.tsx:149` "LoginScreen />"
3. Signed in: the Vehicles tab (`/`).
4. A link such as `batterybuddy:///wifi` opens the app, but no route exists until sign-in is done. `app.json:8` "batterybuddy"<br>`src/app/_layout.tsx:145` "if (!authed) {"

A build with no cloud settings skips the gate and opens the app. `src/app/_layout.tsx:85` "{ setAuthed(true); return; }"

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | Cold start with a stored sign-in | The Vehicles tab with your vehicles. The app also looks for a nearby monitor and syncs with the cloud by itself. | `src/app/_layout.tsx:95` "setAuthed(!!data.session)"<br>`src/state/store.ts:953` "void get().autoConnectNearby();"<br>`src/state/store.ts:957` "void get().pushToCloud();" | not run |
| Cancel | - | none in the code. Looked in `src/app/_layout.tsx`: there is nothing to cancel at start. | `src/app/_layout.tsx:132` "if (authed === null) {" | not run |
| Error | Reading the stored sign-in fails, or takes more than 5 seconds | The sign-in screen | `src/app/_layout.tsx:96` "if (alive) setAuthed(false);"<br>`src/app/_layout.tsx:102` "}, 5000);" | not run |
| Error | The phone database cannot be opened | Vehicles tab with a card "Could not start", "The app could not open its database: ..." and a "Retry" button | `src/app/(tabs)/index.tsx:120` "The app could not open its database:"<br>`src/app/(tabs)/index.tsx:124` "onPress={() => { void init(); }}" | not run |
| Error | The database opens but the vehicles cannot be loaded, and no earlier figures are stored | "Could not start" and "The app opened its database but could not load your vehicles: ..." with "Retry" | `src/app/(tabs)/index.tsx:122` "The app opened its database but could not load your vehicles" | not run |
| Error | The vehicles cannot be loaded, but figures from the last run are stored | "Could not update" and "The app could not update your vehicles: ...", above the last figures, with "Retry" | `src/app/(tabs)/index.tsx:116` "'Could not update' : 'Could not start'"<br>`src/app/(tabs)/index.tsx:118` "The app could not update your vehicles:" | not run |
| Error | Any screen crashes while drawing | "Something went wrong", a note that your data is safe and the error is saved in Settings, "Try again", and "Details" which shows the error text | `src/app/_layout.tsx:43` "Something went wrong"<br>`src/app/_layout.tsx:46` "This screen hit an error. Your data is safe"<br>`src/app/_layout.tsx:50` "Try again"<br>`src/app/_layout.tsx:55` "'Hide details' : 'Details'" | not run |
| Empty | Signed in, no vehicles on this phone | "No vehicles yet" and the button "Add a monitor" | `src/app/(tabs)/index.tsx:137` "No vehicles yet"<br>`src/app/(tabs)/index.tsx:146` "Add a monitor" | not run |
| Disconnected | Phone offline, with a stored sign-in that has not expired | The app opens as normal. Cloud sync waits. | `src/state/store.ts:1932` "set({ cloudError: null, cloudPending: true"<br>`src/app/_layout.tsx:95` "setAuthed(!!data.session)" | not run |
| Disconnected | Phone offline, and the stored sign-in has expired | The sign-in screen, where signing in cannot work without the internet. This looks like a bug (read, not reproduced). | `src/app/_layout.tsx:95` "setAuthed(!!data.session)"<br>`src/app/_layout.tsx:145` "if (!authed) {" | not run |
| Disconnected | No monitor in Bluetooth range | The app opens as normal. The search runs after the vehicles are shown. | `src/state/store.ts:953` "void get().autoConnectNearby();" | not run |
| Loading | While the stored sign-in is being read | A spinner only, no text | `src/app/_layout.tsx:137` "ActivityIndicator color={t.textDim}" | not run |
| Loading | Signed in, first launch, vehicles not read yet | "Loading your vehicles..." above placeholder cards | `src/app/(tabs)/index.tsx:188` "Loading your vehicles" | not run |
| Permission denied | First time the signed-in app has a real monitor in its vehicle list | iOS asks for Bluetooth, then for location. Each is asked once per install. Refusing either shows nothing here; see the Permissions card in Settings. | `src/app/_layout.tsx:130` "useAskOnceThereIsAReason(authed === true);"<br>`src/lib/permissions.ts:533` "await askBluetooth();"<br>`src/lib/permissions.ts:538` "await askLocation();" | not run |

Flows:

**Recover from a crashed screen**
1. On "Something went wrong", tap "Details" to read the error text. `src/app/_layout.tsx:61` "{error.message}"
2. Tap "Try again". The screen is drawn again. `src/app/_layout.tsx:48` "onPress={retry}"
3. The crash is also written to the event log (Settings, Advanced, "Open problems & events"). `src/app/_layout.tsx:33` "code: 'screen.crashed'"

Run? not run

**Recover from a failed start**
1. On the Vehicles tab, tap "Retry". Start-up runs again. `src/app/(tabs)/index.tsx:124` "void init();"
2. If it fails again the card comes back with the new reason. `src/state/store.ts:961` "startupError: e?.message ?? String(e)"

Run? not run

**What signing out does to the shell**
1. When the account signs out, the app stops waiting for your monitors in the background, disconnects the monitor and forgets parked spots. `src/app/_layout.tsx:118` "forgetLinkTarget()"<br>`src/app/_layout.tsx:119` "forgetRoutes()"
2. The sign-in screen replaces every route. `src/app/_layout.tsx:123` "setAuthed(!!session);"

Run? not run

Needs hardware: the Bluetooth half of "Permission denied", and the automatic connection to a monitor. The location prompt can be shown in the Simulator. The crash and database error rows cannot be reached by tapping; they need a fault. Everything else can be reached in the Simulator.

### Sign in - `src/ui/LoginScreen.tsx`

Reach:
1. Cold start while signed out. It has no route. `src/app/_layout.tsx:149` "LoginScreen />"
2. Or from inside the app: Settings tab, "Account", "Sign out", "Sign out". `src/app/account.tsx:274` "text: 'Sign out'"
3. Or start the app when the stored sign-in cannot be read. `src/app/_layout.tsx:96` "if (alive) setAuthed(false);"

It is not a modal, a tab or a push. It replaces the whole app.

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | Email and password of an existing account, tap "Sign in" | The app opens on the Vehicles tab. There is no message. | `src/ui/LoginScreen.tsx:76` "await signInWithPassword(email, pw);"<br>`src/app/_layout.tsx:123` "setAuthed(!!session);" | not run |
| Success | Tap "Create an account", fill in both fields, tap "Create account" | The app opens. On a phone with no earlier data the vehicle list is empty. | `src/ui/LoginScreen.tsx:75` "await signUpWithPassword(email, pw);"<br>`src/ui/LoginScreen.tsx:189` "'Create account' : 'Sign in'" | not run |
| Success | Create an account when the cloud asks for email confirmation | Green text starting "Almost there", asking you to open the emailed link and then sign in | `src/ui/LoginScreen.tsx:82` "open the link we just emailed you, then sign in." | not run |
| Cancel | - | none in the code. Looked in `src/ui/LoginScreen.tsx`: no close or skip control. Switching between "Sign in" and "Create an account" clears the password and any message, and keeps the email. | `src/ui/LoginScreen.tsx:66` "setPw(''); setError(null); setNotice(null);" | not run |
| Error | Wrong email or password | "Wrong email or password." | `src/ui/LoginScreen.tsx:88` "Wrong email or password." | not run |
| Error | Create an account with an address that already has one | The form changes to "Sign in" by itself and shows "... already has an account. Enter your password to sign in." | `src/ui/LoginScreen.tsx:85` "setMode('signin');"<br>`src/ui/LoginScreen.tsx:86` "already has an account. Enter your password to sign in." | not run |
| Error | Any other refusal from the server | The server's own text | `src/ui/LoginScreen.tsx:92` "setError(msg);" | not run |
| Empty | No email with an @, or fewer than 6 characters in the password | The main button is disabled. No message says why; the password field shows "At least 6 characters" only when creating an account. | `src/ui/LoginScreen.tsx:51` "email.includes('@') && pw.length >= 6 && !busy"<br>`src/ui/LoginScreen.tsx:191` "disabled={!canSubmit}"<br>`src/ui/LoginScreen.tsx:147` "'At least 6 characters' : 'Your password'" | not run |
| Disconnected | Phone offline, tap "Sign in" | "Could not reach the server. Check your connection and try again." | `src/ui/LoginScreen.tsx:90` "Could not reach the server. Check your connection" | not run |
| Loading | While the request runs | The button shows a spinner and the fields cannot be edited | `src/ui/LoginScreen.tsx:190` "loading={busy}"<br>`src/ui/LoginScreen.tsx:139` "editable={!busy}" | not run |
| Loading | An app update has been downloaded and is waiting | A box: "An update is ready. Close and reopen BatteryBuddy to finish updating." | `src/ui/LoginScreen.tsx:122` "UpdatePendingNotice style="<br>`src/ui/UpdatePendingNotice.tsx:19` "An update is ready. Close and reopen BatteryBuddy" | not run |

Flows:

**Sign in**
1. Check the heading "BatteryBuddy" and the line "Sign in to see your vehicles". `src/ui/LoginScreen.tsx:116` "'Sign in to see your vehicles'"
2. Type into "you@example.com" and "Your password". "Show" and "Hide" switch the password between visible and hidden. `src/ui/LoginScreen.tsx:128` "you@example.com"<br>`src/ui/LoginScreen.tsx:169` "{show ? 'Hide' : 'Show'}"
3. Tap "Sign in", or the keyboard's go key. `src/ui/LoginScreen.tsx:158` "if (canSubmit) void submit();"
4. On success the app replaces this screen. The cloud then fills in your vehicles. `src/ui/LoginScreen.tsx:183` "Signing in brings back your vehicles and their history."
5. On failure the red text appears under the password and the typed values stay. `src/ui/LoginScreen.tsx:175` "marginTop: space.md }}>{error}"

There is no "forgot password" link on this screen. Looked in `src/ui/LoginScreen.tsx`.

Run? not run

**Create an account**
1. Tap "Create an account" beside "New here?". `src/ui/LoginScreen.tsx:200` "'Sign in' : 'Create an account'"<br>`src/ui/LoginScreen.tsx:198` "'Already have an account?' : 'New here?'"
2. The line under the name becomes "Create an account to get started". `src/ui/LoginScreen.tsx:116` "'Create an account to get started'"
3. Fill in both fields and tap "Create account". This creates an account in the cloud. `src/ui/LoginScreen.tsx:75` "await signUpWithPassword(email, pw);"
4. To back out, tap "Sign in" beside "Already have an account?". `src/ui/LoginScreen.tsx:65` "setMode(signingUp ? 'signin' : 'signup');"

Run? not run

Needs hardware: none. All rows can be reached in the Simulator with a network connection. The email confirmation row depends on a cloud setting: unknown whether it is on.

### Tab bar - `src/app/(tabs)/_layout.tsx`

Reach:
1. Cold start, signed in. The bar is at the bottom of the four tab screens.
2. Tabs in order: "Vehicles" (`/`), "Drives" (`/trips`), "Alerts" (`/alerts`), "Settings" (`/settings`). `src/app/(tabs)/_layout.tsx:85` "tabBarLabel: 'Vehicles'"<br>`src/app/(tabs)/_layout.tsx:94` "tabBarLabel: 'Drives'"<br>`src/app/(tabs)/_layout.tsx:102` "tabBarLabel: 'Alerts'"<br>`src/app/(tabs)/_layout.tsx:116` "tabBarLabel: 'Settings'"

Screens opened by a push show a back button named "Back". `src/app/_layout.tsx:173` "headerShown: false, title: 'Back'"

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | Tap each tab | The screen changes. Headers read "My vehicles", "Drives", "Alerts", "Settings". "My vehicles" has a + button at the top right. | `src/app/(tabs)/_layout.tsx:84` "title: 'My vehicles'"<br>`src/app/(tabs)/_layout.tsx:86` "FleetAddButton color={t.text}" | not run |
| Success | At least one open warning or critical alert on a vehicle in the list | A number on "Alerts". It is red when any is critical, amber otherwise. Information-only alerts are not counted. | `src/app/(tabs)/_layout.tsx:107` "tabBarBadgeStyle: critical"<br>`src/app/(tabs)/_layout.tsx:109` "backgroundColor: t.watch"<br>`src/ui/alertDisplay.ts:129` "a.severity === 'critical'" | not run |
| Success | Wide window (iPad) | The labels sit beside the icons instead of under them | `src/app/(tabs)/_layout.tsx:73` "tabBarLabelPosition: L.tabBar.labelPosition"<br>`src/ui/layout.ts:147` "'below-icon' as const : 'beside-icon'" | not run |
| Cancel | - | none in the code. Looked in `src/app/(tabs)/_layout.tsx`. | `src/app/(tabs)/_layout.tsx:57` "counts.attention > 0 ?" | not run |
| Error | - | none in the code. Looked in `src/app/(tabs)/_layout.tsx`. A start-up fault is shown on the Vehicles tab. | `src/app/(tabs)/index.tsx:116` "'Could not start'" | not run |
| Empty | No open warning or critical alerts | No number on "Alerts" | `src/app/(tabs)/_layout.tsx:57` "counts.attention > 0 ?" | not run |
| Disconnected | No monitor connected, or phone offline | none in the code: the bar looks the same. Looked in `src/app/(tabs)/_layout.tsx`. | `src/app/(tabs)/_layout.tsx:57` "counts.attention > 0 ?" | not run |

Flows: none beyond switching tabs.

Needs hardware: none. The badge needs an account that has an open alert.

## Tabs

### My vehicles - `src/app/(tabs)/index.tsx`

Reach:
1. Open the app. This tab is the first screen. Header "My vehicles", tab label "Vehicles" `src/app/(tabs)/_layout.tsx:84` "title: 'My vehicles'"; `src/app/(tabs)/_layout.tsx:85` "tabBarLabel: 'Vehicles'".
2. From another tab, tap "Vehicles".

Route: `/` (no params). It is a tab.

Other entry points:
- "Back to My vehicles" on a vehicle that is not found `src/app/vehicle/[id].tsx:768` "router.replace('/')".
- Back from any pushed screen. The system back control reads "Back" `src/app/_layout.tsx:173` "title: 'Back'".
- After "Archive" on a vehicle, the app goes back one screen, normally to here `src/app/vehicle/[id].tsx:1130` "router.back();".

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success: list | Sign in with one or more vehicles | One card per vehicle: name, year make model, a status line, State of charge, State of health, a health pill when there is a verdict, "Updated ...", and "How sure is this?". Tap the card to open the vehicle. | `src/app/(tabs)/index.tsx:200` "/vehicle/${item.vehicle.id}"<br>`src/ui/fleet/VehicleCard.tsx:403` "How sure is this?"<br>`src/ui/fleet/VehicleCard.tsx:419` "Opens the vehicle" | not run |
| Success: charge with a tier (Confirmed, Good, Estimated, Rough) | The vehicle has a count from the monitor, a count from this phone, a parked reading, or a last rest that passes its bars. The order is in the vehicle screen section. | The percentage. The tier is not on the closed card. Open "How sure is this?" for the range and the tier word, for example "70-95% - Rough" (a middle dot separates them). | `src/ui/fleet/VehicleCard.tsx:162` "shownChargeFigure(summary, nowS)"<br>`src/ui/fleet/VehicleCard.tsx:269` "cv.range && !chargeWide" | not run |
| Success: charge from the last rest | No count and no parked reading under 6 h old gives a figure; a settled rest does | The percentage with the rest's age under it: "last rest, N ago", and "has been driven since" when that is so | `src/domain/socCharge.ts:956` "last rest, "<br>`src/domain/vehicleView.ts:121` "return charge.kind === 'last-rest' ? charge.label : null;" | not run |
| Success: charge Withheld for width, number still shown | A parked reading or last rest whose range is wider than the Rough bar | The number with its range beside it on the closed card, and no words such as "Well charged". Under "How sure is this?": "Withheld" and "Shown only with its range: ..." or the reason. | `src/ui/fleet/VehicleCard.tsx:205` "words: chargeWideRange ? null"<br>`src/ui/fleet/VehicleCard.tsx:271` "${cv.tierWord}" | not run |
| Success: charge Withheld, no number | A reading exists but the app will not stand behind it (fault window, temperature not measured, count too uncertain) | A dash and "No number yet". The reason is under "How sure is this?" as "Withheld" plus the reason. | `src/ui/statusWords.ts:99` "case 'withheld': return 'No number yet';"<br>`src/domain/vehicleView.ts:93` "return 'withheld';" | not run |
| Success: charge, nothing measured | A paired vehicle that has never been parked and quiet long enough | A dash and "No reading yet" | `src/ui/statusWords.ts:100` "return 'No reading yet';"<br>`src/domain/socCharge.ts:1047` "label: 'not measured'" | not run |
| Success: charge, no battery on the monitor | The newest reading is under 3.0 V and under 6 h old | A dash, "No battery connected", and the status "The monitor can't see a battery" | `src/ui/statusWords.ts:102` "return 'No battery connected';"<br>`src/domain/batteryStatus.ts:272` "It reads no battery voltage." | not run |
| Success: charge, older rest shown because the newer one gives no number | The newest rest is in a fault window, or its temperature was not measured, and an older rest is usable | The older rest's figure and age. "How sure is this?" adds "A newer rest, N ago, gives no number: ...". | `src/domain/socCharge.ts:1003` "A newer rest, "<br>`src/ui/fleet/VehicleCard.tsx:276` "fleet-card-newer-rest" | not run |
| Success: health with a verdict | 3 or more measurable starts that pass the health checks | The percentage, words under it on the wide card, a coloured edge bar, and a pill: "Healthy", "May be wearing", "Wearing", "May need replacing", "Uncertain" or "Replace it". No range is printed. | `src/ui/statusWords.ts:24` "case 'Good': return 'Healthy';"<br>`src/ui/fleet/VehicleCard.tsx:385` "fleet-card-health-pill"<br>`src/ui/fleet/VehicleCard.tsx:430` "m.verdict !== 'Unknown'" | not run |
| Success: health of a new battery graded on its rating | The battery was replaced recently and is measured against the rating typed in for it | The pill says "May be weaker than rated", "Weaker than rated", "May be far weaker than rated", "Uncertain" or "Far weaker than rated", not "Wearing" | `src/ui/statusWords.ts:66` "case 'Watch': return 'Weaker than rated';"<br>`src/ui/fleet/VehicleCard.tsx:181` "newBatteryOnRating(summary, nowS)" | not run |
| Success: health, early estimate | Fewer than 3 usable starts but a provisional figure exists, or a health figure wider than the Rough bar | The percentage with "early estimate" under it. No pill and no edge bar. A number that would be green is grey. "How sure is this?" says "provisional" with its tier and reason, or "Withheld" with the tier sentence. | `src/ui/fleet/VehicleCard.tsx:177` "'early estimate'"<br>`src/ui/fleet/VehicleCard.tsx:288` "provisional"<br>`src/ui/fleet/VehicleCard.tsx:286` "Withheld" | not run |
| Success: health Withheld, no number | A health figure was computed and withheld for a reason other than width | A dash and "No number yet" | `src/ui/fleet/VehicleCard.tsx:178` "'No number yet' : noHealthWords(soh)" | not run |
| Success: no health, no starts | No engine start recorded | A dash and "No engine starts recorded yet" | `src/ui/fleet/VehicleCard.tsx:61` "No engine starts recorded yet" | not run |
| Success: no health, starts but none measurable | Starts exist, every one refused | A dash and "N engine starts so far; none could be measured yet" | `src/ui/fleet/VehicleCard.tsx:63` "so far; none could be measured yet" | not run |
| Success: no health, too few measurable | 1 or 2 measurable starts and no provisional figure | A dash and "N of 3 measurable engine starts so far" | `src/ui/fleet/VehicleCard.tsx:65` "measurable engine starts so far"<br>`src/domain/sohEstimation.ts:1068` "MIN_CRANKS_FOR_A_BAND = 3" | not run |
| Success: no health, enough starts | 3 or more measurable starts, still no figure | A dash and "Not certain enough for a number yet" | `src/ui/fleet/VehicleCard.tsx:66` "Not certain enough for a number yet" | not run |
| Success: status line hidden | The status would be "Still learning this battery's health", "No recent readings" or "Health was good when last measured" | No status line on the card. The vehicle screen does show it. | `src/ui/fleet/VehicleCard.tsx:108` "['R12', 'R13', 'R13b']" | not run |
| Success: needs attention | One or more vehicles have an open critical or warning alert | A banner above the cards: "N vehicles need attention now" (critical) or "N vehicles to check soon" (warning), with "Review". Tap opens Alerts. | `src/ui/fleet/VehicleCard.tsx:73` "attention now"<br>`src/ui/fleet/VehicleCard.tsx:77` "to check soon"<br>`src/ui/fleet/AttentionBanner.tsx:27` "${words.text}. Review" | not run |
| Success: monitor moved to another car | The vehicle's monitor is now on another vehicle | Status "History only", "Last data [date]" instead of "Updated", and under "How sure is this?" a sentence that says the history is kept | `src/ui/fleet/VehicleCard.tsx:194` "Last data "<br>`src/domain/vehicleView.ts:81` "This monitor is no longer on this vehicle"<br>`src/domain/batteryStatus.ts:237` "'History only', said" | not run |
| Success: app update waiting | An over-the-air update has been downloaded | A notice above the cards: "An update is ready. Close and reopen BatteryBuddy to finish" | `src/ui/UpdatePendingNotice.tsx:19` "An update is ready. Close and reopen BatteryBuddy to finish" | not run |
| Loading: first launch | Open the app with no stored list | "Loading your vehicles..." over two grey skeleton cards | `src/app/(tabs)/index.tsx:188` "Loading your vehicles"<br>`src/app/(tabs)/index.tsx:195` "FleetSkeletons />" | not run |
| Loading: later launch | Open the app with a stored list | The last computed cards at once, with "Updating... (as of HH:MM)" above them until the refresh lands | `src/state/fleetCache.ts:217` "(as of ${asOf})"<br>`src/app/(tabs)/index.tsx:190` "fleetRefreshError ? t.watchText" | not run |
| Cancel | - | none in the code. The screen has no dialog or form. Looked in the whole file and in src/ui/fleet. Closing "How sure is this?" only folds it. | `src/ui/fleet/VehicleCard.tsx:404` "onToggleDetails(!detailsOpen)" | not run |
| Error: app could not start | The local database does not open, or the vehicles cannot be loaded, and no stored list exists | A red-bordered card "Could not start" with the reason and "Retry". "No vehicles yet" is not shown. | `src/app/(tabs)/index.tsx:120` "The app could not open its database"<br>`src/app/(tabs)/index.tsx:122` "could not load your vehicles"<br>`src/app/(tabs)/index.tsx:124` "void init();" | not run |
| Error: update failed behind a stored list | The launch refresh fails while the stored list is on screen | Card "Could not update", "The figures below are the last ones it computed.", "Retry"; the line above the cards says "Could not update. Showing figures as of HH:MM." | `src/app/(tabs)/index.tsx:118` "The app could not update your vehicles"<br>`src/state/fleetCache.ts:216` "Could not update. Showing figures as of " | not run |
| Error: last sync with the monitor failed | The newest sync attempt failed and nothing newer has arrived | "Last sync failed N ago" under "Updated ..." | `src/domain/syncHealth.ts:103` "Last sync failed "<br>`src/ui/fleet/VehicleCard.tsx:395` "fleet-card-stale" | not run |
| Error: pull to refresh fails | Pull down while the local read fails | No message in this screen's code. This looks like a bug (read, not reproduced). | `src/app/(tabs)/index.tsx:87` "await refreshFleet();" | not run |
| Empty | Signed in, no vehicles | The logo, "No vehicles yet", "Add a monitor to get started.", button "Add a monitor", and "Built by" | `src/app/(tabs)/index.tsx:137` "No vehicles yet"<br>`src/app/(tabs)/index.tsx:138` "Add a monitor to get started."<br>`src/app/(tabs)/index.tsx:146` "fleet-empty-add" | not run |
| Disconnected: no Bluetooth link | Monitor out of range or Bluetooth off | Nothing on this screen names the link. Cards keep the last figures; "Updated N ago" ages. With a link, the live frame makes "Updated" current. | `src/ui/fleet/VehicleCard.tsx:195` "'never connected'"<br>`src/ui/fleet/VehicleCard.tsx:191` "newerReadingS(lastUpdatedAt(summary, nowS), liveS)" | not run |
| Disconnected: phone offline | Airplane mode, then pull to refresh | The list is re-read from this phone. The cloud copy waits silently; no message here. | `src/state/store.ts:1932` "cloudPending: true"<br>`src/app/(tabs)/index.tsx:86` "await pushToCloud();" | not run |

Flows:

Add a monitor
1. Tap "Add a monitor" at the end of the list, or the plus in the header, or the button on the empty screen. All three open the "Add a monitor" sheet, `/connect` `src/app/(tabs)/index.tsx:214` "router.push('/connect')"; `src/ui/fleet/FleetAddButton.tsx:15` "router.push('/connect')"; `src/app/(tabs)/index.tsx:146` "router.push('/connect')".
2. The rest of that flow belongs to the connect screen. Closing the sheet returns here and writes nothing from this screen.
Run? not run

Pull to refresh
1. Pull the list down. The app pushes waiting changes to the cloud, then re-reads the vehicles `src/app/(tabs)/index.tsx:86` "await pushToCloud();"; `src/app/(tabs)/index.tsx:87` "await refreshFleet();".
2. There is no dialog and no Cancel. The spinner stops when both end.
3. Failure: no message from this handler. Coming back to the tab also refreshes, at most once a minute `src/app/(tabs)/index.tsx:25` "HOME_FOCUS_REFRESH_MS = 60_000".
Run? not run

Check how sure a figure is
1. Tap "How sure is this?" on a card. It opens under the card without leaving the list `src/ui/fleet/VehicleCard.tsx:403` "fleet-card-details-toggle".
2. Read State of charge (range and tier, or "Withheld" and why), State of health (exact label, tier, cranking range), and Battery (brand and ratings, or "No battery configured" or "No rating set") `src/ui/fleet/VehicleCard.tsx:237` "No battery configured"; `src/ui/fleet/VehicleCard.tsx:240` "No rating set".
3. Tap it again to close. Nothing is written.
Run? not run

Review alerts from the banner
1. Tap the banner. The Alerts tab opens `src/app/(tabs)/index.tsx:192` "router.push('/alerts')".
Run? not run

Needs hardware: a live "Updated" time needs Bluetooth and a monitor. All other rows depend on stored data, so they can be reached in the Simulator with an account that has such data. The update notice needs a build that receives over-the-air updates: unknown in the Simulator. The startup error cards need a broken database: unknown how to force it.

### Drives - `src/app/(tabs)/trips.tsx`

Reach:
1. Open the app and sign in if asked.
2. Tap the "Drives" tab at the bottom. `src/app/(tabs)/_layout.tsx:94` "tabBarLabel: 'Drives'"

Route: `/trips`. No params. It is a tab. No other screen links to it: a search for `/trips` in `src/` found no push, replace, Link, href or Redirect.

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | Open the tab with at least one recorded drive | A count such as "3 drives", then day headers ("Today", "Yesterday", or a date), newest first. Each card has the start time, the duration, the vehicle name and one coloured phrase | `src/app/(tabs)/trips.tsx:307` "trips.length === 1 ? '' : 's'}"<br>`src/app/(tabs)/trips.tsx:60` "return 'Today'"<br>`src/app/(tabs)/trips.tsx:61` "return 'Yesterday'"<br>`src/app/(tabs)/trips.tsx:271` "label: dayLabel(trip.startedAt, today)" | not run |
| Success | Read the phrase on a card | One of "Battery gained charge", "Battery lost charge", "No clear gain or loss", "Not judged yet", or "Charge not judged on this drive" when the drive is in an excluded window | `src/ui/driveVerdict.ts:46` "'Battery gained charge'"<br>`src/ui/driveVerdict.ts:47` "'Battery lost charge'"<br>`src/ui/driveVerdict.ts:48` "'No clear gain or loss'"<br>`src/ui/driveVerdict.ts:49` "'Not judged yet'"<br>`src/ui/driveVerdict.ts:67` "'Charge not judged on this drive'" | not run |
| Success | Open the tab while a drive is still going | A grey "In progress" pill on that card. The duration ends in "so far" | `src/domain/driveEnd.ts:288` "'In progress'"<br>`src/domain/driveEnd.ts:291` "{text} so far"<br>`src/app/(tabs)/trips.tsx:431` "endWords?.status ?" | not run |
| Success | Find a drive whose recording stopped before the engine did | The duration reads "at least ...". Under Details a line names the last reading and says "Open the drive for why." | `src/domain/driveEnd.ts:291` "at least"<br>`src/app/(tabs)/trips.tsx:470` "Open the drive for why." | not run |
| Success | Tap "Details" on a card | Net charge with its band, alternator voltage, and the number of starts. The card does not open the drive | `src/app/(tabs)/trips.tsx:438` "trips-drive-details-toggle"<br>`src/app/(tabs)/trips.tsx:451` "Net charge"<br>`src/app/(tabs)/trips.tsx:458` "Alternator"<br>`src/app/(tabs)/trips.tsx:463` "trip.crankSeqs.length" | not run |
| Success | Tap "Details" on a drive in an excluded window | The first line says the drive is "In a window excluded for current (...) - not comparable" | `src/app/(tabs)/trips.tsx:448` "trips-drive-excluded"<br>`src/ui/driveVerdict.ts:73` "In a window excluded for current (" | not run |
| Success | Tap "About these numbers" inside Details | The current-sensor caveat for that drive: never zeroed, or zeroed and drifting | `src/app/(tabs)/trips.tsx:478` "About these numbers"<br>`src/domain/currentCaveat.ts:89` "current channel has never been zeroed"<br>`src/domain/currentCaveat.ts:118` "the current channel drifts about" | not run |
| Success | Look at a card with refused readings | "2 odd readings left out" under the phrase | `src/app/(tabs)/trips.tsx:66` "odd reading" | not run |
| Success | Scroll to the bottom when some starts had no drive | A closed row "N starts with no drive". Open it for a caption and one row per start with its dip in volts. At most 40 loose records are kept | `src/app/(tabs)/trips.tsx:333` "with no drive"<br>`src/app/(tabs)/trips.tsx:334` "The engine turned over, but no drive followed"<br>`src/domain/looseStarts.ts:57` "The engine turned over but the alternator did not run"<br>`src/app/(tabs)/trips.tsx:200` ".slice(0, 40)" | not run |
| Success | Same place, when the monitor recorded something that was not a start | A second closed row "N records that were not a start". Each row inside gives its reason | `src/app/(tabs)/trips.tsx:348` "not a start"<br>`src/app/(tabs)/trips.tsx:349` "Recorded by the monitor, but not engine starts"<br>`src/domain/looseStarts.ts:30` "not a start - the current sensor read current"<br>`src/domain/looseStarts.ts:33` "not a start - the voltage fell to" | not run |
| Success | Open "N starts with no drive" when one start was only partly captured | That row has a "Partly recorded" pill instead of a dip, and a reason under it | `src/app/(tabs)/trips.tsx:245` "Partly recorded"<br>`src/app/(tabs)/trips.tsx:249` "{verdict.why ?"<br>`src/domain/looseStarts.ts:52` "not a full crank measurement -" | not run |
| Cancel | - | none in the code. No dialog or form here (searched the file for Alert.alert and Cancel) | `src/app/(tabs)/trips.tsx:275` "return (" | not run |
| Error | The first read of the phone's data fails | "Couldn't load drives." with a "Try again" button | `src/app/(tabs)/trips.tsx:291` "Couldn't load drives."<br>`src/app/(tabs)/trips.tsx:293` "Try again" | not run |
| Error | A later reload fails after the list had loaded | The old list stays. Nothing on the screen says the reload failed | `src/app/(tabs)/trips.tsx:209` "prev === true ? prev : 'failed'" | not run |
| Empty | Open the tab with no drives and no loose starts on the phone | "No drives yet" and a line saying a drive appears after the engine has run for a couple of minutes | `src/app/(tabs)/trips.tsx:299` "No drives yet"<br>`src/app/(tabs)/trips.tsx:301` "A drive appears after the engine has run for a couple of" | not run |
| Disconnected | No Bluetooth link to the board | Same list. It is built from what the phone has stored, so nothing changes and no message appears | `src/app/(tabs)/trips.tsx:167` "await boardTrips(dev, { madeUntil, zeroed });" | not run |
| Disconnected | Phone offline, then pull down to refresh | The cloud step is skipped without a message, then the phone's own data is read again and the spinner stops | `src/app/(tabs)/trips.tsx:261` "await useApp.getState().pushToCloud();"<br>`src/state/store.ts:1931` "if (!net.isInternetReachable) {"<br>`src/app/(tabs)/trips.tsx:262` "await load(true);" | not run |
| Loading | The first load of the tab | "Loading drives..." over two grey placeholder cards | `src/app/(tabs)/trips.tsx:284` "Loading drives"<br>`src/app/(tabs)/trips.tsx:283` "trips-loading" | not run |

Flows:

Refresh the list
1. Pull the list down. The spinner shows. `src/app/(tabs)/trips.tsx:279` "refreshing={pulling} onRefresh"
2. The app sends and fetches cloud data first, then re-reads the phone's drives. `src/app/(tabs)/trips.tsx:261` "pushToCloud()"<br>`src/app/(tabs)/trips.tsx:262` "await load(true);"
3. There is no Cancel. A failed cloud step is not reported on this screen. `src/app/(tabs)/trips.tsx:261` "catch { /* the re-read below still runs */ }"

Run? not run

Open a drive or a start
1. Tap the top part of a drive card. The Drive screen opens. `src/app/(tabs)/trips.tsx:225` "router.push("
2. Or open "N starts with no drive" (or "N records that were not a start") and tap a row. The Engine start screen opens. `src/app/(tabs)/trips.tsx:237` "router.push("
3. Nothing is written by either tap.

Run? not run

Needs hardware: none of the rows needs Bluetooth, a camera, location or notifications to display, because the list reads stored data. New drives are recorded only by a real board, so the Simulator needs an account that already has drives in the cloud. The "In progress" row needs a board in a running car (or cloud data that is minutes old).

### Alerts - `src/app/(tabs)/alerts.tsx`

Reach:
1. Open the app and sign in if asked.
2. Tap the "Alerts" tab. A number on the tab is the count of open alerts that need attention. `src/app/(tabs)/_layout.tsx:102` "tabBarLabel: 'Alerts'"<br>`src/app/(tabs)/_layout.tsx:104` "tabBarBadge: open"

Route: `/alerts`. No params. It is a tab. Other entry points:
- The banner on the Vehicles tab, such as "1 needs attention now" or "2 things to watch". Only when a warning or critical alert is open. `src/app/(tabs)/index.tsx:192` "router.push('/alerts')"<br>`src/domain/openAlerts.ts:87` "attention now"<br>`src/domain/openAlerts.ts:88` "to watch"
- The note line under the status on a vehicle screen. Only when that vehicle's status carries an alert note. `src/app/vehicle/[id].tsx:2088` "onNote={() => router.push('/alerts')}"<br>`src/app/vehicle/[id].tsx:1191` "status.note ? alertHeadline"

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | Open the tab with open alerts | Cards grouped under each vehicle's name, most severe first. Each card has a headline, a pill ("Needs attention", "Check soon" or "Note"), one line on what to do, and the date | `src/app/(tabs)/alerts.tsx:282` "title={g.name}"<br>`src/app/(tabs)/alerts.tsx:204` "{headline}"<br>`src/ui/alertDisplay.ts:18` "critical: 'Needs attention', warn: 'Check soon'"<br>`src/app/(tabs)/alerts.tsx:192` "const todo = alertToDo(a);" | not run |
| Success | Tap "Details" on a card | The alert's own title and full text open under the date | `src/app/(tabs)/alerts.tsx:222` ">Details"<br>`src/app/(tabs)/alerts.tsx:228` "{a.title}" | not run |
| Success | A condition raised more than once | One card, with "and 2 earlier" or "and 2 more" after the date | `src/app/(tabs)/alerts.tsx:167` "newer ? 'more' : 'earlier'" | not run |
| Success | Tap "Show alerts you've dismissed" | Every alert, open or not. Closed ones are marked "Cleared" or "Dismissed" and say "Was: ..." | `src/app/(tabs)/alerts.tsx:171` "'Show open only' : 'Show alerts you"<br>`src/app/(tabs)/alerts.tsx:196` "'Cleared' : 'Dismissed'"<br>`src/app/(tabs)/alerts.tsx:194` "SEVERITY_WORDS[a.severity]}" | not run |
| Success | Alerts whose vehicle is not in the fleet | A last closed group "Other vehicles (N)" that still names its worst news, such as "1 needs attention" | `src/ui/alertDisplay.ts:83` "'Other vehicles'"<br>`src/app/(tabs)/alerts.tsx:42` "k === 1 ? 's' : ''} attention"<br>`src/app/(tabs)/alerts.tsx:43` "to check soon" | not run |
| Success | Open alerts exist that the list leaves out | A line under the list: "N more open alerts are not shown: for an archived vehicle, or the same condition raised twice." | `src/app/(tabs)/alerts.tsx:144` "not shown: for an archived vehicle" | not run |
| Cancel | Tap "Snooze", then "Cancel" | The dialog closes and the card stays. Nothing is written | `src/app/(tabs)/alerts.tsx:137` "{ text: 'Cancel', style: 'cancel' }" | not run |
| Error | The phone's alerts cannot be read and nothing was loaded before | "Couldn't read the alerts on this device." with "Try again" | `src/app/(tabs)/alerts.tsx:263` "Couldn't read the alerts on this device."<br>`src/app/(tabs)/alerts.tsx:264` "Try again" | not run |
| Error | "Got it" or "Snooze" cannot be saved | No message in the code; the card stays | `src/app/(tabs)/alerts.tsx:124` "await DB.acknowledgeAlert(x.id);"<br>`src/app/(tabs)/alerts.tsx:130` "await DB.snoozeAlert(x.id, days);" | not run |
| Empty | No open alerts, and no check has run since the app opened | "No open alerts" and "Not checked yet since the app opened." | `src/app/(tabs)/alerts.tsx:270` "'No open alerts'"<br>`src/app/(tabs)/alerts.tsx:349` "Not checked yet since the app opened." | not run |
| Empty | No open alerts, after a check | "No open alerts" and "Last checked ... ago" | `src/app/(tabs)/alerts.tsx:352` "Last checked" | not run |
| Empty | No alert was ever raised, with dismissed ones shown | "No alerts recorded" and "Nothing has been raised yet." | `src/app/(tabs)/alerts.tsx:270` "'No alerts recorded'"<br>`src/app/(tabs)/alerts.tsx:271` "Nothing has been raised yet." | not run |
| Disconnected | No Bluetooth link to the board | The stored alerts still show. No new check runs: checks run after a sync with a monitor. The screen has no "not connected" message | `src/app/(tabs)/alerts.tsx:353` "Alerts are checked again after the next sync with a monitor."<br>`src/state/store.ts:1864` "await runAlertPass();" | not run |
| Disconnected | Phone offline, then pull to refresh | Nothing different. The pull re-reads the phone only | `src/app/(tabs)/alerts.tsx:98` "await load(); await refreshFleet();" | not run |
| Loading | The first load of the tab | Two grey placeholder cards, no text | `src/app/(tabs)/alerts.tsx:250` "alerts-loading" | not run |
| Confirm | Tap "Snooze" on a card | A dialog "Snooze this alert" with "It will come back if the condition is still there." and the buttons "Cancel", "3 days", "30 days" | `src/app/(tabs)/alerts.tsx:136` "'Snooze this alert', 'It will come back"<br>`src/app/(tabs)/alerts.tsx:138` "text: '3 days'"<br>`src/app/(tabs)/alerts.tsx:139` "text: '30 days'" | not run |

Flows:

Dismiss an alert
1. Tap "Got it" on a card. There is no confirmation. `src/app/(tabs)/alerts.tsx:236` "variant="
2. Every open alert of the same kind on that vehicle is marked as acknowledged on the phone. `src/app/(tabs)/alerts.tsx:124` "for (const x of group(a)) await DB.acknowledgeAlert(x.id);"<br>`src/db/index.ts:2108` "UPDATE alerts SET acknowledged_at = ? WHERE id = ?"
3. The card leaves the list. It is still under "Show alerts you've dismissed", faded, without buttons. `src/app/(tabs)/alerts.tsx:233` "{!acked ? ("<br>`src/app/(tabs)/alerts.tsx:201` "opacity: acked ? 0.55 : 1"
4. There is no undo in the code. Nothing is sent to the board.

Run? not run

Snooze an alert
1. Tap "Snooze". The dialog "Snooze this alert" opens. `src/app/(tabs)/alerts.tsx:237` "variant="<br>`src/app/(tabs)/alerts.tsx:136` "RNAlert.alert('Snooze this alert'"
2. Tap "3 days" or "30 days". "Cancel" changes nothing. `src/app/(tabs)/alerts.tsx:138` "void snoozeFor(a, 3);"<br>`src/app/(tabs)/alerts.tsx:137` "{ text: 'Cancel', style: 'cancel' }"
3. The end date is saved on the phone and the card leaves the list until then. `src/db/index.ts:2112` "UPDATE alerts SET snoozed_until = ? WHERE id = ?"

Run? not run

Go to the vehicle
1. Tap "Open vehicle". The vehicle screen opens. The button is missing when the alert has no vehicle. `src/app/(tabs)/alerts.tsx:239` "Open vehicle"<br>`src/app/(tabs)/alerts.tsx:238` "{a.vehicle_id ? ("

Run? not run

Needs hardware: reading, dismissing and snoozing stored alerts works without hardware. Raising a new alert needs a sync with a board, or live readings from one. The "Last checked" row needs the same.

### Settings - `src/app/(tabs)/settings.tsx`

Reach:
1. Cold start, signed in, tap "Settings". Route `/settings`, a tab. `src/app/(tabs)/_layout.tsx:116` "tabBarLabel: 'Settings'"

No other screen links here. Looked for the route in router.push, router.replace, Link, href and Redirect across `src/`.

Sections from top to bottom: Permissions, Account, Sync, Data, Archived (only when there is one), About, Advanced, Developer Mode (only after it is unlocked).

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | Signed in with an email | "Signed in as" with the address, an "Account" link, and under Sync "Your vehicles and history are backed up to your account automatically." | `src/app/(tabs)/settings.tsx:165` "Signed in as"<br>`src/app/(tabs)/settings.tsx:139` "backed up to your account automatically." | not run |
| Success | Every permission the app needs is allowed | The Permissions card is one row: "Bluetooth, Location and Camera are allowed" with "Review". Location must be "Always" and precise. | `src/ui/PermissionsCard.tsx:42` "Bluetooth, Location and Camera are allowed"<br>`src/ui/PermissionsCard.tsx:33` "snap.location === 'always' && snap.precise !== false"<br>`src/ui/PermissionsCard.tsx:128` "{reviewing ? 'Hide' : 'Review'}" | not run |
| Success | Tap "Sync now" while online | Alert "Sent" listing what was sent, or saying nothing new was sent | `src/app/(tabs)/settings.tsx:257` "Alert.alert('Sent', sentSummary(r));"<br>`src/app/(tabs)/settings.tsx:60` "Nothing new was sent: the cloud already had every crank" | not run |
| Cancel | Close the share sheet after "Quick CSV (everything, one file)" | You are back on Settings. No message. | `src/lib/export.ts:290` "await Sharing.shareAsync(uri" | not run |
| Error | "Sync now" and the cloud refuses some or all of it | Alert "Not sent" with the reason. The reason also stays under Sync. | `src/app/(tabs)/settings.tsx:259` "Alert.alert('Not sent', after.cloudError);"<br>`src/app/(tabs)/settings.tsx:222` "{cloudError}" | not run |
| Error | "Quick CSV (everything, one file)" fails | Alert "Export failed" with the reason | `src/app/(tabs)/settings.tsx:125` "Alert.alert('Export failed'" | not run |
| Error | The event log cannot be read | The line about new problems is missing. No message. | `src/app/(tabs)/settings.tsx:114` ".catch(() => setProblems(null));" | not run |
| Empty | "Quick CSV (everything, one file)" with no vehicle and no monitor stored | Alert "Nothing to export", "No readings have been recorded yet." | `src/app/(tabs)/settings.tsx:123` "No readings have been recorded yet."<br>`src/lib/export.ts:92` "if (!devices.length && !vehicles.length) return null;" | not run |
| Empty | No account email: a stored account without one, or no sign-in at all. The sign-in gate normally prevents both. | "This data cannot be recovered yet" with "Save my data to an email" and "I already have an account"; or "Signed out. Sign in to restore a fleet from another device." with "Sign in" | `src/app/(tabs)/settings.tsx:177` "This data cannot be recovered yet"<br>`src/app/(tabs)/settings.tsx:185` "Save my data to an email"<br>`src/app/(tabs)/settings.tsx:190` "I already have an account"<br>`src/app/(tabs)/settings.tsx:196` "Signed out. Sign in to restore a fleet" | not run |
| Empty | No archived vehicles | The Archived section is not shown | `src/app/(tabs)/settings.tsx:305` "{archived.length ? (" | not run |
| Empty | No problems since you last looked | Under Advanced: "Nothing new since you last looked." | `src/app/(tabs)/settings.tsx:399` "Nothing new since you last looked." | not run |
| Disconnected | Phone offline | Under Sync, "Status" reads "Waiting for a connection", nothing is lost. "Sync now" gives the alert "Waiting", "No connection right now. Nothing is lost; ..." | `src/app/(tabs)/settings.tsx:219` "Waiting for a connection"<br>`src/app/(tabs)/settings.tsx:261` "No connection right now. Nothing is lost" | not run |
| Disconnected | No monitor connected (Bluetooth) | Only the Developer Mode button "Open with the connected board" is missing. Nothing else on the screen needs a monitor. | `src/app/(tabs)/settings.tsx:424` "{connected ? ("<br>`src/app/(tabs)/settings.tsx:425` "Open with the connected board" | not run |
| Disconnected | The build has no cloud settings | Account: "Cloud sync is not configured for this build." Sync: "Not configured". | `src/app/(tabs)/settings.tsx:202` "Cloud sync is not configured for this build."<br>`src/app/(tabs)/settings.tsx:271` "Not configured" | not run |
| Permission denied | A permission was refused | The full Permissions card. That row reads "Off" and has "Open Settings". | `src/lib/permissions.ts:70` "case 'denied': return 'Off';"<br>`src/ui/PermissionsCard.tsx:53` "default: return 'Open Settings';" | not run |
| Permission denied | Location is allowed only while using the app | "While using the app", a note that the route stops when the phone is locked, and the button Allow "Always" | `src/lib/permissions.ts:67` "While using the app"<br>`src/ui/PermissionsCard.tsx:63` "the route stops whenever the phone is locked."<br>`src/ui/PermissionsCard.tsx:49` "case 'while-using': return 'Allow" | not run |
| Permission denied | Location Services are off for the whole phone | "Location Services is off" and where to switch it on | `src/lib/permissions.ts:72` "'Location Services is off'"<br>`src/ui/PermissionsCard.tsx:64` "Location Services is off for the whole phone" | not run |

Flows:

**Turn on every permission**
1. Tap "Review" if the card is one row, then "Turn on everything". `src/ui/PermissionsCard.tsx:137` "Turn on everything"
2. iOS asks for each one it has not asked about: Bluetooth, location, notifications, camera. `src/lib/permissions.ts:436` "await askBluetooth();"<br>`src/lib/permissions.ts:447` "await askLocation();"<br>`src/lib/permissions.ts:464` "of ['notifications', 'camera'] as const"
3. If any was refused earlier, iOS Settings opens once. `src/lib/permissions.ts:475` "if (inSettings.length) await openSettings();"
4. A line under the button gives the result: "Everything the app can check is on now.", "Switch these on in Settings ...", or "Still not on: ...". `src/lib/permissions.ts:488` "Everything the app can check is on now."<br>`src/lib/permissions.ts:487` "Switch these on in Settings"<br>`src/lib/permissions.ts:489` "Still not on:"
5. The notifications row says the app does not send any yet. `src/ui/PermissionsCard.tsx:70` "BatteryBuddy does not send notifications yet"

Run? not run

**Sync now**
1. Tap "Sync now". `src/app/(tabs)/settings.tsx:225` "Sync now"
2. If a sync is already running: alert "Already sending", "A sync was already running; it will finish on its own." `src/app/(tabs)/settings.tsx:243` "A sync was already running"
3. Otherwise local data is sent to the cloud and cloud data is brought down. The result alert is "Sent", "Not sent" or "Waiting". `src/app/(tabs)/settings.tsx:249` "await useApp.getState().pushToCloud();"
4. "Last synced" updates only when nothing was refused. `src/state/store.ts:1971` "cloudSyncedAt: r.skipped ? get().cloudSyncedAt"

Run? not run

**Restore an archived vehicle**
1. Under "Archived (n)", tap "Restore" beside the vehicle. `src/app/(tabs)/settings.tsx:307` "title={`Archived (${archived.length})`}"<br>`src/app/(tabs)/settings.tsx:327` "await DB.unarchiveVehicle(v.id);"
2. There is no confirmation. The vehicle goes back to the list, in the local database, and is then sent to the cloud. `src/app/(tabs)/settings.tsx:327` "await DB.unarchiveVehicle(v.id);"<br>`src/app/(tabs)/settings.tsx:329` "void pushToCloud();"
3. No success or failure message is shown. The row leaves this section. `src/app/(tabs)/settings.tsx:132` "DB.listArchivedVehicles().then(setArchived)"

Run? not run

**Quick CSV**
1. Tap "Quick CSV (everything, one file)". `src/app/(tabs)/settings.tsx:291` "Quick CSV (everything, one file)"
2. A file named batterybuddy-export.csv is made and the iOS share sheet opens. `src/lib/export.ts:268` "batterybuddy-export.csv"<br>`src/lib/export.ts:290` "await Sharing.shareAsync(uri"

Run? not run

**Check which version is running**
1. Under About, read "App version" and "TestFlight build". `src/app/(tabs)/settings.tsx:354` "App version"<br>`src/app/(tabs)/settings.tsx:358` "TestFlight build"
2. Tap "Technical info" for "Update", "Update published" and "Device contract". `src/app/(tabs)/settings.tsx:366` "Technical info"<br>`src/app/(tabs)/settings.tsx:374` "Update published"<br>`src/app/(tabs)/settings.tsx:376` "Device contract"
3. "Update" reads "built in (no OTA yet)" when the app runs the code it was installed with. `src/app/(tabs)/settings.tsx:370` "built in (no OTA yet)"

Run? not run

**Unlock Developer Mode**
1. Tap the "App version" row seven times, each within 1.5 seconds of the last. `src/state/devMode.ts:12` "DEV_UNLOCK_TAPS = 7"<br>`src/state/devMode.ts:14` "DEV_TAP_WINDOW_MS = 1500"
2. Alert "Developer Mode unlocked". A Developer Mode section appears at the bottom until the app restarts. `src/app/(tabs)/settings.tsx:352` "Developer Mode unlocked"<br>`src/app/(tabs)/settings.tsx:415` "Developer Mode"
3. "Pair a board for bench calibration" opens the monitor search in Developer Mode. `src/app/(tabs)/settings.tsx:422` "Pair a board for bench calibration"

Run? not run

**Open the other pages**
1. "Account" opens `/account`. `src/app/(tabs)/settings.tsx:172` "router.push('/account')"
2. "Export data" opens `/export`. `src/app/(tabs)/settings.tsx:290` "router.push('/export')"
3. "Advanced", then "Open problems & events", opens `/problems`. A count of new problems shows even while Advanced is closed. `src/app/(tabs)/settings.tsx:402` "router.push('/problems')"<br>`src/app/(tabs)/settings.tsx:408` "since you last looked."
4. "Advanced", then "How BatteryBuddy measures", opens `/how`. `src/app/(tabs)/settings.tsx:404` "router.push('/how')"

Run? not run

Needs hardware: the Bluetooth row of the Permissions card, and so the one-row "all allowed" state: unknown in the Simulator. The camera row: unknown in the Simulator. Location and notification prompts can be shown there. "Open with the connected board" needs a board, or a simulated board from Developer Mode in the Simulator.

## A vehicle and its history

### Vehicle (the header shows the vehicle's name) - `src/app/vehicle/[id].tsx`

Reach:
1. Open the app. On "My vehicles", tap a vehicle card.

Route: `/vehicle/<vehicle id>`. It is a push.

Every entry point:
- A card on My vehicles `src/app/(tabs)/index.tsx:200` "/vehicle/${item.vehicle.id}".
- "Open vehicle" on an alert. Only when the alert is not yet acknowledged and belongs to a vehicle `src/app/(tabs)/alerts.tsx:239` "/vehicle/${a.vehicle_id}"; `src/app/(tabs)/alerts.tsx:233` "{!acked ? ("; `src/app/(tabs)/alerts.tsx:238` "{a.vehicle_id ? (".
- After "Save" or "Finish setup" in battery setup. This replaces the setup sheet `src/app/commission.tsx:432` "/vehicle/${vehicleId}".
- From the WiFi offer at the end of setup: "Set up WiFi" (the vehicle, then the WiFi screen on top) or "Not now" `src/app/commission.tsx:528` "Set up WiFi"; `src/app/commission.tsx:529` "onPress={() => void wifiLater()}".
- There is no other push, replace, Link, href or Redirect to this route in src/. No notification tap handler opens it. The app has a link scheme, so a typed link could `app.json:8` "batterybuddy".

Order on a phone: status, connection row, the two dials, warnings, "What happens next" (only with no data), "Charge and health over time", live or WiFi card, "Last start", "End of life", "Technical details", "Battery and monitor", "Manage this vehicle".

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success: status line | Open any vehicle | One headline, a detail line and "Updated N ago". First rule that applies wins: "History only", "Waiting for the first reading", "Needs attention now", a health warning, a charge warning, "Check soon", "Keep an eye on this battery", wearing, "Still learning this battery's health", "No recent readings", "Battery looks healthy" and so on. | `src/domain/batteryStatus.ts:248` "Needs attention now"<br>`src/domain/batteryStatus.ts:310` "Battery looks healthy"<br>`src/app/vehicle/[id].tsx:1186` "Updated ${fmtAgo(updatedAtS, nowS)}" | not run |
| Success: charge, monitor's own count | The monitor reports its count, how it was anchored, and its range passes | The percentage on the dial. Under "How sure is this?": a tier pill, "Range ...", the tier word, and "The monitor's own count since its 12-hour anchor" or "65-minute or restored anchor". Count read 15 min to 6 h ago: "[tier], as of N ago". Older than 6 h: "last count, N ago". | `src/domain/socCharge.ts:852` "The monitor's own count since its "<br>`src/domain/socCharge.ts:850` "last count, "<br>`src/app/vehicle/[id].tsx:1277` "Range ${cgv.range}"<br>`src/app/vehicle/[id].tsx:1275` "TIER_LABEL[cgv.tier]" | not run |
| Success: charge, this phone's count | No usable monitor count; this phone has counted since a 12-hour rest, and no newer usable rest exists | The percentage. Detail: "Counted since the last 12-hour rest." or "... reading." | `src/domain/socCharge.ts:877` "Counted since the last 12-hour " | not run |
| Success: charge, phone's count with no measured temperature | As above, while the temperature is not a measurement | "Counted, not re-measured: ..." or "Counted through N without a measured temperature"; the range carries it | `src/domain/socCharge.ts:873` "Counted, not re-measured: "<br>`src/domain/socCharge.ts:876` "without a measured temperature" | not run |
| Success: charge, parked reading | No count; newest reading under 6 h old, current 1.0 A or less, 11.0 V to under 13.0 V | "estimate, corrected for settling" or "estimate, reads high", with the hours since the engine stopped. Detail says what was taken off, or that a resting voltage reads high for hours after a drive. | `src/domain/socCharge.ts:921` "'corrected for settling' : 'reads high'"<br>`src/domain/socCharge.ts:928` "A resting voltage reads high for hours after a drive"<br>`src/domain/socEstimation.ts:914` "CHARGE_PARKED_MAX_A = 1.0" | not run |
| Success: charge, parked, engine-off time not known | As above, and the app did not see the engine stop | "engine-off time unknown (taken as 65 min)" in the label | `src/domain/socCharge.ts:920` "engine-off time unknown (taken as 65 min)" | not run |
| Success: charge, last rest | No count and no parked figure; a settled rest exists | The percentage with "last rest, N ago" on the dial. Never better than Rough, because it is one observation. | `src/domain/socCharge.ts:961` "The last time the battery was measured at rest."<br>`src/domain/qualifier.ts:186` "'single-observation': 'rough'" | not run |
| Success: charge tier Confirmed | Half-range 3 points or less, no cap, every input resolved | Pill "Confirmed", "Measured directly at its reference condition with every input calibrated." | `src/domain/qualifier.ts:294` "Measured directly at its reference condition"<br>`src/domain/qualifier.ts:478` "if (tier === 'confirmed' && (cs.length > 0" | not run |
| Success: charge tier Good | Half-range 6 points or less; or capped at Good: voltage not checked against a meter, or read under 24 h after the engine stopped | Pill "Good", "Measured directly; an uncalibrated input is included in the range.", then the cap's reason | `src/domain/qualifier.ts:295` "an uncalibrated input is included in the range"<br>`src/domain/qualifier.ts:177` "'rest-under-24h': 'good'" | not run |
| Success: charge tier Estimated | Half-range 15 points or less; or capped at Estimated: read under 12 h after the engine stopped, current channel not zeroed | Pill "Estimated", "Calculated by a model or away from its reference condition ...", then the reason | `src/domain/qualifier.ts:296` "Calculated by a model or away from its reference"<br>`src/domain/qualifier.ts:183` "'rest-under-12h': 'estimated'" | not run |
| Success: charge tier Rough | Half-range 30 points or less; or capped at Rough: one observation, the monitor's 65-minute reading, time the phone did not watch | Pill "Rough", "An indication only; the true value may lie outside the range on this battery.", then the reason. The number is on a 5 % grid. | `src/domain/qualifier.ts:297` "An indication only; the true value may lie outside"<br>`src/domain/qualifier.ts:187` "'board-65-prediction': 'rough'"<br>`src/domain/qualifier.ts:193` "'unwatched-time': 'rough'" | not run |
| Success: charge Withheld for width, number shown | Parked reading or last rest with a half-range over 30 points, and nothing better | The number with its range beside it on the dial. Pill "Withheld", "Shown only with its range: ...", and "To improve: ...". | `src/domain/qualifier.ts:309` "Shown only with its range: "<br>`src/domain/socCharge.ts:1011` "if (withheldVoltage?.q.wideRangeFigure)"<br>`src/app/vehicle/[id].tsx:1292` "To improve: " | not run |
| Success: charge Withheld, temperature not measured | The only rest or reading has no measured temperature | A dash, "No number yet". Details: "not computed (temperature not measured)", "No number: the temperature was not measured.", "To improve: Fix or replace the temperature sensor." or, when the cause is a marked window, "Wait for readings outside the marked data-quality window". | `src/domain/socCharge.ts:1016` "label: D6_LABEL, detail: D6_DETAIL"<br>`src/domain/qualifier.ts:262` "Fix or replace the temperature sensor."<br>`src/domain/vehicleView.ts:196` "Wait for readings outside the marked data-quality window" | not run |
| Success: charge Withheld, last rest inside a fault window | The only rest lies in a marked data-quality window | A dash, "No number yet". Details: "last rest withheld, N ago" and that no charge is computed from it. | `src/domain/socCharge.ts:1022` "last rest withheld, "<br>`src/domain/socCharge.ts:1024` "a data-quality window excludes that reading" | not run |
| Success: charge Withheld, count not checked or too uncertain | The phone's count rests on time it did not watch, or is too wide | A dash, "No number yet". Details: "not computed (...)" and "The count is too uncertain to show a number; a 12-hour rest re-anchors it." | `src/domain/socCharge.ts:1033` "The count is too uncertain to show a number"<br>`src/domain/socCharge.ts:1032` "The count rests on time the phone did not watch" | not run |
| Success: charge, battery just replaced | "Replaced the battery" was saved and the new battery has no rest yet | A dash, "No number yet". Details: "no rest reading since this battery was installed". This looks like a bug (read, not reproduced). for the Resting voltage row. | `src/domain/socCharge.ts:1041` "no rest reading since this battery was installed"<br>`src/domain/socCharge.ts:1042` "belong to the old battery" | not run |
| Success: charge, nothing measured | No usable reading at all | A dash, "No reading yet". Details: "not measured", "Needs the battery parked and quiet to measure". | `src/domain/socCharge.ts:1047` "Needs the battery parked and quiet to measure" | not run |
| Success: charge, chemistry not known | The battery's chemistry is not one the app knows | A dash, "No reading yet". Details: "No number: the battery chemistry is not one the app knows." | `src/domain/socCharge.ts:1048` "the battery chemistry is not one the app knows" | not run |
| Success: charge, no battery connected | Newest reading under 3.0 V, under 6 h old | A dash, "No battery connected". Status "The monitor can't see a battery". | `src/domain/socCharge.ts:838` "label: 'no battery connected'"<br>`src/domain/socEstimation.ts:918` "NO_BATTERY_BELOW_V = 3.0" | not run |
| Success: charge, older rest quoted | The newest rest gives no number, an older one does | The older rest's figure and age. Details: "A newer rest, N ago, gives no number: ..." and "To improve: ..." | `src/app/vehicle/[id].tsx:1281` "gauge-charge-newer-rest"<br>`src/domain/socCharge.ts:1003` "gives no number" | not run |
| Success: health with a verdict | 3 or more measurable starts inside a 45-day window | The percentage and words from the whole range: "Healthy", "May be wearing - keep an eye on it", "Wearing - keep an eye on it", "May need replacing - have it tested", "Uncertain - have it tested", "Worn - plan to replace it". The range is not printed. | `src/ui/statusWords.ts:46` "May be wearing - keep an eye on it"<br>`src/ui/statusWords.ts:50` "Worn - plan to replace it"<br>`src/domain/sohEstimation.ts:1086` "HEADLINE_WINDOW_DAYS = 45" | not run |
| Success: health, how it was worked out | Open "How sure is this?" under a health figure that has a tier | The tier pill, the exact label, a line "Resistance N mOhm at 25 C = N x new ... so health N%", the cranking range with the rating, and why that range is wide | `src/app/vehicle/[id].tsx:1315` "gauge-health-derivation"<br>`src/domain/vehicleView.ts:394` "Resistance ${(soh.resistance * 1000)"<br>`src/domain/vehicleView.ts:404` "Wide because resistance becomes CCA through a rule"<br>`src/app/vehicle/[id].tsx:1308` "TIER_LABEL[shownHv.tier]" | not run |
| Success: health tier Estimated or lower by cap | Measured against a rated battery (rule of thumb), against its own first starts, or with a loaded start | Never better than "Estimated". The reason line names the cap, for example "measured against a rule-of-thumb new-battery resistance". | `src/domain/qualifier.ts:181` "'rated-basis': 'estimated'"<br>`src/domain/qualifier.ts:258` "measured against a rule-of-thumb new-battery resistance"<br>`src/domain/qualifier.ts:202` "'learned-basis': 'estimated'" | not run |
| Success: health, provisional | 1 or 2 starts after 8 h of rest, or starts that fail only a soft check | The percentage with "Early estimate" under it, and "Early estimate - too soon to call" when it is at or above the watch line. Details: "Provisional" and the reason. Rough at best. | `src/app/vehicle/[id].tsx:1199` "'Early estimate'"<br>`src/ui/statusWords.ts:35` "Early estimate - too soon to call"<br>`src/app/vehicle/[id].tsx:1312` "Provisional"<br>`src/domain/qualifier.ts:195` "'few-starts': 'rough'" | not run |
| Success: health Withheld for width, number shown | Enough starts, but the range is wider than the Rough bar | The percentage, and words as for an early estimate. Pill "Withheld" and "An estimate: what a new battery reads has not been measured. Treat it as Rough or worse." | `src/domain/qualifier.ts:312` "An estimate: what a new battery reads has not been measured"<br>`src/app/vehicle/[id].tsx:1327` "{shownHv.tierSentence}" | not run |
| Success: health Withheld, no number | A figure was computed and withheld for a cap, for example no battery rating | A dash and "No number yet". Details: "No number: [reason]." | `src/app/vehicle/[id].tsx:1200` "hq && hv.value01 == null ? 'No number yet'"<br>`src/domain/qualifier.ts:298` "withheld: 'No number: "<br>`src/domain/qualifier.ts:191` "'no-rating': 'withheld'" | not run |
| Success: no health, starts all refused | Starts exist, none passed | A dash, "No health reading yet" and "N engine starts so far; none could be measured yet". Details give the reasons, for example "2 starts, neither graded yet: battery under 70 % charge." | `src/app/vehicle/[id].tsx:1201` "'No health reading yet' : 'Needs a few engine starts'"<br>`src/app/vehicle/[id].tsx:1204` "so far; none could be measured yet"<br>`src/domain/vehicleView.ts:588` "'neither graded yet'"<br>`src/app/vehicle/[id].tsx:1336` "gauge-health-why-detail" | not run |
| Success: no health, no starts | No start recorded | A dash and "Needs a few engine starts" | `src/app/vehicle/[id].tsx:1201` "'Needs a few engine starts'" | not run |
| Success: new battery below its rating | A recent replacement graded on its typed rating | "Weaker than rated - check its label" (or "May be", or "far"). Status "New battery reads weaker than its rating". | `src/ui/statusWords.ts:77` "- check its label"<br>`src/domain/batteryStatus.ts:282` "New battery reads weaker than its rating" | not run |
| Success: why this status | Open "How sure is this?", then "Why this status" | The inputs that decided the status: health date, charge, open alerts, when alerts were last checked, updated time. Also "Resistance-jump check" with "Checked" or "Not evaluated". | `src/app/vehicle/[id].tsx:1356` "Why this status"<br>`src/domain/batteryStatus.ts:336` "No open alerts"<br>`src/app/vehicle/[id].tsx:1372` "'Checked' : 'Not evaluated'" | not run |
| Success: sharp resistance rise | The monitor reports a jump of more than 20 % over this battery's baseline | One line under the status, "Sharp internal-resistance rise"; tap it for the explanation | `src/ui/vehicle/WarningNotices.tsx:25` "Sharp internal-resistance rise" | not run |
| Success: temperature sensor stuck | The monitor reports it, or the log shows one value for hours | A red notice "Temperature sensor stuck". It says starts taken while stuck are left out of the health figure, and how to power-cycle the monitor. | `src/ui/vehicle/WarningNotices.tsx:49` "Temperature sensor stuck"<br>`src/ui/vehicle/WarningNotices.tsx:53` "are left out of the health figure" | not run |
| Success: resting voltage that counts | "Technical details", then "Resting voltage"; the reading was taken 65 min or more after the engine stopped and its temperature was measured | "Latest" in volts, "Implies" a percentage with range, tier and reason, "Rested" in hours, and a headline: "The board's 65-minute reading (Rough at best)", "The 10-minute average (Rough at best)", "The newest reading off the rested battery", or "Rested 12 h or more" | `src/app/vehicle/[id].tsx:1606` "value={b.volts.toFixed(3)}"<br>`src/app/vehicle/[id].tsx:1602` "TIER_LABEL[rc.pct.tier]"<br>`src/domain/vehicleView.ts:1100` "The 10-minute average (Rough at best)"<br>`src/domain/vehicleView.ts:1102` "'Rested 12 h or more'" | not run |
| Success: resting voltage, percentage withheld while settling | The reading is under 65 min after the engine stopped | The volts, with "Implies" a dash and "not yet - it reads high until it settles" | `src/app/vehicle/[id].tsx:1596` "not yet - it reads high until it settles"<br>`src/domain/vehicleView.ts:1088` "still settling: a battery reads high for hours" | not run |
| Success: resting voltage, percentage withheld for another reason | Chemistry not known; rest in a fault window; temperature not measured; range too wide | The volts, with "Implies" a dash and "chemistry unknown", "withheld - ...", "temperature not measured" or "withheld - [reason]" | `src/app/vehicle/[id].tsx:1597` "'chemistry unknown'"<br>`src/app/vehicle/[id].tsx:1599` "withheld - ${ocvExcluded}"<br>`src/app/vehicle/[id].tsx:1600` "'temperature not measured'"<br>`src/app/vehicle/[id].tsx:1601` "withheld - ${rc.pct.reason}" | not run |
| Success: newer rest still settling | A newer rest has begun but has not settled | The last reading that counts stays, with a line about the newer one: "a battery reads high for a few hours after a drive ..." | `src/app/vehicle/[id].tsx:1626` "a battery reads high for a few hours after a drive" | not run |
| Success: live card | The monitor is connected to this phone | "Right now - live from the monitor", a state pill (Starting, Running, Parked, Idle), Voltage, Current, Monitor temp | `src/app/vehicle/[id].tsx:2335` "Right now"<br>`src/app/vehicle/[id].tsx:2338` "'Starting' : running" | not run |
| Success: live current, parked | Connected, engine off, under 0.5 A | Current is a dash with "not shown while parked", and a line saying the sensor's zero offset is as large as a parked car's draw | `src/app/vehicle/[id].tsx:2348` "'not shown while parked'"<br>`src/domain/vehicleView.ts:1319` "Not shown while parked: the current sensor" | not run |
| Success: live current, with its uncertainty | Connected, engine on or 0.5 A or more, current channel not zeroed | The figure, "instant reading, N plus or minus N ... (not a verdict)", and "Current readings can be off by up to ..." | `src/domain/vehicleView.ts:1297` "instant reading, "<br>`src/app/vehicle/[id].tsx:2364` "Current readings can be off by up to" | not run |
| Success: live temperature withheld | Connected, the temperature is stuck or marked | Monitor temp is a dash with "not a measurement right now" | `src/app/vehicle/[id].tsx:2356` "'not a measurement right now'" | not run |
| Success: last start | At least one start stored | Closed row: the verdict (Normal, Weak, No start, Partly recorded, Not a start), the time, and "dipped to N V". Open it for "Dipped to", "Peak draw", "Resistance", each with its tier or why it is withheld. | `src/app/vehicle/[id].tsx:1255` "dipped to "<br>`src/app/vehicle/[id].tsx:2433` "value={shown.rOhm != null"<br>`src/ui/startVerdict.ts:29` "if (noStart) return { word: 'No start'" | not run |
| Success: last start, resistance withheld | The start is partly recorded, clipped, in an excluded window, its rest is uncertain, or the engine did not catch | Resistance is a dash with the reason, for example "rest uncertain" or "current clipped" | `src/domain/crankRRefusal.ts:48` "return 'current clipped';"<br>`src/domain/crankRRefusal.ts:51` "return 'rest uncertain';"<br>`src/app/vehicle/[id].tsx:2435` "shown.rWhy ?? undefined" | not run |
| Success: end of life | There is a health figure on a basis that has a replace line | Row "End of life" with "N % below the replace line", "At the replace line" or "Past the replace line", always marked "Preliminary". Never a date. | `src/app/vehicle/[id].tsx:1474` "Preliminary"<br>`src/domain/eolPreliminary.ts:128` "Past the replace line"<br>`src/domain/eolPreliminary.ts:130` "% below the replace line" | not run |
| Success: end of life withheld | Health is measured against the battery's own first starts | Row says "Not enough history yet"; open it for why | `src/app/vehicle/[id].tsx:1495` "Not enough history yet" | not run |
| Success: projected life | "Technical details", then "Health evidence" | "Between N and N months (central N)" with a tier pill, or "No service-life projection yet" with why, or "May already be at the replacement threshold - no date can be given yet" | `src/domain/vehicleView.ts:683` "months (central ${Math.round(w.monthsMid)})"<br>`src/domain/vehicleView.ts:688` "No service-life projection yet"<br>`src/domain/vehicleView.ts:669` "May already be at the replacement threshold" | not run |
| Success: health figure is old | No new measurable start for more than 14 days | "No measurement-grade start since [date]: N refused, mostly [reason]." under Health evidence; the closed Technical details row says "Health evidence: N items to review" | `src/domain/vehicleView.ts:626` "No measurement-grade start since "<br>`src/app/vehicle/[id].tsx:1264` "Health evidence: ${evidenceItems} item" | not run |
| Success: methods panels | "Technical details", then "How this is calculated" | Side by side tables: "State of charge", "State of health", "Temperature normalisation" (only with a measured start), "Open-circuit voltage" (only with 20 or more logged points), "End of life". A method with no value prints a dash and "No number: ..." with its reason. | `src/app/vehicle/[id].tsx:1815` "Every method, side by side"<br>`src/app/vehicle/[id].tsx:1930` "Temperature normalisation"<br>`src/app/vehicle/[id].tsx:1963` "restCurve.length >= 20 ? ("<br>`src/ui/MethodComparison.tsx:336` "No number: " | not run |
| Success: methods, open-circuit voltage withheld | The rest lies in a fault window | "Open-circuit voltage", a dash, "Withheld: this rest is ..., so no open-circuit voltage is estimated from it." | `src/app/vehicle/[id].tsx:1960` "Withheld: this rest is " | not run |
| Success: methods, one start only | Fewer than 3 usable starts, or the newest start is refused | The State of health panel says how many usable starts are needed, or why this start is not a health measurement | `src/app/vehicle/[id].tsx:1918` "From the latest crank alone"<br>`src/app/vehicle/[id].tsx:1916` "measurementRefusalHint(comparisonRefusal)" | not run |
| Success: charge and health over time | Two or more points on a line | Two charts with a legend that separates "Resting reading, measured directly" from "Resting reading, estimated" | `src/ui/vehicle/HistoryCard.tsx:195` "Charge and health over time"<br>`src/ui/vehicle/HistoryCard.tsx:169` "Resting reading, measured directly"<br>`src/ui/vehicle/HistoryCard.tsx:170` "Resting reading, estimated" | not run |
| Success: joined history from an earlier monitor | The vehicle had another monitor before this one | The charts and "See all" include the earlier monitor's starts. There is no merge control on this screen. | `src/app/vehicle/[id].tsx:1425` "summary?.earlierBoards?.length"<br>`src/app/vehicle/[id].tsx:1430` "'See all'" | not run |
| Success: monitor moved on | The monitor is now on another vehicle | A card "History only" at the top, then "This monitor is on [name] now. Everything it recorded here is kept and shown ..." | `src/app/vehicle/[id].tsx:2075` "History only"<br>`src/domain/vehicleView.ts:81` "Everything it recorded here is kept and shown" | not run |
| Success: battery and monitor | Scroll to "Battery and monitor" | Type, rated cold cranking amps, capacity, brand, group size, installed, age, monitor firmware. "Update" and "vN is available" when there is newer firmware. | `src/ui/vehicle/BatteryAndMonitor.tsx:88` "Battery and monitor"<br>`src/ui/vehicle/BatteryAndMonitor.tsx:107` "Rated cold cranking amps"<br>`src/ui/vehicle/BatteryAndMonitor.tsx:83` "v{updateVersion} is available" | not run |
| Confirm: disconnect | "Disconnect from monitor" while live | Title "Disconnect from the monitor?", buttons "Cancel" and "Disconnect" | `src/ui/vehicle/BatteryAndMonitor.tsx:24` "Disconnect from the monitor?"<br>`src/ui/vehicle/BatteryAndMonitor.tsx:67` "{ text: 'Disconnect', style: 'destructive'" | not run |
| Confirm: replace the monitor | "Manage this vehicle", "Replaced the monitor" | Title "Replaced the monitor?", buttons "Cancel" and "Find a monitor". It says what is kept and that the health reading starts over. | `src/app/vehicle/[id].tsx:1091` "'Replaced the monitor?'"<br>`src/app/vehicle/[id].tsx:1099` "text: 'Find a monitor'" | not run |
| Confirm: archive | "Manage this vehicle", "Archive this vehicle" | Title "Archive [name]?", buttons "Cancel" and "Archive". It lists what is kept and says nothing is deleted. | `src/app/vehicle/[id].tsx:1118` "Archive ${vehicle.name}?"<br>`src/app/vehicle/[id].tsx:1126` "text: 'Archive'" | not run |
| Loading | Open a vehicle before its history is read | "Loading history..." in the chart card. During a download, a progress line and bar under the connection row. | `src/ui/vehicle/HistoryCard.tsx:41` "Loading history"<br>`src/app/vehicle/[id].tsx:2094` "{syncProgress.label}" | not run |
| Permission denied: Bluetooth | Bluetooth permission is off for the app | Chip "Bluetooth not allowed", "BatteryBuddy needs Bluetooth to read the monitor.", button "Open Settings" | `src/ui/vehicle/connectionWords.ts:84` "Bluetooth not allowed"<br>`src/app/vehicle/[id].tsx:1240` "void openAppSettings();" | not run |
| Cancel: disconnect, replace monitor, archive | Tap "Cancel" in the dialog | The dialog closes. Nothing is written. | `src/ui/vehicle/BatteryAndMonitor.tsx:66` "{ text: 'Cancel', style: 'cancel' }"<br>`src/app/vehicle/[id].tsx:1097` "{ text: 'Cancel', style: 'cancel' }"<br>`src/app/vehicle/[id].tsx:1124` "{ text: 'Cancel', style: 'cancel' }" | not run |
| Cancel: stop looking | Tap "Stop" while the chip says "Looking for the monitor" | The automatic attempts stop. This is not a disconnect; "Connect" is offered again. | `src/app/vehicle/[id].tsx:1239` "stopReconnecting();"<br>`src/ui/vehicle/connectionWords.ts:73` "actionLabel: 'Stop'" | not run |
| Cancel: battery or vehicle edit | Change a field in the setup sheet, then tap "Cancel" | "Discard setup?" with "Keep editing" and "Discard". With no change it just closes. | `src/app/commission.tsx:475` "'Discard setup?'"<br>`src/app/commission.tsx:473` "if (!guarded) { router.back(); return; }" | not run |
| Error: could not connect | Tap "Connect" with the monitor out of range | Chip "Couldn't connect", "The monitor may be out of range, or connected to another phone or iPad.", button "Try again". Only after this row's own attempt failed. | `src/ui/vehicle/connectionWords.ts:96` "Couldn't connect"<br>`src/ui/vehicle/connectionWords.ts:97` "The monitor may be out of range"<br>`src/ui/vehicle/connectionWords.ts:34` "return ADAPTER_ERRORS.has(err)" | not run |
| Error: download failed | "Download from monitor" fails | Dialog "Sync failed" with the reason | `src/app/vehicle/[id].tsx:1160` "'Sync failed'" | not run |
| Error: last sync failed | An automatic sync failed | "Last sync failed N ago - data shown is from the last good sync, N ago." under the connection row, with the reason when this is the active monitor | `src/domain/syncHealth.ts:110` "Last sync failed "<br>`src/domain/syncHealth.ts:112` "data shown is from the last good sync"<br>`src/app/vehicle/[id].tsx:2104` "{staleSync}" | not run |
| Error: history could not be read | The local read fails | "Couldn't load this vehicle's history." or, with charts already drawn, "Couldn't refresh this vehicle's history.", and "Try again" | `src/ui/vehicle/HistoryCard.tsx:42` "Couldn't load this vehicle's history."<br>`src/ui/vehicle/HistoryCard.tsx:43` "Couldn't refresh this vehicle's history."<br>`src/ui/vehicle/HistoryCard.tsx:199` "Try again" | not run |
| Error: earlier monitor or battery not read | Only that part of the read fails | "The earlier monitor's history could not be read, so these charts show this monitor only." or a note that earlier batteries could not be read | `src/ui/vehicle/HistoryCard.tsx:202` "The earlier monitor's history could not be read"<br>`src/app/vehicle/[id].tsx:756` "earlier batteries could not be read" | not run |
| Error: recent hours missing from the voltage chart | The raw log cannot be read | "The last N days are not shown ..." under "Terminal voltage, hourly average" | `src/app/vehicle/[id].tsx:1796` "days are not shown"<br>`src/app/vehicle/[id].tsx:1770` "Terminal voltage, hourly average" | not run |
| Error: archive failed | The archive write fails | Dialog "Could not archive" with the reason | `src/app/vehicle/[id].tsx:1132` "'Could not archive'" | not run |
| Error: pull to refresh fails | Pull down while the local read fails | No message from this handler. This looks like a bug (read, not reproduced). | `src/app/vehicle/[id].tsx:158` "const onPull = async" | not run |
| Empty: vehicle not found | Open a route whose vehicle is archived or unknown | "This vehicle isn't on this device. It may have been archived." and a button "Back to My vehicles" | `src/app/vehicle/[id].tsx:767` "It may have been archived."<br>`src/app/vehicle/[id].tsx:768` "Back to My vehicles" | not run |
| Empty: no data yet | New vehicle, nothing recorded | Status "Waiting for the first reading" and a card "What happens next" with three steps: connect, first charge reading after about an hour parked, health after a few starts | `src/ui/vehicle/GettingStarted.tsx:31` "What happens next"<br>`src/ui/vehicle/GettingStarted.tsx:35` "First charge reading: after the car has been parked"<br>`src/domain/batteryStatus.ts:245` "Waiting for the first reading" | not run |
| Empty: no starts | No start stored | "No starts recorded yet" on the row; open it for "No engine starts recorded yet." If the connected monitor holds starts, "The monitor reports N recorded but none have been downloaded" and a button "Download from monitor". | `src/app/vehicle/[id].tsx:1253` "'No starts recorded yet'"<br>`src/app/vehicle/[id].tsx:1448` "recorded but none have been downloaded" | not run |
| Empty: no resting readings | No rest stored | "No resting readings yet. The monitor measures one on its own once the car has been parked for an hour" | `src/app/vehicle/[id].tsx:1640` "No resting readings yet." | not run |
| Empty: chart | Fewer than two points | "Not enough readings for a chart yet. It needs two or more.", "Only an early estimate so far, not firm enough to plot." or "No health history yet." | `src/ui/vehicle/HistoryCard.tsx:44` "Not enough readings for a chart yet."<br>`src/ui/vehicle/HistoryCard.tsx:45` "Only an early estimate so far, not firm enough to plot."<br>`src/ui/vehicle/HistoryCard.tsx:48` "No health history yet." | not run |
| Empty: no battery details, or no monitor | The vehicle has no battery row, or no monitor | "No battery configured for this vehicle."; "No monitor on this vehicle." under For testers; connection chip "No monitor yet" with "Add a monitor" | `src/ui/vehicle/BatteryAndMonitor.tsx:120` "No battery configured for this vehicle."<br>`src/app/vehicle/[id].tsx:2007` "No monitor on this vehicle."<br>`src/ui/vehicle/connectionWords.ts:77` "No monitor yet" | not run |
| Disconnected: no Bluetooth link | Not in range, or never connected this session | Chip "Not connected" with "Connect". The live card, "Download from monitor", "Disconnect from monitor" and "Live diagnostics" are not shown. Stored figures stay. | `src/ui/vehicle/connectionWords.ts:100` "Not connected"<br>`src/app/vehicle/[id].tsx:1519` "{isLive ? ("<br>`src/app/vehicle/[id].tsx:2009` "Live diagnostics" | not run |
| Disconnected: looking for the monitor | The link dropped, or the app is trying by itself | Chip "Looking for the monitor..." with "Stop" and "It may be out of range, or connected to another phone or iPad." A reported fault restart is named under it. | `src/ui/vehicle/connectionWords.ts:73` "Looking for the monitor"<br>`src/ui/vehicle/connectionWords.ts:74` "It may be out of range, or connected to another phone"<br>`src/ui/vehicle/ConnectionRow.tsx:65` "words.kind === 'reconnecting'" | not run |
| Disconnected: Bluetooth off | Turn Bluetooth off, then connect | Chip "Bluetooth is off", "Turn on Bluetooth in Control Center to connect.", no button | `src/ui/vehicle/connectionWords.ts:80` "Turn on Bluetooth in Control Center to connect." | not run |
| Disconnected: no Bluetooth on this device | iOS Simulator | Chip "No Bluetooth", "This device can't use Bluetooth, so it can't read the monitor." | `src/ui/vehicle/connectionWords.ts:90` "No Bluetooth"<br>`src/ui/vehicle/connectionWords.ts:91` "This device can't use Bluetooth" | not run |
| Disconnected: WiFi snapshot instead | No Bluetooth link; the monitor has posted a snapshot to the cloud | Card "Via WiFi - N ago", "The monitor's last snapshot over WiFi, not a live reading", pill "Via WiFi" or "Old". If a newer one cannot be fetched: "Could not check for a newer snapshot just now". | `src/app/vehicle/[id].tsx:2242` "last snapshot over WiFi, not a live reading"<br>`src/app/vehicle/[id].tsx:2244` "view.stale ? 'Old' : 'Via WiFi'"<br>`src/app/vehicle/[id].tsx:2268` "Could not check for a newer snapshot just now" | not run |
| Disconnected: phone offline | Airplane mode | Edits, archive and battery changes are saved on the phone; the cloud copy waits with no message on this screen | `src/state/store.ts:1932` "cloudPending: true" | not run |

Flows:

Connect, stop, try again
1. Tap "Connect" in the connection row. If the vehicle has a stored monitor the app connects to it straight away; otherwise the "Add a monitor" sheet opens `src/app/vehicle/[id].tsx:1225` "if (device?.peripheral_id) {"; `src/app/vehicle/[id].tsx:1234` "pathname: '/connect', params: { vehicleId: vehicle.id }".
2. The chip says "Connecting...". On success it says "Live" and "Live from the monitor" (or its label) `src/ui/vehicle/connectionWords.ts:70` "chip: 'Connecting"; `src/ui/vehicle/connectionWords.ts:68` "Live from the monitor".
3. On failure: "Couldn't connect" and "Try again" `src/ui/vehicle/connectionWords.ts:96` "actionLabel: 'Try again'".
4. While the app is retrying by itself, "Stop" calls it off. There is no dialog `src/ui/vehicle/ConnectionRow.tsx:61` "'Stop looking for the monitor'".
Run? not run

Disconnect
1. In "Battery and monitor", tap "Disconnect from monitor" (only while live) `src/ui/vehicle/BatteryAndMonitor.tsx:128` "Disconnect from monitor".
2. Dialog: title "Disconnect from the monitor?", body "Live readings stop, and this device won't reconnect by itself until you tap Connect.", buttons "Cancel" and "Disconnect" `src/ui/vehicle/BatteryAndMonitor.tsx:25` "Live readings stop, and this device".
3. Cancel closes it. "Disconnect" drops the link and turns off automatic reconnection until "Connect" is tapped `src/app/vehicle/[id].tsx:1516` "void disconnectByUser();"; `src/state/store.ts:1097` "if (st.userDisconnected) return;".
4. No failure message in the code.
Run? not run

Download from the monitor
1. While live, tap "Download from monitor" `src/ui/vehicle/LiveActions.tsx:17` "Download from monitor".
2. A progress line and bar show. There is no Cancel button for it.
3. Success dialog: "Sync complete" with the number of new starts, readings and start graphs; "N traces could not be downloaded; will retry." when some failed `src/app/vehicle/[id].tsx:1152` "'Sync complete'"; `src/app/vehicle/[id].tsx:1156` "could not be downloaded; will retry.".
4. Failure dialog: "Sync failed" with the reason `src/app/vehicle/[id].tsx:1160` "'Sync failed'".
5. Written: starts, readings and graphs to the local database. The monitor is only read.
Run? not run

Replace the battery
1. Open "Manage this vehicle", tap "Replaced the battery". The setup sheet opens for a new battery `src/app/vehicle/[id].tsx:2033` "Replaced the battery"; `src/app/vehicle/[id].tsx:2035` "replace: '1'".
2. Heading "New battery". Two steps, with "Back" and "Next". Use "Scan the battery label", pick a group size, or tap "Enter details myself" `src/app/commission.tsx:574` "'New battery' : 'Which battery?'"; `src/app/commission.tsx:575` "Scan the battery label"; `src/app/commission.tsx:651` "Enter details myself"; `src/app/commission.tsx:547` "commission-next".
3. On "Battery details", check the rating and "When was it installed?". If the rating equals the old battery's, a note says "Same rating as the battery you're replacing - check the new label" `src/app/commission.tsx:702` "When was it installed?"; `src/domain/configWriteBack.ts:126` "Same rating as the battery you're replacing".
4. Tap "Finish setup" `src/app/commission.tsx:549` "'Save' : 'Finish setup'".
5. If the monitor is connected, the app first downloads the old battery's last starts. If that fails: "Could not download the old battery's latest starts", and the swap still goes ahead `src/app/commission.tsx:363` "await useApp.getState().sync();"; `src/app/commission.tsx:366` "Could not download the old battery's latest starts".
6. Written locally: the old battery is marked removed, its health alerts are resolved, a new battery is created `src/db/index.ts:919` "UPDATE batteries SET removed_at"; `src/app/commission.tsx:375` "await DB.replaceBattery(vehicleId, payload);".
7. Written to the monitor, if connected: chemistry, ratings and install date. If that fails: "Saved locally" and the reason `src/app/commission.tsx:403` "await transport.writeConfig(next);"; `src/app/commission.tsx:405` "'Saved locally'".
8. The vehicle screen opens again. Charge says there is no rest reading since this battery was installed.
9. Cancel: with changes, "Discard setup?" with "Keep editing" and "Discard"; nothing is written `src/app/commission.tsx:476` "text: 'Keep editing'"; `src/app/commission.tsx:477` "text: 'Discard'".
10. Failure to save: "Could not save" with the reason `src/app/commission.tsx:434` "'Could not save'".
Run? not run

Edit the battery (or enter it the first time)
1. In "Battery and monitor", tap "Edit". The same setup sheet opens with the current values `src/ui/vehicle/BatteryAndMonitor.tsx:90` "Edit the battery"; `src/app/vehicle/[id].tsx:1513` "pathname: '/commission', params: { vehicleId: vehicle.id }".
2. Same two steps. The last button is "Save". It updates the current battery in place, or creates the first one, and takes in starts recorded before it `src/app/commission.tsx:377` "await DB.updateBattery(existing.battery.id, payload);"; `src/app/commission.tsx:387` "await DB.adoptOrphanCranks(deviceId, bid, null);".
3. The monitor write, Cancel and failure behave as in "Replace the battery".
Run? not run

Rename the vehicle
1. Open "Manage this vehicle", tap "Edit vehicle details". A sheet "Edit vehicle" opens with Name, Make, Model and Year `src/app/vehicle/[id].tsx:2028` "Edit vehicle details"; `src/app/commission.tsx:482` "'Edit vehicle'".
2. Change the name and tap "Save" `src/app/commission.tsx:545` "commission-save".
3. Written: the vehicle row on the phone, then a cloud push. Nothing is written to the monitor. An empty name becomes "My vehicle" `src/app/commission.tsx:447` "await DB.updateVehicle(existing.vehicle.id, {"; `src/app/commission.tsx:448` "'My vehicle', make: make.trim()"; `src/app/commission.tsx:451` "pushToCloud".
4. Cancel: as above. Failure: "Could not save" `src/app/commission.tsx:454` "'Could not save'".
Run? not run

Replace the monitor
1. Open "Manage this vehicle", tap "Replaced the monitor" `src/app/vehicle/[id].tsx:2038` "Replaced the monitor".
2. Dialog "Replaced the monitor?": "Pair a different board to [name].", what is kept, and "Reset: the health reading starts over". Buttons "Cancel" and "Find a monitor" `src/app/vehicle/[id].tsx:1092` "Pair a different board to "; `src/app/vehicle/[id].tsx:1094` "Reset: the health reading starts over".
3. "Find a monitor" opens the "Add a monitor" sheet, which scans. Tap a monitor `src/app/vehicle/[id].tsx:1101` "pathname: '/connect'"; `src/app/connect.tsx:269` "Scanning".
4. After the new monitor has connected, the old one is retired for this vehicle. Picking the same monitor again retires nothing `src/app/connect.tsx:161` "await DB.retireDevice(replacing);"; `src/app/connect.tsx:160` "shouldRetireReplaced(replacing, connectedId)".
5. If the new monitor can use WiFi: "Report over WiFi too?" with "Not now" and "Set up WiFi" `src/app/connect.tsx:179` "'Report over WiFi too?'"; `src/app/connect.tsx:190` "text: 'Set up WiFi'".
6. Closing the sheet before a monitor connects changes nothing. Failure: "Couldn't connect" on that sheet `src/app/connect.tsx:255` "Couldn't connect".
Run? not run

Archive (the app's "remove")
1. Open "Manage this vehicle", tap "Archive this vehicle" `src/app/vehicle/[id].tsx:2057` "Archive this vehicle".
2. Dialog "Archive [name]?": "It leaves your fleet list.", the counts that are kept, "nothing is deleted." Buttons "Cancel" and "Archive" `src/app/vehicle/[id].tsx:1120` "It leaves your fleet list."; `src/app/vehicle/[id].tsx:1121` "nothing is deleted.".
3. "Archive": the link is dropped if this vehicle's monitor is connected, the vehicle is marked archived on the phone, and a cloud push follows. The app goes back `src/state/store.ts:970` "await get().disconnect();"; `src/db/index.ts:282` "UPDATE vehicles SET archived_at"; `src/state/store.ts:992` "pushToCloud".
4. Failure: "Could not archive" with the reason.
5. To undo: Settings, "Archived (N)", "Restore" `src/app/(tabs)/settings.tsx:307` "Archived (${archived.length})"; `src/app/(tabs)/settings.tsx:327` "await DB.unarchiveVehicle(v.id);".
6. There is no permanent delete on this screen.
Run? not run

Merge vehicles
1. none in the code. This screen has no merge button; a search of src/app and src/ui for "merge" finds comments only. History from an earlier monitor is joined automatically and only shows as extra starts and points `src/app/vehicle/[id].tsx:1740` "The earlier monitor's history could not be read".
Run? not run

Recover missing starts
1. Open "Technical details", scroll to "For testers", tap "Recover missing starts from the monitor" `src/app/vehicle/[id].tsx:1988` "For testers"; `src/ui/RecoverStarts.tsx:44` "Recover missing starts from the monitor".
2. The button is disabled with a reason when it cannot run: no monitor paired, not connected, or "A sync is running." `src/domain/recoverStarts.ts:10` "No monitor is paired with this car."; `src/domain/recoverStarts.ts:14` "A sync is running.".
3. Result text under the button: starts added, or "Nothing missing." Nothing already stored is changed `src/domain/recoverStarts.ts:23` "Nothing missing."; `src/ui/RecoverStarts.tsx:47` "Nothing already stored is changed.".
4. Failure: the reason in the same place. No Cancel `src/state/store.ts:1293` "Could not read the monitor's starts: ".
Run? not run

WiFi offer
1. Shown while live, when the monitor can use WiFi, is not set up and the offer was not dismissed: "WiFi reporting is available for this monitor" `src/app/vehicle/[id].tsx:1391` "WiFi reporting is available for this monitor".
2. "Set up" opens the WiFi screen. "Not now" hides the card and remembers that on this phone `src/app/vehicle/[id].tsx:1396` "pathname: '/wifi'"; `src/app/vehicle/[id].tsx:1399` "dismissWifiPrompt(deviceId)".
Run? not run

Needs hardware: every row that needs "live" or "connected" (live card, download, disconnect, recover starts, WiFi offer, firmware-reported faults, writes to the monitor) needs Bluetooth and a monitor. The Simulator shows the "No Bluetooth" row instead. Bluetooth off and permission denied need a real phone. The barcode scan needs a camera. Charge, health, rest and history rows depend only on stored data, so they can be reached in the Simulator with an account that has such data. The WiFi snapshot row needs a monitor that has posted one: unknown whether an account has it.

### Engine starts - `src/app/history/[id].tsx`

Reach:
1. Open the app, tap a vehicle card.
2. Tap the "Last start" row to open it.
3. Tap "See all N" (fewer than 40 starts) or "See all".

Route: `/history/<vehicle id>`. It is a push.

Entry points: one, the button above. It shows only when the vehicle has at least one start, or had an earlier monitor `src/app/vehicle/[id].tsx:1431` "/history/${vehicle.id}"; `src/app/vehicle/[id].tsx:1425` "cranks.length > 0". There is no other push, replace, Link, href or Redirect to it in src/.

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success: list | Vehicle with starts | Header "[vehicle name] - N recorded starts", newest first. At 300 or more records: "Latest N starts". One row per start: verdict pill, time, "dipped to N V - N A", resistance in milliohms, and a start graph pill. Tap a row to open the start. | `src/app/history/[id].tsx:50` "recorded start"<br>`src/app/history/[id].tsx:48` "Latest ${limit - notStarts} starts"<br>`src/app/history/[id].tsx:561` "/crank/${item.deviceId}:${item.seq}?vehicle=" | not run |
| Success: resistance shown, with its tier | The start passes the resistance rules | "N.N mOhm". The tier and its reason are printed under it only when the reason is not the unchecked shunt, which is hidden on purpose. | `src/app/history/[id].tsx:539` "{crankTierHint(shown.rQ)}"<br>`src/domain/crankShown.ts:82` "!SHOW_SHUNT_CAVEAT" | not run |
| Success: resistance from a loaded start | A load was already drawing current when the starter engaged | "loaded start" under the figure, and one sentence above the list that explains it | `src/app/history/[id].tsx:541` "{LOADED_START_MARK}"<br>`src/app/history/[id].tsx:384` "a load was already drawing current when the starter" | not run |
| Success: resistance withheld, reason on the row | Engine did not catch; rest uncertain | A dash with "no start" or "rest uncertain" under it | `src/app/history/[id].tsx:538` "!marksFailed && shown.rWhy"<br>`src/domain/crankRRefusal.ts:49` "return 'no start';"<br>`src/domain/crankRRefusal.ts:51` "return 'rest uncertain';" | not run |
| Success: resistance withheld, current clipped | The current ran past the sensor's range | A dash with "current clipped" under it | `src/app/history/[id].tsx:490` "CFlag.CURRENT_CLIPPED"<br>`src/domain/crankRRefusal.ts:48` "return 'current clipped';" | not run |
| Success: resistance withheld, excluded window | The start lies in a marked data-quality window | A dash with no reason on the row; open the start to see it. When the window also excludes current, the detail line says "current not a measurement here". | `src/app/history/[id].tsx:482` "crankRExcludedBy(item.dqKinds)"<br>`src/app/history/[id].tsx:530` "current not a measurement here" | not run |
| Success: not a start | The record is a monitor fault | Hidden until "N records that were not a start" is opened. Then: pill "Not a start", "Not a start - a monitor fault (current read into the battery)", and "not a start" in place of the resistance. "No resistance or health figure uses these." | `src/app/history/[id].tsx:528` "Not a start - a monitor fault"<br>`src/app/history/[id].tsx:391` "not a start"<br>`src/app/history/[id].tsx:395` "No resistance or health figure uses these." | not run |
| Success: partly recorded | The monitor missed part of the event | Pill "Partly recorded" (and "No start" when the engine did not catch), no dip, no current, a dash for the resistance | `src/app/history/[id].tsx:529` "Partly recorded - the monitor missed part of this event"<br>`src/app/history/[id].tsx:494` "!fault && shown.partlyRecorded" | not run |
| Success: weak, normal, or no verdict | The start's graph has been judged, or not | "Weak" or "Normal". With no graph there is no pill. | `src/app/history/[id].tsx:507` "'Weak' as const"<br>`src/app/history/[id].tsx:508` "'Normal' as const" | not run |
| Success: temperature not usable | The sensor was stuck, or the window excludes temperature | The detail line adds "temperature stuck" or "temperature not a measurement" | `src/app/history/[id].tsx:530` "temperature stuck"<br>`src/app/history/[id].tsx:483` "crankDqExcludedBy(item.dqKinds, 'temperature')" | not run |
| Success: start from an earlier battery | The battery was replaced, and old starts are listed | The battery's label, or "Previous battery", under the time. It is graded against its own battery. | `src/app/history/[id].tsx:523` "'Previous battery'" | not run |
| Success: chart | 4 or more starts that the health figure uses | "Internal resistance at 25 C" with "Lower is better. Cold weather and long rests raise it too ...". "About this chart" says whether the span is long enough to show wear. | `src/app/history/[id].tsx:432` "trend.length > 3 ? ("<br>`src/app/history/[id].tsx:441` "Lower is better."<br>`src/app/history/[id].tsx:418` "which is far too short to show wear" | not run |
| Success: starts left off the chart | Some starts were refused by the health figure or have no resistance | Under the chart: "N starts aren't on the chart because they couldn't be measured cleanly. Open one to see why." | `src/app/history/[id].tsx:357` "couldn't be measured cleanly. Open one to see why."<br>`src/app/history/[id].tsx:462` "history-not-plotted" | not run |
| Success: start graph saved | The graph is on this phone | Pill "Start graph saved" | `src/app/history/[id].tsx:546` "Start graph saved" | not run |
| Loading | Open the screen | "Loading starts..." over a grey chart and three grey rows | `src/app/history/[id].tsx:306` "Loading starts"<br>`src/app/history/[id].tsx:305` "history-loading" | not run |
| Cancel | - | none in the code. The screen has no dialog with a Cancel and no way to stop a graph download. Looked in the whole file. | `src/app/history/[id].tsx:103` "const fetchWave = async" | not run |
| Error: graph download failed | Tap "Download graph" and lose the link | Dialog "Could not download" with the reason | `src/app/history/[id].tsx:121` "'Could not download'" | not run |
| Error: data-quality marks could not be read | That read fails | Every resistance is a dash, no chart, and a card "Not graded: the data-quality marks for these starts could not be read ..." | `src/app/history/[id].tsx:54` "Not graded: the data-quality marks for these starts"<br>`src/app/history/[id].tsx:471` "{HISTORY_MARKS_FAILED_TEXT}" | not run |
| Error: earlier batteries could not be read | That read fails | "This car's earlier batteries could not be read, so this shows the current battery only." Only inside the chart card. This looks like a bug (read, not reproduced). | `src/app/history/[id].tsx:459` "earlier batteries could not be read, so this shows" | not run |
| Error: the whole read fails | The local read fails | none in the code: the error is swallowed and the loading rows stay. This looks like a bug (read, not reproduced). | `src/app/history/[id].tsx:250` "load().catch(() => {})" | not run |
| Empty | The vehicle has no starts stored (normally the "See all" button is then not shown) | "No crank events yet", "Once the engine is started with the monitor connected, each start is recorded here." | `src/app/history/[id].tsx:313` "No crank events yet" | not run |
| Disconnected: no Bluetooth link | Monitor not connected | The list is unchanged. "Download graph" is not offered; rows with no saved graph show no pill. Opening a start still tries the cloud. | `src/app/history/[id].tsx:547` "live && item.deviceId === deviceId" | not run |
| Disconnected: phone offline | Airplane mode | The list comes from this phone. A downloaded graph is saved and waits for the cloud, with no message. | `src/app/history/[id].tsx:118` "void pushToCloud();"<br>`src/state/store.ts:1932` "cloudPending: true" | not run |

Flows:

Download one start graph from the monitor
1. While the monitor is connected, tap "Download graph" on a row. The pill says "Getting..." `src/app/history/[id].tsx:556` "'Download graph'".
2. The graph is read over Bluetooth and saved on the phone, then a cloud push is asked for. The pill becomes "Start graph saved" `src/app/history/[id].tsx:115` "await DB.saveWaveform(deviceId, c.seq, w);".
3. If the monitor has reused the start's number for a later start, it is not asked, and the dialog says so `src/lib/crankTrace.ts:29` "reused this start".
4. Failure: "Could not download" with the reason. An empty answer shows nothing. No Cancel.
Run? not run

Show records that were not a start
1. Tap "N records that were not a start". They appear in the list with a red pill. Tap again to hide them `src/app/history/[id].tsx:393` "setShowNotStarts".
Run? not run

Needs hardware: "Download graph" and its failure need Bluetooth and a monitor. All other rows depend on stored data. The read failures need a broken database: unknown how to force them.

### Engine start - `src/app/crank/[id].tsx`

Reach:
1. Open the app, tap a vehicle card.
2. Tap the "Last start" row to open it.
3. Tap the card for the last start. Or tap "See all", then a row.

Route: `/crank/<monitor id>:<start number>` with optional `vehicle` and `battery`. It is a push.

Every entry point:
- The last start card on the vehicle screen, when a start exists `src/app/vehicle/[id].tsx:1435` "/crank/${deviceId}:${lastCrank.seq}?vehicle=".
- A row on Engine starts. For a start on an earlier battery it also carries `battery` `src/app/history/[id].tsx:561` "/crank/${item.deviceId}:${item.seq}?vehicle=".
- A start with no drive on the Drives tab. No vehicle param; the vehicle is found from the monitor `src/app/(tabs)/trips.tsx:237` "/crank/${deviceId}:${c.seq}"; `src/app/(tabs)/_layout.tsx:93` "title: 'Drives'".
- A start in a drive's list. No vehicle param `src/app/trip/[id].tsx:980` "/crank/${trip.deviceId}:${c.seq}".
- There is no other push, replace, Link, href or Redirect to it in src/.

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success: normal start | Graph on the phone, phase times recorded, voltage while cranking above the minimum | Pill "Normal", "Normal start. While the starter turned the engine, the voltage averaged N V, above the N V minimum.", the graph, and "Share graph and data" | `src/ui/start/startGraph.tsx:70` "Normal start. While the starter turned the engine"<br>`src/app/crank/[id].tsx:459` "'Weak' : 'Normal'" | not run |
| Success: weak start | As above, average below the minimum | Pill "Weak", "Weak start. While the starter turned the engine, the voltage averaged only N V, below the N V minimum." | `src/ui/start/startGraph.tsx:69` "Weak start. While the starter turned the engine" | not run |
| Success: brief dip under the minimum | Normal or weak start whose lowest point went under the line | "The brief dip to N V as the starter kicked in is expected, and isn't judged." | `src/ui/start/startGraph.tsx:82` "as the starter kicked in is expected" | not run |
| Success: no verdict | No graph, or no phase times | No pill and no sentence. Without phase times, "Sustained" is hinted "mean to the end of the trace, not only cranking". | `src/app/crank/[id].tsx:458` "weak == null ? null"<br>`src/app/crank/[id].tsx:716` "mean to the end of the trace, not only cranking" | not run |
| Success: engine did not catch | The monitor flagged no start | Red pill "No start", "No start. The starter turned, but the engine did not catch.", no resistance, and a card "Caveats on this reading" | `src/ui/start/startGraph.tsx:27` "No start. The starter turned, but the engine did not catch."<br>`src/app/crank/[id].tsx:811` "The starter turned but the engine did not catch"<br>`src/app/crank/[id].tsx:616` "The engine never caught" | not run |
| Success: not a start | Current was flowing into the battery at the dip | Red pill "Not a start" and a red explanation. Under How this was measured: "Not applicable here ...". | `src/app/crank/[id].tsx:443` "{NOT_A_START_TEXT}"<br>`src/app/crank/[id].tsx:550` "flowing INTO the battery" | not run |
| Success: partly recorded | The monitor missed part of the event | Amber pill "Partly recorded" (and red "No start" when the engine did not catch). Dip, sag and current are hinted "partly recorded". No resistance. | `src/app/crank/[id].tsx:456` "Partly recorded"<br>`src/app/crank/[id].tsx:542` "Not applicable here: the monitor missed part" | not run |
| Success: resistance shown | Open "How this was measured"; the start passes every rule | "R = dV / dI = ... N.NN plus or minus N.NN mOhm", then "Back-to-back starts repeat to about 1.2 %". The tier word is printed only when its reason is not the unchecked shunt. | `src/app/crank/[id].tsx:558` "(rShown * 1000).toFixed(2)"<br>`src/app/crank/[id].tsx:600` "Back-to-back starts repeat to about 1.2 %"<br>`src/app/crank/[id].tsx:597` "rQ.tier !== 'withheld'" | not run |
| Success: resistance from a loaded start | A load was already on | "Measured from a loaded start: about N A was already flowing when the starter engaged ..." with the arithmetic | `src/domain/crankShown.ts:137` "Measured from a loaded start: about " | not run |
| Success: resistance withheld, rest uncertain | The monitor was not sure the battery had rested | Closed row: "No resistance is taken from this start". Open: "The board flagged its rest as uncertain." and why: too soon after another start, just after a monitor restart, or not known. | `src/app/crank/[id].tsx:614` "The board flagged its rest as uncertain."<br>`src/domain/crankShown.ts:153` "after the previous start"<br>`src/domain/crankShown.ts:155` "after the monitor started" | not run |
| Success: resistance withheld, current clipped | The current ran past the recording range | Current row "Clipped - the peak is a lower bound"; "No resistance is taken from this start: its current ran past the recording range" | `src/app/crank/[id].tsx:417` "Clipped - the peak is a lower bound"<br>`src/app/crank/[id].tsx:824` "its current ran past the recording range" | not run |
| Success: resistance withheld, excluded window | The start lies in a marked window | The window is named. When it excludes current: "No resistance from this start: R divides by the current ...", and each current figure is marked "not a measurement". | `src/app/crank/[id].tsx:582` "{rExclusionText}"<br>`src/app/crank/[id].tsx:589` "No resistance from this start: R divides by the current"<br>`src/app/crank/[id].tsx:329` "not a measurement (" | not run |
| Success: resistance withheld, marks not read | The data-quality marks could not be read | "Not graded: this start's data-quality marks could not be read ..." and no temperature | `src/app/crank/[id].tsx:822` "Not graded: this start"<br>`src/app/crank/[id].tsx:644` "not shown: the data-quality marks could not be read" | not run |
| Success: resistance at 25 C shown or withheld | The start has a resistance; then depends on its temperature | "N.NN mOhm (CDR temperature curve)", or why not: "not without a temperature", "not at a stuck temperature", "not at or below 0 C ...", "not at a temperature treated as a spurious read" | `src/app/crank/[id].tsx:627` "Resistance at 25"<br>`src/domain/crankShown.ts:260` "not without a temperature"<br>`src/domain/crankShown.ts:259` "not at a stuck temperature"<br>`src/domain/crankShown.ts:262` "not at a temperature treated as a spurious read" | not run |
| Success: implied cranking ability | The health figure accepts the start | A range "N-N CCA" with its rule of thumb. Otherwise "not from a start the health figure refuses" or "not while the resistance's own range is withheld". | `src/app/crank/[id].tsx:633` "Implied cranking ability"<br>`src/app/crank/[id].tsx:382` "not from a start the health figure refuses"<br>`src/app/crank/[id].tsx:636` "own range is withheld" | not run |
| Success: not used for health | The start is refused by the health figure, for example taken under 70 % charge | "Not a health measurement: [reason]" and "The health figure leaves this start out.", or that a provisional figure does read it | `src/app/crank/[id].tsx:669` "Not a health measurement: "<br>`src/domain/crankShown.ts:220` "The health figure leaves this start out."<br>`src/domain/crankShown.ts:218` "is provisional and does read this start"<br>`src/domain/sohEstimation.ts:1026` "below the 70% the CDR requires" | not run |
| Success: temperature withheld | The sensor was stuck, or the window excludes temperature | "stuck - the monitor's sensor read one value for hours, so no correction" or "not a measurement here (...)" | `src/app/crank/[id].tsx:640` "sensor read one value for hours, so no correction"<br>`src/app/crank/[id].tsx:642` "not a measurement here (" | not run |
| Success: no temperature recorded | The record has none | "The board recorded no temperature for this start, so the resistance cannot be normalised to 25 C and no CCA is implied." | `src/app/crank/[id].tsx:649` "The board recorded no temperature for this start" | not run |
| Success: voltage, current, what happened | Open those rows (closed on a phone, open on a wide iPad) | Voltage: Rest, before; Lowest; Sag; Highest; Sustained; Held above. Current: Peak draw; At the dip; Peak charge. Times in ms, and "Engine caught" or "no catch". | `src/app/crank/[id].tsx:694` "Rest, before"<br>`src/app/crank/[id].tsx:733` "at the same instant as the lowest voltage"<br>`src/app/crank/[id].tsx:747` "What happened, and when"<br>`src/app/crank/[id].tsx:410` "const sectionsOpen = L.twoColumn;" | not run |
| Success: old firmware | The record has no phase times, or no current at the dip | "This monitor is running firmware from before the phase timings were recorded ..." and a note that the largest current was used instead | `src/app/crank/[id].tsx:782` "from before the phase timings were recorded"<br>`src/app/crank/[id].tsx:566` "{NO_PAIR_FORMULA_CAPTION}"<br>`src/ui/start/startGraph.tsx:38` "firmware did not save the current at the lowest voltage" | not run |
| Loading | Open the screen | A grey heading and a grey graph | `src/app/crank/[id].tsx:217` "crank-loading"<br>`src/app/crank/[id].tsx:218` "Loading this start" | not run |
| Cancel: share sheet | Tap "Share graph and data", then close the share sheet | No handling for it in this screen's code. Two files are shared one after the other, so a second sheet may open after the first is closed. | `src/lib/export.ts:290` "await Sharing.shareAsync(uri"<br>`src/lib/export.ts:452` "await writeAndShare(" | not run |
| Error: start could not be read | The local read fails | "Couldn't load this start." No retry button. | `src/app/crank/[id].tsx:229` "Couldn't load this start." | not run |
| Error: graph download failed | The monitor is connected but the transfer fails | The reason under the graph, or "Could not download the waveform". The rest of the screen stays. | `src/lib/crankTrace.ts:96` "'Could not download the waveform'"<br>`src/app/crank/[id].tsx:480` "style={{ marginTop: space.sm }}>{note}" | not run |
| Error: graph download interrupted | The link drops while the graph is being read | "The waveform download from the monitor did not finish. It will be fetched again when the monitor reconnects." | `src/lib/crankTrace.ts:21` "did not finish. It will be fetched again when the monitor" | not run |
| Error: export failed | The files cannot be written or shared | Dialog "Export failed" with the reason | `src/app/crank/[id].tsx:242` "'Export failed'" | not run |
| Empty: start not found | The start is not on this phone, or the route is wrong | "Crank event not found." | `src/app/crank/[id].tsx:231` "Crank event not found." | not run |
| Empty: no graph | No graph on the phone, in the cloud or on the monitor | "No start graph saved for this start", "This event was recorded before the app connected, so only its summary was stored.", and the share button is disabled | `src/ui/CrankStackedChart.tsx:367` "No start graph saved for this start"<br>`src/lib/crankTrace.ts:12` "This event was recorded before the app connected"<br>`src/app/crank/[id].tsx:495` "disabled={!wave?.length}" | not run |
| Disconnected: no Bluetooth link | Monitor not connected, graph not on the phone | The cloud copy is tried. If there is none: "The waveform has not been downloaded yet, so there is nothing to export. Connect to the monitor and open this event again." | `src/lib/crankTrace.ts:68` "await d.fetchCloud();"<br>`src/app/crank/[id].tsx:502` "The waveform has not been downloaded yet" | not run |
| Disconnected: phone offline | Airplane mode, graph not on the phone | The monitor is asked if it is connected. Otherwise the same "not been downloaded yet" text. The text does not say the phone is offline. | `src/lib/crankTrace.ts:83` "d.transport && boardSeq != null"<br>`src/app/crank/[id].tsx:502` "The waveform has not been downloaded yet" | not run |

Flows:

Get the start graph
1. Opening the screen does it. Order: this phone, the cloud, then the monitor `src/lib/crankTrace.ts:58` "await d.getLocal();"; `src/lib/crankTrace.ts:68` "await d.fetchCloud();"; `src/lib/crankTrace.ts:91` "await d.transport.getWaveform(boardSeq".
2. A graph from the cloud or the monitor is saved on the phone. There is no button and no Cancel `src/lib/crankTrace.ts:94` "await d.saveLocal(w);".
3. Failure shows as a note under the graph. To try again, leave and open the start again, or connect the monitor.
Run? not run

Share the graph and data
1. Tap "Share graph and data". The label changes to "Exporting..." `src/app/crank/[id].tsx:492` "'Share graph and data'".
2. The system share sheet opens for a CSV file, then for an SVG figure `src/lib/export.ts:450` "buildCrankCsv(e, pts, vehicleName"; `src/lib/export.ts:454` "buildCrankSvg(e, pts".
3. The CSV leaves the resistance blank where this screen withholds it for a data-quality window `src/app/crank/[id].tsx:238` "so the CSV blanks r_int inside".
4. Written: two temporary files. Nothing goes to the cloud or the monitor.
5. Failure: "Export failed" with the reason.
Run? not run

Needs hardware: reading a graph from the monitor, and its failures, need Bluetooth and a monitor. Everything else depends on stored data or the cloud copy. The share sheet exists in the Simulator, with fewer targets: unknown which.

### Resting voltage (the header shows "[vehicle name] resting voltage") - `src/app/rests/[id].tsx`

Reach:
1. Open the app, tap a vehicle card.
2. Open "Technical details", then "Resting voltage".
3. Tap "See all".

Route: `/rests/<vehicle id>`. It is a push. The header title comes from the vehicle `src/app/rests/[id].tsx:53` "resting voltage".

Entry points: one, the "See all" text above `src/app/vehicle/[id].tsx:1556` "/rests/${vehicle.id}". It is not conditional on having a rest. There is no other push, replace, Link, href or Redirect to it in src/.

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success: list | Vehicle with parked periods | A card "The reading that counts now", then one row per rest: start time, "Parked N h ...", the volts to 3 decimals, a tier pill, and where the reading came from. Tap a row to open the rest. | `src/app/rests/[id].tsx:122` "The reading that counts now"<br>`src/app/rests/[id].tsx:191` "/rest/${item.boardId ?? deviceId}:${item.id}" | not run |
| Success: the reading that counts, with a charge | The newest settled reading has a qualified charge | "N.NNN V" and "N% charge", then the tier and range, for example "Rough, 70-95% - only one observation" | `src/app/rests/[id].tsx:125` "!nowSettling && nowCharge != null"<br>`src/ui/restTier.ts:60` "${tierWord(q.tier)}" | not run |
| Success: the reading that counts, charge withheld | The charge is withheld for that reading | The volts alone, and "no charge figure - [reason]" or "no charge figure yet - still settling" | `src/ui/restTier.ts:57` "no charge figure yet - still settling"<br>`src/app/rests/[id].tsx:127` "!nowSettling && nowHint" | not run |
| Success: a newer rest is still settling | The car was driven and parked again, and the new rest has not reached 4 hours | The older settled reading stays. A line says "Driven since. Parked N h now; it last read N V ..., still settling - this stays the reading that counts until that one settles." | `src/app/rests/[id].tsx:132` "this stays the reading that counts until that one"<br>`src/domain/restReadings.ts:1606` "Driven since. Parked " | not run |
| Success: only a settling reading exists | First rest, under way | The volts, no charge, no tier line | `src/app/rests/[id].tsx:94` "now?.best.kind === 'settling'" | not run |
| Success: row tier Confirmed or Good | The charge has that tier | Filled green pill "Confirmed" or "Good", and the charge under the volts | `src/ui/restTier.ts:35` "case 'confirmed': case 'good'" | not run |
| Success: row tier Estimated | For example read under 12 h after the engine stopped | Outlined green pill "Estimated"; the charge carries the approximate sign | `src/ui/restTier.ts:36` "label: 'Estimated'" | not run |
| Success: row tier Rough | For example the monitor's 65-minute reading | Outlined amber pill "Rough", or "Rough - still settling" | `src/ui/restTier.ts:37` "'Rough - still settling'"<br>`src/domain/ocvQuality.ts:123` "board-65-prediction" | not run |
| Success: row still settling | The reading was taken before the battery settled, and no better one exists | Grey pill "Still settling", muted volts, no charge | `src/ui/restTier.ts:30` "'Still settling'"<br>`src/app/rests/[id].tsx:182` "b?.kind === 'settling'" | not run |
| Success: row charge withheld, temperature | The temperature was not measured or was stuck | Volts, no charge, pill "No charge figure - temperature not measured" | `src/ui/restTier.ts:39` "No charge figure - temperature not measured" | not run |
| Success: row charge withheld, settling | Under 65 minutes after the engine stopped on the rest clock | Volts, no charge, pill "No charge figure - still settling" | `src/ui/restTier.ts:40` "No charge figure - still settling"<br>`src/domain/ocvQuality.ts:125` "settling-under-65min" | not run |
| Success: row charge withheld, other | The rest lies in a fault window, or the range is over the Rough bar | Volts, no charge, pill "No charge figure" | `src/ui/restTier.ts:40` "'No charge figure'"<br>`src/lib/restsData.ts:124` "the reading is ${why}" | not run |
| Success: row not qualified | The vehicle has no battery details | Grey outlined pill "Not qualified", no charge | `src/ui/restTier.ts:32` "'Not qualified'"<br>`src/app/rests/[id].tsx:66` "summary?.battery ? chem : null" | not run |
| Success: row with no reading | The park was too short, or the monitor refused its own fit | A dash, and why: "Not parked long enough for a reading", "The board measured and published nothing", "No reading: [reason]" and others | `src/domain/restReadings.ts:1708` "Not parked long enough for a reading"<br>`src/domain/restReadings.ts:1703` "The board measured and published nothing"<br>`src/domain/restReadings.ts:1707` "No reading: " | not run |
| Success: source pills | Depends on where the readings came from | "65-min reading", "From monitor", "Rebuilt", "From phone" | `src/app/rests/[id].tsx:216` "From monitor"<br>`src/app/rests/[id].tsx:218` "From phone" | not run |
| Success: 65-minute reading checked later | The rest went on long enough for a later reading | On the row: "65-min N V [arrow] N V later (N mV)". With readings at 12 h, a card "How good the 65-minute prediction was" with the average. | `src/app/rests/[id].tsx:146` "How good the 65-minute prediction was"<br>`src/app/rests/[id].tsx:207` "65-min ${item.check.predicted" | not run |
| Success: chart | 3 or more rests with a reading | "The reading that counted, rest by rest". Touch a point for its volts and label. | `src/app/rests/[id].tsx:157` "trend.length >= 3"<br>`src/app/rests/[id].tsx:159` "The reading that counted, rest by rest" | not run |
| Success: monitor moved to another car | The monitor is now on another vehicle | "The last reading that counted here" and the sentence that the monitor moved. Rests after its last start here are not listed. | `src/app/rests/[id].tsx:122` "The last reading that counted here"<br>`src/app/rests/[id].tsx:121` "movedBoardText(summary.movedBoard)" | not run |
| Loading | Open the screen | A spinner with no text | `src/app/rests/[id].tsx:73` "ActivityIndicator" | not run |
| Cancel | - | none in the code. No dialog, form or download. Looked in the whole file. "How this works" only folds text. | `src/app/rests/[id].tsx:136` "How this works" | not run |
| Error | The local read fails | none in the code: no message, and the spinner stays. This looks like a bug (read, not reproduced). | `src/app/rests/[id].tsx:70` "void load();" | not run |
| Error: data-quality marks could not be read | That read fails | Rests are listed with volts and no charge, as for a temperature that was not measured | `src/lib/restsData.ts:76` "catch { judge = undefined; }" | not run |
| Empty | The car has never been parked for an hour with the monitor fitted | "No resting readings yet", "Once the car has been parked for an hour, the monitor measures the battery's resting voltage on its own. It appears here after the phone next syncs." | `src/app/rests/[id].tsx:80` "No resting readings yet"<br>`src/app/rests/[id].tsx:81` "Once the car has been parked for an hour" | not run |
| Disconnected: no Bluetooth link, or phone offline | Any | The screen reads stored data only and does not name the link. New rests appear after the next sync. | `src/app/rests/[id].tsx:69` "Re-read whenever a sync rebuilds the fleet" | not run |

Flows:

Read one rest
1. Tap a row. The Rest screen opens for that rest `src/app/rests/[id].tsx:191` "?vehicle=${id}".
2. Nothing on this screen is written anywhere.
Run? not run

Needs hardware: none for reading stored rests. A new rest needs a monitor in a parked car and a Bluetooth sync. The read failures need a broken database: unknown how to force them.

### Rest (the header shows "Rest" and its date) - `src/app/rest/[id].tsx`

Reach:
1. Open the app, tap a vehicle card.
2. Open "Technical details", then "Resting voltage".
3. Tap the card with the latest reading. Or tap "See all", then a row.

Route: `/rest/<monitor id>:<rest id>?vehicle=<vehicle id>`. From the vehicle screen it also carries `at` (the reading's time). It is a push.

Every entry point:
- A row on the Resting voltage screen `src/app/rests/[id].tsx:191` "/rest/${item.boardId ?? deviceId}:${item.id}".
- The resting card on the vehicle screen, only when a rest is shown there `src/app/vehicle/[id].tsx:1559` "pathname: '/rest/[id]'"; `src/app/vehicle/[id].tsx:1559` "onPress={shownRest && deviceId ?".
- There is no other push, replace, Link, href or Redirect to it in src/.

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success: reading with a charge tier | The reading that counts has a qualified charge | "Resting voltage" N.NNN V, "Implies" N %, the tier with range and reason under it, "Rested" N h "at N C", and a tier pill | `src/app/rest/[id].tsx:208` "value={best.volts.toFixed(3)}"<br>`src/app/rest/[id].tsx:219` "restChargeHint(best) ?? 'charge'"<br>`src/app/rest/[id].tsx:231` "label={bestPill.label}" | not run |
| Success: still settling | The only reading was taken before the battery settled | "Implies" is a dash, "still settling - reads high", pill "Still settling" | `src/app/rest/[id].tsx:216` "still settling - reads high" | not run |
| Success: charge withheld, fault window | The rest lies in a data-quality window | "Implies" is a dash, "withheld - inside a data-quality window that excludes resting voltage" (or "state of charge") | `src/app/rest/[id].tsx:217` "withheld - ${best.restExcluded}"<br>`src/domain/vehicleView.ts:1125` "excludes resting voltage" | not run |
| Success: charge withheld, temperature | The temperature was stuck or not measured | "Implies" is a dash, "temperature not measured" | `src/app/rest/[id].tsx:218` "'temperature not measured'"<br>`src/app/rest/[id].tsx:227` "TEMP_NOT_MEASURED_TEXT" | not run |
| Success: charge withheld, range or cap | The qualifier withholds it | "Implies" is a dash, "no charge figure - [reason]", pill "No charge figure" | `src/ui/restTier.ts:57` "no charge figure - ${q.reason"<br>`src/app/rest/[id].tsx:214` "bestText != null ? bestText.replace" | not run |
| Success: chemistry unknown | No battery details for the vehicle, and the chemistry is not one the app knows | "Implies" is a dash, "chemistry unknown" | `src/app/rest/[id].tsx:220` "'chemistry unknown'" | not run |
| Success: 65-minute reading checked later | A later reading exists in the same rest | "The 65-minute reading was N V. N h after the engine stopped the battery read N V, N mV lower (N points of charge), so the later reading is the one used." | `src/app/rest/[id].tsx:237` "The 65-minute reading was "<br>`src/app/rest/[id].tsx:242` "so the later reading is the one used." | not run |
| Success: every reading | Scroll to "Every reading in this rest" | One line per reading, in time order, with its volts. "Counts" marks the one that is used. Loads are listed as "Drew N A ... the board starts its rest over". | `src/app/rest/[id].tsx:252` "Every reading in this rest"<br>`src/app/rest/[id].tsx:267` "{it.counts ? "<br>`src/app/rest/[id].tsx:175` "the board starts its rest over" | not run |
| Success: 65-minute workings, settled | The steps were under 4 mV | "A measurement at 65 minutes, not a prediction." | `src/app/rest/[id].tsx:488` "A measurement at 65 minutes, not a prediction." | not run |
| Success: 65-minute workings, predicted | The curve was slowing enough to fit | The three window averages, the steps, and the formula with the result | `src/app/rest/[id].tsx:493` "so it solves for where the curve is heading" | not run |
| Success: 65-minute workings, refused | The curve is not a settling battery | "no reading - [reason]", for example "it was not slowing down enough to predict where it would settle". No number is given. | `src/app/rest/[id].tsx:495` "no reading - ${REFUSAL_TEXT[v.why]}"<br>`src/domain/restReadings.ts:306` "it was not slowing down enough to predict" | not run |
| Success: old reading that today's rules refuse | A reading from older firmware fails today's checks | "Today's firmware would refuse this one: [reason]." | `src/app/rest/[id].tsx:427` "Today's firmware would refuse this one: " | not run |
| Success: curves | The log covers the rest | "The first 70 minutes" with the three windows shaded, and "The whole rest". If the engine stop was not seen: "(the log on this phone starts partway through)". | `src/app/rest/[id].tsx:294` "The first 70 minutes"<br>`src/app/rest/[id].tsx:325` "The whole rest"<br>`src/app/rest/[id].tsx:352` "the log on this phone starts partway through" | not run |
| Success: other methods | 20 or more logged points | "Other ways to predict it", a table of methods | `src/app/rest/[id].tsx:369` "Other ways to predict it"<br>`src/app/rest/[id].tsx:367` "stretch.length >= 20 ? (" | not run |
| Success: other methods withheld | As above, inside a fault window | "Withheld: this rest is ..., so no open-circuit voltage is estimated from it." | `src/app/rest/[id].tsx:364` "Withheld: this rest is " | not run |
| Success: rest with no reading | The park was too short or was refused | One sentence in place of the three figures, for example "Not parked long enough for a reading." | `src/app/rest/[id].tsx:247` "{noReadingReason(rest)}"<br>`src/domain/restReadings.ts:1708` "Not parked long enough for a reading" | not run |
| Loading | Open the screen | A spinner with no text | `src/app/rest/[id].tsx:68` "ActivityIndicator" | not run |
| Cancel | - | none in the code. No dialog or form. Looked in the whole file. | `src/app/rest/[id].tsx:280` "setOpen(open === i ? -1 : i)" | not run |
| Error | The local read fails | none in the code: no message, and the spinner stays. This looks like a bug (read, not reproduced). | `src/app/rest/[id].tsx:61` "void load();" | not run |
| Empty | The rest is no longer stored, or the route is wrong | "Rest not found", "It may be older than what this phone keeps. Go back and pick it from the list again." | `src/app/rest/[id].tsx:71` "Rest not found" | not run |
| Disconnected: no Bluetooth link, or phone offline | Any | The screen reads stored data only and does not name the link. It reloads after a sync. | `src/app/rest/[id].tsx:57` "await loadRestsQualified(deviceId" | not run |

Flows:

Read how a 65-minute reading was worked out
1. Under "How the 65-minute reading works" (or "The 65-minute measurements" when there are several), tap a reading to open or close its workings. The first one is open at the start `src/app/rest/[id].tsx:276` "How the 65-minute reading works"; `src/app/rest/[id].tsx:52` "const [open, setOpen]".
2. Nothing is written.
Run? not run

Needs hardware: none for stored rests. A new rest needs a monitor in a parked car and a Bluetooth sync.

### Drive - `src/app/trip/[id].tsx`

Reach:
1. Open the app and tap the "Drives" tab. `src/app/(tabs)/_layout.tsx:94` "tabBarLabel: 'Drives'"
2. Tap the top part of a drive card. `src/app/(tabs)/trips.tsx:414` "onPress={() => onOpen(trip.id)}"

Route: `/trip/[id]`, where `id` is the monitor id, a colon, and the start time in seconds. It is a push with the title "Drive" and a "Back" button. `src/app/trip/[id].tsx:366` "title: 'Drive'"<br>`src/app/_layout.tsx:173` "title: 'Back'"
The only entry point in the code is the Drives tab. `src/app/(tabs)/trips.tsx:225` "router.push("

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | Open a finished drive | A summary card: start time, vehicle name, Distance, Duration, Starts, and one coloured phrase about the battery's charge | `src/app/trip/[id].tsx:664` "whenLabel(trip.startedAt, today)"<br>`src/app/trip/[id].tsx:679` "value={distance.value} unit={distance.unit}"<br>`src/app/trip/[id].tsx:681` "value={duration.value} unit={duration.unit}"<br>`src/app/trip/[id].tsx:685` "value={String(cranks.length)}"<br>`src/app/trip/[id].tsx:692` "label={summaryWords}" | not run |
| Success | Same drive, with a recorded route | A map with the route and a legend: "Alternator charging" and "Battery drawn down" | `src/app/trip/[id].tsx:718` "trip-map"<br>`src/app/trip/[id].tsx:727` "'Alternator charging'"<br>`src/app/trip/[id].tsx:728` "'Battery drawn down'" | not run |
| Success | Scroll to "Details" | Closed rows: "Charge in and out", "Started", "Current through the drive", "Route", "Ended", "Electrical", and the starts | `src/app/trip/[id].tsx:742` "SectionHeader title="<br>`src/app/trip/[id].tsx:749` "Charge in and out"<br>`src/app/trip/[id].tsx:808` "trip-started-toggle"<br>`src/app/trip/[id].tsx:622` "Current through the drive"<br>`src/app/trip/[id].tsx:840` "trip-route-toggle"<br>`src/app/trip/[id].tsx:878` "'Ended' : 'Last reading'"<br>`src/app/trip/[id].tsx:927` "Electrical" | not run |
| Success | Open "Charge in and out" | Net charge, Put in and Taken out in Ah, each with a band, and one sentence on the direction | `src/app/trip/[id].tsx:760` "Net charge"<br>`src/app/trip/[id].tsx:763` "fmtChargeAh(trip.chargeAs / 3600, zeroed)"<br>`src/app/trip/[id].tsx:765` "Taken out"<br>`src/app/trip/[id].tsx:791` "The alternator replaced more than the drive used"<br>`src/app/trip/[id].tsx:792` "The drive took out more than the alternator put back." | not run |
| Success | Open "Charge in and out" when the net is smaller than its band | A sentence that starts "The net is within its band" and gives no direction | `src/app/trip/[id].tsx:785` "The net is within its band (" | not run |
| Success | Open "Charge in and out" on a drive in an excluded window | The closed row says "Charge not judged on this drive". Inside: "This drive falls in a window excluded for current" and no direction | `src/app/trip/[id].tsx:753` "driveSummaryWords('excluded')"<br>`src/app/trip/[id].tsx:773` "This drive falls in a window excluded for current ("<br>`src/app/trip/[id].tsx:789` "No direction is read off this drive: its current was" | not run |
| Success | Open "Started" | When and how it started, and where the start pin came from | `src/app/trip/[id].tsx:818` "v={startedText} />"<br>`src/app/trip/[id].tsx:821` "location as the engine started."<br>`src/app/trip/[id].tsx:823` "Pinned where the car was last left"<br>`src/app/trip/[id].tsx:824` "No location for the start" | not run |
| Success | Open "Ended" on a finished drive | "Engine off" with the time, where the car was left, and two terminal voltages marked "not rested" | `src/domain/driveEnd.ts:293` "'Engine off'"<br>`src/app/trip/[id].tsx:891` "Where the car was left is pinned on the map."<br>`src/app/trip/[id].tsx:906` "At the stop: terminal voltage (not rested)" | not run |
| Success | Open a drive that is still going, or whose end was not recorded | The pill "In progress" (still going only), and a line that ends in "details below". Tapping the line opens the "Last reading" row with the reason | `src/domain/driveEnd.ts:288` "'In progress'"<br>`src/app/trip/[id].tsx:702` "details below"<br>`src/domain/driveEnd.ts:306` "This drive is still going."<br>`src/domain/driveEnd.ts:315` "readings here stop at"<br>`src/domain/driveEnd.ts:318` "Until then the drive lasted at least the time shown" | not run |
| Success | Open "Electrical" | Average, highest and lowest voltage and peak charge current. With a low average: a "Charging voltage was low" pill at the top and a warning inside | `src/app/trip/[id].tsx:938` "Alternator, average"<br>`src/app/trip/[id].tsx:941` "Peak charge current"<br>`src/app/trip/[id].tsx:696` "Charging voltage was low"<br>`src/app/trip/[id].tsx:947` "That is low for a running engine" | not run |
| Success | Open the starts row | One card per start with dip, current, length and temperature. A partly captured start shows "Partly recorded" and dashes | `src/app/trip/[id].tsx:959` "cranks.length ?"<br>`src/app/trip/[id].tsx:986` "Partly recorded"<br>`src/domain/sohEstimation.ts:198` "Partly recorded: the monitor missed part of this event" | not run |
| Cancel | - | none in the code. No dialog or form here (searched the file for Alert.alert and Cancel) | `src/app/trip/[id].tsx:366` "nav.setOptions" | not run |
| Error | The first read of this drive fails | No error text. The screen stays on "Loading drive..." | `src/app/trip/[id].tsx:520` "}).catch(() => { /* already cleared */ });"<br>`src/app/trip/[id].tsx:535` "Loading drive" | not run |
| Error | Open an id that does not match a drive, or a drive whose data is gone | "This drive is no longer in the recorded history." | `src/app/trip/[id].tsx:545` "This drive is no longer in the recorded history."<br>`src/app/trip/[id].tsx:381` "setView(emptyView(raw))" | not run |
| Error | A build without map support | A note: "This build cannot draw maps." No legend | `src/ui/RouteMap.tsx:60` "This build cannot draw maps." | not run |
| Empty | A drive with no recorded route | Distance is a dash with "no route recorded". The map area says "No location was recorded for this drive." The Route row says "No route recorded" | `src/app/trip/[id].tsx:676` "no route recorded"<br>`src/ui/RouteMap.tsx:70` "No location was recorded for this drive."<br>`src/app/trip/[id].tsx:842` "'No route recorded'"<br>`src/app/trip/[id].tsx:859` "The route is drawn here when the phone recorded locations" | not run |
| Empty | A drive whose route was judged to be another car's | "No route recorded for this drive" and why it is not shown | `src/app/trip/[id].tsx:184` "No route recorded for this drive"<br>`src/app/trip/[id].tsx:185` "A phone's route from this time was another car's" | not run |
| Empty | A drive with no recorded start | Starts shows a dash with "none recorded". The row says "No start was recorded for this drive" | `src/app/trip/[id].tsx:686` "none recorded"<br>`src/app/trip/[id].tsx:960` "No start was recorded for this drive"<br>`src/app/trip/[id].tsx:970` "No crank was recorded for this drive." | not run |
| Empty | A route where the car hardly moved | The distance is marked "barely moved", and Route says "The vehicle barely moved:" | `src/app/trip/[id].tsx:678` "barely moved"<br>`src/app/trip/[id].tsx:868` "The vehicle barely moved:" | not run |
| Empty | A finished drive whose later readings are not on the phone | Under "Ended": the readings after the stop have not been downloaded yet | `src/app/trip/[id].tsx:917` "readings after the stop have not been downloaded yet." | not run |
| Disconnected | No Bluetooth link to the board | Same screen. It is built from stored data. A drive that had no download yet says the rest appears once a phone next connects | `src/domain/driveEnd.ts:317` "Either the rest has not been downloaded yet" | not run |
| Disconnected | The phone lost the board in the middle of the drive | Under "Ended": "The phone lost contact at ..." and that the drive is complete | `src/app/trip/[id].tsx:898` "The phone lost contact at"<br>`src/app/trip/[id].tsx:899` "this drive is complete." | not run |
| Loading | The first open of a drive | "Loading drive..." in a card | `src/app/trip/[id].tsx:535` "Loading drive" | not run |
| Permission denied | Location set to "While Using" | The Route row warns in colour, closed or open. The line inside can be tapped | `src/app/trip/[id].tsx:841` "summary={locWords ? locWords.summary"<br>`src/app/trip/[id].tsx:72` "a11y: 'Allow location Always'" | not run |
| Permission denied | Location never asked | "Location not allowed yet". A tap shows the iOS prompt | `src/app/trip/[id].tsx:76` "Location not allowed yet"<br>`src/lib/permissions.ts:187` "await askLocation();" | not run |
| Permission denied | Location refused, or switched off for the phone | "Location is off for BatteryBuddy" or "Location Services is off". A tap opens Settings | `src/app/trip/[id].tsx:94` "Location is off for BatteryBuddy"<br>`src/app/trip/[id].tsx:82` "Location Services is off"<br>`src/lib/permissions.ts:203` "await openSettings();" | not run |
| Permission denied | The phone did not answer | "Location setting not read" | `src/app/trip/[id].tsx:88` "Location setting not read" | not run |

Flows:

Turn on location from a drive
1. Tap the "Route" row to open it. The location warning is at the top, when the setting would cut a route short. `src/app/trip/[id].tsx:851` "{locWords ? ("
2. Tap the warning. The app asks iOS, or opens Settings when iOS will not ask again. `src/app/trip/[id].tsx:852` "enablePermission('location').then(setPerm)"<br>`src/lib/permissions.ts:195` "if (!prompted) await openSettings();"
3. The warning goes once the setting allows a whole drive. Past drives do not change. `src/app/trip/[id].tsx:65` "case 'always':"
4. Saying no to the iOS prompt keeps the warning. Nothing else is shown. Only the phone's permission changes: no local, board or cloud write.

Run? not run

Open a start from a drive
1. Tap the starts row, then a start. The Engine start screen opens. `src/app/trip/[id].tsx:980` "router.push("

Run? not run

Needs hardware: an existing drive can be read in the Simulator once it has come down from the cloud. Recording a new drive or a live one needs a real board and a phone in a moving car. The location rows need iOS location settings; whether the Simulator shows the "Always" prompt like a phone is unknown.

## Setting up

### Add a monitor - `src/app/connect.tsx`

Reach (a modal in every case):
1. Vehicles tab, the + button at the top right. `/connect` `src/ui/fleet/FleetAddButton.tsx:15` "onPress={() => router.push('/connect')}"
2. Vehicles tab with no vehicles, "Add a monitor". `/connect` `src/app/(tabs)/index.tsx:146` "router.push('/connect')"
3. Vehicles tab with vehicles, "Add a monitor" under the list. `/connect` `src/app/(tabs)/index.tsx:214` "router.push('/connect')"
4. Vehicle page, "Manage this vehicle", "Replaced the monitor", "Find a monitor". `/connect?vehicleId=...&replacing=...` `src/app/vehicle/[id].tsx:2038` "Replaced the monitor"<br>`src/app/vehicle/[id].tsx:1099` "Find a monitor"<br>`src/app/vehicle/[id].tsx:1104` "params: { vehicleId: vehicle.id, replacing:"
5. Vehicle page, "Add a monitor" in the connection row. `/connect?vehicleId=...` Only when the vehicle has no monitor. `src/app/vehicle/[id].tsx:1241` "pathname: '/connect', params: { vehicleId: vehicle.id }"<br>`src/ui/vehicle/connectionWords.ts:77` "actionLabel: 'Add a monitor'"
6. Vehicle page, "Connect" or "Try again". `/connect?vehicleId=...` Only when this phone has never connected to that monitor; otherwise it connects without this screen. `src/app/vehicle/[id].tsx:1234` "pathname: '/connect', params: { vehicleId: vehicle.id }"<br>`src/app/vehicle/[id].tsx:1225` "if (device?.peripheral_id) {"
7. Settings, Developer Mode, "Pair a board for bench calibration". `/connect?devMode=1` Only after Developer Mode is unlocked. `src/app/(tabs)/settings.tsx:423` "pathname: '/connect', params: { devMode: '1' }"
8. Developer Mode page, "Connect a board" or "Pick a board". `/connect?devMode=1` Only while no board is connected. `src/app/developer.tsx:169` "pathname: '/connect', params: { devMode: '1' }"<br>`src/app/developer.tsx:406` "'Pick a board' : 'Connect a board'"

The search starts by itself when the screen opens. `src/app/connect.tsx:118` "void startScan();"

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | A monitor is in range | A card with its name, signal words ("Strong signal", "Good signal", "Weak signal: move closer") and "Connect" | `src/ui/setup/MonitorCard.tsx:67` "Heading>{device.name}"<br>`src/ui/setup/MonitorCard.tsx:26` "Strong signal"<br>`src/ui/setup/MonitorCard.tsx:28` "Weak signal: move closer"<br>`src/ui/setup/MonitorCard.tsx:60` "Connect to ${device.name}" | not run |
| Success | Tap "Connect" | A new monitor: battery setup opens. From a vehicle: back to the vehicle. Developer Mode: the bench page. | `src/app/connect.tsx:200` "router.replace({ pathname: '/commission'"<br>`src/app/connect.tsx:199` "if (vehicleId) router.back();"<br>`src/app/connect.tsx:146` "router.dismissTo('/developer');" | not run |
| Cancel | Swipe the sheet down | The screen closes and the search stops. No monitor is unpaired. There is no Cancel button in the code. | `src/app/connect.tsx:119` "return stopScan;"<br>`src/app/connect.tsx:160` "shouldRetireReplaced(replacing, connectedId)" | not run |
| Error | The search cannot start | "Can't search for monitors" with the reason and what to check | `src/app/connect.tsx:243` "Can't search for monitors"<br>`src/app/connect.tsx:250` "Check that Bluetooth is on" | not run |
| Error | The connection fails | "Couldn't connect", "Couldn't connect to ... Move closer and try again. If another phone or iPad is connected to it, close the app there." The technical reason is under "Details". | `src/app/connect.tsx:255` "Couldn't connect"<br>`src/app/connect.tsx:257` "Move closer and try again."<br>`src/app/connect.tsx:264` "expert ? rawError :" | not run |
| Empty | 12 seconds pass and nothing is found | "0 found", "Scan again", and "No monitors found. Turn the ignition on once, ..." | `src/app/connect.tsx:269` "${found.length} found"<br>`src/app/connect.tsx:282` "No monitors found. Turn the ignition on once"<br>`src/app/connect.tsx:108` "setScanning(false); }, 12_000);" | not run |
| Disconnected | Bluetooth is switched off | The screen stays on "Scanning..." with no reason. This looks like a bug (read, not reproduced). | `src/device/bleTransport.ts:1020` "if (s === 'PoweredOn') { sub.remove(); resolve(); }"<br>`src/app/connect.tsx:100` "await ble.start(add);" | not run |
| Disconnected | iOS Simulator | "Bluetooth is not available here", and after 12 seconds "No monitors found" | `src/app/connect.tsx:232` "Bluetooth is not available here"<br>`src/app/connect.tsx:29` "Device.isDevice" | not run |
| Disconnected | Phone offline | none in the code: pairing does not need the internet. Looked in `src/app/connect.tsx`. | `src/app/connect.tsx:129` "await connectTo(d, vehicleId ?? null);" | not run |
| Loading | While searching | "Scanning..." and a spinner. Monitors appear as they are found. | `src/app/connect.tsx:269` "{scanning ? 'Scanning" | not run |
| Loading | While connecting | A spinner on that card. The other cards are dimmed and do not react. | `src/ui/setup/MonitorCard.tsx:71` "ActivityIndicator size="<br>`src/app/connect.tsx:123` "if (picking.current) return;" | not run |
| Permission denied | Bluetooth permission was refused | "Can't search for monitors", "Bluetooth permission denied. ..." and "Open Settings" | `src/device/bleTransport.ts:1023` "'Bluetooth permission denied'"<br>`src/app/connect.tsx:247` "Open Settings" | not run |

Flows:

**Add a new monitor**
1. The strip at the top reads "Find the monitor", "Set up the battery". `src/app/connect.tsx:223` "['Find the monitor', 'Set up the battery']"
2. Turn the ignition on once and wait for a card. `src/app/connect.tsx:229` "Turn the ignition on once so the monitor wakes up"
3. Tap "Connect". Any other connected monitor is disconnected first. `src/state/store.ts:2082` "await get().disconnect();"
4. The monitor is stored on the phone and its clock is set. `src/state/store.ts:2192` "await DB.upsertDevice({"<br>`src/state/store.ts:2409` "await transport.sendCommand(Command.SetTime"
5. Battery setup opens. If you leave it, the monitor stays stored with no vehicle. `src/app/connect.tsx:129` "vehicleId ?? null"<br>`src/state/store.ts:2194` "vehicle_id: vehicleId,"
6. Nothing found: tap "Scan again". `src/app/connect.tsx:271` "Scan again"

Run? not run

**Replace the monitor on a vehicle**
1. On the vehicle page, "Manage this vehicle", "Replaced the monitor". The dialog "Replaced the monitor?" says what is kept and that the health reading starts over. Buttons: "Cancel", "Find a monitor". `src/app/vehicle/[id].tsx:1091` "Replaced the monitor?"<br>`src/app/vehicle/[id].tsx:1094` "Reset: the health reading starts over"<br>`src/app/vehicle/[id].tsx:1097` "text: 'Cancel', style: 'cancel'"
2. Tap "Find a monitor", then "Connect" on the new one. The old monitor is unpaired only after the new one has connected, and only if it is a different one. `src/app/connect.tsx:161` "await DB.retireDevice(replacing);"
3. If the new monitor's firmware has WiFi: an alert "Report over WiFi too?" (or "This monitor already reports over WiFi") with "Not now" and "Set up WiFi". `src/app/connect.tsx:179` "'Report over WiFi too?'"<br>`src/app/connect.tsx:185` "text: 'Not now'"<br>`src/app/connect.tsx:190` "text: 'Set up WiFi'"
4. Otherwise you go back to the vehicle. The battery setup is not shown. `src/app/connect.tsx:199` "if (vehicleId) router.back();"

Run? not run

**Pair a board in Developer Mode**
1. Red text at the top says the board opens in the bench page, not battery setup. `src/app/connect.tsx:226` "the board you pick opens in the bench calibration screen"
2. Cards also show the board id and the signal in dBm. `src/ui/setup/MonitorCard.tsx:69` "monitorExpertLine(device)"
3. In the Simulator, simulated boards are listed. Nowhere else. `src/app/connect.tsx:87` "if (devMode && !BLE_AVAILABLE) {"
4. Tap "Connect". The bench page opens and no vehicle is created. `src/app/connect.tsx:146` "router.dismissTo('/developer');"

Run? not run

Needs hardware: every row except the iOS Simulator one, "Cancel", and the Developer Mode flow with simulated boards. "Empty" can be reached in the Simulator after 12 seconds, with the Bluetooth notice above it.

### Set up battery (title "Edit vehicle" for the vehicle form) - `src/app/commission.tsx`

Reach (a modal in every case):
1. New monitor: Vehicles tab, "Add a monitor", "Connect" on a monitor. `/commission?deviceId=...` replaces the search screen. Only when the search was not opened from a vehicle or from Developer Mode. `src/app/connect.tsx:200` "router.replace({ pathname: '/commission'"
2. Vehicles tab, tap a vehicle, "Edit" beside "Battery and monitor". `/commission?vehicleId=...` `src/app/vehicle/[id].tsx:1513` "pathname: '/commission', params: { vehicleId: vehicle.id }"<br>`src/ui/vehicle/BatteryAndMonitor.tsx:90` "onPress={onEdit}"
3. Vehicles tab, tap a vehicle, "Manage this vehicle", "Edit vehicle details". `/commission?vehicleId=...&step=vehicle` `src/app/vehicle/[id].tsx:2028` "Edit vehicle details"<br>`src/app/vehicle/[id].tsx:2030` "step: 'vehicle'"
4. Vehicles tab, tap a vehicle, "Manage this vehicle", "Replaced the battery". `/commission?vehicleId=...&replace=1` `src/app/vehicle/[id].tsx:2033` "Replaced the battery"<br>`src/app/vehicle/[id].tsx:2035` "replace: '1'"

Steps shown: a new vehicle has Vehicle, Battery, Details. An existing vehicle has Battery, Details. "Edit vehicle details" has one page. `src/app/commission.tsx:87` "['vehicle', 'battery', 'details']"<br>`src/app/commission.tsx:33` "vehicle: 'Vehicle', battery: 'Battery', details: 'Details'"

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | Finish all steps | The vehicle's page opens | `src/app/commission.tsx:432` "router.replace(`/vehicle/${vehicleId}`);" | not run |
| Success | Finish setup of a new vehicle, or of a vehicle's first battery, on a connected monitor whose firmware has WiFi | A page "Saved" with "Report over WiFi too?" (or "This monitor already reports over WiFi") and the buttons "Set up WiFi" and "Not now" | `src/app/commission.tsx:515` "Title>Saved"<br>`src/app/commission.tsx:517` "'Report over WiFi too?'"<br>`src/domain/wifiUplink.ts:272` "i.path === 'battery-replaced'" | not run |
| Success | Save "Edit vehicle details" | The form closes and you are back on the vehicle. No message. | `src/app/commission.tsx:447` "await DB.updateVehicle(existing.vehicle.id, {"<br>`src/app/commission.tsx:452` "router.back();" | not run |
| Cancel | Tap "Cancel" with nothing changed, or swipe the sheet down | The form closes at once | `src/app/commission.tsx:473` "if (!guarded) { router.back(); return; }"<br>`src/app/commission.tsx:486` "fontSize: 17 }}>Cancel" | not run |
| Cancel | Change any field or scan a code, then tap "Cancel" | "Discard setup?" with "Keep editing" and "Discard". Swiping the sheet down no longer works. | `src/app/commission.tsx:475` "Discard setup?"<br>`src/app/commission.tsx:476` "Keep editing"<br>`src/app/commission.tsx:477` "text: 'Discard'"<br>`src/app/commission.tsx:481` "gestureEnabled: !guarded" | not run |
| Error | The monitor already belongs to another vehicle in the list | Alert "That monitor is on another vehicle". It says to archive the other vehicle first. The form stays open. | `src/app/commission.tsx:315` "That monitor is on another vehicle"<br>`src/app/commission.tsx:318` "If you have physically moved it, archive" | not run |
| Error | Saving to the phone fails | Alert "Could not save" with the reason. The form stays open. | `src/app/commission.tsx:434` "Alert.alert('Could not save'" | not run |
| Error | The monitor is connected but refuses the battery details | Alert "Saved locally": saved on this phone, not on the monitor. The flow then carries on. | `src/app/commission.tsx:405` "Saved locally" | not run |
| Error | "Replaced the battery" and the last download from the monitor fails | Alert "Could not download the old battery's latest starts". The replacement is still saved. | `src/app/commission.tsx:366` "Could not download the old battery's latest starts" | not run |
| Empty | No name typed | The vehicle is saved as "My vehicle" | `src/app/commission.tsx:281` "name: name.trim()" | not run |
| Empty | A group size or car make that matches nothing | The list under the search box is blank. No text says so. | `src/app/commission.tsx:266` "searchGroups(groupQuery).slice(0, 8)"<br>`src/app/commission.tsx:615` "Search group size or car make" | not run |
| Empty | No CCA and no group size given | The save is allowed and no rating is stored | `src/app/commission.tsx:336` "rated_cca: rating.rated_cca"<br>`src/app/commission.tsx:549` "'Save' : 'Finish setup'" | not run |
| Disconnected | No Bluetooth link to this vehicle's monitor | The form works and saves on the phone. The monitor is not written to, and no message says so. The details are written on a later connection. | `src/app/commission.tsx:392` "if (transport && activeDeviceId === deviceId) {"<br>`src/state/store.ts:2464` "await writeBackBattery(transport, info.deviceId" | not run |
| Disconnected | Phone offline, after a scan | The code lookup ends with no text, and the fields stay as they are | `src/app/commission.tsx:248` "a failed lookup is not a failed commissioning"<br>`src/lib/barcodeLookup.ts:147` "fall through to the network" | not run |
| Loading | After a scan | "Looking this code up..." | `src/app/commission.tsx:599` "Looking this code up" | not run |
| Loading | While saving | The save button shows a spinner | `src/app/commission.tsx:549` "loading={saving}" | not run |

Flows:

**Set up a new vehicle and battery**
1. "Which vehicle?": fill in Name, Make, Model, Year. All are optional. Tap "Next". `src/app/commission.tsx:562` "'Vehicle details' : 'Which vehicle?'"<br>`src/app/commission.tsx:564` "Daily driver"<br>`src/app/commission.tsx:547` "onPress={() => setStep(next)}"
2. "Which battery?": tap "Scan the battery label", or pick a group size, or tap "Enter details myself". The last one shows only before a scan or a pick. `src/app/commission.tsx:574` "'New battery' : 'Which battery?'"<br>`src/app/commission.tsx:575` "onPress={openScanner}"<br>`src/app/commission.tsx:650` "{!group && !scan ? ("<br>`src/app/commission.tsx:651` "Enter details myself"
3. "Battery details": choose the type (Flooded, AGM, EFB, Gel), type "Cold cranking amps (CCA)", and choose the month and year it was installed. `src/app/commission.tsx:658` "Battery details"<br>`src/app/commission.tsx:35` "[Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB"<br>`src/app/commission.tsx:686` "Cold cranking amps (CCA)"<br>`src/app/commission.tsx:702` "When was it installed?"
4. A line under the CCA says where the figure came from: the label, typed in, a group-size middle value, or a product listing. `src/app/commission.tsx:693` "ccaSourceText(cca ? ccaField.source"<br>`src/domain/batteryCatalog.ts:169` "From the label."
5. "More details" holds the rating standard, where the CCA came from, "Capacity (Ah)" and "Brand (optional)". `src/app/commission.tsx:752` "More details"<br>`src/app/commission.tsx:765` "Where the CCA figure came from"<br>`src/app/commission.tsx:770` "Capacity (Ah)"<br>`src/app/commission.tsx:781` "Brand (optional)"
6. "Back" returns to the step before and keeps every value. `src/app/commission.tsx:543` "onPress={() => setStep(back)}"
7. Tap "Finish setup". Written on the phone: the vehicle, its monitor, its battery. Engine starts already downloaded from this monitor with no battery are given to this battery. `src/app/commission.tsx:280` "await DB.createVehicle({"<br>`src/app/commission.tsx:322` "await DB.upsertDevice({ device_id: deviceId"<br>`src/app/commission.tsx:379` "await DB.createBattery({ ...payload"<br>`src/app/commission.tsx:387` "await DB.adoptOrphanCranks(deviceId, bid, null);"
8. Written to the monitor over Bluetooth, if it is connected: type, CCA, capacity, reserve capacity and install date. `src/app/commission.tsx:403` "await transport.writeConfig(next);"
9. This save starts no cloud sync. The only one in `src/app/commission.tsx` is for "Edit vehicle details". `src/app/commission.tsx:451` "pushToCloud?.()"

Run? not run

**Use a scanned code**
1. After "Use this" on the scan page, a card shows "Scanned code", the code, and what it means. `src/app/commission.tsx:581` "Scanned code"<br>`src/app/commission.tsx:583` "{scan.note}"
2. If you have entered this code before, the earlier values fill the empty fields, and the text says nothing was read off the label. `src/app/commission.tsx:590` "you have scanned this code before."<br>`src/app/commission.tsx:591` "here was read off the label."
3. If the code is found in a product list, empty fields are filled and a line says what came from the listing. `src/domain/productLookup.ts:118` "from the product listing. Confirm against the label."
4. A date in the code can be applied with "use this" under "When was it installed?". `src/app/commission.tsx:734` ">use this"

Run? not run

**Edit the battery**
1. Open with "Edit". The steps are Battery and Details, filled in. `src/app/commission.tsx:87` "['battery', 'details']"
2. Change values and tap "Save". The same battery record is updated. The monitor is written to if connected. `src/app/commission.tsx:377` "await DB.updateBattery(existing.battery.id, payload);"<br>`src/app/commission.tsx:403` "await transport.writeConfig(next);"

Run? not run

**Replace the battery**
1. Open with "Replaced the battery". The title is "New battery" and the battery fields start empty. `src/app/commission.tsx:574` "'New battery' : 'Which battery?'"<br>`src/app/commission.tsx:107` "isReplacing ? null : existing?.battery"
2. If the rating equals the old battery's: "Same rating as the battery you're replacing - check the new label". It does not block the save. `src/domain/configWriteBack.ts:126` "Same rating as the battery you're replacing"
3. Tap "Finish setup". If the monitor is connected, its latest starts are downloaded first so they stay with the old battery. `src/app/commission.tsx:363` "await useApp.getState().sync();"
4. The old battery is marked as removed and kept, its open health alerts are closed, and a new battery is added. `src/app/commission.tsx:375` "await DB.replaceBattery(vehicleId, payload);"<br>`src/db/index.ts:919` "UPDATE batteries SET removed_at = ?"<br>`src/db/index.ts:927` "kind IN ('soh_watch','soh_replace')"
5. There is no confirmation dialog before this. To back out, use "Cancel" before the last button. `src/app/commission.tsx:549` "onPress={save}"

Run? not run

**Edit vehicle details**
1. The title is "Edit vehicle". Change Name, Make, Model or Year and tap "Save". `src/app/commission.tsx:482` "title: 'Edit vehicle'"<br>`src/app/commission.tsx:545` "void saveVehicle()"
2. It is saved on the phone, then sent to the cloud. Nothing is written to the monitor. `src/app/commission.tsx:447` "await DB.updateVehicle(existing.vehicle.id, {"<br>`src/app/commission.tsx:451` "pushToCloud?.()"

Run? not run

**Answer the WiFi offer**
1. "Set up WiFi" opens `/wifi` on top of the vehicle page. `src/app/commission.tsx:500` "router.push({ pathname: '/wifi'"
2. "Not now" opens the vehicle page, and the vehicle page will not offer it again. `src/app/commission.tsx:529` "void wifiLater()"<br>`src/app/commission.tsx:506` "await dismissWifiPrompt(wifiOffer.deviceId)"

Run? not run

Needs hardware: entry 1, and every row that needs a connected monitor ("Saved locally", the failed download, the WiFi offer, the alert about another vehicle). Scanning needs a camera. Entries 2 to 4 and their rows can be reached in the Simulator with an account that has a vehicle.

### Scan battery label - `src/app/scan.tsx`

Reach:
1. Open battery setup (see "Set up battery"), go to the battery step, tap "Scan the battery label". `/scan`, a modal. This is the only entry point. `src/app/commission.tsx:251` "router.push('/scan');"<br>`src/app/commission.tsx:575` "onPress={openScanner}"

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | Point at a code that carries the group size, CCA or a date | "Scanned", a note, and "What we could read" with the group size, the rated CCA or a possible date | `src/app/scan.tsx:109` "Title>Scanned"<br>`src/app/scan.tsx:120` "What we could read"<br>`src/app/scan.tsx:127` "Possible date code:" | not run |
| Success | Point at a shop product code | "Scanned" and a note that it does not carry the specifications | `src/domain/batteryCatalog.ts:336` "That is a retail product code." | not run |
| Cancel | Tap "Enter by hand" on the camera, or "Cancel" on the result, or swipe down | Back to battery setup. Nothing is filled in. | `src/app/scan.tsx:103` "Enter by hand"<br>`src/app/scan.tsx:141` "onPress={() => router.back()}" | not run |
| Error | The camera fails to start | none in the code. Looked in `src/app/scan.tsx`: the camera view has no error handler. | `src/app/scan.tsx:79` "CameraView" | not run |
| Empty | A code is read but holds nothing useful | "Scanned successfully, but the code does not encode the battery specifications. ..." and no "What we could read" card | `src/domain/batteryCatalog.ts:362` "Scanned successfully, but the code does not encode"<br>`src/app/scan.tsx:118` "reading.groupSize" | not run |
| Empty | No code in view | The camera stays on with "Point at the barcode on the battery". There is no time limit. | `src/app/scan.tsx:98` "Point at the barcode on the battery" | not run |
| Disconnected | Phone offline, or no monitor connected | none in the code: reading a code happens on the phone. The product lookup runs later, on the battery step. Looked in `src/app/scan.tsx`. | `src/app/scan.tsx:66` "setReading(interpretBarcode(data, type));" | not run |
| Loading | While camera access is checked | "Checking camera access..." | `src/app/scan.tsx:39` "Checking camera access" | not run |
| Permission denied | Camera not allowed yet | "Camera access needed", why, "Allow camera", and "Enter details by hand instead" | `src/app/scan.tsx:46` "Camera access needed"<br>`src/app/scan.tsx:54` "'Allow camera'"<br>`src/app/scan.tsx:56` "Enter details by hand instead" | not run |
| Permission denied | Camera refused earlier | The same page, but the button reads "Open Settings to allow the camera". After allowing it there, the camera opens when you come back. | `src/app/scan.tsx:54` "'Open Settings to allow the camera'"<br>`src/app/scan.tsx:29` "void getPermission();" | not run |

Flows:

**Scan a label**
1. Point at the code. The phone vibrates and the camera stops at the first code. `src/app/scan.tsx:65` "Haptics.notificationAsync("<br>`src/app/scan.tsx:64` "locked.current = true;"
2. "Details" shows the code and its type. `src/app/scan.tsx:114` "Code ({reading.symbology})"
3. "Use this" goes back to battery setup and fills in what was read. `src/app/scan.tsx:139` "onPress={accept}"<br>`src/app/scan.tsx:70` "deliverScan(reading)"
4. "Scan again" opens the camera again. "Cancel" goes back with nothing filled in. `src/app/scan.tsx:140` "setReading(null);"<br>`src/app/scan.tsx:141` "onPress={() => router.back()}"
5. Nothing is saved here. No photo leaves the phone. A shop product code is sent to a public product list. `src/app/scan.tsx:50` "No photo leaves the phone."<br>`src/app/scan.tsx:49` "it is sent to a public product database"

Run? not run

Needs hardware: every row that needs a real code in front of a camera. "Permission denied" and "Cancel" in the Simulator: unknown.

## The monitor

### Monitor firmware - `src/app/firmware.tsx`

Reach:
1. Open the app. On the "Vehicles" tab, tap the vehicle. `src/app/(tabs)/_layout.tsx:85` "tabBarLabel: 'Vehicles'"
2. Scroll to "Battery and monitor". `src/ui/vehicle/BatteryAndMonitor.tsx:88` "Battery and monitor"
3. Tap the "Monitor firmware" line. It is there only when the phone knows the board's version. `src/ui/vehicle/BatteryAndMonitor.tsx:75` "Monitor firmware"<br>`src/ui/vehicle/BatteryAndMonitor.tsx:72` "const firmwareRow = firmware ? ("
4. Or tap the "Update" pill beside "v... is available". It is there only when a newer version was found. `src/ui/vehicle/BatteryAndMonitor.tsx:82` "Pill label="<br>`src/ui/vehicle/BatteryAndMonitor.tsx:83` "is available"

Route: `/firmware?deviceId=...`. It is a push titled "Monitor firmware". Both taps use the same single entry point. `src/app/vehicle/[id].tsx:1515` "router.push({ pathname: '/firmware'"<br>`src/app/firmware.tsx:141` "title: 'Monitor firmware'"

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | Open the page for a board | "This monitor": installed version, device id, vehicle, build and update channel | `src/app/firmware.tsx:328` "This monitor"<br>`src/app/firmware.tsx:335` "Installed"<br>`src/app/firmware.tsx:337` "Fitted to"<br>`src/app/firmware.tsx:342` "'4 MB build (no WiFi)'"<br>`src/app/firmware.tsx:345` "Update channel" | not run |
| Success | The board already has the newest version | "v... is the newest published build, and it is already on this monitor." No install card | `src/app/firmware.tsx:376` "is the newest published build, and it is already on this"<br>`src/app/firmware.tsx:415` "check?.state === 'available' ? (" | not run |
| Success | A newer version exists and the board is connected | The version, its size, date and notes, then "Installing it" with "Expect two to four minutes." and "Install update" | `src/app/firmware.tsx:362` "v{check.latest.version}"<br>`src/app/firmware.tsx:417` "Installing it"<br>`src/app/firmware.tsx:510` "is ready to install over Bluetooth"<br>`src/app/firmware.tsx:514` "Expect two to four minutes."<br>`src/app/firmware.tsx:520` "Install update" | not run |
| Success | The update finishes and the board comes back on the new version | "Updated. The monitor is running v...", "Reconnected and read the version back". The page then checks again by itself, and the install card closes when the check says the board is up to date | `src/app/firmware.tsx:441` "Updated. The monitor is running v"<br>`src/app/firmware.tsx:442` "Reconnected and read the version back from the board"<br>`src/app/firmware.tsx:311` "await load();"<br>`src/app/firmware.tsx:415` "check?.state === 'available' ? (" | not run |
| Cancel | During an install | none in the code: there is no Cancel button. The text says stopping costs only the transfer. Leaving the screen does not send a stop | `src/app/firmware.tsx:253` "await transport.installFirmware(image, rel.crc32, {"<br>`src/app/firmware.tsx:430` "so stopping now"<br>`src/app/firmware.tsx:431` "costs the transfer and nothing else." | not run |
| Error | The release list cannot be read | "Could not check for updates.", the reason, and that this is not the same as being up to date | `src/app/firmware.tsx:400` "Could not check for updates."<br>`src/app/firmware.tsx:403` "This is not the same as being up to date"<br>`src/lib/firmwareUpdate.ts:175` "could not reach the release list" | not run |
| Error | The board is connected but its build cannot be read | "Could not check for updates." with "could not read which firmware build this monitor runs" | `src/app/firmware.tsx:177` "could not read which firmware build this monitor runs (" | not run |
| Error | The board has a build this app does not know | "Could not check for updates." and that no update is offered. Channel reads "none (unknown build)" | `src/lib/firmwareUpdate.ts:169` "this monitor reports a firmware build this app does not know"<br>`src/app/firmware.tsx:345` "'none (unknown build)'" | not run |
| Error | The newer version does not fit the board | "An update exists but does not fit this monitor." with both sizes. No install card | `src/app/firmware.tsx:393` "An update exists but does not fit this monitor."<br>`src/lib/firmwareUpdate.ts:229` "bytes, larger than this monitor" | not run |
| Error | The firmware is too old to update by Bluetooth | "This monitor's firmware is too old to update over the air." and to flash it once over USB. No install button | `src/app/firmware.tsx:487` "firmware is too old to update over the air."<br>`src/app/firmware.tsx:496` "Flash it once over USB and later updates can go wirelessly."<br>`src/app/firmware.tsx:484` "canOta === false ? (" | not run |
| Error | The release has no usable checksum | "This release was published without a usable checksum, so it cannot be verified. Install it over USB." No install button | `src/app/firmware.tsx:501` "!hasVerifiableCrc(check.latest) ? ("<br>`src/lib/firmwareUpdate.ts:245` "This release was published without a usable checksum" | not run |
| Error | Tap "Install update" while another board is connected | An alert "Wrong monitor connected" that names both boards. Nothing is sent | `src/app/firmware.tsx:231` "'Wrong monitor connected' : 'Cannot install yet'"<br>`src/app/firmware.tsx:97` "This page is describing" | not run |
| Error | Tap "Install update" before the phone knows which board it is on | An alert "Cannot install yet". Nothing is sent | `src/app/firmware.tsx:94` "The phone does not know which monitor it is connected to" | not run |
| Error | The build cannot be read at the moment of install | An alert "Cannot install yet" with the reason. Nothing is sent | `src/app/firmware.tsx:240` "Could not read which firmware build this monitor runs" | not run |
| Error | The connected board's build is not the one the release is for | An alert "Cannot install": "This update was looked up for ..." Nothing is sent | `src/app/firmware.tsx:245` "Alert.alert('Cannot install', wrongBuild);"<br>`src/lib/firmwareUpdate.ts:216` "This update was looked up for"<br>`src/lib/firmwareUpdate.ts:220` "does not fit this monitor's firmware slot" | not run |
| Error | The download fails or is short | Red text: "Download failed (...)" or "Downloaded N bytes, expected M.", then "The monitor is untouched" and "Try again" | `src/lib/firmwareUpdate.ts:284` "Download failed ("<br>`src/lib/firmwareUpdate.ts:289` "Downloaded"<br>`src/app/firmware.tsx:476` "The monitor is untouched"<br>`src/app/firmware.tsx:481` "Try again" | not run |
| Error | The downloaded file is damaged | "The downloaded firmware does not match its published checksum." Nothing was sent to the board | `src/domain/otaTransfer.ts:119` "The downloaded firmware does not match its published" | not run |
| Error | The board refuses or stops taking data during the transfer | "The monitor rejected the update.", "The monitor stopped accepting data at N of M bytes." or "The monitor stopped reporting its progress", with how far it got | `src/domain/otaTransfer.ts:150` "'The monitor rejected the update.'"<br>`src/domain/otaTransfer.ts:165` "The monitor stopped accepting data at"<br>`src/domain/otaTransfer.ts:144` "'The monitor stopped reporting its progress'"<br>`src/domain/otaTransfer.ts:209` "bytes reached the monitor."<br>`src/app/firmware.tsx:257` "e.at} of" | not run |
| Error | The board comes back on the old version | "The monitor came back on v... " and that it restored the previous one by itself, with "Try again" | `src/app/firmware.tsx:452` "The monitor came back on v{install.version}"<br>`src/app/firmware.tsx:455` "The new firmware transferred and verified, but did not"<br>`src/app/firmware.tsx:461` "Try again" | not run |
| Error | The board does not come back after the update | "The update was sent and verified, but the monitor has not come back on Bluetooth yet." Move closer and reopen the page. No button | `src/app/firmware.tsx:294` "The update was sent and verified, but the monitor has not"<br>`src/app/firmware.tsx:468` "The transfer finished and passed its checksum." | not run |
| Empty | No firmware was ever published on that channel | "No firmware has been published yet." | `src/app/firmware.tsx:381` "No firmware has been published yet." | not run |
| Empty | The page was opened with no device id, or one this phone does not know (by link; the taps in the app always pass one) | "No monitor was specified, so there is nothing to report here." | `src/app/firmware.tsx:349` "No monitor was specified, so there is nothing to report" | not run |
| Empty | The board never reported a version that can be read | "This monitor has not reported a version we can read" and to connect once | `src/app/firmware.tsx:386` "This monitor has not reported a version we can read" | not run |
| Disconnected | No Bluetooth link, page opened | The stored version still shows and the release check still runs. Build reads "not known until the monitor is connected", unless it was read earlier in this session. With an update: "Connect to the monitor to install this update." | `src/app/firmware.tsx:341` "'not known until the monitor is connected'"<br>`src/app/firmware.tsx:163` "knownBoardWifi(d.device_id)?.link"<br>`src/app/firmware.tsx:500` "Connect to the monitor to install this update." | not run |
| Disconnected | The link drops during the transfer | Red text with the Bluetooth error, "The monitor is untouched" and "Try again" | `src/app/firmware.tsx:258` "setInstall({ phase: 'failed', message:"<br>`src/app/firmware.tsx:474` "{install.message}"<br>`src/app/firmware.tsx:476` "The monitor is untouched" | not run |
| Disconnected | Phone offline | "Could not check for updates." with the reason. Offline after the check, an install fails at the download | `src/app/firmware.tsx:400` "Could not check for updates."<br>`src/lib/firmwareUpdate.ts:283` "const res = await fetch(url);" | not run |
| Loading | The first check | "Checking..." under "Latest published". "Check again" is greyed out while a check runs | `src/app/firmware.tsx:359` "Checking"<br>`src/app/firmware.tsx:411` "Check again" | not run |
| Loading | The image is downloading | "Downloading v..." with no percentage | `src/app/firmware.tsx:420` "Downloading v{check.latest.version}" | not run |
| Loading | The image is going to the board | "Sending to the monitor" with a percentage, a bar, the speed and time left ("Starting..." at first), and "stay on this screen" | `src/app/firmware.tsx:424` "Sending to the monitor"<br>`src/app/firmware.tsx:426` "ProgressBar fraction={install.sent / install.total}"<br>`src/app/firmware.tsx:52` "return 'Starting"<br>`src/app/firmware.tsx:57` "(rate / 1024).toFixed(1)"<br>`src/app/firmware.tsx:429` "Keep the phone near the monitor and stay on this screen." | not run |
| Loading | The board is restarting | "Sent and verified. Waiting for the monitor to restart..." The app tries up to six times, 4 to 6 seconds apart | `src/app/firmware.tsx:436` "Sent and verified. Waiting for the monitor to restart"<br>`src/app/firmware.tsx:285` "attempt === 0 ? 6000 : 4000"<br>`src/app/firmware.tsx:284` "attempt < 6 && !info" | not run |
| Confirm | Tap "Install update" | none in the code: the install starts at once, with no dialog (the only alerts are refusals) | `src/app/firmware.tsx:520` "onPress={() => void runInstall(check.latest)}" | not run |

Flows:

Update the board
1. Connect to the board, then open this page from its vehicle. `src/app/vehicle/[id].tsx:1515` "params: { deviceId: device?.device_id"
2. Read "Latest published". If nothing newer exists there is no install card. "Check again" repeats the check. `src/app/firmware.tsx:356` "Latest published"<br>`src/app/firmware.tsx:411` "Check again"
3. Tap "Install update". There is no confirmation. The app first checks the checksum, that this is the right board, and that the build matches. A refusal is an alert and nothing is sent. `src/app/firmware.tsx:228` "if (!hasVerifiableCrc(rel))"<br>`src/app/firmware.tsx:229` "installRefusal(device, activeDeviceId, vehicleName)"<br>`src/app/firmware.tsx:243` "buildRefusal(liveLink, build.channel, rel)"
4. The image is downloaded from the cloud and its size is checked. `src/app/firmware.tsx:251` "const image = await downloadFirmware(rel);"<br>`src/lib/firmwareUpdate.ts:288` "if (buf.length !== rel.size_bytes) {"
5. The image is sent to the board in small pieces. The app asks the board every 32 pieces how far it is, and resends what was lost. `src/domain/otaTransfer.ts:48` "OTA_CHUNK_BYTES = 240"<br>`src/domain/otaTransfer.ts:58` "OTA_RESYNC_EVERY = 32"<br>`src/domain/otaTransfer.ts:157` "if (st.received < sent) sent = st.received;"
6. The app tells the board to finish, and the board restarts. A Bluetooth error at this moment is expected and is not shown. `src/device/bleTransport.ts:839` "await this.sendCommand(Command.OtaFinish);"<br>`src/device/bleTransport.ts:841` "expected: the board restarted into the new image"
7. The app reconnects by itself, up to six tries, and reads the version. `src/app/firmware.tsx:287` "await reconnectIfIdle();"<br>`src/app/firmware.tsx:289` "info = await t.readInfo();"
8. The result is "Updated.", "came back on v..." or "has not come back on Bluetooth yet". `src/app/firmware.tsx:299` "info.firmware === rel.version"<br>`src/app/firmware.tsx:301` "{ phase: 'verified', version: info.firmware }"<br>`src/app/firmware.tsx:302` "{ phase: 'reverted', version: info.firmware }"<br>`src/app/firmware.tsx:293` "phase: 'unconfirmed'"
9. Written: the image on the board; on the phone, the new version when it reconnects and one entry in "Problems & events". This page itself writes nothing to the cloud. `src/state/store.ts:2192` "await DB.upsertDevice({"<br>`src/app/firmware.tsx:307` "code: 'ota.verified'"<br>`src/app/firmware.tsx:309` "code: 'ota.reverted'"<br>`src/app/firmware.tsx:259` "code: 'ota.failed'"

Run? not run

Recover from an interrupted transfer
1. During "Sending to the monitor", walk away or switch the board off. `src/app/firmware.tsx:424` "Sending to the monitor"
2. The card turns to red text, with "The monitor is untouched" and "Try again". The board keeps its old firmware. `src/app/firmware.tsx:476` "a partial transfer only ever reaches the spare"<br>`src/app/firmware.tsx:477` "the boot pointer was never moved. Safe to try again."
3. Wait for the board to reconnect. The page checks again when the link returns. `src/app/firmware.tsx:192` "installPhase.current === 'failed') void load();"<br>`src/state/store.ts:2157` "scheduleReconnect();"
4. Tap "Try again". It starts from the first byte and repeats every check. `src/app/firmware.tsx:481` "onPress={() => void runInstall(check.latest)}"<br>`src/app/firmware.tsx:252` "phase: 'sending', sent: 0"
5. The failure is listed in "Problems & events" under Firmware. `src/app/firmware.tsx:260` "Firmware update to"

Run? not run

Needs hardware: the version, release and "Connect to the monitor" rows can be reached in the Simulator with a signed-in account that has a vehicle and a board. Everything from "Install update" on needs a real board over Bluetooth. A simulated board accepts the transfer, but it has no vehicle, so this page can only be opened for it by link (unknown if that works), and it always comes back as 0.7.0, which ends in the "came back on" text for any other version. `src/device/simTransport.ts:308` "async supportsOta(): Promise"<br>`src/device/simTransport.ts:398` "this.pendingFirmwareVersion ?? '0.7.0'"

### WiFi - `src/app/wifi.tsx`

Reach (a push in every case, `/wifi?deviceId=...`):
1. Vehicle page, "Set up" on the card "WiFi reporting is available for this monitor". Only while connected, for a monitor whose firmware has WiFi, not set up yet, and not dismissed. `src/app/vehicle/[id].tsx:1396` "router.push({ pathname: '/wifi'"<br>`src/app/vehicle/[id].tsx:1391` "WiFi reporting is available for this monitor"<br>`src/domain/wifiUplink.ts:292` "i.bleLive && i.hasWifi && !i.configured"
2. Vehicle page, "WiFi setup". Only while connected to a monitor whose firmware has WiFi. `src/app/vehicle/[id].tsx:1521` "router.push({ pathname: '/wifi'"<br>`src/ui/vehicle/LiveActions.tsx:19` "WiFi setup"
3. Live diagnostics, the row "WiFi setup". Same condition. `src/app/diagnostics.tsx:974` "router.push({ pathname: '/wifi'"<br>`src/app/diagnostics.tsx:976` "WiFi setup"
4. After battery setup, "Set up WiFi". `src/app/commission.tsx:500` "router.push({ pathname: '/wifi'"
5. After "Replaced the monitor", "Set up WiFi". `src/app/connect.tsx:192` "router.push({ pathname: '/wifi'"

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | The monitor has sent a snapshot over WiFi | "WiFi on this monitor" with "Working", the network, the last attempt, the signal, the last success and the next check-in | `src/app/wifi.tsx:246` "WiFi on this monitor"<br>`src/app/wifi.tsx:248` "'Working'"<br>`src/app/wifi.tsx:260` "Last success"<br>`src/app/wifi.tsx:262` "Next check-in" | not run |
| Success | Tap "Connect" with the right password | "Connected. The monitor sent a snapshot to the cloud." | `src/lib/wifiSetup.ts:114` "Connected. The monitor sent a snapshot to the cloud." | not run |
| Cancel | Tap "Forget WiFi", then "Cancel" | The dialog closes and nothing changes | `src/app/wifi.tsx:177` "text: 'Cancel', style: 'cancel'" | not run |
| Error | Wrong password | "Wrong password (or the router refused the monitor)." | `src/domain/wifiUplink.ts:107` "Wrong password (or the router refused the monitor)." | not run |
| Error | The network is out of the monitor's range, or the name is wrong | "The monitor can't hear that network from where it is. ..." | `src/domain/wifiUplink.ts:106` "The monitor can't hear that network from where it is." | not run |
| Error | No result within 45 seconds | "The monitor did not finish its test within 45 s. ...", and that it keeps trying | `src/lib/wifiSetup.ts:126` "The monitor did not finish its test within"<br>`src/lib/wifiSetup.ts:34` "WIFI_TEST_TIMEOUT_MS = 45_000" | not run |
| Error | A name or password the monitor would refuse | Red text under the form, and nothing is sent. Example: "A WiFi password is 8 to 63 characters ...". | `src/app/wifi.tsx:138` "setFormError(e?.message ?? String(e)); return;"<br>`src/device/codec.ts:1348` "A WiFi password is 8 to 63 characters" | not run |
| Error | The phone is connected to a different monitor from the one this page was opened for | "A different monitor is connected", and nothing can be changed | `src/app/wifi.tsx:212` "A different monitor is connected" | not run |
| Error | The WiFi state cannot be read | "Could not read the monitor's WiFi state." with the reason | `src/app/wifi.tsx:232` "Could not read the monitor&apos;s WiFi state." | not run |
| Error | The cloud no longer accepts the monitor | "The cloud refused this monitor's token. Connect again below to give it a new one." | `src/app/wifi.tsx:266` "The cloud refused this monitor&apos;s token." | not run |
| Error | The monitor cannot scan | "The monitor could not scan just now ... Try again.", or "The monitor did not finish scanning in time. Try again." | `src/lib/wifiSetup.ts:320` "The monitor could not scan just now"<br>`src/lib/wifiSetup.ts:323` "The monitor did not finish scanning in time. Try again." | not run |
| Empty | WiFi not set up yet | "Not set up", the network reads "not set", and the form is titled "Set up". "Test again" and "Forget WiFi" are not shown. | `src/app/wifi.tsx:248` "'Not set up'"<br>`src/app/wifi.tsx:252` "'not set'"<br>`src/app/wifi.tsx:290` "'Change network' : 'Set up'"<br>`src/app/wifi.tsx:341` "{link.ssidSet" | not run |
| Empty | A scan finds nothing | "The monitor heard no networks from where it is." | `src/app/wifi.tsx:420` "The monitor heard no networks from where it is." | not run |
| Empty | The monitor's firmware has no WiFi | "This monitor's firmware has no WiFi" and what would be needed | `src/app/wifi.tsx:391` "This monitor&apos;s firmware has no WiFi" | not run |
| Disconnected | No Bluetooth link to the monitor | "Connect to the monitor first" and how. If the link drops while you are here, this replaces the page. | `src/app/wifi.tsx:199` "Connect to the monitor first"<br>`src/app/wifi.tsx:195` "if (!live) {" | not run |
| Disconnected | Phone offline, tap "Connect" | "Could not reach the cloud. Check the phone's internet connection and try again." Nothing is sent to the monitor. | `src/lib/deviceUplink.ts:100` "Could not reach the cloud. Check the phone's internet"<br>`src/lib/wifiSetup.ts:223` "stage: 'token'" | not run |
| Loading | On opening | "Asking the monitor about WiFi..." | `src/app/wifi.tsx:229` "Asking the monitor about WiFi" | not run |
| Loading | While setting up | A line that changes: checking the monitor, registering it with the cloud, sending the settings, waiting for the test | `src/app/wifi.tsx:336` "{progress.message}"<br>`src/lib/wifiSetup.ts:196` "Checking the monitor"<br>`src/lib/wifiSetup.ts:209` "Registering the monitor with the cloud"<br>`src/lib/wifiSetup.ts:233` "Sending the settings to the monitor" | not run |
| Confirm | Tap "Forget WiFi" | "Forget WiFi?" with "Cancel" and "Forget" | `src/app/wifi.tsx:173` "'Forget WiFi?'"<br>`src/app/wifi.tsx:179` "text: 'Forget'" | not run |

Flows:

**Set up WiFi, or change the network**
1. Under "Networks the monitor can see", tap "Scan". The list is what the monitor hears, not the phone. `src/app/wifi.tsx:275` "Networks the monitor can see"<br>`src/app/wifi.tsx:283` "onPress={() => void onScan()}"<br>`src/app/wifi.tsx:278` "This is what the MONITOR hears from the engine bay"
2. Tap a network, or type its name. For an open network the password field is replaced by a note. `src/app/wifi.tsx:296` "Tap a network above, or type a hidden one"<br>`src/app/wifi.tsx:323` "is an open network: no password."
3. A network that needs a username shows a warning, but "Connect" still works. `src/app/wifi.tsx:327` "which needs a username as well as a password."
4. Type the password and tap "Connect". It is disabled until there is a name. `src/app/wifi.tsx:334` "disabled={busy != null"
5. The cloud gives the monitor a new token, which cancels its old one. `src/lib/wifiSetup.ts:212` "token = await deps.mintToken(deviceId);"
6. If the cloud does not know the monitor yet, the app syncs once and tries again. `src/lib/wifiSetup.ts:215` "Saving the monitor to your account first"
7. The token, then the name and password, are sent to the monitor over Bluetooth. `src/lib/wifiSetup.ts:235` "Command.SetUplinkToken"<br>`src/lib/wifiSetup.ts:236` "Command.SetWifi"
8. The monitor tests the connection. The result appears under the form. `src/app/wifi.tsx:337` "OutcomeText outcome={outcome}"
9. The password field is emptied when "Connect" is tapped, so a second try needs it typed again. `src/app/wifi.tsx:141` "setPsk('');"
10. If the Bluetooth link drops during the test: "Lost touch with the monitor while it was testing ...". `src/lib/wifiSetup.ts:151` "Lost touch with the monitor while it was testing"

Run? not run

**Test again**
1. Tap "Test again". It is disabled until WiFi is set up. The monitor sends one snapshot now. `src/app/wifi.tsx:345` "disabled={busy != null"<br>`src/app/wifi.tsx:350` "Test again asks the monitor to post one snapshot now"
2. The result appears under the form above, in the same words as for "Connect". `src/app/wifi.tsx:163` "setOutcome(res);"

Run? not run

**Forget WiFi**
1. Tap "Forget WiFi". The dialog says the monitor erases the network name, the password and its cloud token, and switches its radio off. `src/app/wifi.tsx:174` "The monitor erases the network name, the password"
2. "Cancel" changes nothing. "Forget" sends the command over Bluetooth and reads the state again. `src/app/wifi.tsx:182` "board.sendCommand(Command.ForgetWifi)"<br>`src/app/wifi.tsx:183` "board.readWifiLink()"
3. No success message. The status changes to "Not set up". `src/app/wifi.tsx:248` "'Not set up'"
4. If sending fails while a status is already on screen, no error is shown. `src/app/wifi.tsx:230` "linkError && !link ? ("

Run? not run

Needs hardware: every row except "Connect to the monitor first". In the Simulator, Developer Mode lists simulated boards, and one of them has WiFi. No button leads from the Developer Mode page to this screen, so it would need the link `batterybuddy:///wifi`: unknown whether that works. `src/device/simTransport.ts:525` "scenario: 'healthy', wifi16: true"

### Live diagnostics - `src/app/diagnostics.tsx`

Reach:
1. Connect to the vehicle's monitor over Bluetooth. Open the "Vehicles" tab and tap the vehicle. `src/app/(tabs)/_layout.tsx:85` "tabBarLabel: 'Vehicles'"
2. Tap "Technical details". `src/app/vehicle/[id].tsx:1533` "Technical details"
3. Under "For testers", tap "Live diagnostics". The button is there only while this vehicle's monitor is connected. `src/app/vehicle/[id].tsx:1988` "For testers"<br>`src/app/vehicle/[id].tsx:2009` "{isLive ?"

Route: `/diagnostics`. No params: it always describes the connected board. It is a push titled "Live diagnostics". `src/app/_layout.tsx:180` "title: 'Live diagnostics'"
This is the only entry point in the code. `src/app/vehicle/[id].tsx:2009` "router.push('/diagnostics')"

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | "Live signal" card, top | A "Connected" pill, then live voltage, current and temperature that keep changing. A dash means the sensor gave no reading. "Board temperature trim" is below | `src/app/diagnostics.tsx:583` "Live signal"<br>`src/app/diagnostics.tsx:585` "connection.phase === 'ready' ? 'Connected'"<br>`src/app/diagnostics.tsx:594` "value={telemetry.volts?.toFixed(4)"<br>`src/app/diagnostics.tsx:601` "Board temperature trim"<br>`src/domain/statusExt.ts:67` "not reported (firmware before 0.47.0)" | not run |
| Success | "Live signal" card, charge figures | "Net charge since boot", "Device SoC (raw count)" and "App SoC", with a caption on how they differ and the offset caveat | `src/app/diagnostics.tsx:614` "Net charge since boot"<br>`src/app/diagnostics.tsx:617` "Device SoC (raw count)"<br>`src/app/diagnostics.tsx:619` "value={appFig.value} unit="<br>`src/app/diagnostics.tsx:624` "The app runs its own counter while connected"<br>`src/app/diagnostics.tsx:647` "{netChargeCaveat ?" | not run |
| Success | "Live signal" card, board health | "Device SOH (rated basis, ...)" with a percentage, or "not published". A note says it is for comparison only on firmware before 0.40 | `src/app/diagnostics.tsx:665` "Device SOH (rated basis, linear model)"<br>`src/app/diagnostics.tsx:671` "'not published'} />"<br>`src/app/diagnostics.tsx:674` "Shown for comparison only:" | not run |
| Success | "Live signal" card, counters and traces | Uptime, "Cranks recorded", "App count anchor", and two small charts for voltage and current | `src/app/diagnostics.tsx:709` "value={fmtUptime(telemetry.uptimeMs)}"<br>`src/app/diagnostics.tsx:715` "Cranks recorded"<br>`src/app/diagnostics.tsx:719` "App count anchor"<br>`src/app/diagnostics.tsx:725` "Terminal voltage (last {bufs.v.length} samples)" | not run |
| Success | "Estimators" part, charge | The car's state, "Coulomb counter" as anchored or "NOT anchored", and charge in and out for this trip | `src/app/diagnostics.tsx:744` "Estimators"<br>`src/app/diagnostics.tsx:750` "Car state (the board)"<br>`src/app/diagnostics.tsx:757` "'NOT anchored'"<br>`src/app/diagnostics.tsx:765` "Charge in, this trip"<br>`src/app/diagnostics.tsx:766` "Charge out, this trip" | not run |
| Success | "Estimators" part, resting voltage | "Open-circuit voltage" with its method, "Resting (the board)" counting toward 65 minutes, and the three window voltages | `src/app/diagnostics.tsx:773` "Open-circuit voltage"<br>`src/app/diagnostics.tsx:804` "Resting (the board)"<br>`src/app/diagnostics.tsx:805` ": 'not resting'} />"<br>`src/app/diagnostics.tsx:831` "raw.ocvV0?.toFixed(3)" | not run |
| Success | "Estimators" part, board condition | "Lifetime restarts" (with a warning above 3), "Board storage" and "Internal resistance" | `src/app/diagnostics.tsx:846` "Lifetime restarts"<br>`src/app/diagnostics.tsx:847` "{raw.reboots > 3 ? ("<br>`src/domain/storageHealth.ts:67` "'Board storage is healthy'"<br>`src/app/diagnostics.tsx:888` "Internal resistance"<br>`src/app/diagnostics.tsx:883` "The board measured R25 more than 20% above" | not run |
| Success | "Live signal" card, bottom | "Last reset" with its cause, "Up for", and flag tags that light up when set | `src/app/diagnostics.tsx:915` "Last reset"<br>`src/domain/resetReason.ts:37` "'software restart (OTA or command)'"<br>`src/app/diagnostics.tsx:921` "v={fmtUptime(status?.uptimeMs"<br>`src/app/diagnostics.tsx:144` "'ENGINE_RUNNING'" | not run |
| Success | "Device" card, identity | Device ID, firmware, hardware, flash size with what it means for WiFi, contract version, sample rate, and how many waveforms the board keeps | `src/app/diagnostics.tsx:956` "Device ID"<br>`src/app/diagnostics.tsx:957` "Firmware"<br>`src/app/diagnostics.tsx:972` "flashRowText(info.flashMb, wifiLink, wifiError)"<br>`src/app/diagnostics.tsx:979` "Contract version"<br>`src/app/diagnostics.tsx:986` "Waveforms kept on flash" | not run |
| Success | "Device" card, calibration | "Current zero" and "Battery rating on board", then "Calibration provenance" rows. Red text when the zero was never set, was forced, or the rating is missing | `src/app/diagnostics.tsx:998` "Current zero"<br>`src/app/diagnostics.tsx:1001` "'NEVER SET'} />"<br>`src/app/diagnostics.tsx:1000` "FORCED, not trusted"<br>`src/app/diagnostics.tsx:1003` ": 'NOT SET'} />"<br>`src/app/diagnostics.tsx:1018` "The monitor does not know the battery rating"<br>`src/app/diagnostics.tsx:1025` "Calibration provenance" | not run |
| Success | "Device" card, memory | Free heap, and on newer firmware the largest free block, the lowest heap this boot, and rows held before a time sync | `src/app/diagnostics.tsx:1043` "Free heap"<br>`src/app/diagnostics.tsx:1048` "Largest free block (last parked sample)"<br>`src/app/diagnostics.tsx:1051` "Lowest free heap this boot"<br>`src/app/diagnostics.tsx:1060` "Rows before time sync" | not run |
| Success | "Device" card on a board with the WiFi build | "WiFi setup" (opens the WiFi screen) and a "WiFi uplink" block: state, network, token, last result, counts, next attempt | `src/app/diagnostics.tsx:976` "WiFi setup"<br>`src/app/diagnostics.tsx:974` "router.push({ pathname: '/wifi'"<br>`src/app/diagnostics.tsx:1071` "WiFi uplink (GATT.WIFI)"<br>`src/app/diagnostics.tsx:1075` "Last result"<br>`src/domain/wifiUplink.ts:73` "return 'Not set up'" | not run |
| Success | "Last reset" card | The reason, what each task was doing, and "See every restart and problem". Older firmware says "This firmware does not report why it reset." A fault adds a red line | `src/app/diagnostics.tsx:1235` "v={d.title}"<br>`src/domain/crashReport.ts:150` "This firmware does not report why it reset"<br>`src/app/diagnostics.tsx:1245` "That reset was a fault, not a restart anyone asked for."<br>`src/app/diagnostics.tsx:1246` "See every restart and problem" | not run |
| Success | "Commands" card | Three buttons: "Force an open-circuit reading", "Zero the current channel" (or "Re-zero ..."), and "Reboot device" | `src/app/diagnostics.tsx:1106` "Force an open-circuit reading"<br>`src/app/diagnostics.tsx:1108` "'Re-zero the current channel' : 'Zero the current channel'"<br>`src/app/diagnostics.tsx:1119` "Reboot device" | not run |
| Success | Tap "Force an open-circuit reading" | No dialog and no result message. The command goes to the board at once | `src/app/diagnostics.tsx:1106` "void sendCommand(Command.ForceOcv)" | not run |
| Success | "Research tools" row | Closed: "Setup changes and reference temperatures", or how many setup changes are still open. Open: two forms | `src/app/diagnostics.tsx:112` "Research tools"<br>`src/app/diagnostics.tsx:119` "'Setup changes and reference temperatures'"<br>`src/app/diagnostics.tsx:117` "still open: current, charge and crank resistance from"<br>`src/app/diagnostics.tsx:1368` "Setup changes"<br>`src/app/diagnostics.tsx:1485` "Reference temperature" | not run |
| Success | "Simulator" card, only with a simulated board | Battery condition chips, "Start the engine", "+1 h", "+8 h", "+3 d" and a time scale | `src/app/diagnostics.tsx:1146` "{isSim ? ("<br>`src/app/diagnostics.tsx:1151` "This monitor is simulated."<br>`src/app/diagnostics.tsx:1173` "Start the engine"<br>`src/app/diagnostics.tsx:1181` "Time scale" | not run |
| Success | Connected to one board while another car's drive is recording | A note at the top that the other car's live data pauses | `src/ui/DriveElsewhereNote.tsx:35` "drive is still recording its route; its live data pauses" | not run |
| Cancel | Tap "Cancel" in the zero dialog | The dialog closes. Nothing is sent | `src/app/diagnostics.tsx:515` "{ text: 'Cancel', style: 'cancel' }" | not run |
| Cancel | Tap "Cancel" in "Restart the monitor?" | The dialog closes. Nothing is sent | `src/app/diagnostics.tsx:569` "{ text: 'Cancel', style: 'cancel' }" | not run |
| Cancel | Tap "Cancel" in "Retract this setup change?" | The entry stays as it is | `src/app/diagnostics.tsx:1352` "{ text: 'Cancel', style: 'cancel' }" | not run |
| Cancel | Tap "Cancel" in "Replace ...?" for a reference reading | "Not saved: the reading on record is unchanged." | `src/app/diagnostics.tsx:1473` "Not saved: the reading on record is unchanged." | not run |
| Error | Tap the zero button while the board temperature cannot be trusted | An alert "Zero refused" that starts "Fix the temperature sensor first". The same text is already under the button. Nothing is sent | `src/app/diagnostics.tsx:503` "Alert.alert('Zero refused', zeroBlock.message);"<br>`src/domain/diagnosticsView.ts:419` "Fix the temperature sensor first: a zero without"<br>`src/app/diagnostics.tsx:1112` "{zeroBlock ?" | not run |
| Error | Same, by cause | One of: sensor stuck, no temperature reading, record marked invalid, logged temperature frozen, or not checked yet | `src/domain/diagnosticsView.ts:440` "The board reports its temperature sensor stuck."<br>`src/domain/diagnosticsView.ts:441` "The board is not sending a temperature reading."<br>`src/domain/diagnosticsView.ts:443` "The temperature record is marked invalid now"<br>`src/domain/diagnosticsView.ts:444` "The newest logged temperatures have not moved for hours"<br>`src/domain/diagnosticsView.ts:442` "This phone has not yet checked the temperature record"<br>`src/domain/diagnosticsView.ts:445` "This phone has not yet checked the logged temperature" | not run |
| Error | The board refuses the zero | "Refused" (never zeroed before) or "Not changed" (already zeroed), with the possible reasons | `src/app/diagnostics.tsx:552` "Alert.alert('Refused', zeroBoardRefusalText("<br>`src/app/diagnostics.tsx:547` "Alert.alert('Not changed', zeroBoardRefusalText("<br>`src/domain/diagnosticsView.ts:460` "The stored zero is unchanged, so the board refused" | not run |
| Error | The zero command or the re-read fails | "Could not zero" with the raw reason | `src/app/diagnostics.tsx:555` "Alert.alert('Could not zero', e?.message" | not run |
| Error | The voltage wire is open | Red text: "Voltage reads exactly 0.0000 V while the monitor is powered" and where to probe | `src/app/diagnostics.tsx:697` "Voltage reads exactly 0.0000 V while the monitor is powered" | not run |
| Error | The app and the board disagree on the data format | "Could not decode the estimator state:" and advice to update the app. With an older good read on screen: "Showing the last estimator state that decoded" | `src/app/diagnostics.tsx:897` "Could not decode the estimator state:"<br>`src/app/diagnostics.tsx:906` "Showing the last estimator state that decoded" | not run |
| Error | The board's storage is full, or a save failed | "Board storage" in colour with the problem as its title | `src/domain/storageHealth.ts:60` "storage is too full to save a crank"<br>`src/domain/storageHealth.ts:51` "The board failed to write the last crank"<br>`src/domain/storageHealth.ts:48` "The board had no room to save the last crank" | not run |
| Error | The WiFi details cannot be read | The flash row says it "could not read the WiFi characteristic" | `src/app/diagnostics.tsx:161` "could not read the WiFi characteristic (" | not run |
| Error | Tap "Record setup change" with a bad entry | A red line under the button, such as "The end is before the start." or "The start is in the future." | `src/domain/diagnosticsView.ts:800` "The end is before the start."<br>`src/domain/diagnosticsView.ts:792` "The start is in the future."<br>`src/domain/diagnosticsView.ts:790` "Enter when it started, as YYYY-MM-DD HH:MM"<br>`src/domain/diagnosticsView.ts:805` "Say what changed: an"<br>`src/domain/diagnosticsView.ts:812` "A record of this kind already starts at that second." | not run |
| Error | Tap "Save reference reading" with a bad entry | A red line, such as "Enter the case temperature in °C, for example 23.5." | `src/domain/diagnosticsView.ts:887` "Enter the case temperature in °C, for example 23.5."<br>`src/domain/diagnosticsView.ts:884` "That time is in the future."<br>`src/domain/diagnosticsView.ts:888` "A battery case reads between" | not run |
| Error | Saving a form fails on the phone | "Could not record it:", "Could not end it:", "Could not retract it:" or "Could not save it:" with the reason | `src/app/diagnostics.tsx:1343` "Could not record it:"<br>`src/app/diagnostics.tsx:1363` "Could not end it:"<br>`src/app/diagnostics.tsx:1354` "Could not retract it:"<br>`src/app/diagnostics.tsx:1454` "Could not save it:" | not run |
| Empty | Connected, but no live frame yet | "Waiting for the first telemetry frame..." | `src/app/diagnostics.tsx:947` "Waiting for the first telemetry frame" | not run |
| Empty | A board that has never rested long enough | "Open-circuit voltage" reads "never captured", with an explanation of the 65 minutes | `src/app/diagnostics.tsx:776` ": 'never captured'} />"<br>`src/app/diagnostics.tsx:821` "The board runs its own rest timer and captures the reading" | not run |
| Empty | Firmware too old for the estimator data | "No estimator state: this firmware does not publish the characteristic (before 0.9.0)." | `src/app/diagnostics.tsx:895` "No estimator state: this firmware does not publish" | not run |
| Empty | No setup changes, or no reference readings | "No setup changes recorded for this monitor." and "Readings on record" at 0 | `src/app/diagnostics.tsx:1403` "No setup changes recorded for this monitor."<br>`src/app/diagnostics.tsx:1504` "Readings on record" | not run |
| Disconnected | The screen is open and the Bluetooth link is gone | One line replaces everything: "Not connected to a monitor. Connect from a vehicle screen to see live diagnostics." The app keeps trying to reconnect | `src/app/diagnostics.tsx:344` "if (!transport) {"<br>`src/app/diagnostics.tsx:348` "Not connected to a monitor. Connect from a vehicle screen"<br>`src/state/store.ts:2157` "scheduleReconnect();" | not run |
| Disconnected | Phone offline | No difference. This screen reads the board and the phone only | `src/app/diagnostics.tsx:238` "void transport.readInfo().then(setInfo)" | not run |
| Loading | The first seconds after opening | "Reading..." in the Device card and "Reading the estimator state..." in Live signal. "Last reset" reads "not read yet" | `src/app/diagnostics.tsx:1033` "Body dim>Reading"<br>`src/app/diagnostics.tsx:901` "Reading the estimator state"<br>`src/app/diagnostics.tsx:916` "reset ? reset.label : 'not read yet'" | not run |
| Confirm | Tap "Zero the current channel" | "Zero the current channel?" with "Cancel" and "Zero it". The text says nothing may flow through the shunt and to take the vehicle cable off the busbar first | `src/app/diagnostics.tsx:507` "'Zero the current channel?'"<br>`src/app/diagnostics.tsx:508` "Nothing may be flowing through the shunt."<br>`src/app/diagnostics.tsx:517` "text: 'Zero it'" | not run |
| Confirm | Tap "Reboot device" | "Restart the monitor?" and "It drops the connection for about 15 seconds." with "Cancel" and "Restart" | `src/app/diagnostics.tsx:80` "'Restart the monitor?'"<br>`src/app/diagnostics.tsx:81` "It drops the connection for about 15 seconds."<br>`src/app/diagnostics.tsx:570` "{ text: 'Restart', style: 'destructive'" | not run |
| Confirm | Tap "Retract" on a setup change | "Retract this setup change?" with "Cancel" and "Retract". It cannot be undone | `src/app/diagnostics.tsx:1349` "'Retract this setup change?'"<br>`src/app/diagnostics.tsx:1353` "{ text: 'Retract', style: 'destructive'" | not run |
| Confirm | Save a reference reading at a time that already has one | "Replace ... °C at ...?" with "Cancel" and "Replace" | `src/domain/diagnosticsView.ts:913` "prior.case_c}"<br>`src/app/diagnostics.tsx:1474` "{ text: 'Replace', style: 'destructive'" | not run |

Flows:

Zero the current channel
1. Take the vehicle cable off the busbar. The app cannot check this. `src/app/diagnostics.tsx:509` "disconnect the vehicle cable from its busbar first"
2. Tap "Zero the current channel". If the temperature is not trusted, "Zero refused" appears and the flow ends. `src/app/diagnostics.tsx:1110` "onPress={zeroCurrentChannel}"<br>`src/app/diagnostics.tsx:503` "Alert.alert('Zero refused', zeroBlock.message);"
3. In "Zero the current channel?" tap "Zero it". "Cancel" sends nothing. `src/app/diagnostics.tsx:517` "text: 'Zero it'"<br>`src/app/diagnostics.tsx:515` "{ text: 'Cancel', style: 'cancel' }"
4. The command goes to the board. After 1.5 seconds the app reads the board's settings again. `src/app/diagnostics.tsx:522` "await sendCommand(Command.ZeroCurrent);"<br>`src/app/diagnostics.tsx:525` "setTimeout(r, 1500)"
5. The outcome is an alert: "Zeroed", "Re-zeroed", "Not changed", "Refused" or "Could not zero". `src/app/diagnostics.tsx:535` "Alert.alert('Zeroed',"<br>`src/app/diagnostics.tsx:549` "Alert.alert('Re-zeroed'"<br>`src/app/diagnostics.tsx:552` "Alert.alert('Refused'"
6. The zero is stored on the board. The phone also saves a calibration record, except for a simulated board. `src/app/diagnostics.tsx:529` "await recordCalibrationAfterCommand(transport"<br>`src/lib/calibrationSnapshot.ts:24` "await DB.recordDeviceCalibration("

Run? not run

Restart the board
1. Tap "Reboot device". The dialog "Restart the monitor?" opens. `src/app/diagnostics.tsx:568` "Alert.alert(REBOOT_CONFIRM_TITLE, REBOOT_CONFIRM_BODY"
2. Tap "Restart". The command is sent and the link drops. "Cancel" sends nothing. `src/app/diagnostics.tsx:570` "void sendCommand(Command.Reboot);"
3. The screen changes to the "Not connected to a monitor" line until the app reconnects. `src/state/store.ts:346` "useApp.setState({ transport: null, telemetry: null });"<br>`src/app/diagnostics.tsx:348` "Not connected to a monitor."

Run? not run

Record a setup change
1. Open "Research tools". Pick "Ground test", "Wiring or install change", "Calibration step" or "Other". `src/domain/diagnosticsView.ts:737` "label: 'Ground test'"<br>`src/domain/diagnosticsView.ts:741` "label: 'Wiring or install change'"<br>`src/domain/diagnosticsView.ts:745` "label: 'Calibration step'"<br>`src/domain/diagnosticsView.ts:749` "kind: 'OTHER', label: 'Other'"
2. Enter the start, then pick "It has ended" (and enter the end) or "Still open". A calibration step has one time only. `src/app/diagnostics.tsx:1383` "label: 'It has ended'"<br>`src/app/diagnostics.tsx:1380` "{!spec.point ? ("
3. Add a note. It is required for "Other". `src/app/diagnostics.tsx:1395` "Note (required: what changed)"
4. Tap "Record setup change". A green "Recorded: ..." line appears, or a red reason. `src/app/diagnostics.tsx:1397` "Record setup change"<br>`src/app/diagnostics.tsx:1339` "Recorded:"
5. It is written on the phone only at this point. `src/app/diagnostics.tsx:1337` "await DB.upsertAnnotation(r.ok);"
6. An open entry gets "Mark ended now". It has no confirmation. Your own entries get "Retract", which asks first. `src/app/diagnostics.tsx:1410` "Mark ended now"<br>`src/app/diagnostics.tsx:1412` "variant="

Run? not run

Save a reference temperature
1. Open "Research tools". Enter when, and the "Case temperature", and pick how it was taken. `src/app/diagnostics.tsx:1495` "Case temperature (°C)"<br>`src/app/diagnostics.tsx:1497` "How it was taken"
2. Tap "Save reference reading". "Saved ... °C at ..." appears and the fields clear. `src/app/diagnostics.tsx:1500` "Save reference reading"<br>`src/app/diagnostics.tsx:1450` "row.case_c}"
3. If a reading exists at that exact moment, the "Replace" dialog opens first. `src/app/diagnostics.tsx:1470` "if (prior) {"<br>`src/app/diagnostics.tsx:1474` "{ text: 'Replace', style: 'destructive'"
4. It is written on the phone, and reaches the cloud on a later sync. `src/app/diagnostics.tsx:1449` "await DB.insertTempReference(row);"<br>`src/domain/diagnosticsView.ts:915` "replaces it, here and in the cloud on the next sync."

Run? not run

Drive the simulated board
1. With a simulated board connected, scroll to "Simulator". Pick a battery condition or tap "Start the engine". `src/app/diagnostics.tsx:1160` "setScenario(s); simSetScenario(s);"<br>`src/app/diagnostics.tsx:1173` "onPress={simStartEngine}"
2. Tap "+1 h", "+8 h" or "+3 d" to jump ahead. There is no confirmation. `src/app/diagnostics.tsx:1178` "onPress={() => simAdvanceHours(72)}"

Run? not run

Needs hardware: every row except "Disconnected" needs a connected board. In the iOS Simulator a simulated board can be connected through Developer Mode (see the next section), but this screen's only button is on a vehicle screen and a bench board has no vehicle. Opening it by link may work; unknown. With a simulated board these cannot be reached: a refused zero, a full or failed storage, a stuck temperature sensor, an open voltage wire, and a real reset cause. `src/app/connect.tsx:87` "if (devMode && !BLE_AVAILABLE) {"<br>`src/device/simTransport.ts:416` "The simulated board has no real amplifier offset"

### Developer Mode - Bench Only - `src/app/developer.tsx`

Reach:
1. Open the app and tap the "Settings" tab. `src/app/(tabs)/_layout.tsx:116` "tabBarLabel: 'Settings'"
2. Tap the "App version" line seven times, each tap within 1.5 seconds of the last. An alert says "Developer Mode unlocked". `src/app/(tabs)/settings.tsx:354` "App version"<br>`src/state/devMode.ts:12` "DEV_UNLOCK_TAPS = 7"<br>`src/state/devMode.ts:14` "DEV_TAP_WINDOW_MS = 1500"<br>`src/app/(tabs)/settings.tsx:352` "Alert.alert('Developer Mode unlocked'"
3. Scroll to the bottom and tap "Pair a board for bench calibration". The "Add a monitor" sheet opens and scans. `src/app/(tabs)/settings.tsx:422` "Pair a board for bench calibration"<br>`src/app/(tabs)/settings.tsx:423` "router.push({ pathname: '/connect'"<br>`src/app/_layout.tsx:176` "title: 'Add a monitor', presentation: 'modal'"
4. Tap "Connect" on a board in the list. The sheet closes and this screen opens. `src/ui/setup/MonitorCard.tsx:60` "Connect to"<br>`src/app/connect.tsx:146` "router.dismissTo('/developer');"

Route: `/developer`. No params: it always describes the connected board. It is a push. The title has a warning sign and the words "Developer Mode" and "Bench Only". `src/app/_layout.tsx:182` "Stack.Screen name="
Entry points:
- "Open with the connected board" in Settings. Only after the unlock, and only while a board is connected. `src/app/(tabs)/settings.tsx:425` "Open with the connected board"<br>`src/app/(tabs)/settings.tsx:426` "router.push('/developer')"<br>`src/app/(tabs)/settings.tsx:413` "{devMode ? ("<br>`src/app/(tabs)/settings.tsx:424` "{connected ? ("
- The "Add a monitor" sheet, when it was opened with `devMode=1`. `src/app/connect.tsx:144` "if (devMode) {"<br>`src/app/connect.tsx:146` "router.dismissTo('/developer');"
- The unlock lasts until the app is closed. The screen itself does not check for it. `src/app/(tabs)/settings.tsx:352` "until the app restarts."

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | Open it with a board connected | A top strip that never scrolls: live V, A, °C and SoC, the board's id, the link state, the firmware, and "Re-read config" | `src/app/developer.tsx:395` "LiveStrip connected={connected}"<br>`src/app/developer.tsx:716` "value={telemetry?.volts?.toFixed(3)}"<br>`src/app/developer.tsx:723` "Live, uptime"<br>`src/app/developer.tsx:412` "Re-read config" | not run |
| Success | Look at the "Calibration" panel | A red bench-only warning, then cards for voltage, shunt, self-current, ITC, board temperature, zero, crank history and reset. Each has "Now: ..." from the board | `src/app/developer.tsx:460` "Bench only - not for an installed car."<br>`src/app/developer.tsx:465` "Voltage calibration"<br>`src/app/developer.tsx:472` "Now: {current(Command.CalVolts)}" | not run |
| Success | Apply any calibration that the board accepts | About 1.5 seconds later a green "Last (time): field: old -> new" under the control, and the same lines in the terminal | `src/app/developer.tsx:180` "setTimeout(r, SETTLE_MS)"<br>`src/app/developer.tsx:187` "append({ line, detail: d.changed, tone: 'changed' }, cmd)"<br>`src/app/developer.tsx:377` "Last ({r.at}): {r.detail.join("<br>`src/domain/devCalibration.ts:121` "fmtField(k, a)} ->" | not run |
| Success | Type a command in the terminal and tap "Send" | The line, then the board's reply as the serial console prints it. An empty reply shows "(no output)" | `src/app/developer.tsx:690` "e.g. help, status, cal"<br>`src/app/developer.tsx:698` "dev-term-send"<br>`src/state/devConsole.ts:68` "'(no output)'" | not run |
| Success | Scroll up in the terminal while output arrives | A "Jump to latest" button | `src/app/developer.tsx:669` "Jump to latest" | not run |
| Success | Tap "Recover missing starts from the monitor" under "Crank history" | "Found N starts this phone didn't have; ..." or "Nothing missing." | `src/ui/RecoverStarts.tsx:44` "Recover missing starts from the monitor"<br>`src/domain/recoverStarts.ts:22` "this phone didn't have"<br>`src/domain/recoverStarts.ts:23` "'Nothing missing.'" | not run |
| Success | Connected to a simulated board | A note at the end of the panel: commands are echoed and terminal replies are canned | `src/app/developer.tsx:567` "Simulated board: calibration commands are echoed" | not run |
| Cancel | Tap "Cancel" in the temperature, reset or any of the three zero dialogs | The dialog closes. Nothing is sent | `src/app/developer.tsx:234` "{ text: 'Cancel', style: 'cancel' }"<br>`src/app/developer.tsx:243` "{ text: 'Cancel', style: 'cancel' }"<br>`src/app/developer.tsx:250` "{ text: 'Cancel', style: 'cancel' }"<br>`src/app/developer.tsx:268` "{ text: 'Cancel', style: 'cancel' }"<br>`src/app/developer.tsx:283` "{ text: 'Cancel', style: 'cancel' }" | not run |
| Error | Tap "Apply" with an empty or non-number field | An alert "Not a number". Nothing is sent | `src/app/developer.tsx:198` "Alert.alert('Not a number'" | not run |
| Error | Enter a board temperature below -45 or above 85 °C | An alert "Out of range". Nothing is sent | `src/app/developer.tsx:224` "Alert.alert('Out of range'"<br>`src/domain/devCalibration.ts:40` "{ min: -45, max: 85 }" | not run |
| Error | Use "Zero (no temperature needed)" or the bench override on firmware that is too old | An alert "Firmware too old" with "Nothing was sent." Needs 0.37.0 and 0.38.0 | `src/app/developer.tsx:257` "Alert.alert('Firmware too old'"<br>`src/domain/devCalibration.ts:18` "ZERO_NO_TEMP_FIRMWARE = '0.37.0'"<br>`src/domain/devCalibration.ts:20` "ZERO_BENCH_OVERRIDE_FIRMWARE = '0.38.0'" | not run |
| Error | Connect a board older than 0.36.0 | A red line in the strip: "This firmware does not handle calibration over BLE". The buttons still work and the command is sent | `src/app/developer.tsx:429` "This firmware does not handle calibration over BLE"<br>`src/domain/devCalibration.ts:16` "CAL_OVER_BLE_FIRMWARE = '0.36.0'" | not run |
| Error | The board refuses a value, or nothing moved | An amber "No change detected - ..." with the likely reasons for that command | `src/app/developer.tsx:186` "if (d.unchanged) append("<br>`src/domain/devCalibration.ts:136` "No change detected - check wiring or value:"<br>`src/domain/devCalibration.ts:141` "No change detected - refused: current is flowing" | not run |
| Error | The command or the re-read fails | A red "failed: ..." under the control and in the terminal | `src/app/developer.tsx:189` "e?.message ?? String(e)}" | not run |
| Error | The board refuses a terminal line (for example `zero force`) | The reply is marked "REFUSED by the board - not run" | `src/state/devConsole.ts:63` "REFUSED by the board - not run"<br>`src/app/developer.tsx:661` "the bulk exports are refused by the board." | not run |
| Error | A terminal reply is too long or has a gap | "TRUNCATED - ..." or "N frames missing - the reply has a gap" | `src/state/devConsole.ts:64` "TRUNCATED - output passed the board"<br>`src/state/devConsole.ts:65` "missing - the reply has a gap" | not run |
| Error | No terminal reply for 15 seconds | "No reply in 15 s." in the terminal. "Send" works again | `src/state/devConsole.ts:20` "CONSOLE_REPLY_TIMEOUT_MS = 15_000"<br>`src/state/devConsole.ts:100` "No reply in" | not run |
| Error | Send an empty line, one with an accent or emoji, or one over the limit | A red line above the input. Nothing is sent and the text stays | `src/device/consoleOut.ts:17` "'Type a command first.'"<br>`src/device/consoleOut.ts:23` "Only plain ASCII letters, digits, spaces and punctuation"<br>`src/device/consoleOut.ts:27` "the board takes at most" | not run |
| Error | A reconnect fails | "Could not connect:" with the reason, under the strip | `src/app/developer.tsx:423` "Could not connect:" | not run |
| Error | "Recover missing starts" cannot read the board | "Could not read the monitor's starts:" with the reason | `src/state/store.ts:1293` "Could not read the monitor's starts:" | not run |
| Empty | The terminal before any command | A grey paragraph that explains the terminal and what the board refuses | `src/app/developer.tsx:659` "Terminal: any serial-console command, run by the board" | not run |
| Disconnected | The link drops, or the screen is opened with no board | "Not connected" in the strip. Every "Apply", "Zero", "Reset all calibration" and "Send" is greyed out. Typed values stay | `src/app/developer.tsx:723` "'Not connected'}"<br>`src/app/developer.tsx:298` "const disabled = !connected"<br>`src/app/developer.tsx:698` "disabled={!connected" | not run |
| Disconnected | Same, after a board was paired in this session | "Reconnect ..." with the board's name, and "Pick a board". Before any pairing only "Connect a board" | `src/app/developer.tsx:417` "Reconnect"<br>`src/app/developer.tsx:406` "'Pick a board' : 'Connect a board'" | not run |
| Disconnected | "Recover missing starts" with no link | The button is greyed out and says to connect to the car's monitor | `src/domain/recoverStarts.ts:12` "monitor to recover starts: they are read from the monitor"<br>`src/ui/RecoverStarts.tsx:45` "disabled={why != null}" | not run |
| Disconnected | The link drops while a terminal reply is awaited | The waiting line goes away. No message about the lost reply is added | `src/state/devConsole.ts:129` "mine.off(); attached = null; abandonAwaiting();"<br>`src/state/devConsole.ts:76` "useDevConsole.setState({ awaiting: null });" | not run |
| Disconnected | Phone offline | No difference. Commands go over Bluetooth only | `src/app/developer.tsx:179` "await sendCommand(cmd, arg);" | not run |
| Loading | A calibration is running | "running..." beside "Calibration", a spinner on its button, everything else greyed out | `src/app/developer.tsx:441` "busy != null ?"<br>`src/app/developer.tsx:470` "loading={busy === Command.CalVolts}" | not run |
| Loading | A reconnect is running | The button reads "Connecting..." and cannot be tapped | `src/app/developer.tsx:418` "loading={linkBusy"<br>`src/app/developer.tsx:417` "label={linkBusy" | not run |
| Loading | Connected, no live frame yet | "Waiting for telemetry..." | `src/app/developer.tsx:723` "'Waiting for telemetry" | not run |
| Loading | A terminal reply is awaited | "Waiting for the reply to ..." above the input. "Send" and the calibration buttons are greyed out | `src/app/developer.tsx:679` "Waiting for the reply to"<br>`src/app/developer.tsx:298` "busy != null" | not run |
| Confirm | Tap "Apply" under "Board temperature calibration" | "Set the board temperature to N °C?" with "Cancel" and "Apply" | `src/app/developer.tsx:229` "Set the board temperature to"<br>`src/app/developer.tsx:235` "{ text: 'Apply', onPress:" | not run |
| Confirm | Tap "Zero" | "Zero the current channel?" with "Cancel" and "Zero" | `src/app/developer.tsx:247` "'Zero the current channel?'"<br>`src/app/developer.tsx:251` "{ text: 'Zero', onPress:" | not run |
| Confirm | Tap "Zero (no temperature needed)" | "Zero without a board temperature?" with "Cancel" and "Zero" | `src/app/developer.tsx:263` "'Zero without a board temperature?'"<br>`src/app/developer.tsx:269` "{ text: 'Zero', onPress:" | not run |
| Confirm | Tap "Bench override: zero with no shunt" | "Store a zero with no check at all?" with "Cancel" and "Store anyway" | `src/app/developer.tsx:279` "'Store a zero with no check at all?'"<br>`src/app/developer.tsx:284` "{ text: 'Store anyway', style: 'destructive'" | not run |
| Confirm | Tap "Reset all calibration" | "Reset all calibration?" with "Cancel" and "Reset" | `src/app/developer.tsx:239` "'Reset all calibration?'"<br>`src/app/developer.tsx:244` "{ text: 'Reset', style: 'destructive'" | not run |
| Confirm | Tap "Apply" for voltage, shunt, self-current or ITC | No dialog. The command is sent at once | `src/app/developer.tsx:204` "void run(Command.CalVolts"<br>`src/app/developer.tsx:208` "void run(Command.CalShunt"<br>`src/app/developer.tsx:212` "void run(Command.CalSelf"<br>`src/app/developer.tsx:216` "void run(Command.CalItc" | not run |

Flows:

Apply a calibration value (voltage, shunt, self-current, ITC)
1. Enter the number in its field. For shunt and self-current, set the switch under it if it applies. `src/app/developer.tsx:469` "dev-volts"<br>`src/app/developer.tsx:483` "Verified against a reference (known current"<br>`src/app/developer.tsx:495` "Bypass confirmed (the path test showed"
2. Tap "Apply". There is no confirmation and no Cancel. `src/app/developer.tsx:203` "num(volts, 'the applied voltage in volts')"
3. The app reads the board's settings, sends the command, waits 1.5 seconds and reads them again. `src/app/developer.tsx:176` "before = await transport.readConfig();"<br>`src/app/developer.tsx:179` "await sendCommand(cmd, arg);"<br>`src/app/developer.tsx:181` "const after = await transport.readConfig();"
4. The result is under the control: green for changed, amber for "No change detected", red for failed. `src/app/developer.tsx:374` "r.tone === 'changed' ? t.good"
5. The board stores the value. The phone saves a calibration record, except for a simulated board. Self-current is not reported back as a value. `src/app/developer.tsx:184` "await recordCalibrationAfterCommand("<br>`src/lib/calibrationSnapshot.ts:21` "transport.kind === 'sim') return;"<br>`src/app/developer.tsx:496` "(the value itself is not reported back)"

Run? not run

Calibrate the board temperature
1. Enter the temperature measured at the board and tap "Apply". `src/app/developer.tsx:518` "Applied temp, e.g. 27.2"<br>`src/app/developer.tsx:519` "dev-temp-apply"
2. Tap "Apply" in the dialog. "Cancel" sends nothing. `src/app/developer.tsx:235` "{ text: 'Apply', onPress:"<br>`src/app/developer.tsx:234` "{ text: 'Cancel', style: 'cancel' }"
3. Watch the live °C in the top strip. The board does not report the offset itself. `src/app/developer.tsx:525` "The board does not report the offset back"
4. A refusal shows as "No change detected in calibratedAt". The board refuses an offset over 10 °C. `src/domain/devCalibration.ts:144` "No change detected in calibratedAt"<br>`src/domain/devCalibration.ts:42` "CAL_TEMP_MAX_OFFSET_C = 10"

Run? not run

Zero the current channel (three buttons)
1. "Zero": the normal zero. The board refuses real current or an unusable temperature. `src/app/developer.tsx:533` "variant="<br>`src/domain/devCalibration.ts:141` "No change detected - refused: current is flowing"
2. "Zero (no temperature needed)": waives only the temperature check. `src/app/developer.tsx:265` "only the temperature check is waived"
3. "Bench override: zero with no shunt": stores any reading, unchecked. For a board with no shunt fitted only. `src/app/developer.tsx:546` "No shunt fitted only. Stores any reading, unchecked"
4. Each one asks first. "Cancel" sends nothing. The outcome shows as in "Apply a calibration value". `src/app/developer.tsx:250` "{ text: 'Cancel', style: 'cancel' }"<br>`src/app/developer.tsx:251` "void run(Command.ZeroCurrent"

Run? not run

Reset all calibration
1. Tap "Reset all calibration". The dialog lists what goes back to defaults on the board. `src/app/developer.tsx:562` "Reset all calibration"<br>`src/app/developer.tsx:240` "Voltage gain, shunt value, self current, ITC"
2. Tap "Reset". "Cancel" sends nothing. There is no undo. `src/app/developer.tsx:244` "{ text: 'Reset', style: 'destructive'"<br>`src/app/developer.tsx:242` "The board is uncalibrated until you calibrate it again."

Run? not run

Use the remote console
1. Type a line and tap "Send", or Return on the keyboard. One line at a time. `src/app/developer.tsx:686` "onSubmitEditing={send}"<br>`src/app/developer.tsx:660` "One line at a time."
2. The line is not checked for danger and there is no confirmation. The board refuses `crash erase`, `zero force` and bulk exports. `src/app/developer.tsx:660` "crash erase, zero force and"
3. The input clears once the line has gone out. If sending fails, the text stays and "failed: ..." is added. `src/state/devConsole.ts:105` "s.draft === line ? { draft: '' }"<br>`src/state/devConsole.ts:109` "e?.message ?? String(e)}"
4. "Clear terminal" empties the list on the phone, without asking. `src/app/developer.tsx:446` "Clear terminal"<br>`src/state/devConsole.ts:52` "useDevConsole.setState({ log: [] });"

Run? not run

Reconnect a bench board
1. Tap "Reconnect ..." for the board used last. One attempt per tap. `src/app/developer.tsx:417` "Reconnect"<br>`src/app/developer.tsx:161` "await connectTo(bench, null);"
2. Or tap "Pick a board" to scan again. `src/app/developer.tsx:169` "router.push({ pathname: '/connect'"
3. The first connection error shows as "Could not connect: ...". There is no Cancel. `src/app/developer.tsx:163` "setLinkError(e?.message ?? String(e))"

Run? not run

Needs hardware: in the iOS Simulator this screen works with a simulated board. The "Add a monitor" sheet lists simulated boards there, and only when it was opened from Developer Mode. Calibration, the terminal (`help`, `sim slow`, `sim drop`, `sim truncate`, `sim silent`) and refused lines can be walked that way. A real board is needed for real calibration results, the old-firmware rows, an honest zero refusal and a Bluetooth drop. `src/app/connect.tsx:87` "if (devMode && !BLE_AVAILABLE) {"<br>`src/app/connect.tsx:29` "Device.isDevice;"<br>`src/device/simTransport.ts:138` "A CANNED STAND-IN, NOT Console.cpp"<br>`src/device/simTransport.ts:180` "starts('sim truncate')"

## Account, export and help

### Account - `src/app/account.tsx`

Reach:
1. Cold start, signed in, tap "Settings", then "Account" in the Account card. `/account`, a push. This is the only way in for a normal account. `src/app/(tabs)/settings.tsx:172` "router.push('/account')"
2. "Save my data to an email" in the same card, `/account`. Only for a stored account with no email. `src/app/(tabs)/settings.tsx:185` "router.push('/account')"
3. "I already have an account" in the same card, `/account?mode=signin`. Same condition. `src/app/(tabs)/settings.tsx:191` "router.push('/account?mode=signin')"
4. "Sign in" in the same card, `/account?mode=signin`. Only when signed out while the app is open, which the sign-in gate normally prevents. `src/app/(tabs)/settings.tsx:198` "router.push('/account?mode=signin')"

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | Signed in with an email | "Signed in as" with the address; "What is backed up" with six counts (Vehicles, Engine starts, Start graphs, Batteries, Resting readings, Readings); a Password card; "Sign out" | `src/app/account.tsx:291` "Signed in as"<br>`src/app/account.tsx:298` "What is backed up"<br>`src/app/account.tsx:308` "Engine starts"<br>`src/app/account.tsx:321` "Counted on the server just now, under this account."<br>`src/app/account.tsx:369` "Sign out" | not run |
| Success | Save a new password | Alert "Password set", "You can now sign in with it on any device." | `src/app/account.tsx:361` "You can now sign in with it on any device." | not run |
| Cancel | Tap "Sign out", then "Cancel" | The dialog closes and nothing changes | `src/app/account.tsx:273` "text: 'Cancel', style: 'cancel'" | not run |
| Error | The counts cannot be read | "Could not read the backup: ..." with the reason | `src/app/account.tsx:301` "Could not read the backup:" | not run |
| Error | Save a password of fewer than 6 characters | Alert "Too short", "Use at least six characters." | `src/app/account.tsx:354` "Too short" | not run |
| Error | The server refuses the new password | Alert "Could not set it" with the reason | `src/app/account.tsx:363` "Could not set it" | not run |
| Error | Sign in here with a wrong password (form, see Flows) | Alert "That did not sign you in" with "OK" and "Email me a code" | `src/app/account.tsx:163` "That did not sign you in"<br>`src/app/account.tsx:171` "Email me a code" | not run |
| Error | Wrong or old six-digit code | Alert "That code did not work" with the reason | `src/app/account.tsx:218` "That code did not work" | not run |
| Error | Too many sign-in emails this hour | Alert "Too many emails sent", which says a password sign-in sends no email | `src/app/account.tsx:186` "Too many emails sent" | not run |
| Empty | A new account with nothing uploaded | The same card with zeros. There is no separate empty text. | `src/app/account.tsx:307` "value={String(inv.vehicles)}" | not run |
| Empty | The build has no cloud settings | "Cloud sync is not configured for this build." | `src/app/account.tsx:287` "Cloud sync is not configured for this build." | not run |
| Disconnected | Phone offline, signed in | "Signed in as" still shows. The counts are replaced by "Could not read the backup: ..." with the network error. There is no offline wording. | `src/app/account.tsx:53` "setInvErr(e?.message ?? String(e));"<br>`src/app/account.tsx:301` "Could not read the backup:" | not run |
| Disconnected | No monitor connected (Bluetooth) | none in the code: the screen does not depend on it. Looked in `src/app/account.tsx`. | `src/app/account.tsx:236` "disconnectByUser()" | not run |
| Loading | While the counts are read | "Counting..." | `src/app/account.tsx:326` "Counting" | not run |
| Confirm | Tap "Sign out" | "Sign out?" with "Cancel" and "Sign out". It says your vehicles stay on this phone and that you will need your password to get back in. | `src/app/account.tsx:265` "'Sign out?'"<br>`src/app/account.tsx:266` "Your vehicles and crank history stay on this phone"<br>`src/app/account.tsx:272` "will need your password to get back in." | not run |
| Confirm | Tap "Sign out" on an account with no email | "This cannot be undone" with "Cancel" and "Sign out anyway". It cannot be reached by tapping today: the "Sign out" button is only on the layout for an account with an email. | `src/app/account.tsx:250` "This cannot be undone"<br>`src/app/account.tsx:254` "Sign out anyway" | not run |

Flows:

**Sign out**
1. Tap "Sign out". The dialog "Sign out?" opens. `src/app/account.tsx:369` "onPress={doSignOut}"
2. "Cancel" closes it. `src/app/account.tsx:273` "text: 'Cancel', style: 'cancel'"
3. "Sign out" stops waiting for your monitors, disconnects the monitor, forgets parked spots and ends the session. `src/app/account.tsx:235` "await forgetLinkTarget();"<br>`src/app/account.tsx:236` "disconnectByUser()"<br>`src/app/account.tsx:240` "await forgetRoutes();"<br>`src/app/account.tsx:241` "await signOut();"
4. The sign-in screen appears. The data on the phone is kept. `src/app/account.tsx:266` "Your vehicles and crank history stay on this phone"
5. If ending the session fails, nothing is shown. This looks like a bug (read, not reproduced). `src/lib/account.ts:198` "await sb.auth.signOut();"

Run? not run

**Set a password**
1. Type into "New password" and tap "Save password". `src/app/account.tsx:338` "New password"<br>`src/app/account.tsx:349` "Save password"
2. The password is changed in the cloud. The result is the alert "Password set", "Too short" or "Could not set it". `src/app/account.tsx:359` "await setPassword(pw);"

Run? not run

**Sign in with a password (signed-out form)**
1. The card reads "Sign in to restore a fleet". Fill in the email and "Password (or leave blank for a code)". `src/app/account.tsx:375` "'Sign in to restore a fleet'"<br>`src/app/account.tsx:402` "Password (or leave blank for a code)"
2. Tap "Sign in". Without an @ in the email: alert "Check the address". `src/app/account.tsx:499` "pw ? 'Sign in' : 'Send me a code'"<br>`src/app/account.tsx:85` "Check the address"
3. On success: alert "Signed in", "Your fleet will appear as it downloads.", and you go back to Settings. `src/app/account.tsx:124` "Your fleet will appear as it downloads."

Run? not run

**Sign in with an emailed code (signed-out form)**
1. Leave the password blank and tap "Send me a code". The cloud sends an email only to an address that already has an account. `src/app/account.tsx:146` "await startSignIn(email);"<br>`src/lib/account.ts:168` "shouldCreateUser: false"
2. Type the "6-digit code" and tap "Sign in". `src/app/account.tsx:426` "6-digit code"<br>`src/app/account.tsx:435` "'Save my data' : 'Sign in'"
3. A second request within 30 seconds: alert "Just sent one". `src/app/account.tsx:104` "if (since < 30_000) {"<br>`src/app/account.tsx:106` "Just sent one"
4. "Use a different address" goes back to the email form. `src/app/account.tsx:488` "Use a different address"
5. Any other failure to send: alert "Could not send the code". `src/app/account.tsx:192` "Could not send the code"

Run? not run

**Add an email to an account that has none**
1. The card reads "Your backup cannot be recovered yet". Fill in the email and "Choose a password", then tap "Create account". `src/app/account.tsx:375` "'Your backup cannot be recovered yet'"<br>`src/app/account.tsx:499` "'Create account'"
2. Fewer than 6 characters: alert "Choose a password". `src/app/account.tsx:93` "Choose a password"
3. On success: alert "Account created", and you go back. Existing data stays with the account and is sent to the cloud. `src/app/account.tsx:138` "Account created"<br>`src/app/account.tsx:137` "void pushToCloud();"
4. The address is taken: alert "That email already has an account" with "Cancel" and "Sign in instead". `src/app/account.tsx:175` "That email already has an account"<br>`src/app/account.tsx:179` "Sign in instead"
5. If an email was sent instead, enter the code, or open the link and tap "I clicked the link in the email". Results: "Saved", "Not confirmed yet" or "Could not check". `src/app/account.tsx:458` "I clicked the link in the email"<br>`src/app/account.tsx:473` "Not confirmed yet"<br>`src/app/account.tsx:477` "Could not check"
6. "Sign in instead" and "Use a new email instead" switch between the two forms. `src/app/account.tsx:527` "Sign in instead"<br>`src/app/account.tsx:503` "Use a new email instead"

The app no longer makes accounts with no email, so this flow and the two signed-out forms need an old install. How to reach them today: unknown.

Run? not run

Needs hardware: none. Disconnecting the monitor during sign-out needs Bluetooth to observe.

### Export data - `src/app/export.tsx`

Reach:
1. Cold start, signed in, tap "Settings", then "Export data" under Data. `/export`, a push. This is the only entry point. `src/app/(tabs)/settings.tsx:290` "router.push('/export')"

The share buttons on an engine start use the export code directly and do not open this screen. `src/app/crank/[id].tsx:240` "await exportCrank(event, wave"

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | Tap "Export" with the defaults | The iOS share sheet with a .zip. After it closes: "Exported", the number of files and the size. | `src/lib/export.ts:645` "application/zip"<br>`src/app/export.tsx:205` "Heading>Exported"<br>`src/app/export.tsx:206` "{done.files} files" | not run |
| Cancel | Close the share sheet without choosing anything | The same "Exported" card, with "If the share sheet closed before you picked somewhere, run it again." | `src/app/export.tsx:207` "If the share sheet closed before you picked somewhere" | not run |
| Error | Building or sharing the file fails | Alert "Export failed" with the reason | `src/app/export.tsx:102` "Alert.alert('Export failed'" | not run |
| Error | The vehicle list cannot be read | Only "All vehicles" is listed. No message. | `src/app/export.tsx:79` "DB.listAllVehicles().then(setVehicles).catch(() => {})" | not run |
| Empty | Nothing ticked under "What to include" | "Export" is disabled and "Pick at least one thing to include." shows | `src/app/export.tsx:215` "sel.kinds.length === 0"<br>`src/app/export.tsx:217` "Pick at least one thing to include." | not run |
| Empty | No vehicles on the phone | Only "All vehicles" is listed, and a file is still made. There is no text for this. Looked in `src/app/export.tsx`. | `src/app/export.tsx:117` "All vehicles"<br>`src/app/export.tsx:121` "{vehicles.map((v) => (" | not run |
| Disconnected | No monitor connected, or phone offline | none in the code: the file is made from data on the phone. Looked in `src/app/export.tsx` and `src/lib/export.ts`. | `src/lib/export.ts:640` "await gatherExportInput(sel, appVersion);" | not run |
| Loading | While the file is built | The button reads "Building..." with a spinner and is disabled | `src/app/export.tsx:212` "{busy ? 'Building"<br>`src/app/export.tsx:214` "loading={busy}" | not run |

Flows:

**Export chosen data**
1. Under "Vehicles", leave "All vehicles" ticked, or tick some. Archived ones are listed and marked. Unticking the last one ticks "All vehicles" again. `src/app/export.tsx:118` "Includes archived ones"<br>`src/app/export.tsx:125` "'  (archived)'"<br>`src/app/export.tsx:116` "on={sel.vehicleIds.length === 0}"
2. Under "What to include", tick the kinds. Crank waveforms, drive routes and graphs start unticked; the rest start ticked. `src/app/export.tsx:137` "What to include"<br>`src/domain/exportSelection.ts:61` "'vehicles', 'batteries', 'cranks', 'ocv', 'samples'"
3. Ticking "Drive routes" shows a warning that they include where the vehicle was driven. `src/app/export.tsx:152` "Drive routes include where the vehicle was driven."
4. Ticking waveforms or graphs shows a warning about the size. `src/app/export.tsx:165` "this can run to hundreds of megabytes."
5. "Everything" ticks all kinds, drive routes included. "Nothing" unticks all. `src/app/export.tsx:159` "kinds: EXPORT_KINDS.map((k) => k.kind)"<br>`src/app/export.tsx:161` "kinds: []"
6. Under "Date range", choose Everything, Last 7 days, Last 30 days, Last 90 days or Last year. Readings with no time are always included. `src/app/export.tsx:51` "Last 7 days"<br>`src/app/export.tsx:54` "Last year"<br>`src/app/export.tsx:185` "Readings taken before the monitor knew the date"
7. Tap "Export". A file named batterybuddy-(date and time).zip is made on the phone and the share sheet opens. Nothing is changed on the monitor or in the cloud. `src/lib/export.ts:645` "`batterybuddy-${stamp}.zip`"<br>`src/lib/export.ts:673` "await Sharing.shareAsync(uri"

Run? not run

Needs hardware: none. What the Simulator's share sheet offers: unknown.

### How BatteryBuddy measures - `src/app/how.tsx`

Reach:
1. Cold start, signed in, tap "Settings", "Advanced", "How BatteryBuddy measures". `/how`, a push. This is the only entry point. `src/app/(tabs)/settings.tsx:404` "router.push('/how')"<br>`src/app/(tabs)/settings.tsx:403` "How BatteryBuddy measures"

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | Open it | Four parts of fixed text: "Engine start", "State of charge", "How sure each number is" (Confirmed, Good, Estimated, Rough, Withheld), "What we don't claim yet" | `src/app/how.tsx:54` "Engine start"<br>`src/app/how.tsx:58` "State of charge"<br>`src/app/how.tsx:62` "How sure each number is"<br>`src/app/how.tsx:71` "What we don't claim yet"<br>`src/domain/qualifier.ts:289` "confirmed: 'Confirmed', good: 'Good'" | not run |
| Cancel | - | none in the code. Use the back button. Looked in `src/app/how.tsx`. | `src/app/how.tsx:47` "nav.setOptions({ title: HOW_TITLE });" | not run |
| Error | - | none in the code: nothing is loaded. Looked in `src/app/how.tsx`. | `src/app/how.tsx:43` "export default function HowScreen()" | not run |
| Empty | - | none in the code: the text is fixed. Looked in `src/app/how.tsx`. | `src/app/how.tsx:38` "export const HOW_TIERS" | not run |
| Disconnected | No monitor connected, or phone offline | none in the code: it looks the same. Looked in `src/app/how.tsx`. | `src/app/how.tsx:25` "export const HOW_ENGINE_START" | not run |

Flows: none. There is nothing to tap.

Needs hardware: none.

### Problems & events - `src/app/problems.tsx`

Reach:
1. Open the app and tap the "Settings" tab. `src/app/(tabs)/_layout.tsx:116` "tabBarLabel: 'Settings'"
2. Scroll down and tap "Advanced". `src/app/(tabs)/settings.tsx:388` "Advanced"
3. Tap "Open problems & events". `src/app/(tabs)/settings.tsx:401` "Open problems & events"<br>`src/app/(tabs)/settings.tsx:402` "router.push('/problems')"

Route: `/problems`. No params. It is a push titled "Problems & events" with a "Settings" back button. `src/app/_layout.tsx:187` "title: 'Problems & events', headerBackTitle: 'Settings'"
Second entry point: "See every restart and problem" in the "Last reset" card of Live diagnostics. Only once the board's details have been read. `src/app/diagnostics.tsx:1246` "See every restart and problem"<br>`src/app/diagnostics.tsx:1247` "router.push('/problems')"<br>`src/app/diagnostics.tsx:1100` "LastResetCard info={info}"

| State | How to get there | What you should see | Source | Run? |
|---|---|---|---|---|
| Success | Open the screen with entries in the last 30 days | An intro line, filter chips with counts, two switches, "Share this list", then one card per entry, newest first | `src/app/problems.tsx:122` "days of board restarts, connection drops"<br>`src/lib/problemsData.ts:13` "TIMELINE_DAYS = 30"<br>`src/app/problems.tsx:137` "'All' : CATEGORY_LABELS[f]"<br>`src/app/problems.tsx:169` "Share this list" | not run |
| Success | Look at entries newer than your last visit | "NEW" before the severity word. Info entries never get it | `src/app/problems.tsx:198` "e.atMs > lastSeen && e.severity !== 'info'"<br>`src/app/problems.tsx:210` "{isNew ? 'NEW" | not run |
| Success | Tap an entry | It opens in place with its detail lines and "Board id". With no detail: "No further detail was recorded." | `src/app/problems.tsx:201` "onPress={() => toggle(e.key)}"<br>`src/app/problems.tsx:219` "Board id {e.deviceId}"<br>`src/app/problems.tsx:218` "No further detail was recorded." | not run |
| Success | Tap a filter chip: All, Board, Connection, Sync, Cloud, Firmware, Trips or App | Only that category is listed | `src/app/problems.tsx:130` "onPress={() => setFilter(f)}"<br>`src/domain/problems.ts:237` "board: 'Board'"<br>`src/domain/problems.ts:243` "trip: 'Trips'" | not run |
| Success | Look for board restarts | "Board restarted: ..." with the cause when the firmware gives one | `src/domain/problems.ts:286` "Board restarted:"<br>`src/domain/problems.ts:292` "The board did not say why (firmware before 0.26"<br>`src/domain/problems.ts:419` "times while no phone was connected" | not run |
| Cancel | Tap "Share this list", then close the share sheet | Back on the list. Nothing is written | `src/app/problems.tsx:112` "await Share.share({ message: timelineText(" | not run |
| Error | The list cannot be read | "Could not load problems", the raw reason, and "Try again". It replaces the whole screen | `src/app/problems.tsx:177` "Could not load problems"<br>`src/app/problems.tsx:178` "Try again" | not run |
| Error | Sharing fails | No message. The failure is added to this same list | `src/app/problems.tsx:114` "code: 'problems.share_failed'" | not run |
| Error | A switch cannot be saved | No message. The switch moves for now and the failure is logged | `src/app/problems.tsx:95` "Could not save the connection-attempts setting"<br>`src/app/problems.tsx:101` "Could not save the lost-connections setting" | not run |
| Empty | Nothing recorded at all | "Nothing recorded" and a line on what will be listed here | `src/domain/problems.ts:504` "'Nothing recorded'"<br>`src/domain/problems.ts:505` "When something goes wrong with the board, the connection" | not run |
| Empty | A filter with no entries | A title such as "No firmware entries" | `src/domain/problems.ts:504` "what}entries" | not run |
| Empty | Every entry in view is hidden by a switch | "N entries are hidden" and which switch to turn on | `src/domain/problems.ts:510` "'entry is' : 'entries are'} hidden"<br>`src/domain/problems.ts:511` "on above to see" | not run |
| Disconnected | No Bluetooth link to the board | Same list, from the phone's own records. A drop shows as "Lost the connection to the board", unless it is an ordinary one and the switch is off | `src/domain/problems.ts:315` "'Lost the connection to the board'"<br>`src/app/problems.tsx:156` ">Show lost connections" | not run |
| Disconnected | Phone offline | Same list. Nothing on this screen asks the cloud | `src/app/problems.tsx:65` "loadTimeline(), seenMs(), showRoutine(), showLinkLost()" | not run |
| Loading | The moment before the first read finishes | The header only, with every count at 0. No loading text | `src/app/problems.tsx:193` "entries == null ? null : (" | not run |

Flows:

Share the list
1. Choose a filter. Only what is listed is shared. `src/app/problems.tsx:112` "timelineText(shown, fmtTime, notes)"
2. Tap "Share this list". The button is missing when the list is empty. `src/app/problems.tsx:168` "{shown.length ? ("<br>`src/app/problems.tsx:169` "Share this list"
3. The iOS share sheet opens with plain text. It starts "BatteryBuddy problems & events" and says what the switches hide. At most 200 entries. `src/domain/problems.ts:529` "BatteryBuddy problems & events"<br>`src/domain/problems.ts:520` "notes: readonly string[] = [], max = 200"
4. Closing the sheet changes nothing. A failure is only logged. `src/app/problems.tsx:115` "Sharing the problems list failed"

Run? not run

Show hidden entries
1. Turn on "Show connection attempts" or "Show lost connections". The list grows at once. `src/app/problems.tsx:145` ">Show connection attempts"<br>`src/app/problems.tsx:156` ">Show lost connections"
2. The choice is kept on this phone for the next visit. `src/app/problems.tsx:94` "setShowRoutine(on).catch("<br>`src/app/problems.tsx:100` "setShowLinkLost(on).catch("

Run? not run

Clear the "new" count
1. Opening this screen marks everything as seen on this phone. `src/app/problems.tsx:71` "await markSeen();"
2. Back in Settings, the line changes from "N new problems since you last looked." to "Nothing new since you last looked." `src/app/(tabs)/settings.tsx:396` "since you last looked."<br>`src/app/(tabs)/settings.tsx:399` "Nothing new since you last looked."

Run? not run

Needs hardware: none to open the screen. Board restarts and connection drops are only recorded with a real board over Bluetooth. Cloud and app entries can appear in the Simulator.
