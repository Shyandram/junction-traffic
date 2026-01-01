"""Tabulate research/amit-sumo-ablation.mjs outputs (mean and min-max across seeds per variant).

Usage: python research/amit-sumo-ablation-table.py SUMMARY.json [SUMMARY.json ...]
Each SUMMARY is the JSON printed by one `sumo` or `junction` run.
"""
import json
import statistics
import sys


def fmt(values):
    values = [v for v in values if v is not None]
    if not values:
        return "-"
    mean = statistics.fmean(values)
    return f"{mean:.2f}" if max(values) - min(values) < 0.005 else f"{mean:.2f} [{min(values):.2f}, {max(values):.2f}]"


print("| clip | variant | seeds | lead n | lead MAE s | lead bias s | green hw model med s | green hw abs diff s "
      "| first-10 hw model med s (field) | stop dist m | move->line s |")
print("| --- | --- | ---: | ---: | --- | --- | --- | --- | --- | --- | --- |")
for path in sys.argv[1:]:
    data = json.load(open(path))
    rows = data["results"] if "results" in data else [dict(data, seed="-")]
    groups = {}
    for row in rows:
        groups.setdefault(row.get("variant", "baseline"), []).append(row)
    for name, items in groups.items():
        pick = lambda f: [f(x) for x in items]
        print(f"| {data['recording_id']} | {data['engine']}:{name} | {len(items)} | {items[0]['lead']['cycles']} "
              f"| {fmt(pick(lambda x: x['lead']['mae_s']))} | {fmt(pick(lambda x: x['lead']['bias_s']))} "
              f"| {fmt(pick(lambda x: x['green_headway']['model_median_s']))} | {fmt(pick(lambda x: x['green_headway']['abs_diff_s']))} "
              f"| {fmt(pick(lambda x: x['queue_headway_first10']['model_median_s']))} ({items[0]['queue_headway_first10']['field_median_s']:.2f}) "
              f"| {fmt(pick(lambda x: x['motion']['stop_distance_m']))} | {fmt(pick(lambda x: x['motion']['move_to_stopline_s']))} |")
