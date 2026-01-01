#!/usr/bin/env python3
"""LIFT harness for the meso comparator (G17 M0, spec §8.6, plan Task 3).

The only program in this repo that imports LIFT. LIFT has no LICENSE file (spec §3.5), so it is
read from the pinned, git-ignored checkout passed with --lift and is never modified: a case becomes
attribute overrides on LIFT's own config module, applied before LIFT's modules import it.

  python3 -I -B meso-lift-harness.py export-sample --lift DIR --out CASE_JSON
  python3 -I -B meso-lift-harness.py run --lift DIR --case CASE_JSON --seed N --arm lwr|default --out OUT_JSON
  python3 -I -B meso-lift-harness.py signal-check --lift DIR --case CASE_JSON --cycles N [--no-guard] [--probe T,...] --out OUT_JSON

Run one process per `run`: LIFT binds config with `from config import ...` at import, so a second
in-process run would reuse the first case's constants. Run from an empty working directory.
"""
import argparse
import hashlib
import importlib.util
import json
import math
import subprocess
import sys
import time
from pathlib import Path as FsPath

sys.dont_write_bytecode = True  # never leave __pycache__ inside the reference checkout (plan Review Focus 5)

LIFT_COMMIT = "da089ebebe77fe8f9e0988c90c59f2e0d280fc2c"  # research/meso-references.mjs REFERENCES.lift
CASE_SCHEMA = "junction-meso-case-v1"  # research/meso-case.mjs
RUN_SCHEMA = "junction-meso-lift-run-v1"
SAMPLE_ID = "e-m2-lift-sample"
DT_S = 0.01  # plan ruling R5: matches LIFT's round(..., 2) on event times (model.py t = round(t + delta_t, 2))
CENTIS_PER_S = 100  # LIFT event times are multiples of 0.01 s (model.py), so integrals are exact in centiseconds
BIN_S = 60  # spec §8.6 shared grid
ARMS = ("lwr", "default")
# A section without a signal: green == cycle makes LIFT's `(start + t) % cycle <= green` (link.py:82)
# always true. The value 60 is the brief's; any green == cycle works.
ALWAYS_GREEN = {"cycle_s": 60, "green_s": 60, "start_in_cycle_s": 0}


def git_head(lift_dir):
    result = subprocess.run(["git", "-C", str(lift_dir), "rev-parse", "HEAD"], capture_output=True, text=True)
    if result.returncode != 0:
        raise SystemExit(f"LIFT checkout missing: run research/meso-fetch-references.sh ({lift_dir})")
    commit = result.stdout.strip()
    if commit != LIFT_COMMIT:
        raise SystemExit(f"LIFT checkout at {commit}, expected {LIFT_COMMIT}: run research/meso-fetch-references.sh")
    return commit


def load_config(lift_dir):
    """Execute the checkout's own config.py as a fresh module; nothing is registered or written."""
    spec = importlib.util.spec_from_file_location("config", FsPath(lift_dir) / "config.py")
    config = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(config)
    return config


def topological_order(nodes, edges, rank):
    """Kahn's order of the union graph; among ready nodes the lowest `rank` goes first (ruling F24)."""
    indegree = {n: 0 for n in nodes}
    for a in nodes:
        for b in edges[a]:
            indegree[b] += 1
    ready = [n for n in nodes if indegree[n] == 0]
    order = []
    while ready:
        ready.sort(key=rank)
        node = ready.pop(0)
        order.append(node)
        for b in edges[node]:
            indegree[b] -= 1
            if indegree[b] == 0:
                ready.append(b)
    if len(order) != len(nodes):
        raise ValueError("LIFT PATH union graph has a cycle; sections cannot be topologically ordered")
    return order


def export_sample(config, commit):
    """junction-meso-case-v1 from the unmodified LIFT config.py (task-3 brief field mapping)."""
    if config.UNIFORM:
        raise ValueError("config.UNIFORM is True; only exponential demand maps to lift-generated")
    links = list(config.LINKS)
    successors = {link: [] for link in links}
    first_seen = {}
    for path_id, path in config.PATH.items():
        for k, link in enumerate(path):
            first_seen.setdefault(link, len(first_seen))
            if k + 1 < len(path) and path[k + 1] not in successors[link]:
                successors[link].append(path[k + 1])
    unseen = len(first_seen)
    order = topological_order(links, successors, lambda n: first_seen.get(n, unseen + links.index(n)))

    turn_successors = {}
    for link in links:
        turning = set(config.PATH_EXIT_TURN.get(link, []))
        turn, straight = [], set()
        for path_id, path in config.PATH.items():
            if link not in path:
                continue
            k = path.index(link)
            following = path[k + 1] if k + 1 < len(path) else None
            if path_id in turning:
                if following is None:
                    raise ValueError(f"turning path {path_id} ends at link {link}; a turn successor cannot express it")
                if following not in turn:
                    turn.append(following)
            elif following is not None:
                straight.add(following)
        shared = straight.intersection(turn)
        if shared:
            raise ValueError(f"link {link}: turning and straight paths share successor(s) {sorted(shared)}")
        turn_successors[link] = turn

    fd = {
        "v_f_mps": config.SPEED,
        "w_mps": config.LENGTH / config.REACTION,  # objects/hole.py: wave_speed = LENGTH / REACTION
        "k_j_veh_per_m_lane": 1 / config.LENGTH,
        "capacity_veh_per_s_lane": 1 / config.MIN_HEADWAY_STRAIGHT,
        "source": f"LIFT config.py @ {commit}",
    }
    sections = []
    for link in order:
        section = {
            "id": str(link),
            "length_m": config.LINKS[link],
            "storage_length_m": config.LINKS[link] - config.INTERSECTION_WIDTH,  # objects/link.py:51
            "lanes": config.LANE_NUM[link],
            "external": link in config.EXTERNAL_LINKS,
            "successors": [str(n) for n in sorted(successors[link], key=order.index)],
            "fd": dict(fd),
        }
        if turn_successors[link]:
            section["turn_successors"] = [str(n) for n in turn_successors[link]]
            section["turn_capacity_veh_per_s_lane"] = 1 / config.MIN_HEADWAY_TURN
        sections.append(section)
    return {
        "schema": CASE_SCHEMA,
        "id": SAMPLE_ID,
        "source": {"kind": "lift-config", "commit": commit, "green_origin": "inclusive", "notes": [
            "exported from the unmodified LIFT config.py; section order is topological, ties by first appearance over PATH",
        ]},
        "dt_s": DT_S,
        "duration_s": config.T,
        "vehicle_length_m": config.LENGTH,
        "sections": sections,
        "routes": [{"id": str(pid), "sections": [str(n) for n in path]} for pid, path in config.PATH.items()],
        # LIFT's own inclusive green (link.py:82): GREEN_EXIT is kept unchanged (ruling R18).
        "signals": [{"section_id": str(link), "cycle_s": config.CYCLE[link], "green_s": config.GREEN_EXIT[link],
                     "start_in_cycle_s": config.START_IN_CYCLE_EXIT[link]} for link in order if link in config.CYCLE],
        "demand": {"kind": "lift-generated", "time_interval_s": config.TIME_INTERVAL,
                   "per_route": {str(pid): list(config.DEMAND[pid]) for pid in config.PATH}},
        "measurement": {"bin_s": BIN_S, "aggregate_s": config.AGG_INTERVAL},
    }


def _single(values, name):
    distinct = sorted(set(values))
    if len(distinct) != 1:
        raise ValueError(f"LIFT has one global {name}; the case has {distinct}")
    return distinct[0]


def route_index(case):
    """Case route ids → LIFT path ids 1..n in case order (ruling F15); vehicle_id = path.id * 10000 + k."""
    return {route["id"]: k + 1 for k, route in enumerate(case["routes"])}


# [推導] Float error does not accumulate: model.py:66-67 re-rounds t to 0.01 s at every event. Each green test
# (link.py:82, called from model.py:36-37) reads a request time one or two float operations from a rounded value
# (max of t, link_exit_time and time_exit_supply, then + start_in_cycle and % cycle), so its error is a few ulp of
# ≤ 10^4 s, about 1e-11 s, far below 1e-6 s. And 1e-6 s is far below the 0.01 s grid, so truly off-grid requests
# just after green still read red.
GREEN_GUARD_S = 1e-6


def green_exit(case, signal, float_guard=True):
    """GREEN_EXIT for one signal. LIFT tests green in float at unrounded exit times (model.py:36-37 → link.py:82),
    so a half-open green stored as d − dt_s (ruling R18) reads red a few ulp past the last green tick, e.g. at
    t = 24.990000000000002 against 24.99. Float guard (R18 amendment, narrowed): pass green_s + GREEN_GUARD_S for
    half-open origins, so LIFT's float test sees exactly signalHeld's green ticks. Inclusive (LIFT-exported) greens
    pass unchanged. A red reading also resets link.next_exit_seq (model.py:39), which matters in the default arm only
    (start-up headways); the lwr arm sets SECOND/THIRD_HEADWAY to the straight headway."""
    if float_guard and case["source"].get("green_origin") == "half-open":
        return signal["green_s"] + GREEN_GUARD_S
    return signal["green_s"]


def build_overrides(case, arm, float_guard=True):
    """config attribute overrides for one case and arm. Never sets Q_* or D (they feed only config.py's own derivations)."""
    if arm not in ARMS:
        raise ValueError(f"arm must be one of {ARMS}")
    if case["dt_s"] != DT_S:
        # model.py:66-67 rounds every event time to 0.01 s, so LIFT has no other grid (ruling R5).
        raise ValueError(f"LIFT runs on a 0.01 s grid (model.py:66-67); case dt_s is {case['dt_s']}")
    sections = case["sections"]
    fd = lambda key: _single([s["fd"][key] for s in sections], f"fd.{key}")
    k_j, w, v_f, capacity = fd("k_j_veh_per_m_lane"), fd("w_mps"), fd("v_f_mps"), fd("capacity_veh_per_s_lane")
    length = 1 / k_j
    # config.py:10-11 derive headways as round(1 / Q, 2); the same rounding keeps τ on LIFT's 0.01 s grid.
    straight = round(1 / capacity, 2)
    turn_caps = [s["turn_capacity_veh_per_s_lane"] for s in sections if "turn_capacity_veh_per_s_lane" in s]
    turn = round(1 / _single(turn_caps, "turn capacity"), 2) if turn_caps else straight
    width = _single([round(s["length_m"] - s.get("storage_length_m", s["length_m"]), 9) for s in sections],
                    "INTERSECTION_WIDTH (length_m − storage_length_m)")
    index = route_index(case)
    signals = {s["section_id"]: s for s in case["signals"]}
    signal = lambda sid: signals.get(sid, ALWAYS_GREEN)

    path_exit_turn = {}
    for section in sections:
        turning = set(section.get("turn_successors", []))
        ids = []
        for route in case["routes"]:
            seq = route["sections"]
            if section["id"] in seq:
                k = seq.index(section["id"])
                if k + 1 < len(seq) and seq[k + 1] in turning:
                    ids.append(index[route["id"]])
        path_exit_turn[section["id"]] = ids

    demand = case["demand"]
    if demand["kind"] == "lift-generated":
        per_route = {index[rid]: list(counts) for rid, counts in demand["per_route"].items()}
        time_interval = demand["time_interval_s"]
    else:
        # objects/path.py _fill_demand reads DEMAND[path.id] for every path; trips are injected instead.
        per_route = {index[route["id"]]: [] for route in case["routes"]}
        time_interval = case["duration_s"]  # unused: neither generator is called for trip demand
    overrides = {
        "LINKS": {s["id"]: s["length_m"] for s in sections},
        "EXTERNAL_LINKS": [s["id"] for s in sections if s["external"]],
        "LANE_NUM": {s["id"]: s["lanes"] for s in sections},
        "PATH": {index[route["id"]]: list(route["sections"]) for route in case["routes"]},
        "PATH_EXIT_TURN": path_exit_turn,
        "CYCLE": {s["id"]: signal(s["id"])["cycle_s"] for s in sections},
        "START_IN_CYCLE_EXIT": {s["id"]: signal(s["id"])["start_in_cycle_s"] for s in sections},
        "GREEN_EXIT": {s["id"]: green_exit(case, signals[s["id"]], float_guard) if s["id"] in signals else ALWAYS_GREEN["green_s"]
                       for s in sections},
        "INTERSECTION_WIDTH": width,
        "LENGTH": length,
        "SPEED": v_f,
        "REACTION": length / w,  # objects/hole.py: w = LENGTH / REACTION
        "MIN_HEADWAY_STRAIGHT": straight,
        "MIN_HEADWAY_TURN": turn,
        "DEMAND": per_route,
        "TIME_INTERVAL": time_interval,
        "T": case["duration_s"],
        "AGG_INTERVAL": case["measurement"]["aggregate_s"],
        "NUM_LINK": sum(1 for s in sections if not s["external"]),  # config.py:19 counts internal links
        "NUM_PATH": len(case["routes"]),
        "UNIFORM": False,
    }
    if arm == "lwr":
        # Plan ruling R4: pure LWR, start-up delay off. config.py:14-15 derive these at import.
        overrides["SECOND_HEADWAY"] = straight
        overrides["THIRD_HEADWAY"] = straight
    # arm "default" leaves SECOND_HEADWAY and THIRD_HEADWAY at the pinned checkout's config.py:14-15 values.
    return overrides


def sha256_json(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode("utf-8")).hexdigest()


def section_series(link, times, duration_s):
    """Per-bin mean vehicle count and exit count for one link, exact in integer centiseconds.

    LIFT records `accumulation[i]` before processing the events at time[i] (model.py), so the count on
    [time[i], time[i+1]) is accumulation[i+1], and after the last event it is len(link.remain).
    (LIFT's calculate_density pairs accumulation[i] with step[i+1], link.py:103: one event early.)
    """
    end = round(duration_s * CENTIS_PER_S)
    width = BIN_S * CENTIS_PER_S
    n_bins = math.ceil(end / width)
    area = [0] * n_bins
    edges = [0] + [round(t * CENTIS_PER_S) for t in times] + [end]
    counts = list(link.accumulation) + [len(link.remain)]
    for (a, b), count in zip(zip(edges, edges[1:]), counts):
        while count and a < b:
            k = a // width
            cut = min(b, (k + 1) * width)
            area[k] += count * (cut - a)
            a = cut
    exits = [0] * n_bins
    for stamp in link.exit_stamp:
        c = round(stamp * CENTIS_PER_S)
        # Half-open bins [k·bin, (k+1)·bin) as in LIFT calculate_flow (link.py:114). An exit at exactly
        # t == T (model.py processes events while t <= T) lies outside [0, T) and is not binned; a
        # finishing trip still appears in `trips`.
        if c < end:
            exits[c // width] += 1
    mean = [area[k] / (min(end, (k + 1) * width) - k * width) for k in range(n_bins)]
    return {"mean_vehicles": mean, "exits": exits}


def run_case(lift_dir, case, seed, arm):
    if case.get("schema") != CASE_SCHEMA:
        raise ValueError(f"case schema must be {CASE_SCHEMA}")
    commit = git_head(lift_dir)
    config = load_config(lift_dir)
    overrides = build_overrides(case, arm)
    for key, value in overrides.items():
        setattr(config, key, value)
    sys.modules["config"] = config
    sys.path.insert(0, str(lift_dir))
    import numpy as np
    from create_objects import Object
    from model import LIFT
    from objects.vehicle import Vehicle

    index = route_index(case)
    route_ids = {k: rid for rid, k in index.items()}
    np.random.seed(seed)
    obj = Object()
    demand = case["demand"]
    if demand["kind"] == "lift-generated":
        obj.generate_exponential_entry()
    else:
        # Plan ruling R3: LIFT's own Vehicle appended to link.entry, as create_objects.py does.
        counters = {}
        for trip in sorted(demand["trips"], key=lambda t: t["request_s"]):
            path = obj.Paths[index[trip["route_id"]]]
            entrance = obj.Links[path.link_list[0]]
            k = counters.get(path.id, 0)
            counters[path.id] = k + 1
            entrance.entry.append(Vehicle(path.id * 10000 + k, path, entrance, trip["request_s"]))
        for link in obj.Links.values():
            link.entry.sort(key=lambda v: v.entry_time)
    # LIFT pops link.entry while it runs, so the requests are captured first.
    entries = sorted(({"vehicle_id": v.id, "route_id": route_ids[v.path.id], "request_s": v.entry_time}
                      for link in obj.Links.values() for v in link.entry),
                     key=lambda e: (e["request_s"], e["vehicle_id"]))

    started = time.perf_counter()
    obj = LIFT(obj)
    wall_s = time.perf_counter() - started

    internal = [s["id"] for s in case["sections"] if not s["external"]]
    series = {sid: section_series(obj.Links[sid], obj.time, case["duration_s"]) for sid in internal}
    lift_density = {}
    for sid in internal:
        link = obj.Links[sid]
        link.densities = []
        try:
            link.calculate_density(config.AGG_INTERVAL, obj.time, obj.step)
            lift_density[sid] = list(link.densities)
        except ZeroDivisionError:  # an interval with no events has total_time 0 (link.py:106)
            lift_density[sid] = None
    trips = [{"route_id": route_ids[path.id], "exit_s": trip.finish_time, "travel_s": trip.travel_time}
             for path in obj.Paths.values() for trip in path.finished_trips]
    trips.sort(key=lambda t: (t["exit_s"], index[t["route_id"]]))

    payload = {
        "schema": RUN_SCHEMA,
        "lift_commit": commit,
        "case_id": case["id"],
        "seed": seed,
        "arm": arm,
        "overrides_sha256": sha256_json(overrides),
        "route_ids": {str(k): rid for k, rid in route_ids.items()},
        "entries": entries,
        "series": {"bin_s": BIN_S, "sections": series},
        "lift_density": lift_density,
        # What LIFT actually ran with, after overrides: GREEN_EXIT carries the R18 float guard, and the
        # default arm's SECOND/THIRD_HEADWAY are the pinned checkout's config.py:14-15 values.
        "lift_effective": {"GREEN_EXIT": {str(k): v for k, v in config.GREEN_EXIT.items()},
                           "SECOND_HEADWAY": config.SECOND_HEADWAY, "THIRD_HEADWAY": config.THIRD_HEADWAY},
        "trips": trips,
    }
    payload = json.loads(json.dumps(payload))  # hash exactly what is written (int keys become strings)
    return {**payload, "payload_sha256": sha256_json(payload), "wall_s": wall_s}


def signal_check(lift_dir, case, cycles, float_guard, probes=()):
    """LIFT's own green test (Link.in_green_exit, link.py:79-86) for every signalised section, at each tick k of
    `cycles` cycles, on four float spellings of the tick time: k·dt, round(k·dt, 2) and the doubles either side of
    it. Returns {"ticks": {section_id: [str of "1"/"0" per tick] per spelling}, "probes": {section_id: [bool per
    probe time]}}; "1"/true means green."""
    git_head(lift_dir)
    config = load_config(lift_dir)
    for key, value in build_overrides(case, "lwr", float_guard=float_guard).items():
        setattr(config, key, value)
    sys.modules["config"] = config
    sys.path.insert(0, str(lift_dir))
    from create_objects import Object

    obj = Object()
    dt = case["dt_s"]
    out = {}
    probed = {}
    for signal in case["signals"]:
        link = obj.Links[signal["section_id"]]
        probed[signal["section_id"]] = [link.in_green_exit(t)[0] for t in probes]
        ticks = round(cycles * signal["cycle_s"] / dt)
        spellings = [lambda k: k * dt, lambda k: round(k * dt, 2),
                     lambda k: math.nextafter(round(k * dt, 2), -math.inf), lambda k: math.nextafter(round(k * dt, 2), math.inf)]
        out[signal["section_id"]] = ["".join("1" if link.in_green_exit(max(0.0, f(k)))[0] else "0" for k in range(ticks))
                                     for f in spellings]
    return {"ticks": out, "probes": probed}


def write_json(path, value, **kwargs):
    path = FsPath(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, sort_keys=True, **kwargs) + "\n")


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    export = commands.add_parser("export-sample")
    export.add_argument("--lift", required=True)
    export.add_argument("--out", required=True)
    run = commands.add_parser("run")
    run.add_argument("--lift", required=True)
    run.add_argument("--case", required=True)
    run.add_argument("--seed", required=True, type=int)
    run.add_argument("--arm", required=True, choices=ARMS)
    run.add_argument("--out", required=True)
    check = commands.add_parser("signal-check")
    check.add_argument("--lift", required=True)
    check.add_argument("--case", required=True)
    check.add_argument("--cycles", required=True, type=int)
    check.add_argument("--no-guard", action="store_true", help="omit the R18 float guard (demonstrates the mismatch)")
    check.add_argument("--probe", default="", help="comma-separated absolute times to read with LIFT's green test")
    check.add_argument("--out", required=True)
    args = parser.parse_args(argv)
    lift_dir = FsPath(args.lift).resolve()
    if args.command == "export-sample":
        commit = git_head(lift_dir)
        write_json(args.out, export_sample(load_config(lift_dir), commit), indent=2)
    elif args.command == "signal-check":
        case = json.loads(FsPath(args.case).read_text())
        probes = [float(t) for t in args.probe.split(",") if t]
        write_json(args.out, signal_check(lift_dir, case, args.cycles, not args.no_guard, probes))
    else:
        case = json.loads(FsPath(args.case).read_text())
        write_json(args.out, run_case(lift_dir, case, args.seed, args.arm))


if __name__ == "__main__":
    main(sys.argv[1:])
