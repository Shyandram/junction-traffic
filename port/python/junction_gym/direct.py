"""The traffic core in Python's own process: ctypes over junction_drive.so (native/drive/junction_drive.h).

``Drive`` is one car at one place. The numbers of a step come as a ``Result`` and as numpy arrays the library writes into; the same
JSON as the server's (port/server.mjs) is there on request. Making a place ready takes Node, once per place and seed: as it is needed
(``Packages``), or beforehand (port/drive-package.mjs), and then ``Prepared`` opens it without; or once per place for every seed
(port/place-kit.mjs), and then ``Stored`` makes it ready without.
"""
from __future__ import annotations

import ctypes
import hashlib
import json
import math
import os
import subprocess
import tempfile
import threading
from ctypes import POINTER, Structure, c_char_p, c_double, c_int32, c_int64, c_void_p
from pathlib import Path

import numpy as np

from .client import Client, JunctionPortError

ABI = 2
ROOT = Path(__file__).resolve().parents[3]
PACKAGER = ROOT / "port/drive-package.mjs"
END_REASONS = (None, "goal_reached", "ego_collision", "ego_blocked", "time_limit", "scenario_ended", "engine_error")
INCIDENT_BITS = {"collision": 1, "red_light": 2, "stop_sign": 4, "right_of_way": 8, "off_road": 16}
GIVEN = {"max_speed_mps": 1, "target_speed_mps": 2, "acceleration_mps2": 4, "lateral_target_m": 8, "steer_rad": 16, "throttle": 32, "brake": 64}


class Options(Structure):
    _fields_ = [("radius_m", c_double), ("max_objects", c_int32), ("pedals", c_int32), ("end_on_collision", c_int32),
                ("route_points", c_int32), ("hash", c_int32)]


class Action(Structure):
    _fields_ = [*((name, c_double) for name in GIVEN), ("lane_change_zone_id", c_char_p), ("given", c_int32), ("lane_change_side", c_int32)]


class Result(Structure):
    _fields_ = [("tick", c_int64), ("world_tick", c_int64), ("progress_m", c_double), ("ego_speed_xy", c_double * 2),
                ("cruise_speed_mps", c_double), ("requested_speed_cap_mps", c_double), ("requested_target_speed_mps", c_double),
                ("requested_acceleration_mps2", c_double), ("requested_lateral_offset_m", c_double), ("lateral_offset_m", c_double),
                ("pedals", c_double * 3), ("lateral_rate_limited", c_int32), ("end", c_int32), ("incidents", c_int32), ("on_route", c_int32),
                ("has_ego", c_int32), ("has_route", c_int32), ("lane_side", c_int32 * 2), ("more", c_int32)]


# Name, type and shape of each array; "objects" rows are the caller's choice. The order is that of jd_arrays.
_ARRAYS = (("ego", np.float32, (15,)), ("objects", np.float32, (None, 15)), ("objects_mask", np.int8, (None,)),
           ("objects_visible", np.int8, (None,)), ("route", np.float32, (21, 2)), ("route_mask", np.int8, (21,)),
           ("stop_line", np.float32, (2,)), ("light", np.float32, (7,)), ("speed_limit", np.float32, (6,)), ("leader", np.float32, (3,)),
           ("junction", np.float32, (16,)), ("lane_change", np.float32, (2,)), ("own", np.float32, (5,)))


class Arrays(Structure):
    _fields_ = [*((name, c_void_p) for name, _, _ in _ARRAYS), ("objects_rows", c_int32), ("omit_unseen", c_int32)]


def _arrays(arrays: dict, omit_unseen: bool) -> Arrays:
    """The addresses of `arrays`, each of the right type, shape and layout: the library writes there unchecked."""
    if set(arrays) != {name for name, _, _ in _ARRAYS}:
        raise ValueError(f"the arrays are {[name for name, _, _ in _ARRAYS]}, not {sorted(arrays)}")
    rows = len(arrays["objects_mask"])
    out = Arrays(objects_rows=rows, omit_unseen=omit_unseen)
    for name, kind, shape in _ARRAYS:
        array, shape = arrays[name], tuple(rows if size is None else size for size in shape)
        if not isinstance(array, np.ndarray) or array.dtype != kind or array.shape != shape:
            raise ValueError(f"{name} must be an array of {np.dtype(kind)} {shape}, not {getattr(array, 'dtype', type(array))} {np.shape(array)}")
        if not (array.flags.c_contiguous and array.flags.writeable and array.flags.aligned):
            raise ValueError(f"{name} must be writeable and in one piece")
        setattr(out, name, array.ctypes.data)
    return out


_library = None


def library_path() -> Path:
    """JUNCTION_DRIVE, or junction_drive.so beside junction_core_cli: one build makes both."""
    if path := os.environ.get("JUNCTION_DRIVE"):
        return Path(path)
    if cli := os.environ.get("JUNCTION_CORE_CLI"):
        return Path(cli).with_name("junction_drive.so")
    raise JunctionPortError("unsupported", "the direct path needs junction_drive.so: set JUNCTION_DRIVE, or JUNCTION_CORE_CLI to the core beside it")


def library():
    global _library
    if _library is not None:
        return _library
    path = library_path()
    try:
        lib = ctypes.CDLL(str(path.resolve()))
    except OSError as error:
        raise JunctionPortError("unsupported", f"cannot load {path}: {error}") from None
    lib.jd_abi.argtypes, lib.jd_abi.restype = [], c_int32
    if lib.jd_abi() != ABI:
        raise JunctionPortError("unsupported", f"{path} is of interface {lib.jd_abi()}, this junction_gym needs {ABI}: build it again")
    for name, result, *arguments in (
            ("jd_error", c_char_p), ("jd_error_code", c_char_p), ("jd_open", c_void_p, c_char_p, POINTER(Options)), ("jd_close", c_int32, c_void_p),
            ("jd_reset", c_int32, c_void_p, POINTER(Arrays), POINTER(Result)), ("jd_step", c_int32, c_void_p, POINTER(Action), POINTER(Result)),
            ("jd_step_many", c_int32, POINTER(c_void_p), POINTER(Action), POINTER(Result), POINTER(c_int32), c_int32, c_int32),
            ("jd_drive_error", c_char_p, c_void_p), ("jd_drive_error_code", c_char_p, c_void_p), ("jd_reply", c_char_p, c_void_p, c_int32),
            ("jd_frame", c_char_p, c_void_p), ("jd_scene", c_char_p, c_void_p)):
        call = getattr(lib, name)
        call.argtypes, call.restype = arguments, result
    _library = lib
    return lib


def _failure(message: bytes, code: bytes) -> JunctionPortError:
    return JunctionPortError(code.decode(), message.decode("utf-8", "replace"))


def action_of(payload: dict | None) -> Action:
    """The server's action, {"max_speed_mps": ...}, or with "lane_change_side" 1 (left) or 2 (right) in place of a zone's id."""
    action = Action()
    for name, value in (payload or {}).items():
        if name in GIVEN:
            setattr(action, name, value)
            action.given |= GIVEN[name]
        elif name == "lane_change_zone_id":
            action.lane_change_zone_id = value.encode()
        elif name == "lane_change_side":
            action.lane_change_side = value
        else:
            raise JunctionPortError("invalid_action", f"Unknown action field {name}")
    return action


class Drive:
    """One car at the place in `directory` (Packages.make, or port/drive-package.mjs by hand). Not for two threads at once."""

    def __init__(self, directory, *, radius_m: float = 100, max_objects: int = 64, pedals: bool = False, end_on_collision: bool = True,
                 route_points: bool = False, hashes: bool = False):
        self._lib = library()
        self._handle = None
        self.result = Result()
        self._kept = None  # the arrays the library writes into
        options = Options(radius_m, max_objects, pedals, end_on_collision, route_points, hashes)
        self._handle = self._lib.jd_open(os.fsencode(directory), ctypes.byref(options))
        if not self._handle:
            raise self._last()

    def _last(self) -> JunctionPortError:
        return _failure(self._lib.jd_error(), self._lib.jd_error_code())

    def _open(self):
        if not self._handle:
            raise JunctionPortError("protocol", "the drive is closed")
        return self._handle

    def reset(self, arrays: dict | None = None, omit_unseen: bool = True) -> Result:
        """Runs the place up to the car's entry. `arrays` are written now and by every step until the next reset."""
        handle = self._open()
        view = None if arrays is None else _arrays(arrays, omit_unseen)
        if self._lib.jd_reset(handle, view and ctypes.byref(view), ctypes.byref(self.result)):
            raise self._last()
        self._kept = arrays
        return self.result

    def step(self, action: Action) -> Result:
        if self._lib.jd_step(self._open(), ctypes.byref(action), ctypes.byref(self.result)):
            raise self._last()
        return self.result

    def reply(self, obs: bool = True) -> str:
        """The last step, or the reset, as the server's JSON (without type and id)."""
        text = self._lib.jd_reply(self._open(), obs)
        if text is None:
            raise self._last()
        return text.decode()

    def frame(self) -> str:
        """The whole frame the world stands at, JSON as the core writes it: every agent with its pose, and the lights. Steps nothing."""
        return self._record(self._lib.jd_frame)

    def scene(self) -> str:
        """The core's scene record, JSON: manifest and map. The same for the whole run."""
        return self._record(self._lib.jd_scene)

    def _record(self, call) -> str:
        text = call(self._open())
        if text is None:
            raise self._last()
        return text.decode()

    def close(self):
        if self._handle:
            if self._lib.jd_close(self._handle):
                raise self._last()
            self._handle = None

    def __del__(self):
        if getattr(self, "_handle", None):
            self._lib.jd_close(self._handle)


def step_many(drives, actions, threads: int) -> list:
    """One step of every drive on up to `threads` threads; the results are in the drives. Returns each one's failure, or None."""
    count = len(drives)
    if len(actions) != count or len({id(drive) for drive in drives}) != count:
        raise ValueError("step_many takes one action for each drive, and each drive once")
    if not count:
        return []
    lib, results, status = library(), (Result * count)(), (c_int32 * count)()
    handles = (c_void_p * count)(*(drive._open() for drive in drives))
    lib.jd_step_many(handles, (Action * count)(*actions), results, status, count, max(1, threads))
    failures = []
    for drive, result, failed in zip(drives, results, status):
        if not failed:
            ctypes.pointer(drive.result)[0] = result
        failures.append(_failure(lib.jd_drive_error(drive._handle), lib.jd_drive_error_code(drive._handle)) if failed else None)
    return failures


def number(value: float) -> float | None:
    return None if math.isnan(value) else value


def told(result: Result, pedals: bool) -> dict:
    """A step's reply without its observation, from the numbers alone: for one with nothing `more` to tell."""
    limited = result.lateral_rate_limited
    applied = {"requested_speed_cap_mps": number(result.requested_speed_cap_mps), "lane_change_request": None,
               "requested_target_speed_mps": number(result.requested_target_speed_mps),
               "requested_acceleration_mps2": number(result.requested_acceleration_mps2),
               "requested_lateral_offset_m": number(result.requested_lateral_offset_m), "lateral_offset_m": number(result.lateral_offset_m),
               "lateral_rate_limited": None if limited < 0 else bool(limited)}
    if pedals:
        applied.update(zip(("steer_rad", "throttle", "brake"), result.pedals))
    judged = ["collision", "off_road", *(["red_light", "stop_sign"] if result.on_route else []),
              *(["right_of_way"] if result.on_route and pedals else [])]
    return {"tick": result.tick, "world_tick": result.world_tick, "applied": applied, "events": [], "incidents": [], "judged": judged,
            "reward_terms": {"progress_m": result.progress_m}, "terminated": False, "truncated": False, "end_reason": None, "end_detail": None}


class Packages:
    """Makes places ready with Node: one process, started when it is first needed."""

    def __init__(self, node: str, timeout_s: float = 300):
        self._node, self._timeout_s, self._client = node, timeout_s, None
        self._one = threading.Lock()  # the client takes one request at a time

    def make(self, place: dict) -> tempfile.TemporaryDirectory:
        directory = tempfile.TemporaryDirectory(prefix="junction-place-")
        with self._one:
            if self._client is None or not self._client.alive:
                self.close()
                self._client = Client(self._node, str(PACKAGER), timeout_s=self._timeout_s, env=dict(os.environ))
            reply = self._client.request({"type": "package", "place": place, "directory": directory.name})
        if reply["type"] == "error":
            directory.cleanup()
            raise JunctionPortError(reply["code"], reply["message"])
        return directory

    def close(self):
        if self._client is not None:
            self._client.close()
            self._client = None


class Stored:
    """A place stored beforehand by port/place-kit.mjs, for any seed, entry, exit and telling: junction_place (native/map) makes it ready
    without Node, and refuses it, naming the command that makes it again, where a file of the program or of the place has changed."""

    def __init__(self, path):
        self.path = Path(path)
        self._program = Path(os.environ.get("JUNCTION_PLACE") or ROOT / "native/map/build/junction_place")
        if not self._program.is_file():
            raise JunctionPortError("unsupported", f"a stored place needs {self._program}: build native/map, or set JUNCTION_PLACE")
        try:
            with open(self.path, encoding="utf-8", errors="replace") as file:
                file.readline()
                self.place = json.loads(file.readline())["place"]
        except (OSError, ValueError, KeyError, TypeError):
            raise JunctionPortError("prepared", f"cannot use {self.path}: it is not a stored place; node port/place-kit.mjs PLACE {self.path} makes one") from None

    def make(self, place: dict) -> tempfile.TemporaryDirectory:
        directory = tempfile.TemporaryDirectory(prefix="junction-place-")
        done = subprocess.run([self._program, self.path, json.dumps(place), directory.name, "--root", ROOT], capture_output=True, encoding="utf-8")
        if done.returncode:
            directory.cleanup()
            told = done.stderr.strip() or f"junction_place ended with {done.returncode}"
            raise JunctionPortError("prepared" if told.startswith(("cannot use", "there is no")) else "invalid_request", told)
        return directory

    def close(self):
        pass


class Prepared:
    """A directory that port/drive-package.mjs wrote beforehand (from its command line), opened without Node. Refused with the reason if it
    is not whole, or if a file of the program or of the place is not the one it was written with."""

    def __init__(self, directory):
        self.directory = Path(directory)
        try:
            held = json.loads((self.directory / "prepared.json").read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            raise self._refusal(f"it has no readable prepared.json ({error}); port/drive-package.mjs PLACE DIRECTORY writes one, port/place-kit.mjs PLACE FILE a place for all seeds") from None
        if held.get("format") != "junction-prepared-v1":
            raise self._refusal(f"its format is {held.get('format')}, not junction-prepared-v1")
        damaged = [name for name, sha256 in held["files"].items() if self._sha256(self.directory / name) != sha256]
        if damaged:
            raise self._refusal(f"it is not whole: {', '.join(damaged)} missing or changed since it was written")
        changed = [name for name, sha256 in held["program"].items() if self._sha256(ROOT / name) != sha256]
        if changed:
            more = f" and {len(changed) - 3} more" if len(changed) > 3 else ""
            raise self._refusal(f"it was written by another version of the program or of the place ({', '.join(changed[:3])}{more} not the same here); write it again")
        self._defaults = held["defaults"]
        self.place = self._defaults | held["place"]

    @staticmethod
    def _sha256(path: Path) -> str | None:
        try:
            return hashlib.sha256(path.read_bytes()).hexdigest()
        except FileNotFoundError:
            return None

    def _refusal(self, why: str) -> JunctionPortError:
        return JunctionPortError("prepared", f"cannot use {self.directory}: {why}")

    def require(self, place: dict):
        """Refuses a place that is not the one held. A seed not named is the one held; anything else not named is its default."""
        asked = self._defaults | {"seed": self.place["seed"]} | place
        told = lambda row, key: json.dumps(row[key]) if key in row else "nothing"
        unlike = [f"{key} {told(self.place, key)}, not {told(asked, key)}" for key in dict.fromkeys([*asked, *self.place])
                  if key not in asked or key not in self.place or asked[key] != self.place[key]]
        if unlike:
            raise self._refusal(f"it holds {'; '.join(unlike)}")


def read_reset(directory) -> dict:
    """What the server's reset tells once: scenario_sha256, place and map."""
    return json.loads((Path(directory) / "reset.json").read_text(encoding="utf-8"))
