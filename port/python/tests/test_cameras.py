"""Pictures through the Python environment (junction_gym/cameras.py). Needs JUNCTION_CORE_CLI, Node 24, numpy, gymnasium and a headless
Chromium (CHROME). Draws without a graphics card unless JUNCTION_CAMERA_ANGLE says how to reach one ("vulkan").

    python3 -m unittest port/python/tests/test_cameras.py
"""
import os
import sys
import unittest
from pathlib import Path

try:
    import gymnasium  # noqa: F401
    import numpy as np
except ImportError:
    np = None

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
ANGLE = os.environ.get("JUNCTION_CAMERA_ANGLE", "swiftshader")
FRONT = {"name": "front", "width": 320, "height": 200, "fx": 250, "forward_m": 0.6, "up_m": 1.25}
SIDE = {"name": "side", "width": 256, "height": 128, "fx": 120, "forward_m": 0.6, "up_m": 1.25, "yaw_rad": 1.2}
# The run ends by its time: duration_s counts from the end of the warm-up, when the car enters.
PLACE = {"id": "place-chicago-pilsen", "seed": 3, "traffic": "quiet", "duration_s": 3}


def drive(cameras, **options):
    import junction_gym
    env = junction_gym.make(place=PLACE, cameras=cameras, camera_options={"angle": ANGLE} if cameras else None, **options)
    try:
        _, info = env.reset(seed=3)
        infos, ended = [info], False
        while not ended and len(infos) < 100:
            _, _, terminated, truncated, info = env.step(0)
            infos.append(info)
            ended = terminated or truncated
        return infos
    finally:
        env.close()


@unittest.skipUnless(np is not None and os.environ.get("JUNCTION_CORE_CLI"), "needs numpy, gymnasium and JUNCTION_CORE_CLI")
class Cameras(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.two, cls.one, cls.none = drive([FRONT, SIDE]), drive([FRONT]), drive(None)

    def test_pictures_come_with_every_step_twenty_a_second(self):
        first, later = self.two[0], self.two[1:]
        self.assertEqual(first["cameras"]["missing"], [])
        self.assertEqual(first["pictures"]["front"].shape, (1, 200, 320, 3))
        times = list(first["picture_times_ns"])
        for info in later:
            self.assertEqual(info["pictures"]["front"].shape, (2, 200, 320, 3))
            self.assertEqual(info["pictures"]["side"].shape, (2, 128, 256, 3))
            self.assertEqual(info["pictures"]["front"].dtype, np.uint8)
            times += info["picture_times_ns"]
        self.assertEqual({b - a for a, b in zip(times, times[1:])}, {50_000_000})

    def test_the_picture_is_the_right_way_up_and_red_comes_first(self):
        picture = self.two[0]["pictures"]["front"][0].astype(float)
        sky, road = picture[:30].mean(axis=(0, 1)), picture[-30:].mean(axis=(0, 1))
        self.assertGreater(sky.sum(), road.sum())
        self.assertGreater(sky[2], sky[0])  # a blue sky at one in the afternoon

    def test_cameras_do_not_change_the_drive_or_each_other(self):
        hashes = [run[-1]["episode_hashes"]["frames_sha256"] for run in (self.none, self.one, self.two)]
        self.assertEqual(len(set(hashes)), 1)
        for one, two in zip(self.one, self.two):
            np.testing.assert_array_equal(one["pictures"]["front"], two["pictures"]["front"])

    def test_the_same_seed_gives_the_same_pictures(self):
        for one, again in zip(self.one, drive([FRONT])):
            np.testing.assert_array_equal(one["pictures"]["front"], again["pictures"]["front"])

    def test_a_bad_camera_is_refused_with_its_reason(self):
        from junction_gym import JunctionPortError
        with self.assertRaisesRegex(JunctionPortError, "fx must be a number"):
            drive([{"name": "front", "width": 320, "height": 200}])

    def test_the_direct_path_gives_the_same_pictures(self):
        direct = drive([FRONT], direct=True)
        self.assertEqual(len(direct), len(self.one))
        for ours, theirs in zip(direct, self.one):
            self.assertEqual(ours["picture_times_ns"], theirs["picture_times_ns"])
            np.testing.assert_array_equal(ours["pictures"]["front"], theirs["pictures"]["front"])


if __name__ == "__main__":
    unittest.main()
