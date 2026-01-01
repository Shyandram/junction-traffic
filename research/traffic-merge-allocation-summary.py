"""Score paired merge demand without dropping vehicles that miss the outlet."""

import argparse
import json
from collections import Counter
from itertools import product
from random import Random
from pathlib import Path
from statistics import mean, median, quantiles
from xml.etree import ElementTree


def summarize_handoffs(staging, observed, window, step_s):
    entries = []
    for grant in staging.get("grants", []):
        stages = observed.get(grant["id"], {})
        seam = stages.get("seam", {}).get("time_s")
        if seam is not None and window[0] <= seam < window[1]:
            entries.append((seam, grant, stages))
    entries.sort(key=lambda entry: entry[0])
    pairs = []
    by_next_approach = {}
    for (previous_seam, previous, stages), (seam, current, _) in zip(entries, entries[1:]):
        if previous["approach"] == current["approach"]:
            continue
        clear = stages["outlet_clear"]["time_s"]
        grant = current["tick"] * step_s
        pairs.append((clear - previous_seam, grant - clear, seam - grant))
        if "front_to_seam_m" in current:
            by_next_approach.setdefault(current["approach"], []).append(
                (current["front_to_seam_m"], current["speed_mps"], seam - grant)
            )
    return {
        "pairs": len(pairs),
        **(dict(zip(("previous_seam_to_clear_mean_s", "clear_to_grant_mean_s", "grant_to_seam_mean_s"),
                   map(mean, zip(*pairs)))) if pairs else {}),
        **({"by_next_approach": {
            side: {"pairs": len(rows), **dict(zip(("grant_front_to_seam_mean_m", "grant_speed_mean_mps",
                                                  "grant_to_seam_mean_s"), map(mean, zip(*rows))))}
            for side, rows in by_next_approach.items()
        }} if by_next_approach else {}),
    }


def summarize_shares(staging, step_s):
    competitive = [row for row in staging.get("grants", []) if row.get("competing")]
    if not competitive:
        return {}
    by_interval = {}
    for row in competitive:
        start = int(row["tick"] * step_s // 20) * 20
        by_interval.setdefault(start, []).append(row)
    return {"competitive_grants": len(competitive),
            "max_absolute_main_share_debt": max(abs(row["main_share_debt"]) for row in competitive),
            "intervals": [
                {"start_s": start, "grants": len(rows),
                 "main_grants": sum(row["approach"] == "main" for row in rows),
                 "mean_target_main_share": mean(row["target_main_share"] for row in rows)}
                for start, rows in by_interval.items()
            ]}


def summarize_run(run, demand, cohort_end, horizon_s, window, step_s):
    observed = {row["id"]: row["stages"] for row in run["vehicles"]}
    if not observed.keys() <= demand.keys():
        raise ValueError("A measured vehicle is missing from the matched demand")
    by_origin = {}
    staging = run.get("staging", {})
    for origin in ("main", "aux"):
        departures = [(key, time) for key, (lane, time) in demand.items() if lane == origin and time <= cohort_end]
        times = []
        completed = 0
        for key, depart in departures:
            crossing = observed.get(key, {}).get("outlet", {}).get("time_s")
            elapsed = horizon_s if crossing is None else crossing - depart
            if elapsed < 0:
                raise ValueError(f"Outlet crossing before requested departure for {key}")
            times.append(min(elapsed, horizon_s))
            completed += crossing is not None and elapsed <= horizon_s
        grant_wait = [row["wait_to_grant_s"] for row in staging.get("grants", []) if row["approach"] == origin]
        pending_wait = [row["observed_wait_s"] for row in staging.get("ungranted", []) if row["approach"] == origin]
        by_origin[origin] = {
            "cohort": len(times),
            "outlet_within_horizon": completed,
            "outlet_within_horizon_fraction": completed / len(times) if times else None,
            "mean_request_to_outlet_truncated_s": mean(times) if times else None,
            "outlet_window_count": run["counts"]["outlet"]["by_origin"][origin],
            "grant_wait_median_s": median(grant_wait) if grant_wait else None,
            "grant_wait_max_s": max(grant_wait, default=None),
            "ungranted_at_end": len(pending_wait) if staging else None,
            "ungranted_max_observed_wait_s": max(pending_wait, default=None),
        }
    shares = summarize_shares(staging, step_s)
    return {"by_origin": by_origin, "window_total": run["counts"]["outlet"]["count"],
            "cross_approach_headway_median_s": run["seam_headways"]["cross_approach"]["median_s"],
            "cross_approach_handoffs": summarize_handoffs(staging, observed, window, step_s),
            **({"competitive_share": shares} if shares else {})}


def summarize(directory, horizon_s, freight_trial=None):
    report = json.loads((directory / "report.json").read_text())
    if not 0 < horizon_s <= report["duration_s"]:
        raise ValueError("Follow-up horizon must be within the experiment duration")
    cases = {}
    freight_cases = {}
    schedules = {}
    for case in report["cases"]:
        routes = ElementTree.parse(directory / case["case"] / "routes.xml").getroot()
        requests = routes.findall("vehicle")
        demand = {row.attrib["id"]: (row.attrib["route"], float(row.attrib["depart"])) for row in requests}
        if len(demand) != len(requests) or len(demand) != case["requested"]:
            raise ValueError(f"Demand identity mismatch in {case['case']}")
        cohort_end = report["duration_s"] - horizon_s
        # Compare a fixed cohort with at least this much follow-up per vehicle.
        runs = {"sumo": case["sumo"], **{row["options"]["id"]: row for row in case["junction"]}}
        cases[case["case"]] = {
            name: summarize_run(run, demand, cohort_end, horizon_s, report["scoring_window_s"], report["step_s"])
            for name, run in runs.items()
        }
        if freight_trial:
            load, deployment = case["load"], case["deployment"]
            seed = load["seed"]
            key = (seed, load["freight_pattern"], deployment["id"])
            schedule = (case["schedule_sha256"], tuple(
                (row.attrib["id"], row.attrib["route"], row.attrib["depart"], row.attrib["departPos"], row.attrib["departSpeed"])
                for row in requests
            ))
            if schedules.setdefault(seed, schedule) != schedule or key in freight_cases:
                raise ValueError(f"Nonmatching freight contrast in {case['case']}")
            type_counts = Counter(row.attrib["type"] for row in requests)
            if type_counts != Counter(case["requested_by_type"]):
                raise ValueError(f"Freight counts disagree in {case['case']}")
            freight_cases[key] = (cases[case["case"]], runs)
    return {"followup_s": horizon_s, "cases": cases,
            **({"freight_effects": summarize_freight(freight_cases, freight_trial)} if freight_trial else {})}


def paired_seed_estimate(values):
    rng = Random(42)
    draws = [mean(rng.choices(values, k=len(values))) for _ in range(10_000)]
    bounds = quantiles(draws, n=40, method="inclusive")
    return {"mean": mean(values), "by_seed": values, "ci95_seed_bootstrap": [bounds[0], bounds[-1]]}


def summarize_freight(cases, trial):
    seeds = [42, 43, 44, 45, 46]
    mixes = ["none", "regular", "dense"]
    deployments = ["free", "restricted", "strong-restriction"]
    controls = ["sumo", "native-exclusive", "native-stop-safe", "native-receiving-space", "articulated-envelope"]
    references = ("sumo", "native-exclusive", "native-stop-safe")
    if trial == "release":
        deployments = ["free"]
        controls = ["sumo", "articulated-envelope", "articulated-paced", "articulated-measured-share"]
        references = ("sumo", "articulated-envelope")
    if trial == "forecast":
        deployments = ["free", "restricted"]
        controls = ["sumo", "articulated-envelope", "articulated-forecast"]
        references = ("sumo", "articulated-envelope")
    if cases.keys() != set(product(seeds, mixes, deployments)):
        raise ValueError("Incomplete fixed freight matrix")
    results = {}
    for deployment in deployments:
        results[deployment] = {}
        for control in controls:
            outlet = {
                mix: [cases[seed, mix, deployment][0][control]["window_total"] for seed in seeds]
                for mix in mixes
            }
            diagnostics = {}
            for mix in mixes:
                rows = [cases[seed, mix, deployment] for seed in seeds]
                runs = [run[control] for _, run in rows]
                audits = [audit for run in runs if "footprints" in run
                          for audit in [run["footprints"], *run["articulated_audits"]]]
                diagnostics[mix] = {
                    "mean_outlet": mean(outlet[mix]),
                    "range_outlet": [min(outlet[mix]), max(outlet[mix])],
                    "mean_60s_completion_by_origin": {
                        lane: mean(summary[control]["by_origin"][lane]["outlet_within_horizon_fraction"] for summary, _ in rows)
                        for lane in ("main", "aux")
                    },
                    "headway_by_seed_s": {
                        key: [run["seam_headways"][key]["median_s"] for run in runs]
                        for key in ("same_approach", "cross_approach")
                    },
                    "sumo_collisions": sum(run["collisions"] for run in runs) if control == "sumo" else None,
                    "native_safety_brakes": sum(run["safety_brakes"] for run in runs) if audits else None,
                    "overlapping_frames": sum(audit["overlapping_frames"] for audit in audits) if audits else None,
                    "swept_intervals": sum(audit["swept_actors"]["intervals_with_selected_actor"] for audit in audits) if audits else None,
                    "overlapping_intervals": sum(audit["swept_actors"]["overlapping_intervals"] for audit in audits) if audits else None,
                    "inconclusive_intervals": sum(audit["swept_actors"]["inconclusive_intervals"] for audit in audits) if audits else None,
                }
            results[deployment][control] = {
                "by_mix": diagnostics,
                "dense_minus_none_outlet": paired_seed_estimate([b - a for a, b in zip(outlet["none"], outlet["dense"])]),
                "paired_control_differences": {
                    reference: {
                        mix: paired_seed_estimate([
                            value - cases[seed, mix, deployment][0][reference]["window_total"]
                            for seed, value in zip(seeds, outlet[mix])
                        ])
                        for mix in mixes
                    }
                    for reference in references if reference != control
                } if control != "sumo" else {},
            }
    return {"paired_seeds": seeds, "bootstrap_replicates": 10_000, "deployments": results}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("experiment", type=Path)
    parser.add_argument("--horizon-s", type=int, default=60)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--freight-effects", dest="freight_trial", action="store_const", const="capacity")
    group.add_argument("--freight-release", dest="freight_trial", action="store_const", const="release")
    group.add_argument("--freight-forecast", dest="freight_trial", action="store_const", const="forecast")
    args = parser.parse_args()
    if args.horizon_s <= 0:
        parser.error("--horizon-s must be positive")
    print(json.dumps(summarize(args.experiment, args.horizon_s, args.freight_trial), indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
