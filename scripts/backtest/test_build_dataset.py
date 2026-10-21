# Tests for build_dataset.py (plan B1.1). Run with the raw pull it was built from:
#
#   BB_BACKTEST_RAW=<raw bb-read dir> BB_BACKTEST_REFERENCE=<analysis2/dataset dir> \
#       python3 -I scripts/backtest/test_build_dataset.py
#
# The raw pull is not committed (7 MB of samples, and the repository carries only the packed fixtures), so
# without BB_BACKTEST_RAW every data test is SKIPPED, by name, never passed. BB_BACKTEST_REFERENCE is the
# independently built analysis2 dataset (its counts.json, faults.json, crank_events.json ...); with it the
# port is checked byte for byte against the original build.py's outputs, not only against the literals.
#
# Every number pinned here is an IN-SAMPLE REGRESSION PIN (the port must reproduce the analysis exactly).
import hashlib, importlib.util, json, os, shutil, statistics as st, subprocess, sys, tempfile, unittest

sys.dont_write_bytecode = True  # no __pycache__ in the tree (.gitignore is a fingerprint input and stays untouched)

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
_spec = importlib.util.spec_from_file_location("build_dataset", os.path.join(HERE, "build_dataset.py"))
bd = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bd)

RAW = os.environ.get("BB_BACKTEST_RAW")
# sha256 of every file of the raw pull the committed fixtures came from (the pull itself is not committed)
RAW_SHA_LIST = os.path.join(HERE, "raw_pull_20261020T190429Z.sha256")
REF = os.environ.get("BB_BACKTEST_REFERENCE")
A, B = "441d644f733a", "441d644f7402"


def read(path):
    with open(path) as f:
        return f.read()


def load_json(path):
    with open(path) as f:
        return json.load(f)


def sha(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def needs_raw(cls):
    return unittest.skipUnless(RAW and os.path.isdir(RAW), "BB_BACKTEST_RAW is not set to the raw bb-read pull")(cls)


class SourceChecks(unittest.TestCase):
    """No data needed."""

    def test_export_columns_exist_in_exportBuilder(self):
        src = read(os.path.join(ROOT, "src", "domain", "exportBuilder.ts"))
        missing = [(f, c) for f, cols in bd.EXPORT_COLUMNS.items() for c in cols if f"'{c}'" not in src]
        self.assertEqual(missing, [], "an export column the adapter reads is no longer written by exportBuilder.ts")

    def test_export_ocv_method_labels_are_mapped(self):
        src = read(os.path.join(ROOT, "src", "domain", "exportBuilder.ts"))
        block = src[src.index("const OCV_METHOD"):]
        block = block[:block.index("};")]
        import re
        labels = {int(k): v for k, v in re.findall(r"(\d+): '([^']*)'", block)}
        self.assertEqual(sorted(labels), [0, 1, 2, 3])
        for code, label in labels.items():
            self.assertEqual(bd.EXPORT_OCV_METHOD.get(label.lower()), code, label)

    def test_dq_bits_match_the_codec(self):
        codec = read(os.path.join(ROOT, "test-support", "backtest", "bbfxCodec.js"))
        for k, bit in bd.DQ.items():
            self.assertIn(f"{k}: {bit}", codec, k)

    def test_forbidden_columns_are_refused(self):
        with self.assertRaises(SystemExit):
            bd.check_forbidden(dict(estimator=[dict(read_at=1, owner_id="u")]))
        with self.assertRaises(SystemExit):
            bd.check_forbidden(dict(rows=[dict(lat=1.0)]))
        bd.check_forbidden(dict(rows=[dict(calibrated_at=1, last_ocv_volts=12.6)]))

    def test_strip_forbidden(self):
        self.assertEqual(bd.strip_forbidden([dict(a=1, owner_id="x", email="y")]), [dict(a=1)])

    def test_soaked_is_never_assumed_across_a_log_hole(self):
        """Synthetic rows: an engine row, rest rows every 60 s, and optionally a hole. hSinceEngine is the
        time since the last LOGGED engine row; across a hole it is an upper bound only."""
        dev, t0 = "000000000000", 1_790_000_000

        def ctx(rest_h, hole=None):
            t = t0 + int(rest_h * 3600)
            rows = [dict(t=t0, v=14.2, a=10.0)]
            rows += [dict(t=x, v=12.6, a=-0.1) for x in range(t0 + 60, t - 60, 60)
                     if not (hole and hole[0] <= x < hole[1])]
            crank = dict(epoch_true_s=t, seq=1, temp_frozen=False, rail_fault=False)
            return bd.crank_ctx(dev, crank, rows, [r["t"] for r in rows], [crank])
        self.assertEqual((ctx(10)["soaked"], ctx(10)["rested8h"]), (True, True))
        self.assertEqual((ctx(5)["soaked"], ctx(5)["rested8h"]), (False, False))
        # a 2 h hole 1 h after the engine row: the tail after it is 7 h - soaked yes, 8 h unknown
        c = ctx(10, hole=(t0 + 3600, t0 + 3 * 3600))
        self.assertEqual((c["hSinceEngine"], c["soaked"], c["rested8h"]), (10.0, True, None))
        # a hole ending 8 min before the crank (733a #14's shape): both unknown
        c = ctx(20, hole=(t0 + 3600, t0 + int(19.86 * 3600)))
        self.assertEqual((c["soaked"], c["rested8h"]), (None, None))
        # a hole cannot make a short rest long: still False
        c = ctx(5, hole=(t0 + 3600, t0 + 3 * 3600))
        self.assertEqual((c["soaked"], c["rested8h"]), (False, False))

    def test_raw_pull_hash_list_names_every_input_table(self):
        names = [ln.split()[1] for ln in read(RAW_SHA_LIST).splitlines() if ln and not ln.startswith("#")]
        for dev in (A, B):
            for tab in ("samples", "crank_events", "waveforms", "estimator_state", "device_calibration", "ocv_readings"):
                self.assertIn(f"{tab}_{dev}.json", names)
        self.assertIn("_pull.json", names)


@needs_raw
class BuildFromRaw(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.out = tempfile.mkdtemp(prefix="bbfx-build-")
        cls.res = bd.build(RAW, cls.out)
        cls.counts = load_json(os.path.join(cls.out, "counts.json"))
        cls.packs = cls.res["packs"]

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.out, ignore_errors=True)

    def test_raw_pull_is_the_one_the_fixtures_came_from(self):
        """Every file the committed fixtures were built from has the sha256 recorded in the repository."""
        want = {ln.split()[1]: ln.split()[0] for ln in read(RAW_SHA_LIST).splitlines() if ln and not ln.startswith("#")}
        got = {n: sha(os.path.join(RAW, n)) for n in want if os.path.exists(os.path.join(RAW, n))}
        self.assertEqual(got, want)

    def test_crank_ctx_unknown_rest_across_a_hole_is_733a_14_only(self):
        """In-sample pin: #14 (10-01 23:12Z) is 19.77 h after the last logged engine row, across a 2.12 h hole
        ending 8 min before it, so soaked and rested8h are unknown (null), not true."""
        ctx = {c["row"]["seq"]: c["ctx"] for c in self.packs[A]["cranks"]}
        unknown = [s for s, c in ctx.items() if c["hSinceEngine"] is not None and (c["soaked"] is None or c["rested8h"] is None)]
        self.assertEqual(unknown, [14])
        self.assertEqual((ctx[14]["hSinceEngine"], ctx[14]["soaked"], ctx[14]["rested8h"]), (19.7739, None, None))
        for s, c in ctx.items():
            if c["hSinceEngine"] is not None and s != 14:
                self.assertEqual((c["soaked"], c["rested8h"]), (c["hSinceEngine"] >= 6, c["hSinceEngine"] >= 8), s)
        for c in self.packs[B]["cranks"]:
            if c["ctx"]["hSinceEngine"] is not None:
                self.assertIsNotNone(c["ctx"]["soaked"], c["row"]["seq"])

    def test_clock_shift_annotation_carries_the_old_stream_exception(self):
        p = self.packs[A]
        (a,) = [x for x in p["annotations"] if x["kind"] == "CLOCK_SHIFTED"]
        self.assertEqual(a["params"], dict(offset_s=261, board_clock=1, old_stream_board_to=bd.D("2026-10-18 02:53:54") + 1,
                                           old_stream_soc=0.826))
        # re-timing every row from the annotation gives back each row's own true clock
        for t, b, _v, _i, _T, soc, dq in p["samples"]:
            inside = a["from_s"] <= b < a["to_s"]
            old = b < a["params"]["old_stream_board_to"] and soc == a["params"]["old_stream_soc"]
            self.assertEqual(b + (261 if inside and not old else 0), t)
            self.assertEqual(bool(dq & bd.DQ["CLOCK_SHIFTED"]), inside and not old)

    def test_section_pull_times_and_dropped_waveforms(self):
        for dev, orphans in ((A, 1), (B, 0)):
            p = self.packs[dev]
            self.assertEqual(p["pulled_at_by_section"]["waveforms"], "2026-10-20T23:56:46Z")
            self.assertEqual({k for k, v in p["pulled_at_by_section"].items() if v != "2026-10-20T19:04:29Z"}, {"waveforms"})
            self.assertEqual(p["dropped"], dict(waveforms_no_crank=orphans, waveforms_empty_window=0))
        self.assertEqual(len(bd.load_raw_dir(RAW)["per_device"][A]["waveforms"]), 90)  # 89 packed + #96

    def test_counts_literal_pins(self):
        c = self.counts[A]
        self.assertEqual(c["rests_total"], 103)
        self.assertEqual(c["primary_set_rests"], 71)
        self.assertEqual([c["reach"][h]["reach"] for h in ("4h", "8h", "12h", "24h", "36h")], [27, 19, 16, 3, 3])
        self.assertEqual(c["rests_with_frozen_temp"], 12)
        self.assertEqual(c["rests_with_board_12h_n"], 6)
        self.assertEqual(self.counts[B]["rests_total"], 13)
        self.assertEqual(self.counts[B]["primary_set_rests"], 0)

    def test_board_true_rested_readings_are_17_2_to_21_7_h_after_the_stop(self):
        hs = sorted(b["since_stop_s"] / 3600 for r in self.res["rests"] if r["device"] == A
                    for b in r["board_ocv"] if b["method"] == 2)
        self.assertEqual(len(hs), 6)
        self.assertEqual(round(hs[0], 1), 17.2)
        self.assertEqual(round(hs[-1], 1), 21.7)

    @unittest.skipUnless(REF and os.path.isdir(REF or ""), "BB_BACKTEST_REFERENCE is not set")
    def test_counts_equal_the_reference_exactly(self):
        self.assertEqual(self.counts, load_json(os.path.join(REF, "counts.json")))

    @unittest.skipUnless(REF and os.path.isdir(REF or ""), "BB_BACKTEST_REFERENCE is not set")
    def test_outputs_are_byte_identical_to_the_reference(self):
        for name in ("faults.json", "crank_events.json", "estimator_state.json", "ocv_readings.json",
                     "device_calibration.json", "app_events.json", f"samples_{A}.csv", f"samples_{B}.csv",
                     f"samples_{A}_clean.csv", f"samples_{B}_clean.csv"):
            with self.subTest(name=name):
                self.assertEqual(sha(os.path.join(self.out, name)), sha(os.path.join(REF, name)))
        # rests.json differs only in generated_utc (the reference stamped its wall clock)
        mine = load_json(os.path.join(self.out, "rests.json"))
        ref = load_json(os.path.join(REF, "rests.json"))
        self.assertEqual(mine["rests"], ref["rests"])

    def test_fixture_flag_counts(self):
        fa, fb = self.packs[A]["flag_counts"], self.packs[B]["flag_counts"]
        self.assertEqual((fa["TEMP_FROZEN"], fa["CLOCK_SHIFTED"], fa["INTERLEAVED"], fa["RAIL"]), (10968, 3279, 227, 2))
        self.assertEqual((fb["INTERLEAVED"], fb["BENCH"]), (2062, 2812))
        self.assertEqual(len(self.packs[A]["samples"]), 87433)
        self.assertEqual(len(self.packs[B]["samples"]), 9651)

    def test_board_clock_check(self):
        """Every board TrueRested value is within -1.2..+5.1 mV of the logged quiet median at that moment (6/6)."""
        p = self.packs[A]
        kept = [s for s in p["samples"] if not s[6] & (bd.DQ["INTERLEAVED"] | bd.DQ["BENCH"])]
        seen = {}
        for x in p["estimator"]:
            if x["last_ocv_epoch"] and x["ocv_method"] == 2:
                seen.setdefault(x["last_ocv_epoch"], x)
        diffs = []
        for x in seen.values():
            et = x["last_ocv_epoch_true_s"]
            w = [s[2] for s in kept if abs(s[0] - et) <= 120 and s[2] < 13.2 and (s[3] is None or abs(s[3]) < 0.5)]
            diffs.append(round((st.median(w) - x["last_ocv_volts"]) * 1000, 1))
        self.assertEqual(len(diffs), 6)
        self.assertTrue(all(-1.2 <= d <= 5.1 for d in diffs), diffs)

    def test_no_simulator_device_is_built(self):
        self.assertEqual(sorted(self.packs), [A, B])
        with self.assertRaises(SystemExit):
            bd.build(RAW, tempfile.mkdtemp(prefix="bbfx-sim-"), devices=["aabbcc010203"])

    def test_rebuild_is_byte_identical(self):
        out2 = tempfile.mkdtemp(prefix="bbfx-build2-")
        try:
            bd.build(RAW, out2, write_csv=False)
            for name in (f"pack_input_{A}.json", f"pack_input_{B}.json", "rests.json", "counts.json", "faults.json"):
                with self.subTest(name=name):
                    self.assertEqual(sha(os.path.join(out2, name)), sha(os.path.join(self.out, name)))
        finally:
            shutil.rmtree(out2, ignore_errors=True)

    @unittest.skipUnless(shutil.which("node"), "node is not on PATH")
    def test_committed_fixtures_rebuild_from_this_pull(self):
        """The same raw pull packs to the sha256 MANIFEST.json holds: the committed fixture is reproducible."""
        man = load_json(os.path.join(ROOT, "__tests__", "fixtures", "backtest", "MANIFEST.json"))
        by_dev = {f["device"]: f for f in man["files"]}
        for dev in (A, B):
            with self.subTest(dev=dev):
                r = subprocess.run(["node", os.path.join(ROOT, "scripts", "backtest", "pack_fixture.mjs"),
                                    os.path.join(self.out, f"pack_input_{dev}.json"), "--dry-run", "--json"],
                                   capture_output=True, text=True, check=True)
                entry = json.loads(r.stdout)
                self.assertEqual(entry["sha256"], by_dev[dev]["sha256"])
                self.assertEqual(entry["file"], by_dev[dev]["file"])


def write_export(raw_dir, dev, out):
    """A minimal in-app export of one device, in exportBuilder.ts's file layout and column names."""
    import csv
    T = bd.load_raw_dir(raw_dir)
    P = T["per_device"][dev]
    stem = "car"

    def iso(e):
        return "" if e in (None, 0) else bd.iso(e).replace("Z", ".000Z")

    def cell(x):
        return "" if x is None else (1 if x is True else 0 if x is False else x)

    def w(rel, header, rows):
        p = os.path.join(out, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", newline="") as f:
            cw = csv.writer(f)
            cw.writerow(header)
            for r in rows:
                cw.writerow([cell(x) for x in r])
    dv = next(x for x in T["devices"] if x["device_id"] == dev)
    w("devices.csv", ["device_id", "vehicle_id", "file_stem", "firmware"], [[dev, dv["vehicle_id"], stem, dv["firmware"]]])
    veh = [v for v in T["vehicles"] if v["id"] == dv["vehicle_id"]]
    w("vehicles.csv", ["id", "name", "make", "model", "year"], [[v["id"], v["name"], v["make"], v["model"], v["year"]] for v in veh])
    bats = [b for b in T["batteries"] if b.get("device_id") == dev]
    w("batteries.csv", ["id", "vehicle_id", "chemistry", "rated_cca", "rated_ah", "installed_at_iso", "removed_at_iso"],
      [[b["id"], b["vehicle_id"], b["chemistry"], b["rated_cca"], b["rated_ah"], iso(b["installed_at"]), iso(b["removed_at"])] for b in bats])
    w("calibration.csv", bd.EXPORT_COLUMNS["calibration.csv"],
      [[dev, c["read_at"], iso(c["calibrated_at"]), c["volts_calibrated"], c["zeroed"], c["zero_temp_c"], c["shunt_micro_ohm"],
        c["v_gain_ppm"], c["v_offset_uv"], c["zero_counts"], c["crc_proven"], c["crc_enforced"], c["crc_bad"], c["reinits"]]
       for c in P["calibration"]])
    w(f"samples/{stem}.csv", bd.EXPORT_COLUMNS["samples"],
      [[iso(s["epoch_s"]), s["volts"], s["amps"], s["temp_c"], None if s["soc"] is None else f"{s['soc'] * 100:.1f}"] for s in P["samples"]])
    w(f"samples/{stem}-link.csv", bd.EXPORT_COLUMNS["link"],
      [[x["epoch_s"], x["event"], x["reason"], x["reset_reason"], x["uptime_ms"]] for x in P["links"]])
    w(f"cranks/{stem}.csv", bd.EXPORT_COLUMNS["cranks"],
      [[c["seq"], iso(c["epoch_s"]), c["uptime_ms"], c["v_rest"], c["v_min"], c["v_max"], c["i_peak"], c["i_at_vmin"], c["i_max"],
        c["duration_ms"], c["temp_c"], c["r_int"], c["sample_count"], c["bucket_ms"], c["pre_points"], c["flags"], c["t_vmin_ms"],
        c["t_ipeak_ms"], c["t_recover_ms"], c["t_catch_ms"], c["cca_est"], c["battery_id"]] for c in P["cranks"]])
    for wf in P["waveforms"]:
        w(f"waveforms/{stem}-crank-{wf['seq']}.csv", bd.EXPORT_COLUMNS["waveforms"], [[k, p[0], p[1], p[2]] for k, p in enumerate(wf["points"])])
    w(f"ocv/{stem}.csv", bd.EXPORT_COLUMNS["ocv"],
      [[iso(o["epoch_s"]), o["volts"], o["temp_c"], o["rested_s"], None if o["soc"] is None else f"{o['soc'] * 100:.1f}", "bci-v1"] for o in P["ocv"]])
    labels = {0: "none", 1: "extrapolated_65min", 2: "true_rested_12h", 3: "settled terminal voltage at 65 min (curve too flat to fit)"}
    rows = []
    for x in P["estimator"]:
        gc = json.loads(x["gains_chg"]) if x["gains_chg"] else [None] * 4
        gd = json.loads(x["gains_dsg"]) if x["gains_dsg"] else [None] * 4
        rows.append([iso(x["read_at"]), 1 if x["anchored"] else 0, x["trip_chg_as"], x["trip_dsg_as"], *gc, *gd, x["last_ocv_volts"],
                     x["last_ocv_temp_c"], iso(x["last_ocv_epoch"]), x["last_ocv_rested_s"], labels.get(x["ocv_method"] or 0),
                     x["ocv_v0"], x["ocv_v1"], x["ocv_v2"], x["ocv_extrapolated"], iso(x["state_saved_at"]), x["reboots"],
                     x["rated_cca"], x["park_as"], x["park_seconds"], x["park_rest_as"], x["park_rest_seconds"],
                     "net" if x.get("park_rest_net") else "rectified", x["park_open"]])
    w(f"estimator/{stem}.csv", bd.EXPORT_COLUMNS["estimator"], rows)


@needs_raw
class BuildFromExport(unittest.TestCase):
    """The export path rebuilds the same rests as the raw path (the export carries everything the rests use)."""

    def test_export_of_733a_gives_the_same_rests_and_counts(self):
        exp = tempfile.mkdtemp(prefix="bbfx-export-")
        out = tempfile.mkdtemp(prefix="bbfx-export-out-")
        ref_out = tempfile.mkdtemp(prefix="bbfx-raw-out-")
        try:
            write_export(RAW, A, exp)
            T = bd.load_export_dir(exp)
            raw = bd.load_raw_dir(RAW)["per_device"][A]
            got = T["per_device"][A]
            self.assertEqual([(s["epoch_s"], s["volts"], s["amps"], s["temp_c"], s["soc"]) for s in got["samples"]],
                             [(s["epoch_s"], s["volts"], s["amps"], s["temp_c"], s["soc"]) for s in raw["samples"]])
            self.assertEqual(len(got["cranks"]), len(raw["cranks"]))
            self.assertEqual(len(got["waveforms"]), len(raw["waveforms"]))
            self.assertEqual([(o["epoch_s"], o["volts"]) for o in got["ocv"]], [(o["epoch_s"], o["volts"]) for o in raw["ocv"]])
            self.assertEqual([(e["read_at"], e["last_ocv_epoch"], e["ocv_method"], e["last_ocv_volts"]) for e in got["estimator"]],
                             [(e["read_at"], e["last_ocv_epoch"], e["ocv_method"], e["last_ocv_volts"]) for e in raw["estimator"]])
            r1 = bd.build(exp, out, write_csv=False)
            r0 = bd.build(RAW, ref_out, devices=[A], write_csv=False)
            self.assertEqual(r1["summary"]["source"], "export")
            c1 = load_json(os.path.join(out, "counts.json"))
            c0 = load_json(os.path.join(ref_out, "counts.json"))
            self.assertEqual(c1[A], c0[A])
            p1, p0 = r1["packs"][A], r0["packs"][A]
            self.assertEqual(p1["samples"], p0["samples"])
            self.assertEqual(p1["annotations"], p0["annotations"])
            self.assertEqual([c["ctx"] for c in p1["cranks"]], [c["ctx"] for c in p0["cranks"]])
            self.assertEqual(p1["battery"], p0["battery"])
            self.assertEqual(p1["vehicle"], p0["vehicle"])
        finally:
            for d in (exp, out, ref_out):
                shutil.rmtree(d, ignore_errors=True)


if __name__ == "__main__":
    unittest.main(verbosity=2)
