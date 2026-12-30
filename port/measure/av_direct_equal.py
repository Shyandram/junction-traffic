#!/usr/bin/env python3
"""Drives the same car twice, behind Node and through the direct path, and compares everything said: every step's reply byte for byte, the
arrays, reward, end and info, and the hashes of all frames and actions.

    JUNCTION_CORE_CLI=<junction_core_cli> JUNCTION_NODE=<node 24> python3 port/measure/av_direct_equal.py [--steps 600]
        [--seeds 1,2,3] [--modes ...] [--part 0/2] [ID ...]

Every place by default, at its own traffic, with a driver that breaks rules on purpose. One JSON line per run; exit 1 on a difference.
"""
import argparse
import json
import random
import sys
from collections import Counter
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
from junction_gym.client import JunctionPortError  # noqa: E402
from junction_gym.env import ACTION_MODES, INCIDENTS, JunctionEnv  # noqa: E402

LIDAR = {"id": "roof-lidar", "type": "lidar", "mount": {"position_m": [0, 0, 1.8]}, "period_ticks": 5, "range_m": 80,
         "azimuths_rad": [i * 0.5 - 3 for i in range(12)], "elevations_rad": [-0.05, 0]}
# What a place can be asked to tell besides, one set per run in turn.
TELLING = ({}, {"visibility": True}, {"visibility": True, "signal_timing": True, "pedestrians": "many"}, {"ground_truth": True},
           {"signal_timing": True, "pedestrians": "few"}, {"ground_truth": True, "visibility": True, "pedestrians": "few"})


def driver(mode, seed):
    """Mostly too fast, now and then braking hard, swerving or changing lanes: (step, observation) -> action."""
    chance = random.Random(f"{mode} {seed}")
    held = {}

    def now_and_then(name, every, draw):
        if name not in held or chance.random() < 1 / every:
            held[name] = draw()
        return held[name]

    def act(step, obs):
        if mode == "discrete":
            return chance.choices(range(5), (8, 2, 5, 1, 1))[0]
        if mode in ("continuous", "target_speed"):
            return np.float32([now_and_then("speed", 60, lambda: chance.choice((40, 40, 15, 3, 0)))])
        if mode == "acceleration":
            return np.float32([now_and_then("push", 30, lambda: chance.choice((2.4, 2.4, 1, 0, -3, -8)))])
        if mode == "acceleration_lateral":
            return {"acceleration": np.float32([now_and_then("push", 30, lambda: chance.choice((2.4, 2.4, 1, 0, -4)))]),
                    "lateral": np.float32([now_and_then("aside", 40, lambda: chance.uniform(-2, 2))]),
                    "lane_change": now_and_then("change", 20, lambda: chance.choice((0, 0, 1, 2)))}
        # Along the route, by the point 10 m ahead, until it swerves for good.
        x, y = obs["route"][2]
        steer = 2 * 2.7 * float(y) / max(1.0, float(x) ** 2 + float(y) ** 2)
        if step > 250 + 60 * (seed % 3):
            steer += now_and_then("swerve", 25, lambda: chance.uniform(-0.3, 0.3))
        push = now_and_then("push", 40, lambda: chance.choice((0.6, 0.6, 0.3, 0, -0.5)))
        return np.float32([min(0.7, max(-0.7, steer)), max(0, push), max(0, -push)])

    return act


def same(a, b):
    """Equal to the last bit: arrays by their bytes, numbers by value and never NaN."""
    if isinstance(a, np.ndarray):
        return isinstance(b, np.ndarray) and a.dtype == b.dtype and a.shape == b.shape and a.tobytes() == b.tobytes()
    if isinstance(a, dict):
        return isinstance(b, dict) and a.keys() == b.keys() and all(same(a[key], b[key]) for key in a)
    return type(a) is type(b) and a == b


def first_difference(a, b):
    at = next((i for i, (x, y) in enumerate(zip(a, b)) if x != y), min(len(a), len(b)))
    return {"at": at, "server": a[max(0, at - 160):at + 80], "direct": b[max(0, at - 160):at + 80]}


def listen(env):
    """Keeps the server's lines as they come."""
    lines, get = [], env.client._replies.get

    def kept(*args, **options):
        line = get(*args, **options)
        lines[:] = [line.decode().rstrip("\n")] if isinstance(line, bytes) else []
        return line

    env.client._replies.get = kept
    return lines


def without_head(line):
    """The reply without type and id."""
    return "{" + line[line.index('"tick":'):]


def compare(place, mode, seed, steps, **options):
    """One run down both ways. Returns a row with `difference` if there is one."""
    settings = {"action_mode": mode, "end_on_collision": False, **options}
    server, direct = JunctionEnv(place=place, **settings), JunctionEnv(place=place, direct=True, hashes=True, **settings)
    row = {"place": place["id"], "seed": seed, "mode": mode, "telling": {key: value for key, value in place.items() if key not in ("id", "traffic")},
           "steps": 0, "bytes": 0}
    server._ensure_client()
    lines = listen(server)

    def differ(what, a, b):
        row["difference"] = {"step": row["steps"], "what": what, **(first_difference(a, b) if isinstance(a, str) else {"server": repr(a)[:300], "direct": repr(b)[:300]})}
        return row

    try:
        said = []
        for env in (server, direct):
            try:
                said.append(env.reset(seed=seed))
            except JunctionPortError as error:
                said.append(str(error).split(" (server stderr")[0])
        if isinstance(said[0], str) or isinstance(said[1], str):
            return {**row, "failed": said[0]} if said[0] == said[1] else differ("reset failure", str(said[0])[:2000], str(said[1])[:2000])
        text = direct._drive.reply()
        ours = text[text.index('"obs":'):-1]
        if f'{ours},"action_space":' not in lines[0]:
            theirs = lines[0]
            return differ("reset observation", theirs[theirs.rindex('"obs":'):], ours)
        if server._map != direct._map:
            return differ("map", server._map, direct._map)
        act, incidents, ends = driver(mode, seed), Counter(), None
        obs = said[0][0]
        for step in range(steps + 1):
            if step:
                action = act(step, obs)
                said = [env.step(action) for env in (server, direct)]
                obs = said[0][0]
                row["steps"] = step
                a, b = without_head(lines[0]), direct._drive.reply()
                row["bytes"] += len(b)
                if a != b:
                    return differ("reply", a, b)
                incidents.update(kind for kind in INCIDENTS if said[0][4][kind])
                incidents.update(["lane_change_request"] if said[0][4]["applied"]["lane_change_request"] else [])
            for name in said[0][0]:
                if not same(said[0][0][name], said[1][0][name]):
                    return differ(f"array {name}", said[0][0][name].tolist(), said[1][0][name].tolist())
            infos = [{key: value for key, value in one[-1].items() if key != "episode_id"} for one in said]
            if not same(infos[0], infos[1]) or [*said[0][1:-1]] != [*said[1][1:-1]]:
                return differ("info, reward or end", str(said[0][1:]), str(said[1][1:]))
            if step and (said[0][2] or said[0][3]):
                ends = infos[0]["end_reason"]
                row["frames_sha256"] = infos[0]["episode_hashes"]["frames_sha256"][:16]
                break
        return {**row, "incidents": dict(incidents), "end": ends}
    finally:
        server.close()
        direct.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("ids", nargs="*")
    parser.add_argument("--steps", type=int, default=600)
    parser.add_argument("--seeds", default="1,2,3")
    parser.add_argument("--modes", default=",".join(ACTION_MODES))
    parser.add_argument("--part", default="0/1", help="I/N: every N-th run from the I-th on, for several processes")
    parser.add_argument("--place", default="{}", help="more place fields, as JSON")
    args = parser.parse_args()
    env = JunctionEnv(place={"id": "place-chicago-pilsen"})
    env._ensure_client()
    places = [place for place in env._request({"type": "describe"})["places"] if not args.ids or place["id"] in args.ids]
    env.close()
    runs = [(place, int(seed), mode) for seed in args.seeds.split(",") for place in places for mode in args.modes.split(",")]
    part, parts = map(int, args.part.split("/"))
    different = 0
    for at in range(part, len(runs), parts):
        place, seed, mode = runs[at]
        # Which telling: another one for every seed, place and mode.
        telling = dict(TELLING[(at + at // len(ACTION_MODES)) % len(TELLING)])
        if at % 7 == 0:
            telling["range_sensors"] = [LIDAR]
        row = compare({**place, **telling, **json.loads(args.place)}, mode, seed, args.steps)
        different += "difference" in row
        print(json.dumps(row), flush=True)
    sys.exit(1 if different else 0)


if __name__ == "__main__":
    main()
