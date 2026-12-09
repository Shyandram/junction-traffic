"""Run SUMO on the same I-5 closure trial input as Junction."""

import argparse
from contextlib import redirect_stdout
import json
import os
from pathlib import Path
import subprocess
import sys
import xml.etree.ElementTree as ET


def write(directory, file, tag, rows):
    root = ET.Element(tag)
    for child, attributes in rows:
        ET.SubElement(root, child, {key: str(value) for key, value in attributes.items()})
    ET.ElementTree(root).write(directory / file, encoding="utf-8", xml_declaration=True)


def routes(data, overrides=None):
    # The car comes from the demand file, written there by engine-field-seattle-trial.mjs from the Junction corridor car,
    # so both engines run the same footprint. No default: a demand file without it is rejected.
    g, car = data["geometry"], data["vehicle"]
    if car.get("type") != "car":
        raise ValueError("The Seattle demand vehicle must be the corridor car")
    # v0.9 T23: `overrides` (a dict of SUMO vType attributes for the car, from --vtype-overrides) replaces the runner's values; absent: unchanged.
    rows = [("vType", {"id": "car", "vClass": "passenger", "length": car["length_m"], "width": car["width_m"],
                         "minGap": 1.7, "accel": 2.4, "decel": 4, "emergencyDecel": 9,
                         "maxSpeed": g["speed"], "speedFactor": 1, "speedDev": 0, "sigma": 0,
                         "lcSpeedGain": 0, "lcKeepRight": 0, **(overrides or {})}),
              ("route", {"id": "main", "edges": "approach controlled tail"}),
              ("route", {"id": "ramp", "edges": "ramp tail"})]
    rows.extend(("vehicle", {"id": r["id"], "type": "car", "route": r["source"], "depart": r["time_s"],
                               "departLane": r["lane"], "departPos": car["length_m"],
                               "departSpeed": "max" if r["source"] == "main" else 16}) for r in data["requests"])
    return rows


def build(data, directory, overrides=None):
    g = data["geometry"]
    points = {"a": (g["entry"], 0), "b": (g["obstruction"], 0),
              "c": (g["merge"], 0), "d": (g["exit"], 0), "r": (g["merge"] - g["ramp_length"], g["width"])}
    write(directory, "nodes.xml", "nodes",
          [("node", {"id": name, "x": x, "y": y, "type": "priority"}) for name, (x, y) in points.items()])
    edges = (("approach", "a", "b", 3), ("controlled", "b", "c", 3), ("tail", "c", "d", 4), ("ramp", "r", "c", 1))
    write(directory, "edges.xml", "edges",
          [("edge", {"id": edge, "from": start, "to": end, "numLanes": lanes, "speed": g["speed"],
                     "width": g["width"], "spreadType": "right"}) for edge, start, end, lanes in edges])
    connections = [(edge, target, lane, lane) for edge, target in (("approach", "controlled"), ("controlled", "tail"))
                   for lane in range(3)] + [("ramp", "tail", 0, 3)]
    write(directory, "connections.xml", "connections",
          [("connection", {"from": edge, "to": target, "fromLane": src, "toLane": dst})
           for edge, target, src, dst in connections])
    subprocess.run(["netconvert", "--node-files", "nodes.xml", "--edge-files", "edges.xml",
                    "--connection-files", "connections.xml", "--no-internal-links", "true",
                    "--junctions.scurve-stretch", "0", "--output-file", "road.net.xml"],
                   check=True, cwd=directory, stdout=sys.stderr)
    write(directory, "demand.rou.xml", "routes", routes(data, overrides))
    detectors = [("upstream", "approach", g["upstream"] - g["entry"], 3),
                 ("downstream", "tail", g["downstream"] - g["merge"], 4)]
    write(directory, "detectors.add.xml", "additional",
          [("inductionLoop", {"id": f"{site}-{lane}", "lane": f"{edge}_{lane}", "pos": pos, "period": 60,
                              "file": "loops.out.xml", "length": g["loop_length"]}) for site, edge, pos, lanes in detectors for lane in range(lanes)])


def simulate(data, directory, variant):
    sys.path.insert(0, str(Path(os.environ["SUMO_HOME"]) / "tools"))
    import traci

    step, duration = data["time_step_s"], data["duration_s"]
    args = ["sumo", "-n", str(directory / "road.net.xml"), "-r", str(directory / "demand.rou.xml"),
            "-a", str(directory / "detectors.add.xml"), "--step-length", str(step),
            "--time-to-teleport", "-1", "--no-step-log", "true", "--seed", "42",
            "--end", str(duration)]
    with redirect_stdout(sys.stderr):
        traci.start(args, stdout=sys.stderr, verbose=False)
    requested = completed = inserted = teleports = collisions = 0
    minutes = [{"peak_stopped": 0, "peak_pending": 0} for _ in range(duration // 60)]
    step_index = lambda seconds: round(seconds / step)
    close, reopen = step_index(data["report_s"]), step_index(data["reopen_s"])
    requests = iter(data["requests"])
    request = next(requests, None)
    try:
        for tick in range(step_index(duration)):
            if tick in (close, reopen):
                for lane in data["cases"][variant]:
                    traci.lane.setAllowed(f"controlled_{lane}", ["authority"] if tick == close else [])
            traci.simulationStep()
            while request is not None and step_index(request["time_s"]) <= tick:
                requested += 1
                request = next(requests, None)
            completed += traci.simulation.getArrivedNumber()
            inserted += traci.simulation.getDepartedNumber()
            teleports += traci.simulation.getStartingTeleportNumber()
            collisions += traci.simulation.getCollidingVehiclesNumber()
            row = minutes[int(tick * step) // 60]
            row["peak_stopped"] = max(row["peak_stopped"], traci.edge.getLastStepHaltingNumber("approach"))
            row["peak_pending"] = max(row["peak_pending"], requested - inserted)
        active = traci.vehicle.getIDCount()
        if requested != len(data["requests"]) or inserted != active + completed:
            raise ValueError("SUMO vehicle accounting mismatch")
    finally:
        traci.close()
    for row in minutes:
        row["detectors"] = {"upstream": [None] * 3, "downstream": [None] * 4}
        row["occupancy_pct"] = {"upstream": [None] * 3, "downstream": [None] * 4}
    for interval in ET.parse(directory / "loops.out.xml").getroot().iter("interval"):
        start = int(float(interval.attrib["begin"]))
        if start >= duration:
            continue
        site, lane = interval.attrib["id"].rsplit("-", 1)
        minutes[start // 60]["detectors"][site][int(lane)] = int(interval.attrib["nVehEntered"])
        minutes[start // 60]["occupancy_pct"][site][int(lane)] = float(interval.attrib["occupancy"])
    if any(None in volumes for row in minutes for volumes in row["detectors"].values()):
        raise ValueError("Missing SUMO detector intervals")
    return {"backend": "sumo", "variant": variant, "demand_sha256": data["demand_sha256"], "minutes": minutes,
            "accounting": {"requested": requested, "inserted": inserted, "completed": completed,
                           "active": active, "pending": requested - inserted, "teleports": teleports,
                           "collision_vehicle_observations": collisions}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("demand", type=Path)
    parser.add_argument("directory", type=Path)
    parser.add_argument("variant", choices=("open", "one", "two"))
    parser.add_argument("--vtype-overrides", type=Path, default=None,
                        help="JSON object of SUMO vType attributes for the car (v0.9 T23); default: the runner's own values")
    args = parser.parse_args()
    data = json.loads(args.demand.read_text())
    directory = args.directory.resolve()
    directory.mkdir(parents=True, exist_ok=True)
    overrides = json.loads(args.vtype_overrides.read_text()) if args.vtype_overrides else None
    build(data, directory, overrides)
    print(json.dumps(simulate(data, directory, args.variant), indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
