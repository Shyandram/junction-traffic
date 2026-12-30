"""Cameras fixed to the driven car: the core's frames go to port/camera/service.mjs, pictures come back as numpy arrays.

    cameras = Cameras([{"name": "road", "width": 1928, "height": 1208, "fx": 2648, "forward_m": 1.4, "up_m": 1.2}])
    cameras.open(scene, {"id": "place-a05"})     # the core's scene record, and the place it is of
    out = cameras.draw(frame)                    # the core's frame records, every one and in order
    out["pictures"]["road"]                      # uint8 (instants, height, width, 3), red first, top row first
    out["picture_times_ns"]                      # the time of each instant

The first frame gives one instant and every later one two: halfway since the last frame, and the frame itself. A camera's fields
are described in studio/js/render/sensor-camera.js. Used by env.py; it works as well with frames from anywhere else.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import numpy as np

from .client import JunctionPortError

SERVICE_PATH = Path(__file__).resolve().parents[2] / "camera" / "service.mjs"


class Cameras:
    """angle: how the browser reaches the graphics card, "vulkan" or "gl-egl" ("swiftshader" draws without one, very slowly).
    time_of_day_h: the hour of the light (24 h, the place's sun); without it the simulation's own hour, else 13."""

    def __init__(self, cameras: list[dict], angle: str = "vulkan", time_of_day_h: float | None = None, node: str | None = None):
        self.cameras, self.time_of_day_h = [dict(camera) for camera in cameras], time_of_day_h
        self.command = [node or os.environ.get("JUNCTION_NODE") or shutil.which("node"), str(SERVICE_PATH), "--angle", angle]
        self.process: subprocess.Popen | None = None
        self.draw_ms: float | None = None  # of the last draw, in the browser
        self._buffer = np.empty(0, dtype=np.uint8)

    def _request(self, message: dict) -> dict:
        # No time limit here: the service has its own for the browser and answers with an error.
        try:
            self.process.stdin.write(json.dumps(message, allow_nan=False).encode() + b"\n")
            self.process.stdin.flush()
            line = self.process.stdout.readline()
        except (BrokenPipeError, OSError) as error:
            raise JunctionPortError("camera", f"the camera service is gone: {error}") from error
        if not line:
            raise JunctionPortError("camera", f"the camera service ended (code {self.process.wait()})")
        reply = json.loads(line)
        if reply["type"] == "error":
            raise JunctionPortError("camera", reply["message"])
        return reply

    def open(self, scene: dict, place: dict | None = None) -> dict:
        """Loads the place and starts a drive. The answer names the graphics card and what this copy of the project lacks."""
        if self.process is None or self.process.poll() is not None:
            self.process = subprocess.Popen(self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=1 << 20)
        reply = self._request({"type": "open", "scene": scene, "place": place or {}, "cameras": self.cameras,
                               "time_of_day_h": self.time_of_day_h})
        return {key: value for key, value in reply.items() if key != "type"}

    def draw(self, frame: dict) -> dict:
        reply = self._request({"type": "frame", "frame": frame})
        self.draw_ms = reply.get("draw_ms")
        if self._buffer.size < reply["bytes"]:
            self._buffer = np.empty(reply["bytes"], dtype=np.uint8)
        view, done = memoryview(self._buffer)[:reply["bytes"]], 0
        while done < len(view):
            got = self.process.stdout.readinto(view[done:])
            if not got:
                raise JunctionPortError("camera", "the camera service ended in the middle of a picture")
            done += got
        rows = reply["pictures"]
        times = sorted({row["time_ns"] for row in rows})
        pictures = {camera["name"]: np.empty((len(times), camera["height"], camera["width"], 3), dtype=np.uint8) for camera in self.cameras}
        at = 0
        for row in rows:
            height, width = row["height"], row["width"]
            raw = self._buffer[at:at + height * width * 4].reshape(height, width, 4)
            pictures[row["camera"]][times.index(row["time_ns"])] = raw[::-1, :, :3]  # the graphics card's first row is the lowest
            at += height * width * 4
        return {"pictures": pictures, "picture_times_ns": times}

    def close(self):
        if self.process is None:
            return
        try:
            self.process.stdin.close()
            self.process.wait(timeout=10)
        except (OSError, subprocess.TimeoutExpired):
            self.process.kill()
            self.process.wait()
        self.process.stdout.close()
        self.process = None
