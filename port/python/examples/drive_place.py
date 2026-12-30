#!/usr/bin/env python3
"""Drive one car at a real place through junction-av-v1. Standard library only.

    JUNCTION_CORE_CLI=<junction_core_cli> [JUNCTION_NODE=<node 24>] python3 port/python/examples/drive_place.py [PLACE_ID]

The toy driver below keeps to the speed limit and leaves following, stopping and giving way to the core (action max_speed_mps).
"""
import os
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from junction_gym.client import Client, JunctionPortError  # noqa: E402

SERVER = Path(__file__).resolve().parents[2] / "server.mjs"


def main(place_id: str = "place-chicago-pilsen") -> int:
    client = Client(os.environ.get("JUNCTION_NODE") or shutil.which("node"), str(SERVER), timeout_s=300)
    try:
        client.request({"type": "hello", "id": 1, "protocol_version": "1.0"})
        reply = client.request({"type": "reset", "id": 2, "place": {"id": place_id, "seed": 3, "traffic": "quiet",
                                                                  "duration_s": 300, "entry_time_s": 30, "visibility": True}})
        if reply["type"] == "error":
            print(reply["message"])
            return 1
        print("entry", reply["place"]["entry_lane_id"], "exit", reply["place"]["exit_lane_id"])
        obs, tick = reply["obs"], 0
        while True:
            route = obs["route"]
            limit = route["speed_limit_mps"] if route else 0
            tick += 1
            reply = client.request({"type": "step", "id": 2 + tick, "tick": tick, "action": {"max_speed_mps": limit}})
            if reply["type"] == "error":
                print(reply["message"])
                return 1
            obs = reply["obs"]
            if reply["terminated"] or reply["truncated"]:
                print("end:", reply["end_reason"], "after", tick, "steps")
                return 0
            route = obs["route"]
            if tick % 50 == 0 and route:
                junction, stop = route["junction"], route["stop_line"]
                print(f"t={tick / 10:5.1f} s  v={obs['ego']['speed_mps']:4.1f} m/s  left={route['remaining_route_m']:6.1f} m  "
                      f"stop line={stop and round(stop['distance_m'], 1)}  "
                      f"next={junction and (junction['control'], junction['turn'], round(junction['distance_m'], 1))}  "
                      f"light={route['signal'] and route['signal']['state']}  "
                      f"seen={sum(o['visible'] for o in obs['objects'])}/{len(obs['objects'])}")
    except JunctionPortError as error:  # engine_error is raised, not returned: e.g. the car could not get in within 300 s
        print(error)
        return 1
    finally:
        client.process.kill()


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
