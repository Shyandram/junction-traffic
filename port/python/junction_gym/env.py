"""Gymnasium environment over the junction-av-v1 stdio server (spec §5.10, plan Task 6)."""
from __future__ import annotations

import json
import math
import os
import shutil
import warnings
from pathlib import Path

import gymnasium as gym
import numpy as np
from gymnasium import spaces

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
# Plan call, assumed: FASTER and SLOWER move the held cap by 1 m/s.
CAP_STEP_MPS = 1.0
# Plan call, assumed: the continuous action's upper bound on the speed cap.
CONTINUOUS_CAP_MAX_MPS = 40.0
DEFAULT_REWARD_WEIGHTS = {"progress_m": 1.0}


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

    def __init__(self, scenario_id: str, action_level: str = "L0", obs_preset: str = "kinematics", radius_m: float = 100,
                 max_objects: int = 64, action_mode: str = "discrete", reward_weights: dict | None = None,
                 node: str | None = None, timeout_s: float = 30):
        super().__init__()
        if action_level != "L0":
            raise ValueError(f"P1 serves action_level L0 only, not {action_level}")
        if obs_preset != "kinematics":
            raise ValueError(f"unknown obs_preset {obs_preset}")
        if action_mode not in ("discrete", "continuous"):
            raise ValueError(f"unknown action_mode {action_mode}")
        self.scenario_id, self.action_level, self.action_mode = scenario_id, action_level, action_mode
        self.radius_m, self.max_objects, self.timeout_s = radius_m, int(max_objects), timeout_s
        self.reward_weights = dict(DEFAULT_REWARD_WEIGHTS if reward_weights is None else reward_weights)
        self.node = node or default_node()
        if not self.node:
            raise ValueError("no Node binary: pass node= or set JUNCTION_NODE")
        k, f_e, f_o = self.max_objects, len(EGO_FEATURES), len(OBJECT_FEATURES)
        self.observation_space = spaces.Dict({
            "ego": spaces.Box(-np.inf, np.inf, shape=(f_e,), dtype=np.float32),
            "objects": spaces.Box(-np.inf, np.inf, shape=(k, f_o), dtype=np.float32),
            "objects_mask": spaces.MultiBinary(k),
        })
        if action_mode == "discrete":
            self.action_space = spaces.Discrete(len(ACTION_NAMES))
        else:
            self.action_space = spaces.Box(0.0, CONTINUOUS_CAP_MAX_MPS, shape=(1,), dtype=np.float32)
        self.client: Client | None = None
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
        for index, item in enumerate(raw.get("objects", [])[:self.max_objects]):
            relative = item["relative"]
            objects[index] = [relative["position_m"][0], relative["position_m"][1], relative["velocity_mps"][0],
                              relative["velocity_mps"][1], item["length_m"], item["width_m"], relative["yaw_rad"],
                              *_one_hot(item["type"])]
            mask[index] = 1
        return {"ego": ego, "objects": objects, "objects_mask": mask}

    def _remember(self, raw: dict):
        self._raw = raw
        route = raw.get("route")
        if route and route.get("cruise_speed_mps") is not None:
            self.cruise_speed_mps = float(route["cruise_speed_mps"])

    # -- actions --------------------------------------------------------------------------------------------------
    def _lane_option(self, side: str):
        """The lane_change_options entry whose target lane centre lies on `side` of the ego (ego frame), nearest first."""
        route, ego = (self._raw or {}).get("route"), (self._raw or {}).get("ego")
        options = (route or {}).get("lane_change_options") or []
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
            ego = (self._raw or {}).get("ego")
            base = self._held_cap if self._held_cap is not None else (math.hypot(*ego["velocity_mps"][:2]) if ego else 0.0)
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
            payload["lane_change_zone_id"] = zone
        return payload, note

    # -- gymnasium API ---------------------------------------------------------------------------------------------
    def reset(self, *, seed: int | None = None, options: dict | None = None):
        super().reset(seed=seed)
        # Spec §5.10: every episode's seed goes into info. Without one, the next draw from the seeded np_random, within the
        # dev split only (spec §6.2: never tune on test).
        low, high = SPLITS["dev"]["seeds"]
        server_seed = int(seed) if seed is not None else int(self.np_random.integers(low, high + 1))
        test_low, test_high = SPLITS["test"]["seeds"]
        if test_low <= server_seed <= test_high:
            warnings.warn(f"seed {server_seed} is in the test split {SPLITS['test']['seeds']}; spec §6.2 reserves it for "
                          "scoring, not tuning", UserWarning, stacklevel=2)
        self._ensure_client()
        reply = self._request({"type": "reset", "scenario_id": self.scenario_id, "seed": server_seed,
                               "action_level": self.action_level,
                               "options": {"radius_m": self.radius_m, "max_objects": self.max_objects}})
        self._map = reply["map"]
        self._tick = reply["tick"]
        self._held_cap = None
        self.cruise_speed_mps = None
        self._remember(reply["obs"])
        info = {"seed": server_seed, "tick": reply["tick"], "world_tick": reply["world_tick"],
                "episode_id": reply["episode_id"], "scenario_sha256": reply["scenario_sha256"]}
        return self._observation(reply["obs"]), info

    def step(self, action):
        if self.client is None:
            raise JunctionPortError("protocol", "step before reset (or after the server was lost)")
        payload, note = self._l0_action(action)
        reply = self._request({"type": "step", "tick": self._tick + 1, "action": payload})
        self._tick = reply["tick"]
        self._remember(reply["obs"])
        terms = reply["reward_terms"]
        # Training-only reward (spec §5.10): benchmark scores never use it.
        reward = float(sum(weight * terms.get(name, 0.0) for name, weight in self.reward_weights.items()))
        info = {"reward_terms": terms, "events": reply["events"], "applied": reply["applied"],
                "end_reason": reply["end_reason"], "end_detail": reply.get("end_detail"), "tick": reply["tick"],
                "world_tick": reply["world_tick"]}
        if note:
            info["action_note"] = note
        if "episode_hashes" in reply:
            info["episode_hashes"] = reply["episode_hashes"]
        return self._observation(reply["obs"]), reward, bool(reply["terminated"]), bool(reply["truncated"]), info

    def render(self):
        return None

    def close(self):
        if self.client is not None:
            self.client.close()
            self.client = None
        super().close()


def make(scenario_id: str, action_level: str = "L0", obs_preset: str = "kinematics", radius_m: float = 100,
         max_objects: int = 64, action_mode: str = "discrete", reward_weights: dict | None = None,
         node: str | None = None) -> JunctionEnv:
    return JunctionEnv(scenario_id, action_level=action_level, obs_preset=obs_preset, radius_m=radius_m,
                       max_objects=max_objects, action_mode=action_mode, reward_weights=reward_weights, node=node)
