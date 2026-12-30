"""Gymnasium environment over the junction-av-v1 stdio server (spec §5.10, plan Task 6)."""
from __future__ import annotations

import json
import math
import os
import shutil
import warnings
from collections import UserDict
from pathlib import Path

import gymnasium as gym
import numpy as np
from gymnasium import spaces

from . import direct as core
from .cameras import Cameras
from .client import Client, JunctionPortError

PROTOCOL_VERSION = "1.0"
SERVER_PATH = Path(__file__).resolve().parents[2] / "server.mjs"
# Spec §6.2: dev and test seed ranges (inclusive). Unseeded resets stay in dev; test seeds are for scoring, not tuning.
SPLITS = json.loads((Path(__file__).resolve().parents[2] / "suite" / "splits.json").read_text(encoding="utf-8"))

# Spec §5.3 object types. A core type outside this list (the corridor's own classes, mapped in G1) gets an all-zero one-hot.
SPEC_TYPES = ("car", "motorcycle", "bicycle", "heavy_vehicle", "articulated_vehicle", "pedestrian", "rider", "object")
_KINEMATICS = ("x", "y", "vx", "vy", "length", "width", "yaw")
_TYPE_FEATURES = tuple(f"type_{name}" for name in SPEC_TYPES)
# Ego: world ENU position and velocity (m, m/s), size (m), yaw (rad), type one-hot.
EGO_FEATURES = _KINEMATICS + _TYPE_FEATURES
# Objects: position and velocity relative to the ego in the ego frame (x forward, y left), size, yaw relative to the ego.
OBJECT_FEATURES = _KINEMATICS + _TYPE_FEATURES

FASTER, SLOWER, IDLE, LANE_LEFT, LANE_RIGHT = range(5)
ACTION_NAMES = ("FASTER", "SLOWER", "IDLE", "LANE_LEFT", "LANE_RIGHT")
# Assumed: a place reset imports the map and runs the traffic up to the car's entry, longer than a template reset.
PLACE_TIMEOUT_S = 300
# Plan call, assumed: FASTER and SLOWER move the held cap by 1 m/s.
CAP_STEP_MPS = 1.0
# Plan call, assumed: the continuous action's upper bound on the speed cap.
CONTINUOUS_CAP_MAX_MPS = 40.0
DEFAULT_REWARD_WEIGHTS = {"progress_m": 1.0}

# The ways to act (action_mode). "discrete" and "continuous" set a speed cap: the core still follows and stops.
ACTION_MODES = ("discrete", "continuous", "target_speed", "acceleration", "acceleration_lateral", "pedals")
PLACE_ONLY_MODES = ACTION_MODES[2:]
# ASSUMED bounds of the action spaces. The core holds braking to what the car can do; above, it takes any acceleration, so the
# upper bound is the acceleration of its own car (native/core/world/profile.h). The core holds a lateral target inside the lane.
TARGET_SPEED_MAX_MPS = 40.0
ACCELERATION_MIN_MPS2, ACCELERATION_MAX_MPS2 = -8.0, 2.4
LATERAL_MAX_M = 2.0
KEEP_LANE, CHANGE_LEFT, CHANGE_RIGHT = range(3)

# Observation arrays of a real place. A quantity that is not there is all zeros with its first number, "present", 0.
ROUTE_POINTS = 21  # the server's points every 5 m from beside the car to 100 m ahead (port/place-observation.mjs)
LIGHT_STATES = ("red", "yellow", "green", "flashing_red", "flashing_yellow")
CONTROLS = ("signal", "stop", "all_way_stop", "yield", "unsignalized", "none")
TURNS = ("straight", "left", "right", "u_turn")
STOP_LINE_FEATURES = ("present", "distance_m")
LIGHT_FEATURES = ("present", "distance_m", *LIGHT_STATES)
SPEED_LIMIT_FEATURES = ("present", "limit_mps", "from_map", "next_present", "next_distance_m", "next_limit_mps")
LEADER_FEATURES = ("present", "gap_m", "speed_mps")
JUNCTION_FEATURES = ("present", "distance_m", "inside", *(f"control_{name}" for name in CONTROLS),
                     *(f"turn_{name}" for name in TURNS), "gives_way", "has_priority", "must_stop")
LANE_CHANGE_FEATURES = ("left", "right")  # 1: the core would take a change to that side now
OWN_FEATURES = ("speed_mps", "steer_rad", "lateral_offset_m", "on_route", "beyond_road_m")
PLACE_FEATURES = {"stop_line": STOP_LINE_FEATURES, "light": LIGHT_FEATURES, "speed_limit": SPEED_LIMIT_FEATURES,
                  "leader": LEADER_FEATURES, "junction": JUNCTION_FEATURES, "lane_change": LANE_CHANGE_FEATURES, "own": OWN_FEATURES}

# info of a real place: one flag per kind of incident, set on the step it happens (port/place-observation.mjs).
INCIDENTS = ("collision", "red_light", "stop_sign", "right_of_way", "off_road")


def _one_hot(kind: str) -> list[float]:
    return [1.0 if kind == name else 0.0 for name in SPEC_TYPES]


def _nearest_point(polyline, point):
    """Nearest point on a polyline (2D) to `point`."""
    best, best_distance = None, math.inf
    for (ax, ay, *_), (bx, by, *_) in zip(polyline, polyline[1:]):
        dx, dy = bx - ax, by - ay
        length2 = dx * dx + dy * dy
        t = 0.0 if length2 == 0 else max(0.0, min(1.0, ((point[0] - ax) * dx + (point[1] - ay) * dy) / length2))
        candidate = (ax + t * dx, ay + t * dy)
        distance = math.hypot(candidate[0] - point[0], candidate[1] - point[1])
        if distance < best_distance:
            best, best_distance = candidate, distance
    return best


def default_node() -> str | None:
    return os.environ.get("JUNCTION_NODE") or shutil.which("node")


class JunctionEnv(gym.Env):
    metadata = {"render_modes": []}

    def __init__(self, scenario_id: str | None = None, action_level: str = "L0", obs_preset: str = "kinematics", radius_m: float = 100,
                 max_objects: int = 64, action_mode: str = "discrete", reward_weights: dict | None = None,
                 node: str | None = None, timeout_s: float = 30, place: dict | None = None,
                 end_on_collision: bool = True, unseen: str = "omit", raw_obs: bool = True, direct: bool = False,
                 hashes: bool = False, cameras: list[dict] | None = None, camera_options: dict | None = None,
                 prepared: str | os.PathLike | None = None):
        """direct: a real place with the traffic core in this process instead of behind Node (direct.py), with the same results;
        hashes: hash its frames, as the server always does;
        prepared: a directory that port/drive-package.mjs wrote (with direct): no Node is needed. It holds one place with one seed;
        `place` may be left out, and anything else than what it holds is refused. Without a seed every reset is of the one it holds.
        Or a file that port/place-kit.mjs wrote: one place, traffic, pedestrians and duration, with any seed, entry, exit and telling."""
        super().__init__()
        # Pictures from the car (cameras.py, port/README.md): info["pictures"][name], info["picture_times_ns"]. C++ backend only.
        self.cameras = Cameras(cameras, node=node, **(camera_options or {})) if cameras else None
        self._prepared = self._stored = None
        if prepared is not None:
            if not direct:
                raise ValueError("prepared is for direct=True")
            if cameras and not (node or default_node()):
                raise ValueError("cameras need Node and a browser, at a prepared place too: pass node= or set JUNCTION_NODE, or leave cameras out")
            if os.path.isfile(prepared):
                self._stored = core.Stored(prepared)
                if scenario_id is None:
                    place = {**self._stored.place, **(place or {})}
            else:
                self._prepared = core.Prepared(prepared)
            if self._prepared is not None and scenario_id is None:
                if place is not None:
                    self._prepared.require(place)
                place = self._prepared.place
        # A real place (port/place.mjs) instead of a suite scenario; reset(seed=) sets place["seed"]. C++ backend only.
        if (scenario_id is None) == (place is None):
            raise ValueError("give either scenario_id or place")
        self.place = None if place is None else dict(place)
        if place is not None:
            timeout_s = max(timeout_s, PLACE_TIMEOUT_S)
        # "pedals" may be named as the action level or the mode.
        if action_level == "pedals" and action_mode in ("discrete", "pedals"):
            action_mode = "pedals"
        elif action_mode == "pedals":
            action_level = "pedals"
        # "pedals" (a real place only): the action is [steer_rad, throttle, brake].
        if action_level != "L0" and not (action_level == "pedals" and place is not None):
            raise ValueError(f"action_level is L0, or pedals at a real place, not {action_level}")
        if obs_preset != "kinematics":
            raise ValueError(f"unknown obs_preset {obs_preset}")
        if action_mode not in ACTION_MODES:
            raise ValueError(f"unknown action_mode {action_mode}; one of {ACTION_MODES}")
        if place is None and action_mode in PLACE_ONLY_MODES:
            raise ValueError(f"action_mode {action_mode} is for a real place")
        if (action_level == "pedals") != (action_mode == "pedals"):
            raise ValueError("action_level pedals takes no other action_mode")
        if unseen not in ("omit", "mark"):
            raise ValueError(f'unseen is "omit" or "mark", not {unseen}')
        self.end_on_collision, self.unseen, self.raw_obs = bool(end_on_collision), unseen, bool(raw_obs)
        self._seeded = False
        self.scenario_id, self.action_level, self.action_mode = scenario_id, action_level, action_mode
        self.radius_m, self.max_objects, self.timeout_s = radius_m, int(max_objects), timeout_s
        self.reward_weights = dict(DEFAULT_REWARD_WEIGHTS if reward_weights is None else reward_weights)
        if direct and place is None:
            raise ValueError("direct is for a real place")
        self.direct, self.hashes = bool(direct), bool(hashes)
        self.node = node or default_node()
        if not self.node and self._prepared is None and self._stored is None:
            raise ValueError("no Node binary: pass node= or set JUNCTION_NODE")
        k, f_e, f_o = self.max_objects, len(EGO_FEATURES), len(OBJECT_FEATURES)
        box = lambda *shape: spaces.Box(-np.inf, np.inf, shape=shape, dtype=np.float32)
        arrays = {"ego": box(f_e), "objects": box(k, f_o), "objects_mask": spaces.MultiBinary(k)}
        if place is not None:
            arrays.update({name: box(len(features)) for name, features in PLACE_FEATURES.items()})
            arrays.update(objects_visible=spaces.MultiBinary(k), route=box(ROUTE_POINTS, 2),
                          route_mask=spaces.MultiBinary(ROUTE_POINTS))
        self.observation_space = spaces.Dict(arrays)
        number = lambda low, high: spaces.Box(np.float32(low), np.float32(high), shape=(1,), dtype=np.float32)
        if action_mode == "pedals":
            self.action_space = spaces.Box(np.array([-0.7, 0.0, 0.0], dtype=np.float32), np.array([0.7, 1.0, 1.0], dtype=np.float32))
        elif action_mode == "discrete":
            self.action_space = spaces.Discrete(len(ACTION_NAMES))
        elif action_mode == "continuous":
            self.action_space = number(0.0, CONTINUOUS_CAP_MAX_MPS)
        elif action_mode == "target_speed":
            self.action_space = number(0.0, TARGET_SPEED_MAX_MPS)
        elif action_mode == "acceleration":
            self.action_space = number(ACCELERATION_MIN_MPS2, ACCELERATION_MAX_MPS2)
        else:
            self.action_space = spaces.Dict({"acceleration": number(ACCELERATION_MIN_MPS2, ACCELERATION_MAX_MPS2),
                                             "lateral": number(-LATERAL_MAX_M, LATERAL_MAX_M), "lane_change": spaces.Discrete(3)})
        self.client: Client | None = None
        # The direct path: the place made ready, the drive in it, and the arrays the drive writes.
        self._packages: core.Packages | core.Stored | None = None
        self._package = self._packaged = self._reset_reply = None
        self._drive: core.Drive | None = None
        self._arrays: dict | None = None
        self._episodes = 0
        self._next_id = 0
        self._tick = 0
        self._held_cap: float | None = None
        self._raw = None
        self._map = None
        self.cruise_speed_mps: float | None = None

    # -- protocol -----------------------------------------------------------------------------------------------
    def _request(self, message: dict) -> dict:
        self._next_id += 1
        try:
            reply = self.client.request({**message, "id": self._next_id})
        except JunctionPortError:
            # A dead or session-ended server is dropped, so the next reset() spawns a new one.
            if not self.client.alive:
                self.client.close()
                self.client = None
            raise
        if reply.get("type") == "error":
            raise JunctionPortError(reply.get("code", "protocol"), reply.get("message", ""))
        return reply

    def _ensure_client(self):
        if self.client is not None:
            return
        self.client = Client(self.node, str(SERVER_PATH), timeout_s=self.timeout_s, env=dict(os.environ))
        reply = self._request({"type": "hello", "protocol_version": PROTOCOL_VERSION, "client": "junction_gym/0.1.0"})
        if reply.get("type") != "hello_ok":
            raise JunctionPortError("protocol", f"expected hello_ok, got {reply.get('type')}")

    # -- observation ----------------------------------------------------------------------------------------------
    def _observation(self, raw: dict) -> dict:
        ego = np.zeros(len(EGO_FEATURES), dtype=np.float32)
        row = raw.get("ego")
        if row:
            ego[:] = [row["position_m"][0], row["position_m"][1], row["velocity_mps"][0], row["velocity_mps"][1],
                      row["length_m"], row["width_m"], row["yaw_rad"], *_one_hot(row["type"])]
        objects = np.zeros((self.max_objects, len(OBJECT_FEATURES)), dtype=np.float32)
        mask = np.zeros(self.max_objects, dtype=np.int8)
        seen = np.zeros(self.max_objects, dtype=np.int8)
        rows = raw.get("objects", [])
        if self.unseen == "omit":
            rows = [item for item in rows if item.get("visible", True)]
        for index, item in enumerate(rows[:self.max_objects]):
            relative = item["relative"]
            # A walker has no size in the core's frame: 0 0.
            objects[index] = [relative["position_m"][0], relative["position_m"][1], relative["velocity_mps"][0],
                              relative["velocity_mps"][1], item.get("length_m", 0.0), item.get("width_m", 0.0), relative["yaw_rad"],
                              *_one_hot(item["type"])]
            mask[index] = 1
            seen[index] = item.get("visible", True)
        arrays = {"ego": ego, "objects": objects, "objects_mask": mask}
        if self.place is not None:
            arrays.update(objects_visible=seen, **self._place_arrays(raw))
        return arrays

    def _place_arrays(self, raw: dict) -> dict:
        """What the car may know of its road, from the server's observation (design 2026-12-25 §3)."""
        out = {name: np.zeros(len(features), dtype=np.float32) for name, features in PLACE_FEATURES.items()}
        points = np.zeros((ROUTE_POINTS, 2), dtype=np.float32)
        point_mask = np.zeros(ROUTE_POINTS, dtype=np.int8)
        out.update(route=points, route_mask=point_mask)
        ego, route = raw.get("ego"), raw.get("route")
        if ego:
            off = ego.get("off_road") or {}
            out["own"][:] = [ego["speed_mps"], ego.get("steer_rad", 0.0), ego.get("lateral_offset_m", 0.0),
                             ego.get("on_route", True), off.get("beyond_edge_m", 0.0)]
        if not route:
            return out
        for index, point in enumerate(route.get("points_ahead_m", [])[:ROUTE_POINTS]):
            points[index] = point
            point_mask[index] = 1
        if line := route.get("stop_line"):
            out["stop_line"][:] = [1, line["distance_m"]]
        if light := route.get("signal"):
            state = str(light.get("state", "")).replace("red_yellow", "red")
            out["light"][:] = [1, light["distance_m"], *(state == name for name in LIGHT_STATES)]
        limit = route.get("speed_limit_mps")
        if limit is not None:
            ahead = route.get("speed_limits_ahead") or []
            out["speed_limit"][:] = [1, limit, route.get("speed_limit_basis") == "map",
                                     *([1, ahead[0]["distance_m"], ahead[0]["speed_limit_mps"]] if ahead else [0, 0, 0])]
        leader = route.get("leader")
        # The server names the vehicle ahead from the whole frame: it is told here only if the driver can see it.
        if leader and (not self.place.get("visibility") or
                       any(item["id"] == leader["id"] and item.get("visible", True) for item in raw.get("objects", []))):
            out["leader"][:] = [1, leader["gap_m"], leader["speed_mps"]]
        if junction := route.get("junction"):
            out["junction"][:] = [1, junction["distance_m"], junction["inside"],
                                  *(junction["control"] == name for name in CONTROLS),
                                  *(junction["turn"] == name for name in TURNS),
                                  junction.get("priority") == "yields", junction.get("priority") == "has", junction.get("must_stop", False)]
        for index, side in enumerate(LANE_CHANGE_FEATURES):
            out["lane_change"][index] = self._lane_option(side, raw)[0] is not None
        return out

    def _remember(self, raw: dict):
        self._raw = raw
        route = raw.get("route")
        if route and route.get("cruise_speed_mps") is not None:
            self.cruise_speed_mps = float(route["cruise_speed_mps"])

    # -- actions --------------------------------------------------------------------------------------------------
    def _lane_option(self, side: str, raw: dict | None = None):
        """The lane_change_options entry whose target lane centre lies on `side` of the ego (ego frame), nearest first.
        At a real place only one the core says it would take now."""
        if self._drive is not None:  # the library has looked already; it knows the zone
            state = self._drive.result.lane_side[side == "right"]
            return (side, None) if state == 0 else (None, "no lane_change_options" if state == 1 else f"no lane_change_options to the {side}")
        raw = self._raw if raw is None else raw
        route, ego = (raw or {}).get("route"), (raw or {}).get("ego")
        options = [o for o in (route or {}).get("lane_change_options") or [] if o.get("accepted", True)]
        if not options or not ego:
            return None, "no lane_change_options"
        lanes = {lane["id"]: lane for lane in self._map["lanes"]}
        x, y = ego["position_m"][0], ego["position_m"][1]
        yaw = ego["yaw_rad"]
        candidates = []
        for option in options:
            lane = lanes.get(option["target_lane_id"])
            if lane is None:
                continue
            px, py = _nearest_point(lane["centerline_m"], (x, y))
            left = -math.sin(yaw) * (px - x) + math.cos(yaw) * (py - y)
            if (left > 0) == (side == "left") and left != 0:
                candidates.append((abs(left), option["zone_id"]))
        if not candidates:
            return None, f"no lane_change_options to the {side}"
        return min(candidates)[1], None

    def _ego_velocity(self):
        if self._drive is not None:
            return self._drive.result.ego_speed_xy
        ego = (self._raw or {}).get("ego")
        return ego["velocity_mps"][:2] if ego else (0.0, 0.0)

    def _l0_action(self, action):
        note = None
        zone = None
        if self.action_mode == "continuous":
            value = float(np.clip(np.asarray(action, dtype=np.float64).reshape(-1)[0], 0.0, CONTINUOUS_CAP_MAX_MPS))
            return {"max_speed_mps": value}, None
        action = int(action)
        if not self.action_space.contains(action):
            raise ValueError(f"action {action} is outside Discrete({len(ACTION_NAMES)})")
        if action in (FASTER, SLOWER):
            base = self._held_cap if self._held_cap is not None else math.hypot(*self._ego_velocity())
            cap = base + (CAP_STEP_MPS if action == FASTER else -CAP_STEP_MPS)
            top = self.cruise_speed_mps if self.cruise_speed_mps is not None else CONTINUOUS_CAP_MAX_MPS
            self._held_cap = min(max(cap, 0.0), top)
        elif action in (LANE_LEFT, LANE_RIGHT):
            side = "left" if action == LANE_LEFT else "right"
            zone, why = self._lane_option(side)
            if zone is None:
                note = f"{ACTION_NAMES[action]}: {why}; sent IDLE"
        payload = {}
        if self._held_cap is not None:
            payload["max_speed_mps"] = self._held_cap
        if zone is not None:
            payload.update(self._change_to(zone))
        return payload, note

    def _change_to(self, zone: str) -> dict:
        return {"lane_change_zone_id": zone} if self._drive is None else {"lane_change_side": 1 if zone == "left" else 2}

    def _place_action(self, action):
        """The payload of one of the place-only action modes."""
        if self.action_mode == "pedals":
            return (None if action is None else dict(zip(("steer_rad", "throttle", "brake"), (float(v) for v in action)))), None
        space = self.action_space["acceleration"] if self.action_mode == "acceleration_lateral" else self.action_space
        number = lambda value, box: float(np.clip(np.asarray(value, dtype=np.float32).reshape(-1)[0], box.low[0], box.high[0]))
        if self.action_mode == "target_speed":
            return {"target_speed_mps": number(action, space)}, None
        if self.action_mode == "acceleration":
            return {"acceleration_mps2": number(action, space)}, None
        payload = {"acceleration_mps2": number(action["acceleration"], space)}
        note, zone = None, None
        change = int(action["lane_change"])
        if change != KEEP_LANE:
            zone, why = self._lane_option("left" if change == CHANGE_LEFT else "right")
            note = None if zone else f"lane change: {why}; lane kept"
        if zone:
            payload.update(self._change_to(zone))  # no lateral target with it: the change moves the car
        elif change == KEEP_LANE and (offset := number(action["lateral"], self.action_space["lateral"])):
            # While a target stands the core offers no lane change, so a change asked for drops it: the car comes back to the
            # middle and the change can be taken. 0 is left out for the same reason.
            payload["lateral_target_m"] = offset
        return payload, note

    # -- gymnasium API ---------------------------------------------------------------------------------------------
    def reset(self, *, seed: int | None = None, options: dict | None = None):
        super().reset(seed=seed)
        # Spec §5.10: every episode's seed goes into info. Without one, the next draw from the seeded np_random, within the
        # dev split only (spec §6.2: never tune on test).
        if self.place is not None:
            return self._reset_place(seed)
        low, high = SPLITS["dev"]["seeds"]
        server_seed = int(seed) if seed is not None else int(self.np_random.integers(low, high + 1))
        test_low, test_high = SPLITS["test"]["seeds"]
        if test_low <= server_seed <= test_high:
            warnings.warn(f"seed {server_seed} is in the test split {SPLITS['test']['seeds']}; spec §6.2 reserves it for "
                          "scoring, not tuning", UserWarning, stacklevel=2)
        self._ensure_client()
        reply = self._request({"type": "reset", "scenario_id": self.scenario_id, "seed": server_seed,
                               "action_level": self.action_level, "options": self._reset_options()})
        return self._started(reply, server_seed)

    def _reset_options(self) -> dict:
        return {"radius_m": self.radius_m, "max_objects": self.max_objects, **({"frames": True} if self.cameras else {})}

    def _reset_place(self, seed: int | None):
        place = dict(self.place)
        if seed is not None:
            place["seed"], self._seeded = int(seed), True
        elif self._prepared is None and (self._seeded or "seed" not in place):  # as for scenarios: draw from np_random, in the dev split
            low, high = SPLITS["dev"]["seeds"]
            place["seed"] = int(self.np_random.integers(low, high + 1))
        test_low, test_high = SPLITS["test"]["seeds"]
        if test_low <= place.get("seed", 1) <= test_high:
            warnings.warn(f"seed {place['seed']} is in the test split {SPLITS['test']['seeds']}; spec §6.2 reserves it for "
                          "scoring, not tuning", UserWarning, stacklevel=2)
        # Unseen vehicles are dropped after the server's cut to max_objects, so ask for more when they are to be left out.
        most = self.max_objects * (4 if place.get("visibility") and self.unseen == "omit" else 1)
        if self.direct:
            return self._reset_direct(place, most)
        self._ensure_client()
        reply = self._request({"type": "reset", "place": place, "action_level": self.action_level,
                               "options": {"radius_m": self.radius_m, "max_objects": most, "route_points": True,
                                           "end_on_collision": self.end_on_collision,
                                           **({"frames": True} if self.cameras else {})}})
        return self._started(reply, place.get("seed", 1))

    def _started(self, reply: dict, server_seed: int):
        self._map = reply["map"]
        self._tick = reply["tick"]
        self._held_cap = None
        self.cruise_speed_mps = None
        if "obs" in reply:
            self._remember(reply["obs"])
        info = {"seed": server_seed, "tick": reply["tick"], "world_tick": reply["world_tick"],
                "episode_id": reply["episode_id"], "scenario_sha256": reply["scenario_sha256"]}
        if self.place is not None:
            info.update(place=reply["place"], **self._incident_info(reply))
            if self.raw_obs:
                info["obs"] = UserDict(reply["obs"])
        if self.cameras is not None:
            info["cameras"] = self.cameras.open(reply["scene"] if self._drive is None else json.loads(self.scene()), self.place)
            info.update(self.cameras.draw(self._frame(reply)))
        return (self._observation(reply["obs"]) if self._drive is None else self._copied()), info

    # -- the direct path (direct.py) --------------------------------------------------------------------------------
    def _reset_direct(self, place: dict, most: int):
        self._prepare(place, most)
        self._drive.reset(self._arrays, omit_unseen=self.unseen == "omit")
        return self._started(self._first_reply(place), place.get("seed", 1))

    def _prepare(self, place: dict, most: int):
        """A drive at `place`, made ready by Node unless it is prepared, stored or the one of the last reset."""
        key = json.dumps(place, sort_keys=True)
        if self._drive is not None and key == self._packaged:
            return
        if self._prepared is not None:
            self._prepared.require(place)
            self._leave_place()
            directory = self._prepared.directory
        else:
            if self._packages is None:
                self._packages = self._stored or core.Packages(self.node, self.timeout_s)
            self._leave_place()
            self._package = self._packages.make(place)
            directory = self._package.name
        self._reset_reply = core.read_reset(directory)
        self._drive = core.Drive(directory, radius_m=self.radius_m, max_objects=most, pedals=self.action_mode == "pedals",
                                 end_on_collision=self.end_on_collision, route_points=True, hashes=self.hashes)
        self._packaged = key
        if self._arrays is None:
            self._arrays = {name: np.zeros(space.shape, dtype=space.dtype) for name, space in self.observation_space.items()}

    def _first_reply(self, place: dict) -> dict:
        self._episodes += 1
        return {**self._reset_reply, "place": dict(self._reset_reply["place"]), **self._direct_reply(), "judged": [],  # nothing yet
                "episode_id": f"place:{place.get('id', 'area')}@{place.get('seed', 1)}#{self._episodes}"}

    def _direct_reply(self) -> dict:
        """The server's reply to the last step, with the observation if raw_obs asks for it."""
        result = self._drive.result
        if self.raw_obs or result.more:
            reply = json.loads(self._drive.reply(obs=self.raw_obs))
        else:
            reply = core.told(result, self.action_mode == "pedals")
        if not math.isnan(result.cruise_speed_mps):
            self.cruise_speed_mps = result.cruise_speed_mps
        return reply

    def frame(self) -> str:
        """The core's whole frame at the current step, as JSON text (direct path only); for pictures, not for the driver."""
        return self._recorder().frame()

    def scene(self) -> str:
        """The core's scene record of this run, as JSON text (direct path only)."""
        return self._recorder().scene()

    def _recorder(self):
        if self._drive is None:
            raise JunctionPortError("unsupported", "frame() and scene() need direct=True and a reset")
        return self._drive

    def _copied(self) -> dict:
        return {name: array.copy() for name, array in self._arrays.items()}

    def _leave_place(self):
        if self._drive is not None:
            self._drive.close()
        if self._package is not None:
            self._package.cleanup()
        self._drive = self._package = self._packaged = None

    def _frame(self, reply: dict) -> dict:
        """The core's frame of this step, for the cameras."""
        return reply["frame"] if self._drive is None else json.loads(self.frame())

    def _incident_info(self, reply: dict) -> dict:
        """The same keys and types on every step, so that vector environments can stack them."""
        incidents = reply.get("incidents", [])
        kinds = {row["type"] for row in incidents}
        return {**{kind: kind in kinds for kind in INCIDENTS}, "incidents": tuple(incidents),
                "judged": tuple(reply.get("judged", ())), "on_route": self._on_route(reply)}

    def _on_route(self, reply: dict) -> bool:
        if self._drive is not None:
            return bool(self._drive.result.on_route)
        return bool((reply["obs"].get("ego") or {}).get("on_route", True))

    def step(self, action):
        if self.client is None and self._drive is None:
            raise JunctionPortError("protocol", "step before reset (or after the server was lost)")
        payload, note = self._payload(action)
        if self._drive is not None:
            self._drive.step(core.action_of(payload))
            reward, terminated, truncated, info = self._stepped(self._direct_reply(), note)
            return self._copied(), reward, terminated, truncated, info
        reply = self._request({"type": "step", "tick": self._tick + 1, "action": payload})
        self._remember(reply["obs"])
        reward, terminated, truncated, info = self._stepped(reply, note)
        return self._observation(reply["obs"]), reward, terminated, truncated, info

    def _payload(self, action):
        return self._place_action(action) if self.action_mode in PLACE_ONLY_MODES else self._l0_action(action)

    def _stepped(self, reply: dict, note: str | None):
        """Reward, terminated, truncated and info of a step's reply."""
        self._tick = reply["tick"]
        # JSON has 0 for 0.0, and vector environments would stack the others' progress with it as whole numbers.
        terms = {name: float(value) for name, value in reply["reward_terms"].items()}
        # Training-only reward (spec §5.10): benchmark scores never use it.
        reward = float(sum(weight * terms.get(name, 0.0) for name, weight in self.reward_weights.items()))
        info = {"reward_terms": terms, "events": reply["events"], "applied": reply["applied"],
                "end_reason": reply["end_reason"], "end_detail": reply.get("end_detail"), "tick": reply["tick"],
                "world_tick": reply["world_tick"]}
        if self.place is not None:
            info.update(self._incident_info(reply))
            # Not plain dicts: gymnasium's vector environments stack a dict key by key and fail on one that is sometimes None.
            info["applied"] = UserDict(reply["applied"])
            if self.raw_obs:
                info["obs"] = UserDict(reply["obs"])
        if self.cameras is not None:
            info.update(self.cameras.draw(self._frame(reply)))
        if note:
            info["action_note"] = note
        if "episode_hashes" in reply:
            info["episode_hashes"] = reply["episode_hashes"]
        return reward, bool(reply["terminated"]), bool(reply["truncated"]), info

    def render(self):
        return None

    def close(self):
        if self.client is not None:
            self.client.close()
            self.client = None
        if self.cameras is not None:
            self.cameras.close()
        self._leave_place()
        if self._packages is not None:
            self._packages.close()
            self._packages = None
        super().close()


def make(scenario_id: str | None = None, action_level: str = "L0", obs_preset: str = "kinematics", radius_m: float = 100,
         max_objects: int = 64, action_mode: str = "discrete", reward_weights: dict | None = None,
         node: str | None = None, place: dict | None = None, **options) -> JunctionEnv:
    return JunctionEnv(scenario_id, action_level=action_level, obs_preset=obs_preset, radius_m=radius_m,
                       max_objects=max_objects, action_mode=action_mode, reward_weights=reward_weights, node=node, place=place,
                       **options)
