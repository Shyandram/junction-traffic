"""Run a native SUMO crossing on an exported A05 live-test geometry."""

import argparse
import json
from hashlib import sha256
from math import ceil, cos, hypot, radians, sin
from pathlib import Path
from random import Random
import os
from statistics import mean
import subprocess
from xml.etree import ElementTree as ET


STEP = 0.1


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_json(path):
    return json.loads(path.read_bytes())


def xml_shape(points):
    return " ".join(f"{point[0]:.8f},{point[1]:.8f}" for point in points)


def parse_shape(value):
    return [tuple(map(float, point.split(",")[:2])) for point in value.split()]


def write(directory, name, root):
    ET.indent(root)
    ET.ElementTree(root).write(directory / name, encoding="utf-8", xml_declaration=True)


def run(directory, program, arguments, log):
    executable = Path(os.environ["SUMO_HOME"]) / "bin" / program if "SUMO_HOME" in os.environ else program
    with (directory / log).open("w", encoding="utf-8") as output:
        subprocess.run([executable, *arguments], cwd=directory, check=True, stdout=output, stderr=output)


def split_crossing(source, directory, crosswalk):
    nodes, edges, connections, routes = [ET.parse(source / file).getroot()
                                         for file in ("nodes.xml", "edges.xml", "connections.xml", "trips.rou.xml")]
    a, b = (point[:2] for point in crosswalk["path_m"])
    dx, dy = (b[i] - a[i] for i in range(2))
    length = hypot(dx, dy)

    def side(point):
        return dx * (point[1] - a[1]) - dy * (point[0] - a[0])

    ET.SubElement(nodes, "node", id="zebra", x=str((a[0] + b[0]) / 2), y=str((a[1] + b[1]) / 2), type="priority",
                  shape=xml_shape(crosswalk["polygon_m"]), keepClear="false")
    for label, (x, y), direction in (("A", a, -1), ("B", b, 1)):
        tip = (x + direction * dx / length * 4, y + direction * dy / length * 4)
        endpoint = "end" + label
        ET.SubElement(nodes, "node", id=endpoint, x=str(tip[0]), y=str(tip[1]), type="dead_end")
        for edge, first, last, points in (("foot" + label, endpoint, "zebra", (tip, (x, y))),
                                          ("exit" + label, "zebra", endpoint, ((x, y), tip))):
            ET.SubElement(edges, "edge", id=edge, **{"from": first, "to": last}, spreadType="center",
                          speed="5", allow="pedestrian", width="2", shape=xml_shape(points))
    widths = {edge.get("id"): float(edge.find("lane").get("width")) for edge in edges if edge.find("lane") is not None}
    crossed = []
    replacements = {}
    crossing_shapes = {}
    vehicle_connections = {}
    for edge in list(edges):
        edge_id = edge.get("id")
        if not edge_id.startswith("cross"):
            continue
        points = parse_shape(edge.get("shape"))
        hits = [(i, p, q) for i, (p, q) in enumerate(zip(points, points[1:]), 1) if side(p) * side(q) < 0]
        require(len(hits) == 1, f"Expected one crossing-axis intersection on {edge_id}")
        index, p, q = hits[0]
        t = side(p) / (side(p) - side(q))
        hit = tuple(x + t * (y - x) for x, y in zip(p, q))
        before, after = edge_id + "a", edge_id + "b"
        replacements[edge_id] = (before, after)
        width = min(widths[edge.get(node).removeprefix("seam-")] for node in ("from", "to"))
        # The measured shapes are single-lane centerlines. SUMO's default
        # right spread would move each centerline by half its lane width.
        attrs = {**edge.attrib, "width": str(width), "allow": "passenger motorcycle", "spreadType": "center"}
        crossing_shapes[before] = [*points[:index], hit]
        crossing_shapes[after] = [hit, *points[index:]]
        for id, endpoint in ((before, "to"), (after, "from")):
            segment = ET.SubElement(edges, "edge", **{**attrs, "id": id, endpoint: "zebra",
                                                        "shape": xml_shape(crossing_shapes[id])})
            ET.SubElement(segment, "lane", index="0", shape=xml_shape(crossing_shapes[id]))
        edges.remove(edge)
        vehicle_connections[edge_id] = ET.SubElement(connections, "connection", **{
            "from": before, "to": after, "fromLane": "0", "toLane": "0", "keepClear": "false"})
        # A mid-block crossing references the roads on one side of the junction.
        crossed.append(before if side(p) < 0 else after)

    for connection in connections:
        if connection.get("from") in replacements:
            connection.set("from", replacements[connection.get("from")][1])
        if connection.get("to") in replacements:
            connection.set("to", replacements[connection.get("to")][0])
    for route in routes.findall("route"):
        route.set("edges", " ".join(part for edge in route.get("edges").split() for part in replacements.get(edge, (edge,))))
    ET.SubElement(connections, "crossing", node="zebra", edges=" ".join(crossed), priority="true",
                  width=str(crosswalk["pedestrian_flow"]["width_m"]), shape=xml_shape((a, b)))
    for name, root in zip(("nodes.xml", "edges.xml", "connections.xml", "trips.rou.xml"), (nodes, edges, connections, routes)):
        write(directory, name, root)
    def compile_network(name):
        run(directory, "netconvert", ["-n", "nodes.xml", "-e", "edges.xml", "-x", "connections.xml", "-o", "site.net.xml",
                                      "--offset.disable-normalization", "--no-turnarounds", "--junctions.minimal-shape",
                                      "--precision", "8"], name)
        return ET.parse(directory / "site.net.xml").getroot()

    network = compile_network("netconvert-layout.log")
    # SUMO trims normal lanes at the junction boundary and inserts an internal
    # lane. Retain the measured path where the default spline would replace it.
    measured_paths = {edge_id: crossing_shapes[before] + crossing_shapes[after][1:]
                      for edge_id, (before, after) in replacements.items()}
    for edge_id, (before, after) in replacements.items():
        path = measured_paths[edge_id]
        incoming = compiled_shape(network, before + "_0")
        outgoing = compiled_shape(network, after + "_0")
        stations = polyline_stations(path)
        start_offset, start_gap = project(incoming[-1], path, stations)
        end_offset, end_gap = project(outgoing[0], path, stations)
        require(max(start_gap, end_gap) < 2e-6 and start_offset < end_offset,
                f"SUMO moved the normal crossing lanes for {edge_id}")
        vertices = [point for position, point in zip(stations, path) if start_offset < position < end_offset]
        vehicle_connections[edge_id].set("shape", xml_shape([incoming[-1], *vertices, outgoing[0]]))
    write(directory, "connections.xml", connections)
    network = compile_network("netconvert.log")
    verify_crossing_centerlines(network, replacements, measured_paths)
    crossings = [edge for edge in network.findall("edge") if edge.get("function") == "crossing"]
    require(len(crossings) == 1 and set(crossings[0].get("crossingEdges").split()) == set(crossed),
            "SUMO did not retain the A05 crossing and observed opposing routes")
    links = network.findall("connection")
    crossing_id = crossings[0].get("id")
    incoming = [row.get("from") for row in links if row.get("to") == crossing_id]
    outgoing = [row.get("to") for row in links if row.get("from") == crossing_id]
    require(len(incoming) == 1 and len(outgoing) == 1, "Expected two distinct walking areas")
    start = [row.get("from") for row in links if row.get("to") == incoming[0] and row.get("from").startswith("foot")]
    end = [row.get("to") for row in links if row.get("from") == outgoing[0] and row.get("to").startswith("exit")]
    require(len(start) == len(end) == 1 and start[0][-1] != end[0][-1], "Expected walkable approach and exit")
    edge_lengths = {edge.get("id"): float(edge.find("lane").get("length")) for edge in network.findall("edge")}
    return start[0], end[0], edge_lengths, routes


def compiled_shape(network, lane_id):
    lane = network.find(f"edge/lane[@id='{lane_id}']")
    require(lane is not None, f"SUMO omitted measured crossing lane {lane_id}")
    return parse_shape(lane.get("shape"))


def polyline_stations(points):
    stations = [0.]
    for (x, y), (u, v) in zip(points, points[1:]):
        stations.append(stations[-1] + hypot(u - x, v - y))
    return stations


def project(point, path, stations):
    px, py = point
    closest = (0., float("inf"))
    for i, ((x, y), (u, v)) in enumerate(zip(path, path[1:])):
        dx, dy = u - x, v - y
        squared = dx * dx + dy * dy
        if squared == 0:
            continue
        fraction = min(1., max(0., ((px - x) * dx + (py - y) * dy) / squared))
        distance = hypot(px - x - fraction * dx, py - y - fraction * dy)
        if distance < closest[1]:
            closest = (stations[i] + fraction * (stations[i + 1] - stations[i]), distance)
    return closest


def verify_crossing_centerlines(network, replacements, paths):
    tolerance = 2e-6
    for edge_id, (before, after) in replacements.items():
        link = network.find(f"connection[@from='{before}'][@to='{after}']")
        require(link is not None and link.get("via"), f"SUMO omitted crossing connection {edge_id}")
        segments = [compiled_shape(network, lane) for lane in (before + "_0", link.get("via"), after + "_0")]
        require(all(hypot(a[-1][0] - b[0][0], a[-1][1] - b[0][1]) < tolerance for a, b in zip(segments, segments[1:])),
                f"SUMO disconnected measured crossing path {edge_id}")
        actual = [point for segment in segments for point in segment]
        expected = paths[edge_id]
        actual_stations, expected_stations = polyline_stations(actual), polyline_stations(expected)
        require(abs(actual_stations[-1] - expected_stations[-1]) < tolerance and
                all(project(point, expected, expected_stations)[1] < tolerance for point in actual) and
                all(project(point, actual, actual_stations)[1] < tolerance for point in expected),
                f"SUMO changed measured crossing centerline {edge_id}")


def verify_vehicle_entries(source, output, routes, adaptive):
    def lane_geometry(path):
        tree = ET.parse(path).getroot()
        return {edge.get("id"): (float(edge.find("lane").get("length")), parse_shape(edge.find("lane").get("shape")))
                for edge in tree.findall("edge") if edge.get("id").startswith("in")}

    old = lane_geometry(source / "site.net.xml")
    new = lane_geometry(output / "site.net.xml")
    route_starts = {route.get("id"): route.get("edges").split()[0] for route in routes.findall("route")}
    require(old == new, "A05 pedestrian junction moved a measured entry lane")
    for vehicle in routes.findall("vehicle"):
        lane = route_starts[vehicle.get("route")]
        position = float(vehicle.get("departPos"))
        require(0 <= position <= new[lane][0], f"Recompiled road excludes the measured entry on {lane}")
        if adaptive:
            vehicle.set("departSpeed", "max")
    write(output, "trips.rou.xml", routes)


def write_walkers(directory, pedestrians, start, end, lengths, factor):
    routes = ET.Element("routes")
    ET.SubElement(routes, "vType", id="walker", vClass="pedestrian", length="0.5", width="0.5", speedFactor="1", speedDev="0")
    for request in pedestrians:
        direction = request["direction"] if start.endswith("A") else -request["direction"]
        forward = direction == 1
        first, last = (start, end) if forward else (end, start)
        before, after = (lengths[start] - 0.01, 0.01) if forward else (0.01, lengths[start] - 0.01)
        person = ET.SubElement(routes, "person", id=request["id"], type="walker",
                               depart=f"{(request['tick'] - 1) * STEP:.1f}", departPos=str(before))
        ET.SubElement(person, "walk", edges=f"{first} {last}", arrivalPos=str(after), speed=str(request["speed_mps"] * factor))
    write(directory, "persons.rou.xml", routes)


def observations(path, crosswalk, last_tick, lengths, on_occupancy=None):
    a, b = crosswalk["path_m"]
    dx, dy = b[0] - a[0], b[1] - a[1]
    distance = hypot(dx, dy)
    ux, uy = dx / distance, dy / distance
    half_width = abs((crosswalk["polygon_m"][0][0] - a[0]) * uy - (crosswalk["polygon_m"][0][1] - a[1]) * ux)

    def inside(x, y):
        x, y = x - a[0], y - a[1]
        return 0 <= x * ux + y * uy <= distance and abs(x * uy - y * ux) <= half_width

    entries = {}
    shared = 0
    frames = 0
    seen_people = set()
    parser = ET.iterparse(path, events=("start", "end"))
    _, root = next(parser)
    for event, element in parser:
        if event != "end" or element.tag != "timestep":
            continue
        tick = round(float(element.get("time")) / STEP) + 1
        if tick > last_tick:
            break
        require(tick == frames + 1, "Unexpected SUMO observation clock")
        frames += 1
        vehicles = []
        pedestrians = []
        for body in element:
            x, y = float(body.get("x")), float(body.get("y"))
            if body.tag == "vehicle":
                angle = radians(90 - float(body.get("angle")))
                half = lengths[body.get("id")] / 2
                if inside(x - half * cos(angle), y - half * sin(angle)):
                    vehicle = body.get("id")
                    vehicles.append(vehicle)
                    entries.setdefault(vehicle, tick)
            elif body.tag == "person":
                person = body.get("id")
                seen_people.add(person)
                if inside(x, y):
                    pedestrians.append(person)
        if on_occupancy is not None:
            on_occupancy(tick, vehicles, pedestrians)
        shared += bool(vehicles and pedestrians)
        root.clear()
    require(frames == last_tick, "SUMO frames did not cover the full field clock")
    return entries, shared, seen_people


def occupancy_sets(trace, valid_ticks, requested_people, movements):
    def checked(ticks):
        values = set(ticks)
        require(len(values) == len(ticks) and values <= valid_ticks, "Unexpected A05 occupancy ticks")
        return values

    require(set(trace["walkers"]) <= requested_people, "Unexpected A05 occupancy pedestrian")
    vehicles = checked(trace["vehicles"])
    groups = {movement: checked(ticks) for movement, ticks in trace["vehicle_frames_by_movement"].items()}
    require(set(groups) <= movements and set().union(*groups.values()) == vehicles, "A05 movement occupancy does not cover its vehicles")
    return vehicles, {person: checked(ticks) for person, ticks in trace["walkers"].items()}, groups


def occupancy_attribution(field, modeled, step, requested_people):
    fv, fw, fg = field
    mv, mw, mg = modeled
    fp = set().union(*fw.values())
    mp = set().union(*mw.values())
    observed = fv & fp

    def shared(vehicles, people):
        frames = vehicles & people
        return {"shared_frames": len(frames), "matching_field_frames": len(frames & observed),
                "extra_frames": len(frames - observed), "missing_frames": len(observed - frames)}

    walkers = []
    for person in sorted(requested_people):
        actual, synthetic = fw.get(person, set()), mw.get(person, set())
        walkers.append({
            "id": person,
            "field_entry_tick": min(actual) if actual else None,
            "model_entry_tick": min(synthetic) if synthetic else None,
            "entry_shift_s": (min(synthetic) - min(actual)) * step if actual and synthetic else None,
            "field_occupancy_s": len(actual) * step,
            "model_occupancy_s": len(synthetic) * step,
            "field_shared_frames": len(fv & actual),
            "only_model_pedestrian_shared_frames": len(fv & synthetic),
            "only_model_vehicles_shared_frames": len(mv & actual),
            "model_shared_frames": len(mv & synthetic),
        })
    shifts = [abs(row["entry_shift_s"]) for row in walkers if row["entry_shift_s"] is not None]
    return {
        "vehicle_occupied_frames": len(mv), "pedestrian_occupied_frames": len(mp),
        "paired_pedestrians": len(shifts), "pedestrian_entry_mae_s": mean(shifts) if shifts else None,
        "field": shared(fv, fp),
        "only_model_pedestrians": shared(fv, mp),
        "only_model_vehicles": shared(mv, fp),
        "model": shared(mv, mp),
        "by_movement": {
            movement: {
                "field_shared_frames": len(fg.get(movement, set()) & fp),
                "only_model_vehicles_shared_frames": len(mg.get(movement, set()) & fp),
                "model_shared_frames": len(mg.get(movement, set()) & mp),
            }
            for movement in sorted(fg.keys() | mg.keys())
        },
        "walkers": walkers,
    }


def paired_bootstrap(rows, step, observed_frames, reference_key="sumo_tick"):
    # A minute holds all eligible vehicles recorded in that same interval.
    # Sample blocks of minutes so vehicles from a platoon stay together.
    minutes = ceil(observed_frames * step / 60)
    totals = [0.0] * minutes
    counts = [0] * minutes
    for row in rows:
        block = min(minutes - 1, int((row["field_tick"] - 1) * step / 60))
        field = row["field_tick"]
        totals[block] += (abs(row[reference_key] - field) - abs(row["hybrid_tick"] - field)) * step
        counts[block] += 1
    if not rows:
        return None
    intervals = {}
    for size in (1, 2, 3):
        if minutes < 2 * size:
            continue
        rng = Random(42)
        samples = []
        for _ in range(10_000):
            total = 0.0
            count = 0
            for done in range(0, minutes, size):
                start = rng.randrange(minutes - size + 1)
                stop = start + min(size, minutes - done)
                total += sum(totals[start:stop])
                count += sum(counts[start:stop])
            if count:
                samples.append(total / count)
        samples.sort()
        intervals[size] = [samples[ceil(p * len(samples)) - 1] for p in (0.025, 0.975)]
    return {"mean_improvement_s": sum(totals) / len(rows), "minutes": minutes, "ci95_by_block_minutes": intervals}


def compare_hybrid_reference(directory, report, paired, step):
    reference = read_json(directory / "report.json")
    for key in ("recording_id", "observed_frames", "demand_sha256", "source_routes_sha256", "source_walkers_sha256"):
        require(reference[key] == report[key], f"Hybrid reference has different {key}")
    require(reference["same_departure_policy_as_hybrid"] and report["same_departure_policy_as_hybrid"],
            "Hybrid comparison requires the same SUMO departure policy")
    reference_rows = read_json(directory / "paired-entries.json")
    by_id = {row["id"]: row for row in reference_rows}
    require(len(by_id) == len(reference_rows) == len(paired) and set(by_id) == {row["id"] for row in paired},
            "Hybrid reference must cover the same jointly paired vehicles")
    rows = []
    for row in paired:
        previous = by_id[row["id"]]
        require(previous["field_tick"] == row["field_tick"] and previous["sumo_tick"] == row["sumo_tick"],
                f"Hybrid reference has different field or standalone SUMO passage for {row['id']}")
        rows.append({**row, "reference_hybrid_tick": previous["hybrid_tick"]})
    return paired_bootstrap(rows, step, report["observed_frames"], "reference_hybrid_tick")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("live_directory", type=Path)
    parser.add_argument("hybrid_report", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--adaptive-departure", action="store_true", help="Diagnostic trial with SUMO's maximum safe insertion speed")
    parser.add_argument("--hybrid-reference", type=Path, help="Previously scored hybrid directory with identical inputs")
    parser.add_argument("--occupancy-trace", type=Path, help="Verified A05 field and hybrid occupancy trace for timing attribution")
    args = parser.parse_args()
    source, output = args.live_directory, args.output
    saved = read_json(args.hybrid_report)
    manifest = read_json(source / "core/manifest.json")
    require(saved["recording_id"] == manifest["source"]["recording_id"], "Hybrid report and source recording differ")
    core_map = read_json(source / "core/map.json")
    people = read_json(source / "core/pedestrians.json")
    crosswalk, = core_map["crosswalks"]
    step = manifest["step_ns"] / 1e9
    frames = manifest["source"]["last_frame"]
    require(manifest["source"]["first_frame"] == 1 and frames == saved["field"]["observed_frames"],
            "Exact A05 field-frame mask must be provided for recordings with gaps")
    output.mkdir()
    start, end, lengths, routes = split_crossing(source, output, crosswalk)
    original_speeds = {row.get("id"): row.get("departSpeed") for row in routes.findall("vehicle")}
    verify_vehicle_entries(source, output, routes, args.adaptive_departure)
    matched_departure = all(row.get("departSpeed") == original_speeds[row.get("id")] for row in routes.findall("vehicle"))
    write_walkers(output, people, start, end, lengths, step / STEP)
    types = {row.get("id"): float(row.get("length")) for row in routes.findall("vType")}
    vehicles = {row.get("id"): types[row.get("type")] for row in routes.findall("vehicle")}
    require(len(vehicles) == saved["transfer"]["requested"], "The number of source vehicle requests differs")
    run(output, "sumo", ["-n", "site.net.xml", "-r", "trips.rou.xml,persons.rou.xml", "--route-steps", "0",
                          "--step-length", str(STEP), "--end", str(manifest["duration_ticks"] * STEP),
                          "--seed", "42", "--time-to-teleport", "-1", "--collision.action", "warn",
                          "--collision.check-junctions", "--intermodal-collision.action", "warn",
                          "--fcd-output", "fcd.xml", "--fcd-output.attributes", "id,x,y,angle",
                          "--tripinfo-output", "tripinfo.xml", "--tripinfo-output.write-unfinished",
                          "--collision-output", "collision.xml", "--no-step-log", "--precision", "8"], "sumo.log")
    archive = read_json(args.occupancy_trace) if args.occupancy_trace else None
    movements = archive["vehicle_movement_by_id"] if archive else {}
    require(not archive or movements.keys() == vehicles.keys(), "A05 movement mapping differs from the vehicle cohort")
    sumo_occupancy = {"vehicles": [], "walkers": {}, "vehicle_frames_by_movement": {}}

    def collect_occupancy(tick, motors, walkers):
        if motors:
            sumo_occupancy["vehicles"].append(tick)
        for movement in {movements[id] for id in motors}:
            sumo_occupancy["vehicle_frames_by_movement"].setdefault(movement, []).append(tick)
        for person in walkers:
            sumo_occupancy["walkers"].setdefault(person, []).append(tick)

    first, shared, seen_people = observations(output / "fcd.xml", crosswalk, frames, vehicles,
                                               collect_occupancy if archive else None)
    trips = ET.parse(output / "tripinfo.xml").getroot()
    requested_people = {row["id"] for row in people}
    require(seen_people <= requested_people, "Unexpected pedestrian in SUMO output")
    rows = read_json(source / "paired-entries.json")
    paired = [{**row, "sumo_tick": first[row["id"]]} for row in rows if row["id"] in first]
    if matched_departure:
        entered = {row.get("id"): row for row in trips.findall("tripinfo") if float(row.get("depart")) >= 0}
        transfers = {row["sumo_id"]: row for row in read_json(source / "transfers.json")["trips"]}
        timing_path = source / "entry-timing.json"
        timing = {row["id"]: row for row in read_json(timing_path)} if timing_path.is_file() else None
        for row in paired:
            id = row["id"]
            standalone = entered[id]
            hybrid = transfers[id]
            row["sumo_depart_tick"] = round(float(standalone.get("depart")) / STEP) + 1
            row["hybrid_core_enter_tick"] = hybrid["core_enter_tick"]
            row["sumo_depart_speed_mps"] = float(standalone.get("departSpeed")) * STEP / step
            row["hybrid_entry_speed_mps"] = hybrid["entry_speed_mps"]
            if timing is not None:
                audit = timing[id]
                require(audit["proposal_tick"] == hybrid["handoff_tick"] and audit["core_entry_tick"] == hybrid["core_enter_tick"],
                        f"A05 departure audit disagrees with transfer receipt for {id}")
                row.update({
                    "request_tick": audit["request_tick"],
                    "hybrid_depart_tick": audit["departure_tick"],
                    "hybrid_depart_speed_mps": audit["departure_speed_mps"],
                    "hybrid_proposal_tick": audit["proposal_tick"],
                    "source_lane_id": audit["source_lane_id"],
                })
    enter_mae = {key: mean(abs(row[key] - row["field_tick"]) * step for row in paired)
                 for key in ("sumo_tick", "hybrid_tick", "junction_tick")} if paired else None
    boundary_timing = None
    if matched_departure and paired:
        boundary_timing = {
            "sumo_departure_to_center_s": mean((row["sumo_tick"] - row["sumo_depart_tick"]) * step for row in paired),
            "hybrid_core_entry_to_center_s": mean((row["hybrid_tick"] - row["hybrid_core_enter_tick"]) * step for row in paired),
            "hybrid_core_entry_minus_sumo_departure_s": mean((row["hybrid_core_enter_tick"] - row["sumo_depart_tick"]) * step for row in paired),
            "sumo_departure_speed_mps": mean(row["sumo_depart_speed_mps"] for row in paired),
            "hybrid_core_entry_speed_mps": mean(row["hybrid_entry_speed_mps"] for row in paired),
        }
    if matched_departure and paired and timing is not None:
        spans = {
            "sumo_request_to_departure": ("request_tick", "sumo_depart_tick"),
            "hybrid_request_to_departure": ("request_tick", "hybrid_depart_tick"),
            "hybrid_departure_to_proposal": ("hybrid_depart_tick", "hybrid_proposal_tick"),
            "hybrid_proposal_to_core_entry": ("hybrid_proposal_tick", "hybrid_core_enter_tick"),
        }
        boundary_timing["entry_stages"] = {}
        for key, (start_tick, end_tick) in spans.items():
            delays = sorted((row[end_tick] - row[start_tick]) * step for row in paired)
            require(delays[0] >= 0, f"A05 stage time went backwards in {key}")
            boundary_timing["entry_stages"][key] = {"mean_s": mean(delays), "p90_s": delays[ceil(len(delays) * 0.9) - 1],
                                                      "max_s": delays[-1], "nonzero": sum(delay > 0 for delay in delays)}
    collisions = ET.parse(output / "collision.xml").getroot().findall("collision")
    comparison = paired_bootstrap(paired, step, frames) if matched_departure else None
    if comparison is not None:
        comparison["sumo_minus_hybrid_s"] = comparison.pop("mean_improvement_s")
    report = {"recording_id": saved["recording_id"], "observed_frames": frames,
              "vehicle_requests": len(vehicles), "pedestrian_requests": len(people), "pedestrians_seen": len(seen_people),
              "pedestrians_completed": sum(float(row.find("walk").get("arrival")) >= 0 for row in trips.findall("personinfo")),
              "vehicles_completed": sum(float(row.get("arrival")) >= 0 for row in trips.findall("tripinfo")),
              "vehicle_departures": sum(float(row.get("depart")) >= 0 for row in trips.findall("tripinfo")),
              "adaptive_departure": args.adaptive_departure, "same_departure_policy_as_hybrid": matched_departure,
              "entry_lane_geometry_unchanged": True, "crossing_centerlines_unchanged": True,
              "demand_sha256": saved["demand_sha256"],
              "sumo_center_entries": len(first), "eligible_field_and_hybrid_pairs": len(rows),
              "common_center_entry_mae_s": enter_mae, "paired_vehicles": len(paired),
              "within_clip_center_entry_improvement": comparison,
              "matched_boundary_timing": boundary_timing,
              "shared_center_frames": {"sumo": shared, "hybrid": saved["hybrid"]["shared_center_frames"],
                                       "field": saved["field"]["shared_center_frames"]},
              "sumo_recorded_collisions": len(collisions),
              "collision_events": [row.attrib for row in collisions],
              "source_manifest_sha256": sha256((source / "core/manifest.json").read_bytes()).hexdigest(),
              "source_routes_sha256": sha256((source / "trips.rou.xml").read_bytes()).hexdigest(),
              "source_walkers_sha256": sha256((source / "core/pedestrians.json").read_bytes()).hexdigest()}
    if archive:
        ticks = archive["observed_ticks"]
        require(archive["recording_id"] == report["recording_id"] and archive["step_s"] == step and
                archive["demand_sha256"] == report["demand_sha256"] and
                archive["source_manifest_sha256"] == report["source_manifest_sha256"] and
                archive["actions_sha256"] == saved["transfer"]["actions_sha256"] and
                archive["junction_trace_sha256"] == saved["transfer"]["junction_trace_sha256"] and
                len(ticks) == frames and set(ticks) == set(range(1, frames + 1)),
                "Occupancy trace provenance or observation mask does not match")
        mask = set(ticks)
        movement_names = set(movements.values())
        field = occupancy_sets(archive["field"], mask, requested_people, movement_names)
        compared = {"hybrid": archive["hybrid"], "sumo": sumo_occupancy}
        diagnostics = {
            name: occupancy_attribution(field, occupancy_sets(trace, mask, requested_people, movement_names), step, requested_people)
            for name, trace in compared.items()
        }
        require(all(data["field"]["shared_frames"] == report["shared_center_frames"]["field"] and
                    data["model"]["shared_frames"] == report["shared_center_frames"][name]
                    for name, data in diagnostics.items()), "Occupancy attribution differs from actual shared frames")
        report["occupancy_attribution"] = diagnostics
    if args.hybrid_reference is not None:
        report["within_clip_hybrid_reference_improvement"] = compare_hybrid_reference(
            args.hybrid_reference, report, paired, step)
    (output / "paired-entries.json").write_text(json.dumps(paired, indent=2) + "\n", encoding="utf-8")
    (output / "report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
