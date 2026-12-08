"""Runs the pure helpers of tools/render_clip.py against fake_carla and prints the results as JSON (used by render-clip.test.mjs)."""
import json
import math
import os
import sys

here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, here)
import fake_carla  # noqa: E402

sys.modules["carla"] = fake_carla
sys.path.insert(0, os.path.join(here, "tools"))
import render_clip as rc  # noqa: E402

ticks = [
    {"tick": 0, "a": [["a", 0.0, 0.0, 0.0, 3.0, 5.0, 0.0, 0.0], ["b", 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], ["c", 10.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]]},
    {"tick": 1, "a": [["a", 1.0, 2.0, 0.0, -3.0, 5.0, 0.1, 0.0], ["b", 50.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]]},
    {"tick": 2, "a": [["a", 2.0, 4.0, 0.0, -3.0, 5.0, 0.1, 0.0]]},
]
mid = rc.interpolate_row(ticks, 0.05, 0.1)
by = {r[0]: r for r in mid["a"]}
keys = [{"t": 0, "pos": [0, 0, 10], "look": [10, 0, 0]}, {"t": 10, "pos": [0, 20, 10], "look": [10, 20, 0]}]
out = {
    "mid": {"a_x": by["a"][1], "a_y": by["a"][2], "a_yaw": by["a"][4], "a_pitch": by["a"][6], "b_x": by["b"][1], "c_present": "c" in by, "ids": [r[0] for r in mid["a"]]},
    "exact": rc.interpolate_row(ticks, 0.1, 0.1)["tick"],
    "end": rc.interpolate_row(ticks, 0.2, 0.1)["tick"],
    "past": rc.interpolate_row(ticks, 0.3, 0.1),
    "angle": [rc.lerp_angle(3.0, -3.0, 0.5), rc.lerp_angle(0.0, 0.5, 0.5)],
    "look": [rc.look_at_rotation([0, 0, 10], [10, 0, 0]), rc.look_at_rotation([0, 0, 0], [0, 10, 0]), rc.look_at_rotation([0, 0, 0], [0, -10, 0])],
    "cam_start": [rc.camera_at(keys, -1)[0], rc.camera_at(keys, 0)[0], rc.camera_at(keys, 5)[0], rc.camera_at(keys, 10)[0], rc.camera_at(keys, 99)[0]],
    "cam_tf": [rc.camera_transform(keys, 0).location.y, rc.camera_transform(keys, 10).location.y],
}
print("RESULT " + json.dumps(out))
