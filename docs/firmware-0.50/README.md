# Firmware 0.48.0 to 0.50.0: what the app has for it, and what is left

Built on branch `feat/monitor-0.50`, merged to `main` on 2027-01-01. Asked for by Luke on 2026-12-28 (OPEN_WORK.md, E61).
**Nothing here has run on a phone or against a monitor.** ⚠️ The firmware it supports was pushed to the
firmware repository's `main` on 2027-01-01 (a03b0df) before any board had run it and before the work under
"Not done" below. Release run 51 published it to both stable channels (2027-01-02, 00:56 UTC).

Start with `APP_HANDOFF.md` in this folder. The four guides here are copies of the firmware
repository's `docs/` at e849499 (unchanged in a03b0df); the firmware repository is the source if they ever differ.

**The firmware was reviewed six times on 2026-12-30 and 31 and changed in seven ways the app must know.**
`APP_HANDOFF.md` lists them at its top. The one that needs work here before any monitor
takes the firmware is item 2 of "Not done" below.

## Done (branch `feat/monitor-0.50`, in `main` since 2027-01-01)

All of it is pure code and tests. No screen, store, database or transport code has changed,
so the app behaves exactly as before.

| what | where |
|---|---|
| `GATT.SLEEP` (`b0a7000f`), `GATT.DIAG` (`b0a70010`) | `src/device/contract.ts` |
| `Command.SetSleepConfig` (`0x1d`), `Command.SleepNow` (`0x1e`) | `src/device/contract.ts`, pinned in `__tests__/commandOpcodes.test.ts` |
| `CalFlag.ZERO_AUTO`, `ITC_AUTO`; `AdcFlag.AUTO_ZERO_ON`, `REST_LOAD`; `DeviceConfig.zeroAuto`, `itcAuto`, `autoZeroOn`, `restLoad` | `src/device/contract.ts`, `src/device/codec.ts` (`decodeConfig`) |
| The sleep state, the two sleep commands, the "asleep" mark, the guess that a monitor is asleep | `src/device/sleep.ts` |
| "Asleep" and "Waking the monitor" wording (an optional `asleepWait`; every existing case unchanged) | `src/ui/vehicle/connectionWords.ts` |
| The diagnostics frame decoder | `src/device/diag.ts` |
| The start analysis for waveforms the app holds, its graph marks, alerts and report | `src/domain/startDiagnostics.ts` |
| Charging alerts, report and chart spans. Charging with no engine start seen (a battery charger) is never judged: `driveJudged()`. A drive the monitor restarted in is partial (`DriveFlag.PARTIAL`, `drivePartial()`): no charge acceptance, never "not charging" | `src/domain/chargingDiagnostics.ts`, `src/device/diag.ts` |
| Tests, against the firmware's own bytes and its four real stored starts | `__tests__/sleepState`, `diagFrame`, `autoZeroConfig`, `startDiagnostics`, `chargingDiagnostics` `.test.ts`; `__tests__/fixtures/starts/` |

## Not done: the work that makes any of it visible

In the order the guides give. Each needs a person to open the screen afterwards.

1. **Sleep, first** (`APP_SLEEP_INTEGRATION.md`). A monitor on 0.48.0 or later is
   unreachable for 55 s of every minute while asleep, and today's app gives up after 12 s.
   - read `GATT.SLEEP` when it is published (`bleTransport.ts`, `transport.ts`, the simulator);
   - the long connection attempt on iOS and the scan-then-connect loop on Android (sections 5.2, 5.3);
   - leave a parked car alone, or it never gets its 48 quiet hours (section 5.4);
   - pass `asleepWait` to `connectionWords` from `vehicle/[id].tsx`;
   - leave reset reason 8 out of "the monitor keeps restarting" (section 7.1);
   - a settings screen (section 8).
2. **Automatic zero** (`AUTO_ZERO.md`, section 5). The four fields decode now; nothing reads them.
   ⚠️ **To be released with the sleep changes, before any monitor takes the firmware:**
   - `chargeCalFromSnapshots` (`src/domain/socCharge.ts`) starts a new "zeroed since" run at every change of
     zero temperature. An automatic zero changes it every few days, and the count after it is then banded as
     hand-zeroed, which hides the car's standing draw. With `zeroAuto`, band for a draw of unknown size
     since the last voltage anchor instead;
   - `zeroCoversWindow` and `configZeroed` (`src/domain/diagnosticsView.ts`): with `zeroAuto`, the board's
     calibration date is not proof that the zero covers a window (an automatic zero does not move it).

   Then, at any time:
   - relabel "parked draw" when `zeroAuto` is true;
   - a parked-draw alert from `restLoad`, under a NEW kind id (`parasitic_drain` is retired);
   - a Developer Mode field that sends `zero auto draw <mA>` through the remote console.
3. **Diagnostics** (`APP_DIAGNOSTICS_INTEGRATION.md`, section 9, from step 5 on).
   - `readDiag()` on the transport and the simulator;
   - store each start's and each drive's result (two tables; a Supabase migration needs Chris);
   - the five new alert kinds in `alerts.ts`, `alertKinds.ts` and `alertDisplay.ts`, and the feed into the three alternator kinds that exist;
   - the `marks` prop on `CrankStackedChart`, the reports, the chart spans, the export.

## How it was checked

`npx tsc --noEmit` and `npx jest --ci` on this branch, with Node 22. The result is in the
commit message. No EAS fingerprint input was touched (`app.json`, `eas.json`, `.gitignore`,
native dependencies), and `JS_BUILD` was not bumped: this is not a release.
