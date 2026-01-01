"""Interval-censored lognormal start-delay fit per (class, queue-position group) cell (G15 plan Task 16, R13, R14).

Input: the start rows of `node parity/cli.mjs starts` (research/amit-signal-motion.mjs result().starts plus clip, step_s,
green_start_ns and coverage). Only `paired` rows are fitted: a head (position 1, no leader by longitudinal precedence and
lateral overlap) counts its delay from green onset, a follower from its leader's confirmed-onset detection tick
(`leader_trigger_s`; R14 as amended in Tasks 15+16 fix round 1). Every clip named by a row must pass
`node parity/ledger.mjs check amit-<clip> fit` (calibration data only) before anything is fitted. Each cell's quantile
table is the fitted lognormal truncated at the largest observed interval upper bound of its pooled cell and renormalised
([選擇], amends R13; renormalised, not clamped, by the Task 17 ruling N2).

Usage (an interpreter with numpy and scipy; set it as $JUNCTION_PYTHON, not activate.sh's python3):
  python3 -I -B parity/fit/lognormal_fit.py STARTS.json OUT.json
"""
import hashlib
import json
import math
import os
import subprocess
import sys

import numpy as np
import scipy
from scipy.stats import CensoredData, lognorm

SCHEMA = "g15-start-response-fit-v1"
CLASSES = ["car", "motorcycle"]
GROUPS = ["1", "2-4", "5+"]
# Plan R13: a cell with fewer than 5 samples merges into the adjacent position group (`assumed`).
MIN_CELL = 5
# Plan R13: the table has K = 100 quantiles (`assumed`).
K = 100
# Merge order within a class, `1 <- 2-4 -> 5+` (task-16 brief): 1 and 5+ take 2-4 first. A sparse 2-4 takes 5+ first
# (`assumed`: both count their delay from a leader trigger, 1 counts from green), then 1. A merge that is still short
# takes the next group in the list.
ADJACENT = {"1": ["2-4", "5+"], "2-4": ["5+", "1"], "5+": ["2-4", "1"]}
TICK_TOLERANCE = 1e-6  # in ticks: onset and trigger times are whole ticks times step_s

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))


def _ticks(seconds, step_s, what):
    ticks = seconds / step_s
    k = round(ticks)
    if abs(ticks - k) > TICK_TOLERANCE:
        raise ValueError(f"{what} {seconds} s is not a whole number of {step_s} s ticks")
    return k


def censor_intervals(rows, step_s):
    """(lo, hi) delay intervals in seconds of paired start rows (R13, R14 as amended).

    Heads: [k dt, (k+1) dt) from green, k the onset tick; an onset in the pregreen frame (k = -1) is a delay of at most
    one tick, [0, dt) (`assumed`). Followers: [max(0, (dk-1) dt), (dk+1) dt] from the leader's detection tick, dk the onset
    tick minus that tick (both are tick-quantised). A row that is not paired, or a paired follower with no trigger or an
    onset before it, is refused.
    """
    out = []
    for row in rows:
        if row.get("status") != "paired" or row.get("onset_s") is None:
            raise ValueError(f"start {row.get('agent_id')} is {row.get('status')}, not a paired start")
        k = _ticks(row["onset_s"], step_s, "onset")
        if row["position"] == 1:
            k = max(0, k)
            out.append((k * step_s, (k + 1) * step_s))
            continue
        if row.get("leader_trigger_s") is None:
            raise ValueError(f"follower {row.get('agent_id')} has no leader trigger")
        dk = k - _ticks(row["leader_trigger_s"], step_s, "leader trigger")
        if dk < 0:
            raise ValueError(f"follower {row.get('agent_id')} moves {-dk} ticks before its leader's trigger")
        out.append((max(0.0, (dk - 1) * step_s), (dk + 1) * step_s))
    return out


def _loglik(lo, hi, sigma, mu):
    dist = lognorm(s=sigma, scale=math.exp(mu))
    return float(np.sum(np.log(dist.cdf(hi) - dist.cdf(lo))))


def fit_cell(intervals):
    """Interval-censored lognormal MLE: scipy.stats.lognorm.fit(CensoredData.interval_censored(lo, hi), floc=0)."""
    lo = np.array([a for a, _ in intervals], dtype=float)
    hi = np.array([b for _, b in intervals], dtype=float)
    if not len(lo) or np.any(~(hi > lo)) or np.any(lo < 0):
        raise ValueError("fit_cell needs intervals with 0 <= lo < hi")
    sigma, _, scale = lognorm.fit(CensoredData.interval_censored(lo, hi), floc=0)
    mu = math.log(scale)
    return {"mu": float(mu), "sigma": float(sigma), "n": int(len(lo)), "loglik": _loglik(lo, hi, float(sigma), mu)}


def merge_cells(counts, minimum=MIN_CELL):
    """cell -> source cells: a cell with fewer than `minimum` samples takes adjacent groups of its class (ADJACENT)."""
    classes = sorted({key.split(":")[0] for key in counts})
    out = {}
    for cls in classes:
        for group in GROUPS:
            cell = f"{cls}:{group}"
            sources = [cell]
            total = counts.get(cell, 0)
            for other in ADJACENT[group]:
                if total >= minimum:
                    break
                sources.append(f"{cls}:{other}")
                total += counts.get(f"{cls}:{other}", 0)
            if total < minimum:
                raise ValueError(f"{cls}: {total} samples in {sources}, fewer than {minimum} even merged")
            out[cell] = sources
    return out


def quantile_table(mu, sigma, K=K):
    """lognorm.ppf((i + 0.5) / K) for i = 0..K-1 (R13)."""
    return [float(lognorm.ppf((i + 0.5) / K, s=sigma, scale=math.exp(mu))) for i in range(K)]


def truncate(mu, sigma, bound, K=K):
    """The truncated, renormalised table lognorm.ppf(((i + 0.5) / K) · F(bound)) for i = 0..K-1, F the fitted CDF: the
    support ruling ([選擇], amends R13; Tasks 15+16 fix round 1) as ruled in Task 17 (N2), with no point mass at the bound
    (the earlier clamp min(q, bound) put 7–11% of head draws on one value)."""
    if not bound > 0:
        raise ValueError(f"truncation bound {bound} must be positive")
    dist = lognorm(s=sigma, scale=math.exp(mu))
    mass = float(dist.cdf(bound))
    return [float(dist.ppf((i + 0.5) / K * mass)) for i in range(K)]


def truncated_percentile(mu, sigma, bound, p):
    """The p-quantile of the truncated, renormalised cell: lognorm.ppf(p · F(bound))."""
    dist = lognorm(s=sigma, scale=math.exp(mu))
    return float(dist.ppf(p * float(dist.cdf(bound))))


def percentile(mu, sigma, p):
    """The true p-quantile lognorm.ppf(p) (the table's entries are at (i + 0.5) / K, so quantiles_s[95] is p95.5)."""
    return float(lognorm.ppf(p, s=sigma, scale=math.exp(mu)))


BASIS = {
    "fit": "plan R13: interval-censored lognormal MLE per (class, queue-position group) cell, scipy.stats.lognorm.fit(CensoredData.interval_censored(lo, hi), floc=0); mu = log(scale), sigma = s",
    "intervals": "heads (position 1) from green onset, [k dt, (k+1) dt) with k the onset tick (an onset in the pregreen frame is [0, dt), assumed); followers from the leader's confirmed-onset detection tick (R14 as amended, Tasks 15+16 fix round 1: the field cannot resolve the 0.15 m/s ten-car candidate of docs/engine-field-validation-results.md:1458, and spec §5.3 says the leader starts sustained motion), [max(0, (dk-1) dt), (dk+1) dt] with dk the onset tick minus the detection tick (R13, R14)",
    "onset": "confirmed onset (research/amit-signal-motion.mjs): the first frame of a run of consecutive intervals each advancing >= 0.02 m that reaches three intervals and a net advance above the site's standing-jitter amplitude (research/fixtures/g15/standing-jitter.json, [derived]); detection is the confirming tick; the fit is direct on these onsets, and the model-minus-field onset bias is reported, not corrected (R13; P8 calibrates it indirectly)",
    "leader": "the nearest vehicle ahead with precedence and lateral overlap, all vehicles incl. stop-line straddlers: searched over every tracked vehicle physically ahead (any movement or class except pedestrians) whose front is inside the start window or whose body straddles the stop line, in the same channel, with longitudinal precedence (leader rear not behind follower front, along the approach direction) and lateral body overlap |dlat| < (w_f + w_l) / 2 with no allowance ([derived] from geometry; research/amit-signal-motion.mjs findLeader); none: a head; position is the depth of the leader chain",
    "rows": "paired starts only, every cycle coverage; pre_leader_start, no_leader_trigger, no_sustained_motion and track_gap_before_motion rows are counted in counts.status and not fitted",
    "cells": "position groups {1, 2-4, 5+} x {car, motorcycle} (spec §5.3); a cell with fewer than 5 paired starts (assumed, R13) is fitted on the union of its sources: 1 and 5+ take 2-4 first, a sparse 2-4 takes 5+ then 1 (assumed); n is the pooled count",
    "quantiles": "quantiles_s[i] = lognorm.ppf(((i + 0.5) / 100) * F(truncation_s)) with F the fitted lognormal CDF (K = 100, assumed, R13): the fit truncated at truncation_s and renormalised, no point mass at the bound (Task 17 ruling N2); truncation_s is the largest interval upper bound of the cell's pooled samples ([選擇], amends R13: n of 5 to 8 cannot inform the tail beyond what was observed); plan Task 17 rounds the drawn delay up to ticks",
    "diagnostics": "q95_s and q99_s are the true percentiles lognorm.ppf(0.95) and ppf(0.99) of the fitted (untruncated) cell; *_truncated_s are those percentiles of the truncated, renormalised cell, lognorm.ppf(p * F(truncation_s))",
    "scope": "fit-only: calibration clips (ledger purpose fit); candidates are vehicles stopped at pregreen with the front within the clip's I3 insertion offset L of the stop line (field-probes.json), and motorcycles that crossed the stop line on red and wait downstream of it have no start row",
}


def fit_starts(rows):
    steps = {row["step_s"] for row in rows}
    if len(steps) != 1:
        raise ValueError(f"start rows mix step lengths {sorted(steps)}")
    step_s = steps.pop()
    status = {}
    for row in rows:
        status[row["status"]] = status.get(row["status"], 0) + 1
    paired = {}
    for row in rows:
        if row["status"] == "paired":
            paired.setdefault(f"{row['type']}:{row['position_group']}", []).append(row)
    cells_in = [f"{cls}:{group}" for cls in CLASSES for group in GROUPS]
    unknown = sorted(set(paired) - set(cells_in))
    if unknown:
        raise ValueError(f"start rows name unknown cells {unknown}")
    counts = {cell: len(paired.get(cell, [])) for cell in cells_in}
    sources = merge_cells(counts)
    cells, diagnostics = {}, {}
    for cell in cells_in:
        intervals = censor_intervals([row for source in sources[cell] for row in paired.get(source, [])], step_s)
        fit = fit_cell(intervals)
        bound = max(hi for _, hi in intervals)
        cells[cell] = {"mu": fit["mu"], "sigma": fit["sigma"], "n": fit["n"], "sources": sources[cell],
                       "truncation_s": bound, "quantiles_s": truncate(fit["mu"], fit["sigma"], bound)}
        q95, q99 = percentile(fit["mu"], fit["sigma"], 0.95), percentile(fit["mu"], fit["sigma"], 0.99)
        diagnostics[cell] = {"loglik": fit["loglik"], "n_own": counts[cell],
                             "median_s": float(math.exp(fit["mu"])), "mean_s": float(math.exp(fit["mu"] + fit["sigma"] ** 2 / 2)),
                             "q95_s": q95, "q99_s": q99,
                             "q95_truncated_s": truncated_percentile(fit["mu"], fit["sigma"], bound, 0.95),
                             "q99_truncated_s": truncated_percentile(fit["mu"], fit["sigma"], bound, 0.99)}
    return {"cells": cells, "step_s": step_s, "counts": {"status": status, "paired_by_cell": counts}, "diagnostics": diagnostics}


def _check_clips(clips):
    node = os.environ.get("NODE", "node")
    for clip in clips:
        done = subprocess.run([node, os.path.join(ROOT, "parity", "ledger.mjs"), "check", f"amit-{clip}", "fit"], cwd=ROOT,
                              capture_output=True, text=True)
        if done.returncode != 0:
            raise PermissionError(done.stderr.strip() or f"ledger check of amit-{clip} for fit failed ({done.returncode})")


def main(argv):
    if len(argv) != 2:
        print("usage: python3 parity/fit/lognormal_fit.py STARTS.json OUT.json", file=sys.stderr)
        return 2
    starts_path, out_path = argv
    with open(starts_path, "rb") as handle:
        raw = handle.read()
    rows = json.loads(raw)
    clips = sorted({row["clip"] for row in rows})
    try:
        _check_clips(clips)
        fit = fit_starts(rows)
    except (PermissionError, ValueError) as error:
        print(str(error), file=sys.stderr)
        return 1
    document = {
        "schema": SCHEMA,
        "command": f"node parity/cli.mjs starts --clips {','.join(clips)} --out STARTS.json && python3 -I -B parity/fit/lognormal_fit.py STARTS.json OUT.json",
        "inputs": {"clips": clips, "rows": len(rows), "starts_sha256": hashlib.sha256(raw).hexdigest()},
        "software": {"numpy": np.__version__, "scipy": scipy.__version__},
        "basis": BASIS,
        "step_s": fit["step_s"],
        "cells": fit["cells"],
        "counts": fit["counts"],
        "diagnostics": fit["diagnostics"],
    }
    with open(out_path, "w", encoding="utf-8") as handle:
        handle.write(json.dumps(document, indent=2, ensure_ascii=False) + "\n")
    print(json.dumps({"written": [out_path], "cells": {cell: row["n"] for cell, row in fit["cells"].items()}}))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
