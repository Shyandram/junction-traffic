"""Optional integration test. Run with SUMO 1.28.0 available via SUMO_HOME or PATH."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("amit-pedestrian-sumo.py")
STEP_NS = 100100100


def case():
    return {
        "step_ns": STEP_NS, "duration_ticks": 125,
        "geometry": {
            "path_m": [[-3.4, 3.8, 0], [2.9, 12.2, 0]], "width_m": 4,
            "crosswalk_path_m": [[-4, 3, 0], [3.5, 13, 0]], "crosswalk_width_m": 3.8,
        },
        "requests": [
            {"id": "forward & field", "direction": 1, "tick": 10, "speed_mps": 1.5, "crosswalk_id": "cross"},
            {"id": "reverse & field", "direction": -1, "tick": 12, "speed_mps": 1.5, "crosswalk_id": "cross"},
        ],
    }


class PedestrianSumoTest(unittest.TestCase):
    def run_case(self, directory, data):
        src = directory / "case.json"
        src.write_text(json.dumps(data), encoding="utf-8")
        dest = directory / "result"
        process = subprocess.run([sys.executable, str(SCRIPT), str(src), str(dest)], text=True, capture_output=True)
        return process, src, dest

    def test_rejects_misaligned_measurement_without_creating_output(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd(), prefix=".amit-sumo-test-") as scratch:
            data = case()
            data["geometry"]["path_m"][0] = [-5, 3, 0]
            process, _, dest = self.run_case(Path(scratch), data)
            self.assertNotEqual(process.returncode, 0)
            self.assertIn("interior", process.stderr.lower())
            self.assertFalse(dest.exists())

    @unittest.skipUnless(os.getenv("SUMO_HOME") or (shutil.which("sumo") and shutil.which("netconvert")),
                         "SUMO 1.28.0 not configured")
    def test_exports_two_directions_on_one_edge_with_the_original_clock_and_ids(self):
        from hashlib import sha256

        with tempfile.TemporaryDirectory(dir=Path.cwd(), prefix=".amit-sumo-test-") as scratch:
            data = case()
            process, src, dest = self.run_case(Path(scratch), data)
            self.assertEqual(process.returncode, 0, process.stderr)
            metadata = json.loads((dest / "summary.json").read_text(encoding="utf-8"))
            rows = [json.loads(line) for line in (dest / "observations.jsonl").read_text(encoding="utf-8").splitlines()]
            self.assertEqual(metadata["case_sha256"], sha256(src.read_bytes()).hexdigest())
            self.assertEqual(metadata["sumo_step_ns"], 100000000)
            self.assertEqual(len(rows), data["duration_ticks"] + 1)
            self.assertEqual(rows[-1]["time_ns"], data["duration_ticks"] * STEP_NS)
            self.assertTrue(any(len(row["agents"]) == 2 for row in rows))
            for request in data["requests"]:
                track = [agent for row in rows for agent in row["agents"] if agent["id"] == request["id"]]
                self.assertTrue(track, request["id"])
                stations = [(agent["position_m"][0] + 4) * 0.6 + (agent["position_m"][1] - 3) * 0.8 for agent in track]
                self.assertLess(min(stations), 1.0)
                self.assertGreater(max(stations), 11.5)
                self.assertGreater((stations[-1] - stations[0]) * request["direction"], 10.5)


if __name__ == "__main__":
    unittest.main()
