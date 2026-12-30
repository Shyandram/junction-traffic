"""Run the nine synthetic v0 scenarios with a fixed speed cap. Python 3.10+, Node 24."""
import argparse
import json
import os
from pathlib import Path
import shutil
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from junction_gym.client import Client  # noqa: E402

SERVER = Path(__file__).resolve().parents[2] / "server.mjs"
SCENARIOS = (
    "arterial-filtering/mixed-queued", "arterial-filtering/straight-street",
    "two-stage-left/cross-traffic", "unsignalized/taiwan-outage",
    "unsignalized/all-way-stop", "narrow-road/meeting", "pedestrian/early-red",
    "weather/crosswalk-fog", "incident/bridge-staged",
)


def drive(client, scenario, seed):
    counter = 0

    def request(kind, **fields):
        nonlocal counter
        counter += 1
        result = client.request({"id": counter, "type": kind, **fields})
        if result["type"] == "error":
            raise RuntimeError(result["message"])
        return result

    request("hello", protocol_version="1.0")
    start = request("reset", scenario_id=scenario, seed=seed)
    tick = start["tick"]
    while True:
        result = request("step", tick=tick + 1, action={"max_speed_mps": 10.0})
        tick = result["tick"]
        if result["terminated"] or result["truncated"]:
            return {"scenario": scenario, "seed": seed, "sha256": start["scenario_sha256"],
                    "steps": tick, "end_reason": result["end_reason"], "truncated": result["truncated"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--list", action="store_true", help="print scenario IDs without running them")
    parser.add_argument("--scenario", choices=SCENARIOS, help="run one case instead of all nine")
    parser.add_argument("--seed", type=int, default=1, help="development seed from 1 to 1000")
    args = parser.parse_args()
    if args.list:
        print(*SCENARIOS, sep="\n")
        return
    if not 1 <= args.seed <= 1000:
        parser.error("use a development seed from 1 to 1000")
    node = os.environ.get("JUNCTION_NODE") or shutil.which("node")
    if not node:
        parser.error("install Node 24 or set JUNCTION_NODE")
    for scenario in ([args.scenario] if args.scenario else SCENARIOS):
        client = Client(node, str(SERVER), timeout_s=120)
        try:
            print(json.dumps(drive(client, scenario, args.seed)), flush=True)
        finally:
            client.close()


if __name__ == "__main__":
    main()
