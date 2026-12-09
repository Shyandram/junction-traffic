"""v0.9 T13-17: normal, lognormal and shifted-lognormal maximum-likelihood fits of a positive sample, with AIC and the KS distance.

Input: a JSON of samples { "<name>": [values] } (research/v09/results/direct-following*.json .samples written by direct-estimates.mjs).
Usage ($JUNCTION_PYTHON): python3 -I -B research/v09/fit/family_compare.py FOLLOWING.json OUT.json [--shifted name,name]
Shifted lognormal = scipy lognorm with a free location (three parameters); a location at the lower search edge is flagged.
"""
import json
import math
import sys

import numpy as np
from scipy import stats

MIN_N = 10  # T13-17
DELTA_AIC = 2.0  # T13-17


def fit_one(x):
    n = len(x)
    out = {}
    mu, sd = float(np.mean(x)), float(np.std(x, ddof=0))
    ll = float(np.sum(stats.norm.logpdf(x, mu, sd)))
    out["normal"] = {"params": {"mu": mu, "sigma": sd}, "loglik": ll, "aic": 2 * 2 - 2 * ll, "ks": float(stats.kstest(x, "norm", args=(mu, sd)).statistic)}
    lx = np.log(x)
    m, s = float(np.mean(lx)), float(np.std(lx, ddof=0))
    ll = float(np.sum(stats.lognorm.logpdf(x, s, scale=math.exp(m))))
    out["lognormal"] = {"params": {"mu_log": m, "sigma_log": s, "median": math.exp(m)}, "loglik": ll, "aic": 2 * 2 - 2 * ll,
                        "ks": float(stats.kstest(x, "lognorm", args=(s, 0, math.exp(m))).statistic)}
    try:
        shape, loc, scale = stats.lognorm.fit(x)
        ll = float(np.sum(stats.lognorm.logpdf(x, shape, loc=loc, scale=scale)))
        edge = loc >= float(np.min(x)) - 1e-6 * max(1.0, abs(float(np.min(x))))
        out["shifted_lognormal"] = {"params": {"sigma_log": float(shape), "shift": float(loc), "scale": float(scale)}, "loglik": ll, "aic": 2 * 3 - 2 * ll,
                                    "ks": float(stats.kstest(x, "lognorm", args=(shape, loc, scale)).statistic), "shift_at_edge_of_support": bool(edge)}
    except Exception as error:  # a failed 3-parameter fit is a result
        out["shifted_lognormal"] = {"error": str(error)}
    return out


def verdict(fits, shifted):
    names = [k for k in ("normal", "lognormal") + (("shifted_lognormal",) if shifted else ()) if "aic" in fits.get(k, {})]
    best = min(names, key=lambda k: fits[k]["aic"])
    close = [k for k in names if fits[k]["aic"] - fits[best]["aic"] <= DELTA_AIC]
    return {"best_by_aic": best, "within_2_aic": close, "preferred": best if len(close) == 1 else "indistinguishable"}


def main(path, out_path, shifted_names):
    samples = json.load(open(path))["samples"]
    out = {"schema": "v09-direct-families-v1", "source": path.split("/")[-1], "min_n": MIN_N, "delta_aic": DELTA_AIC, "results": {}}
    for quantity, by_type in samples.items():
        for type_, values in by_type.items():
            x = np.array([v for v in values if v is not None and v > 0], dtype=float)
            key = f"{quantity}:{type_}"
            if len(x) < MIN_N:
                out["results"][key] = {"n": int(len(x)), "status": "n < 10, not compared"}
                continue
            fits = fit_one(x)
            shifted = quantity in shifted_names
            out["results"][key] = {"n": int(len(x)), "fits": fits, "verdict": verdict(fits, shifted), "shifted_considered": shifted}
    json.dump(out, open(out_path, "w"), indent=1)
    print(json.dumps({k: (v.get("verdict", v.get("status"))) for k, v in out["results"].items()}))


if __name__ == "__main__":
    shifted = []
    if "--shifted" in sys.argv:
        shifted = sys.argv[sys.argv.index("--shifted") + 1].split(",")
    main(sys.argv[1], sys.argv[2], shifted)
