"""A real place over the plain line client; standard library only (no gymnasium needed). Needs JUNCTION_CORE_CLI and Node 24.

    python3 -m unittest port/python/tests/test_place.py
"""
import os
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

PYTHON_ROOT = Path(__file__).resolve().parents[1]


@unittest.skipUnless(os.environ.get("JUNCTION_CORE_CLI"), "needs JUNCTION_CORE_CLI")
class PlaceExample(unittest.TestCase):
    def test_example_drives_to_the_end(self):
        run = subprocess.run([sys.executable, str(PYTHON_ROOT / "examples" / "drive_place.py")], capture_output=True,
                             text=True, timeout=600, env=dict(os.environ))
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIn("end: goal_reached", run.stdout)

    def test_pedals_over_the_line_client(self):
        sys.path.insert(0, str(PYTHON_ROOT))
        from junction_gym.client import Client
        client = Client(os.environ.get("JUNCTION_NODE") or shutil.which("node"), str(PYTHON_ROOT.parent / "server.mjs"), timeout_s=300)
        try:
            client.request({"type": "hello", "id": 1, "protocol_version": "1.0"})
            reply = client.request({"type": "reset", "id": 2, "action_level": "pedals",
                                    "place": {"id": "hsinchu", "seed": 3, "traffic": "none", "duration_s": 60}})
            self.assertEqual(sorted(reply["action_space"]["fields"]), ["brake", "steer_rad", "throttle"])
            start = reply["obs"]["ego"]["speed_mps"]
            for tick in range(1, 21):
                reply = client.request({"type": "step", "id": 2 + tick, "tick": tick, "action": {"throttle": 0.3}})
            self.assertGreater(reply["obs"]["ego"]["speed_mps"], start + 1)
            self.assertEqual(reply["applied"]["throttle"], 0.3)
        finally:
            client.process.kill()

    def test_package_imports_without_gymnasium(self):
        # In a process of its own: another test file may have loaded the environment already.
        script = "import sys, junction_gym; assert junction_gym.Client; assert 'junction_gym.env' not in sys.modules"
        run = subprocess.run([sys.executable, "-c", script], cwd=PYTHON_ROOT, capture_output=True, text=True, timeout=60)
        self.assertEqual(run.returncode, 0, run.stderr)


if __name__ == "__main__":
    unittest.main()
