"""v0.9 T13-3: interval-censored lognormal start delays with one shared sigma and location-only cells (rules register "T13 登記").

Input: the start rows of `node research/v09/direct-estimates.mjs starts` (calibration clips A03-01..03, gated). Only `paired` rows are
fitted. The interval of a row is `censor_intervals` of parity/fit/lognormal_fit.py (G15 R13, R14), unchanged. The cells of the model are
the merged cells of T13-2: the queue head across vehicle types, and the followers of each type (queue positions 2-4 and 5+ merged).
log delay ~ N(mu_cell, sigma^2) with one sigma over every paired row (n >= 30, K-519's upper level). Output tables are the G15 100-quantile
tables (quantile_table, truncate) of each merged cell, keyed `<type>:<position group>` as closed_loop.behaviour.start_response.cells.

Usage (an interpreter with numpy and scipy, $JUNCTION_PYTHON):
  python3 -I -B research/v09/fit/start_fit.py STARTS.json OUT.json
"""
import importlib.util
import json
import math
import os
import sys

import numpy as np
from scipy.optimize import minimize
from scipy.stats import norm

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
_spec = importlib.util.spec_from_file_location("g15_lognormal_fit", os.path.join(ROOT, "parity", "fit", "lognormal_fit.py"))
g15 = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(g15)

SCHEMA = "v09-direct-start-fit-v1"
SEED = 42  # T13-11
DRAWS = int(os.environ.get("V09_START_FIT_DRAWS", "10000"))  # 10,000 (K-501); the test shortens it
TYPES = ["car", "motorcycle"]
GROUPS = ["1", "2-4", "5+"]
MIN_TWO_PARAMETER = 30  # K-519
MIN_LOCATION = 10  # K-519


def merged_cell(row):
    return "head" if row["position_group"] == "1" else f"{row['type']}:follower"


def neg_loglik(theta, cell_index, lo, hi, n_cells):
    mu = theta[:n_cells][cell_index]
    sigma = math.exp(theta[n_cells])
    a = np.where(lo > 0, norm.cdf((np.log(np.maximum(lo, 1e-300)) - mu) / sigma), 0.0)
    b = norm.cdf((np.log(hi) - mu) / sigma)
    p = np.maximum(b - a, 1e-300)
    return -float(np.sum(np.log(p)))


def fit_shared(cells, lo, hi, names, start=None):
    index = np.array([names.index(c) for c in cells])
    k = len(names)
    x0 = np.array([math.log(np.median(hi[index == i])) if np.any(index == i) else 0.0 for i in range(k)] + [math.log(0.7)]) if start is None else start
    res = minimize(neg_loglik, x0, args=(index, lo, hi, k), method="Nelder-Mead", options={"xatol": 1e-7, "fatol": 1e-9, "maxiter": 4000})
    return res.x, res.fun


def main(starts_path, out_path):
    rows = json.load(open(starts_path))
    paired = [r for r in rows if r["status"] == "paired" and r.get("onset_s") is not None]
    step_s = {r["step_s"] for r in rows}
    if len(step_s) != 1:
        raise ValueError(f"several step lengths {step_s}")
    step_s = step_s.pop()
    intervals = g15.censor_intervals(paired, step_s)
    lo = np.array([a for a, _ in intervals])
    hi = np.array([b for _, b in intervals])
    cell_of = [merged_cell(r) for r in paired]
    names = ["head", "car:follower", "motorcycle:follower"]
    # K-529 denominators: every original cell, then the merged cells
    original = {}
    for r in paired:
        original[f"{r['type']}:{r['position_group']}"] = original.get(f"{r['type']}:{r['position_group']}", 0) + 1
    statuses = {}
    for r in rows:
        key = f"{r['type']}:{r['position_group']}:{r['status']}"
        statuses[key] = statuses.get(key, 0) + 1
    merged_n = {c: cell_of.count(c) for c in names}
    n_all = len(paired)
    decision = {}
    for c in names:
        n = merged_n[c]
        decision[c] = "two-parameter" if n >= MIN_TWO_PARAMETER else ("location-only (sigma from the shared level)" if n >= MIN_LOCATION and n_all >= MIN_TWO_PARAMETER else "F2")
    theta, nll = fit_shared(cell_of, lo, hi, names)
    mu = dict(zip(names, theta[:3]))
    sigma = math.exp(theta[3])

    # diagnostics, not parameters: sigma per role and the likelihood ratio against the shared sigma
    diag = {}
    nll_split = 0.0
    for role, cells in [("head", ["head"]), ("followers", ["car:follower", "motorcycle:follower"])]:
        sel = np.array([c in cells for c in cell_of])
        sub_names = cells
        t, f = fit_shared([c for c, s in zip(cell_of, sel) if s], lo[sel], hi[sel], sub_names)
        diag[role] = {"n": int(sel.sum()), "sigma": math.exp(t[len(sub_names)]), "mu": dict(zip(sub_names, map(float, t[:len(sub_names)])))}
        nll_split += f
    diag["lr_stat_shared_vs_role_sigma"] = 2.0 * (nll - nll_split)
    diag["lr_df"] = 1

    # bootstrap over cycles (clip x green start) with numpy default_rng(SEED)
    rng = np.random.default_rng(SEED)
    cycles = sorted({(r["clip"], r["green_start_ns"]) for r in rows})
    by_cycle = {}
    for i, r in enumerate(paired):
        by_cycle.setdefault((r["clip"], r["green_start_ns"]), []).append(i)
    keys = sorted(by_cycle)
    draws = []
    for _ in range(DRAWS):
        pick = rng.integers(0, len(keys), len(keys))
        idx = [i for p in pick for i in by_cycle[keys[p]]]
        c = [cell_of[i] for i in idx]
        if any(c.count(n) == 0 for n in names):
            continue
        t, _ = fit_shared(c, lo[idx], hi[idx], names, start=theta)
        draws.append(list(t[:3]) + [t[3]])
    draws = np.array(draws)
    pct = lambda col: [float(np.percentile(draws[:, col], 2.5)), float(np.percentile(draws[:, col], 97.5))]
    interval = {n: {"mu_log_s": pct(i), "median_s": [math.exp(v) for v in pct(i)]} for i, n in enumerate(names)}
    interval["sigma"] = [math.exp(v) for v in pct(3)]

    # tables: truncated and renormalised lognormal of each merged cell, at the largest observed upper bound of that cell (G15 R13, N2)
    tables = {}
    for c in names:
        bound = float(hi[[x == c for x in cell_of]].max())
        tables[c] = {"mu": float(mu[c]), "sigma": sigma, "bound_s": bound, "quantiles_s": g15.truncate(float(mu[c]), sigma, bound)}
    cells = {}
    for t in TYPES:
        for g in GROUPS:
            source = "head" if g == "1" else f"{t}:follower"
            cells[f"{t}:{g}"] = {"source": source, "quantiles_s": tables[source]["quantiles_s"]}
    # diagnostic alternative (NOT the parameter-set tables): one sigma per role (head, followers) instead of the shared one
    alt_tables = {}
    for c in names:
        role = "head" if c == "head" else "followers"
        bound = tables[c]["bound_s"]
        alt_tables[c] = {"mu": diag[role]["mu"][c], "sigma": diag[role]["sigma"], "bound_s": bound,
                         "median_s": math.exp(diag[role]["mu"][c]), "quantiles_s": g15.truncate(diag[role]["mu"][c], diag[role]["sigma"], bound)}
    out = {
        "schema": SCHEMA, "seed": SEED, "draws": int(len(draws)), "step_s": step_s, "scipy": __import__("scipy").__version__,
        "n_rows": len(rows), "n_paired": n_all, "status_counts": dict(sorted(statuses.items())),
        "original_cells_n": {f"{t}:{g}": original.get(f"{t}:{g}", 0) for t in TYPES for g in GROUPS},
        "merged_cells": {c: {"n": merged_n[c], "decision": decision[c], "mu_log_s": float(mu[c]), "median_s": math.exp(float(mu[c])), "interval_95": interval[c],
                             "bound_s": tables[c]["bound_s"]} for c in names},
        "sigma": {"value": sigma, "n": n_all, "interval_95": interval["sigma"], "scope": "shared over every paired start row (T13-3)"},
        "negative_loglik": nll, "diagnostics": diag, "cells": cells, "diagnostic_role_sigma_tables": alt_tables,
    }
    json.dump(out, open(out_path, "w"), indent=1)
    print(json.dumps({"written": out_path, "n_paired": n_all, "sigma": sigma, "median_s": {c: math.exp(float(mu[c])) for c in names}, "decision": decision}))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
