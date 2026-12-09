"""Run SUMO's Krauss model on an exported, fixed-lane Ankeng capacity scene."""

import argparse
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from itertools import pairwise
import json
from math import dist, fsum, inf, isfinite, nextafter
import os
from pathlib import Path
import shutil
import subprocess
import sys
from xml.etree import ElementTree as ET


OUTCOMES = ("merge-section", "downstream")
POST_DROP = "post-drop-handoff"
POST_DROP_STATION_M = 30
PRE_LINKED = "pre-linked-handoff"
PRE_FINAL = "pre-final-handoff"
PRE_LINKED_LANES = ("ankeng-before-0", "ankeng-before-1", "ankeng-before-2",
                    "ankeng-ramp-connector-0", "ankeng-ramp-connector-1")
PRE_FINAL_LANES = ("ankeng-before-0", "ankeng-before-1", "ankeng-before-2", "ankeng-before-3")
STEP_NS = 100_000_000
MINUTE_TICKS = 600
# Match corridorVehicleFootprint for the three classes used in Ankeng VD demand. Python cannot import the JS library, so
# these copy the length_m and width_m of the mapped library variants (library/data/variants/): car.sedan,
# heavy_vehicle.rigid_truck and articulated_vehicle.semi_trailer (library batch 3; the corridor used 4.5 x 1.85 and
# 10 x 2.5 before). research/ankeng-sumo-live.mjs checks the written vTypes against corridorVehicleFootprint.
VEHICLE_TYPES = {
    "car": ("passenger", 4.63, 1.78),
    "heavy_vehicle": ("truck", 11.105, 2.5),
    "articulated_vehicle": ("trailer", 16.5, 2.55),
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def number(value):
    return f"{value:.9f}".rstrip("0").rstrip(".")


def sumo_depart_pos(position, lengths):
    """The largest float <= position whose SUMO round trip (p - L) + L >= p holds for every vType length L.

    Python twin of research/amit-sumo.mjs sumoDepartPos (Ruling T12-b): SUMO 1.28.0 recomputes a vehicle's front as its
    back plus its length (MSVehicle.cpp:5246), and the insertion check keeps a leader only if that front is >= the new
    vehicle's position (MSLane.cpp:1500), so an ulp lost there hides a co-located vehicle and both are inserted.
    """
    require(isfinite(position) and position > 0 and lengths and all(isfinite(length) and length > 0 for length in lengths),
            "Invalid SUMO departPos or vehicle lengths")
    p = position
    for _ in range(64):
        if all((p - length) + length >= p for length in lengths):
            return p
        p = nextafter(p, -inf)
    raise ValueError(f"No exact SUMO departPos below {position}")


def depart_pos_text(position, length):
    """departPos as written: number(position), unless SUMO would parse it to an ulp-losing position (then repr of the exact one)."""
    text = number(position)
    written = float(text)
    exact = sumo_depart_pos(written, [length])
    return text if exact == written else repr(exact)


def read_json(path):
    return json.loads(path.read_bytes())


def write_xml(directory, name, root):
    ET.indent(root, space="  ")
    ET.ElementTree(root).write(directory / name, encoding="utf-8", xml_declaration=True)


def executable(name, override):
    home = os.getenv("SUMO_HOME")
    suffix = ".exe" if os.name == "nt" else ""
    if override:
        candidate = Path(override)
        found = str(candidate.resolve()) if candidate.is_file() else shutil.which(override)
    else:
        candidate = Path(home) / "bin" / (name + suffix) if home else None
        found = str(candidate.resolve()) if candidate and candidate.is_file() else shutil.which(name)
    require(found, f"Cannot find {name}; set SUMO_HOME or pass --{name} PATH")
    return found


def lane_points(lane):
    return [tuple(point[:2]) for point in lane["centerline_m"]]


def plain_network(directory, lanes, edge_speed, demand_types, *, tunnel_lanes=(), tunnel_speed_cap=None):
    """Convert each fixed Junction lane to a single-lane SUMO edge."""
    nodes = ET.Element("nodes")
    edges = ET.Element("edges")
    connections = ET.Element("connections")
    points = {name: lane_points(lane) for name, lane in lanes.items()}
    next_lane = {}
    for name, lane in lanes.items():
        successors = lane["successors"]
        require(len(successors) <= 1, f"Ambiguous fixed route after {name}")
        if successors:
            successor = successors[0]
            require(dist(points[name][-1], points[successor][0]) < 0.05, f"Disconnected lanes {name} and {successor}")
            next_lane[name] = successor

    entries = Counter(next_lane.values())
    for name, (first, *interior, last) in points.items():
        kind = "zipper" if entries[name] > 1 else "priority"
        ET.SubElement(nodes, "node", id=f"start-{name}", x=number(first[0]), y=number(first[1]), type=kind)
        successor = next_lane.get(name)
        target = f"start-{successor}" if successor else f"end-{name}"
        if successor is None:
            ET.SubElement(nodes, "node", id=target, x=number(last[0]), y=number(last[1]), type="dead_end")
        shape = " ".join(f"{number(x)},{number(y)}" for x, y in (first, *interior, last))
        legal_types = sorted(demand_types.intersection(lanes[name].get("allowed_types", demand_types)))
        access = {"allow": " ".join(VEHICLE_TYPES[kind][0] for kind in legal_types)} if legal_types else {"disallow": "all"}
        speed = edge_speed
        if tunnel_speed_cap is not None and name in tunnel_lanes:
            speed = min(speed, lanes[name].get("speed_limit_mps") or speed, tunnel_speed_cap)
        ET.SubElement(edges, "edge", {
            "id": name, "from": f"start-{name}", "to": target, "numLanes": "1",
            "spreadType": "center", "speed": number(speed), "shape": shape,
            "width": number(lanes[name]["width_m"]), **access,
        })
        if successor:
            ET.SubElement(connections, "connection", {
                "from": name, "to": successor, "fromLane": "0", "toLane": "0",
            })
    write_xml(directory, "network.nod.xml", nodes)
    write_xml(directory, "network.edg.xml", edges)
    write_xml(directory, "network.con.xml", connections)
    return next_lane


def compiled_lanes(directory, netconvert, lane_ids):
    """Read the built geometry because netconvert can cut back junction ends."""
    for tools in (
        Path(netconvert).resolve().parent.parent / "tools",
        Path(os.environ["SUMO_HOME"]) / "tools" if "SUMO_HOME" in os.environ else None,
    ):
        if tools and (tools / "sumolib").is_dir():
            sys.path.insert(0, str(tools))
    path = directory / "network.net.xml"
    try:
        import sumolib
    except ImportError:
        normal_edges = {
            edge.attrib["id"]: edge.find("lane") for edge in ET.parse(path).getroot().findall("edge")
            if edge.attrib["id"] in lane_ids
        }
        return {
            name: (lane.attrib["id"], float(lane.attrib["length"]),
                   [tuple(map(float, point.split(",")[:2])) for point in lane.attrib["shape"].split()])
            for name, lane in normal_edges.items()
        }
    net = sumolib.net.readNet(str(path))
    return {
        name: (lane.getID(), lane.getLength(), lane.getShape())
        for name in lane_ids for lane in net.getEdge(name).getLanes()
    }


def line_crossing(points, detector_line):
    """Intersect the finite detector line with its original lane centerline."""
    (x0, y0), (x1, y1) = [point[:2] for point in detector_line]
    lx, ly = x1 - x0, y1 - y0
    hits = []
    for (ax, ay), (bx, by) in pairwise(points):
        dx, dy = bx - ax, by - ay
        determinant = dx * ly - dy * lx
        if abs(determinant) < 1e-10:
            continue
        rx, ry = x0 - ax, y0 - ay
        along = (rx * ly - ry * lx) / determinant
        across = (rx * dy - ry * dx) / determinant
        if -1e-8 <= along <= 1 + 1e-8 and -1e-8 <= across <= 1 + 1e-8:
            hit = (ax + along * dx, ay + along * dy)
            if not hits or dist(hit, hits[-1]) > 1e-6:
                hits.append(hit)
    require(len(hits) == 1, "Expected one intersection of the detector and its lane")
    return hits[0]


def project(point, shape):
    px, py = point
    offset, nearest, walked = float("inf"), 0.0, 0.0
    for (ax, ay), (bx, by) in pairwise(shape):
        span = dist((ax, ay), (bx, by))
        if not span:
            continue
        dx, dy = bx - ax, by - ay
        fraction = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / span**2))
        candidate = dist(point, (ax + fraction * dx, ay + fraction * dy))
        if candidate < offset:
            offset, nearest = candidate, walked + fraction * span
        walked += span
    require(walked > 0, "Expected a positive SUMO lane shape length")
    return nearest / walked, offset


def point_at_station(points, station):
    for first, last in pairwise(points):
        span = dist(first, last)
        if span > 0 and station <= span:
            return tuple(a + (b - a) * station / span for a, b in zip(first, last, strict=True))
        station -= span
    raise ValueError("Handoff station is beyond its source lane")


def make_detectors(directory, bindings, lanes, compiled, handoff=None, handoff_station=POST_DROP_STATION_M):
    detector_map = {}
    extra = ET.Element("additional")
    for binding in bindings:
        station = binding["id"]
        if station not in OUTCOMES:
            continue
        for lane in binding["lanes"]:
            source_id = lane["lane_id"]
            line_point = line_crossing(lane_points(lanes[source_id]), lane["line_m"])
            sumo_lane, length, shape = compiled[source_id]
            fraction, offset = project(line_point, shape)
            require(0 < fraction < 1 and offset < 0.5, f"Cannot register {station} lane {source_id} on SUMO geometry")
            position = fraction * length
            detector_id = f"{station}-{lane['id']}"
            require(detector_id not in detector_map, f"Duplicate detector {detector_id}")
            detector_map[detector_id] = {
                "detector_id": station, "field_lane_id": lane["id"], "source_lane_id": source_id,
                "sumo_lane_id": sumo_lane, "position_m": position, "projection_offset_m": offset,
            }
            ET.SubElement(extra, "instantInductionLoop", id=detector_id, lane=sumo_lane, pos=number(position),
                          file="crossings.xml")
    require(Counter(item["detector_id"] for item in detector_map.values()) ==
            {"merge-section": 4, "downstream": 3}, "Expected all seven Ankeng outcome lane lines")
    if handoff:
        handoff_lanes = {POST_DROP: tuple(f"ankeng-after-drop-{index}" for index in range(3)),
                         PRE_LINKED: PRE_LINKED_LANES, PRE_FINAL: PRE_FINAL_LANES}[handoff]
        for index, source in enumerate(handoff_lanes):
            point = point_at_station(lanes[source]["centerline_m"], handoff_station)
            sumo_lane, length, shape = compiled[source]
            fraction, offset = project(point[:2], shape)
            require(0 < fraction < 1 and offset < 0.5, f"Cannot register {handoff} on {source}")
            detector_id = f"{handoff}-{index}"
            position = fraction * length
            detector_map[detector_id] = {"detector_id": handoff, "field_lane_id": str(index),
                "source_lane_id": source, "sumo_lane_id": sumo_lane, "position_m": position,
                "projection_offset_m": offset, "source_station_m": handoff_station, "source_point_m": point}
            ET.SubElement(extra, "instantInductionLoop", id=detector_id, lane=sumo_lane, pos=number(position),
                          file="crossings.xml")
    write_xml(directory, "detectors.add.xml", extra)
    return detector_map


# Car-following attributes a caller may override per vehicle class (research/v09 SUMO calibration). Geometry and speed attributes
# (length, width, maxSpeed, speedFactor, speedDev) stay under this script's control.
OVERRIDABLE_VTYPE_ATTRIBUTES = ("tau", "accel", "decel", "minGap", "sigma", "startupDelay", "jmStoplineGap")


def checked_vtype_overrides(overrides):
    """Validate { "all"?: {...}, <class>?: {...} } and return it ({} when None); attribute values are written as given text."""
    if overrides is None:
        return {}
    require(isinstance(overrides, dict) and set(overrides) <= {"all", *VEHICLE_TYPES}, "vType overrides must be keyed by all or an Ankeng class")
    for group in overrides.values():
        require(isinstance(group, dict) and set(group) <= set(OVERRIDABLE_VTYPE_ATTRIBUTES),
                f"vType overrides may set only {', '.join(OVERRIDABLE_VTYPE_ATTRIBUTES)}")
        require(all(isinstance(value, str) and value for value in group.values()), "vType override values must be non-empty text")
    return overrides


def write_demand(directory, arrivals, next_lane, duration_ticks, *, adaptive_entry_speed=False, demand_sources=("mainline-inlet", "ramp-ws", "ramp-es"),
                 vtype_overrides=None):
    overrides = checked_vtype_overrides(vtype_overrides)
    root = ET.Element("routes")
    presets = sorted({(row["desired_mps"], row["type"]) for row in arrivals})
    mixed = any(kind != "car" for _, kind in presets)
    desired_types = {preset: f"krauss-{index}" for index, preset in enumerate(presets)}
    for (speed, kind), type_id in desired_types.items():
        require(kind in VEHICLE_TYPES, f"Unsupported Ankeng vehicle type {kind}")
        require(speed > 0, "Krauss cruise ceilings must be positive")
        vehicle_class, length, width = VEHICLE_TYPES[kind]
        attributes = {"width": number(width)} if mixed else {}
        ET.SubElement(root, "vType", id=type_id, vClass=vehicle_class, carFollowModel="Krauss",
                      length=number(length), maxSpeed=number(speed), speedFactor="1", speedDev="0", **attributes,
                      **{**overrides.get("all", {}), **overrides.get(kind, {})})
    by_route = {}
    for row in arrivals:
        start, end = row["start_lane_id"], row["end_lane_id"]
        if (start, end) in by_route:
            continue
        edges = [start]
        while edges[-1] != end:
            successor = next_lane.get(edges[-1])
            require(successor is not None and successor not in edges, f"Unreachable fixed route {start} -> {end}")
            edges.append(successor)
        route_id = f"fixed-route-{len(by_route)}"
        by_route[start, end] = route_id
        ET.SubElement(root, "route", id=route_id, edges=" ".join(edges))

    origins = {}
    for index, row in enumerate(sorted(arrivals, key=lambda request: (request["tick"], request["id"]))):
        tick = row["tick"]
        entry = row.get("entry_speed_mps", 0)
        desired = row["desired_mps"]
        kind = row["type"]
        require(isinstance(tick, int) and 0 < tick < duration_ticks
                and 0 <= entry <= desired, f"Unsupported arrival {row['id']}")
        source = row["vd_origin"]["detector_id"]
        require(source in demand_sources, f"Unknown demand source {source}")
        vehicle_id = f"v{index}"
        origins[vehicle_id] = (source, row["start_lane_id"])
        ET.SubElement(root, "vehicle", id=vehicle_id, type=desired_types[desired, kind],
                      route=by_route[row["start_lane_id"], row["end_lane_id"]],
                      depart=f"{tick // 10}.{tick % 10}", departLane="0", arrivalLane="0",
                      departPos=depart_pos_text(row.get("entry_front_s_m", VEHICLE_TYPES[kind][1]), VEHICLE_TYPES[kind][1]),
                      departSpeed="max" if adaptive_entry_speed else number(entry))
    write_xml(directory, "demand.rou.xml", root)
    return origins


def outcome_series(directory, detectors, duration_s, window, warmup, stations=OUTCOMES, *, passages=None):
    samples = defaultdict(list)
    for _, event in ET.iterparse(directory / "crossings.xml", events=("end",)):
        if event.get("state") == "enter":
            elapsed = float(event.attrib["time"])
            if 0 <= elapsed < duration_s:
                location = detectors[event.attrib["id"]]
                station = location["detector_id"]
                samples[int(elapsed // 60), station].append(float(event.attrib["speed"]) * 3.6)
                if passages is not None and station in stations:
                    vehicle = event.attrib["vehID"]
                    require(vehicle not in passages[station], f"Unexpected repeat passage of {vehicle} at {station}")
                    passages[station].add(vehicle)
        event.clear()

    start = datetime.fromisoformat(window["first_label_utc"].replace("Z", "+00:00")).astimezone(timezone.utc)
    series = []
    for minute in range(warmup, window["minutes"]):
        label = (start + timedelta(minutes=minute)).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        for station in stations:
            speeds = samples[minute, station]
            series.append({
                "minute_index": window["start_minute_index"] + minute, "label_utc": label, "detector_id": station,
                "simulated": {"volume": len(speeds), "speed_kph": fsum(speeds) / len(speeds) if speeds else None},
            })
    return series


def account_vehicles(directory, origins):
    trips = {row.attrib["id"]: row.attrib for row in ET.parse(directory / "tripinfo.xml").getroot().findall("tripinfo")}
    require(set(trips) <= set(origins), "SUMO reported a trip without a matched demand request")
    statistics = ET.parse(directory / "statistics.xml").getroot()
    teleports = int(statistics.find("teleports").attrib["total"])
    safety = statistics.find("safety").attrib
    collisions = len(ET.parse(directory / "collisions.xml").getroot().findall("collision"))
    results = {
        "requests": len(origins), "inserted": 0, "completed": 0, "queued_at_end": 0, "on_road_at_end": 0,
        "teleports": teleports, "collisions": collisions, "emergency_stops": int(safety["emergencyStops"]),
        "emergency_braking": int(safety["emergencyBraking"]), "by_source": {}, "by_entry_lane": {},
    }
    states = ("requests", "inserted", "completed", "queued_at_end", "on_road_at_end")
    for vehicle, (source, entry_lane) in origins.items():
        counts = results["by_source"].setdefault(source, dict.fromkeys(states, 0))
        lane_counts = results["by_entry_lane"].setdefault(entry_lane, dict.fromkeys(states, 0))
        row = trips.get(vehicle, {})
        inserted = float(row.get("depart", "-1")) >= 0
        completed = inserted and float(row.get("arrival", "-1")) >= 0
        status = "completed" if completed else "on_road_at_end" if inserted else "queued_at_end"
        for group in (results, counts, lane_counts):
            group["inserted"] += inserted
            group[status] += 1
        counts["requests"] += 1
        lane_counts["requests"] += 1
    totals = statistics.find("vehicles").attrib
    for total, observed in (("loaded", "requests"), ("inserted", "inserted"),
                            ("running", "on_road_at_end"), ("waiting", "queued_at_end")):
        require(int(totals[total]) == results[observed], f"SUMO tripinfo and statistics disagree on {total}")
    require(int(safety["collisions"]) == collisions, "SUMO event output and statistics disagree on collisions")
    return results


def run(args):
    manifest_path = args.scene.resolve()
    if manifest_path.is_dir():
        manifest_path /= "manifest.json"
    manifest = read_json(manifest_path)
    root = manifest_path.parent
    map_bytes = (root / manifest["map"]).read_bytes()
    network = json.loads(map_bytes)
    demand_path = root / manifest["closed_loop"]["demand"]
    demand_bytes = demand_path.read_bytes()
    arrivals = json.loads(demand_bytes)
    window = manifest["generation"]["window"]
    duration = manifest["duration_ticks"]
    require(manifest["site_id"] == "ankeng-n3-southbound" and manifest["step_ns"] == STEP_NS and
            duration == window["minutes"] * MINUTE_TICKS, "Expected an exported Ankeng 0.1-second capacity scene")
    require(0 <= args.warmup_minutes < window["minutes"], "Warmup must leave at least one evaluated minute")
    require(arrivals and not network["movements"], "Expected measured demand and a fixed successor-lane map")
    sumo = executable("sumo", args.sumo)
    netconvert = executable("netconvert", args.netconvert)
    directory = args.output.resolve()
    directory.mkdir()
    lanes = {lane["id"]: lane for lane in network["lanes"]}
    edge_speed = max(25, max(row["desired_mps"] for row in arrivals))
    demand_types = {row["type"] for row in arrivals}
    require(demand_types <= VEHICLE_TYPES.keys(), f"Unsupported Ankeng vehicle types: {sorted(demand_types - VEHICLE_TYPES.keys())}")
    mixed = demand_types != {"car"}
    tunnel_cap = args.tunnel_speed_cap_mps
    require(tunnel_cap is None or isfinite(tunnel_cap) and tunnel_cap > 0, "Expected a positive tunnel speed cap in m/s")
    bindings = manifest["generation"]["detector_bindings"]
    tunnel_lanes = {row["lane_id"] for station in bindings if station["id"] == "downstream" for row in station["lanes"]}
    require(tunnel_cap is None or bool(tunnel_lanes) and tunnel_lanes <= lanes.keys(), "Expected downstream tunnel lane bindings")
    next_lane = plain_network(directory, lanes, edge_speed, demand_types, tunnel_lanes=tunnel_lanes, tunnel_speed_cap=tunnel_cap)
    subprocess.run([netconvert, "--node-files", "network.nod.xml", "--edge-files", "network.edg.xml",
                    "--connection-files", "network.con.xml", "--output-file", "network.net.xml",
                    "--no-turnarounds", "--offset.disable-normalization", "--precision", "6"],
                   cwd=directory, check=True, stdout=sys.stderr)
    handoff = POST_DROP if args.post_drop_handoff else PRE_LINKED if args.pre_linked_handoff else PRE_FINAL if args.pre_final_handoff else None
    handoff_station = args.pre_linked_station_m if args.pre_linked_station_m is not None else POST_DROP_STATION_M
    require(args.pre_linked_station_m is None or handoff in (PRE_LINKED, PRE_FINAL) and isfinite(handoff_station) and handoff_station > 0,
            "A custom positive handoff station requires --pre-linked-handoff or --pre-final-handoff")
    detectors = make_detectors(directory, bindings, lanes,
                               compiled_lanes(directory, netconvert, lanes), handoff, handoff_station)
    cut = manifest["generation"].get("experiment") == "ankeng-merge-section-boundary-v1"
    sources = ("merge-section",) if cut else ("mainline-inlet", "ramp-ws", "ramp-es")
    vtype_overrides = read_json(args.vtype_overrides) if args.vtype_overrides else None
    vehicles = write_demand(directory, arrivals, next_lane, duration, adaptive_entry_speed=args.adaptive_entry_speed,
                            demand_sources=sources, vtype_overrides=vtype_overrides)
    duration_s = window["minutes"] * 60
    sumo_options = [
        "--net-file", "network.net.xml", "--route-files", "demand.rou.xml", "--additional-files", "detectors.add.xml",
        "--step-length", "0.1", "--end", str(duration_s), "--seed", str(args.seed), "--route-steps", "0",
        "--tripinfo-output", "tripinfo.xml", "--tripinfo-output.write-unfinished",
        "--statistic-output", "statistics.xml", "--collision-output", "collisions.xml",
        "--time-to-teleport", "-1", "--collision.action", "warn", "--no-step-log", "--precision", "6",
    ]
    subprocess.run([sumo, *sumo_options], cwd=directory, check=True, stdout=sys.stderr)
    version = subprocess.check_output([sumo, "--version"], text=True, cwd=directory).splitlines()[0]
    passages = defaultdict(set)
    series = outcome_series(directory, detectors, duration_s, window, args.warmup_minutes, passages=passages)
    accounting = account_vehicles(directory, vehicles)
    passages_by_lane = {station: Counter(vehicles[vehicle][1] for vehicle in passages[station]) for station in OUTCOMES}
    for lane, counts in accounting["by_entry_lane"].items():
        observed = {station: passages_by_lane[station][lane] for station in OUTCOMES}
        counts["passages_including_warmup"] = observed
        require(observed["downstream"] <= observed["merge-section"] <= counts["inserted"],
                f"Unexpected order of station passages from {lane}")
    report = {
        "study": "ankeng-sumo-fixed-lane-krauss-v1", "sumo_version": version, "scenario_id": manifest["scenario_id"],
        "recording_id": manifest["source"]["recording_id"], "step_ns": manifest["step_ns"],
        "window": window, "warmup_minutes": args.warmup_minutes, "seed": args.seed,
        "source_map_sha256": sha256(map_bytes).hexdigest(), "source_demand_sha256": sha256(demand_bytes).hexdigest(),
        "sumo_options": sumo_options,
        "network_sha256": sha256((directory / "network.net.xml").read_bytes()).hexdigest(),
        "tunnel_speed_cap_mps": tunnel_cap,
        **({"vtype_overrides": vtype_overrides} if vtype_overrides else {}),
        "model": {
            "car_following": "Krauss per-class defaults with fixed seed" if mixed else "Krauss passenger defaults with fixed seed",
            **({"vehicle_types": {kind: {"sumo_class": VEHICLE_TYPES[kind][0], "length_m": VEHICLE_TYPES[kind][1],
                                         "width_m": VEHICLE_TYPES[kind][2]} for kind in sorted(demand_types)}}
               if mixed else {"length_m": VEHICLE_TYPES["car"][1]}),
            "lane_changes": False, "merges": "SUMO zipper at converging successor seams",
            "geometry": "Scene XY centerlines represented as separate single-lane edges; elevation omitted",
            "entry_speed": ("SUMO max safe departure speed" if args.adaptive_entry_speed else
                            "Requested numerical departSpeed, subject to SUMO safe insertion"),
            "desired_speed": "Per-vehicle maxSpeed from Junction desired_mps with speed factor 1",
            "measurement": "Instant induction loop enter events, time-mean speed and half-open 60-second bins",
            "finish": "Stop at scene end; insertion-queued and unfinished vehicles retained in accounting",
            "collision_reporting": "SUMO default collision checks with warnings; junction collision checks disabled",
        },
        "detectors": list(detectors.values()), "accounting": accounting, "series": series,
    }
    if handoff:
        report["handoff_series"] = outcome_series(directory, detectors, duration_s, window, 0, (handoff,))
        report["crossings_sha256"] = sha256((directory / "crossings.xml").read_bytes()).hexdigest()
    if handoff in (PRE_LINKED, PRE_FINAL):
        report["pre_linked_station_m"] = handoff_station
    path = directory / "report.json"
    path.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scene", type=Path, help="Exported Ankeng scene directory or manifest.json")
    parser.add_argument("output", type=Path, help="New directory for SUMO artifacts and report.json")
    parser.add_argument("--sumo", help="Path to the SUMO executable")
    parser.add_argument("--netconvert", help="Path to the SUMO netconvert executable")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--warmup-minutes", type=int, default=4)
    partitions = parser.add_mutually_exclusive_group()
    partitions.add_argument("--post-drop-handoff", action="store_true",
                            help="Record three transfer detectors 30 m downstream of the lane drop")
    partitions.add_argument("--pre-linked-handoff", action="store_true",
                            help="Record five transfer detectors upstream of the two linked merges")
    partitions.add_argument("--pre-final-handoff", action="store_true",
                            help="Record four transfer detectors before the final lane drop")
    parser.add_argument("--pre-linked-station-m", type=float,
                        help="Position along each upstream handoff lane; default 30 m")
    parser.add_argument("--adaptive-entry-speed", action="store_true",
                        help="Test SUMO's safe adaptive departure speed at the same requested times and positions")
    parser.add_argument("--vtype-overrides", type=Path,
                        help="JSON file { all?, car?, heavy_vehicle?, articulated_vehicle? } of Krauss attributes to write on the vTypes")
    parser.add_argument("--tunnel-speed-cap-mps", type=float,
                        help="Cap only the three downstream measurement lanes, in m/s")
    args = parser.parse_args()
    try:
        run(args)
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")


if __name__ == "__main__":
    main()
