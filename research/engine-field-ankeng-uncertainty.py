"""Estimate within-window uncertainty from paired Ankeng minute reports."""

import argparse
from datetime import datetime, timedelta
from hashlib import sha256
import json
from math import ceil
from pathlib import Path
from random import Random
from statistics import mean

BLOCK_MINUTES = (3, 5, 10)
REPLICATES = 10_000
SEED = 42


def minute_rows(report, detector):
    rows = [row for row in report["series"] if row["detector_id"] == detector]
    by_label = {datetime.fromisoformat(row["label_utc"]): row for row in rows}
    if not rows or len(by_label) != len(rows):
        raise ValueError(f"Missing or duplicate minute records at {detector}")
    return by_label


def paired_runs(baseline, candidate, detector, key):
    first = minute_rows(baseline, detector)
    second = minute_rows(candidate, detector)
    if first.keys() != second.keys():
        raise ValueError("Reports must cover the same detector-minute labels")
    runs = []
    previous = None
    for label in sorted(first):
        field = first[label]["field"][key]
        if second[label]["field"][key] != field:
            raise ValueError(f"Field observations disagree at {label.isoformat()}")
        before, after = (rows[label]["simulated"][key] for rows in (first, second))
        if any(value is None for value in (field, before, after)):
            continue
        if previous is None or label - previous != timedelta(minutes=1):
            runs.append([])
        runs[-1].append((field, before, after))
        previous = label
    return runs


def improvement(row):
    field, before, after = row
    return abs(before - field) - abs(after - field)


def bootstrap_interval(runs, size):
    # Each draw selects an uninterrupted observed block. Runs separated by
    # missing observations retain their original sample counts.
    if not runs or any(len(run) < 2 * size for run in runs):
        return None
    rng = Random(SEED)
    samples = []
    count = sum(map(len, runs))
    for _ in range(REPLICATES):
        total = 0.0
        for run in runs:
            for position in range(0, len(run), size):
                start = rng.randrange(len(run) - size + 1)
                length = min(size, len(run) - position)
                total += sum(run[start:start + length])
        samples.append(total / count)
    samples.sort()
    return [samples[ceil(point * REPLICATES) - 1] for point in (0.025, 0.975)]


def summarize(runs, include_intervals):
    rows = [row for run in runs for row in run]
    if not rows:
        return {"pairs": 0, "status": "insufficient_data"}
    return {
        "pairs": len(rows),
        "contiguous_run_lengths": list(map(len, runs)),
        "baseline_mae": mean(abs(before - field) for field, before, _ in rows),
        "candidate_mae": mean(abs(after - field) for field, _, after in rows),
        "mae_improvement": mean(map(improvement, rows)),
        "simulated_mean_change": mean(after - before for _, before, after in rows),
        **({"ci95_by_block_minutes": {
            size: bootstrap_interval([list(map(improvement, run)) for run in runs], size)
            for size in BLOCK_MINUTES
        }} if include_intervals else {}),
    }


def live_comparison(sumo, hybrid, detector):
    if hybrid.get("study") != "ankeng-sumo-junction-handoff-live" or not hybrid.get("live_handoff", {}).get("verified_ticks"):
        raise ValueError("Expected a verified live SUMO–Junction report")
    keys = ("source_demand_sha256", "source_map_sha256", "window", "sumo_version")
    if any(not sumo.get(key) or sumo[key] != hybrid.get(key) for key in keys):
        raise ValueError("SUMO and live mode must share source demand, map, window and SUMO version")
    if sumo.get("network_sha256") and sumo["network_sha256"] != hybrid["live_handoff"].get("sumo_network_sha256"):
        raise ValueError("Hybrid mode ran a different SUMO network")
    if "source_sumo_tunnel_speed_cap_mps" in hybrid and sumo.get("tunnel_speed_cap_mps") != hybrid["source_sumo_tunnel_speed_cap_mps"]:
        raise ValueError("Hybrid mode refers to a different standalone tunnel speed cap")
    if "warmup_minutes" in hybrid and sumo["warmup_minutes"] != hybrid["warmup_minutes"]:
        raise ValueError("SUMO and hybrid warmup differ")
    if "source_sumo_scenario_id" in hybrid and sumo["scenario_id"] != hybrid["source_sumo_scenario_id"]:
        raise ValueError("Hybrid mode refers to a different source scenario")
    minutes = hybrid["minutes"] if detector == "downstream" else hybrid.get("station_minutes", {}).get(detector)
    if not minutes:
        raise ValueError(f"The live handoff did not score detector {detector}")
    sumo_rows = minute_rows(sumo, detector)
    live_rows = {datetime.fromisoformat(row["label_utc"]): row for row in minutes}
    window = sumo["window"]
    warmup = sumo["warmup_minutes"]
    if (len(sumo_rows) != window["minutes"] - warmup or len(live_rows) != len(minutes)
            or sumo_rows.keys() != live_rows.keys()):
        raise ValueError("SUMO and hybrid score clocks differ")
    reports = {"sumo": {"series": []}, "hybrid": {"series": []}}
    start_label = datetime.fromisoformat(window["first_label_utc"])
    for offset, label in enumerate(sorted(sumo_rows), warmup):
        source, row = sumo_rows[label], live_rows[label]
        index = window["start_minute_index"] + offset
        if (label != start_label + timedelta(minutes=offset) or source["minute_index"] != index
                or row["minute_index"] != index or source["simulated"] != row["sumo"]):
            raise ValueError(f"Hybrid SUMO reference disagrees with the standalone report at {label.isoformat()}")
        for role, values in (("sumo", source["simulated"]), ("hybrid", row["handoff"])):
            reports[role]["series"].append({
                "detector_id": detector, "label_utc": label.isoformat(), "field": row["field"], "simulated": values,
            })
    return reports["sumo"], reports["hybrid"]


def live_policy_comparison(baseline, candidate, detector):
    keys = ("source_demand_sha256", "source_map_sha256", "window", "sumo_version", "warmup_minutes",
            "source_sumo_scenario_id", "handoff_location", "crossing_xml_sha256")
    boundary = ("rolling_distance_m", "stop_buffer_m", "verified_ticks", "gated_route_sha256", "sumo_network_sha256")
    if (any(report.get("study") != "ankeng-sumo-junction-handoff-live" for report in (baseline, candidate))
            or any(baseline.get(key) is None or baseline[key] != candidate.get(key) for key in keys)
            or any(baseline["live_handoff"].get(key) is None or
                   baseline["live_handoff"][key] != candidate["live_handoff"].get(key) for key in boundary)
            or baseline.get("tunnel_speed_cap_mps") != candidate.get("tunnel_speed_cap_mps")):
        raise ValueError("Live policies must share the measured demand, score window and SUMO boundary")
    rows = [report["minutes"] if detector == "downstream" else report.get("station_minutes", {}).get(detector)
            for report in (baseline, candidate)]
    expected_minutes = baseline["window"]["minutes"] - baseline["warmup_minutes"]
    if any(not arm or len(arm) != expected_minutes for arm in rows) or any(
            before[key] != after[key] for before, after in zip(*rows)
            for key in ("minute_index", "label_utc", "field", "sumo")):
        raise ValueError("Live policy reports must share observations and standalone SUMO series")
    return tuple({"series": [{"detector_id": detector, "label_utc": row["label_utc"], "field": row["field"],
                               "simulated": row["handoff"]} for row in arm]} for arm in rows)


def acceptance_scores(runs, key):
    rows = [row for run in runs for row in run]
    if not rows:
        return {"status": "insufficient_data"}
    field_mean = mean(field for field, _, _ in rows)
    threshold = 15 if key == "volume" else 5
    acceptance_metric = "wape_pct" if key == "volume" else "mae_kph"
    roles = {}
    for index, role in enumerate(("sumo", "hybrid"), 1):
        mae = mean(abs(row[index] - row[0]) for row in rows)
        error = (100 * mae / field_mean if field_mean else None) if key == "volume" else mae
        roles[role] = {
            "simulated_mean": mean(row[index] for row in rows), "mae": mae, acceptance_metric: error,
            "status": "insufficient_data" if error is None else "pass" if error <= threshold else "fail",
        }
    return {"acceptance_metric": acceptance_metric, "threshold": threshold, "field_mean": field_mean, **roles}


def articulated_replay_arm(report, name):
    if report.get("engine") != "junction-cpp":
        raise ValueError("Expected a Junction C++ articulated replay")
    trial = report["trials"][name]
    return {
        "scope": "Ankeng articulated hold-line replay",
        "window": report["window"],
        "warmup_minutes": report["warmup_minutes"],
        "map_sha256": report["map_sha256"],
        "demand_sha256": trial["demand"]["demand_sha256"],
        "boundary_sha256": trial["demand"]["boundary_sha256"],
        "series": [{**row, "detector_id": row["station"]} for row in trial["series"]],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("candidate", type=Path, nargs="?")
    parser.add_argument("--detector", default="downstream")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--class-sensitivity", action="store_true")
    mode.add_argument("--sumo-vs-hybrid", action="store_true",
                      help="Compare raw SUMO report.json to a verified live handoff report")
    mode.add_argument("--live-policies", action="store_true",
                      help="Compare verified live policies against the same paired field records")
    mode.add_argument("--articulated-replay", action="store_true",
                      help="Compare original and extended holds in one Junction replay report")
    mode.add_argument("--linked-policies", action="store_true",
                      help="Compare two linked-merge policy reports with matching maps and requests")
    args = parser.parse_args()
    if args.articulated_replay == (args.candidate is not None):
        parser.error("Pass one report for --articulated-replay or two reports for the other modes")
    paths = [args.baseline] if args.articulated_replay else [args.baseline, args.candidate]
    raw = [path.read_bytes() for path in paths]
    names = None
    if args.articulated_replay:
        names = ("original", "extended")
        report = json.loads(raw[0])
        baseline, candidate = (articulated_replay_arm(report, name) for name in names)
    elif args.linked_policies:
        reports = list(map(json.loads, raw))
        if any(len(report["trials"]) != 1 for report in reports):
            parser.error("--linked-policies requires a single named trial in each input report")
        names = tuple(next(iter(report["trials"])) for report in reports)
        baseline, candidate = (articulated_replay_arm(report, name) for report, name in zip(reports, names))
    else:
        baseline, candidate = map(json.loads, raw)
    if names and any(not baseline[key] or baseline[key] != candidate[key] for key in ("map_sha256", "demand_sha256")):
        parser.error("Articulated replays require the same source map and simulated requests")
    if not (args.sumo_vs_hybrid or args.live_policies) and any(baseline[key] != candidate[key] for key in ("window", "warmup_minutes", "scope")):
        parser.error("Reports must cover the same scene scope, warmup and input window")
    if args.class_sensitivity:
        first, second = (report["accounting"].get("measured_demand_sha256") for report in (baseline, candidate))
        if not first or first != second or baseline["boundary_sha256"] == candidate["boundary_sha256"]:
            parser.error("Class sensitivity requires matching measured demand and different simulation inputs")
    elif not (args.sumo_vs_hybrid or args.live_policies) and (not baseline["boundary_sha256"] or baseline["boundary_sha256"] != candidate["boundary_sha256"]):
        parser.error("Policy estimates require matching simulated demand")
    if args.sumo_vs_hybrid:
        first, second = live_comparison(baseline, candidate, args.detector)
    elif args.live_policies:
        first, second = live_policy_comparison(baseline, candidate, args.detector)
        names = (baseline["scenario_id"], candidate["scenario_id"])
    else:
        first, second = baseline, candidate
    metrics = {}
    for key in ("volume", "speed_kph"):
        runs = paired_runs(first, second, args.detector, key)
        metrics[key] = summarize(runs, not args.class_sensitivity)
        if args.sumo_vs_hybrid:
            metrics[key]["acceptance"] = acceptance_scores(runs, key)
    print(json.dumps({
        "inputs": [{"report": str(path), "sha256": sha256(data).hexdigest()} for path, data in zip(paths, raw)],
        "detector_id": args.detector,
        "window": baseline["window"],
        "class_sensitivity": args.class_sensitivity,
        **({"comparison": names} if names else {}),
        **({} if args.class_sensitivity else {
            "method": "paired moving-block percentile bootstrap",
            "replicates": REPLICATES,
            "seed": SEED,
        }),
        **({
            "comparison": ["sumo", "hybrid"], "warmup_minutes": baseline["warmup_minutes"],
            "source_demand_sha256": baseline["source_demand_sha256"], "source_map_sha256": baseline["source_map_sha256"],
            "tunnel_speed_cap_mps": {"sumo": baseline.get("tunnel_speed_cap_mps"), "hybrid": candidate.get("tunnel_speed_cap_mps")},
            "same_explicit_tunnel_cap": bool(baseline.get("tunnel_speed_cap_mps"))
            and baseline["tunnel_speed_cap_mps"] == candidate.get("tunnel_speed_cap_mps"),
            "recovery": {"status": "insufficient_data", "reason": "No observed road incident in this Ankeng window"},
        } if args.sumo_vs_hybrid else {}),
        "metrics": metrics,
    }, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
