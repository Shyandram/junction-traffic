#!/usr/bin/env python3
"""A simple reference driver: it sees only the observation arrays and drives through the pedals. Needs gymnasium and numpy.

    JUNCTION_CORE_CLI=<junction_core_cli> [JUNCTION_NODE=<node 24>] python3 port/python/examples/drive_observed.py \
        [PLACE_ID] [--traffic quiet] [--seed 3]

It follows the route, keeps to the speed limit, follows the vehicle ahead, and stops at red lights and stop signs.
It does not give way to anyone, does not change lanes and does not look for people on crossings.
Every number below is a choice of this driver (assumed), not a rule and not a pass mark.
"""
import argparse
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import junction_gym  # noqa: E402
from junction_gym.env import (INCIDENTS, JUNCTION_FEATURES, LEADER_FEATURES, LIGHT_FEATURES, OWN_FEATURES,  # noqa: E402
                              SPEED_LIMIT_FEATURES, STOP_LINE_FEATURES)

ROUTE_STEP_M = 5.0
WHEELBASE_M = 2.7
ACCELERATION_MPS2, BRAKING_MPS2 = 1.5, 2.0  # intelligent driver model
HEADWAY_S, GAP_M = 1.5, 2.0
STOP_GAP_M = 1.0  # how far short of a line it aims to stand
TURN_SIDE_MPS2 = 2.0
FULL_THROTTLE_MPS2, FULL_BRAKE_MPS2 = 3.5, 7.0


def field(obs, array, features, name):
    return float(obs[array][features.index(name)])


class ObservedDriver:
    def __init__(self):
        self.stood = False  # at the stop sign ahead
        self.last_junction_m = 0.0

    def _idm(self, speed, wanted, gap=None, other=0.0, keep=GAP_M):
        free = 1.0 - (speed / max(wanted, 0.1)) ** 4
        if gap is not None:
            asked = keep + max(0.0, speed * HEADWAY_S + speed * (speed - other) / (2 * math.sqrt(ACCELERATION_MPS2 * BRAKING_MPS2)))
            if keep < GAP_M:  # a line, not a vehicle: no headway to keep from it
                asked = keep + speed * speed / (2 * BRAKING_MPS2)
            free -= (asked / max(gap, 0.1)) ** 2
        return ACCELERATION_MPS2 * free

    def act(self, obs):
        speed = field(obs, "own", OWN_FEATURES, "speed_mps")
        points = obs["route"][obs["route_mask"] == 1]
        wanted = field(obs, "speed_limit", SPEED_LIMIT_FEATURES, "limit_mps") or 8.0
        # Slow for bends: the radius over each pair of route segments, reached with comfortable braking.
        for index in range(1, len(points) - 1):
            a, b = points[index] - points[index - 1], points[index + 1] - points[index]
            turned = abs(math.atan2(a[0] * b[1] - a[1] * b[0], float(np.dot(a, b))))
            if turned > 0.05:
                bend = math.sqrt(TURN_SIDE_MPS2 * ROUTE_STEP_M / turned)
                wanted = min(wanted, math.sqrt(bend ** 2 + 2 * BRAKING_MPS2 * ROUTE_STEP_M * (index - 1)))
        wishes = [self._idm(speed, wanted)]
        if field(obs, "leader", LEADER_FEATURES, "present"):
            wishes.append(self._idm(speed, wanted, field(obs, "leader", LEADER_FEATURES, "gap_m"),
                                    field(obs, "leader", LEADER_FEATURES, "speed_mps")))
        stops = []
        if field(obs, "light", LIGHT_FEATURES, "present"):
            distance = field(obs, "light", LIGHT_FEATURES, "distance_m")
            if field(obs, "stop_line", STOP_LINE_FEATURES, "present"):
                distance = min(distance, field(obs, "stop_line", STOP_LINE_FEATURES, "distance_m"))
            red = field(obs, "light", LIGHT_FEATURES, "red")
            yellow = field(obs, "light", LIGHT_FEATURES, "yellow") and distance > speed * speed / (2 * 3.0)
            if distance > 0.1 and (red or yellow):
                stops.append(distance)
        junction_m = field(obs, "junction", JUNCTION_FEATURES, "distance_m")
        stop_sign = field(obs, "junction", JUNCTION_FEATURES, "present") and not field(obs, "junction", JUNCTION_FEATURES, "inside") \
            and field(obs, "junction", JUNCTION_FEATURES, "must_stop")
        flashing = field(obs, "light", LIGHT_FEATURES, "flashing_red") and field(obs, "light", LIGHT_FEATURES, "distance_m") > 0.1
        if junction_m > self.last_junction_m + 2 or not (stop_sign or flashing):
            self.stood = False  # another junction
        self.last_junction_m = junction_m
        if stop_sign or flashing:
            # The core counts a stop by the start of the path through the junction, not by the painted line.
            distance = junction_m if stop_sign else field(obs, "light", LIGHT_FEATURES, "distance_m")
            if speed < 0.1 and distance < 2.5:
                self.stood = True
            if not self.stood:
                stops.append(distance)
        wishes += [self._idm(speed, wanted, distance, keep=STOP_GAP_M) for distance in stops]
        wish = min(wishes)

        steer = 0.0
        if len(points) > 1:
            ahead = max(4.0, speed)
            along = min(ahead / ROUTE_STEP_M, len(points) - 1.0)
            low = min(int(along), len(points) - 2)
            x, y = points[low] + (points[low + 1] - points[low]) * (along - low)
            steer = math.atan(2 * WHEELBASE_M * y / max(x * x + y * y, 1.0))
        throttle = max(0.0, min(1.0, (wish + 0.2) / FULL_THROTTLE_MPS2)) if wish > -0.2 else 0.0
        brake = max(0.0, min(1.0, -wish / FULL_BRAKE_MPS2)) if wish < -0.2 else 0.0
        if stops and speed < 0.3 and min(stops) < 2.5:
            throttle, brake = 0.0, 0.5
        return np.array([max(-0.7, min(0.7, steer)), throttle, brake], dtype=np.float32)


def drive(env, seed=None):
    """One episode; returns what happened."""
    obs, info = env.reset(seed=seed)
    driver, counts = ObservedDriver(), dict.fromkeys(INCIDENTS, 0)
    found, beyond, ticks, unjudged = [], 0.0, 0, 0
    while True:
        obs, _, terminated, truncated, info = env.step(driver.act(obs))
        ticks += 1
        beyond = max(beyond, field(obs, "own", OWN_FEATURES, "beyond_road_m"))
        unjudged += not info["on_route"]
        for row in info["incidents"]:
            counts[row["type"]] += 1
            found.append((ticks, row))
        if terminated or truncated:
            return {"end": info["end_reason"], "detail": info.get("end_detail"), "seconds": ticks * 0.1, "incidents": counts,
                    "found": found, "max_beyond_road_m": beyond, "off_route_steps": unjudged,
                    "hashes": info.get("episode_hashes"), "remaining_m": ((info.get("obs") or {}).get("ego") or {}).get("remaining_route_m")}


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("place", nargs="?", default="place-chicago-pilsen")
    parser.add_argument("--traffic", default="quiet")
    parser.add_argument("--seed", type=int, default=3)
    args = parser.parse_args()
    env = junction_gym.make(action_mode="pedals", place={"id": args.place, "traffic": args.traffic, "visibility": True})
    try:
        result = drive(env, args.seed)
    finally:
        env.close()
    print(f"{args.place} traffic={args.traffic} seed={args.seed}: {result['end']} after {result['seconds']:.1f} s")
    print("  incidents:", " ".join(f"{kind}={count}" for kind, count in result["incidents"].items()),
          f"| furthest off the road {result['max_beyond_road_m']:.2f} m | steps off route {result['off_route_steps']}")
    for tick, row in result["found"]:
        print(f"  t={tick * 0.1:6.1f} s  {row['type']}  {row}")
    if result["detail"]:
        print("  ", result["detail"])
    return 0 if result["end"] == "goal_reached" else 1


if __name__ == "__main__":
    sys.exit(main())
