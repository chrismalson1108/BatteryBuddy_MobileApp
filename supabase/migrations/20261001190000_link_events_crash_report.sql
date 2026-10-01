-- Why the board reset, in the board's own words, on the 'up' that saw it back.
--
-- !! THE RESET REASON NAMES THE MECHANISM, NOT THE VICTIM. The board on Chris's
-- car resets about 11 s after every app sync starts, and link_events.reset_reason
-- says TASK_WDT - but the 10 s task watchdog watches loopTask, the sampler and
-- IDLE0, and the reason alone cannot say which starved or where it was stuck
-- (firmware docs/RESET_INVESTIGATION_2026-10-01.md). Firmware 0.29.0 leaves
-- crumbs in RTC memory that survive the reset and reports them in DeviceInfo
-- bytes 16-29 (src/CrashReport.h): which task starved, the step of loop(), the
-- BLE stack and the sampler each was in, the bulk transfer in flight, the core
-- dump's exception PC, and the time from the last connect and the last sync
-- request to the death. The app writes them onto the 'up' it reads them on.
--
-- !! NULL IS "NOT REPORTED", NEVER 0 OR "IDLE". Firmware before 0.29 sends
-- zeros at 16-29 and every column here is NULL for it. The phase columns are
-- also NULL when crash_flags bit 2 (CRUMBS_VALID) is clear - a power-on or a
-- reboot command, after which the phases do not describe a death.
--
-- The enum values are the firmware's (crash::LoopPhase / BlePhase /
-- SamplerPhase); the app's names are src/domain/crashReport.ts, pinned against
-- the firmware's test/crashreport_vectors.cpp.
--
-- DEPLOY ORDER: apply before installing the build that sends these. The app
-- sends each key only when it is non-null, so a 'down' and a report-less 'up'
-- still match today's schema; but an 'up' from a 0.29 board carries them, and
-- against a schema without these columns PostgREST refuses those rows. They
-- are refused until this is applied, and stay on the phone and retry (the
-- link_events watermark does not move past a failed push) - delayed, not lost.

alter table public.link_events add column if not exists crash_flags      smallint;
alter table public.link_events add column if not exists loop_phase       smallint;
alter table public.link_events add column if not exists ble_phase        smallint;
alter table public.link_events add column if not exists sampler_phase    smallint;
alter table public.link_events add column if not exists bulk_op          smallint;
alter table public.link_events add column if not exists exc_pc           bigint;
alter table public.link_events add column if not exists ds_since_connect integer;
alter table public.link_events add column if not exists ds_since_bulk    integer;

comment on column public.link_events.crash_flags is
  'DeviceInfo byte 17 (firmware >= 0.29.0): 0x01 present, 0x02 core-dump summary ok (exc_pc real), 0x04 crumbs valid (phases describe this death), 0x08 loopTask starved, 0x10 sampler starved, 0x20 IDLE0 starved (by elimination), 0x40 core dump stale (from an EARLIER crash), 0x80 was connected. NULL = not reported. Only on event = up.';
comment on column public.link_events.loop_phase is
  'crash::LoopPhase at death, DeviceInfo byte 18: 0 Idle, 1 BlePoll, 2 BleAdvertise, 3 BlePending, 4 BleBulk, 5 BleTelemetry, 6 Estimators, 7 SocStore, 8 Console, 9 TempSense, 10 Monitor, 11 FlashHold, 12 StorePoll, 13 StatusLed, 14 OtaHealth, 15 Yield. NULL = not reported or crumbs not valid.';
comment on column public.link_events.ble_phase is
  'crash::BlePhase at death, DeviceInfo byte 19: 0 None, 1 OnConnect, 2 OnDisconnect, 3 CommandWrite, 4 CmdOtaBegin, 5 CmdOtaFinish, 6 ConfigWrite, 7 BulkCtrlWrite, 8 OtaDataWrite, 9 RawStateRead, 10 OnStatus (reserved, never set), 11 NotifyTelemetry, 12 NotifyStatus, 13 NotifyBulk, 14 NotifyOta. NULL = not reported or crumbs not valid.';
comment on column public.link_events.sampler_phase is
  'crash::SamplerPhase at death, DeviceInfo byte 20: 0 Top, 1 Parked, 2 WaitDrdy, 3 Sample, 4 Accumulate, 5 FinishCrank, 6 CrankTemp, 7 SaveCrank. NULL = not reported or crumbs not valid.';
comment on column public.link_events.bulk_op is
  'The bulk op in flight at death, DeviceInfo byte 21: 0 none, 1 ListCranks, 2 CrankWaveform, 3 Samples. NULL = not reported or crumbs not valid.';
comment on column public.link_events.exc_pc is
  'The core dump''s exception PC, DeviceInfo bytes 22-25 (u32, hence bigint). Stale when crash_flags has 0x40: the dump is from an earlier crash. NULL = no core-dump summary.';
comment on column public.link_events.ds_since_connect is
  'Deciseconds from the last BLE connect to the death, DeviceInfo bytes 26-27; 65534 = at least that. NULL = not connected at death, or not reported.';
comment on column public.link_events.ds_since_bulk is
  'Deciseconds from the last bulk (sync) request to the death, DeviceInfo bytes 28-29; 65534 = at least that. NULL = no request this session, or not reported.';

-- !! AND TWO COMMENTS THE SAME BUILD MAKES FALSE. 20261001170000 (already
-- applied) described device_calibration as "Not pushed by JS build 38" and
-- devices.js_build as having no writer. The build that sends the crash report
-- (JS build 39 - build 38, 7e9728b, was published before this work and
-- pushes neither) also pushes both (sync.ts pushCalibration, deviceRow js_build), so the
-- catalogue is corrected here rather than by editing an applied migration.
comment on table public.device_calibration is
  'One row per Config read: the calibration and ADC frame-integrity state the board reported at that moment, so any sample or crank can be traced to the zero and trims it was measured under. Owner-scoped. Pushed by the app from JS build 39 (sync.ts pushCalibration), watermarked on read_at.';
comment on column public.devices.js_build is
  'JS_BUILD (src/version.ts) of the app that last pushed this row. NULL = pushed by a build before the writer existed.';
