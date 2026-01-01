"""Tests of the interval-censored lognormal start-delay fit (G15 plan Task 16).

Run (F14; the interpreter with numpy and scipy, not activate.sh's python3, with node on PATH from activate.sh):
  $JUNCTION_PYTHON -I -B -m unittest discover -s parity/fit -p 'test_*.py'
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

import numpy as np
from scipy.stats import lognorm

from lognormal_fit import censor_intervals, fit_cell, fit_starts, merge_cells, quantile_table, truncate

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
SCRIPT = os.path.join(HERE, "lognormal_fit.py")
DT = 0.1001001
NODE = os.environ.get("NODE", "node")


def row(position, onset_s, trigger_s=None, status="paired", type_="car", clip="A03-01"):
    return {"clip": clip, "step_s": DT, "green_start_ns": 0, "coverage": "complete", "agent_id": f"v{position}", "type": type_,
            "position": position, "position_group": "1" if position == 1 else "2-4" if position <= 4 else "5+", "channel": 0,
            "onset_s": onset_s, "leader_id": None if position == 1 else f"v{position - 1}", "leader_trigger_s": trigger_s,
            "status": status}


class LognormalFitTest(unittest.TestCase):
    # The four tests of the brief (task-16-brief.md Step 1), verbatim.
    def test_fit_recovers_known_parameters(self):
        rng = np.random.default_rng(7); x = lognorm.rvs(s=0.5, scale=np.exp(0.2), size=4000, random_state=rng)
        k = np.floor(x / 0.1001); fit = fit_cell(list(zip(k * 0.1001, (k + 1) * 0.1001)))
        self.assertAlmostEqual(fit["mu"], 0.2, delta=0.03); self.assertAlmostEqual(fit["sigma"], 0.5, delta=0.03)

    def test_zero_tick_onsets_are_allowed(self):
        fit = fit_cell([(0.0, 0.1001)] * 3 + [(0.5005, 0.6006)] * 5); self.assertTrue(np.isfinite(fit["mu"]))

    def test_sparse_cells_merge_into_the_adjacent_group(self):
        self.assertEqual(merge_cells({"car:1": 3, "car:2-4": 9, "car:5+": 7})["car:1"], ["car:1", "car:2-4"])

    def test_quantile_table_is_monotone_with_the_right_median(self):
        q = quantile_table(0.2, 0.5); self.assertEqual(len(q), 100); self.assertTrue(all(a < b for a, b in zip(q, q[1:])))
        self.assertAlmostEqual((q[49] + q[50]) / 2, np.exp(0.2), delta=0.01)


class CensoringAndMergeTest(unittest.TestCase):
    def assertIntervals(self, got, want):
        self.assertEqual(len(got), len(want))
        for (lo, hi), (a, b) in zip(got, want):
            self.assertAlmostEqual(lo, a, places=12)
            self.assertAlmostEqual(hi, b, places=12)

    def test_heads_count_ticks_from_green_and_followers_from_the_leader_trigger(self):
        # Head at 3 ticks: [3 dt, 4 dt). Head at green: [0, dt). Follower 4 ticks after its leader's trigger (R13, R14):
        # [3 dt, 5 dt]. Follower on the trigger tick: [0, dt].
        rows = [row(1, 3 * DT), row(1, 0.0), row(2, 7 * DT, 3 * DT), row(3, 5 * DT, 5 * DT)]
        self.assertIntervals(censor_intervals(rows, DT), [(3 * DT, 4 * DT), (0, DT), (3 * DT, 5 * DT), (0, DT)])
        # Onsets in seconds round to whole ticks first (research/amit-signal-motion.mjs writes ticks · step).
        self.assertIntervals(censor_intervals([row(2, 7 * DT + 1e-12, 3 * DT - 1e-12)], DT), [(3 * DT, 5 * DT)])

    def test_a_head_moving_in_the_pregreen_frame_is_censored_at_zero_and_unpaired_rows_are_refused(self):
        # The audit's onset can be the pregreen frame (k = -1): a delay of at most one tick.
        self.assertIntervals(censor_intervals([row(1, -DT)], DT), [(0, DT)])
        for bad in [row(2, 0.5, None, status="pre_leader_start"), row(1, None, status="no_sustained_motion"), row(2, 0.5, None)]:
            with self.assertRaises(ValueError):
                censor_intervals([bad], DT)
        with self.assertRaises(ValueError):
            censor_intervals([row(2, 2 * DT, 3 * DT)], DT)  # paired but before its leader's trigger

    def test_merges_follow_1_from_2_4_and_5_plus_from_2_4_within_a_class(self):
        cells = merge_cells({"car:1": 7, "car:2-4": 5, "car:5+": 3, "motorcycle:1": 8, "motorcycle:2-4": 14, "motorcycle:5+": 4})
        self.assertEqual(cells, {"car:1": ["car:1"], "car:2-4": ["car:2-4"], "car:5+": ["car:5+", "car:2-4"],
                                 "motorcycle:1": ["motorcycle:1"], "motorcycle:2-4": ["motorcycle:2-4"],
                                 "motorcycle:5+": ["motorcycle:5+", "motorcycle:2-4"]})
        # A sparse 2-4 takes 5+ first (both count from a leader trigger), then 1; a merge that stays short keeps going.
        self.assertEqual(merge_cells({"car:1": 9, "car:2-4": 2, "car:5+": 4})["car:2-4"], ["car:2-4", "car:5+"])
        self.assertEqual(merge_cells({"car:1": 9, "car:2-4": 1, "car:5+": 2})["car:2-4"], ["car:2-4", "car:5+", "car:1"])
        self.assertEqual(merge_cells({"car:1": 1, "car:2-4": 2, "car:5+": 9})["car:1"], ["car:1", "car:2-4", "car:5+"])
        # Missing cells count 0; a class that cannot reach the minimum is refused, never fitted.
        self.assertEqual(merge_cells({"car:1": 9, "car:2-4": 9})["car:5+"], ["car:5+", "car:2-4"])
        with self.assertRaises(ValueError):
            merge_cells({"car:1": 1, "car:2-4": 1, "car:5+": 2, "motorcycle:1": 9, "motorcycle:2-4": 9, "motorcycle:5+": 9})

    def test_fit_cell_reports_the_interval_censored_log_likelihood(self):
        intervals = [(0.0, 0.1001), (0.5005, 0.6006), (1.001, 1.1011), (1.5015, 1.7017), (2.002, 2.1021)]
        fit = fit_cell(intervals)
        self.assertEqual(fit["n"], 5)
        dist = lognorm(s=fit["sigma"], scale=np.exp(fit["mu"]))
        self.assertAlmostEqual(fit["loglik"], sum(np.log(dist.cdf(hi) - dist.cdf(lo)) for lo, hi in intervals), places=9)
        # A maximum: moving either parameter lowers the likelihood.
        for dmu, dsigma in [(0.05, 0), (-0.05, 0), (0, 0.05), (0, -0.05)]:
            other = lognorm(s=fit["sigma"] + dsigma, scale=np.exp(fit["mu"] + dmu))
            self.assertLess(sum(np.log(other.cdf(hi) - other.cdf(lo)) for lo, hi in intervals), fit["loglik"])

    def test_fit_starts_builds_six_cells_from_paired_rows_only(self):
        rows = []
        for type_ in ["car", "motorcycle"]:
            for i in range(6):
                rows.append(row(1, (8 + i) * DT, type_=type_))
                rows.append(row(2, (10 + 2 * i) * DT, 2 * DT, type_=type_))
                rows.append(row(5, (12 + 3 * i) * DT, 4 * DT, type_=type_))
        rows.append(row(2, 1.0, 2.0, status="pre_leader_start"))
        out = fit_starts(rows)
        self.assertEqual(sorted(out["cells"]), ["car:1", "car:2-4", "car:5+", "motorcycle:1", "motorcycle:2-4", "motorcycle:5+"])
        self.assertAlmostEqual(out["step_s"], DT)
        for cell in out["cells"].values():
            self.assertEqual(sorted(cell), ["mu", "n", "quantiles_s", "sigma", "sources", "truncation_s"])
            self.assertEqual(len(cell["quantiles_s"]), 100)
            self.assertEqual(cell["n"], 6)
        self.assertEqual(out["counts"]["status"], {"paired": 36, "pre_leader_start": 1})
        with self.assertRaises(ValueError):
            fit_starts([row(1, DT), {**row(1, DT), "step_s": 0.05}])


class TruncationTest(unittest.TestCase):
    """Tasks 15+16 ruling ([選擇], amends R13) as ruled in Task 17 (N2): each cell's table is the lognormal truncated at the
    largest observed interval upper bound and renormalised, quantiles_s[i] = ppf(((i + 0.5) / K) · F(bound)), with no
    point mass at the bound (the clamp min(q, bound) put 7–11% of head draws on one value)."""

    def test_a_bound_at_the_90th_percentile_gives_100_distinct_values_all_within_it(self):
        mu, sigma = 0.2, 1.3
        bound = lognorm.ppf(0.9, s=sigma, scale=np.exp(mu))
        table = truncate(mu, sigma, bound)
        self.assertEqual(len(table), 100)
        self.assertEqual(len(set(table)), 100)
        self.assertTrue(all(value <= bound for value in table))
        self.assertTrue(all(a < b for a, b in zip(table, table[1:])))

    def test_the_table_is_the_renormalised_truncated_quantile_function(self):
        mu, sigma, bound = 0.2, 1.3, 3.0
        dist = lognorm(s=sigma, scale=np.exp(mu))
        table = truncate(mu, sigma, bound)
        for i, value in enumerate(table):
            self.assertAlmostEqual(value, float(dist.ppf((i + 0.5) / 100 * dist.cdf(bound))), places=12)
        # A bound far in the upper tail leaves the table equal to the untruncated one up to F(bound) ≈ 1.
        far = truncate(mu, sigma, 1e6)
        for a, b in zip(far, quantile_table(mu, sigma)):
            self.assertAlmostEqual(a, b, places=9)
        with self.assertRaises(ValueError):
            truncate(mu, sigma, 0.0)

    def test_fit_starts_truncates_each_cell_at_its_pooled_upper_bound(self):
        rows = []
        for type_ in ["car", "motorcycle"]:
            for i in range(6):
                rows.append(row(1, (8 + i) * DT, type_=type_))
                rows.append(row(2, (10 + 2 * i) * DT, 2 * DT, type_=type_))
        out = fit_starts(rows)
        # Heads at 8..13 ticks: the largest upper bound is 14 dt. Followers at dk = 8..18 (even): (18 + 1) dt. A merged
        # cell (5+ from 2-4) takes its sources' bound.
        self.assertAlmostEqual(out["cells"]["car:1"]["truncation_s"], 14 * DT, places=12)
        self.assertAlmostEqual(out["cells"]["car:2-4"]["truncation_s"], 19 * DT, places=12)
        self.assertEqual(out["cells"]["car:5+"]["sources"], ["car:5+", "car:2-4"])
        self.assertAlmostEqual(out["cells"]["car:5+"]["truncation_s"], 19 * DT, places=12)
        for name, cell in out["cells"].items():
            self.assertLessEqual(max(cell["quantiles_s"]), cell["truncation_s"])
            self.assertEqual(len(set(cell["quantiles_s"])), 100)
            self.assertEqual(cell["quantiles_s"], truncate(cell["mu"], cell["sigma"], cell["truncation_s"]))
            # True percentiles (M3): ppf(0.95) and ppf(0.99) of the fitted cell, and of the truncated renormalised one.
            d = out["diagnostics"][name]
            dist = lognorm(s=cell["sigma"], scale=np.exp(cell["mu"]))
            mass = dist.cdf(cell["truncation_s"])
            self.assertAlmostEqual(d["q95_s"], dist.ppf(0.95), places=12)
            self.assertAlmostEqual(d["q99_s"], dist.ppf(0.99), places=12)
            self.assertAlmostEqual(d["q95_truncated_s"], dist.ppf(0.95 * mass), places=12)
            self.assertAlmostEqual(d["q99_truncated_s"], dist.ppf(0.99 * mass), places=12)
            self.assertLess(d["q99_truncated_s"], cell["truncation_s"])


class CliTest(unittest.TestCase):
    """Fails, never skips, when node or the field runs are missing (M1)."""

    def setUp(self):
        self.assertIsNotNone(shutil.which(NODE), "node is not on PATH (source .junction-env/activate.sh)")

    def run_cli(self, rows):
        folder = tempfile.mkdtemp(prefix="g15-fit-")
        self.addCleanup(shutil.rmtree, folder)
        starts, out = os.path.join(folder, "starts.json"), os.path.join(folder, "fit.json")
        with open(starts, "w") as handle:
            json.dump(rows, handle)
        done = subprocess.run([sys.executable, "-I", "-B", SCRIPT, starts, out], cwd=ROOT, capture_output=True, text=True)
        return done, out

    def test_the_cli_refuses_a_clip_the_ledger_does_not_allow_for_fit_and_writes_nothing(self):
        rows = [row(1, (8 + i) * DT) for i in range(6)] + [row(1, 8 * DT, clip="A02-01")]
        done, out = self.run_cli(rows)
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("amit-A02-01 is development; fit not allowed", done.stderr)
        self.assertFalse(os.path.exists(out))

    def test_the_committed_fixture_is_reproduced_from_the_a03_field_runs(self):
        for i in (1, 2, 3):
            path = os.path.join(ROOT, ".junction-env/results/g15/field", f"A03-0{i}.json")
            self.assertTrue(os.path.exists(path), f"{path} is missing (node parity/cli.mjs field)")
        folder = tempfile.mkdtemp(prefix="g15-fit-")
        self.addCleanup(shutil.rmtree, folder)
        starts, out = os.path.join(folder, "starts.json"), os.path.join(folder, "fit.json")
        made = subprocess.run([NODE, "parity/cli.mjs", "starts", "--clips", "A03-01,A03-02,A03-03", "--out", starts], cwd=ROOT,
                              capture_output=True, text=True)
        self.assertEqual(made.returncode, 0, made.stderr)
        done = subprocess.run([sys.executable, "-I", "-B", SCRIPT, starts, out], cwd=ROOT, capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        with open(out, "rb") as a, open(os.path.join(ROOT, "research/fixtures/g15/start-response-fit.json"), "rb") as b:
            self.assertEqual(a.read(), b.read())


if __name__ == "__main__":
    unittest.main()
