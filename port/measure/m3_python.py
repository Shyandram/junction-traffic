"""AV port P2, Task 2, M3: the Python client's per-step cost (port/measure/m3-transport.mjs runs this; plan Task 2).

    $JUNCTION_PYTHON -I port/measure/m3_python.py --scenario <id> --seed <n> --actions <file>
        [--episodes 4] [--warmup 1]

Replays a recorded B-CAP action list (speed caps only) through junction_gym's JunctionEnv in continuous mode and times
JunctionEnv.step(action) with time.perf_counter_ns(); Client.request inside it is timed too. A B-RULE list (every action
null; long-corridor/*, AV P2 Task 8) is replayed in discrete mode as IDLE, which sends the empty L0 action. JUNCTION_NODE must name the
Node 24 binary (junction_gym falls back to shutil.which("node"), and PATH node is v22). Prints one JSON object on stdout.
"""
import sys
from pathlib import Path

# -I drops the script directory and user site-packages from sys.path, so junction_gym is found by its absolute path.
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))

import argparse  # noqa: E402
import json  # noqa: E402
import os  # noqa: E402
import platform  # noqa: E402
import time  # noqa: E402

import gymnasium  # noqa: E402
import numpy as np  # noqa: E402

import junction_gym  # noqa: E402


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--scenario", required=True)
    parser.add_argument("--seed", type=int, required=True)
    parser.add_argument("--actions", required=True)
    parser.add_argument("--episodes", type=int, default=16)
    parser.add_argument("--warmup", type=int, default=1)
    args = parser.parse_args()
    node = os.environ.get("JUNCTION_NODE")
    if not node:
        raise SystemExit("JUNCTION_NODE must name the Node 24 binary")
    with open(args.actions, encoding="utf-8") as handle:
        actions = json.load(handle)
    idle = all(action is None for action in actions)
    if idle:
        steps = [junction_gym.env.IDLE] * len(actions)
    else:
        steps = [np.array([float(action["max_speed_mps"])], dtype=np.float64) for action in actions]

    env = junction_gym.make(args.scenario, action_mode="discrete" if idle else "continuous", node=node)
    step_ms, request_ms, hashes = [], [], []
    timing = {"on": False}
    try:
        for index in range(args.warmup + args.episodes):
            timed = index >= args.warmup
            env.reset(seed=args.seed)
            client = env.client
            if not hasattr(client, "_m3_original_request"):
                client._m3_original_request = client.request

                def timed_request(message, _client=client):
                    start = time.perf_counter_ns()
                    reply = _client._m3_original_request(message)
                    if timing["on"]:
                        request_ms.append((time.perf_counter_ns() - start) / 1e6)
                    return reply

                client.request = timed_request
            info = {}
            done = False
            for step, action in enumerate(steps, start=1):
                if done:
                    raise RuntimeError(f"python: the episode ended at step {step - 1}, before the recorded actions did")
                timing["on"] = timed
                start = time.perf_counter_ns()
                _, _, terminated, truncated, info = env.step(action)
                elapsed = (time.perf_counter_ns() - start) / 1e6
                timing["on"] = False
                if timed:
                    step_ms.append(elapsed)
                done = terminated or truncated
            if not done or "episode_hashes" not in info:
                raise RuntimeError("python: the episode outlived the recorded actions")
            if timed:
                hashes.append(info["episode_hashes"])
    finally:
        env.close()
    json.dump({"action_mode": "discrete IDLE" if idle else "continuous", "step_ms": step_ms, "request_ms": request_ms, "episode_hashes": hashes,
               "python": {"version": platform.python_version(), "executable": sys.executable, "numpy": np.__version__,
                          "gymnasium": gymnasium.__version__, "junction_gym": junction_gym.__version__, "node": node}},
              sys.stdout)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
