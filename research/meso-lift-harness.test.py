#!/usr/bin/env python3
"""Tests for research/meso-lift-harness.py (G17 M0, Task 3).

Run as: cd "$(mktemp -d)" && python3 -I -B <repo>/research/meso-lift-harness.test.py -v
The LIFT checkout is never copied into the repo (spec §3.5, §8.6); without it the class skips.
"""
import importlib.util
import json
import math
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True

HARNESS = Path(__file__).resolve().with_name("meso-lift-harness.py")
REPO_ROOT = HARNESS.parent.parent
_spec = importlib.util.spec_from_file_location("meso_lift_harness", HARNESS)
harness = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(harness)

FETCH_HINT = "run research/meso-fetch-references.sh"


def env_root():
    """Python twin of ENV_ROOT in research/meso-references.mjs (plan ruling F1)."""
    if os.environ.get("JUNCTION_ENV_ROOT"):
        return Path(os.environ["JUNCTION_ENV_ROOT"]).resolve()
    common = subprocess.run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
                            cwd=REPO_ROOT, capture_output=True, text=True)
    base = Path(common.stdout.strip()).parent if common.returncode == 0 and common.stdout.strip() else REPO_ROOT
    return base / ".junction-env"


def locate_lift():
    """Python twin of locateReference("lift"): same directory rule, same messages."""
    directory = env_root() / "ext" / "LIFT"
    commit = None
    if directory.exists():
        top = subprocess.run(["git", "-C", str(directory), "rev-parse", "--show-toplevel"], capture_output=True, text=True)
        if top.returncode == 0 and Path(top.stdout.strip()).resolve() != directory.resolve():
            return {"missing": f"LIFT directory {directory} is not a git checkout root: remove it and {FETCH_HINT}"}
        head = subprocess.run(["git", "-C", str(directory), "rev-parse", "HEAD"], capture_output=True, text=True)
        commit = head.stdout.strip() if head.returncode == 0 and top.returncode == 0 else None
    if commit is None:
        return {"missing": f"LIFT checkout missing: {FETCH_HINT}"}
    if commit != harness.LIFT_COMMIT:
        return {"missing": f"LIFT checkout at {commit}, expected {harness.LIFT_COMMIT}: {FETCH_HINT}"}
    return {"dir": str(directory), "commit": commit}


LIFT = locate_lift()

# Synthetic FD (not LIFT's): k_j from a 7.5 m jam spacing, a 5 m/s wave and a 2 s headway.
SYNTHETIC_FD = {"v_f_mps": 10, "w_mps": 5, "k_j_veh_per_m_lane": 1 / 7.5, "capacity_veh_per_s_lane": 0.5, "source": "synthetic test"}


def twin_held(signal, tick, dt_s):
    """Python twin of signalHeld (research/meso-case.mjs): integer ticks, LIFT's inclusive test."""
    start, cycle, green = (round(signal[key] / dt_s) for key in ("start_in_cycle_s", "cycle_s", "green_s"))
    return (start + tick) % cycle > green


def synthetic_case(case_id, section_ids, trips):
    sections = [{"id": sid, "length_m": 100, "lanes": 1, "external": False,
                 "successors": section_ids[k + 1:k + 2], "fd": SYNTHETIC_FD}
                for k, sid in enumerate(section_ids)]
    return {"schema": "junction-meso-case-v1", "id": case_id, "source": {"kind": "synthetic"},
            "dt_s": 0.01, "duration_s": 600, "vehicle_length_m": 7.5, "sections": sections,
            "routes": [{"id": "r", "sections": list(section_ids)}], "signals": [],
            "demand": {"kind": "trips", "trips": trips}, "measurement": {"bin_s": 60, "aggregate_s": 300}}


@unittest.skipIf("missing" in LIFT, LIFT.get("missing", ""))
class LiftHarnessTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="meso-lift-")
        cls.work = Path(cls.tmp.name)
        cls.sample_path = cls.work / "sample.json"
        cls.cli("export-sample", "--lift", LIFT["dir"], "--out", str(cls.sample_path))
        cls.sample = json.loads(cls.sample_path.read_text())
        cls.sample_runs = [cls.run_case(cls.sample_path, seed, "default", f"sample-{k}") for k, seed in enumerate([0, 0, 1])]
        cls.chain_trips = [{"id": "t0", "route_id": "r", "request_s": 0},
                           {"id": "t1", "route_id": "r", "request_s": 5},
                           {"id": "t2", "route_id": "r", "request_s": 12.5}]
        cls.chain = cls.run_inline(synthetic_case("chain", ["a", "b"], cls.chain_trips), "lwr")
        cls.single = cls.run_inline(synthetic_case("single", ["s"], [{"id": "t0", "route_id": "r", "request_s": 0}]), "lwr")

        # SUMO-style half-open greens (25 s stored as 24.99, ruling R18) at several offsets in a 60 s cycle.
        signal_ids = ["g0", "g5", "g30", "g55"]
        cls.half_open = synthetic_case("half-open", signal_ids, [])
        cls.half_open["source"]["green_origin"] = "half-open"
        cls.half_open["signals"] = [{"section_id": sid, "cycle_s": 60, "green_s": 25 - 0.01, "start_in_cycle_s": int(sid[1:])}
                                    for sid in signal_ids]
        path = cls.work / "half-open.case.json"
        path.write_text(json.dumps(cls.half_open))
        # Truly off-grid requests 0.003 s after each green ends (second cycle); they must read red (ruling R18 narrowed).
        cls.probe_times = [60 + (s["green_s"] + 0.003 - s["start_in_cycle_s"]) % 60 for s in cls.half_open["signals"]]
        probe = ["--probe", ",".join(repr(t) for t in cls.probe_times)]
        cls.guarded = cls.signal_check(path, probe)
        cls.unguarded = cls.signal_check(path, ["--no-guard"])

    @classmethod
    def signal_check(cls, case_path, extra):
        out = cls.work / f"signals-{len(extra)}.json"
        cls.cli("signal-check", "--lift", LIFT["dir"], "--case", str(case_path), "--cycles", "4", *extra, "--out", str(out))
        return json.loads(out.read_text())

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    @classmethod
    def cli(cls, *args):
        cwd = tempfile.mkdtemp(dir=cls.work)  # a fresh empty working directory per process
        result = subprocess.run([sys.executable, "-I", "-B", str(HARNESS), *args], cwd=cwd, capture_output=True, text=True)
        if result.returncode != 0:
            raise AssertionError(f"harness {args[0]} failed:\n{result.stderr}")

    @classmethod
    def run_case(cls, case_path, seed, arm, name):
        out = cls.work / f"{name}.json"
        cls.cli("run", "--lift", LIFT["dir"], "--case", str(case_path), "--seed", str(seed), "--arm", arm, "--out", str(out))
        return json.loads(out.read_text())

    @classmethod
    def run_inline(cls, case, arm):
        path = cls.work / f"{case['id']}.case.json"
        path.write_text(json.dumps(case))
        return cls.run_case(path, 0, arm, case["id"])

    def test_overrides_set_derived_names(self):
        overrides = harness.build_overrides(self.sample, "lwr")
        self.assertEqual(overrides["MIN_HEADWAY_STRAIGHT"], round(1 / 0.625, 2))  # LIFT config.py:10
        self.assertEqual(overrides["SECOND_HEADWAY"], 1.6)
        self.assertEqual(overrides["THIRD_HEADWAY"], overrides["MIN_HEADWAY_STRAIGHT"])
        self.assertNotIn("Q_STRAIGHT", overrides)
        self.assertNotIn("D", overrides)
        self.assertIs(overrides["UNIFORM"], False)
        default = harness.build_overrides(self.sample, "default")
        self.assertNotIn("SECOND_HEADWAY", default)  # the checkout's config.py:14-15 values apply
        self.assertEqual(len(self.sample["sections"]), 16)  # LIFT config.py:23-38
        self.assertEqual(len(self.sample["routes"]), overrides["NUM_PATH"])

    def test_same_seed_same_payload(self):
        first, second, _ = self.sample_runs
        self.assertEqual(first["payload_sha256"], second["payload_sha256"])
        self.assertGreater(len(first["trips"]), 0)

    def test_different_seeds_differ(self):
        first, _, other = self.sample_runs
        self.assertNotEqual(first["payload_sha256"], other["payload_sha256"])
        self.assertNotEqual(first["entries"], other["entries"])

    def test_injected_trips_are_used_verbatim(self):
        entries = self.chain["entries"]
        self.assertEqual([(e["route_id"], e["request_s"]) for e in entries],
                         [(t["route_id"], t["request_s"]) for t in self.chain_trips])
        self.assertEqual([e["vehicle_id"] for e in entries], [10000, 10001, 10002])  # route index 1 (ruling F15)
        self.assertEqual(self.chain["route_ids"], {"1": "r"})
        self.assertEqual(len(self.chain["trips"]), 3)
        for trip in self.chain["trips"]:
            self.assertGreaterEqual(trip["travel_s"], 20)  # 2 × 100 m at 10 m/s

    def test_accumulation_integral(self):
        series = self.single["series"]
        self.assertEqual(series["bin_s"], 60)
        section = series["sections"]["s"]
        self.assertAlmostEqual(section["mean_vehicles"][0], 10 / 60, delta=1e-9)
        self.assertEqual(section["exits"][0], 1)
        self.assertEqual(sum(section["exits"]), 1)
        self.assertEqual(len(section["mean_vehicles"]), 10)

    def mismatches(self, greens):
        greens = greens["ticks"]
        found = []
        for signal in self.half_open["signals"]:
            spellings = greens[signal["section_id"]]
            for tick in range(len(spellings[0])):
                want = "0" if twin_held(signal, tick, 0.01) else "1"
                found += [(signal["section_id"], tick, k) for k, spelling in enumerate(spellings) if spelling[tick] != want]
        return found

    def test_float_guard_matches_signal_held(self):
        self.assertEqual(len(self.guarded["ticks"]["g0"][0]), 4 * 6000)
        found = self.mismatches(self.guarded)
        # Spellings 0, 1, 3 (k·dt, the 0.01 grid, one ulp above it) agree at every tick.
        self.assertEqual([m for m in found if m[2] != 2], [])
        # One ulp below the grid differs only at a cycle start, where LIFT's red wait is round(C − p, 2) = 0.0 s
        # (link.py:85) and t is re-rounded to 0.01 s (model.py:66-67): the release lands on the same tick.
        signals = {s["section_id"]: s for s in self.half_open["signals"]}
        for sid, tick, _ in found:
            signal = signals[sid]
            self.assertEqual((round(signal["start_in_cycle_s"] / 0.01) + tick) % round(signal["cycle_s"] / 0.01), 0, (sid, tick))
        self.assertEqual(2499 * 0.01, 24.990000000000002)  # the off-grid event time of the R18 amendment
        unguarded = self.mismatches(self.unguarded)
        self.assertIn(("g0", 2499, 0), unguarded)  # without the guard LIFT reads red at 24.990000000000002
        self.assertGreater(len(unguarded), 0)

    def test_off_grid_request_after_green_reads_red(self):
        for k, signal in enumerate(self.half_open["signals"]):
            time = self.probe_times[k]
            self.assertFalse(self.guarded["probes"][signal["section_id"]][k], (signal["section_id"], time))
            # signalHeld at the first tick at or after the request, as a tick engine would process it.
            self.assertTrue(twin_held(signal, math.ceil(round(time / 0.01, 6)), 0.01), (signal["section_id"], time))

    def test_overrides_guard_only_half_open_greens(self):
        sample = harness.build_overrides(self.sample, "lwr")
        self.assertEqual(sample["GREEN_EXIT"], {s["section_id"]: s["green_s"] for s in self.sample["signals"]})
        guarded = harness.build_overrides(self.half_open, "lwr")
        self.assertEqual(guarded["GREEN_EXIT"]["g0"], (25 - 0.01) + harness.GREEN_GUARD_S)
        self.assertEqual(harness.GREEN_GUARD_S, 1e-6)
        self.assertEqual(harness.build_overrides(self.half_open, "lwr", float_guard=False)["GREEN_EXIT"]["g0"], 25 - 0.01)
        coarse = dict(self.half_open, dt_s=0.1)
        with self.assertRaisesRegex(ValueError, "model.py:66-67"):
            harness.build_overrides(coarse, "lwr")

    def test_payload_records_effective_values(self):
        config = harness.load_config(LIFT["dir"])
        effective = self.sample_runs[0]["lift_effective"]
        self.assertEqual(effective["SECOND_HEADWAY"], config.SECOND_HEADWAY)  # default arm: config.py:14
        self.assertEqual(effective["THIRD_HEADWAY"], config.THIRD_HEADWAY)
        self.assertEqual(effective["GREEN_EXIT"], {s["section_id"]: s["green_s"] for s in self.sample["signals"]})

    def test_checkout_untouched(self):
        status = subprocess.run(["git", "-C", LIFT["dir"], "status", "--porcelain"], capture_output=True, text=True)
        self.assertEqual(status.returncode, 0)
        self.assertEqual(status.stdout, "")
        self.assertEqual(list(Path(LIFT["dir"]).rglob("__pycache__")), [])


if __name__ == "__main__":
    unittest.main()
