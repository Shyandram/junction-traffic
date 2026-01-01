"""Cycle bootstrap for contrasts between two runs of research/amit-sumo-ablation.mjs on the same clip.

Usage: python research/amit-sumo-ablation-bootstrap.py A.json[:variant[:seed]] B.json[:variant[:seed]] [--draws 10000] [--seed 42]

Lead: mean |model - field| over the paired first-vehicle cycles, A minus B, resampling cycles with replacement (the
same cycles for both runs, so the field error is shared). Headway: |pooled model median - pooled field median| over the
resampled complete green cycles, A minus B. Negative values mean A is closer to the field. The interval only reflects
the 6-8 field cycles of the clip; it is not a simulation-seed interval.
"""
import argparse
import json
import random
import statistics


def load(spec):
    path, *rest = spec.split(":")
    data = json.load(open(path))
    if "results" not in data:
        return data
    variant = rest[0] if rest else "default"
    seed = int(rest[1]) if len(rest) > 1 else 42
    return next(row for row in data["results"] if row["variant"] == variant and row["seed"] == seed)


def by_cycle(run):
    lead = dict(zip(run["lead"]["green_start_ns"], zip(run["lead"]["model_first_s"], run["lead"]["field_first_s"])))
    hw = run["green_headway"]
    headway = dict(zip(hw["green_start_ns"], zip(hw["model_by_cycle_s"], hw["field_by_cycle_s"])))
    return lead, headway


def lead_stat(a, b, keys):
    return (statistics.fmean(abs(a[k][0] - a[k][1]) for k in keys) -
            statistics.fmean(abs(b[k][0] - b[k][1]) for k in keys))


def headway_stat(a, b, keys):
    field = statistics.median([x for k in keys for x in a[k][1]])
    diff = lambda run: abs(statistics.median([x for k in keys for x in run[k][0]]) - field)
    return diff(a) - diff(b)


def interval(stat, a, b, keys, draws, rng):
    point = stat(a, b, keys)
    samples = sorted(stat(a, b, [rng.choice(keys) for _ in keys]) for _ in range(draws))
    return point, samples[int(0.025 * draws)], samples[int(0.975 * draws) - 1]


parser = argparse.ArgumentParser()
parser.add_argument("a")
parser.add_argument("b")
parser.add_argument("--draws", type=int, default=10000)
parser.add_argument("--seed", type=int, default=42)
args = parser.parse_args()
(lead_a, hw_a), (lead_b, hw_b) = by_cycle(load(args.a)), by_cycle(load(args.b))
lead_keys = sorted(set(lead_a) & set(lead_b))
hw_keys = sorted(set(hw_a) & set(hw_b))
for k in lead_keys:
    assert lead_a[k][1] == lead_b[k][1], "field lead times differ between runs"
rng = random.Random(args.seed)
lead = interval(lead_stat, lead_a, lead_b, lead_keys, args.draws, rng)
headway = interval(headway_stat, hw_a, hw_b, hw_keys, args.draws, rng)
print(json.dumps({"a": args.a, "b": args.b, "lead_cycles": len(lead_keys), "lead_mae_diff_s": lead,
                  "headway_cycles": len(hw_keys), "headway_absdiff_diff_s": headway}))
