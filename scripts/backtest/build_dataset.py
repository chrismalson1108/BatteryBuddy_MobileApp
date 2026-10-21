# Build the BatteryBuddy real-data backtest dataset, and the per-device pack inputs that
# scripts/backtest/pack_fixture.mjs turns into __tests__/fixtures/backtest/*.bbfx.json.gz.
#
# A committed port of analysis2/dataset/scripts/build.py (2026-10-20): the stream tracker, the +261 s
# CLOCK_SHIFTED correction, the freeze / rail / boot-burst / interleave / spike detection and the rest
# definitions behind rests.json are copied verbatim, so __tests__ and the independent analysis agree on
# every flag. What is added: the data-quality bits of plan section 4.2 (GROUND_TEST, EARLY_FW_ERA,
# CLOCK_UNRELIABLE), the crank context (ctx), the trimmed waveforms, the annotations and the header.
#
# ALWAYS RUN WITH `python3 -I` (isolated: no cwd or user site on sys.path, no PYTHON* env vars).
#
#   python3 -I scripts/backtest/build_dataset.py fetch <raw_dir> [--tables a,b] [--devices d1,d2]
#       Read-only bb-read GETs (PostgREST, never a write). owner_id is stripped before anything is
#       written. Writes <raw_dir>/<table>_<device>.json and <raw_dir>/_pull.json.
#   python3 -I scripts/backtest/build_dataset.py build <input_dir> <out_dir> [--devices d1,d2] [--no-csv]
#       <input_dir> is EITHER a raw bb-read directory (samples_<device>.json present) OR an extracted
#       in-app export (devices.csv present). The export is preferred (CLAUDE.md: it needs no database
#       token). Writes the dataset files (rests.json, faults.json, counts.json, ...) and one
#       pack_input_<device>.json per device.
#   python3 -I scripts/backtest/build_dataset.py counts <out_dir>
#       Prints counts.json (the port of analysis2/dataset/scripts/counts.py) from <out_dir>/rests.json.
#
# NEVER PACKED: locations, GPX, owner_id, email, and the simulator devices (EXCLUDED_DEVICES).
import argparse, bisect, csv, datetime, hashlib, json, math, os, statistics as st, subprocess, sys
from collections import Counter

DEVS = ["441d644f733a", "441d644f7402"]
# Simulator / bench identities that never enter a fixture (plan B1.1 "Never packed").
EXCLUDED_DEVICES = {"aabbcc010203", "441d645096ae", "96AE"}
# Columns that must never reach an output, whatever table they arrive in.
FORBIDDEN_KEYS = {"owner_id", "email", "lat", "lng", "lon", "latitude", "longitude", "location", "locations",
                  "gpx", "altitude", "heading", "speed_mps", "accuracy_m"}

# ---- definitions shared with the app (src/domain) -------------------------
CHARGING_V = 13.2        # contract.ts CHARGING_VOLTS
MIN_V = 6.0              # plausibility.ts MIN_PLAUSIBLE_VOLTS
LOAD_A = 0.5             # chemistry.ts REST.currentThresholdA
LOG_GAP_S = 1200         # restClock.ts LOG_GAP_S
LOAD_MERGE_S = 120       # restReadings.ts LOAD_MERGE_S
TAU_S = 600              # ocvEma.ts OCV_EMA_TAU_S
PAUSE_MAX_S = 180        # ocvEma.ts WAKE_PAUSE_MAX_S
PAUSE_MAX_A = 2.0        # ocvEma.ts WAKE_PAUSE_MAX_A
REST_MIN_S = 1800        # chemistry.ts REST.minSeconds ("recovering" in restEma)
SHUTDOWN_S = 600         # loads starting <= 10 min after engine stop are "shutdown" loads
HWIN_S = 300             # +/- 5 min horizon window
HORIZONS = [("5m", 300), ("15m", 900), ("30m", 1800), ("65m", 3900), ("2h", 7200), ("4h", 14400),
            ("6h", 21600), ("8h", 28800), ("12h", 43200), ("18h", 64800), ("24h", 86400), ("36h", 129600)]
SUBSTANTIAL_REST_S = 600  # a parked period shorter than this is treated as part of the drive for drive_before

# ---- crank context (plan B1.1 "cranks ... plus ctx") -----------------------
CTX_ENGINE_LOOKBACK_S = 30 * 3600   # hSinceEngine looks for the last row >= 13.2 V in [t - 30 h, t - 120 s]
CTX_ENGINE_GUARD_S = 120
CTX_PRE_QUIET = (660, 60)           # preQuietV: median of quiet rows in [t - 660, t - 60] s
CTX_SOAKED_H = 6.0
CTX_RESTED_H = 8.0
CTX_PAIR_S = 20 * 60                # back-to-back cranks: 20 min or less apart
WAVE_TRIM_MS = (-50, 500)           # waveforms trimmed to [trigger - 50 ms, trigger + 500 ms], full rate


def D(s):
    return int(datetime.datetime.strptime(s, "%Y-%m-%d %H:%M:%S").replace(tzinfo=datetime.UTC).timestamp())


def iso(e):
    return None if e is None else datetime.datetime.fromtimestamp(e, datetime.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s):
    if s is None or s == "":
        return None
    s = s.strip().replace("Z", "+00:00")
    return int(round(datetime.datetime.fromisoformat(s).timestamp()))


# ---- known faults (each verified in the raw data; see analysis2/dataset/README.md) ----
# (3) 733a board clock behind by 261 s from the WDT reboot (true 10-18 02:56:44Z, board 02:52:23Z)
#     to the phone sync (last pre-sync row board 16:22:54Z; next row 16:27:25Z after a 271 s step at
#     10 s cadence). The pre-reboot stream (soc 0.826) overlaps the new one in board 02:52:23..02:53:54.
SHIFT = {"441d644f733a": dict(board_from=D("2026-10-18 02:52:23"), board_to=D("2026-10-18 16:22:54"),
                              offset_s=261, old_stream_until=D("2026-10-18 02:53:54"), old_soc=0.826)}
# First ~130 s after that reboot: temperature garbage (36-69 C), soc jumps, current at the +1200 A rail.
BOOT_BURST = {"441d644f733a": (D("2026-10-18 02:52:23"), D("2026-10-18 02:58:00"))}  # board clock
# (1) temperature sensor frozen at 19.625 C (logged 19.63) from board 11:08:16Z 10-18 to the end of data;
#     lead-up 10:54:05..11:08:15 had 44 nulls and one spurious 41.25 C.
FREEZE = {"441d644f733a": dict(from_board=D("2026-10-18 11:08:16"), value=19.63,
                               leadup=(D("2026-10-18 10:54:05"), D("2026-10-18 11:08:15")))}
RAIL_A = 1000.0          # |amps| at/near the +/-1200 A rail while V < 13.2 = front-end fault, not a load

FLAG = dict(TEMP_FROZEN=1, TEMP_INVALID=2, RAIL=4, CLOCK_SHIFTED=8, BOOT_BURST=16,
            INTERLEAVE_DROPPED=32, VOLTS_IMPLAUSIBLE=64, MULTISTREAM_WINDOW=128)

# Plan section 4.2: the one bit table. Bits 1-128 are the dataset's flags under their 4.2 names
# (INTERLEAVE_DROPPED -> INTERLEAVED, VOLTS_IMPLAUSIBLE -> BENCH); the rest are seeded here or come from
# detectors that B1.3 / B1.6 own (TEMP_STUCK_REPORTED, TEMP_ABSENT, INSTALL_CHANGE are never set by this
# builder: no 0.33+ firmware, no owner entry, and no detector of B1.3's yet).
DQ = dict(TEMP_FROZEN=1, TEMP_INVALID=2, RAIL=4, CLOCK_SHIFTED=8, BOOT_BURST=16, INTERLEAVED=32, BENCH=64,
          MULTISTREAM_WINDOW=128, GROUND_TEST=256, INSTALL_CHANGE=512, TEMP_STUCK_REPORTED=1024,
          TEMP_ABSENT=2048, EARLY_FW_ERA=4096, CLOCK_UNRELIABLE=8192)
# D20 (provisional, plan 14.0): the temporary S- -> battery-negative ground test, [from, to) true UTC.
GROUND_TEST = {"441d644f733a": (D("2026-10-18 02:50:00"), D("2026-10-20 05:00:00"))}

# ---- firmware timelines (sources in analysis2/dataset/README.md) ------------------
FW = {
    "441d644f733a": [
        (None, D("2026-09-30 01:53:17"), "0.23.0", "OPEN_WORK.md section T (Luke on 0.23.0 on 09-29); 13-s reset storm in link_events"),
        (D("2026-09-30 01:53:17"), D("2026-09-30 02:02:38"), "0.23.0->0.25.0 (USB flash window)", "log jumps 01:53->02:01->02:04; estimator reboots counter reads 0 at 02:02:38; OPEN_WORK W5 (measured 22:20 CDT = 03:20Z)"),
        (D("2026-09-30 02:02:38"), D("2026-10-01 23:02:54"), "0.25.0", "OPEN_WORK W5; no reset reason on the wire until the 10-01 23:02:54 boot (reason field arrived in 0.26.0)"),
        (D("2026-10-01 23:02:54"), D("2026-10-02 03:45:50"), "0.28.0/0.29.x", "crank #14 (10-01 23:12) carries SAMPLES_LOST (>=0.28); app_events see 0.29.1 at 10-02 01:08..02:25"),
        (D("2026-10-02 03:45:50"), D("2026-10-02 04:38:53"), "0.30.0", "app_events 03:46..04:32; boot 03:45:50 (link_events uptime)"),
        (D("2026-10-02 04:38:53"), D("2026-10-05 16:36:27"), "0.30.1", "app_events 04:40 10-02 .. 11:50 10-05; failed OTA 10-03 18:40 left 0.30.1 running (no boot)"),
        (D("2026-10-05 16:36:27"), D("2026-10-11 20:12:01"), "0.30.2", "app_events ota.verified 10-05 16:36:36"),
        (D("2026-10-11 20:12:01"), None, "0.31.2", "app_events ota.verified 10-11 20:12:11; still 0.31.2 at 10-20 18:26 (0.32.0 published 10-20 17:04, not installed)"),
    ],
    "441d644f7402": [
        (None, D("2026-10-01 20:32:49"), "<=0.22.0 (0.14.0-0.22.0 era; not recorded per rest)", "releases 0.14.0..0.22.0 published 09-25..09-27; CLAUDE.md snapshot 10-01 says the second board ran 0.22.0"),
        (D("2026-10-01 20:32:49"), D("2026-10-02 04:36:26"), "0.29.1 (bench, no battery)", "app_events 10-02 00:02..03:59"),
        (D("2026-10-02 04:36:26"), None, "0.30.1 (bench, no battery)", "app_events 10-02 04:50..05:12"),
    ],
}
EARLY_ERA_END = {"441d644f733a": D("2026-10-02 04:38:53"),   # frequent resets, clock regressions
                 "441d644f7402": D("2026-10-01 20:32:49")}   # all of 7402's car data (firmware <= 0.22)
# Plan 4.2 CLOCK_UNRELIABLE: every 7402 car-period row (fault 7: 3 of its 6 board readings disagree with
# its kept samples by -100 / +168 / -46 mV, so its sample times are not reliable).
CLOCK_UNRELIABLE_UNTIL = {"441d644f7402": D("2026-10-01 20:32:49")}

# Plan 4.3 capture revisions, by firmware timeline label. None = the label spans an OTA whose side cannot
# be told (0.28 is rev 1 and 0.29 is rev 2; the USB flash window), which 4.3 says is never pooled.
CAPTURE_REV_BY_FW = {
    "0.23.0": 1, "0.23.0->0.25.0 (USB flash window)": None, "0.25.0": 1, "0.28.0/0.29.x": None,
    "0.30.0": 2, "0.30.1": 2, "0.30.2": 2, "0.31.2": 3,
    "<=0.22.0 (0.14.0-0.22.0 era; not recorded per rest)": 1,
    "0.29.1 (bench, no battery)": 2, "0.30.1 (bench, no battery)": 2,
}


def fw_at(dev, t):
    for a, b, v, src in FW.get(dev, []):
        if (a is None or t >= a) and (b is None or t < b):
            return v
    return None


def shift_of(dev, board_t):
    """Clock correction (s) for a board-clock epoch from a non-sample table (cranks, OCV, state_saved_at)."""
    s = SHIFT.get(dev)
    if s and board_t is not None and s["board_from"] <= board_t <= s["board_to"]:
        return s["offset_s"]
    return 0


# =============================================================================
# fetch: read-only bb-read GETs (port of analysis2/dataset/scripts/fetch.py, plus waveforms)
# =============================================================================
FETCH_TABLES = ("samples", "crank_events", "estimator_state", "ocv_readings", "device_calibration",
                "link_events", "waveforms", "app_events", "devices", "batteries", "vehicles", "firmware_releases")


def bb_get(q):
    r = subprocess.run(["bb-read", q], capture_output=True, text=True)
    if r.returncode != 0:
        raise SystemExit("bb-read failed: " + q + " :: " + r.stderr[:300])
    return json.loads(r.stdout)


def strip_forbidden(rows):
    for x in rows:
        for k in list(x.keys()):
            if k in FORBIDDEN_KEYS:
                x.pop(k, None)
    return rows


def fetch(raw_dir, devices, tables):
    os.makedirs(raw_dir, exist_ok=True)

    def paged_key(table, select, dev, key, page=1000, extra=""):
        rows, last = [], None
        while True:
            cond = f"&{key}=gt.{last}" if last is not None else ""
            d = bb_get(f"{table}?select={select}&device_id=eq.{dev}{cond}{extra}&order={key}.asc&limit={page}")
            rows += d
            if len(d) < page:
                break
            last = d[-1][key]
        return rows

    def paged_offset(table, query):
        rows, off = [], 0
        while True:
            d = bb_get(f"{table}?{query}&limit=1000&offset={off}")
            rows += d
            if len(d) < 1000:
                break
            off += 1000
        return rows

    def dump(name, rows):
        with open(os.path.join(raw_dir, name), "w") as f:
            json.dump(strip_forbidden(rows), f)

    out = {}
    for dev in devices:
        if dev in EXCLUDED_DEVICES:
            raise SystemExit(f"refusing to fetch simulator/bench device {dev}")
        if "samples" in tables:
            s = paged_key("samples", "epoch_s,volts,amps,temp_c,soc", dev, "epoch_s")
            dump(f"samples_{dev}.json", s)
            out[f"samples_{dev}"] = len(s)
        for t, key in (("crank_events", "seq"), ("estimator_state", "read_at"), ("ocv_readings", "epoch_s"),
                       ("device_calibration", "read_at")):
            if t in tables:
                r = paged_key(t, "*", dev, key)
                dump(f"{t}_{dev}.json", r)
                out[f"{t}_{dev}"] = len(r)
        if "link_events" in tables:
            r = paged_offset("link_events", f"select=*&device_id=eq.{dev}&order=epoch_s.asc,event.asc")
            dump(f"link_events_{dev}.json", r)
            out[f"link_events_{dev}"] = len(r)
        if "waveforms" in tables:
            # Explicit columns (never owner_id); 5 rows a page because one waveform is ~150 KB of JSON.
            r = paged_key("waveforms", "device_id,seq,n_points,points", dev, "seq", page=5)
            dump(f"waveforms_{dev}.json", r)
            out[f"waveforms_{dev}"] = len(r)
    if "app_events" in tables:
        ae = paged_offset("app_events", "select=*&order=epoch_ms.asc,id.asc")
        dump("app_events_all.json", ae)
        out["app_events_all"] = len(ae)
    for t in ("devices", "batteries", "vehicles", "firmware_releases"):
        if t in tables:
            r = bb_get(f"{t}?select=*&limit=1000")
            dump(f"{t}.json", r)
            out[t] = len(r)
    pull_path = os.path.join(raw_dir, "_pull.json")
    prev = {}
    if os.path.exists(pull_path):
        with open(pull_path) as f:
            prev = json.load(f)
    now = datetime.datetime.now(datetime.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    prev.setdefault("tables", {})
    for k in out:
        prev["tables"][k] = dict(rows=out[k], pulled_at_utc=now)
    if "samples" in tables or "pulled_at_utc" not in prev:
        prev["pulled_at_utc"] = now  # the pull time of the sample series names the fixture's pull
    prev["source"] = "bb-read"
    with open(pull_path, "w") as f:
        json.dump(prev, f, indent=1, sort_keys=True)
    print(json.dumps(out, indent=1))


# =============================================================================
# input loading: raw bb-read directory, or an extracted in-app export
# =============================================================================
def load_raw_dir(d):
    def load(name, default=None):
        p = os.path.join(d, name)
        if not os.path.exists(p):
            if default is not None:
                return default
            raise SystemExit(f"missing input file {p}")
        with open(p) as f:
            return json.load(f)
    T = dict(source="bb-read", per_device={}, app_events=load("app_events_all.json", []),
             devices=load("devices.json", []), batteries=load("batteries.json", []),
             vehicles=load("vehicles.json", []))
    pull = load("_pull.json", {})
    # per-table pull times: a table re-pulled later (B1.1 pulled the waveforms after the rest) keeps its own
    T["pulled_at_by_table"] = {k: v["pulled_at_utc"] for k, v in pull.get("tables", {}).items() if v.get("pulled_at_utc")}
    T["pulled_at"] = pull.get("pulled_at_utc") or datetime.datetime.fromtimestamp(
        os.path.getmtime(os.path.join(d, "app_events_all.json")), datetime.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    devs = sorted(n[len("samples_"):-len(".json")] for n in os.listdir(d) if n.startswith("samples_") and n.endswith(".json"))
    for dev in devs:
        T["per_device"][dev] = dict(
            samples=load(f"samples_{dev}.json"), cranks=load(f"crank_events_{dev}.json", []),
            estimator=load(f"estimator_state_{dev}.json", []), ocv=load(f"ocv_readings_{dev}.json", []),
            calibration=load(f"device_calibration_{dev}.json", []), links=load(f"link_events_{dev}.json", []),
            waveforms=load(f"waveforms_{dev}.json", []))
    return T


def _csv_rows(path):
    if not os.path.exists(path):
        return []
    with open(path, newline="") as f:
        return list(csv.DictReader(f))


def _num(s):
    if s is None or s == "":
        return None
    try:
        x = float(s)
    except ValueError:
        return None
    return int(x) if x.is_integer() and "." not in s and "e" not in s.lower() else x


def _bool(s):
    if s is None or s == "":
        return None
    return s.strip().lower() in ("1", "true", "t", "yes")


# The export column names this adapter reads, by file. test_build_dataset.py checks that every one of them
# still appears in src/domain/exportBuilder.ts, so a renamed export column fails a test instead of
# silently turning into nulls here.
EXPORT_COLUMNS = {
    "devices.csv": ["device_id", "vehicle_id", "file_stem", "firmware"],
    "batteries.csv": ["id", "vehicle_id", "chemistry", "rated_cca", "rated_ah", "installed_at_iso", "removed_at_iso"],
    "vehicles.csv": ["id", "name", "make", "model", "year"],
    "calibration.csv": ["device_id", "read_at", "calibrated_at_iso", "volts_calibrated", "zeroed", "zero_temp_C",
                        "shunt_micro_ohm", "v_gain_ppm", "v_offset_uv", "zero_counts", "crc_proven", "crc_enforced",
                        "crc_bad", "reinits"],
    "samples": ["epoch_iso", "volts", "amps", "temp_C", "soc_pct"],
    "link": ["epoch_s", "event", "reason", "reset_reason", "uptime_ms"],
    "cranks": ["seq", "epoch_iso", "uptime_ms", "v_rest_V", "v_min_V", "v_max_V", "i_peak_A", "i_at_vmin_A", "i_max_A",
               "duration_ms", "temp_C", "r_int_ohm_RAW", "sample_count", "bucket_ms", "pre_points", "flags",
               "t_vmin_ms", "t_ipeak_ms", "t_recover_ms", "t_catch_ms", "cca_est_device", "battery_id"],
    "waveforms": ["point", "t_ms", "volts", "amps"],
    "ocv": ["epoch_iso", "volts_RAW", "temp_C", "rested_s", "soc_device_pct", "soc_method"],
    "estimator": ["read_at_iso", "anchored", "trip_chg_As", "trip_dsg_As", "gain_chg_cold", "gain_chg_cool",
                  "gain_chg_mild", "gain_chg_warm", "gain_dsg_cold", "gain_dsg_cool", "gain_dsg_mild", "gain_dsg_warm",
                  "last_ocv_volts", "last_ocv_temp_C", "last_ocv_iso", "last_ocv_rested_s", "ocv_method",
                  "ocv_v0_5to25min", "ocv_v1_25to45min", "ocv_v2_45to65min", "ocv_extrapolated", "state_saved_iso",
                  "reboots", "rated_cca", "park_as", "park_seconds", "park_rest_as", "park_rest_seconds",
                  "park_rest_semantics", "park_open"],
}
# exportBuilder.ts OCV_METHOD labels back to the board's ocv_method code (test_build_dataset.py reads the
# labels out of exportBuilder.ts and checks each one maps to its code).
EXPORT_OCV_METHOD = {"none": 0, "extrapolated_65min": 1, "true_rested_12h": 2,
                     "settled terminal voltage at 65 min (curve too flat to fit)": 3}


def load_export_dir(d):
    """An extracted in-app export (src/domain/exportBuilder.ts) mapped back to the raw table shapes.

    Lossy where the export is: soc is exported at 0.1 % (the samples are 1 per mil, so nothing is lost);
    estimator capacity_ah / min_free_heap are not exported (null here); park_rest_net is exported only as
    'net' or 'rectified', and 'rectified' maps to null (not reported), the direction that refuses to call
    a draw net. app_events are not in the export, so the OTA events of a rest are empty.
    """
    T = dict(source="export", per_device={}, app_events=[], devices=[], batteries=[], vehicles=[])
    for r in _csv_rows(os.path.join(d, "vehicles.csv")):
        T["vehicles"].append(dict(id=r["id"], name=r.get("name"), make=r.get("make") or None,
                                  model=r.get("model") or None, year=_num(r.get("year"))))
    for r in _csv_rows(os.path.join(d, "batteries.csv")):
        T["batteries"].append(dict(id=r["id"], vehicle_id=r.get("vehicle_id"), device_id=None,
                                   chemistry=_num(r.get("chemistry")), rated_cca=_num(r.get("rated_cca")),
                                   rated_ah=_num(r.get("rated_ah")), installed_at=parse_iso(r.get("installed_at_iso")),
                                   removed_at=parse_iso(r.get("removed_at_iso"))))
    devrows = _csv_rows(os.path.join(d, "devices.csv"))
    cal_all = _csv_rows(os.path.join(d, "calibration.csv"))
    newest = 0
    for dv in devrows:
        dev, stem = dv["device_id"], dv.get("file_stem") or dv["device_id"]
        T["devices"].append(dict(device_id=dev, vehicle_id=dv.get("vehicle_id") or None, firmware=dv.get("firmware") or None))
        samples = []
        for r in _csv_rows(os.path.join(d, "samples", f"{stem}.csv")):
            soc = _num(r.get("soc_pct"))
            samples.append(dict(epoch_s=parse_iso(r["epoch_iso"]), volts=_num(r["volts"]), amps=_num(r["amps"]),
                                temp_c=_num(r.get("temp_C")), soc=None if soc is None else round(soc / 100, 3)))
        if not samples:
            continue
        newest = max(newest, max(x["epoch_s"] for x in samples))
        links = [dict(epoch_s=_num(r["epoch_s"]), event=r.get("event"), reason=r.get("reason") or None,
                      reset_reason=_num(r.get("reset_reason")), uptime_ms=_num(r.get("uptime_ms")))
                 for r in _csv_rows(os.path.join(d, "samples", f"{stem}-link.csv"))]
        cranks = []
        for r in _csv_rows(os.path.join(d, "cranks", f"{stem}.csv")):
            cranks.append(dict(device_id=dev, seq=_num(r["seq"]), battery_id=r.get("battery_id") or None,
                               epoch_s=parse_iso(r.get("epoch_iso")), uptime_ms=_num(r.get("uptime_ms")),
                               v_rest=_num(r.get("v_rest_V")), v_min=_num(r.get("v_min_V")), i_peak=_num(r.get("i_peak_A")),
                               duration_ms=_num(r.get("duration_ms")), r_int=_num(r.get("r_int_ohm_RAW")),
                               cca_est=_num(r.get("cca_est_device")), temp_c=_num(r.get("temp_C")),
                               sample_count=_num(r.get("sample_count")), flags=_num(r.get("flags")),
                               bucket_ms=_num(r.get("bucket_ms")), pre_points=_num(r.get("pre_points")),
                               v_max=_num(r.get("v_max_V")), i_max=_num(r.get("i_max_A")),
                               i_at_vmin=_num(r.get("i_at_vmin_A")), t_vmin_ms=_num(r.get("t_vmin_ms")),
                               t_ipeak_ms=_num(r.get("t_ipeak_ms")), t_recover_ms=_num(r.get("t_recover_ms")),
                               t_catch_ms=_num(r.get("t_catch_ms"))))
        waves = []
        wdir = os.path.join(d, "waveforms")
        if os.path.isdir(wdir):
            pre = f"{stem}-crank-"
            for n in sorted(os.listdir(wdir)):
                if n.startswith(pre) and n.endswith(".csv") and n[len(pre):-4].isdigit():
                    pts = [[_num(r["t_ms"]), _num(r["volts"]), _num(r["amps"])] for r in _csv_rows(os.path.join(wdir, n))]
                    waves.append(dict(device_id=dev, seq=int(n[len(pre):-4]), n_points=len(pts), points=pts))
        ocv = []
        for r in _csv_rows(os.path.join(d, "ocv", f"{stem}.csv")):
            soc = _num(r.get("soc_device_pct"))
            ocv.append(dict(device_id=dev, epoch_s=parse_iso(r["epoch_iso"]), volts=_num(r.get("volts_RAW")),
                            temp_c=_num(r.get("temp_C")), soc=None if soc is None else soc / 100,
                            rested_s=_num(r.get("rested_s"))))
        est = []
        for r in _csv_rows(os.path.join(d, "estimator", f"{stem}.csv")):
            def gains(prefix):
                g = [_num(r.get(f"{prefix}_{b}")) for b in ("cold", "cool", "mild", "warm")]
                return None if all(x is None for x in g) else json.dumps(g)
            m = (r.get("ocv_method") or "").strip()
            est.append(dict(device_id=dev, read_at=parse_iso(r["read_at_iso"]), anchored=_bool(r.get("anchored")),
                            trip_chg_as=_num(r.get("trip_chg_As")), trip_dsg_as=_num(r.get("trip_dsg_As")),
                            gains_chg=gains("gain_chg"), gains_dsg=gains("gain_dsg"),
                            last_ocv_volts=_num(r.get("last_ocv_volts")), last_ocv_temp_c=_num(r.get("last_ocv_temp_C")),
                            last_ocv_epoch=parse_iso(r.get("last_ocv_iso")) or 0,
                            last_ocv_rested_s=_num(r.get("last_ocv_rested_s")),
                            state_saved_at=parse_iso(r.get("state_saved_iso")) or 0, reboots=_num(r.get("reboots")),
                            rated_cca=_num(r.get("rated_cca")),
                            ocv_method=_num(m) if _num(m) is not None else EXPORT_OCV_METHOD.get(m.lower()),
                            ocv_v0=_num(r.get("ocv_v0_5to25min")), ocv_v1=_num(r.get("ocv_v1_25to45min")),
                            ocv_v2=_num(r.get("ocv_v2_45to65min")), ocv_extrapolated=_num(r.get("ocv_extrapolated")),
                            park_as=_num(r.get("park_as")), park_seconds=_num(r.get("park_seconds")),
                            park_rest_as=_num(r.get("park_rest_as")), park_rest_seconds=_num(r.get("park_rest_seconds")),
                            park_open=_bool(r.get("park_open")),
                            park_rest_net=True if r.get("park_rest_semantics") == "net" else None,
                            capacity_ah=None, min_free_heap=None))
        cal = [dict(device_id=dev, read_at=_num(r["read_at"]), calibrated_at=parse_iso(r.get("calibrated_at_iso")) or 0,
                    volts_calibrated=_bool(r.get("volts_calibrated")), zeroed=_bool(r.get("zeroed")),
                    zero_temp_c=_num(r.get("zero_temp_C")), shunt_micro_ohm=_num(r.get("shunt_micro_ohm")),
                    v_gain_ppm=_num(r.get("v_gain_ppm")), v_offset_uv=_num(r.get("v_offset_uv")),
                    zero_counts=_num(r.get("zero_counts")), crc_proven=_bool(r.get("crc_proven")),
                    crc_enforced=_bool(r.get("crc_enforced")), crc_bad=_num(r.get("crc_bad")), reinits=_num(r.get("reinits")))
               for r in cal_all if r.get("device_id") == dev]
        T["per_device"][dev] = dict(samples=samples, cranks=cranks, estimator=est, ocv=ocv, calibration=cal,
                                    links=links, waveforms=waves)
        # the export's battery rows carry no device_id: attribute by vehicle
        for b in T["batteries"]:
            if b["device_id"] is None and b["vehicle_id"] and b["vehicle_id"] == (dv.get("vehicle_id") or None):
                b["device_id"] = dev
    T["pulled_at"] = iso(newest) if newest else None
    return T


def load_input(d):
    if any(n.startswith("samples_") and n.endswith(".json") for n in os.listdir(d)):
        return load_raw_dir(d)
    if os.path.exists(os.path.join(d, "devices.csv")):
        return load_export_dir(d)
    raise SystemExit(f"{d} is neither a raw bb-read directory (samples_<device>.json) nor an extracted export (devices.csv)")


# =============================================================================
# samples: raw CSV + clean series  (verbatim from build.py)
# =============================================================================
def fnum(x):
    return "" if x is None else repr(x)


def write_raw_csv(DS, dev, rows):
    with open(os.path.join(DS, f"samples_{dev}.csv"), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["epoch_s", "volts", "amps", "temp_c", "soc"])
        for x in rows:
            w.writerow([x["epoch_s"], fnum(x["volts"]), fnum(x["amps"]), fnum(x["temp_c"]), fnum(x["soc"])])


def clean(dev, raw):
    rows = []
    for x in raw:
        r = dict(b=x["epoch_s"], t=x["epoch_s"], v=x["volts"], a=x["amps"], traw=x["temp_c"], soc=x["soc"],
                 flags=0, keep=1)
        rows.append(r)
    # (3) clock shift + stream separation
    s = SHIFT.get(dev)
    nshift = 0
    if s:
        for r in rows:
            if s["board_from"] <= r["b"] <= s["board_to"]:
                if r["b"] <= s["old_stream_until"] and r["soc"] is not None and abs(r["soc"] - s["old_soc"]) < 1e-9:
                    continue  # pre-reboot stream: its clock was right
                r["t"] = r["b"] + s["offset_s"]
                r["flags"] |= FLAG["CLOCK_SHIFTED"]
                nshift += 1
    bb = BOOT_BURST.get(dev)
    if bb:
        for r in rows:
            if bb[0] <= r["b"] <= bb[1] and r["flags"] & FLAG["CLOCK_SHIFTED"]:
                r["flags"] |= FLAG["BOOT_BURST"] | FLAG["TEMP_INVALID"]
    fz = FREEZE.get(dev)
    if fz:
        for r in rows:
            if r["b"] >= fz["from_board"] and r["traw"] is not None and abs(r["traw"] - fz["value"]) < 1e-6:
                r["flags"] |= FLAG["TEMP_FROZEN"]
            if fz["leadup"][0] <= r["b"] <= fz["leadup"][1]:
                r["flags"] |= FLAG["TEMP_INVALID"]
    for r in rows:
        if r["v"] is None or not math.isfinite(r["v"]) or r["v"] < MIN_V:
            r["flags"] |= FLAG["VOLTS_IMPLAUSIBLE"]
            r["keep"] = 0
        if r["a"] is not None and abs(r["a"]) >= RAIL_A and r["v"] is not None and r["v"] < CHARGING_V:
            r["flags"] |= FLAG["RAIL"]
    rows.sort(key=lambda r: (r["t"], r["b"]))

    def tval(r):
        if r["traw"] is None or r["flags"] & (FLAG["TEMP_FROZEN"] | FLAG["TEMP_INVALID"]):
            return None
        return r["traw"]

    def quiet(r):
        return r["v"] < CHARGING_V and (r["a"] is None or abs(r["a"]) < LOAD_A)

    # Stream tracking on the (corrected) clock. The board logs at a 10 s or 60 s cadence; a reboot that
    # restores the clock from a persisted floor writes a second stream over time already logged, so two
    # (or more) streams interleave. A row joins the stream whose last row is one cadence back (+/-3 s)
    # with continuous temperature (<= 1.5 C) and, when both are quiet, voltage (<= 30 mV).
    live = sorted([r for r in rows if r["keep"]], key=lambda r: (r["t"], r["b"]))
    streams, active = [], []
    for r in live:
        active = [sx for sx in active if r["t"] - sx["last"]["t"] <= 130]
        best, bc = None, None
        for sx in active:
            l_ = sx["last"]
            dt = r["t"] - l_["t"]
            if dt <= 0:
                continue
            c = min(abs(dt - 10), abs(dt - 60))
            if c > 3:
                continue
            tl, tr = tval(l_), tval(r)
            if tl is not None and tr is not None and abs(tr - tl) > 1.5:
                continue
            dv = abs(r["v"] - l_["v"])
            if quiet(l_) and quiet(r) and dv > 0.03:
                continue
            cost = c + dv / 0.005 + (abs(tr - tl) / 0.1 if (tl is not None and tr is not None) else 0)
            if bc is None or cost < bc:
                best, bc = sx, cost
        if best is None:
            best = dict(id=len(streams), rows=[], last=None)
            streams.append(best)
            active.append(best)
        best["rows"].append(r)
        best["last"] = r
        r["stream"] = best["id"]
    big = sorted([sx for sx in streams if len(sx["rows"]) >= 3], key=lambda sx: sx["rows"][0]["t"])
    overlaps = []
    for i, A in enumerate(big):
        a0, a1 = A["rows"][0]["t"], A["rows"][-1]["t"]
        for B in big[i + 1:]:
            b0, b1 = B["rows"][0]["t"], B["rows"][-1]["t"]
            if b0 > a1:
                break
            lo, hi = max(a0, b0), min(a1, b1)
            na = sum(1 for r in A["rows"] if lo <= r["t"] <= hi)
            nb = sum(1 for r in B["rows"] if lo <= r["t"] <= hi)
            if na >= 3 and nb >= 3:
                # keep the stream that continues past the overlap (the board's later records use its clock)
                if abs(a1 - b1) > 30:
                    win, lose = (A, B) if a1 > b1 else (B, A)
                else:
                    win, lose = (A, B) if len(A["rows"]) >= len(B["rows"]) else (B, A)
                overlaps.append(dict(lo=lo, hi=hi, keep=win, drop=lose))
    for ov in overlaps:
        for r in ov["keep"]["rows"] + ov["drop"]["rows"]:
            if ov["lo"] <= r["t"] <= ov["hi"]:
                r["flags"] |= FLAG["MULTISTREAM_WINDOW"]
        for r in ov["drop"]["rows"]:
            if ov["lo"] - 5 <= r["t"] <= ov["hi"] + 5 and r["keep"]:
                r["keep"] = 0
                r["flags"] |= FLAG["INTERLEAVE_DROPPED"]
    clusters = []  # merged overlap windows, for faults.json
    for ov in sorted(overlaps, key=lambda o: o["lo"]):
        nd = sum(1 for r in ov["drop"]["rows"] if ov["lo"] - 5 <= r["t"] <= ov["hi"] + 5)
        if clusters and ov["lo"] - clusters[-1][1] <= 120:
            clusters[-1][1] = max(clusters[-1][1], ov["hi"]); clusters[-1][2] += 1; clusters[-1][3] += nd
        else:
            clusters.append([ov["lo"], ov["hi"], 1, nd])

    # Residual interlopers: isolated spikes against both neighbours (temperature > 2.0 C, or quiet voltage
    # > 12 mV, same sign both sides, neighbours agreeing with each other). A step change is never flagged.
    ndrop = sum(1 for r in rows if r["flags"] & FLAG["INTERLEAVE_DROPPED"])
    nspike = 0
    for _ in range(3):
        live = [r for r in rows if r["keep"]]
        hit = []
        for i in range(1, len(live) - 1):
            p, r, n = live[i - 1], live[i], live[i + 1]
            if r["t"] - p["t"] > 120 or n["t"] - r["t"] > 120:
                continue
            spike = False
            tp, tr, tn = tval(p), tval(r), tval(n)
            if None not in (tp, tr, tn):
                d1, d2 = tr - tp, tr - tn
                if abs(d1) > 2.0 and abs(d2) > 2.0 and (d1 > 0) == (d2 > 0) and abs(tp - tn) < max(abs(d1), abs(d2)) / 2:
                    spike = True
            if not spike and quiet(p) and quiet(r) and quiet(n):
                d1, d2 = r["v"] - p["v"], r["v"] - n["v"]
                if abs(d1) > 0.012 and abs(d2) > 0.012 and (d1 > 0) == (d2 > 0) and abs(p["v"] - n["v"]) < 0.006:
                    spike = True
            if spike:
                hit.append(r)
        if not hit:
            break
        for r in hit:
            r["keep"] = 0
            r["flags"] |= FLAG["INTERLEAVE_DROPPED"]
            ndrop += 1
            nspike += 1
    for r in rows:
        r["temp"] = tval(r)
    return rows, dict(shifted=nshift, interleave_dropped=ndrop, spike_dropped=nspike, multistream_windows=clusters)


def write_clean_csv(DS, dev, rows):
    with open(os.path.join(DS, f"samples_{dev}_clean.csv"), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["t_s", "epoch_s", "volts", "amps", "temp_c", "temp_raw", "soc", "keep", "flags"])
        for r in rows:
            w.writerow([r["t"], r["b"], fnum(r["v"]), fnum(r["a"]), fnum(r["temp"]), fnum(r["traw"]),
                        fnum(r["soc"]), r["keep"], r["flags"]])


# =============================================================================
# rests  (verbatim from build.py)
# =============================================================================
def parked_periods(rows):
    """restReadings.ts parkedPeriods on the clean, kept rows (true clock)."""
    out, cur, prev = [], [], None
    start_reason = None

    def close(end_reason, nxt):
        nonlocal cur
        if cur:
            out.append(dict(rows=cur, start_reason=start_reason, end_reason=end_reason,
                            next_row=nxt, prev_row=cur_prev))
        cur = []
    cur_prev = None
    for r in rows:
        gap = r["t"] - prev["t"] if prev else 0
        if prev and gap > LOG_GAP_S:
            close("hole", r)
        if r["v"] >= CHARGING_V:
            close("engine", r)
        else:
            if not cur:
                if prev is None:
                    start_reason = "log_start"
                elif gap > LOG_GAP_S:
                    start_reason = "hole"
                elif prev["v"] >= CHARGING_V:
                    start_reason = "engine"
                else:
                    start_reason = "unknown"
                cur_prev = prev
            cur.append(r)
        prev = r
    close("log_end", None)
    return out


def is_load(r):
    return r["a"] is not None and abs(r["a"]) >= LOAD_A


def integrate(rows, t0=None, t1=None):
    """Trapezoid integral of amps (A*s), skipping intervals > 120 s and rail rows. Returns net, chg, dsg."""
    net = chg = dsg = 0.0
    sel = [r for r in rows if (t0 is None or r["t"] >= t0) and (t1 is None or r["t"] <= t1)]
    for p, q in zip(sel, sel[1:]):
        dt = q["t"] - p["t"]
        if dt <= 0 or dt > 120 or (p["flags"] | q["flags"]) & FLAG["RAIL"]:
            continue
        x = (p["a"] + q["a"]) / 2 * dt
        net += x
        if x > 0:
            chg += x
        else:
            dsg += x
    return net, chg, dsg


def split_at_loads(rows):
    stretches, loads, cur, load = [], [], [], None
    for r in rows:
        if is_load(r):
            if cur:
                stretches.append(cur); cur = []
            if load and r["t"] - load[-1]["t"] <= LOAD_MERGE_S:
                load.append(r)
            else:
                if load:
                    loads.append(load)
                load = [r]
        else:
            cur.append(r)
    if cur:
        stretches.append(cur)
    if load:
        loads.append(load)
    return stretches, loads


def ocv_ema(rows):
    """Exact port of src/domain/ocvEma.ts ocvEma(). Also records the wake that closed each segment."""
    out, seg, ema, wake, prevS = [], None, 0.0, None, None

    def close(why, at=None):
        nonlocal seg, wake
        if seg:
            seg["endedBy"] = why
            if why == "wake":
                seg["closingWake"] = dict(firstS=wake["firstS"], peakA=wake["peakA"], judgedAtS=at)
            out.append(seg)
        seg = None
        wake = None
    for r in rows:
        if r["v"] is None or r["v"] < MIN_V:
            continue
        if prevS is not None and r["t"] - prevS > LOG_GAP_S:
            close("hole")
        dt = 0 if prevS is None else r["t"] - prevS
        prevS = r["t"]
        if r["v"] >= CHARGING_V:
            close("engine"); continue
        if r["a"] is not None and math.isfinite(r["a"]) and abs(r["a"]) >= LOAD_A:
            if seg:
                if wake:
                    wake["peakA"] = max(wake["peakA"], abs(r["a"]))
                else:
                    wake = dict(firstS=r["t"], peakA=abs(r["a"]))
            continue
        if seg and wake:
            dur = r["t"] - wake["firstS"]
            if dur < PAUSE_MAX_S and wake["peakA"] < PAUSE_MAX_A:
                seg["pauses"].append(dict(atS=wake["firstS"], durationS=dur, peakA=wake["peakA"]))
                wake = None
            else:
                close("wake", r["t"])
        if not seg:
            ema = r["v"]
            seg = dict(startS=r["t"], endS=r["t"], points=[], pauses=[], endedBy="end")
        else:
            ema += (r["v"] - ema) * ((1 - math.exp(-dt / TAU_S)) if dt > 0 else 0.0)
        seg["endS"] = r["t"]
        seg["points"].append((r["t"], ema))
    close("end")
    return out


def ema_at(segs, t):
    """Port of emaAt(): index of the segment holding t, and the value."""
    for i in range(len(segs) - 1, -1, -1):
        s = segs[i]
        if s["startS"] > t:
            continue
        if t > s["endS"] and s["endedBy"] != "end":
            return None
        ts = [p[0] for p in s["points"]]
        k = bisect.bisect_right(ts, t) - 1
        return i, s["points"][k]
    return None


def med(xs):
    return st.median(xs) if xs else None


def r4(x, n=4):
    return None if x is None else round(x, n)


def build_rests(dev, rows, cranks, est, ocvrows, boots, ota_events):
    kept = [r for r in rows if r["keep"]]
    periods = parked_periods(kept)
    last_raw_t = max(r["t"] for r in rows)
    if periods and periods[-1]["end_reason"] == "log_end" and last_raw_t - periods[-1]["rows"][-1]["t"] > LOG_GAP_S:
        periods[-1]["end_reason"] = "hole"
        periods[-1]["next_row"] = min((r for r in rows if r["t"] > periods[-1]["rows"][-1]["t"]), key=lambda r: r["t"])
    T = [r["t"] for r in kept]
    crank_t = sorted((c["epoch_true_s"], c["seq"]) for c in cranks if c["epoch_true_s"] is not None)
    # board OCV readings, unique by (epoch, method)
    readings = {}
    for x in est:
        if not x["last_ocv_epoch"]:
            continue
        k = (x["last_ocv_epoch"], x["ocv_method"])
        if k not in readings:
            readings[k] = dict(x=x, first=x["read_at"], last=x["read_at"], n=0)
        readings[k]["last"] = x["read_at"]; readings[k]["n"] += 1
    ocv_by_epoch = {o["epoch_s"]: o for o in ocvrows}
    est_sorted = sorted(est, key=lambda x: x["read_at"])
    est_t = [x["read_at"] for x in est_sorted]
    rests = []
    for pi, p in enumerate(periods):
        rs = p["rows"]
        t0, t1 = rs[0]["t"], rs[-1]["t"]
        dur = t1 - t0
        engine_stop = t0 if p["start_reason"] == "engine" else None
        stop_gap = (t0 - p["prev_row"]["t"]) if p["start_reason"] == "engine" else None
        stretches, loads = split_at_loads(rs)
        # ---- loads
        L = []
        for ld in loads:
            a0, a1 = ld[0]["t"], ld[-1]["t"]
            pk = max(ld, key=lambda r: abs(r["a"]))
            net, _, _ = integrate(rs, a0 - 1, a1 + 1)
            cls = []
            if a0 - t0 <= SHUTDOWN_S and engine_stop is not None:
                cls.append("shutdown")
            if any(r["flags"] & FLAG["RAIL"] for r in ld):
                cls.append("rail_fault")
            if p["end_reason"] == "engine" and t1 - a1 <= 180:
                cls.append("pre_start")
            if not cls:
                cls.append("wake")
            L.append(dict(start_s=a0, start_iso=iso(a0), since_start_s=a0 - t0, duration_s=a1 - a0,
                          peak_a=pk["a"], n_rows=len(ld), net_ah_logged=round(net / 3600, 4), kind=cls))
        Q = [dict(start_s=s[0]["t"], since_start_s=s[0]["t"] - t0, duration_s=s[-1]["t"] - s[0]["t"], n_rows=len(s))
             for s in stretches]
        # ---- temperature
        tv = [(r["t"], r["temp"]) for r in rs if r["temp"] is not None]
        nfz = sum(1 for r in rs if r["flags"] & FLAG["TEMP_FROZEN"])
        ninv = sum(1 for r in rs if r["flags"] & FLAG["TEMP_INVALID"])
        temp = None
        if tv:
            first = [v for t, v in tv if t - t0 <= 120] or [tv[0][1]]
            early = [(t, v) for t, v in tv if t - t0 <= 7200]
            pk = max(early, key=lambda x: x[1]) if early else None
            mn = min(tv, key=lambda x: x[1])
            temp = dict(start_c=r4(med(first), 3), first_valid_since_start_s=tv[0][0] - t0,
                        peak_first2h_c=pk[1] if pk else None, peak_since_start_s=(pk[0] - t0) if pk else None,
                        min_c=mn[1], min_since_start_s=mn[0] - t0, end_c=tv[-1][1],
                        fall_start_to_min_c=r4(med(first) - mn[1], 3),
                        fall_peak_to_min_c=r4((pk[1] - mn[1]) if pk else None, 3),
                        n_valid=len(tv))
        # ---- EMA
        segs = ocv_ema(rs)
        # ---- horizons
        H = {}
        for name, h in HORIZONS:
            if engine_stop is None:
                H[name] = None
                continue
            tt = engine_stop + h
            if tt > t1:
                H[name] = None
                continue
            win = [r for r in rs if abs(r["t"] - tt) <= HWIN_S]
            qv = [r["v"] for r in win if not is_load(r)]
            nload = sum(1 for r in win if is_load(r))
            prior_loads = [l for l in L if l["start_s"] + l["duration_s"] <= tt]
            last_end = max([l["start_s"] + l["duration_s"] for l in prior_loads], default=None)
            tw = [r["temp"] for r in win if r["temp"] is not None]
            e = ema_at(segs, tt)
            rec = dict(target_s=tt, v=r4(med(qv)) if (len(qv) >= 3 and nload == 0) else None,
                       v_any=r4(med(qv)) if len(qv) >= 3 else None, n_quiet=len(qv), n_load=nload,
                       since_last_load_end_s=(tt - last_end) if last_end is not None else None,
                       temp_c=r4(med(tw), 3), temp_n=len(tw),
                       temp_frozen=any(r["flags"] & FLAG["TEMP_FROZEN"] for r in win))
            if e is None:
                rec.update(ema_v=None, ema_seg=None)
            else:
                si, (pt, pv) = e
                restarts = segs[:si]
                wake_restarts = [s for s in restarts if s["endedBy"] == "wake" and s["closingWake"]["firstS"] - engine_stop > SHUTDOWN_S]
                seg = segs[si]
                rec.update(ema_v=r4(pv, 5), ema_point_s=pt, ema_seg_start_since_stop_s=seg["startS"] - engine_stop,
                           ema_restarts_before=si, ema_wake_restarts_before=len(wake_restarts),
                           ema_pauses_before=sum(1 for q in seg["pauses"] if q["atS"] <= tt) + sum(len(s["pauses"]) for s in restarts),
                           ema_recovering=(si > 0 and pt - seg["startS"] < REST_MIN_S))
            H[name] = rec
        ema_summary = [dict(start_s=s["startS"], end_s=s["endS"], endedBy=s["endedBy"], n_points=len(s["points"]),
                            pauses=len(s["pauses"]), closing_wake=s.get("closingWake"),
                            last_v=r4(s["points"][-1][1], 5) if s["points"] else None) for s in segs]
        # ---- board readings during the rest
        B = []
        for (ep, m), d in sorted(readings.items()):
            x = d["x"]
            et = ep + shift_of(dev, ep)
            if not (t0 - 60 <= et <= t1 + 60):
                continue
            o = ocv_by_epoch.get(ep)
            rested = x["last_ocv_rested_s"]
            B.append(dict(epoch_s=ep, epoch_true_s=et, iso=iso(et), method=m,
                          method_name={1: "Extrapolated", 2: "TrueRested", 3: "SettledTerminal"}.get(m, str(m)),
                          volts=r4(x["last_ocv_volts"], 5), temp_c=x["last_ocv_temp_c"],
                          temp_frozen=(dev in FREEZE and x["last_ocv_temp_c"] is not None and abs(x["last_ocv_temp_c"] - 19.625) < 1e-6 and et >= FREEZE[dev]["from_board"]),
                          rested_s=rested, v0=r4(x["ocv_v0"], 5), v1=r4(x["ocv_v1"], 5), v2=r4(x["ocv_v2"], 5),
                          extrapolated=r4(x["ocv_extrapolated"], 5),
                          board_rest_clock_start_s=(et - rested) if rested is not None else None,
                          board_rest_clock_start_since_stop_s=(et - rested - engine_stop) if (rested is not None and engine_stop) else None,
                          since_stop_s=(et - engine_stop) if engine_stop else None,
                          first_read_at=d["first"], last_read_at=d["last"], n_reads=d["n"],
                          in_ocv_readings=o is not None, cloud_soc=(o["soc"] if o else None)))
        # QA: the logged samples at the reading's own time (clock alignment and scale check)
        for b_ in B:
            et = b_["epoch_true_s"]
            w = [r["v"] for r in rs if abs(r["t"] - et) <= 120 and not is_load(r)]
            b_["logged_v_pm2min"] = r4(med(w)) if w else None
            b_["logged_minus_board_mV"] = round((med(w) - b_["volts"]) * 1000, 1) if w else None
            if b_["method"] in (1, 3) and b_.get("board_rest_clock_start_s") is not None:
                s0 = b_["board_rest_clock_start_s"]
                w2 = [r["v"] for r in kept if s0 + 2700 <= r["t"] < s0 + 3900]
                b_["logged_w2_mean"] = r4(st.mean(w2), 5) if w2 else None
                b_["logged_w2_minus_board_v2_mV"] = round((st.mean(w2) - b_["v2"]) * 1000, 1) if (w2 and b_["v2"]) else None
        # cloud OCV rows not seen in estimator_state
        seen = {b["epoch_s"] for b in B}
        for o in ocvrows:
            et = o["epoch_s"] + shift_of(dev, o["epoch_s"])
            if t0 - 60 <= et <= t1 + 60 and o["epoch_s"] not in seen:
                B.append(dict(epoch_s=o["epoch_s"], epoch_true_s=et, iso=iso(et), method=None, method_name="ocv_readings only",
                              volts=r4(o["volts"], 5), temp_c=o["temp_c"], rested_s=o["rested_s"], cloud_soc=o["soc"],
                              in_ocv_readings=True))
        # estimator reads during the rest, and the first read after it
        i0, i1 = bisect.bisect_left(est_t, t0), bisect.bisect_right(est_t, t1)
        during = est_sorted[i0:i1]
        no_reading = sum(1 for x in during if not x["last_ocv_epoch"] or x["last_ocv_epoch"] + shift_of(dev, x["last_ocv_epoch"]) < t0 - 60)

        def est_pick(x):
            if x is None:
                return None
            keys = ["read_at", "anchored", "trip_chg_as", "trip_dsg_as", "park_as", "park_seconds", "park_rest_as",
                    "park_rest_seconds", "park_open", "park_rest_net", "reboots", "gains_chg", "gains_dsg", "capacity_ah"]
            return {k: x.get(k) for k in keys}
        after = est_sorted[i1] if i1 < len(est_sorted) and est_sorted[i1]["read_at"] - t1 <= 6 * 3600 else None
        before = est_sorted[i0 - 1] if i0 > 0 else None
        # soc anchor jumps in the board's published counter
        J = []
        for p_, q_ in zip(rs, rs[1:]):
            if p_["soc"] is None or q_["soc"] is None or q_["t"] - p_["t"] > 120:
                continue
            dsoc = q_["soc"] - p_["soc"]
            if abs(dsoc) >= 0.004:
                J.append(dict(t_s=q_["t"], iso=iso(q_["t"]), soc_from=p_["soc"], soc_to=q_["soc"], delta=r4(dsoc, 4),
                              since_stop_s=(q_["t"] - engine_stop) if engine_stop else None,
                              rail_or_burst=bool((p_["flags"] | q_["flags"]) & (FLAG["RAIL"] | FLAG["BOOT_BURST"]))))
        for j_ in J:
            j_["matches_visible_board_reading"] = any(abs(j_["t_s"] - b_["epoch_true_s"]) <= 180 for b_ in B)
        # ---- drive before (from the end of the previous substantial rest)
        drive = None
        if p["start_reason"] == "engine":
            # walk back over short parked periods
            j = pi - 1
            short_stops = 0
            while j >= 0 and (periods[j]["rows"][-1]["t"] - periods[j]["rows"][0]["t"]) < SUBSTANTIAL_REST_S \
                    and periods[j]["end_reason"] == "engine" and periods[j]["start_reason"] == "engine":
                short_stops += 1
                j -= 1
            if j >= 0 and periods[j]["end_reason"] == "engine":
                d0 = periods[j]["next_row"]["t"]
                complete = True
            elif j >= 0 and periods[j]["next_row"] is not None:
                # previous period ended by a hole: the drive began somewhere after it
                d0 = periods[j]["next_row"]["t"]
                complete = False
            else:
                d0 = T[0]
                complete = False
            i_a, i_b = bisect.bisect_left(T, d0), bisect.bisect_left(T, t0)
            dr = kept[i_a:i_b]
            if dr:
                net, chg, dsg = integrate(dr)
                eng = [r for r in dr if r["v"] >= CHARGING_V]
                maxgap = max([q["t"] - p0["t"] for p0, q in zip(dr, dr[1:])], default=0)
                cr = [sq for tt_, sq in crank_t if d0 - 120 <= tt_ <= t0]
                drive = dict(start_s=d0, start_iso=iso(d0), duration_s=t0 - d0, n_rows=len(dr),
                             engine_on_s_logged=sum(min(q["t"] - p0["t"], 120) for p0, q in zip(dr, dr[1:]) if p0["v"] >= CHARGING_V),
                             net_ah_logged=round(net / 3600, 4), chg_ah_logged=round(chg / 3600, 4), dsg_ah_logged=round(dsg / 3600, 4),
                             peak_v=max(r["v"] for r in dr), mean_v_engine=r4(st.mean(r["v"] for r in eng)) if eng else None,
                             max_gap_s=maxgap, short_stops_inside=short_stops, cranks=cr,
                             complete=complete and maxgap <= LOG_GAP_S,
                             temp_mean_c=r4(st.mean([r["temp"] for r in dr if r["temp"] is not None]), 3) if any(r["temp"] is not None for r in dr) else None)
        # ---- faults per rest
        F = {}
        if nfz:
            F["temp_frozen_rows"] = nfz
        if ninv:
            F["temp_invalid_rows"] = ninv
        if any(r["flags"] & FLAG["RAIL"] for r in rs):
            F["rail_fault_rows"] = sum(1 for r in rs if r["flags"] & FLAG["RAIL"])
        nsh = sum(1 for r in rs if r["flags"] & FLAG["CLOCK_SHIFTED"])
        if nsh:
            F["clock_shifted_rows"] = nsh
            F["clock_shift_s"] = 261
        if any(r["flags"] & FLAG["BOOT_BURST"] for r in rs):
            F["boot_burst"] = True
        # dropped interleave rows inside the rest span
        drop_n = sum(1 for r in rows if not r["keep"] and r["flags"] & FLAG["INTERLEAVE_DROPPED"] and t0 <= r["t"] <= t1)
        if drop_n:
            F["interleave_rows_dropped"] = drop_n
        ms = sum(1 for r in rs if r["flags"] & FLAG["MULTISTREAM_WINDOW"])
        if ms:
            F["multistream_window_rows"] = ms
        gaps = [(p0["t"], q["t"] - p0["t"]) for p0, q in zip(rs, rs[1:]) if q["t"] - p0["t"] > 75]
        if gaps:
            F["internal_gaps"] = [dict(at_s=a, at_iso=iso(a), gap_s=g) for a, g in gaps]
        if p["start_reason"] in ("hole", "log_start"):
            F["start_after_hole_s"] = (t0 - p["prev_row"]["t"]) if p["prev_row"] else None
        if p["end_reason"] == "hole":
            F["end_by_hole_s"] = p["next_row"]["t"] - t1
        if stop_gap is not None and stop_gap > 30:
            F["engine_stop_uncertain_s"] = stop_gap
        bd = [b_ for b_ in boots if t0 <= b_["boot_true_s"] <= t1]
        if bd:
            F["boots_during"] = bd
        if before is not None and after is not None and before.get("reboots") is not None and after.get("reboots") is not None:
            dr_ = after["reboots"] - before["reboots"]
            if dr_ != 0:
                F["reboot_counter_delta_bracketing"] = dr_
        ota = [o for o in ota_events if t0 <= o["t"] <= t1]
        if ota:
            F["ota_during"] = ota
        if EARLY_ERA_END.get(dev) and t0 < EARLY_ERA_END[dev]:
            F["early_firmware_era"] = True
        fws, fwe = fw_at(dev, t0), fw_at(dev, t1)
        quality = dict(
            engine_stop_known=bool(engine_stop is not None and stop_gap is not None and stop_gap <= 30),
            temp_ok=not (nfz or ninv),
            clock_ok=not (F.get("early_firmware_era") or ms or drop_n),
        )
        quality["primary_set"] = quality["engine_stop_known"] and quality["clock_ok"]
        rests.append(dict(
            id=f"{dev}-{t0}", device=dev, idx=None, start_s=t0, start_iso=iso(t0), end_s=t1, end_iso=iso(t1),
            duration_s=dur, duration_h=round(dur / 3600, 3), start_reason=p["start_reason"], end_reason=p["end_reason"],
            engine_stop_s=engine_stop, engine_stop_gap_s=stop_gap, n_rows=len(rs),
            firmware_start=fws, firmware_end=fwe,
            loads=L, n_loads=len(L), n_wake_loads=sum(1 for l in L if l["kind"] == ["wake"]),
            quiet_stretches=Q, longest_quiet_s=max([q["duration_s"] for q in Q], default=0),
            temperature=temp, drive_before=drive,
            board_ocv=B, soc_jumps=J,
            estimator_reads=dict(n_during=len(during), n_without_reading_for_this_rest=no_reading,
                                 last_before=est_pick(before), last_during=est_pick(during[-1] if during else None),
                                 first_after=est_pick(after)),
            horizons=H, ema_segments=ema_summary,
            soc_counter_start=rs[0]["soc"], soc_counter_end=rs[-1]["soc"],
            net_ah_logged=round(integrate(rs)[0] / 3600, 4),
            quality=quality, faults=F))
    return rests


# =============================================================================
# counts (port of analysis2/dataset/scripts/counts.py; same keys, same order)
# =============================================================================
def counts(R, devices=DEVS):
    HS = [("4h", 14400), ("8h", 28800), ("12h", 43200), ("24h", 86400), ("36h", 129600)]
    out = {}
    for dev in devices:
        rs = [r for r in R if r["device"] == dev]
        d = {}
        d["rests_total"] = len(rs)
        d["by_start_reason"] = dict(Counter(r["start_reason"] for r in rs))
        d["by_end_reason"] = dict(Counter(r["end_reason"] for r in rs))
        bins = [("<10min", 0, 600), ("10min-1h", 600, 3600), ("1-4h", 3600, 14400), ("4-12h", 14400, 43200),
                ("12-24h", 43200, 86400), (">=24h", 86400, 10 ** 9)]
        d["by_duration"] = {n: sum(1 for r in rs if a <= r["duration_s"] < b) for n, a, b in bins}
        eng = [r for r in rs if r["engine_stop_s"] is not None]
        prim = [r for r in eng if r["quality"]["primary_set"]]
        d["engine_stop_rests"] = len(eng)
        d["primary_set_rests"] = len(prim)
        d["primary_set_ge_1h"] = sum(1 for r in prim if r["duration_s"] >= 3600)
        reach = {}
        for name, h in HS:
            rr = [r for r in eng if r["end_s"] - r["engine_stop_s"] >= h]
            rp = [r for r in prim if r["end_s"] - r["engine_stop_s"] >= h]
            nowake = [r for r in rr if r["horizons"][name] and r["horizons"][name].get("ema_v") is not None
                      and r["horizons"][name]["ema_wake_restarts_before"] == 0]
            noload = [r for r in rr if not any(l["kind"] == ["wake"] and l["since_start_s"] < h for l in r["loads"])]
            vok = [r for r in rr if r["horizons"][name] and r["horizons"][name]["v"] is not None]
            reach[name] = dict(reach=len(rr), reach_primary=len(rp),
                               no_wake_restart_before=len(nowake), no_wake_restart_ids=[r["id"] for r in nowake],
                               no_wake_load_at_all_before=len(noload),
                               canonical_v_available=len(vok),
                               ema_available=sum(1 for r in rr if r["horizons"][name] and r["horizons"][name].get("ema_v") is not None),
                               temp_frozen_at_horizon=sum(1 for r in rr if r["horizons"][name] and r["horizons"][name]["temp_frozen"]))
        d["reach"] = reach
        allh = ["5m", "15m", "30m", "65m", "2h", "4h", "6h", "8h", "12h", "18h", "24h", "36h"]
        d["canonical_v_available_by_horizon"] = {h: sum(1 for r in eng if r["horizons"][h] and r["horizons"][h]["v"] is not None) for h in allh}
        d["v_any_available_by_horizon"] = {h: sum(1 for r in eng if r["horizons"][h] and r["horizons"][h]["v_any"] is not None) for h in allh}
        d["ema_available_by_horizon"] = {h: sum(1 for r in eng if r["horizons"][h] and r["horizons"][h].get("ema_v") is not None) for h in allh}
        br = [(r["id"], b) for r in rs for b in r["board_ocv"]]
        d["board_readings_in_rests"] = dict(Counter(b["method_name"] for _, b in br))
        d["rests_with_board_12h"] = sorted({i for i, b in br if b["method"] == 2})
        d["rests_with_board_12h_n"] = len(d["rests_with_board_12h"])
        d["rests_with_board_65min"] = sorted({i for i, b in br if b["method"] in (1, 3)})
        fz = [r for r in rs if r["faults"].get("temp_frozen_rows")]
        d["rests_with_frozen_temp"] = len(fz)
        d["rests_temp_not_ok"] = sum(1 for r in rs if not r["quality"]["temp_ok"])
        for lab, h in (("ge_1h", 3600), ("ge_4h", 14400), ("ge_12h", 43200)):
            d[f"rests_{lab}_temp_removed"] = sum(1 for r in rs if r["duration_s"] >= h and not r["quality"]["temp_ok"])
            d[f"rests_{lab}"] = sum(1 for r in rs if r["duration_s"] >= h)
            d[f"primary_{lab}_temp_removed"] = sum(1 for r in prim if r["duration_s"] >= h and not r["quality"]["temp_ok"])
            d[f"primary_{lab}"] = sum(1 for r in prim if r["duration_s"] >= h)
        d["fault_counts"] = dict(Counter(k for r in rs for k in r["faults"]))
        d["firmware_at_start"] = dict(Counter(r["firmware_start"] for r in rs if r["duration_s"] >= 3600))
        out[dev] = d
    return out


# =============================================================================
# fixture additions: dq bits, crank ctx, waveforms, annotations, header
# =============================================================================
def dq_bits(dev, r):
    """Plan 4.2 bits for one clean row. The dataset flags keep their bit numbers; seeds are added."""
    b = r["flags"]  # TEMP_FROZEN..MULTISTREAM_WINDOW are bit-identical to 4.2's first eight kinds
    gt = GROUND_TEST.get(dev)
    if gt and gt[0] <= r["t"] < gt[1]:
        b |= DQ["GROUND_TEST"]
    if EARLY_ERA_END.get(dev) and r["t"] < EARLY_ERA_END[dev]:
        b |= DQ["EARLY_FW_ERA"]
    cu = CLOCK_UNRELIABLE_UNTIL.get(dev)
    if cu and r["t"] < cu:
        b |= DQ["CLOCK_UNRELIABLE"]
    return b


def crank_ctx(dev, c, kept, kept_t, all_cranks):
    """Context a backtest needs beside each crank record, computed on the kept rows on the true clock."""
    t = c["epoch_true_s"]
    ctx = dict(epochTrueS=t, firmware=fw_at(dev, t) if t is not None else None)
    ctx["captureRev"] = CAPTURE_REV_BY_FW.get(ctx["firmware"]) if ctx["firmware"] is not None else None
    ctx["tempFrozen"] = bool(c["temp_frozen"])
    ctx["railFault"] = bool(c["rail_fault"])
    gt = GROUND_TEST.get(dev)
    ctx["groundTest"] = bool(gt and t is not None and gt[0] <= t < gt[1])
    if t is None:
        ctx.update(hSinceEngine=None, preQuietV=None, soaked=None, rested8h=None, pairId=None)
        return ctx
    lo, hi = bisect.bisect_left(kept_t, t - CTX_ENGINE_LOOKBACK_S), bisect.bisect_right(kept_t, t - CTX_ENGINE_GUARD_S)
    win = kept[lo:hi]
    eng = [r for r in win if r["v"] >= CHARGING_V]
    h = round((t - eng[-1]["t"]) / 3600, 4) if eng else None
    ctx["hSinceEngine"] = h
    # With no engine row in the 30 h look-back the answer is "30 h or more" only if the log covers the
    # whole window with no hole; otherwise it is unknown (null), never assumed rested.
    covered = bool(win) and win[0]["t"] - (t - CTX_ENGINE_LOOKBACK_S) <= LOG_GAP_S and \
        (t - CTX_ENGINE_GUARD_S) - win[-1]["t"] <= LOG_GAP_S and \
        all(q["t"] - p["t"] <= LOG_GAP_S for p, q in zip(win, win[1:]))
    if h is not None:
        # hSinceEngine is the time since the last LOGGED engine row. Across a log hole over LOG_GAP_S the
        # engine may have run unlogged, so h is then only an upper bound: False stays False (a hole can only
        # shorten the true rest), but True needs the hole-free tail alone - from the first row after the
        # last hole to the crank - to reach the threshold; otherwise the answer is unknown (null).
        tail = kept[bisect.bisect_left(kept_t, eng[-1]["t"]):hi]
        ends = [p["t"] for p in tail] + [t - CTX_ENGINE_GUARD_S]
        holes = [k for k in range(1, len(ends)) if ends[k] - ends[k - 1] > LOG_GAP_S]
        if not holes:
            sure_h = h
        elif holes[-1] < len(tail):
            sure_h = (t - tail[holes[-1]]["t"]) / 3600
        else:
            sure_h = 0.0  # the hole runs up to the crank's guard: nothing is known about the rest
        ctx["soaked"], ctx["rested8h"] = (
            False if h < thr else True if sure_h >= thr else None for thr in (CTX_SOAKED_H, CTX_RESTED_H))
    elif covered:
        ctx["soaked"], ctx["rested8h"] = True, True
    else:
        ctx["soaked"], ctx["rested8h"] = None, None
    a, b = bisect.bisect_left(kept_t, t - CTX_PRE_QUIET[0]), bisect.bisect_right(kept_t, t - CTX_PRE_QUIET[1])
    qv = [r["v"] for r in kept[a:b] if r["v"] < CHARGING_V and (r["a"] is None or abs(r["a"]) < LOAD_A)]
    ctx["preQuietV"] = r4(med(qv), 4) if qv else None
    # pairId: the seq of the first crank of a back-to-back group (each within 20 min of the previous one)
    ts = sorted((x["epoch_true_s"], x["seq"]) for x in all_cranks if x["epoch_true_s"] is not None)
    k = ts.index((t, c["seq"]))
    j = k
    while j > 0 and ts[j][0] - ts[j - 1][0] <= CTX_PAIR_S:
        j -= 1
    in_group = (k > 0 and ts[k][0] - ts[k - 1][0] <= CTX_PAIR_S) or (k + 1 < len(ts) and ts[k + 1][0] - ts[k][0] <= CTX_PAIR_S)
    ctx["pairId"] = ts[j][1] if in_group else None
    return ctx


def trim_waveform(w, crank):
    """[trigger - 50 ms, trigger + 500 ms] at full rate, on the stored tMs axis (trigger = tMs 0).

    The cloud stores tMs rounded to whole ms; i0 is the index of the first kept point in the stored record,
    so the exact axis (i0 + j - pre_points) * bucket_ms can be rebuilt where the bucket is known."""
    pts = w["points"]
    keep = [(k, p) for k, p in enumerate(pts) if p[0] is not None and WAVE_TRIM_MS[0] <= p[0] <= WAVE_TRIM_MS[1]]
    if not keep:
        return None
    return dict(seq=w["seq"], i0=keep[0][0], nStored=len(pts), points=[p for _, p in keep],
                preIndex=crank.get("pre_points") if crank else None)


def interval_runs(times, gap):
    """Merge sorted times into [from, to] runs where consecutive times are <= gap apart."""
    out = []
    for t in times:
        if out and t - out[-1][1] <= gap:
            out[-1][1] = t
        else:
            out.append([t, t])
    return out


def annotations_for(dev, rows, cinfo):
    """Plan 4.2 annotations, source 'analysis'. from_s inclusive, to_s exclusive, null = still open.
    Times are the TRUE clock except CLOCK_SHIFTED, whose interval is on the BOARD clock (it is what maps a
    board epoch to a true one; params.offset_s is added)."""
    A = []
    last_t = max(r["t"] for r in rows)

    def add(kind, a, b, params=None):
        x = dict(kind=kind, from_s=int(a), to_s=None if b is None else int(b), source="analysis")
        if params:
            x["params"] = params
        A.append(x)
    fz = FREEZE.get(dev)
    if fz:
        frz = [r["t"] for r in rows if r["flags"] & FLAG["TEMP_FROZEN"]]
        if frz:
            # open: the sensor was still frozen at the last row of the pull
            add("TEMP_FROZEN", min(frz), None if max(frz) == max(r["t"] for r in rows if r["traw"] is not None) else max(frz) + 1,
                dict(value_c=fz["value"]))
        add("TEMP_INVALID", fz["leadup"][0] + shift_of(dev, fz["leadup"][0]), fz["leadup"][1] + shift_of(dev, fz["leadup"][1]) + 1)
    bb = BOOT_BURST.get(dev)
    if bb:
        add("BOOT_BURST", bb[0] + shift_of(dev, bb[0]), bb[1] + shift_of(dev, bb[1]) + 1)
        add("TEMP_INVALID", bb[0] + shift_of(dev, bb[0]), bb[1] + shift_of(dev, bb[1]) + 1)
    for r in rows:
        if r["flags"] & FLAG["RAIL"]:
            add("RAIL", r["t"], r["t"] + 1, dict(amps=r["a"]))
    s = SHIFT.get(dev)
    if s:
        # The board window also holds the last rows of the PRE-REBOOT stream (board <= old_stream_until with
        # soc == old_soc), whose clock was right and which are NOT shifted. The rows already carry their true
        # epoch_s and the CLOCK_SHIFTED bit; the exception is carried here so a consumer that re-times from
        # the annotation cannot move those rows onto the new stream.
        add("CLOCK_SHIFTED", s["board_from"], s["board_to"] + 1,
            dict(offset_s=s["offset_s"], board_clock=1, old_stream_board_to=s["old_stream_until"] + 1, old_stream_soc=s["old_soc"]))
    drop = sorted(r["t"] for r in rows if r["flags"] & FLAG["INTERLEAVE_DROPPED"])
    for a, b in interval_runs(drop, 130):
        add("INTERLEAVED", a, b + 1)
    bench = sorted(r["t"] for r in rows if r["flags"] & FLAG["VOLTS_IMPLAUSIBLE"])
    for a, b in interval_runs(bench, LOG_GAP_S):
        add("BENCH", a, None if b == last_t else b + 1)
    for a, b, n, nd in cinfo["multistream_windows"]:
        add("MULTISTREAM_WINDOW", a, b + 1, dict(stream_overlaps=n, rows_dropped_by_tracker=nd))
    gt = GROUND_TEST.get(dev)
    if gt:
        add("GROUND_TEST", gt[0], gt[1], dict(provisional=1))
    if EARLY_ERA_END.get(dev):
        add("EARLY_FW_ERA", min(r["t"] for r in rows), EARLY_ERA_END[dev])
    cu = CLOCK_UNRELIABLE_UNTIL.get(dev)
    if cu:
        add("CLOCK_UNRELIABLE", min(r["t"] for r in rows), cu)
    A.sort(key=lambda x: (x["from_s"], x["kind"], -1 if x["to_s"] is None else x["to_s"]))
    return A


def pick_battery(dev, batteries, period):
    """The battery installed on this device over the fixture period (plan B1.1 header.battery)."""
    cands = [b for b in batteries if b.get("device_id") == dev]
    cands = [b for b in cands if (b.get("removed_at") in (None, 0) or b["removed_at"] > period[0])
             and (b.get("installed_at") in (None, 0) or b["installed_at"] <= period[1])]
    if len(cands) != 1:
        return None
    return cands[0]


def vehicle_label(v):
    if not v:
        return ""
    year = v.get("year")
    year = year if isinstance(year, int) and 1900 <= year <= 2100 else None  # 7402's vehicle says 80000
    return " ".join(str(x) for x in (year, v.get("make"), v.get("model")) if x not in (None, ""))


def check_forbidden(obj, path="$"):
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in FORBIDDEN_KEYS or "owner" in k.lower() or "email" in k.lower():
                raise SystemExit(f"refusing to write forbidden column {path}.{k}")
            check_forbidden(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj[:3]):
            check_forbidden(v, f"{path}[{i}]")
        if obj and isinstance(obj[0], dict):
            keys = set().union(*(x.keys() for x in obj if isinstance(x, dict)))
            for k in keys:
                if k in FORBIDDEN_KEYS or "owner" in k.lower() or "email" in k.lower():
                    raise SystemExit(f"refusing to write forbidden column {path}[].{k}")


def pack_input(dev, T, rows, cinfo, cranks, est, ocvrows, cal, waves):
    kept = [r for r in rows if r["keep"]]
    kept_t = [r["t"] for r in kept]
    period = (min(r["t"] for r in rows), max(r["t"] for r in rows))
    batt = pick_battery(dev, T["batteries"], period)
    dvrow = next((x for x in T["devices"] if x.get("device_id") == dev), None)
    veh = None
    if dvrow and dvrow.get("vehicle_id"):
        veh = next((v for v in T["vehicles"] if v.get("id") == dvrow["vehicle_id"]), None)
    samples = []
    for r in rows:
        samples.append([r["t"], r["b"], r["v"], r["a"], r["traw"], r["soc"], dq_bits(dev, r)])
    by_seq = {c["seq"]: c for c in cranks}
    out_cranks = []
    for c in sorted(cranks, key=lambda x: x["seq"]):
        row = {k: v for k, v in c.items() if k not in ("epoch_true_s", "firmware", "temp_frozen", "rail_fault", "device_id")}
        out_cranks.append(dict(row=row, ctx=crank_ctx(dev, c, kept, kept_t, cranks)))
    out_w = []
    dropped = dict(waveforms_no_crank=0, waveforms_empty_window=0)
    for w in sorted(waves, key=lambda x: x["seq"]):
        if w["seq"] not in by_seq:
            # a waveform newer than the crank pull (733a #96: waveforms were pulled ~5 h after the cranks):
            # no record to hang it on. Counted in header.row_counts, never silently lost.
            dropped["waveforms_no_crank"] += 1
            continue
        tw = trim_waveform(w, by_seq[w["seq"]])
        if tw:
            out_w.append(tw)
        else:
            dropped["waveforms_empty_window"] += 1
    by_table = T.get("pulled_at_by_table", {})
    pulled_at_by_section = {sec: by_table.get(f"{tab}_{dev}", T["pulled_at"]) for sec, tab in (
        ("samples", "samples"), ("cranks", "crank_events"), ("waveforms", "waveforms"), ("estimator", "estimator_state"),
        ("calibration", "device_calibration"), ("ocvReadings", "ocv_readings"))}
    strip = ("device_id", "synced_at")
    out = dict(
        format="bbfx-input/1", device=dev, source=T["source"], pulled_at=T["pulled_at"],
        pulled_at_by_section=pulled_at_by_section, dropped=dropped,
        period=dict(from_s=period[0], to_s=period[1]),
        battery=None if batt is None else dict(id=batt["id"], chemistry=batt.get("chemistry"), rated_cca=batt.get("rated_cca"),
                                               rated_ah=batt.get("rated_ah"), installed_at=batt.get("installed_at") or None),
        vehicle=dict(make_model_year=vehicle_label(veh)),
        sample_columns=["epoch_s", "board_epoch_s", "volts", "amps", "temp_c", "soc", "dq"],
        samples=samples,
        cranks=out_cranks,
        waveforms=out_w,
        estimator=[{k: v for k, v in x.items() if k not in strip} for x in sorted(est, key=lambda x: x["read_at"])],
        calibration=[dict({k: v for k, v in x.items() if k not in strip}, firmware=fw_at(dev, x["read_at"]))
                     for x in sorted(cal, key=lambda x: x["read_at"])],
        ocvReadings=[{k: v for k, v in x.items() if k not in strip} for x in sorted(ocvrows, key=lambda x: x["epoch_s"])],
        annotations=annotations_for(dev, rows, cinfo),
        firmware_timeline=[dict(from_s=a, to_s=b, version=v) for a, b, v, _src in FW.get(dev, [])],
        flag_counts={k: sum(1 for s in samples if s[6] & b) for k, b in DQ.items()},
    )
    check_forbidden(out)
    return out


# =============================================================================
# build
# =============================================================================
def build(input_dir, DS, devices=None, write_csv=True):
    bad = [d for d in (devices or []) if d in EXCLUDED_DEVICES]
    if bad:
        raise SystemExit(f"refusing to build simulator/bench devices {bad}")
    T = load_input(input_dir)
    os.makedirs(DS, exist_ok=True)
    devs = [d for d in (devices or sorted(T["per_device"].keys())) if d in T["per_device"] and d not in EXCLUDED_DEVICES]
    summary = {"pulled_at_utc": T["pulled_at"], "source": T["source"], "devices": {}}
    allrests = []
    faults = {"definitions": {k: v for k, v in FLAG.items()}, "devices": {}}
    out_cranks, out_est, out_ocv, out_cal, out_ae = {}, {}, {}, {}, {}
    ae_all = T["app_events"]
    packs = {}
    for dev in devs:
        P = T["per_device"][dev]
        raw = sorted(P["samples"], key=lambda x: x["epoch_s"])
        if write_csv:
            write_raw_csv(DS, dev, raw)
        rows, cinfo = clean(dev, raw)
        if write_csv:
            write_clean_csv(DS, dev, rows)
        cranks = [dict(c) for c in P["cranks"]]
        for c in cranks:
            c["epoch_true_s"] = (c["epoch_s"] + shift_of(dev, c["epoch_s"])) if c.get("epoch_s") else None
            c["firmware"] = fw_at(dev, c["epoch_true_s"]) if c["epoch_true_s"] is not None else None
            c["temp_frozen"] = bool(dev in FREEZE and c["temp_c"] is not None and abs(c["temp_c"] - 19.625) < 0.01
                                    and c["epoch_true_s"] is not None and c["epoch_true_s"] >= FREEZE[dev]["from_board"])
            c["rail_fault"] = bool(c.get("i_at_vmin") is not None and c["i_at_vmin"] >= RAIL_A)
        est = [dict(x) for x in P["estimator"]]
        for x in est:
            x["last_ocv_epoch_true_s"] = (x["last_ocv_epoch"] + shift_of(dev, x["last_ocv_epoch"])) if x["last_ocv_epoch"] else None
            x["state_saved_at_true_s"] = (x["state_saved_at"] + shift_of(dev, x["state_saved_at"])) if x["state_saved_at"] else None
            x["last_ocv_temp_frozen"] = bool(dev in FREEZE and x["last_ocv_temp_c"] is not None and abs(x["last_ocv_temp_c"] - 19.625) < 1e-6
                                             and x["last_ocv_epoch"] and x["last_ocv_epoch"] >= FREEZE[dev]["from_board"])
        ocvrows = [dict(o) for o in P["ocv"]]
        for o in ocvrows:
            o["epoch_true_s"] = o["epoch_s"] + shift_of(dev, o["epoch_s"])
            o["temp_frozen"] = bool(dev in FREEZE and o["temp_c"] is not None and abs(o["temp_c"] - 19.625) < 1e-6
                                    and o["epoch_s"] >= FREEZE[dev]["from_board"])
        cal = P["calibration"]
        links = P["links"]
        boots = []
        for x in links:
            if x["event"] == "up" and x["uptime_ms"] is not None:
                b = x["epoch_s"] - x["uptime_ms"] / 1000.0
                if not any(abs(b - y["boot_true_s"]) <= 10 for y in boots):
                    boots.append(dict(boot_true_s=round(b), boot_iso=iso(round(b)), reset_reason=x["reset_reason"],
                                      reason_text=(x["reason"] or "")[:60], first_seen_s=x["epoch_s"]))
        ae = [x for x in ae_all if x["device_id"] == dev]
        ota = [dict(t=round(x["epoch_ms"] / 1000), iso=iso(round(x["epoch_ms"] / 1000)), code=x["code"], message=x["message"])
               for x in ae if x["code"].startswith("ota.")]
        rests = build_rests(dev, rows, cranks, est, ocvrows, boots, ota)
        for i, r in enumerate(rests):
            r["idx"] = i
        allrests += rests
        out_cranks[dev] = cranks
        out_est[dev] = est
        out_ocv[dev] = ocvrows
        out_cal[dev] = cal
        fwseen = {}
        for x in ae:
            if x["firmware"]:
                t = x["epoch_ms"] / 1000
                a = fwseen.setdefault(x["firmware"], [t, t, 0]); a[0] = min(a[0], t); a[1] = max(a[1], t); a[2] += 1
        out_ae[dev] = dict(
            firmware_timeline=[dict(from_s=a, from_iso=iso(a), to_s=b, to_iso=iso(b), version=v, basis=src) for a, b, v, src in FW.get(dev, [])],
            firmware_seen_in_app_events=[dict(version=k, first_iso=iso(round(v[0])), last_iso=iso(round(v[1])), n=v[2])
                                         for k, v in sorted(fwseen.items(), key=lambda kv: kv[1][0])],
            boots_from_link_events=boots,
            events=strip_forbidden([dict(x) for x in ae]))
        kept = [r for r in rows if r["keep"]]
        faults["devices"][dev] = dict(
            clock_shift=SHIFT.get(dev) and dict(board_from_iso=iso(SHIFT[dev]["board_from"]), board_to_iso=iso(SHIFT[dev]["board_to"]),
                                                offset_s=SHIFT[dev]["offset_s"], rows_shifted=cinfo["shifted"]),
            temp_freeze=FREEZE.get(dev) and dict(from_board_iso=iso(FREEZE[dev]["from_board"]),
                                                 from_true_iso=iso(FREEZE[dev]["from_board"] + 261),
                                                 to_iso=iso(max(r["t"] for r in rows if r["flags"] & FLAG["TEMP_FROZEN"])),
                                                 rows=sum(1 for r in rows if r["flags"] & FLAG["TEMP_FROZEN"]),
                                                 rows_engine_running=sum(1 for r in rows if r["flags"] & FLAG["TEMP_FROZEN"] and r["v"] >= CHARGING_V)),
            rail_rows=[dict(t_s=r["t"], iso=iso(r["t"]), board_iso=iso(r["b"]), volts=r["v"], amps=r["a"]) for r in rows if r["flags"] & FLAG["RAIL"]],
            boot_burst=BOOT_BURST.get(dev) and dict(board_from_iso=iso(BOOT_BURST[dev][0]), board_to_iso=iso(BOOT_BURST[dev][1])),
            volts_implausible_rows=sum(1 for r in rows if r["flags"] & FLAG["VOLTS_IMPLAUSIBLE"]),
            interleave_rows_dropped=cinfo["interleave_dropped"],
            multistream_windows=[dict(from_iso=iso(a), to_iso=iso(b), minutes=round((b - a) / 60, 1), stream_overlaps=n,
                                      rows_dropped_by_tracker=nd)
                                 for a, b, n, nd in cinfo["multistream_windows"]],
            spike_rows_dropped=cinfo["spike_dropped"],
            log_holes=[dict(from_iso=iso(p_["t"]), to_iso=iso(q_["t"]), minutes=round((q_["t"] - p_["t"]) / 60, 1))
                       for p_, q_ in zip(kept, kept[1:]) if q_["t"] - p_["t"] > LOG_GAP_S],
            early_firmware_era_end_iso=iso(EARLY_ERA_END.get(dev)) if EARLY_ERA_END.get(dev) else None)
        summary["devices"][dev] = dict(raw_rows=len(raw), first_iso=iso(raw[0]["epoch_s"]), last_iso=iso(raw[-1]["epoch_s"]),
                                       kept_rows=len(kept), rests=len(rests))
        packs[dev] = pack_input(dev, T, rows, cinfo, cranks, est, ocvrows, cal, P["waveforms"])

    def dump(name, obj, indent=1):
        with open(os.path.join(DS, name), "w") as f:
            json.dump(obj, f, indent=indent)
    # generated_utc is the pull time, not the wall clock, so two builds of one pull are byte-identical.
    dump("rests.json", dict(generated_utc=T["pulled_at"], definitions_see="README.md", rests=allrests))
    for name, obj in (("crank_events", out_cranks), ("estimator_state", out_est), ("ocv_readings", out_ocv),
                      ("device_calibration", out_cal), ("app_events", out_ae)):
        dump(f"{name}.json", obj)
    dump("faults.json", faults)
    dump("summary.json", summary)
    dump("counts.json", counts(allrests, devs))
    for dev, p in packs.items():
        with open(os.path.join(DS, f"pack_input_{dev}.json"), "w") as f:
            json.dump(p, f, separators=(",", ":"))
    return dict(summary=summary, rests=allrests, packs=packs)


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)
    f = sub.add_parser("fetch")
    f.add_argument("raw_dir")
    f.add_argument("--tables", default=",".join(FETCH_TABLES))
    f.add_argument("--devices", default=",".join(DEVS))
    b = sub.add_parser("build")
    b.add_argument("input_dir")
    b.add_argument("out_dir")
    b.add_argument("--devices", default=None)
    b.add_argument("--no-csv", action="store_true")
    c = sub.add_parser("counts")
    c.add_argument("out_dir")
    a = ap.parse_args(argv)
    if a.cmd == "fetch":
        tables = [t for t in a.tables.split(",") if t]
        unknown = [t for t in tables if t not in FETCH_TABLES]
        if unknown:
            raise SystemExit(f"unknown tables {unknown}")
        fetch(a.raw_dir, [d for d in a.devices.split(",") if d], tables)
    elif a.cmd == "build":
        r = build(a.input_dir, a.out_dir, a.devices.split(",") if a.devices else None, write_csv=not a.no_csv)
        print(json.dumps(r["summary"], indent=1))
    elif a.cmd == "counts":
        with open(os.path.join(a.out_dir, "rests.json")) as fh:
            R = json.load(fh)["rests"]
        devs = sorted({r["device"] for r in R})
        print(json.dumps(counts(R, devs), indent=1))


if __name__ == "__main__":
    main(sys.argv[1:])
