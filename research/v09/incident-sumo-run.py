"""v0.9 T19: replay the Puding boundary demand on the four-lane SUMO road with a timed single-lane closure.

A repo-local adaptation of the development replay script puding-sumo.py (a runner of the SUMO binaries as a black box; no SUMO source). Changes:
  * --vtype-overrides FILE: { all?, car?, heavy_vehicle? } Krauss attributes written on the vTypes (the frozen car set of T16b);
  * --dump FILE: one gzip JSONL line per step with every vehicle's road section, lane, front x and speed, and the ids that departed and arrived,
    so the interface layer (incident-cpp-compare.mjs) computes the observer inputs from the same kind of rows as for the C++ frames;
  * the same demand file, network geometry, detectors, lane-change settings and closure as the development script.
Usage: python incident-sumo-run.py DEMAND.json WORKDIR open|closed [--vtype-overrides FILE] [--dump FILE.gz] [--seed 42]
"""

import argparse
from contextlib import redirect_stdout
from hashlib import sha256
import gzip
import importlib.util
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import xml.etree.ElementTree as ET

REPO = Path(__file__).resolve().parents[2]
SEATTLE = REPO / "research" / "engine-field-seattle-sumo.py"
SEATTLE_SPEC = importlib.util.spec_from_file_location("junction_seattle_sumo", SEATTLE)
seattle = importlib.util.module_from_spec(SEATTLE_SPEC)
SEATTLE_SPEC.loader.exec_module(seattle)

LANES = 4
EDGES = (("approach", "entry", "obstruction"),
         ("controlled", "obstruction", "control_end"),
         ("tail", "control_end", "exit"))
CLASSES = {"car": ("passenger", 2.4, 4, 1.7), "heavy_vehicle": ("truck", 1.3, 4, 2.5)}
HEAVY_LANE_CHANGE_MODE = 512  # Disallow autonomous changes while retaining safety-gap checks.
DETECTORS = {"upstream": ("approach", "entry"), "downstream": ("tail", "control_end")}
SECTION = {name: index for index, (name, _, _) in enumerate(EDGES)}


def sumo_lane(lane):
    return LANES - 1 - lane


def tick(seconds, step):
    converted = seconds / step
    if not math.isclose(converted, round(converted), rel_tol=0, abs_tol=1e-8):
        raise ValueError(f"Expected a time on the {step} s simulation grid: {seconds}")
    return round(converted)


def validate(data):
    step, duration, close, reopen = (data[key] for key in ("step_s", "duration_s", "close_s", "reopen_s"))
    if step != 0.2 or duration <= 0 or duration % 60 != 0 or not 0 <= close < reopen <= duration:
        raise ValueError("Expected 0.2 s steps, complete minutes and closure times within the replay")
    for time in (duration, close, reopen):
        tick(time, step)
    g, width, maximum = data["geometry"], data["width_m"], data["speed_mps"]
    stations = [g[name] for name in ("entry", "upstream", "obstruction", "control_end", "downstream", "exit")]
    if not all(math.isfinite(value) for value in (*stations, width, maximum)):
        raise ValueError("Expected finite road geometry and speed")
    if width <= 0 or maximum <= 0 or not all(a < b for a, b in zip(stations, stations[1:])):
        raise ValueError("Expected a directed road with strictly ordered geometry")
    for kind in CLASSES:
        vehicle = data["vehicles"][kind]
        length, body_width = (vehicle[key] for key in ("length_m", "width_m"))
        if not all(math.isfinite(value) for value in (length, body_width)) or not (
            0 < length < g["upstream"] - g["entry"] and 0 < body_width <= width
        ):
            raise ValueError(f"Invalid {kind} footprint")
    ids = set()
    for row in data["requests"]:
        identifier, lane, time, speed = (row[key] for key in ("id", "lane", "time_s", "speed_mps"))
        if not isinstance(identifier, str) or not identifier or identifier in ids:
            raise ValueError(f"Invalid or repeated request ID: {identifier!r}")
        if type(lane) is not int or not 0 <= lane < LANES or row["type"] not in CLASSES:
            raise ValueError(f"Invalid request lane or class for {identifier}")
        if not math.isfinite(time) or not 0 <= time < duration or not math.isfinite(speed) or not 0 <= speed <= maximum:
            raise ValueError(f"Invalid requested clock or speed for {identifier}")
        tick(time, step)
        ids.add(identifier)
    return ids


def build(data, directory, overrides):
    g = data["geometry"]
    seattle.write(directory, "nodes.xml", "nodes",
                  [("node", {"id": name, "x": g[name], "y": 0, "type": "priority"})
                   for name in ("entry", "obstruction", "control_end", "exit")])
    seattle.write(directory, "edges.xml", "edges",
                  [("edge", {"id": edge, "from": start, "to": end, "numLanes": LANES,
                             "speed": data["speed_mps"], "width": data["width_m"], "spreadType": "right"})
                   for edge, start, end in EDGES])
    seattle.write(directory, "connections.xml", "connections",
                  [("connection", {"from": left[0], "to": right[0], "fromLane": lane, "toLane": lane})
                   for left, right in zip(EDGES, EDGES[1:]) for lane in range(LANES)])
    subprocess.run(["netconvert", "--node-files", "nodes.xml", "--edge-files", "edges.xml",
                    "--connection-files", "connections.xml", "--no-internal-links", "true",
                    "--junctions.scurve-stretch", "0", "--precision", "12", "--output-file", "road.net.xml"],
                   check=True, cwd=directory, stdout=sys.stderr)

    routes = []
    for kind, (vclass, acceleration, braking, gap) in CLASSES.items():
        attributes = {"id": kind, "vClass": vclass, "length": data["vehicles"][kind]["length_m"],
                      "width": data["vehicles"][kind]["width_m"], "minGap": gap, "accel": acceleration,
                      "decel": braking, "emergencyDecel": 9, "maxSpeed": data["speed_mps"],
                      "speedFactor": 1, "speedDev": 0, "sigma": 0, "lcSpeedGain": 0, "lcKeepRight": 0,
                      **({"lcStrategic": -1, "lcCooperative": -1} if kind == "heavy_vehicle" else {})}
        attributes.update(overrides.get("all", {}))
        attributes.update(overrides.get(kind, {}))
        routes.append(("vType", attributes))
    routes.append(("route", {"id": "through", "edges": " ".join(edge[0] for edge in EDGES)}))
    routes.extend(("vehicle", {"id": row["id"], "type": row["type"], "route": "through",
                               "depart": row["time_s"], "departLane": sumo_lane(row["lane"]),
                               "departPos": data["vehicles"][row["type"]]["length_m"],
                               "departSpeed": row["speed_mps"]})
                  for row in sorted(data["requests"], key=lambda item: (item["time_s"], item["id"])))
    seattle.write(directory, "demand.rou.xml", "routes", routes)

    seattle.write(directory, "detectors.add.xml", "additional",
                  [("instantInductionLoop", {"id": f"{site}-{lane}", "lane": f"{edge}_{sumo_lane(lane)}",
                                             "pos": g[site] - g[start], "file": "loops.out.xml"})
                   for site, (edge, start) in DETECTORS.items() for lane in range(LANES)])


def check_import(traci, data):
    g = data["geometry"]
    expected_lanes = {f"{edge}_{lane}" for edge, _, _ in EDGES for lane in range(LANES)}
    if set(traci.lane.getIDList()) != expected_lanes:
        raise ValueError("Imported SUMO road does not have the expected four-lane edges")
    for index, (edge, start, end) in enumerate(EDGES):
        for lane in range(LANES):
            lane_id = f"{edge}_{lane}"
            for actual, expected in ((traci.lane.getLength(lane_id), g[end] - g[start]),
                                     (traci.lane.getWidth(lane_id), data["width_m"]),
                                     (traci.lane.getMaxSpeed(lane_id), data["speed_mps"])):
                if not math.isclose(actual, expected, rel_tol=0, abs_tol=1e-8):
                    raise ValueError(f"Unexpected imported geometry or speed on {lane_id}: {actual} != {expected}")
            links = [row[0] for row in traci.lane.getLinks(lane_id)]
            expected_links = [f"{EDGES[index + 1][0]}_{lane}"] if index + 1 < len(EDGES) else []
            if links != expected_links:
                raise ValueError(f"Unexpected imported lane links for {lane_id}: {links}")
        if traci.lane.getShape(f"{edge}_{sumo_lane(0)}")[0][1] <= traci.lane.getShape(f"{edge}_0")[0][1]:
            raise ValueError(f"Lane zero must map to the direction's leftmost lane on {edge}")
    for kind in CLASSES:
        dimensions = [traci.vehicletype.getLength(kind), traci.vehicletype.getWidth(kind)]
        if dimensions != [data["vehicles"][kind][key] for key in ("length_m", "width_m")]:
            raise ValueError(f"Imported {kind} footprint does not match the shared demand")


def read_minutes(path, duration, admitted, heavy_lanes):
    minutes = [{site: [{"count": 0, "speed_kmh": None} for _ in range(LANES)] for site in DETECTORS}
               for _ in range(round(duration / 60))]
    crossings = {}
    for _, event in ET.iterparse(path, events=("end",)):
        if event.tag == "instantOut" and event.get("state") == "enter":
            site, lane_name = event.attrib["id"].rsplit("-", 1)
            lane, time, speed = int(lane_name), float(event.attrib["time"]), float(event.attrib["speed"])
            identifier = event.attrib["vehID"]
            if identifier not in admitted:
                raise ValueError(f"Unknown crossing vehicle at {site}: {identifier}")
            if identifier in heavy_lanes and lane != heavy_lanes[identifier]:
                raise ValueError(f"Heavy vehicle changed lanes before {site}: {identifier}")
            if 0 <= time < duration:
                key = (site, identifier)
                first = crossings.get(key)
                if first is None or time < first[0]:
                    crossings[key] = (time, lane, speed)
        event.clear()
    speeds = {}
    for (site, _), (time, lane, speed) in crossings.items():
        minute = int(time // 60)
        minutes[minute][site][lane]["count"] += 1
        key = (minute, site, lane)
        speeds[key] = speeds.get(key, 0) + speed
    for (minute, site, lane), speed in speeds.items():
        row = minutes[minute][site][lane]
        row["speed_kmh"] = 3.6 * speed / row["count"]
    return minutes


def simulate(data, directory, variant, requested, seed, dump_path):
    import traci
    import traci.constants as tc

    step, duration = data["step_s"], data["duration_s"]
    close, reopen = (tick(data[key], step) for key in ("close_s", "reopen_s"))
    g = data["geometry"]
    edge_start = {edge: g[start] for edge, start, _ in EDGES}
    command = ["sumo", "-n", str(directory / "road.net.xml"), "-r", str(directory / "demand.rou.xml"),
               "-a", str(directory / "detectors.add.xml"), "--step-length", str(step), "--route-steps", "0",
               "--time-to-teleport", "-1", "--collision.action", "warn", "--no-step-log", "true",
               "--precision", "12", "--seed", str(seed), "--end", str(duration)]
    with redirect_stdout(sys.stderr):
        traci.start(command, stdout=sys.stderr, verbose=False)
    admitted, completed = set(), set()
    heavy_lanes = {row["id"]: row["lane"] for row in data["requests"] if row["type"] == "heavy_vehicle"}
    teleport_count = collision_count = 0
    allowed_readback_ok = None
    dump = gzip.open(dump_path, "wt", compresslevel=3) if dump_path else None
    try:
        check_import(traci, data)
        left = f"controlled_{sumo_lane(0)}"
        original = traci.lane.getAllowed(left)
        variables = [tc.VAR_ROAD_ID, tc.VAR_LANE_INDEX, tc.VAR_LANEPOSITION, tc.VAR_SPEED]
        for index in range(tick(duration, step)):
            if variant == "closed" and index in (close, reopen):
                expected = ("authority",) if index == close else original
                traci.lane.setAllowed(left, list(expected))
                allowed_readback_ok = (allowed_readback_ok is not False) and tuple(traci.lane.getAllowed(left)) == tuple(expected)
                if tuple(traci.lane.getAllowed(left)) != tuple(expected):
                    raise ValueError(f"Controlled lane permission change did not take effect at tick {index}")
            traci.simulationStep()
            departed = set(traci.simulation.getDepartedIDList())
            arrived = set(traci.simulation.getArrivedIDList())
            if departed & admitted or arrived & completed:
                raise ValueError("SUMO reported a request lifecycle transition twice")
            for identifier in sorted(departed & heavy_lanes.keys()):
                if traci.vehicle.getLaneIndex(identifier) != sumo_lane(heavy_lanes[identifier]):
                    raise ValueError(f"Heavy vehicle was admitted in the wrong lane: {identifier}")
                traci.vehicle.setLaneChangeMode(identifier, HEAVY_LANE_CHANGE_MODE)
            for identifier in departed:
                traci.vehicle.subscribe(identifier, variables)
            admitted.update(departed)
            completed.update(arrived)
            teleport_count += traci.simulation.getStartingTeleportNumber()
            collision_count += len(traci.simulation.getCollisions())
            if dump:
                rows = []
                for identifier, values in traci.vehicle.getAllSubscriptionResults().items():
                    road = values.get(tc.VAR_ROAD_ID)
                    if road not in SECTION:
                        continue
                    rows.append([identifier, SECTION[road], LANES - 1 - values[tc.VAR_LANE_INDEX],
                                 round(edge_start[road] + values[tc.VAR_LANEPOSITION], 3), round(values[tc.VAR_SPEED], 3)])
                dump.write(json.dumps({"tick": index + 1, "agents": rows, "spawned": sorted(departed), "exited": sorted(arrived)},
                                      separators=(",", ":")) + "\n")
        active = set(traci.vehicle.getIDList())
        pending = set(traci.simulation.getPendingVehicles())
        if not admitted <= requested or active & completed or admitted != active | completed:
            raise ValueError("SUMO admitted-vehicle accounting mismatch")
        if pending != requested - admitted:
            raise ValueError(f"SUMO pending accounting mismatch: untracked {len((requested - admitted) - pending)}, "
                             f"unexpected {len(pending - (requested - admitted))}")
    finally:
        traci.close()
        if dump:
            dump.close()

    return {"backend": "sumo", "variant": variant, "demand_sha256": data["demand_sha256"], "seed": seed,
            "closure_permission_readback_ok": allowed_readback_ok,
            "minutes": read_minutes(directory / "loops.out.xml", duration, admitted, heavy_lanes),
            "accounting": {"requested": len(requested), "admitted": len(admitted), "completed": len(completed),
                           "active": len(active), "pending": len(pending), "collisions": collision_count,
                           "teleports": teleport_count}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("demand", type=Path)
    parser.add_argument("directory", type=Path)
    parser.add_argument("variant", choices=("open", "closed"))
    parser.add_argument("--vtype-overrides", type=Path)
    parser.add_argument("--dump", type=Path)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()
    raw_demand = args.demand.read_bytes()
    data = json.loads(raw_demand)
    requested = validate(data)
    overrides = json.loads(args.vtype_overrides.read_text()) if args.vtype_overrides else {}
    args.directory.mkdir(parents=True, exist_ok=True)
    sys.path.insert(0, str(Path(os.environ["SUMO_HOME"]) / "tools"))
    target = args.directory.resolve()
    build(data, target, overrides)
    result = simulate(data, target, args.variant, requested, args.seed, args.dump)
    result["demand_file_sha256"] = sha256(raw_demand).hexdigest()
    net = (target / "road.net.xml").read_text()
    net = "\n".join(line for line in net.splitlines() if not line.lstrip().startswith("<!--"))  # drop the generated-on comment
    result["road_net_sha256"] = sha256(net.encode()).hexdigest()
    result["vtype_overrides"] = overrides
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
