"""Apply the benchmark's shared speed caps with SUMO safety mode intact."""

import json
import os
from pathlib import Path
import sys

if sumo_home := os.environ.get("SUMO_HOME"):
    sys.path.insert(0, str(Path(sumo_home) / "tools"))

import traci


def main():
    schedule_path, duration, *sumo_command = sys.argv[1:]
    commands = {}
    for window in json.loads(Path(schedule_path).read_text()):
        commands.setdefault(window["start_tick"], []).append((window["id"], 0))
        commands.setdefault(window["release_tick"], []).append((window["id"], -1))

    traci.start(sumo_command, stdout=sys.stderr)
    try:
        for tick in range(1, int(duration) + 1):
            for vehicle_id, speed in commands.get(tick, ()):
                traci.vehicle.setSpeed(vehicle_id, speed)
            traci.simulationStep()
    finally:
        traci.close()


if __name__ == "__main__":
    main()
