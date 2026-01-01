"""Replay a frozen AMIT pedestrian demand case with SUMO 1.28.0 striping.

observations.jsonl has a Junction {tick, time_ns, agents} observation per line,
including empty frames and the final tick. Person positions are in the case's
local frame. Agent IDs are the original request IDs. summary.json binds the
frames to the SHA-256 of the exact input bytes and records the simulation clock.
"""

import argparse
from decimal import Decimal
from hashlib import sha256
import json
from math import cos, dist, hypot, isfinite, radians, sin
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from xml.etree import ElementTree as ET


VERSION = "1.28.0"
SEED = 42
FOOTPRINT_M = 0.5
EDGE = "crossing"
MAX_SAFE_INTEGER = 2**53 - 1


def require(condition, message):
    if not condition:
        raise ValueError(message)


def valid_number(value):
    return type(value) in (float, int) and isfinite(value)


def number(value):
    return f"{value:.9f}".rstrip("0").rstrip(".") or "0"


def seconds(milliseconds):
    return number(milliseconds / 1000)


def load_case(path):
    content = path.read_bytes()
    case = json.loads(content.decode("utf-8-sig"))
    require(isinstance(case, dict), "Expected a pedestrian case object")
    step = case.get("step_ns")
    duration = case.get("duration_ticks")
    require(type(step) is int and step >= 1_000_000 and type(duration) is int and duration > 0 and
            (duration + 1) * step <= MAX_SAFE_INTEGER, "Expected a positive case clock with a step of at least 1 ms")
    geometry = case.get("geometry")
    require(isinstance(geometry, dict), "Expected crosswalk geometry")
    for key in ("path_m", "crosswalk_path_m"):
        value = geometry.get(key)
        require(isinstance(value, list) and len(value) == 2 and all(isinstance(point, list) and len(point) == 3 and
                all(valid_number(coordinate) for coordinate in point) for point in value), f"Expected two 3D points in {key}")
    for key in ("width_m", "crosswalk_width_m"):
        require(valid_number(geometry.get(key)) and geometry[key] > 0, f"Expected a positive {key}")
    first, last = geometry["crosswalk_path_m"]
    measurement = geometry["path_m"]
    require(all(point[2] == first[2] for point in [last, *measurement]), "Expected a level crosswalk")
    delta_x, delta_y = (last[axis] - first[axis] for axis in (0, 1))
    length = hypot(delta_x, delta_y)
    require(isfinite(length) and length > 0, "Expected a positive crosswalk length")
    positions = []
    for point in measurement:
        x, y = (point[axis] - first[axis] for axis in (0, 1))
        station = (x * delta_x + y * delta_y) / length
        lateral = abs(x * delta_y - y * delta_x) / length
        require(lateral <= 1e-6 and 0 < station < length, "Measurement gates must lie on the interior of the physical crosswalk")
        positions.append(station)
    require(positions[0] < positions[1], "Measurement gates must use the physical crosswalk direction")

    requests = case.get("requests")
    require(isinstance(requests, list), "Expected a pedestrian request list")
    observed_ids = set()
    crosswalk_ids = set()
    for request in requests:
        require(isinstance(request, dict), "Expected a pedestrian request object")
        person = request.get("id")
        crosswalk = request.get("crosswalk_id")
        tick = request.get("tick")
        speed = request.get("speed_mps")
        direction = request.get("direction")
        require(isinstance(person, str) and person.strip() and person not in observed_ids, "Expected unique pedestrian IDs")
        require(isinstance(crosswalk, str) and crosswalk.strip(), "Expected a crosswalk ID")
        require(type(tick) is int and 1 <= tick <= duration and valid_number(speed) and speed > 0,
                f"Invalid departure tick or speed for {person}")
        require((type(direction) is int and direction in (1, -1)) or direction in ("a_to_b", "b_to_a"),
                f"Invalid direction for {person}")
        observed_ids.add(person)
        crosswalk_ids.add(crosswalk)
    require(len(crosswalk_ids) <= 1, "Expected a single physical crosswalk")
    return case, sha256(content).hexdigest()


def executable(name, override):
    home = os.getenv("SUMO_HOME")
    suffix = ".exe" if os.name == "nt" else ""
    home_binary = Path(home) / "bin" / (name + suffix) if home else None
    if override:
        candidate = Path(override)
        found = str(candidate.resolve()) if candidate.is_file() else shutil.which(override)
    elif home_binary and home_binary.is_file():
        found = str(home_binary.resolve())
    else:
        found = shutil.which(name)
    require(found, f"Cannot find {name}; set SUMO_HOME or pass --{name} PATH")
    banner = subprocess.run([found, "--version"], check=True, capture_output=True, text=True).stdout.splitlines()[0]
    require(re.search(rf"\b{re.escape(VERSION)}(?:\s|$)", banner), f"Expected {name} version {VERSION}, found {banner}")
    return found, banner


def write_xml(path, root):
    ET.indent(root, space="  ")
    ET.ElementTree(root).write(path, encoding="utf-8", xml_declaration=True)


def run_binary(executable_path, directory, log_name, arguments):
    result = subprocess.run([executable_path, *arguments], cwd=directory, capture_output=True)
    (directory / log_name).write_bytes(result.stdout + result.stderr)
    require(result.returncode == 0, f"{Path(executable_path).stem} failed; see {directory / log_name}")


def build_network(directory, netconvert, geometry):
    nodes = ET.Element("nodes")
    edges = ET.Element("edges")
    points = geometry["crosswalk_path_m"]
    for name, (x, y, _) in zip(("a", "b"), points):
        ET.SubElement(nodes, "node", id=name, x=number(x), y=number(y), type="dead_end")
    ET.SubElement(edges, "edge", {"id": EDGE, "from": "a", "to": "b", "numLanes": "1", "spreadType": "center",
                                 "allow": "pedestrian", "width": number(geometry["crosswalk_width_m"]), "speed": "5"})
    write_xml(directory / "network.nod.xml", nodes)
    write_xml(directory / "network.edg.xml", edges)
    run_binary(netconvert, directory, "netconvert.log", [
        "--node-files", "network.nod.xml", "--edge-files", "network.edg.xml", "--output-file", "network.net.xml",
        "--offset.disable-normalization", "true", "--xml-validation", "never", "--precision", "9",
    ])
    network = ET.parse(directory / "network.net.xml").getroot()
    offset = tuple(map(float, network.find("location").attrib["netOffset"].split(",")))
    lane = network.find(f"./edge[@id='{EDGE}']/lane")
    require(lane is not None, "SUMO did not compile the pedestrian edge")
    shape = [tuple(map(float, point.split(",")[:2])) for point in lane.attrib["shape"].split()]
    for compiled, requested in zip((shape[0], shape[-1]), points):
        world = tuple(coordinate - shift for coordinate, shift in zip(compiled, offset))
        require(dist(world, requested[:2]) <= 0.02, "Compiled SUMO edge moved the physical endpoints by more than 0.02 m")
    return float(lane.attrib["length"]), offset


def build_routes(directory, requests, edge_length, sumo_step_ms, speed_scale):
    routes = ET.Element("routes")
    ET.SubElement(routes, "vType", id="walker", vClass="pedestrian", length=number(FOOTPRINT_M),
                  width=number(FOOTPRINT_M), speedFactor="1", speedDev="0")
    ids = {}
    for index, request in sorted(enumerate(requests), key=lambda row: (row[1]["tick"], row[0])):
        sumo_id = f"p{index}"
        ids[sumo_id] = request["id"]
        forward = request["direction"] in (1, "a_to_b")
        start, end = ("0", number(edge_length)) if forward else (number(edge_length), "0")
        person = ET.SubElement(routes, "person", id=sumo_id, type="walker",
                               depart=seconds(request["tick"] * sumo_step_ms), departPos=start)
        ET.SubElement(person, "walk", edges=EDGE, arrivalPos=end, speed=number(request["speed_mps"] * speed_scale))
    write_xml(directory / "persons.rou.xml", routes)
    return ids


def export_observations(directory, case, sumo_step_ms, speed_scale, offset, ids):
    step = case["step_ns"]
    duration = case["duration_ticks"]
    z = case["geometry"]["crosswalk_path_m"][0][2]
    observed = set()
    last_tick = -1
    with (directory / "observations.jsonl").open("x", encoding="utf-8", newline="\n") as output:
        frames = ET.iterparse(directory / "persons.fcd.xml", events=("start", "end"))
        _, root = next(frames)
        for event, element in frames:
            if event != "end" or element.tag != "timestep":
                continue
            time_ms = Decimal(element.attrib["time"]) * 1000
            require(time_ms.is_finite() and time_ms % sumo_step_ms == 0, "SUMO FCD has a timestep outside the case grid")
            tick = int(time_ms // sumo_step_ms)
            require(tick == last_tick + 1 and tick <= duration, "SUMO FCD frame coverage differs from the case clock")
            agents = []
            for person in element.findall("person"):
                values = person.attrib
                agent_id = ids[values["id"]]
                observed.add(agent_id)
                yaw = radians(90 - float(values["angle"]))
                speed = float(values["speed"]) / speed_scale
                position = [float(values["x"]) - offset[0], float(values["y"]) - offset[1], z]
                agents.append({"id": agent_id, "type": "pedestrian", "valid": True, "position_m": position,
                               "yaw_rad": yaw, "velocity_mps": [speed * cos(yaw), speed * sin(yaw), 0],
                               "length_m": FOOTPRINT_M, "width_m": FOOTPRINT_M})
            agents.sort(key=lambda row: row["id"])
            output.write(json.dumps({"tick": tick, "time_ns": tick * step, "agents": agents},
                                    ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n")
            last_tick = tick
            root.clear()
    require(last_tick == duration, "SUMO FCD ended before the final case tick")
    return observed


def run(case_path, directory, sumo_override, netconvert_override):
    case, case_hash = load_case(case_path)
    sumo, sumo_version = executable("sumo", sumo_override)
    netconvert, netconvert_version = executable("netconvert", netconvert_override)
    directory.mkdir(exist_ok=False)
    edge_length, offset = build_network(directory, netconvert, case["geometry"])
    step = case["step_ns"]
    sumo_step_ms = (step + 500_000) // 1_000_000
    sumo_step_ns = sumo_step_ms * 1_000_000
    speed_scale = step / sumo_step_ns
    ids = build_routes(directory, case["requests"], edge_length, sumo_step_ms, speed_scale)
    run_binary(sumo, directory, "sumo.log", [
        "--net-file", "network.net.xml", "--route-files", "persons.rou.xml", "--begin", "0",
        "--end", seconds((case["duration_ticks"] + 1) * sumo_step_ms), "--step-length", seconds(sumo_step_ms),
        "--seed", str(SEED), "--threads", "1", "--pedestrian.model", "striping", "--pedestrian.striping.dawdling", "0",
        "--fcd-output", "persons.fcd.xml", "--fcd-output.skip-empty", "false", "--precision", "9",
        "--no-step-log", "true", "--xml-validation", "never",
    ])
    observed = export_observations(directory, case, sumo_step_ms, speed_scale, offset, ids)
    summary = {"method": "amit-pedestrian-sumo-striping-v1", "case_sha256": case_hash, "sumo_version": sumo_version,
               "netconvert_version": netconvert_version, "seed": SEED, "dawdling": 0,
               "geometry": case["geometry"], "step_ns": step, "sumo_step_ns": sumo_step_ns,
               "internal_speed_scale": speed_scale, "duration_ticks": case["duration_ticks"],
               "requests": len(ids), "observed_requests": len(observed), "unobserved_request_ids": sorted(set(ids.values()) - observed),
               "observations": "observations.jsonl"}
    summary_path = directory / "summary.json"
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return summary_path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case_json", type=Path)
    parser.add_argument("new_output_dir", type=Path)
    parser.add_argument("--sumo", help="Path to SUMO 1.28.0")
    parser.add_argument("--netconvert", help="Path to netconvert 1.28.0")
    options = parser.parse_args()
    try:
        print(run(options.case_json, options.new_output_dir.resolve(), options.sumo, options.netconvert))
    except (OSError, ValueError, KeyError, ET.ParseError, ArithmeticError, subprocess.CalledProcessError) as error:
        print(str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
