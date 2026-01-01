"""Median gap between consecutive road admissions (entry 12 m upstream of the stop line) inside one green window.

Usage: python research/amit-sumo-ablation-admission.py CORE_DIR SUMO_FCD JUNCTION_RUN.json [JUNCTION_RUN.json ...]
CORE_DIR is the exported package (signals.json, manifest.json). SUMO admissions are the first FCD sample of each
vehicle; Junction admissions are the spawn ticks recorded by research/amit-sumo-ablation.mjs.
"""
import json
import os
import re
import statistics
import sys

core, fcd_path, *runs = sys.argv[1:]
manifest = json.load(open(os.path.join(core, "manifest.json")))
step_s = manifest["step_ns"] / 1e9
step_ms = round(manifest["step_ns"] / 1e6)
group = manifest["closed_loop"]["study"]["monitoring"]["signal_group_id"]
greens = [(row["tick"], row["until_tick"]) for row in json.load(open(os.path.join(core, "signals.json")))
          if row["signal_group_id"] == group and row["state"] == "green"]


def headways(ticks):
    ticks = sorted(ticks)
    return [(b - a) * step_s for a, b in zip(ticks, ticks[1:]) if any(g0 <= a and b < g1 for g0, g1 in greens)]


first = {}
text = open(fcd_path).read()
for match in re.finditer(r'<timestep time="([^"]+)"(?:\s*/>|>(.*?)</timestep>)', text, re.S):
    tick = round(float(match.group(1)) * 1000 / step_ms) + 1
    for vehicle in re.finditer(r'<vehicle id="([^"]+)"', match.group(2) or ""):
        first.setdefault(vehicle.group(1), tick)
rows = [("sumo:" + os.path.basename(fcd_path), headways(first.values()))]
rows += [("junction:" + json.load(open(path))["variant"], headways(json.load(open(path))["admission"]["ticks"])) for path in runs]
for name, values in rows:
    print(f"{name}\tn={len(values)}\tmedian_s={statistics.median(values):.2f}")
